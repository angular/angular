/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  DOCUMENT,
  ɵformatRuntimeError as formatRuntimeError,
  inject,
  Renderer2,
  Service,
} from '@angular/core';

import {RuntimeErrorCode} from '../../errors';

import {PicturePreloadCandidate} from './picture_registry';
import {DEFAULT_PRELOADED_IMAGES_LIMIT, PRELOADED_IMAGES} from './tokens';

/**
 * @description Contains the logic needed to track and add preload link tags to the `<head>` tag. It
 * will also track what images have already had preload link tags added so as to not duplicate link
 * tags.
 *
 * In dev mode this service will validate that the number of preloaded images does not exceed the
 * configured default preloaded images limit: {@link DEFAULT_PRELOADED_IMAGES_LIMIT}.
 */
@Service()
export class PreloadLinkCreator {
  private readonly preloadedImages = inject(PRELOADED_IMAGES);
  private readonly document = inject(DOCUMENT);
  private preloadedImageCount = 0;
  private errorShown = false;

  /**
   * @description Add a preload `<link>` to the `<head>` of the `index.html` that is served from the
   * server while using Angular Universal and SSR to kick off image loads for high priority images.
   *
   * The `sizes` (passed in from the user) and `srcset` (parsed and formatted from `ngSrcset`)
   * properties used to set the corresponding attributes, `imagesizes` and `imagesrcset`
   * respectively, on the preload `<link>` tag so that the correctly sized image is preloaded from
   * the CDN.
   *
   * {@link https://web.dev/preload-responsive-images/#imagesrcset-and-imagesizes}
   *
   * @param renderer The `Renderer2` passed in from the directive
   * @param src The original src of the image that is set on the `ngSrc` input.
   * @param srcset The parsed and formatted srcset created from the `ngSrcset` input
   * @param sizes The value of the `sizes` attribute passed in to the `<img>` tag
   * @param crossOrigin The value of the `crossorigin` attribute passed in to the `<img>` tag
   * @param media Optional `media` query attribute for `<picture>` sources
   * @param type Optional MIME `type` attribute for `<picture>` sources
   * @param countTowardsLimit Whether this link increments the preloaded image count limit
   * @returns `true` if a new preload `<link>` tag was appended, `false` if it was deduplicated.
   */
  createPreloadLinkTag(
    renderer: Renderer2,
    src: string,
    srcset?: string,
    sizes?: string,
    crossOrigin?: string | null,
    media?: string,
    type?: string,
    countTowardsLimit = true,
  ): boolean {
    const preloadKey = getPreloadKey(src, crossOrigin, media, type);

    if (countTowardsLimit) {
      this.warnIfOverPreloadLimit();
    }

    if (this.preloadedImages.has(preloadKey)) {
      return false;
    }

    this.preloadedImages.add(preloadKey);
    if (countTowardsLimit) {
      this.preloadedImageCount++;
    }

    const preload = renderer.createElement('link');
    renderer.setAttribute(preload, 'as', 'image');
    renderer.setAttribute(preload, 'href', src);
    renderer.setAttribute(preload, 'rel', 'preload');
    renderer.setAttribute(preload, 'fetchpriority', 'high');

    if (crossOrigin != null) {
      renderer.setAttribute(preload, 'crossorigin', crossOrigin);
    }

    if (sizes) {
      renderer.setAttribute(preload, 'imageSizes', sizes);
    }

    if (srcset) {
      renderer.setAttribute(preload, 'imageSrcset', srcset);
    }

    if (media) {
      renderer.setAttribute(preload, 'media', media);
    }

    if (type) {
      renderer.setAttribute(preload, 'type', type);
    }

    renderer.appendChild(this.document.head, preload);
    return true;
  }

  /**
   * Emits preload `<link>` tags for a `<picture>` element while counting the entire `<picture>`
   * as a single image towards {@link DEFAULT_PRELOADED_IMAGES_LIMIT}.
   */
  createPicturePreloadLinkTags(
    renderer: Renderer2,
    candidates: ReadonlyArray<PicturePreloadCandidate>,
  ): void {
    if (candidates.length === 0) {
      return;
    }

    const hasNewCandidate = candidates.some(
      (c) => !this.preloadedImages.has(getPreloadKey(c.src, c.crossOrigin, c.media, c.type)),
    );
    if (hasNewCandidate) {
      this.warnIfOverPreloadLimit();
    }

    let createdAny = false;
    for (const candidate of candidates) {
      const created = this.createPreloadLinkTag(
        renderer,
        candidate.src,
        candidate.srcset,
        candidate.sizes,
        candidate.crossOrigin,
        candidate.media,
        candidate.type,
        /* countTowardsLimit */ false,
      );
      createdAny = createdAny || created;
    }

    if (createdAny) {
      this.preloadedImageCount++;
    }
  }

  private warnIfOverPreloadLimit(): void {
    if (
      ngDevMode &&
      !this.errorShown &&
      this.preloadedImageCount >= DEFAULT_PRELOADED_IMAGES_LIMIT
    ) {
      this.errorShown = true;
      console.warn(
        formatRuntimeError(
          RuntimeErrorCode.TOO_MANY_PRELOADED_IMAGES,
          `The \`NgOptimizedImage\` directive has detected that more than ` +
            `${DEFAULT_PRELOADED_IMAGES_LIMIT} images were marked as priority. ` +
            `This might negatively affect an overall performance of the page. ` +
            `To fix this, remove the "priority" attribute from images with less priority.`,
        ),
      );
    }
  }
}

function getPreloadKey(
  src: string,
  crossOrigin?: string | null,
  media?: string,
  type?: string,
): string {
  const baseKey = `${src}:${getCrossOriginMode(crossOrigin)}`;
  return media || type ? `${baseKey}:${media ?? ''}:${type ?? ''}` : baseKey;
}

function getCrossOriginMode(crossOrigin?: string | null): string | null {
  if (crossOrigin == null) {
    return null;
  }

  return crossOrigin.toLowerCase() === 'use-credentials' ? 'use-credentials' : 'anonymous';
}
