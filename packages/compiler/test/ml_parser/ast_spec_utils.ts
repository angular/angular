/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as html from '../../src/ml_parser/ast';
import {ParseTreeResult} from '../../src/ml_parser/parser';
import {ParseLocation, ParseSourceSpan} from '../../src/parse_util';

export function humanizeDom(parseResult: ParseTreeResult, addSourceSpan: boolean = false): any[] {
  if (parseResult.errors.length > 0) {
    const errorString = parseResult.errors.join('\n');
    throw new Error(`Unexpected parse errors:\n${errorString}`);
  }

  return humanizeNodes(parseResult.rootNodes, addSourceSpan);
}

export function humanizeDomSourceSpans(parseResult: ParseTreeResult): any[] {
  return humanizeDom(parseResult, true);
}

export function humanizeNodes(nodes: html.Node[], addSourceSpan: boolean = false): any[] {
  const humanizer = new _Humanizer(addSourceSpan);
  html.visitAll(humanizer, nodes);
  return humanizer.result;
}

export function humanizeLineColumn(location: ParseLocation): string {
  return `${location.line}:${location.col}`;
}

class _Humanizer implements html.Visitor {
  result: any[] = [];
  elDepth: number = 0;

  constructor(private includeSourceSpan: boolean) {}

  visitElement(element: html.Element): any {
    const res = this._appendContext(element, [html.Element, element.name, this.elDepth++]);
    if (element.isSelfClosing) {
      res.push('#selfClosing');
    }
    if (this.includeSourceSpan) {
      res.push(element.startSourceSpan.toString() ?? null);
      res.push(element.endSourceSpan?.toString() ?? null);
    }
    this.result.push(res);
    html.visitAll(this, element.attrs);
    html.visitAll(this, element.children);
    this.elDepth--;
  }

  visitAttribute(attribute: html.Attribute): any {
    const valueTokens = attribute.valueTokens ?? [];
    const res = this._appendContext(attribute, [
      html.Attribute,
      attribute.name,
      attribute.value,
      ...valueTokens.map((token) => token.parts),
    ]);
    this.result.push(res);
  }

  visitText(text: html.Text): any {
    const res = this._appendContext(text, [
      html.Text,
      text.value,
      this.elDepth,
      ...text.tokens.map((token) => token.parts),
    ]);
    this.result.push(res);
  }

  visitComment(comment: html.Comment): any {
    const res = this._appendContext(comment, [html.Comment, comment.value, this.elDepth]);
    this.result.push(res);
  }

  visitExpansion(expansion: html.Expansion): any {
    const res = this._appendContext(expansion, [
      html.Expansion,
      expansion.switchValue,
      expansion.type,
      this.elDepth++,
    ]);
    this.result.push(res);
    html.visitAll(this, expansion.cases);
    this.elDepth--;
  }

  visitExpansionCase(expansionCase: html.ExpansionCase): any {
    const res = this._appendContext(expansionCase, [
      html.ExpansionCase,
      expansionCase.value,
      this.elDepth,
    ]);
    this.result.push(res);
  }

  visitBlock(block: html.Block) {
    const res = this._appendContext(block, [html.Block, block.name, this.elDepth++]);
    if (this.includeSourceSpan) {
      res.push(block.startSourceSpan.toString() ?? null);
      res.push(block.endSourceSpan?.toString() ?? null);
    }
    this.result.push(res);
    html.visitAll(this, block.parameters);
    html.visitAll(this, block.children);
    this.elDepth--;
  }

  visitBlockParameter(parameter: html.BlockParameter) {
    this.result.push(this._appendContext(parameter, [html.BlockParameter, parameter.expression]));
  }

  visitLetDeclaration(decl: html.LetDeclaration) {
    const name =
      decl.name instanceof html.LetIdentifierBinding ? decl.name.name : decl.nameSpan.toString();
    const res = this._appendContext(decl, [html.LetDeclaration, name, decl.value]);

    if (this.includeSourceSpan) {
      res.push(decl.nameSpan?.toString() ?? null);
      res.push(decl.valueSpan?.toString() ?? null);
    }

    this.result.push(res);

    if (!(decl.name instanceof html.LetIdentifierBinding)) {
      this._humanizeLetBindingPattern(decl.name);
    }
  }

  private _humanizeLetBindingPattern(pattern: html.LetBindingPattern) {
    if (pattern instanceof html.LetIdentifierBinding) {
      this.result.push(this._appendContext(pattern, [html.LetIdentifierBinding, pattern.name]));
    } else if (pattern instanceof html.LetObjectBindingPattern) {
      this.result.push(this._appendContext(pattern, [html.LetObjectBindingPattern]));
      for (const prop of pattern.properties) {
        const res = this._appendContext(prop, [
          html.LetObjectBindingProperty,
          prop.propertyName,
          prop.isShorthand,
          prop.quoted,
        ]);
        if (this.includeSourceSpan) {
          res.push(prop.propertyNameSpan.toString());
        }
        this.result.push(res);
        this._humanizeLetBindingPattern(prop.binding);
      }
    } else {
      this.result.push(this._appendContext(pattern, [html.LetArrayBindingPattern]));
      for (const el of pattern.elements) {
        if (el !== null) {
          this._humanizeLetBindingPattern(el);
        } else {
          this.result.push([null]);
        }
      }
    }
  }

  private _appendContext(ast: {sourceSpan: ParseSourceSpan}, input: any[]): any[] {
    if (!this.includeSourceSpan) return input;
    input.push(ast.sourceSpan.toString());
    if (ast.sourceSpan.fullStart.offset !== ast.sourceSpan.start.offset) {
      input.push(
        ast.sourceSpan.fullStart.file.content.substring(
          ast.sourceSpan.fullStart.offset,
          ast.sourceSpan.end.offset,
        ),
      );
    }
    return input;
  }
}
