/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {lockPageScroll} from './scroll-lock';

describe('lockPageScroll', () => {
  const {documentElement: root, body} = document;
  let spacer: HTMLElement;

  beforeEach(() => {
    spacer = document.createElement('div');
    spacer.style.height = '5000px';
    body.appendChild(spacer);
    window.scrollTo({top: 300, behavior: 'instant'});
  });

  afterEach(() => {
    spacer.remove();
    window.scrollTo({top: 0, behavior: 'instant'});
  });

  it('should keep the root scrollbar while locked', () => {
    const unlock = lockPageScroll(document);

    expect(root.style.overflowY).toBe('scroll');
    expect(body.style.overflowY).toBe('hidden');
    expect(body.style.height).toBe('100vh');

    unlock();
  });

  it('should keep the visible scroll position while locked', () => {
    const unlock = lockPageScroll(document);

    expect(window.scrollY).toBe(0);
    expect(body.scrollTop).toBe(300);

    unlock();
  });

  it('should restore the styles and the scroll position once released', () => {
    lockPageScroll(document)();

    expect(root.style.overflowY).toBe('');
    expect(body.style.overflowY).toBe('');
    expect(body.style.height).toBe('');
    expect(body.style.boxSizing).toBe('');
    expect(window.scrollY).toBe(300);
  });
});
