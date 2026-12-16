/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  ConstantPool,
  CssSelector,
  DeclareComponentTemplateInfo,
  TmplAstDeferredBlock as DeferredBlock,
  FactoryTarget,
  OutOfBandDiagnosticCategory,
  ParseLocation,
  ParseSourceFile,
  ParseSourceSpan,
  ParseTemplateOptions,
  R3ClassDebugInfo,
  R3ClassMetadataCtorParameter,
  R3CompiledExpression,
  R3ComponentDeferMetadata,
  R3ComponentMetadata,
  R3DependencyMetadata,
  R3DirectiveMetadata,
  R3FactoryMetadata,
  R3Identifiers,
  R3InjectableMetadata,
  R3NgModuleMetadata,
  R3ServiceMetadata,
  R3TargetBinder,
  R3TemplateDependency,
  R3TemplateDependencyKind,
  R3TemplateDependencyMetadata,
  SchemaMetadata,
  SelectorMatcher,
  ViewEncapsulation,
  compileClassDebugInfo,
  compileComponentClassMetadata,
  compileComponentDeclareClassMetadata,
  compileComponentFromMetadata,
  compileCtorParameters,
  compileDeclareComponentFromMetadata,
  compileDeclareDirectiveFromMetadata,
  compileDeclareFactoryFunction,
  compileDeclareInjectableFromMetadata,
  compileDeclareInjectorFromMetadata,
  compileDeclareNgModuleFromMetadata,
  compileDeclarePipeFromMetadata,
  compileDeclareServiceFromMetadata,
  compileDeferResolverFunction,
  compileDirectiveFromMetadata,
  compileFactoryFunction,
  compileHmrInitializer,
  compileInjectable,
  compileInjector,
  compileNgModule,
  compilePipeFromMetadata,
  compileService,
  makeBindingParser,
  outputAst as o,
  type BindingParser,
  type R3DeferPerBlockDependency,
  type R3DeferPerComponentDependency,
} from '@angular/compiler';
import {ErrorCode} from './error_code.js';
import MagicString, {type SourceMap} from 'magic-string';
import * as path from 'path';
import {hasAnimations} from './animations.js';
import {
  buildDeps,
  buildHostDirectives,
  buildHostMetadata,
  buildInputsMap,
  buildOutputsMap,
  buildPipeRegistry,
  buildQueriesMap,
  createDirectiveMeta,
  createDummySourceSpan,
  createEmptySourceSpan,
  createForeignComponentMatcher,
  getOrParseComponentTemplate,
  isDeclarationFilePath,
  isLocalDeclaration,
  makeClassKey,
  metadataToDeclaration,
  refName,
  refToExpression,
  refToTypeExpression,
  rootBindingName,
  stripIife,
  usesDirectInlineTemplate,
  type MinimalDirectiveMeta,
} from './compiler-utils.js';
import type {CompilationMode} from './compiler_options.js';
import {resolveNgContentSelectors, type DependencyTemplateContext} from './dependency_templates.js';
import {HOST_ERROR_CODE} from './diagnostic.js';
import {
  ChunkContext,
  FileAnalysis,
  ParsedComponentTemplate,
  getOrCreateFileAnalysis,
} from './file_analysis.js';
import {analyzeForeignComponentFeatures} from './foreign_component.js';
import {extractHmrMetadata, getHmrUpdateDeclaration} from './hmr.js';
import type {IAnalyzer} from './hybrid_compiler.js';
import {ExpressionPrinter, RawSource} from './output_ast_printer.js';
import {
  generateUnprocessedSourceMap,
  OutputSourceMapBuilder,
  type OutputSourceMapOptions,
} from './output_source_map.js';
import {Counter, SpanKind, type Tracer} from './perf.js';
import {
  combineTcbContent,
  generateTcbCode,
  prepareTcbTargets,
  type NgpTypeCheckingConfig,
  type TcbResult,
  type TcbTargetInput,
} from './tcb.js';
import {lineNumberAtOffset, offsetToPosition} from './tcb_util.js';
import type * as nga from './types.js';

/** Context describing a stylesheet passed to {@link TransformStylesheet}. */
export type StylesheetTransformContext =
  | {
      /** Entry from `@Component({ styles: [...] })`. */
      readonly origin: 'component';
      /** Component file path or module ID. */
      readonly containingFile: string;
      /** Owning `@Component` class name. */
      readonly className: string;
      /** 0-based index within the component's `styles` array. */
      readonly index: number;
    }
  | {
      /** `<style>` element inside the component's template. */
      readonly origin: 'template';
      /** External template path or ID, or the component file when the template is inline. */
      readonly containingFile: string;
      /** Owning `@Component` class name. */
      readonly className: string;
      /** 0-based index within the template's `<style>` blocks. */
      readonly index: number;
    }
  | {
      /** Stylesheet from `styleUrl`, `styleUrls`, or a template `<link rel="stylesheet">`. */
      readonly origin: 'external';
      /** Resolved stylesheet path or opaque resource ID. */
      readonly id: string;
      /** Whether `id` is a file system path (`'path'`) or a host-defined virtual ID (`'virtual'`). */
      readonly idKind: nga.IdKind;
      /** File that declared the reference (component file for `styleUrl`, template for `<link>`). */
      readonly containingFile: string;
      /** Owning `@Component` class name. */
      readonly className: string;
    };

/** Transformed stylesheet output returned by {@link TransformStylesheet}. */
export interface StylesheetTransformResult {
  readonly code: string;
  /** Optional transitive dependency paths (e.g. Sass `@use` partials) for cache invalidation. */
  readonly dependencies?: readonly string[];
}

/**
 * Transforms a component stylesheet before Angular encapsulates and emits it.
 *
 * Returning `null` leaves `code` unchanged. To suppress a stylesheet (for example after reporting
 * a preprocessor error out of band), return `{code: ''}`.
 */
export type TransformStylesheet = (
  code: string,
  context: StylesheetTransformContext,
) => StylesheetTransformResult | null | Promise<StylesheetTransformResult | null>;

interface HybridParseTemplateOptions extends ParseTemplateOptions {
  linkerJitMode?: boolean;
}

interface HybridCompilerContext {
  analyzer: IAnalyzer;
  tcbConfig: NgpTypeCheckingConfig;
  optimize: boolean;
  compilationMode: CompilationMode;
  fileCache: Map<string, FileAnalysis>;
  templateParseOptions?: Partial<HybridParseTemplateOptions>;
  legacyOptionalChaining: boolean;
  isClosureCompilerEnabled: boolean;
  emitDeclarationOnly?: boolean;
  externalRuntimeStyles?: boolean;
  onlyExplicitDeferDependencyImports?: boolean;
  enableTemplateSourceLocations?: boolean;
  onlyPublishPublicTypingsForNgModules?: boolean;
  forbidOrphanComponents?: boolean;
  supportJitMode?: boolean;
  supportTestBed?: boolean;
  i18nUseExternalIds?: boolean;
  remoteScopedClasses?: Set<string>;
  cyclicClasses?: Set<string>;
  metadataMap?: Map<string, nga.AnalysisResult>;
  /** Keyed `filePath#ClassName`; see `ChunkContext.eagerlyUsedDeclarations`. */
  eagerlyUsedDeclarations?: Map<string, nga.DeclarationMetadata[]>;
  rootDir?: string;
  complianceMode?: boolean;
  workspaceName?: string;
  rootDirs?: string[];
  enableHmr?: boolean;
  hmrUpdateTarget?: string;
  transformStylesheet?: TransformStylesheet;
  tracer: Tracer;
}

// These are const enums, so they're not available at runtime - use literal values
const ForwardRefHandling = {None: 0, Wrapped: 1, Unwrapped: 2} as const;
const DeclarationListEmitMode = {
  Direct: 0,
  Closure: 1,
  ClosureResolved: 2,
  RuntimeResolved: 3,
} as const;
const DeferBlockDepsEmitMode = {PerBlock: 0, PerComponent: 1} as const;
const R3NgModuleMetadataKind = {Global: 0, Local: 1, Isolated: 2} as const;
const R3SelectorScopeMode = {Inline: 0, SideEffect: 1, Omit: 2} as const;

export interface ProcessedFile {
  /**
   * Edited view of the source file. Do not mutate in place: `HybridCompiler` caches and reuses
   * `ProcessedFile` instances across incremental builds.
   */
  magicString: MagicString;
  /**
   * Generates the source map of `magicString.toString()`. Unlike `magicString.generateMap()`,
   * it also maps the compiled definitions back to the template and class they came from.
   *
   * This maps the `.ng.ts` output to its inputs only; whatever compiles that output further
   * (TypeScript, a bundler) has to chain its own map through this one to reach the original
   * sources. TODO(ngp): `composeEmittedSourceMap` in `ngtsc/testing/src/ngp_test_driver.ts` does
   * that for the test harness and should move here once a build integration needs it.
   */
  generateSourceMap(options?: OutputSourceMapOptions): SourceMap;
  tcb?: TcbResult | null;
  diagnostics?: nga.NgDiagnostic[];
  hmrUpdateModule?: string | null;
  referencedStyleFiles?: string[];
  referencedVirtualStyleFiles?: string[];
  /** Additional stylesheet dependency paths reported by `transformStylesheet`. */
  stylesheetDependencies?: string[];
  /**
   * Decorator `styleUrls` and external templates whose stylesheets were passed to
   * `transformStylesheet`, as resolved by the analyzer.
   */
  transformedStyleResources?: string[];
  /** Whether at least one stylesheet in this file was passed to `transformStylesheet`. */
  hasTransformedStyles?: boolean;
  /** Whether any template `<link rel="stylesheet">` failed to resolve or load. */
  hasUnresolvedStyleLinks?: boolean;
}

/** The result for a file with nothing to compile, whose output is its original text. */
function unprocessedFile(s: MagicString, filePath: string): ProcessedFile {
  return {
    magicString: s,
    generateSourceMap: (options) => generateUnprocessedSourceMap(s, filePath, options),
  };
}

export async function buildTcbTargets(
  filePath: string,
  content: string,
  classes: nga.ClassMetadata[],
  templatesByClass: Map<string, ParsedComponentTemplate>,
  options: Partial<ParseTemplateOptions> = {},
  tcbConfig: NgpTypeCheckingConfig,
  dependencies: DependencyTemplateContext,
  tracer: Tracer,
): Promise<TcbTargetInput[]> {
  const tcbTargets: TcbTargetInput[] = [];
  const eligibleComponents = classes.filter(
    (cls) =>
      Boolean(cls.className) &&
      cls.component !== undefined &&
      !cls.component.isJit &&
      (!cls.component.isPoisoned || Boolean(tcbConfig.usePoisonedData)),
  );
  const declarationsByClass =
    eligibleComponents.length > 0
      ? await resolveNgContentSelectors({
          filePath,
          content,
          classes,
          components: eligibleComponents,
          templatesByClass,
          templateParseOptions: options,
          tracer,
          ...dependencies,
        })
      : undefined;

  for (const cls of classes) {
    const {className, component, directive, hostBindings, hostListeners} = cls;
    if (!className) {
      continue;
    }

    if (component) {
      const declarations = declarationsByClass?.get(cls);
      if (declarations === undefined) {
        continue;
      }

      // 1. Parse template (or reuse if already parsed in processFile)
      const parsed = getOrParseComponentTemplate(
        templatesByClass,
        cls,
        component,
        filePath,
        content,
        options,
        tracer,
      );

      const parsedSchemas: SchemaMetadata[] = [];
      if (component.schemas) {
        for (const schema of component.schemas) {
          if (schema === 'CUSTOM_ELEMENTS_SCHEMA') {
            parsedSchemas.push({name: 'custom-elements'});
          } else if (schema === 'NO_ERRORS_SCHEMA') {
            parsedSchemas.push({name: 'no-errors-schema'});
          }
        }
      }

      // 9. Collect component for TCB generation (optimize mode only)
      tcbTargets.push({
        // TODO(cleanup): access fields mirrored from `classMeta` directly instead of duplicating them on `TcbTargetInput`.
        classMeta: cls,
        className,
        template: component.template || '',
        templateNodes: parsed.diagNodes,
        declarations,
        ownDeclaration: metadataToDeclaration(
          component,
          cls,
          'component',
          parsed.ngContentSelectors,
        ),
        hostProperties:
          tcbConfig.typeCheckHostBindings === false ? [] : (component.hostProperties ?? []),
        hostBindings: tcbConfig.typeCheckHostBindings === false ? [] : (hostBindings ?? []),
        hostListeners: tcbConfig.typeCheckHostBindings === false ? [] : (hostListeners ?? []),
        isStandalone: component.standalone,
        preserveWhitespaces: parsed.preserveWhitespaces,
        schemas: parsedSchemas,
        typeParameters: cls.typeParameters ?? null,
        pipeRegistry: buildPipeRegistry(component.resolvedDeclarations ?? []),
        foreignImports: component.foreignImports ?? null,
      });
    } else if (directive) {
      if (directive.isJit || (directive.isPoisoned && !tcbConfig.usePoisonedData)) continue;
      if (tcbConfig.typeCheckHostBindings === false) continue;
      const {hostProperties, standalone} = directive;
      const hasHostBindings =
        hostProperties.length > 0 || hostBindings.length > 0 || hostListeners.length > 0;

      if (hasHostBindings) {
        tcbTargets.push({
          classMeta: cls,
          className,
          template: '',
          templateNodes: [],
          declarations: [],
          ownDeclaration: metadataToDeclaration(directive, cls, 'directive', null),
          hostProperties,
          hostBindings: hostBindings ?? [],
          hostListeners: hostListeners ?? [],
          isStandalone: standalone,
          schemas: [],
          typeParameters: cls.typeParameters ?? null,
          pipeRegistry: null,
        });
      }
    }
  }

  return tcbTargets;
}

function mapDeps(
  deps: nga.DependencyMetadata[],
  content: MagicString | string,
  guards: nga.SpanMetadata[] = [],
): R3DependencyMetadata[] {
  return deps.map((dep): R3DependencyMetadata => {
    let token: o.Expression | null = null;
    if (dep.tokenSpan) {
      token = rawSlice(content, dep.tokenSpan, guards);
    }
    return {
      token,
      attributeNameType: null,
      host: dep.host,
      optional: dep.optional,
      self: dep.self,
      skipSelf: dep.skipSelf,
    };
  });
}

export async function processFile(
  rawCtx: HybridCompilerContext,
  filePath: string,
  content: string,
  metadata?: nga.AnalysisResult,
  chunkContext?: ChunkContext,
  fileId = 0,
): Promise<ProcessedFile> {
  const result = metadata || (await rawCtx.analyzer.getMetadataForFile(filePath));
  if (!result) {
    return unprocessedFile(new MagicString(content), filePath);
  }
  const {parsedTemplates: templatesByClass} = getOrCreateFileAnalysis(rawCtx.fileCache, filePath);
  const parsedByClass = new Map<nga.ClassMetadata, ParsedComponentTemplate>();
  const resourceMap = new Map<string, nga.ResolvedResource | null>();
  const pendingStyleUrls = new Set<string>();
  for (const classMeta of result.classes) {
    if (!classMeta.component || !classMeta.className) continue;
    const parsed = getOrParseComponentTemplate(
      templatesByClass,
      classMeta,
      classMeta.component,
      filePath,
      content,
      rawCtx.templateParseOptions,
      rawCtx.tracer,
    );
    parsedByClass.set(classMeta, parsed);
    for (const styleUrl of parsed.styleUrls) {
      pendingStyleUrls.add(styleUrl);
    }
  }
  if (pendingStyleUrls.size > 0) {
    const styleUrls = [...pendingStyleUrls];
    const resolved = await Promise.all(
      styleUrls.map((styleUrl) => rawCtx.analyzer.readResource(filePath, styleUrl)),
    );
    for (let i = 0; i < styleUrls.length; i++) {
      resourceMap.set(styleUrls[i], resolved[i]);
    }
  }
  const ctx: ProcessFileContext = {
    ...rawCtx,
    remoteScopedClasses:
      chunkContext?.remoteScopedClasses || rawCtx.remoteScopedClasses || new Set(),
    cyclicClasses: chunkContext?.cyclicClasses || rawCtx.cyclicClasses || new Set(),
    metadataMap: chunkContext?.metadataMap || rawCtx.metadataMap || new Map(),
    eagerlyUsedDeclarations: chunkContext?.eagerlyUsedDeclarations || new Map(),
  };
  const {
    byClass: transformedStylesByClass,
    dependencies: stylesheetDependencies,
    resources: transformedStyleResources,
  } = ctx.transformStylesheet
    ? await transformFileStyles(
        ctx.transformStylesheet,
        ctx,
        filePath,
        result.classes,
        parsedByClass,
        resourceMap,
      )
    : {byClass: undefined, dependencies: [], resources: []};
  const s = new MagicString(content);
  const fileDiagnostics: nga.NgDiagnostic[] = [
    ...(chunkContext?.cycleDiagnostics?.get(filePath) ?? []),
  ];
  const referencedStyleFiles: string[] = [];
  const referencedVirtualStyleFiles: string[] = [];

  const {classes, imports: importDeclarations} = result;

  // Inside `@angular/core` itself, generated imports of `@angular/core` go to `r3_symbols.ts`.
  const printer = new ExpressionPrinter(filePath, {
    r3SymbolsSpecifier: result.r3SymbolsSpecifier,
    namespaceAliasConflicts: new Set(result.namespaceAliasConflicts),
    format: result.format,
  });
  // Compiled text goes through `out` rather than `s` directly, so its source mappings survive.
  // Virtual IDs are opaque, so the source map must not rewrite them as paths.
  const virtualSources = new Set<string>();
  if (result.idKind === 'virtual') {
    virtualSources.add(filePath);
  }
  for (const {component} of classes) {
    if (component?.templateUrl?.idKind === 'virtual') {
      virtualSources.add(component.templateUrl.resolvedPath);
    }
  }
  const out = new OutputSourceMapBuilder(s, printer, filePath, content, virtualSources);
  const generateSourceMap = (options?: OutputSourceMapOptions) => out.generateMap(options);

  if (!ctx.emitDeclarationOnly) {
    insertSignalDebugNames(s, result.signalDebugNames, printer.emitTypes);
  }

  // Shared pool for all components and directives in the file.
  // This mirrors Angular's behavior:
  const sharedPool = new ConstantPool(ctx.isClosureCompilerEnabled);

  // Local bindings each component in this file reaches only from inside a `@defer` block, and
  // those any component still needs eagerly. Accumulated across every class and reconciled once
  // the loop ends — see `removeDeferredImports`.
  const deferredOnlyNames = new Set<string>();
  const eagerlyBoundNames = new Set<string>();
  // The subset of `eagerlyBoundNames` that the *source* references eagerly, as opposed to names
  // this compiler merely decided to emit as an eager dependency.
  const eagerlyReferencedNames = new Set<string>();
  // Locals a component names in `imports: [...]` without deferring them itself, so its emitted
  // dependencies still reference them and the static import has to survive.
  //
  // Kept apart from `eagerlyBoundNames` and folded in only after the loop: it is a fact about
  // the *file*, and letting one class's entry steer a later class's per-component decisions
  // would make the output depend on declaration order.
  const eagerDependencyNames = new Set<string>();
  // Which declaration introduced each local binding. Deferrability is a property of the whole
  // `import` statement, so a symbol can only be deferred once its co-bindings are accounted for.
  const importsByBinding = new Map<string, nga.ImportDeclarationMetadata>();
  for (const decl of importDeclarations) {
    for (const binding of decl.bindings) {
      importsByBinding.set(binding.local, decl);
    }
  }

  // All local bindings explicitly listed in `@Component.deferredImports` across standalone
  // components in this file. Computed before the per-class loop so co-bindings on a shared
  // `import` statement (e.g. `import {DeferredCmpA, DeferredCmpB} from './deps'` where sibling
  // components defer different bindings) are recognized as deferrable regardless of class order.
  const fileExplicitlyDeferredNames = new Set<string>();
  for (const cm of classes) {
    const comp = cm.component;
    if (!comp?.standalone) continue;
    const byBlock = Object.values(comp.deferredImportsByBlock ?? {}).flat();
    for (const ref of [...(comp.deferredImports ?? []), ...byBlock]) {
      if (ref.localAlias !== undefined) {
        fileExplicitlyDeferredNames.add(ref.localAlias);
      }
    }
  }

  const file: FileCompilation = {
    ctx,
    filePath,
    content,
    readResource: resourceMap,
    transformedStylesByClass,
    s,
    result,
    printer,
    out,
    templatesByClass,
    sharedPool,
    importsByBinding,
    fileExplicitlyDeferredNames,
    fileDiagnostics,
    referencedStyleFiles,
    referencedVirtualStyleFiles,
    hasUnresolvedStyleLinks: false,
    compiledClasses: [],
    deferredOnlyNames,
    eagerlyBoundNames,
    eagerlyReferencedNames,
    eagerDependencyNames,
    pipelineError: undefined,
  };
  const hmrUpdateModule = ctx.tracer.slice(SpanKind.Compile, () => compileClasses(file), fileId);
  if (hmrUpdateModule !== undefined) {
    return {magicString: s, generateSourceMap, hmrUpdateModule};
  }

  // The target was not a component (or has no HMR metadata); nothing to update.
  if (ctx.hmrUpdateTarget !== undefined) {
    return {magicString: s, generateSourceMap, hmrUpdateModule: null};
  }

  ctx.tracer.slice(SpanKind.SerializeOutput, () => serializeOutput(file), fileId);
  const returnTcb =
    ctx.optimize && !ctx.emitDeclarationOnly ? await generateTcb(file, fileId) : undefined;

  if (file.pipelineError !== undefined && !fileDiagnostics.some((d) => d.category === 1)) {
    throw file.pipelineError;
  }

  return {
    magicString: s,
    generateSourceMap,
    tcb: returnTcb,
    diagnostics: fileDiagnostics,
    hmrUpdateModule,
    referencedStyleFiles: referencedStyleFiles.length > 0 ? referencedStyleFiles : undefined,
    referencedVirtualStyleFiles:
      referencedVirtualStyleFiles.length > 0 ? referencedVirtualStyleFiles : undefined,
    stylesheetDependencies: stylesheetDependencies.length > 0 ? stylesheetDependencies : undefined,
    transformedStyleResources:
      transformedStyleResources.length > 0 ? transformedStyleResources : undefined,
    hasTransformedStyles:
      transformedStylesByClass && transformedStylesByClass.size > 0 ? true : undefined,
    hasUnresolvedStyleLinks: file.hasUnresolvedStyleLinks || undefined,
  };
}

