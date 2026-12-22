/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ApplicationRef, computed, effect, Injector, signal, untracked} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {form, isFieldTree} from '../../public_api';

describe('FieldTree proxy', () => {
  it('should not forward methods through the proxy', () => {
    const f = form(signal(new Date()), {injector: TestBed.inject(Injector)});
    // @ts-expect-error
    expect(f.getDate).toBe(undefined as any);
  });

  it('should allow spreading field arrays', () => {
    const f = form(signal([0, 1, 2]), {injector: TestBed.inject(Injector)});
    expect([...f].map((i) => i().value())).toEqual([0, 1, 2]);
  });

  it('should not allow mutation of the field structure', () => {
    const f = form(signal({arr: [0, 1]}), {injector: TestBed.inject(Injector)});
    // Just to have an expectation, really this test is just to check the typings below.
    expect(f).toBeDefined();
    // @ts-expect-error
    f.arr = f.arr;
    // @ts-expect-error
    f.arr[0] = f.arr[0];
  });

  it('should get keys and values for object field', () => {
    const f = form(signal({x: 1, y: 2}), {injector: TestBed.inject(Injector)});
    expect(Object.keys(f)).toEqual(['x', 'y']);
    expect(Object.getOwnPropertyNames(f)).toEqual(['x', 'y']);
    expect(Object.entries(f).map(([key, child]) => [key, child().value()])).toEqual([
      ['x', 1],
      ['y', 2],
    ]);
    expect(Object.values(f).map((child) => child().value())).toEqual([1, 2]);
  });

  it('should get keys and values for array field', () => {
    const f = form(signal([1, 2]), {injector: TestBed.inject(Injector)});
    expect(Object.keys(f)).toEqual(['0', '1']);
    expect(Object.getOwnPropertyNames(f)).toEqual(['0', '1', 'length']);
    expect(Object.entries(f).map(([key, child]) => [key, child().value()])).toEqual([
      ['0', 1],
      ['1', 2],
    ]);
    expect(Object.values(f).map((child) => child().value())).toEqual([1, 2]);
  });

  it('should be reactive when children change, but not on value mutations', async () => {
    const injector = TestBed.inject(Injector);
    const appRef = injector.get(ApplicationRef);
    const value = signal<{a: number; b?: number}>({a: 1});
    const f = form(value, {injector});
    expect(f.b).not.toBeDefined();

    const log: string[] = [];

    effect(
      () => {
        log.push(`a: ${f.a().value()}`);
      },
      {injector},
    );
    await appRef.whenStable();
    expect(log).toEqual(['a: 1']);

    value.set({a: 1, b: 2});
    await appRef.whenStable();
    expect(log).toEqual(['a: 1']);

    value.set({a: 2, b: 2});
    await appRef.whenStable();
    expect(log).toEqual(['a: 1', 'a: 2']);
  });

  it('should be reactive to array values swapping', async () => {
    const injector = TestBed.inject(Injector);
    const appRef = injector.get(ApplicationRef);
    const value = signal([{value: 1}, {value: 2}]);
    const f = form(value, {injector});

    const log: string[] = [];

    effect(
      () => {
        log.push(`[${untracked(f[0]().value).value}, ${untracked(f[1]().value).value}]`);
      },
      {injector},
    );
    await appRef.whenStable();
    expect(log).toEqual(['[1, 2]']);

    value.update((v) => [v[1], v[0]]);

    appRef.tick();
    expect(log).toEqual(['[1, 2]', '[2, 1]']);
  });

  it('should get keys and values for primitive field', () => {
    const f = form(signal(1), {injector: TestBed.inject(Injector)});
    expect(Object.keys(f)).toEqual([]);
    expect(Object.getOwnPropertyNames(f)).toEqual([]);
    expect(Object.entries(f)).toEqual([]);
    expect(Object.values(f)).toEqual([]);
  });

  it('should iterate over object field', () => {
    const f = form(signal({x: 1, y: 2}), {injector: TestBed.inject(Injector)});
    const result: [string, number][] = [];
    for (const [key, child] of f) {
      result.push([key, child().value()]);
    }
    expect(result).toEqual([
      ['x', 1],
      ['y', 2],
    ]);
  });

  it('should iterate over array field', () => {
    const f = form(signal([1, 2]), {injector: TestBed.inject(Injector)});
    const result: number[] = [];
    for (const child of f) {
      result.push(child().value());
    }
    expect(result).toEqual([1, 2]);
  });

  it('should not iterate over primitive field', () => {
    const f = form(signal(1), {injector: TestBed.inject(Injector)});
    expect(() => {
      // @ts-expect-error - not iterable
      for (const child of f) {
      }
    }).toThrow();
  });

  it('should support Function.prototype call, apply, and bind on FieldTree proxies', () => {
    const injector = TestBed.inject(Injector);
    const model = signal<{nickname?: string; items: number[]}>({nickname: 'ada', items: [1, 2]});
    const f = form(model, {injector});

    // Root object field
    expect(f.call(undefined).value()).toEqual({nickname: 'ada', items: [1, 2]});
    expect(f.apply(undefined, []).value()).toEqual({nickname: 'ada', items: [1, 2]});
    expect(f.bind(undefined)().value()).toEqual({nickname: 'ada', items: [1, 2]});

    // Optional child field (simulates downleveled optional chaining: `f.nickname?.().value()`)
    expect(f.nickname?.call(f).value()).toBe('ada');
    expect(f.nickname?.apply(f, []).value()).toBe('ada');
    expect(f.nickname?.bind(f)().value()).toBe('ada');

    // Array field
    expect(f.items.call(f).value()).toEqual([1, 2]);
    expect(f.items.apply(f, []).value()).toEqual([1, 2]);
    expect(f.items.bind(f)().value()).toEqual([1, 2]);

    // When optional field is absent
    model.set({items: []});
    expect(f.nickname?.call(f).value()).toBeUndefined();

    // Primitive root fields (including null and undefined)
    const primitiveForm = form(signal(42), {injector});
    expect(primitiveForm.call(undefined).value()).toBe(42);
    expect(primitiveForm.apply(undefined, []).value()).toBe(42);
    expect(primitiveForm.bind(undefined)().value()).toBe(42);

    const nullForm = form(signal<string | null>(null), {injector});
    expect(nullForm.call(undefined).value()).toBeNull();
    expect(nullForm.apply(undefined, []).value()).toBeNull();
    expect(nullForm.bind(undefined)().value()).toBeNull();

    const undefinedForm = form(signal<string | undefined>(undefined), {injector});
    expect(undefinedForm.call(undefined).value()).toBeUndefined();
    expect(undefinedForm.apply(undefined, []).value()).toBeUndefined();
    expect(undefinedForm.bind(undefined)().value()).toBeUndefined();

    expect(Object.getOwnPropertyDescriptor(primitiveForm, 'length')).toBeUndefined();
    expect(Object.getOwnPropertyDescriptor(nullForm, 'length')).toBeUndefined();
    expect(Object.getOwnPropertyDescriptor(undefinedForm, 'length')).toBeUndefined();

    // Object with `name` and `length` properties
    const namedForm = form(signal({name: 'ada', length: 3}), {injector});
    expect(namedForm.bind(undefined)().value().name).toBe('ada');
    expect(namedForm.bind(undefined)().value().length).toBe(3);

    // Object with own `call`/`apply`/`bind` properties explicitly set to `undefined`
    const explicitUndefinedModel = {call: undefined, apply: undefined, bind: undefined};
    const explicitUndefinedForm = form(
      signal<{call?: string; apply?: string; bind?: string}>(explicitUndefinedModel),
      {injector},
    ) as unknown as () => {value(): typeof explicitUndefinedModel};
    expect(explicitUndefinedForm.call(undefined).value()).toEqual(explicitUndefinedModel);
    expect(explicitUndefinedForm.apply(undefined, []).value()).toEqual(explicitUndefinedModel);
    expect(explicitUndefinedForm.bind(undefined)().value()).toEqual(explicitUndefinedModel);
  });

  it('should not materialize children when invoking call, apply, or bind', () => {
    const injector = TestBed.inject(Injector);
    const f = form(signal({a: 1, b: 2}), {injector});
    const node = f() as unknown as {structure: {_areChildrenMaterialized(): boolean}};

    expect(node.structure._areChildrenMaterialized()).toBe(false);
    expect(f.call(undefined).value()).toEqual({a: 1, b: 2});
    expect(f.apply(undefined, []).value()).toEqual({a: 1, b: 2});
    expect(f.bind(undefined)().value()).toEqual({a: 1, b: 2});
    expect(node.structure._areChildrenMaterialized()).toBe(false);
  });

  it('should support call, apply, and bind on an orphaned FieldTree without throwing', () => {
    const injector = TestBed.inject(Injector);
    const model = signal<{nickname?: string}>({nickname: 'ada'});
    const f = form(model, {injector});
    const nickname = f.nickname!;

    // Orphan the child field
    model.set({});

    const node = nickname();
    expect(nickname.call(f)).toBe(node);
    expect(nickname.apply(f, [])).toBe(node);
    expect(nickname.bind(f)()).toBe(node);
  });

  it('should prefer model fields named call, apply, or bind over Function.prototype methods', () => {
    const f = form(signal({call: 'a', apply: 'b', bind: 'c'}), {
      injector: TestBed.inject(Injector),
    });

    expect(f.call().value()).toBe('a');
    expect(f.apply().value()).toBe('b');
    expect(f.bind().value()).toBe('c');
  });

  it('should not forward other Function.prototype properties like name or length on objects', () => {
    const f = form(signal<{name?: string; length?: number}>({}), {
      injector: TestBed.inject(Injector),
    });

    expect(f.name).toBeUndefined();
    expect(f.length).toBeUndefined();
    expect(Object.keys(f)).toEqual([]);
  });

  it('should remain reactive when call, apply, or bind fields are added to the model', () => {
    const injector = TestBed.inject(Injector);
    const model = signal<{call?: boolean; apply?: boolean; bind?: boolean}>({});
    const f = form(model, {injector});

    const hasCall = computed(() => isFieldTree(f.call));
    const hasApply = computed(() => isFieldTree(f.apply));
    const hasBind = computed(() => isFieldTree(f.bind));

    expect(hasCall()).toBe(false);
    expect(hasApply()).toBe(false);
    expect(hasBind()).toBe(false);

    model.set({call: true, apply: true, bind: true});

    expect(hasCall()).toBe(true);
    expect(hasApply()).toBe(true);
    expect(hasBind()).toBe(true);
  });
});
