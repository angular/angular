/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as rpc from 'vscode-jsonrpc/node';
import {URI} from 'vscode-uri';
import {TestEnv, getTestWorkspacePath, startTestServer} from './test_helpers';
import {TestFileManager} from '../../packages/compiler-cli/preprocessor/language-service/tests/test_file_manager';

const testWorkspacePath = getTestWorkspacePath();

describe('LSP TCB', () => {
  let connection: rpc.MessageConnection;
  let tsgoConnection: rpc.MessageConnection;
  let serverCleanup: () => Promise<void>;
  let env: TestEnv;

  beforeAll(async () => {
    const result = await startTestServer(testWorkspacePath);
    connection = result.connection;
    tsgoConnection = result.tsgoConnection;
    serverCleanup = result.cleanup;
  });

  afterAll(async () => {
    await serverCleanup();
  });

  beforeEach(() => {
    const fileManager = new TestFileManager(testWorkspacePath);
    env = new TestEnv(connection, tsgoConnection, fileManager);
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it('should return a .ngtypecheck.ts URI when requesting TCB from an external HTML template', async () => {
    const appTsContent = `
      import {Component} from '@angular/core';
      @Component({
        selector: 'app-tcb-ext',
        templateUrl: './app_tcb_ext.component.html',
        standalone: true,
      })
      export class AppTcbExtComponent {
        title: string = 'hello';
      }
    `;
    const templateContent = '<div>{{ ¦title }}</div>';

    await env.run('app_tcb_ext.component.html', templateContent, async (htmlPath) => {
      const tsPath = await env.createFile('app_tcb_ext.component.ts', appTsContent);
      await env.openFile(tsPath, appTsContent);

      const tcb = await env.getTcbAtCursor(htmlPath);
      expect(tcb).not.toBeNull();
      expect(tcb!.uri).toBe(URI.file(tsPath.replace(/\.ts$/, '.ngtypecheck.ts')).toString());
      expect(tcb!.content).toContain('title');
      expect(tcb!.selections.length).toBeGreaterThan(0);
    });
  });

  it('should return a .ngtypecheck.ts URI when requesting TCB from an inline template', async () => {
    const appTsContent = `
      import {Component} from '@angular/core';
      @Component({
        selector: 'app-tcb-inline',
        template: '<div>{{ ¦label }}</div>',
        standalone: true,
      })
      export class AppTcbInlineComponent {
        label: string = 'world';
      }
    `;

    await env.run('app_tcb_inline.component.ts', appTsContent, async (tsPath) => {
      const tcb = await env.getTcbAtCursor(tsPath);
      expect(tcb).not.toBeNull();
      expect(tcb!.uri).toBe(URI.file(tsPath.replace(/\.ts$/, '.ngtypecheck.ts')).toString());
      expect(tcb!.content).toContain('label');
      expect(tcb!.selections.length).toBeGreaterThan(0);
    });
  });
});
