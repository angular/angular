/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import {leadingComment} from '@angular/compiler';
import {types as t, template} from '@babel/core';
import generate from '@babel/generator';

import {BabelAstFactory} from '../../src/ast/babel_ast_factory';

// Exposes shorthands for the `expression` and `statement`
// methods exposed by `@babel/template`.
const expression = template.expression;
const statement = template.statement;

describe('BabelAstFactory', () => {
  let factory: BabelAstFactory;
  beforeEach(() => (factory = new BabelAstFactory('/original.ts')));

  describe('attachComments()', () => {
    it('should add the comments to the given statement (assignment)', () => {
      const stmt = statement.ast`x = 10;`;
      factory.attachComments(stmt, [
        leadingComment('comment 1', true),
        leadingComment('comment 2', false),
      ]);

      expect(generate(stmt).code).toEqual(['/* comment 1 */', '//comment 2', 'x = 10;'].join('\n'));
    });

    it('should add the comments to the given statement', () => {
      const expr = expression.ast`x + 10`;
      factory.attachComments(expr, [
        leadingComment('comment 1', true),
        leadingComment('comment 2', false),
      ]);

      expect(generate(expr).code).toEqual(
        ['(', '/* comment 1 */', '//comment 2', 'x + 10'].join('\n') + ')',
      );
    });
  });

  describe('createArrayLiteral()', () => {
    it('should create an array node containing the provided expressions', () => {
      const expr1 = expression.ast`42`;
      const expr2 = expression.ast`"moo"`;

      const array = factory.createArrayLiteral([expr1, expr2]);
      expect(generate(array).code).toEqual('[42, "moo"]');
    });
  });

  describe('createAssignment()', () => {
    it('should create an assignment node using the target and value expressions', () => {
      const target = expression.ast`x`;
      const value = expression.ast`42`;
      const assignment = factory.createAssignment(target, '=', value);
      expect(generate(assignment).code).toEqual('x = 42');
    });
  });

  describe('createBinaryExpression()', () => {
    it('should create a binary operation node using the left and right expressions', () => {
      const left = expression.ast`17`;
      const right = expression.ast`42`;
      const expr = factory.createBinaryExpression(left, '+', right);
      expect(generate(expr).code).toEqual('17 + 42');
    });

    it('should create a binary operation node for logical operators', () => {
      const left = expression.ast`17`;
      const right = expression.ast`42`;
      const expr = factory.createBinaryExpression(left, '&&', right);
      expect(t.isLogicalExpression(expr)).toBe(true);
      expect(generate(expr).code).toEqual('17 && 42');
    });

    it('should create a binary operation node for exponentiation', () => {
      const left = expression.ast`2`;
      const right = expression.ast`3`;
      const expr = factory.createBinaryExpression(left, '**', right);
      expect(generate(expr).code).toEqual('2 ** 3');
    });
  });

  describe('createBlock()', () => {
    it('should create a block statement containing the given statements', () => {
      const stmt1 = statement.ast`x = 10`;
      const stmt2 = statement.ast`y = 20`;
      const block = factory.createBlock([stmt1, stmt2]);
      expect(generate(block).code).toEqual(['{', '  x = 10;', '  y = 20;', '}'].join('\n'));
    });
  });

  describe('createCallExpression()', () => {
    it('should create a call on the `callee` with the given `args`', () => {
      const callee = expression.ast`foo`;
      const arg1 = expression.ast`42`;
      const arg2 = expression.ast`"moo"`;
      const call = factory.createCallExpression(callee, [arg1, arg2], false);
      expect(generate(call).code).toEqual('foo(42, "moo")');
    });

    it('should create a call marked with a PURE comment if `pure` is true', () => {
      const callee = expression.ast`foo`;
      const arg1 = expression.ast`42`;
      const arg2 = expression.ast`"moo"`;
      const call = factory.createCallExpression(callee, [arg1, arg2], true);
      expect(generate(call).code).toEqual('/* @__PURE__ */foo(42, "moo")');
    });
  });

  describe('createConditional()', () => {
    it('should create a condition expression', () => {
      const test = expression.ast`!test`;
      const thenExpr = expression.ast`42`;
      const elseExpr = expression.ast`"moo"`;
      const conditional = factory.createConditional(test, thenExpr, elseExpr);
      expect(generate(conditional).code).toEqual('!test ? 42 : "moo"');
    });
  });

  describe('createElementAccess()', () => {
    it('should create an expression accessing the element of an array/object', () => {
      const expr = expression.ast`obj`;
      const element = expression.ast`"moo"`;
      const access = factory.createElementAccess(expr, element);
      expect(generate(access).code).toEqual('obj["moo"]');
    });
  });

  describe('createExpressionStatement()', () => {
    it('should create a statement node from the given expression', () => {
      const expr = expression.ast`x = 10`;
      const stmt = factory.createExpressionStatement(expr);
      expect(t.isStatement(stmt)).toBe(true);
      expect(generate(stmt).code).toEqual('x = 10;');
    });
  });

  describe('createFunctionDeclaration()', () => {
    it('should create a function declaration node with the given name, parameters and body statements', () => {
      const stmts = statement.ast`{x = 10; y = 20;}`;
      const fn = factory.createFunctionDeclaration(
        'foo',
        [
          {name: 'arg1', type: null},
          {name: 'arg2', type: factory.createBuiltInType('number')},
        ],
        stmts,
        null,
      );
      expect(generate(fn).code).toEqual(
        ['function foo(arg1, arg2: number) {', '  x = 10;', '  y = 20;', '}'].join('\n'),
      );
    });

    it('should create a function declaration with a return type', () => {
      const stmts = statement.ast`{x = 10; y = 20;}`;
      const fn = factory.createFunctionDeclaration(
        'foo',
        [
          {name: 'arg1', type: null},
          {name: 'arg2', type: factory.createBuiltInType('number')},
        ],
        stmts,
        factory.createBuiltInType('boolean'),
      );
      expect(generate(fn).code).toEqual(
        ['function foo(arg1, arg2: number): boolean {', '  x = 10;', '  y = 20;', '}'].join('\n'),
      );
    });
  });

  describe('createFunctionExpression()', () => {
    it('should create a function expression node with the given name, parameters and body statements', () => {
      const stmts = statement.ast`{x = 10; y = 20;}`;
      const fn = factory.createFunctionExpression(
        'foo',
        [
          {name: 'arg1', type: null},
          {name: 'arg2', type: factory.createBuiltInType('number')},
        ],
        stmts,
        null,
      );
      expect(t.isStatement(fn)).toBe(false);
      expect(generate(fn).code).toEqual(
        ['function foo(arg1, arg2: number) {', '  x = 10;', '  y = 20;', '}'].join('\n'),
      );
    });

    it('should create a function expression with a return type', () => {
      const stmts = statement.ast`{x = 10; y = 20;}`;
      const fn = factory.createFunctionExpression(
        'foo',
        [
          {name: 'arg1', type: null},
          {name: 'arg2', type: factory.createBuiltInType('number')},
        ],
        stmts,
        factory.createBuiltInType('boolean'),
      );
      expect(generate(fn).code).toEqual(
        ['function foo(arg1, arg2: number): boolean {', '  x = 10;', '  y = 20;', '}'].join('\n'),
      );
    });

    it('should create an anonymous function expression node if the name is null', () => {
      const stmts = statement.ast`{x = 10; y = 20;}`;
      const fn = factory.createFunctionExpression(
        null,
        [
          {name: 'arg1', type: null},
          {name: 'arg2', type: factory.createBuiltInType('number')},
        ],
        stmts,
        null,
      );
      expect(generate(fn).code).toEqual(
        ['function (arg1, arg2: number) {', '  x = 10;', '  y = 20;', '}'].join('\n'),
      );
    });
  });

  describe('createArrowFunctionExpression()', () => {
    it('should create an arrow function with an implicit return if a single statement is provided', () => {
      const expr = expression.ast`arg2 + arg1`;
      const fn = factory.createArrowFunctionExpression(
        [
          {name: 'arg1', type: null},
          {name: 'arg2', type: factory.createBuiltInType('number')},
        ],
        expr,
        null,
      );
      expect(generate(fn).code).toEqual('(arg1, arg2: number) => arg2 + arg1');
    });

    it('should create an arrow function with a return type', () => {
      const expr = expression.ast`arg2 + arg1`;
      const fn = factory.createArrowFunctionExpression(
        [
          {name: 'arg1', type: null},
          {name: 'arg2', type: factory.createBuiltInType('number')},
        ],
        expr,
        factory.createBuiltInType('number'),
      );
      expect(generate(fn).code).toEqual('(arg1, arg2: number): number => arg2 + arg1');
    });

    it('should create an arrow function with an implicit return object literal', () => {
      const expr = expression.ast`{a: 1, b: 2}`;
      const fn = factory.createArrowFunctionExpression([], expr, null);
      expect(generate(fn).code).toEqual(['() => ({', '  a: 1,', '  b: 2', '})'].join('\n'));
    });

    it('should create an arrow function with a body when an array of statements is provided', () => {
      const stmts = statement.ast`{x = 10; y = 20; return x + y;}`;
      const fn = factory.createArrowFunctionExpression(
        [
          {name: 'arg1', type: null},
          {name: 'arg2', type: factory.createBuiltInType('number')},
        ],
        stmts,
        null,
      );
      expect(generate(fn).code).toEqual(
        ['(arg1, arg2: number) => {', '  x = 10;', '  y = 20;', '  return x + y;', '}'].join('\n'),
      );
    });
  });

  describe('createIdentifier()', () => {
    it('should create an identifier with the given name', () => {
      const id = factory.createIdentifier('someId') as t.Identifier;
      expect(t.isIdentifier(id)).toBe(true);
      expect(id.name).toEqual('someId');
    });
  });

  describe('createDynamicImport()', () => {
    it('should create a dynamic import with a string URL', () => {
      const url = './some/path';
      const dynamicImport = factory.createDynamicImport(url);
      expect(generate(dynamicImport).code).toEqual(`import("${url}")`);
    });

    it('should create a dynamic import with an expression URL', () => {
      const url = expression.ast`'/' + 'abc' + '/'`;
      const dynamicImport = factory.createDynamicImport(url);
      expect(generate(dynamicImport).code).toEqual(`import('/' + 'abc' + '/')`);
    });
  });

  describe('createIfStatement()', () => {
    it('should create an if-else statement', () => {
      const test = expression.ast`!test`;
      const thenStmt = statement.ast`x = 10;`;
      const elseStmt = statement.ast`x = 42;`;
      const ifStmt = factory.createIfStatement(test, thenStmt, elseStmt);
      expect(generate(ifStmt).code).toEqual('if (!test) x = 10;else x = 42;');
    });

    it('should create an if statement if the else expression is null', () => {
      const test = expression.ast`!test`;
      const thenStmt = statement.ast`x = 10;`;
      const ifStmt = factory.createIfStatement(test, thenStmt, null);
      expect(generate(ifStmt).code).toEqual('if (!test) x = 10;');
    });
  });

  describe('createLiteral()', () => {
    it('should create a string literal', () => {
      const literal = factory.createLiteral('moo');
      expect(t.isStringLiteral(literal)).toBe(true);
      expect(generate(literal).code).toEqual('"moo"');
    });

    it('should create a number literal', () => {
      const literal = factory.createLiteral(42);
      expect(t.isNumericLiteral(literal)).toBe(true);
      expect(generate(literal).code).toEqual('42');
    });

    it('should create an identifier for `NaN`', () => {
      const literal = factory.createLiteral(NaN);
      expect(t.isIdentifier(literal)).toBe(true);
      expect(generate(literal).code).toEqual('NaN');
    });

    it('should create a boolean literal', () => {
      const literal = factory.createLiteral(true);
      expect(t.isBooleanLiteral(literal)).toBe(true);
      expect(generate(literal).code).toEqual('true');
    });

    it('should create an `undefined` literal', () => {
      const literal = factory.createLiteral(undefined);
      expect(t.isIdentifier(literal)).toBe(true);
      expect(generate(literal).code).toEqual('undefined');
    });

    it('should create a null literal', () => {
      const literal = factory.createLiteral(null);
      expect(t.isNullLiteral(literal)).toBe(true);
      expect(generate(literal).code).toEqual('null');
    });
  });

  describe('createNewExpression()', () => {
    it('should create a `new` operation on the constructor `expression` with the given `args`', () => {
      const expr = expression.ast`Foo`;
      const arg1 = expression.ast`42`;
      const arg2 = expression.ast`"moo"`;
      const call = factory.createNewExpression(expr, [arg1, arg2]);
      expect(generate(call).code).toEqual('new Foo(42, "moo")');
    });
  });

  describe('createObjectLiteral()', () => {
    it('should create an object literal node, with the given properties', () => {
      const prop1 = expression.ast`42`;
      const prop2 = expression.ast`"moo"`;
      const prop3 = expression.ast`foo`;
      const obj = factory.createObjectLiteral([
        {propertyName: 'prop1', value: prop1, kind: 'property', quoted: false},
        {propertyName: 'prop2', value: prop2, kind: 'property', quoted: true},
        {expression: prop3, kind: 'spread'},
      ]);
      expect(generate(obj).code).toEqual(
        ['{', '  prop1: 42,', '  "prop2": "moo",', '  ...foo', '}'].join('\n'),
      );
    });

    it('should attach leading comments to object literal properties', () => {
      const prop1 = expression.ast`42`;
      const obj = factory.createObjectLiteral([
        {
          propertyName: 'prop1',
          value: prop1,
          kind: 'property',
          quoted: false,
          leadingComments: [leadingComment('@ts-ignore', true, true)],
        },
      ]);
      expect(generate(obj).code).toEqual(['{', '  /* @ts-ignore */prop1: 42', '}'].join('\n'));
    });
  });

  describe('createParenthesizedExpression()', () => {
    it('should add parentheses around the given expression', () => {
      const expr = expression.ast`a + b`;
      const paren = factory.createParenthesizedExpression(expr);
      expect(generate(paren).code).toEqual('(a + b)');
    });
  });

  describe('createPropertyAccess()', () => {
    it('should create a property access expression node', () => {
      const expr = expression.ast`obj`;
      const access = factory.createPropertyAccess(expr, 'moo');
      expect(generate(access).code).toEqual('obj.moo');
    });
  });

  describe('createReturnStatement()', () => {
    it('should create a return statement returning the given expression', () => {
      const expr = expression.ast`42`;
      const returnStmt = factory.createReturnStatement(expr);
      expect(generate(returnStmt).code).toEqual('return 42;');
    });

    it('should create a void return statement if the expression is null', () => {
      const returnStmt = factory.createReturnStatement(null);
      expect(generate(returnStmt).code).toEqual('return;');
    });
  });

  describe('createTaggedTemplate()', () => {
    it('should create a tagged template node from the tag, elements and expressions', () => {
      const elements = [
        {raw: 'raw1', cooked: 'cooked1', range: null},
        {raw: 'raw2', cooked: 'cooked2', range: null},
        {raw: 'raw3', cooked: 'cooked3', range: null},
      ];
      const expressions = [expression.ast`42`, expression.ast`"moo"`];
      const tag = expression.ast`tagFn`;
      const template = factory.createTaggedTemplate(tag, {elements, expressions});
      expect(generate(template).code).toEqual('tagFn`raw1${42}raw2${"moo"}raw3`');
    });
  });

  describe('createThrowStatement()', () => {
    it('should create a throw statement, throwing the given expression', () => {
      const expr = expression.ast`new Error("bad")`;
      const throwStmt = factory.createThrowStatement(expr);
      expect(generate(throwStmt).code).toEqual('throw new Error("bad");');
    });
  });

  describe('createTypeOfExpression()', () => {
    it('should create a typeof expression node', () => {
      const expr = expression.ast`42`;
      const typeofExpr = factory.createTypeOfExpression(expr);
      expect(generate(typeofExpr).code).toEqual('typeof 42');
    });
  });

  describe('createVoidExpression()', () => {
    it('should create a void expression node', () => {
      const expr = expression.ast`42`;
      const voidExpr = factory.createVoidExpression(expr);
      expect(generate(voidExpr).code).toEqual('void 42');
    });
  });

  describe('createUnaryExpression()', () => {
    it('should create a unary expression with the operator and operand', () => {
      const expr = expression.ast`value`;
      const unaryExpr = factory.createUnaryExpression('!', expr);
      expect(generate(unaryExpr).code).toEqual('!value');
    });

    it('should create prefix and postfix increment/decrement expressions', () => {
      expect(generate(factory.createUnaryExpression('++', expression.ast`a`, true)).code).toEqual(
        '++a',
      );
      expect(generate(factory.createUnaryExpression('++', expression.ast`b`, false)).code).toEqual(
        'b++',
      );
      expect(generate(factory.createUnaryExpression('--', expression.ast`c`, true)).code).toEqual(
        '--c',
      );
      expect(generate(factory.createUnaryExpression('--', expression.ast`d`, false)).code).toEqual(
        'd--',
      );
    });

    it('should default to a prefix expression', () => {
      expect(generate(factory.createUnaryExpression('++', expression.ast`a`)).code).toEqual('++a');
    });
  });

  describe('createVariableDeclaration()', () => {
    it('should create a variable declaration statement node for the given variable name and initializer', () => {
      const initializer = expression.ast`42`;
      const varDecl = factory.createVariableDeclaration('foo', initializer, 'let', null);
      expect(generate(varDecl).code).toEqual('let foo = 42;');
    });

    it('should create a constant declaration statement node for the given variable name and initializer', () => {
      const initializer = expression.ast`42`;
      const varDecl = factory.createVariableDeclaration('foo', initializer, 'const', null);
      expect(generate(varDecl).code).toEqual('const foo = 42;');
    });

    it('should create a downleveled variable declaration statement node for the given variable name and initializer', () => {
      const initializer = expression.ast`42`;
      const varDecl = factory.createVariableDeclaration('foo', initializer, 'var', null);
      expect(generate(varDecl).code).toEqual('var foo = 42;');
    });

    it('should create an uninitialized variable declaration statement node for the given variable name and a null initializer', () => {
      const varDecl = factory.createVariableDeclaration('foo', null, 'let', null);
      expect(generate(varDecl).code).toEqual('let foo;');
    });

    it('should create a variable declaration with a type', () => {
      const initializer = expression.ast`42`;
      const varDecl = factory.createVariableDeclaration(
        'foo',
        initializer,
        'let',
        factory.createBuiltInType('number'),
      );
      expect(generate(varDecl).code).toEqual('let foo: number = 42;');
    });
  });

  describe('createVariableDeclaration() with destructuring pattern', () => {
    it('should create an object destructuring declaration with identifier, quoted, and numeric keys', () => {
      const initializer = expression.ast`obj`;
      const stmt = factory.createVariableDeclaration(
        {
          kind: 'object',
          properties: [
            {propertyName: 'a', quoted: false, binding: {kind: 'identifier', name: 'a_r1'}},
            {propertyName: 'str-key', quoted: true, binding: {kind: 'identifier', name: 'b_r2'}},
            {propertyName: '0', quoted: false, binding: {kind: 'identifier', name: 'c_r3'}},
          ],
        },
        initializer,
        'const',
        null,
      );
      expect(generate(stmt).code).toEqual(
        ['const {', '  a: a_r1,', '  "str-key": b_r2,', '  "0": c_r3', '} = obj;'].join('\n'),
      );
    });

    it('should create an array destructuring declaration preserving leading, middle, and trailing elisions', () => {
      const initializer = expression.ast`arr`;
      const stmt = factory.createVariableDeclaration(
        {
          kind: 'array',
          elements: [
            null,
            {kind: 'identifier', name: 'first_r1'},
            null,
            {kind: 'identifier', name: 'second_r2'},
            null,
          ],
        },
        initializer,
        'let',
        null,
      );
      expect(generate(stmt).code).toEqual('let [, first_r1,, second_r2,,] = arr;');
    });

    it('should create a nested destructuring declaration', () => {
      const initializer = expression.ast`data`;
      const stmt = factory.createVariableDeclaration(
        {
          kind: 'object',
          properties: [
            {
              propertyName: 'nested',
              quoted: false,
              binding: {
                kind: 'array',
                elements: [
                  {
                    kind: 'object',
                    properties: [
                      {
                        propertyName: 'x',
                        quoted: false,
                        binding: {kind: 'identifier', name: 'x_r1'},
                      },
                    ],
                  },
                ],
              },
            },
          ],
        },
        initializer,
        'var',
        null,
      );
      expect(generate(stmt).code).toEqual(
        ['var {', '  nested: [{', '    x: x_r1', '  }]', '} = data;'].join('\n'),
      );
    });

    it('should create empty object and array destructuring declarations', () => {
      const emptyObj = factory.createVariableDeclaration(
        {kind: 'object', properties: []},
        expression.ast`getObj()`,
        'const',
        null,
      );
      const emptyArr = factory.createVariableDeclaration(
        {kind: 'array', elements: []},
        expression.ast`getArr()`,
        'const',
        null,
      );
      expect(generate(emptyObj).code).toEqual('const {} = getObj();');
      expect(generate(emptyArr).code).toEqual('const [] = getArr();');
    });
  });

  describe('createRegularExpressionLiteral()', () => {
    it('should create a regular expressions without flags', () => {
      const regex = factory.createRegularExpressionLiteral('^\\d+-foo$', null);
      expect(generate(regex).code).toEqual('/^\\d+-foo$/');
    });

    it('should create a regular expressions with flags', () => {
      const regex = factory.createRegularExpressionLiteral('^\\d+-foo$', 'gi');
      expect(generate(regex).code).toEqual('/^\\d+-foo$/gi');
    });
  });

  describe('createSpreadElement()', () => {
    it('should create a spread element in an array', () => {
      const before = factory.createIdentifier('a');
      const spread = factory.createSpreadElement(factory.createIdentifier('b'));
      const array = factory.createArrayLiteral([before, spread]);
      expect(generate(array).code).toEqual('[a, ...b]');
    });

    it('should create a spread in a call expression', () => {
      const fn = factory.createIdentifier('fn');
      const before = factory.createIdentifier('a');
      const spread = factory.createSpreadElement(factory.createIdentifier('b'));
      const call = factory.createCallExpression(fn, [before, spread], false);
      expect(generate(call).code).toEqual('fn(a, ...b)');
    });
  });

  describe('createBuiltInType()', () => {
    it('should create type annotations for built in types', () => {
      expect(generate(factory.createBuiltInType('any')).code).toEqual('any');
      expect(generate(factory.createBuiltInType('boolean')).code).toEqual('boolean');
      expect(generate(factory.createBuiltInType('number')).code).toEqual('number');
      expect(generate(factory.createBuiltInType('string')).code).toEqual('string');
      expect(generate(factory.createBuiltInType('never')).code).toEqual('never');
      expect(generate(factory.createBuiltInType('unknown')).code).toEqual('unknown');
      expect(generate(factory.createBuiltInType('function')).code).toEqual('Function');
    });
  });

  describe('createExpressionType()', () => {
    it('should create a generic type annotation for an identifier', () => {
      const id = factory.createIdentifier('MyType');
      const type = factory.createExpressionType(id, null);
      expect(generate(type).code).toEqual('MyType');
    });

    it('should create a generic type annotation for property access', () => {
      const expr = factory.createPropertyAccess(factory.createIdentifier('ns'), 'MyType');
      const type = factory.createExpressionType(expr, null);
      expect(generate(type).code).toEqual('ns.MyType');
    });

    it('should create a generic type annotation with type parameters', () => {
      const id = factory.createIdentifier('MyType');
      const typeParam = factory.createBuiltInType('string');
      const type = factory.createExpressionType(id, [typeParam]);
      expect(generate(type).code).toEqual('MyType<string>');
    });
  });

  describe('createArrayType()', () => {
    it('should create an array type annotation', () => {
      const elementType = factory.createBuiltInType('string');
      const type = factory.createArrayType(elementType);
      expect(generate(type).code).toEqual('string[]');
    });
  });

  describe('createMapType()', () => {
    it('should create an object type with an indexer', () => {
      const valueType = factory.createBuiltInType('number');
      const type = factory.createMapType(valueType);
      expect(generate(type).code).toEqual('{\n  [key: string]: number;\n}');
    });
  });

  describe('setSourceMapRange()', () => {
    it('should attach the `sourceMapRange` to the given `node`', () => {
      const expr = expression.ast`42`;
      expect(expr.loc).toBeUndefined();
      expect(expr.start).toBeUndefined();
      expect(expr.end).toBeUndefined();

      factory.setSourceMapRange(expr, {
        start: {line: 0, column: 1, offset: 1},
        end: {line: 2, column: 3, offset: 15},
        content: '-****\n*****\n****',
        url: 'other.ts',
      });

      // Lines are 1-based in Babel.
      expect(expr.loc).toEqual({
        filename: 'other.ts',
        start: {line: 1, column: 1},
        end: {line: 3, column: 3},
      } as any); // The typings for `loc` do not include `filename`.
      expect(expr.start).toEqual(1);
      expect(expr.end).toEqual(15);
    });

    it('should use undefined if the url is the same as the one passed to the constructor', () => {
      const expr = expression.ast`42`;
      factory.setSourceMapRange(expr, {
        start: {line: 0, column: 1, offset: 1},
        end: {line: 2, column: 3, offset: 15},
        content: '-****\n*****\n****',
        url: '/original.ts',
      });

      // Lines are 1-based in Babel.
      expect(expr.loc).toEqual({
        filename: undefined,
        start: {line: 1, column: 1},
        end: {line: 3, column: 3},
      } as any); // The typings for `loc` do not include `filename`.
    });
  });
});