interface TransformedComponentStyles {
  fromUrls?: string[];
  fromTemplateLinks?: Map<number, string>;
  fromComponent?: string[];
  fromTemplate?: string[];
}

/** Names the stylesheet `context` describes, for error messages. */
function describeStylesheet(context: StylesheetTransformContext): string {
  switch (context.origin) {
    case 'external':
      return `stylesheet '${context.id}'`;
    case 'component':
      return `@Component.styles[${context.index}]`;
    case 'template':
      return `template <style> block ${context.index} in '${context.containingFile}'`;
  }
}

async function transformFileStyles(
  transformStylesheet: TransformStylesheet,
  ctx: ProcessFileContext,
  filePath: string,
  classes: readonly nga.ClassMetadata[],
  parsedByClass: ReadonlyMap<nga.ClassMetadata, ParsedComponentTemplate>,
  resourceMap: ReadonlyMap<string, nga.ResolvedResource | null>,
): Promise<{
  byClass: Map<nga.ClassMetadata, TransformedComponentStyles>;
  dependencies: string[];
  resources: string[];
}> {
  const byClass = new Map<nga.ClassMetadata, TransformedComponentStyles>();
  const dependencies = new Set<string>();
  // Decorator `styleUrls` and external templates whose stylesheets were passed to the transform.
  // Template `<link>` stylesheets are already reported through `referencedStyleFiles`.
  const resources = new Set<string>();
  const externalRuntimeStyles = !!ctx.externalRuntimeStyles;
  const tasks: Array<Promise<void>> = [];

  const run = async (
    code: string,
    context: StylesheetTransformContext,
    assign: (transformed: string) => void,
  ): Promise<void> => {
    let transformed: StylesheetTransformResult | null;
    try {
      transformed = await transformStylesheet(code, context);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      throw new Error(
        `Failed to transform ${describeStylesheet(context)} for '${context.className}': ${reason}`,
        {cause: e},
      );
    }
    if (transformed === null) {
      return;
    }
    if (transformed.dependencies) {
      for (const dep of transformed.dependencies) {
        dependencies.add(dep);
      }
    }
    assign(transformed.code);
  };

  for (const classMeta of classes) {
    const {className, component, directive, ngModule} = classMeta;
    if (!component || !className) {
      continue;
    }
    if (ctx.hmrUpdateTarget !== undefined && className !== ctx.hmrUpdateTarget) {
      continue;
    }
    if (component.isJit || directive?.isJit || ngModule?.isJit) {
      continue;
    }
    if (ctx.cyclicClasses.has(`${filePath}#${className}`)) {
      continue;
    }
    const parsed = parsedByClass.get(classMeta);
    if (!parsed || (parsed.errors && parsed.errors.length > 0)) {
      continue;
    }

    const templateContainingFile = component.templateUrl?.resolvedPath || filePath;
    const entry: TransformedComponentStyles = {};
    let hasEntry = false;

    if (!externalRuntimeStyles && component.stylesFromUrls?.length) {
      // `stylesFromUrls` holds the content of each loaded `styleUrls` entry, in order. Should the
      // two ever disagree, fail rather than emit stylesheets that skipped the transform.
      const loadedStyleUrls = (component.styleUrls ?? []).filter((u) => !u.isMissing);
      if (loadedStyleUrls.length !== component.stylesFromUrls.length) {
        tasks.push(
          Promise.reject(
            new Error(
              `Cannot transform the styleUrls of '${className}': ${loadedStyleUrls.length} ` +
                `loaded styleUrls do not match ${component.stylesFromUrls.length} loaded stylesheets.`,
            ),
          ),
        );
        break;
      }
      const fromUrls = [...component.stylesFromUrls];
      for (let i = 0; i < component.stylesFromUrls.length; i++) {
        const urlMeta = loadedStyleUrls[i];
        hasEntry = true;
        resources.add(urlMeta.resolvedPath);
        tasks.push(
          run(
            component.stylesFromUrls[i],
            {
              origin: 'external',
              id: urlMeta.resolvedPath,
              idKind: urlMeta.idKind ?? 'path',
              containingFile: filePath,
              className,
            },
            (code) => {
              fromUrls[i] = code;
            },
          ),
        );
      }
      entry.fromUrls = fromUrls;
    }

    if (!externalRuntimeStyles && parsed.styleUrls.length > 0) {
      const fromTemplateLinks = new Map<number, string>();
      let hasLinkTasks = false;
      for (let i = 0; i < parsed.styleUrls.length; i++) {
        const resource = resourceMap.get(parsed.styleUrls[i]) ?? null;
        if (resource?.error !== undefined || resource?.content == null) {
          continue;
        }
        hasLinkTasks = true;
        hasEntry = true;
        tasks.push(
          run(
            resource.content,
            {
              origin: 'external',
              id: resource.resolvedPath,
              idKind: resource.idKind ?? 'path',
              containingFile: templateContainingFile,
              className,
            },
            (code) => {
              fromTemplateLinks.set(i, code);
            },
          ),
        );
      }
      if (hasLinkTasks) {
        if (component.templateUrl?.resolvedPath) {
          resources.add(component.templateUrl.resolvedPath);
        }
        entry.fromTemplateLinks = fromTemplateLinks;
      }
    }

    if (component.styles?.length) {
      const fromComponent = [...component.styles];
      for (let i = 0; i < component.styles.length; i++) {
        hasEntry = true;
        tasks.push(
          run(
            component.styles[i],
            {
              origin: 'component',
              containingFile: filePath,
              className,
              index: i,
            },
            (code) => {
              fromComponent[i] = code;
            },
          ),
        );
      }
      entry.fromComponent = fromComponent;
    }

    if (parsed.styles.length > 0) {
      if (component.templateUrl?.resolvedPath) {
        resources.add(component.templateUrl.resolvedPath);
      }
      const fromTemplate = [...parsed.styles];
      for (let i = 0; i < parsed.styles.length; i++) {
        hasEntry = true;
        tasks.push(
          run(
            parsed.styles[i],
            {
              origin: 'template',
              containingFile: templateContainingFile,
              className,
              index: i,
            },
            (code) => {
              fromTemplate[i] = code;
            },
          ),
        );
      }
      entry.fromTemplate = fromTemplate;
    }

    if (hasEntry) {
      byClass.set(classMeta, entry);
    }
  }

  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
  return {byClass, dependencies: Array.from(dependencies), resources: Array.from(resources)};
}

type ProcessFileContext = HybridCompilerContext & {
  remoteScopedClasses: Set<string>;
  cyclicClasses: Set<string>;
  metadataMap: Map<string, nga.AnalysisResult>;
  eagerlyUsedDeclarations: Map<string, nga.DeclarationMetadata[]>;
};

/** The state of one `processFile` call that its passes below share. */
interface FileCompilation {
  ctx: ProcessFileContext;
  filePath: string;
  content: string;
  readResource: ReadonlyMap<string, nga.ResolvedResource | null>;
  transformedStylesByClass?: ReadonlyMap<nga.ClassMetadata, TransformedComponentStyles>;
  s: MagicString;
  result: nga.AnalysisResult;
  printer: ExpressionPrinter;
  out: OutputSourceMapBuilder;
  templatesByClass: Map<string, ParsedComponentTemplate>;
  sharedPool: ConstantPool;
  importsByBinding: Map<string, nga.ImportDeclarationMetadata>;
  fileExplicitlyDeferredNames: Set<string>;
  fileDiagnostics: nga.NgDiagnostic[];
  referencedStyleFiles: string[];
  referencedVirtualStyleFiles: string[];
  hasUnresolvedStyleLinks: boolean;
  /**
   * First pass: all classes in the file compiled into AST representations, so `sharedPool`
   * (`ConstantPool`) finalizes all `FixupExpression`s (e.g., shared styles across multiple
   * components in the same file) before the second pass prints and appends them.
   */
  compiledClasses: CompiledClass[];
  deferredOnlyNames: Set<string>;
  eagerlyBoundNames: Set<string>;
  eagerlyReferencedNames: Set<string>;
  eagerDependencyNames: Set<string>;
  /**
   * The first error the template pipeline threw for a component in this file. ngtsc only runs
   * the pipeline at emit time, and `performCompilation` never emits a program that has error
   * diagnostics, so a template the type checker already rejects never reaches the pipeline
   * there. ngp compiles and type-checks in one pass, so a pipeline throw is held back until the
   * type-check block has produced its diagnostics and only surfaces if the file is otherwise
   * error-free (where ngtsc would have reached emit and thrown too).
   */
  pipelineError: unknown;
}

/**
 * The `Compile` pass: compiles each class into `file.compiledClasses`. Returns the HMR update
 * module as soon as `ctx.hmrUpdateTarget` is compiled, and `undefined` otherwise.
 */
