/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import ts from 'typescript';

import {ReflectionHost, TypeScriptReflectionHost} from '@angular/compiler-cli/private/migrations';
import {ChangeTracker, PendingChange} from '../../utils/change_tracker';

import {findClassDeclaration} from '../../utils/typescript/class_declaration';
import {findLiteralProperty} from '../../utils/typescript/property_name';
import {
  isAngularRoutesArray,
  isProvideRouterCallExpression,
  isRouterCallExpression,
  isRouterModuleCallExpression,
  isStandaloneComponent,
} from './util';

interface RouteData {
  routeFilePath: string;
  array: ts.ArrayLiteralExpression;
}

export interface RouteMigrationData {
  path: string;
  file: string;
}

/** Import of a component that is used in a route. */
interface ComponentImport {
  /** Node that declares the local name of the component. */
  node: ts.ImportSpecifier | ts.ImportClause;
  /** Import declaration that contains the node. */
  declaration: ts.ImportDeclaration;
  /** Path that the component is imported from. */
  path: string;
  /** Name under which the component is exported. `default` for default exports. */
  exportName: string;
}

/** Component reference that was replaced with a lazy import. */
interface MigratedComponent {
  property: ts.ObjectLiteralElementLike;
  import: ComponentImport;
}

/**
 * Converts all application routes that are using standalone components to be lazy loaded.
 * @param sourceFile File that should be migrated.
 * @param program
 */
export function migrateFileToLazyRoutes(
  sourceFile: ts.SourceFile,
  program: ts.Program,
): {
  pendingChanges: PendingChange[];
  migratedRoutes: RouteMigrationData[];
  skippedRoutes: RouteMigrationData[];
} {
  const typeChecker = program.getTypeChecker();
  const reflector = new TypeScriptReflectionHost(typeChecker);
  const printer = ts.createPrinter();
  const tracker = new ChangeTracker(printer);

  const routeArraysToMigrate = findRoutesArrayToMigrate(sourceFile, typeChecker);

  if (routeArraysToMigrate.length === 0) {
    return {pendingChanges: [], skippedRoutes: [], migratedRoutes: []};
  }

  const {skippedRoutes, migratedRoutes} = migrateRoutesArray(
    routeArraysToMigrate,
    typeChecker,
    reflector,
    tracker,
  );

  return {
    pendingChanges: tracker.recordChanges().get(sourceFile) || [],
    skippedRoutes,
    migratedRoutes,
  };
}

/** Finds route object that can be migrated */
function findRoutesArrayToMigrate(sourceFile: ts.SourceFile, typeChecker: ts.TypeChecker) {
  const routesArrays: RouteData[] = [];

  const addRouteArray = (array: ts.ArrayLiteralExpression) => {
    if (!routesArrays.some((x) => x.array === array)) {
      routesArrays.push({
        routeFilePath: sourceFile.fileName,
        array,
      });
    }
  };

  sourceFile.forEachChild(function walk(node) {
    if (ts.isCallExpression(node)) {
      if (
        isRouterModuleCallExpression(node, typeChecker) ||
        isRouterCallExpression(node, typeChecker) ||
        isProvideRouterCallExpression(node, typeChecker)
      ) {
        const arg = node.arguments[0]; // ex: RouterModule.forRoot(routes) or provideRouter(routes)

        if (ts.isArrayLiteralExpression(arg) && arg.elements.length > 0) {
          // ex: inline routes array: RouterModule.forRoot([{ path: 'test', component: TestComponent }])
          addRouteArray(arg);
        } else if (ts.isIdentifier(arg)) {
          // ex: reference to routes array: RouterModule.forRoot(routes)
          // RouterModule.forRoot(routes), provideRouter(routes)
          const symbol = typeChecker.getSymbolAtLocation(arg);
          if (!symbol?.declarations) return;

          for (const declaration of symbol.declarations) {
            if (ts.isVariableDeclaration(declaration)) {
              const initializer = declaration.initializer;
              if (initializer && ts.isArrayLiteralExpression(initializer)) {
                // ex: const routes = [{ path: 'test', component: TestComponent }];
                addRouteArray(initializer);
              }
            }
          }
        }
      }
    } else if (ts.isVariableDeclaration(node)) {
      if (isAngularRoutesArray(node, typeChecker)) {
        const initializer = node.initializer;
        if (
          initializer &&
          ts.isArrayLiteralExpression(initializer) &&
          initializer.elements.length > 0
        ) {
          // ex: const routes: Routes = [{ path: 'test', component: TestComponent }];
          addRouteArray(initializer);
        }
      }
    } else if (ts.isExportAssignment(node)) {
      // Handles `export default routes`, `export default [...]` and `export default [...] as Routes`
      let expression = node.expression;

      if (ts.isAsExpression(expression)) {
        expression = expression.expression;
      }

      if (ts.isArrayLiteralExpression(expression)) {
        addRouteArray(expression);
      } else if (ts.isIdentifier(expression)) {
        manageRoutesExportedByDefault(routesArrays, typeChecker, expression, sourceFile);
      }
    } else if (ts.isExportDeclaration(node)) {
      // Handles cases like `export { routes as default }`
      if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const specifier of node.exportClause.elements) {
          if (specifier.name.text === 'default') {
            manageRoutesExportedByDefault(
              routesArrays,
              typeChecker,
              specifier.propertyName ?? specifier.name,
              sourceFile,
            );
          }
        }
      }
    }

    node.forEachChild(walk);
  });

  return routesArrays;
}

