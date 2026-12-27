/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {patchAsyncContext} from '../common/async-context';
import {loadZone} from '../zone';

import {patchBrowser} from './browser';
import {patchCommon} from './rollup-common';

const Zone = loadZone();
// Servers built with `ssr.platform: 'neutral'` also load this entry point. In browsers this does
// nothing.
patchAsyncContext(Zone);
patchCommon(Zone);
patchBrowser(Zone);
