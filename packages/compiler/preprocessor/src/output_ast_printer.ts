/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  outputAst as o,
  AbstractEmitterVisitor,
  EmitterVisitorContext,
  ParseLocation,
  ParseSourceSpan,
} from '@angular/compiler';
import type {ModuleFormat, SpanMetadata} from './types.js';

/**
 * Whether `filePath` names a TypeScript source (`.ts`, `.tsx`, `.mts`, or `.cts`) rather than a
 * declaration file. Mirrors `isDeclarationFilePath` in `compiler-utils.ts`, which imports this
 * module and so cannot be imported here.
 */
function isTypeScriptSourcePath(filePath: string): boolean {
  const isDeclarationFile =
    filePath.endsWith('.d.ts') || filePath.endsWith('.d.mts') || filePath.endsWith('.d.cts');
  return (
    !isDeclarationFile &&
    (filePath.endsWith('.ts') ||
      filePath.endsWith('.tsx') ||
      filePath.endsWith('.mts') ||
      filePath.endsWith('.cts'))
  );
}

/** A location in a source file that some printed text originates from. */
export interface PrintedMapping {
  /** Offset within the printed text. */
  offset: number;
  /** URL of the source file, as recorded on the output AST's `ParseSourceSpan`. */
  source: string;
  /** Content of the source file, when the span carries it. */
  sourceContent: string | null;
  /** Offset into the source file. */
  sourceOffset: number;
  /** Zero-based line in the source file. */
  line: number;
  /** Zero-based column in the source file. */
  column: number;
  /** Whether this point marks the end of the outermost ranged node rather than an active span. */
  isEnd?: true;
}

/** Text produced by the printer, along with the source locations it maps back to. */
export interface PrintedSnippet {
  text: string;
  mappings: PrintedMapping[];
}

const CORE_MODULE = '@angular/core';

const NUMERIC_OPERATORS = new Set([
  o.BinaryOperator.Bigger,
  o.BinaryOperator.BiggerEquals,
  o.BinaryOperator.Lower,
  o.BinaryOperator.LowerEquals,
  o.BinaryOperator.Minus,
  o.BinaryOperator.Multiply,
  o.BinaryOperator.Divide,
  o.BinaryOperator.Modulo,
  o.BinaryOperator.Exponentiation,
]);

const EQUALITY_OPERATORS = new Set([
  o.BinaryOperator.Equals,
  o.BinaryOperator.NotEquals,
  o.BinaryOperator.Identical,
  o.BinaryOperator.NotIdentical,
]);

/**
 * A mapping of supported symbols that can be imported from within @angular/core, and the names by
 * which they're exported from r3_symbols.
 */
const CORE_SUPPORTED_SYMBOLS = new Map<string, string>([
  ['ɵɵdefineInjectable', 'ɵɵdefineInjectable'],
  ['ɵɵdefineService', 'ɵɵdefineService'],
  ['ɵɵdefineInjector', 'ɵɵdefineInjector'],
  ['ɵɵdefineNgModule', 'ɵɵdefineNgModule'],
  ['ɵɵsetNgModuleScope', 'ɵɵsetNgModuleScope'],
  ['ɵɵinject', 'ɵɵinject'],
  ['ɵɵFactoryDeclaration', 'ɵɵFactoryDeclaration'],
  ['ɵsetClassMetadata', 'setClassMetadata'],
  ['ɵsetClassMetadataAsync', 'setClassMetadataAsync'],
  ['ɵɵInjectableDeclaration', 'ɵɵInjectableDeclaration'],
  ['ɵɵInjectorDeclaration', 'ɵɵInjectorDeclaration'],
  ['ɵɵNgModuleDeclaration', 'ɵɵNgModuleDeclaration'],
  ['ɵNgModuleFactory', 'NgModuleFactory'],
  ['ɵnoSideEffects', 'ɵnoSideEffects'],
]);

const VALID_TYPEOF_VALUES = new Set([
  'string',
  'number',
  'bigint',
  'boolean',
  'symbol',
  'undefined',
  'object',
  'function',
]);

function isNeverNullish(expression: o.Expression): boolean {
  if (expression instanceof o.ParenthesizedExpr) {
    return isNeverNullish(expression.expr);
  }
  if (expression instanceof o.BinaryOperatorExpr) {
    return (
      expression.operator !== o.BinaryOperator.And &&
      expression.operator !== o.BinaryOperator.Or &&
      expression.operator !== o.BinaryOperator.NullishCoalesce
    );
  }
  return (
    expression instanceof o.NotExpr ||
    expression instanceof o.UnaryOperatorExpr ||
    expression instanceof o.LiteralExpr
  );
}

