/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

/**
 * Runtime-agnostic tracing contract and no-op tracer. The Node-backed recorder and trace file
 * writers live in `./perf.js`, which re-exports these symbols.
 */

/**
 * Instrumented sections. A section is `ngp.<Name>` in the trace and the bare `<Name>` in the
 * summary, whose keys are a namespace of their own.
 */
export enum SpanKind {
  PrepareChunk,
  PrepareTcbTargets,
  Compile,
  SerializeOutput,
  GenerateTcb,
  SourceMap,
  WriteOutput,
  WriteDiagnostics,
  AwaitAnalysis,
  /** The per-file async slice. */
  File,
  /** Process start to the first instrumented code (module loading etc.). */
  Startup,
  SpawnSidecar,
  /** The sidecar's `initialize` round trip. */
  InitializeRpc,
  TakePerf,
  Close,
  /** `JSON.parse` of an analysis result chunk from the sidecar. */
  ParseAnalysisResult,
  /** One `parseTemplate` call. A component template is parsed twice (normal and diagnostic). */
  TemplateParse,
  TemplateBind,
}

export enum Counter {
  FilesAnalyzed,
  FilesEmitted,
  FilesReused,
  UnchangedFilesEmitted,
  TcbFilesGenerated,
  EmptyTcbFilesWritten,
  TemplatesParsed,
  ComponentsCompiled,
  DirectivesCompiled,
  PipesCompiled,
  InjectablesCompiled,
  NgModulesCompiled,
  AnalysisResultBytes,
}

/** A Chrome Trace Event Format entry. */
export interface TraceEvent {
  name: string;
  cat?: string;
  ph: 'X' | 'b' | 'e' | 's' | 'f' | 'C' | 'M' | 'i';
  /** Scope of an `i` event; `p` is process-wide. */
  s?: 'p' | 't' | 'g';
  pid: number;
  tid: number;
  ts: number;
  dur?: number;
  /** Flow id, for `s`/`f`. */
  id?: number;
  /** `'e'` binds a flow end to the enclosing slice. */
  bp?: 'e';
  id2?: {local: number};
  args?: Record<string, unknown>;
}

export interface RustQueryStats {
  count: number;
  cacheHits: number;
  busyUs: number;
  selfUs: number;
  queuedUs: number;
  wallUs: number;
  cancelled: number;
  /** The executions with the most busy time, slowest first. */
  slowest?: RustSlowQuery[];
}

export interface RustSlowQuery {
  /** Execution id, as in the query slices' `args.q`. */
  q: number;
  busyUs: number;
  selfUs: number;
  wallUs: number;
  file?: string;
}

export interface RustSummary {
  queries: Record<string, RustQueryStats>;
  spans: Record<string, {count: number; selfUs: number}>;
  counters: Record<string, number>;
}

/** Reply of ng-analyze's `takePerf`. Draining it resets the analyzer's buffers. */
export interface RustPerfTake {
  pid: number;
  /** Finished trace events without `pid`, on the Rust clock. `M` events have `ts` 0. */
  events: Array<Omit<TraceEvent, 'pid'>>;
  summary: RustSummary;
}

/**
 * A `takePerf` reply plus a sample of the Rust clock taken with a payload-free `now` round trip
 * just before it, bracketed by the Node clock, for clock alignment.
 */
export interface AnalyzerPerfTake extends RustPerfTake {
  requestUs: number;
  /** Rust clock (µs since its fixed epoch) during the `now` round trip. */
  nowUs: number;
  responseUs: number;
}

export interface SpanStats {
  count: number;
  selfUs: number;
  inclusiveUs: number;
}

export interface AsyncSpanStats {
  count: number;
  wallUs: number;
}

export interface NodeSummary {
  /** Synchronous (`X`) sections on the main thread. */
  spans: Record<string, SpanStats>;
  /** Async per-file slices. Wall time is latency, since other files' work interleaves. */
  async: Record<string, AsyncSpanStats>;
  /** Time in instrumented synchronous sections, excluding sections that span awaits. */
  mainThreadBusyUs: number;
  counters: Record<string, number>;
  /** GC pauses seen by a `gc` performance observer. */
  gc?: {count: number; totalUs: number};
}

/** The `--perf-summary` output. */
export interface PerfSummary {
  version: 1;
  wallUs: number;
  node: NodeSummary;
  rust?: RustSummary;
}

export interface Tracer {
  readonly enabled: boolean;
  /**
   * Runs `fn` as a synchronous section on the main thread, ended when `fn` returns or throws. A
   * `fileId` of 0 means no file.
   */
  slice<T>(kind: SpanKind, fn: () => T, fileId?: number): T;
  /**
   * Like `slice`, for a driver-level await during which nothing else runs on the main thread
   * (the `AWAITING_KINDS`). The section ends when the promise settles.
   */
  sliceAsync<T>(kind: SpanKind, fn: () => Promise<T>, fileId?: number): Promise<T>;
  /** Records a finished synchronous section that ran from `startUs` until now. */
  record(kind: SpanKind, startUs: number): void;
  /** Allocates an id for a file and begins its `ngp.File` async slice. */
  newFileId(path: string): number;
  asyncBegin(kind: SpanKind, fileId: number): void;
  /** `asyncEnd(SpanKind.File, fileId)` ends the `ngp.File` slice. */
  asyncEnd(kind: SpanKind, fileId: number): void;
  count(counter: Counter, n?: number): void;
  addAnalyzerPerf(perf: AnalyzerPerfTake): void;
  /** Returns the events and summary recorded since the last `take()`, and resets them. */
  take(): {events: TraceEvent[]; summary: PerfSummary};
}

export function emptySummary(wallUs: number): PerfSummary {
  return {
    version: 1,
    wallUs,
    node: {spans: {}, async: {}, mainThreadBusyUs: 0, counters: {}},
  };
}

export const NOOP_TRACER: Tracer = Object.freeze({
  enabled: false,
  slice: <T>(_kind: SpanKind, fn: () => T): T => fn(),
  sliceAsync: <T>(_kind: SpanKind, fn: () => Promise<T>): Promise<T> => fn(),
  record: () => {},
  newFileId: () => 0,
  asyncBegin: () => {},
  asyncEnd: () => {},
  count: () => {},
  addAnalyzerPerf: () => {},
  take: () => ({events: [], summary: emptySummary(0)}),
});
