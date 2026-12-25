/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  assertInInjectionContext,
  computed,
  ɵencapsulateResourceError as encapsulateResourceError,
  inject,
  Injector,
  linkedSignal,
  ɵResourceImpl as ResourceImpl,
  type ResourceParamsContext,
  ResourceStreamItem,
  Signal,
  signal,
  type ValueEqualityFn,
  ɵRuntimeError,
  ɵRuntimeErrorCode,
} from '@angular/core';
import type {Subscription} from 'rxjs';

import {HttpClient} from './client';
import {HttpHeaders} from './headers';
import {HttpParams} from './params';
import {HttpRequest} from './request';
import {HttpResourceOptions, HttpResourceRef, HttpResourceRequest} from './resource_api';
import {HttpErrorResponse, HttpEventType, HttpProgressEvent, HttpResponse} from './response';
import {CACHE_OPTIONS, HTTP_TRANSFER_CACHE_ORIGIN_MAP} from './transfer_cache';

/**
 * Type for the `httpRequest` top-level function, which includes the call signatures for the JSON-
 * based `httpRequest` as well as sub-functions for `ArrayBuffer`, `Blob`, and `string` type
 * requests.
 *
 * @publicApi 22.0
 */
export interface HttpResourceFn {
  /**
   * Create a `Resource` that fetches data with an HTTP GET request to the given URL.
   *
   * The resource will update when the URL changes via signals.
   *
   * Uses `HttpClient` to make requests and supports interceptors, testing, and the other features
   * of the `HttpClient` API. Data is parsed as JSON by default - use a sub-function of
   * `httpResource`, such as `httpResource.text()`, to parse the response differently.
   *
   * @publicApi 22.0
   */
  <TResult = unknown>(
    url: (ctx: ResourceParamsContext) => string | undefined,
    options: HttpResourceOptions<TResult, unknown> & {defaultValue: NoInfer<TResult>},
  ): HttpResourceRef<TResult>;

  /**
   * Create a `Resource` that fetches data with an HTTP GET request to the given URL.
   *
   * The resource will update when the URL changes via signals.
   *
   * Uses `HttpClient` to make requests and supports interceptors, testing, and the other features
   * of the `HttpClient` API. Data is parsed as JSON by default - use a sub-function of
   * `httpResource`, such as `httpResource.text()`, to parse the response differently.
   *
   * @publicApi 22.0
   */
  <TResult = unknown>(
    url: (ctx: ResourceParamsContext) => string | undefined,
    options?: HttpResourceOptions<TResult, unknown>,
  ): HttpResourceRef<TResult | undefined>;

  /**
   * Create a `Resource` that fetches data with the configured HTTP request.
   *
   * The resource will update when the request changes via signals.
   *
   * Uses `HttpClient` to make requests and supports interceptors, testing, and the other features
   * of the `HttpClient` API. Data is parsed as JSON by default - use a sub-function of
   * `httpResource`, such as `httpResource.text()`, to parse the response differently.
   *
   * @publicApi 22.0
   */
  <TResult = unknown>(
    request: (ctx: ResourceParamsContext) => HttpResourceRequest | undefined,
    options: HttpResourceOptions<TResult, unknown> & {defaultValue: NoInfer<TResult>},
  ): HttpResourceRef<TResult>;

  /**
   * Create a `Resource` that fetches data with the configured HTTP request.
   *
   * The resource will update when the request changes via signals.
   *
   * Uses `HttpClient` to make requests and supports interceptors, testing, and the other features
   * of the `HttpClient` API. Data is parsed as JSON by default - use a sub-function of
   * `httpResource`, such as `httpResource.text()`, to parse the response differently.
   *
   * @publicApi 22.0
   */
  <TResult = unknown>(
    request: (ctx: ResourceParamsContext) => HttpResourceRequest | undefined,
    options?: HttpResourceOptions<TResult, unknown>,
  ): HttpResourceRef<TResult | undefined>;

