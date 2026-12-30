/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  bootstrapAppScopedEarlyEventContract,
  clearAppScopedEarlyEventContract,
  getAppScopedQueuedEventInfos,
} from '../src/bootstrap_app_scoped';
import {EventContractContainer} from '../src/event_contract_container';
import {EventDispatcher, EventPhase, registerDispatcher} from '../src/event_dispatcher';
import {createEventInfo, EventInfoWrapper} from '../src/event_info';
import {EventContract} from '../src/eventcontract';
import {safeElement, testonlyHtml} from './html';

const domContent = `
<div id="click-container">
  <div id="click-action-element" jsaction="click:handleClick">
    <div id="click-target-element"></div>
  </div>
</div>

<div id="bubbling-container">
  <div id="bubbling-third-action-element" jsaction="click:thirdHandleClick">
    <div id="bubbling-second-action-element" jsaction="click:secondHandleClick">
      <div id="bubbling-first-action-element" jsaction="click:firstHandleClick">
        <div id="bubbling-target-element"></div>
      </div>
    </div>
  </div>
</div>
`;

function getRequiredElementById(id: string) {
  const element = document.getElementById(id);
  expect(element).not.toBeNull();
  return element!;
}

function createClickEvent() {
  return new MouseEvent('click', {bubbles: true, cancelable: true});
}

function createTestEventInfoWrapper({
  eventType = 'click',
  event = createClickEvent(),
  targetElement = getRequiredElementById('click-target-element'),
  container = getRequiredElementById('click-container'),
  timestamp = 0,
  isReplay,
}: {
  eventType?: string;
  event?: Event;
  targetElement?: Element;
  container?: Element;
  timestamp?: number;
  isReplay?: boolean;
} = {}): EventInfoWrapper {
  return new EventInfoWrapper(
    createEventInfo({
      event,
      eventType,
      targetElement,
      container,
      timestamp,
      isReplay,
    }),
  );
}

