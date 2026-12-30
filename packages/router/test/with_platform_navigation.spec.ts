/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {TestBed} from '@angular/core/testing';
import {
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  NavigationSkipped,
  NavigationStart,
  provideRouter,
  RedirectCommand,
  Event,
  Router,
  RouterOutlet,
  UrlSerializer,
  DefaultUrlSerializer,
  UrlTree,
  Params,
} from '../src';
import {filter, firstValueFrom} from 'rxjs';
import {withExperimentalPlatformNavigation, withRouterConfig} from '../src/provide_router';
import {withBody, useAutoTick, timeout} from '@angular/private/testing';
import {
  PlatformLocation,
  Location,
  PlatformNavigation,
  BrowserPlatformLocation,
  ɵPRECOMMIT_HANDLER_SUPPORTED as PRECOMMIT_HANDLER_SUPPORTED,
} from '@angular/common';
import {
  ɵFakeNavigation as FakeNavigation,
  ɵFakeNavigationPlatformLocation as FakeNavigationPlatformLocation,
  provideLocationMocks,
  MOCK_PLATFORM_LOCATION_CONFIG,
} from '@angular/common/testing';
import {Component, DestroyRef, inject, Provider} from '@angular/core';

/// <reference types="dom-navigation" />

function isFirefox() {
  const userAgent = navigator.userAgent.toLowerCase();
  if (userAgent.indexOf('firefox') != -1) {
    return true;
  }
  return false;
}

