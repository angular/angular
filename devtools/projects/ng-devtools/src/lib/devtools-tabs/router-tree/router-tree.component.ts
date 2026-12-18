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
  Signal,
  signal,
  untracked,
  viewChild,
  WritableSignal,
} from '@angular/core';
import {KeyValuePipe} from '@angular/common';
import {MatIconModule} from '@angular/material/icon';
import {MatSnackBar, MatSnackBarModule} from '@angular/material/snack-bar';

import {ApplicationOperations} from '../../application-operations/index';
import {RouteDetailsRowComponent} from './router-details-row/route-details-row.component';
import {FrameManager} from '../../application-services/frame_manager';
import {Events, MessageBus, Route, RunGuardsAndResolvers} from '../../../../../protocol';
import {ButtonComponent} from '../../shared/button/button.component';
import {SplitComponent} from '../../shared/split/split.component';
import {SplitAreaDirective} from '../../shared/split/splitArea.directive';
import {FilterComponent, FilterFn} from '../../shared/filter/filter.component';
import {AngieComponent} from '../../shared/angie/angie.component';
import {Settings} from '../../application-services/settings';
import {RouterTreeView} from './router-tree-view-modes';
import {RouterTableVizComponent} from './router-table-viz/router-table-viz.component';
import {RouterTreeVizComponent} from './router-tree-viz/router-tree-viz.component';
import {findRoute, getRouteLabel} from './router-tree-fns';

const RUN_GUARDS_AND_RESOLVERS_OPTIONS: RunGuardsAndResolvers[] = [
  'pathParamsChange',
  'pathParamsOrQueryParamsChange',
  'always',
  'paramsChange',
  'paramsOrQueryParamsChange',
];

const ROUTER_TREE_VIEWS: {[key in RouterTreeView]: string} = {
  [RouterTreeView.Table]: 'Table',
  [RouterTreeView.Tree]: 'Tree',
};

@Component({
  selector: 'ng-router-tree',
  templateUrl: './router-tree.component.html',
  styleUrls: ['./router-tree.component.scss'],
  imports: [
    SplitComponent,
    SplitAreaDirective,
    MatIconModule,
    MatSnackBarModule,
    RouteDetailsRowComponent,
    ButtonComponent,
    FilterComponent,
    AngieComponent,
    RouterTreeVizComponent,
    RouterTableVizComponent,
    KeyValuePipe,
  ],
})
export class RouterTreeComponent {
  protected readonly filter: Signal<FilterComponent> =
    viewChild.required<FilterComponent>('filterCmp');

  private readonly messageBus = inject(MessageBus) as MessageBus<Events>;
  private readonly appOperations = inject(ApplicationOperations);
  private readonly frameManager = inject(FrameManager);
  private readonly snackBar = inject(MatSnackBar);
  private readonly settings = inject(Settings);

  protected selectedRouteId: WritableSignal<string | null> = this.createResettableSignal<
    string | null
  >(null);
  protected selectedRoute: Signal<Route | null> = computed<Route | null>(() => {
    const routeId = this.selectedRouteId();
    const root = this.routes()[0];
    if (!routeId || !root) {
      return null;
    }
    return findRoute(root, (r: Route) => r.id === routeId);
  });

  protected hasStaticOptionRunGuardsAndResolvers: Signal<boolean> = computed(() =>
    RUN_GUARDS_AND_RESOLVERS_OPTIONS.includes(
      this.selectedRoute()?.runGuardsAndResolvers as RunGuardsAndResolvers,
    ),
  );

  protected readonly currentSearchMatchIdx: WritableSignal<number> =
    this.createResettableSignal<number>(-1);
  protected readonly currentSearchMatch: WritableSignal<Route | null> =
    this.createResettableSignal<Route | null>(null);
  protected readonly searchMatches: WritableSignal<Route[]> = this.createResettableSignal<Route[]>(
    [],
  );
  protected readonly showFullPath: WritableSignal<boolean> = signal(false);

  protected readonly routes: InputSignal<Route[]> = input.required<Route[]>();
  protected readonly routerDebugApiSupport: InputSignal<boolean> = input<boolean>(false);

  protected readonly RouterTreeView: typeof RouterTreeView = RouterTreeView;
  protected readonly ROUTER_TREE_VIEWS: {
    tree: string;
    table: string;
  } = ROUTER_TREE_VIEWS;
  private lastFilterFn: FilterFn | null = null;

  constructor() {
    // TODO(hawkgs): Consider whether storing the FilterFn
    // as a signal and splitting `searchRoutes` into computed-s
    // and linkedSignal-s might be better, instead of using an effect.
    // It will definitely scatter the filtering logic.
    effect(() => {
      // Use `routes` as a dependency to trigger
      // a new search with the updated data in order
      // to avoid stale search results.
      this.routes();
      untracked(() => {
        if (this.lastFilterFn && this.filter().hasFilterText()) {
          this.searchRoutes(this.lastFilterFn);
        }
      });
    });
  }

