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

  const rootNames = Object.keys(files);
  const program = ts.createProgram(rootNames, compilerOptions, host);
  const emitResult = program.emit();
  const diagnostics = [...ts.getPreEmitDiagnostics(program), ...emitResult.diagnostics];
  return {diagnostics, emitted};
}

describe('partial compilation', () => {
  it('type-checks and emits .d.ts cleanly for abstract and private-constructor directives in strict mode', async () => {
    const outputs = await runPipeline(
      [
        {
          path: '/tsconfig.json',
          content: JSON.stringify({
            compilerOptions: {
              target: 'ES2022',
              module: 'ES2022',
              strict: true,
              declaration: true,
              experimentalDecorators: true,
            },
            angularCompilerOptions: {
              compilationMode: 'partial',
            },
            files: ['/src/directives.ts'],
          }),
        },
        {
          path: '/src/directives.ts',
          content: `
            import {Directive, Injectable, Input, NgModule, Pipe, PipeTransform} from '@angular/core';

            @Directive()
            export abstract class BaseDir {
              @Input() value = '';
              abstract compute(): string;
            }

            @Directive({selector: '[privDir]'})
            export class PrivateCtorDir {
              private constructor() {}
            }

            @Injectable({providedIn: 'root'})
            export abstract class BaseService {
              abstract run(): void;
            }

            @Pipe({name: 'myPipe'})
            export class MyPipe implements PipeTransform {
              private constructor() {}
              transform(v: string): string { return v; }
            }

            @NgModule({
              declarations: [],
              imports: [PrivateCtorDir, MyPipe],
              exports: [PrivateCtorDir, MyPipe],
            })
            export class MyModule {}
          `,
        },
      ],
      {optimize: true, format: false},
    );

    const emittedNgTs = outputs.find((f) => f.path === '/out/src/directives.ts');
    expect(emittedNgTs).toBeDefined();
    expect(emittedNgTs!.content).toContain('ɵɵngDeclareDirective');
    expect(emittedNgTs!.content).toContain('ɵɵngDeclareFactory');
    expect(emittedNgTs!.content).toContain('ɵɵngDeclareInjectable');
    expect(emittedNgTs!.content).toContain('ɵɵngDeclarePipe');
    expect(emittedNgTs!.content).toContain('ɵɵngDeclareNgModule');
    expect(emittedNgTs!.content).toContain('ɵɵngDeclareInjector');
    expect(emittedNgTs!.content).toContain('ɵɵngDeclareClassMetadata');
    expect(emittedNgTs!.content).not.toContain('/*@__PURE__*/');

    const {diagnostics, emitted} = typecheckAndEmit({'/src/directives.ts': emittedNgTs!.content});
    expect(diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual(
      [],
    );

    const js = emitted.get('/emit/directives.js');
    const dts = emitted.get('/emit/directives.d.ts');
    expect(js).toBeDefined();
    expect(js).not.toContain('as any');
    expect(dts).toBeDefined();
    expect(dts).toContain('ɵɵDirectiveDeclaration<BaseDir');
    expect(dts).toContain('ɵɵDirectiveDeclaration<PrivateCtorDir');
    expect(dts).toContain('ɵɵInjectableDeclaration<any>');
    expect(dts).toContain('ɵɵPipeDeclaration<MyPipe');
    expect(dts).toContain('ɵɵNgModuleDeclaration<MyModule');
  });

  interface PartialDiagnostic {
    code: number;
    messageText: string;
    filePath?: string;
    relatedInformation?: Array<{messageText: string; filePath?: string}>;
  }

  async function runPartialProject(files: Array<{path: string; content: string}>): Promise<{
    outputs: Awaited<ReturnType<typeof runPipeline>>;
    diagnostics: PartialDiagnostic[];
  }> {
    const outputs = await runPipeline(
      [
        {
          path: '/tsconfig.json',
          content: JSON.stringify({
            compilerOptions: {
              target: 'ES2022',
              module: 'ES2022',
              experimentalDecorators: true,
            },
            angularCompilerOptions: {
              compilationMode: 'partial',
            },
            files: files.map((f) => f.path),
          }),
        },
        ...files,
      ],
      {optimize: true, format: false},
    );

    const diagFile = outputs.find((f) => f.path.endsWith('.ngdiag.json'));
    const diagnostics = diagFile
      ? (JSON.parse(diagFile.content) as {diagnostics: PartialDiagnostic[]}).diagnostics
      : [];
    return {outputs, diagnostics};
  }

  it('reports NG3003 with a 2-hop cycle path in partial mode', async () => {
    const {outputs, diagnostics} = await runPartialProject([
      {
        path: '/src/consumer.ts',
        content: `
          import {Component} from '@angular/core';

          @Component({
            selector: 'consumer-cmp',
            template: '<target-cmp></target-cmp>',
            standalone: false,
          })
          export class ConsumerCmp {}
        `,
      },
      {
        path: '/src/module.ts',
        content: `
          import {Component, NgModule} from '@angular/core';
          import {ConsumerCmp} from './consumer';

          @Component({
            selector: 'target-cmp',
            template: 'target',
            standalone: false,
          })
          export class TargetCmp {}

          @NgModule({
            declarations: [ConsumerCmp, TargetCmp],
          })
          export class AppModule {}
        `,
      },
    ]);

    const cycleDiags = diagnostics.filter((d) => d.code === 3003);
    expect(cycleDiags.length).toBe(1);
    expect(cycleDiags[0].filePath).toBe('/src/consumer.ts');
    expect(cycleDiags[0].messageText).toContain(
      'One or more import cycles would need to be created to compile this component',
    );
    // Error guide URL should be appended only once.
    expect(cycleDiags[0].messageText.match(/errors\/NG3003/g)?.length).toBe(1);
    expect(cycleDiags[0].relatedInformation?.map((r) => r.messageText)).toEqual([
      `The component 'TargetCmp' is used in the template but importing it would create a cycle: /src/consumer.ts -> /src/module.ts -> /src/consumer.ts`,
    ]);

    // Emitted consumer.ts should suppress ɵcmp for the cyclic component.
    const consumerOut = outputs.find((f) => f.path === '/out/src/consumer.ts');
    expect(consumerOut?.content ?? '').not.toContain('ɵɵngDeclareComponent');
  });

  it('reports NG3003 for a 3-hop cycle through a non-Angular intermediate file', async () => {
    const {diagnostics} = await runPartialProject([
      {
        path: '/src/consumer.ts',
        content: `
          import {Component} from '@angular/core';

          @Component({
            selector: 'consumer-cmp',
            template: '<target-cmp></target-cmp>',
            standalone: false,
          })
          export class ConsumerCmp {}
        `,
      },
      {
        path: '/src/intermediate.ts',
        content: `
          import {ConsumerCmp} from './consumer';
          export const REF = ConsumerCmp;
        `,
      },
      {
        path: '/src/target.ts',
        content: `
          import {Component} from '@angular/core';
          import {REF} from './intermediate';

          @Component({
            selector: 'target-cmp',
            template: 'target',
            standalone: false,
          })
          export class TargetCmp {
            ref = REF;
          }
        `,
      },
      {
        path: '/src/module.ts',
        content: `
          import {NgModule} from '@angular/core';
          import {ConsumerCmp} from './consumer';
          import {TargetCmp} from './target';

          @NgModule({
            declarations: [ConsumerCmp, TargetCmp],
          })
          export class AppModule {}
        `,
      },
    ]);

    const cycleDiags = diagnostics.filter((d) => d.code === 3003);
    expect(cycleDiags.length).toBe(1);
    expect(cycleDiags[0].relatedInformation?.map((r) => r.messageText)).toEqual([
      `The component 'TargetCmp' is used in the template but importing it would create a cycle: /src/consumer.ts -> /src/target.ts -> /src/intermediate.ts -> /src/consumer.ts`,
    ]);
  });

  it('reports NG3003 for a mutual synthetic-import cycle between two NgModule-declared components', async () => {
    const {diagnostics} = await runPartialProject([
      {
        path: '/src/a.ts',
        content: `
          import {Component} from '@angular/core';

          @Component({
            selector: 'cmp-a',
            template: '<cmp-b></cmp-b>',
            standalone: false,
          })
          export class CmpA {}
        `,
      },
      {
        path: '/src/b.ts',
        content: `
          import {Component} from '@angular/core';

          @Component({
            selector: 'cmp-b',
            template: '<cmp-a></cmp-a>',
            standalone: false,
          })
          export class CmpB {}
        `,
      },
      {
        path: '/src/module.ts',
        content: `
          import {NgModule} from '@angular/core';
          import {CmpA} from './a';
          import {CmpB} from './b';

          @NgModule({
            declarations: [CmpA, CmpB],
          })
          export class AppModule {}
        `,
      },
    ]);

    const cycleDiags = diagnostics.filter((d) => d.code === 3003);
    expect(cycleDiags.length).toBe(1);
    expect(cycleDiags[0].relatedInformation?.[0]?.messageText).toContain(
      'is used in the template but importing it would create a cycle:',
    );
  });

  it('does not report NG3003 for a standalone component when a dependency imports back into its file', async () => {
    const {outputs, diagnostics} = await runPartialProject([
      {
        path: '/src/parent.ts',
        content: `
          import {Component, forwardRef} from '@angular/core';
          import {ChildCmp} from './child';

          export const PARENT_TOKEN = 'parent';

          @Component({
            selector: 'parent-cmp',
            template: '<child-cmp></child-cmp>',
            imports: [forwardRef(() => ChildCmp)],
          })
          export class ParentCmp {}
        `,
      },
      {
        path: '/src/child.ts',
        content: `
          import {Component} from '@angular/core';
          import {PARENT_TOKEN} from './parent';

          @Component({
            selector: 'child-cmp',
            template: 'child',
          })
          export class ChildCmp {
            token = PARENT_TOKEN;
          }
        `,
      },
    ]);

    expect(diagnostics.filter((d) => d.code === 3003)).toEqual([]);
    const parentOut = outputs.find((f) => f.path === '/out/src/parent.ts');
    expect(parentOut?.content).toContain('ɵɵngDeclareComponent');
  });

  it('does not report NG3003 when the consumer file already imports the target symbol locally', async () => {
    const {outputs, diagnostics} = await runPartialProject([
      {
        path: '/src/consumer.ts',
        content: `
          import {Component, NgModule} from '@angular/core';
          import {TargetCmp} from './target';

          export const CONSUMER_TOKEN = 'consumer';

          @Component({
            selector: 'consumer-cmp',
            template: '<target-cmp></target-cmp>',
            standalone: false,
          })
          export class ConsumerCmp {}

          @NgModule({
            declarations: [ConsumerCmp, TargetCmp],
          })
          export class AppModule {}
        `,
      },
      {
        path: '/src/target.ts',
        content: `
          import {Component} from '@angular/core';
          import {CONSUMER_TOKEN} from './consumer';

          @Component({
            selector: 'target-cmp',
            template: 'target',
            standalone: false,
          })
          export class TargetCmp {
            token = CONSUMER_TOKEN;
          }
        `,
      },
    ]);

    expect(diagnostics.filter((d) => d.code === 3003)).toEqual([]);
    const consumerOut = outputs.find((f) => f.path === '/out/src/consumer.ts');
    expect(consumerOut?.content).toContain('ɵɵngDeclareComponent');
  });

  it('does not throw for an NgModule with an unresolvable expression in partial mode', async () => {
    const {outputs} = await runPartialProject([
      {
        path: '/src/mod.ts',
        content: `
          import {NgModule} from '@angular/core';

          declare function getModules(): any[];

          @NgModule({
            imports: [getModules()],
          })
          export class DynamicModule {}
        `,
      },
    ]);

    const modOut = outputs.find((f) => f.path === '/out/src/mod.ts');
    expect(modOut?.content).toContain('ɵɵngDeclareNgModule');
  });

  it('preserves @ts-ignore suppressions in partial class metadata ctorParameters', async () => {
    const {outputs} = await runPartialProject([
      {
        path: '/src/service.ts',
        content: `
          import {Injectable} from '@angular/core';

          @Injectable()
          export class MyService {
            constructor(win: Window) {}
          }
        `,
      },
    ]);

    const serviceOut = outputs.find((f) => f.path === '/out/src/service.ts')?.content ?? '';
    const metadataCallStart = serviceOut.indexOf('ɵɵngDeclareClassMetadata');
    expect(metadataCallStart).toBeGreaterThan(-1);
    const metadataSnippet = serviceOut.slice(metadataCallStart);
    expect(metadataSnippet).toContain('ctorParameters');
    expect(metadataSnippet).toMatch(/ctorParameters:[\s\S]*@ts-ignore[\s\S]*Window/);
  });

  it('does not report false NG3003 when an unused directive shares a class name with a used one', async () => {
    const {outputs, diagnostics} = await runPartialProject([
      {
        path: '/src/dir-a.ts',
        content: `
          import {Directive} from '@angular/core';

          @Directive({selector: '[dirA]', standalone: false})
          export class SharedDir {}
        `,
      },
      {
        path: '/src/dir-b.ts',
        content: `
          import {Directive} from '@angular/core';
          import {TOKEN} from './consumer';

          @Directive({selector: '[dirB]', standalone: false})
          export class SharedDir {
            token = TOKEN;
          }
        `,
      },
      {
        path: '/src/consumer.ts',
        content: `
          import {Component} from '@angular/core';

          export const TOKEN = 'x';

          @Component({
            selector: 'consumer-cmp',
            template: '<div dirA></div>',
            standalone: false,
          })
          export class ConsumerCmp {}
        `,
      },
      {
        path: '/src/module.ts',
        content: `
          import {NgModule} from '@angular/core';
          import {ConsumerCmp} from './consumer';
          import {SharedDir as DirA} from './dir-a';
          import {SharedDir as DirB} from './dir-b';

          @NgModule({declarations: [ConsumerCmp, DirA, DirB]})
          export class AppModule {}
        `,
      },
    ]);

    expect(diagnostics.filter((d) => d.code === 3003)).toEqual([]);
    const consumerOut = outputs.find((f) => f.path === '/out/src/consumer.ts');
    expect(consumerOut?.content).toContain('ɵɵngDeclareComponent');
  });

  it('retains statically resolved dependencies when a standalone component also has an unresolved import in partial mode', async () => {
    const {outputs} = await runPartialProject([
      {
        path: '/src/dir.ts',
        content: `
          import {Directive, Pipe, PipeTransform} from '@angular/core';

          @Directive({selector: '[knownDir]'})
          export class KnownDir {}

          @Pipe({name: 'knownPipe'})
          export class KnownPipe implements PipeTransform {
            transform(v: unknown) { return v; }
          }
        `,
      },
      {
        path: '/src/cmp.ts',
        content: `
          import {Component} from '@angular/core';
          import {KnownDir, KnownPipe} from './dir';
          import {MissingDep} from './does-not-exist';

          @Component({
            selector: 'mixed-cmp',
            imports: [KnownDir, KnownPipe, MissingDep],
            template: '<div knownDir>{{ 1 | knownPipe }}</div>',
          })
          export class MixedCmp {}
        `,
      },
    ]);

    const cmpOut = outputs.find((f) => f.path === '/out/src/cmp.ts')?.content ?? '';
    expect(cmpOut).toContain('ɵɵngDeclareComponent');
    expect(cmpOut).toContain('dependencies:');
    expect(cmpOut).toContain('type: KnownDir');
    expect(cmpOut).toContain('type: KnownPipe');
  });

  it('wraps forward-referenced dependencies in forwardRef when a standalone component also has an unresolved import in partial mode', async () => {
    const {outputs} = await runPartialProject([
      {
        path: '/src/cmp.ts',
        content: `
          import {Component, Directive, forwardRef} from '@angular/core';
          import {MissingDep} from './does-not-exist';

          @Component({
            selector: 'forward-mixed-cmp',
            imports: [forwardRef(() => LaterDir), MissingDep],
            template: '<div laterDir></div>',
          })
          export class ForwardMixedCmp {}

          @Directive({selector: '[laterDir]'})
          export class LaterDir {}
        `,
      },
    ]);

    const cmpOut = outputs.find((f) => f.path === '/out/src/cmp.ts')?.content ?? '';
    expect(cmpOut).toContain('ɵɵngDeclareComponent');
    expect(cmpOut).toContain('dependencies:');
    expect(cmpOut).toMatch(/type:\s*i0\.forwardRef\(\(\)(?::\s*any)?\s*=>\s*LaterDir\)/);
  });
});
