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
  inject,
  input,
  InputSignal,
  output,
  Signal,
  OutputEmitterRef,
  signal,
  WritableSignal,
} from '@angular/core';
import {DirectivePosition} from '../../../../../../../protocol';

import {ElementPropertyResolver} from '../../property-resolver/element-property-resolver';
import {PropertyViewBodyComponent} from './property-view-body/property-view-body.component';
import {PropertyViewHeaderComponent} from './property-view-header/property-view-header.component';
import {FlatNode} from '../../../../shared/object-tree-explorer/object-tree-types';
import {DevtoolsSignalGraphNode} from '../../../../shared/signal-graph';
import {SignalTransitiveDepsEvent} from '../../signal-transitive-deps-pane/types';
import {
  DirectivePropertyResolver,
  DirectiveTreeData,
} from '../../property-resolver/directive-property-resolver';

@Component({
  selector: 'ng-property-view',
  templateUrl: './property-view.component.html',
  styleUrls: ['./property-view.component.scss'],
  imports: [PropertyViewHeaderComponent, PropertyViewBodyComponent],
})
export class PropertyViewComponent {
  readonly directive: InputSignal<{
    name: string;
  }> = input.required<{name: string}>();

  readonly inspect: OutputEmitterRef<{
    node: FlatNode;
    directivePosition: DirectivePosition;
  }> = output<{node: FlatNode; directivePosition: DirectivePosition}>();
  readonly viewSource: OutputEmitterRef<void> = output<void>();
  readonly showSignalGraph: OutputEmitterRef<DevtoolsSignalGraphNode> =
    output<DevtoolsSignalGraphNode>();
  readonly showSignalTransitiveDeps: OutputEmitterRef<SignalTransitiveDepsEvent> =
    output<SignalTransitiveDepsEvent>();

  readonly filterOpened: WritableSignal<boolean> = signal(false);

  handleLogInstance(): void {
    const controller = this.controller();
    if (!controller) {
      return;
    }
    controller.logValue();
  }

  private nestedProps = inject(ElementPropertyResolver);

  protected readonly controller: Signal<DirectivePropertyResolver | undefined> = computed(() =>
    this.nestedProps.getDirectiveController(this.directive().name),
  );

  protected readonly directiveInputControls: Signal<DirectiveTreeData | undefined> = computed(
    () => this.controller()?.directiveInputControls,
  );
  protected readonly directivePropControls: Signal<DirectiveTreeData | undefined> = computed(
    () => this.controller()?.directivePropControls,
  );
  protected readonly directiveOutputControls: Signal<DirectiveTreeData | undefined> = computed(
    () => this.controller()?.directiveOutputControls,
  );
  protected readonly directiveStateControls: Signal<DirectiveTreeData | undefined> = computed(
    () => this.controller()?.directiveStateControls,
  );
}
