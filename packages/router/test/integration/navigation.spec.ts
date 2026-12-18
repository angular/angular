/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Location, PlatformNavigation} from '@angular/common';
import {ApplicationRef, Component, inject, signal} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {timeout} from '@angular/private/testing';
import {RouterTestingHarness} from '@angular/router/testing';
import {BehaviorSubject, filter, firstValueFrom} from 'rxjs';
import {
  ActivatedRoute,
  ActivationStart,
  Event,
  GuardsCheckStart,
  Navigation,
  NavigationCancel,
  NavigationCancellationCode,
  NavigationEnd,
  NavigationError,
  NavigationStart,
  Params,
  provideRouter,
  RedirectCommand,
  ResolveStart,
  Router,
  RouterLink,
  Routes,
  withRouterConfig,
} from '../../src';
import {
  advance,
  createRoot,
  expectEvents,
  onlyNavigationStartAndEnd,
  RelativeLinkCmp,
  RootCmp,
  ROUTER_DIRECTIVES,
  SimpleCmp,
} from './integration_helpers';

export async function navigationIntegrationTestSuite(
  browserAPI: 'history' | 'navigation',
): Promise<void> {
  function setup(routes?: Routes): Router {
    TestBed.configureTestingModule({
      providers: [
        provideRouter(
          routes ?? [
            {
              path: '**',
              component: class {},
            },
          ],
        ),
      ],
    });
    return TestBed.inject(Router);
  }
  describe('navigation', () => {
    it('should navigate to the current URL', async () => {
      TestBed.configureTestingModule({
        providers: [provideRouter([], withRouterConfig({onSameUrlNavigation: 'reload'}))],
      });
      const router = TestBed.inject(Router);
      router.resetConfig([
        {path: '', component: SimpleCmp},
        {path: 'simple', component: SimpleCmp},
      ]);

      const events: (NavigationStart | NavigationEnd)[] = [];
      router.events.subscribe((e) => onlyNavigationStartAndEnd(e) && events.push(e));

      router.navigateByUrl('/simple');
      await timeout();

      router.navigateByUrl('/simple');
      await timeout();

      expectEvents(events, [
        [NavigationStart, '/simple'],
        [NavigationEnd, '/simple'],
        [NavigationStart, '/simple'],
        [NavigationEnd, '/simple'],
      ]);
    });

    it('should override default onSameUrlNavigation with extras (ignore => reload)', async () => {
      TestBed.configureTestingModule({
        providers: [provideRouter([], withRouterConfig({onSameUrlNavigation: 'ignore'}))],
      });
      const router = TestBed.inject(Router);
      router.resetConfig([
        {path: '', component: SimpleCmp},
        {path: 'simple', component: SimpleCmp},
      ]);

      const events: (NavigationStart | NavigationEnd)[] = [];
      router.events.subscribe((e) => onlyNavigationStartAndEnd(e) && events.push(e));

      await router.navigateByUrl('/simple');
      await router.navigateByUrl('/simple');
      // By default, the second navigation is ignored
      expectEvents(events, [
        [NavigationStart, '/simple'],
        [NavigationEnd, '/simple'],
      ]);
      await router.navigateByUrl('/simple', {onSameUrlNavigation: 'reload'});
      // We overrode the `onSameUrlNavigation` value. This navigation should be processed.
      expectEvents(events, [
        [NavigationStart, '/simple'],
        [NavigationEnd, '/simple'],
        [NavigationStart, '/simple'],
        [NavigationEnd, '/simple'],
      ]);
    });

    it('should override default onSameUrlNavigation with extras (reload => ignore)', async () => {
      TestBed.configureTestingModule({
        providers: [provideRouter([], withRouterConfig({onSameUrlNavigation: 'reload'}))],
      });
      const router = TestBed.inject(Router);
      router.resetConfig([
        {path: '', component: SimpleCmp},
        {path: 'simple', component: SimpleCmp},
      ]);

      const events: (NavigationStart | NavigationEnd)[] = [];
      router.events.subscribe((e) => onlyNavigationStartAndEnd(e) && events.push(e));

      await router.navigateByUrl('/simple');
      await router.navigateByUrl('/simple');
      expectEvents(events, [
        [NavigationStart, '/simple'],
        [NavigationEnd, '/simple'],
        [NavigationStart, '/simple'],
        [NavigationEnd, '/simple'],
      ]);

      events.length = 0;
      await router.navigateByUrl('/simple', {onSameUrlNavigation: 'ignore'});
      expectEvents(events, []);
    });

    it('should set transient navigation info', async () => {
      let observedInfo: unknown;
      const router = TestBed.inject(Router);
      router.resetConfig([
        {
          path: 'simple',
          component: SimpleCmp,
          canActivate: [
            () => {
              observedInfo = inject(Router).currentNavigation()?.extras?.info;
              return true;
            },
          ],
        },
      ]);

      await router.navigateByUrl('/simple', {info: 'navigation info'});
      expect(observedInfo).toEqual('navigation info');
    });

    it('should set transient navigation info for routerlink', async () => {
      let observedInfo: unknown;
      const router = TestBed.inject(Router);
      router.resetConfig([
        {
          path: 'simple',
          component: SimpleCmp,
          canActivate: [
            () => {
              observedInfo = inject(Router).currentNavigation()?.extras?.info;
              return true;
            },
          ],
        },
      ]);
      @Component({
        imports: [RouterLink],
        template: `<a #simpleLink [routerLink]="'/simple'" [info]="simpleLink"></a>`,
      })
      class App {}

      const fixture = TestBed.createComponent(App);
      fixture.autoDetectChanges();
      const anchor = fixture.nativeElement.querySelector('a');
      anchor.click();
      await fixture.whenStable();

      // An example use-case might be to pass the clicked link along with the navigation
      // information
      expect(observedInfo).toBeInstanceOf(HTMLAnchorElement);
    });

    it('should make transient navigation info available in redirect', async () => {
      let observedInfo: unknown;
      const router = TestBed.inject(Router);
      router.resetConfig([
        {
          path: 'redirect',
          component: SimpleCmp,
          canActivate: [() => inject(Router).parseUrl('/simple')],
        },
        {
          path: 'simple',
          component: SimpleCmp,
          canActivate: [
            () => {
              observedInfo = inject(Router).currentNavigation()?.extras?.info;
              return true;
            },
          ],
        },
      ]);

      await router.navigateByUrl('/redirect', {info: 'navigation info'});
      expect(observedInfo).toBe('navigation info');
      expect(router.url).toEqual('/simple');
    });

    it('should ignore empty paths in relative links', async () => {
      const router = TestBed.inject(Router);
      router.resetConfig([
        {
          path: 'foo',
          children: [{path: 'bar', children: [{path: '', component: RelativeLinkCmp}]}],
        },
      ]);

      const fixture = await createRoot(router, RootCmp);

      router.navigateByUrl('/foo/bar');
      await advance(fixture);

      const link = fixture.nativeElement.querySelector('a');
      expect(link.getAttribute('href')).toEqual('/foo/simple');
    });

    it('should set the restoredState to null when executing imperative navigations', async () => {
      const router = TestBed.inject(Router);
      router.resetConfig([
        {path: '', component: SimpleCmp},
        {path: 'simple', component: SimpleCmp},
      ]);

      const fixture = await createRoot(router, RootCmp);
      let event: NavigationStart;
      router.events.subscribe((e) => {
        if (e instanceof NavigationStart) {
          event = e;
        }
      });

      router.navigateByUrl('/simple');
      await timeout();

      expect(event!.navigationTrigger).toEqual('imperative');
      expect(event!.restoredState).toEqual(null);
    });

    it('should set history.state if passed using imperative navigation', async () => {
      const router = TestBed.inject(Router);
      const location = TestBed.inject(Location);
      router.resetConfig([
        {path: '', component: SimpleCmp},
        {path: 'simple', component: SimpleCmp},
      ]);

      const fixture = await createRoot(router, RootCmp);
      let navigation: Navigation = null!;
      router.events.subscribe((e) => {
        if (e instanceof NavigationStart) {
          navigation = router.currentNavigation()!;
        }
      });

      router.navigateByUrl('/simple', {state: {foo: 'bar'}});
      await timeout();

      const state = location.getState() as any;
      expect(state.foo).toBe('bar');
      expect(state).toEqual({foo: 'bar', navigationId: 2});
      expect(navigation.extras.state).toBeDefined();
      expect(navigation.extras.state).toEqual({foo: 'bar'});
    });

    it('should set history.state when navigation with browser back and forward', async () => {
      const router = TestBed.inject(Router);
      const location = TestBed.inject(Location);
      router.resetConfig([
        {path: '', component: SimpleCmp},
        {path: 'simple', component: SimpleCmp},
      ]);

      const fixture = await createRoot(router, RootCmp);
      let navigation: Navigation = null!;
      router.events.subscribe((e) => {
        if (e instanceof NavigationStart) {
          navigation = <Navigation>router.currentNavigation()!;
        }
      });

      let state: Record<string, string> = {foo: 'bar'};
      router.navigateByUrl('/simple', {state});
      await timeout();
      location.back();
      await timeout();
      location.forward();
      await timeout();

      expect(navigation.extras.state).toBeDefined();
      expect(navigation.extras.state).toEqual(state);

      // Manually set state rather than using navigate()
      state = {foo: 'replaced'};
      location.replaceState(location.path(), '', state);
      await timeout();
      location.back();
      await timeout();
      location.forward();
      await timeout();

      expect(navigation.extras.state).toBeDefined();
      expect(navigation.extras.state).toEqual(state);
    });

    it('should navigate correctly when using `Location#historyGo', async () => {
      const router = TestBed.inject(Router);
      const location = TestBed.inject(Location);
      router.resetConfig([
        {path: 'first', component: SimpleCmp},
        {path: 'second', component: SimpleCmp},
      ]);

      await createRoot(router, RootCmp);

      router.navigateByUrl('/first');
      await timeout();
      router.navigateByUrl('/second');
      await timeout();
      expect(router.url).toEqual('/second');

      location.historyGo(-1);
      await timeout();
      expect(router.url).toEqual('/first');

      location.historyGo(1);
      await timeout();
      expect(router.url).toEqual('/second');

      location.historyGo(-100);
      await timeout();
      expect(router.url).toEqual('/second');

      location.historyGo(100);
      await timeout();
      expect(router.url).toEqual('/second');

      location.historyGo(0);
      await timeout();
      expect(router.url).toEqual('/second');

      location.historyGo();
      await timeout();
      expect(router.url).toEqual('/second');
    });

    it('should not error if state is not {[key: string]: any}', async () => {
      const router = TestBed.inject(Router);
      const location = TestBed.inject(Location);
      router.resetConfig([
        {path: '', component: SimpleCmp},
        {path: 'simple', component: SimpleCmp},
      ]);

      const fixture = await createRoot(router, RootCmp);
      let navigation: Navigation = null!;
      router.events.subscribe((e) => {
        if (e instanceof NavigationStart) {
          navigation = <Navigation>router.currentNavigation()!;
        }
      });

      location.replaceState('', '', 42);
      router.navigateByUrl('/simple');
      await timeout();
      location.back();
      await advance(fixture);

      // Angular does not support restoring state to the primitive.
      expect(navigation.extras.state).toEqual(undefined);
      // On a traversal, we really can't add state when using the navigation API.
      // A traversal is a strict restoration of a previous state. To add our own state to the entry,
      // we would need to perform a replaceState under the hood, and that would cancel/reject
      // the traversal NavigateEvent and break scroll and focus restoration.
      if (browserAPI === 'history') {
        expect((location.getState() as any).navigationId).toBeDefined();
      }
    });

    it('should not pollute browser history when replaceUrl is set to true', async () => {
      const router = TestBed.inject(Router);
      const location = TestBed.inject(Location);
      router.resetConfig([
        {path: '', component: SimpleCmp},
        {path: 'a', component: SimpleCmp},
        {path: 'b', component: SimpleCmp},
      ]);

      await createRoot(router, RootCmp);

      const replaceSpy = spyOn(location, 'replaceState');
      router.navigateByUrl('/a', {replaceUrl: true});
      router.navigateByUrl('/b', {replaceUrl: true});
      await timeout();

      if (browserAPI === 'history') {
        expect(replaceSpy.calls.count()).toEqual(1);
      } else {
        expect(TestBed.inject(PlatformNavigation).entries().length).toBe(1);
      }
    });

    it('should skip navigation if another navigation is already scheduled', async () => {
      const router = TestBed.inject(Router);
      const location = TestBed.inject(Location);
      router.resetConfig([
        {path: '', component: SimpleCmp},
        {path: 'a', component: SimpleCmp},
        {path: 'b', component: SimpleCmp},
      ]);

      const fixture = await createRoot(router, RootCmp);

      router.navigate(['/a'], {
        queryParams: {a: true},
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });
      router.navigate(['/b'], {
        queryParams: {b: true},
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });
      await timeout();

      /**
       * Why do we have '/b?b=true' and not '/b?a=true&b=true'?
       *
       * This is because the router has the right to stop a navigation mid-flight if another
       * navigation has been already scheduled. This is why we can use a top-level guard
       * to perform redirects. Calling `navigate` in such a guard will stop the navigation, and
       * the components won't be instantiated.
       *
       * This is a fundamental property of the router: it only cares about its latest state.
       *
       * This means that components should only map params to something else, not reduce them.
       * In other words, the following component is asking for trouble:
       *
       * ```
       * class MyComponent {
       *  constructor(a: ActivatedRoute) {
       *    a.params.scan(...)
       *  }
       * }
       * ```
       *
       * This also means "queryParamsHandling: 'merge'" should only be used to merge with
       * long-living query parameters (e.g., debug).
       */
      expect(router.url).toEqual('/b?b=true');
    });

    it('cancels navigation immediately if navigation happens during activation', async () => {
      @Component({template: ''})
      class NavigatingComponent {
        constructor() {
          inject(Router).navigateByUrl('/b');
        }
      }
      const router = setup([
        {path: 'a', component: NavigatingComponent},
        {path: 'b', component: SimpleCmp},
      ]);
      const events: Event[] = [];
      router.events.subscribe((e: Event) => {
        events.push(e);
      });

      await RouterTestingHarness.create('/a');
      await TestBed.inject(ApplicationRef).whenStable();

      expect(router.url).toEqual('/b');
      const navigationCancel = events.find(
        (e) => e instanceof NavigationCancel,
      ) as NavigationCancel;
      expect(navigationCancel).toBeDefined();
      expect(navigationCancel.url).toEqual('/a');
      expect(navigationCancel.code).toEqual(NavigationCancellationCode.SupersededByNewNavigation);
    });

    it('updates child route queryParams when parent queryParams triggers a same-url skipLocationChange navigation during activation', async () => {
      @Component({
        template: '{{ measure() }}',
      })
      class ChildCmp {
        private readonly route = inject(ActivatedRoute);
        private readonly router = inject(Router);
        readonly measure = signal('');

        constructor() {
          this.route.parent!.queryParams.subscribe(() => {
            this.router.navigate([], {
              queryParams: {view: undefined},
              queryParamsHandling: 'merge',
              skipLocationChange: true,
            });
          });
          this.route.queryParams.subscribe((qp) => {
            this.measure.set(qp['measure'] ?? 'debt');
          });
        }
      }

      const router = setup([
        {
          path: 'parent/:id',
          component: RootCmp,
          children: [{path: 'child', component: ChildCmp}],
        },
      ]);
      const harness = await RouterTestingHarness.create('/parent/1/child');
      expect(harness.fixture.nativeElement.textContent).toBe('debt');

      await router.navigate([], {
        queryParams: {measure: 'issues'},
        queryParamsHandling: 'merge',
        skipLocationChange: true,
      });
      await harness.fixture.whenStable();

      expect(harness.fixture.nativeElement.textContent).toBe('issues');
    });

    it('cancels navigation immediately if navigation happens during guard execution', async () => {
      const router = setup([
        {
          path: 'a',
          component: SimpleCmp,
          canActivate: [
            () => {
              inject(Router).navigateByUrl('/b');
              return true;
            },
          ],
        },
        {path: 'b', component: SimpleCmp},
      ]);
      const events: Event[] = [];
      router.events.subscribe((e: Event) => {
        events.push(e);
      });

      await RouterTestingHarness.create('/a');
      await TestBed.inject(ApplicationRef).whenStable();

      expect(router.url).toEqual('/b');
      const navigationCancel = events.find(
        (e) => e instanceof NavigationCancel,
      ) as NavigationCancel;
      expect(navigationCancel).toBeDefined();
      // bizarrely, the ActivationStart fires during guard execution and before GuardsCheckEnd...
      expect(events[events.indexOf(navigationCancel) - 1]).toBeInstanceOf(ActivationStart);
      expect(navigationCancel.url).toEqual('/a');
      expect(navigationCancel.code).toEqual(NavigationCancellationCode.SupersededByNewNavigation);
    });

    it('cancels navigation immediately if navigation happens during guard event', async () => {
      // Note, this isn't exactly a spec of how it _should_ work, but a spec of how it _does_ work today
      // so we don't unintentionally break it.
      const guardSpy = jasmine.createSpy('guard spy');
      guardSpy.and.returnValue(true);
      const router = setup([
        {
          path: 'a',
          component: SimpleCmp,
          canActivate: [guardSpy],
        },
        {path: 'b', component: SimpleCmp},
      ]);
      const events: Event[] = [];
      router.events.subscribe((e: Event) => {
        events.push(e);
        if (
          e instanceof GuardsCheckStart &&
          router.currentNavigation()?.initialUrl.toString() === '/a'
        ) {
          router.navigateByUrl('/b');
        }
      });

      await RouterTestingHarness.create('/a');
      await TestBed.inject(ApplicationRef).whenStable();

      expect(router.url).toEqual('/b');
      const navigationCancel = events.find(
        (e) => e instanceof NavigationCancel,
      ) as NavigationCancel;
      expect(navigationCancel).toBeDefined();
      expect(events[events.indexOf(navigationCancel) - 1]).toBeInstanceOf(GuardsCheckStart);
      expect(guardSpy).not.toHaveBeenCalled();
      expect(navigationCancel.url).toEqual('/a');
      expect(navigationCancel.code).toEqual(NavigationCancellationCode.SupersededByNewNavigation);
    });

    it('cancels navigation immediately if navigation happens during ResolveStart event', async () => {
      // Note, this isn't exactly a spec of how it _should_ work, but a spec of how it _does_ work today
      // so we don't unintentionally break it.
      const resolveSpy = jasmine.createSpy('resolve spy');
      resolveSpy.and.returnValue(true);
      const router = setup([
        {
          path: 'a',
          component: SimpleCmp,
          resolve: {d: resolveSpy},
        },
        {path: 'b', component: SimpleCmp},
      ]);
      const events: Event[] = [];
      router.events.subscribe((e: Event) => {
        events.push(e);
        if (
          e instanceof ResolveStart &&
          router.currentNavigation()?.initialUrl.toString() === '/a'
        ) {
          router.navigateByUrl('/b');
        }
      });

      await RouterTestingHarness.create('/a');
      await TestBed.inject(ApplicationRef).whenStable();

      expect(router.url).toEqual('/b');
      const navigationCancel = events.find(
        (e) => e instanceof NavigationCancel,
      ) as NavigationCancel;
      expect(navigationCancel).toBeDefined();
      expect(events[events.indexOf(navigationCancel) - 1]).toBeInstanceOf(ResolveStart);
      expect(resolveSpy).not.toHaveBeenCalled();
      expect(navigationCancel.url).toEqual('/a');
      expect(navigationCancel.code).toEqual(NavigationCancellationCode.SupersededByNewNavigation);
    });
  });

  describe('should execute navigations serially', () => {
    let log: Array<string | Params> = [];

    beforeEach(() => {
      log = [];
    });

    describe('route activation', () => {
      @Component({
        template: '<router-outlet></router-outlet>',
        imports: [ROUTER_DIRECTIVES],
      })
      class Parent {
        constructor(route: ActivatedRoute) {
          route.params.subscribe((s: Params) => {
            log.push(s);
          });
        }
      }

      @Component({
        template: `
          <router-outlet (deactivate)="logDeactivate('primary')"></router-outlet>
          <router-outlet name="first" (deactivate)="logDeactivate('first')"></router-outlet>
          <router-outlet name="second" (deactivate)="logDeactivate('second')"></router-outlet>
        `,
        imports: [ROUTER_DIRECTIVES],
      })
      class NamedOutletHost {
        logDeactivate(route: string) {
          log.push(route + ' deactivate');
        }
      }

      @Component({
        template: 'child1',
      })
      class Child1 {
        constructor() {
          log.push('child1 constructor');
        }
        ngOnDestroy() {
          log.push('child1 destroy');
        }
      }

      @Component({
        template: 'child2',
      })
      class Child2 {
        constructor() {
          log.push('child2 constructor');
        }
        ngOnDestroy() {
          log.push('child2 destroy');
        }
      }

      @Component({
        template: 'child3',
      })
      class Child3 {
        constructor() {
          log.push('child3 constructor');
        }
        ngOnDestroy() {
          log.push('child3 destroy');
        }
      }

      it('should advance the parent route after deactivating its children', async () => {
        const router = TestBed.inject(Router);
        const location = TestBed.inject(Location);
        const fixture = await createRoot(router, RootCmp);

        router.resetConfig([
          {
            path: 'parent/:id',
            component: Parent,
            children: [
              {path: 'child1', component: Child1},
              {path: 'child2', component: Child2},
            ],
          },
        ]);

        router.navigateByUrl('/parent/1/child1');
        await advance(fixture);

        router.navigateByUrl('/parent/2/child2');
        await advance(fixture);

        expect(location.path()).toEqual('/parent/2/child2');
        expect(log).toEqual([
          {id: '1'},
          'child1 constructor',
          'child1 destroy',
          {id: '2'},
          'child2 constructor',
        ]);
      });

      it('should deactivate outlet children with componentless parent', async () => {
        const router = TestBed.inject(Router);
        const fixture = await createRoot(router, RootCmp);

        router.resetConfig([
          {
            path: 'named-outlets',
            component: NamedOutletHost,
            children: [
              {
                path: 'home',
                children: [
                  {path: '', component: Child1, outlet: 'first'},
                  {path: '', component: Child2, outlet: 'second'},
                  {path: 'primary', component: Child3},
                ],
              },
              {
                path: 'about',
                children: [
                  {path: '', component: Child1, outlet: 'first'},
                  {path: '', component: Child2, outlet: 'second'},
                ],
              },
            ],
          },
          {
            path: 'other',
            component: Parent,
          },
        ]);

        router.navigateByUrl('/named-outlets/home/primary');
        await advance(fixture);
        expect(log).toEqual([
          'child3 constructor', // primary outlet always first
          'child1 constructor',
          'child2 constructor',
        ]);
        log.length = 0;

        router.navigateByUrl('/named-outlets/about');
        await advance(fixture);
        expect(log).toEqual([
          'child3 destroy',
          'primary deactivate',
          'child1 destroy',
          'first deactivate',
          'child2 destroy',
          'second deactivate',
          'child1 constructor',
          'child2 constructor',
        ]);
        log.length = 0;

        router.navigateByUrl('/other');
        await advance(fixture);
        expect(log).toEqual([
          'child1 destroy',
          'first deactivate',
          'child2 destroy',
          'second deactivate',
          // route param subscription from 'Parent' component
          {},
        ]);
      });

      it('should work between aux outlets under two levels of empty path parents', async () => {
        const router = TestBed.inject(Router);
        router.resetConfig([
          {
            path: '',
            children: [
              {
                path: '',
                component: NamedOutletHost,
                children: [
                  {path: 'one', component: Child1, outlet: 'first'},
                  {path: 'two', component: Child2, outlet: 'first'},
                ],
              },
            ],
          },
        ]);

        const fixture = await createRoot(router, RootCmp);

        router.navigateByUrl('/(first:one)');
        await advance(fixture);
        expect(log).toEqual(['child1 constructor']);

        log.length = 0;
        router.navigateByUrl('/(first:two)');
        await advance(fixture);
        expect(log).toEqual(['child1 destroy', 'first deactivate', 'child2 constructor']);
      });
    });

    it('should not wait for prior navigations to start a new navigation', async () => {
      const router = TestBed.inject(Router);
      const location = TestBed.inject(Location);
      const fixture = await createRoot(router, RootCmp);
      const trueRightAway = () => {
        log.push('trueRightAway');
        return true;
      };
      const trueIn2Seconds = () => {
        log.push('trueIn2Seconds-start');
        return new Promise<boolean>((res) => {
          setTimeout(() => {
            log.push('trueIn2Seconds-end');
            res(true);
          }, 20);
        });
      };
      router.resetConfig([
        {path: 'a', component: SimpleCmp, canActivate: [trueRightAway, trueIn2Seconds]},
        {path: 'b', component: SimpleCmp, canActivate: [trueRightAway, trueIn2Seconds]},
      ]);

      router.navigateByUrl('/a');
      await timeout(1);
      fixture.detectChanges();

      router.navigateByUrl('/b');
      await timeout(1); // 2
      fixture.detectChanges();

      expect(log).toEqual([
        'trueRightAway',
        'trueIn2Seconds-start',
        'trueRightAway',
        'trueIn2Seconds-start',
      ]);

      await timeout(20); // 22
      fixture.detectChanges();

      expect(log).toEqual([
        'trueRightAway',
        'trueIn2Seconds-start',
        'trueRightAway',
        'trueIn2Seconds-start',
        'trueIn2Seconds-end',
        'trueIn2Seconds-end',
      ]);
    });
  });

  describe('abort an ongoing navigation', () => {
    it('resolves the promise, clears current navigation, and send NavigationCancel', async () => {
      const router = setup();
      const replay = new BehaviorSubject<Event | null>(null);
      router.events.subscribe(replay);

      const navigationPromise = router.navigateByUrl('a');
      router.currentNavigation()!.abort();

      expect(router.getCurrentNavigation()).toBe(null);
      expect(router.currentNavigation()).toBe(null);
      await expectAsync(navigationPromise).toBeResolvedTo(false);
      expect(replay.value).toBeInstanceOf(NavigationCancel);
    });

    it('does not result in errors if the navigation enters activation stage or has finished', async () => {
      @Component({template: ''})
      class Aborting {
        constructor() {
          inject(Router).currentNavigation()!.abort();
        }
      }
      const router = setup([{path: '**', component: Aborting}]);
      const events = [] as Event[];
      router.events.subscribe({next: (e) => void events.push(e)});

      const navigationPromise = (await RouterTestingHarness.create()).navigateByUrl('/abc');
      const navigation = router.currentNavigation()!;
      await navigationPromise;

      expect(events.at(-1)).toBeInstanceOf(NavigationEnd);
      expect(events.some((e) => e instanceof NavigationCancel)).toBeFalse();
      expect(events.some((e) => e instanceof NavigationError)).toBeFalse();
      expect(router.url).toEqual('/abc');

      // Aborting after navigation complete does not result in new events or errors
      const currentEventsLength = events.length;
      navigation.abort();
      navigation.abort();
      navigation.abort();
      navigation.abort();
      expect(events.length).toEqual(currentEventsLength);
    });

    it('does not result in errors if the navigation enters navigation already canceled from guards', async () => {
      const router = setup([{path: '**', component: class {}, canActivate: [() => false]}]);
      const events = [] as Event[];
      router.events.subscribe({next: (e) => void events.push(e)});

      const navigationPromise = router.navigateByUrl('/abc')!;
      const navigation = router.currentNavigation()!;
      await navigationPromise;

      expect(events.at(-1)).toBeInstanceOf(NavigationCancel);

      // Aborting after navigation complete does not result in new events or errors
      const currentEventsLength = events.length;
      navigation.abort();
      navigation.abort();
      navigation.abort();
      navigation.abort();
      expect(events.length).toEqual(currentEventsLength);
    });

    it('does not result in double cancellation if activate guard aborts and returns', async () => {
      const router = setup([
        {
          path: '**',
          component: class {},
          canActivate: [
            () => {
              inject(Router).currentNavigation()!.abort();
              return false;
            },
          ],
        },
      ]);
      const events = [] as Event[];
      router.events.subscribe({next: (e) => void events.push(e)});

      await router.navigateByUrl('/abc')!;

      expect(events.at(-2)).toBeInstanceOf(ActivationStart);
      expect(events.at(-1)).toBeInstanceOf(NavigationCancel);
    });

    it('does not result in double cancellation if match guard aborts and returns', async () => {
      const router = setup([
        {
          path: '**',
          component: class {},
          canMatch: [
            () => {
              inject(Router).currentNavigation()!.abort();
              return false;
            },
          ],
        },
      ]);
      const events = [] as Event[];
      router.events.subscribe({next: (e) => void events.push(e)});

      await router.navigateByUrl('/abc')!;

      expect(events.length).toBe(2);
      expect(events[0]).toBeInstanceOf(NavigationStart);
      expect(events[1]).toBeInstanceOf(NavigationCancel);
    });

    it('does not result in cancelation if the navigation was already redirected', async () => {
      const router = setup([
        {
          path: 'initial',
          component: class {},
          canActivate: [() => new RedirectCommand(router.parseUrl('/other'))],
        },
        {
          path: 'other',
          component: class {},
        },
      ]);
      const events = [] as Event[];
      router.events.subscribe({next: (e) => void events.push(e)});

      const navigationPromise = router.navigateByUrl('/initial')!;
      const navigation = router.currentNavigation()!;
      // wait for NavigationStart from the redirecting navigation
      await firstValueFrom(router.events.pipe(filter((e) => e instanceof NavigationStart)));
      // abort the original navigation
      navigation.abort();
      await navigationPromise;

      expect(events.at(-1)).toBeInstanceOf(NavigationEnd);
      expect(router.url).toEqual('/other');
      const cancellations = events.filter((e) => e instanceof NavigationCancel);
      expect(cancellations.length).toBe(1);
      expect(cancellations[0].code).toEqual(NavigationCancellationCode.Redirect);
      expect(events.some((e) => e instanceof NavigationError)).toBeFalse();
    });

    it('can abort in while guards are executing and prevents later guards and resolvers from running', async () => {
      let canActivateCalled = false;
      let resolveCalled = false;
      const router = setup([
        {
          path: '**',
          canMatch: [() => new Promise<boolean>(() => {})],
          component: class {},
          canActivate: [
            () => {
              canActivateCalled = true;
            },
          ],
          resolve: {
            someData: () => {
              resolveCalled = true;
            },
          },
        },
      ]);
      const events = [] as Event[];
      router.events.subscribe({next: (e) => void events.push(e)});

      const navigationPromise = router.navigateByUrl('/abc123');
      // wait one macrotask to ensure we're in the canMatch guard
      await timeout();
      router.currentNavigation()?.abort();

      expect(events.at(-1)).toBeInstanceOf(NavigationCancel);
      await expectAsync(navigationPromise).toBeResolvedTo(false);
      expect(canActivateCalled).toBe(false);
      expect(resolveCalled).toBe(false);
    });
  });
}
