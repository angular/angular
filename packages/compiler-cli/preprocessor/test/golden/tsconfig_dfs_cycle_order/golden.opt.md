# /out/attribute_types.ngtypecheck.ts
```ts
/**
 * TCB for /attribute_types.ts
 * @generated
 */

import * as i0 from './attribute_types';
import * as i1 from '@angular/core';

/*tcb1*/
function _tcb1(this: i0.AttributeTypes) {
  if (true) {
  }
}

```

# /out/attribute_types.ts
```ts
import { Component } from '@angular/core';
import { Table } from './table';
// @ts-ignore
import * as i0 from '@angular/core';

export const tableRef = Table;

export class AttributeTypes {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<AttributeTypes, never> = function AttributeTypes_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || AttributeTypes)();
  };
  // @ts-ignore
  static ɵcmp: i0.ɵɵComponentDeclaration<
    AttributeTypes,
    'app-attribute-types',
    never,
    {},
    {},
    never,
    never,
    false,
    never
  > =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineComponent({
      type: AttributeTypes,
      selectors: [['app-attribute-types']],
      standalone: false,
      decls: 0,
      vars: 0,
      template: function AttributeTypes_Template(rf: number, ctx: any): any {},
      encapsulation: 2,
    });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        AttributeTypes,
        [
          {
            type: Component,
            args: [
              {
                selector: 'app-attribute-types',
                template: '',
                standalone: false,
              },
            ],
          },
        ],
        null,
        null,
      );
  }
}
((): any => {
  (typeof ngDevMode === 'undefined' || ngDevMode) &&
    i0.ɵsetClassDebugInfo(AttributeTypes, {
      className: 'AttributeTypes',
      filePath: 'attribute_types.ts',
      lineNumber: 11,
    });
})();

```

# /out/module.ts
```ts
import { NgModule } from '@angular/core';
import { AttributeTypes } from './attribute_types';
import { RowExpansion } from './row_expansion';
import { Table } from './table';
// @ts-ignore
import * as i0 from '@angular/core';

export class AppModule {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<AppModule, never> = function AppModule_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || AppModule)();
  };
  // @ts-ignore
  static ɵmod: i0.ɵɵNgModuleDeclaration<
    AppModule,
    [typeof AttributeTypes, typeof RowExpansion, typeof Table],
    never,
    never
  > =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineNgModule({ type: AppModule });
  // @ts-ignore
  static ɵinj: i0.ɵɵInjectorDeclaration<AppModule> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineInjector({});
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        AppModule,
        [
          {
            type: NgModule,
            args: [
              {
                declarations: [AttributeTypes, RowExpansion, Table],
              },
            ],
          },
        ],
        null,
        null,
      );
  }
}
(function (): any {
  (typeof ngJitMode === 'undefined' || ngJitMode) &&
    i0.ɵɵsetNgModuleScope(AppModule, { declarations: [AttributeTypes, RowExpansion, Table] });
})();
i0.ɵɵsetComponentScope(RowExpansion, [AttributeTypes], []);

```

# /out/row_expansion.ngtypecheck.ts
```ts
/**
 * TCB for /row_expansion.ts
 * @generated
 */

import * as i0 from './row_expansion';
import * as i1 from '@angular/core';

/*tcb1*/
function _tcb1(this: i0.RowExpansion) {
  if (true) {
  }
}

```

# /out/row_expansion.ts
```ts
import { Component } from '@angular/core';
// @ts-ignore
import * as i0 from '@angular/core';

export class RowExpansion {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<RowExpansion, never> = function RowExpansion_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || RowExpansion)();
  };
  // @ts-ignore
  static ɵcmp: i0.ɵɵComponentDeclaration<
    RowExpansion,
    'app-row-expansion',
    never,
    {},
    {},
    never,
    never,
    false,
    never
  > =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineComponent({
      type: RowExpansion,
      selectors: [['app-row-expansion']],
      standalone: false,
      decls: 1,
      vars: 0,
      template: function RowExpansion_Template(rf: number, ctx: any): any {
        if (rf & 1) {
          i0.ɵɵelement(0, 'app-attribute-types');
        }
      },
      encapsulation: 2,
    });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        RowExpansion,
        [
          {
            type: Component,
            args: [
              {
                selector: 'app-row-expansion',
                template: '<app-attribute-types></app-attribute-types>',
                standalone: false,
              },
            ],
          },
        ],
        null,
        null,
      );
  }
}
((): any => {
  (typeof ngDevMode === 'undefined' || ngDevMode) &&
    i0.ɵsetClassDebugInfo(RowExpansion, {
      className: 'RowExpansion',
      filePath: 'row_expansion.ts',
      lineNumber: 8,
    });
})();

```

# /out/table.ngtypecheck.ts
```ts
/**
 * TCB for /table.ts
 * @generated
 */

import * as i0 from './table';
import * as i1 from '@angular/core';

/*tcb1*/
function _tcb1(this: i0.Table) {
  if (true) {
  }
}

```

# /out/table.ts
```ts
import { Component } from '@angular/core';
// @ts-ignore
import * as i0 from '@angular/core';
// @ts-ignore
import * as i1 from './row_expansion';

export class Table {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<Table, never> = function Table_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || Table)();
  };
  // @ts-ignore
  static ɵcmp: i0.ɵɵComponentDeclaration<
    Table,
    'app-table',
    never,
    {},
    {},
    never,
    never,
    false,
    never
  > =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineComponent({
      type: Table,
      selectors: [['app-table']],
      standalone: false,
      decls: 1,
      vars: 0,
      template: function Table_Template(rf: number, ctx: any): any {
        if (rf & 1) {
          i0.ɵɵelement(0, 'app-row-expansion');
        }
      },
      dependencies: [i1.RowExpansion],
      encapsulation: 2,
    });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        Table,
        [
          {
            type: Component,
            args: [
              {
                selector: 'app-table',
                template: '<app-row-expansion></app-row-expansion>',
                standalone: false,
              },
            ],
          },
        ],
        null,
        null,
      );
  }
}
((): any => {
  (typeof ngDevMode === 'undefined' || ngDevMode) &&
    i0.ɵsetClassDebugInfo(Table, { className: 'Table', filePath: 'table.ts', lineNumber: 8 });
})();

```