function isNonBooleanLiteral(expression: o.Expression): boolean {
  return expression instanceof o.LiteralExpr && typeof expression.value !== 'boolean';
}

function isInvalidTypeofLiteral(expression: o.Expression): boolean {
  return (
    expression instanceof o.LiteralExpr &&
    (typeof expression.value !== 'string' || !VALID_TYPEOF_VALUES.has(expression.value))
  );
}

function binaryNeedsTsIgnore(expression: o.BinaryOperatorExpr): boolean {
  if (expression.operator === o.BinaryOperator.NullishCoalesce) {
    return isNeverNullish(expression.lhs);
  }
  if (expression.operator === o.BinaryOperator.In) {
    return expression.rhs instanceof o.LiteralExpr;
  }
  if (expression.operator === o.BinaryOperator.InstanceOf) {
    return expression.lhs instanceof o.LiteralExpr;
  }
  if (NUMERIC_OPERATORS.has(expression.operator)) {
    return expression.lhs instanceof o.NotExpr || expression.rhs instanceof o.NotExpr;
  }
  if (EQUALITY_OPERATORS.has(expression.operator)) {
    return (
      (expression.lhs instanceof o.NotExpr && isNonBooleanLiteral(expression.rhs)) ||
      (expression.rhs instanceof o.NotExpr && isNonBooleanLiteral(expression.lhs)) ||
      (expression.lhs instanceof o.TypeofExpr && isInvalidTypeofLiteral(expression.rhs)) ||
      (expression.rhs instanceof o.TypeofExpr && isInvalidTypeofLiteral(expression.lhs))
    );
  }
  return false;
}

export class RawSource {
  constructor(
    public readonly source: string,
    public readonly spans: readonly SpanMetadata[] = [],
  ) {}
}

/**
 * Names namespace import `index` as `i<index>`, moved to the first free `i<index>_<k>` when
 * `conflicts` already uses that name, like ngtsc's `ImportManager` does with the helper from
 * `createGenerateUniqueIdentifierHelper` (`translator/src/import_manager/`).
 */
export function allocateNamespaceAlias(index: number, conflicts: ReadonlySet<string>): string {
  const baseName = `i${index}`;
  let name = baseName;
  for (let counter = 1; conflicts.has(name); counter++) {
    name = `${baseName}_${counter}`;
  }
  return name;
}

/**
 * Escapes `specifier` for a single-quoted string literal. A host-provided module ID is written
 * verbatim, so it can contain a backslash or a quote.
 */
