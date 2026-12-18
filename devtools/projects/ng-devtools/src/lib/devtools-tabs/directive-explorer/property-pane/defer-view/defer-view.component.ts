/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, computed, input, Signal, InputSignal} from '@angular/core';
import {MatToolbar} from '@angular/material/toolbar';
import {DeferBlock} from '../../../../../../../protocol';

@Component({
  templateUrl: './defer-view.component.html',
  selector: 'ng-defer-view',
  styleUrls: ['./defer-view.component.scss', '../styles/view-tab.scss'],
  imports: [MatToolbar],
})
export class DeferViewComponent {
  readonly defer: InputSignal<DeferBlock> = input.required<NonNullable<DeferBlock>>();

  readonly loadingBlockInfo: Signal<string | null> = computed(() => {
    const loadingBlock = this.defer().blocks.loadingBlock;
    if (!loadingBlock.exists) {
      return null;
    }

    const info: string[] = [];
    if (loadingBlock.minimumTime) {
      info.push(`minimum ${loadingBlock.minimumTime}ms`);
    }
    if (loadingBlock.afterTime) {
      info.push(`after ${loadingBlock.afterTime}ms`);
    }
    return info.length ? `(${info.join(', ')})` : null;
  });

  readonly hasDeclaredBlocks: Signal<boolean> = computed(() => {
    const blocks = this.defer().blocks;
    return blocks.hasErrorBlock || blocks.placeholderBlock.exists || blocks.loadingBlock.exists;
  });
}
