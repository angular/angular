/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {TestBed} from '@angular/core/testing';

import {LCPImageObserver} from '../../src/directives/ng_optimized_image/lcp_image_observer';
import {RuntimeErrorCode} from '../../src/errors';

interface MockEntry {
  entryType: string;
  startTime: number;
  duration: number;
  element?: {tagName?: string; src?: string} | null;
  interactionId?: number;
  largestContentfulPaint?: MockEntry | null;
  getLargestInteractionContentfulPaint?: () => MockEntry | null;
}

class FakePerformanceObserver {
  static supportedEntryTypes: string[] | undefined = [
    'largest-contentful-paint',
    'soft-navigation',
    'interaction-contentful-paint',
  ];
  static instances: FakePerformanceObserver[] = [];

  readonly observeCalls: PerformanceObserverInit[] = [];
  disconnected = false;

  constructor(private readonly callback: PerformanceObserverCallback) {
    FakePerformanceObserver.instances.push(this);
  }

  observe(options: PerformanceObserverInit): void {
    this.observeCalls.push(options);
  }

  disconnect(): void {
    this.disconnected = true;
  }

  emit(entries: MockEntry[]): void {
    this.callback(
      {
        getEntries: () => [...entries] as unknown as PerformanceEntryList,
      } as PerformanceObserverEntryList,
      this as unknown as PerformanceObserver,
    );
  }
}

function createImgLcpEntry(
  src: string,
  startTime: number,
  duration = 0,
  tagName = 'IMG',
): MockEntry {
  return {
    entryType: 'largest-contentful-paint',
    startTime,
    duration,
    element: {tagName, src},
  };
}

function createIcpEntry(
  interactionId: number,
  lcpEntry: MockEntry | null,
  startTime: number,
  duration = 0,
): MockEntry {
  return {
    entryType: 'interaction-contentful-paint',
    startTime,
    duration,
    interactionId,
    largestContentfulPaint: lcpEntry,
  };
}

function createSoftNavEntry(
  interactionId: number,
  startTime: number,
  largestIcp: MockEntry | null = null,
  duration = 0,
): MockEntry {
  return {
    entryType: 'soft-navigation',
    startTime,
    duration,
    interactionId,
    getLargestInteractionContentfulPaint: () => largestIcp,
  };
}

