/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {effect, inject, Injectable, Injector, Signal, signal} from '@angular/core';
import {DebugSignalGraph, ElementPosition, MessageBus} from '../../../../../../protocol';
import {DevtoolsSignalGraph} from '../../../shared/signal-graph/signal-graph-types';
import {convertToDevtoolsSignalGraph} from '../../../shared/signal-graph/devtools-signal-graph';

/**
 * Keeps the signal graph of a provided element/component.
 */
@Injectable()
export class SignalGraphManager {
  private readonly injector = inject(Injector);
  private readonly messageBus = inject(MessageBus);
  private readonly signalGraph = signal<DevtoolsSignalGraph | null>(null);
  private unlistenFn?: () => void;
  private lastesSignalGraphMessageUnlistenFn?: () => void;

  /** Target element. */
  element: Signal<ElementPosition | undefined> = signal(undefined);

  /* Signal graph of `element`. */
  readonly graph: Signal<DevtoolsSignalGraph | null> = this.signalGraph.asReadonly();

  constructor() {
    this.lastesSignalGraphMessageUnlistenFn = this.messageBus.on(
      'latestSignalGraph',
      (graph: DebugSignalGraph | null) => {
        const converted = convertToDevtoolsSignalGraph(graph);
        this.signalGraph.set(converted);
      },
    );
  }

  /**
   * Listen for element/component change by a provided signal
   * and update the signal graph according to it.
   * @param element
   */
  listen(element: Signal<ElementPosition | undefined>): void {
    this.unlisten();

    this.element = element;
    const refreshSignalGraph = () => {
      const el = element();
      if (el) {
        this.messageBus.emit('getSignalGraph', [el]);
      }
    };
    const effectRef = effect(refreshSignalGraph, {injector: this.injector});
    const unlistenBusEvent = this.messageBus.on('componentTreeDirty', refreshSignalGraph);

    this.unlistenFn = () => {
      effectRef.destroy();
      unlistenBusEvent();
      this.element = signal(undefined);
    };
  }

  /**
   * Unlisten the currently listened element.
   */
  unlisten(): void {
    this.unlistenFn?.();
  }

  destroy(): void {
    this.unlisten();
    this.lastesSignalGraphMessageUnlistenFn?.();
  }
}
