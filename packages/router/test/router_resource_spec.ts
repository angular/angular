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
  DestroyRef,
  inject,
  Injector,
  Input,
  ɵpromiseWithResolvers as promiseWithResolvers,
  resource,
  Resource,
  ResourceSnapshot,
  ResourceStatus,
  runInInjectionContext,
  signal,
  WritableResource,
} from '@angular/core';
import {rxResource} from '@angular/core/rxjs-interop';
import {TestBed} from '@angular/core/testing';
import {
  ActivatedRoute,
  ActivatedRouteSnapshot,
  BaseRouteReuseStrategy,
  DetachedRouteHandle,
  NavigationCancel,
  NavigationCancellationCode,
  NavigationEnd,
  NavigationError,
  NavigationSkipped,
  nonBlocking,
  provideRouter,
  RedirectCommand,
  ResolveStart,
  ResourceContext,
  ResourceResult,
  Route,
  Router,
  RouterFeatures,
  RouterOutlet,
  RouteReuseStrategy,
  withComponentInputBinding,
  withNavigationErrorHandler,
  withRouterConfig,
  withRouterResources,
} from '@angular/router';
import {EMPTY, Observable, of, Subject} from 'rxjs';
import {delay} from 'rxjs/operators';
import {timeout, useAutoTick} from '../../private/testing/src/utils';
import {RouterTestingHarness} from '../testing';

async function setupRouter(routes: Route[], ...features: RouterFeatures[]) {
  TestBed.configureTestingModule({
    providers: [provideRouter(routes, ...features, withRouterResources())],
  });
  const harness = await RouterTestingHarness.create();
  const router = TestBed.inject(Router);
  return {harness, router};
}

@Component({template: ''})
class TargetCmp {}

@Component({
  template: '<router-outlet></router-outlet>',
  imports: [RouterOutlet],
})
class ShellCmp {}

@Component({template: ''})
class InputBindingCmp {
  @Input() user: any;
  @Input() extra: any;
}

