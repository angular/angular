/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as fsSync from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import * as analysis from '@angular/compiler/analysis';
import * as preprocessing from '@angular/compiler/preprocessing';
import {
  createAnalyzerFromBinding,
  type CreateAnalyzerOptions,
} from '../../analysis/create_analyzer.js';
import {WasmAnalyzer, type WasmInner} from '../src/analyzer_wasm.js';
import {resolveFixtureNodeModules} from './utils.js';

function createNoopHost(): analysis.AnalyzerHost {
  return {
    resolve: async (requests) => requests.map(() => null),
    load: async (requests) => requests.map(() => null),
  };
}

function createFakeInner(options: {withHostSupport?: boolean} = {}): {
  inner: WasmInner;
  freed: () => boolean;
} {
  let isFreed = false;
  const inner = {
    free() {
      isFreed = true;
    },
    ...(options.withHostSupport !== false ? {provideHostResults() {}} : {}),
  } as unknown as WasmInner;
  return {inner, freed: () => isFreed};
}

function createInMemoryHost(files: ReadonlyMap<string, string>): analysis.AnalyzerHost {
  const nodeModulesRoot = resolveFixtureNodeModules().replace(/\\/g, '/');
  const readFile = (fileName: string): string | undefined => {
    const posixName = fileName.replace(/\\/g, '/');
    const inMemory = files.get(posixName);
    if (inMemory !== undefined) {
      return inMemory;
    }
    if (posixName.startsWith(nodeModulesRoot + '/') && fsSync.existsSync(fileName)) {
      return fsSync.readFileSync(fileName, 'utf8');
    }
    return undefined;
  };
  const tsHost: ts.ModuleResolutionHost = {
    fileExists: (fileName) => {
      const posixName = fileName.replace(/\\/g, '/');
      return (
        files.has(posixName) ||
        (posixName.startsWith(nodeModulesRoot + '/') && fsSync.existsSync(fileName))
      );
    },
    readFile,
    directoryExists: (dirName) => {
      const posixDir = dirName.replace(/\\/g, '/').replace(/\/+$/, '');
      const prefix = posixDir + '/';
      if (Array.from(files.keys()).some((k) => k.startsWith(prefix))) {
        return true;
      }
      if (
        posixDir === nodeModulesRoot ||
        posixDir.startsWith(nodeModulesRoot + '/') ||
        nodeModulesRoot.startsWith(prefix)
      ) {
        return fsSync.existsSync(dirName);
      }
      return false;
    },
    getCurrentDirectory: () => '/',
  };
  const compilerOptions: ts.CompilerOptions = {
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
  };
  const inferFormat = (id: string): analysis.ModuleFormat =>
    id.endsWith('.d.ts') || id.endsWith('.d.mts') || id.endsWith('.d.cts') ? 'dts' : 'ts';

  return {
    async resolve(requests) {
      return requests.map((req) => {
        const anchor = path.posix.join(nodeModulesRoot, '__anchor__.ts');
        const resolved =
          ts.resolveModuleName(req.specifier, req.importer, compilerOptions, tsHost).resolvedModule
            ?.resolvedFileName ??
          ts.resolveModuleName(req.specifier, anchor, compilerOptions, tsHost).resolvedModule
            ?.resolvedFileName;
        if (!resolved) {
          return null;
        }
        const posixResolved = resolved.replace(/\\/g, '/');
        return {
          id: posixResolved,
          idKind: 'path' as const,
          format: inferFormat(posixResolved),
          external: posixResolved.startsWith(nodeModulesRoot + '/'),
        };
      });
    },
    async load(requests) {
      return requests.map((req) => {
        const code = readFile(req.id);
        if (code === undefined) {
          return null;
        }
        return {
          code,
          format: req.kind === 'module' ? inferFormat(req.id) : undefined,
        };
      });
    },
  };
}

