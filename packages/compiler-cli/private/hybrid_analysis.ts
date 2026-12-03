/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

export {
  type Completion,
  CompletionKind,
  type GlobalCompletion,
  type LetDeclarationCompletion,
  type ReferenceCompletion,
  type TcbLocation,
  type TemplateDiagnostic,
  type SourceMapping,
  type SymbolReference,
  SymbolKind,
  type VariableCompletion,
} from '../src/ngtsc/typecheck/api';
export type {AbsoluteFsPath} from '../src/ngtsc/file_system';
export {type CompletionBoundTarget, CompletionEngine} from '../src/ngtsc/typecheck/src/completion';
export {RegistryDomSchemaChecker} from '../src/ngtsc/typecheck/src/dom';
export {Environment} from '../src/ngtsc/typecheck/src/environment';
export {ImportManager} from '../src/ngtsc/translator';
export {type ReferenceEmitter} from '../src/ngtsc/imports';
export * from './hybrid_preprocessor';
export type {ReflectionHost, ClassDeclaration} from '../src/ngtsc/reflection';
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

export * from '../src/ngtsc/indexer';
