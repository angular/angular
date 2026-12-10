use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use crate::query::module_scope::NgModuleScopeRegistry;
use crate::query::{FileId, ReferenceId};
use crate::{types::analysis::DeclarationData, FileData, NgModuleComponentMap, ParsedFile};

#[derive(Clone, Debug)]
pub struct CachedResult {
    pub value: Arc<QueryValue>,
    pub dependencies: HashSet<FileId>,
}

/// Identity of a single analyzer query.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum QueryKey {
    /// Cross-file semantic analysis for a file (Stage 2).
    AnalyzeFileSemantic(FileId),
    /// Single-file syntactic extraction (`analyzer::analyze_parsed`, run under the `ParseFile`
    /// lock), followed — with the lock released — by the Stage 1 resource pass
    /// (`analyzer::load_syntax_resources`), resource registration, and resolution of the file's
    /// import specifiers to on-disk TS sources.
    AnalyzeFileSyntax(FileId),
    /// [`QueryKey::AnalyzeFileSyntax`] with consumer-visible declaration metadata (selectors, pipe
    /// names, `exportAs`, inputs/outputs) completed across files via the partial evaluator, and the
    /// symbol table rebuilt from it; other files read template-dependency metadata from this table.
    /// Invariant: depends only on the evaluator (syntax/parse queries), never on scopes or semantic
    /// analysis, so any query may read it without forming a cycle.
    AnalyzeFileEvaluated(FileId),
    /// Wire-projected [`crate::AnalysisResult`] and chunk grouping info for a file.
    AnalyzeFileWire { file_id: FileId, is_optimized: bool },
    /// Parsed AST and semantic index for a source file in a self-contained arena.
    ParseFile(FileId),
    /// All declarations (components/directives/pipes) transitively exported by an NgModule.
    NgModuleExportsScope(ReferenceId),
    /// Full compilation scope (imports + declarations) visible to templates inside an NgModule.
    NgModuleImportsScope(ReferenceId),
    /// In-unit compilation scope (imports + declarations restricted to the compilation unit's
    /// entrypoints) used by `generateExtraImportsInLocalMode`.
    LocalNgModuleImportsScope(ReferenceId),
    /// Export map of a package entry point (upstream's `moduleExportsCache`).
    ModuleExportMap(FileId),
    /// Singleton: component → owning-NgModule mapping across [`QueryKey::ProgramFiles`].
    ComponentMapping,
    /// Singleton: NgModule scope validation across [`QueryKey::ProgramFiles`] — the NG6xxx
    /// diagnostics each source NgModule owns and whether its scope is poisoned. Whole-program
    /// because ngtsc's cycle reporting depends on the order modules are resolved in.
    NgModuleScopeRegistry,
    /// Singleton: tsconfig root files plus every local TS source reachable via static and dynamic
    /// imports. Whole-program questions iterate this, never the roots alone: a CLI app's tsconfig
    /// names only `main.ts`, and lazy feature modules are reached only via `loadChildren`.
    ProgramFiles,
    /// Singleton: the tsconfig's `.d.ts` files that may declare each ambient module, keyed by
    /// the `declare module '<specifier>'` name, found by a textual scan rather than a parse.
    AmbientModuleFiles,
    /// Singleton: entrypoint IDs and global extra imports for `generateExtraImportsInLocalMode`.
    LocalExtraImports,
}

impl QueryKey {
    /// The file this key caches a per-file result for; `None` for NgModule-scope and
    /// whole-program keys.
    pub fn file_id(&self) -> Option<FileId> {
        match *self {
            Self::AnalyzeFileSemantic(file_id)
            | Self::AnalyzeFileSyntax(file_id)
            | Self::AnalyzeFileEvaluated(file_id)
            | Self::AnalyzeFileWire { file_id, .. }
            | Self::ParseFile(file_id)
            | Self::ModuleExportMap(file_id) => Some(file_id),
            Self::NgModuleExportsScope(_)
            | Self::NgModuleImportsScope(_)
            | Self::LocalNgModuleImportsScope(_)
            | Self::ComponentMapping
            | Self::NgModuleScopeRegistry
            | Self::ProgramFiles
            | Self::AmbientModuleFiles
            | Self::LocalExtraImports => None,
        }
    }

    /// The file to attribute this query to in perf summaries (`slowest` entries).
    ///
    /// Includes [`Self::NgModuleExportsScope`], [`Self::NgModuleImportsScope`], and
    /// [`Self::LocalNgModuleImportsScope`] via the NgModule's declaring file without widening
    /// [`Self::file_id`], which cache invalidation uses to mark per-file results dirty.
    pub fn perf_file_id(&self) -> Option<FileId> {
        match *self {
            Self::NgModuleExportsScope(ref_id)
            | Self::NgModuleImportsScope(ref_id)
            | Self::LocalNgModuleImportsScope(ref_id) => Some(ref_id.file),
            _ => self.file_id(),
        }
    }

    /// Variant names, indexed by [`Self::kind_index`]. The perf layer maps a query span's
    /// `kind` field back to its name here.
    pub const KIND_NAMES: [&'static str; 14] = [
        "AnalyzeFileSemantic",
        "AnalyzeFileSyntax",
        "AnalyzeFileEvaluated",
        "AnalyzeFileWire",
        "ParseFile",
        "NgModuleExportsScope",
        "NgModuleImportsScope",
        "ModuleExportMap",
        "ComponentMapping",
        "NgModuleScopeRegistry",
        "ProgramFiles",
        "AmbientModuleFiles",
        "LocalExtraImports",
        "LocalNgModuleImportsScope",
    ];

