/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import type {NgLanguageService} from '@angular/language-service/api';
import type * as ts from 'typescript/lib/tsserverlibrary';
import * as lsp from 'vscode-languageserver';
import {getSCSSLanguageService} from 'vscode-css-languageservice';
import {TextDocument} from 'vscode-languageserver-textdocument';

import {VerboseHover, VerboseHoverParams} from '../../../common/requests';
import {Session} from '../session';
import {getSCSSVirtualContent, isInlineStyleNode} from '../embedded_support';
import {lspPositionToTsPosition, getTokenAtPosition, tsTextSpanToLspRange} from '../utils';
import {documentationToMarkdown} from '../text_render';

const scssLS = getSCSSLanguageService();

export function onHover(session: Session, params: VerboseHoverParams): VerboseHover | null {
  const lsInfo = session.getLSAndScriptInfo(params.textDocument);
  if (lsInfo === null) {
    return null;
  }
  const {languageService, scriptInfo} = lsInfo;
  const offset = lspPositionToTsPosition(scriptInfo, params.position);
  const info = getQuickInfoAtPosition(
    languageService,
    scriptInfo.fileName,
    offset,
    params.maximumLength,
    params.verbosityLevel,
  );
  if (!info) {
    const sf = session.getDefaultProjectForScriptInfo(scriptInfo)?.getSourceFile(scriptInfo.path);
    if (!sf) {
      return null;
    }
    const node = getTokenAtPosition(sf, offset);
    if (!isInlineStyleNode(node)) {
      return null;
    }
    const virtualScssDocContents = getSCSSVirtualContent(sf);
    const virtualScssDoc = TextDocument.create(
      params.textDocument.uri.toString(),
      'scss',
      0,
      virtualScssDocContents,
    );
    const stylesheet = scssLS.parseStylesheet(virtualScssDoc);
    return scssLS.doHover(virtualScssDoc, params.position, stylesheet);
  }
  const {kind, kindModifiers, textSpan, displayParts, documentation, tags} = info;
  let desc = kindModifiers ? kindModifiers + ' ' : '';
  if (displayParts && displayParts.length > 0) {
    // displayParts does not contain info about kindModifiers
    // but displayParts does contain info about kind
    desc += displayParts.map((dp) => dp.text).join('');
  } else {
    desc += kind;
  }
  const contents: lsp.MarkedString[] = [
    {
      language: 'typescript',
      value: desc,
    },
  ];
  const mds = documentationToMarkdown(
    documentation,
    tags,
    (fileName: string) => session.getLSAndScriptInfo(fileName)?.scriptInfo,
  );
  contents.push(mds.join('\n'));
  const hover: VerboseHover = {
    contents,
    range: tsTextSpanToLspRange(scriptInfo, textSpan),
  };
  // Only report the verbosity information when it was requested, so that regular
  // `textDocument/hover` responses stay unchanged.
  if (params.verbosityLevel !== undefined) {
    hover.canIncreaseVerbosityLevel = info.canIncreaseVerbosityLevel === true;
  }
  return hover;
}

/**
 * The language service forwards `verbosityLevel` to TypeScript's quick info, where the parameter
 * is still `@internal`. It is deliberately not part of the public `NgLanguageService` typings, so
 * that they do not depend on a signature TypeScript is free to change, hence the cast.
 */
function getQuickInfoAtPosition(
  languageService: NgLanguageService,
  fileName: string,
  position: number,
  maximumLength: number | undefined,
  verbosityLevel: number | undefined,
): ts.QuickInfo | undefined {
  const getQuickInfo = languageService.getQuickInfoAtPosition as (
    fileName: string,
    position: number,
    maximumLength?: number,
    verbosityLevel?: number,
  ) => ts.QuickInfo | undefined;
  return getQuickInfo.call(languageService, fileName, position, maximumLength, verbosityLevel);
}
