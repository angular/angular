/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {By} from 'selenium-webdriver';
import {openBrowser, useWebDriver, verifyNoBrowserErrors} from '../../../utilities/index.js';

describe('change detection benchmark', () => {
  const ctx = useWebDriver();

  afterEach(async () => {
    await verifyNoBrowserErrors(ctx.driver);
  });

  it(`should render and update`, async () => {
    const {driver, baseUrl} = ctx;
    await openBrowser(driver, baseUrl, {
      url: '',
      ignoreBrowserSynchronization: true,
      params: [{name: 'viewCount', value: 1}],
    });
    await driver.findElement(By.css('#destroyDom')).click();
    expect(await driver.findElement(By.css('#root')).getText()).toEqual('');
    await driver.findElement(By.css('#createDom')).click();
    expect(await driver.findElement(By.css('#root')).getText()).toContain('1');

    await driver.findElement(By.css('#markInsertionComponentForCheck')).click();
    await driver.findElement(By.css('#detectChanges')).click();
    // Ivy currently refreshes at *both* declaration and insertion while VE only refreshes at
    // insertion. Simply assert that the view was updated at least once since the first update.
    expect(Number(await driver.findElement(By.css('#root')).getText())).toBeGreaterThan(1);

    // The button click causes change detection to trigger at the root
    await driver.findElement(By.css('#destroyDom')).click();
    expect(await driver.findElement(By.css('#root')).getText()).toEqual('');
  });
});
