/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  CdkVirtualScrollViewport,
  CdkFixedSizeVirtualScroll,
  CdkVirtualForOf,
} from '@angular/cdk/scrolling';
import {
  afterRenderEffect,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  InputSignal,
  output,
  Signal,
  OutputEmitterRef,
  signal,
  untracked,
  viewChild,
  WritableSignal,
} from '@angular/core';
import {MatIcon} from '@angular/material/icon';
import {MatSnackBar} from '@angular/material/snack-bar';
import {MatTooltip} from '@angular/material/tooltip';
import {
  CdElementData,
  ComponentType,
  DevToolsNode,
  DirectiveType,
  ElementPosition,
  Events,
  MessageBus,
} from '../../../../../../protocol';
import {TabUpdate} from '../../tab-update/index';
import {DEEP_LINK_INSTANCE_ID} from '../../../application-providers/deep_link';
import {ComponentDataSource, FlatNode} from './component-data-source';
import {ExpansionModel} from './expansion-model';
import {
  getFullNodeNameString,
  isChildOf,
  matchesDirectiveOrComponentId,
  parentCollapsed,
} from './directive-forest-utils';
import {IndexedNode} from './index-forest';
import {
  FilterComponent,
  FilterFn,
  FilterFnGenerator,
} from '../../../shared/filter/filter.component';
import {TreeNodeComponent, NodeTextMatch} from './tree-node/tree-node.component';
import {directiveForestFilterFnGenerator} from './directive-forest-filter-fn-generator';
import {Debouncer} from '../../../shared/utils/debouncer';

const NODE_ITEM_HEIGHT = 18; // px; Required for CDK Virtual Scroll
const RESIZE_OBSERVER_DEBOUNCE = 250; // ms

interface MismatchedNode {
  name: string;
  position: ElementPosition;
  errorCode?: string;
}

function collectMismatchedNodes(
  nodes: DevToolsNode[],
  parentPos: ElementPosition,
  result: MismatchedNode[],
): void {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const position = [...parentPos, i];
    if (node.hydration?.status === 'mismatched') {
      result.push({
        name: node.component ? node.component.name : (node.tagName ?? 'unknown'),
        position,
        errorCode: node.hydration.errorCode,
      });
    }
    if (node.children?.length) {
      collectMismatchedNodes(node.children, position, result);
    }
  }
}

@Component({
  selector: 'ng-directive-forest',
  templateUrl: './directive-forest.component.html',
  styleUrls: ['./directive-forest.component.scss'],
  imports: [
    FilterComponent,
    CdkVirtualScrollViewport,
    CdkFixedSizeVirtualScroll,
    CdkVirtualForOf,
    TreeNodeComponent,
    MatIcon,
    MatTooltip,
  ],
  host: {
    '(document:keydown.ArrowUp)': 'navigateUp($event)',
    '(document:keydown.ArrowDown)': 'navigateDown($event)',
    '(document:keydown.ArrowLeft)': 'collapseCurrent($event)',
    '(document:keydown.ArrowRight)': 'expandCurrent($event)',
  },
})
export class DirectiveForestComponent {
  private readonly tabUpdate = inject(TabUpdate);
  private readonly messageBus = inject<MessageBus<Events>>(MessageBus);
  private readonly elementRef = inject(ElementRef);
  private readonly deepLinkInstanceId = inject(DEEP_LINK_INSTANCE_ID);
  private readonly snackBar = inject(MatSnackBar);

  readonly forest: InputSignal<DevToolsNode<DirectiveType, ComponentType>[]> = input<
    DevToolsNode[]
  >([]);
  readonly showCommentNodes: InputSignal<boolean> = input<boolean>(false);
  readonly currentSelectedElement: InputSignal<IndexedNode> = input.required<IndexedNode>();
  readonly cdData: InputSignal<CdElementData[] | undefined> = input<CdElementData[]>();

  readonly selectNode: OutputEmitterRef<IndexedNode | null> = output<IndexedNode | null>();
  readonly selectDomElement: OutputEmitterRef<IndexedNode> = output<IndexedNode>();
  readonly setParents: OutputEmitterRef<FlatNode[] | null> = output<FlatNode[] | null>();
  readonly highlightComponent: OutputEmitterRef<ElementPosition> = output<ElementPosition>();
  readonly removeComponentHighlight: OutputEmitterRef<void> = output<void>();
  readonly toggleInspector: OutputEmitterRef<void> = output<void>();

  readonly viewport: Signal<CdkVirtualScrollViewport> =
    viewChild.required<CdkVirtualScrollViewport>(CdkVirtualScrollViewport);

