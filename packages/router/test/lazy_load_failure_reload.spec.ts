/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component} from '@angular/core';
import {TestBed} from '@angular/core/testing';

import {
  NavigationError,
  provideRouter,
  Router,
  RouterFeatures,
  Routes,
  withNavigationErrorHandler,
  withReloadOnLazyLoadFailure,
  withRouterConfig,
} from '../src';
import {LAZY_LOAD_FAILURE_RELOAD} from '../src/lazy_load_failure';
import {RouterTestingHarness} from '../testing';

@Component({template: 'home'})
class HomeCmp {}

@Component({template: 'lazy'})
class LazyCmp {}

/** What a dynamic `import()` rejects with when the module cannot be fetched. */
function fetchFailure(): TypeError {
  return new TypeError('Failed to fetch dynamically imported module: https://example.com/lazy.js');
}

describe('withReloadOnLazyLoadFailure', () => {
  function setup(routes: Routes, ...features: RouterFeatures[]) {
    const reload = jasmine.createSpy('reload');
    TestBed.configureTestingModule({
      providers: [
        provideRouter(
          [{path: '', pathMatch: 'full', component: HomeCmp}, ...routes],
          withRouterConfig({resolveNavigationPromiseOnError: true}),
          withReloadOnLazyLoadFailure(),
          ...features,
        ),
        // Stands in for loading a new document, which would end the test run.
        {provide: LAZY_LOAD_FAILURE_RELOAD, useValue: reload},
      ],
    });
    return {router: TestBed.inject(Router), reload};
  }

  it('reloads at the requested URL when `loadComponent` cannot fetch its code', async () => {
    const {router, reload} = setup([
      {path: 'lazy', loadComponent: () => Promise.reject(fetchFailure())},
    ]);
    await RouterTestingHarness.create('/');

    expect(await router.navigateByUrl('/lazy?a=b#c')).toBe(false);

    expect(reload).toHaveBeenCalledOnceWith('/lazy?a=b#c');
  });

  it('reloads when `loadChildren` rejects with a `ChunkLoadError`', async () => {
    const chunkLoadError = new Error('Loading chunk 7 failed.');
    chunkLoadError.name = 'ChunkLoadError';
    const {router, reload} = setup([
      {path: 'lazy', loadChildren: () => Promise.reject(chunkLoadError)},
    ]);
    await RouterTestingHarness.create('/');

    await router.navigateByUrl('/lazy/child');

    expect(reload).toHaveBeenCalledOnceWith('/lazy/child');
  });

  it('reloads when a loader throws synchronously', async () => {
    const {router, reload} = setup([
      {
        path: 'lazy',
        loadComponent: () => {
          throw fetchFailure();
        },
      },
    ]);
    await RouterTestingHarness.create('/');

    await router.navigateByUrl('/lazy');

    expect(reload).toHaveBeenCalledOnceWith('/lazy');
  });

  it('still emits `NavigationError` but skips the navigation error handler', async () => {
    const handler = jasmine.createSpy('handler');
    const error = fetchFailure();
    const {router, reload} = setup(
      [{path: 'lazy', loadComponent: () => Promise.reject(error)}],
      withNavigationErrorHandler(handler),
    );
    await RouterTestingHarness.create('/');
    const errors: NavigationError[] = [];
    router.events.subscribe((e) => e instanceof NavigationError && errors.push(e));

    await router.navigateByUrl('/lazy');

    expect(reload).toHaveBeenCalledTimes(1);
    expect(handler).not.toHaveBeenCalled();
    expect(errors.map((e) => e.error)).toEqual([error]);
  });

  it('does not reload when the first navigation of the document fails', async () => {
    const {router, reload} = setup([
      {path: 'lazy', loadComponent: () => Promise.reject(fetchFailure())},
    ]);

    expect(await router.navigateByUrl('/lazy')).toBe(false);

    expect(reload).not.toHaveBeenCalled();
  });

  it('does not reload when the loaded code fails for another reason', async () => {
    const handler = jasmine.createSpy('handler');
    const {router, reload} = setup(
      [{path: 'lazy', loadComponent: () => Promise.reject(new Error('module threw'))}],
      withNavigationErrorHandler(handler),
    );
    await RouterTestingHarness.create('/');

    await router.navigateByUrl('/lazy');

    expect(reload).not.toHaveBeenCalled();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('does not reload for a `TypeError` thrown outside of lazy loading', async () => {
    const {router, reload} = setup([
      {
        path: 'guarded',
        component: LazyCmp,
        canActivate: [
          () => {
            throw new TypeError('Failed to fetch');
          },
        ],
      },
    ]);
    await RouterTestingHarness.create('/');

    await router.navigateByUrl('/guarded');

    expect(reload).not.toHaveBeenCalled();
  });

  it('does not reload a navigation that skips the location change', async () => {
    const {router, reload} = setup([
      {path: 'lazy', loadComponent: () => Promise.reject(fetchFailure())},
    ]);
    await RouterTestingHarness.create('/');

    await router.navigateByUrl('/lazy', {skipLocationChange: true});

    expect(reload).not.toHaveBeenCalled();
  });

  it('can load the route once its code is available again', async () => {
    let available = false;
    const {router, reload} = setup([
      {
        path: 'lazy',
        loadComponent: () =>
          available ? Promise.resolve(LazyCmp) : Promise.reject(fetchFailure()),
      },
    ]);
    const harness = await RouterTestingHarness.create('/');

    await router.navigateByUrl('/lazy');
    expect(reload).toHaveBeenCalledTimes(1);

    available = true;
    expect(await router.navigateByUrl('/lazy')).toBe(true);
    expect(harness.routeNativeElement?.textContent).toBe('lazy');
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
