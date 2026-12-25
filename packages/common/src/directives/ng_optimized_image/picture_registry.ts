/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Service} from '@angular/core';

/**
 * Metadata needed to emit an SSR `<link rel="preload" as="image">` tag for a `<picture>` source.
 */
export interface PicturePreloadCandidate {
  src: string;
  srcset?: string;
  sizes?: string;
  media?: string;
  type?: string;
  crossOrigin: string | null;
}

/**
 * Private interface exposing the subset of `NgOptimizedImage` state needed by sibling
 * `NgOptimizedSource` directives inside the same `<picture>` element.
 */
export interface PictureImageHost {
  readonly priority: boolean;
  readonly fill: boolean;
  readonly width: number | undefined;
  readonly height: number | undefined;
  readonly sizes: string | undefined;
  readonly crossOrigin: string | null;
  getLoadingBehavior(): string;
  getAspectRatio(): number | null;
  registerAutoSizesTeardown(): void;
}

/**
 * Private interface exposing a registered `NgOptimizedSource` directive to its sibling
 * `NgOptimizedImage` inside the same `<picture>` element.
 */
export interface PictureSourceParticipant {
  readonly sourceElement: HTMLSourceElement;
  readonly media: string | undefined;
  readonly type: string | undefined;
  readonly width: number | undefined;
  readonly height: number | undefined;
  initializeWithImage(img: PictureImageHost): void;
  getPreloadCandidate(): PicturePreloadCandidate | null;
  ownsUrl(url: string, win: Window): boolean;
}

/**
 * Tracks the `NgOptimizedImage` host and `NgOptimizedSource` participants sharing a single
 * `<picture>` element.
 */
export class PictureGroup {
  image: PictureImageHost | null = null;
  readonly sources: Set<PictureSourceParticipant> = new Set();

  /**
   * Returns registered sources ordered according to their DOM position inside `pictureElement`.
   */
  getOrderedSources(pictureElement: Node): PictureSourceParticipant[] {
    if (this.sources.size <= 1) {
      return Array.from(this.sources);
    }

    const byElement = new Map<Node, PictureSourceParticipant>();
    for (const source of this.sources) {
      byElement.set(source.sourceElement, source);
    }

    const ordered: PictureSourceParticipant[] = [];
    const childNodes = pictureElement.childNodes;
    for (let i = 0; i < childNodes.length; i++) {
      const match = byElement.get(childNodes[i]);
      if (match) {
        ordered.push(match);
        byElement.delete(childNodes[i]);
      }
    }

    // Preserve any registered sources not currently found directly under `childNodes`.
    for (const remaining of byElement.values()) {
      ordered.push(remaining);
    }

    return ordered;
  }
}

/**
 * Coordinates sibling `NgOptimizedSource` and `NgOptimizedImage` directives inside `<picture>`
 * elements. Scoped per application injector via `@Service()` and backed by a `WeakMap` so SSR
 * requests and test runs stay isolated and detached `<picture>` nodes are garbage-collected.
 */
@Service()
export class PictureRegistry {
  private readonly groups = new WeakMap<Node, PictureGroup>();

  get(pictureElement: Node): PictureGroup | undefined {
    return this.groups.get(pictureElement);
  }

  getOrCreate(pictureElement: Node): PictureGroup {
    let group = this.groups.get(pictureElement);
    if (!group) {
      group = new PictureGroup();
      this.groups.set(pictureElement, group);
    }
    return group;
  }
}

/**
 * Selects the preload candidates to emit for a `<picture>` element.
 *
 * Unlike `<picture>`, `<link rel="preload">` tags do not short-circuit on the first matching
 * format. To avoid double-downloading fallback formats:
 * - If any candidate specifies a non-empty `media` query, only candidates with a non-empty
 *   `media` query are selected, deduplicated by normalized `media` string in document order
 *   (keeping the first/preferred format per media condition).
 * - Otherwise (pure format switching), only the first candidate is selected.
 */
export function selectPicturePreloadCandidates(
  orderedSources: ReadonlyArray<PictureSourceParticipant>,
): PicturePreloadCandidate[] {
  const candidates: PicturePreloadCandidate[] = [];
  for (const source of orderedSources) {
    const candidate = source.getPreloadCandidate();
    if (candidate) {
      candidates.push(candidate);
    }
  }

  if (candidates.length === 0) {
    return [];
  }

  const hasMedia = candidates.some((c) => Boolean(c.media?.trim()));
  if (!hasMedia) {
    return [candidates[0]];
  }

  const seenMedia = new Set<string>();
  const selected: PicturePreloadCandidate[] = [];
  for (const candidate of candidates) {
    const normalizedMedia = candidate.media?.trim();
    if (!normalizedMedia || seenMedia.has(normalizedMedia)) {
      continue;
    }
    seenMedia.add(normalizedMedia);
    selected.push(candidate);
  }

  return selected;
}