export function escapeModuleSpecifier(specifier: string): string {
  return specifier.replace(/[\\']/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
}

/** Options for an {@link ExpressionPrinter}. */
export interface ExpressionPrinterOptions {
  /**
   * Module that generated `@angular/core` imports are redirected to while compiling
   * `@angular/core` itself (`AnalysisResult.r3SymbolsSpecifier`).
   */
  r3SymbolsSpecifier?: string | null;
  /**
   * Names bound in the file that a generated namespace alias must avoid
   * (`AnalysisResult.namespaceAliasConflicts`).
   */
  namespaceAliasConflicts?: ReadonlySet<string>;
  /**
   * The module's authoritative syntax format (`AnalysisResult.format`). When omitted, it is
   * inferred from the file path's extension.
   */
  format?: ModuleFormat;
}

export class ExpressionPrinter {
  private moduleToNamespace = new Map<string, string>();
  /**
   * Modules to emit as bare `import '<specifier>';` statements. Used by local compilation mode
   * to preserve the module-graph edges that the optimized pipeline expresses through the
   * component's static dependency list (ngtsc's `LocalCompilationExtraImportsTracker`).
   */
  private sideEffectImports = new Set<string>();
  private usedNamespaces = new Set<string>();
  private generatedNamespaceCount = 0;
  private readonly r3SymbolsSpecifier: string | null;
  private readonly namespaceAliasConflicts: ReadonlySet<string>;
  /**
   * Whether TypeScript type syntax (`: Type`, `as []`, generic type arguments, and `// @ts-ignore`
   * guards) may be emitted. Matches `ModuleFormat::is_ts_source()` in Rust (`'ts'` and `'tsx'`;
   * neither `ExpressionPrinter` nor `AbstractEmitterVisitor` emits angle-bracket `<T>expr` casts).
   */
  readonly emitTypes: boolean;
  private readonly exprVisitor: EmitterVisitor;
  private readonly typeVisitor: EmitterVisitor;
  /** Printed snippets that carry source mappings and haven't been claimed by an insertion yet. */
  private pendingSnippets: PrintedSnippet[] = [];

  constructor(filePath: string, options: ExpressionPrinterOptions = {}) {
    this.r3SymbolsSpecifier = options.r3SymbolsSpecifier ?? null;
    this.namespaceAliasConflicts = options.namespaceAliasConflicts ?? new Set();
    this.emitTypes =
      options.format !== undefined
        ? options.format === 'ts' || options.format === 'tsx'
        : isTypeScriptSourcePath(filePath);
    this.moduleToNamespace.set(CORE_MODULE, this.generateNamespaceAlias());
    this.exprVisitor = new EmitterVisitor(this);
    this.typeVisitor = new EmitterVisitor(this, true);
  }

  print(expr: o.Expression): string {
    const context = new MappingContext(0);
    expr.visitExpression(this.exprVisitor, context);
    return this.finishPrint(context);
  }

  printStatement(stmt: o.Statement, indent: number): string {
    const context = new MappingContext(indent);
    stmt.visitStatement(this.exprVisitor, context);
    return this.finishPrint(context);
  }

  printType(type: o.Type): string {
    const context = EmitterVisitorContext.createRoot();
    this.typeVisitor.withSuppressedColon(() => {
      type.visitType(this.typeVisitor, context);
    });
    return context.toSource();
  }

  /**
   * Returns the snippets printed since the last call that carry source mappings. Callers that
   * splice printed text into the output use this to attach the mappings to the output's map.
   */
  takePendingSnippets(): PrintedSnippet[] {
    const snippets = this.pendingSnippets;
    this.pendingSnippets = [];
    return snippets;
  }

  private finishPrint(context: MappingContext): string {
    const text = context.toSource();
    const mappings = context.finish(text);
    if (mappings.length > 0) {
      this.pendingSnippets.push({text, mappings});
    }
    return text;
  }

  getOrCreateNamespace(moduleName: string): string {
    this.usedNamespaces.add(moduleName);
    if (this.moduleToNamespace.has(moduleName)) {
      return this.moduleToNamespace.get(moduleName)!;
    }
    const namespace = this.generateNamespaceAlias();
    this.moduleToNamespace.set(moduleName, namespace);
    return namespace;
  }

  private generateNamespaceAlias(): string {
    return allocateNamespaceAlias(this.generatedNamespaceCount++, this.namespaceAliasConflicts);
  }

  rewriteSymbol(symbolName: string, moduleName: string): string {
    if (this.r3SymbolsSpecifier === null || moduleName !== CORE_MODULE) {
      return symbolName;
    }

    if (!CORE_SUPPORTED_SYMBOLS.has(symbolName)) {
      throw new Error(`Importing unexpected symbol ${symbolName} while compiling ${CORE_MODULE}`);
    }

    return CORE_SUPPORTED_SYMBOLS.get(symbolName)!;
  }

  private rewriteSpecifier(moduleName: string): string {
    if (this.r3SymbolsSpecifier === null || moduleName !== CORE_MODULE) {
      return moduleName;
    }
    return this.r3SymbolsSpecifier;
  }

  /** Registers a pre-bound namespace alias for printing (e.g. HMR `ɵhmr*` locals). */
  addNamespaceImport(moduleSpecifier: string, namespaceAlias: string): void {
    this.moduleToNamespace.set(moduleSpecifier, namespaceAlias);
  }

  addSideEffectImport(moduleSpecifier: string): void {
    this.sideEffectImports.add(moduleSpecifier);
  }

  getImportStatements(): string | null {
    const statements: string[] = [];

    for (const [moduleName, namespace] of this.moduleToNamespace) {
      // Avoid changing files that do not use Angular.
      if (!this.usedNamespaces.has(moduleName)) {
        continue;
      }

      const specifier = escapeModuleSpecifier(this.rewriteSpecifier(moduleName));
      statements.push(`// @ts-ignore\nimport * as ${namespace} from '${specifier}';`);
    }

    for (const moduleName of this.sideEffectImports) {
      // A module already bound as a namespace import carries the same edge, so a bare import on
      // top of it would be redundant.
      if (this.usedNamespaces.has(moduleName)) {
        continue;
      }

      const specifier = escapeModuleSpecifier(this.rewriteSpecifier(moduleName));
      statements.push(`// @ts-ignore\nimport '${specifier}';`);
    }

    return statements.length > 0 ? statements.join('\n') : null;
  }

  reset(): void {
    this.moduleToNamespace.clear();
    this.sideEffectImports.clear();
    this.usedNamespaces.clear();
    this.generatedNamespaceCount = 0;
    this.moduleToNamespace.set(CORE_MODULE, this.generateNamespaceAlias());
  }
}

/**
 * An `EmitterVisitorContext` that records source-map points for the printed text.
 *
 * The points follow what a TypeScript emit of ngtsc's output produces, so that the source maps of
 * both compilers line up: only the nodes ngtsc's translator gives a source-map range to (see
 * `ExpressionTranslatorVisitor`) produce a mapping, at the position where the node starts and
 * again where it ends. Text printed by nodes without a range inherits the mapping in effect.
 * https://github.com/angular/angular/blob/main/packages/compiler-cli/src/ngtsc/translator/src/translator.ts
 */
class MappingContext extends EmitterVisitorContext {
  /** Index of the line the next part is printed on. */
  private line = 0;
  /** Column the next part is printed at, once the current line has a part. */
  private column = 0;
  /** The span text is currently attributed to, or `null` before the first ranged node. */
  private current: ParseSourceSpan | null = null;
  /** Nesting depth of active `withSpan` calls. */
  private spanDepth = 0;
  /** Whether `current` marks the end of the outermost ranged node. */
  private currentIsEnd = false;
  /** Whether a ranged node just started or ended, so the next part printed records a point. */
  private needsPoint = false;
  /**
   * Set by a ranged node whose immediate child must not record its own range, matching the
   * translator overriding the child's range (literal array entries, `$localize` placeholders).
   */
  private suppressNextSpan = false;
  /** Leading comments are emitted before a node's start mapping, so they don't record points. */
  private inComment = false;
  private readonly points: Array<{
    line: number;
    column: number;
    span: ParseSourceSpan;
    isEnd: boolean;
  }> = [];

  constructor(indent: number) {
    super(indent);
  }

  override print(
    from: {sourceSpan?: ParseSourceSpan | null} | null,
    part: string,
    newLine: boolean = false,
  ): void {
    // An empty line is indented when its first part is printed.
    const column = this.lineIsEmpty() ? this.lineLength() : this.column;
    if (part.length > 0 && !this.inComment) {
      // Once a child prints something, it is no longer the "immediate child" to suppress.
      this.suppressNextSpan = false;
      if (this.current !== null && this.needsPoint) {
        this.record(this.current, this.line, column, this.currentIsEnd);
      }
    }
    super.print(from, part, newLine);
    // Parts can span lines, e.g. multi-line JSDoc comments.
    const lastNewline = part.lastIndexOf('\n');
    if (lastNewline === -1) {
      this.column = column + part.length;
    } else {
      for (let i = part.indexOf('\n'); i !== -1; i = part.indexOf('\n', i + 1)) {
        this.line++;
      }
      this.column = part.length - lastNewline - 1;
    }
    if (newLine) {
      this.line++;
    }
  }

  /**
   * Prints a verbatim slice of `span`'s source file, recording a mapping point at the start of
   * each interior line so downstream source-map composers see each line's original position
   * instead of resetting interior lines back to `span.start`.
   */
  printVerbatim(
    from: {sourceSpan?: ParseSourceSpan | null} | null,
    part: string,
    span: ParseSourceSpan | null,
  ): void {
    const startLine = this.line;
    const isMultiLineVerbatim =
      !this.inComment &&
      span !== null &&
      this.current === span &&
      part.includes('\n') &&
      span.start.file.content.slice(span.start.offset, span.end.offset) === part;
    this.print(from, part);
    if (!isMultiLineVerbatim) {
      return;
    }
    let lineDelta = 0;
    for (let i = part.indexOf('\n'); i !== -1; i = part.indexOf('\n', i + 1)) {
      lineDelta++;
      const lineOffset = i + 1;
      if (lineOffset >= part.length) {
        break;
      }
      const loc = new ParseLocation(
        span.start.file,
        span.start.offset + lineOffset,
        span.start.line + lineDelta,
        0,
      );
      this.record(new ParseSourceSpan(loc, loc), startLine + lineDelta, 0, false);
    }
  }

  override removeEmptyLastLine(): void {
    if (this.lineIsEmpty()) {
      this.line--;
    }
    super.removeEmptyLastLine();
  }

  override addUniqueSingleLineComment(commentText: string): void {
    const linesBefore = this.lineCount();
    super.addUniqueSingleLineComment(commentText);
    if (this.lineCount() !== linesBefore) {
      // The comment was inserted on its own line before the current one, pushing it down.
      for (const point of this.points) {
        if (point.line >= this.line) {
          point.line++;
        }
      }
      this.line++;
    }
  }

  /** Runs `fn` while printing a node that gets a source-map range of `span`. */
  withSpan(span: ParseSourceSpan | null, fn: () => void, suppressChildSpan = false): void {
    if (this.suppressNextSpan) {
      this.suppressNextSpan = false;
      span = null;
    }
    if (span === null || !span.start.file.url) {
      fn();
      return;
    }
    this.spanDepth++;
    this.current = span;
    this.currentIsEnd = false;
    this.needsPoint = true;
    this.suppressNextSpan = suppressChildSpan;
    try {
      fn();
    } finally {
      this.suppressNextSpan = false;
      this.spanDepth--;
      // Anything printed after the node maps to its end, until the next ranged node starts.
      this.current = new ParseSourceSpan(span.end, span.end);
      this.currentIsEnd = this.spanDepth === 0;
      this.needsPoint = true;
    }
  }

  /** Runs `fn` while printing leading comments, which precede a node's start mapping. */
  withComments(fn: () => void): void {
    const previous = this.inComment;
    this.inComment = true;
    try {
      fn();
    } finally {
      this.inComment = previous;
    }
  }

  /** Resolves the recorded points into offsets within the final printed `text`. */
  finish(text: string): PrintedMapping[] {
    const lineStarts = [0];
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10 /* \n */) {
        lineStarts.push(i + 1);
      }
    }
    const mappings: PrintedMapping[] = [];
    for (const {line, column, span, isEnd} of this.points) {
      if (line >= lineStarts.length) {
        continue;
      }
      mappings.push(toPrintedMapping(lineStarts[line] + column, span, isEnd));
    }
    // The end of the last ranged node, if nothing was printed after it.
    if (this.current !== null && this.needsPoint) {
      mappings.push(toPrintedMapping(text.length, this.current, this.currentIsEnd));
    }
    return mappings;
  }

  private record(span: ParseSourceSpan, line: number, column: number, isEnd: boolean): void {
    const last = this.points[this.points.length - 1];
    if (last !== undefined && last.line === line && last.column === column) {
      // Several nodes starting at the same position: the innermost one wins, as in TypeScript.
      last.span = span;
      last.isEnd = isEnd;
    } else {
      this.points.push({line, column, span, isEnd});
    }
    this.needsPoint = false;
  }

  private lineCount(): number {
    return this.lines.length;
  }
}

