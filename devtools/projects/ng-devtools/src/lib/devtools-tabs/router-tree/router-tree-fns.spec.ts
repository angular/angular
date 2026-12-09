/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Route} from '../../../../../protocol';
import {
  findRoute,
  getRouteLabel,
  mapRoute,
  RouterTreeNode,
  transformRoutesIntoVisTree,
} from './router-tree-fns';

describe('router-tree-fns', () => {
  describe('getRouteLabel', () => {
    it('should return route label', () => {
      const route = {
        path: '/foo/bar',
      } as Route;
      const parent = {
        path: '/foo',
      } as Route;

      expect(getRouteLabel(route, parent, false)).toEqual('/bar');
    });

    it('should return full route label', () => {
      const route = {
        path: '/foo/bar',
      } as Route;
      const parent = {
        path: '/foo',
      } as Route;

      expect(getRouteLabel(route, parent, true)).toEqual('/foo/bar');
    });
  });

  describe('mapRoute', () => {
    it('should map route', () => {
      const route = {
        isActive: true,
        path: '/foo/bar',
      } as Route;
      const parent = {
        path: '/foo',
      } as Route;

      const treeNode = mapRoute(route, parent, false);
      expect(treeNode).toEqual({
        isActive: true,
        path: '/foo/bar',
        label: '/bar',
        original: route,
        children: [] as RouterTreeNode[],
      } as RouterTreeNode);
    });

    it('should keep a reference to the original route', () => {
      const route = {
        path: '/foo',
        children: [{path: '/foo/bar'}],
      } as Route;

      const treeNode = mapRoute(route, undefined, false);
      expect(treeNode.original).toBe(route);
    });
  });

  describe('transformRoutesIntoVisTree', () => {
    it('should transform routes to visualizer tree', () => {
      const rootRoute = {
        path: '',
        children: [
          {
            path: '/home',
          },
          {
            path: '/list',
            children: [{path: '/list/foo'}, {path: '/list/bar'}],
          },
        ],
      } as Route;

      const [home, list] = rootRoute.children!;
      const [listFoo, listBar] = list.children!;

      const rootNode = transformRoutesIntoVisTree(rootRoute, false);

      expect(rootNode).toEqual({
        label: '',
        path: '',
        original: rootRoute,
        children: [
          {
            path: '/home',
            label: '/home',
            original: home,
            children: [] as RouterTreeNode[],
          },
          {
            path: '/list',
            label: '/list',
            original: list,
            children: [
              {path: '/list/foo', label: '/foo', original: listFoo, children: []},
              {path: '/list/bar', label: '/bar', original: listBar, children: []},
            ],
          },
        ],
      } as RouterTreeNode);
    });
  });

  describe('findRoute', () => {
    const rootRoute = {
      id: 'root',
      path: '',
      children: [
        {
          id: 'home',
          path: '/home',
        },
        {
          id: 'list',
          path: '/list',
          children: [
            {id: 'list-foo', path: '/list/foo'},
            {id: 'list-bar', path: '/list/bar'},
          ],
        },
      ],
    } as Route;

    it('should find the root route', () => {
      expect(findRoute(rootRoute, (r) => r.id === 'root')).toBe(rootRoute);
    });

    it('should find a nested route that satisfies the predicate', () => {
      const listBar = rootRoute.children![1].children![1];

      expect(findRoute(rootRoute, (r) => r.id === 'list-bar')).toBe(listBar);
    });

    it('should return null if no route satisfies the predicate', () => {
      expect(findRoute(rootRoute, (r) => r.id === 'unknown')).toBeNull();
    });

    it('should find a node in the visualizer tree', () => {
      const listBar = rootRoute.children![1].children![1];
      const rootNode = transformRoutesIntoVisTree(rootRoute, false);

      const node = findRoute(rootNode, (n) => n.id === listBar.id);

      expect(node).toBe(rootNode.children[1].children[1]);
      expect(node?.original).toBe(listBar);
    });
  });
});
