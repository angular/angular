/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {HttpHeaders} from '../src/headers';

describe('HttpHeaders', () => {
  describe('initialization', () => {
    it('should conform to spec', () => {
      const httpHeaders = {
        'Content-Type': 'image/jpeg',
        'Accept-Charset': 'utf-8',
        'X-My-Custom-Header': 'Zeke are cool',
      };
      const secondHeaders = new HttpHeaders(httpHeaders);
      expect(secondHeaders.get('Content-Type')).toEqual('image/jpeg');
    });

    it('should merge values in provided dictionary', () => {
      const headers = new HttpHeaders({'foo': 'bar'});
      expect(headers.get('foo')).toEqual('bar');
      expect(headers.getAll('foo')).toEqual(['bar']);
    });

    it('should lazily append values', () => {
      const src = new HttpHeaders();
      const a = src.append('foo', 'a');
      const b = a.append('foo', 'b');
      const c = b.append('foo', 'c');
      expect(src.getAll('foo')).toBeNull();
      expect(a.getAll('foo')).toEqual(['a']);
      expect(b.getAll('foo')).toEqual(['a', 'b']);
      expect(c.getAll('foo')).toEqual(['a', 'b', 'c']);
    });

    it('should keep the last value when initialized from an object', () => {
      const headers = new HttpHeaders({
        'foo': 'first',
        'fOo': 'second',
      });

      expect(headers.getAll('foo')).toEqual(['second']);
    });

    it('should keep all values when initialized from a Headers object with duplicate headers', () => {
      const standardHeaders = new Headers([
        ['Set-Cookie', 'cookie1=foo'],
        ['Set-Cookie', 'cookie2=bar'],
      ]);
      const headers = new HttpHeaders(standardHeaders);

      expect(headers.getAll('Set-Cookie')).toEqual(['cookie1=foo', 'cookie2=bar']);
    });

    it('should throw an error when null is passed as header', () => {
      // Note: the `strictNullChecks` set to `false` in TS config would make `null`
      // valid value within the headers object, thus this test verifies this scenario.
      const headers = new HttpHeaders({foo: null!});
      expect(() => headers.get('foo')).toThrowError(
        'Unexpected value of the `foo` header provided. ' +
          'Expecting either a string, a number or an array, but got: `null`.',
      );
    });

    it('should throw an error when undefined is passed as header', () => {
      // Note: the `strictNullChecks` set to `false` in TS config would make `undefined`
      // valid value within the headers object, thus this test verifies this scenario.
      const headers = new HttpHeaders({bar: undefined!});
      expect(() => headers.get('bar')).toThrowError(
        'Unexpected value of the `bar` header provided. ' +
          'Expecting either a string, a number or an array, but got: `undefined`.',
      );
    });

    it('should not throw an error when a number is passed as header', () => {
      const headers = new HttpHeaders({'Content-Length': 100});
      const value = headers.get('Content-Length');
      expect(value).toEqual('100');
    });

    it('should not throw an error when a numerical array is passed as header', () => {
      const headers = new HttpHeaders({'some-key': [123]});
      const value = headers.get('some-key');
      expect(value).toEqual('123');
    });

    it('should not throw an error when an array of strings is passed as header', () => {
      const headers = new HttpHeaders({'some-key': ['myValue']});
      const value = headers.get('some-key');
      expect(value).toEqual('myValue');
    });
  });

  describe('.set()', () => {
    it('should clear all values and re-set for the provided key', () => {
      const headers = new HttpHeaders({'foo': 'bar'});
      expect(headers.get('foo')).toEqual('bar');

      const second = headers.set('foo', 'baz');
      expect(second.get('foo')).toEqual('baz');

      const third = headers.set('fOO', 'bat');
      expect(third.get('foo')).toEqual('bat');
    });

    it('should preserve the case of the first call', () => {
      const headers = new HttpHeaders();
      const second = headers.set('fOo', 'baz');
      const third = second.set('foo', 'bat');
      expect(third.keys()).toEqual(['fOo']);
    });
  });

  describe('.get()', () => {
    it('should be case insensitive', () => {
      const headers = new HttpHeaders({'foo': 'baz'});
      expect(headers.get('foo')).toEqual('baz');
      expect(headers.get('FOO')).toEqual('baz');
    });

    it('should return null if the header is not present', () => {
      const headers = new HttpHeaders({bar: []});
      expect(headers.get('bar')).toEqual(null);
      expect(headers.get('foo')).toEqual(null);
    });
  });

  describe('.getAll()', () => {
    it('should be case insensitive', () => {
      const headers = new HttpHeaders({foo: ['bar', 'baz']});
      expect(headers.getAll('foo')).toEqual(['bar', 'baz']);
      expect(headers.getAll('FOO')).toEqual(['bar', 'baz']);
    });

    it('should return null if the header is not present', () => {
      const headers = new HttpHeaders();
      expect(headers.getAll('foo')).toEqual(null);
    });

    it('should return a copy that does not change the headers when mutated', () => {
      const headers = new HttpHeaders({foo: ['baz', 'bar']});

      headers.getAll('foo')!.sort();

      expect(headers.getAll('foo')).toEqual(['baz', 'bar']);
      expect(headers.get('foo')).toEqual('baz');
    });
  });

  describe('.delete', () => {
    it('should be case insensitive', () => {
      const headers = new HttpHeaders({'foo': 'baz'});
      expect(headers.has('foo')).toEqual(true);
      const second = headers.delete('foo');
      expect(second.has('foo')).toEqual(false);

      const third = second.set('foo', 'baz');
      expect(third.has('foo')).toEqual(true);
      const fourth = third.delete('FOO');
      expect(fourth.has('foo')).toEqual(false);
    });

    it('should delete only the exact matching string value', () => {
      const headers = new HttpHeaders({
        'X-Scopes': ['tenant:alpha', 'tenant:alpha:archive'],
      });

      const updated = headers.delete('X-Scopes', 'tenant:alpha:archive');

      expect(updated.getAll('X-Scopes')).toEqual(['tenant:alpha']);
    });

    it('should delete only exact matching values from an array', () => {
      const headers = new HttpHeaders({
        'X-Scopes': ['tenant:alpha', 'tenant:alpha:archive'],
      });

      const updated = headers.delete('X-Scopes', ['tenant:alpha:archive']);

      expect(updated.getAll('X-Scopes')).toEqual(['tenant:alpha']);
    });

    it('should treat an empty string as a value to delete', () => {
      const headers = new HttpHeaders({foo: ['', 'bar']});

      const updated = headers.delete('foo', '');

      expect(updated.getAll('foo')).toEqual(['bar']);
    });
  });

  describe('.append', () => {
    it('should append a value to the list', () => {
      const headers = new HttpHeaders();
      const second = headers.append('foo', 'bar');
      const third = second.append('foo', 'baz');
      expect(third.get('foo')).toEqual('bar');
      expect(third.getAll('foo')).toEqual(['bar', 'baz']);
    });

    it('should not mutate a materialized source', () => {
      const source = new HttpHeaders().set('foo', 'bar');
      expect(source.getAll('foo')).toEqual(['bar']);

      const clone = source.append('foo', 'baz');
      expect(clone.getAll('foo')).toEqual(['bar', 'baz']);
      expect(source.getAll('foo')).toEqual(['bar']);
    });

    it('should preserve the case of the first call', () => {
      const headers = new HttpHeaders();
      const second = headers.append('FOO', 'bar');
      const third = second.append('foo', 'baz');
      expect(third.keys()).toEqual(['FOO']);
    });
  });

  describe('response header strings', () => {
    it('should be parsed by the constructor', () => {
      const response =
        `Date: Fri, 20 Nov 2015 01:45:26 GMT\n` +
        `Content-Type: application/json; charset=utf-8\n` +
        `Transfer-Encoding: chunked\n` +
        `Connection: keep-alive`;
      const headers = new HttpHeaders(response);
      expect(headers.get('Date')).toEqual('Fri, 20 Nov 2015 01:45:26 GMT');
      expect(headers.get('Content-Type')).toEqual('application/json; charset=utf-8');
      expect(headers.get('Transfer-Encoding')).toEqual('chunked');
      expect(headers.get('Connection')).toEqual('keep-alive');
    });
  });
});
