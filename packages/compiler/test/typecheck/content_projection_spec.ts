/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {parseTemplate} from '../../src/render3/view/template';
import {Content, Element} from '../../src/render3/r3_ast';
import {formatUnsupportedNgContentAttributeMessage} from '../../src/typecheck/oob';
import {
  getContentAttributesInProjectionSlots,
  isAllowedNgContentAttribute,
} from '../../src/typecheck/ops/content_projection';

function parseChildren(template: string) {
  const parsed = parseTemplate(template, 'test.html');
  expect(parsed.errors).toBeNull();
  const root = parsed.nodes[0] as Element;
  return root.children;
}

describe('ng-content projection attribute validation', () => {
  describe('isAllowedNgContentAttribute', () => {
    it('should allow Angular-recognized ng-content attributes', () => {
      expect(isAllowedNgContentAttribute('select')).toBeTrue();
      expect(isAllowedNgContentAttribute('SELECT')).toBeTrue();
      expect(isAllowedNgContentAttribute('ngProjectAs')).toBeTrue();
      expect(isAllowedNgContentAttribute('ngPreserveWhitespaces')).toBeTrue();
    });

    it('should disallow unsupported attributes including ngSkipHydration and ngNonBindable', () => {
      expect(isAllowedNgContentAttribute('ngSkipHydration')).toBeFalse();
      expect(isAllowedNgContentAttribute('ngNonBindable')).toBeFalse();
      expect(isAllowedNgContentAttribute('class')).toBeFalse();
      expect(isAllowedNgContentAttribute('id')).toBeFalse();
      expect(isAllowedNgContentAttribute('slot')).toBeFalse();
      expect(isAllowedNgContentAttribute('selector')).toBeFalse();
      expect(isAllowedNgContentAttribute('selection')).toBeFalse();
    });
  });

  describe('formatUnsupportedNgContentAttributeMessage', () => {
    it('should suggest select for selection and selector typos', () => {
      expect(formatUnsupportedNgContentAttributeMessage('selection')).toBe(
        `'selection' is not supported on ng-content. Did you mean 'select'?`,
      );
      expect(formatUnsupportedNgContentAttributeMessage('Selector')).toBe(
        `'Selector' is not supported on ng-content. Did you mean 'select'?`,
      );
    });

    it('should return a generic message for other attributes', () => {
      expect(formatUnsupportedNgContentAttributeMessage('class')).toBe(
        `'class' is not supported on ng-content.`,
      );
    });
  });

  describe('getContentAttributesInProjectionSlots', () => {
    it('should return null when there are no ng-content children', () => {
      const children = parseChildren(`<proj><div card-header></div></proj>`);
      expect(getContentAttributesInProjectionSlots(children, ['[card-header]'])).toBeNull();
    });

    it('should return null when ng-content only has allowed attributes or ngProjectAs', () => {
      const children = parseChildren(
        `<proj><ng-content select="h1" /><ng-content ngProjectAs="[card-header]" foo /></proj>`,
      );
      expect(getContentAttributesInProjectionSlots(children, ['[card-header]'])).toBeNull();
    });

    it('should identify attributes and classes that match a parent projection slot', () => {
      const children = parseChildren(
        `<proj><ng-content card-header title="unused" /><ng-content class="card-body" /></proj>`,
      );
      const result = getContentAttributesInProjectionSlots(children, [
        '[card-header]',
        '.card-body',
        '*',
      ])!;
      const [first, second] = children as [Content, Content];

      expect([...result.get(first)!].map((a) => a.name)).toEqual(['card-header']);
      expect([...result.get(second)!].map((a) => a.name)).toEqual(['class']);
    });

    it('should support pure :not(...) parent projection slots', () => {
      const children = parseChildren(`<proj><ng-content exclude unused /></proj>`);
      const result = getContentAttributesInProjectionSlots(children, [':not([exclude])'])!;
      const [content] = children as [Content];

      expect([...result.get(content)!].map((a) => a.name)).toEqual(['exclude']);
    });

    it('should support comma-separated parent projection selectors', () => {
      const children = parseChildren(`<proj><ng-content a b unused /></proj>`);
      const result = getContentAttributesInProjectionSlots(children, ['[a], [b]'])!;
      const [content] = children as [Content];

      expect([...result.get(content)!].map((a) => a.name)).toEqual(['a', 'b']);
    });

    it('should allow attributes matching any parent projection slot regardless of order', () => {
      const children = parseChildren(`<proj><ng-content a b unused /></proj>`);
      const result = getContentAttributesInProjectionSlots(children, ['[a]', '[b]'])!;
      const [content] = children as [Content];

      expect([...result.get(content)!].map((a) => a.name)).toEqual(['a', 'b']);
    });
  });
});
