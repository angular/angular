/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {outputAst as o} from '@angular/compiler';
import {ExpressionPrinter} from '../src/output_ast_printer.js';
import {TcbImportManager} from '../src/tcb.js';
import {stripIife} from '../src/compiler-utils.js';

describe('ExpressionPrinter.printType', () => {
  const printer = new ExpressionPrinter('test.ts');

  beforeEach(() => {
    printer.reset();
  });

  describe('Builtin Types', () => {
    it('should print boolean type', () => {
      expect(printer.printType(o.BOOL_TYPE)).toBe('boolean');
    });

    it('should print dynamic type', () => {
      expect(printer.printType(o.DYNAMIC_TYPE)).toBe('any');
    });

    it('should print number type', () => {
      expect(printer.printType(o.INT_TYPE)).toBe('number');
      expect(printer.printType(o.NUMBER_TYPE)).toBe('number');
    });

    it('should print string type', () => {
      expect(printer.printType(o.STRING_TYPE)).toBe('string');
    });

    it('should print none type as never', () => {
      expect(printer.printType(o.NONE_TYPE)).toBe('never');
    });

    it('should print function type', () => {
      expect(printer.printType(o.FUNCTION_TYPE)).toBe('Function');
    });

    it('should print inferred type as empty', () => {
      expect(printer.printType(o.INFERRED_TYPE)).toBe('');
    });
  });

  describe('Expression Types', () => {
    it('should print a simple class expression type', () => {
      const type = new o.ExpressionType(o.variable('MyClass'));
      expect(printer.printType(type)).toBe('MyClass');
    });

    it('should print an expression type with generic arguments', () => {
      const myClassRef = o.importExpr({name: 'MyClass', moduleName: './my-module'});
      const type = new o.ExpressionType(myClassRef, undefined, [o.STRING_TYPE, o.INT_TYPE]);
      expect(printer.printType(type)).toBe('i1.MyClass<string, number>');
    });

    it('should print expression type with nested generic arguments', () => {
      const myClassRef = o.importExpr({name: 'MyClass', moduleName: './my-module'});
      const anotherClassRef = o.importExpr({name: 'AnotherClass', moduleName: './another-module'});
      const type = new o.ExpressionType(myClassRef, undefined, [
        new o.ExpressionType(anotherClassRef, undefined, [o.BOOL_TYPE]),
      ]);
      expect(printer.printType(type)).toBe('i1.MyClass<i2.AnotherClass<boolean>>');
    });
  });

  describe('Array Types', () => {
    it('should print an array of builtin type', () => {
      const type = new o.ArrayType(o.STRING_TYPE);
      expect(printer.printType(type)).toBe('string[]');
    });

    it('should print an array of expression type', () => {
      const type = new o.ArrayType(new o.ExpressionType(o.variable('MyClass')));
      expect(printer.printType(type)).toBe('MyClass[]');
    });

    it('should print nested array types', () => {
      const type = new o.ArrayType(new o.ArrayType(o.INT_TYPE));
      expect(printer.printType(type)).toBe('number[][]');
    });
  });

  describe('Map Types', () => {
    it('should print a simple map type', () => {
      const type = new o.MapType(o.STRING_TYPE);
      expect(printer.printType(type)).toBe('{ [key: string]: string; }');
    });

    it('should print a map type with null valueType as unknown', () => {
      const type = new o.MapType(null);
      expect(printer.printType(type)).toBe('{ [key: string]: unknown; }');
    });

    it('should print a map type with expression type value', () => {
      const type = new o.MapType(new o.ExpressionType(o.variable('MyClass')));
      expect(printer.printType(type)).toBe('{ [key: string]: MyClass; }');
    });

    it('should print nested map types', () => {
      const type = new o.MapType(new o.MapType(o.BOOL_TYPE));
      expect(printer.printType(type)).toBe('{ [key: string]: { [key: string]: boolean; }; }');
    });
  });

  describe('Complex Nested Structures', () => {
    it('should print map of arrays of generic expressions', () => {
      const myClassRef = o.importExpr({name: 'MyClass', moduleName: './my-module'});
      const type = new o.MapType(
        new o.ArrayType(new o.ExpressionType(myClassRef, undefined, [o.STRING_TYPE])),
      );
      expect(printer.printType(type)).toBe('{ [key: string]: i1.MyClass<string>[]; }');
    });

    it('should print generic types holding maps and arrays', () => {
      const myClassRef = o.importExpr({name: 'MyClass', moduleName: './my-module'});
      const type = new o.ExpressionType(myClassRef, undefined, [
        new o.MapType(o.INT_TYPE),
        new o.ArrayType(o.BOOL_TYPE),
      ]);
      expect(printer.printType(type)).toBe('i1.MyClass<{ [key: string]: number; }, boolean[]>');
    });
  });
});

