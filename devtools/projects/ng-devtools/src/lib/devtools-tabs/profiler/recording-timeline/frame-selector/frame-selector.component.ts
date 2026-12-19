/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  CdkVirtualScrollViewport,
  CdkFixedSizeVirtualScroll,
  CdkVirtualForOf,
} from '@angular/cdk/scrolling';
import {
  afterRenderEffect,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  InputSignal,
  linkedSignal,
  output,
  OutputEmitterRef,
  Pipe,
  PipeTransform,
  Signal,
  signal,
  viewChild,
  WritableSignal,
} from '@angular/core';

import {TabUpdate} from '../../../tab-update/index';

import {MatIcon} from '@angular/material/icon';
import {MatTooltip} from '@angular/material/tooltip';
import {NgStyle} from '@angular/common';
import {ProfilerFrame} from '../../../../../../../protocol';
import {ButtonComponent} from '../../../../shared/button/button.component';
import {calculateFrameRate} from '../shared/calculate-frame-rate';

const ITEM_GAP = 2.5;
const ITEM_WIDTH = 14;
const MAX_HEIGHT = 100;
const DRAG_SCROLL_SPEED = 2;

@Pipe({name: 'frameBar'})
class FrameBarPipe implements PipeTransform {
  transform(frame: ProfilerFrame, multiplicationFactor: number) {
    const height = frame.duration * multiplicationFactor;
    const colorPercentage = Math.max(1, Math.round((height / MAX_HEIGHT) * 100));
    const frameRate = calculateFrameRate(frame.duration);
    const backgroundColor = this.getColorByFrameRate(frameRate);

    const style = {
      // We use a linear gradient to illustrate the height of
      // the bar that corresponds to the duration of the frame.
      'background-image': `-webkit-linear-gradient(bottom, ${backgroundColor} ${colorPercentage}%, transparent ${colorPercentage}%)`,
      width: ITEM_WIDTH + 'px',
      height: MAX_HEIGHT + 'px',
    };
    const tooltip =
      `Time spent: ${frame.duration.toFixed(1)} ms` +
      (frameRate < 60 ? `\nFrame rate: ${frameRate} fps` : '') +
      (frame.source ? `\nSource: ${frame.source}` : '');

    return {style, tooltip};
  }

  private getColorByFrameRate(framerate: number): string {
    if (framerate >= 60) {
      return 'var(--dynamic-green-01)';
    } else if (60 > framerate && framerate >= 30) {
      return 'var(--dynamic-yellow-01)';
    } else if (30 > framerate && framerate >= 15) {
      return 'var(--dynamic-orange-01)';
    }
    return 'var(--dynamic-red-01)';
  }
}

/** Returns a linked signal that resets on source change. */
function framesBoundSignal<T>(source: Signal<ProfilerFrame[]>, defaultValue: T) {
  return linkedSignal<ProfilerFrame[], T>({
    source,
    computation: (source, prev) => {
      if (source.length !== prev?.source.length) {
        return defaultValue;
      }
      return prev.value;
    },
  });
}

@Component({
  selector: 'ng-frame-selector',
  templateUrl: './frame-selector.component.html',
  styleUrls: ['./frame-selector.component.scss'],
  styles: `
    :host {
      --max-bar-height: ${MAX_HEIGHT}px;
    }
  `,
  imports: [
    MatTooltip,
    MatIcon,
    CdkVirtualScrollViewport,
    CdkFixedSizeVirtualScroll,
    CdkVirtualForOf,
    NgStyle,
    FrameBarPipe,
    ButtonComponent,
  ],
})
export class FrameSelectorComponent {
  private readonly tabUpdate = inject(TabUpdate);

  readonly barContainer: Signal<ElementRef<any>> = viewChild.required<ElementRef>('barContainer');
  readonly frames: InputSignal<ProfilerFrame[]> = input<ProfilerFrame[]>([]);

  readonly selectFrames: OutputEmitterRef<{
    indexes: number[];
  }> = output<{indexes: number[]}>();

  readonly viewport: Signal<CdkVirtualScrollViewport> =
    viewChild.required<CdkVirtualScrollViewport>(CdkVirtualScrollViewport);

  readonly startFrameIndex: WritableSignal<number> = framesBoundSignal<number>(this.frames, -1);
  readonly endFrameIndex: WritableSignal<number> = framesBoundSignal<number>(this.frames, -1);
  readonly selectedFrameIndexes: WritableSignal<Set<number>> = framesBoundSignal<Set<number>>(
    this.frames,
    new Set(),
  );

  readonly dragScrolling: WritableSignal<boolean> = signal(false);
  readonly frameCount: Signal<number> = computed(() => this.frames().length);
  readonly disableNextFrameButton: Signal<boolean> = computed(
    () => this.endFrameIndex() >= this.frameCount() - 1 || this.selectedFrameIndexes().size > 1,
  );
  readonly disablePreviousFrameButton: Signal<boolean> = computed(
    () => this.startFrameIndex() <= 0 || this.selectedFrameIndexes().size > 1,
  );
  readonly selectionLabel: Signal<string> = computed(() => {
    if (this.startFrameIndex() === this.endFrameIndex()) {
      return `${this.startFrameIndex() + 1}`;
    }

    return this.smartJoinIndexLabels([...this.selectedFrameIndexes()]);
  });

