/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  createAnalyzer,
  HybridCompiler,
  type IAnalyzer,
  type OutputSourceMapOptions,
  type ProcessedFile,
} from '../api.js';
import type {AnalysisResult} from '../src/types.js';
import {resolveFixtureNodeModules, resolveWasmBinding} from './utils.js';

function createTestAnalyzer(
  entryPath: string,
  virtualFiles: Record<string, string>,
): Promise<IAnalyzer> {
  return createAnalyzer({
    backend: 'wasm',
    wasmBinding: resolveWasmBinding(),
    virtualFiles,
    optimize: true,
    entryPoints: [entryPath],
    defaultHost: {
      rootDirs: ['/app'],
      nodeModulesPathOverride: resolveFixtureNodeModules(),
    },
  });
}

async function compileVirtual(
  entryPath: string,
  virtualFiles: Record<string, string>,
): Promise<ProcessedFile> {
  const analyzer = await createTestAnalyzer(entryPath, virtualFiles);
  try {
    const compiler = new HybridCompiler(analyzer, {optimize: true, rootDirs: ['/app']});
    const outputs = await compiler.compile({readFile: (filePath) => virtualFiles[filePath]});
    const processed = outputs.get(entryPath);
    if (!processed) {
      throw new Error(`Expected processed output for ${entryPath}`);
    }
    return processed;
  } finally {
    analyzer.close();
  }
}

