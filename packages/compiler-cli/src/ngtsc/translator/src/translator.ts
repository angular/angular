/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import * as o from '@angular/compiler';

function isSafeAccess(ast: o.Expression): boolean {
  if (ast instanceof o.ReadPropExpr) {
    return ast.isOptional || isSafeAccess(ast.receiver);
  } else if (ast instanceof o.ReadKeyExpr) {
    return ast.isOptional || isSafeAccess(ast.receiver);
  } else if (ast instanceof o.InvokeFunctionExpr) {
    return ast.isOptional || isSafeAccess(ast.fn);
  }
  return false;
}

import {
  AstFactory,
  BinaryOperator,
  BuiltInType,
  ObjectLiteralAssignment,
  ObjectLiteralProperty,
  ObjectLiteralSpread,
  Parameter,
  SourceMapRange,
  TemplateElement,
  TemplateLiteral,
  UnaryOperator,
} from './api/ast_factory';
import {ImportGenerator} from './api/import_generator';
import {Context} from './context';

const UNARY_OPERATORS = /* @__PURE__ */ new Map<o.UnaryOperator, UnaryOperator>([
  [o.UnaryOperator.Minus, '-'],
  [o.UnaryOperator.Plus, '+'],
  [o.UnaryOperator.Increment, '++'],
  [o.UnaryOperator.Decrement, '--'],
]);

const BINARY_OPERATORS = /* @__PURE__ */ new Map<o.BinaryOperator, BinaryOperator>([
  [o.BinaryOperator.And, '&&'],
  [o.BinaryOperator.Bigger, '>'],
  [o.BinaryOperator.BiggerEquals, '>='],
  [o.BinaryOperator.BitwiseAnd, '&'],
  [o.BinaryOperator.BitwiseOr, '|'],
  [o.BinaryOperator.Divide, '/'],
  [o.BinaryOperator.Equals, '=='],
  [o.BinaryOperator.Identical, '==='],
  [o.BinaryOperator.Lower, '<'],
  [o.BinaryOperator.LowerEquals, '<='],
  [o.BinaryOperator.Minus, '-'],
  [o.BinaryOperator.Modulo, '%'],
  [o.BinaryOperator.Multiply, '*'],
  [o.BinaryOperator.NotEquals, '!='],
  [o.BinaryOperator.NotIdentical, '!=='],
  [o.BinaryOperator.Or, '||'],
  [o.BinaryOperator.Plus, '+'],
  [o.BinaryOperator.NullishCoalesce, '??'],
  [o.BinaryOperator.Exponentiation, '**'],
  [o.BinaryOperator.In, 'in'],
  [o.BinaryOperator.InstanceOf, 'instanceof'],
  [o.BinaryOperator.Assign, '='],
  [o.BinaryOperator.AdditionAssignment, '+='],
  [o.BinaryOperator.SubtractionAssignment, '-='],
  [o.BinaryOperator.MultiplicationAssignment, '*='],
  [o.BinaryOperator.DivisionAssignment, '/='],
  [o.BinaryOperator.RemainderAssignment, '%='],
  [o.BinaryOperator.ExponentiationAssignment, '**='],
  [o.BinaryOperator.AndAssignment, '&&='],
  [o.BinaryOperator.OrAssignment, '||='],
  [o.BinaryOperator.NullishCoalesceAssignment, '??='],
]);

export type RecordWrappedNodeFn<TExpression> = (node: o.WrappedNodeExpr<TExpression>) => void;

export interface TranslatorOptions<TExpression> {
  downlevelTaggedTemplates?: boolean;
  downlevelVariableDeclarations?: boolean;
  recordWrappedNode?: RecordWrappedNodeFn<TExpression>;
  annotateForClosureCompiler?: boolean;
}

