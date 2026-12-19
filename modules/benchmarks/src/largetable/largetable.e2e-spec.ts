/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {By} from 'selenium-webdriver';
import {openBrowser, useWebDriver, verifyNoBrowserErrors} from '../../../utilities/index.js';

describe('largetable benchmark', () => {
  const ctx = useWebDriver();

  afterEach(async () => {
    await verifyNoBrowserErrors(ctx.driver);
  });

  it(`should render the table`, async () => {
    await openBrowser(ctx.driver, ctx.baseUrl, {
      url: '',
      ignoreBrowserSynchronization: true,
      params: [
        {name: 'cols', value: 5},
        {name: 'rows', value: 5},
      ],
    });
    await ctx.driver.findElement(By.css('#createDom')).click();
    expect(await ctx.driver.findElement(By.css('#root')).getText()).toContain('0/0');
    await ctx.driver.findElement(By.css('#createDom')).click();
    expect(await ctx.driver.findElement(By.css('#root')).getText()).toContain('A/A');
    await ctx.driver.findElement(By.css('#destroyDom')).click();
    expect(await ctx.driver.findElement(By.css('#root')).getText()).toEqual('');
  });
});
