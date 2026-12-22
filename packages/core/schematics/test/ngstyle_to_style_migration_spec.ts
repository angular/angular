/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {normalize, virtualFs} from '@angular-devkit/core';
import {SchematicTestRunner, UnitTestTree} from '@angular-devkit/schematics/testing';
import {TempScopedNodeJsSyncHost} from '@angular-devkit/core/node/testing';
import {HostTree} from '@angular-devkit/schematics';
import {resolve} from 'path';

describe('NgStyle migration', () => {
  let runner: SchematicTestRunner;
  let host: TempScopedNodeJsSyncHost;
  let tree: UnitTestTree;

  function writeFile(filePath: string, contents: string) {
    host.sync.write(normalize(filePath), virtualFs.stringToFileBuffer(contents));
  }

  function runMigration(options?: {path?: string; bestEffortMode?: boolean}) {
    return runner.runSchematic('ngstyle-to-style', options, tree);
  }

  const collectionJsonPath = resolve('../collection.json');
  beforeEach(() => {
    runner = new SchematicTestRunner('test', collectionJsonPath);
    host = new TempScopedNodeJsSyncHost();
    tree = new UnitTestTree(new HostTree(host));
    writeFile('/tsconfig.json', '{}');
    writeFile(
      '/angular.json',
      JSON.stringify({
        version: 1,
        projects: {t: {root: '', architect: {build: {options: {tsConfig: './tsconfig.json'}}}}},
      }),
    );
  });

  it('should handle a file that is present in multiple projects', async () => {
    writeFile('/tsconfig-2.json', '{}');
    writeFile(
      '/angular.json',
      JSON.stringify({
        version: 1,
        projects: {
          a: {root: '', architect: {build: {options: {tsConfig: './tsconfig.json'}}}},
          b: {root: '', architect: {build: {options: {tsConfig: './tsconfig-2.json'}}}},
        },
      }),
    );

    writeFile(
      '/app.component.ts',
      `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        template: \`
          <div [ngStyle]="{'background': 'red'}">
            <p>it works</p>
          </div>
        \` })
        export class Cmp {}
      `,
    );

    await runMigration();

    const content = tree.readContent('/app.component.ts');

    expect(content).toContain(`<div [style.background]="'red'">`);
  });

  describe('No change cases', () => {
    it('should not change static HTML elements', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        template: \`
          <button id="123"></button>
        \` })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');
      expect(content).toContain('<button id="123"></button>');
    });

    it('should not change existing [style] bindings', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';

        @Component({
        template: \`
          <div [style.color]="isError ? 'red' : 'green'"></div>
        \` })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');
      expect(content).toContain(`<div [style.color]="isError ? 'red' : 'green'"></div>`);
    });

    it('should remove ngStyle with empty object', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        template: \`
          <div [ngStyle]="{}"></div>
        \` })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');
      expect(content).toContain('<div ></div>');
    });

    it('should remove ngStyle with empty string', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        template: \`
          <div [ngStyle]="{'': condition}"></div>
        \` })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');
      expect(content).toContain('<div ></div>');
    });

    it('should not migrate a simple object reference without option', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        template: \`
          <div [ngStyle]="customObject"></div>
        \` })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');

      expect(content).toContain(`<div [ngStyle]="customObject"></div>`);
    });

    it('should not migrate a shorthand assignment', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        template: \`
          <div [ngStyle]="{background}"></div>
        \` })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');

      expect(content).toContain(`<div [ngStyle]="{background}"></div>`);
    });
    it('should not migrate [ngStyle] to [style] on an element that already has a [style] binding', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        template: \`
          <div [style]="styles" [ngStyle]="{width: w, height: h}"></div>
          <div bind-style="styles" [ngStyle]="{width: w, height: h}"></div>
          <div style="color: {{ color }}" [ngStyle]="{width: w, height: h}"></div>
        \` })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');
      expect(content).toContain(`<div [style]="styles" [ngStyle]="{width: w, height: h}"></div>`);
      expect(content).toContain(
        `<div bind-style="styles" [ngStyle]="{width: w, height: h}"></div>`,
      );
      expect(content).toContain(
        `<div style="color: {{ color }}" [ngStyle]="{width: w, height: h}"></div>`,
      );
      expect(content).toContain('imports: [NgStyle]');
      expect(content).toContain(`import {NgStyle} from '@angular/common';`);
    });

    it('should not migrate [ngStyle] into a binding to a style that is already bound on the element', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        template: \`
          <div [style.width]="a" [ngStyle]="{width: b}"></div>
          <div bind-style.width="a" [ngStyle]="{width: b}"></div>
          <div [style.width.px]="a" [ngStyle]="{'width.em': b, height: c}"></div>
        \` })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');
      expect(content).toContain(`<div [style.width]="a" [ngStyle]="{width: b}"></div>`);
      expect(content).toContain(`<div bind-style.width="a" [ngStyle]="{width: b}"></div>`);
      expect(content).toContain(
        `<div [style.width.px]="a" [ngStyle]="{'width.em': b, height: c}"></div>`,
      );
      expect(content).toContain('imports: [NgStyle]');
      expect(content).toContain(`import {NgStyle} from '@angular/common';`);
    });

    it('should migrate [ngStyle] next to other styles when nothing is overridden', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        template: \`
          <div style="color: red" [ngStyle]="{width: w, height: h}"></div>
          <div [style]="styles" [ngStyle]="{width: w}"></div>
          <div [style]="styles" [ngStyle]="{'width.px': w, height: h}"></div>
          <div [style.color]="c" [ngStyle]="{width: w}"></div>
        \` })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');
      expect(content).toContain(`<div style="color: red" [style]="{width: w, height: h}"></div>`);
      expect(content).toContain(`<div [style]="styles" [style.width]="w"></div>`);
      expect(content).toContain(
        `<div [style]="styles" [style.width.px]="w" [style.height]="h"></div>`,
      );
      expect(content).toContain(`<div [style.color]="c" [style.width]="w"></div>`);
      expect(content).not.toContain('NgStyle');
    });
  });

  describe('Simple ngStyle object migrations', () => {
    it('should migrate single key object literals', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        template: \`
          <div [ngStyle]="{ color: isError ? 'red' : 'green' }"></div>
        \` })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');
      expect(content).toContain(`<div [style.color]="isError ? 'red' : 'green'"></div>`);
    });
  });

  describe('Complex and multi-element migrations', () => {
    it('should migrate multi-keys literals', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        template: \`
          <div [ngStyle]="{ 'color': 'blue', 'font-weight': 'bold' }"></div>
        \` })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');

      expect(content).toContain(`<div [style]="{ 'color': 'blue', 'font-weight': 'bold' }">`);
    });

    it('should migrate multi-keys literals with units to individual style bindings', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        template: \`
          <div [ngStyle]="{ 'width.px': width, 'font-size.em': 2, color: 'red' }"></div>
        \` })
        export class Cmp {
          width = 10;
        }
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');

      expect(content).toContain(
        `<div [style.width.px]="width" [style.font-size.em]="2" [style.color]="'red'"></div>`,
      );
      expect(content).not.toContain('NgStyle');
    });

    it('should keep the attributes valid when migrating single-quoted bindings that contain double quotes', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        template: \`
          <div [ngStyle]='{"width": w, "height": h}'></div>
          <div [ngStyle]='{width: big ? "10px" : "5px"}'></div>
          <div [ngStyle]='{"width.px": w, "height.em": h}'></div>
          <div [ngStyle]='{width: "10px"}'></div>
        \` })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');
      expect(content).toContain(`<div [style]='{"width": w, "height": h}'></div>`);
      expect(content).toContain(`<div [style.width]='big ? "10px" : "5px"'></div>`);
      expect(content).toContain(`<div [style.width.px]="w" [style.height.em]="h"></div>`);
      expect(content).toContain(`<div [style.width]="'10px'"></div>`);
      expect(content).not.toContain('NgStyle');
    });

    it('should keep escaped quotes in string values', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        templateUrl: './app.component.html',
        })
        export class Cmp {}
      `,
      );
      writeFile(
        '/app.component.html',
        String.raw`<div [ngStyle]="{content: '\'x\''}"></div>` +
          String.raw`<div [ngStyle]="{content: 'a\\b', color: 'red'}"></div>` +
          String.raw`<div [ngStyle]="{content: 'a\\b'}"></div>`,
      );

      await runMigration();

      expect(tree.readContent('/app.component.html')).toBe(
        String.raw`<div [style.content]="'\'x\''"></div>` +
          String.raw`<div [style]="{content: 'a\\b', color: 'red'}"></div>` +
          String.raw`<div [style.content]="'a\\b'"></div>`,
      );
      expect(tree.readContent('/app.component.ts')).not.toContain('NgStyle');
    });
  });

  describe('Import array management', () => {
    it('should keep imports array when NgStyle is removed but other imports remain', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle, NgFor, NgIf} from '@angular/common';
        @Component({
        imports: [NgStyle, NgFor, NgIf],
        template: \`
          <div [ngStyle]="{'background': 'red'}">
            <p *ngFor="let item of items">{{item}}</p>
          </div>
        \` })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');

      expect(content).toContain(`<div [style.background]="'red'">`);
      expect(content).toContain('imports: [NgFor, NgIf]');
      expect(content).not.toContain('NgStyle');
      expect(content).toContain("import {NgFor, NgIf} from '@angular/common';");
    });

    it('should remove NgStyle from middle of imports array', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle, NgFor, NgIf} from '@angular/common';
        @Component({
        imports: [NgFor, NgStyle, NgIf],
        template: \`
          <div [ngStyle]="{'background': 'red'}">
            <p *ngFor="let item of items">{{item}}</p>
          </div>
        \` })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');

      expect(content).toContain('imports: [NgFor, NgIf]');
    });

    it('should remove NgStyle from end of imports array', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle, NgFor, NgIf} from '@angular/common';
        @Component({
        imports: [NgFor, NgIf, NgStyle],
        template: \`
          <div [ngStyle]="{'background': 'red'}">
            <p *ngFor="let item of items">{{item}}</p>
          </div>
        \` })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');

      expect(content).toContain('imports: [NgFor, NgIf]');
    });

    it('should handle multiline imports array formatting', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle, NgFor, NgIf} from '@angular/common';
        @Component({
        imports: [
          NgFor,
          NgStyle,
          NgIf
        ],
        template: \`
          <div [ngStyle]="{'background': 'red'}">
            <p *ngFor="let item of items">{{item}}</p>
          </div>
        \` })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');

      expect(content).toContain('imports: [');
      expect(content).toContain('NgFor,');
      expect(content).toContain('NgIf');
      expect(content).not.toContain('NgStyle');
    });

    it('should remove imports and trailing comma with only ngStyle imported', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';

        @Component({
        imports: [NgStyle],
        template: \`<div [ngStyle]="{'background': 'red'}"></div>\`
        })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');

      expect(content).toContain(`@Component({
        template: \`<div [style.background]="'red'"></div>\`
        })
        export class Cmp {}`);
    });

    it('should handle multiline imports array formatting with NgStyle at the end', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';

        @Component({
        template: \`<div [ngStyle]="{'background': 'red'}"></div>\`,
        imports: [NgStyle],
        })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');

      expect(content).toContain(`@Component({
        template: \`<div [style.background]="'red'"></div>\`,
        })
        export class Cmp {}`);
    });

    it('should migrate when NgStyle is provided by CommonModule', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {CommonModule} from '@angular/common';
        @Component({
          imports: [CommonModule],
          template: \`
            <div [ngStyle]="{'background': 'red'}">
              <p>{{item}}</p>
            </div>
          \`
        })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');

      expect(content).toContain(`<div [style.background]="'red'">`);
      expect(content).not.toContain('imports: [CommonModule]');
      expect(content).not.toContain("import {CommonModule} from '@angular/common';");
    });

    it('should migrate when NgStyle is provided by CommonModule but not remove CommonModule', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {CommonModule} from '@angular/common';
        @Component({
          imports: [CommonModule],
          template: \`
            <div *ngIf='condition' [ngStyle]="{'background': 'red'}">
              <p>{{item}}</p>
            </div>
          \`
        })
        export class Cmp {
          condition = true;
        }
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');

      expect(content).toContain(` <div *ngIf='condition' [style.background]="'red'">`);
      expect(content).toContain('imports: [CommonModule]');
      expect(content).toContain("import {CommonModule} from '@angular/common';");
    });

    it('should keep NgStyle when some of its bindings could not be migrated', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        template: \`
          <div [ngStyle]="{'background': 'red'}"></div>
          <div [ngStyle]="customObject"></div>
        \` })
        export class Cmp {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');

      expect(content).toContain(`<div [style.background]="'red'"></div>`);
      expect(content).toContain(`<div [ngStyle]="customObject"></div>`);
      expect(content).toContain('imports: [NgStyle]');
      expect(content).toContain("import {NgStyle} from '@angular/common';");
    });

    it('should keep NgStyle when an external template has bindings that could not be migrated', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        templateUrl: './app.component.html',
        })
        export class Cmp {}
      `,
      );
      writeFile(
        '/app.component.html',
        `<div [ngStyle]="{'background': 'red'}"></div><div [ngStyle]="{background}"></div>`,
      );

      await runMigration();

      expect(tree.readContent('/app.component.html')).toBe(
        `<div [style.background]="'red'"></div><div [ngStyle]="{background}"></div>`,
      );

      const content = tree.readContent('/app.component.ts');
      expect(content).toContain('imports: [NgStyle]');
      expect(content).toContain("import {NgStyle} from '@angular/common';");
    });

    it('should keep the NgStyle import used by another component in the same file', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';

        @Component({
          selector: 'migrated',
          imports: [NgStyle],
          template: \`<div [ngStyle]="{'background': 'red'}"></div>\`,
        })
        export class Migrated {}

        @Component({
          selector: 'not-migrated',
          imports: [NgStyle],
          template: \`<div [ngStyle]="customObject"></div>\`,
        })
        export class NotMigrated {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');

      expect(content).toContain(`template: \`<div [style.background]="'red'"></div>\`,`);
      expect(content).toContain(`template: \`<div [ngStyle]="customObject"></div>\`,`);
      expect(content).toContain("import {NgStyle} from '@angular/common';");
      // Only the component that no longer uses `NgStyle` drops it from its `imports`.
      expect(content.match(/imports: \[NgStyle\]/g)?.length).toBe(1);
    });

    it('should drop the NgStyle import from all components of a file once it is not needed anymore', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';

        @Component({
          selector: 'migrated',
          imports: [NgStyle],
          template: \`<div [ngStyle]="{'background': 'red'}"></div>\`,
        })
        export class Migrated {}

        @Component({
          selector: 'unused',
          imports: [NgStyle],
          template: \`<div></div>\`,
        })
        export class Unused {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');

      expect(content).toContain(`template: \`<div [style.background]="'red'"></div>\`,`);
      expect(content).toContain('template: `<div></div>`,');
      expect(content).not.toContain('NgStyle');
    });

    it('should keep the NgStyle import if it is referenced outside of a component', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component, NgModule} from '@angular/core';
        import {NgStyle} from '@angular/common';

        @Component({
          imports: [NgStyle],
          template: \`<div [ngStyle]="{'background': 'red'}"></div>\`,
        })
        export class Cmp {}

        @NgModule({exports: [NgStyle]})
        export class SharedModule {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');

      expect(content).toContain(`template: \`<div [style.background]="'red'"></div>\`,`);
      expect(content).not.toContain('imports: [NgStyle]');
      expect(content).toContain('@NgModule({exports: [NgStyle]})');
      expect(content).toContain("import {NgStyle} from '@angular/common';");
    });

    it('should keep the NgStyle import used by a component whose template cannot be parsed', async () => {
      writeFile(
        '/app.component.ts',
        `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';

        @Component({
          selector: 'migrated',
          imports: [NgStyle],
          template: \`<div [ngStyle]="{'background': 'red'}"></div>\`,
        })
        export class Migrated {}

        @Component({
          selector: 'invalid',
          imports: [NgStyle],
          template: \`<div [ngStyle]="customObject"></span>\`,
        })
        export class Invalid {}
      `,
      );

      await runMigration();

      const content = tree.readContent('/app.component.ts');

      expect(content).toContain(`template: \`<div [style.background]="'red'"></div>\`,`);
      expect(content).toContain("import {NgStyle} from '@angular/common';");
      expect(content.match(/imports: \[NgStyle\]/g)?.length).toBe(1);
    });
  });
});

