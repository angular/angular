/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  Block,
  HtmlParser,
  LiteralMap,
  PropertyRead,
  TmplAstBoundaryBlock,
  TmplAstDeferredBlock,
  parseBlockParameter,
  parseTemplate,
} from '@angular/compiler';

describe('parseBlockParameter', () => {
  for (const prefix of ['on ', 'prefetch on idle, ', 'hydrate on idle,\r\n\t']) {
    it(`parses viewport options after "${prefix.trim()}"`, () => {
      const options = '{threshold: [0, 0.5], rootMargin: "🙂 20px"}';
      const text = `  ${prefix}viewport ( ${options} ), timer(500ms)  `;
      const result = parseBlockParameter('defer', text)!;

      expect(result.errors).toEqual([]);
      expect(result.expressions.length).toBe(1);
      const [{expression, sourceSpan}] = result.expressions;
      expect(expression instanceof LiteralMap).toBeTrue();
      expect(expression.sourceSpan.start).toBe(text.indexOf(options));
      expect(text.slice(expression.sourceSpan.start, expression.sourceSpan.end)).toBe(options);
      expect(sourceSpan.start.offset).toBe(text.indexOf('viewport'));
      expect(sourceSpan.toString()).toBe(`viewport ( ${options} )`);
    });
  }

  it('keeps the original viewport trigger property in the standalone expression', () => {
    const text = 'on viewport({trigger: chart, threshold: 0.5})';
    const result = parseBlockParameter('defer', text)!;
    const standalone = result.expressions[0].expression as LiteralMap;
    const template = parseTemplate(`@defer (${text}) {} @placeholder {<div #chart></div>}`, '');
    const block = template.nodes[0] as TmplAstDeferredBlock;

    expect(result.errors).toEqual([]);
    expect(standalone instanceof LiteralMap).toBeTrue();
    expect(standalone.keys.map((key) => key.kind === 'property' && key.key)).toEqual([
      'trigger',
      'threshold',
    ]);
    expect(template.errors).toBeNull();
    expect(block.triggers.viewport?.reference).toBe('chart');
    expect(block.triggers.viewport?.options?.keys.length).toBe(1);
  });

  it('preserves offsets when given a parameter from the HTML AST', () => {
    const text = '<p>intro</p>\n@defer (on idle, viewport({threshold: 0.5})) {}';
    const html = new HtmlParser().parse(text, 'test.html', {tokenizeBlocks: true});
    const result = parseBlockParameter('defer', (html.rootNodes[2] as Block).parameters[0])!;
    const [{expression, sourceSpan}] = result.expressions;
    expect(result.errors).toEqual([]);
    expect(sourceSpan.start.file.url).toBe('test.html');
    expect(sourceSpan.start.line).toBe(1);
    expect(sourceSpan.start.offset).toBe(text.indexOf('viewport'));
    expect(expression.sourceSpan.start).toBe(text.indexOf('{threshold'));
  });

  it('parses a defer when binding using the expression parser', () => {
    const result = parseBlockParameter('defer', 'prefetch when ready')!;
    expect(result.errors).toEqual([]);
    expect(result.expressions[0].expression instanceof PropertyRead).toBeTrue();
    expect(result.expressions[0].sourceSpan.toString()).toBe('ready');
  });

  for (const condition of ['when', 'ready\r\n && shouldRetry($error)']) {
    it(`shares the full boundary condition "${condition}" with template parsing`, () => {
      const parameter = `when \t ${condition}`;
      const input = `@boundary {} @error (${parameter}) {}`;
      const parsed = parseBlockParameter('error', parameter)!;
      const template = parseTemplate(input, '');
      const [expression] = parsed.expressions;
      const compiled = (template.nodes[0] as TmplAstBoundaryBlock).errorBlocks[0].expression!;

      expect(parsed.errors).toEqual([]);
      expect(template.errors).toBeNull();
      expect(expression.sourceSpan.toString()).toBe(condition);
      expect(input.slice(compiled.sourceSpan.start, compiled.sourceSpan.end)).toBe(condition);
      expect(compiled.constructor).toBe(expression.expression.constructor);
    });
  }

  it('leaves aliases and reference-only triggers to the enclosing parameter syntax', () => {
    for (const [name, value] of [
      ['error', 'when = $error'],
      ['error', 'let err'],
      ['defer', 'on viewport(chart)'],
      ['defer', 'on viewport'],
    ]) {
      expect(parseBlockParameter(name, value)).toEqual({expressions: [], errors: []});
    }
    expect(parseBlockParameter('for', 'item of items')).toBeNull();
  });

  it('does not expose partial ASTs from invalid parameters', () => {
    for (const [name, value] of [
      ['defer', 'on viewport({threshold: 0.5}), viewport({threshold: 0.7})'],
      ['defer', 'on viewport({threshold: dynamicValue})'],
      ['defer', 'on idle, viewport({threshold:})'],
      ['defer', 'hydrate on viewport({trigger: chart})'],
      ['defer', 'on  '],
      ['defer', 'when  '],
      ['error', 'when ready +'],
    ]) {
      const result = parseBlockParameter(name, value)!;
      expect(result.errors.length).withContext(value).toBeGreaterThan(0);
      expect(result.expressions).withContext(value).toEqual([]);
    }
  });
});
