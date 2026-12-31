/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  Compiler,
  EnvironmentInjector,
  inject,
  InjectionToken,
  Injector,
  ɵmaybeUnwrapDefaultExport as maybeUnwrapDefaultExport,
  NgModuleFactory,
  ɵresolveComponentResources as resolveComponentResources,
  runInInjectionContext,
  Service,
  Type,
} from '@angular/core';

import {standardizeConfig} from './components/empty_outlet';
import {LoadedRouterConfig, Route, Routes} from './models';
import {wrapIntoPromise} from './utils/collection';
import {
  assertStandalone,
  DeferredInjector,
  hasUnloadedConfig,
  hydrateRouteInjectors,
  validateConfig,
  validateLoadedConfig,
} from './utils/config';

/**
 * The DI token for a router configuration.
 *
 * `ROUTES` is a low level API for router configuration via dependency injection.
 *
 * We recommend that in almost all cases to use higher level APIs such as `RouterModule.forRoot()`,
 * `provideRouter`, or `Router.resetConfig()`.
 *
 * @publicApi
 */
export const ROUTES: InjectionToken<Route[][]> = new InjectionToken<Route[][]>(
  typeof ngDevMode !== 'undefined' && ngDevMode ? 'ROUTES' : '',
);

@Service()
export class RouterConfigLoader {
  private componentLoaders = new WeakMap<Route, Promise<Type<unknown>>>();
  private childrenLoaders = new WeakMap<Route, Promise<NgModuleFactory<any> | Routes>>();
  private configLoaders = new WeakMap<Route, Promise<void>>();
  onLoadStartListener?: (r: Route) => void;
  onLoadEndListener?: (r: Route) => void;
  private readonly compiler = inject(Compiler);
  // TODO(v23): Run loadComponent and loadChildren in root environment injector in 3p as well.
  private readonly environmentInjector = inject(EnvironmentInjector);

  private load<T>(
    loaders: WeakMap<Route, Promise<T>>,
    route: Route,
    loadFn: () => Promise<T>,
  ): Promise<T> {
    const existing = loaders.get(route);
    if (existing) {
      return existing;
    }

    if (this.onLoadStartListener) {
      this.onLoadStartListener(route);
    }
    const loader = loadFn().finally(() => {
      loaders.delete(route);
    });
    loaders.set(route, loader);
    return loader;
  }

  loadConfig(route: Route): Promise<void> {
    if (route._configLoaded) {
      return Promise.resolve();
    }
    return this.load(this.configLoaders, route, async () => {
      const loaded = await runInInjectionContext(this.environmentInjector, () =>
        route.loadConfig!(),
      );
      const config = await maybeResolveResources(maybeUnwrapDefaultExport(loaded));

      if (this.onLoadEndListener) {
        this.onLoadEndListener(route);
      }
      (typeof ngDevMode === 'undefined' || ngDevMode) && validateLoadedConfig(route, config);

      Object.assign(route, config);
      route._configLoaded = true;
    });
  }

  async hydrateRoutes({baseInjector, routes}: DeferredInjector): Promise<EnvironmentInjector> {
    const loads = routes.filter(hasUnloadedConfig).map((r) => this.loadConfig(r));
    if (loads.length > 0) {
      await Promise.all(loads);
    }
    if (this.environmentInjector.destroyed || baseInjector.destroyed) {
      throw new Error(
        typeof ngDevMode === 'undefined' || ngDevMode
          ? 'Cannot hydrate routes because the parent injector has been destroyed.'
          : '',
      );
    }
    let injector = baseInjector;
    for (const route of routes) {
      injector = hydrateRouteInjectors(route, injector).childInjector;
    }
    return injector;
  }

  // TODO(v23): Remove unused `injector` parameter once `loadComponent` uses `this.environmentInjector` in 3p.
  loadComponent(injector: EnvironmentInjector, route: Route): Promise<Type<unknown>> {
    if (route._loadedComponent) {
      return Promise.resolve(route._loadedComponent);
    }
    return this.load(this.componentLoaders, route, async () => {
      const loaded = await wrapIntoPromise(
        // g3-only runInInjectionContext(this.environmentInjector, () => route.loadComponent!()),
        runInInjectionContext(injector, () => route.loadComponent!()), // 3p-only
      );
      const component = await maybeResolveResources(maybeUnwrapDefaultExport(loaded));

      if (this.onLoadEndListener) {
        this.onLoadEndListener(route);
      }
      (typeof ngDevMode === 'undefined' || ngDevMode) &&
        assertStandalone(route.path ?? '', component);
      route._loadedComponent = component;
      return component;
    });
  }

