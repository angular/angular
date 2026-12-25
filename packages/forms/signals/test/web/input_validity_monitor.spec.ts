/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, DestroyRef, signal, ViewEncapsulation} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {form, FormField} from '../../public_api';
import {InputValidityMonitor} from '../../src/directive/input_validity_monitor';

describe('InputValidityMonitor', () => {
  let monitor: InputValidityMonitor;
  let destroyRef: DestroyRef;

  beforeEach(() => {
    monitor = TestBed.inject(InputValidityMonitor);
    destroyRef = TestBed.inject(DestroyRef);
  });

  describe('Document injected styles', () => {
    it('appends exactly one <style> tag to document.head when tracking multiple inputs', () => {
      const input1 = document.createElement('input');
      const input2 = document.createElement('input');

      // Add to body so element.getRootNode() === document
      document.body.appendChild(input1);
      document.body.appendChild(input2);

      const initialStyleCount = document.head.querySelectorAll('style').length;

      monitor.watchValidity(destroyRef, input1, () => {});
      const stylesAfterFirst = document.head.querySelectorAll('style').length;
      expect(stylesAfterFirst).toBe(initialStyleCount + 1);

      monitor.watchValidity(destroyRef, input2, () => {});
      const stylesAfterSecond = document.head.querySelectorAll('style').length;
      expect(stylesAfterSecond).toBe(initialStyleCount + 1); // Deduped, count should not increase

      document.body.removeChild(input1);
      document.body.removeChild(input2);
    });

    it('removes the <style> from document.head upon destruction', () => {
      const input = document.createElement('input');
      document.body.appendChild(input);

      const initialStyleCount = document.head.querySelectorAll('style').length;

      monitor.watchValidity(destroyRef, input, () => {});
      expect(document.head.querySelectorAll('style').length).toBe(initialStyleCount + 1);

      (monitor as any).ngOnDestroy();
      expect(document.head.querySelectorAll('style').length).toBe(initialStyleCount);

      document.body.removeChild(input);
    });
  });

  describe('Shadow DOM injected styles', () => {
    it('appends exactly one <style> tag to a ShadowRoot when tracking multiple inputs inside it', () => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const targetShadowRoot = host.attachShadow({mode: 'open'});

      const input1 = document.createElement('input');
      const input2 = document.createElement('input');
      targetShadowRoot.appendChild(input1);
      targetShadowRoot.appendChild(input2);

      // Verify no styles are present
      expect(targetShadowRoot.querySelectorAll('style').length).toBe(0);

      monitor.watchValidity(destroyRef, input1, () => {});
      expect(targetShadowRoot.querySelectorAll('style').length).toBe(1);

      monitor.watchValidity(destroyRef, input2, () => {});
      expect(targetShadowRoot.querySelectorAll('style').length).toBe(1); // Deduped

      document.body.removeChild(host);
    });

    it('tracks styles across different ShadowRoots independently without duplicating', () => {
      const host1 = document.createElement('div');
      const targetShadowRoot1 = host1.attachShadow({mode: 'open'});
      const input1 = document.createElement('input');
      targetShadowRoot1.appendChild(input1);

      const host2 = document.createElement('div');
      const targetShadowRoot2 = host2.attachShadow({mode: 'open'});
      const input2 = document.createElement('input');
      targetShadowRoot2.appendChild(input2);

      document.body.appendChild(host1);
      document.body.appendChild(host2);

      monitor.watchValidity(destroyRef, input1, () => {});
      monitor.watchValidity(destroyRef, input2, () => {});

      expect(targetShadowRoot1.querySelectorAll('style').length).toBe(1);
      expect(targetShadowRoot2.querySelectorAll('style').length).toBe(1);

      document.body.removeChild(host1);
      document.body.removeChild(host2);
    });
  });

  describe('inputs created in embedded views', () => {
    it('should share a single <style> in document.head', () => {
      @Component({
        imports: [FormField],
        template: `
          @for (item of f.items; track item) {
            <div class="row"><input type="date" [formField]="item" /></div>
          }
        `,
      })
      class App {
        readonly model = signal({items: ['2026-01-01', '2026-01-02']});
        readonly f = form(this.model);
      }

      const initialStyleCount = document.head.querySelectorAll('style').length;
      const fixture = TestBed.createComponent(App);
      fixture.detectChanges();
      fixture.componentInstance.model.update(({items}) => ({items: [...items, '2026-01-03']}));
      fixture.detectChanges();

      const element: HTMLElement = fixture.nativeElement;
      const inputs = Array.from(element.querySelectorAll('input'));
      expect(inputs.length).toBe(3);
      expect(element.querySelectorAll('style').length).toBe(0);
      expect(document.head.querySelectorAll('style').length).toBe(initialStyleCount + 1);
      for (const input of inputs) {
        expect(input.matches(':last-child')).toBe(true);
        expect(getComputedStyle(input).animationName).toBe('ng-valid');
      }
    });

    it('should share a single <style> in a ShadowRoot', () => {
      @Component({
        imports: [FormField],
        encapsulation: ViewEncapsulation.ShadowDom,
        template: `
          @for (item of f.items; track item) {
            <div class="row"><input type="date" [formField]="item" /></div>
          }
        `,
      })
      class App {
        readonly f = form(signal({items: ['2026-01-01', '2026-01-02']}));
      }

      const fixture = TestBed.createComponent(App);
      fixture.detectChanges();

      const root: ShadowRoot = fixture.nativeElement.shadowRoot;
      const inputs = Array.from(root.querySelectorAll('input'));
      const monitorStyles = Array.from(root.querySelectorAll('style')).filter((style) =>
        style.textContent!.includes('ng-invalid'),
      );
      expect(inputs.length).toBe(2);
      expect(monitorStyles.length).toBe(1);
      expect(monitorStyles[0].parentNode).toBe(root);
      for (const input of inputs) {
        expect(getComputedStyle(input).animationName).toBe('ng-valid');
      }
    });

    it('should not add a <style> when the input is destroyed before it is rendered', () => {
      const initialStyleCount = document.querySelectorAll('style').length;
      const input = document.createElement('input');
      let onDestroy: (() => void)[] = [];
      const inputDestroyRef = {
        destroyed: false,
        onDestroy: (callback: () => void) => {
          onDestroy.push(callback);
          return () => {};
        },
      } as DestroyRef;

      monitor.watchValidity(inputDestroyRef, input, () => {});
      onDestroy.forEach((callback) => callback());
      TestBed.tick();

      expect(input.childNodes.length).toBe(0);
      expect(document.querySelectorAll('style').length).toBe(initialStyleCount);
    });
  });

  describe('isBadInput', () => {
    it('should return false when validity.badInput is not set or false', () => {
      const element = document.createElement('input');
      expect(monitor.isBadInput(element)).toBe(false);

      const input = document.createElement('input');
      expect(monitor.isBadInput(input)).toBe(false);
    });

    it('should return value of validity.badInput when available', () => {
      // Create a fake element that simulates the `validity` property
      // since we cannot programmatically set `.validity.badInput` on a real DOM node here without an actual user event
      const fakeInput = {
        validity: {
          badInput: true,
        },
      } as unknown as HTMLInputElement;
      expect(monitor.isBadInput(fakeInput)).toBe(true);
    });
  });
});
