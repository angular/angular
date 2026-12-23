/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  AbsoluteSourceSpan,
  AST,
  CombinedRecursiveAstVisitor,
  isNgTemplate,
  KeyedRead,
  NonNullAssert,
  ParenthesizedExpression,
  ParseSourceSpan,
  SafeCall,
  SafeKeyedRead,
  SafePropertyRead,
  TmplAstNode,
  TmplAstTemplate,
} from '@angular/compiler';
import ts from 'typescript';

import {DiagnosticCategoryLabel, NgCompilerOptions} from '../../../core/api';
import {ErrorCode, ExtendedTemplateDiagnosticName} from '../../../diagnostics';
import {NgTemplateDiagnostic, TemplateTypeChecker} from '../../api';

/**
 * A Template Check receives information about the template it's checking and returns
 * information about the diagnostics to be generated.
 */
export interface TemplateCheck<Code extends ErrorCode> {
  /** Unique template check code, used for configuration and searching the error. */
  code: Code;

  /** Runs check and returns information about the diagnostics to be generated. */
  run(
    ctx: TemplateContext<Code>,
    component: ts.ClassDeclaration,
    template: TmplAstNode[],
  ): NgTemplateDiagnostic<Code>[];
}

/**
 * The TemplateContext provided to a Template Check to get diagnostic information.
 */
export interface TemplateContext<Code extends ErrorCode> {
  /** Interface that provides information about template nodes. */
  templateTypeChecker: TemplateTypeChecker;

  /**
   * TypeScript interface that provides type information about symbols that appear
   * in the template (it is not to query types outside the Angular component).
   */
  typeChecker: ts.TypeChecker;

  /**
   * Creates a template diagnostic with the given information for the template being processed and
   * using the diagnostic category configured for the extended template diagnostic.
   *
   * @param relatedInformation Optional list of secondary related messages:
   *   - Omit `sourceFile` when `start` and `end` offsets are locations within the template itself.
   *   - Specify `sourceFile` only when referencing a separate file (e.g. directive class declaration).
   */
  makeTemplateDiagnostic(
    sourceSpan: ParseSourceSpan | AbsoluteSourceSpan,
    message: string,
    relatedInformation?: {
      text: string;
      start: number;
      end: number;
      sourceFile?: ts.SourceFile;
    }[],
  ): NgTemplateDiagnostic<Code>;
}

/**
 * A factory which creates a template check for a particular code and name. This binds the two
 * together and associates them with a specific `TemplateCheck`.
 */
export interface TemplateCheckFactory<
  Code extends ErrorCode,
  Name extends ExtendedTemplateDiagnosticName,
> {
  code: Code;
  name: Name;
  /**
   * Default diagnostic category used when not explicitly configured in
   * `extendedDiagnostics.checks[name]`. When omitted, falls back to
   * `extendedDiagnostics.defaultCategory`, and then `DiagnosticCategoryLabel.Warning`.
   */
  defaultCategory?: DiagnosticCategoryLabel;
  create(options: NgCompilerOptions): TemplateCheck<Code> | null;
}

/**
 * This abstract class provides a base implementation for the run method.
 */
export abstract class TemplateCheckWithVisitor<
  Code extends ErrorCode,
> implements TemplateCheck<Code> {
  abstract code: Code;

  /**
   * Base implementation for run function, visits all nodes in template and calls
   * `visitNode()` for each one.
   */
  run(
    ctx: TemplateContext<Code>,
    component: ts.ClassDeclaration,
    template: TmplAstNode[],
  ): NgTemplateDiagnostic<Code>[] {
    const visitor = new TemplateVisitor<Code>(ctx, component, this);
    return visitor.getDiagnostics(template);
  }

  /**
   * Visit a TmplAstNode or AST node of the template. Authors should override this
   * method to implement the check and return diagnostics.
   */
  abstract visitNode(
    ctx: TemplateContext<Code>,
    component: ts.ClassDeclaration,
    node: TmplAstNode | AST,
  ): NgTemplateDiagnostic<Code>[];
}

/**
 * Visits all nodes in a template (TmplAstNode and AST) and calls `visitNode` for each one.
 */
class TemplateVisitor<Code extends ErrorCode> extends CombinedRecursiveAstVisitor {
  diagnostics: NgTemplateDiagnostic<Code>[] = [];

  constructor(
    private readonly ctx: TemplateContext<Code>,
    private readonly component: ts.ClassDeclaration,
    private readonly check: TemplateCheckWithVisitor<Code>,
  ) {
    super();
  }

  override visit(node: AST | TmplAstNode) {
    this.diagnostics.push(...this.check.visitNode(this.ctx, this.component, node));
    super.visit(node);
  }

  override visitTemplate(template: TmplAstTemplate) {
    const isInlineTemplate = template.tagName && isNgTemplate(template.tagName);
    this.visitAllTemplateNodes(template.attributes);

    if (isInlineTemplate) {
      // Only visit input/outputs if this isn't an inline template node generated for a structural
      // directive (like `<div *ngIf></div>`). These nodes would be visited when the underlying
      // element of an inline template node is processed.
      this.visitAllTemplateNodes(template.inputs);
      this.visitAllTemplateNodes(template.outputs);
    }

    // `templateAttrs` aren't transferred over to the inner element so we always have to visit them.
    this.visitAllTemplateNodes(template.templateAttrs);

    this.visitAllTemplateNodes(template.variables);
    this.visitAllTemplateNodes(template.references);
    this.visitAllTemplateNodes(template.children);
  }

  getDiagnostics(template: TmplAstNode[]): NgTemplateDiagnostic<Code>[] {
    this.diagnostics = [];
    this.visitAllTemplateNodes(template);
    return this.diagnostics;
  }
}

/**
 * Checks if the given AST node originates from a KeyedRead (indexed access)
 * by unwrapping parentheses, non-null assertions, and traversing the receivers
 * of safe navigation operations (?. property access, ?.[] keyed access, ?.() calls).
 */
export function isAccessFromUncheckedIndex(node: AST): boolean {
  if (node instanceof KeyedRead) {
    return true;
  } else if (
    node instanceof SafePropertyRead ||
    node instanceof SafeKeyedRead ||
    node instanceof SafeCall
  ) {
    return isAccessFromUncheckedIndex(node.receiver);
  } else if (node instanceof ParenthesizedExpression || node instanceof NonNullAssert) {
    return isAccessFromUncheckedIndex(node.expression);
  }
  return false;
}