describe('LCPImageObserver', () => {
  const originalPerformanceObserver = (globalThis as Record<string, unknown>)[
    'PerformanceObserver'
  ];
  const originalNgServerMode = (globalThis as Record<string, unknown>)['ngServerMode'];

  let errorSpy: jasmine.Spy;
  let warnSpy: jasmine.Spy;

  function createObserver(supportedEntryTypes?: string[]): {
    service: LCPImageObserver;
    po: FakePerformanceObserver;
  } {
    FakePerformanceObserver.supportedEntryTypes = supportedEntryTypes;
    const service = TestBed.inject(LCPImageObserver);
    const po = FakePerformanceObserver.instances.at(-1)!;
    return {service, po};
  }

  beforeEach(() => {
    FakePerformanceObserver.instances = [];
    FakePerformanceObserver.supportedEntryTypes = [
      'largest-contentful-paint',
      'soft-navigation',
      'interaction-contentful-paint',
    ];
    (globalThis as Record<string, unknown>)['PerformanceObserver'] = FakePerformanceObserver;
    (globalThis as Record<string, unknown>)['ngServerMode'] = false;

    errorSpy = spyOn(console, 'error');
    warnSpy = spyOn(console, 'warn');

    TestBed.configureTestingModule({
      providers: [LCPImageObserver],
    });
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>)['PerformanceObserver'] = originalPerformanceObserver;
    (globalThis as Record<string, unknown>)['ngServerMode'] = originalNgServerMode;
  });

  it('should only observe largest-contentful-paint when soft navigations are unsupported', () => {
    const {service, po} = createObserver(['largest-contentful-paint']);

    expect(po.observeCalls).toEqual([{type: 'largest-contentful-paint', buffered: true}]);

    service.registerImage('https://example.com/hero.jpg', false);
    service.registerImage('https://example.com/priority.jpg', true);

    po.emit([createImgLcpEntry('https://example.com/hero.jpg', 100)]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.calls.mostRecent().args[0]).toContain(
      `NG0${RuntimeErrorCode.LCP_IMG_MISSING_PRIORITY}`,
    );
    expect(errorSpy.calls.mostRecent().args[0]).toContain('https://example.com/hero.jpg');

    po.emit([createImgLcpEntry('https://example.com/priority.jpg', 200)]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it('should gracefully handle missing supportedEntryTypes', () => {
    const {service, po} = createObserver(undefined);

    expect(po.observeCalls).toEqual([{type: 'largest-contentful-paint', buffered: true}]);

    service.registerImage('https://example.com/hero.jpg', false);
    po.emit([createImgLcpEntry('https://example.com/hero.jpg', 100)]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it('should observe soft-navigation and interaction-contentful-paint when supported', () => {
    const {po} = createObserver([
      'largest-contentful-paint',
      'soft-navigation',
      'interaction-contentful-paint',
    ]);

    expect(po.observeCalls).toEqual([
      {type: 'largest-contentful-paint', buffered: true},
      {type: 'soft-navigation', buffered: true},
      {type: 'interaction-contentful-paint'},
    ]);
  });

  it('should warn on missing priority for a candidate returned by getLargestInteractionContentfulPaint()', () => {
    const {service, po} = createObserver([
      'largest-contentful-paint',
      'soft-navigation',
      'interaction-contentful-paint',
    ]);

    service.registerImage('https://example.com/nav-hero.jpg', false);
    service.registerImage('https://example.com/nav-priority.jpg', true);

    po.emit([
      createSoftNavEntry(
        7,
        100,
        createIcpEntry(7, createImgLcpEntry('https://example.com/nav-hero.jpg', 90), 90),
      ),
    ]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.calls.mostRecent().args[0]).toContain(
      `NG0${RuntimeErrorCode.LCP_IMG_MISSING_PRIORITY}`,
    );
    expect(errorSpy.calls.mostRecent().args[0]).toContain('https://example.com/nav-hero.jpg');

    po.emit([
      createSoftNavEntry(
        8,
        200,
        createIcpEntry(8, createImgLcpEntry('https://example.com/nav-priority.jpg', 190), 190),
      ),
    ]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it('should warn on subsequent interaction-contentful-paint entries matching the active soft navigation', () => {
    const {service, po} = createObserver([
      'largest-contentful-paint',
      'soft-navigation',
      'interaction-contentful-paint',
    ]);

    service.registerImage('https://example.com/late-hero.jpg', false);

    po.emit([createSoftNavEntry(11, 100, null)]);
    expect(errorSpy).not.toHaveBeenCalled();

    po.emit([createIcpEntry(11, createImgLcpEntry('https://example.com/late-hero.jpg', 250), 250)]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.calls.mostRecent().args[0]).toContain('https://example.com/late-hero.jpg');
  });

  it('should only process the latest matching interaction-contentful-paint entry in a batch', () => {
    const {service, po} = createObserver([
      'largest-contentful-paint',
      'soft-navigation',
      'interaction-contentful-paint',
    ]);

    service.registerImage('https://example.com/intermediate.jpg', false);
    service.registerImage('https://example.com/final.jpg', false);

    po.emit([createSoftNavEntry(5, 100)]);
    po.emit([
      createIcpEntry(5, createImgLcpEntry('https://example.com/intermediate.jpg', 150), 150),
      createIcpEntry(5, createImgLcpEntry('https://example.com/final.jpg', 200), 200),
    ]);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.calls.mostRecent().args[0]).toContain('https://example.com/final.jpg');
  });

  it('should ignore unrelated interaction-contentful-paint entries and zero interactionId', () => {
    const {service, po} = createObserver([
      'largest-contentful-paint',
      'soft-navigation',
      'interaction-contentful-paint',
    ]);

    service.registerImage('https://example.com/unrelated.jpg', false);

    // Before any soft navigation.
    po.emit([createIcpEntry(42, createImgLcpEntry('https://example.com/unrelated.jpg', 100), 100)]);
    expect(errorSpy).not.toHaveBeenCalled();

    // After a soft navigation with interactionId 7, different interactionId and 0 are ignored.
    po.emit([createSoftNavEntry(7, 200)]);
    po.emit([
      createIcpEntry(99, createImgLcpEntry('https://example.com/unrelated.jpg', 250), 250),
      createIcpEntry(0, createImgLcpEntry('https://example.com/unrelated.jpg', 260), 260),
    ]);
    expect(errorSpy).not.toHaveBeenCalled();

    // A soft navigation entry with interactionId 0 clears the active soft navigation.
    po.emit([createSoftNavEntry(0, 300)]);
    po.emit([
      createIcpEntry(7, createImgLcpEntry('https://example.com/unrelated.jpg', 350), 350),
      createIcpEntry(0, createImgLcpEntry('https://example.com/unrelated.jpg', 360), 360),
    ]);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('should sort out-of-order entries by end time within a batch', () => {
    const {service, po} = createObserver([
      'largest-contentful-paint',
      'soft-navigation',
      'interaction-contentful-paint',
    ]);

    service.registerImage('https://example.com/sorted.jpg', false);

    // ICP appears before soft-navigation in the array, but has a later end time.
    po.emit([
      createIcpEntry(15, createImgLcpEntry('https://example.com/sorted.jpg', 200), 200, 50),
      createSoftNavEntry(15, 100, null, 10),
    ]);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.calls.mostRecent().args[0]).toContain('https://example.com/sorted.jpg');
  });

  it('should track sequential soft navigations and ignore late ICPs from the previous navigation', () => {
    const {service, po} = createObserver([
      'largest-contentful-paint',
      'soft-navigation',
      'interaction-contentful-paint',
    ]);

    service.registerImage('https://example.com/nav1-late.jpg', false);
    service.registerImage('https://example.com/nav2.jpg', false);

    po.emit([createSoftNavEntry(1, 100)]);
    po.emit([createSoftNavEntry(2, 200)]);

    // Late paint from navigation 1 should be ignored.
    po.emit([createIcpEntry(1, createImgLcpEntry('https://example.com/nav1-late.jpg', 250), 250)]);
    expect(errorSpy).not.toHaveBeenCalled();

    // Paint from navigation 2 should warn.
    po.emit([createIcpEntry(2, createImgLcpEntry('https://example.com/nav2.jpg', 300), 300)]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.calls.mostRecent().args[0]).toContain('https://example.com/nav2.jpg');
  });

  it('should flush each soft navigation candidate when multiple soft navigations arrive in one batch', () => {
    const {service, po} = createObserver([
      'largest-contentful-paint',
      'soft-navigation',
      'interaction-contentful-paint',
    ]);

    service.registerImage('https://example.com/batch-nav1.jpg', false);
    service.registerImage('https://example.com/batch-nav2.jpg', false);

    po.emit([
      createSoftNavEntry(1, 100),
      createIcpEntry(1, createImgLcpEntry('https://example.com/batch-nav1.jpg', 150), 150),
      createSoftNavEntry(2, 200),
      createIcpEntry(2, createImgLcpEntry('https://example.com/batch-nav2.jpg', 250), 250),
    ]);

    expect(errorSpy).toHaveBeenCalledTimes(2);
    expect(errorSpy.calls.argsFor(0)[0]).toContain('https://example.com/batch-nav1.jpg');
    expect(errorSpy.calls.argsFor(1)[0]).toContain('https://example.com/batch-nav2.jpg');
  });

  it('should warn once when a modified image becomes a soft navigation LCP element', () => {
    const {service, po} = createObserver([
      'largest-contentful-paint',
      'soft-navigation',
      'interaction-contentful-paint',
    ]);

    service.registerImage('https://example.com/original.jpg', false);
    service.updateImage('https://example.com/original.jpg', 'https://example.com/updated.jpg');

    const entry = createSoftNavEntry(
      3,
      100,
      createIcpEntry(3, createImgLcpEntry('https://example.com/updated.jpg', 90), 90),
    );
    po.emit([entry]);
    po.emit([createIcpEntry(3, createImgLcpEntry('https://example.com/updated.jpg', 150), 150)]);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.calls.mostRecent().args[0]).toContain(
      `NG0${RuntimeErrorCode.LCP_IMG_MISSING_PRIORITY}`,
    );
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.calls.mostRecent().args[0]).toContain(
      `NG0${RuntimeErrorCode.LCP_IMG_NGSRC_MODIFIED}`,
    );
  });

  it('should ignore data:, blob:, empty src, and non-image elements', () => {
    const {service, po} = createObserver([
      'largest-contentful-paint',
      'soft-navigation',
      'interaction-contentful-paint',
    ]);

    service.registerImage('https://example.com/hero.jpg', false);

    po.emit([createImgLcpEntry('data:image/png;base64,abc', 100)]);
    po.emit([createImgLcpEntry('blob:https://example.com/123', 110)]);
    po.emit([createImgLcpEntry('', 120)]);
    po.emit([createImgLcpEntry('https://example.com/hero.jpg', 130, 0, 'DIV')]);
    po.emit([createImgLcpEntry('https://example.com/hero.jpg', 140, 0, 'VIDEO')]);
    po.emit([
      createSoftNavEntry(
        9,
        150,
        createIcpEntry(9, createImgLcpEntry('https://example.com/hero.jpg', 145, 0, 'DIV'), 145),
      ),
    ]);

    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('should disconnect observer and clear state on destroy', () => {
    const {service, po} = createObserver([
      'largest-contentful-paint',
      'soft-navigation',
      'interaction-contentful-paint',
    ]);

    service.registerImage('https://example.com/hero.jpg', false);
    po.emit([createSoftNavEntry(4, 100)]);

    service.ngOnDestroy();

    expect(po.disconnected).toBe(true);

    // Emitting after destroy should not log anything because tracked images and soft-nav id were cleared.
    po.emit([createIcpEntry(4, createImgLcpEntry('https://example.com/hero.jpg', 200), 200)]);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
