/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  ParseSourceSpan,
  TmplAstBlockNode,
  TmplAstBoundaryBlock,
  TmplAstDeferredBlock,
  TmplAstForLoopBlock,
  TmplAstIfBlock,
  TmplAstNode,
  TmplAstRecursiveVisitor,
  TmplAstSwitchBlockCase,
  tmplAstVisitAll,
} from '@angular/compiler';

import {TextSpan, toTextSpan} from './template_utils';

export interface TemplateOutliningSpan {
  textSpan: TextSpan;
  hintSpan: TextSpan;
  bannerText: string;
  autoCollapse: boolean;
  kind: 'region';
}

export function getOutliningSpansForTemplate(
  templateNodes: TmplAstNode[],
): TemplateOutliningSpan[] {
  return BlockVisitor.getBlockSpans(templateNodes);
}

class BlockVisitor extends TmplAstRecursiveVisitor {
  readonly blocks: Array<TmplAstBlockNode> = [];

  static getBlockSpans(templateNodes: TmplAstNode[]): TemplateOutliningSpan[] {
    const visitor = new BlockVisitor();
    tmplAstVisitAll(visitor, templateNodes);
    const {blocks} = visitor;
    return blocks.map((block) => {
      let mainBlockSpan = block.sourceSpan;
      // The source span of for loops and deferred blocks contain all parts (ForLoopBlockEmpty,
      // DeferredBlockLoading, etc.). The folding range should only include the main block span for
      // these.
      if (
        block instanceof TmplAstForLoopBlock ||
        block instanceof TmplAstDeferredBlock ||
        block instanceof TmplAstBoundaryBlock
      ) {
        mainBlockSpan = block.mainBlockSpan;
      }
      return {
        // We move the end back 1 character so we do not consume the close brace of the block in the
        // range.
        textSpan: toTextSpan(
          new ParseSourceSpan(block.startSourceSpan.end, mainBlockSpan.end.moveBy(-1)),
        ),
        hintSpan: toTextSpan(block.startSourceSpan),
        bannerText: '...',
        autoCollapse: false,
        kind: 'region',
      };
    });
  }

  visit(node: TmplAstNode) {
    if (
      node instanceof TmplAstBlockNode &&
      // Omit `IfBlock` because we include the branches individually
      !(node instanceof TmplAstIfBlock) &&
      // Omit `SwitchBlockCase` because we include the groups
      !(node instanceof TmplAstSwitchBlockCase)
    ) {
      this.blocks.push(node);
    }
    node.visit(this);
  }
}
