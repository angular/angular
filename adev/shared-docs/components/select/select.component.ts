/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Combobox, ComboboxPopup, ComboboxWidget} from '@angular/aria/combobox';
import {Listbox, Option} from '@angular/aria/listbox';
import {OverlayModule} from '@angular/cdk/overlay';
import {
  afterRenderEffect,
  Component,
  computed,
  input,
  InputSignal,
  model,
  Signal,
  ModelSignal,
  signal,
  viewChild,
  WritableSignal,
} from '@angular/core';
import {FormValueControl} from '@angular/forms/signals';

type SelectOptionValue = string;

export interface SelectOption {
  label: string;
  value: SelectOptionValue;
}

@Component({
  selector: 'docs-select',
  templateUrl: 'select.component.html',
  styleUrl: 'select.component.css',
  imports: [Combobox, ComboboxPopup, ComboboxWidget, Listbox, Option, OverlayModule],
})
export class Select implements FormValueControl<string | null> {
  readonly value: ModelSignal<string | null> = model<string | null>(null);

  readonly id: InputSignal<string> = input.required<string>({alias: 'selectId'});
  readonly name: InputSignal<string> = input.required<string>();
  readonly options: InputSignal<SelectOption[]> = input.required<SelectOption[]>();

  readonly listbox: Signal<Listbox<any> | undefined> = viewChild(Listbox);
  readonly combobox: Signal<Combobox | undefined> = viewChild(Combobox);

  readonly searchString: WritableSignal<string> = signal('');

  readonly popupExpanded: WritableSignal<boolean> = signal(false);
  readonly filteredOptions: Signal<SelectOption[]> = computed(() => {
    const search = this.searchString().toLowerCase();
    if (!search) {
      return this.options();
    }
    return this.options().filter((option) => option.label.toLowerCase().includes(search));
  });

  readonly displayValue: Signal<string> = computed(() => {
    const currentValue = this.value();
    if (currentValue === null) {
      return '';
    }
    const option = this.options().find((opt) => opt.value === currentValue);
    return option ? option.label : '';
  });

  readonly selectedValues: WritableSignal<string[]> = signal<SelectOptionValue[]>([]);

  constructor() {
    afterRenderEffect(() => {
      this.listbox()?.scrollActiveItemIntoView();
    });
  }

  onCommit(): void {
    const values = this.selectedValues();
    if (values.length) {
      this.value.set(values[0]);
      this.popupExpanded.set(false);
    }
  }

  /** Dismisses the dialog overlay on Escape key. */
  onSearchEscape(event: Event): void {
    this.popupExpanded.set(false);
    this.combobox()?.element.focus();
  }

  /** Handles keydown events on the clear button. */
  onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      this.clear();
      this.popupExpanded.set(false);
      event.stopPropagation();
    }
  }

  /** Clears the search query and all selected options. */
  clear(): void {
    this.searchString.set('');
    this.value.set(null);
  }
}
