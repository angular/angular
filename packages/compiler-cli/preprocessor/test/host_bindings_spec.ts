/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {buildHostMetadata, type HostBindingDiagnosticsContext} from '../src/compiler-utils.js';
import {ErrorCode} from '../src/error_code.js';
import {
  ExpressionValueKindMetadata,
  type HostBindingMetadata,
  type HostListenerMetadata,
  type NgDiagnostic,
} from '../src/types.js';
import {runPipeline, type TestFile} from './utils.js';

function makeTsconfig(
  fileNames: string[],
  angularCompilerOptions: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    compilerOptions: {
      target: 'es2022',
      module: 'esnext',
      moduleResolution: 'bundler',
      experimentalDecorators: true,
    },
    files: fileNames.map((f) => (f.startsWith('/') ? f.slice(1) : f)),
    angularCompilerOptions,
  });
}

async function compileFiles(
  files: Record<string, string>,
  options: {
    optimize?: boolean;
    angularCompilerOptions?: Record<string, unknown>;
  } = {},
): Promise<{outputs: Map<string, string>; diagnostics: NgDiagnostic[]}> {
  const testFiles: TestFile[] = [
    {
      path: '/tsconfig.json',
      content: makeTsconfig(Object.keys(files), options.angularCompilerOptions),
    },
    ...Object.entries(files).map(([p, content]) => ({
      path: p.startsWith('/') ? p : `/${p}`,
      content,
    })),
  ];

  const rawOutputs = await runPipeline(testFiles, {
    optimize: options.optimize ?? true,
    format: false,
  });

  const outputs = new Map<string, string>();
  let diagnostics: NgDiagnostic[] = [];
  for (const out of rawOutputs) {
    outputs.set(out.path, out.content);
    if (out.path.endsWith('.ngdiag.json')) {
      diagnostics = (JSON.parse(out.content) as {diagnostics: NgDiagnostic[]}).diagnostics;
    }
  }
  return {outputs, diagnostics};
}

function makeHostBinding(memberName: string, hostPropertyName?: string): HostBindingMetadata {
  const span = {start: 0, end: 1};
  return {
    memberName: {kind: ExpressionValueKindMetadata.Identifier, text: memberName, sourceSpan: span},
    arguments:
      hostPropertyName !== undefined
        ? [
            {
              kind: ExpressionValueKindMetadata.String,
              text: hostPropertyName,
              sourceSpan: span,
            },
          ]
        : [],
    hostPropertyName,
    decoratorSpan: span,
    memberSpan: span,
    isAccessor: false,
  };
}

function makeHostListener(
  methodName: string,
  resolvedEventName: string,
  runtimeArgs?: string[],
): HostListenerMetadata {
  const span = {start: 0, end: 1};
  return {
    methodName: {kind: ExpressionValueKindMetadata.Identifier, text: methodName, sourceSpan: span},
    eventName: {
      kind: ExpressionValueKindMetadata.String,
      text: resolvedEventName,
      sourceSpan: span,
    },
    resolvedEventName,
    args: (runtimeArgs ?? []).map((text) => ({
      kind: ExpressionValueKindMetadata.String,
      text,
      sourceSpan: span,
    })),
    runtimeArgs,
    decoratorSpan: span,
    memberSpan: span,
  };
}

