/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {AnimationLViewData} from '../../src/animation/interfaces';
import {allLeavingAnimations} from '../../src/animation/longest_animation';
import {ANIMATION_QUEUE, AnimationQueue} from '../../src/animation/queue';
import {leavingNodes, trackLeavingNodes} from '../../src/animation/utils';
import {Injector} from '../../src/di/injector';
import {TNode, TNodeType} from '../../src/render3/interfaces/node';
import {RElement} from '../../src/render3/interfaces/renderer_dom';
import {ANIMATIONS, ID, LView, TVIEW} from '../../src/render3/interfaces/view';
import {
  cancelLeavingNodes,
  clearReusedNode,
  areLeaveAnimationsEnabled,
  clearViewDetachAnimations,
  enableAnimationRuntimeSupport,
  enableViewDetachAnimationsSupport,
  initViewDetachAnimations,
  isReusedNode,
  maybeQueueEnterAnimation,
  resetAnimationRuntimeSupportForTests,
  runLeaveAnimationsWithCallback,
  trackLeavingNodes as trackLeavingNodesIfEnabled,
} from '../../src/render3/node_animations';

describe('node animations runtime switch', () => {
  const tNode = {
    index: 22,
    type: TNodeType.Element,
    parent: null,
    child: null,
    next: null,
  } as unknown as TNode;
  const parent = {} as RElement;
  let queue: AnimationQueue;
  let injector: Injector;

  // A view with no child nodes whose node 22 carries the given animation data, the way the
  // animate instructions record it.
  function viewWith(animations: AnimationLViewData): LView {
    const lView: unknown[] = [];
    lView[TVIEW] = {firstChild: null};
    lView[ID] = 4242;
    lView[ANIMATIONS] = animations;
    return lView as unknown as LView;
  }

  function fakeElement(): HTMLElement {
    return {
      parentNode: null,
      previousSibling: null,
      dispatchEvent: jasmine.createSpy('dispatchEvent'),
    } as unknown as HTMLElement;
  }

  beforeEach(() => {
    resetAnimationRuntimeSupportForTests();
    queue = {queue: new Set(), isScheduled: false, scheduler: null, injector: null!};
    injector = Injector.create({providers: [{provide: ANIMATION_QUEUE, useValue: queue}]});
  });

  afterEach(() => {
    resetAnimationRuntimeSupportForTests();
    allLeavingAnimations.delete(4242);
  });

  describe('before an animate instruction ran', () => {
    it('should remove a node right away, without touching the animation queue', () => {
      const animateFn = jasmine.createSpy('animateFn');
      const lView = viewWith({leave: new Map([[tNode.index, {animateFns: [animateFn]}]])});
      const callback = jasmine.createSpy('callback');

      runLeaveAnimationsWithCallback(lView, tNode, injector, callback);

      expect(callback).toHaveBeenCalledOnceWith(false);
      expect(animateFn).not.toHaveBeenCalled();
      expect(queue.queue.size).toBe(0);
    });

    it('should not queue enter animations', () => {
      const animateFn = jasmine.createSpy('animateFn');
      const lView = viewWith({enter: new Map([[tNode.index, {animateFns: [animateFn]}]])});

      maybeQueueEnterAnimation(lView, parent, tNode, injector);

      expect(queue.queue.size).toBe(0);
    });

    it('should not track leave animations across a detach', () => {
      const lView = viewWith({});

      initViewDetachAnimations(lView);
      expect(lView[ANIMATIONS]!.detachedLeaveAnimationFns).toBeUndefined();

      clearViewDetachAnimations(lView);
      expect(lView[ANIMATIONS]!.detachedLeaveAnimationFns).toBeUndefined();
    });

    it('should not track leaving nodes or mark inserted nodes as reused', () => {
      const el = fakeElement();
      const lView = viewWith({});

      trackLeavingNodesIfEnabled(tNode, el, lView);
      expect(leavingNodes.has(tNode)).toBe(false);

      cancelLeavingNodes(tNode, el, lView);
      expect(isReusedNode(el)).toBe(false);
      expect(el.dispatchEvent).not.toHaveBeenCalled();
    });
  });

  describe('once an animate instruction enabled the runtime', () => {
    it('should queue the leave animation and wait before removing the node', () => {
      enableAnimationRuntimeSupport();
      const animateFn = jasmine.createSpy('animateFn');
      const lView = viewWith({leave: new Map([[tNode.index, {animateFns: [animateFn]}]])});
      const callback = jasmine.createSpy('callback');

      runLeaveAnimationsWithCallback(lView, tNode, injector, callback);

      expect(callback).not.toHaveBeenCalled();
      expect(queue.queue.size).toBe(1);
    });

    it('should queue enter animations', () => {
      enableAnimationRuntimeSupport();
      const animateFn = jasmine.createSpy('animateFn');
      const lView = viewWith({enter: new Map([[tNode.index, {animateFns: [animateFn]}]])});

      maybeQueueEnterAnimation(lView, parent, tNode, injector);

      expect(queue.queue.has(animateFn)).toBe(true);
    });

    it('should track leave animations across a detach only when leave is enabled', () => {
      enableAnimationRuntimeSupport();
      const lView = viewWith({});

      initViewDetachAnimations(lView);
      expect(lView[ANIMATIONS]!.detachedLeaveAnimationFns).toBeUndefined();
      expect(areLeaveAnimationsEnabled()).toBe(false);

      enableViewDetachAnimationsSupport();
      expect(areLeaveAnimationsEnabled()).toBe(true);
      initViewDetachAnimations(lView);
      expect(lView[ANIMATIONS]!.detachedLeaveAnimationFns).toEqual([]);

      clearViewDetachAnimations(lView);
      expect(lView[ANIMATIONS]!.detachedLeaveAnimationFns).toBeUndefined();
    });

    it('should mark a leaving node that is inserted again as reused', () => {
      enableAnimationRuntimeSupport();
      const el = fakeElement();
      const lView = viewWith({});

      trackLeavingNodesIfEnabled(tNode, el, lView);
      expect(leavingNodes.get(tNode)?.length).toBe(1);

      cancelLeavingNodes(tNode, el, lView);
      expect(leavingNodes.has(tNode)).toBe(false);
      expect(isReusedNode(el)).toBe(true);

      clearReusedNode(el);
      expect(isReusedNode(el)).toBe(false);
    });

    it('should clear tracked leavingNodes when resolving the animation queue fails', () => {
      enableAnimationRuntimeSupport();
      const el = {} as HTMLElement;
      const lView = viewWith({leave: new Map([[tNode.index, {animateFns: []}]])});
      (lView as unknown[])[tNode.index] = el;
      trackLeavingNodes(tNode, el, lView);
      expect(leavingNodes.get(tNode)?.length).toBe(1);

      const brokenInjector = {
        get() {
          throw new Error('Injector destroyed');
        },
      } as unknown as Injector;
      const callback = jasmine.createSpy('callback');

      runLeaveAnimationsWithCallback(lView, tNode, brokenInjector, callback);

      expect(callback).toHaveBeenCalledOnceWith(false);
      expect(leavingNodes.get(tNode)).toBeUndefined();
    });

    it('should clear tracked leavingNodes after leave animations settle', async () => {
      enableAnimationRuntimeSupport();
      const el = {} as HTMLElement;
      const animateFn = () => ({promise: Promise.resolve(), resolve: () => {}});
      const lView = viewWith({leave: new Map([[tNode.index, {animateFns: [animateFn]}]])});
      (lView as unknown[])[tNode.index] = el;
      trackLeavingNodes(tNode, el, lView);
      expect(leavingNodes.get(tNode)?.length).toBe(1);

      const callback = jasmine.createSpy('callback');
      runLeaveAnimationsWithCallback(lView, tNode, injector, callback);

      for (const queuedFn of queue.queue) {
        queuedFn();
      }
      await Promise.resolve();
      await Promise.resolve();

      expect(callback).toHaveBeenCalledOnceWith(true);
      expect(leavingNodes.get(tNode)).toBeUndefined();
    });
  });
});
