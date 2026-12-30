/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import ts from 'typescript';

import {DiagnosticCategoryLabel} from '../../src/ngtsc/core/api';
import {ErrorCode, ngErrorCode} from '../../src/ngtsc/diagnostics';
import {absoluteFrom as _, getSourceFileOrError} from '../../src/ngtsc/file_system';
import {runInEachFileSystem} from '../../src/ngtsc/file_system/testing';
import {
  expectCompleteReuse,
  getSourceCodeForDiagnostic,
  loadStandardTestFiles,
} from '../../src/ngtsc/testing';
import {factory as invalidBananaInBoxFactory} from '../../src/ngtsc/typecheck/extended/checks/invalid_banana_in_box';

import {NgtscTestEnvironment} from './env';

const testFiles = loadStandardTestFiles({fakeCommon: true});

runInEachFileSystem(() => {
  describe('ngtsc type checking', () => {
    let env!: NgtscTestEnvironment;

    beforeEach(() => {
      env = NgtscTestEnvironment.setup(testFiles);
      env.tsconfig({strictTemplates: true});
      env.write(
        'node_modules/@angular/animations/index.d.ts',
        `
        export declare class AnimationEvent {
          element: any;
        }
      `,
      );
    });

    it('should check a simple component', () => {
      env.write(
        'test.ts',
        `
        import {Component, NgModule} from '@angular/core';

        @Component({
          selector: 'test',
          template: 'I am a simple template with no type info',
          standalone: false,
        })
        class TestCmp {}

        @NgModule({
          declarations: [TestCmp],
        })
        class Module {}
      `,
      );

      env.driveMain();
    });

    it('should have accurate diagnostics in a template using crlf line endings', () => {
      env.write(
        'test.ts',
        `
        import {Component} from '@angular/core';

        @Component({
          selector: 'test',
          templateUrl: './test.html',
          standalone: false,
        })
        class TestCmp {}
      `,
      );
      env.write('test.html', '<span>\r\n{{does_not_exist}}\r\n</span>');

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(getSourceCodeForDiagnostic(diags[0])).toBe('does_not_exist');
    });

    it('should type check templates using a non-exported dependency from the same file', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
        import {Component, input} from '@angular/core';

        @Component({
          selector: 'sub-cmp',
          template: '',
        })
        class Sub { // intentionally not exported
          someInput = input.required<string>();
        }

        @Component({
          template: \`<sub-cmp [someInput]="''" />\`,
          imports: [Sub],
        })
        export class MyComponent {}
      `,
      );

      expect(env.driveDiagnostics()).toEqual([]);
    });

    it('should report binding errors on a non-exported dependency from the same file', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
        import {Component, input} from '@angular/core';

        @Component({
          selector: 'sub-cmp',
          template: '',
        })
        class Sub { // intentionally not exported
          someInput = input.required<string>();
        }

        @Component({
          template: \`<sub-cmp [someInput]="1" />\`,
          imports: [Sub],
        })
        export class MyComponent {}
      `,
      );

      const diagnostics = env.driveDiagnostics();
      expect(diagnostics.length).toBe(1);
      expect(diagnostics[0].messageText).toBe(`Type 'number' is not assignable to type 'string'.`);
    });

    it('should check regular attributes that are directive inputs', () => {
      env.tsconfig({
        strictTemplates: true,
        strictInputTypes: true,
        strictAttributeTypes: true,
      });
      env.write(
        'test.ts',
        `
        import {Component, Directive, NgModule, Input} from '@angular/core';

        @Component({
          selector: 'test',
          template: '<div dir foo="2"></div>',
          standalone: false,
        })
        class TestCmp {}

        @Directive({
          selector: '[dir]',
          standalone: false,
        })
        class TestDir {
          @Input() foo: number;
        }

        @NgModule({
          declarations: [TestCmp, TestDir],
        })
        class Module {}
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].messageText).toEqual(`Type 'string' is not assignable to type 'number'.`);
      // The reported error code should be in the TS error space, not a -99 "NG" code.
      expect(diags[0].code).toBeGreaterThan(0);
    });

    // This is not supported at runtime
    xit('should produce diagnostics when mapping to multiple fields and bound types are incorrect', () => {
      env.tsconfig({
        strictTemplates: true,
        strictInputTypes: true,
        strictAttributeTypes: true,
      });
      env.write(
        'test.ts',
        `
        import {Component, Directive, NgModule, Input} from '@angular/core';

        @Component({
          selector: 'test',
          template: '<div dir foo="2"></div>',
          standalone: false,
        })
        class TestCmp {}

        @Directive({
          selector: '[dir]',
          standalone: false,
        })
        class TestDir {
          @Input('foo') foo1: number;
          @Input('foo') foo2: number;
        }

        @NgModule({
          declarations: [TestCmp, TestDir],
        })
        class Module {}
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(2);
      expect(diags[0].messageText).toEqual(`Type 'string' is not assignable to type 'number'.`);
      expect(diags[1].messageText).toEqual(`Type 'string' is not assignable to type 'number'.`);
    });

    it('should support inputs and outputs with names that are not JavaScript identifiers', () => {
      env.tsconfig({
        strictTemplates: true,
        strictInputTypes: true,
        strictOutputEventTypes: true,
      });
      env.write(
        'test.ts',
        `
        import {Component, Directive, NgModule, EventEmitter} from '@angular/core';

        @Component({
          selector: 'test',
          template: '<div dir [some-input.xs]="2" (some-output)="handleEvent($event)"></div>',
          standalone: false,
        })
        class TestCmp {
          handleEvent(event: number): void {}
        }

        @Directive({
          selector: '[dir]',
          inputs: ['some-input.xs'],
          outputs: ['some-output'],
          standalone: false,
        })
        class TestDir {
          'some-input.xs': string;
          'some-output': EventEmitter<string>;
        }

        @NgModule({
          declarations: [TestCmp, TestDir],
        })
        class Module {}
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(2);
      expect(diags[0].messageText).toEqual(`Type 'number' is not assignable to type 'string'.`);
      expect(diags[1].messageText).toEqual(
        `Argument of type 'string' is not assignable to parameter of type 'number'.`,
      );
    });

    /** This is not supported at runtime */
    xit('should support one input property mapping to multiple fields', () => {
      env.write(
        'test.ts',
        `
        import {Component, Directive, Input, NgModule} from '@angular/core';

        @Directive({
          selector: '[dir]',
          standalone: false,
        })
        export class Dir {

          @Input('propertyName') fieldA!: string;
          @Input('propertyName') fieldB!: string;
        }

        @Component({
          selector: 'test-cmp',
          template: '<div dir propertyName="test"></div>',
          standalone: false,
        })
        export class Cmp {}

        @NgModule({declarations: [Dir, Cmp]})
        export class Module {}
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(0);
    });

    it('should check event bindings', () => {
      env.tsconfig({strictTemplates: true, strictOutputEventTypes: true});
      env.write(
        'test.ts',
        `
        import {Component, Directive, EventEmitter, NgModule, Output} from '@angular/core';

        @Component({
          selector: 'test',
          template: '<div dir (update)="update($event); updated = true" (focus)="update($event); focused = true"></div>',
          standalone: false,
        })
        class TestCmp {
          update(data: string) {}
        }

        @Directive({
          selector: '[dir]',
          standalone: false,
        })
        class TestDir {
          @Output() update = new EventEmitter<number>();
        }

        @NgModule({
          declarations: [TestCmp, TestDir],
        })
        class Module {}
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(4);
      expect(diags[0].messageText).toEqual(
        `Argument of type 'number' is not assignable to parameter of type 'string'.`,
      );
      expect(diags[1].messageText).toEqual(
        `Property 'updated' does not exist on type 'TestCmp'. Did you mean 'update'?`,
      );
      expect(diags[2].messageText).toEqual(
        `Argument of type 'FocusEvent' is not assignable to parameter of type 'string'.`,
      );
      expect(diags[3].messageText).toEqual(`Property 'focused' does not exist on type 'TestCmp'.`);
    });

    // https://github.com/angular/angular/issues/35073
    it('ngIf should narrow on output types', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
        import {CommonModule} from '@angular/common';
        import {Component, NgModule} from '@angular/core';

        @Component({
          selector: 'test',
          template: '<div *ngIf="person" (click)="handleEvent(person.name)"></div>',
          standalone: false,
        })
        class TestCmp {
          person?: { name: string; };
          handleEvent(name: string) {}
        }

        @NgModule({
          imports: [CommonModule],
          declarations: [TestCmp],
        })
        class Module {}
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(0);
    });

    it('ngIf should narrow on output types across multiple guards', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
        import {CommonModule} from '@angular/common';
        import {Component, NgModule} from '@angular/core';

        @Component({
          selector: 'test',
          template: '<div *ngIf="person"><div *ngIf="person.name" (click)="handleEvent(person.name)"></div></div>',
          standalone: false,
        })
        class TestCmp {
          person?: { name?: string; };
          handleEvent(name: string) {}
        }

        @NgModule({
          imports: [CommonModule],
          declarations: [TestCmp],
        })
        class Module {}
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(0);
    });

    it('should support a directive being used in its own input expression', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
        import {Component, Directive, NgModule, Input} from '@angular/core';

        @Component({
          selector: 'test',
          template: '<target-cmp #ref [foo]="ref.bar"></target-cmp>',
          standalone: false,
        })
        export class TestCmp {}

        @Component({
          template: '',
          selector: 'target-cmp',
          standalone: false,
        })
        export class TargetCmp {
          readonly bar = 'test';
          @Input() foo: string;
        }

        @NgModule({
          declarations: [TestCmp, TargetCmp],
        })
        export class Module {}
      `,
      );
      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(0);
    });

    // https://devblogs.microsoft.com/typescript/announcing-typescript-4-3-beta/#separate-write-types-on-properties
    it('should support separate write types on inputs', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
        import {Component, NgModule, Input} from '@angular/core';

        @Component({
          selector: 'test',
          template: '<target-cmp disabled></target-cmp>',
          standalone: false,
        })
        export class TestCmp {}

        @Component({
          template: '',
          selector: 'target-cmp',
          standalone: false,
        })
        export class TargetCmp {
          @Input()
          get disabled(): boolean { return this._disabled; }
          set disabled(value: string|boolean) { this._disabled = value === '' || !!value; }
          private _disabled = false;
        }

        @NgModule({
          declarations: [TestCmp, TargetCmp],
        })
        export class Module {}
      `,
      );
      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(0);
    });

    it('should check split two way binding', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
        import {Component, Input, NgModule} from '@angular/core';

        @Component({
          selector: 'test',
          template: '<child-cmp [(value)]="counterValue"></child-cmp>',
          standalone: false,
        })

        export class TestCmp {
          counterValue = 0;
        }

        @Component({
          selector: 'child-cmp',
          template: '',
          standalone: false,
        })

        export class ChildCmp {
          @Input() value = 0;
        }

        @NgModule({
          declarations: [TestCmp, ChildCmp],
        })
        export class Module {}
      `,
      );
      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].code).toBe(ngErrorCode(ErrorCode.SPLIT_TWO_WAY_BINDING));
      expect(getSourceCodeForDiagnostic(diags[0])).toBe('value');
      expect(diags[0].relatedInformation!.length).toBe(2);
      expect(getSourceCodeForDiagnostic(diags[0].relatedInformation![0])).toBe('ChildCmp');
      expect(getSourceCodeForDiagnostic(diags[0].relatedInformation![1])).toBe('child-cmp');
    });

    it('when input and output go to different directives', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
        import {Component, Input, NgModule, Output, Directive} from '@angular/core';

        @Component({
          selector: 'test',
          template: '<child-cmp [(value)]="counterValue"></child-cmp>',
          standalone: false,
        })
        export class TestCmp {
          counterValue = 0;
        }

        @Directive({
          selector: 'child-cmp',
          standalone: false,
        })
        export class ChildCmpDir {
          @Output() valueChange: any;
        }

        @Component({
          selector: 'child-cmp',
          template: '',
          standalone: false,
        })
        export class ChildCmp {
          @Input() value = 0;
        }

        @NgModule({
          declarations: [TestCmp, ChildCmp, ChildCmpDir],
        })
        export class Module {}
      `,
      );
      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].code).toBe(ngErrorCode(ErrorCode.SPLIT_TWO_WAY_BINDING));
      expect(getSourceCodeForDiagnostic(diags[0])).toBe('value');
      expect(diags[0].relatedInformation!.length).toBe(2);
      expect(getSourceCodeForDiagnostic(diags[0].relatedInformation![0])).toBe('ChildCmp');
      expect(getSourceCodeForDiagnostic(diags[0].relatedInformation![1])).toBe('ChildCmpDir');
    });

    it('should type check a two-way binding to a generic property', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
        import {Component, Directive, Input, Output, EventEmitter} from '@angular/core';

        @Directive({selector: '[dir]'})
        export class Dir<T extends {id: string}> {
          @Input() val!: T;
          @Output() valChange = new EventEmitter<T>();
        }

        @Component({
          template: '<input dir [(val)]="invalidType">',
          imports: [Dir],
        })
        export class FooCmp {
          invalidType = {id: 1};
        }
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].messageText).toEqual(
        jasmine.objectContaining({
          messageText: `Type '{ id: number; }' is not assignable to type '{ id: string; }'.`,
        }),
      );
    });

    it('should use the setter type when assigning using a two-way binding to an input with different getter and setter types', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
            import {Component, Directive, Input, Output, EventEmitter} from '@angular/core';

            @Directive({selector: '[dir]'})
            export class Dir {
              @Input()
              set val(value: string | null | undefined) {
                this._val = value as string;
              }
              get val(): string {
                return this._val;
              }
              private _val: string;

              @Output() valChange = new EventEmitter<string>();
            }

            @Component({
              template: '<input dir [(val)]="nullableType">',
              imports: [Dir],
            })
            export class FooCmp {
              nullableType: string | null = null;
            }
          `,
      );

      const diags = env.driveDiagnostics();
      expect(diags).toEqual([]);
    });

    it('should type check a two-way binding to a function value', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
        import {Component, Directive, Input, Output, EventEmitter} from '@angular/core';

        type TestFn = (val: number | null | undefined) => string;

        @Directive({selector: '[dir]'})
        export class Dir {
          @Input() val!: TestFn;
          @Output() valChange = new EventEmitter<TestFn>();
        }

        @Component({
          template: '<input dir [(val)]="invalidType">',
                    imports: [Dir],
        })
        export class FooCmp {
          invalidType = (val: string) => 0;
        }
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].messageText).toEqual(
        jasmine.objectContaining({
          messageText: `Type '(val: string) => number' is not assignable to type 'TestFn'.`,
        }),
      );
    });

    it('should be able to cast to any in a two-way binding', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
        import {Component, Directive, Input, Output, EventEmitter} from '@angular/core';

        @Directive({selector: '[dir]'})
        export class Dir {
          @Input() val!: number;
          @Output() valChange = new EventEmitter<number>();
        }

        @Component({
          template: '<input dir [(val)]="$any(invalidType)">',
          imports: [Dir],
        })
        export class FooCmp {
          invalidType = 'hello';
        }
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(0);
    });

    it('should check the fallback content of ng-content', () => {
      env.write(
        'test.ts',
        `
        import {Component} from '@angular/core';

        @Component({
          template: \`
            <ng-content>
              <button (click)="acceptsNumber('hello')"></button>
            </ng-content>
          \`,
        })
        class TestCmp {
          acceptsNumber(value: number) {}
        }
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].messageText).toContain(
        `Argument of type 'string' is not assignable to parameter of type 'number'.`,
      );
    });

    it('should not allow references to the default content of ng-content', () => {
      env.write(
        'test.ts',
        `
        import {Component} from '@angular/core';

        @Component({
          template: \`
            <ng-content>
              <input #input/>
            </ng-content>

            {{input.value}}
          \`,
        })
        class TestCmp {
        }
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].messageText).toContain(`Property 'input' does not exist on type 'TestCmp'.`);
    });

    it('should error on non valid typeof expressions', () => {
      env.write(
        'test.ts',
        `
        import {Component} from '@angular/core';

        @Component({
          template: \` {{typeof {} === 'foobar'}} \`,
        })
        class TestCmp {
        }
        `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].messageText).toContain(`This comparison appears to be unintentional`);
    });

    it('should error on misused logical not in typeof expressions', () => {
      env.write(
        'test.ts',
        `
        import {Component} from '@angular/core';

        @Component({
          // should be !(typeof {} === 'object')
          template: \` {{!typeof {} === 'object'}} \`,
        })
        class TestCmp {
        }
        `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].messageText).toContain(`This comparison appears to be unintentional`);
    });

    it('should error on invalid "in" binary expressions', () => {
      env.write(
        'test.ts',
        `
        import {Component} from '@angular/core';

        @Component({
          template: \` {{'foo' in 'foobar'}} \`,
        })
        class TestCmp {
        }
        `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].messageText).toContain(`Type 'string' is not assignable to type 'object'`);
    });

    it('should error on invalid instanceof binary expressions', () => {
      env.write(
        'test.ts',
        `
        import {Component} from '@angular/core';
        @Component({
          template: \` {{'foo' instanceof String}} \`,
        })
        class TestCmp {
        }
        `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(2);
      expect(diags[0].messageText).toContain(
        `The left-hand side of an 'instanceof' expression must be of type 'any', an object type or a type parameter.`,
      );
    });

    describe('strictInputTypes', () => {
      beforeEach(() => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, NgModule, Input} from '@angular/core';

          @Component({
            selector: 'test',
            template: '<div dir [foo]="!!invalid"></div>',
            standalone: false,
          })
          class TestCmp {}

          @Directive({
            selector: '[dir]',
            standalone: false,
          })
          class TestDir {
            @Input() foo: string;
          }

          @NgModule({
            declarations: [TestCmp, TestDir],
          })
          class Module {}
        `,
        );
      });

      it('should check expressions and their type when enabled', () => {
        env.tsconfig({strictTemplates: true, strictInputTypes: true});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(2);
        expect(diags[0].messageText).toEqual(`Type 'boolean' is not assignable to type 'string'.`);
        expect(diags[1].messageText).toEqual(
          `Property 'invalid' does not exist on type 'TestCmp'.`,
        );
      });

      it('should check expressions and their type when overall strictness is enabled', () => {
        env.tsconfig({strictTemplates: true});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(2);
        expect(diags[0].messageText).toEqual(`Type 'boolean' is not assignable to type 'string'.`);
        expect(diags[1].messageText).toEqual(
          `Property 'invalid' does not exist on type 'TestCmp'.`,
        );
      });

      it('should check expressions but not their type when not enabled', () => {
        env.tsconfig({strictTemplates: true, strictInputTypes: false});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toEqual(
          `Property 'invalid' does not exist on type 'TestCmp'.`,
        );
      });
    });

    describe('strictNullInputTypes', () => {
      beforeEach(() => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, NgModule, Input} from '@angular/core';

          @Component({
            selector: 'test',
            template: '<div dir [foo]="!!invalid && nullable"></div>',
            standalone: false,
          })
          class TestCmp {
            nullable: boolean | null | undefined;
          }

          @Directive({
            selector: '[dir]',
            standalone: false,
          })
          class TestDir {
            @Input() foo: boolean;
          }

          @NgModule({
            declarations: [TestCmp, TestDir],
          })
          class Module {}
        `,
        );
      });

      it('should check expressions and their nullability when enabled', () => {
        env.tsconfig({
          strictTemplates: true,
          strictInputTypes: true,
          strictNullInputTypes: true,
        });

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(2);
        expect((diags[0].messageText as ts.DiagnosticMessageChain).messageText).toEqual(
          `Type 'boolean | null | undefined' is not assignable to type 'boolean'.`,
        );
        expect(diags[1].messageText).toEqual(
          `Property 'invalid' does not exist on type 'TestCmp'.`,
        );
      });

      it('should check expressions and their nullability when overall strictness is enabled', () => {
        env.tsconfig({strictTemplates: true});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(2);
        expect((diags[0].messageText as ts.DiagnosticMessageChain).messageText).toEqual(
          `Type 'boolean | null | undefined' is not assignable to type 'boolean'.`,
        );
        expect(diags[1].messageText).toEqual(
          `Property 'invalid' does not exist on type 'TestCmp'.`,
        );
      });

      it('should check expressions but not their nullability when not enabled', () => {
        env.tsconfig({strictTemplates: true, strictInputTypes: true, strictNullInputTypes: false});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toEqual(
          `Property 'invalid' does not exist on type 'TestCmp'.`,
        );
      });
    });

    describe('strictSafeNavigationTypes', () => {
      beforeEach(() => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, NgModule, Input} from '@angular/core';

          @Component({
            selector: 'test',
            template: '<div dir [foo]="!!invalid && user?.isMember"></div>',
            standalone: false,
          })
          class TestCmp {
            user?: {isMember: boolean};
          }

          @Directive({
            selector: '[dir]',
            standalone: false,
          })
          class TestDir {
            @Input() foo: boolean;
          }

          @NgModule({
            declarations: [TestCmp, TestDir],
          })
          class Module {}
        `,
        );
      });

      it('should infer result type for safe navigation expressions when enabled', () => {
        env.tsconfig({
          strictTemplates: true,
          strictInputTypes: true,
          strictNullInputTypes: true,
          strictSafeNavigationTypes: true,
        });

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(2);
        expect((diags[0].messageText as ts.DiagnosticMessageChain).messageText).toEqual(
          `Type 'boolean | undefined' is not assignable to type 'boolean'.`,
        );
        expect(diags[1].messageText).toEqual(
          `Property 'invalid' does not exist on type 'TestCmp'.`,
        );
      });

      it('should infer result type for safe navigation expressions when overall strictness is enabled', () => {
        env.tsconfig({strictTemplates: true});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(2);
        expect((diags[0].messageText as ts.DiagnosticMessageChain).messageText).toEqual(
          `Type 'boolean | undefined' is not assignable to type 'boolean'.`,
        );
        expect(diags[1].messageText).toEqual(
          `Property 'invalid' does not exist on type 'TestCmp'.`,
        );
      });

      it('should not infer result type for safe navigation expressions when not enabled', () => {
        env.tsconfig({
          strictTemplates: true,
          strictSafeNavigationTypes: false,
          strictInputTypes: true,
        });

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toEqual(
          `Property 'invalid' does not exist on type 'TestCmp'.`,
        );
      });

      it('should narrow the type of safe navigation expressions in an if guard when enabled', () => {
        env.tsconfig({
          fullTemplateTypeCheck: true,
          strictInputTypes: true,
          strictNullInputTypes: true,
          strictSafeNavigationTypes: true,
        });

        env.write(
          'test.ts',
          `
          import {Component, NgModule} from '@angular/core';

          @Component({
            selector: 'test',
            template: '@if (user?.isMember) { {{user.isMember}} }',
            standalone: false,
          })
          class TestCmp {
            user?: {isMember: boolean};
          }

          @NgModule({
            declarations: [TestCmp],
          })
          class Module {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should properly short-circuit safe navigation chains', () => {
        env.tsconfig({
          fullTemplateTypeCheck: true,
          strictTemplates: true,
          strictSafeNavigationTypes: true,
        });

        env.write(
          'test.ts',
          `
          import {Component, NgModule} from '@angular/core';

          type MyType = {
            data: {
              foo: {
                bar: () => boolean;
              };
              0: {
                bar: boolean;
              };
            };
          };

          @Component({
            selector: 'test',
            template: '{{ value?.data.foo.bar() }} {{ value?.data["foo"] }} {{ value?.data[0].bar }}',
            standalone: false,
          })
          class TestCmp {
            value: MyType | null = null;
          }

          @NgModule({
            declarations: [TestCmp],
          })
          class Module {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });
    });

    describe('strictOutputEventTypes', () => {
      beforeEach(() => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, EventEmitter, NgModule, Output} from '@angular/core';

          @Component({
            selector: 'test',
            template: '<div dir (update)="invalid && update($event);"></div>',
            standalone: false,
          })
          class TestCmp {
            update(data: string) {}
          }

          @Directive({
            selector: '[dir]',
            standalone: false,
          })
          class TestDir {
            @Output() update = new EventEmitter<number>();
          }

          @NgModule({
            declarations: [TestCmp, TestDir],
          })
          class Module {}
        `,
        );
      });

      it('should expressions and infer type of $event when enabled', () => {
        env.tsconfig({strictTemplates: true, strictOutputEventTypes: true});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(2);
        expect(diags[0].messageText).toEqual(
          `Property 'invalid' does not exist on type 'TestCmp'.`,
        );
        expect(diags[1].messageText).toEqual(
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        );
      });

      it('should expressions and infer type of $event when overall strictness is enabled', () => {
        env.tsconfig({strictTemplates: true});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(2);
        expect(diags[0].messageText).toEqual(
          `Property 'invalid' does not exist on type 'TestCmp'.`,
        );
        expect(diags[1].messageText).toEqual(
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        );
      });

      it('should check expressions but not infer type of $event when not enabled', () => {
        env.tsconfig({strictTemplates: true, strictOutputEventTypes: false});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toEqual(
          `Property 'invalid' does not exist on type 'TestCmp'.`,
        );
      });
    });

    describe('strictOutputEventTypes and animation event bindings', () => {
      beforeEach(() => {
        env.write(
          'test.ts',
          `
          import {Component, NgModule} from '@angular/core';

          @Component({
            selector: 'test',
            template: '<div (@animation.done)="invalid; update($event);"></div>',
            standalone: false,
          })
          class TestCmp {
            update(data: string) {}
          }

          @NgModule({
            declarations: [TestCmp],
          })
          class Module {}
        `,
        );
      });

      it('should check expressions and let $event be of type AnimationEvent when enabled', () => {
        env.tsconfig({strictTemplates: true, strictOutputEventTypes: true});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(2);
        expect(diags[0].messageText).toEqual(
          `Property 'invalid' does not exist on type 'TestCmp'.`,
        );
        expect(diags[1].messageText).toEqual(
          `Argument of type 'AnimationEvent' is not assignable to parameter of type 'string'.`,
        );
      });

      it('should check expressions and let $event be of type AnimationEvent when overall strictness is enabled', () => {
        env.tsconfig({strictTemplates: true});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(2);
        expect(diags[0].messageText).toEqual(
          `Property 'invalid' does not exist on type 'TestCmp'.`,
        );
        expect(diags[1].messageText).toEqual(
          `Argument of type 'AnimationEvent' is not assignable to parameter of type 'string'.`,
        );
      });

      it('should check expressions and let $event be of type any when not enabled', () => {
        env.tsconfig({strictTemplates: true, strictOutputEventTypes: false});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toEqual(
          `Property 'invalid' does not exist on type 'TestCmp'.`,
        );
      });
    });

    describe('strictDomLocalRefTypes', () => {
      beforeEach(() => {
        env.write(
          'test.ts',
          `
          import {Component, NgModule} from '@angular/core';

          @Component({
            selector: 'test',
            template: '<input #ref>{{ref.does_not_exist}}',
            standalone: false,
          })
          class TestCmp {}

          @NgModule({
            declarations: [TestCmp],
          })
          class Module {}
        `,
        );
      });

      it('should infer the type of DOM references when enabled', () => {
        env.tsconfig({strictTemplates: true, strictDomLocalRefTypes: true});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toEqual(
          `Property 'does_not_exist' does not exist on type 'HTMLInputElement'.`,
        );
      });

      it('should infer the type of DOM references when overall strictness is enabled', () => {
        env.tsconfig({strictTemplates: true});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toEqual(
          `Property 'does_not_exist' does not exist on type 'HTMLInputElement'.`,
        );
      });

      it('should let the type of DOM references be any when not enabled', () => {
        env.tsconfig({strictTemplates: true, strictDomLocalRefTypes: false});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });
    });

    describe('strictAttributeTypes', () => {
      beforeEach(() => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, NgModule, Input} from '@angular/core';

          @Component({
            selector: 'test',
            template: '<textarea dir disabled cols="3"></textarea>',
            standalone: false,
          })
          class TestCmp {}

          @Directive({
            selector: '[dir]',
            standalone: false,
          })
          class TestDir {
            @Input() disabled: boolean;
            @Input() cols: number;
          }

          @NgModule({
            declarations: [TestCmp, TestDir],
          })
          class Module {}
        `,
        );
      });

      it('should produce an error for text attributes when enabled', () => {
        env.tsconfig({
          strictTemplates: true,
          strictInputTypes: true,
          strictAttributeTypes: true,
        });

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(2);
        expect(diags[0].messageText).toEqual(`Type 'string' is not assignable to type 'boolean'.`);
        expect(diags[1].messageText).toEqual(`Type 'string' is not assignable to type 'number'.`);
      });

      it('should produce an error for text attributes when overall strictness is enabled', () => {
        env.tsconfig({strictTemplates: true});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(2);
        expect(diags[0].messageText).toEqual(`Type 'string' is not assignable to type 'boolean'.`);
        expect(diags[1].messageText).toEqual(`Type 'string' is not assignable to type 'number'.`);
      });

      it('should not produce an error for text attributes when not enabled', () => {
        env.tsconfig({strictTemplates: true, strictAttributeTypes: false, strictInputTypes: true});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });
    });

    describe('strictDomEventTypes', () => {
      beforeEach(() => {
        env.write(
          'test.ts',
          `
          import {Component, NgModule} from '@angular/core';

          @Component({
            selector: 'test',
            template: '<div (focus)="invalid; update($event)"></div>',
            standalone: false,
          })
          class TestCmp {
            update(data: string) {}
          }

          @NgModule({
            declarations: [TestCmp],
          })
          class Module {}
        `,
        );
      });

      it('should check expressions and infer type of $event when enabled', () => {
        env.tsconfig({strictTemplates: true, strictDomEventTypes: true});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(2);
        expect(diags[0].messageText).toEqual(
          `Property 'invalid' does not exist on type 'TestCmp'.`,
        );
        expect(diags[1].messageText).toEqual(
          `Argument of type 'FocusEvent' is not assignable to parameter of type 'string'.`,
        );
      });

      it('should check expressions and infer type of $event when overall strictness is enabled', () => {
        env.tsconfig({strictTemplates: true});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(2);
        expect(diags[0].messageText).toEqual(
          `Property 'invalid' does not exist on type 'TestCmp'.`,
        );
        expect(diags[1].messageText).toEqual(
          `Argument of type 'FocusEvent' is not assignable to parameter of type 'string'.`,
        );
      });

      it('should check expressions but not infer type of $event when not enabled', () => {
        env.tsconfig({strictTemplates: true, strictDomEventTypes: false});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toEqual(
          `Property 'invalid' does not exist on type 'TestCmp'.`,
        );
      });
    });

    describe('strictUnclaimedEventNames', () => {
      function writeTestComponent(
        template: string,
        imports: string = '[TargetCmp]',
        extraMetadata: string = '',
      ): void {
        env.write(
          'test.ts',
          `
          import {Component, CUSTOM_ELEMENTS_SCHEMA, Directive, EventEmitter, NO_ERRORS_SCHEMA, Output} from '@angular/core';

          @Component({
            selector: 'target-cmp',
            template: '',
          })
          export class TargetCmp {
            @Output() someOutput = new EventEmitter<string>();
            @Output('publicName') internalProp = new EventEmitter<string>();
          }

          @Directive({
            selector: '[some-dir]',
          })
          export class SomeDir {}

          @Component({
            selector: 'test',
            template: '${template}',
            imports: ${imports},
            ${extraMetadata}
          })
          export class TestCmp {
            handle(value: unknown) {}
          }
        `,
        );
      }

      function expectNoDiagnostics(): void {
        expect(env.driveDiagnostics().map((diag) => diag.messageText)).toEqual([]);
      }

      it('should report events matching neither an output nor a native DOM event', () => {
        env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: true});
        writeTestComponent('<target-cmp (someOutptu)="handle($event)"></target-cmp>');

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toContain(
          `Event 'someOutptu' is not emitted by any directive applied to 'target-cmp' and it isn't a known native DOM event.`,
        );
      });

      it('should report unclaimed camelCase events on elements with matched directives', () => {
        env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: true});
        writeTestComponent('<div some-dir (myEvent)="handle($event)"></div>', '[SomeDir]');

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toContain(
          `Event 'myEvent' is not emitted by any directive applied to 'div' and it isn't a known native DOM event.`,
        );
      });

      it('should not report outputs of matched directives', () => {
        env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: true});
        writeTestComponent('<target-cmp (someOutput)="handle($event)"></target-cmp>');

        expectNoDiagnostics();
      });

      it('should not report native DOM events', () => {
        env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: true});
        writeTestComponent('<target-cmp (click)="handle($event)"></target-cmp>');

        expectNoDiagnostics();
      });

      it('should not report dash-separated custom events', () => {
        env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: true});
        writeTestComponent('<target-cmp (my-custom-event)="handle($any($event))"></target-cmp>');

        expectNoDiagnostics();
      });

      it('should not report key pseudo-events', () => {
        env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: true});
        writeTestComponent('<target-cmp (keyup.ArrowDown)="handle($event)"></target-cmp>');

        expectNoDiagnostics();
      });

      it('should not report events with a target prefix', () => {
        env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: true});
        writeTestComponent('<target-cmp (window:resize)="handle($event)"></target-cmp>');

        expectNoDiagnostics();
      });

      it('should not report events on elements without matched directives', () => {
        env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: true});
        writeTestComponent('<div (myEvent)="handle($any($event))"></div>', '[]');

        expectNoDiagnostics();
      });

      it('should report output typos on components even when using CUSTOM_ELEMENTS_SCHEMA', () => {
        env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: true});
        writeTestComponent(
          '<target-cmp (someOutptu)="handle($any($event))"></target-cmp>',
          '[TargetCmp]',
          'schemas: [CUSTOM_ELEMENTS_SCHEMA],',
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toContain(
          `Event 'someOutptu' is not emitted by any directive applied to 'target-cmp' and it isn't a known native DOM event.`,
        );
      });

      it('should not report events on elements without a matched component when using CUSTOM_ELEMENTS_SCHEMA', () => {
        env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: true});
        writeTestComponent(
          '<div some-dir (itemSelected)="handle($any($event))"><my-web-component></my-web-component></div>',
          '[SomeDir]',
          'schemas: [CUSTOM_ELEMENTS_SCHEMA],',
        );

        expectNoDiagnostics();
      });

      it('should not report events on customized built-in elements when using CUSTOM_ELEMENTS_SCHEMA', () => {
        env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: true});
        writeTestComponent(
          '<button is="fancy-button" some-dir (buttonCustomEvent)="handle($any($event))"></button>',
          '[SomeDir]',
          'schemas: [CUSTOM_ELEMENTS_SCHEMA],',
        );

        expectNoDiagnostics();
      });

      it('should not report vendor-prefixed native events with camelCase names', () => {
        env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: true});
        writeTestComponent(
          '<div some-dir (webkitAnimationEnd)="handle($event)"></div>',
          '[SomeDir]',
        );

        expectNoDiagnostics();
      });

      it('should not report any events when using NO_ERRORS_SCHEMA', () => {
        env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: true});
        writeTestComponent(
          '<target-cmp (someOutptu)="handle($any($event))"></target-cmp>',
          '[TargetCmp]',
          'schemas: [NO_ERRORS_SCHEMA],',
        );

        expectNoDiagnostics();
      });

      it('should not report unclaimed events when explicitly disabled', () => {
        env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: false});
        writeTestComponent('<target-cmp (someOutptu)="handle($any($event))"></target-cmp>');

        expectNoDiagnostics();
      });

      it('should not report unclaimed events when not enabled', () => {
        env.tsconfig({strictTemplates: true});
        writeTestComponent('<target-cmp (someOutptu)="handle($any($event))"></target-cmp>');

        expectNoDiagnostics();
      });

      it('should not report the public name of an aliased output', () => {
        env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: true});
        writeTestComponent('<target-cmp (publicName)="handle($event)"></target-cmp>');

        expectNoDiagnostics();
      });

      it('should report the internal property name of an aliased output', () => {
        env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: true});
        writeTestComponent('<target-cmp (internalProp)="handle($event)"></target-cmp>');

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toContain(
          `Event 'internalProp' is not emitted by any directive applied to 'target-cmp' and it isn't a known native DOM event.`,
        );
      });

      it('should report camelCase bubbling custom events listened to via event delegation', () => {
        // Event delegation of camelCase custom events dispatched by descendants is valid DOM
        // behavior, but it's statically indistinguishable from a misspelled output name. Not
        // reporting it would require dropping the check entirely, so reporting it is the
        // documented trade-off of this opt-in option: such projects should use dash-separated
        // event names or leave the option disabled.
        env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: true});
        writeTestComponent(
          '<div some-dir (cardSwipe)="handle($event)"><button>Action</button></div>',
          '[SomeDir]',
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toContain(
          `Event 'cardSwipe' is not emitted by any directive applied to 'div' and it isn't a known native DOM event.`,
        );
      });

      it('should not report all-lowercase unclaimed events', () => {
        // All-lowercase names could be custom events dispatched by a descendant element, so
        // they're intentionally not reported, even when they're likely misspelled outputs.
        env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: true});
        writeTestComponent('<target-cmp (someoutput)="handle($any($event))"></target-cmp>');

        expectNoDiagnostics();
      });
    });

    it('should check basic usage of NgIf', () => {
      env.write(
        'test.ts',
        `
    import {CommonModule} from '@angular/common';
    import {Component, NgModule} from '@angular/core';

    @Component({
      selector: 'test',
      template: '<div *ngIf="user">{{user.name}}</div>',
      standalone: false,
    })
    class TestCmp {
      user: {name: string}|null;
    }

    @NgModule({
      declarations: [TestCmp],
      imports: [CommonModule],
    })
    class Module {}
    `,
      );

      env.driveMain();
    });

    it('should check usage of NgIf with explicit non-null guard', () => {
      env.write(
        'test.ts',
        `
    import {CommonModule} from '@angular/common';
    import {Component, NgModule} from '@angular/core';

    @Component({
      selector: 'test',
      template: '<div *ngIf="user !== null">{{user.name}}</div>',
      standalone: false,
    })
    class TestCmp {
      user: {name: string}|null;
    }

    @NgModule({
      declarations: [TestCmp],
      imports: [CommonModule],
    })
    class Module {}
    `,
      );

      env.driveMain();
    });

    it('should check usage of NgIf when using "let" to capture $implicit context variable', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
    import {CommonModule} from '@angular/common';
    import {Component, NgModule} from '@angular/core';

    @Component({
      selector: 'test',
      template: '<div *ngIf="user; let u">{{u.name}}</div>',
      standalone: false,
    })
    class TestCmp {
      user: {name: string}|null|false;
    }

    @NgModule({
      declarations: [TestCmp],
      imports: [CommonModule],
    })
    class Module {}
    `,
      );

      env.driveMain();
    });

    it('should check usage of NgIf when using "as" to capture `ngIf` context variable', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
    import {CommonModule} from '@angular/common';
    import {Component, NgModule} from '@angular/core';

    @Component({
      selector: 'test',
      template: '<div *ngIf="user as u">{{u.name}}</div>',
      standalone: false,
    })
    class TestCmp {
      user: {name: string}|null|false;
    }

    @NgModule({
      declarations: [TestCmp],
      imports: [CommonModule],
    })
    class Module {}
    `,
      );

      env.driveMain();
    });

    it('should check basic usage of NgFor', () => {
      env.write(
        'test.ts',
        `
    import {CommonModule} from '@angular/common';
    import {Component, NgModule} from '@angular/core';

    @Component({
      selector: 'test',
      template: '<div *ngFor="let user of users">{{user.name}}</div>',
      standalone: false,
    })
    class TestCmp {
      users: {name: string}[];
    }

    @NgModule({
      declarations: [TestCmp],
      imports: [CommonModule],
    })
    class Module {}
    `,
      );

      env.driveMain();
    });

    it('should report an error inside the NgFor template', () => {
      env.tsconfig({strictTemplates: true, strictInputTypes: true});
      env.write(
        'test.ts',
        `
    import {CommonModule} from '@angular/common';
    import {Component, NgModule} from '@angular/core';

    @Component({
      selector: 'test',
      template: '<div *ngFor="let user of users">{{user.does_not_exist}}</div>',
      standalone: false,
    })
    export class TestCmp {
      users: {name: string}[];
    }

    @NgModule({
      declarations: [TestCmp],
      imports: [CommonModule],
    })
    export class Module {}
    `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].messageText).toEqual(
        `Property 'does_not_exist' does not exist on type '{ name: string; }'.`,
      );
      expect(getSourceCodeForDiagnostic(diags[0])).toBe('does_not_exist');
    });

    it('should accept an NgFor iteration over an any-typed value', () => {
      env.write(
        'test.ts',
        `
    import {CommonModule} from '@angular/common';
    import {Component, NgModule} from '@angular/core';

    @Component({
      selector: 'test',
      template: '<div *ngFor="let user of users">{{user.name}}</div>',
      standalone: false,
    })
    export class TestCmp {
      users: any;
    }

    @NgModule({
      declarations: [TestCmp],
      imports: [CommonModule],
    })
    export class Module {}
    `,
      );

      env.driveMain();
    });

    it('should accept NgFor iteration over a QueryList', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
        import {CommonModule} from '@angular/common';
        import {Component, NgModule, QueryList} from '@angular/core';

        @Component({
          selector: 'test',
          template: '<div *ngFor="let user of users">{{user.name}}</div>',
          standalone: false,
        })
        class TestCmp {
          users!: QueryList<{name: string}>;
        }

        @NgModule({
          declarations: [TestCmp],
          imports: [CommonModule],
        })
        class Module {}
    `,
      );

      env.driveMain();
    });

    // https://github.com/angular/angular/issues/40125
    it('should accept NgFor iteration when trackBy is used with a wider type', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
        import {CommonModule} from '@angular/common';
        import {Component, NgModule} from '@angular/core';

        interface Base {
          id: string;
        }

        interface Derived extends Base {
          name: string;
        }

        @Component({
          selector: 'test',
          template: '<div *ngFor="let derived of derivedList; trackBy: trackByBase">{{derived.name}}</div>',
          standalone: false,
        })
        class TestCmp {
          derivedList!: Derived[];

          trackByBase(index: number, item: Base): string {
            return item.id;
          }
        }

        @NgModule({
          declarations: [TestCmp],
          imports: [CommonModule],
        })
        class Module {}
    `,
      );

      env.driveMain();
    });

    // https://github.com/angular/angular/issues/42609
    it('should accept NgFor iteration when trackBy is used with an `any` array', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
        import {CommonModule} from '@angular/common';
        import {Component, NgModule} from '@angular/core';

        interface ItemType {
          id: string;
        }

        @Component({
          selector: 'test',
          template: '<div *ngFor="let item of anyList; trackBy: trackByBase">{{item.name}}</div>',
          standalone: false,
        })
        class TestCmp {
          anyList!: any[];

          trackByBase(index: number, item: ItemType): string {
            return item.id;
          }
        }

        @NgModule({
          declarations: [TestCmp],
          imports: [CommonModule],
        })
        class Module {}
    `,
      );

      env.driveMain();
    });

    it('should reject NgFor iteration when trackBy is incompatible with item type', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
        import {CommonModule} from '@angular/common';
        import {Component, NgModule} from '@angular/core';

        interface ItemType {
          id: string;
        }

        interface UnrelatedType {
          name: string;
        }

        @Component({
          selector: 'test',
          template: '<div *ngFor="let item of unrelatedList; trackBy: trackByBase">{{item.name}}</div>',
          standalone: false,
        })
        class TestCmp {
          unrelatedList!: UnrelatedType[];

          trackByBase(index: number, item: ItemType): string {
            return item.id;
          }
        }

        @NgModule({
          declarations: [TestCmp],
          imports: [CommonModule],
        })
        class Module {}
    `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect((diags[0].messageText as ts.DiagnosticMessageChain).messageText).toContain(
        `is not assignable to type 'TrackByFunction<UnrelatedType>'.`,
      );
    });

    it('should infer the context of NgFor', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
        import {CommonModule} from '@angular/common';
        import {Component, NgModule} from '@angular/core';

        @Component({
          selector: 'test',
          template: '<div *ngFor="let user of users as all">{{all.length}}</div>',
          standalone: false,
        })
        class TestCmp {
          users: {name: string}[];
        }

        @NgModule({
          declarations: [TestCmp],
          imports: [CommonModule],
        })
        class Module {}
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(0);
    });

    it('should allow the implicit value of an NgFor to be invoked', () => {
      env.tsconfig({strictTemplates: true, strictInputTypes: true});
      env.write(
        'test.ts',
        `
        import {CommonModule} from '@angular/common';
        import {Component, NgModule} from '@angular/core';

        @Component({
          selector: 'test',
          template: '<div *ngFor="let fn of functions">{{fn()}}</div>',
          standalone: false,
        })
        class TestCmp {
          functions = [() => 1, () => 2];
        }

        @NgModule({
          declarations: [TestCmp],
          imports: [CommonModule],
        })
        class Module {}
    `,
      );

      env.driveMain();
    });

    it('should infer the context of NgIf', () => {
      env.tsconfig({strictTemplates: true});
      env.write(
        'test.ts',
        `
        import {CommonModule} from '@angular/common';
        import {Component, NgModule} from '@angular/core';
        @Component({
          selector: 'test',
          template: '<div *ngIf="getUser(); let user">{{user.nonExistingProp}}</div>',
          standalone: false,
        })
        class TestCmp {
          getUser(): {name: string} {
            return {name: 'frodo'};
          }
        }
        @NgModule({
          declarations: [TestCmp],
          imports: [CommonModule],
        })
        class Module {}
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].messageText).toBe(
        `Property 'nonExistingProp' does not exist on type '{ name: string; }'.`,
      );
    });

    it('should report an error with an unknown local ref target', () => {
      env.write(
        'test.ts',
        `
        import {Component, NgModule} from '@angular/core';

        @Component({
          selector: 'test',
          template: '<div #ref="unknownTarget"></div>',
          standalone: false,
        })
        class TestCmp {}

        @NgModule({
          declarations: [TestCmp],
        })
        class Module {}
      `,
      );
      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].messageText).toMatch(
        /No directive found with exportAs 'unknownTarget'\. Find more at .*/,
      );
      expect(getSourceCodeForDiagnostic(diags[0])).toBe('unknownTarget');
    });

    it('should treat an unknown local ref target as type any', () => {
      env.write(
        'test.ts',
        `
        import {Component, NgModule} from '@angular/core';

        @Component({
          selector: 'test',
          template: '<div #ref="unknownTarget">{{ use(ref) }}</div>',
          standalone: false,
        })
        class TestCmp {
          use(ref: string): string { return ref; }
        }

        @NgModule({
          declarations: [TestCmp],
        })
        class Module {}
      `,
      );
      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].messageText).toMatch(
        /No directive found with exportAs 'unknownTarget'\. Find more at .*/,
      );
      expect(getSourceCodeForDiagnostic(diags[0])).toBe('unknownTarget');
    });

    it('should report an error with an unknown pipe', () => {
      env.write(
        'test.ts',
        `
        import {Component, NgModule} from '@angular/core';

        @Component({
          selector: 'test',
          template: '{{expr | unknown}}',
          standalone: false,
        })
        class TestCmp {
          expr = 3;
        }

        @NgModule({
          declarations: [TestCmp],
        })
        class Module {}
      `,
      );
      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].messageText).toBe(`No pipe found with name 'unknown'.`);
      expect(getSourceCodeForDiagnostic(diags[0])).toBe('unknown');
    });

    it('should report an error with an unknown pipe even if `strictTemplates` is disabled', () => {
      env.tsconfig({strictTemplates: false});
      env.write(
        'test.ts',
        `
          import {Component, NgModule} from '@angular/core';

          @Component({
            selector: 'test',
            template: '{{expr | unknown}}',
            standalone: false,
          })
          class TestCmp {
            expr = 3;
          }

          @NgModule({
            declarations: [TestCmp],
          })
          class Module {}
        `,
      );
      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].messageText).toBe(`No pipe found with name 'unknown'.`);
      expect(getSourceCodeForDiagnostic(diags[0])).toBe('unknown');
    });

    it('should report an error with pipe bindings', () => {
      env.write(
        'test.ts',
        `
    import {CommonModule} from '@angular/common';
    import {Component, NgModule} from '@angular/core';

    @Component({
      selector: 'test',
      template: \`
        checking the input type to the pipe:
        {{user | index: 1}}

        checking the return type of the pipe:
        {{(users | index: 1).does_not_exist}}

        checking the argument type:
        {{users | index: 'test'}}

        checking the argument count:
        {{users | index: 1:2}}
      \`,
      standalone: false,
    })
    class TestCmp {
      user: {name: string};
      users: {name: string}[];
    }

    @NgModule({
      declarations: [TestCmp],
      imports: [CommonModule],
    })
    class Module {}
    `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(4);

      const allErrors = [
        `'does_not_exist' does not exist on type '{ name: string; }'`,
        `Expected 2 arguments, but got 3.`,
        `Argument of type 'string' is not assignable to parameter of type 'number'`,
        `Argument of type '{ name: string; }' is not assignable to parameter of type 'unknown[]'`,
      ];

      for (const error of allErrors) {
        if (
          !diags.some(
            (diag) => ts.flattenDiagnosticMessageText(diag.messageText, '').indexOf(error) > -1,
          )
        ) {
          fail(`Expected a diagnostic message with text: ${error}`);
        }
      }
    });

    it('should constrain types using type parameter bounds', () => {
      env.tsconfig({
        strictTemplates: true,
        strictInputTypes: true,
        strictContextGenerics: true,
      });
      env.write(
        'test.ts',
        `
    import {CommonModule} from '@angular/common';
    import {Component, Input, NgModule} from '@angular/core';

    @Component({
      selector: 'test',
      template: '<div *ngFor="let user of users">{{user.does_not_exist}}</div>',
      standalone: false,
    })
    class TestCmp<T extends {name: string}> {
      @Input() users: T[];
    }

    @NgModule({
      declarations: [TestCmp],
      imports: [CommonModule],
    })
    class Module {}
    `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].messageText).toEqual(`Property 'does_not_exist' does not exist on type 'T'.`);
      expect(getSourceCodeForDiagnostic(diags[0])).toBe('does_not_exist');
    });

    it('should type check increment/decrement operations', () => {
      env.write(
        'test.ts',
        `
        import {Component} from '@angular/core';

        @Component({template: '<button (click)="name++"></button>'})
        class TestCmp {
          name = 'frodo';
        }
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].messageText).toEqual(
        `An arithmetic operand must be of type 'any', 'number', 'bigint' or an enum type.`,
      );
    });

    it('should type check increment/decrement targets', () => {
      env.write(
        'test.ts',
        `
        import {Component} from '@angular/core';

        @Component({template: '<button (click)="doesNotExist++"></button>'})
        class TestCmp {}
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].messageText).toEqual(
        `Property 'doesNotExist' does not exist on type 'TestCmp'.`,
      );
    });

    describe('microsyntax variables', () => {
      beforeEach(() => {
        // Use the same template for both tests
        env.write(
          'test.ts',
          `
          import {CommonModule} from '@angular/common';
          import {Component, NgModule} from '@angular/core';

          @Component({
            selector: 'test',
            template: \`<div *ngFor="let foo of foos as foos">
              {{foo.name}} of {{foos.nonExistingProp}}
            </div>
            \`,
            standalone: false,
          })
          export class TestCmp {
            foos: {name: string}[];
          }

          @NgModule({
            declarations: [TestCmp],
            imports: [CommonModule],
          })
          export class Module {}
        `,
        );
      });

      it("should be treated as 'any' without strictTemplates", () => {
        env.tsconfig({strictTemplates: false});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should be correctly inferred under strictTemplates', () => {
        env.tsconfig({strictTemplates: true});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Property 'nonExistingProp' does not exist on type '{ name: string; }[]'.`,
        );
      });
    });

    it('should properly type-check inherited directives', () => {
      env.tsconfig({strictTemplates: true, strictInputTypes: true});
      env.write(
        'test.ts',
        `
    import {Component, Directive, Input, NgModule} from '@angular/core';

    @Directive()
    class AbstractDir {
      @Input() fromAbstract!: number;
    }

    @Directive({
      selector: '[base]',
      standalone: false,
    })
    class BaseDir extends AbstractDir {
      @Input() fromBase!: string;
    }

    @Directive({
      selector: '[child]',
      standalone: false,
    })
    class ChildDir extends BaseDir {
      @Input() fromChild!: boolean;
    }

    @Component({
      selector: 'test',
      template: '<div child [fromAbstract]="true" [fromBase]="3" [fromChild]="4"></div>',
      standalone: false,
    })
    class TestCmp {}

    @NgModule({
      declarations: [TestCmp, ChildDir],
    })
    class Module {}
    `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(3);
      expect(diags[0].messageText).toBe(`Type 'boolean' is not assignable to type 'number'.`);
      expect(getSourceCodeForDiagnostic(diags[0])).toEqual('fromAbstract');
      expect(diags[1].messageText).toBe(`Type 'number' is not assignable to type 'string'.`);
      expect(getSourceCodeForDiagnostic(diags[1])).toEqual('fromBase');
      expect(diags[2].messageText).toBe(`Type 'number' is not assignable to type 'boolean'.`);
      expect(getSourceCodeForDiagnostic(diags[2])).toEqual('fromChild');
    });

    it('should properly type-check inherited directives from external libraries', () => {
      env.tsconfig({strictTemplates: true, strictInputTypes: true});

      env.write(
        'node_modules/external/index.d.ts',
        `
        import * as i0 from '@angular/core';

        export declare class AbstractDir {
          fromAbstract: number;

          static ɵdir: i0.ɵɵDirectiveDeclaration<AbstractDir, never, never, {'fromAbstract': 'fromAbstract'}, never, never>;
        }

        export declare class BaseDir extends AbstractDir {
          fromBase: string;

          static ɵdir: i0.ɵɵDirectiveDeclaration<BaseDir, '[base]', never, {'fromBase': 'fromBase'}, never, never>;
        }

        export declare class ExternalModule {
          static ɵmod: i0.ɵɵNgModuleDeclaration<ExternalModule, [typeof BaseDir], never, [typeof BaseDir]>;
        }
      `,
      );

      env.write(
        'test.ts',
        `
        import {Component, Directive, Input, NgModule} from '@angular/core';
        import {BaseDir, ExternalModule} from 'external';

        @Directive({
          selector: '[child]',
          standalone: false,
        })
        class ChildDir extends BaseDir {
          @Input() fromChild!: boolean;
        }

        @Component({
          selector: 'test',
          template: '<div child [fromAbstract]="true" [fromBase]="3" [fromChild]="4"></div>',
          standalone: false,
        })
        class TestCmp {}

        @NgModule({
          declarations: [TestCmp, ChildDir],
          imports: [ExternalModule],
        })
        class Module {}
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(3);
      expect(diags[0].messageText).toBe(`Type 'boolean' is not assignable to type 'number'.`);
      expect(getSourceCodeForDiagnostic(diags[0])).toEqual('fromAbstract');
      expect(diags[1].messageText).toBe(`Type 'number' is not assignable to type 'string'.`);
      expect(getSourceCodeForDiagnostic(diags[1])).toEqual('fromBase');
      expect(diags[2].messageText).toBe(`Type 'number' is not assignable to type 'boolean'.`);
      expect(getSourceCodeForDiagnostic(diags[2])).toEqual('fromChild');
    });

    it('should detect an illegal write to a template variable', () => {
      env.write(
        'test.ts',
        `
        import {Component, NgModule} from '@angular/core';
        import {CommonModule} from '@angular/common';

        @Component({
          selector: 'test',
          template: \`
            <div *ngIf="x as y">
              <button (click)="y = !y">Toggle</button>
            </div>
          \`,
          standalone: false,
        })
        export class TestCmp {
          x!: boolean;
        }

        @NgModule({
          declarations: [TestCmp],
          imports: [CommonModule],
        })
        export class Module {}
      `,
      );
      const diags = env
        .driveDiagnostics()
        .map((d) => [getSourceCodeForDiagnostic(d), d.messageText])
        .sort(([, a], [, b]) => (a as string).localeCompare(b as string));
      expect(diags).toEqual([
        [
          'y = !y',
          `Cannot use variable 'y' as the left-hand side of an assignment expression. Template variables are read-only.`,
        ],
        ['y', `Type 'false' is not assignable to type 'true'.`],
      ]);
    });

    it('should detect an illegal write to a template variable through update operators', () => {
      env.write(
        'test.ts',
        `
        import {Component} from '@angular/core';
        import {CommonModule} from '@angular/common';

        @Component({
          template: \`
            <div *ngIf="x as y">
              <button (click)="y++">Increment</button>
              <button (click)="--y">Decrement</button>
            </div>
          \`,
          imports: [CommonModule]
        })
        export class TestCmp {
          x!: number;
        }
      `,
      );
      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(2);
      expect(diags.map((d) => getSourceCodeForDiagnostic(d))).toEqual(['y++', '--y']);
      expect(diags.map((d) => d.messageText)).toEqual([
        `Cannot use variable 'y' as the left-hand side of an assignment expression. Template variables are read-only.`,
        `Cannot use variable 'y' as the left-hand side of an assignment expression. Template variables are read-only.`,
      ]);
    });

    it('should detect an illegal write to a template variable through an update operator on the right-hand side of an assignment', () => {
      env.write(
        'test.ts',
        `
        import {Component} from '@angular/core';
        import {CommonModule} from '@angular/common';

        @Component({
          template: \`
            <div *ngIf="x as y">
              <button (click)="prop = y++">Increment</button>
            </div>
          \`,
          imports: [CommonModule]
        })
        export class TestCmp {
          x!: number;
          prop = 0;
        }
      `,
      );
      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(getSourceCodeForDiagnostic(diags[0])).toBe('prop = y++');
      expect(diags[0].messageText).toBe(
        `Cannot use variable 'y' as the left-hand side of an assignment expression. Template variables are read-only.`,
      );
    });

    describe('foreign component template semantics', () => {
      const foreignSetupCode = `
        // We must redeclare foreignImports and ForeignComponent to test them since they are marked @internal.
        declare module '@angular/core' {
          export interface ForeignComponent<TProps> {}
          export function foreignImport<TProps>(render: (props: TProps) => any): ForeignComponent<TProps>;

          interface Component {
            foreignImports?: ForeignComponent<any>[];
          }
        }

        import {Component, ForeignComponent, foreignImport} from '@angular/core';


        function FancyButton() {}

        function frameworkImport(component: unknown): ForeignComponent<any> {
          return foreignImport(() => {});
        }
      `;

      it('should detect an unsupported event binding on a foreign component', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            template: '<FancyButton (click)="click()"></FancyButton>',
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {
            click() {}
          }
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(1);
        expect(diags[0].code).toEqual(ngErrorCode(ErrorCode.FOREIGN_COMPONENT_UNSUPPORTED_BINDING));
        expect(diags[0].messageText).toEqual('Foreign components do not support event bindings.');
        expect(getSourceCodeForDiagnostic(diags[0])).toEqual(
          '<FancyButton (click)="click()"></FancyButton>',
        );
      });

      it('should detect an unsupported template reference on a foreign component', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            template: '<FancyButton #btn></FancyButton>',
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(1);
        expect(diags[0].code).toEqual(ngErrorCode(ErrorCode.FOREIGN_COMPONENT_UNSUPPORTED_BINDING));
        expect(diags[0].messageText).toEqual('Foreign components do not support references.');
        expect(getSourceCodeForDiagnostic(diags[0])).toEqual('<FancyButton #btn></FancyButton>');
      });

      it('should detect unsupported non-property bindings on a foreign component', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            template: '<FancyButton [class.blue]="true"></FancyButton>',
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(1);
        expect(diags[0].code).toEqual(ngErrorCode(ErrorCode.FOREIGN_COMPONENT_UNSUPPORTED_BINDING));
        expect(diags[0].messageText).toEqual(
          'Foreign components only support static attributes and property bindings.',
        );
        expect(getSourceCodeForDiagnostic(diags[0])).toEqual(
          '<FancyButton [class.blue]="true"></FancyButton>',
        );
      });

      it('should allow static attributes and property bindings on a foreign component', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            template: '<FancyButton title="Click me" [disabled]="false"></FancyButton>',
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(0);
      });

      it('should support import aliases for matching foreign components', () => {
        env.write(
          'original.ts',
          `
          export function Original() {}
          `,
        );
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}
          import {Original as Alias} from './original';

          @Component({
            selector: 'test',
            template: '<Alias />',
            foreignImports: [frameworkImport(Alias)],
          })
          export class TestCmp {}
        `,
        );
        env.driveMain();
      });

      it('should allow @content block when used as a direct child of a foreign component', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            template: '<FancyButton> @content (icon) {} </FancyButton>',
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(0);
      });

      it('should detect @content block used outside of a foreign component', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            template: '<div> @content (icon) {} </div>',
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(1);
        expect(diags[0].code).toEqual(ngErrorCode(ErrorCode.INVALID_CONTENT_PLACEMENT));
        expect(diags[0].messageText).toEqual(
          '@content blocks are only valid as direct children of foreign components.',
        );
      });

      it('should detect @content block nested inside a foreign component but not as a direct child', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            template: '<FancyButton> <div> @content (icon) {} </div> </FancyButton>',
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(1);
        expect(diags[0].code).toEqual(ngErrorCode(ErrorCode.INVALID_CONTENT_PLACEMENT));
        expect(diags[0].messageText).toEqual(
          '@content blocks are only valid as direct children of foreign components.',
        );
      });

      it('should detect @content block nested inside a block (like @if) within a foreign component', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            template: '<FancyButton> @if (true) { @content (icon) {} } </FancyButton>',
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(1);
        expect(diags[0].code).toEqual(ngErrorCode(ErrorCode.INVALID_CONTENT_PLACEMENT));
        expect(diags[0].messageText).toEqual(
          '@content blocks are only valid as direct children of foreign components.',
        );
      });

      it('should detect unnecessary @content (children) block on a foreign component', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            template: '<FancyButton> @content (children) {} </FancyButton>',
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(1);
        expect(diags[0].code).toEqual(
          ngErrorCode(ErrorCode.FOREIGN_COMPONENT_CONTENT_UNNECESSARY_FOR_CHILDREN),
        );
        expect(diags[0].messageText).toEqual(
          'Defining a @content (children) block with no parameters is unnecessary. ' +
            'Pass children as direct nested content of the foreign component instead.',
        );
      });

      it('should allow @content (children, let ...) with parameters', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            template: '<FancyButton> @content (children; let arg) {} </FancyButton>',
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should detect duplicate @content blocks under the same foreign component', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            template: '<FancyButton> @content (icon) {} @content (icon) {} </FancyButton>',
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(1);
        expect(diags[0].code).toEqual(ngErrorCode(ErrorCode.CONFLICTING_CONTENT_DECLARATION));
        expect(diags[0].messageText).toEqual(
          "A @content block with the name 'icon' has already been defined for this component.",
        );
        expect(getSourceCodeForDiagnostic(diags[0])).toEqual('@content (icon) {}');
        expect(diags[0].relatedInformation).toBeDefined();
        expect(diags[0].relatedInformation!.length).toEqual(1);
        expect(diags[0].relatedInformation![0].messageText).toEqual(
          "The @content block 'icon' was first defined here.",
        );
      });

      it('should allow the same @content block name under different foreign components', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            template: \`
              <FancyButton> @content (icon) {} </FancyButton>
              <FancyButton> @content (icon) {} </FancyButton>
            \`,
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(0);
      });

      it('should detect a conflict between a @content block name and an input property binding', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            template: '<FancyButton [icon]="myIcon"> @content (icon) {square} </FancyButton>',
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {
            myIcon = document.createTextNode('circle');
          }
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(1);
        expect(diags[0].code).toEqual(ngErrorCode(ErrorCode.CONFLICTING_CONTENT_AND_PROPERTY));
        expect(diags[0].messageText).toEqual(
          "A @content block with the name 'icon' conflicts with a property on the parent component.",
        );
        expect(getSourceCodeForDiagnostic(diags[0])).toEqual('@content (icon) {square}');
        expect(diags[0].relatedInformation).toBeDefined();
        expect(diags[0].relatedInformation!.length).toEqual(1);
        expect(diags[0].relatedInformation![0].messageText).toEqual(
          "The property 'icon' is defined here.",
        );
      });

      it('should detect a conflict between a @content block name and a static attribute', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            template: '<FancyButton icon="circle"> @content (icon) {square} </FancyButton>',
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(1);
        expect(diags[0].code).toEqual(ngErrorCode(ErrorCode.CONFLICTING_CONTENT_AND_PROPERTY));
        expect(diags[0].messageText).toEqual(
          "A @content block with the name 'icon' conflicts with a property on the parent component.",
        );
        expect(getSourceCodeForDiagnostic(diags[0])).toEqual('@content (icon) {square}');
        expect(diags[0].relatedInformation).toBeDefined();
        expect(diags[0].relatedInformation!.length).toEqual(1);
        expect(diags[0].relatedInformation![0].messageText).toEqual(
          "The property 'icon' is defined here.",
        );
      });

      it('should detect a conflict between implicit children and a [children] property binding', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            template: '<FancyButton [children]="myChildren"> <div>child</div> </FancyButton>',
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {
            myChildren = [];
          }
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(1);
        expect(diags[0].code).toEqual(ngErrorCode(ErrorCode.CONFLICTING_CONTENT_AND_PROPERTY));
        expect(diags[0].messageText).toEqual(
          "A foreign component cannot have both a 'children' property and child nodes.",
        );
        expect(getSourceCodeForDiagnostic(diags[0])).toEqual('[children]="myChildren"');
        expect(diags[0].relatedInformation).toBeDefined();
        expect(diags[0].relatedInformation!.length).toEqual(1);
        expect(diags[0].relatedInformation![0].messageText).toEqual(
          'Child nodes are defined here.',
        );
      });

      it('should detect a conflict between implicit children and a children static attribute', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            template: '<FancyButton children="Hello, property!">Hello, content!</FancyButton>',
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(1);
        expect(diags[0].code).toEqual(ngErrorCode(ErrorCode.CONFLICTING_CONTENT_AND_PROPERTY));
        expect(diags[0].messageText).toEqual(
          "A foreign component cannot have both a 'children' property and child nodes.",
        );
        expect(getSourceCodeForDiagnostic(diags[0])).toEqual('children="Hello, property!"');
        expect(diags[0].relatedInformation).toBeDefined();
        expect(diags[0].relatedInformation!.length).toEqual(1);
        expect(diags[0].relatedInformation![0].messageText).toEqual(
          'Child nodes are defined here.',
        );
      });

      it('should detect duplicate @content blocks in an external template', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            templateUrl: './test.html',
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {}
        `,
        );
        env.write(
          'test.html',
          '<FancyButton> @content (icon) {} @content (icon) {} </FancyButton>',
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(1);
        expect(diags[0].code).toEqual(ngErrorCode(ErrorCode.CONFLICTING_CONTENT_DECLARATION));
        expect(diags[0].file?.fileName).toMatch(/test\.html$/);
        expect(getSourceCodeForDiagnostic(diags[0])).toEqual('@content (icon) {}');
        expect(diags[0].relatedInformation).toBeDefined();
        expect(diags[0].relatedInformation!.length).toEqual(2);
        expect(diags[0].relatedInformation![0].file?.fileName).toMatch(/test\.html$/);
        expect(getSourceCodeForDiagnostic(diags[0].relatedInformation![0])).toEqual(
          '@content (icon) {}',
        );
        expect(diags[0].relatedInformation![0].messageText).toEqual(
          "The @content block 'icon' was first defined here.",
        );
      });

      it('should detect a conflict between a @content block and property binding in an external template', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            templateUrl: './test.html',
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {
            myIcon = document.createTextNode('circle');
          }
        `,
        );
        env.write(
          'test.html',
          '<FancyButton [icon]="myIcon"> @content (icon) {square} </FancyButton>',
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(1);
        expect(diags[0].code).toEqual(ngErrorCode(ErrorCode.CONFLICTING_CONTENT_AND_PROPERTY));
        expect(diags[0].file?.fileName).toMatch(/test\.html$/);
        expect(getSourceCodeForDiagnostic(diags[0])).toEqual('@content (icon) {square}');
        expect(diags[0].relatedInformation).toBeDefined();
        expect(diags[0].relatedInformation!.length).toEqual(2);
        expect(diags[0].relatedInformation![0].file?.fileName).toMatch(/test\.html$/);
        expect(getSourceCodeForDiagnostic(diags[0].relatedInformation![0])).toEqual(
          '[icon]="myIcon"',
        );
        expect(diags[0].relatedInformation![0].messageText).toEqual(
          "The property 'icon' is defined here.",
        );
      });

      it('should detect a conflict between implicit children and [children] binding in an external template', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            templateUrl: './test.html',
            foreignImports: [frameworkImport(FancyButton)],
          })
          export class TestCmp {
            myChildren = [];
          }
        `,
        );
        env.write(
          'test.html',
          '<FancyButton [children]="myChildren"> <div>child</div> </FancyButton>',
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(1);
        expect(diags[0].code).toEqual(ngErrorCode(ErrorCode.CONFLICTING_CONTENT_AND_PROPERTY));
        expect(diags[0].file?.fileName).toMatch(/test\.html$/);
        expect(getSourceCodeForDiagnostic(diags[0])).toEqual('[children]="myChildren"');
        expect(diags[0].relatedInformation).toBeDefined();
        expect(diags[0].relatedInformation!.length).toEqual(2);
        expect(diags[0].relatedInformation![0].file?.fileName).toMatch(/test\.html$/);
        expect(getSourceCodeForDiagnostic(diags[0].relatedInformation![0])).toEqual(
          '<div>child</div>',
        );
        expect(diags[0].relatedInformation![0].messageText).toEqual(
          'Child nodes are defined here.',
        );
      });

      it('should poison component and suppress follow-on template errors when foreignImports is malformed', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({
            selector: 'test',
            template: '<FancyButton [label]="missingProp"></FancyButton>',
            // @ts-ignore: intentionally malformed foreignImports entry for diagnostic test.
            foreignImports: [FancyButton],
          })
          export class TestCmp {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toEqual(1);
        expect(diags[0].code).toEqual(ngErrorCode(ErrorCode.VALUE_HAS_WRONG_TYPE));
        expect(diags[0].messageText).toEqual(
          `Each foreign import must be a call expression, e.g. 'myImport(MyComponent)'.`,
        );
      });

      it('should not validate @defer block names when foreignImports is malformed', () => {
        env.write(
          'test.ts',
          `
          ${foreignSetupCode}

          @Component({selector: 'deferred-cmp', template: ''})
          export class DeferredCmp {}

          @Component({
            selector: 'test',
            template: '@defer { <deferred-cmp /> }',
            // @ts-ignore
            deferredImports: {main: [DeferredCmp]},
            // @ts-ignore: intentionally malformed foreignImports entry for diagnostic test.
            foreignImports: [FancyButton],
          })
          export class TestCmp {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.map((d) => d.code)).toEqual([ngErrorCode(ErrorCode.VALUE_HAS_WRONG_TYPE)]);
      });
    });

    it('should detect a duplicate variable declaration', () => {
      env.write(
        'test.ts',
        `
        import {Component, NgModule} from '@angular/core';
        import {CommonModule} from '@angular/common';

        @Component({
          selector: 'test',
          template: \`
            <div *ngFor="let i of items; let i = index">
              {{i}}
            </div>
          \`,
          standalone: false,
        })
        export class TestCmp {
          items!: string[];
        }

        @NgModule({
          declarations: [TestCmp],
          imports: [CommonModule],
        })
        export class Module {}
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toEqual(1);
      expect(diags[0].code).toEqual(ngErrorCode(ErrorCode.DUPLICATE_VARIABLE_DECLARATION));
      expect(getSourceCodeForDiagnostic(diags[0])).toContain('let i = index');
    });

    it('should still type-check when fileToModuleName aliasing is enabled, but alias exports are not in the .d.ts file', () => {
      // The template type-checking file imports directives/pipes in order to type-check their
      // usage. When `UnifiedModulesHost` aliasing is enabled, these imports would ordinarily use
      // aliased values. However, such aliases are not guaranteed to exist in the .d.ts files,
      // and so feeding such imports back into TypeScript does not work.
      //
      // Instead, direct imports should be used within template type-checking code. This test
      // verifies that template type-checking is able to cope with such a scenario where
      // aliasing is enabled and alias re-exports don't exist in .d.ts files.
      env.tsconfig({
        // Setting this private flag turns on aliasing.
        '_useHostForImportGeneration': true,
        // Because the tsconfig is overridden, template type-checking needs to be turned back on
        // explicitly as well.
        'strictTemplates': true,
      });

      // 'alpha' declares the directive which will ultimately be imported.
      env.write(
        'alpha.d.ts',
        `
          import {ɵɵDirectiveDeclaration, ɵɵNgModuleDeclaration} from '@angular/core';

          export declare class ExternalDir {
            input: string;
            static ɵdir: ɵɵDirectiveDeclaration<ExternalDir, '[test]', never, { 'input': "input" }, never, never>;
          }

          export declare class AlphaModule {
            static ɵmod: ɵɵNgModuleDeclaration<AlphaModule, [typeof ExternalDir], never, [typeof ExternalDir]>;
          }
         `,
      );

      // 'beta' re-exports AlphaModule from alpha.
      env.write(
        'beta.d.ts',
        `
          import {ɵɵNgModuleDeclaration} from '@angular/core';
          import {AlphaModule} from './alpha';

          export declare class BetaModule {
            static ɵmod: ɵɵNgModuleDeclaration<BetaModule, never, never, [typeof AlphaModule]>;
          }
         `,
      );

      // The application imports BetaModule from beta, gaining visibility of ExternalDir from
      // alpha.
      env.write(
        'test.ts',
        `
          import {Component, NgModule} from '@angular/core';
          import {BetaModule} from './beta';

          @Component({
            selector: 'cmp',
            template: '<div test input="value"></div>',
            standalone: false,
          })
          export class Cmp {}

          @NgModule({
            declarations: [Cmp],
            imports: [BetaModule],
          })
          export class Module {}
         `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(0);
    });

    describe('input coercion', () => {
      beforeEach(() => {
        env.tsconfig({strictTemplates: true, strictInputTypes: true});
        env.write(
          'node_modules/@angular/material/index.d.ts',
          `
        import * as i0 from '@angular/core';

        export declare class MatInput {
          value: string;
          static ɵdir: i0.ɵɵDirectiveDeclaration<MatInput, '[matInput]', never, {'value': 'value'}, {}, never>;
          static ngAcceptInputType_value: string|number;
        }

        export declare class MatInputModule {
          static ɵmod: i0.ɵɵNgModuleDeclaration<MatInputModule, [typeof MatInput], never, [typeof MatInput]>;
        }
        `,
        );
      });

      function getDiagnosticLines(diag: ts.Diagnostic): string[] {
        const separator = '~~~~~';
        return ts.flattenDiagnosticMessageText(diag.messageText, separator).split(separator);
      }

      it('should coerce an input using a transform function if provided', () => {
        env.write(
          'test.ts',
          `
          import {Component, NgModule} from '@angular/core';
          import {MatInputModule} from '@angular/material';

          @Component({
            selector: 'blah',
            template: '<input matInput [value]="someNumber">',
            standalone: false,
          })
          export class FooCmp {
            someNumber = 3;
          }

          @NgModule({
            declarations: [FooCmp],
            imports: [MatInputModule],
          })
          export class FooModule {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should apply coercion members of base classes', () => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, Input, NgModule} from '@angular/core';

          @Directive()
          export class BaseDir {
            @Input()
            value: string;

            static ngAcceptInputType_value: string|number;
          }

          @Directive({
            selector: '[dir]',
            standalone: false,
          })
          export class MyDir extends BaseDir {}

          @Component({
            selector: 'blah',
            template: '<input dir [value]="someNumber">',
            standalone: false,
          })
          export class FooCmp {
            someNumber = 3;
          }

          @NgModule({
            declarations: [MyDir, FooCmp],
          })
          export class FooModule {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should give an error if the binding expression type is not accepted by the coercion function', () => {
        env.write(
          'test.ts',
          `
            import {Component, NgModule, Input, Directive} from '@angular/core';
            import {MatInputModule} from '@angular/material';

            @Component({
              selector: 'blah',
              template: '<input matInput [value]="invalidType">',
              standalone: false,
            })
            export class FooCmp {
              invalidType = true;
            }

            @NgModule({
              declarations: [FooCmp],
              imports: [MatInputModule],
            })
            export class FooModule {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Type 'boolean' is not assignable to type 'string | number'.`,
        );
      });

      it('should give an error for undefined bindings into regular inputs when coercion members are present', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
            import {Component, Directive, NgModule, Input} from '@angular/core';

            @Component({
              selector: 'blah',
              template: '<input dir [regular]="undefined" [coerced]="1">',
              standalone: false,
            })
            export class FooCmp {
              invalidType = true;
            }

            @Directive({
              selector: '[dir]',
              standalone: false,
            })
            export class CoercionDir {
              @Input() regular: string;
              @Input() coerced: boolean;

              static ngAcceptInputType_coerced: boolean|number;
            }

            @NgModule({
              declarations: [FooCmp, CoercionDir],
            })
            export class FooModule {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(`Type 'undefined' is not assignable to type 'string'.`);
      });

      it('should type check using the first parameter type of a simple transform function', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
          import {Component, Directive, Input} from '@angular/core';

          export function toNumber(val: boolean | string) { return 1; }

          @Directive({selector: '[dir]'})
          export class CoercionDir {
            @Input({transform: toNumber}) val!: number;
          }

          @Component({
            template: '<input dir [val]="invalidType">',
            imports: [CoercionDir],
          })
          export class FooCmp {
            invalidType = 1;
          }
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Type 'number' is not assignable to type 'string | boolean'.`,
        );
      });

      it('should type checking using the first parameter type of a simple inline transform function', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
            import {Component, Directive, Input} from '@angular/core';

            @Directive({selector: '[dir]'})
            export class CoercionDir {
              @Input({transform: (val: boolean | string) => 1}) val!: number;
            }

            @Component({
              template: '<input dir [val]="invalidType">',
              imports: [CoercionDir],
            })
            export class FooCmp {
              invalidType = 1;
            }
          `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Type 'number' is not assignable to type 'string | boolean'.`,
        );
      });

      it('should type check using the transform function specified in the `inputs` array', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
          import {Component, Directive, Input} from '@angular/core';

          export function toNumber(val: boolean | string) { return 1; }

          @Directive({
            selector: '[dir]',
            inputs: [{
              name: 'val',
              transform: toNumber
            }]
          })
          export class CoercionDir {
            val!: number;
          }

          @Component({
            template: '<input dir [val]="invalidType">',
            imports: [CoercionDir],
          })
          export class FooCmp {
            invalidType = 1;
          }
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Type 'number' is not assignable to type 'string | boolean'.`,
        );
      });

      it('should type check using the first parameter type of a built-in function', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
          import {Component, Directive, Input} from '@angular/core';

          @Directive({selector: '[dir]'})
          export class CoercionDir {
            @Input({transform: parseInt}) val!: number;
          }

          @Component({
            template: '<input dir [val]="invalidType">',
            imports: [CoercionDir],
          })
          export class FooCmp {
            invalidType = 1;
          }
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(`Type 'number' is not assignable to type 'string'.`);
      });

      it('should type check an imported transform function with a complex type', () => {
        env.tsconfig({strictTemplates: true});

        env.write(
          'types.ts',
          `
          export class ComplexObjValue {
            foo: boolean;
          }

          export interface ComplexObj {
            value: ComplexObjValue;
          }
        `,
        );

        env.write(
          'utils.ts',
          `
          import {ComplexObj} from './types';

          export type ToNumberType = string | boolean | ComplexObj;

          export function toNumber(val: ToNumberType) { return 1; }
        `,
        );

        env.write(
          'test.ts',
          `
          import {Component, Directive, Input} from '@angular/core';
          import {toNumber} from './utils';

          @Directive({selector: '[dir]'})
          export class CoercionDir {
            @Input({transform: toNumber}) val!: number;
          }

          @Component({
            template: '<input dir [val]="invalidType">',
            imports: [CoercionDir],
          })
          export class FooCmp {
            invalidType = {
              value: {
                foo: 'hello'
              }
            };
          }
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);

        expect(getDiagnosticLines(diags[0])).toEqual([
          `Type '{ value: { foo: string; }; }' is not assignable to type 'ToNumberType'.`,
          `  Type '{ value: { foo: string; }; }' is not assignable to type 'ComplexObj'.`,
          `    The types of 'value.foo' are incompatible between these types.`,
          `      Type 'string' is not assignable to type 'boolean'.`,
        ]);
      });

      it('should type check an imported transform function with a complex type from an external library', () => {
        env.tsconfig({strictTemplates: true});

        env.write(
          'node_modules/external/index.d.ts',
          `
              export class ExternalComplexObjValue {
                foo: boolean;
              }

              export interface ExternalComplexObj {
                value: ExternalComplexObjValue;
              }

              export type ExternalToNumberType = string | boolean | ExternalComplexObj;

              export declare function externalToNumber(val: ExternalToNumberType): number;
            `,
        );

        env.write(
          'test.ts',
          `
              import {Component, Directive, Input} from '@angular/core';
              import {externalToNumber} from 'external';

              @Directive({selector: '[dir]'})
              export class CoercionDir {
                @Input({transform: externalToNumber}) val!: number;
              }

              @Component({
                template: '<input dir [val]="invalidType">',
                imports: [CoercionDir],
              })
              export class FooCmp {
                invalidType = {
                  value: {
                    foo: 'hello'
                  }
                };
              }
            `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);

        expect(getDiagnosticLines(diags[0])).toEqual([
          `Type '{ value: { foo: string; }; }' is not assignable to type 'ExternalToNumberType'.`,
          `  Type '{ value: { foo: string; }; }' is not assignable to type 'ExternalComplexObj'.`,
          `    The types of 'value.foo' are incompatible between these types.`,
          `      Type 'string' is not assignable to type 'boolean'.`,
        ]);
      });

      it('should type check an input with a generic transform type', () => {
        env.tsconfig({strictTemplates: true});

        env.write(
          'generics.ts',
          `
          export interface GenericWrapper<T> {
            value: T;
          }
        `,
        );

        env.write(
          'types.ts',
          `
          export class ExportedClass {
            foo: boolean;
          }
        `,
        );

        env.write(
          'test.ts',
          `
          import {Component, Directive, Input} from '@angular/core';
          import {GenericWrapper} from './generics';
          import {ExportedClass} from './types';

          export interface LocalInterface {
            foo: string;
          }

          @Directive({selector: '[dir]'})
          export class CoercionDir {
            @Input({transform: (val: GenericWrapper<ExportedClass>) => 1}) importedVal!: number;
            @Input({transform: (val: GenericWrapper<LocalInterface>) => 1}) localVal!: number;
          }

          @Component({
            template: '<input dir [importedVal]="invalidType" [localVal]="invalidType">',
            imports: [CoercionDir],
          })
          export class FooCmp {
            invalidType = {
              value: {
                foo: 1
              }
            };
          }
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(2);

        expect(getDiagnosticLines(diags[0])).toEqual([
          `Type '{ value: { foo: number; }; }' is not assignable to type 'GenericWrapper<ExportedClass>'.`,
          `  The types of 'value.foo' are incompatible between these types.`,
          `    Type 'number' is not assignable to type 'boolean'.`,
        ]);

        expect(getDiagnosticLines(diags[1])).toEqual([
          `Type '{ value: { foo: number; }; }' is not assignable to type 'GenericWrapper<LocalInterface>'.`,
          `  The types of 'value.foo' are incompatible between these types.`,
          `    Type 'number' is not assignable to type 'string'.`,
        ]);
      });

      it('should type check an input with a generic transform union type', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'types.ts',
          `
          interface GenericWrapper<T> {
            value: T;
          }

          export type CoercionType<T> = boolean | string | GenericWrapper<T>;
        `,
        );

        env.write(
          'test.ts',
          `
          import {Component, Directive, Input} from '@angular/core';
          import {CoercionType} from './types';

          @Directive({selector: '[dir]'})
          export class CoercionDir {
            @Input({transform: (val: CoercionType<string>) => 1}) val!: number;
          }

          @Component({
            template: '<input dir [val]="invalidType">',
            imports: [CoercionDir],
          })
          export class FooCmp {
            invalidType = {value: 1};
          }
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);

        expect(getDiagnosticLines(diags[0])).toEqual([
          `Type '{ value: number; }' is not assignable to type 'CoercionType<string>'.`,
          `  Type '{ value: number; }' is not assignable to type 'GenericWrapper<string>'.`,
          `    Types of property 'value' are incompatible.`,
          `      Type 'number' is not assignable to type 'string'.`,
        ]);
      });

      it('should type check an input with a generic transform type from an external library', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'node_modules/external/index.d.ts',
          `
          export interface ExternalGenericWrapper<T> {
            value: T;
          }

          export declare class ExternalClass {
            foo: boolean;
          }
        `,
        );

        env.write(
          'test.ts',
          `
          import {Component, Directive, Input} from '@angular/core';
          import {ExternalGenericWrapper, ExternalClass} from 'external';

          @Directive({selector: '[dir]'})
          export class CoercionDir {
            @Input({transform: (val: ExternalGenericWrapper<ExternalClass>) => 1}) val!: number;
          }

          @Component({
            template: '<input dir [val]="invalidType">',
            imports: [CoercionDir],
          })
          export class FooCmp {
            invalidType = {
              value: {
                foo: 1
              }
            };
          }
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(getDiagnosticLines(diags[0])).toEqual([
          `Type '{ value: { foo: number; }; }' is not assignable to type 'ExternalGenericWrapper<ExternalClass>'.`,
          `  The types of 'value.foo' are incompatible between these types.`,
          `    Type 'number' is not assignable to type 'boolean'.`,
        ]);
      });

      it('should allow any value to be assigned if the transform function has no parameters', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
              import {Component, Directive, Input} from '@angular/core';

              @Directive({selector: '[dir]'})
              export class CoercionDir {
                @Input({transform: () => 1}) val!: number;
              }

              @Component({
                template: '<input dir [val]="invalidType">',
                imports: [CoercionDir],
              })
              export class FooCmp {
                invalidType = {};
              }
            `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should type check static inputs against the transform function type', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
          import {Component, Directive, Input} from '@angular/core';

          export function toNumber(val: number | boolean) { return 1; }

          @Directive({selector: '[dir]'})
          export class CoercionDir {
            @Input({transform: toNumber}) val!: number;
          }

          @Component({
            template: '<input dir val="test">',
            imports: [CoercionDir],
          })
          export class FooCmp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Type '"test"' is not assignable to type 'number | boolean'.`,
        );
      });

      it('should type check inputs with a transform function coming from a host directive', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'host-dir.ts',
          `
          import {Directive, Input} from '@angular/core';

          export interface HostDirType {
            value: number;
          }

          @Directive({standalone: true})
          export class HostDir {
            @Input({transform: (val: HostDirType) => 1}) val!: number;
          }
        `,
        );

        env.write(
          'test.ts',
          `
          import {Component, Directive, Input} from '@angular/core';
          import {HostDir} from './host-dir';

          @Directive({
            selector: '[dir]',
            hostDirectives: [{
              directive: HostDir,
              inputs: ['val']
            }]
          })
          export class CoercionDir {}

          @Component({
            template: '<input dir [val]="invalidType">',
            imports: [CoercionDir],
          })
          export class FooCmp {
            invalidType = {
              value: 'hello'
            };
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(getDiagnosticLines(diags[0])).toEqual([
          `Type '{ value: string; }' is not assignable to type 'HostDirType'.`,
          `  Types of property 'value' are incompatible.`,
          `    Type 'string' is not assignable to type 'number'.`,
        ]);
      });

      it('should type check inputs with a transform inherited from a parent class', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'host-dir.ts',
          `
          import {Directive, Input} from '@angular/core';

          export interface ParentType {
            value: number;
          }

          @Directive({standalone: true})
          export class Parent {
            @Input({transform: (val: ParentType) => 1}) val!: number;
          }
        `,
        );

        env.write(
          'test.ts',
          `
          import {Component, Directive, Input} from '@angular/core';
          import {Parent} from './host-dir';

          @Directive({selector: '[dir]'})
          export class CoercionDir extends Parent {}

          @Component({
            template: '<input dir [val]="invalidType">',
            imports: [CoercionDir],
          })
          export class FooCmp {
            invalidType = {
              value: 'hello'
            };
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(getDiagnosticLines(diags[0])).toEqual([
          `Type '{ value: string; }' is not assignable to type 'ParentType'.`,
          `  Types of property 'value' are incompatible.`,
          `    Type 'string' is not assignable to type 'number'.`,
        ]);
      });

      it('should type check inputs with transforms referring to an ambient type', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
          import {Component, Directive, NgModule, Input} from '@angular/core';

          export class ElementRef<T> {
            nativeElement: T;
          }

          @Directive({
            selector: '[dir]',
          })
          export class Dir {
            @Input({transform: (val: HTMLInputElement | ElementRef<HTMLInputElement>) => {
              return val instanceof ElementRef ? val.nativeElement.value : val.value;
            }})
            expectsInput: string | null = null;
          }

          @Component({
            imports: [Dir],
            template: '<div dir [expectsInput]="someDiv"></div>',
          })
          export class App {
            someDiv!: HTMLDivElement;
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(getDiagnosticLines(diags[0]).join('\n')).toContain(
          `Type 'HTMLDivElement' is not assignable to type ` +
            `'HTMLInputElement | ElementRef<HTMLInputElement>'`,
        );
      });

      it('should type check a two-way binding to an input with a transform', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
          import {Component, Directive, Input, Output, EventEmitter} from '@angular/core';

          export function toNumber(val: boolean | string) { return 1; }

          @Directive({selector: '[dir]'})
          export class CoercionDir {
            @Input({transform: toNumber}) val!: number;
            @Output() valChange = new EventEmitter<number>();
          }

          @Component({
            template: '<input dir [(val)]="invalidType">',
            imports: [CoercionDir],
          })
          export class FooCmp {
            invalidType = 1;
          }
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Type 'number' is not assignable to type 'string | boolean'.`,
        );
      });
    });

    describe('restricted inputs', () => {
      const directiveDeclaration = `
            @Directive({
              selector: '[dir]',
              standalone: false,
            })
            export class TestDir {
              @Input()
              protected protectedField!: string;
              @Input()
              private privateField!: string;
              @Input()
              readonly readonlyField!: string;
            }
      `;

      const correctTypeInputsToRestrictedFields = `
            import {Component, NgModule, Input, Directive} from '@angular/core';

            @Component({
              selector: 'blah',
              template: '<div dir [readonlyField]="value" [protectedField]="value" [privateField]="value"></div>',
              standalone: false,
            })
            export class FooCmp {
              value = "value";
            }

            ${directiveDeclaration}

            @NgModule({
              declarations: [FooCmp, TestDir],
            })
            export class FooModule {}
        `;

      const correctInputsToRestrictedFieldsFromBaseClass = `
            import {Component, NgModule, Input, Directive} from '@angular/core';

            @Component({
              selector: 'blah',
              template: '<div child-dir [readonlyField]="value" [protectedField]="value" [privateField]="value"></div>',
              standalone: false,
            })
            export class FooCmp {
              value = "value";
            }

            ${directiveDeclaration}

            @Directive({
              selector: '[child-dir]',
              standalone: false,
            })
            export class ChildDir extends TestDir {
            }

            @NgModule({
              declarations: [FooCmp, ChildDir],
            })
            export class FooModule {}
        `;
      describe('with strictInputAccessModifiers', () => {
        beforeEach(() => {
          env.tsconfig({
            strictTemplates: true,
            strictInputTypes: true,
            strictInputAccessModifiers: true,
          });
        });

        it('should produce diagnostics for inputs which assign to readonly, private, and protected fields', () => {
          env.write('test.ts', correctTypeInputsToRestrictedFields);
          expectIllegalAssignmentErrors(env.driveDiagnostics());
        });

        it('should produce diagnostics for inputs which assign to readonly, private, and protected fields inherited from a base class', () => {
          env.write('test.ts', correctInputsToRestrictedFieldsFromBaseClass);
          expectIllegalAssignmentErrors(env.driveDiagnostics());
        });

        function expectIllegalAssignmentErrors(diags: ReadonlyArray<ts.Diagnostic>) {
          expect(diags.length).toBe(3);
          const actualMessages = diags.map((d) => d.messageText).sort();
          const expectedMessages = [
            `Property 'protectedField' is protected and only accessible within class 'TestDir' and its subclasses.`,
            `Property 'privateField' is private and only accessible within class 'TestDir'.`,
            `Cannot assign to 'readonlyField' because it is a read-only property.`,
          ].sort();
          expect(actualMessages).toEqual(expectedMessages);
        }

        it('should report invalid type assignment when field name is not a valid JS identifier', () => {
          env.write(
            'test.ts',
            `
            import {Component, NgModule, Input, Directive} from '@angular/core';

            @Component({
              selector: 'blah',
              template: '<div dir [private-input.xs]="value"></div>',
              standalone: false,
            })
            export class FooCmp {
              value = 5;
            }

            @Directive({
              selector: '[dir]',
              standalone: false,
            })
            export class TestDir {
              @Input()
              private 'private-input.xs'!: string;
            }

            @NgModule({
              declarations: [FooCmp, TestDir],
            })
            export class FooModule {}
          `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].messageText).toEqual(`Type 'number' is not assignable to type 'string'.`);
        });
      });

      describe('with strict inputs', () => {
        beforeEach(() => {
          env.tsconfig({strictTemplates: true, strictInputTypes: true});
        });

        it('should not produce diagnostics for correct inputs which assign to readonly, private, or protected fields', () => {
          env.write('test.ts', correctTypeInputsToRestrictedFields);
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(0);
        });

        it('should not produce diagnostics for correct inputs which assign to readonly, private, or protected fields inherited from a base class', () => {
          env.write('test.ts', correctInputsToRestrictedFieldsFromBaseClass);
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(0);
        });

        it('should widen the inferred literal type of readonly fields', () => {
          env.write(
            'test.ts',
            `
            import {Component, NgModule, Input, Directive} from '@angular/core';

            @Component({
              selector: 'blah',
              template: '<div dir [showBadge]="true"></div>',
              standalone: false,
            })
            export class FooCmp {}

            @Directive({
              selector: '[dir]',
              standalone: false,
            })
            export class TestDir {
              // Inferred as the literal type \`false\`; the binding must widen it to \`boolean\`.
              @Input() readonly showBadge = false;
            }

            @NgModule({
              declarations: [FooCmp, TestDir],
            })
            export class FooModule {}
          `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(0);
        });

        it('should produce diagnostics when assigning incorrect type to readonly, private, or protected fields', () => {
          env.write(
            'test.ts',
            `
            import {Component, NgModule, Input, Directive} from '@angular/core';

            @Component({
              selector: 'blah',
              template: '<div dir [readonlyField]="value" [protectedField]="value" [privateField]="value"></div>',
              standalone: false,
            })
            export class FooCmp {
              value = 1;
            }

            ${directiveDeclaration}

            @NgModule({
              declarations: [FooCmp, TestDir],
            })
            export class FooModule {}
        `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(3);
          expect(diags[0].messageText).toEqual(`Type 'number' is not assignable to type 'string'.`);
          expect(diags[1].messageText).toEqual(`Type 'number' is not assignable to type 'string'.`);
          expect(diags[2].messageText).toEqual(`Type 'number' is not assignable to type 'string'.`);
        });
      });
    });

    it('should not produce diagnostics for undeclared inputs', () => {
      env.tsconfig({strictTemplates: true, strictInputTypes: true});
      env.write(
        'test.ts',
        `
            import {Component, NgModule, Input, Directive} from '@angular/core';

            @Component({
              selector: 'blah',
              template: '<div dir [undeclared]="value"></div>',
              standalone: false,
            })
            export class FooCmp {
              value = "value";
            }

            @Directive({
              selector: '[dir]',
              inputs: ['undeclared'],
              standalone: false,
            })
            export class TestDir {
            }

            @NgModule({
              declarations: [FooCmp, TestDir],
            })
            export class FooModule {}
        `,
      );
      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(0);
    });

    it('should produce diagnostics for invalid expressions when assigned into an undeclared input', () => {
      env.tsconfig({strictTemplates: true, strictInputTypes: true});
      env.write(
        'test.ts',
        `
            import {Component, NgModule, Input, Directive} from '@angular/core';

            @Component({
              selector: 'blah',
              template: '<div dir [undeclared]="value"></div>',
              standalone: false,
            })
            export class FooCmp {
            }

            @Directive({
              selector: '[dir]',
              inputs: ['undeclared'],
              standalone: false,
            })
            export class TestDir {
            }

            @NgModule({
              declarations: [FooCmp, TestDir],
            })
            export class FooModule {}
        `,
      );
      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      expect(diags[0].messageText).toBe(`Property 'value' does not exist on type 'FooCmp'.`);
    });

    it('should not produce diagnostics for undeclared inputs inherited from a base class', () => {
      env.tsconfig({strictTemplates: true, strictInputTypes: true});
      env.write(
        'test.ts',
        `
            import {Component, NgModule, Input, Directive} from '@angular/core';

            @Component({
              selector: 'blah',
              template: '<div dir [undeclaredBase]="value"></div>',
              standalone: false,
            })
            export class FooCmp {
              value = "value";
            }

            @Directive({
              inputs: ['undeclaredBase'],
              standalone: false,
            })
            export class BaseDir {
            }

            @Directive({
              selector: '[dir]',
              standalone: false,
            })
            export class TestDir extends BaseDir {
            }

            @NgModule({
              declarations: [FooCmp, TestDir],
            })
            export class FooModule {}
        `,
      );
      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(0);
    });

    it('should type check object spread assignments in templates', () => {
      env.write(
        'test.ts',
        `
        import {Component} from '@angular/core';

        @Component({
          selector: 'test',
          template: '@let obj = {a: 1, ...foo}; {{checkObj(obj)}}',
        })
        export class TestCmp {
          foo = {b: 'two'};

          checkObj(obj: {a: number, b: number}) {}
        }
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toEqual(1);
      expect((diags[0].messageText as ts.DiagnosticMessageChain).messageText).toContain(
        `Argument of type '{ b: string; a: number; }' is not assignable to parameter of type '{ a: number; b: number; }'.`,
      );
    });

    it('should type check array spread elements in templates', () => {
      env.write(
        'test.ts',
        `
        import {Component} from '@angular/core';

        @Component({
          selector: 'test',
          template: '@let array = [1, ...foo]; {{checkArray(array)}}',
        })
        export class TestCmp {
          foo = ['two'];

          checkArray(arr: number[]) {}
        }
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toEqual(1);
      expect((diags[0].messageText as ts.DiagnosticMessageChain).messageText).toBe(
        `Argument of type '(string | number)[]' is not assignable to parameter of type 'number[]'.`,
      );
    });

    it('should type check rest arguments in a function call', () => {
      env.write(
        'test.ts',
        `
        import {Component} from '@angular/core';

        @Component({
          selector: 'test',
          template: \`{{fn('one', ...rest)}}\`,
        })
        export class TestCmp {
          rest = [2];
          fn(first: string, ...rest: string[]) {}
        }
      `,
      );

      const diags = env.driveDiagnostics();
      expect(diags.length).toEqual(1);
      expect(diags[0].messageText).toBe(
        `Argument of type 'number' is not assignable to parameter of type 'string'.`,
      );
    });

    describe('template literals', () => {
      it('should treat template literals as strings', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: 'Result: {{getValue(\`foo\`)}}',
          })
          export class Main {
            getValue(value: number) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Argument of type 'string' is not assignable to parameter of type 'number'.`,
        );
      });

      it('should check interpolations inside template literals', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: '{{\`Hello \${getName(123)}\`}}',
          })
          export class Main {
            getName(value: string) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        );
      });

      it('should check template literals with escaped characters', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: '{{\\\`Hello \\\\\`\${check(name)}\\\\\`\\\`}}',
          })
          export class Main {
            name = 'test';
            check(input: number): string {
              return String(input);
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Argument of type 'string' is not assignable to parameter of type 'number'.`,
        );
      });
    });

    describe('tagged template literals', () => {
      function getDiagnosticLines(diag: ts.Diagnostic): string[] {
        const separator = '~~~~~';
        return ts.flattenDiagnosticMessageText(diag.messageText, separator).split(separator);
      }

      it('should not produce diagnostics for valid tagged literals', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: 'Result: {{ tag\`foo\` }} {{ tag\`foo \${"bar"}\` }}',
          })
          export class Main {
            tag(strings: TemplateStringsArray, ...args: string[]) {
              return '';
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should treat tagged template literals as strings', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: 'Result: {{ getValue(tag\`foo\`) }}',
          })
          export class Main {
            getValue(value: number) {
              return value;
            }
            tag(strings: TemplateStringsArray, ...args: string[]) {
              return '';
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(getDiagnosticLines(diags[0])).toEqual([
          `Argument of type 'string' is not assignable to parameter of type 'number'.`,
        ]);
      });

      it('should produce diagnostics for invalid tag function', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: 'Result: {{ null\`foo\` }}',
          })
          export class Main { }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(getDiagnosticLines(diags[0])).toEqual([
          `This expression is not callable.`,
          `  Type 'null' has no call signatures.`,
        ]);
      });

      it('should produce diagnostics for invalid tag function arguments', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: 'Result: {{ tag\`foo\${"str"}\` }}',
          })
          export class Main {
            tag(strings: TemplateStringsArray, arg1: number, arg2: string) {
              return '';
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(getDiagnosticLines(diags[0])).toEqual(['Expected 3 arguments, but got 2.']);
      });
    });

    describe('legacy schema checking with the DOM schema', () => {
      beforeEach(() => {
        env.tsconfig({strictTemplates: false});
      });

      it('should check for unknown elements', () => {
        env.write(
          'test.ts',
          `
        import {Component, NgModule} from '@angular/core';
        @Component({
          selector: 'blah',
          template: '<foo>test</foo>',
          standalone: false,
        })
        export class FooCmp {}
        @NgModule({
          declarations: [FooCmp],
        })
        export class FooModule {}
      `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toMatch(
          /^'foo' is not a known element:\n1\. If 'foo' is an Angular component, then verify that it is part of this module\.\n2\. To allow any element add 'NO_ERRORS_SCHEMA' to the '@NgModule\.schemas' of this component\. Find more at .*$/,
        );
      });

      it('should check for unknown elements in standalone components', () => {
        env.write(
          'test.ts',
          `
        import {Component, NgModule} from '@angular/core';
        @Component({
          selector: 'blah',
          template: '<foo>test</foo>',
        })
        export class FooCmp {}
        @NgModule({
          imports: [FooCmp],
        })
        export class FooModule {}
      `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toMatch(
          /^'foo' is not a known element:\n1\. If 'foo' is an Angular component, then verify that it is included in the '@Component\.imports' of this component\.\n2\. To allow any element add 'NO_ERRORS_SCHEMA' to the '@Component\.schemas' of this component\. Find more at .*$/,
        );
      });

      it('should check for unknown properties in standalone components', () => {
        env.write(
          'test.ts',
          `
          import {Component, NgModule} from '@angular/core';
          @Component({
            selector: 'my-comp',
            template: '...',
          })
          export class MyComp {}

          @Component({
            selector: 'blah',
            imports: [MyComp],
            template: '<my-comp [foo]="true"></my-comp>',
          })
          export class FooCmp {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText)
          .toMatch(`Can't bind to 'foo' since it isn't a known property of 'my-comp'.
1. If 'my-comp' is an Angular component and it has 'foo' input, then verify that it is included in the '@Component.imports' of this component.
2. If 'my-comp' is a Web Component then add 'CUSTOM_ELEMENTS_SCHEMA' to the '@Component.schemas' of this component to suppress this message.
3. To allow any property add 'NO_ERRORS_SCHEMA' to the '@Component.schemas' of this component.`);
      });

      it('should have a descriptive error for unknown elements that contain a dash', () => {
        env.write(
          'test.ts',
          `
        import {Component, NgModule} from '@angular/core';
        @Component({
          selector: 'blah',
          template: '<my-foo>test</my-foo>',
          standalone: false,
        })
        export class FooCmp {}
        @NgModule({
          declarations: [FooCmp],
        })
        export class FooModule {}
      `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toMatch(
          /^'my-foo' is not a known element:\n1\. If 'my-foo' is an Angular component, then verify that it is part of this module\.\n2\. If 'my-foo' is a Web Component then add 'CUSTOM_ELEMENTS_SCHEMA' to the '@NgModule\.schemas' of this component to suppress this message\. Find more at .*$/,
        );
      });

      it('should have a descriptive error for unknown elements that contain a dash in standalone components', () => {
        env.write(
          'test.ts',
          `
        import {Component, NgModule} from '@angular/core';
        @Component({
          selector: 'blah',
          template: '<my-foo>test</my-foo>',
        })
        export class FooCmp {}
        @NgModule({
          imports: [FooCmp],
        })
        export class FooModule {}
      `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toMatch(
          /^'my-foo' is not a known element:\n1\. If 'my-foo' is an Angular component, then verify that it is included in the '@Component\.imports' of this component\.\n2\. If 'my-foo' is a Web Component then add 'CUSTOM_ELEMENTS_SCHEMA' to the '@Component\.schemas' of this component to suppress this message\. Find more at .*$/,
        );
      });

      it('should check for unknown properties', () => {
        env.write(
          'test.ts',
          `
        import {Component, NgModule} from '@angular/core';
        @Component({
          selector: 'blah',
          template: '<div [foo]="1">test</div>',
          standalone: false,
        })
        export class FooCmp {}
        @NgModule({
          declarations: [FooCmp],
        })
        export class FooModule {}
      `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toMatch(
          /Can't bind to 'foo' since it isn't a known property of 'div'\. Find more at .*/,
        );
      });

      it('should have a descriptive error for unknown properties with an "ng-" prefix', () => {
        env.write(
          'test.ts',
          `
        import {Component, NgModule} from '@angular/core';
        @Component({
          selector: 'blah',
          template: '<div [foo]="1">test</div>',
          standalone: false,
        })
        export class FooCmp {}
        @NgModule({
          declarations: [FooCmp],
        })
        export class FooModule {}
      `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toMatch(
          /Can't bind to 'foo' since it isn't a known property of 'div'\. Find more at .*/,
        );
      });

      describe('strictNgTemplateTypes', () => {
        beforeEach(() => env.tsconfig({strictNgTemplateTypes: true}));

        it('should check for unknown properties on an ng-template', () => {
          env.write(
            'test.ts',
            `
        import {Component} from '@angular/core';
        @Component({
          selector: 'blah',
          template: '<ng-template [foo]="1"></ng-template>',
        })
        export class FooCmp {}
      `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].messageText)
            .toBe(`Can't bind to 'foo' since it isn't a known property of 'ng-template'.
1. If 'foo' is an Angular directive, then add 'CommonModule' to the '@Component.imports' of this component.
2. To allow any property add 'NO_ERRORS_SCHEMA' to the '@Component.schemas' of this component. Find more at https://next.angular.dev/errors/NG8002`);
        });

        it('should not check for unknown properties on an ng-template when NO_ERRORS_SCHEMA is used', () => {
          env.write(
            'test.ts',
            `
        import {Component, NO_ERRORS_SCHEMA} from '@angular/core';
        @Component({
          selector: 'blah',
          template: '<ng-template [foo]="1"></ng-template>',
          schemas: [NO_ERRORS_SCHEMA],
        })
        export class FooCmp {}
      `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(0);
        });

        it('should not report properties on an ng-template that are claimed by a directive', () => {
          env.write(
            'test.ts',
            `
        import {Component, Directive, Input} from '@angular/core';
        @Directive({selector: '[foo]'})
        export class FooDir {
          @Input() foo: number = 0;
        }
        @Component({
          selector: 'blah',
          imports: [FooDir],
          template: '<ng-template [foo]="1"></ng-template>',
        })
        export class FooCmp {}
      `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(0);
        });

        it('should not report a binding that matches a directive selector without a corresponding input', () => {
          env.write(
            'test.ts',
            `
        import {Component, Directive} from '@angular/core';
        @Directive({selector: '[foobar]'})
        export class FoobarDirective {}
        @Component({
          selector: 'blah',
          imports: [FoobarDirective],
          template: '<ng-template #foo [foobar]>foo</ng-template>',
        })
        export class FooCmp {}
      `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(0);
        });

        it('should not report an ng-template inside an SVG element', () => {
          env.write(
            'test.ts',
            `
        import {Component, Directive} from '@angular/core';
        @Directive({selector: '[ngTemplateOutlet]'})
        export class NgTemplateOutlet {}
        @Component({
          selector: 'blah',
          imports: [NgTemplateOutlet],
          template: '<svg><ng-template [ngTemplateOutlet]="foo"></ng-template></svg>',
        })
        export class FooCmp {
          foo: any;
        }
      `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(0);
        });

        it('should type-check the bound expression even when the binding only matches a directive selector', () => {
          env.write(
            'test.ts',
            `
        import {Component, Directive} from '@angular/core';
        @Directive({selector: '[foobar]'})
        export class FoobarDirective {}
        @Component({
          selector: 'blah',
          imports: [FoobarDirective],
          template: '<ng-template [foobar]="missingProp"></ng-template>',
        })
        export class FooCmp {}
      `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].messageText).toContain(
            "Property 'missingProp' does not exist on type 'FooCmp'",
          );
        });

        it('should type-check inputs on directives matching namespaced ng-template elements', () => {
          env.write(
            'test.ts',
            `
        import {Component, Directive, input} from '@angular/core';
        @Directive({selector: '[svgDir]'})
        export class SvgDir {
          readonly req = input.required<string>();
        }
        @Component({
          selector: 'blah',
          imports: [SvgDir],
          template: '<svg><ng-template svgDir></ng-template></svg>',
        })
        export class FooCmp {}
      `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].messageText).toContain(
            "Required input 'req' from directive SvgDir must be specified",
          );
        });

        it('should report standard DOM properties on ng-template', () => {
          env.write(
            'test.ts',
            `
        import {Component} from '@angular/core';
        @Component({
          selector: 'blah',
          template: '<ng-template [id]="\\'my-id\\'"></ng-template>',
        })
        export class FooCmp {}
      `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].messageText).toContain(
            "Can't bind to 'id' since it isn't a known property of 'ng-template'",
          );
        });

        it('should report unknown properties on ng-template even when CUSTOM_ELEMENTS_SCHEMA is present', () => {
          env.write(
            'test.ts',
            `
        import {Component, CUSTOM_ELEMENTS_SCHEMA} from '@angular/core';
        @Component({
          selector: 'blah',
          schemas: [CUSTOM_ELEMENTS_SCHEMA],
          template: '<ng-template [foo]="1"></ng-template>',
        })
        export class FooCmp {}
      `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].messageText).toContain(
            "Can't bind to 'foo' since it isn't a known property of 'ng-template'",
          );
        });

        it('should check nested ng-template schema in template bodies with deep schema checks', () => {
          env.tsconfig({
            strictTemplates: false,
            annotateForClosureCompiler: true,
            strictNgTemplateTypes: true,
          });
          env.write(
            'test.ts',
            `
        import {Component} from '@angular/core';
        @Component({
          selector: 'blah',
          template: '<ng-template><ng-template [foo]="1"></ng-template></ng-template>',
        })
        export class FooCmp {}
      `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].messageText).toContain(
            "Can't bind to 'foo' since it isn't a known property of 'ng-template'",
          );
        });

        it('should check unclaimed inputs on nested ng-template matching a directive with deep schema checks', () => {
          env.tsconfig({
            strictTemplates: false,
            annotateForClosureCompiler: true,
            strictNgTemplateTypes: true,
          });
          env.write(
            'test.ts',
            `
        import {Component, Directive} from '@angular/core';
        @Directive({selector: '[myDir]'})
        export class MyDir {}
        @Component({
          selector: 'blah',
          imports: [MyDir],
          template: '<ng-template><ng-template myDir [foo]="1"></ng-template></ng-template>',
        })
        export class FooCmp {}
      `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].messageText).toContain(
            "Can't bind to 'foo' since it isn't a known property of 'ng-template'",
          );
        });

        it('should not report an ng-template inside an XHTML element', () => {
          env.write(
            'test.ts',
            `
        import {Component, Directive} from '@angular/core';
        @Directive({selector: '[ngIf]'})
        export class NgIf {}
        @Component({
          selector: 'blah',
          imports: [NgIf],
          template: '<xhtml:div xmlns:xhtml="http://www.w3.org/1999/xhtml"><ng-template [ngIf]="true"></ng-template></xhtml:div>',
        })
        export class FooCmp {}
      `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(0);
        });

        it('should not report an ng-template error for unknown structural directives', () => {
          env.write(
            'test.ts',
            `
        import {Component} from '@angular/core';
        @Component({
          selector: 'blah',
          template: '<div *unknown="1"></div>',
        })
        export class FooCmp {}
      `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].messageText).toMatch(
            /A structural directive \`unknown\` was used in the template/,
          );
        });

        it('should report unclaimed properties on an ng-template that matches a directive', () => {
          env.write(
            'test.ts',
            `
        import {Component, Directive, Input} from '@angular/core';
        @Directive({selector: '[foo]'})
        export class FooDir {
          @Input() foo: number = 0;
        }
        @Component({
          selector: 'blah',
          imports: [FooDir],
          template: '<ng-template [foo]="1" [bar]="2"></ng-template>',
        })
        export class FooCmp {}
      `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].messageText)
            .toBe(`Can't bind to 'bar' since it isn't a known property of 'ng-template'.
1. If 'bar' is an Angular directive, then add 'CommonModule' to the '@Component.imports' of this component.
2. To allow any property add 'NO_ERRORS_SCHEMA' to the '@Component.schemas' of this component. Find more at https://next.angular.dev/errors/NG8002`);
        });

        it('should not report properties on an ng-template inside an explicitly namespaced element', () => {
          env.write(
            'test.ts',
            `
        import {Component} from '@angular/core';
        import {CommonModule} from '@angular/common';
        @Component({
          selector: 'blah',
          imports: [CommonModule],
          template: \`
            <ng-template>
              <xhtml:div xmlns:xhtml="http://www.w3.org/1999/xhtml">
                <ng-template [ngIf]="true"> </ng-template>
              </xhtml:div>
            </ng-template>
          \`,
        })
        export class FooCmp {}
      `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(0);
        });

        it('should not report properties on an ng-template inside an svg element', () => {
          env.write(
            'test.ts',
            `
        import {Component} from '@angular/core';
        import {CommonModule} from '@angular/common';
        @Component({
          selector: 'blah',
          imports: [CommonModule],
          template: \`
            <ng-template #foo>foo</ng-template>
            <svg>
              <ng-template [ngTemplateOutlet]="foo"></ng-template>
            </svg>
          \`,
        })
        export class FooCmp {}
      `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(0);
        });
      });

      it('should convert property names when binding special properties', () => {
        env.write(
          'test.ts',
          `
        import {Component, NgModule} from '@angular/core';
        @Component({
          selector: 'blah',
          template: '<label [for]="test">',
          standalone: false,
        })
        export class FooCmp {
          test: string = 'test';
        }
        @NgModule({
          declarations: [FooCmp],
        })
        export class FooModule {}
      `,
        );
        const diags = env.driveDiagnostics();
        // Should not be an error to bind [for] of <label>, even though the actual property in the
        // DOM schema.
        expect(diags.length).toBe(0);
      });

      it('should produce diagnostics for custom-elements-style elements when not using the CUSTOM_ELEMENTS_SCHEMA', () => {
        env.write(
          'test.ts',
          `
          import {Component, NgModule} from '@angular/core';
          @Component({
            selector: 'blah',
            template: '<custom-element [foo]="1">test</custom-element>',
            standalone: false,
          })
          export class FooCmp {}
          @NgModule({
            declarations: [FooCmp],
          })
          export class FooModule {}
      `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(2);
        expect(diags[0].messageText).toMatch(
          /^'custom-element' is not a known element:\n1\. If 'custom-element' is an Angular component, then verify that it is part of this module\.\n2\. If 'custom-element' is a Web Component then add 'CUSTOM_ELEMENTS_SCHEMA' to the '@NgModule\.schemas' of this component to suppress this message\. Find more at .*$/,
        );
        expect(diags[1].messageText).toMatch(
          /^Can't bind to 'foo' since it isn't a known property of 'custom-element'\.\n1\. If 'custom-element' is an Angular component and it has 'foo' input, then verify that it is part of this module\.\n2\. If 'custom-element' is a Web Component then add 'CUSTOM_ELEMENTS_SCHEMA' to the '@NgModule\.schemas' of this component to suppress this message\.\n3\. To allow any property add 'NO_ERRORS_SCHEMA' to the '@NgModule\.schemas' of this component\. Find more at .*$/,
        );
      });

      it('should not produce diagnostics for custom-elements-style elements when using the CUSTOM_ELEMENTS_SCHEMA', () => {
        env.write(
          'test.ts',
          `
            import {Component, NgModule, CUSTOM_ELEMENTS_SCHEMA} from '@angular/core';

            @Component({
              selector: 'blah',
              template: '<custom-element [foo]="1">test</custom-element>',
              standalone: false,
            })
            export class FooCmp {}

            @NgModule({
              declarations: [FooCmp],
              schemas: [CUSTOM_ELEMENTS_SCHEMA],
            })
            export class FooModule {}
          `,
        );
        const diags = env.driveDiagnostics();
        expect(diags).toEqual([]);
      });

      describe('custom elements declared in HTMLElementTagNameMap', () => {
        beforeEach(() => {
          env.tsconfig({strictTemplates: true});
        });

        const customElementDts = `
            export declare class MyWidgetElement extends HTMLElement {
              label: string;
              count: number;
              beforeDispatch: (() => void) | null;
            }
            declare global {
              interface HTMLElementTagNameMap {
                'my-widget': MyWidgetElement;
              }
            }
          `;

        it('should allow and type-check a known custom element without CUSTOM_ELEMENTS_SCHEMA', () => {
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: '<my-widget [label]="label" [count]="count"></my-widget>',
                })
                export class TestCmp {
                  label = 'hello';
                  count = 42;
                }
              `,
          );
          expect(env.driveDiagnostics()).toEqual([]);
        });

        it('should report type mismatches and unknown properties on a known custom element', () => {
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: \`
                    <my-widget
                      [label]="123"
                      [unknownProp]="'x'"
                      [before-dispatch]="handler"
                    ></my-widget>
                  \`,
                })
                export class TestCmp {
                  handler = () => {};
                }
              `,
          );
          const messages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(messages).toEqual([
            `Type 'number' is not assignable to type 'string'.`,
            `Property 'unknownProp' does not exist on type 'MyWidgetElement'.`,
            `Property 'before-dispatch' does not exist on type 'MyWidgetElement'. Did you mean 'beforeDispatch'?`,
          ]);
        });

        it('should disable property type-checking on a known custom element when CUSTOM_ELEMENTS_SCHEMA is present', () => {
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component, CUSTOM_ELEMENTS_SCHEMA} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  schemas: [CUSTOM_ELEMENTS_SCHEMA],
                  template: '<my-widget [count]="notANumber" [doesNotExist]="1"></my-widget>',
                })
                export class TestCmp {
                  notANumber = 'oops';
                }
              `,
          );
          expect(env.driveDiagnostics()).toEqual([]);
        });

        it('should type-check a known custom element under CUSTOM_ELEMENTS_SCHEMA when strictCustomElementsUnderSchema is enabled', () => {
          env.tsconfig({strictTemplates: true, strictCustomElementsUnderSchema: true});
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component, CUSTOM_ELEMENTS_SCHEMA} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  schemas: [CUSTOM_ELEMENTS_SCHEMA],
                  template: '<my-widget [count]="notANumber"></my-widget>',
                })
                export class TestCmp {
                  notANumber = 'oops';
                }
              `,
          );
          const messages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(messages).toEqual([`Type 'string' is not assignable to type 'number'.`]);
        });

        it('should keep DOM property remapping aligned with runtime and append a hint on TS2339/TS2551', () => {
          const customElementWithReadonlyDts = `
            export declare class SlInputElement extends HTMLElement {
              readonly: boolean;
              value: string;
            }
            declare global {
              interface HTMLElementTagNameMap {
                'sl-input': SlInputElement;
              }
            }
          `;
          env.write('sl-input.d.ts', customElementWithReadonlyDts);
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: '<sl-input [readonly]="isReadOnly" [tabindex]="0" [value]="val"></sl-input>',
                })
                export class TestCmp {
                  isReadOnly = true;
                  val = 'test';
                }
              `,
          );
          const messages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(messages).toEqual([
            `Property 'readOnly' does not exist on type 'SlInputElement'. Did you mean 'readonly'?\n` +
              `Angular remaps '[readonly]' to 'readOnly' at runtime. If this custom element expects an attribute or a lowercase property, use '[attr.readonly]' instead.`,
          ]);
        });

        it('should type-check remapped DOM properties like [readonly] and [tabindex] on elements with camelCase properties', () => {
          const mdTextFieldDts = `
            export declare class MdTextFieldElement extends HTMLElement {
              readOnly: boolean;
            }
            declare global {
              interface HTMLElementTagNameMap {
                'md-text-field': MdTextFieldElement;
              }
            }
          `;
          env.write('md-text-field.d.ts', mdTextFieldDts);
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: '<md-text-field [readonly]="notABoolean" [tabindex]="0"></md-text-field>',
                })
                export class TestCmp {
                  notABoolean = 123;
                }
              `,
          );
          const messages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(messages).toEqual([`Type 'number' is not assignable to type 'boolean'.`]);
        });

        it('should disable property type-checking on a known custom element when NO_ERRORS_SCHEMA is present', () => {
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component, NO_ERRORS_SCHEMA} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  schemas: [NO_ERRORS_SCHEMA],
                  template: '<my-widget [count]="notANumber" [doesNotExist]="1"></my-widget>',
                })
                export class TestCmp {
                  notANumber = 'oops';
                }
              `,
          );
          expect(env.driveDiagnostics()).toEqual([]);
        });

        it('should check directive inputs on directives and unclaimed bindings on a known custom element', () => {
          env.tsconfig({strictTemplates: true, strictUnknownElements: true});
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component, Directive, Input} from '@angular/core';

                @Directive({selector: '[dirInput]'})
                export class AttrDir {
                  @Input() dirInput!: boolean;
                }

                @Component({
                  selector: 'test-cmp',
                  imports: [AttrDir],
                  template: '<my-widget [dirInput]="true" [count]="wrong"></my-widget>',
                })
                export class TestCmp {
                  wrong = 'bad';
                }
              `,
          );
          const messages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(messages).toEqual([`Type 'string' is not assignable to type 'number'.`]);
        });

        it('should still report NG8002 for unknown properties on an Angular component whose selector is in HTMLElementTagNameMap', () => {
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component, Input} from '@angular/core';

                @Component({
                  selector: 'my-widget',
                  template: '',
                })
                export class MyWidgetCmp {
                  @Input() label = '';
                }

                @Component({
                  selector: 'test-cmp',
                  imports: [MyWidgetCmp],
                  template: '<my-widget [count]="1"></my-widget>',
                })
                export class TestCmp {}
              `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].code).toBe(ngErrorCode(ErrorCode.SCHEMA_INVALID_ATTRIBUTE));
        });

        it('should report a security error without a duplicate TS error for on* properties on a known custom element', () => {
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: '<my-widget [onclick]="handler"></my-widget>',
                })
                export class TestCmp {
                  handler = () => {};
                }
              `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].code).toBe(ngErrorCode(ErrorCode.SCHEMA_INVALID_ATTRIBUTE));
          expect(ts.flattenDiagnosticMessageText(diags[0].messageText, '\n')).toContain(
            `Binding to event property 'onclick' is disallowed for security reasons`,
          );
        });

        it('should exempt unclaimed camelCase events on a known custom element when strictUnclaimedEventNames is enabled', () => {
          env.tsconfig({strictTemplates: true, strictUnclaimedEventNames: true});
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component, Directive} from '@angular/core';

                @Directive({selector: '[enhance]'})
                export class EnhanceDir {}

                @Component({
                  selector: 'my-widget',
                  template: '',
                })
                export class MyWidgetCmp {}

                @Component({
                  selector: 'test-ce-cmp',
                  imports: [EnhanceDir],
                  template: '<my-widget enhance (valueChanged)="onChange()"></my-widget>',
                })
                export class TestCeCmp {
                  onChange() {}
                }

                @Component({
                  selector: 'test-ng-cmp',
                  imports: [MyWidgetCmp],
                  template: '<my-widget (valueChanged)="onChange()"></my-widget>',
                })
                export class TestNgCmp {
                  onChange() {}
                }
              `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].code).toBe(ngErrorCode(ErrorCode.UNCLAIMED_EVENT_BINDING));
        });

        it('should recognize known custom elements inside SVG foreignObject but not directly inside SVG', () => {
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: \`
                    <svg>
                      <foreignObject>
                        <my-widget [count]="bad"></my-widget>
                      </foreignObject>
                      <my-widget></my-widget>
                    </svg>
                  \`,
                })
                export class TestCmp {
                  bad = 'not-a-number';
                }
              `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(2);
          expect(diags.map((d) => d.code)).toEqual(
            jasmine.arrayWithExactContents([2322, ngErrorCode(ErrorCode.SCHEMA_INVALID_ELEMENT)]),
          );
          const tsDiag = diags.find((d) => d.code === 2322)!;
          expect(ts.flattenDiagnosticMessageText(tsDiag.messageText, '\n')).toBe(
            `Type 'string' is not assignable to type 'number'.`,
          );
        });

        it('should match known custom element tag names case-insensitively', () => {
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: '<MY-WIDGET [label]="label"></MY-WIDGET>',
                })
                export class TestCmp {
                  label = 'ok';
                }
              `,
          );
          expect(env.driveDiagnostics()).toEqual([]);
        });

        it('should recognize custom elements declared via declare global in a side-effect imported .ts file', () => {
          env.write(
            'my-lit-widget.ts',
            `
                export class MyLitWidgetElement extends HTMLElement {
                  titleText = '';
                }
                declare global {
                  interface HTMLElementTagNameMap {
                    'my-lit-widget': MyLitWidgetElement;
                  }
                }
              `,
          );
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';
                import './my-lit-widget';

                @Component({
                  selector: 'test-cmp',
                  template: '<my-lit-widget [titleText]="badTitle"></my-lit-widget>',
                })
                export class TestCmp {
                  badTitle = 123;
                }
              `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].messageText).toContain(
            "Type 'number' is not assignable to type 'string'.",
          );
        });

        it('should recognize custom elements declared in an imported node_modules .d.ts barrel', () => {
          env.write(
            'node_modules/my-wc-lib/package.json',
            JSON.stringify({
              name: 'my-wc-lib',
              exports: {
                '.': {
                  types: './index.d.ts',
                },
              },
            }),
          );
          env.write('node_modules/my-wc-lib/index.d.ts', `export * from './button.js';`);
          env.write(
            'node_modules/my-wc-lib/button.d.ts',
            `
                export declare class WcButtonElement extends HTMLElement {
                  disabled: boolean;
                }
                declare global {
                  interface HTMLElementTagNameMap {
                    'wc-button': WcButtonElement;
                  }
                }
              `,
          );
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';
                import 'my-wc-lib';

                @Component({
                  selector: 'test-cmp',
                  template: '<wc-button [disabled]="badDisabled"></wc-button>',
                })
                export class TestCmp {
                  badDisabled = 'nope';
                }
              `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].messageText).toContain(
            "Type 'string' is not assignable to type 'boolean'.",
          );
        });

        it('should recognize custom elements inherited via HTMLElementTagNameMap extends', () => {
          env.write(
            'tags.d.ts',
            `
                export interface CustomTagMap {
                  'ext-widget': HTMLElement & {value: number};
                }
              `,
          );
          env.write(
            'global.d.ts',
            `
                import {CustomTagMap} from './tags';
                declare global {
                  interface HTMLElementTagNameMap extends CustomTagMap {}
                }
              `,
          );
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: '<ext-widget [value]="badValue"></ext-widget>',
                })
                export class TestCmp {
                  badValue = 'not-a-number';
                }
              `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].messageText).toContain(
            "Type 'string' is not assignable to type 'number'.",
          );
        });

        it('should not treat ng-template as a custom element even if declared in HTMLElementTagNameMap', () => {
          env.tsconfig({strictTemplates: true, strictNgTemplateTypes: true});
          env.write(
            'custom.d.ts',
            `
                declare global {
                  interface HTMLElementTagNameMap {
                    'ng-template': HTMLElement & {foobar: number};
                  }
                }
              `,
          );
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: '<ng-template [foobar]="1"></ng-template>',
                })
                export class TestCmp {}
              `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].code).toBe(ngErrorCode(ErrorCode.SCHEMA_INVALID_ATTRIBUTE));
        });

        it('should allow aria-* bindings and security-sanitized values on a known custom element', () => {
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                interface SafeHtml {
                  __brand: 'SafeHtml';
                }

                @Component({
                  selector: 'test-cmp',
                  template: \`
                    <my-widget
                      [label]="label"
                      [aria-describedby]="'help-id'"
                      [aria-hidden]="true"
                      [aria-label]="maybeLabel"
                      [innerHTML]="safeHtml"
                    ></my-widget>
                  \`,
                })
                export class TestCmp {
                  label = 'ok';
                  maybeLabel: string | undefined = undefined;
                  safeHtml!: SafeHtml;
                }
              `,
          );
          expect(env.driveDiagnostics()).toEqual([]);
        });

        it('should still type-check expressions inside aria-* and innerHTML bindings on a known custom element', () => {
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: '<my-widget [aria-describedby]="missingA" [innerHTML]="missingB"></my-widget>',
                })
                export class TestCmp {}
              `,
          );
          const messages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(messages).toEqual([
            `Property 'missingA' does not exist on type 'TestCmp'.`,
            `Property 'missingB' does not exist on type 'TestCmp'.`,
          ]);
        });

        it('should still recognize and type-check a known custom element when a tag-matching directive is applied', () => {
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component, Directive, Input} from '@angular/core';

                @Directive({selector: 'my-widget[enhance]'})
                export class EnhanceWidgetDir {
                  @Input() enhance = '';
                }

                @Component({
                  selector: 'test-cmp',
                  imports: [EnhanceWidgetDir],
                  template: '<my-widget enhance="yes" [label]="label" [count]="wrong"></my-widget>',
                })
                export class TestCmp {
                  label = 'ok';
                  wrong = 'not-a-number';
                }
              `,
          );
          const messages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(messages).toEqual([`Type 'string' is not assignable to type 'number'.`]);
        });

        it('should not emit custom element property type errors when strictTemplates is false', () => {
          env.tsconfig({strictTemplates: false});
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component, CUSTOM_ELEMENTS_SCHEMA} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  schemas: [CUSTOM_ELEMENTS_SCHEMA],
                  template: '<my-widget [count]="notANumber" [unknownProp]="1"></my-widget>',
                })
                export class TestCmp {
                  notANumber = 'oops';
                }
              `,
          );
          expect(env.driveDiagnostics()).toEqual([]);
        });

        it('should recognize custom elements inherited from a cross-file ambient namespace', () => {
          env.write(
            'google-maps.d.ts',
            `
                declare namespace google.maps {
                  interface MapElement extends HTMLElement {
                    zoom: number;
                  }
                  interface HTMLElementTagNameMap {
                    'gmp-map': MapElement;
                  }
                }
              `,
          );
          env.write(
            'augment.d.ts',
            `
                interface HTMLElementTagNameMap extends google.maps.HTMLElementTagNameMap {}
              `,
          );
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: '<gmp-map [zoom]="badZoom"></gmp-map>',
                })
                export class TestCmp {
                  badZoom = 'far';
                }
              `,
          );
          const messages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(messages).toEqual([`Type 'string' is not assignable to type 'number'.`]);
        });

        it('should recognize custom elements with computed const keys', () => {
          env.write(
            'computed.d.ts',
            `
                declare const CONST_TAG = 'const-widget';
                declare const WIDGET_TAGS: {
                  readonly ObjTag: 'obj-widget';
                };
                interface HTMLElementTagNameMap {
                  [CONST_TAG]: HTMLElement & {size: number};
                  [WIDGET_TAGS.ObjTag]: HTMLElement & {active: boolean};
                }
              `,
          );
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: '<const-widget [size]="badSize"></const-widget><obj-widget [active]="badActive"></obj-widget>',
                })
                export class TestCmp {
                  badSize = 'large';
                  badActive = 123;
                }
              `,
          );
          const messages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(messages).toEqual([
            `Type 'string' is not assignable to type 'number'.`,
            `Type 'number' is not assignable to type 'boolean'.`,
          ]);
        });

        it('should recognize custom elements imported from a tsconfig .d.ts and via triple-slash reference', () => {
          env.write(
            'node_modules/my-global-wc/package.json',
            JSON.stringify({
              name: 'my-global-wc',
              exports: {'.': {types: './index.d.ts'}},
            }),
          );
          env.write(
            'node_modules/my-global-wc/index.d.ts',
            `
                declare global {
                  interface HTMLElementTagNameMap {
                    'global-wc': HTMLElement & {level: number};
                  }
                }
                export {};
              `,
          );
          env.write(
            'referenced/extra.d.ts',
            `
                interface HTMLElementTagNameMap {
                  'ref-wc': HTMLElement & {flag: boolean};
                }
              `,
          );
          env.write(
            'env.d.ts',
            `
                /// <reference path="./referenced/extra.d.ts" />
                import 'my-global-wc';
              `,
          );
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: '<global-wc [level]="badLevel"></global-wc><ref-wc [flag]="badFlag"></ref-wc>',
                })
                export class TestCmp {
                  badLevel = 'high';
                  badFlag = 'yes';
                }
              `,
          );
          const messages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(messages).toEqual([
            `Type 'string' is not assignable to type 'number'.`,
            `Type 'string' is not assignable to type 'boolean'.`,
          ]);
        });

        it('should recognize custom elements declared in an @types package and respect compilerOptions.types', () => {
          env.write(
            'node_modules/@types/my-types-wc/index.d.ts',
            `
                interface HTMLElementTagNameMap {
                  'typed-wc': HTMLElement & {step: number};
                }
              `,
          );
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: '<typed-wc [step]="badStep"></typed-wc>',
                })
                export class TestCmp {
                  badStep = 'one';
                }
              `,
          );

          // In TypeScript 6.0+, omitted `types` excludes `@types/*` packages by default.
          const defaultCodes = env.driveDiagnostics().map((d) => d.code);
          expect(defaultCodes).toContain(ngErrorCode(ErrorCode.SCHEMA_INVALID_ELEMENT));

          // Explicit `types: ['my-types-wc']` includes the `@types` package.
          env.tsconfig({strictTemplates: true}, {types: ['my-types-wc']});
          const explicitMessages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(explicitMessages).toEqual([`Type 'string' is not assignable to type 'number'.`]);

          // Wildcard `types: ['*']` discovers all `@types` packages in `typeRoots`.
          env.tsconfig({strictTemplates: true}, {types: ['*']});
          const wildcardMessages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(wildcardMessages).toEqual([`Type 'string' is not assignable to type 'number'.`]);

          // Explicit `types: []` excludes `@types/*` packages.
          env.tsconfig({strictTemplates: true}, {types: []});
          const excludedCodes = env.driveDiagnostics().map((d) => d.code);
          expect(excludedCodes).toContain(ngErrorCode(ErrorCode.SCHEMA_INVALID_ELEMENT));
        });

        it('should re-check consumer components when an unimported .ts file changes its global HTMLElementTagNameMap', () => {
          env.enableMultipleCompilations();
          env.tsconfig({strictTemplates: true});
          env.write('custom-el.ts', `export const placeholder = true;`);
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: '<inc-widget [count]="badCount"></inc-widget>',
                })
                export class TestCmp {
                  badCount = 'oops';
                }
              `,
          );

          const initialCodes = env.driveDiagnostics().map((d) => d.code);
          expect(initialCodes).toContain(ngErrorCode(ErrorCode.SCHEMA_INVALID_ELEMENT));

          env.write(
            'custom-el.ts',
            `
                export class IncWidgetElement extends HTMLElement {
                  count = 0;
                }
                declare global {
                  interface HTMLElementTagNameMap {
                    'inc-widget': IncWidgetElement;
                  }
                }
              `,
          );
          const secondMessages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(secondMessages).toEqual([`Type 'string' is not assignable to type 'number'.`]);

          env.write('custom-el.ts', `export const placeholder = true;`);
          const thirdCodes = env.driveDiagnostics().map((d) => d.code);
          expect(thirdCodes).toContain(ngErrorCode(ErrorCode.SCHEMA_INVALID_ELEMENT));
        });

        it('should ignore optional or nullish HTMLElementTagNameMap entries instead of emitting TS18048', () => {
          env.write(
            'nullable-ce.d.ts',
            `
                interface OptEl extends HTMLElement {
                  label: string;
                }
                interface PartialMap {
                  'partial-el': OptEl;
                }
                interface HTMLElementTagNameMap extends Partial<PartialMap> {
                  'opt-el'?: OptEl;
                  'undef-el': OptEl | undefined;
                  'null-el': OptEl | null;
                }
              `,
          );
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: \`
                    <opt-el [label]="'a'"></opt-el>
                    <undef-el [label]="'b'"></undef-el>
                    <null-el [label]="'c'"></null-el>
                    <partial-el [label]="'d'"></partial-el>
                  \`,
                })
                export class TestCmp {}
              `,
          );
          const codes = env.driveDiagnostics().map((d) => d.code);
          expect(codes).not.toContain(18048);
          expect(codes).toContain(ngErrorCode(ErrorCode.SCHEMA_INVALID_ELEMENT));
        });

        it('should still report NG8002 for unknown aria-* typos on known custom elements', () => {
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: '<my-widget [aria-label]="ok" [aria-lbel]="typo"></my-widget>',
                })
                export class TestCmp {
                  ok = 'good';
                  typo = 'bad';
                }
              `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].code).toBe(ngErrorCode(ErrorCode.SCHEMA_INVALID_ATTRIBUTE));
          expect(ts.flattenDiagnosticMessageText(diags[0].messageText, '\n')).toContain(
            `Can't bind to 'aria-lbel'`,
          );
        });

        it('should normalize uppercase custom element tag references under CUSTOM_ELEMENTS_SCHEMA, NO_ERRORS_SCHEMA, and directives', () => {
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component, CUSTOM_ELEMENTS_SCHEMA, Directive, NO_ERRORS_SCHEMA} from '@angular/core';

                @Directive({selector: '[enhance]'})
                export class EnhanceDir {}

                @Component({
                  selector: 'ce-schema-cmp',
                  schemas: [CUSTOM_ELEMENTS_SCHEMA],
                  template: '<MY-WIDGET #w></MY-WIDGET>{{ expectStr(w.label) }}{{ expectNum(w.label) }}',
                })
                export class CeSchemaCmp {
                  expectStr(_v: string) {}
                  expectNum(_v: number) {}
                }

                @Component({
                  selector: 'no-err-schema-cmp',
                  schemas: [NO_ERRORS_SCHEMA],
                  template: '<MY-WIDGET #w></MY-WIDGET>{{ expectStr(w.label) }}{{ expectNum(w.label) }}',
                })
                export class NoErrSchemaCmp {
                  expectStr(_v: string) {}
                  expectNum(_v: number) {}
                }

                @Component({
                  selector: 'dir-cmp',
                  imports: [EnhanceDir],
                  template: '<MY-WIDGET enhance #w></MY-WIDGET>{{ expectStr(w.label) }}{{ expectNum(w.label) }}',
                })
                export class DirCmp {
                  expectStr(_v: string) {}
                  expectNum(_v: number) {}
                }
              `,
          );
          const messages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(messages).toEqual([
            `Argument of type 'string' is not assignable to parameter of type 'number'.`,
            `Argument of type 'string' is not assignable to parameter of type 'number'.`,
            `Argument of type 'string' is not assignable to parameter of type 'number'.`,
          ]);
        });

        it('should recognize and type-check custom elements declared in NgCustomElements (element, attributes, events)', () => {
          env.write(
            'custom-element.d.ts',
            `
                export declare class CustomButtonEl {
                  disabled: boolean;
                  variant: 'primary' | 'secondary';
                }

                declare module '@angular/core' {
                  interface NgCustomElements {
                    'custom-btn': {
                      element: CustomButtonEl;
                      attributes: {
                        variant?: 'primary' | 'secondary';
                        open?: boolean;
                      };
                      events: {
                        'btn-pressed': CustomEvent<{count: number}>;
                      };
                    };
                  }
                }
              `,
          );
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: \`
                    <custom-btn
                      open
                      [attr.open]="isDisabled ? '' : null"
                      variant="primary"
                      [attr.variant]="nullableVariant"
                      [disabled]="isDisabled"
                      (btn-pressed)="onPressed($event.detail.count)"
                    ></custom-btn>
                    <custom-btn
                      variant="invalid"
                      [attr.variant]="123"
                      [variant]="badVariant"
                      (btn-pressed)="onPressed($event.detail.missing)"
                    ></custom-btn>
                  \`,
                })
                export class TestCmp {
                  isDisabled = true;
                  nullableVariant: 'primary' | null = null;
                  badVariant: 'invalid' = 'invalid';
                  onPressed(count: number) {}
                }
              `,
          );
          const messages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(messages).toEqual([
            `Type '123' is not assignable to type '"primary" | "secondary" | null | undefined'.`,
            `Type '"invalid"' is not assignable to type '"primary" | "secondary"'.`,
            `Type '"invalid"' is not assignable to type '"primary" | "secondary" | undefined'.`,
            `Property 'missing' does not exist on type '{ count: number; }'.`,
          ]);
        });

        it('should fall back to HTMLElementTagNameMap when NgCustomElements omits element', () => {
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'my-widget-ng.d.ts',
            `
                export {};
                declare module '@angular/core' {
                  interface NgCustomElements {
                    'my-widget': {
                      attributes: {
                        size?: 'sm' | 'lg';
                      };
                    };
                  }
                }
              `,
          );
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: '<my-widget size="xl" [count]="badCount"></my-widget>',
                })
                export class TestCmp {
                  badCount = 'oops';
                }
              `,
          );
          const messages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(messages).toEqual([
            `Type 'string' is not assignable to type 'number'.`,
            `Type '"xl"' is not assignable to type '"sm" | "lg" | undefined'.`,
          ]);
        });

        it('should work with strictNullChecks: false for known and unknown custom elements', () => {
          env.tsconfig({strictNullChecks: false});
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: \`
                    <my-widget [count]="1" [label]="'ok'"></my-widget>
                    <my-widget [unknownProp]="1"></my-widget>
                    <unknown-el></unknown-el>
                  \`,
                })
                export class TestCmp {}
              `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(2);
          expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([
            `Property 'unknownProp' does not exist on type 'MyWidgetElement'.`,
            jasmine.stringContaining(`'unknown-el' is not a known element`),
          ]);
        });

        it('should preserve custom addEventListener overloads on HTMLElementTagNameMap elements', () => {
          env.write(
            'typed-events.d.ts',
            `
                export {};
                interface TypedEventsMap extends HTMLElementEventMap {
                  'value-changed': CustomEvent<{value: number}>;
                }
                interface TypedEventEl extends HTMLElement {
                  addEventListener<K extends keyof TypedEventsMap>(
                    type: K,
                    listener: (this: TypedEventEl, ev: TypedEventsMap[K]) => any,
                  ): void;
                  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
                }
                declare global {
                  interface HTMLElementTagNameMap {
                    'typed-event-el': TypedEventEl;
                  }
                }
              `,
          );
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: \`
                    <typed-event-el (value-changed)="onVal($event.detail.value)"></typed-event-el>
                    <typed-event-el (value-changed)="onVal($event.detail.missing)"></typed-event-el>
                  \`,
                })
                export class TestCmp {
                  onVal(v: number) {}
                }
              `,
          );
          const messages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(messages).toEqual([
            `Property 'missing' does not exist on type '{ value: number; }'.`,
          ]);
        });

        it('should check property existence on known custom elements when strictInputTypes is false without CUSTOM_ELEMENTS_SCHEMA', () => {
          env.tsconfig({strictTemplates: true, strictInputTypes: false});
          env.write('my-widget.d.ts', customElementDts);
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: '<my-widget [count]="notANumber" [unknownProp]="1"></my-widget>',
                })
                export class TestCmp {
                  notANumber = 'oops';
                }
              `,
          );
          const messages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(messages).toEqual([
            `Property 'unknownProp' does not exist on type 'MyWidgetElement'.`,
          ]);
        });

        it('should report NgModule-specific NG8001 message for unknown custom elements in non-standalone components', () => {
          env.write(
            'test.ts',
            `
                import {Component, NgModule} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  standalone: false,
                  template: '<unknown-widget></unknown-widget>',
                })
                export class TestCmp {}

                @NgModule({declarations: [TestCmp]})
                export class TestModule {}
              `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].code).toBe(ngErrorCode(ErrorCode.SCHEMA_INVALID_ELEMENT));
          const msg = ts.flattenDiagnosticMessageText(diags[0].messageText, '\n');
          expect(msg).toContain('part of this module');
          expect(msg).toContain('@NgModule.schemas');
        });

        it('should report unknown properties on pure element-selector directives not registered as custom elements', () => {
          env.tsconfig({strictTemplates: true});
          env.write(
            'test.ts',
            `
                import {Component, Directive} from '@angular/core';

                @Directive({selector: 'router-outlet'})
                export class FakeRouterOutlet {}

                @Component({
                  selector: 'test-cmp',
                  imports: [FakeRouterOutlet],
                  template: '<router-outlet [unknownProp]="1"></router-outlet>',
                })
                export class TestCmp {}
              `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].code).toBe(2339);
        });

        it('should still type-check custom elements when matched by a bare tag-selector directive', () => {
          env.write(
            'test.ts',
            `
                import {Component, Directive} from '@angular/core';

                interface SlInputElement extends HTMLElement {
                  value: string;
                }

                declare global {
                  interface HTMLElementTagNameMap {
                    'sl-input': SlInputElement;
                  }
                }

                @Directive({selector: 'sl-input'})
                export class SlInputCva {}

                @Component({
                  selector: 'test-cmp',
                  imports: [SlInputCva],
                  template: '<sl-input [value]="123"></sl-input>',
                })
                export class TestCmp {}
              `,
          );
          const diags = env.driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].code).toBe(2322);
        });

        it('should accept custom elements typed as any in HTMLElementTagNameMap under strictNullChecks', () => {
          env.tsconfig({strictTemplates: true, strictNullChecks: true});
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                declare global {
                  interface HTMLElementTagNameMap {
                    'any-widget': any;
                  }
                }

                @Component({
                  selector: 'test-cmp',
                  template: '<any-widget [anything]="123"></any-widget>',
                })
                export class TestCmp {}
              `,
          );
          expect(env.driveDiagnostics()).toEqual([]);
        });

        it('should not emit duplicate TS2339 in basic mode (strictTemplates: false)', () => {
          env.tsconfig({strictTemplates: false});
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                interface BasicWidgetElement extends HTMLElement {
                  label: string;
                }

                declare global {
                  interface HTMLElementTagNameMap {
                    'basic-widget': BasicWidgetElement;
                  }
                }

                @Component({
                  selector: 'test-cmp',
                  template: '<basic-widget [unknownProp]="123"></basic-widget>',
                })
                export class TestCmp {}
              `,
          );
          const codes = env.driveDiagnostics().map((d) => d.code);
          expect(codes).not.toContain(2339);
        });

        it('should not apply NgCustomElements to #ref or $event under CUSTOM_ELEMENTS_SCHEMA when strictCustomElementsUnderSchema is false', () => {
          env.tsconfig({strictTemplates: true, strictCustomElementsUnderSchema: false});
          env.write(
            'test.ts',
            `
                import {Component, CUSTOM_ELEMENTS_SCHEMA} from '@angular/core';

                interface StrictDialogElement extends HTMLElement {
                  open: boolean;
                }

                declare module '@angular/core' {
                  interface NgCustomElements {
                    'schema-dialog': {
                      element: StrictDialogElement;
                      events: { closed: CustomEvent<number> };
                    };
                  }
                }

                @Component({
                  selector: 'test-cmp',
                  schemas: [CUSTOM_ELEMENTS_SCHEMA],
                  template: '<schema-dialog #d (closed)="onClosed($event)"></schema-dialog>{{ checkRef(d.open) }}',
                })
                export class TestCmp {
                  onClosed(ev: CustomEvent<number>) {}
                  checkRef(open: boolean) {
                    return open;
                  }
                }
              `,
          );
          const codes = env.driveDiagnostics().map((d) => d.code);
          expect(codes).toContain(2339); // d.open does not exist on HTMLElement
          expect(codes).toContain(2345); // Event is not assignable to CustomEvent<number>
        });

        it('should recognize custom elements from packages using main+types fields and compilerOptions.types secondaryLookup', () => {
          env.write(
            'node_modules/legacy-wc/package.json',
            JSON.stringify({
              name: 'legacy-wc',
              main: './index.js',
              types: './types/index.d.ts',
            }),
          );
          env.write('node_modules/legacy-wc/index.js', `export const x = 1;`);
          env.write(
            'node_modules/legacy-wc/types/index.d.ts',
            `
                declare global {
                  interface HTMLElementTagNameMap {
                    'legacy-wc-el': HTMLElement & {count: number};
                  }
                }
                export {};
              `,
          );
          env.write(
            'node_modules/bundled-types-wc/package.json',
            JSON.stringify({
              name: 'bundled-types-wc',
              types: './index.d.ts',
            }),
          );
          env.write(
            'node_modules/bundled-types-wc/index.d.ts',
            `
                declare global {
                  interface HTMLElementTagNameMap {
                    'bundled-types-el': HTMLElement & {flag: boolean};
                  }
                }
                export {};
              `,
          );
          // Write a standalone tsconfig without explicit `typeRoots` so TypeScript's
          // `secondaryLookup` resolves `bundled-types-wc` directly from `node_modules/`.
          env.write(
            'tsconfig.json',
            JSON.stringify({
              compilerOptions: {
                emitDecoratorMetadata: false,
                strictPropertyInitialization: false,
                experimentalDecorators: true,
                skipLibCheck: true,
                noImplicitAny: true,
                noEmitOnError: true,
                outDir: 'built',
                rootDir: '.',
                allowJs: true,
                declaration: true,
                target: 'es2015',
                newLine: 'lf',
                module: 'es2015',
                moduleResolution: 'bundler',
                lib: ['es2015', 'dom'],
                types: ['bundled-types-wc'],
              },
              angularCompilerOptions: {
                strictTemplates: true,
              },
              exclude: ['built'],
            }),
          );
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';
                import 'legacy-wc';

                @Component({
                  selector: 'test-cmp',
                  template: '<legacy-wc-el [count]="badCount"></legacy-wc-el><bundled-types-el [flag]="badFlag"></bundled-types-el>',
                })
                export class TestCmp {
                  badCount = 'oops';
                  badFlag = 123;
                }
              `,
          );
          const messages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(messages).toEqual([
            `Type 'string' is not assignable to type 'number'.`,
            `Type 'number' is not assignable to type 'boolean'.`,
          ]);
        });

        it('should invalidate custom element consumers incrementally when a .d.ts file is removed from the program', () => {
          env.enableMultipleCompilations();
          env.write(
            'ce.d.ts',
            `
                interface HTMLElementTagNameMap {
                  'removable-el': HTMLElement & {count: number};
                }
              `,
          );
          env.write(
            'test.ts',
            `
                import {Component} from '@angular/core';

                @Component({
                  selector: 'test-cmp',
                  template: '<removable-el [count]="bad"></removable-el>',
                })
                export class TestCmp {
                  bad = 'not-a-number';
                }
              `,
          );
          env.tsconfig({strictTemplates: true}, undefined, ['test.ts', 'ce.d.ts']);
          const firstMessages = env
            .driveDiagnostics()
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          expect(firstMessages).toEqual([`Type 'string' is not assignable to type 'number'.`]);

          // Remove `ce.d.ts` from the program without touching `test.ts`.
          env.tsconfig({strictTemplates: true}, undefined, ['test.ts']);
          const secondCodes = env.driveDiagnostics().map((d) => d.code);
          expect(secondCodes).toContain(ngErrorCode(ErrorCode.SCHEMA_INVALID_ELEMENT));
        });
      });

      it('should report unknown element error when matched only by an attribute directive', () => {
        env.tsconfig({strictTemplates: true, strictUnknownElements: true});
        env.write(
          'test.ts',
          `
          import {Component, Directive, Input} from '@angular/core';

          @Directive({
            selector: '[formControl]',
          })
          export class FormControlDir {
            @Input() formControl!: any;
          }

          @Component({
            selector: 'test-cmp',
            imports: [FormControlDir],
            template: '<tn-uploader [formControl]="ctrl"></tn-uploader>',
          })
          export class TestCmp {
            ctrl = {};
          }
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toMatch(
          /^'tn-uploader' is not a known element:\n1\. If 'tn-uploader' is an Angular component, then verify that it is included in the '@Component\.imports' of this component\.\n2\. If 'tn-uploader' is a Web Component then add 'CUSTOM_ELEMENTS_SCHEMA' to the '@Component\.schemas' of this component to suppress this message\. Find more at .*$/,
        );
      });

      it('should not report unknown element error when matched by a directive targeting the tag name', () => {
        env.tsconfig({strictTemplates: true, strictUnknownElements: true});
        env.write(
          'test.ts',
          `
          import {Component, Directive, Input} from '@angular/core';

          @Directive({
            selector: 'router-outlet',
          })
          export class RouterOutletDir {
            @Input() name: string = '';
          }

          @Component({
            selector: 'test-cmp',
            imports: [RouterOutletDir],
            template: '<router-outlet [name]="outletName"></router-outlet>',
          })
          export class TestCmp {
            outletName = 'main';
          }
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags).toEqual([]);
      });

      it('should not report unknown element error when matched by attribute directive with CUSTOM_ELEMENTS_SCHEMA', () => {
        env.tsconfig({strictTemplates: true, strictUnknownElements: true});
        env.write(
          'test.ts',
          `
          import {Component, Directive, Input, CUSTOM_ELEMENTS_SCHEMA} from '@angular/core';

          @Directive({
            selector: '[formControl]',
          })
          export class FormControlDir {
            @Input() formControl!: any;
          }

          @Component({
            selector: 'test-cmp',
            imports: [FormControlDir],
            schemas: [CUSTOM_ELEMENTS_SCHEMA],
            template: '<tn-uploader [formControl]="ctrl"></tn-uploader>',
          })
          export class TestCmp {
            ctrl = {};
          }
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags).toEqual([]);
      });

      it('should not report unknown element error for standard HTML element with attribute directive', () => {
        env.tsconfig({strictTemplates: true, strictUnknownElements: true});
        env.write(
          'test.ts',
          `
          import {Component, Directive, Input} from '@angular/core';

          @Directive({
            selector: '[matButton]',
          })
          export class MatButtonDir {
            @Input() color: string = '';
          }

          @Component({
            selector: 'test-cmp',
            imports: [MatButtonDir],
            template: '<button matButton [color]="btnColor">Click</button>',
          })
          export class TestCmp {
            btnColor = 'primary';
          }
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags).toEqual([]);
      });

      it('should not produce diagnostics when using the NO_ERRORS_SCHEMA', () => {
        env.write(
          'test.ts',
          `
        import {Component, NgModule, NO_ERRORS_SCHEMA} from '@angular/core';

        @Component({
          selector: 'blah',
          template: '<foo [bar]="1"></foo>',
          standalone: false,
        })
        export class FooCmp {}

        @NgModule({
          declarations: [FooCmp],
          schemas: [NO_ERRORS_SCHEMA],
        })
        export class FooModule {}
      `,
        );
        const diags = env.driveDiagnostics();
        expect(diags).toEqual([]);
      });

      it('should allow HTML elements inside SVG foreignObject', () => {
        env.write(
          'test.ts',
          `
        import {Component, NgModule} from '@angular/core';
        @Component({
          selector: 'blah',
          template: \`
            <svg>
              <svg:foreignObject>
                <xhtml:div>Hello</xhtml:div>
              </svg:foreignObject>
            </svg>
          \`,
          standalone: false,
        })
        export class FooCmp {}
        @NgModule({
          declarations: [FooCmp],
        })
        export class FooModule {}
      `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should allow HTML elements without explicit namespace inside SVG foreignObject', () => {
        env.write(
          'test.ts',
          `
        import {Component, NgModule} from '@angular/core';
        @Component({
          template: \`
            <svg>
              <foreignObject>
                <div>Hello</div>
              </foreignObject>
            </svg>
          \`,
          standalone: false,
        })
        export class FooCmp {}
        @NgModule({
          declarations: [FooCmp],
        })
        export class FooModule {}
      `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should check for unknown elements inside an SVG foreignObject', () => {
        env.write(
          'test.ts',
          `
        import {Component, NgModule} from '@angular/core';
        @Component({
          selector: 'blah',
          template: \`
            <svg>
              <svg:foreignObject>
                <xhtml:foo>Hello</xhtml:foo>
              </svg:foreignObject>
            </svg>
          \`,
          standalone: false,
        })
        export class FooCmp {}
        @NgModule({
          declarations: [FooCmp],
        })
        export class FooModule {}
      `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toMatch(
          /^'foo' is not a known element:\n1\. If 'foo' is an Angular component, then verify that it is part of this module\.\n2\. To allow any element add 'NO_ERRORS_SCHEMA' to the '@NgModule\.schemas' of this component\. Find more at .*$/,
        );
      });

      it('should check for unknown elements without explicit namespace inside an SVG foreignObject', () => {
        env.write(
          'test.ts',
          `
        import {Component, NgModule} from '@angular/core';
        @Component({
          selector: 'blah',
          template: \`
            <svg>
              <foreignObject>
                <foo>Hello</foo>
              </foreignObject>
            </svg>
          \`,
          standalone: false,
        })
        export class FooCmp {}
        @NgModule({
          declarations: [FooCmp],
        })
        export class FooModule {}
      `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toMatch(
          /^'foo' is not a known element:\n1\. If 'foo' is an Angular component, then verify that it is part of this module\.\n2\. To allow any element add 'NO_ERRORS_SCHEMA' to the '@NgModule\.schemas' of this component\. Find more at .*$/,
        );
      });

      it('should allow math elements', () => {
        env.write(
          'test.ts',
          `
            import {Component} from '@angular/core';
            @Component({
              template: \`
                <math>
                  <mfrac>
                    <mn>1</mn>
                    <msqrt>
                      <mn>2</mn>
                    </msqrt>
                  </mfrac>
                </math>
              \`,
            })
            export class MathCmp {}
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });
    });

    // Test both sync and async compilations, see https://github.com/angular/angular/issues/32538
    ['sync', 'async'].forEach((mode) => {
      describe(`error locations [${mode}]`, () => {
        let driveDiagnostics: () => Promise<ReadonlyArray<ts.Diagnostic>>;
        beforeEach(() => {
          if (mode === 'async') {
            env.enablePreloading();
            driveDiagnostics = () => env.driveDiagnosticsAsync();
          } else {
            driveDiagnostics = () => Promise.resolve(env.driveDiagnostics());
          }
        });

        it('should be correct for direct templates', async () => {
          env.write(
            'test.ts',
            `
          import {Component, NgModule} from '@angular/core';

          @Component({
            selector: 'test',
            template: \`<p>
              {{user.does_not_exist}}
            </p>\`,
            standalone: false,
          })
          export class TestCmp {
            user: {name: string}[];
          }`,
          );

          const diags = await driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].file!.fileName).toBe(_('/test.ts'));
          expect(getSourceCodeForDiagnostic(diags[0])).toBe('does_not_exist');
        });

        it('should be correct for indirect templates', async () => {
          env.write(
            'test.ts',
            `
          import {Component, NgModule} from '@angular/core';

          const TEMPLATE = \`<p>
            {{user.does_not_exist}}
          </p>\`;

          @Component({
            selector: 'test',
            template: TEMPLATE,
            standalone: false,
          })
          export class TestCmp {
            user: {name: string}[];
          }`,
          );

          const diags = await driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].file!.fileName).toBe(_('/test.ts') + ' (TestCmp template)');
          expect(getSourceCodeForDiagnostic(diags[0])).toBe('does_not_exist');
          expect(getSourceCodeForDiagnostic(diags[0].relatedInformation![0])).toBe('TEMPLATE');
        });

        it('should be correct for external templates', async () => {
          env.write(
            'template.html',
            `<p>
          {{user.does_not_exist}}
        </p>`,
          );
          env.write(
            'test.ts',
            `
          import {Component, NgModule} from '@angular/core';


          @Component({
            selector: 'test',
            templateUrl: './template.html',
            standalone: false,
          })
          export class TestCmp {
            user: {name: string}[];
          }`,
          );

          const diags = await driveDiagnostics();
          expect(diags.length).toBe(1);
          expect(diags[0].file!.fileName).toBe(_('/template.html'));
          expect(getSourceCodeForDiagnostic(diags[0])).toBe('does_not_exist');
          expect(getSourceCodeForDiagnostic(diags[0].relatedInformation![0])).toBe(
            `'./template.html'`,
          );
        });
      });
    });

    describe('option compatibility verification', () => {
      beforeEach(() => env.write('index.ts', `export const a = 1;`));
      it('should error if "strictTemplates" is false when "extendedDiagnostics" is configured', () => {
        env.tsconfig({strictTemplates: false, extendedDiagnostics: {}});

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toContain(
          'Angular compiler option "extendedDiagnostics" is configured, however "strictTemplates" is disabled.',
        );
      });
      it('should not error if "strictTemplates" is true when "extendedDiagnostics" is configured', () => {
        env.tsconfig({strictTemplates: true, extendedDiagnostics: {}});

        const diags = env.driveDiagnostics();
        expect(diags).toEqual([]);
      });
      it('should not error if "strictTemplates" is false when "extendedDiagnostics" is not configured', () => {
        env.tsconfig({strictTemplates: false});

        const diags = env.driveDiagnostics();
        expect(diags).toEqual([]);
      });

      it('should error if "extendedDiagnostics.defaultCategory" is set to an unknown value', () => {
        env.tsconfig({
          strictTemplates: true,
          extendedDiagnostics: {
            defaultCategory: 'does-not-exist',
          },
        });

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toContain(
          'Angular compiler option "extendedDiagnostics.defaultCategory" has an unknown diagnostic category: "does-not-exist".',
        );
        expect(diags[0].messageText).toContain(
          `
Allowed diagnostic categories are:
warning
error
suppress
        `.trim(),
        );
      });
      it('should not error if "extendedDiagnostics.defaultCategory" is set to a known value', () => {
        env.tsconfig({
          strictTemplates: true,
          extendedDiagnostics: {
            defaultCategory: DiagnosticCategoryLabel.Error,
          },
        });

        const diags = env.driveDiagnostics();
        expect(diags).toEqual([]);
      });

      it('should error if "extendedDiagnostics.checks" contains an unknown check', () => {
        env.tsconfig({
          strictTemplates: true,
          extendedDiagnostics: {
            checks: {
              doesNotExist: DiagnosticCategoryLabel.Error,
            },
          },
        });

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toContain(
          'Angular compiler option "extendedDiagnostics.checks" has an unknown check: "doesNotExist".',
        );
      });
      it('should not error if "extendedDiagnostics.checks" contains all known checks', () => {
        env.tsconfig({
          strictTemplates: true,
          extendedDiagnostics: {
            checks: {
              [invalidBananaInBoxFactory.name]: DiagnosticCategoryLabel.Error,
            },
          },
        });

        const diags = env.driveDiagnostics();
        expect(diags).toEqual([]);
      });

      it('should error if "extendedDiagnostics.checks" contains an unknown diagnostic category', () => {
        env.tsconfig({
          strictTemplates: true,
          extendedDiagnostics: {
            checks: {
              [invalidBananaInBoxFactory.name]: 'does-not-exist',
            },
          },
        });

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toContain(
          `Angular compiler option "extendedDiagnostics.checks['${invalidBananaInBoxFactory.name}']" has an unknown diagnostic category: "does-not-exist".`,
        );
        expect(diags[0].messageText).toContain(
          `
Allowed diagnostic categories are:
warning
error
suppress
        `.trim(),
        );
      });
      it('should not error if "extendedDiagnostics.checks" contains all known diagnostic categories', () => {
        env.tsconfig({
          strictTemplates: true,
          extendedDiagnostics: {
            checks: {
              [invalidBananaInBoxFactory.name]: DiagnosticCategoryLabel.Error,
            },
          },
        });

        const diags = env.driveDiagnostics();
        expect(diags).toEqual([]);
      });
    });

    describe('stability', () => {
      beforeEach(() => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'test-cmp',
            template: '{{expr}}'
          })
          export class TestCmp {
            expr = 'string';
          }
        `,
        );
      });

      // This section tests various scenarios which have more complex ts.Program setups and thus
      // exercise edge cases of the template type-checker.
      it('should accept a program with a flat index', () => {
        // This test asserts that flat indices don't have any negative interactions with the
        // generation of template type-checking code in the program.
        env.tsconfig({strictTemplates: true, flatModuleOutFile: 'flat.js'});

        expect(env.driveDiagnostics()).toEqual([]);
      });

      it('should not leave referencedFiles in a tagged state', () => {
        env.enableMultipleCompilations();

        env.driveMain();
        const sf = getSourceFileOrError(env.getTsProgram(), _('/test.ts'));
        expect(sf.referencedFiles.map((ref) => ref.fileName)).toEqual([]);
      });

      it('should allow for complete program reuse during incremental compilations', () => {
        env.enableMultipleCompilations();

        env.write('other.ts', `export const VERSION = 1;`);

        env.driveMain();
        const firstProgram = env.getReuseTsProgram();

        env.write('other.ts', `export const VERSION = 2;`);
        env.driveMain();

        expectCompleteReuse(env.getTsProgram());
        expectCompleteReuse(env.getReuseTsProgram());
      });
    });

    describe('host directives', () => {
      beforeEach(() => {
        env.tsconfig({strictTemplates: true});
      });

      it('should check bindings to host directive inputs', () => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, NgModule, Input} from '@angular/core';

          @Directive()
          class HostDir {
            @Input() input: number;
            @Input() otherInput: string;
          }

          @Directive({
            selector: '[dir]',
            hostDirectives: [{directive: HostDir, inputs: ['input', 'otherInput: alias']}],
            standalone: false,
          })
          class Dir {}

          @Component({
            selector: 'test',
            template: '<div dir [input]="person.name" [alias]="person.age"></div>',
            standalone: false,
          })
          class TestCmp {
            person: {
              name: string;
              age: number;
            };
          }

          @NgModule({
            declarations: [TestCmp, Dir],
          })
          class Module {}
        `,
        );

        const messages = env.driveDiagnostics().map((d) => d.messageText);

        expect(messages).toEqual([
          `Type 'string' is not assignable to type 'number'.`,
          `Type 'number' is not assignable to type 'string'.`,
        ]);
      });

      it('should check bindings to host directive outputs', () => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, NgModule, Output, EventEmitter} from '@angular/core';

          @Directive()
          class HostDir {
            @Output() stringEvent = new EventEmitter<string>();
            @Output() numberEvent = new EventEmitter<number>();
          }

          @Directive({
            selector: '[dir]',
            hostDirectives: [
              {directive: HostDir, outputs: ['stringEvent', 'numberEvent: numberAlias']}
            ],
            standalone: false,
          })
          class Dir {}

          @Component({
            selector: 'test',
            template: \`
              <div
                dir
                (numberAlias)="handleStringEvent($event)"
                (stringEvent)="handleNumberEvent($event)"></div>
            \`,
            standalone: false,
          })
          class TestCmp {
            handleStringEvent(event: string): void {}
            handleNumberEvent(event: number): void {}
          }

          @NgModule({
            declarations: [TestCmp, Dir],
          })
          class Module {}
        `,
        );

        const messages = env.driveDiagnostics().map((d) => d.messageText);

        expect(messages).toEqual([
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
          `Argument of type 'string' is not assignable to parameter of type 'number'.`,
        ]);
      });

      it('should not pick up host directive inputs/outputs that have not been exposed', () => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, NgModule, Input, Output} from '@angular/core';

          @Directive()
          class HostDir {
            @Input() input: number;
            @Output() output: string;
          }

          @Directive({
            selector: '[dir]',
            hostDirectives: [HostDir],
            standalone: false,
          })
          class Dir {}

          @Component({
            selector: 'test',
            template: '<div dir [input]="person.name" (output)="handleStringEvent($event)"></div>',
            standalone: false,
          })
          class TestCmp {
            person: {
              name: string;
            };
            handleStringEvent(event: string): void {}
          }

          @NgModule({
            declarations: [TestCmp, Dir],
          })
          class Module {}
        `,
        );

        const messages = env
          .driveDiagnostics()
          .map((d) => d.messageText as string)
          .sort((a, b) => a.localeCompare(b));

        // These messages are expected to refer to the native
        // typings since the inputs/outputs haven't been exposed.
        expect(messages).toEqual([
          `Argument of type 'Event' is not assignable to parameter of type 'string'.`,
          jasmine.stringMatching(
            /Can't bind to 'input' since it isn't a known property of 'div'\. Find more at .*/,
          ),
        ]);
      });

      it('should check references to host directives', () => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, NgModule, Output, EventEmitter} from '@angular/core';

          @Directive({
            exportAs: 'hostDir',
          })
          class HostDir {}

          @Directive({
            selector: '[dir]',
            hostDirectives: [HostDir],
            standalone: false,
          })
          class Dir {}

          @Component({
            selector: 'test',
            template: '<div dir #hostDir="hostDir">{{ render(hostDir) }}</div>',
            standalone: false,
          })
          class TestCmp {
            render(input: string): string { return input; }
          }

          @NgModule({
            declarations: [TestCmp, Dir],
          })
          class Module {}
        `,
        );

        const messages = env.driveDiagnostics().map((d) => d.messageText);

        expect(messages).toEqual([
          `Argument of type 'HostDir' is not assignable to parameter of type 'string'.`,
        ]);
      });

      it('should check bindings to inherited host directive inputs', () => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, NgModule, Input} from '@angular/core';

          @Directive()
          class HostDirParent {
            @Input() input: number;
            @Input() otherInput: string;
          }

          @Directive()
          class HostDir extends HostDirParent {}

          @Directive({
            selector: '[dir]',
            hostDirectives: [{directive: HostDir, inputs: ['input', 'otherInput: alias']}],
            standalone: false,
          })
          class Dir {}

          @Component({
            selector: 'test',
            template: '<div dir [input]="person.name" [alias]="person.age"></div>',
            standalone: false,
          })
          class TestCmp {
            person: {
              name: string;
              age: number;
            };
          }

          @NgModule({
            declarations: [TestCmp, Dir],
          })
          class Module {}
        `,
        );

        const messages = env.driveDiagnostics().map((d) => d.messageText);

        expect(messages).toEqual([
          `Type 'string' is not assignable to type 'number'.`,
          `Type 'number' is not assignable to type 'string'.`,
        ]);
      });

      it('should check bindings to inherited host directive outputs', () => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, NgModule, Output, EventEmitter} from '@angular/core';

          @Directive()
          class HostDirParent {
            @Output() stringEvent = new EventEmitter<string>();
            @Output() numberEvent = new EventEmitter<number>();
          }

          @Directive()
          class HostDir extends HostDirParent {}

          @Directive({
            selector: '[dir]',
            hostDirectives: [
              {directive: HostDir, outputs: ['stringEvent', 'numberEvent: numberAlias']}
            ],
            standalone: false,
          })
          class Dir {}

          @Component({
            selector: 'test',
            template: \`
              <div
                dir
                (numberAlias)="handleStringEvent($event)"
                (stringEvent)="handleNumberEvent($event)"></div>
            \`,
            standalone: false,
          })
          class TestCmp {
            handleStringEvent(event: string): void {}
            handleNumberEvent(event: number): void {}
          }

          @NgModule({
            declarations: [TestCmp, Dir],
          })
          class Module {}
        `,
        );

        const messages = env.driveDiagnostics().map((d) => d.messageText);

        expect(messages).toEqual([
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
          `Argument of type 'string' is not assignable to parameter of type 'number'.`,
        ]);
      });

      it('should check bindings to aliased host directive inputs', () => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, NgModule, Input} from '@angular/core';

          @Directive()
          class HostDir {
            @Input('ownInputAlias') input: number;
            @Input('ownOtherInputAlias') otherInput: string;
          }

          @Directive({
            selector: '[dir]',
            hostDirectives: [{directive: HostDir, inputs: ['ownInputAlias', 'ownOtherInputAlias: customAlias']}],
            standalone: false,
          })
          class Dir {}

          @Component({
            selector: 'test',
            template: '<div dir [ownInputAlias]="person.name" [customAlias]="person.age"></div>',
            standalone: false,
          })
          class TestCmp {
            person: {
              name: string;
              age: number;
            };
          }

          @NgModule({
            declarations: [TestCmp, Dir],
          })
          class Module {}
        `,
        );

        const messages = env.driveDiagnostics().map((d) => d.messageText);

        expect(messages).toEqual([
          `Type 'string' is not assignable to type 'number'.`,
          `Type 'number' is not assignable to type 'string'.`,
        ]);
      });

      it('should check bindings to aliased host directive outputs', () => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, NgModule, Output, EventEmitter} from '@angular/core';

          @Directive()
          class HostDir {
            @Output('ownStringAlias') stringEvent = new EventEmitter<string>();
            @Output('ownNumberAlias') numberEvent = new EventEmitter<number>();
          }

          @Directive({
            selector: '[dir]',
            hostDirectives: [
              {directive: HostDir, outputs: ['ownStringAlias', 'ownNumberAlias: customNumberAlias']}
            ],
            standalone: false,
          })
          class Dir {}

          @Component({
            selector: 'test',
            template: \`
              <div
                dir
                (customNumberAlias)="handleStringEvent($event)"
                (ownStringAlias)="handleNumberEvent($event)"></div>
            \`,
            standalone: false,
          })
          class TestCmp {
            handleStringEvent(event: string): void {}
            handleNumberEvent(event: number): void {}
          }

          @NgModule({
            declarations: [TestCmp, Dir],
          })
          class Module {}
        `,
        );

        const messages = env.driveDiagnostics().map((d) => d.messageText);

        expect(messages).toEqual([
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
          `Argument of type 'string' is not assignable to parameter of type 'number'.`,
        ]);
      });

      it('generates diagnostic when the library does not export the host directive', () => {
        env.tsconfig(
          {
            strictTemplates: true,
            _enableTemplateTypeChecker: true,
          },
          {
            paths: {'post': ['./dist/post']},
          },
        );

        // export post module and component but not the host directive. This is not valid. We won't
        // be able to import the host directive for template type checking.
        env.write(
          'dist/post/index.d.ts',
          `
            export { PostComponent, PostModule } from './lib/post.component';
          `,
        );

        env.write(
          'dist/post/lib/post.component.d.ts',
          `
            import * as i0 from "@angular/core";
            export declare class HostBindDirective {
                static ɵdir: i0.ɵɵDirectiveDeclaration<HostBindDirective, never, never, {}, {}, never, never, true, never>;
            }
            export declare class PostComponent {
                static ɵcmp: i0.ɵɵComponentDeclaration<PostComponent, "lib-post", never, {}, {}, never, never, false, [{ directive: typeof HostBindDirective; inputs: {}; outputs: {}; }]>;
            }
            export declare class PostModule {
                static ɵmod: i0.ɵɵNgModuleDeclaration<PostModule, [typeof PostComponent], never, [typeof PostComponent]>;
                static ɵinj: i0.ɵɵInjectorDeclaration<PostModule>;
            }
        `,
        );
        env.write(
          'test.ts',
          `
            import {Component} from '@angular/core';
            import {PostModule} from 'post';

            @Component({
              template: '<lib-post />',
              imports: [PostModule],
            })
            export class Main { }
       `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(ts.flattenDiagnosticMessageText(diags[0].messageText, '')).toContain(
          'Unable to import symbol HostBindDirective',
        );
      });

      it('should check bindings to inherited host directive inputs 2', () => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, NgModule, Input} from '@angular/core';

          @Directive()
          class HostDir {
            @Input() input: number;
            @Input() otherInput: string;
          }

          @Directive({
            hostDirectives: [{directive: HostDir, inputs: ['input', 'otherInput: alias']}],
            standalone: false,
          })
          class Parent {}

          @Directive({
            selector: '[dir]',
            standalone: false,
          })
          class Dir extends Parent {}

          @Component({
            selector: 'test',
            template: '<div dir [input]="person.name" [alias]="person.age"></div>',
            standalone: false,
          })
          class TestCmp {
            person: {
              name: string;
              age: number;
            };
          }

          @NgModule({
            declarations: [TestCmp, Dir],
          })
          class Module {}
        `,
        );

        const messages = env.driveDiagnostics().map((d) => d.messageText);

        expect(messages).toEqual([
          `Type 'string' is not assignable to type 'number'.`,
          `Type 'number' is not assignable to type 'string'.`,
        ]);
      });

      it('should check bindings to inherited host directive outputs 2', () => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, NgModule, Output, EventEmitter} from '@angular/core';

          @Directive()
          class HostDir {
            @Output() stringEvent = new EventEmitter<string>();
            @Output() numberEvent = new EventEmitter<number>();
          }

          @Directive({
            hostDirectives: [
              {directive: HostDir, outputs: ['stringEvent', 'numberEvent: numberAlias']}
            ],
            standalone: false,
          })
          class Parent {}

          @Directive({
            selector: '[dir]',
            standalone: false,
          })
          class Dir extends Parent {}

          @Component({
            selector: 'test',
            template: \`
              <div
                dir
                (numberAlias)="handleStringEvent($event)"
                (stringEvent)="handleNumberEvent($event)"></div>
            \`,
            standalone: false,
          })
          class TestCmp {
            handleStringEvent(event: string): void {}
            handleNumberEvent(event: number): void {}
          }

          @NgModule({
            declarations: [TestCmp, Dir],
          })
          class Module {}
        `,
        );

        const messages = env.driveDiagnostics().map((d) => d.messageText);

        expect(messages).toEqual([
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
          `Argument of type 'string' is not assignable to parameter of type 'number'.`,
        ]);
      });

      describe('generic host directive used by hosts that expose different inputs', () => {
        function writeItemsApp(typeParam: string, template: string) {
          env.write(
            'test.ts',
            `
            import {Component, Directive, input, output} from '@angular/core';

            interface Named {
              name: string;
            }

            @Directive()
            export class Items<${typeParam}> {
              readonly items = input<T[]>();
              readonly selected = input<T>();
              readonly picked = output<T>();
            }

            @Component({
              selector: 'output-only',
              template: '',
              hostDirectives: [{directive: Items, outputs: ['picked']}],
            })
            export class OutputOnly {}

            @Component({
              selector: 'with-items',
              template: '',
              hostDirectives: [{directive: Items, inputs: ['items'], outputs: ['picked']}],
            })
            export class WithItems {}

            @Component({
              template: \`${template}\`,
              imports: [OutputOnly, WithItems],
            })
            export class App {
              users: Named[] = [];
              noop() {}
              takesString(value: string) {}
            }
          `,
          );
        }

        const outputOnly = '<output-only (picked)="noop()" />';
        const withItems = '<with-items [items]="users" (picked)="takesString($event)" />';
        const expectedError = `Argument of type 'Named' is not assignable to parameter of type 'string'.`;

        it('should infer the type when the host exposing fewer inputs comes first', () => {
          writeItemsApp('T', outputOnly + withItems);
          const messages = env.driveDiagnostics().map((d) => d.messageText);
          expect(messages).toEqual([expectedError]);
        });

        it('should infer the type when the host exposing more inputs comes first', () => {
          writeItemsApp('T', withItems + outputOnly);
          const messages = env.driveDiagnostics().map((d) => d.messageText);
          expect(messages).toEqual([expectedError]);
        });

        it('should infer the type when the directive needs an inline type constructor', () => {
          writeItemsApp('T extends Named', outputOnly + withItems);
          const messages = env.driveDiagnostics().map((d) => d.messageText);
          expect(messages).toEqual([expectedError]);
        });

        it('should infer the type across files when the host exposing fewer inputs comes first', () => {
          env.write(
            'items.ts',
            `
            import {Component, Directive, input, output} from '@angular/core';

            @Directive()
            export class Items<T> {
              readonly items = input<T[]>();
              readonly selected = input<T>();
              readonly picked = output<T>();
            }

            @Component({
              selector: 'output-only',
              template: '',
              hostDirectives: [{directive: Items, outputs: ['picked']}],
            })
            export class OutputOnly {}

            @Component({
              selector: 'with-items',
              template: '',
              hostDirectives: [{directive: Items, inputs: ['items'], outputs: ['picked']}],
            })
            export class WithItems {}
          `,
          );

          env.write(
            'test.ts',
            `
            import {Component} from '@angular/core';
            import {OutputOnly, WithItems} from './items';

            @Component({
              template: \`${outputOnly + withItems}\`,
              imports: [OutputOnly, WithItems],
            })
            export class App {
              users: {name: string}[] = [];
              noop() {}
              takesString(value: string) {}
            }
          `,
          );

          const messages = env.driveDiagnostics().map((d) => d.messageText);
          expect(messages).toEqual([
            `Argument of type '{ name: string; }' is not assignable to parameter of type 'string'.`,
          ]);
        });
      });
    });

    describe('deferred blocks', () => {
      it('should check bindings inside deferred blocks', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @defer {
                {{does_not_exist_main}}
              } @placeholder {
                {{does_not_exist_placeholder}}
              } @loading {
                {{does_not_exist_loading}}
              } @error {
                {{does_not_exist_error}}
              }
            \`,
          })
          export class Main {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Property 'does_not_exist_main' does not exist on type 'Main'.`,
          `Property 'does_not_exist_placeholder' does not exist on type 'Main'.`,
          `Property 'does_not_exist_loading' does not exist on type 'Main'.`,
          `Property 'does_not_exist_error' does not exist on type 'Main'.`,
        ]);
      });

      it('should check `when` trigger expression', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @defer (when isVisible() || does_not_exist) {Hello}
            \`,
          })
          export class Main {
            isVisible() {
              return true;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Property 'does_not_exist' does not exist on type 'Main'.`,
        ]);
      });

      it('should check `prefetch when` trigger expression', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @defer (on idle; prefetch when isVisible() || does_not_exist) {Hello}
            \`,
          })
          export class Main {
            isVisible() {
              return true;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Property 'does_not_exist' does not exist on type 'Main'.`,
        ]);
      });

      it('should check `hydrate when` trigger expression', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @defer (on idle; hydrate when isVisible() || does_not_exist) {Hello}
            \`,
          })
          export class Main {
            isVisible() {
              return true;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Property 'does_not_exist' does not exist on type 'Main'.`,
        ]);
      });

      it('should check that functions are invoked in `when` trigger', () => {
        env.write(
          'test.ts',
          `
          import {Component, signal} from '@angular/core';

          @Component({
            template: \`@defer (when flag) {Hello}\`,
          })
          export class Main {
            flag = signal(false);
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toContain('always return true');
      });

      it('should check that functions are invoked in `prefetch when` trigger', () => {
        env.write(
          'test.ts',
          `
          import {Component, signal} from '@angular/core';

          @Component({
            template: \`@defer (on idle; prefetch when flag) {Hello}\`,
          })
          export class Main {
            flag = signal(false);
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toContain('always return true');
      });

      it('should check that functions are invoked in `hydrate when` trigger', () => {
        env.write(
          'test.ts',
          `
          import {Component, signal} from '@angular/core';

          @Component({
            template: \`@defer (hydrate when flag) {Hello}\`,
          })
          export class Main {
            flag = signal(false);
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toContain('always return true');
      });

      it('should report if a deferred trigger reference does not exist', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @defer (on viewport(does_not_exist)) {Hello}
            \`,
          })
          export class Main {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(ts.flattenDiagnosticMessageText(diags[0].messageText, '')).toContain(
          'Trigger cannot find reference "does_not_exist".',
        );
      });

      it('should report if a deferred trigger reference is in a different embedded view', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @defer (on viewport(trigger)) {Hello}

              <ng-template>
                <button #trigger></button>
              </ng-template>
            \`,
          })
          export class Main {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(ts.flattenDiagnosticMessageText(diags[0].messageText, '')).toContain(
          'Trigger cannot find reference "trigger".',
        );
      });

      it('should check the options of the `viewport` trigger', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @defer (on viewport({trigger: target, rootMargin: '10px', scrollMargin: '20px', doesNotExist: true})) {
                Content
              }

              <div #target></div>
            \`,
          })
          export class Main {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Object literal may only specify known properties, and '"doesNotExist"' does not exist in type 'IntersectionObserverInit'.`,
        );
      });
    });

    describe('conditional blocks', () => {
      it('should check bindings inside if blocks', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @if (expr) {
                {{does_not_exist_main}}
              } @else if (expr1) {
                {{does_not_exist_one}}
              } @else if (expr2) {
                {{does_not_exist_two}}
              } @else {
                {{does_not_exist_else}}
              }
            \`,
          })
          export class Main {
            expr = false;
            expr1 = false;
            expr2 = false;
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Property 'does_not_exist_main' does not exist on type 'Main'.`,
          `Property 'does_not_exist_one' does not exist on type 'Main'.`,
          `Property 'does_not_exist_two' does not exist on type 'Main'.`,
          `Property 'does_not_exist_else' does not exist on type 'Main'.`,
        ]);
      });

      it('should check bindings of if block expressions', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @if (does_not_exist_main) {
                main
              } @else if (does_not_exist_one) {
                one
              } @else if (does_not_exist_two) {
                two
              }
            \`,
          })
          export class Main {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Property 'does_not_exist_main' does not exist on type 'Main'.`,
          `Property 'does_not_exist_one' does not exist on type 'Main'.`,
          `Property 'does_not_exist_two' does not exist on type 'Main'.`,
        ]);
      });

      it('should check aliased if block expression', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`@if (value === 1; as alias) {
              {{acceptsNumber(alias)}}
            }\`,
          })
          export class Main {
            value = 1;

            acceptsNumber(value: number) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'boolean' is not assignable to parameter of type 'number'.`,
        ]);
      });

      it('should narrow the type of the if alias', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`@if (value; as alias) {
              {{acceptsNumber(alias)}}
            }\`,
          })
          export class Main {
            value: 'one' | 0 = 0;

            acceptsNumber(value: number) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'string' is not assignable to parameter of type 'number'.`,
        ]);
      });

      it('should narrow the type of the if alias used in a listener', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`@if (value; as alias) {
              <button (click)="acceptsNumber(alias)"></button>
            }\`,
          })
          export class Main {
            value: 'one' | 0 = 0;

            acceptsNumber(value: number) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'string' is not assignable to parameter of type 'number'.`,
        ]);
      });

      it('should narrow types inside the expression, even if aliased', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';
          @Component({
            template: \`@if (value; as alias) {
              {{ value.length }}
            }\`,
          })
          export class Main {
            value!: string|undefined;
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should narrow signal reads when aliased', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';
          @Component({
            template: \`@if (value(); as alias) {
              {{ alias.length }}
            }\`,
          })
          export class Main {
            value!: () => string|undefined;
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should not expose the aliased expression outside of the current block', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @if (value === 0; as alias) {
                main block
              } @else {
                {{alias}}
              }
            \`,
          })
          export class Main {
            value = 1;
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Property 'alias' does not exist on type 'Main'.`,
        ]);
      });

      it('should expose alias to nested if blocks', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @if (value === 1; as alias) {
                @if (alias) {
                  {{acceptsNumber(alias)}}
                }
              }
            \`,
          })
          export class Main {
            value = 1;

            acceptsNumber(value: number) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'boolean' is not assignable to parameter of type 'number'.`,
        ]);
      });

      it('should narrow the type inside if blocks', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @if (expr === 1) {
                main block
              } @else {
                {{acceptsNumber(expr)}}
              }
            \`,
          })
          export class Main {
            expr: 'hello' | 1 = 'hello';

            acceptsNumber(value: number) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'string' is not assignable to parameter of type 'number'.`,
        ]);
      });

      it('should narrow the type in listeners inside if blocks', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @if (expr === 'hello') {
                <button (click)="acceptsNumber(expr)"></button>
              }
            \`,
          })
          export class Main {
            expr: 'hello' | 1 = 'hello';

            acceptsNumber(value: number) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'string' is not assignable to parameter of type 'number'.`,
        ]);
      });

      it('should narrow the type in listeners inside else if blocks', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @if (expr === 1) {
                One
              } @else if (expr === 'hello') {
                <button (click)="acceptsNumber(expr)"></button>
              }
            \`,
          })
          export class Main {
            expr: 'hello' | 1 | 2 = 'hello';

            acceptsNumber(value: number) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'string' is not assignable to parameter of type 'number'.`,
        ]);
      });

      it('should narrow the type in listeners inside else blocks', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @if (expr === 1) {
                One
              } @else if (expr === 2) {
                Two
              } @else {
                <button (click)="acceptsNumber(expr)"></button>
              }
            \`,
          })
          export class Main {
            expr: 'hello' | 1 | 2 = 'hello';

            acceptsNumber(value: number) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'string' is not assignable to parameter of type 'number'.`,
        ]);
      });

      it('should produce a single diagnostic for an invalid expression of an if block containing a event listener', () => {
        env.write(
          'test.ts',
          `
           import {Component} from '@angular/core';

           @Component({
             template: \`
               @if (does_not_exist) {
                 <button (click)="test()"></button>
               }
             \`,
            })
           export class Main {
             test() {}
           }
         `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Property 'does_not_exist' does not exist on type 'Main'.`,
        ]);
      });

      it('should check bindings inside switch blocks', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @switch (expr) {
                @case (1) {
                  {{does_not_exist_one}}
                }
                @case (2) {
                  {{does_not_exist_two}}
                }
                @default {
                  {{does_not_exist_default}}
                }
              }
            \`,
          })
          export class Main {
            expr: any;
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Property 'does_not_exist_one' does not exist on type 'Main'.`,
          `Property 'does_not_exist_two' does not exist on type 'Main'.`,
          `Property 'does_not_exist_default' does not exist on type 'Main'.`,
        ]);
      });

      it('should check expressions of switch blocks', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @switch (does_not_exist_main) {
                @case (does_not_exist_case) {
                  One
                }
              }
            \`,
          })
          export class Main {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Property 'does_not_exist_main' does not exist on type 'Main'.`,
          `Property 'does_not_exist_case' does not exist on type 'Main'.`,
        ]);
      });

      it('should only produce one diagnostic if the switch expression has an error', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @switch (does_not_exist_main) {
                @case (1) {
                  One
                }

                @case (2) {
                  Two
                }
              }
            \`,
          })
          export class Main {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Property 'does_not_exist_main' does not exist on type 'Main'.`,
        ]);
      });

      it('should only produce one diagnostic if the case expression has an error and it contains an event listener', () => {
        env.write(
          'test.ts',
          `
              import {Component} from '@angular/core';

              @Component({
                template: \`
                  @switch (value) {
                    @case (does_not_exist) {
                      <button (click)="test()"></button>
                    }

                    @default {
                      <button (click)="test()"></button>
                    }
                  }
                \`,
              })
              export class Main {
                value = 'zero';
                test() {}
              }
            `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Property 'does_not_exist' does not exist on type 'Main'.`,
        ]);
      });

      it('should check a switch block that only has a default case', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @switch (expr) {
                @default {
                  {{acceptsNumber(expr)}}
                }
              }
            \`,
          })
          export class Main {
            expr: 'hello' | 1 = 'hello';

            acceptsNumber(value: number) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'string | number' is not assignable to parameter of type 'number'.  Type 'string' is not assignable to type 'number'.`,
        ]);
      });

      it('should narrow the type inside switch cases', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @switch (expr) {
                @case (1) {
                  One
                }
                @default {
                  {{acceptsNumber(expr)}}
                }
              }
            \`,
          })
          export class Main {
            expr: 'hello' | 1 = 'hello';

            acceptsNumber(value: number) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'string' is not assignable to parameter of type 'number'.`,
        ]);
      });

      it('should narrow the switch type based on a field', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          export interface Base {
            type: 'foo' | 'bar'
          }

          export interface Foo extends Base {
            type: 'foo';
            foo: string;
          }

          export interface Bar extends Base {
            type: 'bar';
            bar: number;
          }

          @Component({
            template: \`
              @switch (value.type) {
                @case ('foo') {
                  {{ acceptsNumber(value.foo) }}
                }
              }
            \`,
          })
          export class Main {
            value: Foo | Bar = { type: 'foo', foo: 'foo' };

            acceptsNumber(value: number) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'string' is not assignable to parameter of type 'number'.`,
        ]);
      });

      it('should produce a diagnostic if @switch and @case have different types', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @switch (expr) {
                @case (1) {
                  {{expr}}
                }
              }
            \`,
          })
          export class Main {
            expr = true;
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Type 'number' is not comparable to type 'boolean'.`,
        ]);
      });

      it('should narrow the type in listener inside switch cases with expressions', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';
          @Component({
            template: \`
              @switch (expr) {
                @case ('hello') {
                  <button (click)="acceptsNumber(expr)"></button>
                }
              }
            \`,
          })
          export class Main {
            expr: 'hello' | 1 = 'hello';
            acceptsNumber(value: number) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'string' is not assignable to parameter of type 'number'.`,
        ]);
      });

      it('should narrow the type in listener inside switch default case', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';
          @Component({
            template: \`
              @switch (expr) {
                @case (1) {
                  One
                }
                @case (2) {
                  Two
                }
                @default {
                  <button (click)="acceptsNumber(expr)"></button>
                }
              }
            \`,
          })
          export class Main {
            expr: 1 | 2 | 'hello' = 'hello';
            acceptsNumber(value: number) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'string' is not assignable to parameter of type 'number'.`,
        ]);
      });

      it('should narrow the type of the `@else if` alias', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @if (typeof value === 'number') {
                {{acceptsNumber(value)}}
              } @else if (typeof value === 'string'; as alias) {
                {{acceptsNumber(alias)}}
              }
            \`,
          })
          export class Main {
            value: string | number;

            acceptsNumber(value: number) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Argument of type 'boolean' is not assignable to parameter of type 'number'.`,
        );
      });

      it('should handle same alias name for `@if` and `@else if`', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @if (value; as alias) {
                {{acceptsNumber(value)}}
              } @else if (value; as alias) {
                {{acceptsBoolean(alias)}}
              }
            \`,
          })
          export class Main {
            value: boolean | string;

            acceptsNumber(value: number) {
              return value;
            }

            acceptsBoolean(value: boolean) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'string | true' is not assignable to parameter of type 'number'.  Type 'string' is not assignable to type 'number'.`,
          `Argument of type 'string | true' is not assignable to parameter of type 'boolean'.  Type 'string' is not assignable to type 'boolean'.`,
        ]);
      });
    });

    describe('for loop blocks', () => {
      beforeEach(() => {
        // `strictTemplates: true` is necessary so content inside `ng-template` is checked.
        env.tsconfig({strictTemplates: true});
      });

      it('should check bindings inside of for loop blocks', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @for (item of items; track item) {
                {{does_not_exist_main}}
              } @empty {
                {{does_not_exist_empty}}
              }
            \`,
          })
          export class Main {
            items = [];
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Property 'does_not_exist_main' does not exist on type 'Main'.`,
          `Property 'does_not_exist_empty' does not exist on type 'Main'.`,
        ]);
      });

      it('should check the expression of a for loop block', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: '@for (item of does_not_exist; track item) {hello}',
          })
          export class Main {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Property 'does_not_exist' does not exist on type 'Main'.`,
        ]);
      });

      it('should check the type of the item of a for loop block', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: '@for (item of items; track item) { {{acceptsString(item)}} }',
          })
          export class Main {
            items = [1, 2, 3];

            acceptsString(value: string) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        ]);
      });

      it('should check the type of implicit variables for loop block', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @for (item of items; track item) {
                {{acceptsString($index)}}
                {{acceptsString($first)}}
                {{acceptsString($last)}}
                {{acceptsString($even)}}
                {{acceptsString($odd)}}
                {{acceptsString($count)}}
              }
            \`,
          })
          export class Main {
            items = [];

            acceptsString(value: string) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
          `Argument of type 'boolean' is not assignable to parameter of type 'string'.`,
          `Argument of type 'boolean' is not assignable to parameter of type 'string'.`,
          `Argument of type 'boolean' is not assignable to parameter of type 'string'.`,
          `Argument of type 'boolean' is not assignable to parameter of type 'string'.`,
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        ]);
      });

      it('should check the type of aliased implicit variables for loop block', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @for (item of items; track item; let i = $index, f = $first, l = $last, e = $even, o = $odd, c = $count) {
                {{acceptsString(i)}}
                {{acceptsString(f)}}
                {{acceptsString(l)}}
                {{acceptsString(e)}}
                {{acceptsString(o)}}
                {{acceptsString(c)}}
              }
            \`,
          })
          export class Main {
            items = [];

            acceptsString(value: string) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
          `Argument of type 'boolean' is not assignable to parameter of type 'string'.`,
          `Argument of type 'boolean' is not assignable to parameter of type 'string'.`,
          `Argument of type 'boolean' is not assignable to parameter of type 'string'.`,
          `Argument of type 'boolean' is not assignable to parameter of type 'string'.`,
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        ]);
      });

      it('should not expose variables from the main block to the empty block', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @for (item of items; track item) {
                Hello
              } @empty {
                {{item}} {{$index}}
              }
            \`,
          })
          export class Main {
            items = [];
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Property 'item' does not exist on type 'Main'. Did you mean 'items'?`,
          `Property '$index' does not exist on type 'Main'.`,
        ]);
      });

      it('should continue exposing implicit loop variables under their old names when they are aliased', () => {
        env.write(
          'test.ts',
          `
            import {Component} from '@angular/core';

            @Component({
              template: '@for (item of items; track item; let alias = $index) { {{acceptsString($index)}} }',
            })
            export class Main {
              items = [];
              acceptsString(str: string) {}
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        ]);
      });

      it('should not be able to write to loop template variables', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @for (item of items; track item) {
                <button (click)="$index = 1"></button>
              }
            \`,
          })
          export class Main {
            items = [];
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Cannot use variable '$index' as the left-hand side of an assignment expression. Template variables are read-only.`,
        ]);
      });

      it('should not be able to write to loop template variables in a two-way binding', () => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, Input, Output, EventEmitter} from '@angular/core';

          @Directive({selector: '[twoWayDir]'})
          export class TwoWayDir {
            @Input() value: number = 0;
            @Output() valueChange: EventEmitter<number> = new EventEmitter();
          }

          @Component({
            template: \`
              @for (item of items; track item) {
                <button twoWayDir [(value)]="$index"></button>
              }
            \`,
            imports: [TwoWayDir]
          })
          export class Main {
            items = [];
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Cannot use a non-signal variable '$index' in a two-way binding expression. Template variables are read-only.`,
        ]);
      });

      it('should allow writes to signal-based template variables in two-way bindings', () => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, Input, Output, EventEmitter, signal} from '@angular/core';

          @Directive({selector: '[twoWayDir]'})
          export class TwoWayDir {
            @Input() value: number = 0;
            @Output() valueChange: EventEmitter<number> = new EventEmitter();
          }

          @Component({
            template: \`
              @for (current of signals; track current) {
                <button twoWayDir [(value)]="current"></button>
              }
            \`,
            imports: [TwoWayDir]
          })
          export class Main {
            signals = [signal(1)];
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags).toEqual([]);
      });

      it('should check the track expression of a for loop block', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: '@for (item of items; track does_not_exist) {}',
          })
          export class Main {
            items = [];
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Property 'does_not_exist' does not exist on type 'Main'.`,
        ]);
      });

      it('should check the item in the tracking expression', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: '@for (item of items; track trackingFn(item)) {}',
          })
          export class Main {
            items = [1, 2, 3];

            trackingFn(value: string) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        ]);
      });

      it('should check $index in the tracking expression', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: '@for (item of items; track trackingFn($index)) {}',
          })
          export class Main {
            items = [];

            trackingFn(value: string) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        ]);
      });

      it('should check an aliased $index in the tracking expression', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: '@for (item of items; let i = $index; track trackingFn(i)) {}',
          })
          export class Main {
            items = [];

            trackingFn(value: string) {
              return value;
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        ]);
      });

      it('should not allow usages of loop context variables inside the tracking expression', () => {
        env.write(
          '/test.ts',
          `
          import { Component } from '@angular/core';

          @Component({
            selector: 'test-cmp',
            template: '@for (item of items; track $index + $count) {}',
          })
          export class TestCmp {
            items = [];
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Cannot access '$count' inside of a track expression. Only 'item', '$index' and ` +
            `properties on the containing component are available to this expression.`,
        ]);
      });

      it('should not allow usages of aliased loop context variables inside the tracking expression', () => {
        env.write(
          '/test.ts',
          `
              import { Component } from '@angular/core';

              @Component({
                selector: 'test-cmp',
                template: '@for (item of items; let c = $count; track $index + c) {}',
              })
              export class TestCmp {
                items = [];
              }
            `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Cannot access 'c' inside of a track expression. Only 'item', '$index' and ` +
            `properties on the containing component are available to this expression.`,
        ]);
      });

      it('should not allow usages of local references within the same template inside the tracking expression', () => {
        env.write(
          '/test.ts',
          `
            import { Component } from '@angular/core';

            @Component({
              selector: 'test-cmp',
              template: \`
                <input #ref/>
                @for (item of items; track $index + ref.value) {}
              \`,
            })
            export class TestCmp {
              items = [];
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Cannot access 'ref' inside of a track expression. Only 'item', '$index' and ` +
            `properties on the containing component are available to this expression.`,
        ]);
      });

      it('should not allow usages of local references outside of the template in the tracking expression', () => {
        env.write(
          '/test.ts',
          `
            import { Component } from '@angular/core';

            @Component({
              selector: 'test-cmp',
              template: \`
                <input #ref/>

                <ng-template>
                  @for (item of items; track $index + ref.value) {}
                </ng-template>
              \`,
            })
            export class TestCmp {
              items = [];
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Cannot access 'ref' inside of a track expression. Only 'item', '$index' and ` +
            `properties on the containing component are available to this expression.`,
        ]);
      });

      it('should not allow usages of parent template variables inside the tracking expression', () => {
        env.write(
          '/test.ts',
          `
            import { Component } from '@angular/core';

            @Component({
              selector: 'test-cmp',
              template: \`
                <ng-template let-foo>
                  @for (item of items; track $index + foo.value) {}
                </ng-template>
              \`,
            })
            export class TestCmp {
              items: {value: number}[] = [];
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Cannot access 'foo' inside of a track expression. Only 'item', '$index' and ` +
            `properties on the containing component are available to this expression.`,
        ]);
      });

      it('should not allow usages of parent loop variables inside the tracking expression', () => {
        env.write(
          '/test.ts',
          `
          import { Component } from '@angular/core';

          @Component({
            selector: 'test-cmp',
            template: \`
              @for (parent of items; track $index) {
                @for (item of parent.items; track parent) {}
              }
            \`,
          })
          export class TestCmp {
            items: {items: any[]}[] = [];
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Cannot access 'parent' inside of a track expression. Only 'item', '$index' and ` +
            `properties on the containing component are available to this expression.`,
        ]);
      });

      it('should not allow usages of aliased `if` block variables inside the tracking expression', () => {
        env.write(
          '/test.ts',
          `
            import { Component } from '@angular/core';

            @Component({
              selector: 'test-cmp',
              template: \`
                @if (expr; as alias) {
                  @for (item of items; track $index + alias) {}
                }
              \`,
            })
            export class TestCmp {
              expr = 1;
              items = [];
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Cannot access 'alias' inside of a track expression. Only 'item', '$index' and ` +
            `properties on the containing component are available to this expression.`,
        ]);
      });

      it('should not allow usages of pipes inside the tracking expression', () => {
        env.write(
          '/test.ts',
          `
          import { Component, Pipe } from '@angular/core';

          @Pipe({name: 'test'})
          export class TestPipe {
            transform(value: any) {
              return value;
            }
          }

          @Component({
            selector: 'test-cmp',
            imports: [TestPipe],
            template: '@for (item of items; track item | test) {}',
          })
          export class TestCmp {
            items = [];
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toContain('Cannot use pipes in track expressions');
      });

      it('should allow nullable values in loop expression', () => {
        env.write(
          'test.ts',
          `
          import {Component, Pipe} from '@angular/core';

          @Pipe({name: 'fakeAsync'})
          export class FakeAsyncPipe {
            transform<T>(value: Iterable<T>): Iterable<T> | null | undefined {
              return null;
            }
          }

          @Component({
            template: \`
              @for (item of items | fakeAsync; track item) {
                {{item}}
              }
            \`,
            imports: [FakeAsyncPipe]
          })
          export class Main {
            items = [];
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([]);
      });

      it('should enforce that the loop expression is iterable', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @for (item of items; track item) {
                {{item}}
              }
            \`,
          })
          export class Main {
            items = 123;
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Type 'number' must have a '[Symbol.iterator]()' method that returns an iterator.`,
        ]);
      });

      it('should report diagnostics within sub-expressions of compound @for loop expressions', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @for (item of items && does_not_exist; track item) {
                {{item}}
              }
            \`,
          })
          export class Main {
            items = [1, 2, 3];
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          "Property 'does_not_exist' does not exist on type 'Main'.",
        ]);
      });

      it('should report diagnostics on invalid arguments in compound @for loop expressions', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @for (item of items && items.slice('not_a_number'); track item) {
                {{item}}
              }
            \`,
          })
          export class Main {
            items = [1, 2, 3];
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          "Argument of type 'string' is not assignable to parameter of type 'number'.",
        ]);
      });

      it('should report diagnostics on ternary expressions in @for loop expressions', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @for (item of condition ? not_found : items; track item) {
                {{item}}
              }
            \`,
          })
          export class Main {
            condition = true;
            items = [1, 2, 3];
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          "Property 'not_found' does not exist on type 'Main'.",
        ]);
      });

      it('should report diagnostics on nested property reads in @for loop expressions', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @for (item of nested.does_not_exist; track item) {
                {{item}}
              }
            \`,
          })
          export class Main {
            nested = {a: 1};
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          "Property 'does_not_exist' does not exist on type '{ a: number; }'.",
        ]);
      });

      it('should report diagnostics when calling functions with invalid arguments in @for loop expressions', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @for (item of getItems('invalid'); track item) {
                {{item}}
              }
            \`,
          })
          export class Main {
            getItems(count: number): string[] {
              return [];
            }
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          "Argument of type 'string' is not assignable to parameter of type 'number'.",
        ]);
      });

      it('should report diagnostics when iterating over an un-narrowed async pipe result with empty array fallback', () => {
        env.write(
          'test.ts',
          `
          import {Component, Pipe} from '@angular/core';

          interface Subscribable<T> {
            subscribe(observer: any): any;
          }

          @Pipe({name: 'async'})
          export class AsyncPipe {
            transform<T>(value: Subscribable<T> | Promise<T> | null | undefined): T | null {
              return null;
            }
          }

          @Component({
            template: \`
              @for (a of (x | async) || []; track a) {
                {{a}}
              }
            \`,
            imports: [AsyncPipe],
          })
          export class Main {
            x: any;
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Type '{}' must have a '[Symbol.iterator]()' method that returns an iterator.`,
        ]);
      });

      it('should not report diagnostics when iterating over a typed async pipe result with empty array fallback', () => {
        env.write(
          'test.ts',
          `
          import {Component, Pipe} from '@angular/core';

          interface Subscribable<T> {
            subscribe(observer: any): any;
          }

          @Pipe({name: 'async'})
          export class AsyncPipe {
            transform<T>(value: Subscribable<T> | Promise<T> | null | undefined): T | null {
              return null;
            }
          }

          @Component({
            template: \`
              @for (a of (x | async) || []; track a) {
                {{a}}
              }
            \`,
            imports: [AsyncPipe],
          })
          export class Main {
            x!: Subscribable<number[]>;
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([]);
      });

      it('should check for loop variables with the same name as built-in globals', () => {
        // strictTemplates are necessary so the event listener is checked.
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
          import {Component, Directive, Input} from '@angular/core';

          @Directive({
            selector: '[dir]'
          })
          export class Dir {
            @Input('dir') value!: string;
          }

          @Component({
            imports: [Dir],
            template: \`
              @for (document of documents; track document) {
                <button [dir]="document" (click)="$event.stopPropagation()"></button>
              }
            \`,
          })
          export class Main {
            documents = [1, 2, 3];
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Type 'number' is not assignable to type 'string'.`,
        ]);
      });

      it('should type check a @for loop without a `track` expression', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @for (item of items) {
                {{does_not_exist}}
              }
            \`,
          })
          export class Main {
            items = [];
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '')).sort()).toEqual(
          [
            `@for loop must have a "track" expression`,
            `Property 'does_not_exist' does not exist on type 'Main'.`,
          ],
        );
      });
    });

    describe('control flow content projection diagnostics', () => {
      it('should report when an @if block prevents an element from being projected', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content/> <ng-content select="bar, [foo]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @if (true) {
                  <div foo></div>
                  breaks projection
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env
          .driveDiagnostics()
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''));
        expect(diags.length).toBe(1);
        expect(diags[0]).toContain(
          `Node matches the "bar, [foo]" slot of the "Comp" component, but will ` +
            `not be projected into the specific slot because the surrounding @if has more than one node at its root.`,
        );
      });

      it('should suggest ngProjectAs in the error message for targeted slots', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content select="[foo]"/> <ng-content/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @if (true) {
                  <div foo></div>
                  <span>other content</span>
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env
          .driveDiagnostics()
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''));
        expect(diags.length).toBe(1);
        expect(diags[0]).toContain(`ngProjectAs="[foo]"`);
        expect(diags[0]).toContain(`all nodes in the block should be projected into the same slot`);
        expect(diags[0]).toContain(`nodes in the block target different slots`);
      });

      it('should report when an @if block prevents a template from being projected', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content/> <ng-content select="bar, [foo]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @if (true) {
                  <ng-template foo></ng-template>
                  breaks projection
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env
          .driveDiagnostics()
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''));
        expect(diags.length).toBe(1);
        expect(diags[0]).toContain(
          `Node matches the "bar, [foo]" slot of the "Comp" component, but will ` +
            `not be projected into the specific slot because the surrounding @if has more than one node at its root.`,
        );
      });

      it('should report when an @else block prevents content projection', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content select="[foo]"/> <ng-content select="[bar]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @if (expr) {
                  <div foo></div>
                } @else {
                  <div bar></div>
                  breaks projection
                }
              </comp>
            \`,
          })
          class TestCmp {
            expr = 0;
          }
        `,
        );

        const diags = env
          .driveDiagnostics()
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''));
        expect(diags.length).toBe(1);
        expect(diags[0]).toContain(
          `Node matches the "[bar]" slot of the "Comp" component, but will ` +
            `not be projected into the specific slot because the surrounding @else has more than one node at its root.`,
        );
      });

      it('should report when an @else if block prevents content projection', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content select="[foo]"/> <ng-content select="[bar]"/> <ng-content select="[baz]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @if (expr === 1) {
                  <div foo></div>
                } @else if (expr === 2) {
                  <div bar></div>
                  breaks projection
                } @else {
                  <div baz></div>
                }
              </comp>
            \`,
          })
          class TestCmp {
            expr = 0;
          }
        `,
        );

        const diags = env
          .driveDiagnostics()
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''));
        expect(diags.length).toBe(1);
        expect(diags[0]).toContain(
          `Node matches the "[bar]" slot of the "Comp" component, but will ` +
            `not be projected into the specific slot because the surrounding @else if has more than one node at its root.`,
        );
      });

      it('should report when an @for block prevents content from being projected', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content/> <ng-content select="bar, [foo]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @for (i of [1, 2, 3]; track i) {
                  <div foo></div>
                  breaks projection
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env
          .driveDiagnostics()
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''));
        expect(diags.length).toBe(1);
        expect(diags[0]).toContain(
          `Node matches the "bar, [foo]" slot of the "Comp" component, but will ` +
            `not be projected into the specific slot because the surrounding @for has more than one node at its root.`,
        );
      });

      it('should report when an @empty block prevents content from being projected', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content/> <ng-content select="bar, [foo]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @for (i of [1, 2, 3]; track i) {

                } @empty {
                  <div foo></div>
                  breaks projection
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env
          .driveDiagnostics()
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''));
        expect(diags.length).toBe(1);
        expect(diags[0]).toContain(
          `Node matches the "bar, [foo]" slot of the "Comp" component, but will ` +
            `not be projected into the specific slot because the surrounding @empty has more than one node at its root.`,
        );
      });

      it('should report nodes that are targeting different slots but cannot be projected', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content select="[foo]"/> <ng-content select="[bar]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @if (true) {
                  <div foo></div>
                  <div bar></div>
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env
          .driveDiagnostics()
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''));
        expect(diags.length).toBe(2);
        expect(diags[0]).toContain(
          `Node matches the "[foo]" slot of the "Comp" component, but will not be projected`,
        );
        expect(diags[1]).toContain(
          `Node matches the "[bar]" slot of the "Comp" component, but will not be projected`,
        );
      });

      it('should report nodes that are targeting the same slot but cannot be projected', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content select="[foo]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @if (true) {
                  <div foo></div>
                  <span foo></span>
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env
          .driveDiagnostics()
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''));
        expect(diags.length).toBe(2);
        expect(diags[0]).toContain(
          `Node matches the "[foo]" slot of the "Comp" component, but will not be projected`,
        );
        expect(diags[1]).toContain(
          `Node matches the "[foo]" slot of the "Comp" component, but will not be projected`,
        );
      });

      it('should report when preserveWhitespaces may affect content projection', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content select="[foo]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            preserveWhitespaces: true,
            template: \`
              <comp>
                @if (true) {
                  <div foo></div>
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env
          .driveDiagnostics()
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''));
        expect(diags.length).toBe(1);
        expect(diags[0]).toContain(`Node matches the "[foo]" slot of the "Comp" component`);
        expect(diags[0]).toContain(
          `Note: the host component has \`preserveWhitespaces: true\` which may cause ` +
            `whitespace to affect content projection.`,
        );
      });

      it('should not report when there is only one root node', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content select="[foo]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @if (true) {
                  <div foo></div>
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should not report when there are comments at the root of the control flow node', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content select="[foo]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @if (true) {
                  <!-- before -->
                  <div foo></div>
                  <!-- after -->
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should not report when there are @let declarations at the root of the control flow node', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content/> <ng-content select="[foo]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @if (true) {
                  @let value = 1;
                  <div foo>{{value}}</div>
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should report when there are @let declarations and multiple nodes at the root of the control flow node', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content/> <ng-content select="[foo]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @if (true) {
                  @let value = 1;
                  <div foo>{{value}}</div>
                  breaks projection
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env
          .driveDiagnostics()
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''));
        expect(diags.length).toBe(1);
        expect(diags[0]).toContain(
          `Node matches the "[foo]" slot of the "Comp" component, but will ` +
            `not be projected into the specific slot because the surrounding @if has more than one node at its root.`,
        );
      });

      it('should not report when the component only has a catch-all slot', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @if (true) {
                  <div foo></div>
                  breaks projection
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should allow the content projection diagnostic to be disabled individually', () => {
        env.tsconfig({
          strictTemplates: true,
          extendedDiagnostics: {
            checks: {
              controlFlowPreventingContentProjection: DiagnosticCategoryLabel.Suppress,
            },
          },
        });
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content/> <ng-content select="bar, [foo]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @if (true) {
                  <div foo></div>
                  breaks projection
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should allow the content projection diagnostic to be disabled via `defaultCategory`', () => {
        env.tsconfig({
          strictTemplates: true,
          extendedDiagnostics: {
            defaultCategory: DiagnosticCategoryLabel.Suppress,
          },
        });
        env.write(
          'test.ts',
          `
              import {Component} from '@angular/core';

              @Component({
                selector: 'comp',
                template: '<ng-content/> <ng-content select="bar, [foo]"/>',
              })
              class Comp {}

              @Component({
                imports: [Comp],
                template: \`
                  <comp>
                    @if (true) {
                      <div foo></div>
                      breaks projection
                    }
                  </comp>
                \`,
              })
              class TestCmp {}
            `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should report when an @case block prevents an element from being projected', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content/> <ng-content select="bar, [foo]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @switch (expr) {
                  @case (1) {
                    <div foo></div>
                    breaks projection
                  }
                }
              </comp>
            \`,
          })
          class TestCmp {
            expr = 1;
          }
        `,
        );

        const diags = env
          .driveDiagnostics()
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''));
        expect(diags.length).toBe(1);
        expect(diags[0]).toContain(
          `Node matches the "bar, [foo]" slot of the "Comp" component, but will ` +
            `not be projected into the specific slot because the surrounding @case has more than one node at its root.`,
        );
      });

      it('should report when an @default block prevents an element from being projected', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content select="[foo]"/> <ng-content select="[bar]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @switch (expr) {
                  @case (1) {
                    <div foo></div>
                  }
                  @default {
                    <div bar></div>
                    breaks projection
                  }
                }
              </comp>
            \`,
          })
          class TestCmp {
            expr = 2;
          }
        `,
        );

        const diags = env
          .driveDiagnostics()
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''));
        expect(diags.length).toBe(1);
        expect(diags[0]).toContain(
          `Node matches the "[bar]" slot of the "Comp" component, but will ` +
            `not be projected into the specific slot because the surrounding @default has more than one node at its root.`,
        );
      });

      it('should report when an @boundary block prevents an element from being projected', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content/> <ng-content select="bar, [foo]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @boundary {
                  <div foo></div>
                  breaks projection
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env
          .driveDiagnostics()
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''));
        expect(diags.length).toBe(1);
        expect(diags[0]).toContain(
          `Node matches the "bar, [foo]" slot of the "Comp" component, but will ` +
            `not be projected into the specific slot because the surrounding @boundary has more than one node at its root.`,
        );
      });

      it('should not report when an @boundary block has only one root node', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content/> <ng-content select="bar, [foo]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @boundary {
                  <div foo></div>
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should not report when an @boundary block with one root node has an @error block', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content/> <ng-content select="bar, [foo]"/>',
          })
          class Comp {}

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @boundary {
                  <div foo></div>
                } @error {
                  <div foo></div>
                  fallback
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should report when the component being projected into is declared in another file', () => {
        env.write(
          'comp.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            template: '<ng-content/> <ng-content select="bar, [foo]"/>',
          })
          export class Comp {}
        `,
        );
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';
          import {Comp} from './comp';

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @if (true) {
                  <div foo></div>
                  breaks projection
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env
          .driveDiagnostics()
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''));
        expect(diags.length).toBe(1);
        expect(diags[0]).toContain(
          `Node matches the "bar, [foo]" slot of the "Comp" component, but will ` +
            `not be projected into the specific slot because the surrounding @if has more than one node at its root.`,
        );
      });

      it('should report when the component being projected into has an external template', () => {
        env.write('comp.html', '<ng-content/> <ng-content select="bar, [foo]"/>');
        env.write(
          'comp.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            selector: 'comp',
            templateUrl: './comp.html',
          })
          export class Comp {}
        `,
        );
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';
          import {Comp} from './comp';

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @if (true) {
                  <div foo></div>
                  breaks projection
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env
          .driveDiagnostics()
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''));
        expect(diags.length).toBe(1);
        expect(diags[0]).toContain(
          `Node matches the "bar, [foo]" slot of the "Comp" component, but will ` +
            `not be projected into the specific slot because the surrounding @if has more than one node at its root.`,
        );
      });

      it('should report when the component being projected into comes from a .d.ts file', () => {
        env.write(
          'node_modules/external/index.d.ts',
          `
          import * as i0 from '@angular/core';

          export declare class Comp {
            static ɵcmp: i0.ɵɵComponentDeclaration<Comp, "comp", never, {}, {}, never, ["*", "bar, [foo]"], true, never>;
          }
        `,
        );
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';
          import {Comp} from 'external';

          @Component({
            imports: [Comp],
            template: \`
              <comp>
                @if (true) {
                  <div foo></div>
                  breaks projection
                }
              </comp>
            \`,
          })
          class TestCmp {}
        `,
        );

        const diags = env
          .driveDiagnostics()
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''));
        expect(diags.length).toBe(1);
        expect(diags[0]).toContain(
          `Node matches the "bar, [foo]" slot of the "Comp" component, but will ` +
            `not be projected into the specific slot because the surrounding @if has more than one node at its root.`,
        );
      });

      it('should work with @switch block declared in an ng-template with template scoped variables', () => {
        env.write(
          'test.ts',
          `import {Component} from '@angular/core';
           import {CommonModule} from '@angular/common';

          @Component({
            imports: [CommonModule],
            template: \`
                <ng-template #template let-foo="fooValue" let-bar="fooValue">
                  @switch (bar) {
                    @case (foo) {
                      {{bar}}
                    }
                  }
                </ng-template>

                <ng-container *ngTemplateOutlet="template; context: {fooValue: expr}"></ng-container>
            \`,
          })
          class TestCmp {
            expr = 2;
          }
        `,
        );
        const diags = env
          .driveDiagnostics()
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''));
        expect(diags.length).toBe(0); // Template variables should be accessible
      });
    });

    describe('@let declarations', () => {
      beforeEach(() =>
        env.tsconfig({
          strictTemplates: true,
          extendedDiagnostics: {
            checks: {
              // Suppress the diagnostic for unused @let since some of the error cases
              // we're checking for here also qualify as being unused which adds noise.
              unusedLetDeclaration: 'suppress',
            },
          },
        }),
      );

      it('should infer the type of a let declaration', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @let one = 1;
              {{acceptsString(one)}}
            \`,
          })
          export class Main {
            acceptsString(value: string) {}
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('one');
        expect(diags[0].messageText).toBe(
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        );
      });

      it('should infer the type of a nested let declaration', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              <div>
                @let one = 1;
                <span>{{acceptsString(one)}}</span>
              </div>
            \`,
          })
          export class Main {
            acceptsString(value: string) {}
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('one');
        expect(diags[0].messageText).toBe(
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        );
      });

      it('should check the expression of a let declaration', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @let value = {} + 1;
            \`,
          })
          export class Main {
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('{} + 1');
        expect(diags[0].messageText).toBe(
          `Operator '+' cannot be applied to types '{}' and 'number'.`,
        );
      });

      it('should narrow the type of a let declaration used directly in the template', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @let value = cond ? 1 : 'one';

              @if (value === 1) {
                {{expectsString(value)}}
              }
            \`,
          })
          export class Main {
            cond: boolean = true;
            expectsString(value: string) {}
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('value');
        expect(diags[0].messageText).toBe(
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        );
      });

      it('should narrow the type of a let declaration inside an event listener', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @let value = cond ? 1 : 'one';

              @if (value === 1) {
                <button (click)="expectsString(value)">Click me</button>
              }
            \`,
          })
          export class Main {
            cond: boolean = true;
            expectsString(value: string) {}
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('value');
        expect(diags[0].messageText).toBe(
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        );
      });

      it('should be able to access the let declaration from a parent embedded view', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              <ng-template>
                @let value = 1;

                <ng-template>
                  @if (true) {
                    @switch (1) {
                      @case (1) {
                        <ng-template>{{expectsString(value)}}</ng-template>
                      }
                    }
                  }
                </ng-template>
              </ng-template>

            \`,
          })
          export class Main {
            expectsString(value: string) {}
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        );
      });

      it('should not be able to access a let declaration from a child embedded view', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @if (true) {
                @let value = 1;
              }

              {{value}}
            \`,
          })
          export class Main {
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(`Property 'value' does not exist on type 'Main'.`);
      });

      it('should not be able to access a let declaration from a sibling embedded view', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @if (true) {
                @let value = 1;
              }

              @if (true) {
                {{value}}
              }
            \`,
          })
          export class Main {
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(`Property 'value' does not exist on type 'Main'.`);
      });

      it('should give precedence to a local let declaration over a component property', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @let value = 1;
              {{expectsString(value)}}
            \`,
          })
          export class Main {
            value = 'one';
            expectsString(value: string) {}
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        );
      });

      it('should give precedence to a local let declaration over one from a parent view', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @let value = 'one';

              @if (true) {
                @let value = 1;
                {{expectsString(value)}}
              }
            \`,
          })
          export class Main {
            expectsString(value: string) {}
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        );
      });

      it('should not allow multiple @let declarations with the same name within a scope', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @if (true) {
                @let value = 1;
                @let value = 'one';
                {{value}}
              }
            \`,
          })
          export class Main {
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Cannot declare @let called 'value' as there is another symbol in the template with the same name.`,
        );
      });

      it('should not allow @let declaration with the same name as a local reference defined before it', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              <input #value>
              @let value = 1;
              {{value}}
            \`,
          })
          export class Main {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Cannot declare @let called 'value' as there is another symbol in the template with the same name.`,
        );
      });

      it('should not allow @let declaration with the same name as a local reference defined after it', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @let value = 1;
              <input #value>
              {{value}}
            \`,
          })
          export class Main {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Cannot declare @let called 'value' as there is another symbol in the template with the same name.`,
        );
      });

      it('should not allow @let declaration with the same name as a template variable', () => {
        env.write(
          'test.ts',
          `
            import {Component} from '@angular/core';
            import {CommonModule} from '@angular/common';

            @Component({
              template: \`
                <div *ngIf="x as value">
                  @let value = 1;
                  {{value}}
                </div>
              \`,
                imports: [CommonModule],
            })
            export class Main {
              x!: unknown;
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Cannot declare @let called 'value' as there is another symbol in the template with the same name.`,
        );
      });

      it('should allow @let declaration with the same name as a local reference defined in a parent view', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              <input #value>

              @if (true) {
                @let value = 1;
                {{value}}
              }
            \`,
          })
          export class Main {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should not allow a let declaration to be referenced before it is defined', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              {{value}}
              @let value = 1;
            \`,
          })
          export class Main {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Cannot read @let declaration 'value' before it has been defined.`,
        );
      });

      it('should not allow a let declaration to be referenced before it is defined inside a child view', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              <ng-template>
                {{value}}
                @let value = 1;
              </ng-template>
            \`,
          })
          export class Main {
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Cannot read @let declaration 'value' before it has been defined.`,
        );
      });

      it('should not be able to access let declarations via `this`', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @let value = 1;
              {{this.value}}
            \`,
          })
          export class Main {
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(`Property 'value' does not exist on type 'Main'.`);
      });

      it('should not allow a let declaration to refer to itself', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @let value = value;
            \`,
          })
          export class Main {
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Cannot read @let declaration 'value' before it has been defined.`,
        );
      });

      it('should produce a single diagnostic if a @let declaration refers to properties on itself', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @let value = value.a.b.c;
            \`,
          })
          export class Main {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Cannot read @let declaration 'value' before it has been defined.`,
        );
      });

      it('should produce a single diagnostic if a @let declaration invokes itself', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @let value = value();
            \`,
          })
          export class Main {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Cannot read @let declaration 'value' before it has been defined.`,
        );
      });

      it('should allow event listeners to refer to a declaration before it has been defined', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              <button (click)="expectsString(value)">Click me</button>
              @let value = 1;
            \`,
          })
          export class Main {
            expectsString(value: string) {}
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        );
      });

      it('should allow child views to refer to a declaration before it has been defined', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @if (true) {
                {{value}}
              }

              @let value = 1;
            \`,
          })
          export class Main {
            expectsString(value: string) {}
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should not allow a let declaration value to be changed', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @let value = 1;
              <button (click)="value = 2">Click me</button>
            \`,
          })
          export class Main {
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(`Cannot assign to @let declaration 'value'.`);
      });

      it('should not allow a let declaration value to be changed through update operators', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @let value = 1;
              <button (click)="value++">Click me</button>
              <button (click)="--value">Click me</button>
            \`,
          })
          export class Main {
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(2);
        expect(diags[0].messageText).toBe(`Cannot assign to @let declaration 'value'.`);
        expect(diags[1].messageText).toBe(`Cannot assign to @let declaration 'value'.`);
      });

      it('should not allow update operators to be used on a readonly signal', () => {
        env.write(
          'test.ts',
          `
          import {Component, signal} from '@angular/core';

          @Component({
            template: \`
              <button (click)="count++">Click me</button>
              <button (click)="--count">Click me</button>
            \`,
          })
          export class Main {
            readonly count = signal(0);
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => d.messageText)).toEqual([
          `Cannot assign to 'count' because it is a read-only property.`,
          `Cannot assign to 'count' because it is a read-only property.`,
        ]);
      });

      it('should not allow a let declaration value to be changed through a `this` access', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @let value = 1;
              <button (click)="this.value = 2">Click me</button>
            \`,
          })
          export class Main {
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(`Property 'value' does not exist on type 'Main'.`);
      });

      it('should not be able to write to let declaration in a two-way binding', () => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, Input, Output, EventEmitter} from '@angular/core';

          @Directive({selector: '[twoWayDir]'})
          export class TwoWayDir {
            @Input() value: number = 0;
            @Output() valueChange: EventEmitter<number> = new EventEmitter();
          }
          @Component({
            template: \`
              @let nonWritable = 1;
              <button twoWayDir [(value)]="nonWritable"></button>
            \`,
            imports: [TwoWayDir]
          })
          export class Main {
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ''))).toEqual([
          `Cannot use non-signal @let declaration 'nonWritable' in a two-way binding expression. @let declarations are read-only.`,
        ]);
      });

      it('should allow two-way bindings to signal-based let declarations', () => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, Input, Output, EventEmitter, signal} from '@angular/core';

          @Directive({selector: '[twoWayDir]'})
          export class TwoWayDir {
            @Input() value: number = 0;
            @Output() valueChange: EventEmitter<number> = new EventEmitter();
          }

          @Component({
            template: \`
              @let writable = signalValue;
              <button twoWayDir [(value)]="writable"></button>
            \`,
            imports: [TwoWayDir]
          })
          export class Main {
            signalValue = signal(1);
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should report @let declaration used in the expression of a @if block before it is defined', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @if (value) {
                Hello
              }
              @let value = 123;
            \`,
          })
          export class Main {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Cannot read @let declaration 'value' before it has been defined.`,
        );
      });

      it('should report @let declaration used in the expression of a @for block before it is defined', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @for (current of value; track $index) {
                {{current}}
              }

              @let value = [1, 2, 3];
            \`,
          })
          export class Main {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Cannot read @let declaration 'value' before it has been defined.`,
        );
      });

      it('should report @let declaration used in the expression of a @switch block before it is defined', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({
            template: \`
              @switch (value) {
                @case (123) {
                  Hello
                }
              }

              @let value = [1, 2, 3];
            \`,
          })
          export class Main {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Cannot read @let declaration 'value' before it has been defined.`,
        );
      });
    });

    describe('unused standalone imports', () => {
      it('should report when a directive is not used within a template', () => {
        env.write(
          'used.ts',
          `
            import {Directive} from '@angular/core';

            @Directive({selector: '[used]'})
            export class UsedDir {}
          `,
        );

        env.write(
          'unused.ts',
          `
            import {Directive} from '@angular/core';

            @Directive({selector: '[unused]'})
            export class UnusedDir {}
          `,
        );

        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';
          import {UsedDir} from './used';
          import {UnusedDir} from './unused';

          @Component({
            template: \`
              <section>
                <div></div>
                <span used></span>
              </section>
            \`,
            imports: [UsedDir, UnusedDir]
          })
          export class MyComp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe('UnusedDir is not used within the template of MyComp');
      });

      it('should report when a pipe is not used within a template', () => {
        env.write(
          'used.ts',
          `
            import {Pipe} from '@angular/core';

            @Pipe({name: 'used'})
            export class UsedPipe {
              transform(value: number) {
                return value * 2;
              }
            }
          `,
        );

        env.write(
          'unused.ts',
          `
            import {Pipe} from '@angular/core';

            @Pipe({name: 'unused'})
            export class UnusedPipe {
              transform(value: number) {
                return value * 2;
              }
            }
          `,
        );

        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';
          import {UsedPipe} from './used';
          import {UnusedPipe} from './unused';

          @Component({
            template: \`
              <section>
                <div></div>
                <span [attr.id]="1 | used"></span>
              </section>
            \`,
            imports: [UsedPipe, UnusedPipe]
          })
          export class MyComp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe('UnusedPipe is not used within the template of MyComp');
      });

      it('should not report imports only used inside @defer blocks', () => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, Pipe} from '@angular/core';

          @Directive({selector: '[used]'})
          export class UsedDir {}

          @Pipe({name: 'used'})
          export class UsedPipe {
            transform(value: number) {
              return value * 2;
            }
          }

          @Component({
            template: \`
              <section>
                @defer (on idle) {
                  <div used></div>
                  <span [attr.id]="1 | used"></span>
                }
              </section>
            \`,
            imports: [UsedDir, UsedPipe]
          })
          export class MyComp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should report when all imports in an import array are not used', () => {
        env.write(
          'test.ts',
          `
          import {Component, Directive, Pipe} from '@angular/core';

          @Directive({selector: '[unused]'})
          export class UnusedDir {}

          @Pipe({name: 'unused'})
          export class UnusedPipe {
            transform(value: number) {
              return value * 2;
            }
          }

          @Component({
            template: '',
            imports: [UnusedDir, UnusedPipe]
          })
          export class MyComp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe('All imports are unused');
      });

      it('should not report unused imports coming from modules', () => {
        env.write(
          'module.ts',
          `
            import {Directive, NgModule} from '@angular/core';

            @Directive({
              selector: '[unused-from-module]',
              standalone: false,
            })
            export class UnusedDirFromModule {}

            @NgModule({
              declarations: [UnusedDirFromModule],
              exports: [UnusedDirFromModule]
            })
            export class UnusedModule {}
        `,
        );

        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';
          import {UnusedModule} from './module';

          @Component({
            template: '',
            imports: [UnusedModule]
          })
          export class MyComp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should be able to opt out for checking for unused imports via the tsconfig', () => {
        env.tsconfig({
          strictTemplates: true,
          extendedDiagnostics: {
            checks: {
              unusedStandaloneImports: DiagnosticCategoryLabel.Suppress,
            },
          },
        });

        env.write(
          'test.ts',
          `
          import {Component, Directive} from '@angular/core';

          @Directive({selector: '[unused]'})
          export class UnusedDir {}

          @Component({
            template: '',
            imports: [UnusedDir]
          })
          export class MyComp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should unused imports from external modules', () => {
        // Note: we don't use the existing fake `@angular/common`,
        // because all the declarations there are non-standalone.
        env.write(
          'node_modules/fake-common/index.d.ts',
          `
          import * as i0 from '@angular/core';

          export declare class NgIf {
            static ɵdir: i0.ɵɵDirectiveDeclaration<NgIf<any, any>, "[ngIf]", never, {}, {}, never, never, true, never>;
            static ɵfac: i0.ɵɵFactoryDeclaration<NgIf<any, any>, never>;
          }

          export declare class NgFor {
            static ɵdir: i0.ɵɵDirectiveDeclaration<NgFor<any, any>, "[ngFor]", never, {}, {}, never, never, true, never>;
            static ɵfac: i0.ɵɵFactoryDeclaration<NgFor<any, any>, never>;
          }

          export class PercentPipe {
            static ɵfac: i0.ɵɵFactoryDeclaration<PercentPipe, never>;
            static ɵpipe: i0.ɵɵPipeDeclaration<PercentPipe, "percent", true>;
          }
        `,
        );

        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';
          import {NgIf, NgFor, PercentPipe} from 'fake-common';

          @Component({
            template: \`
              <section>
                <div></div>
                <span *ngIf="true"></span>
              </section>
            \`,
            imports: [NgFor, NgIf, PercentPipe]
          })
          export class MyComp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(2);
        expect(diags[0].messageText).toBe('NgFor is not used within the template of MyComp');
        expect(diags[1].messageText).toBe('PercentPipe is not used within the template of MyComp');
      });

      it('should report unused imports coming from a nested array from the same file', () => {
        env.write(
          'used.ts',
          `
            import {Directive} from '@angular/core';

            @Directive({selector: '[used]'})
            export class UsedDir {}
          `,
        );

        env.write(
          'other-used.ts',
          `
            import {Directive} from '@angular/core';

            @Directive({selector: '[other-used]'})
            export class OtherUsedDir {}
          `,
        );

        env.write(
          'unused.ts',
          `
            import {Directive} from '@angular/core';

            @Directive({selector: '[unused]'})
            export class UnusedDir {}
          `,
        );

        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';
          import {UsedDir} from './used';
          import {OtherUsedDir} from './other-used';
          import {UnusedDir} from './unused';

          const COMMON = [OtherUsedDir, UnusedDir];

          @Component({
            template: \`
              <section>
                <div other-used></div>
                <span used></span>
              </section>
            \`,
            imports: [UsedDir, COMMON]
          })
          export class MyComp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe('UnusedDir is not used within the template of MyComp');
      });

      it('should report unused imports coming from an array used as the `imports` initializer', () => {
        env.write(
          'used.ts',
          `
            import {Directive} from '@angular/core';

            @Directive({selector: '[used]'})
            export class UsedDir {}
          `,
        );

        env.write(
          'unused.ts',
          `
            import {Directive} from '@angular/core';

            @Directive({selector: '[unused]'})
            export class UnusedDir {}
          `,
        );

        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';
          import {UsedDir} from './used';
          import {UnusedDir} from './unused';

          const IMPORTS = [UsedDir, UnusedDir];

          @Component({
            template: \`
              <section>
                <div></div>
                <span used></span>
              </section>
            \`,
            imports: IMPORTS
          })
          export class MyComp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe('UnusedDir is not used within the template of MyComp');
      });

      it('should not report unused imports coming from an array through a spread expression from a different file', () => {
        env.write(
          'used.ts',
          `
            import {Directive} from '@angular/core';

            @Directive({selector: '[used]'})
            export class UsedDir {}
          `,
        );

        env.write(
          'other-used.ts',
          `
            import {Directive} from '@angular/core';

            @Directive({selector: '[other-used]'})
            export class OtherUsedDir {}
          `,
        );

        env.write(
          'unused.ts',
          `
            import {Directive} from '@angular/core';

            @Directive({selector: '[unused]'})
            export class UnusedDir {}
          `,
        );

        env.write(
          'common.ts',
          `
            import {OtherUsedDir} from './other-used';
            import {UnusedDir} from './unused';

            export const COMMON = [OtherUsedDir, UnusedDir];
          `,
        );

        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';
          import {UsedDir} from './used';
          import {COMMON} from './common';

          @Component({
            template: \`
              <section>
                <div other-used></div>
                <span used></span>
              </section>
            \`,
            imports: [UsedDir, ...COMMON]
          })
          export class MyComp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should not report unused imports coming from a nested array from a different file', () => {
        env.write(
          'used.ts',
          `
            import {Directive} from '@angular/core';

            @Directive({selector: '[used]'})
            export class UsedDir {}
          `,
        );

        env.write(
          'other-used.ts',
          `
            import {Directive} from '@angular/core';

            @Directive({selector: '[other-used]'})
            export class OtherUsedDir {}
          `,
        );

        env.write(
          'unused.ts',
          `
            import {Directive} from '@angular/core';

            @Directive({selector: '[unused]'})
            export class UnusedDir {}
          `,
        );

        env.write(
          'common.ts',
          `
            import {OtherUsedDir} from './other-used';
            import {UnusedDir} from './unused';

            export const COMMON = [OtherUsedDir, UnusedDir];
          `,
        );

        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';
          import {UsedDir} from './used';
          import {COMMON} from './common';

          @Component({
            template: \`
              <section>
                <div other-used></div>
                <span used></span>
              </section>
            \`,
            imports: [UsedDir, COMMON]
          })
          export class MyComp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should not report unused imports coming from an exported array in the same file', () => {
        env.write(
          'used.ts',
          `
            import {Directive} from '@angular/core';

            @Directive({selector: '[used]'})
            export class UsedDir {}
          `,
        );

        env.write(
          'other-used.ts',
          `
            import {Directive} from '@angular/core';

            @Directive({selector: '[other-used]'})
            export class OtherUsedDir {}
          `,
        );

        env.write(
          'unused.ts',
          `
            import {Directive} from '@angular/core';

            @Directive({selector: '[unused]'})
            export class UnusedDir {}
          `,
        );

        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';
          import {UsedDir} from './used';
          import {OtherUsedDir} from './other-used';
          import {UnusedDir} from './unused';

          export const COMMON = [OtherUsedDir, UnusedDir];

          @Component({
            template: \`
              <section>
                <div other-used></div>
                <span used></span>
              </section>
            \`,
            imports: [UsedDir, COMMON]
          })
          export class MyComp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should not report unused directives on ng-template nested in an svg element', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';
          import {CommonModule} from '@angular/common';


          @Component({
            template: \`
              <ng-template #foo>foo</ng-template>
              <svg>
                <ng-template [ngTemplateOutlet]="foo"></ng-template>
              </svg>
            \`,
            imports: [CommonModule]
          })
          export class MyComp {}
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });
    });

    describe('DOM event target type inference', () => {
      beforeEach(() => {
        env.tsconfig({strictTemplates: true});
      });

      it('should infer the type of the event target when bound on a void element', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({template: '<input (input)="handleEvent($event.target)">'})
          export class TestCmp {
            handleEvent(value: string) {}
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Argument of type 'HTMLInputElement' is not assignable to parameter of type 'string'.`,
        );
      });

      it('should not infer the type of the event target when bound on a non-void element', () => {
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';

          @Component({template: '<div (click)="handleEvent($event.target)"></div>'})
          export class TestCmp {
            handleEvent(value: string) {}
          }
        `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect((diags[0].messageText as ts.DiagnosticMessageChain).messageText).toBe(
          `Argument of type 'EventTarget | null' is not assignable to parameter of type 'string'.`,
        );
      });
    });

    describe('regular expressions', () => {
      it('should infer the type of a regular expression literal', () => {
        env.write(
          'test.ts',
          `
            import {Component} from '@angular/core';

            @Component({
              template: '{{acceptsNumber(/123/)}}',
            })
            class TestCmp {
              acceptsNumber(value: number) {}
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Argument of type 'RegExp' is not assignable to parameter of type 'number'.`,
        );
      });

      it('should infer the type of methods on a regular expression literal', () => {
        env.write(
          'test.ts',
          `
            import {Component} from '@angular/core';

            @Component({
              template: '{{acceptsNumber(/123/.test("hello"))}}',
            })
            class TestCmp {
              acceptsNumber(value: number) {}
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Argument of type 'boolean' is not assignable to parameter of type 'number'.`,
        );
      });
    });

    describe('arrow functions', () => {
      it('should infer the types of parameters of arrow functions passed in as callbacks', () => {
        env.write(
          'test.ts',
          `
            import {Component, signal} from '@angular/core';

            @Component({
              template: '<button (click)="sig.update(prev => acceptsString(prev))"></button>',
            })
            class TestCmp {
              sig = signal(1);
              acceptsString(value: string): number {
                return 1;
              }
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        );
      });

      it('should infer the return type of arrow functions', () => {
        env.write(
          'test.ts',
          `
            import {Component, signal} from '@angular/core';

            @Component({
              template: \`<button (click)="sig.update(() => 'hello')"></button>\`,
            })
            class TestCmp {
              sig = signal(1);
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(`Type 'string' is not assignable to type 'number'.`);
      });

      it('should infer the parameter type of arrow functions when they are called immediately', () => {
        env.write(
          'test.ts',
          `
            import {Component, signal} from '@angular/core';

            @Component({
              template: \`{{((a) => acceptsString(a))(1)}}\`,
            })
            class TestCmp {
              sig = signal(1);
              acceptsString(value: string) {}
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toBe(
          `Argument of type 'number' is not assignable to parameter of type 'string'.`,
        );
      });

      it('should not report implicit any errors on arrow functions defined in @let', () => {
        env.tsconfig(undefined, {
          strict: true,
          noImplicitAny: true,
        });

        env.write(
          'test.ts',
          `
            import {Component} from '@angular/core';

            @Component({
              template: \`
                @let arrowFn = a => a;
                {{arrowFn(1)}}
              \`,
            })
            class TestCmp {}
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should report errors that start at an arrow function parameter', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
            import {Component} from '@angular/core';

            @Component({
              template: '<div (click)="takes((value) => () => 1)"></div>',
            })
            class TestCmp {
              takes(fn: (x: number) => number) {}
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].code).toBe(2345);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('value');
      });

      it('should report arrow functions with more parameters than the callback receives', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
            import {Component} from '@angular/core';

            @Component({
              template: '<button (click)="retry((attempt) => load(attempt))"></button>',
            })
            class TestCmp {
              retry(fn: () => void) {}
              load(attempt: number) {}
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].code).toBe(2345);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('attempt');
      });

      it('should map errors at an unparenthesized parameter in an interpolation', () => {
        env.tsconfig({strictTemplates: true}, {strict: true, noImplicitAny: true});
        const template = '{{retry(attempt => load(attempt))}}';
        env.write('test.html', template);
        env.write(
          'test.ts',
          `
            import {Component} from '@angular/core';

            @Component({templateUrl: './test.html'})
            class TestCmp {
              retry(fn: () => void) {}
              load(attempt: number) {}
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].code).toBe(2345);
        expect(diags[0].file!.text).toBe(template);
        expect(diags[0].start).toBe(template.indexOf('attempt'));
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('attempt');
      });

      it('should not report implicit any errors on arrow functions without a contextual type', () => {
        env.tsconfig({strictTemplates: true}, {strict: true, noImplicitAny: true});
        env.write(
          'test.ts',
          `
            import {Component} from '@angular/core';

            @Component({
              template: '<div (click)="handler = (a, b) => a"></div>',
            })
            class TestCmp {
              handler: unknown;
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should not report errors on contextually typed arrow function parameters', () => {
        env.tsconfig({strictTemplates: true}, {strict: true, noImplicitAny: true});
        env.write(
          'test.ts',
          `
            import {Component, signal} from '@angular/core';

            @Component({
              template: '<div (click)="sig.update((prev) => prev + 1)"></div>',
            })
            class TestCmp {
              sig = signal(0);
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should support $any inside an arrow function', () => {
        env.write(
          'test.ts',
          `
            import {Component, signal} from '@angular/core';

            @Component({
              template: '<button (click)="sig.update(prev => acceptsString($any(prev)))"></button>',
            })
            class TestCmp {
              sig = signal(1);

              acceptsString(value: string): number {
                return 1;
              }
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should resolve calls to arrow function parameters that shadow template variables', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
            import {Component} from '@angular/core';

            @Component({
              template: \`
                @for (item of items; track $index) {
                  <button (click)="run((item) => acceptsNumber(item()))"></button>
                }
              \`,
            })
            class TestCmp {
              items = ['a', 'b'];
              run(fn: (cb: () => number) => void) {}
              acceptsNumber(value: number) {}
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should resolve writes to arrow function parameters that shadow template variables', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
            import {Component} from '@angular/core';

            @Component({
              template: \`
                @for (item of items; track $index) {
                  <button (click)="run((item) => item = 1)"></button>
                }
              \`,
            })
            class TestCmp {
              items = ['a', 'b'];
              run(fn: (value: number) => void) {}
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should preserve compound assignments to arrow function parameters', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
            import {Component} from '@angular/core';

            @Component({
              template: '<button (click)="run((str) => str += 1)"></button>',
            })
            class TestCmp {
              run(fn: (value: string) => void) {}
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should preserve non-null assertions in updates to arrow function parameters', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
            import {Component} from '@angular/core';

            @Component({
              template: '<button (click)="inc((x) => x!++)"></button>',
            })
            class TestCmp {
              inc(fn: (value: number | null) => void) {}
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });

      it('should allow arrow function parameters to be read inside a `track` expression', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
            import {Component} from '@angular/core';

            @Component({
              template: \`
                @for (item of items; track item.tags.find((tag) => tag.primary)) {
                  {{item.name}}
                }
              \`,
            })
            class TestCmp {
              items = [{name: 'a', tags: [{primary: true}]}];
            }
          `,
        );

        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });
    });

    describe('multiple matching components', () => {
      it('should report an error when multiple components match the same element', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
          import {Component, NgModule} from '@angular/core';

          @Component({
            selector: 'my-comp',
            template: '',
            standalone: false,
          })
          export class CompA {}

          @Component({
            selector: 'my-comp',
            template: '',
            standalone: false,
          })
          export class CompB {}

          @Component({
            selector: 'test',
            template: '<my-comp />',
            standalone: false,
          })
          export class TestCmp {}

          @NgModule({
            declarations: [TestCmp, CompA, CompB],
          })
          export class Module {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].code).toBe(ngErrorCode(ErrorCode.MULTIPLE_MATCHING_COMPONENTS));
        expect(diags[0].messageText).toContain(
          'Multiple components match node with tagname my-comp',
        );
      });

      it('should report an error when multiple components with attribute selectors match the same element', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
          import {Component} from '@angular/core';


          @Component({
            selector: '[stroked-button]',
            template: '',
          })
          export class StrokedBtn {}

          @Component({
            selector: '[raised-button]',
            template: '',
          })
          export class RaisedBtn {}

          @Component({
            selector: 'app-root',
            template: '<button stroked-button raised-button></button>',
            imports: [StrokedBtn, RaisedBtn],
          })
          export class App {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(1);
        expect(diags[0].code).toBe(ngErrorCode(ErrorCode.MULTIPLE_MATCHING_COMPONENTS));
        expect(diags[0].messageText).toContain(
          'Multiple components match node with tagname button',
        );
      });

      it('should not report an error when a single component and directives match', () => {
        env.tsconfig({strictTemplates: true});
        env.write(
          'test.ts',
          `
          import {Component, Directive} from '@angular/core';

          @Component({
            selector: 'my-comp',
            template: '',
          })
          export class CompA {}

          @Directive({
            selector: 'my-comp',
          })
          export class DirB {}

          @Component({
            selector: 'test',
            template: '<my-comp />',
            imports: [CompA, DirB],
          })
          export class TestCmp {}
        `,
        );
        const diags = env.driveDiagnostics();
        expect(diags.length).toBe(0);
      });
    });

    it('should report a diagnostic when binding an incompatible type to an input inherited through an intermediate variable declaration in .d.ts', () => {
      env.tsconfig(
        {
          strictTemplates: true,
        },
        {
          paths: {'external': ['./dist/external']},
        },
      );
      env.write(
        'dist/external/index.d.ts',
        `
          import * as i0 from '@angular/core';

          export interface ExpectedContext {
            renderConfig: {component: unknown};
            data: string;
          }

          export declare class BaseElement {
            readonly contentInput: i0.InputSignal<ExpectedContext>;
            static ɵdir: i0.ɵɵDirectiveDeclaration<BaseElement, "[base]", never, {"contentInput": {"alias": "context", "required": true, "isSignal": true}}, {}, never, never, true, never>;
          }

          declare const baseElement: typeof BaseElement;

          export declare class ReproChildComponent extends baseElement {
            static ɵcmp: i0.ɵɵComponentDeclaration<ReproChildComponent, "repro-child", never, {}, {}, never, never, true, never>;
          }
        `,
      );
      env.write(
        'test.ts',
        `
          import {Component} from '@angular/core';
          import {ReproChildComponent} from 'external';

          export interface IncompatibleContext {
            renderConfig?: {component: unknown};
            data: string;
          }

          @Component({
            selector: 'repro-parent',
            imports: [ReproChildComponent],
            template: '<repro-child [context]="context" />',
          })
          export class ReproParentComponent {
            context: IncompatibleContext = {data: 'test'};
          }
        `,
      );
      const diags = env.driveDiagnostics();
      expect(diags.length).toBe(1);
      const text = ts.flattenDiagnosticMessageText(diags[0].messageText, ' ');
      expect(text).toContain(
        "Type 'IncompatibleContext' is not assignable to type 'ExpectedContext'",
      );
    });
  });
});
