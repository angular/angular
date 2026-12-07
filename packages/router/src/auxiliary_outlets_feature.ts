/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {EnvironmentInjector, InjectionToken, Type} from '@angular/core';

import type {Route, Routes} from './models';
import type {
  ActivatedRouteSnapshot,
  ParamsInheritanceStrategy,
  RouterStateSnapshot,
} from './router_state';
import type {RouterConfigLoader} from './router_config_loader';
import type {Params} from './shared';
import type {IsActiveMatchOptions, UrlSerializer, UrlTree} from './url_tree';

export type RecognizeFn = (
  injector: EnvironmentInjector,
  configLoader: RouterConfigLoader,
  rootComponentType: Type<any> | null,
  config: Routes,
  urlTree: UrlTree,
  urlSerializer: UrlSerializer,
  paramsInheritanceStrategy: ParamsInheritanceStrategy,
  abortSignal: AbortSignal,
) => Promise<{state: RouterStateSnapshot; tree: UrlTree}>;

export type CreateUrlTreeFn = (
  relativeToSnapshot: ActivatedRouteSnapshot,
  currentUrlTree: UrlTree,
  commands: readonly any[],
  queryParams: Params | null,
  fragment: string | null,
  urlSerializer: UrlSerializer,
) => UrlTree;

export interface AuxiliaryOutletsFeatureImplementation {
  recognize: RecognizeFn;
  createUrlTree: CreateUrlTreeFn;
  standardizeConfig: (r: Route) => Route;
  containsTree: (
    container: UrlTree,
    containee: UrlTree,
    options?: Partial<IsActiveMatchOptions>,
  ) => boolean;
  serializer: UrlSerializer;
}

export const AUXILIARY_OUTLETS_FEATURE = new InjectionToken<AuxiliaryOutletsFeatureImplementation>(
  typeof ngDevMode === 'undefined' || ngDevMode ? 'auxiliary outlets feature' : '',
);
