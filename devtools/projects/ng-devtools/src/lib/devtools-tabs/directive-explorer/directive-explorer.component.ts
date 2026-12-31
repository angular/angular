/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  Component,
  inject,
  input,
  output,
  signal,
  viewChild,
  computed,
  DestroyRef,
  untracked,
  linkedSignal,
  WritableSignal,
  Signal,
  OutputEmitterRef,
  InputSignal,
} from '@angular/core';
import {
  CdElementData,
  ComponentExplorerView,
  ComponentExplorerViewQuery,
  ComponentType,
  DevToolsNode,
  DirectivePosition,
  DirectiveType,
  ElementPosition,
  Events,
  MessageBus,
  PropertyQuery,
  PropertyQueryTypes,
} from '../../../../../protocol';

import {ApplicationOperations} from '../../application-operations/index';
import {FrameManager} from '../../application-services/frame_manager';

import {BreadcrumbsComponent} from './breadcrumbs/breadcrumbs.component';
import {FlatNode} from './directive-forest/component-data-source';
import {DirectiveForestComponent} from './directive-forest/directive-forest.component';
import {IndexedNode} from './directive-forest/index-forest';
import {constructPathOfKeysToPropertyValue} from './property-resolver/directive-property-resolver';
import {ElementPropertyResolver} from './property-resolver/element-property-resolver';
import {FlatNode as PropertyFlatNode} from '../../shared/object-tree-explorer/object-tree-types';
import {PropertyPaneComponent} from './property-pane/property-pane.component';
import {FormsModule} from '@angular/forms';
import {Platform} from '@angular/cdk/platform';
import {MatSnackBarModule, MatSnackBar} from '@angular/material/snack-bar';
import {SignalGraphPaneComponent} from './signal-graph-pane/signal-graph-pane.component';
import {
  ResponsiveSplitConfig,
  ResponsiveSplitDirective,
} from '../../shared/split/responsive-split.directive';
import {SplitAreaDirective} from '../../shared/split/splitArea.directive';
import {SplitComponent} from '../../shared/split/split.component';
import {Direction} from '../../shared/split/interface';
import {SignalGraphManager} from './signal-graph-manager/signal-graph-manager';
import {DevtoolsSignalGraphNode} from '../../shared/signal-graph';
import {Settings} from '../../application-services/settings';
import {SignalTransitiveDepsPaneComponent} from './signal-transitive-deps-pane/signal-transitive-deps-pane.component';
import {SignalTransitiveDepsEvent} from './signal-transitive-deps-pane/types';

const FOREST_VER_SPLIT_SIZE = 30;
const SIGNAL_GRAPH_VER_SPLIT_SIZE = 70;

const HOR_SPLIT_SIZE = 50;

const sameDirectives = (a: IndexedNode, b: IndexedNode) => {
  if ((a.component && !b.component) || (!a.component && b.component)) {
    return false;
  }
  if (a.component && b.component && a.component.id !== b.component.id) {
    return false;
  }
  if (!a.directives && !b.directives) {
    return true;
  }
  if (!a.directives || !b.directives) {
    return false;
  }
  const aDirectives = new Set(a.directives.map((d) => d.id) ?? []);
  for (const dir of b.directives) {
    if (!aDirectives.has(dir.id)) {
      return false;
    }
  }
  return true;
};

function hasHydrationMismatchInForest(nodes: DevToolsNode[]): boolean {
  return nodes.some(
    (node) =>
      node.hydration?.status === 'mismatched' ||
      (node.children?.length ? hasHydrationMismatchInForest(node.children) : false),
  );
}

@Component({
  selector: 'ng-directive-explorer',
  templateUrl: './directive-explorer.component.html',
  styleUrls: ['./directive-explorer.component.scss'],
  providers: [
    {
      provide: ElementPropertyResolver,
      useClass: ElementPropertyResolver,
    },
    SignalGraphManager,
  ],
  imports: [
    SplitComponent,
    SplitAreaDirective,
    DirectiveForestComponent,
    BreadcrumbsComponent,
    PropertyPaneComponent,
    FormsModule,
    MatSnackBarModule,
    SignalGraphPaneComponent,
    SignalTransitiveDepsPaneComponent,
    ResponsiveSplitDirective,
  ],
})
export class DirectiveExplorerComponent {
  readonly showCommentNodes: InputSignal<boolean> = input(false);
  readonly toggleInspector: OutputEmitterRef<void> = output<void>();

