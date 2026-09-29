/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  RunLeaveAnimationFn,
  LeaveNodeAnimations,
  AnimationLViewData,
} from '../animation/interfaces';
import {allLeavingAnimations} from '../animation/longest_animation';
import {
  cancelLeavingNodes as cancelLeavingNodesImpl,
  clearLeavingNodes,
  reusedNodes,
  trackLeavingNodes as trackLeavingNodesImpl,
} from '../animation/utils';
import {
  queueEnterAnimations,
  addToAnimationQueue,
  removeAnimationsFromQueue,
  removeFromAnimationQueue,
  AnimationQueue,
  ANIMATION_QUEUE,
} from '../animation/queue';
import {Injector} from '../di';
import {CONTAINER_HEADER_OFFSET} from './interfaces/container';
import {TNode, TNodeType} from './interfaces/node';
import {RElement} from './interfaces/renderer_dom';
import {isLContainer} from './interfaces/type_checks';
import {
  ANIMATIONS,
  ID,
  INJECTOR as LVIEW_INJECTOR,
  LView,
  TVIEW,
  TViewType,
} from './interfaces/view';
import {unwrapRNode} from './util/view_utils';

/**
 * The entry points of the animation runtime, as called from `node_manipulation.ts` and the
 * control flow instructions. They are no-ops until an `animate.enter` or `animate.leave`
 * instruction runs, see `enableAnimationRuntimeSupport`. An application that never uses those
 * bindings has no animation data on its views, so the no-ops behave the same and the bundler
 * can drop the runtime below.
 */
interface NodeAnimationRuntime {
  maybeQueueEnterAnimation: typeof maybeQueueEnterAnimationImpl;
  runLeaveAnimationsWithCallback: typeof runLeaveAnimationsWithCallbackImpl;
  cancelLeavingNodes: typeof cancelLeavingNodesImpl;
  trackLeavingNodes: typeof trackLeavingNodesImpl;
  reusedNodes: WeakSet<HTMLElement>;
}

/** The part that carries leave animations across a detach and a re-attach in `@for`. */
interface ViewDetachAnimationRuntime {
  initViewDetachAnimations: typeof initViewDetachAnimationsImpl;
  clearViewDetachAnimations: typeof clearViewDetachAnimationsImpl;
}

let nodeAnimationRuntime: NodeAnimationRuntime | null = null;
let viewDetachAnimationRuntime: ViewDetachAnimationRuntime | null = null;

export function maybeQueueEnterAnimation(
  parentLView: LView | undefined,
  parent: RElement | null,
  tNode: TNode,
  injector: Injector,
): void {
  nodeAnimationRuntime?.maybeQueueEnterAnimation(parentLView, parent, tNode, injector);
}

export function runLeaveAnimationsWithCallback(
  lView: LView | undefined,
  tNode: TNode,
  injector: Injector,
  callback: Function,
): void {
  if (nodeAnimationRuntime === null) {
    callback(false);
  } else {
    nodeAnimationRuntime.runLeaveAnimationsWithCallback(lView, tNode, injector, callback);
  }
}

export function cancelLeavingNodes(tNode: TNode, el: HTMLElement, lView?: LView): void {
  nodeAnimationRuntime?.cancelLeavingNodes(tNode, el, lView);
}

export function trackLeavingNodes(tNode: TNode, el: HTMLElement, lView?: LView): void {
  nodeAnimationRuntime?.trackLeavingNodes(tNode, el, lView);
}

/** Whether `el` was inserted again while it was leaving, so its pending removal is skipped. */
export function isReusedNode(el: HTMLElement): boolean {
  return nodeAnimationRuntime !== null && nodeAnimationRuntime.reusedNodes.has(el);
}

export function clearReusedNode(el: HTMLElement): void {
  nodeAnimationRuntime?.reusedNodes.delete(el);
}

export function initViewDetachAnimations(view: LView): void {
  viewDetachAnimationRuntime?.initViewDetachAnimations(view);
}

export function clearViewDetachAnimations(view: LView): void {
  viewDetachAnimationRuntime?.clearViewDetachAnimations(view);
}

/**
 * Switches the animation runtime on. The `animate.enter` and `animate.leave` instructions call
 * it before they record the first animation on a view.
 */
export function enableAnimationRuntimeSupport(): void {
  nodeAnimationRuntime ??= {
    maybeQueueEnterAnimation: maybeQueueEnterAnimationImpl,
    runLeaveAnimationsWithCallback: runLeaveAnimationsWithCallbackImpl,
    cancelLeavingNodes: cancelLeavingNodesImpl,
    trackLeavingNodes: trackLeavingNodesImpl,
    reusedNodes,
  };
}

