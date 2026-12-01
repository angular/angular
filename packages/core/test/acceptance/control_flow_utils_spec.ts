/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import {Component, ErrorHandler, signal} from '../../src/core';
import {DeferBlockBehavior, DeferBlockState, TestBed} from '../../testing';

import {getControlFlowBlocks} from '../../src/render3/util/control_flow';
import {
  BoundaryBlockData,
  ControlFlowBlockType,
  DeferBlockData,
  ForLoopBlockData,
} from '../../src/render3/util/control_flow_types';

describe('getControlFlowBlocks', () => {
  TestBed.configureTestingModule({
    deferBlockBehavior: DeferBlockBehavior.Manual,
  });

  it('should get all control flow blocks', () => {
    @Component({
      template: `
        <section>
          @defer (when false) {
            Loaded
          }
          @for (item of list; track $index) {
            <p>{{ item }}</p>
          }
          @boundary {
            <p>Content</p>
          } @error {
            <p>Fallback</p>
          }
        </section>
      `,
    })
    class App {
      list = [1, 2, 3];
    }

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    const results = getControlFlowBlocks(fixture.nativeElement);
    expect(results.length).toBe(3);
    expect(results.map((block) => block.type)).toEqual([
      ControlFlowBlockType.Defer,
      ControlFlowBlockType.For,
      ControlFlowBlockType.Boundary,
    ]);
  });
});

