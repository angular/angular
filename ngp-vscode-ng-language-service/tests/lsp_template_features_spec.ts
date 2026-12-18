/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as path from 'path';
import * as rpc from 'vscode-jsonrpc/node';
import {
  DocumentSymbol,
  FoldingRange,
  LinkedEditingRanges,
  Range,
  SelectionRange,
  SymbolKind,
} from 'vscode-languageserver';
import {URI} from 'vscode-uri';
import {TestEnv, getTestWorkspacePath, startTestServer} from './test_helpers';
import {TestFileManager} from '../../packages/compiler-cli/preprocessor/language-service/tests/test_file_manager';
import {positionToOffset} from '../../packages/compiler-cli/preprocessor/language-service/src/tcb_ls_util.js';
import {canonicalizePath as normalizePath} from '../../packages/compiler-cli/preprocessor/language-service/src/utils.js';

const testWorkspacePath = getTestWorkspacePath();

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

describe('LSP pure-AST template features', () => {
  let connection: rpc.MessageConnection;
  let tsgoConnection: rpc.MessageConnection;
  let serverCleanup: () => Promise<void>;
  let env: TestEnv;
  let documentSymbolsConfig: Record<string, unknown> | undefined;

  async function toUri(filePath: string): Promise<string> {
    return URI.file(await normalizePath(filePath)).toString();
  }

  beforeAll(async () => {
    const result = await startTestServer(testWorkspacePath);
    connection = result.connection;
    tsgoConnection = result.tsgoConnection;
    serverCleanup = result.cleanup;

    connection.onRequest('workspace/configuration', (params: {items: Array<{section?: string}>}) =>
      params.items.map((item) =>
        item.section === 'angular.documentSymbols' ? (documentSymbolsConfig ?? {}) : {},
      ),
    );
  });

  afterAll(async () => {
    await serverCleanup();
  });

  beforeEach(() => {
    documentSymbolsConfig = undefined;
    const fileManager = new TestFileManager(testWorkspacePath);
    env = new TestEnv(connection, tsgoConnection, fileManager);
  });

  afterEach(async () => {
    documentSymbolsConfig = undefined;
    await env.cleanup();
  });

  it('provides folding ranges for control-flow blocks in external templates via LSP', async () => {
    const htmlContent = [
      '@if (visible) {',
      '  <div>a</div>',
      '} @else {',
      '  <div>b</div>',
      '}',
      '@for (item of items; track item) {',
      '  <p>{{ item }}</p>',
      '}',
    ].join('\n');

    await env.createFile('lsp_folding.html', htmlContent);
    await env.createFile(
      'lsp_folding.ts',
      `
        import {Component} from '@angular/core';
        @Component({
          selector: 'app-lsp-folding',
          templateUrl: './lsp_folding.html',
          standalone: true,
        })
        export class LspFoldingCmp {
          visible = true;
          items: string[] = [];
        }
      `,
    );

    const htmlPath = path.join(testWorkspacePath, 'lsp_folding.html');
    await env.openFile(htmlPath, htmlContent);

    const ranges = await connection.sendRequest<FoldingRange[] | null>(
      'textDocument/foldingRange',
      {textDocument: {uri: await toUri(htmlPath)}},
    );

    expect(ranges).toEqual([
      {startLine: 0, endLine: 1},
      {startLine: 2, endLine: 3},
      {startLine: 5, endLine: 6},
    ]);
  });

  it('provides folding ranges for inline HTML, inline SCSS, and control-flow blocks in .ts files via LSP', async () => {
    const tsContent = [
      `import {Component} from '@angular/core';`,
      `@Component({`,
      `  selector: 'app-lsp-inline-folding',`,
      `  template: \``,
      `    <section>`,
      `      @if (visible) {`,
      `        <p>hello</p>`,
      `      }`,
      `    </section>`,
      `  \`,`,
      `  styles: [\``,
      `    .card {`,
      `      color: red;`,
      `    }`,
      `  \`],`,
      `  standalone: true,`,
      `})`,
      `export class LspInlineFoldingCmp {`,
      `  visible = true;`,
      `}`,
    ].join('\n');

    await env.run('lsp_inline_folding.ts', tsContent, async (filePath) => {
      const ranges = await connection.sendRequest<FoldingRange[] | null>(
        'textDocument/foldingRange',
        {textDocument: {uri: await toUri(filePath)}},
      );

      expect(ranges).not.toBeNull();
      // Inline HTML <section> (lines 4..7), inline SCSS .card (lines 11..12), and Angular @if (lines 5..6)
      expect(ranges).toContain(jasmine.objectContaining({startLine: 4, endLine: 7}));
      expect(ranges).toContain(jasmine.objectContaining({startLine: 11, endLine: 12}));
      expect(ranges).toContain(jasmine.objectContaining({startLine: 5, endLine: 6}));
    });
  });

  it('provides linked editing ranges for matching HTML tags via LSP', async () => {
    const appTs = `
      import {Component} from '@angular/core';
      @Component({
        selector: 'app-lsp-linked',
        template: '<art¦icle><span>hi</span></article>',
        standalone: true,
      })
      export class LspLinkedCmp {}
    `;

    await env.run('lsp_linked.ts', appTs, async (filePath) => {
      const {normPath, position, fileContent} = await env.getCursorContext(filePath);
      const result = await connection.sendRequest<LinkedEditingRanges | null>(
        'textDocument/linkedEditingRange',
        {
          textDocument: {uri: await toUri(normPath)},
          position,
        },
      );

      expect(result).not.toBeNull();
      expect(result!.ranges.map((r) => sliceRange(fileContent, r))).toEqual(['article', 'article']);
      expect(result!.wordPattern).toBeDefined();
    });
  });

  it('provides smart selection ranges via LSP', async () => {
    const appTs = `
      import {Component} from '@angular/core';
      @Component({
        selector: 'app-lsp-selection',
        template: '@if (show) { <div>{{ profile.na¦me }}</div> }',
        standalone: true,
      })
      export class LspSelectionCmp {
        show = true;
        profile = {name: 'Ada'};
      }
    `;

    await env.run('lsp_selection.ts', appTs, async (filePath) => {
      const {normPath, position, fileContent} = await env.getCursorContext(filePath);
      const ranges = await connection.sendRequest<SelectionRange[] | null>(
        'textDocument/selectionRange',
        {
          textDocument: {uri: await toUri(normPath)},
          positions: [position],
        },
      );

      expect(ranges).not.toBeNull();
      expect(ranges!.length).toBe(1);
      const texts = collectSelectionTexts(ranges![0], fileContent);
      expect(texts).toContain('profile.name');
      expect(texts).toContain('{{ profile.name }}');
      expect(texts).toContain('<div>{{ profile.name }}</div>');
      expect(texts).toContain('@if (show) { <div>{{ profile.name }}</div> }');
    });
  });

  it('provides document symbols for external .html and inline .ts templates via LSP', async () => {
    const htmlContent = '@if (ready) { <main #root></main> }';
    await env.createFile('lsp_doc_sym.html', htmlContent);
    await env.createFile(
      'lsp_doc_sym.ts',
      `
        import {Component} from '@angular/core';
        @Component({
          selector: 'app-lsp-doc-ext',
          templateUrl: './lsp_doc_sym.html',
          standalone: true,
        })
        export class LspDocExtCmp {
          ready = true;
        }
      `,
    );

    const htmlPath = path.join(testWorkspacePath, 'lsp_doc_sym.html');
    await env.openFile(htmlPath, htmlContent);

    const extSymbols = await connection.sendRequest<DocumentSymbol[] | null>(
      'textDocument/documentSymbol',
      {textDocument: {uri: await toUri(htmlPath)}},
    );
    expect(extSymbols).not.toBeNull();
    expect(extSymbols!.map((s) => s.name)).toEqual(['@if (ready)']);
    expect(extSymbols![0].children?.map((c) => c.name)).toEqual(['<main>']);
    expect(extSymbols![0].children?.[0].children?.map((c) => c.name)).toEqual(['#root']);

    const inlineTs = `
      import {Component} from '@angular/core';
      @Component({
        selector: 'app-lsp-doc-inline',
        template: '@for (x of items; track x) { <span>{{ x }}</span> }',
        standalone: true,
      })
      export class LspDocInlineCmp {
        items: string[] = [];
      }
    `;

    await env.run('lsp_doc_sym_inline.ts', inlineTs, async (filePath) => {
      const symbols = await connection.sendRequest<DocumentSymbol[] | null>(
        'textDocument/documentSymbol',
        {textDocument: {uri: await toUri(filePath)}},
      );
      expect(symbols).not.toBeNull();
      expect(symbols!.map((s) => s.name)).toEqual(['LspDocInlineCmp']);
      expect(symbols![0].kind).toBe(SymbolKind.Class);
      const tpl = symbols![0].children?.[0];
      expect(tpl?.name).toBe('(template)');
      expect(tpl?.kind).toBe(SymbolKind.Namespace);
      expect(tpl?.children?.map((c) => c.name)).toEqual(['@for (x of items)']);
    });
  });

  it('respects angular.documentSymbols workspace configuration via LSP', async () => {
    const inlineTs = `
      import {Component} from '@angular/core';
      @Component({
        selector: 'app-lsp-doc-cfg',
        template: '@for (x of items; track x) { <span>{{ x }}</span> }',
        standalone: true,
      })
      export class LspDocCfgCmp {
        items: string[] = [];
      }
    `;

    await env.run('lsp_doc_sym_config.ts', inlineTs, async (filePath) => {
      const uri = await toUri(filePath);

      documentSymbolsConfig = {enabled: false};
      const disabledResult = await connection.sendRequest<DocumentSymbol[] | null>(
        'textDocument/documentSymbol',
        {textDocument: {uri}},
      );
      expect(disabledResult).toBeNull();

      documentSymbolsConfig = {enabled: true, showImplicitForVariables: false};
      const defaultResult = await connection.sendRequest<DocumentSymbol[] | null>(
        'textDocument/documentSymbol',
        {textDocument: {uri}},
      );
      const defaultForChildren =
        defaultResult?.[0].children?.[0].children?.[0].children?.map((c) => c.name) ?? [];
      expect(defaultForChildren).toContain('let x');
      expect(defaultForChildren).not.toContain('let $index');

      documentSymbolsConfig = {enabled: true, showImplicitForVariables: true};
      const implicitResult = await connection.sendRequest<DocumentSymbol[] | null>(
        'textDocument/documentSymbol',
        {textDocument: {uri}},
      );
      const implicitForChildren =
        implicitResult?.[0].children?.[0].children?.[0].children?.map((c) => c.name) ?? [];
      expect(implicitForChildren).toContain('let x');
      expect(implicitForChildren).toContain('let $index');
      expect(implicitForChildren).toContain('let $count');
    });
  });
});
