/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  Component,
  computed,
  input,
  InputSignal,
  output,
  Signal,
  OutputEmitterRef,
} from '@angular/core';
import {NgTemplateOutlet} from '@angular/common';
import {MatIcon} from '@angular/material/icon';
import {MatTooltip} from '@angular/material/tooltip';

import {ButtonComponent} from '../../../shared/button/button.component';
import {ObjectTreeExplorerComponent} from '../../../shared/object-tree-explorer/object-tree-explorer.component';
import {buildRouteDataTree} from './route-data-serializer';
import {FlatNode} from '../../../shared/object-tree-explorer/object-tree-types';
import {Route} from '../../../../../../protocol';

export type RowType = 'text' | 'flag' | 'list';
export type ActionBtnType = 'none' | 'view-source' | 'navigate';

@Component({
  selector: '[ng-route-details-row]',
  templateUrl: './route-details-row.component.html',
  styleUrls: ['./route-details-row.component.scss'],
  imports: [NgTemplateOutlet, ButtonComponent, MatIcon, MatTooltip, ObjectTreeExplorerComponent],
  host: {
    'class': 'ng-dl-row',
  },
})
export class RouteDetailsRowComponent {
  readonly label: InputSignal<string> = input.required<string>();
  readonly data: InputSignal<Route> = input.required<Route>();
  readonly dataKey: InputSignal<string> = input.required<string>();
  readonly renderValueAsJson: InputSignal<boolean> = input(false);
  readonly type: InputSignal<RowType> = input<RowType>('text');
  readonly actionBtnType: InputSignal<ActionBtnType> = input<ActionBtnType>('none');
  readonly actionBtnTooltip: InputSignal<string> = input<string>('');
  readonly actionBtnDisabled: InputSignal<boolean> = input(false);

  readonly actionBtnClick: OutputEmitterRef<string> = output<string>();

  readonly rowValue: Signal<
    | string
    | boolean
    | string[]
    | Route[]
    | {
        [key: string]: any;
        [key: symbol]: any;
      }
    | {
        [key: string]: string;
      }
    | (string & {})
    | undefined
  > = computed(() => {
    return this.data()[this.dataKey() as keyof Route];
  });

  readonly dataArray: Signal<any[]> = computed(() => {
    const rowValue = this.rowValue();
    if (Array.isArray(rowValue)) {
      return rowValue;
    }
    return [];
  });

  // Representation data for object-tree-visualizer
  readonly treeData: Signal<FlatNode[]> = computed(() => {
    const rowValue = this.rowValue();
    if (rowValue && this.renderValueAsJson()) {
      // Wrap the data in an object in order to render it as: > {...}
      const value = typeof rowValue === 'object' ? {_root: rowValue} : rowValue;
      return buildRouteDataTree(value);
    }
    return [];
  });

  readonly treeDataChildrenAccessor = (node: FlatNode): FlatNode[] => node.prop.descriptor.value;
}
