import { Component } from "@angular/core";
import * as i0 from "@angular/core";
export class MyApp {
  data = { a: 1, b: "two", "str-key": true, 0: "zero" };
  static ɵfac = function MyApp_Factory(__ngFactoryType__) {
    return new (__ngFactoryType__ || MyApp)();
  };
  static ɵcmp = /*@__PURE__*/ i0.ɵɵdefineComponent({
    type: MyApp,
    selectors: [["ng-component"]],
    decls: 1,
    vars: 4,
    template: function MyApp_Template(rf, ctx) {
      if (rf & 1) {
        i0.ɵɵtext(0);
      }
      if (rf & 2) {
        const { a: a_r1, b: renamed_r2, "str-key": strVal_r3, "0": zeroVal_r4 } = ctx.data;
        i0.ɵɵtextInterpolate4(" ", a_r1, " ", renamed_r2, " ", strVal_r3, " ", zeroVal_r4, " ");
      }
    },
    encapsulation: 2
  });
}
(() => {
  (typeof ngDevMode === "undefined" || ngDevMode) &&
    i0.ɵsetClassMetadata(
      MyApp,
      [
        {
          type: Component,
          args: [
            {
              template: `
    @let {a, b: renamed, 'str-key': strVal, 0: zeroVal} = data;
    {{a}} {{renamed}} {{strVal}} {{zeroVal}}
  `
            }
          ]
        }
      ],
      null,
      null
    );
})();
(() => {
  (typeof ngDevMode === "undefined" || ngDevMode) &&
    i0.ɵsetClassDebugInfo(MyApp, {
      className: "MyApp",
      filePath: "let_destructuring_object.ts",
      lineNumber: 9
    });
})();
