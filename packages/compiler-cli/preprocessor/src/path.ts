/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {isAbsolutePosixOrWindowsPath} from './types.js';

/** Splits `p` into a normalized root (`''`, `'/'`, or uppercased `'C:'`) and collapsed segments. */
export function splitNormalizedPath(p: string): {root: string; parts: string[]} {
  const normalized = p.replace(/\\/g, '/');
  let root = '';
  let rest = normalized;
  if (isAbsolutePosixOrWindowsPath(normalized)) {
    if (normalized.startsWith('/')) {
      root = '/';
      rest = normalized.slice(1);
    } else {
      root = normalized.slice(0, 2).toUpperCase();
      rest = normalized.slice(3);
    }
  }
  const parts: string[] = [];
  for (const segment of rest.split('/')) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..' && parts.length > 0 && parts[parts.length - 1] !== '..') {
      parts.pop();
    } else if (segment !== '..' || root === '') {
      parts.push(segment);
    }
  }
  return {root, parts};
}

/**
 * Returns `filePath` relative to `rootDir` (with `/` separators) when `filePath` is contained
 * within (or equal to) `rootDir`, or `null` otherwise.
 */
export function relativePathWithin(rootDir: string, filePath: string): string | null {
  const from = splitNormalizedPath(rootDir);
  const to = splitNormalizedPath(filePath);
  if (from.root !== to.root || from.parts.length > to.parts.length) {
    return null;
  }
  for (let i = 0; i < from.parts.length; i++) {
    if (from.parts[i] !== to.parts[i]) {
      return null;
    }
  }
  // Relative paths keep their leading `..` segments, so a remainder that starts with one (e.g.
  // `../a.ts` against `.`) is outside `rootDir`.
  if (to.parts[from.parts.length] === '..') {
    return null;
  }
  return to.parts.slice(from.parts.length).join('/');
}
