/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Rule} from '@angular-devkit/schematics';
import {getResolvedAngularCompilerOptions} from '../../utils/angular_compiler_options';
import {getProjectTsConfigPaths} from '../../utils/project_tsconfig_paths';
import {JSONFile} from '@schematics/angular/utility/json-file';

/**
 * Migration that adds `strictTemplates: false` to `tsconfig.json` files.
 */
export function migrate(): Rule {
  return async (tree) => {
    const {buildPaths, testPaths} = await getProjectTsConfigPaths(tree, {
      angularBuildersOnly: true,
    });
    const allPaths = [...new Set([...buildPaths, ...testPaths])];

    for (const tsconfigPath of allPaths) {
      const json = new JSONFile(tree, tsconfigPath);
      const compilerOptions = json.get(['compilerOptions']);

      if (
        !compilerOptions ||
        typeof compilerOptions !== 'object' ||
        Object.keys(compilerOptions).length === 0
      ) {
        continue;
      }

      const angularOptions = getResolvedAngularCompilerOptions(tree, tsconfigPath);

      if (angularOptions['strictTemplates'] !== undefined) {
        continue;
      }

      if (json.get(['angularCompilerOptions', 'strictTemplates']) === undefined) {
        json.modify(['angularCompilerOptions', 'strictTemplates'], false);
      }
    }
  };
}
