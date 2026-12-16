# /out/already_decorated.ts
```ts
import {
  Component,
  Input,
  Output,
  ViewChild,
  input,
  model,
  output,
  viewChild,
} from '@angular/core';
import { Outer } from './dep';
// @ts-ignore
import * as i0 from '@angular/core';

export const statement = 1;
import Alias = Outer.Inner;
import { late } from './late';
export const used: [Alias, typeof late] = [Alias.A, late];

@Component({ template: '', jit: true })
export class DecoratedJitCmp {
  sigInput = input(
    0,
    ...((ngDevMode ? [{ debugName: 'sigInput' }] : /* istanbul ignore next */ []) as []),
  );
  sigOutput = output<number>();
  sigModelInput = model(
    0,
    ...((ngDevMode ? [{ debugName: 'sigModelInput' }] : /* istanbul ignore next */ []) as []),
  );
  sigModelOutput = model(
    0,
    ...((ngDevMode ? [{ debugName: 'sigModelOutput' }] : /* istanbul ignore next */ []) as []),
  );
  sigQuery = viewChild(
    'ref',
    ...((ngDevMode ? [{ debugName: 'sigQuery' }] : /* istanbul ignore next */ []) as []),
  );

  // @ts-ignore
  static propDecorators: any = {
    sigInput: [
      { type: Input },
      { type: i0.Input, args: [{ isSignal: true, alias: 'sigInput', required: false }] },
    ],
    sigOutput: [{ type: Output }, { type: i0.Output, args: ['sigOutput'] }],
    sigModelInput: [
      { type: Input },
      { type: i0.Input, args: [{ isSignal: true, alias: 'sigModelInput', required: false }] },
      { type: i0.Output, args: ['sigModelInputChange'] },
    ],
    sigModelOutput: [
      { type: Output },
      { type: i0.Input, args: [{ isSignal: true, alias: 'sigModelOutput', required: false }] },
      { type: i0.Output, args: ['sigModelOutputChange'] },
    ],
    sigQuery: [{ type: ViewChild, args: ['ref'] }],
  };
}

```

# /out/anonymous_class.ts
```ts
import { Component, input } from '@angular/core';
import { Outer } from './dep';

export const statement = 1;
import Alias = Outer.Inner;
import { late } from './late';
export const used: [Alias, typeof late] = [Alias.A, late];

@Component({ template: '', jit: true })
export default class {
  member = input(
    0,
    ...((ngDevMode ? [{ debugName: 'member' }] : /* istanbul ignore next */ []) as []),
  );
}

```

# /out/component_initializers.ts
```ts
import { Component, input, model, output, viewChild } from '@angular/core';
import { Outer } from './dep';
import Alias = Outer.Inner;
import { late } from './late';
// @ts-ignore
import * as i0 from '@angular/core';

export const statement = 1;
export const used: [Alias, typeof late] = [Alias.A, late];

@Component({ template: '', jit: true })
export class JitCmp {
  sigInput = input(
    0,
    ...((ngDevMode ? [{ debugName: 'sigInput' }] : /* istanbul ignore next */ []) as []),
  );
  sigOutput = output<number>();
  sigModel = model(
    0,
    ...((ngDevMode ? [{ debugName: 'sigModel' }] : /* istanbul ignore next */ []) as []),
  );
  sigQuery = viewChild(
    'ref',
    ...((ngDevMode ? [{ debugName: 'sigQuery' }] : /* istanbul ignore next */ []) as []),
  );

  // @ts-ignore
  static propDecorators: any = {
    sigInput: [{ type: i0.Input, args: [{ isSignal: true, alias: 'sigInput', required: false }] }],
    sigOutput: [{ type: i0.Output, args: ['sigOutput'] }],
    sigModel: [
      { type: i0.Input, args: [{ isSignal: true, alias: 'sigModel', required: false }] },
      { type: i0.Output, args: ['sigModelChange'] },
    ],
    sigQuery: [{ type: i0.ViewChild, args: ['ref', { isSignal: true }] }],
  };
}

```

# /out/directive_input.ts
```ts
import { Directive, input } from '@angular/core';
import { Outer } from './dep';
import Alias = Outer.Inner;
import { late } from './late';
// @ts-ignore
import * as i0 from '@angular/core';

export const statement = 1;
export const used: [Alias, typeof late] = [Alias.A, late];

@Directive({ selector: '[dir]', jit: true })
export class JitDir {
  member = input(
    0,
    ...((ngDevMode ? [{ debugName: 'member' }] : /* istanbul ignore next */ []) as []),
  );

  // @ts-ignore
  static propDecorators: any = {
    member: [{ type: i0.Input, args: [{ isSignal: true, alias: 'member', required: false }] }],
  };
}

```

# /out/existing_core_namespace.ts
```ts
import * as core from '@angular/core';
import { Outer } from './dep';
// @ts-ignore
import * as i0 from '@angular/core';

export const statement = 1;
import Alias = Outer.Inner;
import { late } from './late';
export const used: [Alias, typeof late] = [Alias.A, late];

@core.Component({ template: '', jit: true })
export class ExistingNsJitCmp {
  member = core.input(0);

  // @ts-ignore
  static propDecorators: any = {
    member: [{ type: i0.Input, args: [{ isSignal: true, alias: 'member', required: false }] }],
  };
}

```

# /out/mismatched_decorator.ts
```ts
import { Component, Output, input } from '@angular/core';
import { Outer } from './dep';
import Alias = Outer.Inner;
import { late } from './late';
// @ts-ignore
import * as i0 from '@angular/core';

export const statement = 1;
export const used: [Alias, typeof late] = [Alias.A, late];

@Component({ template: '', jit: true })
export class MismatchedJitCmp {
  member = input(
    0,
    ...((ngDevMode ? [{ debugName: 'member' }] : /* istanbul ignore next */ []) as []),
  );

  // @ts-ignore
  static propDecorators: any = {
    member: [
      { type: Output },
      { type: i0.Input, args: [{ isSignal: true, alias: 'member', required: false }] },
    ],
  };
}

```

# /out/no_initializers.ts
```ts
import { Component, Input, NgModule } from '@angular/core';
import { Outer } from './dep';
// @ts-ignore
import * as i0 from '@angular/core';

export const statement = 1;
import Alias = Outer.Inner;
import { late } from './late';
export const used: [Alias, typeof late] = [Alias.A, late];

@Component({ template: '', jit: true })
export class PlainJitCmp {
  member = 0;

  // @ts-ignore
  static propDecorators: any = { member: [{ type: Input }] };
}

@NgModule({ jit: true })
export class JitModule {}

```

# /out/type_only_core_namespace.ts
```ts
import type * as core from '@angular/core';
import { Component, input } from '@angular/core';
import { Outer } from './dep';
import Alias = Outer.Inner;
import { late } from './late';
// @ts-ignore
import * as i0 from '@angular/core';

export const statement = 1;
export const used: [Alias, typeof late] = [Alias.A, late];

@Component({ template: '', jit: true })
export class TypeOnlyNsJitCmp {
  member = input<core.Version | null>(
    null,
    ...((ngDevMode ? [{ debugName: 'member' }] : /* istanbul ignore next */ []) as []),
  );

  // @ts-ignore
  static propDecorators: any = {
    member: [{ type: i0.Input, args: [{ isSignal: true, alias: 'member', required: false }] }],
  };
}

```