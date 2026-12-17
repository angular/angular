/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as fsSync from 'node:fs';
import {createRequire} from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import ts from 'typescript';
import {
  createAnalyzer,
  createAnalyzerWithInfo,
  FileUpdateType,
  HOST_ERROR_CODE,
  HybridCompiler,
  type AnalyzerHost,
  type LoadRequest,
  type LoadResult,
  type ModuleFormat,
  type ResolveRequest,
  type ResolveResult,
  type WasmHostFs,
  type WasmInner,
} from '../api.js';
import {
  resolveFixtureNodeModules,
  resolveHostOnlyWasmBinding,
  resolveWasmBinding,
} from './utils.js';

function inferModuleFormat(filePath: string): ModuleFormat | undefined {
  if (filePath.endsWith('.d.ts') || filePath.endsWith('.d.mts') || filePath.endsWith('.d.cts')) {
    return 'dts';
  }
  const ext = path.posix.extname(filePath).toLowerCase();
  switch (ext) {
    case '.ts':
    case '.mts':
    case '.cts':
      return 'ts';
    case '.tsx':
      return 'tsx';
    case '.js':
    case '.mjs':
    case '.cjs':
      return 'js';
    case '.jsx':
      return 'jsx';
    default:
      return undefined;
  }
}

/**
 * Builds an asynchronous TypeScript-style {@link AnalyzerHost} backed by an in-memory `files` map
 * plus `nodeModulesRoot` on disk for framework `.d.ts` packages (`@angular/core`, `@angular/common`).
 */
