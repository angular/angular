/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {WrappedNodeExpr} from '@angular/compiler';
import ts from 'typescript';

import {getSourceFile} from '../../util/src/typescript';

import {
  AliasImportDeclaration,
  isAliasImportDeclaration,
  loadIsReferencedAliasDeclarationPatch,
  loadIsUnreferencedAliasDeclarationPatch,
} from './patch_alias_reference_resolution';

const DefaultImportDeclaration = Symbol('DefaultImportDeclaration');
const ReusedAliasImportDeclaration = Symbol('ReusedAliasImportDeclaration');

interface WithDefaultImportDeclaration {
  [DefaultImportDeclaration]?: ts.ImportDeclaration;
  [ReusedAliasImportDeclaration]?: AliasImportDeclaration;
}

/**
 * Attaches a default import declaration to `expr` to indicate the dependency of `expr` on the
 * default import.
 */
export function attachDefaultImportDeclaration(
  expr: WrappedNodeExpr<unknown>,
  importDecl: ts.ImportDeclaration,
): void {
  (expr as WithDefaultImportDeclaration)[DefaultImportDeclaration] = importDecl;
}

/**
 * Obtains the default import declaration that `expr` depends on, or `null` if there is no such
 * dependency.
 */
export function getDefaultImportDeclaration(
  expr: WrappedNodeExpr<unknown>,
): ts.ImportDeclaration | null {
  return (expr as WithDefaultImportDeclaration)[DefaultImportDeclaration] ?? null;
}

/**
 * Attaches the author's import binding to `expr` to indicate that `expr` refers to the imported
 * symbol through that binding, so that the binding has to survive emit.
 */
export function attachAliasImportDeclaration(
  expr: WrappedNodeExpr<unknown>,
  aliasDecl: AliasImportDeclaration,
): void {
  (expr as WithDefaultImportDeclaration)[ReusedAliasImportDeclaration] = aliasDecl;
}

/**
 * Obtains the import binding that `expr` refers to an imported symbol through, or `null` if it
 * does not reuse an import.
 */
export function getAliasImportDeclaration(
  expr: WrappedNodeExpr<unknown>,
): AliasImportDeclaration | null {
  return (expr as WithDefaultImportDeclaration)[ReusedAliasImportDeclaration] ?? null;
}

/**
 * TypeScript has trouble with generating default imports inside of transformers for some module
 * formats. The issue is that for the statement:
 *
 * import X from 'some/module';
 * console.log(X);
 *
 * TypeScript will not use the "X" name in generated code. For normal user code, this is fine
 * because references to X will also be renamed. However, if both the import and any references are
 * added in a transformer, TypeScript does not associate the two, and will leave the "X" references
 * dangling while renaming the import variable. The generated code looks something like:
 *
 * const module_1 = require('some/module');
 * console.log(X); // now X is a dangling reference.
 *
 * Therefore, we cannot synthetically add default imports, and must reuse the imports that users
 * include. Doing this poses a challenge for imports that are only consumed in the type position in
 * the user's code. If Angular reuses the imported symbol in a value position (for example, we
 * see a constructor parameter of type Foo and try to write "inject(Foo)") we will also end up with
 * a dangling reference, as TS will elide the import because it was only used in the type position
 * originally.
 *
 * To avoid this, the compiler must patch the emit resolver, and should only do this for imports
 * which are actually consumed. The `DefaultImportTracker` keeps track of these imports as they're
 * encountered and emitted, and implements a transform which can correctly flag the imports as
 * required.
 *
 * Non-default imports could be replaced by an inserted "import * as X" style import instead, but
 * the compiler reuses the author's named and namespace imports as well where it can, which needs
 * the same treatment.
 *
 * The opposite problem exists for imports that are only referenced from Angular decorators, or
 * (with `emitDecoratorMetadata`) from the types of the declarations that those decorate.
 * TypeScript considers such an import used, but once the compiler has removed the decorators the
 * import can be left without any reference. The tracker is told which decorators were removed, and
 * flags the imports that are no longer referred to so that they are elided.
 */
export class DefaultImportTracker {
  /**
   * A `Map` which tracks the `Set` of import bindings that generated code refers to in a given
   * file name.
   */
  private sourceFileToUsedImports = new Map<string, Set<AliasImportDeclaration>>();

