/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  Component,
  computed,
  ElementRef,
  inject,
  Signal,
  signal,
  viewChild,
  WritableSignal,
} from '@angular/core';
import {SIGNAL} from '@angular/core/primitives/signals';

import {SampleService} from './sample.service';

@Component({
  selector: 'app-sample-properties',
  template: '',
  styles: [''],
})
export class SamplePropertiesComponent {
  readonly elementRef: Signal<ElementRef<any> | undefined> =
    viewChild<ElementRef>('elementReference');

  exampleService: SampleService = inject(SampleService);

  exampleBoolean = true;
  exampleString = 'John';
  exampleSymbol: symbol = Symbol.iterator;
  exampleNumber = 40;
  exampleBigint: bigint = BigInt(40);
  exampleUndefined = undefined;
  exampleNull = null;

  exampleObject = {name: 'John', age: 40};
  exampleArray: (
    | number
    | number[]
    | {
        name: string;
        age: number;
        skills: string[];
      }
  )[] = [1, 2, [3, 4], {name: 'John', age: 40, skills: ['JavaScript']}];
  exampleSet: Set<number> = new Set([1, 2, 3, 4, 5]);
  exampleMap: Map<unknown, unknown> = new Map<unknown, unknown>([
    ['name', 'John'],
    ['age', 40],
    [{id: 123}, undefined],
  ]);
  exampleDate: Date = new Date();
  exampleFunction = () => 'John';

  signalPrimitive: WritableSignal<number> = signal(123);
  computedPrimitive: Signal<number> = computed(() => this.signalPrimitive() ** 2);
  signalObject: WritableSignal<{
    name: string;
    age: number;
  }> = signal({name: 'John', age: 40});
  computedObject: Signal<{
    age: number;
    name: string;
  }> = computed(() => {
    const original = this.signalObject();
    return {...original, age: original.age + 1};
  });

  signalSymbol: symbol = SIGNAL;
}
