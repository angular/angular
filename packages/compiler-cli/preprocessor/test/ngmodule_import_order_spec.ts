/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {runPipeline, TestFile} from './utils.js';

function makeTsconfig(
  fileNames: string[],
  angularCompilerOptions: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    compilerOptions: {
      target: 'es2022',
      module: 'esnext',
      moduleResolution: 'bundler',
      experimentalDecorators: true,
      strict: true,
    },
    files: fileNames.map((f) => (f.startsWith('/') ? f.slice(1) : f)),
    angularCompilerOptions,
  });
}

async function compileFiles(
  files: Record<string, string>,
  angularCompilerOptions: Record<string, unknown> = {},
): Promise<Map<string, string>> {
  const testFiles: TestFile[] = [
    {
      path: '/tsconfig.json',
      content: makeTsconfig(Object.keys(files), angularCompilerOptions),
    },
    ...Object.entries(files).map(([p, content]) => ({
      path: p.startsWith('/') ? p : `/${p}`,
      content,
    })),
  ];

  const errors: string[] = [];
  const outputs = await runPipeline(testFiles, {
    optimize: true,
    format: false,
    errors,
  });
  expect(errors).toEqual([]);

  const map = new Map<string, string>();
  for (const out of outputs) {
    map.set(out.path, out.content);
  }
  return map;
}

function syntheticImports(source: string): Array<{alias: string; specifier: string}> {
  const result: Array<{alias: string; specifier: string}> = [];
  for (const match of source.matchAll(/import \* as (i\d+) from '([^']+)';/g)) {
    result.push({alias: match[1], specifier: match[2]});
  }
  return result;
}

