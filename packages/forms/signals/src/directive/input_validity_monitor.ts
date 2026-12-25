/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {DOCUMENT} from '@angular/common';
import {
  afterNextRender,
  Injectable,
  Injector,
  CSP_NONCE,
  inject,
  type OnDestroy,
  forwardRef,
  type DestroyRef,
} from '@angular/core';

/**
 * Service that monitors validity state changes on native form elements.
 *
 * It works by dynamically installing a CSS animation on the `:valid` and `:invalid` states of
 * `input` and `textarea` elements. Each state uses a differently named animation, so a validity
 * change restarts the animation and fires an `animationstart` event, even when no `input` event
 * fires (e.g. clearing a date input).
 */
@Injectable({providedIn: 'root', useClass: forwardRef(() => AnimationInputValidityMonitor)})
export abstract class InputValidityMonitor {
  abstract watchValidity(
    destroyRef: DestroyRef,
    element: HTMLInputElement,
    callback: () => void,
  ): void;
  abstract isBadInput(element: HTMLInputElement): boolean;
}

@Injectable()
export class AnimationInputValidityMonitor extends InputValidityMonitor implements OnDestroy {
  private readonly document = inject(DOCUMENT);
  private readonly cspNonce = inject(CSP_NONCE, {optional: true});
  private readonly injector = inject(Injector);
  private readonly injectedStyles = new WeakMap<Document | ShadowRoot, HTMLStyleElement>();

  /** Starts watching the given element for validity state changes. */
  override watchValidity(
    destroyRef: DestroyRef,
    element: HTMLInputElement,
    callback: () => void,
  ): void {
    if (typeof ngServerMode !== 'undefined' && ngServerMode) {
      return;
    }

    if (element.isConnected) {
      this.ensureAnimationStyle(element);
    } else {
      // Embedded views (e.g. `@if` and `@for`) are created before they are attached to the DOM, so
      // the root node of the element isn't its document or shadow root yet.
      const renderRef = afterNextRender(
        {write: () => this.ensureAnimationStyle(element)},
        {injector: this.injector},
      );
      destroyRef.onDestroy(() => renderRef.destroy());
    }

    const onAnimationStart = (event: Event) => {
      const animationEvent = event as AnimationEvent;
      if (
        animationEvent.animationName === 'ng-valid' ||
        animationEvent.animationName === 'ng-invalid'
      ) {
        callback();
      }
    };
    element.addEventListener('animationstart', onAnimationStart);
    destroyRef.onDestroy(() => {
      element.removeEventListener('animationstart', onAnimationStart);
    });
  }

  override isBadInput(element: HTMLInputElement): boolean {
    return element.validity?.badInput ?? false;
  }

  /** Adds the animation styles to the root node of the element, unless it already has them. */
  private ensureAnimationStyle(element: HTMLInputElement): void {
    const rootNode = element.getRootNode() as Document | ShadowRoot;
    if (!this.injectedStyles.has(rootNode)) {
      this.injectedStyles.set(rootNode, this.createAnimationStyle(rootNode));
    }
  }

  private createAnimationStyle(rootNode: Document | ShadowRoot): HTMLStyleElement {
    const element = this.document.createElement('style');
    if (this.cspNonce) {
      element.nonce = this.cspNonce;
    }
    element.textContent = `
      @keyframes ng-valid {}
      @keyframes ng-invalid {}
      input:valid, textarea:valid {
        animation: ng-valid 0.001s;
      }
      input:invalid, textarea:invalid {
        animation: ng-invalid 0.001s;
      }
    `;
    if (rootNode.nodeType === 9 /* Node.DOCUMENT_NODE */) {
      (rootNode as Document).head?.appendChild(element);
    } else {
      rootNode.appendChild(element);
    }
    return element;
  }

  ngOnDestroy(): void {
    // We explicitly clean up the main document's injected style wrapper.
    this.injectedStyles.get(this.document)?.remove();

    // We do not need to iterate over ShadowRoots to clean them up.
    // The WeakMap drops the reference when the ShadowRoot is destroyed,
    // and the DOM subtree takes care of its own garbage collection.
  }
}
