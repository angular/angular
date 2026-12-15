/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  AbstractType,
  afterEveryRender,
  ApplicationRef,
  Component,
  PendingTasks,
  provideZoneChangeDetection,
  provideZonelessChangeDetection,
  signal,
  ɵTracingAction as TracingAction,
  ɵTracingService as TracingService,
  ɵTracingSnapshot as TracingSnapshot,
  Type,
} from '../../src/core';
import {ApplicationRefDirtyFlags} from '../../src/application/application_ref';
import {
  ChangeDetectionScheduler,
  NotificationSource,
} from '../../src/change_detection/scheduling/zoneless_scheduling';
import {TestBed} from '../../testing';

describe('TracingService', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZoneChangeDetection()],
    });
  });
  let actions: TracingAction[];
  let listeners: {event: string; handler: Function}[];
  let fakeSnapshot: TracingSnapshot;
  let mockTracingService: TracingService<TracingSnapshot>;
  let clickCount: number;
  let createdComponents: [string | null, Type<unknown> | AbstractType<unknown>][];

  beforeEach(() => {
    actions = [];
    listeners = [];
    clickCount = 0;
    createdComponents = [];
    fakeSnapshot = {
      run: <T>(action: TracingAction, fn: () => T): T => {
        actions.push(action);
        return fn();
      },
      dispose() {},
    };
    mockTracingService = {
      snapshot: jasmine.createSpy('snapshot').and.returnValue(fakeSnapshot),
      wrapEventListener: jasmine
        .createSpy('wrapEventListener')
        .and.callFake((_element, event: string, handler: Function) => {
          if (event === 'click') {
            const originalHandler = handler;
            handler = function (this: unknown) {
              clickCount++;
              originalHandler.apply(this, arguments);
            };
          }
          listeners.push({event, handler});
          return handler;
        }),
      componentCreate: (name, fn, componentType) => {
        createdComponents.push([name, componentType]);
        return fn();
      },
    };
  });

  it('should take a snapshot after change detection', () => {
    TestBed.configureTestingModule({
      providers: [{provide: TracingService, useValue: mockTracingService}],
    });

    @Component({template: ''})
    class App {}

    const fixture = TestBed.createComponent(App);
    expect(mockTracingService.snapshot).not.toHaveBeenCalled();

    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    expect(mockTracingService.snapshot).toHaveBeenCalledTimes(1);
    expect(actions).toEqual([TracingAction.CHANGE_DETECTION]);

    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    expect(mockTracingService.snapshot).toHaveBeenCalledTimes(2);
    expect(actions).toEqual([TracingAction.CHANGE_DETECTION, TracingAction.CHANGE_DETECTION]);
  });

  it('should take a snapshot after `afterRender`', async () => {
    TestBed.configureTestingModule({
      providers: [{provide: TracingService, useValue: mockTracingService}],
    });

    @Component({template: ''})
    class App {
      constructor() {
        afterEveryRender(() => {});
      }
    }

    const fixture = TestBed.createComponent(App);
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    expect(mockTracingService.snapshot).toHaveBeenCalledTimes(4);
    expect(actions).toEqual([
      TracingAction.CHANGE_DETECTION,
      TracingAction.CHANGE_DETECTION,
      TracingAction.AFTER_NEXT_RENDER,
    ]);
  });

  it('should be able to wrap event listeners through the tracing service', async () => {
    TestBed.configureTestingModule({
      providers: [{provide: TracingService, useValue: mockTracingService}],
    });

    @Component({template: '<button (click)="noop()"></button> <span (mousedown)="noop()"></span>'})
    class App {
      noop() {}
    }

    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();

    expect(listeners).toEqual([
      {event: 'click', handler: jasmine.any(Function)},
      {event: 'mousedown', handler: jasmine.any(Function)},
    ]);
    expect(clickCount).toBe(0);

    fixture.nativeElement.querySelector('button').click();
    await fixture.whenStable();

    expect(clickCount).toBe(1);
  });

  it('should trace component creations', () => {
    TestBed.configureTestingModule({
      providers: [{provide: TracingService, useValue: mockTracingService}],
    });

    @Component({template: 'hello', selector: 'grandchild'})
    class GrandChild {}

    @Component({template: 'extra', selector: 'extra'})
    class Extra {}

    @Component({
      template: '<grandchild/>',
      selector: 'child',
      imports: [GrandChild],
    })
    class Child {}

    @Component({
      template: ` <child />
        <child />

        @if (showExtra()) {
          <extra />
        }`,
      imports: [Child, Extra],
    })
    class App {
      showExtra = signal(false);
    }

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    expect(createdComponents).toEqual([
      ['App', App],
      ['Child', Child],
      ['Child', Child],
      ['GrandChild', GrandChild],
      ['GrandChild', GrandChild],
    ]);

    fixture.componentInstance.showExtra.set(true);
    fixture.detectChanges();
    expect(createdComponents).toEqual([
      ['App', App],
      ['Child', Child],
      ['Child', Child],
      ['GrandChild', GrandChild],
      ['GrandChild', GrandChild],
      ['Extra', Extra],
    ]);
  });
});

