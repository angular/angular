// tslint:disable

import {Component, Input} from '@angular/core';

@Component({
  template: `
    <input [(ngModel)]="inputA" />
    <input [(ngModel)]="inputB.prop.prop" />
    <input (ngModelChange)="inputC = $event" />
    <input (ngModelChange)="inputD.prop = $event + inputF" />
    <input (ngModelChange)="inputG ??= $event" />
    <button (click)="inputI++; --inputJ.count"></button>
    <span>{{ -inputK }}</span>
  `,
  host: {
    '(click)': 'inputE = true',
    '(focus)': 'inputH += 1',
    '(blur)': 'inputL--',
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
  @Input() inputI = 0;
  @Input() inputJ = {count: 0};
  @Input() inputK = 0;
  @Input() inputL = 0;
}
