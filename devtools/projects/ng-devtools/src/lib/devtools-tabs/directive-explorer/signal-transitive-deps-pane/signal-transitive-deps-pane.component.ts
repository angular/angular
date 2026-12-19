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
  effect,
  inject,
  input,
  InputSignal,
  linkedSignal,
  output,
  Signal,
  OutputEmitterRef,
  signal,
  viewChild,
  WritableSignal,
} from '@angular/core';

import {SignalTransitiveDepsEvent} from './types';
import {Events, MessageBus} from '../../../../../../protocol';
import {
  convertToDevtoolsSignalGraph,
  DevtoolsSignalGraph,
  DevtoolsSignalGraphNode,
} from '../../../shared/signal-graph';
import {SignalsVisualizerComponent} from '../../../shared/signals-visualizer/signals-visualizer.component';
import {SignalDetailsComponent} from '../../../shared/signal-details/signal-details.component';
import {SignalVizPaneWrapperComponent} from '../signal-viz-pane-wrapper/signal-viz-pane-wrapper.component';

@Component({
  selector: 'ng-signal-transitive-deps-pane',
  templateUrl: './signal-transitive-deps-pane.component.html',
  styleUrl: './signal-transitive-deps-pane.component.scss',
  imports: [SignalsVisualizerComponent, SignalDetailsComponent, SignalVizPaneWrapperComponent],
})
export class SignalTransitiveDepsPaneComponent {
  protected readonly visualizer: Signal<SignalsVisualizerComponent> =
    viewChild.required<SignalsVisualizerComponent>('visualizer');

  private readonly messageBus = inject<MessageBus<Events>>(MessageBus);

  protected readonly data: InputSignal<SignalTransitiveDepsEvent | null> =
    input.required<SignalTransitiveDepsEvent | null>();
  protected readonly expanded: InputSignal<boolean> = input<boolean>(false);
  protected readonly close: OutputEmitterRef<void> = output<void>();
  protected readonly expand: OutputEmitterRef<boolean> = output<boolean>();

  protected readonly graph: WritableSignal<DevtoolsSignalGraph | null> =
    signal<DevtoolsSignalGraph | null>(null);
  protected readonly detailsVisible: WritableSignal<boolean> = signal<boolean>(false);

  protected readonly selectedNodeId: WritableSignal<string | null> = linkedSignal({
    source: this.data,
    computation: (source) => source?.signalNode.id ?? null,
  });

  protected readonly selectedNode: Signal<DevtoolsSignalGraphNode | null | undefined> = computed(
    () => {
      const graph = this.graph();
      const selectedNodeId = this.selectedNodeId();

      if (!graph || !selectedNodeId) {
        return null;
      }

      return graph.nodes.find((node) => node.id === selectedNodeId);
    },
  );

  protected readonly paneTitle: Signal<string> = computed(() => {
    const data = this.data();
    return data ? `${data.signalNode.label} transitive dependencies` : '';
  });

  constructor() {
    effect(() => {
      const data = this.data();
      if (!data) {
        return;
      }
      this.messageBus.emit('getSignalTransitiveDependencies', [[data.signalNode]]);
    });

    this.messageBus.on('signalTransitiveDependencies', (graph) => {
      const converted = convertToDevtoolsSignalGraph(graph);
      this.graph.set(converted);
      this.detailsVisible.set(false);
    });
  }

  onNodeClick(node: DevtoolsSignalGraphNode): void {
    this.selectedNodeId.set(node.id);
    this.detailsVisible.set(true);
  }

  expandCluster(clusterId: string): void {
    this.visualizer().expandCluster(clusterId);
  }
}
