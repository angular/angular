/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {runPipeline, type TestFile} from './utils.js';

const ICON_DTS: TestFile = {
  path: '/icon.d.ts',
  content: `
    import * as i0 from '@angular/core';

    export declare class ExtStandaloneComp {
      static ɵcmp: i0.ɵɵComponentDeclaration<
        ExtStandaloneComp,
        'ext-standalone',
        never,
        {},
        {},
        never,
        never,
        true,
        never
      >;
    }

    export declare class UnusedIcon {
      static ɵcmp: i0.ɵɵComponentDeclaration<
        UnusedIcon,
        'unused-icon',
        never,
        {},
        {},
        never,
        never,
        true,
        never
      >;
    }
  `,
};

const REEXPORT_MOD: TestFile = {
  path: '/reexport_mod.ts',
  content: `
    import {Directive, NgModule} from '@angular/core';

    @Directive({selector: '[reexportDir]', standalone: false})
    export class ReexportDir {}

    @NgModule({declarations: [ReexportDir], exports: [ReexportDir]})
    export class ReexportModule {}
  `,
};

async function compileApp(appContent: string, extraFiles: TestFile[] = []): Promise<string> {
  const tsFiles = [
    'app.ts',
    ...extraFiles.filter((f) => !f.path.endsWith('.d.ts')).map((f) => f.path.slice(1)),
  ];
  const files: TestFile[] = [
    {
      path: '/tsconfig.json',
      content: JSON.stringify({
        compilerOptions: {strict: true},
        files: tsFiles,
      }),
    },
    ICON_DTS,
    ...extraFiles,
    {
      path: '/app.ts',
      content: appContent,
    },
  ];
  const outputs = await runPipeline(files, {optimize: true});
  const emitted = outputs.find((o) => o.path === '/out/app.ts');
  expect(emitted).toBeDefined('app.ts should be emitted');
  return emitted!.content;
}

