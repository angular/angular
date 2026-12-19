/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  afterRenderEffect,
  Component,
  computed,
  CUSTOM_ELEMENTS_SCHEMA,
  Directive,
  effect,
  ElementRef,
  inject,
  input,
  InputSignal,
  linkedSignal,
  output,
  OutputEmitterRef,
  resource,
  Signal,
  ResourceRef,
  signal,
  TemplateRef,
  viewChild,
  ViewContainerRef,
  ViewEncapsulation,
  WritableSignal,
} from '@angular/core';

import {RouterModule, RouterOutlet} from '@angular/router';
import {CookieRecipe} from './cookies.component';
import {HeavyComponent} from './heavy.component';
import {SamplePropertiesComponent} from './sample-properties.component';
import {ZippyComponent} from './zippy.component';

// structual directive example
@Directive({
  selector: '[appStructural]',
  host: {
    '[class.app-structural]': 'true',
  },
})
export class StructuralDirective {
  templateRef: TemplateRef<any> = inject(TemplateRef);
  viewContainerRef: ViewContainerRef = inject(ViewContainerRef);

  ngOnInit(): void {
    // Example of using the structural directive
    this.viewContainerRef.createEmbeddedView(this.templateRef);
  }
}

@Component({
  selector: 'app-demo-component',
  templateUrl: './demo-app.component.html',
  styleUrls: ['./demo-app.component.scss'],
  encapsulation: ViewEncapsulation.None,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  imports: [
    StructuralDirective,
    HeavyComponent,
    SamplePropertiesComponent,
    RouterOutlet,
    RouterModule,
    CookieRecipe,
  ],
})
export class DemoAppComponent {
  readonly zippy: Signal<ZippyComponent | undefined> = viewChild(ZippyComponent);
  readonly elementRef: Signal<ElementRef<any> | undefined> =
    viewChild<ElementRef>('elementReference');

  readonly inputOne: InputSignal<string> = input('input one', {alias: 'input_one'});
  readonly inputTwo: InputSignal<string> = input('input two');

  readonly outputOne: OutputEmitterRef<void> = output();
  readonly outputTwo: OutputEmitterRef<void> = output({alias: 'output_two'});

  primitiveSignal: WritableSignal<number> = signal(123);
  primitiveComputed: Signal<number> = computed(() => this.primitiveSignal() ** 2);
  objectSignal: WritableSignal<{
    name: string;
    age: number;
  }> = signal({name: 'John', age: 40});
  objectComputed: Signal<{
    age: number;
    name: string;
  }> = computed(() => {
    const original = this.objectSignal();
    return {...original, age: original.age + 1};
  });
  linkedPrimitive: WritableSignal<number> = linkedSignal({
    source: this.primitiveSignal,
    computation: (value) => value * 2,
  });

  demoRsrc: ResourceRef<unknown> = resource({
    defaultValue: 'default_value',
    loader: () => new Promise((res) => setTimeout(() => res('loaded_value'), 5000)),
  });

  getTitle(): '► Click to expand' | '▼ Click to collapse' {
    if (!this.zippy() || !this.zippy()?.visible) {
      return '► Click to expand';
    }
    return '▼ Click to collapse';
  }

  constructor() {
    afterRenderEffect(() => {
      this.zippy();
    });

    effect(() => {
      this.demoRsrc.isLoading();
    });
  }
}
