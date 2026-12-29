/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {DirectiveProfile, ElementProfile, ProfilerFrame} from '../../../../../../../protocol';

import {BarGraphFormatter} from './bargraph-formatter';
import {RecordFormatter} from './record-formatter';

class MockFormatter extends RecordFormatter<any> {
  override addFrame(nodes: any[], elements: ElementProfile[]): void {
    return;
  }

  override formatFrame(frame: ProfilerFrame): any {
    return;
  }
}

const formatter = new MockFormatter();

describe('getValue cases', () => {
  let element: any;

  it('calculates value with  no lifecycle hooks', () => {
    element = {
      children: [],
      directives: [
        {
          changeDetection: 10,
          isElement: false,
          isComponent: true,
          lifecycle: {},
          name: 'AppComponent',
        },
      ],
    };
    expect(formatter.getValue(element)).toBe(10);
  });

  it('calculates value with 0 change detection and existing lifecycle hooks', () => {
    element = {
      children: [],
      directives: [
        {
          isComponent: false,
          isElement: false,
          name: 'NgForOf',
          lifecycle: {ngDoCheck: 5},
          changeDetection: 0,
        },
      ],
    };
    expect(formatter.getValue(element)).toBe(5);
  });

  it('calculates value with non 0 change detection and one lifecycle hook', () => {
    element = {
      children: [],
      directives: [
        {
          isComponent: false,
          isElement: false,
          name: 'NgForOf',
          lifecycle: {ngDoCheck: 5},
          changeDetection: 10,
        },
      ],
    };
    expect(formatter.getValue(element)).toBe(15);
  });

  it('calculates value with non 0 change detection and multiple lifecycle hooks', () => {
    element = {
      children: [],
      directives: [
        {
          isComponent: false,
          isElement: false,
          name: 'NgForOf',
          lifecycle: {ngDoCheck: 5, ngAfterViewInit: 100},
          changeDetection: 10,
        },
      ],
    };
    expect(formatter.getValue(element)).toBe(115);
  });
});

describe('getLabel cases', () => {
  let element: ElementProfile;

  it('has only components', () => {
    element = {
      children: [],
      directives: [
        {
          changeDetection: 10,
          isElement: false,
          isComponent: true,
          lifecycle: {},
          outputs: {},
          name: 'AppComponent',
        },
      ],
      type: 'element',
    };
    expect(formatter.getLabel(element)).toBe('AppComponent');
  });

  it('has only directives', () => {
    element = {
      children: [],
      directives: [
        {
          isComponent: false,
          isElement: false,
          name: 'RouterOutlet',
          lifecycle: {},
          outputs: {},
          changeDetection: 0,
        },
      ],
      type: 'element',
    };
    expect(formatter.getLabel(element)).toBe('[RouterOutlet]');
  });

  it('has a component and a directive', () => {
    element = {
      children: [],
      directives: [
        {
          isComponent: false,
          isElement: false,
          name: 'TooltipDirective',
          lifecycle: {},
          outputs: {},
          changeDetection: 0,
        },
        {
          changeDetection: 0,
          isElement: false,
          isComponent: true,
          lifecycle: {},
          outputs: {},
          name: 'TodoComponent',
        },
      ],
      type: 'element',
    };
    expect(formatter.getLabel(element)).toBe('TodoComponent[TooltipDirective]');
  });

  it('has a component and multiple directives', () => {
    element = {
      children: [],
      directives: [
        {
          isComponent: false,
          isElement: false,
          name: 'TooltipDirective',
          lifecycle: {},
          outputs: {},
          changeDetection: 0,
        },
        {
          isComponent: false,
          isElement: false,
          name: 'RandomDirective',
          lifecycle: {},
          outputs: {},
          changeDetection: 0,
        },
        {
          changeDetection: 0,
          isElement: false,
          isComponent: true,
          lifecycle: {},
          outputs: {},
          name: 'TodoComponent',
        },
      ],
      type: 'element',
    };
    expect(formatter.getLabel(element)).toBe('TodoComponent[TooltipDirective, RandomDirective]');
  });
});

