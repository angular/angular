/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  afterRenderEffect,
  Component,
  computed,
  input,
  InputSignal,
  output,
  Signal,
  OutputEmitterRef,
  viewChild,
} from '@angular/core';
import {Route} from '../../../../../../protocol';

import {
  SvgD3Node,
  TreeNodeEqualityFn,
  TreeVisualizerConfig,
} from '../../../shared/tree-visualizer/tree-visualizer';
import {TreeVisualizerComponent} from '../../../shared/tree-visualizer/tree-visualizer.component';
import {
  findRoute,
  RouterTreeD3Node,
  RouterTreeNode,
  RouterTreeVisualizer,
  transformRoutesIntoVisTree,
} from '../router-tree-fns';

const NODE_SNAP_SCALE = 0.6;

@Component({
  selector: 'ng-router-tree-viz',
  templateUrl: './router-tree-viz.component.html',
  imports: [TreeVisualizerComponent],
})
export class RouterTreeVizComponent {
  private readonly routerTree = viewChild<RouterTreeVisualizer>('routerTree');

  protected readonly routes: InputSignal<Route[]> = input.required<Route[]>();
  protected readonly currentMatchedRoute: InputSignal<Route | null> =
    input.required<Route | null>();
  protected readonly showFullPath: InputSignal<boolean> = input<boolean>(false);
  protected readonly routeSelect: OutputEmitterRef<Route> = output<Route>();

  protected readonly routerTreeConfig: Partial<TreeVisualizerConfig<RouterTreeNode>> = {
    nodeSeparation: () => 1,
    d3NodeModifier: (n) => this.d3NodeModifier(n),
  };

  protected readonly d3RootNode: Signal<RouterTreeNode | null> = computed<RouterTreeNode | null>(
    () => {
      const routes = this.routes();
      if (routes.length) {
        return transformRoutesIntoVisTree(routes[0], this.showFullPath());
      }
      return null;
    },
  );

  protected readonly nodeEqualityFn: TreeNodeEqualityFn<RouterTreeNode> = (a, b) => a.id === b.id;

  constructor() {
    afterRenderEffect({
      write: () => this.highlightNode(this.currentMatchedRoute()),
      read: (routeNode) => {
        const node = routeNode();
        if (node) {
          this.routerTree()?.snapToNode(node, NODE_SNAP_SCALE);
        }
      },
    });
  }

  onRouterTreeRender({initial}: {initial: boolean}): void {
    if (initial) {
      this.routerTree()?.snapToRoot(NODE_SNAP_SCALE);
    }
  }

  nodeClick(node: RouterTreeD3Node): void {
    this.routeSelect.emit(node.data.original);
    this.routerTree()?.snapToNode(node.data, 0.7);
  }

  private highlightNode(route: Route | null) {
    const root = this.d3RootNode();
    if (!root || !route) {
      this.routerTree()?.highlightNode(null);
      return;
    }

    const routeNode = findRoute(root, (r) => r.id === route.id);
    if (!routeNode) {
      throw new Error(
        'The route was not found in the mapped router tree visualization data structure.',
      );
    }

    this.routerTree()?.highlightNode(routeNode);

    return routeNode;
  }

  private d3NodeModifier(d3Node: SvgD3Node<RouterTreeNode>) {
    d3Node.attr('class', (node: RouterTreeD3Node) => {
      // Drop all class labels and recompute them.
      const classesToRemove = new Set([
        'node-faded',
        'node-element',
        'node-lazy',
        'node-search',
        'node-environment',
      ]);

      const nodeClasses = d3Node
        .attr('class')
        .split(' ')
        .filter((cls) => !classesToRemove.has(cls));

      if (node.data.isActive) {
        nodeClasses.push('node-element');
      }

      return nodeClasses.join(' ');
    });
  }
}
