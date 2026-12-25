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
  inject,
  input,
  InputSignal,
  InputSignalWithTransform,
  output,
  Signal,
  OutputEmitterRef,
} from '@angular/core';
import {Platform} from '@angular/cdk/platform';
import {MatIcon} from '@angular/material/icon';

import {DebugSignalGraphNode, ElementPosition, Events, MessageBus} from '../../../../../protocol';
import {SignalValueTreeComponent} from './signal-value-tree/signal-value-tree.component';
import {ButtonComponent} from '../button/button.component';
import {
  isClusterNode,
  isSignalNode,
  DevtoolsSignalGraphNode,
  DevtoolsClusterNodeType,
  DevtoolsSignalNode,
  DevtoolsClusterNode,
  DevtoolsSignalGraph,
  DevtoolsSignalGraphCluster,
} from '../signal-graph';
import {MatTooltip} from '@angular/material/tooltip';
import {IconComponent} from '../icon/icon.component';
import {SUPPORTED_APIS, SupportedApisSignal} from '../../application-providers/supported_apis';
import {SignalTransitiveDepsEvent} from '../../devtools-tabs/directive-explorer/signal-transitive-deps-pane/types';

const TYPE_CLASS_MAP: {[key in DebugSignalGraphNode['kind']]: string} = {
  'signal': 'type-signal',
  'computed': 'type-computed',
  'effect': 'type-effect',
  'afterRenderEffectPhase': 'type-effect',
  'template': 'type-template',
  'linkedSignal': 'type-linked-signal',
  'childSignalProp': 'type-child-signal-prop',
  'unknown': 'type-unknown',
};

const CLUSTER_TYPE_CLASS_MAP: {[key in DevtoolsClusterNodeType]: string} = {
  'resource': 'type-resource',
};

interface ResourceCluster {
  isLoading: string;
  status: string;
  errored: boolean;
}

/** Available actions for a signal node. */
export interface AvailableActions {
  /** Show source of a regular signal node. */
  gotoSource: boolean;

  /** Expand a cluster node. */
  expandCluster: boolean;

  /** Highlight local downstream dependants. */
  highlightDownstreamDeps: boolean;

  /** Highlight local upstream dependencies. */
  highlightUpstreamDeps: boolean;

  /** Show a graph with all transitive dependencies of the selected node. */
  showTransitiveDeps: boolean;

  /** Set breakpoint at signal source. */
  setBreakpoint: boolean;

  /** Watch signal node. */
  watch: boolean;
}

const DEFAULT_ACTIONS: AvailableActions = {
  gotoSource: true,
  expandCluster: true,
  highlightDownstreamDeps: true,
  highlightUpstreamDeps: true,
  showTransitiveDeps: false,
  setBreakpoint: true,
  watch: true,
};

@Component({
  selector: 'ng-signal-details',
  templateUrl: './signal-details.component.html',
  styleUrl: './signal-details.component.scss',
  imports: [SignalValueTreeComponent, MatIcon, ButtonComponent, MatTooltip, IconComponent],
})
export class SignalDetailsComponent {
  private readonly platform = inject(Platform);
  protected readonly supportsBreakpoints: boolean = !this.platform.FIREFOX;

  protected readonly supportedApis: SupportedApisSignal = inject(SUPPORTED_APIS);
  private readonly messageBus = inject<MessageBus<Events>>(MessageBus);

  /** Signal node to show details for. */
  protected readonly node: InputSignal<DevtoolsSignalGraphNode> =
    input.required<DevtoolsSignalGraphNode>();

  /** Node's host signal graph. */
  protected readonly graph: InputSignal<DevtoolsSignalGraph> =
    input.required<DevtoolsSignalGraph>();

  /** Signal node host element. Required for nested signal values inspection. */
  protected readonly element: InputSignal<ElementPosition | undefined> = input<ElementPosition>();

  protected readonly hasBreakpoint: InputSignal<boolean> = input<boolean>(false);

  /** Target node of transitive deps signal graph. Required for nested signal values inspection. */
  protected readonly transitiveDepsNode: InputSignal<DebugSignalGraphNode | undefined> =
    input<DebugSignalGraphNode>();

  protected readonly availableActions: InputSignalWithTransform<
    AvailableActions,
    Partial<AvailableActions>
  > = input<AvailableActions, Partial<AvailableActions>>(DEFAULT_ACTIONS, {
    transform: (value: Partial<AvailableActions>): AvailableActions => ({
      ...DEFAULT_ACTIONS,
      ...value,
    }),
  });

