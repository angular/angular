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

function typecheckAndEmit(
  files: Record<string, string>,
  extraOptions: Partial<ts.CompilerOptions> = {},
): {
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
    ...extraOptions,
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

describe('locally declared aliased re-exports in .d.ts emission', () => {
  it('avoids cyclic self-import in .d.ts under relative strategy while keeping external alias imports and TCB imports', async () => {
    const outputs = await runPipeline(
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
            angularCompilerOptions: {
              strictTemplates: true,
            },
            files: ['src/external.ts', 'src/contact.ts', 'src/app.ts'],
          }),
        },
        {
          path: '/src/external.ts',
          content: `
            import {Component} from '@angular/core';

            @Component({selector: 'ext-cmp', template: ''})
            export class ExternalComponent {}
          `,
        },
        {
          path: '/src/contact.ts',
          content: `
            import {Component, Input, NgModule} from '@angular/core';
            import {ExternalComponent as LocalExternal} from './external';

            @Component({
              selector: 'app-contact',
              template: '{{name}}',
            })
            class ContactComponent {
              @Input() name = '';
            }

            export {ContactComponent as Contact};

            @NgModule({
              imports: [ContactComponent, LocalExternal],
              exports: [ContactComponent, LocalExternal],
            })
            export class ContactModule {}
          `,
        },
        {
          path: '/src/app.ts',
          content: `
            import {Component} from '@angular/core';
            import {ContactModule} from './contact';

            @Component({
              selector: 'app-root',
              imports: [ContactModule],
              template: '<app-contact [name]="title"></app-contact><ext-cmp></ext-cmp>',
            })
            export class AppComponent {
              title = 'hello';
            }
          `,
        },
      ],
      {optimize: true, format: false},
    );

    const outByPath = new Map(outputs.map((o) => [o.path, o.content]));
    const contactTs = outByPath.get('/out/src/contact.ts')!;
    expect(contactTs).not.toMatch(/from ['"]\.\/contact['"]/);
    expect(contactTs).toMatch(/import \* as i1 from ['"]\.\/external['"]/);
    expect(contactTs).toContain(
      'static ɵmod: i0.ɵɵNgModuleDeclaration<ContactModule, never, [typeof ContactComponent, typeof i1.ExternalComponent], [typeof ContactComponent, typeof i1.ExternalComponent]>',
    );

    const appTcb = outByPath.get('/out/src/app.ngtypecheck.ts')!;
    expect(appTcb).toMatch(/from ['"]\.\/contact['"]/);
    expect(appTcb).toContain('.Contact');

    const virtualFiles: Record<string, string> = {};
    for (const out of outputs) {
      if (out.path.endsWith('.ts')) {
        virtualFiles[out.path.replace(/^\/out/, '')] = out.content;
      }
    }
    const {diagnostics, emitted} = typecheckAndEmit(virtualFiles);
    expect(diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual(
      [],
    );

    const contactDts = emitted.get('/emit/contact.d.ts')!;
    expect(contactDts).not.toMatch(/from ['"]\.\/contact['"]/);
    expect(contactDts).toContain('declare class ContactComponent');
    expect(contactDts).toContain('export { ContactComponent as Contact };');
    expect(contactDts).toContain(
      'static ɵmod: i0.ɵɵNgModuleDeclaration<ContactModule, never, [typeof ContactComponent, typeof i1.ExternalComponent], [typeof ContactComponent, typeof i1.ExternalComponent]>;',
    );
  });

  it('avoids cyclic self-import in .d.ts under PrefixImportStrategy', async () => {
    const outputs = await runPipeline(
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
              baseUrl: '.',
              paths: {
                'google3/*': ['*'],
              },
              rootDirs: ['.'],
            },
            angularCompilerOptions: {
              workspaceName: 'google3',
              _useHostForImportGeneration: true,
              strictTemplates: true,
            },
            files: ['src/contact.ts', 'src/app.ts'],
          }),
        },
        {
          path: '/src/contact.ts',
          content: `
            import {Component, Input, NgModule} from '@angular/core';

            @Component({
              selector: 'app-contact',
              template: '{{name}}',
            })
            class ContactComponent {
              @Input() name = '';
            }

            export {ContactComponent as Contact};

            @NgModule({
              imports: [ContactComponent],
              exports: [ContactComponent],
            })
            export class ContactModule {}
          `,
        },
        {
          path: '/src/app.ts',
          content: `
            import {Component} from '@angular/core';
            import {ContactModule} from 'google3/src/contact';

            @Component({
              selector: 'app-root',
              imports: [ContactModule],
              template: '<app-contact [name]="title"></app-contact>',
            })
            export class AppComponent {
              title = 'hello';
            }
          `,
        },
      ],
      {optimize: true, format: false},
    );

    const outByPath = new Map(outputs.map((o) => [o.path, o.content]));
    const contactTs = outByPath.get('/out/src/contact.ts')!;
    expect(contactTs).not.toMatch(/from ['"]google3\/src\/contact['"]/);
    expect(contactTs).toContain(
      'static ɵmod: i0.ɵɵNgModuleDeclaration<ContactModule, never, [typeof ContactComponent], [typeof ContactComponent]>',
    );

    const appTcb = outByPath.get('/out/src/app.ngtypecheck.ts')!;
    expect(appTcb).toMatch(/from ['"]google3\/src\/contact['"]/);
    expect(appTcb).toContain('.Contact');
  });

  it('avoids cyclic self-import in .d.ts for same-file default-exported class and emitDeclarationOnly', async () => {
    const defaultExportOutputs = await runPipeline(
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
            files: ['src/contact.ts'],
          }),
        },
        {
          path: '/src/contact.ts',
          content: `
            import {Component, NgModule} from '@angular/core';

            @Component({
              selector: 'app-contact',
              template: '',
            })
            export default class ContactComponent {}

            @NgModule({
              imports: [ContactComponent],
              exports: [ContactComponent],
            })
            export class ContactModule {}
          `,
        },
      ],
      {optimize: true, format: false},
    );

    const defaultContactTs = defaultExportOutputs.find(
      (o) => o.path === '/out/src/contact.ts',
    )!.content;
    expect(defaultContactTs).not.toMatch(/from ['"]\.\/contact['"]/);
    expect(defaultContactTs).toContain(
      'static ɵmod: i0.ɵɵNgModuleDeclaration<ContactModule, never, [typeof ContactComponent], [typeof ContactComponent]>',
    );

    const isolatedOutputs = await runPipeline(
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
              emitDeclarationOnly: true,
              experimentalDecorators: true,
            },
            angularCompilerOptions: {
              _experimentalAllowEmitDeclarationOnly: true,
            },
            files: ['src/contact.ts'],
          }),
        },
        {
          path: '/src/contact.ts',
          content: `
            import {Component, NgModule} from '@angular/core';

            @Component({
              selector: 'app-contact',
              template: '',
            })
            class ContactComponent {}

            export {ContactComponent as Contact};

            const CONTACTS = [ContactComponent];

            @NgModule({
              imports: [CONTACTS],
              exports: [CONTACTS],
            })
            export class ContactModule {}
          `,
        },
      ],
      {optimize: false, format: false},
    );

    const isolatedContactTs = isolatedOutputs.find(
      (o) => o.path === '/out/src/contact.ts',
    )!.content;
    expect(isolatedContactTs).not.toMatch(/from ['"]\.\/contact['"]/);
    expect(isolatedContactTs).toContain(
      'static ɵmod: i0.ɵɵNgModuleDeclaration<ContactModule, never, [[typeof ContactComponent]], [[typeof ContactComponent]]>',
    );
  });

  it('avoids cyclic self-import when a locally declared aliased class is reached through a non-relative specifier', async () => {
    const prefixSharedSrc = `
      import {Contact} from 'google3/src/contact';
      export const CONTACTS = [Contact];
    `;
    const prefixOutputs = await runPipeline(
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
              baseUrl: '.',
              paths: {
                'google3/*': ['*'],
              },
              rootDirs: ['.'],
            },
            angularCompilerOptions: {
              workspaceName: 'google3',
              _useHostForImportGeneration: true,
              strictTemplates: true,
              onlyPublishPublicTypingsForNgModules: true,
            },
            files: ['src/shared.ts', 'src/contact.ts'],
          }),
        },
        {
          path: '/src/shared.ts',
          content: prefixSharedSrc,
        },
        {
          path: '/src/contact.ts',
          content: `
            import {Component, NgModule} from '@angular/core';
            import {CONTACTS} from './shared';

            @Component({
              selector: 'app-contact',
              template: '',
            })
            class ContactComponent {}

            export {ContactComponent as Contact};

            @NgModule({
              imports: [CONTACTS],
              exports: [CONTACTS],
            })
            export class ContactModule {}
          `,
        },
      ],
      {optimize: true, format: false},
    );

    const prefixOutByPath = new Map(prefixOutputs.map((o) => [o.path, o.content]));
    const prefixContactTs = prefixOutByPath.get('/out/src/contact.ts')!;
    expect(prefixContactTs).not.toMatch(/from ['"]google3\/src\/contact['"]/);
    expect(prefixContactTs).toContain(
      'static ɵmod: i0.ɵɵNgModuleDeclaration<ContactModule, never, never, [typeof ContactComponent]>',
    );

    const prefixEmit = typecheckAndEmit(
      {
        '/src/shared.ts': prefixSharedSrc,
        '/src/contact.ts': prefixContactTs,
      },
      {paths: {'google3/*': ['/*']}},
    );
    expect(
      prefixEmit.diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
    ).toEqual([]);
    const prefixDts = prefixEmit.emitted.get('/emit/contact.d.ts')!;
    expect(prefixDts).not.toMatch(/from ['"]google3\/src\/contact['"]/);
    expect(prefixDts).toContain(
      'static ɵmod: i0.ɵɵNgModuleDeclaration<ContactModule, never, never, [typeof ContactComponent]>',
    );

    const pathsSharedSrc = `
      import {Contact} from '@app/contact';
      export const CONTACTS = [Contact];
    `;
    const pathsOutputs = await runPipeline(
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
              baseUrl: '.',
              paths: {
                '@app/*': ['src/*'],
              },
            },
            files: ['src/shared.ts', 'src/contact.ts'],
          }),
        },
        {
          path: '/src/shared.ts',
          content: pathsSharedSrc,
        },
        {
          path: '/src/contact.ts',
          content: `
            import {Component, NgModule} from '@angular/core';
            import {CONTACTS} from './shared';

            @Component({
              selector: 'app-contact',
              template: '',
            })
            class ContactComponent {}

            export {ContactComponent as Contact};

            @NgModule({
              imports: [CONTACTS],
              exports: [CONTACTS],
            })
            export class ContactModule {}
          `,
        },
      ],
      {optimize: true, format: false},
    );

    const pathsOutByPath = new Map(pathsOutputs.map((o) => [o.path, o.content]));
    const pathsContactTs = pathsOutByPath.get('/out/src/contact.ts')!;
    expect(pathsContactTs).not.toMatch(/from ['"]@app\/contact['"]/);
    expect(pathsContactTs).toContain(
      'static ɵmod: i0.ɵɵNgModuleDeclaration<ContactModule, never, [typeof ContactComponent], [typeof ContactComponent]>',
    );

    const pathsEmit = typecheckAndEmit(
      {
        '/src/shared.ts': pathsSharedSrc,
        '/src/contact.ts': pathsContactTs,
      },
      {paths: {'@app/*': ['/src/*']}},
    );
    expect(
      pathsEmit.diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
    ).toEqual([]);
    const pathsDts = pathsEmit.emitted.get('/emit/contact.d.ts')!;
    expect(pathsDts).not.toMatch(/from ['"]@app\/contact['"]/);
    expect(pathsDts).toContain(
      'static ɵmod: i0.ɵɵNgModuleDeclaration<ContactModule, never, [typeof ContactComponent], [typeof ContactComponent]>',
    );
  });
});
