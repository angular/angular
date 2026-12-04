/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as path from 'path';
import * as rpc from 'vscode-jsonrpc/node';
import {TestFileManager} from './test_file_manager';
import {TestEnv, getTestWorkspacePath, startTestServer} from './test_helpers';

import {TsGoFacade} from '../src/facade';
import {getSetup} from '../src/type_checker_setup';

const testWorkspacePath = getTestWorkspacePath();

describe('Incremental Analysis', () => {
  let connection: rpc.MessageConnection;
  let facade: TsGoFacade;
  let serverCleanup: () => Promise<void>;
  let env: TestEnv;

  beforeAll(async () => {
    const result = await startTestServer(testWorkspacePath);
    facade = result.facade;
    connection = result.connection;
    serverCleanup = result.cleanup;
  });

  beforeEach(() => {
    const fileManager = new TestFileManager(testWorkspacePath);
    env = new TestEnv(facade, fileManager, connection);
  });

  afterAll(async () => {
    await serverCleanup();
  });

  it('should update hover info when file content changes', async () => {
    const appTsContent = `
      import {Component} from '@angular/core';
      @Component({
        selector: 'app-inc-test',
        template: '<div [title]="¦name"></div>',
      })
      export class AppIncTestComponent {
        name!: string;
      }
    `;

    await env.run('app_inc_test.ts', appTsContent, async (ls, filePath) => {
      await env.expectHoverAtCursor(ls, filePath, ['string']);

      const updatedContent = `
      import {Component} from '@angular/core';
      @Component({ template: '<div [title]="¦name"></div>'})
      export class AppIncTestComponent {
        name!: number;
      }
    `;
      await env.editFile(filePath, updatedContent, 'virtual');

      await env.expectHoverAtCursor(ls, filePath, ['number']);
    });
  });

  it('should resolve hover when imported file is added', async () => {
    const appTsContent = `
      import {Component} from '@angular/core';
      import {value} from './new_file';
      @Component({
        selector: 'app-add-test',
        template: '{{¦val}}',
      })
      export class AppAddTestComponent {
        readonly val = value;
      }
    `;

    await env.run('app_add_test.ts', appTsContent, async (ls, filePath) => {
      const newFilePath = path.join(testWorkspacePath, 'new_file.ts');
      const newFileContent = `export const value = "hello";`;

      await env.openFile(newFilePath, newFileContent);

      await env.expectHoverAtCursor(ls, filePath, ['"hello"']);
    });
  });

  it('should reuse parsed TCB SourceFile while TCB is unchanged and invalidate on edit', async () => {
    const appTsContent = `
      import {Component} from '@angular/core';
      @Component({
        selector: 'app-cache-test',
        template: '<div>{{ ¦title }}</div>',
      })
      export class AppCacheTestComponent {
        title = 'hello';
      }
    `;

    await env.run('app_tcb_sf_cache_test.ts', appTsContent, async (ls, filePath) => {
      const {position} = await env.getCursorContext(filePath);
      const setup1 = await getSetup(ls.hybridCompiler, filePath, position);
      const setup2 = await getSetup(ls.hybridCompiler, filePath, position);

      expect(setup1).not.toBeNull();
      expect(setup2).not.toBeNull();
      expect(setup2!.tcbSf).toBe(setup1!.tcbSf);

      const updatedContent = `
        import {Component} from '@angular/core';
        @Component({
          selector: 'app-cache-test',
          template: '<span>{{ ¦otherTitle }}</span>',
        })
        export class AppCacheTestComponent {
          otherTitle = 'world';
        }
      `;
      await env.editFile(filePath, updatedContent, 'virtual');

      const {position: updatedPosition} = await env.getCursorContext(filePath);
      const setup3 = await getSetup(ls.hybridCompiler, filePath, updatedPosition);
      expect(setup3).not.toBeNull();
      expect(setup3!.tcbSf).not.toBe(setup1!.tcbSf);
      expect(setup3!.tcbSf.text).toBe(setup3!.tcbCode);
    });
  });
});
