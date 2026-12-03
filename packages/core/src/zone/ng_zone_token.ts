/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {InjectionToken} from '../di/injection_token';
import {inject} from '../di/injector_compatibility';
import type {ProviderToken} from '../di/provider_token';
import {RuntimeError, RuntimeErrorCode} from '../errors';
import type {NgZone} from './ng_zone';

// The below is needed as otherwise a number of targets fail in G3 due to:
// ERROR - [JSC_UNDEFINED_VARIABLE] variable Zone is undeclared
declare const Zone: any;

export const isAngularZoneProperty = 'isAngularZone';

/**
 * Checks whether the current execution context is within an Angular Zone instance.
 */
export function isInAngularZone(): boolean {
  // Zone needs to be checked, because this method might be called even when NoopNgZone is used.
  return typeof Zone !== 'undefined' && Zone.current.get(isAngularZoneProperty) === true;
}

/**
 * Assures that the method is called outside of the Angular Zone, otherwise throws an error.
 */
export function assertNotInAngularZone(): void {
  if (isInAngularZone()) {
    throw new RuntimeError(
      RuntimeErrorCode.UNEXPECTED_ZONE_STATE,
      ngDevMode && 'Expected to not be in Angular Zone, but it is!',
    );
  }
}

let ngZoneToken: ProviderToken<NgZone> | null = null;

/**
 * Registers the `NgZone` class token so `INTERNAL_NG_ZONE` can resolve manually provided
 * `NgZone` instances (e.g. `{provide: NgZone, useValue: customZone}`) without directly
 * importing `NgZone` as a runtime value.
 */
export function registerNgZoneToken(token: ProviderToken<NgZone>): void {
  ngZoneToken = token;
}

/**
 * Internal injection token for accessing the active `NgZone` instance when Zone.js-based
 * change detection is enabled, or `null` in zoneless applications.
 *
 * Internal framework services inject this token instead of `NgZone` directly so that `NgZone`
 * (along with `NoopNgZone` and `EventEmitter`) can be tree-shaken in zoneless applications
 * that do not reference `NgZone`.
 */
export const INTERNAL_NG_ZONE = new InjectionToken<NgZone | null>(
  typeof ngDevMode === 'undefined' || ngDevMode ? 'INTERNAL_NG_ZONE' : '',
  {
    providedIn: 'root',
    factory: () => (ngZoneToken !== null ? inject(ngZoneToken, {optional: true}) : null),
  },
);

/**
 * Runs `fn` outside of the Angular zone if an `NgZone` is active, or directly in zoneless mode.
 */
export function runOutsideAngular<T>(ngZone: NgZone | null, fn: () => T): T {
  return ngZone !== null ? ngZone.runOutsideAngular(fn) : fn();
}

/**
 * Runs `fn` inside the Angular zone if an `NgZone` is active, or directly in zoneless mode.
 */
export function runInAngular<T>(ngZone: NgZone | null, fn: () => T): T {
  return ngZone !== null ? ngZone.run(fn) : fn();
}
