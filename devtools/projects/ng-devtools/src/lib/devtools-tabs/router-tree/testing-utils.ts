/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Signal} from '@angular/core';
import {Route} from '../../../../../protocol';

export function createRoute(path: string, options: Partial<Route> = {}): Route {
  return {
    path,
    // Paths are unique in the test router tree, so they can be used as IDs.
    id: path,
    component: '',
    isActive: false,
    isAux: false,
    isLazy: false,
    children: [],
    ...options,
  };
}

export function createRootRoute(): Route {
  return createRoute('App Root', {
    component: 'App Root',
    isActive: true,
    children: [
      createRoute('/home', {component: 'HomeComponent', isActive: true}),
      createRoute('/users', {
        component: 'UsersComponent',
        children: [createRoute('/users/:id', {component: 'UserDetailsComponent'})],
      }),
      createRoute('/old-home', {component: 'no-name-route', redirectTo: '/home'}),
    ],
  });
}

export function getRouteByPathHof(host: {routes: Signal<Route[]>}): (path: string) => Route {
  return (path: string) => {
    const queue = [host.routes()[0]];

    while (queue.length) {
      const route = queue.pop()!;

      if (route.path === path) {
        return route;
      }

      for (const child of route.children || []) {
        queue.push(child);
      }
    }

    throw new Error(`Route "${path}" not found`);
  };
}