function compileClasses(file: FileCompilation): string | null | undefined {
  const {
    ctx,
    filePath,
    content,
    readResource,
    transformedStylesByClass,
    s,
    result,
    printer,
    out,
    templatesByClass,
    sharedPool,
    importsByBinding,
    fileExplicitlyDeferredNames,
    fileDiagnostics,
    referencedStyleFiles,
    referencedVirtualStyleFiles,
    compiledClasses,
    deferredOnlyNames,
    eagerlyBoundNames,
    eagerlyReferencedNames,
    eagerDependencyNames,
  } = file;
  const {classes} = result;
  for (const classMeta of classes) {
    if (ctx.hmrUpdateTarget !== undefined && classMeta.className !== ctx.hmrUpdateTarget) {
      continue;
    }
    const {
      span,
      className,
      constructorParams,
      injectable,
      service,
      component,
      directive,
      pipe,
      hostBindings,
      hostListeners,
      ngModule,
    } = classMeta;

    // Pre-derived by `prepare_members` in ng-analyze/src/analyzer/class_data.rs: model()
    // expansion, coercion marking, and query ordering.
    const {inputs, outputs, queries, viewQueries} = classMeta;

    const isJit = Boolean(component?.isJit || directive?.isJit || ngModule?.isJit);
    if (!isJit || !ctx.emitDeclarationOnly) {
      for (const span of classMeta.removalSpans) {
        s.remove(span.start, span.end);
      }
    }

    // Stripping the decorators stops tsickle from tagging statics `@nocollapse`; add it back.
    if (ctx.isClosureCompilerEnabled && !isJit) {
      for (const insertion of classMeta.nocollapseInsertions) {
        s.appendLeft(insertion.position, insertion.text);
      }
    }

    if (!className) continue;

    if (isJit) {
      if (!ctx.emitDeclarationOnly) {
        // TODO: this was added to avoid invalidating the import graph since we're almost
        // always guaranteed to need a core import. Figure out if we still need it.
        printer.getOrCreateNamespace('@angular/core');
        if (constructorParams) {
          for (const param of constructorParams) {
            const hasNgDecorators = param.decorators.some((d) => d.isAngular);
            if ((param.hasType || hasNgDecorators) && !param.isTypeOnly && param.typeName != null) {
              eagerlyBoundNames.add(rootBindingName(param.typeName));
            }
          }
          const ctorExpr = buildJitCtorParametersExpr(constructorParams, s);
          const nocollapse = ctx.isClosureCompilerEnabled ? '/** @nocollapse */\n  ' : '';
          s.appendLeft(
            span.end - 1,
            // ts-ignore is necessary to suppress errors if the base class has `ctorParameters`.
            `\n  ${nocollapse}// @ts-ignore\n  static ctorParameters = ${printer.print(ctorExpr)};\n`,
          );
        }

        const jitGuards = ctx.complianceMode ? [] : classMeta.laterDeclarationReferences;
        const propExpr = buildPropDecoratorsExpr(
          classMeta,
          s,
          className,
          jitGuards,
          /* isJit */ true,
        );
        if (propExpr !== null) {
          const nocollapse = ctx.isClosureCompilerEnabled ? '/** @nocollapse */\n  ' : '';
          s.appendLeft(
            span.end - 1,
            // ts-ignore is necessary to suppress errors if the base class has `propDecorators`.
            `\n  ${nocollapse}// @ts-ignore\n  static propDecorators${printer.emitTypes ? ': any' : ''} = ${printer.print(propExpr)};\n`,
          );
        }
      }

      continue;
    }

    // Build deps from constructor params
    // Use empty array for no-arg constructors (null means "inherit from parent")
    const deps = buildDeps(constructorParams, classMeta.usesInheritance, o, s);
    const usesCtorDepsInFactory = Boolean(
      pipe || component || directive || ngModule || (injectable && !service),
    );
    if (usesCtorDepsInFactory && Array.isArray(deps)) {
      for (const dep of deps) {
        if (dep.token instanceof o.ReadVarExpr) {
          eagerlyBoundNames.add(rootBindingName(dep.token.name));
        }
      }
    }

    // Avoid duplicate `ɵfac` generation when a class carries multiple decorators (e.g. `@Component` + `@Injectable`).
    // https://github.com/angular/angular/blob/d27e2c2/packages/compiler-cli/src/ngtsc/transform/src/compilation.ts#L710-L718
    let factoryGenerated = false;
    let hmrComponent: HmrComponentCompilation | null = null;

    const compiledClass: CompiledClass = {
      classMeta,
      fields: [],
      ngModule: null,
      classMetadataStmt: null,
      debugInfoStmt: null,
      hmrInitializerStmt: null,
    };
    compiledClasses.push(compiledClass);

    const decoratorsToEmit: DecoratorMetadata[] = [];
    const guards = ctx.complianceMode ? [] : classMeta.laterDeclarationReferences;

    // Deferrable dependencies aggregated across all of a component's `@defer` blocks, emitted in
    // the `ɵsetClassMetadataAsync` loader and, under per-component emit, in the `_DeferFn`.
    // Mirrors the reference's `resolveAllDeferredDependencies`: only deferrable
    // (externally-imported) deps are included, de-duplicated across blocks, in template order.
    // https://github.com/angular/angular/blob/83622ee/packages/compiler-cli/src/ngtsc/annotations/component/src/handler.ts#L2253
    const perComponentDeferredDeps: R3DeferPerComponentDependency[] = [];
    const seenDeferredDeps = new Set<string>();
    const compilationMode: CompilationMode =
      ctx.hmrUpdateTarget != null && ctx.compilationMode === 'partial'
        ? 'full'
        : ctx.compilationMode;

    if (pipe) {
      decoratorsToEmit.push({
        decoratorName: pipe.decoratorName ?? 'Pipe',
        argsSpan: pipe.argsSpan ?? undefined,
      });
      factoryGenerated = true;
      const factoryRes = compileFactory(
        {
          name: className,
          type: {
            value: o.variable(className),
            type: o.variable(className),
          },
          typeArgumentCount: classMeta?.typeParameters?.length ?? 0,
          deps: deps,
          target: FactoryTarget.Pipe,
        },
        compilationMode,
      );

      const pipeMeta = {
        name: className,
        type: {
          value: o.variable(className),
          type: o.variable(className),
        },
        pipeName: pipe.name ?? null,
        pure: pipe.pure ?? true,
        isStandalone: pipe.standalone ?? true,
        typeArgumentCount: classMeta?.typeParameters?.length ?? 0,
        deps: null,
      };
      const def =
        compilationMode === 'partial'
          ? compileDeclarePipeFromMetadata(pipeMeta)
          : compilePipeFromMetadata(pipeMeta);
      compiledClass.fields.push({
        factory: factoryRes,
        def: {name: 'ɵpipe', def},
      });
      ctx.tracer.count(Counter.PipesCompiled);
    }

    if (component && !ctx.cyclicClasses.has(`${filePath}#${className}`)) {
      factoryGenerated = true;
      const {
        selector,
        template,
        styles,
        standalone,
        schemas,
        resolvedDeclarations,
        hostDirectives,
        preserveWhitespaces,
      } = component;
      const hostMetadata = component.hostMetadata ?? [];
      for (const hd of hostDirectives ?? []) {
        if (hd.directive.localAlias !== undefined) {
          eagerlyBoundNames.add(rootBindingName(hd.directive.localAlias));
        }
      }

      // Non-string `template` values report NG1010 in `ClassData::validate_template_declaration`
      // and fall back to an empty template (matching ngtsc's `createEmptyTemplate`).
      // `templateUrl` takes precedence over `template`:
      // https://github.com/angular/angular/blob/c1829f6/packages/compiler-cli/src/ngtsc/annotations/component/src/resources.ts#L392-L431

      const rawImports = component.rawImportsSpan
        ? rawSlice(s, component.rawImportsSpan, guards)
        : undefined;
      const importsFactory = component.importsFactorySpan
        ? rawSlice(s, component.importsFactorySpan, guards)
        : undefined;

      // Encapsulation arrives pre-resolved to its numeric enum member value; apply the same
      // default ngtsc does when the analyzer left it unresolved.
      const encapsulationValue = component.encapsulation ?? ViewEncapsulation.Emulated;
      let changeDetectionValue: number | o.WrappedNodeExpr<RawSource> | null;

      if (compilationMode === 'local') {
        changeDetectionValue = component.changeDetection
          ? new o.WrappedNodeExpr(
              new RawSource(
                component.changeDetection,
                component.changeDetectionSpan ? [component.changeDetectionSpan] : [],
              ),
            )
          : null;
      } else {
        changeDetectionValue = component.changeDetectionValue ?? null;
      }

      // When `externalRuntimeStyles` is enabled, external stylesheets (`styleUrls` and template
      // `<link>` elements) are not inlined; instead their resolved URLs are emitted via
      // `ɵɵExternalStylesFeature(...)` so the runtime can fetch them. Inline styles stay bundled
      // into `allStyles` (see below).
      // https://github.com/angular/angular/blob/5b525f9/packages/compiler-cli/src/ngtsc/annotations/component/src/handler.ts#L868-L978
      const externalRuntimeStyles = !!ctx.externalRuntimeStyles;
      const transformedStyles = transformedStylesByClass?.get(classMeta);

      // Collect styles in precedence order (least to greatest priority => array start to end):
      // 1. styleUrls from @Component (component.stylesFromUrls)
      // 2. <link> from template (parsed.styleUrls)
      // 3. styles from @Component (component.styles)
      // 4. <style> from template (parsed.styles)
      // https://github.com/angular/angular/blob/0eeb1b5/packages/compiler-cli/src/ngtsc/annotations/component/src/handler.ts#L837-L839
      const allStyles: string[] = [];
      const externalStyles: string[] = [];
      if (externalRuntimeStyles) {
        for (const styleUrl of component.styleUrls ?? []) {
          if (styleUrl.resolvedPath) {
            externalStyles.push(styleUrl.resolvedPath);
          }
        }
      } else if (component.stylesFromUrls) {
        allStyles.push(...(transformedStyles?.fromUrls ?? component.stylesFromUrls));
      }

      // 1. Parse template (or reuse if already parsed)
      const parsed = getOrParseComponentTemplate(
        templatesByClass,
        classMeta,
        component,
        filePath,
        content,
        ctx.templateParseOptions,
        ctx.tracer,
      );

      if (parsed.errors && parsed.errors.length > 0) {
        for (const error of parsed.errors) {
          const span = error.span;
          let start = span.start.offset;
          let end = span.end.offset;
          if (start === end) {
            end++;
          }
          fileDiagnostics.push(
            withTemplateDiagnosticLocation(component, filePath, {
              category: 1,
              code: ErrorCode.TEMPLATE_PARSE_ERROR,
              messageText: error.msg,
              span: {start, end},
            }),
          );
        }
        continue;
      }

      // Foreign component template feature analysis (NG8025-NG8029), mirroring the
      // reference's analyzeForeignComponentFeatures call during component analysis. It runs
      // for every component template: with no foreignImports the matcher is empty, so the
      // only reportable problem is a misplaced @content block. Any finding poisons the
      // component in ngtsc, so — like the template parse error path above — the component
      // is not compiled further.
      // https://github.com/angular/angular/blob/e3ac727/packages/compiler-cli/src/ngtsc/annotations/component/src/handler.ts#L857-L863
      const foreignComponentNames = new Set(
        (component.foreignImports ?? []).map((foreign) => foreign.name),
      );
      const foreignComponentDiagnostics = analyzeForeignComponentFeatures(
        parsed.nodes,
        foreignComponentNames,
        component.templateUrl?.resolvedPath ?? filePath,
      );
      if (foreignComponentDiagnostics.length > 0) {
        for (const diagnostic of foreignComponentDiagnostics) {
          fileDiagnostics.push(withTemplateDiagnosticLocation(component, filePath, diagnostic));
        }
        continue;
      }

      // TODO: we implement this check in TS, because it depends on the template AST.
      if (component.animationsSpan && hasAnimations(parsed.nodes)) {
        fileDiagnostics.push({
          category: 1,
          code: ErrorCode.COMPONENT_ANIMATIONS_CONFLICT,
          messageText: `A component cannot have both the '@Component.animations' property (legacy animations) and use 'animate.enter' or 'animate.leave' in the template.`,
          filePath,
          span: {start: component.animationsSpan.start, end: component.animationsSpan.end},
        });
        continue;
      }

      // Stylesheets linked from the template (`<link rel="stylesheet">`) resolve from the
      // component file, like ngtsc's `resourceLoader.resolve(styleUrl.url, containingFile)`,
      // and through the analyzer so they see the same `rootDirs`, virtual overlay and
      // preprocessor-extension fallback as the decorator's `styleUrls`.
      // https://github.com/angular/angular/blob/e3ac727/packages/compiler-cli/src/ngtsc/annotations/component/src/handler.ts#L876-L923
      for (let i = 0; i < parsed.styleUrls.length; i++) {
        const styleUrl = parsed.styleUrls[i];
        const resource = readResource.get(styleUrl) ?? null;

        if (resource !== null && resource.resolvedPath) {
          referencedStyleFiles.push(resource.resolvedPath);
          if (resource.idKind === 'virtual') {
            referencedVirtualStyleFiles.push(resource.resolvedPath);
          }
        }

        if (externalRuntimeStyles && resource !== null && resource.resolvedPath) {
          externalStyles.push(resource.resolvedPath);
          continue;
        }

        if (resource?.error !== undefined) {
          file.hasUnresolvedStyleLinks = true;
          const span = component.templateUrlSpan ?? component.templateSpan;
          const verb = resource.resolvedPath ? 'load' : 'resolve';
          fileDiagnostics.push({
            category: 1,
            code: HOST_ERROR_CODE,
            messageText: `Failed to ${verb} stylesheet '${styleUrl}': ${resource.error}`,
            filePath,
            span: span ? {start: span.start, end: span.end} : undefined,
          });
          continue;
        }

        if (resource?.content != null) {
          allStyles.push(transformedStyles?.fromTemplateLinks?.get(i) ?? resource.content);
        } else {
          file.hasUnresolvedStyleLinks = true;
          // NG2008 (COMPONENT_RESOURCE_NOT_FOUND), anchored where ngtsc anchors
          // template-sourced stylesheet failures: the template declaration node
          // (`templateUrl`'s expression for external templates, `template`'s for inline).
          // https://github.com/angular/angular/blob/e3ac727/packages/compiler-cli/src/ngtsc/annotations/component/src/resources.ts#L750-L761
          const span = component.templateUrlSpan ?? component.templateSpan;
          fileDiagnostics.push({
            category: 1,
            code: ErrorCode.COMPONENT_RESOURCE_NOT_FOUND,
            messageText: `Could not find stylesheet file '${styleUrl}' linked from the template.`,
            filePath,
            span: span ? {start: span.start, end: span.end} : undefined,
          });
        }
      }

      // Inline styles (`styles` and `<style>`) stay bundled into `allStyles`, even under
      // `externalRuntimeStyles`: `transformStylesheet` always returns CSS text rather than
      // external URLs (matching `ngtsc` when inline styles are not externalized).
      if (component.styles) {
        allStyles.push(...(transformedStyles?.fromComponent ?? component.styles));
      }
      allStyles.push(...(transformedStyles?.fromTemplate ?? parsed.styles));

      // Loose `!= null` treats both `null` (JSON sidecar wire) and `undefined` (Napi) as absent.
      const hasStyleField = component.styleUrls != null || component.styles != null;
      const hasTemplateUrl = component.templateUrl != null;
      decoratorsToEmit.push({
        decoratorName: component.decoratorName ?? 'Component',
        argsSpan: component.argsSpan ?? undefined,
        preservedDecoratorProperties: component.preservedDecoratorProperties ?? undefined,
        resourceOverride:
          hasStyleField || hasTemplateUrl
            ? {
                inlineStyles: allStyles,
                inlineTemplate: hasTemplateUrl ? (template ?? '') : null,
                stripStyleFields: hasStyleField,
              }
            : undefined,
      });

      const skipPoisonedScope = Boolean(component.isPoisoned && !ctx.tcbConfig?.usePoisonedData);
      let filteredDeclarations: nga.DeclarationMetadata[] = skipPoisonedScope
        ? []
        : [...(resolvedDeclarations || [])];

      // Calculate hasUnresolvedImports BEFORE adding self-reference, so a self-reference alone
      // doesn't trigger "resolved mode" and wipe out rawImports.
      const hasUnresolvedImports = !skipPoisonedScope && rawImports !== undefined;

      // The non-optimized pipeline (and declaration-only emission) backs Angular's local
      // compilation mode (`CompilationMode.LOCAL`, see `ngtsc/core/src/compiler.ts:1328-1330`).
      const isLocalCompilation = !ctx.optimize || !!ctx.emitDeclarationOnly;

      // Whether any resolved import of a standalone component was wrapped in `forwardRef(...)`.
      // Evaluated before self-deduplication and template usage filtering so it mirrors ngtsc's
      // `standaloneImportMayBeForwardDeclared` (`analysis.resolvedImports.some(ref => ref.synthetic)`):
      // https://github.com/angular/angular/blob/83622ee/packages/compiler-cli/src/ngtsc/annotations/component/src/handler.ts#L2040-L2041
      const standaloneImportMayBeForwardDeclared =
        standalone &&
        !skipPoisonedScope &&
        (resolvedDeclarations ?? []).some((d) => !!d.isForwardRef);

      if (standalone && !skipPoisonedScope) {
        // Standalone components always have themselves at the head of their template scope:
        // `StandaloneComponentScopeReader` seeds `dependencies` and `seen` with the component
        // before walking `imports`, so an explicit self-import is deduplicated in favor of index 0.
        // Check `d.ref.localAlias === className` so an aliased cross-file import whose exported
        // class name happens to match `className` (e.g. `import {Foo as OtherFoo}`) is preserved.
        // https://github.com/angular/angular/blob/83622ee/packages/compiler-cli/src/ngtsc/scope/src/standalone.ts#L45-L57
        filteredDeclarations = filteredDeclarations.filter(
          (d) => !isLocalDeclaration(d, className, classMeta.nameSpan),
        );
        filteredDeclarations.unshift(
          metadataToDeclaration(component, classMeta, 'component', parsed.ngContentSelectors),
        );
      }

      // Track declarations by object identity (MinimalDirectiveMeta -> DeclarationMetadata)
      // rather than class name so distinct modules exporting same-named classes don't collide.
      const matcher = new SelectorMatcher<MinimalDirectiveMeta[]>();
      const metaToDecl = new Map<MinimalDirectiveMeta, nga.DeclarationMetadata>();
      const registerSelectable = (decl: nga.DeclarationMetadata, selector: string): void => {
        const meta = createDirectiveMeta(decl, undefined, undefined, filePath);
        metaToDecl.set(meta, decl);
        matcher.addSelectables(CssSelector.parse(selector), [meta]);
      };
      for (const decl of filteredDeclarations) {
        // The analyzer has already applied ngtsc's default selector (`ng-component`) to
        // components. A declaration still without one — a directive without a selector, or a
        // selector that did not evaluate — is left out of the matcher, as ngtsc leaves out a
        // directive whose selector is `null`.
        if (decl.selector) {
          registerSelectable(decl, decl.selector);
        }
      }

      // Bind template to find used directives. Foreign components are matched as well, like
      // ngtsc's resolve phase does.
      // https://github.com/angular/angular/blob/e3ac727/packages/compiler-cli/src/ngtsc/annotations/component/src/handler.ts#L1926-L1929
      const binder = new R3TargetBinder(
        matcher,
        createForeignComponentMatcher(component.foreignImports),
      );
      const bound = ctx.tracer.slice(SpanKind.TemplateBind, () =>
        binder.bind({template: parsed.nodes}),
      );

      /** Resolves binder matches back to the declarations they were registered from. */
      const toDecls = (metas: MinimalDirectiveMeta[]): nga.DeclarationMetadata[] =>
        metas
          .map((meta) => metaToDecl.get(meta))
          .filter((decl): decl is nga.DeclarationMetadata => decl !== undefined);

      // Map pipe name -> declaration. Pipes stay keyed by their template-visible name because
      // that is the only handle a template has on them; two declarations claiming the same pipe
      // name are in conflict, and last-one-wins matches how ngtsc resolves them (later imports
      // override earlier imports, and locally declared pipes override imported declarations).
      const pipeNameToDecl = new Map<string, nga.DeclarationMetadata>();
      for (const decl of filteredDeclarations) {
        if (decl.declarationType === 'pipe' && decl.pipeName) {
          pipeNameToDecl.set(decl.pipeName, decl);
        }
      }

      const deferBlocksMap = new Map<DeferredBlock, o.Expression | null>();
      const usedDirectiveDecls = new Set(toDecls(bound.getUsedDirectives()));
      const usedPipes = new Set(bound.getUsedPipes());
      const eagerlyUsedDirectiveDecls = new Set(toDecls(bound.getEagerlyUsedDirectives()));
      const eagerlyUsedPipes = new Set(bound.getEagerlyUsedPipes());

      // In HMR every dependency in scope is preserved and eager, because the dependency list
      // has to stay consistent with the initially-generated code no matter what the template
      // looks like after an edit. `@Component.deferredImports` are not in that list: they stay
      // scoped to their `@defer` block, just not deferrable (see `canDeferDeps`).
      if (ctx.enableHmr) {
        for (const decl of filteredDeclarations) {
          if (
            decl.declarationType === 'component' &&
            isLocalDeclaration(decl, className, classMeta.nameSpan)
          ) {
            continue;
          }
          if (decl.isExplicitlyDeferred) {
            continue;
          }
          if (decl.declarationType === 'pipe') {
            if (decl.pipeName) {
              usedPipes.add(decl.pipeName);
              eagerlyUsedPipes.add(decl.pipeName);
            }
          } else {
            usedDirectiveDecls.add(decl);
            eagerlyUsedDirectiveDecls.add(decl);
          }
        }
      }

      // Match ngtsc's `componentDependenciesToDeclarations` ordering (directives & NgModules in
      // scope order first, then pipes from the pipe map) before iterating for deferred symbol
      // tracking and per-block `@defer` resolvers.
      const usedDirectivesAndModules = filteredDeclarations.filter(
        (d) =>
          d.declarationType === 'ngmodule' ||
          (d.declarationType !== 'pipe' && usedDirectiveDecls.has(d)),
      );
      const usedPipeDecls = Array.from(pipeNameToDecl.values()).filter(
        (d) => d.pipeName != null && usedPipes.has(d.pipeName),
      );
      const usedDeclarations = [...usedDirectivesAndModules, ...usedPipeDecls];

      const hasBlockSpecificImports = component?.deferredImportsByBlock != null;
      const hasDeferredImportsField = hasBlockSpecificImports || component?.deferredImports != null;

      // Validate named defer blocks and extract allowed deferred dependencies per block
      const deferBlocks = bound.getDeferBlocks();
      for (const block of deferBlocks) {
        const blockName = (block as any).definedName ?? null;
        if (hasBlockSpecificImports) {
          if (blockName === null) {
            fileDiagnostics.push({
              category: 1, // Error
              code: ErrorCode.DEFER_BLOCK_MISSING_NAME_PARAMETER,
              messageText: `@defer block must specify a 'name' parameter (e.g. '@defer (name blockName)') when 'deferredImports' is defined.`,
              filePath,
              span: block.sourceSpan
                ? {start: block.sourceSpan.start.offset, end: block.sourceSpan.end.offset}
                : (component?.deferredImportsSpan ?? span),
            });
          } else if (!component?.deferredImportsByBlock?.[blockName]) {
            fileDiagnostics.push({
              category: 1, // Error
              code: ErrorCode.DEFER_BLOCK_UNKNOWN_NAME_PARAMETER,
              messageText: `The 'name' parameter references block '${blockName}' which is missing from '@Component.deferredImports'.`,
              filePath,
              span: block.sourceSpan
                ? {start: block.sourceSpan.start.offset, end: block.sourceSpan.end.offset}
                : (component?.deferredImportsSpan ?? span),
            });
          }
        } else {
          if (blockName !== null) {
            fileDiagnostics.push({
              category: 1, // Error
              code: ErrorCode.DEFER_BLOCK_INVALID_NAME_PARAMETER,
              messageText: `The 'name' parameter can only be used when '@Component.deferredImports' is defined.`,
              filePath,
              span: block.sourceSpan
                ? {start: block.sourceSpan.start.offset, end: block.sourceSpan.end.offset}
                : (component?.deferredImportsSpan ?? span),
            });
          }
        }
      }

      // Track declarations that are actually deferred across all defer blocks
      const allDeferredDecls = new Set<nga.DeclarationMetadata>();
      if (hasDeferredImportsField) {
        for (const block of deferBlocks) {
          const blockName = (block as any).definedName ?? null;
          // TODO(parity): unlike the sets above, the allow-list a `deferredImports` entry
          // contributes to is still matched by class name. It mixes two vocabularies that
          // cannot be reconciled here — local aliases from the unresolved refs and exported
          // names from the resolved declarations — and the resolved declarations arrive as a
          // separate array from the analyzer, so they are not the objects `metaToDecl` holds.
          // Two same-named classes where only one is listed therefore both pass the filter.
          // Fixing it needs the analyzer to carry a declaration identity across both arrays.
          let allowedNames: Set<string> | null = null;
          if (hasBlockSpecificImports) {
            if (blockName !== null && component?.deferredImportsByBlock?.[blockName]) {
              allowedNames = new Set(
                component.deferredImportsByBlock[blockName]
                  .map((r) => r.localAlias || r.typecheckImport?.symbol)
                  .filter((s): s is string => typeof s === 'string'),
              );
              for (const d of component.resolvedDeferredDeclarationsByBlock?.[blockName] ?? []) {
                allowedNames.add(d.name);
              }
            } else {
              allowedNames = new Set<string>();
            }
          } else if (component?.deferredImports != null) {
            allowedNames = new Set(
              component.deferredImports
                .map((r) => r.localAlias || r.typecheckImport?.symbol)
                .filter((s): s is string => typeof s === 'string'),
            );
            for (const d of component.resolvedDeferredDeclarations ?? []) {
              allowedNames.add(d.name);
            }
          }

          const blockBound = binder.bind({template: block.children});
          for (const decl of toDecls(blockBound.getEagerlyUsedDirectives())) {
            if (eagerlyUsedDirectiveDecls.has(decl)) continue;
            if (allowedNames === null || allowedNames.has(decl.name)) {
              allDeferredDecls.add(decl);
            }
          }
          for (const pipeName of blockBound.getEagerlyUsedPipes()) {
            if (eagerlyUsedPipes.has(pipeName)) continue;
            const decl = pipeNameToDecl.get(pipeName);
            if (decl && (allowedNames === null || allowedNames.has(decl.name))) {
              allDeferredDecls.add(decl);
            }
          }
        }
      }

      const eagerDirectiveDecls = new Set(eagerlyUsedDirectiveDecls);
      const eagerPipes = new Set(eagerlyUsedPipes);

      // Filter to only eager declarations (exclude deferred-only)
      filteredDeclarations = usedDeclarations.filter((d) => {
        if (d.declarationType === 'ngmodule') {
          return true; // Keep NgModules eager!
        }
        if (hasDeferredImportsField) {
          // With explicit `deferredImports`, anything not deferred in any block remains eager.
          if (!allDeferredDecls.has(d)) {
            return true;
          }
        }
        if (d.declarationType === 'pipe') {
          return d.pipeName && eagerPipes.has(d.pipeName);
        }
        return eagerDirectiveDecls.has(d);
      });

      for (const d of filteredDeclarations) {
        if (d.declarationType === 'pipe' && d.pipeName) {
          eagerPipes.add(d.pipeName);
        } else {
          eagerDirectiveDecls.add(d);
        }
      }

      if (isLocalCompilation && component.localCompilationExtraImports) {
        if (!ctx.emitDeclarationOnly) {
          for (const spec of component.localCompilationExtraImports) {
            printer.addSideEffectImport(spec);
          }

          const isRemotelyScoped =
            ctx.remoteScopedClasses?.has(`${filePath}#${className}`) ?? false;
          const hasCycle = isRemotelyScoped || filteredDeclarations.some((d) => d.cycleProne);
          if (!hasCycle) {
            for (const decl of filteredDeclarations) {
              const spec = decl.ref.consumerImport?.specifier;
              if (spec) {
                printer.addSideEffectImport(spec);
              }
            }
          }
        }

        filteredDeclarations = [];
        usedDeclarations.length = 0;
        metaToDecl.clear();
        pipeNameToDecl.clear();
      }

      // Local bindings this component reaches only from inside a `@defer` block. Needed before
      // the blocks are compiled: a dependency is emitted as a dynamic `import()` only if its
      // static import can actually go away, and that is decided per import *declaration*.
      const deferredHere = new Set<string>();
      if (isLocalCompilation && standalone && hasDeferredImportsField) {
        // Scoped to this component rather than read off the file-level set: a symbol another
        // component imports eagerly still blocks *removal* of the declaration, but it must not
        // change what this component emits, or the output would turn on declaration order.
        const importedHere = new Set<string>();
        for (const ref of component.imports ?? []) {
          if (ref.localAlias !== undefined) {
            importedHere.add(ref.localAlias);
            eagerDependencyNames.add(rootBindingName(ref.localAlias));
          }
        }
        for (const ref of component.deferredImports ?? []) {
          const local = ref.localAlias;
          if (local === undefined) continue;
          if (!importedHere.has(local)) {
            deferredHere.add(local);
          }
        }
      } else {
        for (const decl of usedDeclarations) {
          const local = decl.ref.localAlias;
          if (local === undefined) continue;
          if (filteredDeclarations.includes(decl)) {
            eagerlyBoundNames.add(rootBindingName(local));
            // An explicitly deferred declaration only ends up here because the compiler fell
            // back to an eager dependency (used outside any `@defer` block, or in one whose
            // allow-list excludes it). The source still references it solely from
            // `deferredImports`, which ngtsc's tracker excuses, so this is not an eager
            // reference for NG8014 purposes.
            if (!decl.isExplicitlyDeferred) {
              eagerlyReferencedNames.add(rootBindingName(local));
            }
            continue;
          }
          if (ctx.onlyExplicitDeferDependencyImports && !decl.isExplicitlyDeferred) {
            continue;
          }
          deferredHere.add(local);
        }
        // ngtsc's `DeferredSymbolTracker.markAsDeferrableCandidate` excuses the one identifier
        // it was handed, not every occurrence of the symbol in the file, so only the component
        // that actually defers a dependency gets its `imports` entry forgiven. Every other
        // component listing the same symbol still references it eagerly — including one whose
        // dependencies this compiler could not resolve, which is every component under local
        // compilation.
        // https://github.com/angular/angular/blob/5b525f9/packages/compiler-cli/src/ngtsc/imports/src/deferred_symbol_tracker.ts
        for (const ref of component?.imports ?? []) {
          const local = ref.localAlias;
          if (local === undefined || deferredHere.has(local)) continue;
          eagerDependencyNames.add(rootBindingName(local));
        }
      }
      for (const local of deferredHere) {
        deferredOnlyNames.add(local);
      }

      /**
       * Whether `decl` may be reached through a dynamic import instead of the static one it
       * has now. ngtsc gates `isDeferrable` on `DeferredSymbolTracker.canDefer` for the same
       * reason: emitting a dynamic import while the static one survives would pull the module
       * into the eager graph anyway, so the reference is left as a plain identifier instead.
       *
       * Decided per component, so it can disagree with the file-level removal below when a
       * *different* component in this file needs the same symbol eagerly. Removal is then the
       * more conservative of the two, which is the safe direction: an import that stays costs
       * a redundant static reference, an import wrongly dropped leaves a dangling one.
       */
      const isRefDeferrable = (ref: nga.ReferenceMetadata): boolean => {
        const local = ref.localAlias;
        if (local === undefined || !ref.typecheckImport || !deferredHere.has(local)) return false;
        const owner = importsByBinding.get(local);
        if (owner === undefined) return false;
        return owner.bindings.every(
          (b) =>
            b.isType ||
            ((deferredHere.has(b.local) || fileExplicitlyDeferredNames.has(b.local)) &&
              !b.valueReferenced),
        );
      };

      const canDeferDeps = !ctx.enableHmr;
      const deferredImportIfDeferrable = (ref: nga.ReferenceMetadata) =>
        canDeferDeps && isRefDeferrable(ref) ? deferredImportOf(ref, importsByBinding) : null;
      const markNotDeferrable = (local: string | undefined) => {
        if (!canDeferDeps || local === undefined) return;
        eagerlyBoundNames.add(rootBindingName(local));
        deferredOnlyNames.delete(local);
      };

      if (isLocalCompilation && standalone && hasDeferredImportsField) {
        for (const ref of component.deferredImports ?? []) {
          const imported = deferredImportIfDeferrable(ref);
          if (imported === null) {
            markNotDeferrable(ref.localAlias);
            continue;
          }
          const key = deferredDepKey(imported.importPath, imported.symbolName);
          if (!seenDeferredDeps.has(key)) {
            seenDeferredDeps.add(key);
            perComponentDeferredDeps.push(imported);
          }
        }
      }

      for (const block of deferBlocks) {
        const blockName = (block as any).definedName ?? null;
        if (isLocalCompilation && standalone && hasBlockSpecificImports) {
          const blockRefs =
            blockName !== null ? (component.deferredImportsByBlock?.[blockName] ?? []) : [];
          const dependencies: R3DeferPerBlockDependency[] = [];
          for (const ref of blockRefs) {
            const imported = deferredImportIfDeferrable(ref);
            dependencies.push({
              typeReference: refToExpression(ref),
              // Read only when `isDeferrable`: `compileDeferResolverFunction` emits the
              // `typeReference` for the rest and never looks at their name. ngtsc names those
              // after the resolved declaration, which local compilation cannot see.
              symbolName: imported?.symbolName ?? ref.localAlias ?? '',
              isDeferrable: imported !== null,
              importPath: imported?.importPath ?? null,
              isDefaultImport: imported?.isDefaultImport ?? false,
            });
          }
          deferBlocksMap.set(
            block,
            dependencies.length === 0
              ? null
              : compileDeferResolverFunction({
                  mode: DeferBlockDepsEmitMode.PerBlock,
                  dependencies,
                }),
          );
          continue;
        }

        let allowedNames: Set<string> | null = null;
        if (hasBlockSpecificImports) {
          if (blockName !== null && component?.deferredImportsByBlock?.[blockName]) {
            allowedNames = new Set(
              component.deferredImportsByBlock[blockName]
                .map((r) => r.localAlias || r.typecheckImport?.symbol)
                .filter((s): s is string => typeof s === 'string'),
            );
            for (const d of component.resolvedDeferredDeclarationsByBlock?.[blockName] ?? []) {
              allowedNames.add(d.name);
            }
          } else {
            allowedNames = new Set<string>();
          }
        } else if (component?.deferredImports != null) {
          allowedNames = new Set(
            component.deferredImports
              .map((r) => r.localAlias || r.typecheckImport?.symbol)
              .filter((s): s is string => typeof s === 'string'),
          );
          for (const d of component.resolvedDeferredDeclarations ?? []) {
            allowedNames.add(d.name);
          }
        }

        const blockBound = binder.bind({template: block.children});
        const blockUsedDirectiveDecls = new Set(toDecls(blockBound.getEagerlyUsedDirectives()));
        const blockUsedPipes = new Set(blockBound.getEagerlyUsedPipes());
        const dependencies: R3DeferPerBlockDependency[] = [];

        // Iterate `usedDeclarations` (scope-ordered directives/NgModules followed by pipes) rather
        // than `blockBound.getEagerlyUsedDirectives()` (template encounter order) so the per-block
        // resolver function matches ngtsc's `componentDependenciesToDeclarations` order.
        for (const decl of usedDeclarations) {
          if (decl.declarationType === 'ngmodule') continue;
          const isUsedInBlock =
            decl.declarationType === 'pipe'
              ? decl.pipeName != null && blockUsedPipes.has(decl.pipeName)
              : blockUsedDirectiveDecls.has(decl);
          if (!isUsedInBlock) continue;
          if (allowedNames !== null && !allowedNames.has(decl.name)) continue;

          const imported = deferredImportIfDeferrable(decl.ref);
          if (imported === null) {
            markNotDeferrable(decl.ref.localAlias);
          }
          dependencies.push({
            typeReference: refToExpression(decl.ref),
            symbolName: imported?.symbolName ?? decl.name,
            isDeferrable: imported !== null,
            importPath: imported?.importPath ?? null,
            isDefaultImport: imported?.isDefaultImport ?? false,
          });
        }

        // Aggregate this block's deferrable deps for the component-wide async metadata loader,
        // de-duplicating since the same dependency may appear in multiple blocks.
        for (const dep of dependencies) {
          if (!dep.isDeferrable || !dep.importPath) continue;
          const key = deferredDepKey(dep.importPath, dep.symbolName);
          if (seenDeferredDeps.has(key)) continue;
          seenDeferredDeps.add(key);
          perComponentDeferredDeps.push({
            symbolName: dep.symbolName,
            importPath: dep.importPath,
            isDefaultImport: dep.isDefaultImport,
          });
        }

        if (dependencies.length > 0) {
          deferBlocksMap.set(
            block,
            compileDeferResolverFunction({
              mode: DeferBlockDepsEmitMode.PerBlock,
              dependencies,
            }),
          );
        } else {
          deferBlocksMap.set(block, null);
        }
      }

      // 3. Build declarations from filtered declarations.
      //
      // ngtsc emits the dependency list in a specific order: directives and NgModules first (in
      // scope order), then all pipes (see `componentDependenciesToDeclarations`, where directives
      // and NgModules are produced while iterating `allDependencies` and pipes are appended from a
      // separate map afterwards). Preserve that ordering here so the `dependencies` array matches.
      const directivesAndModules = filteredDeclarations.filter((d) => d.declarationType !== 'pipe');
      const eagerPipeSet = new Set(
        filteredDeclarations.filter((d) => d.declarationType === 'pipe'),
      );
      const pipeDecls = Array.from(pipeNameToDecl.values()).filter((d) => eagerPipeSet.has(d));
      const orderedDeclarations = [...directivesAndModules, ...pipeDecls];

      const declarations: R3TemplateDependencyMetadata[] = [];
      if (!hasUnresolvedImports || compilationMode === 'partial') {
        for (const decl of orderedDeclarations) {
          if (!decl.ref.localAlias && !decl.ref.consumerImport) {
            const reason =
              decl.ref.invalidReason ??
              `The symbol ${decl.name} is not exported from its declaring module.`;
            fileDiagnostics.push({
              category: 1,
              code: ErrorCode.IMPORT_GENERATION_FAILURE,
              messageText: `Unable to import symbol ${decl.name}. ${reason}`,
              filePath,
              span: classMeta.nameSpan ?? classMeta.span,
            });
            continue;
          }
          if (decl.declarationType === 'ngmodule') {
            declarations.push({
              kind: R3TemplateDependencyKind.NgModule,
              type: refToExpression(decl.ref),
            });
            continue;
          }
          if (decl.declarationType === 'pipe') {
            declarations.push({
              kind: R3TemplateDependencyKind.Pipe,
              type: refToExpression(decl.ref),
              name: decl.pipeName ?? '',
            });
            continue;
          }
          const declFields = decl.fields ?? [];
          const declInputs = new Set<string>();
          const declOutputs = new Set<string>();
          for (const f of declFields) {
            if (f.kind === 'input' && f.input) {
              declInputs.add(f.input.alias || f.input.name);
            } else if (f.kind === 'output' && f.output) {
              declOutputs.add(f.output.alias || f.output.name);
            }
          }
          declarations.push({
            kind: R3TemplateDependencyKind.Directive,
            type: refToExpression(decl.ref),
            selector: decl.selector || '',
            inputs: Array.from(declInputs),
            outputs: Array.from(declOutputs),
            exportAs: decl.exportAs || null,
            isComponent: decl.declarationType === 'component',
          });
        }
      }

      // Decide whether the `dependencies` list is emitted directly or wrapped in a closure,
      // mirroring the reference compiler's naming and conditions.
      // https://github.com/angular/angular/blob/83622ee/packages/compiler-cli/src/ngtsc/annotations/component/src/handler.ts#L2040-L2063
      // https://github.com/angular/angular/blob/83622ee/packages/compiler-cli/src/ngtsc/annotations/common/src/util.ts#L286-L297
      const isExpressionForwardReference = (d: nga.DeclarationMetadata): boolean =>
        !isLocalDeclaration(d, className, classMeta.nameSpan) && !!d.isForwardRef;

      const hasForwardRef =
        standaloneImportMayBeForwardDeclared ||
        filteredDeclarations.some((d) => isExpressionForwardReference(d));

      // Whether the template uses any directive/component (pipes don't count). When there are
      // unresolved runtime imports, we conservatively assume true because those imports may
      // contain matching directives.
      // https://github.com/angular/angular/blob/83622ee/packages/compiler-cli/src/ngtsc/annotations/component/src/handler.ts#L1395-L1404
      const templateUsesDirectives = hasUnresolvedImports ? true : usedDirectiveDecls.size > 0;

      // 4. Build R3ComponentMetadata
      // Use a valid source span when there are host bindings (required by Angular's binding parser)
      const typeSourceSpan = createDummySourceSpan(filePath);

      // https://github.com/angular/angular/blob/c1829f6/packages/compiler-cli/src/ngtsc/annotations/component/src/handler.ts#L1308-L1311
      const localRuntimeResolved =
        isLocalCompilation && (!standalone || importsFactory !== undefined);

      const depMeta = computeComponentDependencyMetadata(
        compilationMode,
        localRuntimeResolved,
        ctx.remoteScopedClasses?.has(`${filePath}#${className}`) ?? false,
        hasUnresolvedImports,
        hasForwardRef,
        standalone,
        declarations,
        rawImports,
        importsFactory,
      );

      const deferMeta: R3ComponentMetadata<R3TemplateDependency>['defer'] =
        isLocalCompilation && standalone && !hasBlockSpecificImports
          ? {
              mode: DeferBlockDepsEmitMode.PerComponent,
              dependenciesFn:
                perComponentDeferredDeps.length === 0
                  ? null
                  : compileDeferResolverFunction({
                      mode: DeferBlockDepsEmitMode.PerComponent,
                      dependencies: perComponentDeferredDeps,
                    }),
            }
          : {mode: DeferBlockDepsEmitMode.PerBlock, blocks: deferBlocksMap};

      const componentMeta: R3ComponentMetadata<R3TemplateDependencyMetadata> = {
        name: className,
        type: {
          value: o.variable(className),
          type: o.variable(className),
        },
        typeArgumentCount: classMeta?.typeParameters?.length ?? 0,
        typeSourceSpan,
        // The analyzer already applies ngtsc's default `ng-component` to a component without a
        // selector. One is missing here only when `selector` did not evaluate to a string, which
        // is reported as an error; the component is still compiled, with the default.
        selector: selector ?? 'ng-component',
        deps: deps,
        queries: buildQueriesMap(queries, content),
        viewQueries: buildQueriesMap(viewQueries, content),
        host: buildHostMetadata(hostMetadata, hostBindings, hostListeners, className, {
          filePath,
          sourceText: content,
          hostSpan: component.hostSpan,
          hostProperties: component.hostProperties,
          diagnostics: fileDiagnostics,
        }),
        lifecycle: {usesOnChanges: classMeta.usesOnChanges},
        inputs: buildInputsMap(inputs, content, (span) => sliceGuarded(s, span, guards)),
        outputs: buildOutputsMap(outputs),
        usesInheritance: classMeta.usesInheritance,
        controlCreate: classMeta.controlCreate
          ? {passThroughInput: classMeta.controlCreate.passThroughInput ?? null}
          : null,
        exportAs: component.exportAs || null,
        providers: component.providersSpan
          ? rawSlice(
              s,
              component.providersSpan,
              guards,
              ctx.isClosureCompilerEnabled ? classMeta.decoratorFunctionSpans : undefined,
            )
          : null,
        viewProviders: component.viewProvidersSpan
          ? rawSlice(
              s,
              component.viewProvidersSpan,
              guards,
              ctx.isClosureCompilerEnabled ? classMeta.decoratorFunctionSpans : undefined,
            )
          : null,
        isStandalone: standalone,
        hostDirectives: buildHostDirectives(hostDirectives),

        // Component-specific
        template: {
          nodes: parsed.nodes,
          ngContentSelectors: parsed.ngContentSelectors || [],
        },
        // Local compilation cannot inspect dependencies, so it always assumes directive
        // dependencies exist (avoiding the DOM-only fast path). In global compilation, a
        // standalone component only has dependencies when its template uses a directive:
        // https://github.com/angular/angular/blob/e3ac727/packages/compiler-cli/src/ngtsc/annotations/component/src/handler.ts#L1385-L1400
        hasDirectiveDependencies: isLocalCompilation ? true : !standalone || templateUsesDirectives,
        declarations: depMeta.declarations,
        defer: deferMeta,
        declarationListEmitMode: depMeta.declarationListEmitMode,
        rawImports: depMeta.rawImports,
        styles: allStyles,
        externalStyles: externalStyles.length > 0 ? externalStyles : undefined,
        encapsulation: encapsulationValue,
        animations: component.animationsSpan ? rawSlice(s, component.animationsSpan, guards) : null,
        changeDetection: changeDetectionValue,
        relativeContextFilePath:
          result.idKind === 'virtual'
            ? filePath.replace(/^\/+/, '')
            : getRelativeContextFilePath(filePath, ctx),
        i18nUseExternalIds: ctx.i18nUseExternalIds ?? true,
        // Project-relative path of the file the template's text lives in: the `templateUrl`
        // resource, or this file for an inline template. Only `ɵɵattachSourceLocations` reads it,
        // and only under `enableTemplateSourceLocations`.
        // https://github.com/angular/angular/blob/e3ac727/packages/compiler-cli/src/ngtsc/annotations/component/src/handler.ts#L812-L822
        relativeTemplatePath: component.templateUrl?.resolvedPath
          ? getProjectRelativeId(
              component.templateUrl.resolvedPath,
              component.templateUrl.idKind,
              ctx,
            )
          : getProjectRelativeId(filePath, result.idKind, ctx),
        enableTemplateSourceLocations: ctx.enableTemplateSourceLocations ?? false,
        foreignImports:
          component.foreignImports?.map((fi) => ({
            name: fi.name,
            component: rawSlice(s, fi.span, guards),
          })) ?? [],
        legacyOptionalChaining: ctx.legacyOptionalChaining,
      };

      // 5. Compile
      const bindingParser = makeBindingParser();

      let compileResult: R3CompiledExpression;
      try {
        compileResult =
          compilationMode === 'partial'
            ? compileDeclareComponentFromMetadata(
                componentMeta,
                parsed,
                buildDeclareComponentTemplateInfo(component, filePath, content),
              )
            : compileComponentFromMetadata(componentMeta, sharedPool, bindingParser);
      } catch (e) {
        file.pipelineError ??= e;
        continue;
      }

      // 7. Generate factory (same as injectable)
      const factoryRes = compileFactory(
        {
          name: className,
          type: {value: o.variable(className), type: o.variable(className)},
          typeArgumentCount: classMeta?.typeParameters?.length ?? 0,
          deps: deps,
          target: FactoryTarget.Component,
        },
        compilationMode,
      );

      // 8. Record compiled static fields
      compiledClass.fields.push({
        factory: factoryRes,
        def: {name: 'ɵcmp', def: compileResult},
        coercionMembers: classMeta.coercionMembers,
      });
      ctx.tracer.count(Counter.ComponentsCompiled);

      if (ctx.enableHmr) {
        hmrComponent = {
          meta: componentMeta,
          bindingParser,
          definition: compileResult,
          factory: factoryRes,
          defer: deferMeta,
        };
      }
    }

    if (directive) {
      decoratorsToEmit.push({
        decoratorName: directive.decoratorName ?? 'Directive',
        argsSpan: directive.argsSpan ?? undefined,
      });
      factoryGenerated = true;
      const {selector, standalone, hostDirectives} = directive;
      const hostMetadata = directive.hostMetadata ?? [];
      for (const hd of hostDirectives ?? []) {
        if (hd.directive.localAlias !== undefined) {
          eagerlyBoundNames.add(rootBindingName(hd.directive.localAlias));
        }
      }

      // Build R3DirectiveMetadata for directive
      // Use a valid source span when there are host bindings (required by Angular's binding parser)
      const hasHostBindings =
        hostMetadata.length > 0 || hostBindings.length > 0 || hostListeners.length > 0;
      const typeSourceSpan = hasHostBindings
        ? createDummySourceSpan(filePath)
        : createEmptySourceSpan();

      const directiveMeta: R3DirectiveMetadata = {
        name: className,
        type: {
          value: o.variable(className),
          type: o.variable(className),
        },
        typeArgumentCount: classMeta?.typeParameters?.length ?? 0,
        typeSourceSpan,
        selector: selector || null,
        deps: deps,
        queries: buildQueriesMap(queries, content),
        viewQueries: buildQueriesMap(viewQueries, content),
        host: buildHostMetadata(hostMetadata, hostBindings, hostListeners, className, {
          filePath,
          sourceText: content,
          hostSpan: directive.hostSpan,
          hostProperties: directive.hostProperties,
          diagnostics: fileDiagnostics,
        }),
        lifecycle: {usesOnChanges: classMeta.usesOnChanges},
        inputs: buildInputsMap(inputs, content, (span) => sliceGuarded(s, span, guards)),
        outputs: buildOutputsMap(outputs),
        usesInheritance: classMeta.usesInheritance,
        controlCreate: classMeta.controlCreate
          ? {passThroughInput: classMeta.controlCreate.passThroughInput ?? null}
          : null,
        exportAs: directive.exportAs || null,
        providers: directive.providersSpan
          ? rawSlice(
              s,
              directive.providersSpan,
              guards,
              ctx.isClosureCompilerEnabled ? classMeta.decoratorFunctionSpans : undefined,
            )
          : null,
        isStandalone: standalone,
        hostDirectives: buildHostDirectives(hostDirectives),
        legacyOptionalChaining: ctx.legacyOptionalChaining,
      };

      // Compile directive
      let compileResult: R3CompiledExpression;

      try {
        if (compilationMode === 'partial') {
          compileResult = compileDeclareDirectiveFromMetadata(directiveMeta);
        } else {
          const bindingParser = makeBindingParser();
          compileResult = compileDirectiveFromMetadata(directiveMeta, sharedPool, bindingParser);
        }
      } catch (e) {
        file.pipelineError ??= e;
        continue;
      }

      // Generate factory
      const factoryRes = compileFactory(
        {
          name: className,
          type: {value: o.variable(className), type: o.variable(className)},
          typeArgumentCount: classMeta?.typeParameters?.length ?? 0,
          deps: deps,
          target: FactoryTarget.Directive,
        },
        compilationMode,
      );

      // Record compiled static fields
      compiledClass.fields.push({
        factory: factoryRes,
        def: {name: 'ɵdir', def: compileResult},
        coercionMembers: classMeta.coercionMembers,
      });
      ctx.tracer.count(Counter.DirectivesCompiled);
    }
    if (service) {
      decoratorsToEmit.push({
        decoratorName: service.decoratorName ?? 'Service',
        argsSpan: service.argsSpan ?? undefined,
      });

      const factoryRes = compileFactory(
        {
          name: className,
          type: {
            value: o.variable(className),
            type: o.variable(className),
          },
          typeArgumentCount: classMeta?.typeParameters?.length ?? 0,
          deps: [], // Intentional since services don't allow constructor DI.
          target: FactoryTarget.Service,
        },
        compilationMode,
      );

      const serviceMeta: R3ServiceMetadata = {
        name: className,
        type: {
          value: o.variable(className),
          type: o.variable(className),
        },
        typeArgumentCount: classMeta?.typeParameters?.length ?? 0,
        autoProvided: service.autoProvided,
        factory: service.factory ? rawSlice(s, service.factory.span, guards) : undefined,
      };

      const def =
        compilationMode === 'partial'
          ? compileDeclareServiceFromMetadata(serviceMeta)
          : compileService(serviceMeta, false);
      compiledClass.fields.push({
        factory: factoryRes,
        def: {name: 'ɵprov', def},
      });
      ctx.tracer.count(Counter.InjectablesCompiled);
    }

    if (injectable) {
      decoratorsToEmit.push({
        decoratorName: injectable.decoratorName ?? 'Injectable',
        argsSpan: injectable.argsSpan ?? undefined,
      });
      // 1. Generate ɵfac (Factory) if no other Angular class decorator is present.
      // Mirrors ngtsc's `InjectableDecoratorHandler`, which sets `needsFactory: !hasOtherAngularDecorator`
      // and runs before `NgModuleDecoratorHandler` so `@NgModule` + `@Injectable` emits `ɵprov`
      // followed by `ɵfac`, `ɵmod`, `ɵinj`.
      // https://github.com/angular/angular/blob/dea3241/packages/compiler-cli/src/ngtsc/annotations/src/injectable.ts#L140-L143
      const hasOtherAngularDecorator = !!(pipe || component || directive || ngModule || service);
      const factoryRes =
        !factoryGenerated && !hasOtherAngularDecorator
          ? compileFactory(
              {
                name: className,
                type: {
                  value: o.variable(className),
                  type: o.variable(className),
                },
                typeArgumentCount: classMeta?.typeParameters?.length ?? 0,
                deps: deps,
                target: FactoryTarget.Injectable,
              },
              compilationMode,
            )
          : null;

      const wrapProviderField = (field: nga.ProviderField) => ({
        expression: rawSlice(s, field.span, guards),
        forwardRef: field.isForwardRef ? ForwardRefHandling.Unwrapped : ForwardRefHandling.None,
      });

      // 2. Generate ɵprov (InjectableDef)
      const parsedDeps =
        injectable.deps && (injectable.useClass || injectable.useFactory)
          ? mapDeps(injectable.deps, s, guards)
          : undefined;

      const injectableMeta: R3InjectableMetadata = {
        name: className,
        type: {
          value: o.variable(className),
          type: o.variable(className),
        },
        typeArgumentCount: classMeta?.typeParameters?.length ?? 0,
        providedIn: injectable.providedIn
          ? wrapProviderField(injectable.providedIn)
          : {
              expression: o.literal(null),
              forwardRef: ForwardRefHandling.None,
            },
        deps: parsedDeps,
      };

      // Angular's `@Injectable` decorator evaluates arguments with a strict precedence order.
      // We mirror the `ngtsc` else-if chain here so `compileInjectable` picks the correct one.
      // https://github.com/angular/angular/blob/dea3241/packages/compiler-cli/src/ngtsc/annotations/src/injectable.ts#L328-L338
      if (injectable.useValue) {
        injectableMeta.useValue = wrapProviderField(injectable.useValue);
      } else if (injectable.useExisting) {
        injectableMeta.useExisting = wrapProviderField(injectable.useExisting);
      } else if (injectable.useClass) {
        injectableMeta.useClass = wrapProviderField(injectable.useClass);
      } else if (injectable.useFactory) {
        injectableMeta.useFactory = rawSlice(s, injectable.useFactory.span, guards);
      }

      const def =
        compilationMode === 'partial'
          ? compileDeclareInjectableFromMetadata(injectableMeta)
          : compileInjectable(injectableMeta, false);
      compiledClass.fields.push({
        factory: factoryRes,
        def: {name: 'ɵprov', def},
      });
      ctx.tracer.count(Counter.InjectablesCompiled);
    }

    if (ngModule) {
      if (!ctx.emitDeclarationOnly) {
        decoratorsToEmit.push({
          decoratorName: ngModule.decoratorName ?? 'NgModule',
          argsSpan: ngModule.argsSpan ?? undefined,
        });
      }
      factoryGenerated = true;
      compiledClass.ngModule = compileNgModuleDef(
        className,
        ngModule,
        deps,
        ctx,
        classes,
        classMeta,
        s,
        filePath,
        fileDiagnostics,
      );
      ctx.tracer.count(Counter.NgModulesCompiled);
    }

    let classMetadataStmt: o.Statement | null = null;
    if (decoratorsToEmit.length > 0 && ctx.supportTestBed !== false) {
      classMetadataStmt = buildSetClassMetadata(
        className,
        decoratorsToEmit,
        classMeta,
        s,
        perComponentDeferredDeps,
        ctx.complianceMode ?? false,
        ctx.isClosureCompilerEnabled ?? false,
        compilationMode,
      );
      compiledClass.classMetadataStmt = classMetadataStmt;
      for (const param of constructorParams ?? []) {
        if (!param.isTypeOnly && param.typeName != null) {
          const rootName = rootBindingName(param.typeName);
          if (!perComponentDeferredDeps.some((d) => d.symbolName === rootName)) {
            eagerlyBoundNames.add(rootName);
          }
        }
      }
    }

    const isVirtualFile = result.idKind === 'virtual';
    let debugInfoStmt: o.Statement | null = null;
    if (component && compilationMode !== 'partial') {
      debugInfoStmt = buildSetClassDebugInfo(
        className,
        isVirtualFile ? filePath : getProjectRelativePath(filePath, ctx),
        content,
        classMeta.nameSpan?.start ?? span.start,
        ctx.forbidOrphanComponents ?? false,
      );
      compiledClass.debugInfoStmt = debugInfoStmt;
    }

    if (hmrComponent !== null) {
      const hmrFilePath = isVirtualFile ? filePath : getHmrFilePath(filePath, ctx);
      const hmrMeta = extractHmrMetadata({
        className,
        filePath: hmrFilePath,
        classMeta,
        topLevelValueBindings: result.topLevelValueBindings ?? [],
        compiled: {
          definition: hmrComponent.definition,
          factory: {
            initializer: hmrComponent.factory.expression,
            statements: hmrComponent.factory.statements,
          },
          deferBlockMetadata: hmrComponent.defer,
          classMetadata: classMetadataStmt,
          debugInfo: debugInfoStmt,
        },
      });
      if (hmrMeta !== null) {
        compiledClass.hmrInitializerStmt = compileHmrInitializer(hmrMeta).toStmt();
      }
      if (ctx.hmrUpdateTarget === className) {
        const hmrUpdateModule =
          hmrMeta === null
            ? null
            : compileHmrUpdateModule({
                compiled: hmrComponent,
                className,
                hmrFilePath,
                filePath,
                idKind: result.idKind,
                format: result.format,
                classMeta,
                topLevelValueBindings: result.topLevelValueBindings ?? [],
                decorators: decoratorsToEmit,
                s,
                content,
                nameOffset: classMeta.nameSpan?.start ?? span.start,
                ctx,
              });
        return hmrUpdateModule;
      }
    }
  }
  return undefined;
}