export class ExpressionTranslatorVisitor<TFile, TStatement, TExpression, TType>
  implements o.ExpressionVisitor, o.StatementVisitor, o.TypeVisitor
{
  private downlevelTaggedTemplates: boolean;
  private downlevelVariableDeclarations: boolean;
  private recordWrappedNode: RecordWrappedNodeFn<TExpression>;

  constructor(
    private factory: AstFactory<TStatement, TExpression, TType>,
    private imports: ImportGenerator<TFile, TExpression>,
    private contextFile: TFile,
    options: TranslatorOptions<TExpression>,
  ) {
    this.downlevelTaggedTemplates = options.downlevelTaggedTemplates === true;
    this.downlevelVariableDeclarations = options.downlevelVariableDeclarations === true;
    this.recordWrappedNode = options.recordWrappedNode || (() => {});
  }

  visitDeclareVarStmt(stmt: o.DeclareVarStmt, context: Context): TStatement {
    const varType = this.downlevelVariableDeclarations
      ? 'var'
      : stmt.hasModifier(o.StmtModifier.Final)
        ? 'const'
        : 'let';
    return this.attachComments(
      this.setSourceMapRange(
        this.factory.createVariableDeclaration(
          stmt.name,
          stmt.value?.visitExpression(this, context.withExpressionMode),
          varType,
          stmt.type?.visitType(this, context),
        ),
        stmt.sourceSpan,
      ),
      stmt.leadingComments,
    );
  }

  visitDeclareFunctionStmt(stmt: o.DeclareFunctionStmt, context: Context): TStatement {
    return this.attachComments(
      this.factory.createFunctionDeclaration(
        stmt.name,
        this.translateParams(stmt.params, context),
        this.factory.createBlock(this.visitStatements(stmt.statements, context.withStatementMode)),
        stmt.type?.visitType(this, context) ?? null,
      ),
      stmt.leadingComments,
    );
  }

  visitExpressionStmt(stmt: o.ExpressionStatement, context: Context): TStatement {
    return this.attachComments(
      this.factory.createExpressionStatement(
        stmt.expr.visitExpression(this, context.withStatementMode),
      ),
      stmt.leadingComments,
    );
  }

  visitReturnStmt(stmt: o.ReturnStatement, context: Context): TStatement {
    return this.attachComments(
      this.factory.createReturnStatement(
        stmt.value.visitExpression(this, context.withExpressionMode),
      ),
      stmt.leadingComments,
    );
  }

  visitIfStmt(stmt: o.IfStmt, context: Context): TStatement {
    return this.attachComments(
      this.factory.createIfStatement(
        stmt.condition.visitExpression(this, context),
        this.factory.createBlock(this.visitStatements(stmt.trueCase, context.withStatementMode)),
        stmt.falseCase.length > 0
          ? this.factory.createBlock(
              this.visitStatements(stmt.falseCase, context.withStatementMode),
            )
          : null,
      ),
      stmt.leadingComments,
    );
  }

  visitReadVarExpr(ast: o.ReadVarExpr, _context: Context): TExpression {
    const identifier = this.factory.createIdentifier(ast.name!);
    this.setSourceMapRange(identifier, ast.sourceSpan);
    return this.attachComments(identifier, ast.leadingComments);
  }

  visitInvokeFunctionExpr(ast: o.InvokeFunctionExpr, context: Context): TExpression {
    const fn = ast.fn.visitExpression(this, context);
    const args = ast.args.map((arg) => arg.visitExpression(this, context));
    return this.attachComments(
      this.setSourceMapRange(
        isSafeAccess(ast)
          ? this.factory.createCallChain(fn, args, ast.pure, ast.isOptional)
          : this.factory.createCallExpression(fn, args, ast.pure),
        ast.sourceSpan,
      ),
      ast.leadingComments,
    );
  }

  visitTaggedTemplateLiteralExpr(ast: o.TaggedTemplateLiteralExpr, context: Context): TExpression {
    return this.attachComments(
      this.setSourceMapRange(
        this.createTaggedTemplateExpression(
          ast.tag.visitExpression(this, context),
          this.getTemplateLiteralFromAst(ast.template, context),
        ),
        ast.sourceSpan,
      ),
      ast.leadingComments,
    );
  }

  visitTemplateLiteralExpr(ast: o.TemplateLiteralExpr, context: Context): TExpression {
    return this.attachComments(
      this.setSourceMapRange(
        this.factory.createTemplateLiteral(this.getTemplateLiteralFromAst(ast, context)),
        ast.sourceSpan,
      ),
      ast.leadingComments,
    );
  }

  visitInstantiateExpr(ast: o.InstantiateExpr, context: Context): TExpression {
    return this.attachComments(
      this.factory.createNewExpression(
        ast.classExpr.visitExpression(this, context),
        ast.args.map((arg) => arg.visitExpression(this, context)),
      ),
      ast.leadingComments,
    );
  }

  visitLiteralExpr(ast: o.LiteralExpr, _context: Context): TExpression {
    return this.attachComments(
      this.setSourceMapRange(this.factory.createLiteral(ast.value), ast.sourceSpan),
      ast.leadingComments,
    );
  }

  visitRegularExpressionLiteral(ast: o.RegularExpressionLiteralExpr, context: any): TExpression {
    return this.attachComments(
      this.setSourceMapRange(
        this.factory.createRegularExpressionLiteral(ast.body, ast.flags),
        ast.sourceSpan,
      ),
      ast.leadingComments,
    );
  }

  visitLocalizedString(ast: o.LocalizedString, context: Context): TExpression {
    // A `$localize` message consists of `messageParts` and `expressions`, which get interleaved
    // together. The interleaved pieces look like:
    // `[messagePart0, expression0, messagePart1, expression1, messagePart2]`
    //
    // Note that there is always a message part at the start and end, and so therefore
    // `messageParts.length === expressions.length + 1`.
    //
    // Each message part may be prefixed with "metadata", which is wrapped in colons (:) delimiters.
    // The metadata is attached to the first and subsequent message parts by calls to
    // `serializeI18nHead()` and `serializeI18nTemplatePart()` respectively.
    //
    // The first message part (i.e. `ast.messageParts[0]`) is used to initialize `messageParts`
    // array.
    const elements: TemplateElement[] = [createTemplateElement(ast.serializeI18nHead())];
    const expressions: TExpression[] = [];
    for (let i = 0; i < ast.expressions.length; i++) {
      const placeholder = this.setSourceMapRange(
        ast.expressions[i].visitExpression(this, context),
        ast.getPlaceholderSourceSpan(i),
      );
      expressions.push(placeholder);
      elements.push(createTemplateElement(ast.serializeI18nTemplatePart(i + 1)));
    }

    const localizeTag = this.factory.createIdentifier('$localize');
    return this.attachComments(
      this.setSourceMapRange(
        this.createTaggedTemplateExpression(localizeTag, {elements, expressions}),
        ast.sourceSpan,
      ),
      ast.leadingComments,
    );
  }

  visitBuiltinType(ast: o.BuiltinType): TType | null {
    let builtInType: BuiltInType;

    switch (ast.name) {
      case o.BuiltinTypeName.Bool:
        builtInType = 'boolean';
        break;
      case o.BuiltinTypeName.String:
        builtInType = 'string';
        break;
      case o.BuiltinTypeName.Dynamic:
        builtInType = 'any';
        break;
      case o.BuiltinTypeName.Number:
      case o.BuiltinTypeName.Int:
        builtInType = 'number';
        break;
      case o.BuiltinTypeName.Function:
        builtInType = 'function';
        break;
      case o.BuiltinTypeName.None:
        builtInType = 'never';
        break;
      case o.BuiltinTypeName.Inferred:
        return null;
    }

    return this.factory.createBuiltInType(builtInType);
  }

  visitExpressionType(ast: o.ExpressionType, context: Context): TType {
    return this.factory.createExpressionType(
      ast.value.visitExpression(this, context),
      ast.typeParams === null || ast.typeParams.length === 0
        ? null
        : ast.typeParams.map((param) => param.visitType(this, context)),
    );
  }

  visitArrayType(ast: o.ArrayType, context: Context): TType {
    return this.factory.createArrayType(ast.of.visitType(this, context));
  }

  visitMapType(ast: o.MapType, context: Context): TType {
    const valueType =
      ast.valueType === null
        ? this.factory.createBuiltInType('unknown')
        : ast.valueType.visitType(this, context);
    return this.factory.createMapType(valueType);
  }

  visitTransplantedType(type: o.TransplantedType<TType>): TType {
    return this.factory.transplantType(type.type);
  }

  private createTaggedTemplateExpression(
    tag: TExpression,
    template: TemplateLiteral<TExpression>,
  ): TExpression {
    return this.downlevelTaggedTemplates
      ? this.createES5TaggedTemplateFunctionCall(tag, template)
      : this.factory.createTaggedTemplate(tag, template);
  }

  /**
   * Translate the tagged template literal into a call that is compatible with ES5, using the
   * imported `__makeTemplateObject` helper for ES5 formatted output.
   */
  private createES5TaggedTemplateFunctionCall(
    tagHandler: TExpression,
    {elements, expressions}: TemplateLiteral<TExpression>,
  ): TExpression {
    // Ensure that the `__makeTemplateObject()` helper has been imported.
    const __makeTemplateObjectHelper = this.imports.addImport({
      exportModuleSpecifier: 'tslib',
      exportSymbolName: '__makeTemplateObject',
      requestedFile: this.contextFile,
    });

    // Collect up the cooked and raw strings into two separate arrays.
    const cooked: TExpression[] = [];
    const raw: TExpression[] = [];
    for (const element of elements) {
      cooked.push(
        this.factory.setSourceMapRange(this.factory.createLiteral(element.cooked), element.range),
      );
      raw.push(
        this.factory.setSourceMapRange(this.factory.createLiteral(element.raw), element.range),
      );
    }

    // Generate the helper call in the form: `__makeTemplateObject([cooked], [raw]);`
    const templateHelperCall = this.factory.createCallExpression(
      __makeTemplateObjectHelper,
      [this.factory.createArrayLiteral(cooked), this.factory.createArrayLiteral(raw)],
      /* pure */ false,
    );

    // Finally create the tagged handler call in the form:
    // `tag(__makeTemplateObject([cooked], [raw]), ...expressions);`
    return this.factory.createCallExpression(
      tagHandler,
      [templateHelperCall, ...expressions],
      /* pure */ false,
    );
  }

  visitExternalExpr(ast: o.ExternalExpr, _context: Context): TExpression {
    let result: TExpression;
    if (ast.value.name === null) {
      if (ast.value.moduleName === null) {
        throw new Error('Invalid import without name nor moduleName');
      }
      result = this.imports.addImport({
        exportModuleSpecifier: ast.value.moduleName,
        exportSymbolName: null,
        requestedFile: this.contextFile,
      });
    } else if (ast.value.moduleName !== null) {
      // If a moduleName is specified, this is a normal import. If there's no module name, it's a
      // reference to a global/ambient symbol.
      // This is a normal import. Find the imported module.
      result = this.imports.addImport({
        exportModuleSpecifier: ast.value.moduleName,
        exportSymbolName: ast.value.name,
        requestedFile: this.contextFile,
      });
    } else {
      // The symbol is ambient, so just reference it.
      result = this.factory.createIdentifier(ast.value.name);
    }
    return this.attachComments(result, ast.leadingComments);
  }

  visitConditionalExpr(ast: o.ConditionalExpr, context: Context): TExpression {
    return this.attachComments(
      this.factory.createConditional(
        ast.condition.visitExpression(this, context),
        ast.trueCase.visitExpression(this, context),
        ast.falseCase!.visitExpression(this, context),
      ),
      ast.leadingComments,
    );
  }

  visitDynamicImportExpr(ast: o.DynamicImportExpr, context: any): TExpression {
    const urlExpression =
      typeof ast.url === 'string'
        ? this.factory.createLiteral(ast.url)
        : ast.url.visitExpression(this, context);
    if (ast.urlComment) {
      this.factory.attachComments(urlExpression, [o.leadingComment(ast.urlComment, true)]);
    }

    return this.attachComments(
      this.factory.createDynamicImport(urlExpression),
      ast.leadingComments,
    );
  }

  visitNotExpr(ast: o.NotExpr, context: Context): TExpression {
    return this.attachComments(
      this.factory.createUnaryExpression('!', ast.condition.visitExpression(this, context)),
      ast.leadingComments,
    );
  }

  visitFunctionExpr(ast: o.FunctionExpr, context: Context): TExpression {
    return this.attachComments(
      this.factory.createFunctionExpression(
        ast.name ?? null,
        this.translateParams(ast.params, context),
        this.factory.createBlock(this.visitStatements(ast.statements, context)),
        ast.type?.visitType(this, context) ?? null,
      ),
      ast.leadingComments,
    );
  }

  visitArrowFunctionExpr(ast: o.ArrowFunctionExpr, context: any): TExpression {
    return this.attachComments(
      this.factory.createArrowFunctionExpression(
        this.translateParams(ast.params, context),
        Array.isArray(ast.body)
          ? this.factory.createBlock(this.visitStatements(ast.body, context))
          : ast.body.visitExpression(this, context),
        ast.type?.visitType(this, context) ?? null,
      ),
      ast.leadingComments,
    );
  }

  visitBinaryOperatorExpr(ast: o.BinaryOperatorExpr, context: Context): TExpression {
    if (!BINARY_OPERATORS.has(ast.operator)) {
      throw new Error(`Unknown binary operator: ${o.BinaryOperator[ast.operator]}`);
    }

    const operator = BINARY_OPERATORS.get(ast.operator)!;

    if (ast.isAssignment()) {
      return this.attachComments(
        this.factory.createAssignment(
          ast.lhs.visitExpression(this, context),
          operator,
          ast.rhs.visitExpression(this, context),
        ),
        ast.leadingComments,
      );
    }

    return this.attachComments(
      this.factory.createBinaryExpression(
        ast.lhs.visitExpression(this, context),
        operator,
        ast.rhs.visitExpression(this, context),
      ),
      ast.leadingComments,
    );
  }

  visitReadPropExpr(ast: o.ReadPropExpr, context: Context): TExpression {
    const receiver = ast.receiver.visitExpression(this, context);
    return this.attachComments(
      isSafeAccess(ast)
        ? this.factory.createPropertyAccessChain(receiver, ast.name, ast.isOptional)
        : this.factory.createPropertyAccess(receiver, ast.name),
      ast.leadingComments,
    );
  }

  visitReadKeyExpr(ast: o.ReadKeyExpr, context: Context): TExpression {
    const receiver = ast.receiver.visitExpression(this, context);
    const index = ast.index.visitExpression(this, context);
    return this.attachComments(
      isSafeAccess(ast)
        ? this.factory.createElementAccessChain(receiver, index, ast.isOptional)
        : this.factory.createElementAccess(receiver, index),
      ast.leadingComments,
    );
  }

  visitLiteralArrayExpr(ast: o.LiteralArrayExpr, context: Context): TExpression {
    return this.attachComments(
      this.factory.createArrayLiteral(
        ast.entries.map((expr) =>
          this.setSourceMapRange(expr.visitExpression(this, context), ast.sourceSpan),
        ),
      ),
      ast.leadingComments,
    );
  }

  visitLiteralMapExpr(ast: o.LiteralMapExpr, context: Context): TExpression {
    const properties: ObjectLiteralProperty<TExpression>[] = ast.entries.map((entry) => {
      return entry instanceof o.LiteralMapPropertyAssignment
        ? ({
            kind: 'property',
            propertyName: entry.key,
            quoted: entry.quoted,
            value: entry.value.visitExpression(this, context),
            leadingComments: entry.leadingComments,
          } satisfies ObjectLiteralAssignment<TExpression>)
        : ({
            kind: 'spread',
            expression: entry.expression.visitExpression(this, context),
          } satisfies ObjectLiteralSpread<TExpression>);
    });
    return this.attachComments(
      this.setSourceMapRange(this.factory.createObjectLiteral(properties), ast.sourceSpan),
      ast.leadingComments,
    );
  }

  visitCommaExpr(ast: o.CommaExpr, context: Context): never {
    throw new Error('Method not implemented.');
  }

  visitTemplateLiteralElementExpr(ast: o.TemplateLiteralElementExpr, context: any): void {
    throw new Error('Method not implemented');
  }

  visitSpreadElementExpr(ast: o.outputAst.SpreadElementExpr, context: any): TExpression {
    const expression = ast.expression.visitExpression(this, context);
    return this.attachComments(
      this.setSourceMapRange(this.factory.createSpreadElement(expression), ast.sourceSpan),
      ast.leadingComments,
    );
  }

  visitWrappedNodeExpr(ast: o.WrappedNodeExpr<any>, _context: Context): any {
    this.recordWrappedNode(ast);
    return this.attachComments(ast.node, ast.leadingComments);
  }

  visitTypeofExpr(ast: o.TypeofExpr, context: Context): TExpression {
    return this.attachComments(
      this.factory.createTypeOfExpression(ast.expr.visitExpression(this, context)),
      ast.leadingComments,
    );
  }

  visitVoidExpr(ast: o.VoidExpr, context: Context): TExpression {
    return this.attachComments(
      this.factory.createVoidExpression(ast.expr.visitExpression(this, context)),
      ast.leadingComments,
    );
  }

  visitUnaryOperatorExpr(ast: o.UnaryOperatorExpr, context: Context): TExpression {
    if (!UNARY_OPERATORS.has(ast.operator)) {
      throw new Error(`Unknown unary operator: ${o.UnaryOperator[ast.operator]}`);
    }
    return this.attachComments(
      this.factory.createUnaryExpression(
        UNARY_OPERATORS.get(ast.operator)!,
        ast.expr.visitExpression(this, context),
        ast.isPrefix,
      ),
      ast.leadingComments,
    );
  }

  visitParenthesizedExpr(ast: o.ParenthesizedExpr, context: any): TExpression {
    const result = ast.expr.visitExpression(this, context);
    return this.attachComments(
      this.factory.createParenthesizedExpression(result),
      ast.leadingComments,
    );
  }

  private visitStatements(statements: o.Statement[], context: Context): TStatement[] {
    return statements
      .map((stmt) => stmt.visitStatement(this, context))
      .filter((stmt) => stmt !== undefined);
  }

  private setSourceMapRange<T extends TExpression | TStatement>(
    ast: T,
    span: o.ParseSourceSpan | null,
  ): T {
    return this.factory.setSourceMapRange(ast, createRange(span));
  }

  private attachComments<T extends TStatement | TExpression>(
    node: T,
    leadingComments: o.LeadingComment[] | undefined,
  ): T {
    if (leadingComments !== undefined && leadingComments.length > 0) {
      this.factory.attachComments(node, leadingComments);
    }
    return node;
  }

  private getTemplateLiteralFromAst(
    ast: o.TemplateLiteralExpr,
    context: Context,
  ): TemplateLiteral<TExpression> {
    return {
      elements: ast.elements.map((e) =>
        createTemplateElement({
          cooked: e.text,
          raw: e.rawText,
          range: e.sourceSpan ?? ast.sourceSpan,
        }),
      ),
      expressions: ast.expressions.map((e) => e.visitExpression(this, context)),
    };
  }

  private translateParams(params: o.outputAst.FnParam[], context: Context): Parameter<TType>[] {
    return params.map((param) => ({
      name: param.name,
      type: param.type?.visitType(this, context),
    }));
  }
}

/**
 * Convert a cooked-raw string object into one that can be used by the AST factories.
 */
function createTemplateElement({
  cooked,
  raw,
  range,
}: {
  cooked: string;
  raw: string;
  range: o.ParseSourceSpan | null;
}): TemplateElement {
  return {cooked, raw, range: createRange(range)};
}

/**
 * Convert an OutputAST source-span into a range that can be used by the AST factories.
 */
function createRange(span: o.ParseSourceSpan | null): SourceMapRange | null {
  if (span === null) {
    return null;
  }
  const {start, end} = span;
  const {url, content} = start.file;
  if (!url) {
    return null;
  }
  return {
    url,
    content,
    start: {offset: start.offset, line: start.line, column: start.col},
    end: {offset: end.offset, line: end.line, column: end.col},
  };
}
