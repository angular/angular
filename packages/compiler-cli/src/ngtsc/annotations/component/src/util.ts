/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {LegacyAnimationTriggerNames} from '@angular/compiler';
import ts from 'typescript';
import {ErrorCode, makeDiagnostic} from '../../../diagnostics';
import {isResolvedModuleWithProviders, ResolvedModuleWithProviders} from '../../ng_module';

import {Reference} from '../../../imports';
import {DeclaredAnimationTrigger} from '../../../metadata';
import {
  DynamicValue,
  ForeignFunctionResolver,
  PartialEvaluator,
  ResolvedValue,
  ResolvedValueMap,
  SyntheticValue,
} from '../../../partial_evaluator';
import {ClassDeclaration, isNamedClassDeclaration, ReflectionHost} from '../../../reflection';
import {
  createValueHasWrongTypeError,
  getOriginNodeForDiagnostics,
  unwrapExpression,
} from '../../common';
import {ForeignComponentMeta} from './metadata';

/**
 * Collect the animation names from the static evaluation result.
 * @param value the static evaluation result of the animations
 * @param legacyAnimationTriggerNames the animation names collected and whether some names could not be
 *     statically evaluated.
 */
export function collectLegacyAnimationNames(
  value: ResolvedValue,
  legacyAnimationTriggerNames: LegacyAnimationTriggerNames,
) {
  if (value instanceof Map) {
    const name = value.get('name');
    if (typeof name === 'string') {
      legacyAnimationTriggerNames.staticTriggerNames.push(name);
    } else {
      legacyAnimationTriggerNames.includesDynamicAnimations = true;
    }
  } else if (Array.isArray(value)) {
    for (const resolvedValue of value) {
      collectLegacyAnimationNames(resolvedValue, legacyAnimationTriggerNames);
    }
  } else {
    legacyAnimationTriggerNames.includesDynamicAnimations = true;
  }
}

export function isLegacyAngularAnimationsReference(
  reference: Reference,
  symbolName: string,
): boolean {
  return (
    reference.ownedByModuleGuess === '@angular/animations' && reference.debugName === symbolName
  );
}

export const legacyAnimationTriggerResolver: ForeignFunctionResolver = (
  fn,
  node,
  resolve,
  unresolvable,
) => {
  const animationTriggerMethodName = 'trigger';
  if (!isLegacyAngularAnimationsReference(fn, animationTriggerMethodName)) {
    return unresolvable;
  }
  const triggerNameExpression = node.arguments[0];
  if (!triggerNameExpression) {
    return unresolvable;
  }
  const res = new Map<string, ResolvedValue>();
  res.set('name', resolve(triggerNameExpression));
  res.set('node', new SyntheticValue(node));
  return res;
};

/**
 * Determines if an expression referencing an animations array *might* be coming from a shared
 * (exported or imported) variable.
 */
function isPotentialSharedAnimationArray(expr: ts.Expression, reflector: ReflectionHost): boolean {
  const unwrapped = unwrapExpression(expr);
  if (!ts.isIdentifier(unwrapped)) {
    return true;
  }

  const decl = reflector.getDeclarationOfIdentifier(unwrapped);
  if (decl === null || decl.viaModule !== null) {
    return true;
  }

  if (decl.node.getSourceFile() !== unwrapped.getSourceFile()) {
    return true;
  }

  let current: ts.Node | null = decl.node;
  while (current !== null) {
    if (ts.isVariableStatement(current)) {
      return !!current.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    }
    current = current.parent ?? null;
  }

  return true;
}

function collectTriggersFromResolvedValue(
  value: ResolvedValue,
  fallbackNode: ts.Expression,
  isPotentialShared: boolean,
  sourceFile: ts.SourceFile,
  out: DeclaredAnimationTrigger[],
): void {
  if (value instanceof Map) {
    const name = value.get('name');
    if (typeof name === 'string') {
      const nodeVal = value.get('node');
      const triggerNode =
        nodeVal instanceof SyntheticValue &&
        ts.isCallExpression(nodeVal.value as ts.Node) &&
        (nodeVal.value as ts.CallExpression).getSourceFile() === sourceFile
          ? (nodeVal.value as ts.CallExpression)
          : fallbackNode;
      out.push({name, node: triggerNode, isPotentialShared});
    }
  } else if (Array.isArray(value)) {
    for (const item of value) {
      collectTriggersFromResolvedValue(item, fallbackNode, isPotentialShared, sourceFile, out);
    }
  }
}

