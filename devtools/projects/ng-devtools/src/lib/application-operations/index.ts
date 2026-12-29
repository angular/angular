/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Frame} from '../application-environment';
import {
  ComponentSignalNodePosition,
  DirectivePosition,
  ElementPosition,
  LifecycleProfile,
} from '../../../../protocol';

export abstract class ApplicationOperations {
  abstract viewSource(position: ElementPosition, target: Frame, directiveIndex?: number): void;
  abstract selectDomElement(position: ElementPosition, target: Frame): void;
  abstract inspect(directivePosition: DirectivePosition, objectPath: string[], target: Frame): void;
  abstract inspectSignal(position: ComponentSignalNodePosition, target: Frame): void;

  /** Sets a breakpoint on a signal consumer function. @returns Promise resolving to true if set successfully, false otherwise. */
  abstract setSignalBreakpoint(
    position: ComponentSignalNodePosition,
    target: Frame,
  ): Promise<boolean>;

  /** Removes a breakpoint from a signal consumer function. @returns Promise resolving to true if removed successfully, false otherwise. */
  abstract removeSignalBreakpoint(
    position: ComponentSignalNodePosition,
    target: Frame,
  ): Promise<boolean>;

  /** Fetches all active signal breakpoints for the inspected tab/frame. */
  abstract getActiveSignalBreakpoints(target: Frame): Promise<ComponentSignalNodePosition[]>;

  /** Registers a listener invoked when all signal breakpoints for the tab are cleared (e.g. on debugger detach). @returns An unsubscribe function. */
  abstract onSignalBreakpointsCleared(callback: () => void): () => void;
  abstract viewSourceFromRouter(name: string, type: string, target: Frame): void;
  abstract viewSourceFromProfiler(
    directiveName: string,
    target: Frame,
    position?: ElementPosition,
    lifecycleHook?: keyof LifecycleProfile,
  ): void;
  abstract setStorageItems(items: {[key: string]: unknown}): Promise<void>;
  abstract getStorageItems(items: string[]): Promise<{[key: string]: unknown}>;
  abstract removeStorageItems(items: string[]): Promise<void>;
}
