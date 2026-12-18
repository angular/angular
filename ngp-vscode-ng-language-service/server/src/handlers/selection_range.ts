/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {SelectionRange, SelectionRangeParams} from 'vscode-languageserver';
import {positionToOffset} from '../../../../packages/compiler-cli/preprocessor/language-service/src/tcb_ls_util.js';
import {selectionRangeToLsp} from '../../../../vscode-ng-language-service/server/src/shared/lsp_converters';
import {HandlerContext, getDocumentInfo, textSpanToRange} from './utils.js';

export async function onSelectionRanges(
  params: SelectionRangeParams,
  context: HandlerContext,
): Promise<SelectionRange[] | null> {
  if (params.positions.length === 0) {
    return null;
  }

  const docInfo = await getDocumentInfo(context, params.textDocument.uri);
  if (!docInfo) {
    return null;
  }

  const doc = context.documents.get(params.textDocument.uri);
  const offsets = params.positions.map((position) =>
    doc ? doc.offsetAt(position) : positionToOffset(docInfo.fileContent, position),
  );
  const ranges = await context.languageService.getSelectionRanges(docInfo.filePath, offsets);
  if (ranges === null) {
    return null;
  }

  const spanToRange = (span: {start: number; length: number}) =>
    textSpanToRange(docInfo.fileContent, span);
  return ranges.map((range) => selectionRangeToLsp(range, spanToRange));
}
