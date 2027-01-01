/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {InjectionToken} from '@angular/core';

/**
 * Errors thrown by a `loadComponent`, `loadChildren` or `loadConfig` callback. Kept apart from the
 * errors themselves so that what the application sees in `NavigationError.error` is unchanged.
 */
const lazyLoadFailures = new WeakSet<object>();

/**
 * Runs a route's lazy loading callback and remembers the error if it fails, so the failure can
 * later be told apart from errors thrown by guards, resolvers or the loaded code's validation.
 */
export async function trackLazyLoadFailure<T>(load: () => T | Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (typeof error === 'object' && error !== null) {
      lazyLoadFailures.add(error);
    }
    throw error;
  }
}

/**
 * Whether the error came from a route's lazy loading callback and says that the code could not be
 * fetched, as opposed to the fetched code throwing while it was evaluated.
 *
 * A dynamic `import()` rejects with a `TypeError` when its module cannot be fetched. Webpack and
 * compatible bundlers reject with an error named `ChunkLoadError`.
 */
export function isLazyLoadFetchFailure(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    lazyLoadFailures.has(error) &&
    (error instanceof TypeError || (error as Error).name === 'ChunkLoadError')
  );
}

/**
 * Loads the given router URL as a new document. Provided by `withReloadOnLazyLoadFailure`; when
 * absent, the router does not reload on lazy loading failures.
 */
export const LAZY_LOAD_FAILURE_RELOAD: InjectionToken<(url: string) => void> = new InjectionToken<
  (url: string) => void
>(typeof ngDevMode === 'undefined' || ngDevMode ? 'lazy load failure reload' : '');
