/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  ɵformatRuntimeError as formatRuntimeError,
  ɵIMAGE_CONFIG_DEFAULTS as IMAGE_CONFIG_DEFAULTS,
  ɵImageConfig as ImageConfig,
  ɵRuntimeError as RuntimeError,
  ɵSafeValue as SafeValue,
  SimpleChanges,
  ɵunwrapSafeValue as unwrapSafeValue,
} from '@angular/core';

import {RuntimeErrorCode} from '../../errors';

import {cloudinaryLoaderInfo} from './image_loaders/cloudinary_loader';
import {
  ImageLoader,
  ImageLoaderConfig,
  ImageLoaderInfo,
  noopImageLoader,
} from './image_loaders/image_loader';
import {imageKitLoaderInfo} from './image_loaders/imagekit_loader';
import {imgixLoaderInfo} from './image_loaders/imgix_loader';
import {netlifyLoaderInfo} from './image_loaders/netlify_loader';

/**
 * When a Base64-encoded image is passed as an input to the `NgOptimizedImage` directive,
 * an error is thrown. The image content (as a string) might be very long, thus making
 * it hard to read an error message if the entire string is included. This const defines
 * the number of characters that should be included into the error message. The rest
 * of the content is truncated.
 */
export const BASE64_IMG_MAX_LENGTH_IN_ERROR: number = 50;

/**
 * RegExpr to determine whether a src in a srcset is using width descriptors.
 * Should match something like: "100w, 200w".
 */
export const VALID_WIDTH_DESCRIPTOR_SRCSET: RegExp = /^((\s*\d+w\s*(,|$)){1,})$/;

/**
 * RegExpr to determine whether a src in a srcset is using density descriptors.
 * Should match something like: "1x, 2x, 50x". Also supports decimals like "1.5x, 1.50x".
 */
export const VALID_DENSITY_DESCRIPTOR_SRCSET: RegExp = /^((\s*\d+(\.\d+)?x\s*(,|$)){1,})$/;

/**
 * Srcset values with a density descriptor higher than this value will actively
 * throw an error. Such densities are not permitted as they cause image sizes
 * to be unreasonably large and slow down LCP.
 */
export const ABSOLUTE_SRCSET_DENSITY_CAP: number = 3;

/**
 * Used only in error message text to communicate best practices, as we will
 * only throw based on the slightly more conservative ABSOLUTE_SRCSET_DENSITY_CAP.
 */
export const RECOMMENDED_SRCSET_DENSITY_CAP: number = 2;

/**
 * Used in generating automatic density-based srcsets
 */
export const DENSITY_SRCSET_MULTIPLIERS: readonly number[] = [1, 2];

/**
 * Used to determine which breakpoints to use on full-width images
 */
export const VIEWPORT_BREAKPOINT_CUTOFF: number = 640;

/**
 * Used to limit automatic srcset generation of very large sources for
 * fixed-size images. In pixels.
 */
export const FIXED_SRCSET_WIDTH_LIMIT: number = 1920;
export const FIXED_SRCSET_HEIGHT_LIMIT: number = 1080;

/** Info about built-in loaders we can test for. */
export const BUILT_IN_LOADERS: ImageLoaderInfo[] = [
  imgixLoaderInfo,
  imageKitLoaderInfo,
  cloudinaryLoaderInfo,
  netlifyLoaderInfo,
];

/**
 * Matches the dimensions used in the `sizes` attribute and captures their unit,
 * e.g. `px` for `500px` or `vw` for `33.3vw`. Unitless numbers are not matched.
 */
const SOURCE_SIZE_DIMENSION = /(?:\d*\.)?\d+([a-z]+|%)/gi;

/**
 * Matches the start of a source size that has a media condition, e.g. `(max-width: 768px) 100vw`
 * or `not (max-width: 768px) 100vw`. A source size value never starts with a parenthesis (math
 * functions start with their name), so there is no need to rely on the whitespace that separates
 * the media condition from the value, which is optional.
 */
