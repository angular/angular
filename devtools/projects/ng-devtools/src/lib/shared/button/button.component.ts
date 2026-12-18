/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, input, InputSignal} from '@angular/core';

type ButtonType = 'primary' | 'secondary' | 'icon';
type ButtonSize = 'standard' | 'mid' | 'compact';

@Component({
  selector: 'button[ng-button]',
  template: '<ng-content/>',
  styleUrl: './button.component.scss',
  host: {
    class: 'ng-button',
    '[class.type-primary]': `btnType() === 'primary'`,
    '[class.type-secondary]': `btnType() === 'secondary'`,
    '[class.type-icon]': `btnType() === 'icon'`,
    '[class.size-compact]': `size() === 'compact'`,
    '[class.size-mid]': `size() === 'mid'`,
  },
})
export class ButtonComponent {
  readonly btnType: InputSignal<ButtonType> = input<ButtonType>('primary');
  readonly size: InputSignal<ButtonSize> = input<ButtonSize>('standard');
}
