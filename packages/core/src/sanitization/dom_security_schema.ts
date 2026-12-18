/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

/**
 * A SecurityContext marks a location that has dangerous security implications, e.g. a DOM property
 * like `innerHTML` that could cause Cross Site Scripting (XSS) security bugs when improperly
 * handled.
 *
 * See DomSanitizer for more details on security in Angular applications.
 *
 * @publicApi
 */
export enum SecurityContext {
  NONE = 0,
  HTML = 1,
  STYLE = 2,
  SCRIPT = 3,
  URL = 4,
  RESOURCE_URL = 5,
  ATTRIBUTE_NO_BINDING = 6,
}

// =================================================================================================
// =================================================================================================
// =========== S T O P   -  S T O P   -  S T O P   -  S T O P   -  S T O P   -  S T O P  ===========
// =================================================================================================
// =================================================================================================
//
//        DO NOT EDIT THIS LIST OF SECURITY SENSITIVE PROPERTIES WITHOUT A SECURITY REVIEW!
//
// =================================================================================================

/**
 * A security schema mapping property or attribute names to namespaces,
 * tag names, and finally their corresponding `SecurityContext`.
 *
 * - The first level keys are lowercase property or attribute names (e.g., `'href'`, `'srcdoc'`).
 * - The second level keys are lowercase namespaces (e.g., `''` for HTML/default, `'svg'`, `'math'`).
 * - The third level keys are lowercase tag names (e.g., `'a'`, `'iframe'`, or `'*'` for all elements)
 *   mapping to the appropriate `SecurityContext` value.
 */
type SecuritySchema = Record<
  string, // Property/Attribute Name
  Record<
    string, // Namespace
    Record<
      string, // Tag Name
      SecurityContext
    >
  >
>;

let _SECURITY_SCHEMA!: SecuritySchema;
export const SVG_NAMESPACE = 'svg';
export const MATH_ML_NAMESPACE = 'math';
const NO_NAMESPACE = '';
const MATCH_ALL_ELEMENTS = '*';
const createNullObj = () => Object.create(null);

/**
 * @remarks Keep is a copy of DOM Security Schema.
 * @see [SECURITY_SCHEMA](../../../compiler/src/schema/dom_security_schema.ts)
 */
export function SECURITY_SCHEMA(): SecuritySchema {
  if (_SECURITY_SCHEMA) {
    return _SECURITY_SCHEMA;
  }

  _SECURITY_SCHEMA = createNullObj();

  // Case is insignificant below, all element and attribute names are lower-cased for lookup.
  // Invariant: `checkSecurityContext` prioritizes exact default/HTML tag entries ahead of
  // namespace wildcards (`*`) so e.g. MathML's `*` (`URL`) cannot downgrade `base[href]` or
  // `link[href]` (`RESOURCE_URL`). Any future namespace wildcard stricter than an exact HTML
  // entry on the same attribute must also register an explicit exact-tag override in that
  // namespace (or update the lookup precedence in `checkSecurityContext`).

  registerContext(SecurityContext.HTML, /** Namespace */ undefined, [
    ['iframe', ['srcdoc']],
    ['*', ['innerHTML', 'outerHTML']],
  ]);
  registerContext(SecurityContext.STYLE, /** Namespace */ undefined, [['*', ['style']]]);
  // NB: no SCRIPT contexts here, they are never allowed due to the parser stripping them.
  registerContext(SecurityContext.URL, /** Namespace */ undefined, [
    ['*', ['formAction']],
    ['area', ['href']],
    ['a', ['href', 'xlink:href']],
    ['form', ['action']],
  ]);

  registerContext(SecurityContext.URL, MATH_ML_NAMESPACE, [
    // MathML namespace
    // https://crsrc.org/c/third_party/blink/renderer/core/sanitizer/sanitizer.cc;l=753-768;drc=b3eb16372dcd3317d65e9e0265015e322494edcd;bpv=1;bpt=1
    ['*', ['href', 'xlink:href']],
  ]);

  registerContext(SecurityContext.RESOURCE_URL, /** Namespace */ undefined, [
    ['base', ['href']],
    ['embed', ['src']],
    ['frame', ['src']],
    ['iframe', ['src']],
    ['link', ['href']],
    ['object', ['codebase', 'data']],
  ]);

  registerContext(SecurityContext.URL, SVG_NAMESPACE, [['a', ['href', 'xlink:href']]]);

  // Keep this in sync with `ɵɵvalidateAttribute` in packages/core/src/sanitization/sanitization.ts
  // The `unknown` elements refer to cases when we need to validate the input/binding in a directive (host bindings)
  // and the directive can be applied to multiple different elements (with different tag names). In this case we generate
  // a special instruction that an attribute might potentially be security-sensitive and defer the actual security check
  // to runtime, when we apply that directive to a concrete elements, thus we can check the combination of tag+attribute
  // against the set that requires sanitization.
  // These are unsafe as `attributeName` can be `href` or `xlink:href`
  // See: http://b/463880509#comment7
  registerContext(SecurityContext.ATTRIBUTE_NO_BINDING, SVG_NAMESPACE, [
    ['animate', ['attributeName', 'values', 'to', 'from']],
    ['set', ['to', 'attributeName']],
    ['animateMotion', ['attributeName']],
    ['animateTransform', ['attributeName']],
  ]);

  registerContext(SecurityContext.ATTRIBUTE_NO_BINDING, /** Namespace */ undefined, [
    [
      'unknown',
      [
        'attributeName',
        'values',
        'to',
        'from',
        'sandbox',
        'allow',
        'allowFullscreen',
        'referrerPolicy',
        'csp',
        'fetchPriority',
        'credentialless',
      ],
    ],
    [
      'iframe',
      [
        'sandbox',
        'allow',
        'allowFullscreen',
        'referrerPolicy',
        'csp',
        'fetchPriority',
        'credentialless',
      ],
    ],
  ]);

  return _SECURITY_SCHEMA;
}

