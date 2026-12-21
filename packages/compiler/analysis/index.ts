/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

/**
 * @module
 * @experimental
 * @description
 * Entry point for the Angular host-only analysis engine and shared analysis contract.
 *
 * <div class="callout is-critical">
 *   <header>Unstable APIs</header>
 *   <p>
 *     All compiler apis are currently considered experimental and private!
 *   </p>
 *   <p>
 *     We expect the APIs in this package to keep on changing. Do not rely on them.
 *   </p>
 * </div>
 */

export {createAnalyzer, type CreateAnalyzerOptions} from './create_analyzer.js';
export type {IAnalyzer} from '../preprocessor/src/analyzer.js';
export type {
  AnalyzerHost,
  HostItemError,
  LoadRequest,
  LoadResult,
  ResolveRequest,
  ResolveResult,
  ResourceRequest,
  ResourceResolveResult,
} from '../preprocessor/src/analyzer_wasm.js';
export {
  resolveCompilationMode,
  verifyCompilerOptions,
  type CompilationMode,
  type DiagnosticCategoryLabel,
  type ExtendedDiagnosticsOptions,
  type NgpCompilerOptions,
} from '../preprocessor/src/compiler_options.js';
export {ErrorCode} from '../preprocessor/src/error_code.js';
export {
  Counter,
  NOOP_TRACER,
  SpanKind,
  type AnalyzerPerfTake,
  type AsyncSpanStats,
  type NodeSummary,
  type PerfSummary,
  type RustPerfTake,
  type RustQueryStats,
  type RustSlowQuery,
  type RustSummary,
  type SpanStats,
  type TraceEvent,
  type Tracer,
} from '../preprocessor/src/tracer.js';
export {
  FileUpdateType,
  type AnalysisResult,
  type AnalyzerOptions,
  type CompilationChunk,
  type DeclarationMetadata,
  type DefaultHostConfig,
  type FileInvalidation,
  type FileUpdate,
  type IdKind,
  type ModuleFormat,
  type ModuleRef,
  type NgDiagnostic,
  type NgRelatedInformation,
  type ResolvedResource,
  type SpanMetadata,
  type TemplateUsage,
} from '../preprocessor/src/types.js';
