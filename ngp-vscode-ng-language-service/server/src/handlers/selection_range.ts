/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {SelectionRange, SelectionRangeParams} from 'vscode-languageserver';
import {HandlerContext, getDocumentInfo} from './utils.js';

export async function onSelectionRanges(
  params: SelectionRangeParams,
  context: HandlerContext,
): Promise<SelectionRange[] | null> {
  const docInfo = await getDocumentInfo(context, params.textDocument.uri);
  if (!docInfo) {
    return null;
  }

  return context.languageService.getSelectionRanges(
    docInfo.filePath,
    params.positions,
    docInfo.fileContent,
  );
}
