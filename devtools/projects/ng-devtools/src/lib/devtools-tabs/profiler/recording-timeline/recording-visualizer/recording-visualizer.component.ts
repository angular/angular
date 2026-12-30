/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, computed, inject, input, InputSignal, linkedSignal, Signal} from '@angular/core';
import {DecimalPipe} from '@angular/common';
import {MatIcon} from '@angular/material/icon';
import {MatTooltip} from '@angular/material/tooltip';

import {ElementPosition, LifecycleProfile, ProfilerFrame} from '../../../../../../../protocol';

import {ApplicationOperations} from '../../../../application-operations';
import {FrameManager} from '../../../../application-services/frame_manager';
import {VisualizationMode} from '../shared/visualization-mode';
import {
  ParentHierarchyItem,
  ProfilerSourceTarget,
  SelectedDirective,
  SelectedEntry,
} from './recording-visualizer-types';

import {ExecutionDetailsComponent} from './execution-details/execution-details.component';
import {BargraphVisualizerComponent} from './bargraph-visualizer/bargraph-visualizer.component';
import {TreeMapVisualizerComponent} from './tree-map-visualizer/tree-map-visualizer.component';
import {FlamegraphVisualizerComponent} from './flamegraph-visualizer/flamegraph-visualizer.component';
import {SplitComponent} from '../../../../shared/split/split.component';
import {SplitAreaDirective} from '../../../../shared/split/splitArea.directive';
import {ButtonComponent} from '../../../../shared/button/button.component';
import {BargraphNode} from '../record-formatter/bargraph-formatter';
import {FlamegraphNode} from '../record-formatter/flamegraph-formatter';
import {getElementPrimaryDirectiveName} from './profile-formatter/profile-formatter';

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
    MatTooltip,
  ],
})
export class RecordingVisualizerComponent {
  readonly visualizationMode: InputSignal<VisualizationMode> = input.required<VisualizationMode>();
  readonly frame: InputSignal<ProfilerFrame> = input.required<ProfilerFrame>();
  readonly changeDetection: InputSignal<boolean> = input.required<boolean>();
  readonly isImported: InputSignal<boolean> = input<boolean>(false);

  private readonly appOperations: ApplicationOperations | null = inject(ApplicationOperations, {
    optional: true,
  });
  private readonly frameManager: FrameManager | null = inject(FrameManager, {optional: true});

  readonly cmpVisualizationModes: typeof VisualizationMode = VisualizationMode;

  protected readonly canViewSource: Signal<boolean> = computed(
    () =>
      !this.isImported() &&
      this.appOperations !== null &&
      (this.frameManager?.selectedFrame() ?? null) !== null,
  );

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
  readonly parentHierarchy: Signal<ParentHierarchyItem[]> = computed(
    () => this.selectedNode()?.parentHierarchy ?? [],
  );
  protected readonly selectedPosition: Signal<ElementPosition | undefined> = computed(
    () => this.selectedNode()?.position,
  );
  protected readonly primaryDirectiveName: Signal<string | null> = computed(() => {
    const entry = this.selectedEntry();
    if (!entry) {
      return null;
    }
    const matchingDirective = entry.original.directives.find((d) => d.name === entry.label);
    return matchingDirective?.name ?? getElementPrimaryDirectiveName(entry.original);
  });

  selectNode(selected: SelectedEntry | null): void {
    this.selectedNode.set(selected);
  }

  protected viewSource(
    directiveName: string,
    position?: ElementPosition,
    lifecycleHook?: keyof LifecycleProfile,
  ): void {
    const frame = this.frameManager?.selectedFrame();
    if (!frame || !this.appOperations) {
      return;
    }
    this.appOperations.viewSourceFromProfiler(directiveName, frame, position, lifecycleHook);
  }

  protected viewDirectiveSource(target: ProfilerSourceTarget): void {
    this.viewSource(target.directive, this.selectedPosition(), target.lifecycleHook);
  }
}
