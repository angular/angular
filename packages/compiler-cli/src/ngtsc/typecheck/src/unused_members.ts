/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  AST,
  Binary,
  CombinedRecursiveAstVisitor,
  ImplicitReceiver,
  PropertyRead,
  ThisReceiver,
  TmplAstNode,
} from '@angular/compiler';
import ts from 'typescript';

/** Codes of the diagnostics that TypeScript reports for unused class members. */
const UNUSED_MEMBER_CODES: ReadonlySet<number> = new Set([
  6133, // '{0}' is declared but its value is never read.
  6138, // Property '{0}' is declared but its value is never read.
]);

/** A class member that TypeScript reports as unused. */
export interface UnusedMember {
  clazz: ts.ClassDeclaration;
  name: string;
}

/**
 * Finds the class member that a diagnostic from TypeScript's unused check is about.
 *
 * Returns `null` if the diagnostic is about anything else, such as an unused import, or about a
 * member which a template cannot read, such as `#member`.
 */
export function getUnusedMember(diagnostic: ts.Diagnostic): UnusedMember | null {
  const {code, file, start} = diagnostic;
  if (!UNUSED_MEMBER_CODES.has(code) || file === undefined || start === undefined) {
    return null;
  }

  const visit = (node: ts.Node): UnusedMember | undefined => {
    if (start < node.pos || start >= node.end) {
      return undefined;
    }
    if (
      (ts.isClassElement(node) || ts.isParameterPropertyDeclaration(node, node.parent)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name) &&
      node.name.getStart(file) === start
    ) {
      const clazz = ts.isParameter(node) ? node.parent.parent : node.parent;
      return ts.isClassDeclaration(clazz) ? {clazz, name: node.name.text} : undefined;
    }
    return ts.forEachChild(node, visit);
  };

  return ts.forEachChild(file, visit) ?? null;
}

/**
 * Determines whether any of the given template nodes reads a member of the class they belong to.
 *
 * @param isTemplateEntity Whether an expression refers to something declared in the template, such as
 *     a `@let` declaration, instead of a member of the class.
 */
export function isMemberRead(
  name: string,
  nodes: TmplAstNode[],
  isTemplateEntity: (expression: AST) => boolean,
): boolean {
  const visitor = new MemberReadVisitor(name, isTemplateEntity);
  for (const node of nodes) {
    visitor.visit(node);
  }
  return visitor.found;
}

class MemberReadVisitor extends CombinedRecursiveAstVisitor {
  found = false;

  constructor(
    private readonly name: string,
    private readonly isTemplateEntity: (expression: AST) => boolean,
  ) {
    super();
  }

  override visitPropertyRead(ast: PropertyRead, context: any): void {
    if (this.isMember(ast)) {
      this.found = true;
    }
    super.visitPropertyRead(ast, context);
  }

  override visitBinary(ast: Binary, context: any): void {
    // `member = value` only writes to the member.
    if (ast.operation === '=' && this.isMember(ast.left)) {
      this.visit(ast.right);
    } else {
      super.visitBinary(ast, context);
    }
  }

  private isMember(ast: AST): boolean {
    return (
      ast instanceof PropertyRead &&
      ast.name === this.name &&
      (ast.receiver instanceof ImplicitReceiver || ast.receiver instanceof ThisReceiver) &&
      !this.isTemplateEntity(ast)
    );
  }
}