  /**
   * Create a `Resource` that fetches data with the configured HTTP request.
   *
   * The resource will update when the URL or request changes via signals.
   *
   * Uses `HttpClient` to make requests and supports interceptors, testing, and the other features
   * of the `HttpClient` API. Data is parsed into an `ArrayBuffer`.
   *
   * @publicApi 22.0
   */
  arrayBuffer: {
    <TResult = ArrayBuffer>(
      url: (ctx: ResourceParamsContext) => string | undefined,
      options: HttpResourceOptions<TResult, ArrayBuffer> & {defaultValue: NoInfer<TResult>},
    ): HttpResourceRef<TResult>;

    <TResult = ArrayBuffer>(
      url: (ctx: ResourceParamsContext) => string | undefined,
      options?: HttpResourceOptions<TResult, ArrayBuffer>,
    ): HttpResourceRef<TResult | undefined>;

    <TResult = ArrayBuffer>(
      request: (ctx: ResourceParamsContext) => HttpResourceRequest | undefined,
      options: HttpResourceOptions<TResult, ArrayBuffer> & {defaultValue: NoInfer<TResult>},
    ): HttpResourceRef<TResult>;

    <TResult = ArrayBuffer>(
      request: (ctx: ResourceParamsContext) => HttpResourceRequest | undefined,
      options?: HttpResourceOptions<TResult, ArrayBuffer>,
    ): HttpResourceRef<TResult | undefined>;
  };

  /**
   * Create a `Resource` that fetches data with the configured HTTP request.
   *
   * The resource will update when the URL or request changes via signals.
   *
   * Uses `HttpClient` to make requests and supports interceptors, testing, and the other features
   * of the `HttpClient` API. Data is parsed into a `Blob`.
   *
   * @publicApi 22.0
   */
  blob: {
    <TResult = Blob>(
      url: (ctx: ResourceParamsContext) => string | undefined,
      options: HttpResourceOptions<TResult, Blob> & {defaultValue: NoInfer<TResult>},
    ): HttpResourceRef<TResult>;

    <TResult = Blob>(
      url: (ctx: ResourceParamsContext) => string | undefined,
      options?: HttpResourceOptions<TResult, Blob>,
    ): HttpResourceRef<TResult | undefined>;

    <TResult = Blob>(
      request: (ctx: ResourceParamsContext) => HttpResourceRequest | undefined,
      options: HttpResourceOptions<TResult, Blob> & {defaultValue: NoInfer<TResult>},
    ): HttpResourceRef<TResult>;

    <TResult = Blob>(
      request: (ctx: ResourceParamsContext) => HttpResourceRequest | undefined,
      options?: HttpResourceOptions<TResult, Blob>,
    ): HttpResourceRef<TResult | undefined>;
  };

  /**
   * Create a `Resource` that fetches data with the configured HTTP request.
   *
   * The resource will update when the URL or request changes via signals.
   *
   * Uses `HttpClient` to make requests and supports interceptors, testing, and the other features
   * of the `HttpClient` API. Data is parsed as a `string`.
   *
   * @publicApi 22.0
   */
  text: {
    <TResult = string>(
      url: (ctx: ResourceParamsContext) => string | undefined,
      options: HttpResourceOptions<TResult, string> & {defaultValue: NoInfer<TResult>},
    ): HttpResourceRef<TResult>;

    <TResult = string>(
      url: (ctx: ResourceParamsContext) => string | undefined,
      options?: HttpResourceOptions<TResult, string>,
    ): HttpResourceRef<TResult | undefined>;

    <TResult = string>(
      request: (ctx: ResourceParamsContext) => HttpResourceRequest | undefined,
      options: HttpResourceOptions<TResult, string> & {defaultValue: NoInfer<TResult>},
    ): HttpResourceRef<TResult>;

    <TResult = string>(
      request: (ctx: ResourceParamsContext) => HttpResourceRequest | undefined,
      options?: HttpResourceOptions<TResult, string>,
    ): HttpResourceRef<TResult | undefined>;
  };
}

/**
 * `httpResource` makes a reactive HTTP request and exposes the request status and response value as
 * a `WritableResource`. By default, it assumes that the backend will return JSON data. To make a
 * request that expects a different kind of data, you can use a sub-constructor of `httpResource`,
 * such as `httpResource.text`.
 *
 * @publicApi 22.0
 */
export const httpResource: HttpResourceFn = /* @__PURE__ */ (() => {
  const jsonFn = makeHttpResourceFn<unknown>('json') as HttpResourceFn;
  jsonFn.arrayBuffer = makeHttpResourceFn<ArrayBuffer>('arraybuffer');
  jsonFn.blob = makeHttpResourceFn('blob');
  jsonFn.text = makeHttpResourceFn('text');
  return jsonFn;
})();