describe('EventDispatcher', () => {
  beforeEach(() => {
    safeElement.setInnerHtml(document.body, testonlyHtml(domContent));
  });

  it('dispatches to dispatchDelegate', () => {
    const dispatchDelegate = jasmine
      .createSpy<(event: Event, actionName: string) => void>('dispatchDelegate')
      .and.callFake((event) => {
        expect(event.currentTarget).toBe(getRequiredElementById('click-action-element'));
      });
    const dispatcher = new EventDispatcher(dispatchDelegate);
    const eventInfoWrapper = createTestEventInfoWrapper();

    dispatcher.dispatch(eventInfoWrapper.eventInfo);

    expect(dispatchDelegate).toHaveBeenCalledWith(eventInfoWrapper.getEvent(), 'handleClick');
  });

  it('replays to dispatchDelegate', async () => {
    const dispatchDelegate = jasmine
      .createSpy<(event: Event, actionName: string) => void>('dispatchDelegate')
      .and.callFake((event) => {
        expect(event.currentTarget).toBe(getRequiredElementById('click-action-element'));
        expect(event.target).toBe(getRequiredElementById('click-target-element'));
        expect(event.eventPhase).toBe(EventPhase.REPLAY);
        expect(() => {
          event.preventDefault();
        }).toThrow();
        expect(() => {
          event.composedPath();
        }).toThrow();
      });
    const dispatcher = new EventDispatcher(dispatchDelegate);
    const eventInfoWrapper = createTestEventInfoWrapper({isReplay: true});

    dispatcher.dispatch(eventInfoWrapper.eventInfo);

    await Promise.resolve();

    expect(dispatchDelegate).toHaveBeenCalledWith(eventInfoWrapper.getEvent(), 'handleClick');
  });

  it('replays the same event more than once', () => {
    const recorder: string[] = [];
    const patchedMethods: Function[][] = [];
    const dispatcher = new EventDispatcher((event, actionName) => {
      recorder.push(`${actionName} ${(event.target as Element).id}`);
      patchedMethods.push([event.preventDefault, event.stopPropagation]);
      expect(() => event.preventDefault()).toThrowError(/called during event replay/);
    });
    const event = createClickEvent();

    for (const id of ['click-target-element', 'bubbling-target-element']) {
      const targetElement = getRequiredElementById(id);
      const {eventInfo} = createTestEventInfoWrapper({event, targetElement, isReplay: true});
      dispatcher.dispatch(eventInfo);
    }

    expect(recorder).toEqual([
      'handleClick click-target-element',
      'firstHandleClick bubbling-target-element',
      'secondHandleClick bubbling-target-element',
      'thirdHandleClick bubbling-target-element',
    ]);
    expect(patchedMethods[1]).toEqual(patchedMethods[0]);
  });

  it('dispatches the same event for two apps on one page', () => {
    const recorder: string[] = [];
    const appIds = ['app-1', 'app-2'];
    const container = getRequiredElementById('click-container');
    for (const appId of appIds) {
      bootstrapAppScopedEarlyEventContract(container, appId, ['click'], []);
    }

    getRequiredElementById('click-target-element').click();

    const contracts = appIds.map((appId) => {
      const contract = new EventContract(new EventContractContainer(container));
      contract.addEvent('click');
      contract.replayEarlyEventInfos(getAppScopedQueuedEventInfos(appId));
      clearAppScopedEarlyEventContract(appId);
      return contract;
    });
    contracts.forEach((contract, i) => {
      const dispatcher = new EventDispatcher((event) => {
        const phase = event.eventPhase === EventPhase.REPLAY ? 'replay' : 'live';
        recorder.push(`${appIds[i]} ${phase}`);
      });
      registerDispatcher(contract, dispatcher);
    });

    getRequiredElementById('click-target-element').click();

    expect(recorder).toEqual(['app-1 replay', 'app-2 replay', 'app-1 live', 'app-2 live']);
  });

  describe('bubbling', () => {
    it('dispatches to multiple elements', () => {
      const container = getRequiredElementById('bubbling-container');
      const targetElement = getRequiredElementById('bubbling-target-element');
      const currentTarget = jasmine.createSpy('currentTarget');
      const dispatchDelegate = jasmine
        .createSpy<(event: Event, actionName: string) => void>('dispatchDelegate')
        .and.callFake((event) => {
          currentTarget(event.currentTarget);
        });
      const dispatcher = new EventDispatcher(dispatchDelegate);
      const eventInfoWrapper = createTestEventInfoWrapper({container, targetElement});

      dispatcher.dispatch(eventInfoWrapper.eventInfo);

      expect(dispatchDelegate).toHaveBeenCalledTimes(3);
      expect(dispatchDelegate).toHaveBeenCalledWith(
        eventInfoWrapper.getEvent(),
        'firstHandleClick',
      );
      expect(currentTarget).toHaveBeenCalledWith(
        getRequiredElementById('bubbling-first-action-element'),
      );
      expect(dispatchDelegate).toHaveBeenCalledWith(
        eventInfoWrapper.getEvent(),
        'secondHandleClick',
      );
      expect(currentTarget).toHaveBeenCalledWith(
        getRequiredElementById('bubbling-second-action-element'),
      );
      expect(dispatchDelegate).toHaveBeenCalledWith(
        eventInfoWrapper.getEvent(),
        'thirdHandleClick',
      );
      expect(currentTarget).toHaveBeenCalledWith(
        getRequiredElementById('bubbling-third-action-element'),
      );
    });

    it('dispatches to multiple elements in replay', async () => {
      const container = getRequiredElementById('bubbling-container');
      const targetElement = getRequiredElementById('bubbling-target-element');
      const currentTarget = jasmine.createSpy('currentTarget');
      const dispatchDelegate = jasmine
        .createSpy<(event: Event, actionName: string) => void>('dispatchDelegate')
        .and.callFake((event) => {
          currentTarget(event.currentTarget);
        });
      const dispatcher = new EventDispatcher(dispatchDelegate);
      const eventInfoWrapper = createTestEventInfoWrapper({
        container,
        targetElement,
        isReplay: true,
      });

      dispatcher.dispatch(eventInfoWrapper.eventInfo);

      await Promise.resolve();

      expect(dispatchDelegate).toHaveBeenCalledTimes(3);
      expect(dispatchDelegate).toHaveBeenCalledWith(
        eventInfoWrapper.getEvent(),
        'firstHandleClick',
      );
      expect(currentTarget).toHaveBeenCalledWith(
        getRequiredElementById('bubbling-first-action-element'),
      );
      expect(dispatchDelegate).toHaveBeenCalledWith(
        eventInfoWrapper.getEvent(),
        'secondHandleClick',
      );
      expect(currentTarget).toHaveBeenCalledWith(
        getRequiredElementById('bubbling-second-action-element'),
      );
      expect(dispatchDelegate).toHaveBeenCalledWith(
        eventInfoWrapper.getEvent(),
        'thirdHandleClick',
      );
      expect(currentTarget).toHaveBeenCalledWith(
        getRequiredElementById('bubbling-third-action-element'),
      );
    });

    it('stops dispatch if `stopPropagation` is called', () => {
      const container = getRequiredElementById('bubbling-container');
      const targetElement = getRequiredElementById('bubbling-target-element');
      const currentTarget = jasmine.createSpy('currentTarget');
      const dispatchDelegate = jasmine
        .createSpy<(event: Event, actionName: string) => void>('dispatchDelegate')
        .and.callFake((event) => {
          currentTarget(event.currentTarget);
          event.stopPropagation();
        });
      const dispatcher = new EventDispatcher(dispatchDelegate);
      const eventInfoWrapper = createTestEventInfoWrapper({container, targetElement});

      dispatcher.dispatch(eventInfoWrapper.eventInfo);

      expect(dispatchDelegate).toHaveBeenCalledTimes(1);
      expect(dispatchDelegate).toHaveBeenCalledWith(
        eventInfoWrapper.getEvent(),
        'firstHandleClick',
      );
      expect(currentTarget).toHaveBeenCalledWith(
        getRequiredElementById('bubbling-first-action-element'),
      );
    });

    it('stops dispatch if `stopPropagation` is called in replay', async () => {
      const container = getRequiredElementById('bubbling-container');
      const targetElement = getRequiredElementById('bubbling-target-element');
      const currentTarget = jasmine.createSpy('currentTarget');
      const dispatchDelegate = jasmine
        .createSpy<(event: Event, actionName: string) => void>('dispatchDelegate')
        .and.callFake((event) => {
          currentTarget(event.currentTarget);
          event.stopPropagation();
        });
      const dispatcher = new EventDispatcher(dispatchDelegate);
      const eventInfoWrapper = createTestEventInfoWrapper({
        container,
        targetElement,
        isReplay: true,
      });

      dispatcher.dispatch(eventInfoWrapper.eventInfo);

      await Promise.resolve();

      expect(dispatchDelegate).toHaveBeenCalledTimes(1);
      expect(dispatchDelegate).toHaveBeenCalledWith(
        eventInfoWrapper.getEvent(),
        'firstHandleClick',
      );
      expect(currentTarget).toHaveBeenCalledWith(
        getRequiredElementById('bubbling-first-action-element'),
      );
    });

    it('does not dispatch to a second dispatcher if an earlier one stopped the event', () => {
      const recorder: string[] = [];
      const container = getRequiredElementById('bubbling-container');
      const targetElement = getRequiredElementById('bubbling-target-element');
      const event = createClickEvent();
      const innerAppDispatcher = new EventDispatcher((event, actionName) => {
        recorder.push(`inner ${actionName}`);
        event.stopPropagation();
      });
      const outerAppDispatcher = new EventDispatcher((event, actionName) => {
        recorder.push(`outer ${actionName}`);
      });

      for (const dispatcher of [innerAppDispatcher, outerAppDispatcher]) {
        dispatcher.dispatch(
          createTestEventInfoWrapper({event, container, targetElement}).eventInfo,
        );
      }

      expect(recorder).toEqual(['inner firstHandleClick']);
    });

    it('stops dispatch if `stopImmediatePropagation` is called', () => {
      const container = getRequiredElementById('bubbling-container');
      const targetElement = getRequiredElementById('bubbling-target-element');
      const currentTarget = jasmine.createSpy('currentTarget');
      const dispatchDelegate = jasmine
        .createSpy<(event: Event, actionName: string) => void>('dispatchDelegate')
        .and.callFake((event) => {
          currentTarget(event.currentTarget);
          event.stopImmediatePropagation();
        });
      const dispatcher = new EventDispatcher(dispatchDelegate);
      const eventInfoWrapper = createTestEventInfoWrapper({container, targetElement});

      dispatcher.dispatch(eventInfoWrapper.eventInfo);

      expect(dispatchDelegate).toHaveBeenCalledTimes(1);
      expect(dispatchDelegate).toHaveBeenCalledWith(
        eventInfoWrapper.getEvent(),
        'firstHandleClick',
      );
      expect(currentTarget).toHaveBeenCalledWith(
        getRequiredElementById('bubbling-first-action-element'),
      );
    });
  });
});
