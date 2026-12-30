/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  computed,
  linkedSignal,
  signal,
  type Signal,
  untracked,
  type WritableSignal,
  type Resource,
  type WritableResource,
} from '@angular/core';
import {
  MAX,
  MAX_LENGTH,
  type MetadataKey,
  MIN,
  MIN_LENGTH,
  PATTERN,
  REQUIRED,
  IS_ASYNC_VALIDATION_RESOURCE,
} from '../api/rules/metadata';
import type {NgValidationError, ValidationError} from '../api/rules/validation/validation_errors';
import type {
  DisabledReason,
  FieldContext,
  FieldState,
  FieldTree,
  MarkAsTouchedOptions,
} from '../api/types';
import type {FormField} from '../directive/form_field';
import {DYNAMIC} from '../schema/logic';
import {LogicNode} from '../schema/logic_node';
import {FieldPathNode} from '../schema/path_node';
import {FieldNodeContext} from './context';
import type {FieldAdapter} from './field_adapter';
import type {FormFieldManager} from './manager';
import {FieldMetadataState} from './metadata';
import {FIELD_PROXY_HANDLER} from './proxy';
import {FieldNodeState} from './state';
import {
  ChildFieldNodeStructure,
  type FieldNodeOptions,
  type FieldNodeStructure,
  RootFieldNodeStructure,
  type TrackingKey,
} from './structure';
import {FieldSubmitState} from './submit';
import {ValidationState} from './validation';

interface PendingSync {
  readonly controller: AbortController;
  readonly value: unknown;
}

/**
 * Internal node in the form tree for a given field.
 *
 * Field nodes have several responsibilities:
 *  - They track instance state for the particular field (touched)
 *  - They compute signals for derived state (valid, disabled, etc) based on their associated
 *    `LogicNode`
 *  - They act as the public API for the field (they implement the `FieldState` interface)
 *  - They implement navigation of the form tree via `.parent` and `.getChild()`.
 *
 * This class is largely a wrapper that aggregates several smaller pieces that each manage a subset of
 * the responsibilities.
 */
export class FieldNode implements FieldState<unknown> {
  readonly structure: FieldNodeStructure;
  readonly validationState: ValidationState;
  readonly metadataState: FieldMetadataState;
  readonly nodeState: FieldNodeState;
  readonly submitState: FieldSubmitState;
  readonly fieldAdapter: FieldAdapter;
  readonly controlValue: WritableSignal<unknown>;

  private _context: FieldContext<unknown> | undefined = undefined;
  get context(): FieldContext<unknown> {
    return (this._context ??= new FieldNodeContext(this));
  }

  /**
   * Proxy to this node which allows navigation of the form graph below it.
   */
  readonly fieldProxy = new Proxy(() => this, FIELD_PROXY_HANDLER) as unknown as FieldTree<any>;
  private readonly pathNode: FieldPathNode;

  constructor(options: FieldNodeOptions) {
    this.pathNode = options.pathNode;
    this.fieldAdapter = options.fieldAdapter;
    this.structure = this.fieldAdapter.createStructure(this, options);
    this.validationState = this.fieldAdapter.createValidationState(this, options);
    this.nodeState = this.fieldAdapter.createNodeState(this, options);
    this.metadataState = new FieldMetadataState(this);
    this.submitState = new FieldSubmitState(this);
    this.controlValue = this.controlValueSignal();
    // We eagerly create metadata at the end of construction so that the node is fully constructed
    // before metadata creation logic runs (which may access other states on the node).
    this.metadataState.runMetadataCreateLifecycle();
  }

  focusBoundControl(options?: FocusOptions): void {
    this.getBindingForFocus()?.focus(options);
  }

  /**
   * Gets the Field directive binding that should be focused when the developer calls
   * `focusBoundControl` on this node.
   *
   * This will prioritize focusable bindings to this node, and if multiple exist, it will return
   * the first one in the DOM. If no focusable bindings exist on this node, it will return the
   * first focusable binding in the DOM for any descendant node of this one.
   */
  private getBindingForFocus():
    (FormField<unknown> & {focus: (options?: FocusOptions) => void}) | undefined {
    // First try to focus one of our own bindings.
    const own = this.formFieldBindings()
      .filter(
        (b): b is FormField<unknown> & {focus: (options?: FocusOptions) => void} =>
          b.focus !== undefined,
      )
      .reduce(
        firstInDom<FormField<unknown> & {focus: (options?: FocusOptions) => void}>,
        undefined,
      );
    if (own) return own;
    // Fallback to focusing the bound control for one of our children.
    return this.structure
      .children()
      .map((child) => child.getBindingForFocus())
      .reduce(firstInDom, undefined);
  }

