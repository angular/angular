/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {InjectionToken} from '../di';

export const USE_EXHAUSTIVE_CHECK_NO_CHANGES_DEFAULT = false;

export const UseExhaustiveCheckNoChanges: InjectionToken<boolean> = new InjectionToken<boolean>(
  typeof ngDevMode !== 'undefined' && ngDevMode ? 'exhaustive checkNoChanges' : '',
);
