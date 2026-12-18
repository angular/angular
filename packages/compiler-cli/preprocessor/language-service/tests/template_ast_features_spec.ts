/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as fs from 'node:fs/promises';
import * as path from 'path';
import * as rpc from 'vscode-jsonrpc/node';
import {SymbolKind} from 'vscode-languageserver';
import {TsGoFacade} from '../src/facade';
import {offsetToPosition} from '../src/tcb_ls_util';
import {TestFileManager} from './test_file_manager';
import {TestEnv, getTestWorkspacePath, startTestServer} from './test_helpers';

interface TextSpan {
  start: number;
  length: number;
}

interface SelectionChain {
  textSpan: TextSpan;
  parent?: SelectionChain;
}

function sliceSpan(content: string, span: TextSpan): string {
  return content.slice(span.start, span.start + span.length);
}

function collectSelectionTexts(range: SelectionChain, content: string): string[] {
  const texts: string[] = [];
  let curr: SelectionChain | undefined = range;
  while (curr !== undefined) {
    texts.push(sliceSpan(content, curr.textSpan));
    curr = curr.parent;
  }
  return texts;
}

describe('Pure-AST template features', () => {
  let connection: rpc.MessageConnection;
  let facade: TsGoFacade;
  let serverCleanup: () => Promise<void>;
  let env: TestEnv;

  const testWorkspacePath = getTestWorkspacePath();

  beforeAll(async () => {
    await fs.mkdir(testWorkspacePath, {recursive: true});
    const server = await startTestServer(testWorkspacePath);
    facade = server.facade;
    connection = server.connection;
    serverCleanup = server.cleanup;
  });

  beforeEach(() => {
    const fileManager = new TestFileManager(testWorkspacePath);
    env = new TestEnv(facade, fileManager, connection);
  });

  afterEach(async () => {
    await env.cleanup();
  });

  afterAll(async () => {
    await serverCleanup();
  });

  describe('outlining spans', () => {
    it('returns outlining spans for control-flow @if/@else and @for/@empty blocks', async () => {
      const htmlContent = [
        '@if (show) {',
        '  <div>shown</div>',
        '} @else {',
        '  <div>hidden</div>',
        '}',
        '@for (item of items; track item) {',
        '  <span>{{ item }}</span>',
        '} @empty {',
        '  <span>none</span>',
        '}',
      ].join('\n');

      await env.createFile('folding_ext.html', htmlContent);
      await env.createFile(
        'folding_ext.ts',
        `
          import {Component} from '@angular/core';
          @Component({
            selector: 'app-folding',
            templateUrl: './folding_ext.html',
          })
          export class FoldingCmp {
            show = true;
            items: string[] = [];
          }
        `,
      );

      const ls = await env.getLanguageService();
      const htmlPath = path.join(testWorkspacePath, 'folding_ext.html');
      const spans = await ls.getOutliningSpans(htmlPath);

      expect(
        spans.map((s) => ({
          startLine: offsetToPosition(htmlContent, s.textSpan.start).line,
          endLine: offsetToPosition(htmlContent, s.textSpan.start + s.textSpan.length).line,
        })),
      ).toEqual([
        {startLine: 0, endLine: 2},
        {startLine: 2, endLine: 4},
        {startLine: 5, endLine: 7},
        {startLine: 7, endLine: 9},
      ]);
    });

    it('returns outlining spans for inline templates in TypeScript files', async () => {
      const tsContent = [
        `import {Component} from '@angular/core';`,
        `@Component({`,
        `  selector: 'app-inline-fold',`,
        `  template: \``,
        `    @if (cond) {`,
        `      <p>body</p>`,
        `    }`,
        `  \`,`,
        `})`,
        `export class InlineFoldCmp {`,
        `  cond = true;`,
        `}`,
      ].join('\n');

      await env.run('folding_inline.ts', tsContent, async (ls, filePath) => {
        const spans = await ls.getOutliningSpans(filePath);
        expect(
          spans.map((s) => ({
            startLine: offsetToPosition(tsContent, s.textSpan.start).line,
            endLine: offsetToPosition(tsContent, s.textSpan.start + s.textSpan.length).line,
          })),
        ).toEqual([{startLine: 4, endLine: 6}]);
      });
    });
  });

  describe('linked editing range', () => {
    it('returns opening and closing tag name spans when cursor is on opening or closing tag', async () => {
      const appTs = `
        import {Component} from '@angular/core';
        @Component({
          selector: 'app-linked',
          template: '<sec¦tion><span>ok</span></section>',
        })
        export class LinkedCmp {}
      `;

      await env.run('linked_open.ts', appTs, async (ls, filePath) => {
        const {offset, fileContent} = await env.getCursorContext(filePath);
        const result = await ls.getLinkedEditingRange(filePath, offset);
        expect(result).not.toBeNull();
        expect(result!.ranges.map((span) => sliceSpan(fileContent, span))).toEqual([
          'section',
          'section',
        ]);
        expect(result!.wordPattern).toBeDefined();
      });

      await env.run(
        'linked_close.ts',
        appTs.replace('<sec¦tion><span>ok</span></section>', '<section><span>ok</span></sec¦tion>'),
        async (ls, filePath) => {
          const {offset, fileContent} = await env.getCursorContext(filePath);
          const result = await ls.getLinkedEditingRange(filePath, offset);
          expect(result).not.toBeNull();
          expect(result!.ranges.map((span) => sliceSpan(fileContent, span))).toEqual([
            'section',
            'section',
          ]);
        },
      );
    });

    it('returns null on attributes and outside inline templates', async () => {
      const appTs = `
        import {Component} from '@angular/core';
        @Component({
          selector: 'app-linked-null',
          template: '<div cl¦ass="a"></div>',
        })
        export class LinkedNullCmp {}
      `;

      await env.run('linked_attr.ts', appTs, async (ls, filePath) => {
        const {offset} = await env.getCursorContext(filePath);
        expect(await ls.getLinkedEditingRange(filePath, offset)).toBeNull();
      });

      await env.run(
        'linked_outside.ts',
        appTs.replace('cl¦ass="a"', 'class="a"').replace('LinkedNullCmp', 'Linked¦NullCmp'),
        async (ls, filePath) => {
          const {offset} = await env.getCursorContext(filePath);
          expect(await ls.getLinkedEditingRange(filePath, offset)).toBeNull();
        },
      );
    });
  });

  describe('selection ranges', () => {
    it('expands selection through expression, element, and control-flow AST nodes', async () => {
      const appTs = `
        import {Component} from '@angular/core';
        @Component({
          selector: 'app-sel',
          template: '@if (cond) { <div>{{ user.address.ci¦ty }}</div> }',
        })
        export class SelCmp {
          cond = true;
          user = {address: {city: 'NYC'}};
        }
      `;

      await env.run('selection_expand.ts', appTs, async (ls, filePath) => {
        const {offset, fileContent} = await env.getCursorContext(filePath);
        const ranges = await ls.getSelectionRanges(filePath, [offset]);
        expect(ranges).not.toBeNull();
        expect(ranges!.length).toBe(1);

        const texts = collectSelectionTexts(ranges![0], fileContent);
        expect(texts).toContain('user.address.city');
        expect(texts).toContain('{{ user.address.city }}');
        expect(texts).toContain('<div>{{ user.address.city }}</div>');
        expect(texts).toContain('@if (cond) { <div>{{ user.address.city }}</div> }');
      });
    });

    it('returns null when offset is outside an inline template', async () => {
      const appTs = `
        import {Component} from '@angular/core';
        @Component({
          selector: 'app-sel-out',
          template: '<div>hi</div>',
        })
        export class Sel¦OutCmp {}
      `;

      await env.run('selection_outside.ts', appTs, async (ls, filePath) => {
        const {offset} = await env.getCursorContext(filePath);
        expect(await ls.getSelectionRanges(filePath, [offset])).toBeNull();
      });
    });
  });

  describe('template document symbols', () => {
    it('returns pure AST template symbols for external .html templates and respects options', async () => {
      const htmlContent = [
        '@let count = items.length;',
        '@if (count > 0) {',
        '  <ul #list>',
        '    @for (item of items; track item) {',
        '      <li>{{ item }}</li>',
        '    }',
        '  </ul>',
        '}',
      ].join('\n');

      await env.createFile('doc_symbols_ext.html', htmlContent);
      await env.createFile(
        'doc_symbols_ext.ts',
        `
          import {Component} from '@angular/core';
          @Component({
            selector: 'app-doc-ext',
            templateUrl: './doc_symbols_ext.html',
          })
          export class DocExtCmp {
            items: string[] = [];
          }
        `,
      );

      const ls = await env.getLanguageService();
      const htmlPath = path.join(testWorkspacePath, 'doc_symbols_ext.html');
      const entries = await ls.getTemplateDocumentSymbols(htmlPath);

      expect(entries.length).toBe(1);
      expect(entries[0].className).toBeUndefined();
      const symbols = entries[0].symbols;
      expect(symbols.map((s) => s.text)).toEqual(['@let count', '@if (count > 0)']);
      expect(symbols[0].kind).toBe('let');
      expect(sliceSpan(htmlContent, symbols[0].nameSpan!)).toBe('count');
      expect(symbols[1].lspKind).toBe(SymbolKind.Struct);

      const ul = symbols[1].childItems?.[0];
      expect(ul?.text).toBe('<ul>');
      expect(ul?.childItems?.map((c) => c.text)).toEqual(['#list', '@for (item of items)']);
      const forChildren = ul?.childItems?.[1].childItems?.map((c) => c.text) ?? [];
      expect(forChildren).toContain('let item');
      expect(forChildren).not.toContain('let $index');

      const withImplicit = await ls.getTemplateDocumentSymbols(htmlPath, {
        showImplicitForVariables: true,
      });
      const implicitForChildren =
        withImplicit[0].symbols[1].childItems?.[0].childItems?.[1].childItems?.map((c) => c.text) ??
        [];
      expect(implicitForChildren).toContain('let $index');
    });

    it('returns component class metadata spans alongside inline template symbols in .ts files', async () => {
      const tsContent = `
        import {Component} from '@angular/core';

        export class PlainHelper {}

        @Component({
          selector: 'app-first',
          template: '@if (ok) { <section></section> }',
        })
        export class FirstCmp {
          ok = true;
        }

        @Component({
          selector: 'app-second',
          template: '<footer></footer>',
        })
        export class SecondCmp {}
      `;

      await env.run('doc_symbols_inline.ts', tsContent, async (ls, filePath) => {
        const entries = await ls.getTemplateDocumentSymbols(filePath);

        expect(entries.map((e) => e.className)).toEqual(['FirstCmp', 'SecondCmp']);
        const first = entries[0];
        expect(tsContent.slice(first.classNameSpan!.start, first.classNameSpan!.end)).toBe(
          'FirstCmp',
        );
        const firstClassText = tsContent.slice(first.classSpan!.start, first.classSpan!.end);
        expect(firstClassText).toContain('@Component');
        expect(firstClassText).toContain('export class FirstCmp');
        expect(first.symbols.map((s) => s.text)).toEqual(['@if (ok)']);
        expect(first.symbols[0].childItems?.map((c) => c.text)).toEqual(['<section>']);

        expect(entries[1].symbols.map((s) => s.text)).toEqual(['<footer>']);
      });
    });
  });
});
