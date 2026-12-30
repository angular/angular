/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ElementProfile} from '../../../../../../../../protocol';
import {
  findElementContext,
  formatDirectiveProfile,
  getElementPrimaryDirectiveName,
} from './profile-formatter';

describe('profile-formatter', () => {
  it('marks lifecycle hooks and outputs accurately in formatDirectiveProfile', () => {
    const result = formatDirectiveProfile([
      {
        name: 'MyComponent',
        isComponent: true,
        isElement: false,
        lifecycle: {ngOnInit: 2.345, ngDoCheck: 1.2},
        outputs: {MyComponent_Template_button_click_0_listener: 0.567},
      },
    ]);

    expect(result).toEqual([
      {directive: 'MyComponent', method: 'ngOnInit', value: 2.35, isLifecycleHook: true},
      {directive: 'MyComponent', method: 'ngDoCheck', value: 1.2, isLifecycleHook: true},
      {directive: 'MyComponent', method: 'button-click', value: 0.57, isLifecycleHook: false},
    ]);
  });

  it('prefers component over directive in getElementPrimaryDirectiveName', () => {
    const withComponent: ElementProfile = {
      type: 'element',
      directives: [
        {
          name: 'TooltipDirective',
          isComponent: false,
          isElement: false,
          lifecycle: {},
          outputs: {},
        },
        {name: 'CardComponent', isComponent: true, isElement: false, lifecycle: {}, outputs: {}},
      ],
      children: [],
    };
    const directiveOnly: ElementProfile = {
      type: 'element',
      directives: [
        {name: 'RouterOutlet', isComponent: false, isElement: false, lifecycle: {}, outputs: {}},
      ],
      children: [],
    };
    const controlFlow: ElementProfile = {
      type: 'for',
      directives: [],
      children: [],
    };

    expect(getElementPrimaryDirectiveName(withComponent)).toBe('CardComponent');
    expect(getElementPrimaryDirectiveName(directiveOnly)).toBe('RouterOutlet');
    expect(getElementPrimaryDirectiveName(controlFlow)).toBeNull();
  });

  it('resolves element position and skips directive-less control-flow blocks in parent hierarchy', () => {
    const leaf: ElementProfile = {
      type: 'element',
      directives: [
        {name: 'ItemComponent', isComponent: true, isElement: false, lifecycle: {}, outputs: {}},
      ],
      children: [],
    };
    const forBlock: ElementProfile = {
      type: 'for',
      directives: [],
      children: [leaf],
    };
    const root: ElementProfile = {
      type: 'element',
      directives: [
        {name: 'AppComponent', isComponent: true, isElement: false, lifecycle: {}, outputs: {}},
      ],
      children: [forBlock],
    };

    expect(findElementContext([root], leaf)).toEqual({
      position: [0, 0, 0],
      parentHierarchy: [{name: 'AppComponent', position: [0]}],
    });
    expect(findElementContext([root], root)).toEqual({
      position: [0],
      parentHierarchy: [],
    });
    expect(findElementContext([root], {type: 'element', directives: [], children: []})).toBeNull();
  });
});
