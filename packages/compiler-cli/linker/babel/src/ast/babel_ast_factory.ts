/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import type {DestructuringPattern} from '@angular/compiler';
import {types as t} from '@babel/core';

import {assert} from '../../../../linker';
import {
  AssignmentOperator,
  AstFactory,
  BinaryOperator,
  BuiltInType,
  LeadingComment,
  ObjectLiteralProperty,
  Parameter,
  SourceMapRange,
  TemplateLiteral,
  UnaryOperator,
  VariableDeclarationType,
} from '../../../../src/ngtsc/translator/src/api/ast_factory';

const VALID_JS_IDENTIFIER = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;

/**
 * A Babel flavored implementation of the AstFactory.
 */
export class BabelAstFactory implements AstFactory<
  t.Statement,
  t.Expression | t.SpreadElement,
  t.TSType
> {
  private readonly typesEnabled: boolean;

  constructor(
    /** The absolute path to the source file being compiled. */
    private sourcePath: string,
  ) {
    this.typesEnabled = sourcePath.endsWith('.ts') || sourcePath.endsWith('.mts');
  }

  attachComments(
    statement: t.Statement | t.Expression | t.SpreadElement | t.ObjectProperty,
    leadingComments: LeadingComment[],
  ): void {
    // We must process the comments in reverse because `t.addComment()` will add new ones in front.
    for (let i = leadingComments.length - 1; i >= 0; i--) {
      const comment = leadingComments[i];
      t.addComment(statement, 'leading', comment.toString(), !comment.multiline);
    }
  }

  createArrayLiteral: typeof t.arrayExpression = t.arrayExpression;

  createAssignment(
    target: t.Expression,
    operator: AssignmentOperator,
    value: t.Expression,
  ): t.Expression {
    assert(target, isLExpression, 'must be a left hand side expression');
    return t.assignmentExpression(operator, target, value);
  }

  createBinaryExpression(
    leftOperand: t.Expression,
    operator: BinaryOperator,
    rightOperand: t.Expression,
  ): t.Expression {
    switch (operator) {
      case '&&':
      case '||':
      case '??':
        return t.logicalExpression(operator, leftOperand, rightOperand);
      case '=':
      case '+=':
      case '-=':
      case '*=':
      case '/=':
      case '%=':
      case '**=':
      case '&&=':
      case '||=':
      case '??=':
      case '|=':
      case '&=':
      case '>>=':
      case '>>>=':
      case '<<=':
      case '^=':
        throw new Error(`Unexpected assignment operator ${operator}`);
      default:
        return t.binaryExpression(operator, leftOperand, rightOperand);
    }
  }

  createBlock: typeof t.blockStatement = t.blockStatement;

  createCallChain(
    callee: t.Expression,
    args: (t.Expression | t.SpreadElement)[],
    pure: boolean,
    isOptional: boolean,
  ): t.Expression {
    const call = t.optionalCallExpression(callee, args, /* optional */ isOptional);
    if (pure) {
      t.addComment(call, 'leading', ' @__PURE__ ', /* line */ false);
    }
    return call;
  }

  createCallExpression(
    callee: t.Expression,
    args: (t.Expression | t.SpreadElement)[],
    pure: boolean,
  ): t.Expression {
    const call = t.callExpression(callee, args);
    if (pure) {
      t.addComment(call, 'leading', ' @__PURE__ ', /* line */ false);
    }
    return call;
  }

  createConditional: typeof t.conditionalExpression = t.conditionalExpression;

  createElementAccess(expression: t.Expression, element: t.Expression): t.Expression {
    return t.memberExpression(expression, element, /* computed */ true);
  }

  createElementAccessChain(
    expression: t.Expression,
    element: t.Expression,
    isOptional: boolean,
  ): t.Expression {
    return t.optionalMemberExpression(
      expression,
      element,
      /* computed */ true,
      /* optional */ isOptional,
    );
  }

  createExpressionStatement: typeof t.expressionStatement = t.expressionStatement;

  createSpreadElement(expression: t.Expression): t.SpreadElement {
    return t.spreadElement(expression);
  }

  createFunctionDeclaration(
    functionName: string,
    parameters: Parameter<t.TSType>[],
    body: t.Statement,
    returnType: t.TSType | null,
  ): t.Statement {
    assert(body, t.isBlockStatement, 'a block');
    const fn = t.functionDeclaration(
      t.identifier(functionName),
      parameters.map((param) => this.identifierWithType(param.name, param.type)),
      body,
    );
    return this.attachReturnType(fn, returnType);
  }

  createArrowFunctionExpression(
    parameters: Parameter<t.TSType>[],
    body: t.Statement | t.Expression,
    returnType: t.TSType | null,
  ): t.Expression {
    if (t.isStatement(body)) {
      assert(body, t.isBlockStatement, 'a block');
    }
    const fn = t.arrowFunctionExpression(
      parameters.map((param) => this.identifierWithType(param.name, param.type)),
      body,
    );
    return this.attachReturnType(fn, returnType);
  }

  createFunctionExpression(
    functionName: string | null,
    parameters: Parameter<t.TSType>[],
    body: t.Statement,
    returnType: t.TSType | null,
  ): t.Expression {
    assert(body, t.isBlockStatement, 'a block');
    const name = functionName !== null ? t.identifier(functionName) : null;
    const fn = t.functionExpression(
      name,
      parameters.map((param) => this.identifierWithType(param.name, param.type)),
      body,
    );
    return this.attachReturnType(fn, returnType);
  }

  createIdentifier: typeof t.identifier = t.identifier;

  createIfStatement: typeof t.ifStatement = t.ifStatement;

  createDynamicImport(url: string | t.Expression): t.Expression {
    return t.importExpression(typeof url === 'string' ? t.stringLiteral(url) : url);
  }

  createLiteral(value: string | number | boolean | null | undefined): t.Expression {
    if (typeof value === 'string') {
      return t.stringLiteral(value);
    } else if (typeof value === 'number') {
      if (Number.isNaN(value)) {
        return t.identifier('NaN');
      }
      return t.valueToNode(value);
    } else if (typeof value === 'boolean') {
      return t.booleanLiteral(value);
    } else if (value === undefined) {
      return t.identifier('undefined');
    } else if (value === null) {
      return t.nullLiteral();
    } else {
      throw new Error(`Invalid literal: ${value} (${typeof value})`);
    }
  }

  createNewExpression(expression: t.Expression, args: t.Expression[]): t.Expression {
    return t.newExpression(expression, args);
  }

  createObjectLiteral(properties: ObjectLiteralProperty<t.Expression>[]): t.Expression {
    return t.objectExpression(
      properties.map((prop) => {
        if (prop.kind === 'spread') {
          return t.spreadElement(prop.expression);
        }

        const key = prop.quoted
          ? t.stringLiteral(prop.propertyName)
          : t.identifier(prop.propertyName);
        const propNode = t.objectProperty(key, prop.value);
        if (prop.leadingComments) {
          this.attachComments(propNode, prop.leadingComments);
        }
        return propNode;
      }),
    );
  }

  createParenthesizedExpression: typeof t.parenthesizedExpression = t.parenthesizedExpression;

  createPropertyAccess(expression: t.Expression, propertyName: string): t.Expression {
    return t.memberExpression(expression, t.identifier(propertyName), /* computed */ false);
  }

  createPropertyAccessChain(
    expression: t.Expression,
    propertyName: string,
    isOptional: boolean,
  ): t.Expression {
    return t.optionalMemberExpression(
      expression,
      t.identifier(propertyName),
      /* computed */ false,
      /* optional */ isOptional,
    );
  }

  createReturnStatement(expression: t.Expression | null): t.Statement {
    return t.returnStatement(expression);
  }

  createTaggedTemplate(tag: t.Expression, template: TemplateLiteral<t.Expression>): t.Expression {
    return t.taggedTemplateExpression(tag, this.createTemplateLiteral(template));
  }

  createTemplateLiteral(template: TemplateLiteral<t.Expression>): t.TemplateLiteral {
    const elements = template.elements.map((element, i) =>
      this.setSourceMapRange(
        t.templateElement(element, i === template.elements.length - 1),
        element.range,
      ),
    );
    return t.templateLiteral(elements, template.expressions);
  }

  createThrowStatement: typeof t.throwStatement = t.throwStatement;

  createTypeOfExpression(expression: t.Expression): t.Expression {
    return t.unaryExpression('typeof', expression);
  }

  createVoidExpression(expression: t.Expression): t.Expression {
    return t.unaryExpression('void', expression);
  }

  createUnaryExpression(
    operator: UnaryOperator,
    operand: t.Expression,
    isPrefix = true,
  ): t.Expression {
    return operator === '++' || operator === '--'
      ? t.updateExpression(operator, operand as t.Identifier, isPrefix)
      : t.unaryExpression(operator, operand);
  }

  createVariableDeclaration(
    variableName: string | DestructuringPattern,
    initializer: t.Expression | null,
    variableType: VariableDeclarationType,
    type: t.TSType | null,
  ): t.Statement {
    const id =
      typeof variableName === 'string'
        ? this.identifierWithType(variableName, type)
        : this.createBindingPattern(variableName);
    return t.variableDeclaration(variableType, [t.variableDeclarator(id, initializer)]);
  }

  private createBindingPattern(
    pattern: DestructuringPattern,
  ): t.Identifier | t.ObjectPattern | t.ArrayPattern {
    if (pattern.kind === 'identifier') {
      return t.identifier(pattern.name);
    }
    if (pattern.kind === 'object') {
      return t.objectPattern(
        pattern.properties.map((prop) => {
          const key =
            prop.quoted || !VALID_JS_IDENTIFIER.test(prop.propertyName)
              ? t.stringLiteral(prop.propertyName)
              : t.identifier(prop.propertyName);
          return t.objectProperty(key, this.createBindingPattern(prop.binding), false, false);
        }),
      );
    }
    return t.arrayPattern(
      pattern.elements.map((el) => (el === null ? null : this.createBindingPattern(el))),
    );
  }

  createRegularExpressionLiteral(body: string, flags: string | null): t.Expression {
    return t.regExpLiteral(body, flags ?? undefined);
  }

  setSourceMapRange<T extends t.Statement | t.Expression | t.TemplateElement | t.SpreadElement>(
    node: T,
    sourceMapRange: SourceMapRange | null,
  ): T {
    if (sourceMapRange === null) {
      return node;
    }
    node.loc = {
      // Add in the filename so that we can map to external template files.
      // Note that Babel gets confused if you specify a filename when it is the original source
      // file. This happens when the template is inline, in which case just use `undefined`.
      filename: sourceMapRange.url !== this.sourcePath ? sourceMapRange.url : undefined,
      start: {
        line: sourceMapRange.start.line + 1, // lines are 1-based in Babel.
        column: sourceMapRange.start.column,
      },
      end: {
        line: sourceMapRange.end.line + 1, // lines are 1-based in Babel.
        column: sourceMapRange.end.column,
      },
    } as any; // Needed because the Babel typings for `loc` don't include `filename`.
    node.start = sourceMapRange.start.offset;
    node.end = sourceMapRange.end.offset;

    return node;
  }

  createBuiltInType(type: BuiltInType): t.TSType {
    switch (type) {
      case 'any':
        return t.tsAnyKeyword();
      case 'boolean':
        return t.tsBooleanKeyword();
      case 'number':
        return t.tsNumberKeyword();
      case 'string':
        return t.tsStringKeyword();
      case 'function':
        return t.tsTypeReference(t.identifier('Function'));
      case 'never':
        return t.tsNeverKeyword();
      case 'unknown':
        return t.tsUnknownKeyword();
    }
  }

  createExpressionType(expression: t.Expression, typeParams: t.TSType[] | null): t.TSType {
    const typeName = getEntityTypeFromExpression(expression);
    return t.tsTypeReference(
      typeName,
      typeParams ? t.tsTypeParameterInstantiation(typeParams) : null,
    );
  }

  createArrayType(elementType: t.TSType): t.TSType {
    return t.tsArrayType(elementType);
  }

  createMapType(valueType: t.TSType): t.TSType {
    const keySignature = this.identifierWithType('key', this.createBuiltInType('string'));
    return t.tsTypeLiteral([t.tsIndexSignature([keySignature], t.tsTypeAnnotation(valueType))]);
  }

  transplantType(type: t.TSType): t.TSType {
    if (t.isNode(type) && t.isTSType(type)) {
      return type;
    }
    throw new Error('Attempting to transplant a type node from a non-Babel AST: ' + type);
  }

  private identifierWithType(name: string, type: t.TSType | null): t.Identifier {
    const node = t.identifier(name);

    if (this.typesEnabled && type != null) {
      node.typeAnnotation = t.tsTypeAnnotation(type);
    }

    return node;
  }

  private attachReturnType<
    T extends t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression,
  >(node: T, returnType: t.TSType | null): T {
    if (this.typesEnabled && returnType !== null) {
      node.returnType = t.tsTypeAnnotation(returnType);
    }

    return node;
  }
}

function getEntityTypeFromExpression(
  expression: t.Expression | t.Super,
): t.Identifier | t.TSQualifiedName {
  if (t.isIdentifier(expression)) {
    return expression;
  }

  if (t.isMemberExpression(expression)) {
    const left = getEntityTypeFromExpression(expression.object);

    if (!t.isIdentifier(expression.property)) {
      throw new Error(
        `Unsupported property access for type reference: ${expression.property.type}`,
      );
    }

    return t.tsQualifiedName(left, expression.property);
  }

  throw new Error(`Unsupported expression for type reference: ${expression.type}`);
}

function isLExpression(expr: t.Expression): expr is Extract<t.LVal, t.Expression> {
  // Some LVal types are not expressions, which prevents us from using `t.isLVal()`
  // directly with `assert()`.
  return t.isLVal(expr);
}