const MEDIA_CONDITION_START = /^(?:not\s+)?\(/i;

/**
 * Formats the directive prefix for runtime error and warning messages.
 */
export type DirectiveDetailsFn = (ngSrc: string, includeNgSrc?: boolean) => string;

/**
 * Represents a generated `srcset` attribute string together with the individual candidate URLs.
 */
export interface GeneratedSrcset {
  srcset: string;
  urls: string[];
}

/**
 * Sorts provided config breakpoints and uses defaults.
 */
export function processConfig(config: ImageConfig): ImageConfig {
  const sortedBreakpoints: {breakpoints?: number[]} = {};
  if (config.breakpoints) {
    sortedBreakpoints.breakpoints = [...config.breakpoints].sort((a, b) => a - b);
  }
  return Object.assign({}, IMAGE_CONFIG_DEFAULTS, config, sortedBreakpoints);
}

/**
 * Calculates the aspect ratio of the image based on width and height.
 * Returns null if the aspect ratio cannot be calculated (missing dimensions or height is 0).
 */
export function getAspectRatio(
  width: number | undefined,
  height: number | undefined,
): number | null {
  if (width && height && height !== 0) {
    return width / height;
  }
  return null;
}

/**
 * Invokes the configured image loader with optional `loaderParams` and computed `height`
 * derived from `aspectRatio` when a `width` is provided.
 */
export function callImageLoader(
  imageLoader: ImageLoader,
  configWithoutCustomParams: Omit<ImageLoaderConfig, 'loaderParams'>,
  loaderParams: {[key: string]: any} | undefined,
  aspectRatio: number | null,
): string {
  const augmentedConfig: ImageLoaderConfig = {...configWithoutCustomParams};
  if (loaderParams) {
    augmentedConfig.loaderParams = loaderParams;
  }
  if (aspectRatio !== null && augmentedConfig.width) {
    augmentedConfig.height = Math.round(augmentedConfig.width / aspectRatio);
  }
  return imageLoader(augmentedConfig);
}

/**
 * Generates a rewritten `srcset` string and candidate URL list from an explicit `ngSrcset`.
 */
export function getRewrittenSrcset(
  ngSrc: string,
  ngSrcset: string,
  width: number | undefined,
  callLoader: (config: Omit<ImageLoaderConfig, 'loaderParams'>) => string,
): GeneratedSrcset {
  const widthSrcSet = VALID_WIDTH_DESCRIPTOR_SRCSET.test(ngSrcset);
  const urls: string[] = [];
  const finalSrcs = ngSrcset
    .split(',')
    .filter((src) => src !== '')
    .map((srcStr) => {
      srcStr = srcStr.trim();
      const candidateWidth = widthSrcSet ? parseFloat(srcStr) : parseFloat(srcStr) * width!;
      const url = callLoader({src: ngSrc, width: candidateWidth});
      urls.push(url);
      return `${url} ${srcStr}`;
    });
  return {srcset: finalSrcs.join(', '), urls};
}

/**
 * Generates a responsive `srcset` string and candidate URL list using configured breakpoints.
 */
export function getResponsiveSrcset(
  ngSrc: string,
  sizes: string,
  config: ImageConfig,
  callLoader: (config: Omit<ImageLoaderConfig, 'loaderParams'>) => string,
): GeneratedSrcset {
  const {breakpoints} = config;
  let filteredBreakpoints = breakpoints!;
  if (sizes.trim() === '100vw') {
    // Since this is a full-screen-width image, our srcset only needs to include
    // breakpoints with full viewport widths.
    filteredBreakpoints = breakpoints!.filter((bp) => bp >= VIEWPORT_BREAKPOINT_CUTOFF);
  }

  const urls: string[] = [];
  const finalSrcs = filteredBreakpoints.map((bp) => {
    const url = callLoader({src: ngSrc, width: bp});
    urls.push(url);
    return `${url} ${bp}w`;
  });
  return {srcset: finalSrcs.join(', '), urls};
}

/**
 * Generates a fixed-size density `srcset` string and candidate URL list (`1x`, `2x`).
 */
export function getFixedSrcset(
  ngSrc: string,
  width: number,
  callLoader: (config: Omit<ImageLoaderConfig, 'loaderParams'>) => string,
): GeneratedSrcset {
  const urls: string[] = [];
  const finalSrcs = DENSITY_SRCSET_MULTIPLIERS.map((multiplier) => {
    const url = callLoader({src: ngSrc, width: width * multiplier});
    urls.push(url);
    return `${url} ${multiplier}x`;
  });
  return {srcset: finalSrcs.join(', '), urls};
}

/**
 * Determines whether automatic `srcset` generation should run.
 */
export function shouldGenerateAutomaticSrcset(
  imageLoader: ImageLoader,
  disableOptimizedSrcset: boolean,
  srcset: string | undefined,
  sizes: string | undefined,
  width: number | undefined,
  height: number | undefined,
): boolean {
  let oversizedImage = false;
  if (!sizes && width !== undefined && height !== undefined) {
    oversizedImage = width > FIXED_SRCSET_WIDTH_LIMIT || height > FIXED_SRCSET_HEIGHT_LIMIT;
  }
  return !disableOptimizedSrcset && !srcset && imageLoader !== noopImageLoader && !oversizedImage;
}

/**
 * Transform function to handle SafeValue input for ngSrc. This doesn't do any sanitization,
 * as that is not needed for img.src, img.srcset, or source.srcset. This transform is purely
 * for compatibility.
 */
export function unwrapSafeUrl(value: string | SafeValue): string {
  if (typeof value === 'string') {
    return value;
  }
  return unwrapSafeValue(value);
}

/**
 * Splits a `sizes` attribute into its source sizes, skipping the commas nested in parentheses
 * (e.g. the ones that separate the arguments of `min(500px, 50vw)`).
 */
export function splitOnTopLevelCommas(sizes: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < sizes.length; i++) {
    const char = sizes[i];
    if (char === '(') {
      depth++;
    } else if (char === ')' && depth > 0) {
      depth--;
    } else if (char === ',' && depth === 0) {
      parts.push(sizes.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(sizes.slice(start));
  return parts;
}

/***** Shared dev-mode assert functions *****/

/**
 * Verifies that there is no `srcset` set on a host element.
 */
export function assertNoConflictingSrcsetValue(
  ngSrc: string,
  srcset: string | undefined,
  details: DirectiveDetailsFn,
  directiveName: string,
  useNgSrcInsteadOfNgSrcset = false,
): void {
  if (srcset) {
    const conflictingAttr = useNgSrcInsteadOfNgSrcset ? 'ngSrc' : 'ngSrcset';
    throw new RuntimeError(
      RuntimeErrorCode.UNEXPECTED_SRCSET_ATTR,
      `${details(ngSrc)} both \`srcset\` and \`${conflictingAttr}\` have been set. ` +
        `Supplying both of these attributes breaks lazy loading. ` +
        `The ${directiveName} directive sets \`srcset\` itself based on the value of ` +
        `\`${conflictingAttr}\`. To fix this, please remove the \`srcset\` attribute.`,
    );
  }
}

/**
 * Verifies that the `ngSrc` is not a Base64-encoded image.
 */
export function assertNotBase64ImageValue(
  rawNgSrc: string,
  details: DirectiveDetailsFn,
  directiveName: string,
  replacementAttr = 'src',
): void {
  let ngSrc = rawNgSrc.trim();
  if (ngSrc.startsWith('data:')) {
    if (ngSrc.length > BASE64_IMG_MAX_LENGTH_IN_ERROR) {
      ngSrc = ngSrc.substring(0, BASE64_IMG_MAX_LENGTH_IN_ERROR) + '...';
    }
    throw new RuntimeError(
      RuntimeErrorCode.INVALID_INPUT,
      `${details(rawNgSrc, false)} \`ngSrc\` is a Base64-encoded string ` +
        `(${ngSrc}). ${directiveName} does not support Base64-encoded strings. ` +
        `To fix this, disable the ${directiveName} directive for this element ` +
        `by removing \`ngSrc\` and using a standard \`${replacementAttr}\` attribute instead.`,
    );
  }
}

/**
 * Verifies that the `ngSrc` is not a Blob URL.
 */
export function assertNotBlobUrlValue(
  rawNgSrc: string,
  details: DirectiveDetailsFn,
  directiveName: string,
  replacementAttr = 'src',
): void {
  const ngSrc = rawNgSrc.trim();
  if (ngSrc.startsWith('blob:')) {
    throw new RuntimeError(
      RuntimeErrorCode.INVALID_INPUT,
      `${details(rawNgSrc)} \`ngSrc\` was set to a blob URL (${ngSrc}). ` +
        `Blob URLs are not supported by the ${directiveName} directive. ` +
        `To fix this, disable the ${directiveName} directive for this element ` +
        `by removing \`ngSrc\` and using a regular \`${replacementAttr}\` attribute instead.`,
    );
  }
}

/**
 * Verifies that the input is set to a non-empty string.
 */
export function assertNonEmptyInputValue(
  ngSrc: string,
  name: string,
  value: unknown,
  details: DirectiveDetailsFn,
): void {
  const isString = typeof value === 'string';
  const isEmptyString = isString && value.trim() === '';
  if (!isString || isEmptyString) {
    throw new RuntimeError(
      RuntimeErrorCode.INVALID_INPUT,
      `${details(ngSrc)} \`${name}\` has an invalid value ` +
        `(\`${value}\`). To fix this, change the value to a non-empty string.`,
    );
  }
}

/**
 * Verifies that the `ngSrcset` is in a valid format, e.g. "100w, 200w" or "1x, 2x".
 */
export function assertValidNgSrcsetValue(
  ngSrc: string,
  value: unknown,
  details: DirectiveDetailsFn,
  directiveName: string,
): void {
  if (value == null) return;
  assertNonEmptyInputValue(ngSrc, 'ngSrcset', value, details);
  const stringVal = value as string;
  const isValidWidthDescriptor = VALID_WIDTH_DESCRIPTOR_SRCSET.test(stringVal);
  const isValidDensityDescriptor = VALID_DENSITY_DESCRIPTOR_SRCSET.test(stringVal);

  if (isValidDensityDescriptor) {
    assertUnderDensityCap(ngSrc, stringVal, details, directiveName);
  }

  const isValidSrcset = isValidWidthDescriptor || isValidDensityDescriptor;
  if (!isValidSrcset) {
    throw new RuntimeError(
      RuntimeErrorCode.INVALID_INPUT,
      `${details(ngSrc)} \`ngSrcset\` has an invalid value (\`${value}\`). ` +
        `To fix this, supply \`ngSrcset\` using a comma-separated list of one or more width ` +
        `descriptors (e.g. "100w, 200w") or density descriptors (e.g. "1x, 2x").`,
    );
  }
}

function assertUnderDensityCap(
  ngSrc: string,
  value: string,
  details: DirectiveDetailsFn,
  directiveName: string,
): void {
  const underDensityCap = value
    .split(',')
    .every((num) => num === '' || parseFloat(num) <= ABSOLUTE_SRCSET_DENSITY_CAP);
  if (!underDensityCap) {
    throw new RuntimeError(
      RuntimeErrorCode.INVALID_INPUT,
      `${details(ngSrc)} the \`ngSrcset\` contains an unsupported image density:` +
        `\`${value}\`. ${directiveName} generally recommends a max image density of ` +
        `${RECOMMENDED_SRCSET_DENSITY_CAP}x but supports image densities up to ` +
        `${ABSOLUTE_SRCSET_DENSITY_CAP}x. The human eye cannot distinguish between image densities ` +
        `greater than ${RECOMMENDED_SRCSET_DENSITY_CAP}x - which makes them unnecessary for ` +
        `most use cases. Images that will be pinch-zoomed are typically the primary use case for ` +
        `${ABSOLUTE_SRCSET_DENSITY_CAP}x images. Please remove the high density descriptor and try again.`,
    );
  }
}

/**
 * Verifies that the `sizes` attribute doesn't describe a fixed-size image.
 *
 * Setting `sizes` switches the automatic `srcset` generation to responsive mode, which emits a
 * width descriptor for each configured breakpoint. A fixed-size image (e.g. `sizes="500px"`) is
 * better served by omitting `sizes`: the `srcset` then gets exact `1x`/`2x` density descriptors
 * based on the `width` input, instead of candidates snapped to the nearest breakpoint.
 *
 * Only pixel values without any media condition are rejected, since that is the case which
 * omitting `sizes` covers. Pixel values that depend on a media condition are allowed, even if
 * there are no other kinds of values: `sizes="(min-width: 768px) 500px, 300px"` can't be
 * expressed by omitting `sizes`, and `sizes="(min-width: 768px) 500px"` implicitly falls back to
 * `100vw` when the condition doesn't match.
 */
export function assertNoComplexSizesValue(
  ngSrc: string,
  sizes: string | undefined,
  details: DirectiveDetailsFn,
): void {
  if (!sizes) {
    return;
  }

  const sourceSizes = splitOnTopLevelCommas(sizes);
  if (sourceSizes.some((sourceSize) => MEDIA_CONDITION_START.test(sourceSize.trim()))) {
    return;
  }

  const units = Array.from(sizes.matchAll(SOURCE_SIZE_DIMENSION), (match) =>
    match[1].toLowerCase(),
  );
  // Percentages are not valid in `sizes`, so they don't count as responsive values. The same
  // goes for the `auto` keyword, which the directive prepends to lazy-loaded images anyway.
  const hasOtherValues = units.some((unit) => unit !== 'px' && unit !== '%');

  if (units.includes('px') && !hasOtherValues) {
    throw new RuntimeError(
      RuntimeErrorCode.INVALID_INPUT,
      `${details(ngSrc, false)} \`sizes\` was set to a string that only ` +
        `includes pixel values and has no media conditions. For automatic \`srcset\` ` +
        `generation, \`sizes\` must describe a responsive image, such as \`sizes="50vw"\` or ` +
        `\`sizes="(min-width: 768px) 500px, 100vw"\`. ` +
        `To fix this, remove the \`sizes\` attribute for fixed-size images, include responsive ` +
        `values or media conditions in \`sizes\`, or provide your own \`ngSrcset\` value directly.`,
    );
  }
}

/**
 * Verifies that a specified input is a number greater than 0.
 */
export function assertGreaterThanZeroValue(
  ngSrc: string,
  inputValue: unknown,
  inputName: string,
  details: DirectiveDetailsFn,
): void {
  const validNumber = typeof inputValue === 'number' && inputValue > 0;
  const validString =
    typeof inputValue === 'string' && /^\d+$/.test(inputValue.trim()) && parseInt(inputValue) > 0;
  if (!validNumber && !validString) {
    throw new RuntimeError(
      RuntimeErrorCode.INVALID_INPUT,
      `${details(ngSrc)} \`${inputName}\` has an invalid value. ` +
        `To fix this, provide \`${inputName}\` as a number greater than 0.`,
    );
  }
}

/**
 * Warns if NOT using a loader (falling back to the generic loader) and
 * the image appears to be hosted on one of the image CDNs for which
 * we do have a built-in image loader. Suggests switching to the
 * built-in loader.
 */
export function assertNotMissingBuiltInLoader(
  ngSrc: string,
  imageLoader: ImageLoader,
  directiveName = 'NgOptimizedImage',
): void {
  if (imageLoader === noopImageLoader) {
    let builtInLoaderName = '';
    for (const loader of BUILT_IN_LOADERS) {
      if (loader.testUrl(ngSrc)) {
        builtInLoaderName = loader.name;
        break;
      }
    }
    if (builtInLoaderName) {
      console.warn(
        formatRuntimeError(
          RuntimeErrorCode.MISSING_BUILTIN_LOADER,
          `${directiveName}: It looks like your images may be hosted on the ` +
            `${builtInLoaderName} CDN, but your app is not using Angular's ` +
            `built-in loader for that CDN. We recommend switching to use ` +
            `the built-in by calling \`provide${builtInLoaderName}Loader()\` ` +
            `in your \`providers\` and passing it your instance's base URL. ` +
            `If you don't want to use the built-in loader, define a custom ` +
            `loader function using IMAGE_LOADER to silence this warning.`,
        ),
      );
    }
  }
}

/**
 * Warns if ngSrcset is present and no loader is configured (i.e. the default one is being used).
 */
export function assertNoNgSrcsetWithoutLoaderValue(
  ngSrc: string,
  ngSrcset: string | undefined,
  imageLoader: ImageLoader,
  details: DirectiveDetailsFn,
): void {
  if (ngSrcset && imageLoader === noopImageLoader) {
    console.warn(
      formatRuntimeError(
        RuntimeErrorCode.MISSING_NECESSARY_LOADER,
        `${details(ngSrc)} the \`ngSrcset\` attribute is present but ` +
          `no image loader is configured (i.e. the default one is being used), ` +
          `which would result in the same image being used for all configured sizes. ` +
          `To fix this, provide a loader or remove the \`ngSrcset\` attribute from the image.`,
      ),
    );
  }
}

/**
 * Warns if loaderParams is present and no loader is configured (i.e. the default one is being
 * used).
 */
export function assertNoLoaderParamsWithoutLoaderValue(
  ngSrc: string,
  loaderParams: {[key: string]: any} | undefined,
  imageLoader: ImageLoader,
  details: DirectiveDetailsFn,
): void {
  if (loaderParams && imageLoader === noopImageLoader) {
    console.warn(
      formatRuntimeError(
        RuntimeErrorCode.MISSING_NECESSARY_LOADER,
        `${details(ngSrc)} the \`loaderParams\` attribute is present but ` +
          `no image loader is configured (i.e. the default one is being used), ` +
          `which means that the loaderParams data will not be consumed and will not affect the URL. ` +
          `To fix this, provide a custom loader or remove the \`loaderParams\` attribute from the image.`,
      ),
    );
  }
}

/**
 * Verify that none of the listed inputs has changed after initialization.
 */
export function assertNoPostInitInputChangeValue(
  ngSrc: string,
  changes: SimpleChanges,
  inputs: string[],
  details: DirectiveDetailsFn,
  directiveName: string,
  elementLabel = 'image',
): void {
  inputs.forEach((input) => {
    const isUpdated = Object.hasOwn(changes, input);
    if (isUpdated && !changes[input].isFirstChange()) {
      const targetNgSrc = input === 'ngSrc' ? changes[input].previousValue : ngSrc;
      throw postInitInputChangeError(targetNgSrc, input, details, directiveName, elementLabel);
    }
  });
}

function postInitInputChangeError(
  ngSrc: string,
  inputName: string,
  details: DirectiveDetailsFn,
  directiveName: string,
  elementLabel: string,
): RuntimeError<RuntimeErrorCode.UNEXPECTED_INPUT_CHANGE> {
  let reason: string;
  if (inputName === 'width' || inputName === 'height') {
    reason =
      `Changing \`${inputName}\` may result in different attribute value ` +
      `applied to the underlying ${elementLabel} element and cause layout shifts on a page.`;
  } else {
    reason =
      `Changing the \`${inputName}\` would have no effect on the underlying ` +
      `${elementLabel} element, because the resource loading has already occurred.`;
  }
  return new RuntimeError(
    RuntimeErrorCode.UNEXPECTED_INPUT_CHANGE,
    `${details(ngSrc)} \`${inputName}\` was updated after initialization. ` +
      `The ${directiveName} directive will not react to this input change. ${reason} ` +
      `To fix this, either switch \`${inputName}\` to a static value ` +
      `or wrap the ${elementLabel} element in an @if that is gated on the necessary value.`,
  );
}
