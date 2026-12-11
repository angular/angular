/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  effect,
  isSignal,
  ɵRuntimeError as RuntimeError,
  type Signal,
  signal,
  untracked,
  type ValueEqualityFn,
} from '@angular/core';
import {RuntimeErrorCode} from '../../errors';
import type {FormFieldManager} from '../../field/manager';
import type {FieldNode} from '../../field/node';
import {setBoundPathDepthForResolution} from '../../field/resolution';
import type {FieldNodeStructure} from '../../field/structure';
import {FieldPathNode} from '../../schema/path_node';
import {assertPathIsCurrent} from '../../schema/schema';
import {isArray, isObject} from '../../util/type_guards';
import type {FieldContext, LogicFn, PathKind, SchemaPath, SchemaPathRules} from '../types';
import {createManagedMetadataKey, metadata} from './metadata';

interface LinkEntry {
  readonly node: FieldNode;
  readonly on: LinkTrigger;
  readonly externalSource: boolean;
  readonly emission: Signal<{readonly value: unknown} | undefined>;
  lastEmissionError: unknown;
  evaluate(emission: {readonly value: unknown} | undefined): boolean;
  ensureBaseline(): void;
  rebaseline(): void;
  rebaselineWithEmission(emission: {readonly value: unknown} | undefined): void;
}

const UNSET = Symbol('UNSET');
const MAX_LINK_PASSES = 100;

/**
 * Controls when a `link()` rule writes its computed value to the target field.
 *
 * - `'always'` (default): Computes and applies on initial activation and whenever inputs change.
 * - `'change'`: Preserves the initial model value and only writes when inputs subsequently change
 *   through the form or via external `Signal` sources. External model replacements (such as
 *   `linkedSignal` hydration/entity switches or direct `model.set()` calls) re-baseline
 *   model-driven `'change'` rules without firing.
 *
 * @category logic
 * @experimental
 */
export type LinkTrigger = 'always' | 'change';

/**
 * Controls how a `link()` rule behaves when it re-activates after being deactivated by `when` or
 * an enclosing `applyWhen`.
 *
 * - `'rebaseline'` (default): Drops the previous source baseline on deactivation so re-activation
 *   behaves like initial activation (`on: 'change'` captures a fresh baseline without writing;
 *   `on: 'always'` runs with `previous: undefined`).
 * - `'compare'`: Remembers the last source seen while active across deactivation. On
 *   re-activation, compares against that remembered source — skipping if `sourceEqual` holds, or
 *   running `computation` with `previous` defined if the source drifted while inactive.
 *
 * @category logic
 * @experimental
 */
export type LinkReactivateMode = 'rebaseline' | 'compare';

/**
 * Controls how the target field's interaction state (`dirty`, `touched`, and parse errors) is
 * updated when a `link()` rule triggers.
 *
 * - `'preserve'` (default): Keeps existing `dirty` and `touched` state unchanged.
 * - `'reset'`: Resets `dirty`, `touched`, and parse errors on the field and its descendants
 *   (equivalent to `field().reset(linkedValue)`), even if the newly computed value equals the
 *   current value.
 *
 * @category logic
 * @experimental
 */
export type LinkFieldStateMode = 'preserve' | 'reset';

/**
 * Snapshot of the preceding `source` value and the target field's current value prior to applying
 * a `link()` update.
 *
 * @template TSource The type returned by the `source` expression.
 * @template TValue The value type of the target field.
 *
 * @category logic
 * @experimental
 */
export interface LinkPrevious<TSource, TValue> {
  /** The source value from the preceding link evaluation. */
  readonly source: TSource;
  /** The target field's current value prior to this update (including manual edits). */
  readonly value: TValue;
}

/**
 * Field context passed to the `computation` callback of a source-driven `link()` rule.
 *
 * @template TValue The value type of the target field.
 * @template TSource The type returned by the `source` expression.
 * @template TPathKind The kind of path the rule is bound to (root, child, or item of an array).
 * @template TPrevious The type of {@link LinkPrevious} exposed as `previous`.
 *
 * @category logic
 * @experimental
 */
export type LinkContext<
  TValue,
  TSource,
  TPathKind extends PathKind = PathKind.Root,
  TPrevious extends LinkPrevious<TSource, TValue> | undefined =
    LinkPrevious<TSource, TValue> | undefined,