describe('NgModule synthetic import ordering', () => {
  it('allocates synthetic imports in declarations -> imports -> exports order under onlyPublishPublicTypingsForNgModules', async () => {
    const outputs = await compileFiles(
      {
        '/decl.ts': `
          import {Directive} from '@angular/core';
          @Directive({selector: '[declDir]', standalone: false})
          export class DeclDir {}
        `,
        '/minimap.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'minimap', template: ''})
          export class MinimapCmp {}
        `,
        '/selection.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'selection', template: ''})
          export class SelectionCmp {}
        `,
        '/providers.ts': `
          import {DeclDir} from './decl';
          import {MinimapCmp} from './minimap';
          import {SelectionCmp} from './selection';
          export const DECL_GROUP = [DeclDir];
          export const MINIMAP_GROUP = [MinimapCmp];
          export const SELECTION_GROUP = [SelectionCmp];
        `,
        '/app.module.ts': `
          import {NgModule} from '@angular/core';
          import {DECL_GROUP, MINIMAP_GROUP, SELECTION_GROUP} from './providers';

          @NgModule({
            declarations: [...DECL_GROUP],
            imports: [...MINIMAP_GROUP, ...SELECTION_GROUP],
            exports: [...SELECTION_GROUP, ...MINIMAP_GROUP, ...DECL_GROUP],
          })
          export class AppModule {}
        `,
      },
      {onlyPublishPublicTypingsForNgModules: true},
    );

    const out = outputs.get('/out/app.module.ts')!;
    expect(syntheticImports(out)).toEqual([
      {alias: 'i0', specifier: '@angular/core'},
      {alias: 'i1', specifier: './decl'},
      {alias: 'i2', specifier: './minimap'},
      {alias: 'i3', specifier: './selection'},
    ]);

    // ɵmod's .d.ts type still omits imports (`never`) and keeps exports in declared order.
    expect(out).toContain(
      'static ɵmod: i0.ɵɵNgModuleDeclaration<AppModule, [typeof i1.DeclDir], never, [typeof i3.SelectionCmp, typeof i2.MinimapCmp, typeof i1.DeclDir]>',
    );
  });

  it('matches ngtsc import order without onlyPublishPublicTypingsForNgModules and reuses aliases in ɵinj.imports', async () => {
    const outputs = await compileFiles({
      '/decl.ts': `
        import {Directive} from '@angular/core';
        @Directive({selector: '[declDir]', standalone: false})
        export class DeclDir {}
      `,
      '/minimap.ts': `
        import {Component} from '@angular/core';
        @Component({selector: 'minimap', template: ''})
        export class MinimapCmp {}
      `,
      '/extra.module.ts': `
        import {NgModule} from '@angular/core';
        @NgModule({})
        export class ExtraModule {}
      `,
      '/selection.ts': `
        import {Component} from '@angular/core';
        @Component({selector: 'selection', template: ''})
        export class SelectionCmp {}
      `,
      '/providers.ts': `
        import {DeclDir} from './decl';
        import {ExtraModule} from './extra.module';
        import {MinimapCmp} from './minimap';
        import {SelectionCmp} from './selection';
        export const DECL_GROUP = [DeclDir];
        export const MIXED_GROUP = [MinimapCmp, ExtraModule];
        export const SELECTION_GROUP = [SelectionCmp];
      `,
      '/app.module.ts': `
        import {NgModule} from '@angular/core';
        import {DECL_GROUP, MIXED_GROUP, SELECTION_GROUP} from './providers';

        @NgModule({
          declarations: [...DECL_GROUP],
          imports: [...MIXED_GROUP, ...SELECTION_GROUP],
          exports: [...SELECTION_GROUP, ...MIXED_GROUP, ...DECL_GROUP],
        })
        export class AppModule {}
      `,
    });

    const out = outputs.get('/out/app.module.ts')!;
    expect(syntheticImports(out)).toEqual([
      {alias: 'i0', specifier: '@angular/core'},
      {alias: 'i1', specifier: './decl'},
      {alias: 'i2', specifier: './minimap'},
      {alias: 'i3', specifier: './extra.module'},
      {alias: 'i4', specifier: './selection'},
    ]);
    expect(out).toContain('i0.ɵɵdefineInjector({imports: [i3.ExtraModule, i3.ExtraModule]})');
    expect(out).toContain(
      'static ɵmod: i0.ɵɵNgModuleDeclaration<AppModule, [typeof i1.DeclDir], [typeof i2.MinimapCmp, typeof i3.ExtraModule, typeof i4.SelectionCmp], [typeof i4.SelectionCmp, typeof i2.MinimapCmp, typeof i3.ExtraModule, typeof i1.DeclDir]>',
    );
  });

  it('allocates ɵinj.imports before type-only ɵmod imports when supportJitMode is false', async () => {
    const outputs = await compileFiles(
      {
        '/standalone.ts': `
          import {Directive} from '@angular/core';
          @Directive({selector: '[standaloneDir]'})
          export class StandaloneDir {}
        `,
        '/mod_a.ts': `
          import {NgModule} from '@angular/core';
          @NgModule({})
          export class ModA {}
        `,
        '/mod_b.ts': `
          import {NgModule} from '@angular/core';
          @NgModule({})
          export class ModB {}
        `,
        '/providers.ts': `
          import {ModA} from './mod_a';
          import {ModB} from './mod_b';
          import {StandaloneDir} from './standalone';
          export const GROUP_A = [StandaloneDir, ModA];
          export const GROUP_B = [StandaloneDir, ModB];
        `,
        '/app.module.ts': `
          import {NgModule} from '@angular/core';
          import {GROUP_A, GROUP_B} from './providers';

          @NgModule({
            imports: [...GROUP_A, ...GROUP_B],
            exports: [...GROUP_B, ...GROUP_A],
          })
          export class AppModule {}
        `,
      },
      {onlyPublishPublicTypingsForNgModules: true, supportJitMode: false},
    );

    const out = outputs.get('/out/app.module.ts')!;
    expect(out).not.toContain('ɵɵsetNgModuleScope');
    // Runtime ɵinj.imports allocates ModA then ModB first; type-only StandaloneDir comes last.
    expect(syntheticImports(out)).toEqual([
      {alias: 'i0', specifier: '@angular/core'},
      {alias: 'i1', specifier: './mod_a'},
      {alias: 'i2', specifier: './mod_b'},
      {alias: 'i3', specifier: './standalone'},
    ]);
    expect(out).toContain('i0.ɵɵdefineInjector({imports: [i1.ModA, i2.ModB, i2.ModB, i1.ModA]})');
  });

  it('allocates all runtime imports across multiple classes before type-only imports', async () => {
    const outputs = await compileFiles(
      {
        '/aliased.ts': `
          import {Directive} from '@angular/core';
          @Directive({selector: '[aliasedDir]', standalone: false})
          export class AliasedDir {}
        `,
        '/other.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'other-cmp', template: ''})
          export class OtherCmp {}
        `,
        '/providers.ts': `
          import {AliasedDir} from './aliased';
          import {OtherCmp} from './other';
          export const OTHER_GROUP = [OtherCmp];
          export const ALIASED_GROUP = [AliasedDir];
        `,
        '/modules.ts': `
          import {NgModule} from '@angular/core';
          import {AliasedDir as LocalDir} from './aliased';
          import {OTHER_GROUP, ALIASED_GROUP} from './providers';

          @NgModule({
            declarations: [LocalDir],
            exports: [LocalDir],
          })
          export class FirstModule {}

          @NgModule({
            imports: [...OTHER_GROUP],
            exports: [...ALIASED_GROUP],
          })
          export class SecondModule {}
        `,
      },
      {onlyPublishPublicTypingsForNgModules: true},
    );

    const out = outputs.get('/out/modules.ts')!;
    // FirstModule uses LocalDir at runtime and only needs a synthetic namespace for its `.d.ts`
    // type (`typeof i2.AliasedDir`). SecondModule's runtime imports `./other` before `./aliased`,
    // so `./other` must be allocated before `./aliased`.
    expect(syntheticImports(out)).toEqual([
      {alias: 'i0', specifier: '@angular/core'},
      {alias: 'i1', specifier: './other'},
      {alias: 'i2', specifier: './aliased'},
    ]);
    expect(out).toContain(
      'static ɵmod: i0.ɵɵNgModuleDeclaration<FirstModule, [typeof i2.AliasedDir], never, [typeof i2.AliasedDir]>',
    );
  });
});
