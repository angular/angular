/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, input, InputSignal, output, OutputEmitterRef} from '@angular/core';
import {LifecycleProfile} from '../../../../../../../../protocol';
import {ProfilerSourceTarget, SelectedDirective} from '../recording-visualizer-types';

@Component({
  selector: 'ng-execution-details',
  templateUrl: './execution-details.component.html',
  styleUrls: ['./execution-details.component.scss'],
})
export class ExecutionDetailsComponent {
  readonly data: InputSignal<SelectedDirective[]> = input.required<SelectedDirective[]>();
  readonly canViewSource: InputSignal<boolean> = input<boolean>(false);
  readonly viewSource: OutputEmitterRef<ProfilerSourceTarget> = output<ProfilerSourceTarget>();

  protected onDirectiveClick(directive: string): void {
    this.viewSource.emit({directive});
  }

  protected onLifecycleHookClick(entry: SelectedDirective): void {
    this.viewSource.emit({
      directive: entry.directive,
      lifecycleHook: entry.method as keyof LifecycleProfile,
    });
  }
}
