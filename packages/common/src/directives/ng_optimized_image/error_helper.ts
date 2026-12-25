/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

// Assembles directive details string, useful for error messages.
export function imgDirectiveDetails(ngSrc: string, includeNgSrc = true): string {
  const ngSrcInfo = includeNgSrc
    ? `(activated on an <img> element with the \`ngSrc="${ngSrc}"\`) `
    : '';
  return `The NgOptimizedImage directive ${ngSrcInfo}has detected that`;
}

// Assembles NgOptimizedSource directive details string, useful for error messages.
export function sourceDirectiveDetails(ngSrc: string, includeNgSrc = true): string {
  const ngSrcInfo = includeNgSrc
    ? `(activated on a <source> element with the \`ngSrc="${ngSrc}"\`) `
    : '';
  return `The NgOptimizedSource directive ${ngSrcInfo}has detected that`;
}
