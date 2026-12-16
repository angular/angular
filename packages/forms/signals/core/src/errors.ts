/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type {FormsAdapter} from './adapter';

/**
 * The list of error codes used in runtime code of Signal Forms.
 * Reserved error code range: 1900-1999.
 *
 * @publicApi
 */
export enum RuntimeErrorCode {
  // Signal Forms errors (1900-1999)
  PATH_NOT_IN_FIELD_TREE = 1900,
  PATH_RESOLUTION_FAILED = 1901,
  ORPHAN_FIELD_PROPERTY = -1902,
  ORPHAN_FIELD_ARRAY = 1903,
  ORPHAN_FIELD_NOT_FOUND = 1904,
  ROOT_FIELD_NO_PARENT = 1905,
  PARENT_NOT_ARRAY = 1906,
  ABSTRACT_CONTROL_IN_FORM = 1907,
  PATH_OUTSIDE_SCHEMA = 1908,
  UNKNOWN_BUILDER_TYPE = 1909,
  UNKNOWN_STATUS = 1910,
  COMPAT_NO_CHILDREN = 1911,
  MANAGED_METADATA_LAZY_CREATION = 1912,
  BINDING_ALREADY_REGISTERED = 1913,
  INVALID_FIELD_DIRECTIVE_HOST = 1914,
  MISSING_SUBMIT_ACTION = 1915,
  RENDERED_HIDDEN_FIELD = 1916,
  UNSUPPORTED_FEATURE = 1920,
  TEXT_INPUT_NULL_VALUE = 1921,
}

/**
 * Framework-agnostic runtime error thrown by Signal Forms core when no custom
 * {@link FormsAdapter.createError} factory is provided.
 *
 * @publicApi
 */
export class FormRuntimeError extends Error {
  constructor(
    readonly code: RuntimeErrorCode,
    message: string | false,
  ) {
    const codeStr = `NG0${Math.abs(code)}`;
    super(message ? `${codeStr}: ${message}` : codeStr);
  }
}

/** Returns whether dev-mode diagnostics should be included. */
export function isDevMode(): boolean {
  // g3-only return goog.DEBUG;
  return typeof ngDevMode === 'undefined' || !!ngDevMode; // 3p-only
}

/** Creates a runtime error via the adapter factory when available, else {@link FormRuntimeError}. */
export function createRuntimeError(
  adapter: FormsAdapter | undefined,
  code: RuntimeErrorCode,
  message: string | false,
): Error {
  if (adapter?.createError) {
    return adapter.createError(code, message);
  }
  return new FormRuntimeError(code, message);
}
