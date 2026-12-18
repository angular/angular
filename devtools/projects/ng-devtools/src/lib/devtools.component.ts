/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  Component,
  computed,
  effect,
  inject,
  Injector,
  OnDestroy,
  Signal,
  signal,
  WritableSignal,
} from '@angular/core';
import {Events, MessageBus} from '../../../protocol';
import {interval} from 'rxjs';

import {FrameManager} from './application-services/frame_manager';
import {ThemeService} from './application-services/theme_service';
import {MatTooltip, MatTooltipModule} from '@angular/material/tooltip';
import {DevToolsTabsComponent} from './devtools-tabs/devtools-tabs.component';
import {MatProgressSpinnerModule} from '@angular/material/progress-spinner';
import {Frame} from './application-environment';
import {BrowserStylesService} from './application-services/browser_styles_service';
import {MatIconRegistry} from '@angular/material/icon';
import {SUPPORTED_APIS, SupportedApisSignal} from './application-providers/supported_apis';
import {APP_DATA, AppDataSignal} from './application-providers/app_data';
import {Settings} from './application-services/settings';
import {AngieComponent} from './shared/angie/angie.component';

const DETECT_ANGULAR_ATTEMPTS = 20;

enum AngularStatus {
  /**
   * This page may have Angular but we don't know yet. We're still trying to detect it.
   */
  UNKNOWN,

  /**
   * We've given up on trying to detect Angular. We tried ${DETECT_ANGULAR_ATTEMPTS} times and
   * failed.
   */
  DOES_NOT_EXIST,

  /**
   * Angular was detected somewhere on the page.
   */
  EXISTS,
}

export const LAST_SUPPORTED_VERSION = 12;

@Component({
  selector: 'ng-devtools',
  templateUrl: './devtools.component.html',
  styleUrls: ['./devtools.component.scss'],
  imports: [
    DevToolsTabsComponent,
    MatTooltip,
    MatProgressSpinnerModule,
    MatTooltipModule,
    AngieComponent,
  ],
})
export class DevToolsComponent implements OnDestroy {
  protected readonly supportedApis: SupportedApisSignal = inject(SUPPORTED_APIS);
  protected readonly appData: AppDataSignal = inject(APP_DATA);
  private readonly messageBus = inject<MessageBus<Events>>(MessageBus);
  private readonly frameManager = inject(FrameManager);
  private readonly settings = inject(Settings);
  private readonly injector = inject(Injector);

  readonly angularStatus: WritableSignal<AngularStatus> = signal(AngularStatus.UNKNOWN);

  readonly AngularStatus: typeof AngularStatus = AngularStatus;
  readonly LAST_SUPPORTED_VERSION: 12 = LAST_SUPPORTED_VERSION;

  readonly supportedVersion: Signal<boolean> = computed(() => {
    const {majorVersion, ivy} = this.appData();
    // Check that major version is either greater or equal to the last supported version
    // or that the major version is 0 for the (0.0.0-PLACEHOLDER) dev build case.
    return (majorVersion >= LAST_SUPPORTED_VERSION || majorVersion === 0) && ivy;
  });

  private interval$ = interval(500).subscribe((attempt) => {
    if (attempt === DETECT_ANGULAR_ATTEMPTS) {
      this.angularStatus.set(AngularStatus.DOES_NOT_EXIST);
    }
    this.messageBus.emit('queryNgAvailability');
  });

  constructor() {
    inject(ThemeService).initializeThemeWatcher();
    inject(BrowserStylesService).initBrowserSpecificStyles();
    inject(MatIconRegistry).setDefaultFontSetClass('material-symbols-outlined');

    this.messageBus.once('ngAvailability', ({version, devMode, ivy, hydration, supportedApis}) => {
      this.angularStatus.set(version ? AngularStatus.EXISTS : AngularStatus.DOES_NOT_EXIST);
      this.appData.init({
        version,
        devMode,
        ivy,
        hydration,
      });
      this.interval$.unsubscribe();

      if (supportedApis) {
        this.supportedApis.init(supportedApis);
      }

      this.syncBackendWithSettings();
    });
  }

  inspectFrame(frame: Frame): void {
    this.frameManager.inspectFrame(frame);
  }

  ngOnDestroy(): void {
    this.interval$.unsubscribe();
  }

  private syncBackendWithSettings() {
    effect(
      () => {
        this.messageBus.emit('setConfig', [
          {
            performanceTrack: this.settings.performanceTrack(),
            hydrationOverlays: this.settings.showHydrationOverlays(),
            cdHighlighting: this.settings.highlightChangeDetection(),
            cdDataStream: this.settings.showCdInExplorer(),
            deferBlocks: this.settings.showDeferBlocks(),
            forBlocks: this.settings.showForBlocks(),
          },
        ]);
      },
      {injector: this.injector},
    );
  }
}