describe('getControlFlowBlocks > @defer blocks', () => {
  // Use to narrow down type to `DeferBlockData` for `@defer`-specific tests.
  function getDeferBlocks(node: Node): DeferBlockData[] {
    return getControlFlowBlocks(node) as DeferBlockData[];
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      deferBlockBehavior: DeferBlockBehavior.Manual,
    });
  });

  it('should get current state of a defer block', async () => {
    @Component({
      template: `
        <section>
          @defer (when false) {
            Loaded
          } @placeholder {
            Placeholder
          } @loading {
            Loading
          }
        </section>
      `,
    })
    class App {}

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const [block] = await fixture.getDeferBlocks();

    expect(getDeferBlocks(fixture.nativeElement)[0].type).toBe(ControlFlowBlockType.Defer);

    await block.render(DeferBlockState.Placeholder);
    expect(getDeferBlocks(fixture.nativeElement)[0].state).toBe('placeholder');

    await block.render(DeferBlockState.Loading);
    expect(getDeferBlocks(fixture.nativeElement)[0].state).toBe('loading');

    await block.render(DeferBlockState.Complete);
    expect(getDeferBlocks(fixture.nativeElement)[0].state).toBe('complete');
  });

  it('should expose which blocks are connected to the defer block', () => {
    @Component({
      template: `
        @defer (when false) {
          No connected
        }

        @defer (when false) {
          Has loading
        } @loading (minimum 2s; after 1s) {
          Loading
        }

        @defer (when false) {
          Has all
        } @placeholder (minimum 500) {
          Placeholder
        } @loading {
          Loading
        } @error {
          Error
        }
      `,
    })
    class App {}

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const blocks = getDeferBlocks(fixture.nativeElement);
    expect(blocks.length).toBe(3);
    expect(blocks[0].type).toEqual(ControlFlowBlockType.Defer);
    expect(blocks[0]).toEqual(
      jasmine.objectContaining({
        loadingBlock: {exists: false, minimumTime: null, afterTime: null},
        placeholderBlock: {exists: false, minimumTime: null},
        hasErrorBlock: false,
      }),
    );
    expect(blocks[1].type).toEqual(ControlFlowBlockType.Defer);
    expect(blocks[1]).toEqual(
      jasmine.objectContaining({
        loadingBlock: {exists: true, minimumTime: 2000, afterTime: 1000},
        placeholderBlock: {exists: false, minimumTime: null},
        hasErrorBlock: false,
      }),
    );
    expect(blocks[2].type).toEqual(ControlFlowBlockType.Defer);
    expect(blocks[2]).toEqual(
      jasmine.objectContaining({
        loadingBlock: {exists: true, minimumTime: null, afterTime: null},
        placeholderBlock: {exists: true, minimumTime: 500},
        hasErrorBlock: true,
      }),
    );
  });

  it('should expose the triggers that were registered on the defer block', async () => {
    @Component({
      template: `
        <section>
          @defer (when false; on timer(500); on interaction) {
            Loaded
          } @placeholder {
            <button>Load</button>
          }
        </section>
      `,
    })
    class App {}

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const blocks = getDeferBlocks(fixture.nativeElement);
    expect(blocks.length).toBe(1);
    expect(blocks[0].type).toBe(ControlFlowBlockType.Defer);
    expect(blocks[0].triggers).toEqual(['on interaction', 'on timer(500ms)', 'when <expression>']);
  });

  it('should return deferred blocks only under the specified DOM node', async () => {
    @Component({
      template: `
        <section>
          <div>
            <header>
              @defer (when false) {
                Loaded
              } @placeholder {
                Placeholder
              }
            </header>
          </div>

          @defer (when false) {
            Loaded
          } @placeholder {
            Placeholder
          }
        </section>

        <button>Hello</button>
      `,
    })
    class App {}

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const blocks = await fixture.getDeferBlocks();

    // Render out one of the blocks so we can distinguish them.
    await blocks[1].render(DeferBlockState.Complete);

    const section = fixture.nativeElement.querySelector('section');
    const header = section.querySelector('header');
    const button = fixture.nativeElement.querySelector('button');

    expect(getDeferBlocks(section)).toEqual([
      jasmine.objectContaining({type: ControlFlowBlockType.Defer, state: 'placeholder'}),
      jasmine.objectContaining({type: ControlFlowBlockType.Defer, state: 'complete'}),
    ]);
    expect(getDeferBlocks(header)).toEqual([
      jasmine.objectContaining({type: ControlFlowBlockType.Defer, state: 'placeholder'}),
    ]);
    expect(getDeferBlocks(button)).toEqual([]);
  });

  it('should be able to resolve defer blocks inside embedded views', () => {
    @Component({
      template: `
        <section>
          @if (true) {
            <div>
              @switch (1) {
                @case (1) {
                  @if (true) {
                    @defer (when false) {
                      Loaded
                    } @placeholder {
                      Placeholder
                    }
                  }
                }
              }
            </div>
          }
        </section>
      `,
    })
    class App {}

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    expect(getDeferBlocks(fixture.nativeElement)).toEqual([
      jasmine.objectContaining({type: ControlFlowBlockType.Defer, state: 'placeholder'}),
    ]);
  });

  it('should be able to resolve a defer block nested inside of another defer block', async () => {
    @Component({
      template: `
        <section>
          @defer (when false) {
            Loaded root

            @defer (when false) {
              Loaded inner
            } @placeholder {
              Placeholder inner
            }
          } @placeholder {
            Placeholder root
          }
        </section>
      `,
    })
    class App {}

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const [root] = await fixture.getDeferBlocks();

    expect(getDeferBlocks(fixture.nativeElement)).toEqual([
      jasmine.objectContaining({type: ControlFlowBlockType.Defer, state: 'placeholder'}),
    ]);

    await root.render(DeferBlockState.Complete);
    fixture.detectChanges();

    expect(getDeferBlocks(fixture.nativeElement)).toEqual([
      jasmine.objectContaining({type: ControlFlowBlockType.Defer, state: 'complete'}),
      jasmine.objectContaining({type: ControlFlowBlockType.Defer, state: 'placeholder'}),
    ]);
  });

  it('should return the root nodes of the currently-rendered block', async () => {
    @Component({
      template: `
        Before
        @defer (when false) {
          <button>One</button>
          Loaded
          <span>Two</span>
        } @placeholder {
          Placeholder text
        }
        After
      `,
    })
    class App {}

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    let results = getDeferBlocks(fixture.nativeElement);
    expect(results.length).toBe(1);
    expect(results[0].state).toBe('placeholder');
    expect(results[0].type).toBe(ControlFlowBlockType.Defer);
    expect(stringifyNodes(results[0].rootNodes)).toEqual(['Text(Placeholder text)']);

    const [block] = await fixture.getDeferBlocks();
    await block.render(DeferBlockState.Complete);

    results = getDeferBlocks(fixture.nativeElement);
    expect(results.length).toBe(1);
    expect(results[0].state).toBe('complete');
    expect(results[0].type).toBe(ControlFlowBlockType.Defer);
    expect(stringifyNodes(results[0].rootNodes)).toEqual([
      'Element(button, One)',
      'Text(Loaded)',
      'Element(span, Two)',
    ]);
  });

  it('should skip over TNodes that do not correspond to DOM nodes', async () => {
    @Component({
      template: `
        Before
        @defer (when false) {
          Loaded
        } @placeholder {
          @let one = 1;
          One is {{ one }}
          @let two = one + 1;
          Two is {{ two }}
        }
        After
      `,
    })
    class App {}

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    let results = getDeferBlocks(fixture.nativeElement);
    expect(results.length).toBe(1);
    expect(results[0].state).toBe('placeholder');
    expect(results[0].type).toBe(ControlFlowBlockType.Defer);
    expect(stringifyNodes(results[0].rootNodes)).toEqual(['Text(One is 1)', 'Text(Two is 2)']);

    const [block] = await fixture.getDeferBlocks();
    await block.render(DeferBlockState.Complete);
  });

  it('should return the host comment node of the currently-rendered block', () => {
    @Component({
      template: `
        @defer (when false) {
          Loaded
        }
      `,
    })
    class App {}

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    const results = getDeferBlocks(fixture.nativeElement);

    expect(results.length).toBe(1);
    expect(results[0].type).toBe(ControlFlowBlockType.Defer);
    expect(results[0].hostNode).toBeTruthy();
    expect(stringifyNodes([results[0].hostNode])).toEqual(['Comment(container)']);
  });
});

