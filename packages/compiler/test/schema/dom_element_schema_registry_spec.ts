/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {CUSTOM_ELEMENTS_SCHEMA, NO_ERRORS_SCHEMA, SecurityContext} from '../../src/core';
import {
  _ATTR_TO_PROP,
  DomElementSchemaRegistry,
  SCHEMA,
} from '../../src/schema/dom_element_schema_registry';
import {checkSecurityContext} from '../../src/schema/dom_security_schema';

import {Element} from '../../src/ml_parser/ast';
import {HtmlParser} from '../../src/ml_parser/html_parser';
import {calcPossibleSecurityContexts} from '../../src/template_parser/binding_parser';

describe('DOMElementSchema', () => {
  let registry: DomElementSchemaRegistry;
  beforeEach(() => {
    registry = new DomElementSchemaRegistry();
  });

  it('should detect elements', () => {
    expect(registry.hasElement('div', [])).toBeTruthy();
    expect(registry.hasElement('b', [])).toBeTruthy();
    expect(registry.hasElement('ng-container', [])).toBeTruthy();
    expect(registry.hasElement('ng-content', [])).toBeTruthy();
    expect(registry.hasElement('ng-template', [])).toBeTruthy();

    expect(registry.hasElement('my-cmp', [])).toBeFalsy();
    expect(registry.hasElement('abc', [])).toBeFalsy();
  });

  // https://github.com/angular/angular/issues/11219
  it('should detect elements missing from chrome', () => {
    expect(registry.hasElement('data', [])).toBeTruthy();
    expect(registry.hasElement('menuitem', [])).toBeTruthy();
    expect(registry.hasElement('summary', [])).toBeTruthy();
    expect(registry.hasElement('time', [])).toBeTruthy();
  });

  it('should detect properties on regular elements', () => {
    expect(registry.hasProperty('div', 'id', [])).toBeTruthy();
    expect(registry.hasProperty('div', 'title', [])).toBeTruthy();
    expect(registry.hasProperty('div', 'inert', [])).toBeTruthy();
    expect(registry.hasProperty('div', 'popover', [])).toBeTruthy();
    expect(registry.hasProperty('button', 'popoverTargetAction', [])).toBeTruthy();
    expect(registry.hasProperty('button', 'popoverTargetElement', [])).toBeTruthy();
    expect(registry.hasProperty('input', 'popoverTargetAction', [])).toBeTruthy();
    expect(registry.hasProperty('input', 'popoverTargetElement', [])).toBeTruthy();
    expect(registry.hasProperty('h1', 'align', [])).toBeTruthy();
    expect(registry.hasProperty('h2', 'align', [])).toBeTruthy();
    expect(registry.hasProperty('h3', 'align', [])).toBeTruthy();
    expect(registry.hasProperty('h4', 'align', [])).toBeTruthy();
    expect(registry.hasProperty('h5', 'align', [])).toBeTruthy();
    expect(registry.hasProperty('h6', 'align', [])).toBeTruthy();
    expect(registry.hasProperty('h7', 'align', [])).toBeFalsy();
    expect(registry.hasProperty('textarea', 'disabled', [])).toBeTruthy();
    expect(registry.hasProperty('input', 'disabled', [])).toBeTruthy();
    expect(registry.hasProperty('div', 'unknown', [])).toBeFalsy();
  });

  // https://github.com/angular/angular/issues/11219
  it('should detect properties on elements missing from Chrome', () => {
    expect(registry.hasProperty('data', 'value', [])).toBeTruthy();

    expect(registry.hasProperty('menuitem', 'type', [])).toBeTruthy();
    expect(registry.hasProperty('menuitem', 'default', [])).toBeTruthy();

    expect(registry.hasProperty('time', 'dateTime', [])).toBeTruthy();
  });

  it('should detect different kinds of types', () => {
    // inheritance: video => media => [HTMLElement] => [Element]
    expect(registry.hasProperty('video', 'className', [])).toBeTruthy(); // from [Element]
    expect(registry.hasProperty('video', 'id', [])).toBeTruthy(); // string
    expect(registry.hasProperty('video', 'scrollLeft', [])).toBeTruthy(); // number
    expect(registry.hasProperty('video', 'height', [])).toBeTruthy(); // number
    expect(registry.hasProperty('video', 'autoplay', [])).toBeTruthy(); // boolean
    expect(registry.hasProperty('video', 'classList', [])).toBeTruthy(); // object
    // from *; but events are not properties
    expect(registry.hasProperty('video', 'click', [])).toBeFalsy();
  });

  it('should treat custom elements as an unknown element by default', () => {
    expect(registry.hasProperty('custom-like', 'unknown', [])).toBe(false);
    expect(registry.hasProperty('custom-like', 'className', [])).toBeTruthy();
    expect(registry.hasProperty('custom-like', 'style', [])).toBeTruthy();
    expect(registry.hasProperty('custom-like', 'id', [])).toBeTruthy();
  });

  it('should return true for custom-like elements if the CUSTOM_ELEMENTS_SCHEMA was used', () => {
    expect(registry.hasProperty('custom-like', 'unknown', [CUSTOM_ELEMENTS_SCHEMA])).toBeTruthy();

    expect(registry.hasElement('custom-like', [CUSTOM_ELEMENTS_SCHEMA])).toBeTruthy();
  });

  it('should return true for all elements if the NO_ERRORS_SCHEMA was used', () => {
    expect(registry.hasProperty('custom-like', 'unknown', [NO_ERRORS_SCHEMA])).toBeTruthy();
    expect(registry.hasProperty('a', 'unknown', [NO_ERRORS_SCHEMA])).toBeTruthy();

    expect(registry.hasElement('custom-like', [NO_ERRORS_SCHEMA])).toBeTruthy();
    expect(registry.hasElement('unknown', [NO_ERRORS_SCHEMA])).toBeTruthy();
  });

  it('should re-map property names that are specified in DOM facade', () => {
    expect(registry.getMappedPropName('readonly')).toEqual('readOnly');
  });

  it('should not re-map property names that are not specified in DOM facade', () => {
    expect(registry.getMappedPropName('title')).toEqual('title');
    expect(registry.getMappedPropName('exotic-unknown')).toEqual('exotic-unknown');
  });

  it('should return an error message when asserting event properties', () => {
    let report = registry.validateProperty('onClick');
    expect(report.error).toBeTruthy();
    expect(report.msg).toEqual(
      `Binding to event property 'onClick' is disallowed for security reasons, please use (Click)=...
If 'onClick' is a directive input, make sure the directive is imported by the current module.`,
    );

    report = registry.validateProperty('onAnything');
    expect(report.error).toBeTruthy();
    expect(report.msg).toEqual(
      `Binding to event property 'onAnything' is disallowed for security reasons, please use (Anything)=...
If 'onAnything' is a directive input, make sure the directive is imported by the current module.`,
    );

    report = registry.validateProperty(':onClick');
    expect(report.error).toBeTruthy();
    expect(report.msg).toEqual(
      `Invalid property name ':onClick'. Property names cannot start with a colon.`,
    );

    report = registry.validateProperty('svg:onclick');
    expect(report.error).toBeTruthy();
    expect(report.msg).toEqual(
      `Binding to event property 'svg:onclick' is disallowed for security reasons, please use (click)=...
If 'svg:onclick' is a directive input, make sure the directive is imported by the current module.`,
    );
  });

  it('should return an error message when asserting event attributes', () => {
    let report = registry.validateAttribute('onClick');
    expect(report.error).toBeTruthy();
    expect(report.msg).toEqual(
      `Binding to event attribute 'onClick' is disallowed for security reasons, please use (Click)=...`,
    );

    report = registry.validateAttribute('onAnything');
    expect(report.error).toBeTruthy();
    expect(report.msg).toEqual(
      `Binding to event attribute 'onAnything' is disallowed for security reasons, please use (Anything)=...`,
    );

    report = registry.validateAttribute(':onclick');
    expect(report.error).toBeTruthy();
    expect(report.msg).toEqual(
      `Invalid attribute name ':onclick'. Attribute names cannot start with a colon.`,
    );

    report = registry.validateAttribute(':onClick');
    expect(report.error).toBeTruthy();
    expect(report.msg).toEqual(
      `Invalid attribute name ':onClick'. Attribute names cannot start with a colon.`,
    );

    report = registry.validateAttribute('svg:onclick');
    expect(report.error).toBeTruthy();
    expect(report.msg).toEqual(
      `Binding to event attribute 'svg:onclick' is disallowed for security reasons, please use (click)=...`,
    );

    report = registry.validateAttribute(':svg:onclick');
    expect(report.error).toBeTruthy();
    expect(report.msg).toEqual(
      `Invalid attribute name ':svg:onclick'. Attribute names cannot start with a colon.`,
    );
  });

  it('should return an error message when property or attribute names start with a colon', () => {
    let report = registry.validateProperty(':title');
    expect(report.error).toBeTruthy();
    expect(report.msg).toEqual(
      `Invalid property name ':title'. Property names cannot start with a colon.`,
    );

    report = registry.validateAttribute(':title');
    expect(report.error).toBeTruthy();
    expect(report.msg).toEqual(
      `Invalid attribute name ':title'. Attribute names cannot start with a colon.`,
    );
  });

  it('should not return an error message when asserting non-event properties or attributes', () => {
    let report = registry.validateProperty('title');
    expect(report.error).toBeFalsy();
    expect(report.msg).not.toBeDefined();

    report = registry.validateProperty('exotic-unknown');
    expect(report.error).toBeFalsy();
    expect(report.msg).not.toBeDefined();
  });

  it('should return security contexts for elements', () => {
    expect(registry.securityContext('iframe', 'srcdoc', false)).toBe(SecurityContext.HTML);
    expect(registry.securityContext('p', 'innerHTML', false)).toBe(SecurityContext.HTML);
    expect(registry.securityContext('a', 'href', false)).toBe(SecurityContext.URL);
    expect(registry.securityContext('a', 'style', false)).toBe(SecurityContext.STYLE);
    expect(registry.securityContext('base', 'href', false)).toBe(SecurityContext.RESOURCE_URL);
    expect(registry.securityContext('iframe', 'credentialless', false)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );

    // SVG animate and set attributes
    expect(registry.securityContext(':svg:animate', 'to', false)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext(':svg:animate', 'from', false)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext(':svg:animate', 'values', false)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext(':svg:set', 'to', false)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );

    // SVG animation elements are sensitive when their namespace is omitted at compile time.
    expect(registry.securityContext('set', 'to', true)).toBe(SecurityContext.ATTRIBUTE_NO_BINDING);
    expect(registry.securityContext('set', 'attributeName', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext('animate', 'to', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext('animate', 'from', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext('animate', 'values', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext('animate', 'attributeName', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext('animateMotion', 'attributeName', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext('animateTransform', 'attributeName', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );

    // SVG animation tags remain sensitive even under MathML because HTML SSR serialization strips
    // XML namespaces; safe bindings without `attributeName="href"` are still allowed at runtime.
    expect(registry.securityContext(':math:set', 'to', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext(':math:animate', 'values', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );

    // SVG link attributes
    expect(registry.securityContext(':svg:a', 'href', false)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':svg:a', 'xlink:href', false)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':svg:a', 'href', true)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':svg:a', 'xlink:href', true)).toBe(SecurityContext.URL);

    // MathML link attributes
    expect(registry.securityContext(':math:math', 'href', false)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':math:math', 'xlink:href', false)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':math:math', 'href', true)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':math:math', 'xlink:href', true)).toBe(SecurityContext.URL);
    // Making sure we're have a wild card match for MathML elements with the correct security context
    expect(registry.securityContext(':math:foobar', 'href', true)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':math:foobar', 'xlink:href', true)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':math:foobar', 'href', false)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':math:foobar', 'xlink:href', false)).toBe(SecurityContext.URL);
    // Ensure MathML wildcard does not downgrade exact-tag RESOURCE_URL sinks.
    expect(registry.securityContext(':math:base', 'href', true)).toBe(SecurityContext.RESOURCE_URL);
    expect(registry.securityContext(':math:base', 'href', false)).toBe(
      SecurityContext.RESOURCE_URL,
    );
    expect(registry.securityContext(':math:link', 'href', true)).toBe(SecurityContext.RESOURCE_URL);
    expect(registry.securityContext(':math:link', 'href', false)).toBe(
      SecurityContext.RESOURCE_URL,
    );
    // Ensure MathML wildcard does not apply outside of the MathML namespace.
    expect(registry.securityContext(':svg:foobar', 'href', false)).toBe(SecurityContext.NONE);
    expect(registry.securityContext(':svg:foobar', 'xlink:href', false)).toBe(SecurityContext.NONE);

    expect(registry.securityContext('p', 'href', false)).toBe(SecurityContext.NONE);
  });

  it('should detect properties on namespaced elements', () => {
    const htmlAst = new HtmlParser().parse('<svg:style>', 'TestComp');
    const nodeName = (<Element>htmlAst.rootNodes[0]).name;
    expect(registry.hasProperty(nodeName, 'type', [])).toBeTruthy();
  });

  it('should check security contexts case insensitive', () => {
    expect(registry.securityContext('p', 'iNnErHtMl', false)).toBe(SecurityContext.HTML);
    expect(registry.securityContext('p', 'formaction', false)).toBe(SecurityContext.URL);
    expect(registry.securityContext('p', 'formAction', false)).toBe(SecurityContext.URL);

    // Uppercase SVG namespace prefixes on SVG animation elements
    expect(registry.securityContext(':SVG:animate', 'to', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext(':SVG:animate', 'from', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext(':SVG:animate', 'values', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext(':SVG:animate', 'attributeName', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext(':SVG:set', 'to', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext(':SVG:set', 'attributeName', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext(':SVG:animateMotion', 'attributeName', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext(':SVG:animateTransform', 'attributeName', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );

    // Uppercase SVG links and non-links
    expect(registry.securityContext(':SVG:a', 'href', false)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':SVG:a', 'xlink:href', false)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':SVG:a', 'href', true)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':SVG:a', 'xlink:href', true)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':SVG:foobar', 'href', false)).toBe(SecurityContext.NONE);
    expect(registry.securityContext(':SVG:foobar', 'xlink:href', false)).toBe(SecurityContext.NONE);

    // Uppercase MathML namespace
    expect(registry.securityContext(':MATH:set', 'to', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext(':MATH:set', 'attributeName', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext(':MATH:animate', 'values', true)).toBe(
      SecurityContext.ATTRIBUTE_NO_BINDING,
    );
    expect(registry.securityContext(':MATH:base', 'href', true)).toBe(SecurityContext.RESOURCE_URL);
    expect(registry.securityContext(':MATH:link', 'href', true)).toBe(SecurityContext.RESOURCE_URL);
    expect(registry.securityContext(':MATH:foobar', 'href', false)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':MATH:foobar', 'xlink:href', false)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':MATH:foobar', 'href', true)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':MATH:foobar', 'xlink:href', true)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':MATH:mi', 'href', false)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':MATH:mi', 'xlink:href', false)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':MATH:mi', 'href', true)).toBe(SecurityContext.URL);
    expect(registry.securityContext(':MATH:mi', 'xlink:href', true)).toBe(SecurityContext.URL);

    // Non-sensitive properties on namespaced elements and malformed colon tag names
    expect(registry.securityContext(':svg:animate', 'id', true)).toBe(SecurityContext.NONE);
    expect(registry.securityContext(':a', 'href', true)).toBe(SecurityContext.NONE);
    expect(registry.securityContext('::a', 'href', true)).toBe(SecurityContext.NONE);
    expect(registry.securityContext(':svg:', 'href', true)).toBe(SecurityContext.NONE);
    expect(registry.securityContext(':svg:a:b', 'href', true)).toBe(SecurityContext.NONE);

    // Uppercase namespaced element detection
    expect(registry.hasElement(':SVG:animate', [])).toBeTrue();
    expect(registry.hasElement(':MATH:mi', [])).toBeTrue();
  });

  it('should check security contexts for attributes', () => {
    expect(registry.securityContext('p', 'innerHtml', true)).toBe(SecurityContext.HTML);
    expect(registry.securityContext('p', 'formaction', true)).toBe(SecurityContext.URL);
    expect(registry.securityContext('a', ':href', true)).toBe(SecurityContext.URL);
    expect(registry.securityContext('a', '::href', true)).toBe(SecurityContext.URL);
    expect(registry.securityContext('a', ':::href', true)).toBe(SecurityContext.URL);
    expect(registry.securityContext('a', ':::href', false)).toBe(SecurityContext.URL);
    expect(registry.securityContext('a', ':', true)).toBe(SecurityContext.NONE);
    expect(registry.securityContext('a', '', true)).toBe(SecurityContext.NONE);
    expect(registry.securityContext('a', ':', false)).toBe(SecurityContext.NONE);
    expect(registry.securityContext('a', '', false)).toBe(SecurityContext.NONE);
    expect(registry.securityContext('iframe', '::srcdoc', true)).toBe(SecurityContext.HTML);
    expect(registry.securityContext(':svg:a', ':xlink:href', true)).toBe(SecurityContext.URL);
  });

  describe('Angular custom elements', () => {
    it('should support <ng-container>', () => {
      expect(registry.hasProperty('ng-container', 'id', [])).toBeFalsy();
    });

    it('should support <ng-content>', () => {
      expect(registry.hasProperty('ng-content', 'id', [])).toBeFalsy();
      expect(registry.hasProperty('ng-content', 'select', [])).toBeFalsy();
    });

    it('should support <ng-template>', () => {
      expect(registry.hasProperty('ng-template', 'id', [])).toBeFalsy();
      expect(registry.hasProperty('ng-template', 'id', [CUSTOM_ELEMENTS_SCHEMA])).toBeFalsy();
      expect(registry.hasProperty(':svg:ng-template', 'id', [])).toBeFalsy();
      expect(registry.hasProperty(':svg:ng-template', 'id', [CUSTOM_ELEMENTS_SCHEMA])).toBeFalsy();
    });
  });

  describe('Custom XML / XHTML namespaces', () => {
    it('should support elements with custom namespaces', () => {
      expect(registry.hasElement(':xhtml:a', [])).toBeTruthy();
      expect(registry.hasElement(':foo:div', [])).toBeTruthy();
    });

    it('should support properties on custom namespaced elements', () => {
      expect(registry.hasProperty(':xhtml:a', 'href', [])).toBeTruthy();
      expect(registry.hasProperty(':foo:div', 'id', [])).toBeTruthy();
    });

    it('should return correct security contexts for custom namespaced elements', () => {
      expect(registry.securityContext(':xhtml:a', 'href', false)).toBe(SecurityContext.URL);
      expect(registry.securityContext(':foo:div', 'innerHTML', false)).toBe(SecurityContext.HTML);

      // Custom/XHTML namespaces strip prefixes during compilation and SSR HTML serialization,
      // so elements inside `<math>` can become MathML elements where `href`/`xlink:href` are URL
      // sinks, while exact-tag RESOURCE_URL sinks must not be downgraded.
      for (const ns of ['foo', 'xhtml']) {
        for (const tag of ['mi', 'set', 'text', 'foobar']) {
          expect(registry.securityContext(`:${ns}:${tag}`, 'href', true)).toBe(SecurityContext.URL);
          expect(registry.securityContext(`:${ns}:${tag}`, 'xlink:href', true)).toBe(
            SecurityContext.URL,
          );
          expect(registry.securityContext(`:${ns}:${tag}`, 'id', true)).toBe(SecurityContext.NONE);
        }
        expect(registry.securityContext(`:${ns}:base`, 'href', true)).toBe(
          SecurityContext.RESOURCE_URL,
        );
        expect(registry.securityContext(`:${ns}:link`, 'href', true)).toBe(
          SecurityContext.RESOURCE_URL,
        );
      }

      // Custom/XHTML namespaces compile to HTML elements and must still validate SVG animation
      // elements in case they are projected into an `<svg>` subtree.
      for (const ns of ['foo', 'xhtml', 'math']) {
        expect(registry.securityContext(`:${ns}:animate`, 'values', true)).toBe(
          SecurityContext.ATTRIBUTE_NO_BINDING,
        );
        expect(registry.securityContext(`:${ns}:animate`, 'to', true)).toBe(
          SecurityContext.ATTRIBUTE_NO_BINDING,
        );
        expect(registry.securityContext(`:${ns}:animate`, 'from', true)).toBe(
          SecurityContext.ATTRIBUTE_NO_BINDING,
        );
        expect(registry.securityContext(`:${ns}:animate`, 'attributeName', true)).toBe(
          SecurityContext.ATTRIBUTE_NO_BINDING,
        );
        expect(registry.securityContext(`:${ns}:set`, 'to', true)).toBe(
          SecurityContext.ATTRIBUTE_NO_BINDING,
        );
        expect(registry.securityContext(`:${ns}:set`, 'attributeName', true)).toBe(
          SecurityContext.ATTRIBUTE_NO_BINDING,
        );
        expect(registry.securityContext(`:${ns}:animateMotion`, 'attributeName', true)).toBe(
          SecurityContext.ATTRIBUTE_NO_BINDING,
        );
        expect(registry.securityContext(`:${ns}:animateTransform`, 'attributeName', true)).toBe(
          SecurityContext.ATTRIBUTE_NO_BINDING,
        );
      }
    });
  });

  describe('calcPossibleSecurityContexts', () => {
    it('should preserve MathML namespace for overlapping SVG tag names', () => {
      expect(calcPossibleSecurityContexts(registry, ':math:set', 'href', true)).toEqual([
        SecurityContext.URL,
      ]);
      expect(calcPossibleSecurityContexts(registry, ':math:text', 'href', true)).toEqual([
        SecurityContext.URL,
      ]);
      expect(calcPossibleSecurityContexts(registry, ':MATH:set', 'href', true)).toEqual([
        SecurityContext.URL,
      ]);
    });

    it('should preserve URL sanitization for custom-namespaced elements including SVG-overlapping and unknown tags', () => {
      for (const ns of ['foo', 'xhtml']) {
        for (const tag of ['mi', 'set', 'text', 'foobar']) {
          expect(calcPossibleSecurityContexts(registry, `:${ns}:${tag}`, 'href', true)).toEqual([
            SecurityContext.URL,
          ]);
          expect(
            calcPossibleSecurityContexts(registry, `:${ns}:${tag}`, 'xlink:href', true),
          ).toEqual([SecurityContext.URL]);
        }
        expect(calcPossibleSecurityContexts(registry, `:${ns}:base`, 'href', true)).toEqual([
          SecurityContext.RESOURCE_URL,
        ]);
        expect(calcPossibleSecurityContexts(registry, `:${ns}:link`, 'href', true)).toEqual([
          SecurityContext.RESOURCE_URL,
        ]);
        expect(calcPossibleSecurityContexts(registry, `:${ns}:set`, 'to', true)).toEqual([
          SecurityContext.ATTRIBUTE_NO_BINDING,
        ]);
      }
      expect(calcPossibleSecurityContexts(registry, ':svg:set', 'href', true)).toEqual([
        SecurityContext.NONE,
      ]);
      expect(calcPossibleSecurityContexts(registry, ':svg:text', 'href', true)).toEqual([
        SecurityContext.NONE,
      ]);
    });

    it('should handle universal selectors', () => {
      for (const selector of ['*', '*[dir]']) {
        const hrefContexts = calcPossibleSecurityContexts(registry, selector, 'href', true);
        expect(hrefContexts).toContain(SecurityContext.NONE);
        expect(hrefContexts).toContain(SecurityContext.URL);
        expect(hrefContexts).toContain(SecurityContext.RESOURCE_URL);

        const toContexts = calcPossibleSecurityContexts(registry, selector, 'to', true);
        expect(toContexts).toContain(SecurityContext.NONE);
        expect(toContexts).toContain(SecurityContext.ATTRIBUTE_NO_BINDING);
      }
    });

    it('should handle uppercase SVG selectors, bare SVG tags, and multi-:not selectors', () => {
      expect(calcPossibleSecurityContexts(registry, ':SVG:a', 'href', true)).toEqual([
        SecurityContext.URL,
      ]);
      expect(calcPossibleSecurityContexts(registry, ':svg:foobar', 'href', true)).toEqual([
        SecurityContext.NONE,
      ]);
      expect(calcPossibleSecurityContexts(registry, 'set', 'to', true)).toEqual([
        SecurityContext.ATTRIBUTE_NO_BINDING,
      ]);
      for (const selector of [':not(div):not(span)', ':not(div):not(span)[dir]']) {
        const multiNotContexts = calcPossibleSecurityContexts(registry, selector, 'href', true);
        expect(multiNotContexts).toContain(SecurityContext.URL);
        expect(multiNotContexts).toContain(SecurityContext.RESOURCE_URL);
      }
    });
  });

  describe('checkSecurityContext', () => {
    it('should extract :ns:tag when namespace is omitted or null', () => {
      expect(checkSecurityContext(':svg:a', 'href', null)).toBe(SecurityContext.URL);
      expect(checkSecurityContext(':SVG:a', 'href', undefined)).toBe(SecurityContext.URL);
      expect(checkSecurityContext(':svg:animate', 'to', null)).toBe(
        SecurityContext.ATTRIBUTE_NO_BINDING,
      );
      expect(checkSecurityContext(':math:foobar', 'href', null)).toBe(SecurityContext.URL);
      expect(checkSecurityContext(':math:base', 'href', null)).toBe(SecurityContext.RESOURCE_URL);
      expect(checkSecurityContext(':foo:set', 'href', null)).toBe(SecurityContext.URL);
      expect(checkSecurityContext(':foo:set', 'to', null)).toBe(
        SecurityContext.ATTRIBUTE_NO_BINDING,
      );
      expect(checkSecurityContext('a', 'href', 'svg')).toBe(SecurityContext.URL);
      expect(checkSecurityContext('foobar', 'href', 'math')).toBe(SecurityContext.URL);
    });
  });

  // Uncomment to see the generated schema which can then be pasted to the DomElementSchemaRegistry
  // if (!isNode) {
  //   it('generate a new schema', () => {
  //     let schema = '\n';
  //     extractSchema()!.forEach((props, name) => {
  //       schema += `'${name}|${props.join(',')}',\n`;
  //     });
  //     console.log(schema);
  //   });
  // }

  describe('normalizeAnimationStyleProperty', () => {
    it('should normalize the given CSS property to camelCase', () => {
      expect(registry.normalizeAnimationStyleProperty('border-radius')).toBe('borderRadius');
      expect(registry.normalizeAnimationStyleProperty('zIndex')).toBe('zIndex');
      expect(registry.normalizeAnimationStyleProperty('-webkit-animation')).toBe('WebkitAnimation');
    });
  });

  describe('normalizeAnimationStyleValue', () => {
    it('should normalize the given dimensional CSS style value to contain a PX value when numeric', () => {
      expect(
        registry.normalizeAnimationStyleValue('borderRadius', 'border-radius', 10)['value'],
      ).toBe('10px');
    });

    it('should not normalize any values that are of zero', () => {
      expect(registry.normalizeAnimationStyleValue('opacity', 'opacity', 0)['value']).toBe('0');
      expect(registry.normalizeAnimationStyleValue('width', 'width', 0)['value']).toBe('0');
    });

    it("should retain the given dimensional CSS style value's unit if it already exists", () => {
      expect(
        registry.normalizeAnimationStyleValue('borderRadius', 'border-radius', '10em')['value'],
      ).toBe('10em');
    });

    it('should trim the provided CSS style value', () => {
      expect(registry.normalizeAnimationStyleValue('color', 'color', '   red ')['value']).toBe(
        'red',
      );
    });

    it('should stringify all non dimensional numeric style values', () => {
      expect(registry.normalizeAnimationStyleValue('zIndex', 'zIndex', 10)['value']).toBe('10');
      expect(registry.normalizeAnimationStyleValue('opacity', 'opacity', 0.5)['value']).toBe('0.5');
    });
  });

  it('should support aria property if attribute is also supported', () => {
    const elementschema = SCHEMA[0];

    [..._ATTR_TO_PROP.values()]
      .filter((prop) => prop.startsWith('aria'))
      .forEach((prop) => {
        expect(elementschema).toContain(prop);
      });
  });
});
