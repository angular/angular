/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {CUSTOM_ELEMENTS_SCHEMA, NO_ERRORS_SCHEMA} from '../../core';
import {BindingType} from '../../expression_parser/ast';
import {splitNsName} from '../../ml_parser/tags';
import {Element, HostElement, Template} from '../../render3/r3_ast';
import {DomElementSchemaRegistry} from '../../schema/dom_element_schema_registry';
import {TcbOp} from './base';
import {TcbExpr} from './codegen';
import {Context} from './context';
import {isCustomElementTag} from './element';
import type {Scope} from './scope';
const REGISTRY = new DomElementSchemaRegistry();

/**
 * A `TcbOp` which feeds elements and unclaimed properties to the `DomSchemaChecker`.
 *
 * The DOM schema is not checked via TCB code generation. Instead, the `DomSchemaChecker` ingests
 * elements and property bindings and accumulates synthetic `ts.Diagnostic`s out-of-band. These are
 * later merged with the diagnostics generated from the TCB.
 *
 * For convenience, the TCB iteration of the template is used to drive the `DomSchemaChecker` via
 * the `TcbDomSchemaCheckerOp`.
 */
export class TcbDomSchemaCheckerOp extends TcbOp {
  constructor(
    private tcb: Context,
    private scope: Scope | null,
    private element: Element | Template | HostElement,
    private checkElement: boolean,
    private claimedInputs: Set<string> | null,
    private hasComponent: boolean = false,
  ) {
    super();
  }

  override get optional() {
    return false;
  }

  override execute(): TcbExpr | null {
    const element = this.element;
    const isTemplateElement = element instanceof Element || element instanceof Template;
    const bindings = isTemplateElement ? element.inputs : element.bindings;

    if (this.checkElement && isTemplateElement) {
      const tagName = this.getTagName(element);
      const isCustomElement = isCustomElementTag(tagName);
      const hasNoErrorsSchema = this.tcb.schemas.some(
        (schema) => schema.name === NO_ERRORS_SCHEMA.name,
      );
      const hasCustomElementsSchema = this.tcb.schemas.some(
        (schema) => schema.name === CUSTOM_ELEMENTS_SCHEMA.name,
      );

      if (
        this.tcb.env.config.checkTemplateBodies &&
        this.tcb.env.config.allowCustomElementTypeChecking &&
        isCustomElement &&
        !hasNoErrorsSchema &&
        !hasCustomElementsSchema &&
        this.scope !== null
      ) {
        const lowerTagName = tagName.replace(/^:xhtml:/, '').toLowerCase();
        const assertFn = this.tcb.env.referenceExternalSymbol(
          '@angular/core',
          'ɵassertCustomElement',
        );
        const assertStmt = new TcbExpr(
          `${assertFn.print()}(${TcbExpr.quoteAndEscape(lowerTagName)}, ${this.tcb.hostIsStandalone})`,
        );
        assertStmt.addParseSpanInfo(element.startSourceSpan || element.sourceSpan);
        this.scope.addStatement(assertStmt);
      } else {
        this.tcb.domSchemaChecker.checkElement(
          this.tcb.id,
          tagName,
          element.startSourceSpan,
          this.tcb.schemas,
          this.tcb.hostIsStandalone,
        );
      }
    }

    // TODO(alxhub): this could be more efficient.
    for (const binding of bindings) {
      const isPropertyBinding =
        binding.type === BindingType.Property || binding.type === BindingType.TwoWay;

      if (isPropertyBinding && this.claimedInputs?.has(binding.name)) {
        // Skip this binding as it was claimed by a directive.
        continue;
      }

      if (isPropertyBinding && binding.name !== 'style' && binding.name !== 'class') {
        // A direct binding to a property.
        const propertyName = REGISTRY.getMappedPropName(binding.name);

        if (isTemplateElement) {
          this.tcb.domSchemaChecker.checkTemplateElementProperty(
            this.tcb.id,
            this.getTagName(element),
            propertyName,
            binding.sourceSpan,
            this.tcb.schemas,
            this.tcb.hostIsStandalone,
            this.hasComponent,
          );
        } else {
          this.tcb.domSchemaChecker.checkHostElementProperty(
            this.tcb.id,
            element,
            propertyName,
            binding.keySpan,
            this.tcb.schemas,
          );
        }
      }
    }
    return null;
  }

  private getTagName(node: Element | Template): string {
    if (node instanceof Element) {
      return node.name;
    }

    return splitNsName(node.tagName!)[1];
  }
}