  readonly selectedNode: WritableSignal<FlatNode | null> = signal<FlatNode | null>(null);
  readonly highlightIdInTreeFromElement: WritableSignal<number | null> = signal<number | null>(
    null,
  );
  readonly matchedNodes: WritableSignal<Map<number, NodeTextMatch[]>> = signal<
    Map<number, NodeTextMatch[]>
  >(new Map()); // Node index, NodeTextMatch
  readonly matchesCount: Signal<number> = computed(() => this.matchedNodes().size);
  readonly currentlyMatchedIndex: WritableSignal<number> = signal<number>(-1);
  readonly activeMismatchIndex: WritableSignal<number> = signal<number>(0);

  protected readonly mismatchedNodes: Signal<MismatchedNode[]> = computed(() => {
    const result: MismatchedNode[] = [];
    collectMismatchedNodes(this.forest(), [], result);
    return result;
  });
  protected readonly selectedNodeIdx: Signal<number> = computed(() => {
    const node = this.selectedNode();
    if (node) {
      return this.dataSource.data.indexOf(node);
    }
    return -1;
  });

  protected readonly mappedCdData: Signal<
    Map<DevToolsNode<DirectiveType, ComponentType>, CdElementData>
  > = computed<Map<DevToolsNode, CdElementData>>(() => {
    const mapped = new Map<DevToolsNode, CdElementData>();
    const cdData = this.cdData();
    if (!cdData || !cdData.length) {
      return mapped;
    }

    const forest = this.forest();

    for (const data of cdData ?? []) {
      // Wrap the forest in a fake root node-like object.
      let node: DevToolsNode | null = {children: forest} as DevToolsNode;

      // Attempt to find the target node using the
      // non-indexed `DevToolsNode[]` structure.
      for (const pos of data.element) {
        if (node.children[pos]) {
          node = node.children[pos];
        } else {
          node = null;
          break;
        }
      }

      if (node) {
        mapped.set(node, data);
      }
    }

    return mapped;
  });

  readonly expansionModel: ExpansionModel<FlatNode> = new ExpansionModel<FlatNode>();
  readonly dataSource: ComponentDataSource = new ComponentDataSource(this.expansionModel);
  readonly itemHeight: 18 = NODE_ITEM_HEIGHT;
  readonly filterGenerator: FilterFnGenerator = directiveForestFilterFnGenerator;

  private parents!: FlatNode[];
  private initialized = false;
  private forestRoot: FlatNode | null = null;

  constructor() {
    this.subscribeToInspectorEvents();
    afterRenderEffect({
      read: () => {
        // Listen for tab updates to reset the scroll position to the top
        // This ensures the viewport is properly updated when switching tabs
        this.tabUpdate.tabUpdate();

        const viewport = this.viewport();
        viewport.scrollToIndex(0);
        viewport.checkViewportSize();
      },
    });

    effect(() => {
      const result = this.updateForest(this.forest());

      const changed =
        result.movedItems.length || result.newItems.length || result.removedItems.length;

      if (changed) {
        this.reselectNodeOnUpdate();
      }
    });

    // Deep link: react to requests from the Chrome Performance panel.
    effect(() => {
      const instanceId = this.deepLinkInstanceId();
      this.forest(); // Ensure we update when the forest changes, so we can find the node that matches the instanceId.
      if (instanceId === null || this.dataSource.data.length === 0) return;

      untracked(() => {
        this.selectNodeByInstanceId(instanceId);
        this.expandParents();
        this.deepLinkInstanceId.set(null);
      });
    });

    this.handleViewportResize();
  }

  handleSelectDomElement(node: FlatNode): void {
    this.selectDomElement.emit(node.original);
  }

  jumpToHydrationMismatch(step: -1 | 0 | 1 = 0): void {
    const mismatches = this.mismatchedNodes();
    if (!mismatches.length) {
      return;
    }
    const nextIdx =
      step === 0
        ? Math.min(this.activeMismatchIndex(), mismatches.length - 1)
        : (this.activeMismatchIndex() + step + mismatches.length) % mismatches.length;
    this.activeMismatchIndex.set(nextIdx);
    const target = this.dataSource.getFlatNodeByPosition(mismatches[nextIdx].position);
    if (!target) {
      return;
    }
    this.populateParents(target.position);
    this.expandParents();
    this.selectAndEnsureVisible(target);
  }

  highlightNode(node: FlatNode): void {
    this.highlightIdInTreeFromElement.set(null);
    this.highlightComponent.emit(node.position);
  }

