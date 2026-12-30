/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  BoundTarget,
  LEGACY_OPTIONAL_CHAINING_DEFAULT,
  MatchSource,
  ParseTemplateOptions,
  TcbDirectiveMetadata,
} from '@angular/compiler';
import type {IAnalyzer} from './analyzer.js';
import {isDeclarationFilePath, makeClassKey} from './compiler-utils.js';
import {
  resolveCompilationMode,
  verifyCompilerOptions,
  verifyExtendedDiagnosticsOptions,
  type CompilationMode,
  type NgpCompilerOptions,
} from './compiler_options.js';
import {needsNgContentSelectors, ngContentSignature} from './dependency_templates.js';
import {flattenNgDiagnosticMessage, isHostLoadFailure, withErrorGuide} from './diagnostic.js';
import {ErrorCode} from './error_code.js';
import {ChunkContext, FileAnalysis, getOrCreateFileAnalysis} from './file_analysis.js';
import {IndexedComponent} from './indexer_api.js';
import {IncrementalEmitTracker} from './incremental.js';
import {getIndexedComponents} from './indexing/indexer.js';
import {fingerprintOf, ProcessedFileCache} from './processed_file_cache.js';
import {
  buildTcbTargets,
  processFile,
  type ProcessedFile,
  type StylesheetTransformContext,
  type StylesheetTransformResult,
  type TransformStylesheet,
} from './processor.js';
import {ResourceOwnerIndex} from './resource_owner_index.js';
import {
  buildTypeCheckingConfig,
  combineTcbContent,
  generateTcbCode,
  prepareTcbTargets,
  type NgpTypeCheckingConfig,
} from './tcb.js';
import {Counter, NOOP_TRACER, SpanKind, type Tracer} from './tracer.js';
import * as nga from './types.js';

export function getDiagnosticPath(tsconfigPath: string): string {
  if (tsconfigPath.endsWith('.json')) {
    return tsconfigPath.slice(0, -5) + '.ngdiag.json';
  }
  return tsconfigPath + '.ngdiag.json';
}

/**
 * Serialize diagnostics to the `.ngdiag.json` payload. `diagnostics` is the output of
 * `HybridCompiler.getDiagnostics()`, which already leaves out diagnostics anchored on a `.d.ts`
 * file and orders the rest deterministically.
 *
 * Compiler option diagnostics (`verifyCompilerOptions`) are serialized separately under
 * `optionDiagnostics` so downstream consumers reading `diagnostics` for per-file reporting
 * do not mix option diagnostics into file diagnostics.
 */
export function serializeDiagnostics(
  tsconfigPath: string,
  diagnostics: readonly nga.NgDiagnostic[],
  optionDiagnostics: readonly nga.NgDiagnostic[] = [],
): string {
  return (
    JSON.stringify(
      {
        tsconfigPath,
        ...(optionDiagnostics.length > 0
          ? {optionDiagnostics: optionDiagnostics.map(formatSerializedDiagnostic)}
          : {}),
        diagnostics: diagnostics.map(formatSerializedDiagnostic),
      },
      null,
      2,
    ) + '\n'
  );
}

/**
 * Whether `diag` is reported against a `.d.ts` file. `analyzedPath` (the `diagnosticsMap` key)
 * is the file a diagnostic without its own `filePath` belongs to.
 *
 * The analyzer anchors some diagnostics on a declaration in a dependency, e.g. `NG1010` for an
 * `@NgModule` that imports a non-class from a `.d.ts` is reported on that declaration, like
 * ngtsc's `createValueHasWrongTypeError(entry.node, ...)`. ngtsc keeps such diagnostics in
 * `NgCompiler.getDiagnostics()`, but a build that asks for the diagnostics of each source file
 * of the compilation unit (`getDiagnosticsForFile`) never sees them, and that is what the
 * `.ngdiag.json` consumers do. `diagnosticsMap` keeps them so that
 * `getDiagnostics({includeDeclarationFiles: true})` consumers still can.
 */
function targetsDeclarationFile(
  diag: nga.NgDiagnostic,
  analyzedPath: string,
  knownFormats: ReadonlyMap<string, nga.ModuleFormat>,
): boolean {
  const target = diag.filePath ?? analyzedPath;
  const format = knownFormats.get(target);
  return format !== undefined ? format === 'dts' : isDeclarationFilePath(target);
}

/** Like `isAbsolutePosixOrWindowsPath`, also accepting UNC paths (`\\server\share`). */
function isAbsoluteFilePath(p: string): boolean {
  return nga.isAbsolutePosixOrWindowsPath(p) || p.startsWith('\\\\');
}

/**
 * Whether `filePath` is a TypeScript/JavaScript source or a JSON file (e.g. a tsconfig), as
 * opposed to a template or stylesheet a component may read.
 */
function isSourceOrConfigFile(filePath: string): boolean {
  return /\.(?:[cm]?[jt]sx?|json)$/i.test(filePath);
}

export type {IAnalyzer};

export interface HybridCompilerOptions {
  optimize?: boolean;
  compilationMode?: CompilationMode;
  tcbConfig?: NgpTypeCheckingConfig;
  optionDiagnostics?: nga.NgDiagnostic[];
  templateParseOptions?: Partial<ParseTemplateOptions>;
  legacyOptionalChaining?: boolean;
  isClosureCompilerEnabled?: boolean;
  emitDeclarationOnly?: boolean;
  onlyExplicitDeferDependencyImports?: boolean;
  enableTemplateSourceLocations?: boolean;
  onlyPublishPublicTypingsForNgModules?: boolean;
  forbidOrphanComponents?: boolean;
  /**
   * Only validated against `forbidOrphanComponents`.
   * TODO(parity): ngtsc omits `ɵɵsetNgModuleScope` when this is `false`; we always emit it.
   */
  supportJitMode?: boolean;
  /** Default for components that don't set `preserveWhitespaces`. */
  preserveWhitespaces?: boolean;
  /** When `false`, `ɵsetClassMetadata` is omitted. */
  supportTestBed?: boolean;
  enableI18nLegacyMessageIdFormat?: boolean;
  i18nUseExternalIds?: boolean;
  /** Literal inline templates always normalize, whatever this is set to. */
  i18nNormalizeLineEndingsInICUs?: boolean;
  /** Legacy i18n whitespace preservation fallback for `preserveWhitespaces`. */
  i18nPreserveWhitespaceForLegacyExtraction?: boolean;
  /**
   * Whether HMR is enabled (`_enableHmr`): emits an HMR initializer after every component and
   * enables `emitHmrUpdateModule`. The analyzer must run with `enableHmr` as well.
   */
  enableHmr?: boolean;
  /**
   * Absolute project root used to compute the relative `filePath` emitted in `ɵsetClassDebugInfo`
   * and HMR component IDs.
   */
  rootDir?: string;
  /** If true, runs in compliance mode (emits trailing setClassMetadata to match Angular compiler goldens). */
  complianceMode?: boolean;
  workspaceName?: string;
  /**
   * Absolute root directories used to compute the shortest project-relative `filePath` for
   * `ɵsetClassDebugInfo` and HMR component IDs.
   */
  rootDirs?: string[];
  /**
   * Whether incremental compilation (delta analysis, cached TCB/ProcessedFile reuse across builds,
   * and incremental emit filtering) is enabled. Defaults to `true`.
   */
  incremental?: boolean;
  /**
   * Whether a file whose processing inputs are unchanged since it was last processed reuses that
   * output instead of being processed again.
   */
  reuseProcessedFiles?: boolean;
  /**
   * Processes a file even when its output could be reused, and throws if the reused output would
   * have differed.
   */
  verifyReusedProcessedFiles?: boolean;
  /**
   * Optional callback to transform each component stylesheet before encapsulation and emit.
   *
   * Called once per stylesheet, per component, every time the owning file is processed. Calls
   * for one file run concurrently and are not deduplicated, so callers that share stylesheets
   * across components should cache. A thrown or rejected error fails processing of the whole
   * file; to report a preprocessor error and still compile the component, return `{code: ''}`.
   * `dependencies` should use the same absolute paths (or virtual IDs) that are later passed to
   * `invalidateFiles`/`updateFileContent`.
   */
  transformStylesheet?: TransformStylesheet;
  /** Records perf spans and counters. Defaults to `NOOP_TRACER`. */
  tracer?: Tracer;
}

export type {StylesheetTransformContext, StylesheetTransformResult, TransformStylesheet};

/** Options for {@link createHybridCompiler}. */
export interface CreateHybridCompilerOptions {
  /**
   * Compiler options merged shallowly over those returned by `innerAnalyzer.getCompilerOptions()`
   * (keys with `undefined` values are ignored so they do not clear analyzer-provided values).
   * Useful both for overriding tsconfig settings and for host-only analyzers that do not read a
   * tsconfig.
   *
   * These only configure the `HybridCompiler`; the analyzer reads its own settings from its
   * tsconfig or `AnalyzerOptions`. Options that affect analysis must be given to the analyzer:
   *
   * - Read only by the analyzer, so they have no effect here: `strictStandalone`,
   *   `strictInjectionParameters`, `compileNonExportedClasses`, `generateExtraImportsInLocalMode`,
   *   `_angularCoreVersion` (`implicitStandalone`), and `_useHostForImportGeneration` /
   *   `_useHostForImportAndAliasGeneration` (`useHostForImportGeneration`).
   * - Read by both, so they must agree: `_enableHmr` (`enableHmr`), `_compilePoisonedComponents`
   *   (`usePoisonedData`), `_isAngularCoreCompilation` (`angularCoreCompilation`),
   *   `compilationMode` (`localCompilation` when `'local'` or `'experimental-local'`), and
   *   `emitDeclarationOnly` (`emitDeclarationOnly`; here it also requires
   *   `_experimentalAllowEmitDeclarationOnly: true`, whereas `AnalyzerOptions.emitDeclarationOnly`
   *   does not). `workspaceName` and `rootDirs` also matter to the analyzer when it uses
   *   host-style import generation (`workspaceName`, `importPrefixRoots`).
   *
   * The internal `externalRuntimeStyles` option is not supported and is ignored: stylesheets are
   * always inlined, and `transformStylesheet` must return CSS text.
   */
  compilerOptions?: NgpCompilerOptions;
  optimize?: boolean;
  rootDir?: string;
  enableTemplateTypeChecker?: boolean;
  incremental?: boolean;
  transformStylesheet?: TransformStylesheet;
  tracer?: Tracer;
}

function mergeCompilerOptions(
  base: NgpCompilerOptions | undefined,
  overrides: NgpCompilerOptions | undefined,
): NgpCompilerOptions {
  if (!overrides) {
    return base ?? {};
  }
  const defined = Object.fromEntries(
    Object.entries(overrides).filter(([, value]) => value !== undefined),
  );
  return {...base, ...defined};
}

/**
 * Creates a configured {@link HybridCompiler} using compiler options read from `innerAnalyzer`,
 * merged with any explicit `options.compilerOptions` overrides.
 */
