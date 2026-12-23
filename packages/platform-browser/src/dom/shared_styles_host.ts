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
  type EnvironmentProviders,
  Inject,
  Injectable,
  makeEnvironmentProviders,
  OnDestroy,
  Optional,
  PLATFORM_ID,
  ɵSHARED_STYLES_HOST as SHARED_STYLES_HOST,
  ɵSharedStylesHost,
} from '@angular/core';

/**
 * Restricts Angular's shared style injection exclusively to `ShadowRoot` hosts so that
 * component styles never leak into `document.head` (and skips adopting or mutating SSR
 * `<style ng-app-id>` elements in `document.head`).
 *
 * Useful for Angular applications embedded inside Shadow DOM (e.g. micro-frontends,
 * custom elements, or browser extensions) that must not affect the host document.
 *
 * ```ts
 * bootstrapApplication(App, {
 *   providers: [provideShadowRootOnlyStyles()],
 * });
 * ```
 *
 * Note: During server-side rendering (`ShadowRoot` is unavailable), no component styles
 * will be emitted when this provider is enabled.
 *
 * @experimental 21.3
 */
export function provideShadowRootOnlyStyles(): EnvironmentProviders {
  return makeEnvironmentProviders([
    {provide: SHARED_STYLES_HOST, useClass: ShadowOnlySharedStylesHost},
  ]);
}

function isShadowRoot(node: Node): node is ShadowRoot {
  const shadowRootCtor =
    node.ownerDocument?.defaultView?.ShadowRoot ??
    (typeof ShadowRoot !== 'undefined' ? ShadowRoot : undefined);
  return shadowRootCtor !== undefined && node instanceof shadowRootCtor;
}

/** The style elements attribute name used to set value of `APP_ID` token. */
const APP_ID_ATTRIBUTE_NAME = 'ng-app-id';

/**
 * A record of usage for a specific style including all elements added to the DOM
 * that contain a given style.
 */
interface UsageRecord<T> {
  elements: T[];
  usage: number;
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
      });
    } else if (styleElement.textContent) {
      inline.set(styleElement.textContent, {usage: 0, elements: [styleElement]});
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
   * Whether the constructor should adopt SSR `<style ng-app-id>` elements from `document.head`.
   */
  protected static adoptServerStyles = true;

  /**
   * Map of host DOM nodes that will have styles attached to their registration reference count.
   */
  private readonly hosts = new Map<Node, number>();

  constructor(
    @Inject(DOCUMENT) private readonly doc: Document,
    @Inject(APP_ID) private readonly appId: string,
    @Inject(CSP_NONCE) @Optional() private readonly nonce?: string | null,
    // Cannot remove it due to backward compatibility
    // (it seems some TGP targets might be calling this constructor directly).
    @Inject(PLATFORM_ID) platformId: object = {},
  ) {
    if ((this.constructor as typeof SharedStylesHost).adoptServerStyles) {
      const added = addServerStyles(doc, appId, this.inline, this.external);
      if (added) this.hosts.set(doc.head, 1);
    }
  }

  addStyles(styles: string[], urls?: string[]): void {
    for (const value of styles) {
      this.addUsage(value, this.inline, createStyleElement);
    }

    urls?.forEach((value) => this.addUsage(value, this.external, createLinkElement));
  }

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

  protected addUsage<T extends HTMLElement>(
    value: string,
    usages: Map<string, UsageRecord<T>>,
    creator: (value: string, doc: Document) => T,
  ): void {
    // Attempt to get any current usage of the value
    const record = usages.get(value);

    // If existing, just increment the usage count
    if (record) {
      if ((typeof ngDevMode === 'undefined' || ngDevMode) && record.usage === 0) {
        // A usage count of zero indicates a preexisting server generated style.
        // This attribute is solely used for debugging purposes of SSR style reuse.
        record.elements.forEach((element) => element.setAttribute('ng-style-reused', ''));
      }
      record.usage++;
    } else {
      // Otherwise, create an entry to track the elements and add element for each host
      usages.set(value, {
        usage: 1,
        elements: Array.from(this.hosts.keys(), (host) =>
          this.addElement(host, creator(value, this.doc)),
        ),
      });
    }
  }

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

  ngOnDestroy(): void {
    for (const [, {elements}] of [...this.inline, ...this.external]) {
      removeElements(elements);
    }
    this.hosts.clear();
  }

  addHost(hostNode: Node): void {
    const count = this.hosts.get(hostNode);
    if (count !== undefined) {
      this.hosts.set(hostNode, count + 1);
      return;
    }

    this.hosts.set(hostNode, 1);

    // Add existing styles to new host
    for (const [style, {elements}] of this.inline) {
      elements.push(this.addElement(hostNode, createStyleElement(style, this.doc)));
    }
    for (const [url, {elements}] of this.external) {
      elements.push(this.addElement(hostNode, createLinkElement(url, this.doc)));
    }
  }

  removeHost(hostNode: Node): void {
    const count = this.hosts.get(hostNode);
    if (count === undefined) {
      return;
    }
    if (count > 1) {
      this.hosts.set(hostNode, count - 1);
      return;
    }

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

/**
 * `SharedStylesHost` variant that restricts style injection exclusively to `ShadowRoot` hosts
 * and skips adopting SSR `<style ng-app-id>` elements from `document.head`.
 */
@Injectable()
export class ShadowOnlySharedStylesHost extends SharedStylesHost {
  protected static override adoptServerStyles = false;

  override addHost(hostNode: Node): void {
    if (!isShadowRoot(hostNode)) {
      return;
    }
    super.addHost(hostNode);
  }
}
