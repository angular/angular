/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {LifecycleProfile} from '../../../../protocol';
import {ComponentTreeNode} from '../shared/interfaces';
import {findProfilerTarget} from './view-source';

class TestDirective {
  ngDoCheck(): void {}
}

class ChildComponent {
  ngOnInit(): void {}
}

class RootComponent {
  ngAfterViewInit(): void {}
}

class OtherChildComponent {
  ngOnInit(): void {}
}

function createForest(): ComponentTreeNode[] {
  const rootInstance = new RootComponent();
  const childInstance = new ChildComponent();
  const otherChildInstance = new OtherChildComponent();
  const directiveInstance = new TestDirective();

  return [
    {
      tagName: 'app-root',
      component: {name: 'RootComponent', isElement: false, instance: rootInstance},
      directives: [],
      controlFlowBlock: null,
      static: false,
      children: [
        {
          tagName: 'app-other',
          component: {name: 'OtherChildComponent', isElement: false, instance: otherChildInstance},
          directives: [],
          controlFlowBlock: null,
          static: false,
          children: [],
        },
        {
          tagName: 'app-child',
          component: {name: 'ChildComponent', isElement: false, instance: childInstance},
          directives: [{name: 'TestDirective', instance: directiveInstance}],
          controlFlowBlock: null,
          static: false,
          children: [],
        },
      ],
    },
  ];
}

describe('findProfilerTarget', () => {
  let forest: ComponentTreeNode[];

  beforeEach(() => {
    forest = createForest();
  });

  it('should resolve component constructor by position and matching name', () => {
    expect(findProfilerTarget('ChildComponent', [0, 1], undefined, forest)).toBe(ChildComponent);
  });

  it('should resolve directive constructor by position and matching name', () => {
    expect(findProfilerTarget('TestDirective', [0, 1], undefined, forest)).toBe(TestDirective);
  });

  it('should resolve lifecycle hook method on component and directive', () => {
    expect(findProfilerTarget('ChildComponent', [0, 1], 'ngOnInit', forest)).toBe(
      ChildComponent.prototype.ngOnInit,
    );
    expect(findProfilerTarget('TestDirective', [0, 1], 'ngDoCheck', forest)).toBe(
      TestDirective.prototype.ngDoCheck,
    );
    expect(findProfilerTarget('RootComponent', [0], 'ngAfterViewInit', forest)).toBe(
      RootComponent.prototype.ngAfterViewInit,
    );
  });

  it('should fall back to searching live forest when position is omitted or shifted', () => {
    expect(findProfilerTarget('ChildComponent', undefined, undefined, forest)).toBe(ChildComponent);
    expect(findProfilerTarget('ChildComponent', [0, 0], undefined, forest)).toBe(ChildComponent);
    expect(findProfilerTarget('TestDirective', [9, 9], 'ngDoCheck', forest)).toBe(
      TestDirective.prototype.ngDoCheck,
    );
  });

  it('should reject non-lifecycle property names', () => {
    expect(
      findProfilerTarget('ChildComponent', [0, 1], 'constructor' as keyof LifecycleProfile, forest),
    ).toBeUndefined();
    expect(
      findProfilerTarget(
        'ChildComponent',
        [0, 1],
        'customMethod' as keyof LifecycleProfile,
        forest,
      ),
    ).toBeUndefined();
  });

  it('should warn and return undefined when instance or lifecycle hook is missing', () => {
    const warnSpy = spyOn(console, 'warn');

    expect(findProfilerTarget('MissingComponent', [0], undefined, forest)).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledTimes(1);

    expect(findProfilerTarget('ChildComponent', [0, 1], 'ngOnDestroy', forest)).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });
});
