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
  CSP_NONCE,
  InjectionToken,
  PlatformRef,
  Provider,
  Renderer2,
  StaticProvider,
  Type,
  ɵannotateForHydration as annotateForHydration,
  ɵINTERNAL_APPLICATION_ERROR_HANDLER as INTERNAL_APPLICATION_ERROR_HANDLER,
  ɵIS_HYDRATION_DOM_REUSE_ENABLED as IS_HYDRATION_DOM_REUSE_ENABLED,
  ɵSSR_CONTENT_INTEGRITY_MARKER as SSR_CONTENT_INTEGRITY_MARKER,
  ɵstartMeasuring as startMeasuring,
  ɵstopMeasuring as stopMeasuring,
  ɵRuntimeError as RuntimeError,
} from '@angular/core';
import {BootstrapContext} from '@angular/platform-browser';

import {RuntimeErrorCode} from './errors';
import {platformServer} from './server';
import {PlatformState} from './platform_state';
import {BEFORE_APP_SERIALIZED, INITIAL_CONFIG, PlatformConfig} from './tokens';
import {createScript} from './transfer_state';
import {resolveUrl} from './url';

/**
 * Event dispatch (JSAction) script is inlined into the HTML by the build
 * process to avoid extra blocking request on a page. The script looks like this:
 * ```html
 * <script type="text/javascript" id="ng-event-dispatch-contract">...</script>
 * ```
 * This const represents the "id" attribute value.
 */
export const EVENT_DISPATCH_SCRIPT_ID = 'ng-event-dispatch-contract';

interface PlatformOptions extends Omit<PlatformConfig, 'document'> {
  document?: string | Document;
  platformProviders?: Provider[];
}

/**
 * Creates an instance of a server platform (with or without JIT compiler support
 * depending on the `ngJitMode` global const value), using provided options.
 */
function createServerPlatform(options: PlatformOptions): PlatformRef {
  const extraProviders = options.platformProviders ?? [];
  const measuringLabel = 'createServerPlatform';
  startMeasuring(measuringLabel);
  const {document, url} = options;

  const platform = platformServer([
    {
      provide: INITIAL_CONFIG,
      useValue: {
        document,
        url,
      },
    },
    extraProviders,
  ]);

  stopMeasuring(measuringLabel);
  return platform;
}

/**
 * Finds and returns inlined event dispatch script if it exists.
 * See the `EVENT_DISPATCH_SCRIPT_ID` const docs for additional info.
 */
function findEventDispatchScript(doc: Document) {
  return doc.getElementById(EVENT_DISPATCH_SCRIPT_ID);
}

/**
 * Removes inlined event dispatch script if it exists.
 * See the `EVENT_DISPATCH_SCRIPT_ID` const docs for additional info.
 */
function removeEventDispatchScript(doc: Document) {
  findEventDispatchScript(doc)?.remove();
}

/**
 * Annotate nodes for hydration and remove event dispatch script when not needed.
 */
function prepareForHydration(platformState: PlatformState, applicationRef: ApplicationRef): void {
  const measuringLabel = 'prepareForHydration';
  startMeasuring(measuringLabel);
  const environmentInjector = applicationRef.injector;
  const doc = platformState.getDocument();

  if (!environmentInjector.get(IS_HYDRATION_DOM_REUSE_ENABLED, false)) {
    // Hydration is diabled, remove inlined event dispatch script.
    // (which was injected by the build process) from the HTML.
    removeEventDispatchScript(doc);

    return;
  }

  appendSsrContentIntegrityMarker(doc);

  const eventTypesToReplay = annotateForHydration(applicationRef, doc);
  if (eventTypesToReplay.regular.size || eventTypesToReplay.capture.size) {
    insertEventRecordScript(
      environmentInjector.get(APP_ID),
      doc,
      eventTypesToReplay,
      environmentInjector.get(CSP_NONCE, null),
    );
  } else {
    // No events to replay, we should remove inlined event dispatch script
    // (which was injected by the build process) from the HTML.
    removeEventDispatchScript(doc);
  }
  stopMeasuring(measuringLabel);
}

/**
 * Creates a marker comment node and append it into the `<body>`.
 * Some CDNs have mechanisms to remove all comment node from HTML.
 * This behaviour breaks hydration, so we'll detect on the client side if this
 * marker comment is still available or else throw an error
 */
