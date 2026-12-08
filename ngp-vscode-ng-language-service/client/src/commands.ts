/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as vscode from 'vscode';
import {LanguageClient} from 'vscode-languageclient/node';
import {
  requestTemplateTcb,
  TemplateTcbViewer,
} from '../../../vscode-ng-language-service/client/src/providers';

export function registerCommands(
  context: vscode.ExtensionContext,
  client: LanguageClient,
  outputChannel: vscode.OutputChannel,
) {
  const viewer = new TemplateTcbViewer(context);

  context.subscriptions.push(
    vscode.commands.registerTextEditorCommand('angular.getTemplateTcb', async (textEditor) => {
      viewer.clear();
      try {
        outputChannel.appendLine('Requesting TCB from server...');
        const response = await requestTemplateTcb(client, textEditor);
        if (response === undefined) {
          vscode.window.showInformationMessage('No TCB available for this position.');
          return;
        }

        outputChannel.appendLine(
          `Received TCB response. Content length: ${response.content.length}`,
        );
        await viewer.show(response);
      } catch (err) {
        vscode.window.showErrorMessage(`Failed to get TCB: ${err}`);
      }
    }),
  );
}
