/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ɵHydratedNode as HydrationNode, ɵHydrationStatus as HydrationStatus} from '@angular/core';
import {getHydrationMismatchHighlightElement, getHydrationMismatchNode} from './hydration-mismatch';

describe('hydration mismatch node resolution', () => {
  let container: HTMLElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  it('should return null when node is not mismatched', () => {
    const host = document.createElement('app-root');
    container.appendChild(host);
    expect(getHydrationMismatchNode(host)).toBeNull();
    (host as HydrationNode).__ngDebugHydrationInfo__ = {status: HydrationStatus.Hydrated};
    expect(getHydrationMismatchNode(host)).toBeNull();
  });

  it('should resolve the live mismatch element and fall back to parentElement for text nodes', () => {
    const host = document.createElement('app-root');
    const wrapper = document.createElement('div');
    const text = document.createTextNode('hi');
    wrapper.appendChild(text);
    host.appendChild(wrapper);
    container.appendChild(host);

    (host as HydrationNode).__ngDebugHydrationInfo__ = {
      status: HydrationStatus.Mismatched,
      expectedNodeDetails: null,
      actualNodeDetails: null,
      actualNode: new WeakRef(wrapper),
    };
    expect(getHydrationMismatchNode(host)).toBe(wrapper);
    expect(getHydrationMismatchHighlightElement(host)).toBe(wrapper);

    (host as HydrationNode).__ngDebugHydrationInfo__ = {
      status: HydrationStatus.Mismatched,
      expectedNodeDetails: null,
      actualNodeDetails: null,
      actualNode: new WeakRef(text),
    };
    expect(getHydrationMismatchNode(host)).toBe(text);
    expect(getHydrationMismatchHighlightElement(host)).toBe(wrapper);
  });

  it('should fall back to the host element when actualNode is disconnected', () => {
    const host = document.createElement('app-root');
    const detached = document.createElement('span');
    container.appendChild(host);

    (host as HydrationNode).__ngDebugHydrationInfo__ = {
      status: HydrationStatus.Mismatched,
      expectedNodeDetails: '<b>expected</b>',
      actualNodeDetails: '<span>actual</span>',
      actualNode: new WeakRef(detached),
    };
    expect(getHydrationMismatchNode(host)).toBeNull();
    expect(getHydrationMismatchHighlightElement(host)).toBe(host);
  });

  it('should fall back to the host element when actualNode is absent', () => {
    const host = document.createElement('app-root');
    container.appendChild(host);
    (host as HydrationNode).__ngDebugHydrationInfo__ = {
      status: HydrationStatus.Mismatched,
      expectedNodeDetails: '<b>expected</b>',
      actualNodeDetails: '<span>actual</span>',
    };
    expect(getHydrationMismatchNode(host)).toBeNull();
    expect(getHydrationMismatchHighlightElement(host)).toBe(host);
  });
});
