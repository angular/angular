/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

export const isMobile: boolean =
  typeof window !== 'undefined' && window.navigator.userAgent.toLowerCase().includes('mobi');

export const isApple: boolean =
  typeof window !== 'undefined' &&
  (/iPad|iPhone/.test(window.navigator.userAgent) || window.navigator.userAgent.includes('Mac'));

const isIpad =
  typeof window !== 'undefined' &&
  isApple &&
  !!window.navigator.maxTouchPoints &&
  window.navigator.maxTouchPoints > 1;

export const isIos: boolean = (isMobile && isApple) || isIpad;

export const isFirefox: boolean =
  typeof window !== 'undefined' && window.navigator.userAgent.includes('Firefox/');
