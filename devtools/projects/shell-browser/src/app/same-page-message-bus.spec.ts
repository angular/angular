/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {SamePageMessageBus} from './same-page-message-bus';

const BACKEND = 'backend';
const CONTENT_SCRIPT = 'content-script';

function dispatchMessage(source: Window, data: unknown): void {
  window.dispatchEvent(new MessageEvent('message', {source, data}));
}

describe('SamePageMessageBus', () => {
  let bus: SamePageMessageBus;
  let iframe: HTMLIFrameElement;
  let otherWindow: Window;

  beforeEach(() => {
    spyOn(window, 'postMessage');

    iframe = document.createElement('iframe');
    document.body.appendChild(iframe);
    otherWindow = iframe.contentWindow!;

    bus = new SamePageMessageBus('test', BACKEND, CONTENT_SCRIPT);
  });

  afterEach(() => {
    bus.destroy();
    iframe.remove();
  });

  const listenerTypes: {name: string; listen: (cb: () => void) => void}[] = [
    {name: 'on', listen: (cb) => bus.on('handshake', cb)},
    {name: 'onAny', listen: (cb) => bus.onAny(cb)},
  ];

  for (const {name, listen} of listenerTypes) {
    describe(name, () => {
      let callback: jasmine.Spy;

      beforeEach(() => {
        callback = jasmine.createSpy('callback');
        listen(callback);
      });

      it('should receive messages from its destination', () => {
        dispatchMessage(window, {source: CONTENT_SCRIPT, topic: 'handshake', args: []});

        expect(callback).toHaveBeenCalledTimes(1);
      });

      it('should not receive messages from another window', () => {
        dispatchMessage(otherWindow, {source: CONTENT_SCRIPT, topic: 'handshake', args: []});

        expect(callback).not.toHaveBeenCalled();
      });

      it('should hold messages after `backendReady` until a frame connection is enabled', () => {
        expect(bus.emit('handshake')).toBe(true);

        // The backend also sees its own `backendReady` message.
        dispatchMessage(window, {source: BACKEND, topic: 'backendReady'});
        expect(bus.emit('handshake')).toBe(false);

        dispatchMessage(window, {source: CONTENT_SCRIPT, topic: 'enableFrameConnection'});
        expect(bus.emit('handshake')).toBe(true);
      });

      it('should not hold messages when another window sends `backendReady`', () => {
        dispatchMessage(otherWindow, {source: BACKEND, topic: 'backendReady'});

        expect(bus.emit('handshake')).toBe(true);
      });

      it('should keep holding messages when another window enables a frame connection', () => {
        dispatchMessage(window, {source: BACKEND, topic: 'backendReady'});
        dispatchMessage(otherWindow, {source: CONTENT_SCRIPT, topic: 'enableFrameConnection'});

        expect(bus.emit('handshake')).toBe(false);
      });
    });
  }
});
