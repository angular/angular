/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {AbstractBoundTemplate, ParseTemplateOptions} from '@angular/compiler';
import {decode, encode, SourceMapMappings, SourceMapSegment} from '@jridgewell/sourcemap-codec';
import * as fsSync from 'node:fs';
import {createRequire} from 'node:module';
import * as path from 'node:path';
import ts from 'typescript';

import {
  buildTypeCheckingConfig,
  FileUpdateType,
  HybridCompiler,
  IndexerBoundTemplate,
  resolveCompilationMode,
  verifyCompilerOptions,
  WasmAnalyzer,
  type ClassEntity,
  type HostDirEntry,
  type HostFileStat,
  type LoadAnalyzerOptions,
  type NgDiagnostic,
  type NgpCompilerOptions,
  type NgpTypeCheckingConfig,
  type WasmHostFs,
  type WasmInner,
} from '../../../../../compiler/preprocessor/api';
import {exitCodeFromResult} from '../../../perform_compile';
import {CompilerOptions, CustomTransformers, UNKNOWN_ERROR_CODE} from '../../../transformers/api';
import {verifySupportedTypeScriptVersion} from '../../../typescript_support';
import {addDiagnosticDetails, ErrorCode, ngErrorCode} from '../../diagnostics';
import {AbsoluteFsPath, FileSystem} from '../../file_system';
import {ClassDeclaration, DeclarationNode} from '../../reflection';
import {RawSourceMap} from '../../sourcemaps';
import {hasIgnoreForDiagnosticsMarker, readSpanComment} from '../../typecheck/src/comments';
import {
  addExposeSymbolSuggestion,
  appendHintToDiagnosticMessage,
  checkAssertCustomElementDiagnostic,
  formatUnknownElementMessage,
  getRemappedPropertyHint,
  shouldReportDiagnostic,
} from '../../typecheck/src/diagnostics';
import {isInHostBindingTcb} from '../../typecheck/src/tcb_util';
import {getTokenAtPosition} from '../../util/src/typescript';
import {NgtscTestCompilerHost} from './compiler_host';

/**
 * Workspace name under which ngtsc's test `FileNameToModuleNameHost` (`test/ngtsc/env.ts`) names
 * modules when `_useHostForImportGeneration` is set, and the specifier prefix it strips again on
 * resolution.
 */
const ROOT_HOST_WORKSPACE_NAME = 'root';
const ROOT_HOST_PREFIX = `${ROOT_HOST_WORKSPACE_NAME}/`;

let jasmineMacrotaskHookInstalled = false;

/**
 * Jasmine 7 dispatches `suiteStarted` and `specStarted` via `Promise.then(next)` and uses
 * `queueMicrotask` for stack clearing in Node.js, which means synchronous `beforeAll`,
 * `beforeEach`, and `it` callbacks execute inside an active V8 microtask checkpoint
 * (`is_running_microtasks == true`). While V8 is already inside a microtask checkpoint,
 * `process._tickCallback()` is a no-op and cannot synchronously drain `Promise` continuations in
 * `runNgpSync`.
 *
 * Scheduling a `setImmediate` boundary at the start of each spec and `beforeAll` moves test
 * execution onto a libuv macrotask where `process._tickCallback()` can synchronously drain V8
 * microtasks.
 */
function ensureJasmineMacrotaskBoundary(): void {
  if (jasmineMacrotaskHookInstalled) {
    return;
  }
  const g = globalThis as {
    jasmine?: {
      getEnv?: () => {
        beforeEach?: (fn: (...args: any[]) => unknown, timeout?: number) => void;
      };
    };
    beforeEach?: (fn: (...args: any[]) => unknown, timeout?: number) => void;
    beforeAll?: (fn: (...args: any[]) => unknown, timeout?: number) => void;
  };
  const env = g.jasmine?.getEnv?.();
  if (!env?.beforeEach) {
    return;
  }
  jasmineMacrotaskHookInstalled = true;
  env.beforeEach((done: () => void) => {
    setImmediate(done);
  });
  if (typeof g.beforeEach === 'function') {
    const origBeforeEach = g.beforeEach;
    g.beforeEach = (fn: (...args: any[]) => unknown, timeout?: number) => {
      const res = origBeforeEach(fn, timeout);
      if (fn.length > 0 || fn.constructor?.name === 'AsyncFunction') {
        origBeforeEach((done: () => void) => {
          setImmediate(done);
        });
      }
      return res;
    };
  }
  if (typeof g.beforeAll === 'function') {
    const origBeforeAll = g.beforeAll;
    g.beforeAll = (fn: (...args: any[]) => unknown, timeout?: number) => {
      origBeforeAll((done: () => void) => {
        setImmediate(done);
      });
      return origBeforeAll(fn, timeout);
    };
  }
}

/**
 * Returns true if the current test run is configured to use the NGP compiler backend.
 */
export function isNgpTestMode(): boolean {
  const backend = process.env['NG_COMPILER_BACKEND'];
  const useNgp = process.env['USE_NGP'];
  const enabled = backend === 'ngp' || useNgp === '1' || useNgp === 'true';
  if (enabled) {
    ensureJasmineMacrotaskBoundary();
  }
  return enabled;
}

if (isNgpTestMode()) {
  ensureJasmineMacrotaskBoundary();
}

/**
 * Resolves the `ng_analyze_wasm.js` glue script from Bazel runfiles or workspace output.
 */
export function resolveNgpWasmBinding(): string {
  if (process.env['NGP_WASM_BINDING']) {
    return process.env['NGP_WASM_BINDING'];
  }
  const runfilesDir = process.env['JS_BINARY__RUNFILES'] || process.env['RUNFILES_DIR'];
  if (runfilesDir) {
    const candidates = [
      path.join(
        runfilesDir,
        '_main/packages/compiler/preprocessor/ng-analyze/ng_analyze_wasm/ng_analyze_wasm.js',
      ),
      path.join(
        runfilesDir,
        'angular/packages/compiler/preprocessor/ng-analyze/ng_analyze_wasm/ng_analyze_wasm.js',
      ),
      path.join(
        runfilesDir,
        'packages/compiler/preprocessor/ng-analyze/ng_analyze_wasm/ng_analyze_wasm.js',
      ),
    ];
    for (const c of candidates) {
      if (fsSync.existsSync(c)) {
        return c;
      }
    }
  }
  const relativeCandidates = [
    path.resolve(
      process.cwd(),
      '../../packages/compiler/preprocessor/ng-analyze/ng_analyze_wasm/ng_analyze_wasm.js',
    ),
    path.resolve(
      process.cwd(),
      'dist/bin/packages/compiler/preprocessor/ng-analyze/ng_analyze_wasm/ng_analyze_wasm.js',
    ),
  ];
  for (const c of relativeCandidates) {
    if (fsSync.existsSync(c)) {
      return c;
    }
  }
  throw new Error(
    `Could not find ng_analyze_wasm.js in runfiles. Checked runfilesDir=${runfilesDir}, cwd=${process.cwd()}`,
  );
}

const requireFromHere = createRequire(import.meta.url);
type WasmInnerConstructor = new (optionsJson: string, hostFs?: WasmHostFs | null) => WasmInner;

function createTestWasmAnalyzerSync(
  tsconfigPath: string,
  options: LoadAnalyzerOptions & {wasmBinding: string},
): WasmAnalyzer {
  const mod = requireFromHere(options.wasmBinding) as {WasmAnalyzer?: WasmInnerConstructor};
  const Inner = mod?.WasmAnalyzer;
  if (typeof Inner !== 'function') {
    throw new Error(`'${options.wasmBinding}' does not export a 'WasmAnalyzer' constructor`);
  }
  const {backend, nativeBinding, wasmBinding, hostFs, ngAnalyzeDir, useWasm, ...engine} = options;
  const inner = new Inner(
    JSON.stringify({
      ...engine,
      optimize: options.optimize ?? true,
      tsconfigPath,
    }),
    hostFs,
  );
  return new WasmAnalyzer(inner);
}

/**
 * Synchronously drives an NGP promise backed by the single-threaded `WasmAnalyzer` to completion
 * by pumping the WASM event stream and draining V8 microtasks.
 */
export function runNgpSync<T>(promise: Promise<T>, analyzer?: unknown): T {
  let result!: T;
  let error: unknown;
  let hasError = false;
  let done = false;
  promise.then(
    (v) => {
      result = v;
      done = true;
    },
    (e) => {
      error = e;
      hasError = true;
      done = true;
    },
  );
  const tickCallback = (process as unknown as {_tickCallback(): void})._tickCallback;
  const pumpLoop =
    analyzer !== undefined && analyzer !== null
      ? (analyzer as {pumpLoop?: () => void}).pumpLoop
      : undefined;
  let spins = 0;
  try {
    while (!done) {
      pumpLoop?.();
      tickCallback();
      if (++spins > 100_000) {
        throw new Error('Timed out waiting for synchronous NGP promise resolution');
      }
    }
  } finally {
    pumpLoop?.();
  }
  if (hasError) {
    throw error;
  }
  return result;
}

