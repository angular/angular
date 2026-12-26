/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import {NgIf} from '@angular/common';
import {
  Component,
  Renderer2,
  RendererFactory2,
  signal,
  ViewEncapsulation,
  WritableSignal,
} from '@angular/core';
import {ComponentFixture, TestBed} from '@angular/core/testing';
import {isNode} from '@angular/private/testing';
import {expect} from '@angular/private/testing/matchers';
import {createApplication} from '../../src/browser';
import {By} from '../../src/dom/debug/by';
import {
  addBaseHrefToCssSourceMap,
  NAMESPACE_URIS,
  provideCssVarNamespacing,
  REMOVE_STYLES_ON_COMPONENT_DESTROY,
} from '../../src/dom/dom_renderer';

describe('DefaultDomRendererV2', () => {
  if (isNode) {
    // Jasmine will throw if there are no tests.
    it('should pass', () => {});
    return;
  }

  let renderer: Renderer2;

  beforeEach(() => {
    renderer = TestBed.createComponent(TestCmp).componentInstance.renderer;
  });

  describe('setAttribute', () => {
    describe('with namespace', () => {
      it('xmlns', () => shouldSetAttributeWithNs('xmlns'));
      it('xml', () => shouldSetAttributeWithNs('xml'));
      it('svg', () => shouldSetAttributeWithNs('svg'));
      it('xhtml', () => shouldSetAttributeWithNs('xhtml'));
      it('xlink', () => shouldSetAttributeWithNs('xlink'));

      it('unknown', () => {
        const div = document.createElement('div');
        expect(div.hasAttribute('unknown:name')).toBe(false);

        renderer.setAttribute(div, 'name', 'value', 'unknown');

        expect(div.getAttribute('unknown:name')).toBe('value');
      });

      function shouldSetAttributeWithNs(namespace: string): void {
        const namespaceUri = NAMESPACE_URIS[namespace];
        const div = document.createElement('div');
        expect(div.hasAttributeNS(namespaceUri, 'name')).toBe(false);

        renderer.setAttribute(div, 'name', 'value', namespace);

        expect(div.getAttributeNS(namespaceUri, 'name')).toBe('value');
      }
    });
  });

  describe('removeAttribute', () => {
    describe('with namespace', () => {
      it('xmlns', () => shouldRemoveAttributeWithNs('xmlns'));
      it('xml', () => shouldRemoveAttributeWithNs('xml'));
      it('svg', () => shouldRemoveAttributeWithNs('svg'));
      it('xhtml', () => shouldRemoveAttributeWithNs('xhtml'));
      it('xlink', () => shouldRemoveAttributeWithNs('xlink'));

      it('unknown', () => {
        const div = document.createElement('div');
        div.setAttribute('unknown:name', 'value');
        expect(div.hasAttribute('unknown:name')).toBe(true);

        renderer.removeAttribute(div, 'name', 'unknown');

        expect(div.hasAttribute('unknown:name')).toBe(false);
      });

      function shouldRemoveAttributeWithNs(namespace: string): void {
        const namespaceUri = NAMESPACE_URIS[namespace];
        const div = document.createElement('div');
        div.setAttributeNS(namespaceUri, `${namespace}:name`, 'value');
        expect(div.hasAttributeNS(namespaceUri, 'name')).toBe(true);

        renderer.removeAttribute(div, 'name', namespace);

        expect(div.hasAttributeNS(namespaceUri, 'name')).toBe(false);
      }
    });
  });

  describe('style DOM clobbering', () => {
    const unsafeValue = '<img data-injected>';

    describe('[style] bindings', () => {
      async function expectStyleBinding(options: {
        template: string;
        expectedNamespace?: string;
        expectedStyle?: string;
      }): Promise<void> {
        @Component({
          template: options.template,
        })
        class App {
          readonly unsafeValue = unsafeValue;
          readonly stringStyles = `color: red; outerHTML: ${unsafeValue}`;
          readonly objectStyles = {color: 'red', outerHTML: unsafeValue};
        }

        TestBed.resetTestingModule();
        const fixture = TestBed.createComponent(App);
        await fixture.whenStable();

        const form = fixture.nativeElement.querySelector('form') as HTMLFormElement;
        const control = fixture.nativeElement.querySelector('[data-control]') as HTMLElement;

        expect(form.style as unknown as HTMLElement).toBe(control);
        expect(fixture.nativeElement.querySelector('[data-injected]')).toBeNull();
        expect(control.isConnected).toBeTrue();
        expect(form.getAttribute('style')).toContain(options.expectedStyle ?? 'color: red');
        if (options.expectedNamespace) {
          expect(form.namespaceURI).toBe(options.expectedNamespace);
        }
      }

      async function expectStyleRemoval(style: string, value: string): Promise<void> {
        @Component({
          template: `
            <form [style]="styles()">
              <input name="style" data-control />
            </form>
          `,
        })
        class App {
          readonly styles = signal<Record<string, string>>({[style]: value});
        }

        TestBed.resetTestingModule();
        const fixture = TestBed.createComponent(App);
        await fixture.whenStable();

        const form = fixture.nativeElement.querySelector('form') as HTMLFormElement;
        const control = fixture.nativeElement.querySelector('[data-control]') as HTMLElement;
        expect(form.getAttribute('style')).toContain(`${style}: ${value}`);

        fixture.componentInstance.styles.set({});
        await fixture.whenStable();

        expect(form.style as unknown as HTMLElement).toBe(control);
        expect(control.isConnected).toBeTrue();
        expect(form.getAttribute('style')).not.toContain(style);
      }

      it('should recover the style declaration for string style maps', async () => {
        await expectStyleBinding({
          template: `
          <form [style]="stringStyles">
            <input name="style" id="localName" data-control />
          </form>
        `,
        });
      });

      it('should recover the style declaration for object style maps', async () => {
        await expectStyleBinding({
          template: `
          <form [style]="objectStyles">
            <input id="style" data-control />
          </form>
        `,
        });
      });

      it('should recover the style declaration when multiple controls clobber it', async () => {
        @Component({
          template: `
            <form [style]="styles">
              <input name="style" data-control />
              <input name="style" data-control />
            </form>
          `,
        })
        class App {
          readonly styles = {color: 'red', outerHTML: unsafeValue};
        }

        TestBed.resetTestingModule();
        const fixture = TestBed.createComponent(App);
        await fixture.whenStable();

        const form = fixture.nativeElement.querySelector('form') as HTMLFormElement;
        const controls = fixture.nativeElement.querySelectorAll('[data-control]');
        const clobberedStyle = form.style as unknown as RadioNodeList;

        expect(clobberedStyle.length).toBe(2);
        expect(clobberedStyle[0]).toBe(controls[0]);
        expect(fixture.nativeElement.querySelector('[data-injected]')).toBeNull();
        expect(controls.length).toBe(2);
        expect(form.getAttribute('style')).toContain('color: red');
      });

      it('should recover the style declaration for style property bindings', async () => {
        await expectStyleBinding({
          template: `
          <form [style.color]="'red'" [style.outerHTML]="unsafeValue">
            <button name="style" data-control></button>
          </form>
        `,
        });
      });

      it('should recover the style declaration for prefixed XHTML forms', async () => {
        await expectStyleBinding({
          template: `
          <xhtml:form xmlns:xhtml="http://www.w3.org/1999/xhtml" [style]="objectStyles">
            <xhtml:input name="style" data-control />
          </xhtml:form>
        `,
          expectedNamespace: NAMESPACE_URIS['xhtml'],
        });
      });

      it('should set dash-cased styles on prefixed XHTML forms', async () => {
        await expectStyleBinding({
          template: `
          <xhtml:form xmlns:xhtml="http://www.w3.org/1999/xhtml" [style.--token]="'blue'">
            <xhtml:input name="style" data-control />
          </xhtml:form>
        `,
          expectedNamespace: NAMESPACE_URIS['xhtml'],
          expectedStyle: '--token: blue',
        });
      });

      it('should remove camel-cased styles from forms with clobbered style properties', async () => {
        await expectStyleRemoval('color', 'red');
      });

      it('should remove dash-cased styles from forms with clobbered style properties', async () => {
        await expectStyleRemoval('--token', 'blue');
      });
    });
  });

  describe('removeChild', () => {
    it('should not error when removing a child without passing a parent', () => {
      const parent = document.createElement('div');
      const child = document.createElement('div');

      parent.appendChild(child);
      renderer.removeChild(null, child);
    });
  });

  describe('listen', () => {
    it('should include the target name in the error for an unsupported global target', () => {
      expect(() => renderer.listen('windw', 'resize', () => true)).toThrowError(
        /NG05102: Unsupported event target windw for event resize/,
      );
    });
  });

  it('should style non-descendant components correctly with different types of encapsulation', async () => {
    const fixture = TestBed.createComponent(SomeApp);
    await fixture.whenStable();

    const cmp = fixture.debugElement.query(By.css('cmp-shadow')).nativeElement;
    const shadowRoot = cmp.shadowRoot;
    const shadow = shadowRoot.querySelector('.shadow');
    expect(window.getComputedStyle(shadow).color).toEqual('rgb(255, 0, 0)');

    const emulated = fixture.debugElement.query(By.css('.emulated')).nativeElement;
    expect(window.getComputedStyle(emulated).color).toEqual('rgb(0, 0, 255)');

    const none = fixture.debugElement.query(By.css('.none')).nativeElement;
    expect(window.getComputedStyle(none).color).toEqual('rgb(0, 255, 0)');
  });

  it('should encapsulate shadow DOM components, with child components inheriting from shadow styles not global styles', async () => {
    const fixture = TestBed.createComponent(IsolatedShadowComponentParentApp);
    await fixture.whenStable();
    const shadowcmp = fixture.debugElement.query(By.css('cmp-shadow-children')).nativeElement;
    const shadowRoot = shadowcmp.shadowRoot;

    const shadow = shadowRoot.querySelector('.shadow');
    expect(window.getComputedStyle(shadow).color).toEqual('rgb(255, 0, 0)');

    const emulated = fixture.debugElement.query(By.css('.emulated')).nativeElement;
    expect(window.getComputedStyle(emulated).color).toEqual('rgb(255, 0, 0)');

    const none = fixture.debugElement.query(By.css('.none')).nativeElement;
    expect(window.getComputedStyle(none).color).toEqual('rgb(255, 0, 0)');
  });

  it('child components of shadow components should inherit browser defaults rather than their component styles', async () => {
    const fixture = TestBed.createComponent(IsolatedShadowComponentParentApp);
    await fixture.whenStable();

    const shadowcmp = fixture.debugElement.query(By.css('cmp-shadow-children')).nativeElement;
    const shadowRoot = shadowcmp.shadowRoot;
    const shadow = shadowRoot.querySelector('.shadow');
    expect(window.getComputedStyle(shadow).backgroundColor).toEqual('rgba(0, 0, 0, 0)');

    const emulated = fixture.debugElement.query(By.css('.emulated')).nativeElement;
    expect(window.getComputedStyle(emulated).backgroundColor).toEqual('rgba(0, 0, 0, 0)');

    const none = fixture.debugElement.query(By.css('.none')).nativeElement;
    expect(window.getComputedStyle(none).backgroundColor).toEqual('rgba(0, 0, 0, 0)');
  });

  it('shadow components should not be polluted by child components styles when using ExperimentalIsolatedShadowDom', async () => {
    const fixture = TestBed.createComponent(IsolatedShadowComponentParentApp);
    await fixture.whenStable();

    const cmp = fixture.debugElement.query(By.css('cmp-shadow-children')).nativeElement;
    const shadowRoot = cmp.shadowRoot;
    const shadow = shadowRoot.querySelector('.shadow');
    expect(window.getComputedStyle(shadow).backgroundColor).not.toEqual('rgb(0, 0, 255)');
    expect(window.getComputedStyle(shadow).backgroundColor).not.toEqual('rgb(0, 255, 0)');
  });

  it('should be able to append children to a <template> element', () => {
    const template = document.createElement('template');
    const child = document.createElement('div');

    renderer.appendChild(template, child);

    expect(child.parentNode).toBe(template.content);
  });

  it('should be able to insert children before others in a <template> element', () => {
    const template = document.createElement('template');
    const child = document.createElement('div');
    const otherChild = document.createElement('div');
    template.content.appendChild(child);

    renderer.insertBefore(template, otherChild, child);

    expect(otherChild.parentNode).toBe(template.content);
  });

  it('should be able to insert a child when `refChild` is `null`', () => {
    const parent = document.createElement('div');
    const child = document.createElement('div');

    renderer.insertBefore(parent, child, null);

    expect(child.parentNode).toBe(parent);
  });

  it('should be able to insert a child when the parent is not the object `refChild.parentNode` returns', () => {
    const realParent = document.createElement('div');
    const refChild = document.createElement('span');
    const newChild = document.createElement('div');
    realParent.appendChild(refChild);

    // some DOM implementations hand out more than one object for the same element
    const parentAlias = {
      tagName: 'DIV',
      insertBefore: (n: Node, r: Node) => realParent.insertBefore(n, r),
    };

    renderer.insertBefore(parentAlias, newChild, refChild);

    expect(newChild.parentNode).toBe(realParent);
    expect(newChild.nextSibling).toBe(refChild);
  });

  describe('when the reference node was detached outside of Angular', () => {
    it('should throw a descriptive error instead of a native NotFoundError', () => {
      const parent = document.createElement('div');
      const refChild = document.createElement('span');
      const newChild = document.createElement('div');
      parent.appendChild(refChild);

      // pretend something outside Angular removed it
      refChild.remove();

      expect(() => renderer.insertBefore(parent, newChild, refChild)).toThrowError(/NG05106/);
      expect(newChild.parentNode).toBeNull();
    });

    it('should throw a descriptive error when the reference node was moved to another parent', () => {
      const parent = document.createElement('div');
      const otherParent = document.createElement('div');
      const refChild = document.createElement('span');
      const newChild = document.createElement('div');
      parent.appendChild(refChild);

      otherParent.appendChild(refChild);

      expect(() => renderer.insertBefore(parent, newChild, refChild)).toThrowError(/NG05106/);
    });
  });

  describe('should not cleanup styles of destroyed components when `REMOVE_STYLES_ON_COMPONENT_DESTROY` is `false`', () => {
    beforeEach(() => {
      TestBed.resetTestingModule();

      TestBed.configureTestingModule({
        imports: [SomeAppForCleanUp],
        providers: [
          {
            provide: REMOVE_STYLES_ON_COMPONENT_DESTROY,
            useValue: false,
          },
        ],
      });
    });

    it('works for components without encapsulation emulated', async () => {
      const fixture = TestBed.createComponent(SomeAppForCleanUp);
      const compInstance = fixture.componentInstance;
      compInstance.showEmulatedComponents.set(true);
      await fixture.whenStable();
      // verify style is in DOM
      expect(await styleCount(fixture, '.emulated')).toBe(1);

      // Remove a single instance of the component.
      compInstance.componentOneInstanceHidden.set(true);
      await fixture.whenStable();
      // Verify style is still in DOM
      expect(await styleCount(fixture, '.emulated')).toBe(1);

      // Hide all instances of the component
      compInstance.componentTwoInstanceHidden.set(true);
      await fixture.whenStable();

      // Verify style is still in DOM
      expect(await styleCount(fixture, '.emulated')).toBe(1);
    });

    it('works for components without encapsulation none', async () => {
      const fixture = TestBed.createComponent(SomeAppForCleanUp);
      const compInstance = fixture.componentInstance;
      compInstance.showEmulatedComponents.set(false);
      await fixture.whenStable();
      // verify style is in DOM
      expect(await styleCount(fixture, '.none')).toBe(1);

      // Remove a single instance of the component.
      compInstance.componentOneInstanceHidden.set(true);
      await fixture.whenStable();
      // Verify style is still in DOM
      expect(await styleCount(fixture, '.none')).toBe(1);

      // Hide all instances of the component
      compInstance.componentTwoInstanceHidden.set(true);
      await fixture.whenStable();

      // Verify style is still in DOM
      expect(await styleCount(fixture, '.none')).toBe(1);
    });
  });

  describe('should cleanup styles of destroyed components by default', () => {
    it('works for components without encapsulation emulated', async () => {
      const fixture = TestBed.createComponent(SomeAppForCleanUp);
      const compInstance = fixture.componentInstance;
      compInstance.showEmulatedComponents.set(true);
      await fixture.whenStable();
      // verify style is in DOM
      expect(await styleCount(fixture, '.emulated')).toBe(1);

      // Remove a single instance of the component.
      compInstance.componentOneInstanceHidden.set(true);
      await fixture.whenStable();
      // Verify style is still in DOM
      expect(await styleCount(fixture, '.emulated')).toBe(1);

      // Hide all instances of the component
      compInstance.componentTwoInstanceHidden.set(true);
      await fixture.whenStable();

      // Verify style is not in DOM
      expect(await styleCount(fixture, '.emulated')).toBe(0);
    });

    it('works for components without encapsulation none', async () => {
      const fixture = TestBed.createComponent(SomeAppForCleanUp);
      const compInstance = fixture.componentInstance;
      compInstance.showEmulatedComponents.set(false);
      await fixture.whenStable();
      // verify style is in DOM
      expect(await styleCount(fixture, '.none')).toBe(1);

      // Remove a single instance of the component.
      compInstance.componentOneInstanceHidden.set(true);
      await fixture.whenStable();
      // Verify style is still in DOM
      expect(await styleCount(fixture, '.none')).toBe(1);

      // Hide all instances of the component
      compInstance.componentTwoInstanceHidden.set(true);
      await fixture.whenStable();

      // Verify style is not in DOM
      expect(await styleCount(fixture, '.emulated')).toBe(0);
    });
  });

  describe('should support namespaces', () => {
    it('should create SVG elements', () => {
      expect(
        document.createElementNS(NAMESPACE_URIS['svg'], 'math') instanceof SVGElement,
      ).toBeTrue();
    });

    it('should create MathML elements', () => {
      expect(
        document.createElementNS(NAMESPACE_URIS['math'], 'math') instanceof MathMLElement,
      ).toBeTrue();
    });
  });

  it('should update an external sourceMappingURL by prepending the baseHref as a prefix', async () => {
    document.head.innerHTML = `<base href="/base/" />`;
    TestBed.resetTestingModule();

    const fixture = TestBed.createComponent(CmpEncapsulationNoneWithSourceMap);
    await fixture.whenStable();

    expect(document.head.querySelector('style')?.textContent).toContain(
      '/*# sourceMappingURL=/base/cmp-none.css.map */',
    );

    document.head.innerHTML = '';
  });

  describe('CSS namespacing', () => {
    beforeEach(() => {
      TestBed.resetTestingModule();
    });

    describe('with provided namespace', () => {
      it('should replace `%NS%` in styles for `Emulated` encapsulation', async () => {
        @Component({
          template: '',
          styles: `
            :host {
              color: var(--%NS%foo);
            }
          `,
          encapsulation: ViewEncapsulation.Emulated,
        })
        class CmpNamespaceEmulated {}

        TestBed.configureTestingModule({
          imports: [CmpNamespaceEmulated],
          providers: [provideCssVarNamespacing('my-namespace')],
        });
        const fixture = TestBed.createComponent(CmpNamespaceEmulated);
        await fixture.whenStable();

        expect(await styleCount(fixture, 'var(--my-namespace_foo)')).toBe(1);
      });

      it('should replace `%NS%` in styles for `None` encapsulation', async () => {
        @Component({
          template: '',
          styles: `
            :host {
              color: var(--%NS%foo);
            }
          `,
          encapsulation: ViewEncapsulation.None,
        })
        class CmpNamespaceNone {}

        TestBed.configureTestingModule({
          imports: [CmpNamespaceNone],
          providers: [provideCssVarNamespacing('my-namespace')],
        });
        const fixture = TestBed.createComponent(CmpNamespaceNone);
        await fixture.whenStable();

        expect(await styleCount(fixture, 'var(--my-namespace_foo)')).toBe(1);
      });

      it('should replace `%NS%` in styles for `ShadowDom` encapsulation', async () => {
        @Component({
          template: '',
          styles: `
            :host {
              color: var(--%NS%foo);
            }
          `,
          encapsulation: ViewEncapsulation.ShadowDom,
        })
        class CmpNamespaceShadow {}

        TestBed.configureTestingModule({
          imports: [CmpNamespaceShadow],
          providers: [provideCssVarNamespacing('my-namespace')],
        });
        const fixture = TestBed.createComponent(CmpNamespaceShadow);
        await fixture.whenStable();

        const styles = fixture.nativeElement.shadowRoot.querySelectorAll(
          'style',
        ) as NodeListOf<HTMLStyleElement>;
        const css = Array.from(styles)
          .map((s) => s.textContent)
          .join('\n\n');
        expect(css).toContain('var(--my-namespace_foo)');
      });
    });

    describe('with default (empty) namespace', () => {
      it('should replace `%NS%` in styles for `Emulated` encapsulation', async () => {
        @Component({
          template: '',
          styles: `
            :host {
              color: var(--%NS%foo);
            }
          `,
          encapsulation: ViewEncapsulation.Emulated,
        })
        class CmpNamespaceEmulated {}

        TestBed.configureTestingModule({
          imports: [CmpNamespaceEmulated],
          providers: [], // No `provideCssVarNamespacing`.
        });
        const fixture = TestBed.createComponent(CmpNamespaceEmulated);
        await fixture.whenStable();

        expect(await styleCount(fixture, 'var(--foo)')).toBe(1);
      });

      it('should replace `%NS%` in styles for `None` encapsulation', async () => {
        @Component({
          template: '',
          styles: `
            :host {
              color: var(--%NS%foo);
            }
          `,
          encapsulation: ViewEncapsulation.None,
        })
        class CmpNamespaceNone {}

        TestBed.configureTestingModule({
          imports: [CmpNamespaceNone],
          providers: [], // No `provideCssVarNamespacing`.
        });
        const fixture = TestBed.createComponent(CmpNamespaceNone);
        await fixture.whenStable();

        expect(await styleCount(fixture, 'var(--foo)')).toBe(1);
      });

      it('should replace `%NS%` in styles for `ShadowDom` encapsulation', async () => {
        @Component({
          template: '',
          styles: `
            :host {
              color: var(--%NS%foo);
            }
          `,
          encapsulation: ViewEncapsulation.ShadowDom,
        })
        class CmpNamespaceShadow {}

        TestBed.configureTestingModule({
          imports: [CmpNamespaceShadow],
          providers: [], // No `provideCssVarNamespacing`.
        });
        const fixture = TestBed.createComponent(CmpNamespaceShadow);
        await fixture.whenStable();

        const styles = fixture.nativeElement.shadowRoot.querySelectorAll(
          'style',
        ) as NodeListOf<HTMLStyleElement>;
        const css = Array.from(styles)
          .map((s) => s.textContent)
          .join('\n\n');
        expect(css).toContain('var(--foo)');
      });
    });

    describe('style property bindings namespacing', () => {
      for (const namespace of ['', 'ns']) {
        it(`should respect custom property precedence with namespace "${namespace}"`, async () => {
          @Component({
            selector: 'styled-child',
            template: '',
            host: {'[style.--x]': 'color()'},
          })
          class Child {
            color = signal<string | undefined>('blue');
          }

          @Component({
            imports: [Child],
            template: `
              <styled-child style="--x: red; --ns_x: green" />
              <i style="--x: red; --ns_x: green" [style.--x]="color()"></i>
              <b [style]="styles()" [style.--x]="color()"></b>
            `,
          })
          class Parent {
            color = signal<string | undefined>('blue');
            styles = signal({'--x': 'red', '--ns_x': 'green'});
          }

          TestBed.configureTestingModule({
            providers: namespace ? [provideCssVarNamespacing(namespace)] : [],
          });
          const fixture = TestBed.createComponent(Parent);
          await fixture.whenStable();

          const child = fixture.debugElement.query(By.directive(Child));
          const prop = namespace ? '--ns_x' : '--x';
          const other = namespace ? '--x' : '--ns_x';
          const fallback = namespace ? 'green' : 'red';
          const staticStyle = fixture.nativeElement.querySelector('i').style;
          const mapStyle = fixture.nativeElement.querySelector('b').style;
          expect(child.nativeElement.style.getPropertyValue(prop)).toBe(fallback);
          expect(staticStyle.getPropertyValue(prop)).toBe('blue');
          expect(staticStyle.getPropertyValue(other)).toBe(namespace ? 'red' : 'green');

          fixture.componentInstance.styles.set({'--x': 'orange', '--ns_x': 'purple'});
          await fixture.whenStable();
          expect(mapStyle.getPropertyValue(prop)).toBe('blue');

          fixture.componentInstance.color.set(undefined);
          child.componentInstance.color.set(undefined);
          await fixture.whenStable();
          expect(child.nativeElement.style.getPropertyValue(prop)).toBe(fallback);
          expect(staticStyle.getPropertyValue(prop)).toBe(fallback);
          expect(mapStyle.getPropertyValue(prop)).toBe(namespace ? 'purple' : 'orange');
          expect(staticStyle.getPropertyValue(other)).toBe(namespace ? 'red' : 'green');
        });
      }

      it('should resolve the same binding independently for each application', async () => {
        @Component({
          template: '<i style="--x: red; --ns_x: green" [style.--x]="color()"></i>',
        })
        class Shared {
          color = signal<string | undefined>('blue');
        }

        const plain = await createApplication();
        const namespaced = await createApplication({providers: [provideCssVarNamespacing('ns')]});
        try {
          const plainHost = document.createElement('div');
          const nsHost = document.createElement('div');
          const first = plain.bootstrap(Shared, plainHost);
          const second = namespaced.bootstrap(Shared, nsHost);
          const firstStyle = plainHost.querySelector('i')!.style;
          const secondStyle = nsHost.querySelector('i')!.style;
          expect(firstStyle.getPropertyValue('--x')).toBe('blue');
          expect(secondStyle.getPropertyValue('--ns_x')).toBe('blue');

          first.instance.color.set(undefined);
          second.instance.color.set(undefined);
          await Promise.all([plain.whenStable(), namespaced.whenStable()]);
          expect(firstStyle.getPropertyValue('--x')).toBe('red');
          expect(secondStyle.getPropertyValue('--ns_x')).toBe('green');
        } finally {
          namespaced.destroy();
          plain.destroy();
        }
      });

      it('should restore a static property through a renderer with its own data', async () => {
        @Component({template: '<i style="--ns_x: green" [style.--x]="color()"></i>'})
        class Cmp {
          color = signal<string | undefined>('blue');
        }
        TestBed.configureTestingModule({providers: [provideCssVarNamespacing('ns')]});
        const factory = TestBed.inject(RendererFactory2);
        const createRenderer = factory.createRenderer.bind(factory);
        spyOn(factory, 'createRenderer').and.callFake((host, type) => {
          const data = Object.create(null);
          return new Proxy(createRenderer(host, type), {
            get(delegate, name) {
              if (name === 'data') return data;
              const member = Reflect.get(delegate, name, delegate);
              return typeof member === 'function' ? member.bind(delegate) : member;
            },
          });
        });
        const fixture = TestBed.createComponent(Cmp);
        await fixture.whenStable();
        const style = fixture.nativeElement.querySelector('i').style;
        expect(style.getPropertyValue('--ns_x')).toBe('blue');
        fixture.componentInstance.color.set(undefined);
        await fixture.whenStable();
        expect(style.getPropertyValue('--ns_x')).toBe('green');
      });

      it('should namespace style property bindings starting with `--`', async () => {
        @Component({
          template: `<div [style.--foo]="'blue'"></div>`,
        })
        class CmpStylePropNamespace {}

        TestBed.configureTestingModule({
          imports: [CmpStylePropNamespace],
          providers: [provideCssVarNamespacing('my-namespace')],
        });
        const fixture = TestBed.createComponent(CmpStylePropNamespace);
        await fixture.whenStable();

        const div = fixture.nativeElement.querySelector('div');
        expect(div.style.getPropertyValue('--my-namespace_foo')).toBe('blue');
        expect(div.style.getPropertyValue('--foo')).toBe('');
      });

      // TODO: Enforce this in v23.
      xit('should throw an error if style property binding starts with `--global-` with a single hyphen', () => {
        @Component({
          template: `<div [style.--global-foo]="'blue'"></div>`,
        })
        class CmpStylePropError {}

        expect(() => {
          TestBed.configureTestingModule({
            imports: [CmpStylePropError],
            providers: [provideCssVarNamespacing('my-namespace')],
          });
        }).toThrowError(/CSS variable "--global-foo" has a single hyphen after "--global"/);
      });

      it('should namespace styles set via Renderer2.setStyle/removeStyle', () => {
        @Component({
          template: '',
        })
        class CmpRendererSetStyle {
          constructor(public renderer: Renderer2) {}
        }

        TestBed.configureTestingModule({
          imports: [CmpRendererSetStyle],
          providers: [provideCssVarNamespacing('my-namespace')],
        });
        const fixture = TestBed.createComponent(CmpRendererSetStyle);
        const comp = fixture.componentInstance;
        const div = document.createElement('div');

        comp.renderer.setStyle(div, '--%NS%foo', 'blue');
        expect(div.style.getPropertyValue('--my-namespace_foo')).toBe('blue');

        comp.renderer.setStyle(div, '--bar', 'red');
        expect(div.style.getPropertyValue('--bar')).toBe('red');
        expect(div.style.getPropertyValue('--my-namespace_bar')).toBe('');

        comp.renderer.removeStyle(div, '--%NS%foo');
        expect(div.style.getPropertyValue('--my-namespace_foo')).toBe('');
      });
    });
  });
});

