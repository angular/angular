/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {InjectionToken} from '../../di/injection_token';

/** Token used to retrieve the `SharedStylesHost`. */
export const SHARED_STYLES_HOST: InjectionToken<SharedStylesHost> =
  new InjectionToken<SharedStylesHost>(
    typeof ngDevMode !== 'undefined' && ngDevMode ? 'SHARED_STYLES_HOST' : '',
  );

/** Manages stylesheets for components in the application. */
export interface SharedStylesHost {
  /**
   * Adds embedded styles to the DOM via HTML `style` elements.
   * @param styles An array of style content strings.
   * @param urls An array of URLs to be added as link tags.
   */
  addStyles(styles: string[], urls?: string[]): void;

  // TODO(v23): Enable disabling styles instead of removing them in 3p as well.
  // g3-only-start
  // /**
  //  * Disables styles of destroyed components instead of removing them from the DOM.
  //  * This avoids expensive style recalculations triggered by DOM removal.
  //  * @param styles An array of style content strings.
  //  * @param urls An array of URLs to be disabled as link tags.
  //  */
  // disableStyles(styles: string[], urls?: string[]): void;
  // g3-only-end

  /**
   * Removes embedded styles from the DOM that were added as HTML `style` elements.
   * @param styles An array of style content strings.
   * @param urls An array of URLs to be removed as link tags.
   */
  removeStyles(styles: string[], urls?: string[]): void;

  /**
   * Adds a host node to contain styles added to the DOM and adds all existing style usage to
   * the newly added host node.
   *
   * @param hostNode The node to contain styles added to the DOM.
   */
  addHost(hostNode: Node): void;

  /**
   * Removes a host node from the set of style hosts and removes all existing style usage from
   * the removed host node.
   *
   * @param hostNode The node to remove from the set of style hosts.
   */
  removeHost(hostNode: Node): void;
}
