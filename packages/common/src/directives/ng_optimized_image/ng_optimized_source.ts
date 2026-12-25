/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  AfterViewInit,
  booleanAttribute,
  DestroyRef,
  Directive,
  ElementRef,
  ɵIMAGE_CONFIG as IMAGE_CONFIG,
  ɵImageConfig as ImageConfig,
  inject,
  Injector,
  Input,
  NgZone,
  numberAttribute,
  OnChanges,
  OnInit,
  ɵperformanceMarkFeature as performanceMarkFeature,
  Renderer2,
  ɵRuntimeError as RuntimeError,
  SimpleChanges,
} from '@angular/core';

import {RuntimeErrorCode} from '../../errors';

import {sourceDirectiveDetails} from './error_helper';
import {IMAGE_LOADER, ImageLoaderConfig} from './image_loaders/image_loader';
import {LCPImageObserver} from './lcp_image_observer';
import {
  PictureImageHost,
  PicturePreloadCandidate,
  PictureRegistry,
  PictureSourceParticipant,
} from './picture_registry';
import {PreconnectLinkChecker} from './preconnect_link_checker';
import {
  assertGreaterThanZeroValue,
  assertNoComplexSizesValue,
  assertNoConflictingSrcsetValue,
  assertNoLoaderParamsWithoutLoaderValue,
  assertNonEmptyInputValue,
  assertNoNgSrcsetWithoutLoaderValue,
  assertNoPostInitInputChangeValue,
  assertNotBase64ImageValue,
  assertNotBlobUrlValue,
  assertNotMissingBuiltInLoader,
  assertValidNgSrcsetValue,
  callImageLoader,
  getAspectRatio,
  getFixedSrcset,
  getResponsiveSrcset,
  getRewrittenSrcset,
  processConfig,
  shouldGenerateAutomaticSrcset,
  unwrapSafeUrl,
  VALID_DENSITY_DESCRIPTOR_SRCSET,
  VALID_WIDTH_DESCRIPTOR_SRCSET,
} from './srcset_helpers';
import {getUrl} from './url';

const IMG_ONLY_ATTRIBUTES: readonly string[] = [
  'priority',
  'fill',
  'placeholder',
  'loading',
  'decoding',
];

/**
 * Directive that brings `NgOptimizedImage` optimizations to `<source>` elements inside a
 * `<picture>` element.
 *
 * `NgOptimizedSource` coordinates with a sibling `<img>` element that uses `NgOptimizedImage`
 * (`img[ngSrc]`) within the same `<picture>` element to:
 * - Generate optimized `srcset` URLs using the configured `ImageLoader`
 * - Support format switching (`type="image/avif"`, `type="image/webp"`) and art direction
 *   (`media`, `width`, `height`, `sizes`)
 * - Inherit `width`, `height`, `sizes`, `loading`, and `priority` behavior from the sibling `<img>`
 * - Emit SSR `<link rel="preload" as="image">` hints for priority `<picture>` elements
 * - Register `<source>` candidate URLs with dev-mode LCP and preconnect checks
 *
 * @usageNotes
 *
 * Import both `NgOptimizedImage` and `NgOptimizedSource` from `@angular/common` and use them
 * together inside a `<picture>` element:
 *
 * ```html
 * <picture>
 *   <source ngSrc="hero.avif" type="image/avif" media="(min-width: 768px)" />
 *   <source ngSrc="hero.webp" type="image/webp" />
 *   <img ngSrc="hero.jpg" width="800" height="600" priority />
 * </picture>
 * ```
 *
 * @publicApi
 * @see {@link NgOptimizedImage}
 * @see [Image Optimization Guide](guide/image-optimization)
 */
