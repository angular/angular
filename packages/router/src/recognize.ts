/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  EnvironmentInjector,
  Type,
  ɵRuntimeError as RuntimeError,
  type ɵWritable as Writable,
} from '@angular/core';

import {AbsoluteRedirect, ApplyRedirects, canLoadFails} from './apply_redirects';
import {createUrlTreeFromSnapshot} from './create_url_tree';
import {RuntimeErrorCode} from './errors';
import {Data, LoadedRouterConfig, ResolveData, Route, Routes} from './models';
import {runCanLoadGuards} from './operators/check_guards';
import {ComponentLoadStrategy} from './router_config';
import {RouterConfigLoader} from './router_config_loader';
import {
  ActivatedRouteSnapshot,
  getInherited,
  ParamsInheritanceStrategy,
  RouterStateSnapshot,
} from './router_state';
import {Params, PRIMARY_OUTLET} from './shared';
import {UrlSegment, UrlSegmentGroup, UrlSerializer, UrlTree} from './url_tree';
import {
  DeferredInjector,
  getOrCreateRouteInjectorIfNeeded,
  getOutlet,
  hasUnloadedConfig,
  hydrateRouteInjectors,
  sortByMatchingOutlets,
} from './utils/config';
import {
  createPreMatchRouteSnapshot,
  emptyPathMatch,
  match,
  MatchResult,
  matchWithChecks,
  noLeftoversInUrl,
  split,
} from './utils/config_matching';
import {TreeNode} from './utils/tree';
import {firstValueFrom} from './utils/first_value_from';
import {isEmptyError} from './utils/type_guards';

/**
 * Class used to indicate there were no additional route config matches but that all segments of
 * the URL were consumed during matching so the route was URL matched. When this happens, we still
 * try to match child configs in case there are empty path children.
 */
class NoLeftoversInUrl {}

class NoMatch {
  constructor(public segmentGroup: UrlSegmentGroup | null = null) {}
}

export async function recognize(
  injector: EnvironmentInjector,
  configLoader: RouterConfigLoader,
  rootComponentType: Type<any> | null,
  config: Routes,
  urlTree: UrlTree,
  urlSerializer: UrlSerializer,
  paramsInheritanceStrategy: ParamsInheritanceStrategy,
  abortSignal: AbortSignal,
  componentLoadStrategy?: ComponentLoadStrategy,
): Promise<{state: RouterStateSnapshot; tree: UrlTree}> {
  return new Recognizer(
    injector,
    configLoader,
    rootComponentType,
    config,
    urlTree,
    paramsInheritanceStrategy,
    urlSerializer,
    abortSignal,
    componentLoadStrategy,
  ).recognize();
}

export const MAX_ALLOWED_REDIRECTS = 31;

export class Recognizer {
  private applyRedirects: ApplyRedirects;
  private absoluteRedirectCount = 0;
  // TODO(v23): Once canMatch, redirectTo, and loadChildren run in the root injector in 3p and
  // canLoad is removed, stop threading/creating route injectors during `match()` altogether and
  // always hydrate injectors post-match in `loadConfigsAndHydrateTree` (hydrating ancestors
  // mid-match only when `loadChildren` resolves to an `NgModuleFactory`).
  private deferredInjectors = new WeakMap<ActivatedRouteSnapshot, DeferredInjector>();
  private hadUnloadedConfig = false;
  allowRedirects = true;

  /** Shared by every snapshot: query params belong to the URL, not to any one route. */
  private queryParams: Params;

  constructor(
    private injector: EnvironmentInjector,
    private configLoader: RouterConfigLoader,
    private rootComponentType: Type<any> | null,
    private config: Routes,
    private urlTree: UrlTree,
    private paramsInheritanceStrategy: ParamsInheritanceStrategy,
    private readonly urlSerializer: UrlSerializer,
    private readonly abortSignal: AbortSignal,
    private readonly componentLoadStrategy?: ComponentLoadStrategy | undefined,
  ) {
    this.applyRedirects = new ApplyRedirects(this.urlSerializer, this.urlTree);
    this.queryParams = Object.freeze({...this.urlTree.queryParams});
  }