function appendSsrContentIntegrityMarker(doc: Document) {
  // Adding a ng hydration marker comment
  const comment = doc.createComment(SSR_CONTENT_INTEGRITY_MARKER);
  doc.body.firstChild
    ? doc.body.insertBefore(comment, doc.body.firstChild)
    : doc.body.append(comment);
}

/**
 * Adds the `ng-server-context` attribute to host elements of all bootstrapped components
 * within a given application.
 */
function appendServerContextInfo(applicationRef: ApplicationRef) {
  const injector = applicationRef.injector;
  let serverContext = sanitizeServerContext(injector.get(SERVER_CONTEXT, DEFAULT_SERVER_CONTEXT));
  applicationRef.components.forEach((componentRef) => {
    const renderer = componentRef.injector.get(Renderer2);
    const element = componentRef.location.nativeElement;
    if (element) {
      renderer.setAttribute(element, 'ng-server-context', serverContext);
    }
  });
}

function insertEventRecordScript(
  appId: string,
  doc: Document,
  eventTypesToReplay: {regular: Set<string>; capture: Set<string>},
  nonce: string | null,
): void {
  const measuringLabel = 'insertEventRecordScript';
  startMeasuring(measuringLabel);
  const {regular, capture} = eventTypesToReplay;
  const eventDispatchScript = findEventDispatchScript(doc);

  // Note: this is only true when build with the CLI tooling, which inserts the script in the HTML
  if (eventDispatchScript) {
    // This is defined in packages/core/primitives/event-dispatch/contract_binary.ts
    const replayScriptContents =
      `window.__jsaction_bootstrap(` +
      `document.body,` +
      `"${appId}",` +
      `${JSON.stringify(Array.from(regular))},` +
      `${JSON.stringify(Array.from(capture))}` +
      `);`;

    if (nonce) {
      eventDispatchScript.setAttribute('nonce', nonce);
    }

    const replayScript = createScript(doc, replayScriptContents, nonce);

    // Insert replay script right after inlined event dispatch script, since it
    // relies on `__jsaction_bootstrap` to be defined in the global scope.
    eventDispatchScript.after(replayScript);
  }
  stopMeasuring(measuringLabel);
}

/**
 * Renders an Angular application to a string.
 *
 * @private
 *
 * @param platformRef - Reference to the Angular platform.
 * @param applicationRef - Reference to the Angular application.
 * @returns A promise that resolves to the rendered string.
 */
export async function renderInternal(
  platformRef: PlatformRef,
  applicationRef: ApplicationRef,
): Promise<string> {
  if (platformRef.destroyed || applicationRef.destroyed) {
    return '';
  }

  const platformState = platformRef.injector.get(PlatformState);
  prepareForHydration(platformState, applicationRef);
  appendServerContextInfo(applicationRef);

  // Run any BEFORE_APP_SERIALIZED callbacks just before rendering to string.
  const environmentInjector = applicationRef.injector;
  const errorHandler = environmentInjector.get(INTERNAL_APPLICATION_ERROR_HANDLER);
  const callbacks = environmentInjector.get(BEFORE_APP_SERIALIZED, null);
  if (callbacks) {
    const asyncCallbacks: Promise<void>[] = [];
    for (const callback of callbacks) {
      try {
        const callbackResult = callback();
        if (callbackResult) {
          asyncCallbacks.push(callbackResult);
        }
      } catch (e) {
        // Delegate to the application's ErrorHandler so custom handlers
        // (e.g. Sentry) are notified, rather than writing directly to console.
        if (!environmentInjector.destroyed) {
          errorHandler(e);
        }
      }
    }

    if (asyncCallbacks.length) {
      if (platformRef.destroyed || applicationRef.destroyed) {
        void Promise.allSettled(asyncCallbacks);
        return '';
      }

      const settled = await new Promise<PromiseSettledResult<void>[] | null>((resolve) => {
        const unregisterDestroy = applicationRef.onDestroy(() => {
          resolve(null);
        });
        Promise.allSettled(asyncCallbacks).then((results) => {
          unregisterDestroy();
          resolve(results);
        });
      });

      if (settled === null) {
        return '';
      }

      for (const result of settled) {
        if (result.status === 'rejected' && !environmentInjector.destroyed) {
          errorHandler(result.reason);
        }
      }
    }
  }

  if (platformRef.destroyed || applicationRef.destroyed) {
    return '';
  }

  return platformState.renderToString();
}

/**
 * Destroy the application in a macrotask, this allows pending promises to be settled and errors
 * to be surfaced to the users.
 */
