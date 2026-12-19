/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {By} from 'selenium-webdriver';
import {openBrowser, useWebDriver, verifyNoBrowserErrors} from '../../../utilities/index.js';

describe('largeform benchmark', () => {
  const ctx = useWebDriver();

  afterEach(async () => {
    await verifyNoBrowserErrors(ctx.driver);
  });

  it('should work for ng2', async () => {
    await openBrowser(ctx.driver, ctx.baseUrl, {
      url: '/',
      params: [{name: 'copies', value: 1}],
      ignoreBrowserSynchronization: true,
    });
    await ctx.driver.findElement(By.css('#createDom')).click();
    const inputs = await ctx.driver.findElements(By.css('input[name=value0]'));
    expect(await inputs[0].getAttribute('value')).toBe('someValue0');
    await ctx.driver.findElement(By.css('#destroyDom')).click();
    expect((await ctx.driver.findElements(By.css('input[name=value0]'))).length).toBe(0);
  });
});
