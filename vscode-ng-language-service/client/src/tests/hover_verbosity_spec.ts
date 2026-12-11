/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type * as vscode from 'vscode';

import {
  getRequestedVerbosityLevel,
  toMaximumHoverLength,
  toVerbosityHover,
} from '../hover_verbosity';

describe('hover verbosity', () => {
  describe('toVerbosityHover', () => {
    it('keeps the hover and records the level it was requested with', () => {
      const hover = createHover();
      const verbosityHover = toVerbosityHover(hover, 2, /* canIncreaseVerbosity */ true);

      expect<vscode.Hover>(verbosityHover).toBe(hover);
      expect(verbosityHover.contents).toEqual(['contents']);
      expect(verbosityHover.verbosityLevel).toBe(2);
      expect(verbosityHover.canIncreaseVerbosity).toBeTrue();
    });

    it('reports whether the verbosity can be increased', () => {
      expect(toVerbosityHover(createHover(), 0, true).canIncreaseVerbosity).toBeTrue();
      expect(toVerbosityHover(createHover(), 0, false).canIncreaseVerbosity).toBeFalse();
    });

    it('only allows decreasing the verbosity above the lowest level', () => {
      expect(toVerbosityHover(createHover(), 0, true).canDecreaseVerbosity).toBeFalse();
      expect(toVerbosityHover(createHover(), 1, true).canDecreaseVerbosity).toBeTrue();
      expect(toVerbosityHover(createHover(), 3, false).canDecreaseVerbosity).toBeTrue();
    });
  });

  describe('getRequestedVerbosityLevel', () => {
    it('requests the lowest level when there is no context', () => {
      expect(getRequestedVerbosityLevel(undefined)).toBe(0);
    });

    it('requests the lowest level when the context is empty', () => {
      expect(getRequestedVerbosityLevel({})).toBe(0);
    });

    it('applies the delta to the lowest level when there is no previous hover', () => {
      expect(getRequestedVerbosityLevel({verbosityDelta: 1})).toBe(1);
    });

    it('applies the delta to the lowest level when the previous hover is not one of ours', () => {
      expect(getRequestedVerbosityLevel({verbosityDelta: 1, previousHover: createHover()})).toBe(1);
    });

    it('increases the level of the previous hover', () => {
      const previousHover = toVerbosityHover(createHover(), 1, true);
      expect(getRequestedVerbosityLevel({verbosityDelta: 1, previousHover})).toBe(2);
    });

    it('decreases the level of the previous hover', () => {
      const previousHover = toVerbosityHover(createHover(), 2, true);
      expect(getRequestedVerbosityLevel({verbosityDelta: -1, previousHover})).toBe(1);
    });

    it('applies deltas larger than one', () => {
      const previousHover = toVerbosityHover(createHover(), 1, true);
      expect(getRequestedVerbosityLevel({verbosityDelta: 3, previousHover})).toBe(4);
    });

    it('keeps the level of the previous hover when there is no delta', () => {
      const previousHover = toVerbosityHover(createHover(), 2, true);
      expect(getRequestedVerbosityLevel({previousHover})).toBe(2);
    });

    it('never requests a level below the lowest one', () => {
      const previousHover = toVerbosityHover(createHover(), 1, true);
      expect(getRequestedVerbosityLevel({verbosityDelta: -5, previousHover})).toBe(0);
      expect(getRequestedVerbosityLevel({verbosityDelta: -1})).toBe(0);
    });

    it('ignores a delta that is not an integer', () => {
      const previousHover = toVerbosityHover(createHover(), 1, true);
      expect(getRequestedVerbosityLevel({verbosityDelta: Number.NaN, previousHover})).toBe(1);
      expect(
        getRequestedVerbosityLevel({verbosityDelta: '1' as unknown as number, previousHover}),
      ).toBe(1);
    });
  });

  describe('toMaximumHoverLength', () => {
    it('accepts positive integers', () => {
      expect(toMaximumHoverLength(1)).toBe(1);
      expect(toMaximumHoverLength(500)).toBe(500);
    });

    it('falls back to the default for anything else', () => {
      expect(toMaximumHoverLength(undefined)).toBeUndefined();
      expect(toMaximumHoverLength(null)).toBeUndefined();
      expect(toMaximumHoverLength(0)).toBeUndefined();
      expect(toMaximumHoverLength(-1)).toBeUndefined();
      expect(toMaximumHoverLength(1.5)).toBeUndefined();
      expect(toMaximumHoverLength(Number.POSITIVE_INFINITY)).toBeUndefined();
      expect(toMaximumHoverLength('500')).toBeUndefined();
    });
  });
});

/** Creates a stand-in for a `vscode.Hover`, which cannot be constructed outside of VS Code. */
function createHover(): vscode.Hover {
  return {contents: ['contents'], range: undefined};
}