> = FieldContext<TValue, TPathKind> & {
  /**
   * Snapshot of the prior source and target values before applying the current update.
   *
   * - `undefined` on initial evaluation when `on` is `'always'` (default).
   * - Always defined when `on` is `'change'`.
   */
  readonly previous: TPrevious;
};

/**
 * Configuration options for a source-driven `link()` rule.
 *
 * Separating `source` from `computation` guarantees that `computation` only runs when `source`
 * produces a new value (compared via `Object.is`). `computation` executes **untracked** so reading
 * the target field or sibling values does not introduce unintended triggers.
 *
 * @template TValue The value type of the target field.
 * @template TSource The type returned by `source`.
 * @template TPathKind The kind of path the rule is bound to (root, child, or item of an array).
 * @template TTrigger The literal `LinkTrigger` configured via `on`.
 *
 * @category logic
 * @experimental
 */
export interface LinkOptions<
  TValue,
  TSource,
  TPathKind extends PathKind = PathKind.Root,
  TTrigger extends LinkTrigger = LinkTrigger,
> {
  /**
   * Reactive source whose changes trigger {@link computation}. Accepts a `LogicFn`
   * (e.g. `({valueOf}) => valueOf(p.country)`) or any Angular `Signal<TSource>`.
   */
  readonly source:
    Signal<TSource> | ((ctx: FieldContext<NoInfer<TValue>, NoInfer<TPathKind>>) => TSource);

  /**
   * Computes the next value for the target field when {@link source} changes.
   *
   * This function executes **untracked**; only reads inside {@link source} (and any enclosing
   * `when` / `applyWhen` predicates) trigger re-evaluation.
   */
  readonly computation: (
    source: NoInfer<TSource>,
    ctx: LinkContext<
      NoInfer<TValue>,
      NoInfer<TSource>,
      NoInfer<TPathKind>,
      [TTrigger] extends ['change']
        ? LinkPrevious<NoInfer<TSource>, NoInfer<TValue>>
        : LinkPrevious<NoInfer<TSource>, NoInfer<TValue>> | undefined
    >,
  ) => NoInfer<TValue>;

  /**
   * A reactive predicate controlling whether this link rule is currently active.
   * When `false`, the rule does not evaluate its inputs or modify the target field.
   */
  readonly when?: NoInfer<LogicFn<TValue, boolean, TPathKind>>;

  /**
   * Determines whether the rule writes on activation as well as subsequent changes.
   *
   * - `'always'` (default): Computes and applies on initial activation, whenever `source` changes,
   *   and whenever the rule transitions from inactive to active (unless `onReactivate` is
   *   `'compare'`).
   * - `'change'`: Captures the active `source` snapshot as its baseline without writing (on
   *   initial activation, on explicit `reset()`, on external model replacements such as
   *   `linkedSignal` hydration, and on `when`/`applyWhen` re-activation unless `onReactivate` is
   *   `'compare'`), preserving the existing model value and guaranteeing `ctx.previous` is defined
   *   inside `computation`.
   */
  readonly on?: TTrigger;

  /**
   * Controls how the rule behaves when it re-activates after `when` or an enclosing `applyWhen`
   * became `false`.
   *
   * - `'rebaseline'` (default): Drops the baseline on deactivation; re-activation captures a new
   *   baseline (`on: 'change'`) or runs with `previous: undefined` (`on: 'always'`).
   * - `'compare'`: Remembers the last active `source` across deactivation and compares against it
   *   on re-activation, firing with `previous` defined if the source drifted while inactive. Useful
   *   when gating on async state (such as `when: () => options.hasValue()`) where `source` changes
   *   while the resource reloads. Explicit `reset()` calls and external model replacements still
   *   clear the remembered baseline.
   */
  readonly onReactivate?: LinkReactivateMode;

  /**
   * Custom equality function used to compare consecutive values produced by {@link source}.
   * When equal, {@link computation} is skipped and {@link fieldState} is not reset.
   * Useful when `source` returns a tuple or object bundling multiple fields.
   * Defaults to `Object.is`.
   */
  readonly sourceEqual?: ValueEqualityFn<NoInfer<TSource>>;

  /**
   * Custom equality function used to compare the target field's current value against the newly
   * computed value. When equal, writing to the model signal is skipped.
   * Defaults to `Object.is`.
   */
  readonly equal?: ValueEqualityFn<NoInfer<TValue>>;

  /**
   * How to update the target field's interaction state when the link rule triggers:
   *
   * - `'preserve'` (default): Keeps existing `dirty` and `touched` state unchanged.
   * - `'reset'`: Resets `dirty`, `touched`, and parse errors on the field and its descendants,
   *   even if the newly computed value equals the current value.
   */
  readonly fieldState?: LinkFieldStateMode;
}