describe('getDirectiveValue cases', () => {
  let directive!: DirectiveProfile;

  it('calculates value with  no lifecycle hooks', () => {
    directive = {
      changeDetection: 10,
      isElement: false,
      isComponent: true,
      lifecycle: {},
      name: 'AppComponent',
      outputs: {},
    };
    expect(formatter.getDirectiveValue(directive)).toBe(10);
  });

  it('calculates value with 0 change detection and existing lifecycle hooks', () => {
    directive = {
      isComponent: false,
      isElement: false,
      name: 'NgForOf',
      lifecycle: {ngDoCheck: 5},
      changeDetection: 0,
      outputs: {},
    };
    expect(formatter.getDirectiveValue(directive)).toBe(5);
  });

  it('calculates value with non 0 change detection and one lifecycle hook', () => {
    directive = {
      isComponent: false,
      isElement: false,
      name: 'NgForOf',
      lifecycle: {ngDoCheck: 5},
      changeDetection: 10,
      outputs: {},
    };
    expect(formatter.getDirectiveValue(directive)).toBe(15);
  });

  it('calculates value with non 0 change detection and multiple lifecycle hooks', () => {
    directive = {
      isComponent: false,
      isElement: false,
      name: 'NgForOf',
      lifecycle: {ngDoCheck: 5, ngAfterViewInit: 100},
      changeDetection: 10,
      outputs: {},
    };
    expect(formatter.getDirectiveValue(directive)).toBe(115);
  });
});

describe('BarGraphFormatter parent hierarchy', () => {
  const barGraphFormatter = new BarGraphFormatter();

  it('preserves parents for single-instance and matching merged nodes', () => {
    const root: ElementProfile = {
      type: 'element',
      directives: [
        {
          name: 'AppComponent',
          isComponent: true,
          isElement: false,
          lifecycle: {},
          outputs: {},
          changeDetection: 1,
        },
      ],
      children: [
        {
          type: 'element',
          directives: [
            {
              name: 'ItemComponent',
              isComponent: true,
              isElement: false,
              lifecycle: {ngOnInit: 2},
              outputs: {},
            },
          ],
          children: [],
        },
        {
          type: 'element',
          directives: [
            {
              name: 'ItemComponent',
              isComponent: true,
              isElement: false,
              lifecycle: {ngOnInit: 3},
              outputs: {},
            },
          ],
          children: [],
        },
      ],
    };

    const result = barGraphFormatter.formatFrame({
      source: 'click',
      duration: 6,
      directives: [root],
    });
    const itemNode = result.find((node) => node.label === 'ItemComponent');
    expect(itemNode?.count).toBe(2);
    expect(itemNode?.parents.map((p) => p.directives[0].name)).toEqual(['AppComponent']);
  });

  it('clears parents when merged instances have diverging hierarchies', () => {
    const branchA: ElementProfile = {
      type: 'element',
      directives: [
        {
          name: 'ParentA',
          isComponent: true,
          isElement: false,
          lifecycle: {},
          outputs: {},
        },
      ],
      children: [
        {
          type: 'element',
          directives: [
            {
              name: 'SharedComponent',
              isComponent: true,
              isElement: false,
              lifecycle: {ngDoCheck: 2},
              outputs: {},
            },
          ],
          children: [],
        },
      ],
    };
    const branchB: ElementProfile = {
      type: 'element',
      directives: [
        {
          name: 'ParentB',
          isComponent: true,
          isElement: false,
          lifecycle: {},
          outputs: {},
        },
      ],
      children: [
        {
          type: 'element',
          directives: [
            {
              name: 'SharedComponent',
              isComponent: true,
              isElement: false,
              lifecycle: {ngDoCheck: 4},
              outputs: {},
            },
          ],
          children: [],
        },
      ],
    };

    const result = barGraphFormatter.formatFrame({
      source: 'click',
      duration: 6,
      directives: [branchA, branchB],
    });
    const sharedNode = result.find((node) => node.label === 'SharedComponent');
    expect(sharedNode?.count).toBe(2);
    expect(sharedNode?.parents).toEqual([]);
  });
});
