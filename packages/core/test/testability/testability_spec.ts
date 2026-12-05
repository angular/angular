/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {timeout} from '@angular/private/testing';
import {EventEmitter} from '../../src/core';
import {Injectable} from '../../src/di';
import {PendingTasks} from '../../src/pending_tasks';
import {
  GetTestability,
  PendingMacrotask,
  TESTABILITY_GETTER,
  Testability,
  TestabilityRegistry,
  USE_PENDING_TASKS,
  setTestabilityGetter,
} from '../../src/testability/testability';
import {NgZone} from '../../src/zone/ng_zone';
import {ZoneJsNgZone} from '../../src/zone/zone_js_ng_zone';
import {TestBed} from '../../testing';

// Schedules a microtasks (using queueMicrotask)
function microTask(fn: Function): void {
  queueMicrotask(() => {
    // We do double dispatch so that we can wait for queueMicrotask in the Testability when
    // NgZone becomes stable.
    queueMicrotask(() => fn());
  });
}

class NoopGetTestability implements GetTestability {
  addToWindow(registry: TestabilityRegistry): void {}
  findTestabilityInTree(
    registry: TestabilityRegistry,
    elem: any,
    findInAncestors: boolean,
  ): Testability | null {
    return null;
  }
}

@Injectable()
class MockNgZone extends ZoneJsNgZone {
  /** @internal */
  override onUnstable: EventEmitter<any>;

  /** @internal */
  override onStable: EventEmitter<any>;

  constructor() {
    super({enableLongStackTrace: false});
    this.onUnstable = new EventEmitter(false);
    this.onStable = new EventEmitter(false);
  }

  unstable(): void {
    this.onUnstable.emit(null);
  }

  stable(): void {
    this.onStable.emit(null);
  }
}

describe('TestabilityRegistry', () => {
  let testability1: Testability;
  let testability2: Testability;
  let registry: TestabilityRegistry;
  let ngZone: MockNgZone;

  beforeEach(() => {
    ngZone = new MockNgZone();
    registry = new TestabilityRegistry();
    TestBed.configureTestingModule({
      providers: [
        {provide: NgZone, useValue: ngZone},
        {provide: TESTABILITY_GETTER, useValue: new NoopGetTestability()},
      ],
    });
    testability1 = TestBed.inject(Testability);
    testability2 = TestBed.inject(Testability);
  });
  afterEach(() => {
    // Instantiating the Testability (via `new Testability` above) has a side
    // effect of defining the testability getter globally to a specified value.
    // This call resets that reference after each test to make sure it does not
    // get leaked between tests. In real scenarios this is not a problem, since
    // the `Testability` is created via DI and uses the same testability getter
    // (injected into a constructor) across all instances.
    setTestabilityGetter(null! as GetTestability);
  });
  describe('unregister testability', () => {
    it('should remove the testability when unregistering an existing testability', () => {
      registry.registerApplication('testability1', testability1);
      registry.registerApplication('testability2', testability2);
      registry.unregisterApplication('testability2');
      expect(registry.getAllTestabilities().length).toEqual(1);
      expect(registry.getTestability('testability1')).toEqual(testability1);
    });

    it('should remain the same when unregistering a non-existing testability', () => {
      expect(registry.getAllTestabilities().length).toEqual(0);
      registry.registerApplication('testability1', testability1);
      registry.registerApplication('testability2', testability2);
      registry.unregisterApplication('testability3');
      expect(registry.getAllTestabilities().length).toEqual(2);
      expect(registry.getTestability('testability1')).toEqual(testability1);
      expect(registry.getTestability('testability2')).toEqual(testability2);
    });

    it('should remove all the testability when unregistering all testabilities', () => {
      registry.registerApplication('testability1', testability1);
      registry.registerApplication('testability2', testability2);
      registry.unregisterAllApplications();
      expect(registry.getAllTestabilities().length).toEqual(0);
    });
  });
});

