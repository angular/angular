/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

/**
 * @fileoverview Renders the third-party license notices of the Rust crates linked into a binary.
 * Run by the `rust_third_party_licenses` rule in `defs.bzl`.
 *
 * For every crate this reads the SPDX license expression declared in its `Cargo.toml` and elects
 * the most-preferred alternative (in the config's `allowedLicenses` order) that has a license text
 * available. It then writes the crate list followed by the license texts.
 *
 * It fails, reporting every problem at once, when a crate has no acceptable alternative, has no
 * text for the alternative it would elect, or names a license or a license exception that
 * `LICENSE_SIGNATURES` and `EXCEPTION_SIGNATURES` have no entry for. A file that is not recognized
 * as a license text, such as a copyright notice, is reproduced as it is.
 *
 * The Rust standard library is linked into the binary as well, but it is not a crate that is given
 * to this script. Every Rust release has a file with the license of its standard library and the
 * notices of the third-party code in it, `COPYRIGHT-library.html`. When that file is given, it is
 * copied next to the notices file, which then refers to the copy.
 *
 * Usage:
 *   render.mjs --crates <crates.json> --config <config.json> --subject <text> --out <file>
 *              [--text <fallback license file>]...
 *              [--rust-std-notices <file> --rust-std-notices-out <file>]
 */