/**
 * Collects statically-evaluated legacy animation triggers declared in `@Component.animations`,
 * along with the AST node in the component file to anchor diagnostics on and whether each trigger
 * may originate from a shared (exported or imported) animations array.
 */
export function collectDeclaredAnimationTriggers(
  animationExpression: ts.Expression,
  evaluator: PartialEvaluator,
  reflector: ReflectionHost,
): DeclaredAnimationTrigger[] {
  const triggers: DeclaredAnimationTrigger[] = [];
  const sourceFile = animationExpression.getSourceFile();

  const visitArray = (arrayExpr: ts.ArrayLiteralExpression): void => {
    for (const elem of arrayExpr.elements) {
      if (ts.isSpreadElement(elem)) {
        const resolved = evaluator.evaluate(elem.expression, legacyAnimationTriggerResolver);
        const isShared = isPotentialSharedAnimationArray(elem.expression, reflector);
        collectTriggersFromResolvedValue(resolved, elem.expression, isShared, sourceFile, triggers);
        continue;
      }

      const unwrappedElem = unwrapExpression(elem);
      if (ts.isArrayLiteralExpression(unwrappedElem)) {
        visitArray(unwrappedElem);
        continue;
      }

      const resolved = evaluator.evaluate(elem, legacyAnimationTriggerResolver);
      if (resolved instanceof Map) {
        const name = resolved.get('name');
        if (typeof name === 'string') {
          triggers.push({name, node: elem, isPotentialShared: false});
        }
      } else if (Array.isArray(resolved)) {
        const isShared = isPotentialSharedAnimationArray(elem, reflector);
        collectTriggersFromResolvedValue(resolved, elem, isShared, sourceFile, triggers);
      }
    }
  };

  const unwrapped = unwrapExpression(animationExpression);
  if (ts.isArrayLiteralExpression(unwrapped)) {
    visitArray(unwrapped);
  } else {
    const resolved = evaluator.evaluate(animationExpression, legacyAnimationTriggerResolver);
    const isShared = isPotentialSharedAnimationArray(animationExpression, reflector);
    collectTriggersFromResolvedValue(resolved, animationExpression, isShared, sourceFile, triggers);
  }

  return triggers;
}

/**
 * Extracts legacy animation trigger names referenced in a component's host properties or listeners.
 */
export function extractHostAnimationTriggerNames(host: {
  properties: Record<string, string>;
  listeners: Record<string, string>;
}): Set<string> | null {
  let used: Set<string> | null = null;
  for (const key of Object.keys(host.properties)) {
    if (key.startsWith('@')) {
      used ??= new Set();
      used.add(key.slice(1));
    }
  }
  for (const key of Object.keys(host.listeners)) {
    if (key.startsWith('@')) {
      const dotIndex = key.indexOf('.');
      const name = dotIndex === -1 ? key.slice(1) : key.slice(1, dotIndex);
      used ??= new Set();
      used.add(name);
    }
  }
  return used;
}

export interface FlattenedImports {
  imports: Reference<ClassDeclaration>[];
  importsByBlock: Map<string, Reference<ClassDeclaration>[]> | null;
  diagnostics: ts.Diagnostic[];
}

