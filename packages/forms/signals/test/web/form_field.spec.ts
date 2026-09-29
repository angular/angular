/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  booleanAttribute,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  Directive,
  ElementRef,
  ErrorHandler,
  EventEmitter,
  inject,
  Injector,
  input,
  Input,
  inputBinding,
  model,
  numberAttribute,
  output,
  Output,
  provideZonelessChangeDetection,
  resource,
  signal,
  viewChild,
  viewChildren,
  ViewContainerRef,
  ViewEncapsulation,
  ɵChangeDetectionScheduler,
} from '@angular/core';
import {TestBed} from '@angular/core/testing';

function isFirefox() {
  const userAgent = navigator.userAgent.toLowerCase();
  if (userAgent.indexOf('firefox') != -1) {
    return true;
  }
  return false;
}

import {NG_STATUS_CLASSES} from '../../compat/public_api';
import {
  applyEach,
  debounce,
  disabled,
  form,
  FormField,
  hidden,
  max,
  maxDate,
  maxLength,
  min,
  minDate,
  minLength,
  pattern,
  provideSignalFormsConfig,
  readonly,
  required,
  requiredError,
  validateAsync,
  transformedValue,
  type DisabledReason,
  type Field,
  type FormCheckboxControl,
  type FormValueControl,
  type ValidationError,
  type WithOptionalFieldTree,
} from '../../public_api';
import {act} from '@angular/private/testing';
import {InputValidityMonitor} from '../../src/directive/input_validity_monitor';
import {TestInputValidityMonitor} from './test_input_validity_monitor';

function configureTestValidityMonitor() {
  TestBed.configureTestingModule({
    providers: [
      TestInputValidityMonitor,
      {provide: InputValidityMonitor, useExisting: TestInputValidityMonitor},
    ],
  });
  return TestBed.inject(TestInputValidityMonitor);
}

@Component({
  selector: 'string-control',
  template: `<input [formField]="formField()" />`,
  imports: [FormField],
})
class TestStringControl {
  readonly formField = input.required<Field<string>>();
  readonly fieldDirective = viewChild.required(FormField);
}

