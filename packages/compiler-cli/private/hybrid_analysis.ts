/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

export {type SymbolReference, SymbolKind} from '../src/ngtsc/typecheck/api';
export type {ClassDeclaration} from '../src/ngtsc/reflection';
export {shouldReportTemplateDiagnostic} from '../src/ngtsc/typecheck/src/diagnostics';
export {
  findSourceLocation,
  findTypeCheckBlock,
  isInHostBindingTcb,
  type TypeCheckSourceResolver,
} from '../src/ngtsc/typecheck/src/tcb_util';
export {
  findAllMatchingNodes,
  findFirstMatchingNode,
  ExpressionIdentifier,
  hasExpressionIdentifier,
  hasIgnoreForDiagnosticsMarker,
  readSpanComment,
} from '../src/ngtsc/typecheck/src/comments';
export {
  SymbolBuilder,
  SymbolBoundTarget,
  SymbolDirectiveMeta,
} from '../src/ngtsc/typecheck/src/template_symbol_builder';
