# /tsconfig.json
```json
{
  "compilerOptions": {
    "strict": true
  },
  "files": ["attribute_types.ts", "row_expansion.ts", "table.ts", "module.ts"]
}
```

# /attribute_types.ts
```ts
import {Component} from '@angular/core';
import {Table} from './table';

export const tableRef = Table;

@Component({
  selector: 'app-attribute-types',
  template: '',
  standalone: false,
})
export class AttributeTypes {}
```

# /row_expansion.ts
```ts
import {Component} from '@angular/core';

@Component({
  selector: 'app-row-expansion',
  template: '<app-attribute-types></app-attribute-types>',
  standalone: false,
})
export class RowExpansion {}
```

# /table.ts
```ts
import {Component} from '@angular/core';

@Component({
  selector: 'app-table',
  template: '<app-row-expansion></app-row-expansion>',
  standalone: false,
})
export class Table {}
```

# /module.ts
```ts
import {NgModule} from '@angular/core';
import {AttributeTypes} from './attribute_types';
import {RowExpansion} from './row_expansion';
import {Table} from './table';

@NgModule({
  declarations: [AttributeTypes, RowExpansion, Table],
})
export class AppModule {}
```
