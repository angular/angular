/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.io/license
 */

import {ImportManager} from '@angular/compiler-cli/private/migrations';
import ts from 'typescript';
import {
  confirmAsSerializable,
  ProgramInfo,
  projectFile,
  ProjectFile,
  Replacement,
  Serializable,
  TextUpdate,
  TsurgeFunnelMigration,
} from '../../utils/tsurge';
import {applyImportManagerChanges} from '../../utils/tsurge/helpers/apply_import_manager';
import {getLeadingLineWhitespaceOfNode} from '../../utils/tsurge/helpers/ast/leading_space';
import {getImportSpecifier, getNamedImports} from '../../utils/typescript/imports';

const HTTP = '@angular/common/http';
const provideHttpClient = 'provideHttpClient';

const WITH_FETCH = 'withFetch';
const WITH_XHR = 'withXhr';
const WITH_REQUESTS_MADE_VIA_PARENT = 'withRequestsMadeViaParent';
const HTTP_PACKAGE = '@angular/common/http';
const PLATFORM_BROWSER = '@angular/platform-browser';

export interface CompilationUnitData {
  replacements: Replacement[];
}

export interface MigrationConfig {
  /**
   * Whether to migrate this component template to self-closing tags.
   */
  shouldMigrate?: (containingFile: ProjectFile) => boolean;
}

/**
 * Prior to v22, provideHttpClient() had a Xhr backend by default. In v22, the default was switched to a Fetch backend.
 * This migration adds the withXhr() option to any provideHttpClient() calls that do not already have either withFetch() or withXhr() specified,
 * to preserve the Xhr backend behavior. Calls with withRequestsMadeViaParent() are skipped, since they use the backend of the parent injector.
 *
 * Since v21, HttpClient can also be used without provideHttpClient(), in which case the backend provided in root is used.
 * When a compilation unit uses HttpClient but never configures it, provideHttpClient(withXhr()) is added to the providers
 * of its bootstrapApplication() calls.
 */
export class XhrBackendMigration extends TsurgeFunnelMigration<
  CompilationUnitData,
  CompilationUnitData