function toPrintedMapping(offset: number, span: ParseSourceSpan, isEnd: boolean): PrintedMapping {
  const {file, offset: sourceOffset, line, col} = span.start;
  return {
    offset,
    source: file.url,
    sourceContent: file.content || null,
    sourceOffset,
    line,
    column: col,
    ...(isEnd ? {isEnd: true} : {}),
  };
}

function withSpan(
  ctx: EmitterVisitorContext,
  span: ParseSourceSpan | null,
  fn: () => void,
  suppressChildSpan = false,
): void {
  if (ctx instanceof MappingContext) {
    ctx.withSpan(span, fn, suppressChildSpan);
  } else {
    fn();
  }
}

class EmitterVisitor extends AbstractEmitterVisitor {
  suppressLeadingColon = false;

  private readonly constVariableNames = new Set<string>();

  constructor(
    private printer: ExpressionPrinter,
    forcePrintTypes = false,
  ) {
    super(true /* printComments */, printer.emitTypes || forcePrintTypes);
  }

  withSuppressedColon(fn: () => void): void {
    const previous = this.suppressLeadingColon;
    this.suppressLeadingColon = true;
    try {
      fn();
    } finally {
      this.suppressLeadingColon = previous;
    }
  }

  override visitDeclareVarStmt(stmt: o.DeclareVarStmt, ctx: EmitterVisitorContext): void {
    // Emit the trailing `;` outside `withSpan` (matching `visitExpressionStmt`) so the closing
    // newline does not push the end mapping point onto the following statement's line.
    withSpan(ctx, stmt.sourceSpan, () => {
      const varKind = stmt.hasModifier(o.StmtModifier.Final) ? 'const' : 'let';
      this.printLeadingComments(stmt, ctx);
      ctx.print(stmt, `${varKind} `);
      if (typeof stmt.name === 'string') {
        ctx.print(stmt, stmt.name);
      } else {
        this.printDestructuringPattern(stmt, stmt.name, ctx);
      }
      stmt.type?.visitType(this, ctx);

      if (stmt.value) {
        ctx.print(stmt, ' = ');
        stmt.value.visitExpression(this, ctx);
      }
    });
    ctx.println(stmt, ';');

    if (stmt.hasModifier(o.StmtModifier.Final)) {
      if (typeof stmt.name === 'string') {
        this.constVariableNames.add(stmt.name);
      } else {
        const addNames = (pattern: o.DestructuringPattern): void => {
          if (pattern.kind === 'identifier') {
            this.constVariableNames.add(pattern.name);
          } else if (pattern.kind === 'object') {
            for (const prop of pattern.properties) {
              addNames(prop.binding);
            }
          } else {
            for (const el of pattern.elements) {
              if (el !== null) {
                addNames(el);
              }
            }
          }
        };
        addNames(stmt.name);
      }
    }
  }

