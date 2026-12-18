/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as vscode from 'vscode';
import type * as lsp from 'vscode-languageclient/node';

import {GetTcbRequest} from '../../common/requests';

export const ANGULAR_SCHEME = 'ng';

export interface TcbDocument {
  uri: vscode.Uri;
  content: string;
  selections: vscode.Range[];
}

/**
 * Allocate a provider of documents corresponding to the `ng` URI scheme,
 * which we will use to provide a virtual document with the TCB contents.
 *
 * We use a virtual document provider rather than opening an untitled file to
 * ensure the buffer remains readonly (https://github.com/microsoft/vscode/issues/4873).
 */
export class TcbContentProvider implements vscode.TextDocumentContentProvider {
  /**
   * Event emitter used to notify VSCode of a change to the TCB virtual document,
   * prompting it to re-evaluate the document content. This is needed to bust
   * VSCode's document cache if someone requests a TCB that was previously opened.
   * https://code.visualstudio.com/api/extension-guides/virtual-documents#update-virtual-documents
   */
  private readonly onDidChangeEmitter = new vscode.EventEmitter<vscode.Uri>();
  /**
   * Name of the typecheck file.
   */
  private tcbFile: vscode.Uri | null = null;
  /**
   * Content of the entire typecheck file.
   */
  private tcbContent: string | null = null;

  /**
   * This callback is invoked only when user explicitly requests to view or
   * update typecheck file. We do not automatically update the typecheck document
   * when the source file changes.
   */
  readonly onDidChange: vscode.Event<vscode.Uri> = this.onDidChangeEmitter.event;

  provideTextDocumentContent(
    uri: vscode.Uri,
    token: vscode.CancellationToken,
  ): vscode.ProviderResult<string> {
    if (uri.toString() !== this.tcbFile?.toString()) {
      return null;
    }
    return this.tcbContent;
  }

  update(uri: vscode.Uri, content: string): void {
    this.tcbFile = uri;
    this.tcbContent = content;
    this.onDidChangeEmitter.fire(uri);
  }

  clear(): void {
    this.tcbFile = null;
    this.tcbContent = null;
  }
}

/**
 * Requests a template typecheck block at the current cursor location in the
 * specified editor.
 */
export async function requestTemplateTcb(
  client: lsp.LanguageClient,
  textEditor: vscode.TextEditor,
): Promise<TcbDocument | undefined> {
  const c2pConverter = client.code2ProtocolConverter;
  // Craft a request by converting vscode params to LSP. The corresponding
  // response is in LSP.
  const response = await client.sendRequest(GetTcbRequest, {
    textDocument: c2pConverter.asTextDocumentIdentifier(textEditor.document),
    position: c2pConverter.asPosition(textEditor.selection.active),
  });
  if (response == null) {
    return undefined;
  }
  const p2cConverter = client.protocol2CodeConverter;
  // Convert the response from LSP back to vscode.
  return {
    uri: p2cConverter.asUri(response.uri),
    content: response.content,
    selections: await p2cConverter.asRanges(response.selections),
  };
}

/**
 * Manages the virtual document provider and highlight decoration used to display
 * template typecheck blocks in a side-by-side readonly editor.
 */
export class TemplateTcbViewer {
  private readonly highlightDecoration = vscode.window.createTextEditorDecorationType({
    // See https://code.visualstudio.com/api/references/theme-color#editor-colors
    backgroundColor: new vscode.ThemeColor('editor.selectionHighlightBackground'),
  });
  private readonly contentProvider = new TcbContentProvider();

  constructor(context: vscode.ExtensionContext) {
    context.subscriptions.push(
      this.highlightDecoration,
      vscode.workspace.registerTextDocumentContentProvider(ANGULAR_SCHEME, this.contentProvider),
    );
  }

  clear(): void {
    this.contentProvider.clear();
  }

  async show(tcb: TcbDocument): Promise<vscode.TextEditor> {
    // Change the scheme of the URI from `file` to `ng` so that the document
    // content is requested from our own `TcbContentProvider`.
    const tcbUri = tcb.uri.with({
      scheme: ANGULAR_SCHEME,
    });
    this.contentProvider.update(tcbUri, tcb.content);
    const editor = await vscode.window.showTextDocument(tcbUri, {
      viewColumn: vscode.ViewColumn.Beside,
      preserveFocus: true, // cursor remains in the active editor
    });
    editor.setDecorations(this.highlightDecoration, tcb.selections);
    return editor;
  }
}
