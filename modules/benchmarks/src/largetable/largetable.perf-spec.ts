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

const CreateOnlyWorker: Worker = {
  id: 'createOnly',
  prepare: async (driver) => {
    await driver.findElement(By.css('#destroyDom')).click();
  },
  work: async (driver) => {
    await driver.findElement(By.css('#createDom')).click();
  },
};

const CreateAndDestroyWorker: Worker = {
  id: 'createDestroy',
  work: async (driver) => {
    await driver.findElement(By.css('#createDom')).click();
    await driver.findElement(By.css('#destroyDom')).click();
  },
};

const UpdateWorker: Worker = {
  id: 'update',
  work: async (driver) => {
    await driver.findElement(By.css('#createDom')).click();
  },
};

// In order to make sure that we don't change the ids of the benchmarks, we need to
// determine the current test package name from the Bazel target. This is necessary
// because previous to the Bazel conversion, the benchmark test ids contained the test
// name. e.g. "largeTable.ng2_switch.createDestroy". We determine the name of the
// Bazel package where this test runs from the current test target. The Bazel target
// looks like: "//modules/benchmarks/src/largetable/{pkg_name}:{target_name}".
const testPackageName = process.env['JS_BINARY__TARGET']!.split(':')[1].split('/').pop();

describe('largetable benchmark perf', () => {
  const ctx = useWebDriver({enablePerfLogging: true});

  afterEach(async () => {
    await verifyNoBrowserErrors(ctx.driver);
  });

  [CreateOnlyWorker, CreateAndDestroyWorker, UpdateWorker].forEach((worker) => {
    describe(worker.id, () => {
      it(`should run benchmark for ${testPackageName}`, async () => {
        await runTableBenchmark({
          driver: ctx.driver,
          baseUrl: ctx.baseUrl,
          id: `largeTable.${testPackageName}.${worker.id}`,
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
    params: [
      {name: 'cols', value: 40},
      {name: 'rows', value: 200},
    ],
    prepare: config.worker.prepare ? () => config.worker.prepare!(config.driver) : undefined,
    work: () => config.worker.work(config.driver),
  });
}
