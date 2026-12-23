/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Provider, signal, WritableSignal} from '@angular/core';
import {Settings} from '../settings';
import {SettingsStore} from '../settings_store';
import {ThemePreference} from '../theme_types';
import {RouterTreeView} from '../../devtools-tabs/router-tree/router-tree-view-modes';

export class SettingsMock extends Settings {
  showCommentNodes: WritableSignal<boolean> = signal(false);
  showHydrationOverlays: WritableSignal<boolean> = signal(false);
  performanceTrack: WritableSignal<boolean> = signal(false);
  theme: WritableSignal<ThemePreference> = signal<ThemePreference>('system');
  activeTab: WritableSignal<string> = signal('Components');
  routerTreeView: WritableSignal<RouterTreeView> = signal<RouterTreeView>(RouterTreeView.Tree);
}

export const SETTINGS_MOCK: Provider[] = [
  {
    provide: SettingsStore,
    useClass: class {
      create(config: unknown): WritableSignal<unknown> {
        return signal<unknown>(null);
      }
    },
  },
  {
    provide: Settings,
    useClass: SettingsMock,
  },
];
