# /out/consumer.ngtypecheck.ts
```ts
/**
 * TCB for /consumer.ts
 * @generated
 */

import * as i0 from 'google3/consumer';
import * as i1 from '@angular/core';

/*tcb1*/
function _tcb1(this: i0.ConsumerComponent) {
  if (true) {
  }
}

```

# /out/consumer.ts
```ts
import { Component } from '@angular/core';
import { UpstreamModule } from 'google3/my/upstream/upstream-module';
// @ts-ignore
import * as i0 from '@angular/core';

export class ConsumerComponent {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<ConsumerComponent, never> =
    function ConsumerComponent_Factory(__ngFactoryType__: any): any {
      return new (__ngFactoryType__ || ConsumerComponent)();
    };
  // @ts-ignore
  static ɵcmp: i0.ɵɵComponentDeclaration<
    ConsumerComponent,
    'consumer-cmp',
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
      type: ConsumerComponent,
      selectors: [['consumer-cmp']],
      decls: 1,
      vars: 0,
      consts: [['dirA', '']],
      template: function ConsumerComponent_Template(rf: number, ctx: any): any {
        if (rf & 1) {
          i0.ɵɵelement(0, 'div', 0);
        }
      },
      dependencies: [UpstreamModule],
      encapsulation: 2,
    });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        ConsumerComponent,
        [
          {
            type: Component,
            args: [
              {
                selector: 'consumer-cmp',
                template: '<div dirA></div>',
                imports: [UpstreamModule],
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
    i0.ɵsetClassDebugInfo(ConsumerComponent, {
      className: 'ConsumerComponent',
      filePath: 'consumer.ts',
      lineNumber: 9,
    });
})();

```

# /out/my/upstream/upstream-module.ts
```ts
import { Directive, NgModule } from '@angular/core';
// @ts-ignore
import * as i0 from '@angular/core';

class DirectiveA {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<DirectiveA, never> = function DirectiveA_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || DirectiveA)();
  };
  // @ts-ignore
  static ɵdir: i0.ɵɵDirectiveDeclaration<
    DirectiveA,
    '[dirA]',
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
      type: DirectiveA,
      selectors: [['', 'dirA', '']],
      standalone: false,
    });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        DirectiveA,
        [
          {
            type: Directive,
            args: [
              {
                selector: '[dirA]',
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

export class UpstreamModule {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<UpstreamModule, never> = function UpstreamModule_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || UpstreamModule)();
  };
  // @ts-ignore
  static ɵmod: i0.ɵɵNgModuleDeclaration<
    UpstreamModule,
    [typeof DirectiveA],
    never,
    [typeof DirectiveA]
  > =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineNgModule({ type: UpstreamModule });
  // @ts-ignore
  static ɵinj: i0.ɵɵInjectorDeclaration<UpstreamModule> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineInjector({});
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        UpstreamModule,
        [
          {
            type: NgModule,
            args: [
              {
                declarations: [DirectiveA],
                exports: [DirectiveA],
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
    i0.ɵɵsetNgModuleScope(UpstreamModule, { declarations: [DirectiveA], exports: [DirectiveA] });
})();

```

# /tsconfig.ngdiag.json
```json
{
  "tsconfigPath": "/tsconfig.json",
  "diagnostics": [
    {
      "filePath": "/consumer.ts",
      "category": "error",
      "code": 3004,
      "messageText": "Unable to import symbol DirectiveA. The symbol DirectiveA is not exported from /my/upstream/upstream-module.ts.",
      "span": {
        "start": 232,
        "end": 249
      }
    }
  ]
}

```