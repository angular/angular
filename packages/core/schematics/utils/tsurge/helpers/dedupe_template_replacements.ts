/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Replacement} from '../replacement';

/**
 * Drops replacements for external templates that another component already migrates,
 * so that a template shared by multiple components is only migrated and counted once.
 */
export function dedupeTemplateReplacements<
  T extends {replacementCount: number; replacements: Replacement[]},
>(components: T[]): T[] {
  const seen = new Set<string>();
  const result: T[] = [];

  for (const component of components) {
    const replacements = component.replacements.filter(({projectFile, update}) => {
      // File IDs depend on the `rootDir` of each project, so they can differ for the same file.
      const key = `${projectFile.rootRelativePath}:${update.data.position}:${update.data.end}`;
      const isNew = !seen.has(key);
      seen.add(key);
      return isNew;
    });

    if (replacements.length === component.replacements.length) {
      result.push(component);
    } else if (replacements.length > 0) {
      // Only changes outside of the template are left, e.g. to the `imports` of the component.
      result.push({...component, replacements, replacementCount: 0});
    }
  }

  return result;
}