  // TODO(v23): Remove `parentInjector` parameter once `loadChildren` uses
  // `this.environmentInjector` in 3p and only resolve the parent injector for `NgModuleFactory`.
  async loadChildren(
    parentInjector: Injector,
    route: Route,
    resolveParentInjector?: () => Promise<Injector>,
  ): Promise<LoadedRouterConfig> {
    if (route._loadedRoutes) {
      return {
        routes: route._loadedRoutes,
        injector: route._loadedInjector,
        factory: route._loadedNgModuleFactory,
      };
    }
    const factoryOrRoutes = await this.load(this.childrenLoaders, route, () =>
      loadFactoryOrRoutes(
        route,
        this.compiler,
        parentInjector,
        this.onLoadEndListener,
        this.environmentInjector,
      ),
    );
    if (resolveParentInjector && !Array.isArray(factoryOrRoutes)) {
      parentInjector = await resolveParentInjector();
    }
    if (route._loadedRoutes) {
      return {
        routes: route._loadedRoutes,
        injector: route._loadedInjector,
        factory: route._loadedNgModuleFactory,
      };
    }
    const result = createLoadedRouterConfig(
      route,
      factoryOrRoutes,
      parentInjector,
      this.environmentInjector,
    );
    route._loadedRoutes = result.routes;
    route._loadedInjector = result.injector;
    route._loadedNgModuleFactory = result.factory;
    return result;
  }
}

/**
 * Executes a `route.loadChildren` callback and converts the result to an array of child routes and
 * an injector if that callback returned a module.
 *
 * This function is used for the route discovery during prerendering
 * in @angular-devkit/build-angular. If there are any updates to the contract here, it will require
 * an update to the extractor.
 */
export async function loadChildren(
  route: Route,
  compiler: Compiler,
  parentInjector: Injector,
  onLoadEndListener?: (r: Route) => void,
  // TODO(v23): Update `@angular/build` route extractor to pass `environmentInjector` and make it required.
  environmentInjector?: EnvironmentInjector,
  resolveParentInjector?: () => Promise<Injector>,
): Promise<LoadedRouterConfig> {
  const factoryOrRoutes = await loadFactoryOrRoutes(
    route,
    compiler,
    parentInjector,
    onLoadEndListener,
    environmentInjector,
  );
  if (resolveParentInjector && !Array.isArray(factoryOrRoutes)) {
    parentInjector = await resolveParentInjector();
  }
  return createLoadedRouterConfig(route, factoryOrRoutes, parentInjector, environmentInjector);
}

async function loadFactoryOrRoutes(
  route: Route,
  compiler: Compiler,
  parentInjector: Injector,
  onLoadEndListener?: (r: Route) => void,
  environmentInjector?: EnvironmentInjector,
): Promise<NgModuleFactory<any> | Routes> {
  const loaded = await wrapIntoPromise(
    // g3-only runInInjectionContext(environmentInjector ?? parentInjector, () => route.loadChildren!()),
    runInInjectionContext(parentInjector, () => route.loadChildren!()), // 3p-only
  );
  const t = await maybeResolveResources(maybeUnwrapDefaultExport(loaded));

  let factoryOrRoutes: NgModuleFactory<any> | Routes;
  if (t instanceof NgModuleFactory || Array.isArray(t)) {
    factoryOrRoutes = t;
  } else {
    factoryOrRoutes = await compiler.compileModuleAsync(t);
  }

  if (onLoadEndListener) {
    onLoadEndListener(route);
  }
  return factoryOrRoutes;
}

function createLoadedRouterConfig(
  route: Route,
  factoryOrRoutes: NgModuleFactory<any> | Routes,
  parentInjector: Injector,
  environmentInjector?: EnvironmentInjector,
): LoadedRouterConfig {
  // This injector comes from the `NgModuleRef` when lazy loading an `NgModule`. There is
  // no injector associated with lazy loading a `Route` array.
  let injector: EnvironmentInjector | undefined;
  let rawRoutes: Route[];
  let requireStandaloneComponents = false;
  let factory: NgModuleFactory<unknown> | undefined = undefined;
  if (Array.isArray(factoryOrRoutes)) {
    rawRoutes = factoryOrRoutes;
    requireStandaloneComponents = true;
  } else {
    if (environmentInjector?.destroyed || (parentInjector as EnvironmentInjector).destroyed) {
      throw new Error(
        typeof ngDevMode === 'undefined' || ngDevMode
          ? 'Cannot load children because the parent injector has been destroyed.'
          : '',
      );
    }
    injector = factoryOrRoutes.create(parentInjector).injector;
    factory = factoryOrRoutes;
    // When loading a module that doesn't provide `RouterModule.forChild()` preloader
    // will get stuck in an infinite loop. The child module's Injector will look to
    // its parent `Injector` when it doesn't find any ROUTES so it will return routes
    // for it's parent module instead.
    rawRoutes = injector.get(ROUTES, [], {optional: true, self: true}).flat();
  }
  const routes = rawRoutes.map(standardizeConfig);
  (typeof ngDevMode === 'undefined' || ngDevMode) &&
    validateConfig(routes, route.path, requireStandaloneComponents);
  return {routes, injector, factory};
}

async function maybeResolveResources<T>(value: T): Promise<T> {
  // In JIT mode we usually resolve the resources of components on bootstrap, however
  // that won't have happened for lazy-loaded. Attempt to load any pending
  // resources again here.
  if ((typeof ngJitMode === 'undefined' || ngJitMode) && typeof fetch === 'function') {
    try {
      await resolveComponentResources(fetch);
    } catch (error) {
      console.error(error);
    }
  }

  return value;
}
