/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {timeout} from '@angular/private/testing';
import {BehaviorSubject, EMPTY, Observable, of, Subscriber, throwError} from 'rxjs';
import {
  ApplicationRef,
  Component,
  ErrorHandler,
  ɵCACHE_ACTIVE as CACHE_ACTIVE,
  Injector,
  makeStateKey,
  signal,
  TransferState,
} from '../../src/core';
import {ReactiveNode, SIGNAL} from '../../primitives/signals';
import {TestBed} from '../../testing';
import {rxResource} from '../src';

describe('rxResource()', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: CACHE_ACTIVE,
          useValue: {
            isActive: true,
            getTransferState: (injector: Injector) => injector.get(TransferState),
          },
        },
      ],
    });
  });

  it('should fetch data using an observable loader', async () => {
    const injector = TestBed.inject(Injector);
    const res = rxResource({
      stream: () => of(1),
      injector,
    });

    TestBed.tick();

    // Value should be available synchronously (because the observable emits synchronously)
    expect(res.value()).toBe(1);
    expect(res.status()).toBe('resolved');
  });

  it('should set debugName when a debugName is provided', () => {
    const res = rxResource({
      stream: () => of(1),
      injector: TestBed.inject(Injector),
      debugName: 'counter',
    });
    const node = res.value[SIGNAL] as ReactiveNode;

    expect(node.debugName).toBe('Resource#counter.value');
  });

  it('should cancel the fetch when a new request comes in', async () => {
    const injector = TestBed.inject(Injector);
    const appRef = TestBed.inject(ApplicationRef);
    const request = signal(1);
    let unsub = false;
    let lastSeenRequest: number = 0;
    const res = rxResource({
      params: request,
      stream: ({params: request}) => {
        lastSeenRequest = request;
        return new Observable((sub) => {
          if (request === 2) {
            sub.next(true);
          }
          return () => {
            if (request === 1) {
              unsub = true;
            }
          };
        });
      },
      injector,
    });

    // The stream isn't evaluated eagerly. We have to wait for the effect to run to see the first request.
    expect(lastSeenRequest).toBe(0);

    TestBed.tick();

    expect(res.status()).toBe('loading');
    expect(lastSeenRequest).toBe(1);

    // Wait for the resource to reach loading state.
    await waitFor(() => lastSeenRequest === 1);

    // Setting request = 2 should cancel request = 1
    request.set(2);
    // The stream is updated asynchronously because we're waiting for the effect to fire.
    expect(lastSeenRequest).toBe(1);
    await appRef.whenStable();
    expect(lastSeenRequest).toBe(2);
    expect(unsub).toBe(true);
  });

  it('should stream when the loader returns multiple values', async () => {
    const injector = TestBed.inject(Injector);
    const appRef = TestBed.inject(ApplicationRef);
    const response = new BehaviorSubject(1);
    const res = rxResource({
      stream: () => response,
      injector,
    });
    await appRef.whenStable();
    expect(res.value()).toBe(1);

    response.next(2);
    expect(res.value()).toBe(2);

    response.next(3);
    expect(res.value()).toBe(3);

    response.error('fail');
    expect(res.error()).toEqual(jasmine.objectContaining({cause: 'fail'}));
    expect(res.error()!.message).toContain('Resource');
  });

  it('should cleanup without error when the stream function threw an error', async () => {
    const appRef = TestBed.inject(ApplicationRef);
    const res = rxResource({
      stream: () => {
        throw 'oh no';
      },
      injector: appRef.injector,
    });
    await appRef.whenStable();
  });

  it('should handle Error like objects', async () => {
    class FooError implements Error {
      name = 'FooError';
      message = 'This is a FooError';
    }

    const injector = TestBed.inject(Injector);
    const appRef = TestBed.inject(ApplicationRef);

    const sig = signal(1);
    const observable = throwError(() => new FooError());

    const rxRes = rxResource({
      params: sig,
      stream: () => observable,
      injector: injector,
    });

    await appRef.whenStable();

    expect(rxRes.error()).toBeInstanceOf(FooError);

    expect(() => rxRes.value()).toThrowError(/This is a FooError/);
  });

  it('should reuse observable', async () => {
    let count = 0;
    let sub!: Subscriber<number>;
    const obs = new Observable<number>((s) => {
      sub = s;
      count++;
    });

    const res = rxResource({
      stream: () => obs,
      injector: TestBed.inject(Injector),
    });
    // Hasn't subscribed to the observable yet
    expect(count).toBe(0);

    TestBed.tick();
    expect(count).toBe(1);
    expect(res.status()).toBe('loading');
    sub.next(1);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(count).toBe(1);
  });

  it('should report error synchronously (after tick)', () => {
    const injector = TestBed.inject(Injector);
    const res = rxResource({
      stream: () => EMPTY,
      injector,
    });
    TestBed.tick();
    expect(res.status()).toBe('error');
    expect(res.error()).toBeInstanceOf(Error);
    expect(() => res.value()).toThrowError(/Resource completed before producing a value/);
  });

  it('reports NG0991 to the ErrorHandler when a template reads value() after the stream completes immediately', async () => {
    const handledErrors: unknown[] = [];
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ErrorHandler,
          useClass: class extends ErrorHandler {
            override handleError(error: unknown): void {
              handledErrors.push(error);
            }
          },
        },
      ],
    });

    @Component({template: '{{res.value()}}'})
    class TestComponent {
      res = rxResource({stream: () => EMPTY});
    }

    const fixture = TestBed.createComponent(TestComponent);
    // No manual `fixture.detectChanges()` here: that call would surface the
    // error synchronously to the test itself. Reading an errored resource
    // from a template during an app-triggered (scheduled) CD cycle is what
    // routes the error to `ErrorHandler` instead, since nothing in user code
    // is positioned to catch it — this is the actual failure mode reported
    // in production.
    //
    // `TestBedApplicationErrorHandler` calls our `ErrorHandler` first and
    // then still rejects the pending `whenStable()` promise with the same
    // error (so tests don't silently swallow real bugs), so we expect the
    // rejection here in addition to asserting our handler saw the error.
    await expectAsync(fixture.whenStable()).toBeRejected();

    expect(handledErrors.length).toBe(1);
    expect((handledErrors[0] as Error).message).toContain(
      'Resource completed before producing a value',
    );
  });

  it('should report sync error synchronously (after tick) ', () => {
    const injector = TestBed.inject(Injector);
    const res = rxResource({
      stream: () => throwError(() => new Error('bad news')),
      injector,
    });
    TestBed.tick();
    expect(res.status()).toBe('error');
    expect(res.error()).toBeInstanceOf(Error);
    expect(() => res.value()).toThrowError(/bad news/);
  });

  describe('with TransferState', () => {
    let transferState: TransferState;

    beforeEach(() => {
      TestBed.configureTestingModule({providers: [TransferState]});
      transferState = TestBed.inject(TransferState);
    });

    afterEach(() => {
      (globalThis as any).ngServerMode = undefined;
    });

    it('should read from TransferState if a key is present', async () => {
      const key = makeStateKey<number>('test-key');
      transferState.set(key, 123);

      const injector = TestBed.inject(Injector);
      const testResource = rxResource({
        stream: () => of(456),
        id: key,
        injector,
      });

      // Should be synchronously resolved from cache
      expect(testResource.status()).toBe('resolved');
      expect(testResource.value()).toBe(123);

      // Should prevent loader from running
      await flushMicrotasks();
      expect(testResource.value()).toBe(123);
    });

    it('should write to TransferState on server when resolved (sync)', async () => {
      (globalThis as any).ngServerMode = true;
      const key = makeStateKey<number>('server-key');

      const injector = TestBed.inject(Injector);
      const testResource = rxResource({
        stream: () => of(789),
        id: key,
        injector,
      });

      expect(testResource.status()).toBe('loading');

      await flushMicrotasks();

      expect(testResource.status()).toBe('resolved');
      expect(testResource.value()).toBe(789);
      expect(transferState.get(key, null!)).toBe(789);
    });

    it('should write to TransferState on server when resolved (async)', async () => {
      (globalThis as any).ngServerMode = true;
      const key = makeStateKey<number>('server-async-key');

      const injector = TestBed.inject(Injector);
      const testResource = rxResource({
        stream: () =>
          new Observable<number>((sub) => {
            Promise.resolve().then(() => {
              sub.next(101112);
              sub.complete();
            });
          }),
        id: key,
        injector,
      });

      expect(testResource.status()).toBe('loading');

      await waitFor(() => testResource.status() === 'resolved');

      expect(testResource.value()).toBe(101112);
      expect(transferState.get(key, null!)).toBe(101112);
    });

    it('should not write to TransferState on client when resolved', async () => {
      (globalThis as any).ngServerMode = false;
      const key = makeStateKey<number>('client-key');

      const injector = TestBed.inject(Injector);
      const testResource = rxResource({
        stream: () => of(131415),
        id: key,
        injector,
      });

      await flushMicrotasks();

      expect(testResource.status()).toBe('resolved');
      expect(testResource.value()).toBe(131415);
      expect(transferState.hasKey(key)).toBeFalse();
    });
  });

  it('should unsubscribe when the observable emits synchronously ', () => {
    let unsubscribed = false;

    const res = rxResource({
      stream: () => {
        return new Observable((subscriber) => {
          // Synchronously set the resource to trigger abort during subscription initialization
          res.set('local value');
          subscriber.next('stream value');
          return () => {
            unsubscribed = true;
          };
        });
      },
      injector: TestBed.inject(Injector),
    });
    TestBed.tick();
    expect(res.value()).toBe('local value');
    expect(unsubscribed).toBeTrue();
  });

  it('should release the PendingTask when abort fires synchronously during subscription (regression)', async () => {
    // Regression: when `res.set()` is called synchronously inside the stream factory (before
    // the subscription is returned), the abort signal fired before `sub` was assigned.
    // The resource stayed in a loading state forever, keeping the app unstable indefinitely.
    const appRef = TestBed.inject(ApplicationRef);

    const res = rxResource({
      stream: () => {
        return new Observable((subscriber) => {
          // Calling res.set() triggers an abort of this very request synchronously,
          // before the Observable constructor has returned the subscription.
          res.set('local value');
          subscriber.next('stream value');
          return () => {};
        });
      },
      injector: appRef.injector,
    });

    TestBed.tick();

    // The resource should have taken the locally-set value, not the stream value.
    expect(res.value()).toBe('local value');
    expect(res.status()).toBe('local');

    // The app must become stable. Before the fix this would never resolve because
    // the PendingTask created for the loading request was never cleaned up. If the
    // PendingTask wasn't properly released, this would timeout after 10 seconds.
    await appRef.whenStable();
  });

  it('should release the PendingTask when a synchronous error occurs during subscription (regression)', async () => {
    // Regression: when an error occurs synchronously inside the stream factory (before
    // the subscription is fully initialized), the PendingTask must still be released.
    const appRef = TestBed.inject(ApplicationRef);

    const res = rxResource({
      stream: () => {
        return new Observable((subscriber) => {
          // Throw error synchronously before subscription setup completes
          subscriber.error(new Error('synchronous error'));
          return () => {};
        });
      },
      injector: appRef.injector,
    });

    TestBed.tick();

    // The resource should be in error state
    expect(res.status()).toBe('error');
    expect(res.error()).toBeTruthy();

    // The app must become stable. If the PendingTask wasn't properly released,
    // this would timeout after 10 seconds.
    await appRef.whenStable();
  });

  it('should release the PendingTask when aborting a never-completing stream on params change (race condition)', async () => {
    // Regression: the first request starts and never emits, then gets aborted by a params
    // change. The PendingTask for the aborted request must still be released.
    const appRef = TestBed.inject(ApplicationRef);
    const request = signal(1);
    let callCount = 0;

    const res = rxResource({
      params: request,
      stream: ({params}) => {
        callCount++;
        if (params === 1) {
          // First request never emits/completes and relies on abort cleanup.
          return new Observable(() => {
            return () => {};
          });
        }

        return of('resolved from second request');
      },
      injector: appRef.injector,
    });

    TestBed.tick();
    expect(callCount).toBe(1);
    expect(res.status()).toBe('loading');

    // Abort request 1 by changing params to start request 2.
    request.set(2);

    // Before the fix this could hang because the aborted request's PendingTask was never released.
    await appRef.whenStable();

    expect(callCount).toBe(2);
    expect(res.status()).toBe('resolved');
    expect(res.value()).toBe('resolved from second request');
  });
});

async function waitFor(fn: () => boolean): Promise<void> {
  while (!fn()) {
    await timeout(1);
  }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
