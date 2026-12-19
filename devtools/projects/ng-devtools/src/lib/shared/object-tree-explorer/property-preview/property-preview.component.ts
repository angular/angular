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
  input,
  InputSignal,
  output,
  Signal,
  OutputEmitterRef,
} from '@angular/core';
import {PropType} from '../../../../../../protocol';
import {FlatNode} from '../object-tree-types';
import {PropValueHighlighterDirective} from '../prop-value-highlighter/prop-value-highlighter.directive';

@Component({
  selector: 'ng-property-preview',
  templateUrl: './property-preview.component.html',
  styleUrls: [
    './property-preview.component.scss',
    '../prop-value-highlighter/prop-value-highlighter.scss',
  ],
  imports: [PropValueHighlighterDirective],
})
export class PropertyPreviewComponent {
  readonly node: InputSignal<FlatNode> = input.required<FlatNode>();
  readonly inspect: OutputEmitterRef<void> = output<void>();

  readonly isClickableProp: Signal<boolean> = computed(() => {
    const node = this.node();
    return (
      node.prop.descriptor.type === PropType.Function ||
      node.prop.descriptor.type === PropType.HTMLNode
    );
  });
}