import {copyFileSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {basename} from 'node:path';
import {parseArgs} from 'node:util';

/**
 * Phrases that identify a license text, matched against the text with whitespace collapsed.
 *
 * Every license that a crate's declared license names needs an entry, including alternatives
 * that are not allowed: the text of an alternative that is not elected has to be recognized to
 * be left out rather than reproduced as a notice. A crate that names a license without an entry
 * fails the build. That is the time to add one, checked against the text the crate ships.
 */
const LICENSE_SIGNATURES = [
  ['Apache-2.0', /Apache License,? Version 2\.0,? January 2004/i],
  [
    'MIT',
    /Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files/i,
  ],
  // The title alone would also match a sentence that merely names the license.
  ['Unicode-3.0', /UNICODE LICENSE V3 COPYRIGHT AND PERMISSION NOTICE/i],
  [
    'Zlib',
    /In no event will the authors be held liable for any damages arising from the use of this software\..*Altered source versions must be plainly marked as such/i,
  ],
  ['BSL-1.0', /Boost Software License - Version 1\.0/i],
  ['Unlicense', /This is free and unencumbered software released into the public domain/i],
  ['GPL-2.0-only', /GNU GENERAL PUBLIC LICENSE Version 2, June 1991/i],
];

const RECOGNIZED_LICENSES = new Set(LICENSE_SIGNATURES.map(([id]) => id));

/**
 * Phrases that identify the text of a license exception, which is what follows `WITH` in a license
 * expression. They are matched like `LICENSE_SIGNATURES`, and every exception that a crate's
 * declared license names needs an entry for the same reason.
 *
 * The text of an exception is usually appended to the text of its license, but it can also be a
 * file of its own.
 */
const EXCEPTION_SIGNATURES = [['LLVM-exception', /LLVM Exceptions to the Apache 2\.0 License/i]];

const RECOGNIZED_EXCEPTIONS = new Set(EXCEPTION_SIGNATURES.map(([id]) => id));

/** Names of files that are always reproduced, whatever they contain. */
const NOTICE_FILE_NAME = /^(notice|copyright)/i;

const RULE = '='.repeat(80);
const THIN_RULE = '-'.repeat(80);

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** Normalizes line endings and trailing whitespace so identical texts compare equal. */
function normalizeText(text) {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
}

/** Returns the identifiers of the `signatures` whose phrase is in `text`. */
function detect(signatures, text) {
  const collapsed = text.replace(/\s+/g, ' ');
  return signatures.filter(([, signature]) => signature.test(collapsed)).map(([id]) => id);
}

function readLicenseFile(path) {
  const text = normalizeText(readFileSync(path, 'utf8'));
  const licenses = detect(LICENSE_SIGNATURES, text);
  const exceptions = detect(EXCEPTION_SIGNATURES, text);
  return {
    text,
    // A file that is not a license text is a notice: a copyright statement, or a note such as
    // "licensed under either of ...". Notices are reproduced whichever license is elected.
    isNotice:
      NOTICE_FILE_NAME.test(basename(path)) || (licenses.length === 0 && exceptions.length === 0),
    licenses,
    exceptions,
  };
}

/** Reads the `license` field from the `[package]` section of a published crate's `Cargo.toml`. */
function readDeclaredLicense(manifestPath) {
  const content = readFileSync(manifestPath, 'utf8');
  let inPackage = false;
  let multilineDelimiter = null;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (multilineDelimiter !== null) {
      if (line.includes(multilineDelimiter)) {
        multilineDelimiter = null;
      }
      continue;
    }
    if (line.startsWith('[')) {
      // Stop once we leave `[package]` (e.g. `[dependencies]`, `[package.metadata.*]`).
      if (inPackage) {
        break;
      }
      inPackage = /^\[package\]\s*(?:#.*)?$/.test(line);
      continue;
    }
    if (!inPackage) {
      continue;
    }
    const match = /^license\s*=\s*(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/.exec(line);
    if (match) {
      return match[1] ?? match[2];
    }
    // Skip multiline TOML strings (e.g. `description = """..."""`) that span multiple lines.
    const multi = /=\s*("""|''')/.exec(line);
    if (multi && line.indexOf(multi[1], multi.index + multi[0].length) === -1) {
      multilineDelimiter = multi[1];
    }
  }
  return undefined;
}

/**
 * Expands an SPDX license expression into its alternatives, each a list of the licenses that all
 * apply together.
 *
 * `MIT OR Apache-2.0` has two alternatives of one license each, and
 * `(MIT OR Apache-2.0) AND Unicode-3.0` has two alternatives of two licenses each. The `/`
 * separator that older Cargo manifests use means `OR`.
 */
function parseLicenseExpression(expression) {
  const tokens = expression.replace(/\//g, ' OR ').match(/\(|\)|[^\s()]+/g) ?? [];
  let position = 0;
  const peekKeyword = () => tokens[position]?.toUpperCase();

  function parseOr() {
    let alternatives = parseAnd();
    while (peekKeyword() === 'OR') {
      position++;
      alternatives = [...alternatives, ...parseAnd()];
    }
    return alternatives;
  }

  function parseAnd() {
    let alternatives = parseAtom();
    while (peekKeyword() === 'AND') {
      position++;
      const right = parseAtom();
      alternatives = alternatives.flatMap((left) => right.map((other) => [...left, ...other]));
    }
    return alternatives;
  }

  const keywords = new Set(['AND', 'OR', 'WITH']);

  function parseAtom() {
    const token = tokens[position++];
    if (token === undefined || token === ')' || keywords.has(token.toUpperCase())) {
      throw new Error(`expected a license identifier but found '${token ?? 'the end'}'`);
    }
    if (token === '(') {
      const alternatives = parseOr();
      if (tokens[position++] !== ')') {
        throw new Error("missing ')'");
      }
      return alternatives;
    }
    let exception;
    if (peekKeyword() === 'WITH') {
      position++;
      exception = tokens[position++];
      if (
        exception === undefined ||
        exception === '(' ||
        exception === ')' ||
        keywords.has(exception.toUpperCase())
      ) {
        throw new Error("expected an exception identifier after 'WITH'");
      }
    }
    return [[{id: token, exception}]];
  }

  const alternatives = parseOr();
  if (position !== tokens.length) {
    throw new Error(`unexpected '${tokens[position]}'`);
  }
  return alternatives;
}

function formatTerm({id, exception}) {
  return exception === undefined ? id : `${id} WITH ${exception}`;
}

function describeAlternative(alternative) {
  return alternative.map(formatTerm).join(' AND ');
}

/** Whether `name` matches `pattern`, in which `*` stands for any run of characters. */
function matchesPattern(pattern, name) {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${source}$`).test(name);
}

function compareNumberLists(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      return a[i] - b[i];
    }
  }
  return a.length - b.length;
}

/**
 * Resolves the license a crate is used under and the texts to reproduce for it.
 *
 * Returns the problems that prevent this instead when there are any.
 */
function resolveCrate(crate, config, fallbackPaths) {
  const overrides = (config.overrides ?? []).filter((override) =>
    matchesPattern(override.crates, crate.name),
  );
  const problems = [];

  const declared =
    overrides.find((override) => override.license !== undefined)?.license ??
    readDeclaredLicense(crate.manifest);
  if (declared === undefined) {
    return {problems: ['has no `license` in its Cargo.toml; add an override with a `license`']};
  }

  let alternatives;
  try {
    alternatives = parseLicenseExpression(declared);
  } catch (error) {
    return {
      problems: [`has a license expression that cannot be parsed, '${declared}': ${error.message}`],
    };
  }

  // Without an entry in `LICENSE_SIGNATURES` the text of a license cannot be told apart from a
  // notice, so the text of an alternative that is not elected would be reproduced as one. The
  // same goes for an exception whose text is a file of its own.
  const terms = alternatives.flat();
  const unrecognized = (ids, recognized) =>
    ids
      .filter((id, index) => !recognized.has(id) && ids.indexOf(id) === index)
      .map((id) => `'${id}'`)
      .join(', ');
  const licenses = unrecognized(
    terms.map(({id}) => id),
    RECOGNIZED_LICENSES,
  );
  const exceptions = unrecognized(
    terms.flatMap(({exception}) => (exception === undefined ? [] : [exception])),
    RECOGNIZED_EXCEPTIONS,
  );
  if (licenses !== '') {
    problems.push(
      `is licensed as '${declared}', which names ${licenses}; ` +
        'add an entry for it to LICENSE_SIGNATURES in render.mjs',
    );
  }
  if (exceptions !== '') {
    problems.push(
      `is licensed as '${declared}', which names the exception ${exceptions}; ` +
        'add an entry for it to EXCEPTION_SIGNATURES in render.mjs',
    );
  }
  if (problems.length > 0) {
    return {problems};
  }

  const ownFiles = crate.licenseFiles.map(readLicenseFile);

  const fallbackFiles = [];
  for (const name of overrides.flatMap((override) => override.fallbackLicenseFiles ?? [])) {
    const path = fallbackPaths.get(name);
    if (path === undefined) {
      problems.push(
        `has an override naming the fallback license file '${name}', which was not provided`,
      );
    } else {
      fallbackFiles.push(readLicenseFile(path));
    }
  }

  // The crate's own texts win; a fallback is only used for what it ships no text for.
  const filesWith = (kind, id) => {
    const own = ownFiles.filter((file) => !file.isNotice && file[kind].includes(id));
    return own.length > 0 ? own : fallbackFiles.filter((file) => file[kind].includes(id));
  };
  // A license used with an exception needs the text of both. They may be one file or two.
  const textsFor = ({id, exception}) => {
    const license = filesWith('licenses', id);
    if (exception === undefined) {
      return license;
    }
    const exceptionTexts = filesWith('exceptions', exception);
    return license.length > 0 && exceptionTexts.length > 0
      ? [...new Set([...license, ...exceptionTexts])]
      : [];
  };

  const allowed = config.allowedLicenses ?? [];
  // An alternative is ranked by its least-preferred license first, because using a crate under
  // it means complying with every license the alternative combines.
  const rank = (alternative) =>
    alternative.map((term) => allowed.indexOf(formatTerm(term))).sort((a, b) => b - a);
  const acceptable = alternatives
    .filter((alternative) => alternative.every((term) => allowed.includes(formatTerm(term))))
    .sort((a, b) => compareNumberLists(rank(a), rank(b)));
  if (acceptable.length === 0) {
    problems.push(
      `is licensed as '${declared}', of which no alternative is in the allowed licenses`,
    );
    return {problems};
  }

  const elected = acceptable.find((alternative) =>
    alternative.every((term) => textsFor(term).length > 0),
  );
  if (elected === undefined) {
    const wanted = describeAlternative(acceptable[0]);
    problems.push(
      `has no license text for ${wanted}; add an override with \`fallbackLicenseFiles\``,
    );
    return {problems};
  }
  if (problems.length > 0) {
    return {problems};
  }

  const texts = new Map();
  for (const term of elected) {
    for (const file of textsFor(term)) {
      texts.set(file.text, formatTerm(term));
    }
  }
  for (const file of ownFiles) {
    if (file.isNotice) {
      texts.set(file.text, 'Notice');
    }
  }
  return {declared, elected: describeAlternative(elected), texts, problems};
}

/**
 * Renders the notices file.
 *
 * `rustStdNotices` is the name of the file next to it that has the notices of the Rust standard
 * library, or `undefined` when there is none.
 */
function render(subject, crates, rustStdNotices) {
  const rustStd =
    rustStdNotices === undefined
      ? ['The Rust standard library is also compiled into the subject. It is not listed.']
      : [
          'The Rust standard library is also compiled into the subject. Its license and',
          'the notices of the third-party code in it are not repeated here. They are in',
          `the file ${rustStdNotices}, which accompanies this file.`,
        ];
  const lines = [
    'THIRD-PARTY SOFTWARE NOTICES',
    '',
    `Subject: ${subject}`,
    '',
    'This file lists the third-party Rust crates compiled into the subject, the',
    'license each crate is used under, and the text of those licenses. Crates that',
    'only take part in the build, such as procedural macros and build scripts, are',
    'not listed. This file is generated; do not edit it.',
    '',
    ...rustStd,
    '',
    RULE,
    'CRATES',
    RULE,
    '',
  ];
  for (const crate of crates) {
    const declared = crate.declared === crate.elected ? '' : ` (declared: ${crate.declared})`;
    lines.push(`${crate.id} -- ${crate.elected}${declared}`);
  }

  // Identical texts are printed once, with every crate they apply to. A text that crates use
  // under different licenses is printed once for each, so that a heading holds for every crate
  // under it.
  const groups = new Map();
  for (const crate of crates) {
    for (const [text, label] of crate.texts) {
      const key = `${label}\n${text}`;
      const group = groups.get(key) ?? {text, label, crates: []};
      group.crates.push(crate.id);
      groups.set(key, group);
    }
  }
  const sortedGroups = [...groups.values()].sort(
    (a, b) => a.label.localeCompare(b.label, 'en') || a.crates[0].localeCompare(b.crates[0], 'en'),
  );

  lines.push('', RULE, 'LICENSE TEXTS', RULE);
  for (const group of sortedGroups) {
    lines.push('', THIN_RULE);
    lines.push(group.label === 'Notice' ? 'Notice' : `License: ${group.label}`);
    lines.push('Applies to:', ...group.crates.map((id) => `  ${id}`));
    lines.push(THIN_RULE, '', group.text);
  }
  return lines.join('\n') + '\n';
}

function main() {
  const {values: args} = parseArgs({
    options: {
      crates: {type: 'string'},
      config: {type: 'string'},
      subject: {type: 'string'},
      out: {type: 'string'},
      text: {type: 'string', multiple: true, default: []},
      'rust-std-notices': {type: 'string'},
      'rust-std-notices-out': {type: 'string'},
    },
  });
  for (const name of ['crates', 'config', 'subject', 'out']) {
    if (args[name] === undefined) {
      throw new Error(`Missing required option --${name}`);
    }
  }
  const rustStdNotices = args['rust-std-notices'];
  const rustStdNoticesOut = args['rust-std-notices-out'];
  if ((rustStdNotices === undefined) !== (rustStdNoticesOut === undefined)) {
    throw new Error('--rust-std-notices and --rust-std-notices-out have to be given together');
  }

  const config = readJson(args.config);
  const fallbackPaths = new Map(args.text.map((path) => [basename(path), path]));

  const resolved = [];
  const problems = [];
  for (const crate of readJson(args.crates)) {
    const id = `${crate.name} ${crate.version}`;
    const result = resolveCrate(crate, config, fallbackPaths);
    if (result.problems.length > 0) {
      problems.push(...result.problems.map((problem) => `${id} ${problem}`));
    } else {
      resolved.push({id, ...result});
    }
  }

  if (problems.length > 0) {
    console.error(
      `Cannot render third-party license notices; ${problems.length} problem(s):\n` +
        problems.map((problem) => `  - ${problem}`).join('\n') +
        `\n\nAllowed licenses and per-crate overrides are configured in ${args.config}.`,
    );
    process.exitCode = 1;
    return;
  }

  let rustStdNoticesName;
  if (rustStdNotices !== undefined) {
    // The notices file is about to say that the copy has the notices of the standard library.
    if (statSync(rustStdNotices).size === 0) {
      throw new Error(`The Rust standard library notices in ${rustStdNotices} are empty`);
    }
    copyFileSync(rustStdNotices, rustStdNoticesOut);
    rustStdNoticesName = basename(rustStdNoticesOut);
  }

  resolved.sort((a, b) => a.id.localeCompare(b.id, 'en'));
  writeFileSync(args.out, render(args.subject, resolved, rustStdNoticesName));
}

main();
