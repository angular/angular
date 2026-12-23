/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {APP_ID, effect, Injector, untracked} from '@angular/core';
import type {FormSubmitOptions} from '../api/types';
import type {FieldNode} from './node';
import type {FieldNodeStructure} from './structure';

/**
 * Manages the collection of fields associated with a given `form`.
 *
 * Fields are created implicitly, through reactivity, and may create "owned" entities like effects
 * or resources. When a field is no longer connected to the form, these owned entities should be
 * destroyed, which is the job of the `FormFieldManager`.
 */
export class FormFieldManager {
  readonly injector: Injector;
  readonly rootName: string;
  readonly submitOptions: FormSubmitOptions<unknown, unknown> | undefined;

  constructor(
    injector: Injector,
    rootName: string | undefined,
    submitOptions: FormSubmitOptions<unknown, unknown> | undefined,
  ) {
    this.injector = injector;
    this.rootName = rootName ?? `${this.injector.get(APP_ID)}.form${nextFormId++}`;
    this.submitOptions = submitOptions;
  }

  /**
   * Contains all child field structures that have been created as part of the current form.
   * New child structures are automatically added when they are created.
   * Structures are destroyed and removed when they are no longer reachable from the root.
   */
  readonly structures: Set<FieldNodeStructure> = new Set<FieldNodeStructure>();

  /**
   * Optional hook attached lazily by `link()` rules to flush pending links synchronously
   * (e.g. before `submit()`).
   * @internal
   */
  flushLinks: (() => void) | undefined = undefined;

  /**
   * Optional hook attached lazily by `link()` rules to wrap writes to the root value signal,
   * capturing pre-write baselines and flushing linked fields synchronously.
   * @internal
   */
  onValueWrite: ((root: FieldNodeStructure, applyWrite: () => void) => void) | undefined =
    undefined;

  /**
   * Optional hook attached lazily by `link()` rules to coordinate `reset()` with link baselining
   * and synchronous flushing.
   * @internal
   */
  onReset: ((node: FieldNode, doReset: () => void) => void) | undefined = undefined;

  /**
   * Optional cleanup hook attached lazily by `link()` rules when a field structure is destroyed.
   * @internal
   */
  onStructureDestroy: ((structure: FieldNodeStructure) => void) | undefined = undefined;

  /**
   * Opaque slot used by `link()` to store its per-form coordinator without coupling this file to
   * `link()`.
   * @internal
   */
  linkCoordinator: unknown = undefined;

  /**
   * Whether the form's initial logic-bearing subtree has been materialized at least once.
   * @internal
   */
  initialLogicMaterialized = false;

  /**
   * Materializes logic-bearing subtrees from `root` once prior to the first write/reset/submit
   * so lazily constructed rules (such as nested `link()` targets) register before mutations occur.
   * @internal
   */
  ensureInitialLogicMaterialized(root: FieldNodeStructure): void {
    if (this.initialLogicMaterialized || !root.hasChildLogic()) {
      return;
    }
    this.initialLogicMaterialized = true;
    untracked(() => {
      const visit = (structure: FieldNodeStructure): void => {
        if (!structure.hasChildLogic()) {
          return;
        }
        for (const child of structure.materializedChildren()) {
          visit(child.structure);
        }
      };
      visit(root);
    });
  }

  /**
   * Creates an effect that runs when the form's structure changes and checks for structures that
   * have become unreachable to clean up.
   *
   * For example, consider a form wrapped around the following model: `signal([0, 1, 2])`.
   * This form would have 4 nodes as part of its structure tree.
   * One structure for the root array, and one structure for each element of the array.
   * Now imagine the data is updated: `model.set([0])`. In this case the structure for the first
   * element can still be reached from the root, but the structures for the second and third
   * elements are now orphaned and not connected to the root. Thus they will be destroyed.
   *
   * @param root The root field structure.
   */
  createFieldManagementEffect(root: FieldNodeStructure): void {
    effect(
      () => {
        this.initialLogicMaterialized = true;
        const liveStructures = new Set<FieldNodeStructure>();
        this.markStructuresLive(root, liveStructures);

        // Destroy all nodes that are no longer live.
        for (const structure of this.structures) {
          if (!liveStructures.has(structure)) {
            this.structures.delete(structure);
            untracked(() => {
              this.onStructureDestroy?.(structure);
              structure.destroy();
            });
          }
        }
      },
      {injector: this.injector},
    );
  }

  /**
   * Collects all structures reachable from the given structure into the given set.
   *
   * @param structure The root structure
   * @param liveStructures The set of reachable structures to populate
   */
  private markStructuresLive(
    structure: FieldNodeStructure,
    liveStructures: Set<FieldNodeStructure>,
  ): void {
    liveStructures.add(structure);
    // Cleanup must not create fields that have never been accessed and have no schema logic.
    // TODO: Consider also leveraging `materializedChildren` in other traversals (such as
    // `getBindingForFocus` and `markAsTouched`) to avoid eager tree materialization.
    for (const child of structure.materializedChildren()) {
      this.markStructuresLive(child.structure, liveStructures);
    }
  }
}

let nextFormId = 0;
