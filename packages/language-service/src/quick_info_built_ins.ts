/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import {AST, Call, TmplAstBlockNode, TmplAstDeferredTrigger, TmplAstNode} from '@angular/compiler';
import type ts from 'typescript';

import {
  BuiltInQuickInfo,
  BuiltInQuickInfoKind,
  getBuiltInQuickInfo,
  getDollarAnyQuickInfo,
  getDollarSafeNavigationMigrationQuickInfo,
  getNgTemplateQuickInfo,
  isDollarAny,
  isDollarSafeNavigationMigration,
} from './shared/quick_info_built_ins';
import {createQuickInfo} from './utils';
import {DisplayInfoKind, SYMBOL_TEXT} from './utils/display_parts';

export {isDollarAny, isDollarSafeNavigationMigration};

const BUILT_IN_KIND_TO_DISPLAY_INFO_KIND: Record<BuiltInQuickInfoKind, DisplayInfoKind> = {
  block: DisplayInfoKind.BLOCK,
  trigger: DisplayInfoKind.TRIGGER,
  keyword: DisplayInfoKind.KEYWORD,
  method: DisplayInfoKind.METHOD,
  template: DisplayInfoKind.TEMPLATE,
};

function toTsQuickInfo(info: BuiltInQuickInfo): ts.QuickInfo {
  const linkTags: ts.JSDocTagInfo[] | undefined =
    info.links.length > 0
      ? info.links.map((text) => ({
          text: [{kind: SYMBOL_TEXT, text}],
          name: 'see',
        }))
      : undefined;

  return createQuickInfo(
    info.name,
    BUILT_IN_KIND_TO_DISPLAY_INFO_KIND[info.kind],
    info.span,
    /** containerName */ undefined,
    info.type,
    [
      {
        kind: SYMBOL_TEXT,
        text: info.docString,
      },
    ],
    linkTags,
  );
}

export function createDollarAnyQuickInfo(node: Call): ts.QuickInfo {
  return toTsQuickInfo(getDollarAnyQuickInfo(node));
}

export function createDollarSafeNavigationMigration(node: Call): ts.QuickInfo {
  return toTsQuickInfo(getDollarSafeNavigationMigrationQuickInfo(node));
}

export function createNgTemplateQuickInfo(
  node: Parameters<typeof getNgTemplateQuickInfo>[0],
): ts.QuickInfo {
  return toTsQuickInfo(getNgTemplateQuickInfo(node));
}

export function createQuickInfoForBuiltIn(
  node: TmplAstDeferredTrigger | TmplAstBlockNode,
  cursorPositionInTemplate: number,
): ts.QuickInfo | undefined {
  const info = getBuiltInQuickInfo(node, cursorPositionInTemplate);
  return info !== undefined ? toTsQuickInfo(info) : undefined;
}
