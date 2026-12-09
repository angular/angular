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
import {RouterTableVizComponent} from './router-table-viz.component';
import {createRootRoute, getRouteByPathHof} from '../testing-utils';

@Component({
  template: `
    <ng-router-table-viz
      [routes]="routes()"
      [searchMatches]="searchMatches()"
      [isFilterActive]="isFilterActive()"
      [selectedRoute]="selectedRoute()"
      (routeSelect)="selectedRoute.set($event)"
    />
  `,
  imports: [RouterTableVizComponent],
})
class TestHostComponent {
  readonly routes = signal<Route[]>([createRootRoute()]);
  readonly searchMatches = signal<Route[]>([]);
  readonly isFilterActive = signal(false);
  readonly selectedRoute = signal<Route | null>(null);
}

describe('RouterTableVizComponent', () => {
  let fixture: ComponentFixture<TestHostComponent>;
  let host: TestHostComponent;
  let getRoute: (path: string) => Route;

  const getRows = (selector = 'tr[mat-row]'): HTMLTableRowElement[] =>
    Array.from(fixture.nativeElement.querySelectorAll(selector));

  const getRowData = (row: HTMLTableRowElement) => {
    const [, component, redirectTo] = Array.from(row.querySelectorAll('td')).map((td) =>
      td.textContent!.trim(),
    );
    // Read the path from the button since the path cell might contain an active route icon.
    const path = row.querySelector('.path-btn')!.textContent!.trim();
    return {path, component, redirectTo};
  };

  const getRenderedPaths = (selector?: string) => getRows(selector).map((r) => getRowData(r).path);

  const getPathButton = (path: string): HTMLButtonElement => {
    const buttons: HTMLButtonElement[] = Array.from(
      fixture.nativeElement.querySelectorAll('.path-btn'),
    );
    return buttons.find((btn) => btn.textContent!.trim() === path)!;
  };

  beforeEach(async () => {
    fixture = TestBed.createComponent(TestHostComponent);
    host = fixture.componentInstance;
    getRoute = getRouteByPathHof(host);

    await fixture.whenStable();
  });

  it('should render all routes of the router tree in order, except the root', () => {
    expect(getRenderedPaths()).toEqual(['/home', '/users', '/users/:id', '/old-home']);
  });

  it('should render the component of a route', () => {
    const home = getRows()
      .map(getRowData)
      .find((r) => r.path === '/home');

    expect(home).toEqual({path: '/home', component: 'HomeComponent', redirectTo: '-'});
  });

  it('should render the redirect target instead of the component of a redirecting route', () => {
    const oldHome = getRows()
      .map(getRowData)
      .find((r) => r.path === '/old-home');

    expect(oldHome).toEqual({path: '/old-home', component: '-', redirectTo: '/home'});
  });

  it('should mark the active routes', () => {
    const activePaths = Array.from<HTMLElement>(
      fixture.nativeElement.querySelectorAll('.path-btn.active'),
    ).map((btn) => btn.textContent!.trim());

    expect(activePaths).toEqual(['/home']);
    expect(getRenderedPaths('tr[mat-row]:has(.active-icon)')).toEqual(['/home']);
  });

  it('should render only the search matches when the filter is active', async () => {
    host.searchMatches.set([getRoute('/users'), getRoute('/users/:id')]);
    host.isFilterActive.set(true);
    await fixture.whenStable();

    expect(getRenderedPaths()).toEqual(['/users', '/users/:id']);
  });

  it('should render all routes when the filter is not active', async () => {
    host.searchMatches.set([getRoute('/users')]);
    host.isFilterActive.set(false);
    await fixture.whenStable();

    expect(getRenderedPaths().length).toEqual(4);
  });

  it('should render a message when no routes match the filter', async () => {
    host.searchMatches.set([]);
    host.isFilterActive.set(true);
    await fixture.whenStable();

    expect(getRows().length).toEqual(0);

    const noDataRow = fixture.nativeElement.querySelector('tr.mat-mdc-no-data-row');
    expect(noDataRow.textContent.trim()).toEqual('No matching routes');
  });

  it('should emit the route when its path is clicked', () => {
    getPathButton('/users').click();

    expect(host.selectedRoute()).toBe(getRoute('/users'));
  });

  it('should highlight the selected route', async () => {
    expect(getRows('tr[mat-row].selected').length).toEqual(0);

    getPathButton('/users/:id').click();
    await fixture.whenStable();

    expect(getRenderedPaths('tr[mat-row].selected')).toEqual(['/users/:id']);
  });

  it('should keep the selected route highlighted after the routes are refreshed', async () => {
    host.selectedRoute.set(getRoute('/users'));
    await fixture.whenStable();

    // Route objects are recreated on each router tree update.
    host.routes.set([createRootRoute()]);
    await fixture.whenStable();

    expect(getRenderedPaths('tr[mat-row].selected')).toEqual(['/users']);
  });
});
