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
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  output,
  Signal,
  ResourceRef,
  OutputEmitterRef,
  viewChild,
  viewChildren,
  WritableSignal,
} from '@angular/core';

import {ClickOutside, SearchItem} from '../../directives';
import {WINDOW} from '../../providers';
import {Search, SearchHistory} from '../../services';

import {ActiveDescendantKeyManager} from '@angular/cdk/a11y';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {FieldTree, form, FormField} from '@angular/forms/signals';
import {Router, RouterLink} from '@angular/router';
import {fromEvent} from 'rxjs';
import {RelativeLink} from '../../pipes';
import {AlgoliaIcon} from '../algolia-icon/algolia-icon.component';
import {SearchHistoryComponent} from '../search-history/search-history.component';
import {TextField} from '../text-field/text-field.component';
import {getRelativeUrl} from '../../utils';
import {SearchResultItem} from '../../interfaces';

@Component({
  selector: 'docs-search-dialog',
  imports: [
    ClickOutside,
    TextField,
    FormField,
    SearchItem,
    AlgoliaIcon,
    RelativeLink,
    RouterLink,
    SearchHistoryComponent,
  ],
  templateUrl: './search-dialog.component.html',
  styleUrls: ['./search-dialog.component.scss'],
})
export class SearchDialog {
  readonly onClose: OutputEmitterRef<void> = output();
  readonly dialog: Signal<ElementRef<HTMLDialogElement>> =
    viewChild.required<ElementRef<HTMLDialogElement>>('searchDialog');
  readonly items: Signal<readonly SearchItem[]> = viewChildren(SearchItem);

  readonly history: SearchHistory = inject(SearchHistory);
  private readonly search = inject(Search);

  private readonly router = inject(Router);
  private readonly window = inject(WINDOW);
  private readonly injector = inject(Injector);
  private readonly keyManager = new ActiveDescendantKeyManager(
    this.items,
    this.injector,
  ).withWrap();

  readonly resultsResource: ResourceRef<SearchResultItem[] | undefined> =
    this.search.resultsResource;
  readonly searchResults: WritableSignal<SearchResultItem[]> = this.search.searchResults;
  readonly emptyState: WritableSignal<'start' | 'no-results'> = this.search.emptyState;

  searchForm: FieldTree<string> = form(this.search.searchQuery);

  constructor() {
    inject(DestroyRef).onDestroy(() => this.keyManager.destroy());

    // Thinking about refactoring this to a single afterRenderEffect ?
    // Answer: It won't have the same behavior
    effect(() => {
      this.items();
      afterNextRender(
        {
          write: () => this.keyManager.setFirstItemActive(),
        },
        {injector: this.injector},
      );
    });

    this.keyManager.change.pipe(takeUntilDestroyed()).subscribe(() => {
      this.keyManager.activeItem?.scrollIntoView();
    });

    afterNextRender({
      write: () => {
        if (!this.dialog().nativeElement.open) {
          this.dialog().nativeElement.showModal?.();
        }
      },
    });

    fromEvent<KeyboardEvent>(this.window, 'keydown')
      .pipe(takeUntilDestroyed())
      .subscribe((event) => {
        // When user presses Enter we can navigate to currently selected item in the search result list.
        if (event.key === 'Enter') {
          this.navigateToTheActiveItem();
        } else {
          this.keyManager.onKeydown(event);
        }
      });
  }

  closeSearchDialog(): void {
    this.dialog().nativeElement.close();
    this.onClose.emit();
  }

  protected activateItem(index: number): void {
    this.keyManager.setActiveItem(index);
  }

  private navigateToTheActiveItem(): void {
    const activeItemLink: string | undefined = this.keyManager.activeItem?.item()?.url;

    if (!activeItemLink) {
      return;
    }

    this.router.navigateByUrl(getRelativeUrl(activeItemLink));
    this.onClose.emit();
  }
}
