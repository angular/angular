/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {DOCUMENT} from '@angular/common';
import {
  APP_ID,
  CSP_NONCE,
  Inject,
  Injectable,
  OnDestroy,
  Optional,
  PLATFORM_ID,
  ɵSharedStylesHost,
} from '@angular/core';

/** The style elements attribute name used to set value of `APP_ID` token. */
const APP_ID_ATTRIBUTE_NAME = 'ng-app-id';

/**
 * A record of usage for a specific style including all elements added to the DOM
 * that contain a given style.
 */
interface UsageRecord<T> {
  elements: T[];
  usage: number;
  server?: boolean;
}

/**
 * Removes all provided elements from the document.
 * @param elements An array of HTML Elements.
 */
function removeElements(elements: Iterable<HTMLElement>): void {
  for (const element of elements) {
    element.remove();
  }
}

// TODO(v23): Enable disabling styles instead of removing them in 3p as well.
// g3-only-start
// /**
//  * When a component that has styles is destroyed, we disable stylesheets
//  * instead of removing them to avoid performance issues related to style
//  * recalculation in a browser.
//  */
// function disableStyles(elements: Iterable<HTMLStyleElement | HTMLLinkElement>): void {
//   for (const element of elements) {
//     element.disabled = true;
//   }
// }
// /**
//  * Enables a stylesheet in a browser, see the `disableStyles` function
//  * docs for additional info.
//  */
// function enableStyles(elements: Iterable<HTMLStyleElement | HTMLLinkElement>): void {
//   for (const element of elements) {
//     element.disabled = false;
//   }
// }
// g3-only-end

/**
 * Creates a `style` element with the provided inline style content.
 * @param style A string of the inline style content.
 * @param doc A DOM Document to use to create the element.
 * @returns An HTMLStyleElement instance.
 */
function createStyleElement(style: string, doc: Document): HTMLStyleElement {
  const styleElement = doc.createElement('style');
  styleElement.textContent = style;

  return styleElement;
}

/**
 * Searches a DOM document's head element for style elements with a matching application
 * identifier attribute (`ng-app-id`) to the provide identifier and adds usage records for each.
 * @param doc An HTML DOM document instance.
 * @param appId A string containing an Angular application identifier.
 * @param inline A Map object for tracking inline (defined via `styles` in component decorator) style usage.
 * @param external A Map object for tracking external (defined via `styleUrls` in component decorator) style usage.
 * @returns Whether or not styles were added.
 */
function addServerStyles(
  doc: Document,
  appId: string,
  inline: Map<string, UsageRecord<HTMLStyleElement>>,
  external: Map<string, UsageRecord<HTMLLinkElement>>,
): boolean {
  const elements = doc.head?.querySelectorAll<HTMLStyleElement | HTMLLinkElement>(
    `style[${APP_ID_ATTRIBUTE_NAME}="${appId}"],link[${APP_ID_ATTRIBUTE_NAME}="${appId}"]`,
  );

  if (!elements || elements.length === 0) return false;

  for (const styleElement of elements) {
    styleElement.removeAttribute(APP_ID_ATTRIBUTE_NAME);
    if (styleElement instanceof HTMLLinkElement) {
      // Only use filename from href
      // The href is build time generated with a unique value to prevent duplicates.
      external.set(styleElement.href.slice(styleElement.href.lastIndexOf('/') + 1), {
        usage: 0,
        elements: [styleElement],
        server: true,
      });
    } else if (styleElement.textContent) {
      inline.set(styleElement.textContent, {
        usage: 0,
        elements: [styleElement],
        server: true,
      });
    }
  }

  return true;
}

/**
 * Creates a `link` element for the provided external style URL.
 * @param url A string of the URL for the stylesheet.
 * @param doc A DOM Document to use to create the element.
 * @returns An HTMLLinkElement instance.
 */
export function createLinkElement(url: string, doc: Document): HTMLLinkElement {
  const linkElement = doc.createElement('link');
  linkElement.setAttribute('rel', 'stylesheet');
  linkElement.setAttribute('href', url);

  return linkElement;
}

@Injectable()
export class SharedStylesHost implements ɵSharedStylesHost, OnDestroy {
  /**
   * Provides usage information for active inline style content and associated HTML <style> elements.
   * Embedded styles typically originate from the `styles` metadata of a rendered component.
   */
  private readonly inline = new Map<string /** content */, UsageRecord<HTMLStyleElement>>();

  /**
   * Provides usage information for active external style URLs and the associated HTML <link> elements.
   * External styles typically originate from the `ɵɵExternalStylesFeature` of a rendered component.
   */
  private readonly external = new Map<string /** URL */, UsageRecord<HTMLLinkElement>>();

  /**
   * Set of host DOM nodes that will have styles attached.
   */
  private readonly hosts = new Set<Node>();

  constructor(
    @Inject(DOCUMENT) private readonly doc: Document,
    @Inject(APP_ID) private readonly appId: string,
    @Inject(CSP_NONCE) @Optional() private readonly nonce?: string | null,
    // Cannot remove it due to backward compatibility
    // (it seems some TGP targets might be calling this constructor directly).
    @Inject(PLATFORM_ID) platformId: object = {},
  ) {
    const added = addServerStyles(doc, appId, this.inline, this.external);
    if (added) this.hosts.add(doc.head);
  }

  addStyles(styles: string[], urls?: string[]): void {
    for (const value of styles) {
      this.addUsage(value, this.inline, createStyleElement);
    }

    urls?.forEach((value) => this.addUsage(value, this.external, createLinkElement));
  }