export function createHybridCompiler(
  innerAnalyzer: IAnalyzer,
  options: CreateHybridCompilerOptions = {},
): HybridCompiler {
  const angularCompilerOptions = mergeCompilerOptions(
    innerAnalyzer.getCompilerOptions?.(),
    options.compilerOptions,
  );
  const optionDiagnostics = verifyCompilerOptions(angularCompilerOptions);
  const tcbConfig = buildTypeCheckingConfig(
    angularCompilerOptions,
    options.enableTemplateTypeChecker,
  );
  const isClosureCompilerEnabled = angularCompilerOptions.annotateForClosureCompiler === true;
  const emitDeclarationOnly =
    angularCompilerOptions.emitDeclarationOnly === true &&
    angularCompilerOptions._experimentalAllowEmitDeclarationOnly === true;
  const onlyPublishPublicTypingsForNgModules =
    angularCompilerOptions.onlyPublishPublicTypingsForNgModules === true;
  const workspaceName = angularCompilerOptions.workspaceName || undefined;
  const rootDirs = angularCompilerOptions.rootDirs;
  const enableHmr = angularCompilerOptions._enableHmr;
  const optimize = options.optimize ?? false;
  const compilationMode = resolveCompilationMode(angularCompilerOptions, {optimize});

  return new HybridCompiler(innerAnalyzer, {
    optimize: compilationMode !== 'local',
    compilationMode,
    tcbConfig,
    optionDiagnostics,
    legacyOptionalChaining: angularCompilerOptions.legacyOptionalChaining,
    isClosureCompilerEnabled,
    onlyExplicitDeferDependencyImports: angularCompilerOptions.onlyExplicitDeferDependencyImports,
    enableTemplateSourceLocations: angularCompilerOptions.enableTemplateSourceLocations,
    emitDeclarationOnly,
    onlyPublishPublicTypingsForNgModules,
    forbidOrphanComponents: angularCompilerOptions.forbidOrphanComponents,
    supportJitMode: angularCompilerOptions.supportJitMode !== false,
    preserveWhitespaces: angularCompilerOptions.preserveWhitespaces,
    supportTestBed: angularCompilerOptions.supportTestBed,
    enableI18nLegacyMessageIdFormat: angularCompilerOptions.enableI18nLegacyMessageIdFormat,
    i18nUseExternalIds: angularCompilerOptions.i18nUseExternalIds,
    i18nNormalizeLineEndingsInICUs: angularCompilerOptions.i18nNormalizeLineEndingsInICUs,
    i18nPreserveWhitespaceForLegacyExtraction:
      angularCompilerOptions.i18nPreserveWhitespaceForLegacyExtraction,
    enableHmr,
    rootDir: options.rootDir,
    workspaceName,
    rootDirs,
    incremental: options.incremental,
    transformStylesheet: options.transformStylesheet,
    tracer: options.tracer,
  });
}

export interface CompileOptions {
  readFile?: (filePath: string) => string | undefined;
}

/** A diagnostic together with the file it is reported against in `diagnosticsMap`. */
interface DiagnosticContribution {
  target: string;
  diag: nga.NgDiagnostic;
}

export class HybridCompiler {
  readonly analyzer: IAnalyzer;
  /** Bound targets and TCBs per file, keyed by `AnalysisResult.filePath`. */
  readonly fileCache: Map<string, FileAnalysis> = new Map<string, FileAnalysis>();
  /** Decides which files an incremental build has to re-emit. */
  readonly incremental: IncrementalEmitTracker = new IncrementalEmitTracker((filePath) =>
    this.isDeclarationFile(filePath),
  );
  readonly incrementalEnabled: boolean;
  /**
   * Persistent map of the latest `ProcessedFile` for every file in the program across incremental
   * builds, updated by `compile()`.
   */
  readonly currentProcessedFiles: Map<string, ProcessedFile> = new Map<string, ProcessedFile>();
  /** Errors thrown while processing individual files in the latest `compile()`. */
  readonly currentProcessErrors: Map<string, string> = new Map<string, string>();
  readonly optimize: boolean;
  readonly compilationMode: CompilationMode;
  readonly diagnosticsMap: Map<string, nga.NgDiagnostic[]> = new Map<string, nga.NgDiagnostic[]>();
  private readonly analysisDiagnosticsBySource = new Map<string, DiagnosticContribution[]>();
  private readonly processedDiagnosticsBySource = new Map<string, DiagnosticContribution[]>();
  readonly optionDiagnostics: nga.NgDiagnostic[] = [];
  tcbConfig: NgpTypeCheckingConfig;
  readonly templateParseOptions: Partial<ParseTemplateOptions>;
  readonly legacyOptionalChaining: boolean;
  readonly isClosureCompilerEnabled: boolean;
  readonly emitDeclarationOnly: boolean;
  readonly onlyExplicitDeferDependencyImports: boolean;
  readonly enableTemplateSourceLocations: boolean;
  readonly onlyPublishPublicTypingsForNgModules: boolean;
  readonly forbidOrphanComponents: boolean;
  readonly supportJitMode: boolean;
  readonly supportTestBed: boolean;
  readonly i18nUseExternalIds: boolean;
  readonly enableHmr: boolean;
  readonly rootDir?: string;
  readonly complianceMode: boolean;
  readonly workspaceName?: string;
  readonly rootDirs?: string[];
  readonly transformStylesheet?: TransformStylesheet;
  readonly tracer: Tracer;
  private readonly reuseProcessedFiles: boolean;
  private readonly verifyReusedProcessedFiles: boolean;
  private readonly processedFiles = new ProcessedFileCache();
  private readonly pendingVerification = new Map<string, ProcessedFile>();
  private readonly knownResources = new Set<string>();
  private readonly knownVirtualFiles = new Set<string>();
  /**
   * Resources read while processing each file whose invalidation must drop its cached output even
   * when unchanged on disk: template `<link>` stylesheets, plus (when `transformStylesheet` is set)
   * reported dependencies, external `templateUrl`s, and `styleUrls`.
   */
  private readonly processedResourceOwners = new ResourceOwnerIndex();
  private readonly unresolvedTemplateStyleFiles = new Set<string>();
  private readonly metadataByFile = new Map<string, nga.AnalysisResult>();
  private readonly knownFormats = new Map<string, nga.ModuleFormat>();
  private readonly lastChunkByFile = new Map<string, nga.CompilationChunk>();
  private chunkContextCache = new WeakMap<nga.CompilationChunk, Promise<ChunkContext>>();
  private recordedDiagnosticChunks = new WeakSet<nga.CompilationChunk>();
  private pendingTracedPrepare: Promise<void> = Promise.resolve();
  private readonly componentTemplateConsumers = new Map<string, Set<string>>();
  private readonly ngContentSignatureByFile = new Map<string, string>();
  private readonly jsDirtyFiles = new Set<string>();
  private readonly pendingDeltaChunks: nga.CompilationChunk[] = [];
  private readonly serializedObjects = new WeakMap<object, string>();
  private readonly ngContentSignatures = new WeakMap<nga.ComponentMetadata, string>();
  private hasCompiled = false;
  private pendingCompilation: Promise<void> = Promise.resolve();

  constructor(analyzer: IAnalyzer, options: HybridCompilerOptions = {}) {
    this.emitDeclarationOnly = options.emitDeclarationOnly ?? false;
    this.compilationMode = this.emitDeclarationOnly
      ? 'local'
      : (options.compilationMode ?? (options.optimize === false ? 'local' : 'full'));
    this.optimize = this.compilationMode !== 'local';
    this.templateParseOptions = {
      preserveWhitespaces: options.preserveWhitespaces ?? false,
      preserveSignificantWhitespace: options.i18nPreserveWhitespaceForLegacyExtraction ?? true,
      enableI18nLegacyMessageIdFormat: options.enableI18nLegacyMessageIdFormat !== false,
      i18nNormalizeLineEndingsInICUs: options.i18nNormalizeLineEndingsInICUs === true,
      ...options.templateParseOptions,
    };
    this.supportJitMode = options.supportJitMode !== false;
    this.supportTestBed = options.supportTestBed !== false;
    this.i18nUseExternalIds = options.i18nUseExternalIds !== false;
    this.enableHmr = options.enableHmr === true;
    this.analyzer = analyzer;
    this.tcbConfig = options.tcbConfig ?? buildTypeCheckingConfig({});
    this.legacyOptionalChaining =
      options.legacyOptionalChaining ?? LEGACY_OPTIONAL_CHAINING_DEFAULT;
    this.isClosureCompilerEnabled = options.isClosureCompilerEnabled ?? false;
    this.onlyExplicitDeferDependencyImports = options.onlyExplicitDeferDependencyImports ?? false;
    this.enableTemplateSourceLocations = options.enableTemplateSourceLocations ?? false;
    this.onlyPublishPublicTypingsForNgModules =
      options.onlyPublishPublicTypingsForNgModules ?? false;
    this.forbidOrphanComponents = options.forbidOrphanComponents ?? false;
    if (this.compilationMode === 'partial' && options.supportTestBed === false) {
      throw new Error(
        'TestBed support ("supportTestBed" option) cannot be disabled in partial compilation mode.',
      );
    }
    if (this.compilationMode === 'partial' && options.supportJitMode === false) {
      throw new Error(
        'JIT mode support ("supportJitMode" option) cannot be disabled in partial compilation mode.',
      );
    }
    if (options.supportJitMode === false && this.forbidOrphanComponents) {
      throw new Error(
        'JIT mode support ("supportJitMode" option) cannot be disabled when forbidOrphanComponents is set to true',
      );
    }
    const configErrors =
      options.optionDiagnostics ??
      (this.tcbConfig.extendedDiagnostics
        ? verifyExtendedDiagnosticsOptions({
            strictTemplates: this.tcbConfig.checkTemplateBodies,
            extendedDiagnostics: this.tcbConfig.extendedDiagnostics,
          })
        : []);
    this.optionDiagnostics = [...configErrors];
    // Mirrors `NgCompiler`, which doesn't construct the extended template checker, the template
    // semantics checker or the source file validator when it has construction diagnostics. Note
    // that `controlFlowPreventingContentProjection` is intentionally left alone: ngtsc reports
    // it from the type check block regardless of option diagnostics.
    if (this.optionDiagnostics.length > 0) {
      this.tcbConfig = {...this.tcbConfig, disabledExtendedDiagnostics: true};
    }
    if (options.rootDir !== undefined) {
      const norm = options.rootDir.replace(/\\/g, '/');
      if (!nga.isAbsolutePosixOrWindowsPath(norm)) {
        throw new Error(`'${options.rootDir}' in 'rootDir' must be an absolute path`);
      }
      this.rootDir = norm;
    }
    this.complianceMode = options.complianceMode ?? false;
    this.incrementalEnabled = options.incremental ?? true;
    this.reuseProcessedFiles = this.incrementalEnabled && (options.reuseProcessedFiles ?? true);
    this.verifyReusedProcessedFiles = options.verifyReusedProcessedFiles ?? false;
    this.transformStylesheet = options.transformStylesheet;
    this.tracer = options.tracer ?? NOOP_TRACER;
    this.workspaceName = options.workspaceName;
    if (options.rootDirs) {
      this.rootDirs = options.rootDirs.map((d) => {
        const norm = d.replace(/\\/g, '/');
        if (!nga.isAbsolutePosixOrWindowsPath(norm)) {
          throw new Error(`'${d}' in 'rootDirs' must be an absolute path`);
        }
        return norm;
      });
    } else {
      this.rootDirs = undefined;
    }
  }

