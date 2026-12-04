// tslint:disable

import {Component, Input} from '@angular/core';

@Component({
  template: `
    <input [(ngModel)]="inputA" />
    <input [(ngModel)]="inputB.prop.prop" />
    <input (ngModelChange)="inputC = $event" />
    <input (ngModelChange)="inputD.prop = $event + inputF" />
    <input (ngModelChange)="inputG ??= $event" />
  `,
  host: {
    '(click)': 'inputE = true',
    '(focus)': 'inputH += 1',
  },
})
class TwoWayBinding {
  @Input() inputA = '';
  @Input() inputB = {prop: {prop: ''}};
  @Input() inputC = '';
  @Input() inputD = {prop: ''};
  @Input() inputE = false;
  @Input() inputF = '';
  @Input() inputG: string | null = null;
  @Input() inputH = 0;
}
