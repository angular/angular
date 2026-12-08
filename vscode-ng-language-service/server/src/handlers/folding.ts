/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import * as lsp from 'vscode-languageserver';

import {Session} from '../session';
import {getInlineEmbeddedFoldingRanges} from '../shared/embedded_folding';
import {outliningSpansToFoldingRanges} from '../shared/lsp_converters';
import {tsTextSpanToLspRange} from '../utils';

export function onFoldingRanges(
  session: Session,
  params: lsp.FoldingRangeParams,
): lsp.FoldingRange[] | null {
  const lsInfo = session.getLSAndScriptInfo(params.textDocument);
  if (lsInfo === null) {
    return null;
  }
  const {scriptInfo, languageService} = lsInfo;
  const angularOutliningSpans = languageService.getOutliningSpans(scriptInfo.fileName);
  const angularFoldingRanges = outliningSpansToFoldingRanges(angularOutliningSpans, (span) =>
    tsTextSpanToLspRange(scriptInfo, span),
  );

  if (!params.textDocument.uri?.endsWith('ts')) {
    return angularFoldingRanges;
  }
  const sf = session.getDefaultProjectForScriptInfo(scriptInfo)?.getSourceFile(scriptInfo.path);
  if (sf === undefined) {
    return null;
  }
  return [
    ...getInlineEmbeddedFoldingRanges(params.textDocument.uri.toString(), sf),
    ...angularFoldingRanges,
  ];
}