describe('host binding and listener metadata parity', () => {
  it('assigns bracketed, parenthesized, and unclosed @HostBinding names directly as property bindings', async () => {
    const {outputs, diagnostics} = await compileFiles({
      '/test.ts': `
        import {Component, HostBinding} from '@angular/core';

        @Component({
          selector: 'bracketed-class',
          template: '',
        })
        export class BracketedClassCmp {
          @HostBinding('[class.active]') isActive = true;
        }

        @Component({
          selector: 'paren-binding',
          template: '',
        })
        export class ParenBindingCmp {
          @HostBinding('(click)') onClickProp = 'val';
        }

        @Component({
          selector: 'unclosed-binding',
          template: '',
        })
        export class UnclosedBindingCmp {
          @HostBinding('[unclosed') unclosedProp = 'val';
        }

        @Component({
          selector: 'normal-class',
          template: '',
        })
        export class NormalClassCmp {
          @HostBinding('class.active') isActive = true;
        }
      `,
    });

    expect(diagnostics.filter((d) => d.code === ErrorCode.HOST_BINDING_PARSE_ERROR)).toEqual([]);
    const content = outputs.get('/out/test.ts')!;

    // @HostBinding('[class.active]') must emit ɵɵdomProperty('[class.active]', ...),
    // NOT ɵɵclassProp('active', ...).
    const bracketedDef = content.slice(
      content.indexOf('class BracketedClassCmp'),
      content.indexOf('class ParenBindingCmp'),
    );
    expect(bracketedDef).toContain("i0.ɵɵdomProperty('[class.active]',ctx.isActive)");
    expect(bracketedDef).not.toContain('ɵɵclassProp');
    expect(bracketedDef).toContain('hostVars: 1');

    // @HostBinding('(click)') must emit a property binding, NOT a host listener.
    const parenDef = content.slice(
      content.indexOf('class ParenBindingCmp'),
      content.indexOf('class UnclosedBindingCmp'),
    );
    expect(parenDef).toContain("i0.ɵɵdomProperty('(click)',ctx.onClickProp)");
    expect(parenDef).not.toContain('ɵɵlistener');

    // @HostBinding('[unclosed') must emit a property binding, NOT a static attribute.
    const unclosedDef = content.slice(
      content.indexOf('class UnclosedBindingCmp'),
      content.indexOf('class NormalClassCmp'),
    );
    expect(unclosedDef).toContain("i0.ɵɵdomProperty('[unclosed',ctx.unclosedProp)");
    expect(unclosedDef).not.toContain('hostAttrs');

    // Normal @HostBinding('class.active') continues to emit ɵɵclassProp('active', ...).
    const normalDef = content.slice(content.indexOf('class NormalClassCmp'));
    expect(normalDef).toContain("i0.ɵɵclassProp('active',ctx.isActive)");
    expect(normalDef).not.toContain('ɵɵdomProperty');
  });

  it('lets @HostBinding and @HostListener override matching entries from host metadata', async () => {
    const {outputs, diagnostics} = await compileFiles({
      '/test.ts': `
        import {Directive, HostBinding, HostListener} from '@angular/core';

        @Directive({
          selector: '[overrideDir]',
          host: {
            '[title]': 'fromHost',
            '(click)': 'fromHostClick()',
          },
        })
        export class OverrideDir {
          fromHost = 'host';

          @HostBinding('title') prop = 'decorator';

          fromHostClick() {}

          @HostListener('click', ['$event'])
          onDecoratorClick(_e: Event) {}
        }
      `,
    });

    expect(diagnostics).toEqual([]);
    const content = outputs.get('/out/test.ts')!;

    expect(content).toContain("i0.ɵɵdomProperty('title',ctx.prop)");
    expect(content).not.toContain('ctx.fromHost');
    expect(content).toContain('ctx.onDecoratorClick($event)');
    expect(content).not.toContain('ctx.fromHostClick');
  });

  it('matches ngtsc host metadata format in partial compilation mode', async () => {
    const {outputs, diagnostics} = await compileFiles(
      {
        '/test.ts': `
          import {Directive, HostBinding, HostListener} from '@angular/core';

          @Directive({selector: '[partialHost]'})
          export class PartialHostDir {
            @HostBinding('[class.active]') isActive = true;

            @HostListener('click', ['$event', '$event.target'])
            onClick(_e: Event, _t: EventTarget | null) {}
          }
        `,
      },
      {angularCompilerOptions: {compilationMode: 'partial'}},
    );

    expect(diagnostics.filter((d) => d.code === ErrorCode.HOST_BINDING_PARSE_ERROR)).toEqual([]);
    const content = outputs.get('/out/test.ts')!;

    expect(content).toContain("properties: {'[class.active]': 'this.isActive'}");
    expect(content).toContain("listeners: {'click': 'onClick($event,$event.target)'}");
  });

  describe('buildHostMetadata', () => {
    it('does not re-parse @HostBinding or @HostListener keys through parseHostBindings', () => {
      const result = buildHostMetadata(
        [
          {key: '[foo]', value: 'hostFoo'},
          {key: '(click)', value: 'hostClick()'},
          {key: 'role', value: 'button'},
        ],
        [
          makeHostBinding('isActive', '[class.active]'),
          makeHostBinding('clickProp', '(click)'),
          makeHostBinding('unclosedProp', '[unclosed'),
          makeHostBinding('bracketedOnClick', '[onclick]'),
          makeHostBinding('decoratorFoo', 'foo'),
        ],
        [
          makeHostListener('onClick', 'click', ['$event', '$event.target']),
          makeHostListener('onParenEvent', '(custom)'),
        ],
        'TestDir',
      );

      expect(result.properties).toEqual({
        'foo': 'this.decoratorFoo',
        '[class.active]': 'this.isActive',
        '(click)': 'this.clickProp',
        '[unclosed': 'this.unclosedProp',
        '[onclick]': 'this.bracketedOnClick',
      });
      expect(result.listeners).toEqual({
        'click': 'onClick($event,$event.target)',
        '(custom)': 'onParenEvent()',
      });
      expect(Object.keys(result.attributes)).toEqual(['role']);
    });

    it('reports NG5001 for disallowed @HostBinding with diagCtx and throws without diagCtx', () => {
      const diagnostics: NgDiagnostic[] = [];
      const diagCtx: HostBindingDiagnosticsContext = {
        filePath: '/test.ts',
        diagnostics,
      };

      const withDiag = buildHostMetadata(
        [],
        [makeHostBinding('bad', 'onclick'), makeHostBinding('ok', 'title')],
        [],
        'TestDir',
        diagCtx,
      );

      expect(diagnostics.length).toBe(1);
      expect(diagnostics[0].code).toBe(ErrorCode.HOST_BINDING_PARSE_ERROR);
      expect(withDiag.properties).toEqual({title: 'this.ok'});

      expect(() =>
        buildHostMetadata([], [makeHostBinding('bad', 'onclick')], [], 'TestDir'),
      ).toThrowError(/Failed to parse host bindings for TestDir/);
    });

    it('preserves valid @HostBinding entries when the host object itself fails verification', () => {
      const diagnostics: NgDiagnostic[] = [];
      const diagCtx: HostBindingDiagnosticsContext = {
        filePath: '/test.ts',
        diagnostics,
      };

      const result = buildHostMetadata(
        [{key: '(click)', value: 'broken(('}],
        [makeHostBinding('isActive', 'class.active')],
        [],
        'TestDir',
        diagCtx,
      );

      expect(diagnostics.length).toBe(1);
      expect(diagnostics[0].code).toBe(ErrorCode.HOST_BINDING_PARSE_ERROR);
      expect(result.listeners).toEqual({});
      expect(result.properties).toEqual({'class.active': 'this.isActive'});
    });
  });
});