/**
 * The `SerializeOutput` pass: prints and appends static fields and trailing statements for all
 * compiled classes, then the imports and shared constants at the top of the file.
 */
function serializeOutput(file: FileCompilation): void {
  const {
    ctx,
    filePath,
    content,
    s,
    result,
    printer,
    out,
    sharedPool,
    fileDiagnostics,
    compiledClasses,
    deferredOnlyNames,
    eagerlyBoundNames,
    eagerlyReferencedNames,
    eagerDependencyNames,
  } = file;
  const {classes, importsEnd, imports: importDeclarations} = result;
  for (const compiledClass of compiledClasses) {
    appendCompiledClass(compiledClass, out, printer, ctx);
  }

  for (const local of eagerDependencyNames) {
    eagerlyBoundNames.add(local);
    eagerlyReferencedNames.add(local);
    deferredOnlyNames.delete(local);
  }

  reportEagerlyImportedDeferredDependencies(
    fileDiagnostics,
    filePath,
    importDeclarations,
    classes,
    deferredOnlyNames,
    eagerlyReferencedNames,
  );
  const removedDecls = ctx.enableHmr
    ? new Set<nga.ImportDeclarationMetadata>()
    : removeDeferredImports(s, content, importDeclarations, deferredOnlyNames, eagerlyBoundNames);

  // Hoist the import statements written after another statement up to `importsEnd`, like ngtsc's
  // `ImportManager`, which rebuilds a file it adds imports to as its existing import statements
  // (`import` declarations and `import X = …`), the generated imports, then everything else. This
  // also keeps CommonJS / Closure downleveling from emitting a `const ... = require(...)` below a
  // statement that reads it. ngtsc adds no imports to a file whose classes are all `jit: true`, but
  // this emitter does (`getOrCreateNamespace` above), so the gate is a compiled class.
  // TODO: as with ngtsc's `isImportStatement`, `import X = Local.Y` moves above a later local
  // `namespace` / `enum` / class `Local` and then reads `undefined.Y` at runtime (for an enum, the
  // type-checked output also reports TS2450). Skipping aliases of local declarations would fix both.
  // https://github.com/angular/angular/blob/73911c8/packages/compiler-cli/src/ngtsc/translator/src/import_manager/import_typescript_transform.ts#L114-L148
  const hoistedImports: string[] = [];
  const isDts =
    result.format !== undefined ? result.format === 'dts' : isDeclarationFilePath(filePath);
  if (!isDts && compiledClasses.length > 0) {
    const lateImports = [
      ...importDeclarations.filter((decl) => !removedDecls.has(decl)),
      ...(result.importEqualsDeclarations ?? []),
    ]
      .filter((decl) => decl.span.start > importsEnd)
      .sort((a, b) => a.span.start - b.span.start);
    for (const decl of lateImports) {
      hoistedImports.push(s.slice(decl.span.start, decl.span.end));
      s.remove(decl.removalSpan.start, decl.removalSpan.end);
    }
  }

  const poolStatements =
    sharedPool.statements.length > 0
      ? '\n' +
        sharedPool.statements.map((stmt) => printer.printStatement(stmt, 0)).join('\n') +
        '\n'
      : '';

  const topOfFileStatements = [...hoistedImports, printer.getImportStatements(), poolStatements]
    .filter(Boolean)
    .join('\n');
  if (topOfFileStatements) {
    const prefix = importsEnd === 0 || content[importsEnd - 1] === '\n' ? '' : '\n';
    out.appendRight(importsEnd, prefix + topOfFileStatements + '\n');
  }
}

