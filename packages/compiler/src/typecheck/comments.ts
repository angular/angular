/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

/** Used to identify what type the comment is. */
export enum CommentTriviaType {
  DIAGNOSTIC = 'D',
  EXPRESSION_TYPE_IDENTIFIER = 'T',
}

/** Identifies what the TCB expression is for (for example, a directive declaration). */
export enum ExpressionIdentifier {
  DIRECTIVE = 'DIR',
  HOST_DIRECTIVE = 'HOSTDIR',
  COMPONENT_COMPLETION = 'COMPCOMP',
  EVENT_PARAMETER = 'EP',
  VARIABLE_AS_EXPRESSION = 'VAE',
}

export const REMAPPED_PROPERTY_MARKER_PREFIX: string = `${CommentTriviaType.DIAGNOSTIC}:remap:`;

/**
 * Parses a `D:remap:<original>:<mapped>` comment marker emitted on remapped custom element
 * property accesses.
 */
export function parseRemappedPropertyMarker(
  commentText: string,
): {original: string; mapped: string} | null {
  if (!commentText.startsWith(REMAPPED_PROPERTY_MARKER_PREFIX)) {
    return null;
  }
  const rest = commentText.slice(REMAPPED_PROPERTY_MARKER_PREFIX.length);
  const colonIdx = rest.indexOf(':');
  if (colonIdx === -1) {
    return null;
  }
  return {original: rest.slice(0, colonIdx), mapped: rest.slice(colonIdx + 1)};
}

/**
 * Formats the diagnostic hint appended to `TS2339`/`TS2551` errors on remapped DOM properties.
 */
export function formatRemappedPropertyHint(original: string, mapped: string): string {
  return `Angular remaps '[${original}]' to '${mapped}' at runtime. If this custom element expects an attribute or a lowercase property, use '[attr.${original}]' instead.`;
}

/**
 * Formats the `NG8001` unknown element diagnostic message for a custom element tag name.
 */
export function formatUnknownElementMessage(tagName: string, isStandalone: boolean): string {
  const schemas = `'${isStandalone ? '@Component' : '@NgModule'}.schemas'`;
  let errorMsg = `'${tagName}' is not a known element:\n`;
  errorMsg += `1. If '${tagName}' is an Angular component, then verify that it is ${
    isStandalone ? "included in the '@Component.imports' of this component" : 'part of this module'
  }.\n`;
  errorMsg += `2. If '${tagName}' is a Web Component then add 'CUSTOM_ELEMENTS_SCHEMA' to the ${schemas} of this component to suppress this message.`;
  return errorMsg;
}
