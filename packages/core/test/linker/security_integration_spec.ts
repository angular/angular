/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {computeMsgId} from '@angular/compiler';
import {clearTranslations, loadTranslations} from '@angular/localize';
import {DomSanitizer} from '@angular/platform-browser';
import {Component, Directive, HostBinding, Input, NO_ERRORS_SCHEMA, signal} from '../../src/core';
import {ComponentFixture, getTestBed, TestBed} from '../../testing';

@Component({
  template: '',
})
class SecuredComponent {
  ctxProp: any = 'some value';
}

@Directive({
  selector: '[onPrefixedProp]',
})
class OnPrefixDir {
  @Input() onPrefixedProp: any;
  @Input() onclick: any;
}

describe('security integration tests', function () {
  beforeEach(() => {
    // Disable logging for these tests.
    spyOn(console, 'log').and.callFake(() => {});
  });

  describe('events', () => {
    // this test is similar to the previous one, but since on-prefixed attributes validation now
    // happens at runtime, we need to invoke change detection to trigger elementProperty call
    it('should disallow binding to attr.on*', () => {
      const template = `<div [attr.onclick]="ctxProp"></div>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});

      expect(() => {
        TestBed.createComponent(SecuredComponent);
      }).toThrowError();
    });

    it('should disallow binding to attr.:onclick', () => {
      const template = `<div [attr.:onclick]="ctxProp"></div>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});

      expect(() => {
        TestBed.createComponent(SecuredComponent);
      }).toThrowError(
        /Invalid attribute name ':onclick'\. Attribute names cannot start with a colon\./,
      );
    });

    it('should disallow binding to attributes starting with a colon like attr.:href', () => {
      const template = `<a [attr.:href]="ctxProp">Link Title</a>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});

      expect(() => {
        TestBed.createComponent(SecuredComponent);
      }).toThrowError(
        /Invalid attribute name ':href'\. Attribute names cannot start with a colon\./,
      );
    });

    it('should disallow template attributes starting with a colon like :onclick, :[onclick], or :href', () => {
      for (const [template, attrName] of [
        [`<div :onclick="{{ctxProp}}"></div>`, ':onclick'],
        [`<div :[onclick]="ctxProp"></div>`, ':[onclick]'],
        [`<a :href="{{ctxProp}}">Link</a>`, ':href'],
        [`<div :xlink:href="{{ctxProp}}"></div>`, ':xlink:href'],
      ]) {
        TestBed.resetTestingModule();
        TestBed.overrideComponent(SecuredComponent, {set: {template}});

        expect(() => {
          TestBed.createComponent(SecuredComponent);
        }).toThrowError(
          new RegExp(
            `Invalid attribute name '${attrName.replace(/[[\]]/g, '\\$&')}'\\. Attribute names cannot start with a colon\\.`,
          ),
        );
      }
    });

    it('should allow interpolated namespaced attributes like xlink:href', () => {
      const template = `<svg><a xlink:href="{{ctxProp}}">Link</a></svg>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});
      const fixture = TestBed.createComponent(SecuredComponent);
      fixture.componentInstance.ctxProp = 'https://angular.dev';
      fixture.detectChanges();
      const a = fixture.debugElement.children[0].children[0].nativeElement;
      expect(
        a.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || a.getAttribute('xlink:href'),
      ).toBe('https://angular.dev');
    });

    it('should allow host class and style bindings with colon variants like hover:online', () => {
      @Directive({
        selector: '[dirClassStyle]',
        standalone: false,
      })
      class LocalHostClassStyleDirective {
        @HostBinding('class.hover:online') @Input() isOnline = true;
        @HostBinding('style.color:only') @Input() color = 'blue';
      }

      @Component({
        template: `<button dirClassStyle></button>`,
        standalone: false,
      })
      class LocalHostClassStyleComponent {}

      TestBed.configureTestingModule({
        declarations: [LocalHostClassStyleComponent, LocalHostClassStyleDirective],
      });

      expect(() => {
        const fixture = TestBed.createComponent(LocalHostClassStyleComponent);
        fixture.detectChanges();
      }).not.toThrow();
    });

    it('should disallow binding to namespaced event attributes like attr.svg:onclick', () => {
      const template = `<svg [attr.svg:onclick]="ctxProp"></svg>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});

      expect(() => {
        TestBed.createComponent(SecuredComponent);
      }).toThrowError(
        /Binding to event attribute 'svg:onclick' is disallowed for security reasons, please use \(click\)=.../,
      );
    });

    // this test is similar to the previous one, but since on-prefixed attributes validation now
    // happens at runtime, we need to invoke change detection to trigger elementProperty call
    it('should disallow binding to on* with NO_ERRORS_SCHEMA', () => {
      const template = `<div [onclick]="ctxProp"></div>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}}).configureTestingModule({
        schemas: [NO_ERRORS_SCHEMA],
      });

      expect(() => {
        const cmp = TestBed.createComponent(SecuredComponent);
        cmp.detectChanges();
      }).toThrowError(
        /Binding to event property 'onclick' is disallowed for security reasons, please use \(click\)=.../,
      );
    });

    it('should disallow binding to on* unless it is consumed by a directive', () => {
      const template = `<div [onPrefixedProp]="ctxProp" [onclick]="ctxProp"></div>`;
      TestBed.overrideComponent(SecuredComponent, {
        set: {template, imports: [OnPrefixDir]},
      }).configureTestingModule({
        schemas: [NO_ERRORS_SCHEMA],
      });

      // should not throw for inputs starting with "on"
      let cmp: ComponentFixture<SecuredComponent> = undefined!;
      expect(() => (cmp = TestBed.createComponent(SecuredComponent))).not.toThrow();

      // must bind to the directive not to the property of the div
      const value = (cmp.componentInstance.ctxProp = {});
      cmp.detectChanges();
      const div = cmp.debugElement.children[0];
      expect(div.injector.get(OnPrefixDir).onclick).toBe(value);
      expect(div.nativeElement.onclick).not.toBe(value);
      expect(div.nativeElement.hasAttribute('onclick')).toEqual(false);
    });

    for (const ngDevModeValue of [true, false]) {
      it(`should disallow binding to attr.on* in host bindings with ngDevMode=${ngDevModeValue}`, () => {
        // TODO: There is probably a bug here, this test fails if we migrate it to standalone components. Check why.
        const originalNgDevMode = (globalThis as any).ngDevMode;
        (globalThis as any).ngDevMode = ngDevModeValue;

        @Directive({
          selector: '[dirOnclick]',
          standalone: false,
        })
        class LocalHostOnclickDirective {
          @HostBinding('attr.onclick') @Input() dirOnclick: string | undefined;
        }

        @Component({
          template: `<button [dirOnclick]="ctxProp"></button>`,
          standalone: false,
        })
        class LocalSecuredComponent {
          ctxProp: any = 'some value';
        }

        try {
          TestBed.configureTestingModule({
            declarations: [LocalSecuredComponent, LocalHostOnclickDirective],
          });

          expect(() => {
            TestBed.createComponent(LocalSecuredComponent);
          }).toThrowError(
            /Binding to event attribute 'onclick' is disallowed for security reasons, please use \(click\)=.../,
          );
        } finally {
          (globalThis as any).ngDevMode = originalNgDevMode;
        }
      });

      it(`should disallow binding to attr.:onclick in host bindings with ngDevMode=${ngDevModeValue}`, () => {
        const originalNgDevMode = (globalThis as any).ngDevMode;
        (globalThis as any).ngDevMode = ngDevModeValue;

        @Directive({
          selector: '[dirOnclickColon]',
          standalone: false,
        })
        class LocalHostColonOnclickDirective {
          @HostBinding('attr.:onclick') @Input() dirOnclickColon: string | undefined;
        }

        @Component({
          template: `<button [dirOnclickColon]="ctxProp"></button>`,
          standalone: false,
        })
        class LocalSecuredColonComponent {
          ctxProp: any = 'some value';
        }

        try {
          TestBed.configureTestingModule({
            declarations: [LocalSecuredColonComponent, LocalHostColonOnclickDirective],
          });

          expect(() => {
            TestBed.createComponent(LocalSecuredColonComponent);
          }).toThrowError(
            /Invalid attribute name ':onclick'\. Attribute names cannot start with a colon\./,
          );
        } finally {
          (globalThis as any).ngDevMode = originalNgDevMode;
        }
      });

      it(`should disallow binding to attr.svg:onclick in host bindings with ngDevMode=${ngDevModeValue}`, () => {
        const originalNgDevMode = (globalThis as any).ngDevMode;
        (globalThis as any).ngDevMode = ngDevModeValue;

        @Directive({
          selector: '[dirSvgOnclick]',
          standalone: false,
        })
        class LocalHostSvgOnclickDirective {
          @HostBinding('attr.svg:onclick') @Input() dirSvgOnclick: string | undefined;
        }

        @Component({
          template: `<button [dirSvgOnclick]="ctxProp"></button>`,
          standalone: false,
        })
        class LocalSecuredSvgComponent {
          ctxProp: any = 'some value';
        }

        try {
          TestBed.configureTestingModule({
            declarations: [LocalSecuredSvgComponent, LocalHostSvgOnclickDirective],
          });

          expect(() => {
            TestBed.createComponent(LocalSecuredSvgComponent);
          }).toThrowError(
            /Binding to event attribute 'svg:onclick' is disallowed for security reasons, please use \(click\)=.../,
          );
        } finally {
          (globalThis as any).ngDevMode = originalNgDevMode;
        }
      });

      it(`should disallow binding to attr.:href in host bindings with ngDevMode=${ngDevModeValue}`, () => {
        const originalNgDevMode = (globalThis as any).ngDevMode;
        (globalThis as any).ngDevMode = ngDevModeValue;

        @Directive({
          selector: '[dirHrefColon]',
          standalone: false,
        })
        class LocalHostHrefColonDirective {
          @HostBinding('attr.:href') @Input() dirHrefColon: string | undefined;
        }

        @Component({
          template: `<button [dirHrefColon]="ctxProp"></button>`,
          standalone: false,
        })
        class LocalSecuredHrefComponent {
          ctxProp: any = 'some value';
        }

        try {
          TestBed.configureTestingModule({
            declarations: [LocalSecuredHrefComponent, LocalHostHrefColonDirective],
          });

          expect(() => {
            TestBed.createComponent(LocalSecuredHrefComponent);
          }).toThrowError(
            /Invalid attribute name ':href'\. Attribute names cannot start with a colon\./,
          );
        } finally {
          (globalThis as any).ngDevMode = originalNgDevMode;
        }
      });

      it(`should disallow binding to attr.::onclick and attr.::href in host bindings with ngDevMode=${ngDevModeValue}`, () => {
        const originalNgDevMode = (globalThis as any).ngDevMode;
        (globalThis as any).ngDevMode = ngDevModeValue;

        @Directive({
          selector: '[dirDoubleColon]',
          standalone: false,
        })
        class LocalHostDoubleColonDirective {
          @HostBinding('attr.::onclick') @Input() dirDoubleColon: string | undefined;
        }

        @Component({
          template: `<button [dirDoubleColon]="ctxProp"></button>`,
          standalone: false,
        })
        class LocalSecuredDoubleColonComponent {
          ctxProp: any = 'some value';
        }

        try {
          TestBed.configureTestingModule({
            declarations: [LocalSecuredDoubleColonComponent, LocalHostDoubleColonDirective],
          });

          expect(() => {
            TestBed.createComponent(LocalSecuredDoubleColonComponent);
          }).toThrowError(
            /Invalid attribute name '::onclick'\. Attribute names cannot start with a colon\./,
          );
        } finally {
          (globalThis as any).ngDevMode = originalNgDevMode;
        }
      });
    }
  });

  describe('safe HTML values', function () {
    it('should not escape values marked as trusted', () => {
      const template = `<a [href]="ctxProp">Link Title</a>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});
      const fixture = TestBed.createComponent(SecuredComponent);
      const sanitizer = getTestBed().inject(DomSanitizer);

      const e = fixture.debugElement.children[0].nativeElement;
      const ci = fixture.componentInstance;
      const trusted = sanitizer.bypassSecurityTrustUrl('javascript:alert(1)');
      ci.ctxProp = trusted;
      fixture.detectChanges();
      expect(e.getAttribute('href')).toEqual('javascript:alert(1)');
    });

    it('should error when using the wrong trusted value', () => {
      const template = `<a [href]="ctxProp">Link Title</a>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});
      const fixture = TestBed.createComponent(SecuredComponent);
      const sanitizer = getTestBed().inject(DomSanitizer);

      const trusted = sanitizer.bypassSecurityTrustScript('javascript:alert(1)');
      const ci = fixture.componentInstance;
      ci.ctxProp = trusted;
      expect(() => fixture.detectChanges()).toThrowError(/Required a safe URL, got a Script/);
    });

    it('should warn when using in string interpolation', () => {
      const template = `<a href="/foo/{{ctxProp}}">Link Title</a>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});
      const fixture = TestBed.createComponent(SecuredComponent);
      const sanitizer: DomSanitizer = getTestBed().inject(DomSanitizer);

      const e = fixture.debugElement.children[0].nativeElement;
      const trusted = sanitizer.bypassSecurityTrustUrl('bar/baz');
      const ci = fixture.componentInstance;
      ci.ctxProp = trusted;
      fixture.detectChanges();
      expect(e.href).toMatch(/SafeValue(%20| )must(%20| )use/);
    });
  });

  describe('sanitizing', () => {
    function checkEscapeOfHrefProperty(fixture: ComponentFixture<any>) {
      const e = fixture.debugElement.children[0].nativeElement;
      const ci = fixture.componentInstance;
      ci.ctxProp = 'hello';
      fixture.changeDetectorRef.markForCheck();
      fixture.detectChanges();
      expect(e.getAttribute('href')).toMatch(/.*\/?hello$/);

      ci.ctxProp = 'javascript:alert(1)';
      fixture.changeDetectorRef.markForCheck();
      fixture.detectChanges();
      expect(e.getAttribute('href')).toEqual('unsafe:javascript:alert(1)');
    }

    it('should escape unsafe properties', () => {
      const template = `<a [href]="ctxProp">Link Title</a>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});
      const fixture = TestBed.createComponent(SecuredComponent);

      checkEscapeOfHrefProperty(fixture);
    });

    function checkNullishResourceUrl(
      fixture: ComponentFixture<any>,
      expectedNullishSrc: string | null,
    ) {
      const e = fixture.debugElement.children[0].nativeElement;
      const ci = fixture.componentInstance;

      ci.ctxProp = undefined;
      fixture.changeDetectorRef.markForCheck();
      expect(() => fixture.detectChanges()).not.toThrow();
      expect(e.getAttribute('src')).toEqual(expectedNullishSrc);

      ci.ctxProp = null;
      fixture.changeDetectorRef.markForCheck();
      expect(() => fixture.detectChanges()).not.toThrow();
      expect(e.getAttribute('src')).toEqual(expectedNullishSrc);

      ci.ctxProp = 'https://example.com/embed';
      fixture.changeDetectorRef.markForCheck();
      expect(() => fixture.detectChanges()).toThrowError(
        /NG0904: unsafe value used in a resource URL context/,
      );
    }

    it('should allow binding null and undefined to resource URL properties', () => {
      const template = `<iframe [src]="ctxProp"></iframe>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});
      const fixture = TestBed.createComponent(SecuredComponent);

      // The property is set to an empty string, which the browser treats as `about:blank`.
      checkNullishResourceUrl(fixture, '');
    });

    it('should allow binding null and undefined to resource URL attributes', () => {
      const template = `<iframe [attr.src]="ctxProp"></iframe>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});
      const fixture = TestBed.createComponent(SecuredComponent);

      // Nullish attribute values remove the attribute without going through the sanitizer.
      checkNullishResourceUrl(fixture, null);
    });

    it('should escape unsafe attributes', () => {
      const template = `<a [attr.href]="ctxProp">Link Title</a>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});
      const fixture = TestBed.createComponent(SecuredComponent);

      checkEscapeOfHrefProperty(fixture);
    });

    it('should escape unsafe attributes on custom namespaced elements', () => {
      const template = `<xhtml:a xmlns:xhtml="http://www.w3.org/1999/xhtml" [attr.href]="ctxProp">Link Title</xhtml:a>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});
      const fixture = TestBed.createComponent(SecuredComponent);

      checkEscapeOfHrefProperty(fixture);
    });

    it('should escape unsafe properties on custom namespaced elements', () => {
      const template = `<xhtml:a xmlns:xhtml="http://www.w3.org/1999/xhtml" [href]="ctxProp">Link Title</xhtml:a>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});
      const fixture = TestBed.createComponent(SecuredComponent);

      checkEscapeOfHrefProperty(fixture);
    });

    it('should escape unsafe properties if they are used in host bindings', () => {
      @Directive({
        selector: '[dirHref]',
      })
      class HrefDirective {
        @HostBinding('href') @Input() dirHref: string | undefined;
      }

      const template = `<a [dirHref]="ctxProp">Link Title</a>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template, imports: [HrefDirective]}});
      const fixture = TestBed.createComponent(SecuredComponent);

      checkEscapeOfHrefProperty(fixture);
    });

    it('should escape unsafe attributes if they are used in host bindings', () => {
      @Directive({
        selector: '[dirHref]',
      })
      class HrefDirective {
        @HostBinding('attr.href') @Input() dirHref: string | undefined;
      }

      const template = `<a [dirHref]="ctxProp">Link Title</a>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template, imports: [HrefDirective]}});
      const fixture = TestBed.createComponent(SecuredComponent);

      checkEscapeOfHrefProperty(fixture);
    });

    it('should escape unsafe SVG attributes', () => {
      const template = `<svg:circle [xlink:href]="ctxProp">Text</svg:circle>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});

      const spy = spyOn(console, 'error');
      const fixture = TestBed.createComponent(SecuredComponent);
      fixture.detectChanges();
      expect(spy.calls.mostRecent().args[0]).toMatch(/Can't bind to 'xlink:href'/);
    });

    it('should escape unsafe HTML values', () => {
      const template = `<div [innerHTML]="ctxProp">Text</div>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});
      const fixture = TestBed.createComponent(SecuredComponent);

      const e = fixture.debugElement.children[0].nativeElement;
      const ci = fixture.componentInstance;
      // Make sure binding harmless values works.
      ci.ctxProp = 'some <p>text</p>';
      fixture.changeDetectorRef.markForCheck();
      fixture.detectChanges();
      expect(e.innerHTML).toEqual('some <p>text</p>');

      ci.ctxProp = 'ha <script>evil()</script>';
      fixture.changeDetectorRef.markForCheck();
      fixture.detectChanges();
      expect(e.innerHTML).toEqual('ha ');

      ci.ctxProp = 'also <img src="x" onerror="evil()"> evil';
      fixture.changeDetectorRef.markForCheck();
      fixture.detectChanges();
      expect(e.innerHTML).toEqual('also <img src="x"> evil');

      ci.ctxProp = 'also <iframe srcdoc="evil"></iframe> evil';
      fixture.changeDetectorRef.markForCheck();
      fixture.detectChanges();
      expect(e.innerHTML).toEqual('also  evil');
    });

    for (const ngDevModeValue of [true, false]) {
      it(`should not strip !important from non-style/class host property bindings (ngDevMode=${ngDevModeValue})`, () => {
        const originalNgDevMode = (globalThis as any).ngDevMode;
        try {
          (globalThis as any).ngDevMode = ngDevModeValue;

          @Directive({
            selector: '[dirInnerHtmlImportant]',
            host: {
              '[innerHTML!important]': 'dirInnerHtmlImportant',
            },
          })
          class InnerHtmlImportantDirective {
            @Input() dirInnerHtmlImportant: string | undefined;
          }

          @Directive({
            selector: '[dirHostBindingInnerHtmlImportant]',
          })
          class HostBindingInnerHtmlImportantDirective {
            @HostBinding('innerHTML!important')
            @Input()
            dirHostBindingInnerHtmlImportant: string | undefined;
          }

          @Directive({
            selector: 'a[dirHrefImportant]',
            host: {
              '[href!important]': 'dirHrefImportant',
            },
          })
          class HrefImportantDirective {
            @Input() dirHrefImportant: string | undefined;
          }

          @Component({
            imports: [
              InnerHtmlImportantDirective,
              HostBindingInnerHtmlImportantDirective,
              HrefImportantDirective,
            ],
            template: `
              <div [dirInnerHtmlImportant]="ctxProp">Initial</div>
              <div [dirHostBindingInnerHtmlImportant]="ctxProp">Initial</div>
              <a [dirHrefImportant]="unsafeHref">Link</a>
            `,
          })
          class LocalHostImportantComponent {
            ctxProp = '<img src="x" onerror="evil()">';
            unsafeHref = 'javascript:alert(1)';
          }

          const consoleErrorSpy = spyOn(console, 'error');
          const fixture = TestBed.createComponent(LocalHostImportantComponent);
          fixture.detectChanges();

          const firstDiv = fixture.debugElement.children[0].nativeElement;
          const secondDiv = fixture.debugElement.children[1].nativeElement;
          const anchor = fixture.debugElement.children[2].nativeElement;

          expect(firstDiv.innerHTML).toEqual('Initial');
          expect(secondDiv.innerHTML).toEqual('Initial');
          expect(anchor.getAttribute('href')).toBeNull();
          expect((firstDiv as any)['innerHTML!important']).toEqual(
            '<img src="x" onerror="evil()">',
          );
          expect((secondDiv as any)['innerHTML!important']).toEqual(
            '<img src="x" onerror="evil()">',
          );
          expect((anchor as any)['href!important']).toEqual('javascript:alert(1)');
          if (ngDevModeValue) {
            expect(consoleErrorSpy).toHaveBeenCalledWith(
              jasmine.stringMatching(/Can't bind to 'innerHTML!important'/),
            );
            expect(consoleErrorSpy).toHaveBeenCalledWith(
              jasmine.stringMatching(/Can't bind to 'href!important'/),
            );
          } else {
            expect(consoleErrorSpy).not.toHaveBeenCalled();
          }
        } finally {
          (globalThis as any).ngDevMode = originalNgDevMode;
        }
      });
    }
  });

  describe('translation', () => {
    afterEach(() => {
      clearTranslations();
    });

    it('should throw error on SVG animation retargeting attributes', () => {
      const template = `
        <svg>
          <a href="/safe">
            <set
              attributeName="href"
              to="http://safe.com"
              i18n-attributeName
              i18n-to
              begin="0s"
              fill="freeze">
            </set>
          </a>
        </svg>
      `;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});

      expect(() => {
        const fixture = TestBed.createComponent(SecuredComponent);
        fixture.detectChanges();
      }).toThrowError(
        /For security reasons, the `attributeName` can be set on the <set> element as a static attribute only/i,
      );
    });

    it('should throw error on translated attributes of uppercase or custom-namespaced SVG animation elements', () => {
      @Component({
        schemas: [NO_ERRORS_SCHEMA],
        template: `<SVG:animate attributeName="href" i18n-attributeName></SVG:animate>`,
      })
      class UppercaseSvgAnimateComp {}

      expect(() => TestBed.createComponent(UppercaseSvgAnimateComp)).toThrowError(
        /NG0910: Angular has detected that the `attributeName` was applied as a binding to the <animate> element/,
      );

      @Component({
        schemas: [NO_ERRORS_SCHEMA],
        template: `<foo:animate attributeName="href" values="x" i18n-values></foo:animate>`,
      })
      class CustomNsAnimateComp {}

      expect(() => TestBed.createComponent(CustomNsAnimateComp)).toThrowError(
        /NG0910: Angular has detected that the `values` was applied as a binding to the <animate> element/,
      );
    });

    it('should throw error on interpolated translated values attribute when attributeName has a custom prefix targeting href', async () => {
      @Component({
        schemas: [NO_ERRORS_SCHEMA],
        template: `<svg xmlns:foo="http://www.w3.org/1999/xlink">
          <a><animate attributeName="foo:href" values="{{ val() }}" i18n-values></animate></a>
        </svg>`,
      })
      class PrefixedAttrAnimateComp {
        val = signal('javascript:alert(1)');
      }

      const fixture = TestBed.createComponent(PrefixedAttrAnimateComp);
      await expectAsync(fixture.whenStable()).toBeRejectedWithError(
        /NG0910: Angular has detected that the `values` was applied as a binding to the <animate> element[\s\S]*To fix this, switch the `values` binding to a static attribute/,
      );
    });

    it('should sanitize translated static href attributes on uppercase SVG elements', async () => {
      loadTranslations({[computeMsgId('/safe')]: 'javascript:alert(1)'});

      @Component({
        template: `<SVG:a href="/safe" i18n-href>Link</SVG:a>`,
      })
      class UppercaseSvgLinkComp {}

      const fixture = TestBed.createComponent(UppercaseSvgLinkComp);
      await fixture.whenStable();

      const el = fixture.nativeElement.querySelector('a')!;
      expect(el.namespaceURI).toBe('http://www.w3.org/2000/svg');
      expect(el.getAttribute('href')).toBe('unsafe:javascript:alert(1)');
    });

    it('should sanitize translated static href attributes on uppercase MathML elements', async () => {
      loadTranslations({[computeMsgId('/safe')]: 'javascript:alert(1)'});

      @Component({
        schemas: [NO_ERRORS_SCHEMA],
        template: `<MATH:mi href="/safe" i18n-href>Link</MATH:mi>`,
      })
      class UppercaseMathComp {}

      const fixture = TestBed.createComponent(UppercaseMathComp);
      await fixture.whenStable();

      const el = fixture.nativeElement.querySelector('mi')!;
      expect(el.getAttribute('href')).toBe('unsafe:javascript:alert(1)');
    });

    it('should sanitize interpolated translated href attributes on uppercase MathML elements', async () => {
      @Component({
        schemas: [NO_ERRORS_SCHEMA],
        template: `<math><MATH:mi href="{{ unsafeUrl() }}" i18n-href>Link</MATH:mi></math>`,
      })
      class UppercaseMathInterpolatedComp {
        unsafeUrl = signal('javascript:alert(1)');
      }

      const fixture = TestBed.createComponent(UppercaseMathInterpolatedComp);
      await fixture.whenStable();

      const el = fixture.nativeElement.querySelector('mi')!;
      expect(el.namespaceURI).toBe('http://www.w3.org/1998/Math/MathML');
      expect((el as any).href).toBe('unsafe:javascript:alert(1)');
    });

    it('should sanitize interpolated translated href attributes on MathML elements inside an i18n block', async () => {
      @Component({
        schemas: [NO_ERRORS_SCHEMA],
        template: `<div i18n>
          <math><mi href="{{ unsafeUrl() }}" i18n-href>Link</mi></math>
        </div>`,
      })
      class I18nBlockMathInterpolatedComp {
        unsafeUrl = signal('javascript:alert(1)');
      }

      const fixture = TestBed.createComponent(I18nBlockMathInterpolatedComp);
      await fixture.whenStable();

      const el = fixture.nativeElement.querySelector('mi')!;
      expect(el.namespaceURI).toBe('http://www.w3.org/1998/Math/MathML');
      expect((el as any).href).toBe('unsafe:javascript:alert(1)');
    });

    it('should preserve MathML namespace and sanitize host [attr.href] inside an i18n block', async () => {
      @Directive({
        selector: '[bindHref]',
        host: {
          '[attr.href]': 'unsafeUrl()',
        },
      })
      class BindHrefDir {
        unsafeUrl = signal('javascript:alert(1)');
      }

      @Component({
        imports: [BindHrefDir],
        template: `<div i18n>
          <math><mi bindHref>Link</mi></math>
        </div>`,
      })
      class I18nBlockMathHostComp {}

      const fixture = TestBed.createComponent(I18nBlockMathHostComp);
      await fixture.whenStable();

      const el = fixture.nativeElement.querySelector('mi')!;
      expect(el.namespaceURI).toBe('http://www.w3.org/1998/Math/MathML');
      expect(el.getAttribute('href')).toBe('unsafe:javascript:alert(1)');
    });

    it('should allow non-security sensitive attributes', () => {
      loadTranslations({[computeMsgId('foo')]: 'bar'});
      const template = `<iframe title="foo" i18n-title></iframe>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});

      const fixture = TestBed.createComponent(SecuredComponent);
      fixture.detectChanges();
      const element = fixture.nativeElement.querySelector('iframe');
      expect(element.getAttribute('title')).toEqual('bar');
    });

    it('should sanitize translations of static iframe attributes', () => {
      const template = `<iframe sandbox="allow-scripts" i18n-sandbox></iframe>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});

      expect(() => {
        const fixture = TestBed.createComponent(SecuredComponent);
        fixture.detectChanges();
      }).toThrowError(
        /For security reasons, the `sandbox` can be set on the <iframe> element as a static attribute only/i,
      );
    });

    it('should sanitize translated static href attributes', () => {
      loadTranslations({[computeMsgId('/safe')]: 'javascript:alert(1)'});
      const template = `<a href="/safe" i18n-href>Link</a>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});

      const fixture = TestBed.createComponent(SecuredComponent);
      fixture.detectChanges();

      const link = fixture.nativeElement.querySelector('a');
      expect(link.getAttribute('href')).toEqual('unsafe:javascript:alert(1)');
    });

    it('should sanitize translated static href attributes on custom namespaced elements', () => {
      loadTranslations({[computeMsgId('/safe')]: 'javascript:alert(1)'});
      const template = `<xhtml:a xmlns:xhtml="http://www.w3.org/1999/xhtml" href="/safe" i18n-href>Link</xhtml:a>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});

      const fixture = TestBed.createComponent(SecuredComponent);
      fixture.detectChanges();

      const link = fixture.nativeElement.querySelector('a');
      expect(link.getAttribute('href')).toEqual('unsafe:javascript:alert(1)');
    });

    it('should throw error on translated event attributes', () => {
      const template = `<img src="/missing-image.png" onerror="void 0" i18n-onerror>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});

      expect(() => TestBed.createComponent(SecuredComponent)).toThrowError(
        /Translating attribute 'onerror' is disallowed for security reasons./,
      );
    });

    it('should not throw error on translating "on" attribute', () => {
      const template = `<div on="some-value" i18n-on></div>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});

      expect(() => TestBed.createComponent(SecuredComponent)).not.toThrow();
    });

    it('should throw error on security-sensitive attributes with constant values', () => {
      const template = `<iframe srcdoc="foo" i18n-srcdoc></iframe>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});

      expect(() => TestBed.createComponent(SecuredComponent)).toThrowError(
        /Translating attribute 'srcdoc' is disallowed for security reasons./,
      );
    });

    it('should throw error on security-sensitive attributes with interpolated values', () => {
      const template = `<object i18n-data data="foo{{bar}}baz"></object>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});

      expect(() => TestBed.createComponent(SecuredComponent)).toThrowError(
        /Translating attribute 'data' is disallowed for security reasons./,
      );
    });

    it('should throw error on security-sensitive attributes with bound values', () => {
      const template = `<div [innerHTML]="foo" i18n-innerHTML></div>`;
      TestBed.overrideComponent(SecuredComponent, {set: {template}});

      expect(() => TestBed.createComponent(SecuredComponent)).toThrowError(
        /Translating attribute 'innerHTML' is disallowed for security reasons./,
      );
    });
  });
});