describe('@angular/compiler/analysis and @angular/compiler/preprocessing entrypoints', () => {
  it('exposes the curated runtime surface and omits internal or indexer-only symbols', () => {
    expect(typeof analysis.createAnalyzer).toBe('function');
    expect(typeof analysis.resolveCompilationMode).toBe('function');
    expect(typeof analysis.verifyCompilerOptions).toBe('function');
    expect(analysis.ErrorCode).toBeDefined();
    expect(analysis.FileUpdateType).toBeDefined();
    expect(analysis.Counter).toBeDefined();
    expect(analysis.NOOP_TRACER).toBeDefined();
    expect(analysis.SpanKind).toBeDefined();
    expect('createAnalyzerFromBinding' in analysis).toBe(false);
    expect('WasmAnalyzer' in analysis).toBe(false);

    expect(typeof preprocessing.createHybridCompiler).toBe('function');
    expect(typeof preprocessing.HybridCompiler).toBe('function');
    expect(typeof preprocessing.HOST_ERROR_CODE).toBe('number');
    expect(typeof preprocessing.buildTypeCheckingConfig).toBe('function');
    expect(typeof preprocessing.IncrementalEmitTracker).toBe('function');
    expect('IndexerBoundTemplate' in preprocessing).toBe(false);
  });

  it('strips host, forwards the remaining options, and enables the batching host', () => {
    const calls: Array<{optionsJson: string; hostFs: unknown; useBatchingHost: unknown}> = [];
    const {inner} = createFakeInner();
    const binding = {
      WasmAnalyzer: class {
        constructor(optionsJson: string, hostFs: unknown, useBatchingHost: unknown) {
          calls.push({optionsJson, hostFs, useBatchingHost});
          return inner;
        }
      },
    };

    const instance = createAnalyzerFromBinding(binding, {
      host: createNoopHost(),
      entryPoints: ['/app/app.ts'],
      strictStandalone: true,
    });

    expect(instance).toBeInstanceOf(WasmAnalyzer);
    expect(calls.length).toBe(1);
    expect(JSON.parse(calls[0].optionsJson)).toEqual({
      entryPoints: ['/app/app.ts'],
      strictStandalone: true,
    });
    expect(calls[0].hostFs).toBeUndefined();
    expect(calls[0].useBatchingHost).toBe(true);
  });

  it('frees the inner engine when WasmAnalyzer rejects a build without host support', () => {
    const {inner, freed} = createFakeInner({withHostSupport: false});
    const binding = {
      WasmAnalyzer: class {
        constructor() {
          return inner;
        }
      },
    };

    expect(() => createAnalyzerFromBinding(binding, {host: createNoopHost()})).toThrowError(
      /provideHostResults/,
    );
    expect(freed()).toBe(true);
  });

  it('wraps a bare string thrown by the engine constructor in an Error', () => {
    const binding = {
      WasmAnalyzer: class {
        constructor() {
          // `wasm-bindgen` throws a Rust `Err(String)` as a bare string, not an `Error`.
          throw "'src/main.ts' must be an absolute path when no tsconfig is given";
        }
      },
    };

    expect(() =>
      createAnalyzerFromBinding(binding, {host: createNoopHost(), entryPoints: ['src/main.ts']}),
    ).toThrowError(/'src\/main\.ts' must be an absolute path/);
  });

  it('throws when the binding does not export a WasmAnalyzer constructor', () => {
    expect(() => createAnalyzerFromBinding({}, {host: createNoopHost()})).toThrowError(
      /does not export a 'WasmAnalyzer' constructor/,
    );
  });

  it('rejects missing host and DefaultFsHost-only options', async () => {
    await expectAsync(analysis.createAnalyzer({} as CreateAnalyzerOptions)).toBeRejectedWithError(
      /requires a 'host'/,
    );
    for (const key of [
      'tsconfigPath',
      'defaultHost',
      'nodeModulesPathOverride',
      'allowedSources',
    ]) {
      const invalid = {
        host: createNoopHost(),
        [key]: key === 'allowedSources' ? ['/app/a.ts'] : key === 'defaultHost' ? {} : '/app',
      } as unknown as CreateAnalyzerOptions;
      await expectAsync(analysis.createAnalyzer(invalid)).toBeRejectedWithError(
        new RegExp(`'host' cannot be combined with '${key}'`),
      );
    }
  });

  it('loads the packaged host-only WASM and compiles a component with HybridCompiler', async () => {
    const appPath = '/app/app.ts';
    const appCode = `import {Component} from '@angular/core';

@Component({
  selector: 'app-root',
  template: '<span>Hello</span>',
})
export class AppComponent {}
`;
    const analyzer = await analysis.createAnalyzer({
      host: createInMemoryHost(new Map([[appPath, appCode]])),
      entryPoints: [appPath],
    });
    try {
      const compiler = preprocessing.createHybridCompiler(analyzer, {optimize: true});
      const outputs = await compiler.compile();
      expect(compiler.getDiagnostics()).toEqual([]);
      const emitted = outputs.get(appPath)?.magicString.toString() ?? '';
      expect(emitted).toContain('ɵcmp');
      expect(emitted).toContain('Hello');
    } finally {
      analyzer.close();
    }
  });
});
