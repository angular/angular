/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, input, InputSignal, output, OutputEmitterRef} from '@angular/core';
import {MatIcon} from '@angular/material/icon';
import {ButtonComponent} from '../../../shared/button/button.component';
import {AngieComponent} from '../../../shared/angie/angie.component';

@Component({
  selector: 'ng-signal-viz-pane-wrapper',
  templateUrl: 'signal-viz-pane-wrapper.component.html',
  styleUrl: 'signal-viz-pane-wrapper.component.scss',
  imports: [MatIcon, ButtonComponent, AngieComponent],
  host: {
    '[class.expanded]': 'expanded()',
  },
})
export class SignalVizPaneWrapperComponent {
  protected readonly title: InputSignal<string | undefined> = input<string>();
  protected readonly expanded: InputSignal<boolean> = input<boolean>(false);
  protected readonly empty: InputSignal<boolean> = input<boolean>(false);
  protected readonly close: OutputEmitterRef<void> = output<void>();
  protected readonly expand: OutputEmitterRef<boolean> = output<boolean>();
}