  private noMatchError(e: NoMatch): RuntimeError<RuntimeErrorCode.NO_MATCH> {
    return new RuntimeError(
      RuntimeErrorCode.NO_MATCH,
      typeof ngDevMode === 'undefined' || ngDevMode
        ? `Cannot match any routes. URL Segment: '${e.segmentGroup}'`
        : `'${e.segmentGroup}'`,
    );
  }

  async recognize(): Promise<{state: RouterStateSnapshot; tree: UrlTree}> {
    const rootSegmentGroup = split(this.urlTree.root, [], [], this.config).segmentGroup;

    const {children, rootSnapshot} = await this.match(rootSegmentGroup);
    const rootNode = new TreeNode(rootSnapshot, children);
    if (this.componentLoadStrategy === 'onRecognize') {
      this.preloadComponents(rootNode);
    }
    if (this.abortSignal.aborted) {
      throw new Error(this.abortSignal.reason);
    }
    if (this.hadUnloadedConfig) {
      await this.loadConfigsAndHydrateTree(rootNode);
    }
    const routeState = new RouterStateSnapshot('', rootNode);
    const tree = createUrlTreeFromSnapshot(
      rootSnapshot,
      [],
      this.urlTree.queryParams,
      this.urlTree.fragment,
    );
    // Creating the tree stringifies the query params
    // We don't want to do this here to preserve pre-existing behavior
    // so reassign them to the original.
    tree.queryParams = this.urlTree.queryParams;
    routeState.url = this.urlSerializer.serialize(tree);
    return {state: routeState, tree};
  }

  private async match(rootSegmentGroup: UrlSegmentGroup): Promise<{
    children: TreeNode<ActivatedRouteSnapshot>[];
    rootSnapshot: ActivatedRouteSnapshot;
  }> {
    this.hadUnloadedConfig = false;
    // Use Object.freeze to prevent readers of the Router state from modifying it outside
    // of a navigation, resulting in the router being out of sync with the browser.
    const rootSnapshot = new ActivatedRouteSnapshot(
      [],
      Object.freeze({}),
      this.queryParams,
      this.urlTree.fragment,
      Object.freeze({}),
      PRIMARY_OUTLET,
      this.rootComponentType,
      null,
      {},
      this.injector,
    );
    const children = await this.processSegmentGroup(
      this.injector,
      this.config,
      rootSegmentGroup,
      PRIMARY_OUTLET,
      rootSnapshot,
    );
    if (children instanceof AbsoluteRedirect) {
      // Count at the actual root-restart boundary so redirects returned from functions are
      // subject to the same limit as static redirects.
      this.absoluteRedirectCount++;
      if (this.absoluteRedirectCount > MAX_ALLOWED_REDIRECTS) {
        if (ngDevMode) {
          throw new RuntimeError(
            RuntimeErrorCode.INFINITE_REDIRECT,
            `Detected possible infinite redirect when redirecting from '${this.urlTree}' to '${children.urlTree}'.`,
          );
        }
        this.allowRedirects = false;
      }
      this.urlTree = children.urlTree;
      this.queryParams = Object.freeze({...this.urlTree.queryParams});
      return this.match(children.urlTree.root);
    }
    if (children instanceof NoMatch) {
      throw this.noMatchError(children);
    }
    return {children, rootSnapshot};
  }

