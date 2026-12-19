/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {AST} from '../expression_parser/ast';
import * as html from '../ml_parser/ast';
import {ParseError, ParseSourceSpan} from '../parse_util';
import {BindingParser} from '../template_parser/binding_parser';

import * as t from './r3_ast';
import {LET_PATTERN, parseLetParameters} from './util';

/** Pattern used to identify a boundary `when` expression. */
const WHEN_PATTERN = /^when\s+/;
const ALIAS_PATTERN = /^\s*[$A-Z_][0-9A-Z_$]*\s*=/i;

export function isBoundaryErrorVariableParameter(expression: string): boolean {
  return LET_PATTERN.test(expression) || ALIAS_PATTERN.test(expression);
}

export function getBoundaryErrorConditionStart(expression: string): number | null {
  if (isBoundaryErrorVariableParameter(expression)) {
    return null;
  }

  const prefix = WHEN_PATTERN.exec(expression)?.[0];
  return prefix && prefix.length < expression.length ? prefix.length : null;
}

export function parseBoundaryErrorCondition(
  parameter: html.BlockParameter,
  start: number,
  bindingParser: BindingParser,
): AST {
  return bindingParser.parseBinding(
    parameter.expression.slice(start),
    false,
    parameter.sourceSpan,
    parameter.sourceSpan.start.offset + start,
  ).ast;
}

export function isConnectedBoundaryErrorBlock(name: string): boolean {
  return name === 'error';
}

export function createBoundaryBlock(
  ast: html.Block,
  connectedBlocks: html.Block[],
  visitor: html.Visitor,
  bindingParser: BindingParser,
): {node: t.BoundaryBlock | null; errors: ParseError[]} {
  const errors: ParseError[] = [];
  const errorBlocks: t.BoundaryErrorBlock[] = [];

  if (ast.parameters.length > 0) {
    errors.push(new ParseError(ast.sourceSpan, '@boundary block cannot have parameters'));
  }

  for (let blockIndex = 0; blockIndex < connectedBlocks.length; blockIndex++) {
    const block = connectedBlocks[blockIndex];
    if (block.name !== 'error') {
      errors.push(
        new ParseError(block.sourceSpan, `Unrecognized @boundary connected block @${block.name}`),
      );
      continue;
    }
    const emptySpan = new ParseSourceSpan(block.startSourceSpan.end, block.startSourceSpan.end);
    const contextVariables: t.Variable[] = [
      new t.Variable('$error', '$error', emptySpan, emptySpan, emptySpan),
      new t.Variable('$reset', '$reset', emptySpan, emptySpan, emptySpan),
    ];
    let expression: AST | null = null;

    for (const param of block.parameters) {
      const letMatch = param.expression.match(LET_PATTERN);
      const isAliasMatch = ALIAS_PATTERN.test(param.expression);

      if (letMatch !== null || isAliasMatch) {
        const expressionToParse = letMatch !== null ? letMatch[1] : param.expression;
        const variablesSpan =
          letMatch !== null
            ? new ParseSourceSpan(
                param.sourceSpan.start.moveBy(letMatch[0].length - letMatch[1].length),
                param.sourceSpan.end,
              )
            : param.sourceSpan;

        parseLetParameters(
          param.sourceSpan,
          expressionToParse,
          variablesSpan,
          contextVariables,
          errors,
          (name, variableName, sourceSpan) => {
            if (variableName !== '$error' && variableName !== '$reset') {
              errors.push(
                new ParseError(
                  sourceSpan,
                  `Unknown context variable "${variableName}". Only "$error" and "$reset" are allowed`,
                ),
              );
            } else if (contextVariables.some((v) => v.name === name)) {
              errors.push(
                new ParseError(sourceSpan, `Duplicate "let" parameter variable "${name}"`),
              );
            }
          },
          '@error block',
          '$error',
        );
        continue;
      }

      const conditionStart = getBoundaryErrorConditionStart(param.expression);
      if (conditionStart !== null) {
        if (expression !== null) {
          errors.push(
            new ParseError(param.sourceSpan, '@error block can only have one "when" expression'),
          );
        } else {
          expression = parseBoundaryErrorCondition(param, conditionStart, bindingParser);
        }
        continue;
      }

      errors.push(
        new ParseError(
          param.sourceSpan,
          `Unrecognized @error block parameter "${param.expression}"`,
        ),
      );
    }

    errorBlocks.push(
      new t.BoundaryErrorBlock(
        html.visitAll(visitor, block.children, block.children),
        contextVariables,
        expression,
        block.nameSpan,
        block.sourceSpan,
        block.startSourceSpan,
        block.endSourceSpan,
        block.i18n,
      ),
    );
  }

  let hasUnconditionalErrorBlock = false;
  for (let i = 0; i < errorBlocks.length; i++) {
    const errorBlock = errorBlocks[i];
    if (errorBlock.expression === null) {
      if (hasUnconditionalErrorBlock) {
        errors.push(
          new ParseError(
            errorBlock.sourceSpan,
            '@boundary block can only have one unconditional @error block',
          ),
        );
      } else if (i !== errorBlocks.length - 1) {
        errors.push(
          new ParseError(
            errorBlock.sourceSpan,
            'Unconditional @error block must be the last @error block in the boundary chain',
          ),
        );
      }
      hasUnconditionalErrorBlock = true;
    }
  }

  let wholeSourceSpan = ast.sourceSpan;
  const lastErrorBlock = errorBlocks[errorBlocks.length - 1];
  if (lastErrorBlock !== undefined) {
    wholeSourceSpan = new ParseSourceSpan(ast.startSourceSpan.start, lastErrorBlock.sourceSpan.end);
  }
  const endSourceSpan =
    errorBlocks.length > 0 ? errorBlocks[errorBlocks.length - 1].endSourceSpan : ast.endSourceSpan;

  const node = new t.BoundaryBlock(
    html.visitAll(visitor, ast.children, ast.children),
    errorBlocks,
    ast.nameSpan,
    wholeSourceSpan,
    ast.sourceSpan,
    ast.startSourceSpan,
    endSourceSpan,
    ast.i18n,
  );

  return {node, errors};
}
