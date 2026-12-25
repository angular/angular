import { Component, Pipe } from "@angular/core";
import * as i0 from "@angular/core";
function MyApp_Conditional_4_Template(rf, ctx) {
  if (rf & 1) {
    i0.ɵɵtext(0);
  }
  if (rf & 2) {
    i0.ɵɵnextContext();
    const right_r1 = i0.ɵɵreadContextLet(2);
    i0.ɵɵtextInterpolate1(" ", right_r1, " ");
  }
}
export class SplitPairPipe {
  transform(value) {
    const [left, right] = value.split(":");
    return [left, right];
  }
  static ɵfac = function SplitPairPipe_Factory(__ngFactoryType__) {
    return new (__ngFactoryType__ || SplitPairPipe)();
  };
  static ɵpipe = /*@__PURE__*/ i0.ɵɵdefinePipe({
    name: "splitPair",
    type: SplitPairPipe,
    pure: true
  });
}
(() => {
  (typeof ngDevMode === "undefined" || ngDevMode) &&
    i0.ɵsetClassMetadata(
      SplitPairPipe,
      [
        {
          type: Pipe,
          args: [
            {
              name: "splitPair"
            }
          ]
        }
      ],
      null,
      null
    );
})();
export class MyApp {
  value = "a:b";
  static ɵfac = function MyApp_Factory(__ngFactoryType__) {
    return new (__ngFactoryType__ || MyApp)();
  };
  static ɵcmp = /*@__PURE__*/ i0.ɵɵdefineComponent({
    type: MyApp,
    selectors: [["ng-component"]],
    decls: 5,
    vars: 5,
    template: function MyApp_Template(rf, ctx) {
      if (rf & 1) {
        i0.ɵɵdeclareLet(0);
        i0.ɵɵpipe(1, "splitPair");
        i0.ɵɵdeclareLet(2);
        i0.ɵɵtext(3);
        i0.ɵɵconditionalCreate(4, MyApp_Conditional_4_Template, 1, 1);
      }
      if (rf & 2) {
        const [left_r2, right_r3] = i0.ɵɵpipeBind1(1, 2, ctx.value);
        i0.ɵɵadvance(2);
        i0.ɵɵstoreLet(right_r3);
        i0.ɵɵadvance();
        i0.ɵɵtextInterpolate1(" ", left_r2, " ");
        i0.ɵɵadvance();
        i0.ɵɵconditional(true ? 4 : -1);
      }
    },
    dependencies: [SplitPairPipe],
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
    @let [left, right] = value | splitPair;
    {{left}}
    @if (true) {
      {{right}}
    }
  `,
              imports: [SplitPairPipe]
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
      filePath: "let_destructuring_with_pipe.ts",
      lineNumber: 23
    });
})();
