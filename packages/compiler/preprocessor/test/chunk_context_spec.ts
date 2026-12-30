/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  createAnalyzer,
  FileUpdateType,
  type AnalysisResult,
  type AnalyzerHost,
  type CompilationChunk,
  type FileInvalidation,
  type FileUpdate,
  type IAnalyzer,
  type ModuleRef,
  type NgDiagnostic,
  type ResolvedResource,
  type TemplateUsage,
} from '@angular/compiler/analysis';
import {createHybridCompiler, HybridCompiler} from '@angular/compiler/preprocessing';

import {createTracer} from '../src/perf.js';
import type {ClassMetadata} from '../src/types.js';

function componentClass(className: string, template = '<span>hi</span>'): ClassMetadata {
  return {
    symbolId: 1,
    span: {start: 0, end: 10},
    decoratedSpan: {start: 0, end: 10},
    nameSpan: {start: 0, end: className.length},
    className,
    laterDeclarationReferences: [],
    component: {
      className,
      selector: `app-${className.toLowerCase()}`,
      template,
      templateDynamic: false,
      standalone: true,
      hostProperties: [],
      isJit: false,
      isPoisoned: false,
    },
    fields: [],
    inputs: [],
    outputs: [],
    queries: [],
    viewQueries: [],
    removalSpans: [],
    nocollapseInsertions: [],
    coercionMembers: '',
    hostBindings: [],
    hostListeners: [],
    hasNgTemplateContextGuard: false,
    ngTemplateGuards: [],
    hasNgFieldDirective: false,
    publicMethods: [],
    usesInheritance: false,
    usesOnChanges: false,
    isExported: true,
    hasNonExportedBounds: false,
    hasNonAngularClassDecorators: false,
  };
}

function analysisResult(
  fileId: number,
  filePath: string,
  options: {
    classes?: ClassMetadata[];
    diagnostics?: NgDiagnostic[];
    idKind?: 'path' | 'virtual';
  } = {},
): AnalysisResult {
  return {
    fileId,
    filePath,
    ...(options.idKind !== undefined ? {idKind: options.idKind} : {}),
    importsEnd: 0,
    classes: options.classes ?? [],
    imports: [],
    typeOnlyExports: [],
    diagnostics: options.diagnostics ?? [],
    signalDebugNames: [],
  };
}

class FakeAnalyzer implements IAnalyzer {
  fullChunks: CompilationChunk[] = [];
  deltaQueue: Array<{chunks: CompilationChunk[]; error?: Error}> = [];
  fileContents = new Map<string, string>();
  getFileContentCalls: string[] = [];
  getFileContentHook?: (filePath: string) => Promise<string>;
  canonicalPathsCalls: string[][] = [];
  canonicalPathsImpl?: (paths: string[]) => Promise<string[]>;
  clearResolutionCacheInvalidated: string[] = [];

  async *analyze(): AsyncGenerator<CompilationChunk> {
    for (const chunk of this.fullChunks) {
      yield chunk;
    }
  }

  async *analyzeOptimized(): AsyncGenerator<CompilationChunk> {
    for (const chunk of this.fullChunks) {
      yield chunk;
    }
  }

  async *analyzeDelta(): AsyncGenerator<CompilationChunk> {
    yield* this.runDelta();
  }

  async *analyzeOptimizedDelta(): AsyncGenerator<CompilationChunk> {
    yield* this.runDelta();
  }

  private async *runDelta(): AsyncGenerator<CompilationChunk> {
    const next = this.deltaQueue.shift();
    if (!next) {
      return;
    }
    for (const chunk of next.chunks) {
      yield chunk;
    }
    if (next.error) {
      throw next.error;
    }
  }

  async getMetadataForFile(file: ModuleRef): Promise<AnalysisResult | null> {
    const id = typeof file === 'string' ? file : file.id;
    for (const chunk of this.fullChunks) {
      const match = chunk.files.find((f) => f.filePath === id);
      if (match) {
        return match;
      }
    }
    return null;
  }

  async updateFileContent(updates: FileUpdate[]): Promise<string[]> {
    for (const u of updates) {
      this.fileContents.set(u.filePath, u.content);
    }
    return updates.map((u) => u.filePath);
  }

  async invalidateFiles(updates: FileInvalidation[]): Promise<string[]> {
    return updates.map((u) => u.filePath);
  }

  async setEntryPoints(_entryPoints: ModuleRef[]): Promise<string[]> {
    return [];
  }