describe('Router resources integration', () => {
  useAutoTick();

  describe('Route Configuration and Execution', () => {
    it('should execute resources on initial navigation and expose the result', async () => {
      const loaderSpy = jasmine.createSpy('loader').and.resolveTo('loaded');

      const {harness, router} = await setupRouter([
        {
          path: 'test',
          component: TargetCmp,
          resources: () => ({
            data: nonBlocking(resource({loader: loaderSpy})),
          }),
        },
      ]);

      await harness.navigateByUrl('/test');
      await harness.fixture.whenStable();
      expect(loaderSpy).toHaveBeenCalled();

      const resourceRef = router.routerState.root.firstChild?.resources?.['data'];
      expect(resourceRef?.value()).toBe('loaded');
    });

    it('should support async resource functions returning a Promise', async () => {
      const loaderDeferred = Promise.withResolvers<string>();

      const {harness, router} = await setupRouter([
        {
          path: 'test',
          component: TargetCmp,
          resources: async () => {
            const data = nonBlocking(
              resource({
                loader: async () => loaderDeferred.promise,
              }),
            );
            await timeout(10);
            return {data};
          },
        },
      ]);

      await router.navigateByUrl('/test');

      expect(router.url).toBe('/test');

      const route = router.routerState.root.firstChild;
      const resourceRef = route?.resources?.['data'];
      expect(resourceRef).toBeDefined();
      expect(resourceRef?.isLoading()).toBe(true);
      expect(resourceRef?.value()).toBeUndefined();

      loaderDeferred.resolve('async loaded');
      await harness.fixture.whenStable();

      expect(resourceRef?.isLoading()).toBe(false);
      expect(resourceRef?.value()).toBe('async loaded');
    });

    it('should support async resource functions returning a Promise (blocking)', async () => {
      const {harness, router} = await setupRouter([
        {
          path: 'test',
          component: TargetCmp,
          resources: async () => {
            const data = resource({loader: async () => 'async loaded'});
            await timeout(10);
            return {data};
          },
        },
      ]);

      await harness.navigateByUrl('/test');

      const route = router.routerState.root.firstChild;
      const resourceRef = route?.resources?.['data'];
      expect(resourceRef).toBeDefined();
      expect(resourceRef?.value()).toBe('async loaded');
    });

    it('should await blocking resource resolution even when resources function is async', async () => {
      const loaderDeferred = Promise.withResolvers<string>();

      const {harness, router} = await setupRouter([
        {
          path: 'test',
          component: TargetCmp,
          resources: async () => {
            const data = resource({loader: () => loaderDeferred.promise});
            await timeout(10);
            return {data};
          },
        },
      ]);

      const navPromise = harness.navigateByUrl('/test');

      // 1. Wait past the async resources function delay (10ms)
      await timeout(15);
      harness.fixture.detectChanges();

      // Navigation must STILL be pending because the blocking resource loader hasn't resolved yet
      expect(router.url).not.toBe('/test');

      // 2. Now resolve the blocking resource loader
      loaderDeferred.resolve('resolved data');
      await navPromise;

      expect(router.url).toBe('/test');
      const route = router.routerState.root.firstChild;
      const resourceRef = route?.resources?.['data'];
      expect(resourceRef?.value()).toBe('resolved data');
    });

    it('should cleanly ignore resolution of async resource function if navigation was cancelled', async () => {
      const firstResources = Promise.withResolvers<void>();

      const {harness, router} = await setupRouter([
        {
          path: 'first',
          component: TargetCmp,
          resources: () => {
            const data = nonBlocking(resource({loader: async () => 'first data'}));
            return firstResources.promise.then(() => ({data}));
          },
        },
        {
          path: 'second',
          component: TargetCmp,
          resources: () => ({
            data: nonBlocking(resource({loader: async () => 'second data'})),
          }),
        },
      ]);

      // Start navigation to /first (which will block waiting on firstResourcesPromise)
      const nav1 = harness.navigateByUrl('/first');
      await timeout(10);

      // Supersede with navigation to /second
      await harness.navigateByUrl('/second');

      expect(router.url).toBe('/second');

      // Now resolve the cancelled /first resources promise
      firstResources.resolve();
      await harness.fixture.whenStable();

      // Navigation should remain on /second
      expect(router.url).toBe('/second');
    });

    it('should cleanly ignore resolution of async resource function if navigation was cancelled (blocking)', async () => {
      const firstResources = Promise.withResolvers<void>();

      const {harness, router} = await setupRouter([
        {
          path: 'first',
          component: TargetCmp,
          resources: () => {
            const data = resource({loader: async () => 'first data'});
            return firstResources.promise.then(() => ({data}));
          },
        },
        {
          path: 'second',
          component: TargetCmp,
          resources: () => ({
            data: resource({loader: async () => 'second data'}),
          }),
        },
      ]);

      // Start navigation to /first (which will block waiting on firstResourcesPromise)
      const nav1 = harness.navigateByUrl('/first');
      await timeout(10);

      // Supersede with navigation to /second
      await harness.navigateByUrl('/second');

      expect(router.url).toBe('/second');

      // Now resolve the cancelled /first resources promise
      firstResources.resolve();
      await harness.fixture.whenStable();

      // Navigation should remain on /second
      expect(router.url).toBe('/second');
    });

    it('should fail navigation when async resources function rejects', async () => {
      const {harness, router} = await setupRouter([
        {
          path: 'test',
          component: TargetCmp,
          resources: async () => {
            throw new Error('Async setup failed');
          },
        },
      ]);

      await expectAsync(harness.navigateByUrl('/test')).toBeRejectedWithError(/Async setup failed/);
      expect(router.url).not.toContain('/test');
    });

    it('should not recreate and re-execute resources on subsequent navigations to the same route', async () => {
      let callCount = 0;

      const {harness} = await setupRouter([
        {
          path: 'test/:id',
          component: TargetCmp,
          resources: (ctx) => ({
            data: nonBlocking(
              resource({
                params: () => ctx.params(),
                loader: async () => {
                  callCount++;
                  return 'loaded';
                },
              }),
            ),
          }),
        },
      ]);

      await harness.navigateByUrl('/test/1');
      expect(callCount).toBe(1);

      // Navigating to the identical URL should not trigger a refetch
      await harness.navigateByUrl('/test/1');
      expect(callCount).toBe(1);
    });

    it('should support resources on componentless routes', async () => {
      const {harness, router} = await setupRouter([
        {
          path: 'parent',
          resources: () => ({
            parentData: nonBlocking(resource({loader: async () => 'parent'})),
          }),
          children: [
            {
              path: 'componentless',
              resources: () => ({
                compData: nonBlocking(resource({loader: async () => 'comp'})),
              }),
              children: [{path: 'child', component: TargetCmp}],
            },
          ],
        },
      ]);

      await harness.navigateByUrl('/parent/componentless/child');
      await timeout(20);

      const parentRoute = router.routerState.root.firstChild!;
      const componentlessRoute = parentRoute.firstChild!;

      expect(parentRoute.resources?.['parentData']?.value()).toBe('parent');
      expect(componentlessRoute.resources?.['compData']?.value()).toBe('comp');
    });

    it('should throw an error in dev mode if resource function does not return a Resource', async () => {
      const {harness} = await setupRouter([
        {
          path: 'test',
          component: TargetCmp,
          resources: () => ({
            data: {foo: 'bar'} as unknown as Resource<unknown> &
              Pick<WritableResource<unknown>, 'reload'>,
          }),
        },
      ]);

      await expectAsync(harness.navigateByUrl('/test')).toBeRejectedWithError(
        /Invalid resource returned for key "data"/,
      );
    });
  });

  describe('Blocking vs Non-blocking Resources', () => {
    it('should resolve resources before component initialization if blocking', async () => {
      let resolverSpy = jasmine.createSpy('resolver');
      const deferred = Promise.withResolvers<string>();

      const {harness, router} = await setupRouter([
        {
          path: 'test',
          component: TargetCmp,
          resources: () => ({
            data: resource({
              loader: async () => {
                resolverSpy();
                return await deferred.promise;
              },
            }),
          }),
        },
      ]);

      let completed = false;
      const navPromise = harness.navigateByUrl('/test').then(() => {
        completed = true;
      });

      await timeout(10);
      expect(completed).toBe(false);
      expect(router.url).toBe('/');
      expect(resolverSpy).toHaveBeenCalled();

      deferred.resolve('resolved');
      await navPromise;
      expect(completed).toBe(true);
      expect(router.url).toBe('/test');
    });

    it('should cancel navigation when blocking resource yields error', async () => {
      const {harness, router} = await setupRouter([
        {
          path: 'test',
          component: TargetCmp,
          resources: () => ({
            data: resource({
              loader: () => Promise.reject('test error'),
            }),
          }),
        },
      ]);

      await harness.navigateByUrl('/test').catch(() => {});
      expect(router.url).not.toContain('/test');
    });

    it('should emit NavigationError when blocking resource rejects', async () => {
      const {harness, router} = await setupRouter([
        {
          path: 'test',
          component: TargetCmp,
          resources: () => ({
            data: resource({
              loader: () => Promise.reject('test error'),
            }),
          }),
        },
      ]);

      const error = await new Promise((resolve) => {
        router.events.subscribe((e) => {
          if (e instanceof NavigationError) resolve(e.error);
        });
        harness.navigateByUrl('/test').catch(() => {});
      });
      expect(typeof error).toBe('object');
      expect(error).toBeDefined();
    });

    it('should allow retrying a blocking route that previously threw an error', async () => {
      let shouldError = false;

      const {harness, router} = await setupRouter([
        {
          path: 'test/:id',
          component: TargetCmp,
          resources: () => ({
            data: resource({
              loader: async () => {
                if (shouldError) throw new Error('Failed');
                return '1';
              },
            }),
          }),
        },
      ]);

      // 1. Initial navigation succeeds
      await harness.navigateByUrl('/test/1');
      expect(router.url).toBe('/test/1');

      const resourceRef = router.routerState.root.firstChild?.resources?.['data'];
      expect(resourceRef?.value()).toBe('1');

      // 2. Resource encounters an error while on the route
      shouldError = true;
      resourceRef?.reload();
      await harness.fixture.whenStable();
      expect(resourceRef?.status()).toBe('error');

      // 3. Retry the identical route with same parameters using onSameUrlNavigation: 'reload'
      shouldError = false;
      await router.navigateByUrl('/test/1', {onSameUrlNavigation: 'reload'});

      expect(router.url).toBe('/test/1'); // Succeeded!
      expect(resourceRef?.status()).toBe('resolved');
      expect(resourceRef?.value()).toBe('1');
    });

    it('should block navigation when reloading an existing resource that already has a value', async () => {
      let loaderPromise = Promise.withResolvers<string>();

      const {harness, router} = await setupRouter([
        {
          path: 'test/:id',
          component: TargetCmp,
          resources: (ctx) => ({
            data: resource({
              params: () => ctx.params()['id'],
              loader: async () => loaderPromise.promise,
            }),
          }),
        },
      ]);

      // 1. Initial load
      loaderPromise.resolve('val-1');
      await harness.navigateByUrl('/test/1');
      expect(router.url).toBe('/test/1');

      const resourceRef = router.routerState.root.firstChild?.resources?.['data'] as any;
      expect(resourceRef.value()).toBe('val-1');

      // 2. Navigate to /test/2: resets loaderPromise
      loaderPromise = Promise.withResolvers<string>();
      const nav = harness.navigateByUrl('/test/2');
      await timeout();

      // Navigation is blocked on loading even though resource previously had a value
      expect(router.url).toBe('/test/1');

      loaderPromise.resolve('val-2');
      await nav;

      expect(router.url).toBe('/test/2');
      expect(resourceRef.value()).toBe('val-2');
    });

    it('should block navigation when a resource has a defaultValue until loading is complete', async () => {
      const loaderDeferred = Promise.withResolvers<string>();

      const {harness, router} = await setupRouter(
        [
          {
            path: 'test',
            component: InputBindingCmp,
            resources: () => ({
              user: resource({
                defaultValue: 'default-user',
                loader: async () => loaderDeferred.promise,
              }),
            }),
          },
        ],
        withComponentInputBinding(),
      );

      const nav = harness.navigateByUrl('/test', InputBindingCmp);
      await timeout();

      // Navigation is blocked on loading even though the resource has a defaultValue
      expect(router.url).not.toBe('/test');

      loaderDeferred.resolve('loaded-user');
      const cmp = await nav;

      expect(router.url).toBe('/test');
      expect(cmp.user).toBe('loaded-user');

      const resourceRef = router.routerState.root.firstChild?.resources?.['user'];
      expect(resourceRef?.value()).toBe('loaded-user');
      expect(resourceRef?.isLoading()).toBe(false);
    });

    it('should complete navigation and expose error for non-blocking resources', async () => {
      const {harness, router} = await setupRouter([
        {
          path: 'test',
          component: TargetCmp,
          resources: () => ({
            data: nonBlocking(
              resource({
                loader: async () => {
                  throw new Error('Non-blocking error');
                },
              }),
            ),
          }),
        },
      ]);

      // Non-blocking resource error doesn't cancel navigation
      await harness.navigateByUrl('/test');
      await harness.fixture.whenStable();

      expect(router.url).toBe('/test');
      const resourceRef = router.routerState.root.firstChild?.resources?.['data'];
      expect(resourceRef?.error()?.message).toBe('Non-blocking error');
      expect(resourceRef?.isLoading()).toBe(false);
    });

    it('should complete navigation when a resource is idle and not loading', async () => {
      const {harness, router} = await setupRouter([
        {
          path: 'search',
          component: TargetCmp,
          resources: (ctx) => ({
            data: resource({
              params: () => ctx.queryParams()['q'],
              loader: async ({params}) => `Query: ${params}`,
            }),
          }),
        },
      ]);

      // Navigate without query params -> params() is undefined -> resource is idle
      await harness.navigateByUrl('/search');

      expect(router.url).toBe('/search');
      const resourceRef = router.routerState.root.firstChild?.resources?.['data'];
      expect(resourceRef?.status()).toBe('idle');
      expect(resourceRef?.value()).toBeUndefined();
    });
  });

  describe('Integration with Router Features', () => {
    it('should work with resolvers', async () => {
      const {harness, router} = await setupRouter([
        {
          path: 'test',
          component: TargetCmp,
          resolve: {id: () => '123'},
          resources: (ctx) => ({
            data: nonBlocking(
              resource({
                params: () => ctx.data(),
                loader: async ({params}: any) => ({name: `user ${params['id']}`}),
              }),
            ),
          }),
        },
      ]);

      await harness.navigateByUrl('/test');
      const resourceRef = router.routerState.root.firstChild?.resources?.['data'] as any;

      await timeout(20);
      expect(resourceRef?.value()).toEqual({name: 'user 123'});
    });

    it('should rollback parameter state on failed navigation', async () => {
      let canActivate = true;

      const {harness, router} = await setupRouter([
        {
          path: 'test/:id',
          component: TargetCmp,
          canActivate: [
            async () => {
              await timeout(10);
              return canActivate;
            },
          ],
          resources: (ctx) => ({
            data: nonBlocking(
              resource({
                params: () => ctx.params(),
                loader: async ({params}: any) => params['id'],
              }),
            ),
          }),
        },
      ]);

      await harness.navigateByUrl('/test/1');
      await harness.fixture.whenStable();
      const resourceRef = router.routerState.root.firstChild?.resources?.['data'];
      expect(resourceRef?.value()).toBe('1');

      // Fail next navigation
      canActivate = false;
      await harness.navigateByUrl('/test/2');

      // The navigation is cancelled so the resource should retain the old value without loading flicker.
      expect(resourceRef?.value()).toBe('1');
      expect(resourceRef?.isLoading()).toBe(false);
    });

    it('should maintain frozen state on rollback when navigation fails until rollback reload completes', async () => {
      let loaderDeferred = Promise.withResolvers<string>();

      const {harness, router} = await setupRouter([
        {
          path: 'test/:id',
          component: TargetCmp,
          resources: (ctx) => ({
            data: resource({
              defaultValue: 'default-value',
              params: () => ctx.params(),
              loader: async ({params}) => {
                if (params['id'] === '2') {
                  throw new Error('Failed navigation');
                }
                return loaderDeferred.promise;
              },
            }),
          }),
        },
      ]);

      // Initial navigation to /test/1
      const nav1 = harness.navigateByUrl('/test/1');
      await timeout();
      loaderDeferred.resolve('loaded-1');
      await nav1;
      await harness.fixture.whenStable();

      const resourceRef = router.routerState.root.firstChild?.resources?.['data'] as any;
      expect(resourceRef.value()).toBe('loaded-1');
      expect(resourceRef.isLoading()).toBe(false);

      // Prepare a new deferred for the reload of id '1' when /test/2 fails and rolls back to /test/1
      loaderDeferred = Promise.withResolvers<string>();

      const nav2 = harness.navigateByUrl('/test/2').catch(() => {});
      await nav2;
      await timeout();

      // The rollback reload for /test/1 is pending (loaderDeferred is not resolved yet).
      // The resource should remain frozen: value is 'loaded-1', isLoading is false, status is 'resolved'
      expect(resourceRef.isLoading()).toBe(false);
      expect(resourceRef.value()).toBe('loaded-1');
      expect(resourceRef.status()).toBe('resolved');

      // Now resolve the rollback reload
      loaderDeferred.resolve('reloaded-1');
      await harness.fixture.whenStable();

      // After settling, resource is unfrozen and has the new value
      expect(resourceRef.isLoading()).toBe(false);
      expect(resourceRef.value()).toBe('reloaded-1');
    });

    it('should abort previous request via AbortSignal when a new navigation comes in', async () => {
      const deferred = Promise.withResolvers<{name: string}>();
      let aborted = false;

      const {harness, router} = await setupRouter([
        {
          path: 'user/:id',
          component: TargetCmp,
          resources: (ctx) => ({
            user: nonBlocking(
              resource({
                params: () => ctx.params(),
                loader: async ({params, abortSignal}: any) => {
                  abortSignal.addEventListener('abort', () => (aborted = true));
                  if (params['id'] === '1') return deferred.promise;
                  return {name: 'user 2'};
                },
              }),
            ),
          }),
        },
      ]);

      harness.navigateByUrl('/user/1');
      await timeout(10);

      await harness.navigateByUrl('/user/2');
      await harness.fixture.whenStable();
      expect(aborted).toBe(true);

      const userResource = router.routerState.root.firstChild?.resources?.['user'];
      expect(userResource?.value()).toEqual({name: 'user 2'});

      // Resolving the old promise should have no effect
      deferred.resolve({name: 'user 1'});
      await timeout(10);
      expect(userResource?.value()).toEqual({name: 'user 2'});
    });

    it('should correctly propagate parameter state when a pending navigation supersedes identically reused routes', async () => {
      const p2 = new Promise(() => {}); // never resolves
      const p3 = Promise.withResolvers<string>();

      let loadedParams: any[] = [];

      const {harness, router} = await setupRouter([
        {
          path: 'test/:id',
          component: TargetCmp,
          resources: (ctx: any) => ({
            data: resource({
              params: () => ctx.params(),
              loader: async ({params}: any) => {
                loadedParams.push(params['id']);
                if (params['id'] === '2') return p2;
                if (params['id'] === '3') return p3.promise;
                return params['id'];
              },
            }),
          }),
        },
      ]);

      await harness.navigateByUrl('/test/1');

      // Trigger nav2 and let it pend.
      harness.navigateByUrl('/test/2');
      await timeout(10);

      // Supersede with identical route (/test/2 -> /test/3)
      const nav3 = harness.navigateByUrl('/test/3');
      await timeout(10);

      expect(loadedParams).toEqual(['1', '2', '3']);

      p3.resolve('loaded-3');
      await nav3;

      const resourceRef = router.routerState.root.firstChild?.resources?.['data'];
      expect(resourceRef?.value()).toBe('loaded-3');
    });

    it('should mask loading states during multi-step Guard UrlTree redirects', async () => {
      let loader = Promise.withResolvers<string>();

      const {harness, router} = await setupRouter([
        {
          path: 'target/:id',
          component: TargetCmp,
          resources: (ctx: any) => ({
            data: resource({
              params: () => ctx.params(),
              loader: async () => loader.promise,
            }),
          }),
        },
        {
          path: 'bad-link',
          canActivate: [() => TestBed.inject(Router).createUrlTree(['/target/3'])],
          component: TargetCmp,
        },
      ]);

      // Settle initial state
      loader.resolve('1');
      await harness.navigateByUrl('/target/1');

      const resourceRef = router.routerState.root.firstChild?.resources?.['data'];
      expect(resourceRef?.value()).toBe('1');
      expect(resourceRef?.isLoading()).toBe(false);

      loader = Promise.withResolvers<string>();

      // Initiate a navigation to a link that Redirects using a UrlTree Guard.
      const nav2 = harness.navigateByUrl('/bad-link');
      await timeout(50);

      // UI is still masked looking like '1'
      expect(resourceRef?.isLoading()).toBe(false);
      expect(resourceRef?.value()).toBe('1');

      loader.resolve('3');
      await nav2;

      expect(resourceRef?.isLoading()).toBe(false);
      expect(resourceRef?.value()).toBe('3');
    });

    it('should be able to redirect from a blocking resource using a NavigationErrorHandler', async () => {
      let handleCount = 0;
      let errorRef: unknown = null;

      const {harness, router} = await setupRouter(
        [
          {
            path: 'test',
            component: TargetCmp,
            resources: () => ({
              data: resource({
                loader: async () => {
                  throw new Error('Resource failed!');
                },
              }),
            }),
          },
          {
            path: 'error',
            component: TargetCmp,
          },
        ],
        withNavigationErrorHandler((e: NavigationError) => {
          handleCount++;
          errorRef = e.error;
          return new RedirectCommand(TestBed.inject(Router).parseUrl('/error'));
        }),
      );

      await harness.navigateByUrl('/test');

      expect(router.url).toBe('/error');
      expect(handleCount).toBe(1);
      expect((errorRef as Error).message).toBe('Resource failed!');
    });

    it('should redirect when a blocking resource throws a RedirectCommand', async () => {
      const {harness, router} = await setupRouter([
        {
          path: 'test',
          component: TargetCmp,
          resources: () => ({
            data: resource({
              loader: async () => {
                throw new RedirectCommand(TestBed.inject(Router).parseUrl('/redirected'));
              },
            }),
          }),
        },
        {
          path: 'redirected',
          component: TargetCmp,
        },
      ]);

      await harness.navigateByUrl('/test');

      expect(router.url).toBe('/redirected');
    });
  });

  describe('rxResource Integration', () => {
    it('should successfully wrap and await an rxResource', async () => {
      let sourceRes: Resource<string | undefined> | undefined;
      const {harness, router} = await setupRouter([
        {
          path: 'rx/:id',
          component: TargetCmp,
          resources: (ctx) => {
            const data = rxResource({
              params: () => ctx.params(),
              stream: ({params}: any) => of(`rx loaded ${params['id']}`).pipe(delay(10)),
            });
            sourceRes = data;
            return {data};
          },
        },
      ]);

      const nav = harness.navigateByUrl('/rx/123');
      await timeout(5);

      // Pending route has not activated yet, so router.routerState.root.firstChild must remain null
      // and targetRouterState must not be set on currentNavigation until resources complete.
      expect(router.routerState.root.firstChild).toBeNull();
      expect((router.currentNavigation() as any)?.targetRouterState).toBeUndefined();
      expect(sourceRes?.isLoading()).toBe(true);
      expect(sourceRes?.value()).toBeUndefined();

      await nav;

      const resourceRef = router.routerState.root.firstChild?.resources?.['data'];
      expect(resourceRef?.isLoading()).toBe(false);
      expect(resourceRef?.value()).toBe('rx loaded 123');
    });

    it('should remain blocked when a resource emits a value while remaining in loading state until loading completes', async () => {
      const valueSignal = signal<string | undefined>(undefined);
      const statusSignal = signal<ResourceStatus>('loading');
      const isLoadingSignal = signal<boolean>(true);
      const hasValueSignal = signal<boolean>(false);

      const customResource: Resource<string | undefined> & {reload(): boolean} = {
        value: valueSignal.asReadonly(),
        status: statusSignal.asReadonly(),
        isLoading: isLoadingSignal.asReadonly(),
        hasValue(): this is Resource<string> {
          return hasValueSignal();
        },
        error: signal<Error | undefined>(undefined).asReadonly(),
        snapshot: computed<ResourceSnapshot<string | undefined>>(() => ({
          status: statusSignal() as 'loading' | 'resolved',
          value: valueSignal(),
        })),
        reload: () => false,
      };

      const {harness, router} = await setupRouter([
        {
          path: 'stream',
          component: TargetCmp,
          resources: () => ({
            data: customResource,
          }),
        },
      ]);

      const nav = harness.navigateByUrl('/stream');
      await timeout();

      // Navigation should be pending because customResource is in loading state
      expect(router.url).not.toBe('/stream');

      // Custom resource emits a value while retaining isLoading() === true and status 'loading'
      valueSignal.set('streamed-1');
      hasValueSignal.set(true);
      await timeout();

      // Navigation should still be blocked because loading state is true
      expect(router.url).not.toBe('/stream');

      // Resource finishes loading
      statusSignal.set('resolved');
      isLoadingSignal.set(false);
      await nav;

      expect(router.url).toBe('/stream');
      const resourceRef = router.routerState.root.firstChild?.resources?.['data'];
      expect(resourceRef?.value()).toBe('streamed-1');
      expect(resourceRef?.isLoading()).toBe(false);
    });

    describe('dependent resources', () => {
      it('should support resources depending on each other on the same route', async () => {
        const {promise: userPromise, resolve: resolveUser} = Promise.withResolvers<{
          id: string;
          teamId: string;
        }>();

        const {harness, router} = await setupRouter([
          {
            path: 'user-team',
            component: TargetCmp,
            resources: () => {
              const user = resource({
                loader: () => userPromise,
              });
              const team = resource({
                params: ({chain}) => chain(user)?.teamId,
                loader: async ({params: teamId}) => ({id: teamId, name: 'Angular Team'}),
              });
              return {user, team};
            },
          },
        ]);

        const nav = harness.navigateByUrl('/user-team');
        await timeout();

        // Navigation is blocked because user is loading and team depends on user
        expect(router.url).not.toBe('/user-team');

        // Resolve user
        resolveUser({id: 'u1', teamId: 't42'});
        await nav;

        expect(router.url).toBe('/user-team');
        const resources = router.routerState.root.firstChild?.resources;
        expect(resources?.['user']?.value()).toEqual({id: 'u1', teamId: 't42'});
        expect(resources?.['team']?.value()).toEqual({id: 't42', name: 'Angular Team'});
      });

      it('should support child route resource depending on shared signal updated by parent resource', async () => {
        const {promise: parentPromise, resolve: resolveParent} = Promise.withResolvers<any>();
        const {promise: childPromise, resolve: resolveChild} = Promise.withResolvers<any>();

        const sharedUserSignal = signal<any>(undefined);

        const {harness, router} = await setupRouter([
          {
            path: 'user/:id',
            component: TargetCmp,
            resources: () => ({
              user: resource({
                loader: async () => {
                  const user = await parentPromise;
                  sharedUserSignal.set(user);
                  return user;
                },
              }),
            }),
            children: [
              {
                path: 'details',
                component: TargetCmp,
                resources: () => ({
                  details: resource({
                    params: () => sharedUserSignal()?.role,
                    loader: async ({params: role}) => {
                      if (!role) {
                        return new Promise(() => {});
                      }
                      return childPromise;
                    },
                  }),
                }),
              },
            ],
          },
        ]);

        const nav = harness.navigateByUrl('/user/1/details');
        await timeout();

        // Navigation is blocked
        expect(router.url).not.toBe('/user/1/details');

        // Resolve parent
        resolveParent({id: '1', role: 'admin'});
        await timeout();

        // Still blocked on child
        expect(router.url).not.toBe('/user/1/details');

        // Resolve child
        resolveChild({role: 'admin', permissions: ['read', 'write']});
        await nav;

        expect(router.url).toBe('/user/1/details');
        const parentRoute = router.routerState.root.firstChild!;
        const childRoute = parentRoute.firstChild!;
        expect(parentRoute.resources!['user'].value()).toEqual({id: '1', role: 'admin'});
        expect(childRoute.resources!['details'].value()).toEqual({
          role: 'admin',
          permissions: ['read', 'write'],
        });
      });

      it('should handle parallel dependent resources where parent setup takes longer than child', async () => {
        const parentSetupDeferred = promiseWithResolvers<void>();
        const parentLoaderDeferred = promiseWithResolvers<{id: string; role: string}>();
        const childLoaderDeferred = promiseWithResolvers<string[]>();

        const {harness, router} = await setupRouter([
          {
            path: 'user',
            resources: async () => {
              const injector = inject(Injector);
              // Parent setup is async and delayed
              await parentSetupDeferred.promise;
              return runInInjectionContext(injector, () => ({
                user: resource({
                  loader: () => parentLoaderDeferred.promise,
                }),
              }));
            },
            children: [
              {
                path: 'roles',
                component: TargetCmp,
                resources: (ctx) => ({
                  roles: resource({
                    params: ({chain}) => (chain(ctx.resources()['user']) as any).role,
                    loader: async () => {
                      return childLoaderDeferred.promise;
                    },
                  }),
                }),
              },
            ],
          },
        ]);

        const nav = harness.navigateByUrl('/user/roles');
        await timeout(10);

        // Navigation is blocked: parent setup hasn't finished yet
        expect(router.url).not.toBe('/user/roles');

        // 1. Resolve parent setup function
        parentSetupDeferred.resolve();
        await timeout(10);

        // Navigation is still blocked: parent loader is running
        expect(router.url).not.toBe('/user/roles');

        // 2. Resolve parent loader
        parentLoaderDeferred.resolve({id: '123', role: 'admin'});
        await timeout(10);

        // Navigation is still blocked: child loader received role='admin' and is now running
        expect(router.url).not.toBe('/user/roles');

        // 3. Resolve child loader
        childLoaderDeferred.resolve(['read', 'write', 'admin']);
        await nav;

        expect(router.url).toBe('/user/roles');
        const parentRoute = router.routerState.root.firstChild!;
        const childRoute = parentRoute.firstChild!;

        expect(parentRoute.resources!['user'].value()).toEqual({id: '123', role: 'admin'});
        expect(childRoute.resources!['user'].value()).toEqual({id: '123', role: 'admin'});
        expect(childRoute.resources!['roles'].value()).toEqual(['read', 'write', 'admin']);
      });

      it('should reload dependent child resources and mask UI state when parent route parameters change', async () => {
        let parentDeferred = promiseWithResolvers<{id: string; role: string}>();
        let childDeferred = promiseWithResolvers<string>();

        const {harness, router} = await setupRouter([
          {
            path: 'user/:id',
            resources: (ctx) => ({
              user: resource({
                params: () => ctx.params()['id'],
                loader: () => parentDeferred.promise,
              }),
            }),
            children: [
              {
                path: 'details',
                component: TargetCmp,
                resources: (ctx) => ({
                  details: resource({
                    params: ({chain}) => (chain(ctx.resources()['user']) as any).role,
                    loader: () => childDeferred.promise,
                  }),
                }),
              },
            ],
          },
        ]);

        // 1. Initial navigation to /user/1/details
        parentDeferred.resolve({id: '1', role: 'viewer'});
        childDeferred.resolve('viewer-details');
        await harness.navigateByUrl('/user/1/details');

        const childRoute = router.routerState.root.firstChild!.firstChild!;
        expect(childRoute.resources!['user'].value()).toEqual({id: '1', role: 'viewer'});
        expect(childRoute.resources!['details'].value()).toBe('viewer-details');

        // 2. Navigate to /user/2/details (reusing both parent and child routes)
        parentDeferred = promiseWithResolvers<{id: string; role: string}>();
        childDeferred = promiseWithResolvers<string>();
        const nav2 = harness.navigateByUrl('/user/2/details');
        await timeout(10);

        // Navigation is blocked and UI resources remain frozen at /user/1/details values
        expect(router.url).toBe('/user/1/details');
        expect(childRoute.resources!['user'].value()).toEqual({id: '1', role: 'viewer'});
        expect(childRoute.resources!['details'].value()).toBe('viewer-details');

        // 3. Resolve parent resource for id='2'; navigation must remain blocked until dependent child resource resolves
        parentDeferred.resolve({id: '2', role: 'admin'});
        await timeout(10);

        expect(router.url).toBe('/user/1/details');
        expect(childRoute.resources!['user'].value()).toEqual({id: '1', role: 'viewer'});
        expect(childRoute.resources!['details'].value()).toBe('viewer-details');

        // 4. Resolve dependent child resource for role='admin'
        childDeferred.resolve('admin-details');
        await nav2;

        expect(router.url).toBe('/user/2/details');
        expect(childRoute.resources!['user'].value()).toEqual({id: '2', role: 'admin'});
        expect(childRoute.resources!['details'].value()).toBe('admin-details');
      });

      it('should not block a child resource created before await in an async child setup from reading an already-resolved parent resource', async () => {
        const childSetupDeferred = promiseWithResolvers<void>();
        let childLoaderStartedWithRole: string | undefined;

        const {harness, router} = await setupRouter([
          {
            path: 'user',
            resources: () => ({
              user: resource({
                loader: async () => ({id: '1', role: 'editor'}),
              }),
            }),
            children: [
              {
                path: 'details',
                component: TargetCmp,
                resources: async (ctx) => {
                  const details = resource({
                    params: ({chain}) => (chain(ctx.resources()['user']) as any).role,
                    loader: async ({params: role}) => {
                      childLoaderStartedWithRole = role;
                      return `details-for-${role}`;
                    },
                  });
                  // Child setup remains suspended after creating `details`
                  await childSetupDeferred.promise;
                  return {details};
                },
              },
            ],
          },
        ]);

        const nav = harness.navigateByUrl('/user/details');
        await timeout(10);

        expect(childLoaderStartedWithRole).toBe('editor');
        expect(router.url).not.toBe('/user/details');

        childSetupDeferred.resolve();
        await nav;

        expect(router.url).toBe('/user/details');
        const childRoute = router.routerState.root.firstChild!.firstChild!;
        expect(childRoute.resources!['details'].value()).toBe('details-for-editor');
      });

      it('should propagate loading state through an intermediate computed() when grandparent setup is async across a middle route without resources', async () => {
        const grandparentSetupDeferred = promiseWithResolvers<void>();
        const grandparentLoaderDeferred = promiseWithResolvers<{orgId: string}>();

        const {harness, router} = await setupRouter([
          {
            path: 'org',
            resources: async () => {
              const injector = inject(Injector);
              await grandparentSetupDeferred.promise;
              return runInInjectionContext(injector, () => ({
                org: resource({
                  loader: () => grandparentLoaderDeferred.promise,
                }),
              }));
            },
            children: [
              {
                // Middle route without its own resources
                path: 'team',
                children: [
                  {
                    path: 'members',
                    component: TargetCmp,
                    resources: (ctx) => {
                      // Intermediate computed derived from ctx.resources()
                      const orgResource = computed(() => ctx.resources()['org']);
                      return {
                        members: resource({
                          params: ({chain}) => (chain(orgResource()) as any).orgId,
                          loader: async ({params: orgId}) => [`member-of-${orgId}`],
                        }),
                      };
                    },
                  },
                ],
              },
            ],
          },
        ]);

        const nav = harness.navigateByUrl('/org/team/members');
        await timeout(10);

        expect(router.url).not.toBe('/org/team/members');

        grandparentSetupDeferred.resolve();
        await timeout(10);
        expect(router.url).not.toBe('/org/team/members');

        grandparentLoaderDeferred.resolve({orgId: 'ng-org'});
        await nav;

        expect(router.url).toBe('/org/team/members');
        const grandchildRoute = router.routerState.root.firstChild!.firstChild!.firstChild!;
        expect(grandchildRoute.resources!['org'].value()).toEqual({orgId: 'ng-org'});
        expect(grandchildRoute.resources!['members'].value()).toEqual(['member-of-ng-org']);
      });
    });

    describe('Resource inheritance', () => {
      it('should inherit resources from parent routes to child routes', async () => {
        const {harness, router} = await setupRouter([
          {
            path: 'parent',
            resources: () => ({
              parentData: resource({loader: async () => 'parent-value'}),
            }),
            children: [
              {
                path: 'child',
                component: TargetCmp,
                resources: () => ({
                  childData: resource({loader: async () => 'child-value'}),
                }),
              },
            ],
          },
        ]);

        await harness.navigateByUrl('/parent/child');

        const parentRoute = router.routerState.root.firstChild!;
        const childRoute = parentRoute.firstChild!;

        expect(parentRoute.resources!['parentData'].value()).toBe('parent-value');
        expect(parentRoute.resources!['childData']).toBeUndefined();

        expect(childRoute.resources!['parentData'].value()).toBe('parent-value');
        expect(childRoute.resources!['childData'].value()).toBe('child-value');
        expect(childRoute.snapshot.resources!['parentData'].value()).toBe('parent-value');
        expect(childRoute.snapshot.resources!['childData'].value()).toBe('child-value');
      });

      it('should inherit resources to child routes without own resources config', async () => {
        const {harness, router} = await setupRouter([
          {
            path: 'parent',
            resources: () => ({
              parentData: resource({loader: async () => 'parent-value'}),
            }),
            children: [
              {
                path: 'child',
                component: TargetCmp,
              },
            ],
          },
        ]);

        await harness.navigateByUrl('/parent/child');

        const parentRoute = router.routerState.root.firstChild!;
        const childRoute = parentRoute.firstChild!;

        expect(childRoute.resources!['parentData'].value()).toBe('parent-value');
        expect(childRoute.snapshot.resources!['parentData'].value()).toBe('parent-value');
      });

      it('should allow child resources to override inherited parent resources with the same key', async () => {
        const {harness, router} = await setupRouter([
          {
            path: 'parent',
            resources: () => ({
              shared: resource({loader: async () => 'parent-shared'}),
              onlyParent: resource({loader: async () => 'parent-only'}),
            }),
            children: [
              {
                path: 'child',
                resources: () => ({
                  shared: resource({loader: async () => 'child-shared'}),
                }),
                children: [
                  {
                    path: 'grandchild',
                    component: TargetCmp,
                    resources: (ctx) => ({
                      summary: resource({
                        params: ({chain}) =>
                          `${chain(ctx.resources()['shared'])}:${chain(ctx.resources()['onlyParent'])}`,
                        loader: async ({params}) => params,
                      }),
                    }),
                  },
                ],
              },
            ],
          },
        ]);

        await harness.navigateByUrl('/parent/child/grandchild');

        const parentRoute = router.routerState.root.firstChild!;
        const childRoute = parentRoute.firstChild!;
        const grandchildRoute = childRoute.firstChild!;

        expect(parentRoute.resources!['shared'].value()).toBe('parent-shared');
        expect(childRoute.resources!['shared'].value()).toBe('child-shared');
        expect(grandchildRoute.resources!['shared'].value()).toBe('child-shared');
        expect(grandchildRoute.resources!['onlyParent'].value()).toBe('parent-only');
        expect(grandchildRoute.resources!['summary'].value()).toBe('child-shared:parent-only');
      });

      it('should always inherit resources from parent routes regardless of paramsInheritanceStrategy emptyOnly', async () => {
        const {harness, router} = await setupRouter(
          [
            {
              path: 'parent',
              component: TargetCmp,
              resources: () => ({
                data: resource({loader: async () => 'parent-data'}),
              }),
              children: [
                {
                  path: 'non-empty-child',
                  component: TargetCmp,
                },
                {
                  path: '',
                  component: TargetCmp,
                },
              ],
            },
            {
              path: 'componentless',
              resources: () => ({
                data: resource({loader: async () => 'comp-data'}),
              }),
              children: [
                {
                  path: 'sub',
                  component: TargetCmp,
                },
              ],
            },
          ],
          withRouterConfig({paramsInheritanceStrategy: 'emptyOnly'}),
        );

        // 1. Non-empty path child of a component route STILL inherits resources
        await harness.navigateByUrl('/parent/non-empty-child');
        const parentRoute = router.routerState.root.firstChild!;
        const nonEmptyChild = parentRoute.firstChild!;
        expect(nonEmptyChild.resources!['data'].value()).toBe('parent-data');

        // 2. Empty path child inherits resources
        await harness.navigateByUrl('/parent');
        const emptyChild = parentRoute.firstChild!;
        expect(emptyChild.resources!['data'].value()).toBe('parent-data');

        // 3. Child of componentless route inherits resources
        await harness.navigateByUrl('/componentless/sub');
        const compRoute = router.routerState.root.firstChild!;
        const subRoute = compRoute.firstChild!;
        expect(subRoute.resources!['data'].value()).toBe('comp-data');
      });

      it('should leave resources undefined on routes that do not configure or inherit resources', async () => {
        const {harness, router} = await setupRouter([
          {
            path: 'no-resources',
            component: TargetCmp,
          },
        ]);

        await harness.navigateByUrl('/no-resources');

        const route = router.routerState.root.firstChild!;
        expect(route.resources).toBeUndefined();
        expect(route.snapshot.resources).toBeUndefined();
      });

      it('should bind inherited blocking and non-blocking resources to component inputs', async () => {
        const {harness} = await setupRouter(
          [
            {
              path: 'parent',
              resources: () => ({
                user: resource({loader: async () => ({name: 'Alice'})}),
                extra: nonBlocking(resource({loader: async () => 'extra-info'})),
              }),
              children: [
                {
                  path: 'child',
                  component: InputBindingCmp,
                },
              ],
            },
          ],
          withComponentInputBinding(),
        );

        const cmpInstance = await harness.navigateByUrl('/parent/child', InputBindingCmp);

        // Blocking resource binds unwrapped value directly
        expect(cmpInstance.user).toEqual({name: 'Alice'});
        // Non-blocking resource binds Resource instance
        expect(cmpInstance.extra.value()).toBe('extra-info');
      });
    });

    describe('Inherited resource edge cases', () => {
      it('should fail the navigation when a blocking descendant chains off a non-blocking ancestor resource that errors', async () => {
        const {harness, router} = await setupRouter([
          {
            path: 'user',
            resources: () => ({
              user: nonBlocking(
                resource({
                  loader: async () => {
                    throw new Error('user fetch failed');
                  },
                }),
              ),
            }),
            children: [
              {
                path: 'orders',
                component: TargetCmp,
                resources: (ctx) => ({
                  orders: resource({
                    params: ({chain}) => (chain(ctx.resources()['user']) as {id: string}).id,
                    loader: async () => ['order-1'],
                  }),
                }),
              },
            ],
          },
        ]);

        await expectAsync(harness.navigateByUrl('/user/orders')).toBeRejected();
        expect(router.url).not.toBe('/user/orders');
      });

      it('should still block navigation on a blocking descendant chained off a non-blocking ancestor', async () => {
        const ancestorLoader = promiseWithResolvers<{role: string}>();

        const {harness, router} = await setupRouter([
          {
            path: 'user',
            resources: () => ({
              user: nonBlocking(resource({loader: () => ancestorLoader.promise})),
            }),
            children: [
              {
                path: 'perms',
                component: TargetCmp,
                resources: (ctx) => ({
                  perms: resource({
                    params: ({chain}) => (chain(ctx.resources()['user']) as {role: string}).role,
                    loader: async ({params}) => `perms-for-${params}`,
                  }),
                }),
              },
            ],
          },
        ]);

        const nav = harness.navigateByUrl('/user/perms');
        await timeout(10);

        expect(router.url).not.toBe('/user/perms');

        ancestorLoader.resolve({role: 'admin'});
        await nav;

        expect(router.url).toBe('/user/perms');
        const childRoute = router.routerState.root.firstChild!.firstChild!;
        expect(childRoute.resources!['perms'].value()).toBe('perms-for-admin');
      });

      it('should fail the navigation when ctx.resources() is read outside a params function while an ancestor is still resolving', async () => {
        const {harness, router} = await setupRouter([
          {
            path: 'user',
            resources: async () => {
              const injector = inject(Injector);
              await Promise.resolve();
              return runInInjectionContext(injector, () => ({
                user: resource({loader: async () => ({id: '1'})}),
              }));
            },
            children: [
              {
                path: 'orders',
                component: TargetCmp,
                resources: (ctx) => {
                  const user = ctx.resources()['user'];
                  return {
                    orders: resource({
                      params: () => user.value(),
                      loader: async () => ['order-1'],
                    }),
                  };
                },
              },
            ],
          },
        ]);

        await expectAsync(harness.navigateByUrl('/user/orders')).toBeRejected();
        expect(router.url).not.toBe('/user/orders');
      });

      it('should inherit parent resources into every named outlet sibling', async () => {
        const {harness, router} = await setupRouter([
          {
            path: 'parent',
            resources: () => ({
              shared: resource({loader: async () => 'shared-value'}),
            }),
            children: [
              {path: 'primary', component: TargetCmp},
              {path: 'aux', outlet: 'side', component: TargetCmp},
            ],
          },
        ]);

        await harness.navigateByUrl('/parent/(primary//side:aux)');

        const parentRoute = router.routerState.root.firstChild!;
        expect(parentRoute.children.length).toBe(2);
        for (const child of parentRoute.children) {
          expect(child.resources!['shared'].value()).toBe('shared-value');
        }
      });

      it('should provide an empty object from ctx.resources() when no ancestor configures resources', async () => {
        let observedResources: ResourceResult | undefined;

        const {harness, router} = await setupRouter([
          {
            path: 'top',
            component: TargetCmp,
            resources: (ctx) => ({
              data: resource({
                params: () => {
                  observedResources = ctx.resources();
                  return 'ok';
                },
                loader: async ({params}) => params,
              }),
            }),
          },
        ]);

        await harness.navigateByUrl('/top');

        expect(observedResources).toEqual({});
        expect(router.routerState.root.firstChild!.resources!['data'].value()).toBe('ok');
      });

      it('should chain off an already-resolved parent resource when navigating to a newly activated sibling child route', async () => {
        let parentLoadCount = 0;

        const {harness, router} = await setupRouter([
          {
            path: 'user/:id',
            resources: (ctx) => {
              const id = computed(() => ctx.params()['id']);
              return {
                user: resource({
                  params: id,
                  loader: async ({params: id}) => {
                    parentLoadCount++;
                    return {id, role: 'maintainer'};
                  },
                }),
              };
            },
            children: [
              {
                path: 'overview',
                component: TargetCmp,
              },
              {
                path: 'orders',
                component: TargetCmp,
                resources: (ctx) => ({
                  orders: resource({
                    params: ({chain}) => (chain(ctx.resources()['user']) as {role: string}).role,
                    loader: async ({params: role}) => [`orders-for-${role}`],
                  }),
                }),
              },
            ],
          },
        ]);

        await harness.navigateByUrl('/user/1/overview');
        const parentRoute = router.routerState.root.firstChild!;
        expect(parentLoadCount).toBe(1);
        expect(parentRoute.firstChild!.resources!['user'].value()).toEqual({
          id: '1',
          role: 'maintainer',
        });

        await harness.navigateByUrl('/user/1/orders');
        expect(router.routerState.root.firstChild).toBe(parentRoute);
        expect(parentLoadCount).toBe(1);

        const ordersRoute = parentRoute.firstChild!;
        expect(ordersRoute.resources!['user'].value()).toEqual({id: '1', role: 'maintainer'});
        expect(ordersRoute.resources!['orders'].value()).toEqual(['orders-for-maintainer']);
      });

      it('should maintain stable ActivatedRoute.resources reference across route reuse while updating underlying signals', async () => {
        let userDeferred = promiseWithResolvers<{id: string; role: string}>();

        const {harness, router} = await setupRouter([
          {
            path: 'user/:id',
            component: TargetCmp,
            resources: (ctx) => ({
              user: resource({
                params: () => ctx.params()['id'],
                loader: () => userDeferred.promise,
              }),
            }),
            children: [
              {
                path: 'details',
                component: TargetCmp,
                resources: (ctx) => ({
                  details: resource({
                    params: ({chain}) => (chain(ctx.resources()['user']) as any).role,
                    loader: async ({params: role}) => `${role}-details`,
                  }),
                }),
              },
            ],
          },
        ]);

        // 1. Initial navigation to /user/1/details
        userDeferred.resolve({id: '1', role: 'admin'});
        await harness.navigateByUrl('/user/1/details');

        const parentRoute = router.routerState.root.firstChild!;
        const childRoute = parentRoute.firstChild!;

        const initialParentResources = parentRoute.resources;
        const initialChildResources = childRoute.resources;
        const initialUserResource = childRoute.resources!['user'];
        const initialDetailsResource = childRoute.resources!['details'];

        expect(initialUserResource.value()).toEqual({id: '1', role: 'admin'});
        expect(initialDetailsResource.value()).toBe('admin-details');

        // 2. Re-navigate to /user/2/details (reusing both parent and child routes)
        userDeferred = promiseWithResolvers<{id: string; role: string}>();
        const nav = harness.navigateByUrl('/user/2/details');
        userDeferred.resolve({id: '2', role: 'viewer'});
        await nav;

        expect(router.url).toBe('/user/2/details');

        // Verify that ActivatedRoute.resources dictionary reference is strictly preserved
        expect(parentRoute.resources).toBe(initialParentResources);
        expect(childRoute.resources).toBe(initialChildResources);

        // Verify that the Resource instances inside the dictionary are identical references
        expect(childRoute.resources!['user']).toBe(initialUserResource);
        expect(childRoute.resources!['details']).toBe(initialDetailsResource);

        // Verify that the underlying resource signals updated reactively in-place
        expect(childRoute.resources!['user'].value()).toEqual({id: '2', role: 'viewer'});
        expect(childRoute.resources!['details'].value()).toBe('viewer-details');

        // Verify that any component or consumer that captured the dictionary initially sees the updates
        expect(initialChildResources!['user'].value()).toEqual({id: '2', role: 'viewer'});
        expect(initialChildResources!['details'].value()).toBe('viewer-details');
      });

      it('should maintain reactivity in reused components that capture ActivatedRoute.resources at initialization', async () => {
        let fetchCount = 0;

        @Component({
          template: `
            <span id="captured-dict">{{ resources?.['user']?.value() }}</span>
            <span id="captured-res">{{ userResource?.value() }}</span>
            <span id="computed-val">{{ userName() }}</span>
          `,
        })
        class ReusedProfileCmp {
          readonly route = inject(ActivatedRoute);

          // Component captures dictionary reference at construction time
          readonly resources = this.route.resources;

          // Component captures specific Resource instance reference at construction time
          readonly userResource = this.route.resources?.['user'];

          // Component defines a computed reading through this.route.resources.
          // Because ActivatedRoute.resources is a plain property (not a Signal), accessing
          // route.resources does not register a reactive dependency; the computed only tracks
          // the underlying Resource's signals. If the dictionary or Resource reference were swapped,
          // the computed would not update.
          readonly userName = computed(() => this.route.resources?.['user']?.value());
        }

        const {harness} = await setupRouter([
          {
            path: 'user/:id',
            component: ReusedProfileCmp,
            resources: (ctx) => ({
              user: resource({
                params: () => ctx.params()['id'],
                loader: async ({params: id}) => {
                  fetchCount++;
                  return `User #${id}`;
                },
              }),
            }),
          },
        ]);

        // 1. Initial navigation to /user/1
        const cmp1 = await harness.navigateByUrl('/user/1', ReusedProfileCmp);
        await harness.fixture.whenStable();

        expect(fetchCount).toBe(1);
        expect(cmp1.userResource?.value()).toBe('User #1');
        expect(cmp1.resources?.['user']?.value()).toBe('User #1');
        expect(cmp1.userName()).toBe('User #1');

        const el = harness.fixture.nativeElement;
        expect(el.querySelector('#captured-dict').textContent).toBe('User #1');
        expect(el.querySelector('#captured-res').textContent).toBe('User #1');
        expect(el.querySelector('#computed-val').textContent).toBe('User #1');

        // 2. Navigate to /user/2 (reusing the route and the component instance)
        const cmp2 = await harness.navigateByUrl('/user/2', ReusedProfileCmp);
        expect(cmp2).toBe(cmp1);
        await harness.fixture.whenStable();

        expect(fetchCount).toBe(2);

        // Verify that the component's captured dictionary reference is strictly identical
        // to the active route's resources property (no re-assignment or orphaned reference)
        expect(cmp1.resources).toBe(cmp1.route.resources);
        expect(cmp1.userResource).toBe(cmp1.route.resources?.['user']);

        // Verify that the captured references and computed successfully reflected the update
        expect(cmp1.userResource?.value()).toBe('User #2');
        expect(cmp1.resources?.['user']?.value()).toBe('User #2');
        expect(cmp1.userName()).toBe('User #2');

        // Verify the rendered DOM output updated via change detection
        expect(el.querySelector('#captured-dict').textContent).toBe('User #2');
        expect(el.querySelector('#captured-res').textContent).toBe('User #2');
        expect(el.querySelector('#computed-val').textContent).toBe('User #2');
      });
    });

    describe('Resource reloading', () => {
      it('should expose reload() on ActivatedRoute.resources without requiring a cast', async () => {
        let fetchCount = 0;
        @Component({
          template: '<p>{{ userResource?.value() }}</p>',
        })
        class UserProfileCmp {
          userResource = inject(ActivatedRoute).resources?.['user'];

          refreshUser(): boolean | undefined {
            return this.userResource?.reload();
          }
        }

        const {harness} = await setupRouter([
          {
            path: 'user',
            component: UserProfileCmp,
            resources: () => ({
              user: resource({
                loader: async () => `User #${++fetchCount}`,
              }),
            }),
          },
        ]);

        const instance = await harness.navigateByUrl('/user', UserProfileCmp);

        expect(fetchCount).toBe(1);
        expect(instance.userResource?.value()).toBe('User #1');

        const reloaded = instance.refreshUser();
        expect(reloaded).toBe(true);
        await timeout();

        expect(fetchCount).toBe(2);
        expect(instance.userResource?.value()).toBe('User #2');
      });

      it('should return false from reload() when the underlying resource does not support reload', async () => {
        const customResource: Resource<string> = {
          value: signal('static').asReadonly(),
          status: signal<ResourceStatus>('resolved').asReadonly(),
          isLoading: signal(false).asReadonly(),
          hasValue(): this is Resource<string> {
            return true;
          },
          error: signal<Error | undefined>(undefined).asReadonly(),
          snapshot: signal<ResourceSnapshot<string>>({
            status: 'resolved',
            value: 'static',
          }),
        };

        const {harness, router} = await setupRouter([
          {
            path: 'custom',
            component: TargetCmp,
            resources: () =>
              ({
                custom: customResource,
              }) as unknown as ResourceResult,
          },
        ]);

        await harness.navigateByUrl('/custom');

        const route = router.routerState.root.firstChild!;
        expect(route.resources?.['custom']?.reload()).toBe(false);
        expect(route.resources?.['custom']?.value()).toBe('static');
      });
    });

    describe('Parallel loadComponent and resources', () => {
      it('should start resources in parallel with loadComponent without waiting for component to load', async () => {
        const componentDeferred = Promise.withResolvers<any>();
        const resourceDeferred = Promise.withResolvers<string>();
        const events: string[] = [];

        @Component({template: 'lazy loaded'})
        class LazyTargetCmp {}

        const {harness, router} = await setupRouter([
          {
            path: 'lazy',
            loadComponent: () => {
              events.push('loadComponent:start');
              return componentDeferred.promise.then((cmp) => {
                events.push('loadComponent:end');
                return cmp;
              });
            },
            resources: () => ({
              data: resource({
                loader: () => {
                  events.push('resources:start');
                  return resourceDeferred.promise.then((val) => {
                    events.push('resources:end');
                    return val;
                  });
                },
              }),
            }),
          },
        ]);

        const navPromise = harness.navigateByUrl('/lazy');
        await timeout();
        harness.fixture.detectChanges();

        // Both loadComponent and resources should have started before either finishes
        expect(events).toEqual(['loadComponent:start', 'resources:start']);
        expect(router.url).not.toBe('/lazy');

        // Resolve resource first — navigation should still wait for loadComponent
        resourceDeferred.resolve('resource data');
        await timeout();
        expect(events).toContain('resources:end');
        expect(router.url).not.toBe('/lazy');

        // Now resolve loadComponent — navigation should complete
        componentDeferred.resolve(LazyTargetCmp);
        await navPromise;

        expect(router.url).toBe('/lazy');
        expect(harness.routeNativeElement?.textContent).toBe('lazy loaded');
        const route = router.routerState.root.firstChild!;
        expect(route.component).toBe(LazyTargetCmp);
        expect(route.resources?.['data'].value()).toBe('resource data');
      });

      it('should wait for blocking resources when loadComponent finishes first', async () => {
        const componentDeferred = Promise.withResolvers<any>();
        const resourceDeferred = Promise.withResolvers<string>();

        @Component({template: 'lazy loaded'})
        class LazyTargetCmp {}

        const {harness, router} = await setupRouter([
          {
            path: 'lazy',
            loadComponent: () => componentDeferred.promise,
            resources: () => ({
              data: resource({
                loader: () => resourceDeferred.promise,
              }),
            }),
          },
        ]);

        const navPromise = harness.navigateByUrl('/lazy');
        await timeout();

        // Resolve loadComponent first — navigation should still wait for blocking resource
        componentDeferred.resolve(LazyTargetCmp);
        await timeout();
        expect(router.url).not.toBe('/lazy');

        // Now resolve resource — navigation should complete
        resourceDeferred.resolve('resource data');
        await navPromise;

        expect(router.url).toBe('/lazy');
        expect(harness.routeNativeElement?.textContent).toBe('lazy loaded');
        expect(router.routerState.root.firstChild?.resources?.['data'].value()).toBe(
          'resource data',
        );
      });

      it('should bind blocking resource inputs when loadComponent and resources run in parallel', async () => {
        const componentDeferred = Promise.withResolvers<any>();
        const resourceDeferred = Promise.withResolvers<string>();

        const {harness} = await setupRouter(
          [
            {
              path: 'lazy-input',
              loadComponent: () => componentDeferred.promise,
              resources: () => ({
                user: resource({
                  loader: () => resourceDeferred.promise,
                }),
              }),
            },
          ],
          withComponentInputBinding(),
        );

        const navPromise = harness.navigateByUrl('/lazy-input');
        await timeout();

        resourceDeferred.resolve('Alice');
        componentDeferred.resolve(InputBindingCmp);
        const instance = await navPromise;

        expect((instance as InputBindingCmp).user).toBe('Alice');
      });

      it('should clean up resource injector if loadComponent rejects while resources are pending', async () => {
        const componentDeferred = Promise.withResolvers<any>();
        const resourceDeferred = Promise.withResolvers<string>();
        let injectorDestroyed = false;

        const {harness} = await setupRouter(
          [
            {
              path: 'lazy-fail',
              loadComponent: () => componentDeferred.promise,
              resources: () => {
                inject(DestroyRef).onDestroy(() => {
                  injectorDestroyed = true;
                });
                return {
                  data: resource({
                    loader: () => resourceDeferred.promise,
                  }),
                };
              },
            },
          ],
          withNavigationErrorHandler(() => {}),
        );

        const navPromise = harness.navigateByUrl('/lazy-fail');
        await timeout();

        expect(injectorDestroyed).toBe(false);

        componentDeferred.reject(new Error('Chunk load failed'));
        await expectAsync(navPromise).toBeRejectedWithError('Chunk load failed');

        expect(injectorDestroyed).toBe(true);
      });
    });

    it('should not update router.routerState.root.firstChild to unactivated route before activation', async () => {
      const resolverDeferred = promiseWithResolvers<string>();
      const observedSnapshotsDuringResolveStart: Array<{
        url: string;
        snapshotDefined: boolean;
        data: Record<string, any> | undefined;
      }> = [];

      const {harness, router} = await setupRouter([
        {
          path: 'a',
          component: TargetCmp,
          data: {page: 'A'},
        },
        {
          path: 'b',
          component: TargetCmp,
          data: {page: 'B'},
          resolve: {asyncVal: () => resolverDeferred.promise},
        },
      ]);

      await harness.navigateByUrl('/a');
      const rootRoute = router.routerState.root;
      expect(rootRoute.firstChild?.snapshot?.data).toEqual({page: 'A'});

      router.events.subscribe((e) => {
        if (e instanceof ResolveStart) {
          const child = rootRoute.firstChild;
          observedSnapshotsDuringResolveStart.push({
            url: router.url,
            snapshotDefined: child?.snapshot !== undefined,
            data: child?.snapshot?.data,
          });
        }
      });

      const navPromise = harness.navigateByUrl('/b');
      await timeout();

      expect(rootRoute.firstChild?.snapshot?.data).toEqual({page: 'A'});
      resolverDeferred.resolve('done');
      await navPromise;

      expect(observedSnapshotsDuringResolveStart).toEqual([
        {url: '/a', snapshotDefined: true, data: {page: 'A'}},
      ]);
      expect(rootRoute.firstChild?.snapshot?.data).toEqual({page: 'B', asyncVal: 'done'});
    });

    describe('Route reuse rollback and ResolveStart', () => {
      async function setupReuseByKeyRouter(
        secondRoute: Route,
        features: RouterFeatures[] = [],
      ): Promise<{
        harness: RouterTestingHarness;
        router: Router;
        activeRoute: ActivatedRoute;
        setUseFirst: (value: boolean) => void;
        getReuseChecks: () => number;
        resetReuseChecks: () => void;
      }> {
        let useFirst = true;
        let reuseChecks = 0;

        class ReuseByKeyStrategy extends BaseRouteReuseStrategy {
          override shouldReuseRoute(
            future: ActivatedRouteSnapshot,
            curr: ActivatedRouteSnapshot,
          ): boolean {
            reuseChecks++;
            return (
              future.routeConfig === curr.routeConfig ||
              (!!future.routeConfig?.data?.['reuseKey'] &&
                future.routeConfig.data['reuseKey'] === curr.routeConfig?.data?.['reuseKey'])
            );
          }
        }

        TestBed.configureTestingModule({
          providers: [
            {provide: RouteReuseStrategy, useClass: ReuseByKeyStrategy},
            provideRouter(
              [
                {
                  path: 'item/:id',
                  canMatch: [() => useFirst],
                  data: {reuseKey: 'item', version: 'v1'},
                  component: TargetCmp,
                },
                {
                  path: 'item/:id',
                  data: {reuseKey: 'item', version: 'v2'},
                  ...secondRoute,
                },
              ],
              ...features,
              withRouterResources(),
            ),
          ],
        });

        const harness = await RouterTestingHarness.create('/item/1');
        const router = TestBed.inject(Router);
        const activeRoute = router.routerState.root.firstChild!;
        expect(activeRoute.routeConfig?.data?.['version']).toBe('v1');

        return {
          harness,
          router,
          activeRoute,
          setUseFirst: (value: boolean) => {
            useFirst = value;
          },
          getReuseChecks: () => reuseChecks,
          resetReuseChecks: () => {
            reuseChecks = 0;
          },
        };
      }

      it('should restore ActivatedRoute.routeConfig on rollback when a reused route navigation fails', async () => {
        const {harness, router, activeRoute, setUseFirst} = await setupReuseByKeyRouter(
          {loadComponent: () => Promise.reject(new Error('load failed'))},
          [withNavigationErrorHandler(() => {})],
        );

        setUseFirst(false);
        await expectAsync(harness.navigateByUrl('/item/2')).toBeRejectedWithError('load failed');

        expect(router.url).toBe('/item/1');
        expect(activeRoute.routeConfig?.data?.['version']).toBe('v1');
      });

      it('should not create router state or reuse routes before ResolveStart cancels navigation', async () => {
        const {harness, router, activeRoute, setUseFirst, getReuseChecks, resetReuseChecks} =
          await setupReuseByKeyRouter({
            component: TargetCmp,
            resolve: {val: () => 'resolved'},
          });

        resetReuseChecks();
        setUseFirst(false);
        let versionDuringResolveStart: string | undefined;
        router.events.subscribe((e) => {
          if (e instanceof ResolveStart) {
            versionDuringResolveStart = activeRoute.routeConfig?.data?.['version'];
            router.currentNavigation()?.abort();
          }
        });

        await harness.navigateByUrl('/item/2');

        expect(versionDuringResolveStart).toBe('v1');
        expect(getReuseChecks()).toBe(0);
        expect(activeRoute.routeConfig?.data?.['version']).toBe('v1');
      });
    });
  });

  describe('Async activation timing', () => {
    it('should activate routes asynchronously after resolvers emit when withRouterResources is enabled', async () => {
      const resolver$ = new Subject<string>();
      const events: string[] = [];

      const {harness, router} = await setupRouter([
        {
          path: 'test',
          component: TargetCmp,
          resolve: {data: () => resolver$},
        },
      ]);

      router.events.subscribe((e) => {
        if (e instanceof NavigationEnd) {
          events.push('NavigationEnd');
        }
      });

      const navPromise = harness.navigateByUrl('/test');
      await timeout();

      events.push('before-next');
      resolver$.next('value');
      events.push('after-next');
      await navPromise;

      expect(events).toEqual(['before-next', 'after-next', 'NavigationEnd']);
    });

    it('should keep synchronous post-resolver activation when withRouterResources is disabled', async () => {
      const resolver$ = new Subject<string>();
      const events: string[] = [];

      TestBed.configureTestingModule({
        providers: [
          provideRouter([
            {
              path: 'test',
              component: TargetCmp,
              resolve: {data: () => resolver$},
            },
          ]),
        ],
      });
      const harness = await RouterTestingHarness.create();
      const router = TestBed.inject(Router);

      router.events.subscribe((e) => {
        if (e instanceof NavigationEnd) {
          events.push('NavigationEnd');
        }
      });

      const navPromise = harness.navigateByUrl('/test');
      await timeout();

      events.push('before-next');
      resolver$.next('value');
      events.push('after-next');
      await navPromise;

      expect(events).toEqual(['before-next', 'NavigationEnd', 'after-next']);
    });
  });

  describe('Reactive ctx.data with route resolvers', () => {
    // TODO(v23): Enable these once 3p runs `resolveData` and `setupAndRunResources` in parallel.
    // They only exercise the parallel timing, which is `g3-only` until then.
    describe('with resolvers running in parallel', () => {
      xit('should run independent resources in parallel while blocking ctx.data() resources until the resolver finishes', async () => {
        const events: string[] = [];
        const resolverDeferred = Promise.withResolvers<string>();
        const independentDone = Promise.withResolvers<void>();

        const {harness} = await setupRouter([
          {
            path: 'p',
            component: TargetCmp,
            resolve: {user: () => resolverDeferred.promise},
            resources: (ctx) => ({
              independent: resource({
                loader: async () => {
                  events.push('independent:loaded');
                  independentDone.resolve();
                  return 'ok';
                },
              }),
              item: resource({
                params: () => ctx.data()['user'] ?? 'missing',
                loader: async ({params}) => {
                  events.push(`data:${params}`);
                  return params;
                },
              }),
            }),
          },
        ]);

        const nav = harness.navigateByUrl('/p');
        await independentDone.promise;
        expect(events).toEqual(['independent:loaded']);

        events.push('resolver:resolve');
        resolverDeferred.resolve('alice');
        await nav;
        await harness.fixture.whenStable();

        expect(events).toEqual(['independent:loaded', 'resolver:resolve', 'data:alice']);
      });

      xit('should unblock parent ctx.data() as soon as parent resolves while child ctx.data() stays blocked on child resolver', async () => {
        const events: string[] = [];
        const parentDeferred = Promise.withResolvers<string>();
        const childDeferred = Promise.withResolvers<string>();
        const parentResourceDone = Promise.withResolvers<void>();

        const {harness} = await setupRouter([
          {
            path: 'p',
            component: ShellCmp,
            resolve: {parent: () => parentDeferred.promise},
            resources: (ctx) => ({
              parentItem: resource({
                params: () => ctx.data()['parent'] ?? 'missing',
                loader: async ({params}) => {
                  events.push(`parent-data:${params}`);
                  parentResourceDone.resolve();
                  return params;
                },
              }),
            }),
            children: [
              {
                path: 'c',
                component: TargetCmp,
                resolve: {child: () => childDeferred.promise},
                resources: (ctx) => ({
                  childItem: resource({
                    params: () => ctx.data()['child'] ?? 'missing',
                    loader: async ({params}) => {
                      events.push(`child-data:${params}`);
                      return params;
                    },
                  }),
                }),
              },
            ],
          },
        ]);

        const nav = harness.navigateByUrl('/p/c');
        parentDeferred.resolve('p');
        await parentResourceDone.promise;
        expect(events).toEqual(['parent-data:p']);

        events.push('child-resolver:resolve');
        childDeferred.resolve('c');
        await nav;
        await harness.fixture.whenStable();

        expect(events).toEqual(['parent-data:p', 'child-resolver:resolve', 'child-data:c']);
      });

      xit('should block child ctx.data() on an inherited async parent resolver while independent child resources run in parallel', async () => {
        const events: string[] = [];
        const parentDeferred = Promise.withResolvers<string>();
        const independentDone = Promise.withResolvers<void>();

        const {harness} = await setupRouter(
          [
            {
              path: 'p',
              component: ShellCmp,
              resolve: {user: () => parentDeferred.promise},
              children: [
                {
                  path: '',
                  component: TargetCmp,
                  resources: (ctx) => ({
                    independent: resource({
                      loader: async () => {
                        events.push('independent:loaded');
                        independentDone.resolve();
                        return 'ok';
                      },
                    }),
                    item: resource({
                      params: () => ctx.data()['user'] ?? 'missing',
                      loader: async ({params}) => {
                        events.push(`data:${params}`);
                        return params;
                      },
                    }),
                  }),
                },
              ],
            },
          ],
          withRouterConfig({paramsInheritanceStrategy: 'emptyOnly'}),
        );

        const nav = harness.navigateByUrl('/p');
        await independentDone.promise;
        expect(events).toEqual(['independent:loaded']);

        events.push('parent:resolve');
        parentDeferred.resolve('alice');
        await nav;
        await harness.fixture.whenStable();

        expect(events).toEqual(['independent:loaded', 'parent:resolve', 'data:alice']);
      });

      xit('should block reused route ctx.data() during resolver rerun while independent resources update in parallel', async () => {
        const dataLoads: unknown[] = [];
        let resolverDeferred = Promise.withResolvers<string>();
        const queryUpdated = Promise.withResolvers<void>();

        const {harness} = await setupRouter([
          {
            path: 'p',
            component: TargetCmp,
            runGuardsAndResolvers: 'always',
            resolve: {user: () => resolverDeferred.promise},
            resources: (ctx) => ({
              query: resource({
                params: () => ctx.queryParams()['x'] ?? 'init',
                loader: async ({params}) => {
                  if (params === '1') {
                    queryUpdated.resolve();
                  }
                  return params;
                },
              }),
              item: resource({
                params: () => ctx.data()['user'] ?? 'missing',
                loader: async ({params}) => dataLoads.push(params),
              }),
            }),
          },
        ]);

        resolverDeferred.resolve('user1');
        await harness.navigateByUrl('/p');
        await harness.fixture.whenStable();
        expect(dataLoads).toEqual(['user1']);

        resolverDeferred = Promise.withResolvers<string>();
        const nav2 = harness.navigateByUrl('/p?x=1');
        await queryUpdated.promise;
        expect(dataLoads).toEqual(['user1']);

        resolverDeferred.resolve('user2');
        await nav2;
        await harness.fixture.whenStable();

        expect(dataLoads).toEqual(['user1', 'user2']);
      });

      xit('should expose data inherited from a reused parent after an ancestor resolver finishes', async () => {
        const loads: unknown[] = [];
        let orgDeferred = Promise.withResolvers<string>();
        const independentDone = Promise.withResolvers<void>();

        const {harness} = await setupRouter(
          [
            {
              path: 'org',
              component: ShellCmp,
              runGuardsAndResolvers: 'always',
              resolve: {org: () => orgDeferred.promise},
              children: [
                {
                  path: 'team',
                  resolve: {team: () => 'blue'},
                  children: [
                    {path: 'a', component: TargetCmp},
                    {
                      path: 'b',
                      component: TargetCmp,
                      resources: (ctx) => ({
                        independent: resource({
                          loader: async () => {
                            independentDone.resolve();
                            return 'ok';
                          },
                        }),
                        item: resource({
                          params: () => ctx.data()['team'] ?? 'missing',
                          loader: async ({params}) => loads.push(params),
                        }),
                      }),
                    },
                  ],
                },
              ],
            },
          ],
          withRouterConfig({paramsInheritanceStrategy: 'emptyOnly'}),
        );

        orgDeferred.resolve('acme');
        await harness.navigateByUrl('/org/team/a');

        orgDeferred = Promise.withResolvers<string>();
        const nav2 = harness.navigateByUrl('/org/team/b');
        await independentDone.promise;
        expect(loads).toEqual([]);

        orgDeferred.resolve('acme');
        await nav2;
        await harness.fixture.whenStable();

        expect(loads).toEqual(['blue']);
      });

      xit('should expose inherited data in a named outlet after a primary outlet resolver finishes', async () => {
        const loads: unknown[] = [];
        const primaryDeferred = Promise.withResolvers<string>();
        const independentDone = Promise.withResolvers<void>();

        const {harness} = await setupRouter(
          [
            {path: 'x', component: TargetCmp},
            {path: 'y', component: TargetCmp, resolve: {y: () => primaryDeferred.promise}},
            {
              path: 'side',
              outlet: 'aux',
              resolve: {team: () => 'blue'},
              children: [
                {path: 'a', component: TargetCmp},
                {
                  path: 'b',
                  component: TargetCmp,
                  resources: (ctx) => ({
                    independent: resource({
                      loader: async () => {
                        independentDone.resolve();
                        return 'ok';
                      },
                    }),
                    item: resource({
                      params: () => ctx.data()['team'] ?? 'missing',
                      loader: async ({params}) => loads.push(params),
                    }),
                  }),
                },
              ],
            },
          ],
          withRouterConfig({paramsInheritanceStrategy: 'always'}),
        );

        await harness.navigateByUrl('/x(aux:side/a)');

        const nav2 = harness.navigateByUrl('/y(aux:side/b)');
        await independentDone.promise;
        expect(loads).toEqual([]);

        primaryDeferred.resolve('y');
        await nav2;
        await harness.fixture.whenStable();

        expect(loads).toEqual(['blue']);
      });

      xit('should reject with NG04020 when ctx.data() is read synchronously while a resolver is pending', async () => {
        const resolverDeferred = Promise.withResolvers<string>();
        const {harness} = await setupRouter([
          {
            path: 'p',
            component: TargetCmp,
            resolve: {user: () => resolverDeferred.promise},
            resources: (ctx) => {
              ctx.data();
              return {};
            },
          },
        ]);

        await expectAsync(harness.navigateByUrl('/p')).toBeRejectedWithError(/NG04020/);
      });

      xit('should not refetch a non-inheriting reused child resource when a componentful parent resolver reruns under emptyOnly', async () => {
        const childLoads: unknown[] = [];
        let parentDeferred = Promise.withResolvers<string>();
        const queryUpdated = Promise.withResolvers<void>();

        const {harness, router} = await setupRouter(
          [
            {
              path: 'parent',
              component: ShellCmp,
              runGuardsAndResolvers: 'always',
              resolve: {parentVal: () => parentDeferred.promise},
              resources: (ctx) => ({
                query: resource({
                  params: () => ctx.queryParams()['q'] ?? '0',
                  loader: async ({params}) => {
                    if (params === '1') {
                      queryUpdated.resolve();
                    }
                    return params;
                  },
                }),
              }),
              children: [
                {
                  path: 'child',
                  component: TargetCmp,
                  data: {childStatic: 'c'},
                  resources: (ctx) => ({
                    item: resource({
                      params: () => ctx.data()['childStatic'],
                      loader: async ({params}) => {
                        childLoads.push(params);
                        return params;
                      },
                    }),
                  }),
                },
              ],
            },
          ],
          withRouterConfig({paramsInheritanceStrategy: 'emptyOnly'}),
        );

        parentDeferred.resolve('p1');
        await harness.navigateByUrl('/parent/child');
        await harness.fixture.whenStable();
        const childRoute = router.routerState.root.firstChild!.firstChild!;
        expect(childLoads).toEqual(['c']);

        parentDeferred = Promise.withResolvers<string>();
        const nav2 = harness.navigateByUrl('/parent/child?q=1');
        await queryUpdated.promise;
        expect(childRoute.resources?.['item']?.isLoading()).toBe(false);

        parentDeferred.resolve('p2');
        await nav2;
        await harness.fixture.whenStable();

        expect(childLoads).toEqual(['c']);
      });
    });

    it('should expose inherited static and resolved data respecting paramsInheritanceStrategy', async () => {
      const {harness, router} = await setupRouter(
        [
          {
            path: 'parent',
            component: ShellCmp,
            data: {parentStatic: 'p'},
            resolve: {user: () => 'alice'},
            children: [
              {
                path: 'details',
                component: TargetCmp,
                data: {childStatic: 'c'},
                resources: (ctx) => ({
                  item: resource({
                    params: () => ctx.data(),
                    loader: async ({params}) => params,
                  }),
                }),
              },
              {
                path: '',
                component: TargetCmp,
                resources: (ctx) => ({
                  item: resource({
                    params: () => ctx.data(),
                    loader: async ({params}) => params,
                  }),
                }),
              },
            ],
          },
          {
            path: 'componentless',
            resolve: {tenant: () => 'acme'},
            children: [
              {
                path: 'page',
                component: TargetCmp,
                resources: (ctx) => ({
                  item: resource({
                    params: () => ctx.data(),
                    loader: async ({params}) => params,
                  }),
                }),
              },
            ],
          },
        ],
        withRouterConfig({paramsInheritanceStrategy: 'emptyOnly'}),
      );

      await harness.navigateByUrl('/parent/details');
      expect(router.routerState.root.firstChild?.firstChild?.resources?.['item']?.value()).toEqual({
        childStatic: 'c',
      });

      await harness.navigateByUrl('/parent');
      expect(router.routerState.root.firstChild?.firstChild?.resources?.['item']?.value()).toEqual({
        parentStatic: 'p',
        user: 'alice',
      });

      await harness.navigateByUrl('/componentless/page');
      expect(router.routerState.root.firstChild?.firstChild?.resources?.['item']?.value()).toEqual({
        tenant: 'acme',
      });
    });

    it('should expose resolvers loaded via Route.loadConfig on ctx.data', async () => {
      const {harness, router} = await setupRouter([
        {
          path: 'lazy-config',
          component: TargetCmp,
          data: {section: 'docs'},
          loadConfig: async () => ({
            resolve: {user: async () => 'ada'},
            resources: (ctx) => ({
              greeting: resource({
                params: () => ({section: ctx.data()['section'], user: ctx.data()['user']}),
                loader: async ({params}) => `${params.section}:${params.user}`,
              }),
            }),
          }),
        },
      ]);

      await harness.navigateByUrl('/lazy-config');
      await harness.fixture.whenStable();

      expect(router.routerState.root.firstChild?.resources?.['greeting']?.value()).toBe('docs:ada');
    });

    it('should handle route reuse, runGuardsAndResolvers skipping, and rollback cleanly', async () => {
      let resolveCount = 0;
      let shouldRejectResolver = false;
      let shouldRejectResource = false;
      let userDeferred = Promise.withResolvers<string>();

      const {harness, router} = await setupRouter([
        {
          path: 'users/:id',
          component: TargetCmp,
          runGuardsAndResolvers: 'paramsChange',
          resolve: {
            user: (route: ActivatedRouteSnapshot) => {
              resolveCount++;
              if (shouldRejectResolver) {
                return Promise.reject(new Error('Resolver failed'));
              }
              return userDeferred.promise.then((prefix) => `${prefix}-${route.params['id']}`);
            },
          },
          resources: (ctx) => ({
            summary: resource({
              params: () => ({
                user: ctx.data()['user'] as string,
                tab: ctx.queryParams()['tab'] ?? 'overview',
              }),
              loader: async ({params}) => {
                if (shouldRejectResource) {
                  throw new Error('Summary resource failed');
                }
                return `${params.user}:${params.tab}`;
              },
            }),
          }),
        },
      ]);

      // Initial navigation
      userDeferred.resolve('user');
      await harness.navigateByUrl('/users/1');
      await harness.fixture.whenStable();
      const route = router.routerState.root.firstChild!;
      expect(resolveCount).toBe(1);
      expect(route.resources?.['summary']?.value()).toBe('user-1:overview');

      // Query param change skips resolver while resource updates
      await harness.navigateByUrl('/users/1?tab=settings');
      await harness.fixture.whenStable();
      expect(resolveCount).toBe(1);
      expect(route.resources?.['summary']?.value()).toBe('user-1:settings');

      // Param change re-runs resolver; UI stays frozen until navigation settles
      userDeferred = Promise.withResolvers<string>();
      const nav2 = harness.navigateByUrl('/users/2');
      await timeout();
      expect(route.resources?.['summary']?.value()).toBe('user-1:settings');
      expect(route.resources?.['summary']?.isLoading()).toBe(false);

      userDeferred.resolve('user');
      await nav2;
      await harness.fixture.whenStable();
      expect(resolveCount).toBe(2);
      expect(route.resources?.['summary']?.value()).toBe('user-2:overview');

      // Resolver rejection rolls back cleanly
      shouldRejectResolver = true;
      await expectAsync(harness.navigateByUrl('/users/3')).toBeRejectedWithError('Resolver failed');
      await harness.fixture.whenStable();
      expect(router.url).toBe('/users/2');
      expect(route.resources?.['summary']?.value()).toBe('user-2:overview');
      expect(route.resources?.['summary']?.isLoading()).toBe(false);

      // Blocking resource failure after resolver resolves rolls back to previous resolved data
      shouldRejectResolver = false;
      shouldRejectResource = true;
      userDeferred = Promise.withResolvers<string>();
      userDeferred.resolve('user');
      await expectAsync(harness.navigateByUrl('/users/4')).toBeRejectedWithError(
        'Summary resource failed',
      );
      shouldRejectResource = false;
      await harness.fixture.whenStable();
      expect(router.url).toBe('/users/2');
      expect(route.resources?.['summary']?.value()).toBe('user-2:overview');
      expect(route.resources?.['summary']?.isLoading()).toBe(false);
    });

    it('should handle resolver error, RedirectCommand, and EMPTY cancellation cleanly', async () => {
      const boom = new Error('Resolver exploded');
      const errors: unknown[] = [];
      const cancelCodes: Array<NavigationCancellationCode | undefined> = [];

      const {harness, router} = await setupRouter([
        {
          path: 'error-resolve',
          component: TargetCmp,
          resolve: {user: () => Promise.reject(boom)},
          resources: (ctx) => ({
            profile: resource({
              params: () => ctx.data()['user'] as string,
              loader: async ({params}) => params,
            }),
          }),
        },
        {
          path: 'redirect-resolve',
          component: TargetCmp,
          resolve: {user: () => Promise.resolve(new RedirectCommand(router.parseUrl('/login')))},
          resources: (ctx) => ({
            profile: resource({
              params: () => ctx.data()['user'] as string,
              loader: async ({params}) => params,
            }),
          }),
        },
        {
          path: 'sync-empty-resolve',
          component: TargetCmp,
          resolve: {user: () => EMPTY},
          resources: (ctx) => ({
            profile: resource({
              params: () => ctx.data()['user'] as string,
              loader: async ({params}) => params,
            }),
          }),
        },
        {
          path: 'async-empty-resolve',
          component: TargetCmp,
          resolve: {
            user: () =>
              new Observable<string>((subscriber) => {
                const id = setTimeout(() => subscriber.complete(), 10);
                return () => clearTimeout(id);
              }),
          },
          resources: (ctx) => ({
            profile: resource({
              params: () => ctx.data()['user'] as string,
              loader: async ({params}) => params,
            }),
          }),
        },
        {path: 'login', component: TargetCmp},
      ]);

      const sub = router.events.subscribe((e) => {
        if (e instanceof NavigationError) {
          errors.push(e.error);
        } else if (e instanceof NavigationCancel) {
          cancelCodes.push(e.code);
        }
      });

      await expectAsync(harness.navigateByUrl('/error-resolve')).toBeRejectedWith(boom);
      expect(errors).toEqual([boom]);

      await harness.navigateByUrl('/redirect-resolve');
      expect(router.url).toBe('/login');

      await harness.navigateByUrl('/sync-empty-resolve');
      await harness.navigateByUrl('/async-empty-resolve');
      await harness.fixture.whenStable();

      expect(cancelCodes).toEqual([
        NavigationCancellationCode.Redirect,
        NavigationCancellationCode.NoDataFromResolver,
        NavigationCancellationCode.NoDataFromResolver,
      ]);
      expect(router.currentNavigation()).toBeNull();
      expect(router.url).toBe('/login');
      sub.unsubscribe();
    });
  });

  describe('Synchronous re-entrant navigation during activation', () => {
    it('should preserve newly created route injectors on synchronous same-url navigation in child constructor', async () => {
      let injectorDestroyed = false;
      let shouldTriggerReentrantNav = true;

      @Component({template: ''})
      class ReentrantChildCmp {
        private readonly router = inject(Router);
        constructor() {
          if (shouldTriggerReentrantNav) {
            shouldTriggerReentrantNav = false;
            this.router.navigate([], {queryParamsHandling: 'merge', skipLocationChange: true});
          }
        }
      }

      const {harness, router} = await setupRouter([
        {
          path: 'parent',
          component: ShellCmp,
          children: [
            {path: 'old', component: TargetCmp},
            {
              path: 'child',
              component: ReentrantChildCmp,
              resources: (ctx) => {
                inject(DestroyRef).onDestroy(() => {
                  injectorDestroyed = true;
                });
                return {
                  data: nonBlocking(
                    resource({
                      params: () => ctx.queryParams()['q'] ?? 'none',
                      loader: async ({params}) => `loaded:${params}`,
                    }),
                  ),
                };
              },
            },
          ],
        },
      ]);

      await harness.navigateByUrl('/parent/old?q=1');
      await harness.navigateByUrl('/parent/child?q=2');
      await harness.fixture.whenStable();

      expect(injectorDestroyed).toBe(false);
      const childRoute = router.routerState.root.firstChild!.firstChild!;
      expect(childRoute.resources!['data'].value()).toBe('loaded:2');

      await harness.navigateByUrl('/parent/child?q=3');
      await harness.fixture.whenStable();
      expect(childRoute.resources!['data'].value()).toBe('loaded:3');
    });

    it('should not clear pending before unvisited child routes advance during re-entrant activation', async () => {
      let childQueryParamsSignal: ResourceContext['queryParams'] | undefined;

      const {harness, router} = await setupRouter([
        {
          path: 'parent',
          component: ShellCmp,
          children: [
            {
              path: 'child',
              component: TargetCmp,
              resources: (ctx) => {
                childQueryParamsSignal = ctx.queryParams;
                return {
                  val: resource({
                    params: () => ctx.queryParams()['c'],
                    loader: async ({params}) => `child:${params}`,
                  }),
                };
              },
            },
          ],
        },
      ]);

      await harness.navigateByUrl('/parent/child?p=1&c=1');
      const parentRoute = router.routerState.root.firstChild!;
      const childRoute = parentRoute.firstChild!;
      expect(childRoute.resources!['val'].value()).toBe('child:1');

      parentRoute.queryParams.subscribe((qp) => {
        if (qp['p'] === '2') {
          router.navigate([], {queryParamsHandling: 'merge', skipLocationChange: true});
        }
      });

      let signalValueDuringSkipped: string | undefined;
      router.events.subscribe((e) => {
        if (e instanceof NavigationSkipped) {
          signalValueDuringSkipped = childQueryParamsSignal?.()['c'];
        }
      });

      await harness.navigateByUrl('/parent/child?p=2&c=2');
      await harness.fixture.whenStable();

      expect(signalValueDuringSkipped).toBe('2');
      expect(childQueryParamsSignal?.()['c']).toBe('2');
      expect(childRoute.resources!['val'].value()).toBe('child:2');

      await harness.navigateByUrl('/parent/child?p=3&c=3');
      await harness.fixture.whenStable();
      expect(childQueryParamsSignal?.()['c']).toBe('3');
      expect(childRoute.resources!['val'].value()).toBe('child:3');
    });
  });
});