  readonly directiveForest: Signal<DirectiveForestComponent> =
    viewChild.required(DirectiveForestComponent);

  readonly currentSelectedElement: WritableSignal<IndexedNode | null> = signal<IndexedNode | null>(
    null,
  );
  readonly forest: WritableSignal<DevToolsNode<DirectiveType, ComponentType>[]> = signal<
    DevToolsNode[]
  >([]);
  readonly parents: WritableSignal<FlatNode[] | null> = signal<FlatNode[] | null>(null);

  protected readonly hasHydrationMismatch: Signal<boolean> = computed(() =>
    hasHydrationMismatchInForest(this.forest()),
  );

  readonly signalGraphPaneOpen: WritableSignal<boolean> = signal(false);
  readonly signalTransitiveDepsPaneOpen: WritableSignal<boolean> = signal(false);

  readonly signalPaneOpen: Signal<boolean> = computed(
    () => this.signalGraphPaneOpen() || this.signalTransitiveDepsPaneOpen(),
  );

  // The expanded state is shared between the stacked signal panes,
  // so we reset it only when all of them are closed.
  readonly signalPaneContExpanded: WritableSignal<boolean> = linkedSignal<boolean, boolean>({
    source: this.signalPaneOpen,
    computation: () => false,
  });

  private clickedElement: IndexedNode | null = null;
  private refreshRetryTimeout: null | ReturnType<typeof setTimeout> = null;

  private readonly appOperations = inject(ApplicationOperations);
  private readonly messageBus = inject<MessageBus<Events>>(MessageBus);
  private readonly propResolver = inject(ElementPropertyResolver);
  private readonly frameManager = inject(FrameManager);

  private readonly settings = inject(Settings);
  private readonly platform = inject(Platform);
  private readonly snackBar = inject(MatSnackBar);
  protected readonly signalGraph: SignalGraphManager = inject(SignalGraphManager);

  protected readonly externallySelectedSignalNodeId: WritableSignal<{
    id: string;
  } | null> = signal<{id: string} | null>(null);
  protected readonly signalTransitiveDepsData: WritableSignal<SignalTransitiveDepsEvent | null> =
    signal<SignalTransitiveDepsEvent | null>(null);

  // Responsible for splitting behavior of the explorer and the props pane.
  protected readonly tabSplitConfig: ResponsiveSplitConfig = {
    defaultDirection: 'horizontal',
    widthBreakpoint: '<500px',
    breakpointDirection: 'vertical',
  };

  // Responsible for splitting behavior of the forest and the signal graph pane.
  protected readonly forestSplitConfig: ResponsiveSplitConfig = {
    defaultDirection: 'vertical',
    aspectRatioBreakpoint: '>=1.5',
    breakpointDirection: 'horizontal',
  };

  protected readonly forestSplitSize: WritableSignal<number> =
    signal<number>(FOREST_VER_SPLIT_SIZE);
  protected readonly signalGraphSplitSize: WritableSignal<number> = signal<number>(
    SIGNAL_GRAPH_VER_SPLIT_SIZE,
  );

  protected readonly cdData: WritableSignal<CdElementData[] | null> = linkedSignal<
    boolean,
    CdElementData[] | null
  >({
    source: this.settings.showCdInExplorer,
    computation: (showCdInExplorer, prev) => {
      // We reset the `cdData` if the feature
      // is disabled from the settings.
      if (!showCdInExplorer) {
        return null;
      }
      return prev?.value ?? null;
    },
  });

  private readonly currentElementPos = computed(() => this.currentSelectedElement()?.position);

  constructor() {
    this.subscribeToBackendEvents();
    this.refresh();
    this.signalGraph.listen(this.currentElementPos);

    inject(DestroyRef).onDestroy(() => {
      this.signalGraph.destroy();
    });
  }

  private isNonTopLevelFirefoxFrame() {
    return this.platform.FIREFOX && !this.frameManager.topLevelFrameIsActive();
  }

