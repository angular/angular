import {Component} from '@angular/core';

@Component({
  template: `
    @let {localOnly, inChild, inListener} = data;
    {{localOnly}}
    @if (true) {
      {{inChild}}
    }
    <button (click)="onClick(inListener)"></button>
  `,
})
export class MyApp {
  data = {localOnly: 1, inChild: 2, inListener: 3};
  onClick(value: number) {}
}
