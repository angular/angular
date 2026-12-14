/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {HttpHeaders} from '../src/headers';
import {
  HttpErrorResponse,
  HttpEvent,
  HttpEventType,
  HttpResponse,
  HttpStatusCode,
} from '../src/response';

describe('HttpResponse', () => {
  describe('constructor()', () => {
    it('fully constructs responses', () => {
      const resp = new HttpResponse({
        body: 'test body',
        headers: new HttpHeaders({
          'Test': 'Test header',
        }),
        status: HttpStatusCode.Created,
        statusText: 'Created',
        url: '/test',
        redirected: true,
        responseType: 'cors',
      });
      expect(resp.body).toBe('test body');
      expect(resp.headers instanceof HttpHeaders).toBeTruthy();
      expect(resp.headers.get('Test')).toBe('Test header');
      expect(resp.status).toBe(HttpStatusCode.Created);
      expect(resp.statusText).toBe('Created');
      expect(resp.url).toBe('/test');
      expect(resp.redirected).toBe(true);
      expect(resp.responseType).toBe('cors');
    });
    it('uses defaults if no args passed', () => {
      const resp = new HttpResponse({});
      expect(resp.headers).not.toBeNull();
      expect(resp.status).toBe(HttpStatusCode.Ok);
      expect(resp.statusText).toBe('OK');
      expect(resp.body).toBeNull();
      expect(resp.ok).toBeTruthy();
      expect(resp.url).toBeNull();
      expect(resp.redirected).toBeUndefined();
      expect(resp.responseType).toBeUndefined();
    });
    it('accepts a falsy body', () => {
      expect(new HttpResponse({body: false}).body).toEqual(false);
      expect(new HttpResponse({body: 0}).body).toEqual(0);
    });
  });
  it('.ok is determined by status', () => {
    const good = new HttpResponse({status: 200});
    const alsoGood = new HttpResponse({status: 299});
    const badHigh = new HttpResponse({status: 300});
    const badLow = new HttpResponse({status: 199});
    expect(good.ok).toBe(true);
    expect(alsoGood.ok).toBe(true);
    expect(badHigh.ok).toBe(false);
    expect(badLow.ok).toBe(false);
  });
  describe('.clone()', () => {
    it('copies the original when given no arguments', () => {
      const clone = new HttpResponse({
        body: 'test',
        status: HttpStatusCode.Created,
        statusText: 'created',
        url: '/test',
        redirected: false,
        responseType: 'cors',
      }).clone();
      expect(clone.body).toBe('test');
      expect(clone.status).toBe(HttpStatusCode.Created);
      expect(clone.statusText).toBe('created');
      expect(clone.url).toBe('/test');
      expect(clone.headers).not.toBeNull();
      expect(clone.redirected).toBe(false);
      expect(clone.responseType).toBe('cors');
    });
    it('overrides the original', () => {
      const orig = new HttpResponse({
        body: 'test',
        status: HttpStatusCode.Created,
        statusText: 'created',
        url: '/test',
        redirected: true,
        responseType: 'cors',
      });
      const clone = orig.clone({
        body: {data: 'test'},
        status: HttpStatusCode.Ok,
        statusText: 'Okay',
        url: '/bar',
        redirected: false,
        responseType: 'opaque',
      });
      expect(clone.body).toEqual({data: 'test'});
      expect(clone.status).toBe(HttpStatusCode.Ok);
      expect(clone.statusText).toBe('Okay');
      expect(clone.url).toBe('/bar');
      expect(clone.headers).toBe(orig.headers);
      expect(clone.redirected).toBe(false);
      expect(clone.responseType).toBe('opaque');
    });
  });

  describe('typings', () => {
    it('should correctly narrow based on the type', () => {
      const httpEvent: HttpEvent<any> = {
        type: HttpEventType.DownloadProgress,
        loaded: 100,
        total: 200,
      };

      if (httpEvent.type === HttpEventType.DownloadProgress) {
        const partialText: string | undefined = httpEvent.partialText;
      }
    });
  });
});

describe('HttpErrorResponse', () => {
  it('redacts credentials in the error message', () => {
    const error = new HttpErrorResponse({
      url: 'https://user:secret@example.com/path?q=1',
      status: 500,
      statusText: 'Server Error',
    });
    expect(error.message).not.toContain('user:secret');
    expect(error.message).not.toContain('secret');
    expect(error.message).toContain('https://****:****@example.com/path?q=1');
  });

  it('redacts a username without a password', () => {
    const error = new HttpErrorResponse({
      url: 'https://token@example.com/path',
      status: 500,
    });
    expect(error.message).not.toContain('token');
    expect(error.message).toContain('https://****@example.com/path');
  });

  it('keeps URLs without credentials unchanged', () => {
    const error = new HttpErrorResponse({
      url: 'https://example.com/path?q=1',
      status: 500,
    });
    expect(error.message).toContain('https://example.com/path?q=1');
  });

  it('keeps relative URLs unchanged', () => {
    const error = new HttpErrorResponse({url: '/api/test', status: 500});
    expect(error.message).toContain('/api/test');
  });

  it('redacts credentials for parse errors', () => {
    const error = new HttpErrorResponse({
      url: 'https://user:secret@example.com/path',
      status: 200,
    });
    expect(error.message).toContain('Http failure during parsing for');
    expect(error.message).not.toContain('secret');
    expect(error.message).toContain('https://****:****@example.com/path');
  });

  it('keeps the url unchanged', () => {
    const url = 'https://user:secret@example.com/path?q=1';
    const error = new HttpErrorResponse({url, status: 500});
    expect(error.url).toBe(url);
    expect(error.message).not.toContain('secret');
  });

  it('redacts credentials in malformed URLs', () => {
    const error = new HttpErrorResponse({url: 'https://user:secret@', status: 500});
    expect(error.message).toContain('https://****:****@');
    expect(error.message).not.toContain('secret');
    expect(error.url).toBe('https://user:secret@');
  });
});