type InternalApplicationRef = ApplicationRef & {
  tracingSnapshot: TracingSnapshot | null;
  dirtyFlags: ApplicationRefDirtyFlags;
};

describe('TracingService snapshot lifecycle', () => {
  let createdSnapshots: jasmine.SpyObj<TracingSnapshot>[];
  let mockTracingService: TracingService<TracingSnapshot>;

  beforeEach(() => {
    createdSnapshots = [];
    mockTracingService = {
      snapshot: jasmine.createSpy('snapshot').and.callFake((linked: TracingSnapshot | null) => {
        if (linked !== null) {
          return linked;
        }
        const snap = jasmine.createSpyObj<TracingSnapshot>('TracingSnapshot', ['run', 'dispose']);
        snap.run.and.callFake(<T>(_action: TracingAction, fn: () => T): T => fn());
        createdSnapshots.push(snap);
        return snap;
      }),
    };

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        {provide: TracingService, useValue: mockTracingService},
      ],
    });
  });

  it('should not capture a snapshot when a pending task is removed without dirty work', async () => {
    const appRef = TestBed.inject(ApplicationRef) as InternalApplicationRef;
    const pendingTasks = TestBed.inject(PendingTasks);

    const removeTask = pendingTasks.add();
    removeTask();

    expect(mockTracingService.snapshot).not.toHaveBeenCalled();
    expect(appRef.tracingSnapshot).toBeNull();

    await appRef.whenStable();

    expect(createdSnapshots.length).toBe(0);
    expect(appRef.tracingSnapshot).toBeNull();
  });

  it('should not capture a snapshot when notified after ApplicationRef is destroyed', () => {
    const appRef = TestBed.inject(ApplicationRef) as InternalApplicationRef;
    const scheduler = TestBed.inject(ChangeDetectionScheduler);

    TestBed.resetTestingModule();
    expect(appRef.destroyed).toBe(true);
    scheduler.notify(NotificationSource.MarkForCheck);

    expect(mockTracingService.snapshot).not.toHaveBeenCalled();
    expect(appRef.tracingSnapshot).toBeNull();
  });

  it('should dispose pending snapshot when ApplicationRef is destroyed before tick', () => {
    const appRef = TestBed.inject(ApplicationRef) as InternalApplicationRef;
    const scheduler = TestBed.inject(ChangeDetectionScheduler);

    scheduler.notify(NotificationSource.MarkForCheck);
    expect(createdSnapshots.length).toBe(1);
    expect(appRef.tracingSnapshot).toBe(createdSnapshots[0]);
    expect(createdSnapshots[0].dispose).not.toHaveBeenCalled();

    TestBed.resetTestingModule();
    expect(appRef.destroyed).toBe(true);

    expect(createdSnapshots[0].dispose).toHaveBeenCalledTimes(1);
    expect(appRef.tracingSnapshot).toBeNull();
  });

  it('should dispose snapshot on no-work early exit in scheduler tick', async () => {
    const appRef = TestBed.inject(ApplicationRef) as InternalApplicationRef;
    const scheduler = TestBed.inject(ChangeDetectionScheduler);

    scheduler.notify(NotificationSource.MarkForCheck);
    expect(createdSnapshots.length).toBe(1);
    expect(appRef.tracingSnapshot).toBe(createdSnapshots[0]);

    // Simulate dirtyFlags being cleared before the scheduled tick runs.
    appRef.dirtyFlags = ApplicationRefDirtyFlags.None;

    await appRef.whenStable();

    expect(createdSnapshots[0].dispose).toHaveBeenCalledTimes(1);
    expect(appRef.tracingSnapshot).toBeNull();
  });
});
