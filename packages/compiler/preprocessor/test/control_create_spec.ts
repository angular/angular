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
): Promise<Map<string, string>> {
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

  const outputs = await runPipeline(testFiles, {
    optimize: options.optimize ?? true,
    format: false,
  });

  const map = new Map<string, string>();
  for (const out of outputs) {
    map.set(out.path, out.content);
  }
  return map;
}

describe('ɵngControlCreate / ɵɵControlFeature emission', () => {
  const source = `
    import {Component, Directive, Input} from '@angular/core';

    interface ControlDirectiveHost<T extends string | null = null> {
      readonly __passThrough?: T;
    }

    @Directive({selector: '[formField]'})
    export class FormFieldDir {
      @Input() formField: unknown;
      ɵngControlCreate(host: ControlDirectiveHost<'formField'>): void {}
    }

    @Directive({selector: '[formControl]'})
    export class FormControlDir {
      ɵngControlCreate(host: ControlDirectiveHost): void {}
    }

    @Component({selector: 'ctrl-cmp', template: ''})
    export class ControlCmp {
      ɵngControlCreate(host: ControlDirectiveHost<'value'>): void {}
    }

    @Directive({selector: '[staticOnly]'})
    export class StaticOnlyDir {
      static ɵngControlCreate(host: ControlDirectiveHost<'formField'>): void {}
    }

    @Directive({selector: '[plain]'})
    export class PlainDir {}
  `;

  it('emits ɵɵControlFeature for directives and components with ɵngControlCreate in full mode', async () => {
    const outputs = await compileFiles({'/test.ts': source});
    const content = outputs.get('/out/test.ts')!;

    expect(content).toContain("i0.ɵɵControlFeature('formField')");
    expect(content).toContain('i0.ɵɵControlFeature(null)');
    expect(content).toContain("i0.ɵɵControlFeature('value')");

    // StaticOnlyDir and PlainDir must not get ɵɵControlFeature.
    const staticDirDef = content.slice(content.indexOf('class StaticOnlyDir'));
    expect(staticDirDef).not.toContain('ɵɵControlFeature');
  });

  it('emits controlCreate metadata in partial compilation mode', async () => {
    const outputs = await compileFiles(
      {'/test.ts': source},
      {angularCompilerOptions: {compilationMode: 'partial'}},
    );
    const content = outputs.get('/out/test.ts')!;

    expect(content).toContain("controlCreate: {passThroughInput: 'formField'}");
    expect(content).toContain('controlCreate: {passThroughInput: null}');
    expect(content).toContain("controlCreate: {passThroughInput: 'value'}");

    const staticDirDef = content.slice(content.indexOf('class StaticOnlyDir'));
    expect(staticDirDef).not.toContain('controlCreate');
  });
});
