/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {By} from 'selenium-webdriver';
import {useWebDriver} from '../../../utilities/index.js';
import {runTreeBenchmark} from './test_utils.js';

describe('tree benchmark perf', () => {
  const ctx = useWebDriver({enablePerfLogging: true});

  it('should work for createOnly', async () => {
    await runTreeBenchmark({
      driver: ctx.driver,
      baseUrl: ctx.baseUrl,
      // This cannot be called "createOnly" because the actual destroy benchmark
      // has the "createOnly" id already. See: https://github.com/angular/angular/pull/21503
      id: 'createOnlyForReal',
      prepare: async () => {
        await ctx.driver.findElement(By.css('#destroyDom')).click();
      },
      work: async () => {
        await ctx.driver.findElement(By.css('#createDom')).click();
      },
    });
  });

  it('should work for destroy', async () => {
    await runTreeBenchmark({
      driver: ctx.driver,
      baseUrl: ctx.baseUrl,
      // This is actually a benchmark for destroying the dom, but it has been accidentally
      // named "createOnly". See https://github.com/angular/angular/pull/21503.
      id: 'createOnly',
      prepare: async () => {
        await ctx.driver.findElement(By.css('#createDom')).click();
      },
      work: async () => {
        await ctx.driver.findElement(By.css('#destroyDom')).click();
      },
    });
  });

  it('should work for createDestroy', async () => {
    await runTreeBenchmark({
      driver: ctx.driver,
      baseUrl: ctx.baseUrl,
      id: 'createDestroy',
      work: async () => {
        await ctx.driver.findElement(By.css('#destroyDom')).click();
        await ctx.driver.findElement(By.css('#createDom')).click();
      },
    });
  });

  it('should work for update', async () => {
    await runTreeBenchmark({
      driver: ctx.driver,
      baseUrl: ctx.baseUrl,
      id: 'update',
      work: async () => {
        await ctx.driver.findElement(By.css('#createDom')).click();
      },
    });
  });
});
