/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {InjectionToken, StaticProvider} from '@angular/core';
import * as fs from 'fs';

export class Options {
  static SAMPLE_ID: InjectionToken<unknown> = new InjectionToken('Options.sampleId');
  static DEFAULT_DESCRIPTION: InjectionToken<unknown> = new InjectionToken(
    'Options.defaultDescription',
  );
  static SAMPLE_DESCRIPTION: InjectionToken<unknown> = new InjectionToken(
    'Options.sampleDescription',
  );
  static FORCE_GC: InjectionToken<unknown> = new InjectionToken('Options.forceGc');
  static NO_PREPARE = () => true;
  static PREPARE: InjectionToken<unknown> = new InjectionToken('Options.prepare');
  static EXECUTE: InjectionToken<unknown> = new InjectionToken('Options.execute');
  static CAPABILITIES: InjectionToken<unknown> = new InjectionToken('Options.capabilities');
  static USER_AGENT: InjectionToken<unknown> = new InjectionToken('Options.userAgent');
  static MICRO_METRICS: InjectionToken<unknown> = new InjectionToken('Options.microMetrics');
  static USER_METRICS: InjectionToken<unknown> = new InjectionToken('Options.userMetrics');
  static NOW: InjectionToken<unknown> = new InjectionToken('Options.now');
  static WRITE_FILE: InjectionToken<unknown> = new InjectionToken('Options.writeFile');
  static RECEIVED_DATA: InjectionToken<unknown> = new InjectionToken('Options.receivedData');
  static REQUEST_COUNT: InjectionToken<unknown> = new InjectionToken('Options.requestCount');
  static CAPTURE_FRAMES: InjectionToken<unknown> = new InjectionToken('Options.frameCapture');
  static RAW_PERFLOG_PATH: InjectionToken<unknown> = new InjectionToken('Options.rawPerflogPath');
  static DEFAULT_PROVIDERS: StaticProvider[] = [
    {provide: Options.DEFAULT_DESCRIPTION, useValue: {}},
    {provide: Options.SAMPLE_DESCRIPTION, useValue: {}},
    {provide: Options.FORCE_GC, useValue: false},
    {provide: Options.PREPARE, useValue: Options.NO_PREPARE},
    {provide: Options.MICRO_METRICS, useValue: {}},
    {provide: Options.USER_METRICS, useValue: {}},
    {provide: Options.NOW, useValue: (): Date => new Date()},
    {provide: Options.RECEIVED_DATA, useValue: false},
    {provide: Options.REQUEST_COUNT, useValue: false},
    {provide: Options.CAPTURE_FRAMES, useValue: false},
    {provide: Options.WRITE_FILE, useValue: writeFile},
    {provide: Options.RAW_PERFLOG_PATH, useValue: null},
  ];
}

function writeFile(filename: string, content: string): Promise<any> {
  return new Promise<void>(function (resolve, reject) {
    fs.writeFile(filename, content, (error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
}
