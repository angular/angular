/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  ComponentSignalNodePosition,
  DirectivePosition,
  ElementPosition,
  LifecycleProfile,
} from '../../../../../protocol';
import {Frame} from '../../application-environment';
import {ApplicationOperations} from '../../application-operations';
import {SETTINGS_STORE_KEY} from '../settings_store';

export class AppOperationsMock extends ApplicationOperations {
  private storage: {[key: string]: unknown} = {};

  /** Helper method – gives access to stored settings */
  getStoredSettings() {
    return this.storage[SETTINGS_STORE_KEY] as {[key: string]: unknown};
  }

  override async setStorageItems(items: {[key: string]: unknown}): Promise<void> {
    this.storage = {
      ...this.storage,
      ...items,
    };
  }

  override async getStorageItems(items: string[]): Promise<{[key: string]: unknown}> {
    const obj: {[key: string]: unknown} = {};
    for (const item of items) {
      obj[item] = this.storage[item];
    }
    return obj;
  }

  override removeStorageItems(items: string[]): Promise<void> {
    throw new Error('Method not implemented.');
  }

  override viewSource(position: ElementPosition, target: Frame, directiveIndex?: number): void {
    throw new Error('Method not implemented.');
  }

  override selectDomElement(position: ElementPosition, target: Frame): void {
    throw new Error('Method not implemented.');
  }

  override inspect(
    directivePosition: DirectivePosition,
    objectPath: string[],
    target: Frame,
  ): void {
    throw new Error('Method not implemented.');
  }

  override inspectSignal(position: ComponentSignalNodePosition, target: Frame): void {
    throw new Error('Method not implemented.');
  }

  override async setSignalBreakpoint(
    position: ComponentSignalNodePosition,
    target: Frame,
  ): Promise<boolean> {
    return true;
  }

  override async removeSignalBreakpoint(
    position: ComponentSignalNodePosition,
    target: Frame,
  ): Promise<boolean> {
    return true;
  }

  override async getActiveSignalBreakpoints(target: Frame): Promise<ComponentSignalNodePosition[]> {
    return [];
  }

  override onSignalBreakpointsCleared(callback: () => void): () => void {
    return () => {};
  }

  override viewSourceFromRouter(name: string, type: string, target: Frame): void {
    throw new Error('Method not implemented.');
  }

  override viewSourceFromProfiler(
    directiveName: string,
    target: Frame,
    position?: ElementPosition,
    lifecycleHook?: keyof LifecycleProfile,
  ): void {
    throw new Error('Method not implemented.');
  }
}
