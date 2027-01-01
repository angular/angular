/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ImportManager} from '@angular/compiler-cli/private/migrations';
import ts from 'typescript';
import {
  confirmAsSerializable,
  ProgramInfo,
  projectFile,
  Replacement,
  Serializable,
  TextUpdate,
  TsurgeFunnelMigration,
} from '../../utils/tsurge';
import {applyImportManagerChanges} from '../../utils/tsurge/helpers/apply_import_manager';

interface MigrationData {
  replacements: Replacement[];
  hasUnresolvedCalls: boolean;
}

interface CallSite {
  call: ts.CallExpression;
  access: ts.PropertyAccessExpression;
}

export class RunInInjectionContextMigration extends TsurgeFunnelMigration<
  MigrationData,
  MigrationData,
  {recheck: boolean}
> {
  override async analyze(info: ProgramInfo): Promise<Serializable<MigrationData>> {
    const checker = info.program.getTypeChecker();
    const data: MigrationData = {replacements: [], hasUnresolvedCalls: false};
    // A new import would change the scope of a global script.
    const candidates = info.sourceFiles.filter(
      (file) =>
        file.text.includes('runInContext') &&
        ts.isExternalModule(file) &&
        !info.program.isSourceFileFromExternalLibrary(file),
    );
    const injector = candidates.length ? findEnvironmentInjector(info, checker) : undefined;
    if (!injector) {
      return confirmAsSerializable(data);
    }

    const printer = ts.createPrinter();
    for (const file of candidates) {
      const sites: CallSite[] = [];
      const visit = (node: ts.Node): void => {
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'runInContext' &&
          !ts.isOptionalChain(node) &&
          !ts.isOptionalChain(node.expression) &&
          node.expression.expression.kind !== ts.SyntaxKind.SuperKeyword &&
          node.arguments.length === 1 &&
          !ts.isSpreadElement(node.arguments[0])
        ) {
          const receiver = checker.getTypeAtLocation(node.expression.expression);
          if (isEnvironmentInjector(receiver, injector, checker)) {
            sites.push({call: node, access: node.expression});
          } else if (receiver.flags & ts.TypeFlags.Any) {
            data.hasUnresolvedCalls = true;
          }
        }
        ts.forEachChild(node, visit);
      };
      ts.forEachChild(file, visit);

      if (!sites.length) {
        continue;
      }

      const request = {
        requestedFile: file,
        exportModuleSpecifier: '@angular/core',
        exportSymbolName: 'runInInjectionContext',
      };
      let imports = new ImportManager();
      let ref = imports.addImport(request);
      // A reused named or namespace import may be shadowed at the call site.
      const binding = ts.isIdentifier(ref) ? ref : ref.expression;
      if (ts.isIdentifier(binding) && binding.pos !== -1) {
        const symbol = checker.getSymbolAtLocation(binding);
        const meaning = ts.SymbolFlags.Value | ts.SymbolFlags.Alias;
        if (
          sites.some(({call}) => checker.resolveName(binding.text, call, meaning, false) !== symbol)
        ) {
          imports = new ImportManager({disableOriginalSourceFileReuse: true});
          ref = imports.addImport(request);
        }
      }
      const importChanges: Replacement[] = [];
      applyImportManagerChanges(imports, importChanges, [file], info);
      for (const {update} of importChanges) {
        if (update.data.position === 0 && update.data.end === 0) {
          // Insert new imports after the shebang, reference comments and directive prologue.
          const firstStatement = file.statements.find(
            (s) => !ts.isExpressionStatement(s) || !ts.isStringLiteral(s.expression),
          );
          update.data.position = update.data.end = firstStatement?.getStart(file) ?? 0;
        }
      }
      data.replacements.push(...importChanges);
      const helper = printer.printNode(ts.EmitHint.Expression, ref, file);
      const target = projectFile(file, info);
      // Edit around the receiver and callback so nested calls can be migrated independently.
      const prefixes = new Map<number, string>();
      for (const {call, access} of sites) {
        const start = access.expression.getStart(file);
        // Move any type arguments and the opening parenthesis in front of the receiver.
        // In a chain, the outermost call is visited first and shares the same start.
        const args = file.text.slice(access.name.end, call.arguments.pos);
        prefixes.set(start, (prefixes.get(start) ?? '') + helper + args);
        const dot = access.getChildAt(1, file);
        const beforeDot = file.text.slice(access.expression.end, dot.getStart(file));
        const afterDot = file.text.slice(dot.end, access.name.getStart(file));
        // Preserve comments on both sides of the dot, including newlines after // comments.
        const trivia = (beforeDot + afterDot).trimStart();
        data.replacements.push(
          new Replacement(
            target,
            new TextUpdate({
              position: access.expression.end,
              end: call.arguments.pos,
              toInsert: ', ' + trivia + (trivia.endsWith('*/') ? ' ' : ''),
            }),
          ),
        );
      }
      for (const [position, prefix] of prefixes) {
        // A parenthesized receiver can immediately follow a keyword, e.g. return(env).
        const needsSpace =
          position > 0 &&
          ts.isIdentifierPart(file.text.charCodeAt(position - 1), file.languageVersion);
        const toInsert = needsSpace ? ' ' + prefix : prefix;
        data.replacements.push(
          new Replacement(target, new TextUpdate({position, end: position, toInsert})),
        );
      }
    }
    return confirmAsSerializable(data);
  }

  override async combine(a: MigrationData, b: MigrationData): Promise<Serializable<MigrationData>> {
    return confirmAsSerializable({
      replacements: [...a.replacements, ...b.replacements],
      hasUnresolvedCalls: a.hasUnresolvedCalls || b.hasUnresolvedCalls,
    });
  }

  override async globalMeta(data: MigrationData): Promise<Serializable<MigrationData>> {
    return confirmAsSerializable(data);
  }

  override async stats(data: MigrationData): Promise<Serializable<{recheck: boolean}>> {
    return confirmAsSerializable({
      recheck: data.hasUnresolvedCalls && data.replacements.length > 0,
    });
  }

  override async migrate(data: MigrationData): Promise<{replacements: Replacement[]}> {
    return {replacements: data.replacements};
  }
}

