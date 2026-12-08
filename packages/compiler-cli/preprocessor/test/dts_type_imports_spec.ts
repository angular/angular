/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {runPipeline, TestFile} from './utils.js';

function makeTsconfig(fileNames: string[]): string {
  return JSON.stringify({
    compilerOptions: {
      target: 'es2022',
      module: 'esnext',
      moduleResolution: 'bundler',
      declaration: true,
      experimentalDecorators: true,
      strict: true,
    },
    files: fileNames,
  });
}

describe('ngp .d.ts type references that cannot be imported', () => {
  it('keeps script .d.ts globals the file names itself as bare identifiers', async () => {
    const closureDts = `
      type AmbientFacDecl<T, C> = import('@angular/core').ɵɵFactoryDeclaration<T, C>;
      type AmbientDirDecl<T, S, E, I, O, Q, C, St extends boolean, H> =
        import('@angular/core').ɵɵDirectiveDeclaration<T, S, E, I, O, Q, C, St, H>;
      type AmbientModDecl<T, D, I, E> = import('@angular/core').ɵɵNgModuleDeclaration<T, D, I, E>;
      type AmbientInjDecl<T> = import('@angular/core').ɵɵInjectorDeclaration<T>;

      declare class GlobalDir {
        static ɵfac: AmbientFacDecl<GlobalDir, never>;
        static ɵdir: AmbientDirDecl<
          GlobalDir,
          '[globalDir]',
          never,
          {},
          {},
          never,
          never,
          true,
          never
        >;
      }

      declare class GlobalMod {
        static ɵfac: AmbientFacDecl<GlobalMod, never>;
        static ɵmod: AmbientModDecl<GlobalMod, never, never, never>;
        static ɵinj: AmbientInjDecl<GlobalMod>;
      }
    `;

    const testFiles: TestFile[] = [
      {
        path: '/tsconfig.json',
        content: makeTsconfig(['closure.lib.d.ts', 'app.ts']),
      },
      {
        path: '/closure.lib.d.ts',
        content: closureDts,
      },
      {
        path: '/app.ts',
        content: `
          import {Component, NgModule} from '@angular/core';

          @Component({
            selector: 'ambient-host-comp',
            template: '',
            hostDirectives: [GlobalDir],
          })
          export class AmbientHostComp {}

          @NgModule({
            imports: [GlobalMod],
            exports: [GlobalMod],
          })
          export class AmbientConsumerModule {}
        `,
      },
    ];

    const outputs = await runPipeline(testFiles, {optimize: true});
    const out = outputs.find((o) => o.path === '/out/app.ts')!.content;

    // Never an import of the script `.d.ts` file, which is not a module.
    expect(out).not.toContain('closure.lib');

    // The globals keep the name the author wrote, in types and in runtime expressions.
    expect(out).toContain('[{ directive: typeof GlobalDir; inputs: {}; outputs: {} }]');
    expect(out).toContain('ɵɵHostDirectivesFeature([GlobalDir])');
    expect(out).toContain('[typeof GlobalMod]');
    expect(out).toContain('ɵɵdefineInjector({ imports: [GlobalMod, GlobalMod] })');
  });

  it('reports NG3004 for ambient script .d.ts globals reached through another file, like ngtsc', async () => {
    const closureDts = `
      type AmbientFacDecl<T, C> = import('@angular/core').ɵɵFactoryDeclaration<T, C>;
      type AmbientDirDecl<T, S, E, I, O, Q, C, St extends boolean, H> =
        import('@angular/core').ɵɵDirectiveDeclaration<T, S, E, I, O, Q, C, St, H>;
      type AmbientModDecl<T, D, I, E> = import('@angular/core').ɵɵNgModuleDeclaration<T, D, I, E>;
      type AmbientInjDecl<T> = import('@angular/core').ɵɵInjectorDeclaration<T>;

      declare class GlobalDir {
        static ɵfac: AmbientFacDecl<GlobalDir, never>;
        static ɵdir: AmbientDirDecl<
          GlobalDir,
          '[globalDir]',
          never,
          {},
          {},
          never,
          never,
          true,
          never
        >;
      }

      declare class GlobalWidgetDir {
        static ɵfac: AmbientFacDecl<GlobalWidgetDir, never>;
        static ɵdir: AmbientDirDecl<
          GlobalWidgetDir,
          '[global-widget]',
          never,
          {},
          {},
          never,
          never,
          false,
          never
        >;
      }

      declare class GlobalMod {
        static ɵfac: AmbientFacDecl<GlobalMod, never>;
        static ɵmod: AmbientModDecl<GlobalMod, [typeof GlobalWidgetDir], never, [typeof GlobalWidgetDir]>;
        static ɵinj: AmbientInjDecl<GlobalMod>;
      }
    `;

    const testFiles: TestFile[] = [
      {
        path: '/tsconfig.json',
        content: makeTsconfig(['closure.lib.d.ts', 'other.ts', 'app.ts']),
      },
      {
        path: '/closure.lib.d.ts',
        content: closureDts,
      },
      {
        path: '/other.ts',
        content: `
          export const OTHER_HOST_DIRS = [GlobalDir];
          export const OTHER_MODS = [GlobalMod];
        `,
      },
      {
        path: '/app.ts',
        content: `
          import {Component, NgModule} from '@angular/core';
          import {OTHER_HOST_DIRS, OTHER_MODS} from './other';

          @Component({
            selector: 'indirect-host-comp',
            template: '',
            hostDirectives: OTHER_HOST_DIRS,
          })
          export class IndirectHostComp {}

          @Component({
            selector: 'widget-user-comp',
            template: '<div global-widget></div>',
            standalone: false,
          })
          export class WidgetUserComp {}

          @NgModule({
            declarations: [WidgetUserComp],
            imports: [OTHER_MODS],
          })
          export class IndirectAmbientModule {}
        `,
      },
    ];

    const outputs = await runPipeline(testFiles, {optimize: true, format: false});
    const diagsRaw = outputs.find((o) => o.path === '/tsconfig.ngdiag.json')?.content;
    expect(diagsRaw).toBeDefined();
    const {diagnostics} = JSON.parse(diagsRaw!) as {
      diagnostics: Array<{code: number; messageText: string}>;
    };

    // `app.ts` never names these globals, so the only way to reach them would be an import of
    // `closure.lib.d.ts`, which is not a module.
    expect(diagnostics.map((d) => d.code)).toEqual([3004, 3004, 3004]);
    expect(diagnostics.map((d) => d.messageText).sort()).toEqual([
      'Unable to import a class referenced by IndirectAmbientModule. The symbol GlobalMod is not exported from /closure.lib.d.ts.',
      'Unable to import class GlobalDir.',
      'Unable to import symbol GlobalWidgetDir. The symbol GlobalWidgetDir is not exported from /closure.lib.d.ts.',
    ]);
  });

  it('reports NG3004 without throwing for unexported cross-file hostDirectives in semantic mode', async () => {
    const testFiles: TestFile[] = [
      {
        path: '/tsconfig.json',
        content: makeTsconfig(['other.ts', 'app.ts']),
      },
      {
        path: '/other.ts',
        content: `
          import {Directive} from '@angular/core';

          @Directive({
            selector: '[hiddenDir]',
          })
          class HiddenDir {}

          @Directive({
            selector: '[hiddenNonStandalone]',
            standalone: false,
          })
          class HiddenNonStandaloneDir {}

          class HiddenPlainClass {}

          export const HOST_DIRS = [HiddenDir, HiddenNonStandaloneDir, HiddenPlainClass];
        `,
      },
      {
        path: '/app.ts',
        content: `
          import {Component} from '@angular/core';
          import {HOST_DIRS} from './other';

          @Component({
            selector: 'app-comp',
            template: '',
            hostDirectives: HOST_DIRS,
          })
          export class AppComp {}
        `,
      },
    ];

    const outputs = await runPipeline(testFiles, {optimize: true, format: false});
    const outMap = new Map(outputs.map((o) => [o.path, o.content]));

    const diagsRaw = outMap.get('/tsconfig.ngdiag.json');
    expect(diagsRaw).toBeDefined();
    const {diagnostics} = JSON.parse(diagsRaw!) as {
      diagnostics: Array<{code: number; messageText: string}>;
    };
    expect(diagnostics.map((d) => ({code: d.code, messageText: d.messageText}))).toEqual([
      {code: 3004, messageText: 'Unable to import class HiddenDir.'},
      {code: 3004, messageText: 'Unable to import class HiddenNonStandaloneDir.'},
      {code: 3004, messageText: 'Unable to import class HiddenPlainClass.'},
    ]);
  });
});
