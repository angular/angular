/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type {TNode} from '../render3/interfaces/node';
import {isDestroyed} from '../render3/interfaces/type_checks';
import {LView, TVIEW} from '../render3/interfaces/view';
import {getLView} from '../render3/state';
import {
  DEFER_BLOCK_STATE,
  DeferBlockInternalState,
  DeferBlockState,
  DeferDependenciesLoadingState,
  NEXT_DEFER_BLOCK_STATE,
  SSR_BLOCK_STATE,
  TDeferBlockDetails,
  TriggerType,
} from './interfaces';
import {shouldTriggerDeferBlock} from './rendering';
import {triggerDeferBlock} from './triggering';
import {getLDeferBlockDetails, getTDeferBlockDetails} from './utils';

/**
 * Enables the `$reset` function of the `@error` block of a defer block.
 *
 * @param tDetails Static information about the defer block.
 *
 * @codeGenApi
 */
export function ɵɵdeferEnableReset(tDetails: TDeferBlockDetails): void {
  tDetails.errorContextFn = createErrorContext;
}

/** Creates the context of the `@error` view. */
function createErrorContext(lView: LView, tNode: TNode) {
  return {
    $reset: () => {
      // Called while a view is created or checked (e.g. from an output, a hook or an
      // effect): reset after it, so the `@error` view isn't replaced in the middle.
      if (getLView() !== null) {
        queueMicrotask(() => resetDeferBlock(lView, tNode));
      } else {
        resetDeferBlock(lView, tNode);
      }
    },
  };
}

/** Loads the dependencies of a block in the error state again. */
function resetDeferBlock(lView: LView, tNode: TNode): void {
  const lDetails = getLDeferBlockDetails(lView, tNode);
  // The block isn't triggered on the server or in manual mode, so it keeps its error state.
  if (
    isDestroyed(lView) ||
    lDetails[DEFER_BLOCK_STATE] !== DeferBlockState.Error ||
    !shouldTriggerDeferBlock(TriggerType.Regular, lView)
  ) {
    return;
  }

  // States only move forward, so move the block back. Not to `Initial`: `@error` stays rendered
  // while loading, and the `when` trigger would render `@placeholder` or trigger the block again.
  lDetails[DEFER_BLOCK_STATE] = DeferBlockInternalState.Reset;
  lDetails[NEXT_DEFER_BLOCK_STATE] = null;
  lDetails[SSR_BLOCK_STATE] = null;

  // A failed load is shared by all instances of the block, so allow loading again.
  const tDetails = getTDeferBlockDetails(lView[TVIEW], tNode);
  if (tDetails.loadingState === DeferDependenciesLoadingState.FAILED) {
    tDetails.loadingState = DeferDependenciesLoadingState.NOT_STARTED;
  }

  triggerDeferBlock(TriggerType.Regular, lView, tNode);
}