  /**
   * Returns the collected per-file diagnostics. `diagnosticsMap` is keyed by completion order of
   * the parallel analysis chunks, which varies from run to run (and across transports), so the
   * result is sorted (file path, then span start) to keep consumers such as the `.ngdiag.json`
   * deterministic; the sort is stable, so a file's diagnostics sharing a span keep their
   * reporting order.
   *
   * Diagnostics anchored on `.d.ts` files are excluded unless `includeDeclarationFiles` is
   * `true` (see `targetsDeclarationFile`).
   *
   * Compiler option diagnostics (`this.optionDiagnostics`) are kept separate so per-file
   * diagnostic consumers do not mix option diagnostics into file diagnostics.
   */
  getDiagnostics(options?: {includeDeclarationFiles?: boolean}): nga.NgDiagnostic[] {
    const includeDeclarationFiles = options?.includeDeclarationFiles ?? false;
    const allDiagnostics: Array<nga.NgDiagnostic> = [];
    for (const [analyzedPath, diags] of this.diagnosticsMap) {
      for (const diag of diags) {
        if (
          includeDeclarationFiles ||
          !targetsDeclarationFile(diag, analyzedPath, this.knownFormats)
        ) {
          allDiagnostics.push(diag);
        }
      }
    }
    allDiagnostics.sort(
      (a, b) =>
        (a.filePath ?? '').localeCompare(b.filePath ?? '') ||
        (a.span?.start ?? -1) - (b.span?.start ?? -1),
    );
    return allDiagnostics;
  }

  prepareChunk(chunk: nga.CompilationChunk): Promise<ChunkContext> {
    const run = async (): Promise<ChunkContext> =>
      this.tracer.sliceAsync(SpanKind.PrepareChunk, () => this.prepareChunkBody(chunk));
    const promise = this.tracer.enabled ? this.enqueueTracedPrepare(run) : run();
    this.chunkContextCache.set(chunk, promise);
    // Evict rejected entries so a later `getChunkContext` can retry rather than stay stuck on a
    // transient failure.
    promise.catch(() => {
      if (this.chunkContextCache.get(chunk) === promise) {
        this.chunkContextCache.delete(chunk);
      }
    });
    return promise;
  }

  /**
   * Returns the prepared {@link ChunkContext} for the compilation chunk containing `filePath`,
   * lazily preparing and caching it on first access. Concurrent callers for files in the same
   * chunk share a single preparation pass, and chunks already prepared via {@link prepareChunk}
   * are reused directly.
   *
   * Returns `undefined` when no analyzed chunk currently contains `filePath` (e.g. before
   * analysis has run, for a file outside the program, or after the file was removed).
   */
  async getChunkContext(filePath: string): Promise<ChunkContext | undefined> {
    this.applyPendingDeltaDiagnostics();
    let chunk = this.lastChunkByFile.get(filePath);
    if (
      chunk === undefined &&
      this.analyzer.canonicalPaths &&
      isAbsoluteFilePath(filePath) &&
      !this.knownVirtualFiles.has(filePath)
    ) {
      const [canonical] = await this.analyzer.canonicalPaths([filePath]);
      if (canonical && canonical !== filePath) {
        this.applyPendingDeltaDiagnostics();
        chunk = this.lastChunkByFile.get(canonical);
      }
    }
    if (chunk === undefined) {
      return undefined;
    }
    const cached = this.chunkContextCache.get(chunk);
    if (cached !== undefined) {
      return cached;
    }
    return this.prepareChunk(chunk);
  }

  /**
   * Records buffered delta chunks in chronological order (without draining `pendingDeltaChunks`)
   * so `lastChunkByFile`, consumer invalidations, and diagnostics reflect every queued update
   * even when multiple updates accumulate before `analyze*Delta()` is drained.
   */
  private applyPendingDeltaDiagnostics(): void {
    for (const chunk of this.pendingDeltaChunks) {
      this.recordChunkDiagnostics(chunk);
    }
  }

  private enqueueTracedPrepare<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.pendingTracedPrepare.then(fn);
    this.pendingTracedPrepare = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  private async prepareChunkBody(chunk: nga.CompilationChunk): Promise<ChunkContext> {
    this.recordChunkDiagnostics(chunk);
    if (!this.incrementalEnabled) {
      for (const file of chunk.files) {
        this.fileCache.delete(file.filePath);
      }
    }

    const metadataMap = chunkMetadataMap(chunk);
    if (this.emitDeclarationOnly || (!this.optimize && chunk.files.length <= 1)) {
      return {
        remoteScopedClasses: new Set(),
        metadataMap,
        eagerlyUsedDeclarations: new Map(),
      };
    }
    const boundFiles = await Promise.all(
      chunk.files.map(async (file) => ({
        file,
        analysis: await this.ensureBoundWithMetadata(file, undefined, metadataMap),
      })),
    );
    return this.finalizePreparedChunk(chunk, boundFiles, metadataMap);
  }

  private recordChunkDeclarationFiles(chunk: nga.CompilationChunk): void {
    if (!chunk.declarationFiles) {
      return;
    }
    for (const filePath of chunk.declarationFiles) {
      this.knownFormats.set(filePath, 'dts');
    }
  }

  private recordChunkDiagnostics(chunk: nga.CompilationChunk): void {
    if (this.recordedDiagnosticChunks.has(chunk)) {
      return;
    }
    this.recordedDiagnosticChunks.add(chunk);
    this.tracer.count(Counter.FilesAnalyzed, chunk.files.length);
    this.recordChunkDeclarationFiles(chunk);
    if (chunk.removedFiles && chunk.removedFiles.length > 0) {
      for (const removed of chunk.removedFiles) {
        this.evictRemovedFile(removed);
      }
      if (this.incrementalEnabled) {
        this.incremental.recordChanges([], chunk.removedFiles);
      }
      for (const removed of chunk.removedFiles) {
        this.knownFormats.delete(removed);
      }
    }
    // `NgCompiler` skips the `SourceFileValidator` when it has construction diagnostics.
    const skipSourceFileValidator = this.optionDiagnostics.length > 0;
    for (const file of chunk.files) {
      this.recordMetadata(file);
      this.lastChunkByFile.set(file.filePath, chunk);
      const diagnostics: nga.NgDiagnostic[] = [];
      if (file.diagnostics) {
        diagnostics.push(...file.diagnostics.map(withErrorGuide));
      }
      if (!skipSourceFileValidator && file.sourceFileValidatorDiagnostics) {
        diagnostics.push(...file.sourceFileValidatorDiagnostics.map(withErrorGuide));
      }
      this.replaceDiagnostics(
        this.analysisDiagnosticsBySource,
        file.filePath,
        diagnostics.map((diag) => ({target: file.filePath, diag})),
      );
    }
  }

  /**
   * Replaces the diagnostics `source` contributed through `contributions` with `next`, leaving
   * every other file's diagnostics, and their order, untouched. Each file reports diagnostics at
   * two points (analysis, then processing) and a processed diagnostic may target another file
   * (e.g. an external template), so a re-run has to remove exactly what that run reported before.
   */
  private replaceDiagnostics(
    contributions: Map<string, DiagnosticContribution[]>,
    source: string,
    next: DiagnosticContribution[],
  ): void {
    for (const {target, diag} of contributions.get(source) ?? []) {
      const existing = this.diagnosticsMap.get(target);
      if (existing === undefined) {
        continue;
      }
      const remaining = existing.filter((d) => d !== diag);
      if (remaining.length > 0) {
        this.diagnosticsMap.set(target, remaining);
      } else {
        this.diagnosticsMap.delete(target);
      }
    }
    if (next.length === 0) {
      contributions.delete(source);
      return;
    }
    contributions.set(source, next);
    for (const {target, diag} of next) {
      const existing = this.diagnosticsMap.get(target);
      if (existing === undefined) {
        this.diagnosticsMap.set(target, [diag]);
      } else {
        existing.push(diag);
      }
    }
  }

  /** Drops every diagnostic `filePath` reported, e.g. once it has left the program. */
  private forgetDiagnosticsOf(filePath: string): void {
    this.replaceDiagnostics(this.analysisDiagnosticsBySource, filePath, []);
    this.replaceDiagnostics(this.processedDiagnosticsBySource, filePath, []);
  }

  /**
   * Evicts all cached state for a file that was deleted or left the program closure. Its known
   * format is kept, as the engine keeps it, until an update or result reports another:
   * `recordChanges` must still recognize a deleted declaration module whose ID has no `.d.ts`
   * suffix.
   */
  private evictRemovedFile(filePath: string): void {
    this.forgetDiagnosticsOf(filePath);
    this.invalidateChunkContextForFile(filePath);
    this.fileCache.delete(filePath);
    this.metadataByFile.delete(filePath);
    this.knownVirtualFiles.delete(filePath);
    this.lastChunkByFile.delete(filePath);
    this.processedFiles.delete(filePath);
    this.currentProcessedFiles.delete(filePath);
    this.currentProcessErrors.delete(filePath);
    this.processedResourceOwners.delete(filePath);
    this.unresolvedTemplateStyleFiles.delete(filePath);
    this.ngContentSignatureByFile.delete(filePath);
    this.jsDirtyFiles.delete(filePath);
    this.componentTemplateConsumers.delete(filePath);
    for (const consumers of this.componentTemplateConsumers.values()) {
      consumers.delete(filePath);
    }
  }

  private recordMetadata(result: nga.AnalysisResult): void {
    if (result.idKind === 'virtual') {
      this.knownVirtualFiles.add(result.filePath);
    }
    if (result.format !== undefined) {
      this.knownFormats.set(result.filePath, result.format);
    }
    if (this.metadataByFile.get(result.filePath) === result) {
      return;
    }
    this.metadataByFile.set(result.filePath, result);
    // Template consumers only drive incremental invalidation and delta passes.
    if (this.incrementalEnabled) {
      this.recordComponentTemplateConsumers(result.filePath, result);
    }
  }

  private readonly isDeclarationFile = (filePath: string): boolean => {
    const known = this.knownFormats.get(filePath);
    return known !== undefined ? known === 'dts' : isDeclarationFilePath(filePath);
  };

  private invalidateCachedFile(filePath: string): void {
    this.fileCache.delete(filePath);
    this.metadataByFile.delete(filePath);
    this.invalidateChunkContextForFile(filePath);
  }

