/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {By} from 'selenium-webdriver';
import {runBenchmark, useWebDriver} from '../../../utilities/index.js';

describe('benchmarks', () => {
  const ctx = useWebDriver({enablePerfLogging: true});

  it('should work for create', async () => {
    await runBenchmark({
      driver: ctx.driver,
      baseUrl: ctx.baseUrl,
      id: 'create',
      url: '',
      ignoreBrowserSynchronization: true,
      params: [],
      prepare: async () => {
        await ctx.driver.findElement(By.css('#reset')).click();
      },
      work: async () => {
        await ctx.driver.findElement(By.css('#init')).click();
      },
    });
  });
});
