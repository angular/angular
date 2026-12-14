/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {CommonModule} from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  createComponent,
  Directive,
  EnvironmentInjector,
  HostBinding,
  inject,
  NO_ERRORS_SCHEMA,
  provideZoneChangeDetection,
  signal,
  ViewContainerRef,
} from '../../src/core';
import {TestBed} from '../../testing';

import {getLContext, readPatchedData} from '../../src/render3/context_discovery';
import {CONTEXT, HEADER_OFFSET} from '../../src/render3/interfaces/view';
import {SecurityContext} from '../../src/sanitization/dom_security_schema';
import {Sanitizer} from '../../src/sanitization/sanitizer';

describe('element discovery', () => {
  it('should only monkey-patch immediate child nodes in a component', () => {
    @Component({
      template: '<div><p></p></div>',
    })
    class StructuredComp {}

    const fixture = TestBed.createComponent(StructuredComp);
    fixture.detectChanges();

    const host = fixture.nativeElement;
    const parent = host.querySelector('div') as any;
    const child = host.querySelector('p') as any;

    expect(readPatchedData(parent)).toBeTruthy();
    expect(readPatchedData(child)).toBeFalsy();
  });

  it('should only monkey-patch immediate child nodes in a sub component', () => {
    @Component({
      selector: 'child-comp',
      template: `
        <div></div>
        <div></div>
        <div></div>
      `,
    })
    class ChildComp {}

    @Component({
      imports: [ChildComp],
      template: `
        <section>
          <child-comp></child-comp>
        </section>
      `,
    })
    class ParentComp {}

    const fixture = TestBed.createComponent(ParentComp);
    fixture.detectChanges();

    const host = fixture.nativeElement;
    const child = host.querySelector('child-comp') as any;
    expect(readPatchedData(child)).toBeTruthy();

    const [kid1, kid2, kid3] = Array.from(host.querySelectorAll('child-comp > *'));
    expect(readPatchedData(kid1)).toBeTruthy();
    expect(readPatchedData(kid2)).toBeTruthy();
    expect(readPatchedData(kid3)).toBeTruthy();
  });

  it('should only monkey-patch immediate child nodes in an embedded template container', () => {
    @Component({
      selector: 'structured-comp',
      imports: [CommonModule],
      template: `
        <section>
          <ng-container *ngIf="true">
            <div><p></p></div>
            <div></div>
          </ng-container>
        </section>
      `,
    })
    class StructuredComp {}

    const fixture = TestBed.createComponent(StructuredComp);
    fixture.detectChanges();

    const host = fixture.nativeElement;
    const [section, div1, p, div2] = Array.from<HTMLElement>(
      host.querySelectorAll('section, div, p'),
    );

    expect(section.nodeName.toLowerCase()).toBe('section');
    expect(readPatchedData(section)).toBeTruthy();

    expect(div1.nodeName.toLowerCase()).toBe('div');
    expect(readPatchedData(div1)).toBeTruthy();

    expect(p.nodeName.toLowerCase()).toBe('p');
    expect(readPatchedData(p)).toBeFalsy();

    expect(div2.nodeName.toLowerCase()).toBe('div');
    expect(readPatchedData(div2)).toBeTruthy();
  });

  it('should return a context object from a given dom node', () => {
    @Component({
      template: `
        <section></section>
        <div></div>
      `,
    })
    class StructuredComp {}

    const fixture = TestBed.createComponent(StructuredComp);
    fixture.detectChanges();

    const section = fixture.nativeElement.querySelector('section')!;
    const sectionContext = getLContext(section)!;
    expect(sectionContext.nodeIndex).toEqual(HEADER_OFFSET);
    expect(sectionContext.lView!.length).toBeGreaterThan(HEADER_OFFSET);
    expect(sectionContext.native).toBe(section);

    const div = fixture.nativeElement.querySelector('div')!;
    const divContext = getLContext(div)!;
    expect(divContext.nodeIndex).toEqual(HEADER_OFFSET + 1);
    expect(divContext.lView!.length).toBeGreaterThan(HEADER_OFFSET);
    expect(divContext.native).toBe(div);

    expect(divContext.lView).toBe(sectionContext.lView);
  });

  it('should cache the element context on a element was preemptively monkey-patched', () => {
    @Component({
      template: ` <section></section> `,
    })
    class StructuredComp {}

    const fixture = TestBed.createComponent(StructuredComp);
    fixture.detectChanges();

    const section = fixture.nativeElement.querySelector('section')! as any;
    const result1 = readPatchedData(section);
    expect(Array.isArray(result1)).toBeTruthy();

    const context = getLContext(section)!;
    const result2 = readPatchedData(section) as any;
    expect(Array.isArray(result2)).toBeFalsy();

    expect(result2).toBe(context);
    expect(result2.lView).toBe(result1);
  });

  it("should cache the element context on an intermediate element that isn't preemptively monkey-patched", () => {
    @Component({
      template: `
        <section>
          <p></p>
        </section>
      `,
    })
    class StructuredComp {}

    const fixture = TestBed.createComponent(StructuredComp);
    fixture.detectChanges();

    const section = fixture.nativeElement.querySelector('section')! as any;
    expect(readPatchedData(section)).toBeTruthy();

    const p = fixture.nativeElement.querySelector('p')! as any;
    expect(readPatchedData(p)).toBeFalsy();

    const pContext = getLContext(p)!;
    expect(pContext.native).toBe(p);
    expect(readPatchedData(p)).toBe(pContext);
  });

  it('should be able to pull in element context data even if the element is decorated using styling', () => {
    @Component({
      template: ` <section></section> `,
    })
    class StructuredComp {}

    const fixture = TestBed.createComponent(StructuredComp);
    fixture.detectChanges();

    const section = fixture.nativeElement.querySelector('section')! as any;
    const result1 = readPatchedData(section) as any;
    expect(Array.isArray(result1)).toBeTruthy();

    const elementResult = result1[HEADER_OFFSET]; // first element
    expect(elementResult).toBe(section);

    const context = getLContext(section)!;
    const result2 = readPatchedData(section);
    expect(Array.isArray(result2)).toBeFalsy();

    expect(context.native).toBe(section);
  });

  it('should monkey-patch immediate child nodes in a content-projected region with a reference to the parent component', () => {
    /*
         <!-- DOM view -->
         <section>
           <projection-comp>
             welcome
             <header>
               <h1>
                 <p>this content is projected</p>
                 this content is projected also
               </h1>
             </header>
           </projection-comp>
         </section>
       */
    @Component({
      selector: 'projector-comp',
      template: `
        welcome
        <header>
          <h1>
            <ng-content></ng-content>
          </h1>
        </header>
      `,
    })
    class ProjectorComp {}

    @Component({
      imports: [ProjectorComp],
      template: `
        <section>
          <projector-comp>
            <p>this content is projected</p>
            this content is projected also
          </projector-comp>
        </section>
      `,
    })
    class ParentComp {}

    const fixture = TestBed.createComponent(ParentComp);
    fixture.detectChanges();

    const host = fixture.nativeElement;
    const textNode = host.firstChild as any;
    const section = host.querySelector('section')! as any;
    const projectorComp = host.querySelector('projector-comp')! as any;
    const header = host.querySelector('header')! as any;
    const h1 = host.querySelector('h1')! as any;
    const p = host.querySelector('p')! as any;
    const pText = p.firstChild as any;
    const projectedTextNode = p.nextSibling;

    expect(projectorComp.children).toContain(header);
    expect(h1.children).toContain(p);

    expect(readPatchedData(textNode)).toBeTruthy();
    expect(readPatchedData(section)).toBeTruthy();
    expect(readPatchedData(projectorComp)).toBeTruthy();
    expect(readPatchedData(header)).toBeTruthy();
    expect(readPatchedData(h1)).toBeFalsy();
    expect(readPatchedData(p)).toBeTruthy();
    expect(readPatchedData(pText)).toBeFalsy();
    expect(readPatchedData(projectedTextNode)).toBeTruthy();

    const parentContext = getLContext(section)!;
    const shadowContext = getLContext(header)!;
    const projectedContext = getLContext(p)!;

    const parentComponentData = parentContext.lView;
    const shadowComponentData = shadowContext.lView;
    const projectedComponentData = projectedContext.lView;

    expect(projectedComponentData).toBe(parentComponentData);
    expect(shadowComponentData).not.toBe(parentComponentData);
  });

  it("should return `null` when an element context is retrieved that isn't situated in Angular", () => {
    const elm1 = document.createElement('div');
    const context1 = getLContext(elm1);
    expect(context1).toBeFalsy();

    const elm2 = document.createElement('div');
    document.body.appendChild(elm2);
    const context2 = getLContext(elm2);
    expect(context2).toBeFalsy();
  });

  it('should return `null` when an element context is retrieved that is a DOM node that was not created by Angular', () => {
    @Component({
      template: ` <section></section> `,
    })
    class StructuredComp {}

    const fixture = TestBed.createComponent(StructuredComp);
    fixture.detectChanges();

    const section = fixture.nativeElement.querySelector('section')! as any;
    const manuallyCreatedElement = document.createElement('div');
    section.appendChild(manuallyCreatedElement);

    const context = getLContext(manuallyCreatedElement);
    expect(context).toBeFalsy();
  });

  it('should by default monkey-patch the bootstrap component with context details', () => {
    @Component({
      template: ``,
    })
    class StructuredComp {}

    const fixture = TestBed.createComponent(StructuredComp);
    fixture.detectChanges();

    const hostElm = fixture.nativeElement;
    const component = fixture.componentInstance;

    const componentLView = readPatchedData(component);
    expect(Array.isArray(componentLView)).toBeTruthy();

    const hostLView = readPatchedData(hostElm) as any;
    expect(hostLView).toBe(componentLView);

    const context1 = getLContext(hostElm)!;
    expect(context1.lView).toBe(hostLView);
    expect(context1.native).toEqual(hostElm);

    const context2 = getLContext(component)!;
    expect(context2).toBe(context1);
    expect(context2.lView).toBe(hostLView);
    expect(context2.native).toEqual(hostElm);
  });

  it('should by default monkey-patch the directives with LView so that they can be examined', () => {
    let myDir1Instance: MyDir1 | null = null;
    let myDir2Instance: MyDir2 | null = null;
    let myDir3Instance: MyDir2 | null = null;

    @Directive({
      selector: '[my-dir-1]',
    })
    class MyDir1 {
      constructor() {
        myDir1Instance = this;
      }
    }

    @Directive({
      selector: '[my-dir-2]',
    })
    class MyDir2 {
      constructor() {
        myDir2Instance = this;
      }
    }

    @Directive({
      selector: '[my-dir-3]',
    })
    class MyDir3 {
      constructor() {
        myDir3Instance = this;
      }
    }

    @Component({
      imports: [MyDir1, MyDir2, MyDir3],
      template: `
        <div my-dir-1 my-dir-2></div>
        <div my-dir-3></div>
      `,
    })
    class StructuredComp {}

    const fixture = TestBed.createComponent(StructuredComp);
    fixture.detectChanges();

    const hostElm = fixture.nativeElement;
    const div1 = hostElm.querySelector('div:first-child')! as any;
    const div2 = hostElm.querySelector('div:last-child')! as any;
    const context = getLContext(hostElm)!;
    const componentView = context.lView![context.nodeIndex];

    expect(componentView).toContain(myDir1Instance);
    expect(componentView).toContain(myDir2Instance);
    expect(componentView).toContain(myDir3Instance);

    expect(Array.isArray(readPatchedData(myDir1Instance))).toBeTruthy();
    expect(Array.isArray(readPatchedData(myDir2Instance))).toBeTruthy();
    expect(Array.isArray(readPatchedData(myDir3Instance))).toBeTruthy();

    const d1Context = getLContext(myDir1Instance)!;
    const d2Context = getLContext(myDir2Instance)!;
    const d3Context = getLContext(myDir3Instance)!;

    expect(d1Context.lView).toEqual(componentView);
    expect(d2Context.lView).toEqual(componentView);
    expect(d3Context.lView).toEqual(componentView);

    expect(readPatchedData(myDir1Instance)).toBe(d1Context);
    expect(readPatchedData(myDir2Instance)).toBe(d2Context);
    expect(readPatchedData(myDir3Instance)).toBe(d3Context);

    expect(d1Context.nodeIndex).toEqual(HEADER_OFFSET);
    expect(d1Context.native).toBe(div1);
    expect(d1Context.directives as any[]).toEqual([myDir1Instance, myDir2Instance]);

    expect(d2Context.nodeIndex).toEqual(HEADER_OFFSET);
    expect(d2Context.native).toBe(div1);
    expect(d2Context.directives as any[]).toEqual([myDir1Instance, myDir2Instance]);

    expect(d3Context.nodeIndex).toEqual(HEADER_OFFSET + 1);
    expect(d3Context.native).toBe(div2);
    expect(d3Context.directives as any[]).toEqual([myDir3Instance]);
  });

  it('should monkey-patch the exact same context instance of the DOM node, component and any directives on the same element', () => {
    let myDir1Instance: MyDir1 | null = null;
    let myDir2Instance: MyDir2 | null = null;
    let childComponentInstance: ChildComp | null = null;

    @Directive({
      selector: '[my-dir-1]',
    })
    class MyDir1 {
      constructor() {
        myDir1Instance = this;
      }
    }

    @Directive({
      selector: '[my-dir-2]',
    })
    class MyDir2 {
      constructor() {
        myDir2Instance = this;
      }
    }

    @Component({
      selector: 'child-comp',
      template: ` <div></div> `,
    })
    class ChildComp {
      constructor() {
        childComponentInstance = this;
      }
    }

    @Component({
      imports: [ChildComp, MyDir1, MyDir2],
      template: ` <child-comp my-dir-1 my-dir-2></child-comp> `,
    })
    class ParentComp {}

    const fixture = TestBed.createComponent(ParentComp);
    fixture.detectChanges();

    const childCompHostElm = fixture.nativeElement.querySelector('child-comp')! as any;

    const lView = readPatchedData(childCompHostElm);
    expect(Array.isArray(lView)).toBeTruthy();
    expect(readPatchedData(myDir1Instance)).toBe(lView);
    expect(readPatchedData(myDir2Instance)).toBe(lView);
    expect(readPatchedData(childComponentInstance)).toBe(lView);

    const childNodeContext = getLContext(childCompHostElm)!;
    expect(childNodeContext.component).toBeFalsy();
    expect(childNodeContext.directives).toBeFalsy();
    assertMonkeyPatchValueIsLView(myDir1Instance);
    assertMonkeyPatchValueIsLView(myDir2Instance);
    assertMonkeyPatchValueIsLView(childComponentInstance);

    expect(getLContext(myDir1Instance)).toBe(childNodeContext);
    expect(childNodeContext.component).toBeFalsy();
    expect(childNodeContext.directives!.length).toEqual(2);
    assertMonkeyPatchValueIsLView(myDir1Instance, false);
    assertMonkeyPatchValueIsLView(myDir2Instance, false);
    assertMonkeyPatchValueIsLView(childComponentInstance);

    expect(getLContext(myDir2Instance)).toBe(childNodeContext);
    expect(childNodeContext.component).toBeFalsy();
    expect(childNodeContext.directives!.length).toEqual(2);
    assertMonkeyPatchValueIsLView(myDir1Instance, false);
    assertMonkeyPatchValueIsLView(myDir2Instance, false);
    assertMonkeyPatchValueIsLView(childComponentInstance);

    expect(getLContext(childComponentInstance)).toBe(childNodeContext);
    expect(childNodeContext.component).toBeTruthy();
    expect(childNodeContext.directives!.length).toEqual(2);
    assertMonkeyPatchValueIsLView(myDir1Instance, false);
    assertMonkeyPatchValueIsLView(myDir2Instance, false);
    assertMonkeyPatchValueIsLView(childComponentInstance, false);

    function assertMonkeyPatchValueIsLView(value: any, yesOrNo = true) {
      expect(Array.isArray(readPatchedData(value))).toBe(yesOrNo);
    }
  });

  it('should monkey-patch sub components with the view data and then replace them with the context result once a lookup occurs', () => {
    @Component({
      selector: 'child-comp',
      template: `
        <div></div>
        <div></div>
        <div></div>
      `,
    })
    class ChildComp {}

    @Component({
      imports: [ChildComp],
      template: `
        <section>
          <child-comp></child-comp>
        </section>
      `,
    })
    class ParentComp {}

    const fixture = TestBed.createComponent(ParentComp);
    fixture.detectChanges();

    const host = fixture.nativeElement;
    const child = host.querySelector('child-comp') as any;
    expect(readPatchedData(child)).toBeTruthy();

    const context = getLContext(child)!;
    expect(readPatchedData(child)).toBeTruthy();

    const componentData = context.lView![context.nodeIndex];
    const component = componentData[CONTEXT];
    expect(component instanceof ChildComp).toBeTruthy();
    expect(readPatchedData(component)).toBe(context.lView);

    const componentContext = getLContext(component)!;
    expect(readPatchedData(component)).toBe(componentContext);
    expect(componentContext.nodeIndex).toEqual(context.nodeIndex);
    expect(componentContext.native).toEqual(context.native);
    expect(componentContext.lView).toEqual(context.lView);
  });
});

