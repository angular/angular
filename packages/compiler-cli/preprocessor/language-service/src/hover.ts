/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {TemplateTypeChecker} from './type_checker.js';
import {getSetup} from './type_checker_setup.js';
import {HybridCompiler} from '../../../../compiler/preprocessor/src/hybrid_compiler.js';
import {TsGoFacade} from './facade.js';
import {SymbolKind} from '@angular/compiler-cli/private/hybrid_analysis';
import {
  BuiltInQuickInfo,
  getBuiltInQuickInfo,
  getDirectiveMatchesForAttribute,
  getDollarAnyQuickInfo,
  getDollarSafeNavigationMigrationQuickInfo,
  getNgTemplateQuickInfo,
  getTargetAtPosition,
  getTextSpanOfNode,
  isDollarAny,
  isDollarSafeNavigationMigration,
  SingleNodeTarget,
} from '@angular/language-service/private';
import {offsetToPosition} from './tcb_ls_util.js';
import {
  AST,
  PropertyRead,
  TmplAstBlockNode,
  TmplAstBoundAttribute,
  TmplAstBoundEvent,
  TmplAstDeferredTrigger,
  TmplAstLetIdentifierBinding,
  TmplAstLetObjectBindingProperty,
  TmplAstNode,
  TmplAstReference,
  TmplAstTextAttribute,
  TmplAstVariable,
} from '@angular/compiler';

function formatBuiltInQuickInfo(info: BuiltInQuickInfo): {
  text: string;
  span: {start: number; length: number};
} {
  const typeSuffix = info.type ? `: ${info.type}` : '';
  const linksText = info.links.join('\n\n');
  const text = `\`\`\`keyword\n(${info.kind}) ${info.name}${typeSuffix}\n\`\`\`\n\n${info.docString}${linksText ? '\n\n' + linksText : ''}`;
  return {
    text,
    span: info.span,
  };
}

export async function getHover(
  filePath: string,
  offset: number,
  position: {line: number; character: number},
  _fileContent: string,
  hybridCompiler: HybridCompiler,
  templateTypeChecker: TemplateTypeChecker,
  facade: TsGoFacade,
): Promise<{text: string; span?: {start: number; length: number}} | null> {
  const setup = await getSetup(hybridCompiler, filePath, position);
  if (!setup) {
    return null;
  }
  const {parsedTemplate, isHostBinding, hostElement} = setup;

  let target;
  if (isHostBinding && hostElement) {
    target = getTargetAtPosition([hostElement], offset);
  } else {
    target = getTargetAtPosition(parsedTemplate.nodes, offset);
  }

  if (!target) {
    return null;
  }

  const node = 'node' in target.context ? (target.context as SingleNodeTarget).node : null;
  const parent = target.parent;
  const textSpan = node ? getTextSpanOfNode(node) : undefined;

  if (node) {
    if (node instanceof TmplAstDeferredTrigger || node instanceof TmplAstBlockNode) {
      const builtIn = getBuiltInQuickInfo(node, offset);
      if (builtIn !== undefined) {
        return formatBuiltInQuickInfo(builtIn);
      }
    }

    if (isDollarAny(node)) {
      return formatBuiltInQuickInfo(getDollarAnyQuickInfo(node));
    }

    if (parent && isDollarAny(parent) && parent.receiver === node) {
      return formatBuiltInQuickInfo(getDollarAnyQuickInfo(parent));
    }

    if (isDollarSafeNavigationMigration(node)) {
      return formatBuiltInQuickInfo(getDollarSafeNavigationMigrationQuickInfo(node));
    }

    if (parent && isDollarSafeNavigationMigration(parent) && parent.receiver === node) {
      return formatBuiltInQuickInfo(getDollarSafeNavigationMigrationQuickInfo(parent));
    }
  }

  let templateName = '';

  if (node instanceof PropertyRead) {
    templateName = node.name;
  } else if (
    node instanceof TmplAstVariable ||
    node instanceof TmplAstReference ||
    node instanceof TmplAstTextAttribute ||
    node instanceof TmplAstBoundAttribute ||
    node instanceof TmplAstBoundEvent ||
    node instanceof TmplAstLetIdentifierBinding
  ) {
    templateName = node.name;
  } else if (node instanceof TmplAstLetObjectBindingProperty) {
    templateName = node.propertyName;
  }

  const tcbResult = await templateTypeChecker.getTcb(filePath, position);

  if (!tcbResult) {
    return null;
  }

  let ngSymbol = await templateTypeChecker.getSymbolOfNode(filePath, position);

  const tcbUri = tcbResult.filePath;
  const selection = tcbResult.selections[0];
  await facade.ensureDocument(tcbUri, tcbResult.code);

  let quickInfo: {text: string; span?: {start: number; length: number}} | null = null;

  if (ngSymbol) {
    const location = getSymbolLocation(ngSymbol, templateName, node, selection?.isDirective);
    if (location) {
      if ('text' in location) {
        quickInfo = location;
      } else {
        const pos = offsetToPosition(tcbResult.code, location.offset);
        let info = await facade.getQuickInfoAtPosition(tcbUri, pos);

        if (location.overrideKind === 'component' || location.overrideKind === 'directive') {
          const defs = await facade.getTypeDefinitionAtPosition(tcbUri, pos);
          if (defs && defs.length > 0) {
            const def = defs[0];
            const defInfo = await facade.getQuickInfoAtPosition(def.uri, def.range.start);
            if (defInfo) {
              info = defInfo;
            }
          }
        }

        if (info) {
          const cleanedText = cleanupTcbText(
            info.text,
            location.templateName,
            location.isDirective,
            location.overrideKind,
          );

          quickInfo = {...info, text: cleanedText};
        }
      }
    }
  }

  if (quickInfo) {
    const res = {
      text: quickInfo.text,
      span: quickInfo.span ?? textSpan,
    };
    return res;
  }

  return null;
}

