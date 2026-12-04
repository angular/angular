/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import ts from 'typescript';
import {
  ReflectionHost,
  ClassDeclaration,
  Decorator,
  getAngularDecorators,
  Reference,
  DtsMetadataReader,
} from '@angular/compiler-cli/private/migrations';

import {ProgramInfo, projectFile} from '../../utils/tsurge';
import {
  ClassFieldDescriptor,
  ClassFieldUniqueKey,
} from '../signal-migration/src/passes/reference_resolution/known_fields';
import {
  HostBindingReference,
  TemplateReference,
} from '../signal-migration/src/passes/reference_resolution/reference_kinds';
import {AST, Call, PropertyRead, SafeCall, SafePropertyRead} from '@angular/compiler';

/** Type describing an extracted output query that can be migrated. */
export interface ExtractedOutput {
  id: ClassFieldUniqueKey;
  aliasParam?: ts.Expression;
}

export function isOutputDeclarationEligibleForMigration(node: ts.PropertyDeclaration): boolean {
  return (
    node.initializer !== undefined &&
    ts.isNewExpression(node.initializer) &&
    ts.isIdentifier(node.initializer.expression) &&
    node.initializer.expression.text === 'EventEmitter'
  );
}

function isPotentialOutputCallUsage(node: ts.Node, name: string): node is ts.CallExpression {
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.name)
  ) {
    return node.expression?.name.text === name;
  } else {
    return false;
  }
}

export function isPotentialPipeCallUsage(node: ts.Node): node is ts.CallExpression {
  return isPotentialOutputCallUsage(node, 'pipe');
}

export function isPotentialNextCallUsage(node: ts.Node): node is ts.CallExpression {
  return isPotentialOutputCallUsage(node, 'next');
}

export function isPotentialCompleteCallUsage(node: ts.Node): node is ts.CallExpression {
  return isPotentialOutputCallUsage(node, 'complete');
}

export function isTargetOutputDeclaration(
  node: ts.Node,
  checker: ts.TypeChecker,
  reflector: ReflectionHost,
  dtsReader: DtsMetadataReader,
): ts.PropertyDeclaration | null {
  const targetSymbol = checker.getSymbolAtLocation(node);
  if (targetSymbol !== undefined) {
    const propertyDeclaration = getTargetPropertyDeclaration(targetSymbol);
    if (
      propertyDeclaration !== null &&
      isOutputDeclaration(propertyDeclaration, reflector, dtsReader)
    ) {
      return propertyDeclaration;
    }
  }
  return null;
}

/** Gets whether the given property is an Angular `@Output`. */
function isOutputDeclaration(
  node: ts.PropertyDeclaration,
  reflector: ReflectionHost,
  dtsReader: DtsMetadataReader,
): boolean {
  // `.d.ts` file, so we check the `static ecmp` metadata on the `declare class`.
  if (node.getSourceFile().isDeclarationFile) {
    if (
      !ts.isIdentifier(node.name) ||
      !ts.isClassDeclaration(node.parent) ||
      node.parent.name === undefined
    ) {
      return false;
    }

    const ref = new Reference(node.parent as ClassDeclaration);
    const directiveMeta = dtsReader.getDirectiveMetadata(ref);
    return !!directiveMeta?.outputs.getByClassPropertyName(node.name.text);
  }

  // `.ts` file, so we check for the `@Output()` decorator.
  return getOutputDecorator(node, reflector) !== null;
}

export function getTargetPropertyDeclaration(
  targetSymbol: ts.Symbol,
): ts.PropertyDeclaration | null {
  const valDeclaration = targetSymbol.valueDeclaration;
  if (valDeclaration !== undefined && ts.isPropertyDeclaration(valDeclaration)) {
    return valDeclaration;
  }
  return null;
}

/** Returns Angular `@Output` decorator or null when a given property declaration is not an @Output */
export function getOutputDecorator(
  node: ts.PropertyDeclaration,
  reflector: ReflectionHost,
): Decorator | null {
  const decorators = reflector.getDecoratorsOfDeclaration(node);
  const ngDecorators =
    decorators !== null ? getAngularDecorators(decorators, ['Output'], /* isCore */ false) : [];

  return ngDecorators.length > 0 ? ngDecorators[0] : null;
}