> {
  constructor(private readonly config: MigrationConfig = {}) {
    super();
  }

  override async analyze(info: ProgramInfo): Promise<Serializable<CompilationUnitData>> {
    const replacements: Replacement[] = [];
    const importManager = new ImportManager();

    for (const sourceFile of info.sourceFiles) {
      const walk = (node: ts.Node): void => {
        const file = projectFile(sourceFile, info);
        if (this.config.shouldMigrate && !this.config.shouldMigrate(file)) {
          return;
        }

        const httpImports = getNamedImports(sourceFile, HTTP);
        if (!httpImports) {
          return;
        }
        const importSpecifier = getImportSpecifier(sourceFile, HTTP, provideHttpClient);
        if (!importSpecifier) {
          return;
        }

        node.forEachChild(walk);

        if (!ts.isCallExpression(node)) return;
        if (!ts.isIdentifier(node.expression)) return;
        if (node.expression.text !== 'provideHttpClient') return;
        const withFetchNode = node.arguments.find((arg) => {
          return (
            ts.isCallExpression(arg) &&
            ts.isIdentifier(arg.expression) &&
            arg.expression.text === WITH_FETCH
          );
        });
        const withXhrNode = node.arguments.find((arg) => {
          return (
            ts.isCallExpression(arg) &&
            ts.isIdentifier(arg.expression) &&
            arg.expression.text === WITH_XHR
          );
        });
        // Requests are handed to the parent injector, so the backend is the one of the parent.
        // Combining `withXhr()` with `withRequestsMadeViaParent()` throws a configuration error.
        const withRequestsMadeViaParentNode = node.arguments.find((arg) => {
          return (
            ts.isCallExpression(arg) &&
            ts.isIdentifier(arg.expression) &&
            arg.expression.text === WITH_REQUESTS_MADE_VIA_PARENT
          );
        });

        if (!withFetchNode && !withXhrNode && !withRequestsMadeViaParentNode) {
          replacements.push(
            new Replacement(
              projectFile(sourceFile, info),
              new TextUpdate({
                position: node.arguments.pos,
                end: node.arguments.pos,
                toInsert: node.arguments.length ? 'withXhr(), ' : 'withXhr()',
              }),
            ),
          );
          importManager.addImport({
            exportModuleSpecifier: HTTP_PACKAGE,
            exportSymbolName: WITH_XHR,
            requestedFile: sourceFile,
          });
        }
      };
      sourceFile.forEachChild(walk);
    }

    if (usesUnconfiguredHttpClient(info.sourceFiles)) {
      this.addXhrToBootstrapProviders(info, replacements, importManager);
    }

    applyImportManagerChanges(importManager, replacements, info.sourceFiles, info);
    return confirmAsSerializable({replacements});
  }

  /**
   * Adds `provideHttpClient(withXhr())` to the providers passed to `bootstrapApplication()`, either
   * directly or through a variable such as the `appConfig` of `app.config.ts`.
   */
  private addXhrToBootstrapProviders(
    info: ProgramInfo,
    replacements: Replacement[],
    importManager: ImportManager,
  ): void {
    const typeChecker = info.program.getTypeChecker();
    // The same config can be passed to several calls, e.g. in `main.ts` and `main.server.ts`.
    const migratedProviders = new Set<ts.ArrayLiteralExpression>();
    const toInsert = `${provideHttpClient}(${WITH_XHR}())`;

    const addImports = (sourceFile: ts.SourceFile) => {
      for (const exportSymbolName of [provideHttpClient, WITH_XHR]) {
        importManager.addImport({
          exportModuleSpecifier: HTTP_PACKAGE,
          exportSymbolName,
          requestedFile: sourceFile,
        });
      }
    };

    for (const sourceFile of info.sourceFiles) {
      const bootstrapImport = getImportSpecifier(
        sourceFile,
        PLATFORM_BROWSER,
        'bootstrapApplication',
      );
      if (!bootstrapImport) {
        continue;
      }

      const visit = (node: ts.Node): void => {
        node.forEachChild(visit);

        if (
          !ts.isCallExpression(node) ||
          !ts.isIdentifier(node.expression) ||
          node.expression.text !== bootstrapImport.name.text ||
          node.arguments.length === 0
        ) {
          return;
        }

        const config = node.arguments[1];
        if (!config) {
          if (!this.shouldMigrateFile(sourceFile, info)) {
            return;
          }
          replacements.push(
            new Replacement(
              projectFile(sourceFile, info),
              new TextUpdate({
                position: node.arguments[0].getEnd(),
                end: node.arguments[0].getEnd(),
                toInsert: `, {providers: [${toInsert}]}`,
              }),
            ),
          );
          addImports(sourceFile);
          return;
        }

        const providers = getProvidersArray(config, typeChecker);
        if (providers === null || migratedProviders.has(providers)) {
          return;
        }
        const providersFile = providers.getSourceFile();
        if (
          !info.sourceFiles.includes(providersFile) ||
          !this.shouldMigrateFile(providersFile, info)
        ) {
          return;
        }
        migratedProviders.add(providers);

        // Insert after the last provider, so that a trailing comma stays at the end of the list.
        const lastProvider = providers.elements.at(-1);
        let position = providers.elements.pos;
        let text = toInsert;
        if (lastProvider) {
          position = lastProvider.getEnd();
          text = providers.getText().includes('\n')
            ? `,\n${getLeadingLineWhitespaceOfNode(lastProvider)}${toInsert}`
            : `, ${toInsert}`;
        }
        replacements.push(
          new Replacement(
            projectFile(providersFile, info),
            new TextUpdate({position, end: position, toInsert: text}),
          ),
        );
        addImports(providersFile);
      };
      sourceFile.forEachChild(visit);
    }
  }

  private shouldMigrateFile(sourceFile: ts.SourceFile, info: ProgramInfo): boolean {
    return !this.config.shouldMigrate || this.config.shouldMigrate(projectFile(sourceFile, info));
  }

  override async combine(
    unitA: CompilationUnitData,
    unitB: CompilationUnitData,
  ): Promise<Serializable<CompilationUnitData>> {
    const combined = [...unitA.replacements, ...unitB.replacements];
    return confirmAsSerializable({replacements: combined});
  }

  override async globalMeta(data: CompilationUnitData): Promise<Serializable<CompilationUnitData>> {
    return confirmAsSerializable(data);
  }

  override async stats(data: CompilationUnitData): Promise<{
    __serializable: true;
  }> {
    return confirmAsSerializable({});
  }

  override async migrate(data: CompilationUnitData): Promise<{
    replacements: Replacement[];
  }> {
    return {replacements: data.replacements};
  }
}

/**
 * Whether the files use `HttpClient`, directly or through `httpResource()`, without configuring it
 * with `provideHttpClient()` or `HttpClientModule`.
 */
function usesUnconfiguredHttpClient(sourceFiles: readonly ts.SourceFile[]): boolean {
  const hasImport = (name: string) =>
    sourceFiles.some((sourceFile) => getImportSpecifier(sourceFile, HTTP, name) !== null);
  return (
    (hasImport('HttpClient') || hasImport('httpResource')) &&
    !hasImport(provideHttpClient) &&
    !hasImport('HttpClientModule')
  );
}

/**
 * Returns the `providers` array of an application config, following a reference to a variable
 * declared with an object literal.
 */
function getProvidersArray(
  config: ts.Expression,
  typeChecker: ts.TypeChecker,
): ts.ArrayLiteralExpression | null {
  let expression = config;
  if (ts.isIdentifier(expression)) {
    let symbol = typeChecker.getSymbolAtLocation(expression);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
      symbol = typeChecker.getAliasedSymbol(symbol);
    }
    const declaration = symbol?.valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) {
      return null;
    }
    expression = declaration.initializer;
  }
  while (
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isParenthesizedExpression(expression)
  ) {
    expression = expression.expression;
  }
  if (!ts.isObjectLiteralExpression(expression)) {
    return null;
  }
  for (const property of expression.properties) {
    if (
      ts.isPropertyAssignment(property) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
      property.name.text === 'providers' &&
      ts.isArrayLiteralExpression(property.initializer)
    ) {
      return property.initializer;
    }
  }
  return null;
}
