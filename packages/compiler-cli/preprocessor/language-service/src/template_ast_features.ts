/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {TmplAstNode} from '@angular/compiler';
import {
  getDocumentSymbolsForTemplate,
  getLinkedEditingRangeForTemplate,
  getOutliningSpansForTemplate,
  getSelectionRangeForTemplate,
  type SharedDocumentSymbolsOptions,
  type SharedTemplateDocumentSymbol,
  type TemplateDocumentSymbolKind,
  type TemplateSelectionRange,
  type TextSpan,
} from '@angular/language-service/private';
import {
  DocumentSymbol,
  FoldingRange,
  LinkedEditingRanges,
  Position,
  Range,
  SelectionRange,
  SymbolKind,
} from 'vscode-languageserver';

import {makeClassKey} from '../../src/compiler-utils.js';
import {HybridCompiler} from '../../src/hybrid_compiler.js';
import {ClassMetadata, SpanMetadata} from '../../src/types.js';
import {offsetToPosition, positionToOffset} from './tcb_ls_util.js';

interface ResolvedTemplateEntry {
  nodes: TmplAstNode[];
  classMeta?: ClassMetadata;
}

const TEMPLATE_KIND_TO_LSP_SYMBOL_KIND: Record<TemplateDocumentSymbolKind, SymbolKind> = {
  'function': SymbolKind.Function,
  'local var': SymbolKind.Variable,
  'label': SymbolKind.Variable,
  'keyword': SymbolKind.Variable,
  'property': SymbolKind.Field,
  'class': SymbolKind.Class,
  'interface': SymbolKind.Interface,
  'let': SymbolKind.Variable,
};

async function readContent(
  hybridCompiler: HybridCompiler,
  filePath: string,
  fileContent?: string,
): Promise<string | null> {
  if (fileContent !== undefined) {
    return fileContent;
  }
  try {
    return await hybridCompiler.getFileContent(filePath);
  } catch {
    return null;
  }
}

function textSpanToRange(fileContent: string, span: TextSpan): Range {
  return {
    start: offsetToPosition(fileContent, span.start),
    end: offsetToPosition(fileContent, span.start + span.length),
  };
}

function spanMetadataToRange(fileContent: string, span: SpanMetadata): Range {
  return textSpanToRange(fileContent, {
    start: span.start,
    length: Math.max(0, span.end - span.start),
  });
}

async function getTemplatesForFile(
  hybridCompiler: HybridCompiler,
  filePath: string,
): Promise<ResolvedTemplateEntry[]> {
  if (filePath.endsWith('.html')) {
    const resolved = await hybridCompiler.getTsFileForTemplate(filePath);
    if (!resolved) {
      return [];
    }
    const fileResult = await hybridCompiler.getClassMetadata(resolved.tsFilePath);
    const compClass = fileResult?.classes.find((c) => c.symbolId === resolved.symbolId);
    if (!compClass?.className) {
      return [];
    }
    const classKey = makeClassKey(compClass.className, compClass.span.start);
    const parsed = await hybridCompiler.getParsedTemplate(resolved.tsFilePath, classKey);
    if (!parsed?.nodes) {
      return [];
    }
    return [{nodes: parsed.nodes, classMeta: compClass}];
  }

  const fileResult = await hybridCompiler.getClassMetadata(filePath);
  if (!fileResult) {
    return [];
  }

  const entries: ResolvedTemplateEntry[] = [];
  for (const cls of fileResult.classes) {
    if (
      !cls.className ||
      cls.component?.templateUrl != null ||
      cls.component?.templateContentSpan == null
    ) {
      continue;
    }
    const classKey = makeClassKey(cls.className, cls.span.start);
    const parsed = await hybridCompiler.getParsedTemplate(filePath, classKey);
    if (parsed?.nodes) {
      entries.push({nodes: parsed.nodes, classMeta: cls});
    }
  }
  return entries;
}

async function getTemplateNodesAtOffset(
  hybridCompiler: HybridCompiler,
  filePath: string,
  offset: number,
): Promise<TmplAstNode[] | null> {
  if (filePath.endsWith('.html')) {
    const templates = await getTemplatesForFile(hybridCompiler, filePath);
    return templates[0]?.nodes ?? null;
  }

  const fileResult = await hybridCompiler.getClassMetadata(filePath);
  if (!fileResult) {
    return null;
  }

  const compClass = fileResult.classes.find((c) => {
    const contentSpan = c.component?.templateUrl == null ? c.component?.templateContentSpan : null;
    return contentSpan != null && offset >= contentSpan.start && offset <= contentSpan.end;
  });
  if (!compClass?.className) {
    return null;
  }

  const classKey = makeClassKey(compClass.className, compClass.span.start);
  const parsed = await hybridCompiler.getParsedTemplate(filePath, classKey);
  return parsed?.nodes ?? null;
}

export async function getFoldingRanges(
  filePath: string,
  hybridCompiler: HybridCompiler,
  fileContent?: string,
): Promise<FoldingRange[]> {
  const content = await readContent(hybridCompiler, filePath, fileContent);
  if (content === null) {
    return [];
  }

  const templates = await getTemplatesForFile(hybridCompiler, filePath);
  const ranges: FoldingRange[] = [];
  for (const {nodes} of templates) {
    for (const span of getOutliningSpansForTemplate(nodes)) {
      if (span.textSpan.length < 0) {
        continue;
      }
      const range = textSpanToRange(content, span.textSpan);
      // Keep the closing brace line visible when the block is collapsed.
      const endLine = Math.max(range.end.line - 1, range.start.line);
      ranges.push(FoldingRange.create(range.start.line, endLine));
    }
  }
  return ranges;
}

