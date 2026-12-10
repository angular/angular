/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  ɵDeferBlockData as DeferBlockDataInternal,
  ɵControlFlowBlock as ControlFlowBlockInternal,
  ɵControlFlowBlockType as ControlFlowBlockTypeInternal,
} from '@angular/core';
import {
  ControlFlowBlock,
  ControlFlowBlockType,
  ForLoopBlock,
  DeferBlock,
  RenderedDeferBlock,
  DevtoolsConfig,
  BoundaryBlock,
} from '../../../../../protocol';
import {ComponentTreeNode} from '../../shared/interfaces';
import {serializeValue} from '../../shared/state-serializer/state-serializer';

const ELEMENT_NAME_MAP: {[key in ControlFlowBlockType]: string} = {
  [ControlFlowBlockType.Defer]: '@defer',
  [ControlFlowBlockType.For]: '@for',
  [ControlFlowBlockType.Boundary]: '@boundary',
};

export function isControlFlowBlock(node: Node, iterator: ControlFlowBlocksIterator) {
  const currentBlock = iterator.currentBlock;
  // Handles the case where the @defer is still unresolved but doesn't
  // have a placeholder, for instance, by which children we mark
  // the position of the block normally. In this case, we use the host.
  return node === currentBlock?.hostNode || node === currentBlock?.rootNodes[0];
}

export function mapToDevtoolsControlFlowModel(
  block: ControlFlowBlockInternal,
  iteratorCurrentIdx: number,
  rootId: number,
): ControlFlowBlock {
  switch (block.type) {
    case ControlFlowBlockTypeInternal.For:
      const serializedItems = block.items.map((item) => serializeValue(item, 5));

      return {
        id: `forId-${rootId}-${iteratorCurrentIdx}`,
        type: ControlFlowBlockType.For,
        hasEmptyBlock: block.hasEmptyBlock,
        items: serializedItems,
        trackExpression: block.trackExpression,
      } satisfies ForLoopBlock as ForLoopBlock;

    case ControlFlowBlockTypeInternal.Defer:
      return {
        id: `deferId-${rootId}-${iteratorCurrentIdx}`,
        type: ControlFlowBlockType.Defer,
        state: block.state,
        renderedBlock: getRenderedBlock(block),
        triggers: groupTriggers(block.triggers),
        blocks: {
          hasErrorBlock: block.hasErrorBlock,
          placeholderBlock: block.placeholderBlock,
          loadingBlock: block.loadingBlock,
        },
      } satisfies DeferBlock as DeferBlock;

    case ControlFlowBlockTypeInternal.Boundary:
      return {
        id: `boundaryId-${rootId}-${iteratorCurrentIdx}`,
        type: ControlFlowBlockType.Boundary,
        // Check boundary_conditions.ts > generateBoundaryConditions.
        // Only blocks with `null` errors are considered non-errored.
        errored: block.error !== null,
        printableError: serializeBoundaryError(block.error),
        errorBranchesCount: block.errorBranchesCount,
      } satisfies BoundaryBlock as BoundaryBlock;
  }
}

/**
 * Creates a synthetic ComponentTreeNode for control flow blocks (@defer, @for).
 */
export function createControlFlowTreeNode(
  controlFlowBlock: ControlFlowBlockInternal,
  children: ComponentTreeNode[],
  iteratorCurrentIdx: number,
  rootId: number,
): ComponentTreeNode {
  return {
    children,
    component: null,
    directives: [],
    tagName: ELEMENT_NAME_MAP[controlFlowBlock.type],
    nativeElement: undefined,
    controlFlowBlock: mapToDevtoolsControlFlowModel(controlFlowBlock, iteratorCurrentIdx, rootId),
    static: false,
  };
}

export class ControlFlowBlocksIterator<
  T extends ControlFlowBlockInternal = ControlFlowBlockInternal,
> {
  public currentIndex = 0;
  private blocks: T[] = [];

  constructor(blocks: T[]) {
    this.blocks = blocks;
  }

  advance() {
    this.currentIndex++;
  }

  get currentBlock(): T | undefined {
    return this.blocks[this.currentIndex];
  }
}

export function blocksFilter(block: ControlFlowBlockInternal, config: DevtoolsConfig) {
  if (!config.forBlocks && block.type === ControlFlowBlockTypeInternal.For) {
    return false;
  }

  if (!config.deferBlocks && block.type === ControlFlowBlockTypeInternal.Defer) {
    return false;
  }

  if (!config.boundaryBlocks && block.type === ControlFlowBlockTypeInternal.Boundary) {
    return false;
  }

  return true;
}

function groupTriggers(triggers: string[]) {
  const defer: string[] = [];
  const hydrate: string[] = [];
  const prefetch: string[] = [];

  for (let trigger of triggers) {
    if (trigger.startsWith('hydrate')) {
      hydrate.push(trigger);
    } else if (trigger.startsWith('prefetch')) {
      prefetch.push(trigger);
    } else {
      defer.push(trigger);
    }
  }
  return {defer, hydrate, prefetch};
}

function getRenderedBlock(deferBlock: DeferBlockDataInternal): RenderedDeferBlock | null {
  if (['placeholder', 'loading', 'error'].includes(deferBlock.state)) {
    return deferBlock.state as 'placeholder' | 'loading' | 'error';
  }
  if (deferBlock.state === 'complete') {
    return 'defer';
  }
  return null;
}

function serializeBoundaryError(error: unknown): string | undefined {
  if (error === null) {
    return undefined;
  }

  try {
    if (isError(error)) {
      const header = String(error);
      if (!error.stack) {
        return header;
      }

      // This should cover the case where Firefox won't include the header in the stack.
      return error.stack.startsWith(header) ? error.stack : `${header}\n${error.stack}`;
    }

    const printable = String(error);

    return printable === '[object Object]' ? stringifyObject(error, printable) : printable;
  } catch {
    return '[unprintable]';
  }
}

// In addition to `instanceof`, this also detects errors created in another realm (e.g. iframe).
function isError(value: unknown): value is Error {
  return value instanceof Error || Object.prototype.toString.call(value) === '[object Error]';
}

function stringifyObject(value: unknown, fallback: string): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    // E.g. circular references.
    return fallback;
  }
}
