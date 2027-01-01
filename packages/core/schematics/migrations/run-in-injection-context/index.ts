/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Rule} from '@angular-devkit/schematics';
import {runMigrationInDevkit} from '../../utils/tsurge/helpers/angular_devkit';
import {RunInInjectionContextMigration} from './migration';

export function migrate(): Rule {
  return async (tree) => {
    // Once runInContext has been removed, calls on its inferred result can only
    // be resolved after the original call has been migrated. Each additional
    // pass requires at least one call to have been removed in the previous pass.
    let recheck: boolean;
    do {
      recheck = false;
      await runMigrationInDevkit({
        tree,
        getMigration: () => new RunInInjectionContextMigration(),
        whenDone: (stats) => {
          recheck = stats.recheck;
        },
      });
    } while (recheck);
  };
}