/**
 * The `GenerateTcb` pass, when optimizing: generates the file's type-check block and adds its
 * diagnostics to `file.fileDiagnostics`.
 */
async function generateTcb(file: FileCompilation, fileId: number): Promise<TcbResult | undefined> {
  const {ctx, filePath, content, result, templatesByClass, fileDiagnostics} = file;
  const {classes} = result;
  const analysis = getOrCreateFileAnalysis(ctx.fileCache, filePath);
  const tcbTargets =
    analysis.preparedTcbData !== undefined && analysis.sourceContent === content
      ? undefined
      : await buildTcbTargets(
          filePath,
          content,
          classes,
          templatesByClass,
          ctx.templateParseOptions,
          ctx.tcbConfig,
          {
            analyzer: ctx.analyzer,
            fileCache: ctx.fileCache,
            knownMetadata: ctx.metadataMap,
          },
          ctx.tracer,
        );
  return ctx.tracer.slice(
    SpanKind.GenerateTcb,
    () => {
      let prepared: ReturnType<typeof prepareTcbTargets>;
      if (tcbTargets === undefined) {
        prepared = analysis.preparedTcbData!;
      } else {
        prepared =
          tcbTargets.length > 0
            ? prepareTcbTargets(filePath, tcbTargets, content, ctx.tcbConfig, classes, ctx.tracer)
            : null;
        analysis.preparedTcbData = prepared;
        analysis.sourceContent = content;
      }
      const tcb = prepared
        ? (generateTcbCode(filePath, prepared, ctx.tcbConfig, result.namespaceAliasConflicts) ??
          undefined)
        : undefined;

      const returnTcb = tcb
        ? {...tcb, code: combineTcbContent(tcb, filePath, {sourceContent: content, classes})}
        : undefined;
      if (returnTcb) {
        analysis.tcb = returnTcb.code;
        ctx.tracer.count(Counter.TcbFilesGenerated);
      }

      if (tcb?.diagnostics && tcb.diagnostics.length > 0) {
        for (const diag of tcb.diagnostics) {
          let component: nga.ComponentMetadata | undefined;
          if (prepared?.typeCheckIdMap) {
            for (const [classKey, id] of prepared.typeCheckIdMap.entries()) {
              if (id === diag.typeCheckId) {
                const cls = classes.find(
                  (c) => makeClassKey(c.className, c.span.start) === classKey,
                );
                component = cls?.component ?? undefined;
                break;
              }
            }
          }

          fileDiagnostics.push(
            withTemplateDiagnosticLocation(component, filePath, {
              category: diag.category === OutOfBandDiagnosticCategory.Warning ? 0 : 1,
              code: diag.code ?? 8000,
              messageText: diag.message,
              sourceFilePath: diag.sourceFilePath,
              span: {start: diag.start, end: diag.end},
              relatedInformation: diag.relatedInformation?.map((rel) => ({
                messageText: rel.message,
                sourceFilePath: rel.sourceFilePath,
                span: {start: rel.start, end: rel.end},
              })),
            }),
          );
        }
      }
      return returnTcb;
    },
    fileId,
  );
}

interface CompiledNgModuleDef {
  factory: R3CompiledExpression;
  mod: R3CompiledExpression;
  inj: R3CompiledExpression;
  statements: o.Statement[];
}

interface CompiledClass {
  classMeta: nga.ClassMetadata;
  fields: Array<{
    factory: R3CompiledExpression | null;
    def: {name: string; def: R3CompiledExpression};
    coercionMembers?: string;
  }>;
  ngModule: CompiledNgModuleDef | null;
  classMetadataStmt: o.Statement | null;
  debugInfoStmt: o.Statement | null;
  hmrInitializerStmt: o.Statement | null;
}

function appendCompiledClass(
  compiled: CompiledClass,
  out: OutputSourceMapBuilder,
  printer: ExpressionPrinter,
  ctx: HybridCompilerContext,
): void {
  const {
    classMeta: {span},
    fields,
    ngModule,
    classMetadataStmt,
    debugInfoStmt,
    hmrInitializerStmt,
  } = compiled;

  for (const field of fields) {
    const compiledFactory = field.factory ? compileFactoryField(field.factory, printer, ctx) : '';
    const defIsPure =
      field.def.def.expression instanceof o.InvokeFunctionExpr && field.def.def.expression.pure;
    const compiledDef = createStaticField(
      field.def.name,
      printer.print(field.def.def.expression),
      printer.emitTypes ? printer.printType(field.def.def.type) : null,
      defIsPure,
      ctx.isClosureCompilerEnabled,
    );
    out.appendLeft(span.end - 1, compiledFactory + compiledDef + (field.coercionMembers ?? ''));
  }

  let ngModuleStatements = '';
  if (ngModule !== null) {
    const compiledFac = compileFactoryField(ngModule.factory, printer, ctx);
    const modIsPure =
      ngModule.mod.expression instanceof o.InvokeFunctionExpr && ngModule.mod.expression.pure;
    const compiledMod = createStaticField(
      'ɵmod',
      printer.print(ngModule.mod.expression),
      printer.emitTypes ? printer.printType(ngModule.mod.type) : null,
      modIsPure,
      ctx.isClosureCompilerEnabled,
    );
    if (ngModule.statements.length > 0) {
      ngModuleStatements = ngModule.statements
        .map((stmt) => printer.printStatement(stmt, 0))
        .join('\n');
    }
    const injIsPure =
      ngModule.inj.expression instanceof o.InvokeFunctionExpr && ngModule.inj.expression.pure;
    const compiledInj = createStaticField(
      'ɵinj',
      printer.print(ngModule.inj.expression),
      printer.emitTypes ? printer.printType(ngModule.inj.type) : null,
      injIsPure,
      ctx.isClosureCompilerEnabled,
    );
    out.appendLeft(span.end - 1, compiledFac + compiledMod + compiledInj);
  }

  if (classMetadataStmt !== null) {
    const emitOutsideClass =
      ctx.compilationMode === 'partial' ||
      !!ctx.complianceMode ||
      !!compiled.classMeta.hasNonAngularClassDecorators;
    const metadata = printSetClassMetadata(classMetadataStmt, printer, emitOutsideClass);
    if (emitOutsideClass) {
      out.appendRight(span.end, '\n' + metadata);
    } else {
      out.appendLeft(span.end - 1, metadata);
    }
  }

  if (debugInfoStmt !== null) {
    out.appendRight(span.end, '\n' + printer.printStatement(debugInfoStmt, 0));
  }

  // ngtsc appends the initializer to the `ɵcmp` statements, after `ɵsetClassMetadata` and
  // `ɵsetClassDebugInfo`.
  // https://github.com/angular/angular/blob/e3ac727/packages/compiler-cli/src/ngtsc/annotations/common/src/util.ts#L427-L439
  if (hmrInitializerStmt !== null) {
    out.appendRight(span.end, '\n' + printer.printStatement(hmrInitializerStmt, 0));
  }

  // The NgModule side-effect statements (`ɵɵsetNgModuleScope`, `ɵɵregisterNgModuleType`)
  // must be emitted AFTER `ɵsetClassMetadata`. The reference compiler unshifts the class
  // metadata statement to the front of these statements before emission.
  // https://github.com/angular/angular/blob/83622ee/packages/compiler-cli/src/ngtsc/annotations/ng_module/src/handler.ts#L1007-L1014
  if (ngModuleStatements) {
    out.appendRight(span.end, '\n' + ngModuleStatements + '\n');
  }
}

interface DecoratorMetadata {
  decoratorName: string;
  argsSpan?: nga.SpanMetadata;
  preservedDecoratorProperties?: nga.SpanMetadata[];
  resourceOverride?: {
    inlineStyles: string[];
    inlineTemplate: string | null;
    stripStyleFields: boolean;
  };
}

/**
 * Rebuild a `@Component({...})` decorator's argument object with external resources inlined, so
 * `ɵsetClassMetadata` records the loaded `template`/`styles` rather than
 * `templateUrl`/`styleUrls`/`styleUrl`/`styles`. Mirrors the reference's `transformDecoratorResources`:
 * https://github.com/angular/angular/blob/83622ee/packages/compiler-cli/src/ngtsc/annotations/component/src/resources.ts#L587
 *
 * Non-resource properties are sliced verbatim from the original source (via spans recorded in Rust,
 * avoiding a TS re-parse); the regenerated `template` then `styles` are appended at the end — matching
 * the reference's `Map.delete`/`Map.set` field ordering.
 */
function inlineDecoratorResources(
  preservedProperties: nga.SpanMetadata[],
  override: NonNullable<DecoratorMetadata['resourceOverride']>,
  s: MagicString,
  guards: nga.SpanMetadata[],
  functionSpans?: nga.SpanMetadata[],
): string {
  const props = preservedProperties.map((span) => sliceGuarded(s, span, guards, functionSpans));
  if (override.inlineTemplate !== null) {
    props.push(`template: ${stringifyAscii(override.inlineTemplate)}`);
  }
  if (override.stripStyleFields) {
    const styles = override.inlineStyles.filter((style) => style.trim().length > 0);
    if (styles.length > 0) {
      props.push(`styles: [${styles.map((style) => stringifyAscii(style)).join(', ')}]`);
    }
  }
  return `{\n  ${props.join(',\n  ')}\n}`;
}

function stringifyAscii(value: string): string {
  return JSON.stringify(value).replace(
    /[\u007f-\uffff]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'),
  );
}

/** Mirrors `FORWARD_REFERENCE_GUARD` in `ng-analyze/src/analyzer/mod.rs`. */
const FORWARD_REFERENCE_GUARD = '// @ts-ignore\n';

interface SourceInsertion {
  position: number;
  text: string;
}

const signalDebugNameInsertionsBySource = new WeakMap<MagicString, SourceInsertion[]>();

/**
 * Give each signal-creating call the analyzer found its implicit `debugName`.
 */