describe('stripIife', () => {
  it('should unwrap arrow function with statement block body', () => {
    const stmt = o.variable('x').set(o.literal(1)).toStmt();
    const arrowFn = new o.ArrowFunctionExpr([], [stmt]);
    const iife = new o.InvokeFunctionExpr(arrowFn, []);
    const stmts = stripIife(iife);
    expect(stmts).toEqual([stmt]);
  });

  it('should unwrap arrow function with concise expression body', () => {
    const expr = o.variable('x').plus(o.literal(1));
    const arrowFn = new o.ArrowFunctionExpr([], expr);
    const iife = new o.InvokeFunctionExpr(arrowFn, []);
    const stmts = stripIife(iife);
    expect(stmts.length).toBe(1);
    expect(stmts[0] instanceof o.ExpressionStatement).toBeTrue();
    expect((stmts[0] as o.ExpressionStatement).expr).toBe(expr);
  });

  it('should unwrap regular function expression with statements', () => {
    const stmt = o.variable('x').set(o.literal(2)).toStmt();
    const fn = new o.FunctionExpr([], [stmt]);
    const iife = new o.InvokeFunctionExpr(fn, []);
    const stmts = stripIife(iife);
    expect(stmts).toEqual([stmt]);
  });

  it('should return non-IIFE expressions wrapped as a statement', () => {
    const expr = o.variable('x');
    const stmts = stripIife(expr);
    expect(stmts.length).toBe(1);
    expect(stmts[0] instanceof o.ExpressionStatement).toBeTrue();
    expect((stmts[0] as o.ExpressionStatement).expr).toBe(expr);
  });
});

describe('ExpressionPrinter.print - LocalizedString', () => {
  const printer = new ExpressionPrinter('test.ts');

  beforeEach(() => {
    printer.reset();
  });

  it('should print a simple LocalizedString without placeholders or metadata', () => {
    const localized = new o.LocalizedString({}, [new o.LiteralPiece('Hello World', null!)], [], []);
    expect(printer.print(localized)).toBe('$localize `Hello World`');
  });

  it('should print LocalizedString with meaning and description metadata', () => {
    const localized = new o.LocalizedString(
      {meaning: 'custom meaning', description: 'custom description'},
      [new o.LiteralPiece('Hello World', null!)],
      [],
      [],
    );
    expect(printer.print(localized)).toBe(
      '$localize `:custom meaning|custom description:Hello World`',
    );
  });

  it('should print LocalizedString with custom ID', () => {
    const localized = new o.LocalizedString(
      {customId: 'customId123'},
      [new o.LiteralPiece('Hello World', null!)],
      [],
      [],
    );
    expect(printer.print(localized)).toBe('$localize `:@@customId123:Hello World`');
  });

  it('should print LocalizedString with expressions and placeholder names', () => {
    const localized = new o.LocalizedString(
      {meaning: 'greeting', description: 'greeting text'},
      [new o.LiteralPiece('Hello ', null!), new o.LiteralPiece('!', null!)],
      [new o.PlaceholderPiece('NAME', null!)],
      [o.variable('name')],
    );
    expect(printer.print(localized)).toBe(
      '$localize `:greeting|greeting text:Hello ${name}:NAME:!`',
    );
  });

  it('should print LocalizedString with multiple expressions', () => {
    const localized = new o.LocalizedString(
      {},
      [
        new o.LiteralPiece('Count: ', null!),
        new o.LiteralPiece(' of ', null!),
        new o.LiteralPiece(' items', null!),
      ],
      [new o.PlaceholderPiece('CURRENT', null!), new o.PlaceholderPiece('TOTAL', null!)],
      [o.variable('curr'), o.variable('total')],
    );
    expect(printer.print(localized)).toBe(
      '$localize `Count: ${curr}:CURRENT: of ${total}:TOTAL: items`',
    );
  });
});

