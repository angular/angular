/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {shim} from './utils';

describe('ShadowCss nesting', () => {
  it('should shim simple nested selector', () => {
    const css = `
      .parent {
        color: blue;
        background: red;

        .child {
          color: red;
          background: blue;
        }
      }
    `;

    const expected = `
      .parent[contenta] {
        color: blue;
        background: red;

        .child[contenta] {
          color: red;
          background: blue;
        }
      }
    `;

    const result = shim(css, 'contenta');
    expect(result).toEqualCss(expected);
  });

  it('should shim nested selector with ampersand', () => {
    const css = `
      .parent {
        color: blue;
        background: red;

        & .child {
          color: red;
          background: blue;
        }
      }
    `;

    const expected = `
      .parent[contenta] {
        color: blue;
        background: red;

        & .child[contenta] {
          color: red;
          background: blue;
        }
      }
    `;

    const result = shim(css, 'contenta');
    expect(result).toEqualCss(expected);
  });

  it('should shim selector with modifier applying to ampersand', () => {
    const css = `
      .parent {
        color: blue;

        &.modifier {
          color: red;
        }
      }
    `;

    const expected = `
      .parent[contenta] {
        color: blue;

        &.modifier {
          color: red;
        }
      }
    `;

    const result = shim(css, 'contenta');
    expect(result).toEqualCss(expected);
  });

  it('should not add the content attribute to ampersand selectors nested in :host', () => {
    const css = `
      :host {
        display: block;

        &.md {
          width: 70px;
        }

        &:hover, &[disabled], &::before, button& {
          color: red;
        }

        & .child, .child {
          color: blue;
        }
      }
    `;

    const expected = `
      [a-host] {
        display: block;

        &.md {
          width: 70px;
        }

        &:hover, &[disabled], &::before, button& {
          color: red;
        }

        & .child[contenta], .child[contenta] {
          color: blue;
        }
      }
    `;

    const result = shim(css, 'contenta', 'a-host');
    expect(result).toEqualCss(expected);
  });

  it('should not add the content attribute to ampersand selectors nested in :host()', () => {
    expect(
      shim(':host(.md) { &:hover { &.active { color: red; } } }', 'contenta', 'a-host'),
    ).toEqualCss('.md[a-host] { &:hover { &.active { color: red; } } }');
  });

  it('should not add the content attribute to an ampersand inside :where() or :is()', () => {
    expect(shim(':host { :where(&.md) { color: red; } }', 'contenta', 'a-host')).toEqualCss(
      '[a-host] { :where(&.md) { color: red; } }',
    );
    expect(shim(':host { :is(&.md, .child) { color: red; } }', 'contenta', 'a-host')).toEqualCss(
      '[a-host] { :is(&.md, .child[contenta]) { color: red; } }',
    );
  });

  it('should scope a selector whose ampersand is inside :not()', () => {
    expect(shim('.parent { :not(&) { color: red; } }', 'contenta')).toEqualCss(
      '.parent[contenta] { [contenta]:not(&) { color: red; } }',
    );
  });

  it('should scope a top-level ampersand selector', () => {
    expect(shim('&.modifier { color: red; }', 'contenta')).toEqualCss(
      '&.modifier[contenta] { color: red; }',
    );
  });

  it('should not add the content attribute to ampersand selectors inside at-rules nested in :host', () => {
    expect(
      shim(':host { @media (width >= 1024px) { &.md { color: red; } } }', 'contenta', 'a-host'),
    ).toEqualCss('[a-host] { @media (width >= 1024px) { &.md { color: red; } } }');
  });

  it('should still replace :host when combined with an ampersand in a nested rule', () => {
    expect(shim('.foo { :host& { color: red; } }', 'contenta', 'a-host')).toEqualCss(
      '.foo[contenta] { &[a-host] { color: red; } }',
    );
  });

  it('should keep the content attribute on ampersand selectors inside nested @scope', () => {
    expect(
      shim(':host { @scope (.card) { &.active { color: red; } } }', 'contenta', 'a-host'),
    ).toEqualCss('[a-host] { @scope (.card) { &.active[contenta] { color: red; } } }');
    expect(shim('.parent { @scope (.card) { &.active { color: red; } } }', 'contenta')).toEqualCss(
      '.parent[contenta] { @scope (.card) { &.active[contenta] { color: red; } } }',
    );
    expect(
      shim(
        ':host { @scope (.card) { @media (width >= 1024px) { &.active { color: red; } } } }',
        'contenta',
        'a-host',
      ),
    ).toEqualCss(
      '[a-host] { @scope (.card) { @media (width >= 1024px) { &.active[contenta] { color: red; } } } }',
    );
  });

  it('should not add a duplicate content attribute to nested ampersand selectors inside @scope', () => {
    expect(
      shim('.parent { @scope (.card) { .item { &.active { color: red; } } } }', 'contenta'),
    ).toEqualCss(
      '.parent[contenta] { @scope (.card) { .item[contenta] { &.active { color: red; } } } }',
    );
  });

  it('should keep the content attribute on nested selectors that continue after &', () => {
    expect(shim(':host { &.md\\:flex div { color: red; } }', 'contenta', 'a-host')).toEqualCss(
      '[a-host] { &.md\\:flex div[contenta] { color: red; } }',
    );
    expect(shim(':host { &.md\\:flex+div { color: red; } }', 'contenta', 'a-host')).toEqualCss(
      '[a-host] { &.md\\:flex + div[contenta] { color: red; } }',
    );
    expect(
      shim(':host { &.md\\:flex:hover div { color: red; } }', 'contenta', 'a-host'),
    ).toEqualCss('[a-host] { &.md\\:flex:hover div[contenta] { color: red; } }');
    expect(shim(':host {\n\t&\n\t.child { color: red; }\n}', 'contenta', 'a-host')).toEqualCss(
      '[a-host] {\n\t&\n\t.child[contenta] { color: red; }\n}',
    );
    expect(
      shim(':host {\n\t&:hover\n\t.child { color: red; }\n}', 'contenta', 'a-host'),
    ).toEqualCss('[a-host] {\n\t&:hover\n\t.child[contenta] { color: red; }\n}');
    expect(shim('.md\\:flex:hover div { color: red; }', 'contenta')).toEqualCss(
      '.md\\:flex[contenta]:hover div[contenta] { color: red; }',
    );
  });

  it('should not treat a hex-escape terminating space as a combinator in nested & selectors', () => {
    // esbuild minify rewrites `.über` to `.\fc ber`. The space is part of the escape.
    expect(shim(':host { &.\\fc ber { color: red; } }', 'contenta', 'a-host')).toEqualCss(
      '[a-host] { &.\\fc ber { color: red; } }',
    );
    expect(shim('.parent { &.\\fc ber { color: red; } }', 'contenta')).toEqualCss(
      '.parent[contenta] { &.\\fc ber { color: red; } }',
    );
    expect(shim(':host { &.\\fc\tber { color: red; } }', 'contenta', 'a-host')).toEqualCss(
      '[a-host] { &.\\fc\tber { color: red; } }',
    );
    expect(shim(':host { &.\\fc\nber { color: red; } }', 'contenta', 'a-host')).toEqualCss(
      '[a-host] { &.\\fc\nber { color: red; } }',
    );
  });

  it('should not add the content attribute when nested @scope is rooted at the parent or host', () => {
    expect(shim(':host { @scope { &.active { color: red; } } }', 'contenta', 'a-host')).toEqualCss(
      '[a-host] { @scope { &.active { color: red; } } }',
    );
    expect(
      shim(':host { @scope (&) { &.active { color: red; } } }', 'contenta', 'a-host'),
    ).toEqualCss('[a-host] { @scope (&) { &.active { color: red; } } }');
    // `@scope` preludes are not rewritten, so this only asserts nested `&` matching.
    const hostScope = shim(
      ':host { @scope (:host) { &.active { color: red; } } }',
      'contenta',
      'a-host',
    );
    expect(hostScope).toContain('&.active { color: red; }');
    expect(hostScope).not.toContain('&.active[contenta]');
    expect(shim('.parent { @scope (&) { &.active { color: red; } } }', 'contenta')).toEqualCss(
      '.parent[contenta] { @scope (&) { &.active { color: red; } } }',
    );
    expect(
      shim(':host { @scope (div&) { &.active { color: red; } } }', 'contenta', 'a-host'),
    ).toEqualCss('[a-host] { @scope (div&) { &.active { color: red; } } }');
    expect(
      shim(':host { @scope (:is(&)) { &.active { color: red; } } }', 'contenta', 'a-host'),
    ).toEqualCss('[a-host] { @scope (:is(&)) { &.active { color: red; } } }');
    expect(
      shim(':host { @scope (:where(&.foo)) { &.active { color: red; } } }', 'contenta', 'a-host'),
    ).toEqualCss('[a-host] { @scope (:where(&.foo)) { &.active { color: red; } } }');
    expect(
      shim(':host { @scope (&.\\fc ber) { &.active { color: red; } } }', 'contenta', 'a-host'),
    ).toEqualCss('[a-host] { @scope (&.\\fc ber) { &.active { color: red; } } }');
    expect(
      shim(':host { @scope (&.foo\\ bar) { &.active { color: red; } } }', 'contenta', 'a-host'),
    ).toEqualCss('[a-host] { @scope (&.foo\\ bar) { &.active { color: red; } } }');
    expect(
      shim(':host { @scope (&[title="a b"]) { &.active { color: red; } } }', 'contenta', 'a-host'),
    ).toEqualCss('[a-host] { @scope (&[title="a b"]) { &.active { color: red; } } }');
    expect(
      shim(':host { @scope (&[title="a)b"]) { &.active { color: red; } } }', 'contenta', 'a-host'),
    ).toEqualCss('[a-host] { @scope (&[title="a)b"]) { &.active { color: red; } } }');
    expect(
      shim(':host { @scope (&.foo\\,bar) { &.active { color: red; } } }', 'contenta', 'a-host'),
    ).toEqualCss('[a-host] { @scope (&.foo\\,bar) { &.active { color: red; } } }');
    expect(
      shim(
        ':host { @scope (&[title="a)b"] .card) { &.active { color: red; } } }',
        'contenta',
        'a-host',
      ),
    ).toEqualCss(
      '[a-host] { @scope (&[title="a)b"] .card) { &.active[contenta] { color: red; } } }',
    );
  });

  it('should add the content attribute when nested @scope is not exclusively the parent or host', () => {
    expect(
      shim(':host { @scope (:has(&)) { &.active { color: red; } } }', 'contenta', 'a-host'),
    ).toEqualCss('[a-host] { @scope (:has(&)) { &.active[contenta] { color: red; } } }');
    expect(
      shim(
        ':host { @scope (div:is(&, .card)) { &.active { color: red; } } }',
        'contenta',
        'a-host',
      ),
    ).toEqualCss('[a-host] { @scope (div:is(&, .card)) { &.active[contenta] { color: red; } } }');
  });

  it('should treat implicit @scope roots as the parent or host', () => {
    expect(
      shim(
        ':host { @scope /* comment */ to (.limit) { &.active { color: red; } } }',
        'contenta',
        'a-host',
      ),
    ).toEqualCss('[a-host] { @scope to (.limit) { &.active { color: red; } } }');
    expect(
      shim(':host { @scope to\n(.limit) { &.active { color: red; } } }', 'contenta', 'a-host'),
    ).toEqualCss('[a-host] { @scope to\n(.limit) { &.active { color: red; } } }');
    expect(
      shim(':host { @scope TO (.limit) { &.active { color: red; } } }', 'contenta', 'a-host'),
    ).toEqualCss('[a-host] { @scope TO (.limit) { &.active { color: red; } } }');
  });

  it('should shim selector with multiple ampersands', () => {
    const css = `
      .parent {
        color: blue;

        & ~ & {
          color: red;
        }
      }
    `;

    const expected = `
      .parent[contenta] {
        color: blue;

        & ~ & {
          color: red;
        }
      }
    `;

    const result = shim(css, 'contenta');
    expect(result).toEqualCss(expected);
  });

  it('should shim nested selector with multiple child selectors', () => {
    const css = `
      .parent {
        color: blue;
        background: red;

        .child {
          color: red;
          background: blue;
        }

        .other-child {
          color: green;
          background: yellow;
        }
      }
    `;

    const expected = `
      .parent[contenta] {
        color: blue;
        background: red;

        .child[contenta] {
          color: red;
          background: blue;
        }

        .other-child[contenta] {
          color: green;
          background: yellow;
        }
      }
    `;

    const result = shim(css, 'contenta');
    expect(result).toEqualCss(expected);
  });

  it('should shim nested selector followed by declarations', () => {
    const css = `
      .parent {
        color: blue;

        .child {
          color: red;
          background: blue;
        }

        background: red;

        .other-child {
          color: green;
          background: yellow;
        }

        font-family: sans-serif;
      }
    `;

    const expected = `
      .parent[contenta] {
        color: blue;

        .child[contenta] {
          color: red;
          background: blue;
        }

        background: red;

        .other-child[contenta] {
          color: green;
          background: yellow;
        }

        font-family: sans-serif;
      }
    `;

    const result = shim(css, 'contenta');
    expect(result).toEqualCss(expected);
  });

  it('should shim nested selector with comma-separated child selectors', () => {
    const css = `
      .parent {
        color: blue;
        background: red;

        .child, .other-child {
          color: red;
          background: blue;
        }
      }
    `;

    const expected = `
      .parent[contenta] {
        color: blue;
        background: red;

        .child[contenta], .other-child[contenta] {
          color: red;
          background: blue;
        }
      }
    `;

    const result = shim(css, 'contenta');
    expect(result).toEqualCss(expected);
  });

  it('should shim nested selector targeting a direct descendant', () => {
    const css = `
      .parent {
        color: blue;
        background: red;

        > .child {
          color: red;
          background: blue;
        }
      }
    `;

    const expected = `
      .parent[contenta] {
        color: blue;
        background: red;

        > .child[contenta] {
          color: red;
          background: blue;
        }
      }
    `;

    const result = shim(css, 'contenta');
    expect(result).toEqualCss(expected);
  });

  it('should shim multiple levels of nested selectors', () => {
    const css = `
      .parent {
        color: blue;
        background: red;

        > .child {
          color: red;
          background: blue;

          > .grand-child {
            color: green;
            background: orange;

            .great-grand-child {
              color: orange;
              background: green;
            }
          }
        }
      }
    `;

    const expected = `
      .parent[contenta] {
        color: blue;
        background: red;

        > .child[contenta] {
          color: red;
          background: blue;

          > .grand-child[contenta] {
            color: green;
            background: orange;

            .great-grand-child[contenta] {
              color: orange;
              background: green;
            }
          }
        }
      }
    `;

    const result = shim(css, 'contenta');
    expect(result).toEqualCss(expected);
  });

  it('should shim selectors nested in :host', () => {
    const css = `
      :host(.foo) {
        color: blue;
        background: red;

        .child {
          color: red;
          background: blue;
        }
      }
    `;

    const expected = `
      .foo[a-host] {
        color: blue;
        background: red;

        .child[contenta] {
          color: red;
          background: blue;
        }
      }
    `;

    const result = shim(css, 'contenta', 'a-host');
    expect(result).toEqualCss(expected);
  });

  it('should shim selectors nested in :host-context', () => {
    const css = `
      :host-context(.foo) {
        color: blue;
        background: red;

        .child {
          color: red;
          background: blue;
        }
      }
    `;

    const expected = `
      .foo[a-host], .foo [a-host] {
        color: blue;
        background: red;

        .child[contenta] {
          color: red;
          background: blue;
        }
      }
    `;

    const result = shim(css, 'contenta', 'a-host');
    expect(result).toEqualCss(expected);
  });

  it('should shim a selector with a nested media query', () => {
    const css = `
      .parent {
        color: red;

        @media (width >= 1024px) {
          color: blue;
        }
      }
    `;

    const expected = `
      .parent[contenta] {
        color: red;

        @media (width >= 1024px) {
          color: blue;
        }
      }
    `;

    const result = shim(css, 'contenta');
    expect(result).toEqualCss(expected);
  });

  it('should shim a selector with a nested media query and an ampersand', () => {
    const css = `
      .parent {
        color: red;

        @media (width >= 1024px) {
          &.modifier {
            color: blue;
          }
        }
      }
    `;

    const expected = `
      .parent[contenta] {
        color: red;

        @media (width >= 1024px) {
          &.modifier {
            color: blue;
          }
        }
      }
    `;

    const result = shim(css, 'contenta');
    expect(result).toEqualCss(expected);
  });

  it('should disable encapsulation of nested selectors if the parent selector ends with ::ng-deep', () => {
    expect(shim('.foo ::ng-deep { .bar { color: red; } }', 'contenta')).toEqualCss(
      '.foo[contenta] { .bar { color: red; } }',
    );

    expect(shim('.foo ::ng-deep { .bar { .baz { color: red; } } }', 'contenta')).toEqualCss(
      '.foo[contenta] { .bar { .baz { color: red; } } }',
    );

    // TODO: decide how we want to support this.
    // More context: https://github.com/angular/angular/pull/69885/changes#r3708540973
    // expect(shim('.foo ::ng-deep, .baz { .bar { color: red; } }', 'contenta')).toEqualCss(
    //   '.foo[contenta] , .baz[contenta] { .bar { color: red; } }',
    // );

    expect(shim('.foo { .bar ::ng-deep { .baz { color: red; } } }', 'contenta')).toEqualCss(
      '.foo[contenta] { .bar[contenta] { .baz { color: red; } } }',
    );
  });

  it('should disable encapsulation of nested selectors if the parent selector starts with ::ng-deep', () => {
    expect(shim('::ng-deep .foo { .bar { color: red; } }', 'contenta')).toEqualCss(
      '.foo { .bar { color: red; } }',
    );

    expect(shim('::ng-deep .foo { .bar { .baz { color: red; } } }', 'contenta')).toEqualCss(
      '.foo { .bar { .baz { color: red; } } }',
    );

    // TODO: decide how we want to support this.
    // More context: https://github.com/angular/angular/pull/69885/changes#r3708540973
    // expect(shim('::ng-deep .foo, .baz { .bar { color: red; } }', 'contenta')).toEqualCss(
    //   '.foo, .baz[contenta] { .bar { color: red; } }',
    // );

    expect(shim('.foo { ::ng-deep .bar { .baz { color: red; } } }', 'contenta')).toEqualCss(
      '.foo[contenta] { .bar { .baz { color: red; } } }',
    );
  });

  it('should disable encapsulation of nested selectors if the parent selector contains ::ng-deep in the middle of the selector', () => {
    expect(shim('.foo ::ng-deep .bar { .baz { color: red; } }', 'contenta')).toEqualCss(
      '.foo[contenta] .bar { .baz { color: red; } }',
    );
  });

  it('should not let a previous ::ng-deep rule affect the next one', () => {
    // An empty rule body leaves nothing to reset the global regex's `lastIndex`.
    expect(
      shim('.foo ::ng-deep .bar {}\n::ng-deep .baz { .qux { color: red; } }', 'contenta'),
    ).toEqualCss('.foo[contenta] .bar {} .baz { .qux { color: red; } }');
  });
});
