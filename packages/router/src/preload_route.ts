/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {DestroyRef, EnvironmentInjector, inject, Service} from '@angular/core';

import {RedirectCommand} from './models';
import {
  isNavigationCancelingError,
  isRedirectingNavigationCancelingError,
  redirectingNavigationError,
} from './navigation_canceling_error';
import {NavigationTransitions} from './navigation_transition';
import {MAX_ALLOWED_REDIRECTS, recognize} from './recognize';
import {Router} from './router';
import {ROUTER_CONFIGURATION} from './router_config';
import {RouterConfigLoader} from './router_config_loader';
import {ActivatedRouteSnapshot, DEFAULT_PARAMS_INHERITANCE_STRATEGY} from './router_state';
import {StateManager} from './statemanager/state_manager';
import {UrlHandlingStrategy} from './url_handling_strategy';
import {UrlSerializer, UrlTree} from './url_tree';
import {TreeNode} from './utils/tree';

/**
 * A function that preloads a URL. Created with `injectPreloadRoute`.
 *
 * @developerPreview 22.4
 */
export type PreloadRouteFn = (url: string | UrlTree) => Promise<void>;

/**
 * Creates a function that preloads the lazy code for a URL so that a later navigation to it is
 * faster.
 *
 * Call `injectPreloadRoute` in an injection context. The function it returns can be called at
 * any time, for example from a `pointerenter` or `focusin` handler.
 *
 * Preloading applies `UrlHandlingStrategy` (`merge`, `shouldProcessUrl`, and `extract`) and
 * matches the URL the same way a navigation does, including `canMatch` guards and redirects, then
 * loads the lazy code of the matched routes (`loadChildren`<!-- g3-only , `loadConfig`, --> and
 * `loadComponent`). It does not run `canActivate`, `canActivateChild`, `canDeactivate`, resolvers,
 * or `resources`, does not activate any route, does not emit navigation events, and does not
 * change `Router.url` or the current `RouterState`. Lazy route and component loads still emit
 * `RouteConfigLoadStart` and `RouteConfigLoadEnd` on `Router.events`, matching `RouterPreloader`.
 *
 * The returned promise resolves when preloading is done and never rejects. A URL that cannot be
 * preloaded is reported with a warning in development mode. Concurrent calls for the same URL
 * share a single in-flight preload.
 *
 * @usageNotes
 * ```ts
 * @Component({...})
 * export class Link {
 *   private readonly preloadRoute = injectPreloadRoute();
 *
 *   onPointerEnter(url: string) {
 *     this.preloadRoute(url);
 *   }
 * }
 * ```
 *
 * @developerPreview 22.4
 */
export function injectPreloadRoute(): PreloadRouteFn {
  const runner = inject(RoutePreloadRunner);
  return (url) => runner.preload(url);
}

/**
 * Matches a URL using `recognize` and awaits lazy component loads for the matched routes.
 */
