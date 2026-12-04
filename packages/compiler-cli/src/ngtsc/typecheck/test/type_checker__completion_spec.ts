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
import {CompletionEngine} from '../src/completion';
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

      const forCompletions = templateTypeChecker.getGlobalCompletions(forBlock, component, null!)!;
      expect(forCompletions.templateContext.get('item')?.kind).toBe(CompletionKind.Variable);
      expect(forCompletions.templateContext.get('$index')?.kind).toBe(CompletionKind.Variable);
      expect(forCompletions.templateContext.get('outer')?.kind).toBe(CompletionKind.LetDeclaration);
      expect(forCompletions.templateContext.has('emptyLocal')).toBeFalse();

      const emptyCompletions = templateTypeChecker.getGlobalCompletions(
        forBlock.empty!,
        component,
        null!,
      )!;
      expect(emptyCompletions.templateContext.has('item')).toBeFalse();
      expect(emptyCompletions.templateContext.has('$index')).toBeFalse();
      expect(emptyCompletions.templateContext.get('emptyLocal')?.kind).toBe(
        CompletionKind.LetDeclaration,
      );
      expect(emptyCompletions.templateContext.get('outer')?.kind).toBe(
        CompletionKind.LetDeclaration,
      );

      const ifCompletions = templateTypeChecker.getGlobalCompletions(
        ifBlock.branches[0],
        component,
        null!,
      )!;
      expect(ifCompletions.templateContext.get('alias')?.kind).toBe(CompletionKind.Variable);
      expect(ifCompletions.templateContext.get('ifLocal')?.kind).toBe(
        CompletionKind.LetDeclaration,
      );
      expect(ifCompletions.templateContext.get('outer')?.kind).toBe(CompletionKind.LetDeclaration);
    });

    it('should construct CompletionEngine directly with a minimal getEntitiesInScope boundTarget', () => {
      const {templateTypeChecker, component, program} = setupCompletions(
        `@for (item of items; track item) { {{item}} }`,
        `items: string[] = [];`,
      );
      const tcb = templateTypeChecker.getTypeCheckBlock(component)!;
      const tcbPath = absoluteFrom(tcb.getSourceFile().fileName);
      const forBlock = templateTypeChecker
        .getTemplate(component)!
        .find((n): n is TmplAstForLoopBlock => n instanceof TmplAstForLoopBlock)!;

      const engine = new CompletionEngine(
        tcb,
        {
          getEntitiesInScope: (scope) =>
            scope === forBlock ? new Set([forBlock.item]) : new Set(),
        },
        tcbPath,
        true,
      );

      const inFor = engine.getGlobalCompletions(forBlock, null!)!;
      expect(inFor.templateContext.get('item')?.kind).toBe(CompletionKind.Variable);
      const tcbSf = getSourceFileOrError(program, inFor.componentContext.tcbPath);
      expect(
        tcbSf.text.slice(
          inFor.componentContext.positionInFile - 1,
          inFor.componentContext.positionInFile + 1,
        ),
      ).toEqual('. ');

      const atRoot = engine.getGlobalCompletions(null, null!)!;
      expect(atRoot.templateContext.size).toBe(0);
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
