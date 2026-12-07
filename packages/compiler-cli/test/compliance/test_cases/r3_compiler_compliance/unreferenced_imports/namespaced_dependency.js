import { Component, ViewChild } from "@angular/core";
import { LibDirective, LibModule } from "library";
import * as i0 from "@angular/core";
import * as i1 from "library";
…
export class MyCmp {
  dir;
  static ɵfac = function MyCmp_Factory(__ngFactoryType__) {
    return new (__ngFactoryType__ || MyCmp)();
  };
  static ɵcmp = /*@__PURE__*/ i0.ɵɵdefineComponent({
    type: MyCmp,
    selectors: [["my-cmp"]],
    viewQuery: function MyCmp_Query(rf, ctx) {
      if (rf & 1) {
        i0.ɵɵviewQuery(_c0, 5);
      }
      if (rf & 2) {
        let _t;
        i0.ɵɵqueryRefresh((_t = i0.ɵɵloadQuery())) && (ctx.dir = _t.first);
      }
    },
    decls: 2,
    vars: 0,
    consts: [["dir", ""]],
    template: function MyCmp_Template(rf, ctx) {
      if (rf & 1) {
        i0.ɵɵelement(0, "lib-dir", null, 0);
      }
    },
    dependencies: [LibModule, i1.LibDirective],
    encapsulation: 2
  });
}
(() => {
  (typeof ngDevMode === "undefined" || ngDevMode) &&
    i0.ɵsetClassMetadata(
      MyCmp,
      [
        {
          type: Component,
          args: [
            {
              selector: "my-cmp",
              template: "<lib-dir #dir></lib-dir>",
              imports: [LibModule]
            }
          ]
        }
      ],
      null,
      {
        dir: [
          {
            type: ViewChild,
            args: ["dir"]
          }
        ]
      }
    );
})();
(() => {
  (typeof ngDevMode === "undefined" || ngDevMode) &&
    i0.ɵsetClassDebugInfo(MyCmp, {
      className: "MyCmp",
      filePath: "namespaced_dependency.ts",
      lineNumber: 12
    });
})();
