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
  Binary,
  BindingPipe,
  CombinedRecursiveAstVisitor,
  isNgTemplate,
  MatchSource,
  ParseSourceSpan,
  PropertyRead,
  SafePropertyRead,
  TmplAstBoundAttribute,
  TmplAstBoundEvent,
  TmplAstElement,
  TmplAstNode,
  TmplAstTemplate,
  TmplAstTextAttribute,
  Unary,
  unwrapWriteTarget,
} from '@angular/compiler';
import ts from 'typescript';

import {DiagnosticCategoryLabel} from '../../../../core/api';
import {ErrorCode, ExtendedTemplateDiagnosticName} from '../../../../diagnostics';
import {NgTemplateDiagnostic, SymbolKind} from '../../../api';
import {formatExtendedError, TemplateCheck, TemplateCheckFactory, TemplateContext} from '../../api';

type AccessKind = 'read' | 'write';

interface DeprecationInfo {
  symbol: ts.Symbol;
  message: string;
}

/**
 * Reports usages of `@deprecated` symbols in component templates, including deprecated
 * components, directives, inputs, outputs, models, pipes, properties, and methods.
 */
class DeprecatedSymbolInTemplateCheck implements TemplateCheck<ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE> {
  readonly code = ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE as const;

  run(
    ctx: TemplateContext<ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE>,
    component: ts.ClassDeclaration,
    template: TmplAstNode[],
  ): NgTemplateDiagnostic<ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE>[] {
    const visitor = new DeprecatedSymbolVisitor(ctx, component);
    return visitor.getDiagnostics(template);
  }
}

class DeprecatedSymbolVisitor extends CombinedRecursiveAstVisitor {
  private readonly diagnostics: NgTemplateDiagnostic<ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE>[] =
    [];
  private readonly seen = new Set<string>();
  private readonly symbolIds = new WeakMap<ts.Symbol, number>();
  private readonly pureWriteTargets = new WeakSet<AST>();
  private nextSymbolId = 1;

  constructor(
    private readonly ctx: TemplateContext<ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE>,
    private readonly component: ts.ClassDeclaration,
  ) {
    super();
  }

  getDiagnostics(
    template: TmplAstNode[],
  ): NgTemplateDiagnostic<ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE>[] {
    this.visitAllTemplateNodes(template);
    return this.diagnostics;
  }

  override visit(node: AST | TmplAstNode): void {
    this.checkNode(node);
    super.visit(node);
  }

  override visitTemplate(template: TmplAstTemplate): void {
    const isInlineTemplate = template.tagName && isNgTemplate(template.tagName);
    this.visitAllTemplateNodes(template.attributes);

    if (isInlineTemplate) {
      // Only visit inputs/outputs for explicit `<ng-template>` nodes; microsyntax templates
      // transfer them onto the inner element, where they are checked.
      this.visitAllTemplateNodes(template.inputs);
      this.visitAllTemplateNodes(template.outputs);
    }

    // `templateAttrs` aren't transferred over to the inner element so always visit them.
    this.visitAllTemplateNodes(template.templateAttrs);

    this.visitAllTemplateNodes(template.variables);
    this.visitAllTemplateNodes(template.references);
    this.visitAllTemplateNodes(template.children);
  }

  private checkNode(node: TmplAstNode | AST): void {
    if (node instanceof TmplAstElement || node instanceof TmplAstTemplate) {
      this.checkElementOrTemplate(node);
    } else if (node instanceof TmplAstBoundAttribute || node instanceof TmplAstTextAttribute) {
      this.checkInputBinding(node);
    } else if (node instanceof TmplAstBoundEvent) {
      this.checkOutputBinding(node);
    } else if (node instanceof BindingPipe) {
      this.checkPipe(node);
    } else if (node instanceof Unary) {
      if (Unary.isUpdateOperation(node.operator)) {
        const target = unwrapWriteTarget(node.expr);
        if (target instanceof PropertyRead) {
          this.checkExpressionAccess(target, 'write');
        }
      }
    } else if (node instanceof Binary) {
      if (Binary.isAssignmentOperation(node.operation)) {
        const target = unwrapWriteTarget(node.left);
        if (target instanceof PropertyRead) {
          if (node.operation === '=') {
            this.pureWriteTargets.add(target);
          }
          this.checkExpressionAccess(target, 'write');
        }
      }
    } else if (node instanceof PropertyRead || node instanceof SafePropertyRead) {
      if (!this.pureWriteTargets.has(node)) {
        this.checkExpressionAccess(node, 'read');
      }
    }
  }

