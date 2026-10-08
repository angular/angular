/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

export * from './base_migration';
export * from './migration';
export * from './program_info';
export * from './replacement';
export * from './helpers/unique_id';
export * from './helpers/serializable';
export {getProgramInfoFromBaseInfo} from './helpers/create_program';
export * from './project_paths';
export {groupReplacementsByFile} from './helpers/group_replacements';
export {dedupeTemplateReplacements} from './helpers/dedupe_template_replacements';
