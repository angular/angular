import {Component} from '@angular/core';

@Component({
  template: `
    <ng-template>
      {{a}}
      @let {a, b} = {a: 1, b: a};
    </ng-template>
  `,
})
export class MyApp {}