describe('ProcessedFile.generateSourceMap', () => {
  it('defaults source to filePath without duplicating sources when source is omitted or undefined', async () => {
    const filePath = '/app/src/app.component.ts';
    const content = `import {Component} from '@angular/core';

@Component({
  selector: 'app-root',
  template: '<p>{{ title }}</p>',
})
export class AppComponent {
  title = 'hi';
}
`;
    const processed = await compileVirtual(filePath, {[filePath]: content});
    expect(processed.magicString.hasChanged()).toBe(true);

    for (const options of [
      {includeContent: true},
      {source: undefined, includeContent: true},
    ] satisfies OutputSourceMapOptions[]) {
      const map = processed.generateSourceMap(options);
      expect(map.sources).toEqual([filePath]);
      expect(map.sourcesContent).toEqual([content]);
      expect(map.mappings.length).toBeGreaterThan(0);

      const url = map.toUrl();
      expect(url.startsWith('data:application/json;charset=utf-8;base64,')).toBe(true);
      const decoded = JSON.parse(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64').toString());
      expect(decoded.sources).toEqual([filePath]);
    }

    const withoutContent = processed.generateSourceMap({includeContent: false});
    expect(withoutContent.sources).toEqual([filePath]);
    expect(withoutContent.sourcesContent).toBeUndefined();

    // MagicString makes the default source relative to the directory of `file`; mapped
    // definitions targeting `filePath` must reuse that entry rather than append a duplicate.
    const withFile = processed.generateSourceMap({
      file: '/app/out/app.component.js',
      includeContent: true,
    });
    expect(withFile.file).toBe('app.component.js');
    expect(withFile.sources).toEqual(['../src/app.component.ts']);
    expect(withFile.sourcesContent).toEqual([content]);
  });

  it('rewrites filePath with explicit source while keeping external template sources and content', async () => {
    const tsPath = '/app/src/app.component.ts';
    const htmlPath = '/app/src/app.component.html';
    const tsContent = `import {Component} from '@angular/core';

@Component({
  selector: 'app-root',
  templateUrl: './app.component.html',
})
export class AppComponent {
  title = 'hi';
}
`;
    const htmlContent = '<p>{{ title }}</p>\n';
    const processed = await compileVirtual(tsPath, {
      [tsPath]: tsContent,
      [htmlPath]: htmlContent,
    });

    const defaultMap = processed.generateSourceMap({includeContent: true});
    expect(defaultMap.sources).toEqual([tsPath, htmlPath]);
    expect(defaultMap.sourcesContent).toEqual([tsContent, htmlContent]);

    const namedMap = processed.generateSourceMap({
      source: 'app.component.ts',
      file: 'app.component.js',
      includeContent: true,
    });
    expect(namedMap.file).toBe('app.component.js');
    // `file` has no directory to be relative to, so the absolute template path is kept.
    expect(namedMap.sources).toEqual(['app.component.ts', htmlPath]);
    expect(namedMap.sourcesContent).toEqual([tsContent, htmlContent]);

    const relativeMap = processed.generateSourceMap({
      file: '/app/out/app.component.js',
      includeContent: true,
    });
    expect(relativeMap.file).toBe('app.component.js');
    expect(relativeMap.sources).toEqual(['../src/app.component.ts', '../src/app.component.html']);
    expect(relativeMap.sourcesContent).toEqual([tsContent, htmlContent]);
  });

  describe('with virtual IDs', () => {
    const tsPath = '/app/src/app.component.ts';
    const htmlPath = '/app/src/app.component.html';
    const file = '/app/out/app.component.js';

    /** Processes `tsPath` as if the analyzer had reported the selected IDs as virtual. */
    async function processAsVirtual(
      tsContent: string,
      virtualFiles: Record<string, string>,
      markVirtual: {file?: boolean; templateUrl?: boolean},
    ): Promise<ProcessedFile> {
      const analyzer = await createTestAnalyzer(tsPath, virtualFiles);
      try {
        const metadata = await analyzer.getMetadataForFile(tsPath);
        if (!metadata) {
          throw new Error(`Expected metadata for ${tsPath}`);
        }
        const virtualMetadata: AnalysisResult = {
          ...metadata,
          idKind: markVirtual.file ? 'virtual' : metadata.idKind,
          classes: metadata.classes.map((classMeta) =>
            markVirtual.templateUrl && classMeta.component?.templateUrl
              ? {
                  ...classMeta,
                  component: {
                    ...classMeta.component,
                    templateUrl: {...classMeta.component.templateUrl, idKind: 'virtual' as const},
                  },
                }
              : classMeta,
          ),
        };
        const compiler = new HybridCompiler(analyzer, {optimize: true, rootDirs: ['/app']});
        return await compiler.processFile(tsPath, tsContent, virtualMetadata);
      } finally {
        analyzer.close();
      }
    }

    it('keeps a virtual template ID verbatim while making path sources relative to file', async () => {
      const tsContent = `import {Component} from '@angular/core';

@Component({
  selector: 'app-root',
  templateUrl: './app.component.html',
})
export class AppComponent {
  title = 'hi';
}
`;
      const htmlContent = '<p>{{ title }}</p>\n';
      const processed = await processAsVirtual(
        tsContent,
        {[tsPath]: tsContent, [htmlPath]: htmlContent},
        {templateUrl: true},
      );

      const map = processed.generateSourceMap({file, includeContent: true});
      expect(map.sources).toEqual(['../src/app.component.ts', htmlPath]);
      expect(map.sourcesContent).toEqual([tsContent, htmlContent]);
    });

    it('keeps a virtual file ID verbatim without duplicating it in sources', async () => {
      const tsContent = `import {Component} from '@angular/core';

@Component({
  selector: 'app-root',
  template: '<p>{{ title }}</p>',
})
export class AppComponent {
  title = 'hi';
}
`;
      const processed = await processAsVirtual(tsContent, {[tsPath]: tsContent}, {file: true});
      expect(processed.magicString.hasChanged()).toBe(true);

      const map = processed.generateSourceMap({file, includeContent: true});
      expect(map.sources).toEqual([tsPath]);
      expect(map.sourcesContent).toEqual([tsContent]);

      // An explicit `source` is a caller-chosen name, made relative to `file` like MagicString.
      const named = processed.generateSourceMap({file, source: '/app/src/named.ts'});
      expect(named.sources).toEqual(['../src/named.ts']);
    });
  });

  it('defaults source to filePath for unprocessed files with no metadata', async () => {
    const filePath = '/app/src/plain.ts';
    const content = 'export const value = 1;\n';
    const fakeAnalyzer = {
      getMetadataForFile: async () => null,
      close: () => {},
    } as unknown as IAnalyzer;
    const compiler = new HybridCompiler(fakeAnalyzer, {incremental: false});
    const processed = await compiler.processFile(filePath, content);

    expect(processed.magicString.hasChanged()).toBe(false);
    expect(processed.generateSourceMap({includeContent: true}).sources).toEqual([filePath]);
    expect(processed.generateSourceMap({source: undefined}).sources).toEqual([filePath]);
    expect(processed.generateSourceMap({source: 'plain.ts'}).sources).toEqual(['plain.ts']);
    expect(processed.generateSourceMap({file: '/app/out/plain.js', includeContent: true})).toEqual(
      jasmine.objectContaining({
        file: 'plain.js',
        sources: ['../src/plain.ts'],
        sourcesContent: [content],
      }),
    );
  });

  it('handles Windows paths, mismatched roots, and dot or repeated segments when relativizing to file', async () => {
    const fakeAnalyzer = {
      getMetadataForFile: async () => null,
      close: () => {},
    } as unknown as IAnalyzer;
    const compiler = new HybridCompiler(fakeAnalyzer, {incremental: false});
    const sourceOf = async (filePath: string, options: OutputSourceMapOptions) =>
      (await compiler.processFile(filePath, 'export const x = 1;\n')).generateSourceMap(options)
        .sources[0];

    expect(await sourceOf('C:/app/src/a.ts', {file: 'C:\\app\\out\\a.js'})).toBe('../src/a.ts');
    expect(await sourceOf('c:/app/src/a.ts', {file: 'C:\\app\\out\\a.js'})).toBe('../src/a.ts');
    expect(await sourceOf('C:/app/src/a.ts', {file: 'C:\\app\\out\\a.js', source: 'a.ts'})).toBe(
      'a.ts',
    );
    expect(await sourceOf('D:/app/src/a.ts', {file: 'C:\\app\\out\\a.js'})).toBe('D:/app/src/a.ts');
    expect(await sourceOf('C:/app/src/a.ts', {file: '/app/out/a.js'})).toBe('C:/app/src/a.ts');
    expect(await sourceOf('src/a.ts', {file: './out/a.js'})).toBe('../src/a.ts');
    expect(await sourceOf('/app/src/./a.ts', {file: '/app/tmp/../out//a.js'})).toBe('../src/a.ts');
    expect(await sourceOf('a.ts', {file: '../a.js'})).toBe('a.ts');
    expect(await sourceOf('../src/a.ts', {file: '../out/a.js'})).toBe('../src/a.ts');
  });
});
