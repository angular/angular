/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as fs from 'node:fs/promises';
import * as path from 'path';
import {resolveFixtureNodeModules, resolveWasmBinding} from './utils.js';
import {createAnalyzer, run} from '../api.js';
import {makeClassKey} from '../src/compiler-utils.js';
import {HybridCompiler} from '../src/hybrid_compiler.js';
import {createTracer} from '../src/perf.js';
import type {ProcessedFile} from '../src/processor.js';
import {buildTypeCheckingConfig} from '../src/tcb.js';
import {FileUpdateType} from '../src/types.js';

const FILES: Record<string, string> = {
  'tsconfig.json': JSON.stringify({
    compilerOptions: {},
    files: ['a.component.ts', 'b.component.ts', 'dir.ts'],
  }),
  'dir.ts': `
    import {Directive, Input} from '@angular/core';
    @Directive({selector: '[dir]'})
    export class Dir {
      @Input() first = '';
    }
  `,
  'a.component.ts': `
    import {Component} from '@angular/core';
    import {Dir} from './dir';
    @Component({selector: 'app-a', imports: [Dir], template: '<div dir [first]="v"></div>'})
    export class AComponent {
      v = 'a';
    }
  `,
  'b.component.ts': `
    import {Component} from '@angular/core';
    @Component({selector: 'app-b', templateUrl: './b.component.html'})
    export class BComponent {}
  `,
  'b.component.html': '<p>b</p>',
};

/** The processed output of every file of one build, keyed by the file's base name. */
type BuildOutputs = Map<string, ProcessedFile>;

async function createSession(
  testName: string,
  verifyReusedProcessedFiles = false,
  incremental = true,
  extraFiles: Record<string, string> = {},
) {
  const tmpBase = process.env['TEST_TMPDIR'] || path.resolve(process.cwd(), '.tmp');
  const root = path.resolve(tmpBase, 'processed_file_reuse', testName);
  await fs.rm(root, {recursive: true, force: true});
  await fs.mkdir(root, {recursive: true});
  for (const [name, content] of Object.entries({...FILES, ...extraFiles})) {
    await fs.writeFile(path.join(root, name), content);
  }
  const analyzer = await createAnalyzer(path.join(root, 'tsconfig.json'), {
    backend: 'wasm',
    wasmBinding: resolveWasmBinding(),
    optimize: true,
    nodeModulesPathOverride: resolveFixtureNodeModules(),
  });
  const compiler = new HybridCompiler(analyzer, {
    optimize: true,
    tcbConfig: buildTypeCheckingConfig({strictTemplates: true}),
    verifyReusedProcessedFiles,
    incremental,
  });

  /** Runs a full build first, then a delta pass per call via `compiler.compile()`. */
  const build = async (): Promise<BuildOutputs> => {
    const outputs: BuildOutputs = new Map();
    for (const [filePath, processed] of await compiler.compile()) {
      outputs.set(path.basename(filePath), processed);
    }
    return outputs;
  };
  const edit = (name: string, content: string) =>
    compiler.updateFileContent([{filePath: path.join(root, name), content}]);
  return {compiler, analyzer, root, build, edit};
}