describe('binary operator @ts-ignore', () => {
  function emitStmt(expr: o.Expression, printTypes = true): string {
    const printer = new ExpressionPrinter(printTypes ? 'test.ts' : 'test.js');
    return printer.printStatement(expr.toStmt(), 0).trim();
  }

  it('should add @ts-ignore when a numeric operator has a NotExpr operand', () => {
    const expr = o.not(o.variable('a')).bigger(o.literal(1));
    expect(emitStmt(expr)).toEqual('// @ts-ignore\n(!a > 1);');
  });

  it('should not add @ts-ignore for plain numeric comparisons', () => {
    const expr = o.variable('a').bigger(o.literal(1));
    expect(emitStmt(expr)).toEqual('(a > 1);');
  });

  it('should add @ts-ignore when nullish coalescing has a non-nullish left-hand-side', () => {
    const concat = o.literal('prefix-').plus(o.variable('a'));
    const expr = new o.ParenthesizedExpr(concat).nullishCoalesce(o.literal(''));
    expect(emitStmt(expr)).toEqual(`// @ts-ignore\n(('prefix-' + a) ?? '');`);
  });

  it('should not add @ts-ignore when nullish coalescing has a nullable left-hand-side', () => {
    expect(emitStmt(o.variable('a').nullishCoalesce(o.literal('')))).toEqual(`(a ?? '');`);
    expect(emitStmt(o.variable('a').and(o.variable('b')).nullishCoalesce(o.literal('')))).toEqual(
      `((a && b) ?? '');`,
    );
  });

  it('should add @ts-ignore when comparing a NotExpr with a non-boolean literal', () => {
    const expr = o.not(o.variable('a')).identical(o.literal('oh no'));
    expect(emitStmt(expr)).toEqual(`// @ts-ignore\n(!a === 'oh no');`);
  });

  it('should not add @ts-ignore when comparing a NotExpr with a boolean literal', () => {
    const expr = o.not(o.variable('a')).identical(o.literal(false));
    expect(emitStmt(expr)).toEqual('(!a === false);');
  });

  it('should not add @ts-ignore when printTypes is false', () => {
    const expr = o.not(o.variable('a')).bigger(o.literal(1));
    expect(emitStmt(expr, /* printTypes */ false)).toEqual('(!a > 1);');
  });

  it('should add at most one @ts-ignore per line when nested expressions match', () => {
    const lhs = o.not(o.variable('a')).bigger(o.literal(1));
    const rhs = o.not(o.variable('b')).bigger(o.literal(2));
    expect(emitStmt(lhs.plus(rhs))).toEqual('// @ts-ignore\n((!a > 1) + (!b > 2));');
  });

  it('should add @ts-ignore when comparing typeof with an invalid typeof literal', () => {
    const invalid = o.typeofExpr(o.variable('a')).identical(o.literal('foobar'));
    expect(emitStmt(invalid)).toEqual(`// @ts-ignore\n(typeof a === 'foobar');`);

    const valid = o.typeofExpr(o.variable('a')).identical(o.literal('object'));
    expect(emitStmt(valid)).toEqual(`(typeof a === 'object');`);
  });

  it('should add @ts-ignore for invalid in binary expressions with literals', () => {
    const inExpr = new o.BinaryOperatorExpr(
      o.BinaryOperator.In,
      o.literal('foo'),
      o.literal('foobar'),
    );
    expect(emitStmt(inExpr)).toEqual(`// @ts-ignore\n('foo' in 'foobar');`);
  });

  it('should add @ts-ignore for invalid instanceof binary expressions with literals', () => {
    const instanceOfExpr = new o.BinaryOperatorExpr(
      o.BinaryOperator.InstanceOf,
      o.literal('foo'),
      o.variable('Bar'),
    );
    expect(emitStmt(instanceOfExpr)).toEqual(`// @ts-ignore\n('foo' instanceof Bar);`);
  });
});