/**
 * Declares a reactive value link rule for a form field, following Angular's `linkedSignal` mental
 * model.
 *
 * All reactive reads inside `computation` are tracked; whenever they change, the returned value is
 * written back to the underlying form model. Manual edits to the target field are preserved until
 * the tracked dependencies change again. Multiple `link()` rules may target the same field and
 * execute in declaration order.
 *
 * Writes through the form (`field().value.set()`, `field().value.update()`, and `[formField]` UI
 * controls) flush dependent `link()` rules synchronously. Direct writes to the underlying `model`
 * signal, external `Signal` changes, and initial `on: 'always'` evaluation flush through a
 * form-level coordinator `effect()` (avoiding eager reads during `form()` construction) and are
 * flushed synchronously before validation and execution in `submit()`.
 *
 * Unlike validation rules, `link()` rules continue running when a field is `readonly`, `disabled`,
 * or `hidden`. Combine with `readonly(path)` or `disabled(path)` when a linked field should not be
 * editable, or guard the rule with `applyWhen` / `when`.
 *
 * @example
 * ```ts
 * // Reactive calculated value
 * link(p.total, ({valueOf}) => valueOf(p.quantity) * valueOf(p.unitPrice));
 * ```
 *
 * @param path The target path whose value will be linked.
 * @param computation A reactive function computing the linked value for the target field.
 * @template TValue The value type of the target field.
 * @template TPathKind The kind of path the rule is bound to (root, child, or item of an array).
 *
 * @category logic
 * @experimental
 */
export function link<TValue, TPathKind extends PathKind = PathKind.Root>(
  path: SchemaPath<TValue, SchemaPathRules.Supported, TPathKind>,
  computation: NoInfer<LogicFn<TValue, TValue, TPathKind>>,
): void;

/**
 * Declares a source-driven value link rule for a form field with explicit dependency tracking and
 * access to the previous source and target values.
 *
 * Only reads inside `source` trigger re-evaluation; `computation` executes **untracked** so reading
 * other fields (including `ctx.value()`) does not trigger self-updates. When `on` is `'change'`,
 * `ctx.previous` is guaranteed to be defined and model values are preserved on setup, on `reset()`,
 * and on external model replacements (such as `linkedSignal` hydration or entity switching).
 *
 * @example
 * ```ts
 * // Hydration-safe auto-populated slug that stops overwriting once manually customized
 * link(p.slug, {
 *   source: ({valueOf}) => valueOf(p.title),
 *   on: 'change',
 *   computation: (title, {previous}) =>
 *     previous.value === slugify(previous.source) ? slugify(title) : previous.value,
 * });
 *
 * // Reset `state` when `country` changes, preserving hydrated initial data
 * link(p.state, {
 *   source: ({valueOf}) => valueOf(p.country),
 *   on: 'change',
 *   fieldState: 'reset',
 *   computation: (country, {previous}) =>
 *     allowedStates[country]?.includes(previous.value) ? previous.value : '',
 * });
 * ```
 *
 * @param path The target path whose value will be linked.
 * @param options Configuration for the source-driven link rule.
 * @template TValue The value type of the target field.
 * @template TSource The type returned by `options.source`.
 * @template TPathKind The kind of path the rule is bound to (root, child, or item of an array).
 * @template TTrigger The literal trigger mode configured via `options.on`.
 *
 * @category logic
 * @experimental
 */
export function link<
  TValue,
  TSource,
  TPathKind extends PathKind = PathKind.Root,
  const TTrigger extends LinkTrigger = 'always',
>(
  path: SchemaPath<TValue, SchemaPathRules.Supported, TPathKind>,
  options: LinkOptions<TValue, TSource, TPathKind, TTrigger>,
): void;

