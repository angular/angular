/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {isExternalResource, isNamedClassDeclaration, NgCompiler} from '@angular/compiler-cli';

import ts from 'typescript';

import {AngularSymbolKind, DocumentSymbolsOptions, TemplateDocumentSymbol} from '../api';
import {
  getDocumentSymbolsForTemplate,
  SharedTemplateDocumentSymbol,
  TemplateDocumentSymbolKind,
  TemplateLspSymbolKind,
} from './shared/document_symbols';
import {getFirstComponentForTemplateFile, isTypeScriptFile} from './utils';

// Re-export for consumers that import from this file
export type {AngularSymbolKind, DocumentSymbolsOptions, TemplateDocumentSymbol};

const KIND_TO_SCRIPT_ELEMENT_KIND: Record<TemplateDocumentSymbolKind, ts.ScriptElementKind> = {
  'function': ts.ScriptElementKind.functionElement,
  'local var': ts.ScriptElementKind.localVariableElement,
  'label': ts.ScriptElementKind.label,
  'keyword': ts.ScriptElementKind.keyword,
  'property': ts.ScriptElementKind.memberVariableElement,
  'class': ts.ScriptElementKind.classElement,
  'interface': ts.ScriptElementKind.interfaceElement,
  'let': ts.ScriptElementKind.letElement,
};

const LSP_KIND_TO_ANGULAR_SYMBOL_KIND: Record<TemplateLspSymbolKind, AngularSymbolKind> = {
  [TemplateLspSymbolKind.Namespace]: AngularSymbolKind.Namespace,
  [TemplateLspSymbolKind.Class]: AngularSymbolKind.Class,
  [TemplateLspSymbolKind.Array]: AngularSymbolKind.Array,
  [TemplateLspSymbolKind.Object]: AngularSymbolKind.Object,
  [TemplateLspSymbolKind.Struct]: AngularSymbolKind.Struct,
  [TemplateLspSymbolKind.Event]: AngularSymbolKind.Event,
};

function toTemplateDocumentSymbol(symbol: SharedTemplateDocumentSymbol): TemplateDocumentSymbol {
  const result: TemplateDocumentSymbol = {
    text: symbol.text,
    kind: KIND_TO_SCRIPT_ELEMENT_KIND[symbol.kind],
    spans: symbol.spans,
  };
  if (symbol.lspKind !== undefined) {
    result.lspKind = LSP_KIND_TO_ANGULAR_SYMBOL_KIND[symbol.lspKind];
  }
  if (symbol.nameSpan !== undefined) {
    result.nameSpan = symbol.nameSpan;
  }
  if (symbol.childItems !== undefined) {
    result.childItems = symbol.childItems.map(toTemplateDocumentSymbol);
  }
  if (symbol.className !== undefined) {
    result.className = symbol.className;
  }
  return result;
}

/**
 * Gets document symbols for Angular templates in the given file.
 * For TypeScript files with inline templates, returns symbols for each template.
 * For external template files (.html), returns symbols for the template content.
 *
 * @param compiler The Angular compiler instance
 * @param fileName The file path to get template symbols for
 * @param options Optional configuration for document symbols behavior
 */
export function getTemplateDocumentSymbols(
  compiler: NgCompiler,
  fileName: string,
  options?: DocumentSymbolsOptions,
): TemplateDocumentSymbol[] {
  if (isTypeScriptFile(fileName)) {
    const sf = compiler.getCurrentProgram().getSourceFile(fileName);
    if (sf === undefined) {
      return [];
    }

    const symbols: TemplateDocumentSymbol[] = [];
    for (const stmt of sf.statements) {
      if (isNamedClassDeclaration(stmt)) {
        const resources = compiler.getDirectiveResources(stmt);
        if (
          resources === null ||
          resources.template === null ||
          isExternalResource(resources.template)
        ) {
          continue;
        }
        const template = compiler.getTemplateTypeChecker().getTemplate(stmt);
        if (template === null) {
          continue;
        }
        // For inline templates, create symbols with className for proper merging
        const className = stmt.name.text;
        const templateSymbols = getDocumentSymbolsForTemplate(template, options).map(
          toTemplateDocumentSymbol,
        );
        // Set className on root-level symbols for multi-component file support
        for (const symbol of templateSymbols) {
          symbol.className = className;
        }
        if (templateSymbols.length > 0) {
          symbols.push(...templateSymbols);
        }
      }
    }
    return symbols;
  } else {
    // External template file
    const typeCheckInfo = getFirstComponentForTemplateFile(fileName, compiler);
    if (typeCheckInfo === undefined) {
      return [];
    }
    return getDocumentSymbolsForTemplate(typeCheckInfo.nodes, options).map(
      toTemplateDocumentSymbol,
    );
  }
}
