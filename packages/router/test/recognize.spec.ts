/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {EnvironmentInjector} from '@angular/core';
import {TestBed} from '@angular/core/testing';

import {Routes, UrlMatcher} from '../src/models';
import {Recognizer} from '../src/recognize';
import {RouterConfigLoader} from '../src/router_config_loader';
import {ActivatedRouteSnapshot, RouterStateSnapshot} from '../src/router_state';
import {Params, PRIMARY_OUTLET} from '../src/shared';
import {DefaultUrlSerializer, UrlTree} from '../src/url_tree';
import {useAutoTick} from '@angular/private/testing';

describe('recognize', () => {
  useAutoTick();
  it('should work', async () => {
    const s = await recognize([{path: 'a', component: ComponentA}], 'a');
    checkActivatedRoute(s.root, '', {}, RootComponent);
    checkActivatedRoute(s.root.firstChild!, 'a', {}, ComponentA);
  });

  it('should freeze params object', async () => {
    const s: RouterStateSnapshot = await recognize(
      [{path: 'a/:id', component: ComponentA}],
      'a/10',
    );
    checkActivatedRoute(s.root, '', {}, RootComponent);
    const child = s.root.firstChild!;
    expect(Object.isFrozen(child.params)).toBeTruthy();
  });

  it('should freeze data object (but not original route data)', async () => {
    const someData = {a: 1};
    const s: RouterStateSnapshot = await recognize(
      [{path: '**', component: ComponentA, data: someData}],
      'a',
    );
    checkActivatedRoute(s.root, '', {}, RootComponent);
    const child = s.root.firstChild!;
    expect(Object.isFrozen(child.data)).toBeTruthy();
    expect(Object.isFrozen(someData)).toBeFalsy();
  });

  it('should support secondary routes', async () => {
    const s: RouterStateSnapshot = await recognize(
      [
        {path: 'a', component: ComponentA},
        {path: 'b', component: ComponentB, outlet: 'left'},
        {path: 'c', component: ComponentC, outlet: 'right'},
      ],
      'a(left:b//right:c)',
    );
    const c = s.root.children;
    checkActivatedRoute(c[0], 'a', {}, ComponentA);
    checkActivatedRoute(c[1], 'b', {}, ComponentB, 'left');
    checkActivatedRoute(c[2], 'c', {}, ComponentC, 'right');
  });

  it('should set url segment and index properly', async () => {
    const url = tree('a(left:b//right:c)');
    const s = await recognize(
      [
        {path: 'a', component: ComponentA},
        {path: 'b', component: ComponentB, outlet: 'left'},
        {path: 'c', component: ComponentC, outlet: 'right'},
      ],
      'a(left:b//right:c)',
    );
    expect(s.root.url.toString()).toEqual(url.root.toString());

    const c = s.root.children;
    expect(c[0].url.toString()).toEqual(url.root.children[PRIMARY_OUTLET].toString());

    expect(c[1].url.toString()).toEqual(url.root.children['left'].toString());

    expect(c[2].url.toString()).toEqual(url.root.children['right'].toString());
  });

  it('should match routes in the depth first order', async () => {
    const s = await recognize(
      [
        {path: 'a', component: ComponentA, children: [{path: ':id', component: ComponentB}]},
        {path: 'a/:id', component: ComponentC},
      ],
      'a/paramA',
    );
    checkActivatedRoute(s.root, '', {}, RootComponent);
    checkActivatedRoute(s.root.firstChild!, 'a', {}, ComponentA);
    checkActivatedRoute(s.root.firstChild!.firstChild!, 'paramA', {id: 'paramA'}, ComponentB);

    const s2 = await recognize(
      [
        {path: 'a', component: ComponentA},
        {path: 'a/:id', component: ComponentC},
      ],
      'a/paramA',
    );
    checkActivatedRoute(s2.root, '', {}, RootComponent);
    checkActivatedRoute(s2.root.firstChild!, 'a/paramA', {id: 'paramA'}, ComponentC);
  });

  it('should use outlet name when matching secondary routes', async () => {
    const s = await recognize(
      [
        {path: 'a', component: ComponentA},
        {path: 'b', component: ComponentB, outlet: 'left'},
        {path: 'b', component: ComponentC, outlet: 'right'},
      ],
      'a(right:b)',
    );
    const c = s.root.children;
    checkActivatedRoute(c[0], 'a', {}, ComponentA);
    checkActivatedRoute(c[1], 'b', {}, ComponentC, 'right');
  });

  it('should handle non top-level secondary routes', async () => {
    const s = await recognize(
      [
        {
          path: 'a',
          component: ComponentA,
          children: [
            {path: 'b', component: ComponentB},
            {path: 'c', component: ComponentC, outlet: 'left'},
          ],
        },
      ],
      'a/(b//left:c)',
    );
    const c = s.root.firstChild!.children;
    checkActivatedRoute(c[0], 'b', {}, ComponentB, PRIMARY_OUTLET);
    checkActivatedRoute(c[1], 'c', {}, ComponentC, 'left');
  });

  it('should sort routes by outlet name', async () => {
    const s = await recognize(
      [
        {path: 'a', component: ComponentA},
        {path: 'c', component: ComponentC, outlet: 'c'},
        {path: 'b', component: ComponentB, outlet: 'b'},
      ],
      'a(c:c//b:b)',
    );
    const c = s.root.children;
    checkActivatedRoute(c[0], 'a', {}, ComponentA);
    checkActivatedRoute(c[1], 'b', {}, ComponentB, 'b');
    checkActivatedRoute(c[2], 'c', {}, ComponentC, 'c');
  });

  it('should support matrix parameters', async () => {
    const s = await recognize(
      [
        {path: 'a', component: ComponentA, children: [{path: 'b', component: ComponentB}]},
        {path: 'c', component: ComponentC, outlet: 'left'},
      ],
      'a;a1=11;a2=22/b;b1=111;b2=222(left:c;c1=1111;c2=2222)',
      'emptyOnly',
    );
    const c = s.root.children;
    checkActivatedRoute(c[0], 'a', {a1: '11', a2: '22'}, ComponentA);
    checkActivatedRoute(c[0].firstChild!, 'b', {b1: '111', b2: '222'}, ComponentB);
    checkActivatedRoute(c[1], 'c', {c1: '1111', c2: '2222'}, ComponentC, 'left');
  });

  describe('data', () => {
    it('should set static data', async () => {
      const s = await recognize([{path: 'a', data: {one: 1}, component: ComponentA}], 'a');
      const r: ActivatedRouteSnapshot = s.root.firstChild!;
      expect(r.data).toEqual({one: 1});
    });

    it("should inherit componentless route's data", async () => {
      const s = await recognize(
        [
          {
            path: 'a',
            data: {one: 1},
            children: [{path: 'b', data: {two: 2}, component: ComponentB}],
          },
        ],
        'a/b',
      );
      const r: ActivatedRouteSnapshot = s.root.firstChild!.firstChild!;
      expect(r.data).toEqual({one: 1, two: 2});
    });

    it("should inherit route's data if it has component by default (paramsInheritanceStrategy is always)", async () => {
      const s = await recognize(
        [
          {
            path: 'a',
            component: ComponentA,
            data: {one: 1},
            children: [{path: 'b', data: {two: 2}, component: ComponentB}],
          },
        ],
        'a/b',
      );
      const r: ActivatedRouteSnapshot = s.root.firstChild!.firstChild!;
      expect(r.data).toEqual({one: 1, two: 2});
    });

    it("should not inherit route's data if it has loadComponent with emptyOnly strategy", async () => {
      const s = await recognize(
        [
          {
            path: 'a',
            loadComponent: () => ComponentA,
            data: {one: 1},
            children: [{path: 'b', data: {two: 2}, component: ComponentB}],
          },
        ],
        'a/b',
        'emptyOnly',
      );
      const r: ActivatedRouteSnapshot = s.root.firstChild!.firstChild!;
      expect(r.data).toEqual({two: 2});
    });

    it("should inherit route's data if paramsInheritanceStrategy is 'always'", async () => {
      const s = await recognize(
        [
          {
            path: 'a',
            component: ComponentA,
            data: {one: 1},
            children: [{path: 'b', data: {two: 2}, component: ComponentB}],
          },
        ],
        'a/b',
        'always',
      );
      const r: ActivatedRouteSnapshot = s.root.firstChild!.firstChild!;
      expect(r.data).toEqual({one: 1, two: 2});
    });

    it('should set resolved data', async () => {
      const s = await recognize(
        [{path: 'a', resolve: {one: 'some-token'}, component: ComponentA}],
        'a',
      );
      const r: any = s.root.firstChild!;
      expect(r._resolve).toEqual({one: 'some-token'});
    });
  });

  describe('empty path', () => {
    describe('root', () => {
      it('should work', async () => {
        const s = await recognize([{path: '', component: ComponentA}], '');
        checkActivatedRoute(s.root.firstChild!, '', {}, ComponentA);
      });

      it('should match when terminal', async () => {
        const s = await recognize([{path: '', pathMatch: 'full', component: ComponentA}], '');
        checkActivatedRoute(s.root.firstChild!, '', {}, ComponentA);
      });

      it('should work (nested case)', async () => {
        const s = await recognize(
          [{path: '', component: ComponentA, children: [{path: '', component: ComponentB}]}],
          '',
        );
        checkActivatedRoute(s.root.firstChild!, '', {}, ComponentA);
        checkActivatedRoute(s.root.firstChild!.firstChild!, '', {}, ComponentB);
      });

      it('should inherit params', async () => {
        const s = await recognize(
          [
            {
              path: 'a',
              component: ComponentA,
              children: [
                {path: '', component: ComponentB, children: [{path: '', component: ComponentC}]},
              ],
            },
          ],
          '/a;p=1',
        );
        checkActivatedRoute(s.root.firstChild!, 'a', {p: '1'}, ComponentA);
        checkActivatedRoute(s.root.firstChild!.firstChild!, '', {p: '1'}, ComponentB);
        checkActivatedRoute(s.root.firstChild!.firstChild!.firstChild!, '', {p: '1'}, ComponentC);
      });
    });

    describe('aux split is in the middle', () => {
      it('should match (non-terminal)', async () => {
        const s = await recognize(
          [
            {
              path: 'a',
              component: ComponentA,
              children: [
                {path: 'b', component: ComponentB},
                {path: '', component: ComponentC, outlet: 'aux'},
              ],
            },
          ],
          'a/b',
        );
        checkActivatedRoute(s.root.firstChild!, 'a', {}, ComponentA);

        const c = s.root.firstChild!.children;
        checkActivatedRoute(c[0], 'b', {}, ComponentB);
        checkActivatedRoute(c[1], '', {}, ComponentC, 'aux');
      });

      it('should match (non-terminal) when both primary and secondary and primary has a child', async () => {
        const config = [
          {
            path: 'parent',
            children: [
              {
                path: '',
                component: ComponentA,
                children: [
                  {path: 'b', component: ComponentB},
                  {path: 'c', component: ComponentC},
                ],
              },
              {
                path: '',
                component: ComponentD,
                outlet: 'secondary',
              },
            ],
          },
        ];

        const s = await recognize(config, 'parent/b');
        checkActivatedRoute(s.root, '', {}, RootComponent);
        checkActivatedRoute(s.root.firstChild!, 'parent', {}, null);

        const cc = s.root.firstChild!.children;
        checkActivatedRoute(cc[0], '', {}, ComponentA);
        checkActivatedRoute(cc[1], '', {}, ComponentD, 'secondary');

        checkActivatedRoute(cc[0].firstChild!, 'b', {}, ComponentB);
      });

      it('should match (terminal)', async () => {
        const s = await recognize(
          [
            {
              path: 'a',
              component: ComponentA,
              children: [
                {path: 'b', component: ComponentB},
                {path: '', pathMatch: 'full', component: ComponentC, outlet: 'aux'},
              ],
            },
          ],
          'a/b',
        );
        checkActivatedRoute(s.root.firstChild!, 'a', {}, ComponentA);

        const c = s.root.firstChild!.children;
        expect(c.length).toEqual(1);
        checkActivatedRoute(c[0], 'b', {}, ComponentB);
      });
    });

    describe('aux split at the end (no right child)', () => {
      it('should match (non-terminal)', async () => {
        const s = await recognize(
          [
            {
              path: 'a',
              component: ComponentA,
              children: [
                {path: '', component: ComponentB},
                {path: '', component: ComponentC, outlet: 'aux'},
              ],
            },
          ],
          'a',
        );
        checkActivatedRoute(s.root.firstChild!, 'a', {}, ComponentA);

        const c = s.root.firstChild!.children;
        checkActivatedRoute(c[0], '', {}, ComponentB);
        checkActivatedRoute(c[1], '', {}, ComponentC, 'aux');
      });

      it('should match (terminal)', async () => {
        const s = await recognize(
          [
            {
              path: 'a',
              component: ComponentA,
              children: [
                {path: '', pathMatch: 'full', component: ComponentB},
                {path: '', pathMatch: 'full', component: ComponentC, outlet: 'aux'},
              ],
            },
          ],
          'a',
        );
        checkActivatedRoute(s.root.firstChild!, 'a', {}, ComponentA);

        const c = s.root.firstChild!.children;
        checkActivatedRoute(c[0], '', {}, ComponentB);
        checkActivatedRoute(c[1], '', {}, ComponentC, 'aux');
      });

      it('should work only only primary outlet', async () => {
        const s = await recognize(
          [
            {
              path: 'a',
              component: ComponentA,
              children: [
                {path: '', component: ComponentB},
                {path: 'c', component: ComponentC, outlet: 'aux'},
              ],
            },
          ],
          'a/(aux:c)',
        );
        checkActivatedRoute(s.root.firstChild!, 'a', {}, ComponentA);

        const c = s.root.firstChild!.children;
        checkActivatedRoute(c[0], '', {}, ComponentB);
        checkActivatedRoute(c[1], 'c', {}, ComponentC, 'aux');
      });

      it('should work when split is at the root level', async () => {
        const s = await recognize(
          [
            {path: '', component: ComponentA},
            {path: 'b', component: ComponentB},
            {path: 'c', component: ComponentC, outlet: 'aux'},
          ],
          '(aux:c)',
        );
        checkActivatedRoute(s.root, '', {}, RootComponent);

        const children = s.root.children;
        expect(children.length).toEqual(2);
        checkActivatedRoute(children[0], '', {}, ComponentA);
        checkActivatedRoute(children[1], 'c', {}, ComponentC, 'aux');
      });
    });

    describe('split at the end (right child)', () => {
      it('should match (non-terminal)', async () => {
        const s = await recognize(
          [
            {
              path: 'a',
              component: ComponentA,
              children: [
                {path: '', component: ComponentB, children: [{path: 'd', component: ComponentD}]},
                {
                  path: '',
                  component: ComponentC,
                  outlet: 'aux',
                  children: [{path: 'e', component: ComponentE}],
                },
              ],
            },
          ],
          'a/(d//aux:e)',
        );
        checkActivatedRoute(s.root.firstChild!, 'a', {}, ComponentA);

        const c = s.root.firstChild!.children;
        checkActivatedRoute(c[0], '', {}, ComponentB);
        checkActivatedRoute(c[0].firstChild!, 'd', {}, ComponentD);
        checkActivatedRoute(c[1], '', {}, ComponentC, 'aux');
        checkActivatedRoute(c[1].firstChild!, 'e', {}, ComponentE);
      });
    });

    describe('with outlets', () => {
      it('should work when outlet is a child of empty path parent', async () => {
        const s = await recognize(
          [
            {
              path: '',
              component: ComponentA,
              children: [{path: 'b', outlet: 'b', component: ComponentB}],
            },
          ],
          '(b:b)',
        );
        checkActivatedRoute(s.root.children[0], '', {}, ComponentA);
        checkActivatedRoute(s.root.children[0].children[0], 'b', {}, ComponentB, 'b');
      });

      it('should work for outlets adjacent to empty path', async () => {
        const s = await recognize(
          [
            {
              path: '',
              component: ComponentA,
              children: [{path: '', component: ComponentC}],
            },
            {path: 'b', outlet: 'b', component: ComponentB},
          ],
          '(b:b)',
        );
        const [primaryChild, outletChild] = s.root.children;
        checkActivatedRoute(primaryChild, '', {}, ComponentA);
        checkActivatedRoute(outletChild, 'b', {}, ComponentB, 'b');
        checkActivatedRoute(primaryChild.children[0], '', {}, ComponentC);
      });

      it('should work with named outlets both adjecent to and as a child of empty path', async () => {
        const s = await recognize(
          [
            {
              path: '',
              component: ComponentA,
              children: [{path: 'b', outlet: 'b', component: ComponentB}],
            },
            {path: 'c', outlet: 'c', component: ComponentC},
          ],
          '(b:b//c:c)',
        );
        checkActivatedRoute(s.root.children[0], '', {}, ComponentA);
        checkActivatedRoute(s.root.children[1], 'c', {}, ComponentC, 'c');
        checkActivatedRoute(s.root.children[0].children[0], 'b', {}, ComponentB, 'b');
      });

      it('should work with children outlets within two levels of empty parents', async () => {
        const s = await recognize(
          [
            {
              path: '',
              component: ComponentA,
              children: [
                {
                  path: '',
                  component: ComponentB,
                  children: [{path: 'c', outlet: 'c', component: ComponentC}],
                },
              ],
            },
          ],
          '(c:c)',
        );
        const [compAConfig] = s.root.children;
        checkActivatedRoute(compAConfig, '', {}, ComponentA);
        expect(compAConfig.children.length).toBe(1);

        const [compBConfig] = compAConfig.children;
        checkActivatedRoute(compBConfig, '', {}, ComponentB);
        expect(compBConfig.children.length).toBe(1);

        const [compCConfig] = compBConfig.children;
        checkActivatedRoute(compCConfig, 'c', {}, ComponentC, 'c');
      });

      it('should not persist a primary segment beyond the boundary of a named outlet match', async () => {
        const recognizePromise = new Recognizer(
          TestBed.inject(EnvironmentInjector),
          TestBed.inject(RouterConfigLoader),
          RootComponent,
          [
            {
              path: '',
              component: ComponentA,
              outlet: 'a',
              children: [{path: 'b', component: ComponentB}],
            },
          ],
          tree('/b'),
          'emptyOnly',
          new DefaultUrlSerializer(),
          new AbortController().signal,
        ).recognize();
        await expectAsync(recognizePromise).toBeRejected();
      });

      it('does not evaluate sibling routes under unconfigured zero-segment outlets', async () => {
        let canMatchCalls = 0;
        const config = [
          {
            path: 'a',
            children: [
              {
                path: '',
                outlet: 'detail',
                children: [
                  {
                    path: ':id',
                    component: ComponentA,
                    canMatch: [
                      () => {
                        canMatchCalls++;
                        return true;
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ];
        await expectAsync(
          recognize(config, 'a/(detail:1//x0:/(detail:2)//x1:/(detail:3)//x2:/(detail:4))'),
        ).toBeRejectedWithError(/Cannot match any routes/);
        expect(canMatchCalls).toBe(1);

        canMatchCalls = 0;
        await expectAsync(
          recognize(config, 'a/(detail:1///(detail:2///(detail:3)))'),
        ).toBeRejectedWithError(/Cannot match any routes/);
        expect(canMatchCalls).toBe(0);
      });

      it('does not match empty-path primary routes against unconfigured outlets', async () => {
        let canMatchCalls = 0;
        const s1 = await recognize(
          [
            {
              path: 'a',
              children: [
                {
                  path: '',
                  component: ComponentA,
                  canMatch: [
                    () => {
                      canMatchCalls++;
                      return true;
                    },
                  ],
                },
              ],
            },
          ],
          'a/(x0:/()//x1:/()//x2:/())',
        );
        expect(canMatchCalls).toBe(1);
        expect(s1.root.firstChild!.children.length).toBe(1);

        canMatchCalls = 0;
        const s2 = await recognize(
          [
            {
              path: 'shop',
              children: [
                {
                  path: '',
                  canMatch: [
                    () => {
                      canMatchCalls++;
                      return true;
                    },
                  ],
                  children: [{path: '', component: ComponentA}],
                },
              ],
            },
          ],
          'shop/(a:/()//b:/()//c:/())',
        );
        expect(canMatchCalls).toBe(1);
        expect(s2.root.firstChild!.children.length).toBe(1);
      });

      it('allows navigation when an empty-path named outlet child fails canMatch', async () => {
        const config = [
          {
            path: 'dashboard',
            component: ComponentA,
            children: [
              {path: 'home', component: ComponentC},
              {
                path: '',
                outlet: 'aux',
                component: ComponentB,
                canMatch: [() => false],
              },
            ],
          },
        ];

        const s1 = await recognize(config, 'dashboard');
        checkActivatedRoute(s1.root.firstChild!, 'dashboard', {}, ComponentA);
        expect(s1.root.firstChild!.children.length).toBe(0);

        const s2 = await recognize(config, 'dashboard/home');
        checkActivatedRoute(s2.root.firstChild!, 'dashboard', {}, ComponentA);
        expect(s2.root.firstChild!.children.length).toBe(1);
        checkActivatedRoute(s2.root.firstChild!.firstChild!, 'home', {}, ComponentC);

        const s3 = await recognize(
          [
            {path: '', outlet: 'aux', canMatch: [() => false], component: ComponentA},
            {path: '', children: [{path: '', outlet: 'aux', component: ComponentB}]},
          ],
          '',
        );
        expect(s3.root.children.length).toBe(1);
        expect(s3.root.firstChild!.children.length).toBe(1);
        checkActivatedRoute(s3.root.firstChild!.firstChild!, '', {}, ComponentB, 'aux');
      });

      it('allows matching only the first level of a named outlet config with children', async () => {
        const s = await recognize(
          [
            {
              path: 'dashboard',
              component: ComponentA,
              children: [
                {
                  path: 'abc',
                  outlet: 'detail',
                  component: ComponentB,
                  children: [{path: 'sub', component: ComponentC}],
                },
              ],
            },
          ],
          'dashboard/(detail:abc)',
        );
        checkActivatedRoute(s.root.firstChild!, 'dashboard', {}, ComponentA);
        expect(s.root.firstChild!.children.length).toBe(1);
        checkActivatedRoute(s.root.firstChild!.firstChild!, 'abc', {}, ComponentB, 'detail');
        expect(s.root.firstChild!.firstChild!.children.length).toBe(0);
      });

      it('should match an empty-path named outlet with multiple children', async () => {
        const s = await recognize(
          [
            {
              path: '',
              outlet: 'aux',
              component: ComponentA,
              children: [
                {path: 'b', component: ComponentB},
                {path: 'c', outlet: 'c', component: ComponentC},
              ],
            },
          ],
          '(aux:/(b//c:c))',
        );
        checkActivatedRoute(s.root.children[0], '', {}, ComponentA, 'aux');
        checkActivatedRoute(s.root.children[0].children[0], 'b', {}, ComponentB);
        checkActivatedRoute(s.root.children[0].children[1], 'c', {}, ComponentC, 'c');
      });
    });

    describe('nested empty paths with outlets (issue 67708)', () => {
      it('should match nested primary child regardless of named outlet empty path sibling', async () => {
        const config = [
          {
            path: '',
            component: ComponentA,
            children: [
              {
                path: '',
                component: ComponentB,
                children: [{path: 'component', component: ComponentC}],
              },
              {
                path: '',
                outlet: 'secondary',
                component: ComponentD,
                children: [{path: 'component-copy', component: ComponentE}],
              },
            ],
          },
        ];

        const s = await recognize(config, 'component');
        checkActivatedRoute(s.root.firstChild!, '', {}, ComponentA);
        const c = s.root.firstChild!.children;
        // Should find primary child
        checkActivatedRoute(c[0], '', {}, ComponentB, PRIMARY_OUTLET);
        checkActivatedRoute(c[0].firstChild!, 'component', {}, ComponentC);
      });

      it('should match named outlet child when navigating to it via secondary URL', async () => {
        const config = [
          {
            path: '',
            component: ComponentA,
            children: [
              {
                path: '',
                component: ComponentB,
                children: [{path: 'component', component: ComponentC}],
              },
              {
                path: '',
                outlet: 'secondary',
                component: ComponentD,
                children: [{path: 'component-copy', component: ComponentA}],
              },
            ],
          },
        ];

        const s = await recognize(config, '(secondary:component-copy)');
        checkActivatedRoute(s.root.firstChild!, '', {}, ComponentA);
        const c = s.root.firstChild!.children;
        const primaryRoute = c.find((r: any) => r.outlet === PRIMARY_OUTLET);
        expect(primaryRoute).toBeDefined();
        checkActivatedRoute(primaryRoute!, '', {}, ComponentB, PRIMARY_OUTLET);

        const secondaryRoute = c.find((r: any) => r.outlet === 'secondary');
        expect(secondaryRoute).toBeDefined();
        checkActivatedRoute(secondaryRoute!, '', {}, ComponentD, 'secondary');
        checkActivatedRoute(secondaryRoute!.firstChild!, 'component-copy', {}, ComponentA);
      });

      it('should match named outlet child when another named outlet empty path sibling exists', async () => {
        const config = [
          {
            path: '',
            component: ComponentA,
            children: [
              {
                path: '',
                component: ComponentB,
                children: [{path: 'component', component: ComponentC}],
              },
              {
                path: '',
                outlet: 'secondary',
                component: ComponentD,
                children: [{path: 'component-copy', component: ComponentA}],
              },
              {
                path: '',
                outlet: 'tertiary',
                component: ComponentE,
              },
            ],
          },
        ];

        const s = await recognize(config, '(secondary:component-copy)');
        checkActivatedRoute(s.root.firstChild!, '', {}, ComponentA);
        const c = s.root.firstChild!.children;
        const primaryRoute = c.find((r: any) => r.outlet === PRIMARY_OUTLET);
        expect(primaryRoute).toBeDefined();
        checkActivatedRoute(primaryRoute!, '', {}, ComponentB, PRIMARY_OUTLET);

        const secondaryRoute = c.find((r: any) => r.outlet === 'secondary');
        expect(secondaryRoute).toBeDefined();
        checkActivatedRoute(secondaryRoute!, '', {}, ComponentD, 'secondary');
        checkActivatedRoute(secondaryRoute!.firstChild!, 'component-copy', {}, ComponentA);

        const tertiaryRoute = c.find((r: any) => r.outlet === 'tertiary');
        expect(tertiaryRoute).toBeDefined();
        checkActivatedRoute(tertiaryRoute!, '', {}, ComponentE, 'tertiary');
      });

      it('should match non-empty named outlet child alongside an empty-path named outlet sibling', async () => {
        const config = [
          {
            path: '',
            component: ComponentB,
            children: [
              {
                path: 'main',
                component: ComponentA,
              },
              {
                path: 'foo',
                outlet: 'secondary',
                component: ComponentC,
              },
              {
                path: '',
                outlet: 'tertiary',
                component: ComponentD,
              },
            ],
          },
        ];

        const s1 = await recognize(config, '(secondary:foo)');
        checkActivatedRoute(s1.root.firstChild!, '', {}, ComponentB);
        expect(s1.root.firstChild!.children.length).toBe(2);
        checkActivatedRoute(
          s1.root.firstChild!.children.find((r) => r.outlet === 'secondary')!,
          'foo',
          {},
          ComponentC,
          'secondary',
        );
        checkActivatedRoute(
          s1.root.firstChild!.children.find((r) => r.outlet === 'tertiary')!,
          '',
          {},
          ComponentD,
          'tertiary',
        );

        const s2 = await recognize(config, '(main//secondary:foo)');
        checkActivatedRoute(s2.root.firstChild!, '', {}, ComponentB);
        expect(s2.root.firstChild!.children.length).toBe(3);
        checkActivatedRoute(
          s2.root.firstChild!.children.find((r) => r.outlet === PRIMARY_OUTLET)!,
          'main',
          {},
          ComponentA,
        );
        checkActivatedRoute(
          s2.root.firstChild!.children.find((r) => r.outlet === 'secondary')!,
          'foo',
          {},
          ComponentC,
          'secondary',
        );
        checkActivatedRoute(
          s2.root.firstChild!.children.find((r) => r.outlet === 'tertiary')!,
          '',
          {},
          ComponentD,
          'tertiary',
        );
      });

      it('should match named outlet across multiple nested empty-path routes when empty-path named outlet siblings exist', async () => {
        const config = [
          {
            path: '',
            component: ComponentA,
            children: [
              {
                path: '',
                outlet: 'side1',
                component: ComponentB,
              },
              {
                path: '',
                component: ComponentC,
                children: [
                  {
                    path: 'b',
                    outlet: 'b',
                    component: ComponentD,
                  },
                  {
                    path: '',
                    outlet: 'side2',
                    component: ComponentE,
                  },
                ],
              },
            ],
          },
        ];

        const s = await recognize(config, '(b:b)');
        checkActivatedRoute(s.root.firstChild!, '', {}, ComponentA);
        expect(s.root.firstChild!.children.length).toBe(2);
        const level2 = s.root.firstChild!.children.find((r) => r.outlet === PRIMARY_OUTLET)!;
        const side1 = s.root.firstChild!.children.find((r) => r.outlet === 'side1')!;
        checkActivatedRoute(side1, '', {}, ComponentB, 'side1');
        checkActivatedRoute(level2, '', {}, ComponentC, PRIMARY_OUTLET);
        expect(level2.children.length).toBe(2);
        checkActivatedRoute(
          level2.children.find((r) => r.outlet === 'b')!,
          'b',
          {},
          ComponentD,
          'b',
        );
        checkActivatedRoute(
          level2.children.find((r) => r.outlet === 'side2')!,
          '',
          {},
          ComponentE,
          'side2',
        );
      });
    });
  });

  describe('wildcards', () => {
    it('should support simple wildcards', async () => {
      const s = await recognize([{path: '**', component: ComponentA}], 'a/b/c/d;a1=11');
      checkActivatedRoute(s.root.firstChild!, 'a/b/c/d', {a1: '11'}, ComponentA);
    });

    it(`should match '**' with pathMatch: 'full' to a non-empty path`, async () => {
      const s = await recognize([{path: '**', pathMatch: 'full', component: ComponentA}], 'a/b/c');
      checkActivatedRoute(s.root.firstChild!, 'a/b/c', {}, ComponentA);
    });

    it(`should match '**' with pathMatch: 'full' to an empty path`, async () => {
      const s = await recognize([{path: '**', pathMatch: 'full', component: ComponentA}], '');
      checkActivatedRoute(s.root.firstChild!, '', {}, ComponentA);
    });

    // Note that we do not support named children under a wildcard, though we _could_ potentially do this
    // as long as the children are all named outlets (non-primary). The primary outlet would be consumed by the wildcard.
    // This test is to ensure we do not break the matcher completely when there are children under a wildcard.
    it(`should match '**' with pathMatch: 'full' even when there are named outlets`, async () => {
      const s = await recognize(
        [{path: '**', pathMatch: 'full', component: ComponentA}],
        'a/(aux:c)',
      );
      checkActivatedRoute(s.root.firstChild!, 'a', {}, ComponentA);
    });

    it('should support segments after a wildcard', async () => {
      const s = await recognize(
        [
          {
            path: 'a',
            component: ComponentA,
            children: [
              {
                path: '**/b',
                component: ComponentB,
              },
            ],
          },
        ],
        'a/1/2/b',
      );
      const a = s.root.firstChild!;
      checkActivatedRoute(a, 'a', {}, ComponentA);

      const wildcard = a.firstChild!;
      checkActivatedRoute(wildcard, '1/2/b', {}, ComponentB);
    });

    describe('with segments after', () => {
      const recognizer = (url: string) => {
        const config = [
          {
            path: 'foo/**/bar',
            component: ComponentA,
          },
        ];
        return recognize(config, url);
      };

      it('matches a url with one segment for the wildcard', async () => {
        const s = await recognizer('foo/a/bar');
        checkActivatedRoute(s.root.firstChild!, 'foo/a/bar', {}, ComponentA);
      });

      it('matches a url with multiple segments for the wildcard', async () => {
        const s = await recognizer('foo/a/b/c/bar');
        checkActivatedRoute(s.root.firstChild!, 'foo/a/b/c/bar', {}, ComponentA);
      });
      it('matches a url with no segments for the wildcard', async () => {
        const s = await recognizer('foo/bar');
        checkActivatedRoute(s.root.firstChild!, 'foo/bar', {}, ComponentA);
      });

      it('does not match a url with a wrong suffix', async () => {
        await expectAsync(recognizer('foo/a/b/baz')).toBeRejected();
      });
    });

    describe('with prefix', () => {
      const recognizer = (url: string) => {
        const config = [{path: 'foo/**', component: ComponentA}];
        return recognize(config, url);
      };

      it('matches a url with segments after the prefix', async () => {
        const s = await recognizer('foo/a/b');
        checkActivatedRoute(s.root.firstChild!, 'foo/a/b', {}, ComponentA);
      });

      it('matches a url with no segments after the prefix', async () => {
        const s = await recognizer('foo');
        checkActivatedRoute(s.root.firstChild!, 'foo', {}, ComponentA);
      });
    });

    describe('with suffix', () => {
      const recognizer = (url: string) => {
        const config = [{path: '**/bar', component: ComponentA}];
        return recognize(config, url);
      };

      it('matches a url with segments before the suffix', async () => {
        const s = await recognizer('a/b/bar');
        checkActivatedRoute(s.root.firstChild!, 'a/b/bar', {}, ComponentA);
      });

      it('matches a url with no segments before the suffix', async () => {
        const s = await recognizer('bar');
        checkActivatedRoute(s.root.firstChild!, 'bar', {}, ComponentA);
      });
    });

    describe('with wildcard and parameters', () => {
      it('should support path parameter after a wildcard', async () => {
        const s = await recognize(
          [
            {
              path: 'a',
              component: ComponentA,
              children: [
                {
                  path: '**/b/:id',
                  component: ComponentB,
                },
              ],
            },
          ],
          'a/1/2/b/3',
        );
        const a = s.root.firstChild!;
        checkActivatedRoute(a, 'a', {}, ComponentA);

        const wildcard = a.firstChild!;
        checkActivatedRoute(wildcard, '1/2/b/3', {id: '3'}, ComponentB);
      });

      it('should support path parameter directly after a wildcard', async () => {
        const s = await recognize(
          [
            {
              path: 'a',
              component: ComponentA,
              children: [
                {
                  path: '**/:id',
                  component: ComponentB,
                },
              ],
            },
          ],
          'a/1/2/3',
        );
        const a = s.root.firstChild!;
        checkActivatedRoute(a, 'a', {}, ComponentA);

        const wildcard = a.firstChild!;
        checkActivatedRoute(wildcard, '1/2/3', {id: '3'}, ComponentB);
      });

      it('should support multiple path parameters after a wildcard', async () => {
        const s = await recognize(
          [
            {
              path: 'a',
              component: ComponentA,
              children: [
                {
                  path: '**/:id1/:id2',
                  component: ComponentB,
                },
              ],
            },
          ],
          'a/1/2/3/4',
        );
        const a = s.root.firstChild!;
        checkActivatedRoute(a, 'a', {}, ComponentA);

        const wildcard = a.firstChild!;
        checkActivatedRoute(wildcard, '1/2/3/4', {id1: '3', id2: '4'}, ComponentB);
      });

      it('should support path parameter before a wildcard', async () => {
        const s = await recognize(
          [
            {
              path: 'a',
              component: ComponentA,
              children: [
                {
                  path: ':id/**',
                  component: ComponentB,
                },
              ],
            },
          ],
          'a/1/2/3',
        );
        const a = s.root.firstChild!;
        checkActivatedRoute(a, 'a', {}, ComponentA);

        const wildcard = a.firstChild!;
        checkActivatedRoute(wildcard, '1/2/3', {id: '1'}, ComponentB);
      });

      it('should support multiple path parameters before a wildcard', async () => {
        const s = await recognize(
          [
            {
              path: 'a',
              component: ComponentA,
              children: [
                {
                  path: ':id1/:id2/**',
                  component: ComponentB,
                },
              ],
            },
          ],
          'a/1/2/3/4',
        );
        const a = s.root.firstChild!;
        checkActivatedRoute(a, 'a', {}, ComponentA);

        const wildcard = a.firstChild!;
        checkActivatedRoute(wildcard, '1/2/3/4', {id1: '1', id2: '2'}, ComponentB);
      });
    });
  });

  describe('componentless routes', () => {
    it('should work', async () => {
      const s = await recognize(
        [
          {
            path: 'p/:id',
            children: [
              {path: 'a', component: ComponentA},
              {path: 'b', component: ComponentB, outlet: 'aux'},
            ],
          },
        ],
        'p/11;pp=22/(a;pa=33//aux:b;pb=44)',
      );
      const p = s.root.firstChild!;
      checkActivatedRoute(p, 'p/11', {id: '11', pp: '22'}, null);

      const c = p.children;
      checkActivatedRoute(c[0], 'a', {id: '11', pp: '22', pa: '33'}, ComponentA);
      checkActivatedRoute(c[1], 'b', {id: '11', pp: '22', pb: '44'}, ComponentB, 'aux');
    });

    it('should inherit params until encounters a normal route', async () => {
      const s = await recognize(
        [
          {
            path: 'p/:id',
            children: [
              {
                path: 'a/:name',
                children: [
                  {
                    path: 'b',
                    component: ComponentB,
                    children: [{path: 'c', component: ComponentC}],
                  },
                ],
              },
            ],
          },
        ],
        'p/11/a/victor/b/c',
        'emptyOnly',
      );
      const p = s.root.firstChild!;
      checkActivatedRoute(p, 'p/11', {id: '11'}, null);

      const a = p.firstChild!;
      checkActivatedRoute(a, 'a/victor', {id: '11', name: 'victor'}, null);

      const b = a.firstChild!;
      checkActivatedRoute(b, 'b', {id: '11', name: 'victor'}, ComponentB);

      const c = b.firstChild!;
      checkActivatedRoute(c, 'c', {}, ComponentC);
    });

    it("should inherit all params if paramsInheritanceStrategy is 'always'", async () => {
      const s = await recognize(
        [
          {
            path: 'p/:id',
            children: [
              {
                path: 'a/:name',
                children: [
                  {
                    path: 'b',
                    component: ComponentB,
                    children: [{path: 'c', component: ComponentC}],
                  },
                ],
              },
            ],
          },
        ],
        'p/11/a/victor/b/c',
        'always',
      );
      const c = s.root.firstChild!.firstChild!.firstChild!.firstChild!;
      checkActivatedRoute(c, 'c', {id: '11', name: 'victor'}, ComponentC);
    });
  });

  describe('empty URL leftovers', () => {
    it('should not throw when no children matching', async () => {
      const s = await recognize(
        [{path: 'a', component: ComponentA, children: [{path: 'b', component: ComponentB}]}],
        '/a',
      );
      const a = s.root.firstChild;
      checkActivatedRoute(a!, 'a', {}, ComponentA);
    });

    it('should not throw when no children matching (aux routes)', async () => {
      const s = await recognize(
        [
          {
            path: 'a',
            component: ComponentA,
            children: [
              {path: 'b', component: ComponentB},
              {path: '', component: ComponentC, outlet: 'aux'},
            ],
          },
        ],
        '/a',
      );
      const a = s.root.firstChild!;
      checkActivatedRoute(a, 'a', {}, ComponentA);
      checkActivatedRoute(a.children[0], '', {}, ComponentC, 'aux');
    });
  });

  describe('custom path matchers', () => {
    it('should run once', async () => {
      let calls = 0;
      const matcher: UrlMatcher = (s) => {
        calls++;
        return {consumed: s};
      };

      const s = await recognize(
        [
          {
            matcher,
            component: ComponentA,
          },
        ],
        '/a/1/b',
      );
      const a = s.root.firstChild!;
      checkActivatedRoute(a, 'a/1/b', {}, ComponentA);
      expect(calls).toBe(1);
    });

    it('should use custom path matcher', async () => {
      const matcher = (s: any, g: any, r: any) => {
        if (s[0].path === 'a') {
          return {consumed: s.slice(0, 2), posParams: {id: s[1]}};
        } else {
          return null;
        }
      };

      const s = await recognize(
        [
          {
            matcher: matcher,
            component: ComponentA,
            children: [{path: 'b', component: ComponentB}],
          },
        ] as any,
        '/a/1;p=99/b',
        'emptyOnly',
      );
      const a = s.root.firstChild!;
      checkActivatedRoute(a, 'a/1', {id: '1', p: '99'}, ComponentA);
      checkActivatedRoute(a.firstChild!, 'b', {}, ComponentB);
    });

    it('should work with terminal route', async () => {
      const matcher = (s: any, g: any, r: any) => (s.length === 0 ? {consumed: s} : null);

      const s = await recognize([{matcher, component: ComponentA}], '');
      const a = s.root.firstChild!;
      checkActivatedRoute(a, '', {}, ComponentA);
    });

    it('should work with child terminal route', async () => {
      const matcher = (s: any, g: any, r: any) => (s.length === 0 ? {consumed: s} : null);

      const s = await recognize(
        [{path: 'a', component: ComponentA, children: [{matcher, component: ComponentB}]}],
        'a',
      );
      const a = s.root.firstChild!;
      checkActivatedRoute(a, 'a', {}, ComponentA);
    });
  });

  describe('query parameters', () => {
    it('should support query params', async () => {
      const config = [{path: 'a', component: ComponentA}];
      const s = await recognize(config, 'a?q=11');
      expect(s.root.queryParams).toEqual({q: '11'});
      expect(s.root.queryParamMap.get('q')).toEqual('11');
    });

    it('should freeze query params object', async () => {
      const s = await recognize([{path: 'a', component: ComponentA}], 'a?q=11');
      expect(Object.isFrozen(s.root.queryParams)).toBeTruthy();
    });

    it('should not freeze UrlTree query params', async () => {
      const url = tree('a?q=11');
      const s = await recognize([{path: 'a', component: ComponentA}], 'a?q=11');
      expect(Object.isFrozen(url.queryParams)).toBe(false);
    });
  });

  describe('fragment', () => {
    it('should support fragment', async () => {
      const config = [{path: 'a', component: ComponentA}];
      const s = await recognize(config, 'a#f1');
      expect(s.root.fragment).toEqual('f1');
    });
  });

  describe('guards', () => {
    it('should run canMatch guards on wildcard routes', async () => {
      const config = [
        {path: '**', component: ComponentA, data: {id: 'a'}, canMatch: [() => false]},
        {path: '**', component: ComponentB, data: {id: 'b'}},
      ];
      const s = await recognize(config, 'a');
      expect(s.root.firstChild!.data['id']).toEqual('b');
    });
  });

  describe('with required param before wildcard', () => {
    const recognizer = (url: string) => {
      const config = [
        {
          path: 'foo/:anyRequired/**/bar',
          component: ComponentA,
        },
      ];
      return recognize(config, url);
    };

    it('matches with one segment for wildcard', async () => {
      const s = await recognizer('foo/required/a/bar');
      checkActivatedRoute(
        s.root.firstChild!,
        'foo/required/a/bar',
        {anyRequired: 'required'},
        ComponentA,
      );
    });

    it('matches with multiple segments for wildcard', async () => {
      const s = await recognizer('foo/required/a/b/c/bar');
      checkActivatedRoute(
        s.root.firstChild!,
        'foo/required/a/b/c/bar',
        {anyRequired: 'required'},
        ComponentA,
      );
    });

    it('matches with no segments for wildcard', async () => {
      const s = await recognizer('foo/required/bar');
      checkActivatedRoute(
        s.root.firstChild!,
        'foo/required/bar',
        {anyRequired: 'required'},
        ComponentA,
      );
    });

    it('does not match without the required segment', async () => {
      await expectAsync(recognizer('foo/bar')).toBeRejected();
    });
  });

  describe('snapshot creation', () => {
    it('shares one queryParams object across every snapshot', async () => {
      const s = await recognize(
        [{path: 'a', children: [{path: '', children: [{path: '', component: ComponentA}]}]}],
        'a?p=1&q=2',
      );
      const snapshots = collectSnapshots(s.root);
      expect(snapshots.length).toBeGreaterThan(1);
      for (const snapshot of snapshots) {
        expect(snapshot.queryParams).toBe(s.root.queryParams);
      }
      expect(s.root.queryParams).toEqual({p: '1', q: '2'});
      expect(Object.isFrozen(s.root.queryParams)).toBeTrue();
    });

    it('shares the parent params with a route that adds none of its own', async () => {
      const s = await recognize(
        [
          {
            path: 'a',
            children: [
              {path: '', component: ComponentA},
              {path: '', outlet: 'modal', component: ComponentB},
            ],
          },
        ],
        'a;x=1/(modal:/())',
      );
      const a = s.root.firstChild!;
      expect(a.params).toEqual({x: '1'});
      expect(a.children.length).toBe(2);
      for (const child of a.children) {
        expect(child.params).toBe(a.params);
        expect(Object.isFrozen(child.params)).toBeTrue();
      }
    });
  });

  describe('outlet name uniqueness', () => {
    // The two empty-path matches merge into one node, so the duplicate `detail` outlet is among its children.
    it('rejects duplicates that appear only after empty path matches are merged', async () => {
      await expectAsync(
        recognize(
          [
            {
              path: 'a',
              children: [
                {path: '', children: [{path: ':id', outlet: 'detail', component: ComponentA}]},
              ],
            },
          ],
          'a/(detail:1///(detail:2))',
        ),
      ).toBeRejectedWithError(/Two segments cannot have the same outlet name: '2' and '1'/);
    });

    it('does not treat an outlet named after an Object member as a duplicate', async () => {
      const s = await recognize(
        [
          {
            path: 'a',
            children: [
              {path: 'b', outlet: 'constructor', component: ComponentB},
              {path: 'c', component: ComponentC},
            ],
          },
        ],
        'a/(c//constructor:b)',
      );
      const children = s.root.firstChild!.children;
      expect(children.length).toBe(2);
      checkActivatedRoute(children[0], 'c', {}, ComponentC);
      checkActivatedRoute(children[1], 'b', {}, ComponentB, 'constructor');
    });

    it('matches empty-path routes for outlets named after Object.prototype properties', async () => {
      const s = await recognize(
        [
          {path: '', component: ComponentA},
          {path: '', outlet: 'toString', component: ComponentB},
        ],
        '/',
      );
      const children = s.root.children;
      expect(children.length).toBe(2);
      checkActivatedRoute(children[0], '', {}, ComponentA);
      checkActivatedRoute(children[1], '', {}, ComponentB, 'toString');

      const protoState = await recognize(
        [
          {path: 'a', component: ComponentA},
          {path: '', outlet: '__proto__', component: ComponentB},
        ],
        '/a',
      );
      const protoChildren = protoState.root.children;
      expect(protoChildren.length).toBe(2);
      checkActivatedRoute(protoChildren[0], 'a', {}, ComponentA);
      checkActivatedRoute(protoChildren[1], '', {}, ComponentB, '__proto__');
    });
  });
});

function collectSnapshots(
  snapshot: ActivatedRouteSnapshot,
  into: ActivatedRouteSnapshot[] = [],
): ActivatedRouteSnapshot[] {
  into.push(snapshot);
  for (const child of snapshot.children) {
    collectSnapshots(child, into);
  }
  return into;
}

async function recognize(
  config: Routes,
  url: string,
  paramsInheritanceStrategy: 'emptyOnly' | 'always' = 'always',
): Promise<RouterStateSnapshot> {
  const serializer = new DefaultUrlSerializer();
  const result = await new Recognizer(
    TestBed.inject(EnvironmentInjector),
    TestBed.inject(RouterConfigLoader),
    RootComponent,
    config,
    tree(url),
    paramsInheritanceStrategy,
    serializer,
    new AbortController().signal,
  ).recognize();
  return result!.state;
}

function checkActivatedRoute(
  actual: ActivatedRouteSnapshot,
  url: string,
  params: Params,
  cmp: Function | null,
  outlet: string = PRIMARY_OUTLET,
): void {
  if (actual === null) {
    expect(actual).not.toBeNull();
  } else {
    expect(actual.url.map((s) => s.path).join('/')).toEqual(url);
    expect(actual.params).toEqual(params);
    expect(actual.component).toBe(cmp);
    expect(actual.outlet).toEqual(outlet);
  }
}

function tree(url: string): UrlTree {
  return new DefaultUrlSerializer().parse(url);
}

class RootComponent {}
class ComponentA {}
class ComponentB {}
class ComponentC {}
class ComponentD {}
class ComponentE {}
