/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as path from 'path';
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as cp from 'child_process';

import {TextDocument} from 'vscode-languageserver-textdocument';
// TODO: Switch back to 'vscode-jsonrpc/node' when reverting #72327 (upgrade Classic & NGP to v10+).
import * as rpc from 'vscode-jsonrpc/node.js';
import {URI} from 'vscode-uri';
import {fileURLToPath} from 'node:url';
import {
  Location,
  LocationLink,
  Hover,
  CompletionList,
  CompletionItem,
  CompletionItemKind,
  Position,
  FileChangeType,
  FullDocumentDiagnosticReport,
  WorkspaceDiagnosticReport,
  SignatureHelp,
  SignatureHelpContext,
} from 'vscode-languageserver';
import {TestFileManager} from '../../packages/compiler-cli/preprocessor/language-service/tests/test_file_manager';
import {
  prepareTestWorkspace,
  resolveWasmBinding,
  startTsgo,
} from '../../packages/compiler-cli/preprocessor/language-service/tests/test_helpers';
import {canonicalizePath as normalizePath} from '../../packages/compiler-cli/preprocessor/language-service/src/utils.js';

/** Directory containing this file (and the spec files). */
const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));

/** Relative path to the Bazel-built server bundle, from the root of the runfiles tree. */
const SERVER_RUNFILES_PATH = 'ngp-vscode-ng-language-service/server/server_bundle.js';

/** Directory containing the shared `@angular/core` mock package fixture. */
const SHARED_MOCK_PACKAGES_DIR = path.resolve(
  TESTS_DIR,
  '../../packages/compiler-cli/preprocessor/language-service/tests/test-workspace/mock_packages',
);

/**
 * Recursively copies `source` to `dest`, following symlinks and writing fresh files so
 * Bazel runfiles symlinks do not `realpath()` back outside `TEST_TMPDIR`.
 */
function copyDirSync(source: string, dest: string): void {
  fsSync.mkdirSync(dest, {recursive: true});
  for (const entry of fsSync.readdirSync(source)) {
    const from = path.join(source, entry);
    const to = path.join(dest, entry);
    if (fsSync.statSync(from).isDirectory()) {
      copyDirSync(from, to);
    } else {
      fsSync.writeFileSync(to, fsSync.readFileSync(from));
    }
  }
}

/** Returns the directory the LSP specs use as their project workspace. */
export function getTestWorkspacePath(): string {
  const sourceDir = path.join(TESTS_DIR, 'test-workspace');
  const workspace = prepareTestWorkspace(sourceDir);
  if (workspace !== sourceDir) {
    const mockPackagesDest = path.join(workspace, 'mock_packages');
    if (!fsSync.existsSync(mockPackagesDest)) {
      copyDirSync(SHARED_MOCK_PACKAGES_DIR, mockPackagesDest);
    }
  }
  return workspace;
}

/**
 * Locates the bundled language server: the Bazel-built bundle when running under
 * Bazel, otherwise the `dist/` output of `build.js`.
 */
async function resolveServerPath(): Promise<string> {
  const runfiles = process.env['JS_BINARY__RUNFILES'] || process.env['RUNFILES_DIR'];
  const candidates = runfiles
    ? ['_main', 'angular', ''].map((ws) => path.join(runfiles, ws, SERVER_RUNFILES_PATH))
    : [];
  candidates.push(path.resolve(TESTS_DIR, '../dist/server/server.js'));

  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {}
  }
  throw new Error(`Server bundle not found. Checked:\n${candidates.join('\n')}`);
}

