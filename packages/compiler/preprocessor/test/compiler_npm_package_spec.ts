/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {spawnSync} from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

interface ExportEntry {
  default?: string;
  types?: string;
}

interface CompilerPackageJson {
  name?: string;
  type?: string;
  dependencies?: Record<string, string>;
  sideEffects?: string[] | boolean;
  exports?: Record<string, ExportEntry>;
}

const SMOKE_SCRIPT = `
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

for (const missing of ['typescript', '@angular/compiler-cli']) {
  await assert.rejects(() => import(missing), {code: 'ERR_MODULE_NOT_FOUND'});
}

const expectedPkgDir = fs.realpathSync(
  path.join(import.meta.dirname, 'node_modules', '@angular', 'compiler'),
);
assert.equal(
  fs.realpathSync(fileURLToPath(import.meta.resolve('@angular/compiler/analysis'))),
  path.join(expectedPkgDir, 'fesm2022', 'analysis.mjs'),
);
assert.equal(
  fs.realpathSync(fileURLToPath(import.meta.resolve('@angular/compiler/preprocessing'))),
  path.join(expectedPkgDir, 'fesm2022', 'preprocessing.mjs'),
);

const [{default: MagicString}, analysis, preprocessing] = await Promise.all([
  import('magic-string'),
  import('@angular/compiler/analysis'),
  import('@angular/compiler/preprocessing'),
]);

assert.equal(typeof analysis.createAnalyzer, 'function');
assert.equal('WasmAnalyzer' in analysis, false);
assert.equal(typeof preprocessing.createHybridCompiler, 'function');
assert.equal('IndexerBoundTemplate' in preprocessing, false);

const appPath = '/app/app.ts';
const appCode = [
  "import {Component} from '@angular/core';",
  '',
  '@Component({',
  "  selector: 'app-root',",
  "  template: '<span>Hello</span>',",
  '})',
  'export class AppComponent {}',
  '',
].join('\\n');

const analyzer = await analysis.createAnalyzer({
  entryPoints: [appPath],
  host: {
    async resolve(requests) {
      return requests.map((req) =>
        req.specifier === '@angular/core'
          ? {
              id: '/virtual/angular-core.d.ts',
              idKind: 'virtual',
              format: 'dts',
              external: true,
              code: 'export declare function Component(opts: any): any;',
            }
          : null,
      );
    },
    async load(requests) {
      return requests.map((req) => (req.id === appPath ? {code: appCode, format: 'ts'} : null));
    },
  },
});

try {
  const compiler = preprocessing.createHybridCompiler(analyzer, {optimize: true});
  const outputs = await compiler.compile();
  // compile() records errors thrown while processing a file here instead of rethrowing them.
  assert.deepEqual([...compiler.currentProcessErrors], []);
  assert.deepEqual(compiler.getDiagnostics(), []);
  const output = outputs.get(appPath);
  assert.ok(output, 'expected compiled output for /app/app.ts');
  assert.ok(
    output.magicString instanceof MagicString,
    'expected preprocessing to use the external magic-string dependency',
  );
  const emitted = output.magicString.toString();
  assert.match(emitted, /ɵcmp/);
  assert.match(emitted, /Hello/);
} finally {
  analyzer.close();
}
`;

