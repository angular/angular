/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {MATH_ML_NAMESPACE, SVG_NAMESPACE} from '../sanitization/dom_security_schema';

export function getNamespaceFromURI(uri: string | null | undefined): string | undefined {
  if (uri === 'http://www.w3.org/2000/svg') {
    return SVG_NAMESPACE;
  }
  if (uri === 'http://www.w3.org/1998/Math/MathML') {
    return MATH_ML_NAMESPACE;
  }
  return undefined;
}
