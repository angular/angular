/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {runPipeline, TestFile} from './utils.js';

function makeTsconfig(
  fileNames: string[],
  compilerOptions: Record<string, unknown> = {},
  angularCompilerOptions: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    compilerOptions: {
      target: 'es2022',
      module: 'esnext',
      moduleResolution: 'bundler',
      experimentalDecorators: true,
      ...compilerOptions,
    },
    files: fileNames.map((f) => (f.startsWith('/') ? f.slice(1) : f)),
    angularCompilerOptions,
  });
}

async function compileFiles(
  files: Record<string, string>,
  options: {
    optimize?: boolean;
    compilerOptions?: Record<string, unknown>;
    angularCompilerOptions?: Record<string, unknown>;
    errors?: string[];
  } = {},
): Promise<Map<string, string>> {
  const testFiles: TestFile[] = [
    {
      path: '/tsconfig.json',
      content: makeTsconfig(
        Object.keys(files),
        options.compilerOptions,
        options.angularCompilerOptions,
      ),
    },
    ...Object.entries(files).map(([p, content]) => ({
      path: p.startsWith('/') ? p : `/${p}`,
      content,
    })),
  ];

  const outputs = await runPipeline(testFiles, {
    optimize: options.optimize ?? true,
    format: false,
    errors: options.errors,
  });

  const map = new Map<string, string>();
  for (const out of outputs) {
    map.set(out.path, out.content);
  }
  return map;
}