/** Migrate a routes object standalone components to be lazy loaded. */
function migrateRoutesArray(
  routesArray: RouteData[],
  typeChecker: ts.TypeChecker,
  reflector: ReflectionHost,
  tracker: ChangeTracker,
): {migratedRoutes: RouteMigrationData[]; skippedRoutes: RouteMigrationData[]} {
  const migratedRoutes: RouteMigrationData[] = [];
  const skippedRoutes: RouteMigrationData[] = [];
  const migratedComponents: MigratedComponent[] = [];

  for (const route of routesArray) {
    route.array.elements.forEach((element) => {
      if (ts.isObjectLiteralExpression(element)) {
        const {
          migratedRoutes: migrated,
          skippedRoutes: toBeSkipped,
          migratedComponents: components,
        } = migrateRoute(element, route, typeChecker, reflector, tracker);
        migratedRoutes.push(...migrated);
        skippedRoutes.push(...toBeSkipped);
        migratedComponents.push(...components);
      }
    });
  }

  removeUnusedImports(migratedComponents, tracker);

  return {migratedRoutes, skippedRoutes};
}

/**
 * Migrates a single route object and returns the results of the migration
 * It recursively migrates the children routes if they exist
 */
function migrateRoute(
  element: ts.ObjectLiteralExpression,
  route: RouteData,
  typeChecker: ts.TypeChecker,
  reflector: ReflectionHost,
  tracker: ChangeTracker,
): {
  migratedRoutes: RouteMigrationData[];
  skippedRoutes: RouteMigrationData[];
  migratedComponents: MigratedComponent[];
} {
  const skippedRoutes: RouteMigrationData[] = [];
  const migratedRoutes: RouteMigrationData[] = [];
  const migratedComponents: MigratedComponent[] = [];

  const component = findLiteralProperty(element, 'component');

  // this can be empty string or a variable that is not a string, or not present at all
  const routePath = findLiteralProperty(element, 'path')?.getText() ?? '';

  const children = findLiteralProperty(element, 'children') as ts.PropertyAssignment | undefined;

  // recursively migrate children routes first if they exist
  if (children && ts.isArrayLiteralExpression(children.initializer)) {
    for (const childRoute of children.initializer.elements) {
      if (ts.isObjectLiteralExpression(childRoute)) {
        const {
          migratedRoutes: migrated,
          skippedRoutes: toBeSkipped,
          migratedComponents: components,
        } = migrateRoute(childRoute, route, typeChecker, reflector, tracker);
        migratedRoutes.push(...migrated);
        skippedRoutes.push(...toBeSkipped);
        migratedComponents.push(...components);
      }
    }
  }

  const routeMigrationResults = {migratedRoutes, skippedRoutes, migratedComponents};

  if (!component) {
    return routeMigrationResults;
  }

  const componentDeclaration = findClassDeclaration(component, typeChecker);

  if (!componentDeclaration) {
    return routeMigrationResults;
  }

  // if component is not a standalone component, skip it
  if (!isStandaloneComponent(componentDeclaration, reflector)) {
    skippedRoutes.push({path: routePath, file: route.routeFilePath});
    return routeMigrationResults;
  }

  // if component is in the same file as the routes array, skip it
  if (componentDeclaration.getSourceFile().fileName === route.routeFilePath) {
    return routeMigrationResults;
  }

  const componentImport = findComponentImport(component, typeChecker);

  // if the component isn't imported directly (e.g. `import * as pages`), skip it
  if (!componentImport) {
    skippedRoutes.push({path: routePath, file: route.routeFilePath});
    return routeMigrationResults;
  }

  tracker.replaceNode(
    component,
    createLoadComponentPropertyAssignment(componentImport.path, componentImport.exportName),
  );
  migratedComponents.push({property: component, import: componentImport});
  migratedRoutes.push({path: routePath, file: route.routeFilePath});

  // the component was migrated, so we return the results
  return routeMigrationResults;
}

