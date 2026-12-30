/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ɵRuntimeError as RuntimeError} from '@angular/core';

import {RuntimeErrorCode} from './errors';

/**
 * Matches http: or https:
 */
const HTTP_OR_HTTPS_PROTOCOL_REGEXP = /^https?:/i;

/**
 * Matches an HTTP or HTTPS URL that does not have an authority (i.e. missing `//` or `\\`).
 * In the WHATWG standard, when resolved against a base of the same scheme, these URLs are relative.
 * @internal
 */
export const HTTP_OR_HTTPS_NO_AUTHORITY_REGEXP = /^https?:(?![/\\]{2})/i;

/**
 * Matches leading and trailing ASCII C0 controls and space (U+0000..U+0020),
 * which the WHATWG URL parser strips without stripping Unicode whitespace like U+00A0 or U+FEFF.
 */
const WHATWG_C0_AND_SPACE_TRIM_REGEXP = /^[\u0000-\u0020]+|[\u0000-\u0020]+$/g;

/**
 * Options for {@link resolveUrl}.
 */
export interface ResolveUrlOptions {
  /**
   * Allow protocol-relative URLs (e.g. `//example.com`).
   * @default false
   */
  allowProtocolRelative?: boolean;
  /**
   * Allow origin changes.
   * @default true
   */
  allowOriginChange?: boolean;
}

/**
 * Resolves a URL string.
 *
 * If an origin is provided, the URL is resolved against it. Otherwise, the URL is parsed as-is.
 * @param urlStr The URL to resolve.
 * @param origin The origin to resolve the URL against.
 * @param options Options for resolving the URL.
 * @returns A resolved URL object.
 */
export function resolveUrl(urlStr: string | undefined): URL | null;
export function resolveUrl(
  urlStr: string | undefined,
  origin: string | URL,
  options?: ResolveUrlOptions,
): URL;
export function resolveUrl(
  urlStr: string | undefined,
  origin?: string | URL,
  options: ResolveUrlOptions = {},
): URL | null {
  const originUrl = typeof origin === 'string' ? new URL('/', origin) : origin;

  if (!urlStr) {
    return originUrl || null;
  }

  const trimmedUrlStr = urlStr.replace(WHATWG_C0_AND_SPACE_TRIM_REGEXP, '');
  if (!trimmedUrlStr) {
    return originUrl || null;
  }

  // Fast-path: if the URL is a valid, standard absolute URL, parse and return it immediately.
  // URLs with no authority (e.g. `http:/path` or `http:path`) must be resolved against the origin when one is provided.
  let resolved: URL | undefined;
  if (!originUrl || !HTTP_OR_HTTPS_NO_AUTHORITY_REGEXP.test(trimmedUrlStr)) {
    try {
      resolved = new URL(urlStr);
    } catch {}
  }
  const {allowProtocolRelative = false, allowOriginChange = true} = options;

  if (resolved) {
    if (isDisallowedProtocolRelative(resolved, allowProtocolRelative)) {
      throwProtocolRelativeUrlError(urlStr);
    }

    if (originUrl && !isSafeOriginChange(resolved, originUrl, trimmedUrlStr, allowOriginChange)) {
      throwSuspiciousUrlError(urlStr);
    }

    return resolved;
  }

  // We identify and throw on malformed absolute URLs (like double port).
  // Per the WHATWG URL standard, parsing an input starting with a scheme (like 'http:') against
  // a standard base (like 'http://fake') ignores the base argument and parses strictly as an
  // absolute URL. Since it is malformed, the native URL constructor will throw a validation
  // error. Standard relative/protocol-relative paths parse successfully, allowing the flow to continue.
  if (!URL.canParse(urlStr, 'http://fake')) {
    throw new RuntimeError(
      RuntimeErrorCode.INVALID_URL,
      typeof ngDevMode === 'undefined' || ngDevMode ? `Invalid URL: ${urlStr}` : urlStr,
    );
  }

  if (!originUrl) {
    return null;
  }

  // Check if we have a legitimate protocol-relative URL (starts with '//' and not a duplicate/backslash bypass)
  // and we are configured to allow and preserve standard cross-origin protocol-relative requests.
  if (trimmedUrlStr.startsWith('//')) {
    if (!allowProtocolRelative) {
      throwProtocolRelativeUrlError(urlStr);
    }

    resolved = new URL(urlStr, origin);
    if (!allowOriginChange && originUrl.origin !== resolved.origin) {
      throwSuspiciousUrlError(urlStr);
    }

    return resolved;
  }

  resolved = new URL(urlStr, origin);

  if (isDisallowedProtocolRelative(resolved, allowProtocolRelative)) {
    throwProtocolRelativeUrlError(urlStr);
  }

  if (!isSafeOriginChange(resolved, originUrl, trimmedUrlStr, allowOriginChange)) {
    throwSuspiciousUrlError(urlStr);
  }

  return resolved;
}

/**
 * Checks if the resolved URL has a disallowed protocol-relative path.
 *
 * @param resolved The resolved URL.
 * @param allowProtocolRelative Whether protocol-relative URLs are allowed.
 * @returns True if the URL has a disallowed protocol-relative path, false otherwise.
 */
function isDisallowedProtocolRelative(resolved: URL, allowProtocolRelative: boolean): boolean {
  return !allowProtocolRelative && resolved.pathname.startsWith('//');
}

/**
 * Throws a protocol-relative URL error indicating that protocol-relative URLs are not allowed.
 */
function throwProtocolRelativeUrlError(urlStr: string): never {
  throw new RuntimeError(
    RuntimeErrorCode.PROTOCOL_RELATIVE_URL_NOT_ALLOWED,
    typeof ngDevMode === 'undefined' || ngDevMode
      ? `Protocol relative URLs are not allowed in this context. URL: ${urlStr}`
      : urlStr,
  );
}

/**
 * Throws a suspicious URL error indicating a security bypass attempt.
 */
function throwSuspiciousUrlError(urlStr: string): never {
  throw new RuntimeError(
    RuntimeErrorCode.SUSPICIOUS_URL_CHANGE_ORIGIN,
    typeof ngDevMode === 'undefined' || ngDevMode
      ? `URL ${urlStr} changed origin unexpectedly. This is suspicious and may indicate a security bypass attempt.`
      : urlStr,
  );
}

/**
 * Checks if the origin has changed in a safe way.
 *
 * @param resolved The resolved URL.
 * @param origin The origin URL.
 * @param urlStr The URL string.
 * @param allowOriginChange Whether to allow origin changes.
 * @returns True if the origin has changed in a safe way, false otherwise.
 */
function isSafeOriginChange(
  resolved: URL,
  origin: URL,
  urlStr: string,
  allowOriginChange: boolean,
): boolean {
  if (origin.origin === resolved.origin) {
    return true;
  }

  if (!allowOriginChange) {
    return false;
  }

  return (
    HTTP_OR_HTTPS_PROTOCOL_REGEXP.test(urlStr) && !HTTP_OR_HTTPS_NO_AUTHORITY_REGEXP.test(urlStr)
  );
}