describe('ɵsetClassMetadata placement with non-Angular decorators', () => {
  it('emits ɵsetClassMetadata after the class when a custom class decorator is present', async () => {
    const outputs = await compileFiles({
      '/test.ts': `
        import {Component} from '@angular/core';

        function CustomClassDecorator(): ClassDecorator {
          return (target) => target;
        }

        @CustomClassDecorator()
        @Component({
          selector: 'decorated-cmp',
          template: '',
        })
        export class DecoratedCmp {}
      `,
    });

    const content = outputs.get('/out/test.ts')!;
    expect(content).not.toContain('static {');
    expect(content).toContain(
      "((): any => {\n  (((typeof ngDevMode === 'undefined') || ngDevMode) && i0.ɵsetClassMetadata(DecoratedCmp,",
    );
  });

  it('emits ɵsetClassMetadata after the class for a non-Angular instance method decorator', async () => {
    const outputs = await compileFiles({
      '/test.ts': `
        import {Component} from '@angular/core';

        function Debounce(_ms: number): MethodDecorator {
          return () => {};
        }

        @Component({
          selector: 'debounced-cmp',
          template: '',
        })
        export class DebouncedCmp {
          @Debounce(500)
          onInput() {}
        }
      `,
    });

    const content = outputs.get('/out/test.ts')!;
    expect(content).not.toContain('static {');
    expect(content).toContain(
      "((): any => {\n  (((typeof ngDevMode === 'undefined') || ngDevMode) && i0.ɵsetClassMetadata(DebouncedCmp,",
    );
  });

  it('emits ɵsetClassMetadata after the class for a bare non-call member decorator', async () => {
    const outputs = await compileFiles({
      '/test.ts': `
        import {Injectable} from '@angular/core';

        function Microtask(_target: object, _key: string, descriptor: PropertyDescriptor) {
          return descriptor;
        }

        @Injectable()
        export class MicrotaskService {
          @Microtask
          schedule() {}
        }
      `,
    });

    const content = outputs.get('/out/test.ts')!;
    expect(content).not.toContain('static {');
    expect(content).toContain(
      "((): any => {\n  (((typeof ngDevMode === 'undefined') || ngDevMode) && i0.ɵsetClassMetadata(MicrotaskService,",
    );
  });

  it('emits ɵsetClassMetadata after the class for non-Angular property, getter, and accessor decorators', async () => {
    const outputs = await compileFiles({
      '/test.ts': `
        import {Component} from '@angular/core';

        function CustomProp(): PropertyDecorator {
          return () => {};
        }
        function Memoize(): MethodDecorator {
          return () => {};
        }
        function CustomAccessor(): any {
          return () => {};
        }

        @Component({selector: 'prop-cmp', template: ''})
        export class PropCmp {
          @CustomProp() value = 1;
        }

        @Component({selector: 'getter-cmp', template: ''})
        export class GetterCmp {
          @Memoize() get computed() { return 1; }
        }

        @Component({selector: 'accessor-cmp', template: ''})
        export class AccessorCmp {
          @CustomAccessor() accessor state = 1;
        }
      `,
    });

    const content = outputs.get('/out/test.ts')!;
    expect(content).not.toContain('static {');
    expect(content).toContain('i0.ɵsetClassMetadata(PropCmp,');
    expect(content).toContain('i0.ɵsetClassMetadata(GetterCmp,');
    expect(content).toContain('i0.ɵsetClassMetadata(AccessorCmp,');
  });

  it('emits ɵsetClassMetadata after the class for static and computed-key non-Angular member decorators', async () => {
    const outputs = await compileFiles({
      '/test.ts': `
        import {Component} from '@angular/core';

        const SYM = Symbol('sym');
        function Custom(): any {
          return () => {};
        }

        @Component({selector: 'static-cmp', template: ''})
        export class StaticMemberCmp {
          @Custom() static count = 0;
        }

        @Component({selector: 'computed-cmp', template: ''})
        export class ComputedKeyCmp {
          @Custom() [SYM]() {}
        }
      `,
    });

    const content = outputs.get('/out/test.ts')!;
    expect(content).not.toContain('static {');
    expect(content).toContain('i0.ɵsetClassMetadata(StaticMemberCmp,');
    expect(content).toContain('i0.ɵsetClassMetadata(ComputedKeyCmp,');
  });

  it('emits ɵsetClassMetadata after the class for a non-Angular constructor parameter decorator', async () => {
    const outputs = await compileFiles({
      '/test.ts': `
        import {Injectable} from '@angular/core';

        function CustomParam(): ParameterDecorator {
          return () => {};
        }

        export class Dep {}

        @Injectable()
        export class CtorParamService {
          constructor(@CustomParam() readonly dep: Dep) {}
        }
      `,
    });

    const content = outputs.get('/out/test.ts')!;
    expect(content).not.toContain('static {');
    expect(content).toContain(
      "((): any => {\n  (((typeof ngDevMode === 'undefined') || ngDevMode) && i0.ɵsetClassMetadata(CtorParamService,",
    );
  });

  it('emits ɵsetClassMetadata after the class for a non-Angular method or setter parameter decorator', async () => {
    const outputs = await compileFiles({
      '/test.ts': `
        import {Component} from '@angular/core';

        function CustomParam(): ParameterDecorator {
          return () => {};
        }

        @Component({selector: 'method-param-cmp', template: ''})
        export class MethodParamCmp {
          update(@CustomParam() value: string) {}
        }

        @Component({selector: 'setter-param-cmp', template: ''})
        export class SetterParamCmp {
          set value(@CustomParam() v: string) {}
        }
      `,
    });

    const content = outputs.get('/out/test.ts')!;
    expect(content).not.toContain('static {');
    expect(content).toContain('i0.ɵsetClassMetadata(MethodParamCmp,');
    expect(content).toContain('i0.ɵsetClassMetadata(SetterParamCmp,');
  });

  it('emits ɵsetClassMetadata after the class for non-Angular member decorators in local mode', async () => {
    const outputs = await compileFiles(
      {
        '/test.ts': `
          import {Component} from '@angular/core';

          function Debounce(_ms: number): MethodDecorator {
            return () => {};
          }

          @Component({
            selector: 'local-debounced-cmp',
            template: '',
          })
          export class LocalDebouncedCmp {
            @Debounce(500)
            onInput() {}
          }
        `,
      },
      {optimize: false},
    );

    const content = outputs.get('/out/test.ts')!;
    expect(content).not.toContain('static {');
    expect(content).toContain(
      "((): any => {\n  (((typeof ngDevMode === 'undefined') || ngDevMode) && i0.ɵsetClassMetadata(LocalDebouncedCmp,",
    );
  });

  it('keeps ɵsetClassMetadata inside a static block when only Angular member and constructor decorators are present', async () => {
    const outputs = await compileFiles({
      '/test.ts': `
        import {
          Component,
          EventEmitter,
          HostBinding,
          HostListener,
          Inject,
          InjectionToken,
          Input,
          Optional,
          Output,
        } from '@angular/core';

        const TOKEN = new InjectionToken<string>('TOKEN');

        @Component({
          selector: 'angular-only-cmp',
          template: '',
        })
        export class AngularOnlyCmp {
          @Input() value = '';
          @Output() changed = new EventEmitter<string>();
          @HostBinding('class.active') active = true;
          @HostListener('click') onClick() {}

          constructor(@Optional() @Inject(TOKEN) readonly token: string | null) {}
        }
      `,
    });

    const content = outputs.get('/out/test.ts')!;
    expect(content).toContain('static {');
    expect(content).toMatch(
      /static \{\n\s*\(\(\(typeof ngDevMode === 'undefined'\) \|\| ngDevMode\) && i0\.ɵsetClassMetadata\(AngularOnlyCmp,/,
    );
  });

  it('preserves multiline template literal content inside the ɵsetClassMetadata static block', async () => {
    const outputs = await compileFiles({
      '/test.ts': [
        "import {Component} from '@angular/core';",
        '',
        '@Component({',
        "  selector: 'multiline-cmp',",
        '  template: `<div>',
        '  <span>hello</span>',
        '</div>`,',
        '})',
        'export class MultilineCmp {}',
      ].join('\n'),
    });

    const content = outputs.get('/out/test.ts')!;
    expect(content).toContain('static {');
    expect(content).toContain('template: `<div>\n  <span>hello</span>\n</div>`');
  });
});
