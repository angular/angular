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

describe('tree benchmark', () => {
  const ctx = useWebDriver();

  it('should work for createDestroy', async () => {
    await openTreeBenchmark(ctx.driver, ctx.baseUrl);
    await ctx.driver.findElement(By.css('#createDom')).click();
    expect(await ctx.driver.findElement(By.css('#root')).getText()).toContain('1');
    await ctx.driver.findElement(By.css('#destroyDom')).click();
    expect(await ctx.driver.findElement(By.css('#root')).getText()).toEqual('');
  });

  it('should work for update', async () => {
    await openTreeBenchmark(ctx.driver, ctx.baseUrl);
    await ctx.driver.findElement(By.css('#createDom')).click();
    await ctx.driver.findElement(By.css('#createDom')).click();
    expect(await ctx.driver.findElement(By.css('#root')).getText()).toContain('A');
  });
});
