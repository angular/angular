use super::metadata::{
    AngularFieldMetadata, DeclarationTuple, HostDirectiveMetadata, LegacyAnimationTriggerNames,
    SpanMetadata, TemplateGuardMetadata, TypeParameterMetadata,
};
use crate::evaluator::Resolved;
use crate::query::{FileId, ReferenceId};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// Package or external specifier and exported name through which a symbol is published
/// (`bestGuessOwningModule`).
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct OwningReference {
    /// Source-written specifier (e.g. `@angular/router`, `/@ext/ui`, or `./vendor/ext`),
    /// constructed only from source provenance via [`OwningReference::from_source_specifier`] or
    /// [`OwningReference::from_external_specifier`].
    specifier: String,
    export_name: String,
    /// The importer (`FileId`) where `specifier` was written (ngtsc's
    /// `OwningModule.resolutionContext`), whether [`crate::host::IdKind::Path`] or
    /// [`crate::host::IdKind::Virtual`], so the package entry point is resolved from it. `None`
    /// when the specifier has no known importer (propagated through `.d.ts` metadata, or an
    /// import that did not resolve).
    resolution_context: Option<FileId>,
    /// When the importer is [`crate::host::IdKind::Path`] and `specifier` is relative (`./...` or
    /// `../...`), the importer file path so consumers in other directories rebase `specifier`
    /// without using the resolved file path.
    relative_to: Option<PathBuf>,
}

impl OwningReference {
    /// Construct from a literal non-relative module specifier written in source or propagated
    /// through `.d.ts` metadata (`Reference.bestGuessOwningModule` in `imports/src/references.ts`).
    /// Never reconstruct one from a file path. A specifier read from an import or re-export also
    /// records its importer with [`Self::with_resolution_context`].
    pub fn from_source_specifier(
        specifier: impl Into<String>,
        export_name: impl Into<String>,
    ) -> Self {
        Self {
            specifier: specifier.into(),
            export_name: export_name.into(),
            resolution_context: None,
            relative_to: None,
        }
    }

    /// Record the file `specifier` was written in, so the package entry point is resolved from
    /// that file rather than from the file of whichever declaration is being looked up.
    pub fn with_resolution_context(mut self, importer: FileId) -> Self {
        self.resolution_context = Some(importer);
        self
    }

    /// Construct from a literal specifier written in source that resolved to a bundle-external
    /// module (`ResolvedModule::external == true`), preserving relative/aliased source specifiers.
    pub fn from_external_specifier(
        specifier: impl Into<String>,
        export_name: impl Into<String>,
        resolution_context: Option<FileId>,
        importer_path: Option<&Path>,
    ) -> Self {
        let specifier = specifier.into();
        let relative_to = importer_path
            .filter(|_| specifier.starts_with('.'))
            .map(Path::to_path_buf);
        Self {
            specifier,
            export_name: export_name.into(),
            resolution_context,
            relative_to,
        }
    }

    /// Copy this owning module's specifier provenance with a different exported symbol name.
    pub fn with_export_name(&self, export_name: impl Into<String>) -> Self {
        Self {
            specifier: self.specifier.clone(),
            export_name: export_name.into(),
            resolution_context: self.resolution_context,
            relative_to: self.relative_to.clone(),
        }
    }

    /// True when `specifier` is bare/package-scoped (neither relative nor rooted).
    pub(crate) fn is_absolute_specifier(specifier: &str) -> bool {
        !specifier.starts_with('.') && !specifier.starts_with('/')
    }

    /// The specifier an importer must write to reach the owning package.
    pub fn specifier(&self) -> &str {
        self.specifier.as_str()
    }

    /// Importer path from which a relative external specifier was written, if any.
    pub fn relative_to(&self) -> Option<&Path> {
        self.relative_to.as_deref()
    }

    /// Importer `FileId` the external specifier was written in and resolves from, relative or not.
    pub fn resolution_context(&self) -> Option<FileId> {
        self.resolution_context
    }

    /// Project [`Self::specifier`] into a consumer's directory when `relative_to` is set (emitting
    /// the resolved structural path when the consumer is [`crate::host::IdKind::Virtual`]);
    /// otherwise return [`Self::specifier`] verbatim.
    pub fn specifier_for_consumer(
        &self,
        consumer_path: Option<&Path>,
        consumer_is_path: bool,
    ) -> String {
        let Some(importer_path) = self.relative_to() else {
            return self.specifier.clone();
        };
        let importer_dir = importer_path.parent().unwrap_or(Path::new("."));
        if !consumer_is_path {
            let joined = importer_dir.join(&self.specifier);
            let target = crate::fs::normalize_path_structural(&joined);
            return crate::fs::path_to_import_specifier(&target);
        }
        let Some(consumer_path) = consumer_path else {
            return self.specifier.clone();
        };
        let consumer_dir = consumer_path.parent().unwrap_or(Path::new("."));
        if importer_dir == consumer_dir {
            return self.specifier.clone();
        }
        let joined = importer_dir.join(&self.specifier);
        let target = crate::fs::normalize_path_structural(&joined);
        let relative =
            pathdiff::diff_paths(&*target, consumer_dir).unwrap_or_else(|| target.into_owned());
        let mut out = relative.to_string_lossy().replace('\\', "/");
        if out.is_empty() {
            return ".".to_string();
        }
        if !relative.is_absolute() && !out.starts_with('.') {
            out = format!("./{out}");
        }
        out
    }

