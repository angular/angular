/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {TmplAstNode} from '@angular/compiler';
import {isExternalResource, isNamedClassDeclaration, NgCompiler} from '@angular/compiler-cli';

import ts from 'typescript';

import {getOutliningSpansForTemplate, TemplateOutliningSpan} from './shared/outlining_spans';
import {getFirstComponentForTemplateFile, isTypeScriptFile} from './utils';

function toTsOutliningSpan(span: TemplateOutliningSpan): ts.OutliningSpan {
  return {
    textSpan: span.textSpan,
    hintSpan: span.hintSpan,
    bannerText: span.bannerText,
    autoCollapse: span.autoCollapse,
    kind: ts.OutliningSpanKind.Region,
  };
}

export function getOutliningSpans(compiler: NgCompiler, fileName: string): ts.OutliningSpan[] {
  if (isTypeScriptFile(fileName)) {
    const sf = compiler.getCurrentProgram().getSourceFile(fileName);
    if (sf === undefined) {
      return [];
    }

    const templatesInFile: Array<TmplAstNode[]> = [];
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
        templatesInFile.push(template);
      }
    }
    return templatesInFile
      .map((template) => getOutliningSpansForTemplate(template).map(toTsOutliningSpan))
      .flat();
  } else {
    const typeCheckInfo = getFirstComponentForTemplateFile(fileName, compiler);
    return typeCheckInfo === undefined
      ? []
      : getOutliningSpansForTemplate(typeCheckInfo.nodes).map(toTsOutliningSpan);
  }
}