function asyncDestroyPlatform(platformRef: PlatformRef): Promise<void> {
  if (platformRef.destroyed) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    setTimeout(() => {
      try {
        if (!platformRef.destroyed) {
          platformRef.destroy();
        }
        resolve();
      } catch (error) {
        reject(error);
      }
    }, 0);
  });
}

/**
 * Specifies the value that should be used if no server context value has been provided.
 */
const DEFAULT_SERVER_CONTEXT = 'other';

/**
 * An internal token that allows providing extra information about the server context
 * (e.g. whether SSR or SSG was used). The value is a string and characters other
 * than [a-zA-Z0-9\-] are removed. See the default value in `DEFAULT_SERVER_CONTEXT` const.
 */
export const SERVER_CONTEXT = new InjectionToken<string>('SERVER_CONTEXT');

/**
 * Sanitizes provided server context:
 * - removes all characters other than a-z, A-Z, 0-9 and `-`
 * - returns `other` if nothing is provided or the string is empty after sanitization
 */
function sanitizeServerContext(serverContext: string): string {
  const context = serverContext.replace(/[^a-zA-Z0-9\-]/g, '');
  return context.length > 0 ? context : DEFAULT_SERVER_CONTEXT;
}

/**
 * Bootstraps an application using provided NgModule and serializes the page content to string.
 *
 * @param moduleType A reference to an NgModule that should be used for bootstrap.
 * @param options Additional configuration for the render operation:
 *  - `document` - the document of the page to render, either as an HTML string or
 *                 as a reference to the `document` instance.
 *  - `url` - the URL for the current render request.
 *  - `extraProviders` - set of platform level providers for the current render request.
 *  - `allowedHosts` - the allowed hosts list for host validation in server-side rendering.
 *                     Entries may include an optional port (for example, `example.com:443`,
 *                     `*.example.com:8443`, `[::1]:4200`, `localhost:*`, or `*:8443`).
 *                     Omitting the port allows any port for that host.
 * @publicApi
 */
export async function renderModule<T>(
  moduleType: Type<T>,
  options: {
    document?: string | Document;
    url?: string;
    extraProviders?: StaticProvider[];
    allowedHosts?: Readonly<string>[];
  },
): Promise<string> {
  const {document, url, extraProviders: platformProviders, allowedHosts} = options;
  validateAllowedHosts(url, allowedHosts);
  const platformRef = createServerPlatform({document, url, platformProviders});
  try {
    const moduleRef = await platformRef.bootstrapModule(moduleType);
    if (platformRef.destroyed || moduleRef.injector.destroyed) {
      return '';
    }
    const applicationRef = moduleRef.injector.get(ApplicationRef);

    const measuringLabel = 'whenStable';
    startMeasuring(measuringLabel);
    // Block until application is stable.
    await applicationRef.whenStable();
    stopMeasuring(measuringLabel);

    return await renderInternal(platformRef, applicationRef);
  } finally {
    await asyncDestroyPlatform(platformRef);
  }
}

/**
 * Bootstraps an instance of an Angular application and renders it to a string.
 *
 * @usageNotes
 *
 * ```ts
 * import { BootstrapContext, bootstrapApplication } from '@angular/platform-browser';
 * import { renderApplication } from '@angular/platform-server';
 * import { ApplicationConfig } from '@angular/core';
 * import { AppComponent } from './app.component';
 *
 * const appConfig: ApplicationConfig = { providers: [...] };
 * const bootstrap = (context: BootstrapContext) =>
 *   bootstrapApplication(AppComponent, config, context);
 * const output = await renderApplication(bootstrap);
 * ```
 *
 * @param bootstrap A method that when invoked returns a promise that returns an `ApplicationRef`
 *     instance once resolved. The method is invoked with an `Injector` instance that
 *     provides access to the platform-level dependency injection context.
 * @param options Additional configuration for the render operation:
 *  - `document` - the document of the page to render, either as an HTML string or
 *                 as a reference to the `document` instance.
 *  - `url` - the URL for the current render request.
 *  - `platformProviders` - the platform level providers for the current render request.
 *  - `allowedHosts` - the allowed hosts list for host validation in server-side rendering.
 *                     Entries may include an optional port (for example, `example.com:443`,
 *                     `*.example.com:8443`, `[::1]:4200`, `localhost:*`, or `*:8443`).
 *                     Omitting the port allows any port for that host.
 *
 * @returns A Promise, that returns serialized (to a string) rendered page, once resolved.
 *
 * @publicApi
 */
