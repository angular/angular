# /out/app.module.ts
```ts
import { NgModule } from '@angular/core';
import { GROUP_A, GROUP_B } from './providers';
// @ts-ignore
import * as i0 from '@angular/core';
// @ts-ignore
import * as i1 from './standalone';
// @ts-ignore
import * as i2 from './mod_b';
// @ts-ignore
import * as i3 from './mod_a';

export class AppModule {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<AppModule, never> = function AppModule_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || AppModule)();
  };
  // @ts-ignore
  static ɵmod: i0.ɵɵNgModuleDeclaration<
    AppModule,
    never,
    never,
    [typeof i1.StandaloneDir, typeof i2.ModB, typeof i1.StandaloneDir, typeof i3.ModA]
  > =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineNgModule({ type: AppModule });
  // @ts-ignore
  static ɵinj: i0.ɵɵInjectorDeclaration<AppModule> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineInjector({ imports: [i3.ModA, i2.ModB, i2.ModB, i3.ModA] });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        AppModule,
        [
          {
            type: NgModule,
            args: [
              {
                imports: [...GROUP_A, ...GROUP_B],
                exports: [...GROUP_B, ...GROUP_A],
              },
            ],
          },
        ],
        null,
        null,
      );
  }
}

```

# /out/mod_a.ts
```ts
import { NgModule } from '@angular/core';
// @ts-ignore
import * as i0 from '@angular/core';

export class ModA {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<ModA, never> = function ModA_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || ModA)();
  };
  // @ts-ignore
  static ɵmod: i0.ɵɵNgModuleDeclaration<ModA, never, never, never> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineNgModule({ type: ModA });
  // @ts-ignore
  static ɵinj: i0.ɵɵInjectorDeclaration<ModA> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineInjector({});
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(ModA, [{ type: NgModule, args: [{}] }], null, null);
  }
}

```

# /out/mod_b.ts
```ts
import { NgModule } from '@angular/core';
// @ts-ignore
import * as i0 from '@angular/core';

export class ModB {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<ModB, never> = function ModB_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || ModB)();
  };
  // @ts-ignore
  static ɵmod: i0.ɵɵNgModuleDeclaration<ModB, never, never, never> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineNgModule({ type: ModB });
  // @ts-ignore
  static ɵinj: i0.ɵɵInjectorDeclaration<ModB> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineInjector({});
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(ModB, [{ type: NgModule, args: [{}] }], null, null);
  }
}

```

# /out/standalone.ts
```ts
import { Directive } from '@angular/core';
// @ts-ignore
import * as i0 from '@angular/core';

export class StandaloneDir {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<StandaloneDir, never> = function StandaloneDir_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || StandaloneDir)();
  };
  // @ts-ignore
  static ɵdir: i0.ɵɵDirectiveDeclaration<
    StandaloneDir,
    '[standaloneDir]',
    never,
    {},
    {},
    never,
    never,
    true,
    never
  > =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineDirective({
      type: StandaloneDir,
      selectors: [['', 'standaloneDir', '']],
    });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        StandaloneDir,
        [{ type: Directive, args: [{ selector: '[standaloneDir]' }] }],
        null,
        null,
      );
  }
}

```