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
  output,
  Signal,
  OutputEmitterRef,
  signal,
  WritableSignal,
} from '@angular/core';
import {MatIcon} from '@angular/material/icon';
import {MatMenu, MatMenuItem, MatMenuTrigger} from '@angular/material/menu';
import {MatTabLink, MatTabNav, MatTabNavPanel} from '@angular/material/tabs';
import {MatTooltip} from '@angular/material/tooltip';
import {
  ComponentExplorerView,
  Events,
  MessageBus,
  Route,
  SerializedInjector,
  SerializedProviderRecord,
} from '../../../../protocol';

import {ApplicationEnvironment, Frame, TOP_LEVEL_FRAME_ID} from '../application-environment/index';
import {FrameManager} from '../application-services/frame_manager';

import {DirectiveExplorerComponent} from './directive-explorer/directive-explorer.component';
import {InjectorTreeComponent} from './injector-tree/injector-tree.component';
import {ProfilerComponent} from './profiler/profiler.component';
import {RouterTreeComponent} from './router-tree/router-tree.component';
import {TransferStateComponent} from './transfer-state/transfer-state.component';
import {TabUpdate} from './tab-update/index';
import {Settings} from '../application-services/settings';
import {DEEP_LINK_INSTANCE_ID} from '../application-providers/deep_link';
import {SUPPORTED_APIS, SupportedApisSignal} from '../application-providers/supported_apis';
import {ButtonComponent} from '../shared/button/button.component';
import {APP_DATA, AppDataSignal} from '../application-providers/app_data';
import {SettingsComponent} from './settings/settings.component';
import {HorizontalScrollerComponent} from '../shared/horizontal-scroller/horizontal-scroller.component';

type Tab = 'Components' | 'Profiler' | 'Router Tree' | 'Injector Tree' | 'Transfer State';

@Component({
  selector: 'ng-devtools-tabs',
  templateUrl: './devtools-tabs.component.html',
  styleUrls: ['./devtools-tabs.component.scss'],
  imports: [
    MatTabNav,
    MatTabNavPanel,
    MatTooltip,
    MatIcon,
    MatMenu,
    MatMenuItem,
    MatMenuTrigger,
    MatTabLink,
    DirectiveExplorerComponent,
    ProfilerComponent,
    RouterTreeComponent,
    InjectorTreeComponent,
    TransferStateComponent,
    SettingsComponent,
    ButtonComponent,
    HorizontalScrollerComponent,
  ],
  providers: [TabUpdate],
  host: {
    '(document:keydown.Escape)': 'stopInspecting()',
  },
})
export class DevToolsTabsComponent {
  public readonly frameManager: FrameManager = inject(FrameManager);
  private readonly tabUpdate = inject(TabUpdate);
  private readonly settings = inject(Settings);
  protected readonly messageBus: MessageBus<Events> = inject<MessageBus<Events>>(MessageBus);
  protected readonly applicationEnvironment: ApplicationEnvironment =
    inject(ApplicationEnvironment);
  protected readonly supportedApis: SupportedApisSignal = inject(SUPPORTED_APIS);
  protected readonly appData: AppDataSignal = inject(APP_DATA);
  private readonly deepLinkInstanceId = inject(DEEP_LINK_INSTANCE_ID);

  readonly frameSelected: OutputEmitterRef<Frame> = output<Frame>();

  readonly inspectorRunning: WritableSignal<boolean> = signal(false);

  protected readonly signalGraphEnabled = (): boolean => this.supportedApis().signals;
  protected readonly showCommentNodes: WritableSignal<boolean> = this.settings.showCommentNodes;
  protected readonly showHydrationOverlays: WritableSignal<boolean> =
    this.settings.showHydrationOverlays;
  protected readonly activeTab: WritableSignal<string> = this.settings.activeTab;

  protected readonly componentExplorerView: WritableSignal<ComponentExplorerView | null> =
    signal<ComponentExplorerView | null>(null);
  protected readonly providers: WritableSignal<SerializedProviderRecord[]> = signal<
    SerializedProviderRecord[]
  >([]);
  readonly routes: WritableSignal<Route[]> = signal<Route[]>([]);

  protected readonly tabs: Signal<Tab[]> = computed<Tab[]>(() => {
    const supportedApis = this.supportedApis();
    const tabs: Tab[] = ['Components'];

    if (supportedApis.profiler) {
      tabs.push('Profiler');
    }
    if (supportedApis.dependencyInjection) {
      tabs.push('Injector Tree');
    }
    if (supportedApis.routes && this.routes().length > 0) {
      tabs.push('Router Tree');
    }
    if (this.appData().hydration) {
      tabs.push('Transfer State');
    }

    return tabs;
  });

  protected readonly profilingNotificationsSupported: boolean = Boolean(
    (window.chrome?.devtools as any)?.performance?.onProfilingStarted,
  );
  protected readonly TOP_LEVEL_FRAME_ID: 0 = TOP_LEVEL_FRAME_ID;

  protected readonly extensionVersion: WritableSignal<string> = signal('dev-build');
  protected readonly settingsOpened: WritableSignal<boolean> = signal(false);

  constructor() {
    this.messageBus.on('updateRouterTree', (routes: any[]) => {
      this.routes.set(routes || []);
    });

    // Change the tab to Components, if an element is selected via the inspector.
    this.messageBus.on('selectComponent', () => {
      if (this.activeTab() !== 'Components') {
        this.changeTab('Components');
      }
    });

    this.messageBus.on('latestComponentExplorerView', (view: ComponentExplorerView) => {
      this.componentExplorerView.set(view);
    });

    this.messageBus.on(
      'latestInjectorProviders',
      (_: SerializedInjector, providers: SerializedProviderRecord[]) => {
        this.providers.set(providers);
      },
    );

    // Deep link: switch to Components tab when a deep link request arrives.
    effect(() => {
      if (this.deepLinkInstanceId() !== null) {
        this.changeTab('Components');
      }
    });

    if (typeof chrome !== 'undefined' && chrome.runtime !== undefined) {
      this.extensionVersion.set(chrome.runtime.getManifest().version);
    }
  }

  emitSelectedFrame(event: Event): void {
    const frameId = (event.target as HTMLInputElement).value;
    const frame = this.frameManager.frames().find((frame) => frame.id === parseInt(frameId, 10));
    this.frameSelected.emit(frame!);
  }

  changeTab(tab: Tab): void {
    this.activeTab.set(tab);
    this.tabUpdate.notify(tab);
    if (tab === 'Router Tree') {
      this.messageBus.emit('getRoutes');
    }
  }

  toggleInspector(): void {
    this.toggleInspectorState();
    this.emitInspectorEvent();
  }

  stopInspecting(): void {
    if (this.inspectorRunning()) {
      this.toggleInspector();
    }
  }

  emitInspectorEvent(): void {
    if (this.inspectorRunning()) {
      this.messageBus.emit('inspectorStart');
    } else {
      this.messageBus.emit('inspectorEnd');
      this.messageBus.emit('removeHighlightOverlay');
    }
  }

  toggleInspectorState(): void {
    this.inspectorRunning.update((state) => !state);
  }

  toggleHydrationOverlays(): void {
    this.showHydrationOverlays.update((enabled) => !enabled);
  }
}
