/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {NgCompiler, SymbolKind, getSourceFileOrError} from '@angular/compiler-cli';

import ts from 'typescript';

import {resolveSignatureHelpTarget} from './shared/signature_help';
import {getTargetAtPosition, TargetNodeKind} from './template_target';
import {getTypeCheckInfoAtPosition} from './utils';

/**
 * Queries the TypeScript Language Service to get signature help for a template position.
 */
export function getSignatureHelp(
  compiler: NgCompiler,
  tsLS: ts.LanguageService,
  fileName: string,
  position: number,
  options: ts.SignatureHelpItemsOptions | undefined,
): ts.SignatureHelpItems | undefined {
  const typeCheckInfo = getTypeCheckInfoAtPosition(fileName, position, compiler);
  if (typeCheckInfo === undefined) {
    return undefined;
  }

  const targetInfo = getTargetAtPosition(typeCheckInfo.nodes, position);
  if (targetInfo === null) {
    return undefined;
  }

  if (
    targetInfo.context.kind !== TargetNodeKind.RawExpression &&
    targetInfo.context.kind !== TargetNodeKind.CallExpressionInArgContext
  ) {
    // Signature completions are only available in expressions.
    return undefined;
  }

  const symbol = compiler
    .getTemplateTypeChecker()
    .getSymbolOfNode(targetInfo.context.node, typeCheckInfo.declaration);
  if (symbol === null || symbol.kind !== SymbolKind.Expression) {
    return undefined;
  }

  const shimSf =
    targetInfo.context.kind === TargetNodeKind.CallExpressionInArgContext
      ? getSourceFileOrError(compiler.getCurrentProgram(), symbol.tcbLocation.tcbPath)
      : undefined;
  const sigTarget = resolveSignatureHelpTarget(targetInfo, symbol, shimSf);
  if (sigTarget === null) {
    return undefined;
  }
  const {shimPosition, callExpr: expr} = sigTarget;

  const res = tsLS.getSignatureHelpItems(symbol.tcbLocation.tcbPath, shimPosition, options);
  if (res === undefined) {
    return undefined;
  }

  // The TS language service results are almost returnable as-is. However, they contain an
  // `applicableSpan` which marks the entire argument list, and that span is in the context of the
  // TCB's `ts.CallExpression`. It needs to be replaced with the span for the `Call` argument list.
  return {
    ...res,
    applicableSpan: {
      start: expr.argumentSpan.start,
      length: expr.argumentSpan.end - expr.argumentSpan.start,
    },
  };
}