    /// The name that package exports the symbol under.
    pub fn export_name(&self) -> &str {
        self.export_name.as_str()
    }
}

/// A single `hostDirectives` entry before projection into a consuming file's frame (`HostDirectiveMeta` in ngtsc).
#[derive(Clone, Debug, PartialEq)]
pub struct HostDirectiveEntry {
    pub directive: Reference,
    /// True when produced by `forwardRef`, requiring the `hostDirectives` array to be emitted inside a closure.
    pub is_forward_ref: bool,
    pub inputs: Option<Vec<crate::types::metadata::HostDirectiveBinding>>,
    pub outputs: Option<Vec<crate::types::metadata::HostDirectiveBinding>>,
    pub origin_identifiers: Vec<oxc_span::Span>,
}

impl HostDirectiveEntry {
    /// Project this entry into `consumer`'s frame, deciding how that file writes the directive.
    pub(crate) fn into_wire(
        self,
        consumer: FileId,
        consumer_path: Option<&Path>,
        lookup: Option<&(impl Fn(FileId) -> PathBuf + ?Sized)>,
        kind_lookup: Option<&(impl Fn(FileId) -> crate::host::IdKind + ?Sized)>,
    ) -> HostDirectiveMetadata {
        let specifier = self
            .directive
            .specifier_for(consumer, consumer_path, lookup, kind_lookup);
        HostDirectiveMetadata {
            directive: crate::types::metadata::ReferenceMetadata::for_consumer(
                &self.directive,
                consumer,
                specifier,
            ),
            inputs: self.inputs,
            outputs: self.outputs,
            is_forward_ref: self.is_forward_ref,
        }
    }
}

/// Internal declaration reference carrying an optional same-file [`ReferenceId`] from
/// `oxc_semantic` so local/block-scoped classes resolve without falling back to top-level names.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct DeclarationTarget {
    pub local_name: String,
    pub imported_name: Option<String>,
    pub import_source: Option<String>,
    pub local_ref: Option<ReferenceId>,
}

impl DeclarationTarget {
    /// The name to look the symbol up by in `import_source`.
    pub fn export_name(&self) -> &str {
        self.imported_name.as_deref().unwrap_or(&self.local_name)
    }

    pub fn to_wire(&self) -> DeclarationTuple {
        DeclarationTuple {
            local_name: self.local_name.clone(),
            imported_name: self.imported_name.clone(),
            import_source: self.import_source.clone(),
        }
    }
}

/// Internal representation of a declaration reference.
#[derive(Clone, Debug, Eq)]
pub struct Reference {
    pub file: FileId,
    pub name: String,
    /// Target symbol in `file` when known from `oxc_semantic`, disambiguating same-named
    /// classes declared in separate block scopes of the same file.
    pub symbol_id: Option<oxc_semantic::SymbolId>,
    /// External package publishing this symbol (`None` for local or relative workspace files).
    pub owning_reference: Option<OwningReference>,
    /// Local binding name for this symbol in each file that binds it (declaring file, importers,
    /// and binding re-exports). A file absent from the map cannot name the symbol and must import
    /// it, so only insert real bindings, never invented or exported-only names.
    pub aliases: std::collections::HashMap<FileId, String>,
    /// True when exported under the reserved `default` key.
    pub is_default_export: bool,
}

impl PartialEq for Reference {
    fn eq(&self, other: &Self) -> bool {
        self.file == other.file && self.name == other.name && self.symbol_id == other.symbol_id
    }
}

impl std::hash::Hash for Reference {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        self.file.hash(state);
        self.name.hash(state);
        self.symbol_id.hash(state);
    }
}

impl Reference {
    pub fn name(&self) -> &str {
        self.name.as_str()
    }

    pub fn reference_id(&self) -> Option<ReferenceId> {
        self.symbol_id
            .map(|symbol| ReferenceId::new(self.file, symbol))
    }

    /// Exported symbol name to dereference on a generated import (`i1.Foo`, `i1.default`, or a
    /// barrel's renamed export).
    pub fn export_name(&self) -> &str {
        if let Some(owning) = &self.owning_reference {
            return owning.export_name();
        }
        if self.is_default_export {
            return "default";
        }
        &self.name
    }

    /// The identifier `file_id` can write to reach this symbol, falling back to the export
    /// name for files that cannot name it directly.
    pub fn name_in_file(&self, file_id: FileId) -> &str {
        self.aliases
            .get(&file_id)
            .map(|alias| alias.as_str())
            .unwrap_or_else(|| self.export_name())
    }

