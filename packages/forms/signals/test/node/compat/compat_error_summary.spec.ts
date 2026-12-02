/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Injector, signal} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {FormControl, FormGroup, Validators} from '@angular/forms';
import {compatForm} from '../../../compat/public_api';
import {required} from '../../../public_api';

describe('compat errorSummary', () => {
  it('includes a root FormControl error in errorSummary', () => {
    const control = new FormControl('', {nonNullable: true, validators: Validators.required});
    const f = compatForm(signal(control), {injector: TestBed.inject(Injector)});

    expect(f().invalid()).toBe(true);
    expect(f().errorSummary()).toEqual([
      jasmine.objectContaining({kind: 'required', fieldTree: f}),
    ]);
  });

  it('points fieldTree of a root FormControl error at the compat form', () => {
    const control = new FormControl('', {nonNullable: true, validators: Validators.required});
    const f = compatForm(signal(control), {injector: TestBed.inject(Injector)});

    expect(f().errors()[0].fieldTree).toBe(f);
  });

  it('includes a child FormControl error in the root errorSummary', () => {
    const name = new FormControl('', {nonNullable: true, validators: Validators.required});
    const f = compatForm(signal({name}), {injector: TestBed.inject(Injector)});

    expect(f.name().errors().length).toBe(1);
    expect(f().invalid()).toBe(true);
    expect(f().errorSummary()).toEqual([
      jasmine.objectContaining({kind: 'required', fieldTree: f.name}),
    ]);
    expect(f.name().errorSummary()).toEqual(f.name().errors());
  });

  it('points fieldTree of a child FormControl error at that compat field', () => {
    const name = new FormControl('', {nonNullable: true, validators: Validators.required});
    const f = compatForm(signal({name}), {injector: TestBed.inject(Injector)});

    expect(f.name().errors()[0].fieldTree).toBe(f.name);
  });

  it('includes nested FormGroup errors and points them at the compat field', () => {
    const age = new FormControl(1, Validators.min(5));
    const name = new FormControl('', Validators.required);
    const f = compatForm(signal({profile: new FormGroup({age, name})}), {
      injector: TestBed.inject(Injector),
    });

    expect(f.profile().invalid()).toBe(true);
    expect(f().errorSummary()).toEqual([
      jasmine.objectContaining({kind: 'min', fieldTree: f.profile}),
      jasmine.objectContaining({kind: 'required', fieldTree: f.profile}),
    ]);
  });

  it('lists every error when a FormControl has more than one', () => {
    const name = new FormControl('ab', [Validators.minLength(3), Validators.pattern(/^\d+$/)]);
    const f = compatForm(signal({name}), {injector: TestBed.inject(Injector)});

    expect(f.name().errors().length).toBe(2);
    expect(f().errorSummary()).toEqual([
      jasmine.objectContaining({kind: 'minlength', fieldTree: f.name}),
      jasmine.objectContaining({kind: 'pattern', fieldTree: f.name}),
    ]);
  });

  it('keeps a signal-forms error and a compat error together in errorSummary', () => {
    const age = new FormControl(1, {nonNullable: true, validators: Validators.min(5)});
    const f = compatForm(
      signal({name: '', age}),
      (path) => {
        required(path.name);
      },
      {injector: TestBed.inject(Injector)},
    );

    expect(f().errorSummary()).toEqual([
      jasmine.objectContaining({kind: 'required', fieldTree: f.name}),
      jasmine.objectContaining({kind: 'min', fieldTree: f.age}),
    ]);
  });

  it('stays empty when the FormControl is valid', () => {
    const name = new FormControl('ok', {nonNullable: true, validators: Validators.required});
    const f = compatForm(signal({name}), {injector: TestBed.inject(Injector)});

    expect(f().valid()).toBe(true);
    expect(f().errorSummary()).toEqual([]);
    expect(f.name().errorSummary()).toEqual([]);
  });
});
