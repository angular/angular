/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

const esbuild = require('esbuild');
const fs = require('node:fs/promises');
const path = require('path');

async function build() {
  const repoRoot = path.resolve(__dirname, '..');

  // 1. Build Client
  console.log('Building client...');
  await esbuild.build({
    entryPoints: [path.join(__dirname, 'client/src/extension.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(__dirname, 'dist/client/extension.js'),
    external: ['vscode'],
    sourcemap: true,
  });

  // 2. Build Server
  console.log('Building server...');
  await esbuild.build({
    entryPoints: [path.join(__dirname, 'server/src/server.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    mainFields: ['module', 'main'],
    nodePaths: [path.join(__dirname, 'node_modules')],
    outfile: path.join(__dirname, 'dist/server/server.js'),
    tsconfig: path.join(__dirname, 'server/esbuild-tsconfig.json'),
    external: ['typescript', '@typescript/native-preview', '@typescript/native-preview/*'],
    banner: {
      js: "const __ngp_import_meta_url = require('node:url').pathToFileURL(__filename).href;",
    },
    define: {
      'import.meta.url': '__ngp_import_meta_url',
    },
    sourcemap: true,
  });

  console.log('Successfully built client and server bundles.');

  // 3. Copy TextMate grammars from the classic extension to avoid hand-copied drift.
  await copySyntaxes(repoRoot);
}

async function copySyntaxes(repoRoot) {
  console.log('Copying syntaxes from vscode-ng-language-service...');
  const srcDir = path.join(repoRoot, 'vscode-ng-language-service/syntaxes');
  const destDir = path.join(__dirname, 'syntaxes');
  await fs.rm(destDir, {recursive: true, force: true});
  await fs.mkdir(destDir, {recursive: true});

  const entries = await fs.readdir(srcDir, {withFileTypes: true});
  const syntaxFiles = entries
    .filter(
      (entry) => entry.isFile() && entry.name.endsWith('.json') && entry.name !== 'tsconfig.json',
    )
    .map((entry) => entry.name);

  await Promise.all(
    syntaxFiles.map((file) => fs.copyFile(path.join(srcDir, file), path.join(destDir, file))),
  );
  console.log(`Copied ${syntaxFiles.length} syntax files.`);
}

if (require.main === module) {
  build().catch((err) => {
    console.error('Build failed:', err);
    process.exit(1);
  });
}

module.exports = {build, copySyntaxes};