  override visitBinaryOperatorExpr(ast: o.BinaryOperatorExpr, ctx: EmitterVisitorContext): void {
    super.visitBinaryOperatorExpr(ast, ctx);

    if (!this.printTypes) {
      return;
    }

    // We have some internal users who had expressions like `!a > 1` or `'str' + something ?? 'foo'`
    // which normally get flagged by TS as errors, however due to our aggressive parenthesizing
    // in TCBs were not being flagged. This logic adds a `ts-ignore` if we detect cases like that,
    // because we emit expressions in runtime code (more or less) as they were written.
    if (binaryNeedsTsIgnore(ast) || (ast.isAssignment() && this.referencesConstVariable(ast.lhs))) {
      ctx.addUniqueSingleLineComment(' @ts-ignore');
    }
  }

  override visitUnaryOperatorExpr(ast: o.UnaryOperatorExpr, ctx: EmitterVisitorContext): void {
    super.visitUnaryOperatorExpr(ast, ctx);

    const isUpdate =
      ast.operator === o.UnaryOperator.Increment || ast.operator === o.UnaryOperator.Decrement;

    if (this.printTypes && isUpdate && this.referencesConstVariable(ast.expr)) {
      ctx.addUniqueSingleLineComment(' @ts-ignore');
    }
  }

