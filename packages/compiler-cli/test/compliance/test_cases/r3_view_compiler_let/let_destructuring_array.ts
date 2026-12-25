import {Component} from '@angular/core';

@Component({
  template: `
    @let [first, , {nested: [second, , ]}] = items;
    {{first}} {{second}}
  `,
})
export class MyApp {
  items: any = [1, 2, {nested: [3, 4]}];
}
