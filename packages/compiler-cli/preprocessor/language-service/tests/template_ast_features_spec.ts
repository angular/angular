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
import {Range, SelectionRange, SymbolKind} from 'vscode-languageserver';
import {TsGoFacade} from '../src/facade';
import {positionToOffset} from '../src/tcb_ls_util';
import {TestFileManager} from './test_file_manager';
import {TestEnv, getTestWorkspacePath, startTestServer} from './test_helpers';

function sliceRange(content: string, range: Range): string {
  const start = positionToOffset(content, range.start);
  const end = positionToOffset(content, range.end);
  return content.slice(start, end);
}

function collectSelectionTexts(range: SelectionRange, content: string): string[] {
  const texts: string[] = [];
  let curr: SelectionRange | undefined = range;
  while (curr !== undefined) {
    texts.push(sliceRange(content, curr.range));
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

  describe('folding ranges', () => {
    it('returns folding ranges for control-flow @if/@else and @for/@empty blocks', async () => {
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
      const ranges = await ls.getFoldingRanges(htmlPath, htmlContent);

      expect(ranges).toEqual([
        {startLine: 0, endLine: 1},
        {startLine: 2, endLine: 3},
        {startLine: 5, endLine: 6},
        {startLine: 7, endLine: 8},
      ]);
    });

    it('returns folding ranges for inline templates in TypeScript files', async () => {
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
        const ranges = await ls.getFoldingRanges(filePath, tsContent);
        expect(ranges).toEqual([{startLine: 4, endLine: 5}]);
      });
    });
  });

  describe('linked editing range', () => {
    it('returns opening and closing tag name ranges when cursor is on opening or closing tag', async () => {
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
        const result = await ls.getLinkedEditingRange(filePath, offset, fileContent);
        expect(result).not.toBeNull();
        expect(result!.ranges.map((r) => sliceRange(fileContent, r))).toEqual([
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
          const result = await ls.getLinkedEditingRange(filePath, offset, fileContent);
          expect(result).not.toBeNull();
          expect(result!.ranges.map((r) => sliceRange(fileContent, r))).toEqual([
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
        const {offset, fileContent} = await env.getCursorContext(filePath);
        expect(await ls.getLinkedEditingRange(filePath, offset, fileContent)).toBeNull();
      });

      await env.run(
        'linked_outside.ts',
        appTs.replace('cl¦ass="a"', 'class="a"').replace('LinkedNullCmp', 'Linked¦NullCmp'),
        async (ls, filePath) => {
          const {offset, fileContent} = await env.getCursorContext(filePath);
          expect(await ls.getLinkedEditingRange(filePath, offset, fileContent)).toBeNull();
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
        const {position, fileContent} = await env.getCursorContext(filePath);
        const ranges = await ls.getSelectionRanges(filePath, [position], fileContent);
        expect(ranges).not.toBeNull();
        expect(ranges!.length).toBe(1);

        const texts = collectSelectionTexts(ranges![0], fileContent);
        expect(texts).toContain('user.address.city');
        expect(texts).toContain('{{ user.address.city }}');
        expect(texts).toContain('<div>{{ user.address.city }}</div>');
        expect(texts).toContain('@if (cond) { <div>{{ user.address.city }}</div> }');
      });
    });

    it('returns null when position is outside an inline template', async () => {
      const appTs = `
        import {Component} from '@angular/core';
        @Component({
          selector: 'app-sel-out',
          template: '<div>hi</div>',
        })
        export class Sel¦OutCmp {}
      `;

      await env.run('selection_outside.ts', appTs, async (ls, filePath) => {
        const {position, fileContent} = await env.getCursorContext(filePath);
        expect(await ls.getSelectionRanges(filePath, [position], fileContent)).toBeNull();
      });
    });
  });

  describe('document symbols', () => {
    it('returns template symbols directly for external .html templates', async () => {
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
      const symbols = await ls.getDocumentSymbols(htmlPath, htmlContent);

      expect(symbols.map((s) => s.name)).toEqual(['@let count', '@if (count > 0)']);
      expect(symbols[0].kind).toBe(SymbolKind.Variable);
      expect(sliceRange(htmlContent, symbols[0].selectionRange)).toBe('count');
      expect(symbols[1].kind).toBe(SymbolKind.Struct);

      const ul = symbols[1].children?.[0];
      expect(ul?.name).toBe('<ul>');
      expect(ul?.children?.map((c) => c.name)).toEqual(['#list', '@for (item of items)']);
    });

    it('wraps inline template symbols under component class symbols in .ts files', async () => {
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
        const symbols = await ls.getDocumentSymbols(filePath, tsContent);

        expect(symbols.map((s) => s.name)).toEqual(['FirstCmp', 'SecondCmp']);
        expect(symbols[0].kind).toBe(SymbolKind.Class);
        expect(sliceRange(tsContent, symbols[0].selectionRange)).toBe('FirstCmp');
        expect(sliceRange(tsContent, symbols[0].range)).toContain('@Component');
        expect(sliceRange(tsContent, symbols[0].range)).toContain('export class FirstCmp');

        const firstTemplate = symbols[0].children?.[0];
        expect(firstTemplate?.name).toBe('(template)');
        expect(firstTemplate?.kind).toBe(SymbolKind.Namespace);
        expect(firstTemplate?.children?.map((c) => c.name)).toEqual(['@if (ok)']);
        expect(firstTemplate?.children?.[0].children?.map((c) => c.name)).toEqual(['<section>']);

        const secondTemplate = symbols[1].children?.[0];
        expect(secondTemplate?.name).toBe('(template)');
        expect(secondTemplate?.children?.map((c) => c.name)).toEqual(['<footer>']);
      });
    });
  });
});
