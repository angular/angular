/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  AST,
  Binary,
  BindingPipe,
  LiteralPrimitive,
  PropertyRead,
  SafePropertyRead,
  TmplAstBoundAttribute,
  TmplAstBoundEvent,
  TmplAstElement,
  TmplAstLetDeclaration,
  TmplAstLetIdentifierBinding,
  TmplAstLetObjectBindingProperty,
  TmplAstNode,
  TmplAstReference,
  TmplAstTextAttribute,
  TmplAstVariable,
} from '@angular/compiler';

import {isWithin, TextSpan, toTextSpan} from './template_utils';

export interface RenameTextAndSpan {
  text: string;
  span: TextSpan;
}

/**
 * Finds the text and `TextSpan` for the node at a position in a template.
 */
export function getRenameTextAndSpanAtPosition(
  node: TmplAstNode | AST | TmplAstLetIdentifierBinding | TmplAstLetObjectBindingProperty,
  position: number,
): RenameTextAndSpan | null {
  if (
    node instanceof TmplAstBoundAttribute ||
    node instanceof TmplAstTextAttribute ||
    node instanceof TmplAstBoundEvent
  ) {
    return node.keySpan === undefined ? null : {text: node.name, span: toTextSpan(node.keySpan)};
  } else if (
    node instanceof TmplAstLetDeclaration &&
    node.name instanceof TmplAstLetIdentifierBinding &&
    isWithin(position, node.nameSpan)
  ) {
    return {text: node.name.name, span: toTextSpan(node.nameSpan)};
  } else if (node instanceof TmplAstLetIdentifierBinding) {
    return {text: node.name, span: toTextSpan(node.nameSpan)};
  } else if (node instanceof TmplAstLetObjectBindingProperty) {
    return node.quoted ? null : {text: node.propertyName, span: toTextSpan(node.propertyNameSpan)};
  } else if (node instanceof TmplAstVariable || node instanceof TmplAstReference) {
    if (isWithin(position, node.keySpan)) {
      return {text: node.keySpan.toString(), span: toTextSpan(node.keySpan)};
    } else if (node.valueSpan && isWithin(position, node.valueSpan)) {
      return {text: node.valueSpan.toString(), span: toTextSpan(node.valueSpan)};
    }
  } else if (
    node instanceof PropertyRead ||
    node instanceof SafePropertyRead ||
    node instanceof BindingPipe
  ) {
    return {text: node.name, span: toTextSpan(node.nameSpan)};
  } else if (
    node instanceof Binary &&
    node.operation === '=' &&
    node.left instanceof PropertyRead
  ) {
    return getRenameTextAndSpanAtPosition(node.left, position);
  } else if (node instanceof LiteralPrimitive) {
    const span = toTextSpan(node.sourceSpan);
    if (typeof node.value === 'string') {
      // The span of a string literal includes the quotes but they should be removed for renaming.
      span.start += 1;
      span.length -= 2;
    }
    return {text: `${node.value}`, span};
  } else if (node instanceof TmplAstElement) {
    return {text: node.name, span: toTextSpan(node.startSourceSpan)};
  }

  return null;
}
