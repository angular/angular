/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, EnvironmentInjector, ɵComponentDef, ɵComponentType} from '@angular/core';
import {TestBed} from '@angular/core/testing';

describe('g3 mode', () => {
  it('should apply g3-only and 3p-only markers in core and spec files', () => {
    let mode = 'unknown';
    // g3-only mode = 'g3';
    mode = '3p'; // 3p-only

    expect(mode).toBe('g3');

    // In g3 mode, @Component defaults to ChangeDetectionStrategy.OnPush
    // (see packages/core/src/metadata/directives.ts).
    @Component({
      template: '',
    })
    class DefaultOnPushCmp {}

    const def = (DefaultOnPushCmp as ɵComponentType<DefaultOnPushCmp>)
      .ɵcmp as ɵComponentDef<DefaultOnPushCmp>;
    expect(def.onPush).toBe(true);
  });

  it('should strip 3p-only APIs from EnvironmentInjector', () => {
    const envInjector = TestBed.inject(EnvironmentInjector);
    expect('runInContext' in envInjector).toBe(false);
  });
});
