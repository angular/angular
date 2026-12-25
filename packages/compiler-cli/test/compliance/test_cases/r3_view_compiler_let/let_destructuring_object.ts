import {Component} from '@angular/core';

@Component({
  template: `
    @let {a, b: renamed, 'str-key': strVal, 0: zeroVal} = data;
    {{a}} {{renamed}} {{strVal}} {{zeroVal}}
  `,
})
export class MyApp {
  data = {a: 1, b: 'two', 'str-key': true, 0: 'zero'};
}
