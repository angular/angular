# /tsconfig.json
```json
{
  "compilerOptions": {
    "strict": true
  },
  "angularCompilerOptions": {
    "annotateForClosureCompiler": true,
    "i18nUseExternalIds": false
  },
  "files": ["app.ts"]
}
```

# /app.ts
```ts
import {Component} from '@angular/core';

@Component({
  selector: 'outer',
  template: '<p i18n>outer</p>',
})
export class OuterCmp {
  buildHelper() {
    @Component({
      selector: 'inner',
      template: '<p i18n>inner</p>',
    })
    class InnerCmp {}
    return InnerCmp;
  }
}

@Component({
  selector: 'second',
  template: '<p i18n>second</p>',
})
export class SecondCmp {}
```
