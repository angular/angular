/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Rule, Tree} from '@angular-devkit/schematics';
import {getResolvedAngularCompilerOptions} from '../../utils/angular_compiler_options';
import {getProjectTsConfigPaths} from '../../utils/project_tsconfig_paths';
import {JSONFile} from '@schematics/angular/utility/json-file';

export function migrate(): Rule {
  return async (tree: Tree) => {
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

      // Extended diagnostics only run with `strictTemplates`, and configuring them without it is a
      // compilation error (NG4003). An unset `strictTemplates` is treated as disabled, which only
      // works because migrations of the same version run in alphabetical order: the
      // `strict-templates-default` migration runs after this one and sets `strictTemplates: false`
      // when it isn't set.
      if (getResolvedAngularCompilerOptions(tree, tsconfigPath)['strictTemplates'] !== true) {
        continue;
      }

      json.modify(
        ['angularCompilerOptions', 'extendedDiagnostics', 'checks', 'nullishCoalescingNotNullable'],
        'suppress',
      );
      json.modify(
        ['angularCompilerOptions', 'extendedDiagnostics', 'checks', 'optionalChainNotNullable'],
        'suppress',
      );
    }
  };
}