export async function startTestServer(workspacePath: string): Promise<{
  connection: rpc.MessageConnection;
  tsgoConnection: rpc.MessageConnection;
  cleanup: () => Promise<void>;
}> {
  console.log('[LSP TEST DEBUG] Starting tsgo...');
  // 1. Find and spawn tsgo (TS 7 server)
  const {connection: tsgoConnection, cleanup: tsgoCleanup} = await startTsgo(workspacePath);

  console.log('[LSP TEST DEBUG] tsgo started. Spawning hybrid server...');
  // 2. Find and spawn our server (Hybrid server)
  const serverPath = await resolveServerPath();

  // The server locates the analysis engine through this variable; make sure it is
  // set even when no outer runner (e.g. `wasm_binding.mjs`) has done so.
  const wasmBinding = resolveWasmBinding();
  const serverEnv = {...process.env};
  if (wasmBinding) {
    serverEnv['NG_EXP_COMPILER_WASM_BINDING'] = wasmBinding;
  }

  const serverProcess = cp.spawn(process.execPath, [serverPath, '--stdio'], {
    stdio: ['pipe', 'pipe', 'inherit'],
    cwd: workspacePath,
    env: serverEnv,
  });

  const connection = rpc.createMessageConnection(
    new rpc.StreamMessageReader(serverProcess.stdout!),
    new rpc.StreamMessageWriter(serverProcess.stdin!),
  );

  connection.onNotification('window/logMessage', (params: any) => {
    console.log(`[Server Log] ${params.message}`);
  });

  connection.onRequest(
    'angular/sendTsServerRequest',
    async (params: {method: string; params: any}) => {
      return tsgoConnection.sendRequest(params.method, params.params);
    },
  );

  connection.onNotification(
    'angular/sendTsServerNotification',
    async (params: {method: string; params: any}) => {
      tsgoConnection.sendNotification(params.method, params.params);
    },
  );

  connection.listen();

  let apiPipe: string | undefined;
  try {
    const apiSession = await tsgoConnection.sendRequest<{sessionId: string; pipe: string}>(
      'custom/initializeAPISession',
      {},
    );
    apiPipe = apiSession?.pipe;
  } catch (err) {
    console.error('Failed to initialize API session in test tsgo:', err);
  }

  console.log('[LSP TEST DEBUG] Hybrid server listening, sending initialize request...');
  await connection.sendRequest('initialize', {
    processId: process.pid,
    rootUri: `file://${workspacePath}`,
    initializationOptions: {
      tsApiPipe: apiPipe,
    },
    capabilities: {
      textDocument: {
        hover: {
          contentFormat: ['markdown', 'plaintext'],
        },
        signatureHelp: {
          signatureInformation: {
            documentationFormat: ['markdown', 'plaintext'],
            parameterInformation: {
              labelOffsetSupport: true,
            },
            activeParameterSupport: true,
          },
        },
      },
    },
  });

  console.log('[LSP TEST DEBUG] initialize request resolved!');
  await connection.sendNotification('initialized', {});

  return {
    connection,
    tsgoConnection,
    cleanup: async () => {
      try {
        await Promise.race([
          connection.sendRequest('shutdown'),
          new Promise((resolve) => setTimeout(resolve, 500)),
        ]);
        await connection.sendNotification('exit', {});
      } catch {}
      serverProcess.kill();

      try {
        await tsgoCleanup();
      } catch {}
    },
  };
}

async function toUri(filePath: string): Promise<string> {
  try {
    const rawPath = filePath.startsWith('file://') ? fileURLToPath(filePath) : filePath;
    return URI.file(await normalizePath(rawPath)).toString();
  } catch {
    return filePath;
  }
}

class LspClient {
  private currentVersion = 0;

  constructor(
    private connection: rpc.MessageConnection,
    private tsgoConnection: rpc.MessageConnection,
  ) {}

  private async sendNotificationToBoth(method: string, params: any, filePath: string) {
    try {
      const promises: Promise<void>[] = [this.connection.sendNotification(method, params)];
      if (filePath.endsWith('.ts')) {
        promises.push(this.tsgoConnection.sendNotification(method, params));
      }
      await Promise.all(promises);
    } catch {
      // Ignore if connection closed
    }
  }

  async didOpen(filePath: string, text: string): Promise<void> {
    const uri = await toUri(filePath);
    await this.sendNotificationToBoth(
      'textDocument/didOpen',
      {
        textDocument: {
          uri,
          languageId: 'typescript',
          version: ++this.currentVersion,
          text,
        },
      },
      filePath,
    );
  }

  async didChange(filePath: string, text: string, version?: number): Promise<void> {
    const uri = await toUri(filePath);
    const v = version !== undefined ? version : ++this.currentVersion;
    await this.sendNotificationToBoth(
      'textDocument/didChange',
      {
        textDocument: {uri, version: v},
        contentChanges: [{text}],
      },
      filePath,
    );
  }

  async didClose(filePath: string): Promise<void> {
    const uri = await toUri(filePath);
    await this.sendNotificationToBoth(
      'textDocument/didClose',
      {
        textDocument: {uri},
      },
      filePath,
    );
  }

  async didChangeWatchedFiles(
    filePath: string,
    type: FileChangeType = FileChangeType.Changed,
  ): Promise<void> {
    const uri = await toUri(filePath);
    await this.sendNotificationToBoth(
      'workspace/didChangeWatchedFiles',
      {
        changes: [{uri, type}],
      },
      filePath,
    );
  }

  async hover(filePath: string, position: Position): Promise<any> {
    const uri = await toUri(filePath);
    return this.connection.sendRequest<Hover | null>('textDocument/hover', {
      textDocument: {uri},
      position,
    });
  }

  async definition(filePath: string, position: Position): Promise<any> {
    const uri = await toUri(filePath);
    return this.connection.sendRequest<Location | Location[] | LocationLink[] | null>(
      'textDocument/definition',
      {
        textDocument: {uri},
        position,
      },
    );
  }

