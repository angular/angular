/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ChangeDetectionStrategy, Component, PLATFORM_ID, Provider, signal} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {DomSanitizer} from '@angular/platform-browser';
import {isBrowser} from '@angular/private/testing';
import {DOCUMENT, IMAGE_CONFIG, ImageConfig} from '../../index';
import {
  IMAGE_LOADER,
  ImageLoader,
  ImageLoaderConfig,
} from '../../src/directives/ng_optimized_image/image_loaders/image_loader';
import {LCPImageObserver} from '../../src/directives/ng_optimized_image/lcp_image_observer';
import {NgOptimizedImage} from '../../src/directives/ng_optimized_image/ng_optimized_image';
import {NgOptimizedSource} from '../../src/directives/ng_optimized_image/ng_optimized_source';
import {
  PRECONNECT_CHECK_BLOCKLIST,
  PreconnectLinkChecker,
} from '../../src/directives/ng_optimized_image/preconnect_link_checker';
import {PRELOADED_IMAGES} from '../../src/directives/ng_optimized_image/tokens';
import {PLATFORM_SERVER_ID} from '../../src/platform_id';

describe('NgOptimizedSource (<picture> support)', () => {
  const defaultLoader: ImageLoader = (config: ImageLoaderConfig) => {
    const isAbsolute = /^https?:\/\//.test(config.src);
    const base = isAbsolute ? config.src : `https://example.com/${config.src}`;
    const params: string[] = [];
    if (config.width) {
      params.push(`w=${config.width}`);
    }
    if (config.height) {
      params.push(`h=${config.height}`);
    }
    return params.length > 0 ? `${base}?${params.join('&')}` : base;
  };

  function configureTestingModule(config?: {
    imageLoader?: ImageLoader;
    noLoader?: boolean;
    imageConfig?: ImageConfig;
    extraProviders?: Provider[];
  }): void {
    const providers: Provider[] = [
      {provide: DOCUMENT, useValue: window.document},
      {provide: PRECONNECT_CHECK_BLOCKLIST, useValue: 'https://example.com'},
      ...(config?.noLoader
        ? []
        : [{provide: IMAGE_LOADER, useValue: config?.imageLoader ?? defaultLoader}]),
      ...(config?.imageConfig ? [{provide: IMAGE_CONFIG, useValue: config.imageConfig}] : []),
      ...(config?.extraProviders ?? []),
    ];
    TestBed.configureTestingModule({providers});
  }

  afterEach(() => {
    const head = window.document?.head;
    if (head) {
      head.querySelectorAll('link[rel="preload"]').forEach((el) => el.remove());
    }
  });

  describe('basic rendering and loader integration', () => {
    it('should set plain srcset on <source> when no image loader is configured', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" type="image/avif" />
            <source ngSrc="hero.webp" type="image/webp" />
            <img ngSrc="hero.jpg" width="800" height="600" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule({noLoader: true});
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      const sources = fixture.nativeElement.querySelectorAll('source');
      const img = fixture.nativeElement.querySelector('img') as HTMLImageElement;

      expect(sources.length).toBe(2);
      expect(sources[0].getAttribute('srcset')).toBe('hero.avif');
      expect(sources[0].getAttribute('type')).toBe('image/avif');
      expect(sources[1].getAttribute('srcset')).toBe('hero.webp');
      expect(sources[1].getAttribute('type')).toBe('image/webp');
      expect(img.getAttribute('src')).toBe('hero.jpg');
    });

    it('should generate automatic fixed 1x/2x srcset inheriting width/height from <img>', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" type="image/avif" />
            <img ngSrc="hero.jpg" width="400" height="200" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule();
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      const source = fixture.nativeElement.querySelector('source') as HTMLSourceElement;
      expect(source.getAttribute('srcset')).toBe(
        'https://example.com/hero.avif?w=400&h=200 1x, https://example.com/hero.avif?w=800&h=400 2x',
      );
      expect(source.hasAttribute('width')).toBe(false);
      expect(source.hasAttribute('height')).toBe(false);
    });

    it('should generate automatic responsive srcset inheriting sizes from <img>', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" type="image/avif" />
            <img ngSrc="hero.jpg" width="400" height="200" sizes="50vw" priority />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule({imageConfig: {breakpoints: [400, 800]}});
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      const source = fixture.nativeElement.querySelector('source') as HTMLSourceElement;
      expect(source.getAttribute('srcset')).toBe(
        'https://example.com/hero.avif?w=400&h=200 400w, https://example.com/hero.avif?w=800&h=400 800w',
      );
      expect(source.getAttribute('sizes')).toBe('50vw');
    });

    it('should inherit 100vw sizes from <img fill>', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" type="image/avif" />
            <img ngSrc="hero.jpg" fill priority />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule({imageConfig: {breakpoints: [400, 640, 1280]}});
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      const source = fixture.nativeElement.querySelector('source') as HTMLSourceElement;
      // Full-viewport 100vw filters out breakpoints below 640.
      expect(source.getAttribute('srcset')).toBe(
        'https://example.com/hero.avif?w=640 640w, https://example.com/hero.avif?w=1280 1280w',
      );
      expect(source.getAttribute('sizes')).toBe('100vw');
    });

    it('should set <source srcset> before <img src> in the DOM', async () => {
      if (!isBrowser) return;

      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" type="image/avif" />
            <img ngSrc="hero.jpg" width="400" height="200" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule();
      const order: string[] = [];
      const origSetAttribute = window.Element.prototype.setAttribute;
      spyOn(window.Element.prototype, 'setAttribute').and.callFake(function (
        this: Element,
        name: string,
        value: string,
      ) {
        if (this.tagName === 'SOURCE' && name === 'srcset') {
          order.push('source:srcset');
        } else if (this.tagName === 'IMG' && name === 'src') {
          order.push('img:src');
        }
        return origSetAttribute.call(this, name, value);
      });

      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      expect(order).toEqual(['source:srcset', 'img:src']);
    });

    it('should support SafeResourceUrl for ngSrc on <source>', async () => {
      @Component({
        template: `
          <picture>
            <source [ngSrc]="safeUrl()" type="image/avif" />
            <img ngSrc="hero.jpg" width="400" height="200" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {
        readonly safeUrl = signal(
          TestBed.inject(DomSanitizer).bypassSecurityTrustResourceUrl('safe/hero.avif'),
        );
      }

      configureTestingModule({noLoader: true});
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      const source = fixture.nativeElement.querySelector('source') as HTMLSourceElement;
      expect(source.getAttribute('srcset')).toBe('safe/hero.avif');
    });
  });

  describe('art direction and format switching', () => {
    it('should support static and bound [media] and [type]', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="desktop.avif" [media]="desktopMedia()" [type]="avifType()" />
            <source ngSrc="mobile.webp" media="(max-width: 767px)" type="image/webp" />
            <img ngSrc="fallback.jpg" width="800" height="600" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {
        readonly desktopMedia = signal('(min-width: 768px)');
        readonly avifType = signal('image/avif');
      }

      configureTestingModule({noLoader: true});
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      const sources = fixture.nativeElement.querySelectorAll('source');
      expect(sources[0].getAttribute('media')).toBe('(min-width: 768px)');
      expect(sources[0].getAttribute('type')).toBe('image/avif');
      expect(sources[1].getAttribute('media')).toBe('(max-width: 767px)');
      expect(sources[1].getAttribute('type')).toBe('image/webp');
    });

    it('should set width/height attributes and use <source> aspect ratio in loader calls', async () => {
      const loaderCalls: ImageLoaderConfig[] = [];
      const trackingLoader: ImageLoader = (config) => {
        loaderCalls.push({...config});
        return `https://example.com/${config.src}?w=${config.width ?? ''}&h=${config.height ?? ''}`;
      };

      @Component({
        template: `
          <picture>
            <source
              ngSrc="mobile.avif"
              media="(max-width: 767px)"
              width="400"
              height="400"
              sizes="100vw"
            />
            <img ngSrc="desktop.jpg" width="1200" height="600" priority />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule({
        imageLoader: trackingLoader,
        imageConfig: {breakpoints: [800]},
      });
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      const source = fixture.nativeElement.querySelector('source') as HTMLSourceElement;
      expect(source.getAttribute('width')).toBe('400');
      expect(source.getAttribute('height')).toBe('400');

      const sourceBreakpointCall = loaderCalls.find(
        (call) => call.src === 'mobile.avif' && call.width === 800,
      );
      expect(sourceBreakpointCall?.height).toBe(800);
    });

    it('should use <source> dimensions for distortion check when currentSrc matches a <source>', async () => {
      if (!isBrowser) return;

      @Component({
        template: `
          <picture>
            <source ngSrc="square.avif" media="(max-width: 767px)" width="200" height="200" />
            <img ngSrc="wide.jpg" width="400" height="200" style="width: 200px; height: 200px;" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule();
      const warnSpy = spyOn(console, 'warn');
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      const img = fixture.nativeElement.querySelector('img') as HTMLImageElement;
      Object.defineProperty(img, 'naturalWidth', {get: () => 200, configurable: true});
      Object.defineProperty(img, 'naturalHeight', {get: () => 200, configurable: true});
      Object.defineProperty(img, 'currentSrc', {
        get: () => 'https://example.com/square.avif?w=200&h=200',
        configurable: true,
      });

      img.dispatchEvent(new Event('load'));
      expect(warnSpy).not.toHaveBeenCalled();
    });
  });

  describe('explicit ngSrcset, sizes, loaderParams, and disableOptimizedSrcset', () => {
    it('should rewrite explicit width-descriptor ngSrcset', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" ngSrcset="400w, 800w" sizes="50vw" />
            <img ngSrc="hero.jpg" width="800" height="600" priority />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule();
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      const source = fixture.nativeElement.querySelector('source') as HTMLSourceElement;
      expect(source.getAttribute('srcset')).toBe(
        'https://example.com/hero.avif?w=400&h=300 400w, https://example.com/hero.avif?w=800&h=600 800w',
      );
      expect(source.getAttribute('sizes')).toBe('50vw');
    });

    it('should rewrite explicit density-descriptor ngSrcset using sibling <img> width', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" ngSrcset="1x, 2x" />
            <img ngSrc="hero.jpg" width="300" height="150" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule();
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      const source = fixture.nativeElement.querySelector('source') as HTMLSourceElement;
      expect(source.getAttribute('srcset')).toBe(
        'https://example.com/hero.avif?w=300&h=150 1x, https://example.com/hero.avif?w=600&h=300 2x',
      );
    });

    it('should rewrite explicit density-descriptor ngSrcset using <source> own width', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" ngSrcset="1x, 2x" width="200" height="200" />
            <img ngSrc="hero.jpg" width="400" height="200" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule();
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      const source = fixture.nativeElement.querySelector('source') as HTMLSourceElement;
      expect(source.getAttribute('srcset')).toBe(
        'https://example.com/hero.avif?w=200&h=200 1x, https://example.com/hero.avif?w=400&h=400 2x',
      );
    });

    it('should throw when density descriptors are used without any width', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" ngSrcset="1x, 2x" />
            <img ngSrc="hero.jpg" fill />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule();
      const fixture = TestBed.createComponent(TestCmp);
      await expectAsync(fixture.whenStable()).toBeRejectedWithError(/NG02952.*density descriptors/);
    });

    it('should throw when ngSrcset exceeds ABSOLUTE_SRCSET_DENSITY_CAP', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" ngSrcset="1x, 4x" />
            <img ngSrc="hero.jpg" width="400" height="200" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule();
      const fixture = TestBed.createComponent(TestCmp);
      await expectAsync(fixture.whenStable()).toBeRejectedWithError(
        /NG02952.*unsupported image density/,
      );
    });

    it('should prepend "auto, " to sizes for lazy images and omit it for eager/priority', async () => {
      @Component({
        template: `
          <picture class="lazy">
            <source ngSrc="lazy.avif" ngSrcset="400w, 800w" />
            <img ngSrc="lazy.jpg" width="400" height="200" />
          </picture>
          <picture class="eager">
            <source ngSrc="eager.avif" ngSrcset="400w, 800w" sizes="50vw" />
            <img ngSrc="eager.jpg" width="400" height="200" loading="eager" />
          </picture>
          <picture class="priority">
            <source ngSrc="prio.avif" ngSrcset="400w, 800w" sizes="50vw" />
            <img ngSrc="prio.jpg" width="400" height="200" priority />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule();
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      expect(fixture.nativeElement.querySelector('picture.lazy source').getAttribute('sizes')).toBe(
        'auto, 100vw',
      );
      expect(
        fixture.nativeElement.querySelector('picture.eager source').getAttribute('sizes'),
      ).toBe('50vw');
      expect(
        fixture.nativeElement.querySelector('picture.priority source').getAttribute('sizes'),
      ).toBe('50vw');
    });

    it('should support loaderParams and disableOptimizedSrcset independently of <img>', async () => {
      const loaderCalls: ImageLoaderConfig[] = [];
      const customLoader: ImageLoader = (config) => {
        loaderCalls.push({...config});
        const suffix = config.loaderParams?.['format']
          ? `&fmt=${config.loaderParams['format']}`
          : '';
        return `https://example.com/${config.src}?w=${config.width ?? ''}${suffix}`;
      };

      @Component({
        template: `
          <picture>
            <source ngSrc="custom.img" [loaderParams]="{format: 'avif'}" disableOptimizedSrcset />
            <img ngSrc="fallback.img" width="400" height="200" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule({imageLoader: customLoader});
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      const source = fixture.nativeElement.querySelector('source') as HTMLSourceElement;
      const img = fixture.nativeElement.querySelector('img') as HTMLImageElement;

      expect(source.getAttribute('srcset')).toBe('https://example.com/custom.img?w=&fmt=avif');
      expect(img.getAttribute('srcset')).toContain('w=400');
      expect(img.getAttribute('srcset')).not.toContain('fmt=avif');
    });
  });

  describe('dynamic changes', () => {
    it('should update srcset and LCPImageObserver when ngSrc changes after init', async () => {
      @Component({
        template: `
          <picture>
            <source [ngSrc]="sourceSrc()" type="image/avif" disableOptimizedSrcset />
            <img ngSrc="hero.jpg" width="400" height="200" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {
        readonly sourceSrc = signal('initial.avif');
      }

      configureTestingModule();
      const lcpObserver = TestBed.inject(LCPImageObserver);
      const updateSpy = spyOn(lcpObserver, 'updateImage');

      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      const source = fixture.nativeElement.querySelector('source') as HTMLSourceElement;
      expect(source.getAttribute('srcset')).toBe('https://example.com/initial.avif');

      fixture.componentInstance.sourceSrc.set('updated.avif');
      await fixture.whenStable();

      expect(source.getAttribute('srcset')).toBe('https://example.com/updated.avif');
      expect(updateSpy).toHaveBeenCalledWith(
        'https://example.com/initial.avif',
        'https://example.com/updated.avif',
      );
    });

    it('should initialize a <source> added dynamically after <img> has initialized', async () => {
      @Component({
        template: `
          <picture>
            @if (showAvif()) {
              <source ngSrc="dynamic.avif" type="image/avif" />
            }
            <img ngSrc="hero.jpg" width="400" height="200" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {
        readonly showAvif = signal(false);
      }

      configureTestingModule({noLoader: true});
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      expect(fixture.nativeElement.querySelector('source')).toBeNull();

      fixture.componentInstance.showAvif.set(true);
      await fixture.whenStable();

      const source = fixture.nativeElement.querySelector('source') as HTMLSourceElement;
      expect(source).not.toBeNull();
      expect(source.getAttribute('srcset')).toBe('dynamic.avif');
      expect(source.getAttribute('type')).toBe('image/avif');
    });
  });

  describe('SSR preload <link> generation', () => {
    beforeEach(() => {
      globalThis['ngServerMode'] = true;
    });

    afterEach(() => {
      globalThis['ngServerMode'] = undefined;
    });

    it('should emit only the first preload link for pure format switching', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" type="image/avif" ngSrcset="400w, 800w" sizes="100vw" />
            <source ngSrc="hero.webp" type="image/webp" ngSrcset="400w, 800w" sizes="100vw" />
            <img ngSrc="hero.jpg" width="800" height="600" priority crossorigin="anonymous" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule({
        extraProviders: [{provide: PLATFORM_ID, useValue: PLATFORM_SERVER_ID}],
      });
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      const links = Array.from(
        TestBed.inject(DOCUMENT).head.querySelectorAll('link[rel="preload"]'),
      );
      expect(links.length).toBe(1);
      expect(links[0].getAttribute('as')).toBe('image');
      expect(links[0].getAttribute('type')).toBe('image/avif');
      expect(links[0].getAttribute('crossorigin')).toBe('anonymous');
      expect(links[0].getAttribute('imagesizes')).toBe('100vw');
      expect(links[0].getAttribute('imagesrcset')).toContain('hero.avif');
      expect(links[0].getAttribute('fetchpriority')).toBe('high');
    });

    it('should emit one preload link per distinct media query in document order', async () => {
      @Component({
        template: `
          <picture>
            <source
              ngSrc="desktop.avif"
              type="image/avif"
              media="(min-width: 768px)"
              ngSrcset="800w, 1200w"
            />
            <source
              ngSrc="desktop.webp"
              type="image/webp"
              media="(min-width: 768px)"
              ngSrcset="800w, 1200w"
            />
            <source
              ngSrc="mobile.avif"
              type="image/avif"
              media="(max-width: 767px)"
              ngSrcset="400w"
            />
            <source
              ngSrc="mobile.webp"
              type="image/webp"
              media="(max-width: 767px)"
              ngSrcset="400w"
            />
            <img ngSrc="fallback.jpg" width="800" height="600" priority />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule({
        extraProviders: [{provide: PLATFORM_ID, useValue: PLATFORM_SERVER_ID}],
      });
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      const links = Array.from(
        TestBed.inject(DOCUMENT).head.querySelectorAll('link[rel="preload"]'),
      );
      expect(links.length).toBe(2);
      expect(links[0].getAttribute('media')).toBe('(min-width: 768px)');
      expect(links[0].getAttribute('type')).toBe('image/avif');
      expect(links[0].getAttribute('href')).toContain('desktop.avif');
      expect(links[1].getAttribute('media')).toBe('(max-width: 767px)');
      expect(links[1].getAttribute('type')).toBe('image/avif');
      expect(links[1].getAttribute('href')).toContain('mobile.avif');
    });

    it('should deduplicate preload links by src, crossorigin, media, and type', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="shared.img" media="(min-width: 768px)" type="image/avif" />
            <source ngSrc="shared.img" media="(max-width: 767px)" type="image/avif" />
            <img ngSrc="fallback1.jpg" width="800" height="600" priority />
          </picture>
          <picture>
            <source ngSrc="shared.img" media="(min-width: 768px)" type="image/avif" />
            <img ngSrc="fallback2.jpg" width="800" height="600" priority />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule({
        extraProviders: [{provide: PLATFORM_ID, useValue: PLATFORM_SERVER_ID}],
      });
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      const links = Array.from(
        TestBed.inject(DOCUMENT).head.querySelectorAll('link[rel="preload"]'),
      );
      expect(links.length).toBe(2);
      expect(TestBed.inject(PRELOADED_IMAGES).size).toBe(2);
    });

    it('should count an entire <picture> as a single image against the preload limit', async () => {
      @Component({
        template: `
          @for (i of items(); track i) {
            <picture>
              <source [ngSrc]="'desktop-' + i + '.avif'" media="(min-width: 768px)" />
              <source [ngSrc]="'mobile-' + i + '.avif'" media="(max-width: 767px)" />
              <img [ngSrc]="'fallback-' + i + '.jpg'" width="400" height="200" priority />
            </picture>
          }
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {
        readonly items = signal([1, 2, 3, 4, 5]);
      }

      configureTestingModule({
        extraProviders: [{provide: PLATFORM_ID, useValue: PLATFORM_SERVER_ID}],
      });
      const warnSpy = spyOn(console, 'warn');
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      // 5 pictures * 2 media sources = 10 <link> tags, still within limit of 5 pictures.
      expect(TestBed.inject(DOCUMENT).head.querySelectorAll('link[rel="preload"]').length).toBe(10);
      expect(warnSpy).not.toHaveBeenCalled();

      fixture.componentInstance.items.set([1, 2, 3, 4, 5, 6]);
      await fixture.whenStable();

      expect(warnSpy.calls.count()).toBe(1);
      expect(warnSpy.calls.argsFor(0)[0]).toMatch(/NG02961/);
    });

    it('should not emit preload links for non-priority <picture> elements', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" type="image/avif" />
            <img ngSrc="hero.jpg" width="400" height="200" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule({
        extraProviders: [{provide: PLATFORM_ID, useValue: PLATFORM_SERVER_ID}],
      });
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      expect(TestBed.inject(DOCUMENT).head.querySelectorAll('link[rel="preload"]').length).toBe(0);
    });
  });

  describe('LCPImageObserver and PreconnectLinkChecker', () => {
    it('should register candidate URLs with LCPImageObserver and unregister on destroy', async () => {
      @Component({
        template: `
          @if (show()) {
            <picture>
              <source ngSrc="hero.avif" type="image/avif" ngSrcset="400w, 800w" />
              <img ngSrc="hero.jpg" width="800" height="600" />
            </picture>
          }
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {
        readonly show = signal(true);
      }

      configureTestingModule();
      const lcpObserver = TestBed.inject(LCPImageObserver);
      const registerSpy = spyOn(lcpObserver, 'registerImage');
      const unregisterSpy = spyOn(lcpObserver, 'unregisterImage');

      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      expect(registerSpy).toHaveBeenCalledWith('https://example.com/hero.avif?w=400&h=300', false);
      expect(registerSpy).toHaveBeenCalledWith('https://example.com/hero.avif?w=800&h=600', false);

      fixture.componentInstance.show.set(false);
      await fixture.whenStable();

      expect(unregisterSpy).toHaveBeenCalledWith('https://example.com/hero.avif?w=400&h=300');
      expect(unregisterSpy).toHaveBeenCalledWith('https://example.com/hero.avif?w=800&h=600');
    });

    it('should match element.currentSrc for <picture> candidates in LCPImageObserver', async () => {
      let observerCallback: ((list: {getEntries(): any[]}) => void) | undefined;
      const originalPerfObserver = (globalThis as any).PerformanceObserver;
      (globalThis as any).PerformanceObserver = class FakePerformanceObserver {
        constructor(cb: (list: {getEntries(): any[]}) => void) {
          observerCallback = cb;
        }
        observe(): void {}
        disconnect(): void {}
      };

      try {
        @Component({
          template: `
            <picture>
              <source ngSrc="hero.avif" type="image/avif" disableOptimizedSrcset />
              <img ngSrc="hero.jpg" width="800" height="600" />
            </picture>
          `,
          imports: [NgOptimizedImage, NgOptimizedSource],
        })
        class TestCmp {}

        configureTestingModule();
        const errorSpy = spyOn(console, 'error');
        const fixture = TestBed.createComponent(TestCmp);
        await fixture.whenStable();

        expect(observerCallback).toBeDefined();
        observerCallback!({
          getEntries: () => [
            {
              element: {
                currentSrc: 'https://example.com/hero.avif',
                src: 'https://example.com/hero.jpg',
              },
            },
          ],
        });

        const lcpErrors = errorSpy.calls
          .allArgs()
          .map((args) => String(args[0]))
          .filter((msg) => msg.includes('NG02955'));
        expect(lcpErrors.length).toBe(1);
        expect(lcpErrors[0]).toMatch(/NG02955.*hero\.avif/);
      } finally {
        (globalThis as any).PerformanceObserver = originalPerfObserver;
      }
    });

    it('should check preconnect for priority <source> elements', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="https://cdn.example.net/hero.avif" type="image/avif" />
            <img ngSrc="https://example.com/hero.jpg" width="800" height="600" priority />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule();
      const checker = TestBed.inject(PreconnectLinkChecker);
      const assertSpy = spyOn(checker, 'assertPreconnect');

      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      expect(assertSpy).toHaveBeenCalledWith(
        'https://cdn.example.net/hero.avif',
        'https://cdn.example.net/hero.avif',
      );
    });
  });

  describe('dev-mode assertions and warnings', () => {
    it('should throw when <source ngSrc> is not inside a <picture> element', async () => {
      @Component({
        template: `<source ngSrc="hero.avif" type="image/avif" />`,
        imports: [NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule();
      const fixture = TestBed.createComponent(TestCmp);
      await expectAsync(fixture.whenStable()).toBeRejectedWithError(
        /NG02952.*not a direct child of a `<picture>` element/,
      );
    });

    it('should throw when <picture> with <source ngSrc> has no sibling <img ngSrc>', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" type="image/avif" />
            <img src="hero.jpg" width="400" height="200" />
          </picture>
        `,
        imports: [NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule();
      const fixture = TestBed.createComponent(TestCmp);
      await expectAsync(fixture.whenStable()).toBeRejectedWithError(
        /NG02952.*no sibling `<img ngSrc>` element/,
      );
    });

    it('should throw when both srcset and ngSrc are set on <source>', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" srcset="other.avif" />
            <img ngSrc="hero.jpg" width="400" height="200" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule();
      const fixture = TestBed.createComponent(TestCmp);
      await expectAsync(fixture.whenStable()).toBeRejectedWithError(/NG02951/);
    });

    it('should throw for empty, data:, and blob: ngSrc values', async () => {
      @Component({
        template: `
          <picture>
            <source [ngSrc]="src()" />
            <img ngSrc="hero.jpg" width="400" height="200" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {
        readonly src = signal('');
      }

      configureTestingModule();
      await expectAsync(TestBed.createComponent(TestCmp).whenStable()).toBeRejectedWithError(
        /NG02952/,
      );

      TestBed.resetTestingModule();
      configureTestingModule();
      TestBed.overrideComponent(TestCmp, {
        set: {
          template: `
            <picture>
              <source ngSrc="data:image/png;base64,abc" />
              <img ngSrc="hero.jpg" width="400" height="200" />
            </picture>
          `,
        },
      });
      await expectAsync(TestBed.createComponent(TestCmp).whenStable()).toBeRejectedWithError(
        /NG02952.*Base64/,
      );

      TestBed.resetTestingModule();
      configureTestingModule();
      TestBed.overrideComponent(TestCmp, {
        set: {
          template: `
            <picture>
              <source ngSrc="blob:https://example.com/1234" />
              <img ngSrc="hero.jpg" width="400" height="200" />
            </picture>
          `,
        },
      });
      await expectAsync(TestBed.createComponent(TestCmp).whenStable()).toBeRejectedWithError(
        /NG02952.*blob URL/,
      );
    });

    it('should throw when only one of width or height is set on <source>', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" width="400" />
            <img ngSrc="hero.jpg" width="400" height="200" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule();
      const fixture = TestBed.createComponent(TestCmp);
      await expectAsync(fixture.whenStable()).toBeRejectedWithError(/NG02952.*`height` is missing/);
    });

    it('should throw when width or height is zero or negative', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" width="0" height="200" />
            <img ngSrc="hero.jpg" width="400" height="200" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule();
      const fixture = TestBed.createComponent(TestCmp);
      await expectAsync(fixture.whenStable()).toBeRejectedWithError(
        /NG02952.*`width` has an invalid/,
      );
    });

    it('should throw when sizes contains only pixel values without media conditions', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" sizes="500px" />
            <img ngSrc="hero.jpg" width="400" height="200" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule();
      const fixture = TestBed.createComponent(TestCmp);
      await expectAsync(fixture.whenStable()).toBeRejectedWithError(/NG02952.*only includes pixel/);
    });

    for (const attr of ['priority', 'fill', 'placeholder', 'loading', 'decoding']) {
      it(`should throw when img-only attribute "${attr}" is set on <source ngSrc>`, async () => {
        @Component({
          template: `
            <picture>
              <source ngSrc="hero.avif" ${attr} />
              <img ngSrc="hero.jpg" width="400" height="200" />
            </picture>
          `,
          imports: [NgOptimizedImage, NgOptimizedSource],
        })
        class TestCmp {}

        configureTestingModule();
        const fixture = TestBed.createComponent(TestCmp);
        await expectAsync(fixture.whenStable()).toBeRejectedWithError(
          new RegExp(`NG02952.*\`${attr}\` attribute was set on a \`<source>\``),
        );
      });
    }

    it('should throw on post-init input changes for non-ngSrc inputs', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" [media]="media()" />
            <img ngSrc="hero.jpg" width="400" height="200" />
          </picture>
        `,
        changeDetection: ChangeDetectionStrategy.OnPush,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {
        readonly media = signal('(min-width: 768px)');
      }

      configureTestingModule();
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      fixture.componentInstance.media.set('(min-width: 1024px)');
      await expectAsync(fixture.whenStable()).toBeRejectedWithError(/NG02953.*`media`/);
    });

    it('should warn when ngSrcset or loaderParams is used without a loader', async () => {
      @Component({
        template: `
          <picture>
            <source ngSrc="hero.avif" ngSrcset="400w, 800w" [loaderParams]="{q: 80}" />
            <img ngSrc="hero.jpg" width="400" height="200" />
          </picture>
        `,
        imports: [NgOptimizedImage, NgOptimizedSource],
      })
      class TestCmp {}

      configureTestingModule({noLoader: true});
      const warnSpy = spyOn(console, 'warn');
      const fixture = TestBed.createComponent(TestCmp);
      await fixture.whenStable();

      expect(warnSpy.calls.count()).toBe(2);
      expect(warnSpy.calls.argsFor(0)[0]).toMatch(/NG02963.*ngSrcset/);
      expect(warnSpy.calls.argsFor(1)[0]).toMatch(/NG02963.*loaderParams/);
    });
  });
});
