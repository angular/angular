import {Component, Pipe, PipeTransform} from '@angular/core';

@Pipe({
  name: 'splitPair',
})
export class SplitPairPipe implements PipeTransform {
  transform(value: string): [string, string] {
    const [left, right] = value.split(':');
    return [left, right];
  }
}

@Component({
  template: `
    @let [left, right] = value | splitPair;
    {{left}}
    @if (true) {
      {{right}}
    }
  `,
  imports: [SplitPairPipe],
})
export class MyApp {
  value = 'a:b';
}
