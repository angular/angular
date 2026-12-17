/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type {NgpCompilerOptions} from './compiler_options.js';
import type {AnalyzerPerfTake} from './tracer.js';
import type * as nga from './types.js';

export interface IAnalyzer {
  analyze(): AsyncIterable<nga.CompilationChunk>;
  analyzeOptimized(): AsyncIterable<nga.CompilationChunk>;
  analyzeDelta(): AsyncIterable<nga.CompilationChunk>;
  analyzeOptimizedDelta(): AsyncIterable<nga.CompilationChunk>;
  getMetadataForFile(file: nga.ModuleRef): Promise<nga.AnalysisResult | null>;
  /** Applies updates and returns every path or module ID whose cached analysis is now stale. */
  updateFileContent(updates: nga.FileUpdate[]): Promise<string[]>;
  /** Like `updateFileContent`, for changed or deleted files. */
  invalidateFiles(updates: nga.FileInvalidation[]): Promise<string[]>;
  /**
   * Replaces the compilation roots and returns every path or module ID whose cached analysis is
   * now stale. From then on the roots are no longer re-read from the tsconfig.
   */
  setEntryPoints(entryPoints: nga.ModuleRef[]): Promise<string[]>;
  /**
   * Flushes cached module resolutions and returns every module ID whose cached analysis is now
   * evicted.
   */
  clearResolutionCache?(): Promise<string[]>;
  getTsFileForTemplate(templatePath: nga.ModuleRef): Promise<nga.TemplateUsage[] | null>;
  getFileContent(filePath: string): Promise<string>;
  /**
   * Resolves `url` from `containingFile` exactly as the analyzer resolves a component's
   * `templateUrl`/`styleUrls` (`rootDirs`, virtual overlay, preprocessor-extension fallback)
   * and reads it. `null` when the URL cannot be resolved at all; a result without `content`
   * when it resolved to a file that cannot be read. It backs `<link rel="stylesheet">`, so a
   * host-backed analyzer asks `AnalyzerHost.resolveResource` with `kind: 'style'`.
   */
  readResource(containingFile: string, url: string): Promise<nga.ResolvedResource | null>;
  /**
   * The paths the analyzer reports `paths` as in its results (canonicalized, symlinks resolved),
   * so callers can relate host-reported paths to results without path arithmetic of their own.
   * Engines without it report paths as given.
   */
  canonicalPaths?(paths: string[]): Promise<string[]>;
  getCompilerOptions?(): NgpCompilerOptions;
  /** Drains the analyzer's perf events and summary. */
  takePerf?(): Promise<AnalyzerPerfTake>;
  close(): void;
}
