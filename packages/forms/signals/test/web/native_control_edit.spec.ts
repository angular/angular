/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ApplicationRef, Component, type DestroyRef, Injectable, signal} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {FormField, form} from '../../public_api';
import {InputValidityMonitor} from '../../src/directive/input_validity_monitor';

@Injectable()
class NotifyingValidityMonitor extends InputValidityMonitor {
  badInput: boolean | undefined;
  notify = () => {};

  override watchValidity(
    _destroyRef: DestroyRef,
    _element: HTMLInputElement,
    callback: () => void,
  ) {
    this.notify = callback;
  }

  override isBadInput(element: HTMLInputElement) {
    return this.badInput ?? element.validity.badInput;
  }
}

describe('native control user edits', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [{provide: InputValidityMonitor, useClass: NotifyingValidityMonitor}],
    });
  });

  it('should not echo a number edit when the browser reports its canonical value', async () => {
    @Component({imports: [FormField], template: `<input type="number" [formField]="f" />`})
    class NumberField {
      readonly data = signal(1);
      readonly f = form(this.data);
    }

    const fixture = TestBed.createComponent(NumberField);
    await fixture.whenStable();
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    input.focus();
    input.value = '14';
    // Chrome can display `14.` while reporting `14` and badInput=false. Any echo loses the dot.
    const setter = spyOnProperty(input, 'valueAsNumber', 'set').and.callThrough();
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();

    expect(fixture.componentInstance.data()).toBe(14);
    expect(setter).not.toHaveBeenCalled();

    for (const value of [42, 14]) {
      fixture.componentInstance.data.set(value);
      await fixture.whenStable();
      expect(input.valueAsNumber).toBe(value);
    }
    expect(setter).toHaveBeenCalledTimes(2);
  });

  it('should preserve an edit when blur fires before the next update', async () => {
    @Component({imports: [FormField], template: `<input type="text" [formField]="f" />`})
    class NumericTextField {
      readonly data = signal<number | null>(1);
      readonly f = form(this.data);
    }

    const fixture = TestBed.createComponent(NumericTextField);
    await fixture.whenStable();
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    input.focus();
    input.value = '14.0';
    input.dispatchEvent(new Event('input'));
    input.blur();
    await fixture.whenStable();

    expect(input.value).toBe('14.0');
    expect(fixture.componentInstance.data()).toBe(14);
    expect(fixture.componentInstance.f().touched()).toBeTrue();
  });

  it('should sync a model reverted synchronously to its previous value', async () => {
    @Component({imports: [FormField], template: `<input type="text" [formField]="f" />`})
    class NumericTextField {
      readonly data = signal<number | null>(1);
      readonly f = form(this.data);
    }

    const fixture = TestBed.createComponent(NumericTextField);
    await fixture.whenStable();
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    input.addEventListener('input', () => fixture.componentInstance.data.set(1));
    input.value = '2';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();

    expect(fixture.componentInstance.data()).toBe(1);
    expect(input.value).toBe('1');
  });

  it('should sync a sibling control while preserving the edited control spelling', async () => {
    @Component({
      imports: [FormField],
      template: `<input type="text" [formField]="f" /><input type="text" [formField]="f" />`,
    })
    class NumericTextField {
      readonly data = signal<number | null>(1);
      readonly f = form(this.data);
    }

    const fixture = TestBed.createComponent(NumericTextField);
    await fixture.whenStable();
    const [edited, sibling] = fixture.nativeElement.querySelectorAll(
      'input',
    ) as NodeListOf<HTMLInputElement>;
    edited.value = '2.0';
    edited.dispatchEvent(new Event('input'));
    await fixture.whenStable();

    expect(edited.value).toBe('2.0');
    expect(sibling.value).toBe('2');
    expect(fixture.componentInstance.data()).toBe(2);
  });

  for (const spelling of ['1.', '1.0', '-0', '+1', '-', '.', '1e', '1e+']) {
    it(`should preserve the user spelling ${spelling} and apply an external write immediately`, async () => {
      @Component({imports: [FormField], template: `<input type="text" [formField]="f" />`})
      class NumericTextField {
        readonly data = signal<number | null>(1);
        readonly f = form(this.data);
      }

      const fixture = TestBed.createComponent(NumericTextField);
      await fixture.whenStable();
      const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
      input.focus();
      input.value = spelling;
      input.dispatchEvent(new Event('input'));
      await fixture.whenStable();
      expect(input.value).toBe(spelling);

      fixture.componentInstance.data.set(42);
      await fixture.whenStable();
      expect(input.value).toBe('42');
      expect(fixture.componentInstance.f().errors()).toEqual([]);
    });
  }

  for (const spelling of ['1e5', '1.5e-3', '-2E+2', 'Infinity', '-Infinity', '+Infinity']) {
    it(`should retain the existing Number parsing contract for ${spelling}`, async () => {
      @Component({imports: [FormField], template: `<input type="text" [formField]="f" />`})
      class NumericTextField {
        readonly data = signal<number | null>(1);
        readonly f = form(this.data);
      }

      const fixture = TestBed.createComponent(NumericTextField);
      await fixture.whenStable();
      const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
      input.value = spelling;
      input.dispatchEvent(new Event('input'));
      await fixture.whenStable();

      expect(fixture.componentInstance.data()).toBe(Number(spelling));
      expect(fixture.componentInstance.f().errors()).toEqual([]);
      expect(input.value).toBe(spelling);

      fixture.componentInstance.data.set(42);
      await fixture.whenStable();
      expect(input.value).toBe('42');
    });
  }

  it('should immediately clear nullable numeric text and string controls', async () => {
    @Component({
      imports: [FormField],
      template: `
        <input type="text" class="numeric" [formField]="numericField" />
        <input type="text" class="string" [formField]="stringField" />
        <input type="tel" class="string" [formField]="stringField" />
        <textarea class="string" [formField]="stringField"></textarea>
        <select class="string" [formField]="stringField">
          <option value="1.0">one</option>
        </select>
        <input type="radio" class="string" value="1.0" [formField]="stringField" />
      `,
    })
    class ClearableFields {
      readonly numericData = signal<number | null>(1);
      readonly numericField = form(this.numericData);
      readonly stringData = signal('1.0');
      readonly stringField = form(this.stringData);
    }

    const fixture = TestBed.createComponent(ClearableFields);
    await fixture.whenStable();
    const numericInput = fixture.nativeElement.querySelector('.numeric') as HTMLInputElement;
    numericInput.focus();
    fixture.componentInstance.numericData.set(null);
    await fixture.whenStable();
    expect(numericInput.value).toBe('');
    expect(fixture.componentInstance.numericData()).toBeNull();

    const controls = fixture.nativeElement.querySelectorAll('.string') as NodeListOf<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >;

    for (const control of controls) {
      fixture.componentInstance.stringData.set('1.0');
      await fixture.whenStable();
      control.focus();
      fixture.componentInstance.stringData.set('');
      await fixture.whenStable();

      if (control instanceof HTMLInputElement && control.type === 'radio') {
        expect(control.checked).toBeFalse();
      } else {
        expect(control.value).toBe('');
      }
      expect(fixture.componentInstance.stringData()).toBe('');
    }
  });

  it('should update a radio value binding even in the update consuming its own edit', async () => {
    @Component({
      imports: [FormField],
      template: `<input type="radio" [value]="radioValue()" [formField]="f" />`,
    })
    class RadioField {
      readonly data = signal('one');
      readonly radioValue = signal('one');
      readonly f = form(this.data);
    }

    const fixture = TestBed.createComponent(RadioField);
    await fixture.whenStable();
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    expect(input.checked).toBeTrue();
    input.dispatchEvent(new Event('input'));
    fixture.componentInstance.radioValue.set('two');
    await fixture.whenStable();

    expect(input.value).toBe('two');
    expect(input.checked).toBeFalse();
    expect(fixture.componentInstance.data()).toBe('one');
  });

  it('should keep an external date write through an attribute validity notification and blur', async () => {
    @Component({
      imports: [FormField],
      template: `<input type="date" [min]="minimum()" [formField]="f" />`,
    })
    class DateField {
      readonly data = signal<Date | null>(new Date('2026-01-01T00:00:00Z'));
      readonly minimum = signal('2025-01-01');
      readonly f = form(this.data);
    }

    const fixture = TestBed.createComponent(DateField);
    await fixture.whenStable();
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    const monitor = TestBed.inject(InputValidityMonitor) as NotifyingValidityMonitor;
    input.focus();
    monitor.badInput = true;
    input.value = '';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();

    const external = new Date('2026-02-01T00:00:00Z');
    fixture.componentInstance.data.set(external);
    await fixture.whenStable();
    expect(input.value).toBe('2026-02-01');

    fixture.componentInstance.minimum.set('2026-03-01');
    await fixture.whenStable();
    monitor.badInput = false;
    const setter = spyOnProperty(input, 'valueAsDate', 'set').and.callThrough();
    monitor.notify();
    await fixture.whenStable();
    expect(setter).not.toHaveBeenCalled();
    input.blur();
    await fixture.whenStable();

    expect(input.value).toBe('2026-02-01');
    expect(fixture.componentInstance.data()?.getTime()).toBe(external.getTime());
  });

  it('should unconditionally reset a same-valued user edit', async () => {
    @Component({imports: [FormField], template: `<input type="text" [formField]="f" />`})
    class NumericTextField {
      readonly data = signal<number | null>(5);
      readonly f = form(this.data);
    }

    const fixture = TestBed.createComponent(NumericTextField);
    await fixture.whenStable();
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    input.value = '5.0';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(input.value).toBe('5.0');

    fixture.componentInstance.f().reset();
    await fixture.whenStable();
    expect(input.value).toBe('5');
  });
});

