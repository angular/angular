/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {APP_ID, DestroyRef, effect, Injector, untracked} from '@angular/core';
import type {FormSubmitOptions} from '../api/types';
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

  private readonly destroyRef: DestroyRef;
  private destroyed = false;

  get isDestroyed(): boolean {
    // The owner is already destroyed in ngOnDestroy, before our callback runs.
    return this.destroyed || this.destroyRef.destroyed;
  }

  constructor(
    injector: Injector,
    rootName: string | undefined,
    submitOptions: FormSubmitOptions<unknown, unknown> | undefined,
  ) {
    this.injector = injector;
    this.rootName = rootName ?? `${this.injector.get(APP_ID)}.form${nextFormId++}`;
    this.submitOptions = submitOptions;

    this.destroyRef = injector.get(DestroyRef);
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.destroyStructures([...this.structures]);
    });
  }

  /** All materialized structures whose cleanup still belongs to this manager. */
  private readonly structures = new Set<FieldNodeStructure>();

  register(structure: FieldNodeStructure): void {
    if (!this.isDestroyed) {
      this.structures.add(structure);
    }
  }

  private destroyStructures(structures: FieldNodeStructure[]): void {
    // Parents are registered before their children. Tear down child field resources first.
    const errors: unknown[] = [];
    for (const structure of structures.reverse()) {
      // A cleanup callback may already have triggered teardown of the whole form.
      if (!this.structures.delete(structure)) {
        continue;
      }
      try {
        untracked(() => structure.destroy());
      } catch (error) {
        errors.push(error);
      }
    }

    if (errors.length === 1) {
      throw errors[0];
    }
    if (errors.length > 1) {
      throw new AggregateError(errors, ngDevMode ? 'Multiple form fields failed to clean up.' : '');
    }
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
        if (this.isDestroyed) {
          return;
        }

        const liveStructures = new Set<FieldNodeStructure>();
        this.markStructuresLive(root, liveStructures);

        let removed: FieldNodeStructure[] | undefined;
        for (const structure of this.structures) {
          if (!liveStructures.has(structure)) {
            (removed ??= []).push(structure);
          }
        }
        if (removed !== undefined) {
          this.destroyStructures(removed);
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