  removeHighlight(): void {
    this.removeComponentHighlight.emit();
  }

  selectAndEnsureVisible(node: FlatNode): void {
    this.select(node);

    const scrollParent = this.viewport().elementRef.nativeElement;
    // The top most point we see an element
    const top = scrollParent.scrollTop;
    // That's the bottom most point we currently see an element.
    const parentHeight = scrollParent.offsetHeight;
    const bottom = top + parentHeight;
    const idx = this.dataSource.expandedDataValues.findIndex((el) => el.id === node.id);
    // The node might be hidden.
    if (idx < 0) {
      return;
    }
    const itemTop = idx * this.itemHeight;
    if (itemTop < top) {
      scrollParent.scrollTo({top: itemTop});
    } else if (bottom < itemTop + this.itemHeight) {
      scrollParent.scrollTo({top: itemTop - parentHeight + this.itemHeight});
    }
  }

  select(node: FlatNode): void {
    if (node.static) {
      return;
    }

    this.populateParents(node.position);
    this.selectNode.emit(node.original);
    this.selectedNode.set(node);
  }

  clearSelectedNode(): void {
    this.selectNode.emit(null);
    this.selectedNode.set(null);
    this.parents = [];
    this.setParents.emit(null);
  }

  navigateUp(event: Event): void {
    if (this.isEditingDirectiveState(event)) {
      return;
    }
    event.preventDefault();

    const data = this.dataSource.expandedDataValues;
    const selectedNode = this.selectedNode();
    let prevIdx = data.findIndex((e) => selectedNode && e.id === selectedNode.id) - 1;
    if (prevIdx < 0) {
      return;
    }
    let prevNode = data[prevIdx];
    const currentNode = data[prevIdx + 1];
    if (prevNode.position.length <= currentNode.position.length) {
      return this.selectAndEnsureVisible(data[prevIdx]);
    }
    while (prevIdx >= 0 && parentCollapsed(prevIdx, data, this.expansionModel)) {
      prevIdx--;
      prevNode = data[prevIdx];
    }
    this.selectAndEnsureVisible(data[prevIdx]);
  }

  navigateDown(event: Event): void {
    if (this.isEditingDirectiveState(event)) {
      return;
    }
    event.preventDefault();

    const data = this.dataSource.expandedDataValues;
    const selectedNode = this.selectedNode();
    let idx = data.findIndex((e) => selectedNode && e.id === selectedNode.id);
    const currentNode = data[idx];
    if (!this.expansionModel.isExpanded(currentNode) && currentNode.expandable) {
      for (let i = idx + 1; i < data.length; i++) {
        const node = data[i];
        if (!isChildOf(node.position, currentNode.position)) {
          idx = i;
          break;
        }
      }
    } else {
      idx++;
    }
    if (idx >= data.length) {
      return;
    }
    this.selectAndEnsureVisible(data[idx]);
  }

  collapseCurrent(event: Event): void {
    if (this.isEditingDirectiveState(event)) {
      return;
    }
    const selectedNode = this.selectedNode();
    if (!selectedNode) {
      return;
    }
    this.expansionModel.collapse(selectedNode);
    event.preventDefault();
  }

  expandCurrent(event: Event): void {
    if (this.isEditingDirectiveState(event)) {
      return;
    }
    const selectedNode = this.selectedNode();
    if (!selectedNode) {
      return;
    }
    this.expansionModel.expand(selectedNode);
    event.preventDefault();
  }

  isEditingDirectiveState(event: Event): boolean {
    return (event.target as Element).tagName === 'INPUT' || !this.selectedNode();
  }

  handleFilter(filterFn: FilterFn): void {
    this.currentlyMatchedIndex.set(-1);
    const matched = new Map<number, NodeTextMatch[]>();

    for (let i = 0; i < this.dataSource.data.length; i++) {
      const node = this.dataSource.data[i];
      const fullName = getFullNodeNameString(node);
      const matches = filterFn(fullName);

      if (matches.length) {
        matched.set(i, matches);
      }
    }

    this.matchedNodes.set(matched);

    // Select the first match, if there are any.
    if (this.matchesCount()) {
      this.navigateMatchedNode('next');
    }
  }

