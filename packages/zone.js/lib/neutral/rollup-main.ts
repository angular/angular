/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {patchBrowser} from '../browser/browser';
import {patchCommon} from '../browser/rollup-common';
import {patchAsyncContext} from '../node/async-context';
import {loadZone} from '../zone';

// The default entry point outside of browsers, for example in a server which is built with
// `ssr.platform: 'neutral'`.
const Zone = loadZone();
patchAsyncContext(Zone);
patchCommon(Zone);
patchBrowser(Zone);
