/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

// Converts a string that represents a URL into a URL class instance.
export function getUrl(src: string, win: Window): URL {
  // Don't use a base URL is the URL is absolute.
  return isAbsoluteUrl(src) ? new URL(src) : new URL(src, win.location.href);
}

// Checks whether a URL is absolute (i.e. starts with `http://` or `https://`).
export function isAbsoluteUrl(src: string): boolean {
  return /^https?:\/\//.test(src);
}

// Given a URL, extract the hostname part.
// If a URL is a relative one - the URL is returned as is.
export function extractHostname(url: string): string {
  return isAbsoluteUrl(url) ? new URL(url).hostname : url;
}

export function isValidPath(path: unknown): boolean {
  const isString = typeof path === 'string';

  if (!isString || path.trim() === '') {
    return false;
  }

  // Calling new URL() will throw if the path string is malformed
  try {
    const url = new URL(path);
    return true;
  } catch {
    return false;
  }
}

export function normalizePath(path: string): string {
  return path.endsWith('/') ? path.slice(0, -1) : path;
}

export function normalizeSrc(src: string): string {
  return src.startsWith('/') ? src.slice(1) : src;
}

export function escapeCssUrl(input: string): string {
  return (
    input
      // Backslash first — later replacements must not have their own \ escaped again.
      .replace(/\\/g, '\\\\')
      // \n, \r, \f and null terminate a CSS string (CSS Syntax 3 §4.3.5,
      // https://www.w3.org/TR/css-syntax-3/#consume-string-token) and are also
      // invalid in URLs, so stripping them is safe.
      .replace(/[\n\r\f\0]/g, '')
      // A bare " would close the url("...") wrapper early.
      .replace(/"/g, '\\"')
  );
}

/**
 * Escapes a URL that is used in a `srcset`, so that the browser requests the same image as it does
 * for `src`.
 */
export function escapeSrcsetUrl(input: string): string {
  return (
    input
      // `src` ignores C0 controls and spaces around the URL, and tabs and newlines anywhere in it
      // (https://url.spec.whatwg.org/#concept-basic-url-parser). `trim()` would also remove
      // Unicode whitespace, which is part of the URL. The group keeps the regex linear.
      .replace(/^[\0-\x20]+|([^\0-\x20])[\0-\x20]+$/g, '$1')
      .replace(/[\t\n\r]/g, '')
      // The remaining ASCII whitespace would end the URL in a `srcset`
      // (https://html.spec.whatwg.org/multipage/images.html#parsing-a-srcset-attribute).
      .replace(/ /g, '%20')
      .replace(/\f/g, '%0C')
      // Commas at either end of the URL would be dropped as separators. Encoding the outermost
      // ones is enough, since the others are then inside the URL.
      .replace(/^,|,$/g, '%2C')
  );
}
