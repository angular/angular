/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  declareExperimentalWebMcpTool,
  effect,
  EnvironmentProviders,
  inject,
  Injector,
  makeEnvironmentProviders,
  untracked,
} from '@angular/core';
import {submit} from '../api/structure';
import {FieldTree} from '../api/types';
import {FieldNode} from '../field/node';
import {REGISTER_WEBMCP_FORM, RegisterWebMcpForm} from './tokens';

type JsonSchema = Record<string, unknown>;

const registerWebMcpForm: RegisterWebMcpForm = (formTree, options) => {
  const injector = inject(Injector);

  // we want to defer the registration until the context is fully initialized,
  // This is especially useful if the form model is a derivation of a required input
  return new Promise<void>((resolve, reject) => {
    effect(() => {
      untracked(() => {
        initWebMcpForm(formTree, options, injector).then(resolve, reject);
      });
    });
  });
};

const FORM_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    success: {type: 'boolean', description: 'Whether the form was submitted successfully.'},
    errors: {
      type: 'array',
      items: {type: 'string'},
      description: 'Validation error messages if the submission failed.',
    },
  },
  required: ['success'],
  additionalProperties: false,
};

async function initWebMcpForm(
  formTree: FieldTree<unknown>,
  options: {name: string; description: string; annotations?: {consequentialHint?: boolean}},
  injector: Injector,
) {
  const node = formTree() as FieldNode;
  const inputSchema = inferSchemaFromFieldNode(node);

  if (!inputSchema) {
    throw new Error(
      `Could not accurately infer WebMCP schema for form "${options.name}". ` +
        `Ensure that the form model does not contain null, undefined, empty arrays, or unsupported types.`,
    );
  }

  await declareExperimentalWebMcpTool(
    {
      name: options.name,
      description: options.description,
      inputSchema,
      outputSchema: FORM_OUTPUT_SCHEMA,
      annotations: {
        ...options.annotations,

        // Forms are assumed to implicitly mutate the DOM (otherwise how would a user interact with them?)
        // and therefore are _never_ read-only.
        readOnlyHint: false,

        // Response text is currently hard-coded by the framework and trusted or derived from application
        // errors which are considered trusted.
        untrustedContentHint: false,

        // Forms are end-user UI elements, not developer-facing debugging tools.
        debugging: false,
      },
      execute: async (args: Record<string, unknown> | unknown[]) => {
        // Populate the form with changes from the agent. Properties which are not `required` are
        // optional in the schema, so the agent may omit them and they must keep their value.
        node.value.set(overlayValue(node.value(), args));

        // Trigger form submission.
        const success = await submit(formTree);

        // Report the result to the agent.
        if (success) {
          return {success: true};
        } else {
          const errors = node.errorSummary().map((err) => {
            const fieldName = (err.fieldTree() as FieldNode).structure.pathKeys().join('.');
            return `${fieldName ? `${fieldName}: ` : ''}${err.message || err.kind}`;
          });
          return {success: false, errors};
        }
      },
    },
    injector,
  );
}

/**
 * Overlays the `incoming` value from an agent on top of the `current` form value.
 *
 * Object properties which are missing (or `undefined`) in `incoming` keep their current value.
 * Everything else, including arrays, is replaced as a whole.
 */
function overlayValue(current: unknown, incoming: unknown): unknown {
  if (!isPlainObject(current) || !isPlainObject(incoming)) return incoming;

  const entries: [string, unknown][] = [];
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined) continue;
    const currentValue = Object.hasOwn(current, key) ? current[key] : undefined;
    entries.push([key, overlayValue(currentValue, value)]);
  }

  return {
    ...current,
    // `Object.fromEntries` defines own properties, so a `__proto__` key from the agent is inert.
    ...Object.fromEntries(entries),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Infers the JSON schema from a specific form field.
 *
 * @param inArray Whether the field is (nested in) an array item. Arrays are replaced as a whole
 *   rather than overlaid, so every property of an array item is `required`, otherwise the agent
 *   could omit it and it would be dropped from the model.
 */
function inferSchemaFromFieldNode(node: FieldNode, inArray = false): JsonSchema | undefined {
  const value = node.value();

  // Primitive types.
  if (typeof value === 'string') return {type: 'string'};
  if (typeof value === 'number') return {type: 'number'};
  if (typeof value === 'boolean') return {type: 'boolean'};

  // `null` or `undefined` does not hint at the underlying type.
  if (value === null || value === undefined) return undefined;

  // Use the type of the first value of an array.
  if (Array.isArray(value)) {
    if (value.length === 0) return undefined;

    const firstChild = node.structure.getChild('0');
    if (!firstChild) return undefined;

    const itemSchema = inferSchemaFromFieldNode(firstChild, /* inArray */ true);
    if (!itemSchema) return undefined;

    return {
      type: 'array',
      items: itemSchema,
    };
  }

  // Recursively infer the types of all object properties.
  if (typeof value === 'object') {
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    const children = node.structure.children();
    for (const child of children) {
      const key = child.keyInParent();
      const childSchema = inferSchemaFromFieldNode(child, inArray);
      if (!childSchema) return undefined;

      properties[key] = childSchema;

      if (inArray || child.required()) required.push(key.toString());
    }

    return {
      type: 'object',
      properties,
      required,
      additionalProperties: false,
    };
  }

  return undefined; // Unknown type.
}

/**
 * Creates a provider that configures all signal forms with `experimentalWebMcpTool`
 * to be registered as WebMCP tools.
 *
 * @see [Implicit tools in Signal Forms](ai/webmcp#implicit-tools-in-signal-forms)
 *
 * @experimental
 */
export function provideExperimentalWebMcpForms(): EnvironmentProviders {
  return makeEnvironmentProviders([
    {
      provide: REGISTER_WEBMCP_FORM,
      useValue: registerWebMcpForm,
    },
  ]);
}