export function link<TValue, TSource, TPathKind extends PathKind = PathKind.Root>(
  path: SchemaPath<TValue, SchemaPathRules.Supported, TPathKind>,
  computationOrOptions:
    LogicFn<TValue, TValue, TPathKind> | LinkOptions<TValue, TSource, TPathKind>,
): void {
  assertPathIsCurrent(path);

  if (typeof computationOrOptions === 'function') {
    registerLink<TValue, TValue, TPathKind>(path, {
      when: undefined,
      on: 'always',
      onReactivate: 'rebaseline',
      externalSource: false,
      sourceEqual: Object.is,
      equal: Object.is,
      fieldState: 'preserve',
      track: computationOrOptions,
      resolve: (trackedValue) => trackedValue,
    });
    return;
  }

  const options = computationOrOptions;
  const pathNode = FieldPathNode.unwrapFieldPath(path);
  const rawSource = options.source;
  const externalSource = isSignal(rawSource);
  const normalizedSource: (ctx: FieldContext<TValue, TPathKind>) => TSource = externalSource
    ? () => rawSource()
    : rawSource;
  const boundComputation = setBoundPathDepthForResolution(
    options.computation,
    pathNode.keys.length,
  );

  registerLink<TValue, TSource, TPathKind>(path, {
    when: options.when,
    on: options.on ?? 'always',
    onReactivate: options.onReactivate ?? 'rebaseline',
    externalSource,
    sourceEqual: (options.sourceEqual ?? Object.is) as ValueEqualityFn<unknown>,
    equal: (options.equal ?? Object.is) as ValueEqualityFn<unknown>,
    fieldState: options.fieldState ?? 'preserve',
    track: normalizedSource,
    resolve: (nextSource, node, prevSource) => {
      const previous: LinkPrevious<TSource, TValue> | undefined =
        prevSource === UNSET
          ? undefined
          : {source: prevSource as TSource, value: node.structure.value() as TValue};
      const ctx = createLinkContext<TValue, TSource>(node.context, previous);
      return boundComputation(nextSource, ctx as any);
    },
  });
}

interface NormalizedLink<TValue, TTracked, TPathKind extends PathKind> {
  readonly when?: LogicFn<TValue, boolean, TPathKind>;
  readonly on: LinkTrigger;
  readonly onReactivate: LinkReactivateMode;
  readonly externalSource: boolean;
  readonly sourceEqual: ValueEqualityFn<unknown>;
  readonly equal: ValueEqualityFn<unknown>;
  readonly fieldState: LinkFieldStateMode;
  readonly track: (ctx: FieldContext<TValue, TPathKind>) => TTracked;
  readonly resolve: (tracked: TTracked, node: FieldNode, prevTracked: unknown) => TValue;
}

class LinkCoordinator {
  private readonly entries = new Set<LinkEntry>();
  private readonly entriesByStructure = new Map<FieldNodeStructure, LinkEntry[]>();
  private readonly pendingBaselines = new Set<LinkEntry>();
  private readonly seenMaterializedValues = new WeakMap<FieldNodeStructure, unknown>();
  private readonly version = signal(0);
  private lastKnownRootValue: unknown = UNSET;
  private flushing = false;
  private trackingFlush = false;
  private resetting = false;

  constructor(
    manager: FormFieldManager,
    private readonly root: FieldNodeStructure,
  ) {
    manager.flushLinks = () => this.flush(false);
    manager.onValueWrite = (root, applyWrite) => this.handleValueWrite(root, applyWrite);
    manager.onReset = (node, doReset) => this.handleReset(node, doReset);
    manager.onStructureDestroy = (structure) => this.unregisterStructure(structure);

    effect(
      () => {
        this.version();
        this.flush(true);
      },
      {injector: manager.injector},
    );
  }

  private handleValueWrite(root: FieldNodeStructure, applyWrite: () => void): void {
    if (this.flushing || this.resetting) {
      applyWrite();
      return;
    }
    untracked(() => {
      const prevValue = root.value();
      if (this.lastKnownRootValue !== UNSET && !Object.is(prevValue, this.lastKnownRootValue)) {
        this.rebaselineExternalModelWrite();
      }
      this.ensureBaselines();
      applyWrite();
      const nextValue = root.value();
      if (Object.is(prevValue, nextValue)) {
        return;
      }
      this.lastKnownRootValue = nextValue;
      this.materializeLogicSubtree(root);
      this.flush(false);
    });
  }

