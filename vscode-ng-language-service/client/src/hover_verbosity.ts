/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type * as vscode from 'vscode';

/**
 * Mirrors the `HoverContext` of VS Code's proposed `editorHoverVerbosityLevel` API, which is not
 * part of `@types/vscode` yet:
 * https://github.com/microsoft/vscode/blob/main/src/vscode-dts/vscode.proposed.editorHoverVerbosityLevel.d.ts
 *
 * VS Code passes the context to hover providers when the user increases or decreases the
 * verbosity of a hover that declared it supports doing so.
 *
 * Since the API is a proposal, everything read from the context is optional: if VS Code stops
 * passing it, or changes its shape, hovers fall back to the regular, non-expandable ones.
 */
export interface HoverContext {
  /** The delta by which to increase or decrease the verbosity level of the previous hover. */
  readonly verbosityDelta?: number;
  /** The previous hover returned by the provider for the same position. */
  readonly previousHover?: vscode.Hover;
}

/**
 * A hover whose type definitions can be expanded through VS Code's "Increase Hover Verbosity"
 * action. `canIncreaseVerbosity` and `canDecreaseVerbosity` mirror VS Code's proposed
 * `VerboseHover` and are ignored by versions of VS Code that do not support the feature.
 */
export interface VerbosityHover extends vscode.Hover {
  /** Verbosity level this hover was requested with. */
  readonly verbosityLevel: number;
  readonly canIncreaseVerbosity: boolean;
  readonly canDecreaseVerbosity: boolean;
}

/**
 * Marks the hover as one that was requested with the given verbosity level, so that the level can
 * be recovered when VS Code hands the hover back as `HoverContext.previousHover`.
 */
export function toVerbosityHover<T extends vscode.Hover>(
  hover: T,
  verbosityLevel: number,
  canIncreaseVerbosity: boolean,
): T & VerbosityHover {
  return Object.assign(hover, {
    verbosityLevel,
    canIncreaseVerbosity,
    canDecreaseVerbosity: verbosityLevel > 0,
  });
}

/** Computes the verbosity level to request from the server for the given hover context. */
export function getRequestedVerbosityLevel(context: HoverContext | undefined): number {
  if (context === undefined) {
    return 0;
  }
  const previousLevel = isVerbosityHover(context.previousHover)
    ? context.previousHover.verbosityLevel
    : 0;
  const verbosityDelta = Number.isSafeInteger(context.verbosityDelta) ? context.verbosityDelta! : 0;
  return Math.max(0, previousLevel + verbosityDelta);
}

/**
 * Validates the value of the `js/ts.hover.maximumLength` setting, mirroring what the built-in
 * TypeScript extension accepts. Returns `undefined`, i.e. TypeScript's default, for anything else.
 */
export function toMaximumHoverLength(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function isVerbosityHover(hover: vscode.Hover | undefined): hover is VerbosityHover {
  const verbosityLevel = (hover as Partial<VerbosityHover> | undefined)?.verbosityLevel;
  return typeof verbosityLevel === 'number' && Number.isSafeInteger(verbosityLevel);
}
