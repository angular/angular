/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  formatRemappedPropertyHint,
  formatUnknownElementMessage,
  parseRemappedPropertyMarker,
} from '@angular/compiler';
import {ErrorCode} from './error_code.js';

/** Input describing a TypeScript diagnostic emitted on a `.ngtypecheck.ts` TCB file. */
export interface TcbDiagnosticInput {
  code: number | string | undefined;
  /** Zero-based character offset of the diagnostic start inside `tcbCode`. */
  offset: number;
}

/** Result of translating a custom-element TCB diagnostic for downstream CLI/IDE consumers. */
export type CustomElementTcbDiagnosticTranslation =
  | {
      kind: 'unknown-element';
      /** Positive Angular error code (`8001` for `NG8001`). */
      code: number;
      tagName: string;
      isStandalone: boolean;
      message: string;
      /** Exact template span extracted from the trailing `/*start,end*\/` comment, if present. */
      span: {start: number; end: number} | null;
    }
  | {
      kind: 'remap-hint';
      original: string;
      mapped: string;
      hint: string;
    };

const ASSERT_CUSTOM_ELEMENT_CALL_REGEX =
  /(?<![A-Za-z0-9_$])ɵassertCustomElement\s*\(\s*(['"])([^'"\\]+)\1\s*(?:,\s*(true|false))?\s*\)(?:\s*\/\*(\d+),(\d+)\*\/)?/g;

/**
 * Translates custom-element diagnostics emitted by `tsc`/`tsgo` on a `.ngtypecheck.ts` file:
 * - Maps `TS2345` on `ɵassertCustomElement(tagName, isStandalone)` to `NG8001` with its exact
 *   trailing template span comment.
 * - Detects `TS2339`/`TS2551` on DOM-remapped property accesses (`/*D:remap:<orig>:<mapped>*\/`)
 *   and returns the runtime-remapping hint.
 *
 * This helper has no `typescript` dependency so `ngp` CLI runners (e.g. `@angular/build` or
 * `tsgo` wrappers) can translate TCB diagnostics directly from the generated TCB source text.
 */
export function translateCustomElementTcbDiagnostic(
  tcbCode: string,
  diagnostic: TcbDiagnosticInput,
): CustomElementTcbDiagnosticTranslation | null {
  const {code, offset} = diagnostic;
  if (offset < 0 || offset >= tcbCode.length) {
    return null;
  }

  if (code === 2345 || code === '2345') {
    return matchAssertCustomElementCall(tcbCode, offset);
  }

  if (code === 2339 || code === '2339' || code === 2551 || code === '2551') {
    return matchRemappedPropertyHint(tcbCode, offset);
  }

  return null;
}

function matchAssertCustomElementCall(
  tcbCode: string,
  offset: number,
): CustomElementTcbDiagnosticTranslation | null {
  // Narrow the search to the statement/line containing `offset`.
  const stmtStart = Math.max(
    tcbCode.lastIndexOf(';', offset) + 1,
    tcbCode.lastIndexOf('\n', offset) + 1,
  );
  const nextSemi = tcbCode.indexOf(';', offset);
  const nextNewline = tcbCode.indexOf('\n', offset);
  const stmtEnd =
    nextSemi === -1 && nextNewline === -1
      ? tcbCode.length
      : nextSemi === -1
        ? nextNewline
        : nextNewline === -1
          ? nextSemi
          : Math.min(nextSemi, nextNewline);

  const slice = tcbCode.slice(stmtStart, stmtEnd);
  const relOffset = offset - stmtStart;
  ASSERT_CUSTOM_ELEMENT_CALL_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = ASSERT_CUSTOM_ELEMENT_CALL_REGEX.exec(slice)) !== null) {
    const matchStart = match.index;
    const matchEnd = matchStart + match[0].length;
    if (relOffset >= matchStart && relOffset < matchEnd) {
      const tagName = match[2];
      const isStandalone = match[3] !== 'false';
      const span =
        match[4] !== undefined && match[5] !== undefined
          ? {start: parseInt(match[4], 10), end: parseInt(match[5], 10)}
          : null;
      return {
        kind: 'unknown-element',
        code: Math.abs(ErrorCode.SCHEMA_INVALID_ELEMENT),
        tagName,
        isStandalone,
        message: formatUnknownElementMessage(tagName, isStandalone),
        span,
      };
    }
  }

  return null;
}

function matchRemappedPropertyHint(
  tcbCode: string,
  offset: number,
): CustomElementTcbDiagnosticTranslation | null {
  // Advance past the property identifier at `offset` (remapped DOM properties are valid identifiers).
  let cursor = offset;
  while (cursor < tcbCode.length && /[A-Za-z0-9_$]/.test(tcbCode[cursor])) {
    cursor++;
  }

  // Inspect immediately trailing block comments on the property access expression.
  while (cursor < tcbCode.length) {
    while (cursor < tcbCode.length && (tcbCode[cursor] === ' ' || tcbCode[cursor] === '\t')) {
      cursor++;
    }
    if (tcbCode[cursor] !== '/' || tcbCode[cursor + 1] !== '*') {
      break;
    }
    const commentEnd = tcbCode.indexOf('*/', cursor + 2);
    if (commentEnd === -1) {
      break;
    }
    const commentText = tcbCode.slice(cursor + 2, commentEnd);
    const parsed = parseRemappedPropertyMarker(commentText);
    if (parsed !== null) {
      return {
        kind: 'remap-hint',
        original: parsed.original,
        mapped: parsed.mapped,
        hint: formatRemappedPropertyHint(parsed.original, parsed.mapped),
      };
    }
    cursor = commentEnd + 2;
  }

  return null;
}
