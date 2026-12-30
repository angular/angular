use super::metadata::{
    AngularFieldMetadata, ClassMetadata, HostDirectiveMetadata, ImportDeclarationMetadata,
    LegacyAnimationTriggerNames, SpanMetadata, TemplateGuardMetadata, TypeParameterMetadata,
};
use crate::query::FileId;
#[cfg(feature = "napi")]
use napi_derive::napi;
use std::collections::HashMap;

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NgRelatedInformation {
    pub file_path: String,
    pub span: SpanMetadata,
    pub message_text: String,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NgDiagnostic {
    pub category: u8,
    pub code: u32,
    pub message_text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub span: Option<SpanMetadata>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub next: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub related_information: Vec<NgRelatedInformation>,
}

impl NgDiagnostic {
    pub fn from_oxc(
        diag: &oxc_diagnostics::OxcDiagnostic,
        file_path: Option<String>,
        converter: &crate::utils::Utf8ToUtf16,
    ) -> Self {
        let code = diag
            .code
            .number
            .as_ref()
            .and_then(|c| c.strip_prefix("NG").unwrap_or(c).parse::<u32>().ok())
            .unwrap_or(super::ErrorCode::VALUE_HAS_WRONG_TYPE.code());
        let span = diag.labels.first().map(|l| {
            let start = l.offset();
            let end = start + l.len();
            SpanMetadata::new(oxc_span::Span::new(start, end), converter)
        });

        Self {
            category: match diag.severity {
                oxc_diagnostics::Severity::Error => 1,
                _ => 0,
            },
            code,
            message_text: diag.message.to_string(),
            file_path,
            span,
            next: Vec::new(),
            related_information: Vec::new(),
        }
    }

    pub fn error(
        code: super::ErrorCode,
        file_path: String,
        span: SpanMetadata,
        message_text: String,
    ) -> Self {
        Self {
            category: 1,
            code: code.code(),
            message_text,
            file_path: Some(file_path),
            span: Some(span),
            next: Vec::new(),
            related_information: Vec::new(),
        }
    }

    pub fn host_error(
        file_path: String,
        span: Option<SpanMetadata>,
        message_text: String,
    ) -> Self {
        Self {
            category: 1,
            code: super::HOST_ERROR_CODE,
            message_text,
            file_path: Some(file_path),
            span,
            next: Vec::new(),
            related_information: Vec::new(),
        }
    }

    pub fn warning(
        code: super::ErrorCode,
        file_path: String,
        span: SpanMetadata,
        message_text: String,
    ) -> Self {
        Self {
            category: 0,
            code: code.code(),
            message_text,
            file_path: Some(file_path),
            span: Some(span),
            next: Vec::new(),
            related_information: Vec::new(),
        }
    }

    pub fn with_related_information(mut self, related: Vec<NgRelatedInformation>) -> Self {
        self.related_information = related;
        self
    }
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisResult {
    pub file_id: FileId,
    pub file_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id_kind: Option<crate::host::IdKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<crate::host::ModuleFormat>,
    pub imports_end: u32, // byte position after the initial import block
    pub classes: Vec<ClassMetadata>,
    /// The file's static `import` declarations, in source order, so consumers never have to
    /// re-parse the source to find or edit an import.
    pub imports: Vec<ImportDeclarationMetadata>,
    /// The file's top-level `import X = …` statements, in source order, which the emitter hoists
    /// like ngtsc's `ImportManager` alongside [`Self::imports`].
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub import_equals_declarations: Vec<super::metadata::ImportEqualsDeclarationMetadata>,
    pub type_only_exports: Vec<String>,
    pub diagnostics: Vec<NgDiagnostic>,
    /// Diagnostics from `SourceFileValidator` checks (`NG8110`, `NG8118`), recorded separately
    /// from decorator/class diagnostics so they can be skipped when compiler option diagnostics
    /// are present.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub source_file_validator_diagnostics: Vec<NgDiagnostic>,
    pub signal_debug_names: Vec<super::metadata::SignalDebugNameMetadata>,
    pub r3_symbols_specifier: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_level_value_bindings: Option<Vec<String>>,
    /// Structural hash of the file with eligible `@Component` HMR fields masked out (`None` unless
    /// analyzed with `enable_hmr` and without parse or load errors). Only comparable between
    /// results of the same analyzer build.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hmr_skeleton_hash: Option<String>,
    /// Names bound in the file that a generated namespace import alias (`i0`, `i1`, …) must
    /// avoid, as ngtsc's `ImportManager` does. Only names of that shape are listed; see
    /// `analyzer::imports::namespace_alias_conflicts`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub namespace_alias_conflicts: Vec<String>,
    /// Resolved paths of the local TS files this file statically imports, in the same form as
    /// `file_path`. Consumers use these as the file's dependency edges (e.g. incremental
    /// re-emit decisions) without resolving module specifiers themselves.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub static_dependencies: Vec<String>,
}

/// Options for constructing an [`crate::Analyzer`].
///
/// Every field is optional. Unset fields fall back to the value read from the tsconfig when a
/// `tsconfig_path` is given, and to their documented defaults otherwise; an explicitly set field
/// always takes precedence over the tsconfig. Without a tsconfig, path-valued options must be
/// absolute.
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzerOptions {
    /// Record perf spans and counters for `takePerf`. Off by default.
    pub perf_trace: Option<bool>,
    /// tsconfig to read the root files and unset options from. Optional: every setting it
    /// provides can be passed explicitly instead.
    pub tsconfig_path: Option<String>,
    /// Roots of the program closure: the analyzer follows imports from these files. Falls back to
    /// the tsconfig's root files (`files`/`include`) when unset, and to no roots without a
    /// tsconfig. Relative paths resolve against the tsconfig directory. Once set (here or through
    /// `set_entry_points`), the tsconfig no longer supplies the roots.
    pub entry_points: Option<Vec<String>>,
    /// The `r3_symbols.ts` file that compiling `@angular/core` itself imports runtime symbols from.
    /// Falls back to a root file named `r3_symbols.ts` when unset. Setting it implies
    /// [`Self::angular_core_compilation`] unless that is set explicitly.
    pub r3_symbols_file: Option<String>,
    /// Whether this compilation builds `@angular/core` itself (ngtsc's `isCore`), which imports
    /// its own decorators through relative paths rather than from `@angular/core`. Falls back to
    /// the tsconfig's `angularCompilerOptions._isAngularCoreCompilation`, then to `true` when
    /// [`Self::r3_symbols_file`] is set, and otherwise to whether the root file named
    /// `r3_symbols.ts` exports `ITS_JUST_ANGULAR = true` (ngtsc's `isAngularCorePackage`).
    /// Internal: only meant for compiling Angular itself.
    pub angular_core_compilation: Option<bool>,
    pub optimize: Option<bool>,
    pub virtual_files: Option<HashMap<String, String>>,
    /// Deprecated alias of [`DefaultHostConfig::node_modules_path_override`], which takes
    /// precedence when both are set.
    pub node_modules_path_override: Option<String>,
    /// Optional allowlist of absolute JS/TS source paths that may be read from disk (used to
    /// enforce build boundaries by falling back to `.d.ts` files). Both symlink and resolved paths
    /// are permitted.
    pub allowed_sources: Option<Vec<String>>,
    /// Workspace name used by `PrefixImportStrategy` for module specifiers (e.g., "google3").
    pub workspace_name: Option<String>,
    /// Root directories used by `PrefixImportStrategy` to strip prefixes. Falls back to the
    /// `rootDirs` merging directories (see [`DefaultHostConfig::root_dirs`]) when unset.
    pub import_prefix_roots: Option<Vec<String>>,
    /// Deprecated alias of [`Self::import_prefix_roots`], which takes precedence when both are set.
    pub root_dirs: Option<Vec<String>>,
    /// Collect the HMR-only wire data (`ClassMetadata.top_level_references`,
    /// `AnalysisResult.top_level_value_bindings`, `AnalysisResult.hmr_skeleton_hash`, and
    /// `ComponentMetadata.hmr_fields_hash`). Falls back to the tsconfig's
    /// `angularCompilerOptions._enableHmr` when unset.
    pub enable_hmr: Option<bool>,
    /// Populate `resolved_declarations` and `schemas` on poisoned components (for the language
    /// service and `_compilePoisonedComponents`). Falls back to the tsconfig's
    /// `angularCompilerOptions._compilePoisonedComponents` when unset.
    pub use_poisoned_data: Option<bool>,
    /// ngtsc's `_useHostForImportGeneration` / `_useHostForImportAndAliasGeneration`: emit
    /// module specifiers the way the compiler host would name files (`PrefixImportStrategy`
    /// from `workspace_name` + `import_prefix_roots`) rather than relative paths. Falls back to
    /// the tsconfig's `angularCompilerOptions` when unset. Without a `workspace_name` the flag
    /// has no effect, as in ngtsc when the host has no `fileNameToModuleName`.
    pub use_host_for_import_generation: Option<bool>,
    /// ngtsc's `strictStandalone`. Falls back to the tsconfig's `angularCompilerOptions` when
    /// unset (default `false`).
    pub strict_standalone: Option<bool>,
    /// ngtsc's `strictInjectionParameters`. Falls back to the tsconfig's
    /// `angularCompilerOptions` when unset (default `false`).
    pub strict_injection_parameters: Option<bool>,
    /// ngtsc's `compileNonExportedClasses`. Falls back to the tsconfig's
    /// `angularCompilerOptions` when unset (default `true`).
    pub compile_non_exported_classes: Option<bool>,
    /// ngtsc's `generateExtraImportsInLocalMode`. Falls back to the tsconfig's
    /// `angularCompilerOptions` when unset (default `false`).
    pub generate_extra_imports_in_local_mode: Option<bool>,
    /// Treat components, directives and pipes without an explicit `standalone` flag as standalone
    /// (the `@angular/core` v19+ behavior). Falls back to the tsconfig's
    /// `angularCompilerOptions._angularCoreVersion` (`false` below v19) when unset (default
    /// `true`).
    pub implicit_standalone: Option<bool>,
    /// ngtsc's local compilation mode (`angularCompilerOptions.compilationMode` of `'local'` or
    /// `'experimental-local'`). Only affects non-optimized analysis, where it:
    /// - reports each custom (non-Angular) class decorator (`NG1005`) and leaves the class out of
    ///   the results;
    /// - keeps `@NgModule` classes whose analysis failed in the results instead of omitting them.
    ///
    /// Falls back to the tsconfig's `compilationMode` when unset (default `false`).
    pub local_compilation: Option<bool>,
    /// ngtsc's experimental declaration-only emission (`emitDeclarationOnly` together with
    /// `angularCompilerOptions._experimentalAllowEmitDeclarationOnly`). Only affects
    /// non-optimized analysis, where it does everything [`Self::local_compilation`] does and also:
    /// - resolves `@NgModule` `imports`/`exports` into isolated type tuples, reading the `.d.ts`
    ///   files they reference;
    /// - resolves host directives against ambient globals only;
    /// - reports inline input transforms whose first parameter is untyped or a rest parameter.
    ///
    /// Falls back to the tsconfig when unset (default `false`).
    pub emit_declaration_only: Option<bool>,
    /// Configuration of the built-in file-system module resolution. These settings only
    /// configure how the analyzer itself finds files on disk, not what it analyzes.
    pub default_host: Option<DefaultHostConfig>,
}

/// Configuration of the analyzer's built-in file-system module resolution (oxc resolver over the
/// overlay file system). Unset fields fall back to the tsconfig.
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultHostConfig {
    /// TypeScript `rootDirs` merging directories, used for resource resolution and for files that
    /// only exist through another root. Relative entries resolve against the tsconfig directory.
    /// Falls back to `compilerOptions.rootDirs`, then to the tsconfig directory.
    pub root_dirs: Option<Vec<String>>,
    /// Keep symlinked paths instead of resolving them to their real path. Falls back to
    /// `compilerOptions.preserveSymlinks`.
    pub preserve_symlinks: Option<bool>,
    /// An additional module directory searched after `node_modules`.
    pub node_modules_path_override: Option<String>,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileUpdate {
    pub file_path: String,
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id_kind: Option<crate::host::IdKind>,
    /// The format of `content`. Like `LoadResult.format`, it takes precedence over the format
    /// host resolutions report until a later load or update states another.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<crate::host::ModuleFormat>,
}

// https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/#fileChangeType
#[cfg_attr(feature = "napi", napi)]
#[derive(Debug, PartialEq, Clone, Copy, serde::Serialize, serde::Deserialize)]
pub enum FileUpdateType {
    Created,
    Deleted,
    Changed,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileInvalidation {
    pub file_path: String,
    pub update_type: FileUpdateType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id_kind: Option<crate::host::IdKind>,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeclarationMetadata {
    pub name: String,
    pub r#ref: crate::types::metadata::ReferenceMetadata,
    /// Reference projected into the declaring NgModule's file for remote scoping (`ɵɵsetComponentScope`).
    pub ref_in_declaring_module: Option<crate::types::metadata::ReferenceMetadata>,
    pub name_span: SpanMetadata,
    pub declaration_type: String, // "component", "directive", "pipe", "ngmodule"
    pub selector: Option<String>, // For components/directives
    pub pipe_name: Option<String>, // For pipes: the template binding name
    pub is_standalone: Option<bool>, // Whether the declaration is standalone
    pub export_as: Option<Vec<String>>,

    pub file_id: FileId,
    pub file_path: Option<String>,
    pub host_directives: Option<Vec<HostDirectiveMetadata>>,
    pub fields: Option<Vec<AngularFieldMetadata>>,
    pub flattened_fields: Option<Vec<AngularFieldMetadata>>,
    pub ng_content_selectors: Option<Vec<String>>,
    pub type_parameters: Option<Vec<TypeParameterMetadata>>,

    pub has_ng_template_context_guard: bool,
    pub ng_template_guards: Vec<TemplateGuardMetadata>,
    pub animation_trigger_names: Option<LegacyAnimationTriggerNames>,
    pub has_ng_field_directive: bool,
    pub public_methods: Vec<String>,
    pub is_forward_ref: bool,
    pub is_structural: bool,
    pub cycle_prone: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cycle_path: Option<Vec<String>>,
    pub is_exported: bool,
    pub has_non_exported_bounds: bool,
    pub is_explicitly_deferred: bool,
    pub deferred_blocks: Option<Vec<String>>,
    /// Resolved `hostDirectives` in the consuming component's frame; they apply only where this
    /// declaration matches and are not members of the consumer's scope.
    pub resolved_host_directives: Option<Vec<ResolvedHostDirectiveMetadata>>,
}

/// Wire form of `ResolvedHostDirective`.
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedHostDirectiveMetadata {
    pub directive: DeclarationMetadata,
    pub inputs: Option<Vec<crate::types::metadata::HostDirectiveBinding>>,
    pub outputs: Option<Vec<crate::types::metadata::HostDirectiveBinding>>,
}

impl ResolvedHostDirectiveMetadata {
    pub fn to_wire(
        hd: &crate::types::analysis::ResolvedHostDirective,
        path_lookup: Option<&dyn Fn(crate::query::FileId) -> std::path::PathBuf>,
        kind_lookup: Option<&dyn Fn(crate::query::FileId) -> crate::host::IdKind>,
    ) -> Self {
        Self {
            directive: DeclarationMetadata::to_wire(&hd.directive, path_lookup, kind_lookup),
            inputs: hd.inputs.clone(),
            outputs: hd.outputs.clone(),
        }
    }
}

impl DeclarationMetadata {
    pub fn to_wire(
        d: &crate::types::analysis::DeclarationData,
        path_lookup: Option<&dyn Fn(crate::query::FileId) -> std::path::PathBuf>,
        kind_lookup: Option<&dyn Fn(crate::query::FileId) -> crate::host::IdKind>,
    ) -> Self {
        let declaration_type = match d.declaration_type {
            crate::types::analysis::ClassType::Component => "component",
            crate::types::analysis::ClassType::Directive => "directive",
            crate::types::analysis::ClassType::Pipe => "pipe",
            crate::types::analysis::ClassType::NgModule => "ngmodule",
            crate::types::analysis::ClassType::Injectable
            | crate::types::analysis::ClassType::Service => "injectable",
        }
        .to_string();

        let file_path =
            path_lookup.map(|lookup| lookup(d.reference.file).to_string_lossy().into_owned());

        Self {
            name: d.reference.name.clone(),
            r#ref: d.ref_meta.clone(),
            ref_in_declaring_module: d.ref_in_declaring_module.clone(),
            name_span: d.name_span,
            declaration_type,
            selector: d.selector.clone(),
            pipe_name: d.pipe_name.clone(),
            is_standalone: d.is_standalone,
            export_as: d.export_as.clone(),
            file_id: d.reference.file,
            file_path,
            host_directives: d.host_directives.clone().map(|entries| {
                let consumer_path = path_lookup.map(|lookup| lookup(d.reference.file));
                entries
                    .into_iter()
                    .map(|e| {
                        e.into_wire(
                            d.reference.file,
                            consumer_path.as_deref(),
                            path_lookup,
                            kind_lookup,
                        )
                    })
                    .collect()
            }),
            fields: d.fields.clone(),
            flattened_fields: d.flattened_fields.clone(),
            ng_content_selectors: d.ng_content_selectors.clone(),
            type_parameters: d.type_parameters.clone(),
            has_ng_template_context_guard: d.has_ng_template_context_guard,
            ng_template_guards: d.ng_template_guards.clone(),
            animation_trigger_names: d.animation_trigger_names.clone(),
            has_ng_field_directive: d.has_ng_field_directive,
            public_methods: d.public_methods.clone(),
            is_forward_ref: d.is_forward_ref,
            is_structural: d.is_structural,
            cycle_prone: d.cycle_prone,
            cycle_path: d.cycle_path.clone(),
            is_exported: d.is_exported,
            has_non_exported_bounds: d.has_non_exported_bounds,
            is_explicitly_deferred: d.is_explicitly_deferred,
            deferred_blocks: d.deferred_blocks.clone(),
            resolved_host_directives: d.resolved_host_directives.as_ref().map(|hds| {
                hds.iter()
                    .map(|hd| ResolvedHostDirectiveMetadata::to_wire(hd, path_lookup, kind_lookup))
                    .collect()
            }),
        }
    }
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompilationChunk {
    pub files: Vec<AnalysisResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub static_edges: Option<HashMap<String, Vec<FileId>>>,
    /// Files that were in the program on the previous analysis pass and are no longer reachable.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub removed_files: Option<Vec<String>>,
    /// Declaration files whose path alone does not identify them as `.d.ts` (virtual modules or
    /// non-`.d.ts` paths with host format `dts`), surfaced so TS consumers can filter diagnostics
    /// and handle incremental invalidations without seeing them in `files`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub declaration_files: Option<Vec<String>>,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateUsage {
    pub ts_file_path: String,
    pub symbol_id: u32,
}

/// A resource URL resolved and read on behalf of the TypeScript layer (`Analyzer::read_resource`),
/// so that stylesheets it discovers itself (`<link rel="stylesheet">` in a template) load exactly
/// like the decorator's `templateUrl`/`styleUrls`.
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedResource {
    /// The canonical path or virtual resource ID the URL resolved to, as
    /// `UrlMetadata::resolved_path` reports it.
    pub resolved_path: String,
    /// Kind of `resolved_path` (`"path"` or `"virtual"`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id_kind: Option<crate::host::IdKind>,
    /// The file's text; absent when the resolved path could not be read (`NG2008`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    /// Failure message reported by `AnalysisHost` when resolving or loading the resource failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}
