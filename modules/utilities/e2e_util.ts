/**
 * @license
 * Copyright Google LLC
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

/* tslint:disable:no-console  */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {Builder, logging, WebDriver} from 'selenium-webdriver';
import * as chrome from 'selenium-webdriver/chrome.js';

declare var expect: any;
declare const jasmine: any;
declare function beforeAll(action: () => Promise<void> | void): void;
declare function afterAll(action: () => Promise<void> | void): void;

if (typeof jasmine !== 'undefined') {
  jasmine.DEFAULT_TIMEOUT_INTERVAL = 120000;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function resolveRunfile(filePath: string): Promise<string> {
  if (await fileExists(filePath)) {
    return filePath;
  }
  const runfilesDir = process.env['JS_BINARY__RUNFILES'] ?? process.env['RUNFILES_DIR'];
  if (runfilesDir) {
    const candidates = [
      path.join(runfilesDir, filePath),
      path.join(runfilesDir, '_main', filePath),
      path.join(runfilesDir, filePath.replace(/^(\.\.\/)+/, '')),
      path.join(runfilesDir, '_main', filePath.replace(/^(\.\.\/)+/, '')),
    ];
    for (const c of candidates) {
      if (await fileExists(c)) {
        return c;
      }
    }
  }
  const manifestPath = process.env['RUNFILES_MANIFEST_FILE'];
  if (manifestPath && (await fileExists(manifestPath))) {
    const normalized = filePath.replace(/^(\.\.\/)+/, '');
    const manifest = await fs.readFile(manifestPath, 'utf8');
    for (const line of manifest.split('\n')) {
      const [key, value] = line.split(' ');
      if (key === normalized || key === `_main/${normalized}`) {
        return value;
      }
    }
  }
  return filePath;
}

export interface E2eContext {
  driver: WebDriver;
  baseUrl: string;
}

let serviceInitialized = false;

export async function createWebDriver(
  config: {enablePerfLogging?: boolean} = {},
): Promise<E2eContext> {
  const port = process.env['TEST_SERVER_PORT'] ?? '8080';
  const baseUrl = `http://localhost:${port}`;

  if (!serviceInitialized && process.env['CHROMEDRIVER']) {
    const chromeDriverPath = await resolveRunfile(process.env['CHROMEDRIVER']);
    const service = (
      new chrome.ServiceBuilder(chromeDriverPath) as chrome.ServiceBuilder & {build: () => void}
    ).build();
    chrome.setDefaultService(service);
    serviceInitialized = true;
  }

  const options = new chrome.Options();
  if (process.env['CHROME_HEADLESS_BIN']) {
    options.setChromeBinaryPath(await resolveRunfile(process.env['CHROME_HEADLESS_BIN']));
  }
  options.headless();
  options.addArguments('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');

  if (config.enablePerfLogging) {
    options.addArguments('--js-flags=--expose-gc');
    const loggingPrefs = new logging.Preferences();
    loggingPrefs.setLevel(logging.Type.PERFORMANCE, logging.Level.ALL);
    loggingPrefs.setLevel(logging.Type.BROWSER, logging.Level.ALL);
    options.setLoggingPrefs(loggingPrefs);
    options.setPerfLoggingPrefs({
      traceCategories:
        'v8,blink.console,disabled-by-default-devtools.timeline,devtools.timeline,blink.user_timing',
    } as any);
  }

  const builder = new Builder().forBrowser('chrome').setChromeOptions(options);
  const driver = await builder.build();
  return {driver, baseUrl};
}

/**
 * Registers Jasmine `beforeAll` and `afterAll` hooks to initialize and tear down
 * a WebDriver session for the enclosing `describe` block.
 */
export function useWebDriver(config: {enablePerfLogging?: boolean} = {}): E2eContext {
  let context: E2eContext | null = null;

  beforeAll(async () => {
    context = await createWebDriver(config);
  });

  afterAll(async () => {
    await context?.driver.quit();
    context = null;
  });

  return {
    get driver(): WebDriver {
      if (!context) {
        throw new Error(
          'WebDriver is not initialized. Call `useWebDriver()` inside a `describe` block and access `driver` inside a test or lifecycle hook.',
        );
      }
      return context.driver;
    },
    get baseUrl(): string {
      if (!context) {
        throw new Error(
          'WebDriver is not initialized. Call `useWebDriver()` inside a `describe` block and access `baseUrl` inside a test or lifecycle hook.',
        );
      }
      return context.baseUrl;
    },
  };
}

export async function openBrowser(
  driver: WebDriver,
  baseUrl: string,
  config: {
    url?: string;
    params?: {name: string; value: any}[];
    ignoreBrowserSynchronization?: boolean;
  },
): Promise<void> {
  const urlParams: string[] = [];
  if (config.params) {
    config.params.forEach((param) => urlParams.push(param.name + '=' + param.value));
  }
  const urlPath = config.url ?? '';
  const relative = urlPath.startsWith('/') ? urlPath : '/' + urlPath;
  const fullUrl = encodeURI(
    `${baseUrl}${relative}${urlParams.length ? '?' + urlParams.join('&') : ''}`,
  );
  await driver.get(fullUrl);
  if (config.ignoreBrowserSynchronization) {
    await driver.sleep(2000);
  }
}

export async function verifyNoBrowserErrors(driver: WebDriver): Promise<void> {
  await driver.executeScript('1+1');
  const browserLog = await driver.manage().logs().get('browser');
  const filteredLog = browserLog.filter((logEntry) => {
    if (logEntry.level.value >= logging.Level.INFO.value) {
      console.log('>> ' + logEntry.message);
    }
    return logEntry.level.value > logging.Level.WARNING.value;
  });
  expect(filteredLog).toEqual([]);
}
