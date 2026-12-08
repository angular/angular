/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, computed, input, output, signal} from '@angular/core';
import {
  MatCell,
  MatCellDef,
  MatColumnDef,
  MatHeaderCell,
  MatHeaderCellDef,
  MatHeaderRow,
  MatHeaderRowDef,
  MatNoDataRow,
  MatRow,
  MatRowDef,
  MatTable,
} from '@angular/material/table';
import {Route} from '../../../../../../protocol';

@Component({
  selector: 'ng-router-table-viz',
  templateUrl: './router-table-viz.component.html',
  styleUrl: './router-table-viz.component.scss',
  imports: [
    MatTable,
    MatHeaderCell,
    MatCell,
    MatHeaderRow,
    MatRow,
    MatColumnDef,
    MatHeaderCellDef,
    MatCellDef,
    MatHeaderRowDef,
    MatRowDef,
    MatNoDataRow,
  ],
})
export class RouterTableVizComponent {
  protected readonly routes = input.required<Route[]>();
  protected readonly currentMatchedRoute = input.required<Route | null>();
  protected readonly searchMatches = input.required<Route[]>();
  protected readonly isFilterActive = input.required<boolean>();
  protected readonly selectedRoute = input<Route | null>(null);
  protected readonly routeSelect = output<Route>();

  protected readonly displayedColumns = ['path', 'component', 'redirectTo'];

  protected readonly flatRoutes = computed(() => {
    if (this.isFilterActive()) {
      return this.searchMatches();
    }
    return flattenRoutes(this.routes()[0]);
  });
}

function flattenRoutes(root: Route) {
  const flatRoutes: Route[] = [];
  const queue: Route[] = [root];

  while (queue.length) {
    const curr = queue.pop()!;
    flatRoutes.push(curr);

    if (curr.children?.length) {
      for (const child of curr.children) {
        queue.push(child);
      }
    }
  }

  return flatRoutes;
}
