/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {CompilerOptions, NgCompiler, ReflectionHost} from '@angular/compiler-cli';

import {MigrationConfig} from '@angular/core/schematics/migrations/signal-migration/src';
import {ApplyRefactoringProgressFn, ApplyRefactoringResult} from '../../../api';
import ts from 'typescript';
import {isTypeScriptFile} from '../../utils';
import {findTightestNode, getParentClassDeclaration} from '../../utils/ts_utils';
import type {ActiveRefactoring} from '../refactoring';
import {applySignalInputRefactoring} from './apply_input_refactoring';
import {isDecoratorInputClassField, isDirectiveOrComponentWithInputs} from './decorators';
import {hasDecorators} from '../../utils/decorators';

/**
 * Base language service refactoring action that can convert `@Input()`
 * declarations of a full class to signal inputs.
 *
 * The user can click on an class with `@Input`s and ask for all the input to be migrated.
 * All references, imports and the declaration are updated automatically.
 */
abstract class BaseConvertFullClassToSignalInputsRefactoring implements ActiveRefactoring {
  abstract config: MigrationConfig;

  constructor(private project: ts.server.Project) {}

  static isApplicable(
    program: ts.Program,
    fileName: string,
    positionOrRange: number | ts.TextRange,
    getReflector: () => ReflectionHost,
  ): boolean {
    if (!isTypeScriptFile(fileName)) {
      return false;
    }

    const sf = program.getSourceFile(fileName);
    if (sf === undefined) {
      return false;
    }

    const start = typeof positionOrRange === 'number' ? positionOrRange : positionOrRange.pos;
    const node = findTightestNode(sf, start);
    if (node === undefined) {
      return false;
    }

    const classDecl = getParentClassDeclaration(node);
    if (classDecl === undefined || !hasDecorators(classDecl)) {
      return false;
    }

    const parentClassElement = ts.findAncestor(node, (n) => ts.isClassElement(n) || ts.isBlock(n));
    if (parentClassElement !== undefined) {
      // If we are inside a body of e.g. an accessor, this action should not show up.
      if (ts.isBlock(parentClassElement) || !hasDecorators(parentClassElement)) {
        return false;
      }
    } else if (!classDecl.members.some(hasDecorators)) {
      return false;
    }

    const reflector = getReflector();
    if (!isDirectiveOrComponentWithInputs(classDecl, reflector)) {
      return false;
    }

    if (parentClassElement === undefined) {
      return true;
    }
    return isDecoratorInputClassField(parentClassElement, reflector);
  }

  async computeEditsForFix(
    compiler: NgCompiler,
    compilerOptions: CompilerOptions,
    fileName: string,
    positionOrRange: number | ts.TextRange,
    reportProgress: ApplyRefactoringProgressFn,
  ): Promise<ApplyRefactoringResult> {
    const sf = compiler.getCurrentProgram().getSourceFile(fileName);
    if (sf === undefined) {
      return {edits: []};
    }

    const start = typeof positionOrRange === 'number' ? positionOrRange : positionOrRange.pos;
    const node = findTightestNode(sf, start);
    if (node === undefined) {
      return {edits: []};
    }

    const containingClass = getParentClassDeclaration(node);
    if (containingClass === null) {
      return {edits: [], errorMessage: 'Could not find a class for the refactoring.'};
    }

    return await applySignalInputRefactoring(
      compiler,
      compilerOptions,
      this.config,
      this.project,
      reportProgress,
      (input) => input.descriptor.node.parent === containingClass,
      /** allowPartialMigration */ true,
    );
  }
}

export class ConvertFullClassToSignalInputsRefactoring extends BaseConvertFullClassToSignalInputsRefactoring {
  static id = 'convert-full-class-to-signal-inputs-safe-mode';
  static description = "Full class: Convert all @Input's to signal inputs (safe)";
  override config: MigrationConfig = {};
}
export class ConvertFullClassToSignalInputsBestEffortRefactoring extends BaseConvertFullClassToSignalInputsRefactoring {
  static id = 'convert-full-class-to-signal-inputs-best-effort-mode';
  static description =
    "Full class: Convert all @Input's to signal inputs (forcibly, ignoring errors)";
  override config: MigrationConfig = {bestEffortMode: true};
}