/**
 * The expected response type of the server.
 *
 * This is used to parse the response appropriately before returning it to
 * the requestee.
 */
type ResponseType = 'arraybuffer' | 'blob' | 'json' | 'text';
type RawRequestType =
  | ((ctx: ResourceParamsContext) => string | undefined)
  | ((ctx: ResourceParamsContext) => HttpResourceRequest | undefined);

function makeHttpResourceFn<TRaw>(responseType: ResponseType) {
  return function httpResource<TResult = TRaw>(
    request: RawRequestType,
    options?: HttpResourceOptions<TResult, TRaw>,
  ): HttpResourceRef<TResult> {
    if ((typeof ngDevMode === 'undefined' || ngDevMode) && !options?.injector) {
      assertInInjectionContext(httpResource);
    }
    const injector = options?.injector ?? inject(Injector);

    return new HttpResourceImpl(
      injector,
      (ctx: ResourceParamsContext) => normalizeRequest(ctx, request, responseType),
      options?.defaultValue,
      options?.debugName,
      options?.parse as (value: unknown) => TResult,
      options?.equal as ValueEqualityFn<unknown>,
      createTransferCacheReader(injector),
    ) as HttpResourceRef<TResult>;
  };
}

/**
 * Creates a function that reads the response cached in `TransferState` for a request, or returns
 * `null` if there is none. Returns `undefined` if the transfer cache isn't available (e.g. in an
 * app rendered on the client only), in which case nothing has to be read.
 */
function createTransferCacheReader(
  injector: Injector,
): ((request: HttpRequest<unknown>) => HttpResponse<unknown> | null) | undefined {
  const cacheOptions = injector.get(CACHE_OPTIONS, null, {optional: true});
  const transferState = cacheOptions?.getTransferState(injector) ?? null;
  if (!cacheOptions || !transferState) {
    return undefined;
  }
  const originMap = injector.get(HTTP_TRANSFER_CACHE_ORIGIN_MAP, null, {optional: true});
  return (request) => cacheOptions.readCache(request, cacheOptions, transferState, originMap);
}

/** The parts of a response cached in `TransferState` that an `httpResource` exposes. */
interface CachedResponse<T> extends InitialResponse {
  value: T;
}

/** The metadata of a response cached in `TransferState`. */
interface InitialResponse {
  headers: HttpHeaders;
  status: number;
}

/**
 * Parses a response cached in `TransferState`. Returns `null` if there is no such response or if
 * it can't be parsed, in which case the resource requests it again.
 */
function parseCachedResponse<T>(
  request: HttpRequest<unknown>,
  response: HttpResponse<unknown> | null,
  parse: ((value: unknown) => T) | undefined,
): CachedResponse<T> | null {
  if (!response) {
    return null;
  }
  try {
    return {
      value: parse ? parse(response.body) : (response.body as T),
      headers: response.headers,
      status: response.status,
    };
  } catch (e) {
    if (typeof ngDevMode === 'undefined' || ngDevMode) {
      console.warn(
        `Angular detected an error while parsing the cached response for the httpResource at \`${request.url}\`. ` +
          `The resource will fall back to its default value and try again asynchronously.`,
        e,
      );
    }
    return null;
  }
}

/**
 * Keeps the response cached in `TransferState` for the first request of an `httpResource`. The
 * response is read and parsed only once, so that the value, `headers` and `statusCode`, which are
 * computed separately, all come from it. Only the parts the resource exposes are kept, and only as
 * long as they can still be used: the value until it is handed to the resource, and the headers
 * and status code until the resource moves to another request, reloads, is destroyed, or gets a
 * value set.
 */
function createInitialResponseCache<T>(
  readCachedResponse: (request: HttpRequest<unknown>) => HttpResponse<unknown> | null,
  parse: ((value: unknown) => T) | undefined,
) {
  let initial: (InitialResponse & {request: HttpRequest<unknown>}) | null | undefined;
  let initialValue: ResourceStreamItem<T> | undefined;
  const release = (): void => {
    initial = null;
    initialValue = undefined;
  };
  const get = (request: HttpRequest<unknown> | undefined): InitialResponse | null => {
    if (initial === undefined) {
      const response = request
        ? parseCachedResponse(request, readCachedResponse(request), parse)
        : null;
      if (response) {
        initial = {request: request!, headers: response.headers, status: response.status};
        initialValue = {value: response.value};
      } else {
        release();
      }
    } else if (initial !== null && initial.request !== request) {
      release();
    }
    return initial ?? null;
  };
  const getStream = (
    request: HttpRequest<unknown> | undefined,
  ): Signal<ResourceStreamItem<T>> | undefined => {
    const response = get(request);
    const value = initialValue;
    initialValue = undefined;
    return response && value ? signal(value) : undefined;
  };
  return {get, getStream, release};
}

