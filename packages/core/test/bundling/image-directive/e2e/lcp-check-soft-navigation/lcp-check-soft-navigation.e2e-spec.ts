/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import * as webdriver from 'selenium-webdriver';
import {collectBrowserLogs, createWebDriver, waitForBrowserLogs} from '../browser-logs-util';

describe('NgOptimizedImage directive (lcp-check-soft-navigation)', () => {
  let driver: webdriver.WebDriver;
  let baseUrl: string;

  beforeAll(async () => {
    ({driver, baseUrl} = await createWebDriver());
  });

  afterAll(async () => {
    await driver.quit();
  });

  it('should log a warning when `priority` is missing on a soft navigation LCP image', async () => {
    await driver.get(`${baseUrl}/e2e/lcp-check-soft-navigation`);
    const navLink = await driver.wait(
      webdriver.until.elementLocated(webdriver.By.id('navigate-to-soft-navigation-lcp')),
      10000,
    );
    await navLink.click();

    await driver.wait(
      async () => (await driver.getCurrentUrl()).includes('/e2e/lcp-check-soft-navigation-target'),
      10000,
    );
    const img = await driver.wait(
      webdriver.until.elementLocated(webdriver.By.id('soft-navigation-lcp')),
      10000,
    );
    const imageSrc = await img.getAttribute('src');
    expect(imageSrc.endsWith('logo-1500w.jpg')).toBe(true);

    const logs = await waitForBrowserLogs(driver, webdriver.logging.Level.SEVERE, 1, 10000, (l) =>
      /NG02955.*?logo-1500w\.jpg/.test(l.message),
    );
    expect(logs.length).toBeGreaterThanOrEqual(1);
  });

  it('should ignore a later interaction contentful paint that is not a soft navigation', async () => {
    await driver.get(`${baseUrl}/e2e/lcp-check-soft-navigation`);
    const navLink = await driver.wait(
      webdriver.until.elementLocated(webdriver.By.id('navigate-to-soft-navigation-lcp')),
      10000,
    );
    await navLink.click();

    await driver.wait(
      async () => (await driver.getCurrentUrl()).includes('/e2e/lcp-check-soft-navigation-target'),
      10000,
    );
    const softNavigationUrl = await driver.getCurrentUrl();

    // Confirm that this test established an active soft navigation.
    const softNavigationLogs = await waitForBrowserLogs(
      driver,
      webdriver.logging.Level.SEVERE,
      1,
      10000,
      (l) => /NG02955.*?logo-1500w\.jpg/.test(l.message),
    );
    expect(softNavigationLogs.length).toBeGreaterThanOrEqual(1);

    const renderBtn = await driver.wait(
      webdriver.until.elementLocated(webdriver.By.id('render-image-without-navigation')),
      10000,
    );
    await renderBtn.click();

    expect(await driver.getCurrentUrl()).toEqual(softNavigationUrl);
    const nonNavImg = await driver.wait(
      webdriver.until.elementLocated(webdriver.By.id('non-navigation-image')),
      10000,
    );
    const imageSrc = await nonNavImg.getAttribute('src');
    expect(imageSrc.endsWith('logo-500w.jpg')).toBe(true);

    // Allow time for any erroneous PerformanceObserver callback to fire.
    await new Promise((resolve) => setTimeout(resolve, 500));

    const logs = (await collectBrowserLogs(driver, webdriver.logging.Level.SEVERE)).filter(
      (log) => log.message.includes('NG02955') && log.message.includes('logo-500w.jpg'),
    );
    expect(logs).toEqual([]);
  });
});
