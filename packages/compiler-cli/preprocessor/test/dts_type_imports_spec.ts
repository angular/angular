/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as fsSync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import ts from 'typescript';

import {resolveFixtureNodeModules, runPipeline, TestFile} from './utils.js';

interface TscEmitResult {
  readonly diagnostics: string[];
  readonly jsFiles: Map<string, string>;
  readonly dtsFiles: Map<string, string>;
}

function normalizeWs(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function makeTsconfig(
  fileNames: string[],
  compilerOptions: Record<string, unknown> = {},
  angularCompilerOptions: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    compilerOptions: {
      target: 'es2022',
      module: 'esnext',
      moduleResolution: 'bundler',
      declaration: true,
      verbatimModuleSyntax: true,
      experimentalDecorators: true,
      strict: true,
      ...compilerOptions,
    },
    files: fileNames.map((f) => (f.startsWith('/') ? f.slice(1) : f)),
    angularCompilerOptions,
  });
}

function makePrefixTsconfig(
  fileNames: string[],
  extraPaths: Record<string, string[]> = {},
  compilerOptions: Record<string, unknown> = {},
  extraAngularCompilerOptions: Record<string, unknown> = {},
): string {
  return makeTsconfig(
    fileNames,
    {
      baseUrl: '.',
      paths: {
        'google3/*': ['*'],
        ...extraPaths,
      },
      rootDirs: ['.'],
      ...compilerOptions,
    },
    {
      workspaceName: 'google3',
      _useHostForImportGeneration: true,
      ...extraAngularCompilerOptions,
    },
  );
}

async function runPreprocessAndTsc(
  sourceFiles: TestFile[],
  options: {
    optimize?: boolean;
    rootFiles?: string[];
  } = {},
): Promise<{preprocessed: Map<string, string>; tsc: TscEmitResult}> {
  const outputs = await runPipeline(sourceFiles, {
    optimize: options.optimize ?? true,
    format: true,
  });

  const preprocessed = new Map<string, string>();
  for (const out of outputs) {
    preprocessed.set(out.path, out.content);
  }
  expect(preprocessed.get('/tsconfig.ngdiag.json')).toBeUndefined();

  const tscResult = emitWithTsc(sourceFiles, preprocessed, options.rootFiles);
  return {preprocessed, tsc: tscResult};
}

/**
 * Materializes the input fixture overlaid with preprocessed `/out/` `.ts` files into a temp
 * directory, runs real TypeScript (`tsc`) with `declaration: true` and `verbatimModuleSyntax: true`,
 * and returns all diagnostics plus emitted `.js` and `.d.ts` files (keyed by project-relative path).
 */
