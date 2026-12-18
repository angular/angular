/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {inject, WritableSignal} from '@angular/core';
import {SettingsStore} from './settings_store';
import {SettingsDataV2} from '../application-providers/settings_versions';
import {RouterTreeView} from '../devtools-tabs/router-tree/router-tree-view-modes';
import {ThemePreference} from './theme_types';

// If you need to update an item, please refer to `settings_versions.ts` and this doc:
// https://github.com/angular/angular/blob/main/devtools/docs/settings.md
export class Settings {
  private readonly settingsStore = inject(SettingsStore<SettingsDataV2>);

  readonly showCommentNodes: WritableSignal<boolean> = this.settingsStore.create({
    key: 'show_comment_nodes',
    category: 'components',
    initialValue: false,
  });

  readonly showCdInExplorer: WritableSignal<boolean> = this.settingsStore.create({
    key: 'show_cd_in_explorer',
    category: 'components',
    initialValue: false,
  });

  readonly showDeferBlocks: WritableSignal<boolean> = this.settingsStore.create({
    key: 'show_defer_blocks',
    category: 'components',
    initialValue: true,
  });

  readonly showForBlocks: WritableSignal<boolean> = this.settingsStore.create({
    key: 'show_for_blocks',
    category: 'components',
    initialValue: true,
  });

  readonly performanceTrack: WritableSignal<boolean> = this.settingsStore.create({
    key: 'performance_track',
    category: 'profiling',
    initialValue: false,
  });

  readonly highlightChangeDetection: WritableSignal<boolean> = this.settingsStore.create({
    key: 'highlight_change_detection',
    category: 'profiling',
    initialValue: false,
  });

  readonly theme: WritableSignal<ThemePreference> = this.settingsStore.create({
    key: 'theme',
    category: 'general',
    initialValue: 'system',
  });

  readonly activeTab: WritableSignal<string> = this.settingsStore.create({
    key: 'active_tab',
    category: 'general',
    initialValue: 'Components',
  });

  readonly showHydrationOverlays: WritableSignal<boolean> = this.settingsStore.create({
    key: 'show_hydration_overlays',
    category: 'components',
    initialValue: false,
  });

  readonly routerTreeView: WritableSignal<RouterTreeView> = this.settingsStore.create({
    key: 'router_tree_view',
    category: 'router_tree',
    initialValue: RouterTreeView.Tree,
  });
}
