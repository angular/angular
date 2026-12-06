/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ɵformatRuntimeError as formatRuntimeError, ɵRuntimeError as RuntimeError} from '@angular/core';

import {RuntimeErrorCode} from './errors';
import type {ActivatedRouteSnapshot} from './router_state';
import {Params, PRIMARY_OUTLET} from './shared';
import {
  decode,
  decodeQuery,
  encodeUriFragment,
  encodeUriSegment,
  equalPath,
  IsActiveMatchOptions,
  isProtocolRelative,
  serializeQueryParams,
  subsetMatchOptions,
  UrlSegment,
  UrlSegmentGroup,
  UrlSerializer,
  UrlTree,
} from './url_tree';
import {equalArraysOrString, shallowEqual} from './utils/collection';

export function getPrimarySegments(tree: UrlTree): UrlSegment[] {
  return tree.root.children[PRIMARY_OUTLET]?.segments ?? [];
}

export function createSimpleUrlTree(
  segments: UrlSegment[],
  queryParams: Params = {},
  fragment: string | null = null,
): UrlTree {
  const root =
    segments.length > 0
      ? new UrlSegmentGroup([], {[PRIMARY_OUTLET]: new UrlSegmentGroup(segments, {})})
      : new UrlSegmentGroup([], {});
  return new UrlTree(root, queryParams, fragment);
}

/**
 * Lightweight `UrlSerializer` that handles standard linear paths, query parameters, and fragments
 * without pulling in auxiliary-outlet parentheses parsing or matrix parameter machinery.
 */
export class SimpleUrlSerializer implements UrlSerializer {
  parse(url: string): UrlTree {
    let remaining = url;

    let fragment: string | null = null;
    const hashIdx = remaining.indexOf('#');
    if (hashIdx !== -1) {
      fragment = decodeURIComponent(remaining.slice(hashIdx + 1));
      remaining = remaining.slice(0, hashIdx);
    }

    const queryParams: Params = {};
    const queryIdx = remaining.indexOf('?');
    if (queryIdx !== -1) {
      parseSimpleQueryParams(remaining.slice(queryIdx + 1), queryParams);
      remaining = remaining.slice(0, queryIdx);
    }

    let start = 0;
    while (start < remaining.length && remaining.charCodeAt(start) === 47 /* '/' */) {
      start++;
    }
    const pathStr = start > 0 ? remaining.slice(start) : remaining;
    const segments =
      pathStr === '' ? [] : pathStr.split('/').map((part) => new UrlSegment(decode(part), {}));

    return createSimpleUrlTree(segments, queryParams, fragment);
  }

  serialize(tree: UrlTree): string {
    return serializeSimpleUrlTree(tree);
  }
}

export function serializeSimpleUrlTree(tree: UrlTree): string {
  const segments = getPrimarySegments(tree);
  let segment = `/${segments.map((s) => encodeUriSegment(s.path)).join('/')}`;
  if (isProtocolRelative(segment)) {
    if (typeof ngDevMode === 'undefined' || ngDevMode) {
      console.warn(
        formatRuntimeError(
          RuntimeErrorCode.PROTOCOL_RELATIVE_URL_NOT_ALLOWED,
          `Cannot serialize a UrlTree that would produce a protocol-relative URL. Falling back to '/' instead.`,
        ),
      );
    }
    segment = '/';
  }
  const query = serializeQueryParams(tree.queryParams);
  const fragment = typeof tree.fragment === 'string' ? `#${encodeUriFragment(tree.fragment)}` : '';
  return `${segment}${query}${fragment}`;
}

function parseSimpleQueryParams(queryStr: string, params: Params): void {
  if (!queryStr) {
    return;
  }
  for (const part of queryStr.split('&')) {
    if (!part) {
      continue;
    }
    const eqIdx = part.indexOf('=');
    const rawKey = eqIdx === -1 ? part : part.slice(0, eqIdx);
    if (!rawKey) {
      continue;
    }
    const rawVal = eqIdx === -1 ? '' : part.slice(eqIdx + 1);
    const decodedKey = decodeQuery(rawKey);
    const decodedVal = decodeQuery(rawVal);

    if (Object.hasOwn(params, decodedKey)) {
      let currentVal = params[decodedKey];
      if (!Array.isArray(currentVal)) {
        currentVal = [currentVal];
        params[decodedKey] = currentVal;
      }
      currentVal.push(decodedVal);
    } else {
      params[decodedKey] = decodedVal;
    }
  }
}

export function containsSimpleTree(
  container: UrlTree,
  containee: UrlTree,
  options?: Partial<IsActiveMatchOptions>,
): boolean {
  const matchOptions: IsActiveMatchOptions = {
    ...subsetMatchOptions,
    ...(options || {}),
  };

  const containerSegments = getPrimarySegments(container);
  const containeeSegments = getPrimarySegments(containee);
  const pathsMatch =
    matchOptions.paths === 'exact'
      ? equalPath(containerSegments, containeeSegments)
      : containeeSegments.length <= containerSegments.length &&
        equalPath(containerSegments.slice(0, containeeSegments.length), containeeSegments);

  if (!pathsMatch) {
    return false;
  }

  if (matchOptions.queryParams === 'exact') {
    if (!shallowEqual(container.queryParams, containee.queryParams)) {
      return false;
    }
  } else if (matchOptions.queryParams === 'subset') {
    const containeeKeys = Object.keys(containee.queryParams);
    if (
      containeeKeys.length > Object.keys(container.queryParams).length ||
      !containeeKeys.every((key) =>
        equalArraysOrString(container.queryParams[key], containee.queryParams[key]),
      )
    ) {
      return false;
    }
  }

  return !(matchOptions.fragment === 'exact' && container.fragment !== containee.fragment);
}

