/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import ts from 'typescript';
import {runInEachFileSystem} from '../../src/ngtsc/file_system/testing';
import {loadStandardTestFiles} from '../../src/ngtsc/testing';
import {NgtscTestEnvironment} from './env';

const testFiles = loadStandardTestFiles();

runInEachFileSystem(() => {
  describe('unused private members', () => {
    let env!: NgtscTestEnvironment;

    beforeEach(() => {
      env = NgtscTestEnvironment.setup(testFiles);
      env.tsconfig({strictTemplates: true}, {noUnusedLocals: true});
    });

    function getMessages(): string[] {
      return env
        .driveDiagnostics()
        .map((diag) => ts.flattenDiagnosticMessageText(diag.messageText, '\n'));
    }

    it('should not report members that are read in the template', () => {
      env.write(
        'test.ts',
        `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @if (visible) {
                <button [title]="title" (click)="save(id)">{{ this.label }}</button>
              }
            \`,
          })
          export class TestCmp {
            private visible = true;
            private title = 'title';
            private label = 'label';
            private get id() { return 1; }
            private save(id: number) {}
          }
        `,
      );

      expect(getMessages()).toEqual([]);
      // The test environment sets `noEmitOnError`, so this also covers TypeScript's check on emit.
      expect(env.getContents('test.js')).toContain('class TestCmp');
    });

    it('should not report members that are read in an external template', () => {
      env.write('test.html', '{{ title }}');
      env.write(
        'test.ts',
        `
          import {Component} from '@angular/core';

          @Component({templateUrl: './test.html'})
          export class TestCmp {
            private title = 'title';
          }
        `,
      );

      expect(getMessages()).toEqual([]);
    });

    it('should not report parameter properties that are read in the template', () => {
      env.write(
        'test.ts',
        `
          import {Component, Injectable} from '@angular/core';

          @Injectable({providedIn: 'root'})
          export class Service {
            name = 'name';
          }

          @Component({template: '{{ service.name }}'})
          export class TestCmp {
            constructor(private service: Service, private unused: Service) {}
          }
        `,
      );

      expect(getMessages()).toEqual([`Property 'unused' is declared but its value is never read.`]);
    });

    it('should not report members that are read in host bindings', () => {
      env.write(
        'test.ts',
        `
          import {Component, Directive} from '@angular/core';

          @Component({template: '', host: {'[id]': 'id', '(click)': 'onClick()'}})
          export class TestCmp {
            private id = 'id';
            private onClick() {}
          }

          @Directive({host: {'[id]': 'id'}})
          export class TestDir {
            private id = 'id';
            private unused = 'unused';
          }
        `,
      );

      expect(getMessages()).toEqual([`'unused' is declared but its value is never read.`]);
    });

    it('should report members that are not read in the template', () => {
      env.write(
        'test.ts',
        `
          import {Component} from '@angular/core';

          @Component({template: '{{ title }} {{ other.unused }}'})
          export class TestCmp {
            other = {unused: 1};
            private title = 'title';
            private unused = 'unused';
          }
        `,
      );

      expect(getMessages()).toEqual([`'unused' is declared but its value is never read.`]);
    });

    it('should report members that are only written to in the template', () => {
      env.write(
        'test.ts',
        `
          import {Component} from '@angular/core';

          @Component({template: '<button (click)="count = next"></button>'})
          export class TestCmp {
            private count = 0;
            private next = 1;
          }
        `,
      );

      expect(getMessages()).toEqual([`'count' is declared but its value is never read.`]);
    });

    it('should report members that are shadowed by a template declaration', () => {
      env.write(
        'test.ts',
        `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @let title = 1;
              {{ title }}
              @for (item of items; track item) { {{ item }} }
            \`,
          })
          export class TestCmp {
            private items = [1];
            private item = 1;
            private title = 'title';
          }
        `,
      );

      expect(getMessages()).toEqual([
        `'item' is declared but its value is never read.`,
        `'title' is declared but its value is never read.`,
      ]);
    });

    it('should report members with the name of a member that another component reads', () => {
      env.write(
        'test.ts',
        `
          import {Component} from '@angular/core';

          @Component({template: '{{ title }}'})
          export class TestCmp {
            private title = 'title';
          }

          @Component({template: ''})
          export class OtherCmp {
            private title = 'title';
          }

          export class NotAComponent {
            private title = 'title';
          }
        `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(2);
      expect(diags.map((diag) => getClassName(diag))).toEqual(['OtherCmp', 'NotAComponent']);
    });

    it('should report the errors of a component instead of its unused members', () => {
      env.write(
        'test.ts',
        `
          import {Component} from '@angular/core';

          class NotADirective {}

          @Component({template: '{{ title }}', imports: [NotADirective]})
          export class TestCmp {
            private title = 'title';
          }
        `,
      );

      const messages = getMessages();
      expect(messages.length).toBe(1);
      expect(messages[0]).toContain('Component imports must be standalone components');
    });

    it('should keep reporting template errors in incremental builds', () => {
      env.enableMultipleCompilations();
      env.write(
        'broken.ts',
        `
          import {Component} from '@angular/core';

          @Component({template: '{{ doesNotExist }}'})
          export class BrokenCmp {}
        `,
      );
      env.write(
        'test.ts',
        `
          import {Component} from '@angular/core';

          @Component({template: '{{ title }}'})
          export class TestCmp {
            private title = 'title';
            private unused = 'unused';
          }
        `,
      );
      expect(getMessages()).toEqual([`'unused' is declared but its value is never read.`]);

      env.write(
        'test.ts',
        `
          import {Component} from '@angular/core';

          @Component({template: '{{ title }}'})
          export class TestCmp {
            private title = 'title';
          }
        `,
      );
      expect(getMessages()).toEqual([
        `Property 'doesNotExist' does not exist on type 'BrokenCmp'.`,
      ]);
    });
  });
});

function getClassName(diag: ts.Diagnostic): string {
  const clazz = diag
    .file!.statements.filter(ts.isClassDeclaration)
    .find((node) => node.pos <= diag.start! && diag.start! < node.end)!;
  return clazz.name!.text;
}
