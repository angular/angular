/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  afterNextRender,
  Component,
  ElementRef,
  input,
  InputSignal,
  model,
  Signal,
  ModelSignal,
  viewChild,
} from '@angular/core';
import {FormValueControl} from '@angular/forms/signals';
import {IconComponent} from '../icon/icon.component';

@Component({
  selector: 'docs-text-field',
  imports: [IconComponent],
  templateUrl: './text-field.component.html',
  styleUrls: ['./text-field.component.scss'],
  host: {
    class: 'docs-form-element',
  },
})
export class TextField implements FormValueControl<string> {
  readonly input: Signal<ElementRef<HTMLInputElement>> =
    viewChild.required<ElementRef<HTMLInputElement>>('inputRef');
  readonly name: InputSignal<string> = input<string>('');
  readonly value: ModelSignal<string> = model<string>('');
  readonly placeholder: InputSignal<string | null> = input<string | null>(null);
  readonly disabled: ModelSignal<boolean> = model<boolean>(false);
  readonly hideIcon: InputSignal<boolean> = input<boolean>(false);
  readonly autofocus: InputSignal<boolean> = input<boolean>(false);
  readonly resetLabel: InputSignal<string | null> = input<string | null>(null);

  constructor() {
    afterNextRender(() => {
      if (this.autofocus()) {
        this.focus();
      }
    });
  }

  setValue(value: string): void {
    if (this.disabled()) {
      return;
    }

    this.value.set(value);
  }

  clearTextField(): void {
    this.setValue('');
  }

  focus(): void {
    this.input().nativeElement.focus();
  }
}