describe('ExpressionPrinter @angular/core import rewriting', () => {
  const defineInjectable = o.importExpr({name: 'ɵɵdefineInjectable', moduleName: '@angular/core'});
  const setClassMetadata = o.importExpr({name: 'ɵsetClassMetadata', moduleName: '@angular/core'});
  const insideCore = {r3SymbolsSpecifier: '../r3_symbols'};

  it('should import @angular/core as is outside of core', () => {
    const printer = new ExpressionPrinter('app/service.ts');
    expect(printer.print(defineInjectable)).toBe('i0.ɵɵdefineInjectable');
    expect(printer.print(setClassMetadata)).toBe('i0.ɵsetClassMetadata');
    expect(printer.getImportStatements()).toBe(
      "// @ts-ignore\nimport * as i0 from '@angular/core';",
    );
  });

  it('should redirect the import to r3_symbols.ts and keep the namespace alias', () => {
    const printer = new ExpressionPrinter('core/src/di/injectable.ts', insideCore);
    expect(printer.print(defineInjectable)).toBe('i0.ɵɵdefineInjectable');
    expect(printer.getImportStatements()).toBe(
      "// @ts-ignore\nimport * as i0 from '../r3_symbols';",
    );
  });

  it('should rename symbols to their r3_symbols.ts export name', () => {
    const printer = new ExpressionPrinter('core/src/di/injectable.ts', insideCore);
    expect(printer.print(setClassMetadata)).toBe('i0.setClassMetadata');
    const ngModuleFactory = o.importExpr({name: 'ɵNgModuleFactory', moduleName: '@angular/core'});
    expect(printer.print(ngModuleFactory)).toBe('i0.NgModuleFactory');
  });

  it('should rewrite symbols in type position as well', () => {
    const printer = new ExpressionPrinter('core/src/di/injectable.ts', insideCore);
    const declaration = o.importExpr({
      name: 'ɵɵInjectableDeclaration',
      moduleName: '@angular/core',
    });
    const type = new o.ExpressionType(declaration, undefined, [
      new o.ExpressionType(o.variable('MyService')),
    ]);
    expect(printer.printType(type)).toBe('i0.ɵɵInjectableDeclaration<MyService>');
    expect(printer.getImportStatements()).toBe(
      "// @ts-ignore\nimport type * as i0 from '../r3_symbols';",
    );
  });

  it('should reject symbols that core is not allowed to import', () => {
    const printer = new ExpressionPrinter('core/src/di/injectable.ts', insideCore);
    const defineComponent = o.importExpr({name: 'ɵɵdefineComponent', moduleName: '@angular/core'});
    expect(() => printer.print(defineComponent)).toThrowError(
      'Importing unexpected symbol ɵɵdefineComponent while compiling @angular/core',
    );
  });

  it('should leave imports of other modules alone', () => {
    const printer = new ExpressionPrinter('core/src/di/injectable.ts', insideCore);
    const injector = o.importExpr({name: 'Injector', moduleName: './injector'});
    expect(printer.print(injector)).toBe('i1.Injector');
    expect(printer.getImportStatements()).toBe("// @ts-ignore\nimport * as i1 from './injector';");
  });

  it('should avoid conflicting names in namespaceAliasConflicts without cross-prefix overlap', () => {
    const printer = new ExpressionPrinter('app/service.ts', {
      namespaceAliasConflicts: new Set(['i0', 'i0_1', 'i1']),
    });
    const modA = o.importExpr({name: 'A', moduleName: './a'});
    const modB = o.importExpr({name: 'B', moduleName: './b'});
    expect(printer.print(defineInjectable)).toBe('i0_2.ɵɵdefineInjectable');
    expect(printer.print(modA)).toBe('i1_1.A');
    expect(printer.print(modB)).toBe('i2.B');
    expect(printer.getImportStatements()).toBe(
      [
        "// @ts-ignore\nimport * as i0_2 from '@angular/core';",
        "// @ts-ignore\nimport * as i1_1 from './a';",
        "// @ts-ignore\nimport * as i2 from './b';",
      ].join('\n'),
    );
  });
});

