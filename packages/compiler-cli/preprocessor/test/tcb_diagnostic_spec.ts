/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {translateCustomElementTcbDiagnostic} from '../api.js';

describe('translateCustomElementTcbDiagnostic', () => {
  it('translates TS2345 on ɵassertCustomElement to NG8001 with exact span', () => {
    const tcb = [
      'function _tcb1(this: i0.App) {',
      '  i1.ɵassertCustomElement("a-b", true) /*10,15*/;',
      '  i1.ɵassertCustomElement("very-long-unknown-element-name", false) /*20,52*/;',
      '}',
    ].join('\n');

    const offset = tcb.indexOf('"very-long-unknown-element-name"');
    const result = translateCustomElementTcbDiagnostic(tcb, {code: 2345, offset});

    expect(result).toEqual({
      kind: 'unknown-element',
      code: 8001,
      tagName: 'very-long-unknown-element-name',
      isStandalone: false,
      message:
        "'very-long-unknown-element-name' is not a known element:\n" +
        "1. If 'very-long-unknown-element-name' is an Angular component, then verify that it is part of this module.\n" +
        "2. If 'very-long-unknown-element-name' is a Web Component then add 'CUSTOM_ELEMENTS_SCHEMA' to the '@NgModule.schemas' of this component to suppress this message.",
      span: {start: 20, end: 52},
    });
  });

  it('supports single-quoted tag names and standalone components', () => {
    const tcb = `i1.ɵassertCustomElement('my-missing', true) /*4,16*/;`;
    const offset = tcb.indexOf(`'my-missing'`);
    const result = translateCustomElementTcbDiagnostic(tcb, {code: '2345', offset});

    expect(result).not.toBeNull();
    expect(result?.kind).toBe('unknown-element');
    if (result?.kind === 'unknown-element') {
      expect(result.isStandalone).toBe(true);
      expect(result.message).toContain("'@Component.imports'");
      expect(result.message).toContain("'@Component.schemas'");
      expect(result.span).toEqual({start: 4, end: 16});
    }
  });

  it('returns a remap hint for TS2339/TS2551 on remapped DOM properties', () => {
    const tcb = `_t2.readOnly /*D:remap:readonly:readOnly*/ /*10,18*/ = true;`;
    const offset = tcb.indexOf('readOnly');

    for (const code of [2339, '2339', 2551, '2551']) {
      const result = translateCustomElementTcbDiagnostic(tcb, {code, offset});
      expect(result).toEqual({
        kind: 'remap-hint',
        original: 'readonly',
        mapped: 'readOnly',
        hint: "Angular remaps '[readonly]' to 'readOnly' at runtime. If this custom element expects an attribute or a lowercase property, use '[attr.readonly]' instead.",
      });
    }
  });

  it('returns null for unrelated diagnostics or non-remapped properties', () => {
    const tcb = `_t2.label /*10,15*/ = 123;`;
    expect(
      translateCustomElementTcbDiagnostic(tcb, {code: 2339, offset: tcb.indexOf('label')}),
    ).toBeNull();
    expect(
      translateCustomElementTcbDiagnostic(tcb, {code: 2322, offset: tcb.indexOf('123')}),
    ).toBeNull();
  });
});