  /** A `Map` which tracks the `Set` of Angular decorators that were removed in a given file name. */
  private sourceFileToRemovedDecorators = new Map<string, Set<ts.Decorator>>();

  recordUsedImport(importDecl: ts.ImportDeclaration): void {
    if (importDecl.importClause) {
      this.recordUsedAlias(importDecl.importClause);
    }
  }

  recordUsedAlias(aliasDecl: AliasImportDeclaration): void {
    addToSetInMap(this.sourceFileToUsedImports, getSourceFile(aliasDecl).fileName, aliasDecl);
  }

  recordRemovedDecorator(decorator: ts.Decorator): void {
    const original = ts.getOriginalNode(decorator, ts.isDecorator);
    addToSetInMap(this.sourceFileToRemovedDecorators, getSourceFile(original).fileName, original);
  }

  /**
   * Narrows `importDecl` down to the bindings that generated code refers to, or returns `null` if
   * none of its bindings were reused.
   */
  filterUsedImport(importDecl: ts.ImportDeclaration): ts.ImportDeclaration | null {
    const original = ts.getOriginalNode(importDecl, ts.isImportDeclaration);
    const used = this.sourceFileToUsedImports.get(getSourceFile(original).fileName);
    const clause = importDecl.importClause;
    if (used === undefined || clause === undefined) {
      return null;
    }
    const name = used.has(ts.getOriginalNode(clause, ts.isImportClause)) ? clause.name : undefined;
    let namedBindings = clause.namedBindings;
    if (namedBindings !== undefined && ts.isNamespaceImport(namedBindings)) {
      if (!used.has(ts.getOriginalNode(namedBindings, ts.isNamespaceImport))) {
        namedBindings = undefined;
      }
    } else if (namedBindings !== undefined) {
      const elements = namedBindings.elements.filter((el) =>
        used.has(ts.getOriginalNode(el, ts.isImportSpecifier)),
      );
      namedBindings =
        elements.length > 0 ? ts.factory.updateNamedImports(namedBindings, elements) : undefined;
    }
    if (name === undefined && namedBindings === undefined) {
      return null;
    }
    return ts.factory.updateImportDeclaration(
      importDecl,
      importDecl.modifiers,
      ts.factory.updateImportClause(clause, clause.phaseModifier, name, namedBindings),
      importDecl.moduleSpecifier,
      importDecl.attributes,
    );
  }

  /**
   * Get a `ts.TransformerFactory` which will preserve the imports that were previously marked as
   * used, and elide the imports that were only referenced from removed decorators.
   *
   * This transformer must run after any other transformers which call `recordUsedImport`,
   * `recordUsedAlias`, or `recordRemovedDecorator`, as well as any custom `before` transformers
   * that may synthesize references to imported symbols.
   *
   * @param checker Resolves identifiers to the imports that they refer to. Unreferenced imports
   *     are only elided when it is provided.
   */
  importPreservingTransformer(checker?: ts.TypeChecker): ts.TransformerFactory<ts.SourceFile> {
    return (context) => {
      return (sourceFile) => {
        const used = this.sourceFileToUsedImports.get(sourceFile.fileName);
        const removedDecorators = this.sourceFileToRemovedDecorators.get(sourceFile.fileName);

        if (used !== undefined) {
          const aliasesToPreserve = loadIsReferencedAliasDeclarationPatch(context);
          used.forEach((alias) => aliasesToPreserve?.add(alias));
        }

        // JSX refers to its factory without naming it, so the imports of such files are left as
        // they are.
        const isJsx = sourceFile.languageVariant === ts.LanguageVariant.JSX;
        if (checker !== undefined && removedDecorators !== undefined && !isJsx) {
          const aliasesToElide = loadIsUnreferencedAliasDeclarationPatch(context);
          if (aliasesToElide !== null) {
            const emitDecoratorMetadata =
              context.getCompilerOptions().emitDecoratorMetadata === true;
            findUnreferencedImports(
              sourceFile,
              removedDecorators,
              checker,
              emitDecoratorMetadata,
            ).forEach((alias) => aliasesToElide.add(alias));
          }
        }

        return sourceFile;
      };
    };
  }
}

