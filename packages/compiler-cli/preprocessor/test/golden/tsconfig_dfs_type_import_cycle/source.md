# /tsconfig.json
```json
{
  "compilerOptions": {
    "strict": true
  },
  "angularCompilerOptions": {
    "generateExtraImportsInLocalMode": true
  },
  "files": ["entry.ts", "comp_a.ts", "comp_b.ts", "module.ts"]
}
```

# /entry.ts
```ts
import type {CompB} from './comp_b';

export type EntryRef = CompB;
```

# /comp_a.ts
```ts
import {Component} from '@angular/core';

@Component({
  selector: 'comp-a',
  template: '<comp-b></comp-b>',
  standalone: false,
})
export class CompA {}
```

# /comp_b.ts
```ts
import {Component} from '@angular/core';

@Component({
  selector: 'comp-b',
  template: '<comp-a></comp-a>',
  standalone: false,
})
export class CompB {}
```

# /module.ts
```ts
import {NgModule} from '@angular/core';
import {CompA} from './comp_a';
import {CompB} from './comp_b';

@NgModule({
  declarations: [CompA, CompB],
})
export class AppModule {}
```
