/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Position, TextDocuments} from 'vscode-languageserver';
import {TextDocument} from 'vscode-languageserver-textdocument';
import {fileURLToPath} from 'node:url';
import {LanguageService} from '../../../../packages/compiler-cli/preprocessor/language-service/src/language_service.js';
import {positionToOffset} from '../../../../packages/compiler-cli/preprocessor/language-service/src/tcb_ls_util.js';

export interface HandlerContext {
  languageService: LanguageService;
  documents: TextDocuments<TextDocument>;
}

export interface DocumentInfo {
  filePath: string;
  fileContent: string;
}

export interface DocumentContext extends DocumentInfo {
  offset: number;
}

export async function getDocumentInfo(
  context: HandlerContext,
  uri: string,
): Promise<DocumentInfo | null> {
  if (!uri.startsWith('file:')) {
    return null;
  }

  const filePath = fileURLToPath(uri);
  const doc = context.documents.get(uri);
  if (doc) {
    return {
      filePath,
      fileContent: doc.getText(),
    };
  }

  let fileContent: string;
  try {
    fileContent = await context.languageService.hybridCompiler.getFileContent(filePath);
  } catch {
    return null;
  }

  return {filePath, fileContent};
}

export async function getDocumentContext(
  context: HandlerContext,
  uri: string,
  position: Position,
): Promise<DocumentContext | null> {
  if (!uri.startsWith('file:')) {
    return null;
  }

  const filePath = fileURLToPath(uri);
  const doc = context.documents.get(uri);
  if (doc) {
    return {
      filePath,
      fileContent: doc.getText(),
      offset: doc.offsetAt(position),
    };
  }

  const docInfo = await getDocumentInfo(context, uri);
  if (!docInfo) {
    return null;
  }

  const offset = positionToOffset(docInfo.fileContent, position);
  return {...docInfo, offset};
}