  private invalidateChunkContextForFile(filePath: string): void {
    const chunk = this.lastChunkByFile.get(filePath);
    if (chunk !== undefined) {
      this.chunkContextCache.delete(chunk);
    }
    for (const pending of this.pendingDeltaChunks) {
      if (pending.files.some((f) => f.filePath === filePath)) {
        this.chunkContextCache.delete(pending);
      }
    }
  }

  /** Drops the reusable output of each file in `owners` and marks it for re-emit. */
  private dropProcessedOutput(owners: Iterable<string>): void {
    for (const ownerTs of owners) {
      this.processedFiles.delete(ownerTs);
      this.jsDirtyFiles.add(ownerTs);
    }
  }

  private recordComponentTemplateConsumers(filePath: string, result: nga.AnalysisResult): void {
    for (const consumers of this.componentTemplateConsumers.values()) {
      consumers.delete(filePath);
    }
    const ngContentParts: string[] = [];
    for (const cls of result.classes) {
      const component = cls.component;
      if (!component) {
        continue;
      }
      if (cls.className) {
        ngContentParts.push(`${cls.className}:${this.ngContentSignatureOf(component)}`);
      }
      if (component.templateUrl?.resolvedPath) {
        this.knownResources.add(component.templateUrl.resolvedPath);
        if (component.templateUrl.idKind === 'virtual') {
          this.knownVirtualFiles.add(component.templateUrl.resolvedPath);
        }
      }
      for (const styleUrl of component.styleUrls ?? []) {
        if (styleUrl.resolvedPath) {
          this.knownResources.add(styleUrl.resolvedPath);
          if (styleUrl.idKind === 'virtual') {
            this.knownVirtualFiles.add(styleUrl.resolvedPath);
          }
        }
      }
      const declarations = [
        ...(component.resolvedDeclarations ?? []),
        ...(component.resolvedDeferredDeclarations ?? []),
        ...Object.values(component.resolvedDeferredDeclarationsByBlock ?? {}).flat(),
      ];
      for (const decl of declarations) {
        if (!needsNgContentSelectors(decl) || !decl.filePath || decl.filePath === filePath) {
          continue;
        }
        let consumers = this.componentTemplateConsumers.get(decl.filePath);
        if (!consumers) {
          consumers = new Set<string>();
          this.componentTemplateConsumers.set(decl.filePath, consumers);
        }
        consumers.add(filePath);
      }
    }
    const nextSignature = ngContentParts.join(';');
    const prevSignature = this.ngContentSignatureByFile.get(filePath);
    this.ngContentSignatureByFile.set(filePath, nextSignature);
    if (prevSignature !== undefined && prevSignature !== nextSignature) {
      for (const consumer of this.componentTemplateConsumers.get(filePath) ?? []) {
        this.jsDirtyFiles.add(consumer);
        this.invalidateChunkContextForFile(consumer);
      }
    }
  }

  private finalizePreparedChunk(
    chunk: nga.CompilationChunk,
    boundFiles: Array<{file: nga.AnalysisResult; analysis: FileAnalysis}>,
    metadataMap: Map<string, nga.AnalysisResult>,
  ): ChunkContext {
    const remoteScopedClasses = new Set<string>();
    const eagerlyUsedDeclarations = new Map<string, nga.DeclarationMetadata[]>();
    const cyclicClasses = new Set<string>();
    const cycleDiagnostics = new Map<string, nga.NgDiagnostic[]>();

    // Identify template dependencies of components in the chunk and check cycleProne.
    const chunkFileIds = new Set(chunk.files.map((f) => f.fileId));
    const fileIdToPath = new Map<number, string>(chunk.files.map((f) => [f.fileId, f.filePath]));
    const dynamicGraph = seedStaticChunkGraph(chunk, chunkFileIds);

    for (const {file, analysis} of boundFiles) {
      if (!analysis) continue;

      for (const classMeta of file.classes) {
        if (!classMeta.component || !classMeta.className) continue;
        const className = classMeta.className;

        const classKey = makeClassKey(className, classMeta.span.start);
        const boundTarget = analysis.preparedTcbData?.boundTargetMap.get(classKey);
        if (!boundTarget) continue;

        const eagerDecls = collectEagerTemplateDeclarations(
          file.filePath,
          classMeta.component,
          boundTarget,
        );
        const componentKey = `${file.filePath}#${className}`;

        if (this.compilationMode !== 'partial') {
          eagerlyUsedDeclarations.set(componentKey, eagerDecls);
        }

        if (classMeta.component.standalone && !classMeta.component.declaringNgModule) {
          continue;
        }

        if (this.compilationMode === 'partial') {
          // In partial mode, remote scoping (`ɵɵsetComponentScope`) is forbidden. Any cyclic
          // eager template dependency is a fatal error.
          const cycleDiag = buildPartialCycleDiagnostic(
            file,
            classMeta,
            eagerDecls,
            chunkFileIds,
            fileIdToPath,
            dynamicGraph,
          );
          if (cycleDiag !== null) {
            cyclicClasses.add(componentKey);
            let diags = cycleDiagnostics.get(file.filePath);
            if (!diags) {
              diags = [];
              cycleDiagnostics.set(file.filePath, diags);
            }
            diags.push(cycleDiag);
            continue;
          }
          recordSyntheticImportEdges(dynamicGraph, file.fileId, eagerDecls, chunkFileIds);
          continue;
        }

        if (hasEagerDependencyCycle(file.fileId, eagerDecls, chunkFileIds, dynamicGraph)) {
          remoteScopedClasses.add(componentKey);
          continue;
        }

        recordSyntheticImportEdges(dynamicGraph, file.fileId, eagerDecls, chunkFileIds);
      }
    }

    return {
      remoteScopedClasses,
      metadataMap,
      eagerlyUsedDeclarations,
      cyclicClasses,
      cycleDiagnostics,
    };
  }

  async init(): Promise<void> {
    const iterator =
      this.optimize && !this.emitDeclarationOnly ? this.analyzeOptimized() : this.analyze();
    for await (const _ of iterator) {
    }
  }

  /**
   * Resolves once every update queued so far has been applied, or has failed.
   *
   * This is a barrier for readers (the language service awaits it before each request), not a
   * report of how the updates went: a failed update's error goes to that update's caller, and
   * rethrowing it here would fail every later request for an error the requester can't act on.
   */
  async ensureReady(): Promise<void> {
    await this.pendingCompilation;
  }

  async updateFileContent(updates: nga.FileUpdate[]): Promise<void> {
    if (updates.length === 0) {
      return;
    }
    await this.enqueueUpdate(async () => {
      await this.recordInvalidations(
        updates.map(({filePath, idKind, format}) => ({
          filePath,
          updateType: nga.FileUpdateType.Changed,
          ...(idKind !== undefined ? {idKind} : {}),
          ...(format !== undefined ? {format} : {}),
        })),
      );
      return this.analyzer.updateFileContent(updates);
    });
  }

  async invalidateFiles(updates: nga.FileInvalidation[]): Promise<void> {
    if (updates.length === 0) {
      return;
    }
    await this.enqueueUpdate(async () => {
      await this.recordInvalidations(updates);
      return this.analyzer.invalidateFiles(updates);
    });
  }

  /**
   * Replaces the compilation roots in the underlying analyzer and refreshes stale analyses on the
   * queued delta pass.
   */
  async setEntryPoints(entryPoints: nga.ModuleRef[]): Promise<void> {
    await this.enqueueUpdate(async () => {
      const invalidated = await this.analyzer.setEntryPoints(entryPoints);
      if (this.incrementalEnabled && invalidated.length > 0) {
        this.incremental.recordChanges(invalidated, []);
      }
      return invalidated;
    });
  }

  /**
   * Flushes cached module resolutions in the underlying analyzer and refreshes stale analyses on
   * the queued delta pass.
   */
  async clearResolutionCache(): Promise<void> {
    await this.enqueueUpdate(async () => {
      if (!this.analyzer.clearResolutionCache) {
        throw new Error('Analyzer does not support clearResolutionCache');
      }
      const invalidated = await this.analyzer.clearResolutionCache();
      this.dropProcessedOutput(this.unresolvedTemplateStyleFiles);
      // The transform resolves its own inputs (e.g. Sass `@use` of a package), which the flush may
      // also have changed. Dropping every tracked file also retries previously failed transforms
      // (already recorded in `lastChunkByFile`).
      if (this.transformStylesheet !== undefined) {
        this.processedFiles.clear();
        this.dropProcessedOutput(this.lastChunkByFile.keys());
      }
      // The flush also evicts declaration files that resolved their own re-exports. None of them
      // changed, and recording one would make the tracker start over and re-emit every file. The
      // source files that import them are in `invalidated` as well.
      const changed = invalidated.filter((filePath) => !this.isDeclarationFile(filePath));
      if (this.incrementalEnabled && changed.length > 0) {
        this.incremental.recordChanges(changed, []);
      }
      return invalidated;
    });
  }

  /**
   * Applies file invalidations already executed on `this.analyzer` (e.g. when reusing a
   * `HybridCompiler` across persistent worker requests with `run()`).
   */
  applyInvalidations(
    updates: readonly nga.FileInvalidation[],
    invalidatedTsFiles: readonly string[],
    canonicalPaths?: readonly string[],
  ): void {
    this.recordCanonicalInvalidations(updates, canonicalPaths);
    for (const filePath of invalidatedTsFiles) {
      this.invalidateCachedFile(filePath);
    }
  }

  private async recordInvalidations(
    updates: ReadonlyArray<nga.FileInvalidation & {format?: nga.ModuleFormat}>,
  ): Promise<void> {
    const canonical = await this.analyzer.canonicalPaths?.(updates.map(({filePath}) => filePath));
    this.recordCanonicalInvalidations(updates, canonical);
  }

