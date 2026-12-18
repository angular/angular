/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

export class MeasureValues {
  constructor(
    public runIndex: number,
    public timeStamp: Date,
    public values: {[key: string]: any},
  ) {}

  toJson(): {
    timeStamp: string;
    runIndex: number;
    values: {
      [key: string]: any;
    };
  } {
    return {
      'timeStamp': this.timeStamp.toJSON(),
      'runIndex': this.runIndex,
      'values': this.values,
    };
  }
}
