/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type {IAnalyzer} from '../preprocessor/src/analyzer.js';
import {
  WasmAnalyzer,
  type AnalyzerHost,
  type WasmInner,
} from '../preprocessor/src/analyzer_wasm.js';
import type {AnalyzerOptions} from '../preprocessor/src/types.js';

/**
 * `AnalyzerOptions` that only apply to the engine's built-in `DefaultFsHost`. A host-backed
 * analyzer cannot use them, so they are omitted from `CreateAnalyzerOptions` and rejected at
 * runtime.
 */
const FORBIDDEN_HOST_OPTIONS = [
  'tsconfigPath',
  'defaultHost',
  'nodeModulesPathOverride',
  'allowedSources',
] as const;

/**
 * Options for creating a standalone, host-backed WebAssembly analyzer.
 *
 * These are the engine's `AnalyzerOptions` without the `DefaultFsHost`-only options, the
 * deprecated `rootDirs` alias of `importPrefixRoots`, and `optimize`, which has no effect on the
 * engine: optimized compilation is selected through the `optimize` option of
 * `createHybridCompiler`.
 *
 * @experimental
 */
export interface CreateAnalyzerOptions extends Omit<
  AnalyzerOptions,
  (typeof FORBIDDEN_HOST_OPTIONS)[number] | 'optimize' | 'rootDirs'
> {
  host: AnalyzerHost;
}

interface NodeModule {
  createRequire(filename: string | URL): (id: string) => unknown;
}

type WasmInnerConstructor = new (
  optionsJson: string,
  hostFs: undefined,
  useBatchingHost: boolean,
) => WasmInner;

const WASM_MODULE_SPECIFIER = '../wasm/ng_analyze_wasm_host_only.js';

function validateOptions(options: CreateAnalyzerOptions): void {
  if (!options?.host) {
    throw new Error("createAnalyzer requires a 'host' AnalyzerHost");
  }
  const raw = options as unknown as Record<string, unknown>;
  for (const name of FORBIDDEN_HOST_OPTIONS) {
    if (raw[name] !== undefined) {
      throw new Error(`'host' cannot be combined with '${name}'`);
    }
  }
}

/**
 * Instantiates a host-backed {@link WasmAnalyzer} from a loaded `wasm-bindgen` binding module.
 *
 * Exported for unit tests; not re-exported from `@angular/compiler/analysis`.
 */
export function createAnalyzerFromBinding(
  binding: unknown,
  options: CreateAnalyzerOptions,
): IAnalyzer {
  validateOptions(options);
  const Inner = (binding as {WasmAnalyzer?: unknown} | null | undefined)?.WasmAnalyzer;
  if (typeof Inner !== 'function') {
    throw new Error(`'${WASM_MODULE_SPECIFIER}' does not export a 'WasmAnalyzer' constructor`);
  }
  const {host, ...engineOptions} = options;
  let inner: WasmInner;
  try {
    inner = new (Inner as WasmInnerConstructor)(JSON.stringify(engineOptions), undefined, true);
  } catch (error) {
    // The engine constructor returns `Result<_, String>`, which `wasm-bindgen` throws as a bare
    // string rather than an `Error` (e.g. for a relative entry point). Wrap it, as `WasmAnalyzer`
    // does for the engine's other fallible exports.
    throw error instanceof Error ? error : new Error(String(error));
  }
  try {
    return new WasmAnalyzer(inner, {host});
  } catch (error) {
    inner.free();
    throw error;
  }
}

/**
 * Loads the bundled host-only WebAssembly analysis engine and constructs an {@link IAnalyzer}
 * backed by `options.host`.
 *
 * Works without `@angular/compiler-cli` or `typescript`. The Node `node:module` helper and WASM
 * binary are loaded lazily on call so importing `@angular/compiler/analysis` remains
 * side-effect-free.
 *
 * @experimental
 */
export async function createAnalyzer(options: CreateAnalyzerOptions): Promise<IAnalyzer> {
  validateOptions(options);
  // Cast the specifier to `string` so `tsc` and `strict_deps_test` stay independent of
  // `@types/node` (and avoid an unused `@ts-expect-error` when `@types/node` is present), while
  // TypeScript erases the cast so the emitted literal `import('node:module')` remains statically
  // recognizable as an external by Rollup and downstream bundlers.
  const {createRequire} = (await import('node:module' as string)) as NodeModule;
  const requireFromHere = createRequire(import.meta.url);
  const binding = requireFromHere(WASM_MODULE_SPECIFIER);
  return createAnalyzerFromBinding(binding, options);
}