  /**
   * Records host-reported changes for incremental emit and drops what deleted files reported.
   * Both are keyed by the paths results carry, so a change is recorded under `canonicalPaths`,
   * the analyzer's form of each update's path, when the engine provides it: hosts may report a
   * path through a symlink (macOS `/tmp`, Bazel output trees) that results never mention.
   */
  private recordCanonicalInvalidations(
    updates: ReadonlyArray<nga.FileInvalidation & {format?: nga.ModuleFormat}>,
    canonicalPaths: readonly string[] | undefined,
  ): void {
    const changed: string[] = [];
    const deleted: string[] = [];
    let resetBaseline = false;
    updates.forEach(({filePath: hostPath, updateType, idKind, format}, i) => {
      const isVirtual =
        idKind === 'virtual' || (idKind === undefined && this.knownVirtualFiles.has(hostPath));
      if (isVirtual) {
        this.knownVirtualFiles.add(hostPath);
      }
      const filePath = isVirtual ? hostPath : (canonicalPaths?.[i] ?? hostPath);
      if (this.isDeclarationFile(filePath)) {
        resetBaseline = true;
      }
      if (format !== undefined) {
        this.knownFormats.set(filePath, format);
      }
      // A resource no component is known to use may still be read during processing (e.g. a
      // stylesheet a template links that could not be read before), so every reusable output is
      // dropped. Sources and config files (a `tsconfig.json` edit is how roots change) are never
      // read that way, and are tracked through the analyzer instead. Whether a reprocessed file
      // is then re-emitted is decided by its output (`IncrementalEmitTracker`), so this costs
      // processing time, not spurious emits.
      if (
        !isVirtual &&
        !isSourceOrConfigFile(filePath) &&
        !this.knownFormats.has(filePath) &&
        !this.lastChunkByFile.has(filePath) &&
        !this.knownResources.has(filePath)
      ) {
        this.processedFiles.clear();
        for (const knownTs of this.lastChunkByFile.keys()) {
          this.jsDirtyFiles.add(knownTs);
        }
      }
      // Owners whose processed output (template `<link>` or `transformStylesheet`) read the update,
      // whether or not its text changed. Files the analyzer then reports as stale only through a
      // dependency reuse their output by fingerprint.
      this.dropProcessedOutput(this.processedResourceOwners.ownersOf(filePath));
      if (hostPath !== filePath) {
        this.dropProcessedOutput(this.processedResourceOwners.ownersOf(hostPath));
      }
      this.invalidateCachedFile(filePath);
      if (updateType === nga.FileUpdateType.Deleted) {
        deleted.push(filePath);
        this.evictRemovedFile(filePath);
      } else {
        // A file reported as changed re-runs the transform for its inline styles even when its
        // text is unchanged (e.g. an untracked partial they `@use` changed).
        if (this.transformStylesheet !== undefined) {
          this.processedFiles.delete(filePath);
          if (this.lastChunkByFile.has(filePath)) {
            this.jsDirtyFiles.add(filePath);
          }
        }
        changed.push(filePath);
      }
    });
    // Any non-delete update (including a new virtual resource or a previously deleted path
    // resource re-created under the same ID) may satisfy a template `<link rel="stylesheet">`
    // that previously failed to resolve or load.
    if (changed.length > 0) {
      this.dropProcessedOutput(this.unresolvedTemplateStyleFiles);
    }
    if (this.incrementalEnabled) {
      if (resetBaseline) {
        this.incremental.invalidateBaseline();
      }
      this.incremental.recordChanges(changed, deleted);
    }
    for (const filePath of deleted) {
      this.knownFormats.delete(filePath);
    }
  }

  /**
   * Runs `applyUpdate` and the delta pass that follows it once every earlier update has
   * settled, so the analyzer sees updates one at a time and in call order.
   *
   * The returned promise rejects if this update fails. `pendingCompilation` itself never
   * rejects: a rejected link would skip every later update and make `ensureReady` throw for the
   * rest of the session.
   */
  private enqueueUpdate(applyUpdate: () => Promise<string[]>): Promise<void> {
    const update = this.pendingCompilation.then(() => this.runUpdate(applyUpdate));
    this.pendingCompilation = update.catch(() => {});
    return update;
  }

  private async runUpdate(applyUpdate: () => Promise<string[]>): Promise<void> {
    try {
      const invalidatedTsFiles = await applyUpdate();
      for (const filePath of invalidatedTsFiles) {
        this.invalidateCachedFile(filePath);
      }
      const iterator = this.optimize
        ? this.analyzer.analyzeOptimizedDelta()
        : this.analyzer.analyzeDelta();
      for await (const chunk of iterator) {
        this.recordChunkDeclarationFiles(chunk);
        if (chunk.files.length > 0 || (chunk.removedFiles && chunk.removedFiles.length > 0)) {
          for (const file of chunk.files) {
            this.invalidateCachedFile(file.filePath);
          }
          for (const removed of chunk.removedFiles ?? []) {
            this.invalidateCachedFile(removed);
          }
          this.pendingDeltaChunks.push(chunk);
        }
      }
    } catch (error) {
      // A failed update may stop partway through, so there's no telling which cached analyses are
      // stale. Drop them all.
      this.fileCache.clear();
      this.metadataByFile.clear();
      this.pendingDeltaChunks.length = 0;
      this.chunkContextCache = new WeakMap();
      throw error;
    }
  }

  analyze(): AsyncIterable<nga.CompilationChunk> {
    return this.fullAsync(this.analyzer.analyze());
  }

  analyzeOptimized(): AsyncIterable<nga.CompilationChunk> {
    return this.fullAsync(this.analyzer.analyzeOptimized());
  }

  private recordFullChunk(chunk: nga.CompilationChunk): void {
    this.recordChunkDiagnostics(chunk);
  }

  private async *fullAsync(
    chunks: AsyncIterable<nga.CompilationChunk>,
  ): AsyncGenerator<nga.CompilationChunk, void, unknown> {
    this.jsDirtyFiles.clear();
    this.pendingDeltaChunks.length = 0;
    if (!this.incrementalEnabled) {
      this.chunkContextCache = new WeakMap();
      this.recordedDiagnosticChunks = new WeakSet();
    }
    for await (const chunk of chunks) {
      this.recordFullChunk(chunk);
      yield chunk;
    }
  }

  private recordDeltaChunk(chunk: nga.CompilationChunk, yieldedFiles: Set<string>): boolean {
    this.recordChunkDiagnostics(chunk);
    for (const file of chunk.files) {
      yieldedFiles.add(file.filePath);
    }
    return chunk.files.length > 0 || Boolean(chunk.removedFiles && chunk.removedFiles.length > 0);
  }

  private *drainJsDirtyChunks(yieldedFiles: Set<string>): Generator<nga.CompilationChunk> {
    while (this.jsDirtyFiles.size > 0) {
      const dirtyFile = this.jsDirtyFiles.values().next().value!;
      this.jsDirtyFiles.delete(dirtyFile);
      if (yieldedFiles.has(dirtyFile)) {
        continue;
      }
      const prevChunk = this.lastChunkByFile.get(dirtyFile);
      if (!prevChunk) {
        continue;
      }
      const refreshedFiles = prevChunk.files.map((f) => this.metadataByFile.get(f.filePath) ?? f);
      const refreshedChunk: nga.CompilationChunk = {
        files: refreshedFiles,
        staticEdges: prevChunk.staticEdges,
      };
      this.recordChunkDiagnostics(refreshedChunk);
      for (const f of refreshedFiles) {
        yieldedFiles.add(f.filePath);
      }
      yield refreshedChunk;
    }
  }

  analyzeDelta(): AsyncIterable<nga.CompilationChunk> {
    return this.deltaAsync(this.analyzer.analyzeDelta());
  }

  analyzeOptimizedDelta(): AsyncIterable<nga.CompilationChunk> {
    return this.deltaAsync(this.analyzer.analyzeOptimizedDelta());
  }

  private async *deltaAsync(
    chunks: AsyncIterable<nga.CompilationChunk>,
  ): AsyncGenerator<nga.CompilationChunk, void, unknown> {
    const yieldedFiles = new Set<string>();
    for (const chunk of this.pendingDeltaChunks.splice(0)) {
      if (this.recordDeltaChunk(chunk, yieldedFiles)) {
        yield chunk;
      }
    }
    for await (const chunk of chunks) {
      if (this.recordDeltaChunk(chunk, yieldedFiles)) {
        yield chunk;
      }
    }
    yield* this.drainJsDirtyChunks(yieldedFiles);
  }

  private beginCompilationPass(): {useDelta: boolean; useOptimized: boolean} {
    const useDelta = this.hasCompiled && this.incrementalEnabled;
    if (!useDelta) {
      this.currentProcessedFiles.clear();
      this.currentProcessErrors.clear();
      if (!this.incrementalEnabled) {
        this.fileCache.clear();
        this.metadataByFile.clear();
        this.lastChunkByFile.clear();
        this.chunkContextCache = new WeakMap();
        this.recordedDiagnosticChunks = new WeakSet();
        this.processedFiles.clear();
        this.processedResourceOwners.clear();
        this.unresolvedTemplateStyleFiles.clear();
        this.analysisDiagnosticsBySource.clear();
        this.processedDiagnosticsBySource.clear();
        this.diagnosticsMap.clear();
      }
    }
    return {useDelta, useOptimized: this.optimize && !this.emitDeclarationOnly};
  }

  /**
   * Runs an initial or incremental delta compilation pass, preparing and processing only the
   * chunks affected since the previous build (or all chunks on the initial build / when
   * `incremental` is `false`), and returns the full map of current `ProcessedFile`s across the
   * program.
   */
  async compile(options?: CompileOptions): Promise<ReadonlyMap<string, ProcessedFile>> {
    const {useDelta, useOptimized} = this.beginCompilationPass();
    const chunks = useDelta
      ? useOptimized
        ? this.analyzeOptimizedDelta()
        : this.analyzeDelta()
      : useOptimized
        ? this.analyzeOptimized()
        : this.analyze();

    for await (const chunk of chunks) {
      if (chunk.files.length === 0) {
        continue;
      }
      const chunkContext = await this.prepareChunk(chunk);
      for (const fileResult of chunk.files) {
        const filePath = fileResult.filePath;
        if (isHostLoadFailure(fileResult)) {
          this.currentProcessedFiles.delete(filePath);
          this.currentProcessErrors.delete(filePath);
          this.processedFiles.delete(filePath);
          this.processedResourceOwners.delete(filePath);
          this.unresolvedTemplateStyleFiles.delete(filePath);
          this.replaceDiagnostics(this.processedDiagnosticsBySource, filePath, []);
          this.recordForIncrementalEmit(fileResult, chunkContext, undefined);
          continue;
        }
        const content = options?.readFile
          ? options.readFile(filePath)
          : (this.fileCache.get(filePath)?.sourceContent ??
            (await this.analyzer.getFileContent(filePath)));
        if (content === undefined) {
          this.currentProcessedFiles.delete(filePath);
          continue;
        }
        try {
          const processed = await this.processFile(filePath, content, fileResult, chunkContext);
          this.currentProcessedFiles.set(filePath, processed);
          this.currentProcessErrors.delete(filePath);
        } catch (e: unknown) {
          this.currentProcessedFiles.delete(filePath);
          this.currentProcessErrors.set(filePath, e instanceof Error ? e.message : String(e));
        }
      }
    }
    this.hasCompiled = true;
    return this.currentProcessedFiles;
  }

  /**
   * Returns a predicate `(filePath: string) => boolean` for `ts.Program.emit` that decides whether
   * `filePath` must be emitted in the current build. When `incremental` is `false`, every file is
   * emitted.
   */
  createEmitFilter(): (filePath: string) => boolean {
    if (!this.incrementalEnabled) {
      return () => true;
    }
    return this.incremental.createEmitFilter();
  }

  /** Records the source files whose `.js`/`.d.ts` outputs were emitted in the current build. */
  recordSuccessfulEmit(emittedFiles: Iterable<string>): void {
    if (!this.incrementalEnabled) {
      return;
    }
    this.incremental.recordSuccessfulEmit(emittedFiles);
  }