  private handleReset(node: FieldNode, doReset: () => void): void {
    const prevResetting = this.resetting;
    this.resetting = true;
    try {
      if (
        this.lastKnownRootValue !== UNSET &&
        !Object.is(this.root.value(), this.lastKnownRootValue)
      ) {
        this.rebaselineExternalModelWrite();
      }
      doReset();
      this.lastKnownRootValue = this.root.value();
      this.rebaselineSubtree(node);
    } finally {
      this.resetting = prevResetting;
    }
    if (!this.flushing && !this.resetting) {
      this.flush(false);
    }
  }

  private rebaselineExternalModelWrite(): void {
    this.materializeLogicSubtree(this.root);
    for (const entry of this.entries) {
      if (entry.on !== 'change' || entry.externalSource) {
        continue;
      }
      this.pendingBaselines.delete(entry);
      if (entry.node.structure.isOrphaned()) {
        continue;
      }
      entry.rebaseline();
    }
  }

  private ensureBaselines(): void {
    if (this.pendingBaselines.size === 0) {
      return;
    }
    for (const entry of this.pendingBaselines) {
      this.pendingBaselines.delete(entry);
      if (entry.node.structure.isOrphaned()) {
        continue;
      }
      entry.ensureBaseline();
    }
  }

  private rebaselineSubtree(node: FieldNode): void {
    const list = this.entriesByStructure.get(node.structure);
    if (list !== undefined) {
      for (const entry of list) {
        entry.rebaseline();
        this.pendingBaselines.delete(entry);
      }
    }
    for (const child of node.structure.materializedChildren()) {
      this.rebaselineSubtree(child);
    }
  }

  materializeLogicSubtree(structure: FieldNodeStructure): void {
    if (!structure.hasChildLogic()) {
      return;
    }
    const currentValue = structure.value();
    if (this.seenMaterializedValues.get(structure) === currentValue) {
      return;
    }
    this.seenMaterializedValues.set(structure, currentValue);
    if (!isObject(currentValue)) {
      return;
    }
    for (const child of structure.materializedChildren()) {
      this.materializeLogicSubtree(child.structure);
    }
  }

  register(entry: LinkEntry): void {
    this.entries.add(entry);
    if (entry.on === 'change') {
      this.pendingBaselines.add(entry);
    }
    const structure = entry.node.structure;
    let list = this.entriesByStructure.get(structure);
    if (list === undefined) {
      list = [];
      this.entriesByStructure.set(structure, list);
    }
    list.push(entry);
    if (!this.trackingFlush) {
      untracked(() => this.version.update((v) => v + 1));
    }
  }

  private unregisterStructure(structure: FieldNodeStructure): void {
    const list = this.entriesByStructure.get(structure);
    if (list === undefined) {
      return;
    }
    for (const entry of list) {
      this.entries.delete(entry);
      this.pendingBaselines.delete(entry);
    }
    this.entriesByStructure.delete(structure);
  }

