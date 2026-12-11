/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {assertInInjectionContext, inject, Injector} from '../di';
import {DestroyRef} from '../linker';
import {effect} from '../render3/reactivity/effect';
import {linkedSignal} from '../render3/reactivity/linked_signal';
import {untracked} from '../render3/reactivity/untracked';
import {Resource, ResourceSnapshot, type DebounceTimer, type DebouncedOptions} from './api';
import {resourceFromSnapshots} from './from_snapshots';
import {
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

  let active: Promise<void> | void | undefined;
  let pendingValue: T | undefined;
  let activeTimer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  const cancelTimer = () => {
    if (activeTimer !== undefined) {
      clearTimeout(activeTimer);
      activeTimer = undefined;
    }
  };

  injector.get(DestroyRef).onDestroy(() => {
    cancelTimer();
    active = undefined;
    destroyed = true;
  });

  const state = linkedSignal<
    {value: T; thrown: false} | {error: unknown; thrown: true},
    ResourceSnapshot<T>
  >({
    source: () => {
      try {
        setInParamsFunction(true);
        return {value: source(), thrown: false};
      } catch (err) {
        rethrowFatalErrors(err);
        return {error: err, thrown: true};
      } finally {
        setInParamsFunction(false);
      }
    },
    computation: (res, previous) => {
      if (previous === undefined) {
        // On the very first evaluation, determine the initial state synchronously.
        if (res.thrown) {
          return {status: 'error', error: res.error as Error};
        }
        return {status: 'resolved', value: res.value};
      }

      // The effect is responsible for timing and state transitions, but it only runs once effects
      // are flushed. Until then, report a change of the source as `loading` (keeping the current
      // value), so that reading the state right after the source changes doesn't return a value
      // that is already stale.
      const current = previous.value;
      if (destroyed) {
        // The effect no longer runs, so keep the last state instead of reporting a change that
        // would never settle.
        return current;
      }
      if (res.thrown) {
        // Like on the first evaluation, report an error of the source synchronously.
        return {status: 'error', error: res.error as Error};
      }
      if (active !== undefined) {
        // A wait is already in progress: the effect handles the change.
        return current;
      }
      if (current.status === 'resolved' && !equal(res.value, current.value)) {
        return {status: 'loading', value: current.value};
      }
      if (current.status === 'loading' && equal(res.value, current.value)) {
        // The source changed back to the resolved value before the effect started waiting.
        return {status: 'resolved', value: current.value};
      }
      return current;
    },
  });

  effect(
    () => {
      // Enter error state if the source throws.
      let value: T;
      try {
        setInParamsFunction(true);
        value = source();
      } catch (err) {
        rethrowFatalErrors(err);
        state.set({status: 'error', error: err as Error});
        cancelTimer();
        active = pendingValue = undefined;
        return;
      } finally {
        setInParamsFunction(false);
      }

      const currentState = untracked(state);

      // Without an active wait, a `loading` state was reported by `state` as soon as the source
      // changed, before this effect ran. The resource was settled until then, so this is the
      // snapshot the change is compared to and that is passed to the wait function.
      const lastValue: ResourceSnapshot<T> =
        active === undefined && currentState.status === 'loading'
          ? {status: 'resolved', value: currentState.value}
          : currentState;

      // Check if the value is the same as the previous one.
      if (active !== undefined) {
        if (equal(value, pendingValue!)) return;
      } else if (lastValue.status === 'resolved') {
        if (equal(value, lastValue.value!)) return;
      }

      // The value has changed, so any pending timer from a previous wait is now obsolete.
      cancelTimer();

      const waitFn =
        typeof wait === 'number'
          ? () =>
              new Promise<void>((resolve) => {
                activeTimer = setTimeout(() => {
                  activeTimer = undefined;
                  resolve();
                }, wait);
              })
          : wait;

      const result = waitFn(value, lastValue);

      if (result === undefined) {
        // Synchronous case, go straight to resolved.
        state.set({status: 'resolved', value});
        active = pendingValue = undefined;
      } else {
        // Asynchronous case: `state` already reports `loading` (keeping the current value) or
        // `error`, and keeps doing so until the new value loads.
        active = result;
        pendingValue = value;

        // Once the promise resolves, update the state to resolved.
        result.then(() => {
          if (active === result) {
            state.set({status: 'resolved', value});
            active = pendingValue = undefined;
          }
        });
      }
    },
    {injector},
  );

  return resourceFromSnapshots(state);
}
