/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  APP_ID,
  DestroyableInjector,
  effect,
  Injector,
  runInInjectionContext,
  ɵisInParamsFunction,
  ɵRuntimeError as RuntimeError,
  ɵsetInParamsFunction,
} from '@angular/core';
import {ɵisAbstractControl as isAbstractControl} from '@angular/forms';
import type {FormsAdapter} from '../core/src/adapter';
import {RuntimeErrorCode} from '../core/src/errors';

/**
 * Stateless Angular {@link FormsAdapter} singleton.
 *
 * Connects Signal Forms core directly to Angular's `Injector`, `effect`, `APP_ID`,
 * `runInInjectionContext`, and `ɵRuntimeError` without allocating per-form or per-field
 * scope wrappers.
 */
export const ANGULAR_FORMS_ADAPTER: FormsAdapter<Injector> = {
  runInScope<T>(scope: Injector, fn: () => T): T {
    return runInInjectionContext(scope, fn);
  },

  runMetadataCreate<T>(scope: Injector, fn: () => T): T {
    const wasInParams = ɵisInParamsFunction();
    if (wasInParams) ɵsetInParamsFunction(false);
    try {
      return runInInjectionContext(scope, fn);
    } finally {
      if (wasInParams) ɵsetInParamsFunction(true);
    }
  },

  createChildScope(parent: Injector): Injector {
    return Injector.create({
      providers: [],
      parent,
    });
  },

  destroyScope(scope: Injector): void {
    (scope as DestroyableInjector).destroy();
  },

  createEffect(scope: Injector, effectFn: () => void): void {
    effect(effectFn, {injector: scope});
  },

  createRootName(scope: Injector, nextId: number): string {
    return `${scope.get(APP_ID)}.form${nextId}`;
  },

  validateValueOf(value: unknown): void {
    if (isAbstractControl(value)) {
      throw new RuntimeError(
        RuntimeErrorCode.ABSTRACT_CONTROL_IN_FORM,
        (typeof ngDevMode === 'undefined' || ngDevMode) &&
          `Tried to read an 'AbstractControl' value from a 'form()'. Did you mean to use 'compatForm()' instead?`,
      );
    }
  },

  createError(code: RuntimeErrorCode, message: string | false): Error {
    return new RuntimeError(code, message);
  },

  isServerMode(): boolean {
    return typeof ngServerMode !== 'undefined' && !!ngServerMode;
  },
};