    /// True when `file_id` already has a binding for this symbol, so it can be referenced
    /// by name instead of through a generated import.
    pub fn is_in_scope_of(&self, file_id: FileId) -> bool {
        self.aliases.contains_key(&file_id)
    }

    /// Module specifier for `consumer` to import this symbol (`None` if declared in `consumer`),
    /// computing relative paths only when both `consumer` and `self.file` are
    /// [`crate::host::IdKind::Path`].
    pub fn specifier_for(
        &self,
        consumer: FileId,
        consumer_path: Option<&Path>,
        lookup: Option<&(impl Fn(FileId) -> PathBuf + ?Sized)>,
        kind_lookup: Option<&(impl Fn(FileId) -> crate::host::IdKind + ?Sized)>,
    ) -> Option<String> {
        let consumer_kind = kind_lookup
            .map(|k| k(consumer))
            .unwrap_or(crate::host::IdKind::Path);
        // Check `owning_reference` first: import-hole references record the importer as `self.file`.
        if let Some(owning) = &self.owning_reference {
            return Some(owning.specifier_for_consumer(
                consumer_path,
                consumer_kind == crate::host::IdKind::Path,
            ));
        }
        if self.file == consumer {
            return None;
        }
        let target = lookup?(self.file);
        let target_kind = kind_lookup
            .map(|k| k(self.file))
            .unwrap_or(crate::host::IdKind::Path);
        match (consumer_kind, target_kind) {
            (crate::host::IdKind::Path, crate::host::IdKind::Path) => Some(
                crate::analyzer::import_emit::relative_specifier_between(consumer_path?, &target),
            ),
            (_, crate::host::IdKind::Virtual) => Some(target.to_string_lossy().into_owned()),
            (crate::host::IdKind::Virtual, crate::host::IdKind::Path) => {
                Some(crate::fs::path_to_import_specifier(&target))
            }
        }
    }
    /// Returns `true` when this reference resolves to a declaration inside `consumer` itself
    /// (excluding unresolved import-hole and synthetic `.d.ts` references whose `file` records
    /// the importer alongside an `owning_reference` and `symbol_id: None`).
    pub fn is_declared_in(&self, consumer: FileId) -> bool {
        self.file == consumer && (self.owning_reference.is_none() || self.symbol_id.is_some())
    }

    pub fn from_value_reference(r: &crate::evaluator::value::ValueReference) -> Self {
        let mut aliases = std::collections::HashMap::new();
        aliases.insert(r.file, r.name.clone());
        aliases.extend(r.aliases.iter().cloned());
        Self {
            file: r.file,
            name: r.name.clone(),
            symbol_id: r
                .reference_id
                .filter(|id| id.file == r.file)
                .map(|id| id.symbol),
            owning_reference: r.owning_reference.clone(),
            aliases,
            is_default_export: r.is_default_export,
        }
    }
}

#[derive(Clone, Debug)]
pub struct DeclarationData {
    pub reference: Reference,
    pub name_span: crate::types::metadata::SpanMetadata,
    pub declaration_type: ClassType,
    pub selector: Option<String>,
    pub pipe_name: Option<String>,
    pub is_standalone: Option<bool>,
    pub export_as: Option<Vec<String>>,
    pub host_directives: Option<Vec<HostDirectiveEntry>>,
    pub fields: Option<Vec<crate::types::metadata::AngularFieldMetadata>>,
    pub flattened_fields: Option<Vec<crate::types::metadata::AngularFieldMetadata>>,
    pub ng_content_selectors: Option<Vec<String>>,
    pub type_parameters: Option<Vec<crate::types::metadata::TypeParameterMetadata>>,
    pub has_ng_template_context_guard: bool,
    pub ng_template_guards: Vec<crate::types::metadata::TemplateGuardMetadata>,
    pub animation_trigger_names: Option<crate::types::metadata::LegacyAnimationTriggerNames>,
    pub host_animation_trigger_names: Option<Vec<String>>,
    pub has_ng_field_directive: bool,
    pub public_methods: Vec<String>,
    pub is_forward_ref: bool,
    pub is_structural: bool,
    /// Reference as written in the emitting file: constructors fill it in the declaring file's
    /// frame, and stage 2 re-projects it per consumer (scope entries are shared across consumers).
    pub ref_meta: crate::types::metadata::ReferenceMetadata,
    /// Reference projected into the declaring NgModule's file for remote scoping (`ɵɵsetComponentScope`),
    /// or `None` for standalone components.
    pub ref_in_declaring_module: Option<crate::types::metadata::ReferenceMetadata>,
    pub cycle_prone: Option<bool>,
    pub cycle_path: Option<Vec<String>>,
    pub is_exported: bool,
    pub has_non_exported_bounds: bool,
    pub is_explicitly_deferred: bool,
    pub deferred_blocks: Option<Vec<String>>,
    /// Resolved `hostDirectives` in the consuming component's frame; `None` if absent or unresolved
    /// (outside a stage-2 scope). Kept attached to the host, not added to the consumer's scope:
    /// ngtsc reaches them only via `HostDirectivesResolver` (`MatchSource.HostDirective`).
    pub resolved_host_directives: Option<Vec<ResolvedHostDirective>>,
}

