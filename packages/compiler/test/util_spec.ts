/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ChangeDetectionStrategy} from '@angular/compiler';
import {
  escapeRegExp,
  getJitChangeDetectionDefaultForVersion,
  getJitStandaloneDefaultForVersion,
  getJitValidateNgContentBindingsForVersion,
  splitAtColon,
  stringify,
  utf8Encode,
} from '../src/util';

describe('util', () => {
  describe('splitAtColon', () => {
    it('should split when a single ":" is present', () => {
      expect(splitAtColon('a:b', [])).toEqual(['a', 'b']);
    });

    it('should trim parts', () => {
      expect(splitAtColon(' a : b ', [])).toEqual(['a', 'b']);
    });

    it('should support multiple ":"', () => {
      expect(splitAtColon('a:b:c', [])).toEqual(['a', 'b:c']);
    });

    it('should use the default value when no ":" is present', () => {
      expect(splitAtColon('ab', ['c', 'd'])).toEqual(['c', 'd']);
    });
  });

  describe('RegExp', () => {
    it('should escape regexp', () => {
      expect(new RegExp(escapeRegExp('b')).exec('abc')).toBeTruthy();
      expect(new RegExp(escapeRegExp('b')).exec('adc')).toBeFalsy();
      expect(new RegExp(escapeRegExp('a.b')).exec('a.b')).toBeTruthy();
      expect(new RegExp(escapeRegExp('a.b')).exec('axb')).toBeFalsy();
    });
  });

  describe('utf8encode', () => {
    // tests from https://github.com/mathiasbynens/wtf-8
    it('should encode to utf8', () => {
      const tests = [
        ['abc', 'abc'],
        // // 1-byte
        ['\0', '\0'],
        // // 2-byte
        ['\u0080', '\xc2\x80'],
        ['\u05ca', '\xd7\x8a'],
        ['\u07ff', '\xdf\xbf'],
        // // 3-byte
        ['\u0800', '\xe0\xa0\x80'],
        ['\u2c3c', '\xe2\xb0\xbc'],
        ['\uffff', '\xef\xbf\xbf'],
        // //4-byte
        ['\uD800\uDC00', '\xF0\x90\x80\x80'],
        ['\uD834\uDF06', '\xF0\x9D\x8C\x86'],
        ['\uDBFF\uDFFF', '\xF4\x8F\xBF\xBF'],
        // unmatched surrogate halves
        // high surrogates: 0xD800 to 0xDBFF
        ['\uD800', '\xED\xA0\x80'],
        ['\uD800\uD800', '\xED\xA0\x80\xED\xA0\x80'],
        ['\uD800A', '\xED\xA0\x80A'],
        ['\uD800\uD834\uDF06\uD800', '\xED\xA0\x80\xF0\x9D\x8C\x86\xED\xA0\x80'],
        ['\uD9AF', '\xED\xA6\xAF'],
        ['\uDBFF', '\xED\xAF\xBF'],
        // low surrogates: 0xDC00 to 0xDFFF
        ['\uDC00', '\xED\xB0\x80'],
        ['\uDC00\uDC00', '\xED\xB0\x80\xED\xB0\x80'],
        ['\uDC00A', '\xED\xB0\x80A'],
        ['\uDC00\uD834\uDF06\uDC00', '\xED\xB0\x80\xF0\x9D\x8C\x86\xED\xB0\x80'],
        ['\uDEEE', '\xED\xBB\xAE'],
        ['\uDFFF', '\xED\xBF\xBF'],
      ];
      tests.forEach(([input, output]) => {
        expect(
          utf8Encode(input)
            .map((byte) => String.fromCharCode(byte))
            .join(''),
        ).toEqual(output);
      });
    });
  });

  describe('stringify()', () => {
    it('should handle objects with no prototype.', () => {
      expect(stringify(Object.create(null))).toEqual('object');
    });
  });

  describe('getJitStandaloneDefaultForVersion', () => {
    it('should return true for 0.0.0-PLACEHOLDER (starts with 0.)', () => {
      expect(getJitStandaloneDefaultForVersion('0.0.0-PLACEHOLDER')).toBe(true);
    });

    it('should return false for versions 1 through 18', () => {
      expect(getJitStandaloneDefaultForVersion('14.2.0')).toBe(false);
      expect(getJitStandaloneDefaultForVersion('18.0.0')).toBe(false);
      expect(getJitStandaloneDefaultForVersion('18.2.0')).toBe(false);
    });

    it('should return true for versions 19 and above', () => {
      expect(getJitStandaloneDefaultForVersion('19.0.0')).toBe(true);
      expect(getJitStandaloneDefaultForVersion('20.0.0')).toBe(true);
    });
  });

  describe('getJitChangeDetectionDefaultForVersion', () => {
    it('should return OnPush for 0.0.0-PLACEHOLDER (starts with 0.)', () => {
      expect(getJitChangeDetectionDefaultForVersion('0.0.0-PLACEHOLDER')).toBe(
        ChangeDetectionStrategy.OnPush,
      );
    });

    it('should return Eager for versions 1 through 21', () => {
      expect(getJitChangeDetectionDefaultForVersion('14.2.0')).toBe(ChangeDetectionStrategy.Eager);
      expect(getJitChangeDetectionDefaultForVersion('20.0.0')).toBe(ChangeDetectionStrategy.Eager);
      expect(getJitChangeDetectionDefaultForVersion('21.0.0')).toBe(ChangeDetectionStrategy.Eager);
      expect(getJitChangeDetectionDefaultForVersion('21.2.0')).toBe(ChangeDetectionStrategy.Eager);
    });

    it('should return OnPush for versions 22 and above', () => {
      expect(getJitChangeDetectionDefaultForVersion('22.0.0')).toBe(ChangeDetectionStrategy.OnPush);
      expect(getJitChangeDetectionDefaultForVersion('23.0.0')).toBe(ChangeDetectionStrategy.OnPush);
    });
  });

  describe('getJitValidateNgContentBindingsForVersion', () => {
    it('should return true for 0.0.0-PLACEHOLDER (starts with 0.)', () => {
      expect(getJitValidateNgContentBindingsForVersion('0.0.0-PLACEHOLDER')).toBe(true);
    });

    it('should return false for versions 1 through 22', () => {
      expect(getJitValidateNgContentBindingsForVersion('14.2.0')).toBe(false);
      expect(getJitValidateNgContentBindingsForVersion('21.0.0')).toBe(false);
      expect(getJitValidateNgContentBindingsForVersion('22.0.0')).toBe(false);
      expect(getJitValidateNgContentBindingsForVersion('22.4.0-next.0')).toBe(false);
    });

    it('should return true for versions 23 and above', () => {
      expect(getJitValidateNgContentBindingsForVersion('23.0.0')).toBe(true);
      expect(getJitValidateNgContentBindingsForVersion('24.0.0')).toBe(true);
    });
  });
});
