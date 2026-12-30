import {Component} from '@angular/core';
import {ErrorResetCmp} from './deferred_with_error_reset_dep';

@Component({
  imports: [ErrorResetCmp],
  template: `
    @defer {
      <error-reset-cmp />
    } @error (let again = $reset) {
      <button (click)="$reset()">Try again</button>
      <button (click)="again()">Again</button>
    }
  `,
})
export class MyApp {}
