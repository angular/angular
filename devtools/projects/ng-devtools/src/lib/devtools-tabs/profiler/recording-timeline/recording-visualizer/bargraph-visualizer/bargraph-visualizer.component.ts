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
import {ElementProfile, ProfilerFrame} from '../../../../../../../../protocol';

import {BarGraphFormatter, BargraphNode} from '../../record-formatter/bargraph-formatter/index';

import {
  findElementContext,
  formatDirectiveProfile,
  getElementPrimaryDirectiveName,
} from '../profile-formatter/profile-formatter';
import {BarChartComponent} from './bar-chart/bar-chart.component';
import {ParentHierarchyItem, SelectedDirective, SelectedEntry} from '../recording-visualizer-types';

@Component({
  selector: 'ng-bargraph-visualizer',
  templateUrl: './bargraph-visualizer.component.html',
  styleUrls: ['./bargraph-visualizer.component.scss'],
  imports: [BarChartComponent],
})
export class BargraphVisualizerComponent {
  readonly nodeSelect: OutputEmitterRef<SelectedEntry> = output<SelectedEntry>();

  private readonly formatter = new BarGraphFormatter();
  frame: InputSignal<ProfilerFrame> = input.required<ProfilerFrame>();

  /** The `ElementProfile` that corresponds to a bar graph node to highlight. */
  highlighted: InputSignal<ElementProfile | null> = input<ElementProfile | null>(null);

  profileRecords: Signal<BargraphNode[]> = computed(() => this.formatter.formatFrame(this.frame()));

  formatEntryData(bargraphNode: BargraphNode): SelectedDirective[] {
    return formatDirectiveProfile(bargraphNode.directives ?? []);
  }

  selectNode(node: BargraphNode): void {
    const elements = this.frame().directives;
    const context = findElementContext(elements, node.original);
    const parentHierarchy: ParentHierarchyItem[] = [];
    for (const parent of node.parents) {
      const name = getElementPrimaryDirectiveName(parent);
      if (name !== null) {
        parentHierarchy.push({
          name,
          position: findElementContext(elements, parent)?.position,
        });
      }
    }

    this.nodeSelect.emit({
      entry: node,
      position: context?.position,
      parentHierarchy,
      selectedDirectives: this.formatEntryData(node),
    });
  }
}
