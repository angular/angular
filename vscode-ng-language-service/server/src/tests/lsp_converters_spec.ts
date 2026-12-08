/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as ts from 'typescript';
import * as lsp from 'vscode-languageserver';
import {TextDocument} from 'vscode-languageserver-textdocument';

import {getInlineEmbeddedFoldingRanges} from '../shared/embedded_folding';
import {
  convertTemplateSymbols,
  createTemplateContainerSymbol,
  getDocumentSymbolsConfig,
  linkedEditingRangeToLsp,
  outliningSpansToFoldingRanges,
  scriptElementKindToSymbolKind,
  selectionRangeToLsp,
  SpanToRange,
} from '../shared/lsp_converters';

function makeSpanToRange(text: string): SpanToRange {
  const doc = TextDocument.create('file:///test.html', 'html', 0, text);
  return (span) => ({
    start: doc.positionAt(span.start),
    end: doc.positionAt(span.start + span.length),
  });
}

describe('shared LSP converters', () => {
  describe('outliningSpansToFoldingRanges', () => {
    it('keeps the closing line visible and skips negative-length spans', () => {
      const text = ['line 0', 'line 1', 'line 2', 'line 3'].join('\n');
      const spanToRange = makeSpanToRange(text);
      const startLine0 = 0;
      const endLine3 = text.indexOf('line 3');
      const startLine1 = text.indexOf('line 1');

      const ranges = outliningSpansToFoldingRanges(
        [
          // Multiline span from line 0 to line 3 -> folds lines 0..2
          {textSpan: {start: startLine0, length: endLine3 - startLine0}},
          // Single-line span on line 1 -> clamps endLine to line 1
          {textSpan: {start: startLine1, length: 4}},
          // Malformed negative-length span -> ignored
          {textSpan: {start: startLine1, length: -1}},
        ],
        spanToRange,
      );

      expect(ranges).toEqual([
        {startLine: 0, endLine: 2},
        {startLine: 1, endLine: 1},
      ]);
    });
  });

  describe('linkedEditingRangeToLsp', () => {
    it('returns null for missing or empty linked ranges', () => {
      const spanToRange = makeSpanToRange('<div></div>');
      expect(linkedEditingRangeToLsp(null, spanToRange)).toBeNull();
      expect(linkedEditingRangeToLsp(undefined, spanToRange)).toBeNull();
      expect(linkedEditingRangeToLsp({ranges: []}, spanToRange)).toBeNull();
    });

    it('converts linked tag spans and preserves wordPattern', () => {
      const text = '<div></div>';
      const result = linkedEditingRangeToLsp(
        {
          ranges: [
            {start: 1, length: 3},
            {start: 7, length: 3},
          ],
          wordPattern: '[-\\w]+',
        },
        makeSpanToRange(text),
      );

      expect(result).toEqual({
        ranges: [
          {start: {line: 0, character: 1}, end: {line: 0, character: 4}},
          {start: {line: 0, character: 7}, end: {line: 0, character: 10}},
        ],
        wordPattern: '[-\\w]+',
      });
    });
  });

  describe('selectionRangeToLsp', () => {
    it('recursively converts nested selection range chains', () => {
      const text = '<div>{{ name }}</div>';
      const nameStart = text.indexOf('name');
      const interpStart = text.indexOf('{{');
      const result = selectionRangeToLsp(
        {
          textSpan: {start: nameStart, length: 4},
          parent: {
            textSpan: {start: interpStart, length: '{{ name }}'.length},
            parent: {
              textSpan: {start: 0, length: text.length},
            },
          },
        },
        makeSpanToRange(text),
      );

      expect(result).toEqual({
        range: {start: {line: 0, character: 8}, end: {line: 0, character: 12}},
        parent: {
          range: {start: {line: 0, character: 5}, end: {line: 0, character: 15}},
          parent: {
            range: {start: {line: 0, character: 0}, end: {line: 0, character: 21}},
            parent: undefined,
          },
        },
      });
    });
  });

  describe('template document symbols', () => {
    it('converts nested symbols, honors lspKind overrides, and drops symbols without spans', () => {
      const text = '@if (ok) {\n  @let x = 1;\n}';
      const spanToRange = makeSpanToRange(text);
      const letStart = text.indexOf('@let');
      const xStart = text.indexOf('x');

      const symbols = convertTemplateSymbols(
        [
          {
            text: '@if (ok)',
            kind: 'function',
            lspKind: lsp.SymbolKind.Struct,
            spans: [{start: 0, length: text.length}],
            nameSpan: {start: 0, length: 8},
            childItems: [
              {
                text: '@let x',
                kind: 'let',
                spans: [{start: letStart, length: '@let x = 1;'.length}],
                nameSpan: {start: xStart, length: 1},
              },
              {
                text: 'skipped',
                kind: 'local var',
                spans: [],
              },
            ],
          },
        ],
        spanToRange,
      );

      expect(symbols).toEqual([
        {
          name: '@if (ok)',
          kind: lsp.SymbolKind.Struct,
          range: {start: {line: 0, character: 0}, end: {line: 2, character: 1}},
          selectionRange: {start: {line: 0, character: 0}, end: {line: 0, character: 8}},
          children: [
            {
              name: '@let x',
              kind: lsp.SymbolKind.Variable,
              range: {start: {line: 1, character: 2}, end: {line: 1, character: 13}},
              selectionRange: {start: {line: 1, character: 7}, end: {line: 1, character: 8}},
              children: undefined,
            },
          ],
        },
      ]);
    });

    it('maps ScriptElementKind strings to LSP SymbolKind', () => {
      expect(scriptElementKindToSymbolKind('class')).toBe(lsp.SymbolKind.Class);
      expect(scriptElementKindToSymbolKind('property')).toBe(lsp.SymbolKind.Field);
      expect(scriptElementKindToSymbolKind('getter')).toBe(lsp.SymbolKind.Property);
      expect(scriptElementKindToSymbolKind('const')).toBe(lsp.SymbolKind.Constant);
      expect(scriptElementKindToSymbolKind('unknown-kind')).toBe(lsp.SymbolKind.Variable);
    });

    it('creates a (template) container spanning from the first symbol start to the last symbol end', () => {
      const first: lsp.DocumentSymbol = {
        name: '<header>',
        kind: lsp.SymbolKind.Object,
        range: {start: {line: 2, character: 4}, end: {line: 2, character: 21}},
        selectionRange: {start: {line: 2, character: 4}, end: {line: 2, character: 12}},
      };
      const last: lsp.DocumentSymbol = {
        name: '<footer>',
        kind: lsp.SymbolKind.Object,
        range: {start: {line: 4, character: 4}, end: {line: 6, character: 13}},
        selectionRange: {start: {line: 4, character: 4}, end: {line: 4, character: 12}},
      };

      const container = createTemplateContainerSymbol([first, last]);
      expect(container).toEqual({
        name: '(template)',
        kind: lsp.SymbolKind.Namespace,
        range: {start: {line: 2, character: 4}, end: {line: 6, character: 13}},
        selectionRange: {start: {line: 2, character: 4}, end: {line: 2, character: 12}},
        children: [first, last],
      });
    });
  });

  describe('getDocumentSymbolsConfig', () => {
    it('returns defaults when workspace configuration is empty or unsupported', async () => {
      const emptyConn = {
        workspace: {getConfiguration: async () => [{}]},
      } as unknown as lsp.Connection;
      expect(await getDocumentSymbolsConfig(emptyConn, 'file:///app.ts')).toEqual({
        enabled: true,
        showImplicitForVariables: false,
      });

      const failingConn = {
        workspace: {
          getConfiguration: async () => {
            throw new Error('unsupported');
          },
        },
      } as unknown as lsp.Connection;
      expect(await getDocumentSymbolsConfig(failingConn, 'file:///app.ts')).toEqual({
        enabled: true,
        showImplicitForVariables: false,
      });
    });

    it('applies workspace configuration overrides', async () => {
      const conn = {
        workspace: {
          getConfiguration: async () => [{enabled: false, showImplicitForVariables: true}],
        },
      } as unknown as lsp.Connection;
      expect(await getDocumentSymbolsConfig(conn, 'file:///app.ts')).toEqual({
        enabled: false,
        showImplicitForVariables: true,
      });
    });
  });

  describe('getInlineEmbeddedFoldingRanges', () => {
    it('returns folding ranges for inline HTML templates and inline SCSS styles', () => {
      const source = [
        `import {Component} from '@angular/core';`,
        `@Component({`,
        `  template: \``,
        `    <section>`,
        `      <p>hello</p>`,
        `    </section>`,
        `  \`,`,
        `  styles: [\``,
        `    .card {`,
        `      color: red;`,
        `    }`,
        `  \`],`,
        `})`,
        `export class AppCmp {}`,
      ].join('\n');
      const sf = ts.createSourceFile('app.ts', source, ts.ScriptTarget.Latest, true);

      const ranges = getInlineEmbeddedFoldingRanges('file:///app.ts', sf);
      expect(ranges).toContain(jasmine.objectContaining({startLine: 3, endLine: 4}));
      expect(ranges).toContain(jasmine.objectContaining({startLine: 8, endLine: 9}));
    });
  });
});
