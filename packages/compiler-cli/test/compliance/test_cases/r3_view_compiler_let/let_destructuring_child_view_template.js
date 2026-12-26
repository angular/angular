import { Component } from "@angular/core";
import * as i0 from "@angular/core";
function MyApp_Conditional_3_Template(rf, ctx) {
  if (rf & 1) {
    i0.ɵɵtext(0);
  }
  if (rf & 2) {
    i0.ɵɵnextContext();
    const inChild_r2 = i0.ɵɵreadContextLet(0);
    i0.ɵɵtextInterpolate1(" ", inChild_r2, " ");
  }
}
export class MyApp {
  data = { localOnly: 1, inChild: 2, inListener: 3 };
  onClick(value) {}
  static ɵfac = function MyApp_Factory(__ngFactoryType__) {
    return new (__ngFactoryType__ || MyApp)();
  };
  static ɵcmp = /*@__PURE__*/ i0.ɵɵdefineComponent({
    type: MyApp,
    selectors: [["ng-component"]],
    decls: 5,
    vars: 4,
    consts: [[3, "click"]],
    template: function MyApp_Template(rf, ctx) {
      if (rf & 1) {
        const _r1 = i0.ɵɵgetCurrentView();
        i0.ɵɵdeclareLet(0)(1);
        i0.ɵɵtext(2);
        i0.ɵɵconditionalCreate(3, MyApp_Conditional_3_Template, 1, 1);
        i0.ɵɵdomElementStart(4, "button", 0);
        i0.ɵɵdomListener("click", function MyApp_Template_button_click_4_listener() {
          i0.ɵɵrestoreView(_r1);
          const inListener_r3 = i0.ɵɵreadContextLet(1);
          return i0.ɵɵresetView(ctx.onClick(inListener_r3));
        });
        i0.ɵɵdomElementEnd();
      }
      if (rf & 2) {
        const {
          localOnly: localOnly_r4,
          inChild: inChild_r5,
          inListener: inListener_r6
        } = ctx.data;
        i0.ɵɵstoreLet(inChild_r5);
        i0.ɵɵadvance();
        i0.ɵɵstoreLet(inListener_r6);
        i0.ɵɵadvance();
        i0.ɵɵtextInterpolate1(" ", localOnly_r4, " ");
        i0.ɵɵadvance();
        i0.ɵɵconditional(true ? 3 : -1);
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
    @let {localOnly, inChild, inListener} = data;
    {{localOnly}}
    @if (true) {
      {{inChild}}
    }
    <button (click)="onClick(inListener)"></button>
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
      filePath: "let_destructuring_child_view.ts",
      lineNumber: 13
    });
})();
