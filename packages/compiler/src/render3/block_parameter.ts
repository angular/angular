/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {AST, ASTWithSource} from '../expression_parser/ast';
import {BlockParameter} from '../ml_parser/ast';
import {ParseError, ParseLocation, ParseSourceFile, ParseSourceSpan} from '../parse_util';

import {
  getBoundaryErrorConditionStart,
  isBoundaryErrorVariableParameter,
  parseBoundaryErrorCondition,
} from './r3_boundaries';
import {parseDeferredBlockParameters} from './r3_deferred_blocks';
import {makeBindingParser} from './view/template';

export interface BlockParameterExpression {
  /** The Angular expression, with source offsets into the original input. */
  expression: AST;
  /**
   * Source range to use when formatting this part of the parameter. For a viewport options
   * expression, this also covers the enclosing `viewport(...)` call.
   */
  sourceSpan: ParseSourceSpan;
}

export interface ParsedBlockParameter {
  /** Empty if the parameter has no expressions or if parsing produced errors. */
  expressions: readonly BlockParameterExpression[];
  errors: readonly ParseError[];
}

/**
 * Parses the expressions in one control-flow block parameter, without parsing a template body.
 *
 * Supports `defer` parameters and `error` parameters belonging to `@boundary`. Pass the block
 * name without the leading `@`, and a single semicolon-delimited parameter, without its delimiter.
 * Returns null for block names that are not supported.
 *
 * Pass a parameter from the HTML AST to preserve template offsets, or a string for offsets
 * relative to the parameter text. This does not validate the enclosing block, sibling parameters,
 * expressions' types, or references in the template.
 */
export function parseBlockParameter(
  blockName: string,
  parameter: string | BlockParameter,
  sourceUrl = '',
): ParsedBlockParameter | null {
  if (blockName !== 'defer' && blockName !== 'error') {
    return null;
  }

  if (typeof parameter === 'string') {
    const file = new ParseSourceFile(parameter, sourceUrl);
    const fullStart = new ParseLocation(file, 0, 0, 0);
    const expression = parameter.trimStart();
    parameter = new BlockParameter(
      expression,
      new ParseSourceSpan(
        fullStart.moveBy(parameter.length - expression.length),
        fullStart.moveBy(parameter.length),
        fullStart,
      ),
    );
  }

  const expressions: BlockParameterExpression[] = [];
  const bindingParser = makeBindingParser();
  const errors = bindingParser.errors;
  const {sourceSpan} = parameter;

  const addBinding = (binding: AST) => {
    const expression = binding instanceof ASTWithSource ? binding.ast : binding;
    const {start, end} = expression.sourceSpan;
    expressions.push({
      expression,
      sourceSpan: new ParseSourceSpan(
        sourceSpan.start.moveBy(start - sourceSpan.start.offset),
        sourceSpan.start.moveBy(end - sourceSpan.start.offset),
      ),
    });
  };

  if (blockName === 'defer') {
    const {triggers, prefetchTriggers, hydrateTriggers} = parseDeferredBlockParameters(
      [parameter],
      sourceSpan,
      bindingParser,
      errors,
      (expression, sourceSpan) => expressions.push({expression, sourceSpan}),
    );
    for (const {when} of [triggers, prefetchTriggers, hydrateTriggers]) {
      if (when) {
        addBinding(when.value);
      }
    }
  } else {
    const start = getBoundaryErrorConditionStart(parameter.expression);
    if (start !== null) {
      addBinding(parseBoundaryErrorCondition(parameter, start, bindingParser));
    } else if (!isBoundaryErrorVariableParameter(parameter.expression)) {
      errors.push(
        new ParseError(sourceSpan, `Unrecognized @error block parameter "${parameter.expression}"`),
      );
    }
  }

  return {expressions: errors.length === 0 ? expressions : [], errors};
}
