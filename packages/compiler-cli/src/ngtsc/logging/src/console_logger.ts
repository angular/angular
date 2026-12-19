/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import {Logger, LogLevel} from './logger';

const RESET = '\x1b[0m';
const RED = '\x1b[31m';
const YELLOW = '\x1b[33m';
const BLUE = '\x1b[36m';

export const DEBUG: '\u001B[36mDebug:\u001B[0m' = `${BLUE}Debug:${RESET}`;
export const WARN: '\u001B[33mWarning:\u001B[0m' = `${YELLOW}Warning:${RESET}`;
export const ERROR: '\u001B[31mError:\u001B[0m' = `${RED}Error:${RESET}`;

/**
 * A simple logger that outputs directly to the Console.
 *
 * The log messages can be filtered based on severity via the `logLevel`
 * constructor parameter.
 */
export class ConsoleLogger implements Logger {
  constructor(public level: LogLevel) {}
  debug(...args: string[]): void {
    if (this.level <= LogLevel.debug) console.debug(DEBUG, ...args);
  }
  info(...args: string[]): void {
    if (this.level <= LogLevel.info) console.info(...args);
  }
  warn(...args: string[]): void {
    if (this.level <= LogLevel.warn) console.warn(WARN, ...args);
  }
  error(...args: string[]): void {
    if (this.level <= LogLevel.error) console.error(ERROR, ...args);
  }
}
