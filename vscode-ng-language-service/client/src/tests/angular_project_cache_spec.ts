/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {AngularProjectCache} from '../angular_project_cache';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

describe('AngularProjectCache', () => {
  it('deduplicates concurrent in-flight queries for the same URI and caches true results', async () => {
    const cache = new AngularProjectCache();
    const deferred = createDeferred<boolean | null>();
    let queryCount = 0;
    const query = () => {
      queryCount++;
      return deferred.promise;
    };

    const first = cache.getOrQuery('file:///app.ts', query);
    const second = cache.getOrQuery('file:///app.ts', query);
    expect(queryCount).toBe(1);

    deferred.resolve(true);
    expect(await Promise.all([first, second])).toEqual([true, true]);

    // Subsequent lookup hits the cache without issuing another query.
    expect(await cache.getOrQuery('file:///app.ts', query)).toBeTrue();
    expect(queryCount).toBe(1);
  });

  it('tracks different URIs independently', async () => {
    const cache = new AngularProjectCache();
    const firstDeferred = createDeferred<boolean | null>();
    const secondDeferred = createDeferred<boolean | null>();

    const first = cache.getOrQuery('file:///a.ts', () => firstDeferred.promise);
    const second = cache.getOrQuery('file:///b.ts', () => secondDeferred.promise);

    firstDeferred.resolve(true);
    secondDeferred.resolve(false);

    expect(await Promise.all([first, second])).toEqual([true, false]);
  });

  it('does not cache false, null, rejected, or synchronously throwing queries', async () => {
    const cache = new AngularProjectCache();
    const responses: Array<() => Promise<boolean | null>> = [
      () => Promise.resolve(false),
      () => Promise.resolve(null),
      () => Promise.reject(new Error('rpc failed')),
      () => {
        throw new Error('sync error');
      },
      () => Promise.resolve(true),
    ];
    let calls = 0;
    const query = () => responses[calls++]();

    expect(await cache.getOrQuery('file:///app.ts', query)).toBeFalse();
    expect(await cache.getOrQuery('file:///app.ts', query)).toBeFalse();
    expect(await cache.getOrQuery('file:///app.ts', query)).toBeFalse();
    expect(await cache.getOrQuery('file:///app.ts', query)).toBeFalse();
    expect(await cache.getOrQuery('file:///app.ts', query)).toBeTrue();
    expect(calls).toBe(5);

    // Once resolved to true, the result is cached.
    expect(await cache.getOrQuery('file:///app.ts', query)).toBeTrue();
    expect(calls).toBe(5);
  });

  it('invalidates cached entries on clear()', async () => {
    const cache = new AngularProjectCache();
    let calls = 0;

    expect(
      await cache.getOrQuery('file:///app.ts', () => {
        calls++;
        return Promise.resolve(true);
      }),
    ).toBeTrue();
    expect(calls).toBe(1);

    cache.clear();

    expect(
      await cache.getOrQuery('file:///app.ts', () => {
        calls++;
        return Promise.resolve(false);
      }),
    ).toBeFalse();
    expect(calls).toBe(2);
  });

  it('does not populate cache from a stale in-flight response after clear()', async () => {
    const cache = new AngularProjectCache();
    const staleDeferred = createDeferred<boolean | null>();
    let calls = 0;

    const staleRequest = cache.getOrQuery('file:///app.ts', () => {
      calls++;
      return staleDeferred.promise;
    });

    cache.clear();
    staleDeferred.resolve(true);
    expect(await staleRequest).toBeTrue();

    // The stale response must not have populated the cache.
    expect(
      await cache.getOrQuery('file:///app.ts', () => {
        calls++;
        return Promise.resolve(false);
      }),
    ).toBeFalse();
    expect(calls).toBe(2);
  });

  it('does not let a stale in-flight response clobber a newer in-flight query after clear()', async () => {
    const cache = new AngularProjectCache();
    const staleDeferred = createDeferred<boolean | null>();
    const freshDeferred = createDeferred<boolean | null>();
    let calls = 0;

    const staleRequest = cache.getOrQuery('file:///app.ts', () => {
      calls++;
      return staleDeferred.promise;
    });

    cache.clear();

    const freshRequest = cache.getOrQuery('file:///app.ts', () => {
      calls++;
      return freshDeferred.promise;
    });
    expect(calls).toBe(2);

    // Stale response finishes first; it must neither populate the cache nor remove the fresh
    // in-flight entry.
    staleDeferred.resolve(true);
    expect(await staleRequest).toBeTrue();

    // A concurrent caller arriving now must still deduplicate onto the fresh in-flight query.
    const joinedRequest = cache.getOrQuery('file:///app.ts', () => {
      calls++;
      return Promise.resolve(true);
    });
    expect(calls).toBe(2);

    freshDeferred.resolve(false);
    expect(await Promise.all([freshRequest, joinedRequest])).toEqual([false, false]);

    // Neither the stale true nor the fresh false was cached, so a follow-up retries cleanly.
    expect(
      await cache.getOrQuery('file:///app.ts', () => {
        calls++;
        return Promise.resolve(true);
      }),
    ).toBeTrue();
    expect(calls).toBe(3);
  });
});
