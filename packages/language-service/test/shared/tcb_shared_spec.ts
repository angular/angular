/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {parseTemplate} from '@angular/compiler';
import {ExpressionIdentifier, SymbolKind} from '@angular/compiler-cli/private/hybrid_analysis';
import ts from 'typescript';

import * as privateEntry from '../../private';
import {resolveSignatureHelpTarget} from '../../src/shared/signature_help';
import {getTcbNodesOfTemplateAtPosition} from '../../src/shared/tcb_target';
import {
  findTightestNode,
  getParentClassDeclaration,
  unwrapTcbSpanTarget,
} from '../../src/shared/tcb_utils';
import {getTargetAtPosition} from '../../src/shared/template_target';

describe('shared :tcb modules', () => {
  describe('findTightestNode and getParentClassDeclaration', () => {
    it('finds the tightest TS node and enclosing class declaration', () => {
      const code = `export class MyCmp { prop = 42; }`;
      const sf = ts.createSourceFile('test.ts', code, ts.ScriptTarget.Latest, true);
      const pos = code.indexOf('prop');
      const node = findTightestNode(sf, pos);
      expect(node).toBeDefined();
      expect(ts.isIdentifier(node!)).toBeTrue();
      expect(node!.getText(sf)).toBe('prop');

      const cls = getParentClassDeclaration(node!);
      expect(cls).toBeDefined();
      expect(cls!.name?.text).toBe('MyCmp');
    });
  });

  describe('unwrapTcbSpanTarget', () => {
    it('filters out synthetic $event parameter nodes marked with EVENT_PARAMETER', () => {
      const tcb = `function _tcb() { const fn = function($event /*T:${ExpressionIdentifier.EVENT_PARAMETER}*/: any) {}; }`;
      const sf = ts.createSourceFile('test.ngtypecheck.ts', tcb, ts.ScriptTarget.Latest, true);
      const offset = tcb.indexOf('$event');
      expect(unwrapTcbSpanTarget(sf, offset)).toBeNull();
    });

    it('unwraps VARIABLE_AS_EXPRESSION type assertions back to the variable name', () => {
      const tcb = `function _tcb() { var _t1 = (null! as DirA) /*T:${ExpressionIdentifier.VARIABLE_AS_EXPRESSION}*/; }`;
      const sf = ts.createSourceFile('test.ngtypecheck.ts', tcb, ts.ScriptTarget.Latest, true);
      // Position inside the parenthesized `as` expression that carries the T:VAE trailing comment.
      const offset = tcb.indexOf('(null!');
      const result = unwrapTcbSpanTarget(sf, offset);
      expect(result).not.toBeNull();
      expect(result!.wasUnwrapped).toBeTrue();
      expect(tcb.substring(result!.span.start, result!.span.start + result!.span.length)).toBe(
        '_t1',
      );
    });

    it('returns non-special TCB nodes without unwrapping', () => {
      const tcb = `function _tcb(ctx: any) { ctx.title; }`;
      const sf = ts.createSourceFile('test.ngtypecheck.ts', tcb, ts.ScriptTarget.Latest, true);
      const offset = tcb.indexOf('title');
      const result = unwrapTcbSpanTarget(sf, offset);
      expect(result).not.toBeNull();
      expect(result!.wasUnwrapped).toBeFalse();
      expect(result!.node.getText(sf)).toBe('title');
    });
  });

  describe('resolveSignatureHelpTarget', () => {
    it('resolves RawExpression inside a call argument to its shim position and enclosing Call', () => {
      const template = '{{ foo(bar) }}';
      const {nodes} = parseTemplate(template, '/test.html', {
        leadingTriviaChars: [],
        preserveWhitespaces: true,
      });
      const target = getTargetAtPosition(nodes, template.indexOf('bar') + 1)!;
      const result = resolveSignatureHelpTarget(
        target,
        {kind: SymbolKind.Expression, tcbLocation: {positionInFile: 42}},
        undefined,
      );
      expect(result).not.toBeNull();
      expect(result!.shimPosition).toBe(42);
      expect(
        template.substring(result!.callExpr.argumentSpan.start, result!.callExpr.argumentSpan.end),
      ).toBe('bar');
    });

    it('returns null for RawExpression outside any call', () => {
      const template = '{{ bar }}';
      const {nodes} = parseTemplate(template, '/test.html', {
        leadingTriviaChars: [],
        preserveWhitespaces: true,
      });
      const target = getTargetAtPosition(nodes, template.indexOf('bar') + 1)!;
      expect(
        resolveSignatureHelpTarget(
          target,
          {kind: SymbolKind.Expression, tcbLocation: {positionInFile: 10}},
          undefined,
        ),
      ).toBeNull();
    });

    it('resolves CallExpressionInArgContext to ts.CallExpression.arguments.pos in the TCB', () => {
      const template = '{{ foo() }}';
      const {nodes} = parseTemplate(template, '/test.html', {
        leadingTriviaChars: [],
        preserveWhitespaces: true,
      });
      const target = getTargetAtPosition(nodes, template.indexOf('()') + 1)!;
      const tcb = `function _tcb(ctx: any) { ctx.foo(); }`;
      const sf = ts.createSourceFile('test.ngtypecheck.ts', tcb, ts.ScriptTarget.Latest, true);

      const result = resolveSignatureHelpTarget(
        target,
        {kind: SymbolKind.Expression, tcbLocation: {positionInFile: tcb.indexOf('ctx.foo')}},
        sf,
      );
      expect(result).not.toBeNull();
      expect(result!.shimPosition).toBe(tcb.indexOf('()') + 1);
    });
  });

  describe('getTcbNodesOfTemplateAtPosition', () => {
    it('finds matching PropertyAccessExpression.name in synthetic TCB via span comments', () => {
      const template = '{{ title }}';
      const {nodes} = parseTemplate(template, '/test.html', {
        leadingTriviaChars: [],
        preserveWhitespaces: true,
      });
      const titleStart = template.indexOf('title');
      const titleEnd = titleStart + 'title'.length;
      const tcb = `function _tcb(ctx: any) { ctx.title /*${titleStart},${titleEnd}*/; }`;
      const sf = ts.createSourceFile('test.ngtypecheck.ts', tcb, ts.ScriptTarget.Latest, true);

      const info = getTcbNodesOfTemplateAtPosition(nodes, titleStart + 2, sf);
      expect(info).not.toBeNull();
      expect(info!.nodes.length).toBe(1);
      expect(info!.nodes[0].getText(sf)).toBe('title');
    });
  });

  describe('@angular/language-service/private entry point', () => {
    it('exports both existing target APIs and newly extracted shared helpers', () => {
      const template = '@if (ok) {<div>{{ name }}</div>}';
      const {nodes} = parseTemplate(template, '/test.html', {
        leadingTriviaChars: [],
        preserveWhitespaces: true,
      });

      const target = privateEntry.getTargetAtPosition(nodes, template.indexOf('name') + 1);
      expect(target?.context.kind).toBe(privateEntry.TargetNodeKind.RawExpression);
      expect(privateEntry.getOutliningSpansForTemplate(nodes).length).toBe(1);
      expect(
        privateEntry.getLinkedEditingRangeForTemplate(nodes, template.indexOf('div') + 1)?.ranges
          .length,
      ).toBe(2);
      expect(
        privateEntry.getSelectionRangeForTemplate(nodes, template.indexOf('name') + 1),
      ).toBeDefined();
      expect(privateEntry.getDocumentSymbolsForTemplate(nodes)[0].text).toBe('@if (ok)');
      expect(typeof privateEntry.getTcbNodesOfTemplateAtPosition).toBe('function');
      expect(typeof privateEntry.getBuiltInQuickInfo).toBe('function');
      expect(typeof privateEntry.resolveSignatureHelpTarget).toBe('function');
      expect(typeof privateEntry.getStructuralAttributes).toBe('function');
      expect(typeof privateEntry.unwrapTcbSpanTarget).toBe('function');
      expect(typeof privateEntry.getRenameTextAndSpanAtPosition).toBe('function');
    });
  });
});
