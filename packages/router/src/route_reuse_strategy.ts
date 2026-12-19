/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ComponentRef, inject, Service} from '@angular/core';

import {Route} from './models';
import {OutletContext} from './router_outlet_context';
import {ActivatedRoute, ActivatedRouteSnapshot} from './router_state';
import {TreeNode} from './utils/tree';

/**
 * @description
 *
 * Represents the detached route tree.
 *
 * This is an opaque value the router will give to a custom route reuse strategy
 * to store and retrieve later on.
 *
 * @publicApi
 */
export type DetachedRouteHandle = {};

/** @internal */
export type DetachedRouteHandleInternal = {
  contexts: Map<string, OutletContext>;
  componentRef: ComponentRef<any>;
  route: TreeNode<ActivatedRoute>;
};

/**
 * @description
 *
 * Destroys the component associated with a `DetachedRouteHandle`.
 *
 * This function should be used when a `RouteReuseStrategy` decides to drop a stored handle
 * and wants to ensure that the component is destroyed.
 *
 * @param handle The detached route handle to destroy.
 *
 * @publicApi 22.2
 * @see [Manually destroying detached route handles](guide/routing/customizing-route-behavior#manually-destroying-detached-route-handles)
 */
export function destroyDetachedRouteHandle(handle: DetachedRouteHandle): void {
  const internalHandle = handle as DetachedRouteHandleInternal;
  if (internalHandle && internalHandle.componentRef) {
    internalHandle.componentRef.destroy();
    // It is critical to destroy the `_localInjector` here. When a route is detached
    // by the `RouteReuseStrategy`, the `_localInjector` is retained because the
    // ActivatedRoute object is stored and can be attached later.
    // When the developer drops the handle (e.g., deciding not to reuse it),
    // they must manually invoke `destroyDetachedRouteHandle` to prevent a memory leak.
    internalHandle.route.value._localInjector?.destroy();
  }
}

/**
 * @description
 *
 * Provides a way to customize when activated routes get reused.
 *
 * @publicApi
 */
@Service({factory: () => inject(DefaultRouteReuseStrategy)})
export abstract class RouteReuseStrategy {
  /**
   * Determines if this route (and its subtree) should be detached to be reused later.
   *
   * Note: A detached route keeps its original component injector. Detach any ancestor whose
   * component `providers` the route depends on as well.
   *
   * @see [Creating a custom route reuse strategy](guide/routing/customizing-route-behavior#creating-a-custom-route-reuse-strategy)
   */
  abstract shouldDetach(route: ActivatedRouteSnapshot): boolean;

  /**
   * Stores the detached route.
   *
   * Storing a `null` value should erase the previously stored value.
   */
  abstract store(route: ActivatedRouteSnapshot, handle: DetachedRouteHandle | null): void;

  /** Determines if this route (and its subtree) should be reattached */
  abstract shouldAttach(route: ActivatedRouteSnapshot): boolean;

  /** Retrieves the previously stored route */
  abstract retrieve(route: ActivatedRouteSnapshot): DetachedRouteHandle | null;

  /**
   * Determines if a route should be reused.
   *
   * Note: Recreating a component by returning `false` does not automatically rerun guards or
   * resolvers; rerun behavior for an unchanged route configuration is controlled by
   * {@link RunGuardsAndResolvers}.
   *
   * @see {@link RunGuardsAndResolvers}
   */
  abstract shouldReuseRoute(future: ActivatedRouteSnapshot, curr: ActivatedRouteSnapshot): boolean;

  /**
   * Returns a list of all currently stored `DetachedRouteHandle`s.
   *
   * This method is called by the router after navigations to identify which injectors
   * are still needed by detached routes.
   *
   * @see {@link withAutoCleanupInjectors}
   */
  retrieveStoredRouteHandles?(): Array<DetachedRouteHandle>;

  /**
   * Determines if the injector for the given route should be destroyed.
   *
   * If this method returns `true`, the router will destroy the injector for the given route.
   *
   * @see {@link withAutoCleanupInjectors}
   */
  shouldDestroyInjector?(route: Route): boolean;
}

/**
 * @description
 *
 * This base route reuse strategy only reuses routes when the matched router configs are
 * identical. This prevents components from being destroyed and recreated
 * when just the route parameters, query parameters or fragment change
 * (that is, the existing component is _reused_).
 *
 * This strategy does not store any routes for later reuse.
 *
 * Angular uses this strategy by default.
 *
 *
 * It can be used as a base class for custom route reuse strategies, i.e. you can create your own
 * class that extends the `BaseRouteReuseStrategy` one.
 * @publicApi
 */
export abstract class BaseRouteReuseStrategy implements RouteReuseStrategy {
  /**
   * Whether the given route should detach for later reuse.
   * Always returns false for `BaseRouteReuseStrategy`.
   * */
  shouldDetach(route: ActivatedRouteSnapshot): boolean {
    return false;
  }

  /**
   * A no-op; the route is never stored since this strategy never detaches routes for later re-use.
   */
  store(route: ActivatedRouteSnapshot, detachedTree: DetachedRouteHandle): void {}

  /** Returns `false`, meaning the route (and its subtree) is never reattached */
  shouldAttach(route: ActivatedRouteSnapshot): boolean {
    return false;
  }

  /** Returns `null` because this strategy does not store routes for later re-use. */
  retrieve(route: ActivatedRouteSnapshot): DetachedRouteHandle | null {
    return null;
  }

  /**
   * Determines if a route should be reused.
   * This strategy returns `true` when the future route config and current route config are
   * identical.
   */
  shouldReuseRoute(future: ActivatedRouteSnapshot, curr: ActivatedRouteSnapshot): boolean {
    return future.routeConfig === curr.routeConfig;
  }

  /**
   * Determines if the injector for the given route should be destroyed.
   *
   * This method is called by the router after navigations.
   * If this method returns `true`, the router will destroy the injector for the given route.
   *
   * @see {@link withAutoCleanupInjectors}
   */
  shouldDestroyInjector(route: Route): boolean {
    return true;
  }
}

@Service()
export class DefaultRouteReuseStrategy extends BaseRouteReuseStrategy {}