  async clearResolutionCache(): Promise<string[]> {
    return [...this.clearResolutionCacheInvalidated];
  }

  async getTsFileForTemplate(_templatePath: ModuleRef): Promise<TemplateUsage[] | null> {
    return null;
  }

  async getFileContent(filePath: string): Promise<string> {
    this.getFileContentCalls.push(filePath);
    if (this.getFileContentHook) {
      return this.getFileContentHook(filePath);
    }
    return this.fileContents.get(filePath) ?? `export class Stub {}`;
  }

  async readResource(_containingFile: string, _url: string): Promise<ResolvedResource | null> {
    return null;
  }

  canonicalPaths = async (paths: string[]): Promise<string[]> => {
    this.canonicalPathsCalls.push([...paths]);
    if (this.canonicalPathsImpl) {
      return this.canonicalPathsImpl(paths);
    }
    return paths;
  };

  close(): void {}
}

function deferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

describe('HybridCompiler.getChunkContext (unit)', () => {
  it('returns undefined before analysis or for files outside analyzed chunks', async () => {
    const analyzer = new FakeAnalyzer();
    const aPath = '/app/a.ts';
    analyzer.fullChunks = [{files: [analysisResult(1, aPath, {classes: [componentClass('A')]})]}];
    const compiler = new HybridCompiler(analyzer, {optimize: true});

    expect(await compiler.getChunkContext(aPath)).toBeUndefined();

    await compiler.init();
    expect(await compiler.getChunkContext(aPath)).toBeDefined();
    expect(await compiler.getChunkContext('/app/unknown.ts')).toBeUndefined();
  });

  it('deduplicates concurrent getChunkContext calls for sibling files in the same chunk', async () => {
    const analyzer = new FakeAnalyzer();
    const aPath = '/app/a.ts';
    const bPath = '/app/b.ts';
    analyzer.fullChunks = [
      {
        files: [
          analysisResult(1, aPath, {classes: [componentClass('A')]}),
          analysisResult(2, bPath, {classes: [componentClass('B')]}),
        ],
      },
    ];

    const gate = deferred<void>();
    analyzer.getFileContentHook = async (filePath) => {
      await gate.promise;
      return `export class ${filePath.endsWith('a.ts') ? 'A' : 'B'} {}`;
    };

    const compiler = new HybridCompiler(analyzer, {optimize: true});
    for await (const _ of compiler.analyzeOptimized()) {
    }

    const first = compiler.getChunkContext(aPath);
    const second = compiler.getChunkContext(bPath);
    gate.resolve();

    const [ctxA, ctxB] = await Promise.all([first, second]);
    expect(ctxA).toBeDefined();
    expect(ctxB).toBe(ctxA);
    expect(analyzer.getFileContentCalls.sort()).toEqual([aPath, bPath]);

    // Subsequent calls hit the cache without re-reading files.
    expect(await compiler.getChunkContext(aPath)).toBe(ctxA);
    expect(analyzer.getFileContentCalls.length).toBe(2);
  });

  it('reuses a ChunkContext pre-populated by an explicit prepareChunk call', async () => {
    const analyzer = new FakeAnalyzer();
    const aPath = '/app/a.ts';
    const chunk: CompilationChunk = {
      files: [analysisResult(1, aPath, {classes: [componentClass('A')]})],
    };
    analyzer.fullChunks = [chunk];

    const compiler = new HybridCompiler(analyzer, {optimize: true});
    const prepared = await compiler.prepareChunk(chunk);
    expect(analyzer.getFileContentCalls).toEqual([aPath]);

    const fromHelper = await compiler.getChunkContext(aPath);
    expect(fromHelper).toBe(prepared);
    expect(analyzer.getFileContentCalls).toEqual([aPath]);
  });

  it('evicts a rejected prepareChunk promise so a subsequent getChunkContext can retry', async () => {
    const analyzer = new FakeAnalyzer();
    const aPath = '/app/a.ts';
    analyzer.fullChunks = [{files: [analysisResult(1, aPath, {classes: [componentClass('A')]})]}];

    let attempt = 0;
    analyzer.getFileContentHook = async () => {
      attempt++;
      if (attempt === 1) {
        throw new Error('transient host failure');
      }
      return 'export class A {}';
    };

    const compiler = new HybridCompiler(analyzer, {optimize: true});
    await compiler.init();

    await expectAsync(compiler.getChunkContext(aPath)).toBeRejectedWithError(
      /transient host failure/,
    );

    const recovered = await compiler.getChunkContext(aPath);
    expect(recovered).toBeDefined();
    expect(attempt).toBe(2);
  });

  it('resolves non-canonical paths via canonicalPaths and skips canonicalPaths for virtual IDs', async () => {
    const analyzer = new FakeAnalyzer();
    const realPath = '/private/app/a.ts';
    const virtualId = '\0virtual:cmp.ts';
    const absoluteVirtualId = '/virtual/missing.ts';
    analyzer.fullChunks = [
      {files: [analysisResult(1, realPath, {classes: [componentClass('A')]})]},
      {files: [analysisResult(2, virtualId, {classes: [componentClass('V')], idKind: 'virtual'})]},
    ];
    analyzer.canonicalPathsImpl = async (paths) =>
      paths.map((p) => p.replace(/^\/app\//, '/private/app/'));

    const compiler = new HybridCompiler(analyzer, {optimize: true});
    await compiler.init();
    // Register an absolute-looking virtual ID that is not present in any analyzed chunk.
    analyzer.deltaQueue.push({chunks: []});
    await compiler.updateFileContent([
      {filePath: absoluteVirtualId, content: '', idKind: 'virtual'},
    ]);
    analyzer.canonicalPathsCalls.length = 0;

    const ctx = await compiler.getChunkContext('/app/a.ts');
    expect(ctx).toBeDefined();
    expect(ctx?.metadataMap.has(realPath)).toBe(true);
    expect(analyzer.canonicalPathsCalls).toEqual([['/app/a.ts']]);

    analyzer.canonicalPathsCalls.length = 0;
    const virtualCtx = await compiler.getChunkContext(virtualId);
    expect(virtualCtx).toBeDefined();
    expect(virtualCtx?.metadataMap.has(virtualId)).toBe(true);
    expect(await compiler.getChunkContext('\0virtual:missing.ts')).toBeUndefined();
    expect(await compiler.getChunkContext(absoluteVirtualId)).toBeUndefined();
    expect(analyzer.canonicalPathsCalls).toEqual([]);
  });

  it('evicts cached ChunkContext on invalidateFiles, FileUpdateType.Deleted, applyInvalidations, clearResolutionCache, and failed updates', async () => {
    const analyzer = new FakeAnalyzer();
    const aPath = '/app/a.ts';
    const bPath = '/app/b.ts';
    const initialChunk: CompilationChunk = {
      files: [
        analysisResult(1, aPath, {classes: [componentClass('A')]}),
        analysisResult(2, bPath, {classes: [componentClass('B')]}),
      ],
    };
    analyzer.fullChunks = [initialChunk];

    const compiler = new HybridCompiler(analyzer, {optimize: true});
    await compiler.init();
    const firstCtx = await compiler.getChunkContext(aPath);
    expect(firstCtx).toBeDefined();

    // `applyInvalidations` drops the cached context even without running a delta pass.
    compiler.applyInvalidations([{filePath: aPath, updateType: FileUpdateType.Changed}], [aPath]);
    const afterApply = await compiler.getChunkContext(aPath);
    expect(afterApply).toBeDefined();
    expect(afterApply).not.toBe(firstCtx);

    // `clearResolutionCache` evicts chunks for invalidated files.
    analyzer.clearResolutionCacheInvalidated = [aPath];
    analyzer.deltaQueue.push({
      chunks: [
        {
          files: [
            analysisResult(1, aPath, {classes: [componentClass('A', '<span>v2</span>')]}),
            analysisResult(2, bPath, {classes: [componentClass('B')]}),
          ],
        },
      ],
    });
    await compiler.clearResolutionCache();
    for await (const _ of compiler.analyzeOptimizedDelta()) {
    }
    const afterClear = await compiler.getChunkContext(aPath);
    expect(afterClear).toBeDefined();
    expect(afterClear).not.toBe(afterApply);

    // Deleting one member of a multi-file chunk evicts the deleted file AND invalidates the
    // cached context for surviving siblings.
    analyzer.deltaQueue.push({chunks: []});
    await compiler.invalidateFiles([{filePath: bPath, updateType: FileUpdateType.Deleted}]);
    expect(await compiler.getChunkContext(bPath)).toBeUndefined();
    const afterSiblingDelete = await compiler.getChunkContext(aPath);
    expect(afterSiblingDelete).toBeDefined();
    expect(afterSiblingDelete).not.toBe(afterClear);

    // A failed delta update drops all cached ChunkContexts.
    analyzer.deltaQueue.push({chunks: [], error: new Error('parse boom')});
    await expectAsync(
      compiler.invalidateFiles([{filePath: aPath, updateType: FileUpdateType.Changed}]),
    ).toBeRejectedWithError(/parse boom/);
    const afterFailure = await compiler.getChunkContext(aPath);
    expect(afterFailure).toBeDefined();
    expect(afterFailure).not.toBe(afterSiblingDelete);
  });

  it('consults pendingDeltaChunks newest-to-oldest without draining them from analyzeOptimizedDelta', async () => {
    const analyzer = new FakeAnalyzer();
    const aPath = '/app/a.ts';
    const bPath = '/app/b.ts';
    analyzer.fullChunks = [
      {files: [analysisResult(1, aPath, {classes: [componentClass('A', '<span>v1</span>')]})]},
      {files: [analysisResult(2, bPath, {classes: [componentClass('B')]})]},
    ];

    const compiler = new HybridCompiler(analyzer, {optimize: true});
    await compiler.init();
    const v1Ctx = await compiler.getChunkContext(aPath);
    expect(v1Ctx?.metadataMap.get(aPath)?.classes[0].component?.template).toBe('<span>v1</span>');

    const deltaChunk: CompilationChunk = {
      files: [analysisResult(1, aPath, {classes: [componentClass('A', '<span>v2</span>')]})],
    };
    const removeChunk: CompilationChunk = {files: [], removedFiles: [bPath]};
    analyzer.deltaQueue.push({chunks: [deltaChunk, removeChunk]});
    await compiler.updateFileContent([{filePath: aPath, content: 'export class A {}'}]);

    // Before `analyzeOptimizedDelta()` is drained, `getChunkContext` already sees the updated
    // chunk and the pending removal.
    const v2Ctx = await compiler.getChunkContext(aPath);
    expect(v2Ctx).toBeDefined();
    expect(v2Ctx).not.toBe(v1Ctx);
    expect(v2Ctx?.metadataMap.get(aPath)?.classes[0].component?.template).toBe('<span>v2</span>');
    expect(await compiler.getChunkContext(bPath)).toBeUndefined();

    // Draining `analyzeOptimizedDelta()` still yields both buffered delta chunks untouched and
    // keeps the prepared context cached.
    const drained: CompilationChunk[] = [];
    for await (const chunk of compiler.analyzeOptimizedDelta()) {
      drained.push(chunk);
    }
    expect(drained).toEqual([deltaChunk, removeChunk]);
    expect(await compiler.getChunkContext(aPath)).toBe(v2Ctx);
  });

  it('preserves latest chunk, metadata, and diagnostics across multiple buffered pendingDeltaChunks', async () => {
    const analyzer = new FakeAnalyzer();
    const aPath = '/app/a.ts';
    const bPath = '/app/b.ts';
    const diagV1: NgDiagnostic = {
      category: 1,
      code: 2008,
      messageText: 'v1 error',
      filePath: aPath,
      span: {start: 0, end: 5},
    };
    analyzer.fullChunks = [
      {files: [analysisResult(1, aPath, {classes: [componentClass('A', '<span>v0</span>')]})]},
      {files: [analysisResult(2, bPath, {classes: [componentClass('B', '<span>b0</span>')]})]},
    ];

    const compiler = new HybridCompiler(analyzer, {optimize: true});
    await compiler.init();

    // Queue two edits to `a.ts` (v1 with a diagnostic, then v2 clean) before draining deltas.
    const aV1Chunk: CompilationChunk = {
      files: [
        analysisResult(1, aPath, {
          classes: [componentClass('A', '<span>v1</span>')],
          diagnostics: [diagV1],
        }),
      ],
    };
    const aV2Chunk: CompilationChunk = {
      files: [analysisResult(1, aPath, {classes: [componentClass('A', '<span>v2</span>')]})],
    };
    analyzer.deltaQueue.push({chunks: [aV1Chunk]}, {chunks: [aV2Chunk]});
    await compiler.updateFileContent([{filePath: aPath, content: 'export class A {} // v1'}]);
    await compiler.updateFileContent([{filePath: aPath, content: 'export class A {} // v2'}]);

    const aCtx = await compiler.getChunkContext(aPath);
    expect(aCtx?.metadataMap.get(aPath)?.classes[0].component?.template).toBe('<span>v2</span>');
    expect(compiler.getDiagnostics()).toEqual([]);

    // Draining `analyzeOptimizedDelta()` must not let `aV1Chunk` clobber `aV2Chunk`.
    const drainedEdits: CompilationChunk[] = [];
    for await (const chunk of compiler.analyzeOptimizedDelta()) {
      drainedEdits.push(chunk);
    }
    expect(drainedEdits).toEqual([aV1Chunk, aV2Chunk]);
    expect(await compiler.getChunkContext(aPath)).toBe(aCtx);
    expect((await compiler.getCachedMetadata(aPath))?.classes[0].component?.template).toBe(
      '<span>v2</span>',
    );
    expect(compiler.getDiagnostics()).toEqual([]);

    // Queue a removal followed by a re-addition of `b.ts` before draining deltas.
    const removeBChunk: CompilationChunk = {files: [], removedFiles: [bPath]};
    const readdBChunk: CompilationChunk = {
      files: [analysisResult(2, bPath, {classes: [componentClass('B', '<span>b2</span>')]})],
    };
    analyzer.deltaQueue.push({chunks: [removeBChunk]}, {chunks: [readdBChunk]});
    await compiler.invalidateFiles([{filePath: bPath, updateType: FileUpdateType.Changed}]);
    await compiler.updateFileContent([{filePath: bPath, content: 'export class B {} // b2'}]);

    const bCtx = await compiler.getChunkContext(bPath);
    expect(bCtx?.metadataMap.get(bPath)?.classes[0].component?.template).toBe('<span>b2</span>');

    // Draining must not re-apply `removeBChunk` after `readdBChunk`.
    const drainedReadd: CompilationChunk[] = [];
    for await (const chunk of compiler.analyzeOptimizedDelta()) {
      drainedReadd.push(chunk);
    }
    expect(drainedReadd).toEqual([removeBChunk, readdBChunk]);
    expect(await compiler.getChunkContext(bPath)).toBe(bCtx);
  });

  it('invalidates cached ChunkContext for <ng-content> consumers even before analyzeOptimizedDelta drains', async () => {
    const analyzer = new FakeAnalyzer();
    const childPath = '/app/child.ts';
    const parentPath = '/app/parent.ts';

    const childClass = (template: string): ClassMetadata => componentClass('Child', template);
    const parentClass = (): ClassMetadata => {
      const cls = componentClass('Parent', '<app-child><span>hi</span></app-child>');
      cls.component!.resolvedDeclarations = [
        {
          name: 'Child',
          selector: 'app-child',
          declarationType: 'component',
          fileId: 1,
          filePath: childPath,
          nameSpan: {start: 0, end: 5},
          hasNgTemplateContextGuard: false,
          ngTemplateGuards: [],
          hasNgFieldDirective: false,
          publicMethods: [],
          isForwardRef: false,
          isStructural: false,
          isExported: true,
          hasNonExportedBounds: false,
          isExplicitlyDeferred: false,
          ref: {
            consumerImport: {specifier: './child', symbol: 'Child'},
            typecheckImport: {specifier: './child', symbol: 'Child'},
          },
        },
      ];
      return cls;
    };

    analyzer.fullChunks = [
      {files: [analysisResult(1, childPath, {classes: [childClass('<ng-content></ng-content>')]})]},
      {files: [analysisResult(2, parentPath, {classes: [parentClass()]})]},
    ];

    const compiler = new HybridCompiler(analyzer, {optimize: true});
    await compiler.init();

    const beforeCtx = await compiler.getChunkContext(parentPath);
    expect(beforeCtx).toBeDefined();

    // Update `child.ts` to change its `<ng-content>` signature without draining deltas yet.
    const childV2Chunk: CompilationChunk = {
      files: [
        analysisResult(1, childPath, {
          classes: [childClass('<ng-content select="span"></ng-content>')],
        }),
      ],
    };
    analyzer.deltaQueue.push({chunks: [childV2Chunk]});
    await compiler.updateFileContent([{filePath: childPath, content: 'export class Child {}'}]);

    const afterCtx = await compiler.getChunkContext(parentPath);
    expect(afterCtx).toBeDefined();
    expect(afterCtx).not.toBe(beforeCtx);

    // Draining `analyzeOptimizedDelta()` still yields both the child delta and the dirty consumer.
    const drained: CompilationChunk[] = [];
    for await (const chunk of compiler.analyzeOptimizedDelta()) {
      drained.push(chunk);
    }
    expect(drained.flatMap((c) => c.files.map((f) => f.filePath))).toEqual([childPath, parentPath]);
  });

  it('shares ChunkContext within a build pass and refreshes it on the next full pass when incremental is false', async () => {
    const analyzer = new FakeAnalyzer();
    const aPath = '/app/a.ts';
    const bPath = '/app/b.ts';
    const sharedChunk: CompilationChunk = {
      files: [
        analysisResult(1, aPath, {classes: [componentClass('A')]}),
        analysisResult(2, bPath, {classes: [componentClass('B')]}),
      ],
    };
    analyzer.fullChunks = [sharedChunk];

    const compiler = new HybridCompiler(analyzer, {optimize: true, incremental: false});
    for await (const _ of compiler.analyzeOptimized()) {
    }

    const firstA = await compiler.getChunkContext(aPath);
    const firstB = await compiler.getChunkContext(bPath);
    expect(firstA).toBeDefined();
    expect(firstB).toBe(firstA);

    // Even if the analyzer re-yields the same chunk reference on the next pass, `!incremental`
    // drops the cache so the new pass prepares fresh state.
    for await (const _ of compiler.analyzeOptimized()) {
    }
    const secondA = await compiler.getChunkContext(aPath);
    expect(secondA).toBeDefined();
    expect(secondA).not.toBe(firstA);
  });

  it('records analysis diagnostics on analyze* without prepareChunk and avoids double-counting FilesAnalyzed', async () => {
    const analyzer = new FakeAnalyzer();
    const aPath = '/app/a.ts';
    const bPath = '/app/b.ts';
    const diag: NgDiagnostic = {
      category: 1,
      code: 2008,
      messageText: 'Could not find template file',
      filePath: bPath,
      span: {start: 0, end: 5},
    };
    analyzer.fullChunks = [
      {files: [analysisResult(1, aPath, {classes: [componentClass('A')]})]},
      {files: [analysisResult(2, bPath, {classes: [componentClass('B')], diagnostics: [diag]})]},
    ];

    const tracer = createTracer();
    const compiler = new HybridCompiler(analyzer, {optimize: true, tracer});
    for await (const _ of compiler.analyzeOptimized()) {
    }

    // Diagnostics for `b.ts` are already available even though neither chunk has been prepared.
    expect(compiler.getDiagnostics().map((d) => ({filePath: d.filePath, code: d.code}))).toEqual([
      {filePath: bPath, code: 2008},
    ]);

    // Lazily preparing `a.ts` and `b.ts` must not duplicate diagnostics or `FilesAnalyzed`.
    await compiler.getChunkContext(aPath);
    await compiler.getChunkContext(bPath);
    expect(compiler.getDiagnostics().length).toBe(1);
    expect(tracer.take().summary.node.counters['FilesAnalyzed']).toBe(2);
  });

  it('serializes concurrent prepareChunk calls across distinct chunks when tracing is enabled', async () => {
    const analyzer = new FakeAnalyzer();
    const aPath = '/app/a.ts';
    const bPath = '/app/b.ts';
    analyzer.fullChunks = [
      {files: [analysisResult(1, aPath, {classes: [componentClass('A')]})]},
      {files: [analysisResult(2, bPath, {classes: [componentClass('B')]})]},
    ];

    let inFlight = 0;
    let maxInFlight = 0;
    analyzer.getFileContentHook = async (filePath) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight--;
      return `export class ${filePath.endsWith('a.ts') ? 'A' : 'B'} {}`;
    };

    const tracer = createTracer();
    const compiler = new HybridCompiler(analyzer, {optimize: true, tracer});
    await compiler.init();

    const [ctxA, ctxB] = await Promise.all([
      compiler.getChunkContext(aPath),
      compiler.getChunkContext(bPath),
    ]);
    expect(ctxA).toBeDefined();
    expect(ctxB).toBeDefined();
    expect(maxInFlight).toBe(1);

    const {events, summary} = tracer.take();
    expect(summary.node.spans['PrepareChunk'].count).toBe(2);
    const prepares = events.filter((e) => e.ph === 'X' && e.name === 'ngp.PrepareChunk');
    expect(prepares.length).toBe(2);
    expect(prepares[0].ts + prepares[0].dur!).toBeLessThanOrEqual(prepares[1].ts);

    // A rejected traced prepare must not block subsequent chunks.
    const cPath = '/app/c.ts';
    const dPath = '/app/d.ts';
    analyzer.fullChunks = [
      {files: [analysisResult(3, cPath, {classes: [componentClass('C')]})]},
      {files: [analysisResult(4, dPath, {classes: [componentClass('D')]})]},
    ];
    analyzer.getFileContentHook = async (filePath) => {
      if (filePath === cPath) {
        throw new Error('c failed');
      }
      return 'export class D {}';
    };
    await compiler.init();
    const [resC, resD] = await Promise.allSettled([
      compiler.getChunkContext(cPath),
      compiler.getChunkContext(dPath),
    ]);
    expect(resC.status).toBe('rejected');
    expect(resD.status).toBe('fulfilled');
    expect(resD.status === 'fulfilled' ? resD.value : undefined).toBeDefined();
  });
});

const CORE_STUB_CODE = [
  'export declare function Component(opts: any): any;',
  'export declare function NgModule(opts: any): any;',
].join('\n');

function createVirtualHost(files: ReadonlyMap<string, string>): AnalyzerHost {
  return {
    async resolve(requests) {
      return requests.map((req) => {
        if (req.specifier === '@angular/core') {
          return {
            id: '/virtual/angular-core.d.ts',
            idKind: 'virtual',
            format: 'dts',
            external: true,
            code: CORE_STUB_CODE,
          };
        }
        if (req.specifier.startsWith('./')) {
          const candidate = `/app/${req.specifier.slice(2)}.ts`;
          if (files.has(candidate)) {
            return {id: candidate, idKind: 'path', format: 'ts', external: false};
          }
        }
        return null;
      });
    },
    async resolveResource(requests) {
      return requests.map((req) => {
        if (req.url.startsWith('./')) {
          const candidate = `/app/${req.url.slice(2)}`;
          if (files.has(candidate)) {
            return {id: candidate, idKind: 'path'};
          }
        }
        return null;
      });
    },
    async load(requests) {
      return requests.map((req) => {
        const code = files.get(req.id);
        if (code === undefined) {
          return null;
        }
        return {code, format: req.kind === 'module' ? 'ts' : undefined};
      });
    },
  };
}

describe('HybridCompiler.getChunkContext (WASM)', () => {
  it('matches compile() output for a non-standalone NgModule cycle when transforming files lazily and incrementally', async () => {
    const filePaths = ['/app/a.ts', '/app/b.ts', '/app/mod.ts'] as const;
    const initialEntries: Array<[string, string]> = [
      [
        '/app/a.ts',
        `
          import {Component} from '@angular/core';
          @Component({selector: 'cmp-a', template: '<cmp-b></cmp-b>', standalone: false})
          export class CmpA {}
        `,
      ],
      [
        '/app/b.ts',
        `
          import {Component} from '@angular/core';
          @Component({selector: 'cmp-b', template: '<cmp-a></cmp-a>', standalone: false})
          export class CmpB {}
        `,
      ],
      [
        '/app/mod.ts',
        `
          import {NgModule} from '@angular/core';
          import {CmpA} from './a';
          import {CmpB} from './b';
          @NgModule({declarations: [CmpA, CmpB]})
          export class AppModule {}
        `,
      ],
    ];

    const batchFiles = new Map<string, string>(initialEntries);
    const lazyFiles = new Map<string, string>(initialEntries);

    const batchAnalyzer = await createAnalyzer({
      host: createVirtualHost(batchFiles),
      entryPoints: [...filePaths],
    });
    const lazyAnalyzer = await createAnalyzer({
      host: createVirtualHost(lazyFiles),
      entryPoints: [...filePaths],
    });

    const batchCompiler = createHybridCompiler(batchAnalyzer, {
      optimize: true,
      compilerOptions: {strictTemplates: true},
    });
    const lazyCompiler = createHybridCompiler(lazyAnalyzer, {
      optimize: true,
      compilerOptions: {strictTemplates: true},
    });

    try {
      const batchOutputs = await batchCompiler.compile();

      // Drain analysis only — no `prepareChunk` or `processFile` upfront.
      for await (const _ of lazyCompiler.analyzeOptimized()) {
      }

      const lazyOutputs = new Map(
        await Promise.all(
          filePaths.map(async (filePath) => {
            const meta = (await lazyCompiler.getCachedMetadata(filePath))!;
            const chunkContext = await lazyCompiler.getChunkContext(meta.filePath);
            expect(chunkContext).toBeDefined();
            const processed = await lazyCompiler.processFile(
              meta.filePath,
              lazyFiles.get(filePath)!,
              meta,
              chunkContext,
            );
            return [filePath, processed] as const;
          }),
        ),
      );

      expect(lazyCompiler.getDiagnostics()).toEqual([]);
      expect(lazyOutputs.get('/app/mod.ts')!.magicString.toString()).toContain(
        'ɵɵsetComponentScope',
      );
      for (const filePath of filePaths) {
        expect(lazyOutputs.get(filePath)!.magicString.toString())
          .withContext(filePath)
          .toBe(batchOutputs.get(filePath)!.magicString.toString());
      }

      // Break the cycle incrementally and verify lazy ChunkContext refreshes cleanly.
      const updatedB = `
        import {Component} from '@angular/core';
        @Component({selector: 'cmp-b', template: '<p>leaf</p>', standalone: false})
        export class CmpB {}
      `;
      batchFiles.set('/app/b.ts', updatedB);
      lazyFiles.set('/app/b.ts', updatedB);

      await batchCompiler.invalidateFiles([
        {filePath: '/app/b.ts', updateType: FileUpdateType.Changed},
      ]);
      const batchUpdated = await batchCompiler.compile();

      await lazyCompiler.invalidateFiles([
        {filePath: '/app/b.ts', updateType: FileUpdateType.Changed},
      ]);
      for await (const _ of lazyCompiler.analyzeOptimizedDelta()) {
      }

      const updatedOutputs = new Map<string, string>();
      for (const filePath of filePaths) {
        const meta = (await lazyCompiler.getCachedMetadata(filePath))!;
        const chunkContext = await lazyCompiler.getChunkContext(meta.filePath);
        const processed = await lazyCompiler.processFile(
          meta.filePath,
          lazyFiles.get(filePath)!,
          meta,
          chunkContext,
        );
        const emitted = processed.magicString.toString();
        updatedOutputs.set(filePath, emitted);
        expect(emitted)
          .withContext(`updated ${filePath}`)
          .toBe(batchUpdated.get(filePath)!.magicString.toString());
      }
      expect(updatedOutputs.get('/app/mod.ts')).not.toContain('ɵɵsetComponentScope');
      const modCtx = await lazyCompiler.getChunkContext('/app/mod.ts');
      expect(modCtx?.remoteScopedClasses.size).toBe(0);
    } finally {
      batchAnalyzer.close();
      lazyAnalyzer.close();
    }
  });

  it('surfaces partial-mode NG3003 cycle diagnostics lazily and analysis diagnostics for unloaded files', async () => {
    const files = new Map<string, string>([
      [
        '/app/a.ts',
        `
          import {Component} from '@angular/core';
          @Component({selector: 'cmp-a', template: '<cmp-b></cmp-b>', standalone: false})
          export class CmpA {}
        `,
      ],
      [
        '/app/b.ts',
        `
          import {Component} from '@angular/core';
          @Component({selector: 'cmp-b', template: '<cmp-a></cmp-a>', standalone: false})
          export class CmpB {}
        `,
      ],
      [
        '/app/mod.ts',
        `
          import {NgModule} from '@angular/core';
          import {CmpA} from './a';
          import {CmpB} from './b';
          @NgModule({declarations: [CmpA, CmpB]})
          export class AppModule {}
        `,
      ],
      [
        '/app/broken.ts',
        `
          import {Component} from '@angular/core';
          @Component({selector: 'cmp-broken', templateUrl: './does-not-exist.html'})
          export class BrokenCmp {}
        `,
      ],
    ]);

    const analyzer = await createAnalyzer({
      host: createVirtualHost(files),
      entryPoints: [...files.keys()],
    });
    const compiler = createHybridCompiler(analyzer, {
      optimize: true,
      compilerOptions: {compilationMode: 'partial', strictTemplates: true},
    });

    try {
      for await (const _ of compiler.analyzeOptimized()) {
      }

      // Analysis diagnostics for `broken.ts` are present before any chunk is prepared.
      expect(compiler.getDiagnostics().some((d) => d.code === 2008)).toBe(true);

      // Lazily processing `b.ts` reports the partial-mode import cycle diagnostic.
      const bMeta = (await compiler.getCachedMetadata('/app/b.ts'))!;
      const chunkContext = await compiler.getChunkContext(bMeta.filePath);
      const processedB = await compiler.processFile(
        bMeta.filePath,
        files.get('/app/b.ts')!,
        bMeta,
        chunkContext,
      );
      expect(processedB.diagnostics?.some((d) => d.code === 3003)).toBe(true);
      expect(compiler.getDiagnostics().some((d) => d.code === 3003)).toBe(true);
    } finally {
      analyzer.close();
    }
  });
});
