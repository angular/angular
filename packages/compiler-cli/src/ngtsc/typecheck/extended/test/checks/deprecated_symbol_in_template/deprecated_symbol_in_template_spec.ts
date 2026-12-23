/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import ts from 'typescript';

import {DiagnosticCategoryLabel, NgCompilerOptions} from '../../../../../core/api';
import {ErrorCode, ExtendedTemplateDiagnosticName, ngErrorCode} from '../../../../../diagnostics';
import {absoluteFrom, getSourceFileOrError} from '../../../../../file_system';
import {runInEachFileSystem} from '../../../../../file_system/testing';
import {getSourceCodeForDiagnostic} from '../../../../../testing';
import {getClass, setup, TypeCheckingTarget} from '../../../../testing';
import {formatExtendedError} from '../../../api';
import {factory as deprecatedSymbolInTemplateFactory} from '../../../checks/deprecated_symbol_in_template/index';
import {ExtendedTemplateCheckerImpl} from '../../../src/extended_template_checker';

const ENABLED_OPTIONS: NgCompilerOptions = {
  extendedDiagnostics: {
    checks: {deprecatedSymbolInTemplate: DiagnosticCategoryLabel.Warning},
  },
};

runInEachFileSystem(() => {
  describe('DeprecatedSymbolInTemplate', () => {
    function getDiags(
      targets: TypeCheckingTarget[],
      options: NgCompilerOptions = ENABLED_OPTIONS,
      componentName = 'TestCmp',
    ) {
      const mainFile = targets[0].fileName;
      const {program, templateTypeChecker} = setup(targets);
      const sf = getSourceFileOrError(program, mainFile);
      const component = getClass(sf, componentName);
      const extendedTemplateChecker = new ExtendedTemplateCheckerImpl(
        templateTypeChecker,
        program.getTypeChecker(),
        [deprecatedSymbolInTemplateFactory],
        options,
      );
      return extendedTemplateChecker.getDiagnosticsForComponent(component);
    }

    function getSingleFileDiags(
      template: string,
      source: string,
      declarations: TypeCheckingTarget['declarations'] = [],
      options: NgCompilerOptions = ENABLED_OPTIONS,
    ) {
      return getDiags(
        [
          {
            fileName: absoluteFrom('/main.ts'),
            templates: {'TestCmp': template},
            source,
            declarations,
          },
        ],
        options,
      );
    }

    describe('configuration and opt-in behavior', () => {
      it('binds the error code, name, and defaultCategory', () => {
        expect(deprecatedSymbolInTemplateFactory.code).toBe(
          ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE,
        );
        expect(deprecatedSymbolInTemplateFactory.name).toBe(
          ExtendedTemplateDiagnosticName.DEPRECATED_SYMBOL_IN_TEMPLATE,
        );
        expect(deprecatedSymbolInTemplateFactory.defaultCategory).toBe(
          DiagnosticCategoryLabel.Suppress,
        );
      });

      it('is suppressed by default when no options are provided', () => {
        const diags = getSingleFileDiags(
          `{{ oldProp }}`,
          `export class TestCmp {
            /** @deprecated Use newProp instead. */
            oldProp = 'a';
          }`,
          [],
          {},
        );
        expect(diags.length).toBe(0);
      });

      it('is suppressed even when extendedDiagnostics.defaultCategory is Error', () => {
        const diags = getSingleFileDiags(
          `{{ oldProp }}`,
          `export class TestCmp {
            /** @deprecated Use newProp instead. */
            oldProp = 'a';
          }`,
          [],
          {
            extendedDiagnostics: {
              defaultCategory: DiagnosticCategoryLabel.Error,
            },
          },
        );
        expect(diags.length).toBe(0);
      });

      it('emits Warning when explicitly enabled as warning', () => {
        const diags = getSingleFileDiags(
          `{{ oldProp }}`,
          `export class TestCmp {
            /** @deprecated Use newProp instead. */
            oldProp = 'a';
          }`,
          [],
          ENABLED_OPTIONS,
        );
        expect(diags.length).toBe(1);
        expect(diags[0].category).toBe(ts.DiagnosticCategory.Warning);
        expect(diags[0].code).toBe(ngErrorCode(ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE));
      });

      it('emits Error when explicitly enabled as error', () => {
        const diags = getSingleFileDiags(
          `{{ oldProp }}`,
          `export class TestCmp {
            /** @deprecated Use newProp instead. */
            oldProp = 'a';
          }`,
          [],
          {
            extendedDiagnostics: {
              checks: {deprecatedSymbolInTemplate: DiagnosticCategoryLabel.Error},
            },
          },
        );
        expect(diags.length).toBe(1);
        expect(diags[0].category).toBe(ts.DiagnosticCategory.Error);
        expect(diags[0].code).toBe(ngErrorCode(ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE));
      });

      it('is suppressed when explicitly configured as suppress', () => {
        const diags = getSingleFileDiags(
          `{{ oldProp }}`,
          `export class TestCmp {
            /** @deprecated Use newProp instead. */
            oldProp = 'a';
          }`,
          [],
          {
            extendedDiagnostics: {
              checks: {deprecatedSymbolInTemplate: DiagnosticCategoryLabel.Suppress},
            },
          },
        );
        expect(diags.length).toBe(0);
      });
    });

    describe('inputs', () => {
      it('reports deprecated signal input bound via property binding', () => {
        const diags = getSingleFileDiags(
          `<my-cmp [icon]="'star'"></my-cmp>`,
          `import {input} from '@angular/core';
          export class MyCmp {
            /** @deprecated Use \`iconUrl\` instead. */
            readonly icon = input<string>();
          }
          export class TestCmp {}`,
          [
            {
              type: 'directive',
              name: 'MyCmp',
              selector: 'my-cmp',
              isComponent: true,
              inputs: {
                icon: {
                  classPropertyName: 'icon',
                  bindingPropertyName: 'icon',
                  required: false,
                  isSignal: true,
                  transform: null,
                },
              },
            },
          ],
        );
        expect(diags.length).toBe(1);
        expect(diags[0].code).toBe(ngErrorCode(ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE));
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('icon');
        expect(diags[0].messageText).toBe(
          formatExtendedError(
            ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE,
            `The input 'icon' of component 'MyCmp' is deprecated: Use \`iconUrl\` instead.`,
          ),
        );
      });

      it('reports deprecated signal input bound via static text attribute', () => {
        const diags = getSingleFileDiags(
          `<my-cmp icon="star"></my-cmp>`,
          `import {input} from '@angular/core';
          export class MyCmp {
            /** @deprecated Use iconUrl instead. */
            readonly icon = input<string>();
          }
          export class TestCmp {}`,
          [
            {
              type: 'directive',
              name: 'MyCmp',
              selector: 'my-cmp',
              isComponent: true,
              inputs: {
                icon: {
                  classPropertyName: 'icon',
                  bindingPropertyName: 'icon',
                  required: false,
                  isSignal: true,
                  transform: null,
                },
              },
            },
          ],
        );
        expect(diags.length).toBe(1);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('icon');
        expect(diags[0].messageText).toContain(
          `The input 'icon' of component 'MyCmp' is deprecated`,
        );
      });

      it('reports deprecated legacy decorator input and aliased input', () => {
        const diags = getSingleFileDiags(
          `<div myDir [oldAlias]="'x'" [other]="'y'"></div>`,
          `export class MyDir {
            /** @deprecated Use newProp instead. */
            oldProp!: string;
            /** @deprecated */
            other!: string;
          }
          export class TestCmp {}`,
          [
            {
              type: 'directive',
              name: 'MyDir',
              selector: '[myDir]',
              inputs: {
                oldProp: 'oldAlias',
                other: 'other',
              },
            },
          ],
        );
        expect(diags.length).toBe(2);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('oldAlias');
        expect(diags[0].messageText).toBe(
          formatExtendedError(
            ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE,
            `The input 'oldAlias' of directive 'MyDir' is deprecated: Use newProp instead.`,
          ),
        );
        expect(getSourceCodeForDiagnostic(diags[1])).toBe('other');
        expect(diags[1].messageText).toBe(
          formatExtendedError(
            ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE,
            `The input 'other' of directive 'MyDir' is deprecated.`,
          ),
        );
      });

      it('reports inherited deprecated input from a base class', () => {
        const diags = getSingleFileDiags(
          `<my-cmp [baseInput]="'hello'"></my-cmp>`,
          `export class BaseCmp {
            /** @deprecated Use nextInput instead. */
            baseInput!: string;
          }
          export class MyCmp extends BaseCmp {}
          export class TestCmp {}`,
          [
            {
              type: 'directive',
              name: 'MyCmp',
              selector: 'my-cmp',
              isComponent: true,
              inputs: {
                baseInput: 'baseInput',
              },
            },
          ],
        );
        expect(diags.length).toBe(1);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('baseInput');
        expect(diags[0].messageText).toContain(
          `The input 'baseInput' of component 'MyCmp' is deprecated`,
        );
      });

      it('reports deprecated input exposed via hostDirectives', () => {
        const diags = getSingleFileDiags(
          `<my-cmp [hostInput]="'x'"></my-cmp>`,
          `export class HostDir {
            /** @deprecated Use newHostInput instead. */
            hostInput!: string;
          }
          export class MyCmp {}
          export class TestCmp {}`,
          [
            {
              type: 'directive',
              name: 'MyCmp',
              selector: 'my-cmp',
              isComponent: true,
              hostDirectives: [
                {
                  directive: {
                    type: 'directive',
                    name: 'HostDir',
                    selector: null,
                    isStandalone: true,
                    inputs: {hostInput: 'hostInput'},
                  },
                  inputs: ['hostInput'],
                },
              ],
            },
          ],
        );
        expect(diags.length).toBe(1);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('hostInput');
        expect(diags[0].messageText).toContain(`is deprecated: Use newHostInput instead.`);
      });
    });

    describe('outputs', () => {
      it('reports deprecated signal output and aliased output', () => {
        const diags = getSingleFileDiags(
          `<my-cmp (oldClick)="onEvent()" (legacyAlias)="onEvent()"></my-cmp>`,
          `import {output} from '@angular/core';
          export class MyCmp {
            /** @deprecated Use newClick instead. */
            readonly oldClick = output<void>();
            /** @deprecated Use modernEvent instead. */
            readonly legacy = output<void>();
          }
          export class TestCmp {
            onEvent() {}
          }`,
          [
            {
              type: 'directive',
              name: 'MyCmp',
              selector: 'my-cmp',
              isComponent: true,
              outputs: {
                oldClick: 'oldClick',
                legacy: 'legacyAlias',
              },
            },
          ],
        );
        expect(diags.length).toBe(2);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('oldClick');
        expect(diags[0].messageText).toBe(
          formatExtendedError(
            ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE,
            `The output 'oldClick' of component 'MyCmp' is deprecated: Use newClick instead.`,
          ),
        );
        expect(getSourceCodeForDiagnostic(diags[1])).toBe('legacyAlias');
        expect(diags[1].messageText).toContain(
          `The output 'legacyAlias' of component 'MyCmp' is deprecated: Use modernEvent instead.`,
        );
      });
    });

    describe('models and two-way bindings', () => {
      it('deduplicates diagnostics for two-way binding to a deprecated signal model', () => {
        const diags = getSingleFileDiags(
          `<my-cmp [(val)]="value"></my-cmp>`,
          `import {model} from '@angular/core';
          export class MyCmp {
            /** @deprecated Use newVal instead. */
            readonly val = model<string>('');
          }
          export class TestCmp {
            value = '';
          }`,
          [
            {
              type: 'directive',
              name: 'MyCmp',
              selector: 'my-cmp',
              isComponent: true,
              inputs: {
                val: {
                  classPropertyName: 'val',
                  bindingPropertyName: 'val',
                  required: false,
                  isSignal: true,
                  transform: null,
                },
              },
              outputs: {
                val: 'valChange',
              },
            },
          ],
        );
        expect(diags.length).toBe(1);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('val');
        expect(diags[0].messageText).toContain('Use newVal instead.');
      });

      it('reports only deprecated input when output of two-way binding is not deprecated', () => {
        const diags = getSingleFileDiags(
          `<my-cmp [(val)]="value"></my-cmp>`,
          `import {EventEmitter} from '@angular/core';
          export class MyCmp {
            /** @deprecated Old input. */
            val!: string;
            valChange = new EventEmitter<string>();
          }
          export class TestCmp {
            value = '';
          }`,
          [
            {
              type: 'directive',
              name: 'MyCmp',
              selector: 'my-cmp',
              isComponent: true,
              inputs: {val: 'val'},
              outputs: {valChange: 'valChange'},
            },
          ],
        );
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toContain(
          `The input 'val' of component 'MyCmp' is deprecated`,
        );
      });

      it('reports only deprecated output when input of two-way binding is not deprecated', () => {
        const diags = getSingleFileDiags(
          `<my-cmp [(val)]="value"></my-cmp>`,
          `import {EventEmitter} from '@angular/core';
          export class MyCmp {
            val!: string;
            /** @deprecated Old output. */
            valChange = new EventEmitter<string>();
          }
          export class TestCmp {
            value = '';
          }`,
          [
            {
              type: 'directive',
              name: 'MyCmp',
              selector: 'my-cmp',
              isComponent: true,
              inputs: {val: 'val'},
              outputs: {valChange: 'valChange'},
            },
          ],
        );
        expect(diags.length).toBe(1);
        expect(diags[0].messageText).toContain(
          `The output 'valChange' of component 'MyCmp' is deprecated`,
        );
      });

      it('reports both input and output when separate members are both deprecated', () => {
        const diags = getSingleFileDiags(
          `<my-cmp [(val)]="value"></my-cmp>`,
          `import {EventEmitter} from '@angular/core';
          export class MyCmp {
            /** @deprecated Old input. */
            val!: string;
            /** @deprecated Old output. */
            valChange = new EventEmitter<string>();
          }
          export class TestCmp {
            value = '';
          }`,
          [
            {
              type: 'directive',
              name: 'MyCmp',
              selector: 'my-cmp',
              isComponent: true,
              inputs: {val: 'val'},
              outputs: {valChange: 'valChange'},
            },
          ],
        );
        expect(diags.length).toBe(2);
        const messages = diags.map((d) => d.messageText as string);
        expect(messages.some((m) => m.includes(`The input 'val' of component 'MyCmp'`))).toBeTrue();
        expect(
          messages.some((m) => m.includes(`The output 'valChange' of component 'MyCmp'`)),
        ).toBeTrue();
      });
    });

    describe('components and directives', () => {
      it('reports deprecated component selector', () => {
        const diags = getSingleFileDiags(
          `<deprecated-cmp></deprecated-cmp>`,
          `/** @deprecated Use NewCmp instead. */
          export class DeprecatedCmp {}
          export class TestCmp {}`,
          [
            {
              type: 'directive',
              name: 'DeprecatedCmp',
              selector: 'deprecated-cmp',
              isComponent: true,
            },
          ],
        );
        expect(diags.length).toBe(1);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('<deprecated-cmp>');
        expect(diags[0].messageText).toBe(
          formatExtendedError(
            ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE,
            `The component 'DeprecatedCmp' is deprecated: Use NewCmp instead.`,
          ),
        );
      });

      it('reports deprecated attribute directive selector', () => {
        const diags = getSingleFileDiags(
          `<div deprecatedDir></div>`,
          `/** @deprecated Use NewDir instead. */
          export class DeprecatedDir {}
          export class TestCmp {}`,
          [
            {
              type: 'directive',
              name: 'DeprecatedDir',
              selector: '[deprecatedDir]',
            },
          ],
        );
        expect(diags.length).toBe(1);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('<div deprecatedDir>');
        expect(diags[0].messageText).toBe(
          formatExtendedError(
            ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE,
            `The directive 'DeprecatedDir' is deprecated: Use NewDir instead.`,
          ),
        );
      });

      it('reports deprecated structural directive used with microsyntax and ng-template', () => {
        const diags = getSingleFileDiags(
          `<div *deprecatedDir="cond"></div><ng-template [deprecatedDir]="cond"></ng-template>`,
          `/** @deprecated Use built-in control flow instead. */
          export class DeprecatedDir {
            deprecatedDir!: boolean;
          }
          export class TestCmp {
            cond = true;
          }`,
          [
            {
              type: 'directive',
              name: 'DeprecatedDir',
              selector: '[deprecatedDir]',
              inputs: {deprecatedDir: 'deprecatedDir'},
            },
          ],
        );
        expect(diags.length).toBe(2);
        expect(diags[0].messageText).toContain(
          `The directive 'DeprecatedDir' is deprecated: Use built-in control flow instead.`,
        );
        expect(diags[1].messageText).toContain(
          `The directive 'DeprecatedDir' is deprecated: Use built-in control flow instead.`,
        );
      });

      it('does not report deprecated internal hostDirective on a non-deprecated component', () => {
        const diags = getSingleFileDiags(
          `<my-cmp></my-cmp>`,
          `/** @deprecated Internal deprecated host directive. */
          export class InternalDeprecatedDir {}
          export class MyCmp {}
          export class TestCmp {}`,
          [
            {
              type: 'directive',
              name: 'MyCmp',
              selector: 'my-cmp',
              isComponent: true,
              hostDirectives: [
                {
                  directive: {
                    type: 'directive',
                    name: 'InternalDeprecatedDir',
                    selector: null,
                    isStandalone: true,
                  },
                },
              ],
            },
          ],
        );
        expect(diags.length).toBe(0);
      });
    });

    describe('pipes', () => {
      it('reports deprecated pipe class', () => {
        const diags = getSingleFileDiags(
          `{{ val | oldPipe }}`,
          `/** @deprecated Use newPipe instead. */
          export class OldPipe {
            transform(v: string): string { return v; }
          }
          export class TestCmp {
            val = 'hi';
          }`,
          [
            {
              type: 'pipe',
              name: 'OldPipe',
              pipeName: 'oldPipe',
            },
          ],
        );
        expect(diags.length).toBe(1);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('oldPipe');
        expect(diags[0].messageText).toBe(
          formatExtendedError(
            ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE,
            `The pipe 'oldPipe' is deprecated: Use newPipe instead.`,
          ),
        );
      });

      it('reports pipe whose transform method is deprecated', () => {
        const diags = getSingleFileDiags(
          `{{ val | oldTransformPipe }}`,
          `export class OldTransformPipe {
            /** @deprecated Use NewPipe.transform instead. */
            transform(v: string): string { return v; }
          }
          export class TestCmp {
            val = 'hi';
          }`,
          [
            {
              type: 'pipe',
              name: 'OldTransformPipe',
              pipeName: 'oldTransformPipe',
            },
          ],
        );
        expect(diags.length).toBe(1);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('oldTransformPipe');
        expect(diags[0].messageText).toBe(
          formatExtendedError(
            ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE,
            `The pipe 'oldTransformPipe' is deprecated: Use NewPipe.transform instead.`,
          ),
        );
      });
    });

    describe('template expressions', () => {
      it('reports deprecated property, nested property, and safe property read', () => {
        const diags = getSingleFileDiags(
          `{{ oldProp }} {{ obj.nestedOld }} {{ maybeObj?.nestedOld }}`,
          `interface Item {
            /** @deprecated Use nestedNew. */
            nestedOld: string;
          }
          export class TestCmp {
            /** @deprecated Use newProp. */
            oldProp = '';
            obj: Item = {nestedOld: ''};
            maybeObj: Item | null = null;
          }`,
        );
        expect(diags.length).toBe(3);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('oldProp');
        expect(diags[0].messageText).toContain(
          `The property 'oldProp' is deprecated: Use newProp.`,
        );
        expect(getSourceCodeForDiagnostic(diags[1])).toBe('nestedOld');
        expect(getSourceCodeForDiagnostic(diags[2])).toBe('nestedOld');
      });

      it('reports deprecated method call and safe call', () => {
        const diags = getSingleFileDiags(
          `<button (click)="oldMethod()"></button>{{ oldMethod() }}{{ maybeObj?.oldFn?.() }}`,
          `interface Service {
            /** @deprecated Use newFn. */
            oldFn(): void;
          }
          export class TestCmp {
            /** @deprecated Use newMethod. */
            oldMethod() { return 1; }
            maybeObj: Service | null = null;
          }`,
        );
        expect(diags.length).toBe(3);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('oldMethod');
        expect(diags[0].messageText).toBe(
          formatExtendedError(
            ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE,
            `The method 'oldMethod' is deprecated: Use newMethod.`,
          ),
        );
        expect(getSourceCodeForDiagnostic(diags[1])).toBe('oldMethod');
        expect(getSourceCodeForDiagnostic(diags[2])).toBe('oldFn');
        expect(diags[2].messageText).toContain(`The method 'oldFn' is deprecated: Use newFn.`);
      });

      it('reports deprecated signal read and usage in @for', () => {
        const diags = getSingleFileDiags(
          `{{ oldSig() }} @for (item of oldItems(); track item) { {{ item }} }`,
          `import {signal} from '@angular/core';
          export class TestCmp {
            /** @deprecated Use newSig. */
            readonly oldSig = signal(1);
            /** @deprecated Use newItems. */
            readonly oldItems = signal<string[]>([]);
          }`,
        );
        expect(diags.length).toBe(2);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('oldSig');
        expect(diags[0].messageText).toContain(`The property 'oldSig' is deprecated: Use newSig.`);
        expect(getSourceCodeForDiagnostic(diags[1])).toBe('oldItems');
        expect(diags[1].messageText).toContain(
          `The property 'oldItems' is deprecated: Use newItems.`,
        );
      });

      it('reports deprecated property write in event binding', () => {
        const diags = getSingleFileDiags(
          `<button (click)="oldProp = 'a'"></button>`,
          `export class TestCmp {
            /** @deprecated Use newProp. */
            oldProp = '';
          }`,
        );
        expect(diags.length).toBe(1);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('oldProp');
        expect(diags[0].messageText).toContain(
          `The property 'oldProp' is deprecated: Use newProp.`,
        );
      });

      it('respects getter-only and setter-only deprecation', () => {
        const diags = getSingleFileDiags(
          `{{ readDep }}
           <button (click)="readDep = 1"></button>
           {{ writeDep }}
           <button (click)="writeDep = 1"></button>
           <button (click)="writeDep += 1"></button>`,
          `export class TestCmp {
            private _a = 0;
            /** @deprecated Old getter. */
            get readDep() { return this._a; }
            set readDep(v: number) { this._a = v; }

            private _b = 0;
            get writeDep() { return this._b; }
            /** @deprecated Old setter. */
            set writeDep(v: number) { this._b = v; }
          }`,
        );
        expect(diags.length).toBe(3);
        expect(diags[0].messageText).toContain(`The property 'readDep' is deprecated: Old getter.`);
        expect(diags[1].messageText).toContain(
          `The property 'writeDep' is deprecated: Old setter.`,
        );
        expect(diags[2].messageText).toContain(
          `The property 'writeDep' is deprecated: Old setter.`,
        );
      });

      it('reports deprecated enum member', () => {
        const diags = getSingleFileDiags(
          `{{ Status.OLD }} {{ Status.CURRENT }}`,
          `enum Status {
            /** @deprecated Use CURRENT. */
            OLD,
            CURRENT,
          }
          export class TestCmp {
            Status = Status;
          }`,
        );
        expect(diags.length).toBe(1);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('OLD');
        expect(diags[0].messageText).toContain(`The property 'OLD' is deprecated: Use CURRENT.`);
      });

      it('reports inherited deprecated property and method', () => {
        const diags = getSingleFileDiags(
          `{{ baseProp }} {{ baseMethod() }}`,
          `class BaseCmp {
            /** @deprecated Old base prop. */
            baseProp = '';
            /** @deprecated Old base method. */
            baseMethod() { return 1; }
          }
          export class TestCmp extends BaseCmp {}`,
        );
        expect(diags.length).toBe(2);
        expect(diags[0].messageText).toContain(
          `The property 'baseProp' is deprecated: Old base prop.`,
        );
        expect(diags[1].messageText).toContain(
          `The method 'baseMethod' is deprecated: Old base method.`,
        );
      });

      it('reports re-exported aliased deprecated symbol', () => {
        const diags = getDiags([
          {
            fileName: absoluteFrom('/main.ts'),
            templates: {'TestCmp': `{{ ns.ALIASED_OLD_VALUE }}`},
            source: `import * as Reexport from './reexport';
            export class TestCmp {
              readonly ns = Reexport;
            }`,
          },
          {
            fileName: absoluteFrom('/reexport.ts'),
            source: `export {OLD_VALUE as ALIASED_OLD_VALUE} from './old';`,
          },
          {
            fileName: absoluteFrom('/old.ts'),
            source: `/** @deprecated Use NEW_VALUE. */
            export const OLD_VALUE = 'x';`,
          },
        ]);
        expect(diags.length).toBe(1);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('ALIASED_OLD_VALUE');
        expect(diags[0].messageText).toContain('is deprecated: Use NEW_VALUE.');
      });
    });

    describe('JSDoc message formatting', () => {
      it('handles bare @deprecated and multiline reason', () => {
        const diags = getSingleFileDiags(
          `{{ bare }} {{ multi }}`,
          `export class TestCmp {
            /** @deprecated */
            bare = 1;
            /**
             * @deprecated Use newMulti instead.
             * Will be removed in v24.
             */
            multi = 2;
          }`,
        );
        expect(diags.length).toBe(2);
        expect(diags[0].messageText).toBe(
          formatExtendedError(
            ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE,
            `The property 'bare' is deprecated.`,
          ),
        );
        expect(diags[1].messageText).toContain('Use newMulti instead.');
        expect(diags[1].messageText).toContain('Will be removed in v24.');
      });
    });

    describe('false-positive guards', () => {
      it('does not report non-deprecated symbols', () => {
        const diags = getSingleFileDiags(
          `<good-cmp goodDir [value]="prop" (changed)="method()">{{ prop | goodPipe }}</good-cmp>`,
          `import {input, output} from '@angular/core';
          export class GoodCmp {
            readonly value = input<string>('');
            readonly changed = output<void>();
          }
          export class GoodDir {}
          export class GoodPipe {
            transform(v: string): string { return v; }
          }
          export class TestCmp {
            prop = '';
            method() {}
          }`,
          [
            {
              type: 'directive',
              name: 'GoodCmp',
              selector: 'good-cmp',
              isComponent: true,
              inputs: {
                value: {
                  classPropertyName: 'value',
                  bindingPropertyName: 'value',
                  required: false,
                  isSignal: true,
                  transform: null,
                },
              },
              outputs: {changed: 'changed'},
            },
            {
              type: 'directive',
              name: 'GoodDir',
              selector: '[goodDir]',
            },
            {
              type: 'pipe',
              name: 'GoodPipe',
              pipeName: 'goodPipe',
            },
          ],
        );
        expect(diags.length).toBe(0);
      });

      it('does not report non-deprecated property whose type is a deprecated interface or class', () => {
        const diags = getSingleFileDiags(
          `{{ data.name }} {{ instance.label }}`,
          `/** @deprecated Deprecated type only. */
          interface DeprecatedInterface {
            name: string;
          }
          /** @deprecated Deprecated class only. */
          class DeprecatedClass {
            label = '';
          }
          export class TestCmp {
            data: DeprecatedInterface = {name: 'ok'};
            instance = new DeprecatedClass();
          }`,
        );
        expect(diags.length).toBe(0);
      });

      it('only warns at the deprecated source for @let and @for variables', () => {
        const diags = getSingleFileDiags(
          `@let alias = oldProp;
           {{ alias }}
           {{ alias }}
           @for (item of oldList; track item) {
             {{ item }}
           }`,
          `export class TestCmp {
            /** @deprecated Use newProp. */
            oldProp = 'hi';
            /** @deprecated Use newList. */
            oldList = ['a'];
          }`,
        );
        expect(diags.length).toBe(2);
        expect(getSourceCodeForDiagnostic(diags[0])).toBe('oldProp');
        expect(getSourceCodeForDiagnostic(diags[1])).toBe('oldList');
      });
    });
  });
});
