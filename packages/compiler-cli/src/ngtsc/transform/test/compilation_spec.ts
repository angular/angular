/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import {ConstantPool, outputAst as o} from '@angular/compiler';

import {ErrorCode, ngErrorCode} from '../../diagnostics';
import {absoluteFrom} from '../../file_system';
import {runInEachFileSystem} from '../../file_system/testing';
import {NOOP_INCREMENTAL_BUILD} from '../../incremental';
import {NOOP_PERF_RECORDER} from '../../perf';
import {
  ClassDeclaration,
  Decorator,
  isNamedClassDeclaration,
  TypeScriptReflectionHost,
} from '../../reflection';
import {getDeclaration, makeProgram} from '../../testing';
import {
  CompilationMode,
  DetectResult,
  DtsTransformRegistry,
  TraitCompiler,
  TraitState,
} from '../../transform';
import {
  AnalysisOutput,
  CompileResult,
  DecoratorHandler,
  HandlerPrecedence,
  ResolveResult,
} from '../src/api';

const fakeSfTypeIdentifier = {
  isShim: () => false,
  isResource: () => false,
};

runInEachFileSystem(() => {
  describe('TraitCompiler', () => {
    let _: typeof absoluteFrom;
    beforeEach(() => (_ = absoluteFrom));

    function setup(
      programContents: string,
      handlers: DecoratorHandler<{} | null, unknown, null, unknown>[],
      compilationMode: CompilationMode,
      makeDtsSourceFile = false,
    ) {
      const filename = makeDtsSourceFile ? 'test.d.ts' : 'test.ts';
      const {program} = makeProgram([
        {
          name: _('/' + filename),
          contents: programContents,
        },
      ]);
      const checker = program.getTypeChecker();
      const reflectionHost = new TypeScriptReflectionHost(checker);
      const compiler = new TraitCompiler(
        handlers,
        reflectionHost,
        NOOP_PERF_RECORDER,
        NOOP_INCREMENTAL_BUILD,
        true,
        compilationMode,
        new DtsTransformRegistry(),
        null,
        fakeSfTypeIdentifier,
        /* emitDeclarationOnly */ false,
        /* emitIntermediateTs */ false,
      );
      const sourceFile = program.getSourceFile(filename)!;

      return {compiler, sourceFile, program, filename: _('/' + filename)};
    }

    it('should not run decoration handlers against declaration files', () => {
      class FakeDecoratorHandler implements DecoratorHandler<{} | null, unknown, null, unknown> {
        name = 'FakeDecoratorHandler';
        precedence = HandlerPrecedence.PRIMARY;

        detect(): undefined {
          throw new Error('detect should not have been called');
        }
        analyze(): AnalysisOutput<unknown> {
          throw new Error('analyze should not have been called');
        }
        symbol(): null {
          throw new Error('symbol should not have been called');
        }
        compileFull(): CompileResult {
          throw new Error('compileFull should not have been called');
        }
        compileLocal(): CompileResult {
          throw new Error('compileLocal should not have been called');
        }
      }
      const contents = `export declare class SomeDirective {}`;
      const {compiler, sourceFile} = setup(
        contents,
        [new FakeDecoratorHandler()],
        CompilationMode.FULL,
        true,
      );

      const analysis = compiler.analyzeSync(sourceFile);

      expect(sourceFile.isDeclarationFile).toBe(true);
      expect(analysis).toBeFalsy();
    });

    describe('compilation mode', () => {
      class LocalDecoratorHandler implements DecoratorHandler<{}, {}, null, unknown> {
        name = 'LocalDecoratorHandler';
        precedence = HandlerPrecedence.PRIMARY;

        detect(
          node: ClassDeclaration,
          decorators: Decorator[] | null,
        ): DetectResult<{}> | undefined {
          if (node.name.text !== 'Local') {
            return undefined;
          }
          return {trigger: node, decorator: null, metadata: {}};
        }

        analyze(): AnalysisOutput<unknown> {
          return {analysis: {}};
        }

        symbol(): null {
          return null;
        }

        compileFull(): CompileResult {
          return {
            name: 'compileFull',
            initializer: o.literal(true),
            statements: [],
            type: o.BOOL_TYPE,
            deferrableImports: null,
          };
        }

        compileLocal(): CompileResult {
          return {
            name: 'compileLocal',
            initializer: o.literal(true),
            statements: [],
            type: o.BOOL_TYPE,
            deferrableImports: null,
          };
        }
      }

      class PartialDecoratorHandler implements DecoratorHandler<{}, {}, null, unknown> {
        name = 'PartialDecoratorHandler';
        precedence = HandlerPrecedence.PRIMARY;

        detect(
          node: ClassDeclaration,
          decorators: Decorator[] | null,
        ): DetectResult<{}> | undefined {
          if (node.name.text !== 'Partial') {
            return undefined;
          }
          return {trigger: node, decorator: null, metadata: {}};
        }

        analyze(): AnalysisOutput<unknown> {
          return {analysis: {}};
        }

        symbol(): null {
          return null;
        }

        compileFull(): CompileResult {
          return {
            name: 'compileFull',
            initializer: o.literal(true),
            statements: [],
            type: o.BOOL_TYPE,
            deferrableImports: null,
          };
        }

        compilePartial(): CompileResult {
          return {
            name: 'compilePartial',
            initializer: o.literal(true),
            statements: [],
            type: o.BOOL_TYPE,
            deferrableImports: null,
          };
        }

        compileLocal(): CompileResult {
          return {
            name: 'compileLocal',
            initializer: o.literal(true),
            statements: [],
            type: o.BOOL_TYPE,
            deferrableImports: null,
          };
        }
      }

      class FullDecoratorHandler implements DecoratorHandler<{}, {}, null, unknown> {
        name = 'FullDecoratorHandler';
        precedence = HandlerPrecedence.PRIMARY;

        detect(
          node: ClassDeclaration,
          decorators: Decorator[] | null,
        ): DetectResult<{}> | undefined {
          if (node.name.text !== 'Full') {
            return undefined;
          }
          return {trigger: node, decorator: null, metadata: {}};
        }

        analyze(): AnalysisOutput<unknown> {
          return {analysis: {}};
        }

        symbol(): null {
          return null;
        }

        compileFull(): CompileResult {
          return {
            name: 'compileFull',
            initializer: o.literal(true),
            statements: [],
            type: o.BOOL_TYPE,
            deferrableImports: null,
          };
        }

        compileLocal(): CompileResult {
          return {
            name: 'compileLocal',
            initializer: o.literal(true),
            statements: [],
            type: o.BOOL_TYPE,
            deferrableImports: null,
          };
        }
      }

      it('should run partial compilation when implemented if compilation mode is partial', () => {
        const contents = `
          export class Full {}
          export class Partial {}
        `;
        const {compiler, sourceFile, program, filename} = setup(
          contents,
          [new PartialDecoratorHandler(), new FullDecoratorHandler()],
          CompilationMode.PARTIAL,
        );

        compiler.analyzeSync(sourceFile);
        compiler.resolve();

        const partialDecl = getDeclaration(program, filename, 'Partial', isNamedClassDeclaration);
        const partialResult = compiler.compile(partialDecl, new ConstantPool())!;
        expect(partialResult.length).toBe(1);
        expect(partialResult[0].name).toBe('compilePartial');

        const fullDecl = getDeclaration(program, filename, 'Full', isNamedClassDeclaration);
        const fullResult = compiler.compile(fullDecl, new ConstantPool())!;
        expect(fullResult.length).toBe(1);
        expect(fullResult[0].name).toBe('compileFull');
      });

      it('should run local compilation when compilation mode is local', () => {
        const contents = `
          export class Full {}
          export class Local {}
        `;
        const {compiler, sourceFile, program, filename} = setup(
          contents,
          [new LocalDecoratorHandler(), new FullDecoratorHandler()],
          CompilationMode.LOCAL,
        );

        compiler.analyzeSync(sourceFile);
        compiler.resolve();

        const localDecl = getDeclaration(program, filename, 'Local', isNamedClassDeclaration);
        const localResult = compiler.compile(localDecl, new ConstantPool())!;
        expect(localResult.length).toBe(1);
        expect(localResult[0].name).toBe('compileLocal');

        const fullDecl = getDeclaration(program, filename, 'Full', isNamedClassDeclaration);
        const fullResult = compiler.compile(fullDecl, new ConstantPool())!;
        expect(fullResult.length).toBe(1);
        expect(fullResult[0].name).toBe('compileLocal');
      });

      it('should run full compilation if compilation mode is full', () => {
        const contents = `
          export class Full {}
          export class Partial {}
          export class Local {}
        `;
        const {compiler, sourceFile, program, filename} = setup(
          contents,
          [new LocalDecoratorHandler(), new PartialDecoratorHandler(), new FullDecoratorHandler()],
          CompilationMode.FULL,
        );

        compiler.analyzeSync(sourceFile);
        compiler.resolve();

        const localDecl = getDeclaration(program, filename, 'Local', isNamedClassDeclaration);
        const localResult = compiler.compile(localDecl, new ConstantPool())!;
        expect(localResult.length).toBe(1);
        expect(localResult[0].name).toBe('compileFull');

        const partialDecl = getDeclaration(program, filename, 'Partial', isNamedClassDeclaration);
        const partialResult = compiler.compile(partialDecl, new ConstantPool())!;
        expect(partialResult.length).toBe(1);
        expect(partialResult[0].name).toBe('compileFull');

        const fullDecl = getDeclaration(program, filename, 'Full', isNamedClassDeclaration);
        const fullResult = compiler.compile(fullDecl, new ConstantPool())!;
        expect(fullResult.length).toBe(1);
        expect(fullResult[0].name).toBe('compileFull');
      });
    });

    describe('local compilation', () => {
      class TestDecoratorHandler implements DecoratorHandler<{}, {}, null, unknown> {
        name = 'TestDecoratorHandler';
        precedence = HandlerPrecedence.PRIMARY;

        detect(
          node: ClassDeclaration,
          decorators: Decorator[] | null,
        ): DetectResult<{}> | undefined {
          if (node.name.text !== 'Test') {
            return undefined;
          }
          return {trigger: node, decorator: null, metadata: {}};
        }

        analyze(): AnalysisOutput<unknown> {
          return {analysis: {}};
        }

        resolve(): ResolveResult<unknown> {
          return {};
        }

        register(): void {}

        updateResources() {}

        symbol(): null {
          return null;
        }

        compileFull(): CompileResult {
          return {
            name: 'compileFull',
            initializer: o.literal(true),
            statements: [],
            type: o.BOOL_TYPE,
            deferrableImports: null,
          };
        }

        compileLocal(): CompileResult {
          return {
            name: 'compileLocal',
            initializer: o.literal(true),
            statements: [],
            type: o.BOOL_TYPE,
            deferrableImports: null,
          };
        }
      }

      it('should invoke `resolve` phase', () => {
        const contents = `
          export class Test {}
        `;
        const handler = new TestDecoratorHandler();
        spyOn(handler, 'resolve').and.callThrough();
        const {compiler, sourceFile} = setup(contents, [handler], CompilationMode.LOCAL);

        compiler.analyzeSync(sourceFile);
        compiler.resolve();

        expect(handler.resolve).toHaveBeenCalled();
      });

      it('should invoke `register` phase', () => {
        const contents = `
          export class Test {}
        `;
        const handler = new TestDecoratorHandler();
        spyOn(handler, 'register');
        const {compiler, sourceFile} = setup(contents, [handler], CompilationMode.LOCAL);

        compiler.analyzeSync(sourceFile);
        compiler.resolve();

        expect(handler.register).toHaveBeenCalled();
      });

      it('should not call updateResources', () => {
        const contents = `
          export class Test {}
        `;
        const handler = new TestDecoratorHandler();
        spyOn(handler, 'updateResources');
        const {compiler, sourceFile, program, filename} = setup(
          contents,
          [handler],
          CompilationMode.LOCAL,
        );
        const decl = getDeclaration(program, filename, 'Test', isNamedClassDeclaration);

        compiler.analyzeSync(sourceFile);
        compiler.resolve();
        compiler.updateResources(decl);

        expect(handler.updateResources).not.toHaveBeenCalled();
      });
    });
    describe('non-exported classes', () => {
      it('should skip non-exported non-standalone components', () => {
        class FakeComponentHandler implements DecoratorHandler<{}, {}, null, unknown> {
          name = 'FakeComponentHandler';
          precedence = HandlerPrecedence.PRIMARY;

          detect(
            node: ClassDeclaration,
            decorators: Decorator[] | null,
          ): DetectResult<{}> | undefined {
            if (node.name.text !== 'Cmp') return undefined;
            return {trigger: node, decorator: null, metadata: {}};
          }

          isStandalone(): boolean {
            return false;
          }

          analyze(node: ClassDeclaration, metadata: {}): AnalysisOutput<{}> {
            return {
              analysis: {
                meta: {
                  isStandalone: false, // Not standalone!
                },
              },
            };
          }

          symbol(): null {
            return null;
          }
          compileFull(): CompileResult {
            throw new Error('Should not be called');
          }
          compileLocal(): CompileResult {
            throw new Error('Should not be called');
          }
        }

        const contents = `
          class Cmp {} // Not exported!
        `;

        const filename = 'test.ts';
        const {program} = makeProgram([{name: absoluteFrom('/' + filename), contents}]);
        const checker = program.getTypeChecker();
        const reflectionHost = new TypeScriptReflectionHost(checker);

        const compiler = new TraitCompiler(
          [new FakeComponentHandler()],
          reflectionHost,
          NOOP_PERF_RECORDER,
          NOOP_INCREMENTAL_BUILD,
          false, // compileNonExportedClasses = false!
          CompilationMode.FULL,
          new DtsTransformRegistry(),
          null,
          fakeSfTypeIdentifier,
          false,
          false,
        );

        const sourceFile = program.getSourceFile(filename)!;

        compiler.analyzeSync(sourceFile);

        const record = compiler.recordFor(
          getDeclaration(program, absoluteFrom('/test.ts'), 'Cmp', isNamedClassDeclaration),
        );
        expect(record).not.toBeNull();
        expect(record!.traits.length).toBe(1);
        expect(record!.traits[0].state).toBe(TraitState.Analyzed);
        expect((record!.traits[0] as {analysis: unknown}).analysis).toBeNull();
      });

      it('should not skip non-exported standalone components', () => {
        class FakeComponentHandler implements DecoratorHandler<{}, {}, null, unknown> {
          name = 'FakeComponentHandler';
          precedence = HandlerPrecedence.PRIMARY;

          detect(
            node: ClassDeclaration,
            decorators: Decorator[] | null,
          ): DetectResult<{}> | undefined {
            if (node.name.text !== 'Cmp') return undefined;
            return {trigger: node, decorator: null, metadata: {}};
          }

          isStandalone(): boolean {
            return true;
          }

          analyze(node: ClassDeclaration, metadata: {}): AnalysisOutput<{}> {
            return {
              analysis: {
                meta: {
                  isStandalone: true, // Standalone!
                },
              },
            };
          }

          symbol(): null {
            return null;
          }
          compileFull(): CompileResult {
            throw new Error('Should not be called');
          }
          compileLocal(): CompileResult {
            throw new Error('Should not be called');
          }
        }

        const contents = `
          class Cmp {} // Not exported!
        `;

        const filename = 'test.ts';
        const {program} = makeProgram([{name: absoluteFrom('/' + filename), contents}]);
        const checker = program.getTypeChecker();
        const reflectionHost = new TypeScriptReflectionHost(checker);

        const compiler = new TraitCompiler(
          [new FakeComponentHandler()],
          reflectionHost,
          NOOP_PERF_RECORDER,
          NOOP_INCREMENTAL_BUILD,
          false, // compileNonExportedClasses = false!
          CompilationMode.FULL,
          new DtsTransformRegistry(),
          null,
          fakeSfTypeIdentifier,
          false,
          false,
        );

        const sourceFile = program.getSourceFile(filename)!;

        compiler.analyzeSync(sourceFile);

        const record = compiler.recordFor(
          getDeclaration(program, absoluteFrom('/test.ts'), 'Cmp', isNamedClassDeclaration),
        );
        expect(record).not.toBeNull();
        expect(record!.traits.length).toBe(1);
        expect(record!.traits[0].state).not.toBe(TraitState.Skipped);
      });
    });

    describe('duplicate decorators', () => {
      class NamedDecoratorHandler implements DecoratorHandler<Decorator, {}, null, unknown> {
        detectCalls = 0;

        constructor(
          readonly name: string,
          readonly decoratorName: string,
          readonly precedence: HandlerPrecedence,
        ) {}

        detect(
          _node: ClassDeclaration,
          decorators: Decorator[] | null,
        ): DetectResult<Decorator> | undefined {
          this.detectCalls++;
          const matches = decorators?.filter((d) => d.name === this.decoratorName) ?? [];
          if (matches.length === 0) {
            return undefined;
          }
          const [first, duplicate] = matches;
          return {
            trigger: first.node,
            decorator: first,
            ...(duplicate !== undefined ? {duplicateDecorator: duplicate} : undefined),
            metadata: first,
          };
        }

        analyze(): AnalysisOutput<{}> {
          return {analysis: {}};
        }

        symbol(): null {
          return null;
        }

        compileFull(): CompileResult {
          return {
            name: 'compileFull',
            initializer: o.literal(true),
            statements: [],
            type: o.BOOL_TYPE,
            deferrableImports: null,
          };
        }

        compileLocal(): CompileResult {
          return {
            name: 'compileLocal',
            initializer: o.literal(true),
            statements: [],
            type: o.BOOL_TYPE,
            deferrableImports: null,
          };
        }
      }

      it('should report DECORATOR_COLLISION without re-invoking detect when the same PRIMARY handler matches twice', () => {
        const contents = `
          declare function Primary(): any;

          @Primary()
          @Primary()
          export class DuplicatePrimary {}
        `;
        const handler = new NamedDecoratorHandler(
          'NamedPrimaryHandler',
          'Primary',
          HandlerPrecedence.PRIMARY,
        );
        const {compiler, sourceFile, program, filename} = setup(
          contents,
          [handler],
          CompilationMode.FULL,
        );

        compiler.analyzeSync(sourceFile);

        const decl = getDeclaration(program, filename, 'DuplicatePrimary', isNamedClassDeclaration);
        const record = compiler.recordFor(decl);
        expect(handler.detectCalls).toBe(1);
        expect(record).not.toBeNull();
        expect(record!.traits.length).toBe(0);
        expect(record!.metaDiagnostics?.map((d) => [d.code, d.messageText])).toEqual([
          [
            ngErrorCode(ErrorCode.DECORATOR_COLLISION),
            'Cannot apply @Primary decorator more than once on the same class',
          ],
        ]);
      });

      it('should report DECORATOR_COLLISION when the same SHARED handler matches twice', () => {
        const contents = `
          declare function Shared(): any;

          @Shared()
          @Shared()
          export class DuplicateShared {}
        `;
        const handler = new NamedDecoratorHandler(
          'NamedSharedHandler',
          'Shared',
          HandlerPrecedence.SHARED,
        );
        const {compiler, sourceFile, program, filename} = setup(
          contents,
          [handler],
          CompilationMode.FULL,
        );

        compiler.analyzeSync(sourceFile);

        const decl = getDeclaration(program, filename, 'DuplicateShared', isNamedClassDeclaration);
        const record = compiler.recordFor(decl);
        expect(handler.detectCalls).toBe(1);
        expect(record).not.toBeNull();
        expect(record!.traits.length).toBe(0);
        expect(record!.metaDiagnostics?.map((d) => [d.code, d.messageText])).toEqual([
          [
            ngErrorCode(ErrorCode.DECORATOR_COLLISION),
            'Cannot apply @Shared decorator more than once on the same class',
          ],
        ]);
      });

      it('should report source-ordered DECORATOR_COLLISION when two distinct PRIMARY handlers match', () => {
        const contents = `
          declare function FirstPrimary(): any;
          declare function SecondPrimary(): any;

          @SecondPrimary()
          @FirstPrimary()
          export class CollidingPrimaries {}
        `;
        const {compiler, sourceFile, program, filename} = setup(
          contents,
          [
            new NamedDecoratorHandler('FirstHandler', 'FirstPrimary', HandlerPrecedence.PRIMARY),
            new NamedDecoratorHandler('SecondHandler', 'SecondPrimary', HandlerPrecedence.PRIMARY),
          ],
          CompilationMode.FULL,
        );

        compiler.analyzeSync(sourceFile);

        const decl = getDeclaration(
          program,
          filename,
          'CollidingPrimaries',
          isNamedClassDeclaration,
        );
        const record = compiler.recordFor(decl);
        expect(record).not.toBeNull();
        expect(record!.traits.length).toBe(0);
        expect(record!.metaDiagnostics?.map((d) => [d.code, d.messageText])).toEqual([
          [
            ngErrorCode(ErrorCode.DECORATOR_COLLISION),
            'Cannot combine @SecondPrimary and @FirstPrimary decorators on the same class',
          ],
        ]);
      });

      it('should ignore duplicate WEAK handler matches when a PRIMARY handler also matches, regardless of handler order', () => {
        const contents = `
          declare function Weak(): any;
          declare function Primary(): any;

          @Weak()
          @Weak()
          @Primary()
          export class WeakDupWithPrimary {}
        `;

        for (const handlers of [
          [
            new NamedDecoratorHandler('WeakHandler', 'Weak', HandlerPrecedence.WEAK),
            new NamedDecoratorHandler('PrimaryHandler', 'Primary', HandlerPrecedence.PRIMARY),
          ],
          [
            new NamedDecoratorHandler('PrimaryHandler', 'Primary', HandlerPrecedence.PRIMARY),
            new NamedDecoratorHandler('WeakHandler', 'Weak', HandlerPrecedence.WEAK),
          ],
        ]) {
          const {compiler, sourceFile, program, filename} = setup(
            contents,
            handlers,
            CompilationMode.FULL,
          );

          compiler.analyzeSync(sourceFile);

          const decl = getDeclaration(
            program,
            filename,
            'WeakDupWithPrimary',
            isNamedClassDeclaration,
          );
          const record = compiler.recordFor(decl);
          expect(record).not.toBeNull();
          expect(record!.metaDiagnostics).toBeNull();
          expect(record!.traits.length).toBe(1);
          expect(record!.traits[0].handler.name).toBe('PrimaryHandler');
        }
      });

      it('should use local decorator names for non-@angular/core imports in collision messages', () => {
        const {program} = makeProgram([
          {
            name: _('/internal.ts'),
            contents: `export function InternalDir(): any { return () => {}; }`,
          },
          {
            name: _('/test.ts'),
            contents: `
              import {InternalDir as Directive} from './internal';

              @Directive()
              @Directive()
              export class CoreDup {}
            `,
          },
        ]);
        const reflectionHost = new TypeScriptReflectionHost(program.getTypeChecker());
        const compiler = new TraitCompiler(
          [new NamedDecoratorHandler('DirectiveHandler', 'Directive', HandlerPrecedence.PRIMARY)],
          reflectionHost,
          NOOP_PERF_RECORDER,
          NOOP_INCREMENTAL_BUILD,
          true,
          CompilationMode.FULL,
          new DtsTransformRegistry(),
          null,
          fakeSfTypeIdentifier,
          /* emitDeclarationOnly */ false,
          /* emitIntermediateTs */ false,
        );
        const sourceFile = program.getSourceFile('test.ts')!;
        compiler.analyzeSync(sourceFile);

        const decl = getDeclaration(program, _('/test.ts'), 'CoreDup', isNamedClassDeclaration);
        const record = compiler.recordFor(decl);
        expect(record).not.toBeNull();
        expect(record!.metaDiagnostics?.map((d) => [d.code, d.messageText])).toEqual([
          [
            ngErrorCode(ErrorCode.DECORATOR_COLLISION),
            'Cannot apply @Directive decorator more than once on the same class',
          ],
        ]);
      });

      it('should not report a collision when a PRIMARY decorator is combined with an unrelated decorator', () => {
        const contents = `
          declare function Primary(): any;
          declare function Other(): any;

          @Other()
          @Primary()
          export class SinglePrimary {}
        `;
        const handler = new NamedDecoratorHandler(
          'NamedPrimaryHandler',
          'Primary',
          HandlerPrecedence.PRIMARY,
        );
        const {compiler, sourceFile, program, filename} = setup(
          contents,
          [handler],
          CompilationMode.FULL,
        );

        compiler.analyzeSync(sourceFile);

        const decl = getDeclaration(program, filename, 'SinglePrimary', isNamedClassDeclaration);
        const record = compiler.recordFor(decl);
        expect(handler.detectCalls).toBe(1);
        expect(record).not.toBeNull();
        expect(record!.metaDiagnostics).toBeNull();
        expect(record!.traits.length).toBe(1);
        expect(record!.traits[0].state).toBe(TraitState.Analyzed);
      });
    });
  });
});
