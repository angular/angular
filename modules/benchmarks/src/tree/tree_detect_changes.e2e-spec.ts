/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {By} from 'selenium-webdriver';
import {useWebDriver} from '../../../utilities/index.js';

import {openTreeBenchmark} from './test_utils.js';

describe('tree benchmark detect changes', () => {
  const ctx = useWebDriver();

  it('should work for detectChanges', async () => {
    await openTreeBenchmark(ctx.driver, ctx.baseUrl);
    await ctx.driver.findElement(By.css('#detectChanges')).click();
    expect(await ctx.driver.findElement(By.css('#numberOfChecks')).getText()).toContain('10');
  });
});
