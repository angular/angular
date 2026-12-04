/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as lsp from 'vscode-languageserver';

import {isCodeActionKindRequested} from '../handlers/code_actions';

describe('isCodeActionKindRequested', () => {
  it('returns true for all kinds when `only` is omitted or empty', () => {
    expect(isCodeActionKindRequested(undefined, lsp.CodeActionKind.QuickFix)).toBeTrue();
    expect(isCodeActionKindRequested(undefined, lsp.CodeActionKind.Refactor)).toBeTrue();
    expect(isCodeActionKindRequested([], lsp.CodeActionKind.QuickFix)).toBeTrue();
    expect(isCodeActionKindRequested([], lsp.CodeActionKind.Refactor)).toBeTrue();
    expect(
      isCodeActionKindRequested([lsp.CodeActionKind.Empty], lsp.CodeActionKind.QuickFix),
    ).toBeTrue();
    expect(
      isCodeActionKindRequested([lsp.CodeActionKind.Empty], lsp.CodeActionKind.Refactor),
    ).toBeTrue();
  });

  it('filters to the requested kind', () => {
    expect(
      isCodeActionKindRequested([lsp.CodeActionKind.QuickFix], lsp.CodeActionKind.QuickFix),
    ).toBeTrue();
    expect(
      isCodeActionKindRequested([lsp.CodeActionKind.QuickFix], lsp.CodeActionKind.Refactor),
    ).toBeFalse();
    expect(
      isCodeActionKindRequested([lsp.CodeActionKind.Refactor], lsp.CodeActionKind.Refactor),
    ).toBeTrue();
    expect(
      isCodeActionKindRequested([lsp.CodeActionKind.Refactor], lsp.CodeActionKind.QuickFix),
    ).toBeFalse();
  });

  it('returns false for unrelated or narrower kinds', () => {
    expect(
      isCodeActionKindRequested([lsp.CodeActionKind.Source], lsp.CodeActionKind.QuickFix),
    ).toBeFalse();
    expect(
      isCodeActionKindRequested([lsp.CodeActionKind.Source], lsp.CodeActionKind.Refactor),
    ).toBeFalse();
    expect(
      isCodeActionKindRequested(
        [lsp.CodeActionKind.SourceOrganizeImports],
        lsp.CodeActionKind.QuickFix,
      ),
    ).toBeFalse();
    expect(
      isCodeActionKindRequested([lsp.CodeActionKind.RefactorRewrite], lsp.CodeActionKind.Refactor),
    ).toBeFalse();
  });
});