describe('HybridCompiler processed output reuse', () => {
  it('reprocesses only the files whose processing inputs changed', async () => {
    const {analyzer, build, edit} = await createSession('template_edit');
    const first = await build();

    await edit('b.component.html', '<p>b, edited</p>');
    const second = await build();

    expect(second.get('a.component.ts')).toBe(first.get('a.component.ts'));
    expect(second.get('dir.ts')).toBe(first.get('dir.ts'));
    expect(second.get('b.component.ts')).not.toBe(first.get('b.component.ts'));
    expect(second.get('b.component.ts')!.magicString.toString()).toContain('b, edited');
    analyzer.close();
  });

  it('streams only dirty chunks during analyzeOptimizedDelta', async () => {
    const {compiler, analyzer, build, edit} = await createSession('delta_stream_only_dirty');
    await build();

    await edit('b.component.html', '<p>b, edited</p>');
    const deltaChunks = [];
    for await (const chunk of compiler.analyzeOptimizedDelta()) {
      deltaChunks.push(chunk);
    }
    const streamedFiles = deltaChunks.flatMap((c) => c.files.map((f) => path.basename(f.filePath)));

    expect(streamedFiles).toEqual(['b.component.ts']);
    analyzer.close();
  });

  it("reprocesses a component when a dependency's public API changes", async () => {
    const {analyzer, build, edit} = await createSession('dependency_edit');
    const first = await build();

    await edit('dir.ts', FILES['dir.ts'].replace(`@Input() first = '';`, `@Input() second = '';`));
    const second = await build();

    expect(second.get('dir.ts')).not.toBe(first.get('dir.ts'));
    expect(second.get('a.component.ts')).not.toBe(first.get('a.component.ts'));
    expect(second.get('b.component.ts')).toBe(first.get('b.component.ts'));
    analyzer.close();
  });

  it('reprocesses everything when a file that is no known resource changes', async () => {
    const {compiler, analyzer, root, build} = await createSession('unknown_resource');
    const first = await build();
    compiler.recordSuccessfulEmit([
      path.join(root, 'a.component.ts'),
      path.join(root, 'b.component.ts'),
      path.join(root, 'dir.ts'),
    ]);

    await compiler.invalidateFiles([
      {filePath: path.join(root, 'theme.css'), updateType: FileUpdateType.Changed},
    ]);
    const second = await build();

    for (const [name, processed] of second) {
      expect(processed).withContext(name).not.toBe(first.get(name)!);
    }
    // Reprocessing produced the same output, so nothing has to be emitted again.
    const shouldEmit = compiler.createEmitFilter();
    expect(shouldEmit(path.join(root, 'a.component.ts'))).toBeFalse();
    expect(shouldEmit(path.join(root, 'b.component.ts'))).toBeFalse();
    expect(shouldEmit(path.join(root, 'dir.ts'))).toBeFalse();
    analyzer.close();
  });

  it('re-emits a component whose output changed through a dependency two imports away', async () => {
    const {compiler, analyzer, root, build, edit} = await createSession(
      'transitive_dependency',
      false,
      true,
      {
        'const.ts': `export const SEL = 'app-a';`,
        'barrel.ts': `export {SEL} from './const';`,
        'a.component.ts': `
          import {Component} from '@angular/core';
          import {SEL} from './barrel';
          @Component({selector: SEL, template: ''})
          export class AComponent {}
        `,
      },
    );
    const first = await build();
    expect(first.get('a.component.ts')!.magicString.toString()).toContain("'app-a'");
    compiler.recordSuccessfulEmit([
      path.join(root, 'a.component.ts'),
      path.join(root, 'b.component.ts'),
      path.join(root, 'dir.ts'),
      path.join(root, 'barrel.ts'),
      path.join(root, 'const.ts'),
    ]);

    // `a.component.ts` only imports `barrel.ts`, so `const.ts` is not among its static
    // dependencies, but its output depends on it all the same.
    await edit('const.ts', `export const SEL = 'app-a-v2';`);
    const second = await build();

    expect(second.get('a.component.ts')!.magicString.toString()).toContain("'app-a-v2'");
    const shouldEmit = compiler.createEmitFilter();
    expect(shouldEmit(path.join(root, 'a.component.ts'))).toBeTrue();
    expect(shouldEmit(path.join(root, 'b.component.ts'))).toBeFalse();
    analyzer.close();
  });

  it('re-binds the users of a component whose <ng-content> tags changed', async () => {
    const childTemplate = (slot: string) => `${slot}<ng-content></ng-content>`;
    const {compiler, analyzer, root, build, edit} = await createSession(
      'ng_content_change',
      false,
      true,
      {
        'tsconfig.json': JSON.stringify({
          compilerOptions: {},
          files: ['parent.component.ts', 'child.component.ts'],
        }),
        'child.component.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-child', templateUrl: './child.component.html'})
          export class ChildComponent {}
        `,
        // An `<ng-content>` that is commented out contributes no slot. A text match would find
        // it all the same and see no change once it is uncommented.
        'child.component.html': childTemplate('<!-- <ng-content select="span"></ng-content> -->'),
        'parent.component.ts': `
          import {Component} from '@angular/core';
          import {ChildComponent} from './child.component';
          @Component({
            selector: 'app-parent',
            imports: [ChildComponent],
            template: '<app-child>@if (show) {<span>a</span><b>b</b>}</app-child>',
          })
          export class ParentComponent {
            show = true;
          }
        `,
      },
    );
    const contentProjectionDiagnostics = () =>
      compiler.getDiagnostics().filter((diag) => diag.code === 8011);
    const first = await build();
    expect(contentProjectionDiagnostics()).toEqual([]);

    await edit('child.component.html', childTemplate('<ng-content select="span"></ng-content>'));
    const second = await build();

    expect(second.get('parent.component.ts')).not.toBe(first.get('parent.component.ts'));
    expect(contentProjectionDiagnostics().map((diag) => diag.messageText)).toEqual([
      jasmine.stringContaining('"span"'),
    ]);
    analyzer.close();
  });

  it('in verification mode, re-processes reusable files and accepts identical output', async () => {
    const {compiler, analyzer, root, build} = await createSession('verification', true);
    const first = await build();

    // Force a chunk containing a.component.ts to be re-processed without changing its inputs.
    const aPath = path.join(root, 'a.component.ts');
    const aMeta = (await compiler.getCachedMetadata(aPath))!;
    const secondA = await compiler.processFile(aPath, FILES['a.component.ts'], aMeta);

    // Nothing is reused, but nothing differs from what would have been.
    const firstA = first.get('a.component.ts')!;
    expect(secondA).not.toBe(firstA);
    expect(secondA.magicString.toString()).toBe(firstA.magicString.toString());
    analyzer.close();
  });

  it('reuses cached template parsing and target binding across delta passes for unchanged files', async () => {
    const {compiler, analyzer, root, build, edit} = await createSession('file_cache_reuse');
    await build();
    const aPath = path.join(root, 'a.component.ts');
    const bPath = path.join(root, 'b.component.ts');
    const firstAPrepared = compiler.fileCache.get(aPath)?.preparedTcbData;
    const firstBPrepared = compiler.fileCache.get(bPath)?.preparedTcbData;
    expect(firstAPrepared).toBeTruthy();
    expect(firstBPrepared).toBeTruthy();

    await edit('b.component.html', '<p>b, edited</p>');
    await build();

    expect(compiler.fileCache.get(aPath)?.preparedTcbData).toBe(firstAPrepared);
    expect(compiler.fileCache.get(bPath)?.preparedTcbData).not.toBe(firstBPrepared);
    analyzer.close();
  });

  it('reprocesses only the component whose template <link rel="stylesheet"> resource changed', async () => {
    const {compiler, analyzer, root, build, edit} = await createSession('linked_stylesheet');
    await fs.writeFile(path.join(root, 'linked.css'), '.linked { color: red; }');
    await edit('b.component.html', '<link rel="stylesheet" href="./linked.css"><p>b</p>');
    const first = await build();
    expect(first.get('b.component.ts')!.magicString.toString()).toContain('color: red');
    compiler.incremental.recordSuccessfulEmit([
      path.join(root, 'a.component.ts'),
      path.join(root, 'b.component.ts'),
      path.join(root, 'dir.ts'),
    ]);

    await fs.writeFile(path.join(root, 'linked.css'), '.linked { color: blue; }');
    await compiler.invalidateFiles([
      {filePath: path.join(root, 'linked.css'), updateType: FileUpdateType.Changed},
    ]);
    const second = await build();

    expect(second.get('a.component.ts')).toBe(first.get('a.component.ts'));
    expect(second.get('dir.ts')).toBe(first.get('dir.ts'));
    expect(second.get('b.component.ts')).not.toBe(first.get('b.component.ts'));
    expect(second.get('b.component.ts')!.magicString.toString()).toContain('color: blue');
    const shouldEmit = compiler.incremental.createEmitFilter();
    expect(shouldEmit(path.join(root, 'b.component.ts'))).toBeTrue();
    expect(shouldEmit(path.join(root, 'a.component.ts'))).toBeFalse();
    analyzer.close();
  });

  it('evicts files that leave the program closure on delta builds', async () => {
    const {compiler, analyzer, root, build, edit} = await createSession('removed_from_program');
    const first = await build();
    expect(first.has('b.component.ts')).toBeTrue();

    await edit(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: {},
        files: ['a.component.ts', 'dir.ts'],
      }),
    );
    const second = await build();

    expect(second.has('b.component.ts')).toBeFalse();
    expect(compiler.currentProcessedFiles.has(path.join(root, 'b.component.ts'))).toBeFalse();
    // The tsconfig is no resource: the files that stay keep their output.
    expect(second.get('a.component.ts')).toBe(first.get('a.component.ts'));
    expect(second.get('dir.ts')).toBe(first.get('dir.ts'));
    analyzer.close();
  });

  it('re-processes and re-emits all files when incremental is false', async () => {
    const {compiler, analyzer, root, build, edit} = await createSession(
      'incremental_disabled',
      false,
      false,
    );
    const first = await build();
    compiler.recordSuccessfulEmit([
      path.join(root, 'a.component.ts'),
      path.join(root, 'b.component.ts'),
      path.join(root, 'dir.ts'),
    ]);

    await edit('b.component.html', '<p>b, edited</p>');
    const second = await build();

    expect(second.get('a.component.ts')).not.toBe(first.get('a.component.ts')!);
    expect(second.get('dir.ts')).not.toBe(first.get('dir.ts')!);
    expect(second.get('b.component.ts')).not.toBe(first.get('b.component.ts')!);
    const shouldEmit = compiler.createEmitFilter();
    expect(shouldEmit(path.join(root, 'a.component.ts'))).toBeTrue();
    expect(shouldEmit(path.join(root, 'b.component.ts'))).toBeTrue();
    expect(shouldEmit(path.join(root, 'dir.ts'))).toBeTrue();
    analyzer.close();
  });

  it('produces the same output without fingerprinting or reuse when incremental is false', async () => {
    /** Processes every file through `prepareChunk` + `processFile`, keyed by base name. */
    const processAll = async (compiler: HybridCompiler, root: string): Promise<BuildOutputs> => {
      const outputs: BuildOutputs = new Map();
      for await (const chunk of compiler.analyzeOptimized()) {
        const chunkContext = await compiler.prepareChunk(chunk);
        for (const file of chunk.files) {
          const content = await fs.readFile(file.filePath, 'utf-8');
          outputs.set(
            path.basename(file.filePath),
            await compiler.processFile(file.filePath, content, file, chunkContext),
          );
        }
      }
      return outputs;
    };
    const incremental = await createSession('parity_incremental', false, true);
    const oneShot = await createSession('parity_one_shot', false, false);
    const incrementalOutputs = await processAll(incremental.compiler, incremental.root);
    const oneShotOutputs = await processAll(oneShot.compiler, oneShot.root);

    expect([...oneShotOutputs.keys()].sort()).toEqual([...incrementalOutputs.keys()].sort());
    expect(oneShotOutputs.get('a.component.ts')!.tcb?.code).toBeTruthy();
    // The two sessions live in different directories; compare their output modulo that.
    const normalize = (text: string | undefined, root: string) => text?.split(root).join('<root>');
    for (const [name, expected] of incrementalOutputs) {
      const actual = oneShotOutputs.get(name)!;
      expect(normalize(actual.magicString.toString(), oneShot.root))
        .withContext(name)
        .toBe(normalize(expected.magicString.toString(), incremental.root));
      expect(normalize(actual.tcb?.code, oneShot.root))
        .withContext(name)
        .toBe(normalize(expected.tcb?.code, incremental.root));
    }

    // Both bind the templates for this build, but only the incremental compiler keys that
    // binding for reuse in later builds.
    const boundState = (session: {compiler: HybridCompiler; root: string}) =>
      session.compiler.fileCache.get(path.join(session.root, 'a.component.ts'));
    expect(boundState(incremental)?.preparedTcbData).toBeTruthy();
    expect(boundState(incremental)?.boundFingerprint).toBeDefined();
    expect(boundState(oneShot)?.preparedTcbData).toBeTruthy();
    expect(boundState(oneShot)?.boundFingerprint).toBeUndefined();

    // Processing a file again with unchanged inputs reuses the cached output only when incremental.
    const reprocess = async (session: {compiler: HybridCompiler; root: string}) => {
      const aPath = path.join(session.root, 'a.component.ts');
      const aMeta = (await session.compiler.getCachedMetadata(aPath))!;
      return session.compiler.processFile(aPath, FILES['a.component.ts'], aMeta);
    };
    expect(await reprocess(incremental)).toBe(incrementalOutputs.get('a.component.ts')!);
    const oneShotPrepared = boundState(oneShot)?.preparedTcbData;
    const reprocessedOneShot = await reprocess(oneShot);
    expect(reprocessedOneShot).not.toBe(oneShotOutputs.get('a.component.ts')!);
    expect(boundState(oneShot)?.preparedTcbData).toBeTruthy();
    expect(boundState(oneShot)?.preparedTcbData).not.toBe(oneShotPrepared);
    expect(reprocessedOneShot.magicString.toString()).toBe(
      oneShotOutputs.get('a.component.ts')!.magicString.toString(),
    );

    incremental.analyzer.close();
    oneShot.analyzer.close();
  });

  async function createCustomSession(
    testName: string,
    projectFiles: Record<string, string>,
    optimize: boolean,
    incremental = true,
  ) {
    const tmpBase = process.env['TEST_TMPDIR'] || path.resolve(process.cwd(), '.tmp');
    const root = path.resolve(tmpBase, 'processed_file_reuse', testName);
    await fs.rm(root, {recursive: true, force: true});
    await fs.mkdir(root, {recursive: true});
    for (const [name, content] of Object.entries(projectFiles)) {
      const fullPath = path.join(root, name);
      await fs.mkdir(path.dirname(fullPath), {recursive: true});
      await fs.writeFile(fullPath, content);
    }
    const tracer = createTracer();
    const analyzer = await createAnalyzer(path.join(root, 'tsconfig.json'), {
      backend: 'wasm',
      wasmBinding: resolveWasmBinding(),
      optimize,
      nodeModulesPathOverride: resolveFixtureNodeModules(),
    });
    const compiler = new HybridCompiler(analyzer, {
      optimize,
      tcbConfig: buildTypeCheckingConfig({strictTemplates: true}),
      incremental,
      tracer,
    });
    return {root, analyzer, compiler, tracer};
  }

  for (const mode of ['updateFileContent', 'applyInvalidations'] as const) {
    it(`preserves local-mode cached metadata for early-cutoff files after ${mode}`, async () => {
      const localFiles: Record<string, string> = {
        'tsconfig.json': JSON.stringify({
          compilerOptions: {},
          angularCompilerOptions: {
            compilationMode: 'experimental-local',
            generateExtraImportsInLocalMode: true,
          },
          files: ['ext.d.ts', 'helper.ts', 'cmp.ts', 'mod.ts'],
        }),
        'ext.d.ts': `
          import * as i0 from '@angular/core';
          export declare class ExtModule {
            static ɵmod: i0.ɵɵNgModuleDeclaration<ExtModule, never, never, never>;
          }
        `,
        'helper.ts': `export function helper(): number { return 1; }\n`,
        'cmp.ts': `
          import {Component} from '@angular/core';
          import {helper} from './helper';
          @Component({
            selector: 'app-cmp',
            standalone: false,
            template: '<link rel="stylesheet" href="./linked.css"><p>{{n}}</p>',
          })
          export class Cmp {
            n = helper();
          }
        `,
        'mod.ts': `
          import {NgModule} from '@angular/core';
          import {Cmp} from './cmp';
          import {ExtModule} from './ext';
          @NgModule({declarations: [Cmp], imports: [ExtModule]})
          export class Mod {}
        `,
        'linked.css': '.linked { color: red; }',
      };
      const {root, analyzer, compiler, tracer} = await createCustomSession(
        `local_early_cutoff_${mode}`,
        localFiles,
        false,
      );
      try {
        const cmpPath = path.join(root, 'cmp.ts');
        const helperPath = path.join(root, 'helper.ts');
        const linkedCssPath = path.join(root, 'linked.css');

        const first = await compiler.compile();
        const firstCode = first.get(cmpPath)!.magicString.toString();
        expect(firstCode).toContain("import './ext';");
        expect(firstCode).toContain('// @ts-ignore');
        expect(firstCode).toContain('color: red');

        const updatedHelper = `export function helper(): number { return 2; } // updated\n`;
        await fs.writeFile(helperPath, updatedHelper);
        if (mode === 'updateFileContent') {
          await compiler.updateFileContent([{filePath: helperPath, content: updatedHelper}]);
        } else {
          const changes = [{filePath: helperPath, updateType: FileUpdateType.Changed}];
          const invalidated = await analyzer.invalidateFiles(changes);
          compiler.applyInvalidations(changes, invalidated);
        }
        await compiler.compile();

        expect(await compiler.getTypeCheckIdMap(cmpPath)).not.toBeNull();
        const cachedMetadata = await compiler.getCachedMetadata(cmpPath);
        expect(cachedMetadata?.classes[0]?.component?.localCompilationExtraImports).toContain(
          './ext',
        );

        await fs.writeFile(linkedCssPath, '.linked { color: blue; }');
        tracer.take();
        const cssChanges = [{filePath: linkedCssPath, updateType: FileUpdateType.Changed}];
        if (mode === 'updateFileContent') {
          await compiler.invalidateFiles(cssChanges);
        } else {
          const invalidatedCss = await analyzer.invalidateFiles(cssChanges);
          compiler.applyInvalidations(cssChanges, invalidatedCss);
        }
        const third = await compiler.compile();
        const thirdCode = third.get(cmpPath)!.magicString.toString();
        expect(thirdCode).toContain('color: blue');
        expect(thirdCode).toContain('// @ts-ignore');
        expect(thirdCode).toContain("import './ext';");
        expect(tracer.take().summary.node.counters['TemplatesParsed'] ?? 0).toBe(0);
      } finally {
        analyzer.close();
      }
    });

    it(`preserves cached metadata for early-cutoff dependencies after ${mode}`, async () => {
      const optFiles: Record<string, string> = {
        'tsconfig.json': JSON.stringify({
          compilerOptions: {},
          files: ['dir.ts', 'child.ts', 'parent.ts'],
        }),
        'dir.ts': `
          import {Directive, Input} from '@angular/core';
          @Directive({selector: '[dir]'})
          export class Dir {
            @Input() first = '';
            private helper(): number { return 1; }
          }
        `,
        'child.ts': `
          import {Component} from '@angular/core';
          import {Dir} from './dir';
          @Component({
            selector: 'app-child',
            imports: [Dir],
            template: '<div dir [first]="v"><ng-content select="[slot]"></ng-content></div>',
          })
          export class ChildCmp {
            v = 'a';
          }
        `,
        'parent.ts': `
          import {Component} from '@angular/core';
          import {ChildCmp} from './child';
          @Component({
            selector: 'app-parent',
            imports: [ChildCmp],
            template: '<app-child><span slot>hi</span></app-child>',
          })
          export class ParentCmp {}
        `,
      };
      const {root, analyzer, compiler, tracer} = await createCustomSession(
        `opt_early_cutoff_${mode}`,
        optFiles,
        true,
      );
      try {
        const dirPath = path.join(root, 'dir.ts');
        const childPath = path.join(root, 'child.ts');
        const parentPath = path.join(root, 'parent.ts');

        const first = await compiler.compile();
        const firstChildPrepared = compiler.fileCache.get(childPath)?.preparedTcbData;
        const parentMetadata = (await compiler.getCachedMetadata(parentPath))!;
        expect(firstChildPrepared).toBeTruthy();

        const updatedDir = optFiles['dir.ts'].replace('return 1;', 'return 2;');
        await fs.writeFile(dirPath, updatedDir);
        if (mode === 'updateFileContent') {
          await compiler.updateFileContent([{filePath: dirPath, content: updatedDir}]);
        } else {
          // Include a non-program `.ts` file in the same batch without `canonicalPaths` to ensure
          // it does not wipe cached bindings for early-cutoff program files.
          const unrelatedPath = path.join(root, 'unrelated.ts');
          await fs.writeFile(unrelatedPath, 'export const UNRELATED = 1;\n');
          const changes = [
            {filePath: dirPath, updateType: FileUpdateType.Changed},
            {filePath: unrelatedPath, updateType: FileUpdateType.Created},
          ];
          const invalidated = await analyzer.invalidateFiles(changes);
          compiler.applyInvalidations(changes, invalidated);
        }
        await compiler.compile();

        expect(compiler.fileCache.get(childPath)?.preparedTcbData).toBe(firstChildPrepared);
        tracer.take();
        const reprocessedParent = await compiler.processFile(
          parentPath,
          optFiles['parent.ts'],
          parentMetadata,
        );
        expect(reprocessedParent).toBe(first.get(parentPath)!);
        expect(tracer.take().summary.node.counters['FilesReused']).toBeGreaterThan(0);
      } finally {
        analyzer.close();
      }
    });
  }

  it('preserves program fileCache on early cutoff after init() while evicting loose files', async () => {
    const lsFiles: Record<string, string> = {
      'tsconfig.json': JSON.stringify({
        compilerOptions: {},
        files: ['dir.ts', 'child.ts', 'cmp.ts'],
      }),
      'dir.ts': `
        import {Directive, Input} from '@angular/core';
        @Directive({selector: '[dir]'})
        export class Dir {
          @Input() first = '';
          private helper(): number { return 1; }
        }
      `,
      'child.ts': `
        import {Component} from '@angular/core';
        @Component({
          selector: 'app-child',
          template: '<ng-content select="[slot-a]"></ng-content>',
        })
        export class ChildCmp {}
      `,
      'cmp.ts': `
        import {Component} from '@angular/core';
        import {ChildCmp} from './child';
        import {Dir} from './dir';
        @Component({
          selector: 'app-cmp',
          imports: [Dir, ChildCmp],
          template: '<div dir [first]="v"></div><app-child><span slot-a>x</span></app-child>',
        })
        export class Cmp {
          v = 'a';
        }
      `,
      'loose.ts': `
        import {Component} from '@angular/core';
        import {Dir} from './dir';
        @Component({
          selector: 'app-loose',
          imports: [Dir],
          template: '<div dir [first]="v" [second]="v"></div>',
        })
        export class LooseCmp {
          v = 'a';
        }
      `,
    };
    const {root, analyzer, compiler} = await createCustomSession(
      'ls_init_early_cutoff',
      lsFiles,
      true,
    );
    try {
      await compiler.init();
      const dirPath = path.join(root, 'dir.ts');
      const childPath = path.join(root, 'child.ts');
      const cmpPath = path.join(root, 'cmp.ts');
      const loosePath = path.join(root, 'loose.ts');

      expect(await compiler.getTcbForFile(cmpPath)).toContain('_t1.first');
      const initialLooseTcb = await compiler.getTcbForFile(loosePath);
      expect(initialLooseTcb).toContain('_t1.first');
      expect(initialLooseTcb).not.toContain('_t1.second');
      const firstCmpPrepared = compiler.fileCache.get(cmpPath)?.preparedTcbData;
      expect(firstCmpPrepared).toBeTruthy();
      expect(compiler.fileCache.has(loosePath)).toBeTrue();

      // Private-method edit on `dir.ts`: `cmp.ts` (program file) keeps its binding via early
      // cutoff, while `loose.ts` (outside the program) is evicted eagerly.
      const privateEdit = lsFiles['dir.ts'].replace('return 1;', 'return 2;');
      await fs.writeFile(dirPath, privateEdit);
      await compiler.updateFileContent([{filePath: dirPath, content: privateEdit}]);
      expect(compiler.fileCache.get(cmpPath)?.preparedTcbData).toBe(firstCmpPrepared);
      expect(compiler.fileCache.has(loosePath)).toBeFalse();

      // Editing `child.ts`'s `<ng-content>` selector must still refresh `cmp.ts`'s bound target.
      const childUpdated = lsFiles['child.ts'].replace('slot-a', 'slot-b');
      await fs.writeFile(childPath, childUpdated);
      await compiler.updateFileContent([{filePath: childPath, content: childUpdated}]);
      const componentMetadata = (await compiler.getClassMetadata(cmpPath))!;
      const classKey = makeClassKey('Cmp', componentMetadata.classes[0].span.start);
      const afterNgContent = await compiler.getBoundTarget(cmpPath, classKey);
      const childDir = afterNgContent!.getUsedDirectives().find((d) => d.name === 'ChildCmp');
      expect(childDir?.ngContentSelectors).toEqual(['[slot-b]']);

      // Public `@Input()` edit on `dir.ts` updates TCBs for both program and loose files.
      expect(await compiler.getTcbForFile(loosePath)).toContain('_t1.first');
      const publicEdit = privateEdit.replace("@Input() first = '';", "@Input() second = '';");
      await fs.writeFile(dirPath, publicEdit);
      await compiler.updateFileContent([{filePath: dirPath, content: publicEdit}]);
      expect(await compiler.getTcbForFile(cmpPath)).not.toContain('_t1.first');
      const updatedLooseTcb = await compiler.getTcbForFile(loosePath);
      expect(updatedLooseTcb).not.toContain('_t1.first');
      expect(updatedLooseTcb).toContain('_t1.second');
    } finally {
      analyzer.close();
    }
  });

  it('evicts removed program files that become loose files after init()', async () => {
    const projectFiles: Record<string, string> = {
      'tsconfig.json': JSON.stringify({
        compilerOptions: {},
        files: ['dir.ts', 'cmp.ts'],
      }),
      'dir.ts': `
        import {Directive, Input} from '@angular/core';
        @Directive({selector: '[dir]'})
        export class Dir {
          @Input() first = '';
        }
      `,
      'cmp.ts': `
        import {Component} from '@angular/core';
        import {Dir} from './dir';
        @Component({
          selector: 'app-cmp',
          imports: [Dir],
          template: '<div dir [first]="v" [second]="v"></div>',
        })
        export class Cmp {
          v = 'a';
        }
      `,
    };
    const {root, analyzer, compiler} = await createCustomSession(
      'ls_init_removed_program_file',
      projectFiles,
      true,
    );
    try {
      await compiler.init();
      const dirPath = path.join(root, 'dir.ts');
      const cmpPath = path.join(root, 'cmp.ts');

      // Drop `cmp.ts` from the program, then bind it as a loose file.
      await compiler.setEntryPoints([dirPath]);
      const beforeTcb = await compiler.getTcbForFile(cmpPath);
      expect(beforeTcb).toContain('_t1.first');
      expect(beforeTcb).not.toContain('_t1.second');

      // Editing `dir.ts` must evict `cmp.ts` (now loose) even though it was once in `init()`.
      const updatedDir = projectFiles['dir.ts'].replace(
        "@Input() first = '';",
        "@Input() second = '';",
      );
      await fs.writeFile(dirPath, updatedDir);
      await compiler.updateFileContent([{filePath: dirPath, content: updatedDir}]);

      const afterTcb = await compiler.getTcbForFile(cmpPath);
      expect(afterTcb).not.toContain('_t1.first');
      expect(afterTcb).toContain('_t1.second');
    } finally {
      analyzer.close();
    }
  });

  it('refreshes ngContentSelectors after init() when incremental is false', async () => {
    const projectFiles: Record<string, string> = {
      'tsconfig.json': JSON.stringify({
        compilerOptions: {},
        files: ['child.ts', 'parent.ts'],
      }),
      'child.ts': `
        import {Component} from '@angular/core';
        @Component({
          selector: 'app-child',
          template: '<ng-content select="[slot-a]"></ng-content>',
        })
        export class ChildCmp {}
      `,
      'parent.ts': `
        import {Component} from '@angular/core';
        import {ChildCmp} from './child';
        @Component({
          selector: 'app-parent',
          imports: [ChildCmp],
          template: '<app-child><span slot-a>x</span></app-child>',
        })
        export class ParentCmp {}
      `,
    };
    const {root, analyzer, compiler} = await createCustomSession(
      'ls_init_non_incremental_ng_content',
      projectFiles,
      true,
      false,
    );
    try {
      await compiler.init();
      const childPath = path.join(root, 'child.ts');
      const parentPath = path.join(root, 'parent.ts');
      const parentMetadata = (await compiler.getClassMetadata(parentPath))!;
      const classKey = makeClassKey('ParentCmp', parentMetadata.classes[0].span.start);

      const before = await compiler.getBoundTarget(parentPath, classKey);
      expect(before!.getUsedDirectives()[0].ngContentSelectors).toEqual(['[slot-a]']);

      const updatedChild = projectFiles['child.ts'].replace('slot-a', 'slot-b');
      await fs.writeFile(childPath, updatedChild);
      await compiler.updateFileContent([{filePath: childPath, content: updatedChild}]);

      const after = await compiler.getBoundTarget(parentPath, classKey);
      expect(after!.getUsedDirectives()[0].ngContentSelectors).toEqual(['[slot-b]']);
    } finally {
      analyzer.close();
    }
  });

  it('evicts stale sourceContent when applyInvalidations receives a symlinked .ts path without canonicalPaths', async () => {
    const tmpBase = process.env['TEST_TMPDIR'] || path.resolve(process.cwd(), '.tmp');
    const baseDir = path.resolve(tmpBase, 'processed_file_reuse', 'symlink_apply_invalidations');
    await fs.rm(baseDir, {recursive: true, force: true});
    const realRoot = path.join(baseDir, 'real');
    const linkRoot = path.join(baseDir, 'link');
    await fs.mkdir(realRoot, {recursive: true});
    await fs.symlink(realRoot, linkRoot, 'dir');

    const canonicalRoot = await fs.realpath(realRoot);
    const appPath = path.join(canonicalRoot, 'app.ts');
    const symlinkAppPath = path.join(linkRoot, 'app.ts');
    const appSource = (template: string) => `
      import {Component} from '@angular/core';
      @Component({selector: 'app-root', template: '${template}'})
      export class AppComponent {}
    `;
    await fs.writeFile(
      path.join(canonicalRoot, 'tsconfig.json'),
      JSON.stringify({compilerOptions: {}, files: ['app.ts']}),
    );
    await fs.writeFile(appPath, appSource('<p>v1</p>'));

    const analyzer = await createAnalyzer(path.join(canonicalRoot, 'tsconfig.json'), {
      backend: 'wasm',
      wasmBinding: resolveWasmBinding(),
      optimize: true,
      nodeModulesPathOverride: resolveFixtureNodeModules(),
    });
    const compiler = new HybridCompiler(analyzer, {
      optimize: true,
      tcbConfig: buildTypeCheckingConfig({strictTemplates: true}),
      incremental: true,
    });
    try {
      const first = await compiler.compile();
      expect(first.get(appPath)!.magicString.toString()).toContain('v1');

      await fs.writeFile(appPath, appSource('<p>v2-updated-template</p>'));
      const changes = [{filePath: symlinkAppPath, updateType: FileUpdateType.Changed}];
      const invalidated = await analyzer.invalidateFiles(changes);
      compiler.applyInvalidations(changes, invalidated);

      const second = await compiler.compile();
      expect(second.get(appPath)!.magicString.toString()).toContain('v2-updated-template');
      expect(second.get(appPath)!.magicString.toString()).not.toContain('v1');
    } finally {
      analyzer.close();
      await fs.rm(baseDir, {recursive: true, force: true});
    }
  });

  it('re-emits remote scoping when an external helper edit changes intra-chunk staticEdges', async () => {
    const projectFiles: Record<string, string> = {
      'tsconfig.json': JSON.stringify({
        compilerOptions: {},
        files: ['cmp_a.ts', 'cmp_b.ts', 'cmp_c.ts', 'mods.ts', 'helper.ts'],
      }),
      'helper.ts': `export function helper(): string { return 'v1'; }\n`,
      'cmp_a.ts': `
        import {Component} from '@angular/core';
        @Component({selector: 'cmp-a', standalone: false, template: '<cmp-b></cmp-b>'})
        export class CmpA {}
      `,
      'cmp_b.ts': `
        import {Component} from '@angular/core';
        import {helper} from './helper';
        @Component({selector: 'cmp-b', standalone: false, template: '<p>{{v}}</p>'})
        export class CmpB {
          v = helper();
        }
      `,
      'cmp_c.ts': `
        import {Component} from '@angular/core';
        @Component({selector: 'cmp-c', standalone: false, template: '<cmp-a></cmp-a>'})
        export class CmpC {}
      `,
      'mods.ts': `
        import {NgModule} from '@angular/core';
        import {CmpA} from './cmp_a';
        import {CmpB} from './cmp_b';
        import {CmpC} from './cmp_c';
        @NgModule({declarations: [CmpA, CmpB], exports: [CmpA]})
        export class Mod1 {}
        @NgModule({declarations: [CmpC], imports: [Mod1]})
        export class Mod2 {}
      `,
    };
    const {root, analyzer, compiler} = await createCustomSession(
      'static_edges_remote_scoping',
      projectFiles,
      true,
    );
    try {
      const helperPath = path.join(root, 'helper.ts');
      const modsPath = path.join(root, 'mods.ts');

      const first = await compiler.compile();
      expect(first.get(modsPath)!.magicString.toString()).not.toContain('ɵɵsetComponentScope');

      const helperWithCycle = `import {CmpC} from './cmp_c';\nexport function helper(): string { return CmpC.name; }\n`;
      await fs.writeFile(helperPath, helperWithCycle);
      await compiler.updateFileContent([{filePath: helperPath, content: helperWithCycle}]);
      const second = await compiler.compile();
      expect(second.get(modsPath)!.magicString.toString()).toContain('ɵɵsetComponentScope');

      const helperWithoutCycle = `export function helper(): string { return 'v2'; }\n`;
      await fs.writeFile(helperPath, helperWithoutCycle);
      await compiler.updateFileContent([{filePath: helperPath, content: helperWithoutCycle}]);
      const third = await compiler.compile();
      expect(third.get(modsPath)!.magicString.toString()).not.toContain('ɵɵsetComponentScope');
    } finally {
      analyzer.close();
    }
  });

  for (const driver of ['compile', 'run'] as const) {
    it(`refreshes dependency ngContentSelectors and NG8011 after external template edit via applyInvalidations (${driver})`, async () => {
      const projectFiles: Record<string, string> = {
        'tsconfig.json': JSON.stringify({
          compilerOptions: {},
          files: ['mods.ts', 'parent.ts', 'child.ts'],
        }),
        'mods.ts': `
          import {NgModule} from '@angular/core';
          import {ChildCmp} from './child';
          import {ParentCmp} from './parent';
          @NgModule({declarations: [ParentCmp, ChildCmp]})
          export class Mod {}
        `,
        'child.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'app-child', standalone: false, templateUrl: './child.html'})
          export class ChildCmp {}
        `,
        'child.html': '<ng-content select="[slot-a]"></ng-content>',
        'parent.ts': `
          import {Component} from '@angular/core';
          @Component({
            selector: 'app-parent',
            standalone: false,
            template: '<app-child>@if (show) {<span slot-b>x</span><span slot-b>y</span>}</app-child>',
          })
          export class ParentCmp {
            show = true;
          }
        `,
      };
      const {root, analyzer, compiler} = await createCustomSession(
        `external_template_ng_content_${driver}`,
        projectFiles,
        true,
      );
      const build = async () => {
        if (driver === 'compile') {
          await compiler.compile();
        } else {
          await run(compiler, {inPlace: true, rootDir: root, keepAnalyzerAlive: true});
        }
      };
      try {
        const parentPath = path.join(root, 'parent.ts');
        const childHtmlPath = path.join(root, 'child.html');
        const parentNg8011 = () =>
          compiler.getDiagnostics().filter((d) => d.code === 8011 && d.filePath === parentPath);
        const parentNgContentSelectors = async () => {
          const parentMetadata = (await compiler.getClassMetadata(parentPath))!;
          const classKey = makeClassKey('ParentCmp', parentMetadata.classes[0].span.start);
          const boundTarget = await compiler.getBoundTarget(parentPath, classKey);
          return boundTarget!.getUsedDirectives().map((d) => d.ngContentSelectors);
        };

        await build();
        expect(parentNg8011()).toEqual([]);
        expect(await parentNgContentSelectors()).toEqual([['[slot-a]']]);

        await fs.writeFile(childHtmlPath, '<ng-content select="[slot-b]"></ng-content>');
        const changes = [{filePath: childHtmlPath, updateType: FileUpdateType.Changed}];
        const invalidated = await analyzer.invalidateFiles(changes);
        compiler.applyInvalidations(changes, invalidated);
        await build();

        expect(parentNg8011().length).toBe(2);
        expect(await parentNgContentSelectors()).toEqual([['[slot-b]']]);
      } finally {
        analyzer.close();
      }
    });
  }

  it('refreshes dependency ngContentSelectors and NG8011 after imported template constant edit via applyInvalidations', async () => {
    const projectFiles: Record<string, string> = {
      'tsconfig.json': JSON.stringify({
        compilerOptions: {},
        files: ['mods.ts', 'parent.ts', 'child.ts', 'tpl.d.ts'],
      }),
      'tpl.d.ts': `export declare const CHILD_TEMPLATE = '<ng-content select="[slot-a]"></ng-content>';\n`,
      'mods.ts': `
        import {NgModule} from '@angular/core';
        import {ChildCmp} from './child';
        import {ParentCmp} from './parent';
        @NgModule({declarations: [ParentCmp, ChildCmp]})
        export class Mod {}
      `,
      'child.ts': `
        import {Component} from '@angular/core';
        import {CHILD_TEMPLATE} from './tpl';
        @Component({selector: 'app-child', standalone: false, template: CHILD_TEMPLATE})
        export class ChildCmp {}
      `,
      'parent.ts': `
        import {Component} from '@angular/core';
        @Component({
          selector: 'app-parent',
          standalone: false,
          template: '<app-child>@if (show) {<span slot-b>x</span><span slot-b>y</span>}</app-child>',
        })
        export class ParentCmp {
          show = true;
        }
      `,
    };
    const {root, analyzer, compiler} = await createCustomSession(
      'imported_template_constant_ng_content',
      projectFiles,
      true,
    );
    try {
      const parentPath = path.join(root, 'parent.ts');
      const templateDtsPath = path.join(root, 'tpl.d.ts');
      const parentNg8011 = () =>
        compiler.getDiagnostics().filter((d) => d.code === 8011 && d.filePath === parentPath);
      const parentNgContentSelectors = async () => {
        const parentMetadata = (await compiler.getClassMetadata(parentPath))!;
        const classKey = makeClassKey('ParentCmp', parentMetadata.classes[0].span.start);
        const boundTarget = await compiler.getBoundTarget(parentPath, classKey);
        return boundTarget!.getUsedDirectives().map((d) => d.ngContentSelectors);
      };

      await compiler.compile();
      expect(parentNg8011()).toEqual([]);
      expect(await parentNgContentSelectors()).toEqual([['[slot-a]']]);

      await fs.writeFile(
        templateDtsPath,
        `export declare const CHILD_TEMPLATE = '<ng-content select="[slot-b]"></ng-content>';\n`,
      );
      const changes = [{filePath: templateDtsPath, updateType: FileUpdateType.Changed}];
      const invalidated = await analyzer.invalidateFiles(changes);
      compiler.applyInvalidations(changes, invalidated);
      await compiler.compile();

      expect(parentNg8011().length).toBe(2);
      expect(await parentNgContentSelectors()).toEqual([['[slot-b]']]);
    } finally {
      analyzer.close();
    }
  });
});