describe('ExpressionPrinter type-only namespace imports', () => {
  it('should emit import type for namespaces used only via printType on .ts and .mts files', () => {
    for (const filePath of ['app/component.ts', 'app/component.mts']) {
      const printer = new ExpressionPrinter(filePath);
      const type = new o.ExpressionType(
        new o.TypeofExpr(o.importExpr({name: 'MyDir', moduleName: './my-dir'})),
      );

      expect(printer.printType(type)).toBe('typeof i1.MyDir');
      expect(printer.getImportStatements()).toBe(
        "// @ts-ignore\nimport type * as i1 from './my-dir';",
      );
    }
  });

  it('should separate nested ExpressionType annotations from values in DeclareVarStmt', () => {
    const printer = new ExpressionPrinter('app/component.ts');
    const stmt = new o.DeclareVarStmt(
      'x',
      o.importExpr({name: 'myValue', moduleName: './value-mod'}),
      new o.ExpressionType(o.importExpr({name: 'MyType', moduleName: './type-only'})),
      o.StmtModifier.Final,
    );

    expect(printer.printStatement(stmt, 0)).toBe('const x: i1.MyType = i2.myValue;');
    expect(printer.getImportStatements()).toBe(
      [
        "// @ts-ignore\nimport type * as i1 from './type-only';",
        "// @ts-ignore\nimport * as i2 from './value-mod';",
      ].join('\n'),
    );
  });

  it('should emit import type for ExternalExpr typeParams and keep value imports elsewhere', () => {
    const printer = new ExpressionPrinter('app/component.ts');
    const fnRef = o.importExpr({name: 'define', moduleName: './runtime'}, [
      new o.ExpressionType(
        new o.TypeofExpr(o.importExpr({name: 'Dep', moduleName: './type-only'})),
      ),
    ]);
    const call = fnRef.callFn([o.importExpr({name: 'arg', moduleName: './arg-value'})]);

    expect(printer.print(call)).toBe('i1.define<typeof i2.Dep>(i3.arg)');
    expect(printer.getImportStatements()).toBe(
      [
        "// @ts-ignore\nimport * as i1 from './runtime';",
        "// @ts-ignore\nimport type * as i2 from './type-only';",
        "// @ts-ignore\nimport * as i3 from './arg-value';",
      ].join('\n'),
    );
  });

  it('should keep runtime typeof expressions as value imports', () => {
    const printer = new ExpressionPrinter('app/component.ts');
    const expr = o.typeofExpr(o.importExpr({name: 'Foo', moduleName: './runtime-foo'}));

    expect(printer.print(expr)).toBe('typeof i1.Foo');
    expect(printer.getImportStatements()).toBe(
      "// @ts-ignore\nimport * as i1 from './runtime-foo';",
    );
  });

  it('should emit import type for ArrayType and MapType in function param/return types', () => {
    const printer = new ExpressionPrinter('app/component.ts');
    const fn = new o.FunctionExpr(
      [
        new o.FnParam(
          'items',
          new o.ArrayType(
            new o.ExpressionType(o.importExpr({name: 'Item', moduleName: './item-type'})),
          ),
        ),
      ],
      [new o.ReturnStatement(o.importExpr({name: 'build', moduleName: './runtime'}))],
      new o.MapType(
        new o.ExpressionType(o.importExpr({name: 'Entry', moduleName: './entry-type'})),
      ),
    );

    expect(printer.print(fn)).toContain('function(items: i1.Item[]): { [key: string]: i2.Entry; }');
    expect(printer.getImportStatements()).toBe(
      [
        "// @ts-ignore\nimport type * as i1 from './item-type';",
        "// @ts-ignore\nimport type * as i2 from './entry-type';",
        "// @ts-ignore\nimport * as i3 from './runtime';",
      ].join('\n'),
    );
  });

  it('should restore typeContextDepth if visitExpressionType throws', () => {
    const printer = new ExpressionPrinter('core/src/di/injectable.ts', {
      r3SymbolsSpecifier: '../r3_symbols',
    });
    const invalidStmt = new o.DeclareVarStmt(
      'bad',
      undefined,
      new o.ExpressionType(o.importExpr({name: 'ɵɵdefineComponent', moduleName: '@angular/core'})),
    );

    expect(() => printer.printStatement(invalidStmt, 0)).toThrowError(
      'Importing unexpected symbol ɵɵdefineComponent while compiling @angular/core',
    );

    expect(printer.print(o.importExpr({name: 'ok', moduleName: './after-error'}))).toBe('i1.ok');
    expect(printer.getImportStatements()).toContain(
      "// @ts-ignore\nimport * as i1 from './after-error';",
    );
  });

  it('should emit a single value import when a module is used in value then type position', () => {
    const printer = new ExpressionPrinter('app/component.ts');
    const ref = o.importExpr({name: 'Shared', moduleName: './shared'});

    expect(printer.print(ref)).toBe('i1.Shared');
    expect(printer.printType(new o.ExpressionType(ref))).toBe('i1.Shared');
    expect(printer.getImportStatements()).toBe("// @ts-ignore\nimport * as i1 from './shared';");
  });

  it('should emit a single value import when a module is used in type then value position', () => {
    const printer = new ExpressionPrinter('app/component.ts');
    const ref = o.importExpr({name: 'Shared', moduleName: './shared'});

    expect(printer.printType(new o.ExpressionType(ref))).toBe('i1.Shared');
    expect(printer.print(ref)).toBe('i1.Shared');
    expect(printer.getImportStatements()).toBe("// @ts-ignore\nimport * as i1 from './shared';");
  });

  it('should promote a type-only namespace to value when also a side-effect import', () => {
    const typeFirst = new ExpressionPrinter('app/component.ts');
    const ref = o.importExpr({name: 'MyDir', moduleName: './side-effect'});
    expect(typeFirst.printType(new o.ExpressionType(ref))).toBe('i1.MyDir');
    typeFirst.addSideEffectImport('./side-effect');
    expect(typeFirst.getImportStatements()).toBe(
      "// @ts-ignore\nimport * as i1 from './side-effect';",
    );

    const sideEffectFirst = new ExpressionPrinter('app/component.ts');
    sideEffectFirst.addSideEffectImport('./side-effect');
    expect(sideEffectFirst.printType(new o.ExpressionType(ref))).toBe('i1.MyDir');
    expect(sideEffectFirst.getImportStatements()).toBe(
      "// @ts-ignore\nimport * as i1 from './side-effect';",
    );
  });

  it('should emit a value import for type-only namespaces on .js files', () => {
    const printer = new ExpressionPrinter('app/component.js');
    const type = new o.ExpressionType(o.importExpr({name: 'MyDir', moduleName: './my-dir'}));

    expect(printer.printType(type)).toBe('i1.MyDir');
    expect(printer.getImportStatements()).toBe("// @ts-ignore\nimport * as i1 from './my-dir';");
  });

  it('should clear valueNamespaces on reset()', () => {
    const printer = new ExpressionPrinter('app/component.ts');
    const ref = o.importExpr({name: 'Shared', moduleName: './shared'});

    expect(printer.print(ref)).toBe('i1.Shared');
    expect(printer.getImportStatements()).toBe("// @ts-ignore\nimport * as i1 from './shared';");

    printer.reset();

    expect(printer.printType(new o.ExpressionType(ref))).toBe('i1.Shared');
    expect(printer.getImportStatements()).toBe(
      "// @ts-ignore\nimport type * as i1 from './shared';",
    );
  });
});

