/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  AST,
  CssSelector,
  TmplAstBoundAttribute,
  TmplAstBoundEvent,
  TmplAstLetDeclaration,
  TmplAstLetIdentifierBinding,
  TmplAstNode,
  TmplAstSwitchBlock,
  TmplAstTextAttribute,
} from '@angular/compiler';

import {TargetContext, TargetNodeKind} from './template_target';
import {selectorAttributes} from './template_utils';

/**
 * Differentiates different kinds of `AttributeCompletion`s.
 */
export enum AttributeCompletionKind {
  /**
   * Completion of an attribute from the HTML schema.
   *
   * Attributes often have a corresponding DOM property of the same name.
   */
  DomAttribute,

  /**
   * Completion of a property from the DOM schema.
   *
   * `DomProperty` completions are generated only for properties which don't share their name with
   * an HTML attribute.
   */
  DomProperty,

  /**
   * Completion of an event from the DOM schema.
   */
  DomEvent,

  /**
   * Completion of an attribute that results in a new directive being matched on an element.
   */
  DirectiveAttribute,

  /**
   * Completion of an attribute that results in a new structural directive being matched on an
   * element.
   */
  StructuralDirectiveAttribute,

  /**
   * Completion of an input from a directive which is either present on the element, or becomes
   * present after the addition of this attribute.
   */
  DirectiveInput,

  /**
   * Completion of an output from a directive which is either present on the element, or becomes
   * present after the addition of this attribute.
   */
  DirectiveOutput,
}

/**
 * Used to ensure Angular completions appear before DOM completions. Inputs and Outputs are
 * prioritized first while attributes which would match an additional directive are prioritized
 * second.
 *
 * This sort priority is based on the ASCII table. Other than `space`, the `!` is the first
 * printable character in the ASCII ordering.
 */
export enum AsciiSortPriority {
  First = '!',
  Second = '"',
}

export enum CompletionNodeContext {
  None,
  ElementTag,
  ElementAttributeKey,
  ElementAttributeValue,
  EventValue,
  TwoWayBinding,
}

export type BindingSugarKind = 'property' | 'event' | 'attribute';

export interface StructuralDirectiveMeta {
  selector: string | null;
  inputs: {hasBindingPropertyName(name: string): boolean};
}

export interface BlockCompletionKeyword {
  readonly name: string;
  readonly withParens: boolean;
}

export const BLOCKS_WITH_PARENS: readonly string[] = [
  'if',
  'else if',
  'for',
  'switch',
  'case',
  'defer',
];

export const BLOCKS_WITHOUT_PARENS: readonly string[] = [
  'else',
  'empty',
  'placeholder',
  'error',
  'loading',
  'default',
  'boundary',
];

export const BLOCK_COMPLETION_KEYWORDS: readonly BlockCompletionKeyword[] = [
  ...BLOCKS_WITH_PARENS.map((name) => ({name, withParens: true})),
  ...BLOCKS_WITHOUT_PARENS.map((name) => ({name, withParens: false})),
];

const SWITCH_BLOCK_COMPLETION_KEYWORDS: readonly BlockCompletionKeyword[] = [
  {name: 'case', withParens: true},
  {name: 'default', withParens: false},
];

export function getBlockCompletionsForParent(
  parent: TmplAstNode | AST | null,
): readonly BlockCompletionKeyword[] {
  if (parent instanceof TmplAstSwitchBlock) {
    return SWITCH_BLOCK_COMPLETION_KEYWORDS;
  }
  return BLOCK_COMPLETION_KEYWORDS;
}

export function buildBlockSnippet(
  insertSnippet: boolean,
  blockName: string,
  withParens: boolean,
): string {
  if (!insertSnippet) {
    return blockName;
  }
  if (blockName === 'for') {
    return `${blockName} (\${1:item} of \${2:items}; track \${3:\\$index}) {$4}`;
  }
  if (withParens) {
    return `${blockName} ($1) {$2}`;
  }
  return `${blockName} {$1}`;
}