  /** Returns the latest cached `AnalysisResult` for `filePath`, or queries the analyzer if needed. */
  async getCachedMetadata(filePath: string): Promise<nga.AnalysisResult | null> {
    return this.metadataByFile.get(filePath) ?? (await this.analyzer.getMetadataForFile(filePath));
  }

  async getTcbForFile(filePath: string): Promise<string | null> {
    return (await this.ensureTcb(filePath)).tcb || null;
  }

  private hasTcbCandidates(classes: nga.ClassMetadata[]): boolean {
    return classes.some(
      (c) =>
        Boolean(c.className) &&
        ((c.component !== undefined && !c.component.isJit) ||
          (c.directive !== undefined &&
            !c.directive.isJit &&
            this.tcbConfig.typeCheckHostBindings !== false &&
            (c.directive.hostProperties.length > 0 ||
              c.hostBindings.length > 0 ||
              c.hostListeners.length > 0))),
    );
  }

  private prepareFileAnalysisForBinding(
    result: nga.AnalysisResult,
    content?: string,
    knownMetadata?: ReadonlyMap<string, nga.AnalysisResult>,
  ): {
    fileAnalysis: FileAnalysis;
    effectiveContent: string | undefined;
    boundFingerprint: string | undefined;
    reuseExisting: boolean;
  } {
    const normalized = result.filePath;
    this.recordMetadata(result);
    const fileAnalysis = getOrCreateFileAnalysis(this.fileCache, normalized);
    if (!this.hasTcbCandidates(result.classes)) {
      fileAnalysis.parsedTemplates.clear();
      fileAnalysis.preparedTcbData = null;
      fileAnalysis.tcb = null;
      fileAnalysis.boundFingerprint = undefined;
      return {
        fileAnalysis,
        effectiveContent: content,
        boundFingerprint: undefined,
        reuseExisting: true,
      };
    }

    const effectiveContent = content ?? fileAnalysis.sourceContent;
    const boundFingerprint =
      effectiveContent !== undefined
        ? this.computeBoundFingerprint(normalized, effectiveContent, result, knownMetadata)
        : undefined;
    if (
      fileAnalysis.preparedTcbData !== undefined &&
      boundFingerprint !== undefined &&
      fileAnalysis.boundFingerprint === boundFingerprint
    ) {
      return {fileAnalysis, effectiveContent, boundFingerprint, reuseExisting: true};
    }
    if (
      fileAnalysis.boundFingerprint !== undefined &&
      fileAnalysis.boundFingerprint !== boundFingerprint
    ) {
      fileAnalysis.parsedTemplates.clear();
      fileAnalysis.preparedTcbData = undefined;
      fileAnalysis.tcb = undefined;
    }
    return {fileAnalysis, effectiveContent, boundFingerprint, reuseExisting: false};
  }

  /**
   * Asynchronously ensures that the targets for the given file are bound.
   * This is used in sidecar/async mode to avoid blocking CPU tasks.
   */
  async ensureBound(filePath: string): Promise<FileAnalysis> {
    const cached = this.fileCache.get(filePath);
    if (cached && cached.preparedTcbData !== undefined && this.metadataByFile.has(filePath)) {
      return cached;
    }
    const result = await this.getCachedMetadata(filePath);
    if (!result) {
      return unanalyzedFile(filePath);
    }
    return this.ensureBoundWithMetadata(result);
  }

  /** Asynchronously binds template targets using a pre-fetched `AnalysisResult`. */
  async ensureBoundWithMetadata(
    result: nga.AnalysisResult,
    content?: string,
    knownMetadata?: ReadonlyMap<string, nga.AnalysisResult>,
  ): Promise<FileAnalysis> {
    const {fileAnalysis, effectiveContent, boundFingerprint, reuseExisting} =
      this.prepareFileAnalysisForBinding(result, content, knownMetadata);
    if (reuseExisting) {
      return fileAnalysis;
    }
    const filePath = result.filePath;
    const fileContent =
      effectiveContent !== undefined
        ? effectiveContent
        : await this.analyzer.getFileContent(filePath);
    const tcbTargets = await buildTcbTargets(
      filePath,
      fileContent,
      result.classes,
      fileAnalysis.parsedTemplates,
      this.templateParseOptions,
      this.tcbConfig,
      {
        analyzer: this.analyzer,
        fileCache: this.fileCache,
        knownMetadata,
        onMetadata: (metadata) => this.recordMetadata(metadata),
      },
      this.tracer,
    );
    const finalFingerprint =
      boundFingerprint ??
      this.computeBoundFingerprint(filePath, fileContent, result, knownMetadata);
    const prepared = this.tracer.slice(SpanKind.PrepareTcbTargets, () =>
      prepareTcbTargets(
        filePath,
        tcbTargets,
        fileContent,
        this.tcbConfig,
        result.classes,
        this.tracer,
      ),
    );
    fileAnalysis.preparedTcbData = prepared ?? null;
    fileAnalysis.sourceContent = fileContent;
    fileAnalysis.boundFingerprint = finalFingerprint;
    return fileAnalysis;
  }

  private computeBoundFingerprint(
    filePath: string,
    content: string | undefined,
    result: nga.AnalysisResult,
    knownMetadata?: ReadonlyMap<string, nga.AnalysisResult>,
  ): string | undefined {
    if (content === undefined || !this.incrementalEnabled) {
      return undefined;
    }
    const pieces = [
      content,
      this.serializeCached(result),
      this.serializeCached(this.tcbConfig),
      this.serializeCached(this.templateParseOptions),
    ];
    for (const cls of result.classes) {
      if (!cls.className || !cls.component) {
        continue;
      }
      const depInputs = this.dependencyTemplateInputs(filePath, cls.component, knownMetadata);
      if (depInputs === null) {
        return undefined;
      }
      pieces.push(...depInputs);
    }
    return fingerprintOf(pieces);
  }

  /** Generates and caches the Type Check Block (TCB) for `filePath` on demand. */
  private async ensureTcb(filePath: string): Promise<FileAnalysis> {
    const fileAnalysis = await this.ensureBound(filePath);

    if (fileAnalysis.tcb !== undefined) {
      return fileAnalysis;
    }

    if (!this.optimize || !fileAnalysis.preparedTcbData) {
      fileAnalysis.tcb = null;
      return fileAnalysis;
    }

    const normPath = fileAnalysis.filePath;
    const result = await this.getCachedMetadata(normPath);
    if (!result) {
      fileAnalysis.tcb = null;
      return fileAnalysis;
    }

    const tcbResult = generateTcbCode(
      normPath,
      fileAnalysis.preparedTcbData,
      this.tcbConfig,
      result.namespaceAliasConflicts,
    );
    if (!tcbResult) {
      fileAnalysis.tcb = null;
      return fileAnalysis;
    }

    let inlineTcbInfo = {sourceContent: '', classes: [] as nga.ClassMetadata[]};
    if (tcbResult.isInline) {
      const content = fileAnalysis.sourceContent ?? (await this.analyzer.getFileContent(normPath));
      inlineTcbInfo = {
        sourceContent: content,
        classes: result.classes,
      };
    }

    const tcbCode = combineTcbContent(tcbResult, normPath, inlineTcbInfo);
    fileAnalysis.tcb = tcbCode;

    return fileAnalysis;
  }

  async getParsedTemplate(filePath: string, classKey: string): Promise<any | null> {
    const parsed = (await this.ensureBound(filePath)).parsedTemplates.get(classKey);
    return parsed ? {...parsed, nodes: parsed.diagNodes} : null;
  }

  async getHostElement(filePath: string, classKey: string): Promise<any | null> {
    return (
      (await this.ensureBound(filePath)).preparedTcbData?.hostElementsMap.get(classKey) ?? null
    );
  }

  async getTypeCheckIdMap(filePath: string): Promise<Map<string, string> | null> {
    return (await this.ensureBound(filePath)).preparedTcbData?.typeCheckIdMap ?? null;
  }

  async getClassMetadata(file: nga.ModuleRef): Promise<nga.AnalysisResult | null> {
    return this.analyzer.getMetadataForFile(file);
  }

  /** `fileId` is the file's trace id from `Tracer.newFileId`, or 0 when untraced. */
  async processFile(
    filePath: string,
    content: string,
    metadata?: nga.AnalysisResult,
    chunkContext?: ChunkContext,
    fileId = 0,
  ): Promise<ProcessedFile> {
    const result = metadata || (await this.analyzer.getMetadataForFile(filePath));
    if (result) {
      this.recordMetadata(result);
    }
    const normPath = result ? result.filePath : filePath;
    let processed: ProcessedFile | undefined;
    try {
      const boundFingerprint = result
        ? this.computeBoundFingerprint(normPath, content, result, chunkContext?.metadataMap)
        : undefined;
      const fingerprint = this.processingFingerprint(
        normPath,
        result,
        chunkContext,
        boundFingerprint,
      );
      const reused = this.reusableOutput(normPath, fingerprint);
      if (!reused && result) {
        this.invalidateStaleFileAnalysis(normPath, content, boundFingerprint, chunkContext);
      }
      if (reused) {
        processed = this.adoptReused(normPath, reused);
      } else {
        const fresh = await processFile(
          this,
          normPath,
          content,
          result || undefined,
          chunkContext,
          fileId,
        );
        if (fresh.stylesheetDependencies?.length) {
          fresh.stylesheetDependencies = await this.canonicalStylesheetDependencies(
            fresh.stylesheetDependencies,
          );
        }
        processed = this.rememberProcessed(normPath, result, fingerprint, fresh);
      }
      this.recordProcessedDiagnostics(normPath, processed);
      return processed;
    } catch (e) {
      this.processedFiles.delete(normPath);
      throw e;
    } finally {
      this.recordForIncrementalEmit(result, chunkContext, processed);
    }
  }

  private invalidateStaleFileAnalysis(
    filePath: string,
    content: string,
    nextFingerprint: string | undefined,
    chunkContext: ChunkContext | undefined,
  ): void {
    const existing = this.fileCache.get(filePath);
    if (!existing) {
      return;
    }
    // Without incremental compilation the binding has no fingerprint to be validated against.
    // `prepareChunk` binds the files of a chunk afresh, but outside of a chunk the cached binding
    // may predate a change to a dependency's metadata, so it can't be trusted.
    const unverifiable = !this.incrementalEnabled && chunkContext === undefined;
    if (
      unverifiable ||
      existing.sourceContent !== content ||
      (existing.boundFingerprint !== undefined && existing.boundFingerprint !== nextFingerprint)
    ) {
      existing.parsedTemplates.clear();
      existing.preparedTcbData = undefined;
      existing.tcb = undefined;
    }
    existing.boundFingerprint = nextFingerprint;
    existing.sourceContent = content;
  }

