/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, inject, InjectionToken, resource, Type} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {
  ActivatedRoute,
  DefaultExport,
  NavigationCancel,
  NavigationError,
  provideRouter,
  Route,
  RouteConfigLoadStart,
  Router,
  RouterConfigOptions,
  RouterFeatures,
  RouterModule,
  RouterOutlet,
  withRouterConfig,
  withRouterResources,
} from '../index';
import {RouterTestingHarness} from '../testing';
import {timeout, useAutoTick} from '../../private/testing/src/utils';
import {LazyRouteConfig} from '../src/models';

declare module '../index' {
  interface Route {
    loadConfig?: () => LazyRouteConfig | Promise<LazyRouteConfig | DefaultExport<LazyRouteConfig>>;
  }
}

const LAZY_TOKEN = new InjectionToken<string>('LAZY_TOKEN');

let instantiated: string[] = [];

@Component({template: 'home'})
class HomeCmp {
  constructor() {
    instantiated.push('home');
  }
}

@Component({
  template: 'parent:[<router-outlet></router-outlet>]',
  imports: [RouterOutlet],
})
class ParentCmp {
  constructor() {
    instantiated.push('parent');
  }
}

@Component({template: 'child'})
class ChildCmp {
  constructor() {
    instantiated.push('child');
  }
}

@Component({template: 'other'})
class OtherCmp {
  constructor() {
    instantiated.push('other');
  }
}

@Component({template: 'resolved:{{ val }}'})
class ResolvedCmp {
  val = inject(ActivatedRoute).snapshot.data['val'];
  constructor() {
    instantiated.push('resolved');
  }
}

function createHarness(
  routes: Route[],
  options?: {
    strategy?: RouterConfigOptions['componentLoadStrategy'];
    url?: string;
    features?: RouterFeatures[];
  },
): Promise<RouterTestingHarness> {
  TestBed.configureTestingModule({
    providers: [
      provideRouter(
        routes,
        ...(options?.strategy ? [withRouterConfig({componentLoadStrategy: options.strategy})] : []),
        ...(options?.features ?? []),
      ),
    ],
  });
  return RouterTestingHarness.create(options?.url);
}

function deferred<T>(name: string) {
  const {promise, resolve, reject} = Promise.withResolvers<T>();
  const fn = jasmine.createSpy(name).and.returnValue(promise);
  return {fn, resolve, reject};
}

