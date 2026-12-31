/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, DestroyRef, inject, InjectionToken} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {
  Event,
  injectPreloadRoute,
  provideRouter,
  RedirectCommand,
  Route,
  Router,
  RouterConfigOptions,
  RouterFeatures,
  UrlHandlingStrategy,
  withAutoCleanupInjectors,
  withRouterConfig,
} from '@angular/router';

import {timeout, useAutoTick} from '../../private/testing/src/utils';
import {RouterTestingHarness} from '../testing';

@Component({template: 'home'})
class Home {}

@Component({template: 'a'})
class ComponentA {}

@Component({template: 'b'})
class ComponentB {}

describe('injectPreloadRoute', () => {
  useAutoTick();

  async function setup(
    routes: Route[],
    config: RouterConfigOptions = {},
    features: RouterFeatures[] = [],
  ) {
    TestBed.configureTestingModule({
      providers: [provideRouter(routes, withRouterConfig(config), ...features)],
    });
    const harness = await RouterTestingHarness.create();
    const router = TestBed.inject(Router);
    const preload = TestBed.runInInjectionContext(() => injectPreloadRoute());
    return {harness, router, preload};
  }

  describe('code loading', () => {
    it('loads the lazy code of every matched route without running guards or resolvers', async () => {
      const calls: string[] = [];
      const {router, preload} = await setup([
        {
          path: 'lazy',
          loadChildren: async () => {
            calls.push('children');
            return [
              {
                path: 'detail',
                loadComponent: async () => {
                  await timeout(1);
                  calls.push('component');
                  return ComponentA;
                },
                loadConfig: async () => {
                  calls.push('config');
                  return {
                    canActivate: [() => calls.push('canActivate') > 0],
                    resolve: {item: () => calls.push('resolver')},
                  };
                },
              },
            ];
          },
        },
      ]);

      await preload(router.parseUrl('/lazy/detail'));
      expect(calls.sort()).toEqual(['children', 'component', 'config']);

      await router.navigateByUrl('/lazy/detail');
      expect(calls.sort()).toEqual(['canActivate', 'children', 'component', 'config', 'resolver']);
    });

    it('runs loadComponent in the route injector when componentLoadStrategy is deferred', async () => {
      const ROUTE_TOKEN = new InjectionToken<string>('ROUTE_TOKEN');
      let seen: string | undefined;
      const {preload} = await setup([
        {
          path: 'provided',
          providers: [{provide: ROUTE_TOKEN, useValue: 'route-value'}],
          loadComponent: async () => {
            seen = inject(ROUTE_TOKEN);
            return ComponentA;
          },
        },
      ]);

      await preload('/provided');

      expect(seen).toBe('route-value');
    });

    it('loads components while route configs are still loading with onRecognize', async () => {
      const config = Promise.withResolvers<{}>();
      let componentStarted = false;
      const {preload} = await setup(
        [
          {
            path: 'feature',
            loadConfig: () => config.promise,
            loadComponent: async () => {
              componentStarted = true;
              return ComponentA;
            },
          },
        ],
        {componentLoadStrategy: 'onRecognize'},
      );

      const done = preload('/feature');
      await timeout();
      expect(componentStarted).toBeTrue();

      config.resolve({});
      await done;
    });

    it('loads a parent component while its children load with the onMatch strategy', async () => {
      const children = Promise.withResolvers<Route[]>();
      let componentStarted = false;
      const {preload} = await setup(
        [
          {
            path: 'parent',
            loadComponent: async () => {
              componentStarted = true;
              return ComponentA;
            },
            loadChildren: () => children.promise,
          },
        ],
        {componentLoadStrategy: 'onMatch'},
      );

      const done = preload('/parent/child');
      await timeout();
      expect(componentStarted).toBeTrue();

      children.resolve([{path: 'child', component: ComponentB}]);
      await done;
    });
  });

  describe('canMatch and redirects', () => {
    it('runs canMatch guards, skips non-matching siblings and follows redirects', async () => {
      const warn = spyOn(console, 'warn');
      const loaded: string[] = [];
      const {preload} = await setup([
        {
          path: 'feature',
          canMatch: [() => false],
          loadComponent: async () => {
            loaded.push('blocked');
            return ComponentA;
          },
        },
        {
          path: 'feature',
          canMatch: [() => new RedirectCommand(inject(Router).parseUrl('/other'))],
          loadComponent: async () => {
            loaded.push('redirected');
            return ComponentA;
          },
        },
        {
          path: 'thrown',
          canMatch: [
            () => {
              throw new RedirectCommand(inject(Router).parseUrl('/other-thrown'));
            },
          ],
          loadComponent: async () => {
            loaded.push('thrown');
            return ComponentA;
          },
        },
        {
          path: 'other',
          loadComponent: async () => {
            loaded.push('other');
            return ComponentB;
          },
        },
        {
          path: 'other-thrown',
          loadComponent: async () => {
            loaded.push('other-thrown');
            return ComponentB;
          },
        },
      ]);

      await preload('/feature');
      await preload('/thrown');

      expect(loaded).toEqual(['other', 'other-thrown']);
      expect(warn).not.toHaveBeenCalled();
    });

    it('follows redirectTo routes', async () => {
      const loaded: string[] = [];
      const {preload} = await setup([
        {path: 'old', redirectTo: '/new', pathMatch: 'full'},
        {
          path: 'new',
          loadComponent: async () => {
            loaded.push('new');
            return ComponentA;
          },
        },
      ]);

      await preload('/old');

      expect(loaded).toEqual(['new']);
    });
  });

  describe('UrlHandlingStrategy', () => {
    it('applies merge, shouldProcessUrl and extract', async () => {
      const warn = spyOn(console, 'warn');
      const seenParams: Array<Record<string, string>> = [];
      const strategy: UrlHandlingStrategy = {
        shouldProcessUrl: (url) => !url.toString().startsWith('/external'),
        extract: (url) => {
          const copy = TestBed.inject(Router).parseUrl(url.toString());
          delete copy.queryParams['unmanaged'];
          return copy;
        },
        merge: (newUrlPart, rawUrl) => {
          const copy = TestBed.inject(Router).parseUrl(newUrlPart.toString());
          if (rawUrl.queryParams['org'] && !copy.queryParams['org']) {
            copy.queryParams['org'] = rawUrl.queryParams['org'];
          }
          return copy;
        },
      };
      TestBed.configureTestingModule({
        providers: [
          provideRouter([
            {path: '', component: Home},
            {
              path: 'item',
              canMatch: [
                (_route, _segments, snapshot) => {
                  seenParams.push({...snapshot.queryParams});
                  return true;
                },
              ],
              component: ComponentA,
            },
            {
              path: 'to-external',
              canMatch: [() => new RedirectCommand(inject(Router).parseUrl('/external/page'))],
              component: ComponentB,
            },
          ]),
          {provide: UrlHandlingStrategy, useValue: strategy},
        ],
      });
      const harness = await RouterTestingHarness.create();
      await harness.navigateByUrl('/?org=acme');
      const preload = TestBed.runInInjectionContext(() => injectPreloadRoute());

      // Preserves `org` via `merge` and drops `unmanaged` via `extract`.
      await preload('/item?unmanaged=1');
      expect(seenParams).toEqual([{org: 'acme'}]);

      // Skips unmanaged URLs silently (both directly and after a redirect).
      await preload('/external/page');
      await preload('/to-external');
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('errors and teardown', () => {
    it('warns about a URL it cannot preload and never rejects', async () => {
      const warn = spyOn(console, 'warn');
      const {preload} = await setup([
        {
          path: 'failing-component',
          loadComponent: () => Promise.reject(new Error('component failure')),
        },
        {
          path: 'failing-config',
          component: ComponentA,
          loadConfig: () => Promise.reject(new Error('config failure')),
        },
        {
          path: 'loop',
          canMatch: [() => new RedirectCommand(inject(Router).parseUrl('/loop'))],
          component: ComponentA,
        },
      ]);

      await expectAsync(preload('/no-match')).toBeResolved();
      await expectAsync(preload('/failing-component')).toBeResolved();
      await expectAsync(preload('/failing-config')).toBeResolved();
      await expectAsync(preload('/loop')).toBeResolved();

      expect(warn).toHaveBeenCalledTimes(4);
    });

    it('stops cleanly when the injector is destroyed mid-preload or beforehand', async () => {
      const childrenGate = Promise.withResolvers<Route[]>();
      const warn = spyOn(console, 'warn');
      const {preload} = await setup([
        {
          path: 'pending',
          loadChildren: () => childrenGate.promise,
        },
      ]);

      const done = preload('/pending/child');
      await timeout();
      TestBed.resetTestingModule();
      await expectAsync(done).toBeResolved();
      childrenGate.reject(new Error('late failure'));
      await timeout();

      // Calling after destruction resolves silently without throwing or warning.
      await expectAsync(preload('/pending/child')).toBeResolved();
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('in-flight deduplication', () => {
    it('shares an in-flight preload for concurrent calls to the same URL and runs fresh after completion', async () => {
      let canMatchCalls = 0;
      let canMatchGate = Promise.withResolvers<boolean>();
      let componentLoads = 0;
      const {router, preload} = await setup([
        {
          path: 'shared',
          canMatch: [
            () => {
              canMatchCalls++;
              return canMatchGate.promise;
            },
          ],
          loadComponent: async () => {
            componentLoads++;
            return ComponentA;
          },
        },
      ]);

      const first = preload('/shared');
      const second = preload(router.parseUrl('/shared'));
      await timeout();
      expect(canMatchCalls).toBe(1);

      canMatchGate.resolve(true);
      await Promise.all([first, second]);
      expect(componentLoads).toBe(1);

      // Subsequent calls after completion re-run matching so dynamic canMatch stays fresh.
      canMatchGate = Promise.withResolvers<boolean>();
      const third = preload('/shared');
      await timeout();
      expect(canMatchCalls).toBe(2);

      canMatchGate.resolve(true);
      await third;
      expect(componentLoads).toBe(1);
    });
  });

  describe('with active routes', () => {
    it('defers injector cleanup across concurrent preloads and keeps child injectors valid for navigation', async () => {
      const PARENT_TOKEN = new InjectionToken<string>('PARENT_TOKEN');
      const CHILD_TOKEN = new InjectionToken<string>('CHILD_TOKEN');

      @Component({template: `{{ parentVal }}:{{ childVal }}`})
      class ChildCmp {
        readonly parentVal = inject(PARENT_TOKEN);
        readonly childVal = inject(CHILD_TOKEN);
      }

      const gateA = Promise.withResolvers<Route[]>();
      const gateAStarted = Promise.withResolvers<void>();
      const gateB = Promise.withResolvers<Route[]>();
      const gateBStarted = Promise.withResolvers<void>();
      const events: string[] = [];
      const warn = spyOn(console, 'warn');

      const {harness, router, preload} = await setup(
        [
          {path: '', component: Home},
          {
            path: 'leaving',
            component: ComponentA,
            providers: [
              {
                provide: PARENT_TOKEN,
                useFactory: () => {
                  inject(DestroyRef).onDestroy(() => events.push('leaving-destroyed'));
                  return 'leaving';
                },
              },
            ],
            resolve: {init: () => inject(PARENT_TOKEN)},
          },
          {path: 'other', component: ComponentA},
          {
            path: 'parent-a',
            providers: [{provide: PARENT_TOKEN, useValue: 'parent-a'}],
            children: [
              {
                path: 'lazy',
                loadChildren: () => {
                  gateAStarted.resolve();
                  return gateA.promise;
                },
              },
            ],
          },
          {
            path: 'parent-b',
            providers: [{provide: PARENT_TOKEN, useValue: 'parent-b'}],
            children: [
              {
                path: 'lazy',
                loadChildren: () => {
                  gateBStarted.resolve();
                  return gateB.promise;
                },
              },
            ],
          },
        ],
        {},
        [withAutoCleanupInjectors()],
      );

      await harness.navigateByUrl('/leaving');

      const doneA = preload('/parent-a/lazy');
      const doneB = preload('/parent-b/lazy');
      await Promise.all([gateAStarted.promise, gateBStarted.promise]);

      // Navigating away triggers NavigationEnd while both preloads are mid-match.
      await harness.navigateByUrl('/other');
      expect(events).toEqual([]);

      gateA.resolve([
        {
          path: '',
          providers: [{provide: CHILD_TOKEN, useValue: 'child-a'}],
          component: ChildCmp,
        },
      ]);
      await doneA;
      // Still one preload in flight, so deferred cleanup has not run yet.
      expect(events).toEqual([]);

      gateB.resolve([
        {
          path: '',
          providers: [{provide: CHILD_TOKEN, useValue: 'child-b'}],
          component: ChildCmp,
        },
      ]);
      await doneB;
      // Both preloads settled; deferred cleanup destroys the unused `/leaving` injector.
      expect(events).toEqual(['leaving-destroyed']);
      expect(warn).not.toHaveBeenCalled();

      // Navigating to the preloaded route works without a destroyed parent injector (NG0205).
      await harness.navigateByUrl('/parent-a/lazy');
      expect(router.url).toBe('/parent-a/lazy');
      expect(harness.routeNativeElement?.textContent).toBe('parent-a:child-a');
    });

    it('does not emit navigation events or disturb a navigation in flight', async () => {
      const resolver = Promise.withResolvers<string>();
      const {router, preload} = await setup([
        {path: '', component: Home},
        {path: 'slow', component: ComponentA, resolve: {item: () => resolver.promise}},
        {path: 'preloaded', component: ComponentB},
      ]);
      const navigated = router.navigateByUrl('/slow');
      await timeout();
      const events: Event[] = [];
      router.events.subscribe((e) => events.push(e));

      await preload('/preloaded');

      expect(events).toEqual([]);
      resolver.resolve('value');
      await expectAsync(navigated).toBeResolvedTo(true);
      expect(router.url).toBe('/slow');
    });
  });
});
