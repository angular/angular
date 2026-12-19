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
  inject,
  input,
  InputSignal,
  linkedSignal,
  output,
  OutputEmitterRef,
  resource,
  Signal,
  ResourceRef,
  signal,
  viewChild,
  WritableSignal,
} from '@angular/core';
import {MatSnackBar} from '@angular/material/snack-bar';

import {ApplicationOperations} from '../../../application-operations/index';
import {FrameManager} from '../../../application-services/frame_manager';
import {
  AvailableActions,
  SignalDetailsComponent,
} from '../../../shared/signal-details/signal-details.component';
import {SignalGraphManager} from '../signal-graph-manager/signal-graph-manager';
import {DevtoolsSignalGraphNode} from '../../../shared/signal-graph';
import {SignalsVisualizerComponent} from '../../../shared/signals-visualizer/signals-visualizer.component';
import {ElementPosition} from '../../../../../../protocol';
import {SignalTransitiveDepsEvent} from '../signal-transitive-deps-pane/types';
import {SUPPORTED_APIS} from '../../../application-providers/supported_apis';
import {SignalVizPaneWrapperComponent} from '../signal-viz-pane-wrapper/signal-viz-pane-wrapper.component';

type SelectedNodeSource = {
  element: ElementPosition | undefined;
  externallySelectedNodeId: string | null;
};

@Component({
  templateUrl: './signal-graph-pane.component.html',
  selector: 'ng-signal-graph-pane',
  styleUrl: './signal-graph-pane.component.scss',
  imports: [SignalsVisualizerComponent, SignalDetailsComponent, SignalVizPaneWrapperComponent],
})
export class SignalGraphPaneComponent {
  protected readonly visualizer: Signal<SignalsVisualizerComponent> =
    viewChild.required<SignalsVisualizerComponent>('visualizer');

  protected readonly signalGraph: SignalGraphManager = inject(SignalGraphManager);
  private readonly appOperations = inject(ApplicationOperations);
  private readonly frameManager = inject(FrameManager);
  private readonly snackBar = inject(MatSnackBar);
  private readonly supportedApis = inject(SUPPORTED_APIS);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly elementName: InputSignal<string | undefined> = input<string>();
  protected readonly expanded: InputSignal<boolean> = input<boolean>(false);
  protected readonly close: OutputEmitterRef<void> = output<void>();
  protected readonly expand: OutputEmitterRef<boolean> = output<boolean>();

  protected readonly showTransitiveDeps: OutputEmitterRef<SignalTransitiveDepsEvent> =
    output<SignalTransitiveDepsEvent>();

  constructor() {
    const unsubscribe = this.appOperations.onSignalBreakpointsCleared?.(() => {
      this.activeBreakpoints.value.set(new Set());
    });
    if (unsubscribe) {
      this.destroyRef.onDestroy(unsubscribe);
    }
  }

  // Source for selected node ID.
  // Use only for triggering behavior dependent on external node ID changes.
  protected readonly externallySelectedNodeId: InputSignal<{
    id: string;
  } | null> = input<{id: string} | null>(null);

  private readonly selectedNodeSource = computed<SelectedNodeSource>(() => ({
    element: this.signalGraph.element(),
    externallySelectedNodeId: this.externallySelectedNodeId()?.id ?? null,
  }));

  // Use a single source of truth for the selected node ID.
  // The selected node ID computation is triggered either
  // by an element (graph) change or externally selected node ID change.
  protected readonly selectedNodeId: WritableSignal<string | null> = linkedSignal<
    SelectedNodeSource,
    string | null
  >({
    source: this.selectedNodeSource,
    computation: (source, prev) => {
      // If the element changes, this means we have a new graph => reset
      if (prev?.value && source.element !== prev.source.element) {
        return null;
      }
      // In all other cases (e.g. initialization,  externally selected node change),
      // use the externally selected node as a value.
      return source.externallySelectedNodeId;
    },
  });

  protected selectedNode: Signal<DevtoolsSignalGraphNode | undefined> = computed(() => {
    const signalGraph = this.signalGraph.graph();
    if (!signalGraph) {
      return undefined;
    }
    const selectedNodeId = this.selectedNodeId();
    if (!selectedNodeId) {
      return undefined;
    }
    return signalGraph.nodes.find((node) => node.id === selectedNodeId);
  });

