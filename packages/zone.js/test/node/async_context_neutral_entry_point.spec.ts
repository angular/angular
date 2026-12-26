/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import {AsyncLocalStorage} from 'async_hooks';

describe('Node.js async context with the neutral entry point', () => {
  it('should run reactions of a shared promise in the stores they were registered in', async () => {
    const als = new AsyncLocalStorage<string>();
    const stores: (string | undefined)[] = [];
    let resolveShared!: () => void;
    const shared = new Promise<void>((resolve) => (resolveShared = resolve));

    for (const name of ['a', 'b']) {
      als.run(name, () => {
        shared.then(() => stores.push(als.getStore()));
      });
    }
    setTimeout(resolveShared);
    await new Promise<void>((resolve) => setTimeout(resolve, 1));

    expect(stores).toEqual(['a', 'b']);
  });
});
