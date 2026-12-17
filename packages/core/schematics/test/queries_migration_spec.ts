/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {getSystemPath, normalize, virtualFs} from '@angular-devkit/core';
import {TempScopedNodeJsSyncHost} from '@angular-devkit/core/node/testing';
import {HostTree} from '@angular-devkit/schematics';
import {SchematicTestRunner, UnitTestTree} from '@angular-devkit/schematics/testing';
import {resolve} from 'node:path';
import {rmSync} from 'node:fs';

describe('signal queries migration', () => {
  let runner: SchematicTestRunner;
  let host: TempScopedNodeJsSyncHost;
  let tree: UnitTestTree;
  let tmpDirPath: string;
  let previousWorkingDir: string;

  function writeFile(filePath: string, contents: string) {
    host.sync.write(normalize(filePath), virtualFs.stringToFileBuffer(contents));
  }

  function runMigration(options?: {bestEffortMode?: boolean}) {
    return runner.runSchematic('signal-queries-migration', options, tree);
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

    previousWorkingDir = process.cwd();
    tmpDirPath = getSystemPath(host.root);
    process.chdir(tmpDirPath);
  });

  afterEach(() => {
    process.chdir(previousWorkingDir);
    rmSync(tmpDirPath, {recursive: true});
  });

  it('should work', async () => {
    writeFile(
      '/index.ts',
      `
      import {ContentChild, ElementRef, Directive} from '@angular/core';

      @Directive({})
      export class SomeDirective {
        @ContentChild('ref') ref!: ElementRef;
      }`,
    );

    await runMigration();

    const content = tree.readContent('/index.ts').replace(/\s+/g, ' ');
    expect(content).toContain("readonly ref = contentChild.required<ElementRef>('ref');");
  });

  it('should migrate a query once when its file is part of multiple tsconfigs', async () => {
    writeFile('/tsconfig.spec.json', '{}');
    writeFile(
      '/angular.json',
      JSON.stringify({
        version: 1,
        projects: {
          t: {
            root: '',
            architect: {
              build: {options: {tsConfig: './tsconfig.json'}},
              test: {options: {tsConfig: './tsconfig.spec.json'}},
            },
          },
        },
      }),
    );
    writeFile(
      '/index.ts',
      `
      import {ContentChild, ElementRef, Directive} from '@angular/core';

      @Directive({})
      export class SomeDirective {
        @ContentChild('ref') ref!: ElementRef;
      }`,
    );

    await runMigration();

    const content = tree.readContent('/index.ts');
    expect(content.match(/contentChild\.required/g)?.length).toBe(1);
    expect(content.match(/from '@angular\/core'/g)?.length).toBe(1);
  });

  describe('with a spec-only file in a second tsconfig', () => {
    beforeEach(() => {
      writeFile('/tsconfig.json', JSON.stringify({exclude: ['index.spec.ts']}));
      writeFile('/tsconfig.spec.json', '{}');
      writeFile(
        '/angular.json',
        JSON.stringify({
          version: 1,
          projects: {
            t: {
              root: '',
              architect: {
                build: {options: {tsConfig: './tsconfig.json'}},
                test: {options: {tsConfig: './tsconfig.spec.json'}},
              },
            },
          },
        }),
      );
      writeFile(
        '/index.ts',
        `
        import {ContentChild, ElementRef, Directive} from '@angular/core';

        @Directive({})
        export class SomeDirective {
          @ContentChild('ref') ref!: ElementRef;
        }`,
      );
    });

    it('should migrate references in the spec file', async () => {
      writeFile(
        '/index.spec.ts',
        `
        import {SomeDirective} from './index';

        export function read(dir: SomeDirective) {
          return dir.ref;
        }`,
      );

      await runMigration();

      expect(tree.readContent('/index.ts')).toContain('readonly ref = contentChild');
      expect(tree.readContent('/index.spec.ts')).toContain('return dir.ref();');
    });

    it('should not migrate a query whose class is instantiated in the spec file', async () => {
      writeFile(
        '/index.spec.ts',
        `
        import {SomeDirective} from './index';

        export const dir = new SomeDirective();`,
      );

      await runMigration();

      expect(tree.readContent('/index.ts')).toContain("@ContentChild('ref') ref!: ElementRef;");
    });

    it('should not migrate a query that is overridden in the spec file', async () => {
      writeFile(
        '/index.spec.ts',
        `
        import {ElementRef} from '@angular/core';
        import {SomeDirective} from './index';

        export class TestDirective extends SomeDirective {
          override ref = new ElementRef(null);
        }`,
      );

      await runMigration();

      expect(tree.readContent('/index.ts')).toContain("@ContentChild('ref') ref!: ElementRef;");
    });

    it('should not migrate a query that is overridden by an indirect subclass in the spec file', async () => {
      writeFile(
        '/middle.ts',
        `
        import {SomeDirective} from './index';

        export class MiddleDirective extends SomeDirective {}`,
      );
      writeFile(
        '/index.spec.ts',
        `
        import {ElementRef} from '@angular/core';
        import {MiddleDirective} from './middle';

        export class TestDirective extends MiddleDirective {
          override ref = new ElementRef(null);
        }`,
      );

      await runMigration();

      expect(tree.readContent('/index.ts')).toContain("@ContentChild('ref') ref!: ElementRef;");
    });

    it('should not migrate a query that is overridden by an incompatible query in the spec file', async () => {
      writeFile(
        '/index.spec.ts',
        `
        import {ContentChild, Directive, ElementRef} from '@angular/core';
        import {SomeDirective} from './index';

        @Directive({})
        export class TestDirective extends SomeDirective {
          @ContentChild('ref') override ref!: ElementRef;

          reset() {
            this.ref = new ElementRef(null);
          }
        }`,
      );

      await runMigration();

      expect(tree.readContent('/index.ts')).toContain("@ContentChild('ref') ref!: ElementRef;");
      expect(tree.readContent('/index.spec.ts')).toContain(
        "@ContentChild('ref') override ref!: ElementRef;",
      );
    });

    it('should migrate a query and its override in the spec file', async () => {
      writeFile(
        '/index.spec.ts',
        `
        import {ContentChild, Directive, ElementRef} from '@angular/core';
        import {SomeDirective} from './index';

        @Directive({})
        export class TestDirective extends SomeDirective {
          @ContentChild('ref') override ref!: ElementRef;
        }`,
      );

      await runMigration();

      expect(tree.readContent('/index.ts')).toContain('readonly ref = contentChild');
      expect(tree.readContent('/index.spec.ts')).toContain('readonly ref = contentChild');
    });
  });

  it('should report correct statistics', async () => {
    writeFile(`node_modules/@tsconfig/strictest/tsconfig.json`, `{}`);
    writeFile(
      `tsconfig.json`,
      JSON.stringify({
        extends: `@tsconfig/strictest/tsconfig.json`,
      }),
    );
    writeFile(
      '/index.ts',
      `
      import {ContentChild, ElementRef, Directive} from '@angular/core';

      @Directive({})
      export class SomeDirective {
        @ContentChild('ref') ref!: ElementRef;
        @ContentChild('ref') ref2: ElementRef|null = null;

        someFn() {
          this.ref2 = null;
        }
      }`,
    );

    const messages: string[] = [];
    runner.logger.subscribe((m) => messages.push(m.message));

    await runMigration();

    expect(messages).toContain(`  -> Migrated 1/2 queries.`);
  });

  it('should report correct statistics with best effort mode', async () => {
    writeFile(`node_modules/@tsconfig/strictest/tsconfig.json`, `{}`);
    writeFile(
      `tsconfig.json`,
      JSON.stringify({
        extends: `@tsconfig/strictest/tsconfig.json`,
      }),
    );
    writeFile(
      '/index.ts',
      `
      import {ContentChild, ElementRef, Directive} from '@angular/core';

      @Directive({})
      export class SomeDirective {
        @ContentChild('ref') ref!: ElementRef;
        @ContentChild('ref') ref2: ElementRef|null = null;

        someFn() {
          this.ref2 = null;
        }
      }`,
    );

    const messages: string[] = [];
    runner.logger.subscribe((m) => messages.push(m.message));

    await runMigration({bestEffortMode: true});

    expect(messages).toContain(`  -> Migrated 2/2 queries.`);
  });
});
