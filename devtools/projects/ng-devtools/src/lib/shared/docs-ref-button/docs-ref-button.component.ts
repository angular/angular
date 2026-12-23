/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, computed, input, Signal, InputSignal} from '@angular/core';
import {MatIcon} from '@angular/material/icon';
import {MatTooltip} from '@angular/material/tooltip';

type Docs =
  | 'view-encapsulation'
  | 'change-detection'
  | 'dependency-injection'
  | 'injector-hierarchies'
  | 'hydration'
  | 'NG0500'
  | 'NG0501'
  | 'NG0502';

const URLS: {[key in Docs]: string} = {
  'change-detection': 'https://angular.dev/api/core/ChangeDetectionStrategy',
  'view-encapsulation': 'https://angular.dev/api/core/ViewEncapsulation',
  'dependency-injection': 'https://angular.dev/guide/di',
  'injector-hierarchies':
    'https://angular.dev/guide/di/hierarchical-dependency-injection#types-of-injector-hierarchies',
  'hydration': 'https://angular.dev/guide/hydration',
  'NG0500': 'https://angular.dev/errors/NG0500',
  'NG0501': 'https://angular.dev/errors/NG0501',
  'NG0502': 'https://angular.dev/errors/NG0502',
};

@Component({
  selector: 'ng-docs-ref-button',
  templateUrl: './docs-ref-button.component.html',
  styleUrl: './docs-ref-button.component.scss',
  imports: [MatIcon, MatTooltip],
})
export class DocsRefButtonComponent {
  protected readonly docs: InputSignal<Docs> = input.required<Docs>();
  protected readonly url: Signal<string> = computed(() => URLS[this.docs()]);
}
