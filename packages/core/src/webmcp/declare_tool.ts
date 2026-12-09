/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

// g3-only-start
// import type {WebMCP} from 'webmcp-types';
// type ModelContext = WebMCP.ModelContext;
// type ModelContextTool = WebMCP.ModelContextTool;
// g3-only-end
import type {ModelContext, ModelContextTool} from '../../third_party/webmcp-types'; // 3p-only
import {assertInInjectionContext, inject, Injector, runInInjectionContext} from '../di';
import {DestroyRef} from '../linker';
import type {ToolDescriptor} from './types';

/**
 * Declares a WebMCP tool.
 *
 * The tool is immediately registered and automatically unregistered when
 * the associated injection context is destroyed.
 *
 * The `tool.execute` function is invoked in the injection context of the provided
 * {@link Injector}, or the injection context of `declareExperimentalWebMcpTool` itself.
 *
 * @param tool The tool to register and execute when invoked by an AI agent.
 * @param injector Optional {@link Injector} which will automatically
 *     unregister the tool when destroyed. Defaults to the current injection
 *     context if not provided.
 * @throws NG0203 when called outside an injection context and with no
 *     `injector` argument provided.
 * @experimental
 */
export async function declareExperimentalWebMcpTool<const InputSchema extends object>(
  tool: ToolDescriptor<InputSchema>,
  injector?: Injector,
): Promise<void> {
  // SSR may not have a document yet, so we abort before checking it.
  if (typeof ngServerMode !== 'undefined' && ngServerMode) return;

  // modelContext was moved from `navigator` to `document` in the spec, but we check both for compatibility with different environments.
  const modelContext =
    (globalThis.document as {modelContext?: ModelContext}).modelContext ??
    (globalThis.navigator as unknown as {modelContext?: ModelContext}).modelContext;

  // Verify WebMCP is supported in this client. The typeof check guards against
  // DOM clobbering (e.g. <form id="modelContext">), which would produce a truthy
  // Element instead of a ModelContext object.
  if (!modelContext || typeof modelContext.registerTool !== 'function') return;

  if (typeof ngDevMode !== 'undefined' && ngDevMode) {
    if (!injector) assertInInjectionContext(declareExperimentalWebMcpTool);
  }

  // Inject the `DestroyRef` and `Injector` immediately, so if it fails we abort
  // before causing any side effects.
  const currentInjector = injector ?? inject(Injector);
  const destroyRef = currentInjector.get(DestroyRef);

  // Wrap the input tool with an `AbortSignal` which aborts when the
  // injection context is destroyed.
  const abortCtrl = new AbortController();
  const wrappedTool: ModelContextTool = {
    ...tool,
    execute: (args, client) => {
      // Remove the optional chaining when it is updated to match Chrome 153 spec.
      const signal = client?.signal
        ? AbortSignal.any([abortCtrl.signal, client.signal])
        : abortCtrl.signal;

      return runInInjectionContext(currentInjector, () =>
        tool.execute(args as Parameters<typeof tool.execute>[0], {
          ...client,
          signal,
        }),
      );
    },
  };

  // Unregister when the associated `Injector` is destroyed.
  destroyRef.onDestroy(() => void abortCtrl.abort());

  const registration = modelContext.registerTool(wrappedTool, {signal: abortCtrl.signal});

  // Ask agents to wait for this registration before reading the page's tools, so they
  // don't see a partial list (e.g. while a lazy route registers its tools). This is only
  // a hint and older WebMCP versions don't support it, so we ignore any failure.
  try {
    modelContext.waitForToolsUntil?.(registration);
  } catch {}

  try {
    await registration;
  } catch (error: unknown) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      // This happens when an Injector is created and then immediately destroyed
      // such that the onDestroy above gets called before registerTool resolves
      // We don't mind swallowing the error in this case.
      return;
    }
    throw error;
  }
}
