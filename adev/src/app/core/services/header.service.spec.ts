/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {TestBed} from '@angular/core/testing';

import {HeaderService} from './header.service';

describe('HeaderService', () => {
  let service: HeaderService;

  beforeEach(() => {
    service = TestBed.inject(HeaderService);
  });

  it('setCanonical', () => {
    // setCanonical assumes there is a preexisting element
    const linkEl = document.createElement('link');
    linkEl.setAttribute('rel', 'canonical');
    document.querySelector('head')?.appendChild(linkEl);

    service.setCanonical('/some/link');
    expect(document.querySelector('link[rel=canonical]')!.getAttribute('href')).toBe(
      'https://angular.dev/some/link',
    );
  });

  it('should keep the social media URL meta tags in sync with the canonical link', () => {
    // setCanonical assumes there are preexisting elements
    const head = document.querySelector('head')!;
    const metaEls = ['og:url', 'twitter:url'].map((property) => {
      const metaEl = document.createElement('meta');
      metaEl.setAttribute('property', property);
      metaEl.setAttribute('content', 'https://angular.dev/');
      head.appendChild(metaEl);
      return metaEl;
    });

    service.setCanonical('/some/link#fragment');

    for (const metaEl of metaEls) {
      expect(metaEl.getAttribute('content')).toBe('https://angular.dev/some/link');
      metaEl.remove();
    }
  });
});
