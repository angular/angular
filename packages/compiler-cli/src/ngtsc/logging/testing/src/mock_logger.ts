/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Logger, LogLevel} from '../..';

export class MockLogger implements Logger {
  constructor(public level: LogLevel = LogLevel.info) {}

  logs: {[P in Exclude<keyof Logger, 'level'>]: string[][]} = {
    debug: [],
    info: [],
    warn: [],
    error: [],
  };
  debug(...args: string[]): void {
    this.logs.debug.push(args);
  }
  info(...args: string[]): void {
    this.logs.info.push(args);
  }
  warn(...args: string[]): void {
    this.logs.warn.push(args);
  }
  error(...args: string[]): void {
    this.logs.error.push(args);
  }
}
