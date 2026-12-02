/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

/**
 * Locks page scrolling without hiding the scrollbar.
 *
 * Setting `overflow: hidden` on the body alone removes a classic scrollbar, which changes the
 * width available to the page. In Safari this can cross a media query breakpoint while the lock
 * is active.
 *
 * Instead, the root keeps its scrollbar, while the body is limited to the viewport height and
 * clips its content. The scroll position moves to the body while the lock is active, so the page
 * doesn't jump, and is restored when the lock is released.
 *
 * @returns A function that releases the lock.
 */
export function lockPageScroll(document: Document): () => void {
  const {documentElement: root, body} = document;
  const win = document.defaultView;
  const top = win?.scrollY ?? 0;

  root.style.overflowY = 'scroll';
  body.style.height = '100vh';
  body.style.boxSizing = 'border-box';
  body.style.overflowY = 'hidden';
  body.scrollTop = top;

  return () => {
    root.style.removeProperty('overflow-y');
    body.style.removeProperty('height');
    body.style.removeProperty('box-sizing');
    body.style.removeProperty('overflow-y');
    win?.scrollTo({top, behavior: 'instant'});
  };
}
