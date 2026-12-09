/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, computed, input, output} from '@angular/core';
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
import {MatIcon} from '@angular/material/icon';
import {MatTooltip} from '@angular/material/tooltip';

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
    MatIcon,
    MatTooltip,
  ],
})
export class RouterTableVizComponent {
  protected readonly routes = input.required<Route[]>();
  protected readonly searchMatches = input.required<Route[]>();
  protected readonly isFilterActive = input.required<boolean>();
  protected readonly selectedRoute = input<Route | null>(null);
  protected readonly routeSelect = output<Route>();

  protected readonly displayedColumns = ['path', 'component', 'redirectTo'];
  protected readonly tableTrackBy = (_: number, item: Route) => item.id;

  protected readonly flatRoutes = computed<Route[]>(() => {
    if (this.isFilterActive()) {
      // Filter out the 'App Root' node.
      return this.searchMatches().filter((r) => r.id !== 'root');
    }
    const root = this.routes()[0];
    if (!root) {
      return [];
    }
    return flattenRoutes(root);
  });
}

/**
 * Flattens the provided route tree, but skips the
 * root synthetic 'App Root' node.
 */
function flattenRoutes(root: Route) {
  const flatRoutes: Route[] = [];
  const queue: Route[] = [root];

  while (queue.length) {
    const curr = queue.pop()!;
    if (curr !== root) {
      flatRoutes.push(curr);
    }

    if (curr.children?.length) {
      for (let i = curr.children.length - 1; i >= 0; i--) {
        queue.push(curr.children[i]);
      }
    }
  }

  return flatRoutes;
}
