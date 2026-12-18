/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';

import {resolveFixtureNodeModules, runPipeline} from './utils.js';

function typecheckAndEmit(files: Record<string, string>): {
  diagnostics: ts.Diagnostic[];
  emitted: Map<string, string>;
} {
  const nodeModulesDir = resolveFixtureNodeModules();
  const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ES2022,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    declaration: true,
    experimentalDecorators: true,
    skipLibCheck: true,
    outDir: '/emit',
    rootDir: '/src',
  };

  const defaultHost = ts.createCompilerHost(compilerOptions);
  const emitted = new Map<string, string>();
  const mapNodeModulesPath = (fileName: string): string | null => {
    const nmIdx = fileName.indexOf('/node_modules/');
    if (nmIdx === -1) {
      return null;
    }
    return path.join(nodeModulesDir, fileName.slice(nmIdx + '/node_modules/'.length));
  };
  const resolveVirtualOrReal = (fileName: string): string | null => {
    if (fileName in files) {
      return files[fileName];
    }
    const realPath = mapNodeModulesPath(fileName);
    if (realPath !== null && fs.existsSync(realPath) && fs.statSync(realPath).isFile()) {
      return fs.readFileSync(realPath, 'utf8');
    }
    return null;
  };

  const host: ts.CompilerHost = {
    ...defaultHost,
    getCurrentDirectory: () => '/',
    directoryExists: (dirName) => {
      if (dirName === '/src' || dirName === '/node_modules') {
        return true;
      }
      const realPath = mapNodeModulesPath(dirName);
      if (realPath !== null) {
        return fs.existsSync(realPath) && fs.statSync(realPath).isDirectory();
      }
      return defaultHost.directoryExists?.(dirName) ?? false;
    },
    fileExists: (fileName) =>
      resolveVirtualOrReal(fileName) !== null || defaultHost.fileExists(fileName),
    readFile: (fileName) => resolveVirtualOrReal(fileName) ?? defaultHost.readFile(fileName),
    getSourceFile: (fileName, languageVersion) => {
      const virtual = resolveVirtualOrReal(fileName);
      if (virtual !== null) {
        return ts.createSourceFile(fileName, virtual, languageVersion);
      }
      return defaultHost.getSourceFile(fileName, languageVersion);
    },
    writeFile: (fileName, data) => {
      emitted.set(fileName, data);
    },
  };

  const rootNames = Object.keys(files).filter((f) => !f.endsWith('.d.ts'));
  const program = ts.createProgram(rootNames, compilerOptions, host);
  const emitResult = program.emit();
  const diagnostics = [...ts.getPreEmitDiagnostics(program), ...emitResult.diagnostics];
  return {diagnostics, emitted};
}