  /**
   * Whether a debounced sync is currently in flight.
   *
   * Gates reading {@link _pendingSync} inside {@link controlValue} so non-debounced fields never
   * allocate `_pendingSync` or subscribe it to `this.value`.
   */
  private readonly hasPendingSync = signal(false);

  /**
   * Lazily initialized linked signal holding the active debounced sync (its `AbortController` and
   * buffered value), or `undefined` if there is none.
   *
   * This is used to buffer unsynced control values while a debounce is in flight and to cancel a
   * pending debounced sync when {@link controlValue} is set again before it resolves. It also
   * cancels and clears any pending debounced sync automatically when `value` changes from another
   * source.
   */
  private _pendingSync: WritableSignal<PendingSync | undefined> | undefined;

  private getPendingSync(): WritableSignal<PendingSync | undefined> {
    return (this._pendingSync ??= linkedSignal({
      source: () => this.value(),
      computation: (_source, previous) => {
        previous?.value?.controller.abort();
        return undefined;
      },
    }));
  }

  /**
   * Clears any in-flight {@link _pendingSync} state, optionally aborting its controller afterwards
   * so synchronous `'abort'` listeners cannot have re-entrant updates clobbered.
   */
  private clearPendingSync(abort: boolean): PendingSync | undefined {
    if (!untracked(this.hasPendingSync)) {
      return undefined;
    }
    if (untracked(this.structure.isOrphaned)) {
      this.hasPendingSync.set(false);
      return undefined;
    }
    const pendingSync = this._pendingSync!;
    const pending = untracked(pendingSync);
    pendingSync.set(undefined);
    this.hasPendingSync.set(false);
    if (abort && pending) {
      pending.controller.abort();
    }
    return pending;
  }

  get fieldTree(): FieldTree<unknown> {
    return this.fieldProxy;
  }

  get logicNode(): LogicNode {
    return this.structure.logic;
  }

  get value(): WritableSignal<unknown> {
    return this.structure.value;
  }

  get keyInParent(): Signal<string | number> {
    return this.structure.keyInParent;
  }

  get errors(): Signal<ValidationError.WithFieldTree[]> {
    return this.validationState.errors;
  }

  get parseErrors(): Signal<ValidationError.WithFormField[]> {
    return this.validationState.parseErrors;
  }

  get errorSummary(): Signal<ValidationError.WithFieldTree[]> {
    return this.validationState.errorSummary;
  }

  get pending(): Signal<boolean> {
    return this.validationState.pending;
  }

  get valid(): Signal<boolean> {
    return this.validationState.valid;
  }

  get invalid(): Signal<boolean> {
    return this.validationState.invalid;
  }

  get dirty(): Signal<boolean> {
    return this.nodeState.dirty;
  }

  get touched(): Signal<boolean> {
    return this.nodeState.touched;
  }

  get disabled(): Signal<boolean> {
    return this.nodeState.disabled;
  }

  get disabledReasons(): Signal<readonly DisabledReason[]> {
    return this.nodeState.disabledReasons;
  }

  get hidden(): Signal<boolean> {
    return this.nodeState.hidden;
  }

  get readonly(): Signal<boolean> {
    return this.nodeState.readonly;
  }

  get formFieldBindings(): Signal<readonly FormField<unknown>[]> {
    return this.nodeState.formFieldBindings;
  }

  get submitting(): Signal<boolean> {
    return this.submitState.submitting;
  }

  get name(): Signal<string> {
    return this.nodeState.name;
  }

  get max(): Signal<{} | undefined> | undefined {
    const maxKey = this.metadata(MAX)?.();
    return maxKey ? this.metadata(maxKey) : undefined;
  }

  get maxLength(): Signal<number | undefined> | undefined {
    return this.metadata(MAX_LENGTH);
  }

  get min(): Signal<{} | undefined> | undefined {
    const minKey = this.metadata(MIN)?.();
    return minKey ? this.metadata(minKey) : undefined;
  }

  get minLength(): Signal<number | undefined> | undefined {
    return this.metadata(MIN_LENGTH);
  }

  get pattern(): Signal<readonly RegExp[]> {
    return this.metadata(PATTERN) ?? EMPTY;
  }

  get required(): Signal<boolean> {
    return this.metadata(REQUIRED) ?? FALSE;
  }

  metadata<M>(key: MetadataKey<M, any, any>): M | undefined {
    return this.metadataState.get(key);
  }