/** Finds the default or named import that provides the component of a route. */
function findComponentImport(
  component: ts.ObjectLiteralElementLike,
  typeChecker: ts.TypeChecker,
): ComponentImport | null {
  if (!ts.isPropertyAssignment(component) || !ts.isIdentifier(component.initializer)) {
    return null;
  }

  const node = typeChecker.getSymbolAtLocation(component.initializer)?.declarations?.[0];

  if (!node || (!ts.isImportSpecifier(node) && !ts.isImportClause(node))) {
    return null;
  }

  const declaration = ts.findAncestor(node, ts.isImportDeclaration);

  if (!declaration || !ts.isStringLiteral(declaration.moduleSpecifier)) {
    return null;
  }

  return {
    node,
    declaration,
    path: declaration.moduleSpecifier.text,
    exportName: ts.isImportClause(node) ? 'default' : (node.propertyName ?? node.name).text,
  };
}

/**
 * Removes the imports of the migrated components. Other symbols of the same import declarations and
 * components that are still used elsewhere in the file are preserved.
 */
function removeUnusedImports(components: MigratedComponent[], tracker: ChangeTracker): void {
  const migratedProperties = new Set<ts.Node>(components.map(({property}) => property));
  const unusedImports = new Map<ts.ImportDeclaration, Set<ts.Node>>();

  for (const {
    import: {node, declaration},
  } of components) {
    if (!isUsedOutsideOf(node.name!.text, declaration.getSourceFile(), migratedProperties)) {
      const nodes = unusedImports.get(declaration) ?? new Set();
      unusedImports.set(declaration, nodes.add(node));
    }
  }

  for (const [declaration, unused] of unusedImports) {
    const clause = declaration.importClause!;
    const name = unused.has(clause) ? undefined : clause.name;
    let namedBindings = clause.namedBindings;

    if (namedBindings && ts.isNamedImports(namedBindings)) {
      const elements = namedBindings.elements.filter((element) => !unused.has(element));
      namedBindings =
        elements.length > 0 ? ts.factory.updateNamedImports(namedBindings, elements) : undefined;
    }

    if (name || namedBindings) {
      tracker.replaceNode(
        clause,
        ts.factory.updateImportClause(clause, clause.phaseModifier, name, namedBindings),
      );
    } else {
      tracker.removeNode(declaration);
    }
  }
}

/** Checks whether an identifier is used in a file, ignoring its imports and the excluded nodes. */
function isUsedOutsideOf(
  name: string,
  sourceFile: ts.SourceFile,
  excludedNodes: Set<ts.Node>,
): boolean {
  return !!sourceFile.forEachChild(function walk(node): boolean | undefined {
    if (ts.isImportDeclaration(node) || excludedNodes.has(node)) {
      return undefined;
    }
    return (ts.isIdentifier(node) && node.text === name) || node.forEachChild(walk);
  });
}

/**
 * Generates the loadComponent property assignment for a given component.
 *
 * Example:
 * loadComponent: () => import('./path').then(m => m.componentName)
 * or
 * loadComponent: () => import('./path') // for default exports
 */
function createLoadComponentPropertyAssignment(componentImportPath: string, exportName: string) {
  return ts.factory.createPropertyAssignment(
    'loadComponent',
    ts.factory.createArrowFunction(
      undefined,
      undefined,
      [],
      undefined,
      ts.factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
      exportName === 'default'
        ? createImportCallExpression(componentImportPath) // will generate import('./path) and will skip the then() call
        : ts.factory.createCallExpression(
            // will generate import('./path).then(m => m.componentName)
            ts.factory.createPropertyAccessExpression(
              createImportCallExpression(componentImportPath),
              'then',
            ),
            undefined,
            [createImportThenCallExpression(exportName)],
          ),
    ),
  );
}

const manageRoutesExportedByDefault = (
  routesArrays: RouteData[],
  typeChecker: ts.TypeChecker,
  expression: ts.Expression,
  sourceFile: ts.SourceFile,
) => {
  const symbol = typeChecker.getSymbolAtLocation(expression);
  if (!symbol?.declarations) {
    return;
  }
  for (const declaration of symbol.declarations) {
    if (
      ts.isVariableDeclaration(declaration) &&
      declaration.initializer &&
      ts.isArrayLiteralExpression(declaration.initializer)
    ) {
      if (!routesArrays.some((x) => x.array === declaration.initializer)) {
        routesArrays.push({
          routeFilePath: sourceFile.fileName,
          array: declaration.initializer,
        });
      }
    }
  }
};

// import('./path)
const createImportCallExpression = (componentImportPath: string) =>
  ts.factory.createCallExpression(ts.factory.createIdentifier('import'), undefined, [
    ts.factory.createStringLiteral(componentImportPath, true),
  ]);

// m => m.componentName
const createImportThenCallExpression = (componentDeclarationName: string) =>
  ts.factory.createArrowFunction(
    undefined,
    undefined,
    [ts.factory.createParameterDeclaration(undefined, undefined, 'm', undefined, undefined)],
    undefined,
    ts.factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    ts.factory.createPropertyAccessExpression(
      ts.factory.createIdentifier('m'),
      componentDeclarationName,
    ),
  );
