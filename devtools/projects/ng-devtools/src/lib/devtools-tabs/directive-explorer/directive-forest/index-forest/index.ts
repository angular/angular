/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Injector} from '@angular/core';
import {DevToolsNode, ElementPosition} from '../../../../../../../protocol';

export interface IndexedNode extends DevToolsNode {
  position: ElementPosition;
  children: IndexedNode[];
  original: DevToolsNode;

  nativeElement?: never;
  // Instead we will have this boolean
  hasNativeElement: boolean;
  injector?: Injector;
}

const indexTree = (
  node: DevToolsNode & {hasNativeElement?: boolean},
  idx: number,
  parentPosition: ElementPosition = [],
): IndexedNode => {
  const position = parentPosition.concat([idx]);
  return {
    position,
    tagName: node.tagName,
    component: node.component,
    directives: node.directives?.map((d) => ({name: d.name, id: d.id})),
    children: node.children.map((n, i) => indexTree(n, i, position)),
    hydration: node.hydration,
    controlFlowBlock: node.controlFlowBlock,
    changeDetection: node.changeDetection,
    static: node.static,
    hasNativeElement: (node as any).hasNativeElement,
    injector: node.injector,
    original: node,
  };
};

export const indexForest = (
  forest: (DevToolsNode & {hasNativeElement?: boolean})[],
): IndexedNode[] => forest.map((n, i) => indexTree(n, i));

export const findNodeByPosition = (
  forest: IndexedNode[],
  position: ElementPosition,
): IndexedNode | null => {
  if (position.length === 0) {
    return null;
  }

  let current: IndexedNode | undefined = forest[position[0]];
  for (let i = 1; i < position.length && current; i++) {
    current = current.children[position[i]];
  }

  return current ?? null;
};
