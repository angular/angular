use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use crate::query::engine::QueryEngine;
use crate::query::keys::{QueryKey, QueryValue};
use crate::query::{FileId, ReferenceId};
use crate::{types::analysis::DeclarationData, FileData, NgModuleComponentMap};

/// Context passed down during query execution to track dependencies.
#[derive(Clone)]
pub struct QueryContext {
    pub engine: Arc<QueryEngine>,
    pub(crate) dependencies: Arc<Mutex<HashSet<FileId>>>,
}

impl std::fmt::Debug for QueryContext {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("QueryContext")
            .field("dependencies", &self.dependencies)
            .finish()
    }
}

impl QueryContext {
    pub fn new(engine: Arc<QueryEngine>) -> Self {
        Self {
            engine,
            dependencies: Arc::new(Mutex::new(HashSet::new())),
        }
    }

    pub fn record_file(&self, file_id: FileId) {
        if let Ok(mut guard) = self.dependencies.lock() {
            guard.insert(file_id);
        }
    }

    pub fn extend_dependencies(&self, deps: impl IntoIterator<Item = FileId>) {
        if let Ok(mut guard) = self.dependencies.lock() {
            guard.extend(deps);
        }
    }

    pub fn dependencies(&self) -> HashSet<FileId> {
        if let Ok(guard) = self.dependencies.lock() {
            guard.clone()
        } else {
            HashSet::new()
        }
    }

    /// Resolve `req` from `importer` through the engine's resolution cache
    /// ([`QueryEngine::resolve_request_cached`]), recording both `importer` and (when resolution
    /// fails) `UNRESOLVED_IMPORTS_FILE_ID` on this query context.
    ///
    /// The cache is keyed by `importer` while the host is asked about `req.importer`, so both must
    /// name the same module. Debug builds assert it.
    pub async fn resolve_request(
        &self,
        importer: FileId,
        req: crate::host::ResolveRequest,
    ) -> Result<Option<(FileId, crate::host::ResolvedModule)>, crate::host::HostError> {
        self.record_file(importer);
        let outcome = self.engine.resolve_request_cached(importer, req).await;
        if !matches!(outcome, Ok(Some(_))) {
            self.record_file(crate::query::engine::UNRESOLVED_IMPORTS_FILE_ID);
        }
        outcome
    }

    /// [`Self::resolve_request`] for a plain `specifier` lookup of the given `kind` from
    /// `importer`, without import attributes. A host failure is reported as unresolved.
    pub async fn resolve_from_id(
        &self,
        importer: FileId,
        specifier: &str,
        kind: crate::host::ImportKind,
    ) -> Option<(FileId, crate::host::ResolvedModule)> {
        let importer_id = self.engine.lookup_id(importer);
        let req = crate::host::ResolveRequest::new(importer_id, specifier, kind);
        self.resolve_request(importer, req).await.ok().flatten()
    }

    /// [`Self::resolve_from_id`] for an importer and a result named by filesystem path, interning
    /// `importer_path` if it wasn't already.
    pub async fn resolve_from_path(
        &self,
        importer_path: &std::path::Path,
        specifier: &str,
        kind: crate::host::ImportKind,
    ) -> Option<(FileId, std::path::PathBuf)> {
        let importer = self.engine.intern_path(importer_path);
        let (target_id, _) = self.resolve_from_id(importer, specifier, kind).await?;
        Some((target_id, self.engine.lookup_path(target_id)))
    }

    async fn query_with_deps(&self, key: QueryKey) -> Arc<QueryValue> {
        let cached = self.engine.query(key).await;
        self.extend_dependencies(cached.dependencies.iter().copied());
        cached.value.clone()
    }

    pub async fn analyze_file_semantic(&self, file_id: FileId) -> Arc<FileData> {
        match &*self
            .query_with_deps(QueryKey::AnalyzeFileSemantic(file_id))
            .await
        {
            QueryValue::Semantic(r) => r.clone(),
            _ => unreachable!("AnalyzeFileSemantic must yield Semantic"),
        }
    }

