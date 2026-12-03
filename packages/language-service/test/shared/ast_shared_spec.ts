/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  CssSelector,
  ParseError,
  parseTemplate,
  TmplAstBlockNode,
  TmplAstBoundAttribute,
  TmplAstBoundEvent,
  TmplAstDeferredBlock,
  TmplAstDeferredBlockError,
  TmplAstDeferredBlockLoading,
  TmplAstDeferredBlockPlaceholder,
  TmplAstDeferredTrigger,
  TmplAstElement,
  TmplAstForLoopBlock,
  TmplAstForLoopBlockEmpty,
  TmplAstIfBlockBranch,
  TmplAstNode,
  TmplAstSwitchBlock,
  TmplAstSwitchBlockCaseGroup,
  TmplAstTemplate,
  TmplAstTextAttribute,
} from '@angular/compiler';

import {
  AttributeCompletionKind,
  BLOCK_COMPLETION_KEYWORDS,
  buildBlockSnippet,
  CompletionNodeContext,
  getBlockCompletionsForParent,
  getStructuralAttributes,
  nodeContextFromTarget,
  shouldIncludeAttributeCompletion,
  stripBindingSugar,
} from '../../src/shared/completion_utils';
import {
  getDocumentSymbolsForTemplate,
  TemplateLspSymbolKind,
} from '../../src/shared/document_symbols';
import {getLinkedEditingRangeForTemplate} from '../../src/shared/linked_editing_range';
import {getOutliningSpansForTemplate} from '../../src/shared/outlining_spans';
import {
  getBuiltInQuickInfo,
  getDollarAnyQuickInfo,
  getDollarSafeNavigationMigrationQuickInfo,
  getNgTemplateQuickInfo,
  isDollarAny,
  isDollarSafeNavigationMigration,
} from '../../src/shared/quick_info_built_ins';
import {getRenameTextAndSpanAtPosition} from '../../src/shared/rename_utils';
import {
  getSelectionRangeForTemplate,
  TemplateSelectionRange,
} from '../../src/shared/smart_selection';
import {
  getTargetAtPosition,
  isScopedNode,
  SingleNodeTarget,
  TargetNodeKind,
} from '../../src/shared/template_target';
import {
  getDirectiveMatchesForAttribute,
  getDirectiveMatchesForElementTag,
  getTextSpanOfNode,
  isBoundEventWithSyntheticHandler,
  isDollarEvent,
  isWithin,
  makeElementSelector,
  selectorAttributes,
  TextSpan,
  toAttributeCssSelector,
} from '../../src/shared/template_utils';

function parse(templateWithCursor: string): {
  template: string;
  nodes: TmplAstNode[];
  errors: ParseError[] | null;
  position: number;
} {
  const position = templateWithCursor.indexOf('¦');
  const template = position >= 0 ? templateWithCursor.replace('¦', '') : templateWithCursor;
  const parsed = parseTemplate(template, '/test.html', {
    leadingTriviaChars: [],
    preserveWhitespaces: true,
    alwaysAttemptHtmlToR3AstConversion: true,
  });
  return {template, nodes: parsed.nodes, errors: parsed.errors, position};
}

function sliceSpan(text: string, span: TextSpan): string {
  return text.substring(span.start, span.start + span.length);
}

