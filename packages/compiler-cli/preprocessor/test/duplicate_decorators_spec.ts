/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {runPipeline, TestFile} from './utils.js';

const TSCONFIG: TestFile = {
  path: '/tsconfig.json',
  content: JSON.stringify({compilerOptions: {strict: true}, files: ['test.ts']}),
};

async function diagnose(
  source: string,
  optimize = true,
): Promise<Array<{code: number; messageText: string; text: string}>> {
  const outputs = await runPipeline([TSCONFIG, {path: '/test.ts', content: source}], {
    optimize,
  });
  const report = outputs.find((o) => o.path.endsWith('.ngdiag.json'));
  if (!report) {
    return [];
  }
  type Reported = {code: number; messageText: string; span: {start: number; end: number}};
  return JSON.parse(report.content).diagnostics.map((d: Reported) => ({
    code: d.code,
    messageText: d.messageText,
    text: source.slice(d.span.start, d.span.end),
  }));
}

describe('duplicate Angular decorator validation', () => {
  for (const optimize of [false, true]) {
    const modeLabel = optimize ? 'optimize: true' : 'optimize: false';

    it(`reports NG1006 for stacked @Component decorators (${modeLabel})`, async () => {
      const diagnostics = await diagnose(
        `
        import {Component} from '@angular/core';

        @Component({selector: 'first', template: ''})
        @Component({selector: 'second', template: ''})
        export class DuplicateComponent {}
      `,
        optimize,
      );

      expect(diagnostics.map((d) => [d.code, d.messageText])).toEqual([
        [1006, 'Cannot apply @Component decorator more than once on the same class'],
      ]);
    });

    it(`reports NG1006 for stacked aliased @Component decorators (${modeLabel})`, async () => {
      const diagnostics = await diagnose(
        `
        import {Component, Component as Comp} from '@angular/core';

        @Component({selector: 'first', template: ''})
        @Comp({selector: 'second', template: ''})
        export class AliasedDuplicateComponent {}
      `,
        optimize,
      );

      expect(diagnostics.map((d) => [d.code, d.messageText])).toEqual([
        [1006, 'Cannot apply @Component decorator more than once on the same class'],
      ]);
    });

    it(`reports NG1006 for stacked @Injectable and @Service decorators (${modeLabel})`, async () => {
      const diagnostics = await diagnose(
        `
        import {Injectable, Service} from '@angular/core';

        @Injectable({providedIn: 'root'})
        @Injectable()
        export class DuplicateInjectable {}

        @Service()
        @Service()
        export class DuplicateService {}

        @Injectable()
        @Service()
        export class InjectableAndService {}
      `,
        optimize,
      );

      expect(diagnostics.map((d) => [d.code, d.messageText, d.text])).toEqual([
        [
          1006,
          'Cannot apply @Injectable decorator more than once on the same class',
          "@Injectable({providedIn: 'root'})\n        @Injectable()\n        export class DuplicateInjectable {}",
        ],
        [
          1006,
          'Cannot apply @Service decorator more than once on the same class',
          '@Service()\n        @Service()\n        export class DuplicateService {}',
        ],
        [
          1006,
          'Cannot combine @Injectable and @Service decorators on the same class',
          '@Injectable()',
        ],
      ]);
    });

    it(`reports earliest source-order NG1006 when 3+ decorators collide (${modeLabel})`, async () => {
      const diagnostics = await diagnose(
        `
        import {Component, Directive, Pipe} from '@angular/core';

        @Component({selector: 'a', template: ''})
        @Component({selector: 'b', template: ''})
        @Directive({selector: '[c]'})
        export class DupCompThenDir {}

        @Directive({selector: '[c]'})
        @Component({selector: 'a', template: ''})
        @Component({selector: 'b', template: ''})
        export class DirThenDupComp {}

        @Pipe({name: 'p'})
        @Directive({selector: '[d]'})
        @Component({selector: 'c', template: ''})
        export class ThreePrimaries {}
      `,
        optimize,
      );

      expect(diagnostics.map((d) => [d.code, d.messageText])).toEqual([
        [1006, 'Cannot apply @Component decorator more than once on the same class'],
        [1006, 'Cannot combine @Directive and @Component decorators on the same class'],
        [1006, 'Cannot combine @Pipe and @Directive decorators on the same class'],
      ]);
    });

    it(`handles aliased @Service with custom and other Angular decorators (${modeLabel})`, async () => {
      const diagnostics = await diagnose(
        `
        import {Pipe as MyPipe, Service as Svc} from '@angular/core';

        function Custom(): ClassDecorator { return () => {}; }

        @Svc()
        @Custom()
        export class ValidAliasedService {}

        @Svc()
        @MyPipe({name: 'foo'})
        export class CollidingAliasedService {}
      `,
        optimize,
      );

      expect(diagnostics.map((d) => [d.code, d.messageText, d.text])).toEqual([
        [
          1006,
          'Cannot combine @Service and @Pipe decorators on the same class',
          "@MyPipe({name: 'foo'})",
        ],
      ]);
    });

    it(`reports NG1006 when uncalled decorators collide (${modeLabel})`, async () => {
      const diagnostics = await diagnose(
        `
        import {Component, Directive, Injectable} from '@angular/core';

        @Component
        @Component({selector: 'second', template: ''})
        export class UncalledAndCalledComponent {}

        @Component
        @Component
        export class TwoUncalledComponents {}

        @Directive
        @Directive({selector: '[dir]'})
        export class UncalledAndCalledDirective {}

        @Injectable
        @Injectable()
        export class UncalledAndCalledInjectable {}
      `,
        optimize,
      );

      expect(diagnostics.map((d) => [d.code, d.messageText])).toEqual([
        [1006, 'Cannot apply @Component decorator more than once on the same class'],
        [1006, 'Cannot apply @Component decorator more than once on the same class'],
        [1006, 'Cannot apply @Directive decorator more than once on the same class'],
        [1006, 'Cannot apply @Injectable decorator more than once on the same class'],
      ]);
    });

    it(`reports NG1006 for @Injectable combined with duplicate @NgModule (${modeLabel})`, async () => {
      const diagnostics = await diagnose(
        `
        import {Injectable, NgModule} from '@angular/core';

        @Injectable()
        @NgModule({})
        @NgModule({})
        export class MixedDupModule {}
      `,
        optimize,
      );

      expect(diagnostics.map((d) => [d.code, d.messageText])).toEqual([
        [1006, 'Cannot apply @NgModule decorator more than once on the same class'],
      ]);
    });

    it(`allows valid combination of @Component and @Injectable (${modeLabel})`, async () => {
      const diagnostics = await diagnose(
        `
        import {Component, Injectable} from '@angular/core';

        @Injectable()
        @Component({selector: 'valid-comp', template: ''})
        export class ValidComponent {}
      `,
        optimize,
      );

      expect(diagnostics).toEqual([]);
    });
  }
});
