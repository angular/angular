/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  AST,
  Call,
  ImplicitReceiver,
  ParseSourceSpan,
  PropertyRead,
  TmplAstBlockNode,
  TmplAstDeferredBlock,
  TmplAstDeferredBlockError,
  TmplAstDeferredBlockLoading,
  TmplAstDeferredBlockPlaceholder,
  TmplAstDeferredTrigger,
  TmplAstForLoopBlock,
  TmplAstForLoopBlockEmpty,
  TmplAstNode,
} from '@angular/compiler';

import {getTextSpanOfNode, isWithin, TextSpan, toTextSpan} from './template_utils';

export type BuiltInQuickInfoKind = 'block' | 'trigger' | 'keyword' | 'method' | 'template';

export interface BuiltInDocInfo {
  docString: string;
  links: string[];
  kind: BuiltInQuickInfoKind;
}

export interface BuiltInQuickInfo {
  name: string;
  kind: BuiltInQuickInfoKind;
  docString: string;
  links: string[];
  span: TextSpan;
  type?: string;
}

export function isDollarAny(node: unknown): node is Call {
  return (
    node instanceof Call &&
    node.receiver instanceof PropertyRead &&
    node.receiver.receiver instanceof ImplicitReceiver &&
    node.receiver.name === '$any' &&
    node.args.length === 1
  );
}

export function getDollarAnyQuickInfo(node: Call): BuiltInQuickInfo {
  return {
    name: '$any',
    kind: 'method',
    type: 'any',
    docString: 'function to cast an expression to the `any` type',
    links: [],
    span: getTextSpanOfNode(node.receiver),
  };
}

export function isDollarSafeNavigationMigration(node: unknown): node is Call {
  return (
    node instanceof Call &&
    node.receiver instanceof PropertyRead &&
    node.receiver.receiver instanceof ImplicitReceiver &&
    node.receiver.name === '$safeNavigationMigration' &&
    node.args.length === 1
  );
}

export function getDollarSafeNavigationMigrationQuickInfo(node: Call): BuiltInQuickInfo {
  return {
    name: '$safeNavigationMigration',
    kind: 'method',
    type: 'null',
    docString:
      'function to use legacy optional chaining behavior, where ?. yields `null` rather than `undefined`',
    links: [],
    span: getTextSpanOfNode(node.receiver),
  };
}

// TODO(atscott): Create special quick info for `ng-template` and `ng-container` as well.
export function getNgTemplateQuickInfo(
  node: Parameters<typeof getTextSpanOfNode>[0],
): BuiltInQuickInfo {
  return {
    name: 'ng-template',
    kind: 'template',
    docString:
      'The `<ng-template>` is an Angular element for rendering HTML. It is never displayed directly.',
    links: [],
    span: getTextSpanOfNode(node),
  };
}

export function getBuiltInQuickInfo(
  node: TmplAstDeferredTrigger | TmplAstBlockNode,
  cursorPositionInTemplate: number,
): BuiltInQuickInfo | undefined {
  let partSpan: ParseSourceSpan;
  if (node instanceof TmplAstDeferredTrigger) {
    if (node.prefetchSpan !== null && isWithin(cursorPositionInTemplate, node.prefetchSpan)) {
      partSpan = node.prefetchSpan;
    } else if (node.hydrateSpan && isWithin(cursorPositionInTemplate, node.hydrateSpan)) {
      partSpan = node.hydrateSpan;
    } else if (
      node.whenOrOnSourceSpan !== null &&
      isWithin(cursorPositionInTemplate, node.whenOrOnSourceSpan)
    ) {
      partSpan = node.whenOrOnSourceSpan;
    } else if (node.nameSpan !== null && isWithin(cursorPositionInTemplate, node.nameSpan)) {
      partSpan = node.nameSpan;
    } else {
      return undefined;
    }
  } else {
    if (
      node instanceof TmplAstDeferredBlock ||
      node instanceof TmplAstDeferredBlockError ||
      node instanceof TmplAstDeferredBlockLoading ||
      node instanceof TmplAstDeferredBlockPlaceholder ||
      (node instanceof TmplAstForLoopBlockEmpty &&
        isWithin(cursorPositionInTemplate, node.nameSpan))
    ) {
      partSpan = node.nameSpan;
    } else if (
      node instanceof TmplAstForLoopBlock &&
      node.trackKeywordSpan !== null &&
      isWithin(cursorPositionInTemplate, node.trackKeywordSpan)
    ) {
      partSpan = node.trackKeywordSpan;
    } else {
      return undefined;
    }
  }

  const partName = partSpan.toString().trim();
  const partInfo = BUILT_IN_NAMES_TO_DOC_MAP[partName];
  if (partInfo === undefined) {
    return undefined;
  }

  return {
    name: partName,
    kind: partInfo.kind,
    docString: partInfo.docString,
    links: partInfo.links,
    span: toTextSpan(partSpan),
  };
}

