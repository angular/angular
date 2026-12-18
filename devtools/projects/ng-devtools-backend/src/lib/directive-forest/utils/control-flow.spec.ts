/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  ɵControlFlowBlock as ControlFlowBlockInternal,
  ɵControlFlowBlockType as ControlFlowBlockTypeInternal,
  ɵBoundaryBlockData as BoundaryBlockDataInternal,
  ɵForLoopBlockData as ForLoopBlockDataInternal,
} from '@angular/core';
import {BoundaryBlock, ControlFlowBlockType, DevtoolsConfig} from '../../../../../protocol';
import {
  blocksFilter,
  createControlFlowTreeNode,
  mapToDevtoolsControlFlowModel,
} from './control-flow';

const DISABLED_BLOCKS_CONFIG: DevtoolsConfig = {
  performanceTrack: false,
  hydrationOverlays: false,
  cdHighlighting: false,
  cdDataStream: false,
  forBlocks: false,
  deferBlocks: false,
  boundaryBlocks: false,
};

function createBoundaryBlock(
  data: Partial<BoundaryBlockDataInternal> = {},
): BoundaryBlockDataInternal {
  return {
    type: ControlFlowBlockTypeInternal.Boundary,
    hostNode: document.createComment('boundary'),
    rootNodes: [],
    error: null,
    errorBranchesCount: 1,
    ...data,
  };
}

function mapBoundaryBlock(block: BoundaryBlockDataInternal): BoundaryBlock {
  return mapToDevtoolsControlFlowModel(block, 0, 0) as BoundaryBlock;
}

// TODO: Test the rest of the control flow blocks.
// Currently, only `@boundary` blocks are covered.
describe('Control flow utils', () => {
  describe('mapToDevtoolsControlFlowModel', () => {
    describe('@boundary', () => {
      it('should map a non-errored @boundary block', () => {
        const block = createBoundaryBlock({errorBranchesCount: 2});

        expect(mapToDevtoolsControlFlowModel(block, 3, 1) as BoundaryBlock).toEqual({
          id: 'boundaryId-1-3',
          type: ControlFlowBlockType.Boundary,
          errored: false,
          printableError: undefined,
          errorBranchesCount: 2,
        });
      });

      it('should use the stack trace of an Error as a printable error', () => {
        const error = new Error('Boom');
        const boundary = mapBoundaryBlock(createBoundaryBlock({error}));

        expect(boundary.errored).toBeTrue();
        expect(boundary.printableError).toContain('Boom');
        expect(boundary.printableError).toContain(error.stack);
      });

      it('should fall back to the error name and message, if the Error has no stack trace', () => {
        const error = new TypeError('Boom');
        error.stack = undefined;
        const boundary = mapBoundaryBlock(createBoundaryBlock({error}));

        expect(boundary.errored).toBeTrue();
        expect(boundary.printableError).toBe('TypeError: Boom');
      });

      it('should fall back to the error name, if the Error has an empty stack trace and message', () => {
        const error = new Error();
        error.stack = '';

        expect(mapBoundaryBlock(createBoundaryBlock({error})).printableError).toBe('Error');
      });

      it('should use the stack trace of an Error created in another realm', () => {
        const iframe = document.createElement('iframe');
        document.body.appendChild(iframe);

        try {
          const IframeError = (iframe.contentWindow as typeof window).Error;
          const error = new IframeError('Boom');
          expect(error instanceof Error).toBeFalse();

          const boundary = mapBoundaryBlock(createBoundaryBlock({error}));
          expect(boundary.printableError).toContain('Boom');
          expect(boundary.printableError).toContain(error.stack);
        } finally {
          iframe.remove();
        }
      });

      it('should print a thrown `undefined`', () => {
        const boundary = mapBoundaryBlock(createBoundaryBlock({error: undefined}));

        expect(boundary.errored).toBeTrue();
        expect(boundary.printableError).toBe('undefined');
      });

      it('should print a thrown `0`', () => {
        const boundary = mapBoundaryBlock(createBoundaryBlock({error: 0}));

        expect(boundary.errored).toBeTrue();
        expect(boundary.printableError).toBe('0');
      });

      it('should print a thrown empty string', () => {
        const boundary = mapBoundaryBlock(createBoundaryBlock({error: ''}));

        expect(boundary.errored).toBeTrue();
        expect(boundary.printableError).toBe('');
      });

      it('should stringify non-Error errors', () => {
        expect(mapBoundaryBlock(createBoundaryBlock({error: 'Plain string'})).printableError).toBe(
          'Plain string',
        );

        const customError = {toString: () => 'Custom error'};
        expect(mapBoundaryBlock(createBoundaryBlock({error: customError})).printableError).toBe(
          'Custom error',
        );
      });

      it('should print the properties of plain objects', () => {
        const error = {status: 500, message: 'Failed'};

        expect(mapBoundaryBlock(createBoundaryBlock({error})).printableError).toBe(
          JSON.stringify(error, null, 2),
        );
      });

      it('should fall back to the default object string, if the object cannot be serialized', () => {
        const error: {self?: unknown} = {};
        error.self = error;

        expect(mapBoundaryBlock(createBoundaryBlock({error})).printableError).toBe(
          '[object Object]',
        );
      });

      it('should use a placeholder for errors that cannot be stringified', () => {
        // An object without a prototype has no `toString`, so `String()` throws an error.
        const boundary = mapBoundaryBlock(createBoundaryBlock({error: Object.create(null)}));

        expect(boundary.errored).toBeTrue();
        expect(boundary.printableError).toBe('[unprintable]');
      });
    });
  });

  describe('createControlFlowTreeNode', () => {
    it('should create a `@boundary` tree node', () => {
      const node = createControlFlowTreeNode(createBoundaryBlock(), [], 2, 5);

      expect(node).toEqual(
        jasmine.objectContaining({
          tagName: '@boundary',
          component: null,
          directives: [],
          nativeElement: undefined,
          static: false,
          children: [],
        }),
      );
      expect(node.controlFlowBlock).toEqual(
        jasmine.objectContaining({
          id: 'boundaryId-5-2',
          type: ControlFlowBlockType.Boundary,
        }),
      );
    });
  });

  describe('blocksFilter', () => {
    it('should filter out @boundary blocks, if disabled in the config', () => {
      expect(blocksFilter(createBoundaryBlock(), DISABLED_BLOCKS_CONFIG)).toBeFalse();
    });

    it('should keep @boundary blocks, if enabled in the config', () => {
      const config = {...DISABLED_BLOCKS_CONFIG, boundaryBlocks: true};

      expect(blocksFilter(createBoundaryBlock(), config)).toBeTrue();
    });

    it('should not filter out other blocks based on the @boundary config', () => {
      const config = {...DISABLED_BLOCKS_CONFIG, forBlocks: true, boundaryBlocks: false};
      const forBlock: ForLoopBlockDataInternal = {
        type: ControlFlowBlockTypeInternal.For,
        hostNode: document.createComment('for'),
        rootNodes: [],
        items: [],
        hasEmptyBlock: false,
        trackExpression: '$index',
      };

      expect(blocksFilter(forBlock, config)).toBeTrue();
    });
  });
});
