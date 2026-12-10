/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as ts from 'typescript';
import {FoldingRange, FoldingRangeParams} from 'vscode-languageserver';
import {getInlineEmbeddedFoldingRanges} from '../../../../vscode-ng-language-service/server/src/shared/embedded_folding';
import {outliningSpansToFoldingRanges} from '../../../../vscode-ng-language-service/server/src/shared/lsp_converters';
import {HandlerContext, getDocumentInfo, textSpanToRange} from './utils.js';

export async function onFoldingRanges(
  params: FoldingRangeParams,
  context: HandlerContext,
): Promise<FoldingRange[] | null> {
  const docInfo = await getDocumentInfo(context, params.textDocument.uri);
  if (!docInfo) {
    return null;
  }

  const outliningSpans = await context.languageService.getOutliningSpans(docInfo.filePath);
  const angularFoldingRanges = outliningSpansToFoldingRanges(outliningSpans, (span) =>
    textSpanToRange(docInfo.fileContent, span),
  );

  if (!docInfo.filePath.endsWith('.ts')) {
    return angularFoldingRanges;
  }

  const sf = ts.createSourceFile(
    docInfo.filePath,
    docInfo.fileContent,
    ts.ScriptTarget.Latest,
    true,
  );
  return [...getInlineEmbeddedFoldingRanges(params.textDocument.uri, sf), ...angularFoldingRanges];
}
