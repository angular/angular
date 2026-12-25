/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  ChangeDetectorRef,
  Component,
  Directive,
  ErrorHandler,
  EventEmitter,
  Input,
  OnChanges,
  Output,
  Pipe,
  PipeTransform,
  ViewChild,
  inject,
  signal,
} from '../../src/core';
import {TestBed} from '../../testing';

describe('@let declarations', () => {
  it('should update the value of a @let declaration over time', async () => {
    @Component({
      template: `
        @let multiplier = 2;
        @let result = value() * multiplier;
        {{ value() }} times {{ multiplier }} is {{ result }}
      `,
    })
    class TestComponent {
      value = signal(0);
    }

    const fixture = TestBed.createComponent(TestComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('0 times 2 is 0');

    fixture.componentInstance.value.set(1);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('1 times 2 is 2');

    fixture.componentInstance.value.set(2);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('2 times 2 is 4');
  });

  it('should be able to use @let declarations inside event listeners', async () => {
    const values: number[] = [];

    @Component({
      template: `
        @let result = value() * 2;
        <button (click)="log(result)"></button>
      `,
    })
    class TestComponent {
      value = signal(0);

      log(value: number) {
        values.push(value);
      }
    }

    const fixture = TestBed.createComponent(TestComponent);
    const button: HTMLButtonElement = fixture.nativeElement.querySelector('button');
    await fixture.whenStable();
    expect(values).toEqual([]);

    button.click();
    expect(values).toEqual([0]);

    fixture.componentInstance.value.set(2);
    await fixture.whenStable();
    button.click();
    expect(values).toEqual([0, 4]);
  });

  it('should be able to access @let declarations through multiple levels of views', async () => {
    @Component({
      template: `
        @if (true) {
          @if (true) {
            @let three = two + 1;
            The result is {{ three }}
          }
          @let two = one + 1;
        }

        @let one = value() + 1;
      `,
    })
    class TestComponent {
      value = signal(0);
    }

    const fixture = TestBed.createComponent(TestComponent);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('The result is 3');

    fixture.componentInstance.value.set(2);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('The result is 5');
  });

  it('should be able to access @let declarations from parent view before they are declared', async () => {
    @Component({
      template: `
        @if (true) {
          {{ value() }} times {{ multiplier }} is {{ result }}
        }

        @let multiplier = 2;
        @let result = value() * multiplier;
      `,
    })
    class TestComponent {
      value = signal(0);
    }

    const fixture = TestBed.createComponent(TestComponent);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('0 times 2 is 0');

    fixture.componentInstance.value.set(1);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('1 times 2 is 2');

    fixture.componentInstance.value.set(2);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('2 times 2 is 4');
  });

  it('should throw if a @let declaration is accessed before it is initialized', async () => {
    const errors: string[] = [];

    @Directive({
      selector: '[dir]',
    })
    class TestDirective {
      @Output() testEvent = new EventEmitter<void>();

      ngOnInit() {
        this.testEvent.emit();
      }
    }

    @Component({
      imports: [TestDirective],
      template: `
        <div dir (testEvent)="callback(value)"></div>
        @let value = 1;
      `,
    })
    class TestComponent {
      callback(_value: number) {}
    }

    TestBed.configureTestingModule({
      imports: [TestComponent],
      providers: [
        // We can't use `toThrow` in the tests, because errors in listeners
        // are caught. Capture them using a custom ErrorHandler instead.
        {
          provide: ErrorHandler,
          useValue: {
            handleError: (error: Error) => errors.push(error.message),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(TestComponent);
    try {
      await fixture.whenStable();
    } catch {}
    expect(errors.length).toBe(1);
    expect(errors[0]).toContain(
      'Attempting to access a @let declaration whose value is not available yet',
    );
  });

  it('should be able to use pipes injecting ChangeDetectorRef in a let declaration', async () => {
    @Pipe({name: 'double'})
    class DoublePipe implements PipeTransform {
      changeDetectorRef = inject(ChangeDetectorRef);

      transform(value: number) {
        return value * 2;
      }
    }

    @Component({
      template: `
        @let result = value() | double;
        Result: {{ result }}
      `,
      imports: [DoublePipe],
    })
    class TestComponent {
      value = signal(2);
    }

    const fixture = TestBed.createComponent(TestComponent);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Result: 4');

    fixture.componentInstance.value.set(5);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Result: 10');
  });

  it('should be able to use local references inside @let declarations', async () => {
    @Component({
      template: `
        <input #firstName value="Frodo" name="first-name" />
        <input #lastName value="Baggins" />
        @let fullName = firstName.value + ' ' + lastName.value;
        Hello, {{ fullName }}
      `,
    })
    class TestComponent {}

    const fixture = TestBed.createComponent(TestComponent);
    const firstNameInput = fixture.nativeElement.querySelector('[name="first-name"]');
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Hello, Frodo Baggins');

    firstNameInput.value = 'Bilbo';
    // Directly changing an input value isn't reactive, we mark the component dirty to schedule CD
    // fixture.componentRef.changeDetectorRef.markForCheck(); doesn't work either see #71293
    fixture.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Hello, Bilbo Baggins');
  });

  it('should be able to proxy a local reference through @let declarations', async () => {
    @Component({
      template: `
        <input #input value="foo" />

        @let one = input;

        @if (true) {
          @let two = one;

          @if (true) {
            The value is {{ two.value }}
          }
        }
      `,
    })
    class TestComponent {}

    const fixture = TestBed.createComponent(TestComponent);
    const input = fixture.nativeElement.querySelector('input');
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('The value is foo');

    input.value = 'bar';
    // Directly changing an input value isn't reactive, we mark the component dirty to schedule CD
    // fixture.componentRef.changeDetectorRef.markForCheck(); doesn't work either see #71293
    fixture.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('The value is bar');
  });

  it('should evaluate unused let declarations', () => {
    let calls = 0;

    @Component({
      template: `
        @let one = getOne();
        @let two = one + getTwo();
        @let three = two + getThree();
      `,
    })
    class TestComponent {
      getOne(): number {
        calls++;
        return 1;
      }

      getTwo(): number {
        calls++;
        return 2;
      }

      getThree(): number {
        calls++;
        return 3;
      }
    }

    const fixture = TestBed.createComponent(TestComponent);
    fixture.detectChanges();
    expect(calls).toBeGreaterThan(0);
  });

  it('should resolve a @let declaration correctly within an embedded view that uses a value from parent view and cannot be optimized', async () => {
    @Component({
      template: `
        @let foo = value() + 1;

        @if (true) {
          <div>
            @let bar = foo + 1;
            bar is {{ bar }}
            <button (click)="callback(bar)">I'm here to prevent the optimization of "bar"</button>
          </div>
        }
      `,
    })
    class TestComponent {
      value = signal(0);
      callback(value: number) {}
    }

    const fixture = TestBed.createComponent(TestComponent);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('bar is 2');

    fixture.componentInstance.value.set(2);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('bar is 4');
  });

  it('should not be able to access @let declarations using a query', () => {
    @Component({
      template: `
        @let value = 1;
        {{ value }}
      `,
    })
    class TestComponent {
      @ViewChild('value') value: any;
    }

    const fixture = TestBed.createComponent(TestComponent);
    fixture.detectChanges();
    expect(fixture.componentInstance.value).toBeUndefined();
  });

  it('should be able to access @let declaration from inside ng-content', () => {
    @Component({
      selector: 'inner',
      template: `
        @let value = 123;
        <ng-content>The value is {{ value }}</ng-content>
      `,
    })
    class InnerComponent {}

    @Component({
      template: '<inner/>',
      imports: [InnerComponent],
    })
    class TestComponent {}

    const fixture = TestBed.createComponent(TestComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('The value is 123');
  });

  it('should not project let declarations', () => {
    @Component({
      selector: 'inner',
      template: `
        <ng-content select="header">Fallback header</ng-content>
        <ng-content>Fallback content</ng-content>
        <ng-content select="footer">Fallback footer</ng-content>
      `,
    })
    class InnerComponent {}

    @Component({
      template: `
        <inner>
          @let one = 1;
          <footer>|Footer value {{ one }}</footer>
          @let two = one + 1;
          <header>Header value {{ two }}|</header>
        </inner>
      `,
      imports: [InnerComponent],
    })
    class TestComponent {}

    const fixture = TestBed.createComponent(TestComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.innerHTML).toContain(
      '<inner><!--container--><header>Header value 2|</header>' +
        'Fallback content<!--container--><!--container-->' +
        '<footer>|Footer value 1</footer></inner>',
    );
  });

  it('should give precedence to @let declarations over component properties', () => {
    @Component({
      template: `
        @let value = '@let';

        @if (true) {
          The value comes from {{ value }}
        }
      `,
    })
    class TestComponent {
      value = 'component';
    }

    const fixture = TestBed.createComponent(TestComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('The value comes from @let');
  });

  it('should give precedence to local @let definition over one from a parent view', () => {
    @Component({
      template: `
        @let value = 'parent';

        @if (true) {
          @let value = 'local';
          The value comes from {{ value }}
        }
      `,
    })
    class TestComponent {}

    const fixture = TestBed.createComponent(TestComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('The value comes from local');
  });

  it('should be able to use @for loop variables in @let declarations', () => {
    @Component({
      template: `
        @for (value of values; track $index) {
          @let calculation = value * $index;
          {{ calculation }}|
        }
      `,
    })
    class TestComponent {
      values = [1, 2, 3];
    }

    const fixture = TestBed.createComponent(TestComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('0|  2|  6|');
  });

  describe('destructuring', () => {
    it('should support object destructuring with shorthand, renaming, and quoted keys', async () => {
      @Component({
        template: `
          @let {a, b: renamed, 'str-key': strVal, 0: zeroVal} = data();
          {{ a }}-{{ renamed }}-{{ strVal }}-{{ zeroVal }}
        `,
      })
      class TestComponent {
        data = signal({'a': 1, 'b': 'two', 'str-key': true, 0: 'zero'});
      }

      const fixture = TestBed.createComponent(TestComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.textContent.trim()).toBe('1-two-true-zero');

      fixture.componentInstance.data.set({'a': 10, 'b': 'twenty', 'str-key': false, 0: 'nil'});
      await fixture.whenStable();
      expect(fixture.nativeElement.textContent.trim()).toBe('10-twenty-false-nil');
    });

    it('should support array destructuring with elisions and iterables', async () => {
      @Component({
        template: `
          @let [first, , third] = items();
          @let [s1, s2] = setItems();
          {{ first }}-{{ third }}|{{ s1 }}-{{ s2 }}
        `,
      })
      class TestComponent {
        items = signal(['a', 'b', 'c']);
        setItems = signal(new Set([10, 20, 30]));
      }

      const fixture = TestBed.createComponent(TestComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.textContent.trim()).toBe('a-c|10-20');

      fixture.componentInstance.items.set(['x', 'y', 'z']);
      fixture.componentInstance.setItems.set(new Set([100, 200]));
      await fixture.whenStable();
      expect(fixture.nativeElement.textContent.trim()).toBe('x-z|100-200');
    });

    it('should support nested object and array destructuring', async () => {
      @Component({
        template: `
          @let {user: {name, scores: [firstScore, , {label: thirdLabel}]}} = state();
          {{ name }}: {{ firstScore }} ({{ thirdLabel }})
        `,
      })
      class TestComponent {
        state = signal({
          user: {
            name: 'Ada',
            scores: [100, 90, {label: 'gold'}] as [number, number, {label: string}],
          },
        });
      }

      const fixture = TestBed.createComponent(TestComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.textContent.trim()).toBe('Ada: 100 (gold)');
    });

    it('should evaluate the right-hand side expression only once per change detection', async () => {
      let calls = 0;

      @Component({
        template: `
          @let {a, b} = compute();
          {{ a }}-{{ b }}
        `,
      })
      class TestComponent {
        count = signal(1);

        compute() {
          calls++;
          return {a: this.count(), b: this.count() * 10};
        }
      }

      const fixture = TestBed.createComponent(TestComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.textContent.trim()).toBe('1-10');
      const initialCalls = calls;

      fixture.componentInstance.count.set(2);
      await fixture.whenStable();
      expect(fixture.nativeElement.textContent.trim()).toBe('2-20');
      expect(calls).toBe(initialCalls + 1);
    });

    it('should work across child views and event listeners', async () => {
      const clicked: string[] = [];

      @Component({
        template: `
          @let {a, b} = data();
          <p>{{ a }}</p>
          @if (show()) {
            <span>{{ b }}</span>
            <button (click)="onClick(a, b)"></button>
          }
        `,
      })
      class TestComponent {
        show = signal(true);
        data = signal({a: 'hello', b: 'world'});

        onClick(a: string, b: string) {
          clicked.push(`${a}:${b}`);
        }
      }

      const fixture = TestBed.createComponent(TestComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('p').textContent).toBe('hello');
      expect(fixture.nativeElement.querySelector('span').textContent).toBe('world');

      fixture.nativeElement.querySelector('button').click();
      expect(clicked).toEqual(['hello:world']);

      fixture.componentInstance.data.set({a: 'foo', b: 'bar'});
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('span').textContent).toBe('bar');

      fixture.nativeElement.querySelector('button').click();
      expect(clicked).toEqual(['hello:world', 'foo:bar']);
    });

    it('should work with pipes in the destructured initializer', async () => {
      @Pipe({name: 'splitPair'})
      class SplitPairPipe implements PipeTransform {
        transform(value: string): [string, string] {
          const [left, right] = value.split(':');
          return [left, right];
        }
      }

      @Component({
        imports: [SplitPairPipe],
        template: `
          @let [left, right] = input() | splitPair;
          <span>{{ left }}</span>
          @if (true) {
            <em>{{ right }}</em>
          }
        `,
      })
      class TestComponent {
        input = signal('alpha:beta');
      }

      const fixture = TestBed.createComponent(TestComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('span').textContent).toBe('alpha');
      expect(fixture.nativeElement.querySelector('em').textContent).toBe('beta');

      fixture.componentInstance.input.set('gamma:delta');
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('span').textContent).toBe('gamma');
      expect(fixture.nativeElement.querySelector('em').textContent).toBe('delta');
    });

    it('should support empty object and array destructuring patterns', async () => {
      let sideEffects = 0;

      @Component({
        template: `
          @let {} = trackObj();
          @let [] = trackArr();
          ok
        `,
      })
      class TestComponent {
        trackObj() {
          sideEffects++;
          return {};
        }
        trackArr() {
          sideEffects++;
          return [];
        }
      }

      const fixture = TestBed.createComponent(TestComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.textContent.trim()).toBe('ok');
      expect(sideEffects).toBeGreaterThanOrEqual(2);
    });

    it('should preserve trailing array elisions and advance iterators accordingly', async () => {
      let yieldedCount = 0;

      @Component({
        template: `
          @let [first, , {nested: [second, , ]}] = items();
          {{ first }}-{{ second }}
        `,
      })
      class TestComponent {
        items = signal<[string, string, {nested: Iterable<number>}]>([
          'a',
          'b',
          {
            nested: {
              [Symbol.iterator]() {
                const values = [10, 20, 30];
                let i = 0;
                return {
                  next() {
                    yieldedCount++;
                    return i < values.length
                      ? {value: values[i++], done: false}
                      : {value: undefined, done: true};
                  },
                };
              },
            },
          },
        ]);
      }

      const fixture = TestBed.createComponent(TestComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.textContent.trim()).toBe('a-10');
      // `[second, , ]` has 2 slots (index 0 and elided index 1), so iterator.next() must be called
      // twice per evaluation (never 1).
      expect(yieldedCount % 2).toBe(0);
      expect(yieldedCount).toBeGreaterThanOrEqual(2);
    });

    it('should handle mixed local-only, child-view, and same-view listener bindings', async () => {
      const clicked: number[] = [];

      @Component({
        template: `
          @let {localOnly, inChild, inListener} = data();
          <p>{{ localOnly }}</p>
          @if (true) {
            <span>{{ inChild }}</span>
          }
          <button (click)="onClick(inListener)"></button>
        `,
      })
      class TestComponent {
        data = signal({localOnly: 1, inChild: 2, inListener: 3});

        onClick(value: number) {
          clicked.push(value);
        }
      }

      const fixture = TestBed.createComponent(TestComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('p').textContent).toBe('1');
      expect(fixture.nativeElement.querySelector('span').textContent).toBe('2');

      fixture.nativeElement.querySelector('button').click();
      expect(clicked).toEqual([3]);

      fixture.componentInstance.data.set({localOnly: 10, inChild: 20, inListener: 30});
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('p').textContent).toBe('10');
      expect(fixture.nativeElement.querySelector('span').textContent).toBe('20');

      fixture.nativeElement.querySelector('button').click();
      expect(clicked).toEqual([3, 30]);
    });

    it('should access destructured @let across nested views and when declared after a child view', async () => {
      const clicked: string[] = [];

      @Component({
        template: `
          @if (true) {
            @if (true) {
              @let [innerA, innerB] = [outerA + 1, outerB + '!'];
              <span>{{ innerA }}:{{ innerB }}</span>
              <button (click)="log(outerA, innerB)"></button>
            }
          }
          @let {outerA, outerB} = source();
        `,
      })
      class TestComponent {
        source = signal({outerA: 5, outerB: 'hi'});

        log(a: number, b: string) {
          clicked.push(`${a}-${b}`);
        }
      }

      const fixture = TestBed.createComponent(TestComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('span').textContent).toBe('6:hi!');

      fixture.nativeElement.querySelector('button').click();
      expect(clicked).toEqual(['5-hi!']);

      fixture.componentInstance.source.set({outerA: 10, outerB: 'ok'});
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('span').textContent).toBe('11:ok!');

      fixture.nativeElement.querySelector('button').click();
      expect(clicked).toEqual(['5-hi!', '10-ok!']);
    });

    it('should support pipes injecting ChangeDetectorRef in local-only and empty destructured @let', async () => {
      let emptyPipeRuns = 0;

      @Pipe({name: 'toPair'})
      class ToPairPipe implements PipeTransform {
        changeDetectorRef = inject(ChangeDetectorRef);

        transform(value: number): [number, number] {
          return [value, value * 2];
        }
      }

      @Pipe({name: 'trackEmpty'})
      class TrackEmptyPipe implements PipeTransform {
        changeDetectorRef = inject(ChangeDetectorRef);

        transform(value: number): Record<string, never> {
          emptyPipeRuns++;
          return {};
        }
      }

      @Component({
        imports: [ToPairPipe, TrackEmptyPipe],
        template: `
          @let [a, b] = value() | toPair;
          @let {} = value() | trackEmpty;
          {{ a }}-{{ b }}
        `,
      })
      class TestComponent {
        value = signal(3);
      }

      const fixture = TestBed.createComponent(TestComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.textContent.trim()).toBe('3-6');
      expect(emptyPipeRuns).toBeGreaterThanOrEqual(1);

      fixture.componentInstance.value.set(7);
      await fixture.whenStable();
      expect(fixture.nativeElement.textContent.trim()).toBe('7-14');
    });

    it('should support chained destructured @let declarations depending on each other', async () => {
      @Component({
        template: `
          @let {x, y} = coords();
          @let [sum, diff] = [x + y, x - y];
          {{ sum }}/{{ diff }}
        `,
      })
      class TestComponent {
        coords = signal({x: 10, y: 4});
      }

      const fixture = TestBed.createComponent(TestComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.textContent.trim()).toBe('14/6');

      fixture.componentInstance.coords.set({x: 20, y: 5});
      await fixture.whenStable();
      expect(fixture.nativeElement.textContent.trim()).toBe('25/15');
    });

    it('should give destructured @let precedence over component properties and parent @let', async () => {
      @Component({
        template: `
          @let {value} = parentObj();
          <p>{{ value }}</p>
          @if (true) {
            @let {value} = childObj();
            <span>{{ value }}</span>
          }
        `,
      })
      class TestComponent {
        value = 'component';
        parentObj = signal({value: 'parent'});
        childObj = signal({value: 'child'});
      }

      const fixture = TestBed.createComponent(TestComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('p').textContent).toBe('parent');
      expect(fixture.nativeElement.querySelector('span').textContent).toBe('child');
    });

    it('should work with @for loop variables and local template references', async () => {
      @Component({
        template: `
          <input #box value="hello" />
          @let {value: inputVal, tagName} = box;
          <p>{{ inputVal }}:{{ tagName }}</p>
          @for (entry of entries(); track $index) {
            @let [k, v] = entry;
            <span>{{ $index }}-{{ k }}={{ v }}|</span>
          }
        `,
      })
      class TestComponent {
        entries = signal<[string, number][]>([
          ['a', 1],
          ['b', 2],
        ]);
      }

      const fixture = TestBed.createComponent(TestComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('p').textContent).toBe('hello:INPUT');
      expect(fixture.nativeElement.textContent).toContain('0-a=1|');
      expect(fixture.nativeElement.textContent).toContain('1-b=2|');
    });

    it('should throw if a destructured @let binding is accessed before it is initialized', async () => {
      const errors: string[] = [];

      @Directive({selector: '[earlyEmit]'})
      class EarlyEmitDirective {
        @Output() early = new EventEmitter<void>();

        ngOnInit() {
          this.early.emit();
        }
      }

      @Component({
        imports: [EarlyEmitDirective],
        template: `
          <div earlyEmit (early)="callback(a)"></div>
          @let {a} = {a: 1};
        `,
      })
      class TestComponent {
        callback(_value: number) {}
      }

      TestBed.configureTestingModule({
        imports: [TestComponent],
        providers: [
          {
            provide: ErrorHandler,
            useValue: {
              handleError: (error: Error) => errors.push(error.message),
            },
          },
        ],
      });

      const fixture = TestBed.createComponent(TestComponent);
      try {
        await fixture.whenStable();
      } catch {}
      expect(errors.length).toBe(1);
      expect(errors[0]).toContain(
        'Attempting to access a @let declaration whose value is not available yet',
      );
    });

    it('should evaluate getters for unused bindings in destructured @let declarations', async () => {
      let unusedReads = 0;

      @Component({
        template: `
          @let {used, unused} = target;
          {{ used }}
        `,
      })
      class TestComponent {
        target = {
          used: 'ok',
          get unused() {
            unusedReads++;
            return 'side-effect';
          },
        };
      }

      const fixture = TestBed.createComponent(TestComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.textContent.trim()).toBe('ok');
      expect(unusedReads).toBeGreaterThanOrEqual(1);
    });

    it('should not project destructured @let declarations into ng-content', async () => {
      @Component({
        selector: 'projection-host',
        template: `
          <span class="first"><ng-content select=".first" /></span>
          <span class="rest"><ng-content /></span>
        `,
      })
      class ProjectionHost {}

      @Component({
        imports: [ProjectionHost],
        template: `
          <projection-host>
            @let {a, b} = data();
            <div class="first">{{ a }}</div>
            <div>{{ b }}</div>
          </projection-host>
        `,
      })
      class TestComponent {
        data = signal({a: 'one', b: 'two'});
      }

      const fixture = TestBed.createComponent(TestComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('.first').textContent.trim()).toBe('one');
      expect(fixture.nativeElement.querySelector('.rest').textContent.trim()).toBe('two');
    });

    it('should advance before destructuring when bindings are stored for listeners or child views', async () => {
      @Component({
        selector: 'user-card',
        template: '',
      })
      class UserCard implements OnChanges {
        @Input() user!: string;
        profile!: {name: string};

        ngOnChanges() {
          this.profile = {name: this.user.toUpperCase()};
        }
      }

      @Component({
        imports: [UserCard],
        template: `
          <user-card #card [user]="user()" />
          @let {name} = card.profile;
          <button (click)="picked.set(name)">{{ name }}</button>
        `,
      })
      class TestComponent {
        user = signal('alice');
        picked = signal('');
      }

      const fixture = TestBed.createComponent(TestComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('button').textContent.trim()).toBe('ALICE');

      fixture.nativeElement.querySelector('button').click();
      await fixture.whenStable();
      expect(fixture.componentInstance.picked()).toBe('ALICE');
    });
  });
});