  getError<K extends NgValidationError['kind']>(
    kind: K,
  ): (Extract<NgValidationError, {kind: K}> & ValidationError.WithFieldTree) | undefined;
  getError(kind: string): ValidationError.WithFieldTree | undefined;
  getError(kind: string): ValidationError.WithFieldTree | undefined {
    return this.errors().find((e) => e.kind === kind);
  }

  hasMetadata(key: MetadataKey<any, any, any>): boolean {
    return this.metadataState.has(key);
  }

  markAsTouched(options?: MarkAsTouchedOptions): void {
    if (this.structure.isOrphaned()) {
      return;
    }
    untracked(() => {
      this.markAsTouchedInternal(options);
    });
  }

  markAsTouchedInternal(options?: MarkAsTouchedOptions): void {
    if (this.structure.isOrphaned()) {
      return;
    }
    const skipValidation = this.validationState.shouldSkipValidation();
    if (!skipValidation) {
      this.nodeState.markAsTouched();
    }
    // Flush even when validation is skipped: the debounce writes the value anyway, and flushing
    // makes it land before a submit action reads the model.
    this.flushSync();
    if (options?.skipDescendants) {
      return;
    }
    // Inactive subtrees stay lazy: only fields that already exist can have a pending value.
    const children = skipValidation
      ? this.structure.materializedChildren()
      : this.structure.children();
    for (const child of children) {
      child.markAsTouchedInternal();
    }
  }

  /**
   * Marks this specific field as dirty.
   */
  markAsDirty(): void {
    this.nodeState.markAsDirty();
  }

  /**
   * Marks this specific field as pristine.
   */
  markAsPristine(): void {
    this.nodeState.markAsPristine();
  }

  /**
   * Marks this specific field as untouched.
   */
  markAsUntouched(): void {
    this.nodeState.markAsUntouched();
  }

  /**
   * Resets the {@link touched} and {@link dirty} state of the field and its descendants.
   *
   * Note this does not change the data model, which can be reset directly if desired.
   *
   * @param value Optional value to set to the form. If not passed, the value will not be changed.
   */
  reset(value?: unknown): void {
    untracked(() => {
      const fieldManager = this.structure.fieldManager;
      fieldManager.ensureInitialLogicMaterialized(this.structure.root.structure);
      const onReset = fieldManager.onReset;
      if (onReset !== undefined) {
        onReset(this, () => this._reset(value));
      } else {
        this._reset(value);
      }
    });
  }

  /**
   * Resets interaction state (`dirty`, `touched`, `controlValue`, and control bindings) on this
   * node and its descendants without triggering link re-baselining.
   * @internal
   */
  resetInteractionState(): void {
    untracked(() => this._reset());
  }

  private _reset(value?: unknown) {
    this.clearPendingSync(/* abort */ true);

    if (value !== undefined) {
      this.value.set(value);
    }

    this.nodeState.markAsUntouched();
    this.nodeState.markAsPristine();

    for (const binding of this.formFieldBindings()) {
      binding.reset();
    }

    for (const child of this.structure.materializedChildren()) {
      child._reset();
    }
  }

  /**
   * Reloads all asynchronous validators for this field and its descendants.
   */
  reloadValidation(): void {
    untracked(() => this._reloadValidation());
  }

  private _reloadValidation(): void {
    const keys = this.logicNode.logic.getMetadataKeys();
    for (const key of keys) {
      if (key[IS_ASYNC_VALIDATION_RESOURCE]) {
        const resource = this.metadata(key)! as Resource<unknown> &
          Partial<Pick<WritableResource<unknown>, 'reload'>>;
        resource.reload?.();
      }
    }

    for (const child of this.structure.children()) {
      child._reloadValidation();
    }
  }

  /**
   * Creates a linked signal derived from any in-flight {@link _pendingSync} or {@link value},
   * initiating a {@link debounceSync} when set.
   */
  private controlValueSignal(): WritableSignal<unknown> {
    return linkedSignal(
      () => {
        if (this.hasPendingSync()) {
          const pending = this._pendingSync!();
          if (pending !== undefined) {
            return pending.value;
          }
        }
        return this.value();
      },
      {
        set: (newValue) => {
          if (untracked(this.structure.isOrphaned)) {
            return;
          }
          // We intentionally allow same-value updates here to ensure that setting the control value
          // (even to the same value) still marks the control as dirty.
          this.markAsDirty();
          this.debounceSync(newValue);
        },
      },
    );
  }

  /**
   * If there is a pending sync, abort it and sync immediately.
   */
  flushSync(): void {
    if (untracked(this.structure.isOrphaned)) {
      return;
    }
    const pending = this.clearPendingSync(/* abort */ false);
    if (pending && !pending.controller.signal.aborted) {
      try {
        this.value.set(pending.value);
      } finally {
        pending.controller.abort();
      }
    }
  }

