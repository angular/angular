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
  content: JSON.stringify({compilerOptions: {strict: true}, files: ['app.directive.ts']}),
};

async function diagnose(
  files: TestFile[],
  optimize = true,
): Promise<{
  diagnostics: Array<{code: number; messageText: string; filePath: string; text: string}>;
  emitted: string;
}> {
  const outputs = await runPipeline([TSCONFIG, ...files], {
    optimize,
  });
  const mainFile = files[files.length - 1];
  const emitted = outputs.find((o) => o.path.endsWith(mainFile.path))?.content ?? '';
  const report = outputs.find((o) => o.path.endsWith('.ngdiag.json'));
  if (!report) {
    return {diagnostics: [], emitted};
  }
  type Reported = {
    filePath: string;
    code: number;
    messageText: string;
    span: {start: number; end: number};
  };
  const filesByPath = new Map(files.map((f) => [f.path, f.content]));
  const diagnostics = JSON.parse(report.content).diagnostics.map((d: Reported) => ({
    code: d.code,
    messageText: d.messageText,
    filePath: d.filePath,
    text: (filesByPath.get(d.filePath) ?? '').slice(d.span.start, d.span.end),
  }));
  return {diagnostics, emitted};
}

describe('host decorator delimiter validation', () => {
  for (const optimize of [false, true]) {
    const modeLabel = optimize ? 'optimize: true' : 'optimize: false';

    it(`reports NG5001 when @HostBinding wraps a property name in square brackets (${modeLabel})`, async () => {
      const {diagnostics} = await diagnose(
        [
          {
            path: '/app.directive.ts',
            content: `
              import {Directive, HostBinding} from '@angular/core';

              @Directive({selector: '[appTest]'})
              export class TestDirective {
                @HostBinding('[class.active]') isActive = true;
              }
            `,
          },
        ],
        optimize,
      );

      expect(diagnostics).toEqual([
        {
          code: 5001,
          filePath: '/app.directive.ts',
          messageText:
            "@HostBinding property name '[class.active]' cannot be wrapped in square brackets. Use 'class.active' instead.",
          text: "@HostBinding('[class.active]')",
        },
      ]);
    });

    it(`reports NG5001 when @HostListener wraps an event name in parentheses (${modeLabel})`, async () => {
      const {diagnostics} = await diagnose(
        [
          {
            path: '/app.directive.ts',
            content: `
              import {Directive, HostListener} from '@angular/core';

              @Directive({selector: '[appTest]'})
              export class TestDirective {
                @HostListener('(click)') onClick() {}
              }
            `,
          },
        ],
        optimize,
      );

      expect(diagnostics).toEqual([
        {
          code: 5001,
          filePath: '/app.directive.ts',
          messageText:
            "@HostListener event name '(click)' cannot be wrapped in parentheses. Use 'click' instead.",
          text: "@HostListener('(click)')",
        },
      ]);
    });

    it(`omits replacement hint for empty bracketed/parenthesized names (${modeLabel})`, async () => {
      const {diagnostics} = await diagnose(
        [
          {
            path: '/app.directive.ts',
            content: `
              import {Directive, HostBinding, HostListener} from '@angular/core';

              @Directive({selector: '[appTest]'})
              export class TestDirective {
                @HostBinding('[]') emptyProp = true;
                @HostListener('()') emptyEvent() {}
              }
            `,
          },
        ],
        optimize,
      );

      expect(diagnostics.map((d) => [d.code, d.messageText])).toEqual([
        [5001, "@HostBinding property name '[]' cannot be wrapped in square brackets."],
        [5001, "@HostListener event name '()' cannot be wrapped in parentheses."],
      ]);
    });

    it(`emits only NG5001 when @HostListener has parenthesized event name and invalid args (${modeLabel})`, async () => {
      const {diagnostics} = await diagnose(
        [
          {
            path: '/app.directive.ts',
            content: `
              import {Directive, HostListener} from '@angular/core';

              @Directive({selector: '[appTest]'})
              export class TestDirective {
                @HostListener('(click)', 123 as any) onClick() {}
              }
            `,
          },
        ],
        optimize,
      );

      expect(diagnostics.map((d) => d.code)).toEqual([5001]);
    });

    it(`ignores no-arg @HostBinding() and @HostListener() regardless of member name (${modeLabel})`, async () => {
      const {diagnostics, emitted} = await diagnose(
        [
          {
            path: '/app.directive.ts',
            content: `
              import {Directive, HostBinding, HostListener} from '@angular/core';

              @Directive({selector: '[appTest]'})
              export class TestDirective {
                @HostBinding() '[class.active]' = true;
                @HostListener() '(click)'() {}
                @HostBinding('attr.role') role = 'button';
              }
            `,
          },
        ],
        optimize,
      );

      expect(diagnostics.filter((d) => d.code === 5001)).toEqual([]);
      expect(emitted).toContain("ɵɵattribute('role', ctx.role)");
    });

    it(`reports NG5001 for local constant and compiles valid siblings (${modeLabel})`, async () => {
      const {diagnostics, emitted} = await diagnose(
        [
          {
            path: '/app.directive.ts',
            content: `
              import {Directive, HostBinding, HostListener} from '@angular/core';

              const BAD_PROP = '[class.bad]';

              @Directive({selector: '[appTest]'})
              export class TestDirective {
                @HostBinding(BAD_PROP) bad = true;
                @HostBinding('class.active') isActive = true;
                @HostListener('click') onClick() {}
              }
            `,
          },
        ],
        optimize,
      );

      expect(diagnostics.map((d) => [d.code, d.text])).toEqual([[5001, '@HostBinding(BAD_PROP)']]);
      expect(emitted).toContain("ɵɵclassProp('active', ctx.isActive)");
      expect(emitted).toContain("ɵɵlistener('click'");
    });
  }

  it('reports NG5001 for imported bracketed constant when optimize is true', async () => {
    const outputs = await runPipeline(
      [
        {
          path: '/tsconfig.json',
          content: JSON.stringify({
            compilerOptions: {strict: true},
            files: ['constants.ts', 'app.directive.ts'],
          }),
        },
        {
          path: '/constants.ts',
          content: `export const IMPORTED_BAD_PROP = '[attr.data-test]';`,
        },
        {
          path: '/app.directive.ts',
          content: `
            import {Directive, HostBinding} from '@angular/core';
            import {IMPORTED_BAD_PROP} from './constants';

            @Directive({selector: '[appTest]'})
            export class TestDirective {
              @HostBinding(IMPORTED_BAD_PROP) testAttr = 'val';
            }
          `,
        },
      ],
      {optimize: true},
    );
    const report = outputs.find((o) => o.path.endsWith('.ngdiag.json'));
    expect(report).toBeDefined();
    const parsed = JSON.parse(report!.content) as {diagnostics: Array<{code: number}>};
    expect(parsed.diagnostics.map((d) => d.code)).toEqual([5001]);
  });
});
