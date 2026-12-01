/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {getConfig} from './config';

describe('config', () => {
  const config = getConfig();
  let unsubscribers: (() => void)[] = [];

  function listenOnChange(...args: Parameters<typeof config.onChange>) {
    const unsubscribe = config.onChange(...args);
    unsubscribers.push(unsubscribe);
    return unsubscribe;
  }

  function listenOnValue(...args: Parameters<typeof config.onValue>) {
    const unsubscribe = config.onValue(...args);
    unsubscribers.push(unsubscribe);
    return unsubscribe;
  }

  beforeEach(() => {
    for (const unsubscribe of unsubscribers) {
      unsubscribe();
    }

    unsubscribers = [];
    config.set({
      performanceTrack: false,
      hydrationOverlays: false,
      cdHighlighting: false,
      cdDataStream: false,
      deferBlocks: false,
      forBlocks: false,
      boundaryBlocks: false,
    });
  });

  it('should return the same instance', () => {
    expect(getConfig()).toBe(config);
  });

  it('should have all properties disabled by default', () => {
    const snapshot = config.snapshot();

    expect(snapshot.performanceTrack).toBeFalse();
    expect(snapshot.hydrationOverlays).toBeFalse();
    expect(snapshot.cdHighlighting).toBeFalse();
    expect(snapshot.cdDataStream).toBeFalse();
    expect(snapshot.deferBlocks).toBeFalse();
    expect(snapshot.forBlocks).toBeFalse();
    expect(snapshot.boundaryBlocks).toBeFalse();
  });

  describe('set', () => {
    it('should update a single property without affecting the rest', () => {
      config.set({cdHighlighting: true});
      const snapshot = config.snapshot();

      expect(snapshot.cdHighlighting).toBeTrue();
      expect(snapshot.performanceTrack).toBeFalse();
      expect(snapshot.hydrationOverlays).toBeFalse();
      expect(snapshot.cdDataStream).toBeFalse();
      expect(snapshot.deferBlocks).toBeFalse();
      expect(snapshot.forBlocks).toBeFalse();
      expect(snapshot.boundaryBlocks).toBeFalse();
    });

    it('should update multiple properties at once', () => {
      config.set({performanceTrack: true, cdDataStream: true});
      const snapshot = config.snapshot();

      expect(snapshot.performanceTrack).toBeTrue();
      expect(snapshot.cdDataStream).toBeTrue();
      expect(snapshot.hydrationOverlays).toBeFalse();
      expect(snapshot.cdHighlighting).toBeFalse();
      expect(snapshot.deferBlocks).toBeFalse();
      expect(snapshot.forBlocks).toBeFalse();
      expect(snapshot.boundaryBlocks).toBeFalse();
    });

    it('should be a no-op for an empty config', () => {
      const spy = jasmine.createSpy('listener');
      listenOnChange('performanceTrack', spy);

      config.set({});

      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe('onChange', () => {
    it('should notify the listener with the new value', () => {
      const spy = jasmine.createSpy('listener');
      listenOnChange('performanceTrack', spy);

      config.set({performanceTrack: true});

      expect(spy).toHaveBeenCalledOnceWith(true);
    });

    it('should notify the listener on every change', () => {
      const spy = jasmine.createSpy('listener');
      listenOnChange('cdHighlighting', spy);

      config.set({cdHighlighting: true});
      config.set({cdHighlighting: false});

      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy.calls.argsFor(0)).toEqual([true]);
      expect(spy.calls.argsFor(1)).toEqual([false]);
    });

    it('should NOT notify the listener when the value is unchanged', () => {
      const spy = jasmine.createSpy('listener');
      listenOnChange('performanceTrack', spy);

      // Assuming the default is `false`.
      config.set({performanceTrack: false});

      expect(spy).not.toHaveBeenCalled();
    });

    it('should only notify the listeners of the changed property', () => {
      const performanceTrackSpy = jasmine.createSpy('performanceTrack');
      const cdDataStreamSpy = jasmine.createSpy('cdDataStream');
      listenOnChange('performanceTrack', performanceTrackSpy);
      listenOnChange('cdDataStream', cdDataStreamSpy);

      config.set({cdDataStream: true});

      expect(cdDataStreamSpy).toHaveBeenCalledOnceWith(true);
      expect(performanceTrackSpy).not.toHaveBeenCalled();
    });

    it('should stop notifying a listener after unsubscribing', () => {
      const spy = jasmine.createSpy('listener');
      const unsubscribe = listenOnChange('performanceTrack', spy);

      config.set({performanceTrack: true});
      unsubscribe();
      config.set({performanceTrack: false});

      expect(spy).toHaveBeenCalledOnceWith(true);
    });
  });

  describe('onValue', () => {
    it('should notify the listener with the default value on subscription', () => {
      const spy = jasmine.createSpy('listener');
      listenOnValue('performanceTrack', spy);

      expect(spy).toHaveBeenCalledOnceWith(false);
    });

    it('should notify the listener with the current value on subscription', () => {
      config.set({cdDataStream: true});

      const spy = jasmine.createSpy('listener');
      listenOnValue('cdDataStream', spy);

      expect(spy).toHaveBeenCalledOnceWith(true);
    });

    it('should notify the listener on every change', () => {
      const spy = jasmine.createSpy('listener');
      listenOnValue('cdHighlighting', spy);

      config.set({cdHighlighting: true});
      config.set({cdHighlighting: false});

      expect(spy).toHaveBeenCalledTimes(3);
      expect(spy.calls.argsFor(0)).toEqual([false]);
      expect(spy.calls.argsFor(1)).toEqual([true]);
      expect(spy.calls.argsFor(2)).toEqual([false]);
    });

    it('should NOT notify the listener when the value is unchanged', () => {
      const spy = jasmine.createSpy('listener');
      listenOnValue('performanceTrack', spy);
      spy.calls.reset();

      // Assuming the default is `false`.
      config.set({performanceTrack: false});

      expect(spy).not.toHaveBeenCalled();
    });

    it('should stop notifying a listener after unsubscribing', () => {
      const spy = jasmine.createSpy('listener');
      const unsubscribe = listenOnValue('performanceTrack', spy);
      spy.calls.reset();

      config.set({performanceTrack: true});
      unsubscribe();
      config.set({performanceTrack: false});

      expect(spy).toHaveBeenCalledOnceWith(true);
    });
  });
});