  /**
   * Initiates a debounced sync of `newValue` to {@link value}.
   *
   * If a debouncer is configured and returns a `Promise`, `newValue` is buffered in
   * {@link _pendingSync} until the debouncer resolves. If no debouncer is configured (or the
   * debouncer returns synchronously), the synchronization happens synchronously with no extra
   * allocations. If {@link controlValue} is updated again while a debounce is pending, the
   * previous debounce operation is aborted in favor of the new one.
   */
  private debounceSync(newValue: unknown): void {
    this.clearPendingSync(/* abort */ true);
    const debouncer = untracked(this.nodeState.debouncer);

    if (debouncer) {
      const controller = new AbortController();
      const promise = debouncer(controller.signal);
      if (promise) {
        this.awaitDebouncedSync(promise, controller, newValue);
        return;
      }
    }

    if (untracked(this.structure.isOrphaned)) {
      return;
    }

    this.value.set(newValue);
  }

  private async awaitDebouncedSync(
    promise: Promise<void>,
    controller: AbortController,
    newValue: unknown,
  ): Promise<void> {
    const pending: PendingSync = {controller, value: newValue};
    const pendingSync = this.getPendingSync();
    pendingSync.set(pending);
    this.hasPendingSync.set(true);
    try {
      await promise;
    } catch (err) {
      if (!untracked(this.structure.isOrphaned) && untracked(pendingSync) === pending) {
        pendingSync.set(undefined);
        this.hasPendingSync.set(false);
      }
      throw err;
    }
    if (untracked(this.structure.isOrphaned)) {
      this.hasPendingSync.set(false);
      return;
    }
    const current = untracked(pendingSync);
    if (controller.signal.aborted || current !== pending) {
      if (current === undefined) {
        this.hasPendingSync.set(false);
      }
      return; // Do not sync if the debounce was aborted or superseded.
    }
    pendingSync.set(undefined);
    this.hasPendingSync.set(false);
    this.value.set(newValue);
  }

  /**
   * Creates a new root field node for a new form.
   */
  static newRoot<T>(
    fieldManager: FormFieldManager,
    value: WritableSignal<T>,
    pathNode: FieldPathNode,
    adapter: FieldAdapter,
  ): FieldNode {
    return adapter.newRoot(fieldManager, value, pathNode, adapter);
  }

  createStructure(options: FieldNodeOptions): ChildFieldNodeStructure | RootFieldNodeStructure {
    return options.kind === 'root'
      ? new RootFieldNodeStructure(
          this,
          options.logic,
          options.fieldManager,
          options.value,
          this.newChild.bind(this),
        )
      : new ChildFieldNodeStructure(
          this,
          options.logic,
          options.parent,
          options.identityInParent,
          options.initialKeyInParent,
          this.newChild.bind(this),
        );
  }

  private newChild(key: string, trackingId: TrackingKey | undefined, isArray: boolean): FieldNode {
    // Determine the logic for the field that we're defining.
    let childPath: FieldPathNode | undefined;
    let childLogic: LogicNode;
    if (isArray) {
      // Fields for array elements have their logic defined by the `element` mechanism.
      // TODO: other dynamic data
      childPath = this.pathNode.getChild(DYNAMIC);
      childLogic = this.structure.logic.getChild(DYNAMIC);
    } else {
      // Fields for plain properties exist in our logic node's child map.
      childPath = this.pathNode.getChild(key);
      childLogic = this.structure.logic.getChild(key);
    }

    return this.fieldAdapter.newChild({
      kind: 'child',
      parent: this as ParentFieldNode,
      pathNode: childPath,
      logic: childLogic,
      initialKeyInParent: key,
      identityInParent: trackingId,
      fieldAdapter: this.fieldAdapter,
    });
  }
}

const EMPTY = computed(() => []);
const FALSE = computed(() => false);

/**
 * Field node of a field that has children.
 * This simplifies and makes certain types cleaner.
 */
export interface ParentFieldNode extends FieldNode {
  readonly value: WritableSignal<Record<string, unknown>>;
  readonly structure: FieldNodeStructure & {value: WritableSignal<Record<string, unknown>>};
}

/** Given two elements, returns the one that appears earlier in the DOM. */
function firstInDom<T extends FormField<unknown>>(
  a: T | undefined,
  b: T | undefined,
): T | undefined {
  if (!a) return b;
  if (!b) return a;
  const position = a.element.compareDocumentPosition(b.element);
  return position & Node.DOCUMENT_POSITION_PRECEDING ? b : a;
}
