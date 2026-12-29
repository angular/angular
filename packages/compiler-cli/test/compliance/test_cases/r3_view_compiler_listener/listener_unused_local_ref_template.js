import { Component } from "@angular/core";
import * as i0 from "@angular/core";
export class TestCmp {
  noop() {}
  static ɵfac = function TestCmp_Factory(__ngFactoryType__) {
    return new (__ngFactoryType__ || TestCmp)();
  };
  static ɵcmp = /*@__PURE__*/ i0.ɵɵdefineComponent({
    type: TestCmp,
    selectors: [["ng-component"]],
    decls: 4,
    vars: 1,
    consts: [
      ["foo", ""],
      [3, "click"]
    ],
    template: function TestCmp_Template(rf, ctx) {
      if (rf & 1) {
        i0.ɵɵdomElement(0, "input", null, 0);
        i0.ɵɵdomElementStart(2, "button", 1);
        i0.ɵɵdomListener("click", function TestCmp_Template_button_click_2_listener() {
          ctx.noop();
          return ctx.noop();
        });
        i0.ɵɵdomElementEnd();
        i0.ɵɵtext(3);
      }
      if (rf & 2) {
        const foo_r1 = i0.ɵɵreference(1);
        i0.ɵɵadvance(3);
        i0.ɵɵtextInterpolate1(" ", foo_r1.value, " ");
      }
    },
    encapsulation: 2
  });
}
(() => {
  (typeof ngDevMode === "undefined" || ngDevMode) &&
    i0.ɵsetClassMetadata(
      TestCmp,
      [
        {
          type: Component,
          args: [
            {
              template: `
    <input #foo>
    <button (click)="noop(); noop()"></button>
    {{foo.value}}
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
    i0.ɵsetClassDebugInfo(TestCmp, {
      className: "TestCmp",
      filePath: "listener_unused_local_ref.ts",
      lineNumber: 10
    });
})();
