/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ComponentRef, EffectRef, InjectionToken} from '@angular/core';
import {OperatorFunction} from 'rxjs';
import type {NavigationTransition} from './navigation_transition';

import type {ActivatedRoute} from './router_state';

export interface RouterResourcesFeatureImplementation {
  setupAndRunResources(
    abortSignal: AbortSignal,
  ): OperatorFunction<NavigationTransition, NavigationTransition>;
  createResourceOutletBindingEffects?: (
    componentRef: ComponentRef<unknown>,
    route: ActivatedRoute,
    isErrorComponentActive?: boolean,
  ) => {createdEffects: EffectRef[]; handledKeys: string[]};
}

export const ROUTER_RESOURCES_FEATURE: InjectionToken<RouterResourcesFeatureImplementation> =
  new InjectionToken<RouterResourcesFeatureImplementation>(
    typeof ngDevMode === 'undefined' || ngDevMode ? 'Router Resources Feature' : '',
  );