  async completion(filePath: string, position: Position): Promise<any> {
    const uri = await toUri(filePath);
    return this.connection.sendRequest<CompletionList | CompletionItem[] | null>(
      'textDocument/completion',
      {
        textDocument: {uri},
        position,
      },
    );
  }

  async completionResolve(item: CompletionItem): Promise<any> {
    return this.connection.sendRequest<CompletionItem>('completionItem/resolve', item);
  }

  async references(filePath: string, position: Position, includeDeclaration = true): Promise<any> {
    const uri = await toUri(filePath);
    return this.connection.sendRequest<Location[] | null>('textDocument/references', {
      textDocument: {uri},
      position,
      context: {includeDeclaration},
    });
  }

  async prepareRename(filePath: string, position: Position): Promise<any> {
    const uri = await toUri(filePath);
    return this.connection.sendRequest<any>('textDocument/prepareRename', {
      textDocument: {uri},
      position,
    });
  }

  async rename(filePath: string, position: Position, newName: string): Promise<any> {
    const uri = await toUri(filePath);
    return this.connection.sendRequest<any>('textDocument/rename', {
      textDocument: {uri},
      position,
      newName,
    });
  }

  async signatureHelp(
    filePath: string,
    position: Position,
    context?: SignatureHelpContext,
  ): Promise<any> {
    const uri = await toUri(filePath);
    return this.connection.sendRequest<SignatureHelp | null>('textDocument/signatureHelp', {
      textDocument: {uri},
      position,
      context,
    });
  }

  async diagnostic(filePath: string): Promise<any> {
    const uri = await toUri(filePath);
    return this.connection.sendRequest<FullDocumentDiagnosticReport>('textDocument/diagnostic', {
      textDocument: {uri},
    });
  }

  async workspaceDiagnostic(): Promise<any> {
    return this.connection.sendRequest<WorkspaceDiagnosticReport>('workspace/diagnostic', {
      previousResultIds: [],
    });
  }
}

function matchesKind(
  itemKind: CompletionItemKind | undefined,
  expectedKind: CompletionItemKind | undefined,
): boolean {
  if (expectedKind === undefined) return true;
  if (itemKind === expectedKind) return true;
  if (
    (itemKind === CompletionItemKind.Field || itemKind === CompletionItemKind.Property) &&
    (expectedKind === CompletionItemKind.Field || expectedKind === CompletionItemKind.Property)
  ) {
    return true;
  }
  if (
    (itemKind === CompletionItemKind.Method || itemKind === CompletionItemKind.Function) &&
    (expectedKind === CompletionItemKind.Method || expectedKind === CompletionItemKind.Function)
  ) {
    return true;
  }
  if (
    (itemKind === CompletionItemKind.Value || itemKind === CompletionItemKind.Constant) &&
    (expectedKind === CompletionItemKind.Value || expectedKind === CompletionItemKind.Constant)
  ) {
    return true;
  }
  return itemKind === expectedKind;
}

export class TestEnv {
  private openedFiles: string[] = [];
  public lspClient: LspClient;

  constructor(
    connection: rpc.MessageConnection,
    tsgoConnection: rpc.MessageConnection,
    private fileManager: TestFileManager,
  ) {
    this.lspClient = new LspClient(connection, tsgoConnection);
  }

  async openFile(filePath: string, text: string): Promise<void> {
    const normPath = await normalizePath(filePath);
    await this.lspClient.didOpen(normPath, text);
    this.openedFiles.push(normPath);
  }

  async closeFile(filePath: string): Promise<void> {
    const normPath = await normalizePath(filePath);
    this.openedFiles = this.openedFiles.filter((u) => u !== normPath);
    this.fileManager.closeFile(normPath);
    await this.lspClient.didClose(normPath);
  }

  async createFile(name: string, content: string): Promise<string> {
    const filePath = this.fileManager.createFilePath(name);
    await this.editFile(filePath, content);
    return filePath;
  }

  async editFile(
    filePath: string,
    content: string,
    type: 'virtual' | 'physical' = 'physical',
  ): Promise<void> {
    const normPath = await normalizePath(filePath);
    // A physical edit of a file that is not on disk yet creates it. The server only re-reads a
    // project's file list for created and deleted files, so reporting a new file as merely
    // changed would leave it out of the program.
    const isNewFile = type === 'physical' && !fsSync.existsSync(normPath);
    const {text} = await this.fileManager.editFile(normPath, content, type);

    if (type === 'physical') {
      if (!this.openedFiles.includes(normPath)) {
        await this.lspClient.didChangeWatchedFiles(
          normPath,
          isNewFile ? FileChangeType.Created : FileChangeType.Changed,
        );
      }
    } else {
      if (this.openedFiles.includes(normPath)) {
        await this.lspClient.didChange(normPath, text);
      } else {
        throw new Error('cannot make virtual changes to a file that is not open');
      }
    }
  }