/**
 * Converts a compiler-cli `AbsoluteFsPath` (which may start with `C:/` on `MockFileSystemWindows`)
 * into a POSIX path starting with `/` for the `wasm32-unknown-unknown` analyzer.
 */
export function toPosixPath(fsPath: string): string {
  const forward = fsPath.replace(/\\/g, '/');
  const strippedDrive = forward.replace(/^[a-zA-Z]:/, '');
  return strippedDrive.startsWith('/') ? strippedDrive : '/' + strippedDrive;
}

/**
 * Converts a POSIX path from the WASM analyzer back to an `AbsoluteFsPath` on `fs`.
 */
export function fromPosixPath(fs: FileSystem, posixPath: string): AbsoluteFsPath {
  return fs.resolve(posixPath);
}

/**
 * Bridges a compiler-cli `FileSystem` (`MockFileSystem` or `NodeJSFileSystem`) to NGP's
 * synchronous `WasmHostFs` interface so `WasmAnalyzer` can read files and resolve modules
 * directly from the test's in-memory filesystem.
 */
export function createMockFileSystemHostFs(fs: FileSystem): WasmHostFs {
  const orNull = <T>(op: () => T): T | null => {
    try {
      return op();
    } catch {
      return null;
    }
  };

  const toStat = (stats: {
    isFile(): boolean;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
  }): HostFileStat => ({
    isFile: stats.isFile(),
    isDir: stats.isDirectory(),
    isSymlink: stats.isSymbolicLink(),
  });

  return {
    read(p: string): Uint8Array | null {
      const fsPath = fromPosixPath(fs, p);
      if (p.endsWith('.wasm')) {
        return orNull(() => new Uint8Array(fs.readFileBuffer(fsPath)));
      }
      return orNull(() => new TextEncoder().encode(fs.readFile(fsPath)));
    },
    metadata(p: string): HostFileStat | null {
      const fsPath = fromPosixPath(fs, p);
      const stats = orNull(() => fs.stat(fsPath));
      return stats ? toStat(stats) : null;
    },
    symlinkMetadata(p: string): HostFileStat | null {
      const fsPath = fromPosixPath(fs, p);
      const stats = orNull(() => fs.lstat(fsPath));
      return stats ? toStat(stats) : null;
    },
    readLink(p: string): string | null {
      const fsPath = fromPosixPath(fs, p);
      const real = orNull(() => fs.realpath(fsPath));
      return real ? toPosixPath(real) : null;
    },
    canonicalize(p: string): string | null {
      const fsPath = fromPosixPath(fs, p);
      const real = orNull(() => fs.realpath(fsPath));
      return real ? toPosixPath(real) : null;
    },
    readDir(p: string): HostDirEntry[] | null {
      const fsPath = fromPosixPath(fs, p);
      const entries = orNull(() => fs.readdir(fsPath));
      if (!entries) {
        return null;
      }
      const out: HostDirEntry[] = [];
      for (const name of entries) {
        if (name === '.' || name === '..') {
          continue;
        }
        const entryPath = fs.join(fsPath, name);
        const lstat = orNull(() => fs.lstat(entryPath));
        if (!lstat) {
          continue;
        }
        out.push({
          name,
          isFile: lstat.isFile(),
          isDir: lstat.isDirectory(),
          isSymlink: lstat.isSymbolicLink(),
        });
      }
      return out;
    },
  };
}

export interface NgpCompilationResult {
  exitCode: number;
  diagnostics: ReadonlyArray<ts.Diagnostic>;
  tsProgram: ts.Program;
  compiler: HybridCompiler;
  originalSourceFiles: ReadonlyMap<AbsoluteFsPath, ts.SourceFile>;
  preprocessedTsMap: ReadonlyMap<AbsoluteFsPath, string>;
  emittedFiles: AbsoluteFsPath[];
}

/** The NGP compilation a session carries from one build to the next. */
interface NgpSessionState {
  /** The configuration the compilation was created for; any other configuration starts afresh. */
  readonly key: string;
  readonly analyzer: WasmAnalyzer;
  readonly compiler: HybridCompiler;
  /** The virtual tsconfig the analyzer last saw, if the driver synthesizes one. */
  tsconfigContent: string | undefined;
  oldProgram: ts.Program | undefined;
}

/**
 * Carries an NGP compilation from one build to the next while a test compiles the same program
 * repeatedly (`NgtscTestEnvironment.enableMultipleCompilations`), as ngtsc carries the previous
 * `NgtscProgram`: the analyzer and `HybridCompiler` stay alive and are told which files changed,
 * and the previous `ts.Program` is handed to TypeScript for structure reuse.
 *
 * The session holds no incremental policy. Which files a build re-emits is decided by the
 * compiler (`HybridCompiler.incremental`); the session only relays what the host reports.
 */
export class NgpCompilationSession {
  state: NgpSessionState | null = null;

  /** Paths changed since the previous build, mapped to whether the change created them. */
  private readonly changedFiles = new Map<AbsoluteFsPath, boolean>();
  /**
   * Source files handed to TypeScript, so a file whose text did not change keeps its identity
   * across builds, as it would with a caching compiler host.
   * @internal
   */
  readonly sourceFiles = new Map<AbsoluteFsPath, ts.SourceFile>();

  /**
   * Records that the host changed `path` since the previous build, `created` telling whether it
   * did not exist before. A deleted file is recognized by no longer existing.
   */
  recordChangedFile(path: AbsoluteFsPath, created = false): void {
    this.changedFiles.set(path, (this.changedFiles.get(path) ?? false) || created);
  }

  /** @internal */
  takeChangedFiles(): Map<AbsoluteFsPath, boolean> {
    const changed = new Map(this.changedFiles);
    this.changedFiles.clear();
    return changed;
  }

  /** Releases the analyzer. The next build through this session starts afresh. */
  dispose(): void {
    this.state?.analyzer.close();
    this.state = null;
    this.sourceFiles.clear();
  }
}

/** Tells the compilation a session continues what the host changed since the previous build. */
function relayHostChanges(
  fs: FileSystem,
  state: NgpSessionState,
  changedFiles: ReadonlyMap<AbsoluteFsPath, boolean>,
  posixTsconfigPath: string,
  virtualFiles: Readonly<Record<string, string>>,
): void {
  // A synthesized tsconfig lists the root files, so it changes when files are added. The analyzer
  // holds it as a virtual file, which an invalidation would drop rather than re-read.
  const tsconfigContent = virtualFiles[posixTsconfigPath];
  if (tsconfigContent !== undefined && tsconfigContent !== state.tsconfigContent) {
    runNgpSync(
      state.compiler.updateFileContent([{filePath: posixTsconfigPath, content: tsconfigContent}]),
      state.analyzer,
    );
    state.tsconfigContent = tsconfigContent;
  }
  const invalidations: Array<{filePath: string; updateType: FileUpdateType}> = [];
  for (const [fsPath, created] of changedFiles) {
    const filePath = toPosixPath(fsPath);
    if (tsconfigContent !== undefined && filePath === posixTsconfigPath) {
      continue;
    }
    // Creations and deletions are told apart from changes: they can change what other files'
    // imports resolve to.
    const updateType = !fs.exists(fsPath)
      ? FileUpdateType.Deleted
      : created
        ? FileUpdateType.Created
        : FileUpdateType.Changed;
    invalidations.push({filePath, updateType});
  }
  runNgpSync(state.compiler.invalidateFiles(invalidations), state.analyzer);
}

/**
 * Runs a full synchronous compilation and diagnostic pass using NGP (`HybridCompiler` + WASM
 * `ng-analyze` + TypeScript over `.ng.ts` and `.ngtypecheck.ts`), mapping all diagnostics back
 * to the original `.ts` and `.html` `ts.SourceFile`s.
 */