    pub async fn analyze_file_wire(
        &self,
        file_id: FileId,
        is_optimized: bool,
    ) -> Arc<crate::query::keys::WireFileResult> {
        use futures::FutureExt;
        let key = QueryKey::AnalyzeFileWire {
            file_id,
            is_optimized,
        };
        let cached = if let Some(shared) = self.engine.cache.get(&key) {
            shared.await
        } else {
            let (res, cacheable_epoch) = self.engine.clone().execute_tracked(key).await;
            if let Some(started) = cacheable_epoch {
                let (remote, handle) = futures::future::ready(res.clone()).remote_handle();
                let _ = remote.now_or_never();
                self.engine.cache_if_kind_unchanged(
                    key,
                    handle.shared(),
                    &res.dependencies,
                    started,
                );
            }
            res
        };
        self.extend_dependencies(cached.dependencies.iter().copied());
        match &*cached.value {
            QueryValue::Wire(r) => r.clone(),
            _ => unreachable!("AnalyzeFileWire must yield Wire"),
        }
    }

    pub async fn analyze_file_syntax(&self, file_id: FileId) -> Arc<FileData> {
        match &*self
            .query_with_deps(QueryKey::AnalyzeFileSyntax(file_id))
            .await
        {
            QueryValue::Syntax(r) => r.clone(),
            _ => unreachable!("AnalyzeFileSyntax must yield Syntax"),
        }
    }

    /// The file's analysis with declaration metadata evaluated across files
    /// ([`QueryKey::AnalyzeFileEvaluated`]).
    pub async fn analyze_file_evaluated(&self, file_id: FileId) -> Arc<FileData> {
        match &*self
            .query_with_deps(QueryKey::AnalyzeFileEvaluated(file_id))
            .await
        {
            QueryValue::Evaluated(r) => r.clone(),
            _ => unreachable!("AnalyzeFileEvaluated must yield Evaluated"),
        }
    }

    /// Resolve [`crate::analyzer::WireContext::declaring_exports`] for `file_data`.
    pub async fn declaring_export_names(
        &self,
        file_data: &FileData,
    ) -> crate::analyzer::import_emit::DeclaringExportNames {
        let mut wanted: std::collections::HashMap<FileId, Vec<String>> = Default::default();
        for (file, name) in file_data.wire_reference_decls() {
            wanted.entry(file).or_default().push(name);
        }
        let mut out = crate::analyzer::import_emit::DeclaringExportNames::new();
        for (file, names) in wanted {
            let syntax = self.analyze_file_syntax(file).await;
            for name in names {
                let exported = syntax.exported_name_of(&name);
                out.insert((file, name), exported);
            }
        }
        out
    }

    /// The name `reference`'s declaring file publishes it under, or `None` if unexported.
    pub async fn declaring_export_name(
        &self,
        reference: &crate::types::analysis::Reference,
    ) -> Option<String> {
        self.analyze_file_syntax(reference.file)
            .await
            .exported_name_of(&reference.name)
    }

    pub async fn parse_file(&self, file_id: FileId) -> Arc<Mutex<crate::ParsedFile>> {
        match &*self.query_with_deps(QueryKey::ParseFile(file_id)).await {
            QueryValue::ParsedFile(r) => r.clone(),
            _ => unreachable!("ParseFile must yield ParsedFile"),
        }
    }

    /// The format that decides whether `file_id` joins the program closure or an `@NgModule`
    /// chunk: its effective format (recorded by a host resolution or load, a `FileUpdate`, or an
    /// earlier parse, else a path's extension), or else the format it parses with.
    ///
    /// A host may supply a module's format only with its `LoadResult`, so a format that is still
    /// unknown can only be learned by loading `file_id`. That costs a host `load` and makes this
    /// query depend on `file_id`, so an edit to it re-runs the query.
    pub async fn effective_or_parsed_format(
        &self,
        file_id: FileId,
    ) -> Option<crate::host::ModuleFormat> {
        if let Some(format) = self.engine.lookup_effective_format(file_id) {
            return Some(format);
        }
        let (module_id, id_kind) = self.engine.lookup_module(file_id);
        match id_kind {
            // A path with no recorded format whose extension marks a non-module asset (`.json`,
            // `.css`, ...; under a synchronous host, any file without a TS/JS extension) can't
            // learn one by parsing: skip the host `load` and its "module format is required"
            // warning, as `get_metadata_for_file_id` does.
            crate::host::IdKind::Path
                if self
                    .engine
                    .is_excluded_by_extension(&self.engine.lookup_path(file_id)) =>
            {
                return None;
            }
            // Mirrors `parse_file_body`: a synchronous or overlay-backed virtual module without an
            // explicit format defaults to TypeScript without needing a parse.
            crate::host::IdKind::Virtual
                if self.engine.is_synchronous_host() || self.engine.host.has_overlay(&module_id) =>
            {
                return Some(crate::host::ModuleFormat::Ts);
            }
            _ => {}
        }
        let parsed = self.parse_file(file_id).await;
        let guard = parsed.lock().unwrap();
        guard.borrow_owner().format
    }

