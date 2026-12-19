/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type {WebDriver} from 'selenium-webdriver';
import {openBrowser, runBenchmark} from '../../../utilities/index.js';

export function runTreeBenchmark({
  driver,
  baseUrl,
  id,
  prepare,
  setup,
  work,
}: {
  driver: WebDriver;
  baseUrl: string;
  id: string;
  prepare?(): Promise<void> | void;
  setup?(): Promise<void> | void;
  work(): Promise<void> | void;
}) {
  return runBenchmark({
    driver,
    baseUrl,
    id: id,
    url: '',
    ignoreBrowserSynchronization: true,
    params: [],
    work: work,
    prepare: prepare,
    setup: setup,
  });
}

export function openTreeBenchmark(driver: WebDriver, baseUrl: string) {
  return openBrowser(driver, baseUrl, {
    url: '',
    ignoreBrowserSynchronization: true,
    params: [{name: 'depth', value: 4}],
  });
}