describe('componentLoadStrategy', () => {
  useAutoTick();

  beforeEach(() => {
    instantiated = [];
  });

  describe('deferred (default)', () => {
    for (const strategy of [undefined, 'deferred'] as const) {
      it(`waits for guards and resolvers before invoking loadComponent (${strategy ?? 'default'})`, async () => {
        const guard = deferred<boolean>('guard');
        const resolved = deferred<string>('resolve');
        const comp = jasmine.createSpy('comp').and.resolveTo(ResolvedCmp);

        const harnessPromise = createHarness(
          [
            {
              path: 'a',
              canActivate: [guard.fn],
              resolve: {val: resolved.fn},
              loadComponent: comp,
            },
          ],
          {strategy, url: '/a'},
        );

        await timeout();
        expect(comp).not.toHaveBeenCalled();

        guard.resolve(true);
        await timeout();
        expect(comp).not.toHaveBeenCalled();

        resolved.resolve('done');
        const harness = await harnessPromise;
        expect(comp).toHaveBeenCalledTimes(1);
        expect(harness.routeNativeElement?.textContent).toBe('resolved:done');
      });
    }
  });

  describe('onRecognize', () => {
    it('loads components in parallel with guards and resolvers without instantiating early', async () => {
      const parentComp = deferred<Type<unknown>>('parentComp');
      const childComp = deferred<Type<unknown>>('childComp');
      const guard = deferred<boolean>('guard');
      const resolved = deferred<string>('resolve');

      const harnessPromise = createHarness(
        [
          {
            path: 'parent',
            loadComponent: parentComp.fn,
            canActivate: [guard.fn],
            children: [
              {
                path: 'child',
                resolve: {val: resolved.fn},
                loadComponent: childComp.fn,
              },
            ],
          },
        ],
        {strategy: 'onRecognize', url: '/parent/child'},
      );

      await timeout();
      expect(parentComp.fn).toHaveBeenCalledTimes(1);
      expect(childComp.fn).toHaveBeenCalledTimes(1);
      expect(guard.fn).toHaveBeenCalledTimes(1);
      expect(instantiated).toEqual([]);

      guard.resolve(true);
      await timeout();
      expect(resolved.fn).toHaveBeenCalledTimes(1);
      expect(instantiated).toEqual([]);

      resolved.resolve('ok');
      await timeout();
      expect(instantiated).toEqual([]);

      parentComp.resolve(ParentCmp);
      childComp.resolve(ResolvedCmp);
      const harness = await harnessPromise;
      expect(harness.routeNativeElement?.textContent).toBe('parent:[resolved:ok]');
    });

    it('runs loadComponent in parallel with loadConfig without blocking resolvers', async () => {
      const config = deferred<LazyRouteConfig>('config');
      const comp = deferred<Type<unknown>>('comp');
      const resolver = jasmine.createSpy('resolver').and.returnValue('resolved');

      @Component({template: 'lazy:{{ token }}:{{ val }}'})
      class LazyConfiguredCmp {
        token = inject(LAZY_TOKEN);
        val = inject(ActivatedRoute).snapshot.data['val'];
      }

      const harnessPromise = createHarness(
        [{path: 'lazy', loadConfig: config.fn, loadComponent: comp.fn}],
        {strategy: 'onRecognize', url: '/lazy'},
      );

      await timeout();
      expect(config.fn).toHaveBeenCalledTimes(1);
      expect(comp.fn).toHaveBeenCalledTimes(1);
      expect(resolver).not.toHaveBeenCalled();

      config.resolve({
        providers: [{provide: LAZY_TOKEN, useValue: 'from-config'}],
        resolve: {val: resolver},
      });
      await timeout();
      expect(resolver).toHaveBeenCalledTimes(1);

      comp.resolve(LazyConfiguredCmp);
      const harness = await harnessPromise;
      expect(harness.routeNativeElement?.textContent).toBe('lazy:from-config:resolved');
    });

    it('waits for loadChildren, redirects, and canMatch before starting loadComponent', async () => {
      const loadChildren = deferred<Route[]>('loadChildren');
      const rejectedParent = jasmine.createSpy('rejectedParent').and.resolveTo(ParentCmp);
      const redirectedParent = jasmine.createSpy('redirectedParent').and.resolveTo(ParentCmp);
      const matchedParent = jasmine.createSpy('matchedParent').and.resolveTo(ParentCmp);
      const child = jasmine.createSpy('child').and.resolveTo(ChildCmp);

      const harnessPromise = createHarness(
        [
          {
            path: 'branch',
            loadComponent: rejectedParent,
            children: [{path: 'leaf', canMatch: [() => false], component: ChildCmp}],
          },
          {
            path: 'branch',
            loadComponent: redirectedParent,
            children: [{path: 'leaf', redirectTo: '/final/leaf', pathMatch: 'full'}],
          },
          {
            path: 'final',
            loadComponent: matchedParent,
            loadChildren: loadChildren.fn,
          },
        ],
        {strategy: 'onRecognize', url: '/branch/leaf'},
      );

      await timeout();
      expect(rejectedParent).not.toHaveBeenCalled();
      expect(redirectedParent).not.toHaveBeenCalled();
      expect(matchedParent).not.toHaveBeenCalled();

      loadChildren.resolve([{path: 'leaf', loadComponent: child}]);
      const harness = await harnessPromise;
      expect(rejectedParent).not.toHaveBeenCalled();
      expect(redirectedParent).not.toHaveBeenCalled();
      expect(matchedParent).toHaveBeenCalledTimes(1);
      expect(child).toHaveBeenCalledTimes(1);
      expect(harness.routeNativeElement?.textContent).toBe('parent:[child]');
    });

    it('does not invoke loadComponent or loadConfig when aborted during an async child canMatch guard', async () => {
      const childCanMatch = deferred<boolean>('childCanMatch');
      const parentComp = jasmine.createSpy('parentComp').and.resolveTo(ParentCmp);
      const parentConfig = jasmine.createSpy('parentConfig').and.resolveTo({});

      const harness = await createHarness(
        [
          {path: 'other', component: OtherCmp},
          {
            path: 'parent',
            loadComponent: parentComp,
            loadConfig: parentConfig,
            children: [{path: '', canMatch: [childCanMatch.fn], component: ChildCmp}],
          },
        ],
        {strategy: 'onRecognize'},
      );
      const loadStarts: Route[] = [];
      TestBed.inject(Router).events.subscribe((e) => {
        if (e instanceof RouteConfigLoadStart) {
          loadStarts.push(e.route);
        }
      });

      const nav1 = harness.navigateByUrl('/parent');
      await timeout();
      expect(childCanMatch.fn).toHaveBeenCalledTimes(1);
      expect(parentComp).not.toHaveBeenCalled();
      expect(parentConfig).not.toHaveBeenCalled();

      await harness.navigateByUrl('/other');
      await nav1;

      expect(parentComp).not.toHaveBeenCalled();
      expect(parentConfig).not.toHaveBeenCalled();
      expect(loadStarts).toEqual([]);
      expect(harness.routeNativeElement?.textContent).toBe('other');
    });

    it('stops preloading remaining routes if aborted during a RouteConfigLoadStart listener', async () => {
      const parentComp = jasmine.createSpy('parentComp').and.resolveTo(ParentCmp);
      const childComp = jasmine.createSpy('childComp').and.resolveTo(ChildCmp);

      const harness = await createHarness(
        [
          {
            path: 'parent',
            loadComponent: parentComp,
            children: [{path: 'child', loadComponent: childComp}],
          },
        ],
        {strategy: 'onRecognize'},
      );
      const router = TestBed.inject(Router);
      router.events.subscribe((e) => {
        if (e instanceof RouteConfigLoadStart) {
          router.currentNavigation()?.abort();
        }
      });

      await harness.navigateByUrl('/parent/child');

      expect(parentComp).toHaveBeenCalledTimes(1);
      expect(childComp).not.toHaveBeenCalled();
    });

    it('cancels cleanly when canActivate rejects even if early loadComponent fails', async () => {
      const guard = deferred<boolean>('guard');
      const comp = jasmine
        .createSpy('comp')
        .and.callFake(() => Promise.reject(new Error('chunk failed')));

      const harness = await createHarness(
        [{path: 'guarded', canActivate: [guard.fn], loadComponent: comp}],
        {strategy: 'onRecognize'},
      );
      const events: unknown[] = [];
      TestBed.inject(Router).events.subscribe((e) => events.push(e));

      const nav = harness.navigateByUrl('/guarded');
      await timeout();
      expect(comp).toHaveBeenCalledTimes(1);

      guard.resolve(false);
      await nav;
      expect(instantiated).toEqual([]);
      expect(events.some((e) => e instanceof NavigationCancel)).toBeTrue();
      expect(events.some((e) => e instanceof NavigationError)).toBeFalse();
    });

    it('shares in-flight loadComponent rejection and allows retry on the next navigation', async () => {
      const firstAttempt = deferred<Type<unknown>>('firstAttempt');
      let attempts = 0;

      const harness = await createHarness(
        [
          {
            path: 'flaky',
            loadComponent: () => (++attempts === 1 ? firstAttempt.fn() : Promise.resolve(ChildCmp)),
          },
        ],
        {strategy: 'onRecognize'},
      );

      const nav1 = harness.navigateByUrl('/flaky');
      await timeout();
      expect(attempts).toBe(1);

      firstAttempt.reject(new Error('chunk error'));
      await expectAsync(nav1).toBeRejectedWithError('chunk error');
      expect(attempts).toBe(1);

      await harness.navigateByUrl('/flaky');
      expect(attempts).toBe(2);
      expect(harness.routeNativeElement?.textContent).toBe('child');
    });

    const transientFailures: Record<string, () => Promise<Type<unknown>>> = {
      'rejects': () => Promise.reject(new Error('transient error')),
      'throws synchronously': () => {
        throw new Error('transient error');
      },
    };
    for (const [failure, fail] of Object.entries(transientFailures)) {
      it(`retries in loadComponents if early loadComponent ${failure} before guards complete`, async () => {
        const guard = deferred<boolean>('guard');
        let attempts = 0;

        const harnessPromise = createHarness(
          [
            {
              path: 'flaky-early',
              canActivate: [guard.fn],
              loadComponent: () => (++attempts === 1 ? fail() : Promise.resolve(ChildCmp)),
            },
          ],
          {strategy: 'onRecognize', url: '/flaky-early'},
        );

        await timeout();
        expect(attempts).toBe(1);

        guard.resolve(true);
        const harness = await harnessPromise;
        expect(attempts).toBe(2);
        expect(harness.routeNativeElement?.textContent).toBe('child');
      });
    }

    it('reuses already-loaded component when loadComponent finishes before guards', async () => {
      const guard = deferred<boolean>('guard');
      const comp = jasmine.createSpy('comp').and.resolveTo(ChildCmp);

      const harnessPromise = createHarness(
        [{path: 'fast', canActivate: [guard.fn], loadComponent: comp}],
        {strategy: 'onRecognize', url: '/fast'},
      );

      await timeout();
      expect(comp).toHaveBeenCalledTimes(1);
      expect(instantiated).toEqual([]);

      guard.resolve(true);
      const harness = await harnessPromise;
      expect(comp).toHaveBeenCalledTimes(1);
      expect(harness.routeNativeElement?.textContent).toBe('child');
    });

    it('works via RouterModule.forRoot ExtraOptions', async () => {
      const guard = deferred<boolean>('guard');
      const comp = jasmine.createSpy('comp').and.resolveTo(ChildCmp);

      TestBed.configureTestingModule({
        imports: [
          RouterModule.forRoot([{path: 'a', canActivate: [guard.fn], loadComponent: comp}], {
            componentLoadStrategy: 'onRecognize',
          }),
        ],
      });

      const harnessPromise = RouterTestingHarness.create('/a');
      await timeout();
      expect(comp).toHaveBeenCalledTimes(1);

      guard.resolve(true);
      const harness = await harnessPromise;
      expect(harness.routeNativeElement?.textContent).toBe('child');
    });
  });

  describe('onMatch', () => {
    it('starts parent loadComponent in parallel with loadChildren', async () => {
      const loadChildren = deferred<Route[]>('loadChildren');
      const parentComp = deferred<Type<unknown>>('parentComp');
      const childComp = deferred<Type<unknown>>('childComp');

      const harnessPromise = createHarness(
        [{path: 'parent', loadComponent: parentComp.fn, loadChildren: loadChildren.fn}],
        {strategy: 'onMatch', url: '/parent/child'},
      );

      await timeout();
      expect(parentComp.fn).toHaveBeenCalledTimes(1);
      expect(childComp.fn).not.toHaveBeenCalled();

      loadChildren.resolve([{path: 'child', loadComponent: childComp.fn}]);
      await timeout();
      expect(childComp.fn).toHaveBeenCalledTimes(1);
      expect(instantiated).toEqual([]);

      parentComp.resolve(ParentCmp);
      childComp.resolve(ChildCmp);
      const harness = await harnessPromise;
      expect(harness.routeNativeElement?.textContent).toBe('parent:[child]');
    });

    it('reuses parent component if it finishes loading before loadChildren resolves', async () => {
      const loadChildren = deferred<Route[]>('loadChildren');
      const parentComp = jasmine.createSpy('parentComp').and.resolveTo(ParentCmp);

      const harnessPromise = createHarness(
        [{path: 'parent', loadComponent: parentComp, loadChildren: loadChildren.fn}],
        {strategy: 'onMatch', url: '/parent/child'},
      );

      await timeout();
      expect(parentComp).toHaveBeenCalledTimes(1);

      loadChildren.resolve([{path: 'child', component: ChildCmp}]);
      const harness = await harnessPromise;
      expect(parentComp).toHaveBeenCalledTimes(1);
      expect(harness.routeNativeElement?.textContent).toBe('parent:[child]');
    });

    it('starts parent loadComponent while child canMatch is pending', async () => {
      const childCanMatch = deferred<boolean>('childCanMatch');
      const parentComp = jasmine.createSpy('parentComp').and.resolveTo(ParentCmp);
      const childComp = jasmine.createSpy('childComp').and.resolveTo(ChildCmp);

      const harnessPromise = createHarness(
        [
          {
            path: 'parent',
            loadComponent: parentComp,
            children: [{path: 'child', canMatch: [childCanMatch.fn], loadComponent: childComp}],
          },
        ],
        {strategy: 'onMatch', url: '/parent/child'},
      );

      await timeout();
      expect(parentComp).toHaveBeenCalledTimes(1);
      expect(childComp).not.toHaveBeenCalled();

      childCanMatch.resolve(true);
      const harness = await harnessPromise;
      expect(childComp).toHaveBeenCalledTimes(1);
      expect(harness.routeNativeElement?.textContent).toBe('parent:[child]');
    });

    it('does not invoke loadComponent on a route rejected by its own canMatch', async () => {
      const rejected = jasmine.createSpy('rejected').and.resolveTo(OtherCmp);
      const matched = jasmine.createSpy('matched').and.resolveTo(ChildCmp);

      const harness = await createHarness(
        [
          {path: 'a', canMatch: [() => false], loadComponent: rejected},
          {path: 'a', loadComponent: matched},
        ],
        {strategy: 'onMatch', url: '/a'},
      );

      expect(rejected).not.toHaveBeenCalled();
      expect(matched).toHaveBeenCalledTimes(1);
      expect(harness.routeNativeElement?.textContent).toBe('child');
    });

    it('does not speculatively load leaf routes with leftover URL segments', async () => {
      const home = jasmine.createSpy('home').and.resolveTo(HomeCmp);
      const usersList = jasmine.createSpy('usersList').and.resolveTo(HomeCmp);
      const userDetail = jasmine.createSpy('userDetail').and.resolveTo(OtherCmp);
      const userSettings = jasmine.createSpy('userSettings').and.resolveTo(ChildCmp);

      const harness = await createHarness(
        [
          {path: '', loadComponent: home},
          {path: 'users', loadComponent: usersList},
          {path: 'users/:id', loadComponent: userDetail},
          {path: 'users/:id/settings', loadComponent: userSettings},
        ],
        {strategy: 'onMatch', url: '/users/42/settings'},
      );

      expect(home).not.toHaveBeenCalled();
      expect(usersList).not.toHaveBeenCalled();
      expect(userDetail).not.toHaveBeenCalled();
      expect(userSettings).toHaveBeenCalledTimes(1);
      expect(harness.routeNativeElement?.textContent).toBe('child');
    });

    it('ignores speculative loadComponent failure on backtracked branch and retries later', async () => {
      let attempts = 0;

      const harness = await createHarness(
        [
          {
            path: 'parent',
            loadComponent: () =>
              ++attempts === 1
                ? Promise.reject(new Error('speculative load failed'))
                : Promise.resolve(ParentCmp),
            children: [
              {path: 'a', canMatch: [() => false], component: ChildCmp},
              {path: 'b', component: ChildCmp},
            ],
          },
          {
            path: 'parent',
            component: ParentCmp,
            children: [{path: 'a', component: OtherCmp}],
          },
        ],
        {strategy: 'onMatch', url: '/parent/a'},
      );

      expect(attempts).toBe(1);
      expect(harness.routeNativeElement?.textContent).toBe('parent:[other]');

      await harness.navigateByUrl('/parent/b');
      expect(attempts).toBe(2);
      expect(harness.routeNativeElement?.textContent).toBe('parent:[child]');
    });

    it('deduplicates loadComponent across redirects and multi-outlet empty-path matches', async () => {
      @Component({
        template:
          'shell:[<router-outlet></router-outlet>|<router-outlet name="aux"></router-outlet>]',
        imports: [RouterOutlet],
      })
      class ShellCmp {}

      const shell = jasmine.createSpy('shell').and.resolveTo(ShellCmp);

      const harness = await createHarness(
        [
          {
            path: '',
            loadComponent: shell,
            children: [
              {path: 'old', redirectTo: 'new', pathMatch: 'full'},
              {path: 'abs', redirectTo: '/new', pathMatch: 'full'},
              {path: 'new', component: ChildCmp},
              {path: 'side', outlet: 'aux', component: OtherCmp},
            ],
          },
        ],
        {strategy: 'onMatch', url: '/old(aux:side)'},
      );

      expect(shell).toHaveBeenCalledTimes(1);
      expect(harness.routeNativeElement?.textContent).toBe('shell:[child|other]');

      await harness.navigateByUrl('/abs');
      expect(shell).toHaveBeenCalledTimes(1);
      expect(harness.routeNativeElement?.textContent).toBe('shell:[child|]');
    });

    it('deduplicates in-flight loadComponent across an absolute redirect to the same parent', async () => {
      const parentComp = deferred<Type<unknown>>('parentComp');

      const harnessPromise = createHarness(
        [
          {
            path: 'parent',
            loadComponent: parentComp.fn,
            children: [
              {path: 'old', redirectTo: '/parent/new', pathMatch: 'full'},
              {path: 'new', component: ChildCmp},
            ],
          },
        ],
        {strategy: 'onMatch', url: '/parent/old'},
      );

      await timeout();
      expect(parentComp.fn).toHaveBeenCalledTimes(1);

      parentComp.resolve(ParentCmp);
      const harness = await harnessPromise;
      expect(parentComp.fn).toHaveBeenCalledTimes(1);
      expect(harness.routeNativeElement?.textContent).toBe('parent:[child]');
    });

    it('runs loadComponent in parallel with route resources', async () => {
      const comp = deferred<Type<unknown>>('comp');
      const res = deferred<string>('resource');

      @Component({template: 'res:{{ value }}'})
      class ResourceCmp {
        value = inject(ActivatedRoute).resources!['data'].value();
      }

      const harness = await createHarness(
        [
          {
            path: 'items',
            loadComponent: comp.fn,
            resources: () => ({data: resource({loader: res.fn})}),
          },
        ],
        {strategy: 'onMatch', features: [withRouterResources()]},
      );

      const nav = harness.navigateByUrl('/items');
      await timeout();
      harness.fixture.detectChanges();
      expect(comp.fn).toHaveBeenCalledTimes(1);
      expect(res.fn).toHaveBeenCalledTimes(1);

      res.resolve('loaded');
      await timeout();
      expect(harness.routeNativeElement).toBeNull();

      comp.resolve(ResourceCmp);
      await nav;
      expect(harness.routeNativeElement?.textContent).toBe('res:loaded');
    });
  });

  describe('injection context', () => {
    for (const strategy of ['onRecognize', 'onMatch'] as const) {
      it(`runs loadComponent in the root environment injector for '${strategy}'`, async () => {
        const ROOT_TOKEN = new InjectionToken<string>('ROOT_TOKEN', {
          providedIn: 'root',
          factory: () => 'root-val',
        });
        const ROUTE_TOKEN = new InjectionToken<string>('ROUTE_TOKEN');
        let injectedRoot: string | null = null;
        let injectedRoute: string | null = null;

        await createHarness(
          [
            {
              path: 'parent',
              providers: [{provide: ROUTE_TOKEN, useValue: 'parent-val'}],
              children: [
                {
                  path: 'child',
                  providers: [{provide: ROUTE_TOKEN, useValue: 'child-val'}],
                  loadComponent: () => {
                    injectedRoot = inject(ROOT_TOKEN);
                    injectedRoute = inject(ROUTE_TOKEN, {optional: true});
                    return Promise.resolve(ChildCmp);
                  },
                },
              ],
            },
          ],
          {strategy, url: '/parent/child'},
        );

        expect(injectedRoot as string | null).toBe('root-val');
        expect(injectedRoute).toBeNull();
      });
    }
  });
});
