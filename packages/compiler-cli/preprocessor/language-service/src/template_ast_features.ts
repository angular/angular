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
  type TemplateLinkedEditingRanges,
  type TemplateOutliningSpan,
  type TemplateSelectionRange,
} from '@angular/language-service/private';

import {makeClassKey} from '../../src/compiler-utils.js';
import {HybridCompiler} from '../../src/hybrid_compiler.js';
import {ClassMetadata, SpanMetadata} from '../../src/types.js';

interface ResolvedTemplateEntry {
  nodes: TmplAstNode[];
  classMeta?: ClassMetadata;
}

/**
 * Pure-AST document symbols for a single Angular template, paired with optional component class
 * metadata spans when the template is inline inside a TypeScript file.
 */
export interface TemplateDocumentSymbolsResult {
  symbols: SharedTemplateDocumentSymbol[];
  className?: string;
  classSpan?: SpanMetadata;
  classNameSpan?: SpanMetadata;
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

export async function getOutliningSpans(
  filePath: string,
  hybridCompiler: HybridCompiler,
): Promise<TemplateOutliningSpan[]> {
  const templates = await getTemplatesForFile(hybridCompiler, filePath);
  const spans: TemplateOutliningSpan[] = [];
  for (const {nodes} of templates) {
    spans.push(...getOutliningSpansForTemplate(nodes));
  }
  return spans;
}

export async function getLinkedEditingRange(
  filePath: string,
  offset: number,
  hybridCompiler: HybridCompiler,
): Promise<TemplateLinkedEditingRanges | null> {
  const nodes = await getTemplateNodesAtOffset(hybridCompiler, filePath, offset);
  if (nodes === null) {
    return null;
  }

  const linked = getLinkedEditingRangeForTemplate(nodes, offset);
  if (linked === null || linked.ranges.length === 0) {
    return null;
  }
  return linked;
}

export async function getSelectionRanges(
  filePath: string,
  offsets: number[],
  hybridCompiler: HybridCompiler,
): Promise<TemplateSelectionRange[] | null> {
  if (offsets.length === 0) {
    return null;
  }

  const results: TemplateSelectionRange[] = [];
  for (const offset of offsets) {
    const nodes = await getTemplateNodesAtOffset(hybridCompiler, filePath, offset);
    if (nodes === null) {
      return null;
    }

    const selectionRange = getSelectionRangeForTemplate(nodes, offset);
    if (selectionRange === undefined) {
      return null;
    }

    results.push(selectionRange);
  }

  return results;
}

export async function getTemplateDocumentSymbols(
  filePath: string,
  hybridCompiler: HybridCompiler,
  options?: SharedDocumentSymbolsOptions,
): Promise<TemplateDocumentSymbolsResult[]> {
  const templates = await getTemplatesForFile(hybridCompiler, filePath);
  if (filePath.endsWith('.html')) {
    const entry = templates[0];
    if (!entry) {
      return [];
    }
    const symbols = getDocumentSymbolsForTemplate(entry.nodes, options);
    return symbols.length > 0 ? [{symbols}] : [];
  }

  const results: TemplateDocumentSymbolsResult[] = [];
  for (const {nodes, classMeta} of templates) {
    if (!classMeta?.className) {
      continue;
    }

    const symbols = getDocumentSymbolsForTemplate(nodes, options);
    if (symbols.length === 0) {
      continue;
    }

    results.push({
      symbols,
      className: classMeta.className,
      classSpan: classMeta.decoratedSpan,
      classNameSpan: classMeta.nameSpan,
    });
  }

  return results;
}
