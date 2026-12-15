/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, signal, Type} from '@angular/core';
import {ComponentFixture, TestBed} from '@angular/core/testing';
import {FormField, form} from '../../public_api';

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
});
