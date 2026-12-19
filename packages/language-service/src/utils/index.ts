/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import {ParseSourceSpan, TmplAstNode} from '@angular/compiler';
import {
  AbsoluteFsPath,
  DeclarationNode,
  isExternalResource,
  NgCompiler,
  TemplateTypeChecker,
  absoluteFrom,
  absoluteFromSourceFile,
} from '@angular/compiler-cli';
import ts from 'typescript';

import {
  ALIAS_NAME,
  createDisplayParts,
  DisplayInfoKind,
  SYMBOL_PUNC,
  unsafeCastDisplayInfoKindToScriptElementKind,
} from './display_parts';
import {findTightestNode, getParentClassDeclaration} from './ts_utils';

export {
  getDirectiveMatchesForAttribute,
  getDirectiveMatchesForElementTag,
  getTextSpanOfNode,
  isBoundEventWithSyntheticHandler,
  isDollarEvent,
  isExpressionNode,
  isTemplateNode,
  isTemplateNodeWithKeyAndValue,
  isWithin,
  isWithinKey,
  isWithinKeyValue,
  makeElementSelector,
  selectorAttributes,
  toAttributeCssSelector,
  toTextSpan,
} from '../shared/template_utils';

export interface TypeCheckInfo {
  nodes: TmplAstNode[];
  declaration: ts.ClassDeclaration;
}

function getInlineTypeCheckInfoAtPosition(
  sf: ts.SourceFile,
  position: number,
  compiler: NgCompiler,
): TypeCheckInfo | undefined {
  const expression = findTightestNode(sf, position);
  if (expression === undefined) {
    return undefined;
  }
  const classDecl = getParentClassDeclaration(expression);
  if (classDecl === undefined) {
    return undefined;
  }

  // Return `undefined` if the position is not within the template expression or the template resource
  // is not inline.
  const resources = compiler.getDirectiveResources(classDecl);
  if (resources === null) {
    return undefined;
  }

  if (
    resources.template !== null &&
    !isExternalResource(resources.template) &&
    position >= resources.template.node.getStart() &&
    position <= resources.template.node.getEnd()
  ) {
    const template = compiler.getTemplateTypeChecker().getTemplate(classDecl);
    if (template === null) {
      return undefined;
    }

    return {nodes: template, declaration: classDecl};
  }

  if (resources.hostBindings !== null) {
    const start = expression.getStart();
    const end = expression.getEnd();

    for (const binding of resources.hostBindings) {
      if (
        !isExternalResource(binding) &&
        start >= binding.node.getStart() &&
        end <= binding.node.getEnd()
      ) {
        const hostElement = compiler.getTemplateTypeChecker().getHostElement(classDecl);

        if (hostElement !== null) {
          return {nodes: [hostElement], declaration: classDecl};
        }
      }
    }
  }

  return undefined;
}

/**
 * Retrieves the `ts.ClassDeclaration` at a location along with its template AST nodes.
 */
export function getTypeCheckInfoAtPosition(
  fileName: string,
  position: number,
  compiler: NgCompiler,
): TypeCheckInfo | undefined {
  if (isTypeScriptFile(fileName)) {
    const sf = compiler.getCurrentProgram().getSourceFile(fileName);
    if (sf === undefined) {
      return undefined;
    }

    return getInlineTypeCheckInfoAtPosition(sf, position, compiler);
  } else {
    return getFirstComponentForTemplateFile(fileName, compiler);
  }
}

/**
 * First, attempt to sort component declarations by file name.
 * If the files are the same, sort by start location of the declaration.
 */
function tsDeclarationSortComparator(a: DeclarationNode, b: DeclarationNode): number {
  const aFile = a.getSourceFile().fileName;
  const bFile = b.getSourceFile().fileName;
  if (aFile < bFile) {
    return -1;
  } else if (aFile > bFile) {
    return 1;
  } else {
    return b.getFullStart() - a.getFullStart();
  }
}

