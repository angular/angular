/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

let isNgDevtoolsDevMode: boolean = false;

export const LOG_MSG_PREFIX = '[Angular DevTools]';
export const DEBUG_LOG_MSG_PREFIX = '[Angular DevTools DEV]';

type LogType = 'log' | 'warn' | 'debug' | 'info' | 'error';

export function setupLogging(devtoolsDevMode: boolean): void {
  isNgDevtoolsDevMode = devtoolsDevMode;
}

function logInternal(logType: LogType, prefix: string, logMsg: boolean, ...data: any[]) {
  if (logMsg) {
    console[logType](prefix, ...data);
  }
}

const debugLogInternal = (logType: LogType, ...data: any[]) =>
  logInternal(logType, DEBUG_LOG_MSG_PREFIX, isNgDevtoolsDevMode, ...data);

const userLogInternal = (logType: LogType, ...data: any[]) =>
  logInternal(logType, LOG_MSG_PREFIX, true, ...data);

export interface LogFn {
  (...data: any[]): void;
  warn: (...data: any[]) => void;
  debug: (...data: any[]) => void;
  info: (...data: any[]) => void;
  error: (...data: any[]) => void;
  log: (...data: any[]) => void;
}

/**
 * Log Angular DevTools dev-only messages.
 * Use `log` for user-facing messages.
 */
export const debugLog: LogFn = Object.assign(
  (...data: any[]): void => {
    debugLogInternal('log', ...data);
  },
  {
    warn: (...data: any[]) => debugLogInternal('warn', ...data),
    debug: (...data: any[]) => debugLogInternal('debug', ...data),
    info: (...data: any[]) => debugLogInternal('info', ...data),
    error: (...data: any[]) => debugLogInternal('error', ...data),
    // For compatibility purposes
    log: (...data: any[]) => debugLogInternal('log', ...data),
  },
);

/**
 * Log Angular DevTools user-facing messages.
 * Use `debugLog` for dev-only messages.
 */
export const log: LogFn = Object.assign(
  (...data: any[]): void => {
    userLogInternal('log', ...data);
  },
  {
    warn: (...data: any[]) => userLogInternal('warn', ...data),
    debug: (...data: any[]) => userLogInternal('debug', ...data),
    info: (...data: any[]) => userLogInternal('info', ...data),
    error: (...data: any[]) => userLogInternal('error', ...data),
    // For compatibility purposes
    log: (...data: any[]) => userLogInternal('log', ...data),
  },
);
