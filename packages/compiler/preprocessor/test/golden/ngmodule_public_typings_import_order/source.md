# /tsconfig.json
```json
{
  "compilerOptions": {
    "strict": true
  },
  "angularCompilerOptions": {
    "onlyPublishPublicTypingsForNgModules": true
  },
  "files": [
    "decl.ts",
    "dir_a.ts",
    "dir_b.ts",
    "extra.module.ts",
    "providers.ts",
    "app.module.ts",
    "multi_class.ts"
  ]
}
```

# /decl.ts
```ts
import {Directive} from '@angular/core';

@Directive({selector: '[declDir]', standalone: false})
export class DeclDir {}
```

# /dir_a.ts
```ts
import {Directive} from '@angular/core';

@Directive({selector: '[dirA]'})
export class DirA {}
```

# /dir_b.ts
```ts
import {Directive} from '@angular/core';

@Directive({selector: '[dirB]'})
export class DirB {}
```

# /extra.module.ts
```ts
import {NgModule} from '@angular/core';

@NgModule({})
export class ExtraModule {}
```

# /providers.ts
```ts
import {DeclDir} from './decl';
import {DirA} from './dir_a';
import {DirB} from './dir_b';
import {ExtraModule} from './extra.module';

export const DECL_GROUP = [DeclDir];
export const A_GROUP = [DirA, ExtraModule];
export const B_GROUP = [DirB];
```

# /app.module.ts
```ts
import {NgModule} from '@angular/core';
import {A_GROUP, B_GROUP, DECL_GROUP} from './providers';

@NgModule({
  declarations: [...DECL_GROUP],
  imports: [...A_GROUP, ...B_GROUP],
  exports: [...B_GROUP, ...A_GROUP, ...DECL_GROUP],
})
export class AppModule {}
```

# /multi_class.ts
```ts
import {NgModule} from '@angular/core';
import {DirB as LocalDir} from './dir_b';
import {A_GROUP, B_GROUP} from './providers';

@NgModule({
  imports: [LocalDir],
  exports: [LocalDir],
})
export class FirstModule {}

@NgModule({
  imports: [...A_GROUP, ...B_GROUP],
})
export class SecondModule {}
```
