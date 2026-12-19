/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {absoluteFrom} from '@angular/compiler-cli';
import {initMockFileSystem} from '@angular/compiler-cli/private/testing';
import {runTsurgeMigration} from '../../utils/tsurge/testing';
import {IncrementalHydrationMigration} from './migration';

describe('IncrementalHydration migration', () => {
  beforeEach(() => {
    initMockFileSystem('Native');
  });

  it('should not change anything if withIncrementalHydration() is present', async () => {
    const {fs} = await runTsurgeMigration(new IncrementalHydrationMigration(), [
      {
        name: absoluteFrom('/index.ts'),
        isProgramRootFile: true,
        contents: `
          import { provideClientHydration, withIncrementalHydration } from '@angular/platform-browser';

          provideClientHydration(withIncrementalHydration());
        `,
      },
    ]);

    const content = fs.readFile(absoluteFrom('/index.ts'));
    expect(content).not.toContain('withNoIncrementalHydration()');
    expect(content).toContain('withIncrementalHydration()');
    expect(content).toContain('provideClientHydration(withIncrementalHydration())');
  });

  it('should add withNoIncrementalHydration() if withIncrementalHydration is absent', async () => {
    const {fs} = await runTsurgeMigration(new IncrementalHydrationMigration(), [
      {
        name: absoluteFrom('/index.ts'),
        isProgramRootFile: true,
        contents: `
          import { provideClientHydration } from '@angular/platform-browser';

          provideClientHydration();
        `,
      },
    ]);

    const content = fs.readFile(absoluteFrom('/index.ts'));
    expect(content).toContain('withNoIncrementalHydration()');
  });

  it('should not add withNoIncrementalHydration() if withNoIncrementationHydration is already present', async () => {
    const {fs} = await runTsurgeMigration(new IncrementalHydrationMigration(), [
      {
        name: absoluteFrom('/index.ts'),
        isProgramRootFile: true,
        contents: `
          import { provideClientHydration, withNoIncrementalHydration } from '@angular/platform-browser';

          provideClientHydration(withNoIncrementalHydration());
        `,
      },
    ]);

    const content = fs.readFile(absoluteFrom('/index.ts'));
    expect(content).toContain('provideClientHydration(withNoIncrementalHydration())');
    expect(content).not.toContain('withIncrementalHydration()');
  });

  it('should add withNoIncrementalHydration() after the existing features', async () => {
    const {fs} = await runTsurgeMigration(new IncrementalHydrationMigration(), [
      {
        name: absoluteFrom('/index.ts'),
        isProgramRootFile: true,
        contents: `
          import { provideClientHydration, withEventReplay } from '@angular/platform-browser';

          provideClientHydration(withEventReplay());
        `,
      },
    ]);

    const content = fs.readFile(absoluteFrom('/index.ts'));
    expect(content).toContain(
      'provideClientHydration(withEventReplay(), withNoIncrementalHydration())',
    );
  });

  it('should keep a trailing comma after the existing features', async () => {
    const {fs} = await runTsurgeMigration(new IncrementalHydrationMigration(), [
      {
        name: absoluteFrom('/index.ts'),
        isProgramRootFile: true,
        contents: `
          import {
            provideClientHydration,
            withEventReplay,
            withHttpTransferCacheOptions,
          } from '@angular/platform-browser';

          provideClientHydration(
            withEventReplay(),
            withHttpTransferCacheOptions({includePostRequests: true}),
          );
        `,
      },
    ]);

    const content = fs.readFile(absoluteFrom('/index.ts'));
    expect(content).toContain(
      'withHttpTransferCacheOptions({includePostRequests: true}), withNoIncrementalHydration(),\n',
    );
    expect(content).not.toContain(',,');
  });
});
