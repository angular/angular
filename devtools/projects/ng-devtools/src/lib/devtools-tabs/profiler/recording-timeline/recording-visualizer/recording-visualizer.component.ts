/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, computed, input, InputSignal, linkedSignal, Signal} from '@angular/core';
import {DecimalPipe} from '@angular/common';
import {MatIcon} from '@angular/material/icon';

import {ProfilerFrame} from '../../../../../../../protocol';

import {VisualizationMode} from '../shared/visualization-mode';
import {SelectedDirective, SelectedEntry} from './recording-visualizer-types';

import {ExecutionDetailsComponent} from './execution-details/execution-details.component';
import {BargraphVisualizerComponent} from './bargraph-visualizer/bargraph-visualizer.component';
import {TreeMapVisualizerComponent} from './tree-map-visualizer/tree-map-visualizer.component';
import {FlamegraphVisualizerComponent} from './flamegraph-visualizer/flamegraph-visualizer.component';
import {SplitComponent} from '../../../../shared/split/split.component';
import {SplitAreaDirective} from '../../../../shared/split/splitArea.directive';
import {ButtonComponent} from '../../../../shared/button/button.component';
import {BargraphNode} from '../record-formatter/bargraph-formatter';
import {FlamegraphNode} from '../record-formatter/flamegraph-formatter';

@Component({
  selector: 'ng-recording-visualizer',
  templateUrl: './recording-visualizer.component.html',
  styleUrls: ['./recording-visualizer.component.scss'],
  imports: [
    SplitComponent,
    SplitAreaDirective,
    FlamegraphVisualizerComponent,
    TreeMapVisualizerComponent,
    BargraphVisualizerComponent,
    ExecutionDetailsComponent,
    DecimalPipe,
    ButtonComponent,
    MatIcon,
  ],
})
export class RecordingVisualizerComponent {
  readonly visualizationMode: InputSignal<VisualizationMode> = input.required<VisualizationMode>();
  readonly frame: InputSignal<ProfilerFrame> = input.required<ProfilerFrame>();
  readonly changeDetection: InputSignal<boolean> = input.required<boolean>();

  readonly cmpVisualizationModes: typeof VisualizationMode = VisualizationMode;

  // We use this technique in order to:
  // - Close the details (i.e. unset the selected node) when the frame is changed
  // - Close the details when the visualization mode is changed
  private readonly selectedNodeCleanUpDeps = computed(
    // We don't care about the output format as long as
    // the value is different when a dependency changes
    // (i.e. it acts as a hash).
    // NOTE: It's safe to stringify the frames since they
    // are valid JSON objects that are also exported as part
    // of the profiler results report.
    () => JSON.stringify(this.frame()) + this.visualizationMode(),
  );
  private readonly selectedNode = linkedSignal<string, SelectedEntry | null>({
    source: this.selectedNodeCleanUpDeps,
    computation: () => null,
  });

  readonly selectedEntry: Signal<BargraphNode | FlamegraphNode | null> = computed(
    () => this.selectedNode()?.entry ?? null,
  );
  readonly selectedDirectives: Signal<SelectedDirective[]> = computed(
    () => this.selectedNode()?.selectedDirectives ?? [],
  );
  readonly parentHierarchy: Signal<
    {
      name: string;
    }[]
  > = computed(() => this.selectedNode()?.parentHierarchy ?? []);

  selectNode(selected: SelectedEntry | null): void {
    this.selectedNode.set(selected);
  }
}
