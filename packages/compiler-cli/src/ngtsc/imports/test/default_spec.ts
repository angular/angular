/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import ts from 'typescript';

import {absoluteFrom} from '../../file_system';
import {runInEachFileSystem} from '../../file_system/testing';
import {getDeclaration, makeProgram} from '../../testing';
import {DefaultImportTracker} from '../src/default';

runInEachFileSystem(() => {
  describe('DefaultImportTracker', () => {
    let _: typeof absoluteFrom;
    beforeEach(() => (_ = absoluteFrom));

    it('should prevent a default import from being elided if used', () => {
      const {program, host} = makeProgram(
        [
          {name: _('/dep.ts'), contents: `export default class Foo {}`},
          {
            name: _('/test.ts'),
            contents: `import Foo from './dep'; export function test(f: Foo) {}`,
          },

          // This control file is identical to the test file, but will not have its import marked
          // for preservation. It exists to verify that it is in fact the action of
          // DefaultImportTracker and not some other artifact of the test setup which causes the
          // import to be preserved. It will also verify that DefaultImportTracker does not
          // preserve imports which are not marked for preservation.
          {
            name: _('/ctrl.ts'),
            contents: `import Foo from './dep'; export function test(f: Foo) {}`,
          },
        ],
        {
          module: ts.ModuleKind.ES2015,
        },
      );
      const fooClause = getDeclaration(program, _('/test.ts'), 'Foo', ts.isImportClause);
      const fooDecl = fooClause.parent as ts.ImportDeclaration;

      const tracker = new DefaultImportTracker();
      tracker.recordUsedImport(fooDecl);
      program.emit(undefined, undefined, undefined, undefined, {
        before: [tracker.importPreservingTransformer()],
      });
      const testContents = host.readFile('/test.js')!;
      expect(testContents).toContain(`import Foo from './dep';`);

      // The control should have the import elided.
      const ctrlContents = host.readFile('/ctrl.js');
      expect(ctrlContents).not.toContain(`import Foo from './dep';`);
    });

    it('should transpile imports correctly into commonjs', () => {
      const {program, host} = makeProgram(
        [
          {name: _('/dep.ts'), contents: `export default class Foo {}`},
          {
            name: _('/test.ts'),
            contents: `import Foo from './dep'; export function test(f: Foo) {}`,
          },
        ],
        {
          module: ts.ModuleKind.CommonJS,
        },
      );
      const fooClause = getDeclaration(program, _('/test.ts'), 'Foo', ts.isImportClause);
      const fooId = fooClause.name!;
      const fooDecl = fooClause.parent as ts.ImportDeclaration;

      const tracker = new DefaultImportTracker();
      tracker.recordUsedImport(fooDecl);
      program.emit(undefined, undefined, undefined, undefined, {
        before: [addReferenceTransformer(fooId), tracker.importPreservingTransformer()],
      });
      const testContents = host.readFile('/test.js')!;
      expect(testContents).toContain(`const dep_1 = __importDefault(require("./dep"));`);
      expect(testContents).toContain(`var ref = dep_1.default;`);
    });

    it('should prevent a default import from being elided if used in an isolated transform', () => {
      const {program} = makeProgram(
        [
          {name: _('/dep.ts'), contents: `export default class Foo {}`},
          {
            name: _('/test.ts'),
            contents: `import Foo from './dep'; export function test(f: Foo) {}`,
          },

          // This control file is identical to the test file, but will not have its import marked
          // for preservation. It exists to capture the behavior without the DefaultImportTracker's
          // emit modifications.
          {
            name: _('/ctrl.ts'),
            contents: `import Foo from './dep'; export function test(f: Foo) {}`,
          },
        ],
        {
          module: ts.ModuleKind.ES2015,
        },
      );
      const fooClause = getDeclaration(program, _('/test.ts'), 'Foo', ts.isImportClause);
      const fooDecl = fooClause.parent as ts.ImportDeclaration;

      const tracker = new DefaultImportTracker();
      tracker.recordUsedImport(fooDecl);

      const result = ts.transform(
        [program.getSourceFile(_('/test.ts'))!, program.getSourceFile(_('/ctrl.ts'))!],
        [tracker.importPreservingTransformer()],
      );
      expect(result.diagnostics?.length ?? 0).toBe(0);
      expect(result.transformed.length).toBe(2);

      const printer = ts.createPrinter({newLine: ts.NewLineKind.LineFeed});

      const testOutput = printer.printFile(result.transformed[0]);
      expect(testOutput).toContain(`import Foo from './dep';`);

      // In an isolated transform, TypeScript also retains the default import.
      const ctrlOutput = printer.printFile(result.transformed[1]);
      expect(ctrlOutput).toContain(`import Foo from './dep';`);
    });

    it('should elide imports only referenced from removed decorators and their metadata while keeping reused aliases', () => {
      const {program, host} = makeProgram(
        [
          {
            name: _('/deps.ts'),
            contents: `
              export function Removed(): any { return () => {}; }
              export function Kept(): any { return () => {}; }
              export class ElidedProp {}
              export class ElidedSetter {}
              export class ElidedGetter {}
              export class KeptByDecorator {}
              export class ReusedByGenerated {}
              export class TypeReExported {}
              export class ValueReExported {}
            `,
          },
          {
            name: _('/test.ts'),
            contents: `
              import {
                ElidedGetter,
                ElidedProp,
                ElidedSetter,
                Kept,
                KeptByDecorator,
                Removed,
                ReusedByGenerated,
                TypeReExported,
                ValueReExported
              } from './deps';

              export class Example {
                @Removed() prop!: ElidedProp;
                @Removed() set accessor(v: ElidedSetter) {}
                get accessor(): ElidedGetter { return null!; }
                @Removed() @Kept() kept!: KeptByDecorator;
                @Removed() reused!: ReusedByGenerated;
                @Removed() typeExported!: TypeReExported;
                @Removed() valueExported!: ValueReExported;
              }

              export type {TypeReExported};
              export {ValueReExported};
            `,
          },
        ],
        {
          module: ts.ModuleKind.ES2015,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
      );

      const tracker = new DefaultImportTracker();
      const reusedSpec = getDeclaration(
        program,
        _('/test.ts'),
        'ReusedByGenerated',
        ts.isImportSpecifier,
      );
      tracker.recordUsedAlias(reusedSpec);

      const stripRemovedDecorators: ts.TransformerFactory<ts.SourceFile> = (context) => {
        const visit: ts.Visitor = (node) => {
          if (ts.canHaveDecorators(node)) {
            const decorators = ts.getDecorators(node);
            if (decorators !== undefined) {
              const remaining: ts.Decorator[] = [];
              for (const dec of decorators) {
                if (
                  ts.isCallExpression(dec.expression) &&
                  ts.isIdentifier(dec.expression.expression) &&
                  dec.expression.expression.text === 'Removed'
                ) {
                  tracker.recordRemovedDecorator(dec);
                } else {
                  remaining.push(dec);
                }
              }
              if (remaining.length !== decorators.length) {
                const modifiers = ts.getModifiers(node) ?? [];
                node = ts.factory.replaceDecoratorsAndModifiers(node, [...remaining, ...modifiers]);
              }
            }
          }
          return ts.visitEachChild(node, visit, context);
        };
        return (sf) => ts.visitEachChild(sf, visit, context);
      };

      program.emit(undefined, undefined, undefined, undefined, {
        before: [
          stripRemovedDecorators,
          tracker.importPreservingTransformer(program.getTypeChecker()),
        ],
      });

      const testContents = host.readFile('/test.js')!;
      expect(testContents).toContain(
        `import { Kept, KeptByDecorator, ReusedByGenerated, ValueReExported } from './deps';`,
      );
      expect(testContents).not.toContain('Removed');
      expect(testContents).not.toContain('ElidedProp');
      expect(testContents).not.toContain('ElidedSetter');
      expect(testContents).not.toContain('ElidedGetter');
      expect(testContents).not.toContain('TypeReExported');
    });

    it('should not elide decorator-only imports in JSX files', () => {
      const {program, host} = makeProgram(
        [
          {
            name: _('/deps.ts'),
            contents: `
              export function Removed(): any { return () => {}; }
              export class Model {}
            `,
          },
          {
            name: _('/test.tsx'),
            contents: `
              import {Model, Removed} from './deps';

              export class Example {
                @Removed() model!: Model;
              }
            `,
          },
        ],
        {
          module: ts.ModuleKind.ES2015,
          jsx: ts.JsxEmit.Preserve,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
      );

      const tracker = new DefaultImportTracker();
      program.emit(undefined, undefined, undefined, undefined, {
        before: [
          removeAllDecoratorsTransformer(tracker),
          tracker.importPreservingTransformer(program.getTypeChecker()),
        ],
      });

      const testContents = host.readFile('/test.jsx')!;
      expect(testContents).toContain(`import { Model, Removed } from './deps';`);
    });

    it('should elide an import that generated code only shares a member name with', () => {
      const contents = `
        import {Accessed, Assigned, Declared, Removed} from './deps';

        export class Example {
          @Removed() accessed!: Accessed;
          @Removed() assigned!: Assigned;
          @Removed() declared!: Declared;
        }
      `;
      const {program, host} = makeProgram(
        [
          {
            name: _('/deps.ts'),
            contents: `
              export function Removed(): any { return () => {}; }
              export class Accessed {}
              export class Assigned {}
              export class Declared {}
            `,
          },
          {name: _('/test.ts'), contents},

          // This control file is identical to the test file, but the code that is generated for it
          // refers to the imports themselves rather than to members of those names. It exists to
          // verify that a generated reference to an import still preserves it.
          {name: _('/ctrl.ts'), contents},
        ],
        {
          module: ts.ModuleKind.ES2015,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
      );

      // Generated code names members after the declarations that it was generated for, and refers
      // to a dependency through a namespace import of its module instead of through the author's
      // import of it: `({Assigned: i1.Accessed, Declared() {}})`.
      const members = ts.factory.createObjectLiteralExpression([
        ts.factory.createPropertyAssignment(
          'Assigned',
          ts.factory.createPropertyAccessExpression(ts.factory.createIdentifier('i1'), 'Accessed'),
        ),
        ts.factory.createMethodDeclaration(
          undefined,
          undefined,
          'Declared',
          undefined,
          undefined,
          [],
          undefined,
          ts.factory.createBlock([]),
        ),
      ]);
      // `({Accessed, key: Assigned, [Declared]: null})`
      const references = ts.factory.createObjectLiteralExpression([
        ts.factory.createShorthandPropertyAssignment('Accessed'),
        ts.factory.createPropertyAssignment('key', ts.factory.createIdentifier('Assigned')),
        ts.factory.createPropertyAssignment(
          ts.factory.createComputedPropertyName(ts.factory.createIdentifier('Declared')),
          ts.factory.createNull(),
        ),
      ]);

      const tracker = new DefaultImportTracker();
      program.emit(undefined, undefined, undefined, undefined, {
        before: [
          removeAllDecoratorsTransformer(tracker),
          addStatementTransformer('/test.ts', members),
          addStatementTransformer('/ctrl.ts', references),
          tracker.importPreservingTransformer(program.getTypeChecker()),
        ],
      });

      const testContents = host.readFile('/test.js')!;
      expect(testContents).toContain('Assigned: i1.Accessed');
      expect(testContents).toContain('Declared()');
      expect(testContents).not.toContain('./deps');

      const ctrlContents = host.readFile('/ctrl.js')!;
      expect(ctrlContents).toContain(`import { Accessed, Assigned, Declared } from './deps';`);
    });
  });

  /**
   * Creates a transformer which removes every decorator, and tells the `tracker` about each of
   * them.
   */
  function removeAllDecoratorsTransformer(
    tracker: DefaultImportTracker,
  ): ts.TransformerFactory<ts.SourceFile> {
    return (context) => {
      const visit: ts.Visitor = (node) => {
        if (ts.canHaveDecorators(node)) {
          const decorators = ts.getDecorators(node);
          if (decorators !== undefined && decorators.length > 0) {
            decorators.forEach((dec) => tracker.recordRemovedDecorator(dec));
            node = ts.factory.replaceDecoratorsAndModifiers(node, ts.getModifiers(node) ?? []);
          }
        }
        return ts.visitEachChild(node, visit, context);
      };
      return (sf) => ts.visitEachChild(sf, visit, context);
    };
  }

  /**
   * Creates a transformer which appends `expr` as a statement to the file whose name ends with
   * `fileName`.
   */
  function addStatementTransformer(
    fileName: string,
    expr: ts.Expression,
  ): ts.TransformerFactory<ts.SourceFile> {
    return () => (sf) =>
      sf.fileName.endsWith(fileName)
        ? ts.factory.updateSourceFile(sf, [
            ...sf.statements,
            ts.factory.createExpressionStatement(expr),
          ])
        : sf;
  }

  function addReferenceTransformer(id: ts.Identifier): ts.TransformerFactory<ts.SourceFile> {
    return (context: ts.TransformationContext) => {
      return (sf: ts.SourceFile) => {
        if (id.getSourceFile().fileName === sf.fileName) {
          return ts.factory.updateSourceFile(sf, [
            ...sf.statements,
            ts.factory.createVariableStatement(
              undefined,
              ts.factory.createVariableDeclarationList([
                ts.factory.createVariableDeclaration('ref', undefined, undefined, id),
              ]),
            ),
          ]);
        }
        return sf;
      };
    };
  }
});
