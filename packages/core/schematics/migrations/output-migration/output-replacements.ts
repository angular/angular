/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import ts from 'typescript';

import {ImportManager} from '@angular/compiler-cli/private/migrations';
import {
  ProgramInfo,
  ProjectFile,
  projectFile,
  ProjectFileID,
  Replacement,
  TextUpdate,
} from '../../utils/tsurge';
import {applyImportManagerChanges} from '../../utils/tsurge/helpers/apply_import_manager';
import {AbsoluteSourceSpan} from '@angular/compiler';

const printer = ts.createPrinter();

/**
 * Gets the payload type arguments of an `EventEmitter` output declaration,
 * either from its initializer or from its type annotation.
 */
export function getPayloadTypes(
  node: ts.PropertyDeclaration,
): ts.NodeArray<ts.TypeNode> | undefined {
  if (node.initializer && ts.isNewExpression(node.initializer) && node.initializer.typeArguments) {
    return node.initializer.typeArguments;
  }
  if (node.type && ts.isTypeReferenceNode(node.type) && node.type.typeArguments) {
    return ts.factory.createNodeArray(node.type.typeArguments);
  }
  return undefined;
}

export function calculateDeclarationReplacement(
  info: ProgramInfo,
  node: ts.PropertyDeclaration,
  aliasParam?: string,
  fallbackPayloadType?: ts.TypeNode,
): Replacement {
  const sf = node.getSourceFile();

  let payloadTypes = getPayloadTypes(node);
  if (payloadTypes === undefined && fallbackPayloadType !== undefined) {
    payloadTypes = ts.factory.createNodeArray([fallbackPayloadType]);
  }

  const outputCall = ts.factory.createCallExpression(
    ts.factory.createIdentifier('output'),
    payloadTypes,
    aliasParam !== undefined
      ? [
          ts.factory.createObjectLiteralExpression(
            [
              ts.factory.createPropertyAssignment(
                'alias',
                ts.factory.createStringLiteral(aliasParam, true),
              ),
            ],
            false,
          ),
        ]
      : [],
  );

  const existingModifiers = (node.modifiers ?? []).filter(
    (modifier) => !ts.isDecorator(modifier) && modifier.kind !== ts.SyntaxKind.ReadonlyKeyword,
  );

  const updatedOutputDeclaration = ts.factory.createPropertyDeclaration(
    // Think: this logic of dealing with modifiers is applicable to all signal-based migrations
    ts.factory.createNodeArray([
      ...existingModifiers,
      ts.factory.createModifier(ts.SyntaxKind.ReadonlyKeyword),
    ]),
    node.name,
    undefined,
    undefined,
    outputCall,
  );

  return prepareTextReplacementForNode(
    info,
    node,
    printer.printNode(ts.EmitHint.Unspecified, updatedOutputDeclaration, sf),
  );
}

export function calculateImportReplacements(
  info: ProgramInfo,
  sourceFiles: Set<ts.SourceFile>,
  migratedDeclarations: Set<ts.PropertyDeclaration>,
  checker: ts.TypeChecker,
): Record<
  ProjectFileID,
  {
    add: Replacement[];
    addAndRemove: Replacement[];
  }
> {
  const importReplacements: Record<
    ProjectFileID,
    {add: Replacement[]; addAndRemove: Replacement[]}
  > = {};

  for (const sf of sourceFiles) {
    const importManager = new ImportManager();

    const addOnly: Replacement[] = [];
    const addRemove: Replacement[] = [];
    const file = projectFile(sf, info);

    importManager.addImport({
      requestedFile: sf,
      exportModuleSpecifier: '@angular/core',
      exportSymbolName: 'output',
    });
    applyImportManagerChanges(importManager, addOnly, [sf], info);

    const stillUsedSymbols = getRemovableCoreSymbolsStillUsed(sf, migratedDeclarations, checker);
    for (const symbolName of REMOVABLE_CORE_SYMBOLS) {
      if (!stillUsedSymbols.has(symbolName)) {
        importManager.removeImport(sf, symbolName, '@angular/core');
      }
    }
    applyImportManagerChanges(importManager, addRemove, [sf], info);

    importReplacements[file.id] = {
      add: addOnly,
      addAndRemove: addRemove,
    };
  }

  return importReplacements;
}

/** `@angular/core` symbols whose import may become unused once outputs are migrated. */
const REMOVABLE_CORE_SYMBOLS = ['Output', 'EventEmitter'];

/**
 * Gets which of the `REMOVABLE_CORE_SYMBOLS` are still referenced in the file
 * once the given declarations are migrated. Only the payload types of the
 * migrated declarations are kept by the migration, so their other parts
 * (e.g. the `@Output` decorator or the `EventEmitter` initializer) are skipped.
 */
