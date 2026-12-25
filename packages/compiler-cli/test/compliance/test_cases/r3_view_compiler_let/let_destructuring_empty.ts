import {Component} from '@angular/core';

@Component({
  template: `
    @let {} = getObj();
    @let [] = getArr();
  `,
})
export class MyApp {
  getObj() {
    return {};
  }
  getArr() {
    return [];
  }
}
