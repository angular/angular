/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  Component,
  createEnvironmentInjector,
  DestroyRef,
  EnvironmentInjector,
  inject,
  resource,
  ResourceRef,
  signal,
} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {FormControl} from '@angular/forms';
import {timeout, useAutoTick} from '@angular/private/testing';
import {compatForm} from '../../compat/public_api';
import {
  apply,
  applyEach,
  createManagedMetadataKey,
  form,
  metadata,
  SchemaOrSchemaFn,
  validateAsync,
} from '../../public_api';

describe('form lifecycle', () => {
  useAutoTick();

  // Release pending validation resources even if the field teardown under test fails.
  const resources: ResourceRef<string | undefined>[] = [];

  afterEach(() => {
    for (const ref of resources) {
      ref.destroy();
    }
    resources.length = 0;
  });

  function cleanupKey(onDestroy: () => void) {
    return createManagedMetadataKey(() => {
      inject(DestroyRef).onDestroy(onDestroy);
      return true;
    });
  }

  function pendingValidation(loads: AbortSignal[]): SchemaOrSchemaFn<{name: string}> {
    return (p) => {
      validateAsync(p.name, {
        params: ({value}) => value(),
        factory: (params) => {
          const ref = resource({
            params,
            loader: ({abortSignal}) => {
              loads.push(abortSignal);
              return new Promise<string>(() => {});
            },
          });
          resources.push(ref);
          return ref;
        },
        onSuccess: () => undefined,
        onError: () => undefined,
      });
    };
  }

  it('cleans up root and child fields when the form injector is destroyed before its first tick', () => {
    const injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const destroyed = jasmine.createSpy('destroyed');
    const rootKey = cleanupKey(() => destroyed('root'));
    const childKey = cleanupKey(() => destroyed('child'));
    const f = form(
      signal({name: ''}),
      (p) => {
        metadata(p, rootKey, () => undefined);
        metadata(p.name, childKey, () => undefined);
      },
      {injector},
    );
    expect(f().metadata(rootKey)).toBeTrue();
    expect(f.name().metadata(childKey)).toBeTrue();

    injector.destroy();

    expect(destroyed.calls.allArgs()).toEqual([['child'], ['root']]);
  });

  it('cleans up the remaining fields and reports all cleanup errors', () => {
    const injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const childError = new Error('child cleanup failed');
    const rootError = new Error('root cleanup failed');
    const childKey = cleanupKey(() => {
      throw childError;
    });
    const rootCleanup = jasmine.createSpy('rootCleanup').and.callFake(() => {
      throw rootError;
    });
    const rootKey = cleanupKey(rootCleanup);
    const f = form(
      signal({name: ''}),
      (p) => {
        metadata(p, rootKey, () => undefined);
        metadata(p.name, childKey, () => undefined);
      },
      {injector},
    );
    expect(f().metadata(rootKey)).toBeTrue();
    expect(f.name().metadata(childKey)).toBeTrue();

    expect(() => injector.destroy()).toThrow(
      jasmine.objectContaining({errors: [childError, rootError]}),
    );
    expect(rootCleanup).toHaveBeenCalledTimes(1);
  });

  it('reads an unmaterialized field in a later component destroy callback', () => {
    const saveDraft = jasmine.createSpy('saveDraft');

    @Component({template: ''})
    class Host {
      readonly f = form(signal({nested: {name: 'Alice'}}));

      constructor() {
        inject(DestroyRef).onDestroy(() => saveDraft(this.f.nested.name().value()));
      }
    }

    const fixture = TestBed.createComponent(Host);
    fixture.destroy();

    expect(saveDraft).toHaveBeenCalledOnceWith('Alice');
  });

  it('does not start managed metadata or async validation for fields first read during teardown', () => {
    const model = signal<{nested: {name: string} | undefined}>({nested: undefined});
    const createMetadata = jasmine.createSpy('createMetadata');
    const key = createManagedMetadataKey(createMetadata);
    const loads: AbortSignal[] = [];

    @Component({template: ''})
    class Host {
      readonly f = form(model, (p) => {
        metadata(p.nested!.name, key, () => undefined);
        apply(p.nested!, pendingValidation(loads));
      });

      constructor() {
        inject(DestroyRef).onDestroy(() => {
          model.set({nested: {name: 'Alice'}});
          const field = this.f.nested!.name();
          expect(field.value()).toBe('Alice');
          expect(field.metadata(key)).toBeUndefined();
          expect(field.pending()).toBeFalse();
          field.reloadValidation();
        });
      }
    }

    const fixture = TestBed.createComponent(Host);
    fixture.destroy();

    expect(createMetadata).not.toHaveBeenCalled();
    expect(loads).toEqual([]);
  });

  it('reads a lazy field in ngOnDestroy without creating managed metadata', () => {
    const createMetadata = jasmine.createSpy('createMetadata');
    const key = createManagedMetadataKey(createMetadata);
    const saveDraft = jasmine.createSpy('saveDraft');

    @Component({template: ''})
    class Host {
      readonly model = signal<{name?: string}>({});
      readonly f = form(this.model, (p) => metadata(p.name!, key, () => undefined));

      ngOnDestroy() {
        this.model.set({name: 'Alice'});
        saveDraft(this.f.name!().value());
      }
    }

    TestBed.createComponent(Host).destroy();

    expect(saveDraft).toHaveBeenCalledOnceWith('Alice');
    expect(createMetadata).not.toHaveBeenCalled();
  });

  it('reads a compat root in an earlier injector destroy callback without subscribing', () => {
    const injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const control = new FormControl('Alice', {nonNullable: true});
    const subscribe = spyOn(control.valueChanges, 'subscribe').and.callThrough();
    const saveDraft = jasmine.createSpy('saveDraft');
    injector.get(DestroyRef).onDestroy(() => saveDraft(f().value()));
    const f = compatForm(signal(control), {injector});

    injector.destroy();

    expect(saveDraft).toHaveBeenCalledOnceWith('Alice');
    expect(subscribe).not.toHaveBeenCalled();
  });

  it('cleans up fields when their owning component is destroyed', () => {
    const destroyed = jasmine.createSpy('destroyed');
    const key = cleanupKey(destroyed);

    @Component({template: ''})
    class Host {
      readonly f = form(signal(''), (p) => metadata(p, key, () => undefined));
    }

    const fixture = TestBed.createComponent(Host);
    expect(fixture.componentInstance.f().metadata(key)).toBeTrue();

    fixture.destroy();

    expect(destroyed).toHaveBeenCalledTimes(1);
  });

  for (const placement of ['root', 'child'] as const) {
    it(`cleans up a compat ${placement} field when the form injector is destroyed`, () => {
      const injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
      const control = new FormControl('Alice', {nonNullable: true});
      const subscribe = [
        spyOn(control.valueChanges, 'subscribe').and.callThrough(),
        spyOn(control.statusChanges, 'subscribe').and.callThrough(),
        spyOn(control.events, 'subscribe').and.callThrough(),
      ];
      const field =
        placement === 'root'
          ? compatForm(signal(control), {injector})
          : compatForm(signal({name: control}), {injector}).name;
      expect(field().value()).toBe('Alice');
      expect(field().valid()).toBeTrue();
      expect(field().touched()).toBeFalse();
      for (const spy of subscribe) {
        expect(spy).toHaveBeenCalled();
        expect(spy.calls.all().every(({returnValue}) => !returnValue.closed)).toBeTrue();
      }

      injector.destroy();

      for (const spy of subscribe) {
        expect(spy.calls.all().every(({returnValue}) => returnValue.closed)).toBeTrue();
      }
    });
  }

  it('can read a lazy compat child after teardown without subscribing to its control', () => {
    const injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const control = new FormControl('Alice', {nonNullable: true});
    const subscribe = spyOn(control.valueChanges, 'subscribe').and.callThrough();
    const f = compatForm(signal({name: control}), {injector});

    injector.destroy();

    expect(f.name().value()).toBe('Alice');
    expect(subscribe).not.toHaveBeenCalled();
  });

  it('cleans up a removed subtree child first even if cleanup throws', async () => {
    const injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const destroyed = jasmine.createSpy('destroyed');
    const error = new Error('child cleanup failed');
    const childKey = cleanupKey(() => {
      destroyed('child');
      throw error;
    });
    const parentKey = cleanupKey(() => destroyed('parent'));
    const model = signal([{name: 'Alice'}]);
    const f = form(
      model,
      (p) => {
        applyEach(p, (item) => {
          metadata(item, parentKey, () => undefined);
          metadata(item.name, childKey, () => undefined);
        });
      },
      {injector},
    );
    expect(f[0]().metadata(parentKey)).toBeTrue();
    expect(f[0].name().metadata(childKey)).toBeTrue();
    await timeout();

    model.set([]);
    expect(() => TestBed.tick()).toThrow(error);

    expect(destroyed.calls.allArgs()).toEqual([['child'], ['parent']]);
    expect(() => injector.destroy()).not.toThrow();
  });

  it('does not clean up removed fields again when the form injector is destroyed', async () => {
    const injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const destroyed = jasmine.createSpy('destroyed');
    const key = cleanupKey(destroyed);
    const model = signal(['first', 'second']);
    const f = form(model, (p) => applyEach(p, (item) => metadata(item, key, () => undefined)), {
      injector,
    });
    expect(f[0]().metadata(key)).toBeTrue();
    expect(f[1]().metadata(key)).toBeTrue();
    await timeout();

    model.set(['first']);
    await timeout();
    expect(destroyed).toHaveBeenCalledTimes(1);

    expect(() => injector.destroy()).not.toThrow();
    expect(destroyed).toHaveBeenCalledTimes(2);
  });

  it('aborts pending validation and stops reacting after the form injector is destroyed', async () => {
    const injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const loads: AbortSignal[] = [];
    const model = signal({name: 'first'});
    form(model, pendingValidation(loads), {injector});
    await timeout();
    expect(loads.length).toBe(1);
    expect(loads[0].aborted).toBeFalse();

    injector.destroy();

    expect(loads[0].aborted).toBeTrue();
    model.set({name: 'second'});
    await timeout();
    expect(loads.length).toBe(1);
  });

  it('aborts pending validation when the owning component is destroyed', async () => {
    const loads: AbortSignal[] = [];

    @Component({template: ''})
    class Host {
      readonly f = form(signal({name: 'first'}), pendingValidation(loads));
    }

    const fixture = TestBed.createComponent(Host);
    await timeout();
    expect(loads.length).toBe(1);
    expect(loads[0].aborted).toBeFalse();

    fixture.destroy();

    expect(loads[0].aborted).toBeTrue();
  });

  it('keeps validation alive until an explicitly provided injector is destroyed', async () => {
    const injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const loads: AbortSignal[] = [];

    @Component({template: ''})
    class Host {
      readonly model = signal({name: 'first'});
      readonly f = form(this.model, pendingValidation(loads), {injector});
    }

    const fixture = TestBed.createComponent(Host);
    await timeout();
    expect(loads.length).toBe(1);

    fixture.destroy();

    expect(loads[0].aborted).toBeFalse();
    fixture.componentInstance.model.set({name: 'second'});
    await timeout();
    expect(loads.length).toBe(2);
    expect(loads[1].aborted).toBeFalse();

    injector.destroy();

    expect(loads[1].aborted).toBeTrue();
  });
});
