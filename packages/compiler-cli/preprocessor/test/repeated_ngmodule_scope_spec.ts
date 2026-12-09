/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {runPipeline, TestFile} from './utils.js';

function dtsLibFiles(): TestFile[] {
  return [
    {
      path: '/node_modules/dep/src/dep.d.ts',
      content: `
        import * as i0 from '@angular/core';
        export declare class Dep {
          static ɵcmp: i0.ɵɵComponentDeclaration<Dep, 'dep-cmp', never, {}, {}, never, never, true, never>;
        }
        export declare class DepPipe {
          static ɵpipe: i0.ɵɵPipeDeclaration<DepPipe, 'dep', true>;
          transform(v: unknown): unknown;
        }
      `,
    },
    {
      path: '/node_modules/dep/index.d.ts',
      content: `
        import * as i0 from '@angular/core';
        import * as i1 from './src/dep';
        export * from './src/dep';
        export declare class DepModule {
          static ɵmod: i0.ɵɵNgModuleDeclaration<DepModule, never, [typeof i1.Dep, typeof i1.DepPipe], [typeof i1.Dep, typeof i1.DepPipe]>;
          static ɵinj: i0.ɵɵInjectorDeclaration<DepModule>;
        }
      `,
    },
    {
      path: '/node_modules/dep/secondary/index.d.ts',
      content: `
        import * as i0 from '@angular/core';
        import * as i1 from '../src/dep';
        export * from '../src/dep';
        export declare class OtherModule {
          static ɵmod: i0.ɵɵNgModuleDeclaration<OtherModule, never, [typeof i1.Dep, typeof i1.DepPipe], [typeof i1.Dep, typeof i1.DepPipe]>;
          static ɵinj: i0.ɵɵInjectorDeclaration<OtherModule>;
        }
      `,
    },
    {
      path: '/node_modules/diamond/index.d.ts',
      content: `
        import * as i0 from '@angular/core';
        import * as a from 'dep';
        import * as b from 'dep/secondary';
        export declare class ViaPrimary {
          static ɵmod: i0.ɵɵNgModuleDeclaration<ViaPrimary, never, [typeof a.DepModule], [typeof a.DepModule]>;
        }
        export declare class ViaSecondary {
          static ɵmod: i0.ɵɵNgModuleDeclaration<ViaSecondary, never, [typeof b.OtherModule], [typeof b.OtherModule]>;
        }
        export declare class SameB {
          static ɵmod: i0.ɵɵNgModuleDeclaration<SameB, never, [typeof a.DepModule], [typeof a.DepModule]>;
        }
        export declare class DiamondPS {
          static ɵmod: i0.ɵɵNgModuleDeclaration<DiamondPS, never, [typeof ViaPrimary, typeof ViaSecondary], [typeof ViaPrimary, typeof ViaSecondary]>;
        }
        export declare class DiamondSP {
          static ɵmod: i0.ɵɵNgModuleDeclaration<DiamondSP, never, [typeof ViaSecondary, typeof ViaPrimary], [typeof ViaSecondary, typeof ViaPrimary]>;
        }
        export declare class DiamondSame {
          static ɵmod: i0.ɵɵNgModuleDeclaration<DiamondSame, never, [typeof ViaPrimary, typeof ViaSecondary, typeof SameB], [typeof ViaPrimary, typeof ViaSecondary, typeof SameB]>;
        }
      `,
    },
  ];
}

async function compile(
  sources: Record<string, string>,
  optimize = true,
  angularCompilerOptions: Record<string, unknown> = {},
): Promise<Map<string, string>> {
  const files: TestFile[] = [
    {
      path: '/tsconfig.json',
      content: JSON.stringify({
        compilerOptions: {
          target: 'es2022',
          module: 'esnext',
          moduleResolution: 'bundler',
          experimentalDecorators: true,
          strict: true,
        },
        angularCompilerOptions,
        files: Object.keys(sources).map((p) => (p.startsWith('/') ? p.slice(1) : p)),
      }),
    },
    ...dtsLibFiles(),
    ...Object.entries(sources).map(([path, content]) => ({
      path: path.startsWith('/') ? path : `/${path}`,
      content,
    })),
  ];
  const outputs = await runPipeline(files, {optimize, format: false});
  return new Map(outputs.map((o) => [o.path, o.content]));
}

