/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {LinkedEditingRangeParams, LinkedEditingRanges} from 'vscode-languageserver';
import {HandlerContext, getDocumentContext} from './utils.js';

export async function onLinkedEditingRange(
  params: LinkedEditingRangeParams,
  context: HandlerContext,
): Promise<LinkedEditingRanges | null> {
  const docContext = await getDocumentContext(context, params.textDocument.uri, params.position);
  if (!docContext) {
    return null;
  }

  return context.languageService.getLinkedEditingRange(
    docContext.filePath,
    docContext.offset,
    docContext.fileContent,
  );
}
