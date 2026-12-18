/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  Component,
  input,
  output,
  signal,
  inject,
  WritableSignal,
  OutputEmitterRef,
  InputSignal,
} from '@angular/core';
import {MatExpansionModule} from '@angular/material/expansion';
import {MatIcon} from '@angular/material/icon';

import {IndexedNode} from '../../directive-forest/index-forest';
import {ComponentMetadataComponent} from './component-metadata/component-metadata.component';
import {ButtonComponent} from '../../../../shared/button/button.component';
import {SUPPORTED_APIS} from '../../../../application-providers/supported_apis';

@Component({
  templateUrl: './property-pane-header.component.html',
  selector: 'ng-property-pane-header',
  styleUrls: ['./property-pane-header.component.scss'],
  imports: [MatExpansionModule, MatIcon, ComponentMetadataComponent, ButtonComponent],
})
export class PropertyPaneHeaderComponent {
  private readonly supportedApis = inject(SUPPORTED_APIS);

  protected readonly currentSelectedElement: InputSignal<IndexedNode> =
    input.required<IndexedNode>();
  protected readonly showSignalGraph: OutputEmitterRef<void> = output<void>();

  protected readonly expanded: WritableSignal<boolean> = signal(false);

  protected readonly signalGraphEnabled = (): boolean => this.supportedApis().signals;
}
