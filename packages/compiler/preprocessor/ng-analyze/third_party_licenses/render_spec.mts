/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

/** The renderer under test, which the test target places next to the compiled spec. */
const RENDERER = join(import.meta.dirname, 'render.mjs');

// Just enough of each license text for the renderer to recognize it.
const MIT = [
  'MIT License',
  '',
  'Copyright (c) The Example Authors',
  '',
  'Permission is hereby granted, free of charge, to any person obtaining a copy',
  'of this software and associated documentation files (the "Software"), to deal',
  'in the Software without restriction.',
  '',
].join('\n');
const APACHE = 'Apache License\n   Version 2.0, January 2004\n   http://www.apache.org/licenses/\n';
const UNICODE = 'UNICODE LICENSE V3\n\nCOPYRIGHT AND PERMISSION NOTICE\n';
const BOOST = 'Boost Software License - Version 1.0 - August 17th, 2003\n';
// A license exception: the heading that identifies the text, and a stand-in for the rest.
const LLVM_EXCEPTION =
  '---- LLVM Exceptions to the Apache 2.0 License ----\n\nAs an exception, the rest of the text.\n';

/** An entry of the renderer's `--crates` file. */
interface Crate {
  name: string;
  version: string;
  manifest: string;
  licenseFiles: string[];
}

/** The renderer's `--config` file. */
interface Config {
  allowedLicenses: string[];
  overrides?: {crates: string; license?: string; fallbackLicenseFiles?: string[]}[];
}

const ALLOWED: Config = {allowedLicenses: ['MIT', 'Apache-2.0', 'Unicode-3.0']};
const WITH_LLVM_EXCEPTION: Config = {
  allowedLicenses: ['MIT', 'Apache-2.0', 'Apache-2.0 WITH LLVM-exception'],
};
const OXC_FALLBACK: Config = {
  ...ALLOWED,
  overrides: [{crates: 'oxc_*', fallbackLicenseFiles: ['oxc.LICENSE']}],
};

