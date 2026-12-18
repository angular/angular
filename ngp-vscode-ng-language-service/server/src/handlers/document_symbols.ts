/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {DocumentSymbol, DocumentSymbolParams, SymbolKind} from 'vscode-languageserver';
import {
  convertTemplateSymbols,
  createTemplateContainerSymbol,
  getDocumentSymbolsConfig,
} from '../../../../vscode-ng-language-service/server/src/shared/lsp_converters';
import {HandlerContext, getDocumentInfo, textSpanToRange} from './utils.js';

export async function onDocumentSymbol(
  params: DocumentSymbolParams,
  context: HandlerContext,
): Promise<DocumentSymbol[] | null> {
  const config = await getDocumentSymbolsConfig(context.connection, params.textDocument.uri);
  if (!config.enabled) {
    return null;
  }

  const docInfo = await getDocumentInfo(context, params.textDocument.uri);
  if (!docInfo) {
    return null;
  }

  const entries = await context.languageService.getTemplateDocumentSymbols(docInfo.filePath, {
    showImplicitForVariables: config.showImplicitForVariables,
  });
  if (entries.length === 0) {
    return null;
  }

  const spanToRange = (span: {start: number; length: number}) =>
    textSpanToRange(docInfo.fileContent, span);

  if (docInfo.filePath.endsWith('.html')) {
    const converted = convertTemplateSymbols(entries[0].symbols, spanToRange);
    return converted.length > 0 ? converted : null;
  }

  const symbols: DocumentSymbol[] = [];
  for (const entry of entries) {
    if (!entry.className || !entry.classSpan) {
      continue;
    }

    const templateSymbols = convertTemplateSymbols(entry.symbols, spanToRange);
    if (templateSymbols.length === 0) {
      continue;
    }

    const classRange = spanToRange({
      start: entry.classSpan.start,
      length: Math.max(0, entry.classSpan.end - entry.classSpan.start),
    });
    const classSelectionRange = entry.classNameSpan
      ? spanToRange({
          start: entry.classNameSpan.start,
          length: Math.max(0, entry.classNameSpan.end - entry.classNameSpan.start),
        })
      : classRange;

    symbols.push({
      name: entry.className,
      kind: SymbolKind.Class,
      range: classRange,
      selectionRange: classSelectionRange,
      children: [createTemplateContainerSymbol(templateSymbols)],
    });
  }

  return symbols.length > 0 ? symbols : null;
}