type ElidableAliasDeclaration = AliasImportDeclaration | ts.ImportEqualsDeclaration;

/**
 * Finds the imports that were referenced from `removedDecorators`, and that the transformed
 * `sourceFile` no longer refers to.
 */
function findUnreferencedImports(
  sourceFile: ts.SourceFile,
  removedDecorators: ReadonlySet<ts.Decorator>,
  checker: ts.TypeChecker,
  emitDecoratorMetadata: boolean,
): Set<ElidableAliasDeclaration> {
  const candidates = new Set<ElidableAliasDeclaration>();
  const candidatesNamed = (name: string) =>
    Array.from(candidates).filter((alias) => alias.name?.text === name);

  const isElidableImport = (decl: ts.Declaration): decl is ElidableAliasDeclaration =>
    (isAliasImportDeclaration(decl) ||
      (ts.isImportEqualsDeclaration(decl) &&
        !decl.isTypeOnly &&
        !(ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Export))) &&
    getSourceFile(decl).fileName === sourceFile.fileName;

  // Resolves an identifier to the import that it refers to. An identifier that was synthesized
  // during the transform cannot be resolved, so it is assumed to refer to the import of that name.
  const importsOf = (node: ts.Identifier): ElidableAliasDeclaration[] => {
    const id = ts.getOriginalNode(node);
    if (!ts.isIdentifier(id) || id.parent === undefined) {
      return candidatesNamed(node.text);
    }
    // The symbol at the name of a shorthand property or at an export specifier is that of the
    // property or the export, rather than that of the value which it refers to.
    const {parent} = id;
    const symbol =
      ts.isShorthandPropertyAssignment(parent) && parent.name === id
        ? checker.getShorthandAssignmentValueSymbol(parent)
        : ts.isExportSpecifier(parent)
          ? checker.getExportSpecifierLocalTargetSymbol(parent)
          : checker.getSymbolAtLocation(id);
    const alias = symbol?.declarations?.find(isElidableImport);
    return alias === undefined ? [] : [alias];
  };
  const forEachImportIn = (
    node: ts.Node | undefined,
    cb: (alias: ElidableAliasDeclaration) => void,
  ): void => {
    if (node !== undefined && ts.isIdentifier(node)) {
      importsOf(node).forEach(cb);
    } else if (node !== undefined) {
      ts.forEachChild(node, (child) => forEachImportIn(child, cb));
    }
  };

  // The candidates are the imports that the removed decorators referred to, along with the imports
  // that TypeScript marked as referenced in order to emit the metadata of the decorated nodes.
  // An `import X = A.B` alias also transitively references the import at the root of its RHS (`A`).
  const addCandidate = (alias: ElidableAliasDeclaration): void => {
    if (candidates.has(alias)) {
      return;
    }
    candidates.add(alias);
    if (ts.isImportEqualsDeclaration(alias) && ts.isEntityName(alias.moduleReference)) {
      importsOf(getFirstIdentifier(alias.moduleReference)).forEach(addCandidate);
    }
  };
  for (const decorator of removedDecorators) {
    forEachImportIn(decorator, addCandidate);
    if (emitDecoratorMetadata) {
      getDecoratorMetadataTypes(decorator, checker).forEach((type) =>
        forEachImportIn(type, addCandidate),
      );
    }
  }

  // A candidate is still referenced if the transformed file refers to it as a value. Keeping an
  // `import X = A.B` alias also keeps the import at the root of its RHS (`A`).
  const visitedImportEquals = new Set<ts.ImportEqualsDeclaration>();
  const markReferenced = (alias: ElidableAliasDeclaration): void => {
    candidates.delete(alias);
    if (
      ts.isImportEqualsDeclaration(alias) &&
      !visitedImportEquals.has(alias) &&
      ts.isEntityName(alias.moduleReference)
    ) {
      visitedImportEquals.add(alias);
      importsOf(getFirstIdentifier(alias.moduleReference)).forEach(markReferenced);
    }
  };
  const visit = (node: ts.Node): void => {
    if (candidates.size === 0) {
      return;
    } else if (
      ts.isImportDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      (ts.isModuleDeclaration(node) &&
        Boolean(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Ambient)) ||
      (ts.isExportDeclaration(node) && (node.isTypeOnly || node.moduleSpecifier !== undefined)) ||
      (ts.isExportSpecifier(node) && node.isTypeOnly) ||
      (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ImplementsKeyword)
    ) {
      return;
    } else if (ts.isImportEqualsDeclaration(node)) {
      if (node.isTypeOnly) {
        return;
      }
      const original = ts.getOriginalNode(node);
      const isExported = Boolean(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export);
      if (isExported && ts.isImportEqualsDeclaration(original)) {
        candidates.delete(original);
      }
      // Exported `export import X = A.B` declarations (and any synthesized `import =`) emit a
      // runtime reference to the root of their RHS. Unexported original `import X = A.B`
      // declarations only emit if `X` itself is referenced, which `markReferenced` propagates.
      if (ts.isEntityName(node.moduleReference) && (isExported || original.parent === undefined)) {
        return visit(getFirstIdentifier(node.moduleReference));
      }
      return;
    } else if (ts.isExpressionWithTypeArguments(node)) {
      // The base of a class or an instantiation expression, which unlike other type nodes is a
      // value.
      return visit(node.expression);
    } else if (ts.isTypeNode(node)) {
      return;
    } else if (ts.isIdentifier(node)) {
      return importsOf(node).forEach(markReferenced);
    } else if (emitDecoratorMetadata && ts.isDecorator(node)) {
      const decorator = ts.getOriginalNode(node);
      if (decorator.parent === undefined) {
        // It is not known what a decorator that was created by a transform ends up decorating.
        return candidates.clear();
      }
      // The metadata of a decorator that remains refers to the types that it serializes.
      getDecoratorMetadataTypes(decorator, checker).forEach((type) =>
        forEachImportIn(type, markReferenced),
      );
    }
    // The name of a member is not a reference to an import, which a name that was created by a
    // transform (such as the `Foo` of `i1.Foo` or of `{Foo: null}`) would otherwise be mistaken
    // for.
    const memberName = getMemberName(node);
    ts.forEachChild(node, (child) => (child === memberName ? undefined : visit(child)));
  };
  visit(sourceFile);

  return candidates;
}

