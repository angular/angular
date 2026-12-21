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
 * Entry point for the Angular hybrid preprocessor and compilation APIs.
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

export {HOST_ERROR_CODE} from '../preprocessor/src/diagnostic.js';
export type {ChunkContext, FileAnalysis} from '../preprocessor/src/file_analysis.js';
export {
  createHybridCompiler,
  HybridCompiler,
  type CompileOptions,
  type CreateHybridCompilerOptions,
  type HybridCompilerOptions,
  type StylesheetTransformContext,
  type StylesheetTransformResult,
  type TransformStylesheet,
} from '../preprocessor/src/hybrid_compiler.js';
export {IncrementalEmitTracker} from '../preprocessor/src/incremental.js';
export type {OutputSourceMapOptions} from '../preprocessor/src/output_source_map.js';
export type {ProcessedFile} from '../preprocessor/src/processor.js';
export {
  buildTypeCheckingConfig,
  type NgpTypeCheckingConfig,
  type TcbResult,
} from '../preprocessor/src/tcb.js';