  protected readonly gotoSource: OutputEmitterRef<DevtoolsSignalGraphNode> =
    output<DevtoolsSignalGraphNode>();
  protected readonly setBreakpoint: OutputEmitterRef<DevtoolsSignalGraphNode> =
    output<DevtoolsSignalGraphNode>();
  protected readonly removeBreakpoint: OutputEmitterRef<DevtoolsSignalGraphNode> =
    output<DevtoolsSignalGraphNode>();
  protected readonly expandCluster: OutputEmitterRef<string> = output<string>();
  protected readonly highlightDeps: OutputEmitterRef<{
    node: DevtoolsSignalGraphNode;
    direction: 'up' | 'down';
  }> = output<{
    node: DevtoolsSignalGraphNode;
    direction: 'up' | 'down';
  }>();
  protected readonly close: OutputEmitterRef<void> = output<void>();

  protected readonly showTransitiveDeps: OutputEmitterRef<SignalTransitiveDepsEvent> =
    output<SignalTransitiveDepsEvent>();

  protected readonly TYPE_CLASS_MAP: {
    signal: string;
    computed: string;
    effect: string;
    template: string;
    linkedSignal: string;
    afterRenderEffectPhase: string;
    childSignalProp: string;
    unknown: string;
  } = TYPE_CLASS_MAP;
  protected readonly CLUSTER_TYPE_CLASS_MAP: {
    resource: string;
  } = CLUSTER_TYPE_CLASS_MAP;

  protected readonly isSignalNode: typeof isSignalNode = isSignalNode;
  protected readonly isClusterNode: typeof isClusterNode = isClusterNode;

  protected readonly actionsVisible: Signal<boolean> = computed(
    () => !!Object.values(this.availableActions()).find((a) => a),
  );

  protected readonly cluster: Signal<DevtoolsSignalGraphCluster | null> = computed(() => {
    const node = this.node();
    if (isSignalNode(node) && node.clusterId) {
      return this.graph().clusters[node.clusterId]!;
    }
    return null;
  });

  protected resourceCluster: Signal<ResourceCluster | null> = computed<ResourceCluster | null>(
    () => {
      const node = this.node();
      if (!isClusterNode(node) || node.clusterType !== 'resource') {
        return null;
      }

      const getCompoundNodeVal = this.getCompoundNodeValueHof(node);

      return {
        status: getCompoundNodeVal('status') || 'idle',
        isLoading: getCompoundNodeVal('isLoading') || 'false',
        errored: !!getCompoundNodeVal('error'),
      };
    },
  );

  protected readonly previewableNode: Signal<DevtoolsSignalNode | null> =
    computed<DevtoolsSignalNode | null>(() => {
      const selectedNode = this.node();
      if (!selectedNode) {
        return null;
      }

      let previewableNode: DevtoolsSignalNode;

      if (isClusterNode(selectedNode)) {
        if (!selectedNode.previewNode) {
          return null;
        }
        previewableNode = this.graph().nodes[selectedNode.previewNode] as DevtoolsSignalNode;
      } else {
        previewableNode = selectedNode;
      }

      return previewableNode;
    });

  protected readonly fallbackPreview: Signal<string> = computed<string>(() => {
    const node = this.node();
    if (isSignalNode(node)) {
      return String(node.preview.value);
    }
    return '';
  });

  protected isWatchable(node: DevtoolsSignalGraphNode): node is DevtoolsSignalNode {
    return (
      this.supportedApis().signalWatch &&
      isSignalNode(node) &&
      (node.kind === 'signal' || node.kind === 'computed' || node.kind === 'linkedSignal')
    );
  }

  protected toggleIsBeingWatched(): void {
    const selectedNode = this.node();
    if (!this.isWatchable(selectedNode)) return;
    this.messageBus.emit('toggleWatchSignal', [selectedNode.id]);
  }

  private getCompoundNodeValueHof(node: DevtoolsClusterNode) {
    const compoundNodes = (this.graph().nodes.filter(
      (n) => isSignalNode(n) && n.clusterId === node.id,
    ) || []) as DevtoolsSignalNode[];

    return (name: string) =>
      compoundNodes?.find((n) => n.label === name)?.preview.preview.replace(/"/g, '');
  }
}