  protected readonly sigDetailsAvailableActions: Signal<Partial<AvailableActions>> = computed<
    Partial<AvailableActions>
  >(() => ({
    showTransitiveDeps: this.supportedApis().transitiveSignalDepsInspection,
  }));

  protected readonly paneTitle: Signal<string> = computed(() => {
    const elementName = this.elementName();

    if (elementName && this.expanded()) {
      return `${elementName} signal graph`;
    }

    return '';
  });

  protected readonly detailsVisible: WritableSignal<boolean> = signal(false);

  // Track active breakpoints for the currently inspected component graph.
  protected readonly activeBreakpoints: ResourceRef<Set<string>> = resource({
    params: () => {
      const element = this.signalGraph.element();
      const frame = this.frameManager.selectedFrame();
      if (!element || !frame) {
        return undefined;
      }
      return {element, frame};
    },
    loader: async ({params}) => {
      const positions = await this.appOperations.getActiveSignalBreakpoints(params.frame);
      const activeIds = new Set<string>();
      for (const pos of positions) {
        if (JSON.stringify(pos.locator) === JSON.stringify(params.element)) {
          activeIds.add(pos.signalId);
        }
      }
      return activeIds;
    },
    defaultValue: new Set<string>(),
  });

  protected hasBreakpoint(node: DevtoolsSignalGraphNode | undefined): boolean {
    if (!node) return false;
    return this.activeBreakpoints.value()?.has(node.id) ?? false;
  }

  protected empty: Signal<boolean> = computed(() => !(this.signalGraph.graph()?.nodes.length! > 0));

  onNodeClick(node: DevtoolsSignalGraphNode): void {
    this.selectedNodeId.set(node.id);
    this.detailsVisible.set(true);
  }

  gotoSource(node: DevtoolsSignalGraphNode): void {
    const frame = this.frameManager.selectedFrame();
    if (!frame) {
      console.warn('[Angular DevTools]: No frame selected for signal operation.');
      return;
    }
    this.appOperations.inspectSignal(
      {
        locator: this.signalGraph.element()!,
        signalId: node.id,
      },
      frame,
    );
  }

  async setBreakpoint(node: DevtoolsSignalGraphNode): Promise<void> {
    const frame = this.frameManager.selectedFrame();
    if (!frame) {
      console.warn('[Angular DevTools]: No frame selected for signal operation.');
      return;
    }
    const success = await this.appOperations.setSignalBreakpoint(
      {
        locator: this.signalGraph.element()!,
        signalId: node.id,
      },
      frame,
    );
    if (success) {
      this.activeBreakpoints.value.update((set) => new Set(set).add(node.id));
    } else {
      this.snackBar.open(
        'Failed to set signal breakpoint. Try refreshing the page or reopening DevTools.',
        'Dismiss',
        {duration: 3000},
      );
    }
  }

  async removeBreakpoint(node: DevtoolsSignalGraphNode): Promise<void> {
    const frame = this.frameManager.selectedFrame();
    if (!frame) {
      console.warn('[Angular DevTools]: No frame selected for signal operation.');
      return;
    }
    const success = await this.appOperations.removeSignalBreakpoint(
      {
        locator: this.signalGraph.element()!,
        signalId: node.id,
      },
      frame,
    );
    if (success) {
      this.activeBreakpoints.value.update((set) => {
        const newSet = new Set(set);
        newSet.delete(node.id);
        return newSet;
      });
    } else {
      this.snackBar.open(
        'Failed to remove signal breakpoint. Try refreshing the page or reopening DevTools.',
        'Dismiss',
        {duration: 3000},
      );
    }
  }

  expandCluster(clusterId: string): void {
    this.visualizer().expandCluster(clusterId);
  }

  highlightDeps({
    node,
    direction,
  }: {
    node: DevtoolsSignalGraphNode;
    direction: 'up' | 'down';
  }): void {
    this.visualizer().highlightDependencies(node, direction);
  }
}
