/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import {AsyncLocalStorage} from 'async_hooks';

import {patchAsyncContext} from '../../lib/common/async-context';

describe('Node.js async context with the default entry point', () => {
  it('should run reactions of a shared promise in the stores they were registered in', async () => {
    // Native promises keep the context as well, so make sure that this runs with zone.js.
    Zone.assertZonePatched();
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

  it('should not install the patch when the host has no usable `async_hooks`', () => {
    const hosts = [
      undefined,
      {},
      {getBuiltinModule: () => undefined},
      {getBuiltinModule: () => ({AsyncResource: {}})},
      {
        getBuiltinModule: () => {
          throw new Error('refused');
        },
      },
    ];

    for (const process of hosts) {
      const api = {captureAsyncContext: null};
      const zone = {__load_patch: (_name: string, patch: Function) => patch({process}, zone, api)};

      patchAsyncContext(zone as any);

      expect(api.captureAsyncContext).toBeNull();
    }
  });
});
