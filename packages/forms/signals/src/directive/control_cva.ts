/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  computed,
  signal,
  untracked,
  type Signal,
  type WritableSignal,
  type ɵControlDirectiveHost as ControlDirectiveHost,
} from '@angular/core';
import {NG_VALIDATORS, type Validator, Validators, type ValidatorFn} from '@angular/forms';
import {reactiveErrorsToSignalErrors} from '../compat/validation_errors';
import {type ValidationError} from '../api/rules';
import {
  bindingUpdated,
  CONTROL_BINDING_NAMES,
  type ControlBindingKey,
  createBindings,
  readFieldStateBindingValue,
} from './bindings';
import {formatDateForMinMax, setNativeDomProperty} from './native';
import type {FormField} from './form_field';

function isValidatorObject(v: Function | Validator): v is Validator {
  return typeof v === 'object' && v !== null;
}

export function cvaControlCreate(
  host: ControlDirectiveHost,
  parent: FormField<unknown>,
): () => void {
  const bindings = createBindings<ControlBindingKey | 'controlValue'>();
  // Tracks CVA-initiated `onChange` writes so `OnPush`/zoneless hosts still re-run `ɵngControlUpdate`
  // when the model reverts back to its previous value (or clamps the write) in the same turn.
  let cvaChangeCount = 0;
  const cvaChangeVersion = signal(0);
  // Guard against legacy CVAs that synchronously call `onChange` inside `writeValue` with a
  // structurally equal copy (e.g. a new array or normalized value) when the model signal uses
  // custom equality and retains its original reference.
  let isWritingValue = false;

  parent.controlValueAccessor!.registerOnChange((value: unknown) => {
    if (isWritingValue) {
      parent.state().controlValue.set(value);
      bindings['controlValue'] = untracked(parent.state().controlValue);
      return;
    }
    // Update tracking for 'controlValue' here so that when the effect runs,
    // `bindingUpdated` sees that the model value matches the last seen view value.
    // This prevents the framework from writing the same value back to the CVA (CVA loopback).
    bindings['controlValue'] = value;
    cvaChangeVersion.set(++cvaChangeCount);
    parent.state().controlValue.set(value);
  });
  parent.controlValueAccessor!.registerOnTouched(() => parent.state().markAsTouched());

  const legacyValidators = parent.injector.get(NG_VALIDATORS, null, {optional: true, self: true});
  if (legacyValidators) {
    let version: WritableSignal<number> | undefined;

    for (const v of legacyValidators) {
      if (isValidatorObject(v) && v.registerOnValidatorChange) {
        version ??= signal(0);
        v.registerOnValidatorChange(() => {
          version!.update((n) => n + 1);
        });
      }
    }

    const validatorFns = legacyValidators.map((v) =>
      typeof v === 'function' ? (v as ValidatorFn) : v.validate.bind(v),
    );
    const mergedValidator = Validators.compose(validatorFns);

    const parseErrors = computed(() => {
      // Read the `version` signal to re-run the validator when legacy validators trigger their change callbacks.
      version?.();
      const errors = mergedValidator ? mergedValidator(parent.interopNgControl.control) : null;
      return reactiveErrorsToSignalErrors(errors, parent.interopNgControl.control);
    });
    // We must cast here because `CompatValidationError` claims to have `fieldTree` statically (to
    // satisfy `ValidationState` elsewhere), but at construction it is created without it and acts as
    // `WithoutFieldTree` initially.
    parent.parseErrorsSource.set(
      parseErrors as unknown as Signal<readonly ValidationError.WithoutFieldTree[]>,
    );
  }

  parent.registerAsBinding({
    reset: () => {
      const value = parent.state().value();
      bindings['controlValue'] = value;
      isWritingValue = true;
      try {
        untracked(() => parent.controlValueAccessor!.writeValue(value));
      } finally {
        isWritingValue = false;
      }
    },
  });

  return () => {
    cvaChangeVersion();
    const fieldState = parent.state();
    const controlValue = fieldState.controlValue();

    if (bindingUpdated(bindings, 'controlValue', controlValue)) {
      // We don't know if the interop control has underlying signals, so we must use `untracked` to
      // prevent writing to a signal in a reactive context.
      isWritingValue = true;
      try {
        untracked(() => parent.controlValueAccessor!.writeValue(controlValue));
      } finally {
        isWritingValue = false;
      }
    }

    for (const name of CONTROL_BINDING_NAMES) {
      const value = readFieldStateBindingValue(fieldState, name, parent.errors);
      if (bindingUpdated(bindings, name, value)) {
        const propertyWasSet = host.setInputOnDirectives(
          name,
          value,
          name === 'name' ? isDefinedPredicate : undefined,
        );

        if (name === 'disabled' && parent.controlValueAccessor!.setDisabledState) {
          untracked(() => parent.controlValueAccessor!.setDisabledState!(value as boolean));
        } else if (!propertyWasSet && parent.elementAcceptsNativeProperty(name)) {
          // Fall back to native DOM properties.
          const domValue = formatDateForMinMax(name, value, parent.nativeFormElement.type);
          setNativeDomProperty(
            parent.renderer,
            parent.nativeFormElement,
            name,
            domValue as string | number | undefined,
          );
        }
      }
    }
  };
}

function isDefinedPredicate(value: unknown): boolean {
  return value == null;
}
