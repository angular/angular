# /tsconfig.json
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ES2022",
    "moduleResolution": "bundler",
    "declaration": true,
    "experimentalDecorators": true,
    "baseUrl": ".",
    "paths": {
      "google3/*": ["*"]
    },
    "rootDirs": ["."]
  },
  "angularCompilerOptions": {
    "workspaceName": "google3",
    "_useHostForImportGeneration": true
  },
  "files": [
    "lib/button.ts",
    "lib/button-module.ts",
    "lib/host.ts",
    "lib/default-host.ts",
    "lib/index.ts",
    "other/button.ts",
    "app.ts"
  ]
}
```

# /lib/button.ts
```ts
import { Directive } from '@angular/core';

@Directive({ selector: '[libButton]', standalone: false })
export class Button {}
```

# /lib/button-module.ts
```ts
import { NgModule } from '@angular/core';
import { Button } from './button';

@NgModule({ declarations: [Button], exports: [Button] })
export class ButtonModule {}
```

# /lib/host.ts
```ts
import { Directive } from '@angular/core';

@Directive({ selector: '[libHost]' })
export class Host {}
```

# /lib/default-host.ts
```ts
import { Directive } from '@angular/core';

@Directive({ selector: '[libDefaultHost]' })
export default class DefaultHost {}
```

# /lib/index.ts
```ts
export { ButtonModule } from './button-module';
export { Host } from './host';
```

# /other/button.ts
```ts
import { Directive } from '@angular/core';

@Directive({ selector: '[otherButton]' })
export class Button {}
```

# /app.ts
```ts
import { Component, Directive, NgModule } from '@angular/core';
import { ButtonModule, Host as RenamedHost } from 'google3/lib/index';
import DefaultHost from 'google3/lib/default-host';
import * as other from 'google3/other/button';

@Directive({ selector: '[local]', standalone: false })
export class LocalDir {}

// Host directives reached through a barrel under another name, a default import and a namespace.
@Component({
  selector: 'app-cmp',
  template: '',
  hostDirectives: [RenamedHost, DefaultHost, other.Button],
})
export class AppCmp {}

// A same-file declaration, a module reached through a barrel, and a class that shares its name
// with one the barrel's module declares.
@NgModule({
  declarations: [LocalDir],
  imports: [ButtonModule, other.Button],
  exports: [LocalDir, ButtonModule, other.Button],
})
export class AppModule {}
```
