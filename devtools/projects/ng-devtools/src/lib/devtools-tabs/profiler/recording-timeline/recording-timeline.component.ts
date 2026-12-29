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
  effect,
  input,
  InputSignal,
  linkedSignal,
  output,
  Signal,
  OutputEmitterRef,
  signal,
  WritableSignal,
} from '@angular/core';
import {ProfilerFrame} from '../../../../../../protocol';
import {Observable} from 'rxjs';

import {Filter, noopFilter} from './recording-timeline-controls/filter';
import {mergeFrames} from './record-formatter/frame-merger';
import {VisualizationMode} from './shared/visualization-mode';

import {RecordingVisualizerComponent} from './recording-visualizer/recording-visualizer.component';
import {FrameSelectorComponent} from './frame-selector/frame-selector.component';
import {RecordingTimelineControlsComponent} from './recording-timeline-controls/recording-timeline-controls.component';
import {VisualizerControlsComponent} from './visualizer-controls/visualizer-controls.component';
import {calculateFrameRate} from './shared/calculate-frame-rate';
import {AngieComponent} from '../../../shared/angie/angie.component';

@Component({
  selector: 'ng-recording-timeline',
  templateUrl: './recording-timeline.component.html',
  styleUrls: ['./recording-timeline.component.scss'],
  imports: [
    RecordingTimelineControlsComponent,
    FrameSelectorComponent,
    RecordingVisualizerComponent,
    VisualizerControlsComponent,
    AngieComponent,
  ],
})
export class RecordingTimelineComponent {
  readonly stream: InputSignal<Observable<ProfilerFrame[]>> =
    input.required<Observable<ProfilerFrame[]>>();
  readonly isImported: InputSignal<boolean> = input<boolean>(false);
  readonly exportProfile: OutputEmitterRef<void> = output<void>();

  readonly visualizationMode: WritableSignal<VisualizationMode> = signal(
    VisualizationMode.BarGraph,
  );
  readonly changeDetection: WritableSignal<boolean> = signal(false);
  readonly selectFrames: WritableSignal<number[]> = signal<number[]>([]);
  readonly frame: Signal<ProfilerFrame | null> = computed(() => {
    const indexes = this.selectFrames();
    const data = this.frames();
    return mergeFrames(indexes.map((index) => data[index]).filter(Boolean));
  });

  private readonly filter = signal<Filter>(noopFilter);
  protected readonly visualizing: WritableSignal<boolean> = signal(false);

  // Ensure that `allFrames` is always cleaned if the stream changes.
  // This is a safe guard in case the component is not destroyed when a recording is cleared
  // (i.e. don't rely on the UI).
  private readonly allFrames = linkedSignal<Observable<ProfilerFrame[]>, ProfilerFrame[]>({
    source: this.stream,
    computation: () => [],
  });

  protected readonly frames: Signal<ProfilerFrame[]> = computed(() => {
    const filter = this.filter();
    return this.allFrames().filter((node) => filter(node));
  });

  readonly currentFrameRate: Signal<number> = computed(() =>
    calculateFrameRate(this.frame()?.duration ?? 0),
  );

  readonly hasFrames: Signal<boolean> = computed(() => this.allFrames().length > 0);

  constructor() {
    effect((cleanup) => {
      const data = this.stream();
      const subscription = data.subscribe({
        next: (frames: ProfilerFrame[]): void => {
          this.allFrames.update((all) => all.concat(frames));
        },
        complete: (): void => {
          this.visualizing.set(true);
        },
      });
      cleanup(() => subscription.unsubscribe());
    });
  }

  setFilter(filter: Filter): void {
    this.filter.set(filter);
  }
}
