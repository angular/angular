/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import * as lsp from 'vscode-languageserver';

import {
  GetRenameInfoParams,
  GetRenameInfoResponse,
  RenameInfoFailure,
} from '../../../common/requests';
import {Session} from '../session';
import {filePathToUri, lspPositionToTsPosition, tsTextSpanToLspRange} from '../utils';

import {isInAngularProject} from './template_info';

const NOT_IN_ANGULAR_PROJECT_MESSAGE = 'This file is not part of an Angular project.';
const RENAME_DISABLED_MESSAGE =
  "Renaming is disabled because 'strictTemplates' is not enabled for this project.";

export function onRenameRequest(
  session: Session,
  params: lsp.RenameParams,
): lsp.WorkspaceEdit | null {
  const lsInfo = session.getLSAndScriptInfo(params.textDocument);
  if (lsInfo === null) {
    return null;
  }
  const {languageService, scriptInfo} = lsInfo;
  const project = session.getDefaultProjectForScriptInfo(scriptInfo);
  if (project === null || session.renameDisabledProjects.has(project)) {
    return null;
  }

  const offset = lspPositionToTsPosition(scriptInfo, params.position);
  const renameLocations = languageService.findRenameLocations(
    scriptInfo.fileName,
    offset,
    /*findInStrings*/ false,
    /*findInComments*/ false,
  );
  if (renameLocations === undefined) {
    return null;
  }

  const changes = renameLocations.reduce(
    (changes, location) => {
      let uri: lsp.URI = filePathToUri(location.fileName);
      if (changes[uri] === undefined) {
        changes[uri] = [];
      }
      const fileEdits = changes[uri];

      const lsInfo = session.getLSAndScriptInfo(location.fileName);
      if (lsInfo === null) {
        return changes;
      }
      const range = tsTextSpanToLspRange(lsInfo.scriptInfo, location.textSpan);
      fileEdits.push({
        range,
        newText: (location.prefixText ?? '') + params.newName + (location.suffixText ?? ''),
      });
      return changes;
    },
    {} as {[uri: string]: lsp.TextEdit[]},
  );

  return {changes};
}

export function onPrepareRename(
  session: Session,
  params: lsp.PrepareRenameParams,
): {range: lsp.Range; placeholder: string} | null {
  const renameInfo = getRenameInfo(session, params);
  if (!renameInfo.canRename) {
    return null;
  }
  return {range: renameInfo.range, placeholder: renameInfo.placeholder};
}

/**
 * Like `onPrepareRename`, but explains why a symbol cannot be renamed. A prepare rename request
 * has to respond with `null` in that case, so that the editor can fall back to other providers.
 */
export function onGetRenameInfo(
  session: Session,
  params: GetRenameInfoParams,
): GetRenameInfoResponse {
  if (!isInAngularProject(session, {textDocument: params.textDocument})) {
    return {canRename: false, localizedErrorMessage: NOT_IN_ANGULAR_PROJECT_MESSAGE};
  }
  const renameInfo = getRenameInfo(session, params);
  if (!renameInfo.canRename) {
    return renameInfo;
  }
  return {canRename: true, placeholder: renameInfo.placeholder};
}

function getRenameInfo(
  session: Session,
  params: lsp.TextDocumentPositionParams,
): {canRename: true; range: lsp.Range; placeholder: string} | RenameInfoFailure {
  const lsInfo = session.getLSAndScriptInfo(params.textDocument);
  if (lsInfo === null) {
    return {canRename: false, localizedErrorMessage: NOT_IN_ANGULAR_PROJECT_MESSAGE};
  }
  const {languageService, scriptInfo} = lsInfo;
  const project = session.getDefaultProjectForScriptInfo(scriptInfo);
  if (project === null) {
    return {canRename: false, localizedErrorMessage: NOT_IN_ANGULAR_PROJECT_MESSAGE};
  }
  if (session.renameDisabledProjects.has(project)) {
    return {canRename: false, localizedErrorMessage: RENAME_DISABLED_MESSAGE};
  }

  const offset = lspPositionToTsPosition(scriptInfo, params.position);
  const renameInfo = languageService.getRenameInfo(scriptInfo.fileName, offset);
  if (!renameInfo.canRename) {
    return {canRename: false, localizedErrorMessage: renameInfo.localizedErrorMessage};
  }
  return {
    canRename: true,
    range: tsTextSpanToLspRange(scriptInfo, renameInfo.triggerSpan),
    placeholder: renameInfo.displayName,
  };
}