export function validateAndFlattenComponentImports(
  imports: ResolvedValue,
  expr: ts.Expression,
  isDeferred: boolean,
): FlattenedImports {
  const flattened: Reference<ClassDeclaration>[] = [];
  const diagnostics: ts.Diagnostic[] = [];
  let importsByBlock: Map<string, Reference<ClassDeclaration>[]> | null = null;

  const errorMessage = isDeferred
    ? `'deferredImports' must be an object mapping block names to dependency arrays.`
    : `'imports' must be an array of components, directives, pipes, or NgModules.`;

  if (isDeferred) {
    if (imports instanceof Map) {
      importsByBlock = new Map();
      for (const [blockName, blockValue] of imports.entries()) {
        let propExpr = expr;
        if (ts.isObjectLiteralExpression(expr)) {
          const prop = expr.properties.find(
            (p) =>
              ts.isPropertyAssignment(p) &&
              (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
              p.name.text === blockName,
          );
          if (prop && ts.isPropertyAssignment(prop)) {
            propExpr = prop.initializer;
          }
        }

        const {imports: blockImports, diagnostics: blockDiagnostics} =
          validateAndFlattenComponentImports(blockValue, propExpr, false);

        diagnostics.push(...blockDiagnostics);
        for (const blockImport of blockImports) {
          if (!flattened.some((existing) => existing.node === blockImport.node)) {
            flattened.push(blockImport);
          }
        }
        importsByBlock.set(blockName, blockImports);
      }
      return {imports: flattened, importsByBlock, diagnostics};
    } else {
      const error = createValueHasWrongTypeError(expr, imports, errorMessage).toDiagnostic();
      return {
        imports: [],
        importsByBlock: null,
        diagnostics: [error],
      };
    }
  }

  if (!Array.isArray(imports)) {
    const error = createValueHasWrongTypeError(expr, imports, errorMessage).toDiagnostic();
    return {
      imports: [],
      importsByBlock: null,
      diagnostics: [error],
    };
  }

  for (let i = 0; i < imports.length; i++) {
    const ref = imports[i];
    let refExpr = expr;
    if (
      ts.isArrayLiteralExpression(expr) &&
      expr.elements.length === imports.length &&
      !expr.elements.some(ts.isSpreadAssignment)
    ) {
      refExpr = expr.elements[i];
    }

    if (Array.isArray(ref)) {
      const {imports: childImports, diagnostics: childDiagnostics} =
        validateAndFlattenComponentImports(ref, refExpr, isDeferred);
      flattened.push(...childImports);
      diagnostics.push(...childDiagnostics);
    } else if (ref instanceof Reference) {
      if (isNamedClassDeclaration(ref.node)) {
        flattened.push(ref as Reference<ClassDeclaration>);
      } else {
        diagnostics.push(
          createValueHasWrongTypeError(
            ref.getOriginForDiagnostics(expr),
            ref,
            errorMessage,
          ).toDiagnostic(),
        );
      }
    } else if (isLikelyModuleWithProviders(ref)) {
      let origin = expr;
      if (ref instanceof SyntheticValue) {
        // The `ModuleWithProviders` type originated from a foreign function declaration, in which
        // case the original foreign call is available which is used to get a more accurate origin
        // node that points at the specific call expression.
        origin = getOriginNodeForDiagnostics(ref.value.mwpCall, expr);
      }
      diagnostics.push(
        makeDiagnostic(
          ErrorCode.COMPONENT_UNKNOWN_IMPORT,
          origin,
          `Component imports contains a ModuleWithProviders value, likely the result of a 'Module.forRoot()'-style call. ` +
            `These calls are not used to configure components and are not valid in standalone component imports - ` +
            `consider importing them in the application bootstrap instead.`,
        ),
      );
    } else {
      const {node: diagnosticNode, value: diagnosticValue} = getDiagnosticOrigin(
        ref,
        expr,
        refExpr,
        imports,
      );

      diagnostics.push(
        createValueHasWrongTypeError(diagnosticNode, diagnosticValue, errorMessage).toDiagnostic(),
      );
    }
  }

  return {imports: flattened, importsByBlock, diagnostics};
}

export function extractForeignImportsFromAst(expr: ts.Expression): {
  foreignImports: ForeignComponentMeta[];
  diagnostics: ts.Diagnostic[];
} {
  const foreignImports: ForeignComponentMeta[] = [];
  const diagnostics: ts.Diagnostic[] = [];

  const unwrappedExpr = unwrapExpression(expr);
  if (!ts.isArrayLiteralExpression(unwrappedExpr)) {
    diagnostics.push(
      makeDiagnostic(
        ErrorCode.VALUE_HAS_WRONG_TYPE,
        expr,
        `'foreignImports' must be an array of foreign imports, e.g. 'foreignImports: [myImport(MyComponent)]'.`,
      ),
    );
    return {foreignImports, diagnostics};
  }

  for (const element of unwrappedExpr.elements) {
    const unwrappedEl = unwrapExpression(element);
    if (!ts.isCallExpression(unwrappedEl)) {
      diagnostics.push(
        makeDiagnostic(
          ErrorCode.VALUE_HAS_WRONG_TYPE,
          element,
          `Each foreign import must be a call expression, e.g. 'myImport(MyComponent)'.`,
        ),
      );
      continue;
    }

    const callee = unwrapExpression(unwrappedEl.expression);
    if (!ts.isIdentifier(callee)) {
      diagnostics.push(
        makeDiagnostic(
          ErrorCode.VALUE_HAS_WRONG_TYPE,
          unwrappedEl.expression,
          `The foreign import function must be a simple identifier, e.g. 'myImport(MyComponent)'.`,
        ),
      );
      continue;
    }

    if (unwrappedEl.arguments.length !== 1) {
      diagnostics.push(
        makeDiagnostic(
          ErrorCode.VALUE_HAS_WRONG_TYPE,
          element,
          `Foreign import calls must receive exactly one argument, e.g. 'myImport(MyComponent)'.`,
        ),
      );
      continue;
    }

    const arg = unwrapExpression(unwrappedEl.arguments[0]);
    if (!ts.isIdentifier(arg)) {
      diagnostics.push(
        makeDiagnostic(
          ErrorCode.VALUE_HAS_WRONG_TYPE,
          unwrappedEl.arguments[0],
          `The component reference passed to the foreign import must be a simple identifier, e.g. 'myImport(MyComponent)'.`,
        ),
      );
      continue;
    }

    foreignImports.push({
      name: arg.text,
      rawExpression: element,
    });
  }

  return {foreignImports, diagnostics};
}

/**
 * Reporting a diagnostic on the entire array can be noisy, especially if the user has a
 * large array. Attempt to determine the most accurate position within the array expression to report the
 * diagnostic on.
 */
function getDiagnosticOrigin(
  ref: ResolvedValue,
  expr: ts.Expression,
  refExpr: ts.Expression,
  fallbackValue: ResolvedValue,
): {node: ts.Node; value: ResolvedValue} {
  if (ref instanceof DynamicValue && isWithinExpression(ref.node, expr)) {
    // Use the dynamic value position itself if it occurs within the expression.
    return {node: ref.node, value: ref};
  } else if (refExpr !== expr) {
    // The reference comes from a specific element in `expr`, so use that element to report the diagnostic on.
    return {node: refExpr, value: ref};
  } else {
    return {node: expr, value: fallbackValue};
  }
}

function isWithinExpression(node: ts.Node, expr: ts.Expression): boolean {
  let current: ts.Node | undefined = node;
  while (current !== undefined) {
    if (current === expr) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

/**
 * Inspects `value` to determine if it resembles a `ModuleWithProviders` value. This is an
 * approximation only suitable for error reporting as any resolved object with an `ngModule`
 * key is considered a `ModuleWithProviders`.
 */
function isLikelyModuleWithProviders(
  value: ResolvedValue,
): value is SyntheticValue<ResolvedModuleWithProviders> | ResolvedValueMap {
  if (value instanceof SyntheticValue && isResolvedModuleWithProviders(value)) {
    // This is a `ModuleWithProviders` as extracted from a foreign function call.
    return true;
  }

  if (value instanceof Map && value.has('ngModule')) {
    // A resolved `Map` with `ngModule` property would have been extracted from locally declared
    // functions that return a `ModuleWithProviders` object.
    return true;
  }

  return false;
}