export function getFirstComponentForTemplateFile(
  fileName: string,
  compiler: NgCompiler,
): TypeCheckInfo | undefined {
  const templateTypeChecker = compiler.getTemplateTypeChecker();
  const components = compiler.getComponentsWithTemplateFile(fileName);
  const sortedComponents = Array.from(components).sort(tsDeclarationSortComparator);
  for (const component of sortedComponents) {
    if (!ts.isClassDeclaration(component)) {
      continue;
    }
    const template = templateTypeChecker.getTemplate(component);
    if (template === null) {
      continue;
    }
    return {nodes: template, declaration: component};
  }

  return undefined;
}

/**
 * Returns a new `ts.SymbolDisplayPart` array which has the alias imports from the tcb filtered
 * out, i.e. `i0.NgForOf`.
 */
export function filterAliasImports(displayParts: ts.SymbolDisplayPart[]): ts.SymbolDisplayPart[] {
  const tcbAliasImportRegex = /i\d+/;
  function isImportAlias(part: {kind: string; text: string}) {
    return part.kind === ALIAS_NAME && tcbAliasImportRegex.test(part.text);
  }
  function isDotPunctuation(part: {kind: string; text: string}) {
    return part.kind === SYMBOL_PUNC && part.text === '.';
  }

  return displayParts.filter((part, i) => {
    const previousPart = displayParts[i - 1];
    const nextPart = displayParts[i + 1];

    const aliasNameFollowedByDot =
      isImportAlias(part) && nextPart !== undefined && isDotPunctuation(nextPart);
    const dotPrecededByAlias =
      isDotPunctuation(part) && previousPart !== undefined && isImportAlias(previousPart);

    return !aliasNameFollowedByDot && !dotPrecededByAlias;
  });
}

export function isTypeScriptFile(fileName: string): boolean {
  return /\.[cm]?tsx?$/i.test(fileName);
}

export function isExternalTemplate(fileName: string): boolean {
  return !isTypeScriptFile(fileName);
}

/**
 * For a given location in a shim file, retrieves the corresponding file url for the template and
 * the span in the template.
 */
export function getTemplateLocationFromTcbLocation(
  templateTypeChecker: TemplateTypeChecker,
  tcbPath: AbsoluteFsPath,
  tcbIsShim: boolean,
  positionInFile: number,
): {templateUrl: AbsoluteFsPath; span: ParseSourceSpan} | null {
  const mapping = templateTypeChecker.getSourceMappingAtTcbLocation({
    tcbPath,
    isShimFile: tcbIsShim,
    positionInFile,
  });
  if (mapping === null) {
    return null;
  }
  const {sourceMapping, span} = mapping;

  let templateUrl: AbsoluteFsPath;
  if (sourceMapping.type === 'direct') {
    templateUrl = absoluteFromSourceFile(sourceMapping.node.getSourceFile());
  } else if (sourceMapping.type === 'external') {
    templateUrl = absoluteFrom(sourceMapping.templateUrl);
  } else {
    // This includes indirect mappings, which are difficult to map directly to the code
    // location. Diagnostics similarly return a synthetic template string for this case rather
    // than a real location.
    return null;
  }
  return {templateUrl, span};
}

/**
 * Construct a QuickInfo object taking into account its container and type.
 * @param name Name of the QuickInfo target
 * @param kind component, directive, pipe, etc.
 * @param textSpan span of the target
 * @param containerName either the Symbol's container or the NgModule that contains the directive
 * @param type user-friendly name of the type
 * @param documentation docstring or comment
 */
export function createQuickInfo(
  name: string,
  kind: DisplayInfoKind,
  textSpan: ts.TextSpan,
  containerName?: string,
  type?: string,
  documentation?: ts.SymbolDisplayPart[],
  tags?: ts.JSDocTagInfo[],
): ts.QuickInfo {
  const displayParts = createDisplayParts(name, kind, containerName, type);

  return {
    kind: unsafeCastDisplayInfoKindToScriptElementKind(kind),
    kindModifiers: ts.ScriptElementKindModifier.none,
    textSpan: textSpan,
    displayParts,
    documentation,
    tags,
  };
}
