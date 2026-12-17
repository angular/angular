/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  createAnalyzer,
  createHybridCompiler,
  FileUpdateType,
  HybridCompiler,
  type AnalyzerHost,
  type HybridCompilerOptions,
  type IAnalyzer,
  type ProcessedFile,
  type StylesheetTransformContext,
  type TransformStylesheet,
} from '../api.js';
import {
  resolveFixtureNodeModules,
  resolveHostOnlyWasmBinding,
  resolveWasmBinding,
} from './utils.js';

interface RecordedCall {
  code: string;
  context: StylesheetTransformContext;
}

const openAnalyzers: IAnalyzer[] = [];
let sessionCounter = 0;

function component(
  name: string,
  meta: string,
  {imports = '', body = ''}: {imports?: string; body?: string} = {},
): string {
  const tpl = meta.includes('template') ? '' : `, template: '<p></p>'`;
  return (
    `import {Component} from '@angular/core';\n${imports}\n` +
    `@Component({selector: 'app-${name.toLowerCase()}', ${meta}${tpl}})\n` +
    `export class ${name} {${body}}\n`
  );
}

async function createSession(
  files: Record<string, string>,
  options: Omit<HybridCompilerOptions, 'rootDir'> = {},
) {
  const tmpBase = process.env['TEST_TMPDIR'] || path.resolve(process.cwd(), '.tmp');
  const rawRoot = path.resolve(tmpBase, 'transform_stylesheet', `case_${sessionCounter++}`);
  await fs.rm(rawRoot, {recursive: true, force: true});
  await fs.mkdir(rawRoot, {recursive: true});
  const root = await fs.realpath(rawRoot);
  const allFiles = files['tsconfig.json']
    ? files
    : {
        'tsconfig.json': JSON.stringify({
          compilerOptions: {},
          files: Object.keys(files).filter((f) => f.endsWith('.ts')),
        }),
        ...files,
      };
  for (const [name, content] of Object.entries(allFiles)) {
    const full = path.join(root, name);
    await fs.mkdir(path.dirname(full), {recursive: true});
    await fs.writeFile(full, content);
  }
  const analyzer = await createAnalyzer(path.join(root, 'tsconfig.json'), {
    backend: 'wasm',
    wasmBinding: resolveWasmBinding(),
    optimize: options.optimize ?? true,
    enableHmr: options.enableHmr,
    nodeModulesPathOverride: resolveFixtureNodeModules(),
  });
  openAnalyzers.push(analyzer);
  const compiler = new HybridCompiler(analyzer, {
    optimize: options.optimize ?? true,
    rootDir: root,
    ...options,
  });
  return {analyzer, compiler, root};
}

function getEmitted(outputs: ReadonlyMap<string, ProcessedFile>, fileName: string): string {
  for (const [filePath, processed] of outputs) {
    if (path.basename(filePath) === fileName) {
      return processed.magicString.toString();
    }
  }
  throw new Error(`Expected emitted output for ${fileName}`);
}

