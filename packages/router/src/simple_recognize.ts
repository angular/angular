/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  EnvironmentInjector,
  Injector,
  runInInjectionContext,
  Type,
  ɵRuntimeError as RuntimeError,
  type ɵWritable as Writable,
} from '@angular/core';
import {of} from 'rxjs';
import {map} from 'rxjs/operators';

import {RuntimeErrorCode} from './errors';
import {NavigationCancellationCode} from './events';
import {
  Data,
  LoadedRouterConfig,
  PartialMatchRouteSnapshot,
  RedirectFunction,
  ResolveData,
  Route,
  Routes,
} from './models';
import {navigationCancelingError} from './navigation_canceling_error';
import {runCanLoadGuards, runCanMatchGuards} from './operators/check_guards';
import {RouterConfigLoader} from './router_config_loader';
import {
  ActivatedRouteSnapshot,
  getInherited,
  ParamsInheritanceStrategy,
  RouterStateSnapshot,
} from './router_state';
import {defaultUrlMatcher, Params, PRIMARY_OUTLET} from './shared';
import {
  createSimpleSegmentsFromRoute,
  createSimpleUrlTree,
  getPrimarySegments,
} from './simple_url_tree';
import {UrlSegment, UrlSegmentGroup, UrlSerializer, UrlTree} from './url_tree';
import {wrapIntoObservable} from './utils/collection';
import {
  DeferredInjector,
  getOrCreateRouteInjectorIfNeeded,
  hasUnloadedConfig,
  hydrateRouteInjectors,
} from './utils/config';
import {firstValueFrom} from './utils/first_value_from';
import {TreeNode} from './utils/tree';
import {isEmptyError} from './utils/type_guards';

class NoLeftoversInUrl {}

class NoMatch {
  constructor(public segments: UrlSegment[] | null = null) {}
}

class SimpleAbsoluteRedirect {
  constructor(public urlTree: UrlTree) {}
}

interface SimpleMatchResult {
  matched: boolean;
  consumedSegments: UrlSegment[];
  remainingSegments: UrlSegment[];
  parameters: {[k: string]: string};
  positionalParamSegments: {[k: string]: UrlSegment};
}

const NO_MATCH: SimpleMatchResult = {
  matched: false,
  consumedSegments: [],
  remainingSegments: [],
  parameters: {},
  positionalParamSegments: {},
};

const MAX_ALLOWED_REDIRECTS = 31;

/**
 * Lightweight linear route recognizer used by default when auxiliary outlets are not enabled.
 * Avoids pulling in multi-outlet splitting, outlet sorting, and empty-path outlet merging.
 */
export async function simpleRecognize(
  injector: EnvironmentInjector,
  configLoader: RouterConfigLoader,
  rootComponentType: Type<any> | null,
  config: Routes,
  urlTree: UrlTree,
  urlSerializer: UrlSerializer,
  paramsInheritanceStrategy: ParamsInheritanceStrategy,
  abortSignal: AbortSignal,
): Promise<{state: RouterStateSnapshot; tree: UrlTree}> {
  return new SimpleRecognizer(
    injector,
    configLoader,
    rootComponentType,
    config,
    urlTree,
    paramsInheritanceStrategy,
    urlSerializer,
    abortSignal,
  ).recognize();
}