export function performNgpCompilationSync(params: {
  fs: FileSystem;
  basePath: AbsoluteFsPath;
  tsconfigPath: AbsoluteFsPath;
  rootNames: readonly string[];
  options: CompilerOptions;
  emit: boolean;
  complianceMode?: boolean;
  customTransformers?: CustomTransformers;
  writeFileCallback?: ts.WriteFileCallback;
  closeAnalyzer?: boolean;
  tcbConfigOverride?: Partial<NgpTypeCheckingConfig>;
  templateDiagnosticsOnly?: boolean;
  session?: NgpCompilationSession;
}): NgpCompilationResult {
  const {
    fs,
    basePath,
    tsconfigPath,
    rootNames,
    options,
    emit,
    complianceMode = false,
    customTransformers,
    writeFileCallback,
    closeAnalyzer = true,
    tcbConfigOverride,
    templateDiagnosticsOnly = false,
    session,
  } = params;

  const posixTsconfigPath = toPosixPath(tsconfigPath);
  const posixBasePath = toPosixPath(basePath);
  const hostFs = createMockFileSystemHostFs(fs);
  const wasmBinding = resolveNgpWasmBinding();

  const rawOpts = options as Record<string, unknown>;
  const isCore =
    typeof rawOpts['_isAngularCoreCompilation'] === 'boolean'
      ? rawOpts['_isAngularCoreCompilation']
      : rootNames.some((r) => {
          if (path.posix.basename(toPosixPath(r)) !== 'r3_symbols.ts') {
            return false;
          }
          const abs = fs.resolve(basePath, r);
          return fs.exists(abs) && fs.readFile(abs).includes('ITS_JUST_ANGULAR');
        });
  const emitDeclarationOnly =
    Boolean(options.emitDeclarationOnly) &&
    Boolean(rawOpts['_experimentalAllowEmitDeclarationOnly']);
  const compilationMode = resolveCompilationMode(options as NgpCompilerOptions, {isCore});
  const optimize = compilationMode !== 'local';
  if (!optimize && !emitDeclarationOnly) {
    options.noEmitOnError = false;
  }
  const isClosureCompilerEnabled = Boolean(options.annotateForClosureCompiler);
  const workspaceName = rawOpts['workspaceName'] as string | undefined;
  const rootDirs = options.rootDirs?.map((d: string) => toPosixPath(fs.resolve(basePath, d)));
  const useHostForImportGeneration = Boolean(
    rawOpts['_useHostForImportGeneration'] || rawOpts['_useHostForImportAndAliasGeneration'],
  );
  const emulateRootHost = useHostForImportGeneration && workspaceName === undefined;
  const analyzerWorkspaceName = emulateRootHost ? ROOT_HOST_WORKSPACE_NAME : workspaceName;
  const analyzerRootDirs = emulateRootHost ? [toPosixPath(fs.pwd())] : rootDirs;

  // If tsconfig.json does not exist or does not explicitly specify `files` or `include`,
  // inject `files` from TypeScript's resolved `rootNames` via `virtualFiles` so `WasmAnalyzer`
  // does not walk `/node_modules` over the JS-WASM bridge on every test compilation.
  const virtualFiles: Record<string, string> = {};
  if (fs.exists(tsconfigPath)) {
    try {
      const rawTsconfig = JSON.parse(fs.readFile(tsconfigPath)) as Record<string, unknown>;
      if (rawTsconfig['files'] === undefined && rawTsconfig['include'] === undefined) {
        rawTsconfig['files'] = rootNames.map((r) => toPosixPath(fs.resolve(basePath, r)));
        virtualFiles[posixTsconfigPath] = JSON.stringify(rawTsconfig);
      }
    } catch {
      // Keep original tsconfig on disk if not valid JSON
    }
  } else {
    virtualFiles[posixTsconfigPath] = JSON.stringify({
      compilerOptions: {
        rootDirs,
        preserveSymlinks: Boolean(options.preserveSymlinks),
        allowJs: Boolean(options.allowJs),
        emitDeclarationOnly: Boolean(options.emitDeclarationOnly),
        ...(options.baseUrl !== undefined
          ? {baseUrl: toPosixPath(fs.resolve(basePath, options.baseUrl))}
          : {}),
        ...(options.paths ? {paths: options.paths} : {}),
        ...(options.types !== undefined ? {types: options.types} : {}),
        ...(options.typeRoots !== undefined
          ? {typeRoots: options.typeRoots.map((d: string) => toPosixPath(fs.resolve(basePath, d)))}
          : {}),
      },
      angularCompilerOptions: {
        generateExtraImportsInLocalMode: Boolean(
          rawOpts['generateExtraImportsInLocalMode'] ?? rawOpts['_generateExtraImportsInLocalMode'],
        ),
        _generateExtraImportsInLocalMode: Boolean(rawOpts['_generateExtraImportsInLocalMode']),
        compileNonExportedClasses: rawOpts['compileNonExportedClasses'] !== false,
        workspaceName: analyzerWorkspaceName,
        _useHostForImportGeneration: useHostForImportGeneration,
        _angularCoreVersion: rawOpts['_angularCoreVersion'],
        _experimentalAllowEmitDeclarationOnly: Boolean(
          rawOpts['_experimentalAllowEmitDeclarationOnly'],
        ),
        ...(rawOpts['compilationMode'] !== undefined
          ? {compilationMode: rawOpts['compilationMode']}
          : {}),
        _isAngularCoreCompilation: rawOpts['_isAngularCoreCompilation'],
      },
      files: rootNames.map((r) => toPosixPath(fs.resolve(basePath, r))),
    });
  }

  const tcbConfig: NgpTypeCheckingConfig = {
    ...buildTypeCheckingConfig({
      strictTemplates: options.strictTemplates ?? true,
      ...options,
      strictContextGenerics:
        (rawOpts['strictContextGenerics'] as boolean | undefined) ??
        (rawOpts['useContextGenericType'] as boolean | undefined),
    }),
    ...tcbConfigOverride,
  };

  const optionDiagnostics = verifyCompilerOptions(options as NgpCompilerOptions);
  const sessionKey = JSON.stringify({
    options,
    tcbConfigOverride: tcbConfigOverride ?? null,
    complianceMode,
    templateDiagnosticsOnly,
  });
  const reused = session?.state?.key === sessionKey ? session.state : null;
  if (session !== undefined && reused === null) {
    // A different configuration means a different compilation, so nothing carries over: every
    // file is new to the compilation that starts here.
    session.dispose();
    session.takeChangedFiles();
  }

  let analyzer: WasmAnalyzer;
  let compiler: HybridCompiler | undefined;
  let compilerInitError: Error | undefined;
  if (reused !== null) {
    ({analyzer, compiler} = reused);
    relayHostChanges(fs, reused, session!.takeChangedFiles(), posixTsconfigPath, virtualFiles);
  } else {
    analyzer = createTestWasmAnalyzerSync(posixTsconfigPath, {
      backend: 'wasm',
      wasmBinding,
      hostFs,
      optimize,
      virtualFiles,
      nodeModulesPathOverride: toPosixPath(fs.resolve('/node_modules')),
      workspaceName: analyzerWorkspaceName,
      rootDirs: analyzerRootDirs,
      enableHmr: Boolean(rawOpts['_enableHmr']),
      usePoisonedData: tcbConfig.usePoisonedData,
      useHostForImportGeneration,
      angularCoreCompilation:
        typeof rawOpts['_isAngularCoreCompilation'] === 'boolean'
          ? rawOpts['_isAngularCoreCompilation']
          : undefined,
    });
    try {
      compiler = new HybridCompiler(analyzer, {
        optimize,
        compilationMode,
        tcbConfig,
        optionDiagnostics,
        legacyOptionalChaining: Boolean(rawOpts['legacyOptionalChaining']),
        isClosureCompilerEnabled,
        emitDeclarationOnly,
        onlyExplicitDeferDependencyImports: Boolean(rawOpts['onlyExplicitDeferDependencyImports']),
        enableTemplateSourceLocations: Boolean(rawOpts['enableTemplateSourceLocations']),
        onlyPublishPublicTypingsForNgModules: Boolean(
          rawOpts['onlyPublishPublicTypingsForNgModules'],
        ),
        forbidOrphanComponents: Boolean(rawOpts['forbidOrphanComponents']),
        supportJitMode: rawOpts['supportJitMode'] as boolean | undefined,
        preserveWhitespaces: options.preserveWhitespaces,
        supportTestBed: rawOpts['supportTestBed'] as boolean | undefined,
        enableI18nLegacyMessageIdFormat: options.enableI18nLegacyMessageIdFormat,
        i18nUseExternalIds: options.i18nUseExternalIds,
        i18nNormalizeLineEndingsInICUs: options.i18nNormalizeLineEndingsInICUs,
        i18nPreserveWhitespaceForLegacyExtraction:
          options.i18nPreserveWhitespaceForLegacyExtraction,
        enableHmr: Boolean(rawOpts['_enableHmr']),
        rootDir: options.rootDir
          ? toPosixPath(fs.resolve(basePath, options.rootDir))
          : options.rootDirs
            ? undefined
            : posixBasePath,
        workspaceName,
        rootDirs,
        complianceMode,
      });
    } catch (e) {
      compilerInitError = e as Error;
    }
    if (session !== undefined && compiler !== undefined) {
      session.state = {
        key: sessionKey,
        analyzer,
        compiler,
        tsconfigContent: virtualFiles[posixTsconfigPath],
        oldProgram: undefined,
      };
    }
  }

  // Map of original AbsoluteFsPath -> preprocessed .ng.ts content
  const preprocessedTsMap = new Map<AbsoluteFsPath, string>();
  // Map of original AbsoluteFsPath -> source map from the original `.ts` to the preprocessed
  // `.ng.ts` content. Only populated when source maps are requested, since it's used to compose
  // the TS-emitted map (which targets the preprocessed text) back onto the original source.
  const preprocessedSourceMaps = new Map<AbsoluteFsPath, RawSourceMap>();
  const wantsSourceMaps = Boolean(options.sourceMap || options.inlineSourceMap);
  // Map of virtual .ngtypecheck.ts AbsoluteFsPath -> TCB content
  const tcbFileMap = new Map<AbsoluteFsPath, {code: string; originFsPath: AbsoluteFsPath}>();
  // Map of typeCheckId -> where that component's template diagnostics are reported. Only set for
  // templates whose spans are not offsets into the component file.
  const templateTargetByTypeCheckId = new Map<string, TemplateDiagnosticTarget>();
  const processorThrownErrors: Array<{fsFilePath: AbsoluteFsPath; message: string}> = [];

  if (compiler !== undefined && rootNames.length > 0) {
    const processedFiles = runNgpSync(
      compiler.compile({
        readFile: (posixFilePath: string) => {
          const fsFilePath = fromPosixPath(fs, posixFilePath);
          return fs.exists(fsFilePath) ? fs.readFile(fsFilePath) : undefined;
        },
      }),
      analyzer,
    );
    for (const [posixFilePath, message] of compiler.currentProcessErrors) {
      processorThrownErrors.push({fsFilePath: fromPosixPath(fs, posixFilePath), message});
    }
    for (const [posixFilePath, processed] of processedFiles) {
      const fsFilePath = fromPosixPath(fs, posixFilePath);
      if (!fs.exists(fsFilePath)) {
        continue;
      }

      preprocessedTsMap.set(fsFilePath, processed.magicString.toString());
      if (wantsSourceMaps) {
        preprocessedSourceMaps.set(
          fsFilePath,
          processed.generateSourceMap({
            source: posixFilePath,
            includeContent: false,
          }) as RawSourceMap,
        );
      }

      if (processed.tcb && !options.emitDeclarationOnly) {
        const tcbFsPath = fs.resolve(fsFilePath.replace(/\.ts$/, '.ngtypecheck.ts'));
        tcbFileMap.set(tcbFsPath, {code: processed.tcb.code, originFsPath: fsFilePath});
      }

      const typeCheckIdMap = runNgpSync(compiler.getTypeCheckIdMap(posixFilePath), analyzer);
      const fileResult = runNgpSync(compiler.getCachedMetadata(posixFilePath), analyzer);
      if (typeCheckIdMap && fileResult) {
        for (const cls of fileResult.classes) {
          const component = cls.component;
          if (!component?.className) {
            continue;
          }
          const tcId = typeCheckIdMap.get(`${component.className}@${cls.span.start}`);
          if (!tcId) {
            continue;
          }
          if (component.templateUrl?.resolvedPath) {
            templateTargetByTypeCheckId.set(tcId, {
              fsPath: fromPosixPath(fs, component.templateUrl.resolvedPath),
              className: component.className,
              declarationSpan: component.templateUrlSpan,
            });
          } else if (component.templateContentSpan == null && component.template != null) {
            // An inline template computed by an expression (ngtsc's `indirect` source mapping):
            // its spans are offsets into the resolved template string, which ngtsc reports in a
            // synthetic source file named after the component (see `makeTemplateDiagnostic`).
            templateTargetByTypeCheckId.set(tcId, {
              sourceFile: ts.createSourceFile(
                `${fsFilePath} (${component.className} template)`,
                component.template,
                ts.ScriptTarget.Latest,
                /* setParentNodes */ false,
                ts.ScriptKind.JSX,
              ),
              className: component.className,
              declarationSpan: component.templateSpan,
            });
          }
        }
      }
    }
  }

  // Create a CompilerHost that serves preprocessed .ng.ts content for compilation and
  // .ngtypecheck.ts for TCB checking, while keeping a cache of original ts.SourceFiles so mapped
  // diagnostics carry the original source text.
  const baseHost = new NgtscTestCompilerHost(fs, options);
  const originalSourceFiles = new Map<AbsoluteFsPath, ts.SourceFile>();

  const getOriginalSourceFile = (fsPath: AbsoluteFsPath): ts.SourceFile | undefined => {
    let sf = originalSourceFiles.get(fsPath);
    if (sf) {
      return sf;
    }
    if (!fs.exists(fsPath) || fs.lstat(fsPath).isDirectory()) {
      return undefined;
    }
    const content = fs.readFile(fsPath);
    sf = ts.createSourceFile(
      fsPath,
      content,
      options.target ?? ts.ScriptTarget.Latest,
      /* setParentNodes */ true,
    );
    originalSourceFiles.set(fsPath, sf);
    return sf;
  };

  const overlayHost: ts.CompilerHost = Object.create(baseHost);
  overlayHost.fileExists = (fileName: string): boolean => {
    const absPath = fs.resolve(fileName);
    if (tcbFileMap.has(absPath) || preprocessedTsMap.has(absPath)) {
      return true;
    }
    return baseHost.fileExists(fileName);
  };

  overlayHost.directoryExists = (directoryName: string): boolean => {
    const absPath = fs.resolve(directoryName);
    return fs.exists(absPath) && fs.stat(absPath).isDirectory();
  };

  overlayHost.getDirectories = (directoryName: string): string[] => {
    const absPath = fs.resolve(directoryName);
    if (!fs.exists(absPath) || !fs.stat(absPath).isDirectory()) {
      return [];
    }
    return fs.readdir(absPath).filter((name) => {
      const entryPath = fs.resolve(absPath, name);
      return fs.exists(entryPath) && fs.stat(entryPath).isDirectory();
    });
  };

  overlayHost.readFile = (fileName: string): string | undefined => {
    const absPath = fs.resolve(fileName);
    const tcb = tcbFileMap.get(absPath);
    if (tcb !== undefined) {
      return tcb.code;
    }
    const preprocessed = preprocessedTsMap.get(absPath);
    if (preprocessed !== undefined) {
      return preprocessed;
    }
    return baseHost.readFile(fileName);
  };

  // Within a session, an unchanged file keeps the source file the previous build handed out, as a
  // caching compiler host would. TypeScript's structure reuse relies on that identity (e.g. a
  // redirect target must be the very same object).
  const withStableIdentity = (sf: ts.SourceFile): ts.SourceFile => {
    if (session === undefined) {
      return sf;
    }
    const absPath = fs.resolve(sf.fileName);
    const previous = session.sourceFiles.get(absPath);
    if (previous !== undefined && previous.text === sf.text) {
      return previous;
    }
    session.sourceFiles.set(absPath, sf);
    return sf;
  };
  const createSourceFile = (
    absPath: AbsoluteFsPath,
    text: string,
    languageVersionOrOptions: ts.ScriptTarget | ts.CreateSourceFileOptions,
  ): ts.SourceFile => {
    const previous = session?.sourceFiles.get(absPath);
    if (previous !== undefined && previous.text === text) {
      return previous;
    }
    return withStableIdentity(ts.createSourceFile(absPath, text, languageVersionOrOptions, true));
  };

  overlayHost.getSourceFile = (
    fileName: string,
    languageVersionOrOptions: ts.ScriptTarget | ts.CreateSourceFileOptions,
  ): ts.SourceFile | undefined => {
    const absPath = fs.resolve(fileName);
    const tcb = tcbFileMap.get(absPath);
    if (tcb !== undefined) {
      return createSourceFile(absPath, tcb.code, languageVersionOrOptions);
    }
    const preprocessed = preprocessedTsMap.get(absPath);
    if (preprocessed !== undefined) {
      // Cache original SourceFile before returning preprocessed SourceFile
      getOriginalSourceFile(absPath);
      return createSourceFile(absPath, preprocessed, languageVersionOrOptions);
    }
    const languageVersion =
      typeof languageVersionOrOptions === 'object'
        ? languageVersionOrOptions.languageVersion
        : languageVersionOrOptions;
    const created = baseHost.getSourceFile(fileName, languageVersion);
    const sf = created && withStableIdentity(created);
    if (sf) {
      originalSourceFiles.set(absPath, sf);
    }
    return sf;
  };

  if (writeFileCallback) {
    overlayHost.writeFile = writeFileCallback;
  }

  if (emulateRootHost) {
    overlayHost.resolveModuleNames = (
      moduleNames: string[],
      containingFile: string,
      _reusedNames: string[] | undefined,
      redirectedReference: ts.ResolvedProjectReference | undefined,
      compilerOptions: ts.CompilerOptions,
    ): (ts.ResolvedModule | undefined)[] =>
      moduleNames.map((moduleName) => {
        if (moduleName.startsWith(ROOT_HOST_PREFIX)) {
          moduleName = fs.resolve('/' + moduleName.slice(ROOT_HOST_PREFIX.length));
        }
        return ts.resolveModuleName(
          moduleName,
          containingFile,
          compilerOptions,
          overlayHost,
          /* cache */ undefined,
          redirectedReference,
        ).resolvedModule;
      });
  }

  // Chunks complete in no fixed order, and TypeScript only reuses a program's structure when the
  // root names are the same and in the same order.
  const programRootNames: string[] = [...rootNames, ...Array.from(tcbFileMap.keys()).sort()];

  const tsProgram = ts.createProgram({
    rootNames: programRootNames,
    options,
    host: overlayHost,
    oldProgram: session?.state?.oldProgram,
  });
  if (session?.state) {
    session.state.oldProgram = tsProgram;
  }

  const allDiagnostics: ts.Diagnostic[] = [];
  // `NgtscProgram` verifies the TypeScript version in its constructor and `performCompilation`
  // surfaces the thrown error as an `UNKNOWN_ERROR_CODE` diagnostic. Mirror that here.
  if (!options.disableTypeScriptVersionCheck) {
    try {
      verifySupportedTypeScriptVersion();
    } catch (e) {
      allDiagnostics.push({
        category: ts.DiagnosticCategory.Error,
        messageText: (e as Error).message,
        code: UNKNOWN_ERROR_CODE,
        source: 'angular',
        file: undefined,
        start: undefined,
        length: undefined,
      });
    }
  }
  if (compilerInitError !== undefined) {
    allDiagnostics.push({
      category: ts.DiagnosticCategory.Error,
      messageText: compilerInitError.message,
      code: UNKNOWN_ERROR_CODE,
      source: 'angular',
      file: undefined,
      start: undefined,
      length: undefined,
    });
  }
  for (const thrown of processorThrownErrors) {
    const origSf = getOriginalSourceFile(thrown.fsFilePath);
    allDiagnostics.push({
      file: origSf,
      start: 0,
      length: 0,
      category: ts.DiagnosticCategory.Error,
      code: 0,
      messageText: thrown.message,
    });
  }
  if (compiler) {
    for (const ngDiag of compiler.optionDiagnostics) {
      allDiagnostics.push(convertNgDiagnosticToTs(ngDiag, undefined));
    }
  }
  const hasOptionErrors = compiler?.optionDiagnostics.some((d) => d.category === 1);

  if (!templateDiagnosticsOnly && !hasOptionErrors) {
    allDiagnostics.push(...tsProgram.getOptionsDiagnostics());
    if (optimize || !complianceMode) {
      allDiagnostics.push(...tsProgram.getGlobalDiagnostics());
    }

    // 1. Collect syntactic & semantic TS diagnostics on non-TCB source files
    for (const sf of tsProgram.getSourceFiles()) {
      const absPath = fs.resolve(sf.fileName);
      if (tcbFileMap.has(absPath)) {
        continue;
      }
      const origSf = getOriginalSourceFile(absPath) ?? sf;
      for (const d of tsProgram.getSyntacticDiagnostics(sf)) {
        allDiagnostics.push({...d, file: origSf});
      }
      if (!options.emitDeclarationOnly && (optimize || !complianceMode)) {
        for (const d of tsProgram.getSemanticDiagnostics(sf)) {
          allDiagnostics.push({...d, file: origSf});
        }
      }
    }
  }

  // 2. Collect NGP analyzer & processor diagnostics from compiler.diagnosticsMap. Entries are
  // keyed by the analyzed file, but a diagnostic may point elsewhere (e.g. an NgModule cycle is
  // reported on the imported module's name), so prefer the diagnostic's own path.
  const sortedDiagEntries = compiler
    ? Array.from(compiler.diagnosticsMap.entries()).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    : [];
  for (const [diagPosixPath, ngDiags] of hasOptionErrors ? [] : sortedDiagEntries) {
    for (const ngDiag of ngDiags) {
      const targetPosixPath = ngDiag.filePath || diagPosixPath;
      const origSf = targetPosixPath
        ? getOriginalSourceFile(fromPosixPath(fs, targetPosixPath))
        : undefined;
      const relatedMessageRewriter =
        fromPosixPath(fs, '/a') !== '/a'
          ? (msg: string): string =>
              msg.replace(/(?<=:\s|->\s)(\/[^\s]+)/g, (p) => fromPosixPath(fs, p))
          : undefined;
      allDiagnostics.push(
        convertNgDiagnosticToTs(
          ngDiag,
          origSf,
          (relatedPosixPath) => getOriginalSourceFile(fromPosixPath(fs, relatedPosixPath)),
          relatedMessageRewriter,
        ),
      );
    }
  }

  // 3. Collect and map TCB semantic diagnostics from .ngtypecheck.ts files
  for (const [tcbFsPath, {originFsPath}] of hasOptionErrors ? [] : tcbFileMap.entries()) {
    const tcbSf = tsProgram.getSourceFile(tcbFsPath);
    if (!tcbSf) {
      continue;
    }
    const rawTcbDiags = tsProgram.getSemanticDiagnostics(tcbSf);
    for (const diag of rawTcbDiags) {
      const mapped = translateTcbDiagnostic(
        diag,
        tcbSf,
        originFsPath,
        templateTargetByTypeCheckId,
        getOriginalSourceFile,
        tsProgram,
      );
      if (mapped !== null) {
        allDiagnostics.push(mapped);
      }
    }
  }

  // 4. Emit .js and .d.ts for non-TCB files when requested and no blocking errors exist
  const emittedFiles: AbsoluteFsPath[] = [];
  const hasError = allDiagnostics.some((d) => d.category === ts.DiagnosticCategory.Error);
  if (emit && !(hasError && options.noEmitOnError)) {
    const tsTransformers: ts.CustomTransformers | undefined = customTransformers
      ? {
          before: customTransformers.beforeTs,
          after: customTransformers.afterTs,
        }
      : undefined;
    const baseWriteFile = writeFileCallback ?? overlayHost.writeFile.bind(overlayHost);
    // TypeScript emits `.js` content for the *preprocessed* source text, but under the original
    // file name. TS writes the `.js.map` *before* the `.js`, so buffer the map until the JS content
    // is available and then compose TS's map (preprocessed -> JS) with the MagicString map
    // (original -> preprocessed) before writing it out.
    const pendingSourceMaps = new Map<AbsoluteFsPath, Parameters<ts.WriteFileCallback>>();
    const trackingWriteFile: ts.WriteFileCallback = (
      fileName,
      data,
      writeByteOrderMark,
      onError,
      sourceFiles,
      writeFileData,
    ) => {
      const absFileName = fs.resolve(basePath, fileName);
      emittedFiles.push(absFileName);
      if (preprocessedSourceMaps.size > 0) {
        if (absFileName.endsWith('.js.map')) {
          const jsPath = fs.resolve(absFileName.slice(0, -'.map'.length));
          pendingSourceMaps.set(jsPath, [
            fileName,
            data,
            writeByteOrderMark,
            onError,
            sourceFiles,
            writeFileData,
          ]);
          return;
        }
        if (absFileName.endsWith('.js')) {
          baseWriteFile(fileName, data, writeByteOrderMark, onError, sourceFiles, writeFileData);
          const pendingMap = pendingSourceMaps.get(absFileName);
          if (pendingMap !== undefined) {
            pendingSourceMaps.delete(absFileName);
            pendingMap[1] = composeEmittedSourceMap(
              fs,
              fs.resolve(basePath, pendingMap[0]),
              pendingMap[1],
              preprocessedTsMap,
              preprocessedSourceMaps,
              Boolean(options.inlineSources),
            );
            baseWriteFile(...pendingMap);
          }
          return;
        }
      }
      baseWriteFile(fileName, data, writeByteOrderMark, onError, sourceFiles, writeFileData);
    };
    // Which files to re-emit is the compiler's decision (everything, before its first emit).
    const shouldEmit = compiler?.createEmitFilter() ?? (() => true);
    const emittedSources: string[] = [];
    for (const sf of tsProgram.getSourceFiles()) {
      const absPath = fs.resolve(sf.fileName);
      const posixPath = toPosixPath(absPath);
      if (tcbFileMap.has(absPath) || sf.isDeclarationFile || !shouldEmit(posixPath)) {
        continue;
      }
      const emitResult = tsProgram.emit(
        sf,
        trackingWriteFile,
        /* cancellationToken */ undefined,
        /* emitOnlyDtsFiles */ Boolean(options.emitDeclarationOnly),
        tsTransformers,
      );
      for (const d of emitResult.diagnostics) {
        allDiagnostics.push(d);
      }
      emittedSources.push(posixPath);
    }
    // Safety net: write out any buffered maps whose `.js` was never emitted.
    for (const pendingMap of pendingSourceMaps.values()) {
      baseWriteFile(...pendingMap);
    }
    pendingSourceMaps.clear();
    compiler?.recordSuccessfulEmit(emittedSources);
  }

  if (closeAnalyzer && session?.state?.analyzer !== analyzer) {
    analyzer.close();
  }

  return {
    exitCode: exitCodeFromResult(allDiagnostics),
    diagnostics: allDiagnostics,
    tsProgram,
    compiler: compiler!,
    originalSourceFiles,
    preprocessedTsMap,
    emittedFiles,
  };
}

