/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  AST,
  ASTWithSource,
  getLetDeclarationBindings,
  TmplAstLetDeclaration,
  TmplAstLetIdentifierBinding,
  TmplAstNode,
} from '@angular/compiler';
import {ErrorCode} from '../../error_code.js';
import type {Diagnostic} from '../../diagnostic.js';
import type {TcbTargetInput} from '../../tcb.js';
import {
  formatExtendedError,
  TemplateCheckFactory,
  TemplateCheckWithVisitor,
  TemplateContext,
} from '../api.js';

interface ClassAnalysis {
  allLetDeclarations: Set<TmplAstLetIdentifierBinding>;
  usedLetDeclarations: Set<TmplAstLetIdentifierBinding>;
}

/**
 * Ensures that all `@let` declarations in a template are used.
 *
 * Mirrors `UnusedLetDeclarationCheck` in
 * `ngtsc/typecheck/extended/checks/unused_let_declaration/index.ts`.
 */
class UnusedLetDeclarationCheck extends TemplateCheckWithVisitor<ErrorCode.UNUSED_LET_DECLARATION> {
  override code = ErrorCode.UNUSED_LET_DECLARATION as const;
  private analysis = new Map<TcbTargetInput, ClassAnalysis>();

  override run(
    ctx: TemplateContext<ErrorCode.UNUSED_LET_DECLARATION>,
    component: TcbTargetInput,
    template: TmplAstNode[],
  ): Diagnostic[] {
    super.run(ctx, component, template);

    const diagnostics: Diagnostic[] = [];
    const {allLetDeclarations, usedLetDeclarations} = this.getAnalysis(component);

    for (const binding of allLetDeclarations) {
      if (!usedLetDeclarations.has(binding)) {
        diagnostics.push(
          ctx.makeTemplateDiagnostic(
            binding.sourceSpan,
            formatExtendedError(
              ErrorCode.UNUSED_LET_DECLARATION,
              `@let ${binding.name} is declared but its value is never read.`,
            ),
          ),
        );
      }
    }

    this.analysis.clear();
    return diagnostics;
  }

  override visitNode(
    ctx: TemplateContext<ErrorCode.UNUSED_LET_DECLARATION>,
    component: TcbTargetInput,
    node: TmplAstNode | AST,
  ): Diagnostic[] {
    if (node instanceof TmplAstLetDeclaration) {
      const all = this.getAnalysis(component).allLetDeclarations;
      for (const binding of getLetDeclarationBindings(node)) {
        all.add(binding);
      }
    } else if (node instanceof AST) {
      const unwrappedNode = node instanceof ASTWithSource ? node.ast : node;
      const target = ctx.boundTarget.getExpressionTarget(unwrappedNode);

      if (target instanceof TmplAstLetIdentifierBinding) {
        this.getAnalysis(component).usedLetDeclarations.add(target);
      }
    }

    return [];
  }

  private getAnalysis(component: TcbTargetInput): ClassAnalysis {
    if (!this.analysis.has(component)) {
      this.analysis.set(component, {
        allLetDeclarations: new Set(),
        usedLetDeclarations: new Set(),
      });
    }
    return this.analysis.get(component)!;
  }
}

export const factory: TemplateCheckFactory<
  ErrorCode.UNUSED_LET_DECLARATION,
  'unusedLetDeclaration'
> = {
  code: ErrorCode.UNUSED_LET_DECLARATION,
  name: 'unusedLetDeclaration',
  create: () => new UnusedLetDeclarationCheck(),
};