class SimpleRecognizer {
  private absoluteRedirectCount = 0;
  private deferredInjectors = new WeakMap<ActivatedRouteSnapshot, DeferredInjector>();
  private hadUnloadedConfig = false;
  private allowRedirects = true;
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
  ) {
    this.queryParams = Object.freeze({...this.urlTree.queryParams});
  }

  private noMatchError(e: NoMatch): RuntimeError<RuntimeErrorCode.NO_MATCH> {
    const seg = e.segments ? e.segments.map((s) => s.toString()).join('/') : '';
    return new RuntimeError(
      RuntimeErrorCode.NO_MATCH,
      typeof ngDevMode === 'undefined' || ngDevMode
        ? `Cannot match any routes. URL Segment: '${seg}'`
        : `'${seg}'`,
    );
  }

  async recognize(): Promise<{state: RouterStateSnapshot; tree: UrlTree}> {
    const {children, rootSnapshot} = await this.match(getPrimarySegments(this.urlTree));
    const rootNode = new TreeNode(rootSnapshot, children);
    if (this.hadUnloadedConfig) {
      await this.loadConfigsAndHydrateTree(rootNode);
    }
    const routeState = new RouterStateSnapshot('', rootNode);
    const segments = createSimpleSegmentsFromRoute(rootSnapshot, true);
    const tree = createSimpleUrlTree(segments, this.urlTree.queryParams, this.urlTree.fragment);
    routeState.url = this.urlSerializer.serialize(tree);
    return {state: routeState, tree};
  }

  private async match(segments: UrlSegment[]): Promise<{
    children: TreeNode<ActivatedRouteSnapshot>[];
    rootSnapshot: ActivatedRouteSnapshot;
  }> {
    this.hadUnloadedConfig = false;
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
    const result = await this.processSegment(
      this.injector,
      this.config,
      segments,
      true,
      rootSnapshot,
    );
    if (result instanceof SimpleAbsoluteRedirect) {
      this.absoluteRedirectCount++;
      if (this.absoluteRedirectCount > MAX_ALLOWED_REDIRECTS) {
        if (ngDevMode) {
          throw new RuntimeError(
            RuntimeErrorCode.INFINITE_REDIRECT,
            `Detected possible infinite redirect when redirecting from '${this.urlTree}' to '${result.urlTree}'.`,
          );
        }
        this.allowRedirects = false;
      }
      this.urlTree = result.urlTree;
      this.queryParams = Object.freeze({...this.urlTree.queryParams});
      return this.match(getPrimarySegments(result.urlTree));
    }
    if (result instanceof NoMatch) {
      throw this.noMatchError(result);
    }
    return {children: result instanceof TreeNode ? [result] : [], rootSnapshot};
  }

  private async processSegment(
    injector: EnvironmentInjector,
    routes: Route[],
    segments: UrlSegment[],
    allowRedirects: boolean,
    parentRoute: ActivatedRouteSnapshot,
  ): Promise<
    TreeNode<ActivatedRouteSnapshot> | NoLeftoversInUrl | NoMatch | SimpleAbsoluteRedirect
  > {
    const isDeferred = this.deferredInjectors.has(parentRoute);
    for (const r of routes) {
      try {
        const result = await this.processSegmentAgainstRoute(
          isDeferred ? injector : (r._injector ?? injector),
          routes,
          r,
          segments,
          allowRedirects,
          parentRoute,
        );
        if (result instanceof NoMatch) {
          continue;
        }
        return result;
      } catch (e: any) {
        if (isEmptyError(e)) {
          continue;
        }
        throw e;
      }
    }

    if (segments.length === 0) {
      return new NoLeftoversInUrl();
    }
    return new NoMatch(segments);
  }

  private async processSegmentAgainstRoute(
    injector: EnvironmentInjector,
    routes: Route[],
    route: Route,
    segments: UrlSegment[],
    allowRedirects: boolean,
    parentRoute: ActivatedRouteSnapshot,
  ): Promise<
    TreeNode<ActivatedRouteSnapshot> | NoLeftoversInUrl | NoMatch | SimpleAbsoluteRedirect
  > {
    if (route.redirectTo === undefined) {
      return this.matchSegmentAgainstRoute(injector, route, segments, parentRoute);
    }

    if (this.allowRedirects && allowRedirects) {
      return this.expandSegmentAgainstRouteUsingRedirect(
        injector,
        routes,
        route,
        segments,
        parentRoute,
      );
    }

    return new NoMatch();
  }

  private async expandSegmentAgainstRouteUsingRedirect(
    injector: EnvironmentInjector,
    routes: Route[],
    route: Route,
    segments: UrlSegment[],
    parentRoute: ActivatedRouteSnapshot,
  ): Promise<
    TreeNode<ActivatedRouteSnapshot> | NoLeftoversInUrl | NoMatch | SimpleAbsoluteRedirect
  > {
    const {matched, parameters, consumedSegments, positionalParamSegments, remainingSegments} =
      matchSimple(route, segments);
    if (!matched) return new NoMatch();

    const currentSnapshot = this.createSnapshot(injector, route, segments, parameters, parentRoute);
    if (this.abortSignal.aborted) {
      throw new Error(this.abortSignal.reason);
    }

    const redirect = await getSimpleRedirectResult(
      route.redirectTo!,
      createSimplePreMatchRouteSnapshot(currentSnapshot),
      injector,
    );
    if (redirect instanceof UrlTree) {
      return new SimpleAbsoluteRedirect(redirect);
    }

    const parsed = this.urlSerializer.parse(redirect);
    const updatedSegments = getPrimarySegments(parsed).map((s) => {
      if (s.path[0] === ':') {
        const pos = positionalParamSegments[s.path.substring(1)];
        if (!pos) {
          throw new RuntimeError(
            RuntimeErrorCode.MISSING_REDIRECT,
            (typeof ngDevMode === 'undefined' || ngDevMode) &&
              `Cannot redirect to '${redirect}'. Cannot find '${s.path}'.`,
          );
        }
        return pos;
      }
      let idx = 0;
      for (const actual of consumedSegments) {
        if (actual.path === s.path) {
          consumedSegments.splice(idx);
          return actual;
        }
        idx++;
      }
      return s;
    });

    const newQueryParams: Params = {};
    for (const [k, v] of Object.entries(parsed.queryParams)) {
      if (typeof v === 'string' && v[0] === ':') {
        newQueryParams[k] = this.urlTree.queryParams[v.substring(1)];
      } else {
        newQueryParams[k] = v;
      }
    }

    if (redirect[0] === '/') {
      return new SimpleAbsoluteRedirect(
        createSimpleUrlTree(updatedSegments, newQueryParams, parsed.fragment),
      );
    }

    return this.processSegment(
      injector,
      routes,
      updatedSegments.concat(remainingSegments),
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
      route.data || {},
      PRIMARY_OUTLET,
      route.component ?? route._loadedComponent ?? null,
      route,
      route.resolve || {},
      injector,
    );
    const inherited = getInherited(snapshot, parentRoute, this.paramsInheritanceStrategy);
    snapshot.params = inherited.params;
    snapshot.data = inherited.data;
    return snapshot;
  }

  private async matchSegmentAgainstRoute(
    injector: EnvironmentInjector,
    route: Route,
    segments: UrlSegment[],
    parentRoute: ActivatedRouteSnapshot,
  ): Promise<TreeNode<ActivatedRouteSnapshot> | NoMatch | SimpleAbsoluteRedirect> {
    if (this.abortSignal.aborted) {
      throw new Error(this.abortSignal.reason);
    }

    const parentDeferred = this.deferredInjectors.get(parentRoute);
    const deferInjector = Boolean(parentDeferred) || hasUnloadedConfig(route);

    const matchResult = matchSimple(route, segments);
    let result: SimpleMatchResult;
    if (!matchResult.matched || !route.canMatch || route.canMatch.length === 0) {
      result = matchResult;
    } else {
      const currentSnapshot = createSimplePreMatchRouteSnapshot(
        this.createSnapshot(
          injector,
          route,
          matchResult.consumedSegments,
          matchResult.parameters,
          parentRoute,
        ),
      );
      injector = getOrCreateRouteInjectorIfNeeded(route, injector);
      const canMatchResult = await firstValueFrom(
        runCanMatchGuards(
          injector,
          route,
          segments,
          this.urlSerializer,
          currentSnapshot,
          this.abortSignal,
        ).pipe(map((v) => (v === true ? matchResult : {...NO_MATCH}))),
      );
      result = canMatchResult;
    }

    if (!result?.matched) {
      return new NoMatch();
    }

    let deferred: DeferredInjector | undefined;
    if (deferInjector) {
      this.hadUnloadedConfig = true;
      deferred = parentDeferred
        ? {baseInjector: parentDeferred.baseInjector, routes: [...parentDeferred.routes, route]}
        : {baseInjector: injector, routes: [route]};
    } else {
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

    if (childConfig.length === 0 && remainingSegments.length === 0) {
      return new TreeNode(snapshot, []);
    }

    const child = await this.processSegment(
      childInjector,
      childConfig,
      remainingSegments,
      true,
      snapshot,
    );
    if (child instanceof NoMatch || child instanceof SimpleAbsoluteRedirect) {
      return child;
    }
    return new TreeNode(snapshot, child instanceof TreeNode ? [child] : []);
  }

  private async getChildConfig(
    injector: EnvironmentInjector,
    route: Route,
    segments: UrlSegment[],
    deferred?: DeferredInjector,
  ): Promise<LoadedRouterConfig> {
    if (route.children) {
      return {routes: route.children, injector};
    }

    if (route.loadChildren) {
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
      throw navigationCancelingError(
        (typeof ngDevMode === 'undefined' || ngDevMode) &&
          `Cannot load children because the guard of the route "path: '${route.path}'" returned false`,
        NavigationCancellationCode.GuardRejected,
      );
    }

    return {routes: [], injector};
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
        node.value._resolve = route.resolve || {};
        injector = hydrated.childInjector;
      }
      for (const child of node.children) {
        hydrate(child, injector);
      }
    };
    hydrate(rootNode, this.injector);
  }
}

