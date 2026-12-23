/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {timeout} from '@angular/private/testing';
import {Injector} from '../../src/di';
import {EnvironmentInjector} from '../../src/di/r3_injector';
import {createEnvironmentInjector} from '../../src/render3/ng_module_ref';
import {computed} from '../../src/render3/reactivity/computed';
import {signal} from '../../src/render3/reactivity/signal';
import {resource, type ResourceSnapshot} from '../../src/resource';
import {paramsContext} from '../../src/resource/resource';
import {debounced} from '../../src/resource/debounce';
import {TestBed} from '../../testing';

describe('debounced', () => {
  let injector: Injector;

  beforeEach(() => {
    injector = TestBed.inject(Injector);
  });

  it('should start in resolved state', async () => {
    const source = signal('initial');
    const res = debounced(source, 10, {injector});

    TestBed.tick();

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('initial');

    TestBed.tick();
    await timeout(10);

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('initial');
  });

  it('should debounce updates', async () => {
    const source = signal('initial');
    const res = debounced(source, 10, {injector});

    TestBed.tick();
    await timeout(10);

    expect(res.status()).toBe('resolved');

    source.set('updated');
    TestBed.tick();

    // Should be loading, but retain previous value.
    expect(res.status()).toBe('loading');
    expect(res.value()).toBe('initial');

    await timeout(5);

    expect(res.status()).toBe('loading');
    expect(res.value()).toBe('initial');

    await timeout(5);

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('updated');
  });

  it('should restart debounce on rapid updates', async () => {
    const source = signal('initial');
    const res = debounced(source, 10, {injector});

    TestBed.tick();
    await timeout(10);

    source.set('update1');
    TestBed.tick();

    expect(res.status()).toBe('loading');

    await timeout(5);

    source.set('update2');
    TestBed.tick();
    await timeout(5); // Total 10 from start, but only 5 from update2

    expect(res.status()).toBe('loading');
    expect(res.value()).toBe('initial');

    await timeout(5); // Total 10 from update2

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('update2');
  });

  it('should transition to error state if source throws', async () => {
    const val = signal('initial');
    const source = computed(() => {
      if (val() === 'error') throw new Error('fail');
      return val();
    });
    const res = debounced(source, 10, {injector});
    TestBed.tick();
    await timeout(10);

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('initial');

    val.set('error');
    TestBed.tick();

    expect(res.status()).toBe('error');
    expect(res.error()).toEqual(new Error('fail'));
  });

  it('should cleanup timer when injector is destroyed', async () => {
    const parentInjector = TestBed.inject(EnvironmentInjector);
    const injector = createEnvironmentInjector([], parentInjector);
    const source = signal('initial');
    const res = debounced(source, 10, {injector});

    TestBed.tick();
    await timeout(10);

    source.set('updated');
    TestBed.tick();

    expect(res.status()).toBe('loading');

    injector.destroy();
    await timeout(10);

    // Verify it didn't update to 'resolved'
    expect(res.status()).toBe('loading');
    expect(res.value()).toBe('initial');
  });

  it('should support a custom wait function returning a promise', async () => {
    const source = signal('initial');
    let release: () => void = () => {};
    let calls = 0;

    const res = debounced(
      source,
      () =>
        new Promise<void>((resolve) => {
          calls++;
          release = resolve;
        }),
      {injector},
    );

    expect(res.status()).toBe('resolved');

    TestBed.tick();
    release();
    await timeout();

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('initial');

    source.set('updated');
    TestBed.tick();

    expect(res.status()).toBe('loading');
    expect(res.value()).toBe('initial');

    release();
    await timeout();

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('updated');
  });

  it('should support a custom wait function returning void (synchronous)', async () => {
    const source = signal('initial');
    const res = debounced(source, () => {}, {injector});

    expect(res.status()).toBe('resolved');

    TestBed.tick();

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('initial');

    source.set('updated');
    // Before effects run, debounced() doesn't yet know waitFn will return void synchronously.
    expect(res.status()).toBe('loading');
    expect(res.value()).toBe('initial');

    TestBed.tick();

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('updated');
  });

  it('should cancel previous promise when new value arrives', async () => {
    const source = signal('initial');
    let releaseInitial: () => void = () => {};
    let release1: () => void = () => {};
    let release2: () => void = () => {};

    const res = debounced(
      source,
      (val: string) =>
        new Promise<void>((resolve) => {
          if (val === 'initial') releaseInitial = resolve;
          if (val === 'update1') release1 = resolve;
          if (val === 'update2') release2 = resolve;
        }),
      {injector},
    );

    expect(res.status()).toBe('resolved');

    TestBed.tick();

    releaseInitial();
    await timeout();

    expect(res.status()).toBe('resolved');

    source.set('update1');
    TestBed.tick();

    expect(res.status()).toBe('loading');

    source.set('update2');
    TestBed.tick();

    expect(res.status()).toBe('loading');

    // Release first promise - should be ignored
    release1();
    await timeout();

    expect(res.status()).toBe('loading');
    expect(res.value()).toBe('initial');

    // Release second promise - should update
    release2();
    await timeout();

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('update2');
  });

  it('should not reload if value is equal to current resolved value (default equality)', async () => {
    const source = signal('initial');
    const res = debounced(source, 10, {injector});

    TestBed.tick();
    await timeout(10);

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('initial');

    source.set('initial'); // Same value
    TestBed.tick();

    expect(res.status()).toBe('resolved'); // Should not change status
  });

  it('should not restart debounce if value is equal to current pending value (default equality)', async () => {
    const source = signal('initial');
    const res = debounced(source, 10, {injector});

    TestBed.tick();
    await timeout(10);

    expect(res.status()).toBe('resolved');

    source.set('update1');
    TestBed.tick();

    expect(res.status()).toBe('loading');

    await timeout(5);
    source.set('update1'); // Same pending value

    TestBed.tick();
    await timeout(5); // Total 10 from first update1

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('update1');
  });

  it('should use custom equality function', async () => {
    const source = signal({id: 1, val: 'a'});
    const res = debounced(source, 10, {
      injector,
      equal: (a, b) => a.id === b.id,
    });

    TestBed.tick();
    await timeout(10);

    expect(res.value()).toEqual({id: 1, val: 'a'});

    source.set({id: 1, val: 'b'}); // Different object, same ID
    TestBed.tick();

    expect(res.status()).toBe('resolved'); // Should not reload
    expect(res.value()).toEqual({id: 1, val: 'a'});
  });

  it('should remain in error state until successfully recovered', async () => {
    const val = signal('initial');
    const source = computed(() => {
      if (val() === 'error') throw new Error('fail');
      return val();
    });
    const res = debounced(source, 10, {injector});

    TestBed.tick();
    await timeout(10);

    expect(res.value()).toBe('initial');

    val.set('error');
    TestBed.tick();

    expect(res.status()).toBe('error');
    expect(res.error()).toBeDefined();

    val.set('recovered');
    TestBed.tick();

    // Should remain in error state until new value is resolved.
    expect(res.status()).toBe('error');
    expect(res.error()).toBeDefined();

    await timeout(10);

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('recovered');
  });

  it('should report loading as soon as the source changes, before effects run', async () => {
    const source = signal('initial');
    const res = debounced(source, 10, {injector});

    TestBed.tick();
    await timeout(10);

    expect(res.status()).toBe('resolved');

    source.set('updated');

    // Read synchronously, before the effect had a chance to run.
    expect(res.status()).toBe('loading');
    expect(res.value()).toBe('initial');

    TestBed.tick();
    await timeout(10);

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('updated');
  });

  it('should stay resolved if the source changes back before effects run', async () => {
    const source = signal('initial');
    let waits = 0;
    const res = debounced(
      source,
      () => {
        waits++;
        return timeout(10);
      },
      {injector},
    );

    TestBed.tick();

    source.set('updated');
    expect(res.status()).toBe('loading');

    source.set('initial');
    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('initial');

    TestBed.tick();
    await timeout(10);

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('initial');
    expect(waits).toBe(0);
  });

  it('should debounce changes to an undefined value', async () => {
    const source = signal<string | undefined>('initial');
    const res = debounced(source, 10, {injector});

    TestBed.tick();

    source.set(undefined);

    expect(res.status()).toBe('loading');
    expect(res.value()).toBe('initial');

    TestBed.tick();

    expect(res.status()).toBe('loading');
    expect(res.value()).toBe('initial');

    await timeout(10);

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBeUndefined();
  });

  it('should pass the settled value to a custom wait function', async () => {
    const source = signal('initial');
    const lastValues: ResourceSnapshot<string>[] = [];
    const res = debounced(
      source,
      (_value, lastValue) => {
        lastValues.push(lastValue);
        return timeout(10);
      },
      {injector},
    );

    TestBed.tick();

    // A first change from a settled value.
    source.set('a');
    expect(res.status()).toBe('loading');
    TestBed.tick();

    // A rapid change while the previous wait is in progress.
    source.set('b');
    TestBed.tick();

    await timeout(10);

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('b');
    expect(lastValues).toEqual([
      {status: 'resolved', value: 'initial'},
      {status: 'loading', value: 'initial'},
    ]);
  });

  it('should keep its state when the source changes after the injector is destroyed', async () => {
    const parentInjector = TestBed.inject(EnvironmentInjector);
    const injector = createEnvironmentInjector([], parentInjector);
    const source = signal('initial');
    const res = debounced(source, 10, {injector});

    TestBed.tick();
    await timeout(10);

    injector.destroy();
    source.set('updated');

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('initial');

    TestBed.tick();
    await timeout(10);

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('initial');
  });

  it('should settle back to its last committed state if destroyed while reporting pre-effect loading', async () => {
    const parentInjector = TestBed.inject(EnvironmentInjector);
    const injector = createEnvironmentInjector([], parentInjector);
    const source = signal('initial');
    const res = debounced(source, 10, {injector});

    TestBed.tick();
    expect(res.status()).toBe('resolved');

    source.set('a');
    expect(res.status()).toBe('loading');
    expect(res.value()).toBe('initial');

    injector.destroy();

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('initial');

    source.set('b');
    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('initial');
  });

  it('should report an error as soon as the source throws, before effects run', async () => {
    const val = signal('initial');
    const source = computed(() => {
      if (val() === 'error') throw new Error('fail');
      return val();
    });
    const res = debounced(source, 10, {injector});

    TestBed.tick();
    await timeout(10);

    val.set('error');

    // Read synchronously, before the effect had a chance to run.
    expect(res.status()).toBe('error');
    expect(res.error()).toEqual(new Error('fail'));

    TestBed.tick();
    expect(res.status()).toBe('error');

    val.set('recovered');
    TestBed.tick();
    await timeout(10);

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('recovered');

    // Also while a wait is in progress.
    val.set('updated');
    TestBed.tick();
    expect(res.status()).toBe('loading');

    val.set('error');
    expect(res.status()).toBe('error');
    expect(res.error()).toEqual(new Error('fail'));

    TestBed.tick();
    await timeout(10);

    expect(res.status()).toBe('error');
  });

  it('should make a chained resource report loading as soon as the source changes', async () => {
    const source = signal('initial');
    const debouncedSource = debounced(source, 10, {injector});
    const res = resource({
      params: () => paramsContext.chain(debouncedSource),
      loader: async ({params}) => params,
      injector,
    });

    TestBed.tick();
    await timeout(10);

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('initial');

    source.set('updated');

    expect(res.status()).toBe('loading');
  });

  it('should stay resolved if the source transiently throws and recovers before effects run', async () => {
    const val = signal('initial');
    const source = computed(() => {
      if (val() === 'error') throw new Error('fail');
      return val();
    });
    let waits = 0;
    const res = debounced(
      source,
      () => {
        waits++;
        return timeout(10);
      },
      {injector},
    );

    TestBed.tick();
    expect(res.status()).toBe('resolved');

    val.set('error');
    expect(res.status()).toBe('error');

    val.set('initial');
    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('initial');

    TestBed.tick();
    await timeout(10);

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('initial');
    expect(waits).toBe(0);
  });

  it('should stay in error if an in-flight wait settles while the source is throwing', async () => {
    const val = signal('initial');
    const source = computed(() => {
      if (val() === 'error') throw new Error('fail');
      return val();
    });
    let release!: () => void;
    const res = debounced(
      source,
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      {injector},
    );

    TestBed.tick();

    val.set('updated');
    TestBed.tick();
    expect(res.status()).toBe('loading');

    val.set('error');
    expect(res.status()).toBe('error');

    // Previous wait settles before the effect runs to cancel it.
    release();
    await timeout();

    expect(res.status()).toBe('error');
    expect(res.error()).toEqual(new Error('fail'));

    TestBed.tick();
    expect(res.status()).toBe('error');
  });

  it('should return to loading if the source throws and recovers to the pending value before effects run', async () => {
    const val = signal('initial');
    const source = computed(() => {
      if (val() === 'error') throw new Error('fail');
      return val();
    });
    let release!: () => void;
    const res = debounced(
      source,
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      {injector},
    );

    TestBed.tick();

    val.set('updated');
    TestBed.tick();
    expect(res.status()).toBe('loading');

    val.set('error');
    expect(res.status()).toBe('error');

    val.set('updated');
    expect(res.status()).toBe('loading');
    expect(res.value()).toBe('initial');

    TestBed.tick();
    expect(res.status()).toBe('loading');

    release();
    await timeout();

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('updated');
  });

  it('should stay loading and not commit a stale value if an in-flight wait settles after the source already changed again', async () => {
    const source = signal('initial');
    let release1!: () => void;
    let release2!: () => void;
    const lastValues: ResourceSnapshot<string>[] = [];
    const res = debounced(
      source,
      (val, lastValue) => {
        lastValues.push(lastValue);
        return new Promise<void>((resolve) => {
          if (val === 'update1') release1 = resolve;
          if (val === 'update2') release2 = resolve;
        });
      },
      {injector},
    );

    TestBed.tick();

    source.set('update1');
    TestBed.tick();
    expect(res.status()).toBe('loading');

    // Source changes to update2 before effects run, and update1's promise settles first.
    source.set('update2');
    release1();
    await Promise.resolve();

    expect(res.status()).toBe('loading');
    expect(res.value()).toBe('initial');

    TestBed.tick();
    expect(res.status()).toBe('loading');
    expect(lastValues).toEqual([
      {status: 'resolved', value: 'initial'},
      {status: 'loading', value: 'initial'},
    ]);

    release2();
    await timeout();

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('update2');
  });

  it('should not commit a stale in-flight wait if the source throws and recovers before effects run', async () => {
    const val = signal('initial');
    const source = computed(() => {
      if (val() === 'error') throw new Error('fail');
      return val();
    });
    let release1!: () => void;
    let release2!: () => void;
    let calls = 0;
    const res = debounced(
      source,
      () =>
        new Promise<void>((resolve) => {
          calls++;
          if (calls === 1) release1 = resolve;
          if (calls === 2) release2 = resolve;
        }),
      {injector},
    );

    TestBed.tick();

    val.set('update1');
    TestBed.tick();
    expect(res.status()).toBe('loading');

    // Source throws, then the in-flight wait settles in a microtask before effects run.
    val.set('error');
    expect(res.status()).toBe('error');

    release1();
    await Promise.resolve();
    expect(res.status()).toBe('error');

    // Recovering to update1 before effects run must not resolve immediately with the stale wait.
    val.set('update1');
    expect(res.status()).toBe('loading');
    expect(res.value()).toBe('initial');

    TestBed.tick();
    expect(res.status()).toBe('loading');
    expect(calls).toBe(2);

    release2();
    await timeout();

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('update1');
  });

  it('should not emit duplicate snapshot updates when the effect commits a synchronously reported error', () => {
    const val = signal('initial');
    const err = new Error('fail');
    const source = computed(() => {
      if (val() === 'error') throw err;
      return val();
    });
    const res = debounced(source, 10, {injector});

    let evaluations = 0;
    const observed = computed(() => {
      evaluations++;
      return res.snapshot();
    });

    TestBed.tick();
    expect(observed().status).toBe('resolved');
    expect(evaluations).toBe(1);

    val.set('error');
    expect(observed().status).toBe('error');
    expect(evaluations).toBe(2);

    TestBed.tick();
    expect(observed().status).toBe('error');
    expect(evaluations).toBe(2);
  });

  it('should resolve to the latest value when a custom wait function reuses the same promise', async () => {
    const source = signal('initial');
    let release!: () => void;
    const sharedPromise = new Promise<void>((resolve) => {
      release = resolve;
    });
    const res = debounced(source, () => sharedPromise, {injector});

    TestBed.tick();

    source.set('update1');
    TestBed.tick();
    expect(res.status()).toBe('loading');

    source.set('update2');
    TestBed.tick();
    expect(res.status()).toBe('loading');

    release();
    await timeout();

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('update2');
  });

  it('should not debounce on initial tick for a non-memoized source', async () => {
    const query = signal('a');
    let evaluations = 0;
    const res = debounced(
      () => {
        evaluations++;
        return {q: query()};
      },
      10,
      {injector},
    );

    expect(res.status()).toBe('resolved');
    expect(res.value()).toEqual({q: 'a'});
    expect(evaluations).toBe(1);

    TestBed.tick();
    expect(res.status()).toBe('resolved');
    expect(res.value()).toEqual({q: 'a'});
    expect(evaluations).toBe(1);

    query.set('b');
    expect(res.status()).toBe('loading');
    expect(res.value()).toEqual({q: 'a'});

    TestBed.tick();
    expect(res.status()).toBe('loading');
    expect(evaluations).toBe(2);

    await timeout(10);
    expect(res.status()).toBe('resolved');
    expect(res.value()).toEqual({q: 'b'});
  });

  it('should throw if used in params of another resource', () => {
    const res = resource({
      params: () => debounced(signal(1), 1),
      loader: async () => {},
      injector,
    });
    expect(() => res.status()).toThrowError(
      /Cannot create a resource inside the `params` of another resource/,
    );
  });

  it('should preserve the in-params guard when chained inside another resource params', () => {
    const source = signal('initial');
    const debouncedSource = debounced(source, 10, {injector});
    const res = resource({
      params: (ctx) => {
        ctx.chain(debouncedSource);
        return debounced(signal(1), 1);
      },
      loader: async () => {},
      injector,
    });
    expect(() => res.status()).toThrowError(
      /Cannot create a resource inside the `params` of another resource/,
    );
  });

  it('should not track signals read inside a custom wait function', () => {
    const source = signal('initial');
    const delay = signal(10);
    let calls = 0;
    const res = debounced(
      source,
      () => {
        calls++;
        delay();
        return undefined;
      },
      {injector},
    );

    TestBed.tick();

    source.set('updated');
    TestBed.tick();
    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('updated');
    expect(calls).toBe(1);

    delay.set(20);
    TestBed.tick();
    expect(calls).toBe(1);
  });

  it('should cancel a previous wait and transition to error if a custom wait function throws synchronously', async () => {
    const source = signal('initial');
    let release1!: () => void;
    let release3!: () => void;
    const res = debounced(
      source,
      (val) => {
        if (val === 'update2') {
          throw new Error('wait failed');
        }
        return new Promise<void>((resolve) => {
          if (val === 'update1') release1 = resolve;
          if (val === 'update3') release3 = resolve;
        });
      },
      {injector},
    );

    TestBed.tick();

    source.set('update1');
    TestBed.tick();
    expect(res.status()).toBe('loading');

    source.set('update2');
    TestBed.tick();
    expect(res.status()).toBe('error');
    expect(res.error()).toEqual(new Error('wait failed'));

    release1();
    await timeout();
    expect(res.status()).toBe('error');
    expect(res.error()).toEqual(new Error('wait failed'));

    // Recovery on next update.
    source.set('update3');
    TestBed.tick();
    expect(res.status()).toBe('error');
    release3();
    await timeout();
    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('update3');
  });

  it('should transition to error if the active wait promise rejects and recover on next update', async () => {
    const source = signal('initial');
    let reject1!: (err: unknown) => void;
    let release2!: () => void;
    const res = debounced(
      source,
      (val) =>
        new Promise<void>((resolve, reject) => {
          if (val === 'update1') reject1 = reject;
          if (val === 'update2') release2 = resolve;
        }),
      {injector},
    );

    TestBed.tick();

    source.set('update1');
    TestBed.tick();
    expect(res.status()).toBe('loading');

    reject1(new Error('wait rejected'));
    await timeout();

    expect(res.status()).toBe('error');
    expect(res.error()).toEqual(new Error('wait rejected'));

    source.set('update2');
    TestBed.tick();
    expect(res.status()).toBe('error');

    release2();
    await timeout();
    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('update2');
  });

  it('should not commit an in-flight wait after an observed transient change with custom equal', async () => {
    const source = signal({id: 1, label: 'a'});
    let release1!: () => void;
    let release2!: () => void;
    let calls = 0;
    const res = debounced(
      source,
      () =>
        new Promise<void>((resolve) => {
          calls++;
          if (calls === 1) release1 = resolve;
          if (calls === 2) release2 = resolve;
        }),
      {injector, equal: (a, b) => a.id === b.id},
    );

    TestBed.tick();

    source.set({id: 2, label: 'b1'});
    TestBed.tick();
    expect(res.status()).toBe('loading');

    // Transient non-equal value observed before returning to an equal value prior to tick.
    source.set({id: 3, label: 'c'});
    expect(res.status()).toBe('loading');
    source.set({id: 2, label: 'b2'});

    release1();
    await Promise.resolve();

    expect(res.status()).toBe('loading');
    expect(res.value()).toEqual({id: 1, label: 'a'});

    TestBed.tick();
    expect(calls).toBe(2);

    release2();
    await timeout();

    expect(res.status()).toBe('resolved');
    expect(res.value()).toEqual({id: 2, label: 'b2'});
  });

  it('should ignore rejections from cancelled or destroyed waits', async () => {
    const parentInjector = TestBed.inject(EnvironmentInjector);
    const childInjector = createEnvironmentInjector([], parentInjector);
    const source = signal('initial');
    let reject1!: (err: unknown) => void;
    let release2!: () => void;
    let reject3!: (err: unknown) => void;

    const res = debounced(
      source,
      (val) =>
        new Promise<void>((resolve, reject) => {
          if (val === 'update1') reject1 = reject;
          if (val === 'update2') release2 = resolve;
          if (val === 'update3') reject3 = reject;
        }),
      {injector: childInjector},
    );

    TestBed.tick();

    source.set('update1');
    TestBed.tick();

    // Supersede update1 with update2, then reject update1's promise.
    source.set('update2');
    TestBed.tick();
    reject1(new Error('cancelled wait'));
    await timeout();

    expect(res.status()).toBe('loading');
    expect(res.value()).toBe('initial');

    release2();
    await timeout();
    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('update2');

    // Destroy while update3 is pending, then reject update3's promise.
    source.set('update3');
    TestBed.tick();
    childInjector.destroy();
    reject3(new Error('destroyed wait'));
    await timeout();

    expect(res.status()).toBe('loading');
    expect(res.value()).toBe('update2');
  });

  it('should ignore rejections from a superseded wait before effects run', async () => {
    const val = signal('initial');
    const source = computed(() => {
      if (val() === 'error') throw new Error('fail');
      return val();
    });
    let reject1!: (err: unknown) => void;
    let reject2!: (err: unknown) => void;
    let release3!: () => void;

    const res = debounced(
      source,
      (v) =>
        new Promise<void>((resolve, reject) => {
          if (v === 'update1') reject1 = reject;
          if (v === 'update2') reject2 = reject;
          if (v === 'update3') release3 = resolve;
        }),
      {injector},
    );

    TestBed.tick();

    val.set('update1');
    TestBed.tick();

    // Supersede update1 with update2 before effects run, then reject update1's promise.
    val.set('update2');
    reject1(new Error('superseded before tick'));
    await Promise.resolve();

    expect(res.status()).toBe('loading');
    expect(res.value()).toBe('initial');

    TestBed.tick();
    expect(res.status()).toBe('loading');

    // Source throws before effects run, then update2's promise rejects.
    val.set('error');
    reject2(new Error('superseded by error before tick'));
    await Promise.resolve();

    expect(res.status()).toBe('error');

    TestBed.tick();
    expect(res.status()).toBe('error');

    // Recovery still works cleanly.
    val.set('update3');
    TestBed.tick();
    release3();
    await timeout();

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('update3');
  });

  it('should not deadlock when equal is non-reflexive (e.g. === with NaN)', async () => {
    const source = signal<number>(NaN);
    let waits = 0;
    const res = debounced(
      source,
      () => {
        waits++;
        return timeout(10);
      },
      {injector, equal: (a, b) => a === b},
    );

    expect(res.status()).toBe('resolved');
    expect(Number.isNaN(res.value())).toBe(true);

    TestBed.tick();
    expect(res.status()).toBe('resolved');
    expect(waits).toBe(0);

    source.set(1);
    expect(res.status()).toBe('loading');
    TestBed.tick();
    await timeout(10);
    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe(1);

    source.set(NaN);
    expect(res.status()).toBe('loading');
    expect(res.value()).toBe(1);
    TestBed.tick();
    await timeout(10);
    expect(res.status()).toBe('resolved');
    expect(Number.isNaN(res.value())).toBe(true);
  });

  it('should resolve cleanly with equal: () => false', async () => {
    const source = signal({count: 0}, {equal: () => false});
    let waits = 0;
    const res = debounced(
      source,
      () => {
        waits++;
        return timeout(10);
      },
      {injector, equal: () => false},
    );

    expect(res.status()).toBe('resolved');
    expect(res.value()).toEqual({count: 0});

    TestBed.tick();
    expect(res.status()).toBe('resolved');
    expect(waits).toBe(0);

    const next = {count: 1};
    source.set(next);
    expect(res.status()).toBe('loading');
    expect(res.value()).toEqual({count: 0});

    TestBed.tick();
    expect(waits).toBe(1);
    await timeout(10);

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe(next);
  });

  it('should emit new resolved snapshots with equal: () => false even without reading loading', () => {
    const source = signal(1, {equal: () => false});
    const res = debounced(source, () => undefined, {injector, equal: () => false});

    let evaluations = 0;
    const observed = computed(() => {
      evaluations++;
      return res.snapshot();
    });

    TestBed.tick();
    expect(observed()).toEqual({status: 'resolved', value: 1});
    expect(evaluations).toBe(1);

    source.set(1);
    TestBed.tick();
    expect(observed()).toEqual({status: 'resolved', value: 1});
    expect(evaluations).toBe(2);
  });

  it('should not commit or start a wait if a custom wait function destroys the injector', async () => {
    const parentInjector = TestBed.inject(EnvironmentInjector);
    const childInjector = createEnvironmentInjector([], parentInjector);
    const source = signal('initial');
    let release!: () => void;

    const res = debounced(
      source,
      () => {
        childInjector.destroy();
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
      {injector: childInjector},
    );

    TestBed.tick();
    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('initial');

    source.set('updated');
    TestBed.tick();

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('initial');

    release();
    await timeout();

    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('initial');
  });

  it('should encapsulate non-Error values thrown by the source', () => {
    const val = signal('initial');
    const source = computed(() => {
      if (val() === 'error') {
        throw null;
      }
      return val();
    });
    const res = debounced(source, 10, {injector});

    TestBed.tick();
    expect(res.status()).toBe('resolved');

    val.set('error');
    expect(res.status()).toBe('error');
    expect(res.error()).toBeInstanceOf(Error);
    expect((res.error() as Error).cause).toBeNull();
    expect(() => res.value()).toThrowError(/Resource is currently in an error state/);
  });
});
