/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  APP_ID,
  ApplicationRef,
  Component,
  destroyPlatform,
  Directive,
  ErrorHandler,
  HostListener,
  inject,
  InjectionToken,
  PendingTasks,
  PLATFORM_ID,
  signal,
  ɵDEHYDRATED_BLOCK_REGISTRY as DEHYDRATED_BLOCK_REGISTRY,
  ɵJSACTION_EVENT_CONTRACT as JSACTION_EVENT_CONTRACT,
  ɵgetDocument as getDocument,
  ɵEVENT_REPLAY_QUEUE as EVENT_REPLAY_QUEUE,
} from '@angular/core';
import {isPlatformBrowser} from '@angular/common';
import {
  bootstrapApplication,
  provideClientHydration,
  withEventReplay,
  withIncrementalHydration,
  withNoIncrementalHydration,
} from '@angular/platform-browser';

import {EventContract, EventPhase} from '@angular/core/primitives/event-dispatch';

import {
  getAppContents,
  hydrate,
  prepareEnvironment,
  prepareEnvironmentAndHydrate,
  resetTViewsFor,
} from './dom_utils';
import {EVENT_DISPATCH_SCRIPT, ssr} from './hydration_utils';
import {EVENT_DISPATCH_SCRIPT_ID} from '../src/utils';

/** Checks whether event dispatch script is present in the generated HTML */
function hasEventDispatchScript(content: string) {
  return content.includes(EVENT_DISPATCH_SCRIPT_ID);
}

/** Checks whether there are any `jsaction` attributes present in the generated HTML */
function hasJSActionAttrs(content: string) {
  return content.includes('jsaction="');
}

/**
 * Enables strict error handler that fails a test
 * if there was an error reported to the ErrorHandler.
 */
function withStrictErrorHandler() {
  class StrictErrorHandler extends ErrorHandler {
    override handleError(error: any): void {
      fail(error);
    }
  }
  return [
    {
      provide: ErrorHandler,
      useClass: StrictErrorHandler,
    },
  ];
}