describe('Testability with PendingTasks', () => {
  let testability: Testability;
  let execute: any;
  let execute2: any;
  let updateCallback: any;
  let pendingTasks: PendingTasks;
  let ngZone: MockNgZone;

  beforeEach(async () => {
    ngZone = new MockNgZone();
    TestBed.configureTestingModule({
      providers: [
        {provide: NgZone, useValue: ngZone},
        {provide: TestabilityRegistry, useValue: new TestabilityRegistry()},
        {provide: TESTABILITY_GETTER, useValue: new NoopGetTestability()},
        {provide: USE_PENDING_TASKS, useValue: true},
      ],
    });
    pendingTasks = TestBed.inject(PendingTasks);
    testability = TestBed.inject(Testability);
    execute = jasmine.createSpy('execute');
    execute2 = jasmine.createSpy('execute2');
    updateCallback = jasmine.createSpy('updateCallback');
    await Promise.resolve();
  });

  describe('NgZone callback logic', () => {
    describe('whenStable with timeout', () => {
      it('should fire if Angular is already stable', async () => {
        testability.whenStable(execute, 200);

        await new Promise<void>((resolve) => microTask(resolve));
        expect(execute).toHaveBeenCalled();
      });

      it('should fire when macroTasks are cancelled', async () => {
        const id = ngZone.run(() => setTimeout(() => {}, 100));
        testability.whenStable(execute, 50);

        await timeout(20);
        ngZone.run(() => clearTimeout(id));
        // cancelling a macrotask doesn't trigger NgZone's onStable
        pendingTasks.add()();

        await timeout(1);
        expect(execute).toHaveBeenCalled();
      });

      it('calls the done callback when angular is stable', async () => {
        let timeout1Done = false;
        ngZone.run(() => setTimeout(() => (timeout1Done = true), 25));
        testability.whenStable(execute, 50);

        await timeout(30);
        pendingTasks.add()();
        await timeout();

        expect(timeout1Done).toEqual(true);
        expect(execute).toHaveBeenCalled();

        // Should cancel the done timeout.
        await timeout(25);
        pendingTasks.add()();
        await timeout();
        expect(execute.calls.count()).toEqual(1);
      });

      it('calls update when macro tasks change', async () => {
        let timeout1Done = false;
        let timeout2Done = false;
        ngZone.run(() => setTimeout(() => (timeout1Done = true), 25));
        await timeout();
        testability.whenStable(execute, 50, updateCallback);

        await timeout(5);
        ngZone.run(() => setTimeout(() => (timeout2Done = true), 15));
        expect(updateCallback.calls.count()).toEqual(1);
        await timeout(30);

        expect(timeout1Done).toEqual(true);
        expect(timeout2Done).toEqual(true);
        expect(updateCallback.calls.count()).toEqual(3);
        expect(execute).toHaveBeenCalled();

        const update1 = updateCallback.calls.all()[0].args[0] as PendingMacrotask[];
        expect(update1[0].data!.delay).toEqual(25);

        const update2 = updateCallback.calls.all()[1].args[0] as PendingMacrotask[];
        expect(update2[0].data!.delay).toEqual(25);
        expect(update2[1].data!.delay).toEqual(15);
      });

      it('cancels the done callback if the update callback returns true', async () => {
        let timeoutDone = false;
        const task = pendingTasks.add();
        execute2.and.returnValue(true);
        testability.whenStable(execute, 50, execute2);

        await timeout(5);
        ngZone.run(() => setTimeout(() => (timeoutDone = true), 25));
        task();
        await timeout();
        expect(execute2).toHaveBeenCalled();

        await timeout(25);
        pendingTasks.add()();
        await timeout();

        expect(execute).not.toHaveBeenCalled();
      });
    });

    it('should fire whenstable callback if event is already finished', async () => {
      const task = pendingTasks.add();
      task();
      testability.whenStable(execute);

      await timeout();
      expect(execute).toHaveBeenCalled();
    });

    it('should not fire whenstable callbacks synchronously if event is already finished', () => {
      const task = pendingTasks.add();
      task();
      testability.whenStable(execute);

      expect(execute).not.toHaveBeenCalled();
    });

    it('should fire whenstable callback when event finishes', async () => {
      const task = pendingTasks.add();
      testability.whenStable(execute);

      await timeout();
      expect(execute).not.toHaveBeenCalled();
      task();

      await timeout();
      expect(execute).toHaveBeenCalled();
    });

    it('should not fire whenstable callbacks synchronously when event finishes', () => {
      const task = pendingTasks.add();
      testability.whenStable(execute);
      task();

      expect(execute).not.toHaveBeenCalled();
    });

    it('should fire whenstable callback with didWork if event is already finished', async () => {
      const task = pendingTasks.add();
      task();
      testability.whenStable(execute);

      await timeout();
      expect(execute).toHaveBeenCalled();
      testability.whenStable(execute2);

      await timeout();
      expect(execute2).toHaveBeenCalled();
    });

    it('should fire whenstable callback with didwork when event finishes', async () => {
      const task = pendingTasks.add();
      testability.whenStable(execute);

      await timeout();
      task();

      await timeout();
      expect(execute).toHaveBeenCalled();
      testability.whenStable(execute2);

      await timeout();
      expect(execute2).toHaveBeenCalled();
    });
  });

  it('should consider pending tasks when enabled', async () => {
    const task = pendingTasks.add();
    testability.whenStable(execute);

    await timeout();
    expect(execute).not.toHaveBeenCalled();
    task();

    await timeout();
    expect(execute).toHaveBeenCalled();
  });
});

describe('Testability with PendingTasks disabled', () => {
  let testability: Testability;
  let execute: any;
  let pendingTasks: PendingTasks;
  let ngZone: MockNgZone;

  beforeEach(async () => {
    ngZone = new MockNgZone();
    TestBed.configureTestingModule({
      providers: [
        {provide: NgZone, useValue: ngZone},
        {provide: TestabilityRegistry, useValue: new TestabilityRegistry()},
        {provide: TESTABILITY_GETTER, useValue: new NoopGetTestability()},
        // USE_PENDING_TASKS defaults to false
      ],
    });
    pendingTasks = TestBed.inject(PendingTasks);
    testability = TestBed.inject(Testability);
    execute = jasmine.createSpy('execute');
    await Promise.resolve();
  });

  it('should ignore pending tasks when Zone is present by default', async () => {
    const task = pendingTasks.add();
    testability.whenStable(execute);

    await timeout();
    expect(execute).toHaveBeenCalled();
    task();
  });
});