export function createSimpleSegmentsFromRoute(
  route: ActivatedRouteSnapshot,
  includeChildren = false,
): UrlSegment[] {
  const segments: UrlSegment[] = [];
  if (includeChildren) {
    let curr: ActivatedRouteSnapshot | null = route.root;
    while (curr !== null) {
      segments.push(...curr.url);
      curr = curr.firstChild;
    }
  } else {
    for (const r of route.pathFromRoot) {
      segments.push(...r.url);
    }
  }
  return segments;
}

export function createSimpleUrlTreeFromRoute(
  relativeToSnapshot: ActivatedRouteSnapshot,
  currentUrlTree: UrlTree,
  commands: readonly any[],
  queryParams: Params | null,
  fragment: string | null,
  urlSerializer: UrlSerializer,
): UrlTree {
  let relativeToSegments: UrlSegment[];
  let isRoot = false;
  try {
    isRoot = relativeToSnapshot.parent === null;
    relativeToSegments = createSimpleSegmentsFromRoute(relativeToSnapshot, commands.length === 0);
  } catch {
    if (typeof commands[0] !== 'string' || commands[0][0] !== '/') {
      commands = [];
    }
    relativeToSegments = getPrimarySegments(currentUrlTree);
  }
  return createSimpleUrlTreeFromSegments(
    relativeToSegments,
    commands,
    queryParams,
    fragment,
    urlSerializer,
    isRoot,
  );
}

export function createSimpleUrlTreeFromSegments(
  relativeTo: UrlSegment[],
  commands: readonly any[],
  queryParams: Params | null,
  fragment: string | null,
  urlSerializer: UrlSerializer,
  isRoot = false,
): UrlTree {
  const qp = buildSimpleQueryParams(queryParams, urlSerializer);

  if (commands.length === 0) {
    return createSimpleUrlTree([...relativeTo], qp, fragment);
  }

  if (typeof commands[0] === 'string' && commands.length === 1 && commands[0] === '/') {
    return createSimpleUrlTree([], qp, fragment);
  }

  let numberOfDoubleDots = 0;
  let isAbsolute = false;
  const resolvedParts: string[] = [];

  for (let cmdIdx = 0; cmdIdx < commands.length; cmdIdx++) {
    const cmd = commands[cmdIdx];
    if (typeof cmd === 'object' && cmd != null && cmd.segmentPath) {
      resolvedParts.push(cmd.segmentPath);
      continue;
    }

    if (typeof cmd !== 'string') {
      resolvedParts.push(`${cmd}`);
      continue;
    }

    if (cmdIdx === 0) {
      cmd.split('/').forEach((urlPart, partIndex) => {
        if (partIndex === 0 && urlPart === '.') {
          // skip './a'
        } else if (partIndex === 0 && urlPart === '') {
          isAbsolute = true;
        } else if (urlPart === '..') {
          numberOfDoubleDots++;
        } else if (urlPart !== '') {
          resolvedParts.push(urlPart);
        }
      });
    } else {
      resolvedParts.push(cmd);
    }
  }

  let baseSegments: UrlSegment[];
  if (isAbsolute || isRoot) {
    baseSegments = [];
  } else {
    if (numberOfDoubleDots > relativeTo.length) {
      throw new RuntimeError(
        RuntimeErrorCode.INVALID_DOUBLE_DOTS,
        (typeof ngDevMode === 'undefined' || ngDevMode) && "Invalid number of '../'",
      );
    }
    baseSegments = relativeTo.slice(0, relativeTo.length - numberOfDoubleDots);
  }

  for (const part of resolvedParts) {
    baseSegments.push(new UrlSegment(part, {}));
  }

  return createSimpleUrlTree(baseSegments, qp, fragment);
}

function normalizeQueryParam(k: string, v: unknown, urlSerializer: UrlSerializer): unknown {
  k ||= 'ɵ';
  const tree = new UrlTree();
  tree.queryParams = {[k]: v};
  return urlSerializer.parse(urlSerializer.serialize(tree)).queryParams[k];
}

function buildSimpleQueryParams(queryParams: Params | null, urlSerializer: UrlSerializer): Params {
  const qp: Params = {};
  for (const [key, value] of Object.entries(queryParams ?? {})) {
    if (value === null || value === undefined) {
      continue;
    }
    qp[key] = Array.isArray(value)
      ? value.map((v) => normalizeQueryParam(key, v, urlSerializer))
      : normalizeQueryParam(key, value, urlSerializer);
  }
  return qp;
}