describe('repeated NgModule references in compilation and export scopes', () => {
  it('overwrites earlier direct standalone imports when the same NgModule is imported again', async () => {
    const out = await compile({
      '/host.ts': `
        import {Component, NgModule} from '@angular/core';
        import {Dep, DepModule, DepPipe} from 'dep';

        @Component({selector: 'host', standalone: false, template: '<dep-cmp />{{1 | dep}}'})
        export class Host {}

        @NgModule({
          declarations: [Host],
          imports: [DepModule, Dep, DepPipe, DepModule],
        })
        export class HostModule {}
      `,
    });

    const js = out.get('/out/host.ts')!;
    expect(js).toContain("import * as i1 from 'dep';");
    expect(js).toContain('dependencies: [i1.Dep, i1.DepPipe]');
  });

  it('overwrites an intervening NgModule owning specifier when an earlier NgModule repeats', async () => {
    const out = await compile({
      '/host.ts': `
        import {Component, NgModule} from '@angular/core';
        import {DepModule} from 'dep';
        import {OtherModule} from 'dep/secondary';

        @Component({selector: 'host', standalone: false, template: '<dep-cmp />{{1 | dep}}'})
        export class Host {}

        @NgModule({
          declarations: [Host],
          imports: [DepModule, OtherModule, DepModule],
        })
        export class HostModule {}
      `,
    });

    const js = out.get('/out/host.ts')!;
    expect(js).toContain("import * as i1 from 'dep';");
    expect(js).not.toMatch(/import \* as i\d+ from ['"]dep\/secondary['"]/);
    expect(js).toContain('dependencies: [i1.Dep, i1.DepPipe]');
  });

  it('keeps repeated re-exports in source NgModule exports for both NgModule and standalone consumers', async () => {
    const out = await compile({
      '/mid.ts': `
        import {NgModule} from '@angular/core';
        import {DepModule} from 'dep';
        import {OtherModule} from 'dep/secondary';

        @NgModule({
          imports: [DepModule, OtherModule, DepModule],
          exports: [DepModule, OtherModule, DepModule],
        })
        export class MidModule {}
      `,
      '/ngmod_host.ts': `
        import {Component, NgModule} from '@angular/core';
        import {MidModule} from './mid';

        @Component({selector: 'ngmod-host', standalone: false, template: '<dep-cmp />{{1 | dep}}'})
        export class NgModHost {}

        @NgModule({declarations: [NgModHost], imports: [MidModule]})
        export class NgModHostModule {}
      `,
      '/standalone_host.ts': `
        import {Component} from '@angular/core';
        import {MidModule} from './mid';

        @Component({selector: 'standalone-host', imports: [MidModule], template: '<dep-cmp />{{1 | dep}}'})
        export class StandaloneHost {}
      `,
    });

    const ngmodJs = out.get('/out/ngmod_host.ts')!;
    expect(ngmodJs).toContain("import * as i1 from 'dep';");
    expect(ngmodJs).not.toContain("'dep/secondary'");

    const standaloneJs = out.get('/out/standalone_host.ts')!;
    expect(standaloneJs).toContain("import * as i1 from 'dep';");
    expect(standaloneJs).not.toContain("'dep/secondary'");
  });

  it('matches ngtsc diamond resolution: first-wins for standalone, last-wins for NgModule', async () => {
    const out = await compile({
      '/hosts.ts': `
        import {Component, NgModule} from '@angular/core';
        import {DiamondPS, DiamondSP, DiamondSame} from 'diamond';

        @Component({selector: 's-ps', imports: [DiamondPS], template: '<dep-cmp />{{1 | dep}}'})
        export class StandalonePS {}

        @Component({selector: 's-sp', imports: [DiamondSP], template: '<dep-cmp />{{1 | dep}}'})
        export class StandaloneSP {}

        @Component({selector: 's-same', imports: [DiamondSame], template: '<dep-cmp />{{1 | dep}}'})
        export class StandaloneSame {}

        @Component({selector: 'm-ps', standalone: false, template: '<dep-cmp />{{1 | dep}}'})
        export class ModHostPS {}

        @NgModule({declarations: [ModHostPS], imports: [DiamondPS]})
        export class ModPS {}
      `,
    });

    const js = out.get('/out/hosts.ts')!;
    // Extract each component's `dependencies: [...]` list in source order.
    const depsMatches = [...js.matchAll(/dependencies:\s*\[([^\]]+)\]/g)].map((m) => m[1]);
    expect(depsMatches.length).toBe(4);
    const importMap = new Map(
      [...js.matchAll(/import \* as (i\d+) from '([^']+)';/g)].map((m) => [m[1], m[2]]),
    );
    const specifierFor = (depList: string): string => {
      const m = /\b(i\d+)\.Dep\b/.exec(depList)!;
      return importMap.get(m[1])!;
    };
    expect(specifierFor(depsMatches[0])).toBe('dep'); // StandalonePS: first wins
    expect(specifierFor(depsMatches[1])).toBe('dep/secondary'); // StandaloneSP: first wins
    expect(specifierFor(depsMatches[2])).toBe('dep'); // StandaloneSame: first wins
    expect(specifierFor(depsMatches[3])).toBe('dep/secondary'); // ModPS: last wins
  });

  it('preserves first-insertion position when a source NgModule repeats in local compilation mode', async () => {
    const out = await compile(
      {
        '/pipe_a.ts': `
          import {NgModule, Pipe} from '@angular/core';
          @Pipe({name: 'shared', standalone: false})
          export class PipeA { transform(v: unknown) { return v; } }
          @NgModule({declarations: [PipeA], exports: [PipeA]})
          export class ModA {}
        `,
        '/pipe_b.ts': `
          import {NgModule, Pipe} from '@angular/core';
          @Pipe({name: 'shared', standalone: false})
          export class PipeB { transform(v: unknown) { return v; } }
          @NgModule({declarations: [PipeB], exports: [PipeB]})
          export class ModB {}
        `,
        '/host.ts': `
          import {Component} from '@angular/core';
          @Component({selector: 'host', standalone: false, template: '{{1 | shared}}'})
          export class Host {}
        `,
        '/host.module.ts': `
          import {NgModule} from '@angular/core';
          import {Host} from './host';
          import {ModA} from './pipe_a';
          import {ModB} from './pipe_b';
          @NgModule({declarations: [Host], imports: [ModA, ModB, ModA]})
          export class HostModule {}
        `,
      },
      false,
      {generateExtraImportsInLocalMode: true},
    );

    // Repeating ModA updates PipeA at index 0 in place rather than moving it after PipeB at
    // index 1 (JavaScript Map::set insertion order), so PipeB remains the last 'shared' pipe.
    const hostJs = out.get('/out/host.ts')!;
    expect(hostJs).toContain("import './pipe_b';");
    expect(hostJs).not.toContain("import './pipe_a';");
  });
});
