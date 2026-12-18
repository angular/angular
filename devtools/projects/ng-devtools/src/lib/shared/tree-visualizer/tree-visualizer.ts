/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as d3 from 'd3';
import {GraphRenderer} from './graph-renderer';
import {Debouncer} from '../utils/debouncer';

let arrowDefId = 0;
let instanceIdx = 0;

const MAX_NODE_LABEL_LENGTH = 25;
const RESIZE_OBSERVER_DEBOUNCE = 250;

export interface TreeNode {
  label: string;
  subLabel?: string;
  children: TreeNode[];
}

export type TreeD3Node<T extends TreeNode> = d3.HierarchyPointNode<T>;

export type SvgD3Node<T extends TreeNode> = d3.Selection<
  d3.BaseType,
  TreeD3Node<T>,
  HTMLElement,
  TreeD3Node<T>
>;

export type SvgD3Link<T extends TreeNode> = d3.Selection<
  SVGPathElement,
  d3.HierarchyPointNode<T>,
  HTMLElement,
  TreeD3Node<T>
>;

export type TreeNodeEqualityFn<T extends TreeNode> = (a: T, b: T) => boolean;

export interface TreeVisualizerConfig<T extends TreeNode> {
  /** WARNING: For vertically-oriented trees, use separation greater than `1` */
  orientation: 'horizontal' | 'vertical';
  nodeSize: [width: number, height: number];
  nodeSeparation: (nodeA: TreeD3Node<T>, nodeB: TreeD3Node<T>) => number;
  nodeLabelSize: [width: number, height: number];
  arrowDirection: 'parent-to-child' | 'child-to-parent';
  /** Perform custom changes on the SVG node (e.g. set classes, colors, attributes, etc.) */
  d3NodeModifier: (node: SvgD3Node<T>) => void;
  /** Perform custom changes on the SVG link (e.g. set classes, colors, attributes, etc.) */
  d3LinkModifier: (link: SvgD3Link<T>) => void;
}

// For easier compatibility with d3 v5
// Inspired by https://www.mulberryhousesoftware.com/articles/supporting-two-major-versions-of-d3
function wrapEvent<E, V>(fn: (e: E) => void): (e: E) => void;
function wrapEvent<E, V>(fn: (e: E, node: V) => void): (e: E, node: V) => void;
function wrapEvent<E, V>(fn: (e: E, node: V) => void): (e: E, node: V) => void {
  return (e: E, node: V) => fn(e, node);
}

export class TreeVisualizer<T extends TreeNode = TreeNode> extends GraphRenderer<T, TreeD3Node<T>> {
  private zoomController: d3.ZoomBehavior<HTMLElement, unknown> | null = null;
  private snappedNode: {node: TreeD3Node<T>; scale: number} | null = null;
  private highlightedNode: T | null = null;
  private snappedNodeListenersDisposeFn?: () => void;
  private readonly config: TreeVisualizerConfig<T>;
  private readonly defaultConfig: TreeVisualizerConfig<T> = {
    orientation: 'horizontal',
    nodeSize: [200, 500],
    nodeSeparation: () => 2,
    nodeLabelSize: [250, 60],
    arrowDirection: 'parent-to-child',
    d3NodeModifier: () => {},
    d3LinkModifier: () => {},
  };

  constructor(
    private readonly containerElement: HTMLElement,
    private readonly graphElement: HTMLElement,
    // Used for improved focus/snapped node retention on tree update.
    private readonly nodeEqualityFn: TreeNodeEqualityFn<T> | null,
    config: Partial<TreeVisualizerConfig<T>> = {},
  ) {
    super();
    instanceIdx++;

    this.config = {
      ...this.defaultConfig,
      ...config,
    };

    this.manageSnappedNode();
  }

  override root: TreeD3Node<T> | null = null;

  override zoomScale(scale: number): void {
    if (this.zoomController) {
      this.zoomController.scaleTo(d3.select<HTMLElement, unknown>(this.containerElement), scale);
    }
  }

  /** Snaps to the root node. NOTE: Relies on container size. */
  override snapToRoot(scale = 1): void {
    if (this.root) {
      this.snapToD3Node(this.root, scale);
    }
  }

  /** Snaps to a provided node. NOTE: Relies on container size. */
  override snapToNode(node: T, scale = 1): void {
    const d3Node = this.findD3NodeByDataNode(node);
    if (d3Node) {
      this.snapToD3Node(d3Node, scale);
    }
  }

  /** Adds an outline to the provided node. Using `null`, clears the highlighted node. */
  override highlightNode(node: T | null): void {
    this.highlightedNode = node;
    d3.select(this.containerElement)
      .selectAll<HTMLElement, TreeD3Node<T>>('.node-wrapper .node')
      .classed('highlighted', (n) => n.data === node);
  }

  override getInternalNodeById(id: string): TreeD3Node<T> | null {
    const selection = d3
      .select<HTMLElement, TreeD3Node<T>>(this.containerElement)
      .select(`.node[data-id="${id}"]`);
    if (selection.empty()) {
      return null;
    }
    return selection.datum();
  }