function getSymbolLocation(
  symbol: any,
  templateName: string,
  node: AST | TmplAstNode | TmplAstLetIdentifierBinding | TmplAstLetObjectBindingProperty | null,
  isDirectiveFallback?: boolean,
):
  | {offset: number; templateName: string; isDirective: boolean; overrideKind?: string}
  | {text: string; span?: {start: number; length: number}}
  | null {
  const kind = symbol.kind;
  switch (kind) {
    case SymbolKind.Variable:
    case SymbolKind.LetDeclaration:
      return getSymbolLocationForVariable(symbol, templateName);
    case SymbolKind.Reference:
      return getSymbolLocationForReference(symbol, templateName);
    case SymbolKind.Input:
    case SymbolKind.Output:
      return getSymbolLocationForBinding(symbol, templateName, isDirectiveFallback);
    case SymbolKind.Directive:
      if (symbol.tcbLocation) {
        return {
          offset: symbol.tcbLocation.positionInFile,
          templateName,
          isDirective: true,
          overrideKind: symbol.isComponent ? 'component' : 'directive',
        };
      }
      return null;
    case SymbolKind.Expression:
      return {
        offset: symbol.tcbLocation.positionInFile,
        templateName,
        isDirective: false,
      };
    case SymbolKind.Template:
      const templateDirective = symbol.directives?.[0];
      if (templateDirective) {
        return {
          offset: templateDirective.tcbLocation.positionInFile,
          templateName,
          isDirective: true,
          overrideKind: 'directive',
        };
      }
      return node ? formatBuiltInQuickInfo(getNgTemplateQuickInfo(node)) : null;
    case SymbolKind.Pipe:
      return {
        offset: symbol.tcbLocation.positionInFile,
        templateName,
        isDirective: false,
        overrideKind: 'pipe',
      };
    case SymbolKind.Element:
      const directive = symbol.directives?.[0];
      if (directive) {
        return {
          offset: directive.tcbLocation.positionInFile,
          templateName,
          isDirective: true,
          overrideKind: 'directive',
        };
      }
      return {
        offset: symbol.tcbLocation.positionInFile,
        templateName,
        isDirective: false,
        overrideKind: 'element',
      };
    case SymbolKind.DomBinding:
      if (!symbol.host || !symbol.host.directives) {
        return null;
      }
      const directives = getDirectiveMatchesForAttribute<{
        selector: string | null;
        tcbLocation?: {positionInFile: number};
      }>(templateName, symbol.host.templateNode, symbol.host.directives);
      const dirSymbol = directives.size > 0 ? directives.values().next().value : null;
      if (!dirSymbol || !dirSymbol.tcbLocation) {
        return null;
      }
      return {
        offset: dirSymbol.tcbLocation.positionInFile,
        templateName,
        isDirective: true,
        overrideKind: 'directive',
      };
    default:
      const loc =
        symbol.tcbLocation ||
        symbol.localVarLocation ||
        symbol.targetLocation ||
        symbol.referenceVarLocation;
      if (!loc) {
        return null;
      }
      return {
        offset: loc.positionInFile,
        templateName,
        isDirective: isDirectiveFallback || false,
      };
  }
}

