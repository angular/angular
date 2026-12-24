/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import ts from 'typescript';

/**
 * Whether the given binary operator indicates a write operation,
 * i.e. is an assignment operator (`=`, `+=`, `??=`, etc.).
 *
 * Useful for figuring out whether an expression assigns to
 * something or not.
 */
function isWriteBinaryOperator(kind: ts.BinaryOperator): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

/**
 * Whether the given expression is written to by its parent, either through
 * an assignment (`x = 1`, `x += 1`, etc.) or an update (`x++`, `--x`, etc.).
 *
 * Wrappers that preserve the assignment target are skipped, e.g. `x!++` or `(x as any) = 1`.
 */
export function isWrittenTo(node: ts.Node): boolean {
  while (
    ts.isParenthesizedExpression(node.parent) ||
    ts.isAsExpression(node.parent) ||
    ts.isNonNullExpression(node.parent) ||
    ts.isSatisfiesExpression(node.parent)
  ) {
    node = node.parent;
  }

  const parent = node.parent;

  if (ts.isBinaryExpression(parent)) {
    return parent.left === node && isWriteBinaryOperator(parent.operatorToken.kind);
  }

  return (
    (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
    (parent.operator === ts.SyntaxKind.PlusPlusToken ||
      parent.operator === ts.SyntaxKind.MinusMinusToken)
  );
}
