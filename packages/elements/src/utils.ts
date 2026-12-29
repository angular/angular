/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import {
  ɵComponentDef as ComponentDef,
  ɵNG_COMP_DEF as NG_COMP_DEF,
  Injector,
  reflectComponentType,
  Type,
} from '@angular/core';

// Matches `InputFlags.SignalBased` from `@angular/core`.
const SIGNAL_BASED_INPUT_FLAG = 1 << 0;

/** Metadata for an input exposed by a custom element. */
export interface ComponentInputMetadata {
  propName: string;
  templateName: string;
  transform?: (value: any) => any;
  isSignal: boolean;
}

/** Metadata for an input exposed from a host directive on a component. */
export interface HostDirectiveInputMetadata extends ComponentInputMetadata {
  directiveType: Type<unknown>;
  directivePropName: string;
}

/** Metadata for an output exposed from a host directive on a component. */
export interface HostDirectiveOutputMetadata {
  templateName: string;
  directiveType: Type<unknown>;
  directivePropName: string;
}

/** Resolved inputs and outputs exposed through a component's host directives. */
export interface HostDirectiveBindings {
  inputs: HostDirectiveInputMetadata[];
  outputs: HostDirectiveOutputMetadata[];
}

/**
 * Provide methods for scheduling the execution of a callback.
 */
export const scheduler = {
  /**
   * Schedule a callback to be called after some delay.
   *
   * Returns a function that when executed will cancel the scheduled function.
   */
  schedule(taskFn: () => void, delay: number): () => void {
    const id = setTimeout(taskFn, delay);
    return () => clearTimeout(id);
  },
};

/**
 * Convert a camelCased string to kebab-cased.
 */
export function camelToDashCase(input: string): string {
  return input.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`);
}

/**
 * Check whether the input is an `Element`.
 */
export function isElement(node: Node | null): node is Element {
  return !!node && node.nodeType === Node.ELEMENT_NODE;
}

/**
 * Check whether the input is a function.
 */
export function isFunction(value: any): value is Function {
  return typeof value === 'function';
}

/**
 * Convert a kebab-cased string to camelCased.
 */
export function kebabToCamelCase(input: string): string {
  return input.replace(/-([a-z\d])/g, (_, char) => char.toUpperCase());
}

let _matches: (this: any, selector: string) => boolean;

/**
 * Check whether an `Element` matches a CSS selector.
 * NOTE: this is duplicated from @angular/upgrade, and can
 * be consolidated in the future
 */
export function matchesSelector(el: any, selector: string): boolean {
  if (!_matches) {
    const elProto = <any>Element.prototype;
    _matches =
      elProto.matches ||
      elProto.matchesSelector ||
      elProto.mozMatchesSelector ||
      elProto.msMatchesSelector ||
      elProto.oMatchesSelector ||
      elProto.webkitMatchesSelector;
  }
  return el.nodeType === Node.ELEMENT_NODE ? _matches.call(el, selector) : false;
}

/**
 * Test two values for strict equality, accounting for the fact that `NaN !== NaN`.
 */
export function strictEquals(value1: any, value2: any): boolean {
  return value1 === value2 || (value1 !== value1 && value2 !== value2);
}

/** Gets a map of default set of attributes to observe and the properties they affect. */
export function getDefaultAttributeToPropertyInputs(
  inputs: readonly {propName: string; templateName: string; transform?: (value: any) => any}[],
): {
  [key: string]: [propName: string, transform: ((value: any) => any) | undefined];
} {
  const attributeToPropertyInputs: {
    [key: string]: [propName: string, transform: ((value: any) => any) | undefined];
  } = {};
  inputs.forEach(({propName, templateName, transform}) => {
    const attrName = camelToDashCase(templateName);
    if (!Object.hasOwn(attributeToPropertyInputs, attrName)) {
      attributeToPropertyInputs[attrName] = [propName, transform];
    }
  });

  return attributeToPropertyInputs;
}

/**
 * Resolves inputs and outputs explicitly exposed through a component's `hostDirectives`.
 */
export function getHostDirectiveBindings(component: Type<any>): HostDirectiveBindings {
  const componentDef = (component as Type<any> & {[NG_COMP_DEF]?: ComponentDef<any>})[NG_COMP_DEF];
  if (!componentDef?.resolveHostDirectives) {
    return {inputs: [], outputs: []};
  }

  const [, hostDirectiveDefs] = componentDef.resolveHostDirectives([componentDef]);
  if (!hostDirectiveDefs) {
    return {inputs: [], outputs: []};
  }

  const inputs: HostDirectiveInputMetadata[] = [];
  const outputs: HostDirectiveOutputMetadata[] = [];

  for (const [directiveDef, hostDirectiveConfig] of hostDirectiveDefs) {
    const directiveType = directiveDef.type as Type<unknown>;

    for (const initialName of Object.keys(hostDirectiveConfig.inputs)) {
      const exposedName = hostDirectiveConfig.inputs[initialName];
      const inputDef = directiveDef.inputs[initialName];
      if (!inputDef) {
        continue;
      }

      const [directivePropName, flags, transform] = inputDef;
      const inputMetadata: HostDirectiveInputMetadata = {
        propName: exposedName,
        templateName: exposedName,
        isSignal: (flags & SIGNAL_BASED_INPUT_FLAG) !== 0,
        directiveType,
        directivePropName,
      };
      if (transform) {
        inputMetadata.transform = transform;
      }
      inputs.push(inputMetadata);
    }

    for (const initialName of Object.keys(hostDirectiveConfig.outputs)) {
      const exposedName = hostDirectiveConfig.outputs[initialName];
      const directivePropName = directiveDef.outputs[initialName];
      if (!directivePropName) {
        continue;
      }

      outputs.push({
        templateName: exposedName,
        directiveType,
        directivePropName,
      });
    }
  }

  return {inputs, outputs};
}

/**
 * Gets a component's set of inputs, including inputs exposed through `hostDirectives`.
 */
export function getComponentInputs(
  component: Type<any>,
  injector: Injector,
): readonly ComponentInputMetadata[] {
  const componentInputs = reflectComponentType(component)!.inputs;
  const {inputs: hostDirectiveInputs} = getHostDirectiveBindings(component);
  if (hostDirectiveInputs.length === 0) {
    return componentInputs;
  }

  const seenPropNames = new Set(componentInputs.map((input) => input.propName));
  const merged: ComponentInputMetadata[] = [...componentInputs];
  for (const input of hostDirectiveInputs) {
    if (!seenPropNames.has(input.propName)) {
      seenPropNames.add(input.propName);
      merged.push(input);
    }
  }
  return merged;
}