  override cleanup(): void {
    super.cleanup();
    d3.select(this.graphElement).selectAll('*').remove();
    this.smartSnappedNodeReset();
  }

  override dispose(): void {
    super.dispose();
    d3.select(this.containerElement).interrupt();
    this.snappedNodeListenersDisposeFn?.();
  }

  override render(root: T): void {
    // cleanup old graph
    this.cleanup();

    const data = d3.hierarchy(root, (node: T) => node.children as Array<T>);
    const tree = d3.tree<T>();
    const svg = d3.select(this.containerElement);
    const g = d3.select<HTMLElement, TreeD3Node<T>>(this.graphElement);

    this.zoomController = d3.zoom<HTMLElement, unknown>().scaleExtent([0.1, 2]);
    this.zoomController.on(
      'start zoom end',
      wrapEvent((e: {transform: number}) => {
        g.attr('transform', e.transform);
      }),
    );
    svg.call(this.zoomController);

    // Compute the new tree layout.
    tree.nodeSize(this.config.nodeSize);
    tree.separation((a: TreeD3Node<T>, b: TreeD3Node<T>) => {
      return this.config.nodeSeparation(a, b);
    });

    const nodes = tree(data);
    this.root = nodes;

    arrowDefId++;
    svg
      .append('svg:defs')
      .selectAll('marker')
      .data([`end${arrowDefId}`]) // Different link/path types can be defined here
      .enter()
      .append('svg:marker') // This section adds in the arrows
      .attr('id', String)
      .attr('viewBox', '0 -5 10 10')
      .attr('refX', 10)
      .attr('refY', 0)
      .attr('class', 'arrow')
      .attr('markerWidth', 6)
      .attr('markerHeight', 6)
      .attr('orient', 'auto')
      .append('svg:path')
      .attr('d', 'M0,-5L10,0L0,5');

    svg
      .append('svg:defs')
      .selectAll('marker')
      .data([`start${arrowDefId}`]) // Different link/path types can be defined here
      .enter()
      .append('svg:marker') // This section adds in the arrows
      .attr('id', String)
      .attr('viewBox', '0 -5 10 10')
      .attr('refX', 0)
      .attr('refY', 0)
      .attr('class', 'arrow')
      .attr('markerWidth', 6)
      .attr('markerHeight', 6)
      .attr('orient', 'auto')
      .append('svg:path')
      .attr('d', 'M10,-5L0,0L10,5');

    const [labelWidth, labelHeight] = this.config.nodeLabelSize;
    const halfLabelWidth = labelWidth / 2;
    const halfLabelHeight = labelHeight / 2;

    const d3Link = g
      .selectAll('.link')
      .data(nodes.descendants().slice(1))
      .enter()
      .append('path')
      .attr('aria-labelledby', (_, idx) => `tree-link-${instanceIdx}-${idx}`)
      .attr('class', 'link')
      .attr(
        this.config.arrowDirection === 'parent-to-child' ? 'marker-start' : 'marker-end',
        this.config.arrowDirection === 'parent-to-child'
          ? `url(#start${arrowDefId})`
          : `url(#end${arrowDefId})`,
      )
      .attr('d', (node: TreeD3Node<T>) => {
        const {x, y} = this.getNodeCoor(node);
        const {x: parentX, y: parentY} = this.getNodeCoor(node.parent!);

        if (this.config.orientation === 'horizontal') {
          return `
            M${x - halfLabelWidth},${y}
            C${(x + parentX) / 2},
              ${y} ${(x + parentX) / 2},
              ${parentY} ${parentX + halfLabelWidth},
              ${parentY}`;
        }

        return `
          M${x},${y - halfLabelHeight}
          C${x},
            ${(y + parentY) / 2} ${parentX},
            ${(y + parentY) / 2} ${parentX},
            ${parentY + halfLabelHeight}`;
      });

    this.config.d3LinkModifier(d3Link);

    // Set accessibility title
    d3Link
      .append('title')
      .attr('id', (_, idx) => `tree-link-${instanceIdx}-${idx}`)
      .text((node: TreeD3Node<T>) => {
        const parentLabel = node.parent!.data.label;
        const nodeLabel = node.data.label;
        if (parentLabel && nodeLabel) {
          return `${parentLabel}-${nodeLabel}`;
        }
        const definedLabel = nodeLabel || parentLabel || 'Disconnected';

        return definedLabel + ' link';
      });

    // Declare the nodes
    const d3NodeG = g
      .selectAll('g.node-group')
      .data(nodes.descendants())
      .enter()
      .append('g')
      .attr('class', 'node-group')
      .on(
        'click',
        wrapEvent((pointerEvent: PointerEvent, node: TreeD3Node<T>) => {
          this.nodeClickListeners.forEach((listener) => listener(pointerEvent, node));
        }),
      )
      .on(
        'mouseover',
        wrapEvent((event: MouseEvent, node: TreeD3Node<T>) => {
          this.nodeMouseoverListeners.forEach((listener) => listener(event, node));
        }),
      )
      .on(
        'mouseout',
        wrapEvent((event: MouseEvent, node: TreeD3Node<T>) => {
          this.nodeMouseoutListeners.forEach((listener) => listener(event, node));
        }),
      )
      .attr('transform', (node: TreeD3Node<T>) => {
        const {x, y} = this.getNodeCoor(node);
        return `translate(${x},${y})`;
      })
      .attr('aria-labelledby', (_, idx) => `tree-node-${instanceIdx}-${idx}`);

    // Set accessibility title
    d3NodeG
      .append('title')
      .attr('id', (_, idx) => `tree-node-${instanceIdx}-${idx}`)
      .text((node: TreeD3Node<T>) => `${node.data.label || 'Empty'} node`);

    const d3Node = d3NodeG
      .append('foreignObject')
      .attr('class', 'node-wrapper')
      .attr('width', labelWidth)
      .attr('height', labelHeight)
      .attr('x', -halfLabelWidth)
      .attr('y', -halfLabelHeight)
      .append('xhtml:div')
      .attr('class', 'node')
      .classed('highlighted', (n) => n.data === this.highlightedNode)
      .style('position', 'relative')
      .text((node: TreeD3Node<T>) => {
        const label = node.data.label;
        return label.length > MAX_NODE_LABEL_LENGTH
          ? label.slice(0, MAX_NODE_LABEL_LENGTH - '...'.length) + '...'
          : label;
      });

    d3Node.each(function (node: TreeD3Node<T>) {
      const subLabel = node.data.subLabel;
      if (subLabel) {
        d3.select(this).append('div').attr('class', 'sub-label').text(subLabel);
      }
    });

    this.config.d3NodeModifier(d3Node);

    svg.attr('height', '100%').attr('width', '100%');
  }

