/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {linkedSignal, type Signal} from '../primitives/signals';
import type {ValidationError} from '../api/rules';
import {normalizeErrors} from '../api/rules/validation/util';
import type {OneOrMany} from '../api/types';
import {shallowArrayEquals} from './array';

/**
 * Result of parsing a raw value into a model value.
 *
 * @publicApi
 */
export interface ParseResult<TValue> {
  /**
   * The parsed value. If omitted, the model is not updated.
   */
  readonly value?: TValue;
  /**
   * Errors encountered during parsing, if any.
   */
  readonly error?: OneOrMany<ValidationError.WithoutFieldTree>;
}

/**
 * An object that handles parsing raw UI values into model values.
 */
export interface Parser<TRaw> {
  /**
   * Errors encountered during the last parse attempt.
   */
  errors: Signal<readonly ValidationError.WithoutFieldTree[]>;
  /**
   * Parses the given raw value and updates the underlying model value if successful.
   */
  setRawValue: (rawValue: TRaw) => void;
  /**
   * Resets the parser errors.
   */
  readonly reset: () => void;
}

/**
 * Creates a {@link Parser} that synchronizes a raw value with an underlying model value.
 *
 * @param getValue Function to get the current model value.
 * @param setValue Function to update the model value.
 * @param parse Function to parse the raw value into a {@link ParseResult}.
 * @returns A {@link Parser} instance.
 */
export function createParser<TValue, TRaw>(
  getValue: () => TValue,
  setValue: (value: TValue) => void,
  parse: (raw: TRaw) => ParseResult<TValue>,
): Parser<TRaw> {
  const errors = linkedSignal({
    source: getValue,
    computation: () => [] as readonly ValidationError.WithoutFieldTree[],
    equal: shallowArrayEquals,
  });

  const setRawValue = (rawValue: TRaw) => {
    const result = parse(rawValue);
    errors.set(normalizeErrors(result.error));
    if (result.value !== undefined) {
      setValue(result.value);
    }
    // `errors` is a linked signal sourced from the model value; write parse errors after
    // model updates so `{value, errors}` results do not get reset by the recomputation.
    errors.set(normalizeErrors(result.error));
  };

  const reset = () => {
    errors.set([]);
  };

  return {errors: errors.asReadonly(), setRawValue, reset};
}
