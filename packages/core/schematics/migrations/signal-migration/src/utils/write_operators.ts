/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import ts from 'typescript';

/**
 * Whether the given binary operator indicates a write operation,
 * i.e. is an assignment operator (`=`, `+=`, `??=`, etc.).
 *
 * Useful for figuring out whether an expression assigns to
 * something or not.
 */
export function isWriteBinaryOperator(kind: ts.BinaryOperator): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}
