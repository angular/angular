/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.io/license
 */

import {absoluteFrom} from '@angular/compiler-cli';
import {initMockFileSystem} from '@angular/compiler-cli/private/testing';
import {runTsurgeMigration} from '../../utils/tsurge/testing';
import {XhrBackendMigration} from './migration';

describe('http fetch backend migration', () => {
  beforeEach(() => {
    initMockFileSystem('Native');
  });

  it('should update an empty provideHttpClient', async () => {
    const {fs} = await runTsurgeMigration(new XhrBackendMigration(), [
      {
        name: absoluteFrom('/index.ts'),
        isProgramRootFile: true,
        contents: `
        import {AppConfig} from '@angular/core';
        import {provideHttpClient} from '@angular/common/http';
        
        const config: AppConfig = [
          provideHttpClient(),
        ]
          `,
      },
    ]);

    const actual = fs.readFile(absoluteFrom('/index.ts'));
    expect(actual).toContain('provideHttpClient(withXhr())');
  });

  it('should update provideHttpClient without withFetch', async () => {
    const {fs} = await runTsurgeMigration(new XhrBackendMigration(), [
      {
        name: absoluteFrom('/index.ts'),
        isProgramRootFile: true,
        contents: `
        import {AppConfig} from '@angular/core';
        import {provideHttpClient, withInterceptorsFromDi, withXsrfConfiguration} from '@angular/common/http';

        const config: AppConfig = [
          provideHttpClient(withInterceptorsFromDi(), withXsrfConfiguration({})),
        ]
          `,
      },
    ]);

    const actual = fs.readFile(absoluteFrom('/index.ts'));
    expect(actual).toContain(
      'provideHttpClient(withXhr(), withInterceptorsFromDi(), withXsrfConfiguration({}))',
    );
    expect(actual).toMatch(/import \{.*withXhr.*\}/);
  });

  it('should not update provideHttpClient to remove withFetch', async () => {
    const {fs} = await runTsurgeMigration(new XhrBackendMigration(), [
      {
        name: absoluteFrom('/index.ts'),
        isProgramRootFile: true,
        contents: `
        import {AppConfig} from '@angular/core';
        import {provideHttpClient, withFetch, withInterceptorsFromDi, withXsrfConfiguration} from '@angular/common/http';

        const config: AppConfig = [
          provideHttpClient(withFetch(), withInterceptorsFromDi(), withXsrfConfiguration({})),
        ]
          `,
      },
    ]);

    const actual = fs.readFile(absoluteFrom('/index.ts'));
    expect(actual).toContain(
      'provideHttpClient(withFetch(), withInterceptorsFromDi(), withXsrfConfiguration({}))',
    );
    expect(actual).toContain('withFetch');
  });

  it('should not update provideHttpClient if withXhr is already present', async () => {
    const {fs} = await runTsurgeMigration(new XhrBackendMigration(), [
      {
        name: absoluteFrom('/index.ts'),
        isProgramRootFile: true,
        contents: `
        import {AppConfig} from '@angular/core';
        import {provideHttpClient, withXhr, withInterceptorsFromDi, withXsrfConfiguration} from '@angular/common/http';

        const config: AppConfig = [
          provideHttpClient(withXhr(), withInterceptorsFromDi(), withXsrfConfiguration({})),
        ]
          `,
      },
    ]);

    const actual = fs.readFile(absoluteFrom('/index.ts'));
    expect(actual).toContain(
      'provideHttpClient(withXhr(), withInterceptorsFromDi(), withXsrfConfiguration({})),',
    );
    expect(actual).not.toContain('withFetch');
  });

  it('should not update provideHttpClient with withRequestsMadeViaParent', async () => {
    const {fs} = await runTsurgeMigration(new XhrBackendMigration(), [
      {
        name: absoluteFrom('/app.config.ts'),
        isProgramRootFile: true,
        contents: `
        import {ApplicationConfig} from '@angular/core';
        import {provideHttpClient} from '@angular/common/http';

        export const appConfig: ApplicationConfig = {
          providers: [provideHttpClient()],
        };
          `,
      },
      {
        name: absoluteFrom('/admin.routes.ts'),
        isProgramRootFile: true,
        contents: `
        import {Routes} from '@angular/router';
        import {provideHttpClient, withInterceptors, withRequestsMadeViaParent} from '@angular/common/http';

        export const routes: Routes = [
          {
            path: 'admin',
            providers: [provideHttpClient(withRequestsMadeViaParent(), withInterceptors([]))],
          },
          {
            path: 'reports',
            providers: [provideHttpClient(withInterceptors([]), withRequestsMadeViaParent())],
          },
          {
            path: 'settings',
            providers: [provideHttpClient(withRequestsMadeViaParent())],
          },
        ];
          `,
      },
    ]);

    const appConfig = fs.readFile(absoluteFrom('/app.config.ts'));
    expect(appConfig).toContain('provideHttpClient(withXhr())');
    expect(appConfig).toMatch(/import \{.*withXhr.*\} from '@angular\/common\/http'/);
    const routes = fs.readFile(absoluteFrom('/admin.routes.ts'));
    expect(routes).toContain(
      'provideHttpClient(withRequestsMadeViaParent(), withInterceptors([]))',
    );
    expect(routes).toContain(
      'provideHttpClient(withInterceptors([]), withRequestsMadeViaParent())',
    );
    expect(routes).toContain('provideHttpClient(withRequestsMadeViaParent())');
    expect(routes).not.toContain('withXhr');
  });
});
