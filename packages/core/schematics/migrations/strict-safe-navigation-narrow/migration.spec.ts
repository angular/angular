/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {HostTree} from '@angular-devkit/schematics';
import {UnitTestTree} from '@angular-devkit/schematics/testing';
import {migrate} from './index';

function parseConfig(tree: UnitTestTree, path: string) {
  return JSON.parse(tree.readContent(path).replace(/\/\/.*$/gm, ''));
}

describe('strict-safe-navigation-narrow migration', () => {
  let tree: UnitTestTree;

  beforeEach(() => {
    tree = new UnitTestTree(new HostTree());
    tree.create(
      '/angular.json',
      JSON.stringify({
        version: 1,
        projects: {
          t: {
            root: '',
            architect: {
              build: {
                builder: '@angular/build:application',
                options: {
                  tsConfig: './tsconfig.json',
                },
              },
            },
          },
        },
      }),
    );
  });

  it('should not add options if compilerOptions is empty', async () => {
    tree.create(
      '/tsconfig.json',
      JSON.stringify({
        compilerOptions: {},
        angularCompilerOptions: {strictTemplates: true},
      }),
    );

    const runMigration = migrate();
    await runMigration(tree, {} as any);

    const tsconfig = parseConfig(tree, '/tsconfig.json');
    expect(tsconfig.angularCompilerOptions).toEqual({strictTemplates: true});
  });

  it('should not add options if compilerOptions is missing', async () => {
    tree.create(
      '/tsconfig.json',
      JSON.stringify({angularCompilerOptions: {strictTemplates: true}}),
    );

    const runMigration = migrate();
    await runMigration(tree, {} as any);

    const tsconfig = parseConfig(tree, '/tsconfig.json');
    expect(tsconfig.angularCompilerOptions).toEqual({strictTemplates: true});
  });

  it('should add suppress options if compilerOptions is not empty', async () => {
    tree.create(
      '/tsconfig.json',
      JSON.stringify({
        compilerOptions: {
          target: 'es2020',
        },
        angularCompilerOptions: {
          strictTemplates: true,
        },
      }),
    );

    const runMigration = migrate();
    await runMigration(tree, {} as any);

    const tsconfig = parseConfig(tree, '/tsconfig.json');
    expect(
      tsconfig.angularCompilerOptions.extendedDiagnostics.checks.nullishCoalescingNotNullable,
    ).toBe('suppress');
    expect(
      tsconfig.angularCompilerOptions.extendedDiagnostics.checks.optionalChainNotNullable,
    ).toBe('suppress');
  });

  it('should preserve existing checks', async () => {
    tree.create(
      '/tsconfig.json',
      JSON.stringify({
        compilerOptions: {
          target: 'es2020',
        },
        angularCompilerOptions: {
          strictTemplates: true,
          extendedDiagnostics: {
            checks: {
              somethingElse: 'warning',
            },
          },
        },
      }),
    );

    const runMigration = migrate();
    await runMigration(tree, {} as any);

    const tsconfig = parseConfig(tree, '/tsconfig.json');
    expect(tsconfig.angularCompilerOptions.extendedDiagnostics.checks.somethingElse).toBe(
      'warning',
    );
    expect(
      tsconfig.angularCompilerOptions.extendedDiagnostics.checks.nullishCoalescingNotNullable,
    ).toBe('suppress');
    expect(
      tsconfig.angularCompilerOptions.extendedDiagnostics.checks.optionalChainNotNullable,
    ).toBe('suppress');
  });

  it('should handle tsconfig with comments', async () => {
    tree.create(
      '/tsconfig.json',
      `{
        // This is a comment
        "compilerOptions": {
          "target": "es2020"
        },
        "angularCompilerOptions": {
          "strictTemplates": true
        }
      }`,
    );

    const runMigration = migrate();
    await runMigration(tree, {} as any);

    const tsconfig = parseConfig(tree, '/tsconfig.json');
    expect(tsconfig.compilerOptions.target).toBe('es2020');
    expect(
      tsconfig.angularCompilerOptions.extendedDiagnostics.checks.nullishCoalescingNotNullable,
    ).toBe('suppress');
  });

  it('should not migrate tsconfig files of projects that do not use an Angular builder', async () => {
    tree.overwrite(
      '/angular.json',
      JSON.stringify({
        version: 1,
        projects: {
          'angular-app': {
            root: '',
            architect: {
              build: {
                builder: '@angular/build:application',
                options: {tsConfig: './tsconfig.app.json'},
              },
            },
          },
          'node-lib': {
            root: '',
            architect: {
              build: {
                builder: '@nx/js:tsc',
                options: {tsConfig: './tsconfig.lib.json'},
              },
            },
          },
        },
      }),
    );
    tree.create(
      '/tsconfig.app.json',
      JSON.stringify({
        compilerOptions: {target: 'es2020'},
        angularCompilerOptions: {strictTemplates: true},
      }),
    );
    tree.create(
      '/tsconfig.lib.json',
      JSON.stringify({
        compilerOptions: {target: 'es2020'},
        angularCompilerOptions: {strictTemplates: true},
      }),
    );

    const runMigration = migrate();
    await runMigration(tree, {} as any);

    const appTsconfig = parseConfig(tree, '/tsconfig.app.json');
    expect(
      appTsconfig.angularCompilerOptions.extendedDiagnostics.checks.nullishCoalescingNotNullable,
    ).toBe('suppress');
    expect(parseConfig(tree, '/tsconfig.lib.json').angularCompilerOptions).toEqual({
      strictTemplates: true,
    });
  });

  it('should not add options if strictTemplates is not enabled', async () => {
    // `strictTemplates: false` together with `extendedDiagnostics` is a compilation error (NG4003).
    tree.create(
      '/tsconfig.json',
      JSON.stringify({
        compilerOptions: {target: 'es2020'},
        angularCompilerOptions: {strictTemplates: false},
      }),
    );
    tree.create('/tsconfig.spec.json', JSON.stringify({compilerOptions: {target: 'es2020'}}));
    tree.overwrite(
      '/angular.json',
      JSON.stringify({
        version: 1,
        projects: {
          t: {
            root: '',
            architect: {
              build: {
                builder: '@angular/build:application',
                options: {tsConfig: './tsconfig.json'},
              },
              test: {
                builder: '@angular/build:unit-test',
                options: {tsConfig: './tsconfig.spec.json'},
              },
            },
          },
        },
      }),
    );

    const runMigration = migrate();
    await runMigration(tree, {} as any);

    expect(parseConfig(tree, '/tsconfig.json').angularCompilerOptions).toEqual({
      strictTemplates: false,
    });
    expect(parseConfig(tree, '/tsconfig.spec.json').angularCompilerOptions).toBeUndefined();
  });

  it('should add options if strictTemplates is enabled in an extended tsconfig', async () => {
    tree.create(
      '/tsconfig.base.json',
      JSON.stringify({
        compilerOptions: {target: 'es2020'},
        angularCompilerOptions: {strictTemplates: true},
      }),
    );
    tree.create(
      '/tsconfig.json',
      JSON.stringify({extends: './tsconfig.base.json', compilerOptions: {outDir: './out'}}),
    );

    const runMigration = migrate();
    await runMigration(tree, {} as any);

    expect(parseConfig(tree, '/tsconfig.json').angularCompilerOptions).toEqual({
      extendedDiagnostics: {
        checks: {
          nullishCoalescingNotNullable: 'suppress',
          optionalChainNotNullable: 'suppress',
        },
      },
    });
  });

  it('should not add options if strictTemplates is disabled over an extended tsconfig', async () => {
    tree.create(
      '/tsconfig.base.json',
      JSON.stringify({
        compilerOptions: {target: 'es2020'},
        angularCompilerOptions: {strictTemplates: true},
      }),
    );
    tree.create(
      '/tsconfig.json',
      JSON.stringify({
        extends: './tsconfig.base.json',
        compilerOptions: {outDir: './out'},
        angularCompilerOptions: {strictTemplates: false},
      }),
    );

    const runMigration = migrate();
    await runMigration(tree, {} as any);

    expect(parseConfig(tree, '/tsconfig.json').angularCompilerOptions).toEqual({
      strictTemplates: false,
    });
  });

  it('should resolve strictTemplates through an array of extended tsconfig files', async () => {
    tree.create(
      '/tsconfig.a.json',
      JSON.stringify({angularCompilerOptions: {strictTemplates: false}}),
    );
    tree.create(
      '/tsconfig.b.json',
      JSON.stringify({angularCompilerOptions: {strictTemplates: true}}),
    );
    tree.create(
      '/tsconfig.json',
      JSON.stringify({
        extends: ['./tsconfig.a.json', './tsconfig.b.json'],
        compilerOptions: {target: 'es2020'},
      }),
    );

    const runMigration = migrate();
    await runMigration(tree, {} as any);

    expect(
      parseConfig(tree, '/tsconfig.json').angularCompilerOptions.extendedDiagnostics.checks
        .nullishCoalescingNotNullable,
    ).toBe('suppress');
  });

  it('should ignore extended tsconfig files outside of the workspace', async () => {
    tree.create(
      '/tsconfig.json',
      JSON.stringify({
        extends: '../tsconfig.base.json',
        compilerOptions: {target: 'es2020'},
        angularCompilerOptions: {strictTemplates: true},
      }),
    );

    const runMigration = migrate();
    await runMigration(tree, {} as any);

    expect(
      parseConfig(tree, '/tsconfig.json').angularCompilerOptions.extendedDiagnostics.checks
        .nullishCoalescingNotNullable,
    ).toBe('suppress');
  });
});