describe('third-party license notices renderer', () => {
  let root: string;
  let nextId = 0;

  beforeEach(() => {
    root = mkdtempSync(join(process.env['TEST_TMPDIR'] || tmpdir(), 'third-party-licenses-'));
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
  });

  /** Writes a crate to disk and returns its entry for the `--crates` file. */
  function crate(name: string, license: string | null, files: Record<string, string> = {}): Crate {
    const dir = join(root, `crate-${nextId++}`);
    mkdirSync(dir);
    const manifest = join(dir, 'Cargo.toml');
    const licenseField = license === null ? '' : `license = "${license}"\n`;
    writeFileSync(manifest, `[package]\nname = "${name}"\nversion = "1.0.0"\n${licenseField}`);
    const licenseFiles = Object.entries(files).map(([fileName, text]) => {
      const path = join(dir, fileName);
      writeFileSync(path, text);
      return path;
    });
    return {name, version: '1.0.0', manifest, licenseFiles};
  }

  function render(
    crates: Crate[],
    config: Config,
    fallbackTexts: Record<string, string> = {},
    extraArgs: string[] = [],
  ): {status: number | null; stderr: string; outPath: string} {
    const dir = join(root, `run-${nextId++}`);
    mkdirSync(dir);
    const cratesPath = join(dir, 'crates.json');
    const configPath = join(dir, 'config.json');
    const outPath = join(dir, 'THIRD_PARTY_LICENSES.txt');
    writeFileSync(cratesPath, JSON.stringify(crates));
    writeFileSync(configPath, JSON.stringify(config));
    const textArgs = Object.entries(fallbackTexts).flatMap(([fileName, text]) => {
      const path = join(dir, fileName);
      writeFileSync(path, text);
      return ['--text', path];
    });

    const args = ['--crates', cratesPath, '--config', configPath, '--out', outPath, ...textArgs];
    const {status, stderr} = spawnSync(
      process.execPath,
      [RENDERER, '--subject', 'the example binary', ...args, ...extraArgs],
      {encoding: 'utf8'},
    );
    return {status, stderr, outPath};
  }

  /** Renders the notices of `crates` and returns them, failing the test if that fails. */
  function notices(
    crates: Crate[],
    config: Config,
    fallbackTexts: Record<string, string> = {},
  ): string {
    const {status, stderr, outPath} = render(crates, config, fallbackTexts);
    expect(status).withContext(stderr).toBe(0);
    return status === 0 ? readFileSync(outPath, 'utf8') : '';
  }

  /** Renders the notices of `crates`, expects that to fail, and returns what was reported. */
  function problems(
    crates: Crate[],
    config: Config,
    fallbackTexts: Record<string, string> = {},
  ): string {
    const {status, stderr, outPath} = render(crates, config, fallbackTexts);
    expect(status).toBe(1);
    expect(existsSync(outPath)).withContext('notices file written despite problems').toBe(false);
    return stderr;
  }

  describe('electing a license', () => {
    it('should use a crate under the first allowed alternative of its license', () => {
      const dual = crate('dual', 'MIT OR Apache-2.0', {
        'LICENSE-MIT': MIT,
        'LICENSE-APACHE': APACHE,
      });

      const output = notices([dual], ALLOWED);

      expect(output).toContain('dual 1.0.0 -- MIT (declared: MIT OR Apache-2.0)\n');
      expect(output).toContain('Permission is hereby granted');
      expect(output).not.toContain('Apache License');
    });

    it('should prefer licenses in the order they are allowed', () => {
      const dual = crate('dual', 'MIT OR Apache-2.0', {
        'LICENSE-MIT': MIT,
        'LICENSE-APACHE': APACHE,
      });

      const output = notices([dual], {allowedLicenses: ['Apache-2.0', 'MIT']});

      expect(output).toContain('dual 1.0.0 -- Apache-2.0 (declared: MIT OR Apache-2.0)\n');
      expect(output).toContain('Apache License');
      expect(output).not.toContain('Permission is hereby granted');
    });

    it('should use the next alternative when the preferred one has no text', () => {
      const dual = crate('dual', 'MIT OR Apache-2.0', {'LICENSE-APACHE': APACHE});

      const output = notices([dual], ALLOWED);

      expect(output).toContain('dual 1.0.0 -- Apache-2.0 (declared: MIT OR Apache-2.0)\n');
    });

    it('should never elect an alternative that is not allowed', () => {
      const either = crate('either', 'Apache-2.0 OR BSL-1.0', {
        'LICENSE-APACHE': APACHE,
        'LICENSE-BOOST': BOOST,
      });

      const output = notices([either], ALLOWED);

      expect(output).toContain('either 1.0.0 -- Apache-2.0 (declared: Apache-2.0 OR BSL-1.0)\n');
      expect(output).not.toContain('Boost Software License');
    });

    it('should require every license of an `AND` expression', () => {
      const both = crate('both', '(MIT OR Apache-2.0) AND Unicode-3.0', {
        'LICENSE-MIT': MIT,
        'LICENSE-APACHE': APACHE,
        'LICENSE-UNICODE': UNICODE,
      });

      const output = notices([both], ALLOWED);

      expect(output).toContain('both 1.0.0 -- MIT AND Unicode-3.0 (declared: ');
      expect(output).toContain('UNICODE LICENSE V3');
      expect(output).not.toContain('Apache License');
      expect(problems([both], {allowedLicenses: ['MIT', 'Apache-2.0']})).toContain(
        'no alternative is in the allowed licenses',
      );
    });

    it('should accept a `WITH` exception only when explicitly allowed', () => {
      const exception = crate('exception', 'Apache-2.0 WITH LLVM-exception', {
        'LICENSE': APACHE + LLVM_EXCEPTION,
      });

      expect(problems([exception], ALLOWED)).toContain('no alternative is in the allowed licenses');

      const output = notices([exception], WITH_LLVM_EXCEPTION);

      expect(output).toContain('exception 1.0.0 -- Apache-2.0 WITH LLVM-exception\n');
      expect(output).toContain(
        'License: Apache-2.0 WITH LLVM-exception\nApplies to:\n  exception 1.0.0\n',
      );
      expect(output).toContain('LLVM Exceptions to the Apache 2.0 License');
    });

    it('should accept the text of a `WITH` exception in a file of its own', () => {
      const split = crate('split', 'Apache-2.0 WITH LLVM-exception', {
        'LICENSE-APACHE': APACHE,
        'LICENSE-LLVM-EXCEPTION': LLVM_EXCEPTION,
      });

      const output = notices([split], WITH_LLVM_EXCEPTION);

      expect(output).toContain('Apache License');
      expect(output).toContain('LLVM Exceptions to the Apache 2.0 License');
      expect(output).not.toContain('\nNotice\n');
    });

    it('should leave out the text of a `WITH` exception that is not elected', () => {
      const either = crate('either', 'MIT OR Apache-2.0 WITH LLVM-exception', {
        'LICENSE-MIT': MIT,
        'LICENSE-APACHE': APACHE,
        'LICENSE-LLVM-EXCEPTION': LLVM_EXCEPTION,
      });

      const output = notices([either], WITH_LLVM_EXCEPTION);

      expect(output).toContain('either 1.0.0 -- MIT (declared: ');
      expect(output).not.toContain('Apache License');
      expect(output).not.toContain('LLVM Exceptions to the Apache 2.0 License');
    });

    it('should rank `AND` alternatives by their least-preferred license', () => {
      const choice = crate('choice', '(MIT AND Unicode-3.0) OR Apache-2.0', {
        'LICENSE-MIT': MIT,
        'LICENSE-APACHE': APACHE,
        'LICENSE-UNICODE': UNICODE,
      });

      const output = notices([choice], ALLOWED);

      expect(output).toContain(
        'choice 1.0.0 -- Apache-2.0 (declared: (MIT AND Unicode-3.0) OR Apache-2.0)\n',
      );
    });

    it('should treat the `/` separator of older manifests as `OR`', () => {
      const slash = crate('slash', 'Apache-2.0/MIT', {
        'LICENSE-MIT': MIT,
        'LICENSE-APACHE': APACHE,
      });

      const output = notices([slash], ALLOWED);

      expect(output).toContain('slash 1.0.0 -- MIT (declared: Apache-2.0/MIT)\n');
    });
  });

  describe('reporting problems', () => {
    it('should fail when no alternative of a license is allowed', () => {
      const boost = crate('boost', 'BSL-1.0', {'LICENSE': BOOST});

      expect(problems([boost], ALLOWED)).toContain(
        "boost 1.0.0 is licensed as 'BSL-1.0', of which no alternative is in the allowed",
      );
    });

    it('should fail when a crate names a license the renderer cannot recognize', () => {
      // `MIT` alone would do, but the text of `ISC` could not be told apart from a notice.
      const unknown = crate('unknown', 'MIT OR ISC', {'LICENSE-MIT': MIT});

      expect(problems([unknown], ALLOWED)).toContain(
        "unknown 1.0.0 is licensed as 'MIT OR ISC', which names 'ISC'; add an entry for it",
      );
    });

    it('should fail when a crate names an exception the renderer cannot recognize', () => {
      // As for a license: the text of the exception could not be told apart from a notice.
      const unknown = crate('unknown', 'MIT OR Apache-2.0 WITH Swift-exception', {
        'LICENSE-MIT': MIT,
      });

      expect(problems([unknown], ALLOWED)).toContain(
        "unknown 1.0.0 is licensed as 'MIT OR Apache-2.0 WITH Swift-exception', " +
          "which names the exception 'Swift-exception'; add an entry for it",
      );
    });

    it('should fail when the license to elect has no text', () => {
      const bare = crate('bare', 'MIT');

      expect(problems([bare], ALLOWED)).toContain('bare 1.0.0 has no license text for MIT');
    });

    it('should fail when the exception of the license to elect has no text', () => {
      const plain = crate('plain', 'Apache-2.0 WITH LLVM-exception', {'LICENSE': APACHE});

      expect(problems([plain], WITH_LLVM_EXCEPTION)).toContain(
        'plain 1.0.0 has no license text for Apache-2.0 WITH LLVM-exception',
      );
    });

    it('should not take an unrecognized file for the text of the elected license', () => {
      const odd = crate('odd', 'MIT', {'LICENSE': 'Do whatever you like with this.\n'});

      expect(problems([odd], ALLOWED)).toContain('odd 1.0.0 has no license text for MIT');
    });

    it('should not take a sentence that names a license for the text of that license', () => {
      const named = crate('named', 'Unicode-3.0', {
        'COPYING': 'This crate is licensed under the Unicode License v3.\n',
      });

      expect(problems([named], ALLOWED)).toContain(
        'named 1.0.0 has no license text for Unicode-3.0',
      );
    });

    it('should fail on a license expression that cannot be parsed', () => {
      const broken = crate('broken', 'MIT OR', {'LICENSE-MIT': MIT});
      const lowercase = crate('lowercase', 'MIT or', {'LICENSE-MIT': MIT});
      const badWith = crate('bad-with', 'MIT WITH )', {'LICENSE-MIT': MIT});

      expect(problems([broken], ALLOWED)).toContain(
        "broken 1.0.0 has a license expression that cannot be parsed, 'MIT OR'",
      );
      expect(problems([lowercase], ALLOWED)).toContain(
        "lowercase 1.0.0 has a license expression that cannot be parsed, 'MIT or'",
      );
      expect(problems([badWith], ALLOWED)).toContain(
        "bad-with 1.0.0 has a license expression that cannot be parsed, 'MIT WITH )'",
      );
    });

    it('should fail on a manifest without a license', () => {
      const silent = crate('silent', null, {'LICENSE': MIT});

      expect(problems([silent], ALLOWED)).toContain(
        'silent 1.0.0 has no `license` in its Cargo.toml',
      );
    });

    it('should ignore `license` lines outside `[package]` or inside multiline strings', () => {
      const meta = crate('meta', null, {'LICENSE': MIT});
      writeFileSync(
        meta.manifest,
        [
          '[package]',
          'name = "meta"',
          'version = "1.0.0"',
          'description = """',
          'license = "MIT"',
          '"""',
          '',
          '[package.metadata.deb]',
          'license = "MIT"',
          '',
        ].join('\n'),
      );

      expect(problems([meta], ALLOWED)).toContain('meta 1.0.0 has no `license` in its Cargo.toml');
    });

    it('should report the problems of every crate at once', () => {
      const output = problems([crate('one', 'MIT'), crate('two', 'BSL-1.0')], ALLOWED);

      expect(output).toContain('2 problem(s)');
      expect(output).toContain('one 1.0.0 has no license text for MIT');
      expect(output).toContain('two 1.0.0 is licensed as');
    });

    it('should fail when a required option is missing', () => {
      const {status, stderr} = spawnSync(process.execPath, [RENDERER], {encoding: 'utf8'});

      expect(status).not.toBe(0);
      expect(stderr).toContain('Missing required option --crates');
    });
  });

  describe('overrides', () => {
    it('should use a fallback text for a crate that ships none', () => {
      const bare = crate('oxc_bare', 'MIT');

      const output = notices([bare], OXC_FALLBACK, {'oxc.LICENSE': MIT});

      expect(output).toContain('oxc_bare 1.0.0 -- MIT\n');
      expect(output).toContain('Copyright (c) The Example Authors');
    });

    it('should prefer the text a crate ships over a fallback', () => {
      const own = crate('oxc_own', 'MIT', {
        'LICENSE': MIT.replace('The Example Authors', 'The Crate Authors'),
      });

      const output = notices([own], OXC_FALLBACK, {'oxc.LICENSE': MIT});

      expect(output).toContain('Copyright (c) The Crate Authors');
      expect(output).not.toContain('Copyright (c) The Example Authors');
    });

    it('should only apply an override to the crates its pattern matches', () => {
      const other = crate('other', 'MIT');

      expect(problems([other], OXC_FALLBACK, {'oxc.LICENSE': MIT})).toContain(
        'other 1.0.0 has no license text for MIT',
      );
    });

    it('should fail when a fallback text was not provided', () => {
      const bare = crate('oxc_bare', 'MIT');

      expect(problems([bare], OXC_FALLBACK)).toContain(
        "fallback license file 'oxc.LICENSE', which was not provided",
      );
    });

    it('should take the license from an override when the manifest states none', () => {
      const silent = crate('silent', null, {'LICENSE': MIT});
      const config: Config = {...ALLOWED, overrides: [{crates: 'silent', license: 'MIT'}]};

      const output = notices([silent], config);

      expect(output).toContain('silent 1.0.0 -- MIT\n');
    });
  });

  describe('the Rust standard library', () => {
    const STD_NOTICES = '<h1>Copyright notices for The Rust Standard Library</h1>\n';

    /** Writes the notices of a Rust release and returns the arguments that have them copied. */
    function stdNotices(content: string): {args: string[]; copy: string} {
      const source = join(root, 'COPYRIGHT-library.html');
      const copy = join(root, 'std-notices-copy.html');
      writeFileSync(source, content);
      return {args: ['--rust-std-notices', source, '--rust-std-notices-out', copy], copy};
    }

    it('should say that it is not listed when its notices are not given', () => {
      const plain = crate('plain', 'MIT', {'LICENSE': MIT});

      const output = notices([plain], ALLOWED);

      expect(output).toContain(
        'The Rust standard library is also compiled into the subject. It is not listed.\n',
      );
    });

    it('should copy its notices and refer to the copy', () => {
      const plain = crate('plain', 'MIT', {'LICENSE': MIT});
      const {args, copy} = stdNotices(STD_NOTICES);

      const {status, stderr, outPath} = render([plain], ALLOWED, {}, args);

      expect(status).withContext(stderr).toBe(0);
      expect(readFileSync(copy, 'utf8')).toBe(STD_NOTICES);
      const output = readFileSync(outPath, 'utf8');
      expect(output).toContain('the file std-notices-copy.html, which accompanies this file.\n');
      expect(output).not.toContain('It is not listed.');
    });

    it('should not copy its notices when the crates have problems', () => {
      const {args, copy} = stdNotices(STD_NOTICES);

      const {status, outPath} = render([crate('bare', 'MIT')], ALLOWED, {}, args);

      expect(status).toBe(1);
      expect(existsSync(copy)).toBe(false);
      expect(existsSync(outPath)).toBe(false);
    });

    it('should fail when its notices are empty', () => {
      const plain = crate('plain', 'MIT', {'LICENSE': MIT});
      const {args, copy} = stdNotices('');

      const {status, stderr, outPath} = render([plain], ALLOWED, {}, args);

      expect(status).not.toBe(0);
      expect(stderr).toContain('COPYRIGHT-library.html are empty');
      expect(existsSync(copy)).toBe(false);
      expect(existsSync(outPath)).toBe(false);
    });

    it('should fail when only one of the two options is given', () => {
      const plain = crate('plain', 'MIT', {'LICENSE': MIT});
      const {args} = stdNotices(STD_NOTICES);

      const {status, stderr, outPath} = render([plain], ALLOWED, {}, args.slice(0, 2));

      expect(status).not.toBe(0);
      expect(stderr).toContain('have to be given together');
      expect(existsSync(outPath)).toBe(false);
    });
  });

  describe('the notices file', () => {
    it('should state what the notices are for', () => {
      const plain = crate('plain', 'MIT', {'LICENSE': MIT});

      const output = notices([plain], ALLOWED);

      expect(output).toContain('Subject: the example binary\n');
    });

    it('should reproduce the notice files of a crate', () => {
      const noted = crate('noted', 'MIT', {
        'LICENSE': MIT,
        'NOTICE': 'Portions copyright Somebody Else.\n',
      });

      const output = notices([noted], ALLOWED);

      expect(output).toContain('Portions copyright Somebody Else.');
    });

    it('should reproduce a shipped file that is not a recognized license text', () => {
      const pointer = crate('pointer', 'MIT', {
        'LICENSE-MIT': MIT,
        'COPYING': 'This project is licensed under the MIT license.\n',
      });

      const output = notices([pointer], ALLOWED);

      expect(output).toMatch(
        /Notice\nApplies to:\n  pointer 1\.0\.0\n-+\n\nThis project is licensed under the MIT license\./,
      );
    });

    it('should print a text that several crates share once', () => {
      const first = crate('first', 'MIT', {'LICENSE': MIT});
      const second = crate('second', 'MIT', {
        // The same text with other line endings and trailing blank lines.
        'LICENSE-MIT': MIT.replace(/\n/g, '\r\n') + '\r\n\r\n',
      });

      const output = notices([first, second], ALLOWED);

      expect(output.split('Permission is hereby granted').length - 1).toBe(1);
      expect(output).toContain('Applies to:\n  first 1.0.0\n  second 1.0.0\n');
    });

    it('should print a text once for each license that crates use it under', () => {
      const plain = crate('plain', 'Apache-2.0', {'LICENSE': APACHE});
      const split = crate('split', 'Apache-2.0 WITH LLVM-exception', {
        'LICENSE-APACHE': APACHE,
        'LICENSE-LLVM-EXCEPTION': LLVM_EXCEPTION,
      });

      const output = notices([plain, split], WITH_LLVM_EXCEPTION);

      // The Apache text of `split` is the one of `plain`, but not under the same license.
      expect(output).toContain('License: Apache-2.0\nApplies to:\n  plain 1.0.0\n-');
      const withException =
        'License: Apache-2.0 WITH LLVM-exception\nApplies to:\n  split 1.0.0\n-';
      expect(output.split(withException).length - 1).toBe(2);
      expect(output.split('Apache License').length - 1).toBe(2);
    });

    it('should not depend on the order of the crates it is given', () => {
      const crates = [
        crate('zeta', 'MIT', {'LICENSE': MIT}),
        crate('alpha', 'MIT', {'LICENSE': MIT.replace('The Example Authors', 'Somebody Else')}),
        crate('mid', 'Apache-2.0', {'LICENSE': APACHE}),
      ];

      const output = notices(crates, ALLOWED);

      expect(output).toBe(notices([...crates].reverse(), ALLOWED));
      expect(output.indexOf('alpha 1.0.0 -- ')).toBeLessThan(output.indexOf('zeta 1.0.0 -- '));
    });
  });
});
