/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as lsp from 'vscode-languageserver-protocol';

export const GetComponentsWithTemplateFile = new lsp.RequestType<
  GetComponentsWithTemplateFileParams,
  lsp.Location[],
  /* error */ void
>('angular/getComponentsWithTemplateFile');

export interface GetComponentsWithTemplateFileParams {
  textDocument: lsp.TextDocumentIdentifier;
}

export const GetTemplateLocationForComponent = new lsp.RequestType<
  GetTemplateLocationForComponentParams,
  lsp.Location,
  /* error */ void
>('angular/getTemplateLocationForComponent');

export interface GetTemplateLocationForComponentParams {
  textDocument: lsp.TextDocumentIdentifier;
  position: lsp.Position;
}

export interface GetTcbParams {
  textDocument: lsp.TextDocumentIdentifier;
  position: lsp.Position;
}

export const GetTcbRequest = new lsp.RequestType<
  GetTcbParams,
  GetTcbResponse | null,
  /* error */ void
>('angular/getTcb');

export interface GetTcbResponse {
  uri: lsp.DocumentUri;
  content: string;
  selections: lsp.Range[];
}

export const IsInAngularProject = new lsp.RequestType<
  IsInAngularProjectParams,
  boolean | null,
  /* error */ void
>('angular/isAngularCoreInOwningProject');

export interface IsInAngularProjectParams {
  textDocument: lsp.TextDocumentIdentifier;
}

export interface VerboseHoverParams extends lsp.HoverParams {
  /**
   * How many levels of type definitions to expand in the hover. Defaults to 0, which matches the
   * result of a regular `textDocument/hover` request.
   */
  verbosityLevel?: number;
  /**
   * Maximum number of characters of the type definitions in the hover before they are truncated.
   * Defaults to TypeScript's own limit.
   */
  maximumLength?: number;
}

export interface VerboseHover extends lsp.Hover {
  /** Whether requesting a higher `verbosityLevel` would expand the hover further. */
  canIncreaseVerbosityLevel?: boolean;
}

/**
 * Like `textDocument/hover`, but supports expanding type definitions in the hover contents through
 * `verbosityLevel`. Used to implement VS Code's "Increase Hover Verbosity" in templates.
 */
export const VerboseHoverRequest = new lsp.RequestType<
  VerboseHoverParams,
  VerboseHover | null,
  /* error */ void
>('angular/hover');