describe('unexported .d.ts declarations across NGP producer -> NGP consumer', () => {
  it('repro 1: NgModule exporting an unexported component reports NG3004 instead of crashing', async () => {
    const producerOutputs = await runPipeline(
      [
        {
          path: '/tsconfig.json',
          content: JSON.stringify({
            compilerOptions: {
              target: 'ES2022',
              module: 'ES2022',
              moduleResolution: 'bundler',
              strict: true,
              declaration: true,
              experimentalDecorators: true,
            },
            files: ['src/producer.ts'],
          }),
        },
        {
          path: '/src/producer.ts',
          content: `
            import {Component, NgModule} from '@angular/core';

            @Component({
              selector: 'unexp-cmp',
              standalone: false,
              template: '',
            })
            class UnexportedCmp {}

            @NgModule({
              declarations: [UnexportedCmp],
              exports: [UnexportedCmp],
            })
            export class ProducerModule {}
          `,
        },
      ],
      {optimize: true, format: false},
    );

    const producerFiles: Record<string, string> = {};
    for (const out of producerOutputs) {
      producerFiles[out.path.replace(/^\/out/, '')] = out.content;
    }

    const producerEmit = typecheckAndEmit(producerFiles);
    const producerDts = producerEmit.emitted.get('/emit/producer.d.ts')!;
    expect(producerDts).toContain('declare class UnexportedCmp');
    expect(producerDts).not.toContain('export declare class UnexportedCmp');

    const consumerErrors: string[] = [];
    const consumerOutputs = await runPipeline(
      [
        {
          path: '/tsconfig.json',
          content: JSON.stringify({
            compilerOptions: {
              target: 'ES2022',
              module: 'ES2022',
              moduleResolution: 'bundler',
              strict: true,
              experimentalDecorators: true,
            },
            files: ['src/consumer.ts'],
            angularCompilerOptions: {strictTemplates: true},
          }),
        },
        {path: '/src/producer.d.ts', content: producerDts},
        {
          path: '/src/consumer.ts',
          content: `
            import {Component} from '@angular/core';
            import {ProducerModule} from './producer';

            @Component({
              selector: 'consumer-cmp',
              imports: [ProducerModule],
              template: '<unexp-cmp></unexp-cmp>',
            })
            export class ConsumerCmp {}
          `,
        },
      ],
      {optimize: true, format: false, errors: consumerErrors},
    );

    const diagJson = consumerOutputs.find((o) => o.path.endsWith('.json'))?.content;
    const diags = diagJson
      ? (JSON.parse(diagJson) as {diagnostics: Array<{code: number; messageText: string}>})
          .diagnostics
      : [];
    expect(consumerErrors).toEqual([]);
    expect(diags.some((d) => d.code === 3004 && d.messageText.includes('UnexportedCmp'))).toBe(
      true,
    );
  });

  it('repro 2: directive with unexported hostDirective reports NG3004 instead of silently succeeding', async () => {
    const producerOutputs = await runPipeline(
      [
        {
          path: '/tsconfig.json',
          content: JSON.stringify({
            compilerOptions: {
              target: 'ES2022',
              module: 'ES2022',
              moduleResolution: 'bundler',
              strict: true,
              declaration: true,
              experimentalDecorators: true,
            },
            files: ['src/producer.ts'],
          }),
        },
        {
          path: '/src/producer.ts',
          content: `
            import {Directive, Input} from '@angular/core';

            @Directive()
            class UnexportedHostDir {
              @Input() secretIn: number = 0;
            }

            @Directive({
              selector: '[usesUnexp]',
              hostDirectives: [{directive: UnexportedHostDir, inputs: ['secretIn']}],
            })
            export class UsesUnexportedHostDir {}
          `,
        },
      ],
      {optimize: true, format: false},
    );

    const producerFiles: Record<string, string> = {};
    for (const out of producerOutputs) {
      producerFiles[out.path.replace(/^\/out/, '')] = out.content;
    }

    const producerEmit = typecheckAndEmit(producerFiles);
    const producerDts = producerEmit.emitted.get('/emit/producer.d.ts')!;
    expect(producerDts).toContain('declare class UnexportedHostDir');
    expect(producerDts).not.toContain('export declare class UnexportedHostDir');

    const consumerErrors: string[] = [];
    const consumerOutputs = await runPipeline(
      [
        {
          path: '/tsconfig.json',
          content: JSON.stringify({
            compilerOptions: {
              target: 'ES2022',
              module: 'ES2022',
              moduleResolution: 'bundler',
              strict: true,
              experimentalDecorators: true,
            },
            files: ['src/consumer.ts'],
            angularCompilerOptions: {strictTemplates: true},
          }),
        },
        {path: '/src/producer.d.ts', content: producerDts},
        {
          path: '/src/consumer.ts',
          content: `
            import {Component} from '@angular/core';
            import {UsesUnexportedHostDir} from './producer';

            @Component({
              selector: 'consumer-cmp',
              imports: [UsesUnexportedHostDir],
              template: '<div usesUnexp [secretIn]="42"></div>',
            })
            export class ConsumerCmp {}
          `,
        },
      ],
      {optimize: true, format: false, errors: consumerErrors},
    );

    const consumerFiles: Record<string, string> = {
      '/src/producer.d.ts': producerDts,
    };
    for (const out of consumerOutputs) {
      consumerFiles[out.path.replace(/^\/out/, '')] = out.content;
    }
    const consumerCheck = typecheckAndEmit(consumerFiles);
    const diagJson = consumerOutputs.find((o) => o.path.endsWith('.json'))?.content;
    const diags = diagJson
      ? (JSON.parse(diagJson) as {diagnostics: Array<{code: number; messageText: string}>})
          .diagnostics
      : [];
    expect(consumerErrors).toEqual([]);
    expect(diags.some((d) => d.code === 3004 && d.messageText.includes('UnexportedHostDir'))).toBe(
      true,
    );
  });
});
