/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  BoundaryBlock,
  ControlFlowBlock,
  ControlFlowBlockType,
  DeferBlock,
  ForLoopBlock,
} from '../../../../../protocol';

export const BlockType = {
  isDeferBlock(node: ControlFlowBlock | null): node is DeferBlock {
    return !!node && node.type === ControlFlowBlockType.Defer;
  },

  isForLoopBlock(node: ControlFlowBlock | null): node is ForLoopBlock {
    return !!node && node.type === ControlFlowBlockType.For;
  },

  isBoundaryBlock(node: ControlFlowBlock | null): node is BoundaryBlock {
    return !!node && node.type === ControlFlowBlockType.Boundary;
  },
};