describe('getControlFlowBlocks > @for blocks', () => {
  // Use to narrow down type to `ForLoopBlockData` for `@for`-specific tests.
  function getForLoopBlocks(node: Node): ForLoopBlockData[] {
    return getControlFlowBlocks(node) as ForLoopBlockData[];
  }

  it('should get a @for block', async () => {
    @Component({
      template: `
        <section>
          @for (item of list; track $index) {
            <p>{{ item }}</p>
          }
        </section>
      `,
    })
    class App {
      list = [1, 2, 3];
    }

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    const results = getForLoopBlocks(fixture.nativeElement);

    expect(results.length).toEqual(1);
    const forLoop = results[0];
    expect(forLoop).toEqual(
      jasmine.objectContaining({
        type: ControlFlowBlockType.For,
        trackExpression: '$index',
        hasEmptyBlock: false,
      } satisfies Partial<ForLoopBlockData>),
    );
    expect(forLoop.items.length).toBe(3);
    expect(forLoop.hostNode).toBeTruthy();
  });

  it('should get a @for block with an item track expression', async () => {
    @Component({
      template: `
        <section>
          @for (item of list; track item) {
            <p>{{ item }}</p>
          }
        </section>
      `,
    })
    class App {
      list = [1, 2, 3];
    }

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    const results = getForLoopBlocks(fixture.nativeElement);

    expect(results.length).toBe(1);
    const forLoop = results[0];

    expect(forLoop.type).toBe(ControlFlowBlockType.For);
    expect(forLoop.trackExpression).toBe('item');
  });

  it('should get a @for block with a track by function', () => {
    @Component({
      template: `
        <section>
          @for (item of list; track trackFn()) {
            <p>{{ item }}</p>
          }
        </section>
      `,
    })
    class App {
      list = [1, 2, 3];
      trackFn = () => Math.random();
    }

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    const results = getForLoopBlocks(fixture.nativeElement);

    expect(results.length).toBe(1);
    const forLoop = results[0];

    expect(forLoop.type).toBe(ControlFlowBlockType.For);
    expect(forLoop.trackExpression).toBe('function');
  });

  it('should get a @for block an @empty block', () => {
    @Component({
      template: `
        <section>
          @for (item of list; track $index) {
            <p>{{ item }}</p>
          } @empty {
            <p>No items</p>
          }
        </section>
      `,
    })
    class App {
      list = [1, 2, 3];
    }

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    const results = getForLoopBlocks(fixture.nativeElement);

    expect(results.length).toBe(1);
    const forLoop = results[0];

    expect(forLoop.type).toBe(ControlFlowBlockType.For);
    expect(forLoop.hasEmptyBlock).toBe(true);
  });

  it('should get all @for blocks', () => {
    @Component({
      template: `
        <section>
          @for (item of listOne; track $index) {
            <p>{{ item }}</p>
          }
          <div>
            @for (item of listTwo; track $index) {
              <p>{{ item }}</p>
            }
            <div>
              @for (item of listThree; track $index) {
                <p>{{ item }}</p>
              }
            </div>
          </div>
        </section>
      `,
    })
    class App {
      listOne = [1, 2, 3];
      listTwo = [1, 2];
      listThree = [1];
    }

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    const results = getForLoopBlocks(fixture.nativeElement);

    expect(results.length).toBe(3);
    expect(results.map((b) => [b.type, b.items.length])).toEqual([
      [ControlFlowBlockType.For, 3],
      [ControlFlowBlockType.For, 2],
      [ControlFlowBlockType.For, 1],
    ]);
  });

  it('should get all @for blocks, including nested ones', () => {
    @Component({
      template: `
        <section>
          @for (item of listOne; track $index) {
            <p>{{ item }}</p>
            @for (item of listTwo; track $index) {
              <p>{{ item }}</p>
            }
          }
          <div>
            @for (item of listThree; track $index) {
              <p>{{ item }}</p>
            }
          </div>
        </section>
      `,
    })
    class App {
      listOne = [1, 2];
      listTwo = [1, 2, 3];
      listThree = [1];
    }

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    const results = getForLoopBlocks(fixture.nativeElement);

    expect(results.length).toBe(4);
    expect(results.map((b) => [b.type, b.items.length])).toEqual([
      [ControlFlowBlockType.For, 2],
      [ControlFlowBlockType.For, 3],
      [ControlFlowBlockType.For, 3],
      [ControlFlowBlockType.For, 1],
    ]);
  });
});