  flush(track: boolean): void {
    if (this.flushing) {
      return;
    }
    this.flushing = true;
    this.trackingFlush = track;
    try {
      const currentRootValue = track ? this.root.value() : untracked(this.root.value);
      const isExternalModelWrite =
        this.lastKnownRootValue !== UNSET && !Object.is(currentRootValue, this.lastKnownRootValue);
      this.lastKnownRootValue = currentRootValue;
      if (isExternalModelWrite) {
        untracked(() => this.materializeLogicSubtree(this.root));
      }
      let pass = 0;
      let firstError: unknown;
      let hasError = false;
      let erroredInFlush: Set<LinkEntry> | undefined;
      while (true) {
        let wrote = false;
        let lastWritingNode: FieldNode | undefined;
        for (const entry of this.entries) {
          if (erroredInFlush?.has(entry)) {
            continue;
          }
          const isOrphaned = track
            ? entry.node.structure.isOrphaned()
            : untracked(entry.node.structure.isOrphaned);
          if (isOrphaned) {
            this.pendingBaselines.delete(entry);
            continue;
          }
          let emission: {readonly value: unknown} | undefined;
          try {
            emission = track ? entry.emission() : untracked(entry.emission);
          } catch (err) {
            (erroredInFlush ??= new Set()).add(entry);
            if (!Object.is(err, entry.lastEmissionError)) {
              entry.lastEmissionError = err;
              if (!hasError) {
                firstError = err;
                hasError = true;
              }
            }
            continue;
          }
          entry.lastEmissionError = UNSET;
          this.pendingBaselines.delete(entry);
          if (
            pass === 0 &&
            isExternalModelWrite &&
            entry.on === 'change' &&
            !entry.externalSource
          ) {
            entry.rebaselineWithEmission(emission);
            continue;
          }
          try {
            if (entry.evaluate(emission)) {
              wrote = true;
              lastWritingNode = entry.node;
            }
          } catch (err) {
            (erroredInFlush ??= new Set()).add(entry);
            if (!hasError) {
              firstError = err;
              hasError = true;
            }
          }
        }
        if (!wrote) {
          break;
        }
        pass++;
        if (pass > MAX_LINK_PASSES) {
          const pathKeys = lastWritingNode!.structure.pathKeys();
          const pathStr = pathKeys.length === 0 ? '<root>' : `<root>.${pathKeys.join('.')}`;
          throw new RuntimeError(
            RuntimeErrorCode.LINK_CYCLE,
            (typeof ngDevMode === 'undefined' || ngDevMode) &&
              `Circular or non-converging link() rule detected on ${pathStr} after ${MAX_LINK_PASSES} consecutive passes. ` +
                `Consider adding a custom \`equal\` comparator or guarding mutual rules with \`on: 'change'\`.`,
          );
        }
      }
      if (hasError) {
        throw firstError;
      }
    } finally {
      this.lastKnownRootValue = untracked(this.root.value);
      this.flushing = false;
      this.trackingFlush = false;
    }
  }
}

function getLinkCoordinator(manager: FormFieldManager, root: FieldNodeStructure): LinkCoordinator {
  return ((manager.linkCoordinator as LinkCoordinator | undefined) ??= new LinkCoordinator(
    manager,
    root,
  ));
}

function registerLink<TValue, TTracked, TPathKind extends PathKind>(
  path: SchemaPath<TValue, SchemaPathRules.Supported, TPathKind>,
  spec: NormalizedLink<TValue, TTracked, TPathKind>,
): void {
  const {when, on, onReactivate, externalSource, sourceEqual, equal, fieldState, track, resolve} =
    spec;

  const LINK_KEY = createManagedMetadataKey<void, {readonly value: TTracked} | undefined>(
    (state, emissionSignal) => {
      const node = state as FieldNode;
      const coordinator = getLinkCoordinator(
        node.structure.fieldManager,
        node.structure.root.structure,
      );
      let wasActive = false;
      let lastTracked: unknown = UNSET;
      let lastEmission: {readonly value: TTracked} | undefined;
      let rebaselinedEmission: {readonly value: TTracked} | undefined;

      const entry: LinkEntry = {
        node,
        on,
        externalSource,
        emission: emissionSignal,
        lastEmissionError: UNSET,
        evaluate(emission) {
          if (emission === undefined) {
            wasActive = false;
            if (onReactivate === 'rebaseline') {
              lastTracked = UNSET;
            }
            lastEmission = undefined;
            rebaselinedEmission = undefined;
            return false;
          }
          if (emission === lastEmission) {
            return false;
          }
          lastEmission = emission as {readonly value: TTracked};

          const nextTracked = emission.value as TTracked;
          const becameActive = !wasActive;
          wasActive = true;

          if (rebaselinedEmission === emission) {
            rebaselinedEmission = undefined;
            lastTracked = nextTracked;
            return false;
          }

          if (becameActive && lastTracked === UNSET) {
            lastTracked = nextTracked;
            if (on === 'change') {
              return false;
            }
            return untracked(() => {
              const nextValue = resolve(nextTracked, node, UNSET);
              return applyLinkedValue(node, nextValue, equal, fieldState, coordinator);
            });
          }

          if (sourceEqual(lastTracked, nextTracked)) {
            return false;
          }

          const prevTracked = lastTracked;
          lastTracked = nextTracked;

          return untracked(() => {
            const nextValue = resolve(nextTracked, node, prevTracked);
            return applyLinkedValue(node, nextValue, equal, fieldState, coordinator);
          });
        },
        ensureBaseline() {
          if (on !== 'change' || wasActive) {
            return;
          }
          try {
            const current = untracked(emissionSignal);
            if (current !== undefined) {
              wasActive = true;
              lastTracked = current.value;
              lastEmission = current;
            }
          } catch {
            // Defer error surfacing to flush() so other entries can still baseline.
          }
        },
        rebaseline() {
          try {
            this.rebaselineWithEmission(untracked(emissionSignal));
          } catch {
            // Defer error surfacing to flush() so other entries can still re-baseline.
          }
        },
        rebaselineWithEmission(emission) {
          if (on !== 'change') {
            return;
          }
          if (emission === undefined) {
            wasActive = false;
            lastTracked = UNSET;
            lastEmission = undefined;
            rebaselinedEmission = undefined;
          } else {
            wasActive = true;
            lastTracked = emission.value;
            lastEmission = emission as {readonly value: TTracked};
            rebaselinedEmission = emission as {readonly value: TTracked};
          }
        },
      };

      coordinator.register(entry);
    },
  );
  LINK_KEY.noInjector = true;

  metadata(path, LINK_KEY, (ctx) => {
    if (when && !when(ctx)) {
      return undefined;
    }
    return {value: track(ctx)};
  });
}

