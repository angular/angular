/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  InputSignal,
  output,
  Signal,
  OutputEmitterRef,
  signal,
  viewChild,
} from '@angular/core';
import {MatIcon} from '@angular/material/icon';
import {MatTooltip} from '@angular/material/tooltip';
import {Debouncer} from '../utils/debouncer';

export type FilterMatch = {
  startIdx: number;
  endIdx: number;
};

/** Performs filtering of a provided source (default: string) and responds with matches. */
export type FilterFn<T = string> = (source: T) => FilterMatch[];

/** Describes the filtering strategy of the `ng-filter` by providing a generator for the `FilterFn`. */
export type FilterFnGenerator<T = string> = (filter: string) => FilterFn<T>;

/** Input icon type */
type IconType = 'magnifier' | 'filter' | 'no-icon';

/** Default `FilterFn` generator for a generic string search.  */
const genericSearchGenerator: FilterFnGenerator = (filter: string) => {
  return (target: string) => {
    if (!filter) {
      return [];
    }
    const startIdx = target.toLowerCase().indexOf(filter.toLowerCase());

    if (startIdx > -1) {
      return [
        {
          startIdx: startIdx,
          endIdx: startIdx + filter.length,
        },
      ];
    }
    return [];
  };
};

const NOOP = () => {};

const MAT_ICON: {[key in IconType]: string | null} = {
  'filter': 'filter_alt',
  'magnifier': 'search',
  'no-icon': null,
};

/**
 * Generic filter input.
 *
 * Supported CSS variables:
 * --ng-filter-background - Input background.
 * --ng-filter-border-radius - Input border radius.
 * --ng-filter-width - Width of the input (Note: text area, excl. controls).
 * --ng-filter-height - Height of the input.
 * --ng-filter-placeholder-color - Color of the input placeholder.
 * --ng-filter-outline - Input outline enabled when focused.
 */
@Component({
  selector: 'ng-filter',
  templateUrl: './filter.component.html',
  styleUrls: ['./filter.component.scss'],
  imports: [MatIcon, MatTooltip],
})
export class FilterComponent {
  protected readonly input: Signal<ElementRef<any>> = viewChild.required<ElementRef>('input');

  /** Filter event emitted on input typing. Responds with a `FilterFn`. */
  readonly filter: OutputEmitterRef<FilterFn<unknown>> = output<FilterFn<unknown>>();

  /** Emitted when the next match is requested. */
  readonly nextMatched: OutputEmitterRef<void> = output<void>();

  /** Emitted when the previous match is requested. */
  readonly prevMatched: OutputEmitterRef<void> = output<void>();

  /** Total number of matches that resulted from the current filtering. */
  readonly matchesCount: InputSignal<number> = input(0);

  /** Current match index relative to the matches array. */
  readonly currentMatch: InputSignal<number> = input(0);

  /** Filter input debounce. */
  readonly debounce: InputSignal<number> = input(0);

  /** Filter input placeholder. */
  readonly placeholder: InputSignal<string> = input('Search');

  /** Select between a magnifier, a filter or no icon. Default: `magnifier` */
  readonly iconType: InputSignal<IconType> = input<IconType>('magnifier');

  /** Hide the matches count and nav controls from the input. */
  readonly hideMatchesCount: InputSignal<boolean> = input<boolean>(false);

  /**
   * `FilterFn` generator. Use when you want to introduce instance-specific
   * filtering logic and syntax. Default: generic string matching.
   */
  readonly filterFnGenerator: InputSignal<FilterFnGenerator<any>> =
    input<FilterFnGenerator<any>>(genericSearchGenerator);

  readonly hasFilterText: Signal<boolean> = computed<boolean>(() => !!this.filterText().length);

  readonly matIcon: Signal<string | null> = computed(() => MAT_ICON[this.iconType()]);

  private searchDebouncer = new Debouncer();
  private readonly filterText = signal<string>('');

  emitFilter: (s: string) => void = NOOP;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.searchDebouncer.cancel());

    effect(() => {
      this.searchDebouncer = new Debouncer();
      this.emitFilter = this.searchDebouncer.debounce((filterText: string) => {
        this.emitFilterText(filterText);
      }, this.debounce());
    });
  }

  emitNextMatched(): void {
    if (this.matchesCount()) {
      this.nextMatched.emit();
    }
  }

  emitPrevMatched(): void {
    if (this.matchesCount()) {
      this.prevMatched.emit();
    }
  }

  clearFilter(): void {
    this.input().nativeElement.value = '';
    this.searchDebouncer.cancel();

    // We emit directly without a debounce
    this.emitFilterText('');
  }

  private emitFilterText(filterText: string) {
    const filterFn = this.filterFnGenerator()(filterText);
    this.filterText.set(filterText);
    this.filter.emit(filterFn);
  }
}