/// Stage-2 resolved `hostDirectives` entry (`HostDirectiveMeta` with resolved `DeclarationData`).
#[derive(Clone, Debug)]
pub struct ResolvedHostDirective {
    /// The host directive's declaration, with its own `resolved_host_directives` for a chain.
    pub directive: DeclarationData,
    /// The inputs the host exposes, or `None` when it exposes none.
    pub inputs: Option<Vec<crate::types::metadata::HostDirectiveBinding>>,
    /// The outputs the host exposes, or `None` when it exposes none.
    pub outputs: Option<Vec<crate::types::metadata::HostDirectiveBinding>>,
}

impl DeclarationData {
    pub fn deduplicate(decls: &mut Vec<Self>) {
        let mut seen = std::collections::HashSet::new();
        decls.retain(|d| seen.insert(d.reference.clone()));
    }

    pub(crate) fn from_class_info(
        mut reference: Reference,
        local_info: &ClassInfo,
        flattened_info: &ClassInfo,
        is_forward_ref: bool,
    ) -> Option<Self> {
        if reference.file == local_info.reference_id.file {
            reference
                .symbol_id
                .get_or_insert(local_info.reference_id.symbol);
        }
        let ref_meta = crate::types::metadata::ReferenceMetadata::for_local_declaration(
            reference.name.clone(),
        );
        let declaration_type = match local_info.class_type {
            ClassType::Component => ClassType::Component,
            ClassType::Directive => ClassType::Directive,
            ClassType::Pipe => ClassType::Pipe,
            ClassType::NgModule => ClassType::NgModule,
            ClassType::Injectable | ClassType::Service => return None,
        };

        Some(Self {
            reference,
            name_span: local_info.name_span,
            declaration_type,
            selector: local_info.selector.clone(),
            export_as: local_info.export_as.clone(),
            pipe_name: local_info.pipe_name.clone(),
            is_standalone: local_info.is_standalone,
            host_directives: local_info.host_directives.clone(),
            fields: local_info.fields.clone(),
            flattened_fields: flattened_info.fields.clone(),
            ng_content_selectors: local_info.ng_content_selectors.clone(),
            type_parameters: local_info.type_parameters.clone(),
            has_ng_template_context_guard: local_info.has_ng_template_context_guard,
            ng_template_guards: local_info.ng_template_guards.clone(),
            animation_trigger_names: local_info.animation_trigger_names.clone(),
            host_animation_trigger_names: flattened_info.host_animation_trigger_names.clone(),
            has_ng_field_directive: local_info.has_ng_field_directive,
            public_methods: flattened_info.public_methods.clone(),
            is_forward_ref,
            is_structural: local_info.is_structural,
            ref_meta,
            ref_in_declaring_module: None,
            cycle_prone: None,
            cycle_path: None,
            is_exported: local_info.is_exported,
            has_non_exported_bounds: local_info.has_non_exported_bounds,
            is_explicitly_deferred: false,
            deferred_blocks: None,
            resolved_host_directives: None,
        })
    }