describe('addBaseHrefToCssSourceMap', () => {
  it('should return the original styles if baseHref is empty', () => {
    const styles = ['body { color: red; }'];
    const result = addBaseHrefToCssSourceMap('', styles);
    expect(result).toEqual(styles);
  });

  it('should skip styles that do not contain a sourceMappingURL', () => {
    const styles = ['body { color: red; }', 'h1 { font-size: 2rem; }'];
    const result = addBaseHrefToCssSourceMap('/base/', styles);
    expect(result).toEqual(styles);
  });

  it('should not modify inline (encoded) sourceMappingURL maps', () => {
    const styles = ['/*# sourceMappingURL=data:application/json;base64,xyz */'];
    const result = addBaseHrefToCssSourceMap('/base/', styles);
    expect(result).toEqual(styles);
  });

  it('should prepend baseHref to external sourceMappingURL', () => {
    const styles = ['/*# sourceMappingURL=style.css */'];
    const result = addBaseHrefToCssSourceMap('/base/', styles);
    expect(result).toEqual(['/*# sourceMappingURL=/base/style.css */']);
  });

  it('should handle baseHref with a trailing slash correctly', () => {
    const styles = ['/*# sourceMappingURL=style.css */'];
    const result = addBaseHrefToCssSourceMap('/base/', styles);
    expect(result).toEqual(['/*# sourceMappingURL=/base/style.css */']);
  });

  it('should handle baseHref without a trailing slash correctly', () => {
    const styles = ['/*# sourceMappingURL=style.css */'];
    const result = addBaseHrefToCssSourceMap('/base', styles);
    expect(result).toEqual(['/*# sourceMappingURL=/style.css */']);
  });

  it('should not duplicate slashes in the final URL', () => {
    const styles = ['/*# sourceMappingURL=./style.css */'];
    const result = addBaseHrefToCssSourceMap('/base/', styles);
    expect(result).toEqual(['/*# sourceMappingURL=/base/style.css */']);
  });

  it('should not add base href to sourceMappingURL that is absolute', () => {
    const styles = ['/*# sourceMappingURL=http://example.com/style.css */'];
    const result = addBaseHrefToCssSourceMap('/base/', styles);
    expect(result).toEqual(['/*# sourceMappingURL=http://example.com/style.css */']);
  });

  it('should process multiple styles and handle each case correctly', () => {
    const styles = [
      '/*# sourceMappingURL=style1.css */',
      '/*# sourceMappingURL=data:application/json;base64,xyz */',
      'h1 { font-size: 2rem; }',
      '/*# sourceMappingURL=style2.css */',
    ];
    const result = addBaseHrefToCssSourceMap('/base/', styles);
    expect(result).toEqual([
      '/*# sourceMappingURL=/base/style1.css */',
      '/*# sourceMappingURL=data:application/json;base64,xyz */',
      'h1 { font-size: 2rem; }',
      '/*# sourceMappingURL=/base/style2.css */',
    ]);
  });
});

