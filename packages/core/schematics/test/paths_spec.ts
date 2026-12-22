/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {getSystemPath, normalize, virtualFs} from '@angular-devkit/core';
import {TempScopedNodeJsSyncHost} from '@angular-devkit/core/node/testing';
import {HostTree} from '@angular-devkit/schematics';
import {SchematicTestRunner, UnitTestTree} from '@angular-devkit/schematics/testing';
import {rmSync} from 'node:fs';
import {resolve} from 'node:path';

import {isInPath} from '../utils/paths';

describe('isInPath', () => {
  it('should match the path itself', () => {
    expect(isInPath('src/app/dialog.ts', 'src/app/dialog.ts')).toBe(true);
  });

  it('should match everything inside of a directory', () => {
    expect(isInPath('src/app/dialog.ts', 'src/app')).toBe(true);
    expect(isInPath('src/app/dialog.ts', 'src/app/')).toBe(true);
    expect(isInPath('src/app/dialog.ts', 'src')).toBe(true);
  });

  it('should match every file if the path is empty', () => {
    expect(isInPath('src/app/dialog.ts', '')).toBe(true);
  });

  it('should not match files that only share the beginning of their name with the path', () => {
    expect(isInPath('src/app-old/dialog.ts', 'src/app')).toBe(false);
    expect(isInPath('src/app.ts', 'src/app')).toBe(false);
  });
});

describe('path options of migrations', () => {
  let runner: SchematicTestRunner;
  let host: TempScopedNodeJsSyncHost;
  let tree: UnitTestTree;
  let tmpDirPath: string;
  let previousWorkingDir: string;
  let files: Map<string, string>;

  const collectionJsonPath = resolve('../collection.json');

  function writeFile(filePath: string, contents: string) {
    host.sync.write(normalize(filePath), virtualFs.stringToFileBuffer(contents));
    files.set(filePath, contents);
  }

  /** Writes files that contain something to change for each of the migrations. */
  function writeSources(directory: string) {
    writeFile(
      `${directory}/dialog.ts`,
      `
        import {CommonModule} from '@angular/common';
        import {
          Component,
          ElementRef,
          EventEmitter,
          Injectable,
          Input,
          NgModule,
          Output,
          ViewChild,
        } from '@angular/core';

        @Injectable({providedIn: 'root'})
        export class DialogConfig {}

        @Component({
          imports: [CommonModule],
          template: \`
            <my-icon *ngIf="open"></my-icon>
            <div #content [ngClass]="{open: open}" [ngStyle]="{color: color}"></div>
          \`,
        })
        export class Dialog {
          @Input() open = false;
          @Output() closed = new EventEmitter<void>();
          @ViewChild('content') content?: ElementRef;
          color = 'red';

          constructor(readonly config: DialogConfig) {}
        }

        @Component({template: '', standalone: false})
        export class LegacyDialog {}

        @NgModule({declarations: [LegacyDialog]})
        export class DialogModule {}
      `,
    );
    writeFile(
      `${directory}/routes.ts`,
      `
        import {Routes} from '@angular/router';
        import {Dialog} from './dialog';

        export const routes: Routes = [{path: 'dialog', component: Dialog}];
      `,
    );
    writeFile(
      `${directory}/dialog.spec.ts`,
      `
        import {TestBed} from '@angular/core/testing';
        import {RouterTestingModule} from '@angular/router/testing';

        TestBed.configureTestingModule({imports: [RouterTestingModule]});
      `,
    );
  }

  function getChangedFiles(): string[] {
    return Array.from(files.keys()).filter((path) => tree.readContent(path) !== files.get(path));
  }

  beforeEach(() => {
    files = new Map();
    runner = new SchematicTestRunner('test', collectionJsonPath);
    host = new TempScopedNodeJsSyncHost();
    tree = new UnitTestTree(new HostTree(host));

    writeFile('/tsconfig.json', '{}');
    writeFile(
      '/angular.json',
      JSON.stringify({
        version: 1,
        projects: {t: {root: '', architect: {build: {options: {tsConfig: './tsconfig.json'}}}}},
      }),
    );
    writeFile('/node_modules/@angular/common/index.d.ts', `export declare class CommonModule {}`);
    writeFile(
      '/node_modules/@angular/router/index.d.ts',
      `
        export declare class RouterModule {}
        export interface Route {
          path?: string;
          component?: unknown;
        }
        export type Routes = Route[];
      `,
    );
    writeFile(
      '/node_modules/@angular/router/testing/index.d.ts',
      `export declare class RouterTestingModule {}`,
    );

    previousWorkingDir = process.cwd();
    tmpDirPath = getSystemPath(host.root);
    process.chdir(tmpDirPath);
  });

  afterEach(() => {
    process.chdir(previousWorkingDir);
    rmSync(tmpDirPath, {recursive: true});
  });

  for (const [name, changedFile] of [
    ['common-to-standalone-migration', 'dialog.ts'],
    ['control-flow-migration', 'dialog.ts'],
    ['inject-migration', 'dialog.ts'],
    ['ngclass-to-class-migration', 'dialog.ts'],
    ['ngstyle-to-style-migration', 'dialog.ts'],
    ['output-migration', 'dialog.ts'],
    ['route-lazy-loading-migration', 'routes.ts'],
    ['router-testing-module-migration', 'dialog.spec.ts'],
    ['self-closing-tags-migration', 'dialog.ts'],
    ['service-migration', 'dialog.ts'],
    ['signal-input-migration', 'dialog.ts'],
    ['signal-queries-migration', 'dialog.ts'],
    ['standalone-migration', 'dialog.ts'],
  ]) {
    it(`should limit the ${name} to the path`, async () => {
      writeSources('/projects/ui');
      writeSources('/projects/ui-kit');

      await runner.runSchematic(name, {path: 'projects/ui'}, tree);

      expect(getChangedFiles()).toEqual([`/projects/ui/${changedFile}`]);
    });
  }

  for (const name of ['output-migration', 'signal-input-migration', 'signal-queries-migration']) {
    it(`should limit the analysis of the ${name} to the analysis directory`, async () => {
      writeSources('/projects/ui');
      writeFile(
        '/projects/ui-kit/utils.ts',
        `
          import {Dialog} from '../ui/dialog';

          export function close(dialog: Dialog) {
            if (dialog.open && dialog.content) {
              dialog.closed.next();
            }
          }
        `,
      );

      await runner.runSchematic(name, {path: 'projects/ui', analysisDir: 'projects/ui'}, tree);

      expect(getChangedFiles()).toEqual(['/projects/ui/dialog.ts']);
    });
  }
});
