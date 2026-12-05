/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  BindingType,
  CombinedRecursiveAstVisitor,
  ParsedEventType,
  TmplAstBoundAttribute,
  TmplAstBoundEvent,
  TmplAstHostElement,
  TmplAstNode,
  tmplAstVisitAll,
  TypeCheckingConfig,
} from '@angular/compiler';
import ts from 'typescript';

import {ErrorCode, makeDiagnostic} from '../../../diagnostics';
import type {ImportedSymbolsTracker} from '../../../imports';
import type {TemplateTypeChecker} from '../../../typecheck/api';

import type {SourceFileValidatorRule} from './api';

/**
 * Rule that flags unused legacy animation triggers declared inside of `@Component.animations`.
 */
export class UnusedAnimationsRule implements SourceFileValidatorRule {
  constructor(
    private templateTypeChecker: TemplateTypeChecker,
    private typeCheckingConfig: TypeCheckingConfig,
    private importedSymbolsTracker: ImportedSymbolsTracker,
  ) {}

  shouldCheck(sourceFile: ts.SourceFile): boolean {
    return (
      this.typeCheckingConfig.unusedAnimations !== 'suppress' &&
      (this.importedSymbolsTracker.hasNamedImport(sourceFile, 'Component', '@angular/core') ||
        this.importedSymbolsTracker.hasNamespaceImport(sourceFile, '@angular/core'))
    );
  }

  checkNode(node: ts.Node): ts.Diagnostic | ts.Diagnostic[] | null {
    if (!ts.isClassDeclaration(node)) {
      return null;
    }

    const metadata = this.templateTypeChecker.getDirectiveMetadata(node);
    const declaredTriggers = metadata?.declaredAnimationTriggers;
    const rawAnimations = metadata?.rawAnimations;
    if (
      !metadata ||
      !metadata.isComponent ||
      !rawAnimations ||
      !declaredTriggers ||
      declaredTriggers.length === 0
    ) {
      return null;
    }

    const template = this.templateTypeChecker.getTemplate(node);
    if (template === null) {
      return null;
    }

    const hostElement = this.templateTypeChecker.getHostElement(node);
    const usedTriggers = collectUsedAnimationTriggers(
      template,
      hostElement,
      metadata.hostAnimationTriggerNames ?? null,
    );

    const unused = declaredTriggers.filter(
      (entry) => !entry.isPotentialShared && !usedTriggers.has(entry.name),
    );
    if (unused.length === 0) {
      return null;
    }

    const includesDynamicAnimations =
      metadata.animationTriggerNames?.includesDynamicAnimations ?? false;
    const propertyAssignment = closestNode(rawAnimations, ts.isPropertyAssignment);
    const category =
      this.typeCheckingConfig.unusedAnimations === 'error'
        ? ts.DiagnosticCategory.Error
        : ts.DiagnosticCategory.Warning;

    if (
      !includesDynamicAnimations &&
      unused.length === declaredTriggers.length &&
      propertyAssignment !== null
    ) {
      return makeDiagnostic(
        ErrorCode.UNUSED_ANIMATIONS,
        propertyAssignment.name,
        'All animations are unused',
        undefined,
        category,
      );
    }

    return unused.map((entry) =>
      makeDiagnostic(
        ErrorCode.UNUSED_ANIMATIONS,
        entry.node ?? rawAnimations,
        `Animation trigger '${entry.name}' is not used within the template of ${metadata.name}`,
        undefined,
        category,
      ),
    );
  }
}

class UsedLegacyAnimationCollector extends CombinedRecursiveAstVisitor {
  readonly usedTriggers = new Set<string>();

  override visitBoundAttribute(attribute: TmplAstBoundAttribute): void {
    if (attribute.type === BindingType.LegacyAnimation) {
      this.usedTriggers.add(attribute.name);
    }
    super.visitBoundAttribute(attribute);
  }

  override visitBoundEvent(event: TmplAstBoundEvent): void {
    if (event.type === ParsedEventType.LegacyAnimation) {
      this.usedTriggers.add(event.name);
    }
    super.visitBoundEvent(event);
  }
}

function collectUsedAnimationTriggers(
  template: TmplAstNode[],
  hostElement: TmplAstHostElement | null,
  hostAnimationTriggerNames: ReadonlySet<string> | null,
): Set<string> {
  const collector = new UsedLegacyAnimationCollector();
  tmplAstVisitAll(collector, template);

  if (hostElement !== null) {
    for (const binding of hostElement.bindings) {
      if (binding.type === BindingType.LegacyAnimation) {
        collector.usedTriggers.add(binding.name);
      }
    }
    for (const listener of hostElement.listeners) {
      if (listener.type === ParsedEventType.LegacyAnimation) {
        collector.usedTriggers.add(listener.name);
      }
    }
  }

  if (hostAnimationTriggerNames !== null) {
    for (const name of hostAnimationTriggerNames) {
      collector.usedTriggers.add(name);
    }
  }

  return collector.usedTriggers;
}

/** Gets the closest parent node of a certain type. */
function closestNode<T extends ts.Node>(
  start: ts.Node,
  predicate: (node: ts.Node) => node is T,
): T | null {
  let current = start.parent;

  while (current) {
    if (predicate(current)) {
      return current;
    } else {
      current = current.parent;
    }
  }

  return null;
}
