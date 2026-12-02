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

const SwapFullContext: Worker = {
  id: 'swapFullContext',
  work: async (driver) => {
    await driver.findElement(By.css('#swapOutFull')).click();
  },
};

const ModifyContextProperty: Worker = {
  id: 'modifyContextProperty',
  work: async (driver) => {
    await driver.findElement(By.css('#modifyProperty')).click();
  },
};

const ModifyContextDeepProperty: Worker = {
  id: 'modifyContextDeepProperty',
  work: async (driver) => {
    await driver.findElement(By.css('#modifyDeepProperty')).click();
  },
};

const AddNewContextProperty: Worker = {
  id: 'addNewContextProperty',
  work: async (driver) => {
    await driver.findElement(By.css('#addNewProperty')).click();
  },
};

const scenarios = [
  SwapFullContext,
  ModifyContextProperty,
  ModifyContextDeepProperty,
  AddNewContextProperty,
];

describe('ng_template_outlet_context benchmark spec', () => {
  const ctx = useWebDriver({enablePerfLogging: true});

  afterEach(async () => {
    await verifyNoBrowserErrors(ctx.driver);
  });

  scenarios.forEach((worker) => {
    describe(worker.id, () => {
      it('should run for ng2', async () => {
        await runBenchmarkScenario({
          driver: ctx.driver,
          baseUrl: ctx.baseUrl,
          url: '/',
          id: `ngTemplateOutletContext.ng2.${worker.id}`,
          worker: worker,
        });
      });
    });
  });

  function runBenchmarkScenario(config: {
    driver: WebDriver;
    baseUrl: string;
    id: string;
    url: string;
    worker: Worker;
  }) {
    return runBenchmark({
      driver: config.driver,
      baseUrl: config.baseUrl,
      id: config.id,
      url: config.url,
      ignoreBrowserSynchronization: true,
      prepare: config.worker.prepare ? () => config.worker.prepare!(config.driver) : undefined,
      work: () => config.worker.work(config.driver),
    });
  }
});
