/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import {
  type ɵControlDirectiveHost as ControlDirectiveHost,
  type Signal,
  untracked,
  type WritableSignal,
} from '@angular/core';
import type {ValidationError} from '../api/rules';
import type {FieldNode} from '../field/node';
import {shallowArrayEquals} from '../util/array';
import {createParser} from '../util/parser';
import {
  bindingUpdated,
  CONTROL_BINDING_NAMES,
  createBindings,
  readFieldStateBindingValue,
  type ControlBindingKey,
} from './bindings';
import type {FormField} from './form_field';
import {InputValidityMonitor} from './input_validity_monitor';
import {
  formatDateForMinMax,
  getNativeControlValue,
  inputRequiresValidityTracking,
  isInput,
  isSelect,
  setNativeControlValue,
  setNativeDomProperty,
} from './native';
import {observeSelectMutations} from './select';

export function nativeControlCreate(
  host: ControlDirectiveHost,
  parent: FormField<unknown>,
  parseErrorsSource: WritableSignal<
    Signal<readonly ValidationError.WithoutFieldTree[]> | undefined
  >,
  validityMonitor: InputValidityMonitor,
): () => void {
  let updateMode = false;
  const input = parent.nativeFormElement;

  // The value last read from this control, kept until the next update pass. The control already
  // shows it, possibly as unfinished text (`60.`) that writing the value back would destroy.
  // An edit is never `undefined`.
  let ownEditValue: unknown;
  // The field that edit was made in, plus its path snapshot. Kept after the update pass if the
  // write was skipped, as the text has to be replaced once the control is bound to another field,
  // even one of equal value. Comparing `(root, pathKeys)` as a fallback avoids treating an
  // immutable array rebuild (which recreates the `FieldNode` at the same path) as a field switch.
  let ownEditNode: FieldNode | undefined;
  let ownEditPath: readonly string[] | undefined;

  // TODO: (perf) ok to always create this?
  const parser = createParser(
    // Read from the model value
    () => parent.state().value(),
    // Write to the buffered "control value"
    (rawValue: unknown) => {
      const node = parent.state() as unknown as FieldNode;
      if (untracked(node.structure.isOrphaned)) {
        return;
      }
      ownEditNode = node;
      ownEditPath = untracked(node.structure.pathKeys);
      ownEditValue = rawValue;
      node.controlValue.set(rawValue);
    },
    // Our parse function doesn't care about the raw value that gets passed in,
    // It just reads the newly parsed value directly off the input element.
    (_rawValue: unknown) => getNativeControlValue(input, parent.state().value, validityMonitor),
  );

  parseErrorsSource.set(parser.errors);
  parent.onReset = () => {
    parser.reset();
    ownEditNode = undefined;
    ownEditPath = undefined;
    ownEditValue = undefined;
    const value = parent.state().value();
    bindings['controlValue'] = value;
    setNativeControlValue(input, value);
  };

  // Use `addEventListener` so we only trigger ticks on signal changes.
  // See https://github.com/angular/angular/issues/61839.
  const nativeEl = host.nativeElement;
  // Pass undefined as the raw value since the parse function doesn't care about it.
  const onInput = () => parser.setRawValue(undefined);
  nativeEl.addEventListener('input', onInput);
  const onBlur = () => parent.state().markAsTouched();
  nativeEl.addEventListener('blur', onBlur);

  parent.destroyRef.onDestroy(() => {
    nativeEl.removeEventListener('input', onInput);
    nativeEl.removeEventListener('blur', onBlur);
  });

  // TODO: move extraction to first update pass?
  if (isInput(input) && inputRequiresValidityTracking(input)) {
    validityMonitor.watchValidity(parent.destroyRef, input, () => parser.setRawValue(undefined));
  }

  parent.registerAsBinding();

  // The native `<select>` tracks its `value` by keeping track of the selected `<option>`.
  // Therefore if we set the value to an arbitrary string *before* the corresponding option has been
  // created, the `<select>` will ignore it.
  //
  // This means that we need to know when an `<option>` is created, destroyed, or has its `value`
  // changed so that we can re-sync the `<select>` to the field state's value. We implement this
  // using a `MutationObserver` that we create to observe `<option>` changes.
  if (isSelect(input)) {
    observeSelectMutations(
      input,
      () => {
        // It's not legal to access `parent.state()` until update mode has run, but
        // `observeSelectMutations` may fire earlier. It's okay to ignore these early notifications
        // because we'll write `input.value` in that first update pass anyway.
        if (!updateMode) {
          return;
        }
        setNativeControlValue(input, parent.state().controlValue());
      },
      parent.destroyRef,
    );
  }

  const bindings = createBindings<ControlBindingKey | 'controlValue' | 'radioValue'>();

  return () => {
    const state = parent.state();

    for (const name of CONTROL_BINDING_NAMES) {
      const value = readFieldStateBindingValue(state, name);
      if (bindingUpdated(bindings, name, value)) {
        host.setInputOnDirectives(name, value);
        if (parent.elementAcceptsNativeProperty(name)) {
          const domValue = formatDateForMinMax(name, value, input.type);
          setNativeDomProperty(
            parent.renderer,
            input,
            name,
            domValue as string | number | boolean | undefined,
          );
        }
      }
    }

    // We need to update the value after setting the attributes as some attributes like min/max might prevent from setting the value
    const controlValue = state.controlValue();
    const controlValueChanged = bindingUpdated(bindings, 'controlValue', controlValue);
    const radioValueChanged =
      input.type === 'radio' && bindingUpdated(bindings, 'radioValue', input.value);

    const node = state as unknown as FieldNode;
    const sameField =
      ownEditNode === node ||
      (ownEditNode !== undefined &&
        ownEditNode.structure.root === node.structure.root &&
        shallowArrayEquals(ownEditPath!, untracked(node.structure.pathKeys)));
    const isOwnEdit =
      ownEditValue !== undefined && sameField && Object.is(ownEditValue, controlValue);
    const showsOtherField = ownEditNode !== undefined && !sameField;
    ownEditValue = undefined;

    if ((controlValueChanged && !isOwnEdit) || radioValueChanged || showsOtherField) {
      ownEditNode = undefined;
      ownEditPath = undefined;
      setNativeControlValue(input, controlValue);
    } else if (sameField && ownEditNode !== node) {
      ownEditNode = node;
    }

    updateMode = true;
  };
}
