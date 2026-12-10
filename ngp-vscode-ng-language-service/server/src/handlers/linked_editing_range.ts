/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {LinkedEditingRangeParams, LinkedEditingRanges} from 'vscode-languageserver';
import {linkedEditingRangeToLsp} from '../../../../vscode-ng-language-service/server/src/shared/lsp_converters';
import {HandlerContext, getDocumentContext, textSpanToRange} from './utils.js';

export async function onLinkedEditingRange(
  params: LinkedEditingRangeParams,
  context: HandlerContext,
): Promise<LinkedEditingRanges | null> {
  const docContext = await getDocumentContext(context, params.textDocument.uri, params.position);
  if (!docContext) {
    return null;
  }

  const linked = await context.languageService.getLinkedEditingRange(
    docContext.filePath,
    docContext.offset,
  );
  return linkedEditingRangeToLsp(linked, (span) => textSpanToRange(docContext.fileContent, span));
}