export function getStructuralAttributes(meta: StructuralDirectiveMeta): string[] {
  if (meta.selector === null) {
    return [];
  }

  const structuralAttributes: string[] = [];
  const selectors = CssSelector.parse(meta.selector);
  for (const selector of selectors) {
    if (selector.element !== null && selector.element !== 'ng-template') {
      // This particular selector does not apply under structural directive syntax.
      continue;
    }

    // Every attribute of this selector must be name-only - no required values.
    const attributeSelectors = Array.from(selectorAttributes(selector));
    if (!attributeSelectors.every(([_, attrValue]) => attrValue === '')) {
      continue;
    }

    // Get every named selector.
    const attributes = attributeSelectors.map(([attrName, _]) => attrName);

    // Find the shortest attribute. This is the structural directive "base", and all potential
    // input bindings must begin with the base. E.g. in `*ngFor="let a of b"`, `ngFor` is the
    // base attribute, and the `of` binding key corresponds to an input of `ngForOf`.
    const baseAttr = attributes.reduce(
      (prev, curr) => (prev === null || curr.length < prev.length ? curr : prev),
      null as string | null,
    );
    if (baseAttr === null) {
      // No attributes in this selector?
      continue;
    }

    // Validate that the attributes are compatible with use as a structural directive.
    const isValid = (attr: string): boolean => {
      // The base attribute is valid by default.
      if (attr === baseAttr) {
        return true;
      }

      // Non-base attributes must all be prefixed with the base attribute.
      if (!attr.startsWith(baseAttr)) {
        return false;
      }

      // Non-base attributes must also correspond to directive inputs.
      if (!meta.inputs.hasBindingPropertyName(attr)) {
        return false;
      }

      // This attribute is compatible.
      return true;
    };

    if (!attributes.every(isValid)) {
      continue;
    }

    // This attribute is valid as a structural attribute for this directive.
    structuralAttributes.push(baseAttr);
  }

  return structuralAttributes;
}

const BINDING_SUGAR = /[\[\(\)\]]/g;

export function stripBindingSugar(binding: string): {name: string; kind: BindingSugarKind} {
  const name = binding.replace(BINDING_SUGAR, '');
  if (binding.startsWith('[')) {
    return {name, kind: 'property'};
  } else if (binding.startsWith('(')) {
    return {name, kind: 'event'};
  } else {
    return {name, kind: 'attribute'};
  }
}

export function nodeContextFromTarget(target: TargetContext): CompletionNodeContext {
  switch (target.kind) {
    case TargetNodeKind.ElementInTagContext:
      return CompletionNodeContext.ElementTag;
    case TargetNodeKind.ElementInBodyContext:
      // Completions in element bodies are for new attributes.
      return CompletionNodeContext.ElementAttributeKey;
    case TargetNodeKind.TwoWayBindingContext:
      return CompletionNodeContext.TwoWayBinding;
    case TargetNodeKind.AttributeInKeyContext:
      return CompletionNodeContext.ElementAttributeKey;
    case TargetNodeKind.AttributeInValueContext:
      if (target.node instanceof TmplAstBoundEvent) {
        return CompletionNodeContext.EventValue;
      } else if (target.node instanceof TmplAstTextAttribute) {
        return CompletionNodeContext.ElementAttributeValue;
      } else {
        return CompletionNodeContext.None;
      }
    default:
      // No special context is available.
      return CompletionNodeContext.None;
  }
}

/**
 * Filter out attribute completions that do not make sense for the current target node and context.
 * For example, if the user is completing on a property binding `[foo|]`, do not offer output event
 * completions.
 */
export function shouldIncludeAttributeCompletion(
  completion: {kind: AttributeCompletionKind; twoWayBindingSupported?: boolean},
  node: unknown,
  nodeContext: CompletionNodeContext,
): boolean {
  switch (completion.kind) {
    case AttributeCompletionKind.DomEvent:
      return !(node instanceof TmplAstBoundAttribute);
    case AttributeCompletionKind.DomAttribute:
    case AttributeCompletionKind.DomProperty:
      return !(node instanceof TmplAstBoundEvent);
    case AttributeCompletionKind.DirectiveInput:
      if (node instanceof TmplAstBoundEvent) {
        return false;
      }
      if (
        !completion.twoWayBindingSupported &&
        nodeContext === CompletionNodeContext.TwoWayBinding
      ) {
        return false;
      }
      return true;
    case AttributeCompletionKind.DirectiveOutput:
      return !(node instanceof TmplAstBoundAttribute);
    case AttributeCompletionKind.DirectiveAttribute:
      return !(node instanceof TmplAstBoundAttribute || node instanceof TmplAstBoundEvent);
    default:
      return true;
  }
}

/**
 * Determines whether a cursor position inside a `TmplAstLetDeclaration` is after the `=` sign
 * (where expression completions should be offered) rather than inside or before the binding
 * pattern.
 */
export function isPositionAfterLetEquals(decl: TmplAstLetDeclaration, position: number): boolean {
  if (decl.name instanceof TmplAstLetIdentifierBinding) {
    return true;
  }
  const searchFrom = Math.max(0, decl.nameSpan.end.offset - decl.sourceSpan.start.offset);
  const eqIndex = decl.sourceSpan.toString().indexOf('=', searchFrom);
  return eqIndex !== -1 && position > decl.sourceSpan.start.offset + eqIndex;
}