// Resolve the exported class because the deprecated method may already be absent.
function findEnvironmentInjector(
  info: ProgramInfo,
  checker: ts.TypeChecker,
): ts.Symbol | undefined {
  function visit(node: ts.Node): ts.Symbol | undefined {
    let specifier: ts.Node | undefined;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      specifier = node.moduleSpecifier;
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      specifier = node.argument.literal;
    } else {
      return ts.forEachChild(node, visit);
    }
    if (specifier && ts.isStringLiteral(specifier) && specifier.text === '@angular/core') {
      const core = checker.getSymbolAtLocation(specifier);
      return core && checker.getExportsOfModule(core).find((s) => s.name === 'EnvironmentInjector');
    }
    return undefined;
  }

  for (const file of info.fullProgramSourceFiles) {
    if (file.text.includes('@angular/core')) {
      const injector = ts.forEachChild(file, visit);
      if (injector) {
        return injector.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(injector)
          : injector;
      }
    }
  }
  return undefined;
}

function isEnvironmentInjector(
  type: ts.Type,
  injector: ts.Symbol,
  checker: ts.TypeChecker,
): boolean {
  if (type.flags & ts.TypeFlags.TypeParameter) {
    const bound = checker.getBaseConstraintOfType(type);
    return !!bound && bound !== type && isEnvironmentInjector(bound, injector, checker);
  }
  if (type.isUnion()) {
    return type.types.every((part) => isEnvironmentInjector(part, injector, checker));
  }
  if (!type.isClassOrInterface()) {
    return false;
  }
  if (type.getSymbol() === injector) {
    return true;
  }
  // A subclass can provide its own implementation with unrelated behavior.
  if (
    type
      .getProperty('runInContext')
      ?.declarations?.some((d) => d.parent !== injector.valueDeclaration)
  ) {
    return false;
  }
  return (
    type.getBaseTypes()?.some((base) => isEnvironmentInjector(base, injector, checker)) ?? false
  );
}