function normalizeRequest(
  ctx: ResourceParamsContext,
  request: RawRequestType,
  responseType: ResponseType,
): HttpRequest<unknown> | undefined {
  let unwrappedRequest = typeof request === 'function' ? request(ctx) : request;
  if (unwrappedRequest === undefined) {
    return undefined;
  } else if (typeof unwrappedRequest === 'string') {
    unwrappedRequest = {url: unwrappedRequest};
  }

  const headers =
    unwrappedRequest.headers instanceof HttpHeaders
      ? unwrappedRequest.headers
      : new HttpHeaders(
          unwrappedRequest.headers as
            Record<string, string | number | Array<string | number>> | undefined,
        );

  const params =
    unwrappedRequest.params instanceof HttpParams
      ? unwrappedRequest.params
      : new HttpParams({fromObject: unwrappedRequest.params});

  return new HttpRequest(
    unwrappedRequest.method ?? 'GET',
    unwrappedRequest.url,
    unwrappedRequest.body ?? null,
    {
      headers,
      params,
      reportDownloadProgress: unwrappedRequest.reportProgress,
      withCredentials: unwrappedRequest.withCredentials,
      keepalive: unwrappedRequest.keepalive,
      cache: unwrappedRequest.cache as RequestCache,
      priority: unwrappedRequest.priority as RequestPriority,
      mode: unwrappedRequest.mode as RequestMode,
      redirect: unwrappedRequest.redirect as RequestRedirect,
      responseType,
      context: unwrappedRequest.context,
      transferCache: unwrappedRequest.transferCache,
      credentials: unwrappedRequest.credentials as RequestCredentials,
      referrer: unwrappedRequest.referrer,
      referrerPolicy: unwrappedRequest.referrerPolicy as ReferrerPolicy,
      integrity: unwrappedRequest.integrity,
      timeout: unwrappedRequest.timeout,
    },
  );
}
class HttpResourceImpl<T>
  extends ResourceImpl<T, HttpRequest<unknown> | undefined>
  implements HttpResourceRef<T>
{
  private client!: HttpClient;
  private getInitialResponse?: (
    request: HttpRequest<unknown> | undefined,
  ) => InitialResponse | null;
  private releaseInitialResponse?: () => void;
  // For the first request, `headers` and `statusCode` come from the response cached in
  // `TransferState`, if any, like the value does.
  private _headers = linkedSignal({
    source: this.extRequest,
    computation: (extRequest, previous): HttpHeaders | undefined =>
      this.getInitialResponseFor(extRequest, previous)?.headers,
  });
  private _progress = linkedSignal({
    source: this.extRequest,
    computation: () => undefined as HttpProgressEvent | undefined,
  });
  private _statusCode = linkedSignal({
    source: this.extRequest,
    computation: (extRequest, previous): number | undefined =>
      this.getInitialResponseFor(extRequest, previous)?.status,
  });

  readonly headers = computed(() =>
    this.status() === 'resolved' || this.status() === 'error' ? this._headers() : undefined,
  );
  readonly progress = this._progress.asReadonly();
  readonly statusCode = computed(() =>
    this.status() === 'resolved' || this.status() === 'error' ? this._statusCode() : undefined,
  );

  constructor(
    injector: Injector,
    request: (ctx: ResourceParamsContext) => HttpRequest<T> | undefined,
    defaultValue: T,
    debugName?: string,
    parse?: (value: unknown) => T,
    equal?: ValueEqualityFn<unknown>,
    readCachedResponse?: (request: HttpRequest<unknown>) => HttpResponse<unknown> | null,
  ) {
    const initialResponse = readCachedResponse
      ? createInitialResponseCache(readCachedResponse, parse)
      : undefined;

    super(
      request,
      ({params: request, abortSignal}) => {
        let sub: Subscription | undefined;
        // In the unlikely case the request returns synchronously we want to make sure the observable
        // is unsubscribed even if `sub` isn't initialized yet.
        let aborted = false;

        // The resource is requesting a response, so it has moved off the cached one.
        this.releaseInitialResponse?.();

        // Start off stream as undefined.
        const stream = signal<ResourceStreamItem<T>>({value: undefined as T});
        let resolve: ((value: Signal<ResourceStreamItem<T>>) => void) | undefined;
        const promise = new Promise<Signal<ResourceStreamItem<T>>>((r) => (resolve = r));

        const resolveOnce = (): void => {
          if (resolve) {
            const resolveFn = resolve;
            resolve = undefined;
            resolveFn(stream);
          }
        };

        const send = (value: ResourceStreamItem<T>): void => {
          stream.set(value);
          resolveOnce();
        };

        // `once: true`: calling unsubscribe() here (on abort) doesn't trigger the error/complete
        // callbacks below, so without it this listener wouldn't get removed on the abort path.
        const onAbort = () => {
          aborted = true;
          sub?.unsubscribe();
          // Resolve the promise if it hasn't settled yet so `ResourceImpl.loadEffect()` exits
          // cleanly instead of remaining suspended on an unsettled promise.
          resolveOnce();
        };
        abortSignal.addEventListener('abort', onAbort, {once: true});

        try {
          sub = this.client.request(request!).subscribe({
            next: (event) => {
              if (aborted || abortSignal.aborted) {
                return;
              }
              switch (event.type) {
                case HttpEventType.Response:
                  this._headers.set(event.headers);
                  this._statusCode.set(event.status);
                  try {
                    const value = parse ? parse(event.body) : (event.body as T);
                    if (!aborted && !abortSignal.aborted) {
                      send({value});
                    }
                  } catch (error) {
                    if (!aborted && !abortSignal.aborted) {
                      send({error: encapsulateResourceError(error)});
                    }
                  }
                  break;
                case HttpEventType.DownloadProgress:
                  this._progress.set(event);
                  break;
              }
            },
            error: (error) => {
              abortSignal.removeEventListener('abort', onAbort);
              if (aborted || abortSignal.aborted) {
                return;
              }
              if (error instanceof HttpErrorResponse) {
                this._headers.set(error.headers);
                this._statusCode.set(error.status);
              } else {
                this._headers.set(undefined);
                this._statusCode.set(undefined);
              }

              send({error: encapsulateResourceError(error)});
            },
            complete: () => {
              abortSignal.removeEventListener('abort', onAbort);
              if (aborted || abortSignal.aborted) {
                return;
              }
              if (resolve) {
                send({
                  error: new ɵRuntimeError(
                    ɵRuntimeErrorCode.RESOURCE_COMPLETED_BEFORE_PRODUCING_VALUE,
                    (typeof ngDevMode === 'undefined' || ngDevMode) &&
                      'Resource completed before producing a value',
                  ),
                });
              }
            },
          });
        } catch (error) {
          abortSignal.removeEventListener('abort', onAbort);
          throw error;
        }

        if (aborted) {
          sub.unsubscribe();
        }

        return promise;
      },
      defaultValue,
      equal,
      debugName,
      injector,
      undefined,
      initialResponse?.getStream,
      /* isStreaming */ true,
    );
    this.getInitialResponse = initialResponse?.get;
    this.releaseInitialResponse = initialResponse?.release;
    this.client = injector.get(HttpClient);
  }

  /**
   * Returns the cached response when the signal is computed for the first time and the resource is
   * still on its first request (not reloaded), or `null` otherwise.
   */
  private getInitialResponseFor(
    {request, reload}: {request?: unknown; reload: number},
    previous: unknown,
  ): InitialResponse | null {
    if (previous !== undefined || reload !== 0) {
      this.releaseInitialResponse?.();
      return null;
    }
    return this.getInitialResponse?.(request as HttpRequest<unknown> | undefined) ?? null;
  }

  override set(value: T): void {
    this.releaseInitialResponse?.();
    super.set(value);

    this._headers.set(undefined);
    this._progress.set(undefined);
    this._statusCode.set(undefined);
  }

  override destroy(): void {
    this.releaseInitialResponse?.();
    super.destroy();

    this._headers.set(undefined);
    this._progress.set(undefined);
    this._statusCode.set(undefined);
  }

  // This is a type only override of the method
  declare hasValue: () => this is HttpResourceRef<Exclude<T, undefined>>;
}
