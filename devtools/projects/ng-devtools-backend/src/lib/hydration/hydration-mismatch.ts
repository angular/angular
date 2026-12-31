/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type {ɵHydratedNode as HydrationNode} from '@angular/core';
import {ElementPosition} from '../../../../protocol';
import {findNodeInForest} from '../directive-forest';
import {getDirectiveForestManager} from '../directive-forest/manager';
import {highlightElement} from '../shared/highlighter';
import {hydrationMismatchedHighlightTemplate} from '../shared/highlighter/templates';
import {Highlight} from '../shared/highlighter/types';
import {ComponentTreeNode} from '../shared/interfaces';

let currentMismatchHighlight: Highlight | null = null;

/**
 * Returns the live, connected DOM node stored inside `__ngDebugHydrationInfo__` for a mismatched
 * component host element, or `null` if unavailable (e.g. disconnected, garbage-collected, or older
 * Angular).
 */
export function getHydrationMismatchNode(hostElement: Node | null | undefined): Node | null {
  if (!hostElement) {
    return null;
  }
  const hydrationInfo = (hostElement as HydrationNode).__ngDebugHydrationInfo__;
  if (hydrationInfo?.status !== 'mismatched') {
    return null;
  }
  const node = hydrationInfo.actualNode?.deref();
  // A node that was removed from the DOM can't be highlighted or revealed in the Elements
  // panel, so treat it like a collected one and fall back to the host.
  return node?.isConnected ? node : null;
}

/**
 * Returns the `Element` to highlight for a hydration mismatch. Falls back from a non-Element
 * node (`Text` / `Comment`) to its parent element, and finally to the component host element.
 */
export function getHydrationMismatchHighlightElement(
  hostElement: Node | null | undefined,
): Element | null {
  const node = getHydrationMismatchNode(hostElement);
  if (node instanceof Element) {
    return node;
  }
  if (node?.parentElement) {
    return node.parentElement;
  }
  return hostElement instanceof Element ? hostElement : null;
}

/**
 * Highlights the DOM element associated with a hydration mismatch at the given directive forest
 * position.
 */
export function highlightHydrationMismatchByPosition(position: ElementPosition): void {
  const forest: ComponentTreeNode[] = getDirectiveForestManager().getDirectiveForest();
  const hostElement = findNodeInForest(position, forest);
  const target = getHydrationMismatchHighlightElement(hostElement);
  if (target) {
    unhighlightHydrationMismatch();
    currentMismatchHighlight = highlightElement(target, hydrationMismatchedHighlightTemplate, {
      icon: ['mismatched'],
    });
  }
}

/** Removes the active hydration mismatch highlight, if any. */
export function unhighlightHydrationMismatch(): void {
  currentMismatchHighlight?.destroy();
  currentMismatchHighlight = null;
}