describe('forward-ref closure emission uses local expression span', () => {
  it('emits plain dependencies array when const IMPORTS is declared before @Component and @NgModule is after', async () => {
    const output = await compileApp(`
      import {Component, NgModule} from '@angular/core';
      import {ExtStandaloneComp} from './icon';

      const COMPONENT_IMPORTS = [ExtStandaloneComp];

      @Component({
        selector: 'app-cmp',
        template: '<ext-standalone></ext-standalone>',
        standalone: false,
      })
      export class AppCmp {}

      @NgModule({
        imports: [COMPONENT_IMPORTS],
        declarations: [AppCmp],
        exports: [AppCmp],
      })
      export class AppModule {}
    `);

    expect(output).toContain('dependencies: [ExtStandaloneComp]');
    expect(output).not.toMatch(/dependencies:\s*\(\).*=>/);
  });

  it('wraps dependencies in closure when @NgModule directly references imported standalone component after @Component', async () => {
    const output = await compileApp(`
      import {Component, NgModule} from '@angular/core';
      import {ExtStandaloneComp} from './icon';

      @Component({
        selector: 'app-cmp',
        template: '<ext-standalone></ext-standalone>',
        standalone: false,
      })
      export class AppCmp {}

      @NgModule({
        imports: [ExtStandaloneComp],
        declarations: [AppCmp],
      })
      export class AppModule {}
    `);

    expect(output).toMatch(/dependencies:\s*\(\)(?::\s*any)?\s*=>\s*\[ExtStandaloneComp\]/);
  });

  it('wraps dependencies in closure when const IMPORTS is declared after @Component', async () => {
    const output = await compileApp(`
      import {Component, NgModule} from '@angular/core';
      import {ExtStandaloneComp} from './icon';

      @Component({
        selector: 'app-cmp',
        template: '<ext-standalone></ext-standalone>',
        standalone: false,
      })
      export class AppCmp {}

      const COMPONENT_IMPORTS = [ExtStandaloneComp];

      @NgModule({
        imports: [COMPONENT_IMPORTS],
        declarations: [AppCmp],
      })
      export class AppModule {}
    `);

    expect(output).toMatch(/dependencies:\s*\(\)(?::\s*any)?\s*=>\s*\[ExtStandaloneComp\]/);
  });

  it('still wraps dependencies in closure for same-file directive declared after @Component even via earlier const array', async () => {
    const output = await compileApp(`
      import {Component, Directive, NgModule} from '@angular/core';

      const DECLS = [LateDir];

      @Component({
        selector: 'app-cmp',
        template: '<div lateDir></div>',
        standalone: false,
      })
      export class AppCmp {}

      @Directive({selector: '[lateDir]', standalone: false})
      export class LateDir {}

      @NgModule({
        declarations: [AppCmp, DECLS],
      })
      export class AppModule {}
    `);

    expect(output).toMatch(/dependencies:\s*\(\)(?::\s*any)?\s*=>\s*\[LateDir\]/);
  });

  it('emits plain dependencies array for directive re-exported by imported NgModule without local alias', async () => {
    const output = await compileApp(
      `
      import {Component, NgModule} from '@angular/core';
      import {ReexportModule} from './reexport_mod';

      @Component({
        selector: 'app-cmp',
        template: '<div reexportDir></div>',
        standalone: false,
      })
      export class AppCmp {}

      @NgModule({
        imports: [ReexportModule],
        declarations: [AppCmp],
      })
      export class AppModule {}
    `,
      [REEXPORT_MOD],
    );

    expect(output).toMatch(/dependencies:\s*\[i\d+\.ReexportDir\]/);
    expect(output).not.toMatch(/dependencies:\s*\(\).*=>/);
  });

  it('handles namespace-imported standalone components based on local expression position', async () => {
    const earlyOutput = await compileApp(`
      import {Component, NgModule} from '@angular/core';
      import * as icons from './icon';

      const COMPONENT_IMPORTS = [icons.ExtStandaloneComp];

      @Component({
        selector: 'app-cmp',
        template: '<ext-standalone></ext-standalone>',
        standalone: false,
      })
      export class AppCmp {}

      @NgModule({
        imports: [COMPONENT_IMPORTS],
        declarations: [AppCmp],
      })
      export class AppModule {}
    `);

    expect(earlyOutput).toContain('dependencies: [icons.ExtStandaloneComp]');
    expect(earlyOutput).not.toMatch(/dependencies:\s*\(\).*=>/);

    const lateOutput = await compileApp(`
      import {Component, NgModule} from '@angular/core';
      import * as icons from './icon';

      @Component({
        selector: 'app-cmp',
        template: '<ext-standalone></ext-standalone>',
        standalone: false,
      })
      export class AppCmp {}

      @NgModule({
        imports: [icons.ExtStandaloneComp],
        declarations: [AppCmp],
      })
      export class AppModule {}
    `);

    expect(lateOutput).toMatch(
      /dependencies:\s*\(\)(?::\s*any)?\s*=>\s*\[icons\.ExtStandaloneComp\]/,
    );
  });

  it('handles standalone component imports from const arrays before vs after @Component', async () => {
    const earlyOutput = await compileApp(`
      import {Component} from '@angular/core';
      import {ExtStandaloneComp} from './icon';

      const IMPORTS = [ExtStandaloneComp];

      @Component({
        selector: 'app-cmp',
        standalone: true,
        imports: [IMPORTS],
        template: '<ext-standalone></ext-standalone>',
      })
      export class AppCmp {}
    `);

    expect(earlyOutput).toContain('dependencies: [ExtStandaloneComp]');
    expect(earlyOutput).not.toMatch(/dependencies:\s*\(\).*=>/);

    const lateOutput = await compileApp(`
      import {Component} from '@angular/core';
      import {ExtStandaloneComp} from './icon';

      @Component({
        selector: 'app-cmp',
        standalone: true,
        imports: [IMPORTS],
        template: '<ext-standalone></ext-standalone>',
      })
      export class AppCmp {}

      const IMPORTS = [ExtStandaloneComp];
    `);

    expect(lateOutput).toMatch(/dependencies:\s*\(\)(?::\s*any)?\s*=>\s*\[ExtStandaloneComp\]/);
  });

  it('does not wrap dependencies in closure when only an unused standalone import is in a late const array', async () => {
    const unusedLateConstOutput = await compileApp(`
      import {Component} from '@angular/core';
      import {ExtStandaloneComp, UnusedIcon} from './icon';

      @Component({
        selector: 'app-cmp',
        standalone: true,
        imports: [ExtStandaloneComp, LATE_UNUSED],
        template: '<ext-standalone></ext-standalone>',
      })
      export class AppCmp {}

      const LATE_UNUSED = [UnusedIcon];
    `);

    expect(unusedLateConstOutput).toContain('dependencies: [ExtStandaloneComp]');
    expect(unusedLateConstOutput).not.toMatch(/dependencies:\s*\(\).*=>/);

    const explicitForwardRefOutput = await compileApp(`
      import {Component, forwardRef} from '@angular/core';
      import {ExtStandaloneComp, UnusedIcon} from './icon';

      @Component({
        selector: 'app-cmp',
        standalone: true,
        imports: [ExtStandaloneComp, forwardRef(() => UnusedIcon)],
        template: '<ext-standalone></ext-standalone>',
      })
      export class AppCmp {}
    `);

    expect(explicitForwardRefOutput).toMatch(
      /dependencies:\s*\(\)(?::\s*any)?\s*=>\s*\[ExtStandaloneComp\]/,
    );
  });

  it('uses inner namespace-member expression span when wrapped in object property or array index access', async () => {
    const earlyObjOutput = await compileApp(`
      import {Component, NgModule} from '@angular/core';
      import * as icons from './icon';

      const EARLY = {icon: icons.ExtStandaloneComp};

      @Component({
        selector: 'app-cmp',
        template: '<ext-standalone></ext-standalone>',
        standalone: false,
      })
      export class AppCmp {}

      @NgModule({
        imports: [EARLY.icon],
        declarations: [AppCmp],
      })
      export class AppModule {}
    `);

    expect(earlyObjOutput).toContain('dependencies: [icons.ExtStandaloneComp]');
    expect(earlyObjOutput).not.toMatch(/dependencies:\s*\(\).*=>/);

    const lateIndexOutput = await compileApp(`
      import {Component} from '@angular/core';
      import * as icons from './icon';

      @Component({
        selector: 'app-cmp',
        standalone: true,
        imports: [LATE[0]],
        template: '<ext-standalone></ext-standalone>',
      })
      export class AppCmp {}

      const LATE = [icons.ExtStandaloneComp];
    `);

    expect(lateIndexOutput).toMatch(
      /dependencies:\s*\(\)(?::\s*any)?\s*=>\s*\[icons\.ExtStandaloneComp\]/,
    );
  });

  it('wraps dependencies in closure only when a late-exported NgModule declaration is used by a standalone component', async () => {
    const usedOutput = await compileApp(`
      import {Component, NgModule} from '@angular/core';
      import {ExtStandaloneComp} from './icon';

      @NgModule({
        imports: [LATE],
        exports: [LATE],
      })
      export class EarlyMod {}

      @Component({
        selector: 'app-cmp',
        standalone: true,
        imports: [EarlyMod],
        template: '<ext-standalone></ext-standalone>',
      })
      export class AppCmp {}

      const LATE = [ExtStandaloneComp];
    `);

    expect(usedOutput).toMatch(
      /dependencies:\s*\(\)(?::\s*any)?\s*=>\s*\[EarlyMod,\s*ExtStandaloneComp\]/,
    );

    const unusedOutput = await compileApp(`
      import {Component, NgModule} from '@angular/core';
      import {ExtStandaloneComp} from './icon';

      @NgModule({
        imports: [LATE],
        exports: [LATE],
      })
      export class EarlyMod {}

      @Component({
        selector: 'app-cmp',
        standalone: true,
        imports: [EarlyMod],
        template: '',
      })
      export class AppCmp {}

      const LATE = [ExtStandaloneComp];
    `);

    expect(unusedOutput).toContain('dependencies: [EarlyMod]');
    expect(unusedOutput).not.toMatch(/dependencies:\s*\(\).*=>/);
  });
});
