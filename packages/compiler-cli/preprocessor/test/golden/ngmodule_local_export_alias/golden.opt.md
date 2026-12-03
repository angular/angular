# /out/app.component.ngtypecheck.ts
```ts
/**
 * TCB for /app.component.ts
 * @generated
 */

import * as i0 from './app.component';
import * as i1 from '@angular/core';

/*tcb1*/
function _tcb1(this: i0.AppComponent) {
  if (true) {
  }
}

```

# /out/app.component.ts
```ts
import { Component } from '@angular/core';
import { MatLegacyRippleModule } from '@angular/material/legacy-core';
import { AliasedLocalModule } from './local_alias';
// @ts-ignore
import * as i0 from '@angular/core';
// @ts-ignore
import * as i1 from '@angular/material/legacy-core';
// @ts-ignore
import * as i2 from './local_dir';

export class AppComponent {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<AppComponent, never> = function AppComponent_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || AppComponent)();
  };
  // @ts-ignore
  static ɵcmp: i0.ɵɵComponentDeclaration<
    AppComponent,
    'app-root',
    never,
    {},
    {},
    never,
    never,
    true,
    never
  > =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineComponent({
      type: AppComponent,
      selectors: [['app-root']],
      decls: 1,
      vars: 0,
      consts: [['mat-ripple', '', 'local-dir', '']],
      template: function AppComponent_Template(rf: number, ctx: any): any {
        if (rf & 1) {
          i0.ɵɵelement(0, 'div', 0);
        }
      },
      dependencies: [MatLegacyRippleModule, i1.MatRipple, AliasedLocalModule, i2.LocalDir],
      encapsulation: 2,
    });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        AppComponent,
        [
          {
            type: Component,
            args: [
              {
                selector: 'app-root',
                template: '<div mat-ripple local-dir></div>',
                imports: [MatLegacyRippleModule, AliasedLocalModule],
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
    i0.ɵsetClassDebugInfo(AppComponent, {
      className: 'AppComponent',
      filePath: 'app.component.ts',
      lineNumber: 10,
    });
})();

```

# /out/internal_module.ts
```ts
import { NgModule } from '@angular/core';
import { LocalDir } from './local_dir';
// @ts-ignore
import * as i0 from '@angular/core';
// @ts-ignore
import type * as i1 from './local_dir';

export class InternalLocalModule {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<InternalLocalModule, never> =
    function InternalLocalModule_Factory(__ngFactoryType__: any): any {
      return new (__ngFactoryType__ || InternalLocalModule)();
    };
  // @ts-ignore
  static ɵmod: i0.ɵɵNgModuleDeclaration<
    InternalLocalModule,
    [typeof i1.LocalDir],
    never,
    [typeof i1.LocalDir]
  > =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineNgModule({ type: InternalLocalModule });
  // @ts-ignore
  static ɵinj: i0.ɵɵInjectorDeclaration<InternalLocalModule> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineInjector({});
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        InternalLocalModule,
        [
          {
            type: NgModule,
            args: [
              {
                declarations: [LocalDir],
                exports: [LocalDir],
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
    i0.ɵɵsetNgModuleScope(InternalLocalModule, { declarations: [LocalDir], exports: [LocalDir] });
})();

```

# /out/local_dir.ts
```ts
import { Directive } from '@angular/core';
// @ts-ignore
import * as i0 from '@angular/core';

export class LocalDir {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<LocalDir, never> = function LocalDir_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || LocalDir)();
  };
  // @ts-ignore
  static ɵdir: i0.ɵɵDirectiveDeclaration<
    LocalDir,
    '[local-dir]',
    never,
    {},
    {},
    never,
    never,
    false,
    never
  > =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineDirective({
      type: LocalDir,
      selectors: [['', 'local-dir', '']],
      standalone: false,
    });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        LocalDir,
        [
          {
            type: Directive,
            args: [
              {
                selector: '[local-dir]',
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

```