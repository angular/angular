/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {computed, Signal} from '@angular/core';
import {AbstractControl} from '@angular/forms';
import {ValidationError} from '../../src/api/rules';
import {extractNestedReactiveErrors} from '../../src/compat/validation_errors';
import {calculateValidationSelfStatus, ValidationState} from '../../src/field/validation';
import {shallowArrayEquals} from '../../src/util/array';
import {CompatFieldNode, getControlStatusSignal} from './compat_field_node';
import {CompatFieldNodeOptions} from './compat_structure';

// Readonly signal containing an empty array, used for optimization.
const EMPTY_ARRAY_SIGNAL = computed(() => []);

/**
 * Compat version of a validation state that wraps a FormControl, and proxies it's validation state.
 */
export class CompatValidationState implements ValidationState {
  readonly syncValid: Signal<boolean>;
  /**
   * All validation errors for this field.
   */
  readonly errors: Signal<ValidationError.WithFieldTree[]>;
  readonly pending: Signal<boolean>;
  readonly invalid: Signal<boolean>;
  readonly valid: Signal<boolean>;

  readonly parseErrors: Signal<ValidationError.WithFormField[]>;

  constructor(
    private readonly node: CompatFieldNode,
    options: CompatFieldNodeOptions,
  ) {
    // `[formField]` reports parse errors on the binding, not on the wrapped `FormControl`.
    this.parseErrors = computed(() => this.node.boundParseErrors(), {
      equal: shallowArrayEquals,
    });

    const controlErrors = getControlStatusSignal(options, extractNestedReactiveErrors);
    this.errors = computed(() => [...this.parseErrors(), ...controlErrors()], {
      equal: shallowArrayEquals,
    });

    const hasParseErrors = computed(() => this.parseErrors().length > 0);
    const controlSyncValid = getControlStatusSignal(
      options,
      (c: AbstractControl) => c.status === 'VALID',
    );
    this.syncValid = computed(() => controlSyncValid() && !hasParseErrors());

    this.pending = getControlStatusSignal(options, (c) => c.pending);

    const controlValid = getControlStatusSignal(options, (c) => c.valid);
    this.valid = computed(() => controlValid() && !hasParseErrors());

    const controlInvalid = getControlStatusSignal(options, (c) => c.invalid);
    this.invalid = computed(() => controlInvalid() || hasParseErrors());
  }

  asyncErrors: Signal<(ValidationError.WithFieldTree | 'pending')[]> = EMPTY_ARRAY_SIGNAL;
  errorSummary: Signal<ValidationError.WithFieldTree[]> = EMPTY_ARRAY_SIGNAL;

  // Those are irrelevant for compat mode, as it has no children
  rawSyncTreeErrors: Signal<never[]> = EMPTY_ARRAY_SIGNAL;
  syncErrors: Signal<never[]> = EMPTY_ARRAY_SIGNAL;
  rawAsyncErrors: Signal<never[]> = EMPTY_ARRAY_SIGNAL;

  // Compat fields can't have validation rules applied to them; however, there are other
  // features that depend on this property, such as `markAsTouched()`.
  readonly shouldSkipValidation: Signal<boolean> = computed(
    () => this.node.hidden() || this.node.disabled() || this.node.readonly(),
  );

  /**
   * Computes status based on whether the field is valid/invalid/pending.
   */
  readonly status: Signal<'valid' | 'invalid' | 'unknown'> = computed(() => {
    return calculateValidationSelfStatus(this);
  });
}