    pub async fn ngmodule_exports_scope(
        &self,
        reference_id: ReferenceId,
    ) -> Arc<Vec<DeclarationData>> {
        match &*self
            .query_with_deps(QueryKey::NgModuleExportsScope(reference_id))
            .await
        {
            QueryValue::Scope(r) => r.clone(),
            _ => unreachable!("NgModuleExportsScope must yield Scope"),
        }
    }

    /// Cached export map of a package entry point (upstream's `moduleExportsCache`).
    pub async fn module_export_map(
        &self,
        file_id: FileId,
    ) -> Arc<crate::query::keys::ModuleExportMap> {
        match &*self
            .query_with_deps(QueryKey::ModuleExportMap(file_id))
            .await
        {
            QueryValue::ExportMap(r) => r.clone(),
            _ => unreachable!("ModuleExportMap must yield ExportMap"),
        }
    }

    pub async fn ngmodule_imports_scope(
        &self,
        reference_id: ReferenceId,
    ) -> Arc<crate::query::keys::NgModuleImportsScopeData> {
        match &*self
            .query_with_deps(QueryKey::NgModuleImportsScope(reference_id))
            .await
        {
            QueryValue::ImportsScope(r) => r.clone(),
            _ => unreachable!("NgModuleImportsScope must yield ImportsScope"),
        }
    }

    /// In-unit compilation scope (declarations from the compilation unit's entrypoints only) for
    /// `generateExtraImportsInLocalMode` ([`QueryKey::LocalNgModuleImportsScope`]).
    pub async fn local_ngmodule_imports_scope(
        &self,
        reference_id: ReferenceId,
    ) -> Arc<Vec<DeclarationData>> {
        match &*self
            .query_with_deps(QueryKey::LocalNgModuleImportsScope(reference_id))
            .await
        {
            QueryValue::Scope(r) => r.clone(),
            _ => unreachable!("LocalNgModuleImportsScope must yield Scope"),
        }
    }

    pub fn record_component_mapping_deps(&self, mapping: &NgModuleComponentMap, file_id: FileId) {
        self.record_file(file_id);
        if let Some(deps) = mapping.file_dependencies.get(&file_id) {
            self.extend_dependencies(deps.iter().copied());
        }
    }

    pub async fn component_mapping(&self) -> Arc<NgModuleComponentMap> {
        self.record_file(crate::query::engine::ROOTS_FILE_ID);
        let key = QueryKey::ComponentMapping;
        let cached = self.engine.query(key).await;
        match &*cached.value {
            QueryValue::ComponentMap(r) => r.clone(),
            _ => unreachable!("ComponentMapping must yield ComponentMap"),
        }
    }

    pub async fn component_mapping_for(&self, file_id: FileId) -> Arc<NgModuleComponentMap> {
        let mapping = self.component_mapping().await;
        self.record_component_mapping_deps(&mapping, file_id);
        mapping
    }

    pub fn record_ngmodule_scope_deps(
        &self,
        registry: &crate::query::module_scope::NgModuleScopeRegistry,
        module: ReferenceId,
    ) {
        self.record_file(module.file);
        if let Some(deps) = registry.module_dependencies(module) {
            self.extend_dependencies(deps.iter().copied());
        }
    }

    pub async fn ngmodule_scope_registry(
        &self,
    ) -> Arc<crate::query::module_scope::NgModuleScopeRegistry> {
        self.record_file(crate::query::engine::ROOTS_FILE_ID);
        let key = QueryKey::NgModuleScopeRegistry;
        let cached = self.engine.query(key).await;
        match &*cached.value {
            QueryValue::ScopeRegistry(r) => r.clone(),
            _ => unreachable!("NgModuleScopeRegistry must yield ScopeRegistry"),
        }
    }