  async processSegmentGroup(
    injector: EnvironmentInjector,
    config: Route[],
    segmentGroup: UrlSegmentGroup,
    outlet: string,
    parentRoute: ActivatedRouteSnapshot,
  ): Promise<TreeNode<ActivatedRouteSnapshot>[] | NoMatch | AbsoluteRedirect> {
    if (segmentGroup.segments.length === 0 && segmentGroup.hasChildren()) {
      return this.processChildren(injector, config, segmentGroup, parentRoute);
    }

    const child = await this.processSegment(
      injector,
      config,
      segmentGroup,
      segmentGroup.segments,
      outlet,
      true,
      parentRoute,
    );
    if (child instanceof NoMatch || child instanceof AbsoluteRedirect) {
      return child;
    }
    return child instanceof TreeNode ? [child] : [];
  }

  /**
   * Matches every child outlet in the `segmentGroup` to a `Route` in the config. Returns `NoMatch`
   * if we cannot find a match for _any_ of the children.
   *
   * @param config - The `Routes` to match against
   * @param segmentGroup - The `UrlSegmentGroup` whose children need to be matched against the
   *     config.
   */
  async processChildren(
    injector: EnvironmentInjector,
    config: Route[],
    segmentGroup: UrlSegmentGroup,
    parentRoute: ActivatedRouteSnapshot,
  ): Promise<TreeNode<ActivatedRouteSnapshot>[] | NoMatch | AbsoluteRedirect> {
    // Expand outlets one at a time, starting with the primary outlet. We need to do it this way
    // because an absolute redirect from the primary outlet takes precedence.
    const childOutlets: string[] = [];
    for (const child of Object.keys(segmentGroup.children)) {
      if (child === 'primary') {
        childOutlets.unshift(child);
      } else {
        childOutlets.push(child);
      }
    }

    let children: TreeNode<ActivatedRouteSnapshot>[] = [];
    for (const childOutlet of childOutlets) {
      const child = segmentGroup.children[childOutlet];
      // Sort the config so that routes with outlets that match the one being activated
      // appear first, followed by routes for other outlets, which might match if they have
      // an empty path.
      const sortedConfig = sortByMatchingOutlets(config, childOutlet);
      const outletChild = await this.processSegment(
        injector,
        sortedConfig,
        child,
        child.segments,
        childOutlet,
        true,
        parentRoute,
      );
      if (outletChild instanceof NoMatch || outletChild instanceof AbsoluteRedirect) {
        return outletChild;
      }
      if (outletChild instanceof TreeNode) {
        children.push(outletChild);
      }
    }

    // Because we may have matched two outlets to the same empty path segment, we can have
    // multiple activated results for the same outlet. We should merge the children of
    // these results so the final return value is only one `TreeNode` per outlet.
    const mergedChildren = mergeEmptyPathMatches(children);
    sortActivatedRouteSnapshots(mergedChildren);
    return mergedChildren;
  }

  async processSegment(
    injector: EnvironmentInjector,
    routes: Route[],
    segmentGroup: UrlSegmentGroup,
    segments: UrlSegment[],
    outlet: string,
    allowRedirects: boolean,
    parentRoute: ActivatedRouteSnapshot,
  ): Promise<TreeNode<ActivatedRouteSnapshot> | NoLeftoversInUrl | NoMatch | AbsoluteRedirect> {
    const isDeferred = this.deferredInjectors.has(parentRoute);
    for (const r of routes) {
      try {
        const result = await this.processSegmentAgainstRoute(
          isDeferred ? injector : (r._injector ?? injector),
          routes,
          r,
          segmentGroup,
          segments,
          outlet,
          allowRedirects,
          parentRoute,
        );
        if (result instanceof NoMatch) {
          continue;
        }
        return result;
      } catch (e: any) {
        if (isEmptyError(e) && !this.abortSignal.aborted) {
          continue;
        }
        throw e;
      }
    }

    if (noLeftoversInUrl(segmentGroup, segments, outlet)) {
      return new NoLeftoversInUrl();
    }
    return new NoMatch(segmentGroup);
  }