@Service()
class RoutePreloadRunner {
  private readonly router = inject(Router);
  private readonly transitions = inject(NavigationTransitions);
  private readonly stateManager = inject(StateManager);
  private readonly injector = inject(EnvironmentInjector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly configLoader = inject(RouterConfigLoader);
  private readonly urlSerializer = inject(UrlSerializer);
  private readonly urlHandlingStrategy = inject(UrlHandlingStrategy);
  private readonly options = inject(ROUTER_CONFIGURATION, {optional: true}) ?? {};
  private readonly inFlight = new Map<string, Promise<void>>();

  preload(url: string | UrlTree): Promise<void> {
    if (this.injector.destroyed) {
      return Promise.resolve();
    }
    const currentRawUrl = this.stateManager.getRawUrlTree();
    // `Router.parseUrl` never throws: like a navigation, an invalid URL is treated as `/`.
    const parsedUrl = typeof url === 'string' ? this.router.parseUrl(url) : url;
    let initialUrlTree: UrlTree;
    let key: string;
    try {
      const rawUrl = this.urlHandlingStrategy.merge(parsedUrl, currentRawUrl);
      if (!this.urlHandlingStrategy.shouldProcessUrl(rawUrl)) {
        return Promise.resolve();
      }
      initialUrlTree = this.urlHandlingStrategy.extract(rawUrl);
      key = this.urlSerializer.serialize(initialUrlTree);
    } catch (e) {
      if (typeof ngDevMode === 'undefined' || ngDevMode) {
        console.warn(`Unable to preload '${this.urlSerializer.serialize(parsedUrl)}'.`, e);
      }
      return Promise.resolve();
    }

    let promise = this.inFlight.get(key);
    if (!promise) {
      const release = this.holdInjectorCleanup();
      promise = this.run(initialUrlTree, currentRawUrl).finally(() => {
        this.inFlight.delete(key);
        release();
      });
      this.inFlight.set(key, promise);
    }
    return promise;
  }

  private holdInjectorCleanup(): () => void {
    const cleanup = this.router.injectorCleanup;
    if (!cleanup) {
      return () => {};
    }
    cleanup.preloadsInFlight++;
    return () => {
      if (
        --cleanup.preloadsInFlight === 0 &&
        cleanup.pending &&
        !this.injector.destroyed &&
        this.transitions.currentTransition === null
      ) {
        cleanup.cleanup(
          this.router.routeReuseStrategy,
          this.router.routerState,
          this.router.config,
        );
      }
    };
  }

  private async run(initialUrlTree: UrlTree, currentRawUrl: UrlTree): Promise<void> {
    const paramsInheritanceStrategy =
      this.options.paramsInheritanceStrategy ?? DEFAULT_PARAMS_INHERITANCE_STRATEGY;
    let nextUrl = initialUrlTree;

    for (let redirects = 0; !this.injector.destroyed; redirects++) {
      let urlTree = nextUrl;
      const controller = new AbortController();
      const removeDestroyListener = this.destroyRef.onDestroy(() => controller.abort());
      try {
        if (redirects > 0) {
          const rawUrl = this.urlHandlingStrategy.merge(nextUrl, currentRawUrl);
          if (!this.urlHandlingStrategy.shouldProcessUrl(rawUrl)) {
            return;
          }
          urlTree = this.urlHandlingStrategy.extract(rawUrl);
        }

        // g3-only-start
        // const componentLoadStrategy =
        //   this.options.componentLoadStrategy === 'onMatch' ? 'onMatch' : 'onRecognize';
        // g3-only-end
        // 3p-only-start
        const componentLoadStrategy = this.options.componentLoadStrategy;
        // 3p-only-end

        const recognized = await raceWithAbort(
          recognize(
            this.injector,
            this.configLoader,
            this.transitions.rootComponentType,
            this.router.config,
            urlTree,
            this.urlSerializer,
            paramsInheritanceStrategy,
            controller.signal,
            componentLoadStrategy,
          ),
          controller.signal,
        );
        if (!recognized) {
          return;
        }
        const loaders = collectComponentLoaders(recognized.state._root, this.configLoader);
        if (loaders.length > 0) {
          await raceWithAbort(Promise.all(loaders), controller.signal);
        }
        return;
      } catch (e) {
        if (controller.signal.aborted) {
          return;
        }
        if (e instanceof RedirectCommand) {
          e = redirectingNavigationError(this.urlSerializer, e);
        }
        if (isRedirectingNavigationCancelingError(e)) {
          if (redirects < MAX_ALLOWED_REDIRECTS) {
            nextUrl = e.url;
            continue;
          }
        } else if (isNavigationCancelingError(e)) {
          return;
        }
        if (typeof ngDevMode === 'undefined' || ngDevMode) {
          console.warn(`Unable to preload '${this.urlSerializer.serialize(urlTree)}'.`, e);
        }
        return;
      } finally {
        removeDestroyListener();
        controller.abort();
      }
    }
  }
}

function collectComponentLoaders(
  node: TreeNode<ActivatedRouteSnapshot>,
  configLoader: RouterConfigLoader,
): Array<Promise<unknown>> {
  const loaders: Array<Promise<unknown>> = [];
  const route = node.value.routeConfig;
  if (route?.loadComponent && !route._loadedComponent) {
    loaders.push(configLoader.loadComponent(node.value._environmentInjector, route));
  }
  for (const child of node.children) {
    loaders.push(...collectComponentLoaders(child, configLoader));
  }
  return loaders;
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.resolve(undefined);
  }
  return new Promise<T | undefined>((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => {});
      resolve(undefined);
    };
    signal.addEventListener('abort', onAbort, {once: true});
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        if (!signal.aborted) {
          reject(err);
        }
      },
    );
  });
}