async function styleCount(
  fixture: ComponentFixture<unknown>,
  cssContentMatcher: string,
): Promise<number> {
  // flush
  await new Promise<void>((resolve) => {
    setTimeout(() => resolve(), 0);
  });

  const html = fixture.debugElement.parent?.parent;
  const debugElements = html?.queryAll(By.css('style'));

  if (!debugElements) {
    return 0;
  }

  return debugElements.filter(({nativeElement}) =>
    nativeElement.textContent.includes(cssContentMatcher),
  ).length;
}

@Component({
  selector: 'cmp-emulated',
  template: ` <div class="emulated"></div>`,
  styles: [
    `
      .emulated {
        background-color: blue;
        color: blue;
      }
    `,
  ],
  encapsulation: ViewEncapsulation.Emulated,
})
class CmpEncapsulationEmulated {}

@Component({
  selector: 'cmp-none',
  template: ` <div class="none"></div>`,
  styles: [
    `
      .none {
        background-color: lime;
        color: lime;
      }
    `,
  ],
  encapsulation: ViewEncapsulation.None,
})
class CmpEncapsulationNone {}

@Component({
  selector: 'cmp-none',
  template: ` <div class="none"></div>`,
  styles: [
    `
      .none {
        background-color: lime;
        color: lime;
      }

      /*# sourceMappingURL=cmp-none.css.map */
    `,
  ],
  encapsulation: ViewEncapsulation.None,
})
class CmpEncapsulationNoneWithSourceMap {}

