/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type {RuntimeErrorCode} from './errors';

/**
 * Minimal structural contract for an async validation resource stored under a
 * `MetadataKey` tagged with `IS_ASYNC_VALIDATION_RESOURCE`.
 *
 * @publicApi
 */
export interface AsyncValidationResource {
  reload?(): void;
}

/**
 * Stateless framework/runtime adapter for Signal Forms core.
 *
 * Stored once at the form root (`FormFieldManager`) and shared by all `FieldNode`s in the tree.
 * Exposes lifecycle operations that take a host-owned scope directly (e.g., an Angular `Injector`)
 * without allocating per-form or per-field wrapper objects.
 */
export interface FormsAdapter<TScope = any> {
  /**
   * Executes `fn` synchronously within `scope` (e.g., Angular `runInInjectionContext`).
   */
  runInScope<T>(scope: TScope, fn: () => T): T;

  /**
   * Executes a managed metadata factory (`MetadataKey.create`) within a field's child scope.
   *
   * Defaults to {@link runInScope} when omitted.
   */
  runMetadataCreate?<T>(scope: TScope, fn: () => T): T;

  /**
   * Creates a lazily-allocated child scope parented to `parent` for a `FieldNode`
   * (e.g., Angular `Injector.create({parent})`).
   */
  createChildScope(parent: TScope): TScope;

  /**
   * Destroys a child scope previously created by {@link createChildScope}.
   */
  destroyScope(scope: TScope): void;

  /**
   * Registers a reactive effect owned by `scope` (used by `FormFieldManager` to
   * garbage-collect orphaned field scopes when the model structure changes).
   */
  createEffect(scope: TScope, effectFn: () => void): void;

  /**
   * Produces a default root form name when `options.name` is omitted
   * (e.g., `${appId}.form${nextId}`).
   */
  createRootName?(scope: TScope, nextId: number): string;

  /**
   * Optional validation hook invoked when `FieldContext.valueOf()` reads a field value.
   */
  validateValueOf?(value: unknown): void;

  /**
   * Optional custom error factory (e.g., Angular's `ɵRuntimeError`).
   */
  createError?(code: RuntimeErrorCode, message: string | false): Error;

  /**
   * Optional predicate returning whether the form is running in a server-side rendering
   * environment (skips DOM-order sorting in `errorSummary()`).
   */
  isServerMode?(): boolean;
}