/**
 * Gets the identifier in `node` that names a member, as opposed to one that refers to a value: the
 * name of a property access, of a property assignment, or of a member of a class or of an object
 * literal. The name of a shorthand property does refer to a value, and a computed name is an
 * expression.
 */
function getMemberName(node: ts.Node): ts.Identifier | undefined {
  // `ts.isClassElement` also matches the methods and the accessors of an object literal.
  const name =
    ts.isPropertyAccessExpression(node) || ts.isPropertyAssignment(node) || ts.isClassElement(node)
      ? node.name
      : undefined;
  return name !== undefined && ts.isIdentifier(name) ? name : undefined;
}

/**
 * Gets the types that `emitDecoratorMetadata` may serialize on behalf of `decorator`: the type of
 * a property, the parameter and return types of a method or of an accessor pair (as an accessor
 * shares its metadata with its counterpart), and the parameter types of the constructors for a
 * class. The decorator of a parameter contributes to the metadata of its function.
 */
function getDecoratorMetadataTypes(
  decorator: ts.Node,
  checker: ts.TypeChecker,
): (ts.TypeNode | undefined)[] {
  const decorated = ts.isParameter(decorator.parent) ? decorator.parent.parent : decorator.parent;
  if (ts.isPropertyDeclaration(decorated)) {
    return [decorated.type];
  }
  const functions: readonly ts.Node[] = ts.isClassLike(decorated)
    ? decorated.members.filter(ts.isConstructorDeclaration)
    : ts.isAccessor(decorated)
      ? (checker.getSymbolAtLocation(decorated.name)?.declarations ?? [decorated])
      : [decorated];
  return functions
    .filter(ts.isFunctionLike)
    .flatMap((fn) => [...fn.parameters.map((param) => param.type), fn.type]);
}

function getFirstIdentifier(name: ts.EntityName): ts.Identifier {
  while (ts.isQualifiedName(name)) {
    name = name.left;
  }
  return name;
}

function addToSetInMap<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
  if (!map.has(key)) {
    map.set(key, new Set<V>());
  }
  map.get(key)!.add(value);
}