  async processSegmentAgainstRoute(
    injector: EnvironmentInjector,
    routes: Route[],
    route: Route,
    rawSegment: UrlSegmentGroup,
    segments: UrlSegment[],
    outlet: string,
    allowRedirects: boolean,
    parentRoute: ActivatedRouteSnapshot,
  ): Promise<TreeNode<ActivatedRouteSnapshot> | NoLeftoversInUrl | NoMatch | AbsoluteRedirect> {
    // We allow matches to empty paths when the outlets differ so we can match a url like `/(b:b)` to
    // a config like
    // * `{path: '', children: [{path: 'b', outlet: 'b'}]}`
    // or even
    // * `{path: '', outlet: 'a', children: [{path: 'b', outlet: 'b'}]`
    //
    // The exception here is when the segment outlet is for the primary outlet. This would
    // result in a match inside the named outlet because all children there are written as primary
    // outlets. So we need to prevent child named outlet matches in a url like `/b` in a config like
    // * `{path: '', outlet: 'x' children: [{path: 'b'}]}`
    // This should only match if the url is `/(x:b)`.
    if (
      getOutlet(route) !== outlet &&
      (outlet === PRIMARY_OUTLET ||
        !emptyPathMatch(rawSegment, segments, route) ||
        // the route has no children to pierce into.
        (!route.children?.length && !route.loadChildren) ||
        // the URL segment group has no segments or children to pierce with.
        (segments.length === 0 && !rawSegment.hasChildren()))
    ) {
      return new NoMatch();
    }

    if (route.redirectTo === undefined) {
      return this.matchSegmentAgainstRoute(
        injector,
        rawSegment,
        route,
        segments,
        outlet,
        parentRoute,
      );
    }

    if (this.allowRedirects && allowRedirects) {
      return this.expandSegmentAgainstRouteUsingRedirect(
        injector,
        rawSegment,
        routes,
        route,
        segments,
        outlet,
        parentRoute,
      );
    }

    return new NoMatch();
  }

  private async expandSegmentAgainstRouteUsingRedirect(
    injector: EnvironmentInjector,
    segmentGroup: UrlSegmentGroup,
    routes: Route[],
    route: Route,
    segments: UrlSegment[],
    outlet: string,
    parentRoute: ActivatedRouteSnapshot,
  ): Promise<TreeNode<ActivatedRouteSnapshot> | NoLeftoversInUrl | NoMatch | AbsoluteRedirect> {
    const {matched, parameters, consumedSegments, positionalParamSegments, remainingSegments} =
      match(segmentGroup, route, segments);
    if (!matched) return new NoMatch();

    const currentSnapshot = this.createSnapshot(injector, route, segments, parameters, parentRoute);
    if (this.abortSignal.aborted) {
      throw new Error(this.abortSignal.reason);
    }
    const newTree = await this.applyRedirects.applyRedirectCommands(
      consumedSegments,
      route.redirectTo!,
      positionalParamSegments,
      createPreMatchRouteSnapshot(currentSnapshot),
      // TODO(v23): Run redirectTo functions in root environment injector in 3p as well.
      // g3-only this.injector,
      injector, // 3p-only
    );
    if (newTree instanceof AbsoluteRedirect) {
      return newTree;
    }

    const newSegments = await this.applyRedirects.lineralizeSegments(route, newTree);
    return this.processSegment(
      injector,
      routes,
      segmentGroup,
      newSegments.concat(remainingSegments),
      outlet,
      false,
      parentRoute,
    );
  }

  private createSnapshot(
    injector: EnvironmentInjector,
    route: Route,
    segments: UrlSegment[],
    parameters: Params,
    parentRoute: ActivatedRouteSnapshot,
  ): ActivatedRouteSnapshot {
    const snapshot = new ActivatedRouteSnapshot(
      segments,
      parameters,
      this.queryParams,
      this.urlTree.fragment,
      getData(route),
      getOutlet(route),
      route.component ?? route._loadedComponent ?? null,
      route,
      getResolve(route),
      injector,
    );
    const inherited = getInherited(snapshot, parentRoute, this.paramsInheritanceStrategy);
    snapshot.params = inherited.params;
    snapshot.data = inherited.data;
    return snapshot;
  }

