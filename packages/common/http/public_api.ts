/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

export {
  HttpBackend,
  HttpHandler,
  // The following private symbols isn't used outside this package but has a usage in G3.
  HttpInterceptorHandler as ɵHttpInterceptingHandler,
} from './src/backend';
export {HttpClient, HttpClientCommonOptions} from './src/client';
export {HttpContext, HttpContextToken} from './src/context';
export {FetchBackend} from './src/fetch';
export {HttpHeaders} from './src/headers';
export {
  HTTP_INTERCEPTORS,
  HttpHandlerFn,
  HttpInterceptor,
  HttpInterceptorFn,
} from './src/interceptor';
// TODO(v23): Remove JSONP support in 3p.
export {JsonpClientBackend, JsonpInterceptor} from './src/jsonp'; // 3p-only
// g3-only export {HttpClientModule, HttpClientXsrfModule} from './src/module';
export {HttpClientJsonpModule, HttpClientModule, HttpClientXsrfModule} from './src/module'; // 3p-only
export {
  HttpParameterCodec,
  HttpParams,
  HttpParamsOptions,
  HttpUrlEncodingCodec,
} from './src/params';
export {
  HttpFeature,
  HttpFeatureKind,
  provideHttpClient,
  withFetch,
  withInterceptors,
  withInterceptorsFromDi,
  // TODO(v23): Remove withJsonpSupport in 3p.
  withJsonpSupport, // 3p-only
  withNoXsrfProtection,
  withRequestsMadeViaParent,
  withXhr,
  withXsrfConfiguration,
} from './src/provider';
export {HttpRequest, HttpRequestOptions} from './src/request';
export {httpResource, HttpResourceFn} from './src/resource';
export {HttpResourceOptions, HttpResourceRef, HttpResourceRequest} from './src/resource_api';
export {
  HttpDownloadProgressEvent,
  HttpErrorResponse,
  HttpEvent,
  HttpEventType,
  HttpHeaderResponse,
  HttpProgressEvent,
  HttpResponse,
  HttpResponseBase,
  HttpSentEvent,
  HttpStatusCode,
  HttpUploadProgressEvent,
  HttpUserEvent,
} from './src/response';
export {
  HTTP_TRANSFER_CACHE_ORIGIN_MAP,
  HttpTransferCacheOptions,
  withHttpTransferCache as ɵwithHttpTransferCache,
} from './src/transfer_cache';
export {HttpXhrBackend} from './src/xhr';
export {HttpXsrfTokenExtractor} from './src/xsrf';

// Private exports
export * from './src/private_export';