describe('HybridCompiler transformStylesheet', () => {
  afterEach(() => {
    while (openAnalyzers.length > 0) {
      openAnalyzers.pop()!.close();
    }
  });

  it('transforms component, template, and external styles with accurate context and encapsulation', async () => {
    const calls: RecordedCall[] = [];
    const {compiler, root} = await createSession(
      {
        'app.component.ts': component(
          'AppComponent',
          `templateUrl: './app.component.html', styleUrls: ['./ext.scss'], styles: ['.c0 { color: $a; }', '.c1 { color: $b; }']`,
        ),
        'app.component.html':
          `<link rel="stylesheet" href="./linked.scss">` +
          `<style>.t0 { color: $c; }</style><p>hello</p><style>.t1 { color: $d; }</style>`,
        'ext.scss': '.ext { color: $e; }',
        'linked.scss': '.lnk { color: $f; }',
      },
      {
        transformStylesheet: async (code, context) => {
          calls.push({code: code.trim(), context});
          await Promise.resolve();
          return {code: code.replace(/\$([a-f])/g, 'var(--$1)')};
        },
      },
    );

    const emitted = getEmitted(await compiler.compile(), 'app.component.ts');
    const cmpPath = path.join(root, 'app.component.ts');
    const tplPath = path.join(root, 'app.component.html');

    expect(calls).toEqual([
      {
        code: '.ext { color: $e; }',
        context: {
          origin: 'external',
          id: path.join(root, 'ext.scss'),
          idKind: 'path',
          containingFile: cmpPath,
          className: 'AppComponent',
        },
      },
      {
        code: '.lnk { color: $f; }',
        context: {
          origin: 'external',
          id: path.join(root, 'linked.scss'),
          idKind: 'path',
          containingFile: tplPath,
          className: 'AppComponent',
        },
      },
      {
        code: '.c0 { color: $a; }',
        context: {
          origin: 'component',
          containingFile: cmpPath,
          className: 'AppComponent',
          index: 0,
        },
      },
      {
        code: '.c1 { color: $b; }',
        context: {
          origin: 'component',
          containingFile: cmpPath,
          className: 'AppComponent',
          index: 1,
        },
      },
      {
        code: '.t0 { color: $c; }',
        context: {origin: 'template', containingFile: tplPath, className: 'AppComponent', index: 0},
      },
      {
        code: '.t1 { color: $d; }',
        context: {origin: 'template', containingFile: tplPath, className: 'AppComponent', index: 1},
      },
    ]);

    // Emitted in Angular's precedence order: styleUrls -> <link> -> @Component.styles -> <style>.
    const positions = ['.ext', '.lnk', '.c0', '.c1', '.t0', '.t1'].map((sel) =>
      emitted.indexOf(`${sel}[_ngcontent-%COMP%]`),
    );
    expect(positions.every((pos) => pos > -1)).toBeTrue();
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(emitted).toContain('var(--e)');
    expect(emitted).toContain('var(--f)');
    expect(emitted).toContain('var(--a)');
    expect(emitted).toContain('var(--d)');
    expect(emitted).not.toContain('$a');
  });

  it('distinguishes inline-template <style>, keeps per-class indices, and handles null vs {code: ""}', async () => {
    const calls: RecordedCall[] = [];
    const {compiler, root} = await createSession(
      {
        'multi.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-one', styles: ['.one-c {}'], template: '<style>.one-t {}</style>'})
          export class OneComponent {}
          @Component({selector: 'app-two', styles: ['.two-c {}'], template: '<style>.two-t {}</style>'})
          export class TwoComponent {}
        `,
      },
      {
        transformStylesheet: (code, context) => {
          calls.push({code, context});
          // Drop OneComponent's template style with `{code: ''}`; pass the rest through via `null`.
          return context.className === 'OneComponent' && context.origin === 'template'
            ? {code: ''}
            : null;
        },
      },
    );

    const emitted = getEmitted(await compiler.compile(), 'multi.ts');
    const containingFile = path.join(root, 'multi.ts');
    expect(calls).toEqual([
      {
        code: '.one-c {}',
        context: {origin: 'component', containingFile, className: 'OneComponent', index: 0},
      },
      {
        code: '.one-t {}',
        context: {origin: 'template', containingFile, className: 'OneComponent', index: 0},
      },
      {
        code: '.two-c {}',
        context: {origin: 'component', containingFile, className: 'TwoComponent', index: 0},
      },
      {
        code: '.two-t {}',
        context: {origin: 'template', containingFile, className: 'TwoComponent', index: 0},
      },
    ]);
    // `ɵsetClassMetadata` keeps the raw inline `template` literal, so check the compiled selector.
    expect(emitted).toContain('.one-c[_ngcontent-%COMP%]');
    expect(emitted).not.toContain('.one-t[_ngcontent-%COMP%]');
    expect(emitted).toContain('.two-c[_ngcontent-%COMP%]');
    expect(emitted).toContain('.two-t[_ngcontent-%COMP%]');
  });

  it('skips external styles when externalRuntimeStyles is enabled while transforming inline styles', async () => {
    const origins: StylesheetTransformContext[] = [];
    const {compiler, root} = await createSession(
      {
        'cmp.ts': component(
          'Cmp',
          `styleUrls: ['./ext.scss'], styles: ['.inline { color: $x; }'], template: '<link rel="stylesheet" href="./lnk.scss"><style>.tpl { color: $y; }</style>'`,
        ),
        'ext.scss': '.ext { color: $x; }',
        'lnk.scss': '.lnk { color: $y; }',
      },
      {
        externalRuntimeStyles: true,
        transformStylesheet: (code, context) => {
          origins.push(context);
          return {code: code.replace(/\$([xy])/g, 'green')};
        },
      },
    );

    const emitted = getEmitted(await compiler.compile(), 'cmp.ts');
    const containingFile = path.join(root, 'cmp.ts');
    expect(origins).toEqual([
      {origin: 'component', containingFile, className: 'Cmp', index: 0},
      {origin: 'template', containingFile, className: 'Cmp', index: 0},
    ]);
    expect(emitted).toContain('color: green');
    expect(emitted).not.toContain('.ext');
    expect(emitted).not.toContain('.lnk');
  });

  it('keeps styleUrls aligned with stylesFromUrls when an earlier styleUrl is missing', async () => {
    const calls: RecordedCall[] = [];
    const {compiler, root} = await createSession(
      {
        'cmp.ts': component('Cmp', `styleUrls: ['./missing.scss', './real.scss']`),
        'real.scss': '.real { color: $c; }',
      },
      {
        transformStylesheet: (code, context) => {
          calls.push({code, context});
          return {code: code.replace('$c', 'purple')};
        },
      },
    );

    expect(getEmitted(await compiler.compile(), 'cmp.ts')).toContain('purple');
    expect(calls).toEqual([
      {
        code: '.real { color: $c; }',
        context: {
          origin: 'external',
          id: path.join(root, 'real.scss'),
          idKind: 'path',
          containingFile: path.join(root, 'cmp.ts'),
          className: 'Cmp',
        },
      },
    ]);
  });

  it('reports idKind: "virtual" and re-runs on virtual styleUrl invalidation on the host-only wasm build', async () => {
    let color = 'red';
    const calls: RecordedCall[] = [];
    const host: AnalyzerHost = {
      async resolve(requests) {
        return requests.map((req) =>
          req.specifier === '@angular/core'
            ? {
                id: '\0angular-core.d.ts',
                idKind: 'virtual',
                format: 'dts',
                external: true,
                code: 'export declare function Component(opts: any): any;',
              }
            : null,
        );
      },
      async resolveResource(requests) {
        return requests.map((req) => {
          if (req.url === 'virtual:theme.scss') {
            return {id: '\0virtual:theme.scss', idKind: 'virtual'};
          }
          // Template `<link>` hrefs with a URL scheme are ignored (`isStyleUrlResolvable`).
          if (req.url === './link.scss') {
            return {id: '\0virtual:link.scss', idKind: 'virtual'};
          }
          return null;
        });
      },
      async load(requests) {
        return requests.map((req) => {
          if (req.id === '/app/cmp.ts') {
            return {
              code: component(
                'Cmp',
                `styleUrls: ['virtual:theme.scss'], template: '<link rel="stylesheet" href="./link.scss">'`,
              ),
              format: 'ts',
            };
          }
          if (req.id === '\0virtual:theme.scss') return {code: '.theme { color: $c; }'};
          if (req.id === '\0virtual:link.scss') return {code: '.link { color: $c; }'};
          return null;
        });
      },
    };
    const analyzer = await createAnalyzer({
      backend: 'wasm',
      wasmBinding: resolveHostOnlyWasmBinding(),
      host,
      entryPoints: ['/app/cmp.ts'],
    });
    openAnalyzers.push(analyzer);
    const compiler = createHybridCompiler(analyzer, {
      transformStylesheet: (code, context) => {
        calls.push({code, context});
        return {code: code.replace('$c', color)};
      },
    });

    expect(getEmitted(await compiler.compile(), 'cmp.ts')).toContain('red');
    expect(calls).toEqual([
      {
        code: '.theme { color: $c; }',
        context: {
          origin: 'external',
          id: '\0virtual:theme.scss',
          idKind: 'virtual',
          containingFile: '/app/cmp.ts',
          className: 'Cmp',
        },
      },
      {
        code: '.link { color: $c; }',
        context: {
          origin: 'external',
          id: '\0virtual:link.scss',
          idKind: 'virtual',
          containingFile: '/app/cmp.ts',
          className: 'Cmp',
        },
      },
    ]);

    color = 'teal';
    await compiler.invalidateFiles([
      {filePath: '\0virtual:theme.scss', updateType: FileUpdateType.Changed, idKind: 'virtual'},
    ]);
    expect(getEmitted(await compiler.compile(), 'cmp.ts')).toContain('teal');
  });

  it('transforms only the target component in emitHmrUpdateModule', async () => {
    const transformedClasses: string[] = [];
    const {compiler, root} = await createSession(
      {
        'cmp.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-a', styles: ['.a { color: $c; }'], template: ''})
          export class AComponent {}
          @Component({selector: 'app-b', styles: ['.b { color: $c; }'], template: ''})
          export class BComponent {}
        `,
      },
      {
        enableHmr: true,
        transformStylesheet: (code, context) => {
          transformedClasses.push(context.className);
          return {code: code.replace('$c', 'orange')};
        },
      },
    );

    const hmr = await compiler.emitHmrUpdateModule(path.join(root, 'cmp.ts'), 'BComponent');
    expect(transformedClasses).toEqual(['BComponent']);
    expect(hmr).toContain('orange');
  });

  it('invalidates only affected components when a reported dependency changes, returns empty, or is deleted', async () => {
    let tokenColor: string | null = 'red';
    let partialExists = true;
    const callsByClass: string[] = [];
    const partialRef = {current: ''};

    const transformStylesheet: TransformStylesheet = (code, context) => {
      callsByClass.push(context.className);
      if (context.className !== 'AComponent') return {code};
      if (!partialExists) return {code: code.replace('$token', 'fallback')};
      return {
        code: tokenColor === null ? '' : code.replace('$token', tokenColor),
        dependencies: [partialRef.current],
      };
    };

    const {compiler, root} = await createSession(
      {
        'a.component.ts': component('AComponent', `styles: ['.a { color: $token; }']`),
        'b.component.ts': component('BComponent', `styles: ['.b { color: black; }']`),
        '_tokens.scss': '$token: red;',
      },
      {transformStylesheet, incremental: true},
    );
    partialRef.current = path.join(root, '_tokens.scss');
    const invalidate = (updateType: FileUpdateType) =>
      compiler.invalidateFiles([{filePath: partialRef.current, updateType}]);

    expect(getEmitted(await compiler.compile(), 'a.component.ts')).toContain('red');
    expect(callsByClass.sort()).toEqual(['AComponent', 'BComponent']);

    callsByClass.length = 0;
    tokenColor = 'blue';
    await invalidate(FileUpdateType.Changed);
    expect(getEmitted(await compiler.compile(), 'a.component.ts')).toContain('blue');
    expect(callsByClass).toEqual(['AComponent']);

    // Returning `{code: '', dependencies}` still tracks the dependency for subsequent recovery.
    callsByClass.length = 0;
    tokenColor = null;
    await invalidate(FileUpdateType.Changed);
    expect(getEmitted(await compiler.compile(), 'a.component.ts')).not.toContain(
      '.a[_ngcontent-%COMP%]',
    );

    callsByClass.length = 0;
    tokenColor = 'green';
    await invalidate(FileUpdateType.Changed);
    expect(getEmitted(await compiler.compile(), 'a.component.ts')).toContain('green');
    expect(callsByClass).toEqual(['AComponent']);

    callsByClass.length = 0;
    partialExists = false;
    await fs.rm(partialRef.current);
    await invalidate(FileUpdateType.Deleted);
    expect(getEmitted(await compiler.compile(), 'a.component.ts')).toContain('fallback');
    expect(callsByClass).toEqual(['AComponent']);
  });

  const virtualDep = '\0virtual:tokens.scss';
  const invalidationCases: Array<{
    label: string;
    files: Record<string, string>;
    dependencies?: string[];
    invalidate: (root: string) => {filePath: string; idKind?: 'virtual'};
  }> = [
    {
      label: 'styleUrl',
      files: {
        'a.component.ts': component('AComponent', `styleUrls: ['./a.scss']`),
        'a.scss': '.a { color: $token; }',
      },
      invalidate: (root) => ({filePath: path.join(root, 'a.scss')}),
    },
    {
      label: 'templateUrl <style>',
      files: {
        'a.component.ts': component('AComponent', `templateUrl: './a.component.html'`),
        'a.component.html': '<style>.a { color: $token; }</style><p>a</p>',
      },
      invalidate: (root) => ({filePath: path.join(root, 'a.component.html')}),
    },
    {
      label: 'templateUrl <link>',
      files: {
        'a.component.ts': component('AComponent', `templateUrl: './a.component.html'`),
        'a.component.html': '<link rel="stylesheet" href="./a.scss"><p>a</p>',
        'a.scss': '.a { color: $token; }',
      },
      invalidate: (root) => ({filePath: path.join(root, 'a.component.html')}),
    },
    {
      label: 'component inline styles',
      files: {'a.component.ts': component('AComponent', `styles: ['.a { color: $token; }']`)},
      invalidate: (root) => ({filePath: path.join(root, 'a.component.ts')}),
    },
    {
      // Kept on the disk-backed analyzer so `canonicalPaths` filtering of virtual IDs is covered.
      label: 'reported virtual dependency ID',
      files: {'a.component.ts': component('AComponent', `styles: ['.a { color: $token; }']`)},
      dependencies: [virtualDep],
      invalidate: () => ({filePath: virtualDep, idKind: 'virtual'}),
    },
  ];
  for (const spec of invalidationCases) {
    it(`re-runs transformStylesheet on unchanged-text invalidation of ${spec.label}`, async () => {
      let color = 'red';
      const {compiler, root} = await createSession(spec.files, {
        transformStylesheet: (code) => ({
          code: code.replace('$token', color),
          ...(spec.dependencies ? {dependencies: spec.dependencies} : {}),
        }),
      });

      expect(getEmitted(await compiler.compile(), 'a.component.ts')).toContain('red');
      color = 'navy';
      await compiler.invalidateFiles([
        {...spec.invalidate(root), updateType: FileUpdateType.Changed},
      ]);
      expect(getEmitted(await compiler.compile(), 'a.component.ts')).toContain('navy');
    });
  }

  it('reuses the output of a component that is stale only through a dependency', async () => {
    const callsByClass: string[] = [];
    const dirSource = `
      import {Directive, Input} from '@angular/core';
      @Directive({selector: '[dir]'})
      export class Dir { @Input() first = ''; }
    `;
    const {analyzer, compiler, root} = await createSession(
      {
        'dir.ts': dirSource,
        'a.component.ts': component(
          'AComponent',
          `imports: [Dir], styles: ['.a { color: $c; }'], styleUrls: ['./a.scss'], templateUrl: './a.component.html'`,
          {imports: `import {Dir} from './dir';`, body: ` v = 'a'; `},
        ),
        'a.component.html': '<style>.at { color: $c; }</style><div dir [first]="v"></div>',
        'a.scss': '.as { color: $c; }',
      },
      {
        transformStylesheet: (code, context) => {
          callsByClass.push(context.className);
          return {code: code.replace('$c', 'red')};
        },
      },
    );
    const aPath = path.join(root, 'a.component.ts');
    const build = async () => new Map(await compiler.compile());
    const reportedStale: string[] = [];
    const updateFileContent = analyzer.updateFileContent.bind(analyzer);
    analyzer.updateFileContent = async (updates) => {
      const stale = await updateFileContent(updates);
      reportedStale.push(...stale);
      return stale;
    };

    const first = await build();
    expect(callsByClass).toEqual(['AComponent', 'AComponent', 'AComponent']);

    // Appending after `Dir` leaves its spans and `AComponent`'s metadata unchanged.
    callsByClass.length = 0;
    await compiler.updateFileContent([
      {filePath: path.join(root, 'dir.ts'), content: `${dirSource}\nexport const UNRELATED = 1;\n`},
    ]);
    expect(reportedStale).toContain(aPath);
    const second = await build();
    expect(callsByClass).toEqual([]);
    expect(second.get(aPath)).toBe(first.get(aPath));

    // A public API change still reprocesses (and re-transforms) the importing component.
    await compiler.updateFileContent([
      {
        filePath: path.join(root, 'dir.ts'),
        content: dirSource.replace(`@Input() first = '';`, `@Input() second = '';`),
      },
    ]);
    const third = await build();
    expect(callsByClass).toContain('AComponent');
    expect(third.get(aPath)).not.toBe(first.get(aPath));
  });

  it('reports which stylesheet failed when transformStylesheet throws or rejects', async () => {
    const {compiler, root} = await createSession(
      {
        'a.component.ts': component('AComponent', `styles: ['.a {}']`),
        'b.component.ts': component('BComponent', `styleUrls: ['./b.scss']`),
        'b.scss': '.b {}',
        'c.component.ts': component('CComponent', `styles: ['.c {}']`),
      },
      {
        transformStylesheet: (code, context) => {
          if (context.className === 'AComponent') throw new Error('bad sass');
          if (context.className === 'BComponent') {
            return Promise.resolve().then(() => {
              throw new Error('missing partial');
            });
          }
          return {code};
        },
      },
    );
    const aPath = path.join(root, 'a.component.ts');
    const bPath = path.join(root, 'b.component.ts');

    const outputs = await compiler.compile();
    expect(compiler.currentProcessErrors.get(aPath)).toBe(
      `Failed to transform @Component.styles[0] for 'AComponent': bad sass`,
    );
    expect(compiler.currentProcessErrors.get(bPath)).toBe(
      `Failed to transform stylesheet '${path.join(root, 'b.scss')}' for 'BComponent': missing partial`,
    );
    expect(outputs.has(aPath)).toBeFalse();
    expect(outputs.has(bPath)).toBeFalse();
    expect(getEmitted(outputs, 'c.component.ts')).toContain('.c[_ngcontent-%COMP%]');
  });

  it('re-runs transforms without dependencies and retries failed transforms on clearResolutionCache', async () => {
    let color = 'red';
    let packageInstalled = false;
    const {compiler, root} = await createSession(
      {
        'a.component.ts': component(
          'AComponent',
          `styles: ['.a { color: $token; }'], template: '<link rel="stylesheet" href="./a.scss"><p>a</p>'`,
        ),
        'a.scss': '.lnk { color: $token; }',
        'b.component.ts': component('BComponent', `styles: ['.b { color: $token; }']`),
      },
      {
        transformStylesheet: (code, context) => {
          if (context.className === 'BComponent' && !packageInstalled) {
            throw new Error("Can't find stylesheet to import.");
          }
          return {code: code.replace('$token', color)};
        },
      },
    );
    const bPath = path.join(root, 'b.component.ts');

    let outputs = await compiler.compile();
    const initialA = getEmitted(outputs, 'a.component.ts');
    expect(initialA).toContain('.a[_ngcontent-%COMP%]');
    expect(initialA).toContain('.lnk[_ngcontent-%COMP%]');
    expect(initialA).toContain('red');
    expect(outputs.has(bPath)).toBeFalse();
    expect(compiler.currentProcessErrors.get(bPath)).toContain("Can't find stylesheet to import.");

    color = 'navy';
    packageInstalled = true;
    await compiler.clearResolutionCache();
    outputs = await compiler.compile();
    const updatedA = getEmitted(outputs, 'a.component.ts');
    expect(updatedA).toContain('navy');
    expect(updatedA).not.toContain('red');
    expect(getEmitted(outputs, 'b.component.ts')).toContain('navy');
    expect(compiler.currentProcessErrors.has(bPath)).toBeFalse();
  });
});