/**
 * Rewrites a TS-emitted `.js.map` so that its mappings point into the original `.ts` sources
 * rather than the preprocessed `.ng.ts` text that TypeScript actually compiled.
 *
 * Each TS mapping (JS -> preprocessed) is resolved through the preprocessor's map (preprocessed
 * -> original) by taking the preprocessor mapping at or before the position. Every character of
 * the carried-over original text has its own preprocessor mapping, so those resolve exactly;
 * positions inside spliced-in compiled text resolve to the enclosing compiled node's mapping.
 *
 * TypeScript re-parses the compiled text and so emits a mapping for every token in it, which in
 * ngtsc has no counterpart: ngtsc's synthesized nodes only produce a mapping where a node with a
 * source-map range starts or ends. To match that, consecutive non-exact TS mappings that resolve
 * to the same original location collapse into one segment.
 *
 * TODO(ngp): this composition only exists in the test driver. A build that compiles the `.ng.ts`
 * output with TypeScript (e.g. the CLI's NGP integration) has to chain the emitted `.js.map`
 * through `ProcessedFile.generateSourceMap()` itself; generic remapping tools will do that, but
 * keep every TS token mapping inside the compiled text, which is noisier than ngtsc's output.
 * Move this into the preprocessor package once there is a production consumer for it.
 */
