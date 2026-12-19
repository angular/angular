/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import {absoluteFrom, getFileSystem} from '@angular/compiler-cli/src/ngtsc/file_system';
import {MockLogger} from '@angular/compiler-cli/src/ngtsc/logging/testing';
import {encode} from '@jridgewell/sourcemap-codec';

import {MessageExtractor} from '../../src/extract/extraction';
import {runInNativeFileSystem} from '../helpers';

runInNativeFileSystem('extractMessages', () => {
  describe('', () => {
    it('should extract a message for each $localize template tag', () => {
      const fs = getFileSystem();
      const logger = new MockLogger();
      const basePath = absoluteFrom('/root/path/');
      const filename = 'relative/path.js';
      const file = fs.resolve(basePath, filename);
      const extractor = new MessageExtractor(fs, logger, {basePath});
      fs.ensureDir(fs.dirname(file));
      fs.writeFile(
        file,
        [
          '$localize`:meaning|description:a${1}b${2}:ICU@@associated-id:c`;',
          '$localize(__makeTemplateObject(["a", ":custom-placeholder:b", "c"], ["a", ":custom-placeholder:b", "c"]), 1, 2);',
          '$localize`:@@custom-id:a${1}b${2}c`;',
        ].join('\n'),
      );
      const messages = extractor.extractMessages(filename);

      expect(messages.length).toEqual(3);

      expect(messages[0]).toEqual({
        id: '8550342801935228331',
        customId: undefined,
        description: 'description',
        meaning: 'meaning',
        messageParts: ['a', 'b', 'c'],
        messagePartLocations: [
          {
            start: {line: 0, column: 10},
            end: {line: 0, column: 32},
            file,
            text: ':meaning|description:a',
          },
          {
            start: {line: 0, column: 36},
            end: {line: 0, column: 37},
            file,
            text: 'b',
          },
          {
            start: {line: 0, column: 41},
            end: {line: 0, column: 62},
            file,
            text: ':ICU@@associated-id:c',
          },
        ],
        text: 'a{$PH}b{$ICU}c',
        placeholderNames: ['PH', 'ICU'],
        associatedMessageIds: {ICU: 'associated-id'},
        substitutions: jasmine.any(Object),
        substitutionLocations: {
          PH: {start: {line: 0, column: 34}, end: {line: 0, column: 35}, file, text: '1'},
          ICU: {start: {line: 0, column: 39}, end: {line: 0, column: 40}, file, text: '2'},
        },
        legacyIds: [],
        location: {
          start: {line: 0, column: 9},
          end: {line: 0, column: 63},
          file,
          text: '`:meaning|description:a${1}b${2}:ICU@@associated-id:c`',
        },
      });

      expect(messages[1]).toEqual({
        id: '5692770902395945649',
        customId: undefined,
        description: '',
        meaning: '',
        messageParts: ['a', 'b', 'c'],
        messagePartLocations: [
          {
            start: {line: 1, column: 69},
            end: {line: 1, column: 72},
            file,
            text: '"a"',
          },
          {
            start: {line: 1, column: 74},
            end: {line: 1, column: 97},
            file,
            text: '":custom-placeholder:b"',
          },
          {
            start: {line: 1, column: 99},
            end: {line: 1, column: 102},
            file,
            text: '"c"',
          },
        ],
        text: 'a{$custom-placeholder}b{$PH_1}c',
        placeholderNames: ['custom-placeholder', 'PH_1'],
        associatedMessageIds: {},
        substitutions: jasmine.any(Object),
        substitutionLocations: {
          'custom-placeholder': {
            start: {line: 1, column: 106},
            end: {line: 1, column: 107},
            file,
            text: '1',
          },
          PH_1: {start: {line: 1, column: 109}, end: {line: 1, column: 110}, file, text: '2'},
        },
        legacyIds: [],
        location: {
          start: {line: 1, column: 10},
          end: {line: 1, column: 107},
          file,
          text: '__makeTemplateObject(["a", ":custom-placeholder:b", "c"], ["a", ":custom-placeholder:b", "c"])',
        },
      });

      expect(messages[2]).toEqual({
        id: 'custom-id',
        customId: 'custom-id',
        description: '',
        meaning: '',
        messageParts: ['a', 'b', 'c'],
        text: 'a{$PH}b{$PH_1}c',
        placeholderNames: ['PH', 'PH_1'],
        associatedMessageIds: {},
        substitutions: jasmine.any(Object),
        substitutionLocations: {
          PH: {start: {line: 2, column: 26}, end: {line: 2, column: 27}, file, text: '1'},
          PH_1: {start: {line: 2, column: 31}, end: {line: 2, column: 32}, file, text: '2'},
        },
        messagePartLocations: [
          {start: {line: 2, column: 10}, end: {line: 2, column: 24}, file, text: ':@@custom-id:a'},
          {start: {line: 2, column: 28}, end: {line: 2, column: 29}, file, text: 'b'},
          {start: {line: 2, column: 33}, end: {line: 2, column: 34}, file, text: 'c'},
        ],
        legacyIds: [],
        location: {
          start: {line: 2, column: 9},
          end: {line: 2, column: 35},
          file,
          text: '`:@@custom-id:a${1}b${2}c`',
        },
      });
    });

    it('should map adjacent compiler-generated placeholders when duplicate mappings are omitted', () => {
      const fs = getFileSystem();
      const basePath = absoluteFrom('/root/path/');
      const filename = 'test.js';
      const first = '{{ first }}';
      const second = '{{ second }}';
      const icu = '{count, plural, other {items}}';
      const template = `<div>${first}${second}<span></span>${icu}</div>`;
      const generated =
        '$localize`:@@id:${"\\uFFFD0\\uFFFD"}:FIRST:${"\\uFFFD1\\uFFFD"}:SECOND:' +
        '${"[\\uFFFD#1\\uFFFD|\\uFFFD#2\\uFFFD]"}:OPEN:${"\\uFFFD/#1\\uFFFD"}:CLOSE:' +
        '${icuMessage}:ICU@@icu-id:`;';
      const openTag = '<span>';
      const closeTag = '</span>';

      // Webpack can omit the mapping at the beginning of an expression when it points to the
      // same source position as the preceding empty message part. Keep only the distinct
      // mapping positions, as in such a bundle's source map.
      const mappings = encode([
        [
          [0, 0, 0, template.indexOf(first)],
          [generated.indexOf('}:FIRST:'), 0, 0, template.indexOf(second)],
          [generated.indexOf('}:SECOND:'), 0, 0, template.indexOf(openTag)],
          [generated.indexOf('}:OPEN:'), 0, 0, template.indexOf(closeTag)],
          [generated.indexOf('}:CLOSE:'), 0, 0, template.indexOf(icu)],
          [generated.indexOf('}:ICU@@icu-id:'), 0, 0, template.indexOf('</div>')],
        ],
      ]);
      fs.ensureDir(basePath);
      fs.writeFile(
        fs.resolve(basePath, filename),
        `${generated}\n//# sourceMappingURL=test.js.map`,
      );
      fs.writeFile(
        fs.resolve(basePath, 'test.js.map'),
        JSON.stringify({
          version: 3,
          sources: ['test.html'],
          sourcesContent: [template],
          names: [],
          mappings,
        }),
      );

      const extractor = new MessageExtractor(fs, new MockLogger(), {basePath});
      const [message] = extractor.extractMessages(filename);
      expect(message.substitutionLocations?.['FIRST']?.text).toBe(first);
      expect(message.substitutionLocations?.['SECOND']?.text).toBe(second);
      expect(message.substitutionLocations?.['OPEN']?.text).toBe(openTag);
      expect(message.substitutionLocations?.['CLOSE']?.text).toBe(closeTag);
      expect(message.substitutionLocations?.['ICU']?.text).toBe(icu);
    });

    it('should retain interpolated source locations for ordinary localize expressions', () => {
      const fs = getFileSystem();
      const basePath = absoluteFrom('/root/path/');
      const filename = 'test.js';
      const generated = '$localize`Hello ${name}:NAME:`;';
      fs.ensureDir(basePath);
      fs.writeFile(
        fs.resolve(basePath, filename),
        `${generated}\n//# sourceMappingURL=test.js.map`,
      );
      fs.writeFile(
        fs.resolve(basePath, 'test.js.map'),
        JSON.stringify({
          version: 3,
          sources: ['test.ts'],
          sourcesContent: [generated],
          names: [],
          mappings: encode([[[0, 0, 0, 0]]]),
        }),
      );

      const extractor = new MessageExtractor(fs, new MockLogger(), {basePath});
      const [message] = extractor.extractMessages(filename);
      expect(message.substitutionLocations?.['NAME']?.text).toBe('name');
    });
  });
});
