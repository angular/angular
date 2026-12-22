/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, signal} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {FormControl} from '@angular/forms';
import {compatForm} from '../../compat';
import {FormField} from '../../public_api';
import {act} from '@angular/private/testing';
import {InputValidityMonitor} from '../../src/directive/input_validity_monitor';
import {TestInputValidityMonitor} from './test_input_validity_monitor';

describe('compatForm with [formField] directive', () => {
  it('should bind compat form to input with [formField] directive', () => {
    @Component({
      imports: [FormField],
      template: `
        <input [formField]="f.name" />
        <input type="number" [formField]="f.age" />
      `,
    })
    class TestCmp {
      readonly cat = signal({
        name: new FormControl('pirojok-the-cat', {nonNullable: true}),
        age: new FormControl<number | null>(5),
      });
      readonly f = compatForm(this.cat);
    }

    const fixture = act(() => TestBed.createComponent(TestCmp));
    const inputs = fixture.nativeElement.querySelectorAll('input');
    const nameInput = inputs[0] as HTMLInputElement;
    const ageInput = inputs[1] as HTMLInputElement;

    expect(nameInput.value).toBe('pirojok-the-cat');
    expect(ageInput.value).toBe('5');
  });

  it('should bind root-level FormControl to input with [formField] directive', () => {
    @Component({
      imports: [FormField],
      template: `<input [formField]="f" />`,
    })
    class TestCmp {
      readonly cat = signal(new FormControl('pirojok-the-cat', {nonNullable: true}));
      readonly f = compatForm(this.cat);
    }

    const fixture = act(() => TestBed.createComponent(TestCmp));
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;

    expect(input.value).toBe('pirojok-the-cat');
  });

  it('should bind fields when FormControls are mixed with regular values', () => {
    @Component({
      imports: [FormField],
      template: `
        <input [formField]="f.name" />
        <input type="number" [formField]="f.age" />
      `,
    })
    class TestCmp {
      readonly cat = signal({
        name: new FormControl('fluffy', {nonNullable: true}),
        age: 3 as number | null,
        species: 'cat',
      });
      readonly f = compatForm(this.cat);
    }

    const fixture = act(() => TestBed.createComponent(TestCmp));
    const inputs = fixture.nativeElement.querySelectorAll('input');
    const nameInput = inputs[0] as HTMLInputElement;
    const ageInput = inputs[1] as HTMLInputElement;

    expect(nameInput.value).toBe('fluffy');
    expect(ageInput.value).toBe('3');
    expect(fixture.componentInstance.f().value().species).toBe('cat');
  });

  it('should surface parse errors from a bound number input', () => {
    TestBed.configureTestingModule({
      providers: [
        TestInputValidityMonitor,
        {provide: InputValidityMonitor, useExisting: TestInputValidityMonitor},
      ],
    });
    const validityMonitor = TestBed.inject(TestInputValidityMonitor);

    @Component({
      imports: [FormField],
      template: `<input type="number" [formField]="f.age" />`,
    })
    class TestCmp {
      readonly cat = signal({
        age: new FormControl<number | null>(30),
      });
      readonly f = compatForm(this.cat);
    }

    const fixture = act(() => TestBed.createComponent(TestCmp));
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    expect(fixture.componentInstance.f.age().invalid()).toBe(false);

    act(() => {
      validityMonitor.setInputState(input, '30e', true);
    });

    expect(fixture.componentInstance.f.age().errors()).toEqual([
      jasmine.objectContaining({kind: 'parse'}),
    ]);
    expect(fixture.componentInstance.f.age().invalid()).toBe(true);
    expect(fixture.componentInstance.f().invalid()).toBe(true);
  });
});
