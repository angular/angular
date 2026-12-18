/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  BindingType,
  BoundTarget,
  CombinedRecursiveAstVisitor,
  OutOfBandDiagnosticCategory,
  ParsedEventType,
  TcbDirectiveMetadata,
  TmplAstBoundAttribute,
  TmplAstBoundEvent,
  TmplAstHostElement,
  tmplAstVisitAll,
  TypeCheckId,
} from '@angular/compiler';
import {ErrorCode} from '../error_code.js';
import type {Diagnostic} from '../diagnostic.js';
import type {TcbTargetInput} from '../tcb.js';
import type {DeclarationMetadata, ResolvedHostDirectiveMetadata, SpanMetadata} from '../types.js';

/**
 * Rule that flags unused legacy animation triggers declared inside of `@Component.animations`.
 *
 * Mirrors `UnusedAnimationsRule` in
 * `ngtsc/validation/src/rules/unused_animations_rule.ts`.
 */
export function checkUnusedAnimations(
  typeCheckId: TypeCheckId,
  category: OutOfBandDiagnosticCategory,
  comp: TcbTargetInput,
  boundTarget: BoundTarget<TcbDirectiveMetadata>,
  hostElement: TmplAstHostElement | null,
  filePath: string,
): Diagnostic[] {
  const component = comp.classMeta.component;
  if (!component || component.isPoisoned || !component.animationTriggerEntries?.length) {
    return [];
  }

  const declaredTriggers = component.animationTriggerEntries;
  const usedTriggers = collectUsedAnimationTriggers(comp, boundTarget, hostElement, filePath);

  const unused = declaredTriggers.filter(
    (entry) => !entry.isPotentialShared && !usedTriggers.has(entry.name),
  );
  if (unused.length === 0) {
    return [];
  }

  const includesDynamicAnimations =
    component.animationTriggerNames?.includesDynamicAnimations ?? false;

  if (
    !includesDynamicAnimations &&
    unused.length === declaredTriggers.length &&
    component.animationsKeySpan != null
  ) {
    return [
      {
        typeCheckId,
        category,
        code: ErrorCode.UNUSED_ANIMATIONS,
        message: 'All animations are unused',
        start: component.animationsKeySpan.start,
        end: component.animationsKeySpan.end,
        sourceFilePath: filePath,
      },
    ];
  }

  const fallbackSpan: SpanMetadata = component.animationsSpan ?? comp.classMeta.span;
  return unused.map((entry) => {
    const span = entry.usageSpan ?? fallbackSpan;
    return {
      typeCheckId,
      category,
      code: ErrorCode.UNUSED_ANIMATIONS,
      message: `Animation trigger '${entry.name}' is not used within the template of ${comp.className}`,
      start: span.start,
      end: span.end,
      sourceFilePath: filePath,
    };
  });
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

function addHostKeyTrigger(rawKey: string, used: Set<string>): void {
  if (rawKey.startsWith('[@') && rawKey.endsWith(']')) {
    used.add(rawKey.slice(2, -1));
  } else if (rawKey.startsWith('(@') && rawKey.endsWith(')')) {
    const inner = rawKey.slice(2, -1);
    const dotIndex = inner.indexOf('.');
    used.add(dotIndex === -1 ? inner : inner.slice(0, dotIndex));
  } else if (rawKey.startsWith('@')) {
    const inner = rawKey.slice(1);
    const dotIndex = inner.indexOf('.');
    used.add(dotIndex === -1 ? inner : inner.slice(0, dotIndex));
  }
}

function indexDeclarationMetadata(
  decl: DeclarationMetadata,
  fallbackFilePath: string,
  byKey: Map<string, DeclarationMetadata>,
  byName: Map<string, DeclarationMetadata>,
): void {
  const declPath = decl.filePath || fallbackFilePath;
  const key = `${declPath}#${decl.name}`;
  if (byKey.has(key)) {
    return;
  }
  byKey.set(key, decl);
  if (!byName.has(decl.name)) {
    byName.set(decl.name, decl);
  }
  if (decl.resolvedHostDirectives) {
    for (const hd of decl.resolvedHostDirectives) {
      indexDeclarationMetadata(hd.directive, declPath, byKey, byName);
    }
  }
}

function collectResolvedHostDirectiveTriggers(
  hostDirectives: ResolvedHostDirectiveMetadata[] | undefined,
  used: Set<string>,
  visited: Set<string>,
): void {
  if (!hostDirectives) {
    return;
  }
  for (const hd of hostDirectives) {
    const key = `${hd.directive.filePath ?? ''}#${hd.directive.name}`;
    if (visited.has(key)) {
      continue;
    }
    visited.add(key);
    for (const name of hd.directive.hostAnimationTriggerNames ?? []) {
      used.add(name);
    }
    collectResolvedHostDirectiveTriggers(hd.directive.resolvedHostDirectives, used, visited);
  }
}

function collectUsedAnimationTriggers(
  comp: TcbTargetInput,
  boundTarget: BoundTarget<TcbDirectiveMetadata>,
  hostElement: TmplAstHostElement | null,
  filePath: string,
): Set<string> {
  const collector = new UsedLegacyAnimationCollector();
  tmplAstVisitAll(collector, comp.templateNodes);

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

  for (const prop of comp.hostProperties) {
    if (prop.key.text) {
      addHostKeyTrigger(prop.key.text, collector.usedTriggers);
    }
  }
  for (const entry of comp.classMeta.component?.hostMetadata ?? []) {
    addHostKeyTrigger(entry.key, collector.usedTriggers);
  }
  for (const binding of comp.hostBindings) {
    const name = binding.hostPropertyName ?? binding.arguments[0]?.text;
    if (name) {
      addHostKeyTrigger(name, collector.usedTriggers);
    }
  }
  for (const listener of comp.hostListeners) {
    const name = listener.resolvedEventName ?? listener.eventName?.text;
    if (name) {
      addHostKeyTrigger(name, collector.usedTriggers);
    }
  }

  // Include triggers referenced by the component's own `hostDirectives` (and base class, via
  // `ownDeclaration.hostAnimationTriggerNames`).
  for (const name of comp.ownDeclaration.hostAnimationTriggerNames ?? []) {
    collector.usedTriggers.add(name);
  }
  collectResolvedHostDirectiveTriggers(
    comp.ownDeclaration.resolvedHostDirectives,
    collector.usedTriggers,
    new Set(),
  );

  // Include triggers referenced by host bindings of directives matched in the component's template
  // (including their own `hostDirectives`).
  const declByKey = new Map<string, DeclarationMetadata>();
  const declByName = new Map<string, DeclarationMetadata>();
  for (const decl of comp.declarations) {
    indexDeclarationMetadata(decl, filePath, declByKey, declByName);
  }
  for (const dir of boundTarget.getUsedDirectives()) {
    if (dir.isComponent) {
      continue;
    }
    const decl =
      declByKey.get(`${dir.ref.nodeFilePath || filePath}#${dir.name}`) ?? declByName.get(dir.name);
    for (const name of decl?.hostAnimationTriggerNames ?? []) {
      collector.usedTriggers.add(name);
    }
  }

  return collector.usedTriggers;
}
