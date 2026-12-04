/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  ExpressionIdentifier,
  hasExpressionIdentifier,
} from '@angular/compiler-cli/private/hybrid_analysis';
import ts from 'typescript';

import {TextSpan} from './template_utils';

/**
 * Return the node that most tightly encompasses the specified `position`.
 * @param node The starting node to start the top-down search.
 * @param position The target position within the `node`.
 */
export function findTightestNode(node: ts.Node, position: number): ts.Node | undefined {
  if (node.getStart() <= position && position < node.getEnd()) {
    return node.forEachChild((c) => findTightestNode(c, position)) ?? node;
  }
  return undefined;
}

/**
 * Walks up the AST from `startNode` to find the nearest enclosing `ts.ClassDeclaration`.
 */
export function getParentClassDeclaration(startNode: ts.Node): ts.ClassDeclaration | undefined {
  let curr: ts.Node | undefined = startNode;
  while (curr !== undefined) {
    if (ts.isClassDeclaration(curr)) {
      return curr;
    }
    curr = curr.parent;
  }
  return undefined;
}

export interface UnwrappedTcbSpanTarget {
  /** The resolved TCB AST node (redirected from a variable type assertion to the variable name if applicable). */
  node: ts.Node;
  /** Span of the resolved node in the TCB source file. */
  span: TextSpan;
  /** Whether the target was unwrapped from a `VARIABLE_AS_EXPRESSION` type assertion. */
  wasUnwrapped: boolean;
}

/**
 * Resolves a TCB offset for template reference/rename mapping:
 * - Filters out synthetic `$event` parameters (`ExpressionIdentifier.EVENT_PARAMETER`), returning `null`.
 * - Redirects variable type assertions (`var _t1 = null! as i1.DirA`, marked with
 *   `ExpressionIdentifier.VARIABLE_AS_EXPRESSION`) back to the variable declaration's name (`_t1`).
 */
export function unwrapTcbSpanTarget(
  sf: ts.SourceFile,
  startOffset: number,
): UnwrappedTcbSpanTarget | null {
  const tcbNode = findTightestNode(sf, startOffset);
  if (
    tcbNode === undefined ||
    hasExpressionIdentifier(sf, tcbNode, ExpressionIdentifier.EVENT_PARAMETER)
  ) {
    return null;
  }

  if (hasExpressionIdentifier(sf, tcbNode, ExpressionIdentifier.VARIABLE_AS_EXPRESSION)) {
    let curr: ts.Node | undefined = tcbNode;
    while (curr !== undefined && !ts.isVariableDeclaration(curr)) {
      curr = curr.parent;
    }
    if (curr !== undefined && ts.isVariableDeclaration(curr)) {
      const nameNode = curr.name;
      const start = nameNode.getStart(sf);
      return {
        node: nameNode,
        span: {start, length: nameNode.getEnd() - start},
        wasUnwrapped: true,
      };
    }
  }

  const start = tcbNode.getStart(sf);
  return {
    node: tcbNode,
    span: {start, length: tcbNode.getEnd() - start},
    wasUnwrapped: false,
  };
}