  /** Whether `initialTarget` is a write to a `const` variable. */
  private referencesConstVariable(initialTarget: o.Expression): boolean {
    let target = initialTarget;

    while (target instanceof o.ParenthesizedExpr) {
      target = target.expr;
    }

    return target instanceof o.ReadVarExpr && this.constVariableNames.has(target.name);
  }

  // The nodes below are the ones ngtsc's translator attaches a source-map range to. Keep this
  // list in sync with `ExpressionTranslatorVisitor`.

  override visitReadVarExpr(ast: o.ReadVarExpr, ctx: EmitterVisitorContext): void {
    withSpan(ctx, ast.sourceSpan, () => super.visitReadVarExpr(ast, ctx));
  }

  override visitInvokeFunctionExpr(expr: o.InvokeFunctionExpr, ctx: EmitterVisitorContext): void {
    withSpan(ctx, expr.sourceSpan, () => super.visitInvokeFunctionExpr(expr, ctx));
  }

  override visitTaggedTemplateLiteralExpr(
    expr: o.TaggedTemplateLiteralExpr,
    ctx: EmitterVisitorContext,
  ): void {
    if (this.printTypes && expr.tag instanceof o.LiteralExpr) {
      ctx.addUniqueSingleLineComment(' @ts-ignore');
    }
    withSpan(ctx, expr.sourceSpan, () => super.visitTaggedTemplateLiteralExpr(expr, ctx));
  }

  override visitTemplateLiteralExpr(expr: o.TemplateLiteralExpr, ctx: EmitterVisitorContext): void {
    withSpan(ctx, expr.sourceSpan ?? expr.elements[0]?.sourceSpan ?? null, () =>
      super.visitTemplateLiteralExpr(expr, ctx),
    );
  }

  override visitTemplateLiteralElementExpr(
    expr: o.TemplateLiteralElementExpr,
    ctx: EmitterVisitorContext,
  ): void {
    withSpan(ctx, expr.sourceSpan, () => super.visitTemplateLiteralElementExpr(expr, ctx));
  }

  override visitLiteralExpr(ast: o.LiteralExpr, ctx: EmitterVisitorContext): void {
    withSpan(ctx, ast.sourceSpan, () => super.visitLiteralExpr(ast, ctx));
  }

