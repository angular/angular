/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type {ModelContextTool} from '../../third_party/webmcp-types';
import {inject, Injectable, Injector, runInInjectionContext} from '../../src/di';
import {declareExperimentalWebMcpTool} from '../../src/webmcp/declare_tool';
import {Execute} from '../../src/webmcp/types';
import {RuntimeErrorCode} from '../../src/errors';
import {installWebMcpMock, ModelContextMock, uninstallWebMcpMock} from '@angular/private/testing';

// Whether or not the input type is `any`.
type IsAny<T> = 0 extends 1 & T ? true : false;

// Whether or not the type has an index signature.
type HasIndexSignature<T> = string extends keyof T ? true : false;

describe('declareExperimentalWebMcpTool', () => {
  let modelContext: ModelContextMock;

  beforeEach(() => {
    modelContext = installWebMcpMock();
  });

  afterEach(() => {
    uninstallWebMcpMock();
  });

  it('should register a tool', async () => {
    const execute = jasmine.createSpy<Execute>('execute').and.returnValue({
      content: [{type: 'text', text: 'Hello!'}],
    });

    await declareExperimentalWebMcpTool(
      {
        name: 'testTool',
        description: 'A test tool',
        inputSchema: {
          type: 'object',
          properties: {
            arg: {type: 'string'},
          },
        },
        execute,
      },
      Injector.create({providers: []}),
    );

    expect(await modelContext.getTools()).toEqual([jasmine.objectContaining({name: 'testTool'})]);

    const result = await modelContext.executeTool({name: 'testTool'}, {arg: 'foo'});
    expect(execute).toHaveBeenCalledOnceWith({arg: 'foo'}, jasmine.anything());
    expect(JSON.parse(result)).toEqual({
      content: [{type: 'text', text: 'Hello!'}],
    });
  });

  it('should throw if the tool is already registered', async () => {
    const injector = Injector.create({providers: []});

    await declareExperimentalWebMcpTool(
      {
        name: 'testTool',
        description: 'A test tool',
        inputSchema: {type: 'object', properties: {}},
        execute: async () => ({content: []}),
      },
      injector,
    );

    await expectAsync(
      declareExperimentalWebMcpTool(
        {
          name: 'testTool',
          description: 'Another test tool',
          inputSchema: {type: 'object', properties: {}},
          execute: async () => ({content: []}),
        },
        injector,
      ),
    ).toBeRejectedWithError(/already registered/);
  });

  it('should unregister the tool when its `Injector` is destroyed', async () => {
    const injector = Injector.create({providers: []});

    await declareExperimentalWebMcpTool(
      {
        name: 'testTool',
        description: 'A test tool',
        inputSchema: {type: 'object', properties: {}},
        execute: async () => ({content: []}),
      },
      injector,
    );

    expect(await modelContext.getTools()).toEqual([jasmine.objectContaining({name: 'testTool'})]);

    injector.destroy();

    expect(await modelContext.getTools()).toEqual([]);
  });

  it('should unregister the tool when its injection context is destroyed and no `injector` is provided', async () => {
    const injector = Injector.create({providers: []});

    await runInInjectionContext(injector, async () => {
      await declareExperimentalWebMcpTool({
        name: 'testTool',
        description: 'A test tool',
        inputSchema: {type: 'object', properties: {}},
        execute: async () => ({content: []}),
      });
    });

    expect(await modelContext.getTools()).toEqual([jasmine.objectContaining({name: 'testTool'})]);

    injector.destroy();

    expect(await modelContext.getTools()).toEqual([]);
  });

  it('should throw when called outside an injection context and no `injector` is provided', async () => {
    await expectAsync(
      declareExperimentalWebMcpTool({
        name: 'testTool',
        description: 'A test tool',
        inputSchema: {type: 'object', properties: {}},
        execute: async () => ({content: []}),
      }),
    ).toBeRejectedWith(
      jasmine.objectContaining({code: RuntimeErrorCode.MISSING_INJECTION_CONTEXT}),
    );
  });

  it('should pass an `AbortSignal` to the tool and abort it when the injector is destroyed', async () => {
    const injector = Injector.create({providers: []});
    const execute = jasmine.createSpy<Execute>('execute').and.returnValue({content: []});

    await declareExperimentalWebMcpTool(
      {
        name: 'testTool',
        description: 'A test tool',
        inputSchema: {type: 'object', properties: {}},
        execute,
      },
      injector,
    );

    await modelContext.executeTool({name: 'testTool'});
    const [, {signal}] = execute.calls.first().args;
    expect(signal.aborted).toBeFalse();

    injector.destroy();
    expect(signal.aborted).toBeTrue();
  });

  it('should pass an `AbortSignal` to the tool and abort it when the client signal aborts', async () => {
    const injector = Injector.create({providers: []});
    const execute = jasmine.createSpy<Execute>('execute').and.returnValue({content: []});

    const registerToolSpy = spyOn(modelContext, 'registerTool').and.callThrough();

    await declareExperimentalWebMcpTool(
      {
        name: 'testTool',
        description: 'A test tool',
        inputSchema: {type: 'object', properties: {}},
        execute,
      },
      injector,
    );

    const wrappedTool = registerToolSpy.calls.first().args[0] as ModelContextTool;

    const clientAbortCtrl = new AbortController();
    await wrappedTool.execute({}, {signal: clientAbortCtrl.signal});

    const [, {signal}] = execute.calls.first().args;
    expect(signal.aborted).toBeFalse();

    clientAbortCtrl.abort();
    expect(signal.aborted).toBeTrue();
  });

  it('should ask agents to wait for the tool registration', async () => {
    const registerToolSpy = spyOn(modelContext, 'registerTool').and.callThrough();
    const waitForToolsUntilSpy = spyOn(modelContext, 'waitForToolsUntil');

    await declareExperimentalWebMcpTool(
      {
        name: 'testTool',
        description: 'A test tool',
        inputSchema: {type: 'object', properties: {}},
        execute: async () => ({content: []}),
      },
      Injector.create({providers: []}),
    );

    expect(waitForToolsUntilSpy).toHaveBeenCalledOnceWith(
      registerToolSpy.calls.first().returnValue,
    );
  });

  it('should register the tool when `waitForToolsUntil` is not supported', async () => {
    Object.defineProperty(modelContext, 'waitForToolsUntil', {value: undefined});

    await declareExperimentalWebMcpTool(
      {
        name: 'testTool',
        description: 'A test tool',
        inputSchema: {type: 'object', properties: {}},
        execute: async () => ({content: []}),
      },
      Injector.create({providers: []}),
    );

    expect(await modelContext.getTools()).toEqual([jasmine.objectContaining({name: 'testTool'})]);
  });

  it('should register the tool when `waitForToolsUntil` throws', async () => {
    spyOn(modelContext, 'waitForToolsUntil').and.throwError(
      new DOMException('The document is not fully active.', 'InvalidStateError'),
    );

    await declareExperimentalWebMcpTool(
      {
        name: 'testTool',
        description: 'A test tool',
        inputSchema: {type: 'object', properties: {}},
        execute: async () => ({content: []}),
      },
      Injector.create({providers: []}),
    );

    expect(await modelContext.getTools()).toEqual([jasmine.objectContaining({name: 'testTool'})]);
  });

  it('should run `execute` in an injection context', async () => {
    @Injectable()
    class TestService {}

    const injector = Injector.create({
      providers: [TestService],
    });

    let injectedService!: TestService;
    await declareExperimentalWebMcpTool(
      {
        name: 'testTool',
        description: 'A test tool',
        inputSchema: {type: 'object', properties: {}},
        execute: () => {
          injectedService = inject(TestService);
          return {content: [{type: 'text', text: ''}]};
        },
      },
      injector,
    );

    await modelContext.executeTool({name: 'testTool'});

    expect(injectedService).toBeInstanceOf(TestService);
  });

  it('should infer correct types from schema', () => {
    // Type-only test, only needs to compile, not execute.
    () => {
      declareExperimentalWebMcpTool(
        {
          name: 'testTool',
          description: 'A test tool',
          inputSchema: {
            type: 'object',
            properties: {
              foo: {type: 'string'},
              bar: {type: 'number'},
            },
            required: ['foo'],
            additionalProperties: false,
          },
          outputSchema: {
            type: 'object',
            properties: {
              success: {type: 'boolean'},
            },
          },
          execute: (args) => {
            // Verify assignability.
            const _assignable: {foo?: string; bar?: number} = args;
            const _assignFromHardCoded: typeof args = {foo: '', bar: 0};

            // Explicitly reject `any`.
            const _fooNotAny: IsAny<typeof args.foo> = false;
            const _barNotAny: IsAny<typeof args.bar> = false;

            // Explicitly reject index signature. (`{[x: string]: unknown}`)
            const _noIndexSignature: HasIndexSignature<typeof args> = false;

            return {content: []};
          },
        },
        Injector.create({providers: []}),
      );
    };

    expect().nothing();
  });
});
