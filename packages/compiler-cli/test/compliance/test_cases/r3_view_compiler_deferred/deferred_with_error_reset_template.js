import { Component } from "@angular/core";
import * as i0 from "@angular/core";
const MyApp_Defer_2_DepsFn = () => [
  /* @ts-ignore */ import("./deferred_with_error_reset_dep").then(m => m.ErrorResetCmp)
];
function MyApp_Defer_0_Template(rf, ctx) {
  if (rf & 1) {
    i0.ɵɵelement(0, "error-reset-cmp");
  }
}
function MyApp_DeferError_1_Template(rf, ctx) {
  if (rf & 1) {
    const _r1 = i0.ɵɵgetCurrentView();
    i0.ɵɵelementStart(0, "button", 0);
    i0.ɵɵlistener("click", function MyApp_DeferError_1_Template_button_click_0_listener() {
      const ctx_r1 = i0.ɵɵrestoreView(_r1);
      return i0.ɵɵresetView(ctx_r1.$reset());
    });
    i0.ɵɵtext(1, "Try again");
    i0.ɵɵelementEnd();
    i0.ɵɵelementStart(2, "button", 0);
    i0.ɵɵlistener("click", function MyApp_DeferError_1_Template_button_click_2_listener() {
      const ctx_r2 = i0.ɵɵrestoreView(_r1);
      return i0.ɵɵresetView(ctx_r2.$reset());
    });
    i0.ɵɵtext(3, "Again");
    i0.ɵɵelementEnd();
  }
}
export class MyApp {
  static ɵfac = function MyApp_Factory(__ngFactoryType__) {
    return new (__ngFactoryType__ || MyApp)();
  };
  static ɵcmp = /*@__PURE__*/ i0.ɵɵdefineComponent({
    type: MyApp,
    selectors: [["ng-component"]],
    decls: 4,
    vars: 0,
    consts: [[3, "click"]],
    template: function MyApp_Template(rf, ctx) {
      if (rf & 1) {
        i0.ɵɵdomTemplate(0, MyApp_Defer_0_Template, 1, 0)(1, MyApp_DeferError_1_Template, 4, 0);
        i0.ɵɵdefer(
          2,
          0,
          MyApp_Defer_2_DepsFn,
          null,
          null,
          1,
          null,
          null,
          null,
          null,
          i0.ɵɵdeferCreateErrorContext
        );
        i0.ɵɵdeferOnIdle();
      }
    },
    encapsulation: 2
  });
}
(() => {
  (typeof ngDevMode === "undefined" || ngDevMode) &&
    i0.ɵsetClassMetadataAsync(
      MyApp,
      () => [
        /* @ts-ignore */ import("./deferred_with_error_reset_dep").then(m => m.ErrorResetCmp)
      ],
      ErrorResetCmp => {
        i0.ɵsetClassMetadata(
          MyApp,
          [
            {
              type: Component,
              args: [
                {
                  imports: [ErrorResetCmp],
                  template: `
    @defer {
      <error-reset-cmp />
    } @error (let again = $reset) {
      <button (click)="$reset()">Try again</button>
      <button (click)="again()">Again</button>
    }
  `
                }
              ]
            }
          ],
          null,
          null
        );
      }
    );
})();
(() => {
  (typeof ngDevMode === "undefined" || ngDevMode) &&
    i0.ɵsetClassDebugInfo(MyApp, {
      className: "MyApp",
      filePath: "deferred_with_error_reset.ts",
      lineNumber: 15
    });
})();
