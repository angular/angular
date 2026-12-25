/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as o from '../../../../output/output_ast';
import * as ir from '../../ir';
import {CompilationJob} from '../compilation';

/**
 * Removes any `storeLet` calls that aren't referenced outside of the current view.
 */
export function optimizeStoreLet(job: CompilationJob): void {
  const letUsedExternally = new Set<ir.XrefId>();
  const keepDeclareLet = new Set<ir.XrefId>();
  const declareLetOps = new Map<ir.XrefId, ir.DeclareLetOp>();
  const destructuredLetTargets = new Set<ir.XrefId>();

  // Since `@let` declarations can be referenced in child views, both in
  // the creation block (via listeners) and in the update block, we have
  // to look through all the ops to find the references.
  for (const unit of job.units) {
    for (const op of unit.ops()) {
      // Take advantage that we're already looking through all the ops and track some more info.
      if (op.kind === ir.OpKind.DeclareLet) {
        declareLetOps.set(op.xref, op);
      } else if (op.kind === ir.OpKind.DestructureVariable) {
        // Keep the anchor `declareLet` if the initializer uses pipes, because pipes can use DI
        // which requires the TNode created by `declareLet`.
        if (hasPipe(op.initializer)) {
          keepDeclareLet.add(op.target);
        }
        for (const leaf of ir.getDestructuringLeaves(op.pattern)) {
          destructuredLetTargets.add(leaf.target);
        }
      }

      ir.visitExpressionsInOp(op, (expr) => {
        if (expr instanceof ir.ContextLetReferenceExpr) {
          letUsedExternally.add(expr.target);
          keepDeclareLet.add(expr.target);
        } else if (expr instanceof ir.StoreLetExpr && hasPipe(expr)) {
          keepDeclareLet.add(expr.target);
        }
      });
    }
  }

  for (const [xref, declareOp] of declareLetOps) {
    if (!keepDeclareLet.has(xref)) {
      ir.OpList.remove<ir.CreateOp>(declareOp);
    }
  }

  for (const unit of job.units) {
    for (const op of unit.update) {
      if (op.kind === ir.OpKind.DestructureVariable) {
        // If any binding in this destructuring is stored via `storeLet`, advance to the first
        // stored binding's slot *before* evaluating the initializer so preceding directives'
        // lifecycle hooks (e.g. `ngOnChanges`) have run, matching regular `@let` evaluation order.
        const firstStoredLeaf = ir
          .getDestructuringLeaves(op.pattern)
          .find((leaf) => letUsedExternally.has(leaf.target));
        if (firstStoredLeaf !== undefined) {
          ir.OpList.replace<ir.UpdateOp>(
            op,
            ir.createDestructureVariableOp(
              firstStoredLeaf.target,
              op.pattern,
              op.initializer,
              op.sourceSpan,
              /* dependsOnSlotContext */ true,
            ),
          );
        }
        continue;
      }

      if (
        op.kind === ir.OpKind.Statement &&
        op.statement instanceof o.ExpressionStatement &&
        op.statement.expr instanceof ir.StoreLetExpr &&
        destructuredLetTargets.has(op.statement.expr.target) &&
        !letUsedExternally.has(op.statement.expr.target)
      ) {
        ir.OpList.remove<ir.UpdateOp>(op);
        continue;
      }

      ir.transformExpressionsInOp(
        op,
        (expr) => {
          // If a @let isn't used in other views, we don't have to store its value.
          if (expr instanceof ir.StoreLetExpr && !letUsedExternally.has(expr.target)) {
            return expr.value;
          }
          return expr;
        },
        ir.VisitorContextFlag.None,
      );
    }
  }
}

/** Determines if an expression contains a pipe. */
function hasPipe(root: o.Expression): boolean {
  let result = false;

  ir.transformExpressionsInExpression(
    root,
    (expr) => {
      if (expr instanceof ir.PipeBindingExpr || expr instanceof ir.PipeBindingVariadicExpr) {
        result = true;
      }
      return expr;
    },
    ir.VisitorContextFlag.None,
  );

  return result;
}
