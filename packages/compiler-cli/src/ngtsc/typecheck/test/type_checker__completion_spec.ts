/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  ParseTemplateOptions,
  TmplAstForLoopBlock,
  TmplAstIfBlock,
  TmplAstTemplate,
} from '@angular/compiler';
import ts from 'typescript';

import {absoluteFrom, getSourceFileOrError} from '../../file_system';
import {runInEachFileSystem} from '../../file_system/testing';
import {getTokenAtPosition} from '../../util/src/typescript';
import {CompletionKind, GlobalCompletion, TemplateTypeChecker} from '../api';
import {getClass, setup} from '../testing';

runInEachFileSystem(() => {
  describe('TemplateTypeChecker.getGlobalCompletions()', () => {
    it('should return a completion point in the TCB for the component context', () => {
      const {completions, program} = setupCompletions(`No special template needed`);
      expect(completions.templateContext.size).toBe(0);
      const {tcbPath, positionInFile} = completions.componentContext;
      const tcbSf = getSourceFileOrError(program, tcbPath);
      const node = getTokenAtPosition(tcbSf, positionInFile).parent;
      if (!ts.isExpressionStatement(node)) {
        return fail(`Expected a ts.ExpressionStatement`);
      }
      expect(node.expression.getText()).toEqual('this.');
      // The position should be between the '.' and a following space.
      expect(tcbSf.text.slice(positionInFile - 1, positionInFile + 1)).toEqual('. ');
    });

    it('should return additional completions for references and variables when available', () => {
      const template = `
        <div *ngFor="let user of users">
          <div #innerRef></div>
          <div *ngIf="user">
            <div #notInScope></div>
          </div>
        </div>
        <div #topLevelRef></div>
      `;
      const members = `users: string[];`;
      // Embedded view in question is the first node in the template (index 0).
      const {completions} = setupCompletions(template, members, 0);
      expect(new Set(completions.templateContext.keys())).toEqual(
        new Set(['innerRef', 'user', 'topLevelRef']),
      );
    });

    it('should support shadowing between outer and inner templates', () => {
      const template = `
        <div *ngFor="let user of users">
          Within this template, 'user' should be a variable, not a reference.
        </div>
        <div #user>Out here, 'user' is the reference.</div>
      `;
      const members = `users: string[];`;
      // Completions for the top level.
      const {completions: topLevel} = setupCompletions(template, members);
      // Completions within the embedded view at index 0.
      const {completions: inNgFor} = setupCompletions(template, members, 0);

      expect(topLevel.templateContext.has('user')).toBeTrue();
      const userAtTopLevel = topLevel.templateContext.get('user')!;
      expect(inNgFor.templateContext.has('user')).toBeTrue();
      const userInNgFor = inNgFor.templateContext.get('user')!;

      expect(userAtTopLevel.kind).toBe(CompletionKind.Reference);
      expect(userInNgFor.kind).toBe(CompletionKind.Variable);
    });

    it('should return completions for let declarations', () => {
      const template = `
        @let one = 1;

        <ng-template>
          @let two = 1 + one;
          {{two}}
        </ng-template>

        @let three = one + 2;
      `;
      const {
        completions: {templateContext: outerContext},
      } = setupCompletions(template);
      expect(Array.from(outerContext.keys())).toEqual(['one', 'three']);
      expect(outerContext.get('one')?.kind).toBe(CompletionKind.LetDeclaration);
      expect(outerContext.get('three')?.kind).toBe(CompletionKind.LetDeclaration);

      const {
        completions: {templateContext: innerContext},
      } = setupCompletions(template, '', 1);

      expect(Array.from(innerContext.keys())).toEqual(['one', 'three', 'two']);
      expect(innerContext.get('one')?.kind).toBe(CompletionKind.LetDeclaration);
      expect(innerContext.get('three')?.kind).toBe(CompletionKind.LetDeclaration);
      expect(innerContext.get('two')?.kind).toBe(CompletionKind.LetDeclaration);
    });

    it('should return scoped completions for @for, @empty, and @if alias blocks', () => {
      const template = `
        @let outer = 1;
        @for (item of items; track $index) {
          {{item}}
        } @empty {
          @let emptyLocal = 2;
          {{emptyLocal}}
        }
        @if (user; as alias) {
          @let ifLocal = 3;
          {{alias}}
        }
      `;
      const {templateTypeChecker, component} = setupCompletions(
        template,
        `items: string[] = []; user?: {name: string};`,
      );
      const nodes = templateTypeChecker.getTemplate(component)!;
      const forBlock = nodes.find(
        (n): n is TmplAstForLoopBlock => n instanceof TmplAstForLoopBlock,
      )!;
      const ifBlock = nodes.find((n): n is TmplAstIfBlock => n instanceof TmplAstIfBlock)!;

      const forCtx = templateTypeChecker.getGlobalCompletions(
        forBlock,
        component,
        null!,
      )!.templateContext;
      expect(forCtx.get('item')?.kind).toBe(CompletionKind.Variable);
      expect(forCtx.get('$index')?.kind).toBe(CompletionKind.Variable);
      expect(forCtx.get('outer')?.kind).toBe(CompletionKind.LetDeclaration);
      expect(forCtx.has('emptyLocal')).toBeFalse();

      const emptyCtx = templateTypeChecker.getGlobalCompletions(
        forBlock.empty!,
        component,
        null!,
      )!.templateContext;
      expect(emptyCtx.has('item')).toBeFalse();
      expect(emptyCtx.has('$index')).toBeFalse();
      expect(emptyCtx.get('emptyLocal')?.kind).toBe(CompletionKind.LetDeclaration);
      expect(emptyCtx.get('outer')?.kind).toBe(CompletionKind.LetDeclaration);

      const ifCtx = templateTypeChecker.getGlobalCompletions(
        ifBlock.branches[0],
        component,
        null!,
      )!.templateContext;
      expect(ifCtx.get('alias')?.kind).toBe(CompletionKind.Variable);
      expect(ifCtx.get('ifLocal')?.kind).toBe(CompletionKind.LetDeclaration);
      expect(ifCtx.get('outer')?.kind).toBe(CompletionKind.LetDeclaration);
    });

    it('should restrict @for track expression completions to item and $index variables', () => {
      const template = `
        @let outer = 1;
        @for (item of items; track $index; let idx = $index, first = $first) {
          {{item}}
        }
      `;
      const {templateTypeChecker, component} = setupCompletions(template, `items: string[] = [];`);
      const nodes = templateTypeChecker.getTemplate(component)!;
      const forBlock = nodes.find(
        (n): n is TmplAstForLoopBlock => n instanceof TmplAstForLoopBlock,
      )!;

      const trackCtx = templateTypeChecker.getGlobalCompletions(
        forBlock,
        component,
        forBlock.trackBy!.ast,
      )!.templateContext;
      expect(new Set(trackCtx.keys())).toEqual(new Set(['item', '$index', 'idx']));

      const bodyCtx = templateTypeChecker.getGlobalCompletions(
        forBlock,
        component,
        forBlock.children[0],
      )!.templateContext;
      expect(bodyCtx.has('$first')).toBeTrue();
      expect(bodyCtx.has('first')).toBeTrue();
      expect(bodyCtx.has('outer')).toBeTrue();
    });
  });
});