  togglePathSettings(): void {
    this.filter().clearFilter();
    this.showFullPath.update((v) => !v);
  }

  viewSourceFromRouter(className: string, type: string): void {
    const data = this.selectedRoute();
    // Check if the selected route is a lazy loaded route or a redirecting route.
    // These routes have no component associated with them.
    if (data?.isLazy || data?.redirectTo) {
      const message = 'Cannot view source for lazy loaded routes or redirecting routes.';
      this.snackBar.open(message, 'Dismiss', {duration: 5000, horizontalPosition: 'left'});
      return;
    }

    if (className === '[Function]') {
      const message = 'Cannot view the source of functions defined inline (arrow or anonymous).';
      this.snackBar.open(message, 'Dismiss', {duration: 5000, horizontalPosition: 'left'});
      return;
    }

    this.appOperations.viewSourceFromRouter(className, type, this.frameManager.selectedFrame()!);
  }

  viewComponentSource(component: string): void {
    const data = this.selectedRoute();
    // Check if the selected route is a lazy loaded route or a redirecting route.
    // These routes have no component associated with them.
    if (data?.isLazy || data?.redirectTo) {
      const message = 'Cannot view source for lazy loaded routes or redirecting routes.';
      this.snackBar.open(message, 'Dismiss', {duration: 5000, horizontalPosition: 'left'});
      return;
    }

    this.appOperations.viewSourceFromRouter(
      component,
      'component',
      this.frameManager.selectedFrame()!,
    );
  }

  viewFunctionSource(
    functionName: string,
    type: 'title' | 'redirectTo' | 'matcher' | 'runGuardsAndResolvers',
  ): void {
    if (functionName === '[Function]') {
      const message =
        'Cannot view the source of redirect functions defined inline (arrow or anonymous).';
      this.snackBar.open(message, 'Dismiss', {duration: 5000, horizontalPosition: 'left'});
      return;
    }

    this.appOperations.viewSourceFromRouter(functionName, type, this.frameManager.selectedFrame()!);
  }

  navigateRoute(route: Route): void {
    this.messageBus.emit('navigateRoute', [route.path]);
  }

  navigateMatchedRoute(dir: 'prev' | 'next'): void {
    const dirIdx = dir === 'next' ? 1 : -1;
    const matches = Array.from(this.searchMatches());

    const newMatchedIdx = (this.currentSearchMatchIdx() + dirIdx + matches.length) % matches.length;
    const newMatchedRoute = matches[newMatchedIdx];

    this.currentSearchMatchIdx.set(newMatchedIdx);
    this.currentSearchMatch.set(newMatchedRoute);
  }

  onSearch(filterFn: FilterFn): void {
    this.searchRoutes(filterFn);
    this.lastFilterFn = filterFn;
  }

  onViewChange(e: Event): void {
    const value = (e.target as HTMLSelectElement).value as RouterTreeView;
    this.settings.routerTreeView.set(value);
    this.filter().clearFilter();
  }

  /** Creates a signal that resets itself on router tree view change. */
  private createResettableSignal<T>(initialValue: T) {
    return linkedSignal<RouterTreeView, T>({
      source: this.settings.routerTreeView,
      computation: () => initialValue,
    });
  }

  private getRoutePath(route: Route, parent: Route | null): string {
    if (!parent) {
      return route.path;
    }
    const showFullPath =
      this.showFullPath() || this.settings.routerTreeView() === RouterTreeView.Table;
    return getRouteLabel(route, parent, showFullPath);
  }

  private searchRoutes(filterFn: FilterFn): void {
    this.currentSearchMatchIdx.set(-1);
    this.searchMatches.set([]);

    const matches: Route[] = [];

    const root = this.routes()[0];
    if (!root) {
      return;
    }

    const queue: {route: Route; parent: Route | null}[] = [{route: root, parent: null}];

    while (queue.length) {
      const {route, parent} = queue.pop()!;

      const path = this.getRoutePath(route, parent).toLowerCase();
      if (filterFn(path).length) {
        matches.push(route);
      }

      if (route?.children) {
        for (let i = route.children.length - 1; i >= 0; i--) {
          queue.push({route: route.children[i], parent: route});
        }
      }
    }

    this.searchMatches.update((curr) => curr.concat(matches));

    // Select the first match, if there are any.
    if (this.searchMatches().length) {
      this.navigateMatchedRoute('next');
    } else {
      this.currentSearchMatch.set(null);
      this.currentSearchMatchIdx.set(-1);
    }
  }
}
