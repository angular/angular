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

    it('should elide decorator-only import equals declarations and their transitive backing imports', () => {
      const {program, host} = makeProgram(
        [
          {
            name: _('/other.ts'),
            contents: `
              export namespace Remote {
                export class RemoteType {}
              }
            `,
          },
          {
            name: _('/deps.ts'),
            contents: `
              import {Remote} from './other';

              export function Removed(): any { return () => {}; }
              export function Kept(): any { return () => {}; }

              export namespace ElidedBase {
                export class Nested {}
                export class Other {}
              }
              export namespace ElidedChainBase {
                export namespace Mid {
                  export class Leaf {}
                }
              }
              export namespace UsedChainBase {
                export namespace Mid {
                  export class Leaf {}
                }
              }
              export namespace PartialChainBase {
                export namespace Mid {
                  export class Leaf {}
                }
              }
              export namespace ExportedBase {
                export class Nested {}
              }
              export namespace NsExportedBase {
                export class Nested {}
              }
              export namespace NsElidedBase {
                export class Nested {}
              }
              export namespace KeptBase {
                export class Nested {}
              }
              export namespace ValueReExportBase {
                export class Nested {}
              }
              export namespace TypeReExportBase {
                export class Nested {}
              }
              export class UsedPeerBase {}
              export namespace UsedPeerBase {
                export class Peer {}
              }
              export namespace CrossFile {
                export import CrossExport = Remote.RemoteType;
              }
            `,
          },
          {
            name: _('/default_elided.ts'),
            contents: `
              class DefaultElided {}
              namespace DefaultElided {
                export class Nested {}
              }
              export default DefaultElided;
            `,
          },
          {
            name: _('/default_used.ts'),
            contents: `
              class DefaultUsed {}
              namespace DefaultUsed {
                export class Nested {}
              }
              export default DefaultUsed;
            `,
          },
          {
            name: _('/ns_elided.ts'),
            contents: `
              export class Nested {}
            `,
          },
          {
            name: _('/test.ts'),
            contents: `
              import {
                CrossFile,
                ElidedBase,
                ElidedChainBase,
                ExportedBase,
                Kept,
                KeptBase,
                NsElidedBase,
                NsExportedBase,
                PartialChainBase,
                Removed,
                TypeReExportBase,
                UsedChainBase,
                UsedPeerBase,
                ValueReExportBase
              } from './deps';
              import DefaultElided from './default_elided';
              import DefaultUsed from './default_used';
              import * as nsElided from './ns_elided';

              import ElidedAlias = ElidedBase.Nested;
              import UnusedPeer = ElidedBase.Other;
              import ElidedChainMid = ElidedChainBase.Mid;
              import ElidedChainLeaf = ElidedChainMid.Leaf;
              import UsedChainMid = UsedChainBase.Mid;
              import UsedChainLeaf = UsedChainMid.Leaf;
              import PartialChainMid = PartialChainBase.Mid;
              import PartialChainLeaf = PartialChainMid.Leaf;
              export import ExportedAlias = ExportedBase.Nested;
              import KeptAlias = KeptBase.Nested;
              import ValueReExportAlias = ValueReExportBase.Nested;
              import TypeReExportAlias = TypeReExportBase.Nested;
              import UsedPeer = UsedPeerBase.Peer;
              import DefaultElidedAlias = DefaultElided.Nested;
              import DefaultUsedAlias = DefaultUsed.Nested;
              import NsElidedAlias = nsElided.Nested;

              namespace NS {
                export import NsExportedAlias = NsExportedBase.Nested;
                import NsElidedAlias = NsElidedBase.Nested;
                export class Inner {
                  @Removed() nsExported!: NsExportedAlias;
                  @Removed() nsElided!: NsElidedAlias;
                }
              }

              export class Example {
                @Removed() elided!: ElidedAlias;
                @Removed() chain!: ElidedChainLeaf;
                @Removed() usedChain!: UsedChainLeaf;
                @Removed() partialChain!: PartialChainLeaf;
                @Removed() exported!: ExportedAlias;
                @Removed() @Kept() kept!: KeptAlias;
                @Removed() valueReExport!: ValueReExportAlias;
                @Removed() typeReExport!: TypeReExportAlias;
                @Removed() usedPeerBase!: UsedPeerBase;
                @Removed() defaultElided!: DefaultElidedAlias;
                @Removed() defaultUsed!: DefaultUsedAlias;
                @Removed() nsElided!: NsElidedAlias;
                @Removed() crossFile!: CrossFile.CrossExport;
              }

              export const refs = [UsedChainLeaf, PartialChainMid, UsedPeer, DefaultUsedAlias, NS];
              export {ValueReExportAlias};
              export type {TypeReExportAlias};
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
        `import { ExportedBase, Kept, KeptBase, NsExportedBase, PartialChainBase, UsedChainBase, UsedPeerBase, ValueReExportBase } from './deps';`,
      );
      expect(testContents).toContain(`import DefaultUsed from './default_used';`);
      expect(testContents).not.toContain('./default_elided');
      expect(testContents).not.toContain('./ns_elided');

      // Retained import-equals declarations.
      expect(testContents).toContain('var UsedChainMid = UsedChainBase.Mid;');
      expect(testContents).toContain('var UsedChainLeaf = UsedChainMid.Leaf;');
      expect(testContents).toContain('var PartialChainMid = PartialChainBase.Mid;');
      expect(testContents).toContain('export var ExportedAlias = ExportedBase.Nested;');
      expect(testContents).toContain('NS.NsExportedAlias = NsExportedBase.Nested;');
      expect(testContents).toContain('var KeptAlias = KeptBase.Nested;');
      expect(testContents).toContain('var ValueReExportAlias = ValueReExportBase.Nested;');
      expect(testContents).toContain('var UsedPeer = UsedPeerBase.Peer;');
      expect(testContents).toContain('var DefaultUsedAlias = DefaultUsed.Nested;');

      // Elided import-equals declarations and their backing imports.
      expect(testContents).not.toContain('ElidedAlias');
      expect(testContents).not.toContain('ElidedBase');
      expect(testContents).not.toContain('UnusedPeer');
      expect(testContents).not.toContain('ElidedChainMid');
      expect(testContents).not.toContain('ElidedChainLeaf');
      expect(testContents).not.toContain('ElidedChainBase');
      expect(testContents).not.toContain('PartialChainLeaf');
      expect(testContents).not.toContain('NsElidedAlias');
      expect(testContents).not.toContain('NsElidedBase');
      expect(testContents).not.toContain('TypeReExportAlias');
      expect(testContents).not.toContain('TypeReExportBase');
      expect(testContents).not.toContain('DefaultElidedAlias');
      expect(testContents).not.toContain('CrossFile');

      // Cross-file `export import` in `/deps.ts` must not be elided when referenced from `/test.ts`.
      const depsContents = host.readFile('/deps.js')!;
      expect(depsContents).toContain('CrossFile.CrossExport = Remote.RemoteType;');
    });

    it('should elide decorator-only external module import equals in commonjs while keeping used and exported ones', () => {
      const {program, host} = makeProgram(
        [
          {
            name: _('/dec.ts'),
            contents: `export function Removed(): any { return () => {}; }`,
          },
          {
            name: _('/elided_req.ts'),
            contents: `export class Nested {}`,
          },
          {
            name: _('/used_req.ts'),
            contents: `export class Nested {}`,
          },
          {
            name: _('/exported_req.ts'),
            contents: `export class Nested {}`,
          },
          {
            name: _('/test.ts'),
            contents: `
              import {Removed} from './dec';
              import ElidedReq = require('./elided_req');
              import ElidedNested = ElidedReq.Nested;
              import UsedReq = require('./used_req');
              import UsedNested = UsedReq.Nested;
              export import ExportedReq = require('./exported_req');

              export class Example {
                @Removed() elided!: ElidedNested;
                @Removed() used!: UsedNested;
                @Removed() exported!: ExportedReq.Nested;
              }

              export const ref = UsedNested;
            `,
          },
        ],
        {
          module: ts.ModuleKind.CommonJS,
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

      const testContents = host.readFile('/test.js')!;
      expect(testContents).not.toContain('./dec');
      expect(testContents).not.toContain('./elided_req');
      expect(testContents).not.toContain('ElidedNested');
      expect(testContents).toContain(`require("./used_req")`);
      expect(testContents).toContain(`var UsedNested = UsedReq.Nested;`);
      expect(testContents).toContain(`require("./exported_req")`);
    });

    it('should keep an import equals and its backing import when referenced by a synthesized identifier', () => {
      const contents = `
        import {Entity, Removed} from './deps';
        import Alias = Entity.Nested;

        export class Example {
          @Removed() prop!: Alias;
        }
      `;
      const {program, host} = makeProgram(
        [
          {
            name: _('/deps.ts'),
            contents: `
              export function Removed(): any { return () => {}; }
              export namespace Entity {
                export class Nested {}
              }
            `,
          },
          {name: _('/test.ts'), contents},
          {name: _('/ctrl.ts'), contents},
        ],
        {
          module: ts.ModuleKind.ES2015,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
      );

      const memberOnly = ts.factory.createPropertyAccessExpression(
        ts.factory.createIdentifier('i1'),
        'Alias',
      );
      const valueRef = ts.factory.createIdentifier('Alias');

      const tracker = new DefaultImportTracker();
      program.emit(undefined, undefined, undefined, undefined, {
        before: [
          removeAllDecoratorsTransformer(tracker),
          addStatementTransformer('/test.ts', memberOnly),
          addStatementTransformer('/ctrl.ts', valueRef),
          tracker.importPreservingTransformer(program.getTypeChecker()),
        ],
      });

      const testContents = host.readFile('/test.js')!;
      expect(testContents).toContain('i1.Alias');
      expect(testContents).not.toContain('./deps');
      expect(testContents).not.toContain('var Alias');

      const ctrlContents = host.readFile('/ctrl.js')!;
      expect(ctrlContents).toContain(`import { Entity } from './deps';`);
      expect(ctrlContents).toContain('var Alias = Entity.Nested;');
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