    pub(crate) fn from_class_data(
        name: String,
        class: &crate::analyzer::ClassData,
        is_forward_ref: bool,
        source_text: &str,
        converter: &crate::utils::Utf8ToUtf16,
    ) -> Option<Self> {
        use crate::analyzer::DecoratorData;

        let (declaration_type, selector, pipe_name, is_standalone, export_as, host_directives) =
            match &class.decorator {
                DecoratorData::Component(c) => (
                    ClassType::Component,
                    c.effective_selector(),
                    None,
                    Some(c.directive.standalone),
                    c.directive.export_as_names(),
                    c.directive
                        .host_directives
                        .as_ref()
                        .and_then(Resolved::get_optional),
                ),
                DecoratorData::Directive(d) => (
                    ClassType::Directive,
                    d.effective_selector(),
                    None,
                    Some(d.standalone),
                    d.export_as_names(),
                    d.host_directives.as_ref().and_then(Resolved::get_optional),
                ),
                DecoratorData::Pipe(p) => (
                    ClassType::Pipe,
                    None,
                    p.name.as_ref().and_then(Resolved::get_optional),
                    p.standalone,
                    None,
                    None,
                ),
                DecoratorData::NgModule(_) => {
                    (ClassType::NgModule, None, None, Some(false), None, None)
                }
                _ => return None,
            };

        let animation_trigger_names = match &class.decorator {
            DecoratorData::Component(c) => c.animation_trigger_names.clone(),
            _ => None,
        };
        let members = match &class.decorator {
            DecoratorData::Component(c) => Some(&c.directive),
            DecoratorData::Directive(d) => Some(d),
            _ => None,
        };
        let host_animation_trigger_names = members.and_then(
            crate::analyzer::class_data::extract_host_animation_trigger_names,
        );
        let is_structural = match &class.decorator {
            DecoratorData::Directive(d) => d.is_structural,
            _ => false,
        };

        let fields_metadata = members.map(|m| {
            m.fields
                .iter()
                .map(|f| f.to_wire(source_text, converter))
                .collect::<Vec<_>>()
        });

        let mut aliases = std::collections::HashMap::new();
        aliases.insert(class.reference_id.file, name.clone());
        let reference = Reference {
            file: class.reference_id.file,
            name: name.clone(),
            symbol_id: Some(class.reference_id.symbol),
            owning_reference: None,
            aliases,
            is_default_export: false,
        };
        let ref_meta = crate::types::metadata::ReferenceMetadata::for_local_declaration(
            reference.name.clone(),
        );

        Some(Self {
            reference,
            name_span: crate::types::metadata::SpanMetadata::new(
                class.name_span.unwrap_or_default(),
                converter,
            ),
            declaration_type,
            selector,
            pipe_name,
            is_standalone,
            export_as,
            host_directives,
            fields: fields_metadata.clone(),
            flattened_fields: fields_metadata,
            ng_content_selectors: None,
            type_parameters: class.type_parameters.clone().map(|params| {
                params
                    .into_iter()
                    .map(|p| p.into_wire(source_text, converter))
                    .collect()
            }),
            has_ng_template_context_guard: class.has_ng_template_context_guard,
            ng_template_guards: class.ng_template_guards.clone(),
            animation_trigger_names,
            host_animation_trigger_names,
            has_ng_field_directive: class.has_ng_field_directive,
            public_methods: class.public_methods.clone(),
            is_forward_ref,
            is_structural,
            ref_meta,
            ref_in_declaring_module: None,
            cycle_prone: None,
            cycle_path: None,
            is_exported: class.is_exported,
            has_non_exported_bounds: class.has_non_exported_bounds,
            is_explicitly_deferred: false,
            deferred_blocks: None,
            resolved_host_directives: None,
        })
    }
}

// Internal types for optimize mode
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ClassType {
    Component,
    Directive,
    Injectable,
    NgModule,
    Pipe,
    Service,
}

#[derive(Clone, Debug)]
pub struct ClassInfo {
    pub reference_id: ReferenceId,
    pub(crate) file_path: PathBuf,
    pub class_name: String,
    /// Span of the class name in UTF-16 code units of the declaring file (a wire span, for
    /// `.ts` and `.d.ts` alike); not an oxc byte span.
    pub name_span: SpanMetadata,
    pub(crate) class_type: ClassType,
    pub(crate) selector: Option<String>,
    /// For pipes: the template binding name (e.g., "upcase")
    pub(crate) pipe_name: Option<String>,
    pub(crate) is_standalone: Option<bool>,
    pub is_structural: bool,
    pub export_as: Option<Vec<String>>,
    pub host_directives: Option<Vec<HostDirectiveEntry>>,
    pub fields: Option<Vec<AngularFieldMetadata>>,
    pub exports: Option<Vec<String>>,
    pub ng_content_selectors: Option<Vec<String>>,
    pub type_parameters: Option<Vec<TypeParameterMetadata>>,

    pub has_ng_template_context_guard: bool,
    pub ng_template_guards: Vec<TemplateGuardMetadata>,
    pub schemas: Option<Vec<String>>,
    pub animation_trigger_names: Option<LegacyAnimationTriggerNames>,
    pub host_animation_trigger_names: Option<Vec<String>>,
    pub has_ng_field_directive: bool,
    pub public_methods: Vec<String>,
    pub raw_imports: Option<Vec<DeclarationTarget>>,
    /// ngtsc's `mayDeclareProviders`: the NgModule literal carries a non-empty `providers`.
    pub may_declare_providers: bool,
    pub super_class: Option<DeclarationTarget>,
    pub is_exported: bool,
    pub has_non_exported_bounds: bool,
}

/// Mapping from declared classes to their owning NgModules (`LocalModuleScopeRegistry`).
#[derive(Default)]
pub struct NgModuleComponentMap {
    /// Classes declared by exactly one NgModule, keyed by file and class symbol ID.
    pub component_to_module: HashMap<FileId, HashMap<oxc_semantic::SymbolId, ReferenceId>>,
    /// Classes declared by multiple NgModules (excluded from `component_to_module` and reported as NG6007).
    pub duplicate_declarations: HashMap<FileId, HashMap<oxc_semantic::SymbolId, Vec<ReferenceId>>>,
    /// Per-declared-file dependencies: every file read while evaluating and resolving the
    /// `@NgModule.declarations` of modules that declare a class in `FileId`.
    pub file_dependencies: HashMap<FileId, HashSet<FileId>>,
}

impl NgModuleComponentMap {
    /// The single NgModule declaring the class, or `None` if undeclared or declared by multiple modules.
    pub fn get(&self, target: ReferenceId) -> Option<ReferenceId> {
        self.component_to_module
            .get(&target.file)?
            .get(&target.symbol)
            .copied()
    }