describe('field directive', () => {
  describe('field input', () => {
    it('should bind new field to control when changed', () => {
      @Component({
        imports: [FormField],
        template: `<input [formField]="formField()" />`,
      })
      class TestCmp {
        readonly model = signal({x: 'a', y: 'b'});
        readonly f = form(this.model);
        readonly formField = signal(this.f.x);
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const component = fixture.componentInstance;
      const input = fixture.nativeElement.firstChild as HTMLInputElement;
      expect(input.value).toBe('a');

      act(() => component.formField.set(component.f.y));
      expect(input.value).toBe('b');
    });

    it('should update new field when change value changes', () => {
      @Component({
        imports: [FormField],
        template: `<input [formField]="field()" />`,
      })
      class TestCmp {
        readonly model = signal({x: 'a', y: 'b'});
        readonly f = form(this.model);
        readonly field = signal(this.f.x);
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const component = fixture.componentInstance;
      const input = fixture.nativeElement.firstChild as HTMLInputElement;

      act(() => {
        component.field.set(component.f.y);
      });
      act(() => {
        input.value = 'c';
        input.dispatchEvent(new Event('input'));
      });
      expect(component.model()).toEqual({x: 'a', y: 'c'});
    });

    it('should update field value before template (input) listener fires', () => {
      @Component({
        imports: [FormField],
        template: `<input [formField]="f.x" (input)="onInput()" />`,
      })
      class TestCmp {
        readonly model = signal({x: 'a'});
        readonly f = form(this.model);
        observedDuringInput: string | undefined;

        onInput() {
          this.observedDuringInput = this.f.x().value();
        }
      }
      const fixture = act(() => TestBed.createComponent(TestCmp));
      const component = fixture.componentInstance;
      const input = fixture.nativeElement.firstChild as HTMLInputElement;

      act(() => {
        input.value = 'b';
        input.dispatchEvent(new Event('input'));
      });
      expect(component.observedDuringInput).toBe('b');
      expect(component.model()).toEqual({x: 'b'});
    });
  });

  describe('host directive mapping', () => {
    it('should bind to a host directive that maps state/stateChange to value/valueChange', () => {
      @Directive()
      class MyStateDir {
        readonly state = model.required<string>();
      }

      @Component({
        selector: 'custom-control',
        template: '',
        hostDirectives: [
          {
            directive: MyStateDir,
            inputs: ['state: value'],
            outputs: ['stateChange: valueChange'],
          },
        ],
      })
      class CustomControl {}

      @Component({
        imports: [FormField, CustomControl],
        template: `<custom-control [formField]="f" />`,
      })
      class TestCmp {
        readonly f = form(signal('initial'));
        readonly stateDir = viewChild.required(MyStateDir);
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const component = fixture.componentInstance;

      expect(component.stateDir().state()).toBe('initial');

      act(() => component.stateDir().state.set('updated'));
      expect(component.f().value()).toBe('updated');

      act(() => component.f().value.set('new'));
      expect(component.stateDir().state()).toBe('new');
    });
  });

  describe('properties', () => {
    describe('dirty', () => {
      it('should bind to custom control', () => {
        @Component({
          selector: 'custom-control',
          template: '<input #i [value]="value()" (input)="value.set(i.value)" />',
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly dirty = input.required<boolean>();
        }

        @Component({
          template: ` <custom-control [formField]="f" /> `,
          imports: [CustomControl, FormField],
        })
        class TestCmp {
          readonly data = signal('');
          readonly f = form(this.data);
          readonly customControl = viewChild.required(CustomControl);
        }

        const comp = act(() => TestBed.createComponent(TestCmp)).componentInstance;
        expect(comp.customControl().dirty()).toBe(false);
        act(() => comp.f().markAsDirty());
        expect(comp.customControl().dirty()).toBe(true);
      });

      it('should bind to a custom control when composed as a host directive', () => {
        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [{directive: FormField, inputs: ['formField']}],
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly dirty = input.required<boolean>();
        }

        @Component({
          template: ` <custom-control [formField]="f" /> `,
          imports: [CustomControl],
        })
        class TestCmp {
          readonly data = signal('');
          readonly f = form(this.data);
          readonly customControl = viewChild.required(CustomControl);
        }

        const comp = act(() => TestBed.createComponent(TestCmp)).componentInstance;
        expect(comp.customControl().dirty()).toBe(false);
        act(() => comp.f().markAsDirty());
        expect(comp.customControl().dirty()).toBe(true);
      });

      it('should bind to directive input on native control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly dirty = input.required<boolean>();
        }

        @Component({
          imports: [FormField, TestDir],
          template: `<input [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly data = signal('');
          readonly f = form(this.data);
          readonly dir = viewChild.required(TestDir);
        }

        const comp = act(() => TestBed.createComponent(TestCmp)).componentInstance;
        expect(comp.dir().dirty()).toBe(false);
        act(() => comp.f().markAsDirty());
        expect(comp.dir().dirty()).toBe(true);
      });

      it('should bind to directive input on custom control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly dirty = input.required<boolean>();
        }

        @Component({
          selector: 'custom-control',
          template: '',
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
        }

        @Component({
          imports: [FormField, TestDir, CustomControl],
          template: `<custom-control [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly data = signal('');
          readonly f = form(this.data);
          readonly dir = viewChild.required(TestDir);
        }

        const comp = act(() => TestBed.createComponent(TestCmp)).componentInstance;
        expect(comp.dir().dirty()).toBe(false);
        act(() => comp.f().markAsDirty());
        expect(comp.dir().dirty()).toBe(true);
      });

      it('should be reset when field changes on custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly dirty = input.required<boolean>();
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal({x: '', y: ''}));
          readonly field = signal(this.f.x);
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;

        act(() => component.f.x().markAsDirty());
        expect(component.customControl().dirty()).toBe(true);

        act(() => component.field.set(component.f.y));
        expect(component.customControl().dirty()).toBe(false);
      });
    });

    describe('disabled', () => {
      it('should bind to native control', () => {
        @Component({
          imports: [FormField],
          template: `<input [formField]="f" />`,
        })
        class TestCmp {
          readonly disabled = signal(false);
          readonly f = form(signal(''), (p) => {
            disabled(p, {when: this.disabled});
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const input = fixture.nativeElement.firstChild;
        expect(input.disabled).toBe(false);

        act(() => fixture.componentInstance.disabled.set(true));
        expect(input.disabled).toBe(true);
      });

      it('should bind to a custom control host directive', () => {
        @Directive()
        class CustomControlDir implements FormValueControl<boolean> {
          readonly value = model(false);
          readonly disabled = input(false);
        }

        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [
            {directive: CustomControlDir, inputs: ['disabled', 'value'], outputs: ['valueChange']},
          ],
        })
        class CustomControl {}

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly disabled = signal(false);
          readonly f = form(signal(false), (p) => {
            disabled(p, {when: this.disabled});
          });
          readonly customControl = viewChild.required(CustomControlDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().disabled()).toBe(false);

        act(() => component.disabled.set(true));
        expect(component.customControl().disabled()).toBe(true);
      });

      it('should bind to a custom control with transitive host directives', () => {
        @Directive()
        class BaseControlDir implements FormValueControl<boolean> {
          readonly value = model(false);
          readonly disabled = input(false);
        }

        @Directive({
          hostDirectives: [
            {directive: BaseControlDir, inputs: ['disabled', 'value'], outputs: ['valueChange']},
          ],
        })
        class IntermediaryDir {}

        @Component({
          selector: 'custom-transitive-control',
          template: '',
          hostDirectives: [IntermediaryDir],
        })
        class CustomControl {}

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-transitive-control [formField]="f" />`,
        })
        class TestCmp {
          readonly disabled = signal(false);
          readonly f = form(signal(false), (p) => {
            disabled(p, {when: this.disabled});
          });
          readonly customControl = viewChild.required(BaseControlDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().disabled()).toBe(false);

        act(() => component.disabled.set(true));
        expect(component.customControl().disabled()).toBe(true);
      });

      it('should bind to a custom control when composed as a host directive', () => {
        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [{directive: FormField, inputs: ['formField']}],
        })
        class CustomControl implements FormValueControl<boolean> {
          readonly value = model(false);
          readonly disabled = input(false);
        }

        @Component({
          template: ` <custom-control [formField]="f" /> `,
          imports: [CustomControl],
        })
        class TestCmp {
          readonly disabled = signal(false);
          readonly f = form(signal(false), (p) => {
            disabled(p, {when: this.disabled});
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const comp = act(() => TestBed.createComponent(TestCmp)).componentInstance;
        expect(comp.customControl().disabled()).toBe(false);
        act(() => comp.disabled.set(true));
        expect(comp.customControl().disabled()).toBe(true);
      });

      it('should bind to custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<boolean> {
          readonly value = model(false);
          readonly disabled = input(false);
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly disabled = signal(false);
          readonly f = form(signal(false), (p) => {
            disabled(p, {when: this.disabled});
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().disabled()).toBe(false);

        act(() => component.disabled.set(true));
        expect(component.customControl().disabled()).toBe(true);
      });

      it('should bind to native control host of custom control without input', () => {
        @Component({selector: 'input[custom]', template: ``})
        class CustomControl implements FormValueControl<boolean> {
          readonly value = model(false);
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<input custom [formField]="f" />`,
        })
        class TestCmp {
          readonly disabled = signal(false);
          readonly f = form(signal(false), (p) => {
            disabled(p, {when: this.disabled});
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
        expect(input.disabled).toBe(false);

        act(() => component.disabled.set(true));
        expect(input.disabled).toBe(true);
      });

      it('should bind to directive input on native control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly disabled = input.required<boolean>();
        }

        @Component({
          imports: [FormField, TestDir],
          template: `<input [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly disabled = signal(false);
          readonly f = form(signal(''), (p) => {
            disabled(p, {when: this.disabled});
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.disabled()).toBe(false);

        act(() => fixture.componentInstance.disabled.set(true));
        expect(dir.disabled()).toBe(true);
      });

      it('should bind to directive input on custom control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly disabled = input.required<boolean>();
        }

        @Component({selector: 'input[custom]', template: ``})
        class CustomControl implements FormValueControl<boolean> {
          readonly value = model(false);
        }

        @Component({
          imports: [FormField, TestDir, CustomControl],
          template: `<input custom [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly disabled = signal(false);
          readonly f = form(signal(false), (p) => {
            disabled(p, {when: this.disabled});
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();
        const element = fixture.nativeElement.querySelector('input') as HTMLInputElement;

        expect(dir.disabled()).toBe(false);
        expect(element.disabled).toBe(false);

        act(() => fixture.componentInstance.disabled.set(true));
        expect(dir.disabled()).toBe(true);
        expect(element.disabled).toBe(true);
      });

      it('should be reset when field changes on native control', () => {
        @Component({
          imports: [FormField],
          template: `<input [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal({x: 'a', y: 'b'}), (p) => {
            disabled(p.x);
          });
          readonly field = signal(this.f.x);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        const input = fixture.nativeElement.firstChild as HTMLInputElement;
        expect(input.disabled).toBe(true);

        act(() => component.field.set(component.f.y));
        expect(input.disabled).toBe(false);
      });

      it('should be reset when field changes on custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly disabled = input<boolean>(true);
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal({x: 'a', y: 'b'}), (p) => {
            disabled(p.x);
          });
          readonly field = signal(this.f.x);
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().disabled()).toBe(true);

        act(() => component.field.set(component.f.y));
        expect(component.customControl().disabled()).toBe(false);
      });

      it('should allow custom control inputs to have a transform', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly disabled = input(false, {transform: booleanAttribute});
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly disabled = signal(false);
          readonly f = form(signal(''), (p) => {
            disabled(p, {when: this.disabled});
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().disabled()).toBe(false);

        act(() => component.disabled.set(true));
        expect(component.customControl().disabled()).toBe(true);
      });
    });

    describe('disabledReasons', () => {
      it('should bind to a custom control host directive', () => {
        @Directive()
        class CustomControlDir implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly disabledReasons =
            input.required<readonly WithOptionalFieldTree<DisabledReason>[]>();
        }

        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [
            {
              directive: CustomControlDir,
              inputs: ['disabledReasons', 'value'],
              outputs: ['valueChange'],
            },
          ],
        })
        class CustomControl {}

        @Component({
          template: ` <custom-control [formField]="f" /> `,
          imports: [CustomControl, FormField],
        })
        class TestCmp {
          readonly data = signal('');
          readonly f = form(this.data, (p) => {
            disabled(p, {when: () => 'Currently unavailable'});
          });
          readonly customControl = viewChild.required(CustomControlDir);
        }

        const comp = act(() => TestBed.createComponent(TestCmp)).componentInstance;

        expect(comp.customControl().disabledReasons()).toEqual([
          {message: 'Currently unavailable', fieldTree: comp.f},
        ]);
      });

      it('should bind to a custom control when composed as a host directive', () => {
        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [{directive: FormField, inputs: ['formField']}],
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly disabledReasons =
            input.required<readonly WithOptionalFieldTree<DisabledReason>[]>();
        }

        @Component({
          template: ` <custom-control [formField]="f" /> `,
          imports: [CustomControl],
        })
        class TestCmp {
          readonly data = signal('');
          readonly f = form(this.data, (p) => {
            disabled(p, {when: () => 'Currently unavailable'});
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const comp = act(() => TestBed.createComponent(TestCmp)).componentInstance;

        expect(comp.customControl().disabledReasons()).toEqual([
          {message: 'Currently unavailable', fieldTree: comp.f},
        ]);
      });

      it('should bind to custom control', () => {
        @Component({
          selector: 'custom-control',
          template: '<input #i [value]="value()" (input)="value.set(i.value)" />',
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly disabledReasons =
            input.required<readonly WithOptionalFieldTree<DisabledReason>[]>();
        }

        @Component({
          template: ` <custom-control [formField]="f" /> `,
          imports: [CustomControl, FormField],
        })
        class TestCmp {
          readonly data = signal('');
          readonly f = form(this.data, (p) => {
            disabled(p, {when: () => 'Currently unavailable'});
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const comp = act(() => TestBed.createComponent(TestCmp)).componentInstance;

        expect(comp.customControl().disabledReasons()).toEqual([
          {message: 'Currently unavailable', fieldTree: comp.f},
        ]);
      });

      it('should bind to directive input on native control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly disabledReasons =
            input.required<readonly WithOptionalFieldTree<DisabledReason>[]>();
        }

        @Component({
          imports: [FormField, TestDir],
          template: `<input [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly disabled = signal(false);
          readonly f = form(signal(''), (p) => {
            disabled(p, {
              when: () => {
                return this.disabled() ? 'b' : false;
              },
            });
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.disabledReasons()).toEqual([]);

        act(() => fixture.componentInstance.disabled.set(true));
        expect(dir.disabledReasons()).toEqual([
          {message: 'b', fieldTree: fixture.componentInstance.f},
        ]);
      });

      it('should bind to directive input on custom control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly disabledReasons =
            input.required<readonly WithOptionalFieldTree<DisabledReason>[]>();
        }

        @Component({
          selector: 'custom-control',
          template: '',
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
        }

        @Component({
          imports: [FormField, TestDir, CustomControl],
          template: `<custom-control [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly disabled = signal(false);
          readonly f = form(signal(''), (p) => {
            disabled(p, {
              when: () => {
                return this.disabled() ? 'b' : false;
              },
            });
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.disabledReasons()).toEqual([]);

        act(() => fixture.componentInstance.disabled.set(true));
        expect(dir.disabledReasons()).toEqual([
          {message: 'b', fieldTree: fixture.componentInstance.f},
        ]);
      });

      it('should be reset when field changes on custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly disabledReasons =
            input.required<readonly WithOptionalFieldTree<DisabledReason>[]>();
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal({x: '', y: ''}), (p) => {
            disabled(p.x, {when: () => 'Currently unavailable'});
          });
          readonly field = signal(this.f.x);
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;

        expect(component.customControl().disabledReasons()).toEqual([
          {message: 'Currently unavailable', fieldTree: component.f.x},
        ]);

        act(() => component.field.set(component.f.y));
        expect(component.customControl().disabledReasons()).toEqual([]);
      });
    });

    describe('errors', () => {
      it('should bind to a custom control host directive', () => {
        @Directive()
        class CustomControlDir implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly errors = input.required<readonly WithOptionalFieldTree<ValidationError>[]>();
        }

        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [
            {directive: CustomControlDir, inputs: ['errors', 'value'], outputs: ['valueChange']},
          ],
        })
        class CustomControl {}

        @Component({
          template: ` <custom-control [formField]="f" /> `,
          imports: [CustomControl, FormField],
        })
        class TestCmp {
          readonly data = signal('');
          readonly f = form(this.data, (p) => {
            required(p);
          });
          readonly customControl = viewChild.required(CustomControlDir);
        }

        const comp = act(() => TestBed.createComponent(TestCmp)).componentInstance;
        expect(comp.customControl().errors()).toEqual([requiredError({fieldTree: comp.f})]);

        act(() => comp.f().value.set('valid'));
        expect(comp.customControl().errors()).toEqual([]);
      });

      it('should bind to a custom control when composed as a host directive', () => {
        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [{directive: FormField, inputs: ['formField']}],
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly errors = input.required<readonly WithOptionalFieldTree<ValidationError>[]>();
        }

        @Component({
          template: ` <custom-control [formField]="f" /> `,
          imports: [CustomControl],
        })
        class TestCmp {
          readonly data = signal('');
          readonly f = form(this.data, (p) => {
            required(p);
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const comp = act(() => TestBed.createComponent(TestCmp)).componentInstance;
        expect(comp.customControl().errors()).toEqual([requiredError({fieldTree: comp.f})]);

        act(() => comp.f().value.set('valid'));
        expect(comp.customControl().errors()).toEqual([]);
      });

      it('should bind to custom control', () => {
        @Component({
          selector: 'custom-control',
          template: '<input #i [value]="value()" (input)="value.set(i.value)" />',
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly errors = input.required<readonly WithOptionalFieldTree<ValidationError>[]>();
        }

        @Component({
          template: ` <custom-control [formField]="f" /> `,
          imports: [CustomControl, FormField],
        })
        class TestCmp {
          readonly data = signal('');
          readonly f = form(this.data, (p) => {
            required(p);
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const comp = act(() => TestBed.createComponent(TestCmp)).componentInstance;
        expect(comp.customControl().errors()).toEqual([requiredError({fieldTree: comp.f})]);

        act(() => comp.f().value.set('valid'));
        expect(comp.customControl().errors()).toEqual([]);
      });

      it('should bind to directive input on native control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly errors = input.required<readonly WithOptionalFieldTree<ValidationError>[]>();
        }

        @Component({
          imports: [FormField, TestDir],
          template: `<input [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly required = signal(false);
          readonly f = form(signal(''), (p) => {
            required(p, {when: this.required});
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.errors()).toEqual([]);

        act(() => fixture.componentInstance.required.set(true));
        expect(dir.errors()).toEqual([requiredError({fieldTree: fixture.componentInstance.f})]);
      });

      it('should bind to directive input on custom control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly errors = input.required<readonly WithOptionalFieldTree<ValidationError>[]>();
        }

        @Component({
          selector: 'custom-control',
          template: '',
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
        }

        @Component({
          imports: [FormField, TestDir, CustomControl],
          template: `<custom-control [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly required = signal(false);
          readonly f = form(signal(''), (p) => {
            required(p, {when: this.required});
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.errors()).toEqual([]);

        act(() => fixture.componentInstance.required.set(true));
        expect(dir.errors()).toEqual([requiredError({fieldTree: fixture.componentInstance.f})]);
      });

      it('should be reset when field changes on custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly errors = input.required<readonly WithOptionalFieldTree<ValidationError>[]>();
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal({x: '', y: ''}), (p) => {
            required(p.x);
          });
          readonly field = signal(this.f.x);
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;

        expect(component.customControl().errors()).toEqual([
          requiredError({fieldTree: component.f.x}),
        ]);

        act(() => component.field.set(component.f.y));
        expect(component.customControl().errors()).toEqual([]);
      });
    });

    describe('hidden', () => {
      it('should bind to a custom control host directive', () => {
        @Directive()
        class CustomControlDir implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly hidden = input.required<boolean>();
        }

        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [
            {directive: CustomControlDir, inputs: ['hidden', 'value'], outputs: ['valueChange']},
          ],
        })
        class CustomControl {}

        const visible = signal(false);

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal(''), (p) => {
            hidden(p, {when: () => !visible()});
          });
          readonly field = signal(this.f);
          readonly customControl = viewChild.required(CustomControlDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().hidden()).toBe(true);

        act(() => visible.set(true));
        expect(component.customControl().hidden()).toBe(false);
      });

      it('should bind to a custom control when composed as a host directive', () => {
        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [{directive: FormField, inputs: ['formField']}],
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly hidden = input.required<boolean>();
        }

        const visible = signal(false);

        @Component({
          imports: [CustomControl],
          template: `<custom-control [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal(''), (p) => {
            hidden(p, {when: () => !visible()});
          });
          readonly field = signal(this.f);
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().hidden()).toBe(true);

        act(() => visible.set(true));
        expect(component.customControl().hidden()).toBe(false);
      });

      it('should bind to a custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly hidden = input.required<boolean>();
        }

        const visible = signal(false);

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal(''), (p) => {
            hidden(p, {when: () => !visible()});
          });
          readonly field = signal(this.f);
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().hidden()).toBe(true);

        act(() => visible.set(true));
        expect(component.customControl().hidden()).toBe(false);
      });

      it('should bind to directive input on native control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly hidden = input.required<boolean>();
        }

        @Component({
          imports: [FormField, TestDir],
          template: `<input [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly hidden = signal(false);
          readonly f = form(signal(''), (p) => {
            hidden(p, {when: this.hidden});
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.hidden()).toBe(false);

        act(() => fixture.componentInstance.hidden.set(true));
        expect(dir.hidden()).toBe(true);
      });

      it('should bind to directive input on custom control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly hidden = input.required<boolean>();
        }

        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
        }

        @Component({
          imports: [FormField, TestDir, CustomControl],
          template: `<custom-control [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly hidden = signal(false);
          readonly f = form(signal(''), (p) => {
            hidden(p, {when: this.hidden});
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.hidden()).toBe(false);

        act(() => fixture.componentInstance.hidden.set(true));
        expect(dir.hidden()).toBe(true);
      });

      it('should be reset when field changes on custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly hidden = input.required<boolean>();
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal({x: 'a', y: 'b'}), (p) => {
            hidden(p.x, {when: () => true});
          });
          readonly field = signal(this.f.x);
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().hidden()).toBe(true);

        act(() => component.field.set(component.f.y));
        expect(component.customControl().hidden()).toBe(false);
      });

      it('should warn when a hidden field is rendered', () => {
        const warnSpy = spyOn(console, 'warn');
        @Component({
          imports: [FormField],
          template: `<input [formField]="f" />`,
        })
        class TestCmp {
          readonly f = form(signal(''), (p) => {
            hidden(p, {when: () => true});
          });
        }

        act(() => TestBed.createComponent(TestCmp));
        expect(warnSpy).toHaveBeenCalledWith(
          jasmine.stringMatching(/Field '.*' is hidden but is being rendered/),
        );
      });

      it('should not warn when a hidden field is guarded by @if', () => {
        const isHidden = signal(false);
        const warnSpy = spyOn(console, 'warn');
        @Component({
          imports: [FormField],
          template: `
            @if (!f().hidden()) {
              <input [formField]="f" />
            }
          `,
        })
        class TestCmp {
          readonly f = form(signal(''), (p) => {
            hidden(p, {when: isHidden});
          });
        }

        act(() => TestBed.createComponent(TestCmp));
        expect(warnSpy).not.toHaveBeenCalled();

        act(() => isHidden.set(true));
        expect(warnSpy).not.toHaveBeenCalled();

        act(() => isHidden.set(false));
        expect(warnSpy).not.toHaveBeenCalled();
      });
    });

    describe('invalid', () => {
      it('should bind to a custom control host directive', () => {
        @Directive()
        class CustomControlDir implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly invalid = input.required<boolean>();
        }

        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [
            {directive: CustomControlDir, inputs: ['invalid', 'value'], outputs: ['valueChange']},
          ],
        })
        class CustomControl {}

        @Component({
          template: ` <custom-control [formField]="f" /> `,
          imports: [CustomControl, FormField],
        })
        class TestCmp {
          readonly data = signal('');
          readonly f = form(this.data, (p) => {
            required(p);
          });
          readonly customControl = viewChild.required(CustomControlDir);
        }

        const comp = act(() => TestBed.createComponent(TestCmp)).componentInstance;
        expect(comp.customControl().invalid()).toBe(true);
        act(() => comp.f().value.set('valid'));
        expect(comp.customControl().invalid()).toBe(false);
      });

      it('should bind to a custom control when composed as a host directive', () => {
        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [{directive: FormField, inputs: ['formField']}],
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly invalid = input.required<boolean>();
        }

        @Component({
          template: ` <custom-control [formField]="f" /> `,
          imports: [CustomControl],
        })
        class TestCmp {
          readonly data = signal('');
          readonly f = form(this.data, (p) => {
            required(p);
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const comp = act(() => TestBed.createComponent(TestCmp)).componentInstance;
        expect(comp.customControl().invalid()).toBe(true);
        act(() => comp.f().value.set('valid'));
        expect(comp.customControl().invalid()).toBe(false);
      });

      it('should bind to custom control', () => {
        @Component({
          selector: 'custom-control',
          template: '<input #i [value]="value()" (input)="value.set(i.value)" />',
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly invalid = input.required<boolean>();
        }

        @Component({
          template: ` <custom-control [formField]="f" /> `,
          imports: [CustomControl, FormField],
        })
        class TestCmp {
          readonly data = signal('');
          readonly f = form(this.data, (p) => {
            required(p);
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const comp = act(() => TestBed.createComponent(TestCmp)).componentInstance;
        expect(comp.customControl().invalid()).toBe(true);
        act(() => comp.f().value.set('valid'));
        expect(comp.customControl().invalid()).toBe(false);
      });

      it('should bind to directive input on native control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly invalid = input.required<boolean>();
        }

        @Component({
          imports: [FormField, TestDir],
          template: `<input [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly invalid = signal(false);
          readonly f = form(signal(''), (p) => {
            required(p, {when: this.invalid});
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.invalid()).toBe(false);

        act(() => fixture.componentInstance.invalid.set(true));
        expect(dir.invalid()).toBe(true);
      });

      it('should bind to directive input on custom control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly invalid = input.required<boolean>();
        }

        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
        }

        @Component({
          imports: [FormField, TestDir, CustomControl],
          template: `<custom-control [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly invalid = signal(false);
          readonly f = form(signal(''), (p) => {
            required(p, {when: this.invalid});
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.invalid()).toBe(false);

        act(() => fixture.componentInstance.invalid.set(true));
        expect(dir.invalid()).toBe(true);
      });

      it('should be reset when field changes on custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly invalid = input.required<boolean>();
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal({x: '', y: 'valid'}), (p) => {
            required(p.x);
          });
          readonly field = signal(this.f.x);
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().invalid()).toBe(true);

        act(() => component.field.set(component.f.y));
        expect(component.customControl().invalid()).toBe(false);
      });
    });

    describe('name', () => {
      it('should bind to native control', () => {
        @Component({
          imports: [FormField],
          template: `
            @for (item of f; track item) {
              <input #control [formField]="item" />
              <span>{{ item().value() }}</span>
            }
          `,
        })
        class TestCmp {
          readonly f = form(signal(['a', 'b']), {name: 'root'});
          readonly controls = viewChildren<ElementRef<HTMLInputElement>>('control');
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        const control0 = component.controls()[0].nativeElement;
        const control1 = component.controls()[1].nativeElement;
        expect(control0.name).toBe('root.0');
        expect(control1.name).toBe('root.1');
      });

      it('should bind to a custom control host directive', () => {
        @Directive()
        class CustomControlDir implements FormValueControl<string> {
          readonly value = model('');
          readonly name = input('');
        }

        @Component({
          selector: 'custom-control',
          template: '{{ control.value() }}',
          hostDirectives: [
            {directive: CustomControlDir, inputs: ['name', 'value'], outputs: ['valueChange']},
          ],
        })
        class CustomControl {
          control = inject(CustomControlDir);
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `
            @for (item of f; track item) {
              <custom-control [formField]="item" />
            }
          `,
        })
        class TestCmp {
          readonly f = form(signal(['a', 'b']), {name: 'root'});
          readonly controls = viewChildren(CustomControlDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        const control0 = component.controls()[0];
        const control1 = component.controls()[1];
        expect(control0.name()).toBe('root.0');
        expect(control1.name()).toBe('root.1');
        expect(fixture.nativeElement.innerText).toBe('ab');
      });

      it('should bind to a custom control when composed as a host directive', () => {
        @Component({
          selector: 'custom-control',
          template: '{{ value() }}',
          hostDirectives: [{directive: FormField, inputs: ['formField']}],
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly name = input('');
        }

        @Component({
          imports: [CustomControl],
          template: `
            @for (item of f; track item) {
              <custom-control [formField]="item" />
            }
          `,
        })
        class TestCmp {
          readonly f = form(signal(['a', 'b']), {name: 'root'});
          readonly controls = viewChildren(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        const control0 = component.controls()[0];
        const control1 = component.controls()[1];
        expect(control0.name()).toBe('root.0');
        expect(control1.name()).toBe('root.1');
      });

      it('should bind to custom control', () => {
        @Component({selector: 'custom-control', template: `{{ value() }}`})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly name = input('');
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `
            @for (item of f; track item) {
              <custom-control [formField]="item" />
            }
          `,
        })
        class TestCmp {
          readonly f = form(signal(['a', 'b']), {name: 'root'});
          readonly controls = viewChildren(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        const control0 = component.controls()[0];
        const control1 = component.controls()[1];
        expect(control0.name()).toBe('root.0');
        expect(control1.name()).toBe('root.1');
        expect(fixture.nativeElement.innerText).toBe('ab');
      });

      it('should bind to native control host of custom control without input', () => {
        @Component({selector: 'input[custom]', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `
            @for (item of f; track item) {
              <input custom [formField]="item" />
            }
          `,
        })
        class TestCmp {
          readonly f = form(signal(['a', 'b']), {name: 'root'});
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const inputs = fixture.nativeElement.querySelectorAll('input');
        expect(inputs[0].name).toBe('root.0');
        expect(inputs[1].name).toBe('root.1');
      });

      it('should bind to directive input on native control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly name = input.required<string>();
        }

        @Component({
          imports: [FormField, TestDir],
          template: `<input [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly f = form(signal(''), {name: 'root'});
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.name()).toBe('root');
      });

      it('should bind to directive input on custom control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly name = input.required<string>();
        }

        @Component({selector: 'input[custom]', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
        }

        @Component({
          imports: [FormField, TestDir, CustomControl],
          template: `<input custom [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly f = form(signal(''), {name: 'root'});
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();
        const element = fixture.nativeElement.querySelector('input') as HTMLInputElement;

        expect(dir.name()).toBe('root');
        expect(element.name).toBe('root');
      });
    });

    describe('pending', () => {
      it('should bind to custom control', async () => {
        const {promise, resolve} = Promise.withResolvers<ValidationError[]>();

        @Component({
          selector: 'custom-control',
          template: '<input #i [value]="value()" (input)="value.set(i.value)" />',
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly pending = input.required<boolean>();
        }

        @Component({
          template: ` <custom-control [formField]="f" /> `,
          imports: [CustomControl, FormField],
        })
        class TestCmp {
          readonly data = signal('test');
          readonly f = form(this.data, (p) => {
            validateAsync(p, {
              params: () => [],
              factory: (params) =>
                resource({
                  params,
                  loader: () => promise,
                }),
              onSuccess: (results) => results,
              onError: () => null,
            });
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const comp = fixture.componentInstance;

        expect(comp.customControl().pending()).toBe(true);

        resolve([]);
        await promise;
        await fixture.whenStable();

        expect(comp.customControl().pending()).toBe(false);
      });

      it('should bind to a custom control when composed as a host directive', async () => {
        const {promise, resolve} = Promise.withResolvers<ValidationError[]>();

        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [{directive: FormField, inputs: ['formField']}],
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly pending = input.required<boolean>();
        }

        @Component({
          template: ` <custom-control [formField]="f" /> `,
          imports: [CustomControl],
        })
        class TestCmp {
          readonly data = signal('test');
          readonly f = form(this.data, (p) => {
            validateAsync(p, {
              params: () => [],
              factory: (params) =>
                resource({
                  params,
                  loader: () => promise,
                }),
              onSuccess: (results) => results,
              onError: () => null,
            });
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const comp = fixture.componentInstance;

        expect(comp.customControl().pending()).toBe(true);

        resolve([]);
        await promise;
        await fixture.whenStable();

        expect(comp.customControl().pending()).toBe(false);
      });

      it('should be reset when field changes on custom control', async () => {
        const {promise, resolve} = Promise.withResolvers<ValidationError[]>();

        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
          readonly pending = input.required<boolean>();
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal({x: '', y: ''}), (p) => {
            validateAsync(p.x, {
              params: () => [],
              factory: (params) =>
                resource({
                  params,
                  loader: () => promise,
                }),
              onSuccess: (results) => results,
              onError: () => null,
            });
          });
          readonly field = signal(this.f.x);
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;

        expect(component.customControl().pending()).toBe(true);

        act(() => component.field.set(component.f.y));
        expect(component.customControl().pending()).toBe(false);

        resolve([]);
        await promise;
        await fixture.whenStable();
        expect(component.customControl().pending()).toBe(false);
      });

      it('should bind to directive input on native control', async () => {
        const {promise, resolve} = Promise.withResolvers<ValidationError[]>();

        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly pending = input.required<boolean>();
        }

        @Component({
          imports: [FormField, TestDir],
          template: `<input [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly f = form(signal(''), (p) => {
            validateAsync(p, {
              params: () => [],
              factory: (params) =>
                resource({
                  params,
                  loader: () => promise,
                }),
              onSuccess: (results) => results,
              onError: () => null,
            });
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.pending()).toBe(true);
        resolve([]);
        await promise;
        await fixture.whenStable();
        expect(dir.pending()).toBe(false);
      });

      it('should bind to directive input on custom control', async () => {
        const {promise, resolve} = Promise.withResolvers<ValidationError[]>();

        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly pending = input.required<boolean>();
        }

        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model.required<string>();
        }

        @Component({
          imports: [FormField, TestDir, CustomControl],
          template: `<custom-control [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly f = form(signal(''), (p) => {
            validateAsync(p, {
              params: () => [],
              factory: (params) =>
                resource({
                  params,
                  loader: () => promise,
                }),
              onSuccess: (results) => results,
              onError: () => null,
            });
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.pending()).toBe(true);
        resolve([]);
        await promise;
        await fixture.whenStable();
        expect(dir.pending()).toBe(false);
      });
    });

    describe('readonly', () => {
      it('should bind to native control', () => {
        @Component({
          imports: [FormField],
          template: `<input [formField]="f" />`,
        })
        class TestCmp {
          readonly readonly = signal(true);
          readonly f = form(signal(''), (p) => {
            readonly(p, {when: this.readonly});
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLInputElement;
        expect(element.readOnly).toBe(true);

        act(() => fixture.componentInstance.readonly.set(false));
        expect(element.readOnly).toBe(false);
      });

      it('should bind to a custom control host directive', () => {
        @Directive()
        class CustomControlDir implements FormValueControl<string> {
          readonly value = model('');
          readonly readonly = input(false);
        }

        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [
            {directive: CustomControlDir, inputs: ['readonly', 'value'], outputs: ['valueChange']},
          ],
        })
        class CustomControl {}

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly readonly = signal(false);
          readonly f = form(signal(''), (p) => {
            readonly(p, {when: this.readonly});
          });
          readonly child = viewChild.required(CustomControlDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.child().readonly()).toBe(false);

        act(() => component.readonly.set(true));
        expect(component.child().readonly()).toBe(true);
      });

      it('should bind to a custom control when composed as a host directive', () => {
        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [{directive: FormField, inputs: ['formField']}],
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly readonly = input(false);
        }

        @Component({
          imports: [CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly readonly = signal(false);
          readonly f = form(signal(''), (p) => {
            readonly(p, {when: this.readonly});
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().readonly()).toBe(false);

        act(() => component.readonly.set(true));
        expect(component.customControl().readonly()).toBe(true);
      });

      it('should bind to custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly readonly = input(false);
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly readonly = signal(false);
          readonly f = form(signal(''), (p) => {
            readonly(p, {when: this.readonly});
          });
          readonly child = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.child().readonly()).toBe(false);

        act(() => component.readonly.set(true));
        expect(component.child().readonly()).toBe(true);
      });

      it('should bind to native control host of custom control without input', () => {
        @Component({selector: 'input[custom]', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<input custom [formField]="f" />`,
        })
        class TestCmp {
          readonly readonly = signal(false);
          readonly f = form(signal(''), (p) => {
            readonly(p, {when: this.readonly});
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
        expect(input.readOnly).toBe(false);

        act(() => component.readonly.set(true));
        expect(input.readOnly).toBe(true);
      });

      it('should bind to directive input on native control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly readonly = input.required<boolean>();
        }

        @Component({
          imports: [FormField, TestDir],
          template: `<input [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly readonly = signal(false);
          readonly f = form(signal(''), (p) => {
            readonly(p, {when: this.readonly});
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.readonly()).toBe(false);

        act(() => fixture.componentInstance.readonly.set(true));
        expect(dir.readonly()).toBe(true);
      });

      it('should bind to directive input on custom control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly readonly = input.required<boolean>();
        }

        @Component({selector: 'input[custom]', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
        }

        @Component({
          imports: [FormField, TestDir, CustomControl],
          template: `<input custom [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly readonly = signal(false);
          readonly f = form(signal(''), (p) => {
            readonly(p, {when: this.readonly});
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();
        const element = fixture.nativeElement.querySelector('input') as HTMLInputElement;

        expect(dir.readonly()).toBe(false);
        expect(element.readOnly).toBe(false);

        act(() => fixture.componentInstance.readonly.set(true));
        expect(dir.readonly()).toBe(true);
        expect(element.readOnly).toBe(true);
      });

      it('should be reset when field changes on native control', () => {
        @Component({
          imports: [FormField],
          template: `<input [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal({x: 'a', y: 'b'}), (p) => {
            readonly(p.x);
          });
          readonly field = signal(this.f.x);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        const input = fixture.nativeElement.firstChild as HTMLInputElement;
        expect(input.readOnly).toBe(true);

        act(() => component.field.set(component.f.y));
        expect(input.readOnly).toBe(false);
      });

      it('should be reset when field changes on custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly readonly = input<boolean>(true);
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal({x: 'a', y: 'b'}), (p) => {
            readonly(p.x);
          });
          readonly field = signal(this.f.x);
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().readonly()).toBe(true);

        act(() => component.field.set(component.f.y));
        expect(component.customControl().readonly()).toBe(false);
      });
    });

    describe('required', () => {
      it('should bind to native control', () => {
        @Component({
          imports: [FormField],
          template: `<input [formField]="f" />`,
        })
        class TestCmp {
          readonly required = signal(false);
          readonly f = form(signal(''), (p) => {
            required(p, {when: this.required});
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild;
        expect(element.required).toBe(false);

        act(() => fixture.componentInstance.required.set(true));
        expect(element.required).toBe(true);
      });

      it('should bind to a custom control host directive', () => {
        @Directive()
        class CustomControlDir implements FormValueControl<string> {
          readonly value = model('');
          readonly required = input(false);
        }

        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [
            {directive: CustomControlDir, inputs: ['required', 'value'], outputs: ['valueChange']},
          ],
        })
        class CustomControl {}

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly required = signal(false);
          readonly f = form(signal(''), (p) => {
            required(p, {when: this.required});
          });
          readonly customControl = viewChild.required(CustomControlDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().required()).toBe(false);

        act(() => component.required.set(true));
        expect(component.customControl().required()).toBe(true);
      });

      it('should bind to a custom control when composed as a host directive', () => {
        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [{directive: FormField, inputs: ['formField']}],
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly required = input(false);
        }

        @Component({
          imports: [CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly required = signal(false);
          readonly f = form(signal(''), (p) => {
            required(p, {when: this.required});
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().required()).toBe(false);

        act(() => component.required.set(true));
        expect(component.customControl().required()).toBe(true);
      });

      it('should bind to custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly required = input(false);
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly required = signal(false);
          readonly f = form(signal(''), (p) => {
            required(p, {when: this.required});
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().required()).toBe(false);

        act(() => component.required.set(true));
        expect(component.customControl().required()).toBe(true);
      });

      it('should bind to native control host of custom control without input', () => {
        @Component({selector: 'input[custom]', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<input custom [formField]="f" />`,
        })
        class TestCmp {
          readonly required = signal(false);
          readonly f = form(signal(''), (p) => {
            required(p, {when: this.required});
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
        expect(input.required).toBe(false);

        act(() => component.required.set(true));
        expect(input.required).toBe(true);
      });

      it('should bind to directive input on native control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly required = input.required<boolean>();
        }

        @Component({
          imports: [FormField, TestDir],
          template: `<input [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly required = signal(false);
          readonly f = form(signal(''), (p) => {
            required(p, {when: this.required});
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.required()).toBe(false);

        act(() => fixture.componentInstance.required.set(true));
        expect(dir.required()).toBe(true);
      });

      it('should bind to directive input on custom control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly required = input.required<boolean>();
        }

        @Component({selector: 'input[custom]', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
        }

        @Component({
          imports: [FormField, TestDir, CustomControl],
          template: `<input custom [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly required = signal(false);
          readonly f = form(signal(''), (p) => {
            required(p, {when: this.required});
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();
        const element = fixture.nativeElement.querySelector('input') as HTMLInputElement;

        expect(dir.required()).toBe(false);
        expect(element.required).toBe(false);

        act(() => fixture.componentInstance.required.set(true));
        expect(dir.required()).toBe(true);
        expect(element.required).toBe(true);
      });

      it('should be reset when field changes on native control', () => {
        @Component({
          imports: [FormField],
          template: `<input [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal({x: 'a', y: 'b'}), (p) => {
            required(p.x);
          });
          readonly field = signal(this.f.x);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        const input = fixture.nativeElement.firstChild as HTMLInputElement;
        expect(input.required).toBe(true);

        act(() => component.field.set(component.f.y));
        expect(input.required).toBe(false);
      });

      it('should be reset when field changes on custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly required = input<boolean>(true);
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal({x: 'a', y: 'b'}), (p) => {
            required(p.x);
          });
          readonly field = signal(this.f.x);
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().required()).toBe(true);

        act(() => component.field.set(component.f.y));
        expect(component.customControl().required()).toBe(false);
      });
    });

    describe('max', () => {
      it('should bind to native control', () => {
        @Component({
          imports: [FormField],
          template: `<input type="number" [formField]="f" />`,
        })
        class TestCmp {
          readonly max = signal(10);
          readonly f = form(signal<number | null>(5), (p) => {
            max(p, this.max);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLInputElement;
        expect(element.max).toBe('10');

        act(() => fixture.componentInstance.max.set(5));
        expect(element.max).toBe('5');
      });

      it('should bind maxDate to native control as string', () => {
        @Component({
          imports: [FormField],
          template: `<input type="date" [formField]="f" />`,
        })
        class TestCmp {
          readonly max = signal(new Date('2026-12-31'));
          readonly f = form(signal<Date | null>(new Date('2026-01-15')), (p) => {
            maxDate(p, this.max);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLInputElement;
        expect(element.max).toBe('2026-12-31');

        act(() => fixture.componentInstance.max.set(new Date('2026-11-01')));
        expect(element.max).toBe('2026-11-01');
      });

      // Firefox doesn't support <input type="month">
      (!isFirefox() ? it : xit)('should bind maxDate to native month control as string', () => {
        @Component({
          imports: [FormField],
          template: `<input type="month" [formField]="f" />`,
        })
        class TestCmp {
          readonly max = signal(new Date('2026-12-01'));
          readonly f = form(signal<Date | null>(new Date('2026-01-15')), (p) => {
            maxDate(p, this.max);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLInputElement;
        expect(element.max).toBe('2026-12');

        act(() => fixture.componentInstance.max.set(new Date('2026-11-01')));
        expect(element.max).toBe('2026-11');
      });

      it('should allow string binding to max in template', () => {
        @Component({
          imports: [FormField],
          template: `<input type="date" [formField]="f" max="2026-12-31" />`,
        })
        class TestCmp {
          readonly f = form(signal<Date | null>(new Date('2026-01-15')));
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLInputElement;
        expect(element.max).toBe('2026-12-31');
      });

      it('should allow string binding to max in template with dynamic type', () => {
        @Component({
          imports: [FormField],
          template: `<input [type]="inputType()" [formField]="f" max="2026-12-31" />`,
        })
        class TestCmp {
          readonly inputType = signal('date');
          readonly f = form(signal(new Date('2026-01-15')));
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLInputElement;
        expect(element.max).toBe('2026-12-31');
      });

      it('should bind max to custom control', () => {
        @Component({
          selector: 'custom-control',
          template: '',
        })
        class CustomControl implements FormValueControl<Date> {
          readonly value = model.required<Date>();
          readonly max = input<Date>();
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly max = signal(new Date('2026-12-31'));
          readonly f = form(signal(new Date('2026-01-15')), (p) => {
            maxDate(p, this.max);
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().max()).toEqual(new Date('2026-12-31'));
      });

      it('should validate max on native text input', async () => {
        @Component({
          imports: [FormField],
          template: `<input type="text" [formField]="f" />`,
        })
        class TestCmp {
          readonly f = form(signal<number | null>(5), (p) => {
            max(p, 10);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLInputElement;

        act(() => {
          element.value = '15';
          element.dispatchEvent(new Event('input'));
        });

        await fixture.whenStable();

        const component = fixture.componentInstance;
        expect(component.f().errors()).toEqual([jasmine.objectContaining({kind: 'max'})]);
      });

      it('should ignore empty input for max validation', async () => {
        @Component({
          imports: [FormField],
          template: `<input type="text" [formField]="f" />`,
        })
        class TestCmp {
          readonly f = form(signal<number | null>(5), (p) => {
            max(p, 10);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLInputElement;

        act(() => {
          element.value = '';
          element.dispatchEvent(new Event('input'));
        });

        await fixture.whenStable();

        const component = fixture.componentInstance;
        expect(component.f().value()).toBeNull();
        expect(component.f().errors()).toEqual([]);
      });

      it('should validate max on native date input', async () => {
        @Component({
          imports: [FormField],
          template: `<input type="date" [formField]="f" />`,
        })
        class TestCmp {
          readonly f = form(signal<Date | null>(new Date('2026-04-06')), (p) => {
            maxDate(p, new Date('2026-04-05'));
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLInputElement;

        await fixture.whenStable();
        const component = fixture.componentInstance;
        expect(component.f().errors()).toEqual([jasmine.objectContaining({kind: 'maxDate'})]);

        act(() => {
          element.value = '2026-04-04';
          element.dispatchEvent(new Event('input'));
        });

        await fixture.whenStable();

        expect(component.f().errors()).toEqual([]);
      });

      it('should bind to a custom control host directive', () => {
        @Directive()
        class CustomControlDir implements FormValueControl<number> {
          readonly value = model(0);
          readonly max = input<number>();
        }

        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [
            {directive: CustomControlDir, inputs: ['max', 'value'], outputs: ['valueChange']},
          ],
        })
        class CustomControl {}

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly max = signal(10);
          readonly f = form(signal(5), (p) => {
            max(p, this.max);
          });
          readonly customControl = viewChild.required(CustomControlDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().max()).toBe(10);

        act(() => component.max.set(5));
        expect(component.customControl().max()).toBe(5);
      });

      it('should bind to a custom control when composed as a host directive', () => {
        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [{directive: FormField, inputs: ['formField']}],
        })
        class CustomControl implements FormValueControl<number> {
          readonly value = model(0);
          readonly max = input<number>();
        }

        @Component({
          imports: [CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly max = signal(10);
          readonly f = form(signal(5), (p) => {
            max(p, this.max);
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().max()).toBe(10);

        act(() => component.max.set(5));
        expect(component.customControl().max()).toBe(5);
      });

      it('should bind to custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<number> {
          readonly value = model(0);
          readonly max = input<number>();
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly max = signal(10);
          readonly f = form(signal(5), (p) => {
            max(p, this.max);
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().max()).toBe(10);

        act(() => component.max.set(5));
        expect(component.customControl().max()).toBe(5);
      });

      it('should bind to native control host of custom control without input', () => {
        @Component({selector: 'input[custom]', template: ``})
        class CustomControl implements FormValueControl<number> {
          readonly value = model(0);
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<input custom type="number" [formField]="f" />`,
        })
        class TestCmp {
          readonly max = signal(10);
          readonly f = form(signal(5), (p) => {
            max(p, this.max);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
        expect(input.max).toBe('10');

        act(() => component.max.set(5));
        expect(input.max).toBe('5');
      });

      it('should be reset when field changes on native control', () => {
        @Component({
          imports: [FormField],
          template: `<input type="number" [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal<{x: number | null; y: number | null}>({x: 1, y: 2}), (p) => {
            max(p.x, 10);
          });
          readonly field = signal(this.f.x);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        const input = fixture.nativeElement.firstChild as HTMLInputElement;
        expect(input.max).toBe('10');

        act(() => component.field.set(component.f.y));
        expect(input.max).toBe('');
      });

      it('should be reset when field changes on custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<number> {
          readonly value = model(0);
          readonly max = input<number | undefined>();
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal({x: 1, y: 2}), (p) => {
            max(p.x, 10);
          });
          readonly field = signal(this.f.x);
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().max()).toBe(10);

        act(() => component.field.set(component.f.y));
        expect(component.customControl().max()).toBeUndefined();
      });

      it('should bind to directive input on native control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly max = input.required<number | undefined>();
        }

        @Component({
          imports: [FormField, TestDir],
          template: `<input type="number" [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly max = signal(10);
          readonly f = form(signal<number | null>(5), (p) => {
            max(p, this.max);
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.max()).toBe(10);

        act(() => fixture.componentInstance.max.set(5));
        expect(dir.max()).toBe(5);
      });

      it('should bind to directive input on custom control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly max = input.required<number | undefined>();
        }

        @Component({selector: 'input[custom]', template: ``})
        class CustomControl implements FormValueControl<number> {
          readonly value = model(0);
        }

        @Component({
          imports: [FormField, TestDir, CustomControl],
          template: `<input custom type="number" [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly max = signal(10);
          readonly f = form(signal(5), (p) => {
            max(p, this.max);
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();
        const element = fixture.nativeElement.querySelector('input') as HTMLInputElement;

        expect(dir.max()).toBe(10);
        expect(element.max).toBe('10');

        act(() => fixture.componentInstance.max.set(5));
        expect(dir.max()).toBe(5);
        expect(element.max).toBe('5');
      });
    });

    describe('min', () => {
      it('should bind to native control', () => {
        @Component({
          imports: [FormField],
          template: `<input type="number" [formField]="f" />`,
        })
        class TestCmp {
          readonly min = signal(10);
          readonly f = form(signal<number | null>(15), (p) => {
            min(p, this.min);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLInputElement;
        expect(element.min).toBe('10');

        act(() => fixture.componentInstance.min.set(5));
        expect(element.min).toBe('5');
      });

      it('should apply min/max if type is late-bound to a numeric type during initialization', () => {
        @Component({
          imports: [FormField],
          template: `<input [type]="inputType()" [formField]="f" />`,
        })
        class TestCmp {
          readonly inputType = signal('number');
          readonly min = signal(10);
          readonly f = form(signal(15), (p) => {
            min(p, this.min);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const input = fixture.nativeElement.firstChild as HTMLInputElement;

        expect(input.min).toBe('10');
      });

      it('should bind minDate to native control as string', () => {
        @Component({
          imports: [FormField],
          template: `<input type="date" [formField]="f" />`,
        })
        class TestCmp {
          readonly min = signal(new Date('2026-01-01'));
          readonly f = form(signal<Date | null>(new Date('2026-01-15')), (p) => {
            minDate(p, this.min);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLInputElement;
        expect(element.min).toBe('2026-01-01');

        act(() => fixture.componentInstance.min.set(new Date('2026-02-01')));
        expect(element.min).toBe('2026-02-01');
      });

      // Firefox doesn't support <input type="month">
      (!isFirefox() ? it : xit)('should bind minDate to native month control as string', () => {
        @Component({
          imports: [FormField],
          template: `<input type="month" [formField]="f" />`,
        })
        class TestCmp {
          readonly min = signal(new Date('2026-01-01'));
          readonly f = form(signal<Date | null>(new Date('2026-01-15')), (p) => {
            minDate(p, this.min);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLInputElement;
        expect(element.min).toBe('2026-01');

        act(() => fixture.componentInstance.min.set(new Date('2026-02-01')));
        expect(element.min).toBe('2026-02');
      });

      it('should allow string binding to min in template', () => {
        @Component({
          imports: [FormField],
          template: `<input type="date" [formField]="f" min="2026-01-01" />`,
        })
        class TestCmp {
          readonly f = form(signal<Date | null>(new Date('2026-01-15')));
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLInputElement;
        expect(element.min).toBe('2026-01-01');
      });

      it('should allow string binding to min in template with dynamic type', () => {
        @Component({
          imports: [FormField],
          template: `<input [type]="inputType()" [formField]="f" min="2026-01-01" />`,
        })
        class TestCmp {
          readonly inputType = signal('date');
          readonly f = form(signal(new Date('2026-01-15')));
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLInputElement;
        expect(element.min).toBe('2026-01-01');
      });

      it('should bind min to custom control', () => {
        @Component({
          selector: 'custom-control',
          template: '',
        })
        class CustomControl implements FormValueControl<Date> {
          readonly value = model.required<Date>();
          readonly min = input<Date>();
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly min = signal(new Date('2026-01-01'));
          readonly f = form(signal(new Date('2026-01-15')), (p) => {
            minDate(p, this.min);
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().min()).toEqual(new Date('2026-01-01'));
      });

      it('should validate min on native text input', async () => {
        @Component({
          imports: [FormField],
          template: `<input type="text" [formField]="f" />`,
        })
        class TestCmp {
          readonly f = form(signal<number | null>(15), (p) => {
            min(p, 10);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLInputElement;

        act(() => {
          element.value = '5';
          element.dispatchEvent(new Event('input'));
        });

        await fixture.whenStable();

        const component = fixture.componentInstance;
        expect(component.f().errors()).toEqual([jasmine.objectContaining({kind: 'min'})]);
      });

      it('should ignore empty input for min validation', async () => {
        @Component({
          imports: [FormField],
          template: `<input type="text" [formField]="f" />`,
        })
        class TestCmp {
          readonly f = form(signal<number | null>(15), (p) => {
            min(p, 10);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLInputElement;

        act(() => {
          element.value = '';
          element.dispatchEvent(new Event('input'));
        });

        await fixture.whenStable();

        const component = fixture.componentInstance;
        expect(component.f().value()).toBeNull();
        expect(component.f().errors()).toEqual([]);
      });

      it('should validate min on native date input', async () => {
        @Component({
          imports: [FormField],
          template: `<input type="date" [formField]="f" />`,
        })
        class TestCmp {
          readonly f = form(signal<Date | null>(new Date('2026-04-02')), (p) => {
            minDate(p, new Date('2026-04-05'));
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLInputElement;

        await fixture.whenStable();
        const component = fixture.componentInstance;
        expect(component.f().errors()).toEqual([jasmine.objectContaining({kind: 'minDate'})]);

        act(() => {
          element.value = '2026-04-06';
          element.dispatchEvent(new Event('input'));
        });

        await fixture.whenStable();

        expect(component.f().errors()).toEqual([]);
      });

      it('should bind to a custom control host directive', () => {
        @Directive()
        class CustomControlDir implements FormValueControl<number> {
          readonly value = model(0);
          readonly min = input<number>();
        }

        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [
            {directive: CustomControlDir, inputs: ['min', 'value'], outputs: ['valueChange']},
          ],
        })
        class CustomControl {}

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly min = signal(10);
          readonly f = form(signal(15), (p) => {
            min(p, this.min);
          });
          readonly customControl = viewChild.required(CustomControlDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().min()).toBe(10);

        act(() => component.min.set(5));
        expect(component.customControl().min()).toBe(5);
      });

      it('should bind to a custom control when composed as a host directive', () => {
        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [{directive: FormField, inputs: ['formField']}],
        })
        class CustomControl implements FormValueControl<number> {
          readonly value = model(0);
          readonly min = input<number>();
        }

        @Component({
          imports: [CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly min = signal(10);
          readonly f = form(signal(15), (p) => {
            min(p, this.min);
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().min()).toBe(10);

        act(() => component.min.set(5));
        expect(component.customControl().min()).toBe(5);
      });

      it('should bind to custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<number> {
          readonly value = model(0);
          readonly min = input<number>();
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly min = signal(10);
          readonly f = form(signal(15), (p) => {
            min(p, this.min);
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().min()).toBe(10);

        act(() => component.min.set(5));
        expect(component.customControl().min()).toBe(5);
      });

      it('should bind to native control host of custom control without input', () => {
        @Component({selector: 'input[custom]', template: ``})
        class CustomControl implements FormValueControl<number> {
          readonly value = model(0);
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<input custom type="number" [formField]="f" />`,
        })
        class TestCmp {
          readonly min = signal(10);
          readonly f = form(signal(15), (p) => {
            min(p, this.min);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
        expect(input.min).toBe('10');

        act(() => component.min.set(5));
        expect(input.min).toBe('5');
      });

      it('should be reset when field changes on native control', () => {
        @Component({
          imports: [FormField],
          template: `<input type="number" [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal<{x: number | null; y: number | null}>({x: 1, y: 2}), (p) => {
            min(p.x, 10);
          });
          readonly field = signal(this.f.x);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        const input = fixture.nativeElement.firstChild as HTMLInputElement;
        expect(input.min).toBe('10');

        act(() => component.field.set(component.f.y));
        expect(input.min).toBe('');
      });

      it('should be reset when field changes on custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<number> {
          readonly value = model(0);
          readonly min = input<number | undefined>();
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal({x: 1, y: 2}), (p) => {
            min(p.x, 10);
          });
          readonly field = signal(this.f.x);
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().min()).toBe(10);

        act(() => component.field.set(component.f.y));
        expect(component.customControl().min()).toBeUndefined();
      });

      it('should bind to directive input on native control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly min = input.required<number | undefined>();
        }

        @Component({
          imports: [FormField, TestDir],
          template: `<input type="number" [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly min = signal(10);
          readonly f = form(signal<number | null>(15), (p) => {
            min(p, this.min);
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.min()).toBe(10);

        act(() => fixture.componentInstance.min.set(5));
        expect(dir.min()).toBe(5);
      });

      it('should bind to directive input on custom control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly min = input.required<number | undefined>();
        }

        @Component({selector: 'input[custom]', template: ``})
        class CustomControl implements FormValueControl<number> {
          readonly value = model(0);
        }

        @Component({
          imports: [FormField, TestDir, CustomControl],
          template: `<input custom type="number" [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly min = signal(10);
          readonly f = form(signal(15), (p) => {
            min(p, this.min);
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();
        const element = fixture.nativeElement.querySelector('input') as HTMLInputElement;

        expect(dir.min()).toBe(10);
        expect(element.min).toBe('10');

        act(() => fixture.componentInstance.min.set(5));
        expect(dir.min()).toBe(5);
        expect(element.min).toBe('5');
      });
    });

    describe('maxLength', () => {
      it('should bind to native control', () => {
        @Component({
          imports: [FormField],
          template: `<textarea [formField]="f"></textarea>`,
        })
        class TestCmp {
          readonly maxLength = signal(20);
          readonly f = form(signal(''), (p) => {
            maxLength(p, this.maxLength);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLTextAreaElement;
        expect(element.maxLength).toBe(20);

        act(() => fixture.componentInstance.maxLength.set(15));
        expect(element.maxLength).toBe(15);
      });

      it('should bind to a custom control host directive', () => {
        @Directive()
        class CustomControlDir implements FormValueControl<string> {
          readonly value = model('');
          readonly maxLength = input<number>();
        }

        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [
            {directive: CustomControlDir, inputs: ['maxLength', 'value'], outputs: ['valueChange']},
          ],
        })
        class CustomControl {}

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly maxLength = signal(10);
          readonly f = form(signal(''), (p) => {
            maxLength(p, this.maxLength);
          });
          readonly customControl = viewChild.required(CustomControlDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().maxLength()).toBe(10);

        act(() => component.maxLength.set(5));
        expect(component.customControl().maxLength()).toBe(5);
      });

      it('should bind to a custom control when composed as a host directive', () => {
        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [{directive: FormField, inputs: ['formField']}],
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly maxLength = input<number>();
        }

        @Component({
          imports: [CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly maxLength = signal(10);
          readonly f = form(signal(''), (p) => {
            maxLength(p, this.maxLength);
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().maxLength()).toBe(10);

        act(() => component.maxLength.set(5));
        expect(component.customControl().maxLength()).toBe(5);
      });

      it('should bind to custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly maxLength = input<number>();
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly maxLength = signal(10);
          readonly f = form(signal(''), (p) => {
            maxLength(p, this.maxLength);
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().maxLength()).toBe(10);

        act(() => component.maxLength.set(5));
        expect(component.customControl().maxLength()).toBe(5);
      });

      it('should bind to native control host of custom control without input', () => {
        @Component({selector: 'textarea[custom]', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<textarea custom [formField]="f"></textarea>`,
        })
        class TestCmp {
          readonly maxLength = signal(10);
          readonly f = form(signal(''), (p) => {
            maxLength(p, this.maxLength);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        const textarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
        expect(textarea.maxLength).toBe(10);

        act(() => component.maxLength.set(5));
        expect(textarea.maxLength).toBe(5);
      });

      it('should not bind to native control that does not support it', () => {
        @Component({
          imports: [FormField],
          template: `<select [formField]="f"></select>`,
        })
        class TestCmp {
          readonly f = form(signal(''), (p) => {
            maxLength(p, 10);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLSelectElement;
        expect(element.getAttribute('maxlength')).toBeNull();
      });

      it('should apply maxLength if type is late-bound to a textual type during initialization', () => {
        @Component({
          imports: [FormField],
          template: `<input [type]="inputType()" [formField]="f" />`,
        })
        class TestCmp {
          readonly inputType = signal('email');
          readonly f = form(signal('abc'), (p) => {
            maxLength(p, 10);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const input = fixture.nativeElement.firstChild as HTMLInputElement;

        expect(input.maxLength).toBe(10);
      });

      it('should be reset when field changes on native control', () => {
        @Component({
          imports: [FormField],
          template: `<textarea [formField]="field()"></textarea>`,
        })
        class TestCmp {
          readonly f = form(signal({x: 'a', y: 'b'}), (p) => {
            maxLength(p.x, 10);
          });
          readonly field = signal(this.f.x);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        const textarea = fixture.nativeElement.firstChild as HTMLTextAreaElement;
        expect(textarea.maxLength).toBe(10);

        act(() => component.field.set(component.f.y));
        expect(textarea.maxLength).toBe(-1);
      });

      it('should be reset when field changes on custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly maxLength = input<number | undefined>();
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal({x: 'a', y: 'b'}), (p) => {
            maxLength(p.x, 10);
          });
          readonly field = signal(this.f.x);
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().maxLength()).toBe(10);

        act(() => component.field.set(component.f.y));
        expect(component.customControl().maxLength()).toBe(undefined);
      });

      it('should bind to directive input on native control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly maxLength = input.required<number | undefined>();
        }

        @Component({
          imports: [FormField, TestDir],
          template: `<input [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly maxLength = signal(10);
          readonly f = form(signal('abc'), (p) => {
            maxLength(p, this.maxLength);
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.maxLength()).toBe(10);

        act(() => fixture.componentInstance.maxLength.set(5));
        expect(dir.maxLength()).toBe(5);
      });

      it('should bind to directive input on custom control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly maxLength = input.required<number | undefined>();
        }

        @Component({selector: 'input[custom]', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
        }

        @Component({
          imports: [FormField, TestDir, CustomControl],
          template: `<input custom [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly maxLength = signal(10);
          readonly f = form(signal(''), (p) => {
            maxLength(p, this.maxLength);
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();
        const element = fixture.nativeElement.querySelector('input') as HTMLInputElement;

        expect(dir.maxLength()).toBe(10);
        expect(element.maxLength).toBe(10);

        act(() => fixture.componentInstance.maxLength.set(5));
        expect(dir.maxLength()).toBe(5);
        expect(element.maxLength).toBe(5);
      });
    });

    describe('minLength', () => {
      it('should bind to native control', () => {
        @Component({
          imports: [FormField],
          template: `<textarea [formField]="f"></textarea>`,
        })
        class TestCmp {
          readonly minLength = signal(20);
          readonly f = form(signal(''), (p) => {
            minLength(p, this.minLength);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLTextAreaElement;
        expect(element.minLength).toBe(20);

        act(() => fixture.componentInstance.minLength.set(15));
        expect(element.minLength).toBe(15);
      });

      it('should bind to a custom control host directive', () => {
        @Directive()
        class CustomControlDir implements FormValueControl<string> {
          readonly value = model('');
          readonly minLength = input<number>();
        }

        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [
            {directive: CustomControlDir, inputs: ['minLength', 'value'], outputs: ['valueChange']},
          ],
        })
        class CustomControl {}

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly minLength = signal(10);
          readonly f = form(signal(''), (p) => {
            minLength(p, this.minLength);
          });
          readonly customControl = viewChild.required(CustomControlDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().minLength()).toBe(10);

        act(() => component.minLength.set(5));
        expect(component.customControl().minLength()).toBe(5);
      });

      it('should bind to a custom control when composed as a host directive', () => {
        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [{directive: FormField, inputs: ['formField']}],
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly minLength = input<number>();
        }

        @Component({
          imports: [CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly minLength = signal(10);
          readonly f = form(signal(''), (p) => {
            minLength(p, this.minLength);
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().minLength()).toBe(10);

        act(() => component.minLength.set(5));
        expect(component.customControl().minLength()).toBe(5);
      });

      it('should bind to custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly minLength = input<number>();
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly minLength = signal(10);
          readonly f = form(signal(''), (p) => {
            minLength(p, this.minLength);
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().minLength()).toBe(10);

        act(() => component.minLength.set(5));
        expect(component.customControl().minLength()).toBe(5);
      });

      it('should bind to native control host of custom control without input', () => {
        @Component({selector: 'textarea[custom]', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<textarea custom [formField]="f"></textarea>`,
        })
        class TestCmp {
          readonly minLength = signal(10);
          readonly f = form(signal(''), (p) => {
            minLength(p, this.minLength);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        const textarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
        expect(textarea.minLength).toBe(10);

        act(() => component.minLength.set(5));
        expect(textarea.minLength).toBe(5);
      });

      it('should not bind to native control that does not support it', () => {
        @Component({
          imports: [FormField],
          template: `<select [formField]="f"></select>`,
        })
        class TestCmp {
          readonly f = form(signal(''), (p) => {
            minLength(p, 10);
          });
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const element = fixture.nativeElement.firstChild as HTMLSelectElement;
        expect(element.getAttribute('minlength')).toBeNull();
      });

      it('should be reset when field changes on native control', () => {
        @Component({
          imports: [FormField],
          template: `<textarea [formField]="field()"></textarea>`,
        })
        class TestCmp {
          readonly f = form(signal({x: 'a', y: 'b'}), (p) => {
            minLength(p.x, 10);
          });
          readonly field = signal(this.f.x);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        const textarea = fixture.nativeElement.firstChild as HTMLTextAreaElement;
        expect(textarea.minLength).toBe(10);

        act(() => component.field.set(component.f.y));
        expect(textarea.minLength).toBe(-1);
      });

      it('should be reset when field changes on custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly minLength = input<number | undefined>();
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal({x: 'a', y: 'b'}), (p) => {
            minLength(p.x, 10);
          });
          readonly field = signal(this.f.x);
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().minLength()).toBe(10);

        act(() => component.field.set(component.f.y));
        expect(component.customControl().minLength()).toBeUndefined();
      });

      it('should bind to directive input on native control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly minLength = input.required<number | undefined>();
        }

        @Component({
          imports: [FormField, TestDir],
          template: `<input [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly minLength = signal(10);
          readonly f = form(signal('abc'), (p) => {
            minLength(p, this.minLength);
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.minLength()).toBe(10);

        act(() => fixture.componentInstance.minLength.set(5));
        expect(dir.minLength()).toBe(5);
      });

      it('should bind to directive input on custom control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly minLength = input.required<number | undefined>();
        }

        @Component({selector: 'input[custom]', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
        }

        @Component({
          imports: [FormField, TestDir, CustomControl],
          template: `<input custom [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly minLength = signal(10);
          readonly f = form(signal('abc'), (p) => {
            minLength(p, this.minLength);
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();
        const element = fixture.nativeElement.querySelector('input') as HTMLInputElement;

        expect(dir.minLength()).toBe(10);
        expect(element.minLength).toBe(10);

        act(() => fixture.componentInstance.minLength.set(5));
        expect(dir.minLength()).toBe(5);
        expect(element.minLength).toBe(5);
      });
    });

    describe('pattern', () => {
      it('should bind to a custom control host directive', () => {
        @Directive()
        class CustomControlDir implements FormValueControl<string> {
          readonly value = model('');
          readonly pattern = input<readonly RegExp[]>([]);
        }

        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [
            {directive: CustomControlDir, inputs: ['pattern', 'value'], outputs: ['valueChange']},
          ],
        })
        class CustomControl {}

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly pattern = signal(/abc/);
          readonly f = form(signal(''), (p) => {
            pattern(p, this.pattern);
          });
          readonly customControl = viewChild.required(CustomControlDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().pattern()).toEqual([/abc/]);

        act(() => component.pattern.set(/def/));
        expect(component.customControl().pattern()).toEqual([/def/]);
      });

      it('should bind to a custom control when composed as a host directive', () => {
        @Component({
          selector: 'custom-control',
          template: '',
          hostDirectives: [{directive: FormField, inputs: ['formField']}],
        })
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly pattern = input<readonly RegExp[]>([]);
        }

        @Component({
          imports: [CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly pattern = signal(/abc/);
          readonly f = form(signal(''), (p) => {
            pattern(p, this.pattern);
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().pattern()).toEqual([/abc/]);

        act(() => component.pattern.set(/def/));
        expect(component.customControl().pattern()).toEqual([/def/]);
      });

      it('should bind to custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly pattern = input<readonly RegExp[]>([]);
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="f" />`,
        })
        class TestCmp {
          readonly pattern = signal(/abc/);
          readonly f = form(signal(''), (p) => {
            pattern(p, this.pattern);
          });
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().pattern()).toEqual([/abc/]);

        act(() => component.pattern.set(/def/));
        expect(component.customControl().pattern()).toEqual([/def/]);
      });

      it('should be reset when field changes on custom control', () => {
        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
          readonly pattern = input<readonly RegExp[]>([]);
        }

        @Component({
          imports: [FormField, CustomControl],
          template: `<custom-control [formField]="field()" />`,
        })
        class TestCmp {
          readonly f = form(signal({x: 'a', y: 'b'}), (p) => {
            pattern(p.x, /abc/);
          });
          readonly field = signal(this.f.x);
          readonly customControl = viewChild.required(CustomControl);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const component = fixture.componentInstance;
        expect(component.customControl().pattern()).toEqual([/abc/]);

        act(() => component.field.set(component.f.y));
        expect(component.customControl().pattern()).toEqual([]);
      });

      it('should bind to directive input on native control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly pattern = input.required<readonly RegExp[]>();
        }

        @Component({
          imports: [FormField, TestDir],
          template: `<input [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly pattern = signal(/a*/);
          readonly f = form(signal('abc'), (p) => {
            pattern(p, this.pattern);
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.pattern()).toEqual([/a*/]);

        act(() => fixture.componentInstance.pattern.set(/b*/));
        expect(dir.pattern()).toEqual([/b*/]);
      });

      it('should bind to directive input on custom control', () => {
        @Directive({selector: '[testDir]'})
        class TestDir {
          readonly pattern = input.required<readonly RegExp[]>();
        }

        @Component({selector: 'custom-control', template: ``})
        class CustomControl implements FormValueControl<string> {
          readonly value = model('');
        }

        @Component({
          imports: [FormField, TestDir, CustomControl],
          template: `<custom-control [formField]="f" testDir />`,
        })
        class TestCmp {
          readonly pattern = signal(/a*/);
          readonly f = form(signal('abc'), (p) => {
            pattern(p, this.pattern);
          });
          readonly dir = viewChild.required(TestDir);
        }

        const fixture = act(() => TestBed.createComponent(TestCmp));
        const dir = fixture.componentInstance.dir();

        expect(dir.pattern()).toEqual([/a*/]);

        act(() => fixture.componentInstance.pattern.set(/b*/));
        expect(dir.pattern()).toEqual([/b*/]);
      });
    });
  });

  describe('input transforms', () => {
    it('should accept an explicit read type with InputSignalWithTransform', () => {
      @Component({selector: 'custom-control', template: ``})
      class CustomControl implements FormValueControl<string> {
        readonly value = model('');
        readonly disabled = input<boolean>(false, {transform: booleanAttribute});
      }

      @Component({
        imports: [FormField, CustomControl],
        template: `<custom-control [formField]="f" />`,
      })
      class TestCmp {
        readonly f = form(signal(''));
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      expect(fixture.componentInstance).toBeDefined();
    });

    it('should accept InputSignal without transform', () => {
      @Component({selector: 'custom-control', template: ``})
      class CustomControl implements FormValueControl<string> {
        readonly value = model('');
        readonly disabled = input(false);
        readonly readonly = input(false);
        readonly required = input(false);
        readonly hidden = input(false);
        readonly invalid = input(false);
        readonly pending = input(false);
        readonly dirty = input(false);
        readonly touched = input(false);
        readonly minLength = input<number | undefined>(1);
        readonly maxLength = input<number | undefined>(5);
      }

      @Component({
        imports: [FormField, CustomControl],
        template: `<custom-control [formField]="f" />`,
      })
      class TestCmp {
        readonly f = form(signal(''));
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      expect(fixture.componentInstance).toBeDefined();
    });

    it('should accept InputSignalWithTransform for boolean properties', () => {
      @Component({selector: 'custom-control', template: ``})
      class CustomControl implements FormValueControl<string> {
        readonly value = model('');
        readonly disabled = input(false, {transform: booleanAttribute});
        readonly readonly = input(false, {transform: booleanAttribute});
        readonly required = input(false, {transform: booleanAttribute});
        readonly hidden = input(false, {transform: booleanAttribute});
        readonly invalid = input(false, {transform: booleanAttribute});
        readonly pending = input(false, {transform: booleanAttribute});
        readonly dirty = input(false, {transform: booleanAttribute});
        readonly touched = input(false, {transform: booleanAttribute});
      }

      @Component({
        imports: [FormField, CustomControl],
        template: `<custom-control [formField]="f" />`,
      })
      class TestCmp {
        readonly f = form(signal(''));
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      expect(fixture.componentInstance).toBeDefined();
    });

    it('should accept InputSignalWithTransform for number properties', () => {
      @Component({selector: 'custom-control', template: ``})
      class CustomControl implements FormValueControl<number> {
        readonly value = model(0);
        readonly min = input<number | undefined, unknown>(undefined, {transform: numberAttribute});
        readonly max = input<number | undefined, unknown>(undefined, {transform: numberAttribute});
        readonly minLength = input<number | undefined, unknown>(undefined, {
          transform: numberAttribute,
        });
        readonly maxLength = input<number | undefined, unknown>(undefined, {
          transform: numberAttribute,
        });
      }

      @Component({
        imports: [FormField, CustomControl],
        template: `<custom-control [formField]="f" />`,
      })
      class TestCmp {
        readonly f = form(signal(0));
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      expect(fixture.componentInstance).toBeDefined();
    });

    it('should accept custom transform for arrays', () => {
      @Component({selector: 'custom-control', template: ``})
      class CustomControl implements FormValueControl<string> {
        readonly value = model('');
        readonly name = input('', {transform: (v: unknown) => String(v ?? '')});
        readonly pattern = input<readonly RegExp[], unknown>([], {
          transform: (v: unknown) => (Array.isArray(v) ? v : []),
        });
        readonly errors = input<readonly WithOptionalFieldTree<ValidationError>[], unknown>([], {
          transform: (v: unknown) => (Array.isArray(v) ? v : []),
        });
        readonly disabledReasons = input<readonly WithOptionalFieldTree<DisabledReason>[], unknown>(
          [],
          {
            transform: (v: unknown) => (Array.isArray(v) ? v : []),
          },
        );
      }

      @Component({
        imports: [FormField, CustomControl],
        template: `<custom-control [formField]="f" />`,
      })
      class TestCmp {
        readonly f = form(signal(''));
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      expect(fixture.componentInstance).toBeDefined();
    });

    it('should accept mixed InputSignal and InputSignalWithTransform', () => {
      @Component({selector: 'custom-control', template: ``})
      class CustomControl implements FormValueControl<string> {
        readonly value = model('');
        readonly disabled = input(false);
        readonly readonly = input(false, {transform: booleanAttribute});
        readonly required = input(false);
        readonly name = input('', {transform: (v: unknown) => String(v ?? '')});
      }

      @Component({
        imports: [FormField, CustomControl],
        template: `<custom-control [formField]="f" />`,
      })
      class TestCmp {
        readonly f = form(signal(''));
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      expect(fixture.componentInstance).toBeDefined();
    });
  });

  it('synchronizes with a value control', () => {
    @Component({
      imports: [FormField],
      template: ` <input [formField]="f" /> `,
    })
    class TestCmp {
      f = form(signal('test'));
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    const input = fix.nativeElement.firstChild as HTMLInputElement;
    const cmp = fix.componentInstance as TestCmp;

    // Initial state
    expect(input.value).toBe('test');

    // Model -> View
    act(() => cmp.f().value.set('testing'));
    expect(input.value).toBe('testing');

    // View -> Model
    act(() => {
      input.value = 'typing';
      input.dispatchEvent(new Event('input'));
    });
    expect(cmp.f().value()).toBe('typing');
  });

  it('synchronizes with a checkbox control', () => {
    @Component({
      imports: [FormField],
      template: `<input type="checkbox" [formField]="f" />`,
    })
    class TestCmp {
      f = form(signal(false));
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    const input = fix.nativeElement.firstChild as HTMLInputElement;
    const cmp = fix.componentInstance as TestCmp;

    // Initial state
    expect(input.checked).toBe(false);

    // Model -> View
    act(() => cmp.f().value.set(true));
    expect(input.checked).toBe(true);

    // View -> Model
    act(() => {
      input.checked = false;
      input.dispatchEvent(new Event('input'));
    });
    expect(cmp.f().value()).toBe(false);
  });

  it('synchronizes with a radio group', () => {
    const {cmp, inputA, inputB, inputC} = setupRadioGroup();

    // All the inputs should have the same name.
    expect(inputA.name).toBe('test');
    expect(inputB.name).toBe('test');
    expect(inputC.name).toBe('test');

    // Model -> View
    act(() => cmp.f().value.set('c'));
    expect(inputA.checked).toBe(false);
    expect(inputB.checked).toBe(false);
    expect(inputC.checked).toBe(true);

    // View -> Model
    act(() => {
      inputB.click();
    });
    expect(inputA.checked).toBe(false);
    expect(inputB.checked).toBe(true);
    expect(inputC.checked).toBe(false);
    expect(cmp.f().value()).toBe('b');
  });

  it('synchronizes with a radio group with bindings', () => {
    const {cmp, inputA, inputB, inputC, ABC} = setupRadioWithBindingsGroup();

    // All the inputs should have the same name.
    expect(inputA.name).toBe('test');
    expect(inputB.name).toBe('test');
    expect(inputC.name).toBe('test');

    // Model -> View
    act(() => cmp.f().value.set(ABC.C));
    expect(inputA.checked).toBe(false);
    expect(inputB.checked).toBe(false);
    expect(inputC.checked).toBe(true);

    // View -> Model
    act(() => {
      inputB.click();
    });
    expect(inputA.checked).toBe(false);
    expect(inputB.checked).toBe(true);
    expect(inputC.checked).toBe(false);
    expect(cmp.f().value()).toBe(ABC.B);
  });

  it('synchronizes the checked state when a reused radio changes value', async () => {
    interface RadioOption {
      readonly id: string;
      readonly value: string;
    }

    @Component({
      imports: [FormField],
      template: `
        @for (option of options(); track option.id) {
          <input type="radio" [formField]="f" [value]="option.value" />
        }
      `,
    })
    class TestCmp {
      readonly f = form(signal('selected'), {name: 'test'});
      readonly options = signal<ReadonlyArray<RadioOption>>([
        {id: 'shared', value: 'other'},
        {id: 'old', value: 'selected'},
      ]);
    }

    const fixture = TestBed.createComponent(TestCmp);
    await fixture.whenStable();
    const getCheckedStates = () =>
      Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLInputElement>('input'),
      ).map((input) => input.checked);

    expect(getCheckedStates()).toEqual([false, true]);

    fixture.componentInstance.options.set([
      {id: 'new', value: 'other'},
      {id: 'shared', value: 'selected'},
    ]);
    await fixture.whenStable();

    expect(getCheckedStates()).toEqual([false, true]);
  });

  it('synchronizes with a textarea', () => {
    @Component({
      imports: [FormField],
      template: `<textarea #textarea [formField]="f"></textarea>`,
    })
    class TestCmp {
      f = form(signal(''));
      textarea = viewChild.required<ElementRef<HTMLTextAreaElement>>('textarea');
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    const textarea = fix.componentInstance.textarea().nativeElement;
    const cmp = fix.componentInstance as TestCmp;

    expect(textarea.value).toEqual('');

    // Model -> View
    act(() => cmp.f().value.set('hello'));
    expect(textarea.value).toEqual('hello');

    // View -> Model
    act(() => {
      textarea.value = 'hi';
      textarea.dispatchEvent(new Event('input'));
    });
    expect(cmp.f().value()).toBe('hi');
  });

  it('synchronizes with a select', () => {
    @Component({
      imports: [FormField],
      template: `
        <select #select [formField]="f">
          <option value="one">One</option>
          <option value="two">Two</option>
          <option value="three">Three</option>
        </select>
      `,
    })
    class TestCmp {
      f = form(signal('invalid'));
      select = viewChild.required<ElementRef<HTMLSelectElement>>('select');
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    const select = fix.componentInstance.select().nativeElement;
    const cmp = fix.componentInstance as TestCmp;

    expect(select.value).toEqual('');

    // Model -> View
    act(() => cmp.f().value.set('one'));
    expect(select.value).toEqual('one');

    // View -> Model
    act(() => {
      select.value = 'two';
      select.dispatchEvent(new Event('input'));
    });
    expect(cmp.f().value()).toBe('two');
  });

  it('synchronizes with a custom value control', () => {
    @Component({
      selector: 'my-input',
      template: '<input #i [value]="value()" (input)="value.set(i.value)" />',
    })
    class CustomInput implements FormValueControl<string> {
      value = model('');
    }

    @Component({
      imports: [FormField, CustomInput],
      template: `<my-input [formField]="f" />`,
    })
    class TestCmp {
      f = form<string>(signal('test'));
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    const input = fix.nativeElement.firstChild.firstChild as HTMLInputElement;
    const cmp = fix.componentInstance as TestCmp;

    // Initial state
    expect(input.value).toBe('test');

    // Model -> View
    act(() => cmp.f().value.set('testing'));
    expect(input.value).toBe('testing');

    // View -> Model
    act(() => {
      input.value = 'typing';
      input.dispatchEvent(new Event('input'));
    });
    expect(cmp.f().value()).toBe('typing');
  });

  it('synchronizes with a custom value control when composed as a host directive', () => {
    @Component({
      selector: 'my-input',
      template: '<input #i [value]="value()" (input)="value.set(i.value)" />',
      hostDirectives: [{directive: FormField, inputs: ['formField']}],
    })
    class CustomInput implements FormValueControl<string> {
      value = model('');
    }

    @Component({
      imports: [CustomInput],
      template: `<my-input [formField]="f" />`,
    })
    class TestCmp {
      f = form<string>(signal('test'));
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    const input = fix.nativeElement.firstChild.firstChild as HTMLInputElement;
    const cmp = fix.componentInstance as TestCmp;

    // Initial state
    expect(input.value).toBe('test');

    // Model -> View
    act(() => cmp.f().value.set('testing'));
    expect(input.value).toBe('testing');

    // View -> Model
    act(() => {
      input.value = 'typing';
      input.dispatchEvent(new Event('input'));
    });
    expect(cmp.f().value()).toBe('typing');
  });

  it('synchronizes with a custom value control directive', () => {
    @Directive({
      selector: 'input[my-input]',
      host: {
        '[value]': 'value()',
        '(input)': 'handleInput($event)',
      },
    })
    class CustomInputDirective implements FormValueControl<string> {
      value = model('');

      handleInput(e: Event) {
        this.value.set((e.target as HTMLInputElement).value);
      }
    }

    @Component({
      imports: [FormField, CustomInputDirective],
      template: `<input my-input [formField]="f" />`,
    })
    class TestCmp {
      f = form<string>(signal('test'));
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    const input = fix.nativeElement.firstChild as HTMLInputElement;
    const cmp = fix.componentInstance as TestCmp;

    // Initial state
    expect(input.value).toBe('test');

    // Model -> View
    act(() => cmp.f().value.set('testing'));
    expect(input.value).toBe('testing');

    // View -> Model
    act(() => {
      input.value = 'typing';
      input.dispatchEvent(new Event('input'));
    });
    expect(cmp.f().value()).toBe('typing');
  });

  it('synchronizes with a custom value control host directive', () => {
    @Directive()
    class CustomInputDirective implements FormValueControl<string> {
      readonly value = model('');
    }

    @Component({
      selector: 'my-input',
      hostDirectives: [
        {
          directive: CustomInputDirective,
          inputs: ['value'],
          outputs: ['valueChange'],
        },
      ],
      template: `
        <input
          type="text"
          [value]="control.value()"
          (input)="control.value.set($event.target.value)"
        />
      `,
    })
    class CustomInput {
      readonly control = inject(CustomInputDirective);
    }

    @Component({
      imports: [CustomInput, FormField],
      template: `<my-input [formField]="f" />`,
    })
    class TestCmp {
      f = form<string>(signal('test'));
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    const input = fix.nativeElement.querySelector('input') as HTMLInputElement;
    const cmp = fix.componentInstance as TestCmp;

    // Initial state
    expect(input.value).toBe('test');

    // Model -> View
    act(() => cmp.f().value.set('testing'));
    expect(input.value).toBe('testing');

    // View -> Model
    act(() => {
      input.value = 'typing';
      input.dispatchEvent(new Event('input'));
    });
    expect(cmp.f().value()).toBe('typing');
  });

  it('synchronizes with a custom value control with separate input and output properties', () => {
    @Component({
      selector: 'my-input',
      template: '<input #i [value]="value()" (input)="valueChange.emit(i.value)" />',
    })
    class CustomInput {
      readonly value = input.required<string>();
      readonly valueChange = output<string>();
    }

    @Component({
      imports: [FormField, CustomInput],
      template: `<my-input [formField]="f" />`,
    })
    class TestCmp {
      f = form<string>(signal('test'));
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    const element = fix.nativeElement.firstChild.firstChild as HTMLInputElement;
    const cmp = fix.componentInstance as TestCmp;

    // Initial state
    expect(element.value).toBe('test');

    // Model -> View
    act(() => cmp.f().value.set('testing'));
    expect(element.value).toBe('testing');

    // View -> Model
    act(() => {
      element.value = 'typing';
      element.dispatchEvent(new Event('input'));
    });
    expect(cmp.f().value()).toBe('typing');
  });

  it('synchronizes with a custom value control with separate @Input and @Output properties', () => {
    @Component({
      selector: 'my-input',
      template: '<input #i [value]="value" (input)="valueChange.emit(i.value)" />',
      changeDetection: ChangeDetectionStrategy.Eager,
    })
    class CustomInput {
      @Input({required: true}) value!: string;
      @Output() valueChange = new EventEmitter<string>();
    }

    @Component({
      imports: [FormField, CustomInput],
      template: `<my-input [formField]="f" />`,
    })
    class TestCmp {
      f = form<string>(signal('test'));
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    const element = fix.nativeElement.firstChild.firstChild as HTMLInputElement;
    const cmp = fix.componentInstance as TestCmp;

    // Initial state
    expect(element.value).toBe('test');

    // Model -> View
    act(() => cmp.f().value.set('testing'));
    expect(element.value).toBe('testing');

    // View -> Model
    act(() => {
      element.value = 'typing';
      element.dispatchEvent(new Event('input'));
    });
    expect(cmp.f().value()).toBe('typing');
  });

  it('synchronizes with a custom checkbox control', () => {
    @Component({
      selector: 'my-checkbox',
      template:
        '<input type="checkbox" #i [checked]="checked()" (input)="checked.set(i.checked)" />',
    })
    class CustomCheckbox implements FormCheckboxControl {
      checked = model(false);
    }

    @Component({
      imports: [FormField, CustomCheckbox],
      template: `<my-checkbox [formField]="f" />`,
    })
    class TestCmp {
      f = form(signal(true));
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    const input = fix.nativeElement.querySelector('input') as HTMLInputElement;
    const cmp = fix.componentInstance as TestCmp;

    // Initial state
    expect(input.checked).toBe(true);

    // Model -> View
    act(() => cmp.f().value.set(false));
    expect(input.checked).toBe(false);

    // View -> Model
    act(() => {
      input.checked = true;
      input.dispatchEvent(new Event('input'));
    });
    expect(cmp.f().value()).toBe(true);
  });

  it('synchronizes with a custom checkbox control with separate input and output properties', () => {
    @Component({
      selector: 'my-checkbox',
      template:
        '<input type="checkbox" #i [checked]="checked()" (input)="checkedChange.emit(i.checked)" />',
    })
    class CustomCheckbox {
      readonly checked = input.required<boolean>();
      readonly checkedChange = output<boolean>();
    }

    @Component({
      imports: [FormField, CustomCheckbox],
      template: `<my-checkbox [formField]="f" />`,
    })
    class TestCmp {
      f = form<boolean>(signal(true));
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    const element = fix.nativeElement.querySelector('input') as HTMLInputElement;
    const cmp = fix.componentInstance as TestCmp;

    // Initial state
    expect(element.checked).toBe(true);

    // Model -> View
    act(() => cmp.f().value.set(false));
    expect(element.checked).toBe(false);

    // View -> Model
    act(() => {
      element.checked = true;
      element.dispatchEvent(new Event('input'));
    });
    expect(cmp.f().value()).toBe(true);
  });

  it('synchronizes with a custom checkbox control with separate @Input and @Output properties', () => {
    @Component({
      selector: 'my-checkbox',
      template:
        '<input type="checkbox" #i [checked]="checked" (input)="checkedChange.emit(i.checked)" />',
      changeDetection: ChangeDetectionStrategy.Eager,
    })
    class CustomCheckbox {
      @Input({required: true}) checked!: boolean;
      @Output() checkedChange = new EventEmitter<boolean>();
    }

    @Component({
      imports: [FormField, CustomCheckbox],
      template: `<my-checkbox [formField]="f" />`,
    })
    class TestCmp {
      f = form<boolean>(signal(true));
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    const element = fix.nativeElement.querySelector('input') as HTMLInputElement;
    const cmp = fix.componentInstance as TestCmp;

    // Initial state
    expect(element.checked).toBe(true);

    // Model -> View
    act(() => cmp.f().value.set(false));
    expect(element.checked).toBe(false);

    // View -> Model
    act(() => {
      element.checked = true;
      element.dispatchEvent(new Event('input'));
    });
    expect(cmp.f().value()).toBe(true);
  });

  it('synchronizes with a custom checkbox control directive', () => {
    @Directive({
      selector: 'input[my-checkbox]',
      host: {
        '[checked]': 'checked()',
        '(input)': 'handleInput($event)',
      },
    })
    class CustomCheckboxDirective implements FormCheckboxControl {
      checked = model(false);

      handleInput(e: Event) {
        this.checked.set((e.target as HTMLInputElement).checked);
      }
    }

    @Component({
      imports: [FormField, CustomCheckboxDirective],
      template: `<input type="checkbox" my-checkbox [formField]="f" />`,
    })
    class TestCmp {
      f = form<boolean>(signal(true));
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    const input = fix.nativeElement.querySelector('input') as HTMLInputElement;
    const cmp = fix.componentInstance as TestCmp;

    // Initial state
    expect(input.checked).toBe(true);

    // Model -> View
    act(() => cmp.f().value.set(false));
    expect(input.checked).toBe(false);

    // View -> Model
    act(() => {
      input.checked = true;
      input.dispatchEvent(new Event('input'));
    });
    expect(cmp.f().value()).toBe(true);
  });

  it('should assign correct value when unhiding select', async () => {
    @Component({
      imports: [FormField],
      template: `
        @if (!f().hidden()) {
          <select #select [formField]="f">
            @for (opt of options; track opt) {
              <option [value]="opt">{{ opt }}</option>
            }
          </select>
        }
      `,
    })
    class TestCmp {
      f = form(signal(''), (p) => hidden(p, {when: ({value}) => value() === ''}));
      select = viewChild<ElementRef<HTMLSelectElement>>('select');
      options = ['one', 'two', 'three'];
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    await fix.whenStable();
    const cmp = fix.componentInstance as TestCmp;

    expect(fix.componentInstance.select()).toBeUndefined();

    act(() => cmp.f().value.set('two'));
    await fix.whenStable();
    expect(fix.componentInstance.select()).not.toBeUndefined();
    expect(fix.componentInstance.select()!.nativeElement.value).toEqual('two');
  });

  it('should assign correct value when unhiding select with implicit option values', async () => {
    @Component({
      imports: [FormField],
      template: `
        @if (!f().hidden()) {
          <select #select [formField]="f">
            @for (opt of options; track opt) {
              <option>{{ opt }}</option>
            }
          </select>
        }
      `,
    })
    class TestCmp {
      f = form(signal(''), (p) => hidden(p, {when: ({value}) => value() === ''}));
      select = viewChild<ElementRef<HTMLSelectElement>>('select');
      options = ['one', 'two', 'three'];
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    await fix.whenStable();
    const cmp = fix.componentInstance as TestCmp;

    expect(fix.componentInstance.select()).toBeUndefined();

    act(() => cmp.f().value.set('two'));
    await fix.whenStable();
    expect(fix.componentInstance.select()).not.toBeUndefined();
    expect(fix.componentInstance.select()!.nativeElement.value).toEqual('two');
  });

  it('should resync the select value when an option is added', async () => {
    @Component({
      imports: [FormField],
      template: `
        <select #select [formField]="f">
          @for (opt of options(); track opt) {
            <option>{{ opt }}</option>
          }
        </select>
      `,
    })
    class TestCmp {
      f = form(signal('four'));
      select = viewChild<ElementRef<HTMLSelectElement>>('select');
      options = signal(['one', 'two', 'three']);
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    await fix.whenStable();
    const cmp = fix.componentInstance as TestCmp;

    expect(fix.componentInstance.select()!.nativeElement.value).toEqual('');

    act(() => cmp.options.update((o) => [...o, 'four']));
    await fix.whenStable();

    expect(fix.componentInstance.select()!.nativeElement.value).toEqual('four');
  });

  it("should resync the select value when an option's text changes to the field value", async () => {
    @Component({
      imports: [FormField],
      template: `
        <select #select [formField]="f">
          <option>{{ label() }}</option>
        </select>
      `,
    })
    class TestCmp {
      f = form(signal('two'));
      select = viewChild.required<ElementRef<HTMLSelectElement>>('select');
      label = signal('pending');
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    await fix.whenStable();
    const select = fix.componentInstance.select().nativeElement;

    expect(select.value).toEqual('');

    act(() => fix.componentInstance.label.set('two'));
    await fix.whenStable();

    expect(select.value).toEqual('two');
  });

  it("should resync the select value when an option's text changes away from the field value", async () => {
    @Component({
      imports: [FormField],
      template: `
        <select #select [formField]="f">
          <option>{{ label() }}</option>
        </select>
      `,
    })
    class TestCmp {
      f = form(signal('two'));
      select = viewChild.required<ElementRef<HTMLSelectElement>>('select');
      label = signal('two');
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    await fix.whenStable();
    const select = fix.componentInstance.select().nativeElement;

    expect(select.value).toEqual('two');

    act(() => fix.componentInstance.label.set('three'));
    await fix.whenStable();

    // No option matches the field value anymore, so nothing is selected.
    expect(select.value).toEqual('');
  });

  it('should resync the select value when text nested in an option changes', async () => {
    @Component({
      imports: [FormField],
      template: `
        <select #select [formField]="f">
          <option>
            <span>{{ label() }}</span>
          </option>
        </select>
      `,
    })
    class TestCmp {
      f = form(signal('two'));
      select = viewChild.required<ElementRef<HTMLSelectElement>>('select');
      label = signal('pending');
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    await fix.whenStable();
    const select = fix.componentInstance.select().nativeElement;

    expect(select.value).toEqual('');

    act(() => fix.componentInstance.label.set('two'));
    await fix.whenStable();

    expect(select.value).toEqual('two');
  });

  it('should resync the select value when the field value moves to the text of another option', async () => {
    @Component({
      imports: [FormField],
      template: `
        <select #select [formField]="f">
          <option value="">Choose</option>
          @for (label of labels(); track $index) {
            <option>{{ label }}</option>
          }
        </select>
      `,
    })
    class TestCmp {
      f = form(signal('two'));
      select = viewChild.required<ElementRef<HTMLSelectElement>>('select');
      labels = signal(['one', 'two']);
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    await fix.whenStable();
    const select = fix.componentInstance.select().nativeElement;

    expect(select.selectedIndex).toBe(2);

    act(() => fix.componentInstance.labels.set(['two', 'three']));
    await fix.whenStable();

    expect(select.selectedIndex).toBe(1);
    expect(select.value).toEqual('two');
  });

  it('should not resync the select value when the text of an option with an explicit value changes', async () => {
    @Component({
      imports: [FormField],
      template: `
        <select #select [formField]="f">
          <option [value]="value()">{{ label() }}</option>
        </select>
      `,
    })
    class TestCmp {
      f = form(signal('two'));
      select = viewChild.required<ElementRef<HTMLSelectElement>>('select');
      value = signal('two');
      label = signal('Two');
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    await fix.whenStable();
    const select = fix.componentInstance.select().nativeElement;

    expect(select.value).toEqual('two');

    // A resync writes the same value again, so the selection alone cannot show that none happened.
    const valueSetter = spyOnProperty(select, 'value', 'set').and.callThrough();

    act(() => fix.componentInstance.label.set('Second'));
    await fix.whenStable();

    expect(valueSetter).not.toHaveBeenCalled();
    expect(select.value).toEqual('two');

    // Positive control for the spy: a changed value attribute does trigger a resync.
    act(() => fix.componentInstance.value.set('other'));
    await fix.whenStable();

    expect(valueSetter).toHaveBeenCalled();
    // The option no longer matches the field value, so nothing is selected.
    expect(select.value).toEqual('');
  });

  it('initializes a required value input before the component lifecycle runs', () => {
    let initialValue: string | undefined = undefined;
    @Component({
      selector: 'my-input',
      template: '<input #i [value]="value()" (input)="value.set(i.value)" />',
    })
    class CustomInput implements FormValueControl<string> {
      value = model<string>(undefined!); // TODO: add back model.required

      ngOnInit(): void {
        initialValue = this.value();
      }
    }

    @Component({
      imports: [FormField, CustomInput],
      template: `<my-input [formField]="f" />`,
    })
    class TestCmp {
      f = form<string>(signal('test'));
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    expect(initialValue as string | undefined).toBe('test');
  });

  it('does not interfere with a component which accepts a field input directly', () => {
    @Component({
      selector: 'my-wrapper',
      template: `{{ formField()().value() }}`,
    })
    class WrapperCmp {
      readonly formField = input.required<Field<string>>();
    }

    @Component({
      template: `<my-wrapper [formField]="f" />`,
      imports: [WrapperCmp, FormField],
    })
    class TestCmp {
      f = form(signal('test'));
    }

    const el = act(() => TestBed.createComponent(TestCmp)).nativeElement;
    expect(el.textContent).toBe('test');
  });

  describe('field bindings', () => {
    it('should update when a bound control is created or destroyed', async () => {
      const f = form(signal(''), {injector: TestBed.inject(Injector)});
      expect(f().formFieldBindings()).toEqual([]);

      const fixture = act(() =>
        TestBed.createComponent(TestStringControl, {
          bindings: [inputBinding('formField', () => f)],
        }),
      );
      expect(f().formFieldBindings()).toEqual([fixture.componentInstance.fieldDirective()]);

      act(() => fixture.destroy());
      expect(f().formFieldBindings()).toEqual([]);
    });

    it(`should contain 'FormField' instance for each bound control`, async () => {
      const f = form(signal(''), {injector: TestBed.inject(Injector)});
      const fixture1 = act(() =>
        TestBed.createComponent(TestStringControl, {
          bindings: [inputBinding('formField', () => f)],
        }),
      );
      expect(f().formFieldBindings()).toEqual([fixture1.componentInstance.fieldDirective()]);

      const fixture2 = act(() =>
        TestBed.createComponent(TestStringControl, {
          bindings: [inputBinding('formField', () => f)],
        }),
      );
      expect(f().formFieldBindings()).toEqual([
        fixture1.componentInstance.fieldDirective(),
        fixture2.componentInstance.fieldDirective(),
      ]);
    });

    it(`should update when a different 'FieldTree' is bound`, async () => {
      const f1 = form(signal(''), {injector: TestBed.inject(Injector)});
      const f2 = form(signal(''), {injector: TestBed.inject(Injector)});
      const control = signal(f1);
      const fixture = act(() =>
        TestBed.createComponent(TestStringControl, {
          bindings: [inputBinding('formField', control)],
        }),
      );
      expect(f1().formFieldBindings()).toEqual([fixture.componentInstance.fieldDirective()]);
      expect(f2().formFieldBindings()).toEqual([]);

      act(() => control.set(f2));
      expect(f1().formFieldBindings()).toEqual([]);
      expect(f2().formFieldBindings()).toEqual([fixture.componentInstance.fieldDirective()]);
    });

    it(`should not include 'FormField' instance for '[formField]' inputs on components`, () => {
      @Component({
        selector: 'complex-control',
        template: ``,
      })
      class ComplexControl {
        readonly formField = input.required<Field<string>>();
      }

      @Component({
        template: `<complex-control [formField]="f" />`,
        imports: [ComplexControl, FormField],
      })
      class TestCmp {
        f = form(signal('test'));
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      expect(fixture.componentInstance.f().formFieldBindings()).toHaveSize(0);
    });

    it(`should manually register pass-through instance as a form field binding`, () => {
      @Component({
        selector: 'complex-control',
        template: ``,
      })
      class ComplexControl {
        readonly formField = input.required<Field<string>>();

        constructor() {
          inject(FormField, {optional: true, self: true})?.registerAsBinding();
        }
      }

      @Component({
        template: `<complex-control [formField]="f" />`,
        imports: [ComplexControl, FormField],
      })
      class TestCmp {
        f = form(signal('test'));
        formField = viewChild.required(FormField);
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const instance = fixture.componentInstance;
      expect(instance.f().formFieldBindings()).toEqual([instance.formField()]);
    });
  });

  it('should synchronize disabled reasons', () => {
    @Component({
      selector: 'my-input',
      template: '<input #i [value]="value()" (input)="value.set(i.value)" />',
    })
    class CustomInput implements FormValueControl<string> {
      value = model('');
      disabledReasons = input<readonly WithOptionalFieldTree<DisabledReason>[]>([]);
    }

    @Component({
      template: ` <my-input [formField]="f" /> `,
      imports: [CustomInput, FormField],
    })
    class ReadonlyTestCmp {
      myInput = viewChild.required<CustomInput>(CustomInput);
      data = signal('');
      f = form(this.data, (p) => {
        disabled(p, {when: () => 'Currently unavailable'});
      });
    }

    const comp = act(() => TestBed.createComponent(ReadonlyTestCmp)).componentInstance;

    expect(comp.myInput().disabledReasons()).toEqual([
      {message: 'Currently unavailable', fieldTree: comp.f},
    ]);
  });

  it('should synchronize validity status', () => {
    @Component({
      selector: 'my-input',
      template: '<input #i [value]="value()" (input)="value.set(i.value)" />',
    })
    class CustomInput implements FormValueControl<string> {
      value = model('');
      invalid = input(false);
    }

    @Component({
      template: ` <my-input [formField]="f" /> `,
      imports: [CustomInput, FormField],
    })
    class ReadonlyTestCmp {
      myInput = viewChild.required<CustomInput>(CustomInput);
      data = signal('');
      f = form(this.data, (p) => {
        required(p);
      });
    }

    const comp = act(() => TestBed.createComponent(ReadonlyTestCmp)).componentInstance;
    expect(comp.myInput().invalid()).toBe(true);
    act(() => comp.f().value.set('valid'));
    expect(comp.myInput().invalid()).toBe(false);
  });

  it('should synchronize hidden status', () => {
    @Component({
      selector: 'my-input',
      template: '<input #i [value]="value()" (input)="value.set(i.value)" />',
    })
    class CustomInput implements FormValueControl<string> {
      value = model('');
      hidden = input(false);
    }

    @Component({
      template: ` <my-input [formField]="f" /> `,
      imports: [CustomInput, FormField],
    })
    class HiddenTestCmp {
      myInput = viewChild.required<CustomInput>(CustomInput);
      data = signal('');
      f = form(this.data, (p) => {
        hidden(p, {when: ({value}) => value() === ''});
      });
    }

    const comp = act(() => TestBed.createComponent(HiddenTestCmp)).componentInstance;
    expect(comp.myInput().hidden()).toBe(true);
    act(() => comp.f().value.set('visible'));
    expect(comp.myInput().hidden()).toBe(false);
  });

  it('should synchronize dirty status', () => {
    @Component({
      selector: 'my-input',
      template: '<input #i [value]="value()" (input)="value.set(i.value)" />',
    })
    class CustomInput implements FormValueControl<string> {
      value = model('');
      dirty = input(false);
    }

    @Component({
      template: ` <my-input [formField]="f" /> `,
      imports: [CustomInput, FormField],
    })
    class DirtyTestCmp {
      myInput = viewChild.required<CustomInput>(CustomInput);
      data = signal('');
      f = form(this.data);
    }

    const comp = act(() => TestBed.createComponent(DirtyTestCmp)).componentInstance;
    expect(comp.myInput().dirty()).toBe(false);
    act(() => comp.f().markAsDirty());
    expect(comp.myInput().dirty()).toBe(true);
  });

  it('should synchronize pending status', async () => {
    const {promise, resolve} = Promise.withResolvers<ValidationError[]>();

    @Component({
      selector: 'my-input',
      template: '<input #i [value]="value()" (input)="value.set(i.value)" />',
    })
    class CustomInput implements FormValueControl<string> {
      value = model('');
      pending = input(false);
    }

    @Component({
      template: ` <my-input [formField]="f" /> `,
      imports: [CustomInput, FormField],
    })
    class PendingTestCmp {
      myInput = viewChild.required<CustomInput>(CustomInput);
      data = signal('test');
      f = form(this.data, (p) => {
        validateAsync(p, {
          params: () => [],
          factory: (params) =>
            resource({
              params,
              loader: () => promise,
            }),
          onSuccess: (results) => results,
          onError: () => null,
        });
      });
    }

    const fix = act(() => TestBed.createComponent(PendingTestCmp));

    expect(fix.componentInstance.myInput().pending()).toBe(true);

    resolve([]);
    await promise;
    await fix.whenStable();
    expect(fix.componentInstance.myInput().pending()).toBe(false);
  });

  it(`should mark field as touched on native control 'blur' event`, () => {
    @Component({
      imports: [FormField],
      template: `<input [formField]="f" />`,
    })
    class TestCmp {
      f = form(signal(''));
    }

    const fixture = act(() => TestBed.createComponent(TestCmp));
    const input = fixture.nativeElement.firstChild as HTMLInputElement;
    const field = fixture.componentInstance.f;

    expect(field().touched()).toBe(false);

    act(() => {
      input.dispatchEvent(new Event('blur'));
    });

    expect(field().touched()).toBe(true);
  });

  it('should not notify the change detection scheduler on blur when control is already touched', () => {
    // provideZonelessChangeDetection is required so that ChangeDetectionScheduler is
    // wired into the LView environment. In zone mode the scheduler slot is null and
    // markViewDirty never calls notify(), making the test meaningless without it.
    TestBed.configureTestingModule({providers: [provideZonelessChangeDetection()]});

    @Component({
      imports: [FormField],
      template: `<input [formField]="f" />`,
    })
    class TestCmp {
      f = form(signal(''));
    }

    const fixture = act(() => TestBed.createComponent(TestCmp));
    const inputEl = fixture.nativeElement.firstChild as HTMLInputElement;
    const field = fixture.componentInstance.f;

    // Put the control into the already-touched state so the next blur is a no-op.
    act(() => field().markAsTouched());
    expect(field().touched()).toBe(true);

    const scheduler = TestBed.inject(ɵChangeDetectionScheduler);
    const notifySpy = spyOn(scheduler, 'notify');

    // Blur when already touched — nothing changed, so CD must not be scheduled.
    //
    // Regression: when the blur listener was registered via host.listenToDom('blur', ...),
    // wrapListener called markViewDirty unconditionally before running the callback, which
    // called scheduler.notify(NotificationSource.Listener) even when selfTouched was
    // already true and the signal write was a no-op.
    inputEl.dispatchEvent(new Event('blur'));

    expect(notifySpy).not.toHaveBeenCalled();
  });

  it('should synchronize with custom control touched status', () => {
    @Component({
      selector: 'my-input',
      template: '<input #i [value]="value()" (input)="value.set(i.value)" />',
    })
    class CustomInput implements FormValueControl<string> {
      readonly value = model('');
      readonly touched = input(false);
      readonly touch = output<void>();

      touchIt() {
        this.touch.emit();
      }
    }

    @Component({
      imports: [FormField, CustomInput],
      template: `<my-input [formField]="f" />`,
    })
    class TestCmp {
      f = form<string>(signal('test'));
      myInput = viewChild.required(CustomInput);
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    const field = fix.componentInstance.f;
    const myInput = fix.componentInstance.myInput();

    // Initial state
    expect(field().touched()).toBe(false);

    // View -> Model
    act(() => {
      myInput.touchIt();
    });
    expect(field().touched()).toBe(true);

    // Model -> View
    act(() => field().reset());
    expect(myInput.touched()).toBe(false);
  });

  it('should allow binding error and disabled messages through control or manually', () => {
    @Component({
      selector: 'my-input',
      template: `
        <input #i [value]="value()" (input)="value.set(i.value)" />
        @for (reason of disabledReasons(); track $index) {
          <p class="disabled-reason">{{ reason.message }}</p>
        }
        @for (error of errors(); track $index) {
          <p class="error">{{ error.message }}</p>
        }
      `,
    })
    class CustomInput implements FormValueControl<string> {
      value = model('');
      disabledReasons = input<readonly WithOptionalFieldTree<DisabledReason>[]>([]);
      errors = input<readonly WithOptionalFieldTree<ValidationError>[]>([]);
    }

    @Component({
      imports: [FormField, CustomInput],
      template: `
        <my-input [(value)]="model" [disabledReasons]="disabledReasons" [errors]="errors" />
        <my-input [formField]="f" />
      `,
    })
    class TestCmp {
      model = signal('');
      f = form(this.model, (p) => {
        required(p, {message: 'schema error'});
        disabled(p, {when: ({value}) => (value() === 'disabled' ? 'schema disabled' : false)});
      });
      disabledReasons = [{message: 'manual disabled'}];
      errors = [{kind: 'error', message: 'manual error'}];
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    expect([...fix.nativeElement.querySelectorAll('.error')].map((e) => e.textContent)).toEqual([
      'manual error',
      'schema error',
    ]);
    act(() => fix.componentInstance.model.set('disabled'));
    expect(
      [...fix.nativeElement.querySelectorAll('.disabled-reason')].map((e) => e.textContent),
    ).toEqual(['manual disabled', 'schema disabled']);
  });

  it('should bind to native control that has directive injecting ViewContainerRef', () => {
    @Directive({selector: 'input'})
    class InputDirective {
      vcr = inject(ViewContainerRef);
    }

    @Component({
      imports: [FormField, InputDirective],
      template: `<input [formField]="f" />`,
    })
    class TestCmp {
      f = form(signal('test'));
    }

    const fix = act(() => TestBed.createComponent(TestCmp));
    const input = fix.nativeElement.firstChild as HTMLInputElement;
    const cmp = fix.componentInstance as TestCmp;

    // Initial state
    expect(input.value).toBe('test');

    // Model -> View
    act(() => cmp.f().value.set('testing'));
    expect(input.value).toBe('testing');

    // View -> Model
    act(() => {
      input.value = 'typing';
      input.dispatchEvent(new Event('input'));
    });
    expect(cmp.f().value()).toBe('typing');
  });

  describe('should work with different input types', () => {
    it('should sync string field with number type input', () => {
      @Component({
        imports: [FormField],
        template: `<input type="number" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal('123'));
      }

      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const cmp = fix.componentInstance as TestCmp;

      // Initial state
      expect(input.value).toBe('123');

      // Model -> View
      act(() => cmp.f().value.set('456'));
      expect(input.value).toBe('456');

      // View -> Model
      act(() => {
        input.value = '789';
        input.dispatchEvent(new Event('input'));
      });
      expect(cmp.f().value()).toBe('789');
    });

    it('should sync number field with number type input', () => {
      @Component({
        imports: [FormField],
        template: `<input type="number" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal<number | null>(123));
      }

      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const cmp = fix.componentInstance as TestCmp;

      // Initial state
      expect(input.value).toBe('123');

      // Model -> View
      act(() => cmp.f().value.set(456));
      expect(input.value).toBe('456');

      // View -> Model
      act(() => {
        input.value = '789';
        input.dispatchEvent(new Event('input'));
      });
      expect(cmp.f().value()).toBe(789);
    });

    it('should sync string field with date type input', () => {
      @Component({
        imports: [FormField],
        template: `<input type="date" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal('2024-01-01'));
      }

      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const cmp = fix.componentInstance as TestCmp;

      // Initial state
      expect(input.value).toBe('2024-01-01');

      // Model -> View
      act(() => cmp.f().value.set('2025-02-02'));
      expect(input.value).toBe('2025-02-02');

      // View -> Model
      act(() => {
        input.value = '2026-03-03';
        input.dispatchEvent(new Event('input'));
      });
      expect(cmp.f().value()).toBe('2026-03-03');
    });

    it('should sync date field with date type input', () => {
      @Component({
        imports: [FormField],
        template: `<input type="date" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal<Date | null>(new Date('2024-01-01T12:00:00Z')));
      }

      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const cmp = fix.componentInstance as TestCmp;

      // Initial state
      expect(input.value).toBe('2024-01-01');

      // Model -> View
      act(() => cmp.f().value.set(new Date('2025-02-02T12:00:00Z')));
      expect(input.value).toBe('2025-02-02');

      // View -> Model
      act(() => {
        input.value = '2026-03-03';
        input.dispatchEvent(new Event('input'));
      });
      expect(cmp.f().value()).toEqual(new Date('2026-03-03T00:00:00.000Z'));
    });

    it('should sync number field with date type input', () => {
      @Component({
        imports: [FormField],
        template: `<input type="date" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal(new Date('2024-01-01T12:00:00Z').valueOf()));
      }

      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const cmp = fix.componentInstance as TestCmp;

      // Initial state
      expect(input.value).toBe('2024-01-01');

      // Model -> View
      act(() => cmp.f().value.set(new Date('2025-02-02T12:00:00Z').valueOf()));
      expect(input.value).toBe('2025-02-02');

      // View -> Model
      act(() => {
        input.value = '2026-03-03';
        input.dispatchEvent(new Event('input'));
      });
      expect(cmp.f().value()).toBe(new Date('2026-03-03T00:00:00.000Z').valueOf());
    });

    it('should sync number field with datetime-local type input', () => {
      @Component({
        imports: [FormField],
        template: `<input type="datetime-local" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal<number | null>(new Date('2024-01-01T12:30:00Z').valueOf()));
      }

      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const cmp = fix.componentInstance as TestCmp;

      // Initial state
      expect(input.valueAsNumber).toBe(new Date('2024-01-01T12:30:00Z').valueOf());

      // Model -> View
      let newDateTimestamp = new Date('2025-02-02T18:45:00Z').valueOf();
      act(() => cmp.f().value.set(newDateTimestamp));
      expect(input.valueAsNumber).toBe(newDateTimestamp);

      // View -> Model
      newDateTimestamp = new Date('2026-03-03T09:15:00Z').valueOf();
      act(() => {
        input.valueAsNumber = newDateTimestamp;
        input.dispatchEvent(new Event('input'));
      });
      expect(cmp.f().value()).toBe(newDateTimestamp);
    });

    it('should work inside a Shadow DOM component', () => {
      @Component({
        imports: [FormField],
        selector: 'shadow-cmp',
        encapsulation: ViewEncapsulation.ShadowDom,
        template: `<input type="date" [formField]="f" />`,
      })
      class ShadowCmp {
        f = form(signal('2024-01-01'));
      }

      const fix = act(() => TestBed.createComponent(ShadowCmp));
      const input = fix.nativeElement.shadowRoot.querySelector('input') as HTMLInputElement;
      const cmp = fix.componentInstance as ShadowCmp;

      act(() => {
        input.value = '';
        input.dispatchEvent(
          new AnimationEvent('animationstart', {animationName: 'ng-invalid', bubbles: true}),
        );
      });
      expect(cmp.f().value()).toBe('');
    });

    it('should re-evaluate validity and value when native UI clears date input without input event', () => {
      @Component({
        imports: [FormField],
        template: `<input type="date" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal('2024-01-01'));
      }

      const validityMonitor = configureTestValidityMonitor();
      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const cmp = fix.componentInstance as TestCmp;

      // 1. Start in valid input state
      expect(input.value).toBe('2024-01-01');
      // 2. Field should be valid
      expect(cmp.f().errors()).toEqual([]);

      // 3. Transition to bad input state (invalid input from the user keyboard)
      act(() => {
        validityMonitor.setInputState(input, '', true);
      });

      // 4. Field should be invalid (parse error)
      expect(cmp.f().errors()).toEqual([jasmine.objectContaining({kind: 'parse'})]);

      // 5. Transition to empty input state (native UI clears date input without input event)
      act(() => {
        validityMonitor.setInputState(input, '', false);
      });

      // 6. Field should be valid again (parse error gone)
      expect(cmp.f().errors()).toEqual([]);
      expect(cmp.f().value()).toBe('');
    });

    it('should mark the field dirty when native UI clears the date to null without input event', () => {
      @Component({
        imports: [FormField],
        template: `<input type="date" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal('2024-01-01'));
      }

      const validityMonitor = configureTestValidityMonitor();
      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const cmp = fix.componentInstance as TestCmp;

      // 1. Start with a valid date, pristine.
      expect(cmp.f().value()).toBe('2024-01-01');
      expect(cmp.f().dirty()).toBe(false);

      // 2. Transition to bad input state. This clears the native value, so an `input` event fires
      //    and the field is dirtied even though the parse failed and the model value is unchanged.
      act(() => {
        validityMonitor.setInputState(input, '', true);
      });
      expect(cmp.f().errors()).toEqual([jasmine.objectContaining({kind: 'parse'})]);
      expect(cmp.f().value()).toBe('2024-01-01');
      expect(cmp.f().dirty()).toBe(true);

      // 3. Native UI clears the date to empty WITHOUT an `input` event
      //    (only the validity-monitor callback fires).
      act(() => {
        validityMonitor.setInputState(input, '', false);
      });

      // 4. Value is cleared and, because the value actually changed, the field is dirty.
      expect(cmp.f().errors()).toEqual([]);
      expect(cmp.f().value()).toBe('');
      expect(cmp.f().dirty()).toBe(true);
    });

    it('should mark the field dirty when a parse error is cleared without changing the value', () => {
      @Component({
        imports: [FormField],
        template: `<input type="date" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal(''));
      }

      const validityMonitor = configureTestValidityMonitor();
      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const cmp = fix.componentInstance as TestCmp;

      expect(cmp.f().dirty()).toBe(false);

      // The user types a date the input can't parse. The model value never leaves `''`.
      act(() => validityMonitor.setInputState(input, '', true));
      expect(cmp.f().errors()).toEqual([jasmine.objectContaining({kind: 'parse'})]);
      expect(cmp.f().dirty()).toBe(false);

      // Clearing that bad input resolves the parse error without changing the value. It is still a
      // user edit, so the field is dirtied.
      act(() => validityMonitor.setInputState(input, '', false));
      expect(cmp.f().errors()).toEqual([]);
      expect(cmp.f().value()).toBe('');
      expect(cmp.f().dirty()).toBe(true);
    });

    it('should mark the field dirty when the user types a value that fails to parse', () => {
      @Component({
        imports: [FormField],
        template: `<input type="number" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal<number | null>(5));
      }

      const validityMonitor = configureTestValidityMonitor();
      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const cmp = fix.componentInstance as TestCmp;

      expect(input.value).toBe('5');
      expect(cmp.f().dirty()).toBe(false);

      // Typing `e` into a number input empties `value` and flags `badInput`, so the parse fails
      // and no value ever reaches the model. The user still edited the field.
      act(() => validityMonitor.setInputState(input, '', true));

      expect(cmp.f().errors()).toEqual([jasmine.objectContaining({kind: 'parse'})]);
      expect(cmp.f().value()).toBe(5);
      expect(cmp.f().dirty()).toBe(true);
    });

    it('should not be dirty when the initial validity animation fires on load', () => {
      @Component({
        imports: [FormField],
        template: `<input type="date" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal(''), (p) => {
          required(p, {message: 'required field'});
        });
      }

      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const field = fix.componentInstance.f;

      expect(field().dirty()).toBe(false);
      expect(field().touched()).toBe(false);

      // The browser runs the `:valid` / `:invalid` animation as soon as the input is rendered. An
      // empty required date renders as `:invalid`, so `ng-invalid` fires without any interaction.
      act(() => {
        input.dispatchEvent(
          new AnimationEvent('animationstart', {animationName: 'ng-invalid', bubbles: true}),
        );
      });

      expect(field().dirty()).toBe(false);
      expect(field().touched()).toBe(false);
    });

    it('should not be dirty when the initial validity animation fires on a Date model', () => {
      @Component({
        imports: [FormField],
        template: `<input type="date" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal<Date | null>(new Date('2024-01-01T00:00:00.000Z')));
      }

      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const field = fix.componentInstance.f;

      expect(input.value).toBe('2024-01-01');
      expect(field().dirty()).toBe(false);

      // `valueAsDate` hands back a new `Date` on every read, so the sync triggered by the initial
      // animation must compare the instant rather than the object identity.
      act(() => {
        input.dispatchEvent(
          new AnimationEvent('animationstart', {animationName: 'ng-valid', bubbles: true}),
        );
      });

      expect(field().dirty()).toBe(false);
      expect(field().value()).toEqual(new Date('2024-01-01T00:00:00.000Z'));
    });

    // An invalid `Date` has a `NaN` timestamp, and `NaN === NaN` is false, so comparing instants
    // alone reports a change on every sync and dirties the field on load. See #69632.
    it('should not be dirty when the initial validity animation fires on an invalid Date model', () => {
      @Component({
        imports: [FormField],
        template: `<input type="date" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal<Date | null>(new Date('invalid')));
      }

      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const field = fix.componentInstance.f;

      expect(field().dirty()).toBe(false);

      act(() => {
        input.dispatchEvent(
          new AnimationEvent('animationstart', {animationName: 'ng-invalid', bubbles: true}),
        );
      });

      expect(field().dirty()).toBe(false);
      // The model keeps the value the app supplied; the sync must not silently null it out.
      expect(Number.isNaN((field().value() as Date).getTime())).toBe(true);
    });

    // A string the input can't parse as a date is rejected outright, so the DOM value stays empty
    // while the model still holds the original string. Comparing the two as values reports a change
    // on every sync and dirties the field on load. See #69632.
    it('should not be dirty when the initial validity animation fires on an unparseable string model', () => {
      @Component({
        imports: [FormField],
        template: `<input type="date" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal('invalid-date'));
      }

      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const field = fix.componentInstance.f;

      // The browser refuses a value it can't parse as a date, leaving the input empty.
      expect(input.value).toBe('');
      expect(field().dirty()).toBe(false);

      act(() => {
        input.dispatchEvent(
          new AnimationEvent('animationstart', {animationName: 'ng-invalid', bubbles: true}),
        );
      });

      expect(field().dirty()).toBe(false);
      // The model keeps the value the app supplied; the sync must not silently empty it.
      expect(field().value()).toBe('invalid-date');
    });

    // A `Date` can hold more precision than any of these inputs keeps: `date` drops the time,
    // `month` the day, `time` the date, and `week` snaps to the start of the week. The value read
    // back therefore differs from the model through no action of the user. See #69632.
    it('should not be dirty when the initial validity animation fires on a Date the input truncates', () => {
      @Component({
        imports: [FormField],
        template: `
          <input type="date" [formField]="f.date" />
          <input type="month" [formField]="f.month" />
          <input type="time" [formField]="f.time" />
          <input type="week" [formField]="f.week" />
        `,
      })
      class TestCmp {
        f = form(
          signal<{date: Date | null; month: Date | null; time: Date | null; week: Date | null}>({
            date: new Date('2024-03-15T12:34:56.000Z'),
            month: new Date('2024-03-15T12:34:56.000Z'),
            time: new Date('2024-03-15T12:34:56.000Z'),
            week: new Date('2024-03-15T12:34:56.000Z'),
          }),
        );
      }

      const fix = act(() => TestBed.createComponent(TestCmp));
      const cmp = fix.componentInstance as TestCmp;
      const inputs = Array.from(
        (fix.nativeElement as HTMLElement).querySelectorAll('input'),
      ) as HTMLInputElement[];
      const fields = [cmp.f.date, cmp.f.month, cmp.f.time, cmp.f.week];

      expect(inputs.map((i) => i.getAttribute('type'))).toEqual(['date', 'month', 'time', 'week']);
      expect(fields.map((field) => field().dirty())).toEqual([false, false, false, false]);

      act(() => {
        for (const input of inputs) {
          input.dispatchEvent(
            new AnimationEvent('animationstart', {animationName: 'ng-invalid', bubbles: true}),
          );
        }
      });

      expect(fields.map((field) => field().dirty())).toEqual([false, false, false, false]);
      // Each model keeps its full instant rather than the truncated value the input displays.
      const instant = new Date('2024-03-15T12:34:56.000Z').getTime();
      expect(fields.map((field) => (field().value() as Date).getTime())).toEqual([
        instant,
        instant,
        instant,
        instant,
      ]);
    });

    // The initial `:valid` / `:invalid` animation fires for every input type we track validity on,
    // not just `date`, so none of them may dirty their field on load. See #69632.
    //
    // The types are spelled out statically: a template built by interpolating the type into a
    // template literal is not statically analyzable, so the compiler would emit the raw
    // `type="${type}"` text and the browser would silently fall back to a `text` input.
    it('should not be dirty when the initial validity animation fires on any date-like input', () => {
      @Component({
        imports: [FormField],
        template: `
          <input type="date" [formField]="f.date" />
          <input type="datetime-local" [formField]="f.datetimeLocal" />
          <input type="month" [formField]="f.month" />
          <input type="time" [formField]="f.time" />
          <input type="week" [formField]="f.week" />
        `,
      })
      class TestCmp {
        f = form(signal({date: '', datetimeLocal: '', month: '', time: '', week: ''}));
      }

      const fix = act(() => TestBed.createComponent(TestCmp));
      const cmp = fix.componentInstance as TestCmp;
      const inputs = Array.from(
        (fix.nativeElement as HTMLElement).querySelectorAll('input'),
      ) as HTMLInputElement[];
      const fields = [cmp.f.date, cmp.f.datetimeLocal, cmp.f.month, cmp.f.time, cmp.f.week];

      // Guards against the interpolation trap described above. This reads the attribute rather
      // than `input.type` because browsers report `text` for types they don't implement (Firefox
      // does so for `month` and `week`), which would make the assertion browser-dependent.
      expect(inputs.map((i) => i.getAttribute('type'))).toEqual([
        'date',
        'datetime-local',
        'month',
        'time',
        'week',
      ]);
      expect(fields.map((field) => field().dirty())).toEqual([false, false, false, false, false]);

      act(() => {
        for (const input of inputs) {
          input.dispatchEvent(
            new AnimationEvent('animationstart', {animationName: 'ng-invalid', bubbles: true}),
          );
        }
      });

      expect(fields.map((field) => field().dirty())).toEqual([false, false, false, false, false]);
      expect(cmp.f().value()).toEqual({
        date: '',
        datetimeLocal: '',
        month: '',
        time: '',
        week: '',
      });
    });

    it('should not be dirty when the initial validity animation fires on a null model', () => {
      @Component({
        imports: [FormField],
        template: `<input type="date" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal<Date | null>(null));
      }

      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const field = fix.componentInstance.f;

      expect(input.value).toBe('');
      expect(field().dirty()).toBe(false);

      act(() => {
        input.dispatchEvent(
          new AnimationEvent('animationstart', {animationName: 'ng-invalid', bubbles: true}),
        );
      });

      expect(field().dirty()).toBe(false);
      expect(field().value()).toBe(null);
    });

    it('should not be dirty when the initial validity animation fires on a numeric model', () => {
      const timestamp = Date.UTC(2024, 0, 1);

      @Component({
        imports: [FormField],
        template: `<input type="date" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal(timestamp));
      }

      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const field = fix.componentInstance.f;

      expect(input.value).toBe('2024-01-01');
      expect(field().dirty()).toBe(false);

      act(() => {
        input.dispatchEvent(
          new AnimationEvent('animationstart', {animationName: 'ng-valid', bubbles: true}),
        );
      });

      expect(field().dirty()).toBe(false);
      expect(field().value()).toBe(timestamp);
    });

    it('should still be dirtied by a real edit to a date input', () => {
      @Component({
        imports: [FormField],
        template: `<input type="date" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal('2024-01-01'));
      }

      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const field = fix.componentInstance.f;

      // The load-time animation must not mask a subsequent genuine edit.
      act(() => {
        input.dispatchEvent(
          new AnimationEvent('animationstart', {animationName: 'ng-valid', bubbles: true}),
        );
      });
      expect(field().dirty()).toBe(false);

      act(() => {
        input.value = '2024-06-15';
        input.dispatchEvent(new Event('input'));
      });

      expect(field().dirty()).toBe(true);
      expect(field().value()).toBe('2024-06-15');
    });

    it('should re-evaluate validity and value when native UI clears time input without input event', () => {
      @Component({
        imports: [FormField],
        template: `<input type="time" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal('12:00'));
      }

      const validityMonitor = configureTestValidityMonitor();
      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const cmp = fix.componentInstance as TestCmp;

      // 1. Start in valid input state
      expect(input.value).toBe('12:00');
      // 2. Field should be valid
      expect(cmp.f().errors()).toEqual([]);

      // 3. Transition to bad input state (invalid input from the user keyboard)
      act(() => {
        validityMonitor.setInputState(input, '', true);
      });

      // 4. Field should be invalid (parse error)
      expect(cmp.f().errors()).toEqual([jasmine.objectContaining({kind: 'parse'})]);

      // 5. Transition to empty input state (native UI clears time input without input event)
      act(() => {
        validityMonitor.setInputState(input, '', false);
      });

      // 6. Field should be valid again (parse error gone)
      expect(cmp.f().errors()).toEqual([]);
      expect(cmp.f().value()).toBe('');
    });

    // Firefox doesn't support <input type="month">
    (!isFirefox() ? it : xit)(
      'should re-evaluate validity and value when native UI clears month input without input event',
      () => {
        @Component({
          imports: [FormField],
          template: `<input type="month" [formField]="f" />`,
        })
        class TestCmp {
          f = form(signal('2024-01'));
        }

        const validityMonitor = configureTestValidityMonitor();
        const fix = act(() => TestBed.createComponent(TestCmp));
        const input = fix.nativeElement.firstChild as HTMLInputElement;
        const cmp = fix.componentInstance as TestCmp;

        // 1. Start in valid input state
        expect(input.value).toBe('2024-01');
        // 2. Field should be valid
        expect(cmp.f().errors()).toEqual([]);

        // 3. Transition to bad input state (invalid input from the user keyboard)
        act(() => {
          validityMonitor.setInputState(input, '', true);
        });

        // 4. Field should be invalid (parse error)
        expect(cmp.f().errors()).toEqual([jasmine.objectContaining({kind: 'parse'})]);

        // 5. Transition to empty input state (native UI clears month input without input event)
        act(() => {
          validityMonitor.setInputState(input, '', false);
        });

        // 6. Field should be valid again (parse error gone)
        expect(cmp.f().errors()).toEqual([]);
        expect(cmp.f().value()).toBe('');
      },
    );

    // Firefox doesn't support <input type="week">
    (!isFirefox() ? it : xit)(
      'should re-evaluate validity and value when native UI clears week input without input event',
      () => {
        @Component({
          imports: [FormField],
          template: `<input type="week" [formField]="f" />`,
        })
        class TestCmp {
          f = form(signal('2024-W01'));
        }

        const validityMonitor = configureTestValidityMonitor();
        const fix = act(() => TestBed.createComponent(TestCmp));
        const input = fix.nativeElement.firstChild as HTMLInputElement;
        const cmp = fix.componentInstance as TestCmp;

        // 1. Start in valid input state
        expect(input.value).toBe('2024-W01');
        // 2. Field should be valid
        expect(cmp.f().errors()).toEqual([]);

        // 3. Transition to bad input state (invalid input from the user keyboard)
        act(() => {
          validityMonitor.setInputState(input, '', true);
        });

        // 4. Field should be invalid (parse error)
        expect(cmp.f().errors()).toEqual([jasmine.objectContaining({kind: 'parse'})]);

        // 5. Transition to empty input state (native UI clears week input without input event)
        act(() => {
          validityMonitor.setInputState(input, '', false);
        });

        // 6. Field should be valid again (parse error gone)
        expect(cmp.f().errors()).toEqual([]);
        expect(cmp.f().value()).toBe('');
      },
    );

    it('should re-evaluate validity and value when native UI clears datetime-local input without input event', () => {
      @Component({
        imports: [FormField],
        template: `<input type="datetime-local" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal('2024-01-01T12:00'));
      }

      const validityMonitor = configureTestValidityMonitor();
      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const cmp = fix.componentInstance as TestCmp;

      // 1. Start in valid input state
      expect(input.value).toBe('2024-01-01T12:00');
      // 2. Field should be valid
      expect(cmp.f().errors()).toEqual([]);

      // 3. Transition to bad input state (invalid input from the user keyboard)
      act(() => {
        validityMonitor.setInputState(input, '', true);
      });

      // 4. Field should be invalid (parse error)
      expect(cmp.f().errors()).toEqual([jasmine.objectContaining({kind: 'parse'})]);

      // 5. Transition to empty input state (native UI clears datetime-local input without input event)
      act(() => {
        validityMonitor.setInputState(input, '', false);
      });

      // 6. Field should be valid again (parse error gone)
      expect(cmp.f().errors()).toEqual([]);
      expect(cmp.f().value()).toBe('');
    });

    it('should sync string field with color type input', () => {
      @Component({
        imports: [FormField],
        template: `<input type="color" [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal('#ff0000'));
      }

      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const cmp = fix.componentInstance as TestCmp;

      // Initial state
      expect(input.value).toBe('#ff0000');

      // Model -> View
      act(() => cmp.f().value.set('#00ff00'));
      expect(input.value).toBe('#00ff00');

      // View -> Model
      act(() => {
        input.value = '#0000ff';
        input.dispatchEvent(new Event('input'));
      });
      expect(cmp.f().value()).toBe('#0000ff');
    });

    it('should sync string field with dynamically typed input', () => {
      @Component({
        imports: [FormField],
        template: `<input [type]="type()" [formField]="f" />`,
      })
      class TestCmp {
        readonly passwordVisible = signal(false);
        readonly type = computed(() => (this.passwordVisible() ? 'text' : 'password'));
        f = form(signal(''));
      }

      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const cmp = fix.componentInstance as TestCmp;

      // Initial state
      expect(input.type).toBe('password');

      // Model -> View as password
      act(() => cmp.f().value.set('123'));
      expect(input.value).toBe('123');

      // View -> Model as password
      act(() => {
        input.value = 'abc';
        input.dispatchEvent(new Event('input'));
      });
      expect(cmp.f().value()).toBe('abc');

      // Change input type
      act(() => cmp.passwordVisible.set(true));
      expect(input.type).toBe('text');

      // Model -> View as text
      act(() => cmp.f().value.set('123'));
      expect(input.value).toBe('123');

      // View -> Model as text
      act(() => {
        input.value = 'abc';
        input.dispatchEvent(new Event('input'));
      });
      expect(cmp.f().value()).toBe('abc');
    });

    it('should sync number with range type input', () => {
      @Component({
        imports: [FormField],
        template: `<input type="range" [formField]="form.range" />`,
      })
      class TestCmp {
        min = signal<number | undefined>(undefined);
        max = signal<number | undefined>(undefined);

        form = form(signal({range: 80}), (path) => {
          min(path.range, this.min);
          max(path.range, this.max);
        });
      }

      const fix = act(() => TestBed.createComponent(TestCmp));
      const input = fix.nativeElement.firstChild as HTMLInputElement;
      const cmp = fix.componentInstance as TestCmp;

      // Initial state
      expect(input.value).toBe('80');

      // Model -> View
      act(() => cmp.form().value.set({range: 150}));
      // Value is caped to max
      expect(input.value).toBe('100');

      cmp.min.set(0);
      cmp.max.set(200);

      act(() => cmp.form().value.set({range: 101}));
      expect(input.value).toBe('101');

      act(() => cmp.form().value.set({range: 220}));
      // Value is caped to max
      expect(input.value).toBe('200');
    });
  });

  describe('should be marked dirty by user interaction', () => {
    it('native control', () => {
      @Component({
        imports: [FormField],
        template: `<input [formField]="f" />`,
      })
      class TestCmp {
        f = form(signal(''));
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const input = fixture.nativeElement.firstChild as HTMLInputElement;
      const field = fixture.componentInstance.f;

      expect(field().dirty()).toBe(false);

      act(() => {
        input.value = 'typing';
        input.dispatchEvent(new Event('input'));
      });

      expect(field().dirty()).toBe(true);
    });

    it('custom control', () => {
      @Component({
        selector: 'my-input',
        template: '<input #i [value]="value()" (input)="value.set(i.value)" />',
      })
      class CustomInput implements FormValueControl<string> {
        value = model('');
      }

      @Component({
        imports: [FormField, CustomInput],
        template: `<my-input [formField]="f" />`,
      })
      class TestCmp {
        f = form<string>(signal(''));
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
      const field = fixture.componentInstance.f;

      expect(field().dirty()).toBe(false);

      act(() => {
        input.value = 'typing';
        input.dispatchEvent(new Event('input'));
      });

      expect(field().dirty()).toBe(true);
    });
  });

  it('should throw for invalid field directive host', () => {
    @Component({
      imports: [FormField],
      template: `<div [formField]="f"></div>`,
    })
    class TestCmp {
      f = form(signal(''));
    }

    expect(() => act(() => TestBed.createComponent(TestCmp))).toThrowError(
      /<div> is an invalid \[formField\] directive host\./,
    );
  });

  describe('array tracking', () => {
    it('should track primitive values in an array by index', () => {
      @Component({
        imports: [FormField],
        template: `
          @for (item of f; track item) {
            <input #control [formField]="item" />
          }
        `,
      })
      class TestCmp {
        readonly f = form(signal(['a', 'b']), {name: 'root'});
        readonly controls = viewChildren<ElementRef<HTMLInputElement>>('control');
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const component = fixture.componentInstance;
      const control0 = component.controls()[0].nativeElement;
      const control1 = component.controls()[1].nativeElement;
      expect(control0.value).toBe('a');
      expect(control1.value).toBe('b');
      expect(control0.name).toBe('root.0');
      expect(control1.name).toBe('root.1');
      expect(control1.compareDocumentPosition(control0))
        .withContext('control0 should precede control1')
        .toEqual(Node.DOCUMENT_POSITION_PRECEDING);

      act(() => component.f().value.update((items) => [items[1], items[0]]));

      // @for should not recreate views when swapped.
      expect(control0.isConnected).toBeTrue();
      expect(control1.isConnected).toBeTrue();

      // Controls should have swapped values.
      expect(control0.value).toBe('b');
      expect(control1.value).toBe('a');

      // Controls names should not have changed.
      expect(control0.name).toBe('root.0');
      expect(control1.name).toBe('root.1');

      expect(control1.compareDocumentPosition(control0))
        .withContext('control0 should precede control1')
        .toEqual(Node.DOCUMENT_POSITION_PRECEDING);
    });

    it('should track object values in an array by TrackingKey symbol', () => {
      @Component({
        imports: [FormField],
        template: `
          @for (item of f; track item) {
            <input #control [formField]="item.x" />
          }
        `,
      })
      class TestCmp {
        readonly f = form(signal([{x: 'a'}, {x: 'b'}]), {name: 'root'});
        readonly controls = viewChildren<ElementRef<HTMLInputElement>>('control');
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const component = fixture.componentInstance;
      const controlA = component.controls()[0].nativeElement;
      const controlB = component.controls()[1].nativeElement;
      expect(controlA.value).toBe('a');
      expect(controlB.value).toBe('b');
      expect(controlA.name).toBe('root.0.x');
      expect(controlB.name).toBe('root.1.x');
      expect(controlB.compareDocumentPosition(controlA))
        .withContext('controlA should precede controlB')
        .toEqual(Node.DOCUMENT_POSITION_PRECEDING);

      act(() => component.f().value.update((items) => [items[1], items[0]]));

      // @for should not recreate views when swapped.
      expect(controlA.isConnected).toBeTrue();
      expect(controlB.isConnected).toBeTrue();

      // Controls should have same value.
      expect(controlA.value).toBe('a');
      expect(controlB.value).toBe('b');

      // Controls names should have updated.
      expect(controlA.name).toBe('root.1.x');
      expect(controlB.name).toBe('root.0.x');

      expect(controlB.compareDocumentPosition(controlA))
        .withContext('controlA should follow controlB')
        .toEqual(Node.DOCUMENT_POSITION_FOLLOWING);
    });

    it('should track child arrays in an array by index', () => {
      @Component({
        imports: [FormField],
        template: `
          @for (item of f; track item) {
            <input #control [formField]="item[0]" />
          }
        `,
      })
      class TestCmp {
        readonly f = form(signal([['a'], ['b']]), {name: 'root'});
        readonly controls = viewChildren<ElementRef<HTMLInputElement>>('control');
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const component = fixture.componentInstance;
      const control0 = component.controls()[0].nativeElement;
      const control1 = component.controls()[1].nativeElement;
      expect(control0.value).toBe('a');
      expect(control1.value).toBe('b');
      expect(control0.name).toBe('root.0.0');
      expect(control1.name).toBe('root.1.0');
      expect(control1.compareDocumentPosition(control0))
        .withContext('control0 should precede control1')
        .toEqual(Node.DOCUMENT_POSITION_PRECEDING);

      act(() => component.f().value.update((items) => [items[1], items[0]]));

      // @for should not recreate views when swapped.
      expect(control0.isConnected).toBeTrue();
      expect(control1.isConnected).toBeTrue();

      // Controls should have swapped values.
      expect(control0.value).toBe('b');
      expect(control1.value).toBe('a');

      // Controls names should not have changed.
      expect(control0.name).toBe('root.0.0');
      expect(control1.name).toBe('root.1.0');

      expect(control1.compareDocumentPosition(control0))
        .withContext('control0 should precede control1')
        .toEqual(Node.DOCUMENT_POSITION_PRECEDING);
    });
  });

  describe('debounce', () => {
    it('should support native control', async () => {
      const {promise, resolve} = Promise.withResolvers<void>();

      @Component({
        imports: [FormField],
        template: `<input [formField]="f" />`,
      })
      class TestCmp {
        readonly f = form(signal(''), (p) => {
          debounce(p, () => promise);
        });
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const input = fixture.nativeElement.querySelector('input');

      act(() => {
        input.value = 'typing';
        input.dispatchEvent(new Event('input'));
      });
      expect(fixture.componentInstance.f().value()).toBe('');

      resolve();
      await promise;
      expect(fixture.componentInstance.f().value()).toBe('typing');
    });

    it('should support custom control', async () => {
      const {promise, resolve} = Promise.withResolvers<void>();

      @Component({
        selector: 'my-input',
        template: '<input #i [value]="value()" (input)="value.set(i.value)" />',
      })
      class CustomInput implements FormValueControl<string> {
        value = model('');
      }

      @Component({
        imports: [FormField, CustomInput],
        template: `<my-input [formField]="f" />`,
      })
      class TestCmp {
        readonly f = form(signal(''), (p) => {
          debounce(p, () => promise);
        });
        readonly customInput = viewChild.required(CustomInput);
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));

      act(() => fixture.componentInstance.customInput().value.set('typing'));
      expect(fixture.componentInstance.f().value()).toBe('');

      resolve();
      await promise;
      expect(fixture.componentInstance.f().value()).toBe('typing');
    });

    it('should reset control when debounced update is reset', async () => {
      const {promise, resolve} = Promise.withResolvers<void>();

      @Component({
        imports: [FormField],
        template: `<input [formField]="f" />`,
      })
      class TestCmp {
        readonly f = form(signal('initial'), (p) => {
          debounce(p, () => promise);
        });
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const input = fixture.nativeElement.querySelector('input');
      const cmp = fixture.componentInstance;

      expect(input.value).toBe('initial');

      act(() => {
        input.value = 'typing';
        input.dispatchEvent(new Event('input'));
      });
      expect(cmp.f().value()).toBe('initial');
      expect(input.value).toBe('typing');

      act(() => cmp.f().reset());

      expect(input.value).toBe('initial');
      expect(cmp.f().value()).toBe('initial');

      resolve();
      await promise;

      expect(input.value).toBe('initial');
      expect(cmp.f().value()).toBe('initial');
    });

    it('should reset child control when debounced update is reset at root', async () => {
      const {promise, resolve} = Promise.withResolvers<void>();

      @Component({
        imports: [FormField],
        template: `<input [formField]="f.child" />`,
      })
      class TestCmp {
        readonly f = form(signal({child: 'initial'}), (p) => {
          debounce(p, () => promise);
        });
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const input = fixture.nativeElement.querySelector('input');
      const cmp = fixture.componentInstance;

      expect(input.value).toBe('initial');

      act(() => {
        input.value = 'typing';
        input.dispatchEvent(new Event('input'));
      });
      expect(input.value).toBe('typing');
      expect(cmp.f().value()).toEqual({child: 'initial'});

      act(() => cmp.f().reset());

      expect(input.value).toBe('initial');
      expect(cmp.f().value()).toEqual({child: 'initial'});

      resolve();
      await promise;

      expect(input.value).toBe('initial');
      expect(cmp.f().value()).toEqual({child: 'initial'});
    });

    it('should write a value pending a blur debounce when the control is destroyed', () => {
      @Component({
        imports: [FormField],
        template: `
          @if (show()) {
            <input [formField]="f" />
          }
        `,
      })
      class TestCmp {
        readonly show = signal(true);
        readonly f = form(signal('initial'), (p) => {
          debounce(p, 'blur');
        });
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const input = fixture.nativeElement.querySelector('input');
      const cmp = fixture.componentInstance;

      act(() => {
        input.value = 'typing';
        input.dispatchEvent(new Event('input'));
      });
      expect(cmp.f().value()).toBe('initial');

      act(() => cmp.show.set(false));
      expect(cmp.f().value()).toBe('typing');
      expect(cmp.f().touched()).toBe(false);
    });

    it('should write a value pending a blur debounce when the control is bound to another field', () => {
      @Component({
        imports: [FormField],
        template: `<input [formField]="useFirst() ? f.first : f.second" />`,
      })
      class TestCmp {
        readonly useFirst = signal(true);
        readonly f = form(signal({first: '', second: ''}), (p) => {
          debounce(p.first, 'blur');
        });
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const input = fixture.nativeElement.querySelector('input');
      const cmp = fixture.componentInstance;

      act(() => {
        input.value = 'typing';
        input.dispatchEvent(new Event('input'));
      });
      expect(cmp.f().value()).toEqual({first: '', second: ''});

      act(() => cmp.useFirst.set(false));
      expect(cmp.f().value()).toEqual({first: 'typing', second: ''});
    });

    it('should not write a value pending a blur debounce when its field is removed', () => {
      @Component({
        imports: [FormField],
        template: `
          @for (item of f; track $index) {
            <input [formField]="item" />
          }
        `,
      })
      class TestCmp {
        readonly model = signal(['a', 'b']);
        readonly f = form(this.model, (p) => {
          applyEach(p, (item) => debounce(item, 'blur'));
        });
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const input = fixture.nativeElement.querySelectorAll('input')[1];
      const cmp = fixture.componentInstance;

      act(() => {
        input.value = 'typing';
        input.dispatchEvent(new Event('input'));
      });

      act(() => cmp.model.set(['a']));
      expect(cmp.model()).toEqual(['a']);
    });

    it('should not write a value pending a blur debounce while another control is still bound', () => {
      @Component({
        imports: [FormField],
        template: `
          @if (show()) {
            <input id="first" [formField]="f" />
          }
          <input id="second" [formField]="f" />
        `,
      })
      class TestCmp {
        readonly show = signal(true);
        readonly f = form(signal('initial'), (p) => {
          debounce(p, 'blur');
        });
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const second = fixture.nativeElement.querySelector('input#second');
      const cmp = fixture.componentInstance;

      act(() => {
        second.value = 'typing';
        second.dispatchEvent(new Event('input'));
      });
      expect(cmp.f().value()).toBe('initial');

      act(() => cmp.show.set(false));
      expect(cmp.f().value()).toBe('initial');

      act(() => second.dispatchEvent(new Event('blur')));
      expect(cmp.f().value()).toBe('typing');
    });
  });

  describe('config', () => {
    it('should apply classes based on config', () => {
      TestBed.configureTestingModule({
        providers: [
          provideSignalFormsConfig({
            classes: {
              'my-invalid-class': ({state}) => state().invalid(),
            },
          }),
        ],
      });

      @Component({
        imports: [FormField],
        template: `<input [formField]="f" />`,
      })
      class TestCmp {
        readonly f = form(signal(''), (p) => {
          required(p);
        });
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const input = fixture.nativeElement.firstChild as HTMLInputElement;
      expect(input.classList.contains('my-invalid-class')).toBe(true);

      act(() => fixture.componentInstance.f().value.set('valid'));
      expect(input.classList.contains('my-invalid-class')).toBe(false);
    });

    it('should apply NG_STATUS_CLASSES', () => {
      TestBed.configureTestingModule({
        providers: [
          provideSignalFormsConfig({
            classes: NG_STATUS_CLASSES,
          }),
        ],
      });

      @Component({
        imports: [FormField],
        template: `<input [formField]="f" />`,
      })
      class TestCmp {
        readonly f = form(signal(''), (p) => {
          required(p);
        });
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const input = fixture.nativeElement.firstChild as HTMLInputElement;

      // Initial state: invalid, pristine, untouched
      expect(input.classList.contains('ng-invalid')).toBe(true);
      expect(input.classList.contains('ng-pristine')).toBe(true);
      expect(input.classList.contains('ng-untouched')).toBe(true);
      expect(input.classList.contains('ng-valid')).toBe(false);
      expect(input.classList.contains('ng-dirty')).toBe(false);
      expect(input.classList.contains('ng-touched')).toBe(false);
      expect(input.classList.contains('ng-pending')).toBe(false);

      // Make it valid
      act(() => fixture.componentInstance.f().value.set('valid'));
      expect(input.classList.contains('ng-valid')).toBe(true);
      expect(input.classList.contains('ng-invalid')).toBe(false);

      // Make it dirty
      input.value = 'dirty';
      act(() => input.dispatchEvent(new Event('input')));
      expect(input.classList.contains('ng-dirty')).toBe(true);
      expect(input.classList.contains('ng-pristine')).toBe(false);

      // Touch it
      act(() => input.dispatchEvent(new Event('blur')));
      expect(input.classList.contains('ng-touched')).toBe(true);
      expect(input.classList.contains('ng-untouched')).toBe(false);
    });

    it('should apply classes on a custom and native control, but not a component with a `field` input', () => {
      TestBed.configureTestingModule({
        providers: [
          provideSignalFormsConfig({
            classes: {'always': () => true},
          }),
        ],
      });

      @Component({
        selector: 'custom-control',
        template: '',
      })
      class CustomControl implements FormValueControl<string> {
        readonly value = model.required<string>();
      }

      @Component({
        selector: 'custom-subform',
        template: '',
      })
      class CustomSubform {
        readonly formField = input.required<Field<string>>();
      }

      @Component({
        imports: [FormField, CustomControl, CustomSubform],
        template: `
          <input [formField]="f" />
          <custom-control [formField]="f" />
          <custom-subform [formField]="f" />
        `,
      })
      class TestCmp {
        readonly f = form(signal(''));
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const nativeCtrl = fixture.nativeElement.querySelector('input') as HTMLElement;
      const customCtrl = fixture.nativeElement.querySelector('custom-control') as HTMLElement;
      const customSubform = fixture.nativeElement.querySelector('custom-subform') as HTMLElement;

      expect(nativeCtrl.classList.contains('always')).toBe(true);
      expect(customCtrl.classList.contains('always')).toBe(true);
      expect(customSubform.classList.contains('always')).toBe(false);
    });

    it('should apply classes based on element', () => {
      TestBed.configureTestingModule({
        providers: [
          provideSignalFormsConfig({
            classes: {
              'multiline': ({element}) => element.tagName.toLowerCase() === 'textarea',
            },
          }),
        ],
      });

      @Component({
        imports: [FormField],
        template: `
          <input [formField]="f" />
          <textarea [formField]="f"></textarea>
        `,
      })
      class TestCmp {
        readonly f = form(signal(''));
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const input = fixture.nativeElement.querySelector('input');
      const textarea = fixture.nativeElement.querySelector('textarea');
      expect(input.classList.contains('multiline')).toBe(false);
      expect(textarea.classList.contains('multiline')).toBe(true);
    });

    it('should not apply classes to orphaned fields in a detached view', () => {
      const errors: unknown[] = [];
      TestBed.configureTestingModule({
        providers: [
          {provide: ErrorHandler, useValue: {handleError: (e: unknown) => errors.push(e)}},
          provideSignalFormsConfig({
            classes: NG_STATUS_CLASSES,
          }),
        ],
      });

      @Component({
        selector: 'test-rows',
        imports: [FormField],
        template: `
          @for (item of f.items; track item) {
            <input [formField]="item.name" />
          }
        `,
      })
      class TestRows {
        readonly changeDetectorRef = inject(ChangeDetectorRef);
        readonly model = signal({items: [{name: 'a'}, {name: 'b'}]});
        readonly f = form(this.model);
      }

      @Component({
        imports: [TestRows],
        template: `<test-rows />`,
      })
      class TestCmp {
        readonly rows = viewChild.required(TestRows);
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const rows = fixture.componentInstance.rows();
      rows.changeDetectorRef.detach();

      act(() => rows.model.set({items: [{name: 'c'}, {name: 'd'}]}));
      expect(errors).toEqual([]);

      rows.changeDetectorRef.reattach();
      act(() => rows.changeDetectorRef.markForCheck());
      const inputs = fixture.nativeElement.querySelectorAll('input');
      expect(inputs[0].value).toBe('c');
      expect(inputs[0].classList.contains('ng-valid')).toBe(true);
    });
  });

  it('should create & bind input when a macro task is running', async () => {
    const {promise, resolve} = Promise.withResolvers<void>();

    @Component({
      imports: [FormField],
      template: `
        <form>
          <select [formField]="form">
            <option value="us">United States</option>
            <option value="ca">Canada</option>
          </select>
        </form>
      `,
    })
    class FormComponent {
      form = form(signal('us'));
    }

    @Component({
      template: ``,
    })
    class App {
      vcr = inject(ViewContainerRef);
      constructor() {
        promise.then(() => {
          this.vcr.createComponent(FormComponent);
        });
      }
    }

    const fixture = act(() => TestBed.createComponent(App));

    resolve();
    await fixture.whenStable();

    const select = fixture.debugElement.parent!.nativeElement.querySelector('select');
    expect(select.value).toBe('us');
  });

  describe('reset', () => {
    it('should call reset on bound custom control', () => {
      let resetCalled = false;

      @Component({
        selector: 'custom-control',
        template: '',
      })
      class CustomControl implements FormValueControl<string> {
        readonly value = model.required<string>();
        reset() {
          resetCalled = true;
        }
      }

      @Component({
        template: ` <custom-control [formField]="f.child" /> `,
        imports: [CustomControl, FormField],
      })
      class TestCmp {
        readonly data = signal({child: 'initial'});
        readonly f = form(this.data);
      }

      const fixture = act(() => TestBed.createComponent(TestCmp));
      const comp = fixture.componentInstance;

      expect(resetCalled).toBe(false);

      act(() => comp.f().reset());

      expect(resetCalled).toBe(true);
    });

    it('should automatically reset transformedValue on field reset', () => {
      // --- 1. Component Setup ---
      // A custom UI control using the FVC pattern and `transformedValue` to validate parses.
      @Component({
        selector: 'custom-control',
        template: `<input #i [value]="rawValue()" (input)="rawValue.set(i.value)" />`,
      })
      class CustomControl implements FormValueControl<number | null> {
        readonly value = model.required<number | null>();
        // The `transformedValue` acts as the local view model. It isolates UI string states
        // from numeric model states and hooks up parse validation.
        protected readonly rawValue = transformedValue(this.value, {
          parse: (val) => {
            if (val === '') return {value: null};
            const num = Number(val);
            if (Number.isNaN(num)) {
              return {error: {kind: 'parse', message: `${val} is not numeric`}};
            }
            return {value: num};
          },
          format: (val) => val?.toString() ?? '',
        });
        getRawValueSignal() {
          return this.rawValue;
        }
      }

      @Component({
        template: ` <custom-control [formField]="f" /> `,
        imports: [CustomControl, FormField],
      })
      class TestCmp {
        readonly data = signal<number | null>(10);
        readonly f = form(this.data);
        readonly control = viewChild.required(CustomControl);
      }

      // --- 2. Initial Expectations ---
      // Model-to-UI successfully initializes both DOM value and validator states to valid.
      const fixture = act(() => TestBed.createComponent(TestCmp));
      const comp = fixture.componentInstance;
      const fvc = comp.control;
      const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;

      expect(input.value).toBe('10');
      expect(comp.f().errors().length).toBe(0);

      // --- 3. Simulating Parsing Error in UI ---
      // User types "abc" (invalid number string) in the input element.
      act(() => {
        input.value = 'abc';
        input.dispatchEvent(new Event('input'));
      });

      // Parse Validation expected outcomes:
      // - DOM element retains the invalid UI string.
      // - Model value retains the last valid state (remains 10).
      // - Parser flags a parsing validation error that surfaces to the field's active errors list.
      expect(input.value).toBe('abc');
      expect(comp.data()).toBe(10);
      expect(comp.f().errors().length).toBe(1);
      expect(comp.f().errors()[0].kind).toBe('parse');

      // --- 4. Execute Imperative Field Reset ---
      // Reset the field. Because we reset to the current model value (10), this verifies
      // the case where the model doesn't change, but the UI was out of sync with a parse error!
      act(() => comp.f().reset());

      // Model-to-UI Reset expected outcomes:
      // - The parse validation state and error lists are automatically cleared.
      // - The UI rawValue signal is cleanly forced back to the formatted model value (10).
      // - The DOM element value accurately reflects the model value, resolving the out-of-sync state.
      // - The reset callback operates under the hood utilizing the native original set, ensuring
      //   no UI-to-model write loopbacks happen to trigger redundant output events or re-sync loops.
      expect(comp.f().errors().length).toBe(0);
      expect(fvc().getRawValueSignal()()).toBe('10');
      expect(input.value).toBe('10');
    });

    it('should automatically reset native control parser errors on field reset', () => {
      // --- 1. Component Setup ---
      // A native <input> with a text-like binding mapped to a numeric model signal field.
      // This verifies the built-in text-to-numeric native element parser flow inside the framework.
      @Component({
        template: `<input type="text" [formField]="f" />`,
        imports: [FormField],
      })
      class TestCmp {
        readonly data = signal<number | null>(10);
        readonly f = form(this.data);
      }

      // --- 2. Initial Expectations ---
      // Model value successfully initializes the native DOM element and validates to true.
      const fixture = act(() => TestBed.createComponent(TestCmp));
      const comp = fixture.componentInstance;
      const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;

      expect(input.value).toBe('10');
      expect(comp.f().errors().length).toBe(0);

      // --- 3. Simulating Parsing Error in UI ---
      // User types "abc" in the numeric text element.
      act(() => {
        input.value = 'abc';
        input.dispatchEvent(new Event('input'));
      });

      // Native Parse Validation expected outcomes:
      // - DOM retains the invalid user input.
      // - Model retains valid state (remains 10).
      // - Native parser flags a parsing validation error on the native input directive.
      expect(input.value).toBe('abc');
      expect(comp.data()).toBe(10);
      expect(comp.f().errors().length).toBe(1);
      expect(comp.f().errors()[0].kind).toBe('parse');

      // --- 4. Execute Imperative Field Reset ---
      // Reset the field back to 10 (resetting to the same model value).
      act(() => comp.f().reset());

      // Native Reset expected outcomes:
      // - Native parser errors are successfully cleared and the field returns to valid status.
      // - The DOM value is immediately synchronized back to 10, forcing the DOM and model into
      //   sync even when change detection skips re-writing (as the model value didn't change!).
      expect(comp.f().errors().length).toBe(0);
      expect(input.value).toBe('10');
    });
  });
});

function setupRadioGroup() {
  @Component({
    imports: [FormField],
    template: `
      <form>
        <input type="radio" value="a" [formField]="f" />
        <input type="radio" value="b" [formField]="f" />
        <input type="radio" value="c" [formField]="f" />
      </form>
    `,
  })
  class TestCmp {
    f = form(signal('a'), {
      name: 'test',
    });
  }

  const fix = act(() => TestBed.createComponent(TestCmp));
  const formEl = (fix.nativeElement as HTMLElement).firstChild as HTMLFormElement;
  const inputs = Array.from(formEl.children) as HTMLInputElement[];

  const [inputA, inputB, inputC] = inputs;
  const cmp = fix.componentInstance as TestCmp;

  return {cmp, inputA, inputB, inputC};
}

function setupRadioWithBindingsGroup() {
  enum ABC {
    A = 'a',
    B = 'b',
    C = 'c',
  }
  @Component({
    imports: [FormField],
    template: `
      <form>
        <input type="radio" [formField]="f" [value]="ABC.A" />
        <input type="radio" [formField]="f" [value]="ABC.B" />
        <input type="radio" [formField]="f" [value]="ABC.C" />
      </form>
    `,
  })
  class TestCmp {
    f = form(signal(ABC.A), {
      name: 'test',
    });
    ABC = ABC;
  }

  const fix = act(() => TestBed.createComponent(TestCmp));
  const formEl = (fix.nativeElement as HTMLElement).firstChild as HTMLFormElement;
  const inputs = Array.from(formEl.children) as HTMLInputElement[];

  const [inputA, inputB, inputC] = inputs;
  const cmp = fix.componentInstance as TestCmp;

  return {cmp, inputA, inputB, inputC, ABC};
}