  /**
   * The output `filePath` can reuse instead of being processed, if any. In verification mode
   * there is none, but the would-be reused output is kept so `rememberProcessed` can compare it
   * with what processing actually produces.
   */
  private reusableOutput(filePath: string, fingerprint: string | null): ProcessedFile | undefined {
    const reused =
      fingerprint !== null ? this.processedFiles.get(filePath, fingerprint) : undefined;
    if (reused !== undefined && this.verifyReusedProcessedFiles) {
      this.pendingVerification.set(filePath, reused);
      return undefined;
    }
    return reused;
  }

  /**
   * Maps the dependencies `transformStylesheet` reported to the analyzer's form of each path, so
   * they match the canonical paths updates are recorded under. Virtual IDs and anything else that
   * is not an absolute file path are kept as given: the engine would treat them as paths.
   */
  private async canonicalStylesheetDependencies(deps: readonly string[]): Promise<string[]> {
    const paths = deps.filter((dep) => isAbsoluteFilePath(dep) && !this.knownVirtualFiles.has(dep));
    if (paths.length === 0 || !this.analyzer.canonicalPaths) {
      return Array.from(new Set(deps));
    }
    const canonical = await this.analyzer.canonicalPaths(paths);
    const canonicalByPath = new Map(paths.map((dep, i) => [dep, canonical[i]]));
    return Array.from(new Set(deps.map((dep) => canonicalByPath.get(dep) ?? dep)));
  }

  /** Repeats what processing `filePath` does besides returning its output. */
  private adoptReused(filePath: string, reused: ProcessedFile): ProcessedFile {
    this.tracer.count(Counter.FilesReused);
    if (reused.tcb) {
      getOrCreateFileAnalysis(this.fileCache, filePath).tcb = reused.tcb.code;
    }
    return reused;
  }

  private rememberProcessed(
    filePath: string,
    result: nga.AnalysisResult | null | undefined,
    fingerprint: string | null,
    processed: ProcessedFile,
  ): ProcessedFile {
    const reusable = this.pendingVerification.get(filePath);
    if (reusable !== undefined) {
      this.pendingVerification.delete(filePath);
      assertSameProcessedOutput(filePath, reusable, processed);
    }
    const ownedResources: string[] = [];
    if (processed.referencedStyleFiles && processed.referencedStyleFiles.length > 0) {
      ownedResources.push(...processed.referencedStyleFiles);
      for (const styleFile of processed.referencedStyleFiles) {
        this.knownResources.add(styleFile);
      }
      for (const virtualStyleFile of processed.referencedVirtualStyleFiles ?? []) {
        this.knownVirtualFiles.add(virtualStyleFile);
      }
    }
    if (processed.stylesheetDependencies && processed.stylesheetDependencies.length > 0) {
      ownedResources.push(...processed.stylesheetDependencies);
      for (const dep of processed.stylesheetDependencies) {
        this.knownResources.add(dep);
      }
    }
    if (this.transformStylesheet !== undefined && result) {
      for (const {component} of result.classes) {
        if (!component) {
          continue;
        }
        if (component.templateUrl?.resolvedPath) {
          ownedResources.push(component.templateUrl.resolvedPath);
        }
        for (const styleUrl of component.styleUrls ?? []) {
          if (!styleUrl.isMissing && styleUrl.resolvedPath) {
            ownedResources.push(styleUrl.resolvedPath);
          }
        }
      }
    }
    this.processedResourceOwners.set(filePath, ownedResources);
    if (processed.hasUnresolvedStyleLinks) {
      this.unresolvedTemplateStyleFiles.add(filePath);
    } else {
      this.unresolvedTemplateStyleFiles.delete(filePath);
    }
    if (fingerprint === null) {
      this.processedFiles.delete(filePath);
    } else {
      this.processedFiles.set(filePath, fingerprint, processed);
    }
    return processed;
  }

  /**
   * Fingerprints everything processing `filePath` reads besides the compiler's own options, or
   * `null` when the output must not be reused:
   *
   * - `boundFingerprint`, which covers the file's content, `AnalysisResult` (including external
   *   templates/styles and resolved dependencies), `tcbConfig`, `templateParseOptions`, and the
   *   `<ng-content>` tags of the cross-file component templates read for `ngContentSelectors`;
   * - from the chunk: whether each of its components is remotely scoped, and for each of its
   *   NgModules, which components it remotely scopes with which dependencies.
   *
   * Stylesheets a template links (`<link rel="stylesheet">`) are read during processing and are
   * not fingerprinted; a change to a non-TS file that is no known resource drops every reusable
   * output instead (see `recordCanonicalInvalidations`).
   */
  private processingFingerprint(
    filePath: string,
    result: nga.AnalysisResult | null | undefined,
    chunkContext: ChunkContext | undefined,
    boundFingerprint: string | undefined,
  ): string | null {
    if (!this.reuseProcessedFiles || !result || boundFingerprint === undefined) {
      return null;
    }
    const pieces = [boundFingerprint, `mode:${this.compilationMode}`];
    const remoteScoped = chunkContext?.remoteScopedClasses;
    const cyclic = chunkContext?.cyclicClasses;
    for (const cls of result.classes) {
      if (!cls.className) {
        continue;
      }
      if (cls.component) {
        const key = `${filePath}#${cls.className}`;
        pieces.push(`remote:${remoteScoped?.has(key) ?? false}`);
        if (cyclic?.has(key)) {
          pieces.push(`cyclic:true`);
        }
      }
      if (cls.ngModule) {
        pieces.push(...remoteScopeInputs(filePath, cls, chunkContext));
      }
    }
    const cycleDiags = chunkContext?.cycleDiagnostics?.get(filePath);
    if (cycleDiags && cycleDiags.length > 0) {
      pieces.push(`cycleDiags:${JSON.stringify(cycleDiags)}`);
    }
    return fingerprintOf(pieces);
  }

  /**
   * What `resolveNgContentSelectors` reads off the cross-file component dependencies of
   * `component` (the `<ng-content>` tags of their templates, see `ngContentSignature`), or `null`
   * if one of them can't be read.
   */
  private dependencyTemplateInputs(
    filePath: string,
    component: nga.ComponentMetadata,
    knownMetadata?: ReadonlyMap<string, nga.AnalysisResult>,
  ): string[] | null {
    const inputs: string[] = [];
    const declarations = [
      ...(component.resolvedDeclarations ?? []),
      ...(component.resolvedDeferredDeclarations ?? []),
      ...Object.values(component.resolvedDeferredDeclarationsByBlock ?? {}).flat(),
    ];
    for (const decl of declarations) {
      if (!needsNgContentSelectors(decl) || !decl.filePath || decl.filePath === filePath) {
        continue;
      }
      const metadata = knownMetadata?.get(decl.filePath) ?? this.metadataByFile.get(decl.filePath);
      if (metadata === undefined) {
        return null;
      }
      const declaring = metadata?.classes.find(
        (c) => c.className === decl.name && c.nameSpan?.start === decl.nameSpan.start,
      );
      inputs.push(
        `dep:${decl.filePath}#${decl.name}`,
        declaring?.component ? this.ngContentSignatureOf(declaring.component) : 'null',
      );
    }
    return inputs;
  }

  private serializeCached(value: object | null | undefined): string {
    if (value === null || value === undefined) {
      return 'null';
    }
    let cached = this.serializedObjects.get(value);
    if (cached === undefined) {
      cached = JSON.stringify(value);
      this.serializedObjects.set(value, cached);
    }
    return cached;
  }

  /** `ngContentSignature` of `component`'s template, computed once per metadata object. */
  private ngContentSignatureOf(component: nga.ComponentMetadata): string {
    let cached = this.ngContentSignatures.get(component);
    if (cached === undefined) {
      cached = ngContentSignature(component.template ?? '');
      this.ngContentSignatures.set(component, cached);
    }
    return cached;
  }

  /**
   * Records what `result` contributes to incremental re-emit decisions. Runs even when processing
   * throws (`processed` is `undefined` then), so the file's previous semantics never outlive it.
   */
  private recordForIncrementalEmit(
    result: nga.AnalysisResult | null | undefined,
    chunkContext: ChunkContext | undefined,
    processed: ProcessedFile | undefined,
  ): void {
    if (!this.incrementalEnabled || !result) {
      return;
    }
    const extraResources = this.processedResourceOwners.resourcesOf(result.filePath);
    this.incremental.recordFile(
      result,
      this.fileCache.get(result.filePath)?.preparedTcbData?.boundTargetMap,
      chunkContext?.remoteScopedClasses,
      extraResources,
      processed,
    );
  }

  private recordProcessedDiagnostics(normPath: string, processed: ProcessedFile): void {
    this.replaceDiagnostics(
      this.processedDiagnosticsBySource,
      normPath,
      (processed.diagnostics ?? []).map((diag) => ({
        target: diag.filePath || normPath,
        diag: withErrorGuide(diag),
      })),
    );
  }

  async emitHmrUpdateModule(filePath: string, className: string): Promise<string | null> {
    if (!this.enableHmr) {
      return null;
    }
    const result = await this.analyzer.getMetadataForFile(filePath);
    if (!result) {
      return null;
    }
    const content = await this.analyzer.getFileContent(result.filePath);
    const processed = await processFile(
      {...this, hmrUpdateTarget: className},
      result.filePath,
      content,
      result,
    );
    return processed.hmrUpdateModule ?? null;
  }

  async getBoundTarget(
    filePath: string,
    classKey: string,
  ): Promise<BoundTarget<TcbDirectiveMetadata> | null> {
    return (await this.ensureBound(filePath)).preparedTcbData?.boundTargetMap.get(classKey) || null;
  }

  async getIndexedComponents(): Promise<IndexedComponent[]> {
    // Drain any remaining items from the analyzer queue first.
    const iterator = this.optimize ? this.analyzer.analyzeOptimized() : this.analyzer.analyze();
    for await (const chunk of iterator) {
      for (const result of chunk.files) {
        await this.ensureBoundWithMetadata(result);
      }
    }

    return getIndexedComponents(this);
  }

  async getTsFileForTemplate(templatePath: nga.ModuleRef): Promise<nga.TemplateUsage | null> {
    const res = await this.analyzer.getTsFileForTemplate(templatePath);
    return res?.[0] ?? null;
  }

  async getFileContent(filePath: string): Promise<string> {
    return this.analyzer.getFileContent(filePath);
  }
}

/** The chunk's files keyed by path, as `ChunkContext.metadataMap`. */
function chunkMetadataMap(chunk: nga.CompilationChunk): Map<string, nga.AnalysisResult> {
  const metadataMap = new Map<string, nga.AnalysisResult>();
  for (const file of chunk.files) {
    metadataMap.set(file.filePath, file);
  }
  return metadataMap;
}

/** Uncached empty analysis for a file the analyzer has no metadata for. */
function unanalyzedFile(filePath: string): FileAnalysis {
  return {filePath, parsedTemplates: new Map(), preparedTcbData: null};
}

