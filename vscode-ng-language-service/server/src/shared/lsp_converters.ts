/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as lsp from 'vscode-languageserver';

import {getWorkspaceConfiguration} from '../config';

/**
 * Structural equivalent of `ts.TextSpan` and `@angular/language-service/private`'s `TextSpan`.
 */
export interface TextSpanLike {
  start: number;
  length: number;
}

/**
 * Structural equivalent of `ts.OutliningSpan` and `TemplateOutliningSpan`.
 */
export interface OutliningSpanLike {
  textSpan: TextSpanLike;
}

/**
 * Structural equivalent of Classic `LinkedEditingRanges` and `TemplateLinkedEditingRanges`.
 */
export interface LinkedEditingRangeLike {
  ranges: readonly TextSpanLike[];
  wordPattern?: string;
}

/**
 * Structural equivalent of `ts.SelectionRange` and `TemplateSelectionRange`.
 */
export interface SelectionRangeLike {
  textSpan: TextSpanLike;
  parent?: SelectionRangeLike;
}

/**
 * Structural equivalent of Classic `TemplateDocumentSymbol` and `SharedTemplateDocumentSymbol`.
 */
export interface TemplateDocumentSymbolLike {
  text: string;
  kind: string;
  lspKind?: number;
  spans: readonly TextSpanLike[];
  nameSpan?: TextSpanLike;
  childItems?: readonly TemplateDocumentSymbolLike[];
}

/**
 * Converts a character offset/length span into an LSP `Range`.
 */
export type SpanToRange = (span: TextSpanLike) => lsp.Range;

/**
 * Configuration for document symbols feature.
 * These settings control how document symbols are generated for Angular templates.
 */
export interface DocumentSymbolsConfig {
  /**
   * Whether to enable document symbols for Angular templates.
   * When enabled (default), shows control flow blocks, elements, variables, etc.
   * When disabled, only TypeScript symbols are shown in the outline.
   */
  enabled: boolean;
  /**
   * Whether to show 'implicit' annotation for template variables
   * that are implicitly typed by Angular (e.g., `let item` in `@for`).
   */
  showImplicitForVariables: boolean;
}

/**
 * Fetches the `angular.documentSymbols` workspace configuration for `scopeUri`,
 * applying defaults (`enabled: true`, `showImplicitForVariables: false`).
 */
export async function getDocumentSymbolsConfig(
  connection: lsp.Connection,
  scopeUri: string,
): Promise<DocumentSymbolsConfig> {
  const [config] = await getWorkspaceConfiguration<Partial<DocumentSymbolsConfig>>(connection, [
    {scopeUri, section: 'angular.documentSymbols'},
  ]);
  return {
    enabled: config?.enabled !== false,
    showImplicitForVariables: config?.showImplicitForVariables ?? false,
  };
}

/**
 * Converts outlining spans into LSP `FoldingRange` entries, leaving the closing line visible when
 * collapsed and skipping malformed spans with negative length.
 */
export function outliningSpansToFoldingRanges(
  spans: readonly OutliningSpanLike[],
  spanToRange: SpanToRange,
): lsp.FoldingRange[] {
  const ranges: lsp.FoldingRange[] = [];
  for (const outliningSpan of spans) {
    if (outliningSpan.textSpan.length < 0) {
      continue;
    }
    const range = spanToRange({
      start: outliningSpan.textSpan.start,
      length: outliningSpan.textSpan.length,
    });
    // We do not want to fold the line containing the closing of the block because then the
    // closing character (and line) would get hidden in the folding range. We only want to fold
    // the inside and leave the start/end lines visible.
    const endLine = Math.max(range.end.line - 1, range.start.line);
    ranges.push(lsp.FoldingRange.create(range.start.line, endLine));
  }
  return ranges;
}

/**
 * Converts a linked editing range result into an LSP `LinkedEditingRanges` response.
 */
export function linkedEditingRangeToLsp(
  linked: LinkedEditingRangeLike | null | undefined,
  spanToRange: SpanToRange,
): lsp.LinkedEditingRanges | null {
  if (!linked || linked.ranges.length === 0) {
    return null;
  }
  return {
    ranges: linked.ranges.map((span) => spanToRange(span)),
    wordPattern: linked.wordPattern,
  };
}