  async matchSegmentAgainstRoute(
    injector: EnvironmentInjector,
    rawSegment: UrlSegmentGroup,
    route: Route,
    segments: UrlSegment[],
    outlet: string,
    parentRoute: ActivatedRouteSnapshot,
  ): Promise<TreeNode<ActivatedRouteSnapshot> | NoMatch | AbsoluteRedirect> {
    if (this.abortSignal.aborted) {
      throw new Error(this.abortSignal.reason);
    }

    const parentDeferred = this.deferredInjectors.get(parentRoute);
    const deferInjector = Boolean(parentDeferred) || hasUnloadedConfig(route);

    const createSnapshot = (result: MatchResult) =>
      this.createSnapshot(injector, route, result.consumedSegments, result.parameters, parentRoute);
    const result = await firstValueFrom(
      matchWithChecks(
        rawSegment,
        route,
        segments,
        // TODO(v23): Run canMatch guards in root environment injector in 3p as well.
        // g3-only this.injector,
        injector, // 3p-only
        this.urlSerializer,
        createSnapshot,
        this.abortSignal,
      ),
    );
    if (route.path === '**') {
      // Prior versions of the route matching algorithm would stop matching at the wildcard route.
      // We should investigate a better strategy for any existing children. Otherwise, these
      // child segments are silently dropped from the navigation.
      // https://github.com/angular/angular/issues/40089
      rawSegment.children = {};
    }

    if (!result?.matched) {
      return new NoMatch();
    }

    // If this route or an ancestor has an unloaded `loadConfig`, defer creating route injectors
    // until `loadConfigsAndHydrateTree` so child injectors inherit lazy ancestor providers.
    let deferred: DeferredInjector | undefined;
    if (deferInjector) {
      this.hadUnloadedConfig = true;
      deferred = parentDeferred
        ? {baseInjector: parentDeferred.baseInjector, routes: [...parentDeferred.routes, route]}
        : {baseInjector: injector, routes: [route]};
    } else {
      // TODO(v23): Remove eager injector creation during `match()` once 3p runs canMatch,
      // redirectTo, and loadChildren in root and removes canLoad.
      injector = getOrCreateRouteInjectorIfNeeded(route, injector);
    }
    const {routes: childConfig} = await this.getChildConfig(injector, route, segments, deferred);
    const childInjector = route._loadedInjector ?? injector;

    const {parameters, consumedSegments, remainingSegments} = result;
    const snapshot = this.createSnapshot(
      injector,
      route,
      consumedSegments,
      parameters,
      parentRoute,
    );
    if (deferred && !route._loadedInjector) {
      this.deferredInjectors.set(snapshot, deferred);
    }

    const matchedOnOutlet = getOutlet(route) === outlet;
    const {segmentGroup, slicedSegments} = matchedOnOutlet
      ? split(rawSegment, consumedSegments, remainingSegments, childConfig)
      : {segmentGroup: rawSegment, slicedSegments: remainingSegments};

    if (matchedOnOutlet && slicedSegments.length === 0 && segmentGroup.hasChildren()) {
      const children = await this.processChildren(
        childInjector,
        childConfig,
        segmentGroup,
        snapshot,
      );
      if (children instanceof NoMatch || children instanceof AbsoluteRedirect) {
        return children;
      }
      return new TreeNode(snapshot, children);
    }

    if (matchedOnOutlet && childConfig.length === 0 && slicedSegments.length === 0) {
      // `getChildConfig` skips preloading leaf routes so prefix matches with leftover segments
      // don't speculatively load; preload here once all segments are consumed.
      this.preloadComponent(route, 'onMatch');
      return new TreeNode(snapshot, []);
    }

    // If we matched a config due to empty path match on a different outlet, we need to
    // continue passing the current outlet for the segment rather than switch to PRIMARY.
    // Note that we switch to primary when we have a match because outlet configs look like
    // this: {path: 'a', outlet: 'a', children: [
    //  {path: 'b', component: B},
    //  {path: 'c', component: C},
    // ]}
    // Notice that the children of the named outlet are configured with the primary outlet
    const child = await this.processSegment(
      childInjector,
      childConfig,
      segmentGroup,
      slicedSegments,
      matchedOnOutlet ? PRIMARY_OUTLET : outlet,
      true,
      snapshot,
    );
    if (child instanceof NoMatch || child instanceof AbsoluteRedirect) {
      return child;
    }
    if (!matchedOnOutlet && !(child instanceof TreeNode)) {
      return new NoMatch();
    }
    return new TreeNode(snapshot, child instanceof TreeNode ? [child] : []);
  }
  private async getChildConfig(
    injector: EnvironmentInjector,
    route: Route,
    segments: UrlSegment[],
    deferred?: DeferredInjector,
  ): Promise<LoadedRouterConfig> {
    if (!route.children?.length && !route.loadChildren) {
      return {routes: [], injector};
    }

    // Preload parent routes before `loadChildren` and child matching; leaf routes preload in
    // `matchSegmentAgainstRoute` once confirmed to have no leftover segments.
    this.preloadComponent(route, 'onMatch');

    if (route.children) {
      // The children belong to the same module
      return {routes: route.children, injector};
    }

    // lazy children belong to the loaded module
    if (route._loadedRoutes !== undefined) {
      const ngModuleFactory = route._loadedNgModuleFactory;
      if (!deferred && ngModuleFactory && !route._loadedInjector) {
        route._loadedInjector = ngModuleFactory.create(injector).injector;
      }
      return {routes: route._loadedRoutes, injector: route._loadedInjector};
    }

    if (this.abortSignal.aborted) {
      throw new Error(this.abortSignal.reason);
    }
    const shouldLoadResult = await firstValueFrom(
      runCanLoadGuards(injector, route, segments, this.urlSerializer, this.abortSignal),
    );
    if (shouldLoadResult) {
      const cfg = await this.configLoader.loadChildren(
        injector,
        route,
        deferred ? () => this.configLoader.hydrateRoutes(deferred) : undefined,
      );
      if (this.abortSignal.aborted) {
        throw new Error(this.abortSignal.reason);
      }
      route._loadedRoutes = cfg.routes;
      route._loadedInjector = cfg.injector;
      route._loadedNgModuleFactory = cfg.factory;
      return cfg;
    }
    throw canLoadFails(route);
  }