  async getFileContent(filePath: string): Promise<string> {
    return this.fileManager.getFileContent(await normalizePath(filePath));
  }

  getCursorOffset(): number | undefined {
    return this.fileManager.getCursorOffset();
  }

  async getCursorContext(filePath: string): Promise<{
    normPath: string;
    offset: number;
    position: {line: number; character: number};
    fileContent: string;
    uri: string;
  }> {
    const normPath = await normalizePath(filePath);
    const offset = this.fileManager.getCursorOffset();
    if (offset === undefined) {
      throw new Error('No cursor marker (¦) found in content');
    }
    const uri = `file://${normPath}`;
    const fileContent = await this.getFileContent(normPath);
    const doc = TextDocument.create(uri, 'typescript', 0, fileContent);
    const position = doc.positionAt(offset);
    return {normPath, offset, position, fileContent, uri};
  }

  async expectHoverAtCursor(filePath: string, expectedTexts: string[] | null): Promise<void> {
    const {normPath, position} = await this.getCursorContext(filePath);
    const result = await this.lspClient.hover(normPath, position);

    if (expectedTexts) {
      expect(result).toBeTruthy();
      let text = '';
      const contents = result!.contents;
      if (typeof contents === 'string') {
        text = contents;
      } else if (Array.isArray(contents)) {
        text = contents.map((c) => (typeof c === 'string' ? c : c.value)).join('\n');
      } else if (typeof contents === 'object' && 'value' in contents) {
        text = contents.value;
      }

      for (const expected of expectedTexts) {
        expect(text).toContain(expected);
      }
    } else {
      expect(result).toBeNull();
    }
  }

  async expectDiagnostics(filePath: string, expectedMessages: string[]): Promise<void> {
    const normPath = await normalizePath(filePath);
    const result = await this.lspClient.diagnostic(normPath);
    expect(result).toBeTruthy();
    expect(result.items).toBeTruthy();

    const messages = result.items.map((item: any) => item.message);
    for (const expected of expectedMessages) {
      expect(messages.some((m: string) => m.includes(expected))).toBe(true);
    }
  }

  async expectCompletionsAtCursor(
    filePath: string,
    expectedEntries?: {label: string; kind?: CompletionItemKind}[],
  ): Promise<CompletionList | CompletionItem[] | null> {
    const {normPath, position} = await this.getCursorContext(filePath);
    const result = await this.lspClient.completion(normPath, position);

    if (expectedEntries) {
      expect(result).toBeTruthy();
      const items: CompletionItem[] = Array.isArray(result) ? result : result?.items || [];
      for (const expected of expectedEntries) {
        const found = items.some(
          (i: CompletionItem) => i.label === expected.label && matchesKind(i.kind, expected.kind),
        );
        expect(found)
          .withContext(
            `Expected completions to contain "${expected.label}" (kind: ${expected.kind}), but found: ${JSON.stringify(items.map((i: any) => ({label: i.label, kind: i.kind})))}`,
          )
          .toBe(true);
      }
    }
    return result;
  }

  async getReferencesAtCursor(
    filePath: string,
    includeDeclaration = true,
  ): Promise<Location[] | null> {
    const {normPath, position} = await this.getCursorContext(filePath);
    return await this.lspClient.references(normPath, position, includeDeclaration);
  }

  async prepareRenameAtCursor(filePath: string): Promise<any> {
    const {normPath, position} = await this.getCursorContext(filePath);
    return await this.lspClient.prepareRename(normPath, position);
  }

  async renameAtCursor(filePath: string, newName: string): Promise<any> {
    const {normPath, position} = await this.getCursorContext(filePath);
    return await this.lspClient.rename(normPath, position, newName);
  }

  async getSignatureHelpAtCursor(
    filePath: string,
    context?: SignatureHelpContext,
  ): Promise<SignatureHelp | null> {
    const {normPath, position} = await this.getCursorContext(filePath);
    return await this.lspClient.signatureHelp(normPath, position, context);
  }

  async cleanup(): Promise<void> {
    for (const uri of this.openedFiles) {
      await this.closeFile(uri);
    }
    this.openedFiles = [];
    const files = [...this.fileManager.getFiles()];
    for (const file of files) {
      await fs.rm(file, {force: true});
      await this.lspClient.didChangeWatchedFiles(file, 3);
    }
    await this.fileManager.cleanup();
  }

  async run(
    name: string,
    content: string,
    callback: (filePath: string) => Promise<void>,
  ): Promise<void> {
    try {
      const filePath = await this.createFile(name, content);
      const finalContent = await this.getFileContent(filePath);
      await this.openFile(filePath, finalContent);
      await callback(filePath);
    } finally {
      await this.cleanup();
      this.fileManager.setCursorOffset(undefined);
    }
  }
}
