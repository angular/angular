/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type {Injector} from '@angular/core';
import type {FieldNodeOptions} from './structure';

/** A shortCircuit function for reduceChildren that short-circuits if the value is false. */
export function shortCircuitFalse(value: boolean): boolean {
  return !value;
}

/** A shortCircuit function for reduceChildren that short-circuits if the value is true. */
export function shortCircuitTrue(value: boolean): boolean {
  return value;
}

/** Recasts the given value as a new type. */
export function cast<T>(value: unknown): asserts value is T {}

/**
 * Gets the injector for a compat subscription while the form is still alive.
 */
export function getInjectorFromOptions(options: FieldNodeOptions): Injector | undefined {
  if (options.kind === 'root') {
    return options.fieldManager.isDestroyed ? undefined : options.fieldManager.injector;
  }

  const root = options.parent.structure.root.structure;
  return root.fieldManager.isDestroyed ? undefined : root.injector;
}
