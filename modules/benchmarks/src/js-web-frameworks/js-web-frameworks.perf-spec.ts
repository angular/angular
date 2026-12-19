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

const Create1KWorker: Worker = {
  id: 'create1K',
  prepare: async (driver) => {
    await driver.findElement(By.css('#deleteAll')).click();
  },
  work: async (driver) => {
    await driver.findElement(By.css('#create1KRows')).click();
  },
};

const Delete1KWorker: Worker = {
  id: 'delete1K',
  prepare: async (driver) => {
    await driver.findElement(By.css('#create1KRows')).click();
  },
  work: async (driver) => {
    await driver.findElement(By.css('#deleteAll')).click();
  },
};

const SelectWorker: Worker = {
  id: 'select',
  prepare: async (driver) => {
    await driver.findElement(By.css('#create1KRows')).click();
  },
  work: async (driver) => {
    await driver.findElement(By.css('tbody>tr:nth-of-type(2)>td:nth-of-type(2)>a')).click();
  },
};

const UpdateWorker: Worker = {
  id: 'update',
  prepare: async (driver) => {
    await driver.findElement(By.css('#create1KRows')).click();
  },
  work: async (driver) => {
    await driver.findElement(By.css('#update')).click();
  },
};

const SwapWorker: Worker = {
  id: 'swap',
  prepare: async (driver) => {
    await driver.findElement(By.css('#create1KRows')).click();
  },
  work: async (driver) => {
    await driver.findElement(By.css('#swap')).click();
  },
};

// In order to make sure that we don't change the ids of the benchmarks, we need to
// determine the current test package name from the Bazel target. This is necessary
// because previous to the Bazel conversion, the benchmark test ids contained the test
// name. e.g. "largeTable.ng2_switch.createDestroy". We determine the name of the
// Bazel package where this test runs from the current test target. The Bazel target
// looks like: "//modules/benchmarks/src/largetable/{pkg_name}:{target_name}".
const testPackageName = process.env['JS_BINARY__TARGET']!.split(':')[0].split('/').pop();

describe('js-web-frameworks benchmark perf', () => {
  const ctx = useWebDriver({enablePerfLogging: true});

  afterEach(async () => {
    await verifyNoBrowserErrors(ctx.driver);
  });

  [Create1KWorker, Delete1KWorker, UpdateWorker, SelectWorker, SwapWorker].forEach((worker) => {
    describe(worker.id, () => {
      it(`should run benchmark for ${testPackageName}`, async () => {
        await runTableBenchmark({
          driver: ctx.driver,
          baseUrl: ctx.baseUrl,
          id: `js-web-frameworks.${testPackageName}.${worker.id}`,
          url: '/',
          ignoreBrowserSynchronization: true,
          worker: worker,
        });
      });
    });
  });
});

function runTableBenchmark(config: {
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
    ignoreBrowserSynchronization: config.ignoreBrowserSynchronization,
    params: [],
    prepare: config.worker.prepare ? () => config.worker.prepare!(config.driver) : undefined,
    work: () => config.worker.work(config.driver),
  });
}
