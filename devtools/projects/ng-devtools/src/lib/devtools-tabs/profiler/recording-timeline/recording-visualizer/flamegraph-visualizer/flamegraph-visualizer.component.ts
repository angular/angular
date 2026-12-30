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
import {NgxFlamegraphModule, FlamegraphColor, RawData} from 'ngx-flamegraph';
import {ProfilerFrame} from '../../../../../../../../protocol';

import {ThemeService} from '../../../../../application-services/theme_service';
import {
  FlamegraphFormatter,
  FlamegraphNode,
  ROOT_LEVEL_ELEMENT_LABEL,
} from '../../record-formatter/flamegraph-formatter/flamegraph-formatter';

import {findElementContext, formatDirectiveProfile} from '../profile-formatter/profile-formatter';
import {SelectedDirective, SelectedEntry} from '../recording-visualizer-types';

@Component({
  selector: 'ng-flamegraph-visualizer',
  templateUrl: './flamegraph-visualizer.component.html',
  styleUrls: ['./flamegraph-visualizer.component.scss'],
  imports: [NgxFlamegraphModule],
})
export class FlamegraphVisualizerComponent {
  public themeService: ThemeService = inject(ThemeService);
  readonly profilerBars: Signal<FlamegraphNode[]> = computed(() => {
    return [
      this.formatter.formatFrame(
        this.frame(),
        this.changeDetection(),
        this.themeService.currentTheme(),
      ),
    ];
  });
  view: [number, number] = [235, 200];

  private readonly formatter = new FlamegraphFormatter();
  readonly colors: Signal<FlamegraphColor> = computed<FlamegraphColor>(() => {
    // Represent `dynamic-blue-02` and `dynamic-orange-01`
    return this.themeService.currentTheme() === 'dark'
      ? {
          red: [75, 255],
          green: [162, 150],
          blue: [255, 73],
        }
      : {
          red: [19, 236],
          green: [113, 118],
          blue: [234, 33],
        };
  });

  readonly nodeSelect: OutputEmitterRef<SelectedEntry> = output<SelectedEntry>();

  readonly frame: InputSignal<ProfilerFrame> = input.required<ProfilerFrame>();

  readonly changeDetection: InputSignal<boolean> = input.required<boolean>();

  selectFrame(frame: RawData): void {
    if (frame.label === ROOT_LEVEL_ELEMENT_LABEL) {
      return;
    }

    const flameGraphNode = frame as FlamegraphNode;
    const directiveData = this.formatEntryData(flameGraphNode);
    const context = findElementContext(this.frame().directives, flameGraphNode.original);

    this.nodeSelect.emit({
      entry: flameGraphNode,
      selectedDirectives: directiveData,
      position: context?.position,
      parentHierarchy: context?.parentHierarchy,
    });
  }

  formatEntryData(flameGraphNode: FlamegraphNode): SelectedDirective[] {
    return formatDirectiveProfile(flameGraphNode.original.directives);
  }
}