/**
 * Switches the detach tracking on. Only the `animate.leave` instructions call it, an enter
 * animation has nothing to carry across a detach.
 */
export function enableViewDetachAnimationsSupport(): void {
  viewDetachAnimationRuntime ??= {
    initViewDetachAnimations: initViewDetachAnimationsImpl,
    clearViewDetachAnimations: clearViewDetachAnimationsImpl,
  };
}

/** Whether an `animate.leave` instruction has run, so a destroyed view may still be leaving. */
export function areLeaveAnimationsEnabled(): boolean {
  return viewDetachAnimationRuntime !== null;
}

/**
 * Resets the module-level switches, for tests that check what an application without animate
 * bindings gets.
 */
export function resetAnimationRuntimeSupportForTests(): void {
  nodeAnimationRuntime = null;
  viewDetachAnimationRuntime = null;
}

function maybeQueueEnterAnimationImpl(
  parentLView: LView | undefined,
  parent: RElement | null,
  tNode: TNode,
  injector: Injector,
): void {
  const enterAnimations = parentLView?.[ANIMATIONS]?.enter;
  if (parent !== null && enterAnimations && enterAnimations.has(tNode.index)) {
    queueEnterAnimations(injector, enterAnimations);
  }
}

function runLeaveAnimationsWithCallbackImpl(
  lView: LView | undefined,
  tNode: TNode,
  injector: Injector,
  callback: Function,
) {
  let animationQueue: AnimationQueue;

  // It's possible that the AppRef has been destroyed, which would also destroy
  // the injector tree. If this happens, we will get an error when we try to
  // get the injector, so we catch it here and avoid the error and return
  // safely.
  try {
    animationQueue = injector.get(ANIMATION_QUEUE);
  } catch {
    clearTrackedLeavingNode(lView, tNode);
    return callback(false);
  }

  const animations = lView ? (lView[ANIMATIONS] ??= {}) : undefined;

  // regarding the TNode index to see if it is the same element.
  if (animations?.enter?.has(tNode.index)) {
    removeAnimationsFromQueue(animationQueue, animations.enter.get(tNode.index)!.animateFns);
  }

  // get all nodes in the current view that are descendants of tNode and have leave animations
  const nodesWithExitAnimations = aggregateDescendantAnimations(lView, tNode, animations);

  if (nodesWithExitAnimations.size === 0) {
    const hasNestedAnimations = lView ? hasNestedViewAnimations(lView, tNode) : false;

    if (!hasNestedAnimations) {
      return callback(false);
    }
  }

  if (lView) allLeavingAnimations.add(lView[ID]);

  addToAnimationQueue(
    animationQueue,
    injector,
    () => executeLeaveAnimations(lView, tNode, animations, nodesWithExitAnimations, callback),
    animations,
  );
}

// Identifies all elements that are descendants of `tNode` *within the same component view*
// (LView) and have active leave animations. Since `tNode` is being removed, its descendants
// will also be removed. We must execute their leave animations and wait for them to finish
// before physically removing `tNode` from the DOM.
//
// Instead of performing a potentially expensive downward traversal of the
// entire `tNode` subtree to find animated descendants, we iterate over the `leaveAnimations`
// map. This map contains all pending leave animations in the current LView and is typically
// very small.
//
// Note: Animations across LView boundaries (e.g., in embedded views)
// are collected separately via `collectNestedViewAnimations`.
function aggregateDescendantAnimations(
  lView: LView | undefined,
  tNode: TNode,
  animations: AnimationLViewData | null | undefined,
): Map<number, LeaveNodeAnimations> {
  const nodesWithExitAnimations = new Map<number, LeaveNodeAnimations>();
  const leaveAnimations = animations?.leave;

  if (leaveAnimations && leaveAnimations.has(tNode.index)) {
    nodesWithExitAnimations.set(tNode.index, leaveAnimations.get(tNode.index)!);
  }

  if (lView && leaveAnimations) {
    for (const [index, animationData] of leaveAnimations) {
      if (nodesWithExitAnimations.has(index)) continue;

      // Get the tNode for the animation. This node might be a descendant of the tNode we are removing.
      // If so, we need to run its leave animation as well.
      const nestedTNode = lView[TVIEW].data[index] as TNode;
      let parent = nestedTNode.parent;

      // Traverse upward to check if `tNode` is an ancestor of `nestedTNode`
      // For each animation in the map, we retrieve its corresponding TNode (`nestedTNode`) and
      // traverse UP the tree using parent pointers. If we encounter `tNode` during this upward
      // traversal, we know the animated element is a descendant, and we add its animation data
      // to `nodesWithExitAnimations`.
      while (parent) {
        if (parent === tNode) {
          nodesWithExitAnimations.set(index, animationData);
          break;
        }
        parent = parent.parent;
      }
    }
  }
  return nodesWithExitAnimations;
}

