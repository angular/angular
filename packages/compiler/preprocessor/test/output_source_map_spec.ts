/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {decode} from '@jridgewell/sourcemap-codec';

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
  options: {compilationMode?: 'full' | 'partial' | 'local'; optimize?: boolean} = {},
): Promise<ProcessedFile> {
  const optimize = options.optimize ?? true;
  const analyzer = await createTestAnalyzer(entryPath, virtualFiles);
  try {
    const compiler = new HybridCompiler(analyzer, {
      optimize,
      compilationMode: options.compilationMode,
      rootDirs: ['/app'],
    });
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

  it('maps synthesized class definitions to the class declaration while preserving external template spans', async () => {
    const tsPath = '/app/src/app.component.ts';
    const htmlPath = '/app/src/app.component.html';
    const tsLines = [
      `import {Component} from '@angular/core';`,
      ``,
      `@Component({`,
      `  selector: 'app-root',`,
      `  templateUrl: './app.component.html',`,
      `})`,
      `export class AppComponent {`,
      `  title = 'hi';`,
      `}`,
      ``,
    ];
    const tsContent = tsLines.join('\n');
    const processed = await compileVirtual(tsPath, {
      [tsPath]: tsContent,
      [htmlPath]: '<div>Hello {{ title }}</div>\n',
    });
    const segmentsFor = decodeFullyMapped(processed);
    const classLine = tsLines.indexOf('export class AppComponent {');

    for (const pattern of [
      /static ɵfac/,
      /static ɵcmp/,
      /function AppComponent_Template/,
      /encapsulation: 2/,
      /ɵsetClassMetadata\(AppComponent/,
    ]) {
      expect(segmentsFor(pattern))
        .withContext(`${pattern}`)
        .toEqual(jasmine.arrayWithExactContents([{source: tsPath, line: classLine}]));
    }
    expect(segmentsFor(/import \* as i0/).every((s) => s.source === tsPath)).toBe(true);
    // Exact template mappings still win over the fallback.
    expect(segmentsFor(/ɵɵ(dom)?ElementStart/).some((s) => s.source === htmlPath)).toBe(true);
  });

  it('maps 0-snippet definitions, hoisted views, and multi-line i18n continuation lines', async () => {
    const tsPath = '/app/src/fixture.ts';
    const tsLines = [
      `import {Component, Injectable, NgModule} from '@angular/core';`,
      ``,
      `@Injectable({providedIn: 'root'})`,
      `export class SampleService {}`,
      ``,
      `@Component({`,
      `  selector: 'app-sample',`,
      `  template: \``,
      `    @if (show) {`,
      `      <pre i18n>Hello`,
      `world</pre>`,
      `    }`,
      `  \`,`,
      `})`,
      `export class SampleComponent {`,
      `  show = true;`,
      `}`,
      ``,
      `@NgModule({`,
      `  imports: [SampleComponent],`,
      `  exports: [SampleComponent],`,
      `})`,
      `export class SampleModule {}`,
      ``,
    ];
    const processed = await compileVirtual(tsPath, {[tsPath]: tsLines.join('\n')});
    const segmentsFor = decodeFullyMapped(processed);
    const lineOf = (text: string) => tsLines.indexOf(text);
    const onlyLine = (line: number) => jasmine.arrayWithExactContents([{source: tsPath, line}]);

    expect(segmentsFor(/static ɵprov/)).toEqual(onlyLine(lineOf('export class SampleService {}')));
    for (const pattern of [/static ɵmod/, /static ɵinj/, /ɵɵsetNgModuleScope/]) {
      expect(segmentsFor(pattern))
        .withContext(`${pattern}`)
        .toEqual(onlyLine(lineOf('export class SampleModule {}')));
    }
    expect(
      segmentsFor(/function SampleComponent_Conditional_0_Template/).every(
        (s) => s.source === tsPath,
      ),
    ).toBe(true);
    // The continuation line of a multi-line `$localize` keeps the template's i18n span, while the
    // boilerplate after the template falls back to the class.
    expect(segmentsFor(/^world`/)).toContain({
      source: tsPath,
      line: lineOf('      <pre i18n>Hello'),
    });
    expect(segmentsFor(/encapsulation: 2/)).toEqual(
      onlyLine(lineOf('export class SampleComponent {')),
    );
  });

  it('maps each interior line of a multi-line inline template literal to its original line in partial mode', async () => {
    const tsPath = '/app/src/app.component.ts';
    const tsLines = [
      `import {Component} from '@angular/core';`,
      ``,
      `@Component({`,
      `  selector: 'app-root',`,
      `  template: \``,
      `    <div>Hello</div>`,
      ``,
      `    <hr>`,
      `  \`,`,
      `})`,
      `export class AppComponent {}`,
      ``,
    ];
    const processed = await compileVirtual(
      tsPath,
      {[tsPath]: tsLines.join('\n')},
      {compilationMode: 'partial', optimize: false},
    );
    decodeFullyMapped(processed);

    const outputLines = processed.magicString.toString().split('\n');
    const decoded = decode(processed.generateSourceMap({includeContent: false}).mappings);
    const lineOf = (text: string) => tsLines.indexOf(text);
    const segmentsAt = (pattern: RegExp) => {
      const idx = outputLines.findIndex((text) => pattern.test(text));
      expect(idx).withContext(`line matching ${pattern}`).toBeGreaterThanOrEqual(0);
      return decoded[idx];
    };

    expect(segmentsAt(/<div>Hello<\/div>/)).toEqual([[0, 0, lineOf('    <div>Hello</div>'), 0]]);
    expect(segmentsAt(/<hr>/)).toEqual([[0, 0, lineOf('    <hr>'), 0]]);
    const closingLine = lineOf('  `,');
    expect(segmentsAt(/^\s*`, isInline: true/)).toEqual([
      [0, 0, closingLine, 0],
      [3, 0, closingLine, 3],
    ]);
  });
});

/**
 * Decodes `processed`'s source map, expects every non-empty output line to be mapped, and returns
 * a lookup of the distinct original locations mapped on the first output line matching a pattern.
 */
function decodeFullyMapped(
  processed: ProcessedFile,
): (pattern: RegExp) => Array<{source: string; line: number}> {
  const outputLines = processed.magicString.toString().split('\n');
  const map = processed.generateSourceMap({includeContent: false});
  const decoded = decode(map.mappings);
  outputLines.forEach((text, i) => {
    if (text.trim()) {
      expect(decoded[i]?.length ?? 0)
        .withContext(`line ${i + 1}: ${text}`)
        .toBeGreaterThan(0);
    }
  });
  return (pattern) => {
    const lineIdx = outputLines.findIndex((text) => pattern.test(text));
    expect(lineIdx).withContext(`line matching ${pattern}`).toBeGreaterThanOrEqual(0);
    const locations = new Map<string, {source: string; line: number}>();
    for (const seg of decoded[lineIdx] ?? []) {
      const loc =
        seg.length === 1 ? {source: '', line: -1} : {source: map.sources[seg[1]], line: seg[2]};
      locations.set(`${loc.source}:${loc.line}`, loc);
    }
    return [...locations.values()];
  };
}