function createTsTestHost(
  files: Map<string, string>,
  nodeModulesRoot: string,
): {
  host: AnalyzerHost;
  observedBatches: Array<{resolve: readonly ResolveRequest[]; load: readonly LoadRequest[]}>;
} {
  const normalizedNodeModules = nodeModulesRoot.replace(/\\/g, '/');
  const observedBatches: Array<{
    resolve: readonly ResolveRequest[];
    load: readonly LoadRequest[];
  }> = [];

  const fileExists = (fileName: string): boolean => {
    const posixName = fileName.replace(/\\/g, '/');
    if (files.has(posixName)) {
      return true;
    }
    if (posixName.startsWith(normalizedNodeModules + '/')) {
      return fsSync.existsSync(fileName);
    }
    return false;
  };

  const readFile = (fileName: string): string | undefined => {
    const posixName = fileName.replace(/\\/g, '/');
    const inMemory = files.get(posixName);
    if (inMemory !== undefined) {
      return inMemory;
    }
    if (posixName.startsWith(normalizedNodeModules + '/') && fsSync.existsSync(fileName)) {
      return fsSync.readFileSync(fileName, 'utf8');
    }
    return undefined;
  };

  const tsHost: ts.ModuleResolutionHost = {
    fileExists,
    readFile,
    directoryExists(dirName: string): boolean {
      const posixDir = dirName.replace(/\\/g, '/').replace(/\/+$/, '');
      const prefix = posixDir + '/';
      for (const key of files.keys()) {
        if (key.startsWith(prefix)) {
          return true;
        }
      }
      if (
        posixDir === normalizedNodeModules ||
        posixDir.startsWith(normalizedNodeModules + '/') ||
        normalizedNodeModules.startsWith(prefix)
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

  const resolveOne = (req: ResolveRequest): ResolveResult | null => {
    // Direct relative lookup for non-TS component resources (`.html`, `.css`) before TS module
    // resolution.
    if (req.specifier.startsWith('./') || req.specifier.startsWith('../')) {
      const exactCandidate = path.posix.resolve(path.posix.dirname(req.importer), req.specifier);
      if (files.has(exactCandidate) && inferModuleFormat(exactCandidate) === undefined) {
        return {id: exactCandidate, idKind: 'path'};
      }
    }

    const fromInMemory = ts.resolveModuleName(req.specifier, req.importer, compilerOptions, tsHost);
    let resolvedFile = fromInMemory.resolvedModule?.resolvedFileName;
    if (!resolvedFile && !req.specifier.startsWith('.') && !req.specifier.startsWith('/')) {
      const anchor = path.posix.join(normalizedNodeModules, '__anchor__.ts');
      resolvedFile = ts.resolveModuleName(req.specifier, anchor, compilerOptions, tsHost)
        .resolvedModule?.resolvedFileName;
    }
    if (!resolvedFile) {
      return null;
    }
    const posixResolved = resolvedFile.replace(/\\/g, '/');
    const external =
      posixResolved.startsWith(normalizedNodeModules + '/') ||
      posixResolved.includes('/node_modules/');
    return {
      id: posixResolved,
      idKind: 'path',
      format: inferModuleFormat(posixResolved),
      external,
    };
  };

  const host: AnalyzerHost = {
    async resolve(requests) {
      observedBatches.push({resolve: requests, load: []});
      await Promise.resolve();
      return requests.map(resolveOne);
    },
    async load(requests) {
      observedBatches.push({resolve: [], load: requests});
      await Promise.resolve();
      return requests.map((req): LoadResult | null => {
        const code = readFile(req.id);
        if (code === undefined) {
          return null;
        }
        return {
          code,
          format: req.kind === 'module' ? inferModuleFormat(req.id) : undefined,
        };
      });
    },
  };

  return {host, observedBatches};
}

/** A WebAssembly build of the engine that can serve an {@link AnalyzerHost}. */
interface HostCapableBuild {
  name: string;
  /** Resolves the build's wasm-bindgen glue module. */
  resolveBinding: () => string;
  /** How the build's constructor rejects a `WasmHostFs` passed alongside a host. */
  hostFsRejection: string;
}

/**
 * Every {@link AnalyzerHost} spec runs against each of these builds, so the host-only build is
 * held to the same behavior as the default one.
 */
const HOST_CAPABLE_BUILDS: readonly HostCapableBuild[] = [
  {
    name: 'default build',
    resolveBinding: resolveWasmBinding,
    hostFsRejection: 'host_fs cannot be combined with BatchingHost',
  },
  {
    name: 'host-only build',
    resolveBinding: resolveHostOnlyWasmBinding,
    hostFsRejection: 'host_fs is not supported in host-only WebAssembly builds',
  },
];

describe('LoadAnalyzerOptions.host validation and backend selection', () => {
  const dummyHost: AnalyzerHost = {
    resolve: async (reqs) => reqs.map(() => null),
    load: async (reqs) => reqs.map(() => null),
  };

  it('rejects incompatible options when host is provided', async () => {
    await expectAsync(createAnalyzer({host: dummyHost, backend: 'native'})).toBeRejectedWithError(
      /cannot be used with backend: 'native'/,
    );

    await expectAsync(
      createAnalyzer('/app/tsconfig.json', {host: dummyHost}),
    ).toBeRejectedWithError(/'host' cannot be combined with 'tsconfigPath'/);

    await expectAsync(createAnalyzer({host: dummyHost, hostFs: null})).toBeRejectedWithError(
      /'host' cannot be combined with 'hostFs'/,
    );

    await expectAsync(createAnalyzer({host: dummyHost, defaultHost: {}})).toBeRejectedWithError(
      /'host' cannot be combined with 'defaultHost'/,
    );

    await expectAsync(
      createAnalyzer({host: dummyHost, nodeModulesPathOverride: '/nm'}),
    ).toBeRejectedWithError(/'host' cannot be combined with 'nodeModulesPathOverride'/);

    await expectAsync(createAnalyzer({host: dummyHost, allowedSources: []})).toBeRejectedWithError(
      /'host' cannot be combined with 'allowedSources'/,
    );
  });

  it('auto-selects the wasm backend when host is provided without an explicit backend', async () => {
    const loaded = await createAnalyzerWithInfo({
      host: dummyHost,
      wasmBinding: resolveWasmBinding(),
      entryPoints: [],
    });
    try {
      expect(loaded.backend).toBe('wasm');
    } finally {
      loaded.analyzer.close();
    }
  });

  it('validates and auto-selects wasm for virtual entryPoints and unwraps path ModuleRefs on native', async () => {
    await expectAsync(
      createAnalyzer({
        entryPoints: [{id: '\0virtual:entry', idKind: 'virtual'}],
        backend: 'native',
      }),
    ).toBeRejectedWithError(/Virtual entryPoints cannot be used with backend: 'native'/);

    const loaded = await createAnalyzerWithInfo({
      entryPoints: [{id: '\0virtual:entry', idKind: 'virtual'}],
      wasmBinding: resolveWasmBinding(),
      virtualFiles: {'\0virtual:entry': 'export const V = 1;\n'},
    });
    try {
      expect(loaded.backend).toBe('wasm');
    } finally {
      loaded.analyzer.close();
    }

    const req = createRequire(import.meta.url);
    const dir = fsSync.mkdtempSync(
      path.join(process.env['TEST_TMPDIR'] || os.tmpdir(), 'ngp-mock-native-'),
    );
    const mockNativePath = path.join(dir, 'mock_native.cjs');
    fsSync.writeFileSync(
      mockNativePath,
      [
        'exports.receivedOptions = null;',
        'exports.Analyzer = class {',
        '  constructor(options) {',
        '    exports.receivedOptions = options;',
        '  }',
        '};',
      ].join('\n'),
    );
    try {
      const nativeLoaded = await createAnalyzerWithInfo({
        backend: 'native',
        nativeBinding: mockNativePath,
        entryPoints: ['/app/a.ts', {id: '/app/b.ts', idKind: 'path'}],
      });
      expect(nativeLoaded.backend).toBe('native');
      expect(req(mockNativePath).receivedOptions.entryPoints).toEqual(['/app/a.ts', '/app/b.ts']);
      nativeLoaded.analyzer.close();
    } finally {
      delete req.cache[mockNativePath];
      fsSync.rmSync(dir, {recursive: true, force: true});
    }
  });

  it('skips a wasm build without host request support, frees its instance, and reports wasm-required remedy', async () => {
    // Stands in for wasm-bindgen glue built before the engine supported host requests.
    const req = createRequire(import.meta.url);
    const dir = fsSync.mkdtempSync(
      path.join(process.env['TEST_TMPDIR'] || os.tmpdir(), 'ngp-stale-wasm-'),
    );
    const staleBinding = path.join(dir, 'ng_analyze_wasm.cjs');
    fsSync.writeFileSync(
      staleBinding,
      [
        'exports.freed = 0;',
        'exports.WasmAnalyzer = class {',
        '  free() {',
        '    exports.freed++;',
        '  }',
        '  pump() {}',
        '  analyze() {',
        '    return 1;',
        '  }',
        '};',
      ].join('\n'),
    );

    try {
      // The loader goes on to its remaining candidates, so whether an engine loads at all depends
      // on the environment. If one does, it is not the stale build.
      let caughtError: Error | null = null;
      const loadedFrom = await createAnalyzerWithInfo({
        host: dummyHost,
        wasmBinding: staleBinding,
        entryPoints: [],
      }).then(
        (loaded) => {
          loaded.analyzer.close();
          return loaded.resolvedFrom;
        },
        (err: Error) => {
          caughtError = err;
          return null;
        },
      );

      expect(loadedFrom).not.toBe(staleBinding);
      expect(req(staleBinding).freed).toBe(1);
      if (caughtError !== null) {
        expect((caughtError as Error).message).toContain("'host' requires the 'wasm' backend");
        expect((caughtError as Error).message).not.toContain('NG_EXP_COMPILER_BACKEND');
      }
    } finally {
      delete req.cache[staleBinding];
      fsSync.rmSync(dir, {recursive: true, force: true});
    }
  });
});

function defineAnalyzerHostSpecs(build: HostCapableBuild): void {
  it('loads the requested build instead of falling back to another candidate', async () => {
    // The loader moves on to its remaining candidates when a binding fails to load, which would
    // let every spec below pass against a different build than the one it names.
    const binding = build.resolveBinding();
    const loaded = await createAnalyzerWithInfo({
      host: {
        resolve: async (reqs) => reqs.map(() => null),
        load: async (reqs) => reqs.map(() => null),
      },
      wasmBinding: binding,
      entryPoints: [],
    });
    try {
      expect(loaded.backend).toBe('wasm');
      expect(loaded.resolvedFrom).toBe(binding);
    } finally {
      loaded.analyzer.close();
    }
  });

  it('produces byte-identical emitted JS to DefaultFsHost across NgModules, standalone components, and external .d.ts libraries', async () => {
    const rawFiles: Record<string, string> = {
      '/parity/app.module.ts': `import {NgModule} from '@angular/core';
import {BannerCmp} from './banner.component';
import {UpperPipe} from './shared/upper.pipe';
import {ExtBadgeDir} from '@my/ui';

@NgModule({
  declarations: [BannerCmp],
  imports: [UpperPipe, ExtBadgeDir],
  exports: [BannerCmp, UpperPipe, ExtBadgeDir],
})
export class AppModule {}
`,
      '/parity/banner.component.ts': `import {Component} from '@angular/core';

@Component({
  selector: 'app-banner',
  standalone: false,
  templateUrl: './banner.component.html',
  styleUrl: './banner.component.css',
})
export class BannerCmp {
  title = 'hello';
}
`,
      '/parity/banner.component.html': `<div extBadge>{{ title | upper }}</div>`,
      '/parity/banner.component.css': `.banner { color: navy; }`,
      '/parity/shared/upper.pipe.ts': `import {Pipe} from '@angular/core';

@Pipe({name: 'upper'})
export class UpperPipe {
  transform(value: string): string {
    return value.toUpperCase();
  }
}
`,
      '/parity/page.component.ts': `import {Component} from '@angular/core';
import {AppModule} from './app.module';

@Component({
  selector: 'app-page',
  template: '<app-banner></app-banner>',
  imports: [AppModule],
})
export class PageCmp {}
`,
      '/parity/node_modules/@my/ui/package.json': JSON.stringify({
        name: '@my/ui',
        typings: './index.d.ts',
      }),
      '/parity/node_modules/@my/ui/index.d.ts': `import * as i0 from '@angular/core';
export declare class ExtBadgeDir {
  static ɵdir: i0.ɵɵDirectiveDeclaration<ExtBadgeDir, '[extBadge]', never, {}, {}, never, never, true, never>;
}
`,
    };

    const entryPoints = ['/parity/app.module.ts', '/parity/page.component.ts'];
    const nodeModulesPath = resolveFixtureNodeModules();

    // The reference is always the default build, the only one with a `DefaultFsHost`.
    const defaultAnalyzer = await createAnalyzer({
      backend: 'wasm',
      wasmBinding: resolveWasmBinding(),
      entryPoints,
      virtualFiles: rawFiles,
      optimize: true,
      defaultHost: {nodeModulesPathOverride: nodeModulesPath},
    });
    const {host, observedBatches} = createTsTestHost(
      new Map(Object.entries(rawFiles)),
      nodeModulesPath,
    );
    const hostAnalyzer = await createAnalyzer({
      host,
      wasmBinding: build.resolveBinding(),
      entryPoints,
      optimize: true,
    });

    try {
      const defaultCompiler = new HybridCompiler(defaultAnalyzer, {
        optimize: true,
        rootDir: '/parity',
      });
      const hostCompiler = new HybridCompiler(hostAnalyzer, {
        optimize: true,
        rootDir: '/parity',
      });

      const readFromMap = (p: string) => rawFiles[p];
      const defaultOut = await defaultCompiler.compile({readFile: readFromMap});
      const hostOut = await hostCompiler.compile();

      expect(observedBatches.some((b) => b.resolve.length > 0)).toBe(true);
      expect(observedBatches.some((b) => b.load.length > 0)).toBe(true);
      expect([...hostOut.keys()].sort()).toEqual([...defaultOut.keys()].sort());
      expect(hostOut.size).toBe(4);
      for (const [filePath, expectedProcessed] of defaultOut) {
        const actualProcessed = hostOut.get(filePath)!;
        expect(actualProcessed.magicString.toString()).toBe(
          expectedProcessed.magicString.toString(),
        );
      }
    } finally {
      defaultAnalyzer.close();
      hostAnalyzer.close();
    }
  });

  it('compiles virtual ModuleRef entry points and emits verbatim virtual specifiers and debug filePath', async () => {
    const appId = '\0virtual:app';
    const childId = '\0virtual:child?v=1';
    const nodeModulesPath = resolveFixtureNodeModules();
    const coreDtsPath = path.posix.join(
      nodeModulesPath.replace(/\\/g, '/'),
      '@angular/core/index.d.ts',
    );

    const sources = new Map<string, string>([
      [
        appId,
        `import {Component} from '@angular/core';
import {ChildCmp} from './child';

@Component({
  selector: 'app-root',
  template: '<child-cmp></child-cmp>',
  imports: [ChildCmp],
})
export class AppCmp {}
`,
      ],
      [
        childId,
        `import {Component} from '@angular/core';

@Component({
  selector: 'child-cmp',
  template: '<span>virtual child</span>',
})
export class ChildCmp {}
`,
      ],
    ]);

    const {host: tsFallbackHost} = createTsTestHost(new Map(), nodeModulesPath);
    const host: AnalyzerHost = {
      async resolve(requests) {
        const fallback = await tsFallbackHost.resolve(requests);
        return requests.map((req, idx) => {
          if (req.specifier === './child') {
            return {id: childId, idKind: 'virtual', format: 'ts'};
          }
          if (req.specifier === '@angular/core' && fsSync.existsSync(coreDtsPath)) {
            return {id: coreDtsPath, idKind: 'path', format: 'dts', external: true};
          }
          return fallback[idx] ?? null;
        });
      },
      async load(requests) {
        const fallback = await tsFallbackHost.load(requests);
        return requests.map((req, idx) => {
          const virtualCode = sources.get(req.id);
          if (virtualCode !== undefined) {
            return {code: virtualCode, format: 'ts'};
          }
          return fallback[idx] ?? null;
        });
      },
    };

    const analyzer = await createAnalyzer({
      host,
      wasmBinding: build.resolveBinding(),
      entryPoints: [{id: appId, idKind: 'virtual'}],
      optimize: true,
    });

    try {
      const compiler = new HybridCompiler(analyzer, {
        optimize: true,
        rootDir: '/workspace',
      });
      const compiled = await compiler.compile();
      expect(compiled.has(appId)).toBe(true);
      expect(compiled.has(childId)).toBe(true);
      expect(await compiler.getFileContent(appId)).toBe(sources.get(appId)!);

      const appJs = compiled.get(appId)!.magicString.toString();
      expect(appJs).toContain("filePath: '\\0virtual:app'");
      const meta = await analyzer.getMetadataForFile({id: appId, idKind: 'virtual'});
      expect(meta?.idKind).toBe('virtual');
      expect(
        meta?.classes[0]?.component?.resolvedDeclarations?.[0]?.ref.typecheckImport?.specifier,
      ).toBe(childId);
    } finally {
      analyzer.close();
    }
  });

  it('tolerates per-slot host errors and re-resolves previously unresolved imports on Created invalidation', async () => {
    const files = new Map<string, string>([
      [
        '/proto/app.ts',
        `import {Component} from '@angular/core';
import {BrokenDir} from './broken';
import {LateDir} from './late';

@Component({
  selector: 'proto-app',
  template: '<div brokenDir lateDir></div>',
  imports: [BrokenDir, LateDir],
})
export class ProtoApp {}
`,
      ],
    ]);
    let failBroken = true;
    const {host: baseHost} = createTsTestHost(files, resolveFixtureNodeModules());
    const host: AnalyzerHost = {
      async resolve(requests) {
        const resolved = await baseHost.resolve(requests);
        return requests.map((req, i) => {
          if (failBroken && req.specifier === './broken') {
            return {error: 'Bundler plugin failed to resolve ./broken'};
          }
          return resolved[i] ?? null;
        });
      },
      load: (requests) => baseHost.load(requests),
    };

    const analyzer = await createAnalyzer({
      host,
      wasmBinding: build.resolveBinding(),
      entryPoints: ['/proto/app.ts'],
      optimize: true,
    });

    try {
      const compiler = new HybridCompiler(analyzer, {optimize: true, rootDir: '/proto'});
      const declarationNames = async () => {
        const meta = await analyzer.getMetadataForFile('/proto/app.ts');
        return meta?.classes[0]?.component?.resolvedDeclarations?.map((d) => d.name) ?? [];
      };

      // A `{error}` resolve slot surfaces `HOST_ERROR_CODE` while `null` stays silent; both
      // unresolved directives are omitted from the component's scope until created.
      await compiler.compile();
      const beforeDiags = compiler.getDiagnostics();
      expect(beforeDiags.length).toBe(1);
      expect(beforeDiags[0].code).toBe(HOST_ERROR_CODE);
      expect(beforeDiags[0].messageText).toContain('Bundler plugin failed to resolve ./broken');
      const before = await declarationNames();
      expect(before).not.toContain('BrokenDir');
      expect(before).not.toContain('LateDir');

      failBroken = false;
      files.set(
        '/proto/broken.ts',
        `import {Directive} from '@angular/core';
@Directive({selector: '[brokenDir]'})
export class BrokenDir {}
`,
      );
      files.set(
        '/proto/late.ts',
        `import {Directive} from '@angular/core';
@Directive({selector: '[lateDir]'})
export class LateDir {}
`,
      );

      await compiler.invalidateFiles([
        {filePath: '/proto/late.ts', updateType: FileUpdateType.Created},
      ]);
      await compiler.compile();
      expect(compiler.getDiagnostics()).toEqual([]);
      const after = await declarationNames();
      expect(after).toContain('BrokenDir');
      expect(after).toContain('LateDir');
    } finally {
      analyzer.close();
    }
  });

  it('restarts an in-flight getMetadataForFile request when updateFileContent edits the file', async () => {
    const files = new Map<string, string>([
      [
        '/proto/app.ts',
        `import {Component} from '@angular/core';
import {DepDir} from './dep';
@Component({
  selector: 'proto-v1',
  imports: [DepDir],
  template: '<p dep>v1</p>',
})
export class ProtoV1 {}
`,
      ],
      [
        '/proto/dep.ts',
        `import {Directive} from '@angular/core';
@Directive({selector: '[dep]'})
export class DepDir {}
`,
      ],
    ]);
    const {host: baseHost} = createTsTestHost(files, resolveFixtureNodeModules());
    let depLoadStarted!: () => void;
    const depLoadReached = new Promise<void>((resolve) => {
      depLoadStarted = resolve;
    });
    let releaseFirstDepLoad!: () => void;
    const firstDepLoadGate = new Promise<void>((resolve) => {
      releaseFirstDepLoad = resolve;
    });
    let gatedFirstDepLoad = false;

    const host: AnalyzerHost = {
      resolve: (requests) => baseHost.resolve(requests),
      async load(requests) {
        if (!gatedFirstDepLoad && requests.some((r) => r.id === '/proto/dep.ts')) {
          gatedFirstDepLoad = true;
          depLoadStarted();
          await firstDepLoadGate;
        }
        return baseHost.load(requests);
      },
    };

    const analyzer = await createAnalyzer({
      host,
      wasmBinding: build.resolveBinding(),
      entryPoints: ['/proto/app.ts'],
      optimize: true,
    });

    try {
      const metadataPromise = analyzer.getMetadataForFile('/proto/app.ts');
      await depLoadReached;

      await analyzer.updateFileContent([
        {
          filePath: '/proto/app.ts',
          content: `import {Component} from '@angular/core';
import {DepDir} from './dep';
@Component({
  selector: 'proto-v2',
  imports: [DepDir],
  template: '<p dep>v2</p>',
})
export class ProtoV2 {}
`,
        },
      ]);

      // The restarted lookup completes with `ProtoV2` without waiting for the stalled first batch.
      const meta = await metadataPromise;
      expect(meta?.classes.map((c) => c.className)).toEqual(['ProtoV2']);

      releaseFirstDepLoad();
      const followUp = await analyzer.getMetadataForFile('/proto/app.ts');
      expect(followUp?.classes.map((c) => c.className)).toEqual(['ProtoV2']);
    } finally {
      releaseFirstDepLoad();
      analyzer.close();
    }
  });

  it('preserves processed output cache across virtual edits omitting idKind and switches roots via virtual setEntryPoints', async () => {
    const appId = '\0virtual:app';
    const switchedId = '\0virtual:switched';
    const siblingPath = '/workspace/sibling.ts';
    const sources = new Map<string, string>([
      [
        siblingPath,
        `import {Component} from '@angular/core';
@Component({selector: 'sib-cmp', template: '<p>sibling</p>'})
export class SiblingCmp {}
`,
      ],
      [
        appId,
        `import {Component} from '@angular/core';
@Component({selector: 'virt-app', template: '<p>v1</p>'})
export class VirtAppCmp {}
`,
      ],
      [
        switchedId,
        `import {Component} from '@angular/core';
@Component({selector: 'virt-switched', template: '<p>switched</p>'})
export class VirtSwitchedCmp {}
`,
      ],
    ]);

    const {host: baseHost} = createTsTestHost(sources, resolveFixtureNodeModules());
    const host: AnalyzerHost = {
      resolve: (requests) => baseHost.resolve(requests),
      async load(requests) {
        const fallback = await baseHost.load(requests);
        return requests.map((req, idx) => {
          if (req.id === appId || req.id === switchedId) {
            return {code: sources.get(req.id)!, format: 'ts'};
          }
          return fallback[idx] ?? null;
        });
      },
    };

    const analyzer = await createAnalyzer({
      host,
      wasmBinding: build.resolveBinding(),
      entryPoints: [siblingPath, {id: appId, idKind: 'virtual'}],
      optimize: true,
    });

    try {
      const compiler = new HybridCompiler(analyzer, {
        optimize: true,
        rootDir: '/workspace',
      });
      const first = await compiler.compile();
      const firstSibling = first.get(siblingPath);
      expect(firstSibling).toBeDefined();
      expect(first.get(appId)!.magicString.toString()).toContain('v1');

      // Two consecutive updates omitting `idKind` on a known virtual ID must not wipe
      // `processedFiles` or mark `siblingPath` dirty.
      const v2 = `import {Component} from '@angular/core';
@Component({selector: 'virt-app', template: '<p>v2</p>'})
export class VirtAppCmp {}
`;
      sources.set(appId, v2);
      await compiler.updateFileContent([{filePath: appId, content: v2}]);
      const second = await compiler.compile();
      expect(second.get(siblingPath)).toBe(firstSibling);
      expect(second.get(appId)!.magicString.toString()).toContain('v2');

      const v3 = `import {Component} from '@angular/core';
@Component({selector: 'virt-app', template: '<p>v3</p>'})
export class VirtAppCmp {}
`;
      sources.set(appId, v3);
      await compiler.updateFileContent([{filePath: appId, content: v3}]);
      const third = await compiler.compile();
      expect(third.get(siblingPath)).toBe(firstSibling);
      expect(third.get(appId)!.magicString.toString()).toContain('v3');

      await compiler.setEntryPoints([{id: switchedId, idKind: 'virtual'}]);
      const fourth = await compiler.compile();
      expect([...fourth.keys()]).toEqual([switchedId]);
      expect(fourth.get(switchedId)!.magicString.toString()).toContain('switched');
    } finally {
      analyzer.close();
    }
  });

  it('cancels an in-flight host batch when breaking out of analyze early and completes concurrent getMetadataForFile', async () => {
    const files = new Map<string, string>([
      ['/early/fast.ts', `export const FAST = 1;\n`],
      ['/early/slow.ts', `import './slow-dep';\nexport const SLOW = 2;\n`],
      [
        '/early/other.ts',
        `import {Component} from '@angular/core';
@Component({selector: 'other-cmp', template: '<b>other</b>'})
export class OtherCmp {}
`,
      ],
    ]);

    const {host: baseHost} = createTsTestHost(files, resolveFixtureNodeModules());
    let slowResolveEntered!: () => void;
    const slowResolveInFlight = new Promise<void>((resolve) => {
      slowResolveEntered = resolve;
    });
    let releaseSlowResolve!: () => void;
    const slowResolveGate = new Promise<void>((resolve) => {
      releaseSlowResolve = resolve;
    });

    const host: AnalyzerHost = {
      async resolve(requests) {
        if (requests.some((r) => r.specifier === './slow-dep')) {
          slowResolveEntered();
          await slowResolveGate;
        }
        return baseHost.resolve(requests);
      },
      load: (requests) => baseHost.load(requests),
    };

    const analyzer = await createAnalyzer({
      host,
      wasmBinding: build.resolveBinding(),
      entryPoints: ['/early/fast.ts', '/early/slow.ts'],
      optimize: false,
    });

    try {
      let metaPromise!: Promise<Awaited<ReturnType<typeof analyzer.getMetadataForFile>>>;
      for await (const chunk of analyzer.analyze()) {
        expect(chunk.files.map((f) => f.filePath)).toContain('/early/fast.ts');
        await slowResolveInFlight;
        metaPromise = analyzer.getMetadataForFile('/early/other.ts');
        await Promise.resolve();
        break;
      }

      // Completes even though `slowResolveGate` is still un-released.
      const otherMeta = await metaPromise;
      expect(otherMeta?.classes.map((c) => c.className)).toEqual(['OtherCmp']);
    } finally {
      releaseSlowResolve();
      analyzer.close();
    }
  });

  it('falls back to host.load with external: true in getFileContent when an external module is uncached', async () => {
    const extDtsPath = '/nm/@my/ext/index.d.ts';
    const extDtsContent = `import * as i0 from '@angular/core';
export declare class ExtDir {
  static ɵdir: i0.ɵɵDirectiveDeclaration<ExtDir, '[extDir]', never, {}, {}, never, never, true, never>;
}
`;
    const files = new Map<string, string>([
      [
        '/ext/app.ts',
        `import {Component} from '@angular/core';
import {ExtDir} from '@my/ext';
@Component({selector: 'ext-app', imports: [ExtDir], template: '<div extDir></div>'})
export class ExtApp {}
`,
      ],
    ]);

    const {host: baseHost} = createTsTestHost(files, resolveFixtureNodeModules());
    const observedLoadRequests: LoadRequest[] = [];
    let recordLoads = false;

    const host: AnalyzerHost = {
      async resolve(requests) {
        const fallback = await baseHost.resolve(requests);
        return requests.map((req, idx) => {
          if (req.specifier === '@my/ext') {
            return {id: extDtsPath, idKind: 'path', format: 'dts', external: true};
          }
          return fallback[idx] ?? null;
        });
      },
      async load(requests) {
        if (recordLoads) {
          observedLoadRequests.push(...requests);
        }
        const fallback = await baseHost.load(requests);
        return requests.map((req, idx) => {
          if (req.id === extDtsPath) {
            return {code: extDtsContent, format: 'dts'};
          }
          return fallback[idx] ?? null;
        });
      },
    };

    const analyzer = await createAnalyzer({
      host,
      wasmBinding: build.resolveBinding(),
      entryPoints: ['/ext/app.ts'],
      optimize: true,
    });

    try {
      const meta = await analyzer.getMetadataForFile('/ext/app.ts');
      expect(meta?.classes[0]?.component?.resolvedDeclarations?.map((d) => d.name)).toContain(
        'ExtDir',
      );

      // Evict the engine's cached `ParseFile` for `extDtsPath` while `FileIdInterner` retains its
      // `external: true` metadata, forcing `getFileContent` through `host.load`.
      await analyzer.invalidateFiles([{filePath: extDtsPath, updateType: FileUpdateType.Changed}]);

      recordLoads = true;
      const content = await analyzer.getFileContent(extDtsPath);
      expect(content).toBe(extDtsContent);
      expect(observedLoadRequests).toEqual([{id: extDtsPath, kind: 'module', external: true}]);
    } finally {
      analyzer.close();
    }
  });

  it('compiles mixed-format apps (ts, tsx, jsx, js, virtual dts, custom .ng) with zero WasmHostFs calls', async () => {
    const wasmSpec = build.resolveBinding();
    const req = createRequire(import.meta.url);
    const wasmMod = req(wasmSpec) as {
      WasmAnalyzer: new (
        optionsJson: string,
        hostFs?: WasmHostFs | null,
        useBatchingHost?: boolean,
      ) => WasmInner;
    };

    const wasmFsCalls: string[] = [];
    const recordFsCall = (op: string, p: string): never => {
      wasmFsCalls.push(`${op}:${p}`);
      throw new Error(`Unexpected WasmHostFs.${op}(${p}) in host mode`);
    };
    const spyHostFs: WasmHostFs = {
      read: (p) => recordFsCall('read', p),
      metadata: (p) => recordFsCall('metadata', p),
      symlinkMetadata: (p) => recordFsCall('symlinkMetadata', p),
      readLink: (p) => recordFsCall('readLink', p),
      canonicalize: (p) => recordFsCall('canonicalize', p),
      readDir: (p) => recordFsCall('readDir', p),
    };

    const virtDtsId = '\0virtual:ui-dts';
    const virtTsId = '\0virtual:typed-cmp';
    const sources = new Map<string, {code: string; format?: ModuleFormat}>([
      [
        '/h6/app.ng',
        {
          format: 'ts',
          code: `import {NgModule} from '@angular/core';
import {CardCmp} from './card';
import {VirtDtsDir} from 'virtual:ui-dts';
import {VirtTypedCmp} from 'virtual:typed-cmp';

@NgModule({
  declarations: [CardCmp],
  imports: [VirtDtsDir, VirtTypedCmp],
  exports: [CardCmp],
})
export class AppModule {}
`,
        },
      ],
      [
        '/h6/card.ng',
        {
          format: 'ts',
          code: `import {Component, signal} from '@angular/core';

@Component({
  selector: 'app-card',
  standalone: false,
  template: '<div virtDtsDir><virt-typed></virt-typed></div>',
})
export class CardCmp {
  count = signal(0);
}
`,
        },
      ],
      [
        virtTsId,
        {
          format: 'ts',
          code: `import {Component, signal} from '@angular/core';

@Component({
  selector: 'virt-typed',
  template: '<span>{{ label() }}</span>',
})
export class VirtTypedCmp {
  label = signal('ok');
}
`,
        },
      ],
      [
        '/h6/tsx_in_ts.ts',
        {
          format: 'tsx',
          code: `import {Component, signal} from '@angular/core';

const banner = <aside className="tsx">banner</aside>;

@Component({
  selector: 'tsx-cmp',
  template: '<p>tsx</p>',
})
export class TsxInTsCmp {
  flag = signal(1);
  view = banner;
}
`,
        },
      ],
      [
        '/h6/jsx_in_js.js',
        {
          format: 'jsx',
          code: `import {Component, signal} from '@angular/core';

export const footer = <footer>ok</footer>;

@Component({
  selector: 'jsx-cmp',
  template: '<p>jsx</p>',
})
export class JsxInJsCmp {
  flag = signal(1);
}
`,
        },
      ],
      [
        '/h6/plain.js',
        {
          // Deliberately omit `format` to exercise `ModuleFormat::from_path` fallback for `idKind: 'path'`.
          code: `export const PLAIN = 42;\n`,
        },
      ],
    ]);

    const virtDtsCode = `import * as i0 from '@angular/core';
export declare class VirtDtsDir {
  static ɵdir: i0.ɵɵDirectiveDeclaration<VirtDtsDir, '[virtDtsDir]', never, {}, {}, never, never, true, never>;
}
`;

    const {host: tsFallbackHost} = createTsTestHost(new Map(), resolveFixtureNodeModules());
    const host: AnalyzerHost = {
      async resolve(requests) {
        const fallback = await tsFallbackHost.resolve(requests);
        return requests.map((r, idx): ResolveResult | null => {
          if (r.specifier === './card') {
            return {id: '/h6/card.ng', idKind: 'path', format: 'ts'};
          }
          if (r.specifier === 'virtual:ui-dts') {
            return {
              id: virtDtsId,
              idKind: 'virtual',
              format: 'dts',
              external: true,
              code: virtDtsCode,
            };
          }
          if (r.specifier === 'virtual:typed-cmp') {
            return {id: virtTsId, idKind: 'virtual', format: 'ts'};
          }
          return fallback[idx] as ResolveResult | null;
        });
      },
      async load(requests) {
        const fallback = await tsFallbackHost.load(requests);
        return requests.map((r, idx): LoadResult | null => {
          const entry = sources.get(r.id);
          if (entry !== undefined) {
            return entry.format !== undefined
              ? {code: entry.code, format: entry.format}
              : {code: entry.code};
          }
          return fallback[idx] as LoadResult | null;
        });
      },
    };

    // A host-backed engine refuses a WasmHostFs bridge (it has no filesystem to bridge), and
    // `createAnalyzer({host})` cannot take a `hostFs` either, which is what guarantees the compile
    // below never touches a host filesystem.
    expect(() => new wasmMod.WasmAnalyzer(JSON.stringify({}), spyHostFs, true)).toThrowMatching(
      (err: unknown) => String(err).includes(build.hostFsRejection),
    );
    expect(wasmFsCalls).toEqual([]);

    const analyzer = await createAnalyzer({
      host,
      wasmBinding: wasmSpec,
      entryPoints: ['/h6/app.ng', '/h6/tsx_in_ts.ts', '/h6/jsx_in_js.js', '/h6/plain.js'],
      optimize: true,
    });

    try {
      const compiler = new HybridCompiler(analyzer, {optimize: true, rootDir: '/h6'});
      const out = await compiler.compile();

      expect(compiler.getDiagnostics()).toEqual([]);

      // Custom `.ng` files and virtual `'ts'` module get `emitTypes === true` (`as []` on signal debugName).
      const cardJs = out.get('/h6/card.ng')!.magicString.toString();
      expect(cardJs).toContain('ɵɵdefineComponent');
      expect(cardJs).toContain('VirtDtsDir');
      expect(cardJs).toContain('VirtTypedCmp');
      expect(cardJs).toContain('as []');

      const virtTypedJs = out.get(virtTsId)!.magicString.toString();
      expect(virtTypedJs).toContain('ɵɵdefineComponent');
      expect(virtTypedJs).toContain('as []');

      // `.ts` file overridden by host to `format: 'tsx'` parses JSX cleanly and keeps `emitTypes === true`.
      const tsxJs = out.get('/h6/tsx_in_ts.ts')!.magicString.toString();
      expect(tsxJs).toContain('ɵɵdefineComponent');
      expect(tsxJs).toContain('as []');
      expect(tsxJs).toContain(': i0.ɵɵComponentDeclaration<');
      expect(tsxJs).not.toContain('/* @ts-ignore */');

      // `.js` file overridden by host to `format: 'jsx'` parses JSX cleanly and suppresses TS syntax.
      const jsxJs = out.get('/h6/jsx_in_js.js')!.magicString.toString();
      expect(jsxJs).toContain('ɵɵdefineComponent');
      expect(jsxJs).toContain('/* @ts-ignore */');
      expect(jsxJs).not.toContain('as []');

      expect(out.has('/h6/plain.js')).toBe(true);
    } finally {
      analyzer.close();
    }
  });

  it('rejects virtual and custom-extension module loads without format while standard paths fall back', async () => {
    const virtMissingId = '\0virtual:no-format';
    const customMissingId = '/h6/no-format.ng';
    const stdFallbackId = '/h6/fallback.mts';

    const {host: tsFallbackHost} = createTsTestHost(new Map(), resolveFixtureNodeModules());
    const host: AnalyzerHost = {
      resolve: (requests) => tsFallbackHost.resolve(requests),
      async load(requests) {
        const fallback = await tsFallbackHost.load(requests);
        return requests.map((r, idx): LoadResult | null => {
          if (r.id === virtMissingId || r.id === customMissingId || r.id === stdFallbackId) {
            return {
              code: `import {Component} from '@angular/core';
@Component({selector: 'x-cmp', template: ''})
export class XCmp {}
`,
            };
          }
          return fallback[idx] as LoadResult | null;
        });
      },
    };

    const analyzer = await createAnalyzer({
      host,
      wasmBinding: build.resolveBinding(),
      entryPoints: [stdFallbackId],
      optimize: true,
    });

    try {
      const virtMeta = await analyzer.getMetadataForFile({id: virtMissingId, idKind: 'virtual'});
      expect(virtMeta).toBeNull();

      const customMeta = await analyzer.getMetadataForFile(customMissingId);
      expect(customMeta).toBeNull();

      const stdMeta = await analyzer.getMetadataForFile(stdFallbackId);
      expect(stdMeta).not.toBeNull();
      expect(stdMeta?.format).toBe('ts');
      expect(stdMeta?.classes.map((c) => c.className)).toEqual(['XCmp']);
    } finally {
      analyzer.close();
    }
  });

  it('surfaces non-standard declarationFiles on chunks and clears latched load format on Changed', async () => {
    const virtDtsId = '\0virtual:lib-types';
    const dynamicNgId = '/h6/dynamic.ng';
    const appPath = '/h6/app.ts';
    const otherPath = '/h6/other.ts';

    let dynamicAsDts = true;
    const virtDtsCode = `import * as i0 from '@angular/core';
export declare class VirtLibDir {
  static ɵdir: i0.ɵɵDirectiveDeclaration<VirtLibDir, '[virtLib]', never, {}, {}, never, never, true, never>;
}
`;
    const appCode = `import {Component} from '@angular/core';
import {VirtLibDir} from 'virtual:lib-types';
import {DynamicItem} from './dynamic.ng';

export const REF = DynamicItem;

@Component({
  selector: 'app-root',
  imports: [VirtLibDir],
  template: '<div virtLib></div>',
})
export class AppCmp {}
`;
    const otherCode = `import {Component} from '@angular/core';
@Component({selector: 'other-cmp', template: '<p>other</p>'})
export class OtherCmp {}
`;

    const {host: tsFallbackHost} = createTsTestHost(new Map(), resolveFixtureNodeModules());
    const host: AnalyzerHost = {
      async resolve(requests) {
        const fallback = await tsFallbackHost.resolve(requests);
        return requests.map((r, idx): ResolveResult | null => {
          if (r.specifier === 'virtual:lib-types') {
            return {
              id: virtDtsId,
              idKind: 'virtual',
              format: 'dts',
              external: true,
              code: virtDtsCode,
            };
          }
          if (r.specifier === './dynamic.ng') {
            return {id: dynamicNgId, idKind: 'path', format: 'ts'};
          }
          return fallback[idx] as ResolveResult | null;
        });
      },
      async load(requests) {
        const fallback = await tsFallbackHost.load(requests);
        return requests.map((r, idx): LoadResult | null => {
          if (r.id === appPath) {
            return {code: appCode, format: 'ts'};
          }
          if (r.id === otherPath) {
            return {code: otherCode, format: 'ts'};
          }
          if (r.id === dynamicNgId) {
            return dynamicAsDts
              ? {code: 'export declare class DynamicItem {}', format: 'dts'}
              : {
                  // No `format` on load: relies on `ResolveResult.format: 'ts'` after the
                  // previously latched `LoadResult.format: 'dts'` is cleared on `Changed`.
                  code: `import {Component} from '@angular/core';
@Component({selector: 'dyn-item', template: '<span>live</span>'})
export class DynamicItem {}
`,
                };
          }
          return fallback[idx] as LoadResult | null;
        });
      },
    };

    const analyzer = await createAnalyzer({
      host,
      wasmBinding: build.resolveBinding(),
      entryPoints: [appPath, otherPath],
      optimize: true,
    });

    try {
      const seenDeclarationFiles: string[] = [];
      for await (const chunk of analyzer.analyzeOptimized()) {
        if (chunk.declarationFiles) {
          seenDeclarationFiles.push(...chunk.declarationFiles);
        }
      }
      expect(seenDeclarationFiles).toContain(virtDtsId);
      expect(seenDeclarationFiles).toContain(dynamicNgId);
      expect(seenDeclarationFiles.some((p) => p.endsWith('.d.ts'))).toBe(false);

      const compiler = new HybridCompiler(analyzer, {
        optimize: true,
        incremental: true,
        rootDir: '/h6',
      });
      const initial = await compiler.compile();
      expect(initial.has(appPath)).toBe(true);
      expect(initial.has(otherPath)).toBe(true);
      expect(initial.has(dynamicNgId)).toBe(false);

      compiler.incremental.recordSuccessfulEmit(initial.keys());
      expect(compiler.incremental.createEmitFilter()(otherPath)).toBe(false);

      // Invalidating the virtual `.d.ts` file without supplying `format` must still trigger a full
      // incremental baseline reset because `chunk.declarationFiles` recorded it in `knownFormats`.
      await compiler.invalidateFiles([
        {filePath: virtDtsId, updateType: FileUpdateType.Changed, idKind: 'virtual'},
      ]);
      expect(compiler.incremental.createEmitFilter()(otherPath)).toBe(true);

      // Transitioning a declaration module from `'dts'` -> `'ts'` via `updateFileContent` must also
      // reset the incremental baseline rather than letting the new `'ts'` format mask the change.
      compiler.incremental.recordSuccessfulEmit(initial.keys());
      expect(compiler.incremental.createEmitFilter()(otherPath)).toBe(false);
      await compiler.updateFileContent([
        {
          filePath: dynamicNgId,
          content: 'export class DynamicItem {}\n',
          format: 'ts',
        },
      ]);
      expect(compiler.incremental.createEmitFilter()(otherPath)).toBe(true);

      // Switching `dynamic.ng` from a load-overridden `'dts'` to a format-less load falls back to
      // its resolved `'ts'` format once `Changed` clears the latched content format.
      await compiler.updateFileContent([
        {
          filePath: dynamicNgId,
          content: 'export declare class DynamicItem {}\n',
          format: 'dts',
        },
      ]);
      dynamicAsDts = false;
      await compiler.invalidateFiles([{filePath: dynamicNgId, updateType: FileUpdateType.Changed}]);
      const updated = await compiler.compile();
      expect(updated.has(dynamicNgId)).toBe(true);
      expect(updated.get(dynamicNgId)!.magicString.toString()).toContain('ɵɵdefineComponent');
    } finally {
      analyzer.close();
    }
  });

  it('compiles templateUrl, styleUrls, and template <link rel="stylesheet"> via resolveResource with virtual IDs, inline code, and incremental recovery', async () => {
    const appPath = '/h7/app.ts';
    const tplId = '\0virtual:AppTpl';
    const inlineCssId = '\0virtual:InlineCss';
    const missingCssId = '/h7/missing.css';
    const linkedVirtualCssId = '\0virtual:LinkedCss';
    const linkedPathCssId = '/h7/linked-path.css';

    const appSource = `import {Component} from '@angular/core';
@Component({
  selector: 'h7-app',
  templateUrl: 'virtual:app.html',
  styleUrls: ['./missing.css', 'virtual:inline.css'],
})
export class H7App {}
`;

    let missingCreated = false;
    let tplText =
      '<link rel="stylesheet" href="./linked-virtual.css">' +
      '<link rel="stylesheet" href="./linked-path.css">' +
      '<p>hello-v1</p>';
    let linkedVirtualCss = '.linked-v1 { color: red; }';
    const resourceLoadCalls: Array<{id: string; kind: string; external: boolean}> = [];
    const resolveResourceCalls: Array<{containingFile: string; url: string; kind: string}> = [];

    const {host: tsFallbackHost} = createTsTestHost(
      new Map([[appPath, appSource]]),
      resolveFixtureNodeModules(),
    );
    const host: AnalyzerHost = {
      resolve: (requests) => tsFallbackHost.resolve(requests),
      async resolveResource(requests) {
        for (const r of requests) {
          resolveResourceCalls.push({containingFile: r.containingFile, url: r.url, kind: r.kind});
        }
        return requests.map((r) => {
          if (r.url === 'virtual:app.html' && r.kind === 'template') {
            return {id: tplId, idKind: 'virtual'};
          }
          if (r.url === 'virtual:inline.css' && r.kind === 'style') {
            return {id: inlineCssId, idKind: 'virtual', code: '.inline { display: block; }'};
          }
          if (r.url === './missing.css' && r.kind === 'style') {
            return missingCreated ? {id: missingCssId, idKind: 'path'} : null;
          }
          if (r.url === './linked-virtual.css' && r.kind === 'style') {
            return {id: linkedVirtualCssId, idKind: 'virtual'};
          }
          if (r.url === './linked-path.css' && r.kind === 'style') {
            return {id: linkedPathCssId, idKind: 'path', code: '.path-link { margin: 1px; }'};
          }
          return null;
        });
      },
      async load(requests) {
        const fallback = await tsFallbackHost.load(requests);
        return requests.map((r, idx): LoadResult | null => {
          if (r.kind !== 'module') {
            resourceLoadCalls.push({id: r.id, kind: r.kind, external: r.external});
          }
          if (r.id === tplId) {
            return {code: tplText};
          }
          if (r.id === missingCssId && missingCreated) {
            return {code: '.created-css { color: green; }'};
          }
          if (r.id === linkedVirtualCssId) {
            return {code: linkedVirtualCss};
          }
          return fallback[idx] as LoadResult | null;
        });
      },
    };

    const analyzer = await createAnalyzer({
      host,
      wasmBinding: build.resolveBinding(),
      entryPoints: [appPath],
      optimize: true,
    });

    try {
      const compiler = new HybridCompiler(analyzer, {
        optimize: true,
        rootDir: '/h7',
        enableTemplateSourceLocations: true,
      });
      const out1 = await compiler.compile();

      // Missing `./missing.css` emits NG2008 (2008); everything else compiles.
      expect(compiler.getDiagnostics().some((d) => d.code === 2008)).toBe(true);
      const js1 = out1.get(appPath)!.magicString.toString();
      expect(js1).toContain('hello-v1');
      expect(js1).toContain("ɵɵattachSourceLocations('\\0virtual:AppTpl'");
      expect(js1).toContain('.inline');
      expect(js1).toContain('.linked-v1');
      expect(js1).toContain('.path-link');

      // Inline-code resources never hit `host.load`, and all resource loads pass `external: false`.
      expect(resourceLoadCalls.some((c) => c.id === inlineCssId)).toBe(false);
      expect(resourceLoadCalls.some((c) => c.id === linkedPathCssId)).toBe(false);
      expect(resourceLoadCalls.every((c) => c.external === false)).toBe(true);
      expect(resolveResourceCalls.some((c) => c.url === './linked-virtual.css')).toBe(true);

      // Virtual template reverse lookup is exact (case-sensitive).
      expect(
        await compiler.getTsFileForTemplate({id: '\0virtual:apptpl', idKind: 'virtual'}),
      ).toBeNull();
      const usage = await compiler.getTsFileForTemplate({id: tplId, idKind: 'virtual'});
      expect(usage?.tsFilePath).toBe(appPath);

      // Creating `./missing.css` clears NG2008 via UNRESOLVED_IMPORTS_FILE_ID invalidation.
      missingCreated = true;
      await compiler.invalidateFiles([
        {filePath: missingCssId, updateType: FileUpdateType.Created},
      ]);
      const out2 = await compiler.compile();
      expect(compiler.getDiagnostics()).toEqual([]);
      expect(out2.get(appPath)!.magicString.toString()).toContain('.created-css');

      // Updating the virtual linked stylesheet (even without explicit idKind) invalidates cached output.
      linkedVirtualCss = '.linked-v2 { color: blue; }';
      await compiler.invalidateFiles([
        {filePath: linkedVirtualCssId, updateType: FileUpdateType.Changed},
      ]);
      const out3 = await compiler.compile();
      const js3 = out3.get(appPath)!.magicString.toString();
      expect(js3).toContain('.linked-v2');
      expect(js3).not.toContain('.linked-v1');

      // Updating the virtual template via overlay invalidates and recompiles the owner component.
      tplText = '<p>hello-v2</p>';
      await compiler.updateFileContent([{filePath: tplId, content: '<p>hello-v2-overlay</p>'}]);
      const out4 = await compiler.compile();
      expect(out4.get(appPath)!.magicString.toString()).toContain('hello-v2-overlay');
    } finally {
      analyzer.close();
    }
  });

  it('falls back to AnalyzerHost.resolve for resources and <link rel="stylesheet"> when resolveResource is omitted', async () => {
    const appPath = '/h7fb/app.ts';
    const tplPath = '/h7fb/app.html';
    const pkgStyleId = '\0pkg:theme.css';
    const linkedPath = '/h7fb/extra.css';

    const appSource = `import {Component} from '@angular/core';
@Component({
  selector: 'h7-fb',
  templateUrl: 'app.html',
  styleUrls: ['pkg-theme/base.css'],
})
export class H7Fb {}
`;

    const {host: tsFallbackHost} = createTsTestHost(
      new Map([[appPath, appSource]]),
      resolveFixtureNodeModules(),
    );
    const host: AnalyzerHost = {
      async resolve(requests) {
        const fallback = await tsFallbackHost.resolve(requests);
        return requests.map((r, idx): ResolveResult | null => {
          if (r.specifier === './app.html') {
            return {id: tplPath, idKind: 'path'};
          }
          if (r.specifier === 'pkg-theme/base.css') {
            return {id: pkgStyleId, idKind: 'virtual', code: '.pkg-base { font-weight: bold; }'};
          }
          if (r.specifier === './extra.css') {
            return {id: linkedPath, idKind: 'path'};
          }
          return fallback[idx] as ResolveResult | null;
        });
      },
      async load(requests) {
        const fallback = await tsFallbackHost.load(requests);
        return requests.map((r, idx): LoadResult | null => {
          if (r.id === tplPath) {
            return {code: '<link rel="stylesheet" href="extra.css"><p>fb-tpl</p>'};
          }
          if (r.id === linkedPath) {
            return {code: '.extra-link { padding: 2px; }'};
          }
          return fallback[idx] as LoadResult | null;
        });
      },
    };

    const analyzer = await createAnalyzer({
      host,
      wasmBinding: build.resolveBinding(),
      entryPoints: [appPath],
      optimize: true,
    });

    try {
      const compiler = new HybridCompiler(analyzer, {optimize: true, rootDir: '/h7fb'});
      const out = await compiler.compile();
      expect(compiler.getDiagnostics()).toEqual([]);
      const js = out.get(appPath)!.magicString.toString();
      expect(js).toContain('fb-tpl');
      expect(js).toContain('.pkg-base');
      expect(js).toContain('.extra-link');
    } finally {
      analyzer.close();
    }
  });

  for (const optimize of [true, false]) {
    it(`recovers unresolved <link rel="stylesheet"> resources across incremental builds (optimize=${optimize})`, async () => {
      const appPath = '/h7linkrec/app.ts';
      const virtCssId = '\0virtual:linked.css';
      const pathCss = '/h7linkrec/path-linked.css';

      const appSource = `import {Component} from '@angular/core';
@Component({
  selector: 'h7-link-rec',
  template: '<link rel="stylesheet" href="./virt-linked.css"><link rel="stylesheet" href="./path-linked.css"><p>ok</p>',
})
export class H7LinkRec {}
`;

      let virtExists = false;
      let pathExists = true;
      let pathCssText = '.path-v1 { color: red; }';
      let virtCssText = '.virt-v1 { color: blue; }';

      const {host: tsFallbackHost} = createTsTestHost(
        new Map([[appPath, appSource]]),
        resolveFixtureNodeModules(),
      );
      const host: AnalyzerHost = {
        resolve: (reqs) => tsFallbackHost.resolve(reqs),
        async resolveResource(reqs) {
          return reqs.map((req) => {
            if (req.url === './virt-linked.css') {
              return virtExists ? {id: virtCssId, idKind: 'virtual'} : null;
            }
            if (req.url === './path-linked.css') {
              return pathExists ? {id: pathCss, idKind: 'path'} : null;
            }
            return null;
          });
        },
        async load(reqs) {
          const fallback = await tsFallbackHost.load(reqs);
          return reqs.map((req, idx) => {
            if (req.id === virtCssId) {
              return virtExists ? {code: virtCssText} : null;
            }
            if (req.id === pathCss) {
              return pathExists ? {code: pathCssText} : null;
            }
            return fallback[idx] ?? null;
          });
        },
      };

      const analyzer = await createAnalyzer({
        host,
        wasmBinding: build.resolveBinding(),
        entryPoints: [appPath],
        optimize,
      });

      try {
        const compiler = new HybridCompiler(analyzer, {
          optimize,
          incremental: true,
          rootDir: '/h7linkrec',
        });

        // Build 1: virtual <link> is missing -> NG2008; path <link> resolves and emits CSS.
        const out1 = await compiler.compile();
        expect(compiler.getDiagnostics().map((d) => d.code)).toEqual([2008]);
        const js1 = out1.get(appPath)!.magicString.toString();
        expect(js1).toContain('.path-v1');
        expect(js1).not.toContain('.virt-v1');

        // Build 2: create the virtual <link> via updateFileContent with idKind: 'virtual'.
        // NG2008 must clear and the virtual CSS must be emitted.
        virtExists = true;
        await compiler.updateFileContent([
          {filePath: virtCssId, content: virtCssText, idKind: 'virtual'},
        ]);
        const out2 = await compiler.compile();
        expect(compiler.getDiagnostics()).toEqual([]);
        const js2 = out2.get(appPath)!.magicString.toString();
        expect(js2).toContain('.virt-v1');
        expect(js2).toContain('.path-v1');

        // Build 3: delete the path <link> stylesheet -> NG2008 returns, CSS dropped.
        pathExists = false;
        await compiler.invalidateFiles([
          {filePath: pathCss, updateType: FileUpdateType.Deleted, idKind: 'path'},
        ]);
        const out3 = await compiler.compile();
        expect(compiler.getDiagnostics().map((d) => d.code)).toEqual([2008]);
        const js3 = out3.get(appPath)!.magicString.toString();
        expect(js3).toContain('.virt-v1');
        expect(js3).not.toContain('.path-v1');

        // Build 4: re-create the path <link> stylesheet -> NG2008 must clear and CSS return,
        // even though pathCss is already in knownResources.
        pathExists = true;
        pathCssText = '.path-v2 { color: green; }';
        await compiler.invalidateFiles([
          {filePath: pathCss, updateType: FileUpdateType.Created, idKind: 'path'},
        ]);
        const out4 = await compiler.compile();
        expect(compiler.getDiagnostics()).toEqual([]);
        const js4 = out4.get(appPath)!.magicString.toString();
        expect(js4).toContain('.virt-v1');
        expect(js4).toContain('.path-v2');
      } finally {
        analyzer.close();
      }
    });

    it(`reports HOST_ERROR_CODE for host resolve, load, missing format, resource, and link failures and recovers (optimize=${optimize})`, async () => {
      const appPath = '/h8e2e/app.ts';
      const entryErrPath = '/h8e2e/broken-entry.ts';
      const extDtsPath = '/h8e2e/nm/ext-lib/index.d.ts';
      const depPath = '/h8e2e/dep.ts';
      const tplPath = '/h8e2e/app.html';
      const styleErrPath = '/h8e2e/err.css';
      const linkErrPath = '/h8e2e/link-err.css';
      const virtNoFmtId = 'virtual:h8-no-fmt';

      const appSource = `
import {Component} from '@angular/core';
import {DepVal} from './dep';
import {ExtDir} from '@pkg/ext-lib';
import {VirtVal} from 'virtual:h8-no-fmt';

@Component({
  selector: 'h8-e2e',
  templateUrl: './app.html',
  styleUrls: ['./err.css', './missing.css'],
  imports: [ExtDir],
})
export class H8App {
  v = DepVal + VirtVal;
}
`;

      let failDepResolve = true;
      let failEntryLoad = true;
      let failExtDtsLoad = true;
      let omitVirtFormat = true;
      let failTemplateResolve = true;
      let failStyleLoad = true;
      let failLinkLoad = true;
      let missingStyleExists = false;

      const {host: tsFallbackHost} = createTsTestHost(
        new Map([[appPath, appSource]]),
        resolveFixtureNodeModules(),
      );

      const host: AnalyzerHost = {
        async resolve(reqs) {
          const fallback = await tsFallbackHost.resolve(reqs);
          return reqs.map((req, idx) => {
            if (req.specifier === './dep') {
              return failDepResolve
                ? {error: 'dep resolve boom'}
                : {id: depPath, idKind: 'path', external: false, format: 'ts'};
            }
            if (req.specifier === '@pkg/ext-lib') {
              return {id: extDtsPath, idKind: 'path', external: true, format: 'dts'};
            }
            if (req.specifier === virtNoFmtId) {
              return {id: virtNoFmtId, idKind: 'virtual', external: false};
            }
            return fallback[idx] ?? null;
          });
        },
        async resolveResource(reqs) {
          return reqs.map((req) => {
            if (req.url === './app.html') {
              return failTemplateResolve
                ? {error: 'template resolve boom'}
                : {id: tplPath, idKind: 'path'};
            }
            if (req.url === './err.css') {
              return {id: styleErrPath, idKind: 'path'};
            }
            if (req.url === './link-err.css') {
              return {id: linkErrPath, idKind: 'path'};
            }
            if (req.url === './missing.css') {
              return missingStyleExists ? {id: '/h8e2e/missing.css', idKind: 'path'} : null;
            }
            return null;
          });
        },
        async load(reqs) {
          const fallback = await tsFallbackHost.load(reqs);
          return reqs.map((req, idx) => {
            if (req.id === entryErrPath) {
              return failEntryLoad
                ? {error: 'entry load boom'}
                : {code: 'export const OK = 1;\n', format: 'ts'};
            }
            if (req.id === depPath) {
              return {code: 'export const DepVal = 1;\n', format: 'ts'};
            }
            if (req.id === extDtsPath) {
              return failExtDtsLoad
                ? {error: 'ext dts load boom'}
                : {
                    code: `import * as i0 from '@angular/core';
export declare class ExtDir {
  static ɵdir: i0.ɵɵDirectiveDeclaration<ExtDir, '[extDir]', never, {}, {}, never, never, true, never>;
}
`,
                    format: 'dts',
                  };
            }
            if (req.id === virtNoFmtId) {
              return omitVirtFormat
                ? {code: 'export const VirtVal = 2;\n'}
                : {code: 'export const VirtVal = 2;\n', format: 'ts'};
            }
            if (req.id === tplPath) {
              return {code: '<link rel="stylesheet" href="./link-err.css"><p extDir>hi</p>'};
            }
            if (req.id === styleErrPath) {
              return failStyleLoad ? {error: 'style load boom'} : {code: 'p { color: red; }'};
            }
            if (req.id === linkErrPath) {
              return failLinkLoad ? {error: 'link load boom'} : {code: 'p { color: green; }'};
            }
            if (req.id === '/h8e2e/missing.css') {
              return missingStyleExists ? {code: 'p { margin: 0; }'} : null;
            }
            return fallback[idx] ?? null;
          });
        },
      };

      const analyzer = await createAnalyzer({
        host,
        wasmBinding: resolveWasmBinding(),
        entryPoints: [appPath, entryErrPath],
        optimize,
      });

      try {
        const compiler = new HybridCompiler(analyzer, {
          optimize,
          incremental: true,
          rootDir: '/h8e2e',
        });

        // Build 1: failing entry, resolve error, missing virtual format, template resolve error,
        // style load error, missing style (NG2008), and (in optimize mode) external dts load error.
        const out1 = await compiler.compile();
        expect(out1.has(entryErrPath)).toBe(false);
        const diags1 = compiler.getDiagnostics();
        const hostDiags1 = diags1.filter((d) => d.code === HOST_ERROR_CODE);
        const ng2008Diags1 = diags1.filter((d) => d.code === 2008);

        expect(
          hostDiags1.some(
            (d) =>
              d.filePath === entryErrPath &&
              d.span === undefined &&
              d.messageText.includes('entry load boom'),
          ),
        ).toBe(true);
        expect(
          hostDiags1.some(
            (d) =>
              d.filePath === appPath &&
              d.span !== undefined &&
              appSource.slice(d.span.start, d.span.end) === "'./dep'" &&
              d.messageText.includes('dep resolve boom'),
          ),
        ).toBe(true);
        expect(
          hostDiags1.some(
            (d) =>
              d.filePath === appPath &&
              d.span !== undefined &&
              appSource.slice(d.span.start, d.span.end) === "'virtual:h8-no-fmt'" &&
              d.messageText.includes('module format is required'),
          ),
        ).toBe(true);
        expect(
          hostDiags1.some(
            (d) =>
              d.filePath === appPath &&
              d.span !== undefined &&
              d.messageText.includes('template resolve boom'),
          ),
        ).toBe(true);
        expect(
          hostDiags1.some(
            (d) =>
              d.filePath === appPath &&
              d.span !== undefined &&
              d.messageText.includes('style load boom'),
          ),
        ).toBe(true);
        if (optimize) {
          expect(
            hostDiags1.some(
              (d) =>
                d.filePath === appPath &&
                d.span !== undefined &&
                appSource.slice(d.span.start, d.span.end) === "'@pkg/ext-lib'" &&
                d.messageText.includes('ext dts load boom'),
            ),
          ).toBe(true);
        }
        expect(ng2008Diags1.length).toBe(1);
        expect(ng2008Diags1[0].messageText).toContain('./missing.css');

        // Build 2: fix templateUrl so <link rel="stylesheet" href="./link-err.css"> runs and fails
        // with HOST_ERROR_CODE instead of NG2008.
        failTemplateResolve = false;
        await compiler.invalidateFiles([
          {filePath: tplPath, updateType: FileUpdateType.Created, idKind: 'path'},
        ]);
        await compiler.compile();
        const diags2 = compiler.getDiagnostics();
        expect(
          diags2.some(
            (d) =>
              d.code === HOST_ERROR_CODE &&
              d.filePath === appPath &&
              d.messageText.includes('link load boom'),
          ),
        ).toBe(true);
        expect(diags2.filter((d) => d.code === 2008).length).toBe(1);

        // Build 3: fix all remaining host errors and verify clean recovery.
        failDepResolve = false;
        failEntryLoad = false;
        failExtDtsLoad = false;
        omitVirtFormat = false;
        failStyleLoad = false;
        failLinkLoad = false;
        missingStyleExists = true;
        await compiler.invalidateFiles([
          {filePath: entryErrPath, updateType: FileUpdateType.Changed, idKind: 'path'},
          {filePath: extDtsPath, updateType: FileUpdateType.Changed, idKind: 'path'},
          {filePath: virtNoFmtId, updateType: FileUpdateType.Changed, idKind: 'virtual'},
          {filePath: styleErrPath, updateType: FileUpdateType.Changed, idKind: 'path'},
          {filePath: linkErrPath, updateType: FileUpdateType.Changed, idKind: 'path'},
          {filePath: '/h8e2e/missing.css', updateType: FileUpdateType.Created, idKind: 'path'},
        ]);
        const out3 = await compiler.compile();
        expect(compiler.getDiagnostics()).toEqual([]);
        expect(out3.has(entryErrPath)).toBe(true);
        const appJs = out3.get(appPath)!.magicString.toString();
        expect(appJs).toContain('color: green');
        expect(appJs).toContain('color: red');
      } finally {
        analyzer.close();
      }
    });

    it(`turns a rejected host batch into HOST_ERROR_CODE diagnostics and recovers on retry (optimize=${optimize})`, async () => {
      const appPath = '/h8throw/app.ts';
      const appSource = `
import {Component} from '@angular/core';
import {Helper} from './helper';

@Component({selector: 'h8-throw', template: '<p>ok</p>'})
export class H8Throw {
  h = Helper;
}
`;
      let throwResolve = true;
      const {host: tsFallbackHost} = createTsTestHost(
        new Map([
          [appPath, appSource],
          ['/h8throw/helper.ts', 'export const Helper = 1;\n'],
        ]),
        resolveFixtureNodeModules(),
      );

      const host: AnalyzerHost = {
        async resolve(reqs) {
          if (throwResolve) {
            throw new Error('batch resolve crashed');
          }
          return tsFallbackHost.resolve(reqs);
        },
        load: (reqs) => tsFallbackHost.load(reqs),
      };

      const analyzer = await createAnalyzer({
        host,
        wasmBinding: resolveWasmBinding(),
        entryPoints: [appPath],
        optimize,
      });

      try {
        const compiler = new HybridCompiler(analyzer, {
          optimize,
          incremental: true,
          rootDir: '/h8throw',
        });

        await compiler.compile();
        const diags1 = compiler.getDiagnostics();
        const hostDiags = diags1.filter((d) => d.code === HOST_ERROR_CODE);
        expect(hostDiags.length).toBeGreaterThanOrEqual(1);
        expect(hostDiags.every((d) => d.messageText.includes('batch resolve crashed'))).toBe(true);

        throwResolve = false;
        await compiler.clearResolutionCache();
        await compiler.compile();
        expect(compiler.getDiagnostics()).toEqual([]);
      } finally {
        analyzer.close();
      }
    });

    it(`surfaces non-entrypoint local .ts dep load errors, clears incremental state on rebuild load failure, and recovers (optimize=${optimize})`, async () => {
      const appPath = '/h8dep/app.ts';
      const depPath = '/h8dep/dep.ts';
      const appSource = `
import {Component} from '@angular/core';
import {DepVal} from './dep';

@Component({
  selector: 'h8-dep-app',
  template: '<p>hi</p>',
})
export class H8DepApp {
  v = DepVal;
}
`;
      let failDepLoad = true;
      let failAppLoad = false;

      const {host: tsFallbackHost} = createTsTestHost(
        new Map([[appPath, appSource]]),
        resolveFixtureNodeModules(),
      );

      const host: AnalyzerHost = {
        async resolve(reqs) {
          const fallback = await tsFallbackHost.resolve(reqs);
          return reqs.map((req, idx) => {
            if (req.specifier === './dep') {
              return {id: depPath, idKind: 'path', external: false, format: 'ts'};
            }
            return fallback[idx] ?? null;
          });
        },
        async load(reqs) {
          const fallback = await tsFallbackHost.load(reqs);
          return reqs.map((req, idx) => {
            if (req.id === depPath) {
              return failDepLoad
                ? {error: 'dep load boom'}
                : {code: 'export const DepVal = 1;\n', format: 'ts'};
            }
            if (req.id === appPath) {
              return failAppLoad ? {error: 'app load boom'} : {code: appSource, format: 'ts'};
            }
            return fallback[idx] ?? null;
          });
        },
      };

      const analyzer = await createAnalyzer({
        host,
        wasmBinding: resolveWasmBinding(),
        entryPoints: [appPath],
        optimize,
      });

      try {
        const compiler = new HybridCompiler(analyzer, {
          optimize,
          incremental: true,
          rootDir: '/h8dep',
        });

        // Build 1: non-entrypoint local .ts dep fails to load -> diagnostic on depPath only,
        // depPath skipped from emit, appPath compiles cleanly.
        const out1 = await compiler.compile();
        expect(out1.has(appPath)).toBe(true);
        expect(out1.has(depPath)).toBe(false);
        const diags1 = compiler.getDiagnostics();
        expect(diags1.length).toBe(1);
        expect(diags1[0].code).toBe(HOST_ERROR_CODE);
        expect(diags1[0].filePath).toBe(depPath);
        expect(diags1[0].span).toBeUndefined();
        expect(diags1[0].messageText).toContain('dep load boom');
        compiler.recordSuccessfulEmit(out1.keys());

        // Build 2: depPath recovers -> both appPath and depPath compile cleanly.
        failDepLoad = false;
        await compiler.invalidateFiles([
          {filePath: depPath, updateType: FileUpdateType.Changed, idKind: 'path'},
        ]);
        const out2 = await compiler.compile();
        expect(compiler.getDiagnostics()).toEqual([]);
        expect(out2.has(appPath)).toBe(true);
        expect(out2.has(depPath)).toBe(true);
        compiler.recordSuccessfulEmit(out2.keys());

        // Build 3: previously compiled appPath now fails to load -> omitted from emit,
        // HOST_ERROR_CODE reported, and its incremental baseline semantics are cleared.
        failAppLoad = true;
        await compiler.invalidateFiles([
          {filePath: appPath, updateType: FileUpdateType.Changed, idKind: 'path'},
        ]);
        const out3 = await compiler.compile();
        expect(out3.has(appPath)).toBe(false);
        const diags3 = compiler.getDiagnostics();
        expect(diags3.length).toBe(1);
        expect(diags3[0].code).toBe(HOST_ERROR_CODE);
        expect(diags3[0].filePath).toBe(appPath);
        expect(diags3[0].span).toBeUndefined();
        expect(diags3[0].messageText).toContain('app load boom');
        compiler.recordSuccessfulEmit(out3.keys());

        // Invalidating depPath while appPath is in a failed-load state must not mark appPath for
        // re-emit based on stale pre-failure dependencies.
        await compiler.invalidateFiles([
          {filePath: depPath, updateType: FileUpdateType.Changed, idKind: 'path'},
        ]);
        expect(compiler.createEmitFilter()(appPath)).toBe(false);

        // Build 4: appPath recovers to its original content -> both files compile cleanly and
        // appPath is marked for re-emit.
        failAppLoad = false;
        await compiler.invalidateFiles([
          {filePath: appPath, updateType: FileUpdateType.Changed, idKind: 'path'},
        ]);
        const out4 = await compiler.compile();
        expect(compiler.getDiagnostics()).toEqual([]);
        expect(out4.has(appPath)).toBe(true);
        expect(out4.has(depPath)).toBe(true);
        expect(compiler.createEmitFilter()(appPath)).toBe(true);
      } finally {
        analyzer.close();
      }
    });

    it(`reports HOST_ERROR_CODE for <link> resolveResource and empty-string errors, skips empty externalRuntimeStyles, and recovers (optimize=${optimize})`, async () => {
      const appPath = '/h8link/app.ts';
      const resolveErrCss = '/h8link/resolve-err.css';
      const emptyErrCss = '/h8link/empty-err.css';
      const decErrCss = '/h8link/dec-err.css';
      const appSource = `
import {Component} from '@angular/core';

@Component({
  selector: 'h8-link-err',
  template: '<link rel="stylesheet" href="./resolve-err.css"><link rel="stylesheet" href="./empty-err.css"><p>ok</p>',
  styleUrls: ['./dec-err.css'],
})
export class H8LinkErr {}
`;
      let failAll = true;

      const {host: tsFallbackHost} = createTsTestHost(
        new Map([[appPath, appSource]]),
        resolveFixtureNodeModules(),
      );

      const host: AnalyzerHost = {
        resolve: (reqs) => tsFallbackHost.resolve(reqs),
        async resolveResource(reqs) {
          return reqs.map((req) => {
            if (req.url === './resolve-err.css') {
              return failAll ? {error: 'link resolve boom'} : {id: resolveErrCss, idKind: 'path'};
            }
            if (req.url === './empty-err.css') {
              return {id: emptyErrCss, idKind: 'path'};
            }
            if (req.url === './dec-err.css') {
              return failAll
                ? {error: 'decorator style resolve boom'}
                : {id: decErrCss, idKind: 'path'};
            }
            return null;
          });
        },
        async load(reqs) {
          const fallback = await tsFallbackHost.load(reqs);
          return reqs.map((req, idx) => {
            if (req.id === resolveErrCss) {
              return {code: '.resolved { color: blue; }'};
            }
            if (req.id === emptyErrCss) {
              return failAll ? {error: ''} : {code: '.empty { color: orange; }'};
            }
            if (req.id === decErrCss) {
              return {code: '.dec { color: purple; }'};
            }
            return fallback[idx] ?? null;
          });
        },
      };

      const analyzer = await createAnalyzer({
        host,
        wasmBinding: resolveWasmBinding(),
        entryPoints: [appPath],
        optimize,
      });

      try {
        // Under externalRuntimeStyles, resolved stylesheet links are still emitted (matching
        // ngtsc, which resolves them without loading), while unresolved stylesheets are omitted
        // without emitting empty URLs.
        const extCompiler = new HybridCompiler(analyzer, {
          optimize,
          externalRuntimeStyles: true,
          incremental: false,
          rootDir: '/h8link',
        });
        const extOut = await extCompiler.compile();
        const extJs = extOut.get(appPath)!.magicString.toString();
        expect(extJs).toMatch(
          /ɵɵExternalStylesFeature\(\s*\[\s*['"]\/h8link\/empty-err\.css['"]\s*\]\s*\)/,
        );
        expect(extCompiler.getDiagnostics().filter((d) => d.code === 2008)).toEqual([]);
        expect(extCompiler.getDiagnostics().filter((d) => d.code === HOST_ERROR_CODE).length).toBe(
          2,
        );

        // Normal mode reports resolve, empty-string load, and decorator resolve host errors
        // without NG2008, and recovers cleanly on incremental rebuild.
        const compiler = new HybridCompiler(analyzer, {
          optimize,
          incremental: true,
          rootDir: '/h8link',
        });
        await compiler.compile();
        const diags1 = compiler.getDiagnostics();
        expect(diags1.filter((d) => d.code === 2008)).toEqual([]);
        const hostDiags1 = diags1.filter((d) => d.code === HOST_ERROR_CODE);
        expect(hostDiags1.length).toBe(3);
        expect(
          hostDiags1.some(
            (d) =>
              d.messageText ===
              "Failed to resolve stylesheet './resolve-err.css': link resolve boom",
          ),
        ).toBe(true);
        expect(
          hostDiags1.some((d) => d.messageText === "Failed to load stylesheet './empty-err.css': "),
        ).toBe(true);
        expect(
          hostDiags1.some(
            (d) =>
              d.messageText ===
              "Failed to resolve stylesheet './dec-err.css': decorator style resolve boom",
          ),
        ).toBe(true);

        failAll = false;
        await compiler.invalidateFiles([
          {filePath: decErrCss, updateType: FileUpdateType.Created, idKind: 'path'},
          {filePath: emptyErrCss, updateType: FileUpdateType.Changed, idKind: 'path'},
        ]);
        const out2 = await compiler.compile();
        expect(compiler.getDiagnostics()).toEqual([]);
        const js2 = out2.get(appPath)!.magicString.toString();
        expect(js2).toContain('.resolved');
        expect(js2).toContain('.empty');
        expect(js2).toContain('.dec');
      } finally {
        analyzer.close();
      }
    });
  }
}

for (const build of HOST_CAPABLE_BUILDS) {
  describe(`AnalyzerHost end-to-end compilation and parity (${build.name})`, () => {
    defineAnalyzerHostSpecs(build);
  });
}

describe('host-only WebAssembly build (without default-fs-host)', () => {
  it('reports whether the build has a filesystem host through supports_default_fs_host', () => {
    const req = createRequire(import.meta.url);
    const supportsDefaultFsHost = (binding: string): boolean =>
      (req(binding) as {supports_default_fs_host: () => boolean}).supports_default_fs_host();

    expect(supportsDefaultFsHost(resolveWasmBinding())).toBe(true);
    expect(supportsDefaultFsHost(resolveHostOnlyWasmBinding())).toBe(false);
  });

  it('is skipped by the loader without a host, before an engine instance is constructed', async () => {
    // Stands in for a host-only build, counting the engine instances the loader constructs.
    const req = createRequire(import.meta.url);
    const dir = fsSync.mkdtempSync(
      path.join(process.env['TEST_TMPDIR'] || os.tmpdir(), 'ngp-host-only-wasm-'),
    );
    const hostOnlyBinding = path.join(dir, 'ng_analyze_wasm_host_only.cjs');
    fsSync.writeFileSync(
      hostOnlyBinding,
      [
        'exports.probed = 0;',
        'exports.constructed = 0;',
        'exports.supports_default_fs_host = () => {',
        '  exports.probed++;',
        '  return false;',
        '};',
        'exports.WasmAnalyzer = class {',
        '  constructor() {',
        '    exports.constructed++;',
        '  }',
        '  free() {}',
        '  pump() {}',
        '  analyze() {',
        '    return 1;',
        '  }',
        '};',
      ].join('\n'),
    );

    try {
      // The loader goes on to its remaining candidates, so whether an engine loads at all depends
      // on the environment. If one does, it is not the host-only build.
      let caughtError: Error | null = null;
      const loadedFrom = await createAnalyzerWithInfo({
        backend: 'wasm',
        wasmBinding: hostOnlyBinding,
        entryPoints: [],
        hostFs: null,
      }).then(
        (loaded) => {
          loaded.analyzer.close();
          return loaded.resolvedFrom;
        },
        (err: Error) => {
          caughtError = err;
          return null;
        },
      );

      expect(loadedFrom).not.toBe(hostOnlyBinding);
      expect(req(hostOnlyBinding).probed).toBe(1);
      expect(req(hostOnlyBinding).constructed).toBe(0);
      if (caughtError !== null) {
        expect((caughtError as Error).message).toContain('is a host-only engine build');
      }
    } finally {
      delete req.cache[hostOnlyBinding];
      fsSync.rmSync(dir, {recursive: true, force: true});
    }
  });

  it('rejects host_fs and non-host construction with a clear error', () => {
    const req = createRequire(import.meta.url);
    const mod = req(resolveHostOnlyWasmBinding()) as {
      WasmAnalyzer: new (
        optionsJson: string,
        hostFs?: unknown,
        useBatchingHost?: boolean,
      ) => unknown;
    };
    const optionsJson = JSON.stringify({entryPoints: ['/host-only/app.ts']});

    expect(() => new mod.WasmAnalyzer(optionsJson)).toThrowMatching((err: unknown) =>
      String(err).includes('requires an AnalyzerHost'),
    );
    expect(() => new mod.WasmAnalyzer(optionsJson, null)).toThrowMatching((err: unknown) =>
      String(err).includes('requires an AnalyzerHost'),
    );
    expect(() => new mod.WasmAnalyzer(optionsJson, undefined, false)).toThrowMatching(
      (err: unknown) => String(err).includes('requires an AnalyzerHost'),
    );
    expect(() => new mod.WasmAnalyzer(optionsJson, {read: () => null})).toThrowMatching(
      (err: unknown) => String(err).includes('host_fs is not supported in host-only WebAssembly'),
    );
  });

  it('is preferred by the loader when a host is provided, and skipped otherwise', async () => {
    const prevBinding = process.env['NG_EXP_COMPILER_WASM_BINDING'];
    const prevDebug = process.env['NG_EXP_DEBUG_LOADER'];
    delete process.env['NG_EXP_COMPILER_WASM_BINDING'];
    // The resolution trace is the only record of candidates the loader tried and then rejected.
    process.env['NG_EXP_DEBUG_LOADER'] = '1';
    const trace = spyOn(console, 'error');
    const triedCandidates = () =>
      trace.calls
        .allArgs()
        .map(([message]) => String(message))
        .filter((message) => message.includes('trying wasm'));
    const host: AnalyzerHost = {
      resolve: async (reqs) => reqs.map(() => null),
      load: async (reqs) => reqs.map(() => null),
    };
    try {
      const withHost = await createAnalyzerWithInfo({host, entryPoints: []});
      try {
        expect(withHost.backend).toBe('wasm');
        expect(fsSync.realpathSync(withHost.resolvedFrom)).toBe(
          fsSync.realpathSync(resolveHostOnlyWasmBinding()),
        );
      } finally {
        withHost.analyzer.close();
      }

      trace.calls.reset();
      const withoutHost = await createAnalyzerWithInfo({
        backend: 'wasm',
        hostFs: null,
        entryPoints: [],
      });
      try {
        expect(withoutHost.backend).toBe('wasm');
        expect(fsSync.realpathSync(withoutHost.resolvedFrom)).toBe(
          fsSync.realpathSync(resolveWasmBinding()),
        );
        // Loading the default build does not show that the host-only build was skipped: the loader
        // also ends up there after requiring the host-only build and rejecting it.
        const tried = triedCandidates();
        expect(tried.length).toBeGreaterThan(0);
        expect(tried.join('\n')).not.toContain('ng_analyze_wasm_host_only');
      } finally {
        withoutHost.analyzer.close();
      }
    } finally {
      if (prevBinding !== undefined) {
        process.env['NG_EXP_COMPILER_WASM_BINDING'] = prevBinding;
      }
      if (prevDebug === undefined) {
        delete process.env['NG_EXP_DEBUG_LOADER'];
      } else {
        process.env['NG_EXP_DEBUG_LOADER'] = prevDebug;
      }
    }
  });
});
