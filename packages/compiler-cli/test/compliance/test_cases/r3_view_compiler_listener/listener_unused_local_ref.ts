import {Component} from '@angular/core';

@Component({
  template: `
    <input #foo>
    <button (click)="noop(); noop()"></button>
    {{foo.value}}
  `,
})
export class TestCmp {
  noop() {}
}