  private viewportScrollState = {scrollLeft: 0, xCoordinate: 0, isDragScrolling: false};

  readonly itemWidth: number = ITEM_WIDTH + ITEM_GAP;

  private readonly maxFrameDuration = computed(() =>
    this.frames().reduce((acc: number, frame: ProfilerFrame) => Math.max(acc, frame.duration), 0),
  );

  protected readonly multiplicationFactor: Signal<number> = computed(() => {
    const max = this.maxFrameDuration();
    return max > 0 ? parseFloat((MAX_HEIGHT / max).toFixed(2)) : 0;
  });

  /**
   * Represents the position of the line that corresponds to 16.6 ms (60 fps) in the
   * frame selector. It is available only if there is a bar/frame that exceeds that time.
   */
  protected readonly sixtyFpsLineHeightPerc: Signal<number | null> = computed(() => {
    const max = this.maxFrameDuration();
    const frameRate = calculateFrameRate(max);
    if (frameRate >= 60) {
      return null;
    }
    return (1000 / 60 / max) * 100;
  });

  constructor() {
    afterRenderEffect(() => {
      // Listen for tab updates to reset the scroll position to the top
      // This ensures the viewport is properly updated when switching tabs
      this.tabUpdate.tabUpdate();

      const viewport = this.viewport();
      viewport.scrollToIndex(0);
      viewport.checkViewportSize();
    });
    afterRenderEffect(() => {
      const items = this.frames();
      this.viewport().scrollToIndex(items.length);
    });
  }

  private smartJoinIndexLabels(indexArray: number[]): string {
    const sortedIndexes = indexArray.sort((a, b) => a - b);

    const groups: number[][] = [];
    let prev: number | null = null;

    for (const index of sortedIndexes) {
      // First iteration: create initial group and set prev variable to the first index
      if (prev === null) {
        groups.push([index]);
        prev = index;
        continue;
      }

      // If current index is consecutive with the previous, group them, otherwise start a new group
      if (prev + 1 === index) {
        groups[groups.length - 1].push(index);
      } else {
        groups.push([index]);
      }

      prev = index;
    }

    return groups
      .filter((group) => group.length > 0)
      .map((group) =>
        group.length === 1 ? group[0] + 1 : `${group[0] + 1}-${group[group.length - 1] + 1}`,
      )
      .join(', ');
  }

  move(value: number): void {
    const newVal = this.startFrameIndex() + value;
    this.selectedFrameIndexes.set(new Set([newVal]));
    if (newVal > -1 && newVal < this.frameCount()) {
      this.emitSelectedFrames({indexes: this.selectedFrameIndexes()});
    }
  }

  private emitSelectedFrames({indexes}: {indexes: Set<number>}): void {
    const sortedIndexes = [...indexes].sort((a, b) => a - b);
    this.startFrameIndex.set(sortedIndexes[0]);
    this.endFrameIndex.set(sortedIndexes[sortedIndexes.length - 1]);
    this.ensureVisible(this.startFrameIndex());
    this.selectFrames.emit({indexes: sortedIndexes});
  }

  handleFrameSelection(idx: number, event: MouseEvent): void {
    const {shiftKey, ctrlKey, metaKey} = event;
    let frames = this.selectedFrameIndexes();
    if (shiftKey) {
      const [start, end] = [
        Math.min(this.startFrameIndex(), idx),
        Math.max(this.endFrameIndex(), idx),
      ];
      frames = new Set(Array.from(Array(end - start + 1), (_, index) => index + start));
    } else if (ctrlKey || metaKey) {
      if (frames.has(idx)) {
        if (frames.size === 1) {
          return; // prevent deselection when only one frame is selected
        }

        frames.delete(idx);
      } else {
        frames.add(idx);
      }
    } else {
      frames = new Set([idx]);
    }
    this.selectedFrameIndexes.set(new Set(frames));
    this.emitSelectedFrames({indexes: this.selectedFrameIndexes()});
  }

  private ensureVisible(index: number): void {
    if (!this.viewport()) {
      return;
    }
    const scrollParent = this.viewport().elementRef.nativeElement;
    // The left most point we see an element
    const left = scrollParent.scrollLeft;
    // That's the right most point we currently see an element.
    const right = left + scrollParent.offsetWidth;
    const itemLeft = index * this.itemWidth;
    if (itemLeft < left) {
      scrollParent.scrollTo({left: itemLeft});
    } else if (right < itemLeft + this.itemWidth) {
      scrollParent.scrollTo({left: itemLeft - scrollParent.offsetWidth + this.itemWidth});
    }
  }

  stopDragScrolling(): void {
    this.dragScrolling.set(false);
    this.viewportScrollState.isDragScrolling = false;
  }

  startDragScroll(event: MouseEvent): void {
    this.dragScrolling.set(true);
    this.viewportScrollState = {
      xCoordinate: event.clientX,
      scrollLeft: this.viewport().elementRef.nativeElement.scrollLeft,
      isDragScrolling: true,
    };
  }

  dragScroll(event: MouseEvent): void {
    if (!this.viewportScrollState.isDragScrolling) {
      return;
    }

    const dx = event.clientX - this.viewportScrollState.xCoordinate;
    this.viewport().elementRef.nativeElement.scrollLeft =
      this.viewportScrollState.scrollLeft - dx * DRAG_SCROLL_SPEED;
  }

  trackByIndex(index: number): number {
    return index;
  }
}
