/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ElementPosition, LifecycleProfile} from '../../../../protocol';
import {buildDirectiveForest, queryDirectiveForest} from '../directive-forest';
import {getDirectiveName} from '../directive-forest/utils/directive';
import {ComponentTreeNode} from '../shared/interfaces';

const LIFECYCLE_HOOKS: ReadonlySet<string> = new Set<keyof LifecycleProfile>([
  'ngOnInit',
  'ngOnDestroy',
  'ngOnChanges',
  'ngDoCheck',
  'ngAfterContentInit',
  'ngAfterContentChecked',
  'ngAfterViewInit',
  'ngAfterViewChecked',
]);

function findInstanceInNode(node: ComponentTreeNode, name: string): unknown | undefined {
  if (node.component && getDirectiveName(node.component.instance) === name) {
    return node.component.instance;
  }

  return node.directives?.find((directive) => getDirectiveName(directive.instance) === name)
    ?.instance;
}

function findInstanceInForest(forest: ComponentTreeNode[], name: string): unknown | undefined {
  const queue: ComponentTreeNode[] = [...forest];
  while (queue.length > 0) {
    const node = queue.shift()!;
    const match = findInstanceInNode(node, name);
    if (match !== undefined) {
      return match;
    }
    queue.push(...node.children);
  }
  return undefined;
}

/**
 * Resolves a component constructor, directive constructor, or lifecycle hook method
 * for a profiler entry so it can be inspected in the browser Sources panel.
 */
export function findProfilerTarget(
  directiveName: string,
  position?: ElementPosition,
  lifecycleHook?: keyof LifecycleProfile,
  forest: ComponentTreeNode[] = buildDirectiveForest(),
): Function | undefined {
  if (lifecycleHook !== undefined && !LIFECYCLE_HOOKS.has(lifecycleHook)) {
    return undefined;
  }

  let instance: unknown | undefined;

  if (position && position.length > 0) {
    const positionedNode = queryDirectiveForest(position, forest);
    if (positionedNode) {
      instance = findInstanceInNode(positionedNode, directiveName);
    }
  }

  if (instance == null) {
    instance = findInstanceInForest(forest, directiveName);
  }

  if (instance == null) {
    console.warn(`Could not find live instance for "${directiveName}" in the component tree.`);
    return undefined;
  }

  if (lifecycleHook !== undefined) {
    const hookFn = (instance as Record<string, unknown>)[lifecycleHook];
    if (typeof hookFn === 'function') {
      return hookFn;
    }
    console.warn(`Could not find lifecycle hook "${lifecycleHook}" on "${directiveName}".`);
    return undefined;
  }

  const ctor = (instance as {constructor?: unknown}).constructor;
  return typeof ctor === 'function' ? ctor : undefined;
}