export async function renderApplication(
  bootstrap: (context: BootstrapContext) => Promise<ApplicationRef>,
  options: {
    document?: string | Document;
    url?: string;
    platformProviders?: Provider[];
    allowedHosts?: Readonly<string>[];
  },
): Promise<string> {
  const renderAppLabel = 'renderApplication';
  const bootstrapLabel = 'bootstrap';
  const _renderLabel = '_render';
  const {url, allowedHosts} = options;

  validateAllowedHosts(url, allowedHosts);

  startMeasuring(renderAppLabel);
  const platformRef = createServerPlatform(options);
  try {
    startMeasuring(bootstrapLabel);
    const applicationRef = await bootstrap({platformRef});
    stopMeasuring(bootstrapLabel);

    if (platformRef.destroyed || applicationRef.destroyed) {
      return '';
    }

    startMeasuring(_renderLabel);

    const measuringLabel = 'whenStable';
    startMeasuring(measuringLabel);
    // Block until application is stable.
    await applicationRef.whenStable();
    stopMeasuring(measuringLabel);

    const rendered = await renderInternal(platformRef, applicationRef);
    stopMeasuring(_renderLabel);
    return rendered;
  } finally {
    try {
      await asyncDestroyPlatform(platformRef);
    } finally {
      stopMeasuring(renderAppLabel);
    }
  }
}

function validateAllowedHosts(url: string | undefined, allowedHosts: string[] | undefined) {
  if (typeof url !== 'string') {
    return;
  }

  const parsedUrl = resolveUrl(url);
  if (parsedUrl === null) {
    return;
  }

  let effectivePort: string | undefined;

  if (parsedUrl.port) {
    effectivePort = parsedUrl.port;
  } else if (parsedUrl.protocol === 'https:') {
    effectivePort = '443';
  } else if (parsedUrl.protocol === 'http:') {
    effectivePort = '80';
  }

  const allowedHostsSet: ReadonlySet<string> = new Set(
    allowedHosts?.map((host) => host.toLowerCase()),
  );
  if (!isHostAllowed(parsedUrl.hostname, allowedHostsSet, effectivePort)) {
    throw new RuntimeError(
      RuntimeErrorCode.HOST_NOT_ALLOWED,
      typeof ngDevMode === 'undefined' || ngDevMode
        ? `Host ${url} is not allowed. You can configure \`allowedHosts\` option.`
        : url,
    );
  }
}

/**
 * Checks if the hostname (and optional port) is allowed.
 *
 * Entries in `allowedHosts` must be lowercase and may be bare hostnames
 * (e.g., `example.com`, `*.example.com`, `[::1]`), which allow any port, or port-qualified entries
 * (e.g., `example.com:443`, `localhost:4206`, `*.example.com:8443`, `[::1]:4200`, `localhost:*`,
 * `*:8443`, `*:*`), which enforce port matching.
 *
 * @param hostname - The lowercase hostname to check (for example, from `URL.hostname`).
 * @param allowedHosts - A set of lowercase allowed hosts (optionally including `:port`).
 * @param port - Optional port to validate against port-qualified entries.
 * @returns `true` if the hostname is allowed, `false` otherwise.
 * @note Used also in `@angular/ssr`.
 * @private
 */
export function isHostAllowed(
  hostname: string,
  allowedHosts: ReadonlySet<string>,
  port?: string,
): boolean {
  if (allowedHosts.size === 0) {
    return false;
  }

  if (
    allowedHosts.has('*') ||
    allowedHosts.has('*:*') ||
    allowedHosts.has(hostname) ||
    allowedHosts.has(`${hostname}:*`)
  ) {
    return true;
  }

  if (port && (allowedHosts.has(`${hostname}:${port}`) || allowedHosts.has(`*:${port}`))) {
    return true;
  }

  for (const allowedHost of allowedHosts) {
    if (!allowedHost.startsWith('*.')) {
      continue;
    }

    const colonIndex = allowedHost.indexOf(':');
    let domain: string;
    if (colonIndex !== -1) {
      const allowedPort = allowedHost.slice(colonIndex + 1);
      if (allowedPort !== '*' && (!port || allowedPort !== port)) {
        continue;
      }
      domain = allowedHost.slice(1, colonIndex);
    } else {
      domain = allowedHost.slice(1);
    }

    if (hostname.endsWith(domain)) {
      return true;
    }
  }

  return false;
}
