/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import {Component} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {bootstrapApplication} from '@angular/platform-browser';

@Component({
  selector: 'app-template-forms',
  template: `
    <form novalidate>
      <div ngModelGroup="profileForm">
        <div>
          First Name:
          <input name="first" ngModel required />
        </div>
        <div>
          Last Name:
          <input name="last" ngModel />
        </div>
        <div>
          Subscribe:
          <input name="subscribed" type="checkbox" ngModel />
        </div>

        <div>Disabled: <input name="foo" ngModel disabled /></div>

        @for (city of addresses; track city; let i = $index) {
          <div>City <input [(ngModel)]="addresses[i].city" name="name" /></div>
        }

        <button (click)="addCity()">Add City</button>
      </div>
    </form>
  `,
  imports: [FormsModule],
})
class TemplateFormsComponent {
  name = {first: 'Nancy', last: 'Drew', subscribed: true};
  addresses = [{city: 'Toronto'}];
  constructor() {
    // We use this reference in our test
    (window as any).templateFormsComponent = this;
  }

  addCity() {
    this.addresses.push({city: ''});
  }
}

@Component({
  selector: 'app-root',
  template: ` <app-template-forms></app-template-forms> `,
  imports: [TemplateFormsComponent],
})
class RootComponent {}

function bootstrapApp() {
  return bootstrapApplication(RootComponent);
}

(window as any).bootstrapApp = bootstrapApp;
