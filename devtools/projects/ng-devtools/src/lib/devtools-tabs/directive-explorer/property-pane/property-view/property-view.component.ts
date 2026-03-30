/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, computed, inject, input, output, signal} from '@angular/core';
import {DirectivePosition} from '../../../../../../../protocol';

import {ElementPropertyResolver} from '../../property-resolver/element-property-resolver';
import {PropertyViewBodyComponent} from './property-view-body/property-view-body.component';
import {PropertyViewHeaderComponent} from './property-view-header/property-view-header.component';
import {FlatNode} from '../../../../shared/object-tree-explorer/object-tree-types';
import {DevtoolsSignalGraphNode} from '../../../../shared/signal-graph';
import {SignalTransitiveDepsEvent} from '../../signal-transitive-deps-pane/types';

@Component({
  selector: 'ng-property-view',
  templateUrl: './property-view.component.html',
  styleUrls: ['./property-view.component.scss'],
  imports: [PropertyViewHeaderComponent, PropertyViewBodyComponent],
})
export class PropertyViewComponent {
  readonly directive = input.required<{name: string}>();

  readonly inspect = output<{node: FlatNode; directivePosition: DirectivePosition}>();
  readonly viewSource = output<void>();
  readonly showSignalGraph = output<DevtoolsSignalGraphNode>();
  readonly showSignalTransitiveDeps = output<SignalTransitiveDepsEvent>();

  readonly filterOpened = signal(false);

  handleLogInstance(): void {
    const controller = this.controller();
    if (!controller) {
      return;
    }
    controller.logValue();
  }

  private nestedProps = inject(ElementPropertyResolver);

  protected readonly controller = computed(() =>
    this.nestedProps.getDirectiveController(this.directive().name),
  );

  protected readonly directiveInputControls = computed(
    () => this.controller()?.directiveInputControls,
  );
  protected readonly directivePropControls = computed(
    () => this.controller()?.directivePropControls,
  );
  protected readonly directiveOutputControls = computed(
    () => this.controller()?.directiveOutputControls,
  );
  protected readonly directiveStateControls = computed(
    () => this.controller()?.directiveStateControls,
  );
}
