/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ElementPosition, LifecycleProfile} from '../../../../../../../protocol';
import {BargraphNode} from '../record-formatter/bargraph-formatter';
import {FlamegraphNode} from '../record-formatter/flamegraph-formatter';

export interface ParentHierarchyItem {
  name: string;
  position?: ElementPosition;
}

export interface SelectedEntry {
  entry: BargraphNode | FlamegraphNode;
  selectedDirectives: SelectedDirective[];
  position?: ElementPosition;
  parentHierarchy?: ParentHierarchyItem[];
}

export interface SelectedDirective {
  directive: string;
  method: string;
  value: number;
  isLifecycleHook: boolean;
}

export interface ProfilerSourceTarget {
  directive: string;
  lifecycleHook?: keyof LifecycleProfile;
}