describe('sanitization', () => {
  it('should sanitize data using the provided sanitization interface', () => {
    @Component({
      template: ` <a [href]="href()"></a> `,
    })
    class SanitizationComp {
      href = signal<any>('');

      updateLink(href: any) {
        this.href.set(href);
      }
    }

    const sanitizer = new LocalSanitizer((value) => {
      return 'http://bar';
    });

    TestBed.configureTestingModule({
      providers: [
        provideZoneChangeDetection(),
        {
          provide: Sanitizer,
          useValue: sanitizer,
        },
      ],
    });
    const fixture = TestBed.createComponent(SanitizationComp);
    fixture.componentInstance.updateLink('http://foo');
    fixture.detectChanges();

    const anchor = fixture.nativeElement.querySelector('a')!;
    expect(anchor.getAttribute('href')).toEqual('http://bar');

    fixture.componentInstance.updateLink(sanitizer.bypassSecurityTrustUrl('http://foo'));
    fixture.detectChanges();

    expect(anchor.getAttribute('href')).toEqual('http://foo');
  });

  it('should sanitize HostBindings data using provided sanitization interface', () => {
    let hostBindingDir: UnsafeUrlHostBindingDir;

    @Directive({
      selector: '[unsafeUrlHostBindingDir]',
    })
    class UnsafeUrlHostBindingDir {
      @HostBinding() href: any = 'http://href-dir-value';

      constructor() {
        hostBindingDir = this;
      }
    }

    @Component({
      imports: [UnsafeUrlHostBindingDir],
      template: ` <a unsafeUrlHostBindingDir>text</a> `,
      changeDetection: ChangeDetectionStrategy.Eager,
    })
    class SimpleComp {}

    const sanitizer = new LocalSanitizer((value) => 'http://bar');

    TestBed.configureTestingModule({
      providers: [
        provideZoneChangeDetection(),
        {
          provide: Sanitizer,
          useValue: sanitizer,
        },
      ],
    });
    const fixture = TestBed.createComponent(SimpleComp);
    hostBindingDir!.href = 'http://foo';
    fixture.detectChanges();

    const anchor = fixture.nativeElement.querySelector('a')!;
    expect(anchor.getAttribute('href')).toEqual('http://bar');

    hostBindingDir!.href = sanitizer.bypassSecurityTrustUrl('http://foo');
    fixture.detectChanges();

    expect(anchor.getAttribute('href')).toEqual('http://foo');
  });

  it('should throw when binding to animate element with attributeName="href"', () => {
    @Component({
      template: `<svg><animate attributeName="href" [to]="'foo'"></animate></svg>`,
    })
    class TestComp {}

    TestBed.configureTestingModule({
      providers: [provideZoneChangeDetection()],
    });
    const fixture = TestBed.createComponent(TestComp);
    expect(() => fixture.detectChanges()).toThrowError(
      /Angular has detected that the `to` was applied/,
    );
  });

  // The SVG `attributeName` is case-sensitive when accessed via the DOM API
  // (i.e. `setAttribute('attributename', ...)` and `setAttribute('attributeName', ...)`
  // create two distinct attributes). However, the browser tokenizer normalizes
  // the lowercase form `attributename` to `attributeName` on initial parsing,
  // which means the client-side sanitizer still ends up seeing `attributeName`.
  // The SSR renderer (Domino) does not perform this normalization, so we
  // explicitly look up the lowercase form as well to make sure the sanitizer
  // is triggered consistently in both environments.
  for (const attr of ['attributeName', 'attributename', 'attributenAme']) {
    it(`should throw when binding to set element with ${attr}="href"`, () => {
      @Component({
        template: `<svg><set ${attr}="href" [attr.to]="'foo'"></set></svg>`,
      })
      class TestComp {}

      TestBed.configureTestingModule({
        providers: [provideZoneChangeDetection()],
      });
      const fixture = TestBed.createComponent(TestComp);
      expect(() => fixture.detectChanges()).toThrowError(
        /Angular has detected that the `to` was applied/,
      );
    });
  }

  // One carrier per attribute: directive metadata has to be statically analyzable, so the bound
  // attribute name cannot be interpolated into `host`.
  const UNSAFE_VALUE = 'javascript:alert(1)';

  @Directive({selector: '[bind-to]', host: {'[attr.to]': 'value'}})
  class BindTo {
    value = UNSAFE_VALUE;
  }

  @Directive({selector: '[bind-from]', host: {'[attr.from]': 'value'}})
  class BindFrom {
    value = UNSAFE_VALUE;
  }

  @Directive({selector: '[bind-values]', host: {'[attr.values]': 'value'}})
  class BindValues {
    value = UNSAFE_VALUE;
  }

  @Directive({selector: '[bind-attribute-name]', host: {'[attr.attributeName]': 'value'}})
  class BindAttributeName {
    value = UNSAFE_VALUE;
  }

  const attrCarriers = {
    'to': BindTo,
    'from': BindFrom,
    'values': BindValues,
    'attributeName': BindAttributeName,
  };

  // Binds one attribute on a host element created in the HTML namespace. Going through a concrete
  // `hostElement` keeps the tag name out of the template, which lets the cases below be table
  // driven. Returns the change detection call so the caller can assert on it.
  function bindAttributeOutsideSvg(
    tagName: string,
    attrName: keyof typeof attrCarriers,
    staticAttributeName: string,
  ): () => void {
    @Component({
      template: '',
    })
    class DynamicHost {}

    const hostElement = document.createElement(tagName);
    hostElement.setAttribute('attributeName', staticAttributeName);

    const componentRef = createComponent(DynamicHost, {
      hostElement,
      environmentInjector: TestBed.inject(EnvironmentInjector),
      directives: [attrCarriers[attrName]],
    });

    return () => {
      try {
        componentRef.changeDetectorRef.detectChanges();
      } finally {
        componentRef.destroy();
      }
    };
  }

  // An animation element declared outside of an `<svg>` is created in the HTML namespace, but still
  // animates once it ends up inside an `<svg>` subtree - for example when it is projected into one
  // and the server-rendered markup is re-parsed by the browser.
  const svgAnimationAttrs: Record<string, (keyof typeof attrCarriers)[]> = {
    'set': ['to', 'attributeName'],
    'animate': ['to', 'from', 'values', 'attributeName'],
    'animateMotion': ['attributeName'],
    'animateTransform': ['attributeName'],
  };

  for (const [tagName, attrNames] of Object.entries(svgAnimationAttrs)) {
    for (const attrName of attrNames) {
      it(`should throw when binding to \`${attrName}\` on a <${tagName}> outside of an svg element`, () => {
        const detectChanges = bindAttributeOutsideSvg(tagName, attrName, 'href');

        // The tag name is reported as the security check lower-cased it.
        expect(detectChanges).toThrowError(
          new RegExp(
            `Angular has detected that the \`${attrName}\` was applied as a binding ` +
              `to the <${tagName.toLowerCase()}> element`,
          ),
        );
      });
    }
  }

  it('should throw when binding to a set element projected into an svg element', () => {
    @Component({
      selector: 'svg-wrapper',
      template: `
        <svg>
          <a>
            <g>
              <ng-content></ng-content>
            </g>
          </a>
        </svg>
      `,
    })
    class SvgWrapper {}

    @Component({
      selector: 'test-comp',
      imports: [SvgWrapper],
      template: `
        <svg-wrapper>
          <set attributeName="href" [attr.to]="'javascript:alert(1)'"></set>
        </svg-wrapper>
      `,
    })
    class TestComp {}

    const fixture = TestBed.createComponent(TestComp);
    expect(() => fixture.detectChanges()).toThrowError(
      /Angular has detected that the `to` was applied/,
    );
  });

  it('should throw when binding to a dynamically created set component host', () => {
    @Component({
      selector: 'set[drilldown]',
      template: '',
      host: {
        'attributeName': 'href',
        '[attr.to]': 'target',
      },
    })
    class DynamicSetComp {
      target = 'javascript:alert(1)';
    }

    @Component({
      selector: 'test-comp',
      template: '',
    })
    class TestComp {
      readonly viewContainerRef = inject(ViewContainerRef);
    }

    const fixture = TestBed.createComponent(TestComp);
    fixture.componentInstance.viewContainerRef.createComponent(DynamicSetComp);

    expect(() => fixture.detectChanges()).toThrowError(
      /Angular has detected that the `to` was applied/,
    );
  });

  it('should not throw when binding to a set element outside of an svg element when attributeName is not href', () => {
    expect(bindAttributeOutsideSvg('set', 'to', 'display')).not.toThrow();
  });

  it('should not throw when binding to animate element when attributeName is not href', () => {
    @Component({
      template: `<svg><animate attributeName="display" [to]="'foo'"></animate></svg>`,
    })
    class TestComp {}

    TestBed.configureTestingModule({
      providers: [provideZoneChangeDetection()],
    });
    const fixture = TestBed.createComponent(TestComp);
    expect(() => fixture.detectChanges()).not.toThrow();
  });

  for (const [tag, attr] of [
    ['animate', 'values'],
    ['animate', 'to'],
    ['animate', 'from'],
    ['set', 'to'],
  ] as const) {
    it(`should throw when binding [attr.${attr}] on <${tag}> with prefixed attributeName="foo:href"`, async () => {
      @Component({
        template: `<svg xmlns:foo="http://www.w3.org/1999/xlink">
          <a><${tag} attributeName="foo:href" [attr.${attr}]="val()" /></a>
        </svg>`,
      })
      class TestComp {
        val = signal('javascript:alert(1)');
      }

      const fixture = TestBed.createComponent(TestComp);
      await expectAsync(fixture.whenStable()).toBeRejectedWithError(
        new RegExp(
          `NG0910: Angular has detected that the \`${attr}\` was applied as a binding to the <${tag}> element[\\s\\S]*` +
            `To fix this, switch the \`${attr}\` binding to a static attribute`,
        ),
      );
    });
  }

  for (const attrValue of [
    'FOO:HREF',
    'xlink:href',
    ':href',
    ' href ',
    ' foo : href ',
    'foo:href:x',
    'a:b:href',
  ]) {
    it(`should throw when binding [attr.values] on <animate> with attributeName="${attrValue}"`, async () => {
      @Component({
        template: `<svg xmlns:foo="http://www.w3.org/1999/xlink">
          <a><animate attributeName="${attrValue}" [attr.values]="val()" /></a>
        </svg>`,
      })
      class TestComp {
        val = signal('javascript:alert(1)');
      }

      const fixture = TestBed.createComponent(TestComp);
      await expectAsync(fixture.whenStable()).toBeRejectedWithError(
        /NG0910: Angular has detected that the `values` was applied as a binding to the <animate> element[\s\S]*To fix this, switch the `values` binding to a static attribute/,
      );
    });
  }

  for (const attrKey of ['attributename', 'attributenAme']) {
    it(`should throw when binding [attr.values] on <animate> with ${attrKey}="foo:href"`, async () => {
      @Component({
        template: `<svg xmlns:foo="http://www.w3.org/1999/xlink">
          <a><animate ${attrKey}="foo:href" [attr.values]="val()" /></a>
        </svg>`,
      })
      class TestComp {
        val = signal('javascript:alert(1)');
      }

      const fixture = TestBed.createComponent(TestComp);
      await expectAsync(fixture.whenStable()).toBeRejectedWithError(
        /NG0910: Angular has detected that the `values` was applied as a binding to the <animate> element[\s\S]*To fix this, switch the `values` binding to a static attribute/,
      );
    });
  }

  it('should throw when a directive host binds [attr.to] with attributeName="foo:href"', async () => {
    @Directive({
      selector: '[animateHostTo]',
      host: {
        'attributeName': 'foo:href',
        '[attr.to]': 'val()',
      },
    })
    class AnimateHostTo {
      val = signal('javascript:alert(1)');
    }

    @Component({
      imports: [AnimateHostTo],
      template: `<svg xmlns:foo="http://www.w3.org/1999/xlink">
        <a><animate animateHostTo /></a>
      </svg>`,
    })
    class TestComp {}

    const fixture = TestBed.createComponent(TestComp);
    await expectAsync(fixture.whenStable()).toBeRejectedWithError(
      /NG0910: Angular has detected that the `to` was applied as a binding to the <animate> element[\s\S]*To fix this, switch the `to` binding to a static attribute/,
    );
  });

  it('should throw when a directive host binds [attr.values] with attributeName="foo:href"', async () => {
    @Directive({
      selector: '[animateHostValues]',
      host: {
        'attributeName': 'foo:href',
        '[attr.values]': 'val()',
      },
    })
    class AnimateHostValues {
      val = signal('javascript:alert(1)');
    }

    @Component({
      imports: [AnimateHostValues],
      template: `<svg xmlns:foo="http://www.w3.org/1999/xlink">
        <a><animate animateHostValues /></a>
      </svg>`,
    })
    class TestComp {}

    const fixture = TestBed.createComponent(TestComp);
    await expectAsync(fixture.whenStable()).toBeRejectedWithError(
      /NG0910: Angular has detected that the `values` was applied as a binding to the <animate> element[\s\S]*To fix this, switch the `values` binding to a static attribute/,
    );
  });

  for (const attrValue of ['foo:opacity', 'href:opacity']) {
    it(`should not throw when binding [attr.values] on <animate> with safe prefixed attributeName="${attrValue}"`, async () => {
      @Component({
        template: `<svg xmlns:foo="http://www.w3.org/1999/xlink">
          <a><animate attributeName="${attrValue}" [attr.values]="val()" /></a>
        </svg>`,
      })
      class TestComp {
        val = signal('0;1');
      }

      const fixture = TestBed.createComponent(TestComp);
      await fixture.whenStable();

      const animate = fixture.nativeElement.querySelector('animate')!;
      expect(animate.getAttribute('values')).toBe('0;1');
    });
  }

  it('should not throw when binding [attr.values] on <foo:animate> with safe attributeName="opacity"', async () => {
    @Component({
      schemas: [NO_ERRORS_SCHEMA],
      template: `<foo:animate attributeName="opacity" [attr.values]="val()"></foo:animate>`,
    })
    class TestComp {
      val = signal('0;1');
    }

    const fixture = TestBed.createComponent(TestComp);
    await fixture.whenStable();

    const animate = fixture.nativeElement.querySelector('animate')!;
    expect(animate.getAttribute('values')).toBe('0;1');
  });

  it('should throw when binding [attr.values] on <foo:animate> with attributeName="foo:href"', async () => {
    @Component({
      schemas: [NO_ERRORS_SCHEMA],
      template: `<foo:animate attributeName="foo:href" [attr.values]="val()"></foo:animate>`,
    })
    class TestComp {
      val = signal('javascript:alert(1)');
    }

    const fixture = TestBed.createComponent(TestComp);
    await expectAsync(fixture.whenStable()).toBeRejectedWithError(
      /NG0910: Angular has detected that the `values` was applied as a binding to the <animate> element/,
    );
  });

  it('should throw when binding [attr.values] on <SVG:animate> with attributeName="href"', async () => {
    @Component({
      schemas: [NO_ERRORS_SCHEMA],
      template: `<SVG:animate attributeName="href" [attr.values]="val()"></SVG:animate>`,
    })
    class TestComp {
      val = signal('javascript:alert(1)');
    }

    const fixture = TestBed.createComponent(TestComp);
    await expectAsync(fixture.whenStable()).toBeRejectedWithError(
      /NG0910: Angular has detected that the `values` was applied as a binding to the <animate> element/,
    );
  });

  for (const tag of ['MATH:foobar', 'MATH:mi']) {
    it(`should sanitize javascript: URLs in [attr.href] on <${tag}>`, async () => {
      @Component({
        schemas: [NO_ERRORS_SCHEMA],
        template: `<${tag} [attr.href]="unsafeUrl()"></${tag}>`,
      })
      class TestComp {
        unsafeUrl = signal('javascript:alert(1)');
      }

      const fixture = TestBed.createComponent(TestComp);
      await fixture.whenStable();

      const localName = tag.split(':')[1];
      const el = fixture.nativeElement.querySelector(localName)!;
      expect(el.getAttribute('href')).toBe('unsafe:javascript:alert(1)');
    });
  }

  for (const tag of ['MATH:base', 'MATH:link', 'math:base', 'math:link']) {
    it(`should treat [attr.href] on <${tag}> as RESOURCE_URL`, async () => {
      @Component({
        schemas: [NO_ERRORS_SCHEMA],
        template: `<${tag} [attr.href]="url()"></${tag}>`,
      })
      class TestComp {
        url = signal('https://example.com/');
      }

      const fixture = TestBed.createComponent(TestComp);
      await expectAsync(fixture.whenStable()).toBeRejectedWithError(
        /NG0904: unsafe value used in a resource URL/,
      );
    });
  }

  for (const [tag, attr] of [
    ['math:animate', 'values'],
    ['math:set', 'to'],
  ] as const) {
    it(`should throw when binding [attr.${attr}] on <${tag}> with attributeName="href"`, async () => {
      @Component({
        schemas: [NO_ERRORS_SCHEMA],
        template: `<svg>
          <a><${tag} attributeName="href" [attr.${attr}]="val()"></${tag}></a>
        </svg>`,
      })
      class TestComp {
        val = signal('javascript:alert(1)');
      }

      const fixture = TestBed.createComponent(TestComp);
      await expectAsync(fixture.whenStable()).toBeRejectedWithError(
        /NG0910: Angular has detected that/,
      );
    });
  }

  it('should allow safe [attr.to] binding on <math><set> without attributeName targeting href', async () => {
    @Component({
      schemas: [NO_ERRORS_SCHEMA],
      template: `<math><set [attr.to]="val()"></set></math>`,
    })
    class TestComp {
      val = signal('safe');
    }

    const fixture = TestBed.createComponent(TestComp);
    await fixture.whenStable();

    const setEl = fixture.nativeElement.querySelector('set')!;
    expect(setEl.getAttribute('to')).toBe('safe');
  });

  it('should sanitize directive host [attr.href] on uppercase <MATH:mi> without NO_ERRORS_SCHEMA', async () => {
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
      template: `<math><MATH:mi bindHref>Link</MATH:mi></math>`,
    })
    class TestComp {}

    const fixture = TestBed.createComponent(TestComp);
    await fixture.whenStable();

    const el = fixture.nativeElement.querySelector('mi')!;
    expect(el.getAttribute('href')).toBe('unsafe:javascript:alert(1)');
  });

  for (const tag of ['set', 'text']) {
    it(`should sanitize [attr.href] on MathML <${tag}> without clobbering with SVG namespace`, async () => {
      @Component({
        schemas: [NO_ERRORS_SCHEMA],
        template: `<math><${tag} [attr.href]="unsafeUrl()">Link</${tag}></math>`,
      })
      class TestComp {
        unsafeUrl = signal('javascript:alert(1)');
      }

      const fixture = TestBed.createComponent(TestComp);
      await fixture.whenStable();

      const el = fixture.nativeElement.querySelector(tag)!;
      expect(el.getAttribute('href')).toBe('unsafe:javascript:alert(1)');
    });
  }

  for (const ns of ['foo', 'xhtml']) {
    for (const tag of ['mi', 'set', 'text', 'foobar']) {
      it(`should sanitize [attr.href] on custom-namespaced <${ns}:${tag}> inside <math>`, async () => {
        @Component({
          schemas: [NO_ERRORS_SCHEMA],
          template: `<math><${ns}:${tag} [attr.href]="unsafeUrl()">Link</${ns}:${tag}></math>`,
        })
        class TestComp {
          unsafeUrl = signal('javascript:alert(1)');
        }

        const fixture = TestBed.createComponent(TestComp);
        await fixture.whenStable();

        const el = fixture.nativeElement.querySelector(tag)!;
        expect(el.getAttribute('href')).toBe('unsafe:javascript:alert(1)');
      });
    }
  }

  it('should create uppercase <SVG:a> in SVG namespace and sanitize [attr.href]', async () => {
    @Component({
      template: `<SVG:a [attr.href]="unsafeUrl()">Link</SVG:a>`,
    })
    class TestComp {
      unsafeUrl = signal('javascript:alert(1)');
    }

    const fixture = TestBed.createComponent(TestComp);
    await fixture.whenStable();

    const el = fixture.nativeElement.querySelector('a')!;
    expect(el.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(el.getAttribute('href')).toBe('unsafe:javascript:alert(1)');
  });

  it('should throw on uppercase iframe element', () => {
    @Directive({
      selector: '[unsafeUrlHostBindingDir]',
      host: {
        '[attr.src]': '"http://src-dir-value"',
      },
    })
    class UnsafeUrlHostBindingDir {}

    @Component({
      imports: [UnsafeUrlHostBindingDir],
      template: ` <IFRAME unsafeUrlHostBindingDir></IFRAME>`,
    })
    class SimpleComp {}

    const fixture = TestBed.createComponent(SimpleComp);
    expect(() => fixture.detectChanges()).toThrowError(
      /NG0904: unsafe value used in a resource URL/,
    );
  });

  it('should throw on uppercase SRC attribute on iframe element', () => {
    @Directive({
      selector: '[unsafeUrlHostBindingDir]',
      host: {
        '[attr.SRC]': '"http://src-dir-value"',
      },
    })
    class UnsafeUrlHostBindingDir {}

    @Component({
      imports: [UnsafeUrlHostBindingDir],
      template: ` <iframe unsafeUrlHostBindingDir></iframe>`,
    })
    class SimpleComp {}

    const fixture = TestBed.createComponent(SimpleComp);
    expect(() => fixture.detectChanges()).toThrowError(
      /NG0904: unsafe value used in a resource URL/,
    );
  });
});

class LocalSanitizedValue {
  constructor(public value: any) {}
  toString() {
    return this.value;
  }
}

class LocalSanitizer implements Sanitizer {
  constructor(private _interceptor: (value: string | null | any) => string) {}

  sanitize(context: SecurityContext, value: LocalSanitizedValue | string | null): string | null {
    if (value instanceof LocalSanitizedValue) {
      return value.toString();
    }
    return this._interceptor(value);
  }

  bypassSecurityTrustHtml(value: string) {}
  bypassSecurityTrustStyle(value: string) {}
  bypassSecurityTrustScript(value: string) {}
  bypassSecurityTrustResourceUrl(value: string) {}

  bypassSecurityTrustUrl(value: string) {
    return new LocalSanitizedValue(value);
  }
}
