/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Inject} from '../../src/core';
import {isDelegateCtor, ReflectionCapabilities} from '../../src/reflection/reflection_capabilities';

describe('ReflectionCapabilities', () => {
  describe('isDelegateCtor', () => {
    it('should detect ES2015 classes without a constructor', () => {
      expect(isDelegateCtor(`class Child extends Base {}`)).toBe(true);
      expect(isDelegateCtor(`class extends Base {}`)).toBe(true);
      expect(isDelegateCtor(`class Child extends Base{}`)).toBe(true);
    });

    it('should detect ES2015 delegate constructors forwarding arguments', () => {
      expect(
        isDelegateCtor(`class Child extends Base {
          constructor() {
            super(...arguments);
            this.x = 1;
          }
        }`),
      ).toBe(true);
      expect(
        isDelegateCtor(`class Child extends Base{constructor(){super(...arguments),this.x=1}}`),
      ).toBe(true);
      expect(isDelegateCtor(`class extends Base { constructor() { super(...arguments); } }`)).toBe(
        true,
      );
    });

    it('should detect ES2015 delegate constructors forwarding a rest parameter', () => {
      expect(
        isDelegateCtor(`class Child extends Base {
          constructor(..._args) {
            super(..._args);
            this.x = 1;
          }
        }`),
      ).toBe(true);
      expect(
        isDelegateCtor(`class Child extends Base{constructor(...e){super(...e);this.x=1}}`),
      ).toBe(true);
      expect(
        isDelegateCtor(`class extends Base { constructor( ...$args_1 ) { super( ...$args_1 ); } }`),
      ).toBe(true);
      expect(
        isDelegateCtor(`class Child extends Base {
          constructor(...args) {
            cov_8nt6qq5zt().f[2]++;
            super(...args);
            this.x = 1;
          }
        }`),
      ).toBe(true);
      expect(
        isDelegateCtor(`class Child extends Base {
          constructor(...args) {
            super(...arguments);
            this.x = 1;
          }
        }`),
      ).toBe(true);
    });

    it('should not detect non-delegate constructors', () => {
      expect(isDelegateCtor(`class Child extends Base { constructor() {} }`)).toBe(false);
      expect(isDelegateCtor(`class Child extends Base { constructor() { super(); } }`)).toBe(false);
      expect(isDelegateCtor(`class Child extends Base { constructor(...args) { super(); } }`)).toBe(
        false,
      );
      expect(
        isDelegateCtor(`class Child extends Base { constructor(...args) { super(...other); } }`),
      ).toBe(false);
      expect(
        isDelegateCtor(`class Child extends Base { constructor(a, ...args) { super(...args); } }`),
      ).toBe(false);
      expect(
        isDelegateCtor(`class Child extends Base { constructor(...args) { super(1, ...args); } }`),
      ).toBe(false);
      expect(
        isDelegateCtor(`class Child extends Base { constructor(...args) { super(...args, 1); } }`),
      ).toBe(false);
      expect(
        isDelegateCtor(`class Child extends Base { constructor() { super(...other); } }`),
      ).toBe(false);
      expect(
        isDelegateCtor(
          `class Child extends Base { constructor() {} a() { super(...arguments); } }`,
        ),
      ).toBe(false);
      expect(
        isDelegateCtor(
          `class Child extends Base { constructor(...args) {} a() { super(...args); } }`,
        ),
      ).toBe(false);
      expect(
        isDelegateCtor(
          `class Child extends Base { constructor(...args) { super(); this.mysuper(...args); } }`,
        ),
      ).toBe(false);
      expect(
        isDelegateCtor(
          `class Child extends Base { constructor(...args) { super(); this.super(...args); } }`,
        ),
      ).toBe(false);
      expect(
        isDelegateCtor(
          `class Child extends Base { constructor() { super(); this.super(...arguments); } }`,
        ),
      ).toBe(false);
      expect(
        isDelegateCtor(
          `class Child extends Base { constructor(...args) { super(); $super(...args); } }`,
        ),
      ).toBe(false);
    });
  });

  describe('parameters', () => {
    it('should inherit constructor parameters when subclass forwards a rest parameter', () => {
      class Dep {}

      class Base {
        constructor(@Inject(Dep) public dep: Dep) {}
      }

      class ArgumentsForm extends Base {
        x = 1;
        constructor() {
          // @ts-ignore
          super(...arguments);
        }
      }

      class RestForm extends Base {
        x = 1;
        constructor(...args: any[]) {
          super(...(args as [Dep]));
        }
      }

      class NoCtor extends Base {}

      const reflection = new ReflectionCapabilities();
      expect(reflection.parameters(ArgumentsForm)).toEqual([jasmine.arrayContaining([Dep])]);
      expect(reflection.parameters(RestForm)).toEqual([jasmine.arrayContaining([Dep])]);
      expect(reflection.parameters(NoCtor)).toEqual([jasmine.arrayContaining([Dep])]);
    });
  });
});
