/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Injector, signal} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {AbstractControl, FormArray, FormControlStatus, FormGroup} from '@angular/forms';
import {SignalFormControl} from '../../../compat/src/signal_form_control/signal_form_control';
import {disabled, required} from '../../../public_api';
import {SchemaFn} from '../../../src/api/types';

function createSignalFormControl<T>(value: T, schema?: SchemaFn<T>) {
  const injector = TestBed.inject(Injector);
  return new SignalFormControl(value, schema, {injector});
}

describe('SignalFormControl in FormGroup', () => {
  it('should reflect value and value changes', () => {
    const form = createSignalFormControl(10);
    const group = new FormGroup({
      n: form,
    });

    expect(group.value).toEqual({n: 10});
    form.setValue(20);
    expect(group.value).toEqual({n: 20});
  });

  it('should propagate patchValue updates from child to parent', () => {
    const form = createSignalFormControl(5);
    const value = form.sourceValue;
    const group = new FormGroup({
      n: form,
    });

    const emissions: any[] = [];
    group.valueChanges.subscribe((v) => emissions.push(v));

    form.patchValue(15);

    expect(group.value).toEqual({n: 15});
    expect(emissions).toEqual([{n: 15}]);
    expect(form.value).toBe(15);
    expect(value()).toBe(15);

    form.patchValue(25);

    expect(group.value).toEqual({n: 25});
    expect(emissions).toEqual([{n: 15}, {n: 25}]);
    expect(form.value).toBe(25);
    expect(value()).toBe(25);
  });

  it('should reflect validity changes', () => {
    const form = createSignalFormControl<number | undefined>(10, (p) => required(p));
    const group = new FormGroup({
      n: form,
    });

    expect(group.status).toBe('VALID');

    const statuses: FormControlStatus[] = [];
    group.statusChanges.subscribe((status) => statuses.push(status));

    form.setValue(undefined);
    expect(group.status).toBe('INVALID');

    form.setValue(10);
    expect(group.status).toBe('VALID');

    expect(statuses).toEqual(['INVALID', 'VALID']);
  });

  it('should update the group when an external rule changes validity', () => {
    const isRequired = signal(true);
    const child = createSignalFormControl<string>('', (p) =>
      required(p, {when: () => isRequired()}),
    );
    const group = new FormGroup({child});
    TestBed.tick();
    expect(group.invalid).toBe(true);

    const statuses: FormControlStatus[] = [];
    group.statusChanges.subscribe((status) => statuses.push(status));
    isRequired.set(false);
    TestBed.tick();
    expect(group.valid).toBe(true);

    isRequired.set(true);
    TestBed.tick();
    expect(group.invalid).toBe(true);
    expect(statuses).toEqual(['VALID', 'INVALID']);
  });

  it('should exclude and restore an array element when a disabled rule changes', () => {
    const isDisabled = signal(false);
    const child = createSignalFormControl<number>(1, (p) =>
      disabled(p, {when: () => isDisabled()}),
    );
    const array = new FormArray([child, createSignalFormControl(2)]);
    TestBed.tick();

    const values: number[][] = [];
    array.valueChanges.subscribe((value) => values.push(value));
    isDisabled.set(true);
    TestBed.tick();
    expect(array.value).toEqual([2]);

    isDisabled.set(false);
    TestBed.tick();
    expect(array.value).toEqual([1, 2]);
    expect(values).toEqual([[2], [1, 2]]);
  });

  it('should notify the parent once when a field tree write also changes validity', () => {
    const child = createSignalFormControl<string>('', (p) => required(p));
    const group = new FormGroup({child});
    TestBed.tick();

    const statuses: FormControlStatus[] = [];
    group.statusChanges.subscribe((status) => statuses.push(status));
    child.fieldTree().value.set('valid');
    expect(group.valid).toBe(true);
    TestBed.tick();
    expect(statuses).toEqual(['VALID']);
  });

  it('should respect emitEvent and onlySelf when the effects run', () => {
    const child = createSignalFormControl<string>('', (p) => required(p));
    const group = new FormGroup({child});
    TestBed.tick();

    const statuses: FormControlStatus[] = [];
    group.statusChanges.subscribe((status) => statuses.push(status));
    child.setValue('valid', {emitEvent: false});
    TestBed.tick();
    expect(group.valid).toBe(true);
    expect(statuses).toEqual([]);

    child.reset(undefined, {onlySelf: true});
    TestBed.tick();
    expect(group.value).toEqual({child: 'valid'});
    expect(statuses).toEqual([]);
  });

  it('should not suppress a signal update after synchronous writes in the same tick', () => {
    const child = createSignalFormControl('initial');
    const group = new FormGroup({child});
    TestBed.tick();

    const values: string[] = [];
    group.valueChanges.subscribe((value) => values.push(value.child));
    child.setValue('first');
    child.setValue('second');
    TestBed.tick();
    child.sourceValue.set('next');
    TestBed.tick();
    expect(values).toEqual(['first', 'second', 'next']);
  });

  it('should update signal when parent setValue is called', () => {
    const form = createSignalFormControl(10);
    const value = form.sourceValue;
    const group = new FormGroup({
      n: form,
    });

    group.setValue({n: 20});

    expect(value()).toBe(20);
    expect(form.value).toBe(20);
  });

  it('should update signal when parent patchValue is called', () => {
    const form = createSignalFormControl(10);
    const value = form.sourceValue;
    const group = new FormGroup({
      n: form,
    });

    group.patchValue({n: 30});

    expect(value()).toBe(30);
    expect(form.value).toBe(30);
  });

  it('should reset child value and state when parent reset is called', () => {
    const child = createSignalFormControl(10);
    const value = child.sourceValue;
    const group = new FormGroup({
      n: child,
    });

    child.markAsDirty();
    child.markAsTouched();
    expect(child.dirty).toBe(true);
    expect(child.touched).toBe(true);

    group.reset({n: 50});

    expect(value()).toBe(50);
    expect(child.dirty).toBe(false);
    expect(child.touched).toBe(false);
  });

  it('should mark child as touched when parent markAllAsTouched is called', () => {
    const form = createSignalFormControl(10);
    const group = new FormGroup({
      n: form,
    });

    expect(form.touched).toBe(false);
    group.markAllAsTouched();
    expect(form.touched).toBe(true);
  });

  it('should mark child as pristine when parent markAsPristine is called', () => {
    const form = createSignalFormControl(10);
    const group = new FormGroup({
      n: form,
    });

    form.markAsDirty();
    expect(form.dirty).toBe(true);

    group.markAsPristine();

    expect(form.dirty).toBe(false);
    expect(form.pristine).toBe(true);
  });

  it('should mark child as untouched when parent markAsUntouched is called', () => {
    const form = createSignalFormControl(10);
    const group = new FormGroup({
      n: form,
    });

    form.markAsTouched();
    expect(form.touched).toBe(true);

    group.markAsUntouched();

    expect(form.touched).toBe(false);
  });

  it('should include child value in parent getRawValue', () => {
    const form = createSignalFormControl(10);
    const group = new FormGroup({
      n: form,
    });

    expect(group.getRawValue()).toEqual({n: 10});

    form.setValue(99);
    expect(group.getRawValue()).toEqual({n: 99});
  });

  it('should support cross-field validators on parent', () => {
    const form = createSignalFormControl(10);
    const group = new FormGroup(
      {
        n: form,
      },
      {
        validators: (g) => {
          const val = g.get('n')?.value;
          return val > 5 ? null : {min: true};
        },
      },
    );

    expect(group.valid).toBe(true);

    form.setValue(1);

    expect(group.valid).toBe(false);
    expect(group.errors).toEqual({min: true});
  });

  it('should allow retrieving child control using get()', () => {
    const form = createSignalFormControl(10);
    const group = new FormGroup({
      n: form,
    });

    const retrieved = group.get('n');
    expect(retrieved).toBe(form);
    expect(retrieved?.value).toBe(10);
  });

  it('should emit parent statusChanges when child validity changes', () => {
    const form = createSignalFormControl<number | undefined>(10, (p) => required(p));
    const group = new FormGroup({
      n: form,
    });

    const statuses: FormControlStatus[] = [];
    group.statusChanges.subscribe((s) => statuses.push(s));

    form.setValue(undefined);

    expect(statuses).toContain('INVALID');
    expect(group.status).toBe('INVALID');
  });

  it('should pass sourceControl correctly when signal value changes synchronously', () => {
    const form = createSignalFormControl(10);
    const group = new FormGroup({
      n: form,
    });

    const sourceControls: any[] = [];
    group.events.subscribe((event: any) => {
      if (event.source) {
        sourceControls.push(event.source);
      }
    });

    form.fieldTree().value.set(20);
    expect(sourceControls[0]).toBe(form);
  });

  it('should not notify parent when onlySelf is true', () => {
    const form = createSignalFormControl(10);
    const value = form.sourceValue;
    const group = new FormGroup({
      n: form,
    });

    const parentEmissions: unknown[] = [];
    group.valueChanges.subscribe((v) => parentEmissions.push(v));

    form.setValue(20, {onlySelf: true});

    expect(parentEmissions.length).toBe(0);
    expect(group.value).toEqual({n: 10});

    expect(value()).toBe(20);
    expect(form.value).toBe(20);
  });

  describe('integration with parent', () => {
    it('should synchronize value with parent FormGroup immediately', () => {
      const child = createSignalFormControl('meow');
      const group = new FormGroup({
        child: child,
      });

      child.fieldTree().value.set('wuf');
      expect(group.value).toEqual({child: 'wuf'});
    });

    it('should synchronize nested value with parent FormGroup immediately', () => {
      const child = createSignalFormControl({name: 'pirojok', says: 'meow'});
      const group = new FormGroup({
        child: child,
      });

      child.fieldTree.says().value.set('wuf');
      expect(group.value).toEqual({child: {name: 'pirojok', says: 'wuf'}});
    });

    it('should synchronize multiple value sets with parent FormGroup immediately', () => {
      const child = createSignalFormControl({name: 'a', count: 0});
      const group = new FormGroup({child});

      child.fieldTree.name().value.set('b');
      expect(group.value).toEqual({child: {name: 'b', count: 0}});

      child.fieldTree.count().value.set(1);
      expect(group.value).toEqual({child: {name: 'b', count: 1}});

      child.fieldTree.name().value.set('c');
      expect(group.value).toEqual({child: {name: 'c', count: 1}});

      child.fieldTree.count().value.set(2);
      expect(group.value).toEqual({child: {name: 'c', count: 2}});
    });

    it('should return the same child fieldTree instance on repeated access', () => {
      const child = createSignalFormControl({name: 'test', count: 0});

      const name1 = child.fieldTree.name;
      const name2 = child.fieldTree.name;

      expect(name1 === name2).toBe(true);
    });

    it('should return the same fieldState instance on repeated calls', () => {
      const child = createSignalFormControl({name: 'test', count: 0});

      const state1 = child.fieldTree();
      const state2 = child.fieldTree();

      expect(state1 === state2).toBe(true);
    });

    it('should return the same child fieldState instance on repeated calls', () => {
      const child = createSignalFormControl({name: 'test', count: 0});

      const state1 = child.fieldTree.name();
      const state2 = child.fieldTree.name();

      expect(state1 === state2).toBe(true);
    });

    describe('array fieldTree', () => {
      it('should access length property', () => {
        const child = createSignalFormControl(['a', 'b', 'c']);

        expect(child.fieldTree.length).toBe(3);
      });

      it('should access element children via index', () => {
        const child = createSignalFormControl(['first', 'second', 'third']);

        expect(child.fieldTree[0]().value()).toBe('first');
        expect(child.fieldTree[1]().value()).toBe('second');
        expect(child.fieldTree[2]().value()).toBe('third');
      });

      it('should set element value via index', () => {
        const child = createSignalFormControl(['a', 'b', 'c']);
        const group = new FormGroup({child});

        child.fieldTree[1]().value.set('updated');

        expect(group.value).toEqual({child: ['a', 'updated', 'c']});
      });

      it('should iterate over object fields', () => {
        const child = createSignalFormControl({x: 'a', y: 'b', z: 'c'});
        const values: string[] = [];

        for (const [, field] of child.fieldTree) {
          values.push(field!().value());
        }

        expect(values).toEqual(['a', 'b', 'c']);
      });
    });

    it('should propagate validity to parent FormGroup immediately', () => {
      const child = createSignalFormControl<string>('meow-meow', (p) => required(p));
      const group = new FormGroup({
        child: child,
      });

      expect(group.valid).withContext('Valid initially').toBe(true);
      child.fieldTree().value.set('');
      expect(group.valid).withContext('Invalid immediately on value change').toBe(false);
      group.controls.child.setValue('meow');
      expect(group.valid).withContext('Valid initially').toBe(true);
    });

    describe('FormArray', () => {
      it('should synchronize value with parent FormArray immediately', () => {
        const child = createSignalFormControl('meow');
        const array = new FormArray([child]);

        child.fieldTree().value.set('wuf');
        expect(array.value).toEqual(['wuf']);
      });

      it('should propagate validity to parent FormArray immediately', () => {
        const child = createSignalFormControl<string>('valid', (p) => required(p));
        const array = new FormArray([child]);

        expect(array.valid).withContext('Valid initially').toBe(true);
        child.fieldTree().value.set('');
        expect(array.valid).withContext('Invalid immediately on value change').toBe(false);
        array.at(0).setValue('meow');
        expect(array.valid).withContext('Valid initially').toBe(true);
      });
    });

    describe('updateOn', () => {
      it('should throw error when parent FormGroup has updateOn: "blur"', () => {
        const child = createSignalFormControl('meow');
        expect(() => new FormGroup({child}, {updateOn: 'blur'})).toThrowError(
          /SignalFormControl does not support the "updateOn: 'blur'" option inherited from its parent/,
        );
      });

      it('should throw error when parent FormGroup has updateOn: "submit"', () => {
        const child = createSignalFormControl('meow');
        expect(() => new FormGroup({child}, {updateOn: 'submit'})).toThrowError(
          /SignalFormControl does not support the "updateOn: 'submit'" option inherited from its parent/,
        );
      });

      it('should throw error when added to a FormGroup with updateOn: "blur"', () => {
        const group = new FormGroup({}, {updateOn: 'blur'});
        const child = createSignalFormControl('meow');
        expect(() => group.addControl('child', child)).toThrowError(
          /SignalFormControl does not support the "updateOn: 'blur'" option inherited from its parent/,
        );
      });

      it('should throw error when setControl in a FormGroup with updateOn: "blur"', () => {
        const group = new FormGroup({}, {updateOn: 'blur'});
        const child = createSignalFormControl('meow');
        expect(() => group.setControl('child', child)).toThrowError(
          /SignalFormControl does not support the "updateOn: 'blur'" option inherited from its parent/,
        );
      });

      it('should throw error when parent FormArray has updateOn: "blur"', () => {
        const child = createSignalFormControl('meow');
        expect(() => new FormArray([child], {updateOn: 'blur'})).toThrowError(
          /SignalFormControl does not support the "updateOn: 'blur'" option inherited from its parent/,
        );
      });

      it('should throw error when pushed into a FormArray with updateOn: "blur"', () => {
        const array = new FormArray<AbstractControl>([], {updateOn: 'blur'});
        const child = createSignalFormControl('meow');
        expect(() => array.push(child)).toThrowError(
          /SignalFormControl does not support the "updateOn: 'blur'" option inherited from its parent/,
        );
      });

      it('should not throw error when parent FormGroup has default updateOn ("change")', () => {
        const child = createSignalFormControl('meow');
        expect(() => new FormGroup({child})).not.toThrow();
        expect(() => new FormGroup({child}, {updateOn: 'change'})).not.toThrow();
      });
    });
  });
});
