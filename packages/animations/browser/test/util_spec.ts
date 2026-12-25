/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import {isNode} from '@angular/private/testing';

import {eraseStyles, setStyles} from '../src/util';

describe('animations browser util', () => {
  if (isNode) {
    it('should pass', () => {});
    return;
  }

  let form: HTMLFormElement;
  let control: HTMLButtonElement;

  beforeEach(() => {
    form = document.createElement('form');
    control = document.createElement('button');
    control.name = 'style';
    form.appendChild(control);
    document.body.appendChild(form);
  });

  afterEach(() => {
    form.remove();
  });

  it('should apply styles to the form when a control shadows style', () => {
    form.setAttribute('style', 'color: blue;');
    const formerStyles = new Map<string, string | number>();
    setStyles(form, new Map<string, string | number>([['color', 'red']]), formerStyles);

    expect(formerStyles.get('color')).toBe('blue');
    expect(form.getAttribute('style')).toContain('color: red');
    expect(control.hasAttribute('style')).toBe(false);
  });

  it('should not write animation styles to a control that shadows style', () => {
    setStyles(form, new Map<string, string | number>([['outerHTML', '<span>replaced</span>']]));

    expect(form.querySelector('button')).toBe(control);
  });

  it('should not erase properties from a control that shadows style', () => {
    form.setAttribute('style', 'color: red;');
    eraseStyles(form, new Map<string, string | number>([['color', 'red']]));

    expect(form.getAttribute('style') ?? '').not.toContain('color');
  });
});
