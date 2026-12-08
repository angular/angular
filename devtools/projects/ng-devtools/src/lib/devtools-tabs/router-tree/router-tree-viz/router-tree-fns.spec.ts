/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Route} from '../../../../../../protocol';
import {
  findRouteNode,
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

  describe('findRouteNode', () => {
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

    it('should find the root node', () => {
      const rootNode = transformRoutesIntoVisTree(rootRoute, false);

      expect(findRouteNode(rootRoute, rootNode)).toBe(rootNode);
    });

    it('should find a nested node that was mapped from the provided route', () => {
      const listBar = rootRoute.children![1].children![1];
      const rootNode = transformRoutesIntoVisTree(rootRoute, false);

      const node = findRouteNode(listBar, rootNode);

      expect(node).toBe(rootNode.children[1].children[1]);
      expect(node?.original).toBe(listBar);
    });

    it('should return null if the route is not part of the tree', () => {
      const rootNode = transformRoutesIntoVisTree(rootRoute, false);

      expect(findRouteNode({path: '/unknown'} as Route, rootNode)).toBeNull();
    });

    it('should match by reference rather than by value', () => {
      const rootNode = transformRoutesIntoVisTree(rootRoute, false);
      const homeCopy = {...rootRoute.children![0]};

      expect(findRouteNode(homeCopy, rootNode)).toBeNull();
    });
  });
});
