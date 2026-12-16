/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type {Signal, WritableSignal} from '@angular/core';
import {
  type ComputationFn,
  createComputed,
  createLinkedSignal,
  createSignal,
  type LinkedSignalGetter,
  type LinkedSignalNode,
  linkedSignalSetFn,
  linkedSignalUpdateFn,
  SIGNAL,
  type SignalGetter,
  type SignalNode,
  untracked,
  type ValueEqualityFn,
} from '@angular/core/primitives/signals';

export {SIGNAL, untracked, type Signal, type ValueEqualityFn, type WritableSignal};

/** Utility type stripping `readonly` modifiers from properties of `T`. */
export type Writable<T> = {
  -readonly [K in keyof T]: T[K];
};

/**
 * Options passed to {@link signal}.
 *
 * @publicApi
 */
export interface CreateSignalOptions<T> {
  equal?: ValueEqualityFn<T>;
  debugName?: string;
}

/**
 * Options passed to {@link computed}.
 *
 * @publicApi
 */
export interface CreateComputedOptions<T> {
  equal?: ValueEqualityFn<T>;
  debugName?: string;
}

/**
 * Creates a writable signal backed by `@angular/core/primitives/signals`.
 *
 * @publicApi
 */
export function signal<T>(initialValue: T, options?: CreateSignalOptions<T>): WritableSignal<T> {
  const [get, set, update] = createSignal(initialValue, options?.equal);
  const signalFn = get as SignalGetter<T> & WritableSignal<T>;
  const node = signalFn[SIGNAL];

  signalFn.set = set;
  signalFn.update = update;
  signalFn.asReadonly = () => asReadonly(signalFn);

  if (options?.debugName !== undefined) {
    node.debugName = options.debugName;
  }

  return signalFn;
}

/**
 * Creates a memoized computed signal backed by `@angular/core/primitives/signals`.
 *
 * @publicApi
 */
export function computed<T>(computation: () => T, options?: CreateComputedOptions<T>): Signal<T> {
  const getter = createComputed(computation, options?.equal);
  if (options?.debugName !== undefined) {
    getter[SIGNAL].debugName = options.debugName;
  }
  return getter;
}

const identityFn = <T>(v: T) => v;

/**
 * Creates a writable signal whose value resets whenever its reactive computation changes.
 *
 * @publicApi
 */
export function linkedSignal<D>(
  computation: () => D,
  options?: {
    equal?: ValueEqualityFn<NoInfer<D>>;
    debugName?: string;
  },
): WritableSignal<D>;
/**
 * Creates a writable signal derived from a `source` signal with access to previous values.
 *
 * @publicApi
 */
export function linkedSignal<S, D>(options: {
  source: () => S;
  computation: (source: NoInfer<S>, previous?: {source: NoInfer<S>; value: NoInfer<D>}) => D;
  equal?: ValueEqualityFn<NoInfer<D>>;
  debugName?: string;
}): WritableSignal<D>;
export function linkedSignal<S, D>(
  optionsOrComputation:
    | {
        source: () => S;
        computation: ComputationFn<S, D>;
        equal?: ValueEqualityFn<D>;
        debugName?: string;
      }
    | (() => D),
  options?: {
    equal?: ValueEqualityFn<D>;
    debugName?: string;
  },
): WritableSignal<D> {
  const getter: LinkedSignalGetter<S, D> =
    typeof optionsOrComputation === 'function'
      ? (createLinkedSignal<D, D>(
          optionsOrComputation,
          identityFn<D>,
          options?.equal,
        ) as unknown as LinkedSignalGetter<S, D>)
      : createLinkedSignal<S, D>(
          optionsOrComputation.source,
          optionsOrComputation.computation,
          optionsOrComputation.equal,
        );

  const debugName =
    typeof optionsOrComputation === 'function'
      ? options?.debugName
      : optionsOrComputation.debugName;
  if (debugName !== undefined) {
    getter[SIGNAL].debugName = debugName;
  }

  const node = getter[SIGNAL] as LinkedSignalNode<S, D>;
  const upgraded = getter as LinkedSignalGetter<S, D> & WritableSignal<D>;
  upgraded.set = (newValue: D) => linkedSignalSetFn(node, newValue);
  upgraded.update = (updateFn: (value: D) => D) => linkedSignalUpdateFn(node, updateFn);
  upgraded.asReadonly = () => asReadonly(getter as unknown as SignalGetter<D>);
  return upgraded;
}

function asReadonly<T>(getter: SignalGetter<T>): Signal<T> {
  const node = getter[SIGNAL] as SignalNode<T> & {readonlyFn?: Signal<T>};
  if (node.readonlyFn === undefined) {
    const readonlyFn = (() => getter()) as Signal<T>;
    readonlyFn[SIGNAL] = node;
    node.readonlyFn = readonlyFn;
  }
  return node.readonlyFn;
}
