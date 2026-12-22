/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, computed, inject, input, InputSignal, Signal} from '@angular/core';
import {DomSanitizer, SafeResourceUrl} from '@angular/platform-browser';

export type IconName = 'graph_downstream' | 'graph_upstream';

@Component({
  selector: 'ng-icon',
  template: `
    <svg class="svg">
      <use [attr.xlink:href]="href()"></use>
    </svg>
  `,
  styleUrl: './icon.component.scss',
})
export class IconComponent {
  name: InputSignal<IconName> = input.required<IconName>();
  private readonly sanitizer = inject(DomSanitizer);
  protected readonly href: Signal<SafeResourceUrl> = computed(() =>
    this.sanitizer.bypassSecurityTrustResourceUrl(`assets/sprite.svg#${this.name()}`),
  );
}
