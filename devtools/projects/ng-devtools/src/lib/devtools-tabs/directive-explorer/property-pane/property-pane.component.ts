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
import {
  DeferBlock,
  ControlFlowBlock,
  DirectivePosition,
  ForLoopBlock,
  DirectiveType,
} from '../../../../../../protocol';

import {IndexedNode} from '../directive-forest/index-forest';
import {PropertyPaneHeaderComponent} from './property-pane-header/property-pane-header.component';
import {DeferViewComponent} from './defer-view/defer-view.component';
import {ForLoopViewComponent} from './for-loop-view/for-loop-view.component';
import {HydrationErrorViewComponent} from './hydration-error-view/hydration-error-view.component';
import {PropertyViewComponent} from './property-view/property-view.component';
import {FlatNode} from '../../../shared/object-tree-explorer/object-tree-types';
import {DevtoolsSignalGraphNode} from '../../../shared/signal-graph';
import {BlockType} from '../../../shared/utils/control-flow';
import {SignalTransitiveDepsEvent} from '../signal-transitive-deps-pane/types';

@Component({
  selector: 'ng-property-pane',
  templateUrl: './property-pane.component.html',
  styleUrls: ['./property-pane.component.scss'],
  imports: [
    PropertyPaneHeaderComponent,
    PropertyViewComponent,
    DeferViewComponent,
    ForLoopViewComponent,
    HydrationErrorViewComponent,
  ],
})
export class PropertyPaneComponent {
  readonly currentSelectedElement: InputSignal<IndexedNode | null> =
    input.required<IndexedNode | null>();
  readonly hasHydrationMismatch: InputSignal<boolean> = input(false);

  readonly viewSource: OutputEmitterRef<string> = output<string>();
  readonly inspect: OutputEmitterRef<{
    node: FlatNode;
    directivePosition: DirectivePosition;
  }> = output<{node: FlatNode; directivePosition: DirectivePosition}>();
  readonly showSignalGraph: OutputEmitterRef<DevtoolsSignalGraphNode | null> =
    output<DevtoolsSignalGraphNode | null>();
  readonly showSignalTransitiveDeps: OutputEmitterRef<SignalTransitiveDepsEvent> =
    output<SignalTransitiveDepsEvent>();
  readonly inspectHydrationNode: OutputEmitterRef<void> = output<void>();
  readonly logHydrationNode: OutputEmitterRef<void> = output<void>();
  readonly highlightHydrationNode: OutputEmitterRef<void> = output<void>();
  readonly unhighlightHydrationNode: OutputEmitterRef<void> = output<void>();

  readonly BlockType: {
    isDeferBlock(node: ControlFlowBlock | null): node is DeferBlock;
    isForLoopBlock(node: ControlFlowBlock | null): node is ForLoopBlock;
  } = BlockType;

  readonly currentDirectives: Signal<DirectiveType[] | undefined> = computed(() => {
    const selected = this.currentSelectedElement();
    if (!selected) {
      return;
    }
    const directives = [];
    if (selected.component) {
      directives.push(selected.component);
    }
    if (selected.directives) {
      directives.push(...selected.directives);
    }

    return directives;
  });
}