  private preloadComponent(route: Route, strategy: ComponentLoadStrategy): void {
    if (
      !this.abortSignal.aborted &&
      this.componentLoadStrategy === strategy &&
      route.loadComponent &&
      !route._loadedComponent
    ) {
      // Ignore rejections here; `loadComponents` will await or retry and surface errors if activated.
      this.configLoader.loadComponent(this.injector, route).catch(() => {});
    }
  }

  private preloadComponents(node: TreeNode<ActivatedRouteSnapshot>): void {
    const route = node.value.routeConfig;
    if (route) {
      this.preloadComponent(route, 'onRecognize');
    }
    for (const child of node.children) {
      this.preloadComponents(child);
    }
  }

  private async loadConfigsAndHydrateTree(
    rootNode: TreeNode<ActivatedRouteSnapshot>,
  ): Promise<void> {
    const loads: Promise<void>[] = [];
    const collect = (node: TreeNode<ActivatedRouteSnapshot>) => {
      const route = node.value.routeConfig;
      if (route && hasUnloadedConfig(route)) {
        loads.push(this.configLoader.loadConfig(route));
      }
      node.children.forEach(collect);
    };
    collect(rootNode);
    if (loads.length > 0) {
      await Promise.all(loads);
      if (this.abortSignal.aborted) {
        throw new Error(this.abortSignal.reason);
      }
    }

    const hydrate = (node: TreeNode<ActivatedRouteSnapshot>, injector: EnvironmentInjector) => {
      const route = node.value.routeConfig;
      if (route) {
        const hydrated = hydrateRouteInjectors(route, injector);
        (node.value as Writable<ActivatedRouteSnapshot>)._environmentInjector =
          hydrated.routeInjector;
        node.value._resolve = getResolve(route);
        injector = hydrated.childInjector;
      }
      for (const child of node.children) {
        hydrate(child, injector);
      }
    };
    hydrate(rootNode, this.injector);
  }
}