// THINK: this utility + type is not specific to @Output, really, maybe move it to tsurge?
/** Computes an unique ID for a given Angular `@Output` property. */
export function getUniqueIdForProperty(
  info: ProgramInfo,
  prop: ts.PropertyDeclaration,
): ClassFieldUniqueKey {
  const id = projectFile(prop.getSourceFile(), info).id.replace(/\.d\.ts$/, '.ts');
  return `${id}@@${prop.parent.name ?? 'unknown-class'}@@${prop.name.getText()}` as ClassFieldUniqueKey;
}

export function isTestRunnerImport(node: ts.Node): boolean {
  if (ts.isImportDeclaration(node)) {
    const moduleSpecifier = node.moduleSpecifier.getText();
    return moduleSpecifier.includes('jasmine') || moduleSpecifier.includes('catalyst');
  }
  return false;
}

// TODO: code duplication with signals migration - sort it out

/**
 * Gets whether the given read is used to access
 * the specified field.
 *
 * E.g. whether `<my-read>.toArray` is detected.
 */
export function checkNonTsReferenceAccessesField(
  ref: HostBindingReference<ClassFieldDescriptor> | TemplateReference<ClassFieldDescriptor>,
  fieldName: string,
): PropertyRead | SafePropertyRead | null {
  const readFromPath = ref.from.readAstPath.at(-1);
  const parentRead = ref.from.readAstPath.at(-2);

  if (ref.from.read !== readFromPath) {
    return null;
  }
  if (
    !(parentRead instanceof PropertyRead || parentRead instanceof SafePropertyRead) ||
    parentRead.name !== fieldName
  ) {
    return null;
  }

  return parentRead;
}

/**
 * Gets whether the given reference is accessed to call the
 * specified function on it.
 *
 * E.g. whether `<my-read>.toArray()` is detected.
 */
export function checkNonTsReferenceCallsField(
  ref: TemplateReference<ClassFieldDescriptor> | HostBindingReference<ClassFieldDescriptor>,
  fieldName: string,
): PropertyRead | SafePropertyRead | null {
  const propertyAccess = checkNonTsReferenceAccessesField(ref, fieldName);
  if (propertyAccess === null) {
    return null;
  }
  const accessIdx = ref.from.readAstPath.indexOf(propertyAccess);
  if (accessIdx === -1) {
    return null;
  }
  const potentialRead = ref.from.readAstPath[accessIdx];
  if (potentialRead === undefined) {
    return null;
  }
  return potentialRead as PropertyRead | SafePropertyRead;
}

/**
 * Gets whether the given node calls `emit` or `next` with a value,
 * e.g. `this.someChange.emit(value)`. Such calls require the migrated output
 * of an untyped `EventEmitter` to keep accepting a value.
 */
export function isPotentialEmitWithValue(
  node: ts.Node,
): node is ts.CallExpression & {expression: ts.PropertyAccessExpression} {
  return (
    ts.isCallExpression(node) &&
    node.arguments.length > 0 &&
    ts.isPropertyAccessExpression(node.expression) &&
    (node.expression.name.text === 'emit' || node.expression.name.text === 'next')
  );
}

/**
 * Gets whether the given template or host binding reference calls `emit`
 * or `next` with a value, e.g. `someChange.emit($event)`.
 */
export function checkNonTsReferenceEmitsWithValue(
  ref: HostBindingReference<ClassFieldDescriptor> | TemplateReference<ClassFieldDescriptor>,
): boolean {
  for (const fnName of ['emit', 'next']) {
    const fnRead = checkNonTsReferenceAccessesField(ref, fnName);
    if (fnRead !== null) {
      const call = ref.from.readAstPath.at(-3);
      return (
        (call instanceof Call || call instanceof SafeCall) &&
        call.receiver === fnRead &&
        call.args.length > 0
      );
    }
  }
  return false;
}
