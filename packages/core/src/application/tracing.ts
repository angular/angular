/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {InjectionToken} from '../di/injection_token';
import type {AbstractType, Type} from '../interface/type';

/** Actions that are supported by the tracing framework. */
export enum TracingAction {
  CHANGE_DETECTION,
  AFTER_NEXT_RENDER,
}

/** A single tracing snapshot. */
export interface TracingSnapshot {
  run<T>(action: TracingAction, fn: () => T): T;

  /** Disposes of the tracing snapshot. Must be run exactly once per TracingSnapshot. */
  dispose(): void;
}

/**
 * Injection token for a `TracingService`, optionally provided.
 */
export const TracingService: InjectionToken<TracingService<TracingSnapshot>> = new InjectionToken<
  TracingService<TracingSnapshot>
>(typeof ngDevMode !== 'undefined' && ngDevMode ? 'TracingService' : '');

/**
 * Tracing mechanism which can associate causes (snapshots) with runs of
 * subsequent operations.
 *
 * Not defined by Angular directly, but defined in contexts where tracing is
 * desired.
 */
export interface TracingService<T extends TracingSnapshot> {
  /**
   * Take a snapshot of the current context which will be stored by Angular and
   * used when additional work is performed that was scheduled in this context.
   *
   * @param linkedSnapshot Optional snapshot to use link to the current context.
   * The caller is no longer responsible for calling dispose on the linkedSnapshot.
   *
   * @return The tracing snapshot. The caller is responsible for diposing of the
   * snapshot.
   */
  snapshot(linkedSnapshot: T | null): T;

  /**
   * Propagate the current tracing context to the provided function.
   * @param fn A function.
   * @return A function that will propagate the current tracing context.
   */
  propagate?<T extends Function>(fn: T): T;

  /**
   * Wrap an event listener bound by the framework for tracing.
   * @param element Element on which the event is bound.
   * @param eventName Name of the event.
   * @param handler Event handler.
   * @return A new event handler to be bound instead of the original one.
   */
  wrapEventListener?<T extends Function>(element: HTMLElement, eventName: string, handler: T): T;

  /**
   * Trace the creation of a component instance.
   * @param className Name of the component. May be null if the class is anonymous.
   * @param fn Function that creates the component instance.
   * @param componentType Reference to the component class that's being created.
   */
  componentCreate?<T>(
    className: string | null,
    fn: () => T,
    componentType: Type<unknown> | AbstractType<unknown>,
  ): T;
}