describe('TcbImportManager', () => {
  it('avoids namespaceAliasConflicts when allocating aliases', () => {
    const imports = new TcbImportManager(new Set(['i0', 'i0_1', 'i1']));
    expect(imports.addImport('./a')).toBe('i0_2');
    expect(imports.addImport('./b')).toBe('i1_1');
    expect(imports.addImport('./c')).toBe('i2');
    expect(imports.addImport('./a')).toBe('i0_2');
    expect(imports.generateImportStatements()).toBe(
      "import * as i0_2 from './a';\nimport * as i1_1 from './b';\nimport * as i2 from './c';\n",
    );
  });

  it('escapes specifiers that contain a backslash or a quote', () => {
    const imports = new TcbImportManager();
    imports.addImport("/@id/it's\\virtual.ts");
    expect(imports.generateImportStatements()).toBe(
      "import * as i0 from '/@id/it\\'s\\\\virtual.ts';\n",
    );
  });
});

describe('ExpressionPrinter.getImportStatements', () => {
  it('escapes specifiers that contain a backslash or a quote', () => {
    const printer = new ExpressionPrinter('test.ts');
    printer.reset();
    const namespace = printer.getOrCreateNamespace("/@id/it's\\virtual.ts");
    printer.addSideEffectImport('/@id/side\\effect.ts');
    expect(printer.getImportStatements()).toBe(
      `// @ts-ignore\nimport * as ${namespace} from '/@id/it\\'s\\\\virtual.ts';\n` +
        "// @ts-ignore\nimport '/@id/side\\\\effect.ts';",
    );
  });
});

