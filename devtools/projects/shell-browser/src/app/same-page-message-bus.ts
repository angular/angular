/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Events, MessageBus, Parameters} from '../../../protocol';

type AnyEventCallback<Ev> = <E extends keyof Ev>(topic: E, args: Parameters<Ev[E]>) => void;

type ListenerFn = (e: MessageEvent) => void;

// We use a bus status to know if we should send the message between the context
// eg: We don't want to send events until the devtools tab has been focused to present spaming the message bus
// init: initial state, until the backend is ready
// waiting: blocking message, until we see the 'enableFrameConnection' event
// ready: we send every message through the bus
export type BusStatus = 'init' | 'waiting' | 'ready';

/**
 * Note: This Bus implementation implements a filter based of topic. It might not be suitable for others messages than the ones currently used.
 */
export class SamePageMessageBus extends MessageBus<Events> {
  private status: BusStatus = 'init';
  private listeners: ListenerFn[] = [];

  constructor(
    private debugName: string,
    private source: string,
    private destination: string,
  ) {
    super();
  }

  onAny(cb: AnyEventCallback<Events>): () => void {
    const listener: ListenerFn = (e) => {
      // Other windows, such as iframes, can post messages here. Ignore them before they can
      // change the bus status.
      if (e.source !== window) {
        return;
      }
      this.updateStatus(e.data?.topic);

      if (!e.data || !e.data.topic || e.data.source !== this.destination) {
        return;
      }
      cb(e.data.topic, e.data.args);
    };
    window.addEventListener('message', listener);
    this.listeners.push(listener);
    return () => {
      this.listeners.splice(this.listeners.indexOf(listener), 1);
      window.removeEventListener('message', listener);
    };
  }

  override on<E extends keyof Events>(topic: E, cb: Events[E]): () => void {
    const listener: ListenerFn = (e) => {
      // Other windows, such as iframes, can post messages here. Ignore them before they can
      // change the bus status.
      if (e.source !== window) {
        return;
      }
      this.updateStatus(e.data?.topic);

      if (!e.data || e.data.source !== this.destination || !e.data.topic) {
        return;
      }
      if (e.data.topic === topic) {
        (cb as any).apply(null, e.data.args);
      }
    };
    window.addEventListener('message', listener);
    this.listeners.push(listener);
    return () => {
      this.listeners.splice(this.listeners.indexOf(listener), 1);
      window.removeEventListener('message', listener);
    };
  }

  override once<E extends keyof Events>(topic: E, cb: Events[E]): void {
    const listener: ListenerFn = (e) => {
      if (e.source !== window || !e.data || e.data.source !== this.destination || !e.data.topic) {
        return;
      }
      if (e.data.topic === topic) {
        (cb as any).apply(null, e.data.args);
      }
      window.removeEventListener('message', listener);
    };
    window.addEventListener('message', listener);
  }

  override emit<E extends keyof Events>(topic: E, args?: Parameters<Events[E]>): boolean {
    if (this.shouldSkipMessage(topic)) {
      return false;
    }

    window.postMessage(
      {
        source: this.source,
        topic,
        args,
        __ignore_ng_zone__: true,
        __NG_DEVTOOLS_EVENT__: true,
      },
      '*',
    );
    return true;
  }

  override destroy(): void {
    this.listeners.forEach((l) => window.removeEventListener('message', l));
    this.listeners = [];
  }

  private shouldSkipMessage(topic: string): boolean {
    return this.status === 'waiting' && topic !== 'enableFrameConnection';
  }

  private updateStatus(topic: string): void {
    if (topic === 'enableFrameConnection') {
      this.status = 'ready';
    } else if (topic === 'backendReady') {
      this.status = 'waiting';
    }
  }
}