function getRemovableCoreSymbolsStillUsed(
  sf: ts.SourceFile,
  migratedDeclarations: Set<ts.PropertyDeclaration>,
  checker: ts.TypeChecker,
): Set<string> {
  const usedSymbols = new Set<string>();

  // Symbols imported from `@angular/core` to look for, keyed by their local name.
  const watchedImports = new Map<string, {exportName: string; symbol: ts.Symbol}>();
  for (const statement of sf.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== '@angular/core'
    ) {
      continue;
    }
    const namedBindings = statement.importClause?.namedBindings;
    if (namedBindings === undefined || !ts.isNamedImports(namedBindings)) {
      continue;
    }
    for (const element of namedBindings.elements) {
      const exportName = (element.propertyName ?? element.name).text;
      const symbol = checker.getSymbolAtLocation(element.name);
      if (REMOVABLE_CORE_SYMBOLS.includes(exportName) && symbol !== undefined) {
        watchedImports.set(element.name.text, {exportName, symbol});
      }
    }
  }

  const visit = (node: ts.Node) => {
    if (watchedImports.size === 0 || ts.isImportDeclaration(node)) {
      return;
    }

    if (ts.isPropertyDeclaration(node) && migratedDeclarations.has(node)) {
      getPayloadTypes(node)?.forEach(visit);
      return;
    }

    if (ts.isIdentifier(node)) {
      const watchedImport = watchedImports.get(node.text);
      if (watchedImport !== undefined && getLocalSymbol(node, checker) === watchedImport.symbol) {
        usedSymbols.add(watchedImport.exportName);
        watchedImports.delete(node.text);
      }
      return;
    }

    ts.forEachChild(node, visit);
  };

  ts.forEachChild(sf, visit);
  return usedSymbols;
}

/**
 * Gets the local symbol an identifier refers to, accounting for shorthand
 * properties (`{EventEmitter}`) and export specifiers (`export {EventEmitter}`).
 */
function getLocalSymbol(node: ts.Identifier, checker: ts.TypeChecker): ts.Symbol | undefined {
  const parent = node.parent;
  if (ts.isShorthandPropertyAssignment(parent) && parent.name === node) {
    return checker.getShorthandAssignmentValueSymbol(parent);
  }
  if (ts.isExportSpecifier(parent) && (parent.propertyName ?? parent.name) === node) {
    return checker.getExportSpecifierLocalTargetSymbol(parent);
  }
  return checker.getSymbolAtLocation(node);
}

export function calculateNextFnReplacement(info: ProgramInfo, node: ts.MemberName): Replacement {
  return prepareTextReplacementForNode(info, node, 'emit');
}

export function calculateNextFnReplacementInTemplate(
  file: ProjectFile,
  span: AbsoluteSourceSpan,
): Replacement {
  return prepareTextReplacement(file, 'emit', span.start, span.end);
}

export function calculateNextFnReplacementInHostBinding(
  file: ProjectFile,
  offset: number,
  span: AbsoluteSourceSpan,
): Replacement {
  return prepareTextReplacement(file, 'emit', offset + span.start, offset + span.end);
}

export function calculateCompleteCallReplacement(
  info: ProgramInfo,
  node: ts.ExpressionStatement,
): Replacement {
  return prepareTextReplacementForNode(info, node, '', node.getFullStart());
}

export function calculatePipeCallReplacement(
  info: ProgramInfo,
  node: ts.CallExpression,
): Replacement[] {
  if (ts.isPropertyAccessExpression(node.expression)) {
    const sf = node.getSourceFile();
    const importManager = new ImportManager();

    const outputToObservableIdent = importManager.addImport({
      requestedFile: sf,
      exportModuleSpecifier: '@angular/core/rxjs-interop',
      exportSymbolName: 'outputToObservable',
    });
    const toObsCallExp = ts.factory.createCallExpression(outputToObservableIdent, undefined, [
      node.expression.expression,
    ]);
    const pipePropAccessExp = ts.factory.updatePropertyAccessExpression(
      node.expression,
      toObsCallExp,
      node.expression.name,
    );
    const pipeCallExp = ts.factory.updateCallExpression(
      node,
      pipePropAccessExp,
      [],
      node.arguments,
    );

    const replacements = [
      prepareTextReplacementForNode(
        info,
        node,
        printer.printNode(ts.EmitHint.Unspecified, pipeCallExp, sf),
      ),
    ];

    applyImportManagerChanges(importManager, replacements, [sf], info);

    return replacements;
  } else {
    // TODO: assert instead?
    throw new Error(
      `Unexpected call expression for .pipe - expected a property access but got "${node.getText()}"`,
    );
  }
}

function prepareTextReplacementForNode(
  info: ProgramInfo,
  node: ts.Node,
  replacement: string,
  start?: number,
): Replacement {
  const sf = node.getSourceFile();
  return new Replacement(
    projectFile(sf, info),
    new TextUpdate({
      position: start ?? node.getStart(),
      end: node.getEnd(),
      toInsert: replacement,
    }),
  );
}

function prepareTextReplacement(
  file: ProjectFile,
  replacement: string,
  start: number,
  end: number,
): Replacement {
  return new Replacement(
    file,
    new TextUpdate({
      position: start,
      end: end,
      toInsert: replacement,
    }),
  );
}