describe('native control typing with an update pass between keystrokes', () => {
  // `execCommand` is synchronous and leaves the browser in the same state as physical typing, so
  // the update pass can be placed between any two keystrokes without relying on timing.
  function type(
    fixture: {nativeElement: HTMLElement},
    keys: string,
    tickAfter: readonly string[],
  ): HTMLInputElement {
    const appRef = TestBed.inject(ApplicationRef);
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    input.focus();
    let typed = '';
    for (const key of keys) {
      document.execCommand('insertText', false, key);
      typed += key;
      if (tickAfter.includes(typed)) {
        appRef.tick();
      }
    }
    appRef.tick();
    return input;
  }

  @Component({
    imports: [FormField],
    template: `<input type="number" step="any" [formField]="f" />`,
  })
  class NumberField {
    readonly data = signal<number | null>(null);
    readonly f = form(this.data);
  }

  @Component({imports: [FormField], template: `<input type="text" [formField]="f" />`})
  class NumericTextField {
    readonly data = signal<number | null>(null);
    readonly f = form(this.data);
  }

  const cases: ReadonlyArray<[keys: string, expected: number, tickAfter: string[]]> = [
    ['60.50', 60.5, ['60.']],
    ['60.50', 60.5, ['6', '60', '60.', '60.5']],
    ['7.05', 7.05, ['7.']],
    ['7.05', 7.05, ['7.0']],
    ['.5', 0.5, ['.']],
    ['-0.5', -0.5, ['-', '-0']],
    ['14.30', 14.3, ['14.']],
  ];

  for (const [keys, expected, tickAfter] of cases) {
    const label = `${keys} with an update pass after ${tickAfter.map((t) => `"${t}"`).join(', ')}`;

    it(`should keep every keystroke of ${label} in a number input`, async () => {
      const fixture = TestBed.createComponent(NumberField);
      await fixture.whenStable();
      const input = type(fixture, keys, tickAfter);
      expect(fixture.componentInstance.data()).toBe(expected);
      expect(input.value).toBe(keys);
    });

    it(`should keep every keystroke of ${label} in a text input with a numeric model`, async () => {
      const fixture = TestBed.createComponent(NumericTextField);
      await fixture.whenStable();
      const input = type(fixture, keys, tickAfter);
      expect(fixture.componentInstance.data()).toBe(expected);
      expect(input.value).toBe(keys);
    });
  }

  it('should keep the decimal point when an update pass runs right after it', async () => {
    const fixture = TestBed.createComponent(NumberField);
    await fixture.whenStable();
    const appRef = TestBed.inject(ApplicationRef);
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    input.focus();
    document.execCommand('insertText', false, '6');
    document.execCommand('insertText', false, '0');
    document.execCommand('insertText', false, '.');
    // The browser reports an empty value with `badInput`, so the model is still 60 here. Writing
    // that model value back would replace the `60.` on screen.
    appRef.tick();
    document.execCommand('insertText', false, '5');
    document.execCommand('insertText', false, '0');
    appRef.tick();
    expect(fixture.componentInstance.data()).toBe(60.5);
    expect(input.value).toBe('60.50');
  });

  it('should keep a typed negative zero on screen in a number input', async () => {
    const fixture = TestBed.createComponent(NumberField);
    await fixture.whenStable();
    const input = type(fixture, '-0', ['-', '-0']);
    // Browsers differ on whether `valueAsNumber` keeps the sign; the text must not be normalized.
    expect(fixture.componentInstance.data() === 0).toBeTrue();
    expect(input.value).toBe('-0');
  });

  it('should preserve a typed negative zero in a text input with a numeric model', async () => {
    const fixture = TestBed.createComponent(NumericTextField);
    await fixture.whenStable();
    const input = type(fixture, '-0', ['-']);
    expect(Object.is(fixture.componentInstance.data(), -0)).toBeTrue();
    expect(input.value).toBe('-0');
  });

  it('should still apply an external model change after typing', async () => {
    const fixture = TestBed.createComponent(NumberField);
    await fixture.whenStable();
    const input = type(fixture, '60.5', ['60.']);
    fixture.componentInstance.data.set(7);
    await fixture.whenStable();
    expect(input.value).toBe('7');
  });
});