function applyLinkedValue(
  node: FieldNode,
  nextValue: unknown,
  equal: ValueEqualityFn<unknown>,
  fieldState: LinkFieldStateMode,
  coordinator: LinkCoordinator,
): boolean {
  const currentValue = node.structure.value();
  const valueChanged = !equal(currentValue, nextValue);
  if (valueChanged) {
    const valueToWrite = preserveArrayIdentity(
      currentValue,
      nextValue,
      node.structure.parent?.structure.identitySymbol,
    );
    node.value.set(valueToWrite);
    if (isObject(valueToWrite)) {
      // Materialize any new descendants that carry schema logic (e.g. `applyEach` links) so they
      // register and settle within the same synchronous flush pass.
      coordinator.materializeLogicSubtree(node.structure);
    }
  }
  if (fieldState === 'reset') {
    node.resetInteractionState();
  }
  return valueChanged;
}

function createLinkContext<TValue, TSource>(
  base: FieldNode['context'],
  previous: LinkPrevious<TSource, TValue> | undefined,
): LinkContext<TValue, TSource> {
  return Object.create(base, {
    previous: {
      value: previous,
      enumerable: true,
    },
  }) as LinkContext<TValue, TSource>;
}

/**
 * Copies the parent array's tracking `identitySymbol` when replacing an array item object so
 * existing child `FieldNode` identity (`dirty`, `touched`, focus, DOM bindings) is preserved.
 */
function preserveArrayIdentity(
  oldItem: unknown,
  newItem: unknown,
  identitySymbol: symbol | undefined,
): unknown {
  if (
    identitySymbol === undefined ||
    !isObject(oldItem) ||
    isArray(oldItem) ||
    !Object.hasOwn(oldItem, identitySymbol) ||
    !isObject(newItem) ||
    isArray(newItem) ||
    Object.hasOwn(newItem, identitySymbol)
  ) {
    return newItem;
  }
  const trackingKey = (oldItem as Record<PropertyKey, unknown>)[identitySymbol];
  if (Object.getPrototypeOf(newItem) === Object.prototype) {
    // Clone plain objects rather than mutating in place so shared/cached objects returned by
    // `computation` are never aliased to the same tracking key across array items.
    const clone = {...(newItem as Record<string, unknown>)};
    (clone as Record<PropertyKey, unknown>)[identitySymbol] = trackingKey;
    return clone;
  }
  if (Object.isFrozen(newItem) || !Object.isExtensible(newItem)) {
    // Avoid stripping prototypes from frozen non-plain objects (e.g. class instances, Date, Map).
    return newItem;
  }
  (newItem as Record<PropertyKey, unknown>)[identitySymbol] = trackingKey;
  return newItem;
}
