/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {LanguageServiceTestEnv, OpenBuffer, Project} from '../testing';

describe('renaming selectors', () => {
  let env: LanguageServiceTestEnv;
  let project: Project;
  let fileNames: string[];

  afterEach(() => {
    // Clear the state so it's not accidentally carried over to the next test.
    env = undefined!;
    project = undefined!;
    fileNames = undefined!;
  });

  function setup(files: Record<string, string>): void {
    env = LanguageServiceTestEnv.setup();
    fileNames = Object.keys(files);
    project = env.addProject('test', files);
  }

  function open(fileName: string, textWithCursor: string): OpenBuffer {
    const file = project.openFile(fileName);
    file.moveCursorToText(textWithCursor);
    return file;
  }

  /**
   * Renames the symbol at the cursor of a file and returns the new contents of the files that were
   * changed by the rename, or `undefined` if the symbol cannot be renamed.
   *
   * Also verifies that the rename does not break the project.
   */
  function rename(file: OpenBuffer, newName: string): Record<string, string> | undefined {
    env.expectNoSourceDiagnostics();
    const locations = file.findRenameLocations();
    if (locations === undefined) {
      return undefined;
    }

    const changedFiles: Record<string, string> = {};
    for (const fileName of fileNames) {
      const absFileName = project.getAbsFileName(fileName);
      const spans = locations
        .filter((location) => location.fileName === absFileName)
        .map((location) => location.textSpan)
        // Apply the edits back to front, so that they do not affect each other's offsets.
        .sort((a, b) => b.start - a.start);
      if (spans.length === 0) {
        continue;
      }
      const buffer = project.openFile(fileName);
      let contents = buffer.contents;
      for (const span of spans) {
        contents =
          contents.slice(0, span.start) + newName + contents.slice(span.start + span.length);
      }
      buffer.contents = contents;
      changedFiles[fileName] = contents;
    }

    expect(new Set(locations.map((location) => location.fileName)).size)
      .withContext('all of the rename locations should be in the files of the project')
      .toBe(Object.keys(changedFiles).length);
    env.expectNoSourceDiagnostics();
    return changedFiles;
  }

  function getRenameInfo(file: OpenBuffer): {canRename: boolean; text?: string} {
    env.expectNoSourceDiagnostics();
    const info = file.getRenameInfo();
    if (!info.canRename) {
      return {canRename: false};
    }
    const {start, length} = info.triggerSpan;
    expect(file.contents.slice(start, start + length)).toBe(info.displayName);
    return {canRename: true, text: info.displayName};
  }

  describe('of components', () => {
    function getFiles(): Record<string, string> {
      return {
        'comp.ts': `
          import {Component} from '@angular/core';

          @Component({
            selector: 'my-comp',
            template: '<ng-content />',
          })
          export class MyComp {}
        `,
        'app.ts': `
          import {Component} from '@angular/core';
          import {MyComp} from './comp';

          @Component({
            template: '<my-comp>inline</my-comp> <my-comp />',
            imports: [MyComp],
          })
          export class AppCmp {}
        `,
        'other.ts': `
          import {Component} from '@angular/core';
          import {MyComp} from './comp';

          @Component({
            templateUrl: './other.html',
            imports: [MyComp],
          })
          export class OtherCmp {}
        `,
        'other.html': `<div>
          @if (true) {
            <my-comp class="nested">external</my-comp>
          }
        </div>`,
        'unrelated.ts': `
          import {Component, CUSTOM_ELEMENTS_SCHEMA} from '@angular/core';

          @Component({
            template: '<my-comp></my-comp>',
            schemas: [CUSTOM_ELEMENTS_SCHEMA],
          })
          export class UnrelatedCmp {}
        `,
      };
    }

    function expectAllUsagesToBeRenamed(result: Record<string, string> | undefined): void {
      expect(Object.keys(result!).sort()).toEqual(['app.ts', 'comp.ts', 'other.html']);
      expect(result!['comp.ts']).toContain(`selector: 'new-comp'`);
      expect(result!['app.ts']).toContain(`'<new-comp>inline</new-comp> <new-comp />'`);
      expect(result!['other.html']).toContain(`<new-comp class="nested">external</new-comp>`);
    }

    it('should rename the element from the selector', () => {
      setup(getFiles());
      const file = open('comp.ts', `selector: 'my-c¦omp'`);

      expect(getRenameInfo(file)).toEqual({canRename: true, text: 'my-comp'});
      expectAllUsagesToBeRenamed(rename(file, 'new-comp'));
    });

    it('should rename the element from a start tag in an inline template', () => {
      setup(getFiles());
      const file = open('app.ts', `<my-c¦omp>inline`);

      expect(getRenameInfo(file)).toEqual({canRename: true, text: 'my-comp'});
      expectAllUsagesToBeRenamed(rename(file, 'new-comp'));
    });

    it('should rename the element from an end tag in an external template', () => {
      setup(getFiles());
      const file = open('other.html', `external</my-c¦omp>`);

      expect(getRenameInfo(file)).toEqual({canRename: true, text: 'my-comp'});
      expectAllUsagesToBeRenamed(rename(file, 'new-comp'));
    });

    it('should not rename elements which do not match a component', () => {
      setup(getFiles());

      expect(rename(open('other.html', `<di¦v>`), 'section')).toBeUndefined();
      expect(rename(open('unrelated.ts', `<my-c¦omp>`), 'new-comp')).toBeUndefined();
    });

    it('should only rename the element name of a selector with attributes', () => {
      setup({
        'comp.ts': `
          import {Component} from '@angular/core';

          @Component({
            selector: 'my-comp[primary], my-comp[secondary]',
            template: '',
          })
          export class MyComp {}
        `,
        'app.ts': `
          import {Component} from '@angular/core';
          import {MyComp} from './comp';

          @Component({
            template: '<my-comp primary /> <my-comp secondary></my-comp> <div primary></div>',
            imports: [MyComp],
          })
          export class AppCmp {}
        `,
      });

      const result = rename(open('comp.ts', `my-c¦omp[primary]`), 'new-comp');

      expect(result!['comp.ts']).toContain(`selector: 'new-comp[primary], new-comp[secondary]'`);
      expect(result!['app.ts']).toContain(
        `'<new-comp primary /> <new-comp secondary></new-comp> <div primary></div>'`,
      );
    });

    it('should only rename the elements which are matched through the renamed name', () => {
      setup({
        'comp.ts': `
          import {Component} from '@angular/core';

          @Component({
            selector: 'my-comp, [my-comp]',
            template: '',
          })
          export class MyComp {}
        `,
        'app.ts': `
          import {Component} from '@angular/core';
          import {MyComp} from './comp';

          @Component({
            template: '<my-comp></my-comp> <div my-comp></div>',
            imports: [MyComp],
          })
          export class AppCmp {}
        `,
      });

      const result = rename(open('comp.ts', `selector: 'my-c¦omp,`), 'new-comp');

      expect(result!['comp.ts']).toContain(`selector: 'new-comp, [my-comp]'`);
      expect(result!['app.ts']).toContain(`'<new-comp></new-comp> <div my-comp></div>'`);
    });

    it('should rename the selectors of all directives which match an element', () => {
      setup({
        'comp.ts': `
          import {Component} from '@angular/core';

          @Component({
            selector: 'my-comp',
            template: '',
          })
          export class MyComp {}
        `,
        'dir.ts': `
          import {Directive} from '@angular/core';

          @Directive({selector: 'my-comp'})
          export class MyCompExtension {}
        `,
        'app.ts': `
          import {Component} from '@angular/core';
          import {MyComp} from './comp';
          import {MyCompExtension} from './dir';

          @Component({
            template: '<my-comp></my-comp>',
            imports: [MyComp, MyCompExtension],
          })
          export class AppCmp {}
        `,
        'other.ts': `
          import {Component} from '@angular/core';
          import {MyCompExtension} from './dir';

          @Component({
            template: '<my-comp />',
            imports: [MyCompExtension],
          })
          export class OtherCmp {}
        `,
      });

      const result = rename(open('comp.ts', `selector: 'my-c¦omp'`), 'new-comp');

      expect(result!['comp.ts']).toContain(`selector: 'new-comp'`);
      expect(result!['dir.ts']).toContain(`selector: 'new-comp'`);
      expect(result!['app.ts']).toContain(`'<new-comp></new-comp>'`);
      expect(result!['other.ts']).toContain(`'<new-comp />'`);
    });

    it('should rename the usages of a generic component', () => {
      setup({
        'comp.ts': `
          import {Component, input} from '@angular/core';

          @Component({
            selector: 'my-comp',
            template: '',
          })
          export class MyComp<T> {
            value = input<T>();
          }
        `,
        'app.ts': `
          import {Component} from '@angular/core';
          import {MyComp} from './comp';

          @Component({
            template: '<my-comp [value]="1"></my-comp>',
            imports: [MyComp],
          })
          export class AppCmp {}
        `,
      });

      const result = rename(open('comp.ts', `selector: 'my-c¦omp'`), 'new-comp');

      expect(result!['comp.ts']).toContain(`selector: 'new-comp'`);
      expect(result!['app.ts']).toContain(`'<new-comp [value]="1"></new-comp>'`);
    });

    it('should rename the usages in components of the same file and of an NgModule', () => {
      setup({
        'comp.ts': `
          import {Component, NgModule} from '@angular/core';

          @Component({
            selector: 'my-comp',
            template: '',
            standalone: false,
          })
          export class MyComp {}

          @NgModule({declarations: [MyComp], exports: [MyComp]})
          export class MyModule {}

          @Component({
            template: \`
              <my-comp></my-comp>
              <my-comp />
            \`,
            imports: [MyModule],
          })
          class LocalCmp {}
        `,
        'app.ts': `
          import {Component} from '@angular/core';
          import {MyModule} from './comp';

          @Component({
            template: '<my-comp></my-comp>',
            imports: [MyModule],
          })
          export class AppCmp {}
        `,
      });

      const result = rename(open('app.ts', `<my-c¦omp>`), 'new-comp');

      expect(result!['comp.ts']).toContain(`selector: 'new-comp'`);
      expect(result!['comp.ts']).toContain(`<new-comp></new-comp>\n              <new-comp />`);
      expect(result!['app.ts']).toContain(`'<new-comp></new-comp>'`);
    });

    it('should not rename an element in a template that is not a plain string', () => {
      setup({
        'comp.ts': `
          import {Component} from '@angular/core';

          @Component({
            selector: 'my-comp',
            template: '',
          })
          export class MyComp {}
        `,
        'app.ts': `
          import {Component} from '@angular/core';
          import {MyComp} from './comp';

          const CONTENT = 'content';

          @Component({
            template: '<my-comp>' + CONTENT + '</my-comp>',
            imports: [MyComp],
          })
          export class AppCmp {}
        `,
      });

      expect(rename(open('comp.ts', `selector: 'my-c¦omp'`), 'new-comp')).toBeUndefined();
    });

    it('should not rename a selector which is not a string literal', () => {
      setup({
        'comp.ts': `
          import {Component} from '@angular/core';

          const SELECTOR = 'my-comp';

          @Component({
            selector: SELECTOR,
            template: '',
          })
          export class MyComp {}
        `,
        'app.ts': `
          import {Component} from '@angular/core';
          import {MyComp} from './comp';

          @Component({
            template: '<my-comp></my-comp>',
            imports: [MyComp],
          })
          export class AppCmp {}
        `,
      });

      expect(rename(open('app.ts', `<my-c¦omp>`), 'new-comp')).toBeUndefined();
    });
  });

  describe('of directives', () => {
    it('should rename an attribute from the selector', () => {
      setup({
        'dir.ts': `
          import {Directive} from '@angular/core';

          @Directive({selector: '[myDir]'})
          export class MyDir {}
        `,
        'app.ts': `
          import {Component} from '@angular/core';
          import {MyDir} from './dir';

          @Component({
            templateUrl: './app.html',
            imports: [MyDir],
          })
          export class AppCmp {}
        `,
        'app.html': `
          <div myDir></div>
          <ng-template myDir></ng-template>
          <span title="myDir">myDir</span>
        `,
      });
      const file = open('dir.ts', `[my¦Dir]`);

      expect(getRenameInfo(file)).toEqual({canRename: true, text: 'myDir'});
      const result = rename(file, 'newDir');

      expect(result!['dir.ts']).toContain(`selector: '[newDir]'`);
      expect(result!['app.html']).toContain(`<div newDir></div>`);
      expect(result!['app.html']).toContain(`<ng-template newDir></ng-template>`);
      expect(result!['app.html']).toContain(`<span title="myDir">myDir</span>`);
    });

    it('should rename an attribute from a template', () => {
      setup({
        'dir.ts': `
          import {Directive} from '@angular/core';

          @Directive({selector: 'button[myDir], a[myDir]'})
          export class MyDir {}
        `,
        'app.ts': `
          import {Component} from '@angular/core';
          import {MyDir} from './dir';

          @Component({
            template: '<button myDir></button> <a myDir></a> <div myDir></div>',
            imports: [MyDir],
          })
          export class AppCmp {}
        `,
      });
      const file = open('app.ts', `<button my¦Dir>`);

      expect(getRenameInfo(file)).toEqual({canRename: true, text: 'myDir'});
      const result = rename(file, 'newDir');

      expect(result!['dir.ts']).toContain(`selector: 'button[newDir], a[newDir]'`);
      // The `div` is not matched by the directive, so its attribute is left alone.
      expect(result!['app.ts']).toContain(
        `'<button newDir></button> <a newDir></a> <div myDir></div>'`,
      );
    });

    it('should rename an input with the same name as the attribute', () => {
      setup({
        'dir.ts': `
          import {Directive, Input} from '@angular/core';

          @Directive({selector: '[myDir]'})
          export class MyDir {
            @Input() myDir = '';

            log() {
              console.log(this.myDir);
            }
          }
        `,
        'app.ts': `
          import {Component} from '@angular/core';
          import {MyDir} from './dir';

          @Component({
            template: '<div myDir="static"></div> <div [myDir]="value"></div>',
            imports: [MyDir],
          })
          export class AppCmp {
            value = 'dynamic';
          }
        `,
      });

      const result = rename(open('dir.ts', `[my¦Dir]`), 'newDir');

      expect(result!['dir.ts']).toContain(`selector: '[newDir]'`);
      expect(result!['dir.ts']).toContain(`@Input() newDir = '';`);
      expect(result!['dir.ts']).toContain(`console.log(this.newDir);`);
      expect(result!['app.ts']).toContain(
        `'<div newDir="static"></div> <div [newDir]="value"></div>'`,
      );
    });

    it('should rename the selector along with an input from a template', () => {
      setup({
        'dir.ts': `
          import {Directive, input} from '@angular/core';

          @Directive({selector: '[myDir]'})
          export class MyDir {
            myDir = input('');
          }
        `,
        'app.ts': `
          import {Component} from '@angular/core';
          import {MyDir} from './dir';

          @Component({
            template: '<div [myDir]="value"></div>',
            imports: [MyDir],
          })
          export class AppCmp {
            value = 'dynamic';
          }
        `,
      });

      const result = rename(open('app.ts', `[my¦Dir]="value"`), 'newDir');

      expect(result!['dir.ts']).toContain(`selector: '[newDir]'`);
      expect(result!['dir.ts']).toContain(`newDir = input('');`);
      expect(result!['app.ts']).toContain(`'<div [newDir]="value"></div>'`);
    });

    it('should rename an output and a model with the same name as the attribute', () => {
      setup({
        'dir.ts': `
          import {Directive, model, output} from '@angular/core';

          @Directive({selector: '[myEvent]'})
          export class MyEventDir {
            myEvent = output<string>();
          }

          @Directive({selector: '[myModel]'})
          export class MyModelDir {
            myModel = model('');
          }
        `,
        'app.ts': `
          import {Component} from '@angular/core';
          import {MyEventDir, MyModelDir} from './dir';

          @Component({
            template: '<div (myEvent)="value = $event"></div> <div [(myModel)]="value"></div>',
            imports: [MyEventDir, MyModelDir],
          })
          export class AppCmp {
            value = '';
          }
        `,
      });

      const eventResult = rename(open('dir.ts', `[my¦Event]`), 'newEvent');
      expect(eventResult!['dir.ts']).toContain(`selector: '[newEvent]'`);
      expect(eventResult!['dir.ts']).toContain(`newEvent = output<string>();`);
      expect(eventResult!['app.ts']).toContain(`<div (newEvent)="value = $event"></div>`);

      const modelResult = rename(open('dir.ts', `[my¦Model]`), 'newModel');
      expect(modelResult!['dir.ts']).toContain(`selector: '[newModel]'`);
      expect(modelResult!['dir.ts']).toContain(`newModel = model('');`);
      expect(modelResult!['app.ts']).toContain(`<div [(newModel)]="value"></div>`);
    });

    it('should not rename an attribute which is bound to an aliased input', () => {
      setup({
        'dir.ts': `
          import {Directive, input} from '@angular/core';

          @Directive({selector: '[myDir]'})
          export class MyDir {
            value = input('', {alias: 'myDir'});
          }
        `,
        'app.ts': `
          import {Component} from '@angular/core';
          import {MyDir} from './dir';

          @Component({
            template: '<div myDir="static"></div>',
            imports: [MyDir],
          })
          export class AppCmp {}
        `,
      });

      expect(rename(open('dir.ts', `[my¦Dir]`), 'newDir')).toBeUndefined();
    });

    it('should rename the selectors of all directives which share an attribute', () => {
      setup({
        'dir.ts': `
          import {Directive} from '@angular/core';

          @Directive({selector: '[shared]'})
          export class FirstDir {}

          @Directive({selector: 'button[shared]'})
          export class SecondDir {}
        `,
        'app.ts': `
          import {Component} from '@angular/core';
          import {FirstDir, SecondDir} from './dir';

          @Component({
            template: '<div shared></div> <button shared></button>',
            imports: [FirstDir, SecondDir],
          })
          export class AppCmp {}
        `,
        'other.ts': `
          import {Component} from '@angular/core';
          import {SecondDir} from './dir';

          @Component({
            template: '<button shared></button>',
            imports: [SecondDir],
          })
          export class OtherCmp {}
        `,
      });

      const result = rename(open('dir.ts', `'[sha¦red]'`), 'renamed');

      expect(result!['dir.ts']).toContain(`selector: '[renamed]'`);
      expect(result!['dir.ts']).toContain(`selector: 'button[renamed]'`);
      expect(result!['app.ts']).toContain(`'<div renamed></div> <button renamed></button>'`);
      expect(result!['other.ts']).toContain(`'<button renamed></button>'`);
    });

    it('should rename the inputs of other directives which are bound to the attribute', () => {
      setup({
        'dir.ts': `
          import {Directive, input} from '@angular/core';

          @Directive({selector: '[myDir]'})
          export class MyDir {}

          @Directive({selector: '[consumer]'})
          export class ConsumerDir {
            myDir = input('');
          }
        `,
        'app.ts': `
          import {Component} from '@angular/core';
          import {ConsumerDir, MyDir} from './dir';

          @Component({
            template: '<div consumer [myDir]="value"></div>',
            imports: [ConsumerDir, MyDir],
          })
          export class AppCmp {
            value = '';
          }
        `,
      });

      const result = rename(open('dir.ts', `'[my¦Dir]'`), 'newDir');

      expect(result!['dir.ts']).toContain(`selector: '[newDir]'`);
      expect(result!['dir.ts']).toContain(`newDir = input('');`);
      expect(result!['app.ts']).toContain(`'<div consumer [newDir]="value"></div>'`);
    });

    it('should rename a structural directive', () => {
      setup({
        'dir.ts': `
          import {Directive, input} from '@angular/core';

          @Directive({selector: '[myUnless]'})
          export class MyUnless {
            myUnless = input(false);
          }
        `,
        'app.ts': `
          import {Component} from '@angular/core';
          import {MyUnless} from './dir';

          @Component({
            templateUrl: './app.html',
            imports: [MyUnless],
          })
          export class AppCmp {
            hidden = false;
          }
        `,
        'app.html': `
          <div *myUnless="hidden" class="shorthand"></div>
          <ng-template [myUnless]="hidden"></ng-template>
        `,
      });

      const result = rename(open('app.html', `*my¦Unless`), 'newUnless');

      expect(result!['dir.ts']).toContain(`selector: '[newUnless]'`);
      expect(result!['dir.ts']).toContain(`newUnless = input(false);`);
      expect(result!['app.html']).toContain(`<div *newUnless="hidden" class="shorthand"></div>`);
      expect(result!['app.html']).toContain(`<ng-template [newUnless]="hidden"></ng-template>`);
    });

    it('should not rename a structural directive with bindings derived from its name', () => {
      setup({
        'dir.ts': `
          import {Directive, input} from '@angular/core';

          @Directive({selector: '[myFor][myForOf]'})
          export class MyFor {
            myForOf = input<string[]>([]);
          }
        `,
        'app.ts': `
          import {Component} from '@angular/core';
          import {MyFor} from './dir';

          @Component({
            template: '<div *myFor="let item of items"></div>',
            imports: [MyFor],
          })
          export class AppCmp {
            items = [];
          }
        `,
      });

      expect(rename(open('dir.ts', `'[my¦For]`), 'newFor')).toBeUndefined();
      expect(rename(open('dir.ts', `[my¦ForOf]`), 'newForOf')).toBeUndefined();
    });

    it('should not rename a directive from a library', () => {
      setup({
        'app.ts': `
          import {Component} from '@angular/core';
          import {CommonModule} from '@angular/common';

          @Component({
            template: '<ng-template [ngIf]="true"></ng-template>',
            imports: [CommonModule],
          })
          export class AppCmp {}
        `,
      });

      expect(rename(open('app.ts', `[ng¦If]`), 'newIf')).toBeUndefined();
    });
  });

  describe('rename info', () => {
    function getInfoInSelector(selector: string): {canRename: boolean; text?: string} {
      const {text, cursor} = extractCursor(selector);
      setup({
        'dir.ts': `
          import {Directive} from '@angular/core';

          @Directive({selector: '${text}'})
          export class MyDir {}
        `,
      });
      const file = project.openFile('dir.ts');
      file.moveCursorToText(`selector: '${text.slice(0, cursor)}¦${text.slice(cursor)}'`);
      return getRenameInfo(file);
    }

    function extractCursor(textWithCursor: string): {text: string; cursor: number} {
      const cursor = textWithCursor.indexOf('¦');
      return {text: textWithCursor.replace('¦', ''), cursor};
    }

    it('should be available for element names', () => {
      expect(getInfoInSelector('¦my-dir')).toEqual({canRename: true, text: 'my-dir'});
      expect(getInfoInSelector('my-dir¦')).toEqual({canRename: true, text: 'my-dir'});
      expect(getInfoInSelector('other, my-¦dir[attr]')).toEqual({canRename: true, text: 'my-dir'});
    });

    it('should be available for attribute names', () => {
      expect(getInfoInSelector('[my¦Dir]')).toEqual({canRename: true, text: 'myDir'});
      expect(getInfoInSelector('button[type=submit][my¦Dir]')).toEqual({
        canRename: true,
        text: 'myDir',
      });
      expect(getInfoInSelector('[myDir¦=value]')).toEqual({canRename: true, text: 'myDir'});
    });

    it('should not be available for other parts of a selector', () => {
      expect(getInfoInSelector('[myDir=val¦ue]').canRename).toBeFalse();
      expect(getInfoInSelector('[myDir].my-¦class').canRename).toBeFalse();
      expect(getInfoInSelector('[myDir]:not([oth¦er])').canRename).toBeFalse();
      expect(getInfoInSelector('[myDir]:not(spa¦n)').canRename).toBeFalse();
      expect(getInfoInSelector('ng-temp¦late[myDir]').canRename).toBeFalse();
      expect(getInfoInSelector('[myDir],¦ [other]').canRename).toBeFalse();
    });

    it('should not be available for strings which are not a selector', () => {
      setup({
        'comp.ts': `
          import {Component} from '@angular/core';

          @Component({
            selector: 'my-comp',
            template: '',
            host: {'class': 'my-comp-host'},
          })
          export class MyComp {
            selector = 'my-other-comp';
          }
        `,
      });

      expect(getRenameInfo(open('comp.ts', `my-comp-h¦ost`)).canRename).toBeFalse();
      expect(getRenameInfo(open('comp.ts', `my-other-c¦omp`)).canRename).toBeFalse();
    });
  });
});
