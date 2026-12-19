/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {By, type WebDriver} from 'selenium-webdriver';
import {runBenchmark, useWebDriver, verifyNoBrowserErrors} from '../../../utilities/index.js';

interface Worker {
  id: string;
  prepare?(driver: WebDriver): Promise<void>;
  work(driver: WebDriver): Promise<void>;
}

const CreateAndDestroyWorker: Worker = {
  id: 'createDestroy',
  work: async (driver) => {
    await driver.findElement(By.css('#createDom')).click();
    await driver.findElement(By.css('#destroyDom')).click();
  },
};

describe('largeform benchmark spec', () => {
  const ctx = useWebDriver({enablePerfLogging: true});

  afterEach(async () => {
    await verifyNoBrowserErrors(ctx.driver);
  });

  [CreateAndDestroyWorker].forEach((worker) => {
    describe(worker.id, () => {
      it('should run for ng2', async () => {
        await runLargeFormBenchmark({
          driver: ctx.driver,
          baseUrl: ctx.baseUrl,
          url: '/',
          id: `largeform.ng2.${worker.id}`,
          worker: worker,
        });
      });
    });
  });

  function runLargeFormBenchmark(config: {
    driver: WebDriver;
    baseUrl: string;
    id: string;
    url: string;
    ignoreBrowserSynchronization?: boolean;
    worker: Worker;
  }) {
    return runBenchmark({
      driver: config.driver,
      baseUrl: config.baseUrl,
      id: config.id,
      url: config.url,
      params: [{name: 'copies', value: 8}],
      ignoreBrowserSynchronization: config.ignoreBrowserSynchronization,
      prepare: config.worker.prepare ? () => config.worker.prepare!(config.driver) : undefined,
      work: () => config.worker.work(config.driver),
    });
  }
});