describe('ExpressionPrinter.emitTypes', () => {
  it('uses authoritative ModuleFormat when supplied, overriding filePath extension', () => {
    expect(new ExpressionPrinter('\0virtual:app', {format: 'ts'}).emitTypes).toBe(true);
    expect(new ExpressionPrinter('/app/page.ng', {format: 'ts'}).emitTypes).toBe(true);
    expect(new ExpressionPrinter('/app/cmp.ts', {format: 'tsx'}).emitTypes).toBe(true);
    expect(new ExpressionPrinter('/app/cmp.js', {format: 'tsx'}).emitTypes).toBe(true);
    expect(new ExpressionPrinter('/app/cmp.ts', {format: 'js'}).emitTypes).toBe(false);
    expect(new ExpressionPrinter('/app/cmp.ts', {format: 'jsx'}).emitTypes).toBe(false);
    expect(new ExpressionPrinter('/app/cmp.ts', {format: 'dts'}).emitTypes).toBe(false);
  });

  it('falls back to path extension when ModuleFormat is omitted', () => {
    expect(new ExpressionPrinter('/app/a.ts').emitTypes).toBe(true);
    expect(new ExpressionPrinter('/app/a.tsx').emitTypes).toBe(true);
    expect(new ExpressionPrinter('/app/a.mts').emitTypes).toBe(true);
    expect(new ExpressionPrinter('/app/a.cts').emitTypes).toBe(true);
    expect(new ExpressionPrinter('/app/a.d.ts').emitTypes).toBe(false);
    expect(new ExpressionPrinter('/app/a.d.mts').emitTypes).toBe(false);
    expect(new ExpressionPrinter('/app/a.d.cts').emitTypes).toBe(false);
    expect(new ExpressionPrinter('/app/a.js').emitTypes).toBe(false);
    expect(new ExpressionPrinter('/app/a.jsx').emitTypes).toBe(false);
    expect(new ExpressionPrinter('\0virtual:app').emitTypes).toBe(false);
  });
});
