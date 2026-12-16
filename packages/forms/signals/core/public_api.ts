/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

/**
 * @module
 * @description
 * Private entry point for all framework-agnostic core APIs of Signal Forms.
 */

// Runtime adapter seam
export type {AsyncValidationResource, FormsAdapter} from './src/adapter';

// Errors
export {FormRuntimeError, RuntimeErrorCode} from './src/errors';

// Core structure, schema, rules, validation, metadata, assertions, and types
export * from './src/api/assertions';
export * from './src/api/rules';
export * from './src/api/rules/debounce';
export * from './src/api/rules/metadata';
export * from './src/api/rules/validation/validation_errors';
export * from './src/api/structure';
export * from './src/api/symbols';
export * from './src/api/types';

// Parsing utility
export {createParser, type ParseResult, type Parser} from './src/util/parser';
export {isSchemaOrSchemaFn} from './src/schema/schema';