function executeLeaveAnimations(
  lView: LView | undefined,
  tNode: TNode,
  animations: AnimationLViewData | undefined,
  nodesWithExitAnimations: Map<number, LeaveNodeAnimations>,
  callback: Function,
) {
  // it's possible that in the time between when the leave animation was
  // and the time it was executed, the data structure changed. So we need
  // to be safe here.
  const runningAnimations: Promise<unknown>[] = [];

  if (animations) {
    if (animations.leave) {
      for (const [index] of nodesWithExitAnimations) {
        if (!animations.leave.has(index)) continue;

        const currentAnimationData = animations.leave.get(index)!;
        for (const animationFn of currentAnimationData.animateFns) {
          const {promise} = animationFn() as ReturnType<RunLeaveAnimationFn>;
          runningAnimations.push(promise);
        }
      }
    }
    animations.detachedLeaveAnimationFns = undefined;
  }

  // Also add nested view animations
  if (lView) {
    collectNestedViewAnimations(lView, tNode, runningAnimations);
  }

  if (runningAnimations.length > 0) {
    const currentAnimations = animations || lView?.[ANIMATIONS];
    if (currentAnimations) {
      const prevRunning = currentAnimations.running;
      if (prevRunning) {
        runningAnimations.push(prevRunning);
      }
      currentAnimations.running = Promise.allSettled(runningAnimations);
      runAfterLeaveAnimations(lView!, tNode, currentAnimations.running, callback);
    } else {
      Promise.allSettled(runningAnimations).then(() => {
        if (lView) allLeavingAnimations.delete(lView[ID]);
        clearTrackedLeavingNode(lView, tNode);
        callback(true);
      });
    }
  } else {
    if (lView) allLeavingAnimations.delete(lView[ID]);
    clearTrackedLeavingNode(lView, tNode);
    callback(false);
  }
}

/**
 * Checks whether nested views (containers only, NOT child components) have any leave animations,
 * without invoking the animation functions.
 */
function hasNestedViewAnimations(lView: LView, tNode: TNode): boolean {
  if (tNode.type & TNodeType.AnyContainer) {
    const lContainer = lView[tNode.index];
    if (isLContainer(lContainer)) {
      for (let i = CONTAINER_HEADER_OFFSET; i < lContainer.length; i++) {
        const subView = lContainer[i] as LView;
        if (subView[TVIEW].type === TViewType.Embedded) {
          if (hasViewLeaveAnimations(subView)) {
            return true;
          }
        }
      }
    }
  }

  let child = tNode.child;
  while (child) {
    if (hasNestedViewAnimations(lView, child)) {
      return true;
    }
    child = child.next;
  }
  return false;
}

function hasViewLeaveAnimations(view: LView): boolean {
  const animations = view[ANIMATIONS];
  if (animations?.leave && animations.leave.size > 0) {
    return true;
  }
  let child = view[TVIEW].firstChild;
  while (child) {
    if (hasNestedViewAnimations(view, child)) {
      return true;
    }
    child = child.next;
  }
  return false;
}

/**
 * Collects leave animations from nested views (containers only, NOT child components)
 * starting from the given TNode's children.
 */
function collectNestedViewAnimations(
  lView: LView,
  tNode: TNode,
  collectedPromises: Promise<unknown>[],
) {
  // We explicitly DO NOT check for isComponentHost(tNode) and traverse into it here.
  // This scopes the nested leave animations to the current component template only.

  if (tNode.type & TNodeType.AnyContainer) {
    const lContainer = lView[tNode.index];
    if (isLContainer(lContainer)) {
      for (let i = CONTAINER_HEADER_OFFSET; i < lContainer.length; i++) {
        const subView = lContainer[i] as LView;
        if (subView[TVIEW].type === TViewType.Embedded) {
          collectAllViewLeaveAnimations(subView, collectedPromises);
        }
      }
    }
  }

  let child = tNode.child;
  while (child) {
    collectNestedViewAnimations(lView, child, collectedPromises);
    child = child.next;
  }
}