  /** Returns the node coordinates based on orientation. */
  private getNodeCoor(node: TreeD3Node<T>): {x: number; y: number} {
    const {x, y} = node;

    if (this.config.orientation === 'horizontal') {
      return {
        x: y,
        y: x,
      };
    }
    return {x, y};
  }

  private manageSnappedNode() {
    this.keepSnappedNodeOnFocus();
    this.cleanSnappedNodeOnInteraction();
  }

  private keepSnappedNodeOnFocus() {
    let initCall = true;
    const debouncer = new Debouncer();
    const resizeObserver = new ResizeObserver(
      debouncer.debounce(([entry]) => {
        if (!entry || !entry.contentRect.width || !entry.contentRect.height || !this.snappedNode) {
          return;
        }
        // Avoid executing the code on observer init.
        // The node is already being snapped.
        if (initCall) {
          initCall = false;
          return;
        }

        const {node, scale} = this.snappedNode;
        this.snapToD3Node(node, scale);
      }, RESIZE_OBSERVER_DEBOUNCE),
    );

    resizeObserver.observe(this.containerElement);

    this.snappedNodeListenersDisposeFn = () => {
      resizeObserver.disconnect();
      debouncer.cancel();
    };
  }

  private cleanSnappedNodeOnInteraction() {
    const svg = d3.select(this.containerElement);
    svg.on('mousedown wheel', () => {
      this.snappedNode = null;
    });
  }

  private snapToD3Node(node: TreeD3Node<T>, scale = 1): void {
    const svg = d3.select(this.containerElement);
    const contHalfWidth = this.containerElement.clientWidth / 2;
    const contHalfHeight = this.containerElement.clientHeight / 2;
    const {x, y} = this.getNodeCoor(node);

    const t = d3.zoomIdentity
      .translate(contHalfWidth, contHalfHeight)
      .scale(scale)
      .translate(-x, -y);
    svg.transition().duration(500).call(this.zoomController!.transform, t);

    this.snappedNode = {node, scale};
  }

  private findD3NodeByDataNode(node: T): TreeD3Node<T> | null {
    if (!this.root) {
      return null;
    }

    let curr: TreeD3Node<T> | undefined;
    const stack: TreeD3Node<T>[] = [this.root];

    while (stack.length) {
      curr = stack.pop();

      if (curr?.data === node) {
        return curr;
      } else if (curr?.children) {
        for (const child of curr.children) {
          stack.push(child);
        }
      }
    }

    return null;
  }

  /**
   * Resets `snappedNode` only if the current tree doesn't contain it.
   * Will perform deep equality check, if `nodeEqualityFn` is provided;
   * or fallback to a shallow comparison, if not.
   */
  private smartSnappedNodeReset() {
    const snappedNode = this.snappedNode?.node.data;
    if (!this.root?.data || !snappedNode) {
      // Null input data; reset.
      this.snappedNode = null;
      return;
    }

    const stack = [this.root];

    while (stack.length) {
      const node = stack.pop()!;

      if (
        this.nodeEqualityFn
          ? this.nodeEqualityFn(node.data, snappedNode)
          : node.data === snappedNode
      ) {
        // Node found; do not reset.
        return;
      }
      for (const child of node?.children || []) {
        stack.push(child);
      }
    }

    // Node not found; reset.
    this.snappedNode = null;
  }
}
