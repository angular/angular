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

// Used to benchmark performance when insertion tree is not dirty.
const InsertionNotDirtyWorker: Worker = {
  id: 'insertionNotDirty',
  prepare: async (driver) => {
    await driver.findElement(By.css('#destroyDom')).click();
    await driver.findElement(By.css('#createDom')).click();
  },
  work: async (driver) => {
    await driver.findElement(By.css('#detectChanges')).click();
  },
};

// Used to benchmark performance when both declaration and insertion trees are dirty.
const AllComponentsDirtyWorker: Worker = {
  id: 'allComponentsDirty',
  prepare: async (driver) => {
    await driver.findElement(By.css('#destroyDom')).click();
    await driver.findElement(By.css('#createDom')).click();
    await driver.findElement(By.css('#markInsertionComponentForCheck')).click();
  },
  work: async (driver) => {
    await driver.findElement(By.css('#detectChanges')).click();
  },
};

// In order to make sure that we don't change the ids of the benchmarks, we need to
// determine the current test package name from the Bazel target. This is necessary
// because previous to the Bazel conversion, the benchmark test ids contained the test
// name. We determine the name of the Bazel package where this test runs from the current test
// target. The Bazel target
// looks like: "//modules/benchmarks/src/change_detection/{pkg_name}:{target_name}".
const testPackageName = process.env['JS_BINARY__TARGET']!.split(':')[0].split('/').pop();

describe('change detection benchmark perf', () => {
  const ctx = useWebDriver({enablePerfLogging: true});

  afterEach(async () => {
    await verifyNoBrowserErrors(ctx.driver);
  });

  [InsertionNotDirtyWorker, AllComponentsDirtyWorker].forEach((worker) => {
    describe(worker.id, () => {
      it(`should run benchmark for ${testPackageName}`, async () => {
        const {driver, baseUrl} = ctx;
        await runChangeDetectionBenchmark({
          driver,
          baseUrl,
          id: `change_detection.${testPackageName}.${worker.id}`,
          url: '/',
          ignoreBrowserSynchronization: true,
          worker: worker,
        });
      });
    });
  });
});

function runChangeDetectionBenchmark(config: {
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
    params: [{name: 'viewCount', value: 10}],
    prepare: config.worker.prepare ? () => config.worker.prepare!(config.driver) : undefined,
    work: () => config.worker.work(config.driver),
  });
}
