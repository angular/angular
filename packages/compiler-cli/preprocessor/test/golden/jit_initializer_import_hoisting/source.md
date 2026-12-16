# /tsconfig.json
```json
{
  "compilerOptions": {
    "strict": true
  },
  "files": [
    "dep.ts",
    "late.ts",
    "component_initializers.ts",
    "directive_input.ts",
    "mismatched_decorator.ts",
    "type_only_core_namespace.ts",
    "already_decorated.ts",
    "existing_core_namespace.ts",
    "anonymous_class.ts",
    "no_initializers.ts"
  ]
}
```

Late `import Alias = Outer.Inner` and `import {late}` declarations written below another top-level
statement in files whose Angular classes are all `jit: true`:

- `component_initializers.ts`: named `jit: true` `@Component` with `input()`, `output()`, `model()`,
  and `viewChild()`.
- `directive_input.ts`: named `jit: true` `@Directive` with `input()`.
- `mismatched_decorator.ts`: named `jit: true` `@Component` whose `input()` carries a mismatched
  `@Output()` decorator.
- `type_only_core_namespace.ts`: existing `import type * as core from '@angular/core'` cannot be
  reused for runtime synthetic decorators.
- `already_decorated.ts`: every initializer-API member already carries a matching Angular decorator.
- `existing_core_namespace.ts`: existing value `import * as core from '@angular/core'` is reused by
  ngtsc's JIT transform, so no import is added.
- `anonymous_class.ts`: anonymous `export default class` is skipped by ngtsc's JIT transform.
- `no_initializers.ts`: `jit: true` classes with no initializer-API members.

# /dep.ts
```ts
export namespace Outer {
  export enum Inner {
    A,
  }
}
```

# /late.ts
```ts
export const late = 1;
```

# /component_initializers.ts
```ts
import { Component, input, model, output, viewChild } from '@angular/core';
import { Outer } from './dep';

export const statement = 1;
import Alias = Outer.Inner;
import { late } from './late';
export const used: [Alias, typeof late] = [Alias.A, late];

@Component({ template: '', jit: true })
export class JitCmp {
  sigInput = input(0);
  sigOutput = output<number>();
  sigModel = model(0);
  sigQuery = viewChild('ref');
}
```

# /directive_input.ts
```ts
import { Directive, input } from '@angular/core';
import { Outer } from './dep';

export const statement = 1;
import Alias = Outer.Inner;
import { late } from './late';
export const used: [Alias, typeof late] = [Alias.A, late];

@Directive({ selector: '[dir]', jit: true })
export class JitDir {
  member = input(0);
}
```

# /mismatched_decorator.ts
```ts
import { Component, Output, input } from '@angular/core';
import { Outer } from './dep';

export const statement = 1;
import Alias = Outer.Inner;
import { late } from './late';
export const used: [Alias, typeof late] = [Alias.A, late];

@Component({ template: '', jit: true })
export class MismatchedJitCmp {
  @Output() member = input(0);
}
```

# /type_only_core_namespace.ts
```ts
import type * as core from '@angular/core';
import { Component, input } from '@angular/core';
import { Outer } from './dep';

export const statement = 1;
import Alias = Outer.Inner;
import { late } from './late';
export const used: [Alias, typeof late] = [Alias.A, late];

@Component({ template: '', jit: true })
export class TypeOnlyNsJitCmp {
  member = input<core.Version | null>(null);
}
```

# /already_decorated.ts
```ts
import { Component, Input, Output, ViewChild, input, model, output, viewChild } from '@angular/core';
import { Outer } from './dep';

export const statement = 1;
import Alias = Outer.Inner;
import { late } from './late';
export const used: [Alias, typeof late] = [Alias.A, late];

@Component({ template: '', jit: true })
export class DecoratedJitCmp {
  @Input() sigInput = input(0);
  @Output() sigOutput = output<number>();
  @Input() sigModelInput = model(0);
  @Output() sigModelOutput = model(0);
  @ViewChild('ref') sigQuery = viewChild('ref');
}
```

# /existing_core_namespace.ts
```ts
import * as core from '@angular/core';
import { Outer } from './dep';

export const statement = 1;
import Alias = Outer.Inner;
import { late } from './late';
export const used: [Alias, typeof late] = [Alias.A, late];

@core.Component({ template: '', jit: true })
export class ExistingNsJitCmp {
  member = core.input(0);
}
```

# /anonymous_class.ts
```ts
import { Component, input } from '@angular/core';
import { Outer } from './dep';

export const statement = 1;
import Alias = Outer.Inner;
import { late } from './late';
export const used: [Alias, typeof late] = [Alias.A, late];

@Component({ template: '', jit: true })
export default class {
  member = input(0);
}
```

# /no_initializers.ts
```ts
import { Component, Input, NgModule } from '@angular/core';
import { Outer } from './dep';

export const statement = 1;
import Alias = Outer.Inner;
import { late } from './late';
export const used: [Alias, typeof late] = [Alias.A, late];

@Component({ template: '', jit: true })
export class PlainJitCmp {
  @Input() member = 0;
}

@NgModule({ jit: true })
export class JitModule {}
```
