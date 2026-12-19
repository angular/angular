/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {InjectionToken} from '@angular/core';
import {Environment} from '../interfaces/index';

export const ENVIRONMENT: InjectionToken<Environment> = new InjectionToken<Environment>(
  'ENVIRONMENT',
);