describe('NgStyle migration bestEffortMode option', () => {
  let runner: SchematicTestRunner;
  let host: TempScopedNodeJsSyncHost;
  let tree: UnitTestTree;

  function writeFile(filePath: string, contents: string) {
    host.sync.write(normalize(filePath), virtualFs.stringToFileBuffer(contents));
  }

  function runMigration(options?: {path?: string; bestEffortMode?: boolean}) {
    return runner.runSchematic('ngstyle-to-style', options, tree);
  }

  const collectionJsonPath = resolve('../collection.json');
  beforeEach(() => {
    runner = new SchematicTestRunner('test', collectionJsonPath);
    host = new TempScopedNodeJsSyncHost();
    tree = new UnitTestTree(new HostTree(host));
    writeFile('/tsconfig.json', '{}');
    writeFile(
      '/angular.json',
      JSON.stringify({
        version: 1,
        projects: {t: {root: '', architect: {build: {options: {tsConfig: './tsconfig.json'}}}}},
      }),
    );
  });

  it('should migrate a simple object reference', async () => {
    writeFile(
      '/app.component.ts',
      `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        template: \`
          <div [ngStyle]="styleObject"></div>
        \` })
        export class Cmp {}
      `,
    );

    await runMigration({bestEffortMode: true});

    const content = tree.readContent('/app.component.ts');

    expect(content).toContain(`<div [style]="styleObject"></div>`);
  });

  it('should migrate a more complex object reference', async () => {
    writeFile(
      '/app.component.ts',
      `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        template: \`
          <div [ngStyle]="isActive ? stylesA : stylesB"></div>
        \` })
        export class Cmp {}
      `,
    );

    await runMigration({bestEffortMode: true});

    const content = tree.readContent('/app.component.ts');

    expect(content).toContain(`<div [style]="isActive ? stylesA : stylesB"></div>`);
  });

  it('should not migrate an object reference on an element that already has a [style] binding', async () => {
    writeFile(
      '/app.component.ts',
      `
        import {Component} from '@angular/core';
        import {NgStyle} from '@angular/common';
        @Component({
        imports: [NgStyle],
        template: \`
          <div [style]="styles" [ngStyle]="styleObject"></div>
          <div style="color: {{ color }}" [ngStyle]="styleObject"></div>
        \` })
        export class Cmp {}
      `,
    );

    await runMigration({bestEffortMode: true});

    const content = tree.readContent('/app.component.ts');

    expect(content).toContain(`<div [style]="styles" [ngStyle]="styleObject"></div>`);
    expect(content).toContain(`<div style="color: {{ color }}" [ngStyle]="styleObject"></div>`);
    expect(content).toContain('imports: [NgStyle]');
  });
});
