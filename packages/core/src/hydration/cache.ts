/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {InjectionToken, Injector} from '../di';
import type {TransferState} from '../transfer_state';

/**
 * State of the transfer cache.
 */
export interface CacheState {
  isActive: boolean;
  // Set by hydration, so that apps without it do not retain `TransferState`.
  getTransferState?: (injector: Injector) => TransferState | undefined;
}

/**
 * Token used to the determine if the transfer cache should be used, for example for resources.
 */
export const CACHE_ACTIVE: InjectionToken<CacheState> = new InjectionToken<CacheState>(
  typeof ngDevMode !== 'undefined' && ngDevMode ? 'STATE_CACHE_ACTIVE' : '',
);