describe('withPlatformNavigation feature', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([], withExperimentalPlatformNavigation())],
    });
  });

  it('provides FakeNavigation by default', () => {
    expect(TestBed.inject(PlatformNavigation)).toBeInstanceOf(FakeNavigation);
  });

  it('provides FakeNavigationPlatformLocation by default', () => {
    expect(TestBed.inject(PlatformLocation)).toBeInstanceOf(FakeNavigationPlatformLocation);
  });

  describe('ensures location information is synced with navigation', () => {
    let location: Location;
    let navigation: PlatformNavigation;
    beforeEach(() => {
      location = TestBed.inject(Location);
      navigation = TestBed.inject(PlatformNavigation);
    });

    it('state changes via location are reflected in navigation', () => {
      location.go('/a', undefined, {someState: 'someValue'});
      expect(navigation.currentEntry!.getState()).toEqual(
        jasmine.objectContaining({someState: 'someValue'}),
      );
    });

    it('state changes via navigation are reflected in location', () => {
      navigation.navigate('/b', {state: {otherState: 'otherValue'}});
      expect(location.getState()).toEqual(jasmine.objectContaining({otherState: 'otherValue'}));
    });

    it('onurlchange tracks changes from navigation API', async () => {
      let changed = false;
      location.onUrlChange(() => {
        changed = true;
      });

      navigation.navigate('/c');
      expect(changed).toBeTrue();
    });

    it('onurlchange cleanup called twice does not unregister other listeners', () => {
      const firstListener = jasmine.createSpy('firstListener');
      const secondListener = jasmine.createSpy('secondListener');

      const removeFirstListener = location.onUrlChange(firstListener);
      location.onUrlChange(secondListener);
      removeFirstListener();
      removeFirstListener();
      navigation.navigate('/c');

      expect(firstListener).not.toHaveBeenCalled();
      expect(secondListener).toHaveBeenCalledTimes(1);
    });

    it('onurlchange is not synchronous if navigation commit is delayed', async () => {
      let changed = false;
      location.onUrlChange(() => {
        changed = true;
      });

      navigation.addEventListener('navigate', (e: any) => {
        e.intercept({
          precommitHandler: () => new Promise((resolve) => setTimeout(resolve)),
        });
      });

      location.go('/c');
      expect(changed).toBeFalse();
      await timeout(1);
      expect(changed).toBeTrue();
    });
  });

  describe('NavigateEvent and NavigationTransition', () => {
    useAutoTick();
    let router: Router;
    let navigation: PlatformNavigation;
    beforeEach(async () => {
      router = TestBed.inject(Router);
      router.initialNavigation();
      navigation = TestBed.inject(PlatformNavigation);
      await navigation.transition?.finished;
    });

    it('should keep non-router triggered navigation unfinished while waiting for guards', async () => {
      router.resetConfig([
        {
          path: '**',
          canActivate: [
            () => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 10)),
          ],
          children: [],
        },
      ]);
      navigation.navigate('/somepath');
      await timeout(5);
      expect(navigation.transition).not.toBeNull();
      await timeout(10);
      expect(navigation.transition).toBeNull();
    });

    // Needs update to FakeNavigation to match recent spec changes
    it('aborts ongoing router transition if navigation is aborted', async () => {
      router.resetConfig([
        {
          path: 'blocked',
          children: [],
          canActivate: [() => new Promise((r) => setTimeout(() => r(true), 50))],
        },
        {path: '**', children: []},
      ]);
      // set up navigation
      navigation.addEventListener(
        'navigate',
        (e: any) =>
          e.intercept({precommitHandler: () => new Promise((_, reject) => setTimeout(reject, 5))}),
        {once: true},
      );

      const navRes = navigation.navigate('/blocked');
      navRes.committed.catch(() => {});
      navRes.finished.catch(() => {});
      await timeout();
      expect(navigation.transition).not.toBeNull();
      expect(router.currentNavigation()).not.toBeNull();

      // wait for the rejection of the one-off handler, which will cancel the router transition
      await timeout(10);
      expect(router.currentNavigation()).toBeNull();
      // wait for "rollback" navigation which is resetting the state
      await timeout();
      expect(navigation.transition).toBeNull();
    });

    async function startDeferredCommitNavigation() {
      let activated = false;

      @Component({template: '<router-outlet />', imports: [RouterOutlet]})
      class RootCmp {}

      @Component({template: ''})
      class TargetCmp {
        constructor() {
          activated = true;
        }
      }

      const fixture = TestBed.createComponent(RootCmp);
      await fixture.whenStable();

      router.resetConfig([
        {path: '', children: []},
        {path: 'target', component: TargetCmp},
        {path: 'other', children: []},
      ]);
      await router.navigateByUrl('/');
      await timeout();
      const events: Event[] = [];
      router.events.subscribe((e) => events.push(e));

      const externalPrecommit = Promise.withResolvers<void>();
      externalPrecommit.promise.catch(() => {});
      navigation.addEventListener(
        'navigate',
        (e: any) => e.intercept({precommitHandler: () => externalPrecommit.promise}),
        {once: true},
      );

      const navPromise = router.navigateByUrl('/target');
      // Wait for guards/resolvers to finish so the transition awaits BeforeActivateRoutes commit.
      await timeout();
      return {navPromise, externalPrecommit, events, isActivated: () => activated};
    }

    it('can abort a navigation while awaiting deferred BeforeActivateRoutes commit', async () => {
      const {navPromise, externalPrecommit, events, isActivated} =
        await startDeferredCommitNavigation();
      expect(router.currentNavigation()).not.toBeNull();
      expect(isActivated()).toBe(false);

      router.currentNavigation()!.abort();
      expect(router.currentNavigation()).toBeNull();

      externalPrecommit.resolve();
      await expectAsync(navPromise).toBeResolvedTo(false);
      await timeout();
      expect(events.some((e) => e instanceof NavigationCancel)).toBe(true);
      expect(events.some((e) => e instanceof NavigationEnd)).toBe(false);
      expect(isActivated()).toBe(false);
      expect(router.url).toBe('/');
      expect(navigation.currentEntry!.url).not.toContain('/target');
    });

    it('cancels and does not commit router state when precommit rejects during BeforeActivateRoutes', async () => {
      const {navPromise, externalPrecommit, events, isActivated} =
        await startDeferredCommitNavigation();
      expect(isActivated()).toBe(false);

      externalPrecommit.reject(new Error('precommit rejected'));
      await expectAsync(navPromise).toBeResolvedTo(false);
      await timeout();

      expect(router.currentNavigation()).toBeNull();
      expect(events.some((e) => e instanceof NavigationCancel)).toBe(true);
      expect(events.some((e) => e instanceof NavigationEnd)).toBe(false);
      expect(navigation.currentEntry!.url).not.toContain('/target');
      expect(router.url).toBe('/');
      expect(isActivated()).toBe(false);
    });

    it('rolls back browser URL when superseded by a same-URL NavigationSkipped while awaiting deferred commit', async () => {
      const {navPromise, externalPrecommit, events, isActivated} =
        await startDeferredCommitNavigation();

      const skipPromise = router.navigateByUrl('/');
      await expectAsync(skipPromise).toBeResolvedTo(false);
      expect(events.some((e) => e instanceof NavigationCancel)).toBe(true);
      expect(events.some((e) => e instanceof NavigationSkipped)).toBe(true);

      externalPrecommit.resolve();
      await expectAsync(navPromise).toBeResolvedTo(false);
      await timeout();

      expect(router.currentNavigation()).toBeNull();
      expect(events.some((e) => e instanceof NavigationEnd)).toBe(false);
      expect(isActivated()).toBe(false);
      expect(router.url).toBe('/');
      expect(navigation.currentEntry!.url).not.toContain('/target');
    });

    it('rolls back browser URL when a same-URL NavigationSkipped occurs after abort while awaiting deferred commit', async () => {
      const {navPromise, externalPrecommit, events, isActivated} =
        await startDeferredCommitNavigation();

      router.currentNavigation()!.abort();
      expect(router.currentNavigation()).toBeNull();

      const skipPromise = router.navigateByUrl('/');
      await expectAsync(skipPromise).toBeResolvedTo(false);
      expect(events.some((e) => e instanceof NavigationSkipped)).toBe(true);

      externalPrecommit.resolve();
      await expectAsync(navPromise).toBeResolvedTo(false);
      await timeout();

      expect(events.some((e) => e instanceof NavigationCancel)).toBe(true);
      expect(events.some((e) => e instanceof NavigationEnd)).toBe(false);
      expect(isActivated()).toBe(false);
      expect(router.url).toBe('/');
      expect(navigation.currentEntry!.url).not.toContain('/target');
    });

    it('does not roll back a superseding navigation to a different URL while awaiting deferred commit', async () => {
      const {navPromise, externalPrecommit, isActivated} = await startDeferredCommitNavigation();

      const otherPromise = router.navigateByUrl('/other');
      externalPrecommit.resolve();

      await expectAsync(navPromise).toBeResolvedTo(false);
      await expectAsync(otherPromise).toBeResolvedTo(true);
      await timeout();

      expect(isActivated()).toBe(false);
      expect(router.url).toBe('/other');
      expect(navigation.currentEntry!.url).toContain('/other');
    });

    it('retains the original traversal NavigateEvent', async () => {
      router.resetConfig([{path: '**', children: []}]);
      await router.navigateByUrl('/first');
      await timeout();

      const navigateEvents: NavigateEvent[] = [];
      navigation.addEventListener('navigate', (e: NavigateEvent) => navigateEvents.push(e));
      await navigation.back().finished;
      expect(navigateEvents.length).toBe(1);
      expect(navigateEvents[0].navigationType).toBe('traverse');
    });

    it('retains a single NavigateEvent across redirects', async () => {
      const navigateEvents: NavigateEvent[] = [];
      navigation.addEventListener('navigate', (e: NavigateEvent) => navigateEvents.push(e));

      router.resetConfig([
        {path: 'first', canActivate: [() => inject(Router).parseUrl('/redirected')], children: []},
        {path: '**', children: []},
      ]);
      const navPromise = router.navigateByUrl('/first');
      if (TestBed.inject(PRECOMMIT_HANDLER_SUPPORTED)) {
        router.events.subscribe((e) => {
          if (e instanceof NavigationStart) {
            expect(navigateEvents.length).toBe(1);
          }
        });
      }
      await navPromise;
      expect(navigateEvents.length).toBe(1);
    });

    it('handles redirects during traversal navigations by committing and replacing', async () => {
      router.resetConfig([
        {path: 'first', children: []},
        {path: 'second', children: []},
        {path: 'redirected', children: []},
        {path: '**', children: []},
      ]);

      await router.navigateByUrl('/first');
      await timeout();
      await router.navigateByUrl('/second');
      await timeout();

      expect(navigation.entries().length).toBe(3);
      expect(navigation.currentEntry!.url).toContain('/second');

      router.resetConfig([
        {path: 'first', canActivate: [() => inject(Router).parseUrl('/redirected')], children: []},
        {path: 'second', children: []},
        {path: 'redirected', children: []},
        {path: '**', children: []},
      ]);

      const backRes = navigation.back();
      backRes.committed?.catch(() => {});
      backRes.finished?.catch(() => {});
      await timeout();
      await navigation.transition?.finished;

      expect(router.url).toBe('/redirected');
      expect(navigation.currentEntry!.url).toContain('/redirected');
      expect(navigation.currentEntry!.index).toBe(1);
    });

    it('handles async guard redirects during traversal navigations by committing and replacing', async () => {
      router.resetConfig([
        {path: 'first', children: []},
        {path: 'second', children: []},
        {path: 'redirected', children: []},
        {path: '**', children: []},
      ]);

      await router.navigateByUrl('/first');
      await timeout();
      await router.navigateByUrl('/second');
      await timeout();

      router.resetConfig([
        {
          path: 'first',
          canActivate: [
            () => {
              const r = inject(Router);
              return timeout(5).then(() => r.parseUrl('/redirected'));
            },
          ],
          children: [],
        },
        {path: 'second', children: []},
        {path: 'redirected', children: []},
        {path: '**', children: []},
      ]);

      const redirectedEnd = firstValueFrom(
        router.events.pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd)),
      );
      const backRes = navigation.back();
      backRes.committed?.catch(() => {});
      backRes.finished?.catch(() => {});
      await redirectedEnd;
      await navigation.transition?.finished;

      expect(router.url).toBe('/redirected');
      expect(navigation.currentEntry!.url).toContain('/redirected');
      expect(navigation.currentEntry!.index).toBe(1);
    });

    it('rolls back cleanly when a traversal redirect target is rejected by a guard', async () => {
      let shouldRedirect = false;
      router.resetConfig([
        {
          path: 'first',
          canActivate: [() => (shouldRedirect ? inject(Router).parseUrl('/forbidden') : true)],
          children: [],
        },
        {path: 'second', children: []},
        {path: 'forbidden', canActivate: [() => false], children: []},
        {path: '**', children: []},
      ]);

      await router.navigateByUrl('/first');
      await navigation.transition?.finished;
      await router.navigateByUrl('/second');
      await navigation.transition?.finished;

      shouldRedirect = true;
      const backRes = navigation.back();
      backRes.committed?.catch(() => {});
      backRes.finished?.catch(() => {});
      await timeout(20);
      await navigation.transition?.finished;

      expect(router.url).toBe('/second');
      expect(navigation.currentEntry!.url).toContain('/second');
    });

    it('keeps browser URL in sync when a traversal guard redirects back to the pre-traversal URL', async () => {
      let shouldRedirect = false;
      router.resetConfig([
        {
          path: 'first',
          canActivate: [() => (shouldRedirect ? inject(Router).parseUrl('/second') : true)],
          children: [],
        },
        {path: 'second', children: []},
        {path: '**', children: []},
      ]);

      await router.navigateByUrl('/first');
      await navigation.transition?.finished;
      await router.navigateByUrl('/second');
      await navigation.transition?.finished;

      shouldRedirect = true;
      const navSkipped = firstValueFrom(
        router.events.pipe(filter((e): e is NavigationSkipped => e instanceof NavigationSkipped)),
      );
      const backRes = navigation.back();
      backRes.committed?.catch(() => {});
      backRes.finished?.catch(() => {});
      await navSkipped;
      await timeout(20);
      await navigation.transition?.finished;

      expect(router.url).toBe('/second');
      expect(navigation.currentEntry!.url).toContain('/second');
      expect(navigation.currentEntry!.index).toBe(1);
    });

    it('aborts the redirect without overwriting the pre-traversal entry when an external precommitHandler rejects a traversal', async () => {
      let shouldRedirect = false;
      router.resetConfig([
        {
          path: 'first',
          canActivate: [() => (shouldRedirect ? inject(Router).parseUrl('/redirected') : true)],
          children: [],
        },
        {path: 'second', children: []},
        {path: 'redirected', children: []},
        {path: '**', children: []},
      ]);

      await router.navigateByUrl('/first');
      await navigation.transition?.finished;
      await router.navigateByUrl('/second');
      await navigation.transition?.finished;
      expect(navigation.currentEntry!.index).toBe(2);

      const externalPrecommit = Promise.withResolvers<void>();
      externalPrecommit.promise.catch(() => {});
      navigation.addEventListener(
        'navigate',
        (e: NavigateEvent) => {
          if (e.navigationType === 'traverse') {
            e.intercept({precommitHandler: () => externalPrecommit.promise});
          }
        },
        {once: true},
      );

      shouldRedirect = true;
      const events: Event[] = [];
      const sub = router.events.subscribe((e) => events.push(e));
      const backRes = navigation.back();
      backRes.committed?.catch(() => {});
      backRes.finished?.catch(() => {});
      await timeout();

      externalPrecommit.reject(new Error('blocked by external precommit'));
      await timeout(20);
      await navigation.transition?.finished;
      sub.unsubscribe();

      expect(router.currentNavigation()).toBeNull();
      expect(events.some((e) => e instanceof NavigationEnd)).toBe(false);
      expect(router.url).toBe('/second');
      expect(navigation.currentEntry!.url).toContain('/second');
      expect(navigation.currentEntry!.index).toBe(2);
    });

    it('cleans up state when NavigationSkipped commit fails after a same-URL traversal redirect', async () => {
      let shouldRedirect = false;
      router.resetConfig([
        {
          path: 'first',
          canActivate: [() => (shouldRedirect ? inject(Router).parseUrl('/second') : true)],
          children: [],
        },
        {path: 'second', children: []},
        {path: 'third', children: []},
        {path: '**', children: []},
      ]);

      await router.navigateByUrl('/first');
      await navigation.transition?.finished;
      await router.navigateByUrl('/second');
      await navigation.transition?.finished;

      // Reject the replace navigation that NavigationSkipped initiates to resync the URL.
      const onNavigate = (e: NavigateEvent) => {
        if (e.navigationType === 'replace') {
          navigation.removeEventListener('navigate', onNavigate);
          e.intercept({
            precommitHandler: () => Promise.reject(new Error('resync rejected')),
          });
        }
      };
      navigation.addEventListener('navigate', onNavigate);

      shouldRedirect = true;
      const backRes = navigation.back();
      backRes.committed?.catch(() => {});
      backRes.finished?.catch(() => {});
      await timeout(20);
      await navigation.transition?.finished;

      // Subsequent navigations should still work cleanly without leaked state.
      expect(router.currentNavigation()).toBeNull();
      await expectAsync(router.navigateByUrl('/third')).toBeResolvedTo(true);
      await navigation.transition?.finished;
      expect(router.url).toBe('/third');
      expect(navigation.currentEntry!.url).toContain('/third');
    });

    it('does not deadlock when an external post-commit handler starts a router navigation during a traversal redirect', async () => {
      let shouldRedirect = false;
      router.resetConfig([
        {
          path: 'first',
          canActivate: [() => (shouldRedirect ? inject(Router).parseUrl('/redirected') : true)],
          children: [],
        },
        {path: 'second', children: []},
        {path: 'redirected', children: []},
        {path: 'from-handler', children: []},
        {path: '**', children: []},
      ]);

      await router.navigateByUrl('/first');
      await navigation.transition?.finished;
      await router.navigateByUrl('/second');
      await navigation.transition?.finished;

      let handlerFinished = false;
      navigation.addEventListener(
        'navigate',
        (e: NavigateEvent) => {
          if (e.navigationType === 'traverse') {
            e.intercept({
              handler: async () => {
                await router.navigateByUrl('/from-handler');
                handlerFinished = true;
              },
            });
          }
        },
        {once: true},
      );

      shouldRedirect = true;
      const backRes = navigation.back();
      backRes.committed?.catch(() => {});
      backRes.finished?.catch(() => {});
      await timeout(30);
      await navigation.transition?.finished;

      expect(handlerFinished).toBeTrue();
      expect(router.url).toBe('/from-handler');
      expect(navigation.currentEntry!.url).toContain('/from-handler');
    });

    it('does not block a superseding imperative navigation on a pending traversal commit', async () => {
      let shouldRedirect = false;
      router.resetConfig([
        {
          path: 'first',
          canActivate: [() => (shouldRedirect ? inject(Router).parseUrl('/redirected') : true)],
          children: [],
        },
        {path: 'second', children: []},
        {path: 'redirected', children: []},
        {path: 'imperative', children: []},
        {path: '**', children: []},
      ]);

      await router.navigateByUrl('/first');
      await navigation.transition?.finished;
      await router.navigateByUrl('/second');
      await navigation.transition?.finished;
      expect(navigation.currentEntry!.index).toBe(2);

      // Keep the traversal's precommit pending indefinitely to verify the superseding navigation
      // does not wait for it.
      navigation.addEventListener(
        'navigate',
        (e: NavigateEvent) => {
          if (e.navigationType === 'traverse') {
            e.intercept({precommitHandler: () => new Promise<void>(() => {})});
          }
        },
        {once: true},
      );

      shouldRedirect = true;
      const backRes = navigation.back();
      backRes.committed?.catch(() => {});
      backRes.finished?.catch(() => {});
      await timeout();

      // Supersede the blocked traversal redirect with an imperative navigation.
      await expectAsync(router.navigateByUrl('/imperative')).toBeResolvedTo(true);
      await navigation.transition?.finished;

      expect(router.url).toBe('/imperative');
      expect(navigation.currentEntry!.url).toContain('/imperative');
      expect(navigation.currentEntry!.index).toBe(3);
    });

    it('emits NavigationError without deadlocking when controller.redirect throws during deferred commit', async () => {
      router.resetConfig([
        {
          path: 'guarded',
          canActivate: [
            () =>
              new RedirectCommand(inject(Router).parseUrl('/redirected'), {
                state: {fn: () => {}},
              }),
          ],
          children: [],
        },
        {path: 'redirected', children: []},
        {path: 'ok', children: []},
        {path: '**', children: []},
      ]);

      const errors: NavigationError[] = [];
      const sub = router.events
        .pipe(filter((e): e is NavigationError => e instanceof NavigationError))
        .subscribe((e) => errors.push(e));

      await expectAsync(router.navigateByUrl('/guarded')).toBeRejectedWithError(
        /could not be cloned/i,
      );
      await timeout();
      sub.unsubscribe();

      expect(errors.length).toBe(1);
      expect(router.currentNavigation()).toBeNull();
      expect(navigation.transition).toBeNull();
      // Subsequent navigations still succeed.
      await expectAsync(router.navigateByUrl('/ok')).toBeResolvedTo(true);
      expect(router.url).toBe('/ok');
    });
  });

  describe('eager url update', () => {
    useAutoTick();
    let router: Router;

    beforeEach(() => {
      TestBed.configureTestingModule({
        providers: [
          provideRouter(
            [{path: '**', children: []}],
            withExperimentalPlatformNavigation(),
            withRouterConfig({urlUpdateStrategy: 'eager'}),
          ),
        ],
      });
      router = TestBed.inject(Router);
    });

    it('should keep router triggered navigation unfinished while waiting for guards', async () => {
      router.resetConfig([
        {
          path: '**',
          canActivate: [
            () => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 10)),
          ],
          children: [],
        },
      ]);
      router.navigateByUrl('/somepath');
      await timeout(5);
      const navigation = TestBed.inject(PlatformNavigation);
      const {finished} = navigation.transition!;
      expect(navigation.transition).not.toBeNull();
      await timeout(10);
      expect(navigation.transition).toBeNull();
      await expectAsync(finished).toBeResolved();
    });

    it('handles canMatch redirects during traversal navigations with eager url updates', async () => {
      const navigation = TestBed.inject(PlatformNavigation);
      router.initialNavigation();
      await timeout();
      router.resetConfig([
        {path: 'first', children: []},
        {path: 'second', children: []},
        {path: 'redirected', children: []},
        {path: '**', children: []},
      ]);

      await router.navigateByUrl('/first');
      await navigation.transition?.finished;
      await router.navigateByUrl('/second');
      await navigation.transition?.finished;

      router.resetConfig([
        {path: 'first', canMatch: [() => inject(Router).parseUrl('/redirected')], children: []},
        {path: 'second', children: []},
        {path: 'redirected', children: []},
        {path: '**', children: []},
      ]);

      const redirectedEnd = firstValueFrom(
        router.events.pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd)),
      );
      const backRes = navigation.back();
      backRes.committed?.catch(() => {});
      backRes.finished?.catch(() => {});
      await redirectedEnd;
      await navigation.transition?.finished;

      expect(router.url).toBe('/redirected');
      expect(navigation.currentEntry!.url).toContain('/redirected');
      expect(navigation.currentEntry!.index).toBe(1);
    });

    it('handles canActivate redirects during traversal navigations with eager url updates', async () => {
      const navigation = TestBed.inject(PlatformNavigation);
      router.initialNavigation();
      await timeout();
      router.resetConfig([
        {path: 'first', children: []},
        {path: 'second', children: []},
        {path: 'redirected', children: []},
        {path: '**', children: []},
      ]);

      await router.navigateByUrl('/first');
      await navigation.transition?.finished;
      await router.navigateByUrl('/second');
      await navigation.transition?.finished;

      router.resetConfig([
        {path: 'first', canActivate: [() => inject(Router).parseUrl('/redirected')], children: []},
        {path: 'second', children: []},
        {path: 'redirected', children: []},
        {path: '**', children: []},
      ]);

      const redirectedEnd = firstValueFrom(
        router.events.pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd)),
      );
      const backRes = navigation.back();
      backRes.committed?.catch(() => {});
      backRes.finished?.catch(() => {});
      await redirectedEnd;
      await navigation.transition?.finished;

      expect(router.url).toBe('/redirected');
      expect(navigation.currentEntry!.url).toContain('/redirected');
      expect(navigation.currentEntry!.index).toBe(1);
    });

    it('emits NavigationError without deadlocking when controller.redirect throws during eager commit', async () => {
      const navigation = TestBed.inject(PlatformNavigation);
      router.initialNavigation();
      await timeout();
      router.resetConfig([
        {
          path: 'guarded',
          canMatch: [
            () =>
              new RedirectCommand(inject(Router).parseUrl('/redirected'), {
                state: {fn: () => {}},
              }),
          ],
          children: [],
        },
        {path: 'redirected', children: []},
        {path: 'ok', children: []},
        {path: '**', children: []},
      ]);

      const errors: NavigationError[] = [];
      const sub = router.events
        .pipe(filter((e): e is NavigationError => e instanceof NavigationError))
        .subscribe((e) => errors.push(e));

      await expectAsync(router.navigateByUrl('/guarded')).toBeRejectedWithError(
        /could not be cloned/i,
      );
      await timeout();
      sub.unsubscribe();

      expect(errors.length).toBe(1);
      expect(router.currentNavigation()).toBeNull();
      expect(navigation.transition).toBeNull();
      await expectAsync(router.navigateByUrl('/ok')).toBeResolvedTo(true);
      expect(router.url).toBe('/ok');
    });
  });

  class TrailingSlashNormalizingUrlSerializer extends DefaultUrlSerializer {
    override parse(url: string): UrlTree {
      if (url !== '/' && url.endsWith('/')) {
        url = url.slice(0, -1);
      }
      return super.parse(url);
    }
    override serialize(tree: UrlTree): string {
      let url = super.serialize(tree);
      if (url !== '/' && url.endsWith('/')) {
        url = url.slice(0, -1);
      }
      return url;
    }
  }

  class QueryParamSortingUrlSerializer extends DefaultUrlSerializer {
    override parse(url: string): UrlTree {
      const tree = super.parse(url);
      const sorted: Params = {};
      for (const key of Object.keys(tree.queryParams).sort()) {
        sorted[key] = tree.queryParams[key];
      }
      tree.queryParams = sorted;
      return tree;
    }
    override serialize(tree: UrlTree): string {
      const sorted: Params = {};
      for (const key of Object.keys(tree.queryParams).sort()) {
        sorted[key] = tree.queryParams[key];
      }
      const newTree = new UrlTree(tree.root, sorted, tree.fragment);
      return super.serialize(newTree);
    }
  }

  describe('URL comparison and extraction bugs', () => {
    useAutoTick();
    let router: Router;
    let navigation: PlatformNavigation;

    it('should not trigger new navigation when traversing back to a URL with trailing slash mismatch (with custom serializer)', async () => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          {provide: UrlSerializer, useClass: TrailingSlashNormalizingUrlSerializer},
          {provide: PRECOMMIT_HANDLER_SUPPORTED, useValue: false},
          provideRouter(
            [
              {path: 'foo', children: []},
              {path: 'bar', children: []},
            ],
            withExperimentalPlatformNavigation(),
          ),
        ],
      });
      navigation = TestBed.inject(PlatformNavigation);

      navigation.navigate('/foo/');
      await timeout();
      navigation.navigate('/bar');
      await timeout();

      router = TestBed.inject(Router);
      router.initialNavigation();
      await navigation.transition?.finished;

      const navigateSpy = spyOn(navigation, 'navigate').and.callThrough();

      await navigation.back().finished;
      await timeout();

      expect(navigateSpy).not.toHaveBeenCalled();
    });

    it('should not trigger new navigation when traversing back to a URL with query param order mismatch (with custom serializer)', async () => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          {provide: UrlSerializer, useClass: QueryParamSortingUrlSerializer},
          {provide: PRECOMMIT_HANDLER_SUPPORTED, useValue: false},
          provideRouter(
            [
              {path: 'foo', children: []},
              {path: 'bar', children: []},
            ],
            withExperimentalPlatformNavigation(),
          ),
        ],
      });
      navigation = TestBed.inject(PlatformNavigation);

      navigation.navigate('/foo?b=2&a=1');
      await timeout();
      navigation.navigate('/bar');
      await timeout();

      router = TestBed.inject(Router);
      router.initialNavigation();
      await navigation.transition?.finished;

      const navigateSpy = spyOn(navigation, 'navigate').and.callThrough();

      await navigation.back().finished;
      await timeout();

      expect(navigateSpy).not.toHaveBeenCalled();
    });

    it('should not intercept navigations outside the app root', async () => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          {
            provide: MOCK_PLATFORM_LOCATION_CONFIG,
            useValue: {
              startUrl: 'http://localhost/my-app/',
              appBaseHref: '/my-app/',
            },
          },
          provideRouter([{path: '**', children: []}], withExperimentalPlatformNavigation()),
        ],
      });
      navigation = TestBed.inject(PlatformNavigation);

      let interceptCalled = false;
      navigation.addEventListener('navigate', (e: any) => {
        const originalIntercept = e.intercept;
        e.intercept = function (...args: any[]) {
          interceptCalled = true;
          originalIntercept.apply(this, args);
        };
      });

      router = TestBed.inject(Router);
      router.initialNavigation();
      await navigation.transition?.finished;

      interceptCalled = false;
      navigation.navigate('http://localhost/other-app/foo');
      await timeout();

      expect(interceptCalled).toBeFalse();
    });
  });
});

