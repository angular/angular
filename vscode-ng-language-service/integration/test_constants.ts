/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {mkdtempSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

// TEST_TMPDIR is always set by Bazel.
const tmpDir = join(process.env['TEST_TMPDIR']!, 'vscode-integration-tests-');
export function makeTempDir(): string {
  return mkdtempSync(tmpDir);
}

export const PACKAGE_ROOT: string = resolve(__dirname, '..');
export const SERVER_PATH: string = join(PACKAGE_ROOT, 'server', 'index.js');
export const PROJECT_PATH: string = join(PACKAGE_ROOT, 'integration', 'project');

export const APP_COMPONENT: string = join(PROJECT_PATH, 'app', 'app.component.ts');
export const APP_COMPONENT_URI: string = pathToFileURL(APP_COMPONENT).href;
export const BAR_COMPONENT: string = join(PROJECT_PATH, 'app', 'bar.component.ts');
export const BAR_COMPONENT_URI: string = pathToFileURL(BAR_COMPONENT).href;
export const APP_COMPONENT_MODULE: string = join(PROJECT_PATH, 'app', 'app.module.ts');
export const APP_COMPONENT_MODULE_URI: string = pathToFileURL(APP_COMPONENT_MODULE).href;
export const FOO_TEMPLATE: string = join(PROJECT_PATH, 'app', 'foo.component.html');
export const FOO_TEMPLATE_URI: string = pathToFileURL(FOO_TEMPLATE).href;
export const FOO_COMPONENT: string = join(PROJECT_PATH, 'app', 'foo.component.ts');
export const FOO_COMPONENT_URI: string = pathToFileURL(FOO_COMPONENT).href;
export const INLAY_HINTS_COMPONENT: string = join(PROJECT_PATH, 'app', 'inlay_hints.component.ts');
export const INLAY_HINTS_COMPONENT_URI: string = pathToFileURL(INLAY_HINTS_COMPONENT).href;
export const INLAY_HINTS_EXTERNAL_TEMPLATE: string = join(
  PROJECT_PATH,
  'app',
  'inlay_hints_external.component.html',
);
export const INLAY_HINTS_EXTERNAL_TEMPLATE_URI: string = pathToFileURL(
  INLAY_HINTS_EXTERNAL_TEMPLATE,
).href;
export const TSCONFIG: string = join(PROJECT_PATH, 'tsconfig.json');