function matchSimple(route: Route, segments: UrlSegment[]): SimpleMatchResult {
  if (route.path === '') {
    if (route.pathMatch === 'full' && segments.length > 0) {
      return {...NO_MATCH};
    }
    return {
      matched: true,
      consumedSegments: [],
      remainingSegments: segments,
      parameters: {},
      positionalParamSegments: {},
    };
  }

  const matcher = route.matcher || defaultUrlMatcher;
  const res = matcher(segments, new UrlSegmentGroup(segments, {}), route);
  if (!res) return {...NO_MATCH};

  const posParams: {[n: string]: string} = {};
  Object.entries(res.posParams ?? {}).forEach(([k, v]) => {
    posParams[k] = v.path;
  });

  return {
    matched: true,
    consumedSegments: res.consumed,
    remainingSegments: segments.slice(res.consumed.length),
    parameters: posParams,
    positionalParamSegments: res.posParams ?? {},
  };
}

function createSimplePreMatchRouteSnapshot(
  snapshot: ActivatedRouteSnapshot,
): PartialMatchRouteSnapshot {
  return {
    routeConfig: snapshot.routeConfig,
    url: snapshot.url,
    params: snapshot.params,
    queryParams: snapshot.queryParams,
    fragment: snapshot.fragment,
    data: snapshot.data,
    outlet: snapshot.outlet,
    title: snapshot.title,
    paramMap: snapshot.paramMap,
    queryParamMap: snapshot.queryParamMap,
  };
}

function getSimpleRedirectResult(
  redirectTo: string | RedirectFunction,
  currentSnapshot: PartialMatchRouteSnapshot,
  injector: Injector,
): Promise<string | UrlTree> {
  if (typeof redirectTo === 'string') {
    return Promise.resolve(redirectTo);
  }
  return firstValueFrom(
    wrapIntoObservable(runInInjectionContext(injector, () => redirectTo(currentSnapshot))),
  );
}
