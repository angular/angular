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

async function createSession(
  testName: string,
  files: Record<string, string>,
  options: Omit<HybridCompilerOptions, 'rootDir'> = {},
) {
  const tmpBase = process.env['TEST_TMPDIR'] || path.resolve(process.cwd(), '.tmp');
  const rawRoot = path.resolve(tmpBase, 'transform_stylesheet', testName);
  await fs.rm(rawRoot, {recursive: true, force: true});
  await fs.mkdir(rawRoot, {recursive: true});
  const root = await fs.realpath(rawRoot);
  for (const [name, content] of Object.entries(files)) {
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
  const compiler = new HybridCompiler(analyzer, {
    optimize: options.optimize ?? true,
    rootDir: root,
    ...options,
  });
  return {analyzer, compiler, root};
}

function getEmitted(
  outputs: ReadonlyMap<string, {magicString: {toString(): string}}>,
  fileName: string,
): string {
  for (const [filePath, processed] of outputs) {
    if (path.basename(filePath) === fileName) {
      return processed.magicString.toString();
    }
  }
  throw new Error(`Expected emitted output for ${fileName}`);
}

describe('HybridCompiler transformStylesheet', () => {
  it('transforms component, template, and external styles with accurate context and encapsulation', async () => {
    const calls: RecordedCall[] = [];
    const {analyzer, compiler, root} = await createSession(
      'all_origins',
      {
        'tsconfig.json': JSON.stringify({compilerOptions: {}, files: ['app.component.ts']}),
        'app.component.ts': `
          import {Component} from '@angular/core';
          @Component({
            selector: 'app-root',
            templateUrl: './app.component.html',
            styleUrls: ['./ext.scss'],
            styles: ['.c0 { color: $a; }', '.c1 { color: $b; }'],
          })
          export class AppComponent {}
        `,
        'app.component.html': `
          <link rel="stylesheet" href="./linked.scss">
          <style>.t0 { color: $c; }</style>
          <p>hello</p>
          <style>.t1 { color: $d; }</style>
        `,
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

    try {
      const outputs = await compiler.compile();
      const emitted = getEmitted(outputs, 'app.component.ts');
      const cmpPath = path.join(root, 'app.component.ts');
      const tplPath = path.join(root, 'app.component.html');
      const extPath = path.join(root, 'ext.scss');
      const lnkPath = path.join(root, 'linked.scss');

      expect(calls).toEqual([
        {
          code: '.ext { color: $e; }',
          context: {
            origin: 'external',
            id: extPath,
            idKind: 'path',
            containingFile: cmpPath,
            className: 'AppComponent',
          },
        },
        {
          code: '.lnk { color: $f; }',
          context: {
            origin: 'external',
            id: lnkPath,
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
          context: {
            origin: 'template',
            containingFile: tplPath,
            className: 'AppComponent',
            index: 0,
          },
        },
        {
          code: '.t1 { color: $d; }',
          context: {
            origin: 'template',
            containingFile: tplPath,
            className: 'AppComponent',
            index: 1,
          },
        },
      ]);

      // Transformed CSS is encapsulated and emitted in Angular's precedence order:
      // styleUrls -> <link> -> @Component.styles -> <style>.
      const positions = [
        emitted.indexOf('.ext[_ngcontent-%COMP%]'),
        emitted.indexOf('.lnk[_ngcontent-%COMP%]'),
        emitted.indexOf('.c0[_ngcontent-%COMP%]'),
        emitted.indexOf('.c1[_ngcontent-%COMP%]'),
        emitted.indexOf('.t0[_ngcontent-%COMP%]'),
        emitted.indexOf('.t1[_ngcontent-%COMP%]'),
      ];
      for (const pos of positions) {
        expect(pos).toBeGreaterThan(-1);
      }
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
      expect(emitted).toContain('var(--e)');
      expect(emitted).toContain('var(--f)');
      expect(emitted).toContain('var(--a)');
      expect(emitted).toContain('var(--d)');
      expect(emitted).not.toContain('$a');
    } finally {
      analyzer.close();
    }
  });

  it('distinguishes inline-template <style> from @Component.styles and keeps indices per class', async () => {
    const calls: RecordedCall[] = [];
    const {analyzer, compiler, root} = await createSession(
      'inline_template_and_multi_class',
      {
        'tsconfig.json': JSON.stringify({compilerOptions: {}, files: ['multi.ts']}),
        'multi.ts': `
          import {Component} from '@angular/core';
          @Component({
            selector: 'app-one',
            styles: ['.one-c {}'],
            template: '<style>.one-t {}</style><p>1</p>',
          })
          export class OneComponent {}

          @Component({
            selector: 'app-two',
            styles: ['.two-c {}'],
            template: '<style>.two-t {}</style><p>2</p>',
          })
          export class TwoComponent {}
        `,
      },
      {
        transformStylesheet: (code, context) => {
          calls.push({code, context});
          return null;
        },
      },
    );

    try {
      const outputs = await compiler.compile();
      const cmpPath = path.join(root, 'multi.ts');
      expect(calls).toEqual([
        {
          code: '.one-c {}',
          context: {
            origin: 'component',
            containingFile: cmpPath,
            className: 'OneComponent',
            index: 0,
          },
        },
        {
          code: '.one-t {}',
          context: {
            origin: 'template',
            containingFile: cmpPath,
            className: 'OneComponent',
            index: 0,
          },
        },
        {
          code: '.two-c {}',
          context: {
            origin: 'component',
            containingFile: cmpPath,
            className: 'TwoComponent',
            index: 0,
          },
        },
        {
          code: '.two-t {}',
          context: {
            origin: 'template',
            containingFile: cmpPath,
            className: 'TwoComponent',
            index: 0,
          },
        },
      ]);
      // Returning `null` preserves original styles unchanged.
      const emitted = getEmitted(outputs, 'multi.ts');
      expect(emitted).toContain('.one-c[_ngcontent-%COMP%]');
      expect(emitted).toContain('.two-t[_ngcontent-%COMP%]');
    } finally {
      analyzer.close();
    }
  });

  it('treats null as passthrough and {code: ""} as an empty stylesheet', async () => {
    const {analyzer, compiler} = await createSession(
      'null_and_empty',
      {
        'tsconfig.json': JSON.stringify({compilerOptions: {}, files: ['cmp.ts']}),
        'cmp.ts': `
          import {Component} from '@angular/core';
          @Component({
            selector: 'app-cmp',
            styles: ['.keep { color: red; }', '.drop { color: blue; }'],
            template: '<p>x</p>',
          })
          export class Cmp {}
        `,
      },
      {
        transformStylesheet: (_code, context) => {
          if (context.origin === 'component' && context.index === 0) {
            return null;
          }
          return {code: ''};
        },
      },
    );

    try {
      const outputs = await compiler.compile();
      const emitted = getEmitted(outputs, 'cmp.ts');
      expect(emitted).toContain('.keep[_ngcontent-%COMP%]');
      expect(emitted).not.toContain('.drop');
    } finally {
      analyzer.close();
    }
  });

  it('skips external styles when externalRuntimeStyles is enabled while transforming inline styles', async () => {
    const origins: StylesheetTransformContext[] = [];
    const {analyzer, compiler, root} = await createSession(
      'external_runtime_styles',
      {
        'tsconfig.json': JSON.stringify({compilerOptions: {}, files: ['cmp.ts']}),
        'cmp.ts': `
          import {Component} from '@angular/core';
          @Component({
            selector: 'app-cmp',
            styleUrls: ['./ext.scss'],
            styles: ['.inline { color: $x; }'],
            template: '<link rel="stylesheet" href="./lnk.scss"><style>.tpl { color: $y; }</style>',
          })
          export class Cmp {}
        `,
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

    try {
      const outputs = await compiler.compile();
      const cmpPath = path.join(root, 'cmp.ts');
      expect(origins).toEqual([
        {origin: 'component', containingFile: cmpPath, className: 'Cmp', index: 0},
        {origin: 'template', containingFile: cmpPath, className: 'Cmp', index: 0},
      ]);
      const emitted = getEmitted(outputs, 'cmp.ts');
      expect(emitted).toContain('color: green');
      expect(emitted).not.toContain('.ext');
      expect(emitted).not.toContain('.lnk');
    } finally {
      analyzer.close();
    }
  });

  it('keeps styleUrls aligned with stylesFromUrls when an earlier styleUrl is missing', async () => {
    const calls: RecordedCall[] = [];
    const {analyzer, compiler, root} = await createSession(
      'missing_style_url_alignment',
      {
        'tsconfig.json': JSON.stringify({compilerOptions: {}, files: ['cmp.ts']}),
        'cmp.ts': `
          import {Component} from '@angular/core';
          @Component({
            selector: 'app-cmp',
            styleUrls: ['./missing.scss', './real.scss'],
            template: '<p>x</p>',
          })
          export class Cmp {}
        `,
        'real.scss': '.real { color: $c; }',
      },
      {
        transformStylesheet: (code, context) => {
          calls.push({code, context});
          return {code: code.replace('$c', 'purple')};
        },
      },
    );

    try {
      const outputs = await compiler.compile();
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
      expect(getEmitted(outputs, 'cmp.ts')).toContain('purple');
    } finally {
      analyzer.close();
    }
  });

  it('reports idKind: "virtual" for virtual AnalyzerHost stylesheets on the host-only wasm build', async () => {
    const calls: RecordedCall[] = [];
    const host: AnalyzerHost = {
      async resolve(requests) {
        return requests.map((req) => {
          if (req.specifier === '@angular/core') {
            return {
              id: '\0angular-core.d.ts',
              idKind: 'virtual',
              format: 'dts',
              external: true,
              code: 'export declare function Component(opts: any): any;',
            };
          }
          return null;
        });
      },
      async resolveResource(requests) {
        return requests.map((req) => {
          if (req.url === 'virtual:theme.scss') {
            return {id: '\0virtual:theme.scss', idKind: 'virtual'};
          }
          // Template `<link>` hrefs with a URL scheme are ignored (`isStyleUrlResolvable`), so the
          // linked stylesheet uses a relative URL the host maps to a virtual ID.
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
              code: `
                import {Component} from '@angular/core';
                @Component({
                  selector: 'app-cmp',
                  styleUrls: ['virtual:theme.scss'],
                  template: '<link rel="stylesheet" href="./link.scss">',
                })
                export class Cmp {}
              `,
              format: 'ts',
            };
          }
          if (req.id === '\0virtual:theme.scss') {
            return {code: '.theme { color: $t; }'};
          }
          if (req.id === '\0virtual:link.scss') {
            return {code: '.link { color: $l; }'};
          }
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
    const compiler = createHybridCompiler(analyzer, {
      transformStylesheet: (code, context) => {
        calls.push({code, context});
        return {code: code.replace(/\$([tl])/g, 'teal')};
      },
    });

    try {
      const outputs = await compiler.compile();
      expect(calls).toEqual([
        {
          code: '.theme { color: $t; }',
          context: {
            origin: 'external',
            id: '\0virtual:theme.scss',
            idKind: 'virtual',
            containingFile: '/app/cmp.ts',
            className: 'Cmp',
          },
        },
        {
          code: '.link { color: $l; }',
          context: {
            origin: 'external',
            id: '\0virtual:link.scss',
            idKind: 'virtual',
            containingFile: '/app/cmp.ts',
            className: 'Cmp',
          },
        },
      ]);
      expect(getEmitted(outputs, 'cmp.ts')).toContain('teal');
    } finally {
      analyzer.close();
    }
  });

  it('transforms only the target component in emitHmrUpdateModule', async () => {
    const transformedClasses: string[] = [];
    const {analyzer, compiler, root} = await createSession(
      'hmr_target',
      {
        'tsconfig.json': JSON.stringify({compilerOptions: {}, files: ['cmp.ts']}),
        'cmp.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-a', styles: ['.a { color: $c; }'], template: '<p>a</p>'})
          export class AComponent {}
          @Component({selector: 'app-b', styles: ['.b { color: $c; }'], template: '<p>b</p>'})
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

    try {
      const hmr = await compiler.emitHmrUpdateModule(path.join(root, 'cmp.ts'), 'BComponent');
      expect(transformedClasses).toEqual(['BComponent']);
      expect(hmr).toContain('orange');
    } finally {
      analyzer.close();
    }
  });

  it('invalidates only affected components when a reported dependency changes, including after {code: ""}', async () => {
    let tokenColor = 'red';
    let failA = false;
    const callsByClass: string[] = [];
    const partialRef = {current: ''};

    const transformStylesheet: TransformStylesheet = (code, context) => {
      callsByClass.push(context.className);
      if (context.className === 'AComponent') {
        if (failA) {
          return {code: '', dependencies: [partialRef.current]};
        }
        return {code: code.replace('$token', tokenColor), dependencies: [partialRef.current]};
      }
      return {code};
    };

    const {analyzer, compiler, root} = await createSession(
      'dependency_invalidation',
      {
        'tsconfig.json': JSON.stringify({
          compilerOptions: {},
          files: ['a.component.ts', 'b.component.ts'],
        }),
        'a.component.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-a', styles: ['.a { color: $token; }'], template: '<p>a</p>'})
          export class AComponent {}
        `,
        'b.component.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-b', styles: ['.b { color: black; }'], template: '<p>b</p>'})
          export class BComponent {}
        `,
        '_tokens.scss': '$token: red;',
      },
      {transformStylesheet, incremental: true},
    );
    partialRef.current = path.join(root, '_tokens.scss');

    try {
      let outputs = await compiler.compile();
      expect(getEmitted(outputs, 'a.component.ts')).toContain('red');
      expect(callsByClass.sort()).toEqual(['AComponent', 'BComponent']);

      // Updating the reported partial re-transforms only AComponent, not BComponent.
      callsByClass.length = 0;
      tokenColor = 'blue';
      await compiler.invalidateFiles([
        {filePath: partialRef.current, updateType: FileUpdateType.Changed},
      ]);
      outputs = await compiler.compile();
      expect(callsByClass).toEqual(['AComponent']);
      expect(getEmitted(outputs, 'a.component.ts')).toContain('blue');

      // Returning `{code: '', dependencies}` still tracks the dependency for subsequent recovery.
      callsByClass.length = 0;
      failA = true;
      await compiler.invalidateFiles([
        {filePath: partialRef.current, updateType: FileUpdateType.Changed},
      ]);
      outputs = await compiler.compile();
      expect(getEmitted(outputs, 'a.component.ts')).not.toContain('.a[_ngcontent-%COMP%]');

      callsByClass.length = 0;
      failA = false;
      tokenColor = 'green';
      await compiler.invalidateFiles([
        {filePath: partialRef.current, updateType: FileUpdateType.Changed},
      ]);
      outputs = await compiler.compile();
      expect(callsByClass).toEqual(['AComponent']);
      expect(getEmitted(outputs, 'a.component.ts')).toContain('green');
    } finally {
      analyzer.close();
    }
  });

  it('re-runs transformStylesheet when a styleUrl is invalidated without changing its raw text', async () => {
    let color = 'red';
    const {analyzer, compiler, root} = await createSession(
      'style_url_invalidation_without_deps',
      {
        'tsconfig.json': JSON.stringify({compilerOptions: {}, files: ['a.component.ts']}),
        'a.component.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-a', styleUrls: ['./a.scss'], template: '<p>a</p>'})
          export class AComponent {}
        `,
        'a.scss': '.a { color: $token; }',
      },
      {
        incremental: true,
        transformStylesheet: (code) => ({code: code.replace('$token', color)}),
      },
    );

    try {
      let outputs = await compiler.compile();
      expect(getEmitted(outputs, 'a.component.ts')).toContain('red');

      // Caller invalidates `a.scss` directly without returning `dependencies` (e.g. a transitive
      // Sass partial changed outside the preprocessor) while `a.scss` itself is unchanged on disk.
      color = 'navy';
      await compiler.invalidateFiles([
        {filePath: path.join(root, 'a.scss'), updateType: FileUpdateType.Changed},
      ]);
      outputs = await compiler.compile();
      expect(getEmitted(outputs, 'a.component.ts')).toContain('navy');
    } finally {
      analyzer.close();
    }
  });

  it('reuses the output of components that are stale only through a dependency', async () => {
    const callsByClass: string[] = [];
    const dirSource = `
      import {Directive, Input} from '@angular/core';
      @Directive({selector: '[dir]'})
      export class Dir {
        @Input() first = '';
      }
    `;
    const {analyzer, compiler, root} = await createSession(
      'dependency_stale_reuse',
      {
        'tsconfig.json': JSON.stringify({
          compilerOptions: {},
          files: ['a.component.ts', 'b.component.ts', 'dir.ts'],
        }),
        'dir.ts': dirSource,
        'a.component.ts': `
          import {Component} from '@angular/core';
          import {Dir} from './dir';
          @Component({
            selector: 'app-a',
            imports: [Dir],
            styles: ['.a { color: $c; }'],
            template: '<div dir [first]="v"></div>',
          })
          export class AComponent {
            v = 'a';
          }
        `,
        'b.component.ts': `
          import {Component} from '@angular/core';
          import {Dir} from './dir';
          @Component({
            selector: 'app-b',
            imports: [Dir],
            styleUrls: ['./b.scss'],
            templateUrl: './b.component.html',
          })
          export class BComponent {}
        `,
        'b.component.html': '<style>.bt { color: $c; }</style><p dir>b</p>',
        'b.scss': '.b { color: $c; }',
      },
      {
        transformStylesheet: (code, context) => {
          callsByClass.push(context.className);
          return {code: code.replace('$c', 'red')};
        },
      },
    );
    const aPath = path.join(root, 'a.component.ts');
    const bPath = path.join(root, 'b.component.ts');
    // `compile()` returns the same live map every time, so each build is snapshotted.
    const build = async () => new Map(await compiler.compile());
    // Records which files the analyzer reports as stale for each update.
    const reportedStale: string[] = [];
    const updateFileContent = analyzer.updateFileContent.bind(analyzer);
    analyzer.updateFileContent = async (updates) => {
      const stale = await updateFileContent(updates);
      reportedStale.push(...stale);
      return stale;
    };

    try {
      const first = await build();
      expect(callsByClass.sort()).toEqual(['AComponent', 'BComponent', 'BComponent']);

      // A declaration appended after `Dir` leaves every span inside it, and so both importers'
      // metadata, unchanged. The analyzer still reports both importers as stale.
      callsByClass.length = 0;
      await compiler.updateFileContent([
        {
          filePath: path.join(root, 'dir.ts'),
          content: `${dirSource}\nexport const UNRELATED = 1;\n`,
        },
      ]);
      expect(reportedStale).toEqual(jasmine.arrayContaining([aPath, bPath]));
      const second = await build();
      expect(callsByClass).toEqual([]);
      expect(second.get(aPath)).toBe(first.get(aPath));
      expect(second.get(bPath)).toBe(first.get(bPath));

      // A public API change still reprocesses (and re-transforms) the component that binds it.
      await compiler.updateFileContent([
        {
          filePath: path.join(root, 'dir.ts'),
          content: dirSource.replace(`@Input() first = '';`, `@Input() second = '';`),
        },
      ]);
      const third = await build();
      expect(callsByClass).toContain('AComponent');
      expect(third.get(aPath)).not.toBe(first.get(aPath));
    } finally {
      analyzer.close();
    }
  });

  it('re-runs transformStylesheet for template <style> blocks when the templateUrl is invalidated without changing its raw text', async () => {
    let color = 'red';
    const {analyzer, compiler, root} = await createSession(
      'template_url_invalidation_without_deps',
      {
        'tsconfig.json': JSON.stringify({compilerOptions: {}, files: ['a.component.ts']}),
        'a.component.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-a', templateUrl: './a.component.html'})
          export class AComponent {}
        `,
        'a.component.html': '<style>.a { color: $token; }</style><p>a</p>',
      },
      {transformStylesheet: (code) => ({code: code.replace('$token', color)})},
    );

    try {
      let outputs = await compiler.compile();
      expect(getEmitted(outputs, 'a.component.ts')).toContain('red');

      color = 'navy';
      await compiler.invalidateFiles([
        {filePath: path.join(root, 'a.component.html'), updateType: FileUpdateType.Changed},
      ]);
      outputs = await compiler.compile();
      expect(getEmitted(outputs, 'a.component.ts')).toContain('navy');
    } finally {
      analyzer.close();
    }
  });

  it('re-runs transformStylesheet for template <link> stylesheets when the templateUrl is invalidated without changing its raw text', async () => {
    let color = 'red';
    const {analyzer, compiler, root} = await createSession(
      'template_url_link_invalidation_without_deps',
      {
        'tsconfig.json': JSON.stringify({compilerOptions: {}, files: ['a.component.ts']}),
        'a.component.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-a', templateUrl: './a.component.html'})
          export class AComponent {}
        `,
        'a.component.html': '<link rel="stylesheet" href="./a.scss"><p>a</p>',
        'a.scss': '.a { color: $token; }',
      },
      {transformStylesheet: (code) => ({code: code.replace('$token', color)})},
    );

    try {
      let outputs = await compiler.compile();
      expect(getEmitted(outputs, 'a.component.ts')).toContain('red');

      color = 'navy';
      await compiler.invalidateFiles([
        {filePath: path.join(root, 'a.component.html'), updateType: FileUpdateType.Changed},
      ]);
      outputs = await compiler.compile();
      expect(getEmitted(outputs, 'a.component.ts')).toContain('navy');
    } finally {
      analyzer.close();
    }
  });

  it('re-runs transformStylesheet for inline styles when the component file is invalidated without changing its raw text', async () => {
    let color = 'red';
    const {analyzer, compiler, root} = await createSession(
      'component_invalidation_without_deps',
      {
        'tsconfig.json': JSON.stringify({compilerOptions: {}, files: ['a.component.ts']}),
        'a.component.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-a', styles: ['.a { color: $token; }'], template: '<p>a</p>'})
          export class AComponent {}
        `,
      },
      {transformStylesheet: (code) => ({code: code.replace('$token', color)})},
    );

    try {
      let outputs = await compiler.compile();
      expect(getEmitted(outputs, 'a.component.ts')).toContain('red');

      color = 'navy';
      await compiler.invalidateFiles([
        {filePath: path.join(root, 'a.component.ts'), updateType: FileUpdateType.Changed},
      ]);
      outputs = await compiler.compile();
      expect(getEmitted(outputs, 'a.component.ts')).toContain('navy');
    } finally {
      analyzer.close();
    }
  });

  it('keeps reported virtual dependency IDs as given so invalidating them re-runs the transform', async () => {
    let color = 'red';
    const virtualDep = '\0virtual:tokens.scss';
    const {analyzer, compiler} = await createSession(
      'virtual_reported_dependency',
      {
        'tsconfig.json': JSON.stringify({compilerOptions: {}, files: ['a.component.ts']}),
        'a.component.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-a', styles: ['.a { color: $token; }'], template: '<p>a</p>'})
          export class AComponent {}
        `,
      },
      {
        transformStylesheet: (code) => ({
          code: code.replace('$token', color),
          dependencies: [virtualDep],
        }),
      },
    );

    try {
      let outputs = await compiler.compile();
      expect(getEmitted(outputs, 'a.component.ts')).toContain('red');

      color = 'navy';
      await compiler.invalidateFiles([
        {filePath: virtualDep, updateType: FileUpdateType.Changed, idKind: 'virtual'},
      ]);
      outputs = await compiler.compile();
      expect(getEmitted(outputs, 'a.component.ts')).toContain('navy');
    } finally {
      analyzer.close();
    }
  });

  it('reports which stylesheet failed when transformStylesheet throws or rejects', async () => {
    const {analyzer, compiler, root} = await createSession(
      'transform_errors',
      {
        'tsconfig.json': JSON.stringify({
          compilerOptions: {},
          files: ['a.component.ts', 'b.component.ts', 'c.component.ts'],
        }),
        'a.component.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-a', styles: ['.a {}'], template: '<p>a</p>'})
          export class AComponent {}
        `,
        'b.component.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-b', styleUrls: ['./b.scss'], template: '<p>b</p>'})
          export class BComponent {}
        `,
        'b.scss': '.b {}',
        'c.component.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-c', styles: ['.c {}'], template: '<p>c</p>'})
          export class CComponent {}
        `,
      },
      {
        transformStylesheet: (code, context) => {
          if (context.className === 'AComponent') {
            throw new Error('bad sass');
          }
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

    try {
      const outputs = await compiler.compile();
      expect(compiler.currentProcessErrors.get(aPath)).toBe(
        `Failed to transform @Component.styles[0] for 'AComponent': bad sass`,
      );
      expect(compiler.currentProcessErrors.get(bPath)).toBe(
        `Failed to transform stylesheet '${path.join(root, 'b.scss')}' for 'BComponent': ` +
          `missing partial`,
      );
      expect(outputs.has(aPath)).toBeFalse();
      expect(outputs.has(bPath)).toBeFalse();
      // Other files still compile.
      expect(getEmitted(outputs, 'c.component.ts')).toContain('.c[_ngcontent-%COMP%]');
    } finally {
      analyzer.close();
    }
  });

  it('re-runs transformStylesheet when a reported dependency is deleted', async () => {
    let partialExists = true;
    const partial = {path: ''};
    const {analyzer, compiler, root} = await createSession(
      'deleted_dependency',
      {
        'tsconfig.json': JSON.stringify({compilerOptions: {}, files: ['a.component.ts']}),
        'a.component.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-a', styles: ['.a { color: $token; }'], template: '<p>a</p>'})
          export class AComponent {}
        `,
        '_tokens.scss': '$token: red;',
      },
      {
        transformStylesheet: (code) =>
          partialExists
            ? {code: code.replace('$token', 'red'), dependencies: [partial.path]}
            : {code: code.replace('$token', 'fallback')},
      },
    );
    partial.path = path.join(root, '_tokens.scss');

    try {
      let outputs = await compiler.compile();
      expect(getEmitted(outputs, 'a.component.ts')).toContain('red');

      partialExists = false;
      await fs.rm(partial.path);
      await compiler.invalidateFiles([
        {filePath: partial.path, updateType: FileUpdateType.Deleted},
      ]);
      outputs = await compiler.compile();
      expect(getEmitted(outputs, 'a.component.ts')).toContain('fallback');
    } finally {
      analyzer.close();
    }
  });

  it('re-runs transformStylesheet for inline and template <link> styles without reported dependencies on clearResolutionCache', async () => {
    let color = 'red';
    const {analyzer, compiler} = await createSession(
      'clear_resolution_cache_without_deps',
      {
        'tsconfig.json': JSON.stringify({
          compilerOptions: {},
          files: ['a.component.ts', 'b.component.ts'],
        }),
        'a.component.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-a', styles: ['.a { color: $token; }'], template: '<p>a</p>'})
          export class AComponent {}
        `,
        'b.component.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-b', template: '<link rel="stylesheet" href="./b.scss"><p>b</p>'})
          export class BComponent {}
        `,
        'b.scss': '.b { color: $token; }',
      },
      {transformStylesheet: (code) => ({code: code.replace('$token', color)})},
    );

    try {
      let outputs = await compiler.compile();
      expect(getEmitted(outputs, 'a.component.ts')).toContain('red');
      expect(getEmitted(outputs, 'b.component.ts')).toContain('red');

      color = 'navy';
      await compiler.clearResolutionCache();
      outputs = await compiler.compile();
      expect(getEmitted(outputs, 'a.component.ts')).toContain('navy');
      expect(getEmitted(outputs, 'b.component.ts')).toContain('navy');
    } finally {
      analyzer.close();
    }
  });

  it('retries files whose transformStylesheet failed on clearResolutionCache', async () => {
    let packageInstalled = false;
    const {analyzer, compiler, root} = await createSession(
      'clear_resolution_cache_retries_failures',
      {
        'tsconfig.json': JSON.stringify({compilerOptions: {}, files: ['a.component.ts']}),
        'a.component.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-a', styles: ['.a { color: $token; }'], template: '<p>a</p>'})
          export class AComponent {}
        `,
      },
      {
        transformStylesheet: (code) => {
          if (!packageInstalled) {
            throw new Error("Can't find stylesheet to import.");
          }
          return {code: code.replace('$token', 'navy')};
        },
      },
    );
    const aPath = path.join(root, 'a.component.ts');

    try {
      let outputs = await compiler.compile();
      expect(outputs.has(aPath)).toBeFalse();
      expect(compiler.currentProcessErrors.get(aPath)).toContain(
        "Can't find stylesheet to import.",
      );

      // E.g. the missing Sass package was installed; nothing in the program changed.
      packageInstalled = true;
      await compiler.clearResolutionCache();
      outputs = await compiler.compile();
      expect(getEmitted(outputs, 'a.component.ts')).toContain('navy');
      expect(compiler.currentProcessErrors.has(aPath)).toBeFalse();
    } finally {
      analyzer.close();
    }
  });

  it('re-runs transformStylesheet when a virtual styleUrl is invalidated on the host-only wasm build', async () => {
    let color = 'red';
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
        return requests.map((req) =>
          req.url === 'virtual:theme.scss' ? {id: '\0virtual:theme.scss', idKind: 'virtual'} : null,
        );
      },
      async load(requests) {
        return requests.map((req) => {
          if (req.id === '/app/cmp.ts') {
            return {
              code: `
                import {Component} from '@angular/core';
                @Component({selector: 'app-cmp', styleUrls: ['virtual:theme.scss'], template: '<p>x</p>'})
                export class Cmp {}
              `,
              format: 'ts',
            };
          }
          if (req.id === '\0virtual:theme.scss') {
            return {code: '.theme { color: $t; }'};
          }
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
    const compiler = createHybridCompiler(analyzer, {
      transformStylesheet: (code) => ({code: code.replace('$t', color)}),
    });

    try {
      let outputs = await compiler.compile();
      expect(getEmitted(outputs, 'cmp.ts')).toContain('red');

      color = 'teal';
      await compiler.invalidateFiles([
        {filePath: '\0virtual:theme.scss', updateType: FileUpdateType.Changed, idKind: 'virtual'},
      ]);
      outputs = await compiler.compile();
      expect(getEmitted(outputs, 'cmp.ts')).toContain('teal');
    } finally {
      analyzer.close();
    }
  });
});