    pub async fn ngmodule_scope_registry_for(
        &self,
        module: ReferenceId,
    ) -> Arc<crate::query::module_scope::NgModuleScopeRegistry> {
        let registry = self.ngmodule_scope_registry().await;
        self.record_ngmodule_scope_deps(&registry, module);
        registry
    }

    pub async fn local_extra_imports(&self) -> Arc<crate::query::keys::LocalExtraImportsData> {
        let key = QueryKey::LocalExtraImports;
        let cached = self.engine.query(key).await;
        self.record_file(crate::query::engine::ROOTS_FILE_ID);
        let data = match &*cached.value {
            QueryValue::LocalExtraImports(r) => r.clone(),
            _ => unreachable!("LocalExtraImports must yield LocalExtraImports"),
        };
        self.extend_dependencies(data.entrypoints_ids.iter().copied());
        data
    }

    /// Tsconfig roots plus their import closure, including dynamic imports ([`QueryKey::ProgramFiles`]).
    pub async fn program_files(&self) -> Arc<Vec<FileId>> {
        match &*self.query_with_deps(QueryKey::ProgramFiles).await {
            QueryValue::ProgramFiles(r) => r.clone(),
            _ => unreachable!("ProgramFiles must yield ProgramFiles"),
        }
    }

    pub async fn ambient_module_files(&self) -> Arc<crate::query::keys::AmbientModuleFiles> {
        match &*self.query_with_deps(QueryKey::AmbientModuleFiles).await {
            QueryValue::AmbientModuleFiles(r) => r.clone(),
            _ => unreachable!("AmbientModuleFiles must yield AmbientModuleFiles"),
        }
    }

    /// Candidate tsconfig `.d.ts` files that may declare `declare module '<specifier>'`, without
    /// depending on every `.d.ts` in the tsconfig. Records that `consumer_file` looked up
    /// `specifier`, so editing an unrelated `.d.ts` only evicts `consumer_file` if it starts or
    /// stops declaring `specifier`.
    pub async fn ambient_module_candidates(
        &self,
        specifier: &str,
        consumer_file: FileId,
    ) -> Vec<FileId> {
        self.record_file(crate::query::engine::ROOTS_FILE_ID);
        self.record_file(consumer_file);
        self.engine
            .record_ambient_module_dependent(specifier, consumer_file);
        let cached = self.engine.query(QueryKey::AmbientModuleFiles).await;
        let QueryValue::AmbientModuleFiles(index) = &*cached.value else {
            unreachable!("AmbientModuleFiles must yield AmbientModuleFiles");
        };
        index.get(specifier).cloned().unwrap_or_default()
    }

    /// The first `.d.ts` at or after `position` in the tsconfig's `files` that may declare
    /// ambient global value `name`, and its position (see
    /// [`QueryEngine::next_ambient_global_candidate`]). Records that `consumer_file` looked up
    /// `name` rather than depending on every `.d.ts` scanned, so editing one only evicts
    /// `consumer_file` if it starts or stops declaring `name`.
    pub async fn next_ambient_global_candidate(
        &self,
        name: &str,
        consumer_file: FileId,
        position: usize,
    ) -> Option<(usize, FileId)> {
        self.record_file(crate::query::engine::ROOTS_FILE_ID);
        self.record_file(consumer_file);
        self.engine
            .record_ambient_global_dependent(name, consumer_file);
        self.engine
            .next_ambient_global_candidate(name, position)
            .await
    }

    pub async fn has_path(&self, start: FileId, target: FileId) -> bool {
        self.record_file(crate::query::engine::ROOTS_FILE_ID);
        let graph = self.engine.get_or_build_import_graph().await;
        let (found, visited) = graph.has_path_with_deps(start, target);
        self.extend_dependencies(visited);
        found
    }

    pub async fn find_path(&self, start: FileId, target: FileId) -> Option<Vec<FileId>> {
        self.record_file(crate::query::engine::ROOTS_FILE_ID);
        let graph = self.engine.get_or_build_import_graph().await;
        let (path, visited) = graph.find_path_with_deps(start, target);
        self.extend_dependencies(visited);
        path
    }
}

impl std::ops::Deref for QueryContext {
    type Target = QueryEngine;

    fn deref(&self) -> &Self::Target {
        &self.engine
    }
}