  handleNodeSelection(node: IndexedNode | null): void {
    if (node) {
      // We want to guarantee that we're not reusing any of the previous properties.
      // That's possible if the user has selected an NgForOf and after that
      // they select another NgForOf instance. In this case, we don't want to diff the props
      // we want to render from scratch.
      if (this.clickedElement && !sameDirectives(this.clickedElement, node)) {
        this.propResolver.clearProperties();
      }
      this.clickedElement = node;
      this.messageBus.emit('setSelectedComponent', [node.position]);
      this.refresh();
    } else {
      this.clickedElement = null;
      this.currentSelectedElement.set(null);
    }
  }

  subscribeToBackendEvents(): void {
    this.messageBus.on('latestComponentExplorerView', (view: ComponentExplorerView) => {
      this.forest.set(view.forest);

      this.currentSelectedElement.set(this.clickedElement);
      if (view.properties && this.clickedElement) {
        this.propResolver.setProperties(this.clickedElement, view.properties);
      }
    });

    this.messageBus.on('componentTreeDirty', () => this.refresh());

    this.messageBus.on('latestCdData', (cdData) => this.cdData.set(cdData));
  }

  refresh(): void {
    const success = this.messageBus.emit('getLatestComponentExplorerView', [
      this.constructViewQuery(),
    ]);
    this.messageBus.emit('getRoutes');
    // If the event was not throttled, we no longer need to retry.
    if (success) {
      this.refreshRetryTimeout && clearTimeout(this.refreshRetryTimeout);
      this.refreshRetryTimeout = null;
      return;
    }
    // If the event was throttled and we haven't scheduled a retry yet.
    if (!this.refreshRetryTimeout) {
      this.refreshRetryTimeout = setTimeout(() => this.refresh(), 500);
    }
  }

  viewSource(directiveName: string): void {
    // find the index of the directive with directiveName in this.currentSelectedElement.directives
    const selectedEl = this.currentSelectedElement();
    if (!selectedEl) return;

    const directiveIndex =
      selectedEl.directives?.findIndex((directive) => directive.name === directiveName) ?? -1;

    const selectedFrame = this.frameManager.selectedFrame();
    if (!this.frameManager.activeFrameHasUniqueUrl()) {
      const error = `The currently inspected frame does not have a unique url on this page. Cannot view source.`;
      this.snackBar.open(error, 'Dismiss', {duration: 5000, horizontalPosition: 'left'});
      this.messageBus.emit('log', [{level: 'warn', message: error}]);
      return;
    }

    if (this.isNonTopLevelFirefoxFrame()) {
      const error = `Viewing source is not supported in Firefox when the inspected frame is not the top-level frame.`;
      this.snackBar.open(error, 'Dismiss', {duration: 5000, horizontalPosition: 'left'});
      this.messageBus.emit('log', [{level: 'warn', message: error}]);
    } else {
      this.appOperations.viewSource(
        selectedEl.position,
        selectedFrame!,
        directiveIndex !== -1 ? directiveIndex : undefined,
      );
    }
  }

  handleSelectDomElement(node: IndexedNode): void {
    const selectedFrame = this.getInspectableFrame();
    if (selectedFrame !== undefined) {
      this.appOperations.selectDomElement(node.position, selectedFrame);
    }
  }

  handleInspectHydrationNode(): void {
    const selectedEl = this.currentSelectedElement();
    if (!selectedEl) {
      return;
    }
    const selectedFrame = this.getInspectableFrame();
    if (selectedFrame !== undefined) {
      this.appOperations.selectHydrationMismatchNode(selectedEl.position, selectedFrame);
    }
  }

  private getInspectableFrame() {
    const selectedFrame = this.frameManager.selectedFrame();
    if (!this.frameManager.activeFrameHasUniqueUrl()) {
      const error = `The currently inspected frame does not have a unique url on this page. Cannot select DOM element.`;
      this.snackBar.open(error, 'Dismiss', {duration: 5000, horizontalPosition: 'left'});
      this.messageBus.emit('log', [{level: 'warn', message: error}]);
      return undefined;
    }
    if (this.isNonTopLevelFirefoxFrame()) {
      const error = `Inspecting a component's DOM element is not supported in Firefox when the inspected frame is not the top-level frame.`;
      this.snackBar.open(error, 'Dismiss', {duration: 5000, horizontalPosition: 'left'});
      this.messageBus.emit('log', [{level: 'warn', message: error}]);
      return undefined;
    }
    return selectedFrame!;
  }