const triggerDescriptionPreamble = 'A trigger to start loading the defer content after ';

export const BUILT_IN_NAMES_TO_DOC_MAP: Readonly<Record<string, BuiltInDocInfo>> = {
  '@defer': {
    docString: `A type of block that can be used to defer load the JavaScript for components, directives and pipes used inside a component template.`,
    links: ['[Reference](https://angular.dev/guide/templates/defer#defer)'],
    kind: 'block',
  },
  '@placeholder': {
    docString: `A block for content shown prior to defer loading (Optional)`,
    links: ['[Reference](https://angular.dev/guide/templates/defer#placeholder)'],
    kind: 'block',
  },
  '@error': {
    docString: `A block for content shown when defer loading errors occur (Optional)`,
    links: ['[Reference](https://angular.dev/guide/templates/defer#error)'],
    kind: 'block',
  },
  '@loading': {
    docString: `A block for content shown during defer loading (Optional)`,
    links: ['[Reference](https://angular.dev/guide/templates/defer#loading)'],
    kind: 'block',
  },
  '@empty': {
    docString: `A block to display when the for loop variable is empty.`,
    links: [
      '[Reference](https://angular.dev/guide/templates/control-flow#providing-a-fallback-for-for-blocks-with-the-empty-block)',
    ],
    kind: 'block',
  },
  'track': {
    docString: `Keyword to control how the for loop compares items in the list to compute updates.`,
    links: [
      '[Reference](https://angular.dev/guide/templates/control-flow#why-is-track-in-for-blocks-important)',
    ],
    kind: 'keyword',
  },
  'idle': {
    docString:
      triggerDescriptionPreamble + `the browser reports idle state. Accepts an optional timeout.`,
    links: ['[Reference](https://angular.dev/guide/templates/defer#on-idle)'],
    kind: 'trigger',
  },
  'immediate': {
    docString: triggerDescriptionPreamble + `the page finishes rendering.`,
    links: ['[Reference](https://angular.dev/guide/templates/defer#on-immediate)'],
    kind: 'trigger',
  },
  'hover': {
    docString: triggerDescriptionPreamble + `the element has been hovered.`,
    links: ['[Reference](https://angular.dev/guide/templates/defer#on-hover)'],
    kind: 'trigger',
  },
  'timer': {
    docString: triggerDescriptionPreamble + `a specific timeout.`,
    links: ['[Reference](https://angular.dev/guide/templates/defer#on-timer)'],
    kind: 'trigger',
  },
  'interaction': {
    docString: triggerDescriptionPreamble + `the element is clicked, touched, or focused.`,
    links: ['[Reference](https://angular.dev/guide/templates/defer#on-interaction)'],
    kind: 'trigger',
  },
  'viewport': {
    docString: triggerDescriptionPreamble + `the element enters the viewport.`,
    links: ['[Reference](https://angular.dev/guide/templates/defer#on-viewport)'],
    kind: 'trigger',
  },
  'prefetch': {
    docString:
      'Keyword that indicates that the trigger configures when prefetching the defer block contents should start. You can use `on` and `when` conditions as prefetch triggers.',
    links: ['[Reference](https://angular.dev/guide/templates/defer#prefetching)'],
    kind: 'keyword',
  },
  'hydrate': {
    docString:
      "Keyword that indicates when the block's content will be hydrated. You can use `on` and `when` conditions as hydration triggers, or `hydrate never` to disable hydration for this block.",
    links: ['[Reference](https://angular.dev/guide/incremental-hydration)'],
    kind: 'keyword',
  },
  'when': {
    docString:
      'Keyword that starts the expression-based trigger section. Should be followed by an expression that returns a boolean.',
    links: ['[Reference](https://angular.dev/guide/templates/defer#triggers)'],
    kind: 'keyword',
  },
  'on': {
    docString:
      'Keyword that starts the event-based trigger section. Should be followed by one of the built-in triggers.',
    links: ['[Reference](https://angular.dev/guide/templates/defer#triggers)'],
    kind: 'keyword',
  },
};
