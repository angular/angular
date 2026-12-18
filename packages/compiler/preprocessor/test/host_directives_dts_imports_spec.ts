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

describe('NGP producer -> NGP consumer hostDirectives via .d.ts', () => {
  it('resolves aliased named and default hostDirectives emitted by NGP + tsc', async () => {
    // 1. Compile the producer library with NGP.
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
            files: ['src/leaf.ts', 'src/default_host.ts', 'src/producer.ts'],
          }),
        },
        {
          path: '/src/leaf.ts',
          content: `
            import {Directive, EventEmitter, Input, Output} from '@angular/core';

            @Directive()
            export class LeafHostDir {
              @Input() leafIn: number = 0;
              @Output() leafOut = new EventEmitter<string>();
            }
          `,
        },
        {
          path: '/src/default_host.ts',
          content: `
            import {Directive, EventEmitter, Input, Output} from '@angular/core';

            @Directive()
            export default class DefaultHostDir {
              @Input() defaultIn: boolean = false;
              @Output() defaultOut = new EventEmitter<number>();
            }
          `,
        },
        {
          path: '/src/producer.ts',
          content: `
            import {Directive} from '@angular/core';
            import {LeafHostDir as RenamedLeafHost} from './leaf';
            import DefaultHostDir from './default_host';

            @Directive({
              selector: '[producer]',
              hostDirectives: [
                {directive: RenamedLeafHost, inputs: ['leafIn'], outputs: ['leafOut']},
                {directive: DefaultHostDir, inputs: ['defaultIn'], outputs: ['defaultOut']},
              ],
            })
            export class ProducerDir {}
          `,
        },
      ],
      {optimize: true, format: false},
    );

    const producerFiles: Record<string, string> = {};
    for (const out of producerOutputs) {
      producerFiles[out.path.replace(/^\/out/, '')] = out.content;
    }

    // 2. Emit .d.ts files from the NGP-preprocessed producer via tsc.
    const producerEmit = typecheckAndEmit(producerFiles);
    expect(
      producerEmit.diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
    ).toEqual([]);

    const producerDts = producerEmit.emitted.get('/emit/producer.d.ts')!;
    const leafDts = producerEmit.emitted.get('/emit/leaf.d.ts')!;
    const defaultHostDts = producerEmit.emitted.get('/emit/default_host.d.ts')!;
    expect(producerDts).toContain('typeof RenamedLeafHost');
    expect(producerDts).toContain('typeof DefaultHostDir');

    // 3. Compile a downstream NGP consumer against the emitted .d.ts files.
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
            angularCompilerOptions: {
              strictTemplates: true,
            },
          }),
        },
        {path: '/src/leaf.d.ts', content: leafDts},
        {path: '/src/default_host.d.ts', content: defaultHostDts},
        {path: '/src/producer.d.ts', content: producerDts},
        {
          path: '/src/consumer.ts',
          content: `
            import {Component} from '@angular/core';
            import {ProducerDir} from './producer';

            @Component({
              selector: 'consumer-cmp',
              imports: [ProducerDir],
              template: '<div producer [leafIn]="42" (leafOut)="onLeaf($event)" [defaultIn]="true" (defaultOut)="onDefault($event)"></div>',
            })
            export class ConsumerCmp {
              onLeaf(_val: string) {}
              onDefault(_val: number) {}
            }
          `,
        },
      ],
      {optimize: true, format: false, errors: consumerErrors},
    );

    expect(consumerErrors).toEqual([]);

    const consumerFiles: Record<string, string> = {
      '/src/leaf.d.ts': leafDts,
      '/src/default_host.d.ts': defaultHostDts,
      '/src/producer.d.ts': producerDts,
    };
    for (const out of consumerOutputs) {
      consumerFiles[out.path.replace(/^\/out/, '')] = out.content;
    }

    // 4. Type-check the consumer (including its generated TCB) with tsc.
    const consumerCheck = typecheckAndEmit(consumerFiles);
    expect(
      consumerCheck.diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
    ).toEqual([]);
  });
});