describe('configuration error', () => {
  it('throws an error mentioning SpyLocation and the location mocks', () => {
    TestBed.configureTestingModule({
      providers: [provideRouter([], withExperimentalPlatformNavigation()), provideLocationMocks()],
    });
    expect(() => TestBed.inject(Location)).toThrowError(/SpyLocation.*provideLocationMocks/);
  });
});

if (typeof window !== 'undefined' && 'navigation' in window && !isFirefox()) {
  describe('real platform navigation', () => {
    const navigation = window.navigation as Navigation;
    beforeEach(() => {
      TestBed.configureTestingModule({
        providers: [
          provideRouter([{path: '**', children: []}], withExperimentalPlatformNavigation()),
          {provide: PlatformLocation, useClass: BrowserPlatformLocation},
          {provide: PlatformNavigation, useFactory: () => navigation},
        ],
      });
    });

    let router: Router;
    beforeEach(async () => {
      router = TestBed.inject(Router);
      router.initialNavigation();
      await new Promise((r) => setTimeout(r));
    });

    // This would cause tests to fail without the navigation API support with an error like:
    // "Tests were interrupted because the page navigated to <localhost>/somewhere. This can happen when clicking a link, submitting a form or interacting with window.location."
    it(
      'should convert navigations from regular anchors to same-document router navigations',
      withBody('<a href="/somewhere">link</a>', async () => {
        document.querySelector('a')!.click();
        await new Promise((r) => setTimeout(r));
        expect(router.url).toBe('/somewhere');
      }),
    );

    it('should not convert reload events to SPA navigations', async () => {
      const navigation = TestBed.inject(PlatformNavigation);
      navigation.addEventListener(
        'navigate',
        (e: NavigateEvent) => {
          e.intercept({
            handler: () => new Promise((_, reject) => setTimeout(reject, 2)),
          });
        },
        {once: true},
      );
      const routerEvents: Event[] = [];
      router.events.subscribe((e) => routerEvents.push(e));
      router.resetConfig([
        {
          path: '**',
          children: [],
        },
      ]);
      navigation.reload();
      await timeout(3);
      expect(routerEvents).toEqual([]);
    });

    /**
     * Cancels the next `navigate` event so the browser doesn't download the file.
     * The listener is added after the router's own listener, so the router has already handled
     * the event when it runs.
     */
    function preventNextNavigation() {
      TestBed.inject(PlatformNavigation).addEventListener(
        'navigate',
        (e: NavigateEvent) => e.preventDefault(),
        {once: true},
      );
    }

    it(
      'should not convert downloads to SPA navigations',
      withBody('<a href="/file.txt" download>download</a>', async () => {
        preventNextNavigation();
        const routerEvents: Event[] = [];
        router.events.subscribe((e) => routerEvents.push(e));
        document.querySelector('a')!.click();
        await timeout();
        expect(routerEvents).toEqual([]);
      }),
    );

    /**
     * Cancels the navigations that nothing intercepted and that would load a new document, so the
     * test page stays where it is. Returns the URLs of those navigations.
     */
    function preventCrossDocumentNavigations(): string[] {
      const urls: string[] = [];
      const intercept = spyOn(NavigateEvent.prototype, 'intercept').and.callThrough();
      const controller = new AbortController();
      TestBed.inject(PlatformNavigation).addEventListener(
        'navigate',
        (e: NavigateEvent) => {
          const intercepted = intercept.calls.all().some((call) => call.object === e);
          if (!intercepted && !e.destination.sameDocument) {
            urls.push(e.destination.url);
            e.preventDefault();
          }
        },
        {signal: controller.signal},
      );
      TestBed.inject(DestroyRef).onDestroy(() => controller.abort());
      return urls;
    }

    it('should restore the URL without reloading the page when activation fails', async () => {
      @Component({template: '<router-outlet />', imports: [RouterOutlet]})
      class RootCmp {}

      @Component({template: ''})
      class ThrowingCmp {
        constructor() {
          throw new Error('error during activation');
        }
      }

      router.resetConfig([
        {path: 'throwing', component: ThrowingCmp},
        {path: '**', children: []},
      ]);
      const fixture = TestBed.createComponent(RootCmp);
      await fixture.whenStable();
      const urlBefore = window.location.href;
      const crossDocumentNavigations = preventCrossDocumentNavigations();

      // The URL is committed right before activation, so the router has to restore it.
      await expectAsync(router.navigateByUrl('/throwing')).toBeRejected();
      await timeout();

      expect(crossDocumentNavigations).toEqual([]);
      expect(window.location.href).toBe(urlBefore);
    });

    it('should commit a traversal before replacing when a guard redirects', async () => {
      router.resetConfig([
        {path: 'first', children: []},
        {path: 'second', children: []},
        {path: 'redirected', children: []},
        {path: '**', children: []},
      ]);

      await router.navigateByUrl('/first');
      await navigation.transition?.finished;
      const firstIndex = navigation.currentEntry!.index;
      await router.navigateByUrl('/second');
      await navigation.transition?.finished;
      expect(navigation.currentEntry!.index).toBe(firstIndex + 1);

      router.resetConfig([
        {path: 'first', canActivate: [() => inject(Router).parseUrl('/redirected')], children: []},
        {path: 'second', children: []},
        {path: 'redirected', children: []},
        {path: '**', children: []},
      ]);

      const redirectedEnd = firstValueFrom(
        router.events.pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd)),
      );
      const backRes = navigation.back();
      backRes.committed?.catch(() => {});
      backRes.finished?.catch(() => {});
      await redirectedEnd;
      await navigation.transition?.finished;

      expect(router.url).toBe('/redirected');
      expect(navigation.currentEntry!.url).toContain('/redirected');
      expect(navigation.currentEntry!.index).toBe(firstIndex);
    });

    it('should not overwrite the pre-traversal entry when an external precommitHandler rejects a traversal redirect', async () => {
      router.resetConfig([
        {path: 'first', children: []},
        {path: 'second', children: []},
        {path: 'redirected', children: []},
        {path: '**', children: []},
      ]);

      await router.navigateByUrl('/first');
      await navigation.transition?.finished;
      await router.navigateByUrl('/second');
      await navigation.transition?.finished;
      const secondIndex = navigation.currentEntry!.index;

      router.resetConfig([
        {path: 'first', canActivate: [() => inject(Router).parseUrl('/redirected')], children: []},
        {path: 'second', children: []},
        {path: 'redirected', children: []},
        {path: '**', children: []},
      ]);

      const externalPrecommit = Promise.withResolvers<void>();
      externalPrecommit.promise.catch(() => {});
      navigation.addEventListener(
        'navigate',
        (e: NavigateEvent) => {
          if (e.navigationType === 'traverse') {
            e.intercept({precommitHandler: () => externalPrecommit.promise});
          }
        },
        {once: true},
      );

      const backRes = navigation.back();
      backRes.committed?.catch(() => {});
      backRes.finished?.catch(() => {});
      await timeout(20);

      externalPrecommit.reject(new Error('rejected external precommit'));
      await timeout(30);
      await navigation.transition?.finished;

      expect(router.url).toBe('/second');
      expect(navigation.currentEntry!.url).toContain('/second');
      expect(navigation.currentEntry!.index).toBe(secondIndex);
    });

    it('should emit NavigationError without deadlocking when controller.redirect throws', async () => {
      router.resetConfig([
        {
          path: 'guarded',
          canActivate: [
            () =>
              new RedirectCommand(inject(Router).parseUrl('/redirected'), {
                state: {fn: () => {}},
              }),
          ],
          children: [],
        },
        {path: 'redirected', children: []},
        {path: 'ok', children: []},
        {path: '**', children: []},
      ]);

      await expectAsync(router.navigateByUrl('/guarded')).toBeRejected();
      await timeout();

      expect(router.currentNavigation()).toBeNull();
      expect(navigation.transition).toBeNull();
      await expectAsync(router.navigateByUrl('/ok')).toBeResolvedTo(true);
      expect(router.url).toBe('/ok');
    });
  });

  describe('focusReset with real platform navigation', () => {
    const navigation = window.navigation as Navigation;

    async function setup(providers: Provider[] = []) {
      TestBed.configureTestingModule({
        providers: [
          provideRouter(
            [
              {
                path: 'guarded',
                canActivate: [() => inject(Router).parseUrl('/search?q=redirected')],
                children: [],
              },
              {path: '**', children: []},
            ],
            withExperimentalPlatformNavigation(),
          ),
          {provide: PlatformLocation, useClass: BrowserPlatformLocation},
          {provide: PlatformNavigation, useFactory: () => navigation},
          ...providers,
        ],
      });
      const router = TestBed.inject(Router);
      router.initialNavigation();
      await timeout();
      return router;
    }

    it(
      'resets focus by default',
      withBody('<input>', async () => {
        const router = await setup();
        const input = document.querySelector('input')!;
        input.focus();
        expect(document.activeElement).toBe(input);

        // Each test uses its own URL: these tests share the page URL, and navigating to the
        // current URL again would be skipped by the router.
        await router.navigate(['/search'], {queryParams: {q: 'default'}});
        // The browser resets focus when it finishes the navigate event, after the next render.
        await navigation.transition?.finished;

        expect(router.url).toBe('/search?q=default');
        expect(document.activeElement).toBe(document.body);
      }),
    );

    it(
      "keeps focus with focusReset: 'manual'",
      withBody('<input>', async () => {
        const router = await setup();
        const input = document.querySelector('input')!;
        input.focus();
        expect(document.activeElement).toBe(input);

        await router.navigate(['/search'], {queryParams: {q: 'manual'}, focusReset: 'manual'});
        await navigation.transition?.finished;

        expect(router.url).toBe('/search?q=manual');
        expect(document.activeElement).toBe(input);
      }),
    );

    it(
      "keeps focusReset: 'manual' when a guard redirects",
      withBody('<input>', async () => {
        // Without precommitHandler, the browser navigation is created for the redirect.
        const router = await setup([{provide: PRECOMMIT_HANDLER_SUPPORTED, useValue: false}]);
        const input = document.querySelector('input')!;
        input.focus();
        expect(document.activeElement).toBe(input);

        await router.navigateByUrl('/guarded', {focusReset: 'manual'});
        await navigation.transition?.finished;

        expect(router.url).toBe('/search?q=redirected');
        expect(document.activeElement).toBe(input);
      }),
    );
  });
}
