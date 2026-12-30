/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as o from '../../../../output/output_ast';
import * as ir from '../../ir';
import type {CompilationJob} from '../compilation';

/**
 * In most cases we can drop user added parentheses from expressions. However, in some cases
 * parentheses are needed for the expression to be considered valid JavaScript or for Typescript to
 * generate the correct output. This phases strips all parentheses except in the following
 * siturations where they are required:
 *
 * 1. Unary operators in the base of an exponentiation expression. For example, `-2 ** 3` is not
 *    valid JavaScript, but `(-2) ** 3` is.
 *
 * 2. When mixing nullish coalescing (`??`) and logical and/or operators (`&&`, `||`), we need
 *    parentheses. For example, `a ?? b && c` is not valid JavaScript, but `a ?? (b && c)` is.
 *    Note: Because of the outcome of https://github.com/microsoft/TypeScript/issues/62307
 *    We need (for now) to keep parentheses around the `??` operator when it is used with and/or operators.
 *    For example, `a ?? b && c` is not valid JavaScript, but `(a ?? b) && c` is.
 *
 * 3. Ternary expression used as an operand for nullish coalescing. Typescript generates incorrect
 *    code if the parentheses are missing. For example when `(a ? b : c) ?? d` is translated to
 *    typescript AST, the parentheses node is removed, and then the remaining AST is printed, it
 *    incorrectly prints `a ? b : c ?? d`. This is different from how it handles the same situation
 *    with `||` and `&&` where it prints the parentheses even if they are not present in the AST.
 *    Note: We may be able to remove this case if Typescript resolves the following issue:
 *    https://github.com/microsoft/TypeScript/issues/61369
 *
 * 4. Expressions that bind less tightly than the expression containing them. For example,
 *    `(!a).b`, `(typeof a) ** 2` or `(1).toString()`. While TypeScript's printer re-inserts these
 *    parentheses when printing its own AST, the output AST may also be printed directly (e.g. in
 *    JIT mode) where removing them would change the semantics of the expression.
 */
export function stripNonrequiredParentheses(job: CompilationJob): void {
  // Check which parentheses are required.
  const requiredParens = new Set<o.ParenthesizedExpr>();
  for (const unit of job.units) {
    for (const op of unit.ops()) {
      ir.visitExpressionsInOp(op, (expr) => {
        if (expr instanceof o.BinaryOperatorExpr) {
          checkArrowFunctionOperandParens(expr, requiredParens);

          switch (expr.operator) {
            case o.BinaryOperator.Exponentiation:
              checkExponentiationParens(expr, requiredParens);
              break;
            case o.BinaryOperator.NullishCoalesce:
              checkNullishCoalescingParens(expr, requiredParens);
              break;
            // these 2 cases can be dropped if the regression introduced in 5.9.2 is fixed
            // see https://github.com/microsoft/TypeScript/issues/62307
            case o.BinaryOperator.And:
            case o.BinaryOperator.Or:
              checkAndOrParens(expr, requiredParens);
          }
        } else if (expr instanceof o.ReadPropExpr || expr instanceof o.ReadKeyExpr) {
          checkTargetParens(expr.receiver, requiredParens);
        } else if (expr instanceof o.InvokeFunctionExpr) {
          checkTargetParens(expr.fn, requiredParens);
        } else if (expr instanceof o.TaggedTemplateLiteralExpr) {
          checkTargetParens(expr.tag, requiredParens);
        }
      });
    }
  }

  // Remove any non-required parentheses.
  for (const unit of job.units) {
    for (const op of unit.ops()) {
      ir.transformExpressionsInOp(
        op,
        (expr) => {
          if (expr instanceof o.ParenthesizedExpr) {
            return requiredParens.has(expr) ? expr : expr.expr;
          }
          return expr;
        },
        ir.VisitorContextFlag.None,
      );
    }
  }
}

function checkExponentiationParens(
  expr: o.BinaryOperatorExpr,
  requiredParens: Set<o.ParenthesizedExpr>,
) {
  const lhs = getInnermostParen(expr.lhs);
  if (lhs !== null && (lhs.expr instanceof o.UnaryOperatorExpr || isUnaryLikeExpr(lhs.expr))) {
    requiredParens.add(lhs);
  }
}

function checkNullishCoalescingParens(
  expr: o.BinaryOperatorExpr,
  requiredParens: Set<o.ParenthesizedExpr>,
) {
  const lhs = getInnermostParen(expr.lhs);
  if (lhs !== null && (isLogicalAndOr(lhs.expr) || lhs.expr instanceof o.ConditionalExpr)) {
    requiredParens.add(lhs);
  }
  const rhs = getInnermostParen(expr.rhs);
  if (rhs !== null && (isLogicalAndOr(rhs.expr) || rhs.expr instanceof o.ConditionalExpr)) {
    requiredParens.add(rhs);
  }
}

function checkAndOrParens(expr: o.BinaryOperatorExpr, requiredParens: Set<o.ParenthesizedExpr>) {
  const lhs = getInnermostParen(expr.lhs);
  if (
    lhs !== null &&
    lhs.expr instanceof o.BinaryOperatorExpr &&
    lhs.expr.operator === o.BinaryOperator.NullishCoalesce
  ) {
    requiredParens.add(lhs);
  }
}

function isLogicalAndOr(expr: o.Expression) {
  return (
    expr instanceof o.BinaryOperatorExpr &&
    (expr.operator === o.BinaryOperator.And || expr.operator === o.BinaryOperator.Or)
  );
}

function checkTargetParens(target: o.Expression, requiredParens: Set<o.ParenthesizedExpr>) {
  const paren = getInnermostParen(target);
  if (
    paren !== null &&
    (isUnaryLikeExpr(paren.expr) ||
      paren.expr instanceof o.ArrowFunctionExpr ||
      (paren.expr instanceof o.LiteralExpr && typeof paren.expr.value === 'number'))
  ) {
    requiredParens.add(paren);
  }
}

function checkArrowFunctionOperandParens(
  expr: o.BinaryOperatorExpr,
  requiredParens: Set<o.ParenthesizedExpr>,
) {
  const lhs = getInnermostParen(expr.lhs);
  if (lhs !== null && lhs.expr instanceof o.ArrowFunctionExpr) {
    requiredParens.add(lhs);
  }
  const rhs = !expr.isAssignment() ? getInnermostParen(expr.rhs) : null;
  if (rhs !== null && rhs.expr instanceof o.ArrowFunctionExpr) {
    requiredParens.add(rhs);
  }
}

function getInnermostParen(expr: o.Expression): o.ParenthesizedExpr | null {
  if (!(expr instanceof o.ParenthesizedExpr)) {
    return null;
  }
  let current: o.ParenthesizedExpr = expr;
  while (current.expr instanceof o.ParenthesizedExpr) {
    current = current.expr;
  }
  return current;
}

function isUnaryLikeExpr(expr: o.Expression): boolean {
  return expr instanceof o.NotExpr || expr instanceof o.TypeofExpr || expr instanceof o.VoidExpr;
}
