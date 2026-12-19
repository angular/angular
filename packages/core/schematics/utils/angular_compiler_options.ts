/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Tree} from '@angular-devkit/schematics';
import {dirname, join} from 'node:path';
import ts from 'typescript';

/**
 * Reads the `angularCompilerOptions` of a tsconfig file, merged with the ones of the files it
 * extends. Extended files that can't be read are ignored.
 */
export function getResolvedAngularCompilerOptions(
  tree: Tree,
  tsconfigPath: string,
): Record<string, unknown> {
  if (!tree.exists(tsconfigPath)) return {};

  const sourceFile = ts.readJsonConfigFile(tsconfigPath, (path) => tree.readText(path));
  const config = ts.convertToObject(sourceFile, []);

  // Manually resolve inheritance for Angular-specific options.
  // Since the TypeScript API doesn't perform a deep merge of custom/non-standard keys
  // during config parsing, we must traverse the inheritance chain manually.
  // `extends` can be an array, in which case later files override earlier ones.
  const parentPaths: unknown[] = config.extends === undefined ? [] : [config.extends].flat();
  let angularOptions: Record<string, unknown> = {};

  for (const parentPath of parentPaths) {
    if (typeof parentPath !== 'string') {
      continue;
    }

    try {
      angularOptions = {
        ...angularOptions,
        ...getResolvedAngularCompilerOptions(tree, join(dirname(tsconfigPath), parentPath)),
      };
    } catch {
      // E.g. a file outside of the workspace, which the tree can't read.
    }
  }

  // The options of the current file overwrite those of its parents.
  return {...angularOptions, ...config.angularCompilerOptions};
}