function registerContext(
  ctx: SecurityContext,
  namespace: string | undefined,
  specs: readonly [tagName: string, attributeNames: readonly string[]][],
): void {
  const nsKey = namespace ?? NO_NAMESPACE;
  for (const [element, attributeNames] of specs) {
    const tagName = element.toLowerCase();

    for (const attr of attributeNames) {
      const attrLower = attr.toLowerCase();
      const attrSchema = (_SECURITY_SCHEMA[attrLower] ??= createNullObj());
      const nsSchema = (attrSchema[nsKey] ??= createNullObj());
      nsSchema[tagName] = ctx;
    }
  }
}

/**
 * Checks the SecurityContext for a given tag and property.
 * @param tagName The tag name (e.g. 'div', 'a', or ':ns:tag' such as ':svg:a' when `namespace` is
 *     omitted or `null`)
 * @param propName The property or attribute name
 * @param namespace The namespace of the element, if any (e.g. 'svg' or 'math')
 */
export function checkSecurityContext(
  tagName: string,
  propName: string,
  namespace?: string | null,
): SecurityContext {
  const securitySchema = SECURITY_SCHEMA();
  if (propName.charCodeAt(0) === 58 /* ':' */) {
    let i = 1;
    while (propName.charCodeAt(i) === 58 /* ':' */) {
      i++;
    }
    propName = propName.slice(i);
  }
  const attrSchema = securitySchema[propName.toLowerCase()];
  if (!attrSchema) {
    return SecurityContext.NONE;
  }

  if (namespace == null && tagName.charCodeAt(0) === 58 /* ':' */) {
    const colonIdx = tagName.indexOf(':', 1);
    if (colonIdx > 1) {
      namespace = tagName.slice(1, colonIdx);
      tagName = tagName.slice(colonIdx + 1);
    }
  }

  const tagLower = tagName.toLowerCase();
  const nsLower = namespace ? namespace.toLowerCase() : undefined;
  const nsSchema = nsLower ? attrSchema[nsLower] : undefined;
  const defaultSchema = attrSchema[NO_NAMESPACE];

  // Prioritize exact tag matches over namespace wildcards so e.g. MathML's wildcard `*` (`URL`)
  // cannot downgrade exact-tag `RESOURCE_URL` entries like `base[href]` or `link[href]`.
  let context =
    nsSchema?.[tagLower] ??
    defaultSchema?.[tagLower] ??
    nsSchema?.[MATCH_ALL_ELEMENTS] ??
    defaultSchema?.[MATCH_ALL_ELEMENTS];

  // SVG animation elements declared outside of an `<svg>` (with no explicit namespace, a custom
  // namespace like `xhtml`/`foo`, or MathML where HTML SSR serialization strips namespaces) can
  // still animate once placed in or re-parsed inside an SVG subtree.
  if (context === undefined && nsLower !== SVG_NAMESPACE) {
    const svgContext = attrSchema[SVG_NAMESPACE]?.[tagLower];
    if (svgContext === SecurityContext.ATTRIBUTE_NO_BINDING) {
      context = svgContext;
    }
  }

  // Custom/unknown namespace prefixes (e.g. `foo:`, `xhtml:`) are stripped during compilation and
  // SSR HTML serialization; inside `<math>`, the browser re-parses such elements in the MathML
  // namespace where `href`/`xlink:href` are URL sinks on every element.
  if (
    context === undefined &&
    nsLower !== undefined &&
    nsLower !== SVG_NAMESPACE &&
    nsLower !== MATH_ML_NAMESPACE
  ) {
    context = attrSchema[MATH_ML_NAMESPACE]?.[MATCH_ALL_ELEMENTS];
  }

  return context ?? SecurityContext.NONE;
}
