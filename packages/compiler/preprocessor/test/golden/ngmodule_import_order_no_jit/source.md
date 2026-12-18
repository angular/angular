# /tsconfig.json
```json
{
  "compilerOptions": {
    "strict": true
  },
  "angularCompilerOptions": {
    "onlyPublishPublicTypingsForNgModules": true,
    "supportJitMode": false
  },
  "files": ["standalone.ts", "mod_a.ts", "mod_b.ts", "providers.ts", "app.module.ts"]
}
```

# /standalone.ts
```ts
import {Directive} from '@angular/core';

@Directive({selector: '[standaloneDir]'})
export class StandaloneDir {}
```

# /mod_a.ts
```ts
import {NgModule} from '@angular/core';

@NgModule({})
export class ModA {}
```

# /mod_b.ts
```ts
import {NgModule} from '@angular/core';

@NgModule({})
export class ModB {}
```

# /providers.ts
```ts
import {ModA} from './mod_a';
import {ModB} from './mod_b';
import {StandaloneDir} from './standalone';

export const GROUP_A = [StandaloneDir, ModA];
export const GROUP_B = [StandaloneDir, ModB];
```

# /app.module.ts
```ts
import {NgModule} from '@angular/core';
import {GROUP_A, GROUP_B} from './providers';

@NgModule({
  imports: [...GROUP_A, ...GROUP_B],
  exports: [...GROUP_B, ...GROUP_A],
})
export class AppModule {}
```