function composeEmittedSourceMap(
  fs: FileSystem,
  mapPath: AbsoluteFsPath,
  rawMapJson: string,
  preprocessedTsMap: ReadonlyMap<AbsoluteFsPath, string>,
  preprocessedSourceMaps: ReadonlyMap<AbsoluteFsPath, RawSourceMap>,
  includeSourcesContent: boolean,
): string {
  let tsMap: RawSourceMap;
  try {
    tsMap = JSON.parse(rawMapJson) as RawSourceMap;
  } catch {
    return rawMapJson;
  }

  const mapDir = fs.dirname(mapPath);
  const sourceRoot = fs.resolve(mapDir, tsMap.sourceRoot ?? '');
  const lookups = tsMap.sources.map((source) => {
    const sourcePath = fs.resolve(sourceRoot, source);
    const content = preprocessedTsMap.get(sourcePath);
    const map = preprocessedSourceMaps.get(sourcePath);
    return content !== undefined && map !== undefined
      ? createPreprocessedLookup(fs, sourcePath, content, map)
      : null;
  });
  if (lookups.every((lookup) => lookup === null)) {
    return rawMapJson;
  }

  const outSources: AbsoluteFsPath[] = [];
  const outSourceIndex = (sourcePath: AbsoluteFsPath): number => {
    let index = outSources.indexOf(sourcePath);
    if (index === -1) {
      index = outSources.push(sourcePath) - 1;
    }
    return index;
  };

  const outMappings: SourceMapMappings = [];
  let previous: ResolvedLocation | null = null;
  for (const line of decode(tsMap.mappings)) {
    const outLine: SourceMapSegment[] = [];
    for (const segment of line) {
      if (segment.length === 1) {
        continue;
      }
      const generatedColumn = segment[0];
      const sourceIndex = segment[1];
      const sourceLine = segment[2];
      const sourceColumn = segment[3];
      const lookup = lookups[sourceIndex];
      let resolved: ResolvedLocation;
      if (lookup === null) {
        resolved = {
          sourcePath: fs.resolve(sourceRoot, tsMap.sources[sourceIndex]),
          line: sourceLine,
          column: sourceColumn,
          via: null,
        };
      } else {
        const lookedUp = lookup(sourceLine, sourceColumn);
        if (lookedUp === null) {
          continue;
        }
        if (
          previous?.via != null &&
          !lookedUp.exact &&
          lookedUp.sourcePath === previous.sourcePath &&
          lookedUp.line === previous.line &&
          lookedUp.column === previous.column
        ) {
          // Another token inside the same compiled node; ngtsc has no mapping here.
          continue;
        }
        resolved = lookedUp;
      }
      const out: SourceMapSegment = [
        generatedColumn,
        outSourceIndex(resolved.sourcePath),
        resolved.line,
        resolved.column,
      ];
      const last = outLine[outLine.length - 1];
      if (last !== undefined && last[0] === generatedColumn) {
        outLine[outLine.length - 1] = out;
      } else {
        outLine.push(out);
      }
      previous = resolved;
    }
    outMappings.push(outLine);
  }

  const composed: RawSourceMap = {
    version: 3,
    file: tsMap.file,
    sourceRoot: '',
    sources: outSources.map((sourcePath) => fs.relative(mapDir, sourcePath)),
    names: [],
    mappings: encode(outMappings),
  };
  if (includeSourcesContent) {
    composed.sourcesContent = outSources.map((sourcePath) =>
      fs.exists(sourcePath) ? fs.readFile(sourcePath) : null,
    );
  }
  return JSON.stringify(composed);
}

