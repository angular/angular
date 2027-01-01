/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {absoluteFrom, getFileSystem} from '@angular/compiler-cli';
import {initMockFileSystem} from '@angular/compiler-cli/private/testing';
import {runTsurgeMigration} from '../../utils/tsurge/testing';
import {RunInInjectionContextMigration} from './migration';

describe('RunInInjectionContext migration', () => {
  beforeEach(() => {
    initMockFileSystem('Native');
  });

  async function migrate(contents: string, withDeprecatedMethod = false) {
    const name = absoluteFrom('/index.ts');
    const {fs, getStatistics} = await runTsurgeMigration(new RunInInjectionContextMigration(), [
      {
        name: absoluteFrom('/node_modules/@angular/core/injector.d.ts'),
        contents: `
          export declare abstract class EnvironmentInjector {
            ${withDeprecatedMethod ? 'abstract runInContext<T>(fn: () => T): T;' : ''}
          }
          export declare function runInInjectionContext<T>(env: EnvironmentInjector, fn: () => T): T;
          export declare function inject<T>(token: abstract new () => T): T;
        `,
      },
      {
        name: absoluteFrom('/node_modules/@angular/core/index.d.ts'),
        contents: `
          export {EnvironmentInjector, runInInjectionContext, inject} from './injector';
        `,
      },
      {name, isProgramRootFile: true, contents},
    ]);
    return {text: fs.readFile(name), recheck: (await getStatistics()).recheck};
  }

  it('should migrate calls even when the method has been removed from the typings', async () => {
    const {text} = await migrate(`
      import {EnvironmentInjector as Env} from '@angular/core';
      declare function getInjector(): Env;
      const result = getInjector().runInContext<number>(/* keep */ () => 42,);
    `);

    expect(text).toContain(
      "import {EnvironmentInjector as Env, runInInjectionContext} from '@angular/core';",
    );
    expect(text).toContain(
      'const result = runInInjectionContext<number>(getInjector(), /* keep */ () => 42,);',
    );
    expect((await migrate(text)).text).toBe(text);
  });

  it('should recognize an injector inferred from inject() and inherited by a subclass', async () => {
    const {text} = await migrate(`
      import {EnvironmentInjector, inject} from '@angular/core';
      abstract class Child extends EnvironmentInjector {}
      const service = inject(EnvironmentInjector);
      service.runInContext(() => 1);
      declare const child: Child;
      child.runInContext(() => 2);
    `);
    expect(text).toContain('runInInjectionContext(service, () => 1)');
    expect(text).toContain('runInInjectionContext(child, () => 2)');
  });

  it('should reuse an existing alias and migrate nested calls', async () => {
    const {text} = await migrate(
      `
      import {EnvironmentInjector, runInInjectionContext as run} from '@angular/core';
      declare const env: EnvironmentInjector;
      env.runInContext(() => env.runInContext(() => 1));
    `,
      true,
    );

    expect(text).toContain('run(env, () => run(env, () => 1))');
    expect(text.match(/runInInjectionContext/g)?.length).toBe(1);
  });

  it('should reuse a namespace import', async () => {
    const {text} = await migrate(`
      import * as ng from '@angular/core';
      declare const env: ng.EnvironmentInjector;
      env.runInContext(() => 1);
    `);
    expect(text).toContain('ng.runInInjectionContext(env, () => 1)');
  });

  it('should preserve non-null assertions and comments around the property access', async () => {
    const {text} = await migrate(`
      import {EnvironmentInjector} from '@angular/core';
      declare const env: EnvironmentInjector | undefined;
      declare const fn: () => number;
      env! /* before */.runInContext(fn);
      env!. /* after */ runInContext(fn);
      env! // keep this line
        .runInContext(fn);
    `);
    expect(text).toContain('runInInjectionContext(env!, /* before */ fn)');
    expect(text).toContain('runInInjectionContext(env!, /* after */ fn)');
    expect(text).toContain('runInInjectionContext(env!, // keep this line\n        fn)');
  });

  it('should preserve the order of generic calls on a shared receiver', async () => {
    const {text} = await migrate(
      `
      import {EnvironmentInjector} from '@angular/core';
      declare const env: EnvironmentInjector;
      env.runInContext<EnvironmentInjector>(() => env).runInContext<number>(() => 1);
    `,
      true,
    );
    expect(text).toContain(
      'runInInjectionContext<number>(runInInjectionContext<EnvironmentInjector>(env, () => env), () => 1)',
    );
  });

  it('should not reuse a shadowed namespace import', async () => {
    const {text} = await migrate(`
      import * as ng from '@angular/core';
      declare const env: ng.EnvironmentInjector;
      function example(ng: string) {
        return env.runInContext(() => ng);
      }
    `);
    expect(text).toContain('return runInInjectionContext(env, () => ng)');
    expect(text).toMatch(/import \{ runInInjectionContext \} from ['"]@angular\/core['"]/);
  });

  it('should avoid collisions with existing declarations', async () => {
    const {text} = await migrate(`
      import {EnvironmentInjector} from '@angular/core';
      declare const env: EnvironmentInjector;
      const runInInjectionContext = 7;
      env.runInContext(() => runInInjectionContext);
    `);
    expect(text).toContain('runInInjectionContext as runInInjectionContext_1');
    expect(text).toContain('runInInjectionContext_1(env, () => runInInjectionContext)');
  });

  it('should not reuse an import shadowed by a function parameter', async () => {
    const {text} = await migrate(`
      import {EnvironmentInjector, runInInjectionContext as run} from '@angular/core';
      function example(env: EnvironmentInjector, run: string) {
        return env.runInContext(() => run);
      }
    `);
    expect(text).toContain('return runInInjectionContext(env, () => run)');
    expect(text).toMatch(/import \{ runInInjectionContext \} from ['"]@angular\/core['"]/);
  });

  it('should add a value import for calls using a type-only import', async () => {
    const {text} = await migrate(`
      import type {EnvironmentInjector} from '@angular/core';
      function example<T extends EnvironmentInjector>(env: T) {
        return env.runInContext(() => 1);
      }
    `);
    expect(text).toContain('return runInInjectionContext(env, () => 1)');
    expect(text).toMatch(/import \{ runInInjectionContext \} from ['"]@angular\/core['"]/);
  });

  it('should preserve the shebang and directive prologue when adding a new import', async () => {
    const prologue = "#!/usr/bin/env tsx\n'use client';\n";
    const {text} = await migrate(
      prologue +
        "import type {EnvironmentInjector} from '@angular/core';\n" +
        'export function f(env: EnvironmentInjector) { return env.runInContext(() => 1); }',
    );
    expect(text.startsWith(prologue + 'import { runInInjectionContext }')).toBeTrue();
    expect(text).toContain('return runInInjectionContext(env, () => 1)');
  });

  it('should separate inserted identifiers from adjacent keywords', async () => {
    const {text} = await migrate(`
      import {EnvironmentInjector} from '@angular/core';
      function f(env: EnvironmentInjector) {
        void(env).runInContext(() => 1);
        return(env).runInContext(() => 2);
      }
    `);
    expect(text).toContain('void runInInjectionContext((env), () => 1)');
    expect(text).toContain('return runInInjectionContext((env), () => 2)');
  });

  it('should resolve an inline import type without any import declaration', async () => {
    const {text} = await migrate(`
      export function example(env: import('@angular/core').EnvironmentInjector) {
        return env.runInContext(() => 42);
      }
    `);
    expect(text).toContain('return runInInjectionContext(env, () => 42)');
    expect(text).toMatch(/import \{ runInInjectionContext \} from ['"]@angular\/core['"]/);
  });

  it('should leave external TypeScript sources and global scripts untouched', async () => {
    const fs = getFileSystem();
    const dependency = absoluteFrom('/node_modules/dependency/index.ts');
    const script = absoluteFrom('/globals.ts');
    const contents = `
      declare const env: import('@angular/core').EnvironmentInjector;
      env.runInContext(() => 1);
    `;
    fs.ensureDir(fs.dirname(dependency));
    fs.writeFile(dependency, 'export {};' + contents);
    fs.writeFile(script, contents);
    const {text} = await migrate(`
      /// <reference path="./globals.ts" />
      import 'dependency';
      import {EnvironmentInjector} from '@angular/core';
      declare const local: EnvironmentInjector;
      local.runInContext(() => 2);
    `);
    expect(text).toContain('runInInjectionContext(local, () => 2)');
    expect(fs.readFile(dependency)).toBe('export {};' + contents);
    expect(fs.readFile(script)).toBe(contents);
  });

  it('should recheck inferred receivers only while progress is made', async () => {
    const result = await migrate(`
      import {EnvironmentInjector} from '@angular/core';
      declare const env: EnvironmentInjector;
      const child = env.runInContext(() => env);
      child.runInContext(() => 1);
    `);
    expect(result.recheck).toBeTrue();
    const next = await migrate(result.text);
    expect(next.text).toContain('const child = runInInjectionContext(env, () => env);');
    expect(next.text).toContain('runInInjectionContext(child, () => 1);');
    expect(next.recheck).toBeFalse();
  });

  it('should leave unrelated, overridden and guarded methods alone', async () => {
    const input = `
      import {EnvironmentInjector as Env} from '@angular/core';
      class EnvironmentInjector {
        runInContext(fn: () => number) { return fn() + 1; }
      }
      abstract class Child extends Env {
        runInContext<T>(fn: () => T) { return fn(); }
      }
      declare const child: Child;
      declare const env: Env | undefined;
      declare const other: any;
      new EnvironmentInjector().runInContext(() => 1);
      child.runInContext(() => 2);
      env?.runInContext(() => 3);
      other.runInContext(() => 4);
    `;
    const result = await migrate(input, true);
    expect(result.text).toBe(input);
    expect(result.recheck).toBeFalse();
  });
});
