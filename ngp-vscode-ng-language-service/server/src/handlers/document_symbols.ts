/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {DocumentSymbol, DocumentSymbolParams} from 'vscode-languageserver';
import {HandlerContext, getDocumentInfo} from './utils.js';

export async function onDocumentSymbol(
  params: DocumentSymbolParams,
  context: HandlerContext,
): Promise<DocumentSymbol[] | null> {
  const docInfo = await getDocumentInfo(context, params.textDocument.uri);
  if (!docInfo) {
    return null;
  }

  const symbols = await context.languageService.getDocumentSymbols(
    docInfo.filePath,
    docInfo.fileContent,
  );
  return symbols.length > 0 ? symbols : null;
}
