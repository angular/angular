/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

/*
 * Public API Surface of ng-devtools-backend
 */

export * from './lib';
export {findNodeFromSerializedPosition} from './lib/directive-forest';
export {viewSourceFromRouter} from './lib/client-event-subscribers';
export {findProfilerTarget} from './lib/profiling/view-source';
export {type RoutePropertyType} from './lib/router-tree/router-tree';
export type {DevtoolsBackendConfig} from './lib/shared/interfaces';