function insertSignalDebugNames(
  s: MagicString,
  insertions: nga.SignalDebugNameMetadata[] | undefined,
  emitTypes: boolean,
): void {
  if (!insertions || insertions.length === 0) return;
  // Note: we diverge from ngtsc with the `as []` as opposed to adding a `@ts-ignore`.
  const recorded: SourceInsertion[] = [];
  for (const insertion of insertions) {
    const debugName = `{ debugName: ${JSON.stringify(insertion.debugName)} }`;
    const separator = insertion.needsSeparator ? ', ' : '';
    let text: string;
    if (insertion.intoOptions) {
      text = `...(ngDevMode ? ${debugName} : /* istanbul ignore next */ {})${separator}`;
    } else {
      const devArgs = insertion.prependUndefined ? `undefined, ${debugName}` : debugName;
      const spread = `...(ngDevMode ? [${devArgs}] : /* istanbul ignore next */ [])`;
      text = emitTypes ? `${separator}${spread} as []` : `${separator}/* @ts-ignore */ ${spread}`;
    }
    s.appendLeft(insertion.position, text);
    recorded.push({position: insertion.position, text});
  }
  if (recorded.length > 0) {
    signalDebugNameInsertionsBySource.set(s, recorded);
  }
}

/**
 * Slice `span` from the original source, with a `// @ts-ignore` line right before each identifier
 * in `guards` (`ClassMetadata.laterDeclarationReferences`) and any implicit signal `debugName`
 * insertions that fall inside it (mirroring ngtsc, where `signalMetadataTransform` runs on the
 * `SourceFile` after `ivyTransformFactory` has already re-emitted decorator expressions into
 * `ɵcmp`/`ɵdir` and `ɵsetClassMetadata`:
 * https://github.com/angular/angular/blob/83622ee/packages/compiler-cli/src/ngtsc/core/src/compiler.ts#L879-L880).
 */
function sliceGuarded(
  s: MagicString | string,
  span: nga.SpanMetadata,
  guards: nga.SpanMetadata[],
  functionSpans?: nga.SpanMetadata[],
): string {
  const source = typeof s === 'string' ? s : s.original;
  const insertions: SourceInsertion[] = [];
  if (functionSpans) {
    for (const fnSpan of functionSpans) {
      if (
        fnSpan.start >= span.start &&
        fnSpan.end <= span.end &&
        !(fnSpan.start === span.start && fnSpan.end === span.end)
      ) {
        insertions.push({position: fnSpan.start, text: '('});
        insertions.push({position: fnSpan.end, text: ')'});
      }
    }
  }
  if (typeof s !== 'string') {
    const debugInsertions = signalDebugNameInsertionsBySource.get(s);
    if (debugInsertions !== undefined) {
      for (const ins of debugInsertions) {
        if (ins.position >= span.start && ins.position < span.end) {
          insertions.push(ins);
        }
      }
    }
  }
  const seenGuards = new Set<number>();
  for (const guard of guards) {
    if (guard.start >= span.start && guard.start < span.end && !seenGuards.has(guard.start)) {
      seenGuards.add(guard.start);
      insertions.push({position: guard.start, text: FORWARD_REFERENCE_GUARD});
    }
  }
  if (insertions.length === 0) {
    return source.slice(span.start, span.end);
  }
  insertions.sort((a, b) => a.position - b.position);
  let result = '';
  let cursor = span.start;
  for (const ins of insertions) {
    result += source.slice(cursor, ins.position) + ins.text;
    cursor = ins.position;
  }
  return result + source.slice(cursor, span.end);
}

/**
 * `sliceGuarded` wrapped for the output AST, remembering `span` so HMR can tell which identifier
 * reads the emitted text contains.
 */
function rawSlice(
  s: MagicString | string,
  span: nga.SpanMetadata,
  guards: nga.SpanMetadata[],
  functionSpans?: nga.SpanMetadata[],
): o.WrappedNodeExpr<RawSource> {
  return new o.WrappedNodeExpr(new RawSource(sliceGuarded(s, span, guards, functionSpans), [span]));
}

/**
 * Build the `{ type: <Identifier>, args: [...] }` metadata object for a single decorator, slicing
 * the decorator's argument list verbatim from the original source (mirroring ngtsc, which re-emits
 * the original argument nodes), or using pre-rendered argsString when generic type arguments are stripped.
 * https://github.com/angular/angular/blob/83622ee/packages/compiler-cli/src/ngtsc/annotations/common/src/metadata.ts#L196-L220
 */
function buildDecoratorMetadataExpr(
  name: string,
  argsSpan: nga.SpanMetadata | undefined,
  argsString: string | undefined,
  s: MagicString,
  guards: nga.SpanMetadata[],
): o.Expression {
  const props: {key: string; value: o.Expression; quoted: boolean}[] = [
    {key: 'type', value: o.variable(name), quoted: false},
  ];
  const argsStr = argsString ?? (argsSpan != null ? sliceGuarded(s, argsSpan, guards) : null);
  if (argsStr != null) {
    // Wrap the raw multi-argument string (e.g. `'alias', { transform }`) inside a single RawSource
    // element. When printed inside literalArr, this directly emits a valid multi-element JS array.
    // A pre-rendered `argsString` only differs from the span's text by stripped type arguments,
    // which contain no value reads, so the span still describes it for HMR.
    props.push({
      key: 'args',
      value: o.literalArr([
        new o.WrappedNodeExpr(new RawSource(argsStr, argsSpan != null ? [argsSpan] : [])),
      ]),
      quoted: false,
    });
  }
  return o.literalMap(props);
}

/**
 * Build the structured constructor-parameter metadata (3rd `ɵsetClassMetadata` argument), or
 * `null` when the class has no constructor. `@angular/compiler` turns this into the `() => [...]`
 * arrow function, emitting `type: undefined` for a `null` type and omitting the `decorators` key
 * for a `null` decorator list.
 * https://github.com/angular/angular/blob/83622ee/packages/compiler-cli/src/ngtsc/annotations/common/src/metadata.ts#L81-L89
 */
function buildCtorParametersExpr(
  constructorParams: nga.ConstructorParamMetadata[] | undefined,
  s: MagicString,
): R3ClassMetadataCtorParameter[] | null {
  if (constructorParams == null) {
    return null;
  }
  return constructorParams.map((param) => {
    const typeName = param.isTypeOnly ? undefined : param.typeName;
    let decorators: o.Expression | null = null;
    if (param.decorators.length > 0) {
      const ngDecorators = param.decorators
        .filter((d) => d.isAngular)
        .map((d) => buildDecoratorMetadataExpr(d.name, d.argsSpan, d.argsString, s, []));
      decorators = o.literalArr(ngDecorators);
    }
    return {
      type: typeName == null ? null : o.variable(typeName),
      decorators,
      // Ask the compiler for a `@ts-ignore` only when the analyzer emitted a reference it could
      // not resolve to a value declaration. Those are the references that make `tsc` fail on the
      // emitted metadata (TS2339/TS2693/TS2708) even though they are fine at runtime.
      suppressTypeErrors: typeName != null && !param.isValueVerified,
    };
  });
}

/**
 * Build the `() => [...]` callback assigned to `static ctorParameters` on `jit: true` classes,
 * mirroring `ngtsc`'s `createCtorParametersClassProperty` in `downlevel_decorators_transform.ts`:
 * primitive/built-in parameter types emit their boxed constructors (`String`, `Boolean`, `Number`,
 * `Object`, `Array`, `Function`), and untyped, undecorated parameters emit `null`.
 * https://github.com/angular/angular/blob/83622ee/packages/compiler-cli/src/ngtsc/transform/jit/src/downlevel_decorators_transform.ts#L108-L154
 */
function buildJitCtorParametersExpr(
  constructorParams: nga.ConstructorParamMetadata[],
  s: MagicString,
): o.Expression {
  const params = constructorParams.map((param): o.Expression => {
    const ngDecorators = param.decorators
      .filter((d) => d.isAngular)
      .map((d) => buildDecoratorMetadataExpr(d.name, d.argsSpan, d.argsString, s, []));

    if (!param.hasType && ngDecorators.length === 0) {
      return o.literal(null);
    }

    const valueRefTypeName = param.isTypeOnly ? undefined : param.typeName;
    const resolvedTypeName = valueRefTypeName ?? param.jitTypeName;
    const typeProp = new o.LiteralMapPropertyAssignment(
      'type',
      resolvedTypeName == null ? o.literal(undefined) : o.variable(resolvedTypeName),
      /* quoted */ false,
    );

    if (valueRefTypeName != null && !param.isValueVerified) {
      typeProp.leadingComments = [o.leadingComment('@ts-ignore', true, true)];
    }

    const entries: o.LiteralMapEntry[] = [typeProp];
    if (ngDecorators.length > 0) {
      entries.push(
        new o.LiteralMapPropertyAssignment('decorators', o.literalArr(ngDecorators), false),
      );
    }
    return new o.LiteralMapExpr(entries);
  });

  return o.arrowFn([], o.literalArr(params), o.DYNAMIC_TYPE);
}

/**
 * Construct the property-decorator map (4th `ɵsetClassMetadata` argument), or `null` when no member
 * carries a decorator. Members with only non-Angular decorators still appear with an empty array.
 * https://github.com/angular/angular/blob/83622ee/packages/compiler-cli/src/ngtsc/annotations/common/src/metadata.ts#L91-L147
 */