  // TODO(v23): Enable disabling styles instead of removing them in 3p as well.
  // g3-only-start
  // /**
  //  * Disables embedded styles in the DOM that were added as HTML `style` elements.
  //  * @param styles An array of style content strings.
  //  */
  // disableStyles(styles: string[], urls?: string[]): void {
  //   for (const value of styles) {
  //     this.disableUsage(value, this.inline);
  //   }
  //
  //   urls?.forEach((value) => this.disableUsage(value, this.external));
  // }
  //
  // /**
  //  * Alias to disableStyles to preserve backward compatibility for internal Google usage of this method
  //  * TODO - cleanup after internal usage has been migrated to use disableStyles instead
  //  * @param styles An array of style content strings.
  //  */
  // removeStyles(styles: string[], urls?: string[]): void {
  //   this.disableStyles(styles, urls);
  // }
  // g3-only-end
  // 3p-only-start
  /**
   * Removes embedded styles from the DOM that were added as HTML `style` elements.
   * @param styles An array of style content strings.
   */
  removeStyles(styles: string[], urls?: string[]): void {
    for (const value of styles) {
      this.removeUsage(value, this.inline);
    }

    urls?.forEach((value) => this.removeUsage(value, this.external));
  }
  // 3p-only-end

  protected addUsage<T extends HTMLLinkElement | HTMLStyleElement>(
    value: string,
    usages: Map<string, UsageRecord<T>>,
    creator: (value: string, doc: Document) => T,
  ): void {
    // Attempt to get any current usage of the value
    const record = usages.get(value);

    // If existing, just increment the usage count
    if (record) {
      if ((typeof ngDevMode === 'undefined' || ngDevMode) && record.server) {
        // `record.server` indicates a preexisting server generated style.
        // This attribute is solely used for debugging purposes of SSR style reuse.
        record.elements.forEach((element) => element.setAttribute('ng-style-reused', ''));
      }
      // TODO(v23): Enable disabling styles instead of removing them in 3p as well.
      // g3-only-start
      // if (record.usage === 0) {
      //   enableStyles(record.elements);
      // }
      // g3-only-end
      record.usage++;
    } else {
      // Otherwise, create an entry to track the elements and add element for each host
      usages.set(value, {
        usage: 1,
        elements: [...this.hosts].map((host) => this.addElement(host, creator(value, this.doc))),
      });
    }
  }

  // TODO(v23): Enable disabling styles instead of removing them in 3p as well.
  // g3-only-start
  // protected disableUsage<T extends HTMLLinkElement | HTMLStyleElement>(
  //   value: string,
  //   usages: Map<string, UsageRecord<T>>,
  // ): void {
  //   // Attempt to get any current usage of the value
  //   const record = usages.get(value);
  //
  //   // If there is a record, reduce the usage count and if no longer used,
  //   // disable the stylesheet
  //   if (record) {
  //     record.usage--;
  //     if (record.usage === 0) {
  //       disableStyles(record.elements);
  //     }
  //   }
  // }
  //
  // /**
  //  * Fully removes style elements from the DOM and clears their usage records.
  //  * Used during HMR to clean up styles from replaced components.
  //  */
  // removeUsagesAndElements(styles: string[], urls?: string[]): void {
  //   for (const value of styles) {
  //     this.removeUsageAndElement(value, this.inline);
  //   }
  //   urls?.forEach((value) => this.removeUsageAndElement(value, this.external));
  // }
  //
  // protected removeUsageAndElement<T extends HTMLLinkElement | HTMLStyleElement>(
  //   value: string,
  //   usages: Map<string, UsageRecord<T>>,
  // ): void {
  //   const record = usages.get(value);
  //   if (record) {
  //     removeElements(record.elements);
  //     usages.delete(value);
  //   }
  // }
  // g3-only-end
  // 3p-only-start
  protected removeUsage<T extends HTMLElement>(
    value: string,
    usages: Map<string, UsageRecord<T>>,
  ): void {
    // Attempt to get any current usage of the value
    const record = usages.get(value);

    // If there is a record, reduce the usage count and if no longer used,
    // remove from DOM and delete usage record.
    if (record) {
      record.usage--;
      if (record.usage <= 0) {
        removeElements(record.elements);
        usages.delete(value);
      }
    }
  }
  // 3p-only-end

  ngOnDestroy(): void {
    for (const [, {elements}] of [...this.inline, ...this.external]) {
      removeElements(elements);
    }
    this.hosts.clear();
  }

  addHost(hostNode: Node): void {
    if (this.hosts.has(hostNode)) return;

    this.hosts.add(hostNode);

    // Add existing styles to new host
    for (const [style, {elements}] of this.inline) {
      elements.push(this.addElement(hostNode, createStyleElement(style, this.doc)));
    }
    for (const [url, {elements}] of this.external) {
      elements.push(this.addElement(hostNode, createLinkElement(url, this.doc)));
    }
  }

  removeHost(hostNode: Node): void {
    this.hosts.delete(hostNode);

    for (const record of [...this.inline.values(), ...this.external.values()]) {
      const remaining: Array<HTMLStyleElement | HTMLLinkElement> = [];
      for (const element of record.elements) {
        if (element.parentNode === hostNode) {
          element.remove();
        } else {
          remaining.push(element);
        }
      }
      record.elements = remaining;
    }
  }

  private addElement<T extends HTMLElement>(host: Node, element: T): T {
    // Add a nonce if present
    if (this.nonce) {
      element.setAttribute('nonce', this.nonce);
    }

    // Add application identifier when on the server to support client-side reuse
    if (typeof ngServerMode !== 'undefined' && ngServerMode) {
      element.setAttribute(APP_ID_ATTRIBUTE_NAME, this.appId);
    }

    // Insert the element into the DOM with the host node as parent
    return host.appendChild(element);
  }
}