function seedStaticChunkGraph(
  chunk: nga.CompilationChunk,
  chunkFileIds: ReadonlySet<number>,
): Map<number, Set<number>> {
  const dynamicGraph = new Map<number, Set<number>>();
  if (!chunk.staticEdges) {
    return dynamicGraph;
  }
  for (const [fromIdStr, targets] of Object.entries(chunk.staticEdges)) {
    const fromId = Number(fromIdStr);
    let edges = dynamicGraph.get(fromId);
    if (!edges) {
      edges = new Set<number>();
      dynamicGraph.set(fromId, edges);
    }
    for (const target of targets) {
      if (chunkFileIds.has(target) && target !== fromId) {
        edges.add(target);
      }
    }
  }
  return dynamicGraph;
}

function getTemplateDirKey(path: string, start: number | undefined) {
  return `${path}#${start}`;
}

/**
 * Collects the eagerly used template dependencies (directives/components first, then pipes)
 * for a component. Deferred dependencies keep their dynamic imports and do not create static cycles.
 */
function collectEagerTemplateDeclarations(
  filePath: string,
  component: nga.ComponentMetadata,
  boundTarget: BoundTarget<TcbDirectiveMetadata>,
): nga.DeclarationMetadata[] {
  const eagerDirs = new Set(
    boundTarget
      .getEagerlyUsedDirectives()
      .filter((d) => d.matchSource === MatchSource.Selector)
      .map((d) => getTemplateDirKey(d.ref.nodeFilePath || filePath, d.ref.nodeNameSpan?.start)),
  );
  const eagerPipes = new Set(boundTarget.getEagerlyUsedPipes());
  const resolvedDecls = component.resolvedDeclarations || [];
  const pipeNameToDecl = new Map<string, nga.DeclarationMetadata>();
  for (const decl of resolvedDecls) {
    if (decl.declarationType === 'pipe' && decl.pipeName) {
      pipeNameToDecl.set(decl.pipeName, decl);
    }
  }
  const eagerDirDecls = resolvedDecls.filter(
    (d) =>
      d.declarationType !== 'pipe' &&
      d.declarationType !== 'ngmodule' &&
      eagerDirs.has(getTemplateDirKey(d.filePath || filePath, d.nameSpan?.start)),
  );
  const eagerPipeDecls = Array.from(pipeNameToDecl.values()).filter(
    (d) => !!d.pipeName && eagerPipes.has(d.pipeName),
  );
  return [...eagerDirDecls, ...eagerPipeDecls];
}

function hasEagerDependencyCycle(
  fileId: number,
  eagerDecls: readonly nga.DeclarationMetadata[],
  chunkFileIds: ReadonlySet<number>,
  dynamicGraph: ReadonlyMap<number, ReadonlySet<number>>,
): boolean {
  for (const decl of eagerDecls) {
    if (decl.ref.localAlias !== undefined) {
      continue;
    }

    if (decl.cycleProne) {
      return true;
    }
  }
  for (const decl of eagerDecls) {
    if (decl.ref.localAlias !== undefined) {
      continue;
    }
    if (
      chunkFileIds.has(decl.fileId) &&
      decl.fileId !== fileId &&
      hasGraphPath(dynamicGraph, decl.fileId, fileId)
    ) {
      return true;
    }
  }
  return false;
}

function buildPartialCycleDiagnostic(
  file: nga.AnalysisResult,
  classMeta: nga.ClassMetadata,
  eagerDecls: readonly nga.DeclarationMetadata[],
  chunkFileIds: ReadonlySet<number>,
  fileIdToPath: ReadonlyMap<number, string>,
  dynamicGraph: ReadonlyMap<number, ReadonlySet<number>>,
): nga.NgDiagnostic | null {
  const relatedInformation: nga.NgRelatedInformation[] = [];
  for (const decl of eagerDecls) {
    if (decl.fileId === file.fileId || decl.ref.localAlias !== undefined) {
      continue;
    }
    let cyclePath: string[] | null = decl.cyclePath ?? null;
    if (cyclePath === null && chunkFileIds.has(decl.fileId)) {
      const idPath = findGraphPath(dynamicGraph, decl.fileId, file.fileId);
      if (idPath !== null) {
        cyclePath = [file.filePath, ...idPath.map((id) => fileIdToPath.get(id) ?? String(id))];
      }
    }
    if (cyclePath !== null) {
      const typeLabel =
        decl.declarationType === 'component'
          ? 'component'
          : decl.declarationType === 'pipe'
            ? 'pipe'
            : 'directive';
      relatedInformation.push({
        filePath: decl.filePath ?? file.filePath,
        span: decl.nameSpan,
        messageText: `The ${typeLabel} '${decl.name}' is used in the template but importing it would create a cycle: ${cyclePath.join(' -> ')}`,
      });
    }
  }

  if (relatedInformation.length === 0) {
    return null;
  }

  return {
    category: 1,
    code: Math.abs(ErrorCode.IMPORT_CYCLE_DETECTED),
    messageText:
      'One or more import cycles would need to be created to compile this component, which is not supported by the current compiler configuration.',
    filePath: file.filePath,
    span: classMeta.nameSpan ?? classMeta.span,
    relatedInformation,
  };
}

function recordSyntheticImportEdges(
  dynamicGraph: Map<number, Set<number>>,
  fromFileId: number,
  eagerDecls: readonly nga.DeclarationMetadata[],
  chunkFileIds: ReadonlySet<number>,
): void {
  let edges = dynamicGraph.get(fromFileId);
  if (!edges) {
    edges = new Set<number>();
    dynamicGraph.set(fromFileId, edges);
  }
  for (const decl of eagerDecls) {
    if (
      decl.ref.localAlias === undefined &&
      chunkFileIds.has(decl.fileId) &&
      decl.fileId !== fromFileId
    ) {
      edges.add(decl.fileId);
    }
  }
}

export function hasGraphPath(
  graph: ReadonlyMap<number, ReadonlySet<number>>,
  start: number,
  target: number,
): boolean {
  return findGraphPath(graph, start, target) !== null;
}

function findGraphPath(
  graph: ReadonlyMap<number, ReadonlySet<number>>,
  start: number,
  target: number,
): number[] | null {
  if (start === target) return [start];
  const visited = new Set<number>([start]);
  const parent = new Map<number, number>();
  const queue: number[] = [start];
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    const neighbors = graph.get(current);
    if (!neighbors) continue;
    for (const neighbor of neighbors) {
      if (neighbor === target) {
        const path = [target];
        let node = current;
        while (node !== start) {
          path.push(node);
          node = parent.get(node)!;
        }
        path.push(start);
        path.reverse();
        return path;
      }
      if (!visited.has(neighbor)) {
        visited.add(neighbor);
        parent.set(neighbor, current);
        queue.push(neighbor);
      }
    }
  }
  return null;
}

export function findCyclicNodes(graph: ReadonlyMap<number, ReadonlySet<number>>): Set<number> {
  const cyclic = new Set<number>();
  const index = new Map<number, number>();
  const lowLink = new Map<number, number>();
  const onStack = new Set<number>();
  const stack: number[] = [];
  let nextIndex = 0;

  for (const root of graph.keys()) {
    if (index.has(root)) {
      continue;
    }

    const frames: {
      node: number;
      edges: Iterator<number>;
    }[] = [];
    const enter = (node: number): void => {
      index.set(node, nextIndex);
      lowLink.set(node, nextIndex);
      nextIndex++;
      stack.push(node);
      onStack.add(node);
      frames.push({node, edges: (graph.get(node) ?? new Set<number>())[Symbol.iterator]()});
    };
    enter(root);

    while (frames.length > 0) {
      const frame = frames[frames.length - 1];
      const step = frame.edges.next();

      if (!step.done) {
        const neighbor = step.value;
        if (neighbor === frame.node) {
          // A one-node cycle, which an SCC of size one cannot express.
          cyclic.add(neighbor);
        } else if (!index.has(neighbor)) {
          enter(neighbor);
        } else if (onStack.has(neighbor)) {
          lowLink.set(frame.node, Math.min(lowLink.get(frame.node)!, index.get(neighbor)!));
        }
        continue;
      }

      frames.pop();
      const caller = frames[frames.length - 1];
      if (caller !== undefined) {
        lowLink.set(caller.node, Math.min(lowLink.get(caller.node)!, lowLink.get(frame.node)!));
      }

      if (lowLink.get(frame.node) !== index.get(frame.node)) {
        continue;
      }

      // The node roots a strongly connected component: itself and everything stacked above it.
      const component: number[] = [];
      for (;;) {
        const member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
        if (member === frame.node) {
          break;
        }
      }
      if (component.length > 1) {
        for (const member of component) {
          cyclic.add(member);
        }
      }
    }
  }

  return cyclic;
}

function formatSerializedDiagnostic(d: nga.NgDiagnostic) {
  return {
    filePath: d.filePath,
    category: d.category === 1 ? 'error' : 'warning',
    code: d.code,
    messageText: flattenNgDiagnosticMessage(d),
    span: d.span,
    ...(d.relatedInformation && d.relatedInformation.length > 0
      ? {relatedInformation: d.relatedInformation}
      : {}),
  };
}

/**
 * What processing the NgModule `ngModule` of `filePath` reads from the chunk: the components of
 * the chunk it declares, whether each is remotely scoped, and the dependencies it would scope
 * them with (`ɵɵsetComponentScope`).
 */
function remoteScopeInputs(
  filePath: string,
  ngModule: nga.ClassMetadata,
  chunkContext: ChunkContext | undefined,
): string[] {
  const inputs: string[] = [];
  for (const [declaringPath, fileMeta] of chunkContext?.metadataMap ?? []) {
    for (const cls of fileMeta.classes) {
      const owner = cls.component?.declaringNgModule;
      if (!cls.className || owner?.filePath !== filePath || owner.symbolId !== ngModule.symbolId) {
        continue;
      }
      const key = `${declaringPath}#${cls.className}`;
      inputs.push(
        `scope:${key}`,
        String(chunkContext!.remoteScopedClasses.has(key)),
        JSON.stringify(chunkContext!.eagerlyUsedDeclarations.get(key) ?? null),
      );
    }
  }
  return inputs;
}

/** Throws unless `fresh`, just produced by processing `filePath`, matches the `reused` output. */
function assertSameProcessedOutput(
  filePath: string,
  reused: ProcessedFile,
  fresh: ProcessedFile,
): void {
  const parts = (processed: ProcessedFile) => ({
    code: processed.magicString.toString(),
    tcb: processed.tcb?.code ?? null,
    diagnostics: JSON.stringify(processed.diagnostics ?? []),
    hmrUpdateModule: processed.hmrUpdateModule ?? null,
  });
  const expected = parts(fresh);
  const actual = parts(reused);
  const stale = (Object.keys(expected) as Array<keyof typeof expected>).filter(
    (part) => expected[part] !== actual[part],
  );
  if (stale.length > 0) {
    throw new Error(
      `The reused processed output of ${filePath} is stale (${stale.join(', ')}): processing ` +
        `read an input its fingerprint does not cover.`,
    );
  }
}
