/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, signal} from '@angular/core';
import {ComponentFixture, TestBed} from '@angular/core/testing';

import {Route} from '../../../../../../protocol';
import {RouterTreeVizComponent} from './router-tree-viz.component';
import {createRootRoute, getRouteByPathHof} from '../testing-utils';

@Component({
  template: `
    <ng-router-tree-viz
      [routes]="routes()"
      [currentMatchedRoute]="currentMatchedRoute()"
      [showFullPath]="showFullPath()"
      (routeSelect)="selectedRoute.set($event)"
    />
  `,
  imports: [RouterTreeVizComponent],
})
class TestHostComponent {
  readonly routes = signal<Route[]>([createRootRoute()]);
  readonly currentMatchedRoute = signal<Route | null>(null);
  readonly showFullPath = signal(false);
  readonly selectedRoute = signal<Route | null>(null);
}

describe('RouterTreeVizComponent', () => {
  let fixture: ComponentFixture<TestHostComponent>;
  let host: TestHostComponent;
  let getRoute: (path: string) => Route;

  const getNodes = (selector = '.node'): HTMLElement[] =>
    Array.from(fixture.nativeElement.querySelectorAll(selector));

  const getNodeLabels = (selector?: string) =>
    getNodes(selector).map((node) => node.textContent!.trim());

  const getNode = (label: string) => getNodes().find((n) => n.textContent!.trim() === label)!;

  beforeEach(async () => {
    fixture = TestBed.createComponent(TestHostComponent);
    host = fixture.componentInstance;
    getRoute = getRouteByPathHof(host);

    await fixture.whenStable();
  });

  it('should render a node for each route with a path relative to the parent', () => {
    expect(getNodeLabels()).toEqual(
      jasmine.arrayWithExactContents(['App Root', '/home', '/users', '/old-home', '/:id']),
    );
  });

  it('should render the full path of the routes when showFullPath is enabled', async () => {
    host.showFullPath.set(true);
    await fixture.whenStable();

    expect(getNodeLabels()).toEqual(
      jasmine.arrayWithExactContents(['App Root', '/home', '/users', '/old-home', '/users/:id']),
    );
  });

  it('should mark the active routes', () => {
    expect(getNodeLabels('.node.node-element')).toEqual(
      jasmine.arrayWithExactContents(['App Root', '/home']),
    );
  });

  it('should emit the original route on node click', () => {
    getNode('/:id').dispatchEvent(new MouseEvent('click', {bubbles: true}));

    expect(host.selectedRoute()).toBe(getRoute('/users/:id'));
  });

  it('should highlight the current matched route', async () => {
    expect(getNodes('.node.highlighted').length).toEqual(0);

    host.currentMatchedRoute.set(getRoute('/users'));
    await fixture.whenStable();

    expect(getNodeLabels('.node.highlighted')).toEqual(['/users']);

    host.currentMatchedRoute.set(getRoute('/home'));
    await fixture.whenStable();

    expect(getNodeLabels('.node.highlighted')).toEqual(['/home']);
  });

  it('should clear the highlighted node when there is no matched route', async () => {
    host.currentMatchedRoute.set(getRoute('/users'));
    await fixture.whenStable();

    host.currentMatchedRoute.set(null);
    await fixture.whenStable();

    expect(getNodes('.node.highlighted').length).toEqual(0);
  });
});
