/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Call, SafeCall} from '@angular/compiler';
import {SymbolKind} from '@angular/compiler-cli/private/hybrid_analysis';
import ts from 'typescript';

import {findTightestNode} from './tcb_utils';
import {TargetNodeKind, TemplateTarget} from './template_target';

export interface SignatureHelpSymbol {
  kind: SymbolKind;
  tcbLocation?: {positionInFile: number};
}

export interface SignatureHelpTarget {
  shimPosition: number;
  callExpr: Call | SafeCall;
}

/**
 * Resolves the TCB shim position and enclosing template `Call | SafeCall` AST node for signature
 * help at a template target.
 */
export function resolveSignatureHelpTarget(
  target: TemplateTarget,
  symbol: SignatureHelpSymbol | null,
  tcbSf: ts.SourceFile | undefined,
): SignatureHelpTarget | null {
  if (symbol === null || symbol.kind !== SymbolKind.Expression || !symbol.tcbLocation) {
    return null;
  }

  switch (target.context.kind) {
    case TargetNodeKind.RawExpression: {
      // For normal expressions, use the primary TCB position of the expression and walk up the
      // parents to find the enclosing `Call` or `SafeCall`.
      let callExpr: Call | SafeCall | null = null;
      const parents = target.context.parents;
      for (let i = parents.length - 1; i >= 0; i--) {
        const parent = parents[i];
        if (parent instanceof Call || parent instanceof SafeCall) {
          callExpr = parent;
          break;
        }
      }

      if (callExpr === null) {
        return null;
      }

      return {
        shimPosition: symbol.tcbLocation.positionInFile,
        callExpr,
      };
    }
    case TargetNodeKind.CallExpressionInArgContext: {
      // The `Symbol` points to a `Call` expression in the TCB (where it will be represented as a
      // `ts.CallExpression`) *and* the template position was within the argument list of the method
      // call (e.g. `foo(|)`). Locate the `ts.CallExpression` in the TCB and return the start of its
      // argument list so TypeScript produces signature help for the call.
      if (tcbSf === undefined) {
        return null;
      }

      let shimNode: ts.Node | null =
        findTightestNode(tcbSf, symbol.tcbLocation.positionInFile) ?? null;

      while (shimNode !== null) {
        if (ts.isCallExpression(shimNode)) {
          break;
        }
        shimNode = shimNode.parent ?? null;
      }

      if (shimNode === null || !ts.isCallExpression(shimNode)) {
        return null;
      }

      return {
        shimPosition: shimNode.arguments.pos,
        callExpr: target.context.node,
      };
    }
    default:
      return null;
  }
}