function sortActivatedRouteSnapshots(nodes: TreeNode<ActivatedRouteSnapshot>[]): void {
  nodes.sort((a, b) => {
    if (a.value.outlet === PRIMARY_OUTLET) return -1;
    if (b.value.outlet === PRIMARY_OUTLET) return 1;
    return a.value.outlet.localeCompare(b.value.outlet);
  });
}

function hasEmptyPathConfig(node: TreeNode<ActivatedRouteSnapshot>) {
  const config = node.value.routeConfig;
  return config && config.path === '';
}

/**
 * Finds `TreeNode`s with matching empty path route configs and merges them into `TreeNode` with
 * the children from each duplicate. This is necessary because different outlets can match a
 * single empty path route config and the results need to then be merged.
 */
function mergeEmptyPathMatches(
  nodes: Array<TreeNode<ActivatedRouteSnapshot>>,
): Array<TreeNode<ActivatedRouteSnapshot>> {
  const result: Array<TreeNode<ActivatedRouteSnapshot>> = [];
  // The set of nodes which contain children that were merged from two duplicate empty path nodes.
  const mergedNodes: Set<TreeNode<ActivatedRouteSnapshot>> = new Set();

  for (const node of nodes) {
    if (!hasEmptyPathConfig(node)) {
      result.push(node);
      continue;
    }

    const duplicateEmptyPathNode = result.find(
      (resultNode) => node.value.routeConfig === resultNode.value.routeConfig,
    );
    if (duplicateEmptyPathNode !== undefined) {
      duplicateEmptyPathNode.children.push(...node.children);
      mergedNodes.add(duplicateEmptyPathNode);
    } else {
      result.push(node);
    }
  }
  // For each node which has children from multiple sources, we need to recompute a new `TreeNode`
  // by also merging those children. This is necessary when there are multiple empty path configs
  // in a row. Put another way: whenever we combine children of two nodes, we need to also check
  // if any of those children can be combined into a single node as well.
  for (const mergedNode of mergedNodes) {
    const mergedChildren = mergeEmptyPathMatches(mergedNode.children);
    result.push(new TreeNode(mergedNode.value, mergedChildren));
  }
  const merged = result.filter((n) => !mergedNodes.has(n));
  checkOutletNameUniqueness(merged);
  return merged;
}

function checkOutletNameUniqueness(nodes: TreeNode<ActivatedRouteSnapshot>[]): void {
  const names: {[k: string]: ActivatedRouteSnapshot} = Object.create(null);
  nodes.forEach((n) => {
    const routeWithSameOutletName = names[n.value.outlet];
    if (routeWithSameOutletName) {
      const p = routeWithSameOutletName.url.map((s) => s.toString()).join('/');
      const c = n.value.url.map((s) => s.toString()).join('/');
      throw new RuntimeError(
        RuntimeErrorCode.TWO_SEGMENTS_WITH_SAME_OUTLET,
        (typeof ngDevMode === 'undefined' || ngDevMode) &&
          `Two segments cannot have the same outlet name: '${p}' and '${c}'.`,
      );
    }
    names[n.value.outlet] = n.value;
  });
}

function getData(route: Route): Data {
  return route.data || {};
}

function getResolve(route: Route): ResolveData {
  return route.resolve || {};
}