describe('shared :ast modules', () => {
  describe('template_utils', () => {
    it('isWithin treats start and end offsets inclusively', () => {
      const {nodes} = parse('<div>hello</div>');
      const div = nodes[0] as TmplAstElement;
      const span = div.startSourceSpan; // "<div>" -> 0..5
      expect(isWithin(span.start.offset - 1, span)).toBeFalse();
      expect(isWithin(span.start.offset, span)).toBeTrue();
      expect(isWithin(span.start.offset + 2, span)).toBeTrue();
      expect(isWithin(span.end.offset, span)).toBeTrue();
      expect(isWithin(span.end.offset + 1, span)).toBeFalse();
    });

    it('selectorAttributes yields every attribute pair in multi-attribute selectors', () => {
      const [selector] = CssSelector.parse('div[foo][bar="baz"][qux]');
      expect(Array.from(selectorAttributes(selector))).toEqual([
        ['foo', ''],
        ['bar', 'baz'],
        ['qux', ''],
      ]);
    });

    it('builds element selectors and escapes $ in attribute selectors', () => {
      const {nodes} = parse('<div foo="a$b" [bar]="1" (click)="fn()"></div>');
      const div = nodes[0] as TmplAstElement;
      expect(toAttributeCssSelector(div.attributes[0])).toBe('[foo=a\\$b]');
      expect(toAttributeCssSelector(div.inputs[0])).toBe('[bar]');
      expect(toAttributeCssSelector(div.outputs[0])).toBe('[click]');
      expect(makeElementSelector(div)).toBe('div[foo=a\\$b][bar][click]');
    });

    it('matches directives by element tag and by attribute via elimination', () => {
      const {nodes} = parse('<button mat-button [color]="c"></button>');
      const button = nodes[0] as TmplAstElement;
      const dirs = [
        {name: 'ButtonTag', selector: 'button[mat-button]'},
        {name: 'AttrOnly', selector: '[mat-button]'},
        {name: 'ColorDir', selector: '[color]'},
        {name: 'Unrelated', selector: 'span'},
      ];

      const tagMatches = getDirectiveMatchesForElementTag(button, dirs);
      expect(Array.from(tagMatches).map((d) => d.name)).toEqual(['ButtonTag']);

      const attrMatches = getDirectiveMatchesForAttribute('mat-button', button, dirs);
      expect(Array.from(attrMatches).map((d) => d.name)).toEqual(['ButtonTag', 'AttrOnly']);
    });

    it('detects synthetic event handlers, $event reads, and node text spans', () => {
      const {template, nodes, position} = parse('<button (click) (tap)="onTap($ev¦ent)"></button>');
      const button = nodes[0] as TmplAstElement;
      expect(isBoundEventWithSyntheticHandler(button.outputs[0])).toBeTrue();
      expect(isBoundEventWithSyntheticHandler(button.outputs[1])).toBeFalse();

      const target = getTargetAtPosition(nodes, position)!;
      expect(target.context.kind).toBe(TargetNodeKind.RawExpression);
      const exprNode = (target.context as SingleNodeTarget).node;
      expect(isDollarEvent(exprNode)).toBeTrue();
      expect(sliceSpan(template, getTextSpanOfNode(exprNode))).toBe('$event');
    });
  });

  describe('quick_info_built_ins', () => {
    it('resolves built-in hover data and spans for @defer, triggers, @for track, and @empty', () => {
      const cases = [
        {
          input: '@de¦fer (prefetch on idle) { a } @placeholder { b }',
          name: '@defer',
          kind: 'block',
        },
        {
          input: '@defer (pref¦etch on idle) { a } @placeholder { b }',
          name: 'prefetch',
          kind: 'keyword',
        },
        {input: '@defer (prefetch o¦n idle) { a } @placeholder { b }', name: 'on', kind: 'keyword'},
        {
          input: '@defer (prefetch on id¦le) { a } @placeholder { b }',
          name: 'idle',
          kind: 'trigger',
        },
        {
          input: '@defer (on idle) { a } @placeh¦older { b }',
          name: '@placeholder',
          kind: 'block',
        },
        {
          input: '@for (item of items; tr¦ack item) { a } @empty { b }',
          name: 'track',
          kind: 'keyword',
        },
        {
          input: '@for (item of items; track item) { a } @em¦pty { b }',
          name: '@empty',
          kind: 'block',
        },
      ];

      for (const {input, name, kind} of cases) {
        const {template, nodes, position} = parse(input);
        const target = getTargetAtPosition(nodes, position)!;
        const node = (target.context as SingleNodeTarget).node as
          TmplAstDeferredTrigger | TmplAstBlockNode;
        const info = getBuiltInQuickInfo(node, position);
        expect(info).withContext(input).toBeDefined();
        expect(info!.name).toBe(name);
        expect(info!.kind).toBe(kind);
        expect(info!.docString.length).toBeGreaterThan(0);
        expect(info!.links.length).toBeGreaterThan(0);
        expect(sliceSpan(template, info!.span).trim()).toBe(name);
      }
    });

    it('recognizes $any, $safeNavigationMigration, and ng-template quick info', () => {
      const anyCase = parse('{{ $an¦y(foo) }}');
      const anyTarget = getTargetAtPosition(anyCase.nodes, anyCase.position)!;
      expect(anyTarget.parent).not.toBeNull();
      expect(isDollarAny(anyTarget.parent!)).toBeTrue();
      if (isDollarAny(anyTarget.parent!)) {
        const info = getDollarAnyQuickInfo(anyTarget.parent);
        expect(info.name).toBe('$any');
        expect(info.type).toBe('any');
        expect(sliceSpan(anyCase.template, info.span)).toBe('$any');
      }

      const safeNavCase = parse('{{ $safeNavigation¦Migration(foo) }}');
      const safeNavTarget = getTargetAtPosition(safeNavCase.nodes, safeNavCase.position)!;
      expect(isDollarSafeNavigationMigration(safeNavTarget.parent!)).toBeTrue();
      if (isDollarSafeNavigationMigration(safeNavTarget.parent!)) {
        const info = getDollarSafeNavigationMigrationQuickInfo(safeNavTarget.parent);
        expect(info.name).toBe('$safeNavigationMigration');
        expect(info.type).toBe('null');
      }

      const tplCase = parse('<ng-template></ng-template>');
      const tplInfo = getNgTemplateQuickInfo(tplCase.nodes[0]);
      expect(tplInfo.name).toBe('ng-template');
      expect(tplInfo.kind).toBe('template');
    });
  });

  describe('completion_utils', () => {
    it('computes structural attributes validating non-base inputs', () => {
      const validInputs = {hasBindingPropertyName: (name: string) => name === 'ngForOf'};
      expect(getStructuralAttributes({selector: '[ngFor][ngForOf]', inputs: validInputs})).toEqual([
        'ngFor',
      ]);

      const missingInputs = {hasBindingPropertyName: () => false};
      expect(
        getStructuralAttributes({selector: '[ngFor][ngForOf]', inputs: missingInputs}),
      ).toEqual([]);

      expect(
        getStructuralAttributes({
          selector: 'div[dir], ng-template[custom][customVal], [withVal="x"]',
          inputs: {hasBindingPropertyName: (n) => n === 'customVal'},
        }),
      ).toEqual(['custom']);
    });

    it('exposes all 13 block keywords, switch scoping, and block snippets', () => {
      expect(BLOCK_COMPLETION_KEYWORDS.length).toBe(13);
      expect(getBlockCompletionsForParent(null).map((k) => k.name)).toContain('boundary');

      const {nodes} = parse('@switch (x) { @case (1) {} }');
      const switchBlock = nodes[0] as TmplAstSwitchBlock;
      expect(getBlockCompletionsForParent(switchBlock).map((k) => k.name)).toEqual([
        'case',
        'default',
      ]);

      expect(buildBlockSnippet(false, 'if', true)).toBe('if');
      expect(buildBlockSnippet(true, 'if', true)).toBe('if ($1) {$2}');
      expect(buildBlockSnippet(true, 'else', false)).toBe('else {$1}');
      expect(buildBlockSnippet(true, 'for', true)).toBe(
        'for (${1:item} of ${2:items}; track ${3:\\$index}) {$4}',
      );
    });

    it('strips binding sugar, maps target context, and filters attribute completions', () => {
      expect(stripBindingSugar('[value]')).toEqual({name: 'value', kind: 'property'});
      expect(stripBindingSugar('[(model)]')).toEqual({name: 'model', kind: 'property'});
      expect(stripBindingSugar('(click)')).toEqual({name: 'click', kind: 'event'});
      expect(stripBindingSugar('dir')).toEqual({name: 'dir', kind: 'attribute'});

      const {nodes, position} = parse('<div [(mo¦del)]="x" (click)="y" [prop]="z" attr="a"></div>');
      const target = getTargetAtPosition(nodes, position)!;
      expect(nodeContextFromTarget(target.context)).toBe(CompletionNodeContext.TwoWayBinding);

      const div = nodes[0] as TmplAstElement;
      const boundInput = div.inputs[0] as TmplAstBoundAttribute;
      const boundEvent = div.outputs[1] as TmplAstBoundEvent;
      const textAttr = div.attributes[0] as TmplAstTextAttribute;

      expect(
        shouldIncludeAttributeCompletion(
          {kind: AttributeCompletionKind.DirectiveInput, twoWayBindingSupported: false},
          boundInput,
          CompletionNodeContext.TwoWayBinding,
        ),
      ).toBeFalse();
      expect(
        shouldIncludeAttributeCompletion(
          {kind: AttributeCompletionKind.DirectiveInput, twoWayBindingSupported: true},
          boundInput,
          CompletionNodeContext.TwoWayBinding,
        ),
      ).toBeTrue();
      expect(
        shouldIncludeAttributeCompletion(
          {kind: AttributeCompletionKind.DomEvent},
          boundInput,
          CompletionNodeContext.ElementAttributeKey,
        ),
      ).toBeFalse();
      expect(
        shouldIncludeAttributeCompletion(
          {kind: AttributeCompletionKind.DirectiveInput},
          boundEvent,
          CompletionNodeContext.ElementAttributeKey,
        ),
      ).toBeFalse();
      expect(
        shouldIncludeAttributeCompletion(
          {kind: AttributeCompletionKind.DirectiveAttribute},
          textAttr,
          CompletionNodeContext.ElementAttributeKey,
        ),
      ).toBeTrue();
    });
  });

  describe('rename_utils', () => {
    it('extracts rename text and spans for properties, pipes, literals, and @let declarations', () => {
      const prop = parse('{{ user.na¦me }}');
      const propTarget = getTargetAtPosition(prop.nodes, prop.position)!;
      const propRename = getRenameTextAndSpanAtPosition(
        (propTarget.context as SingleNodeTarget).node,
        prop.position,
      )!;
      expect(propRename.text).toBe('name');
      expect(sliceSpan(prop.template, propRename.span)).toBe('name');

      const str = parse(`{{ 'hel¦lo' }}`);
      const strTarget = getTargetAtPosition(str.nodes, str.position)!;
      const strRename = getRenameTextAndSpanAtPosition(
        (strTarget.context as SingleNodeTarget).node,
        str.position,
      )!;
      expect(strRename.text).toBe('hello');
      expect(sliceSpan(str.template, strRename.span)).toBe('hello');

      const letDecl = parse('@let cou¦nt = 1;');
      const letTarget = getTargetAtPosition(letDecl.nodes, letDecl.position)!;
      const letRename = getRenameTextAndSpanAtPosition(
        (letTarget.context as SingleNodeTarget).node,
        letDecl.position,
      )!;
      expect(letRename.text).toBe('count');
      expect(sliceSpan(letDecl.template, letRename.span)).toBe('count');
    });
  });

  describe('outlining_spans', () => {
    it('produces outlining spans for control flow, defer, and boundary blocks', () => {
      const {template, nodes} = parse(
        '@if (a) { one } @else { two } @defer { main } @placeholder { ph }',
      );
      const spans = getOutliningSpansForTemplate(nodes);
      expect(spans.map((s) => sliceSpan(template, s.textSpan).trim())).toEqual([
        'one',
        'two',
        'main',
        'ph',
      ]);
      expect(spans.every((s) => s.kind === 'region')).toBeTrue();
    });
  });

  describe('linked_editing_range', () => {
    it('returns opening and closing tag name spans and ignores self-closing/attribute positions', () => {
      const open = parse('<se¦ction><span>ok</span></section>');
      const openRanges = getLinkedEditingRangeForTemplate(open.nodes, open.position);
      expect(openRanges).not.toBeNull();
      expect(openRanges!.ranges.map((r) => sliceSpan(open.template, r))).toEqual([
        'section',
        'section',
      ]);

      const close = parse('<section></sec¦tion>');
      const closeRanges = getLinkedEditingRangeForTemplate(close.nodes, close.position);
      expect(closeRanges).not.toBeNull();
      expect(closeRanges!.ranges.length).toBe(2);

      const selfClosing = parse('<in¦put />');
      expect(getLinkedEditingRangeForTemplate(selfClosing.nodes, selfClosing.position)).toBeNull();

      const onAttr = parse('<div cl¦ass="a"></div>');
      expect(getLinkedEditingRangeForTemplate(onAttr.nodes, onAttr.position)).toBeNull();
    });
  });

  describe('smart_selection', () => {
    function collectChain(range: TemplateSelectionRange | undefined, text: string): string[] {
      const result: string[] = [];
      let curr = range;
      while (curr !== undefined) {
        result.push(sliceSpan(text, curr.textSpan));
        curr = curr.parent;
      }
      return result;
    }

    it('expands strictly nested selection ranges from expression through control flow blocks', () => {
      const {template, nodes, position} = parse('<div>@if (show) {<span>{{na¦me}}</span>}</div>');
      const range = getSelectionRangeForTemplate(nodes, position);
      expect(collectChain(range, template)).toEqual([
        'name',
        '{{name}}',
        '<span>{{name}}</span>',
        '@if (show) {<span>{{name}}</span>}',
        '<div>@if (show) {<span>{{name}}</span>}</div>',
      ]);
    });
  });

  describe('document_symbols', () => {
    it('builds document symbol trees for control flow, elements, @let, and implicit @for variables', () => {
      const {nodes} = parse(
        '@let count = 1; @for (item of items; track item; let i = $index) {<div #box></div>} @empty {}',
      );

      const defaultSymbols = getDocumentSymbolsForTemplate(nodes);
      expect(defaultSymbols.map((s) => s.text)).toEqual(['@let count', '@for (item of items)']);
      expect(defaultSymbols[0].kind).toBe('let');
      expect(defaultSymbols[1].lspKind).toBe(TemplateLspSymbolKind.Array);
      expect(defaultSymbols[1].childItems!.map((c) => c.text)).toEqual([
        'let item',
        'let i',
        '<div>',
        '@empty',
      ]);
      expect(defaultSymbols[1].childItems![2].childItems!.map((c) => c.text)).toEqual(['#box']);

      const withImplicit = getDocumentSymbolsForTemplate(nodes, {showImplicitForVariables: true});
      expect(withImplicit[1].childItems!.map((c) => c.text)).toContain('let $first');
      expect(withImplicit[1].childItems!.map((c) => c.text)).toContain('let $count');
    });

    it('formats @defer triggers and prefetch triggers into symbols', () => {
      const {nodes} = parse('@defer (on idle; prefetch on hover) {<span></span>} @error {}');
      expect(nodes[0]).toBeInstanceOf(TmplAstDeferredBlock);
      const symbols = getDocumentSymbolsForTemplate(nodes);
      expect(symbols[0].text).toBe('@defer (on idle)');
      expect(symbols[0].lspKind).toBe(TemplateLspSymbolKind.Event);
      expect(symbols[0].childItems!.map((c) => c.text)).toEqual([
        'prefetch on hover',
        '<span>',
        '@error',
      ]);
    });
  });

  describe('template_target scopedNode', () => {
    it('tracks innermost ScopedNode across templates and control-flow blocks', () => {
      const root = parse('{{ tit¦le }}');
      expect(getTargetAtPosition(root.nodes, root.position)!.scopedNode).toBeNull();

      const forBody = parse(
        '@for (item of items; track $index) { {{ it¦em }} } @empty { {{ x }} }',
      );
      expect(getTargetAtPosition(forBody.nodes, forBody.position)!.scopedNode).toBeInstanceOf(
        TmplAstForLoopBlock,
      );

      const forTrack = parse('@for (item of items; track $in¦dex) { {{ item }} }');
      expect(getTargetAtPosition(forTrack.nodes, forTrack.position)!.scopedNode).toBeInstanceOf(
        TmplAstForLoopBlock,
      );

      const forExpr = parse('@for (item of it¦ems; track $index) { {{ item }} }');
      expect(getTargetAtPosition(forExpr.nodes, forExpr.position)!.scopedNode).toBeNull();

      const forEmpty = parse(
        '@for (item of items; track $index) { {{ item }} } @empty { {{ x¦ }} }',
      );
      expect(getTargetAtPosition(forEmpty.nodes, forEmpty.position)!.scopedNode).toBeInstanceOf(
        TmplAstForLoopBlockEmpty,
      );

      const ifBody = parse('@if (user; as alias) { {{ al¦ias }} }');
      expect(getTargetAtPosition(ifBody.nodes, ifBody.position)!.scopedNode).toBeInstanceOf(
        TmplAstIfBlockBranch,
      );

      const ifCond = parse('@if (us¦er; as alias) { {{ alias }} }');
      expect(getTargetAtPosition(ifCond.nodes, ifCond.position)!.scopedNode).toBeNull();

      const switchBody = parse('@switch (x) { @case (val) { {{ y¦ }} } }');
      expect(getTargetAtPosition(switchBody.nodes, switchBody.position)!.scopedNode).toBeInstanceOf(
        TmplAstSwitchBlockCaseGroup,
      );

      const switchCaseExpr = parse('@switch (x) { @case (va¦l) { {{ y }} } }');
      expect(
        getTargetAtPosition(switchCaseExpr.nodes, switchCaseExpr.position)!.scopedNode,
      ).toBeNull();

      const deferMain = parse('@defer (when cond) { {{ a¦ }} } @placeholder { {{ b }} }');
      expect(getTargetAtPosition(deferMain.nodes, deferMain.position)!.scopedNode).toBeInstanceOf(
        TmplAstDeferredBlock,
      );

      const deferTrigger = parse('@defer (when co¦nd) { {{ a }} }');
      expect(getTargetAtPosition(deferTrigger.nodes, deferTrigger.position)!.scopedNode).toBeNull();

      const deferPh = parse(
        '@defer { a } @placeholder { {{ b¦ }} } @loading { {{ c }} } @error { {{ d }} }',
      );
      expect(getTargetAtPosition(deferPh.nodes, deferPh.position)!.scopedNode).toBeInstanceOf(
        TmplAstDeferredBlockPlaceholder,
      );

      const deferLoading = parse(
        '@defer { a } @placeholder { {{ b }} } @loading { {{ c¦ }} } @error { {{ d }} }',
      );
      expect(
        getTargetAtPosition(deferLoading.nodes, deferLoading.position)!.scopedNode,
      ).toBeInstanceOf(TmplAstDeferredBlockLoading);

      const deferError = parse(
        '@defer { a } @placeholder { {{ b }} } @loading { {{ c }} } @error { {{ d¦ }} }',
      );
      expect(getTargetAtPosition(deferError.nodes, deferError.position)!.scopedNode).toBeInstanceOf(
        TmplAstDeferredBlockError,
      );
    });

    it('keeps template intact while tracking innermost ScopedNode in mixed nesting and structural directives', () => {
      const mixed = parse('<div *ngIf="ok">@for (item of items; track item) { {{ it¦em }} }</div>');
      const mixedTarget = getTargetAtPosition(mixed.nodes, mixed.position)!;
      expect(mixedTarget.template).toBeInstanceOf(TmplAstTemplate);
      expect(mixedTarget.scopedNode).toBeInstanceOf(TmplAstForLoopBlock);
      expect(isScopedNode(mixedTarget.scopedNode!)).toBeTrue();

      const structuralExpr = parse(
        '<div *ngFor="let outer of outers"><div *ngFor="let inner of ou¦ter"></div></div>',
      );
      const structuralTarget = getTargetAtPosition(structuralExpr.nodes, structuralExpr.position)!;
      const outerTemplate = structuralExpr.nodes[0] as TmplAstTemplate;
      // The inner *ngFor expression is evaluated in the outer template's scope, not the inner one.
      expect(structuralTarget.scopedNode).toBe(outerTemplate);
      expect(structuralTarget.template).not.toBe(outerTemplate);
    });
  });
});