  override visitRegularExpressionLiteral(
    ast: o.RegularExpressionLiteralExpr,
    ctx: EmitterVisitorContext,
  ): void {
    withSpan(ctx, ast.sourceSpan, () => super.visitRegularExpressionLiteral(ast, ctx));
  }

  override visitLiteralMapExpr(ast: o.LiteralMapExpr, ctx: EmitterVisitorContext): void {
    withSpan(ctx, ast.sourceSpan, () => super.visitLiteralMapExpr(ast, ctx));
  }

  protected override escapeStringOrIdentifier(input: string, alwaysQuote: boolean = true): string {
    return super.escapeStringOrIdentifier(input, alwaysQuote, true);
  }

  override visitSpreadElementExpr(ast: o.SpreadElementExpr, ctx: EmitterVisitorContext): void {
    withSpan(ctx, ast.sourceSpan, () => super.visitSpreadElementExpr(ast, ctx));
  }

  protected override printLeadingComments(
    node: {leadingComments?: o.LeadingComment[]; sourceSpan?: ParseSourceSpan | null},
    ctx: EmitterVisitorContext,
  ): void {
    if (ctx instanceof MappingContext) {
      ctx.withComments(() => super.printLeadingComments(node, ctx));
    } else {
      super.printLeadingComments(node, ctx);
    }
  }

  override visitExternalExpr(ast: o.ExternalExpr, ctx: EmitterVisitorContext): void {
    const moduleName = ast.value.moduleName;
    const symbolName = ast.value.name;

    if (moduleName) {
      const namespace = this.printer.getOrCreateNamespace(moduleName);
      // `name` is `null` when the module itself is referenced (e.g. the namespaces an HMR
      // initializer captures).
      ctx.print(
        ast,
        symbolName == null
          ? namespace
          : `${namespace}.${this.printer.rewriteSymbol(symbolName, moduleName)}`,
      );
    } else {
      ctx.print(ast, symbolName || '');
    }

    if (this.printTypes && ast.typeParams && ast.typeParams.length > 0) {
      const typeParams = ast.typeParams;
      ctx.print(ast, '<');
      this.withSuppressedColon(() => {
        this.visitAllObjects((param) => param.visitType(this, ctx), typeParams, ctx, ', ');
      });
      ctx.print(ast, '>');
    }
  }

  override visitReadPropExpr(ast: o.ReadPropExpr, ctx: EmitterVisitorContext): void {
    // Add a `ts-ignore` since `import.meta` is only valid when es2020 is enabled.
    if (
      this.printTypes &&
      ast.name === 'meta' &&
      ast.receiver instanceof o.ReadVarExpr &&
      ast.receiver.name === 'import'
    ) {
      ctx.addUniqueSingleLineComment(' @ts-ignore');
    }
    super.visitReadPropExpr(ast, ctx);
  }

  override visitDynamicImportExpr(ast: o.DynamicImportExpr, ctx: EmitterVisitorContext): void {
    if (ast.urlComment == null) {
      super.visitDynamicImportExpr(ast, ctx);
      return;
    }

    this.printLeadingComments(ast, ctx);
    ctx.print(ast, `import(/* ${ast.urlComment} */ `);

    const url = typeof ast.url === 'string' ? o.literal(ast.url) : ast.url;
    url.visitExpression(this, ctx);

    ctx.print(ast, `)`);
  }

  override visitLocalizedString(ast: o.LocalizedString, ctx: EmitterVisitorContext): void {
    // Ranges follow the translator: the tagged template gets the message's span, the template
    // literal the head part's span, each middle/tail part its own span (its node starts at the
    // `}` closing the placeholder) and each placeholder expression the placeholder's span.
    withSpan(ctx, ast.sourceSpan, () => {
      this.printLeadingComments(ast, ctx);
      ctx.print(ast, '$localize ');
      const head = ast.serializeI18nHead();
      const count = ast.expressions.length;
      withSpan(ctx, head.range, () => {
        ctx.print(ast, '`' + head.raw + (count > 0 ? '${' : '`'));
        for (let i = 0; i < count; i++) {
          const expr = ast.expressions[i] || o.literal('');
          withSpan(
            ctx,
            ast.getPlaceholderSourceSpan(i),
            () => expr.visitExpression(this, ctx),
            /* suppressChildSpan */ true,
          );
          const part = ast.serializeI18nTemplatePart(i + 1);
          withSpan(ctx, part.range, () => {
            ctx.print(ast, '}' + part.raw + (i < count - 1 ? '${' : '`'));
          });
        }
      });
    });
  }

