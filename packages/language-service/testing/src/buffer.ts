/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import ts from 'typescript';

import {LanguageService} from '../../src/language_service';
import {GetTcbResponse, GetTemplateLocationForComponentResponse, AngularInlayHint} from '../../api';

/**
 * A file that is currently open in the `ts.Project`, with a cursor position.
 */
export class OpenBuffer {
  private _cursor: number = 0;

  constructor(
    private ngLS: LanguageService,
    private project: ts.server.Project,
    private projectFileName: string,
    private scriptInfo: ts.server.ScriptInfo,
  ) {}

  get cursor(): number {
    return this._cursor;
  }

  get contents(): string {
    const snapshot = this.scriptInfo.getSnapshot();
    return snapshot.getText(0, snapshot.getLength());
  }

  set contents(newContents: string) {
    if (this.scriptInfo.isScriptOpen()) {
      const snapshot = this.scriptInfo.getSnapshot();
      this.scriptInfo.editContent(0, snapshot.getLength(), newContents);
    } else {
      // If the script is not open, editing the content might misbehave or lose sync with the snapshot.
      // Since we just wrote to the MockFileSystem, we can reload from file!
      this.scriptInfo.reloadFromFile();
    }

    // As of TypeScript 5.2 we need to trigger graph update manually in order to satisfy the
    // following assertion:
    // https://github.com/microsoft/TypeScript/commit/baf872cba4eb3fbc5e5914385ce534902ae13639#diff-fad6af6557c1406192e30af30e0113a5eb327d60f9e2588bdce6667d619ebd04R1503
    this.project.updateGraph();
    // If the cursor goes beyond the new length of the buffer, clamp it to the end of the buffer.
    if (this._cursor > newContents.length) {
      this._cursor = newContents.length;
    }
  }

  close(): void {
    this.project.projectService.closeClientFile(this.scriptInfo.fileName);
  }

  /**
   * Find a snippet of text within the given buffer and position the cursor within it.
   *
   * @param snippetWithCursor a snippet of text which contains the '¦' symbol, representing where
   *     the cursor should be placed within the snippet when located in the larger buffer.
   */
  moveCursorToText(textWithCursor: string): void {
    const {text: snippet, cursor} = extractCursorInfo(textWithCursor);
    const snippetIndex = this.contents.indexOf(snippet);
    if (snippetIndex === -1) {
      throw new Error(`Snippet '${snippet}' not found in ${this.projectFileName}`);
    }
    if (this.contents.indexOf(snippet, snippetIndex + 1) !== -1) {
      throw new Error(`Snippet '${snippet}' is not unique within ${this.projectFileName}`);
    }
    this._cursor = snippetIndex + cursor;
  }

  /**
   * Execute the `getDefinitionAndBoundSpan` operation in the Language Service at the cursor
   * location in this buffer.
   */
  getDefinitionAndBoundSpan(): ts.DefinitionInfoAndBoundSpan | undefined {
    return this.ngLS.getDefinitionAndBoundSpan(this.scriptInfo.fileName, this._cursor);
  }

  getEncodedSemanticClassifications(
    span?: ts.TextSpan,
    format?: ts.SemanticClassificationFormat,
  ): ts.Classifications {
    return this.ngLS.getEncodedSemanticClassifications(
      this.scriptInfo.fileName,
      span ?? {start: 0, length: this.scriptInfo.getSnapshot().getLength()},
      format ?? ts.SemanticClassificationFormat.TwentyTwenty,
    );
  }

  getCompletionsAtPosition(
    options?: ts.GetCompletionsAtPositionOptions,
  ): ts.WithMetadata<ts.CompletionInfo> | undefined {
    return this.ngLS.getCompletionsAtPosition(this.scriptInfo.fileName, this._cursor, options);
  }

  getCompletionEntryDetails(
    entryName: string,
    formatOptions?: ts.FormatCodeOptions | ts.FormatCodeSettings,
    preferences?: ts.UserPreferences,
    data?: ts.CompletionEntryData,
  ): ts.CompletionEntryDetails | undefined {
    return this.ngLS.getCompletionEntryDetails(
      this.scriptInfo.fileName,
      this._cursor,
      entryName,
      formatOptions,
      preferences,
      data,
    );
  }

  getTcb(): GetTcbResponse | undefined {
    return this.ngLS.getTcb(this.scriptInfo.fileName, this._cursor);
  }

  getOutliningSpans(): ts.OutliningSpan[] {
    return this.ngLS.getOutliningSpans(this.scriptInfo.fileName);
  }

  getTemplateSelectionRange(): ts.SelectionRange | undefined {
    return this.ngLS.getTemplateSelectionRange(this.scriptInfo.fileName, this._cursor);
  }

  getTemplateLocationForComponent(): GetTemplateLocationForComponentResponse {
    return this.ngLS.getTemplateLocationForComponent(this.scriptInfo.fileName, this._cursor);
  }

  getQuickInfoAtPosition(): ts.QuickInfo | undefined {
    return this.ngLS.getQuickInfoAtPosition(this.scriptInfo.fileName, this._cursor);
  }

  getTypeDefinitionAtPosition(): readonly ts.DefinitionInfo[] | undefined {
    return this.ngLS.getTypeDefinitionAtPosition(this.scriptInfo.fileName, this._cursor);
  }

  getReferencesAtPosition(): ts.ReferenceEntry[] | undefined {
    return this.ngLS.getReferencesAtPosition(this.scriptInfo.fileName, this._cursor);
  }

  findRenameLocations(): readonly ts.RenameLocation[] | undefined {
    return this.ngLS.findRenameLocations(this.scriptInfo.fileName, this._cursor);
  }

  getRenameInfo(): ts.RenameInfo {
    return this.ngLS.getRenameInfo(this.scriptInfo.fileName, this._cursor);
  }

  getSignatureHelpItems(): ts.SignatureHelpItems | undefined {
    return this.ngLS.getSignatureHelpItems(this.scriptInfo.fileName, this._cursor);
  }

  getInlayHints(
    spanOrConfig?: ts.TextSpan | Record<string, unknown>,
    config?: Record<string, unknown>,
  ): AngularInlayHint[] {
    let span: ts.TextSpan;
    let inlayConfig: Record<string, unknown> | undefined;

    if (spanOrConfig && typeof spanOrConfig === 'object' && 'start' in spanOrConfig) {
      span = spanOrConfig as ts.TextSpan;
      inlayConfig = config;
    } else {
      span = {start: 0, length: this.scriptInfo.getSnapshot().getLength()};
      inlayConfig = spanOrConfig as Record<string, unknown> | undefined;
    }

    return this.ngLS.provideInlayHints(this.scriptInfo.fileName, span, inlayConfig);
  }
}

/**
 * Given a text snippet which contains exactly one cursor symbol ('¦'), extract both the offset of
 * that cursor within the text as well as the text snippet without the cursor.
 */
function extractCursorInfo(textWithCursor: string): {cursor: number; text: string} {
  const cursor = textWithCursor.indexOf('¦');
  if (cursor === -1 || textWithCursor.indexOf('¦', cursor + 1) !== -1) {
    throw new Error(`Expected to find exactly one cursor symbol '¦'`);
  }

  return {
    cursor,
    text: textWithCursor.slice(0, cursor) + textWithCursor.slice(cursor + 1),
  };
}
