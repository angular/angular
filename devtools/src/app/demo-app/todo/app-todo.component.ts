/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  afterRenderEffect,
  AfterRenderRef,
  Component,
  inject,
  Injectable,
  Signal,
  signal,
  viewChild,
  WritableSignal,
} from '@angular/core';
import {MatDialog} from '@angular/material/dialog';

import {DialogComponent} from './dialog.component';
import {Router, RouterOutlet} from '@angular/router';
import {AllowGuardService} from './app.module';

@Injectable()
export class MyServiceA {}

@Component({
  selector: 'app-todo-demo',
  templateUrl: './app-todo.component.html',
  styleUrls: ['./app-todo.component.scss'],
  viewProviders: [MyServiceA],
  standalone: false,
})
export class AppTodoComponent {
  name!: string;
  animal!: string;

  viewChildWillThrowAnError: Signal<unknown> = viewChild.required('thisSignalWillThrowAnError');
  routerOutlet: Signal<RouterOutlet | undefined> = viewChild(RouterOutlet);
  readonly dialog: MatDialog = inject(MatDialog);
  readonly router: Router = inject(Router);
  readonly allowGuardService: AllowGuardService = inject(AllowGuardService);

  /** Only for Signal graph purposes */

  counter: WritableSignal<number> = signal(0);

  // Expose the signal from the service directly
  readonly allowGuard: WritableSignal<boolean> = this.allowGuardService.allowGuard;

  toggleAllowGuard(): void {
    this.allowGuardService.toggle();
    const currentUrl = this.router.url;
    this.router.navigateByUrl(currentUrl, {onSameUrlNavigation: 'reload'});
  }

  // tslint:disable-next-line:require-internal-with-underscore
  _: AfterRenderRef = afterRenderEffect({
    earlyRead: () => {
      return this.counter();
    },
    write: (value) => {
      this.routerOutlet(); // another producer for this phase
      if (value() === 1) {
        this.counter.set(0);
      }
    },
  });

  /* end  */

  openDialog(): void {
    const dialogRef = this.dialog.open(DialogComponent, {
      width: '250px',
      data: {name: this.name, animal: this.animal},
    });

    dialogRef.afterClosed().subscribe((result) => {
      // tslint:disable-next-line:no-console
      console.log('The dialog was closed');

      this.animal = result;
    });
  }
}