interface ResolvedLocation {
  sourcePath: AbsoluteFsPath;
  line: number;
  column: number;
  /** The preprocessor mapping this was resolved through, used to collapse runs of tokens. */
  via: object | null;
  /** Whether the position sat exactly on `via` rather than somewhere after it. */
  exact?: boolean;
}

/**
 * Builds a function resolving a line/column in the preprocessed text of `sourcePath` to the
 * original location that the preprocessor's `map` records at or before it.
 */
function createPreprocessedLookup(
  fs: FileSystem,
  sourcePath: AbsoluteFsPath,
  content: string,
  map: RawSourceMap,
): (line: number, column: number) => ResolvedLocation | null {
  const lineStarts = [0];
  for (let i = 0; i < content.length; i++) {
    if (content.charCodeAt(i) === 10 /* \n */) {
      lineStarts.push(i + 1);
    }
  }
  const sourcePaths = map.sources.map((source) => fromPosixPath(fs, source));
  const entries: Array<{offset: number; sourcePath: AbsoluteFsPath; line: number; column: number}> =
    [];
  decode(map.mappings).forEach((segments, line) => {
    for (const segment of segments) {
      if (segment.length !== 1 && line < lineStarts.length) {
        entries.push({
          offset: lineStarts[line] + segment[0],
          sourcePath: sourcePaths[segment[1]],
          line: segment[2],
          column: segment[3],
        });
      }
    }
  });
  entries.sort((a, b) => a.offset - b.offset);

  return (line, column) => {
    if (line >= lineStarts.length) {
      return null;
    }
    const offset = lineStarts[line] + column;
    let low = 0;
    let high = entries.length - 1;
    let found = -1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (entries[mid].offset <= offset) {
        found = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    if (found === -1) {
      return null;
    }
    const entry = entries[found];
    return {
      sourcePath: entry.sourcePath,
      line: entry.line,
      column: entry.column,
      via: entry,
      exact: entry.offset === offset,
    };
  };
}

export function convertNgDiagnosticToTs(
  ngDiag: NgDiagnostic,
  sourceFile: ts.SourceFile | undefined,
  getRelatedSourceFile?: (filePath: string) => ts.SourceFile | undefined,
  rewriteRelatedMessage?: (message: string) => string,
): ts.Diagnostic {
  let category = ts.DiagnosticCategory.Error;
  if (ngDiag.category === 0) {
    category = ts.DiagnosticCategory.Warning;
  } else if (ngDiag.category === 2) {
    category = ts.DiagnosticCategory.Suggestion;
  } else if (ngDiag.category === 3) {
    category = ts.DiagnosticCategory.Message;
  }

  const rawCode = ngDiag.code ?? ErrorCode.VALUE_HAS_WRONG_TYPE;
  // Convert positive Angular error codes (e.g. 8001, 1010) to negative -99xxxx codes via ngErrorCode
  const code =
    rawCode > 0 && rawCode < 90000 ? ngErrorCode(rawCode as unknown as ErrorCode) : rawCode;
  const start = ngDiag.span?.start;
  const length = ngDiag.span ? Math.max(0, ngDiag.span.end - ngDiag.span.start) : undefined;
  const next = ngDiag.next ?? [];
  const messageText: string | ts.DiagnosticMessageChain =
    next.length === 0
      ? ngDiag.messageText
      : {
          messageText: ngDiag.messageText,
          category,
          code: 0,
          next: next.map((messageText) => ({
            messageText,
            category: ts.DiagnosticCategory.Message,
            code: 0,
          })),
        };
  const diagnostic: ts.Diagnostic = {
    file: sourceFile,
    start,
    length,
    messageText,
    category,
    code,
    source: 'ngtsc',
  };
  if (ngDiag.relatedInformation !== undefined && ngDiag.relatedInformation.length > 0) {
    diagnostic.relatedInformation = ngDiag.relatedInformation.map((related) => ({
      file: related.filePath
        ? (getRelatedSourceFile?.(related.filePath) ?? sourceFile)
        : sourceFile,
      start: related.span.start,
      length: Math.max(0, related.span.end - related.span.start),
      messageText: rewriteRelatedMessage
        ? rewriteRelatedMessage(related.messageText)
        : related.messageText,
      category: ts.DiagnosticCategory.Message,
      code: 0,
    }));
  }
  return diagnostic;
}

function findClosestPrecedingNode(
  node: ts.Node,
  position: number,
  sourceFile: ts.SourceFile,
): ts.Node | undefined {
  let bestNode: ts.Node | undefined;
  function visit(n: ts.Node): void {
    if (n.getEnd() <= position) {
      if (!bestNode || n.getEnd() > bestNode.getEnd()) {
        bestNode = n;
      }
    }
    if (n.getStart(sourceFile) <= position) {
      n.getChildren(sourceFile).forEach(visit);
    }
  }
  visit(node);
  return bestNode;
}

/**
 * Where diagnostics for a component's template are reported when its spans aren't offsets into
 * the component file: an external template file, or a synthetic source file holding the text of
 * an indirect inline template.
 */
type TemplateDiagnosticTarget = ({fsPath: AbsoluteFsPath} | {sourceFile: ts.SourceFile}) & {
  className?: string;
  declarationSpan?: {start: number; end: number};
};

function translateTcbDiagnostic(
  diag: ts.Diagnostic,
  tcbSf: ts.SourceFile,
  originFsPath: AbsoluteFsPath,
  templateTargetByTypeCheckId: ReadonlyMap<string, TemplateDiagnosticTarget>,
  getOriginalSourceFile: (fsPath: AbsoluteFsPath) => ts.SourceFile | undefined,
  tsProgram: ts.Program,
): ts.Diagnostic | null {
  if (!shouldReportDiagnostic(diag) || diag.start === undefined) {
    return null;
  }

  const node = getTokenAtPosition(tcbSf, diag.start);
  const precedingNode = findClosestPrecedingNode(tcbSf, diag.start, tcbSf);
  if (precedingNode && hasIgnoreForDiagnosticsMarker(precedingNode, tcbSf)) {
    return null;
  }

  let currentNode: ts.Node | undefined = node;
  let typeCheckId: string | undefined;
  let span: {start: number; end: number} | null = null;
  while (currentNode !== undefined) {
    if (hasIgnoreForDiagnosticsMarker(currentNode, tcbSf)) {
      return null;
    }
    if (span === null) {
      span = readSpanComment(currentNode, tcbSf);
    }
    if (
      ts.isFunctionDeclaration(currentNode) &&
      currentNode.name &&
      currentNode.name.text.startsWith('_tcb')
    ) {
      typeCheckId = currentNode.name.text.substring(1);
      break;
    }
    currentNode = currentNode.parent;
  }

  if (typeCheckId === undefined || !span) {
    // Diagnostic is outside a _tcb function (e.g., in an inline TCB's copied class body) or on
    // synthetic TCB prelude code with no source span comment (matching ngtsc's `findSourceLocation`).
    return null;
  }

  // Host binding spans always index into the component file, even when the template's spans
  // index into a template file or string (as in ngtsc's `getSourceMapping`).
  const target = isInHostBindingTcb(node)
    ? undefined
    : templateTargetByTypeCheckId.get(typeCheckId);
  const targetSf =
    target !== undefined && 'sourceFile' in target
      ? target.sourceFile
      : getOriginalSourceFile(target?.fsPath ?? originFsPath);
  if (!targetSf) {
    return null;
  }

  let relatedInformation = diag.relatedInformation;
  if (target?.className && target?.declarationSpan) {
    const componentSf = getOriginalSourceFile(originFsPath);
    if (componentSf) {
      let typeForMessage: string;
      if (diag.category === ts.DiagnosticCategory.Warning) {
        typeForMessage = 'Warning';
      } else if (diag.category === ts.DiagnosticCategory.Suggestion) {
        typeForMessage = 'Suggestion';
      } else if (diag.category === ts.DiagnosticCategory.Message) {
        typeForMessage = 'Message';
      } else {
        typeForMessage = 'Error';
      }
      relatedInformation = [
        ...(relatedInformation ?? []),
        {
          category: ts.DiagnosticCategory.Message,
          code: 0,
          file: componentSf,
          start: target.declarationSpan.start,
          length: Math.max(0, target.declarationSpan.end - target.declarationSpan.start),
          messageText: `${typeForMessage} occurs in the template of component ${target.className}.`,
        },
      ];
    }
  }

  const customElementInfo = checkAssertCustomElementDiagnostic(diag);
  let code = diag.code;
  let messageText = diag.messageText;
  let category = diag.category;
  if (customElementInfo !== null) {
    const errorMsg = formatUnknownElementMessage(
      customElementInfo.tagName,
      customElementInfo.isStandalone,
    );
    code = ngErrorCode(ErrorCode.SCHEMA_INVALID_ELEMENT);
    messageText = addDiagnosticDetails(ErrorCode.SCHEMA_INVALID_ELEMENT, errorMsg);
    category = ts.DiagnosticCategory.Error;
  } else {
    const remapHint = getRemappedPropertyHint(diag);
    if (remapHint !== null) {
      messageText = appendHintToDiagnosticMessage(messageText, remapHint);
    }
  }

  const mapped: ts.Diagnostic = {
    ...diag,
    file: targetSf,
    start: span.start,
    length: Math.max(0, span.end - span.start),
    code,
    category,
    messageText,
    relatedInformation,
  };

  // Mirror ngtsc's suggestion for missing properties that exist in the component's file or as
  // globals (see `convertDiagnostic` in `typecheck/src/checker.ts`). Prefer the program's version of
  // the component file, so that its nodes belong to the program of the type checker.
  const componentSf = tsProgram.getSourceFile(originFsPath) ?? getOriginalSourceFile(originFsPath);
  if (componentSf === undefined) {
    return mapped;
  }
  return addExposeSymbolSuggestion(mapped, diag, componentSf, tsProgram.getTypeChecker());
}

/**
 * Binds a template using NGP's `HybridCompiler` and `IndexerBoundTemplate` for template indexer
 * tests.
 */
export function createNgpBoundTemplate(
  fs: FileSystem,
  template: string,
  options: ParseTemplateOptions = {},
  components: Array<{
    selector: string | null;
    declaration: ClassDeclaration;
    inputs?: Record<string, string>;
    outputs?: Record<string, string>;
  }> = [],
  pipes: Array<{
    name: string;
    declaration: ClassDeclaration;
  }> = [],
): AbstractBoundTemplate<DeclarationNode> {
  const coreDtsPath = fs.resolve('/node_modules/@angular/core/index.d.ts');
  if (!fs.exists(coreDtsPath)) {
    fs.ensureDir(fs.resolve('/node_modules/@angular/core'));
    fs.writeFile(
      coreDtsPath,
      'export declare const Component: any;\n' +
        'export declare const Directive: any;\n' +
        'export declare const Pipe: any;\n' +
        'export declare const Input: any;\n' +
        'export declare const Output: any;\n',
    );
  }

  const declarationsByName = new Map<string, DeclarationNode>();
  const classDecls: string[] = [];
  const importNames: string[] = [];

  for (const {selector, declaration, inputs = {}, outputs = {}} of components) {
    const className = declaration.name.getText();
    declarationsByName.set(className, declaration);
    importNames.push(className);
    const inputMembers = Object.entries(inputs)
      .map(([prop, binding]) => `  @Input(${JSON.stringify(binding)}) ${prop}!: any;`)
      .join('\n');
    const outputMembers = Object.entries(outputs)
      .map(([prop, binding]) => `  @Output(${JSON.stringify(binding)}) ${prop}!: any;`)
      .join('\n');
    const decorator =
      selector !== null
        ? `@Component({\n  selector: ${JSON.stringify(selector)},\n  template: '',\n  standalone: true,\n})`
        : `@Directive({\n  standalone: true,\n})`;
    classDecls.push(
      `${decorator}\nexport class ${className} {\n${inputMembers}\n${outputMembers}\n}`,
    );
  }

  for (const {name: pipeName, declaration} of pipes) {
    const className = declaration.name.getText();
    declarationsByName.set(className, declaration);
    importNames.push(className);
    classDecls.push(
      `@Pipe({\n  name: ${JSON.stringify(pipeName)},\n  standalone: true,\n})\n` +
        `export class ${className} {\n  transform(v: any): any { return v; }\n}`,
    );
  }

  const hostClassName = 'NgpIndexerHostCmp';
  const templateFsPath = fs.resolve('/ngp_indexer_template.html');
  const testFsPath = fs.resolve('/ngp_indexer_test.ts');
  const tsconfigFsPath = fs.resolve('/ngp_indexer_tsconfig.json');

  fs.writeFile(templateFsPath, template);
  fs.writeFile(
    testFsPath,
    `import {Component, Directive, Input, Output, Pipe} from '@angular/core';\n\n` +
      `${classDecls.join('\n\n')}\n\n` +
      `@Component({\n` +
      `  selector: 'ngp-indexer-host-cmp',\n` +
      `  templateUrl: './ngp_indexer_template.html',\n` +
      `  standalone: true,\n` +
      `  imports: [${importNames.join(', ')}],\n` +
      `})\n` +
      `export class ${hostClassName} {}\n`,
  );

  const posixTestPath = toPosixPath(testFsPath);
  const posixTsconfigPath = toPosixPath(tsconfigFsPath);
  const virtualFiles: Record<string, string> = {
    [posixTsconfigPath]: JSON.stringify({
      compilerOptions: {},
      angularCompilerOptions: {},
      files: [posixTestPath],
    }),
  };

  const hostFs = createMockFileSystemHostFs(fs);
  const wasmBinding = resolveNgpWasmBinding();
  const analyzer = createTestWasmAnalyzerSync(posixTsconfigPath, {
    backend: 'wasm',
    wasmBinding,
    hostFs,
    optimize: true,
    virtualFiles,
    nodeModulesPathOverride: toPosixPath(fs.resolve('/node_modules')),
  });

  let ngpBound: IndexerBoundTemplate;
  try {
    const compiler = new HybridCompiler(analyzer, {
      optimize: true,
      templateParseOptions: options,
    });
    runNgpSync(
      (async () => {
        for await (const chunk of compiler.analyzeOptimized()) {
          for (const result of chunk.files) {
            await compiler.ensureBoundWithMetadata(result);
          }
        }
      })(),
      analyzer,
    );
    const fileAnalysis = compiler.fileCache.get(posixTestPath);
    const result = runNgpSync(analyzer.getMetadataForFile(posixTestPath), analyzer);
    const hostCls = result?.classes.find((c) => c.className === hostClassName);
    const classKey = hostCls ? `${hostCls.className}@${hostCls.span.start}` : '';
    const boundTarget = fileAnalysis?.preparedTcbData?.boundTargetMap.get(classKey);
    const target = fileAnalysis?.preparedTcbData?.targets.find(
      (t) => t.comp.className === hostClassName,
    );
    const pipeMap = new Map<string, ClassEntity>();
    if (target?.comp.pipeRegistry) {
      for (const [name, pipeMeta] of target.comp.pipeRegistry.entries()) {
        pipeMap.set(name, {
          name: pipeMeta.className,
          filePath: pipeMeta.filePath || '',
        });
      }
    }
    ngpBound = new IndexerBoundTemplate(boundTarget, pipeMap);
  } finally {
    analyzer.close();
  }

  const mapDirectiveRef = (dir: {ref: {node: ClassEntity}; selector: string | null}) => ({
    ref: {node: declarationsByName.get(dir.ref.node.name)!},
    selector: dir.selector,
  });

  return {
    getDirectivesOfNode(node) {
      const dirs = ngpBound.getDirectivesOfNode(node);
      if (!dirs) {
        return null;
      }
      return dirs.filter((d) => declarationsByName.has(d.ref.node.name)).map(mapDirectiveRef);
    },
    getReferenceTarget(node) {
      const target = ngpBound.getReferenceTarget(node);
      if (!target) {
        return null;
      }
      if ('directive' in target) {
        return {
          node: target.node,
          directive: mapDirectiveRef(target.directive),
        };
      }
      return target;
    },
    getConsumerOfBinding(binding) {
      const consumer = ngpBound.getConsumerOfBinding(binding);
      if (consumer && 'ref' in consumer && consumer.ref) {
        const decl = declarationsByName.get(consumer.ref.node.name);
        return decl ? {ref: {node: decl}} : null;
      }
      return null;
    },
    getExpressionTarget(ast) {
      return ngpBound.getExpressionTarget(ast);
    },
    getUsedDirectives() {
      return ngpBound
        .getUsedDirectives()
        .filter((d) => declarationsByName.has(d.ref.node.name))
        .map((dir) => ({
          ref: {node: declarationsByName.get(dir.ref.node.name)!},
          isComponent: dir.isComponent,
        }));
    },
    getTemplateAst() {
      return ngpBound.getTemplateAst();
    },
    getPipe(name) {
      const pipe = ngpBound.getPipe(name);
      if (!pipe) {
        return null;
      }
      const decl = declarationsByName.get(pipe.ref.node.name);
      return decl ? {ref: {node: decl}} : null;
    },
  };
}

export interface NgpTestCompiler {
  getOptionDiagnostics(): ts.Diagnostic[];
  getDiagnosticsForFile(file: ts.SourceFile): ts.Diagnostic[];
  getComponentsWithTemplateFile(templateFilePath: string): ReadonlySet<DeclarationNode>;
  getComponentsWithStyleFile(styleFilePath: string): ReadonlySet<DeclarationNode>;
  getDirectiveResources(decl: DeclarationNode): {
    template: {path: AbsoluteFsPath; expression: ts.Expression} | null;
    styles: Set<{path: AbsoluteFsPath; expression: ts.Expression}>;
    hostBindings: Set<unknown>;
  } | null;
  getResourceDependencies(file: ts.SourceFile): string[];
  applyResourceChange(): any;
}

/**
 * Creates an NGP-backed compiler instance for `NgCompiler` core unit tests (`compiler_spec.ts`).
 */
export function createNgpTestCompiler(
  fs: FileSystem,
  inputFiles: readonly string[],
  options: CompilerOptions,
  program: ts.Program,
): NgpTestCompiler {
  let currentResult!: NgpCompilationResult;
  const metadataByFile = new Map<
    AbsoluteFsPath,
    NonNullable<Awaited<ReturnType<HybridCompiler['analyzer']['getMetadataForFile']>>>
  >();

  const runCompile = () => {
    metadataByFile.clear();
    const res = performNgpCompilationSync({
      fs,
      basePath: fs.resolve('/'),
      tsconfigPath: fs.resolve('/tsconfig.json'),
      rootNames: inputFiles,
      options,
      emit: false,
      closeAnalyzer: false,
      templateDiagnosticsOnly: true,
    });
    try {
      for (const rootName of inputFiles) {
        const fsPath = fs.resolve(rootName);
        const meta = runNgpSync(
          res.compiler.analyzer.getMetadataForFile(toPosixPath(fsPath)),
          res.compiler.analyzer,
        );
        if (meta) {
          metadataByFile.set(fsPath, meta);
        }
      }
    } finally {
      res.compiler.analyzer.close();
    }
    currentResult = res;
  };

  runCompile();

  const findClassInSourceFile = (sf: ts.SourceFile, name: string): DeclarationNode | null => {
    for (const stmt of sf.statements) {
      if (ts.isClassDeclaration(stmt) && stmt.name?.text === name) {
        return stmt as DeclarationNode;
      }
    }
    return null;
  };

  const compilerInstance = {
    getOptionDiagnostics(): ts.Diagnostic[] {
      return currentResult.compiler.optionDiagnostics.map((d) =>
        convertNgDiagnosticToTs(d, undefined),
      );
    },
    getDiagnosticsForFile(file: ts.SourceFile): ts.Diagnostic[] {
      const targetFsPath = fs.resolve(file.fileName);
      const relatedPaths = new Set<AbsoluteFsPath>([targetFsPath]);
      const meta = metadataByFile.get(targetFsPath);
      if (meta) {
        for (const cls of meta.classes) {
          if (cls.component?.templateUrl?.resolvedPath) {
            relatedPaths.add(fromPosixPath(fs, cls.component.templateUrl.resolvedPath));
          }
        }
      }
      return currentResult.diagnostics.filter(
        (d) => d.file !== undefined && relatedPaths.has(fs.resolve(d.file.fileName)),
      );
    },
    getComponentsWithTemplateFile(templateFilePath: string): ReadonlySet<DeclarationNode> {
      const targetTemplatePath = fs.resolve(templateFilePath);
      const matches = new Set<DeclarationNode>();
      for (const [fileFsPath, meta] of metadataByFile.entries()) {
        for (const cls of meta.classes) {
          if (
            cls.className &&
            cls.component?.templateUrl?.resolvedPath &&
            fromPosixPath(fs, cls.component.templateUrl.resolvedPath) === targetTemplatePath
          ) {
            const sf = program.getSourceFile(fileFsPath);
            const decl = sf ? findClassInSourceFile(sf, cls.className) : null;
            if (decl) {
              matches.add(decl);
            }
          }
        }
      }
      return matches;
    },
    getComponentsWithStyleFile(styleFilePath: string): ReadonlySet<DeclarationNode> {
      const targetStylePath = fs.resolve(styleFilePath);
      const matches = new Set<DeclarationNode>();
      for (const [fileFsPath, meta] of metadataByFile.entries()) {
        for (const cls of meta.classes) {
          if (
            cls.className &&
            cls.component?.styleUrls?.some(
              (s) => fromPosixPath(fs, s.resolvedPath) === targetStylePath,
            )
          ) {
            const sf = program.getSourceFile(fileFsPath);
            const decl = sf ? findClassInSourceFile(sf, cls.className) : null;
            if (decl) {
              matches.add(decl);
            }
          }
        }
      }
      return matches;
    },
    getDirectiveResources(decl: DeclarationNode) {
      const sf = decl.getSourceFile();
      const meta = metadataByFile.get(fs.resolve(sf.fileName));
      const className = ts.isClassDeclaration(decl) && decl.name ? decl.name.text : '';
      const cls = meta?.classes.find((c) => c.className === className);
      if (!cls?.component) {
        return null;
      }
      const template = cls.component.templateUrl?.resolvedPath
        ? {
            path: fromPosixPath(fs, cls.component.templateUrl.resolvedPath),
            expression: decl as unknown as ts.Expression,
          }
        : null;
      const styles = new Set<{path: AbsoluteFsPath; expression: ts.Expression}>();
      for (const s of cls.component.styleUrls ?? []) {
        if (
          s.stringLiteralSpan &&
          s.stringLiteralSpan.start >= cls.decoratedSpan.start &&
          s.stringLiteralSpan.end <= cls.decoratedSpan.end
        ) {
          styles.add({
            path: fromPosixPath(fs, s.resolvedPath),
            expression: decl as unknown as ts.Expression,
          });
        }
      }
      return {template, styles, hostBindings: new Set()};
    },
    getResourceDependencies(file: ts.SourceFile): string[] {
      const meta = metadataByFile.get(fs.resolve(file.fileName));
      if (!meta) {
        return [];
      }
      const deps: string[] = [];
      for (const cls of meta.classes) {
        if (cls.component?.templateUrl?.resolvedPath) {
          deps.push(fromPosixPath(fs, cls.component.templateUrl.resolvedPath));
        }
        for (const s of cls.component?.styleUrls ?? []) {
          deps.push(fromPosixPath(fs, s.resolvedPath));
        }
      }
      return deps;
    },
    applyResourceChange() {
      runCompile();
      return compilerInstance;
    },
  };

  return compilerInstance;
}
