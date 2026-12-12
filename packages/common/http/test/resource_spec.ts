/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ApplicationRef, Injector, resourceFromSnapshots, signal} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {isNode} from '@angular/private/testing';
import {Observable} from 'rxjs';
import {
  HttpContext,
  HttpContextToken,
  HttpEventType,
  httpResource,
  HttpResourceRef,
  HttpResponse,
  provideHttpClient,
} from '../index';
import {HttpClient} from '../src/client';
import {withInterceptors} from '../src/provider';
import {HttpEvent} from '../src/response';
import {withHttpTransferCache} from '../src/transfer_cache';
import {HttpTestingController, provideHttpClientTesting} from '../testing';

describe('httpResource', () => {
  beforeEach(() => {
    globalThis['ngServerMode'] = isNode;
  });

  afterEach(() => {
    globalThis['ngServerMode'] = undefined;
  });

  beforeEach(() => {
    TestBed.configureTestingModule({providers: [provideHttpClient(), provideHttpClientTesting()]});
  });

  it('should throw if used outside injection context', () => {
    expect(() => httpResource(() => '/data')).toThrowMatching((thrown) =>
      thrown.message.includes('httpResource() can only be used within an injection context'),
    );
  });

  it('should send a basic request', async () => {
    const backend = TestBed.inject(HttpTestingController);
    const res = httpResource(() => '/data', {injector: TestBed.inject(Injector)});
    TestBed.tick();
    const req = backend.expectOne('/data');
    req.flush([]);
    await TestBed.inject(ApplicationRef).whenStable();
    expect(res.value()).toEqual([]);
  });

  it('should be reactive in its request URL', async () => {
    const id = signal(0);
    const backend = TestBed.inject(HttpTestingController);
    const res = httpResource(() => `/data/${id()}`, {injector: TestBed.inject(Injector)});
    TestBed.tick();
    const req1 = backend.expectOne('/data/0');
    req1.flush(0);
    await TestBed.inject(ApplicationRef).whenStable();
    expect(res.value()).toEqual(0);

    id.set(1);
    TestBed.tick();
    const req2 = backend.expectOne('/data/1');
    req2.flush(1);
    await TestBed.inject(ApplicationRef).whenStable();
    expect(res.value()).toEqual(1);
  });

  it('should not make backend requests if the request is undefined', async () => {
    const id = signal(0);
    const backend = TestBed.inject(HttpTestingController);
    const res = httpResource(() => (id() !== 1 ? `/data/${id()}` : undefined), {
      injector: TestBed.inject(Injector),
    });
    TestBed.tick();
    backend.expectOne('/data/0').flush(0);
    await TestBed.inject(ApplicationRef).whenStable();
    expect(res.value()).toEqual(0);

    id.set(1);
    TestBed.tick();

    // Verify no requests have been made.
    backend.verify({ignoreCancelled: false});
    await TestBed.inject(ApplicationRef).whenStable();
    backend.verify({ignoreCancelled: false});

    id.set(2);
    TestBed.tick();
    backend.expectOne('/data/2').flush(2);
    await TestBed.inject(ApplicationRef).whenStable();
    expect(res.value()).toBe(2);
  });

  it('should support the suite of HttpRequest APIs', async () => {
    const backend = TestBed.inject(HttpTestingController);
    const res = httpResource(
      () => ({
        url: '/data',
        method: 'POST',
        body: {message: 'Hello, backend!'},
        headers: {
          'X-Special': 'true',
        },
        params: {
          'fast': 'yes',
        },
        withCredentials: true,
        keepalive: true,
        cache: 'force-cache',
        priority: 'high',
        mode: 'cors',
        redirect: 'follow',
        credentials: 'include',
        integrity: 'sha256-abc123',
        referrer: 'https://example.com',
        referrerPolicy: 'strict-origin-when-cross-origin',
      }),
      {injector: TestBed.inject(Injector)},
    );
    TestBed.tick();
    const req = backend.expectOne('/data?fast=yes');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({message: 'Hello, backend!'});
    expect(req.request.headers.get('X-Special')).toBe('true');
    expect(req.request.withCredentials).toBe(true);
    expect(req.request.keepalive).toBe(true);
    expect(req.request.cache).toBe('force-cache');
    expect(req.request.priority).toBe('high');
    expect(req.request.mode).toBe('cors');
    expect(req.request.redirect).toBe('follow');
    expect(req.request.credentials).toBe('include');
    expect(req.request.integrity).toBe('sha256-abc123');
    expect(req.request.referrer).toBe('https://example.com');
    expect(req.request.referrerPolicy).toBe('strict-origin-when-cross-origin');

    req.flush([]);

    await TestBed.inject(ApplicationRef).whenStable();
    expect(res.value()).toEqual([]);
  });

  it('should return response headers & status when resolved', async () => {
    const backend = TestBed.inject(HttpTestingController);
    const res = httpResource(() => '/data', {injector: TestBed.inject(Injector)});
    TestBed.tick();
    const req = backend.expectOne('/data');
    req.flush([], {
      headers: {
        'X-Special': '123',
      },
    });
    await TestBed.inject(ApplicationRef).whenStable();
    expect(res.value()).toEqual([]);
    expect(res.headers()?.get('X-Special')).toBe('123');
    expect(res.statusCode()).toBe(200);
  });

  it('should return response headers & status when request errored', async () => {
    const backend = TestBed.inject(HttpTestingController);
    const res = httpResource(() => '/data', {injector: TestBed.inject(Injector)});
    TestBed.tick();
    const req = backend.expectOne('/data');
    req.flush([], {
      headers: {
        'X-Special': '123',
      },
      status: 429,
      statusText: 'Too many requests',
    });
    await TestBed.inject(ApplicationRef).whenStable();
    expect((res.error() as any).error).toEqual([]);
    expect(res.headers()?.get('X-Special')).toBe('123');
    expect(res.statusCode()).toBe(429);
  });

  it('should support progress events', async () => {
    const backend = TestBed.inject(HttpTestingController);
    const res = httpResource(
      () => ({
        url: '/data',
        reportProgress: true,
      }),
      {injector: TestBed.inject(Injector)},
    );
    TestBed.tick();
    const req = backend.expectOne('/data');
    expect(req.request.reportDownloadProgress).toBe(true);
    expect(req.request.reportProgress).toBe(false);
    req.event({
      type: HttpEventType.DownloadProgress,
      loaded: 100,
      total: 200,
    });

    expect(res.progress()).toEqual({
      type: HttpEventType.DownloadProgress,
      loaded: 100,
      total: 200,
    });

    req.flush([]);

    await TestBed.inject(ApplicationRef).whenStable();
    expect(res.value()).toEqual([]);
  });

  it('should pass all request parameters', () => {
    const backend = TestBed.inject(HttpTestingController);

    const CTX_TOKEN = new HttpContextToken(() => 'value');
    const res = httpResource(
      () => ({
        url: '/data',
        params: {
          'fast': 'yes',
        },
        responseType: 'text', // This one is not overwritten (and no excess property check from ts)
        headers: {
          'X-Tag': 'alpha,beta',
        },
        reportProgress: true,
        context: new HttpContext().set(CTX_TOKEN, 'bar'),
        withCredentials: true,
        keepalive: true,
        transferCache: {includeHeaders: ['Y-Tag']},
        referrerPolicy: 'no-referrer',
        timeout: 1234,
        priority: 'high',
        integrity: 'sha256-abc123',
        mode: 'cors',
        redirect: 'follow',
        credentials: 'include',
        cache: 'no-store',
      }),
      {
        injector: TestBed.inject(Injector),
      },
    );
    TestBed.tick();

    const req = TestBed.inject(HttpTestingController).expectOne('/data?fast=yes');
    expect(req.request.headers.get('X-Tag')).toEqual('alpha,beta');
    expect(req.request.responseType).toEqual('json');
    expect(req.request.withCredentials).toEqual(true);
    expect(req.request.context.get(CTX_TOKEN)).toEqual('bar');
    expect(req.request.reportDownloadProgress).toEqual(true);
    expect(req.request.keepalive).toBe(true);
    expect(req.request.transferCache).toEqual({includeHeaders: ['Y-Tag']});
    expect(req.request.timeout).toBe(1234);
    expect(req.request.referrerPolicy).toBe('no-referrer');
    expect(req.request.priority).toBe('high');
    expect(req.request.integrity).toBe('sha256-abc123');
    expect(req.request.mode).toBe('cors');
    expect(req.request.redirect).toBe('follow');
    expect(req.request.credentials).toBe('include');
    expect(req.request.cache).toBe('no-store');
  });

  it('should allow mapping data to an arbitrary type', async () => {
    const backend = TestBed.inject(HttpTestingController);
    const res = httpResource(
      () => ({
        url: '/data',
        reportProgress: true,
      }),
      {
        injector: TestBed.inject(Injector),
        parse: (value) => JSON.stringify(value),
      },
    );
    TestBed.tick();
    const req = backend.expectOne('/data');
    req.flush([1, 2, 3]);

    await TestBed.inject(ApplicationRef).whenStable();
    expect(res.value()).toEqual('[1,2,3]');
  });

  it('should allow defining an equality function', async () => {
    const backend = TestBed.inject(HttpTestingController);
    const res = httpResource<number>(() => '/data', {
      injector: TestBed.inject(Injector),
      equal: (_a, _b) => true,
    });
    TestBed.tick();
    const req = backend.expectOne('/data');
    req.flush(1);

    await TestBed.inject(ApplicationRef).whenStable();
    expect(res.value()).toEqual(1);

    res.value.set(5);
    expect(res.value()).toBe(1); // equality blocked writes
  });

  it('should not call the equality function with undefined values', async () => {
    const backend = TestBed.inject(HttpTestingController);
    const url = signal<string | undefined>('/data');
    const equal = jasmine
      .createSpy('equal')
      .and.callFake((a: {id: number}, b: {id: number}) => a.id === b.id);
    const res = httpResource<{id: number}>(() => url(), {
      injector: TestBed.inject(Injector),
      equal,
    });
    TestBed.tick();
    expect(res.value()).toBeUndefined();

    // `undefined` -> defined, while the request resolves.
    backend.expectOne('/data').flush({id: 1});
    await TestBed.inject(ApplicationRef).whenStable();
    expect(res.value()).toEqual({id: 1});

    // Defined -> `undefined`, when the request becomes idle.
    url.set(undefined);
    TestBed.tick();
    expect(res.status()).toBe('idle');
    expect(res.value()).toBeUndefined();

    // `set()` only compares values once the resource holds a local value.
    const local = {id: 2};
    res.value.set(local);
    res.value.set({id: 2});
    expect(res.value()).toBe(local); // equality blocked the write
    expect(equal).toHaveBeenCalledOnceWith(local, {id: 2});

    res.value.set(undefined);
    expect(res.value()).toBeUndefined();
    res.value.set({id: 3});
    expect(res.value()).toEqual({id: 3});
    expect(equal).toHaveBeenCalledTimes(1);
  });

  it('should support text responses', async () => {
    const backend = TestBed.inject(HttpTestingController);
    const res = httpResource.text(
      () => ({
        url: '/data',
        reportProgress: true,
      }),
      {injector: TestBed.inject(Injector)},
    );
    TestBed.tick();
    const req = backend.expectOne('/data');
    req.flush('[1,2,3]');

    await TestBed.inject(ApplicationRef).whenStable();
    expect(res.value()).toEqual('[1,2,3]');
  });

  it('should support ArrayBuffer responses', async () => {
    const backend = TestBed.inject(HttpTestingController);
    const res = httpResource.arrayBuffer(
      () => ({
        url: '/data',
        reportProgress: true,
      }),
      {injector: TestBed.inject(Injector)},
    );
    TestBed.tick();
    const req = backend.expectOne('/data');
    const buffer = new ArrayBuffer();
    req.flush(buffer);

    await TestBed.inject(ApplicationRef).whenStable();
    expect(res.value()).toBe(buffer);
  });

  it('should send request on reload', async () => {
    const backend = TestBed.inject(HttpTestingController);
    const res = httpResource(() => '/data', {injector: TestBed.inject(Injector)});
    TestBed.tick();
    let req = backend.expectOne('/data');
    req.flush([]);
    await TestBed.inject(ApplicationRef).whenStable();

    res.reload();
    TestBed.tick();
    req = backend.expectOne('/data');
    req.flush([]);
  });

  it('should reset past request data when using set()', async () => {
    const backend = TestBed.inject(HttpTestingController);
    const res = httpResource(() => '/data', {injector: TestBed.inject(Injector)});
    TestBed.tick();
    const req = backend.expectOne('/data');
    req.flush([]);
    await TestBed.inject(ApplicationRef).whenStable();

    res.set([]);

    expect(res.headers()).toBe(undefined);
    expect(res.progress()).toBe(undefined);
    expect(res.statusCode()).toBe(undefined);
  });

  it('should support chain', async () => {
    const backend = TestBed.inject(HttpTestingController);
    const endpoint = resourceFromSnapshots(signal({status: 'resolved', value: '/data'}));
    const res = httpResource(({chain}) => chain(endpoint), {injector: TestBed.inject(Injector)});
    TestBed.tick();
    const req = backend.expectOne('/data');
    req.flush([]);
    await TestBed.inject(ApplicationRef).whenStable();
    expect(res.value()).toEqual([]);
  });

  it('should unsubscribe the observable when the request emits synchronously', async () => {
    let unsubscribed = false;
    const request = signal('/data/0');

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(
          withInterceptors([
            () =>
              new Observable<HttpEvent<unknown>>((subscriber) => {
                subscriber.next(new HttpResponse({body: request()}));
                subscriber.complete();

                return () => (unsubscribed = true);
              }),
          ]),
        ),
      ],
    });

    const res = httpResource(() => request(), {injector: TestBed.inject(Injector)});
    await TestBed.inject(ApplicationRef).whenStable();
    expect(res.value()).toBe('/data/0');
    expect(unsubscribed).toBeTrue();
  });

  describe('types', () => {
    it('should narrow hasValue() when the value can be undefined', () => {
      const result: HttpResourceRef<number | undefined> = httpResource(() => '/data', {
        injector: TestBed.inject(Injector),
        parse: () => 0,
      });

      if (result.hasValue()) {
        const _value: number = result.value();
      } else if (result.isLoading()) {
        // @ts-expect-error
        const _value: number = result.value();
      } else if (result.error()) {
      }
    });

    it('should not narrow hasValue() when a default value is provided', () => {
      const result: HttpResourceRef<number> = httpResource(() => '/data', {
        injector: TestBed.inject(Injector),
        parse: () => 0,
        defaultValue: 0,
      });

      if (result.hasValue()) {
        const _value: number = result.value();
      } else if (result.isLoading()) {
        const _value: number = result.value();
      } else if (result.error()) {
      }
    });

    it('should not narrow hasValue() when the resource type is unknown', () => {
      const result: HttpResourceRef<unknown> = httpResource(() => '/data', {
        injector: TestBed.inject(Injector),
      });

      if (result.hasValue()) {
        const _value: unknown = result.value();
      } else if (result.isLoading()) {
        const _value: unknown = result.value();
      } else if (result.error()) {
      }
    });
  });

  describe('TransferCache integration', () => {
    beforeEach(() => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [provideHttpClient(), provideHttpClientTesting(), withHttpTransferCache({})],
      });
    });

    it('should synchronously resolve with a cached value from TransferState', async () => {
      globalThis['ngServerMode'] = true;
      let requestResolved = false;
      TestBed.inject(HttpClient)
        .get('/data')
        .subscribe(() => (requestResolved = true));
      const req = TestBed.inject(HttpTestingController).expectOne('/data');
      req.flush([1, 2, 3]);

      expect(requestResolved).toBe(true);

      // Now switch to client mode
      globalThis['ngServerMode'] = false;

      // Create httpResource. It should immediately read from TransferState.
      const res = httpResource(() => '/data', {injector: TestBed.inject(Injector)});

      // It should immediately have the value synchronously and status should be resolved
      expect(res.status()).toBe('resolved');
      expect(res.hasValue()).toBe(true);
      expect(res.value()).toEqual([1, 2, 3]);

      // Also no new request should be made
      TestBed.inject(HttpTestingController).expectNone('/data');
    });

    it('should not reuse a cached response for a different binary body', () => {
      const request = (body: string) => ({
        url: '/data',
        method: 'POST',
        body: new Blob([body]),
        transferCache: true,
      });

      globalThis['ngServerMode'] = true;
      TestBed.inject(HttpClient).request('POST', '/data', request('first')).subscribe();
      TestBed.inject(HttpTestingController).expectOne('/data').flush(['first']);

      globalThis['ngServerMode'] = false;
      const res = httpResource(() => request('second'), {injector: TestBed.inject(Injector)});

      expect(res.status()).toBe('loading');
    });

    it('should expose the status code and headers of a response cached in TransferState', () => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideHttpClient(),
          provideHttpClientTesting(),
          withHttpTransferCache({includeHeaders: ['X-Total-Count']}),
        ],
      });

      globalThis['ngServerMode'] = true;
      TestBed.inject(HttpClient).get('/data').subscribe();
      TestBed.inject(HttpTestingController)
        .expectOne('/data')
        .flush([1, 2, 3], {status: 203, statusText: 'OK', headers: {'X-Total-Count': '42'}});

      globalThis['ngServerMode'] = false;
      const injector = TestBed.inject(Injector);

      const res = httpResource(() => '/data', {injector});
      expect(res.value()).toEqual([1, 2, 3]);
      expect(res.statusCode()).toBe(203);
      expect(res.headers()?.get('X-Total-Count')).toBe('42');

      // The metadata is available even when it is read before the value.
      const other = httpResource(() => '/data', {injector});
      expect(other.statusCode()).toBe(203);
      expect(other.headers()?.get('X-Total-Count')).toBe('42');
      expect(other.value()).toEqual([1, 2, 3]);

      TestBed.inject(HttpTestingController).expectNone('/data');
    });

    it('should not expose the status code and headers of a cached response that fails to parse', () => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideHttpClient(),
          provideHttpClientTesting(),
          withHttpTransferCache({includeHeaders: ['X-Total-Count']}),
        ],
      });

      globalThis['ngServerMode'] = true;
      TestBed.inject(HttpClient).get('/data').subscribe();
      TestBed.inject(HttpTestingController)
        .expectOne('/data')
        .flush([1, 2, 3], {status: 203, statusText: 'OK', headers: {'X-Total-Count': '42'}});

      globalThis['ngServerMode'] = false;
      const injector = TestBed.inject(Injector);
      const warnSpy = spyOn(console, 'warn');
      const parse = () => {
        throw new Error('invalid');
      };

      const res = httpResource(() => '/data', {injector, parse});
      expect(res.status()).toBe('loading');
      expect(res.statusCode()).toBeUndefined();
      expect(res.headers()).toBeUndefined();

      // The metadata isn't exposed either when it is read before the value.
      const other = httpResource(() => '/data', {injector, parse});
      expect(other.statusCode()).toBeUndefined();
      expect(other.headers()).toBeUndefined();
      expect(other.status()).toBe('loading');

      expect(warnSpy).toHaveBeenCalledTimes(2);
    });

    it('should not evaluate the request payload during resource initialization', () => {
      let requestEvaluated = false;
      const res = httpResource(
        () => {
          requestEvaluated = true;
          return '/data';
        },
        {injector: TestBed.inject(Injector)},
      );

      // Request function should NOT be evaluated during initialization
      expect(requestEvaluated).toBe(false);

      // Read to trigger it
      res.status();

      // The request should now have been evaluated
      expect(requestEvaluated).toBe(true);
    });
  });
});