    /// Every NgModule declaring the class when more than one does (`getDuplicateDeclarations`),
    /// otherwise `None`.
    pub fn get_duplicate_declarations(&self, target: ReferenceId) -> Option<&[ReferenceId]> {
        self.duplicate_declarations
            .get(&target.file)?
            .get(&target.symbol)
            .map(Vec::as_slice)
    }

    /// Returns `(declaring_module, duplicate_modules)` for `target`.
    pub fn declaring_ng_modules(
        &self,
        target: ReferenceId,
    ) -> (Option<ReferenceId>, Vec<ReferenceId>) {
        let duplicates = self
            .get_duplicate_declarations(target)
            .map(<[ReferenceId]>::to_vec)
            .unwrap_or_default();
        (self.get(target), duplicates)
    }

    /// Record that `ng_module` declares `target` (`registerDeclarationOfModule`).
    /// Moves the class to `duplicate_declarations` if a second distinct module declares it.
    pub fn register_declaration(&mut self, target: ReferenceId, ng_module: ReferenceId) {
        if let Some(modules) = self
            .duplicate_declarations
            .get_mut(&target.file)
            .and_then(|by_sym| by_sym.get_mut(&target.symbol))
        {
            if !modules.contains(&ng_module) {
                modules.push(ng_module);
            }
            return;
        }

        let owners = self.component_to_module.entry(target.file).or_default();
        let Some(&first) = owners.get(&target.symbol) else {
            owners.insert(target.symbol, ng_module);
            return;
        };
        if first == ng_module {
            return;
        }
        owners.remove(&target.symbol);
        self.duplicate_declarations
            .entry(target.file)
            .or_default()
            .insert(target.symbol, vec![first, ng_module]);
    }

    /// Record the files read while resolving a declaration targeting `file_id`.
    pub fn record_file_dependencies(
        &mut self,
        file_id: FileId,
        deps: impl IntoIterator<Item = FileId>,
    ) {
        self.file_dependencies
            .entry(file_id)
            .or_default()
            .extend(deps);
    }

    /// Files whose single or duplicate `@NgModule` declarations changed between `self` and `other`.
    pub fn changed_files(&self, other: &Self) -> HashSet<FileId> {
        let mut changed = HashSet::new();
        for &file_id in self
            .component_to_module
            .keys()
            .chain(self.duplicate_declarations.keys())
            .chain(other.component_to_module.keys())
            .chain(other.duplicate_declarations.keys())
        {
            if self.component_to_module.get(&file_id) != other.component_to_module.get(&file_id)
                || self.duplicate_declarations.get(&file_id)
                    != other.duplicate_declarations.get(&file_id)
            {
                changed.insert(file_id);
            }
        }
        changed
    }
}

/// Internal per-file analysis result shared by [`crate::QueryKey::AnalyzeFileSyntax`] and
/// [`crate::QueryKey::AnalyzeFileSemantic`], projected to [`crate::AnalysisResult`] at the API
/// boundary via [`FileData::to_wire`].
#[derive(Clone)]
pub struct FileData {
    pub file_id: FileId,
    pub file_path: PathBuf,
    pub format: Option<crate::host::ModuleFormat>,
    pub converter: Arc<crate::utils::Utf8ToUtf16>,

    /// UTF-8 byte offset just past the leading import block. Like every span in `FileData`,
    /// it indexes the source `&str`; [`Self::to_wire`] converts it to UTF-16.
    pub imports_end: u32,
    pub classes: Vec<crate::analyzer::ClassData>,
    /// Static `import` declarations in source order.
    pub import_declarations: Vec<crate::analyzer::ImportDeclarationInfo>,
    pub import_equals_declarations: Vec<crate::analyzer::ImportEqualsDeclarationInfo>,
    pub type_only_exports: Vec<String>,
    /// Resolved on-disk TS paths of static imports (edges of the static import graph).
    pub resolved_dependencies: Vec<PathBuf>,
    /// Resolved on-disk TS paths of dynamic `import()` calls and literal import types (included in
    /// the program closure, excluded from static cycle detection).
    pub dynamic_dependencies: Vec<PathBuf>,
    /// Specifier string-literal spans for static, re-export, type-only, and dynamic dependencies
    /// in source order, used to anchor diagnostics for host failures on unemitted targets.
    pub(crate) dependency_spans: Vec<(String, oxc_span::Span)>,
    /// Declared classes keyed by name. A cross-file `selector` is `None` here in Stage 1;
    /// see `QueryKey::AnalyzeFileEvaluated`.
    pub class_index: Arc<HashMap<String, ClassInfo>>,
    /// Declared classes keyed by `ReferenceId` (same Stage 1 selector caveat as `class_index`).
    pub symbol_index: Arc<HashMap<ReferenceId, ClassInfo>>,
    /// Constructor facts for every class in the file, decorated or not, keyed by `ReferenceId`.
    pub(crate) di_facts: Arc<HashMap<ReferenceId, crate::analyzer::di_facts::ClassDiFacts>>,
    /// Signal member facts for every class in the file, decorated or not, keyed by `ReferenceId`.
    pub(crate) signal_facts:
        Arc<HashMap<ReferenceId, crate::analyzer::signal_facts::ClassSignalFacts>>,
    /// Facts for the top-level function declarations, keyed by name.
    pub(crate) function_facts: Arc<HashMap<String, crate::analyzer::transforms::FunctionFacts>>,
    /// Re-export table (`export … from …`).
    pub file_exports: Arc<crate::analyzer::FileExportInfo>,
    #[cfg_attr(not(test), allow(dead_code))]
    pub errors: Vec<String>,
    pub diagnostics: Vec<crate::NgDiagnostic>,
    pub source_file_validator_diagnostics: Vec<crate::NgDiagnostic>,
    /// Byte offsets for implicit signal `debugName` insertions.
    pub signal_debug_names: Vec<crate::analyzer::signal_debug_name::SignalDebugNameInsertion>,
    /// Whether this file is compiled as part of `@angular/core` itself (see
    /// [`crate::AnalyzerOptions::angular_core_compilation`]). Always `false` for `.d.ts` files.
    pub is_core: bool,
    /// Root-scope runtime binding names for HMR (`None` unless the engine runs with
    /// `enable_hmr`).
    pub top_level_value_bindings: Option<Vec<String>>,
    /// Names in the file a generated namespace import alias must avoid
    /// ([`crate::analyzer::imports::namespace_alias_conflicts`]).
    pub namespace_alias_conflicts: Vec<String>,
}

