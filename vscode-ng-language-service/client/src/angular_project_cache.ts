/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

/**
 * Caches positive `IsInAngularProject` results per document URI and deduplicates concurrent
 * in-flight requests for the same URI.
 *
 * Negative (`false`), indeterminate (`null`), and failed results are intentionally not cached so
 * follow-up requests can re-check once project state settles.
 */
export class AngularProjectCache {
  private readonly cached = new Map<string, boolean>();
  private readonly pending = new Map<string, Promise<boolean>>();

  getOrQuery(uri: string, query: () => Promise<boolean | null>): Promise<boolean> {
    const cached = this.cached.get(uri);
    if (cached !== undefined) {
      return Promise.resolve(cached);
    }
    const existingPending = this.pending.get(uri);
    if (existingPending !== undefined) {
      return existingPending;
    }

    let requestPromise: Promise<boolean | null>;
    try {
      requestPromise = query();
    } catch {
      return Promise.resolve(false);
    }

    const inFlight = requestPromise
      .then(
        (response) => {
          if (response == null) {
            // If the response indicates the answer can't be determined at the moment, return
            // `false` without caching so follow-up requests can retry.
            return false;
          }
          if (response && this.pending.get(uri) === inFlight) {
            this.cached.set(uri, true);
          }
          return response;
        },
        () => false,
      )
      .finally(() => {
        if (this.pending.get(uri) === inFlight) {
          this.pending.delete(uri);
        }
      });

    this.pending.set(uri, inFlight);
    return inFlight;
  }

  clear(): void {
    this.cached.clear();
    this.pending.clear();
  }
}