export async function getLinkedEditingRange(
  filePath: string,
  offset: number,
  hybridCompiler: HybridCompiler,
  fileContent?: string,
): Promise<LinkedEditingRanges | null> {
  const content = await readContent(hybridCompiler, filePath, fileContent);
  if (content === null) {
    return null;
  }

  const nodes = await getTemplateNodesAtOffset(hybridCompiler, filePath, offset);
  if (nodes === null) {
    return null;
  }

  const linked = getLinkedEditingRangeForTemplate(nodes, offset);
  if (linked === null || linked.ranges.length === 0) {
    return null;
  }

  return {
    ranges: linked.ranges.map((span) => textSpanToRange(content, span)),
    wordPattern: linked.wordPattern,
  };
}

function toLspSelectionRange(
  selectionRange: TemplateSelectionRange,
  fileContent: string,
): SelectionRange {
  return {
    range: textSpanToRange(fileContent, selectionRange.textSpan),
    parent:
      selectionRange.parent !== undefined
        ? toLspSelectionRange(selectionRange.parent, fileContent)
        : undefined,
  };
}

export async function getSelectionRanges(
  filePath: string,
  positions: Position[],
  hybridCompiler: HybridCompiler,
  fileContent?: string,
): Promise<SelectionRange[] | null> {
  if (positions.length === 0) {
    return null;
  }

  const content = await readContent(hybridCompiler, filePath, fileContent);
  if (content === null) {
    return null;
  }

  const results: SelectionRange[] = [];
  for (const position of positions) {
    const offset = positionToOffset(content, position);
    const nodes = await getTemplateNodesAtOffset(hybridCompiler, filePath, offset);
    if (nodes === null) {
      return null;
    }

    const selectionRange = getSelectionRangeForTemplate(nodes, offset);
    if (selectionRange === undefined) {
      return null;
    }

    results.push(toLspSelectionRange(selectionRange, content));
  }

  return results;
}

function convertTemplateSymbol(
  symbol: SharedTemplateDocumentSymbol,
  fileContent: string,
): DocumentSymbol | null {
  if (symbol.spans.length === 0) {
    return null;
  }

  const range = textSpanToRange(fileContent, symbol.spans[0]);
  const selectionRange = symbol.nameSpan ? textSpanToRange(fileContent, symbol.nameSpan) : range;

  const children: DocumentSymbol[] = [];
  if (symbol.childItems !== undefined) {
    for (const child of symbol.childItems) {
      const converted = convertTemplateSymbol(child, fileContent);
      if (converted !== null) {
        children.push(converted);
      }
    }
  }

  const kind =
    symbol.lspKind !== undefined
      ? (symbol.lspKind as SymbolKind)
      : TEMPLATE_KIND_TO_LSP_SYMBOL_KIND[symbol.kind];

  return {
    name: symbol.text,
    kind,
    range,
    selectionRange,
    children: children.length > 0 ? children : undefined,
  };
}

function convertTemplateSymbols(
  symbols: SharedTemplateDocumentSymbol[],
  fileContent: string,
): DocumentSymbol[] {
  const result: DocumentSymbol[] = [];
  for (const symbol of symbols) {
    const converted = convertTemplateSymbol(symbol, fileContent);
    if (converted !== null) {
      result.push(converted);
    }
  }
  return result;
}

export async function getDocumentSymbols(
  filePath: string,
  hybridCompiler: HybridCompiler,
  fileContent?: string,
  options?: SharedDocumentSymbolsOptions,
): Promise<DocumentSymbol[]> {
  const content = await readContent(hybridCompiler, filePath, fileContent);
  if (content === null) {
    return [];
  }

  const templates = await getTemplatesForFile(hybridCompiler, filePath);
  if (filePath.endsWith('.html')) {
    const entry = templates[0];
    if (!entry) {
      return [];
    }
    return convertTemplateSymbols(getDocumentSymbolsForTemplate(entry.nodes, options), content);
  }

  const symbols: DocumentSymbol[] = [];
  for (const {nodes, classMeta} of templates) {
    if (!classMeta?.className || !classMeta.component?.templateContentSpan) {
      continue;
    }

    const templateSymbols = convertTemplateSymbols(
      getDocumentSymbolsForTemplate(nodes, options),
      content,
    );
    if (templateSymbols.length === 0) {
      continue;
    }

    const classRange = spanMetadataToRange(content, classMeta.decoratedSpan);
    const classSelectionRange = classMeta.nameSpan
      ? spanMetadataToRange(content, classMeta.nameSpan)
      : classRange;
    const templateRange = spanMetadataToRange(content, classMeta.component.templateContentSpan);

    const templateContainer: DocumentSymbol = {
      name: '(template)',
      kind: SymbolKind.Namespace,
      range: templateRange,
      selectionRange: templateSymbols[0].selectionRange,
      children: templateSymbols,
    };

    symbols.push({
      name: classMeta.className,
      kind: SymbolKind.Class,
      range: classRange,
      selectionRange: classSelectionRange,
      children: [templateContainer],
    });
  }

  return symbols;
}
