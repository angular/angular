/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {By, type WebDriver} from 'selenium-webdriver';
import {
  openBrowser,
  runBenchmark,
  useWebDriver,
  verifyNoBrowserErrors,
} from '../../../utilities/index.js';

/** List of possible scenarios that should be tested.  */
const SCENARIOS = [
  {optionIndex: 0, id: 'no_styling_involved'},
  {optionIndex: 1, id: 'static_class'},
  {optionIndex: 2, id: 'static_class_with_interpolation'},
  {optionIndex: 3, id: 'class_binding'},
  {optionIndex: 4, id: 'static_class_and_class_binding'},
  {optionIndex: 5, id: 'static_class_and_ngclass_binding'},
  {optionIndex: 6, id: 'static_class_and_ngstyle_binding_and_style_binding'},
  {optionIndex: 7, id: 'static_style'},
  {optionIndex: 8, id: 'style_property_bindings'},
  {optionIndex: 9, id: 'static_style_and_property_binding'},
  {optionIndex: 10, id: 'ng_style_with_units'},
];

describe('styling benchmark spec', () => {
  const ctx = useWebDriver({enablePerfLogging: true});

  afterEach(async () => {
    await verifyNoBrowserErrors(ctx.driver);
  });

  it('should render and interact to update and detect changes', async () => {
    await openBrowser(ctx.driver, ctx.baseUrl, {url: '/', ignoreBrowserSynchronization: true});
    await create(ctx.driver);
    const items = await ctx.driver.findElements(By.css('styling-bindings button'));
    expect(items.length).toBe(2000);
    expect(await items[0].getAttribute('title')).toBe('bar');
    await update(ctx.driver);
    expect(await items[0].getAttribute('title')).toBe('baz');
  });

  it('should render and run noop change detection', async () => {
    await openBrowser(ctx.driver, ctx.baseUrl, {url: '/', ignoreBrowserSynchronization: true});
    await create(ctx.driver);
    const items = await ctx.driver.findElements(By.css('styling-bindings button'));
    expect(items.length).toBe(2000);
    expect(await items[0].getAttribute('title')).toBe('bar');
    await detectChanges(ctx.driver);
    expect(await items[0].getAttribute('title')).toBe('bar');
  });

  // Create benchmarks for each possible test scenario.
  SCENARIOS.forEach(({optionIndex, id}) => {
    describe(id, () => {
      it('should run create benchmark', async () => {
        await runStylingBenchmark(ctx.driver, ctx.baseUrl, `styling.${id}.create`, {
          work: () => create(ctx.driver),
          prepare: async () => {
            await selectScenario(ctx.driver, optionIndex);
            await destroy(ctx.driver);
          },
        });
      });

      it('should run update benchmark', async () => {
        await runStylingBenchmark(ctx.driver, ctx.baseUrl, `styling.${id}.update`, {
          work: () => update(ctx.driver),
          prepare: async () => {
            await selectScenario(ctx.driver, optionIndex);
            await create(ctx.driver);
          },
        });
      });

      it('should run detect changes benchmark', async () => {
        await runStylingBenchmark(ctx.driver, ctx.baseUrl, `styling.${id}.noop_cd`, {
          work: () => detectChanges(ctx.driver),
          prepare: async () => {
            await selectScenario(ctx.driver, optionIndex);
            await create(ctx.driver);
          },
        });
      });
    });
  });
});

async function selectScenario(driver: WebDriver, optionIndex: number) {
  // Switch to the current scenario by clicking the corresponding option.
  const options = await driver.findElements(By.tagName('option'));
  await options[optionIndex].click();
}

async function create(driver: WebDriver) {
  await driver.findElement(By.css('#create')).click();
}

async function destroy(driver: WebDriver) {
  await driver.findElement(By.css('#destroy')).click();
}

async function update(driver: WebDriver) {
  await driver.findElement(By.css('#update')).click();
}

async function detectChanges(driver: WebDriver) {
  await driver.findElement(By.css('#detect_changes')).click();
}

/**
 * Runs the styling benchmark with the given id and worker. The worker describes
 * the actions that should run for preparation and measurement.
 */
function runStylingBenchmark(
  driver: WebDriver,
  baseUrl: string,
  id: string,
  worker: {prepare: () => Promise<void>; work: () => Promise<void>},
) {
  return runBenchmark({
    driver,
    baseUrl,
    id,
    url: '/',
    params: [],
    ignoreBrowserSynchronization: true,
    prepare: worker.prepare,
    work: worker.work,
  });
}
