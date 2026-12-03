/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  Component,
  DestroyRef,
  Directive,
  DOCUMENT,
  ElementRef,
  EnvironmentInjector,
  ErrorHandler,
  Injector,
  Input,
  OnDestroy,
  Output,
  TemplateRef,
  ViewChild,
  ViewContainerRef,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import {takeUntilDestroyed, toSignal} from '@angular/core/rxjs-interop';
import {DeferBlockBehavior, DeferBlockState, TestBed} from '@angular/core/testing';
import {waitFor} from '@angular/private/testing';
import {Observable, Subject} from 'rxjs';
import {ErrorBoundaryWrappedError, ErrorDetails} from '../../src/error_handler';
import {getTrackedLViews} from '../../src/render3/interfaces/lview_tracking';
import {getLView} from '../../src/render3/state';

describe('Error Boundary Runtime Interception', () => {
  it('should intercept errors using createComponent onError', async () => {
    let interceptedError: any;

    @Component({
      template: '{{ throwError() }}',
    })
    class ThrowingComponent {
      throwError() {
        throw new Error('Component Error');
      }
    }

    @Component({
      template: '<ng-container #vc></ng-container>',
    })
    class Host {
      @ViewChild('vc', {read: ViewContainerRef, static: true}) vc!: ViewContainerRef;
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    const envInjector = TestBed.inject(EnvironmentInjector);

    fixture.componentInstance.vc.createComponent(ThrowingComponent, {
      environmentInjector: envInjector,
      onError: (e: any) => {
        interceptedError = e;
      },
    });

    // `createComponent` doesn't run CD by default, we need to call `detectChanges` on the Host.
    expect(() => fixture.detectChanges()).not.toThrow();

    expect(interceptedError).toBeInstanceOf(Error);
    expect(interceptedError!.message).toBe('Component Error');
  });

  it('should intercept errors using createEmbeddedView onError', async () => {
    let interceptedError: Error | null = null;

    @Component({
      template: `
        <ng-template #tpl>{{ throwError() }}</ng-template>
        <ng-container #vc></ng-container>
      `,
    })
    class Host {
      @ViewChild('tpl', {static: true}) tpl!: TemplateRef<any>;
      @ViewChild('vc', {read: ViewContainerRef, static: true}) vc!: ViewContainerRef;

      throwError() {
        throw new Error('Template Error');
      }
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    fixture.componentInstance.vc.createEmbeddedView(
      fixture.componentInstance.tpl,
      {},
      {
        onError: (e: Error) => {
          interceptedError = e;
        },
      },
    );

    expect(() => fixture.detectChanges()).not.toThrow();
    expect(interceptedError).toBeDefined();
    expect(interceptedError).toBeInstanceOf(Error);
    expect(interceptedError!.message).toBe('Template Error');
  });

  it('should intercept errors thrown during component creation (e.g. ngOnInit)', async () => {
    let interceptedError: Error | null = null;

    @Component({
      template: '...',
    })
    class ThrowingInitComponent {
      ngOnInit() {
        throw new Error('Init Error');
      }
    }

    @Component({
      template: '<ng-container #vc></ng-container>',
    })
    class Host {
      @ViewChild('vc', {read: ViewContainerRef, static: true}) vc!: ViewContainerRef;
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    const envInjector = TestBed.inject(EnvironmentInjector);

    fixture.componentInstance.vc.createComponent(ThrowingInitComponent, {
      environmentInjector: envInjector,
      onError: (e: Error) => {
        interceptedError = e;
      },
    });

    expect(() => fixture.detectChanges()).not.toThrow();

    expect(interceptedError).toBeDefined();
    expect(interceptedError).toBeInstanceOf(Error);
    expect(interceptedError!.message).toBe('Init Error');
  });

  it('should NOT intercept errors thrown during component constructor via createComponent', async () => {
    let interceptedError: Error | null = null;

    @Component({
      template: '...',
    })
    class ThrowingConstructorComponent {
      constructor() {
        throw new Error('Constructor Error');
      }
    }

    @Component({
      template: '<ng-container #vc></ng-container>',
    })
    class Host {
      @ViewChild('vc', {read: ViewContainerRef, static: true}) vc!: ViewContainerRef;
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    const envInjector = TestBed.inject(EnvironmentInjector);

    expect(() => {
      fixture.componentInstance.vc.createComponent(ThrowingConstructorComponent, {
        environmentInjector: envInjector,
        onError: (e: Error) => {
          interceptedError = e;
        },
      });
    }).toThrowError('Constructor Error');

    expect(interceptedError).toBeNull();
  });

  it('should propagate errors thrown by an onError handler up the tree', async () => {
    let topError: Error | null = null;

    @Component({
      template: '<ng-container #vc></ng-container>',
    })
    class MiddleComponent {
      @ViewChild('vc', {read: ViewContainerRef, static: true}) vc!: ViewContainerRef;
    }

    @Component({
      template: '...',
    })
    class ThrowChild {
      ngOnInit() {
        throw new Error('Initial Error');
      }
    }

    @Component({
      template: '<ng-container #vc></ng-container>',
    })
    class Host {
      @ViewChild('vc', {read: ViewContainerRef, static: true}) vc!: ViewContainerRef;
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    const middleRef = fixture.componentInstance.vc.createComponent(MiddleComponent, {
      onError: (e: Error) => {
        topError = e;
      },
    });
    await fixture.whenStable();

    middleRef.instance.vc.createComponent(ThrowChild, {
      onError: (e: Error) => {
        throw new Error('Secondary Error');
      },
    });

    expect(() => fixture.detectChanges()).not.toThrow();

    expect(topError).toBeDefined();
    expect(topError).toBeInstanceOf(Error);
    expect(topError!.message).toBe('Secondary Error');
  });

  it('should wrap non-Error exceptions in ErrorBoundaryWrappedError when used programmatically via createComponent', async () => {
    let capturedError: Error | null = null;

    @Component({
      template: '{{ throwError() }}',
    })
    class ThrowingStringComponent {
      throwError() {
        throw 'This is a string error';
      }
    }

    @Component({
      template: '<ng-container #vc></ng-container>',
    })
    class Host {
      @ViewChild('vc', {read: ViewContainerRef, static: true}) vc!: ViewContainerRef;
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    fixture.componentInstance.vc.createComponent(ThrowingStringComponent, {
      onError: (e: Error) => {
        capturedError = e;
      },
    });

    expect(() => fixture.detectChanges()).not.toThrow();

    expect(capturedError).toBeInstanceOf(ErrorBoundaryWrappedError);
    expect(capturedError!.message).toContain(
      "Error boundary caught an error that's not an Error instance: This is a string error",
    );
  });

  it('should populate ErrorDetails correctly when caught by programmatic onError', async () => {
    let capturedDetails: any;

    @Component({
      template: '{{ throwError() }}',
    })
    class ThrowingComponent {
      throwError() {
        throw new Error('Test Error');
      }
    }

    @Component({
      template: '<ng-container #vc></ng-container>',
    })
    class Host {
      @ViewChild('vc', {read: ViewContainerRef, static: true}) vc!: ViewContainerRef;
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    const onErrorHandler = (e: Error, details: any) => {
      capturedDetails = details;
    };

    fixture.componentInstance.vc.createComponent(ThrowingComponent, {
      onError: onErrorHandler,
    });

    expect(() => fixture.detectChanges()).not.toThrow();

    expect(capturedDetails).toBeDefined();
    expect(capturedDetails.declarationInstance).toBeInstanceOf(ThrowingComponent);
    expect(capturedDetails.declarationType).toBe(ThrowingComponent);
    expect(capturedDetails.caughtBy).toBe(onErrorHandler);
    expect(capturedDetails.boundary).toBeUndefined();
  });

  it('should catch errors from lazily loaded components', async () => {
    @Component({
      selector: 'child-cmp-defer',
      template: '<div>Child</div>',
    })
    class ChildCmpDefer {
      ngOnInit() {
        throw new Error('Child Error');
      }
    }

    @Component({
      template: `
        @defer (when isVisible) {
          @boundary {
            <child-cmp-defer></child-cmp-defer>
          } @error (let err) {
            <div id="fallback">Fallback: {{ err.message }}</div>
          }
        } @loading {
          <div id="loading">Loading...</div>
        }
      `,
      imports: [ChildCmpDefer],
    })
    class AppDeferTest {
      isVisible = signal(false);
    }

    TestBed.configureTestingModule({deferBlockBehavior: DeferBlockBehavior.Manual});
    const fixture = TestBed.createComponent(AppDeferTest);
    await fixture.whenStable();

    fixture.componentInstance.isVisible.set(true);
    await fixture.whenStable();

    const deferBlocks = await fixture.getDeferBlocks();
    await deferBlocks[0].render(DeferBlockState.Complete);

    expect(fixture.nativeElement.textContent).toContain('Fallback: Child Error');
  });

  it('does not support catching errors from projected content', () => {
    @Component({
      selector: 'throws-error',
      template: '<div>Throws</div>',
    })
    class ThrowsError {
      ngOnInit() {
        throw new Error('Projected Error');
      }
    }

    @Component({
      selector: 'wrapper',
      template: `
        @boundary {
          <ng-content></ng-content>
        } @error {
          <div id="fallback">Fallback</div>
        }
      `,
    })
    class Wrapper {}

    @Component({
      selector: 'app',
      template: `
        <wrapper>
          <throws-error></throws-error>
        </wrapper>
      `,
      imports: [Wrapper, ThrowsError],
    })
    class App {}

    const fixture = TestBed.createComponent(App);
    expect(() => fixture.detectChanges()).toThrow();
  });

  it('should catch errors from projected content when the boundary wraps the receiving component', async () => {
    @Component({
      selector: 'throws-error',
      template: '<div>Throws</div>',
    })
    class ThrowsError {
      ngOnInit() {
        throw new Error('Projected Error');
      }
    }

    @Component({
      selector: 'wrapper',
      template: '<ng-content />',
    })
    class Wrapper {}

    @Component({
      template: `
        @boundary {
          <wrapper>
            <throws-error />
          </wrapper>
        } @error {
          <p>Fallback: {{ $error.message }}</p>
        }
      `,
      imports: [Wrapper, ThrowsError],
    })
    class App {}

    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Fallback: Projected Error');
    expect(fixture.nativeElement.querySelectorAll('wrapper').length).toBe(0);
  });

  it('should support nested boundaries and fallback cascading', async () => {
    @Component({
      selector: 'nested-throwing-cmp',
      template: '{{ throwError() }}',
    })
    class NestedThrowingComponent {
      throwError() {
        throw new Error('Test Error');
      }
    }

    @Component({
      template: `
        @boundary {
          @boundary {
            @if (show()) {
              <nested-throwing-cmp />
            }
          } @error {
            Inner Fallback
            {{ maybeThrow() }}
          }
        } @error {
          Outer Fallback
        }
      `,
      imports: [NestedThrowingComponent],
    })
    class Host {
      show = signal(false);
      shouldInnerThrow = signal(false);
      maybeThrow() {
        if (this.shouldInnerThrow()) {
          throw new Error('Inner Fallback Error');
        }
        return '';
      }
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    // Trigger the inner component to throw
    fixture.componentInstance.show.set(true);
    await fixture.whenStable();

    // Inner boundary catches it
    expect(fixture.nativeElement.textContent).toContain('Inner Fallback');
    expect(fixture.nativeElement.textContent).not.toContain('Outer Fallback');

    // Now cause the inner boundary's error block to throw
    fixture.componentInstance.shouldInnerThrow.set(true);
    // Triggering CD will evaluate maybeThrow() in the inner error block and throw
    await fixture.whenStable();
    // Outer boundary should catch the error from the inner boundary's error block
    expect(fixture.nativeElement.textContent).toContain('Outer Fallback');
    expect(fixture.nativeElement.textContent).not.toContain('Inner Fallback');
  });

  it('should catch errors from dynamically inserted components (ViewContainerRef)', async () => {
    @Component({
      template: '{{ throwError() }}',
    })
    class DynamicThrowComponent {
      throwError() {
        throw new Error('Dynamic Error');
      }
    }

    @Component({
      template: `
        @boundary {
          <ng-container #vcr></ng-container>
        } @error {
          Fallback
        }
      `,
      imports: [DynamicThrowComponent],
    })
    class VcrHost {
      @ViewChild('vcr', {read: ViewContainerRef}) vcr!: ViewContainerRef;
    }

    const fixture = TestBed.createComponent(VcrHost);
    await fixture.whenStable();

    // Inject the dynamic component which will throw during its update phase
    fixture.componentInstance.vcr.createComponent(DynamicThrowComponent);
    // Since vcr.createComponent synchronously renders the new component, if it throws during
    // initialization or initial template evaluation, it should be caught.
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Fallback');
  });

  it('should catch errors thrown during @for loop evaluation', async () => {
    @Component({
      template: `
        @boundary {
          <ul>
            @for (item of items(); track trackFn(item)) {
              <li>{{ item }}</li>
            }
          </ul>
        } @error {
          Fallback
        }
      `,
    })
    class ForHost {
      items = signal([1]);

      trackFn(item: number) {
        if (item === 2) {
          throw new Error('Track Error');
        }
        return item;
      }
    }

    const fixture = TestBed.createComponent(ForHost);
    await fixture.whenStable();

    // initially passes
    expect(fixture.nativeElement.textContent).toContain('1');

    // trigger the error in the track function
    fixture.componentInstance.items.set([1, 2, 3]);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Fallback');
  });
});

describe('@boundary runtime instructions (JIT)', () => {
  @Component({
    selector: 'throwing-ctor',
    template: '',
  })
  class ThrowingCtor {
    constructor() {
      throw new Error('Ctor Error');
    }
  }

  @Component({
    selector: 'throwing-hook',
    template: '',
  })
  class ThrowingHook {
    @Input() shouldThrow = false;
    ngOnChanges() {
      if (this.shouldThrow) {
        throw new Error('Hook Error');
      }
    }
  }

  it('should intercept errors thrown during component constructor', async () => {
    @Component({
      template: `
        @boundary {
          <throwing-ctor></throwing-ctor>
          Main Content
        } @error (let err) {
          Error: {{ err.message }}
        }
      `,
      imports: [ThrowingCtor],
    })
    class Host {}

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Error: Ctor Error');
    expect(fixture.nativeElement.textContent).not.toContain('Main Content');
  });

  it('should intercept errors during the update phase (lifecycle hook)', async () => {
    @Component({
      template: `
        @boundary {
          <throwing-hook [shouldThrow]="triggerError()"></throwing-hook>
          Main Content
        } @error (let err) {
          Error: {{ err.message }}
        }
      `,
      imports: [ThrowingHook],
    })
    class Host {
      triggerError = signal(false);
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Main Content');

    fixture.componentInstance.triggerError.set(true);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Error: Hook Error');
  });

  it('should intercept errors during the update phase (template binding)', async () => {
    @Component({
      template: `
        @boundary {
          {{ throwInBinding() }}
          Main Content
        } @error (let err) {
          Error: {{ err.message }}
        }
      `,
    })
    class Host {
      doThrow = signal(false);
      throwInBinding() {
        if (this.doThrow()) {
          throw new Error('Binding Error');
        }
        return '';
      }
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Main Content');

    fixture.componentInstance.doThrow.set(true);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Error: Binding Error');
  });

  it('should intercept errors from child view created during update', async () => {
    @Component({
      template: `
        @boundary {
          @if (showChild()) {
            <throwing-ctor></throwing-ctor>
          }
          Main Content
        } @error (let err) {
          Error: {{ err.message }}
        }
      `,
      imports: [ThrowingCtor],
    })
    class Host {
      showChild = signal(false);
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Main Content');

    fixture.componentInstance.showChild.set(true);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Error: Ctor Error');
  });

  it('should not intercept errors originating from the error block', async () => {
    let topError!: Error;
    const CustomErrorHandler = {
      handleError(error: Error) {
        topError = error;
      },
    };

    @Component({
      template: `
        @boundary {
          {{ throwInBinding() }}
        } @error (let err) {
          {{ throwInErrorBlock() }}
        }
      `,
    })
    class Host {
      doThrow = signal(false);
      throwInBinding() {
        if (this.doThrow()) {
          throw new Error('Primary Error');
        }
        return '';
      }
      throwInErrorBlock() {
        throw new Error('Secondary Error');
      }
    }

    TestBed.configureTestingModule({
      providers: [{provide: ErrorHandler, useValue: CustomErrorHandler}],
      rethrowApplicationErrors: false,
    });

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    fixture.componentInstance.doThrow.set(true);
    await fixture.whenStable();

    expect(topError).toBeDefined();
    expect(topError.message).toBe('Secondary Error');
  });

  it('should support reset() mechanics in @error block', async () => {
    let resetFn: (() => void) | undefined;

    @Component({
      template: `
        @boundary {
          @if (doThrow()) {
            {{ throwError() }}
          } @else {
            Main Content
          }
        } @error (let err, r = $reset) {
          Error Content
          {{ captureReset(r) }}
        }
      `,
    })
    class TestComponent {
      doThrow = signal(true);

      throwError() {
        throw new Error('Original Error');
      }

      captureReset(r: () => void) {
        resetFn = r;
        return '';
      }
    }

    const fixture = TestBed.createComponent(TestComponent);
    await fixture.whenStable();

    // Initially it should be in error state
    expect(fixture.nativeElement.textContent).toContain('Error Content');
    expect(resetFn).toBeDefined();

    // Now we "fix" the state that caused the error
    fixture.componentInstance.doThrow.set(false);

    // And call reset (which is tearable)
    resetFn!();

    // Wait for change detection triggered by markViewForRefresh
    await fixture.whenStable();

    // Now it should be in primary state
    expect(fixture.nativeElement.textContent).toContain('Main Content');
  });

  it('should support full aliasing in @error block via compiler', async () => {
    @Component({
      template: `
        @boundary {
          @if (doThrow()) {
            {{ throwError() }}
          } @else {
            Main Content
          }
        } @error (let err, r = $reset) {
          Error: {{ err.message }}
          <button (click)="r()">Reset</button>
        }
      `,
    })
    class Host {
      doThrow = signal(true);
      throwError() {
        throw new Error('Binding Error');
      }
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Error: Binding Error');

    // Fix state
    fixture.componentInstance.doThrow.set(false);

    // Click reset button
    const button = fixture.nativeElement.querySelector('button');
    button.click();

    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Main Content');
  });

  it('should support calling referencing $reset', async () => {
    @Component({
      template: `
        @boundary {
          {{ throwError() }}
        } @error (let err) {
          Error: {{ err.message }}
          <button (click)="$reset()">Reset</button>
        }
      `,
    })
    class Host {
      doThrow = signal(true);
      throwError() {
        if (this.doThrow()) {
          throw new Error('Binding Error');
        }
        return 'Main Content';
      }
    }

    TestBed.configureTestingModule({rethrowApplicationErrors: false});

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Error: Binding Error');

    // Fix state
    fixture.componentInstance.doThrow.set(false);

    // Click reset button
    const button = fixture.nativeElement.querySelector('button');
    button.click();

    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Main Content');
  });

  it('should support referencing $error directly', async () => {
    @Component({
      template: `
        @boundary {
          @if (doThrow()) {
            {{ throwError() }}
          } @else {
            Main Content
          }
        } @error {
          Error: {{ $error.message }}
        }
      `,
    })
    class Host {
      doThrow = signal(true);
      throwError() {
        throw new Error('Binding Error');
      }
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Error: Binding Error');
  });

  it('should support tearing $reset and calling it asynchronously', async () => {
    @Component({
      template: `
        @boundary {
          @if (doThrow()) {
            {{ throwError() }}
          } @else {
            Main Content
          }
        } @error (let err, r = $reset) {
          Error: {{ err.message }}
          <button (click)="handleReset(r)">Reset Later</button>
        }
      `,
    })
    class Host {
      doThrow = signal(true);
      throwError() {
        throw new Error('Binding Error');
      }
      handleReset(resetFn: Function) {
        setTimeout(() => resetFn(), 0);
      }
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Error: Binding Error');

    // Fix state
    fixture.componentInstance.doThrow.set(false);

    // Click reset button
    const button = fixture.nativeElement.querySelector('button');
    button.click();

    // Wait for setTimeout
    await new Promise((resolve) => setTimeout(resolve, 10));
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Main Content');
  });

  it('should support multiple @error blocks with when conditions', async () => {
    class ChartError extends Error {
      constructor(message: string) {
        super(message);
        this.name = 'ChartError';
      }
    }

    @Component({
      template: `
        @boundary {
          @if (doThrow()) {
            {{ throwError() }}
          } @else {
            Main Content
          }
        } @error (let err; r = $reset; when isChartError(err)) {
          Chart Error: {{ err.message }}
          <button id="reset-chart" (click)="r()">Reset</button>
        } @error (let error; r = $reset) {
          Generic Error: {{ error.message }}
          <button id="reset-generic" (click)="r()">Reset</button>
        }
      `,
    })
    class Host {
      doThrow = signal(true);
      errorToThrow: Error = new ChartError('Chart Failed');

      throwError() {
        throw this.errorToThrow;
      }

      isChartError(e: any) {
        return e instanceof ChartError;
      }
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Chart Error: Chart Failed');

    // Click reset button to clear error and reset state to allow throwing again
    const button = fixture.nativeElement.querySelector('#reset-chart');
    button.click();

    fixture.componentInstance.doThrow.set(false);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Main Content');

    // Change error type and throw again
    fixture.componentInstance.errorToThrow = new Error('Generic Failed');
    fixture.componentInstance.doThrow.set(true);

    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Generic Error: Generic Failed');
  });

  it('should fall through and rethrow if no @error block matches', async () => {
    class ChartError extends Error {
      constructor(message: string) {
        super(message);
        this.name = 'ChartError';
      }
    }

    @Component({
      template: `
        @boundary {
          @if (doThrow()) {
            {{ throwError() }}
          }
        } @error (let err; when isChartError(err)) {
          Chart Error: {{ err.message }}
        }
      `,
    })
    class Host {
      doThrow = signal(true);
      errorToThrow: Error = new Error('Generic Failed');

      throwError() {
        throw this.errorToThrow;
      }

      isChartError(e: Error) {
        return e instanceof ChartError;
      }
    }

    const fixture = TestBed.createComponent(Host);
    expect(() => fixture.detectChanges()).toThrowError(/Unhandled error in @boundary fell through/);
  });

  it('should intercept errors thrown inside an effect', async () => {
    @Component({
      selector: 'throwing-effect',
      template: '',
    })
    class ThrowingEffect {
      constructor() {
        effect(() => {
          throw new Error('Effect Error');
        });
      }
    }

    @Component({
      template: `
        @boundary {
          <throwing-effect />
          Main Content
        } @error (let err) {
          Error: {{ err.message }}
        }
      `,
      imports: [ThrowingEffect],
    })
    class Host {}

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Error: Effect Error');
  });

  it('should intercept errors thrown inside an effect on a subsequent targeted update when no template is dirty', async () => {
    const shouldThrow = signal(false);

    @Component({
      selector: 'throwing-effect',
      template: '',
    })
    class ThrowingEffect {
      constructor() {
        effect(() => {
          if (shouldThrow()) {
            throw new Error('Targeted Effect Error');
          }
        });
      }
    }

    @Component({
      template: `
        @boundary {
          <throwing-effect />
          Main Content
        } @error (let err) {
          Error: {{ err.message }}
        }
      `,
      imports: [ThrowingEffect],
    })
    class Host {}

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Main Content');

    shouldThrow.set(true);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Error: Targeted Effect Error');
    expect(fixture.nativeElement.textContent).not.toContain('Main Content');
  });

  it('should invoke onError outside of a reactive context', async () => {
    let interceptedError: Error | undefined;

    @Component({
      template: '{{ throwError() }}',
    })
    class ThrowingComponent {
      throwError() {
        throw new Error('Template Error');
      }
    }

    @Component({
      template: '<ng-container #vc></ng-container>',
    })
    class Host {
      @ViewChild('vc', {read: ViewContainerRef, static: true}) vc!: ViewContainerRef;
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    const ref = fixture.componentInstance.vc.createComponent(ThrowingComponent, {
      onError: (e: Error) => {
        interceptedError = e;
        // Creating an effect inside onError should not throw NG0602.
        const effectRef = effect(() => {}, {injector: fixture.componentRef.injector});
        effectRef.destroy();
      },
    });
    expect(ref).toBeDefined();

    await fixture.whenStable();
    expect(interceptedError?.message).toBe('Template Error');
  });

  it('should continue traversing healthy dirty children when a view effect error is caught by onError', async () => {
    const shouldThrow = signal(false);
    const childText = signal('initial');
    let interceptedError: Error | undefined;

    @Component({
      selector: 'healthy-child',
      template: '{{ text() }}',
    })
    class HealthyChild {
      text = childText;
    }

    @Component({
      imports: [HealthyChild],
      template: '<healthy-child />',
    })
    class ParentWithEffect {
      constructor() {
        effect(() => {
          if (shouldThrow()) {
            throw new Error('Parent Effect Error');
          }
        });
      }
    }

    @Component({
      template: '<ng-container #vc></ng-container>',
    })
    class Host {
      @ViewChild('vc', {read: ViewContainerRef, static: true}) vc!: ViewContainerRef;
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    fixture.componentInstance.vc.createComponent(ParentWithEffect, {
      onError: (e: Error) => {
        interceptedError = e;
      },
    });
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toBe('initial');

    shouldThrow.set(true);
    childText.set('updated');
    await fixture.whenStable();

    expect(interceptedError?.message).toBe('Parent Effect Error');
    expect(fixture.nativeElement.textContent).toBe('updated');
  });

  it('should populate ErrorDetails correctly when caught by @boundary and handled by ErrorHandler.onViewError', async () => {
    let capturedDetails!: ErrorDetails;
    let capturedError: Error;

    const CustomErrorHandler = {
      handleError: () => {},
      onViewError: (e: Error, details: ErrorDetails) => {
        capturedError = e;
        capturedDetails = details;
      },
    };

    @Component({
      selector: 'throwing-cmp',
      template: '{{ throwError() }}',
    })
    class Throwing {
      throwError() {
        throw new Error('Test Error');
      }
    }

    @Component({
      template: `
        @boundary {
          <throwing-cmp />
        } @error {
          <p>Fallback</p>
        }
      `,
      imports: [Throwing],
    })
    class Host {}

    TestBed.configureTestingModule({
      providers: [{provide: ErrorHandler, useValue: CustomErrorHandler}],
    });

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    expect(capturedDetails).toBeDefined();
    expect(capturedDetails.declarationInstance).toBeInstanceOf(Throwing);
    expect(capturedDetails.declarationType).toBe(Throwing);
    expect(capturedDetails.boundary).toBeDefined();
    expect(capturedDetails.boundary!.type).toBe(Host);
    expect(typeof capturedDetails.boundary!.reset).toBe('function');
  });

  it('should allow signal writes in ErrorHandler and view queries when a view inside @boundary throws', async () => {
    const errors = signal<unknown[]>([]);

    class SignalWritingErrorHandler implements ErrorHandler {
      handleError(error: unknown) {
        errors.update((list) => [...list, error]);
      }
    }

    @Component({
      selector: 'app-throws',
      template: '{{ boom() }}',
    })
    class Throws {
      boom(): string {
        throw new Error('original');
      }
    }

    @Component({
      template: `
        @boundary {
          @if (true) {
            <app-throws />
          }
        } @error {
          <p>{{ $error.message }}</p>
        }
        <div #anchor></div>
      `,
      imports: [Throws],
    })
    class App {
      anchor = viewChild<ElementRef>('anchor');
    }

    TestBed.configureTestingModule({
      providers: [{provide: ErrorHandler, useClass: SignalWritingErrorHandler}],
    });

    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();

    // The error should have been caught and the @error block should be rendered.
    expect(fixture.nativeElement.textContent).toContain('original');
    // The signal writing ErrorHandler should have successfully written to the signal
    expect(errors().length).toBe(1);
    expect((errors()[0] as Error).message).toBe('original');
  });

  it('should catch constructor errors from @defer (on immediate) and support $reset()', async () => {
    let shouldThrow = true;

    @Component({
      selector: 'app-widget',
      template: '<p class="ready">Widget ready</p>',
    })
    class Widget {
      constructor() {
        if (shouldThrow) {
          throw new Error('Widget initialization failed');
        }
      }
    }

    @Component({
      imports: [Widget],
      template: `
        <section id="region">
          @boundary {
            @defer (on immediate) {
              <app-widget />
            } @placeholder {
              <p class="placeholder">Widget placeholder</p>
            }
          } @error {
            <p class="fallback">Widget unavailable: {{ $error.message }}</p>
            <button id="retry" (click)="$reset()">Retry</button>
          }
        </section>
      `,
    })
    class OuterImmediate {}

    const fixture = TestBed.createComponent(OuterImmediate);
    await waitFor(() => {
      throwUnless(fixture.nativeElement.textContent).toContain(
        'Widget unavailable: Widget initialization failed',
      );
    });
    expect(fixture.nativeElement.querySelector('#retry')).not.toBeNull();

    // Retry while still throwing (synchronous defer render since deps are already loaded).
    fixture.nativeElement.querySelector('#retry').click();
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain(
      'Widget unavailable: Widget initialization failed',
    );
    expect(fixture.nativeElement.querySelector('#retry')).not.toBeNull();

    // Retry after fixing the failure condition.
    shouldThrow = false;
    fixture.nativeElement.querySelector('#retry').click();
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Widget ready');
    expect(fixture.nativeElement.querySelector('.fallback')).toBeNull();
  });

  it('should catch constructor errors from @defer (when condition)', async () => {
    @Component({
      selector: 'app-deferred-widget',
      template: '<p>Widget ready</p>',
    })
    class DeferredWidget {
      constructor() {
        throw new Error('Deferred widget failed');
      }
    }

    @Component({
      imports: [DeferredWidget],
      template: `
        @boundary {
          @defer (when show()) {
            <app-deferred-widget />
          } @placeholder {
            <p>Placeholder</p>
          }
        } @error {
          <p>Fallback: {{ $error.message }}</p>
        }
      `,
    })
    class Host {
      show = signal(false);
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Placeholder');

    fixture.componentInstance.show.set(true);
    await waitFor(() => {
      throwUnless(fixture.nativeElement.textContent).toContain('Fallback: Deferred widget failed');
    });
    expect(fixture.nativeElement.textContent).not.toContain('Placeholder');
  });

  it('should catch constructor errors from @defer @placeholder block and abort sibling creation', async () => {
    let siblingCreated = false;

    @Component({
      selector: 'app-throwing-placeholder',
      template: '<p>Placeholder</p>',
    })
    class ThrowingPlaceholder {
      constructor() {
        throw new Error('Placeholder failed');
      }
    }

    @Component({
      selector: 'app-sibling',
      template: '<p>Sibling</p>',
    })
    class Sibling {
      constructor() {
        siblingCreated = true;
      }
    }

    @Component({
      imports: [ThrowingPlaceholder, Sibling],
      template: `
        @boundary {
          @defer (on idle) {
            <p>Loaded</p>
          } @placeholder {
            <app-throwing-placeholder />
          }
          <app-sibling />
        } @error {
          <p>Fallback: {{ $error.message }}</p>
        }
      `,
    })
    class Host {}

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Fallback: Placeholder failed');
    expect(siblingCreated).toBe(false);
  });

  it('should abort refreshView when @defer (when) throws synchronously during update', async () => {
    let siblingInitialized = false;

    @Component({
      selector: 'app-throwing-when-placeholder',
      template: '<p>Placeholder</p>',
    })
    class ThrowingWhenPlaceholder {
      constructor() {
        throw new Error('When placeholder failed');
      }
    }

    @Component({
      selector: 'app-update-sibling',
      template: '<p>Sibling</p>',
    })
    class UpdateSibling {
      ngOnInit() {
        siblingInitialized = true;
      }
    }

    @Component({
      imports: [ThrowingWhenPlaceholder, UpdateSibling],
      template: `
        @boundary {
          @defer (when show()) {
            <p>Loaded</p>
          } @placeholder {
            <app-throwing-when-placeholder />
          }
          <app-update-sibling />
        } @error {
          <p>Fallback: {{ $error.message }}</p>
        }
      `,
    })
    class Host {
      show = signal(false);
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Fallback: When placeholder failed');
    expect(siblingInitialized).toBe(false);
  });

  it('should invoke ErrorHandler.onViewError with boundary details for constructor errors inside @defer', async () => {
    let capturedError: Error | undefined;
    let capturedDetails: ErrorDetails | undefined;

    const customErrorHandler: ErrorHandler = {
      handleError: () => {},
      onViewError: (error: Error, details: ErrorDetails) => {
        capturedError = error;
        capturedDetails = details;
      },
    };

    @Component({
      selector: 'app-failing-deferred',
      template: '<p>Ready</p>',
    })
    class FailingDeferred {
      constructor() {
        throw new Error('Deferred ctor error');
      }
    }

    @Component({
      imports: [FailingDeferred],
      template: `
        @boundary {
          @defer (on immediate) {
            <app-failing-deferred />
          }
        } @error {
          <p>Fallback: {{ $error.message }}</p>
        }
      `,
    })
    class Host {}

    TestBed.configureTestingModule({
      providers: [{provide: ErrorHandler, useValue: customErrorHandler}],
    });

    const fixture = TestBed.createComponent(Host);
    await waitFor(() => {
      throwUnless(fixture.nativeElement.textContent).toContain('Fallback: Deferred ctor error');
    });
    expect(capturedError?.message).toBe('Deferred ctor error');
    expect(capturedDetails?.boundary?.type).toBe(Host);
    expect(typeof capturedDetails?.boundary?.reset).toBe('function');
  });

  it('should catch constructor errors from @defer in the nearest nested @boundary', async () => {
    @Component({
      selector: 'app-nested-failing-widget',
      template: '<p>Ready</p>',
    })
    class NestedFailingWidget {
      constructor() {
        throw new Error('Nested defer failure');
      }
    }

    @Component({
      imports: [NestedFailingWidget],
      template: `
        @boundary {
          @boundary {
            @defer (on immediate) {
              <app-nested-failing-widget />
            }
          } @error {
            <p>Inner fallback: {{ $error.message }}</p>
          }
        } @error {
          <p>Outer fallback: {{ $error.message }}</p>
        }
      `,
    })
    class Host {}

    const fixture = TestBed.createComponent(Host);
    await waitFor(() => {
      throwUnless(fixture.nativeElement.textContent).toContain(
        'Inner fallback: Nested defer failure',
      );
    });
    expect(fixture.nativeElement.textContent).not.toContain('Outer fallback');
  });

  it('should catch constructor errors from @defer when rendered via DeferBlockBehavior.Manual', async () => {
    @Component({
      selector: 'app-manual-failing-widget',
      template: '<p>Ready</p>',
    })
    class ManualFailingWidget {
      constructor() {
        throw new Error('Manual defer failure');
      }
    }

    @Component({
      imports: [ManualFailingWidget],
      template: `
        @boundary {
          @defer (on immediate) {
            <app-manual-failing-widget />
          } @placeholder {
            <p>Placeholder</p>
          }
        } @error {
          <p>Fallback: {{ $error.message }}</p>
        }
      `,
    })
    class Host {}

    TestBed.configureTestingModule({deferBlockBehavior: DeferBlockBehavior.Manual});
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Placeholder');

    const [deferBlock] = await fixture.getDeferBlocks();
    await deferBlock.render(DeferBlockState.Complete);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Fallback: Manual defer failure');
  });

  it('should intercept constructor errors from @defer using programmatic createComponent onError', async () => {
    let interceptedError: Error | undefined;

    @Component({
      selector: 'app-programmatic-failing-widget',
      template: '<p>Ready</p>',
    })
    class ProgrammaticFailingWidget {
      constructor() {
        throw new Error('Programmatic defer failure');
      }
    }

    @Component({
      imports: [ProgrammaticFailingWidget],
      template: `
        @defer (on immediate) {
          <app-programmatic-failing-widget />
        }
      `,
    })
    class DeferHost {}

    @Component({
      template: '',
    })
    class Host {
      vc = inject(ViewContainerRef);
    }

    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    fixture.componentInstance.vc.createComponent(DeferHost, {
      onError: (error: Error) => {
        interceptedError = error;
      },
    });
    await waitFor(() => {
      throwUnless(interceptedError).toBeInstanceOf(Error);
    });
    expect(interceptedError?.message).toBe('Programmatic defer failure');
  });

  describe('creation-failure teardown', () => {
    it('should unregister tracked views, remove global listeners, and destroy effects when creation throws in @boundary', async () => {
      let documentClicks = 0;
      let effectRuns = 0;
      const counter = signal(0);

      @Component({
        selector: 'healthy-sibling',
        template: '<p>Healthy</p>',
        host: {
          '(document:click)': 'onDocumentClick()',
        },
      })
      class HealthySibling {
        constructor() {
          effect(() => {
            counter();
            effectRuns++;
          });
        }

        onDocumentClick() {
          documentClicks++;
        }
      }

      @Component({
        selector: 'throwing-sibling',
        template: '<p>Boom</p>',
      })
      class ThrowingSibling {
        constructor() {
          throw new Error('Constructor boom');
        }
      }

      @Component({
        imports: [HealthySibling, ThrowingSibling],
        template: `
          @boundary {
            <healthy-sibling />
            <throwing-sibling />
          } @error {
            <p>Fallback: {{ $error.message }}</p>
          }
        `,
      })
      class Host {}

      const trackedBefore = getTrackedLViews().size;
      const fixture = TestBed.createComponent(Host);
      await fixture.whenStable();

      expect(fixture.nativeElement.textContent).toContain('Fallback: Constructor boom');

      // Global listener registered by the earlier healthy sibling must be removed.
      const doc = TestBed.inject(DOCUMENT);
      doc.dispatchEvent(new Event('click'));
      expect(documentClicks).toBe(0);

      // Effect registered by the earlier healthy sibling must be destroyed.
      counter.set(1);
      await fixture.whenStable();
      expect(effectRuns).toBe(0);

      // Destroying the host must leave no leaked LViews in global tracking.
      fixture.destroy();
      expect(getTrackedLViews().size).toBe(trackedBefore);
    });

    it('should drain DestroyRef callbacks (including takeUntilDestroyed and toSignal) without running ngOnDestroy', async () => {
      const events: string[] = [];
      const stream$ = new Subject<number>();
      let subscribedCount = 0;
      let unsubscribedCount = 0;
      const tracked$ = new Observable<number>((subscriber) => {
        subscribedCount++;
        const sub = stream$.subscribe(subscriber);
        return () => {
          unsubscribedCount++;
          sub.unsubscribe();
        };
      });

      @Component({
        selector: 'healthy-sibling',
        template: '<div #ref></div>',
      })
      class HealthySibling implements OnDestroy {
        readonly reqInput = input.required<string>();
        readonly reqChild = viewChild.required<ElementRef>('ref');
        readonly value = toSignal(tracked$);

        constructor() {
          inject(DestroyRef).onDestroy(() => {
            events.push('healthy-destroy-ref');
          });
          tracked$.pipe(takeUntilDestroyed()).subscribe();
        }

        ngOnDestroy() {
          // Would throw NG0950/NG0951 if called on a partially created view.
          events.push(`ngOnDestroy:${this.reqInput()}:${this.reqChild().nativeElement}`);
        }
      }

      @Component({
        selector: 'throwing-sibling',
        template: '',
      })
      class ThrowingSibling {
        constructor() {
          inject(DestroyRef).onDestroy(() => {
            events.push('throwing-pre-throw-destroy-ref');
          });
          throw new Error('Primary error');
        }
      }

      @Component({
        imports: [HealthySibling, ThrowingSibling],
        template: `
          @boundary {
            <healthy-sibling [reqInput]="'ok'" />
            <throwing-sibling />
          } @error {
            <p>Fallback: {{ $error.message }}</p>
          }
        `,
      })
      class Host {}

      const fixture = TestBed.createComponent(Host);
      await fixture.whenStable();

      expect(fixture.nativeElement.textContent).toContain('Fallback: Primary error');
      expect(subscribedCount).toBe(2);
      expect(unsubscribedCount).toBe(2);
      expect(events).toEqual(['healthy-destroy-ref', 'throwing-pre-throw-destroy-ref']);
    });

    it('should isolate throwing DestroyRef callbacks, report them to ErrorHandler, and still finish teardown', async () => {
      const handledErrors: unknown[] = [];
      let secondDestroyRefRan = false;
      let documentClicks = 0;

      class RecordingErrorHandler extends ErrorHandler {
        override handleError(error: unknown): void {
          handledErrors.push(error);
        }
      }

      @Component({
        selector: 'sibling-one',
        template: '',
        host: {
          '(document:click)': 'onDocumentClick()',
        },
      })
      class SiblingOne {
        constructor() {
          inject(DestroyRef).onDestroy(() => {
            throw new Error('Secondary teardown error 1');
          });
        }

        onDocumentClick() {
          documentClicks++;
        }
      }

      @Component({
        selector: 'sibling-two',
        template: '',
      })
      class SiblingTwo {
        constructor() {
          inject(DestroyRef).onDestroy(() => {
            secondDestroyRefRan = true;
            throw new Error('Secondary teardown error 2');
          });
        }
      }

      @Component({
        selector: 'throwing-sibling',
        template: '',
      })
      class ThrowingSibling {
        constructor() {
          throw new Error('Primary constructor error');
        }
      }

      @Component({
        imports: [SiblingOne, SiblingTwo, ThrowingSibling],
        template: `
          @boundary {
            <sibling-one />
            <sibling-two />
            <throwing-sibling />
          } @error {
            <p>Fallback: {{ $error.message }}</p>
          }
        `,
      })
      class Host {}

      TestBed.configureTestingModule({
        providers: [{provide: ErrorHandler, useClass: RecordingErrorHandler}],
      });

      const trackedBefore = getTrackedLViews().size;
      const fixture = TestBed.createComponent(Host);
      await fixture.whenStable();

      expect(fixture.nativeElement.textContent).toContain('Fallback: Primary constructor error');
      expect(secondDestroyRefRan).toBe(true);

      const messages = handledErrors.map((e) => (e as Error).message);
      expect(messages).toContain('Secondary teardown error 1');
      expect(messages).toContain('Secondary teardown error 2');

      const doc = TestBed.inject(DOCUMENT);
      doc.dispatchEvent(new Event('click'));
      expect(documentClicks).toBe(0);

      fixture.destroy();
      expect(getTrackedLViews().size).toBe(trackedBefore);
    });

    it('should preserve the primary error and complete teardown even if ErrorHandler rethrows', async () => {
      let secondDestroyRefRan = false;

      class RethrowingErrorHandler extends ErrorHandler {
        override handleError(error: unknown): void {
          throw error;
        }
      }

      @Component({
        selector: 'sibling-one',
        template: '',
      })
      class SiblingOne {
        constructor() {
          inject(DestroyRef).onDestroy(() => {
            throw new Error('Secondary error');
          });
        }
      }

      @Component({
        selector: 'sibling-two',
        template: '',
      })
      class SiblingTwo {
        constructor() {
          inject(DestroyRef).onDestroy(() => {
            secondDestroyRefRan = true;
          });
        }
      }

      @Component({
        selector: 'throwing-sibling',
        template: '',
      })
      class ThrowingSibling {
        constructor() {
          throw new Error('Primary error');
        }
      }

      @Component({
        imports: [SiblingOne, SiblingTwo, ThrowingSibling],
        template: `
          @boundary {
            <sibling-one />
            <sibling-two />
            <throwing-sibling />
          } @error {
            <p>Fallback: {{ $error.message }}</p>
          }
        `,
      })
      class Host {}

      TestBed.configureTestingModule({
        providers: [{provide: ErrorHandler, useClass: RethrowingErrorHandler}],
      });

      const trackedBefore = getTrackedLViews().size;
      const fixture = TestBed.createComponent(Host);
      // RethrowingErrorHandler also throws when @boundary reports the primary error;
      // the primary error (not the secondary teardown error) must be the one surfaced.
      expect(() => fixture.detectChanges()).toThrowError('Primary error');
      expect(secondDestroyRefRan).toBe(true);

      fixture.destroy();
      expect(getTrackedLViews().size).toBe(trackedBefore);
    });

    it('should clean up partially populated listeners on a second creation pass without failing on uninitialized slots', async () => {
      let shouldThrow = false;
      let firstListenerClicks = 0;
      let secondListenerClicks = 0;

      @Component({
        selector: 'first-listener',
        template: '',
        host: {
          '(document:click)': 'onClick()',
        },
      })
      class FirstListener {
        onClick() {
          firstListenerClicks++;
        }
      }

      @Component({
        selector: 'maybe-throw',
        template: '',
      })
      class MaybeThrow {
        constructor() {
          if (shouldThrow) {
            throw new Error('Second-pass boom');
          }
        }
      }

      @Component({
        selector: 'second-listener',
        template: '',
        host: {
          '(document:click)': 'onClick()',
        },
      })
      class SecondListener {
        onClick() {
          secondListenerClicks++;
        }
      }

      @Component({
        imports: [FirstListener, MaybeThrow, SecondListener],
        template: `
          @boundary {
            @if (show()) {
              <first-listener />
              <maybe-throw />
              <second-listener />
            }
          } @error {
            <p>Fallback: {{ $error.message }}</p>
          }
        `,
      })
      class Host {
        show = signal(true);
      }

      const trackedBefore = getTrackedLViews().size;
      const fixture = TestBed.createComponent(Host);
      await fixture.whenStable();

      // First pass succeeded, populating tView.cleanup for both listeners.
      const doc = TestBed.inject(DOCUMENT);
      doc.dispatchEvent(new Event('click'));
      expect(firstListenerClicks).toBe(1);
      expect(secondListenerClicks).toBe(1);

      // Tear down cleanly, then re-enter the @if branch with a throw between the two listeners.
      fixture.componentInstance.show.set(false);
      await fixture.whenStable();

      shouldThrow = true;
      fixture.componentInstance.show.set(true);
      await fixture.whenStable();

      expect(fixture.nativeElement.textContent).toContain('Fallback: Second-pass boom');

      // Neither the first listener (created before throw) nor the second (never created) should fire.
      doc.dispatchEvent(new Event('click'));
      expect(firstListenerClicks).toBe(1);
      expect(secondListenerClicks).toBe(1);

      fixture.destroy();
      expect(getTrackedLViews().size).toBe(trackedBefore);
    });

    it('should isolate throwing custom RxJS @Output() teardown during creation abort', async () => {
      const handledErrors: unknown[] = [];
      let destroyRefRan = false;

      class RecordingErrorHandler extends ErrorHandler {
        override handleError(error: unknown): void {
          handledErrors.push(error);
        }
      }

      @Directive({
        selector: '[throwingOutput]',
      })
      class ThrowingOutputDir {
        @Output()
        readonly throwingOutput = new Observable<void>(() => {
          return () => {
            throw new Error('Output unsubscribe boom');
          };
        });

        constructor() {
          inject(DestroyRef).onDestroy(() => {
            destroyRefRan = true;
          });
        }
      }

      @Component({
        selector: 'throwing-sibling',
        template: '',
      })
      class ThrowingSibling {
        constructor() {
          throw new Error('Primary error');
        }
      }

      @Component({
        imports: [ThrowingOutputDir, ThrowingSibling],
        template: `
          @boundary {
            <div (throwingOutput)="noop()"></div>
            <throwing-sibling />
          } @error {
            <p>Fallback: {{ $error.message }}</p>
          }
        `,
      })
      class Host {
        noop() {}
      }

      TestBed.configureTestingModule({
        providers: [{provide: ErrorHandler, useClass: RecordingErrorHandler}],
      });

      const trackedBefore = getTrackedLViews().size;
      const fixture = TestBed.createComponent(Host);
      await fixture.whenStable();

      expect(fixture.nativeElement.textContent).toContain('Fallback: Primary error');
      expect(destroyRefRan).toBe(true);
      expect(handledErrors.map((e) => (e as Error).message)).toContain(
        jasmine.stringMatching(/Output unsubscribe boom/),
      );

      fixture.destroy();
      expect(getTrackedLViews().size).toBe(trackedBefore);
    });

    it('should tear down partially created dynamic components when creation throws', async () => {
      let documentClicks = 0;
      let destroyRefRan = false;

      @Component({
        selector: 'child-ok',
        template: '',
        host: {
          '(document:click)': 'onClick()',
        },
      })
      class ChildOk {
        constructor() {
          inject(DestroyRef).onDestroy(() => {
            destroyRefRan = true;
          });
        }

        onClick() {
          documentClicks++;
        }
      }

      @Component({
        selector: 'child-boom',
        template: '',
      })
      class ChildBoom {
        constructor() {
          throw new Error('Dynamic child boom');
        }
      }

      @Component({
        imports: [ChildOk, ChildBoom],
        template: '<child-ok /><child-boom />',
      })
      class DynamicComp {}

      @Component({
        template: '',
      })
      class Host {
        vc = inject(ViewContainerRef);
      }

      const trackedBefore = getTrackedLViews().size;
      const fixture = TestBed.createComponent(Host);
      await fixture.whenStable();

      expect(() => fixture.componentInstance.vc.createComponent(DynamicComp)).toThrowError(
        'Dynamic child boom',
      );
      expect(destroyRefRan).toBe(true);

      const doc = TestBed.inject(DOCUMENT);
      doc.dispatchEvent(new Event('click'));
      expect(documentClicks).toBe(0);

      fixture.destroy();
      expect(getTrackedLViews().size).toBe(trackedBefore);
    });

    it('should handle a second creation pass throwing before any listener is created', async () => {
      let shouldThrow = false;
      let listenerClicks = 0;

      @Component({
        selector: 'maybe-throw-first',
        template: '',
      })
      class MaybeThrowFirst {
        constructor() {
          if (shouldThrow) {
            throw new Error('Early second-pass boom');
          }
        }
      }

      @Component({
        selector: 'later-listener',
        template: '',
        host: {
          '(document:click)': 'onClick()',
        },
      })
      class LaterListener {
        onClick() {
          listenerClicks++;
        }
      }

      @Component({
        imports: [MaybeThrowFirst, LaterListener],
        template: `
          @boundary {
            @if (show()) {
              <maybe-throw-first />
              <later-listener />
            }
          } @error {
            <p>Fallback: {{ $error.message }}</p>
          }
        `,
      })
      class Host {
        show = signal(true);
      }

      const trackedBefore = getTrackedLViews().size;
      const fixture = TestBed.createComponent(Host);
      await fixture.whenStable();

      const doc = TestBed.inject(DOCUMENT);
      doc.dispatchEvent(new Event('click'));
      expect(listenerClicks).toBe(1);

      fixture.componentInstance.show.set(false);
      await fixture.whenStable();

      shouldThrow = true;
      fixture.componentInstance.show.set(true);
      await fixture.whenStable();

      expect(fixture.nativeElement.textContent).toContain('Fallback: Early second-pass boom');

      doc.dispatchEvent(new Event('click'));
      expect(listenerClicks).toBe(1);

      fixture.destroy();
      expect(getTrackedLViews().size).toBe(trackedBefore);
    });

    it('should leave the view stack before running DestroyRef callbacks when a dynamic component constructor throws', async () => {
      let destroyRefRan = false;
      let activeLViewInDestroy: unknown = 'not-checked';
      let effectRuns = 0;
      const counter = signal(0);

      @Component({
        template: '',
      })
      class ThrowingDynamicComp {
        constructor() {
          inject(DestroyRef).onDestroy(() => {
            destroyRefRan = true;
            activeLViewInDestroy = getLView();
          });
          effect(() => {
            counter();
            effectRuns++;
          });
          throw new Error('Own constructor boom');
        }
      }

      @Component({
        template: '',
      })
      class Host {
        vc = inject(ViewContainerRef);
      }

      const trackedBefore = getTrackedLViews().size;
      const fixture = TestBed.createComponent(Host);
      await fixture.whenStable();

      expect(() => fixture.componentInstance.vc.createComponent(ThrowingDynamicComp)).toThrowError(
        'Own constructor boom',
      );
      expect(destroyRefRan).toBe(true);
      expect(activeLViewInDestroy).toBeNull();

      counter.set(1);
      await fixture.whenStable();
      expect(effectRuns).toBe(0);

      fixture.destroy();
      expect(getTrackedLViews().size).toBe(trackedBefore);
    });

    it('should preserve the primary error and finish teardown if injector lookup throws during secondary error reporting', async () => {
      let secondDestroyRefRan = false;

      @Component({
        template: '',
      })
      class ThrowingDynamicComp {
        constructor() {
          const destroyRef = inject(DestroyRef);
          destroyRef.onDestroy(() => {
            throw new Error('Secondary teardown error');
          });
          destroyRef.onDestroy(() => {
            secondDestroyRefRan = true;
          });
          throw new Error('Primary creation error');
        }
      }

      @Component({
        template: '',
      })
      class Host {
        vc = inject(ViewContainerRef);
      }

      const trackedBefore = getTrackedLViews().size;
      const fixture = TestBed.createComponent(Host);
      await fixture.whenStable();

      const throwingInjector: Injector = {
        get(token: unknown, notFoundValue?: unknown) {
          if (token === ErrorHandler) {
            throw new Error('Injector lookup boom');
          }
          return notFoundValue;
        },
      };

      expect(() =>
        fixture.componentInstance.vc.createComponent(ThrowingDynamicComp, {
          injector: throwingInjector,
        }),
      ).toThrowError('Primary creation error');
      expect(secondDestroyRefRan).toBe(true);

      fixture.destroy();
      expect(getTrackedLViews().size).toBe(trackedBefore);
    });

    it('should tear down nested child components and projected fallback views created before throw', async () => {
      const destroyed: string[] = [];
      let fallbackClicks = 0;

      @Component({
        selector: 'fallback-child',
        template: '',
        host: {
          '(document:click)': 'onClick()',
        },
      })
      class FallbackChild {
        constructor() {
          inject(DestroyRef).onDestroy(() => {
            destroyed.push('fallback-child');
          });
        }

        onClick() {
          fallbackClicks++;
        }
      }

      @Component({
        selector: 'nested-wrapper',
        imports: [FallbackChild],
        template: '<ng-content><fallback-child /></ng-content>',
      })
      class NestedWrapper {
        constructor() {
          inject(DestroyRef).onDestroy(() => {
            destroyed.push('nested-wrapper');
          });
        }
      }

      @Component({
        selector: 'throwing-child',
        template: '',
      })
      class ThrowingChild {
        constructor() {
          throw new Error('Nested sibling boom');
        }
      }

      @Component({
        selector: 'throwing-host',
        imports: [ThrowingChild],
        template: '<throwing-child />',
      })
      class ThrowingHost {
        constructor() {
          inject(DestroyRef).onDestroy(() => {
            destroyed.push('throwing-host');
          });
        }
      }

      @Component({
        imports: [NestedWrapper, ThrowingHost],
        template: `
          @boundary {
            <nested-wrapper />
            <throwing-host />
          } @error {
            <p>Fallback: {{ $error.message }}</p>
          }
        `,
      })
      class Host {}

      const trackedBefore = getTrackedLViews().size;
      const fixture = TestBed.createComponent(Host);
      await fixture.whenStable();

      expect(fixture.nativeElement.textContent).toContain('Fallback: Nested sibling boom');
      expect(destroyed).toEqual(['fallback-child', 'nested-wrapper', 'throwing-host']);

      const doc = TestBed.inject(DOCUMENT);
      doc.dispatchEvent(new Event('click'));
      expect(fallbackClicks).toBe(0);

      fixture.destroy();
      expect(getTrackedLViews().size).toBe(trackedBefore);
    });
  });
});