/**
 * Recursively collects all leave animations from a view and its children.
 * This is meant to only be called on embedded views stemming from the same
 * component template.
 */
function collectAllViewLeaveAnimations(view: LView, collectedPromises: Promise<unknown>[]) {
  const animations = view[ANIMATIONS];
  if (animations && animations.leave) {
    for (const animationData of animations.leave.values()) {
      for (const animationFn of animationData.animateFns) {
        // We interpret the animation function to get the promise
        const {promise} = animationFn() as ReturnType<RunLeaveAnimationFn>;
        collectedPromises.push(promise);
      }
    }
  }

  let child = view[TVIEW].firstChild;
  while (child) {
    collectNestedViewAnimations(view, child, collectedPromises);
    child = child.next;
  }
}

function clearTrackedLeavingNode(lView: LView | undefined, tNode: TNode): void {
  if (lView) {
    const rawSlot = lView[tNode.index];
    if (rawSlot != null) {
      clearLeavingNodes(tNode, unwrapRNode(rawSlot) as HTMLElement);
    }
  }
}

function runAfterLeaveAnimations(
  lView: LView,
  tNode: TNode,
  runningAnimations: Promise<unknown>,
  callback: Function,
) {
  runningAnimations.then(() => {
    // We only want to clear the running flag and the allLeavingAnimations set if
    // the current running animation is the same as the one we just waited for.
    // If it's different, it means another animation started while we were waiting,
    // and that other animation is now responsible for clearing the flag.
    if (lView[ANIMATIONS]?.running === runningAnimations) {
      lView[ANIMATIONS]!.running = undefined;
      allLeavingAnimations.delete(lView[ID]);
    }
    clearTrackedLeavingNode(lView, tNode);
    callback(true);
  });
}

/**
 * Recursively initializes the detached leave animations list for a view and all its nested
 * embedded views. This allows animations queued during view detachment (e.g. during list
 * reordering) to be tracked and cancelled if the view is re-attached before the animation queue runs.
 */
function initViewDetachAnimationsImpl(view: LView): void {
  const animations = (view[ANIMATIONS] ??= {});
  animations.detachedLeaveAnimationFns = [];

  let child = view[TVIEW].firstChild;
  while (child) {
    initNestedViewDetachAnimations(view, child);
    child = child.next;
  }
}

function initNestedViewDetachAnimations(lView: LView, tNode: TNode): void {
  if (tNode.type & TNodeType.AnyContainer) {
    const lContainer = lView[tNode.index];
    if (isLContainer(lContainer)) {
      for (let i = CONTAINER_HEADER_OFFSET; i < lContainer.length; i++) {
        const subView = lContainer[i] as LView;
        if (subView[TVIEW].type === TViewType.Embedded) {
          initViewDetachAnimationsImpl(subView);
        }
      }
    }
  }

  let child = tNode.child;
  while (child) {
    initNestedViewDetachAnimations(lView, child);
    child = child.next;
  }
}

/**
 * Recursively removes any queued detach leave animations for a view and all its nested embedded
 * views when the view is re-attached during list reconciliation.
 */
function clearViewDetachAnimationsImpl(view: LView): void {
  const animations = view[ANIMATIONS];
  if (
    animations &&
    animations.detachedLeaveAnimationFns &&
    animations.detachedLeaveAnimationFns.length > 0
  ) {
    const injector = view[LVIEW_INJECTOR]!;
    removeFromAnimationQueue(injector, animations);
    allLeavingAnimations.delete(view[ID]);
    animations.detachedLeaveAnimationFns = undefined;
  } else if (animations) {
    animations.detachedLeaveAnimationFns = undefined;
  }

  let child = view[TVIEW].firstChild;
  while (child) {
    clearNestedViewDetachAnimations(view, child);
    child = child.next;
  }
}

function clearNestedViewDetachAnimations(lView: LView, tNode: TNode): void {
  if (tNode.type & TNodeType.AnyContainer) {
    const lContainer = lView[tNode.index];
    if (isLContainer(lContainer)) {
      for (let i = CONTAINER_HEADER_OFFSET; i < lContainer.length; i++) {
        const subView = lContainer[i] as LView;
        if (subView[TVIEW].type === TViewType.Embedded) {
          clearViewDetachAnimationsImpl(subView);
        }
      }
    }
  }

  let child = tNode.child;
  while (child) {
    clearNestedViewDetachAnimations(lView, child);
    child = child.next;
  }
}
