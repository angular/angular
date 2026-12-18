/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  Component,
  ɵFramework as Framework,
  WritableSignal,
  Signal,
  OutputEmitterRef,
  InputSignal,
  computed,
  effect,
  input,
  output,
  signal,
} from '@angular/core';
import {MatExpansionModule} from '@angular/material/expansion';

import {DirectivePosition, SerializedInjectedService} from '../../../../../../../../protocol';
import {
  DirectivePropertyResolver,
  DirectiveTreeData,
} from '../../../property-resolver/directive-property-resolver';
import {DependencyViewerComponent} from './dependency-viewer/dependency-viewer.component';
import {DocsRefButtonComponent} from '../../../../../shared/docs-ref-button/docs-ref-button.component';
import {ObjectTreeExplorerComponent} from '../../../../../shared/object-tree-explorer/object-tree-explorer.component';
import {DevtoolsSignalGraphNode} from '../../../../../shared/signal-graph';
import {FlatNode} from '../../../../../shared/object-tree-explorer/object-tree-types';
import {PropActionsMenuComponent} from './prop-actions-menu/prop-actions-menu.component';
import {PropFilterComponent} from './prop-filter/prop-filter.component';
import {SignalTransitiveDepsEvent} from '../../../signal-transitive-deps-pane/types';

@Component({
  selector: 'ng-property-view-body',
  templateUrl: './property-view-body.component.html',
  styleUrls: ['./property-view-body.component.scss'],
  imports: [
    MatExpansionModule,
    DocsRefButtonComponent,
    DependencyViewerComponent,
    ObjectTreeExplorerComponent,
    PropActionsMenuComponent,
    PropFilterComponent,
  ],
})
export class PropertyViewBodyComponent {
  readonly controller: InputSignal<DirectivePropertyResolver> =
    input.required<DirectivePropertyResolver>();
  readonly directiveInputControls: InputSignal<DirectiveTreeData> =
    input.required<DirectiveTreeData>();
  readonly directivePropControls: InputSignal<DirectiveTreeData> =
    input.required<DirectiveTreeData>();
  readonly directiveOutputControls: InputSignal<DirectiveTreeData> =
    input.required<DirectiveTreeData>();
  readonly directiveStateControls: InputSignal<DirectiveTreeData> =
    input.required<DirectiveTreeData>();
  readonly filterOpened: InputSignal<boolean> = input.required<boolean>();

  readonly inspect: OutputEmitterRef<{
    node: FlatNode;
    directivePosition: DirectivePosition;
  }> = output<{node: FlatNode; directivePosition: DirectivePosition}>();
  readonly showSignalGraph: OutputEmitterRef<DevtoolsSignalGraphNode> =
    output<DevtoolsSignalGraphNode>();
  readonly filterText: WritableSignal<string> = signal('');
  readonly showSignalTransitiveDeps: OutputEmitterRef<SignalTransitiveDepsEvent> =
    output<SignalTransitiveDepsEvent>();

  protected readonly dependencies: Signal<SerializedInjectedService[] | undefined> = computed(
    () => {
      const metadata = this.controller().directiveMetadata;
      if (!metadata) return [];
      if (!('dependencies' in metadata)) return [];

      return metadata.dependencies?.filter((token) =>
        token.token.toLowerCase().includes(this.filterText().toLowerCase()),
      );
    },
  );

  protected readonly panels: WritableSignal<
    {
      title: () => string;
      controls: () => DirectiveTreeData;
    }[]
  > = signal([
    {
      title: (): string => 'Inputs',
      controls: (): DirectiveTreeData => this.directiveInputControls(),
    },
    {
      title: () => 'Props',
      controls: () => this.directivePropControls(),
    },
    {
      title: () => 'Outputs',
      controls: () => this.directiveOutputControls(),
    },
    {
      title: () =>
        this.controller().directiveMetadata?.framework === Framework.Wiz ? 'State' : 'Properties',
      controls: () => this.directiveStateControls(),
    },
  ]);

  protected readonly panelsEmpty: Signal<boolean> = computed(() => {
    return this.panels().every((p) => p.controls().dataSource.data.length === 0);
  });

  readonly controlsLoaded: Signal<boolean> = computed(() => {
    return (
      !!this.directiveStateControls() &&
      !!this.directiveOutputControls() &&
      !!this.directiveInputControls()
    );
  });

  constructor() {
    effect(() => {
      for (const panel of this.panels()) {
        panel.controls().dataSource.filter(this.filterText(), 0);
      }
    });
  }

  updateValue({node, newValue}: {node: FlatNode; newValue: unknown}): void {
    this.controller().updateValue(node, newValue);
  }

  handleInspect(node: FlatNode): void {
    this.inspect.emit({
      node,
      directivePosition: this.controller().directivePosition,
    });
  }
}