function resolveRunfile(relativePath: string): string {
  const runfilesDir = process.env['JS_BINARY__RUNFILES'] || process.env['RUNFILES_DIR'];
  if (runfilesDir) {
    for (const prefix of ['_main', 'angular']) {
      const candidate = path.join(runfilesDir, prefix, relativePath);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  throw new Error(`Could not find '${relativePath}' in runfiles (runfilesDir=${runfilesDir}).`);
}

/**
 * Copies a directory tree into writable directories while dereferencing symlinks so Node resolves
 * imports from the isolated temp `node_modules` rather than walking up into Bazel runfiles.
 */
function copyTree(src: string, dest: string): void {
  fs.mkdirSync(dest, {recursive: true});
  for (const entry of fs.readdirSync(src)) {
    const from = path.join(src, entry);
    const to = path.join(dest, entry);
    if (fs.statSync(from).isDirectory()) {
      copyTree(from, to);
    } else {
      fs.copyFileSync(from, to);
    }
  }
}

describe('@angular/compiler npm_package', () => {
  let compilerPkgDir: string;
  let pkgJson: CompilerPackageJson;
  let tmpDir: string | undefined;

  beforeAll(() => {
    compilerPkgDir = resolveRunfile('packages/compiler/npm_package');
    pkgJson = JSON.parse(
      fs.readFileSync(path.join(compilerPkgDir, 'package.json'), 'utf8'),
    ) as CompilerPackageJson;

    tmpDir = fs.mkdtempSync(
      path.join(process.env['TEST_TMPDIR'] || os.tmpdir(), 'ng-compiler-pkg-'),
    );
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({type: 'module'}));

    const nodeModulesDir = path.join(tmpDir, 'node_modules');
    copyTree(compilerPkgDir, path.join(nodeModulesDir, '@angular', 'compiler'));

    for (const dep of Object.keys(pkgJson.dependencies ?? {})) {
      const target = path.join(nodeModulesDir, dep);
      fs.mkdirSync(path.dirname(target), {recursive: true});
      fs.symlinkSync(resolveRunfile(`node_modules/${dep}`), target, 'junction');
    }
  });

  afterAll(() => {
    if (tmpDir) {
      fs.rmSync(tmpDir, {recursive: true, force: true, maxRetries: 2});
    }
  });

  it('exposes the analysis and preprocessing entrypoints alongside the bundled WebAssembly files', () => {
    expect(pkgJson.name).toBe('@angular/compiler');
    expect(pkgJson.type).toBe('module');

    for (const subpath of ['.', './analysis', './indexing', './preprocessing']) {
      const entry = pkgJson.exports?.[subpath];
      expect(typeof entry?.default)
        .withContext(`${subpath} default export`)
        .toBe('string');
      expect(typeof entry?.types)
        .withContext(`${subpath} types export`)
        .toBe('string');
      expect(fs.statSync(path.join(compilerPkgDir, entry!.default!)).size)
        .withContext(entry!.default!)
        .toBeGreaterThan(0);
      expect(fs.statSync(path.join(compilerPkgDir, entry!.types!)).size)
        .withContext(entry!.types!)
        .toBeGreaterThan(0);
    }

    expect(pkgJson.dependencies?.['magic-string']).toBeDefined();
    expect(pkgJson.dependencies?.['tslib']).toBeDefined();
    expect(pkgJson.dependencies?.['@angular/compiler-cli']).toBeUndefined();
    expect(pkgJson.dependencies?.['typescript']).toBeUndefined();
    expect(pkgJson.sideEffects).toEqual(['./fesm2022/compiler.mjs']);

    for (const wasmFile of [
      'wasm/ng_analyze_wasm_host_only.js',
      'wasm/ng_analyze_wasm_host_only_bg.wasm',
      'wasm/package.json',
      'wasm/THIRD_PARTY_LICENSES.txt',
      'wasm/COPYRIGHT-library.html',
    ]) {
      expect(fs.statSync(path.join(compilerPkgDir, wasmFile)).size)
        .withContext(wasmFile)
        .toBeGreaterThan(0);
    }

    const wasmPkgJson = JSON.parse(
      fs.readFileSync(path.join(compilerPkgDir, 'wasm/package.json'), 'utf8'),
    ) as {type?: string};
    expect(wasmPkgJson.type).toBe('commonjs');
  });

  it('imports the packaged entrypoints and compiles a component in plain Node without compiler-cli or typescript', () => {
    const smokePath = path.join(tmpDir!, 'smoke.mjs');
    fs.writeFileSync(smokePath, SMOKE_SCRIPT);

    const env: NodeJS.ProcessEnv = {...process.env};
    for (const key of [
      'NODE_OPTIONS',
      'NODE_PATH',
      'JS_BINARY__RUNFILES',
      'RUNFILES_DIR',
      'RUNFILES_MANIFEST_FILE',
    ]) {
      delete env[key];
    }

    // `rules_js` points `process.execPath` at a wrapper that preloads its `fs` patches, so prefer the
    // underlying Node binary.
    const nodeBinary = process.env['JS_BINARY__NODE_BINARY'] || process.execPath;
    const result = spawnSync(nodeBinary, [smokePath], {
      cwd: tmpDir,
      env,
      encoding: 'utf8',
    });

    expect(result.error).toBeUndefined();
    expect(result.status)
      .withContext(`stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
      .toBe(0);
  });
});
