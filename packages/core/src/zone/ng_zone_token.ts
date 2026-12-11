/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {InjectionToken} from '../di/injection_token';
import type {NgZone} from './ng_zone';

/**
 * Internal injection token for accessing the active `NgZone` instance when Zone.js-based
 * change detection is enabled (or when a custom `NgZone` is provided), or `null` in zoneless
 * applications.
 *
 * Internal framework services inject this token instead of `NgZone` directly so that `NgZone`
 * (along with `NoopNgZone` and `EventEmitter`) can be tree-shaken in zoneless applications
 * that do not reference `NgZone`.
 */
export const INTERNAL_NG_ZONE = new InjectionToken<NgZone | null>(
  typeof ngDevMode === 'undefined' || ngDevMode ? 'INTERNAL_NG_ZONE' : '',
  {
    providedIn: 'root',
    factory: () => null,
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
