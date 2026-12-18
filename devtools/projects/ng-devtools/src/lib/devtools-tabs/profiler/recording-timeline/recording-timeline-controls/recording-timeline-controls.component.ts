/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, ElementRef, output, Signal, OutputEmitterRef, viewChild} from '@angular/core';
import {MatIcon} from '@angular/material/icon';
import {MatTooltip} from '@angular/material/tooltip';

import {ButtonComponent} from '../../../../shared/button/button.component';
import {createFilter, Filter} from './filter';

@Component({
  selector: 'ng-recording-timeline-controls',
  templateUrl: './recording-timeline-controls.component.html',
  styleUrls: ['./recording-timeline-controls.component.scss'],
  imports: [ButtonComponent, MatIcon, MatTooltip],
})
export class RecordingTimelineControlsComponent {
  protected readonly filterRef: Signal<ElementRef<any> | undefined> =
    viewChild<ElementRef>('filter');
  protected readonly exportProfile: OutputEmitterRef<void> = output<void>();
  protected readonly filter: OutputEmitterRef<Filter> = output<Filter>();

  onFilterInput(value: string): void {
    this.filter.emit(createFilter(value));
  }

  clearFilter(): void {
    const filterInput = this.filterRef()?.nativeElement;
    filterInput.value = '';
    this.onFilterInput('');
  }
}
