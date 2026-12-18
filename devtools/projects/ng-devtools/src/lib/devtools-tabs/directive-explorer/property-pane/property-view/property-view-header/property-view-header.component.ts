/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  Component,
  computed,
  inject,
  input,
  InputSignal,
  output,
  Signal,
  OutputEmitterRef,
} from '@angular/core';
import {MatIcon} from '@angular/material/icon';
import {MatTooltip} from '@angular/material/tooltip';
import {MatToolbar} from '@angular/material/toolbar';
import {Platform} from '@angular/cdk/platform';
import {FrameManager} from '../../../../../application-services/frame_manager';
import {ButtonComponent} from '../../../../../shared/button/button.component';

@Component({
  selector: 'ng-property-view-header',
  templateUrl: './property-view-header.component.html',
  styleUrls: ['./property-view-header.component.scss'],
  imports: [MatToolbar, MatTooltip, MatIcon, ButtonComponent],
})
export class PropertyViewHeaderComponent {
  readonly directive: InputSignal<string> = input.required<string>();
  readonly filterOpened: InputSignal<boolean> = input.required<boolean>();
  readonly viewSource: OutputEmitterRef<void> = output<void>();
  readonly logInstance: OutputEmitterRef<void> = output<void>();
  readonly openFilter: OutputEmitterRef<boolean> = output<boolean>();

  private readonly frameManager = inject(FrameManager);
  private readonly platform = inject(Platform);

  readonly disableViewSourceButton: Signal<boolean> = computed(() => {
    const isTopLevelFrame = this.frameManager.topLevelFrameIsActive();
    const frameHasUniqueUrl = this.frameManager.activeFrameHasUniqueUrl();
    return (this.platform.FIREFOX && !isTopLevelFrame) || !frameHasUniqueUrl;
  });

  protected readonly viewSourceTooltip: Signal<
    | 'Inspecting source is not supported in Firefox when the inspected frame is not the top-level frame.'
    | 'Open Source'
  > = computed(() =>
    this.disableViewSourceButton()
      ? 'Inspecting source is not supported in Firefox when the inspected frame is not the top-level frame.'
      : 'Open Source',
  );

  handleViewSource(event: MouseEvent): void {
    event.stopPropagation();
    this.viewSource.emit();
  }

  handleLogInstance(event: MouseEvent): void {
    event.stopPropagation();
    this.logInstance.emit();
  }
}