describe('event replay', () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;

  beforeAll(async () => {
    globalThis.window = globalThis as unknown as Window & typeof globalThis;
    await import('../../core/primitives/event-dispatch/contract_bundle_min.js' as string);
  });

  beforeEach(() => {
    destroyPlatform();
  });

  afterAll(() => {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  });

  afterEach(() => {
    destroyPlatform();
    window._ejsas = {};
  });

  // Issue #67328: post-hydration events must not be replayed
  it('should not replay an event that was already handled by a real DOM listener after component hydration', async () => {
    const onClickSpy = jasmine.createSpy();
    let removeTask: (() => void) | null = null;

    @Component({
      selector: 'app',

      template: `<button id="btn" (click)="onClick()"></button>`,
    })
    class AppComponent {
      constructor() {
        if (isPlatformBrowser(inject(PLATFORM_ID))) {
          removeTask = inject(PendingTasks).add();
        }
      }
      onClick = onClickSpy;
    }

    const hydrationFeatures = () => [withEventReplay()];
    const html = await ssr(AppComponent, {hydrationFeatures});
    const ssrContents = getAppContents(html);
    const doc = getDocument();

    prepareEnvironment(doc, ssrContents);
    resetTViewsFor(AppComponent);

    // Hydrate the component (registers real DOM listeners) but keep app unstable
    const appRef = await hydrate(doc, AppComponent, {hydrationFeatures});
    appRef.tick();

    // Click AFTER hydration: real DOM listener fires once, jsaction also queues it
    const btn = doc.getElementById('btn')!;
    btn.click();

    // Real DOM listener should have fired once
    expect(onClickSpy).toHaveBeenCalledTimes(1);

    // Let the app become stable — triggers whenStable() which kicks off jsaction replay
    removeTask!();
    await appRef.whenStable();
    appRef.tick();

    // Without the fix, jsaction replay fires the handler a second time (count = 2).
    // With the fix, the post-hydration event must not be replayed again (count = 1).
    expect(onClickSpy).toHaveBeenCalledTimes(1);
  });

  it('should work for elements with local refs', async () => {
    const onClickSpy = jasmine.createSpy();

    @Component({
      selector: 'app',

      template: ` <button id="btn" (click)="onClick()" #localRef></button> `,
    })
    class AppComponent {
      onClick = onClickSpy;
    }
    const hydrationFeatures = () => [withEventReplay()];
    const html = await ssr(AppComponent, {hydrationFeatures});
    const ssrContents = getAppContents(html);
    const doc = getDocument();

    prepareEnvironment(doc, ssrContents);
    resetTViewsFor(AppComponent);
    const btn = doc.getElementById('btn')!;
    btn.click();
    const appRef = await hydrate(doc, AppComponent, {hydrationFeatures});
    appRef.tick();
    expect(onClickSpy).toHaveBeenCalled();
  });

  it('stash event listeners should not conflict when multiple apps are bootstrapped', async () => {
    const onClickSpy = jasmine.createSpy();

    @Component({
      selector: 'app',
      template: ` <button id="btn-1" (click)="onClick()"></button> `,
    })
    class AppComponent_1 {
      onClick = onClickSpy;
    }

    @Component({
      selector: 'app-2',

      template: ` <button id="btn-2" (click)="onClick()"></button> `,
    })
    class AppComponent_2 {
      onClick() {}
    }

    const hydrationFeatures = () => [withEventReplay()];
    const docHtml = `
      <html>
      <head></head>
      <body>
        ${EVENT_DISPATCH_SCRIPT}
        <app></app>
        <app-2></app-2>
      </body>
      </html>
    `;
    const html = await ssr(AppComponent_1, {hydrationFeatures, doc: docHtml});
    const ssrContents = getAppContents(html);
    const doc = getDocument();

    prepareEnvironment(doc, ssrContents);
    resetTViewsFor(AppComponent_1);

    const btn = doc.getElementById('btn-1')!;
    btn.click();

    // It's hard to server-side render multiple applications in this
    // particular unit test and hydrate them on the client, so instead,
    // let's render the application with `provideClientHydration` to enable
    // event replay features and ensure the stash event listener is set.
    await bootstrapApplication(AppComponent_2, {
      providers: [
        provideClientHydration(withEventReplay()),
        {provide: APP_ID, useValue: 'random_name'},
      ],
    });

    // Now let's hydrate the second application and ensure that the
    // button click event has been replayed.
    const appRef = await hydrate(doc, AppComponent_1, {hydrationFeatures});
    appRef.tick();

    expect(onClickSpy).toHaveBeenCalled();
  });

  it('should cleanup `window._ejsas[appId]` once app is destroyed', async () => {
    @Component({
      selector: 'app',

      template: ` <button id="btn" (click)="onClick()"></button> `,
    })
    class AppComponent {
      onClick() {}
    }

    const hydrationFeatures = () => [withEventReplay()];
    const html = await ssr(AppComponent, {hydrationFeatures});
    const ssrContents = getAppContents(html);
    const doc = getDocument();

    prepareEnvironment(doc, ssrContents);
    resetTViewsFor(AppComponent);

    const btn = doc.getElementById('btn')!;
    btn.click();

    const appRef = await hydrate(doc, AppComponent, {hydrationFeatures});
    appRef.tick();
    const appId = appRef.injector.get(APP_ID);

    // Important: This is done intentionally because `ApplicationRef` registers
    // `onDestroy` callbacks, and we want to ensure that they execute successfully
    // without resulting in any errors. This is necessary because the bodies of
    // these `onDestroy` callbacks use the `ngServerMode` variable.
    // Prior to setting this flag, the unit test was throwing a "destroyed injector"
    // error — but we weren't capturing it because we hadn't explicitly set the flag to false.
    globalThis['ngServerMode'] = false;
    appRef.destroy();
    globalThis['ngServerMode'] = undefined;

    // This ensure that `_ejsas` for the current application is cleaned up
    // once the application is destroyed.
    expect(window._ejsas![appId]).toBeUndefined();
  });

  it('should stop queueing events in the early event contract once the app is stable', async () => {
    @Component({
      selector: 'app',
      template: ` <button id="btn" (click)="onClick()" (focus)="onFocus()"></button> `,
    })
    class AppComponent {
      onClick() {}
      onFocus() {}
    }

    const hydrationFeatures = () => [withEventReplay()];
    const html = await ssr(AppComponent, {hydrationFeatures});
    const ssrContents = getAppContents(html);
    const doc = getDocument();

    prepareEnvironment(doc, ssrContents);
    resetTViewsFor(AppComponent);
    const earlyJsactionData = window._ejsas!['ng']!;

    const appRef = await hydrate(doc, AppComponent, {hydrationFeatures});
    await appRef.whenStable();

    const btn = doc.getElementById('btn')!;
    btn.click();
    btn.dispatchEvent(new Event('focus'));

    expect(earlyJsactionData.q.length).toBe(0);
  });

  it('should stop queueing events in the early event contract when the app is destroyed before it is stable', async () => {
    @Component({
      selector: 'app',
      template: ` <button id="btn" (click)="onClick()" (focus)="onFocus()"></button> `,
    })
    class AppComponent {
      constructor() {
        if (isPlatformBrowser(inject(PLATFORM_ID))) {
          inject(PendingTasks).add();
        }
      }
      onClick() {}
      onFocus() {}
    }

    const hydrationFeatures = () => [withEventReplay()];
    const html = await ssr(AppComponent, {hydrationFeatures});
    const ssrContents = getAppContents(html);
    const doc = getDocument();

    prepareEnvironment(doc, ssrContents);
    resetTViewsFor(AppComponent);
    const earlyJsactionData = window._ejsas!['ng']!;

    const appRef = await hydrate(doc, AppComponent, {hydrationFeatures});
    globalThis['ngServerMode'] = false;
    appRef.destroy();
    globalThis['ngServerMode'] = undefined;

    doc.body.click();
    doc.body.dispatchEvent(new Event('focus'));

    expect(earlyJsactionData.q.length).toBe(0);
  });

  // Two apps with the same APP_ID both see `_ejsas[appId]` as set, so both enable event
  // replay. The first one to stabilize reads it and clears it. The second one used to crash
  // instead of just skipping replay.
  it('should not crash initEventReplay when two apps share the same APP_ID', async () => {
    const appId = 'shared-app-id';

    @Component({
      selector: 'app',
      template: ` <button id="btn-1" (click)="onClick()"></button> `,
    })
    class AppComponent_1 {
      onClick() {}
    }

    @Component({
      selector: 'app-2',
      template: ` <button id="btn-2" (click)="onClick()"></button> `,
    })
    class AppComponent_2 {
      onClick() {}
    }

    const hydrationFeatures = () => [withEventReplay()];
    const docHtml = `
      <html>
      <head></head>
      <body>
        ${EVENT_DISPATCH_SCRIPT}
        <app></app>
        <app-2></app-2>
      </body>
      </html>
    `;
    const html = await ssr(AppComponent_1, {
      hydrationFeatures,
      doc: docHtml,
      envProviders: [{provide: APP_ID, useValue: appId}],
    });
    const ssrContents = getAppContents(html);
    const doc = getDocument();

    prepareEnvironment(doc, ssrContents);
    resetTViewsFor(AppComponent_1);

    const recorder: string[] = [];
    spyOn(console, 'warn').and.callFake((message: string) => {
      recorder.push(message);
    });

    const onUnhandledRejection = (reason: unknown) => {
      recorder.push(`rejected: ${reason}`);
    };
    process.on('unhandledRejection', onUnhandledRejection);
    try {
      // Start both apps before awaiting either one. If we await the first one alone, it
      // already reaches stability and clears `_ejsas[appId]`, so app 2 never sees the bug.
      const bootstrap1 = hydrate(doc, AppComponent_1, {
        hydrationFeatures,
        envProviders: [{provide: APP_ID, useValue: appId}],
      });
      const bootstrap2 = bootstrapApplication(AppComponent_2, {
        providers: [provideClientHydration(withEventReplay()), {provide: APP_ID, useValue: appId}],
      });
      const [appRef1, appRef2] = await Promise.all([bootstrap1, bootstrap2]);

      await appRef1.whenStable();
      await appRef2.whenStable();
      // Let the internal `whenStable().then(...)` callbacks run before we check for a
      // rejection.
      await Promise.resolve();
      await Promise.resolve();
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }

    // Recorder without the guard:
    // ["rejected: TypeError: Cannot read properties of undefined (reading 'c')"]
    expect(recorder).toEqual([
      `NG0511: Event replay was skipped for APP_ID "${appId}". Another application on this ` +
        `page already consumed the early event contract for this APP_ID. APP_ID must be ` +
        `unique per application when multiple Angular applications share a page.`,
    ]);
  });

  it('should route to the appropriate component with content projection', async () => {
    const outerOnClickSpy = jasmine.createSpy();
    const innerOnClickSpy = jasmine.createSpy();
    @Component({
      selector: 'app-card',
      template: `
        <div class="card">
          <button id="inner-button" (click)="onClick()"></button>
          <ng-content></ng-content>
        </div>
      `,
    })
    class CardComponent {
      onClick = innerOnClickSpy;
    }

    @Component({
      selector: 'app',
      imports: [CardComponent],
      template: `
        <app-card>
          <h2>Card Title</h2>
          <p>This is some card content.</p>
          <button id="outer-button" (click)="onClick()">Click Me</button>
        </app-card>
      `,
    })
    class AppComponent {
      onClick = outerOnClickSpy;
    }
    const hydrationFeatures = () => [withEventReplay()];
    const html = await ssr(AppComponent, {hydrationFeatures});
    const ssrContents = getAppContents(html);
    const doc = getDocument();

    prepareEnvironment(doc, ssrContents);
    resetTViewsFor(AppComponent);
    const outer = doc.getElementById('outer-button')!;
    const inner = doc.getElementById('inner-button')!;
    outer.click();
    inner.click();
    await hydrate(doc, AppComponent, {
      envProviders: [{provide: PLATFORM_ID, useValue: 'browser'}],
      hydrationFeatures,
    });
    expect(outerOnClickSpy).toHaveBeenCalledBefore(innerOnClickSpy);
  });

  describe('host bindings', () => {
    it('should not error when when binding to document:click on a container', async () => {
      const clickSpy = jasmine.createSpy();
      @Directive({
        selector: '[add-listener]',
      })
      class AddGlobalListener {
        @HostListener('document:click')
        handleClick = clickSpy;
      }

      @Component({
        selector: 'app',
        template: ` <ng-container add-listener>
          <button id="click-me">Click me!</button>
        </ng-container>`,
        imports: [AddGlobalListener],
      })
      class AppComponent {}

      const appId = 'custom-app-id';
      const providers = [{provide: APP_ID, useValue: appId}];
      const hydrationFeatures = () => [withEventReplay()];

      const html = await ssr(AppComponent, {envProviders: providers, hydrationFeatures});
      const ssrContents = getAppContents(html);
      const doc = getDocument();

      prepareEnvironment(doc, ssrContents);
      resetTViewsFor(AppComponent);
      const clickMe = doc.getElementById('click-me')!;
      clickMe.click();
      await hydrate(doc, AppComponent, {
        envProviders: [{provide: PLATFORM_ID, useValue: 'browser'}, ...providers],
        hydrationFeatures,
      });

      expect(clickSpy).not.toHaveBeenCalled();
    });

    it('should not error when when binding to window:click on a container', async () => {
      const clickSpy = jasmine.createSpy();
      @Directive({
        selector: '[add-listener]',
      })
      class AddGlobalListener {
        @HostListener('window:click')
        handleClick = clickSpy;
      }

      @Component({
        selector: 'app',
        template: ` <ng-container add-listener>
          <button id="click-me">Click me!</button>
        </ng-container>`,
        imports: [AddGlobalListener],
      })
      class AppComponent {}

      const appId = 'custom-app-id';
      const providers = [{provide: APP_ID, useValue: appId}];
      const hydrationFeatures = () => [withEventReplay()];

      const html = await ssr(AppComponent, {envProviders: providers, hydrationFeatures});
      const ssrContents = getAppContents(html);
      const doc = getDocument();

      prepareEnvironment(doc, ssrContents);
      resetTViewsFor(AppComponent);
      const clickMe = doc.getElementById('click-me')!;
      clickMe.click();
      await hydrate(doc, AppComponent, {
        envProviders: [{provide: PLATFORM_ID, useValue: 'browser'}, ...providers],
        hydrationFeatures,
      });

      expect(clickSpy).not.toHaveBeenCalled();
    });

    it('should not error when when binding to body:click on a container', async () => {
      const clickSpy = jasmine.createSpy();
      @Directive({
        selector: '[add-listener]',
      })
      class AddGlobalListener {
        @HostListener('body:click')
        handleClick = clickSpy;
      }

      @Component({
        selector: 'app',
        template: ` <ng-container add-listener>
          <button id="click-me">Click me!</button>
        </ng-container>`,
        imports: [AddGlobalListener],
      })
      class AppComponent {}

      const appId = 'custom-app-id';
      const providers = [{provide: APP_ID, useValue: appId}];
      const hydrationFeatures = () => [withEventReplay()];

      const html = await ssr(AppComponent, {envProviders: providers, hydrationFeatures});
      const ssrContents = getAppContents(html);
      const doc = getDocument();

      prepareEnvironment(doc, ssrContents);
      resetTViewsFor(AppComponent);
      const clickMe = doc.getElementById('click-me')!;
      clickMe.click();
      await hydrate(doc, AppComponent, {
        envProviders: [{provide: PLATFORM_ID, useValue: 'browser'}, ...providers],
        hydrationFeatures,
      });

      expect(clickSpy).not.toHaveBeenCalled();
    });
  });

  it('should remove jsaction attributes, but continue listening to events.', async () => {
    @Component({
      selector: 'app',

      template: `
        <div (click)="onClick()" id="1">
          <div (click)="onClick()" id="2"></div>
        </div>
      `,
    })
    class SimpleComponent {
      onClick() {}
    }

    const hydrationFeatures = () => [withEventReplay()];
    const html = await ssr(SimpleComponent, {hydrationFeatures});
    const ssrContents = getAppContents(html);
    const doc = getDocument();
    prepareEnvironment(doc, ssrContents);
    const el = doc.getElementById('1')!;
    expect(el.hasAttribute('jsaction')).toBeTrue();
    expect((el.firstChild as Element).hasAttribute('jsaction')).toBeTrue();
    resetTViewsFor(SimpleComponent);
    await hydrate(doc, SimpleComponent, {hydrationFeatures});
    expect(el.hasAttribute('jsaction')).toBeFalse();
    expect((el.firstChild as Element).hasAttribute('jsaction')).toBeFalse();
  });

  it(`should add 'nonce' attribute to event record script when 'ngCspNonce' is provided`, async () => {
    @Component({
      selector: 'app',
      template: `
        <div (click)="onClick()">
          <div (blur)="onClick()"></div>
        </div>
      `,
    })
    class SimpleComponent {
      onClick() {}
    }
    const hydrationFeatures = () => [withEventReplay()];

    const doc =
      `<html><head></head><body>${EVENT_DISPATCH_SCRIPT}` +
      `<app ngCspNonce="{{nonce}}"></app></body></html>`;
    const html = await ssr(SimpleComponent, {doc, hydrationFeatures});
    expect(getAppContents(html)).toContain('<script nonce="{{nonce}}">window.__jsaction_bootstrap');
  });

  it('should not throw an error when app is destroyed before becoming stable', async () => {
    // Spy manually, because we may not be able to retrieve the `Console`
    // after we destroy the application, but we still want to ensure that
    // no error is thrown in the console.
    const errorSpy = spyOn(console, 'error').and.callThrough();
    const logs: string[] = [];

    @Component({
      selector: 'app',

      template: ` <button id="btn" (click)="onClick()"></button> `,
    })
    class AppComponent {
      constructor() {
        const isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
        if (isBrowser) {
          const pendingTasks = inject(PendingTasks);
          // Given that, in a real-world scenario, some APIs add a pending
          // task and don't remove it until the app is destroyed.
          // This could be an HTTP request that contributes to app stability
          // and does not respond until the app is destroyed.
          pendingTasks.add();
        }
      }

      onClick(): void {}
    }
    const html = await ssr(AppComponent);
    const ssrContents = getAppContents(html);
    const doc = getDocument();

    prepareEnvironment(doc, ssrContents);
    resetTViewsFor(AppComponent);
    const btn = doc.getElementById('btn')!;
    btn.click();
    const appRef = await hydrate(doc, AppComponent, {
      hydrationFeatures: () => [withEventReplay()],
    });

    appRef.isStable.subscribe((isStable) => {
      logs.push(`isStable=${isStable}`);
    });

    // Destroy the application before it becomes stable, because we added
    // a task and didn't remove it explicitly.
    appRef.destroy();

    // Wait for a microtask so that `whenStable` resolves.
    await Promise.resolve();

    expect(logs).toEqual([
      'isStable=false',
      // In the end, the application became stable while being destroyed.
      'isStable=true',
    ]);

    // Ensure no error has been logged in the console,
    // such as "injector has already been destroyed."
    expect(errorSpy).not.toHaveBeenCalledWith(/Injector has already been destroyed/);
  });

  describe('bubbling behavior', () => {
    it('should propagate events', async () => {
      const onClickSpy = jasmine.createSpy();
      @Component({
        selector: 'app',

        template: `
          <div id="top" (click)="onClick()">
            <div id="bottom" (click)="onClick()"></div>
          </div>
        `,
      })
      class SimpleComponent {
        onClick = onClickSpy;
      }
      const hydrationFeatures = () => [withEventReplay()];
      const html = await ssr(SimpleComponent, {hydrationFeatures});
      const ssrContents = getAppContents(html);
      const doc = getDocument();

      prepareEnvironment(doc, ssrContents);
      resetTViewsFor(SimpleComponent);
      const bottomEl = doc.getElementById('bottom')!;
      bottomEl.click();
      await hydrate(doc, SimpleComponent, {
        envProviders: [{provide: PLATFORM_ID, useValue: 'browser'}],
        hydrationFeatures,
      });
      expect(onClickSpy).toHaveBeenCalledTimes(2);
      onClickSpy.calls.reset();
      bottomEl.click();
      expect(onClickSpy).toHaveBeenCalledTimes(2);
    });

    it('should not propagate events if stopPropagation is called', async () => {
      @Component({
        selector: 'app',

        template: `
          <div id="top" (click)="onClick($event)">
            <div id="bottom" (click)="onClick($event)"></div>
          </div>
        `,
      })
      class SimpleComponent {
        onClick(e: Event) {
          e.stopPropagation();
        }
      }
      const onClickSpy = spyOn(SimpleComponent.prototype, 'onClick').and.callThrough();
      const hydrationFeatures = () => [withEventReplay()];
      const html = await ssr(SimpleComponent, {hydrationFeatures});
      const ssrContents = getAppContents(html);
      const doc = getDocument();
      prepareEnvironment(doc, ssrContents);
      resetTViewsFor(SimpleComponent);
      const bottomEl = doc.getElementById('bottom')!;
      bottomEl.click();
      await hydrate(doc, SimpleComponent, {hydrationFeatures});
      expect(onClickSpy).toHaveBeenCalledTimes(1);
      onClickSpy.calls.reset();
      bottomEl.click();
      expect(onClickSpy).toHaveBeenCalledTimes(1);
    });

    it('should not have differences in event fields', async () => {
      let currentEvent!: Event;
      let latestTarget: EventTarget | null = null;
      let latestCurrentTarget: EventTarget | null = null;
      @Component({
        selector: 'app',

        template: `
          <div id="top" (click)="onClick($event)">
            <div id="bottom" (click)="onClick($event)"></div>
          </div>
        `,
      })
      class SimpleComponent {
        onClick(event: Event) {
          currentEvent = event;
          latestTarget = event.target;
          latestCurrentTarget = event.currentTarget;
        }
      }

      const hydrationFeatures = () => [withEventReplay()];

      const html = await ssr(SimpleComponent, {hydrationFeatures});
      const ssrContents = getAppContents(html);
      const doc = getDocument();
      prepareEnvironment(doc, ssrContents);
      resetTViewsFor(SimpleComponent);
      const bottomEl = doc.getElementById('bottom')!;
      bottomEl.click();
      await hydrate(doc, SimpleComponent, {
        envProviders: [{provide: PLATFORM_ID, useValue: 'browser'}],
        hydrationFeatures,
      });
      const replayedEvent = currentEvent;
      expect(replayedEvent.target).not.toBeNull();
      expect(replayedEvent.currentTarget).not.toBeNull();
      expect(replayedEvent.eventPhase).toBe(EventPhase.REPLAY);
      bottomEl.click();
      expect(replayedEvent.target).toBe(latestTarget);
      expect(replayedEvent.currentTarget).toBe(latestCurrentTarget);
    });
  });

  describe('event dispatch script', () => {
    it('should not be present on a page when hydration is disabled', async () => {
      @Component({
        selector: 'app',

        template: '<input (click)="onClick()" />',
      })
      class SimpleComponent {
        onClick() {}
      }

      const html = await ssr(SimpleComponent, {enableHydration: false});
      const ssrContents = getAppContents(html);

      expect(hasJSActionAttrs(ssrContents)).toBeFalse();
      expect(hasEventDispatchScript(ssrContents)).toBeFalse();
    });

    it('should not be present on a page if there are no events to replay', async () => {
      @Component({
        selector: 'app',

        template: 'Some text',
      })
      class SimpleComponent {}

      const hydrationFeatures = () => [withEventReplay()];
      const html = await ssr(SimpleComponent, {hydrationFeatures});
      const ssrContents = getAppContents(html);

      expect(hasJSActionAttrs(ssrContents)).toBeFalse();
      expect(hasEventDispatchScript(ssrContents)).toBeFalse();

      resetTViewsFor(SimpleComponent);
      const doc = getDocument();
      await prepareEnvironmentAndHydrate(doc, ssrContents, SimpleComponent, {
        envProviders: [
          {provide: PLATFORM_ID, useValue: 'browser'},
          // This ensures that there are no errors while bootstrapping an application
          // that has no events, but enables Event Replay feature.
          withStrictErrorHandler(),
        ],
        hydrationFeatures,
      });
    });

    it('should not replay mouse events', async () => {
      @Component({
        selector: 'app',

        template: '<div (mouseenter)="doThing()"><div>',
      })
      class SimpleComponent {
        doThing() {}
      }
      const hydrationFeatures = () => [withEventReplay()];

      const html = await ssr(SimpleComponent, {hydrationFeatures});
      const ssrContents = getAppContents(html);

      expect(hasJSActionAttrs(ssrContents)).toBeFalse();
      expect(hasEventDispatchScript(ssrContents)).toBeFalse();
    });

    it('should not be present on a page where event replay is not enabled', async () => {
      @Component({
        selector: 'app',

        template: '<input (click)="onClick()" />',
      })
      class SimpleComponent {
        onClick() {}
      }

      const html = await ssr(SimpleComponent, {
        hydrationFeatures: () => [withNoIncrementalHydration()],
      });
      const ssrContents = getAppContents(html);

      // Expect that there are no JSAction artifacts in the HTML
      // (even though there are events in a template), since event
      // replay is disabled in the config.
      expect(hasJSActionAttrs(ssrContents)).toBeFalse();
      expect(hasEventDispatchScript(ssrContents)).toBeFalse();
    });

    it('should be retained if there are events to replay', async () => {
      @Component({
        selector: 'app',

        template: '<input (click)="onClick()" />',
      })
      class SimpleComponent {
        onClick() {}
      }

      const hydrationFeatures = () => [withEventReplay()];
      const html = await ssr(SimpleComponent, {hydrationFeatures});

      const ssrContents = getAppContents(html);

      expect(hasJSActionAttrs(ssrContents)).toBeTrue();
      expect(hasEventDispatchScript(ssrContents)).toBeTrue();

      // Verify that inlined event delegation script goes first and
      // event contract setup goes second (since it uses some code from
      // the inlined script).
      expect(ssrContents).toContain(
        `<script type="text/javascript" id="ng-event-dispatch-contract"></script>` +
          `<script>window.__jsaction_bootstrap(document.body,"ng",["click"],[]);</script>`,
      );
    });
  });

  describe('event replay queue', () => {
    it('should be empty on init', async () => {
      @Component({
        selector: 'app',

        template: '<input (click)="onClick()" />',
      })
      class SimpleComponent {
        onClick() {}
      }

      const hydrationFeatures = () => [withEventReplay()];
      const html = await ssr(SimpleComponent, {hydrationFeatures});
      const ssrContents = getAppContents(html);
      const doc = getDocument();
      prepareEnvironment(doc, ssrContents);
      resetTViewsFor(SimpleComponent);
      const appRef = await hydrate(doc, SimpleComponent, {hydrationFeatures});
      const queue = appRef.injector.get(EVENT_REPLAY_QUEUE);
      expect(queue.length).toBe(0);
    });

    it('should be different for different apps', async () => {
      @Component({
        selector: 'app',

        template: '<input (click)="onClick()" />',
      })
      class SimpleComponent {
        onClick() {}
      }

      const hydrationFeatures = () => [withEventReplay()];
      const html = await ssr(SimpleComponent, {hydrationFeatures});
      const ssrContents = getAppContents(html);
      const doc = getDocument();
      prepareEnvironment(doc, ssrContents);
      resetTViewsFor(SimpleComponent);

      const appRef1 = await hydrate(doc, SimpleComponent, {hydrationFeatures});
      const queue1 = appRef1.injector.get(EVENT_REPLAY_QUEUE);

      const appRef2 = await hydrate(doc, SimpleComponent, {hydrationFeatures});
      const queue2 = appRef2.injector.get(EVENT_REPLAY_QUEUE);

      expect(queue1).not.toBe(queue2);
    });

    it('should clear the queue after events are replayed', async () => {
      @Component({
        selector: 'app',
        template: `
          @defer (on interaction(trigger)) {
            <div id="content" (click)="onClick()"></div>
          } @placeholder {
            <button id="trigger">Trigger</button>
          }
        `,
      })
      class SimpleComponent {
        onClick() {}
      }

      const hydrationFeatures = () => [withEventReplay()];
      const html = await ssr(SimpleComponent, {hydrationFeatures});
      const ssrContents = getAppContents(html);
      const doc = getDocument();
      prepareEnvironment(doc, ssrContents);
      resetTViewsFor(SimpleComponent);

      const appRef = await hydrate(doc, SimpleComponent, {hydrationFeatures});
      const queue = appRef.injector.get(EVENT_REPLAY_QUEUE);
      const trigger = doc.getElementById('trigger')!;
      // This should queue the event
      trigger.click();

      // Wait for hydration to complete
      await appRef.whenStable();

      // The queue should be cleared after replay/hydration cycle completion
      // Note: We might need to wait for idle/microtasks if the replay is async.
      // But verify expectation:
      // The current implementation requeues if not hydrated.
      // But here we expect it to hydrate.

      // For this test to trigger replay we need to ensure the block hydrates.
      // interaction(trigger) hydrates on click.

      // Check that queue is handled.
      // queue size initially should be 0.
      // After click, it might briefly be 1 if we inspect synchronously?
      // but `triggerHydrationFromBlockName` is called.
      // Eventually it should be empty again.
      // Since `invokeRegisteredReplayListeners` triggers hydration directly and pushes to queue.

      // wait for replay
      const start = Date.now();
      while (queue.length > 0 && Date.now() - start < 1_000) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(queue.length).toBe(0);
    });

    it('should release event queue references on app destroy', async () => {
      let appRef: any;
      const appId = 'app-id-for-memory-test';
      {
        @Component({
          selector: 'app',
          template: '<input (click)="onClick()" />',
        })
        class SimpleComponent {
          onClick() {}
        }

        const providers = [{provide: APP_ID, useValue: appId}];
        const hydrationFeatures = () => [withEventReplay()];
        const html = await ssr(SimpleComponent, {
          hydrationFeatures,
          envProviders: providers,
        });
        const ssrContents = getAppContents(html);
        const doc = getDocument();
        prepareEnvironment(doc, ssrContents);
        resetTViewsFor(SimpleComponent);

        appRef = await hydrate(doc, SimpleComponent, {
          hydrationFeatures,
          envProviders: providers,
        });

        // Access queue to make sure it exists
        const queue = appRef.injector.get(EVENT_REPLAY_QUEUE);
        expect(queue).toBeInstanceOf(Array);

        // Simulate event in queue
        queue.push({event: new Event('click'), currentTarget: doc.createElement('div')});
        expect(queue.length).toBe(1);

        appRef.destroy();
      }

      // Verify global cleanup
      expect(window._ejsas![appId]).toBeUndefined();
    });
  });

  describe('@defer incremental hydration event replay', () => {
    const PENDING_TASK_HOLDER = new InjectionToken<{release: () => void}>('PENDING_TASK_HOLDER');
    const hydrationFeatures = () => [withIncrementalHydration(), withEventReplay()];

    it('should replay a click on a @defer block already hydrating via a non-replay trigger', async () => {
      const shouldHydrate = signal(false);
      const clicks = signal(0);

      @Component({
        selector: 'app',
        template: `
          @defer (hydrate when shouldHydrate()) {
            <button id="r1-btn" type="button" (click)="onClick()">Count: {{ clicks() }}</button>
          }
        `,
      })
      class AppComponent {
        shouldHydrate = shouldHydrate;
        clicks = clicks;
        onClick() {
          clicks.update((n) => n + 1);
        }
      }

      const html = await ssr(AppComponent, {hydrationFeatures});
      const doc = getDocument();
      prepareEnvironment(doc, getAppContents(html));
      resetTViewsFor(AppComponent);

      const appRef = await hydrate(doc, AppComponent, {hydrationFeatures});
      await appRef.whenStable();

      const btn = doc.getElementById('r1-btn')!;
      expect(clicks()).toBe(0);

      shouldHydrate.set(true);
      appRef.tick();
      btn.click();

      await appRef.whenStable();
      expect(clicks()).toBe(1);
    });

    it('should replay an early click before bootstrap on an immediate @defer block', async () => {
      const clicks = signal(0);

      @Component({
        selector: 'app',
        template: `
          @defer (hydrate on immediate) {
            <button id="r2-btn" type="button" (click)="onClick()">Count: {{ clicks() }}</button>
          }
        `,
      })
      class AppComponent {
        clicks = clicks;
        onClick() {
          clicks.update((n) => n + 1);
        }
      }

      const html = await ssr(AppComponent, {hydrationFeatures});
      const doc = getDocument();
      prepareEnvironment(doc, getAppContents(html));
      resetTViewsFor(AppComponent);

      doc.getElementById('r2-btn')!.click();

      const appRef = await hydrate(doc, AppComponent, {hydrationFeatures});
      await appRef.whenStable();

      expect(clicks()).toBe(1);
    });

    it('should replay an early click on an immediate @defer block waiting for another pending task', async () => {
      const clicks = signal(0);

      @Component({
        selector: 'app',
        template: `
          @defer (hydrate on immediate) {
            <button id="r3-btn" type="button" (click)="onClick()">Count: {{ clicks() }}</button>
          }
        `,
      })
      class AppComponent {
        clicks = clicks;
        constructor() {
          if (isPlatformBrowser(inject(PLATFORM_ID))) {
            const holder = inject(PENDING_TASK_HOLDER);
            holder.release = inject(PendingTasks).add();
          }
        }
        onClick() {
          clicks.update((n) => n + 1);
        }
      }

      const html = await ssr(AppComponent, {hydrationFeatures});
      const doc = getDocument();
      prepareEnvironment(doc, getAppContents(html));
      resetTViewsFor(AppComponent);

      doc.getElementById('r3-btn')!.click();

      const holder = {release: () => {}};
      const appRef = await hydrate(doc, AppComponent, {
        hydrationFeatures,
        envProviders: [{provide: PENDING_TASK_HOLDER, useValue: holder}],
      });

      // Wait deterministically for the immediate @defer block to finish rendering
      // and park at `await appRef.whenStable()` while still registered in `hydrating`.
      const registry = appRef.injector.get(DEHYDRATED_BLOCK_REGISTRY);
      expect(registry.hydrating.has('d0')).toBeTrue();
      await registry.hydrating.get('d0')!.promise;
      await Promise.resolve();
      expect(registry.hydrating.has('d0')).toBeTrue();
      expect(clicks()).toBe(0);

      holder.release();
      await appRef.whenStable();

      expect(clicks()).toBe(1);
    });

    it('should preserve early event replay order and stopPropagation while parked at whenStable()', async () => {
      const log: string[] = [];

      @Component({
        selector: 'app',
        template: `
          <div (click)="onParentClick()">
            @defer (hydrate on immediate) {
              <button id="defer-btn" type="button" (click)="onDeferClick($event)">Defer</button>
            }
          </div>
          <button id="eager-btn" type="button" (click)="onEagerClick()">Eager</button>
        `,
      })
      class AppComponent {
        constructor() {
          if (isPlatformBrowser(inject(PLATFORM_ID))) {
            const holder = inject(PENDING_TASK_HOLDER);
            holder.release = inject(PendingTasks).add();
          }
        }
        onParentClick() {
          log.push('parent');
        }
        onDeferClick(event: Event) {
          event.stopPropagation();
          log.push('defer');
        }
        onEagerClick() {
          log.push('eager');
        }
      }

      const html = await ssr(AppComponent, {hydrationFeatures});
      const doc = getDocument();
      prepareEnvironment(doc, getAppContents(html));
      resetTViewsFor(AppComponent);

      doc.getElementById('defer-btn')!.click();
      doc.getElementById('eager-btn')!.click();

      const holder = {release: () => {}};
      const appRef = await hydrate(doc, AppComponent, {
        hydrationFeatures,
        envProviders: [{provide: PENDING_TASK_HOLDER, useValue: holder}],
      });

      const registry = appRef.injector.get(DEHYDRATED_BLOCK_REGISTRY);
      expect(registry.hydrating.has('d0')).toBeTrue();
      await registry.hydrating.get('d0')!.promise;
      await Promise.resolve();
      expect(log).toEqual([]);

      holder.release();
      await appRef.whenStable();

      expect(log).toEqual(['defer', 'eager']);
    });

    it('should still clean up hydrated defer blocks when a replayed listener rethrows via ErrorHandler', async () => {
      const shouldHydrate = signal(false);

      class RethrowingErrorHandler extends ErrorHandler {
        override handleError(error: unknown): void {
          throw error;
        }
      }

      @Component({
        selector: 'app',
        template: `
          @defer (hydrate when shouldHydrate()) {
            <button id="err-btn" type="button" (click)="onClick()">Boom</button>
          }
        `,
      })
      class AppComponent {
        shouldHydrate = shouldHydrate;
        onClick() {
          throw new Error('listener boom');
        }
      }

      const html = await ssr(AppComponent, {hydrationFeatures});
      const doc = getDocument();
      prepareEnvironment(doc, getAppContents(html));
      resetTViewsFor(AppComponent);

      const appRef = await hydrate(doc, AppComponent, {
        hydrationFeatures,
        envProviders: [{provide: ErrorHandler, useClass: RethrowingErrorHandler}],
      });
      await appRef.whenStable();

      const registry = appRef.injector.get(DEHYDRATED_BLOCK_REGISTRY);
      const btn = doc.getElementById('err-btn')!;
      expect(registry.has('d0')).toBeTrue();

      const unhandled: unknown[] = [];
      let resolveRejection!: () => void;
      const rejectionObserved = new Promise<void>((resolve) => {
        resolveRejection = resolve;
      });
      const onRejection = (reason: unknown) => {
        unhandled.push(reason);
        resolveRejection();
      };
      const existingListeners = process.listeners('unhandledRejection');
      process.removeAllListeners('unhandledRejection');
      process.on('unhandledRejection', onRejection);
      try {
        shouldHydrate.set(true);
        appRef.tick();
        btn.click();

        await appRef.whenStable();
        await rejectionObserved;
      } finally {
        process.off('unhandledRejection', onRejection);
        for (const listener of existingListeners) {
          process.on('unhandledRejection', listener);
        }
      }

      expect(unhandled.length).toBe(1);
      expect(registry.has('d0')).toBeFalse();
      expect(registry.hydrating.has('d0')).toBeFalse();
      expect(btn.hasAttribute('ngb')).toBeFalse();
      expect(btn.hasAttribute('jsaction')).toBeFalse();
    });

    it('should not throw NG0205 if a replayed early event listener destroys the app', async () => {
      let destroyed = false;

      @Component({
        selector: 'app',
        template: `<button id="destroy-btn" type="button" (click)="onClick()">Destroy</button>`,
      })
      class AppComponent {
        private readonly appRef = inject(ApplicationRef);
        onClick() {
          destroyed = true;
          this.appRef.destroy();
        }
      }

      const html = await ssr(AppComponent, {hydrationFeatures});
      const doc = getDocument();
      prepareEnvironment(doc, getAppContents(html));
      resetTViewsFor(AppComponent);

      doc.getElementById('destroy-btn')!.click();

      const appRef = await hydrate(doc, AppComponent, {
        hydrationFeatures,
        envProviders: withStrictErrorHandler(),
      });
      await appRef.whenStable();

      expect(destroyed).toBeTrue();
      expect(appRef.destroyed).toBeTrue();
    });

    it('should not clean up the event contract while another defer block is still hydrating or awaiting callbacks', async () => {
      @Component({
        selector: 'app',
        template: `
          @defer (hydrate on immediate) {
            <button id="fast-btn" type="button" (click)="onClick()">Fast</button>
          }
        `,
      })
      class AppComponent {
        onClick() {}
      }

      const html = await ssr(AppComponent, {hydrationFeatures});
      const doc = getDocument();
      prepareEnvironment(doc, getAppContents(html));
      resetTViewsFor(AppComponent);

      doc.getElementById('fast-btn')!.click();

      const cleanUpSpy = spyOn(EventContract.prototype, 'cleanUp').and.callThrough();

      const appRef = await hydrate(doc, AppComponent, {hydrationFeatures});
      const registry = appRef.injector.get(DEHYDRATED_BLOCK_REGISTRY);
      const contract = appRef.injector.get(JSACTION_EVENT_CONTRACT);

      // Simulate another SSR defer block in a lazy route or branch awaiting callbacks.
      registry.awaitParentBlock('d1', () => {});

      await appRef.whenStable();

      expect(contract.instance).toBeDefined();
      expect(cleanUpSpy).not.toHaveBeenCalled();

      // Triggering another cleanup while d1 is still awaiting callbacks must keep contract alive.
      registry.cleanup([]);
      expect(cleanUpSpy).not.toHaveBeenCalled();
    });

    it('should compact disconnected and ngb-stripped entries out of EVENT_REPLAY_QUEUE', async () => {
      const shouldHydrate = signal(false);

      @Component({
        selector: 'app',
        template: `
          @defer (hydrate when shouldHydrate()) {
            <button id="live-btn" type="button" (click)="onClick()">Live</button>
          }
        `,
      })
      class AppComponent {
        shouldHydrate = shouldHydrate;
        onClick() {}
      }

      const html = await ssr(AppComponent, {hydrationFeatures});
      const doc = getDocument();
      prepareEnvironment(doc, getAppContents(html));
      resetTViewsFor(AppComponent);

      const appRef = await hydrate(doc, AppComponent, {hydrationFeatures});
      await appRef.whenStable();

      const queue = appRef.injector.get(EVENT_REPLAY_QUEUE);
      const detachedEl = doc.createElement('button');
      detachedEl.setAttribute('ngb', 'd99');
      const strippedEl = doc.createElement('button');
      doc.body.appendChild(strippedEl);

      queue.push(
        {event: new Event('click'), currentTarget: detachedEl},
        {event: new Event('click'), currentTarget: strippedEl},
      );
      expect(queue.length).toBe(2);

      shouldHydrate.set(true);
      appRef.tick();
      await appRef.whenStable();

      expect(queue.length).toBe(0);
      strippedEl.remove();
    });
  });
});
