/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

/**
 * Checks whether a file is the given path itself or is located inside of it.
 * @param fileName Normalized name of the file.
 * @param path Normalized path of a file or directory. An empty path contains every file.
 */
export function isInPath(fileName: string, path: string): boolean {
  const directory = path === '' || path.endsWith('/') ? path : `${path}/`;

  return fileName === path || fileName.startsWith(directory);
}