describe('getControlFlowBlocks > @boundary blocks', () => {
  // Use to narrow down type to `BoundaryBlockData` for `@boundary`-specific tests.
  function getBoundaryBlocks(node: Node): BoundaryBlockData[] {
    return getControlFlowBlocks(node) as BoundaryBlockData[];
  }

  beforeEach(() => {
    // Intercepted errors are reported to the `ErrorHandler`.
    // Use a no-op one in order to keep the test output clean.
    TestBed.configureTestingModule({
      providers: [{provide: ErrorHandler, useValue: {handleError: () => {}}}],
    });
  });

  it('should get a @boundary block', async () => {
    @Component({
      template: `
        <section>
          @boundary {
            <p>Content</p>
          } @error {
            <p>Fallback</p>
          }
        </section>
      `,
    })
    class App {}

    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();

    const results = getBoundaryBlocks(fixture.nativeElement);

    expect(results.length).toBe(1);
    expect(results[0]).toEqual(
      jasmine.objectContaining({
        type: ControlFlowBlockType.Boundary,
        error: null,
        errorBranchesCount: 1,
      } satisfies Partial<BoundaryBlockData>),
    );
    expect(stringifyNodes(results[0].rootNodes)).toEqual(['Element(p, Content)']);
    expect(stringifyNodes([results[0].hostNode])).toEqual(['Comment(container)']);
  });

  it('should get a @boundary block without @error blocks', async () => {
    @Component({
      template: `
        @boundary {
          <p>Content</p>
        }
      `,
    })
    class App {}

    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();

    const results = getBoundaryBlocks(fixture.nativeElement);

    expect(results.length).toBe(1);
    expect(results[0]).toEqual(
      jasmine.objectContaining({
        type: ControlFlowBlockType.Boundary,
        error: null,
        errorBranchesCount: 0,
      } satisfies Partial<BoundaryBlockData>),
    );
    expect(stringifyNodes(results[0].rootNodes)).toEqual(['Element(p, Content)']);
  });

  it('should expose the intercepted error and the nodes of the rendered @error block', async () => {
    @Component({
      template: `
        @boundary {
          <p>Content {{ maybeThrow() }}</p>
        } @error {
          <p>Fallback: {{ $error.message }}</p>
        }
      `,
    })
    class App {
      shouldThrow = signal(false);

      maybeThrow(): string {
        if (this.shouldThrow()) {
          throw new Error('Boundary error');
        }
        return '';
      }
    }

    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();

    const [initial] = getBoundaryBlocks(fixture.nativeElement);
    expect(initial).toEqual(
      jasmine.objectContaining({
        type: ControlFlowBlockType.Boundary,
        error: null,
        errorBranchesCount: 1,
      } satisfies Partial<BoundaryBlockData>),
    );
    expect(stringifyNodes(initial.rootNodes)).toEqual(['Element(p, Content)']);

    fixture.componentInstance.shouldThrow.set(true);
    await fixture.whenStable();

    const [errored] = getBoundaryBlocks(fixture.nativeElement);
    expect(errored.type).toBe(ControlFlowBlockType.Boundary);
    expect(errored.error).toEqual(jasmine.any(Error));
    expect(errored.error.message).toBe('Boundary error');
    expect(stringifyNodes(errored.rootNodes)).toEqual(['Element(p, Fallback: Boundary error)']);

    // The host node should be the one of the rendered `@error` block.
    expect(errored.hostNode).not.toBe(initial.hostNode);
  });

  it('should return the nodes of the @boundary block after a reset', async () => {
    @Component({
      template: `
        @boundary {
          <p>Content{{ maybeThrow() }}</p>
        } @error {
          <button (click)="$reset()">Reset</button>
        }
      `,
    })
    class App {
      shouldThrow = signal(true);

      maybeThrow(): string {
        if (this.shouldThrow()) {
          throw new Error('Boundary error');
        }
        return '';
      }
    }

    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();

    const [errored] = getBoundaryBlocks(fixture.nativeElement);
    expect(errored.error?.message).toBe('Boundary error');
    expect(stringifyNodes(errored.rootNodes)).toEqual(['Element(button, Reset)']);

    fixture.componentInstance.shouldThrow.set(false);
    fixture.nativeElement.querySelector('button').click();
    await fixture.whenStable();

    const [reset] = getBoundaryBlocks(fixture.nativeElement);
    expect(reset.error).toBeNull();
    expect(stringifyNodes(reset.rootNodes)).toEqual(['Element(p, Content)']);
    expect(reset.hostNode).not.toBe(errored.hostNode);
  });

  it('should count all @error blocks and return the nodes of the matching one', async () => {
    @Component({
      template: `
        @boundary {
          <p>Content{{ throwError() }}</p>
        } @error (let err; when isTypeError(err)) {
          <p>Type error</p>
        } @error (let err; when isRangeError(err)) {
          <p>Range error</p>
        } @error {
          <p>Generic error</p>
        }
      `,
    })
    class App {
      throwError(): string {
        throw new RangeError('Out of range');
      }

      isTypeError(e: unknown): boolean {
        return e instanceof TypeError;
      }

      isRangeError(e: unknown): boolean {
        return e instanceof RangeError;
      }
    }

    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();

    const results = getBoundaryBlocks(fixture.nativeElement);

    expect(results.length).toBe(1);
    expect(results[0].errorBranchesCount).toBe(3);
    expect(results[0].error).toEqual(jasmine.any(RangeError));
    expect(stringifyNodes(results[0].rootNodes)).toEqual(['Element(p, Range error)']);
  });

  it('should fall back to the host node of the @boundary block when no @error block matches', async () => {
    @Component({
      template: `
        @boundary {
          <p>Content{{ maybeThrow() }}</p>
        } @error (let err; when isTypeError(err)) {
          <p>Type error</p>
        }
      `,
    })
    class App {
      shouldThrow = signal(false);

      maybeThrow(): string {
        if (this.shouldThrow()) {
          throw new Error('Boundary error');
        }
        return '';
      }

      isTypeError(e: unknown): boolean {
        return e instanceof TypeError;
      }
    }

    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();

    const [initial] = getBoundaryBlocks(fixture.nativeElement);

    fixture.componentInstance.shouldThrow.set(true);
    await expectAsync(fixture.whenStable()).toBeRejectedWithError(
      /Unhandled error in @boundary fell through/,
    );

    const [errored] = getBoundaryBlocks(fixture.nativeElement);
    expect(errored.error?.message).toBe('Boundary error');
    expect(errored.errorBranchesCount).toBe(1);
    expect(errored.rootNodes).toEqual([]);
    expect(errored.hostNode).toBe(initial.hostNode);
  });

  it('should expose the tag name of the single root element of the @boundary block', async () => {
    @Component({
      selector: 'throwing-cmp',
      template: '',
    })
    class ThrowingCmp {
      constructor() {
        throw new Error('Constructor error');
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
      imports: [ThrowingCmp],
    })
    class App {}

    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();

    const results = getBoundaryBlocks(fixture.nativeElement);

    expect(results.length).toBe(1);
    expect(results[0].componentName).toBe('throwing-cmp');
    expect(results[0].error?.message).toBe('Constructor error');
    expect(stringifyNodes(results[0].rootNodes)).toEqual(['Element(p, Fallback)']);
  });

  it('should not expose a tag name when the @boundary block does not have a single root element', async () => {
    @Component({
      template: `
        @boundary {
          <p>One</p>
          <p>Two</p>
        } @error {
          <p>Fallback</p>
        }

        @boundary {
          Text
        } @error {
          <p>Fallback</p>
        }
      `,
    })
    class App {}

    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();

    const results = getBoundaryBlocks(fixture.nativeElement);

    expect(results.length).toBe(2);
    expect(results[0].componentName).toBeUndefined();
    expect(stringifyNodes(results[0].rootNodes)).toEqual(['Element(p, One)', 'Element(p, Two)']);
    expect(results[1].componentName).toBeUndefined();
    expect(stringifyNodes(results[1].rootNodes)).toEqual(['Text(Text)']);
  });

  it('should return @boundary blocks only under the specified DOM node', async () => {
    @Component({
      template: `
        <section>
          <div>
            <header>
              @boundary {
                <p>Header{{ throwError() }}</p>
              } @error {
                <p>Header fallback</p>
              }
            </header>
          </div>

          @boundary {
            <p>Section</p>
          } @error {
            <p>Section fallback</p>
          }
        </section>
      `,
    })
    class App {
      throwError(): string {
        throw new Error('Header error');
      }
    }

    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();

    const section = fixture.nativeElement.querySelector('section');
    const header = section.querySelector('header');

    const stringifyBlocks = (blocks: BoundaryBlockData[]) =>
      blocks.map((b) => [b.type, stringifyNodes(b.rootNodes)]);

    expect(stringifyBlocks(getBoundaryBlocks(section))).toEqual([
      [ControlFlowBlockType.Boundary, ['Element(p, Header fallback)']],
      [ControlFlowBlockType.Boundary, ['Element(p, Section)']],
    ]);
    expect(stringifyBlocks(getBoundaryBlocks(header))).toEqual([
      [ControlFlowBlockType.Boundary, ['Element(p, Header fallback)']],
    ]);
  });

  it('should get nested @boundary blocks', async () => {
    @Component({
      template: `
        @boundary {
          <section>
            @boundary {
              <p>Inner{{ throwError() }}</p>
            } @error {
              <p>Inner fallback</p>
            }
          </section>
        } @error (let err; when isTypeError(err)) {
          <p>Outer type error</p>
        } @error {
          <p>Outer fallback</p>
        }
      `,
    })
    class App {
      throwError(): string {
        throw new Error('Inner error');
      }

      isTypeError(e: unknown): boolean {
        return e instanceof TypeError;
      }
    }

    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();

    const [outer, inner] = getBoundaryBlocks(fixture.nativeElement);

    expect(outer).toEqual(
      jasmine.objectContaining({
        type: ControlFlowBlockType.Boundary,
        error: null,
        errorBranchesCount: 2,
      } satisfies Partial<BoundaryBlockData>),
    );
    expect(stringifyNodes(outer.rootNodes)).toEqual(['Element(section, Inner fallback)']);

    expect(inner.type).toBe(ControlFlowBlockType.Boundary);
    expect(inner.error?.message).toBe('Inner error');
    expect(inner.errorBranchesCount).toBe(1);
    expect(stringifyNodes(inner.rootNodes)).toEqual(['Element(p, Inner fallback)']);
  });

  it('should get @boundary blocks inside embedded views and child components', async () => {
    @Component({
      selector: 'child-cmp',
      template: `
        @boundary {
          <p>Child</p>
        } @error {
          <p>Child fallback</p>
        }
      `,
    })
    class Child {}

    @Component({
      template: `
        @if (true) {
          <div>
            @boundary {
              <p>Embedded</p>
            } @error {
              <p>Embedded fallback</p>
            }
          </div>
        }
        <child-cmp />
      `,
      imports: [Child],
    })
    class App {}

    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();

    const results = getBoundaryBlocks(fixture.nativeElement);

    expect(results.length).toBe(2);
    expect(results.map((b) => [b.type, stringifyNodes(b.rootNodes)])).toEqual([
      [ControlFlowBlockType.Boundary, ['Element(p, Embedded)']],
      [ControlFlowBlockType.Boundary, ['Element(p, Child)']],
    ]);
  });
});

function stringifyNodes(nodes: Node[]): string[] {
  return nodes.map((node) => {
    switch (node.nodeType) {
      case document.COMMENT_NODE:
        return `Comment(${node.textContent?.trim()})`;
      case document.ELEMENT_NODE:
        return `Element(${node.nodeName.toLowerCase()}, ${node.textContent?.trim()})`;
      case document.TEXT_NODE:
        return `Text(${node.textContent?.trim()})`;
      default:
        throw new Error('Unsupported node. Function may need to be updated.');
    }
  });
}