function buildPropDecoratorsExpr(
  classMeta: nga.ClassMetadata,
  s: MagicString,
  className: string,
  guards: nga.SpanMetadata[],
  isJit: boolean,
): o.Expression | null {
  const {memberDecorators, inputs, outputs, queries, viewQueries} = classMeta;
  const propMap = new Map<
    string,
    {key: string; quoted: boolean; offset: number; decorators: o.Expression[]}
  >();

  function getOrCreateEntry(key: string, quoted: boolean, offset = Infinity) {
    let entry = propMap.get(key);
    if (!entry) {
      entry = {key, quoted, offset, decorators: []};
      propMap.set(key, entry);
    } else if (offset < entry.offset) {
      entry.offset = offset;
    }
    return entry;
  }

  // 1. Decorator-based members from AST
  const seenMemberNames =
    !isJit && memberDecorators && memberDecorators.length > 1 ? new Set<string>() : null;
  const duplicateNames: string[] = [];
  if (memberDecorators) {
    for (const member of memberDecorators) {
      if (isJit && member.isStringLiteral) {
        continue;
      }
      if (seenMemberNames !== null) {
        if (seenMemberNames.has(member.propertyName)) {
          duplicateNames.push(member.propertyName);
          continue;
        }
        seenMemberNames.add(member.propertyName);
      }
      const ngDecorators = member.decorators
        .filter((d) => d.isAngular)
        .map((d) => buildDecoratorMetadataExpr(d.name, d.argsSpan, d.argsString, s, guards));
      if (isJit && ngDecorators.length === 0) {
        continue;
      }
      const offset = member.decorators[0]?.decoratorSpan?.start;
      const entry = getOrCreateEntry(member.propertyName, member.isStringLiteral, offset);
      if (isJit) {
        entry.decorators = ngDecorators;
      } else {
        entry.decorators.push(...ngDecorators);
      }
    }
  }

  if (duplicateNames.length > 0) {
    // This should theoretically never happen, because the only way to have duplicate instance
    // member names is getter/setter pairs and decorators cannot appear in both a getter and the
    // corresponding setter.
    // https://github.com/angular/angular/blob/83622ee/packages/compiler-cli/src/ngtsc/annotations/common/src/metadata.ts#L133-L143
    throw new Error(
      `Duplicate decorated properties found on class '${className}': ` + duplicateNames.join(', '),
    );
  }

  // 2. Signal inputs (including model() inputs)
  for (const input of inputs) {
    if (!input.isSignal) continue;
    const entry = getOrCreateEntry(
      input.name,
      input.isLiteral,
      input.propertySpan?.start ?? input.decoratorSpan?.start,
    );
    const inputOptionsProps: {key: string; value: o.Expression; quoted: boolean}[] = [
      {key: 'isSignal', value: o.literal(true), quoted: false},
      {key: 'alias', value: o.literal(input.alias ?? input.name), quoted: false},
      {key: 'required', value: o.literal(input.required), quoted: false},
    ];
    entry.decorators.push(
      o.literalMap([
        {key: 'type', value: new o.ExternalExpr(R3Identifiers.inputDecorator), quoted: false},
        {key: 'args', value: o.literalArr([o.literalMap(inputOptionsProps)]), quoted: false},
      ]),
    );
  }

  // 3. Signal outputs and model() outputs
  for (const output of outputs) {
    if (!output.isSignal) continue;
    const entry = getOrCreateEntry(
      output.name,
      false,
      output.propertySpan?.start ?? output.decoratorSpan?.start,
    );
    entry.decorators.push(
      o.literalMap([
        {key: 'type', value: new o.ExternalExpr(R3Identifiers.outputDecorator), quoted: false},
        {key: 'args', value: o.literalArr([o.literal(output.alias ?? output.name)]), quoted: false},
      ]),
    );
  }

  // 4. Signal queries and view queries
  const allSignalQueries = [...(queries ?? []), ...(viewQueries ?? [])].filter((q) => q.isSignal);
  for (const query of allSignalQueries) {
    const entry = getOrCreateEntry(
      query.propertyName,
      false,
      query.propertySpan?.start ?? query.predicateSpan.start,
    );
    const queryIdentifier = query.isView
      ? query.first
        ? R3Identifiers.viewChildDecorator
        : R3Identifiers.viewChildrenDecorator
      : query.first
        ? R3Identifiers.contentChildDecorator
        : R3Identifiers.contentChildrenDecorator;

    const predicateStr = s.original.slice(query.predicateSpan.start, query.predicateSpan.end);
    let predicateExpr: o.Expression = new o.WrappedNodeExpr(
      new RawSource(predicateStr, [query.predicateSpan]),
    );
    // AOT `ɵsetClassMetadata` (`memberMetadataFromSignalQuery`) wraps non-string locators in
    // `forwardRef`. JIT `static propDecorators` (`queryFunctionsTransforms`) passes the predicate
    // through unchanged, so only re-wrap when `ng-analyze` unwrapped a user-written `forwardRef`.
    if (!query.predicateSelectors && (!isJit || query.isForwardRef)) {
      const prefixBeforePredicate = s.original.slice(
        query.propertySpan?.start ?? classMeta.span.start,
        query.predicateSpan.start,
      );
      const isBareForwardRef =
        query.isForwardRef &&
        /(?<![.\w$])forwardRef\s*(?:<[\s\S]*?>)?\s*\(/.test(prefixBeforePredicate);
      const forwardRefFn = isBareForwardRef
        ? o.variable('forwardRef')
        : new o.ExternalExpr(R3Identifiers.forwardRef);
      predicateExpr = forwardRefFn.callFn([new o.ArrowFunctionExpr([], predicateExpr)]);
    }

    const queryOptionsEntries: o.LiteralMapEntry[] = [];
    if (query.optionsSpan) {
      // TODO(cleanup): `laterDeclarationReferences` only covers decorator arguments, so a signal
      // query's options naming a later declaration is unguarded and fails `tsc` inside the static
      // block. Type arguments are pre-stripped (`optionsString`) since they may name class type
      // parameters (TS2302); they contain no value reads, so the span still describes it for HMR.
      const optionsStr =
        query.optionsString ?? s.original.slice(query.optionsSpan.start, query.optionsSpan.end);
      queryOptionsEntries.push(
        new o.LiteralMapSpreadAssignment(
          new o.WrappedNodeExpr(new RawSource(optionsStr, [query.optionsSpan])),
        ),
      );
    }
    queryOptionsEntries.push(
      new o.LiteralMapPropertyAssignment('isSignal', o.literal(true), false),
    );

    entry.decorators.push(
      o.literalMap([
        {key: 'type', value: new o.ExternalExpr(queryIdentifier), quoted: false},
        {
          key: 'args',
          value: o.literalArr([predicateExpr, new o.LiteralMapExpr(queryOptionsEntries)]),
          quoted: false,
        },
      ]),
    );
  }

  if (propMap.size === 0) {
    return null;
  }

  const entries = [...propMap.values()]
    .sort((a, b) => a.offset - b.offset)
    .map((entry) => ({
      key: entry.key,
      quoted: entry.quoted,
      value: o.literalArr(entry.decorators),
    }));

  return o.literalMap(entries);
}

// TODO: Remove once ngp is the default compiler (sorting class decorators in source order for
// `ɵsetClassMetadata` is only needed for syntactic parity with ngtsc).
function getDecoratorSourceOffset(
  dec: DecoratorMetadata,
  classMeta: nga.ClassMetadata,
  source: string,
): number {
  if (dec.argsSpan != null) {
    return dec.argsSpan.start;
  }
  const classHeaderEnd = classMeta.nameSpan?.start ?? classMeta.span.end;
  const prefix = `@${dec.decoratorName}`;
  for (const r of classMeta.removalSpans) {
    if (r.start >= classHeaderEnd) {
      continue;
    }
    const trimmed = source.slice(r.start, r.end).trimStart();
    if (!trimmed.startsWith(prefix)) {
      continue;
    }
    const after = trimmed.slice(prefix.length);
    if (after.length === 0 || /^[\s(<]/.test(after)) {
      return r.start;
    }
  }
  return 0;
}

/** The `ɵsetClassMetadata(...)` statement for a class (not yet printed). */
function buildSetClassMetadata(
  className: string,
  decorators: DecoratorMetadata[],
  classMeta: nga.ClassMetadata,
  s: MagicString,
  deferredDeps: R3DeferPerComponentDependency[] = [],
  complianceMode: boolean = false,
  isClosureCompilerEnabled: boolean = false,
  compilationMode: CompilationMode,
): o.Statement {
  const guards = complianceMode ? [] : classMeta.laterDeclarationReferences;
  const functionSpans = isClosureCompilerEnabled ? classMeta.decoratorFunctionSpans : undefined;
  const sortedDecorators =
    decorators.length > 1
      ? [...decorators].sort(
          (a, b) =>
            getDecoratorSourceOffset(a, classMeta, s.original) -
            getDecoratorSourceOffset(b, classMeta, s.original),
        )
      : decorators;
  const decoratorObjs = sortedDecorators.map(
    ({decoratorName, argsSpan, preservedDecoratorProperties, resourceOverride}) => {
      const props: {key: string; value: o.Expression; quoted: boolean}[] = [
        {key: 'type', value: o.variable(decoratorName), quoted: false},
      ];

      if (argsSpan != null) {
        const inlineResources = resourceOverride && preservedDecoratorProperties;
        let argsStr = inlineResources
          ? inlineDecoratorResources(
              preservedDecoratorProperties,
              resourceOverride,
              s,
              guards,
              functionSpans,
            )
          : sliceGuarded(s, argsSpan, guards, functionSpans);
        if (complianceMode) {
          // Match Angular compliance test formatting for single-line decorator object literals.
          argsStr = argsStr
            .replace(/^(\s*)\{([^\s])/, '$1{ $2')
            .replace(/([^\s])\}(\s*)$/, '$1 }$2');
        }
        props.push({
          key: 'args',
          value: o.literalArr([
            new o.WrappedNodeExpr(
              new RawSource(argsStr, inlineResources ? preservedDecoratorProperties : [argsSpan]),
            ),
          ]),
          quoted: false,
        });
      }

      return o.literalMap(props);
    },
  );

  const ctorParameters = buildCtorParametersExpr(classMeta.constructorParams, s);
  const classMetadata = {
    type: o.variable(className),
    decorators: o.literalArr(decoratorObjs),
    ctorParameters:
      compilationMode === 'partial' && ctorParameters !== null
        ? compileCtorParameters(ctorParameters, true)
        : ctorParameters,
    propDecorators: buildPropDecoratorsExpr(classMeta, s, className, guards, false),
  };
  return compilationMode === 'partial'
    ? compileComponentDeclareClassMetadata(classMetadata, deferredDeps).toStmt()
    : compileComponentClassMetadata(classMetadata, deferredDeps).toStmt();
}

/**
 * Prints a `ɵsetClassMetadata` statement: as a trailing statement after the class declaration
 * (in compliance mode or when non-Angular class decorators are present), or as a static block
 * inside the class otherwise.
 */
function printSetClassMetadata(
  statement: o.Statement,
  printer: ExpressionPrinter,
  emitOutsideClass: boolean = false,
): string {
  if (emitOutsideClass || !(statement instanceof o.ExpressionStatement)) {
    return printer.printStatement(statement, 0);
  }
  const stmts = stripIife(statement.expr);
  const printedStmt = stmts.map((stmt) => printer.printStatement(stmt, 2)).join('\n');
  return createStaticBlock(printedStmt);
}

function createStaticBlock(statement: string): string {
  return `  static {\n${statement}\n  }\n`;
}

/**
 * https://github.com/angular/angular/blob/c1829f6/packages/compiler-cli/src/ngtsc/util/src/path.ts#L29-L48
 */
function getProjectRelativePath(filePath: string, ctx: HybridCompilerContext): string | null {
  const rootDirs =
    ctx.rootDirs && ctx.rootDirs.length > 0 ? ctx.rootDirs : ctx.rootDir ? [ctx.rootDir] : [];
  let shortest: string | null = null;
  for (const rootDir of rootDirs) {
    if (!rootDir) continue;
    const rel = path.posix.relative(rootDir, filePath);
    if (!rel.startsWith('..') && !path.posix.isAbsolute(rel)) {
      if (shortest === null || rel.length < shortest.length) {
        shortest = rel;
      }
    }
  }
  return shortest;
}

/**
 * `getProjectRelativePath` for an ID of either kind. A `'virtual'` ID is opaque and has no path
 * to relativize, so it is returned as is.
 */
function getProjectRelativeId(
  id: string,
  idKind: nga.IdKind | undefined,
  ctx: HybridCompilerContext,
): string | null {
  return idKind === 'virtual' ? id : getProjectRelativePath(id, ctx);
}

/**
 * The path that identifies a component to the HMR runtime: project-relative through the
 * configured root directories, else the file name itself (ngtsc's
 * `getProjectRelativePath(...) || getCanonicalFileName(...)`).
 */
function getHmrFilePath(filePath: string, ctx: HybridCompilerContext): string {
  return getProjectRelativePath(filePath, ctx) ?? filePath;
}

/**
 * Project-relative path used to compute Closure `goog.getMsg` message variable names. Matches
 * ngtsc's selection of the rootDir producing the shortest relative path without a leading slash.
 */
function getRelativeContextFilePath(filePath: string, ctx: HybridCompilerContext): string {
  return (getProjectRelativePath(filePath, ctx) ?? filePath).replace(/^\/+/, '');
}

/** The `ɵsetClassDebugInfo(...)` statement for a component (not yet printed). */
function buildSetClassDebugInfo(
  className: string,
  relativeFilePath: string | null,
  content: string,
  nameOffset: number,
  forbidOrphanRendering: boolean,
): o.Statement {
  const debugInfo: R3ClassDebugInfo = {
    type: o.variable(className),
    className: o.literal(className),
    filePath: relativeFilePath !== null ? o.literal(relativeFilePath) : null,
    // 1-based line number of the class name, matching ngtsc's
    // `srcFile.getLineAndCharacterOfPosition(clazz.name.pos).line + 1`.
    lineNumber: o.literal(relativeFilePath !== null ? lineNumberAtOffset(content, nameOffset) : 0),
    forbidOrphanRendering,
  };
  return compileClassDebugInfo(debugInfo).toStmt();
}

/** What a component compiled to, as far as HMR needs it. */
interface HmrComponentCompilation {
  meta: R3ComponentMetadata<R3TemplateDependency>;
  bindingParser: BindingParser;
  definition: R3CompiledExpression;
  factory: R3CompiledExpression;
  defer: R3ComponentDeferMetadata;
}

interface HmrUpdateModuleOptions {
  compiled: HmrComponentCompilation;
  className: string;
  /** The component's path as the HMR runtime identifies it (`getHmrFilePath`). */
  hmrFilePath: string;
  filePath: string;
  idKind?: nga.IdKind;
  format?: nga.ModuleFormat;
  classMeta: nga.ClassMetadata;
  topLevelValueBindings: readonly string[];
  decorators: DecoratorMetadata[];
  s: MagicString;
  content: string;
  /** Offset of the class name, for `ɵsetClassDebugInfo`'s line number. */
  nameOffset: number;
  ctx: HybridCompilerContext;
}

function compileHmrUpdateModule(options: HmrUpdateModuleOptions): string | null {
  const {compiled, className, hmrFilePath, filePath, classMeta, decorators, s, content, ctx} =
    options;
  const pool = new ConstantPool(ctx.isClosureCompilerEnabled);
  const definition = compileComponentFromMetadata(compiled.meta, pool, compiled.bindingParser);
  // The update callback replaces `ɵsetClassMetadata` outright, so it never defers dependencies.
  const classMetadata =
    decorators.length > 0 && ctx.supportTestBed !== false
      ? buildSetClassMetadata(
          className,
          decorators,
          classMeta,
          s,
          [],
          ctx.complianceMode,
          ctx.isClosureCompilerEnabled,
          'full',
        )
      : null;
  const debugInfo = buildSetClassDebugInfo(
    className,
    options.idKind === 'virtual' ? filePath : getProjectRelativePath(filePath, ctx),
    content,
    options.nameOffset,
    ctx.forbidOrphanComponents ?? false,
  );
  const hmrMeta = extractHmrMetadata({
    className,
    filePath: hmrFilePath,
    classMeta,
    topLevelValueBindings: options.topLevelValueBindings,
    compiled: {
      definition,
      factory: {initializer: compiled.factory.expression, statements: compiled.factory.statements},
      deferBlockMetadata: compiled.defer,
      classMetadata,
      debugInfo,
    },
  });
  if (hmrMeta === null) {
    return null;
  }
  // `compileResults` shape: the factory, then the definition carrying the metadata and debug
  // info statements.
  // https://github.com/angular/angular/blob/e3ac727/packages/compiler-cli/src/ngtsc/annotations/common/src/util.ts#L417-L457
  const statements = [...definition.statements];
  if (classMetadata !== null) {
    statements.push(classMetadata);
  }
  statements.push(debugInfo);
  return getHmrUpdateDeclaration(
    [
      {
        name: 'ɵfac',
        initializer: compiled.factory.expression,
        statements: compiled.factory.statements,
      },
      {name: 'ɵcmp', initializer: definition.expression, statements},
    ],
    pool.statements,
    hmrMeta,
    filePath,
    options.format,
  );
}

/**
 * How a deferrable dependency is named and reached, taken from the `import` declaration the
 * consuming file already has for it rather than from the declaration that import resolves to.
 *
 * Uses the specifier's exported name (`{Cmp as Alias}` -> `Cmp`), or the local binding for default
 * imports (since `symbolName` doubles as the `ɵsetClassMetadataAsync` callback parameter, where
 * `default` is a reserved word). Returns `null` when not bound by a named/default import; callers
 * must then treat the dependency as eager and keep its static import.
 *
 * TODO(parity): ngtsc can defer a namespace-imported dependency (`ns.Cmp`) via
 * `getImportOfNamespacedIdentifier`; the analyzer currently reports `localAlias` as `"ns.Cmp"`,
 * which matches no import binding, so namespace-imported dependencies stay eager.
 */
function deferredImportOf(
  ref: nga.ReferenceMetadata,
  importsByBinding: ReadonlyMap<string, nga.ImportDeclarationMetadata>,
): R3DeferPerComponentDependency | null {
  const local = ref.localAlias;
  if (local === undefined) {
    return null;
  }
  const decl = importsByBinding.get(local);
  const binding = decl?.bindings.find((b) => b.local === local);
  if (decl === undefined || binding === undefined || binding.imported === undefined) {
    return null;
  }
  const isDefaultImport = binding.imported === 'default';
  return {
    symbolName: isDefaultImport ? local : binding.imported,
    importPath: decl.specifier,
    isDefaultImport,
  };
}

/**
 * Deduplication key for component-wide deferrable dependencies. Includes `importPath` because
 * aliased imports of same-named exports from different modules share a `symbolName`. Unlike
 * ngtsc's `symbolName`-keyed `uniqueDeps` (applied only inside `ɵsetClassMetadataAsync`), this
 * list also feeds the defer resolver, which never deduplicates, so anything dropped loses its
 * loader:
 * https://github.com/angular/angular/blob/5b525f9/packages/compiler/src/render3/view/compiler.ts#L786-L803
 */
function deferredDepKey(importPath: string, symbolName: string): string {
  // A tuple rather than a delimited string: a module specifier may contain any character.
  return JSON.stringify([importPath, symbolName]);
}

function compileNgModuleDef(
  className: string,
  ngModule: nga.NgModuleMetadata,
  deps: any,
  ctx: HybridCompilerContext,
  classes: nga.ClassMetadata[] = [],
  classMeta?: nga.ClassMetadata,
  content?: MagicString | string,
  filePath?: string,
  diagnostics?: nga.NgDiagnostic[],
): CompiledNgModuleDef {
  const {optimize, emitDeclarationOnly, compilationMode} = ctx;
  const {declarations, imports, injectorImports, exports, bootstrap} = ngModule;
  const sourceText = typeof content === 'string' ? content : content?.original;

  const mapToVarArr = (names: nga.ReferenceMetadata[] | undefined) =>
    names ? o.literalArr(names.map((d) => refToExpression(d))) : null;

  const mapToRefs = (names: nga.ReferenceMetadata[] | undefined) =>
    names
      ? names.map((ref) => ({
          value: refToExpression(ref),
          type: refToTypeExpression(ref),
        }))
      : [];

  // LOCAL compilation mode emits NgModule imports/exports/declarations/bootstrap VERBATIM,
  // as `WrappedNodeExpr` of the raw AST node — no resolution/filtering/flattening — matching
  // ngtsc (ɵɵsetNgModuleScope metadata: handler.ts#L566-L603; ɵinj.imports: handler.ts#L670-L688).
  // https://github.com/angular/angular/blob/e3ac727/packages/compiler-cli/src/ngtsc/annotations/ng_module/src/handler.ts#L566-L603
  // We reproduce "the raw node" by slicing the original source text at the captured span.
  const guards = ctx.complianceMode ? [] : (classMeta?.laterDeclarationReferences ?? []);
  const rawExprFromSpan = (
    span: nga.SpanMetadata | undefined | null,
    functionSpans?: nga.SpanMetadata[],
  ): o.Expression | null =>
    span && content !== undefined
      ? new o.WrappedNodeExpr(new RawSource(sliceGuarded(content, span, guards, functionSpans)))
      : null;

  const rawExprsFromSpans = (
    spans: nga.SpanMetadata[] | undefined | null,
  ): o.Expression[] | null =>
    spans && content !== undefined
      ? spans.map(
          (span) => new o.WrappedNodeExpr(new RawSource(sliceGuarded(content, span, guards))),
        )
      : null;

  const buildIsolatedTypeTupleExpr = (
    tuple: nga.IsolatedTypeTupleMetadata | undefined | null,
  ): o.Expression | null => {
    if (!tuple) {
      return null;
    }

    const buildIsolatedTypeElementExpr = (el: nga.IsolatedTypeElementMetadata): o.Expression => {
      switch (el.kind) {
        case 'typeof': {
          if (el.references && el.references.length > 0) {
            return new o.TypeofExpr(refToTypeExpression(el.references[0]));
          }
          if (el.span && sourceText !== undefined) {
            return new o.TypeofExpr(
              new o.WrappedNodeExpr(
                new RawSource(sourceText.substring(el.span.start, el.span.end)),
              ),
            );
          }
          return new o.WrappedNodeExpr(new RawSource('never'));
        }
        case 'callReturnType': {
          const calleeText =
            el.span && sourceText !== undefined
              ? sourceText.substring(el.span.start, el.span.end)
              : 'never';
          return new o.WrappedNodeExpr(new RawSource(`ReturnType<typeof ${calleeText}>`));
        }
        case 'referenceTuple': {
          if (el.elements && el.elements.length > 0) {
            return o.literalArr(el.elements.map(buildIsolatedTypeElementExpr));
          }
          return o.literalArr(
            (el.references ?? []).map((ref) => new o.TypeofExpr(refToTypeExpression(ref))),
          );
        }
        case 'never':
        default: {
          if (diagnostics && filePath) {
            diagnostics.push({
              category: 1,
              code: ErrorCode.LOCAL_COMPILATION_UNSUPPORTED_EXPRESSION,
              messageText: `In experimental declaration-only emission mode, this expression is not supported in NgModule imports/exports as it cannot be referenced with 'typeof'. Use a direct reference or a supported call.`,
              filePath,
              span: el.span ? {start: el.span.start, end: el.span.end} : undefined,
            });
          }
          return new o.WrappedNodeExpr(new RawSource('never'));
        }
      }
    };

    const elementExprs = tuple.elements.map(buildIsolatedTypeElementExpr);
    return tuple.isArrayLiteral ? o.literalArr(elementExprs) : (elementExprs[0] ?? null);
  };

  // Generate ɵfac (Factory) for NgModule
  const factory = compileFactory(
    {
      name: className,
      type: {
        value: o.variable(className),
        type: o.variable(className),
      },
      typeArgumentCount: classMeta?.typeParameters?.length ?? 0,
      deps: deps,
      target: FactoryTarget.NgModule,
    },
    compilationMode,
  );

  // https://github.com/angular/angular/blob/4c9afb6/packages/compiler-cli/src/ngtsc/annotations/ng_module/src/handler.ts#L552-L591
  const sharedMeta = {
    type: {
      value: o.variable(className),
      type: o.variable(className),
    },
    schemas: [],
    id: rawExprFromSpan(ngModule.idSpan),
  };

  // Detect if any dependencies are forward references.
  // https://github.com/angular/angular/blob/4c9afb6/packages/compiler-cli/src/ngtsc/annotations/ng_module/src/handler.ts#L544-L550
  let containsForwardDecls = false;
  if (optimize && !emitDeclarationOnly && classMeta) {
    const allRefs = [
      ...(declarations || []),
      ...(imports || []),
      ...(exports || []),
      ...(bootstrap || []),
    ];
    for (const ref of allRefs) {
      const name = ref.localAlias ?? ref.consumerImport?.symbol ?? ref.typecheckImport?.symbol;
      const localClass = name ? classes.find((c) => c.className === name) : undefined;
      if (localClass && localClass.span.start > classMeta.span.start) {
        containsForwardDecls = true;
        break;
      }
    }
  }

  const hasWireImports = Array.isArray(imports);
  const hasWireExports = Array.isArray(exports);
  const hasWireDeclarations = Array.isArray(declarations);
  const hasWireBootstrap = Array.isArray(bootstrap);
  const ngModuleMeta: R3NgModuleMetadata = emitDeclarationOnly
    ? {
        ...sharedMeta,
        kind: R3NgModuleMetadataKind.Isolated,
        selectorScopeMode: R3SelectorScopeMode.Omit,
        importsExpression: buildIsolatedTypeTupleExpr(ngModule.isolatedImports),
        exportsExpression: buildIsolatedTypeTupleExpr(ngModule.isolatedExports),
      }
    : compilationMode === 'partial' ||
        (optimize &&
          (hasWireImports || !ngModule.importsSpan) &&
          (hasWireExports || !ngModule.exportsSpan) &&
          (hasWireDeclarations || !ngModule.declarationsSpan) &&
          (hasWireBootstrap || !ngModule.bootstrapSpan))
      ? {
          ...sharedMeta,
          kind: R3NgModuleMetadataKind.Global,
          // In JIT/linker mode scope information is emitted inline into `ɵɵdefineNgModule()`.
          selectorScopeMode: ctx.templateParseOptions?.linkerJitMode
            ? R3SelectorScopeMode.Inline
            : ctx.supportJitMode === false
              ? R3SelectorScopeMode.Omit
              : R3SelectorScopeMode.SideEffect,
          bootstrap: mapToRefs(bootstrap),
          declarations: mapToRefs(declarations),
          imports: mapToRefs(imports),
          exports: mapToRefs(exports),
          containsForwardDecls,
          // `onlyPublishPublicTypingsForNgModules` narrows the `ɵmod` type — which becomes the
          // `.d.ts` type once `tsc` compiles this output — to the declarations the module exports,
          // and drops its imports, which are generally private.
          // https://github.com/angular/angular/blob/e3ac727/packages/compiler-cli/src/ngtsc/annotations/ng_module/src/handler.ts#L583-L592
          includeImportTypes: !ctx.onlyPublishPublicTypingsForNgModules,
          publicDeclarationTypes: ctx.onlyPublishPublicTypingsForNgModules
            ? (ngModule.publicDeclarations ?? []).map((ref) => refToTypeExpression(ref))
            : null,
        }
      : {
          ...sharedMeta,
          kind: R3NgModuleMetadataKind.Local,
          selectorScopeMode: R3SelectorScopeMode.SideEffect,
          // Verbatim raw expressions (ngtsc local mode). Fall back to reconstructing from
          // resolved references only when the raw span/source is unavailable (e.g. .d.ts).
          bootstrapExpression: rawExprFromSpan(ngModule.bootstrapSpan) ?? mapToVarArr(bootstrap),
          declarationsExpression:
            rawExprFromSpan(ngModule.declarationsSpan) ?? mapToVarArr(declarations),
          importsExpression: rawExprFromSpan(ngModule.importsSpan) ?? mapToVarArr(imports),
          exportsExpression: rawExprFromSpan(ngModule.exportsSpan) ?? mapToVarArr(exports),
        };

  const mod =
    compilationMode === 'partial'
      ? compileDeclareNgModuleFromMetadata(ngModuleMeta)
      : compileNgModule(ngModuleMeta);
  const statements = [...(mod.statements || [])];

  if (optimize && !emitDeclarationOnly && compilationMode !== 'partial' && classMeta) {
    interface ScopeTarget {
      component: nga.ReferenceMetadata;
      directiveRefs: nga.ReferenceMetadata[];
      pipeRefs: nga.ReferenceMetadata[];
    }
    const scopeTargets: ScopeTarget[] = [];

    // Find all components in the metadataMap that declare this NgModule and are remotely scoped
    const metadataMap = ctx.metadataMap || new Map();
    for (const [cachedPath, fileMeta] of metadataMap.entries()) {
      for (const otherClass of fileMeta.classes) {
        if (!otherClass.className) continue;
        const comp = otherClass.component;
        if (
          comp &&
          ctx.remoteScopedClasses?.has(`${cachedPath}#${otherClass.className}`) &&
          comp.declaringNgModule &&
          comp.declaringNgModule.symbolId === classMeta.symbolId &&
          comp.declaringNgModule.filePath === filePath
        ) {
          const compClassName = otherClass.className;
          const ngModuleDecls = ngModule.declarations || [];

          // The component itself is one of this module's declarations, so it is already in
          // this file's frame.
          const compDecl = ngModuleDecls.find((d) => refName(d) === compClassName);
          if (!compDecl) continue;

          // Every reference below is emitted into *this* file, not the component's, so it must
          // use the projection the analyzer made for the declaring NgModule.
          const eager: nga.DeclarationMetadata[] =
            ctx.eagerlyUsedDeclarations?.get(`${cachedPath}#${compClassName}`) ?? [];
          const refs = eager
            .map((d: nga.DeclarationMetadata) => ({
              type: d.declarationType,
              ref: d.refInDeclaringModule,
            }))
            .filter((r): r is {type: string; ref: nga.ReferenceMetadata} => r.ref != null);

          const directiveRefs = refs
            .filter((r) => r.type === 'directive' || r.type === 'component')
            .map((r) => r.ref);
          const pipeRefs = refs.filter((r) => r.type === 'pipe').map((r) => r.ref);

          scopeTargets.push({
            component: compDecl,
            directiveRefs,
            pipeRefs,
          });
        }
      }
    }

    // Emit `ɵɵsetComponentScope` statements in the order the components appear in the NgModule's
    // `declarations` array, matching ngtsc's `scopeRegistry.getRemoteScope(decl.node)` loop.
    const ngModuleDecls = ngModule.declarations || [];
    scopeTargets.sort(
      (a, b) => ngModuleDecls.indexOf(a.component) - ngModuleDecls.indexOf(b.component),
    );

    const coreSetScope = o.importExpr({
      moduleName: '@angular/core',
      name: 'ɵɵsetComponentScope',
    });

    // Wrapped in a closure only when some declaration or import came from a `forwardRef`-like
    // resolver, and never for an empty list.
    // https://github.com/angular/angular/blob/c1829f6/packages/compiler-cli/src/ngtsc/annotations/ng_module/src/handler.ts#L1032-L1040
    const mayRequireCycleProtection = ngModule.remoteScopesMayRequireCycleProtection ?? false;
    const scopeArray = (refs: nga.ReferenceMetadata[]): o.Expression => {
      const validRefs = refs.filter((ref) => ref.localAlias || ref.consumerImport);
      const array = o.literalArr(validRefs.map((ref) => refToExpression(ref)));
      return mayRequireCycleProtection && validRefs.length > 0
        ? o.fn([], [new o.ReturnStatement(array)])
        : array;
    };

    for (const target of scopeTargets) {
      // Emitted unguarded: remote scoping is how a cyclic component gets its directives at
      // all, so gating it on `ngDevMode` would leave the scope unset in production builds.
      statements.push(
        coreSetScope
          .callFn([
            refToExpression(target.component),
            scopeArray(target.directiveRefs),
            scopeArray(target.pipeRefs),
          ])
          .toStmt(),
      );
    }
  }

  // ɵinj.imports:
  // - LOCAL mode: the raw `imports` array elements followed by the raw `exports` array
  //   elements, each emitted verbatim (ngtsc handler.ts#L670-L688) — no resolve/filter/flatten,
  //   so ModuleWithProviders (`X.forRoot()`), spreads and non-identifier entries survive.
  //   https://github.com/angular/angular/blob/e3ac727/packages/compiler-cli/src/ngtsc/annotations/ng_module/src/handler.ts#L670-L688
  // - OPTIMIZE mode: the resolved+filtered `injectorImports` with `ModuleWithProviders` and
  //   unfiltered elements spliced back in verbatim (see `buildInjectorImports`).
  const injectorImportsExprs = (): o.Expression[] => {
    if (emitDeclarationOnly) {
      return [];
    }
    const hasUnresolvedImports = !hasWireImports && !!ngModule.importsSpan;
    const hasUnresolvedExports = !hasWireExports && !!ngModule.exportsSpan;
    if (!optimize || hasUnresolvedImports || hasUnresolvedExports) {
      const rawImportEls = rawExprsFromSpans(ngModule.localImportsElementSpans);
      const rawExportEls = rawExprsFromSpans(ngModule.localExportsElementSpans);
      if (rawImportEls !== null || rawExportEls !== null) {
        return [...(rawImportEls ?? []), ...(rawExportEls ?? [])];
      }
    }
    return buildInjectorImports(ngModule, content, guards);
  };

  const injectorMeta = {
    name: className,
    type: {
      value: o.variable(className),
      type: o.variable(className),
    },
    providers: rawExprFromSpan(
      ngModule.providersSpan,
      ctx.isClosureCompilerEnabled ? classMeta?.decoratorFunctionSpans : undefined,
    ),
    imports: injectorImportsExprs(),
  };
  const inj =
    compilationMode === 'partial'
      ? compileDeclareInjectorFromMetadata(injectorMeta)
      : compileInjector(injectorMeta);

  return {factory, mod, inj, statements};
}

/**
 * Builds the OPTIMIZE-mode `ɵinj.imports` expression list: resolved references with the
 * `injectorImportRawSpans` elements spliced in verbatim — ngtsc keeps a top-level `imports`
 * element as written whenever it carries a `ModuleWithProviders` or none of its references are
 * filtered out, which is the common case:
 * https://github.com/angular/angular/blob/e3ac727/packages/compiler-cli/src/ngtsc/annotations/ng_module/src/handler.ts#L808-L815
 * https://github.com/angular/angular/blob/e3ac727/packages/compiler-cli/src/ngtsc/annotations/ng_module/src/handler.ts#L863-L866
 *
 * LOCAL mode does not use this path — it emits every raw `imports`/`exports` element verbatim
 * (see `injectorImportsExprs` in `compileNgModuleDef`), so the resolved-reference fallback here
 * only applies when a module has no imports/exports to re-print.
 */
function buildInjectorImports(
  ngModule: nga.NgModuleMetadata,
  content?: MagicString | string,
  guards: nga.SpanMetadata[] = [],
): o.Expression[] {
  const {imports, injectorImports, exports} = ngModule;
  const importExprs: o.Expression[] = (
    injectorImports || (imports || []).concat(exports || [])
  ).map((d: nga.ReferenceMetadata) => refToExpression(d));

  // Raw indices were computed against `injectorImports`; if that failed to lower and we
  // fell back to `imports`/`exports` above, they are meaningless — skip splicing.
  if (ngModule.injectorImportRawSpans && injectorImports && content) {
    const raws = [...ngModule.injectorImportRawSpans].sort((a, b) => a.index - b.index);
    for (const raw of raws) {
      // `raw.index` was computed against the flattened kept-import count in
      // `optimize_ng_module`; if it exceeds the references we actually received, the two
      // models desynced — fail loudly rather than emit the expression in the wrong place.
      if (raw.index > importExprs.length) {
        throw new Error(
          `ɵinj.imports raw index ${raw.index} exceeds resolved import count ` +
            `${importExprs.length}; flattened-count model desynced from wire references`,
        );
      }
      importExprs.splice(
        raw.index,
        0,
        new o.WrappedNodeExpr(new RawSource(sliceGuarded(content, raw.span, guards))),
      );
    }
  }
  return importExprs;
}

/**
 * Reports NG8014 when an `import` declaration used by `@Component.deferredImports` cannot be
 * elided because one of its bindings is also referenced eagerly in the same file.
 * https://github.com/angular/angular/blob/5b525f9/packages/compiler-cli/src/ngtsc/annotations/component/src/handler.ts#L1312-L1335
 *
 * Unlike ngtsc, which returns this diagnostic instead of compiling the component, we report and
 * continue so one mistake does not cascade into errors from a half-emitted file.
 */
function reportEagerlyImportedDeferredDependencies(
  diagnostics: nga.NgDiagnostic[],
  filePath: string,
  importDeclarations: readonly nga.ImportDeclarationMetadata[],
  classes: readonly nga.ClassMetadata[],
  deferredOnlyNames: ReadonlySet<string>,
  eagerlyReferencedNames: ReadonlySet<string>,
) {
  const deferredNamesByClass = new Map<nga.ClassMetadata, Set<string>>();
  const explicitlyDeferredNames = new Set<string>();
  for (const classMeta of classes) {
    const component = classMeta.component;
    const byBlock = Object.values(component?.deferredImportsByBlock ?? {}).flat();
    const classNames = new Set<string>();
    for (const ref of [...(component?.deferredImports ?? []), ...byBlock]) {
      if (ref.localAlias !== undefined) {
        explicitlyDeferredNames.add(ref.localAlias);
        classNames.add(ref.localAlias);
      }
    }
    if (classNames.size > 0) {
      deferredNamesByClass.set(classMeta, classNames);
    }
  }
  if (explicitlyDeferredNames.size === 0) {
    return;
  }

  for (const classDeferredNames of deferredNamesByClass.values()) {
    for (const decl of importDeclarations) {
      if (!decl.bindings.some((binding) => classDeferredNames.has(binding.local))) {
        continue;
      }
      // ngtsc asks whether the declaration would survive *its* emit, which is JavaScript, so a
      // type-only binding or a type-position reference is erased on the way out and does not block
      // deferral (`valueReferenced` rather than `eagerlyReferenced`).
      //
      // A name listed in `deferredImports` is excused by `markAsDeferrableCandidate` at analysis
      // time whether or not the compiler ends up deferring it, so it counts as a deferred candidate
      // here even when it is absent from `deferredOnlyNames` (which only holds the names this
      // compiler actually deferred).
      const canDefer = decl.bindings.every(
        (binding) =>
          binding.isType ||
          ((deferredOnlyNames.has(binding.local) || explicitlyDeferredNames.has(binding.local)) &&
            !eagerlyReferencedNames.has(binding.local) &&
            !binding.valueReferenced),
      );
      if (canDefer) {
        continue;
      }
      diagnostics.push({
        category: 1, // Error
        code: ErrorCode.DEFERRED_DEPENDENCY_IMPORTED_EAGERLY,
        messageText:
          `This import contains symbols that are used both inside and outside of the ` +
          `\`@Component.deferredImports\` fields in the file. This renders all these ` +
          `defer imports useless as this import remains and its module is eagerly loaded. ` +
          `To fix this, make sure that all symbols from the import are *only* used within ` +
          `\`@Component.deferredImports\` arrays and there are no other references to those ` +
          `symbols present in this file.`,
        filePath,
        span: decl.span,
      });
    }
  }
}

/**
 * Elide the runtime `import` declarations that exist only to bring in symbols used inside `@defer`
 * blocks, which reach them through the dynamic `import()`s in their dependency resolver instead.
 *
 * Deferral is all-or-nothing per declaration, matching ngtsc's `DeferredSymbolTracker`: every
 * value binding a declaration introduces must be deferrable (`deferredOnlyNames`, not in
 * `eagerlyBoundNames`, and not `valueReferenced`), while `isType` bindings are ignored.
 *
 * When a deferrable declaration has no surviving references at all (`!binding.eagerlyReferenced`),
 * it is removed outright. When any binding is still referenced in a TypeScript type annotation
 * (`binding.eagerlyReferenced`), non-type specifiers are converted to `type` specifiers so
 * downstream `tsc` / `tsickle` elides the runtime import while keeping type annotations valid.
 * https://github.com/angular/angular/blob/5b525f9/packages/compiler-cli/src/ngtsc/imports/src/deferred_symbol_tracker.ts
 */
function removeDeferredImports(
  s: MagicString,
  content: string,
  importDeclarations: readonly nga.ImportDeclarationMetadata[],
  deferredOnlyNames: ReadonlySet<string>,
  eagerlyBoundNames: ReadonlySet<string>,
): Set<nga.ImportDeclarationMetadata> {
  const removed = new Set<nga.ImportDeclarationMetadata>();
  if (deferredOnlyNames.size === 0) {
    return removed;
  }

  for (const decl of importDeclarations) {
    // A bare `import './side-effect'` or an already type-only declaration has no runtime value
    // bindings to defer.
    if (!decl.bindings.some((binding) => !binding.isType)) {
      continue;
    }
    const deferrable = decl.bindings.every(
      (binding) =>
        binding.isType ||
        (deferredOnlyNames.has(binding.local) &&
          !eagerlyBoundNames.has(binding.local) &&
          !binding.valueReferenced),
    );
    if (!deferrable) {
      continue;
    }
    if (decl.bindings.some((binding) => binding.eagerlyReferenced)) {
      convertImportToTypeOnly(s, content, decl);
    } else {
      s.remove(decl.removalSpan.start, decl.removalSpan.end);
      removed.add(decl);
    }
  }
  return removed;
}

/**
 * Convert all non-`type` specifiers of `decl` into `type` specifiers so the declaration remains
 * valid for TypeScript type annotations while eliding any runtime module import.
 */
function convertImportToTypeOnly(
  s: MagicString,
  content: string,
  decl: nga.ImportDeclarationMetadata,
): void {
  const first = decl.bindings[0];
  const hasDefaultClauseWithNamed =
    decl.bindings.length > 1 &&
    first.imported === 'default' &&
    !content.slice(decl.span.start, first.span.start).includes('{');
  if (hasDefaultClauseWithNamed) {
    const braceIdx = content.indexOf('{', first.span.end);
    s.overwrite(first.span.start, braceIdx + 1, `{ type default as ${first.local},`);
    for (const binding of decl.bindings.slice(1)) {
      if (!binding.isType) {
        s.appendLeft(binding.span.start, 'type ');
      }
    }
    return;
  }
  for (const binding of decl.bindings) {
    if (!binding.isType) {
      s.appendLeft(binding.span.start, 'type ');
    }
  }
}

// Note: Angular adds pure annotations for tree-shaking.
// See standard InvokeFunctionExpr pure flag in output AST:
// https://github.com/angular/angular/blob/5b525f9/packages/compiler/src/output/output_ast.ts#L445
function createStaticField(
  name: string,
  value: string,
  type: string | null,
  pure: boolean,
  isClosureCompilerEnabled?: boolean,
): string {
  const typeSuffix = type ? `: ${type}` : '';
  const nocollapse = isClosureCompilerEnabled ? '/** @nocollapse */\n  ' : '';
  const tsignore = '// @ts-ignore';
  // `// @ts-ignore` only covers the line directly below it, so the initializer has to start on the
  // `static <name> =` line. Breaking after `=` would leave the guard covering the declaration
  // instead of the value it was emitted for. ngtsc emits this on one line too.
  //
  // TODO(parity): `// @ts-ignore` only covers the initializer's first line, so properties emitted
  // after multi-line `hostBindings` or `template` functions land on uncovered continuation lines
  // (see `tests/emit_suppressions.test.ts`).
  if (!pure) {
    return `  ${nocollapse}${tsignore}\n  static ${name}${typeSuffix} = ${value};\n`;
  }
  const pureComment = isClosureCompilerEnabled ? '/** @pureOrBreakMyCode */' : '/*@__PURE__*/';
  // ngtsc attaches the pure annotation as a synthetic comment during its own emit, so it always
  // lands right in front of the call. This output is compiled by a downstream `tsc`, whose
  // emitter drops a comment sitting between `=` and the initializer whenever it rewrites the
  // property (stripping the type annotation, or downleveling the static field to
  // `Class.ɵcmp = ...`), but preserves it as leading trivia of an initializer that starts on its
  // own line. The initializer line gets its own `// @ts-ignore`, since the one above `static` no
  // longer reaches it.
  return (
    `  ${nocollapse}${tsignore}\n` +
    `  static ${name}${typeSuffix} =\n` +
    `    ${tsignore}\n` +
    `    ${pureComment} ${value};\n`
  );
}

/**
 * Builds the `DeclareComponentTemplateInfo` passed to `compileDeclareComponentFromMetadata`.
 *
 * For direct inline template literals, we pass the verbatim source slice wrapped with a
 * `ParseSourceSpan` (matching ngtsc passing the original TS literal node). Without this,
 * `getTemplateExpression` falls back to `o.literal(content, null, null)`, which both drops
 * the `.js.map` mapping back to the `.ts` file (breaking downstream linker source maps for
 * inline templates) and re-serializes multi-line/backtick literals into single-line strings,
 * shifting line/column offsets relative to the original `.ts` source.
 */
function buildDeclareComponentTemplateInfo(
  component: nga.ComponentMetadata,
  filePath: string,
  content: string,
): DeclareComponentTemplateInfo {
  const isInline = component.templateUrl == null;
  let inlineTemplateLiteralExpression: o.Expression | null = null;
  if (usesDirectInlineTemplate(component) && component.templateSpan != null) {
    const {start, end} = component.templateSpan;
    const parseSourceFile = new ParseSourceFile(content, filePath);
    const startPos = offsetToPosition(content, start);
    const endPos = offsetToPosition(content, end);
    const span = new ParseSourceSpan(
      new ParseLocation(parseSourceFile, start, startPos.line, startPos.character),
      new ParseLocation(parseSourceFile, end, endPos.line, endPos.character),
    );
    inlineTemplateLiteralExpression = new o.WrappedNodeExpr(
      new RawSource(content.slice(start, end), [component.templateSpan]),
      undefined,
      span,
    );
  }
  return {
    content: component.template ?? '',
    sourceUrl: component.templateUrl?.resolvedPath ?? filePath,
    isInline,
    inlineTemplateLiteralExpression,
  };
}

function compileFactory(
  meta: R3FactoryMetadata,
  compilationMode: CompilationMode,
): R3CompiledExpression {
  return compilationMode === 'partial'
    ? compileDeclareFactoryFunction(meta)
    : compileFactoryFunction(meta);
}

function compileFactoryField(
  factoryRes: any,
  printer: ExpressionPrinter,
  ctx: HybridCompilerContext,
): string {
  const factoryIsPure =
    factoryRes.expression instanceof o.InvokeFunctionExpr && factoryRes.expression.pure;
  return createStaticField(
    'ɵfac',
    printer.print(factoryRes.expression),
    printer.emitTypes ? printer.printType(factoryRes.type) : null,
    factoryIsPure,
    ctx.isClosureCompilerEnabled,
  );
}

type DeclarationListEmitModeType =
  (typeof DeclarationListEmitMode)[keyof typeof DeclarationListEmitMode];

interface ComponentDependencyMetadata {
  declarations: R3TemplateDependencyMetadata[];
  declarationListEmitMode: DeclarationListEmitModeType;
  rawImports?: o.Expression;
}

/**
 * Computes component dependency emit metadata (declarations, emit mode, and rawImports).
 */
function computeComponentDependencyMetadata(
  compilationMode: CompilationMode,
  localRuntimeResolved: boolean,
  isRemoteScoped: boolean,
  hasUnresolvedImports: boolean,
  hasForwardRef: boolean,
  standalone: boolean,
  declarations: R3TemplateDependencyMetadata[],
  rawImports?: o.Expression,
  importsFactory?: o.Expression,
): ComponentDependencyMetadata {
  if (compilationMode === 'local') {
    return {
      declarations: [],
      declarationListEmitMode: localRuntimeResolved
        ? DeclarationListEmitMode.RuntimeResolved
        : DeclarationListEmitMode.Direct,
      rawImports: localRuntimeResolved ? importsFactory : undefined,
    };
  }

  if (!hasUnresolvedImports) {
    rawImports = undefined;
  }

  if (isRemoteScoped) {
    // The scope is set from the NgModule's file instead, so the definition carries no
    // `dependencies` at all. `RuntimeResolved` would emit `ɵɵgetComponentDepsFactory`, which is
    // the local-compilation runtime helper — an empty list in `Direct` mode emits no key.
    // https://github.com/angular/angular/blob/c1829f6/packages/compiler-cli/src/ngtsc/annotations/component/src/handler.ts#L1326-L1328
    return {
      declarations: [],
      declarationListEmitMode: DeclarationListEmitMode.Direct,
      rawImports,
    };
  }

  if (!hasUnresolvedImports || compilationMode === 'partial') {
    return {
      declarations,
      declarationListEmitMode: hasForwardRef
        ? DeclarationListEmitMode.Closure
        : DeclarationListEmitMode.Direct,
      rawImports: undefined,
    };
  }

  return {
    declarations,
    declarationListEmitMode:
      rawImports !== undefined || !standalone
        ? DeclarationListEmitMode.RuntimeResolved
        : DeclarationListEmitMode.Direct,
    rawImports,
  };
}

/**
 * Where a diagnostic about a span of a component's template is reported, following ngtsc's
 * `makeTemplateDiagnostic` for each kind of template source mapping: in the template file for
 * an external template, and at the span itself for an inline literal (`direct`, whose spans are
 * offsets into this file). An inline template computed by any other expression (`indirect`) has
 * spans that are offsets into the resolved template string, not into any file on disk, so the
 * diagnostic is anchored on the `template` expression instead.
 */
function templateDiagnosticLocation(
  component: nga.ComponentMetadata,
  filePath: string,
  span: {start: number; end: number},
): {filePath: string; span: {start: number; end: number}} {
  if (component.templateUrl != null) {
    return {filePath: component.templateUrl.resolvedPath, span};
  }
  const expressionSpan = component.templateSpan;
  if (component.templateContentSpan != null || expressionSpan == null) {
    return {filePath, span};
  }
  // TODO(parity): for an `indirect` template ngtsc reports the diagnostic at `span` inside a
  // synthetic `<file> (<ComponentName> template)` source file holding the resolved template, and
  // points related information ("Error occurs in the template of component …") at the
  // `template` expression. `NgDiagnostic` cannot carry a synthetic file, so only the expression
  // location is reported.
  return {filePath, span: {start: expressionSpan.start, end: expressionSpan.end}};
}

/**
 * Maps a template diagnostic and its `relatedInformation` to their target template locations, and
 * for external templates (`templateUrl`), appends the secondary `relatedInformation` entry pointing
 * to `component.templateUrlSpan` in the component's source file (mirroring ngtsc's
 * `makeTemplateDiagnostic`).
 */
function withTemplateDiagnosticLocation(
  component: nga.ComponentMetadata | undefined,
  filePath: string,
  diag: {
    category: number;
    code: number;
    messageText: string;
    sourceFilePath?: string;
    span?: {start: number; end: number};
    relatedInformation?: Array<{
      messageText: string;
      sourceFilePath?: string;
      span: {start: number; end: number};
    }>;
  },
): nga.NgDiagnostic {
  const hasExplicitFile = Boolean(diag.sourceFilePath);
  const loc = diag.span
    ? hasExplicitFile
      ? {filePath: diag.sourceFilePath!, span: diag.span}
      : component
        ? templateDiagnosticLocation(component, filePath, diag.span)
        : {filePath, span: diag.span}
    : {filePath: diag.sourceFilePath ?? filePath, span: undefined};

  let relatedInformation: nga.NgRelatedInformation[] | undefined = diag.relatedInformation?.map(
    (rel) => {
      const relLoc = rel.sourceFilePath
        ? {filePath: rel.sourceFilePath, span: rel.span}
        : component
          ? templateDiagnosticLocation(component, filePath, rel.span)
          : {filePath, span: rel.span};
      return {
        messageText: rel.messageText,
        filePath: relLoc.filePath,
        span: relLoc.span,
      };
    },
  );

  if (
    !hasExplicitFile &&
    component?.templateUrl != null &&
    component.templateUrlSpan != null &&
    component.className != null
  ) {
    const typeForMessage = diag.category === 0 ? 'Warning' : 'Error';
    relatedInformation = [
      ...(relatedInformation ?? []),
      {
        filePath,
        span: {
          start: component.templateUrlSpan.start,
          end: component.templateUrlSpan.end,
        },
        messageText: `${typeForMessage} occurs in the template of component ${component.className}.`,
      },
    ];
  }

  return {
    category: diag.category,
    code: diag.code,
    messageText: diag.messageText,
    filePath: loc.filePath,
    ...(loc.span !== undefined ? {span: loc.span} : {}),
    ...(relatedInformation && relatedInformation.length > 0 ? {relatedInformation} : {}),
  };
}