  handleLogHydrationNode(): void {
    const selectedEl = this.currentSelectedElement();
    if (!selectedEl) {
      return;
    }
    this.messageBus.emit('logHydrationMismatchNode', [selectedEl.position]);
  }

  handleHighlightHydrationNode(): void {
    const selectedEl = this.currentSelectedElement();
    if (!selectedEl) {
      return;
    }
    this.messageBus.emit('highlightHydrationMismatchNode', [selectedEl.position]);
  }

  highlight(node: FlatNode): void {
    if (!node.hasNativeElement) {
      return;
    }
    this.messageBus.emit('createHighlightOverlay', [node.position]);
  }

  unhighlight(): void {
    this.messageBus.emit('removeHighlightOverlay');
  }

  private constructViewQuery(): ComponentExplorerViewQuery | undefined {
    if (!this.clickedElement) {
      return;
    }
    return {
      selectedElement: this.clickedElement.position,
      propertyQuery: this.getPropertyQuery(),
    };
  }

  private getPropertyQuery(): PropertyQuery {
    // Here we handle the case when a given element has already been selected.
    // We check if we're dealing with the same instance (i.e., if we have the same
    // set of directives and component on it), if we do, we want to get the same
    // set of properties which are already expanded.
    if (
      !this.clickedElement ||
      !this.currentSelectedElement() ||
      !sameDirectives(this.clickedElement, this.currentSelectedElement()!)
    ) {
      return {
        type: PropertyQueryTypes.All,
      };
    }
    return {
      type: PropertyQueryTypes.Specified,
      properties: this.propResolver.getExpandedProperties() || {},
    };
  }

  highlightComponent(position: ElementPosition): void {
    this.messageBus.emit('createHighlightOverlay', [position]);
  }

  removeComponentHighlight(): void {
    this.messageBus.emit('removeHighlightOverlay');
  }

  handleSelect(node: FlatNode): void {
    this.directiveForest()?.selectAndEnsureVisible(node);
  }

  handleSetParents(parents: FlatNode[] | null): void {
    this.parents.set(parents);
  }

  inspect({
    node,
    directivePosition,
  }: {
    node: PropertyFlatNode;
    directivePosition: DirectivePosition;
  }): void {
    const objectPath = constructPathOfKeysToPropertyValue(node.prop);

    const selectedFrame = this.frameManager.selectedFrame();

    if (!this.frameManager.activeFrameHasUniqueUrl()) {
      const error = `The currently inspected frame does not have a unique URL on this page. Cannot inspect object.`;
      this.snackBar.open(error, 'Dismiss', {duration: 5000, horizontalPosition: 'left'});
      this.messageBus.emit('log', [{level: 'warn', message: error}]);
      return;
    }

    if (this.isNonTopLevelFirefoxFrame()) {
      const error = `Inspecting object is not supported in Firefox when the inspected frame is not the top-level frame.`;
      this.snackBar.open(error, 'Dismiss', {duration: 5000, horizontalPosition: 'left'});
      this.messageBus.emit('log', [{level: 'warn', message: error}]);
    } else {
      this.appOperations.inspect(directivePosition, objectPath, selectedFrame!);
    }
  }

  showSignalGraph(node: DevtoolsSignalGraphNode | null): void {
    if (node) {
      // We want to trigger an update each time we intercept an update.
      this.externallySelectedSignalNodeId.set({id: node.id});
    }
    this.signalGraphPaneOpen.set(true);

    // Signal graph pane has priority, so we close all
    // other stacked panes in the signal pane, if any.
    this.signalTransitiveDepsPaneOpen.set(false);
  }

  showSignalTransitiveDeps(e: SignalTransitiveDepsEvent): void {
    this.signalTransitiveDepsData.set(e);
    this.signalTransitiveDepsPaneOpen.set(true);
  }

  onResponsiveSplitDirChange(direction: Direction): void {
    if (direction === 'vertical') {
      this.forestSplitSize.set(FOREST_VER_SPLIT_SIZE);
      this.signalGraphSplitSize.set(SIGNAL_GRAPH_VER_SPLIT_SIZE);
    } else {
      this.forestSplitSize.set(HOR_SPLIT_SIZE);
      this.signalGraphSplitSize.set(HOR_SPLIT_SIZE);
    }
  }
}