function getSymbolLocationForVariable(
  symbol: any,
  templateName: string,
): {offset: number; templateName: string; isDirective: boolean; overrideKind?: string} | null {
  const loc = symbol.localVarLocation;
  if (!loc) return null;
  return {
    offset: loc.positionInFile,
    templateName,
    isDirective: false,
    overrideKind: 'variable',
  };
}

function getSymbolLocationForReference(
  symbol: any,
  templateName: string,
): {offset: number; templateName: string; isDirective: boolean; overrideKind?: string} | null {
  const loc = symbol.referenceVarLocation || symbol.targetLocation;
  if (!loc) return null;
  return {
    offset: loc.positionInFile,
    templateName,
    isDirective: true,
    overrideKind: 'reference',
  };
}

function getSymbolLocationForBinding(
  symbol: any,
  templateName: string,
  isDirectiveFallback?: boolean,
): {offset: number; templateName: string; isDirective: boolean; overrideKind?: string} | null {
  if (!symbol.bindings || symbol.bindings.length === 0) return null;
  const binding = symbol.bindings[0];
  const loc = binding.tcbLocation || binding.target?.tcbLocation;
  if (!loc) return null;
  return {
    offset: loc.positionInFile,
    templateName,
    isDirective: isDirectiveFallback || !!binding.target,
    overrideKind:
      symbol.kind === SymbolKind.Input
        ? 'property'
        : symbol.kind === SymbolKind.Output
          ? 'event'
          : binding.target
            ? 'directive'
            : 'property',
  };
}

function cleanupTcbText(
  text: string,
  name: string,
  isDirective: boolean,
  overrideKind?: string,
): string {
  let doc = '';
  const codeBlockMatch = text.match(/^```[a-z]*\r?\n([\s\S]*?)\r?\n```([\s\S]*)$/);
  let code = text;
  const hasBackticks = text.startsWith('```');

  if (codeBlockMatch) {
    code = codeBlockMatch[1];
    doc = codeBlockMatch[2] ?? '';
  } else if (hasBackticks) {
    code = text.replace(/^```[a-z]*\s*/, '').replace(/\s*```$/, '');
  }

  code = code.replace(/\bi[0-9]+\./g, '');
  code = code.replace(/_t[0-9]+\./g, '');

  const internalVarMatch = code.match(/(?:var|let|const)\s+(_t[0-9]+)\s*:\s*([^\n]+)/);

  if (internalVarMatch) {
    const matchFull = internalVarMatch[0];
    const matchType = internalVarMatch[2];

    let searchName = name;
    const propMatch = name.match(/\.([a-zA-Z0-9_]+)/);
    if (propMatch) {
      searchName = propMatch[1];
    }

    if (
      isDirective &&
      overrideKind !== 'property' &&
      overrideKind !== 'event' &&
      matchType.toLowerCase().includes(searchName.toLowerCase())
    ) {
      code = code.replace(matchFull, `(directive) ${matchType}`);
    } else {
      const displayKind = overrideKind || (isDirective ? 'directive' : 'variable');
      const formattedName =
        displayKind === 'property'
          ? `${matchType}.${name}`
          : displayKind === 'event'
            ? `${matchType}.${name}: EventEmitter`
            : `${name}: ${matchType}`;
      code = code.replace(matchFull, `(${displayKind}) ${formattedName}`);
    }
  } else {
    code = code.replace(/_t[0-9]+/g, () => name);
  }

  if (code.startsWith('class ')) {
    const displayKind = overrideKind || (isDirective ? 'directive' : 'variable');
    if (displayKind === 'event') {
      code = `(${displayKind}) ${code.substring(6)}.${name}: EventEmitter`;
    } else {
      code = code.replace(/^class /, `(${displayKind}) `);
    }
  }

  if (hasBackticks) {
    return `\`\`\`tsx\n${code}\n\`\`\`${doc}`;
  }
  return `${code}${doc}`;
}