impl FileData {
    /// Look up an Angular-decorated class in this file. When `reference_id` is present, matches
    /// strictly by symbol identity so a non-Angular local class cannot accidentally resolve to
    /// another same-named decorated class in a different block scope.
    pub(crate) fn lookup_class(
        &self,
        reference_id: Option<ReferenceId>,
        name: &str,
    ) -> Option<&ClassInfo> {
        match reference_id {
            Some(ref_id) => self.symbol_index.get(&ref_id),
            None => self.class_index.get(name),
        }
    }

    pub fn is_dts(&self) -> bool {
        self.format.is_some_and(crate::host::ModuleFormat::is_dts)
    }

    /// Static and dynamic import dependencies included in the program closure (`ProgramFiles`).
    ///
    /// TODO(parity): follow `/// <reference path="…" />` directives (tsc's `processReferencedFiles`).
    pub fn program_dependencies(&self) -> impl Iterator<Item = &PathBuf> {
        self.resolved_dependencies
            .iter()
            .chain(&self.dynamic_dependencies)
    }

    /// Whether any class in this file could require `@NgModule` chunk grouping (either an
    /// `@NgModule` or a non-standalone / dynamically-standalone component, directive, or pipe).
    pub(crate) fn may_have_non_standalone_class(&self) -> bool {
        self.classes.iter().any(|class| match &class.decorator {
            crate::analyzer::DecoratorData::NgModule(m) => !m.is_jit,
            crate::analyzer::DecoratorData::Component(c) => {
                !c.directive.standalone || c.directive.standalone_dynamic
            }
            crate::analyzer::DecoratorData::Directive(d) => !d.standalone || d.standalone_dynamic,
            crate::analyzer::DecoratorData::Pipe(p) => !p.standalone.unwrap_or(false),
            _ => false,
        })
    }

    /// Classes that emit Angular definitions for the given compilation mode. Classes that failed
    /// fatally are excluded here so `FileData` and `AnalysisResult::classes` stay in 1-to-1 lockstep.
    pub fn emitted_classes(
        &self,
        _mode: crate::analyzer::WireMode,
        emit_declaration_only: bool,
        experimental_local_compilation: bool,
    ) -> impl Iterator<Item = &crate::analyzer::ClassData> {
        self.classes
            .iter()
            .filter(move |c| {
                !((emit_declaration_only || experimental_local_compilation)
                    && !c.non_ng_decorator_spans.is_empty())
            })
            // TODO(parity): In ngtsc, a co-located `@Injectable()` on a class whose `@NgModule`
            // fails analysis with a `FatalDiagnosticError` still compiles `ɵprov`/`ɵfac` independently
            // because decorator handlers run per-decorator. Because `ngp` emits `.ng.ts` TypeScript
            // source rather than post-typecheck JS, stripping `@NgModule(...)` or emitting `ɵprov`
            // without `ɵfac` on a fatally errored NgModule class triggers cascading TS6133/TS2339
            // errors; we therefore suppress wire codegen for the entire class in full mode while
            // preserving both `NG6xxx` and `@Injectable` (`NG2003`) diagnostics.
            .filter(move |c| {
                !(!emit_declaration_only
                    && !experimental_local_compilation
                    && matches!(
                        &c.decorator,
                        crate::analyzer::DecoratorData::NgModule(m) if m.analysis_failed
                    ))
            })
    }