@Component({
  selector: 'cmp-shadow',
  template: ` <div class="shadow"></div>`,
  styles: [
    `
      .shadow {
        color: red;
      }
    `,
  ],
  encapsulation: ViewEncapsulation.ShadowDom,
})
class CmpEncapsulationShadow {}

@Component({
  selector: 'cmp-shadow-children',
  template: ` <div class="shadow">
    <cmp-emulated></cmp-emulated>
    <cmp-none></cmp-none>
  </div>`,
  styles: [
    `
      .shadow {
        color: red;
      }
    `,
  ],
  encapsulation: ViewEncapsulation.ExperimentalIsolatedShadowDom,
  imports: [CmpEncapsulationEmulated, CmpEncapsulationNone],
})
class CmpEncapsulationIsolatedShadowWithChildren {}

@Component({
  template: `
    <cmp-shadow></cmp-shadow>
    <cmp-emulated></cmp-emulated>
    <cmp-none></cmp-none>
  `,
  imports: [CmpEncapsulationShadow, CmpEncapsulationEmulated, CmpEncapsulationNone],
})
export class SomeApp {}

@Component({
  template: ` <cmp-shadow-children></cmp-shadow-children> `,
  imports: [CmpEncapsulationIsolatedShadowWithChildren],
})
export class IsolatedShadowComponentParentApp {}

@Component({
  template: '',
})
class TestCmp {
  constructor(public renderer: Renderer2) {}
}

@Component({
  template: `
    <cmp-emulated *ngIf="!componentOneInstanceHidden() && showEmulatedComponents()"></cmp-emulated>
    <cmp-emulated *ngIf="!componentTwoInstanceHidden() && showEmulatedComponents()"></cmp-emulated>

    <cmp-none *ngIf="!componentOneInstanceHidden() && !showEmulatedComponents()"></cmp-none>
    <cmp-none *ngIf="!componentTwoInstanceHidden() && !showEmulatedComponents()"></cmp-none>
  `,
  imports: [NgIf, CmpEncapsulationEmulated, CmpEncapsulationNone],
})
export class SomeAppForCleanUp {
  componentOneInstanceHidden: WritableSignal<boolean> = signal(false);
  componentTwoInstanceHidden: WritableSignal<boolean> = signal(false);
  showEmulatedComponents: WritableSignal<boolean> = signal(true);
}