@Directive({
  selector: 'source[ngSrc]',
})
export class NgOptimizedSource implements OnInit, OnChanges, AfterViewInit {
  private readonly imageLoader = inject(IMAGE_LOADER);
  private readonly config: ImageConfig = processConfig(inject(IMAGE_CONFIG));
  private readonly renderer = inject(Renderer2);
  private readonly sourceElement: HTMLSourceElement = inject(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly pictureRegistry = inject(PictureRegistry);

  // An LCP image observer should be injected only in development mode.
  // Do not assign it to `null` to avoid having a redundant property in the production bundle.
  private lcpObserver?: LCPImageObserver;

  private _renderedSrc: string | null = null;
  private _renderedDescriptorSrcset: string | undefined = undefined;
  private _effectiveSizes: string | undefined = undefined;
  private _registeredCandidateUrls: string[] = [];
  private _pictureImage: PictureImageHost | null = null;
  private _initializedWithImage = false;

  private readonly _participant: PictureSourceParticipant;

  /**
   * Name of the source image.
   * Image name will be processed by the image loader and the final URL will be applied as the
   * `srcset` attribute of the `<source>` element (or combined with descriptors when a `srcset`
   * is generated).
   */
  @Input({required: true, transform: unwrapSafeUrl}) ngSrc!: string;

  /**
   * A comma separated list of width or density descriptors.
   * The image name will be taken from `ngSrc` and combined with the list of width or density
   * descriptors to generate the final `srcset` attribute of the `<source>` element.
   */
  @Input() ngSrcset?: string;

  /**
   * The `sizes` attribute passed through to the `<source>` element.
   * When omitted on a `<source>` without its own `width` or `ngSrcset`, the sibling `<img>`'s
   * `sizes` value is inherited.
   */
  @Input() sizes?: string;

  /**
   * Media query condition specifying when this `<source>` element should be used.
   */
  @Input() media?: string;

  /**
   * MIME type of the image resource (for example, `image/avif` or `image/webp`).
   */
  @Input() type?: string;

  /**
   * Optional intrinsic width of this `<source>` image in pixels, used for art direction.
   * When omitted, the sibling `<img>`'s `width` is inherited for srcset calculations.
   */
  @Input({transform: numberAttribute}) width: number | undefined;

  /**
   * Optional intrinsic height of this `<source>` image in pixels, used for art direction.
   * When omitted, the sibling `<img>`'s `height` is inherited for aspect-ratio calculations.
   */
  @Input({transform: numberAttribute}) height: number | undefined;

  /**
   * Data to pass through to custom loaders.
   */
  @Input() loaderParams?: {[key: string]: any};

  /**
   * Disables automatic `srcset` generation for this `<source>` element.
   */
  @Input({transform: booleanAttribute}) disableOptimizedSrcset: boolean = false;

  /**
   * Value of the `srcset` attribute if set on the host `<source>` element.
   * This input is exclusively read to assert that `srcset` is not set in conflict with `ngSrc`.
   * @internal
   */
  @Input() srcset?: string;

  constructor() {
    const self = this;
    this._participant = {
      sourceElement: this.sourceElement,
      get media(): string | undefined {
        return self.media;
      },
      get type(): string | undefined {
        return self.type;
      },
      get width(): number | undefined {
        return self.width;
      },
      get height(): number | undefined {
        return self.height;
      },
      initializeWithImage: (img: PictureImageHost): void => this.initializeWithImage(img),
      getPreloadCandidate: (): PicturePreloadCandidate | null => this.getPreloadCandidate(),
      ownsUrl: (url: string, win: Window): boolean => this.ownsUrl(url, win),
    };

    if (ngDevMode) {
      this.lcpObserver = this.injector.get(LCPImageObserver);

      this.destroyRef.onDestroy(() => {
        if (!this._pictureImage?.priority) {
          for (const candidateUrl of this._registeredCandidateUrls) {
            this.lcpObserver!.unregisterImage(candidateUrl);
          }
        }
      });
    }
  }

  /** @docs-private */
  ngOnInit(): void {
    performanceMarkFeature('NgOptimizedSource');

    const parent = this.sourceElement.parentNode;
    const isInsidePicture = parent != null && parent.nodeName.toUpperCase() === 'PICTURE';

    if (ngDevMode) {
      assertInsidePicture(this.ngSrc, isInsidePicture);
      assertNoImgOnlyAttributes(this.ngSrc, this.sourceElement);
      assertNonEmptyInputValue(this.ngSrc, 'ngSrc', this.ngSrc, sourceDirectiveDetails);
      assertValidNgSrcsetValue(
        this.ngSrc,
        this.ngSrcset,
        sourceDirectiveDetails,
        'NgOptimizedSource',
      );
      assertNoConflictingSrcsetValue(
        this.ngSrc,
        this.srcset,
        sourceDirectiveDetails,
        'NgOptimizedSource',
        /* useNgSrcInsteadOfNgSrcset */ true,
      );
      assertNotBase64ImageValue(this.ngSrc, sourceDirectiveDetails, 'NgOptimizedSource', 'srcset');
      assertNotBlobUrlValue(this.ngSrc, sourceDirectiveDetails, 'NgOptimizedSource', 'srcset');
      assertValidDimensions(this.ngSrc, this.width, this.height);
      if (!this.ngSrcset && !this.disableOptimizedSrcset && this.sizes) {
        assertNoComplexSizesValue(this.ngSrc, this.sizes, sourceDirectiveDetails);
      }
      assertNotMissingBuiltInLoader(this.ngSrc, this.imageLoader, 'NgOptimizedSource');
      assertNoNgSrcsetWithoutLoaderValue(
        this.ngSrc,
        this.ngSrcset,
        this.imageLoader,
        sourceDirectiveDetails,
      );
      assertNoLoaderParamsWithoutLoaderValue(
        this.ngSrc,
        this.loaderParams,
        this.imageLoader,
        sourceDirectiveDetails,
      );
    }

    if (isInsidePicture) {
      const group = this.pictureRegistry.getOrCreate(parent);
      group.sources.add(this._participant);
      this.destroyRef.onDestroy(() => {
        group.sources.delete(this._participant);
      });

      if (group.image) {
        this.initializeWithImage(group.image);
      }
    }
  }

  /** @docs-private */
  ngAfterViewInit(): void {
    if (ngDevMode && !this._initializedWithImage) {
      throw new RuntimeError(
        RuntimeErrorCode.INVALID_INPUT,
        `${sourceDirectiveDetails(this.ngSrc)} no sibling \`<img ngSrc>\` element was found ` +
          `inside the parent \`<picture>\` element. \`NgOptimizedSource\` must be paired with ` +
          `an \`<img>\` element using \`NgOptimizedImage\` inside the same \`<picture>\`.`,
      );
    }
  }

  /** @docs-private */
  ngOnChanges(changes: SimpleChanges<NgOptimizedSource>): void {
    if (ngDevMode) {
      assertNoPostInitInputChangeValue(
        this.ngSrc,
        changes,
        [
          'ngSrcset',
          'sizes',
          'media',
          'type',
          'width',
          'height',
          'loaderParams',
          'disableOptimizedSrcset',
        ],
        sourceDirectiveDetails,
        'NgOptimizedSource',
        'source',
      );
    }

    if (
      changes['ngSrc'] &&
      !changes['ngSrc'].isFirstChange() &&
      this._initializedWithImage &&
      this._pictureImage
    ) {
      const oldUrls = this._registeredCandidateUrls;
      const newUrls = this.updateSrcset(true);

      if (ngDevMode) {
        const ngZone = this.injector.get(NgZone);
        const priority = this._pictureImage.priority;
        ngZone.runOutsideAngular(() => {
          if (oldUrls.length === 1 && newUrls.length === 1 && oldUrls[0] !== newUrls[0]) {
            this.lcpObserver!.updateImage(oldUrls[0], newUrls[0]);
          } else {
            for (const oldUrl of oldUrls) {
              this.lcpObserver!.unregisterImage(oldUrl);
            }
            for (const newUrl of newUrls) {
              this.lcpObserver!.registerImage(newUrl, priority);
            }
          }
        });
      }
    }
  }

  private initializeWithImage(img: PictureImageHost): void {
    if (this._initializedWithImage) {
      return;
    }
    this._initializedWithImage = true;
    this._pictureImage = img;

    const effectiveWidth = this.width ?? img.width;
    const effectiveSizes = this.getEffectiveSizes(img);
    this._effectiveSizes = effectiveSizes;

    if (
      ngDevMode &&
      this.ngSrcset &&
      VALID_DENSITY_DESCRIPTOR_SRCSET.test(this.ngSrcset) &&
      effectiveWidth === undefined
    ) {
      throw new RuntimeError(
        RuntimeErrorCode.INVALID_INPUT,
        `${sourceDirectiveDetails(this.ngSrc)} \`ngSrcset\` uses density descriptors ` +
          `(\`${this.ngSrcset}\`), but no \`width\` is available on either the \`<source>\` ` +
          `element or its sibling \`<img ngSrc>\` element. To fix this, specify \`width\` ` +
          `and \`height\` or switch to width descriptors (e.g. "400w, 800w").`,
      );
    }

    if (this.width !== undefined && this.height !== undefined) {
      this.setHostAttribute('width', this.width.toString());
      this.setHostAttribute('height', this.height.toString());
    }
    if (this.media) {
      this.setHostAttribute('media', this.media);
    }
    if (this.type) {
      this.setHostAttribute('type', this.type);
    }

    const candidateUrls = this.updateSrcset(false);
    const isLazy = img.getLoadingBehavior() === 'lazy';

    if (effectiveSizes) {
      if (isLazy) {
        this.setHostAttribute('sizes', 'auto, ' + effectiveSizes);
        img.registerAutoSizesTeardown();
      } else {
        this.setHostAttribute('sizes', effectiveSizes);
      }
    } else if (this.ngSrcset && VALID_WIDTH_DESCRIPTOR_SRCSET.test(this.ngSrcset) && isLazy) {
      this.setHostAttribute('sizes', 'auto, 100vw');
      img.registerAutoSizesTeardown();
    }

    if (ngDevMode) {
      const ngZone = this.injector.get(NgZone);
      ngZone.runOutsideAngular(() => {
        for (const candidateUrl of candidateUrls) {
          this.lcpObserver!.registerImage(candidateUrl, img.priority);
        }
      });

      if (img.priority) {
        const checker = this.injector.get(PreconnectLinkChecker);
        checker.assertPreconnect(this.getRewrittenSrc(), this.ngSrc);
      }
    }
  }

  private getEffectiveSizes(img: PictureImageHost): string | undefined {
    if (this.sizes) {
      return this.sizes;
    }
    if (this.width === undefined && !this.ngSrcset) {
      return img.sizes;
    }
    return undefined;
  }

  private getEffectiveAspectRatio(): number | null {
    if (this.width !== undefined && this.height !== undefined) {
      return getAspectRatio(this.width, this.height);
    }
    return this._pictureImage?.getAspectRatio() ?? null;
  }

  private callLoader(configWithoutCustomParams: Omit<ImageLoaderConfig, 'loaderParams'>): string {
    return callImageLoader(
      this.imageLoader,
      configWithoutCustomParams,
      this.loaderParams,
      this.getEffectiveAspectRatio(),
    );
  }

  private getRewrittenSrc(): string {
    if (!this._renderedSrc) {
      this._renderedSrc = this.callLoader({src: this.ngSrc});
    }
    return this._renderedSrc;
  }

  private updateSrcset(forceSrcRecalc: boolean): string[] {
    if (forceSrcRecalc) {
      this._renderedSrc = null;
    }

    const img = this._pictureImage!;
    const effectiveWidth = this.width ?? img.width;
    const effectiveHeight = this.height ?? img.height;
    const effectiveSizes = this._effectiveSizes;
    const rewrittenSrc = this.getRewrittenSrc();

    let srcsetValue: string = rewrittenSrc;
    let descriptorSrcset: string | undefined = undefined;
    let generatedUrls: string[] = [];

    const callLoader = (cfg: Omit<ImageLoaderConfig, 'loaderParams'>): string =>
      this.callLoader(cfg);

    if (this.ngSrcset) {
      const result = getRewrittenSrcset(this.ngSrc, this.ngSrcset, effectiveWidth, callLoader);
      srcsetValue = result.srcset;
      descriptorSrcset = result.srcset;
      generatedUrls = result.urls;
    } else if (
      shouldGenerateAutomaticSrcset(
        this.imageLoader,
        this.disableOptimizedSrcset,
        this.srcset,
        effectiveSizes,
        effectiveWidth,
        effectiveHeight,
      )
    ) {
      if (effectiveSizes) {
        const result = getResponsiveSrcset(this.ngSrc, effectiveSizes, this.config, callLoader);
        srcsetValue = result.srcset;
        descriptorSrcset = result.srcset;
        generatedUrls = result.urls;
      } else if (effectiveWidth !== undefined) {
        const result = getFixedSrcset(this.ngSrc, effectiveWidth, callLoader);
        srcsetValue = result.srcset;
        descriptorSrcset = result.srcset;
        generatedUrls = result.urls;
      }
    }

    this._renderedDescriptorSrcset = descriptorSrcset;
    this.setHostAttribute('srcset', srcsetValue);

    const uniqueCandidateUrls = Array.from(new Set([rewrittenSrc, ...generatedUrls]));
    this._registeredCandidateUrls = uniqueCandidateUrls;
    return uniqueCandidateUrls;
  }

  private getPreloadCandidate(): PicturePreloadCandidate | null {
    if (!this._renderedSrc || !this._pictureImage) {
      return null;
    }
    return {
      src: this._renderedSrc,
      srcset: this._renderedDescriptorSrcset,
      sizes: this._effectiveSizes,
      media: this.media,
      type: this.type,
      crossOrigin: this._pictureImage.crossOrigin,
    };
  }

  private ownsUrl(url: string, win: Window): boolean {
    const targetHref = getUrl(url, win).href;
    return this._registeredCandidateUrls.some(
      (candidateUrl) => getUrl(candidateUrl, win).href === targetHref,
    );
  }

  private setHostAttribute(name: string, value: string): void {
    this.renderer.setAttribute(this.sourceElement, name, value);
  }
}

/***** Assert functions *****/

function assertInsidePicture(ngSrc: string, isInsidePicture: boolean): void {
  if (!isInsidePicture) {
    throw new RuntimeError(
      RuntimeErrorCode.INVALID_INPUT,
      `${sourceDirectiveDetails(ngSrc)} the \`<source>\` element is not a direct child of a ` +
        `\`<picture>\` element. \`NgOptimizedSource\` can only be used on \`<source>\` elements ` +
        `inside a \`<picture>\` element.`,
    );
  }
}

function assertNoImgOnlyAttributes(ngSrc: string, sourceElement: HTMLSourceElement): void {
  for (const attr of IMG_ONLY_ATTRIBUTES) {
    if (sourceElement.hasAttribute(attr)) {
      throw new RuntimeError(
        RuntimeErrorCode.INVALID_INPUT,
        `${sourceDirectiveDetails(ngSrc)} the \`${attr}\` attribute was set on a \`<source>\` ` +
          `element. The \`${attr}\` attribute is only supported on the sibling \`<img ngSrc>\` ` +
          `element. To fix this, move \`${attr}\` to the \`<img>\` element inside \`<picture>\`.`,
      );
    }
  }
}

function assertValidDimensions(
  ngSrc: string,
  width: number | undefined,
  height: number | undefined,
): void {
  const hasWidth = width !== undefined;
  const hasHeight = height !== undefined;
  if (hasWidth !== hasHeight) {
    const missing = hasWidth ? 'height' : 'width';
    throw new RuntimeError(
      RuntimeErrorCode.INVALID_INPUT,
      `${sourceDirectiveDetails(ngSrc)} \`${missing}\` is missing on a \`<source>\` element ` +
        `that specifies only one dimension. Provide both \`width\` and \`height\` on the ` +
        `\`<source>\` element, or omit both to inherit them from the sibling \`<img ngSrc>\`.`,
    );
  }
  if (hasWidth) {
    assertGreaterThanZeroValue(ngSrc, width, 'width', sourceDirectiveDetails);
  }
  if (hasHeight) {
    assertGreaterThanZeroValue(ngSrc, height, 'height', sourceDirectiveDetails);
  }
}
