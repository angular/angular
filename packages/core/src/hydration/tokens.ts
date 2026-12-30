/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {InjectionToken} from '../di/injection_token';

/**
 * Internal token that specifies whether DOM reuse logic
 * during hydration is enabled.
 */
export const IS_HYDRATION_DOM_REUSE_ENABLED: InjectionToken<boolean> = new InjectionToken<boolean>(
  typeof ngDevMode === 'undefined' || ngDevMode ? 'IS_HYDRATION_DOM_REUSE_ENABLED' : '',
);

// By default (in client rendering mode), we remove all the contents
// of the host element and render an application after that.
export const PRESERVE_HOST_CONTENT_DEFAULT = false;

/**
 * Internal token that indicates whether host element content should be
 * retained during the bootstrap.
 */
export const PRESERVE_HOST_CONTENT: InjectionToken<boolean> = new InjectionToken<boolean>(
  typeof ngDevMode === 'undefined' || ngDevMode ? 'PRESERVE_HOST_CONTENT' : '',
  {
    factory: () => PRESERVE_HOST_CONTENT_DEFAULT,
  },
);

/**
 * Internal token that indicates whether hydration support for i18n
 * is enabled.
 */
export const IS_I18N_HYDRATION_ENABLED: InjectionToken<boolean> = new InjectionToken<boolean>(
  typeof ngDevMode === 'undefined' || ngDevMode ? 'IS_I18N_HYDRATION_ENABLED' : '',
);

/**
 * Internal token that indicates whether event replay support for SSR
 * is enabled.
 */
export const IS_EVENT_REPLAY_ENABLED: InjectionToken<boolean> = new InjectionToken<boolean>(
  typeof ngDevMode === 'undefined' || ngDevMode ? 'IS_EVENT_REPLAY_ENABLED' : '',
);

export const EVENT_REPLAY_ENABLED_DEFAULT = false;

/**
 * A type of the queue that stores events occurring during the hydration process.
 */
export type EventReplayQueue = {
  event: Event;
  currentTarget: Element;
}[];

export const EVENT_REPLAY_QUEUE: InjectionToken<EventReplayQueue> =
  new InjectionToken<EventReplayQueue>(
    typeof ngDevMode !== 'undefined' && ngDevMode ? 'EVENT_REPLAY_QUEUE' : '',
    {
      factory: () => [],
    },
  );

export interface InitialEventReplayState {
  /** Whether initial early event replay has been scheduled and has not finished yet. */
  pending: boolean;
  /** Blocks whose listener cleanup is deferred until initial event replay finishes. */
  pendingListenerCleanup: Set<string>;
  /** Callback registered by `DehydratedBlockRegistry` to flush deferred listener cleanup. */
  flushPendingListenerCleanup: (() => void) | null;
}

export const INITIAL_EVENT_REPLAY_STATE: InjectionToken<InitialEventReplayState> =
  new InjectionToken<InitialEventReplayState>(
    typeof ngDevMode !== 'undefined' && ngDevMode ? 'INITIAL_EVENT_REPLAY_STATE' : '',
    {
      factory: () => ({
        pending: false,
        pendingListenerCleanup: new Set<string>(),
        flushPendingListenerCleanup: null,
      }),
    },
  );

/**
 * Internal token that indicates whether incremental hydration support
 * is enabled.
 */
export const IS_INCREMENTAL_HYDRATION_ENABLED: InjectionToken<boolean> =
  new InjectionToken<boolean>(
    typeof ngDevMode === 'undefined' || ngDevMode ? 'IS_INCREMENTAL_HYDRATION_ENABLED' : '',
  );

/**
 * A map of DOM elements with `jsaction` attributes grouped by action names.
 */
export const JSACTION_BLOCK_ELEMENT_MAP: InjectionToken<Map<string, Set<Element>>> =
  new InjectionToken<Map<string, Set<Element>>>(
    typeof ngDevMode !== 'undefined' && ngDevMode ? 'JSACTION_BLOCK_ELEMENT_MAP' : '',
    {
      factory: () => new Map<string, Set<Element>>(),
    },
  );

/**
 * Internal token that indicates whether the initial navigation is blocking in the application.
 */
export const IS_ENABLED_BLOCKING_INITIAL_NAVIGATION: InjectionToken<boolean> =
  new InjectionToken<boolean>(
    typeof ngDevMode === 'undefined' || ngDevMode ? 'IS_ENABLED_BLOCKING_INITIAL_NAVIGATION' : '',
  );
