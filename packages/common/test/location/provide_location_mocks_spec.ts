/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Location, LocationStrategy} from '../../index';
import {MockLocationStrategy, provideLocationMocks, SpyLocation} from '../../testing';
import {TestBed} from '@angular/core/testing';

describe('provideLocationMocks() function', () => {
  it('should mock Location and LocationStrategy classes', () => {
    TestBed.configureTestingModule({providers: [provideLocationMocks()]});
    const location = TestBed.inject(Location);
    const locationStrategy = TestBed.inject(LocationStrategy);

    expect(location).toBeInstanceOf(SpyLocation);
    expect(locationStrategy).toBeInstanceOf(MockLocationStrategy);
  });

  it('should notify the next listener when a listener removes itself', () => {
    TestBed.configureTestingModule({providers: [provideLocationMocks()]});
    const location = TestBed.inject(Location);
    const remove = location.onUrlChange(() => remove());
    const listener = jasmine.createSpy('listener');
    location.onUrlChange(listener);

    location.go('/one');

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('should not unregister other URL change listeners when a cleanup function is called twice', () => {
    TestBed.configureTestingModule({providers: [provideLocationMocks()]});
    const location = TestBed.inject(Location) as SpyLocation;
    const firstListener = jasmine.createSpy('firstListener');
    const secondListener = jasmine.createSpy('secondListener');

    const removeFirstListener = location.onUrlChange(firstListener);
    location.onUrlChange(secondListener);
    removeFirstListener();
    removeFirstListener();
    location.simulateUrlPop('/test');

    expect(firstListener).not.toHaveBeenCalled();
    expect(secondListener).toHaveBeenCalledTimes(1);
  });
});
