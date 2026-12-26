/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  LetBindingPattern,
  LetDeclaration,
  LetIdentifierBinding,
  LetObjectBindingPattern,
} from '../../render3/r3_ast';
import {Context} from './context';
import type {Scope} from './scope';
import {TcbOp} from './base';
import {TcbExpr} from './codegen';
import {tcbExpression} from './expression';

const VALID_JS_IDENTIFIER = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;

/**
 * A `TcbOp` which generates a constant (or destructuring declaration) for a `LetDeclaration`.
 */
export class TcbLetDeclarationOp extends TcbOp {
  constructor(
    private tcb: Context,
    private scope: Scope,
    private node: LetDeclaration,
    private bindingIds: Map<LetIdentifierBinding, string>,
  ) {
    super();
  }

  /**
   * `@let` declarations are mandatory, because their expressions
   * should be checked even if they aren't referenced anywhere.
   */
  override readonly optional = false;

  override execute(): TcbExpr | null {
    const value = tcbExpression(this.node.value, this.tcb, this.scope).wrapForTypeChecker();
    const pattern = this.printPattern(this.node.name);
    // Value needs to be wrapped, because spans for the expressions inside of it can
    // be picked up incorrectly as belonging to the full variable declaration.
    const varStatement = new TcbExpr(`const ${pattern} = ${value.print()}`);
    varStatement.addParseSpanInfo(this.node.sourceSpan);
    this.scope.addStatement(varStatement);
    return null;
  }

  private printPattern(pattern: LetBindingPattern): string {
    if (pattern instanceof LetIdentifierBinding) {
      const id = this.tcb.allocateId();
      this.bindingIds.set(pattern, id);
      return new TcbExpr(id).addParseSpanInfo(pattern.nameSpan).print();
    }

    if (pattern instanceof LetObjectBindingPattern) {
      if (pattern.properties.length === 0) {
        return new TcbExpr('{}').addParseSpanInfo(pattern.sourceSpan).print();
      }
      const props = pattern.properties.map((prop) => {
        const keyText =
          prop.quoted || !VALID_JS_IDENTIFIER.test(prop.propertyName)
            ? JSON.stringify(prop.propertyName)
            : prop.propertyName;
        const keyExpr = new TcbExpr(keyText).addParseSpanInfo(prop.propertyNameSpan);
        const bindingText = this.printPattern(prop.binding);
        return `${keyExpr.print()}: ${bindingText}`;
      });
      return new TcbExpr(`{ ${props.join(', ')} }`).addParseSpanInfo(pattern.sourceSpan).print();
    }

    const elements = pattern.elements.map((el) => (el === null ? '' : this.printPattern(el)));
    const needsTrailingComma =
      elements.length > 0 && pattern.elements[pattern.elements.length - 1] === null;
    const inner = elements.join(', ') + (needsTrailingComma ? ',' : '');
    return new TcbExpr(`[${inner}]`).addParseSpanInfo(pattern.sourceSpan).print();
  }
}