/**
 * Converts a nested selection range chain into an LSP `SelectionRange`.
 */
export function selectionRangeToLsp(
  selectionRange: SelectionRangeLike,
  spanToRange: SpanToRange,
): lsp.SelectionRange {
  return {
    range: spanToRange(selectionRange.textSpan),
    parent:
      selectionRange.parent !== undefined
        ? selectionRangeToLsp(selectionRange.parent, spanToRange)
        : undefined,
  };
}

/**
 * Maps TypeScript `ScriptElementKind` string values (and shared template symbol kinds) to LSP
 * `SymbolKind`.
 */
export function scriptElementKindToSymbolKind(kind: string): lsp.SymbolKind {
  switch (kind) {
    case 'module':
      return lsp.SymbolKind.Module;
    case 'class':
    case 'local class':
      return lsp.SymbolKind.Class;
    case 'interface':
      return lsp.SymbolKind.Interface;
    case 'type':
    case 'type parameter':
      return lsp.SymbolKind.TypeParameter;
    case 'enum':
      return lsp.SymbolKind.Enum;
    case 'enum member':
      return lsp.SymbolKind.EnumMember;
    case 'var':
    case 'local var':
    case 'parameter':
    case 'let':
    case 'alias':
      return lsp.SymbolKind.Variable;
    case 'function':
    case 'local function':
    case 'call':
      return lsp.SymbolKind.Function;
    case 'method':
      return lsp.SymbolKind.Method;
    case 'getter':
    case 'setter':
      return lsp.SymbolKind.Property;
    case 'property':
      return lsp.SymbolKind.Field;
    case 'constructor':
    case 'construct':
      return lsp.SymbolKind.Constructor;
    case 'index':
      return lsp.SymbolKind.Key;
    case 'const':
      return lsp.SymbolKind.Constant;
    default:
      return lsp.SymbolKind.Variable;
  }
}

/**
 * Converts a single Angular template symbol into an LSP `DocumentSymbol`.
 */
export function convertTemplateSymbol(
  symbol: TemplateDocumentSymbolLike,
  spanToRange: SpanToRange,
): lsp.DocumentSymbol | null {
  if (!symbol.spans || symbol.spans.length === 0) {
    return null;
  }

  const range = spanToRange(symbol.spans[0]);
  const selectionRange = symbol.nameSpan ? spanToRange(symbol.nameSpan) : range;

  const children: lsp.DocumentSymbol[] = [];
  if (symbol.childItems) {
    for (const child of symbol.childItems) {
      const childSymbol = convertTemplateSymbol(child, spanToRange);
      if (childSymbol) {
        children.push(childSymbol);
      }
    }
  }

  // Use lspKind if available, otherwise fall back to ScriptElementKind mapping
  const kind =
    symbol.lspKind !== undefined
      ? (symbol.lspKind as lsp.SymbolKind)
      : scriptElementKindToSymbolKind(symbol.kind);

  return {
    name: symbol.text,
    kind,
    range,
    selectionRange,
    children: children.length > 0 ? children : undefined,
  };
}

/**
 * Converts Angular template symbols into LSP `DocumentSymbol[]`.
 */
export function convertTemplateSymbols(
  symbols: readonly TemplateDocumentSymbolLike[],
  spanToRange: SpanToRange,
): lsp.DocumentSymbol[] {
  const result: lsp.DocumentSymbol[] = [];

  for (const symbol of symbols) {
    const converted = convertTemplateSymbol(symbol, spanToRange);
    if (converted) {
      result.push(converted);
    }
  }

  return result;
}

/**
 * Creates a `(template)` namespace container symbol spanning from the first template symbol's start
 * to the last template symbol's end.
 */
export function createTemplateContainerSymbol(
  templateSymbols: lsp.DocumentSymbol[],
): lsp.DocumentSymbol {
  const first = templateSymbols[0];
  const last = templateSymbols[templateSymbols.length - 1];
  return {
    name: '(template)',
    kind: lsp.SymbolKind.Namespace,
    range: {
      start: first.range.start,
      end: last.range.end,
    },
    selectionRange: first.selectionRange,
    children: templateSymbols,
  };
}
