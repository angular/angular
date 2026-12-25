/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  ChangeDetectorRef,
  Component,
  computed,
  ErrorHandler,
  EventEmitter,
  signal,
} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {useAutoTick} from '@angular/private/testing';
import {Observable, of, Subscribable, Unsubscribable} from 'rxjs';
import {AsyncPipe} from '../../index';

describe('AsyncPipe', () => {
  let pipe: AsyncPipe;
  let ref: ChangeDetectorRef & jasmine.SpyObj<ChangeDetectorRef>;
  useAutoTick();

  function getChangeDetectorRefSpy() {
    return jasmine.createSpyObj('ChangeDetectorRef', ['markForCheck']);
  }

  beforeEach(() => {
    ref = getChangeDetectorRefSpy();
    pipe = TestBed.runInInjectionContext(() => new AsyncPipe(ref));
  });

  afterEach(() => {
    pipe.ngOnDestroy(); // Close all subscriptions.
  });

  describe('Observable', () => {
    // only expose methods from the Subscribable interface, to ensure that
    // the implementation does not rely on other methods:
    const wrapSubscribable = <T>(input: Subscribable<T>): Subscribable<T> => ({
      subscribe(...args: any): Unsubscribable {
        const subscription = input.subscribe.apply(input, args);
        return {
          unsubscribe() {
            subscription.unsubscribe();
          },
        };
      },
    });

    let emitter: EventEmitter<any>;
    let subscribable: Subscribable<any>;
    const message = {};

    beforeEach(() => {
      emitter = new EventEmitter();
      subscribable = wrapSubscribable(emitter);
    });

    describe('transform', () => {
      it('should return null when subscribing to an observable', () => {
        expect(pipe.transform(subscribable)).toBe(null);
      });

      it('should return the latest available value', (done) => {
        pipe.transform(subscribable);
        emitter.emit(message);

        setTimeout(() => {
          expect(pipe.transform(subscribable)).toEqual(message);
          done();
        }, 0);
      });

      it('should return same value when nothing has changed since the last call', (done) => {
        pipe.transform(subscribable);
        emitter.emit(message);

        setTimeout(() => {
          pipe.transform(subscribable);
          expect(pipe.transform(subscribable)).toBe(message);
          done();
        }, 0);
      });

      it('should dispose of the existing subscription when subscribing to a new observable', (done) => {
        pipe.transform(subscribable);

        const newEmitter = new EventEmitter();
        const newSubscribable = wrapSubscribable(newEmitter);
        expect(pipe.transform(newSubscribable)).toBe(null);
        emitter.emit(message);

        // this should not affect the pipe
        setTimeout(() => {
          expect(pipe.transform(newSubscribable)).toBe(null);
          done();
        }, 0);
      });

      it('should request a change detection check upon receiving a new value', (done) => {
        pipe.transform(subscribable);
        emitter.emit(message);

        setTimeout(() => {
          expect(ref.markForCheck).toHaveBeenCalled();
          done();
        }, 10);
      });

      it('should return value for unchanged NaN', () => {
        emitter.emit(null);
        pipe.transform(subscribable);
        emitter.next(NaN);
        const firstResult = pipe.transform(subscribable);
        const secondResult = pipe.transform(subscribable);
        expect(firstResult).toBeNaN();
        expect(secondResult).toBeNaN();
      });

      it('should not track signal reads in subscriptions', () => {
        const trigger = signal(false);

        const obs = new Observable(() => {
          // Whenever `obs` is subscribed, synchronously read `trigger`.
          trigger();
        });

        let trackCount = 0;
        const tracker = computed(() => {
          // Subscribe to `obs` within this `computed`. If the subscription side effect runs
          // within the computed, then changes to `trigger` will invalidate this computed.
          pipe.transform(obs);

          // The computed returns how many times it's run.
          return ++trackCount;
        });

        expect(tracker()).toBe(1);
        trigger.set(true);
        expect(tracker()).toBe(1);
      });
    });

    describe('ngOnDestroy', () => {
      it('should do nothing when no subscription', () => {
        expect(() => pipe.ngOnDestroy()).not.toThrow();
      });

      it('should dispose of the existing subscription', (done) => {
        pipe.transform(subscribable);
        pipe.ngOnDestroy();
        emitter.emit(message);

        setTimeout(() => {
          expect(pipe.transform(subscribable)).toBe(null);
          done();
        }, 0);
      });
    });
  });

  describe('Subscribable', () => {
    it('should infer the type from the subscribable', () => {
      const emitter = new EventEmitter<{name: 'T'}>();
      // The following line will fail to compile if the type cannot be inferred.
      const name = pipe.transform(emitter)?.name;
    });
  });

  describe('Promise', () => {
    const message = {};
    let resolve: (result: any) => void;
    let reject: (error: any) => void;
    let promise: Promise<any>;

    beforeEach(() => {
      ({promise, resolve, reject} = Promise.withResolvers<any>());
    });

    describe('transform', () => {
      it('should return null when subscribing to a promise', () => {
        expect(pipe.transform(promise)).toBe(null);
      });

      it('should return the latest available value', async () => {
        pipe.transform(promise);

        resolve(message);
        await promise;

        expect(pipe.transform(promise)).toEqual(message);
      });

      it('should return value when nothing has changed since the last call', async () => {
        pipe.transform(promise);
        resolve(message);
        await promise;

        pipe.transform(promise);
        expect(pipe.transform(promise)).toBe(message);
      });

      it('should report rejections to error handler', async () => {
        // TestBed rethrows errors that are handled by ErrorHandler so they aren't swallowed/unnoticed
        await jasmine.spyOnGlobalErrorsAsync(async function () {
          const spy = spyOn(TestBed.inject(ErrorHandler), 'handleError');
          pipe.transform(promise);
          reject(message);
          try {
            // clear microtask queue (process all promise rejections)
            await new Promise((r) => setTimeout(r));
          } catch {}
          expect(spy).toHaveBeenCalledWith(message);
        });
      });

      it('should dispose of the existing subscription when subscribing to a new promise', async () => {
        pipe.transform(promise);

        const newPromise = new Promise<any>(() => {});
        expect(pipe.transform(newPromise)).toBe(null);

        resolve(message);
        await promise;

        expect(pipe.transform(promise)).toBe(null);
      });

      it('should request a change detection check upon receiving a new value', async () => {
        pipe.transform(promise);
        resolve(message);
        await promise;

        expect(ref.markForCheck).toHaveBeenCalled();
      });

      describe('ngOnDestroy', () => {
        it('should do nothing when no source', () => {
          expect(() => pipe.ngOnDestroy()).not.toThrow();
        });

        it('should dispose of the existing source', async () => {
          pipe.transform(promise);
          expect(pipe.transform(promise)).toBe(null);
          resolve(message);
          await promise;

          expect(pipe.transform(promise)).toEqual(message);
          pipe.ngOnDestroy();
          expect(pipe.transform(promise)).toBe(null);
        });

        it('should ignore signals after the pipe has been destroyed', async () => {
          pipe.transform(promise);
          expect(pipe.transform(promise)).toBe(null);
          pipe.ngOnDestroy();
          resolve(message);
          await promise;

          expect(pipe.transform(promise)).toBe(null);
        });
      });
    });
  });

  describe('PromiseLike', () => {
    it('should infer the type from the subscribable', () => {
      const promiseLike = {then: (resolve) => resolve!({name: 'T'})} as PromiseLike<{name: 'T'}>;
      // The following line will fail to compile if the type cannot be inferred.
      const name = pipe.transform(promiseLike)?.name;
    });
  });

  describe('null', () => {
    it('should return null when given null', () => {
      expect(pipe.transform(null)).toEqual(null);
    });
  });

  describe('undefined', () => {
    it('should return null when given undefined', () => {
      expect(pipe.transform(undefined)).toEqual(null);
    });
  });

  describe('other types', () => {
    it('should throw when given an invalid object', () => {
      expect(() => pipe.transform('some bogus object' as any)).toThrowError();
    });

    it('should keep throwing for the same invalid object and recover when given a valid source', () => {
      const invalid = 'some bogus object' as any;

      expect(() => pipe.transform(invalid)).toThrowError(/InvalidPipeArgument/);
      expect(() => pipe.transform(invalid)).toThrowError(/InvalidPipeArgument/);
      expect(pipe.transform(null)).toBeNull();
      expect(pipe.transform(of('recovered'))).toBe('recovered');
    });

    it('should recover cleanly when switching from a valid observable to an invalid object and back', () => {
      expect(pipe.transform(of('initial'))).toBe('initial');
      expect(() => pipe.transform({} as any)).toThrowError(/InvalidPipeArgument/);
      expect(pipe.transform(of('recovered'))).toBe('recovered');
    });
  });

  describe('error recovery during subscription and disposal', () => {
    it('should recover when a subscribable throws synchronously during subscribe()', () => {
      const failingSubscribable: Subscribable<string> = {
        subscribe(): Unsubscribable {
          throw new Error('sync subscribe error');
        },
      };

      expect(() => pipe.transform(failingSubscribable)).toThrowError('sync subscribe error');
      expect(() => pipe.transform(failingSubscribable)).toThrowError('sync subscribe error');
      expect(pipe.transform(null)).toBeNull();
      expect(pipe.transform(of('recovered'))).toBe('recovered');
    });

    it('should clear partially updated state when a subscribable emits and then throws synchronously', () => {
      const failingSubscribable: Subscribable<string> = {
        subscribe(observer: any): Unsubscribable {
          observer.next('stale');
          throw new Error('subscribe failed');
        },
      };

      expect(() => pipe.transform(failingSubscribable)).toThrowError('subscribe failed');
      expect(pipe.transform(null)).toBeNull();
      expect(pipe.transform(of('fresh'))).toBe('fresh');
    });

    it('should recover when a PromiseLike throws synchronously from then()', () => {
      const failingPromiseLike: PromiseLike<string> = {
        then(): never {
          throw new Error('then failed');
        },
      };

      expect(() => pipe.transform(failingPromiseLike)).toThrowError('then failed');
      expect(() => pipe.transform(failingPromiseLike)).toThrowError('then failed');
      expect(pipe.transform(null)).toBeNull();
      expect(pipe.transform(of('recovered'))).toBe('recovered');
    });

    it('should reset internal state and not double-dispose when unsubscribe() throws', () => {
      let unsubscribeCalls = 0;
      const throwingTeardown: Subscribable<string> = {
        subscribe(observer: any): Unsubscribable {
          observer.next('before');
          return {
            unsubscribe() {
              unsubscribeCalls++;
              throw new Error('teardown failed');
            },
          };
        },
      };

      expect(pipe.transform(throwingTeardown)).toBe('before');
      expect(() => pipe.transform(of('next'))).toThrowError('teardown failed');
      expect(unsubscribeCalls).toBe(1);
      expect(pipe.transform(of('next'))).toBe('next');
      expect(unsubscribeCalls).toBe(1);
    });

    it('should clear state and ChangeDetectorRef on ngOnDestroy even if unsubscribe() throws', () => {
      let unsubscribeCalls = 0;
      const throwingTeardown: Subscribable<string> = {
        subscribe(): Unsubscribable {
          return {
            unsubscribe() {
              unsubscribeCalls++;
              throw new Error('destroy teardown failed');
            },
          };
        },
      };

      pipe.transform(throwingTeardown);
      expect(() => pipe.ngOnDestroy()).toThrowError('destroy teardown failed');
      expect(() => pipe.ngOnDestroy()).not.toThrow();
      expect(unsubscribeCalls).toBe(1);

      const emitter = new EventEmitter<string>();
      pipe.transform(emitter);
      emitter.next('after destroy');
      expect(ref.markForCheck).not.toHaveBeenCalled();
    });

    it('should ignore emissions and errors fired synchronously during unsubscribe()', () => {
      const errorSpy = spyOn(TestBed.inject(ErrorHandler), 'handleError');
      const reentrantTeardown: Subscribable<string> = {
        subscribe(observer: any): Unsubscribable {
          observer.next('initial');
          return {
            unsubscribe() {
              observer.next('during teardown');
              observer.error(new Error('teardown error'));
            },
          };
        },
      };

      expect(pipe.transform(reentrantTeardown)).toBe('initial');
      expect(pipe.transform(null)).toBeNull();
      expect(pipe.transform(null)).toBeNull();
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it('should immediately unsubscribe and clear state when ngOnDestroy() is called synchronously inside subscribe()', () => {
      let unsubCalls = 0;
      const reentrantDestroy: Subscribable<string> = {
        subscribe(observer: any): Unsubscribable {
          observer.next('v1');
          pipe.ngOnDestroy();
          return {
            unsubscribe() {
              unsubCalls++;
            },
          };
        },
      };

      expect(pipe.transform(reentrantDestroy)).toBeNull();
      expect(unsubCalls).toBe(1);
      expect(() => pipe.ngOnDestroy()).not.toThrow();
      expect(unsubCalls).toBe(1);

      const emitter = new EventEmitter<string>();
      pipe.transform(emitter);
      emitter.next('after destroy');
      expect(ref.markForCheck).not.toHaveBeenCalled();
    });

    it('should handle re-entrant transform() to a new source synchronously inside subscribe()', () => {
      let unsub1Calls = 0;
      let unsub2Calls = 0;
      let next2: ((value: string) => void) | null = null;
      const obs2: Subscribable<string> = {
        subscribe(observer: any): Unsubscribable {
          next2 = (v: string) => observer.next(v);
          observer.next('v2');
          return {
            unsubscribe() {
              unsub2Calls++;
            },
          };
        },
      };
      const obs1: Subscribable<string> = {
        subscribe(observer: any): Unsubscribable {
          observer.next('v1');
          pipe.transform(obs2);
          return {
            unsubscribe() {
              unsub1Calls++;
            },
          };
        },
      };

      expect(pipe.transform(obs1)).toBe('v2');
      expect(unsub1Calls).toBe(1);
      expect(unsub2Calls).toBe(0);

      next2!('v2-updated');
      expect(pipe.transform(obs2)).toBe('v2-updated');
      expect(ref.markForCheck).toHaveBeenCalledTimes(1);

      pipe.ngOnDestroy();
      expect(unsub1Calls).toBe(1);
      expect(unsub2Calls).toBe(1);
    });

    it('should handle re-entrant transform(null) synchronously inside subscribe()', () => {
      let unsub1Calls = 0;
      const obs1: Subscribable<string> = {
        subscribe(observer: any): Unsubscribable {
          observer.next('v1');
          pipe.transform(null);
          return {
            unsubscribe() {
              unsub1Calls++;
            },
          };
        },
      };

      expect(pipe.transform(obs1)).toBeNull();
      expect(unsub1Calls).toBe(1);
      expect(pipe.transform(of('recovered'))).toBe('recovered');
      expect(() => pipe.ngOnDestroy()).not.toThrow();
      expect(unsub1Calls).toBe(1);
    });

    it('should preserve a re-entrantly subscribed source if the outer subscribe() throws', () => {
      let obs2SubscribeCalls = 0;
      let unsub2Calls = 0;
      let next2: ((value: string) => void) | null = null;
      const obs2: Subscribable<string> = {
        subscribe(observer: any): Unsubscribable {
          obs2SubscribeCalls++;
          next2 = (v: string) => observer.next(v);
          observer.next('v2-initial');
          return {
            unsubscribe() {
              unsub2Calls++;
            },
          };
        },
      };
      const obs1: Subscribable<string> = {
        subscribe(): Unsubscribable {
          pipe.transform(obs2);
          throw new Error('outer subscribe failed');
        },
      };

      expect(() => pipe.transform(obs1)).toThrowError('outer subscribe failed');
      expect(obs2SubscribeCalls).toBe(1);
      expect(unsub2Calls).toBe(0);
      expect(pipe.transform(obs2)).toBe('v2-initial');
      expect(obs2SubscribeCalls).toBe(1);

      next2!('v2-next');
      expect(pipe.transform(obs2)).toBe('v2-next');
      expect(ref.markForCheck).toHaveBeenCalledTimes(1);

      pipe.ngOnDestroy();
      expect(unsub2Calls).toBe(1);
    });

    it('should handle re-entrant ngOnDestroy() and transform() inside PromiseLike.then()', () => {
      const errorSpy = spyOn(TestBed.inject(ErrorHandler), 'handleError');
      let capturedResolve: ((value: string) => void) | null = null;
      let capturedReject: ((reason: unknown) => void) | null = null;

      const reentrantSwitchPromiseLike: PromiseLike<string> = {
        then(onfulfilled?: any, onrejected?: any): any {
          capturedResolve = onfulfilled;
          capturedReject = onrejected;
          pipe.transform(of('switched'));
          return reentrantSwitchPromiseLike;
        },
      };

      expect(pipe.transform(reentrantSwitchPromiseLike)).toBe('switched');
      capturedResolve!('stale');
      capturedReject!(new Error('stale error'));
      expect(pipe.transform(null)).toBeNull();
      expect(ref.markForCheck).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();

      let destroyedResolve: ((value: string) => void) | null = null;
      let destroyedReject: ((reason: unknown) => void) | null = null;
      const reentrantDestroyPromiseLike: PromiseLike<string> = {
        then(onfulfilled?: any, onrejected?: any): any {
          destroyedResolve = onfulfilled;
          destroyedReject = onrejected;
          pipe.ngOnDestroy();
          return reentrantDestroyPromiseLike;
        },
      };

      expect(pipe.transform(reentrantDestroyPromiseLike)).toBeNull();
      destroyedResolve!('after destroy');
      destroyedReject!(new Error('after destroy error'));
      expect(ref.markForCheck).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it('should recover in a standalone component template after an invalid value', async () => {
      const errors: unknown[] = [];
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          {
            provide: ErrorHandler,
            useValue: {
              handleError: (err: unknown) => {
                errors.push(err);
              },
            },
          },
        ],
      });

      @Component({
        imports: [AsyncPipe],
        template: '{{ source() | async }}',
      })
      class RecoveryComponent {
        readonly source = signal<Observable<string> | null>(of('initial'));
      }

      const fixture = TestBed.createComponent(RecoveryComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.textContent).toBe('initial');

      fixture.componentInstance.source.set('invalid' as any);
      try {
        await fixture.whenStable();
      } catch (err) {
        errors.push(err);
      }
      expect(errors.some((err) => String(err).includes('InvalidPipeArgument'))).toBeTrue();

      fixture.componentInstance.source.set(of('recovered'));
      await fixture.whenStable();
      expect(fixture.nativeElement.textContent).toBe('recovered');
    });
  });

  it('should be available as a standalone pipe', async () => {
    @Component({
      imports: [AsyncPipe],
      template: '{{ value | async }}',
    })
    class TestComponent {
      value = of('foo');
    }

    const fixture = TestBed.createComponent(TestComponent);
    await fixture.whenStable();

    const content = fixture.nativeElement.textContent;
    expect(content).toBe('foo');
  });
});
