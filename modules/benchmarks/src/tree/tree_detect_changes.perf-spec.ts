/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {By} from 'selenium-webdriver';
import {useWebDriver} from '../../../utilities/index.js';
import {runTreeBenchmark} from './test_utils.js';

describe('tree benchmark detect changes perf', () => {
  const ctx = useWebDriver({enablePerfLogging: true});

  it('should work for detectChanges', async () => {
    await runTreeBenchmark({
      driver: ctx.driver,
      baseUrl: ctx.baseUrl,
      id: 'detectChanges',
      work: async () => {
        await ctx.driver.findElement(By.css('#detectChanges')).click();
      },
      setup: async () => {
        await ctx.driver.findElement(By.css('#destroyDom')).click();
      },
    });
  });
});
