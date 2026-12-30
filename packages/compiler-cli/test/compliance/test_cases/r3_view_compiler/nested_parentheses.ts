import {Component} from '@angular/core';

@Component({
  selector: 'my-app',
  template: `
    <div>{{ ((-num)) ** 2 }}</div>
    <div>{{ ((+num)) ** 2 }}</div>
    <div>{{ ((truthy && nullVal)) ?? 'a' }}</div>
    <div>{{ nullVal ?? ((falsy || 'b')) }}</div>
    <div>{{ ((truthy ? nullVal : 'x')) ?? 'c' }}</div>
    <div>{{ nullVal ?? ((falsy ? 'x' : 'y')) }}</div>
    <div>{{ ((nullVal ?? 'ok')) && 'd' }}</div>
    <div>{{ ((nullVal ?? falsy)) || 'e' }}</div>
    <div>{{ (() => ((() => 'f')).call(null))() }}</div>
    <div>{{ (() => ((() => falsy)) !== fallback)() }}</div>
    <div>{{ (() => (nullVal ?? ((() => 'h')))())() }}</div>
  `,
})
export class MyApp {
  num: any = 5;
  truthy: any = true;
  falsy: any = false;
  nullVal: any = null;
  fallback: any = () => false;
}