function setupCompletions(
  template: string,
  componentMembers: string = '',
  inChildTemplateAtIndex: number | null = null,
  parseOptions?: ParseTemplateOptions,
): {
  completions: GlobalCompletion;
  program: ts.Program;
  templateTypeChecker: TemplateTypeChecker;
  component: ts.ClassDeclaration;
} {
  const MAIN_TS = absoluteFrom('/main.ts');
  const {templateTypeChecker, programStrategy} = setup(
    [
      {
        fileName: MAIN_TS,
        templates: {'SomeCmp': template},
        source: `export class SomeCmp { ${componentMembers} }`,
      },
    ],
    {inlining: false, config: {enableTemplateTypeChecker: true}, parseOptions},
  );
  const sf = getSourceFileOrError(programStrategy.getProgram(), MAIN_TS);
  const SomeCmp = getClass(sf, 'SomeCmp');

  let context: TmplAstTemplate | null = null;
  if (inChildTemplateAtIndex !== null) {
    const tmpl = templateTypeChecker.getTemplate(SomeCmp)![inChildTemplateAtIndex];
    if (!(tmpl instanceof TmplAstTemplate)) {
      throw new Error(
        `AssertionError: expected TmplAstTemplate at index ${inChildTemplateAtIndex}`,
      );
    }
    context = tmpl;
  }

  const completions = templateTypeChecker.getGlobalCompletions(context, SomeCmp, null!)!;
  expect(completions).toBeDefined();
  return {
    completions,
    program: programStrategy.getProgram(),
    templateTypeChecker,
    component: SomeCmp,
  };
}