    /// Project analysis into the serialized wire shape using the provided `WireContext`.
    pub fn to_wire(
        &self,
        cx: &crate::analyzer::WireContext,
    ) -> Result<crate::AnalysisResult, crate::analyzer::WireError> {
        let classes = self
            .emitted_classes(
                cx.mode,
                cx.emit_declaration_only,
                cx.experimental_local_compilation,
            )
            .map(|c| c.to_wire(cx))
            .collect::<Result<Vec<_>, _>>()?;

        // Every offset is re-expressed through the context's converter, like the classes'
        // spans, so a projection asked for in UTF-8 byte offsets gets them throughout.
        let mut imports_end = self.imports_end;
        if let Some(mut converter) = cx.converter.converter() {
            converter.convert_offset(&mut imports_end);
        }

        let id_kind = cx.kind_of(self.file_id);
        Ok(crate::AnalysisResult {
            file_id: self.file_id,
            file_path: self.file_path.to_string_lossy().into(),
            id_kind: Some(id_kind),
            format: self.format,
            imports_end,
            classes,
            imports: self.wire_imports(cx.converter),
            import_equals_declarations: self
                .import_equals_declarations
                .iter()
                .map(|info| {
                    crate::types::metadata::ImportEqualsDeclarationMetadata::to_wire(
                        info,
                        cx.converter,
                    )
                })
                .collect(),
            type_only_exports: self.type_only_exports.clone(),
            diagnostics: self.diagnostics.clone(),
            source_file_validator_diagnostics: self.source_file_validator_diagnostics.clone(),
            signal_debug_names: self
                .signal_debug_names
                .iter()
                .map(|insertion| {
                    crate::types::metadata::SignalDebugNameMetadata::to_wire(
                        insertion,
                        cx.converter,
                    )
                })
                .collect(),
            r3_symbols_specifier: self.r3_symbols_specifier(cx.r3_symbols_path, id_kind),
            top_level_value_bindings: self.top_level_value_bindings.clone(),
            namespace_alias_conflicts: self.namespace_alias_conflicts.clone(),
            static_dependencies: self
                .resolved_dependencies
                .iter()
                .map(|path| path.to_string_lossy().into_owned())
                .collect(),
        })
    }

    fn r3_symbols_specifier(
        &self,
        r3_symbols_path: Option<&Path>,
        consumer_kind: crate::host::IdKind,
    ) -> Option<String> {
        if !self.is_core {
            return None;
        }
        let r3_symbols_path = r3_symbols_path?;
        match consumer_kind {
            crate::host::IdKind::Path => Some(
                crate::analyzer::import_emit::relative_specifier_between(
                    &self.file_path,
                    r3_symbols_path,
                ),
            ),
            crate::host::IdKind::Virtual => {
                Some(crate::fs::path_to_import_specifier(r3_symbols_path))
            }
        }
    }

    /// The import table is single-file syntactic data, identical in both projections.
    fn wire_imports(
        &self,
        converter: &crate::utils::Utf8ToUtf16,
    ) -> Vec<crate::types::metadata::ImportDeclarationMetadata> {
        self.import_declarations
            .iter()
            .map(|info| crate::types::metadata::ImportDeclarationMetadata::to_wire(info, converter))
            .collect()
    }

    /// Every `(declaring file, declared name)` a wire projection of this file asks the emit
    /// strategy about. Resolving them is a query, so it happens before projection.
    pub(crate) fn wire_reference_decls(&self) -> std::collections::HashSet<(FileId, String)> {
        let mut out = std::collections::HashSet::new();
        for class in &self.classes {
            if let Some(name) = &class.class_name {
                out.insert((class.reference_id.file, name.clone()));
            }
            for slot in class.wire_reference_slots() {
                let Some(refs) = slot.as_ref().and_then(|s| s.get_optional()) else {
                    continue;
                };
                for r in refs {
                    out.insert((r.file, r.name.clone()));
                }
            }
            for r in class.isolated_tuple_references() {
                out.insert((r.file, r.name));
            }
        }
        out
    }

    /// The name this file publishes a symbol it declares under, or `None` when it publishes
    /// none — the rule behind `findExportedNameOfNode`. A non-alias export wins over an alias.
    pub(crate) fn exported_name_of(&self, declared: &str) -> Option<String> {
        // `import {X} from './y'; export {X}` republishes `./y`'s declaration, not one of ours.
        if self
            .import_declarations
            .iter()
            .any(|d| d.bindings.iter().any(|b| b.local == declared))
        {
            return None;
        }
        let mut aliased = None;
        for a in self.file_exports.local_aliases.iter() {
            // Deliberate divergence: upstream's `findExportedNameOfNode` accepts type-only
            // exports, emitting value imports a consumer's tsc rejects; we decline instead.
            if a.is_type || a.local_name != declared {
                continue;
            }
            if a.exported_name == declared {
                return Some(a.exported_name.clone());
            }
            aliased = Some(a.exported_name.clone());
        }
        aliased
    }

    /// Validates metadata values across all classes in this file.
    pub fn validate(&mut self, cx: crate::analyzer::ValidationContext) {
        for class in &self.classes {
            class.validate(cx, &self.file_path, &self.converter, &mut self.diagnostics);
        }
    }
}