  navigateMatchedNode(dir: 'next' | 'prev'): void {
    const dirIdx = dir === 'next' ? 1 : -1;
    const indexesOfMatchedNodes = Array.from(this.matchedNodes());
    const newMatchedIndex =
      (this.currentlyMatchedIndex() + dirIdx + indexesOfMatchedNodes.length) %
      indexesOfMatchedNodes.length;

    const [nodeIdxToSelect] = indexesOfMatchedNodes[newMatchedIndex];
    const nodeToSelect = this.dataSource.data[nodeIdxToSelect];
    if (nodeIdxToSelect !== undefined) {
      this.expansionModel.expand(nodeToSelect);
      this.selectAndEnsureVisible(nodeToSelect);

      // Set the `currentlyMatchedIndex` after `selectAndEnsureVisible` since it resets it.
      this.currentlyMatchedIndex.set(newMatchedIndex);
    }
    const nodeIsVisible = this.dataSource.expandedDataValues.find((node) => node === nodeToSelect);
    if (!nodeIsVisible) {
      this.expandParents();
    }
  }

  private reselectNodeOnUpdate(): void {
    const nodeThatStillExists = this.dataSource.getFlatNodeFromIndexedNode(
      this.currentSelectedElement(),
    );
    if (nodeThatStillExists) {
      this.select(nodeThatStillExists);
    } else if (this.forestRoot) {
      this.select(this.forestRoot);
    } else {
      this.clearSelectedNode();
    }
  }

  private updateForest(forest: DevToolsNode[]): {
    newItems: FlatNode[];
    movedItems: FlatNode[];
    removedItems: FlatNode[];
  } {
    const result = this.dataSource.update(forest, this.showCommentNodes());
    this.forestRoot = this.dataSource.data[0];

    if (!this.initialized && forest && forest.length) {
      this.initialized = true;
      result.newItems.forEach((item) => (item.newItem = false));
    }

    const nodesToExpand: FlatNode[] = [];
    for (const node of result.newItems) {
      if (!node.collapsedByDefault) {
        nodesToExpand.push(node);
      }
    }

    // Each expansion notification rebuilds the visible list for the whole forest.
    this.expansionModel.expandMany(nodesToExpand);
    return result;
  }

  private populateParents(position: ElementPosition): void {
    this.parents = [];
    for (let i = 1; i <= position.length; i++) {
      const current = position.slice(0, i);
      const selectedNode = this.dataSource.data.find(
        (item) => item.position.toString() === current.toString(),
      );

      // We might not be able to find the parent if the user has hidden the comment nodes.
      if (selectedNode) {
        this.parents.push(selectedNode);
      }
    }
    this.setParents.emit(this.parents);
  }

  private subscribeToInspectorEvents(): void {
    this.messageBus.on('selectComponent', (id: number) => {
      this.selectNodeByComponentId(id);
      this.toggleInspector.emit();
      this.expandParents();
    });

    this.messageBus.on('highlightComponent', (id: number) => {
      this.highlightIdInTreeFromElement.set(id);
    });

    this.messageBus.on('removeComponentHighlight', () => {
      this.highlightIdInTreeFromElement.set(null);
    });
  }

  private selectNodeByComponentId(id: number): void {
    const foundNode = this.dataSource.data.find((node) => matchesDirectiveOrComponentId(node, id));
    if (foundNode) {
      this.selectAndEnsureVisible(foundNode);
    }
  }

  private selectNodeByInstanceId(instanceId: number): void {
    const foundNode = this.dataSource.data.find(
      (node) => node.original.component?.instanceId === instanceId,
    );
    if (foundNode) {
      this.selectAndEnsureVisible(foundNode);
    } else {
      this.snackBar.open(
        'The referenced component instance has been destroyed and is no longer available.',
        'Dismiss',
        {duration: 5000},
      );
    }
  }

  private expandParents(): void {
    this.expansionModel.expandMany(this.parents);
  }

  private handleViewportResize() {
    // In some cases there a height changes, we need to recalculate the viewport size.
    let lastHeight = this.elementRef.nativeElement.clientHeight;
    const debouncer = new Debouncer();

    const resizeObserver = new ResizeObserver(
      debouncer.debounce(([entry]) => {
        const currHeight = entry.contentRect.height;

        // Perform check and scroll only if the height changes.
        if (currHeight !== lastHeight) {
          this.viewport().checkViewportSize();

          // Scroll a few elements above the selected one for better UX.
          const scrollItemIdx = Math.max(0, this.selectedNodeIdx() - 2);
          this.viewport().scrollToIndex(scrollItemIdx);

          lastHeight = currHeight;
        }
      }, RESIZE_OBSERVER_DEBOUNCE),
    );
    resizeObserver.observe(this.elementRef.nativeElement);

    inject(DestroyRef).onDestroy(() => {
      debouncer.cancel();
      resizeObserver.disconnect();
    });
  }
}