  private checkElementOrTemplate(node: TmplAstElement | TmplAstTemplate): void {
    const directives = this.ctx.templateTypeChecker.getDirectivesOfNode(this.component, node);
    if (directives === null || directives.length === 0) {
      return;
    }

    const span = node.startSourceSpan ?? node.sourceSpan;
    for (const dir of directives) {
      // Do not flag internal host directives applied by a non-deprecated component/directive.
      if (dir.matchSource !== MatchSource.Selector) {
        continue;
      }

      const nameNode = dir.ref.node.name ?? dir.ref.node;
      const tsSymbol = this.ctx.typeChecker.getSymbolAtLocation(nameNode);
      if (tsSymbol === undefined) {
        continue;
      }

      const deprecation = getDeprecationInfo(tsSymbol, this.ctx.typeChecker);
      if (deprecation === null) {
        continue;
      }

      const kind = dir.isComponent ? 'component' : 'directive';
      this.emit(deprecation, span, `The ${kind} '${dir.name}'`);
    }
  }

  private checkInputBinding(node: TmplAstBoundAttribute | TmplAstTextAttribute): void {
    const symbol = this.ctx.templateTypeChecker.getSymbolOfNode(node, this.component);
    if (symbol?.kind !== SymbolKind.Input) {
      return;
    }

    const span = node.keySpan ?? node.sourceSpan;
    for (const binding of symbol.bindings) {
      const tsSymbol = this.ctx.templateTypeChecker.getTsSymbolOfSymbol(binding);
      if (tsSymbol === null) {
        continue;
      }

      const deprecation = getDeprecationInfo(tsSymbol, this.ctx.typeChecker, 'write');
      if (deprecation === null) {
        continue;
      }

      const subject =
        binding.target.kind === SymbolKind.Directive
          ? `The input '${node.name}' of ${binding.target.isComponent ? 'component' : 'directive'} '${binding.target.ref.name}'`
          : `The property '${node.name}'`;
      this.emit(deprecation, span, subject);
    }
  }

  private checkOutputBinding(node: TmplAstBoundEvent): void {
    const symbol = this.ctx.templateTypeChecker.getSymbolOfNode(node, this.component);
    if (symbol?.kind !== SymbolKind.Output) {
      return;
    }

    const span = node.keySpan ?? node.sourceSpan;
    for (const binding of symbol.bindings) {
      const tsSymbol = this.ctx.templateTypeChecker.getTsSymbolOfSymbol(binding);
      if (tsSymbol === null) {
        continue;
      }

      const deprecation = getDeprecationInfo(tsSymbol, this.ctx.typeChecker);
      if (deprecation === null) {
        continue;
      }

      const subject =
        binding.target.kind === SymbolKind.Directive
          ? `The output '${node.name}' of ${binding.target.isComponent ? 'component' : 'directive'} '${binding.target.ref.name}'`
          : `The output '${node.name}'`;
      this.emit(deprecation, span, subject);
    }
  }

  private checkPipe(node: BindingPipe): void {
    const symbol = this.ctx.templateTypeChecker.getSymbolOfNode(node, this.component);
    if (symbol?.kind !== SymbolKind.Pipe) {
      return;
    }

    const classTsSymbol = this.ctx.templateTypeChecker.getTsSymbolOfSymbol(symbol.classSymbol);
    let deprecation =
      classTsSymbol !== null ? getDeprecationInfo(classTsSymbol, this.ctx.typeChecker) : null;

    if (deprecation === null) {
      const transformTsSymbol = this.ctx.templateTypeChecker.getTsSymbolOfSymbol(symbol);
      deprecation =
        transformTsSymbol !== null
          ? getDeprecationInfo(transformTsSymbol, this.ctx.typeChecker)
          : null;
    }

    if (deprecation !== null) {
      this.emit(deprecation, node.nameSpan, `The pipe '${node.name}'`);
    }
  }

