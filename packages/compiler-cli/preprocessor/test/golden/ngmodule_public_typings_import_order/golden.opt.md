# /out/app.module.ts
```ts
import { NgModule } from '@angular/core';
import { A_GROUP, B_GROUP, DECL_GROUP } from './providers';
// @ts-ignore
import * as i0 from '@angular/core';
// @ts-ignore
import * as i1 from './decl';
// @ts-ignore
import * as i2 from './dir_a';
// @ts-ignore
import * as i3 from './extra.module';
// @ts-ignore
import * as i4 from './dir_b';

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
    [typeof i1.DeclDir],
    never,
    [typeof i4.DirB, typeof i2.DirA, typeof i3.ExtraModule, typeof i1.DeclDir]
  > =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineNgModule({ type: AppModule });
  // @ts-ignore
  static ɵinj: i0.ɵɵInjectorDeclaration<AppModule> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineInjector({ imports: [i3.ExtraModule, i3.ExtraModule] });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        AppModule,
        [
          {
            type: NgModule,
            args: [
              {
                declarations: [...DECL_GROUP],
                imports: [...A_GROUP, ...B_GROUP],
                exports: [...B_GROUP, ...A_GROUP, ...DECL_GROUP],
              },
            ],
          },
        ],
        null,
        null,
      );
  }
}
(function (): any {
  (typeof ngJitMode === 'undefined' || ngJitMode) &&
    i0.ɵɵsetNgModuleScope(AppModule, {
      declarations: [i1.DeclDir],
      imports: [i2.DirA, i3.ExtraModule, i4.DirB],
      exports: [i4.DirB, i2.DirA, i3.ExtraModule, i1.DeclDir],
    });
})();

```

# /out/decl.ts
```ts
import { Directive } from '@angular/core';
// @ts-ignore
import * as i0 from '@angular/core';

export class DeclDir {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<DeclDir, never> = function DeclDir_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || DeclDir)();
  };
  // @ts-ignore
  static ɵdir: i0.ɵɵDirectiveDeclaration<
    DeclDir,
    '[declDir]',
    never,
    {},
    {},
    never,
    never,
    false,
    never
  > =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineDirective({
      type: DeclDir,
      selectors: [['', 'declDir', '']],
      standalone: false,
    });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        DeclDir,
        [{ type: Directive, args: [{ selector: '[declDir]', standalone: false }] }],
        null,
        null,
      );
  }
}

```

# /out/dir_a.ts
```ts
import { Directive } from '@angular/core';
// @ts-ignore
import * as i0 from '@angular/core';

export class DirA {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<DirA, never> = function DirA_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || DirA)();
  };
  // @ts-ignore
  static ɵdir: i0.ɵɵDirectiveDeclaration<DirA, '[dirA]', never, {}, {}, never, never, true, never> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineDirective({ type: DirA, selectors: [['', 'dirA', '']] });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(DirA, [{ type: Directive, args: [{ selector: '[dirA]' }] }], null, null);
  }
}

```

# /out/dir_b.ts
```ts
import { Directive } from '@angular/core';
// @ts-ignore
import * as i0 from '@angular/core';

export class DirB {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<DirB, never> = function DirB_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || DirB)();
  };
  // @ts-ignore
  static ɵdir: i0.ɵɵDirectiveDeclaration<DirB, '[dirB]', never, {}, {}, never, never, true, never> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineDirective({ type: DirB, selectors: [['', 'dirB', '']] });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(DirB, [{ type: Directive, args: [{ selector: '[dirB]' }] }], null, null);
  }
}

```

# /out/extra.module.ts
```ts
import { NgModule } from '@angular/core';
// @ts-ignore
import * as i0 from '@angular/core';

export class ExtraModule {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<ExtraModule, never> = function ExtraModule_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || ExtraModule)();
  };
  // @ts-ignore
  static ɵmod: i0.ɵɵNgModuleDeclaration<ExtraModule, never, never, never> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineNgModule({ type: ExtraModule });
  // @ts-ignore
  static ɵinj: i0.ɵɵInjectorDeclaration<ExtraModule> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineInjector({});
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(ExtraModule, [{ type: NgModule, args: [{}] }], null, null);
  }
}

```

# /out/multi_class.ts
```ts
import { NgModule } from '@angular/core';
import { DirB as LocalDir } from './dir_b';
import { A_GROUP, B_GROUP } from './providers';
// @ts-ignore
import * as i0 from '@angular/core';
// @ts-ignore
import * as i1 from './dir_a';
// @ts-ignore
import * as i2 from './extra.module';
// @ts-ignore
import * as i3 from './dir_b';

export class FirstModule {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<FirstModule, never> = function FirstModule_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || FirstModule)();
  };
  // @ts-ignore
  static ɵmod: i0.ɵɵNgModuleDeclaration<FirstModule, never, never, [typeof i3.DirB]> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineNgModule({ type: FirstModule });
  // @ts-ignore
  static ɵinj: i0.ɵɵInjectorDeclaration<FirstModule> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineInjector({});
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        FirstModule,
        [
          {
            type: NgModule,
            args: [
              {
                imports: [LocalDir],
                exports: [LocalDir],
              },
            ],
          },
        ],
        null,
        null,
      );
  }
}
(function (): any {
  (typeof ngJitMode === 'undefined' || ngJitMode) &&
    i0.ɵɵsetNgModuleScope(FirstModule, { imports: [LocalDir], exports: [LocalDir] });
})();

export class SecondModule {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<SecondModule, never> = function SecondModule_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || SecondModule)();
  };
  // @ts-ignore
  static ɵmod: i0.ɵɵNgModuleDeclaration<SecondModule, never, never, never> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineNgModule({ type: SecondModule });
  // @ts-ignore
  static ɵinj: i0.ɵɵInjectorDeclaration<SecondModule> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineInjector({ imports: [i2.ExtraModule] });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        SecondModule,
        [
          {
            type: NgModule,
            args: [
              {
                imports: [...A_GROUP, ...B_GROUP],
              },
            ],
          },
        ],
        null,
        null,
      );
  }
}
(function (): any {
  (typeof ngJitMode === 'undefined' || ngJitMode) &&
    i0.ɵɵsetNgModuleScope(SecondModule, { imports: [i1.DirA, i2.ExtraModule, i3.DirB] });
})();

```