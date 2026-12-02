# /out/app.ts
```ts
import { Component } from '@angular/core';
// @ts-ignore
import * as i0 from '@angular/core';

export class OuterCmp {
  buildHelper() {
    class InnerCmp {
      /** @nocollapse */
      // @ts-ignore
      static ɵfac: i0.ɵɵFactoryDeclaration<InnerCmp, never> = function InnerCmp_Factory(
        __ngFactoryType__: any,
      ): any {
        return new (__ngFactoryType__ || InnerCmp)();
      };
      /** @nocollapse */
      // @ts-ignore
      static ɵcmp: i0.ɵɵComponentDeclaration<
        InnerCmp,
        'inner',
        never,
        {},
        {},
        never,
        never,
        true,
        never
      > =
        // @ts-ignore
        /** @pureOrBreakMyCode */ i0.ɵɵdefineComponent({
          type: InnerCmp,
          selectors: [['inner']],
          decls: 2,
          vars: 0,
          consts: (): any => {
            let i18n_1;
            if (typeof ngI18nClosureMode !== 'undefined' && ngI18nClosureMode) {
              /**
               * @suppress {msgDescriptions}
               */
              const MSG_APP_TS_1 = /* @ts-ignore */ goog.getMsg('inner');
              i18n_1 = MSG_APP_TS_1;
            } else {
              /* @ts-ignore */
              i18n_1 = $localize`inner`;
            }
            return [i18n_1];
          },
          template: function InnerCmp_Template(rf: number, ctx: any): any {
            if (rf & 1) {
              i0.ɵɵelementStart(0, 'p');
              i0.ɵɵi18n(1, 0);
              i0.ɵɵelementEnd();
            }
          },
          encapsulation: 2,
        });
      static {
        (typeof ngDevMode === 'undefined' || ngDevMode) &&
          i0.ɵsetClassMetadata(
            InnerCmp,
            [
              {
                type: Component,
                args: [
                  {
                    selector: 'inner',
                    template: '<p i18n>inner</p>',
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
        i0.ɵsetClassDebugInfo(InnerCmp, {
          className: 'InnerCmp',
          filePath: 'app.ts',
          lineNumber: 13,
        });
    })();
    return InnerCmp;
  }
  /** @nocollapse */
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<OuterCmp, never> = function OuterCmp_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || OuterCmp)();
  };
  /** @nocollapse */
  // @ts-ignore
  static ɵcmp: i0.ɵɵComponentDeclaration<
    OuterCmp,
    'outer',
    never,
    {},
    {},
    never,
    never,
    true,
    never
  > =
    // @ts-ignore
    /** @pureOrBreakMyCode */ i0.ɵɵdefineComponent({
      type: OuterCmp,
      selectors: [['outer']],
      decls: 2,
      vars: 0,
      consts: (): any => {
        let i18n_0;
        if (typeof ngI18nClosureMode !== 'undefined' && ngI18nClosureMode) {
          /**
           * @suppress {msgDescriptions}
           */
          const MSG_APP_TS_0 = /* @ts-ignore */ goog.getMsg('outer');
          i18n_0 = MSG_APP_TS_0;
        } else {
          /* @ts-ignore */
          i18n_0 = $localize`outer`;
        }
        return [i18n_0];
      },
      template: function OuterCmp_Template(rf: number, ctx: any): any {
        if (rf & 1) {
          i0.ɵɵelementStart(0, 'p');
          i0.ɵɵi18n(1, 0);
          i0.ɵɵelementEnd();
        }
      },
      encapsulation: 2,
    });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        OuterCmp,
        [
          {
            type: Component,
            args: [
              {
                selector: 'outer',
                template: '<p i18n>outer</p>',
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
    i0.ɵsetClassDebugInfo(OuterCmp, { className: 'OuterCmp', filePath: 'app.ts', lineNumber: 7 });
})();

export class SecondCmp {
  /** @nocollapse */
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<SecondCmp, never> = function SecondCmp_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || SecondCmp)();
  };
  /** @nocollapse */
  // @ts-ignore
  static ɵcmp: i0.ɵɵComponentDeclaration<
    SecondCmp,
    'second',
    never,
    {},
    {},
    never,
    never,
    true,
    never
  > =
    // @ts-ignore
    /** @pureOrBreakMyCode */ i0.ɵɵdefineComponent({
      type: SecondCmp,
      selectors: [['second']],
      decls: 2,
      vars: 0,
      consts: (): any => {
        let i18n_2;
        if (typeof ngI18nClosureMode !== 'undefined' && ngI18nClosureMode) {
          /**
           * @suppress {msgDescriptions}
           */
          const MSG_APP_TS_2 = /* @ts-ignore */ goog.getMsg('second');
          i18n_2 = MSG_APP_TS_2;
        } else {
          /* @ts-ignore */
          i18n_2 = $localize`second`;
        }
        return [i18n_2];
      },
      template: function SecondCmp_Template(rf: number, ctx: any): any {
        if (rf & 1) {
          i0.ɵɵelementStart(0, 'p');
          i0.ɵɵi18n(1, 0);
          i0.ɵɵelementEnd();
        }
      },
      encapsulation: 2,
    });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        SecondCmp,
        [
          {
            type: Component,
            args: [
              {
                selector: 'second',
                template: '<p i18n>second</p>',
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
    i0.ɵsetClassDebugInfo(SecondCmp, {
      className: 'SecondCmp',
      filePath: 'app.ts',
      lineNumber: 22,
    });
})();

```