  private checkExpressionAccess(
    node: PropertyRead | SafePropertyRead,
    accessKind: AccessKind,
  ): void {
    const symbol = this.ctx.templateTypeChecker.getSymbolOfNode(node, this.component);
    if (symbol?.kind !== SymbolKind.Expression) {
      return;
    }

    const tsSymbol = this.ctx.templateTypeChecker.getTsSymbolOfSymbol(symbol);
    if (tsSymbol === null) {
      return;
    }

    const deprecation = getDeprecationInfo(tsSymbol, this.ctx.typeChecker, accessKind);
    if (deprecation === null) {
      return;
    }

    const subject = isMethodSymbol(deprecation.symbol)
      ? `The method '${node.name}'`
      : `The property '${node.name}'`;
    this.emit(deprecation, node.nameSpan, subject);
  }

  private emit(
    deprecation: DeprecationInfo,
    span: ParseSourceSpan | AbsoluteSourceSpan,
    subject: string,
  ): void {
    const start = span instanceof ParseSourceSpan ? span.start.offset : span.start;
    const end = span instanceof ParseSourceSpan ? span.end.offset : span.end;
    const dedupeKey = `${this.getSymbolId(deprecation.symbol)}:${start}:${end}`;
    if (this.seen.has(dedupeKey)) {
      return;
    }
    this.seen.add(dedupeKey);

    this.diagnostics.push(
      this.ctx.makeTemplateDiagnostic(span, formatDeprecatedMessage(subject, deprecation.message)),
    );
  }

  private getSymbolId(symbol: ts.Symbol): number {
    let id = this.symbolIds.get(symbol);
    if (id === undefined) {
      id = this.nextSymbolId++;
      this.symbolIds.set(symbol, id);
    }
    return id;
  }
}

function getDeprecationInfo(
  symbol: ts.Symbol,
  typeChecker: ts.TypeChecker,
  accessKind?: AccessKind,
): DeprecationInfo | null {
  const direct = getDirectDeprecationInfo(symbol, typeChecker, accessKind);
  if (direct !== null) {
    return direct;
  }

  if ((symbol.flags & ts.SymbolFlags.Alias) !== 0) {
    const aliased = typeChecker.getAliasedSymbol(symbol);
    if (aliased !== symbol) {
      return getDirectDeprecationInfo(aliased, typeChecker, accessKind);
    }
  }

  return null;
}

function getDirectDeprecationInfo(
  symbol: ts.Symbol,
  typeChecker: ts.TypeChecker,
  accessKind?: AccessKind,
): DeprecationInfo | null {
  const declarations = symbol.getDeclarations();
  if (declarations !== undefined && accessKind !== undefined) {
    const getter = declarations.find(ts.isGetAccessorDeclaration);
    const setter = declarations.find(ts.isSetAccessorDeclaration);
    if (getter !== undefined && setter !== undefined) {
      const accessor = accessKind === 'read' ? getter : setter;
      const tag = ts.getJSDocDeprecatedTag(accessor);
      if (tag === undefined) {
        return null;
      }
      return {
        symbol,
        message: ts.getTextOfJSDocComment(tag.comment)?.trim() ?? '',
      };
    }
  }

  const deprecatedTag = symbol.getJsDocTags(typeChecker).find((tag) => tag.name === 'deprecated');
  if (deprecatedTag === undefined) {
    return null;
  }

  return {
    symbol,
    message: ts.displayPartsToString(deprecatedTag.text).trim(),
  };
}

function isMethodSymbol(symbol: ts.Symbol): boolean {
  const declarations = symbol.getDeclarations();
  if (declarations === undefined) {
    return false;
  }
  return declarations.some(
    (decl) =>
      ts.isMethodDeclaration(decl) || ts.isMethodSignature(decl) || ts.isFunctionDeclaration(decl),
  );
}

function formatDeprecatedMessage(subject: string, reason: string): string {
  const message =
    reason.length > 0 ? `${subject} is deprecated: ${reason}` : `${subject} is deprecated.`;
  return formatExtendedError(ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE, message);
}

export const factory: TemplateCheckFactory<
  ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE,
  ExtendedTemplateDiagnosticName.DEPRECATED_SYMBOL_IN_TEMPLATE
> = {
  code: ErrorCode.DEPRECATED_SYMBOL_IN_TEMPLATE,
  name: ExtendedTemplateDiagnosticName.DEPRECATED_SYMBOL_IN_TEMPLATE,
  defaultCategory: DiagnosticCategoryLabel.Suppress,
  create: () => new DeprecatedSymbolInTemplateCheck(),
};
