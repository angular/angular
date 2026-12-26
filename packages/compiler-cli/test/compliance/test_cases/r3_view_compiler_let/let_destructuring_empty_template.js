import { Component } from "@angular/core";
import * as i0 from "@angular/core";
export class MyApp {
  getObj() {
    return {};
  }
  getArr() {
    return [];
  }
  static ɵfac = function MyApp_Factory(__ngFactoryType__) {
    return new (__ngFactoryType__ || MyApp)();
  };
  static ɵcmp = /*@__PURE__*/ i0.ɵɵdefineComponent({
    type: MyApp,
    selectors: [["ng-component"]],
    decls: 0,
    vars: 0,
    template: function MyApp_Template(rf, ctx) {
      if (rf & 2) {
        const {} = ctx.getObj();
        const [] = ctx.getArr();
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
    @let {} = getObj();
    @let [] = getArr();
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
      filePath: "let_destructuring_empty.ts",
      lineNumber: 9
    });
})();
