# /out/app.ngtypecheck.ts
```ts
/**
 * TCB for /app.ts
 * @generated
 */

import * as i0 from 'google3/app';
import * as i1 from '@angular/core';

/*tcb1*/
function _tcb1(this: i0.AppCmp) {
  if (true) {
  }
}

```

# /out/app.ts
```ts
import { Component, Directive, NgModule } from '@angular/core';
import { ButtonModule, Host as RenamedHost } from 'google3/lib/index';
import DefaultHost from 'google3/lib/default-host';
import * as other from 'google3/other/button';
// @ts-ignore
import * as i0 from '@angular/core';
// @ts-ignore
import * as i1 from 'google3/lib/host';
// @ts-ignore
import * as i2 from 'google3/lib/default-host';
// @ts-ignore
import * as i3 from 'google3/other/button';
// @ts-ignore
import * as i4 from 'google3/lib/button-module';

export class LocalDir {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<LocalDir, never> = function LocalDir_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || LocalDir)();
  };
  // @ts-ignore
  static ɵdir: i0.ɵɵDirectiveDeclaration<
    LocalDir,
    '[local]',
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
      type: LocalDir,
      selectors: [['', 'local', '']],
      standalone: false,
    });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        LocalDir,
        [{ type: Directive, args: [{ selector: '[local]', standalone: false }] }],
        null,
        null,
      );
  }
}

// Host directives reached through a barrel under another name, a default import and a namespace.
export class AppCmp {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<AppCmp, never> = function AppCmp_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || AppCmp)();
  };
  // @ts-ignore
  static ɵcmp: i0.ɵɵComponentDeclaration<
    AppCmp,
    'app-cmp',
    never,
    {},
    {},
    never,
    never,
    true,
    [
      { directive: typeof i1.Host; inputs: {}; outputs: {} },
      { directive: typeof i2.default; inputs: {}; outputs: {} },
      { directive: typeof i3.Button; inputs: {}; outputs: {} },
    ]
  > =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineComponent({
      type: AppCmp,
      selectors: [['app-cmp']],
      features: [i0.ɵɵHostDirectivesFeature([RenamedHost, DefaultHost, other.Button])],
      decls: 0,
      vars: 0,
      template: function AppCmp_Template(rf: number, ctx: any): any {},
      encapsulation: 2,
    });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        AppCmp,
        [
          {
            type: Component,
            args: [
              {
                selector: 'app-cmp',
                template: '',
                hostDirectives: [RenamedHost, DefaultHost, other.Button],
              },
            ],
          },
        ],
        null,
        null,
      );
  }
}
((): any => {
  (typeof ngDevMode === 'undefined' || ngDevMode) &&
    i0.ɵsetClassDebugInfo(AppCmp, { className: 'AppCmp', filePath: 'app.ts', lineNumber: 15 });
})();

// A same-file declaration, a module reached through a barrel, and a class that shares its name
// with one the barrel's module declares.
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
    [typeof LocalDir],
    [typeof i4.ButtonModule, typeof i3.Button],
    [typeof LocalDir, typeof i4.ButtonModule, typeof i3.Button]
  > =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineNgModule({ type: AppModule });
  // @ts-ignore
  static ɵinj: i0.ɵɵInjectorDeclaration<AppModule> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineInjector({ imports: [ButtonModule, ButtonModule] });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        AppModule,
        [
          {
            type: NgModule,
            args: [
              {
                declarations: [LocalDir],
                imports: [ButtonModule, other.Button],
                exports: [LocalDir, ButtonModule, other.Button],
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
      declarations: [LocalDir],
      imports: [ButtonModule, other.Button],
      exports: [LocalDir, ButtonModule, other.Button],
    });
})();

```

# /out/lib/button-module.ts
```ts
import { NgModule } from '@angular/core';
import { Button } from './button';
// @ts-ignore
import * as i0 from '@angular/core';
// @ts-ignore
import * as i1 from 'google3/lib/button';

export class ButtonModule {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<ButtonModule, never> = function ButtonModule_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || ButtonModule)();
  };
  // @ts-ignore
  static ɵmod: i0.ɵɵNgModuleDeclaration<
    ButtonModule,
    [typeof i1.Button],
    never,
    [typeof i1.Button]
  > =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineNgModule({ type: ButtonModule });
  // @ts-ignore
  static ɵinj: i0.ɵɵInjectorDeclaration<ButtonModule> =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineInjector({});
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        ButtonModule,
        [{ type: NgModule, args: [{ declarations: [Button], exports: [Button] }] }],
        null,
        null,
      );
  }
}
(function (): any {
  (typeof ngJitMode === 'undefined' || ngJitMode) &&
    i0.ɵɵsetNgModuleScope(ButtonModule, { declarations: [Button], exports: [Button] });
})();

```

# /out/lib/button.ts
```ts
import { Directive } from '@angular/core';
// @ts-ignore
import * as i0 from '@angular/core';

export class Button {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<Button, never> = function Button_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || Button)();
  };
  // @ts-ignore
  static ɵdir: i0.ɵɵDirectiveDeclaration<
    Button,
    '[libButton]',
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
      type: Button,
      selectors: [['', 'libButton', '']],
      standalone: false,
    });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        Button,
        [{ type: Directive, args: [{ selector: '[libButton]', standalone: false }] }],
        null,
        null,
      );
  }
}

```

# /out/lib/default-host.ts
```ts
import { Directive } from '@angular/core';
// @ts-ignore
import * as i0 from '@angular/core';

export default class DefaultHost {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<DefaultHost, never> = function DefaultHost_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || DefaultHost)();
  };
  // @ts-ignore
  static ɵdir: i0.ɵɵDirectiveDeclaration<
    DefaultHost,
    '[libDefaultHost]',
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
      type: DefaultHost,
      selectors: [['', 'libDefaultHost', '']],
    });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        DefaultHost,
        [{ type: Directive, args: [{ selector: '[libDefaultHost]' }] }],
        null,
        null,
      );
  }
}

```

# /out/lib/host.ts
```ts
import { Directive } from '@angular/core';
// @ts-ignore
import * as i0 from '@angular/core';

export class Host {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<Host, never> = function Host_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || Host)();
  };
  // @ts-ignore
  static ɵdir: i0.ɵɵDirectiveDeclaration<
    Host,
    '[libHost]',
    never,
    {},
    {},
    never,
    never,
    true,
    never
  > =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineDirective({ type: Host, selectors: [['', 'libHost', '']] });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        Host,
        [{ type: Directive, args: [{ selector: '[libHost]' }] }],
        null,
        null,
      );
  }
}

```

# /out/other/button.ts
```ts
import { Directive } from '@angular/core';
// @ts-ignore
import * as i0 from '@angular/core';

export class Button {
  // @ts-ignore
  static ɵfac: i0.ɵɵFactoryDeclaration<Button, never> = function Button_Factory(
    __ngFactoryType__: any,
  ): any {
    return new (__ngFactoryType__ || Button)();
  };
  // @ts-ignore
  static ɵdir: i0.ɵɵDirectiveDeclaration<
    Button,
    '[otherButton]',
    never,
    {},
    {},
    never,
    never,
    true,
    never
  > =
    // @ts-ignore
    /*@__PURE__*/ i0.ɵɵdefineDirective({ type: Button, selectors: [['', 'otherButton', '']] });
  static {
    (typeof ngDevMode === 'undefined' || ngDevMode) &&
      i0.ɵsetClassMetadata(
        Button,
        [{ type: Directive, args: [{ selector: '[otherButton]' }] }],
        null,
        null,
      );
  }
}

```