  override visitLiteralArrayExpr(ast: o.LiteralArrayExpr, ctx: EmitterVisitorContext): void {
    this.printLeadingComments(ast, ctx);
    ctx.print(ast, '[');
    for (let i = 0; i < ast.entries.length; i++) {
      const entry = ast.entries[i];
      const hasLeadingComments =
        entry.leadingComments !== undefined && entry.leadingComments.length > 0;
      if (i > 0) {
        ctx.print(ast, ',', hasLeadingComments);
        if (!hasLeadingComments) {
          ctx.print(ast, ' ');
        }
      } else if (hasLeadingComments) {
        // First entry: break after `[` so the comment isn't inlined with the entry.
        ctx.println(ast);
      }
      // The translator maps each entry to the array's span, in place of the entry's own range.
      withSpan(
        ctx,
        ast.sourceSpan,
        () => entry.visitExpression(this, ctx),
        /* suppressChildSpan */ true,
      );
    }
    ctx.print(ast, ']');
  }

  override visitBuiltinType(type: o.BuiltinType, ctx: EmitterVisitorContext): void {
    if (!this.printTypes) {
      return;
    }
    if (type.name === o.BuiltinTypeName.Inferred) {
      return;
    }
    let typeStr = 'any';
    switch (type.name) {
      case o.BuiltinTypeName.Bool:
        typeStr = 'boolean';
        break;
      case o.BuiltinTypeName.Dynamic:
        typeStr = 'any';
        break;
      case o.BuiltinTypeName.Int:
      case o.BuiltinTypeName.Number:
        typeStr = 'number';
        break;
      case o.BuiltinTypeName.String:
        typeStr = 'string';
        break;
      case o.BuiltinTypeName.None:
        typeStr = 'never';
        break;
      case o.BuiltinTypeName.Function:
        typeStr = 'Function';
        break;
    }
    if (this.suppressLeadingColon) {
      ctx.print(null, typeStr);
    } else {
      ctx.print(null, `: ${typeStr}`);
    }
  }

  override visitExpressionType(type: o.ExpressionType, ctx: EmitterVisitorContext): void {
    if (!this.printTypes) {
      return;
    }
    if (!this.suppressLeadingColon) {
      ctx.print(null, ': ');
    }
    type.value.visitExpression(this, ctx);

    if (type.typeParams && type.typeParams.length > 0) {
      const typeParams = type.typeParams;
      ctx.print(null, '<');
      this.withSuppressedColon(() => {
        this.visitAllObjects((param) => param.visitType(this, ctx), typeParams, ctx, ', ');
      });
      ctx.print(null, '>');
    }
  }

  override visitArrayType(type: o.ArrayType, ctx: EmitterVisitorContext): void {
    if (!this.printTypes) {
      return;
    }
    if (!this.suppressLeadingColon) {
      ctx.print(null, ': ');
    }
    this.withSuppressedColon(() => {
      type.of.visitType(this, ctx);
    });
    ctx.print(null, '[]');
  }

  override visitMapType(type: o.MapType, ctx: EmitterVisitorContext): void {
    if (!this.printTypes) {
      return;
    }
    if (this.suppressLeadingColon) {
      ctx.print(null, '{ [key: string]: ');
    } else {
      ctx.print(null, ': { [key: string]: ');
    }
    this.withSuppressedColon(() => {
      if (type.valueType) {
        type.valueType.visitType(this, ctx);
      } else {
        ctx.print(null, 'unknown');
      }
    });
    ctx.print(null, '; }');
  }

  override visitWrappedNodeExpr(ast: o.WrappedNodeExpr<any>, ctx: EmitterVisitorContext): void {
    if (ast.node instanceof RawSource) {
      withSpan(ctx, ast.sourceSpan, () => {
        if (ctx instanceof MappingContext) {
          ctx.printVerbatim(ast, ast.node.source, ast.sourceSpan);
        } else {
          ctx.print(ast, ast.node.source);
        }
      });
    } else {
      throw new Error('Unsupported WrappedNodeExpr');
    }
  }

  override visitTransplantedType(): void {
    throw new Error('TransplantedType nodes are not supported');
  }

  protected override shouldParenthesize(
    expression: o.Expression,
    containingExpression: o.Expression,
  ): boolean {
    return (
      super.shouldParenthesize(expression, containingExpression) ||
      (containingExpression instanceof o.InvokeFunctionExpr &&
        expression instanceof o.WrappedNodeExpr &&
        expression.node instanceof RawSource &&
        expression.node.source.includes('=>'))
    );
  }
}