    /// Position of this key's variant in [`Self::KIND_NAMES`].
    pub fn kind_index(&self) -> usize {
        match self {
            Self::AnalyzeFileSemantic(_) => 0,
            Self::AnalyzeFileSyntax(_) => 1,
            Self::AnalyzeFileEvaluated(_) => 2,
            Self::AnalyzeFileWire { .. } => 3,
            Self::ParseFile(_) => 4,
            Self::NgModuleExportsScope(_) => 5,
            Self::NgModuleImportsScope(_) => 6,
            Self::ModuleExportMap(_) => 7,
            Self::ComponentMapping => 8,
            Self::NgModuleScopeRegistry => 9,
            Self::ProgramFiles => 10,
            Self::AmbientModuleFiles => 11,
            Self::LocalExtraImports => 12,
            Self::LocalNgModuleImportsScope(_) => 13,
        }
    }

    /// The variant name, used as the perf span's display name and summary key.
    pub fn name(&self) -> &'static str {
        Self::KIND_NAMES[self.kind_index()]
    }
}

/// `enumerateExportsOfModule`'s `exportMap`, keyed by `(declaring file, declared name)`.
pub type ModuleExportMap = std::collections::HashMap<(FileId, String), String>;

/// Index of `declare module '<specifier>'` declarations across the tsconfig's `.d.ts` files.
#[derive(Clone, Debug, Default)]
pub struct AmbientModuleFiles {
    /// Non-relative module specifier → the `.d.ts` files that may declare it, in tsconfig order.
    pub by_specifier: std::collections::HashMap<String, Vec<FileId>>,
    /// Resolved target [`FileId`] → `(declaring_dts_file_id, raw_specifier)` pairs for relative
    /// `declare module './...'` augmentations, in tsconfig order.
    pub by_target_file: std::collections::HashMap<FileId, Vec<(FileId, String)>>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LocalExtraImportsData {
    pub entrypoints_ids: HashSet<FileId>,
    pub global_extra_imports: Vec<(FileId, String)>,
}

pub type WireFileResult = (
    Result<crate::AnalysisResult, String>,
    crate::compiler::analyzer::FileChunkInfo,
);

#[derive(Clone, Debug)]
pub struct NgModuleImportsScopeData {
    pub declarations: Vec<DeclarationData>,
    pub is_complete: bool,
}

/// Tagged query result stored in the query cache.
pub enum QueryValue {
    /// Single-file analysis ([`QueryKey::AnalyzeFileSyntax`]).
    Syntax(Arc<FileData>),
    /// Single-file analysis with cross-file declaration metadata evaluated
    /// ([`QueryKey::AnalyzeFileEvaluated`]).
    Evaluated(Arc<FileData>),
    /// Cross-file resolved analysis ([`QueryKey::AnalyzeFileSemantic`]).
    Semantic(Arc<FileData>),
    /// Wire-projected file result ([`QueryKey::AnalyzeFileWire`]).
    Wire(Arc<WireFileResult>),
    /// Parsed source file ([`QueryKey::ParseFile`]).
    ParsedFile(Arc<Mutex<ParsedFile>>),
    /// An NgModule exports scope or local-only imports scope.
    Scope(Arc<Vec<DeclarationData>>),
    /// An NgModule imports compilation scope.
    ImportsScope(Arc<NgModuleImportsScopeData>),
    /// A package entry point's export map.
    ExportMap(Arc<ModuleExportMap>),
    /// The component → NgModule mapping singleton.
    ComponentMap(Arc<NgModuleComponentMap>),
    /// The NgModule scope validation singleton ([`QueryKey::NgModuleScopeRegistry`]).
    ScopeRegistry(Arc<NgModuleScopeRegistry>),
    /// The program's files ([`QueryKey::ProgramFiles`]), roots first in tsconfig order, then the
    /// files they import in breadth-first discovery order.
    ProgramFiles(Arc<Vec<FileId>>),
    /// Candidate files per ambient module specifier ([`QueryKey::AmbientModuleFiles`]).
    AmbientModuleFiles(Arc<AmbientModuleFiles>),
    /// Cached entrypoint IDs and global extra imports ([`QueryKey::LocalExtraImports`]).
    LocalExtraImports(Arc<LocalExtraImportsData>),
}

impl std::fmt::Debug for QueryValue {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Syntax(v) => write!(f, "Syntax({})", v.file_path.display()),
            Self::Evaluated(v) => write!(f, "Evaluated({})", v.file_path.display()),
            Self::Semantic(v) => write!(f, "Semantic({})", v.file_path.display()),
            Self::Wire(_) => write!(f, "Wire"),
            Self::ParsedFile(_) => write!(f, "ParsedFile"),
            Self::Scope(v) => write!(f, "Scope({} decls)", v.len()),
            Self::ImportsScope(v) => {
                write!(
                    f,
                    "ImportsScope({} decls, complete={})",
                    v.declarations.len(),
                    v.is_complete
                )
            }
            Self::ExportMap(v) => write!(f, "ExportMap({} decls)", v.len()),
            Self::ComponentMap(v) => {
                write!(f, "ComponentMap({} entries)", v.component_to_module.len())
            }
            Self::ScopeRegistry(_) => write!(f, "ScopeRegistry"),
            Self::ProgramFiles(v) => write!(f, "ProgramFiles({} files)", v.len()),
            Self::AmbientModuleFiles(v) => write!(
                f,
                "AmbientModuleFiles({} specifiers, {} relative targets)",
                v.by_specifier.len(),
                v.by_target_file.len()
            ),
            Self::LocalExtraImports(v) => {
                write!(
                    f,
                    "LocalExtraImports({} imports)",
                    v.global_extra_imports.len()
                )
            }
        }
    }
}
