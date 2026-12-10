/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {createModuleAndProjectWithDeclarations, LanguageServiceTestEnv} from '../testing';

describe('Refactoring applicability fast path', () => {
  let env: LanguageServiceTestEnv;

  beforeEach(() => {
    env = LanguageServiceTestEnv.setup();
  });

  it('should bail out without initializing the compiler for non-TypeScript files', () => {
    const project = createModuleAndProjectWithDeclarations(env, 'test', {
      'app.html': `<div>Hello</div>`,
      'app.ts': `
        import {Component} from '@angular/core';

        @Component({templateUrl: './app.html'})
        export class AppComponent {}
      `,
    });
    const htmlFile = project.openFile('app.html');
    htmlFile.moveCursorToText('Hel¦lo');

    expect(project.getRefactoringsAtPosition('app.html', htmlFile.cursor)).toEqual([]);
    expect(project.ngLS.compilerFactory['compiler']).toBeNull();
  });

  it('should not initialize the compiler for non-decorated classes, members, or method bodies', () => {
    const project = createModuleAndProjectWithDeclarations(env, 'test', {
      'app.ts': `
        import {Directive, Input} from '@angular/core';

        export class PlainService {
          value = 1;
        }

        @Directive({})
        export class AppDirective {
          @Input() bla = true;
          plainField = 1;

          doWork() {
            return this.plainField;
          }
        }
      `,
    });
    const appFile = project.openFile('app.ts');

    for (const marker of ['val¦ue', 'plain¦Field = 1', 'return this.plain¦Field']) {
      appFile.moveCursorToText(marker);
      expect(project.getRefactoringsAtPosition('app.ts', appFile.cursor)).toEqual([]);
      expect(project.ngLS.compilerFactory['compiler']).toBeNull();
    }
  });

  it('should not initialize the compiler for signal-only directives', () => {
    const project = createModuleAndProjectWithDeclarations(env, 'test', {
      'app.ts': `
        import {Directive, input, viewChild} from '@angular/core';

        @Directive({})
        export class AppDirective {
          bla = input(true);
          ref = viewChild('ref');
        }
      `,
    });
    const appFile = project.openFile('app.ts');

    for (const marker of ['App¦Directive', 'bl¦a = input', 're¦f = viewChild']) {
      appFile.moveCursorToText(marker);
      expect(project.getRefactoringsAtPosition('app.ts', appFile.cursor)).toEqual([]);
      expect(project.ngLS.compilerFactory['compiler']).toBeNull();
    }
  });

  it('should not initialize the compiler for non-refactoring decorators like @Output and @HostBinding', () => {
    const project = createModuleAndProjectWithDeclarations(env, 'test', {
      'app.ts': `
        import {Directive, EventEmitter, HostBinding, Output} from '@angular/core';

        @Directive({})
        export class AppDirective {
          @Output() changed = new EventEmitter<void>();
          @HostBinding('class.active') active = false;
        }
      `,
    });
    const appFile = project.openFile('app.ts');

    for (const marker of ['App¦Directive', 'chan¦ged', 'act¦ive = false']) {
      appFile.moveCursorToText(marker);
      expect(project.getRefactoringsAtPosition('app.ts', appFile.cursor)).toEqual([]);
      expect(project.ngLS.compilerFactory['compiler']).toBeNull();
    }
  });

  it('should find @Input and @ViewChild refactorings without initializing the compiler and apply them cleanly', async () => {
    const project = createModuleAndProjectWithDeclarations(env, 'test', {
      'app.ts': `
        import {Component, ElementRef, Input, ViewChild} from '@angular/core';

        @Component({template: '<div #ref></div>'})
        export class AppComponent {
          @Input() bla = true;
          @ViewChild('ref') ref!: ElementRef;
        }
      `,
    });
    const appFile = project.openFile('app.ts');

    appFile.moveCursorToText('bl¦a = true');
    const inputRefactorings = project.getRefactoringsAtPosition('app.ts', appFile.cursor);
    expect(inputRefactorings.map((r) => r.name)).toEqual([
      'convert-field-to-signal-input-safe-mode',
      'convert-field-to-signal-input-best-effort-mode',
      'convert-full-class-to-signal-inputs-safe-mode',
      'convert-full-class-to-signal-inputs-best-effort-mode',
    ]);
    expect(project.ngLS.compilerFactory['compiler']).toBeNull();

    appFile.moveCursorToText('re¦f!: ElementRef');
    const queryRefactorings = project.getRefactoringsAtPosition('app.ts', appFile.cursor);
    expect(queryRefactorings.map((r) => r.name)).toEqual([
      'convert-field-to-signal-query-safe-mode',
      'convert-field-to-signal-query-best-effort-mode',
      'convert-full-class-to-signal-queries-safe-mode',
      'convert-full-class-to-signal-queries-best-effort-mode',
    ]);
    expect(project.ngLS.compilerFactory['compiler']).toBeNull();

    appFile.moveCursorToText('App¦Component');
    const classRefactorings = project.getRefactoringsAtPosition('app.ts', appFile.cursor);
    expect(classRefactorings.map((r) => r.name)).toEqual([
      'convert-full-class-to-signal-inputs-safe-mode',
      'convert-full-class-to-signal-inputs-best-effort-mode',
      'convert-full-class-to-signal-queries-safe-mode',
      'convert-full-class-to-signal-queries-best-effort-mode',
    ]);
    expect(project.ngLS.compilerFactory['compiler']).toBeNull();

    // Applying refactorings initializes the compiler on demand and computes edits.
    appFile.moveCursorToText('bl¦a = true');
    const inputResult = await project.applyRefactoring(
      'app.ts',
      appFile.cursor,
      inputRefactorings[0].name,
      () => {},
    );
    expect(inputResult?.errorMessage).toBeUndefined();
    expect(inputResult?.edits.length).toBeGreaterThan(0);

    appFile.moveCursorToText('re¦f!: ElementRef');
    const queryResult = await project.applyRefactoring(
      'app.ts',
      appFile.cursor,
      queryRefactorings[0].name,
      () => {},
    );
    expect(queryResult?.errorMessage).toBeUndefined();
    expect(queryResult?.edits.length).toBeGreaterThan(0);
  });
});
