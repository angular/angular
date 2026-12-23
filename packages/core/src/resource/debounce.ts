/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {assertInInjectionContext, inject, Injector} from '../di';
import {DestroyRef} from '../linker';
import {computed} from '../render3/reactivity/computed';
import {effect} from '../render3/reactivity/effect';
import {signal} from '../render3/reactivity/signal';
import {untracked} from '../render3/reactivity/untracked';
import {Resource, ResourceSnapshot, type DebounceTimer, type DebouncedOptions} from './api';
import {resourceFromSnapshots} from './from_snapshots';
import {
  encapsulateResourceError,
  invalidResourceCreationInParams,
  isInParamsFunction,
  rethrowFatalErrors,
  setInParamsFunction,
} from './resource';

/**
 * Creates a resource representing a debounced version of the source signal.
 *
 * @param source The source signal to debounce.
 * @param wait The amount of time to wait before calling the source signal, or a function that
 *   returns a promise that resolves when the debounced value should be updated.
 * @param options The options to use for the debounced signal.
 * @returns A resource representing the debounced signal.
 * @experimental 22.0
 *
 * @see [Debouncing signals with `debounced`](guide/signals/debounced)
 */
export function debounced<T>(
  source: () => T,
  wait: NoInfer<DebounceTimer<T>>,
  options?: NoInfer<DebouncedOptions<T>>,
): Resource<T> {
  if (isInParamsFunction()) {
    throw invalidResourceCreationInParams();
  }
  if (ngDevMode && !options?.injector) {
    assertInInjectionContext(debounced);
  }
  const injector = options?.injector ?? inject(Injector);
  const equal = options?.equal ?? Object.is;

  type SourceValueSnapshot = {value: T; thrown: false};
  type SourceSnapshot = SourceValueSnapshot | {error: Error; thrown: true};
  type CommittedState = {snapshot: ResourceSnapshot<T>; source?: SourceValueSnapshot};

  let activeWait: {source: SourceValueSnapshot} | undefined;
  let activeTimer: ReturnType<typeof setTimeout> | undefined;
  const destroyed = signal(false);

  const cancelWait = () => {
    if (activeTimer !== undefined) {
      clearTimeout(activeTimer);
      activeTimer = undefined;
    }
    activeWait = undefined;
  };

  injector.get(DestroyRef).onDestroy(() => {
    cancelWait();
    destroyed.set(true);
  });

  const sourceSnapshot = computed<SourceSnapshot>(
    () => {
      const prevInParams = isInParamsFunction();
      try {
        setInParamsFunction(true);
        return {value: source(), thrown: false};
      } catch (err) {
        rethrowFatalErrors(err);
        return {error: encapsulateResourceError(err), thrown: true};
      } finally {
        setInParamsFunction(prevInParams);
      }
    },
    {
      equal: (a, b) =>
        a.thrown ? b.thrown && Object.is(a.error, b.error) : !b.thrown && equal(a.value, b.value),
    },
  );

  // Lazily captures the initial snapshot on first read and never mutates afterward.
  let initialState: CommittedState | undefined;
  const getInitialState = (): CommittedState => {
    if (initialState === undefined) {
      const current = untracked(sourceSnapshot);
      initialState = current.thrown
        ? {snapshot: {status: 'error', error: current.error}}
        : {snapshot: {status: 'resolved', value: current.value}, source: current};
    }
    return initialState;
  };

  // State committed by the effect and its debounce timers; never mutated by synchronous reads.
  const effectState = signal<CommittedState | undefined>(undefined);
  const commitEffectState = (snapshot: ResourceSnapshot<T>, source?: SourceValueSnapshot) => {
    initialState = undefined;
    effectState.set({snapshot, source});
  };

  const snapshot = computed<ResourceSnapshot<T>>(
    () => {
      const base = effectState() ?? getInitialState();
      if (destroyed()) {
        // The effect no longer runs, so keep the last committed state instead of reporting new
        // changes that would never settle.
        return base.snapshot;
      }
      const current = sourceSnapshot();
      if (current.thrown) {
        return {status: 'error', error: current.error};
      }
      if (
        base.snapshot.status === 'resolved' &&
        current !== base.source &&
        !equal(base.snapshot.value, current.value)
      ) {
        return {status: 'loading', value: base.snapshot.value};
      }
      return base.snapshot;
    },
    {
      equal: (a, b) => {
        if (a === b) return true;
        if (a.status !== b.status) {
          return false;
        }
        if (a.status === 'error') {
          return Object.is(a.error, (b as typeof a).error);
        }
        return a.status === 'resolved'
          ? equal(a.value, (b as typeof a).value)
          : Object.is(a.value, (b as typeof a).value);
      },
    },
  );

  const waitFn: (value: T, lastValue: ResourceSnapshot<T>) => Promise<void> | void =
    typeof wait === 'number'
      ? () =>
          new Promise<void>((resolve) => {
            activeTimer = setTimeout(() => {
              activeTimer = undefined;
              resolve();
            }, wait);
          })
      : wait;

  effect(
    () => {
      const current = sourceSnapshot();
      if (current.thrown) {
        commitEffectState({status: 'error', error: current.error});
        cancelWait();
        return;
      }

      const value = current.value;
      const committed = untracked(effectState) ?? getInitialState();
      const lastValue = committed.snapshot;

      // Check if the value is the same as the previous one.
      if (activeWait !== undefined) {
        if (current === activeWait.source || equal(activeWait.source.value, value)) {
          activeWait.source = current;
          return;
        }
      } else if (lastValue.status === 'resolved') {
        if (current === committed.source || equal(lastValue.value, value)) return;
      }

      // The value has changed, so any pending wait from a previous value is now obsolete.
      cancelWait();

      let result: Promise<void> | void;
      try {
        result = untracked(() => waitFn(value, lastValue));
      } catch (err) {
        rethrowFatalErrors(err);
        if (!untracked(destroyed)) {
          commitEffectState({status: 'error', error: encapsulateResourceError(err)});
        }
        return;
      }

      if (untracked(destroyed)) {
        result?.then(undefined, () => {});
        return;
      }

      if (result === undefined) {
        // Synchronous case, go straight to resolved.
        commitEffectState({status: 'resolved', value}, current);
      } else {
        // Asynchronous case:
        // If we're in error state or loading state, remain in that state.
        // Otherwise, change to loading state while keeping the current value until the new one loads.
        if (lastValue.status !== 'loading' && lastValue.status !== 'error') {
          commitEffectState({status: 'loading', value: lastValue.value});
        }
        const currentWait = {source: current};
        activeWait = currentWait;

        // Consumes this wait if it is still active and returns the current source snapshot only if
        // the source has not already changed or thrown before the effect had a chance to cancel it.
        const consumeIfStillCurrent = (): SourceValueSnapshot | undefined => {
          if (activeWait !== currentWait) {
            return undefined;
          }
          activeWait = undefined;
          const latest = untracked(sourceSnapshot);
          return latest === currentWait.source ? latest : undefined;
        };

        // Once the promise settles, commit resolved (or error) only if this wait is still current.
        result.then(
          () => {
            const latest = consumeIfStillCurrent();
            if (latest !== undefined) {
              commitEffectState({status: 'resolved', value: latest.value}, latest);
            }
          },
          (err) => {
            if (consumeIfStillCurrent() !== undefined) {
              commitEffectState({status: 'error', error: encapsulateResourceError(err)});
            }
          },
        );
      }
    },
    {injector},
  );

  return resourceFromSnapshots(snapshot);
}
