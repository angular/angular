/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ApplicationOperations} from '../application-operations';
import {applyMigrations} from './settings_provider';
import {DATA_VERSION_KEY, SettingsData, SettingsDataV1, SettingsDataV2} from './settings_versions';

function migrate(data: SettingsData) {
  return applyMigrations(
    data as unknown as {[key: string]: string},
    {
      setStorageItems: () => {},
    } as unknown as ApplicationOperations,
  );
}

describe('applyMigrations', () => {
  it('should successfully migrate from V1 to V2', () => {
    const v1: SettingsDataV1 = {
      [DATA_VERSION_KEY]: 1,
      'show_comment_nodes@general': true,
      'timing_api_enabled@general': true,
      'theme@general': 'dark',
      'activeTab@general': 'Profiler',
      'show_hydration_overlays@components': false,
      'router_graph_enabled@general': true,
      'signal_graph_enabled@general': false,
      'transfer_state_enabled@general': true,
    };

    expect(migrate(v1)).toEqual({
      [DATA_VERSION_KEY]: 2,
      'show_comment_nodes@components': true,
      'performance_track@profiling': true,
      'theme@general': 'dark',
      'active_tab@general': 'Profiler',
      'show_hydration_overlays@components': false,
      'highlight_change_detection@profiling': undefined as any,
      'show_cd_in_explorer@components': undefined as any,
      'show_defer_blocks@components': undefined as any,
      'show_for_blocks@components': undefined as any,
      'router_tree_view@router_tree': undefined as any,
      'show_boundary_blocks@components': undefined as any,
    } satisfies SettingsDataV2);
  });
});
