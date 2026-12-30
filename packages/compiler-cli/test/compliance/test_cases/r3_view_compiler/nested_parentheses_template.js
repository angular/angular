…
const $arrowFn0$ = (ctx, view) => () => (() => "f").call(null);
const $arrowFn1$ = (ctx, view) => () => (() => ctx.falsy) !== ctx.fallback;
const $arrowFn2$ = (ctx, view) => () => (ctx.nullVal ?? (() => "h"))();
…
if (rf & 2) {
  $i0$.ɵɵadvance();
  $i0$.ɵɵtextInterpolate((-ctx.num) ** 2);
  $i0$.ɵɵadvance(2);
  $i0$.ɵɵtextInterpolate((+ctx.num) ** 2);
  $i0$.ɵɵadvance(2);
  $i0$.ɵɵtextInterpolate((ctx.truthy && ctx.nullVal) ?? "a");
  $i0$.ɵɵadvance(2);
  $i0$.ɵɵtextInterpolate(ctx.nullVal ?? (ctx.falsy || "b"));
  $i0$.ɵɵadvance(2);
  $i0$.ɵɵtextInterpolate((ctx.truthy ? ctx.nullVal : "x") ?? "c");
  $i0$.ɵɵadvance(2);
  $i0$.ɵɵtextInterpolate(ctx.nullVal ?? (ctx.falsy ? "x" : "y"));
  $i0$.ɵɵadvance(2);
  $i0$.ɵɵtextInterpolate((ctx.nullVal ?? "ok") && "d");
  $i0$.ɵɵadvance(2);
  $i0$.ɵɵtextInterpolate((ctx.nullVal ?? ctx.falsy) || "e");
  $i0$.ɵɵadvance(2);
  $i0$.ɵɵtextInterpolate($i0$.ɵɵarrowFunction(11, $arrowFn0$, ctx)());
  $i0$.ɵɵadvance(2);
  $i0$.ɵɵtextInterpolate($i0$.ɵɵarrowFunction(12, $arrowFn1$, ctx)());
  $i0$.ɵɵadvance(2);
  $i0$.ɵɵtextInterpolate($i0$.ɵɵarrowFunction(13, $arrowFn2$, ctx)());
}
…
