/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  ApplicationRef,
  effect,
  Injector,
  resource,
  runInInjectionContext,
  signal,
} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {
  AbstractControl,
  ControlEvent,
  FormArray,
  FormControl,
  FormControlStatus,
  FormGroup,
  FormResetEvent,
  PristineChangeEvent,
  TouchedChangeEvent,
} from '@angular/forms';
import {disabled, required, schema, validateAsync, ValidationError} from '@angular/forms/signals';
import {SchemaFn} from '../../../src/api/types';
import {SignalFormControl} from '../../../compat';

function createSignalFormControl<T>(initialValue: T, schema?: SchemaFn<T>) {
  const injector = TestBed.inject(Injector);

  return new SignalFormControl(initialValue, schema, {injector});
}

describe('SignalFormControl', () => {
  describe('value and state access', () => {
    it('should have the same value as the signal', () => {
      const form = createSignalFormControl(10);

      expect(form.value).toBe(10);
      form.setValue(20);
      expect(form.value).toBe(20);
    });

    it('should expose fieldTree', () => {
      const form = createSignalFormControl(10);
      expect(form.fieldTree().value()).toBe(10);

      form.setValue(20);
      expect(form.fieldTree().value()).toBe(20);
    });

    it('should return value for getRawValue', () => {
      const form = createSignalFormControl(10);
      expect(form.getRawValue()).toBe(10);
    });
  });

  describe('validation', () => {
    it('should validate', () => {
      const form = createSignalFormControl<string>('', (p) => {
        required(p);
      });

      expect(form.valid).toBe(false);

      form.setValue('pirojok');
      expect(form.valid).toBe(true);

      form.setValue('');
      expect(form.valid).toBe(false);
    });

    it('should expose validation errors through the errors getter', () => {
      const form = createSignalFormControl<string>('', (p) => {
        required(p);
      });

      const errors = form.errors;
      expect(errors).not.toBeNull();
      expect(errors!['required']).toEqual(jasmine.objectContaining({kind: 'required'}));

      form.setValue(1);
      expect(form.errors).toBeNull();
    });

    it('should expose pending status for async validators', async () => {
      let deferred = Promise.withResolvers<ValidationError[]>();
      const resolveNext = (errors: ValidationError[]) => {
        TestBed.tick();
        deferred.resolve(errors);
        deferred = Promise.withResolvers<ValidationError[]>();
      };

      const form = createSignalFormControl('initial', (p) => {
        validateAsync(p, {
          params: ({value}) => value(),
          factory: (params) =>
            resource({
              params,
              loader: () => deferred.promise,
            }),
          onSuccess: (errors) => errors,
          onError: () => null,
        });
      });
      const appRef = TestBed.inject(ApplicationRef);

      expect(form.pending).toBe(true);
      expect(form.status).toBe('PENDING');

      resolveNext([]);
      await appRef.whenStable();

      expect(form.pending).toBe(false);
      expect(form.status).toBe('VALID');

      form.setValue('invalid');

      expect(form.pending).toBe(true);
      expect(form.status).toBe('PENDING');

      resolveNext([{kind: 'async-invalid'}]);
      await appRef.whenStable();

      expect(form.pending).toBe(false);
      expect(form.status).toBe('INVALID');
      expect(form.errors?.['async-invalid']).toEqual(
        jasmine.objectContaining({kind: 'async-invalid'}),
      );
    });

    it('should support disabled via rules', () => {
      const form = createSignalFormControl(10, (p) => {
        disabled(p, {when: ({value}) => value() > 15});
      });

      expect(form.disabled).toBe(false);
      expect(form.status).toBe('VALID');

      form.setValue(20);

      expect(form.disabled).toBe(true);
      expect(form.status).toBe('DISABLED');
    });
  });

  describe('status management (dirty/touched)', () => {
    it('should support markAsTouched', () => {
      const form = createSignalFormControl(10);

      expect(form.touched).toBe(false);
      form.markAsTouched();
      expect(form.touched).toBe(true);
    });

    it('should support markAsDirty', () => {
      const form = createSignalFormControl(10);

      expect(form.dirty).toBe(false);
      form.markAsDirty();
      expect(form.dirty).toBe(true);
    });

    it('should support markAsPristine', () => {
      const form = createSignalFormControl(10);

      form.markAsDirty();
      expect(form.dirty).toBe(true);

      form.markAsPristine();
      expect(form.dirty).toBe(false);
    });

    it('should preserve touched state when markAsPristine is called', () => {
      const form = createSignalFormControl(10);

      form.markAsDirty();
      form.markAsTouched();
      expect(form.dirty).toBe(true);
      expect(form.touched).toBe(true);

      form.markAsPristine();
      expect(form.dirty).toBe(false);
      expect(form.touched).toBe(true);
    });

    it('should support markAsUntouched', () => {
      const form = createSignalFormControl(10);

      form.markAsTouched();
      expect(form.touched).toBe(true);

      form.markAsUntouched();
      expect(form.touched).toBe(false);
    });

    it('should preserve dirty state when markAsUntouched is called', () => {
      const form = createSignalFormControl(10);

      form.markAsDirty();
      form.markAsTouched();
      expect(form.dirty).toBe(true);
      expect(form.touched).toBe(true);

      form.markAsUntouched();
      expect(form.touched).toBe(false);
      expect(form.dirty).toBe(true);
    });

    it('should propagate dirty status to parent FormGroup immediately', () => {
      const child = createSignalFormControl('meow');
      const group = new FormGroup({
        child: child,
      });

      expect(group.dirty).toBe(false);
      child.markAsDirty();
      expect(group.dirty).toBe(true);
    });

    it('should not propagate dirty status to parent when onlySelf is true', () => {
      const child = createSignalFormControl('meow');
      const group = new FormGroup({child});

      child.markAsDirty({onlySelf: true});
      TestBed.tick();

      expect(child.dirty).toBe(true);
      expect(group.dirty).toBe(false);
    });

    it('should propagate touched status to parent FormGroup immediately', () => {
      const child = createSignalFormControl('meow');
      const group = new FormGroup({
        child: child,
      });

      expect(group.touched).toBe(false);
      child.markAsTouched();
      expect(group.touched).toBe(true);
    });

    it('should not propagate touched status to parent when onlySelf is true', () => {
      const child = createSignalFormControl('meow');
      const group = new FormGroup({child});

      child.markAsTouched({onlySelf: true});
      TestBed.tick();

      expect(child.touched).toBe(true);
      expect(group.touched).toBe(false);
    });

    it('should not propagate pristine status to parent when onlySelf is true', () => {
      const child = createSignalFormControl('meow');
      const group = new FormGroup({child});

      group.markAsDirty();
      expect(group.dirty).toBe(true);

      child.markAsPristine({onlySelf: true});
      TestBed.tick();

      expect(child.pristine).toBe(true);
      expect(group.dirty).toBe(true);
    });

    it('should not propagate untouched status to parent when onlySelf is true', () => {
      const child = createSignalFormControl('meow');
      const group = new FormGroup({child});

      group.markAsTouched();
      expect(group.touched).toBe(true);

      child.markAsUntouched({onlySelf: true});
      TestBed.tick();

      expect(child.untouched).toBe(true);
      expect(group.touched).toBe(true);
    });

    it('should propagate dirty status to parent FormGroup from fieldTree update', () => {
      const child = createSignalFormControl('meow');
      const group = new FormGroup({
        child: child,
      });

      expect(group.dirty).toBe(false);
      child.fieldTree().markAsDirty();
      TestBed.tick();
      expect(group.dirty).toBe(true);
    });

    it('should keep sibling touched and dirty state when marked as untouched and pristine', () => {
      const child = createSignalFormControl('meow');
      const sibling = new FormControl('woof');
      const group = new FormGroup({child, sibling});
      child.markAsTouched();
      child.markAsDirty();
      sibling.markAsTouched();
      sibling.markAsDirty();

      child.markAsUntouched();
      child.markAsPristine();
      TestBed.tick();

      expect(sibling.touched).toBe(true);
      expect(sibling.dirty).toBe(true);
      expect(group.touched).toBe(true);
      expect(group.dirty).toBe(true);
    });

    it('should keep sibling touched and dirty state when the fieldTree is reset', () => {
      const child = createSignalFormControl('meow');
      const sibling = new FormControl('woof');
      const group = new FormGroup({child, sibling});
      child.fieldTree().markAsTouched();
      child.fieldTree().markAsDirty();
      TestBed.tick();
      sibling.markAsTouched();
      sibling.markAsDirty();

      child.fieldTree().reset();
      TestBed.tick();

      expect(sibling.touched).toBe(true);
      expect(sibling.dirty).toBe(true);
      expect(group.touched).toBe(true);
      expect(group.dirty).toBe(true);
    });

    it('should reset parent touched and dirty state when the fieldTree is reset', () => {
      const child = createSignalFormControl('meow');
      const group = new FormGroup({child, sibling: new FormControl('woof')});
      child.fieldTree().markAsTouched();
      child.fieldTree().markAsDirty();
      TestBed.tick();
      expect(group.touched).toBe(true);
      expect(group.dirty).toBe(true);

      child.fieldTree().reset();
      TestBed.tick();

      expect(group.touched).toBe(false);
      expect(group.dirty).toBe(false);
    });

    it('should recompute touched and dirty state of all ancestors', () => {
      const child = createSignalFormControl('meow');
      const group = new FormGroup({child, sibling: new FormControl('woof')});
      const outer = new FormGroup({group});
      child.markAsTouched();
      child.markAsDirty();

      child.markAsUntouched();
      child.markAsPristine();

      expect(group.touched).toBe(false);
      expect(group.dirty).toBe(false);
      expect(outer.touched).toBe(false);
      expect(outer.dirty).toBe(false);
    });

    it('should not change parent or sibling touched and dirty state when added to a form', () => {
      // Touched and dirty directly, without touched or dirty children.
      const array = new FormArray<AbstractControl>([]);
      array.markAsTouched();
      array.markAsDirty();
      // Touched and dirty through a sibling.
      const sibling = new FormControl('woof');
      const group = new FormGroup<{[key: string]: AbstractControl}>({sibling});
      sibling.markAsTouched();
      sibling.markAsDirty();
      const events: ControlEvent[] = [];
      array.events.subscribe((event) => events.push(event));
      group.events.subscribe((event) => events.push(event));

      array.push(createSignalFormControl('meow'));
      group.addControl('child', createSignalFormControl('meow'));
      TestBed.tick();

      expect(array.touched).toBe(true);
      expect(array.dirty).toBe(true);
      expect(sibling.touched).toBe(true);
      expect(sibling.dirty).toBe(true);
      expect(group.touched).toBe(true);
      expect(group.dirty).toBe(true);
      expect(
        events.filter((e) => e instanceof TouchedChangeEvent || e instanceof PristineChangeEvent),
      ).toEqual([]);
    });

    it('should notify the parent once per touched change', () => {
      const child = createSignalFormControl('meow');
      const group = new FormGroup({child});
      const touched: boolean[] = [];
      group.events.subscribe((event) => {
        if (event instanceof TouchedChangeEvent) {
          touched.push(event.touched);
        }
      });

      child.markAsTouched();
      TestBed.tick();
      child.markAsUntouched();
      TestBed.tick();

      expect(touched).toEqual([true, false]);
    });

    it('should not notify the parent again when the parent marks it as untouched', () => {
      const child = createSignalFormControl('meow');
      const group = new FormGroup({child});
      child.markAsTouched();
      TestBed.tick();
      const touched: boolean[] = [];
      group.events.subscribe((event) => {
        if (event instanceof TouchedChangeEvent) {
          touched.push(event.touched);
        }
      });

      group.markAsUntouched();
      TestBed.tick();

      expect(child.touched).toBe(false);
      expect(touched).toEqual([false]);
    });

    it('should not track signals read by parent event subscribers', () => {
      const child = createSignalFormControl('meow');
      const group = new FormGroup({child});
      const other = signal(0);
      group.events.subscribe(() => other());
      const childEvents: ControlEvent[] = [];
      child.events.subscribe((event) => childEvents.push(event));
      child.fieldTree().markAsTouched();
      child.fieldTree().markAsDirty();
      TestBed.tick();
      childEvents.length = 0;

      other.set(1);
      TestBed.tick();

      expect(childEvents).toEqual([]);
    });
  });

  describe('observables and events', () => {
    it('should emit valueChanges when the value updates', () => {
      const form = createSignalFormControl(10);
      const emissions: number[] = [];

      form.valueChanges.subscribe((v: number) => emissions.push(v));

      form.setValue(20);
      TestBed.tick();
      expect(emissions).toEqual([20]);

      form.setValue(30);
      TestBed.tick();
      expect(emissions).toEqual([20, 30]);
    });

    it('should emit statusChanges when validity toggles', () => {
      const form = createSignalFormControl<number | undefined>(undefined, (p) => {
        required(p);
      });
      const statuses: FormControlStatus[] = [];

      form.statusChanges.subscribe((status: FormControlStatus) => statuses.push(status));

      form.setValue(1);
      TestBed.tick();
      expect(statuses).toEqual(['VALID']);

      form.setValue(undefined);
      TestBed.tick();
      expect(statuses).toEqual(['VALID', 'INVALID']);

      form.setValue(10);
      TestBed.tick();
      expect(statuses).toEqual(['VALID', 'INVALID', 'VALID']);
    });

    it('should NOT track signals read inside statusChanges subscription', () => {
      const form = createSignalFormControl<number | undefined>(undefined, (p) => {
        required(p);
      });
      const otherSignal = signal(0);
      const callback = jasmine.createSpy('statusChanges').and.callFake(() => {
        otherSignal(); // Read another signal
      });

      const appRef = TestBed.inject(ApplicationRef);
      appRef.tick(); // Flush effects

      form.statusChanges.subscribe(callback);

      form.setValue(1);
      appRef.tick();
      expect(callback).toHaveBeenCalledTimes(1);
      callback.calls.reset();

      // Update the other signal - this should NOT trigger the statusChanges emission if untracked is used
      otherSignal.set(1);
      appRef.tick();
      expect(callback).not.toHaveBeenCalled();
    });

    it('should NOT track signals read inside valueChanges subscription', () => {
      const form = createSignalFormControl(10);
      const otherSignal = signal(0);
      const callback = jasmine.createSpy('valueChanges').and.callFake(() => {
        otherSignal();
      });

      const appRef = TestBed.inject(ApplicationRef);
      appRef.tick();

      form.valueChanges.subscribe(callback);

      form.setValue(20);
      appRef.tick();
      expect(callback).toHaveBeenCalledWith(20);
      callback.calls.reset();

      otherSignal.set(1);
      appRef.tick();
      expect(callback).not.toHaveBeenCalled();
    });

    it('should NOT track signals read inside events subscription', () => {
      const form = createSignalFormControl(10);
      const otherSignal = signal(0);
      const callback = jasmine.createSpy('events').and.callFake(() => {
        otherSignal();
      });

      const appRef = TestBed.inject(ApplicationRef);
      appRef.tick();

      form.events.subscribe(callback);

      form.setValue(20);
      appRef.tick();
      expect(callback).toHaveBeenCalled();
      callback.calls.reset();

      otherSignal.set(1);
      appRef.tick();
      expect(callback).not.toHaveBeenCalled();
    });

    it('should emit ValueChangeEvent on events observable', () => {
      const form = createSignalFormControl(10);
      const events: any[] = [];

      form.events.subscribe((e: ControlEvent<number>) => events.push(e));

      form.setValue(20);
      TestBed.tick();

      const valueEvents = events.filter((e) => e.constructor.name === 'ValueChangeEvent');
      expect(valueEvents.length).toBeGreaterThan(0);
      expect(valueEvents[valueEvents.length - 1].value).toBe(20);
    });

    it('should emit StatusChangeEvent on events observable when status changes', () => {
      const form = createSignalFormControl<number | undefined>(10, (p) => required(p));

      TestBed.tick();

      const events: any[] = [];
      form.events.subscribe((e: ControlEvent<number | undefined>) => events.push(e));

      form.setValue(undefined);
      TestBed.tick();

      const statusEvents = events.filter((e) => e.constructor.name === 'StatusChangeEvent');
      expect(statusEvents.length).toBeGreaterThan(0);
      expect(statusEvents[statusEvents.length - 1].status).toBe('INVALID');
    });

    it('should emit TouchedChangeEvent on events observable', () => {
      const form = createSignalFormControl(10);

      TestBed.tick();

      const events: any[] = [];
      form.events.subscribe((e: ControlEvent<number>) => events.push(e));

      form.markAsTouched();
      TestBed.tick();

      expect(events.length).toBe(1);
      expect(events[0].touched).toBe(true);
    });

    it('should emit PristineChangeEvent on events observable when dirty changes', () => {
      const form = createSignalFormControl(10);

      TestBed.tick();

      const events: any[] = [];
      form.events.subscribe((e: ControlEvent<number>) => events.push(e));
      form.markAsDirty();
      TestBed.tick();

      expect(events.length).toBe(1);
      expect(events[0].pristine).toBe(false);
    });
  });

  describe('reset', () => {
    it('should reset touched and dirty state', () => {
      const form = createSignalFormControl(10);

      form.markAsTouched();
      form.markAsDirty();
      expect(form.touched).toBe(true);
      expect(form.dirty).toBe(true);

      form.reset(10);
      expect(form.touched).toBe(false);
      expect(form.dirty).toBe(false);
      expect(form.value).toBe(10);
    });

    it('should reset with a new value', () => {
      const form = createSignalFormControl('pirojok');

      form.markAsTouched();
      form.markAsDirty();

      form.reset('buterbrod');
      expect(form.value).toBe('buterbrod');
      expect(form.sourceValue()).toBe('buterbrod');
      expect(form.touched).toBe(false);
      expect(form.dirty).toBe(false);
    });

    it('should throw when boxed value is passed to reset', () => {
      const form = createSignalFormControl(10);
      expect(() => form.reset({value: 20, disabled: true})).toThrowError(
        /Imperatively changing enabled\/disabled status in form control is not supported/,
      );

      expect(() => form.reset({value: 20, disabled: false})).toThrowError(
        /Imperatively changing enabled\/disabled status in form control is not supported/,
      );
    });

    it('should NOT unbox value in reset if it has extra keys', () => {
      const form = createSignalFormControl<any>(10);
      const complexValue = {value: 20, disabled: true, extra: 1};
      form.reset(complexValue);
      expect(form.value).toEqual(complexValue);
    });

    it('should emit FormResetEvent on reset', () => {
      const form = createSignalFormControl(10);
      const events: any[] = [];
      form.events.subscribe((e: ControlEvent<number>) => events.push(e));

      form.reset(20);
      expect(events.length).toBe(1);
      expect(events[0] instanceof FormResetEvent).toBe(true);
    });

    it('should NOT emit FormResetEvent on reset when emitEvent is false', () => {
      const form = createSignalFormControl(10);
      const events: any[] = [];
      form.events.subscribe((e: ControlEvent<number>) => events.push(e));

      form.reset(20, {emitEvent: false});
      expect(events.length).toBe(0);
    });

    it('should reset to initial value when no value is provided', () => {
      const form = createSignalFormControl('initial');

      form.setValue('changed');
      expect(form.value).toBe('changed');

      form.reset();
      expect(form.value).toBe('initial');
    });

    it('should keep sibling touched and dirty state', () => {
      const child = createSignalFormControl('meow');
      const sibling = new FormControl('woof');
      const group = new FormGroup({child, sibling});
      child.markAsTouched();
      child.markAsDirty();
      sibling.markAsTouched();
      sibling.markAsDirty();

      child.reset();
      TestBed.tick();

      expect(sibling.touched).toBe(true);
      expect(sibling.dirty).toBe(true);
      expect(group.touched).toBe(true);
      expect(group.dirty).toBe(true);
    });

    it('should update parent touched and dirty state synchronously', () => {
      const child = createSignalFormControl('meow');
      const group = new FormGroup({child});
      child.markAsTouched();
      child.markAsDirty();

      child.reset();

      expect(group.touched).toBe(false);
      expect(group.dirty).toBe(false);
    });

    it('should not update parent touched and dirty state when onlySelf is true', () => {
      const child = createSignalFormControl('meow');
      const group = new FormGroup({child});
      child.markAsTouched();
      child.markAsDirty();

      child.reset(undefined, {onlySelf: true});
      TestBed.tick();

      expect(child.touched).toBe(false);
      expect(child.dirty).toBe(false);
      expect(group.touched).toBe(true);
      expect(group.dirty).toBe(true);
    });
  });

  describe('unsupported methods', () => {
    it('should throw error when calling disable()', () => {
      const form = createSignalFormControl(10);
      expect(() => form.disable()).toThrowError(
        /Imperatively changing enabled\/disabled status in form control is not supported/,
      );
    });

    it('should throw error when calling enable()', () => {
      const form = createSignalFormControl(10);
      expect(() => form.enable()).toThrowError(
        /Imperatively changing enabled\/disabled status in form control is not supported/,
      );
    });

    it('should throw error when calling setValidators()', () => {
      const form = createSignalFormControl(10);
      expect(() => form.setValidators(null)).toThrowError(
        /Dynamically adding and removing validators is not supported/,
      );
    });

    it('should throw error when calling setAsyncValidators()', () => {
      const form = createSignalFormControl(10);
      expect(() => form.setAsyncValidators(null)).toThrowError(
        /Dynamically adding and removing validators is not supported/,
      );
    });

    it('should throw error when calling addValidators()', () => {
      const form = createSignalFormControl(10);
      expect(() => form.addValidators([])).toThrowError(
        /Dynamically adding and removing validators is not supported/,
      );
    });

    it('should throw error when calling addAsyncValidators()', () => {
      const form = createSignalFormControl(10);
      expect(() => form.addAsyncValidators([])).toThrowError(
        /Dynamically adding and removing validators is not supported/,
      );
    });

    it('should throw error when calling removeValidators()', () => {
      const form = createSignalFormControl(10);
      expect(() => form.removeValidators([])).toThrowError(
        /Dynamically adding and removing validators is not supported/,
      );
    });

    it('should throw error when calling removeAsyncValidators()', () => {
      const form = createSignalFormControl(10);
      expect(() => form.removeAsyncValidators([])).toThrowError(
        /Dynamically adding and removing validators is not supported/,
      );
    });

    it('should throw error when calling clearValidators()', () => {
      const form = createSignalFormControl(10);
      expect(() => form.clearValidators()).toThrowError(
        /Dynamically adding and removing validators is not supported/,
      );
    });

    it('should throw error when calling clearAsyncValidators()', () => {
      const form = createSignalFormControl(10);
      expect(() => form.clearAsyncValidators()).toThrowError(
        /Dynamically adding and removing validators is not supported/,
      );
    });

    it('should throw error when calling setErrors()', () => {
      const form = createSignalFormControl(10);
      expect(() => form.setErrors(null)).toThrowError(
        /Imperatively setting errors is not supported in signal forms/,
      );
    });

    it('should throw error when calling markAsPending()', () => {
      const form = createSignalFormControl(10);
      expect(() => form.markAsPending()).toThrowError(
        /Imperatively marking as pending is not supported in signal forms/,
      );
    });

    it('should throw error when setting dirty directly', () => {
      const form = createSignalFormControl(10);
      expect(() => ((form as any).dirty = true)).toThrowError(
        /Setting dirty directly is not supported. Instead use markAsDirty\(\)/,
      );
    });

    it('should throw error when setting pristine directly', () => {
      const form = createSignalFormControl(10);
      expect(() => ((form as any).pristine = true)).toThrowError(
        /Setting pristine directly is not supported. Instead use reset\(\)/,
      );
    });

    it('should throw error when setting touched directly', () => {
      const form = createSignalFormControl(10);
      expect(() => ((form as any).touched = true)).toThrowError(
        /Setting touched directly is not supported. Instead use markAsTouched\(\) or reset\(\)/,
      );
    });

    it('should throw error when setting untouched directly', () => {
      const form = createSignalFormControl(10);
      expect(() => ((form as any).untouched = true)).toThrowError(
        /Setting untouched directly is not supported. Instead use reset\(\)/,
      );
    });

    it('should throw error when updateOn option is passed directly to constructor', () => {
      expect(() => createSignalFormControl(10, {updateOn: 'blur'} as any)).toThrowError(
        /SignalFormControl does not support the "updateOn: 'blur'" option/,
      );
    });

    it('should return "change" for updateOn', () => {
      const form = createSignalFormControl(10);
      expect(form.updateOn).toBe('change');
    });
  });

  describe('callback registration', () => {
    it('should call registered onDisabledChange callback when disabled state changes', () => {
      const form = createSignalFormControl(10, (p) => {
        disabled(p, {when: ({value}) => value() > 15});
      });
      const callback = jasmine.createSpy('onDisabledChange');

      form.registerOnDisabledChange(callback);
      TestBed.inject(ApplicationRef).tick();

      expect(callback).toHaveBeenCalledWith(false);
      callback.calls.reset();

      form.setValue(20);
      TestBed.inject(ApplicationRef).tick();

      expect(callback).toHaveBeenCalledWith(true);
    });

    it('should NOT track signals read inside onDisabledChange callback', () => {
      const form = createSignalFormControl(10, (p) => {
        disabled(p, {when: ({value}) => value() > 15});
      });
      const otherSignal = signal(0);
      const callback = jasmine.createSpy('onDisabledChange').and.callFake(() => {
        otherSignal(); // Read another signal
      });

      form.registerOnDisabledChange(callback);
      const appRef = TestBed.inject(ApplicationRef);
      appRef.tick();

      expect(callback).toHaveBeenCalledTimes(1);
      callback.calls.reset();

      // Update the other signal - this should NOT trigger the callback
      otherSignal.set(1);
      appRef.tick();
      expect(callback).not.toHaveBeenCalled();

      // Sanity check: update the form value to trigger disabled change
      form.setValue(20);
      appRef.tick();
      expect(callback).toHaveBeenCalledWith(true);
    });
  });

  describe('effects and loops', () => {
    it('should NOT cause an infinite loop when an effect reads dirty and calls markAsUntouched', () => {
      const form = createSignalFormControl(10);
      const appRef = TestBed.inject(ApplicationRef);

      form.markAsDirty();
      appRef.tick();

      effect(
        () => {
          if (form.dirty) {
            form.markAsUntouched();
          }
        },
        {injector: TestBed.inject(Injector)},
      );

      // In current implementation this will loop because markAsUntouched calls reset()
      // which sets dirty=false and then back to true.
      appRef.tick();
    });

    it('should NOT cause an infinite loop when an effect reads touched and calls markAsPristine', () => {
      const form = createSignalFormControl(10);
      const appRef = TestBed.inject(ApplicationRef);

      form.markAsTouched();
      appRef.tick();

      effect(
        () => {
          if (form.touched) {
            form.markAsPristine();
          }
        },
        {injector: TestBed.inject(Injector)},
      );

      // In current implementation this will loop because markAsPristine calls reset()
      // which sets touched=false and then back to true.
      appRef.tick();
    });
  });

  describe('dependency injection', () => {
    it('should be created without an explicit injector in an injection context', () => {
      const injector = TestBed.inject(Injector);
      const form = runInInjectionContext(injector, () => new SignalFormControl(10));

      expect(form.value).toBe(10);
    });
  });

  describe('options handling', () => {
    it('should accept options as the second argument', () => {
      const injector = TestBed.inject(Injector);
      const control = new SignalFormControl(10, {name: 'customControl', injector});

      expect(control.value).toBe(10);
      expect(control.fieldTree().name()).toBe('customControl');
    });

    it('should accept options as the second argument outside injection context', () => {
      const injector = TestBed.inject(Injector);
      const control = new SignalFormControl(10, {injector});

      expect(control.value).toBe(10);
    });

    it('should accept options as the third argument with schema function', () => {
      const injector = TestBed.inject(Injector);
      const control = new SignalFormControl(
        '',
        (p) => {
          required(p);
        },
        {name: 'requiredControl', injector},
      );

      expect(control.fieldTree().name()).toBe('requiredControl');
      expect(control.valid).toBe(false);
      control.setValue('hello');
      expect(control.valid).toBe(true);
    });

    it('should accept options as the third argument with undefined schema', () => {
      const injector = TestBed.inject(Injector);
      const control = new SignalFormControl(10, undefined, {name: 'customControl', injector});

      expect(control.value).toBe(10);
      expect(control.fieldTree().name()).toBe('customControl');
    });

    it('should accept Schema instance created with schema()', () => {
      const injector = TestBed.inject(Injector);
      const customSchema = schema<string>((p) => {
        required(p);
      });
      const control = new SignalFormControl('', customSchema, {name: 'schemaControl', injector});

      expect(control.fieldTree().name()).toBe('schemaControl');
      expect(control.valid).toBe(false);
      control.setValue('hello');
      expect(control.valid).toBe(true);
    });

    it('should throw when unsupported updateOn option is passed as second argument', () => {
      const injector = TestBed.inject(Injector);
      expect(() => new SignalFormControl(10, {updateOn: 'blur', injector} as any)).toThrowError(
        /SignalFormControl does not support the "updateOn: 'blur'" option/,
      );
    });

    it('should throw when unsupported updateOn option is passed as third argument', () => {
      const injector = TestBed.inject(Injector);
      expect(
        () => new SignalFormControl(10, (p) => {}, {updateOn: 'submit', injector} as any),
      ).toThrowError(/SignalFormControl does not support the "updateOn: 'submit'" option/);
    });
  });

  describe('Function.prototype methods on fieldTree', () => {
    it('should support call, apply, and bind on fieldTree while preserving sync updates', () => {
      const injector = TestBed.inject(Injector);
      const control = new SignalFormControl<{nickname?: string}>({nickname: 'ada'}, {injector});
      const group = new FormGroup({child: control});
      const f = control.fieldTree;

      expect(f.nickname?.call(f).value()).toBe('ada');
      expect(f.nickname?.apply(f, []).value()).toBe('ada');
      expect(f.nickname?.bind(f)().value()).toBe('ada');

      f.nickname?.call(f).value.set('grace');
      expect(group.value).toEqual({child: {nickname: 'grace'}});

      f.nickname?.apply(f, []).value.set('katherine');
      expect(group.value).toEqual({child: {nickname: 'katherine'}});

      f.nickname?.bind(f)().value.set('margaret');
      expect(group.value).toEqual({child: {nickname: 'margaret'}});
    });

    it('should still wrap child fields named call, apply, or bind', () => {
      const injector = TestBed.inject(Injector);
      const control = new SignalFormControl({call: 'a', apply: 'b', bind: 'c'}, {injector});
      const f = control.fieldTree;

      expect(f.call().value()).toBe('a');
      expect(f.apply().value()).toBe('b');
      expect(f.bind().value()).toBe('c');

      f.call().value.set('x');
      expect(control.value).toEqual({call: 'x', apply: 'b', bind: 'c'});
    });
  });
});
