/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ActiveDescendantKeyManager} from '@angular/cdk/a11y';
import {NgTemplateOutlet} from '@angular/common';
import {
  afterNextRender,
  Component,
  DestroyRef,
  effect,
  inject,
  Injector,
  Signal,
  viewChildren,
} from '@angular/core';
import {toSignal} from '@angular/core/rxjs-interop';
import {Router, RouterLink} from '@angular/router';

import {SearchItem} from '../../directives';
import {RelativeLink} from '../../pipes';
import {SearchHistory} from '../../services';
import {getRelativeUrl} from '../../utils';

@Component({
  selector: 'docs-search-history',
  imports: [NgTemplateOutlet, RelativeLink, RouterLink, SearchItem],
  templateUrl: './search-history.component.html',
  styleUrl: './search-history.component.scss',
  host: {
    '(document:keydown)': 'onKeydown($event)',
    '(document:mousemove)': 'onMouseMove($event)',
  },
})
export class SearchHistoryComponent {
  protected readonly items: Signal<readonly SearchItem[]> = viewChildren(SearchItem);

  readonly history: SearchHistory = inject(SearchHistory);
  private readonly injector = inject(Injector);
  private readonly router = inject(Router);

  private readonly keyManager = new ActiveDescendantKeyManager(
    this.items,
    this.injector,
  ).withWrap();

  private lastMouseCoor: {x: number; y: number} = {x: 0, y: 0};

  constructor() {
    inject(DestroyRef).onDestroy(() => this.keyManager.destroy());

    afterNextRender({
      write: () => {
        if (this.items().length) {
          this.keyManager.setFirstItemActive();
        }
      },
    });

    const keyManagerActive = toSignal(this.keyManager.change);

    effect(() => {
      if (keyManagerActive() !== undefined) {
        this.keyManager.activeItem?.scrollIntoView();
      }
    });
  }

  onKeydown(e: KeyboardEvent): void {
    if (e.key === 'Enter') {
      this.navigateToTheActiveItem();
    } else {
      this.keyManager.onKeydown(e);
    }
  }

  onMouseMove(e: MouseEvent): void {
    // Happens before mouseenter
    this.lastMouseCoor = {x: e.clientX, y: e.clientY};
  }

  onMouseEnter(e: MouseEvent, idx: number): void {
    // Since `mouseenter` can be called when there isn't a `mousemove`
    // in the case when the key navigation is scrolling items into the view
    // that happen to be under the mouse cursor, we need to perform a mouse
    // coor check to prevent this undesired behavior.
    const {x, y} = this.lastMouseCoor;
    if (e.clientX === x && e.clientY === y) {
      return;
    }

    this.keyManager.setActiveItem(idx);
  }

  navigateToTheActiveItem(): void {
    const activeItemLink = this.keyManager.activeItem?.item()?.url;

    if (activeItemLink) {
      const url = getRelativeUrl(activeItemLink);
      this.router.navigateByUrl(url);
    }
  }
}
