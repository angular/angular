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

  describe('when HttpClient is used without provideHttpClient', () => {
    const uploadService = {
      name: absoluteFrom('/upload.service.ts'),
      isProgramRootFile: true,
      contents: `
        import {inject, Injectable} from '@angular/core';
        import {HttpClient} from '@angular/common/http';

        @Injectable({providedIn: 'root'})
        export class UploadService {
          private readonly http = inject(HttpClient);
        }
      `,
    };

    it('should add provideHttpClient(withXhr()) to the application config', async () => {
      const {fs} = await runTsurgeMigration(new XhrBackendMigration(), [
        uploadService,
        {
          name: absoluteFrom('/main.ts'),
          isProgramRootFile: true,
          contents: `
            import {bootstrapApplication} from '@angular/platform-browser';
            import {appConfig} from './app.config';
            import {App} from './app';

            bootstrapApplication(App, appConfig);
          `,
        },
        {
          name: absoluteFrom('/app.config.ts'),
          contents: [
            `import {ApplicationConfig, provideBrowserGlobalErrorListeners} from '@angular/core';`,
            `import {provideRouter} from '@angular/router';`,
            ``,
            `export const appConfig: ApplicationConfig = {`,
            `  providers: [`,
            `    provideBrowserGlobalErrorListeners(),`,
            `    provideRouter([])`,
            `  ]`,
            `};`,
          ].join('\n'),
        },
        {
          name: absoluteFrom('/app.ts'),
          contents: `export class App {}`,
        },
      ]);

      const appConfig = fs.readFile(absoluteFrom('/app.config.ts'));
      expect(appConfig).toContain(
        [
          `  providers: [`,
          `    provideBrowserGlobalErrorListeners(),`,
          `    provideRouter([]),`,
          `    provideHttpClient(withXhr())`,
          `  ]`,
        ].join('\n'),
      );
      expect(appConfig).toMatch(
        /import \{.*provideHttpClient.*withXhr.*\} from ['"]@angular\/common\/http['"]/,
      );
      expect(fs.readFile(absoluteFrom('/main.ts'))).not.toContain('withXhr');
    });

    it('should keep a trailing comma in an inline config', async () => {
      const {fs} = await runTsurgeMigration(new XhrBackendMigration(), [
        uploadService,
        {
          name: absoluteFrom('/main.ts'),
          isProgramRootFile: true,
          contents: `
            import {bootstrapApplication} from '@angular/platform-browser';
            import {provideRouter} from '@angular/router';

            class App {}

            bootstrapApplication(App, {providers: [provideRouter([]),]});
          `,
        },
      ]);

      expect(fs.readFile(absoluteFrom('/main.ts'))).toContain(
        'bootstrapApplication(App, {providers: [provideRouter([]), provideHttpClient(withXhr()),]});',
      );
    });

    it('should add a config when bootstrapApplication has none', async () => {
      const {fs} = await runTsurgeMigration(new XhrBackendMigration(), [
        uploadService,
        {
          name: absoluteFrom('/main.ts'),
          isProgramRootFile: true,
          contents: `
            import {bootstrapApplication} from '@angular/platform-browser';

            class App {}

            bootstrapApplication(App);
          `,
        },
      ]);

      const main = fs.readFile(absoluteFrom('/main.ts'));
      expect(main).toContain(
        'bootstrapApplication(App, {providers: [provideHttpClient(withXhr())]});',
      );
      expect(main).toMatch(
        /import \{.*provideHttpClient.*withXhr.*\} from ['"]@angular\/common\/http['"]/,
      );
    });

    it('should migrate a config shared by several bootstrapApplication calls once', async () => {
      const {fs} = await runTsurgeMigration(new XhrBackendMigration(), [
        uploadService,
        {
          name: absoluteFrom('/main.ts'),
          isProgramRootFile: true,
          contents: `
            import {bootstrapApplication} from '@angular/platform-browser';
            import {appConfig} from './app.config';
            import {App} from './app';

            bootstrapApplication(App, appConfig);
          `,
        },
        {
          name: absoluteFrom('/main.server.ts'),
          isProgramRootFile: true,
          contents: `
            import {bootstrapApplication, BootstrapContext} from '@angular/platform-browser';
            import {mergeApplicationConfig} from '@angular/core';
            import {appConfig} from './app.config';
            import {App} from './app';

            const config = mergeApplicationConfig(appConfig, {providers: []});

            export const bootstrap = (context: BootstrapContext) =>
              bootstrapApplication(App, config, context);
            export const bootstrapWithAppConfig = (context: BootstrapContext) =>
              bootstrapApplication(App, appConfig, context);
          `,
        },
        {
          name: absoluteFrom('/app.config.ts'),
          contents: `
            import {ApplicationConfig} from '@angular/core';

            export const appConfig: ApplicationConfig = {providers: []};
          `,
        },
        {
          name: absoluteFrom('/app.ts'),
          contents: `export class App {}`,
        },
      ]);

      expect(fs.readFile(absoluteFrom('/app.config.ts'))).toContain(
        'export const appConfig: ApplicationConfig = {providers: [provideHttpClient(withXhr())]};',
      );
      expect(fs.readFile(absoluteFrom('/main.server.ts'))).not.toContain('withXhr');
    });

    it('should add provideHttpClient(withXhr()) when httpResource is used', async () => {
      const {fs} = await runTsurgeMigration(new XhrBackendMigration(), [
        {
          name: absoluteFrom('/main.ts'),
          isProgramRootFile: true,
          contents: `
            import {bootstrapApplication} from '@angular/platform-browser';
            import {httpResource} from '@angular/common/http';

            class App {
              readonly user = httpResource(() => '/api/user');
            }

            bootstrapApplication(App, {providers: []});
          `,
        },
      ]);

      expect(fs.readFile(absoluteFrom('/main.ts'))).toContain(
        'bootstrapApplication(App, {providers: [provideHttpClient(withXhr())]});',
      );
    });

    it('should not add provideHttpClient when HttpClient is not used', async () => {
      const {fs} = await runTsurgeMigration(new XhrBackendMigration(), [
        {
          name: absoluteFrom('/main.ts'),
          isProgramRootFile: true,
          contents: `
            import {bootstrapApplication} from '@angular/platform-browser';

            class App {}

            bootstrapApplication(App, {providers: []});
          `,
        },
      ]);

      expect(fs.readFile(absoluteFrom('/main.ts'))).not.toContain('provideHttpClient');
    });

    it('should not add provideHttpClient when HttpClient is configured elsewhere', async () => {
      const {fs} = await runTsurgeMigration(new XhrBackendMigration(), [
        uploadService,
        {
          name: absoluteFrom('/main.ts'),
          isProgramRootFile: true,
          contents: `
            import {bootstrapApplication} from '@angular/platform-browser';
            import {provideCore} from './core';

            class App {}

            bootstrapApplication(App, {providers: [provideCore()]});
          `,
        },
        {
          name: absoluteFrom('/core.ts'),
          contents: `
            import {provideHttpClient, withInterceptors} from '@angular/common/http';

            export function provideCore() {
              return [provideHttpClient(withInterceptors([]))];
            }
          `,
        },
      ]);

      expect(fs.readFile(absoluteFrom('/main.ts'))).not.toContain('provideHttpClient(');
      expect(fs.readFile(absoluteFrom('/core.ts'))).toContain(
        'provideHttpClient(withXhr(), withInterceptors([]))',
      );
    });
  });
});
