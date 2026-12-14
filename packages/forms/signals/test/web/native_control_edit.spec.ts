/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, signal, Type} from '@angular/core';
import {ComponentFixture, TestBed} from '@angular/core/testing';
import {debounce, FormField, form} from '../../public_api';
import {InputValidityMonitor} from '../../src/directive/input_validity_monitor';
import {TestInputValidityMonitor} from './test_input_validity_monitor';

@Component({
  imports: [FormField],
  template: `<input type="number" step="any" [formField]="f" />`,
})
class NumberInput {
  readonly data = signal<number | null>(null);
  readonly f = form(this.data);
}

@Component({
  imports: [FormField],
  template: `<input type="text" [formField]="f" />`,
})
class NumericTextInput {
  readonly data = signal<number | null>(null);
  readonly f = form(this.data);
}

describe('editing a native control', () => {
  let host: HTMLElement | undefined;

  afterEach(() => host?.remove());

  /** Renders the component in the document, as only an attached input can be focused and edited. */
  async function setup<T>(component: Type<T>) {
    const fixture: ComponentFixture<T> = TestBed.createComponent(component);
    host = fixture.nativeElement as HTMLElement;
    document.body.appendChild(host);
    await fixture.whenStable();
    const input = host.querySelector('input')!;
    input.focus();
    return {fixture, input};
  }

  /**
   * Types the keys with no update pass in between. Unlike an assignment to `input.value`, this puts
   * the browser in its real unfinished state, e.g. `60.` on screen with an empty `value`.
   */
  function type(keys: string) {
    for (const key of keys) {
      document.execCommand('insertText', false, key);
    }
  }

  function backspace() {
    document.execCommand('delete');
  }

  for (const [name, component] of [
    ['number', NumberInput],
    ['text', NumericTextInput],
  ] as const) {
    describe(`in a ${name} input with a numeric model`, () => {
      it('should keep a decimal point typed before the update pass', async () => {
        const {fixture, input} = await setup<NumberInput | NumericTextInput>(component);

        type('60.');
        await fixture.whenStable();
        type('50');
        await fixture.whenStable();

        expect(input.value).toBe('60.50');
        expect(fixture.componentInstance.data()).toBe(60.5);
      });

      it('should keep a zero typed after the decimal point', async () => {
        const {fixture, input} = await setup<NumberInput | NumericTextInput>(component);

        type('7.0');
        await fixture.whenStable();
        type('5');
        await fixture.whenStable();

        expect(input.value).toBe('7.05');
        expect(fixture.componentInstance.data()).toBe(7.05);
      });

      for (const text of ['-0.5', '1.00005']) {
        it(`should keep ${text} typed with an update pass after each key`, async () => {
          const {fixture, input} = await setup<NumberInput | NumericTextInput>(component);

          for (const key of text) {
            type(key);
            await fixture.whenStable();
          }

          expect(input.value).toBe(text);
          expect(fixture.componentInstance.data()).toBe(Number(text));
        });
      }

      it('should keep unfinished text when the control is blurred before the update pass', async () => {
        const {fixture, input} = await setup<NumberInput | NumericTextInput>(component);

        type('7.0');
        input.blur();
        await fixture.whenStable();

        expect(fixture.componentInstance.f().touched()).toBe(true);
        expect(input.value).toBe('7.0');
        expect(fixture.componentInstance.data()).toBe(7);
      });

      it('should keep a negative zero typed over a zero', async () => {
        const {fixture, input} = await setup<NumberInput | NumericTextInput>(component);
        fixture.componentInstance.data.set(0);
        await fixture.whenStable();
        expect(input.value).toBe('0');

        input.select();
        for (const key of '-0') {
          type(key);
          await fixture.whenStable();
        }
        expect(input.value).toBe('-0');

        type('.5');
        await fixture.whenStable();
        expect(input.value).toBe('-0.5');
        expect(fixture.componentInstance.data()).toBe(-0.5);
      });

      it('should keep unfinished text when a debounced update is applied', async () => {
        const {promise, resolve} = Promise.withResolvers<void>();
        @Component({
          imports: [FormField],
          template: `<input [type]="type" step="any" [formField]="f" />`,
        })
        class Debounced {
          readonly type = name;
          readonly data = signal<number | null>(null);
          readonly f = form(this.data, (p) => debounce(p, () => promise));
        }
        const {fixture, input} = await setup(Debounced);

        type('60.');
        await fixture.whenStable();
        expect(fixture.componentInstance.data()).toBeNull();

        resolve();
        await promise;
        await fixture.whenStable();
        expect(fixture.componentInstance.data()).toBe(60);

        type('50');
        await fixture.whenStable();
        expect(input.value).toBe('60.50');
        expect(fixture.componentInstance.data()).toBe(60.5);
      });

      it('should keep the decimal point when the last decimal is replaced', async () => {
        const {fixture, input} = await setup<NumberInput | NumericTextInput>(component);

        type('14.3');
        await fixture.whenStable();
        backspace();
        await fixture.whenStable();
        type('9');
        await fixture.whenStable();

        expect(input.value).toBe('14.9');
        expect(fixture.componentInstance.data()).toBe(14.9);
      });
    });
  }

  it('should write a model change made before the update pass', async () => {
    const {fixture, input} = await setup(NumberInput);

    type('500');
    fixture.componentInstance.data.set(50);
    await fixture.whenStable();

    expect(input.value).toBe('50');
  });

  it('should write the typed value when it is set again after another one', async () => {
    const {fixture, input} = await setup(NumberInput);

    type('60');
    await fixture.whenStable();
    fixture.componentInstance.data.set(null);
    await fixture.whenStable();
    expect(input.value).toBe('');

    fixture.componentInstance.data.set(60);
    await fixture.whenStable();
    expect(input.value).toBe('60');
  });

  it('should write the typed value when it is set right after a reset', async () => {
    const {fixture, input} = await setup(NumberInput);

    type('60');
    fixture.componentInstance.f().reset(null);
    fixture.componentInstance.data.set(60);
    await fixture.whenStable();

    expect(input.value).toBe('60');
  });

  it('should uncheck a just selected radio whose value changes before the update pass', async () => {
    @Component({
      imports: [FormField],
      template: `
        <input type="radio" value="a" [formField]="f" />
        <input type="radio" [value]="second()" [formField]="f" />
      `,
    })
    class Radios {
      readonly data = signal('a');
      readonly f = form(this.data);
      readonly second = signal('b');
    }
    const {fixture} = await setup(Radios);
    const second = host!.querySelectorAll('input')[1];

    second.click();
    expect(second.checked).toBe(true);
    fixture.componentInstance.second.set('c');
    await fixture.whenStable();

    expect(fixture.componentInstance.data()).toBe('b');
    expect(second.value).toBe('c');
    expect(second.checked).toBe(false);
  });

  it('should not write a date back after a validity change', async () => {
    @Component({
      imports: [FormField],
      template: `<input type="date" [formField]="f" />`,
    })
    class DateInput {
      readonly data = signal<Date | null>(null);
      readonly f = form(this.data);
    }
    TestBed.configureTestingModule({
      providers: [
        TestInputValidityMonitor,
        {provide: InputValidityMonitor, useExisting: TestInputValidityMonitor},
      ],
    });
    const monitor = TestBed.inject(TestInputValidityMonitor);
    const {fixture, input} = await setup(DateInput);
    const write = spyOnProperty(HTMLInputElement.prototype, 'valueAsDate', 'set').and.callThrough();

    // The `input` event and the validity change each parse a `Date` before the update pass.
    monitor.setInputState(input, '', true);
    monitor.setInputState(input, '2026-01-15', false);
    await fixture.whenStable();
    const first = fixture.componentInstance.data();
    expect(first).toEqual(new Date('2026-01-15'));
    expect(write).not.toHaveBeenCalled();

    // The validity change alone parses the same date again, after the update pass.
    monitor.setInputState(input, '2026-01-15', true);
    monitor.setInputState(input, '2026-01-15', false);
    await fixture.whenStable();
    expect(fixture.componentInstance.data()).toEqual(first);
    expect(fixture.componentInstance.data()).not.toBe(first);
    expect(write).not.toHaveBeenCalled();

    fixture.componentInstance.data.set(new Date('2026-02-20'));
    await fixture.whenStable();
    expect(write).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('2026-02-20');
  });

  for (const when of ['before', 'after']) {
    it(`should write the value of another field bound ${when} the update pass`, async () => {
      @Component({
        imports: [FormField],
        template: `<input type="text" [formField]="field()" />`,
      })
      class SwitchedField {
        readonly first = form(signal<number | null>(null));
        readonly second = form(signal<number | null>(20));
        readonly field = signal(this.first);
      }
      const {fixture, input} = await setup(SwitchedField);

      type('20.0');
      if (when === 'after') {
        await fixture.whenStable();
        expect(input.value).toBe('20.0');
      }
      fixture.componentInstance.field.set(fixture.componentInstance.second);
      await fixture.whenStable();

      expect(fixture.componentInstance.first().value()).toBe(20);
      expect(input.value).toBe('20');
    });
  }

  it('should write the value of another field after editing and blurring a field with the same value', async () => {
    @Component({
      imports: [FormField],
      template: `<input type="text" [formField]="field()" />`,
    })
    class SwitchedEqualField {
      readonly first = form(signal<number | null>(20));
      readonly second = form(signal<number | null>(20));
      readonly field = signal(this.first);
    }
    const {fixture, input} = await setup(SwitchedEqualField);

    input.setSelectionRange(input.value.length, input.value.length);
    type('.0');
    input.blur();
    await fixture.whenStable();
    expect(input.value).toBe('20.0');

    fixture.componentInstance.field.set(fixture.componentInstance.second);
    await fixture.whenStable();
    expect(input.value).toBe('20');
  });

  it('should preserve caret position when editing in the middle of a numeric text input', async () => {
    const {fixture, input} = await setup(NumericTextInput);

    type('12.30');
    await fixture.whenStable();
    expect(input.value).toBe('12.30');

    input.setSelectionRange(1, 1);
    type('0');
    await fixture.whenStable();

    expect(input.value).toBe('102.30');
    expect(input.selectionStart).toBe(2);
    expect(fixture.componentInstance.data()).toBe(102.3);
  });

  it('should keep typed text when the edited array item is rebuilt on input', async () => {
    @Component({
      imports: [FormField],
      template: `
        <div (input)="rebuild()">
          @for (item of f; track $index) {
            <input type="text" [formField]="item.name" />
            <input type="number" step="any" [formField]="item.price" />
          }
        </div>
      `,
    })
    class RebuiltItems {
      readonly data = signal([{name: '', price: null as number | null}]);
      readonly f = form(this.data);

      rebuild() {
        this.data.update((items) => items.map(({name, price}) => ({name: name.trim(), price})));
      }
    }
    const {fixture, input} = await setup(RebuiltItems);
    const price = host!.querySelectorAll('input')[1];

    for (const key of 'Main hall') {
      type(key);
      await fixture.whenStable();
    }
    price.focus();
    for (const key of '7.05') {
      type(key);
      await fixture.whenStable();
    }
    // A rebuild that does not come from an edit.
    fixture.componentInstance.rebuild();
    await fixture.whenStable();

    expect(input.value).toBe('Main hall');
    expect(price.value).toBe('7.05');
    const [item] = fixture.componentInstance.data();
    expect(item.name).toBe('Main hall');
    expect(item.price).toBe(7.05);
  });

  it('should write the value of another field after editing an already-dirty field with the same value', async () => {
    @Component({
      imports: [FormField],
      template: `<input type="text" [formField]="field()" />`,
    })
    class SwitchedDirtyEqualField {
      readonly first = form(signal<number | null>(null));
      readonly second = form(signal<number | null>(20));
      readonly field = signal(this.first);
    }
    const {fixture, input} = await setup(SwitchedDirtyEqualField);

    type('20');
    await fixture.whenStable();
    expect(input.value).toBe('20');

    // Parsed value stays `20` on an already-dirty field, so no signal changes and no update pass runs.
    type('.0');
    await fixture.whenStable();
    expect(input.value).toBe('20.0');

    fixture.componentInstance.field.set(fixture.componentInstance.second);
    await fixture.whenStable();
    expect(input.value).toBe('20');
  });

  it('should write the value of another field switched before the update pass when values match', async () => {
    @Component({
      imports: [FormField],
      template: `<input type="text" [formField]="field()" />`,
    })
    class SwitchedEqualFieldBeforePass {
      readonly first = form(signal<number | null>(20));
      readonly second = form(signal<number | null>(20));
      readonly field = signal(this.first);
    }
    const {fixture, input} = await setup(SwitchedEqualFieldBeforePass);

    input.setSelectionRange(input.value.length, input.value.length);
    type('.0');
    fixture.componentInstance.field.set(fixture.componentInstance.second);
    await fixture.whenStable();

    expect(input.value).toBe('20');
  });

  it('should keep unfinished text when the parsed value changes and array items are rebuilt on input', async () => {
    @Component({
      imports: [FormField],
      template: `
        <div (input)="rebuild()">
          @for (item of f; track $index) {
            <input type="text" [formField]="item.price" />
          }
        </div>
      `,
    })
    class RebuiltOnValueChange {
      readonly data = signal([{price: null as number | null}]);
      readonly f = form(this.data);

      rebuild() {
        this.data.update((items) => items.map(({price}) => ({price})));
      }
    }
    const {fixture, input} = await setup(RebuiltOnValueChange);

    for (const key of '-0.5') {
      type(key);
      await fixture.whenStable();
    }

    expect(input.value).toBe('-0.5');
    expect(fixture.componentInstance.data()[0].price).toBe(-0.5);
  });

  it('should keep unfinished text when an unrelated array rebuild recreates the field state', async () => {
    @Component({
      imports: [FormField],
      template: `
        @for (item of f; track $index) {
          <input type="text" [formField]="item.price" />
        }
      `,
    })
    class ExternalRebuild {
      readonly data = signal([{price: null as number | null}]);
      readonly f = form(this.data);

      rebuild() {
        this.data.update((items) => items.map(({price}) => ({price})));
      }
    }
    const {fixture, input} = await setup(ExternalRebuild);

    type('7.0');
    await fixture.whenStable();
    expect(input.value).toBe('7.0');

    fixture.componentInstance.rebuild();
    await fixture.whenStable();
    expect(input.value).toBe('7.0');

    type('5');
    await fixture.whenStable();
    expect(input.value).toBe('7.05');
    expect(fixture.componentInstance.data()[0].price).toBe(7.05);
  });

  it('should not throw when a second input fires on an orphaned field before the update pass', async () => {
    @Component({
      imports: [FormField],
      template: `
        <div (input)="rebuild()">
          @for (item of f; track $index) {
            <input type="email" [formField]="item.email" />
          }
        </div>
      `,
    })
    class OrphanedEmailInput {
      readonly data = signal([{email: ''}]);
      readonly f = form(this.data);

      rebuild() {
        this.data.update((items) => items.map(({email}) => ({email})));
      }
    }
    const {fixture} = await setup(OrphanedEmailInput);

    type('ab');
    await fixture.whenStable();
    expect(fixture.componentInstance.data()[0].email).toBe('a');
  });

  it('should update a sibling control bound to the same field', async () => {
    @Component({
      imports: [FormField],
      template: `
        <input type="text" [formField]="f" />
        <input type="text" [formField]="f" />
      `,
    })
    class Siblings {
      readonly data = signal<number | null>(null);
      readonly f = form(this.data);
    }
    const {fixture, input} = await setup(Siblings);

    type('2.0');
    await fixture.whenStable();

    expect(input.value).toBe('2.0');
    expect(host!.querySelectorAll('input')[1].value).toBe('2');
  });

  it('should leave the field empty while a floored count is retyped', async () => {
    @Component({
      imports: [FormField],
      template: `<div (input)="floor()"><input type="number" [formField]="f" /></div>`,
    })
    class FlooredCount {
      readonly data = signal<number | null>(1);
      readonly f = form(this.data);

      floor() {
        this.data.update((count) => count || 1);
      }
    }
    const {fixture, input} = await setup(FlooredCount);

    input.select();
    backspace();
    await fixture.whenStable();
    expect(input.value).toBe('');

    type('2');
    await fixture.whenStable();
    expect(input.value).toBe('2');
    expect(fixture.componentInstance.data()).toBe(2);
  });

  it('should keep a space typed into a text that is trimmed on input', async () => {
    @Component({
      imports: [FormField],
      template: `<div (input)="trim()"><input type="text" [formField]="f" /></div>`,
    })
    class TrimmedText {
      readonly data = signal('');
      readonly f = form(this.data);

      trim() {
        this.data.update((text) => text.trim());
      }
    }
    const {fixture, input} = await setup(TrimmedText);

    for (const key of 'Main hall') {
      type(key);
      await fixture.whenStable();
    }

    expect(input.value).toBe('Main hall');
    expect(fixture.componentInstance.data()).toBe('Main hall');
  });

  // Syncing the DOM back when an `(input)` handler synchronously reverts the model to its previous
  // value is a breaking change for patterns like `FlooredCount` and `TrimmedText` above, and is
  // deferred to #70391 (v23).
  xit('should sync the DOM when an input handler synchronously reverts a rejected edit', async () => {
    @Component({
      imports: [FormField],
      template: `<div (input)="stripDigits()"><input type="text" [formField]="f" /></div>`,
    })
    class LettersOnly {
      readonly data = signal('abc');
      readonly f = form(this.data);

      stripDigits() {
        this.data.update((text) => text.replace(/\d/g, ''));
      }
    }
    const {fixture, input} = await setup(LettersOnly);

    input.setSelectionRange(input.value.length, input.value.length);
    type('1');
    await fixture.whenStable();

    expect(fixture.componentInstance.data()).toBe('abc');
    expect(input.value).toBe('abc');
  });

  xit('should sync the DOM when an input handler synchronously clamps back to the previous max', async () => {
    @Component({
      imports: [FormField],
      template: `<div (input)="clamp()"><input type="number" [formField]="f" /></div>`,
    })
    class ClampedMax {
      readonly data = signal<number | null>(10);
      readonly f = form(this.data);

      clamp() {
        this.data.update((v) => (v !== null ? Math.min(v, 10) : v));
      }
    }
    const {fixture, input} = await setup(ClampedMax);

    type('0');
    await fixture.whenStable();

    expect(fixture.componentInstance.data()).toBe(10);
    expect(input.value).toBe('10');
  });
});