function emitWithTsc(
  inputFiles: ReadonlyArray<TestFile>,
  preprocessed: Map<string, string>,
  explicitRootFiles?: string[],
): TscEmitResult {
  const nodeModules = resolveFixtureNodeModules();
  const tmpRoot = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ngp-dts-type-imports-'));
  try {
    const projectRoot = path.join(tmpRoot, 'project');
    fsSync.mkdirSync(projectRoot, {recursive: true});
    // Place @angular/* in parent node_modules so fixture-local /node_modules/* packages can coexist
    // cleanly without colliding with the symlink.
    fsSync.symlinkSync(nodeModules, path.join(tmpRoot, 'node_modules'), 'dir');

    const rootPaths = new Set<string>();
    for (const input of inputFiles) {
      const rel = input.path.replace(/^\//, '');
      const diskPath = path.join(projectRoot, rel);
      fsSync.mkdirSync(path.dirname(diskPath), {recursive: true});
      fsSync.writeFileSync(diskPath, input.content);
      if (rel.endsWith('.ts') && !rel.startsWith('node_modules/')) {
        rootPaths.add(rel);
      }
    }

    for (const [virtualPath, content] of preprocessed) {
      if (!virtualPath.startsWith('/out/') || !virtualPath.endsWith('.ts')) continue;
      if (virtualPath.endsWith('.ngtypecheck.ts')) continue;
      const rel = virtualPath.slice('/out/'.length);
      const diskPath = path.join(projectRoot, rel);
      fsSync.mkdirSync(path.dirname(diskPath), {recursive: true});
      fsSync.writeFileSync(diskPath, content);
      rootPaths.add(rel);
    }

    const baseOptions: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
      experimentalDecorators: true,
      strict: true,
      declaration: true,
      verbatimModuleSyntax: true,
      ignoreDeprecations: '6.0',
      skipLibCheck: true,
      types: [],
    };

    let tsOptions = baseOptions;
    const tsconfigPath = path.join(projectRoot, 'tsconfig.json');
    if (fsSync.existsSync(tsconfigPath)) {
      const parsedJson = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
      if (parsedJson.config) {
        const parsedConfig = ts.parseJsonConfigFileContent(
          parsedJson.config,
          ts.sys,
          projectRoot,
          baseOptions,
          tsconfigPath,
        );
        tsOptions = {
          ...baseOptions,
          ...(parsedConfig.options.paths
            ? {
                paths: parsedConfig.options.paths,
                baseUrl: parsedConfig.options.baseUrl ?? projectRoot,
              }
            : {}),
          ...(parsedConfig.options.rootDirs ? {rootDirs: parsedConfig.options.rootDirs} : {}),
        };
      }
    }

    const selectedRoots = explicitRootFiles
      ? explicitRootFiles.map((f) => path.join(projectRoot, f.replace(/^\//, '')))
      : [...rootPaths].map((rel) => path.join(projectRoot, rel));

    const jsFiles = new Map<string, string>();
    const dtsFiles = new Map<string, string>();

    const host = ts.createCompilerHost(tsOptions);
    host.writeFile = (fileName, text) => {
      const rel = path.relative(projectRoot, fileName).replace(/\\/g, '/');
      if (rel.endsWith('.d.ts')) {
        dtsFiles.set(rel, text);
      } else if (rel.endsWith('.js')) {
        jsFiles.set(rel, text);
      }
    };

    const program = ts.createProgram(selectedRoots, tsOptions, host);
    const preEmit = ts.getPreEmitDiagnostics(program);
    const emitResult = program.emit();

    const diagnostics = [...preEmit, ...emitResult.diagnostics].map((d) => {
      const file = d.file ? path.relative(projectRoot, d.file.fileName).replace(/\\/g, '/') : '';
      const msg = ts.flattenDiagnosticMessageText(d.messageText, '\n');
      return file ? `${file}: TS${d.code}: ${msg}` : `TS${d.code}: ${msg}`;
    });

    return {diagnostics, jsFiles, dtsFiles};
  } finally {
    fsSync.rmSync(tmpRoot, {recursive: true, force: true});
  }
}

describe('canonical type-only .d.ts imports in ngp', () => {
  it('keeps same-file declarations local without emitting self-imports', async () => {
    const testFiles: TestFile[] = [
      {
        path: '/tsconfig.json',
        content: makePrefixTsconfig(['app/local.ts']),
      },
      {
        path: '/app/local.ts',
        content: `
          import {Component, Directive, NgModule} from '@angular/core';

          @Directive({
            selector: '[localHost]',
          })
          export class LocalHostDir {}

          @Component({
            selector: 'local-host-comp',
            template: '',
            hostDirectives: [LocalHostDir],
          })
          export class LocalHostComp {}

          @Directive({
            selector: '[localHostWrapper]',
            hostDirectives: [LocalHostDir],
          })
          export class LocalHostWrapperDir {}

          @Component({
            selector: 'local-legacy-comp',
            template: '',
            standalone: false,
          })
          export class LocalComp {}

          @Directive({
            selector: '[internalDir]',
            standalone: false,
          })
          class InternalDir {}

          @NgModule({
            declarations: [LocalComp, InternalDir],
            exports: [LocalComp, InternalDir],
          })
          export class LocalModule {}

          export {InternalDir as PublicDir};
        `,
      },
    ];

    const {preprocessed, tsc} = await runPreprocessAndTsc(testFiles);
    const out = preprocessed.get('/out/app/local.ts')!;
    expect(out).toBeDefined();

    // No self-import should ever be emitted for same-file declarations.
    expect(out).not.toContain('import * as i1');
    expect(out).not.toContain('import type * as i1');
    expect(out).not.toContain('google3/app/local');
    expect(out).not.toContain('./local');

    // Same-file NgModule declarations and hostDirectives use local identifiers directly.
    expect(out).toContain('[typeof LocalComp, typeof InternalDir]');
    expect(out).toContain('[{ directive: typeof LocalHostDir; inputs: {}; outputs: {} }]');
    expect(out).toContain('ɵɵHostDirectivesFeature([LocalHostDir])');

    // Real tsc compile with verbatimModuleSyntax + declaration succeeds cleanly.
    expect(tsc.diagnostics).toEqual([]);
    const dts = tsc.dtsFiles.get('app/local.d.ts')!;
    const localModuleDts = dts.slice(dts.indexOf('export declare class LocalModule'));
    expect(normalizeWs(localModuleDts)).toContain(
      'i0.ɵɵNgModuleDeclaration<LocalModule, [ typeof LocalComp, typeof InternalDir ], never, [ typeof LocalComp, typeof InternalDir ]>',
    );
    expect(dts).toContain('directive: typeof LocalHostDir');
    expect(dts).not.toContain('google3/app/local');
  });

  it('emits canonical type-only declaring-file imports for cross-file barrel imports under PrefixImportStrategy', async () => {
    const testFiles: TestFile[] = [
      {
        path: '/tsconfig.json',
        content: makePrefixTsconfig(
          [
            'third_party/angular_components/material/button/button-module.ts',
            'third_party/angular_components/material/button/index.ts',
            'app/app.module.ts',
          ],
          {
            '@angular/material/button': ['third_party/angular_components/material/button/index.ts'],
          },
        ),
      },
      {
        path: '/third_party/angular_components/material/button/button-module.ts',
        content: `
          import {Directive, NgModule} from '@angular/core';

          @Directive({
            selector: 'button[mat-button]',
            standalone: false,
          })
          export class MatButton {}

          @NgModule({
            declarations: [MatButton],
            exports: [MatButton],
          })
          export class MatButtonModule {}
        `,
      },
      {
        path: '/third_party/angular_components/material/button/index.ts',
        content: `export {MatButton, MatButtonModule} from './button-module';\n`,
      },
      {
        path: '/app/app.module.ts',
        content: `
          import {NgModule} from '@angular/core';
          import {MatButtonModule} from '@angular/material/button';

          @NgModule({
            imports: [MatButtonModule],
            exports: [MatButtonModule],
          })
          export class AppModule {}
        `,
      },
    ];

    const {preprocessed, tsc} = await runPreprocessAndTsc(testFiles);
    const out = preprocessed.get('/out/app/app.module.ts')!;
    expect(out).toBeDefined();

    // Preprocessed TS emits a type-only canonical namespace import pointing to the declaring file.
    expect(out).toContain(
      "// @ts-ignore\nimport type * as i1 from 'google3/third_party/angular_components/material/button/button-module';",
    );
    expect(out).toContain('[typeof i1.MatButtonModule]');

    // Runtime expressions keep the author's local identifier rather than i1.
    expect(out).toContain('ɵɵdefineInjector({ imports: [MatButtonModule, MatButtonModule] })');
    expect(normalizeWs(out)).toContain(
      'ɵɵsetNgModuleScope(AppModule, { imports: [MatButtonModule], exports: [MatButtonModule] })',
    );

    // Compiling with verbatimModuleSyntax: true produces zero TS diagnostics (no TS1484).
    expect(tsc.diagnostics).toEqual([]);

    // Emitted JS preserves the original barrel import and drops the type-only i1 namespace.
    const js = tsc.jsFiles.get('app/app.module.js')!;
    expect(js).toContain("from '@angular/material/button'");
    expect(js).toContain('imports: [MatButtonModule]');
    expect(js).not.toContain('i1');
    expect(js).not.toContain('button-module');

    // Emitted .d.ts uses the canonical declaring-file import matching ngtsc.
    const dts = tsc.dtsFiles.get('app/app.module.d.ts')!;
    expect(dts).toContain('google3/third_party/angular_components/material/button/button-module');
    expect(dts).toContain('typeof i1.MatButtonModule');
  });

  it('emits canonical type-only declaring-file imports for precompiled .d.ts barrels under PrefixImportStrategy', async () => {
    const testFiles: TestFile[] = [
      {
        path: '/tsconfig.json',
        content: makePrefixTsconfig(
          [
            'third_party/angular_components/material/icon/icon-module.d.ts',
            'third_party/angular_components/material/icon/index.d.ts',
            'app/icon.module.ts',
          ],
          {
            '@angular/material/icon': ['third_party/angular_components/material/icon/index.d.ts'],
          },
        ),
      },
      {
        path: '/third_party/angular_components/material/icon/icon-module.d.ts',
        content: `
          import * as i0 from '@angular/core';

          export declare class MatIconModule {
            static ɵfac: i0.ɵɵFactoryDeclaration<MatIconModule, never>;
            static ɵmod: i0.ɵɵNgModuleDeclaration<MatIconModule, never, never, never>;
            static ɵinj: i0.ɵɵInjectorDeclaration<MatIconModule>;
          }
        `,
      },
      {
        path: '/third_party/angular_components/material/icon/index.d.ts',
        content: `export {MatIconModule} from './icon-module';\n`,
      },
      {
        path: '/app/icon.module.ts',
        content: `
          import {NgModule} from '@angular/core';
          import {MatIconModule} from '@angular/material/icon';

          @NgModule({
            imports: [MatIconModule],
            exports: [MatIconModule],
          })
          export class AppIconModule {}
        `,
      },
    ];

    const {preprocessed, tsc} = await runPreprocessAndTsc(testFiles);
    const out = preprocessed.get('/out/app/icon.module.ts')!;
    expect(out).toBeDefined();

    expect(out).toContain(
      "// @ts-ignore\nimport type * as i1 from 'google3/third_party/angular_components/material/icon/icon-module';",
    );
    expect(out).toContain('[typeof i1.MatIconModule]');
    expect(out).toContain('ɵɵdefineInjector({ imports: [MatIconModule, MatIconModule] })');

    expect(tsc.diagnostics).toEqual([]);

    const js = tsc.jsFiles.get('app/icon.module.js')!;
    expect(js).toContain("from '@angular/material/icon'");
    expect(js).not.toContain('i1');
    expect(js).not.toContain('icon-module');

    const dts = tsc.dtsFiles.get('app/icon.module.d.ts')!;
    expect(dts).toContain('google3/third_party/angular_components/material/icon/icon-module');
    expect(dts).toContain('typeof i1.MatIconModule');
  });

  it('emits canonical type-only APF package imports under ApfImportStrategy', async () => {
    const testFiles: TestFile[] = [
      {
        path: '/tsconfig.json',
        content: makeTsconfig(['app.module.ts']),
      },
      {
        path: '/node_modules/@angular/material/package.json',
        content: JSON.stringify({
          name: '@angular/material',
          exports: {
            './button': {
              types: './button/index.d.ts',
              default: './button/index.js',
            },
          },
        }),
      },
      {
        path: '/node_modules/@angular/material/button/index.d.ts',
        content: `export {MatButton, MatButtonModule} from './button-module';\n`,
      },
      {
        path: '/node_modules/@angular/material/button/button-module.d.ts',
        content: `
          import * as i0 from '@angular/core';

          export declare class MatButton {
            static ɵfac: i0.ɵɵFactoryDeclaration<MatButton, never>;
            static ɵdir: i0.ɵɵDirectiveDeclaration<MatButton, 'button[mat-button]', never, {}, {}, never, never, false, never>;
          }

          export declare class MatButtonModule {
            static ɵfac: i0.ɵɵFactoryDeclaration<MatButtonModule, never>;
            static ɵmod: i0.ɵɵNgModuleDeclaration<MatButtonModule, [typeof MatButton], never, [typeof MatButton]>;
            static ɵinj: i0.ɵɵInjectorDeclaration<MatButtonModule>;
          }
        `,
      },
      {
        path: '/app.module.ts',
        content: `
          import {NgModule} from '@angular/core';
          import {MatButtonModule} from '@angular/material/button';

          @NgModule({
            imports: [MatButtonModule],
            exports: [MatButtonModule],
          })
          export class AppModule {}
        `,
      },
    ];

    const {preprocessed, tsc} = await runPreprocessAndTsc(testFiles);
    const out = preprocessed.get('/out/app.module.ts')!;
    expect(out).toBeDefined();

    // APF entry point is preserved as a type-only namespace import.
    expect(out).toContain("// @ts-ignore\nimport type * as i1 from '@angular/material/button';");
    expect(out).toContain('[typeof i1.MatButtonModule]');
    expect(out).toContain('ɵɵdefineInjector({ imports: [MatButtonModule, MatButtonModule] })');
    expect(normalizeWs(out)).toContain(
      'ɵɵsetNgModuleScope(AppModule, { imports: [MatButtonModule], exports: [MatButtonModule] })',
    );

    expect(tsc.diagnostics).toEqual([]);

    const js = tsc.jsFiles.get('app.module.js')!;
    expect(js).toContain("from '@angular/material/button'");
    expect(js).toContain('imports: [MatButtonModule]');
    expect(js).not.toContain('i1');

    const dts = tsc.dtsFiles.get('app.module.d.ts')!;
    expect(dts).toContain("'@angular/material/button'");
    expect(dts).toContain('typeof i1.MatButtonModule');
  });

  it('resolves re-export wrapper barrels to the declaring file under PrefixImportStrategy', async () => {
    const testFiles: TestFile[] = [
      {
        path: '/tsconfig.json',
        content: makePrefixTsconfig(
          [
            'third_party/angular_components/material/core/datetime/native-date-module.ts',
            'third_party/angular_components/material/core/datetime/index.ts',
            'third_party/angular_components/material/core/index.ts',
            'app/date.module.ts',
          ],
          {
            '@angular/material/core': ['third_party/angular_components/material/core/index.ts'],
          },
        ),
      },
      {
        path: '/third_party/angular_components/material/core/datetime/native-date-module.ts',
        content: `
          import {NgModule} from '@angular/core';

          @NgModule({})
          export class MatNativeDateModule {}
        `,
      },
      {
        path: '/third_party/angular_components/material/core/datetime/index.ts',
        content: `export {MatNativeDateModule} from './native-date-module';\n`,
      },
      {
        path: '/third_party/angular_components/material/core/index.ts',
        content: `export * from './datetime/index';\n`,
      },
      {
        path: '/app/date.module.ts',
        content: `
          import {NgModule} from '@angular/core';
          import {MatNativeDateModule} from '@angular/material/core';

          @NgModule({
            imports: [MatNativeDateModule],
            exports: [MatNativeDateModule],
          })
          export class AppDateModule {}
        `,
      },
    ];

    const {preprocessed, tsc} = await runPreprocessAndTsc(testFiles);
    const out = preprocessed.get('/out/app/date.module.ts')!;
    expect(out).toBeDefined();

    expect(out).toContain(
      "// @ts-ignore\nimport type * as i1 from 'google3/third_party/angular_components/material/core/datetime/native-date-module';",
    );
    expect(out).toContain('[typeof i1.MatNativeDateModule]');
    expect(out).toContain(
      'ɵɵdefineInjector({ imports: [MatNativeDateModule, MatNativeDateModule] })',
    );
    expect(normalizeWs(out)).toContain(
      'ɵɵsetNgModuleScope(AppDateModule, { imports: [MatNativeDateModule], exports: [MatNativeDateModule], })',
    );

    expect(tsc.diagnostics).toEqual([]);

    const js = tsc.jsFiles.get('app/date.module.js')!;
    expect(js).toContain("from '@angular/material/core'");
    expect(js).toContain('imports: [MatNativeDateModule]');
    expect(js).not.toContain('i1');
    expect(js).not.toContain('native-date-module');

    const dts = tsc.dtsFiles.get('app/date.module.d.ts')!;
    expect(dts).toContain(
      'google3/third_party/angular_components/material/core/datetime/native-date-module',
    );
    expect(dts).toContain('typeof i1.MatNativeDateModule');
  });

  describe('aliased imports', () => {
    it('uses canonical exported symbol in @NgModule ɵmod types while keeping local alias in JS', async () => {
      const testFiles: TestFile[] = [
        {
          path: '/tsconfig.json',
          content: makeTsconfig(['foo.ts', 'legacy.ts', 'app.module.ts']),
        },
        {
          path: '/foo.ts',
          content: `
            import {Directive} from '@angular/core';

            @Directive({
              selector: '[fooDir]',
            })
            export class FooDir {}
          `,
        },
        {
          path: '/legacy.ts',
          content: `
            import {Directive} from '@angular/core';

            @Directive({
              selector: '[legacyDir]',
              standalone: false,
            })
            export class LegacyDir {}
          `,
        },
        {
          path: '/app.module.ts',
          content: `
            import {NgModule} from '@angular/core';
            import {FooDir as LocalFoo} from './foo';
            import {LegacyDir as LocalLegacy} from './legacy';

            @NgModule({
              declarations: [LocalLegacy],
              imports: [LocalFoo],
              exports: [LocalLegacy, LocalFoo],
            })
            export class AppModule {}
          `,
        },
      ];

      const {preprocessed, tsc} = await runPreprocessAndTsc(testFiles);
      const out = preprocessed.get('/out/app.module.ts')!;
      expect(out).toBeDefined();

      expect(out).toContain("// @ts-ignore\nimport type * as i1 from './legacy';");
      expect(out).toContain("// @ts-ignore\nimport type * as i2 from './foo';");
      expect(out).toContain('[typeof i1.LegacyDir]');
      expect(out).toContain('[typeof i2.FooDir]');
      expect(out).toContain('[typeof i1.LegacyDir, typeof i2.FooDir]');
      expect(out).not.toContain('typeof LocalFoo');
      expect(out).not.toContain('typeof LocalLegacy');

      // Runtime JS metadata & NgModule scope keep the local aliases.
      expect(out).toContain('declarations: [LocalLegacy]');
      expect(out).toContain('imports: [LocalFoo]');
      expect(out).toContain('exports: [LocalLegacy, LocalFoo]');

      expect(tsc.diagnostics).toEqual([]);

      const js = tsc.jsFiles.get('app.module.js')!;
      expect(js).toContain('LocalLegacy');
      expect(js).toContain('LocalFoo');
      expect(js).not.toContain('i1');
      expect(js).not.toContain('i2');

      const dts = tsc.dtsFiles.get('app.module.d.ts')!;
      expect(dts).toContain('typeof i1.LegacyDir');
      expect(dts).toContain('typeof i2.FooDir');
      expect(dts).not.toContain('LocalFoo');
      expect(dts).not.toContain('LocalLegacy');
    });

    it('uses canonical exported symbol for aliased hostDirectives on @Component and @Directive without leaking local alias', async () => {
      const testFiles: TestFile[] = [
        {
          path: '/tsconfig.json',
          content: makeTsconfig(['foo.ts', 'consumer.ts']),
        },
        {
          path: '/foo.ts',
          content: `
            import {Directive, Input} from '@angular/core';

            @Directive({
              selector: '[fooDir]',
            })
            export class FooDir {
              @Input() fooInput = '';
            }
          `,
        },
        {
          path: '/consumer.ts',
          content: `
            import {Component, Directive} from '@angular/core';
            import {FooDir as LocalFoo} from './foo';

            @Directive({
              selector: '[wrapperDir]',
              hostDirectives: [{directive: LocalFoo, inputs: ['fooInput: aliasedInput']}],
            })
            export class WrapperDir {}

            @Component({
              selector: 'wrapper-comp',
              template: '',
              hostDirectives: [LocalFoo],
            })
            export class WrapperComp {}
          `,
        },
      ];

      const {preprocessed, tsc} = await runPreprocessAndTsc(testFiles);
      const out = preprocessed.get('/out/consumer.ts')!;
      expect(out).toBeDefined();

      expect(out).toContain("// @ts-ignore\nimport type * as i1 from './foo';");
      expect(out).toContain("directive: typeof i1.FooDir; inputs: { 'fooInput': 'aliasedInput' }");
      expect(out).toContain('directive: typeof i1.FooDir; inputs: {}; outputs: {}');
      expect(normalizeWs(out)).toContain(
        "ɵɵHostDirectivesFeature([{ directive: LocalFoo, inputs: ['fooInput', 'aliasedInput'] }])",
      );
      expect(out).toContain('ɵɵHostDirectivesFeature([LocalFoo])');
      expect(out).not.toContain('typeof LocalFoo');

      expect(tsc.diagnostics).toEqual([]);

      const js = tsc.jsFiles.get('consumer.js')!;
      expect(js).not.toContain('i1');
      expect(js).toContain('ɵɵHostDirectivesFeature([LocalFoo])');

      const dts = tsc.dtsFiles.get('consumer.d.ts')!;
      expect(dts).toContain('typeof i1.FooDir');
      expect(dts).not.toContain('LocalFoo');
    });

    it('routes semantic hostDirectives through PrefixImportStrategy on both @Component and @Directive', async () => {
      const testFiles: TestFile[] = [
        {
          path: '/tsconfig.json',
          content: makePrefixTsconfig(['lib/foo.ts', 'lib/index.ts', 'app/consumer.ts'], {
            '@my/lib': ['lib/index.ts'],
          }),
        },
        {
          path: '/lib/foo.ts',
          content: `
            import {Directive, Input} from '@angular/core';

            @Directive({
              selector: '[fooDir]',
            })
            export class FooDir {
              @Input() label = '';
            }
          `,
        },
        {
          path: '/lib/index.ts',
          content: `export {FooDir} from './foo';\n`,
        },
        {
          path: '/app/consumer.ts',
          content: `
            import {Component, Directive} from '@angular/core';
            import {FooDir as LocalFoo} from '@my/lib';

            @Directive({
              selector: '[prefixHostDir]',
              hostDirectives: [{directive: LocalFoo, inputs: ['label: hostLabel']}],
            })
            export class PrefixHostDir {}

            @Component({
              selector: 'prefix-host-comp',
              template: '',
              hostDirectives: [LocalFoo],
            })
            export class PrefixHostComp {}
          `,
        },
      ];

      const {preprocessed, tsc} = await runPreprocessAndTsc(testFiles);
      const out = preprocessed.get('/out/app/consumer.ts')!;
      expect(out).toBeDefined();

      // Must emit canonical google3/... specifier rather than a relative ../lib/foo path.
      expect(out).toContain("// @ts-ignore\nimport type * as i1 from 'google3/lib/foo';");
      expect(out).not.toContain('../lib/foo');
      expect(out).toContain("directive: typeof i1.FooDir; inputs: { 'label': 'hostLabel' }");
      expect(out).toContain('directive: typeof i1.FooDir; inputs: {}; outputs: {}');
      expect(out).toContain(
        "ɵɵHostDirectivesFeature([{ directive: LocalFoo, inputs: ['label', 'hostLabel'] }])",
      );
      expect(out).toContain('ɵɵHostDirectivesFeature([LocalFoo])');

      expect(tsc.diagnostics).toEqual([]);

      const js = tsc.jsFiles.get('app/consumer.js')!;
      expect(js).not.toContain('google3/lib/foo');
      expect(js).not.toContain('i1');
      expect(js).toContain('ɵɵHostDirectivesFeature([LocalFoo])');

      const dts = tsc.dtsFiles.get('app/consumer.d.ts')!;
      expect(dts).toContain("'google3/lib/foo'");
      expect(dts).toContain('typeof i1.FooDir');
      expect(dts).not.toContain('LocalFoo');
      expect(dts).not.toContain('../lib/foo');
    });
  });

  it('preserves forwardRef closure in JS and emits canonical type import for forwardRef hostDirectives', async () => {
    const testFiles: TestFile[] = [
      {
        path: '/tsconfig.json',
        content: makePrefixTsconfig(['lib/external-host.ts', 'lib/index.ts', 'app/forward.ts'], {
          '@my/host-lib': ['lib/index.ts'],
        }),
      },
      {
        path: '/lib/external-host.ts',
        content: `
          import {Directive, Input} from '@angular/core';

          @Directive({
            selector: '[externalHost]',
          })
          export class ExternalHostDir {
            @Input() title = '';
          }
        `,
      },
      {
        path: '/lib/index.ts',
        content: `export {ExternalHostDir} from './external-host';\n`,
      },
      {
        path: '/app/forward.ts',
        content: `
          import {Component, Directive, forwardRef} from '@angular/core';
          import {ExternalHostDir} from '@my/host-lib';

          @Component({
            selector: 'forward-host-comp',
            template: '',
            hostDirectives: [forwardRef(() => ExternalHostDir)],
          })
          export class ForwardHostComp {}

          @Directive({
            selector: '[forwardHostDir]',
            hostDirectives: [{directive: forwardRef(() => ExternalHostDir), inputs: ['title: hostTitle']}],
          })
          export class ForwardHostDir {}
        `,
      },
    ];

    const {preprocessed, tsc} = await runPreprocessAndTsc(testFiles);
    const out = preprocessed.get('/out/app/forward.ts')!;
    expect(out).toBeDefined();

    expect(out).toContain("// @ts-ignore\nimport type * as i1 from 'google3/lib/external-host';");
    expect(out).toContain('directive: typeof i1.ExternalHostDir; inputs: {}; outputs: {}');
    expect(out).toContain("directive: typeof i1.ExternalHostDir; inputs: { 'title': 'hostTitle' }");
    // Forward-ref thunk is preserved in runtime ɵɵHostDirectivesFeature calls using the local binding.
    expect(normalizeWs(out)).toContain(
      'ɵɵHostDirectivesFeature(function (): any { return [ExternalHostDir]; })',
    );
    expect(normalizeWs(out)).toContain(
      "ɵɵHostDirectivesFeature(function (): any { return [{ directive: ExternalHostDir, inputs: ['title', 'hostTitle'] }]; })",
    );

    expect(tsc.diagnostics).toEqual([]);

    const js = tsc.jsFiles.get('app/forward.js')!;
    expect(js).not.toContain('google3/lib/external-host');
    expect(js).not.toContain('i1');
    expect(normalizeWs(js)).toContain(
      'ɵɵHostDirectivesFeature(function () { return [ExternalHostDir]; })',
    );
    expect(normalizeWs(js)).toContain(
      "ɵɵHostDirectivesFeature(function () { return [{ directive: ExternalHostDir, inputs: ['title', 'hostTitle'] }]; })",
    );

    const dts = tsc.dtsFiles.get('app/forward.d.ts')!;
    expect(dts).toContain("'google3/lib/external-host'");
    expect(dts).toContain('typeof i1.ExternalHostDir');
  });

  it('compiles combined @NgModule and hostDirectives end-to-end under verbatimModuleSyntax: true', async () => {
    const testFiles: TestFile[] = [
      {
        path: '/tsconfig.json',
        content: makePrefixTsconfig(
          ['lib/button-module.ts', 'lib/host-dir.ts', 'lib/index.ts', 'app/feature.ts'],
          {
            '@my/ui': ['lib/index.ts'],
          },
        ),
      },
      {
        path: '/lib/button-module.ts',
        content: `
          import {NgModule} from '@angular/core';

          @NgModule({})
          export class UiButtonModule {}
        `,
      },
      {
        path: '/lib/host-dir.ts',
        content: `
          import {Directive} from '@angular/core';

          @Directive({
            selector: '[uiFocus]',
          })
          export class UiFocusDir {}
        `,
      },
      {
        path: '/lib/index.ts',
        content: `
          export {UiButtonModule} from './button-module';
          export {UiFocusDir} from './host-dir';
        `,
      },
      {
        path: '/app/feature.ts',
        content: `
          import {Component, Directive, NgModule} from '@angular/core';
          import {UiButtonModule, UiFocusDir as FocusBehavior} from '@my/ui';

          @Directive({
            selector: '[localBehavior]',
          })
          export class LocalBehaviorDir {}

          @Component({
            selector: 'feature-view',
            template: '',
            standalone: false,
            hostDirectives: [LocalBehaviorDir, FocusBehavior],
          })
          export class FeatureViewComp {}

          @NgModule({
            declarations: [FeatureViewComp],
            imports: [UiButtonModule],
            exports: [FeatureViewComp, UiButtonModule],
          })
          export class FeatureModule {}
        `,
      },
    ];

    const {preprocessed, tsc} = await runPreprocessAndTsc(testFiles);
    const out = preprocessed.get('/out/app/feature.ts')!;
    expect(out).toBeDefined();

    // Both namespaces are referenced solely in declaration type parameters, so both emit `import type`.
    expect(out).toContain("// @ts-ignore\nimport type * as i1 from 'google3/lib/host-dir';");
    expect(out).toContain("// @ts-ignore\nimport type * as i2 from 'google3/lib/button-module';");
    expect(out).toContain('directive: typeof LocalBehaviorDir');
    expect(out).toContain('directive: typeof i1.UiFocusDir');
    expect(out).toContain('[typeof FeatureViewComp]');
    expect(out).toContain('[typeof i2.UiButtonModule]');

    // Zero TypeScript diagnostics (specifically no TS1484 under verbatimModuleSyntax: true).
    expect(tsc.diagnostics).toEqual([]);

    // Emitted JS drops both type-only canonical imports and preserves the original runtime bindings.
    const js = tsc.jsFiles.get('app/feature.js')!;
    expect(js).not.toContain('host-dir');
    expect(js).not.toContain('button-module');
    expect(js).not.toContain('i1');
    expect(js).not.toContain('i2');
    expect(js).toContain('ɵɵHostDirectivesFeature([LocalBehaviorDir, FocusBehavior])');
    expect(js).toContain('imports: [UiButtonModule]');

    // Emitted .d.ts references both canonical google3/... modules.
    const dts = tsc.dtsFiles.get('app/feature.d.ts')!;
    expect(dts).toContain("'google3/lib/host-dir'");
    expect(dts).toContain("'google3/lib/button-module'");
    expect(dts).toContain('typeof i1.UiFocusDir');
    expect(dts).toContain('typeof i2.UiButtonModule');
    expect(dts).toContain('typeof LocalBehaviorDir');
    expect(dts).toContain('typeof FeatureViewComp');
    expect(dts).not.toContain('FocusBehavior');
  });

  it('keeps ambient script .d.ts globals bare in semantic mode without emitting TS2306 imports', async () => {
    const closureDts = `
      type AmbientFacDecl<T, C> = import('@angular/core').ɵɵFactoryDeclaration<T, C>;
      type AmbientDirDecl<T, S, E, I, O, Q, C, St extends boolean, H> =
        import('@angular/core').ɵɵDirectiveDeclaration<T, S, E, I, O, Q, C, St, H>;
      type AmbientModDecl<T, D, I, E> = import('@angular/core').ɵɵNgModuleDeclaration<T, D, I, E>;
      type AmbientInjDecl<T> = import('@angular/core').ɵɵInjectorDeclaration<T>;

      declare class GlobalDir {
        static ɵfac: AmbientFacDecl<GlobalDir, never>;
        static ɵdir: AmbientDirDecl<
          GlobalDir,
          '[globalDir]',
          never,
          {},
          {},
          never,
          never,
          true,
          never
        >;
      }

      declare class GlobalMod {
        static ɵfac: AmbientFacDecl<GlobalMod, never>;
        static ɵmod: AmbientModDecl<GlobalMod, never, never, never>;
        static ɵinj: AmbientInjDecl<GlobalMod>;
      }
    `;

    const testFiles: TestFile[] = [
      {
        path: '/tsconfig.json',
        content: makeTsconfig(['closure.lib.d.ts', 'app.ts']),
      },
      {
        path: '/closure.lib.d.ts',
        content: closureDts,
      },
      {
        path: '/app.ts',
        content: `
          import {Component, NgModule} from '@angular/core';

          @Component({
            selector: 'ambient-host-comp',
            template: '',
            hostDirectives: [GlobalDir],
          })
          export class AmbientHostComp {}

          @NgModule({
            imports: [GlobalMod],
            exports: [GlobalMod],
          })
          export class AmbientConsumerModule {}
        `,
      },
    ];

    const {preprocessed, tsc} = await runPreprocessAndTsc(testFiles, {optimize: true});
    const out = preprocessed.get('/out/app.ts')!;
    expect(out).toBeDefined();

    // Must never synthesize an import from an ambient script .d.ts file.
    expect(out).not.toContain('closure.lib');
    expect(out).not.toContain('import * as i1');
    expect(out).not.toContain('import type * as i1');

    // Bare ambient global identifiers are preserved in both types and runtime expressions.
    expect(out).toContain('[{ directive: typeof GlobalDir; inputs: {}; outputs: {} }]');
    expect(out).toContain('ɵɵHostDirectivesFeature([GlobalDir])');
    expect(out).toContain('[typeof GlobalMod]');
    expect(out).toContain('ɵɵdefineInjector({ imports: [GlobalMod, GlobalMod] })');

    // Real tsc compilation with verbatimModuleSyntax + declaration succeeds with zero errors
    // (specifically no TS2306 "File '.../closure.lib.d.ts' is not a module").
    expect(tsc.diagnostics).toEqual([]);

    const js = tsc.jsFiles.get('app.js')!;
    expect(js).toContain('ɵɵHostDirectivesFeature([GlobalDir])');
    expect(js).not.toContain('closure.lib');

    const dts = tsc.dtsFiles.get('app.d.ts')!;
    expect(dts).toContain('directive: typeof GlobalDir');
    expect(normalizeWs(dts)).toContain('[ typeof GlobalMod ]');
    expect(dts).not.toContain('closure.lib');
  });

  it('keeps indirectly referenced ambient script .d.ts globals bare without throwing or emitting TS2306', async () => {
    const closureDts = `
      type AmbientFacDecl<T, C> = import('@angular/core').ɵɵFactoryDeclaration<T, C>;
      type AmbientDirDecl<T, S, E, I, O, Q, C, St extends boolean, H> =
        import('@angular/core').ɵɵDirectiveDeclaration<T, S, E, I, O, Q, C, St, H>;
      type AmbientModDecl<T, D, I, E> = import('@angular/core').ɵɵNgModuleDeclaration<T, D, I, E>;
      type AmbientInjDecl<T> = import('@angular/core').ɵɵInjectorDeclaration<T>;

      declare class GlobalDir {
        static ɵfac: AmbientFacDecl<GlobalDir, never>;
        static ɵdir: AmbientDirDecl<
          GlobalDir,
          '[globalDir]',
          never,
          {},
          {},
          never,
          never,
          true,
          never
        >;
      }

      declare class GlobalWidgetDir {
        static ɵfac: AmbientFacDecl<GlobalWidgetDir, never>;
        static ɵdir: AmbientDirDecl<
          GlobalWidgetDir,
          '[global-widget]',
          never,
          {},
          {},
          never,
          never,
          false,
          never
        >;
      }

      declare class GlobalMod {
        static ɵfac: AmbientFacDecl<GlobalMod, never>;
        static ɵmod: AmbientModDecl<GlobalMod, [typeof GlobalWidgetDir], never, [typeof GlobalWidgetDir]>;
        static ɵinj: AmbientInjDecl<GlobalMod>;
      }
    `;

    const testFiles: TestFile[] = [
      {
        path: '/tsconfig.json',
        content: makeTsconfig(['closure.lib.d.ts', 'other.ts', 'app.ts']),
      },
      {
        path: '/closure.lib.d.ts',
        content: closureDts,
      },
      {
        path: '/other.ts',
        content: `
          export const OTHER_HOST_DIRS = [GlobalDir];
          export const OTHER_MODS = [GlobalMod];
        `,
      },
      {
        path: '/app.ts',
        content: `
          import {Component, NgModule} from '@angular/core';
          import {OTHER_HOST_DIRS, OTHER_MODS} from './other';

          @Component({
            selector: 'indirect-host-comp',
            template: '',
            hostDirectives: OTHER_HOST_DIRS,
          })
          export class IndirectHostComp {}

          @Component({
            selector: 'widget-user-comp',
            template: '<div global-widget></div>',
            standalone: false,
          })
          export class WidgetUserComp {}

          @NgModule({
            declarations: [WidgetUserComp],
            imports: [OTHER_MODS],
          })
          export class IndirectAmbientModule {}
        `,
      },
    ];

    const {preprocessed, tsc} = await runPreprocessAndTsc(testFiles, {optimize: true});
    const out = preprocessed.get('/out/app.ts')!;
    expect(out).toBeDefined();

    // Must never synthesize an import from an ambient script .d.ts file, even for indirect refs.
    expect(out).not.toContain('closure.lib');
    expect(out).not.toContain('import * as i1');
    expect(out).not.toContain('import type * as i1');

    // Bare ambient global identifiers are preserved in types, hostDirectives, and template deps.
    expect(out).toContain('[{ directive: typeof GlobalDir; inputs: {}; outputs: {} }]');
    expect(out).toContain('ɵɵHostDirectivesFeature([GlobalDir])');
    expect(out).toContain('dependencies: (): any => [GlobalWidgetDir]');
    expect(out).toContain('[typeof GlobalMod]');

    // Real tsc compilation with verbatimModuleSyntax + declaration succeeds with zero errors.
    expect(tsc.diagnostics).toEqual([]);

    const js = tsc.jsFiles.get('app.js')!;
    expect(js).toContain('ɵɵHostDirectivesFeature([GlobalDir])');
    expect(js).toContain('dependencies: () => [GlobalWidgetDir]');
    expect(js).not.toContain('closure.lib');

    const dts = tsc.dtsFiles.get('app.d.ts')!;
    expect(dts).toContain('directive: typeof GlobalDir');
    expect(normalizeWs(dts)).toContain('[ typeof GlobalMod ]');
    expect(dts).not.toContain('closure.lib');
  });

  it('reports NG3004 without throwing for unexported cross-file hostDirectives in semantic mode', async () => {
    const testFiles: TestFile[] = [
      {
        path: '/tsconfig.json',
        content: makeTsconfig(['other.ts', 'app.ts']),
      },
      {
        path: '/other.ts',
        content: `
          import {Directive} from '@angular/core';

          @Directive({
            selector: '[hiddenDir]',
          })
          class HiddenDir {}

          @Directive({
            selector: '[hiddenNonStandalone]',
            standalone: false,
          })
          class HiddenNonStandaloneDir {}

          class HiddenPlainClass {}

          export const HOST_DIRS = [HiddenDir, HiddenNonStandaloneDir, HiddenPlainClass];
        `,
      },
      {
        path: '/app.ts',
        content: `
          import {Component} from '@angular/core';
          import {HOST_DIRS} from './other';

          @Component({
            selector: 'app-comp',
            template: '',
            hostDirectives: HOST_DIRS,
          })
          export class AppComp {}
        `,
      },
    ];

    const outputs = await runPipeline(testFiles, {optimize: true, format: false});
    const outMap = new Map(outputs.map((o) => [o.path, o.content]));

    const diagsRaw = outMap.get('/tsconfig.ngdiag.json');
    expect(diagsRaw).toBeDefined();
    const {diagnostics} = JSON.parse(diagsRaw!) as {
      diagnostics: Array<{code: number; messageText: string}>;
    };
    expect(diagnostics.map((d) => ({code: d.code, messageText: d.messageText}))).toEqual([
      {code: 3004, messageText: 'Unable to import class HiddenDir.'},
      {code: 3004, messageText: 'Unable to import class HiddenNonStandaloneDir.'},
      {code: 3004, messageText: 'Unable to import class HiddenPlainClass.'},
    ]);
  });

  it('consumes ngp-emitted .d.ts files containing import type * as iN in a downstream target compilation', async () => {
    // Target A: library compiled through ngp + tsc to emit .d.ts files containing
    // `import type * as iN from 'google3/...'` for ɵmod, transitive re-exported modules,
    // ModuleWithProviders<T>, and hostDirectives.
    const targetAFiles: TestFile[] = [
      {
        path: '/tsconfig.json',
        content: makePrefixTsconfig([
          'lib/leaf-dir.ts',
          'lib/leaf.module.ts',
          'lib/host-behavior.ts',
          'lib/public-dir.ts',
          'lib/feature.module.ts',
        ]),
      },
      {
        path: '/lib/leaf-dir.ts',
        content: `
          import {Directive, Input} from '@angular/core';

          @Directive({
            selector: '[libLeaf]',
            standalone: false,
          })
          export class LibLeafDir {
            @Input() leafVal = '';
          }
        `,
      },
      {
        path: '/lib/leaf.module.ts',
        content: `
          import {NgModule} from '@angular/core';
          import {LibLeafDir} from './leaf-dir';

          @NgModule({
            declarations: [LibLeafDir],
            exports: [LibLeafDir],
          })
          export class LibLeafModule {}
        `,
      },
      {
        path: '/lib/host-behavior.ts',
        content: `
          import {Directive, Input} from '@angular/core';

          @Directive({
            selector: '[libHostBehavior]',
          })
          export class LibHostBehaviorDir {
            @Input() behaviorMode = '';
          }
        `,
      },
      {
        path: '/lib/public-dir.ts',
        content: `
          import {Directive} from '@angular/core';
          import {LibHostBehaviorDir} from './host-behavior';

          @Directive({
            selector: '[libPublic]',
            hostDirectives: [{directive: LibHostBehaviorDir, inputs: ['behaviorMode: mode']}],
          })
          export class LibPublicDir {}
        `,
      },
      {
        path: '/lib/feature.module.ts',
        content: `
          import {type ModuleWithProviders, NgModule} from '@angular/core';
          import {LibLeafModule} from './leaf.module';

          @NgModule({
            imports: [LibLeafModule],
            exports: [LibLeafModule],
          })
          export class LibFeatureModule {
            static forRoot(): ModuleWithProviders<LibFeatureModule> {
              return {ngModule: LibFeatureModule};
            }
          }
        `,
      },
    ];

    const targetA = await runPreprocessAndTsc(targetAFiles);
    expect(targetA.tsc.diagnostics).toEqual([]);

    const leafModuleDts = targetA.tsc.dtsFiles.get('lib/leaf.module.d.ts')!;
    const featureModuleDts = targetA.tsc.dtsFiles.get('lib/feature.module.d.ts')!;
    const publicDirDts = targetA.tsc.dtsFiles.get('lib/public-dir.d.ts')!;
    const leafDirDts = targetA.tsc.dtsFiles.get('lib/leaf-dir.d.ts')!;
    const hostBehaviorDts = targetA.tsc.dtsFiles.get('lib/host-behavior.d.ts')!;

    // Verify Target A's emitted .d.ts files actually contain `import type * as iN`.
    expect(leafModuleDts).toContain("import type * as i1 from 'google3/lib/leaf-dir';");
    expect(featureModuleDts).toContain("import type * as i1 from 'google3/lib/leaf.module';");
    expect(publicDirDts).toContain("import type * as i1 from 'google3/lib/host-behavior';");

    // Target B: downstream compilation consuming ONLY Target A's emitted .d.ts files.
    const targetBFiles: TestFile[] = [
      {
        path: '/tsconfig.json',
        content: makePrefixTsconfig(
          [
            'lib/leaf-dir.d.ts',
            'lib/leaf.module.d.ts',
            'lib/host-behavior.d.ts',
            'lib/public-dir.d.ts',
            'lib/feature.module.d.ts',
            'app/consumer.component.ts',
          ],
          {},
          {},
          {strictTemplates: true},
        ),
      },
      {path: '/lib/leaf-dir.d.ts', content: leafDirDts},
      {path: '/lib/leaf.module.d.ts', content: leafModuleDts},
      {path: '/lib/host-behavior.d.ts', content: hostBehaviorDts},
      {path: '/lib/public-dir.d.ts', content: publicDirDts},
      {path: '/lib/feature.module.d.ts', content: featureModuleDts},
      {
        path: '/app/consumer.component.ts',
        content: `
          import {Component, NgModule} from '@angular/core';
          import {LibFeatureModule} from 'google3/lib/feature.module';
          import {LibPublicDir} from 'google3/lib/public-dir';

          @Component({
            selector: 'app-consumer',
            imports: [LibFeatureModule, LibPublicDir],
            template: '<div libLeaf [leafVal]="title"></div><span libPublic [mode]="mode"></span>',
          })
          export class ConsumerComp {
            title = 'hello';
            mode = 'compact';
          }

          @Component({
            selector: 'app-mwp-consumer',
            standalone: false,
            template: '<div libLeaf [leafVal]="title"></div>',
          })
          export class MwpConsumerComp {
            title = 'world';
          }

          @NgModule({
            declarations: [MwpConsumerComp],
            imports: [LibFeatureModule.forRoot()],
          })
          export class ConsumerModule {}
        `,
      },
    ];

    // runPreprocessAndTsc asserts zero Angular diagnostics (/tsconfig.ngdiag.json undefined),
    // ensuring no NG8001/NG8002 template errors under strictTemplates: true.
    const targetB = await runPreprocessAndTsc(targetBFiles);
    expect(targetB.tsc.diagnostics).toEqual([]);

    const outB = targetB.preprocessed.get('/out/app/consumer.component.ts')!;
    expect(outB).toBeDefined();
    // Both ConsumerComp and MwpConsumerComp must match LibLeafDir (through import type * as iN
    // in feature.module.d.ts -> leaf.module.d.ts) and ConsumerComp must match LibPublicDir.
    expect(outB).toContain("import * as i1 from 'google3/lib/leaf-dir';");
    expect(outB).toContain('dependencies: [LibFeatureModule, i1.LibLeafDir, LibPublicDir]');
    expect(outB).toContain('dependencies: [i1.LibLeafDir]');

    // Type-check block binds both LibLeafDir.leafVal and LibHostBehaviorDir.behaviorMode.
    const tcbB = targetB.preprocessed.get('/out/app/consumer.component.ngtypecheck.ts')!;
    expect(tcbB).toBeDefined();
    expect(tcbB).toContain('as i1.LibLeafDir');
    expect(tcbB).toContain('as i2.LibHostBehaviorDir');
    expect(tcbB).toMatch(/\.leafVal\s*(?:\/\*[\s\S]*?\*\/\s*)*=\s*this\.title/);
    expect(tcbB).toMatch(/\.behaviorMode\s*(?:\/\*[\s\S]*?\*\/\s*)*=\s*this\.mode/);
  });
});
