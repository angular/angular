use crate::query::FileId;
use crate::types::analysis::OwningReference;
use futures::future::{BoxFuture, FutureExt};
use oxc_semantic::SymbolId;
use oxc_syntax::module_record::{ExportExportName, ExportImportName, ImportImportName};
use oxc_syntax::symbol::SymbolFlags;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ChaseSymbolError {
    DepthLimitExceeded,
    CycleDetected,
}

#[derive(Clone, Debug)]
pub struct DeclaredSymbol {
    pub file_path: PathBuf,
    pub symbol_id: SymbolId,
    pub flags: SymbolFlags,
    pub owning_reference: Option<OwningReference>,
    /// Local bindings along the chase path (declaration file first). Excludes pure re-exports
    /// (`export { X } from './x'`) that do not introduce a local binding in that file. An entry
    /// means that file can write the identifier directly; absence means emit an import.
    pub aliases: Vec<(FileId, String)>,
    /// Files entered across module boundaries (declaration file first) paired with the exported
    /// name requested at each hop (including pure re-exports and renamed exports).
    pub export_hops: Vec<(FileId, String)>,
    /// Whether `file_path` exports this symbol under `default` rather than its declared name.
    pub exported_as_default: bool,
    /// Set when the symbol is declared inside a `declare module '<spec>' { ... }` block.
    pub ambient_module: Option<String>,
}

impl DeclaredSymbol {
    pub fn is_type_only(&self) -> bool {
        is_type_only_flags(self.flags)
    }
}

/// An unnamed `export default <expression>`. Upstream resolves it to an `ExportAssignment`,
/// which `StaticInterpreter.visitDeclaration` evaluates as the exported expression.
#[derive(Clone, Debug)]
pub struct DefaultExportExpression {
    pub file_path: PathBuf,
    pub owning_reference: Option<OwningReference>,
    /// Set when the `export default` lives inside a `declare module '<spec>' { ... }` block.
    pub ambient_module: Option<String>,
}

/// Where the chase for an exported name ends.
#[derive(Clone, Debug)]
pub enum ChasedExport {
    Symbol(DeclaredSymbol),
    DefaultExpression(DefaultExportExpression),
}

impl ChasedExport {
    fn is_type_only(&self) -> bool {
        match self {
            Self::Symbol(symbol) => symbol.is_type_only(),
            Self::DefaultExpression(_) => false,
        }
    }

    fn record_export_hop(&mut self, file: FileId, name: String) {
        if let Self::Symbol(symbol) = self {
            symbol.export_hops.push((file, name));
        }
    }

    fn into_symbol(self) -> Option<DeclaredSymbol> {
        match self {
            Self::Symbol(symbol) => Some(symbol),
            Self::DefaultExpression(_) => None,
        }
    }
}

/// Resolves `export_name` from `specifier` (or `file_path` when `None`) through import and
/// re-export chains to its underlying declaration. Returns `None` for unnamed `export default <expr>`
/// (use [`cross_file_resolve_export`] when default expressions are needed).
pub fn cross_file_resolve<'a>(
    ctx: &'a crate::QueryCtx,
    file_path: &'a Path,
    specifier: Option<&'a str>,
    export_name: String,
    visited: &'a mut HashSet<(PathBuf, Option<String>, String)>,
) -> BoxFuture<'a, Result<Option<DeclaredSymbol>, ChaseSymbolError>> {
    async move {
        let chased =
            cross_file_resolve_export(ctx, file_path, specifier, export_name, visited).await?;
        Ok(chased.and_then(ChasedExport::into_symbol))
    }
    .boxed()
}

/// Like [`cross_file_resolve`], but also returns [`ChasedExport::DefaultExpression`] for unnamed
/// `export default <expression>`.
pub fn cross_file_resolve_export<'a>(
    ctx: &'a crate::QueryCtx,
    file_path: &'a Path,
    specifier: Option<&'a str>,
    export_name: String,
    visited: &'a mut HashSet<(PathBuf, Option<String>, String)>,
) -> BoxFuture<'a, Result<Option<ChasedExport>, ChaseSymbolError>> {
    cross_file_resolve_export_within(ctx, file_path, specifier, export_name, visited, None)
}

/// Like [`cross_file_resolve_export`], but when `allowed_files` is `Some`, refuses to open or
/// traverse any resolved target file outside `allowed_files`: out-of-set direct targets return
/// `Ok(None)`, and out-of-set `export *` wildcard branches are skipped while continuing to
/// remaining in-set branches.
pub(crate) fn cross_file_resolve_export_within<'a>(
    ctx: &'a crate::QueryCtx,
    file_path: &'a Path,
    specifier: Option<&'a str>,
    export_name: String,
    visited: &'a mut HashSet<(PathBuf, Option<String>, String)>,
    allowed_files: Option<&'a HashSet<FileId>>,
) -> BoxFuture<'a, Result<Option<ChasedExport>, ChaseSymbolError>> {
    async move {
        let mut state = ChaseState {
            visited,
            allowed_files,
        };
        let importer_id = ctx.engine.intern_path(file_path);
        match specifier {
            Some(spec) if !spec.is_empty() => {
                chase_specifier(
                    ctx,
                    file_path,
                    importer_id,
                    spec,
                    export_name,
                    crate::host::ImportKind::Static,
                    None,
                    &mut state,
                    0,
                )
                .await
            }
            _ => {
                if !state.allows_file(importer_id) {
                    return Ok(None);
                }
                chase_symbol_declaration(
                    ctx,
                    file_path.to_path_buf(),
                    None,
                    export_name,
                    None,
                    &mut state,
                    0,
                    false,
                )
                .await
            }
        }
    }
    .boxed()
}

const MAX_SYMBOL_CHASE_DEPTH: usize = 32;

/// Overwrites the owning module whenever a deeper absolute specifier is crossed along the chain,
/// or establishes one when first crossing from an in-bundle module into a bundle-external module.
/// Either way `importer`, the file `specifier` is written in, is recorded as the resolution
/// context (ngtsc's `OwningModule.resolutionContext`).
fn update_owning_reference(
    current: Option<&OwningReference>,
    specifier: &str,
    name_in_target: &str,
    importer: crate::query::FileId,
    importer_path: Option<&Path>,
    crossed_into_external: bool,
) -> Option<OwningReference> {
    if OwningReference::is_absolute_specifier(specifier) {
        let bare = OwningReference::from_source_specifier(specifier, name_in_target);
        return Some(bare.with_resolution_context(importer));
    }
    if current.is_none() && crossed_into_external {
        return Some(OwningReference::from_external_specifier(
            specifier,
            name_in_target,
            Some(importer),
            importer_path,
        ));
    }
    current.cloned()
}

enum ChaseTarget {
    /// Imported or re-exported from another module (`export { A } from 'spec'` or `import { A } from 'spec'`).
    Exported {
        original_name: String,
        source: String,
        /// True when this file binds the chased name locally (`import` binds; bare re-export does not).
        binds_locally: bool,
    },
    /// Local export alias (`export { localName as exportedName }`).
    LocalAlias(String),
    /// Candidate wildcard re-export specifiers (`export * from 'spec'`).
    Wildcards(Vec<String>),
    /// Declared locally in this file's root scope.
    LocalBinding(SymbolId, SymbolFlags),
    /// Unnamed `export default <expr>`.
    DefaultExpression,
    NotFound,
}

fn chase_symbol_in_file_inner(
    dep: &crate::parsed::ParsedFileDependent<'_>,
    name: &str,
    require_exported: bool,
) -> ChaseTarget {
    let module_record = &dep.module_record;

    // Indirect exports and local export aliases match export names (only checked when
    // `require_exported` is true, since `export { a as SHARED, b as a }` leaves local `a` as `a`).
    for entry in &module_record.indirect_export_entries {
        if entry.is_type {
            continue;
        }
        let Some(ref source) = entry.module_request else {
            continue;
        };
        let exported_name = match &entry.export_name {
            ExportExportName::Name(ns) => ns.name.as_str(),
            ExportExportName::Default(_) => "default",
            ExportExportName::Null => continue,
        };
        if require_exported && exported_name == name {
            let local_name = match &entry.import_name {
                ExportImportName::Name(ns) => ns.name.to_string(),
                ExportImportName::All => "*".to_string(),
                _ => continue,
            };
            return ChaseTarget::Exported {
                original_name: local_name,
                source: source.name.to_string(),
                // `import { X } from './x'; export { X };` folds into an indirect export entry,
                // where `X` is also bound locally.
                binds_locally: module_record
                    .import_entries
                    .iter()
                    .any(|import| import.local_name.name.as_str() == name),
            };
        }
    }

    for entry in &module_record.local_export_entries {
        let exported_name = match &entry.export_name {
            ExportExportName::Name(ns) => ns.name.as_str(),
            ExportExportName::Default(_) => "default",
            ExportExportName::Null => continue,
        };
        if !require_exported || exported_name != name {
            continue;
        }
        // Bare-identifier `export default Foo` chases as a local alias; other expressions return `DefaultExpression`.
        let Some(local_name) = entry.local_name.name() else {
            for node in dep.semantic.nodes() {
                let oxc_ast::AstKind::ExportDefaultDeclaration(decl) = node.kind() else {
                    continue;
                };
                if let Some(oxc_ast::ast::Expression::Identifier(ident)) =
                    decl.declaration.as_expression()
                {
                    return ChaseTarget::LocalAlias(ident.name.to_string());
                }
                break;
            }
            return ChaseTarget::DefaultExpression;
        };
        if local_name.as_str() != name {
            return ChaseTarget::LocalAlias(local_name.to_string());
        }
    }

    let is_locally_exported = !require_exported
        || module_record.local_export_entries.iter().any(|entry| {
            let exported_name = match &entry.export_name {
                ExportExportName::Name(ns) => ns.name.as_str(),
                ExportExportName::Default(_) => "default",
                ExportExportName::Null => return false,
            };
            exported_name == name
        });

    if is_locally_exported {
        if let Some(symbol_id) = dep.semantic.scoping().get_root_binding(name.into()) {
            let flags = dep.semantic.scoping().symbol_flags(symbol_id);
            let has_local_decl = flags.intersects(
                SymbolFlags::Class
                    | SymbolFlags::Function
                    | SymbolFlags::Variable
                    | SymbolFlags::RegularEnum
                    | SymbolFlags::ConstEnum
                    | SymbolFlags::TypeAlias
                    | SymbolFlags::Interface,
            );
            if has_local_decl || !flags.contains(SymbolFlags::Import) {
                return ChaseTarget::LocalBinding(symbol_id, flags);
            }
        }

        for entry in &module_record.import_entries {
            if entry.local_name.name.as_str() == name {
                let original_name = match &entry.import_name {
                    ImportImportName::Name(ns) => ns.name.to_string(),
                    ImportImportName::Default(_) => "default".to_string(),
                    ImportImportName::NamespaceObject => name.to_string(),
                };
                return ChaseTarget::Exported {
                    original_name,
                    source: entry.module_request.name.to_string(),
                    binds_locally: true,
                };
            }
        }

        if let Some(symbol_id) = dep.semantic.scoping().get_root_binding(name.into()) {
            let flags = dep.semantic.scoping().symbol_flags(symbol_id);
            return ChaseTarget::LocalBinding(symbol_id, flags);
        }
    }

    // `export *` never forwards `default`.
    if name == "default" {
        return ChaseTarget::NotFound;
    }
    let mut wildcards = Vec::new();
    for entry in &module_record.star_export_entries {
        if entry.is_type {
            continue;
        }
        let Some(ref source) = entry.module_request else {
            continue;
        };
        wildcards.push(source.name.to_string());
    }
    if !wildcards.is_empty() {
        return ChaseTarget::Wildcards(wildcards);
    }

    ChaseTarget::NotFound
}

async fn chase_symbol_in_file(
    ctx: &crate::QueryCtx,
    file_path: &Path,
    ambient_module: Option<&str>,
    name: &str,
    require_exported: bool,
) -> ChaseTarget {
    let file_id = ctx.engine.intern_path(file_path);
    if let Some(spec) = ambient_module {
        let parsed_file_arc = ctx.parse_file(file_id).await;
        let guard = parsed_file_arc.lock().unwrap();
        return guard.with_dependent(|_, dep| {
            chase_symbol_in_ambient_module(dep, spec, name, require_exported)
        });
    }

    let syntax = ctx.analyze_file_syntax(file_id).await;
    let exports = &syntax.file_exports;

    for entry in &exports.named {
        if entry.is_type {
            continue;
        }
        if require_exported && entry.exported_name == name {
            return ChaseTarget::Exported {
                original_name: entry.local_name.clone(),
                source: entry.source.clone(),
                binds_locally: entry.binds_locally,
            };
        }
    }

    let mut is_exported_in_local_aliases = false;
    for entry in &exports.local_aliases {
        if require_exported && entry.exported_name == name {
            if entry.local_name != name {
                return ChaseTarget::LocalAlias(entry.local_name.clone());
            }
            if !entry.is_type {
                is_exported_in_local_aliases = true;
            }
        }
    }

    let parsed_file_arc = ctx.parse_file(file_id).await;
    let guard = parsed_file_arc.lock().unwrap();
    let inner_target = guard.with_dependent(|_, dep| {
        chase_symbol_in_file_inner(dep, name, require_exported && !is_exported_in_local_aliases)
    });
    if !matches!(inner_target, ChaseTarget::NotFound) {
        return inner_target;
    }

    if name == "default" {
        return ChaseTarget::NotFound;
    }
    let value_wildcards: Vec<String> = exports
        .wildcards
        .iter()
        .filter(|w| !w.is_type)
        .map(|w| w.source.clone())
        .collect();
    if !value_wildcards.is_empty() {
        return ChaseTarget::Wildcards(value_wildcards);
    }

    ChaseTarget::NotFound
}

fn is_type_only_flags(flags: SymbolFlags) -> bool {
    flags.intersects(SymbolFlags::ConstEnum)
        || (flags.intersects(SymbolFlags::Type) && !flags.intersects(SymbolFlags::Value))
}

fn local_binding_in_scope(
    scoping: &oxc_semantic::Scoping,
    scope_id: oxc_syntax::scope::ScopeId,
    name: &str,
) -> Option<(SymbolId, SymbolFlags)> {
    let symbol_id = scoping.get_binding(scope_id, name.into())?;
    let flags = scoping.symbol_flags(symbol_id);
    let has_local_decl = flags.intersects(
        SymbolFlags::Class
            | SymbolFlags::Function
            | SymbolFlags::Variable
            | SymbolFlags::RegularEnum
            | SymbolFlags::ConstEnum
            | SymbolFlags::TypeAlias
            | SymbolFlags::Interface
            | SymbolFlags::ValueModule
            | SymbolFlags::NamespaceModule,
    );
    (has_local_decl || !flags.intersects(SymbolFlags::Import | SymbolFlags::TypeImport))
        .then_some((symbol_id, flags))
}

fn chase_symbol_in_ambient_module(
    dep: &crate::parsed::ParsedFileDependent<'_>,
    spec: &str,
    name: &str,
    require_exported: bool,
) -> ChaseTarget {
    let mut type_only_fallback: Option<ChaseTarget> = None;
    let mut wildcards = Vec::new();

    for stmt in &dep.program.body {
        let oxc_ast::ast::Statement::TSExternalModuleDeclaration(mod_decl) = stmt else {
            continue;
        };
        if mod_decl.id.value.as_str() != spec {
            continue;
        }
        let Some(block) = &mod_decl.body else {
            continue;
        };
        let Some(scope_id) = mod_decl.scope_id.get() else {
            continue;
        };
        match chase_symbol_in_ambient_block(dep, &block.body, scope_id, name, require_exported) {
            ChaseTarget::NotFound => {}
            ChaseTarget::Wildcards(ws) => wildcards.extend(ws),
            target @ ChaseTarget::LocalBinding(_, flags) if is_type_only_flags(flags) => {
                if type_only_fallback.is_none() {
                    type_only_fallback = Some(target);
                }
            }
            target => return target,
        }
    }

    if let Some(fallback) = type_only_fallback {
        return fallback;
    }
    if !wildcards.is_empty() {
        return ChaseTarget::Wildcards(wildcards);
    }
    ChaseTarget::NotFound
}

fn chase_ambient_default_export(
    decl: &oxc_ast::ast::ExportDefaultDeclarationKind<'_>,
) -> ChaseTarget {
    use oxc_ast::ast::{ExportDefaultDeclarationKind, Expression};

    match decl {
        ExportDefaultDeclarationKind::Identifier(ident) => {
            ChaseTarget::LocalAlias(ident.name.to_string())
        }
        ExportDefaultDeclarationKind::ClassDeclaration(class) => match &class.id {
            Some(id) => ChaseTarget::LocalAlias(id.name.to_string()),
            None => ChaseTarget::DefaultExpression,
        },
        ExportDefaultDeclarationKind::FunctionDeclaration(func) => match &func.id {
            Some(id) => ChaseTarget::LocalAlias(id.name.to_string()),
            None => ChaseTarget::DefaultExpression,
        },
        ExportDefaultDeclarationKind::TSInterfaceDeclaration(iface) => {
            ChaseTarget::LocalAlias(iface.id.name.to_string())
        }
        other => match other.as_expression() {
            Some(Expression::Identifier(ident)) => ChaseTarget::LocalAlias(ident.name.to_string()),
            _ => ChaseTarget::DefaultExpression,
        },
    }
}

fn chase_ambient_export_assignment(
    dep: &crate::parsed::ParsedFileDependent<'_>,
    stmts: &[oxc_ast::ast::Statement<'_>],
    scope_id: oxc_syntax::scope::ScopeId,
    assign: &oxc_ast::ast::TSExportAssignment<'_>,
    name: &str,
) -> Option<ChaseTarget> {
    if name == "default" {
        if let oxc_ast::ast::Expression::Identifier(ident) = &assign.expression {
            return Some(ChaseTarget::LocalAlias(ident.name.to_string()));
        }
        if let Some(path) = extract_dotted_identifier_path(&assign.expression) {
            let expanded = expand_ambient_import_equals(stmts, &path);
            if let Some((sym, flags)) =
                resolve_ambient_namespace_symbol(dep, stmts, scope_id, &expanded)
            {
                return Some(ChaseTarget::LocalBinding(sym, flags));
            }
        }
        return Some(ChaseTarget::DefaultExpression);
    }

    let target = extract_dotted_identifier_path(&assign.expression)?;
    if let Some(source) = find_namespace_or_require_import_source(stmts, &target) {
        return Some(ChaseTarget::Exported {
            original_name: name.to_string(),
            source,
            binds_locally: false,
        });
    }
    let expanded = expand_ambient_import_equals(stmts, &target);
    let member_path = format!("{expanded}.{name}");
    let (sym, flags) = resolve_ambient_namespace_symbol(dep, stmts, scope_id, &member_path)?;
    Some(ChaseTarget::LocalBinding(sym, flags))
}

fn chase_symbol_in_ambient_block(
    dep: &crate::parsed::ParsedFileDependent<'_>,
    stmts: &[oxc_ast::ast::Statement<'_>],
    scope_id: oxc_syntax::scope::ScopeId,
    name: &str,
    require_exported: bool,
) -> ChaseTarget {
    use oxc_ast::ast::Statement;

    let mut is_explicitly_exported = false;
    let mut has_export_clause_or_assignment = false;
    let mut wildcards = Vec::new();

    for stmt in stmts {
        match stmt {
            Statement::ExportFromDeclaration(export) => {
                has_export_clause_or_assignment = true;
                if !require_exported || export.export_kind.is_type() {
                    continue;
                }
                for spec in &export.specifiers {
                    if !spec.export_kind.is_type() && spec.exported.name().as_str() == name {
                        return ChaseTarget::Exported {
                            original_name: spec.local.name().to_string(),
                            source: export.source.value.to_string(),
                            binds_locally: false,
                        };
                    }
                }
            }
            Statement::ExportAllDeclaration(export) => {
                has_export_clause_or_assignment = true;
                if !require_exported || export.export_kind.is_type() {
                    continue;
                }
                if let Some(exported) = &export.exported {
                    if exported.name().as_str() == name {
                        return ChaseTarget::Exported {
                            original_name: "*".to_string(),
                            source: export.source.value.to_string(),
                            binds_locally: false,
                        };
                    }
                } else if name != "default" {
                    wildcards.push(export.source.value.to_string());
                }
            }
            Statement::ExportNamedDeclaration(export) => {
                has_export_clause_or_assignment = true;
                if !require_exported || export.export_kind.is_type() {
                    continue;
                }
                for spec in &export.specifiers {
                    if spec.export_kind.is_type() || spec.exported.name().as_str() != name {
                        continue;
                    }
                    let local_name = spec.local.name().as_str();
                    if local_name != name {
                        return ChaseTarget::LocalAlias(local_name.to_string());
                    }
                    is_explicitly_exported = true;
                }
            }
            Statement::ExportDefaultDeclaration(export) => {
                has_export_clause_or_assignment = true;
                if require_exported && name == "default" {
                    return chase_ambient_default_export(&export.declaration);
                }
            }
            Statement::TSExportAssignment(assign) => {
                has_export_clause_or_assignment = true;
                if !require_exported {
                    continue;
                }
                if let Some(target) =
                    chase_ambient_export_assignment(dep, stmts, scope_id, assign, name)
                {
                    return target;
                }
            }
            Statement::ExportDeclaration(export)
                if export_declaration_declares_name(&export.declaration, name) =>
            {
                is_explicitly_exported = true;
            }
            _ => {}
        }
    }

    let can_resolve_local =
        !require_exported || is_explicitly_exported || !has_export_clause_or_assignment;
    let can_resolve_import = !require_exported || is_explicitly_exported;

    if !can_resolve_local {
        return if wildcards.is_empty() {
            ChaseTarget::NotFound
        } else {
            ChaseTarget::Wildcards(wildcards)
        };
    }

    if can_resolve_import {
        if let Some(target) = resolve_ambient_import_equals(dep, stmts, scope_id, name) {
            return target;
        }
    }

    let scoping = dep.semantic.scoping();
    if let Some((symbol_id, flags)) = local_binding_in_scope(scoping, scope_id, name) {
        return ChaseTarget::LocalBinding(symbol_id, flags);
    }

    if can_resolve_import {
        if let Some(target) = find_ambient_import_entry(stmts, name) {
            return target;
        }
    }

    // Only fall back to enclosing root-scope declarations when chasing an unshadowed local
    // alias inside the ambient module block (e.g. `declare enum E {} declare module 'm' {
    // export default E; }`), never as direct exports or past a block-local shadow.
    let shadowed_in_block = scoping.get_binding(scope_id, name.into()).is_some();
    if !require_exported && !shadowed_in_block {
        if let Some((symbol_id, flags)) =
            local_binding_in_scope(scoping, scoping.root_scope_id(), name)
        {
            return ChaseTarget::LocalBinding(symbol_id, flags);
        }
        for entry in &dep.module_record.import_entries {
            if entry.is_type {
                continue;
            }
            if entry.local_name.name.as_str() == name {
                let original_name = match &entry.import_name {
                    ImportImportName::Name(ns) => ns.name.to_string(),
                    ImportImportName::Default(_) => "default".to_string(),
                    ImportImportName::NamespaceObject => name.to_string(),
                };
                return ChaseTarget::Exported {
                    original_name,
                    source: entry.module_request.name.to_string(),
                    binds_locally: true,
                };
            }
        }
    }

    if !wildcards.is_empty() {
        return ChaseTarget::Wildcards(wildcards);
    }
    ChaseTarget::NotFound
}

fn export_declaration_declares_name(decl: &oxc_ast::ast::Declaration<'_>, name: &str) -> bool {
    use oxc_ast::ast::Declaration;

    match decl {
        Declaration::VariableDeclaration(var_decl) => var_decl.declarations.iter().any(|d| {
            d.id.get_binding_identifiers()
                .iter()
                .any(|ident| ident.name.as_str() == name)
        }),
        Declaration::FunctionDeclaration(func) => {
            func.id.as_ref().is_some_and(|id| id.name.as_str() == name)
        }
        Declaration::ClassDeclaration(class) => {
            class.id.as_ref().is_some_and(|id| id.name.as_str() == name)
        }
        Declaration::TSEnumDeclaration(en) => en.id.name.as_str() == name,
        Declaration::TSNamespaceDeclaration(ns) => ns.id.name.as_str() == name,
        Declaration::TSInterfaceDeclaration(iface) => iface.id.name.as_str() == name,
        Declaration::TSTypeAliasDeclaration(alias) => alias.id.name.as_str() == name,
        Declaration::TSImportEqualsDeclaration(ie) => {
            !ie.import_kind.is_type() && ie.id.name.as_str() == name
        }
        _ => false,
    }
}

fn find_ambient_import_entry(
    stmts: &[oxc_ast::ast::Statement<'_>],
    name: &str,
) -> Option<ChaseTarget> {
    use oxc_ast::ast::{ImportDeclarationSpecifier, Statement};

    for stmt in stmts {
        let Statement::ImportDeclaration(import_decl) = stmt else {
            continue;
        };
        if import_decl.import_kind.is_type() {
            continue;
        }
        let Some(specifiers) = &import_decl.specifiers else {
            continue;
        };
        for spec in specifiers {
            match spec {
                ImportDeclarationSpecifier::ImportSpecifier(named)
                    if !named.import_kind.is_type() && named.local.name.as_str() == name =>
                {
                    return Some(ChaseTarget::Exported {
                        original_name: named.imported.name().to_string(),
                        source: import_decl.source.value.to_string(),
                        binds_locally: true,
                    });
                }
                ImportDeclarationSpecifier::ImportDefaultSpecifier(default)
                    if default.local.name.as_str() == name =>
                {
                    return Some(ChaseTarget::Exported {
                        original_name: "default".to_string(),
                        source: import_decl.source.value.to_string(),
                        binds_locally: true,
                    });
                }
                ImportDeclarationSpecifier::ImportNamespaceSpecifier(ns)
                    if ns.local.name.as_str() == name =>
                {
                    return Some(ChaseTarget::Exported {
                        original_name: name.to_string(),
                        source: import_decl.source.value.to_string(),
                        binds_locally: true,
                    });
                }
                _ => {}
            }
        }
    }
    None
}

fn find_namespace_or_require_import_source(
    stmts: &[oxc_ast::ast::Statement<'_>],
    name: &str,
) -> Option<String> {
    use oxc_ast::ast::{ImportDeclarationSpecifier, Statement, TSModuleReference};

    for stmt in stmts {
        match stmt {
            Statement::ImportDeclaration(import_decl) if !import_decl.import_kind.is_type() => {
                let Some(specifiers) = &import_decl.specifiers else {
                    continue;
                };
                for spec in specifiers {
                    if let ImportDeclarationSpecifier::ImportNamespaceSpecifier(ns) = spec {
                        if ns.local.name.as_str() == name {
                            return Some(import_decl.source.value.to_string());
                        }
                    }
                }
            }
            _ => {
                let Some(decl) = ambient_import_equals_decl(stmt) else {
                    continue;
                };
                if decl.import_kind.is_type() || decl.id.name.as_str() != name {
                    continue;
                }
                if let TSModuleReference::ExternalModuleReference(ext) = &decl.module_reference {
                    return Some(ext.expression.value.to_string());
                }
            }
        }
    }
    None
}

fn ambient_import_equals_decl<'s, 'a>(
    stmt: &'s oxc_ast::ast::Statement<'a>,
) -> Option<&'s oxc_ast::ast::TSImportEqualsDeclaration<'a>> {
    use oxc_ast::ast::{Declaration, Statement};

    match stmt {
        Statement::TSImportEqualsDeclaration(decl) => Some(decl.as_ref()),
        Statement::ExportDeclaration(export) => match &export.declaration {
            Declaration::TSImportEqualsDeclaration(decl) => Some(decl.as_ref()),
            _ => None,
        },
        _ => None,
    }
}

fn expand_ambient_import_equals(stmts: &[oxc_ast::ast::Statement<'_>], path: &str) -> String {
    use oxc_ast::ast::TSModuleReference;

    let (head, rest) = path.split_once('.').unwrap_or((path, ""));
    let target = stmts
        .iter()
        .filter_map(ambient_import_equals_decl)
        .find(|decl| decl.id.name.as_str() == head && !decl.import_kind.is_type())
        .and_then(|decl| match &decl.module_reference {
            TSModuleReference::IdentifierReference(ident) => Some(ident.name.to_string()),
            TSModuleReference::QualifiedName(q) => {
                Some(crate::analyzer::utils::qualified_name_to_string(q))
            }
            TSModuleReference::ExternalModuleReference(_) => None,
        });
    let Some(target) = target else {
        return path.to_string();
    };
    if rest.is_empty() {
        target
    } else {
        format!("{target}.{rest}")
    }
}

fn resolve_ambient_import_equals(
    dep: &crate::parsed::ParsedFileDependent<'_>,
    stmts: &[oxc_ast::ast::Statement<'_>],
    scope_id: oxc_syntax::scope::ScopeId,
    name: &str,
) -> Option<ChaseTarget> {
    use oxc_ast::ast::TSModuleReference;

    let decl = stmts
        .iter()
        .filter_map(ambient_import_equals_decl)
        .find(|decl| decl.id.name.as_str() == name && !decl.import_kind.is_type())?;
    match &decl.module_reference {
        TSModuleReference::ExternalModuleReference(ext) => Some(ChaseTarget::Exported {
            original_name: "default".to_string(),
            source: ext.expression.value.to_string(),
            binds_locally: true,
        }),
        TSModuleReference::IdentifierReference(ident) => {
            let (sym, flags) =
                resolve_ambient_namespace_symbol(dep, stmts, scope_id, ident.name.as_str())?;
            Some(ChaseTarget::LocalBinding(sym, flags))
        }
        TSModuleReference::QualifiedName(q) => {
            let path = crate::analyzer::utils::qualified_name_to_string(q);
            let (sym, flags) = resolve_ambient_namespace_symbol(dep, stmts, scope_id, &path)?;
            Some(ChaseTarget::LocalBinding(sym, flags))
        }
    }
}

fn resolve_ambient_namespace_symbol(
    dep: &crate::parsed::ParsedFileDependent<'_>,
    block_stmts: &[oxc_ast::ast::Statement<'_>],
    block_scope: oxc_syntax::scope::ScopeId,
    path: &str,
) -> Option<(SymbolId, SymbolFlags)> {
    let scoping = dep.semantic.scoping();
    resolve_namespace_symbol_in_stmts(block_stmts, block_scope, scoping, path).or_else(|| {
        resolve_namespace_symbol_in_stmts(&dep.program.body, scoping.root_scope_id(), scoping, path)
    })
}

fn resolve_namespace_symbol_in_stmts(
    stmts: &[oxc_ast::ast::Statement<'_>],
    scope_id: oxc_syntax::scope::ScopeId,
    scoping: &oxc_semantic::Scoping,
    path: &str,
) -> Option<(SymbolId, SymbolFlags)> {
    let (namespaces, leaf) = path.rsplit_once('.').unwrap_or(("", path));
    let mut scopes = Vec::new();
    if namespaces.is_empty() {
        scopes.push(scope_id);
    } else {
        let parts: Vec<&str> = namespaces.split('.').collect();
        collect_ambient_namespace_scopes(stmts, &parts, &mut scopes);
    }
    let mut type_only_fallback = None;
    for scope in scopes {
        let Some(sym) = scoping.get_binding(scope, leaf.into()) else {
            continue;
        };
        let flags = scoping.symbol_flags(sym);
        if !is_type_only_flags(flags) {
            return Some((sym, flags));
        }
        if type_only_fallback.is_none() {
            type_only_fallback = Some((sym, flags));
        }
    }
    type_only_fallback
}

fn collect_ambient_namespace_scopes(
    stmts: &[oxc_ast::ast::Statement<'_>],
    path: &[&str],
    out: &mut Vec<oxc_syntax::scope::ScopeId>,
) {
    use oxc_ast::ast::{Declaration, Statement};

    let Some((&first, rest)) = path.split_first() else {
        return;
    };
    for stmt in stmts {
        let decl = match stmt {
            Statement::TSNamespaceDeclaration(decl) => decl.as_ref(),
            Statement::ExportDeclaration(export) => {
                let Declaration::TSNamespaceDeclaration(decl) = &export.declaration else {
                    continue;
                };
                decl.as_ref()
            }
            _ => continue,
        };
        collect_from_ambient_namespace_decl(decl, first, rest, out);
    }
}

fn collect_from_ambient_namespace_decl(
    decl: &oxc_ast::ast::TSNamespaceDeclaration<'_>,
    expected_name: &str,
    rest: &[&str],
    out: &mut Vec<oxc_syntax::scope::ScopeId>,
) {
    use oxc_ast::ast::TSNamespaceDeclarationBody;

    if decl.id.name.as_str() != expected_name {
        return;
    }
    match (&decl.body, rest.split_first()) {
        (_, None) => {
            if let Some(scope_id) = decl.scope_id.get() {
                out.push(scope_id);
            }
        }
        (TSNamespaceDeclarationBody::TSNamespaceDeclaration(inner), Some((&next, tail))) => {
            collect_from_ambient_namespace_decl(inner, next, tail, out);
        }
        (TSNamespaceDeclarationBody::TSModuleBlock(block), Some(_)) => {
            collect_ambient_namespace_scopes(&block.body, rest, out);
        }
    }
}

fn extract_dotted_identifier_path(expr: &oxc_ast::ast::Expression<'_>) -> Option<String> {
    use oxc_ast::ast::Expression;

    match expr {
        Expression::Identifier(id) => Some(id.name.to_string()),
        Expression::StaticMemberExpression(member) => {
            let prefix = extract_dotted_identifier_path(&member.object)?;
            Some(format!("{prefix}.{}", member.property.name))
        }
        _ => None,
    }
}

struct ChaseState<'a> {
    visited: &'a mut HashSet<(PathBuf, Option<String>, String)>,
    allowed_files: Option<&'a HashSet<FileId>>,
}

impl ChaseState<'_> {
    fn allows_file(&self, file_id: FileId) -> bool {
        self.allowed_files
            .is_none_or(|allowed| allowed.contains(&file_id))
    }
}

#[allow(clippy::too_many_arguments)]
fn chase_specifier<'a, 's>(
    ctx: &'a crate::QueryCtx,
    from_file: &'a Path,
    from_file_id: FileId,
    spec: &'a str,
    export_name: String,
    kind: crate::host::ImportKind,
    current_owning: Option<&'a OwningReference>,
    state: &'a mut ChaseState<'s>,
    depth: usize,
) -> BoxFuture<'a, Result<Option<ChasedExport>, ChaseSymbolError>> {
    async move {
        let is_absolute = OwningReference::is_absolute_specifier(spec);
        let mut resolved_file_id = None;
        let mut type_only_fallback: Option<ChasedExport> = None;
        let mut saw_cycle = false;

        if let Some((resolved_id, resolved_path)) =
            ctx.resolve_from_path(from_file, spec, kind).await
        {
            if !state.allows_file(resolved_id) {
                return Ok(None);
            }
            resolved_file_id = Some(resolved_id);
            let importer_is_external = ctx.engine.lookup_external(from_file_id);
            let importer_path = (!importer_is_external
                && ctx.engine.lookup_kind(from_file_id) == crate::host::IdKind::Path)
                .then_some(from_file);
            let next_owning = update_owning_reference(
                current_owning,
                spec,
                &export_name,
                from_file_id,
                importer_path,
                !importer_is_external && ctx.engine.lookup_external(resolved_id),
            );

            if let Some(mut chased) = chase_symbol_declaration(
                ctx,
                resolved_path.clone(),
                None,
                export_name.clone(),
                next_owning.clone(),
                state,
                depth,
                true,
            )
            .await?
            {
                chased.record_export_hop(resolved_id, export_name.clone());
                if !chased.is_type_only() {
                    return Ok(Some(chased));
                }
                type_only_fallback = Some(chased);
            }

            if is_absolute {
                match chase_symbol_declaration(
                    ctx,
                    resolved_path,
                    Some(spec.to_string()),
                    export_name.clone(),
                    next_owning,
                    state,
                    depth,
                    true,
                )
                .await
                {
                    Ok(Some(chased)) if !chased.is_type_only() => return Ok(Some(chased)),
                    Ok(Some(chased)) => {
                        if type_only_fallback.is_none() {
                            type_only_fallback = Some(chased);
                        }
                    }
                    Err(ChaseSymbolError::CycleDetected) => saw_cycle = true,
                    Err(err) => return Err(err),
                    Ok(None) => {}
                }
            }
        }

        if state.allowed_files.is_some() || !is_absolute {
            if let Some(fallback) = type_only_fallback {
                return Ok(Some(fallback));
            }
            return if saw_cycle {
                Err(ChaseSymbolError::CycleDetected)
            } else {
                Ok(None)
            };
        }

        let next_owning = Some(
            OwningReference::from_source_specifier(spec, export_name.clone())
                .with_resolution_context(from_file_id),
        );
        let candidates = ctx.ambient_module_candidates(spec, from_file_id).await;
        for candidate_id in candidates {
            if resolved_file_id == Some(candidate_id) {
                continue;
            }
            let candidate_path = ctx.engine.lookup_path(candidate_id);
            match chase_symbol_declaration(
                ctx,
                candidate_path,
                Some(spec.to_string()),
                export_name.clone(),
                next_owning.clone(),
                state,
                depth,
                true,
            )
            .await
            {
                Ok(Some(chased)) if !chased.is_type_only() => return Ok(Some(chased)),
                Ok(Some(chased)) => {
                    if type_only_fallback.is_none() {
                        type_only_fallback = Some(chased);
                    }
                }
                Err(ChaseSymbolError::CycleDetected) => saw_cycle = true,
                Err(err) => return Err(err),
                Ok(None) => {}
            }
        }

        if let Some(fallback) = type_only_fallback {
            return Ok(Some(fallback));
        }
        if saw_cycle {
            return Err(ChaseSymbolError::CycleDetected);
        }
        Ok(None)
    }
    .boxed()
}

#[allow(clippy::too_many_arguments)]
fn chase_symbol_declaration<'a, 's>(
    ctx: &'a crate::QueryCtx,
    file_path: PathBuf,
    ambient_module: Option<String>,
    name: String,
    owning_reference: Option<OwningReference>,
    state: &'a mut ChaseState<'s>,
    depth: usize,
    require_exported: bool,
) -> BoxFuture<'a, Result<Option<ChasedExport>, ChaseSymbolError>> {
    async move {
        if depth >= MAX_SYMBOL_CHASE_DEPTH {
            return Err(ChaseSymbolError::DepthLimitExceeded);
        }

        let key = (
            file_path.clone(),
            ambient_module.clone(),
            if require_exported {
                name.clone()
            } else {
                format!("#local:{name}")
            },
        );
        if !state.visited.insert(key.clone()) {
            return Err(ChaseSymbolError::CycleDetected);
        }

        let file_id = ctx.engine.intern_path(&file_path);
        ctx.record_file(file_id);

        let res = async {
            let target = chase_symbol_in_file(
                ctx,
                &file_path,
                ambient_module.as_deref(),
                &name,
                require_exported,
            )
            .await;

            match target {
                ChaseTarget::Exported {
                    original_name,
                    source,
                    binds_locally,
                } => {
                    let kind = if binds_locally {
                        crate::host::ImportKind::Static
                    } else {
                        crate::host::ImportKind::ReExport
                    };
                    let mut resolved = chase_specifier(
                        ctx,
                        &file_path,
                        file_id,
                        &source,
                        original_name,
                        kind,
                        owning_reference.as_ref(),
                        state,
                        depth + 1,
                    )
                    .await?;
                    // Record on return so abandoned wildcard branches do not contribute hops.
                    let Some(chased) = resolved.as_mut() else {
                        return Ok(None);
                    };
                    if ambient_module.is_none() {
                        if let (ChasedExport::Symbol(symbol), true) = (chased, binds_locally) {
                            symbol.aliases.push((file_id, name.clone()));
                        }
                    }
                    return Ok(resolved);
                }

                ChaseTarget::LocalAlias(alias_target) => {
                    match chase_symbol_declaration(
                        ctx,
                        file_path.clone(),
                        ambient_module.clone(),
                        alias_target,
                        owning_reference.clone(),
                        state,
                        depth + 1,
                        false,
                    )
                    .await
                    {
                        Ok(Some(mut res)) => {
                            // Only mark `exported_as_default` when the declaration lives in this
                            // module (`import {X} from './a'; export {X as default}` leaves `./a`
                            // exporting `X` under its declared name).
                            if let (ChasedExport::Symbol(symbol), true) =
                                (&mut res, name == "default")
                            {
                                symbol.exported_as_default |= symbol.file_path == file_path
                                    && symbol.ambient_module == ambient_module;
                            }
                            return Ok(Some(res));
                        }
                        Err(err) => return Err(err),
                        Ok(None) => {}
                    }
                }

                ChaseTarget::Wildcards(wildcards) => {
                    let mut type_only_fallback: Option<ChasedExport> = None;
                    let mut saw_cycle = false;
                    let mut unmatched_deps = HashSet::new();
                    for wildcard_source in &wildcards {
                        let branch_ctx = crate::QueryCtx::new(ctx.engine.clone());
                        match chase_specifier(
                            &branch_ctx,
                            &file_path,
                            file_id,
                            wildcard_source,
                            name.clone(),
                            crate::host::ImportKind::ReExport,
                            owning_reference.as_ref(),
                            state,
                            depth + 1,
                        )
                        .await
                        {
                            Ok(Some(result)) => {
                                if !result.is_type_only() {
                                    ctx.extend_dependencies(branch_ctx.dependencies());
                                    return Ok(Some(result));
                                }
                                unmatched_deps.extend(branch_ctx.dependencies());
                                if type_only_fallback.is_none() {
                                    type_only_fallback = Some(result);
                                }
                            }
                            Err(ChaseSymbolError::CycleDetected) => {
                                unmatched_deps.extend(branch_ctx.dependencies());
                                saw_cycle = true;
                            }
                            Err(err) => {
                                ctx.extend_dependencies(branch_ctx.dependencies());
                                return Err(err);
                            }
                            Ok(None) => {
                                unmatched_deps.extend(branch_ctx.dependencies());
                            }
                        }
                    }
                    ctx.extend_dependencies(unmatched_deps);
                    if let Some(fallback) = type_only_fallback {
                        return Ok(Some(fallback));
                    }
                    if saw_cycle {
                        return Err(ChaseSymbolError::CycleDetected);
                    }
                }

                ChaseTarget::LocalBinding(symbol_id, flags) => {
                    let aliases = if ambient_module.is_none() {
                        vec![(file_id, name.clone())]
                    } else {
                        Vec::new()
                    };
                    return Ok(Some(ChasedExport::Symbol(DeclaredSymbol {
                        file_path,
                        symbol_id,
                        flags,
                        owning_reference,
                        aliases,
                        export_hops: Vec::new(),
                        exported_as_default: false,
                        ambient_module,
                    })));
                }

                ChaseTarget::DefaultExpression => {
                    return Ok(Some(ChasedExport::DefaultExpression(
                        DefaultExportExpression {
                            file_path,
                            owning_reference,
                            ambient_module,
                        },
                    )));
                }

                ChaseTarget::NotFound => {}
            }

            Ok(None)
        }
        .await;

        state.visited.remove(&key);
        res
    }
    .boxed()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::{QueryContext, QueryEngine};
    use crate::resource_registry::ResourceRegistry;
    use crate::test_utils::create_test_fs;
    use oxc_resolver::{ResolveOptions, ResolverGeneric};
    use std::sync::Arc;

    fn build_engine(files: &[(&str, &str)], entrypoints: &[&str]) -> Arc<QueryEngine> {
        let fs = create_test_fs(files);
        let resolver = Arc::new(ResolverGeneric::new_with_file_system(
            fs.clone(),
            ResolveOptions {
                extensions: vec![".ts".into(), ".tsx".into(), ".d.ts".into(), ".js".into()],
                ..ResolveOptions::default()
            },
        ));
        let registry = Arc::new(ResourceRegistry::default());
        let entrypoints = Arc::new(std::sync::RwLock::new(
            entrypoints.iter().map(PathBuf::from).collect::<Vec<_>>(),
        ));
        QueryEngine::new_default(fs, resolver, registry, entrypoints)
    }

    #[test]
    fn wildcard_ignores_unexported_interface_and_private_import() {
        let engine = build_engine(
            &[
                (
                    "/private-types.ts",
                    "export interface PrivateControl { id: string; }",
                ),
                (
                    "/form-field.ts",
                    r#"
                    import type { PrivateControl as ShadowedByPrivateImport } from './private-types';
                    interface MatFormFieldControl<T> { value: T | null; }
                    export class MatFormField {
                        private ctrl?: ShadowedByPrivateImport;
                    }
                    "#,
                ),
                (
                    "/form-field-control.ts",
                    r#"
                    export abstract class MatFormFieldControl<T> {
                        value: T | null = null;
                    }
                    export class ShadowedByPrivateImport {}
                    "#,
                ),
                (
                    "/public-api.ts",
                    r#"
                    export * from './form-field';
                    export * from './form-field-control';
                    "#,
                ),
                (
                    "/consumer.ts",
                    r#"
                    import { MatFormFieldControl, ShadowedByPrivateImport } from './public-api';
                    "#,
                ),
            ],
            &["/consumer.ts"],
        );

        let ctx = QueryContext::new(engine);

        let mut visited = HashSet::new();
        let resolved_ctrl = futures::executor::block_on(cross_file_resolve(
            &ctx,
            Path::new("/consumer.ts"),
            None,
            "MatFormFieldControl".to_string(),
            &mut visited,
        ))
        .expect("chase should succeed")
        .expect("MatFormFieldControl should resolve");

        assert_eq!(
            resolved_ctrl.file_path,
            PathBuf::from("/form-field-control.ts")
        );
        assert!(
            !resolved_ctrl.is_type_only(),
            "MatFormFieldControl must resolve to the exported abstract class, not the unexported interface"
        );

        let mut visited = HashSet::new();
        let resolved_shadowed = futures::executor::block_on(cross_file_resolve(
            &ctx,
            Path::new("/consumer.ts"),
            None,
            "ShadowedByPrivateImport".to_string(),
            &mut visited,
        ))
        .expect("chase should succeed")
        .expect("ShadowedByPrivateImport should resolve");

        assert_eq!(
            resolved_shadowed.file_path,
            PathBuf::from("/form-field-control.ts")
        );
        assert!(
            !resolved_shadowed.is_type_only(),
            "ShadowedByPrivateImport must resolve to the exported class, not the private import"
        );
    }

    #[test]
    fn wildcard_does_not_expose_unexported_symbols() {
        let engine = build_engine(
            &[
                (
                    "/internal.ts",
                    r#"
                    interface SecretInterface {}
                    class SecretClass {}
                    export class PublicClass {}
                    "#,
                ),
                ("/barrel.ts", "export * from './internal';"),
                (
                    "/consumer.ts",
                    "import { SecretInterface, SecretClass } from './barrel';",
                ),
            ],
            &["/consumer.ts"],
        );

        let ctx = QueryContext::new(engine);

        for symbol in ["SecretInterface", "SecretClass"] {
            let mut visited = HashSet::new();
            let resolved = futures::executor::block_on(cross_file_resolve(
                &ctx,
                Path::new("/consumer.ts"),
                None,
                symbol.to_string(),
                &mut visited,
            ))
            .expect("chase should not error");
            assert!(
                resolved.is_none(),
                "Unexported symbol {symbol} must not resolve through export *"
            );
        }
    }

    /// Following `export { a as SHARED }` to the local `a` must find the binding `a`, not
    /// the declaration another export clause exports *under the name* `a`.
    #[test]
    fn local_alias_target_ignores_export_names() {
        let engine = build_engine(
            &[
                (
                    "/shared.ts",
                    r#"
                    const a = [1];
                    const b = [2];
                    export { a as SHARED, b as a };
                    "#,
                ),
                ("/consumer.ts", "import { SHARED } from './shared';"),
            ],
            &["/consumer.ts"],
        );
        let ctx = QueryContext::new(engine.clone());

        for (export_name, declared) in [("SHARED", "a"), ("a", "b")] {
            let mut visited = HashSet::new();
            let resolved = futures::executor::block_on(cross_file_resolve(
                &ctx,
                Path::new("/consumer.ts"),
                Some("./shared"),
                export_name.to_string(),
                &mut visited,
            ))
            .expect("chase should succeed")
            .unwrap_or_else(|| panic!("{export_name} should resolve"));

            let parsed =
                futures::executor::block_on(ctx.parse_file(engine.intern_path("/shared.ts")));
            let guard = parsed.lock().unwrap();
            let name = guard.with_dependent(|_, dep| {
                dep.semantic
                    .scoping()
                    .symbol_name(resolved.symbol_id)
                    .to_string()
            });
            assert_eq!(name, declared, "export `{export_name}`");
        }
    }

    #[test]
    fn ambient_module_chained_in_same_dts_avoids_false_cycle() {
        let engine = build_engine(
            &[
                (
                    "/roles.d.ts",
                    r#"
                    declare module 'goog:goog.a11y.aria.Role' {
                        import {Role} from 'google3/third_party/javascript/closure/a11y/aria/roles';
                        export default Role;
                    }
                    declare module 'google3/third_party/javascript/closure/a11y/aria/roles' {
                        export enum Role {
                            ROW = 'row',
                            GRID = 'grid',
                        }
                    }
                    "#,
                ),
                (
                    "/consumer.ts",
                    "import Role from 'goog:goog.a11y.aria.Role';",
                ),
            ],
            &["/consumer.ts"],
        );
        *engine.tsconfig_dts_files.write().unwrap() = vec![PathBuf::from("/roles.d.ts")];
        let ctx = QueryContext::new(engine.clone());

        let mut visited = HashSet::new();
        let resolved = futures::executor::block_on(cross_file_resolve(
            &ctx,
            Path::new("/consumer.ts"),
            Some("goog:goog.a11y.aria.Role"),
            "default".to_string(),
            &mut visited,
        ))
        .expect("chained ambient modules in same .d.ts must not false-cycle")
        .expect("Role should resolve");

        assert_eq!(resolved.file_path, PathBuf::from("/roles.d.ts"));
        assert!(resolved.flags.contains(SymbolFlags::RegularEnum));
        assert!(
            !resolved.exported_as_default,
            "the target ambient module exports Role as a named export, not default"
        );
        assert_eq!(
            resolved.owning_reference.as_ref().map(|r| r.specifier()),
            Some("google3/third_party/javascript/closure/a11y/aria/roles")
        );
    }

    #[test]
    fn ambient_module_true_cycle_is_detected() {
        let engine = build_engine(
            &[
                (
                    "/cycle.d.ts",
                    r#"
                    declare module 'goog:a' {
                        import { X } from 'goog:b';
                        export default X;
                    }
                    declare module 'goog:b' {
                        import X from 'goog:a';
                        export { X };
                    }
                    "#,
                ),
                ("/consumer.ts", "import X from 'goog:a';"),
            ],
            &["/consumer.ts"],
        );
        *engine.tsconfig_dts_files.write().unwrap() = vec![PathBuf::from("/cycle.d.ts")];
        let ctx = QueryContext::new(engine);

        let mut visited = HashSet::new();
        let err = futures::executor::block_on(cross_file_resolve(
            &ctx,
            Path::new("/consumer.ts"),
            Some("goog:a"),
            "default".to_string(),
            &mut visited,
        ))
        .expect_err("ambient module cycle should return CycleDetected");
        assert_eq!(err, ChaseSymbolError::CycleDetected);
    }

    #[test]
    fn ambient_module_respects_allowed_files_bound() {
        let engine = build_engine(
            &[
                (
                    "/roles.d.ts",
                    r#"
                    declare module 'goog:goog.a11y.aria.Role' {
                        export enum Role { ROW = 'row' }
                    }
                    "#,
                ),
                (
                    "/consumer.ts",
                    "import { Role } from 'goog:goog.a11y.aria.Role';",
                ),
            ],
            &["/consumer.ts"],
        );
        *engine.tsconfig_dts_files.write().unwrap() = vec![PathBuf::from("/roles.d.ts")];
        let ctx = QueryContext::new(engine.clone());
        let consumer_id = engine.intern_path("/consumer.ts");
        let roles_id = engine.intern_path("/roles.d.ts");
        let allowed = HashSet::from([consumer_id]);

        let mut visited = HashSet::new();
        let bounded = futures::executor::block_on(cross_file_resolve_export_within(
            &ctx,
            Path::new("/consumer.ts"),
            Some("goog:goog.a11y.aria.Role"),
            "Role".to_string(),
            &mut visited,
            Some(&allowed),
        ))
        .expect("bounded chase should succeed");
        assert!(
            bounded.is_none(),
            "bounded allowed_files must not scan ambient .d.ts files"
        );
        assert!(
            engine
                .cache
                .get(&crate::query::QueryKey::ParseFile(roles_id))
                .is_none(),
            "roles.d.ts must not be parsed under bounded allowed_files"
        );
    }

    #[test]
    fn ambient_module_export_clauses_and_visibility() {
        let engine = build_engine(
            &[
                (
                    "/defs.d.ts",
                    r#"
                    declare module 'implicit-mod' {
                        import { HiddenImport } from 'target-mod';
                        enum ImplicitRole { ROW = 'row' }
                    }
                    declare module 'explicit-mod' {
                        enum PrivateRole { ROW = 'row' }
                        enum PublicRole { GRID = 'grid' }
                        export { PublicRole as AliasedRole };
                    }
                    declare module 'reexport-mod' {
                        export { TargetEnum as RenamedEnum } from 'target-mod';
                        export * from 'star-mod';
                    }
                    declare module 'target-mod' {
                        export enum HiddenImport { A = 'a' }
                        export enum TargetEnum { B = 'b' }
                    }
                    declare module 'star-mod' {
                        export enum StarEnum { C = 'c' }
                    }
                    "#,
                ),
                ("/consumer.ts", ""),
            ],
            &["/consumer.ts"],
        );
        *engine.tsconfig_dts_files.write().unwrap() = vec![PathBuf::from("/defs.d.ts")];
        let ctx = QueryContext::new(engine);

        let resolve = |spec: &str, name: &str| {
            let mut visited = HashSet::new();
            futures::executor::block_on(cross_file_resolve(
                &ctx,
                Path::new("/consumer.ts"),
                Some(spec),
                name.to_string(),
                &mut visited,
            ))
            .expect("chase should not error")
        };

        assert!(resolve("implicit-mod", "ImplicitRole").is_some());
        assert!(
            resolve("implicit-mod", "HiddenImport").is_none(),
            "imports inside an ambient module are never implicitly exported"
        );
        assert!(resolve("explicit-mod", "AliasedRole").is_some());
        assert!(
            resolve("explicit-mod", "PrivateRole").is_none(),
            "explicit export clause hides non-exported declarations"
        );
        assert!(resolve("reexport-mod", "RenamedEnum").is_some());
        assert!(resolve("reexport-mod", "StarEnum").is_some());
    }

    #[test]
    fn ambient_module_type_only_import_shadow_does_not_leak_root_declaration() {
        let engine = build_engine(
            &[
                (
                    "/defs.d.ts",
                    r#"
                    declare enum Role { ROW = 'root-leak' }
                    declare module 'shadowed-mod' {
                        import type { Role } from 'other-mod';
                        export default Role;
                    }
                    declare module 'other-mod' {
                        export enum Role { ROW = 'other' }
                    }
                    "#,
                ),
                ("/consumer.ts", ""),
            ],
            &["/consumer.ts"],
        );
        *engine.tsconfig_dts_files.write().unwrap() = vec![PathBuf::from("/defs.d.ts")];
        let ctx = QueryContext::new(engine);

        let mut visited = HashSet::new();
        let resolved = futures::executor::block_on(cross_file_resolve(
            &ctx,
            Path::new("/consumer.ts"),
            Some("shadowed-mod"),
            "default".to_string(),
            &mut visited,
        ))
        .expect("chase should not error");
        assert!(
            resolved.is_none(),
            "block-local `import type` must shadow root `Role` instead of falling through"
        );
    }

    #[test]
    fn ambient_module_unexported_import_equals_is_not_exported() {
        let engine = build_engine(
            &[
                (
                    "/defs.d.ts",
                    r#"
                    declare namespace Internal {
                        export enum Role { INTERNAL = 'internal' }
                    }
                    declare module 'other-mod' {
                        export default 'from-other';
                    }
                    declare module 'single-unexported' {
                        import Role = Internal.Role;
                    }
                    declare module 'single-unexported-req' {
                        import ReqAlias = require('other-mod');
                    }
                    declare module 'merged-mod' {
                        import Role = Internal.Role;
                    }
                    declare module 'merged-mod' {
                        export enum Role { BLOCK2 = 'block2' }
                    }
                    declare module 'exported-ie' {
                        export import Role = Internal.Role;
                    }
                    declare module 'export-clause-ie' {
                        import Role = Internal.Role;
                        export { Role };
                    }
                    declare module 'export-default-ie' {
                        import Role = Internal.Role;
                        export default Role;
                    }
                    declare module 'export-assign-ie' {
                        import Role = Internal.Role;
                        export = Role;
                    }
                    "#,
                ),
                ("/consumer.ts", ""),
            ],
            &["/consumer.ts"],
        );
        *engine.tsconfig_dts_files.write().unwrap() = vec![PathBuf::from("/defs.d.ts")];
        let ctx = QueryContext::new(engine.clone());

        let resolve = |spec: &str, name: &str| {
            let mut visited = HashSet::new();
            futures::executor::block_on(cross_file_resolve(
                &ctx,
                Path::new("/consumer.ts"),
                Some(spec),
                name.to_string(),
                &mut visited,
            ))
            .expect("chase should not error")
        };

        assert!(
            resolve("single-unexported", "Role").is_none(),
            "unexported `import Role = Internal.Role` inside ambient module must not be exported"
        );
        assert!(
            resolve("single-unexported-req", "ReqAlias").is_none(),
            "unexported `import ReqAlias = require(...)` inside ambient module must not be exported"
        );

        let merged_role = resolve("merged-mod", "Role")
            .expect("merged-mod Role should resolve to block 2's exported enum");
        let exported_ie = resolve("exported-ie", "Role")
            .expect("`export import Role = Internal.Role` should resolve");
        let export_clause_ie = resolve("export-clause-ie", "Role")
            .expect("`import Role = Internal.Role; export { Role }` should resolve");
        let export_default_ie = resolve("export-default-ie", "default")
            .expect("`import Role = Internal.Role; export default Role` should resolve");
        let export_assign_ie = resolve("export-assign-ie", "default")
            .expect("`import Role = Internal.Role; export = Role` should resolve");

        assert_eq!(export_clause_ie.symbol_id, exported_ie.symbol_id);
        assert_eq!(export_default_ie.symbol_id, exported_ie.symbol_id);
        assert_eq!(export_assign_ie.symbol_id, exported_ie.symbol_id);
        assert_ne!(
            merged_role.symbol_id, exported_ie.symbol_id,
            "merged-mod must resolve block 2's `export enum Role`, not block 1's unexported `import =`"
        );
        assert!(merged_role.flags.contains(SymbolFlags::RegularEnum));
    }

    #[test]
    fn ambient_module_augmentation_overrides_disk_type_only_declaration() {
        let fs = create_test_fs(&[
            (
                "/node_modules/pkg/index.d.ts",
                "export interface Token { id: string; }",
            ),
            (
                "/augment.d.ts",
                r#"
                declare module 'pkg' {
                    export const Token: 'augmented';
                }
                "#,
            ),
            ("/consumer.ts", "import { Token } from 'pkg';"),
        ]);
        let resolver = Arc::new(ResolverGeneric::new_with_file_system(
            fs.clone(),
            ResolveOptions {
                extensions: vec![".ts".into(), ".d.ts".into()],
                alias: vec![(
                    "pkg".into(),
                    vec![oxc_resolver::AliasValue::Path(
                        "/node_modules/pkg/index.d.ts".into(),
                    )],
                )],
                ..ResolveOptions::default()
            },
        ));
        let engine = QueryEngine::new_default(
            fs,
            resolver,
            Arc::new(ResourceRegistry::default()),
            Arc::new(std::sync::RwLock::new(vec![PathBuf::from("/consumer.ts")])),
        );
        *engine.tsconfig_dts_files.write().unwrap() = vec![PathBuf::from("/augment.d.ts")];
        let ctx = QueryContext::new(engine.clone());

        let mut visited = HashSet::new();
        let resolved = futures::executor::block_on(cross_file_resolve(
            &ctx,
            Path::new("/consumer.ts"),
            Some("pkg"),
            "Token".to_string(),
            &mut visited,
        ))
        .expect("chase should succeed")
        .expect("Token should resolve");
        assert_eq!(resolved.file_path, PathBuf::from("/augment.d.ts"));
        assert_eq!(resolved.ambient_module.as_deref(), Some("pkg"));
        assert!(
            !resolved.is_type_only(),
            "separate ambient augmentation value must win over disk type-only interface"
        );

        // With bounded `allowed_files` excluding `/augment.d.ts`, fall back to the disk interface.
        let allowed = HashSet::from([
            engine.intern_path("/consumer.ts"),
            engine.intern_path("/node_modules/pkg/index.d.ts"),
        ]);
        let mut visited = HashSet::new();
        let bounded = futures::executor::block_on(cross_file_resolve_export_within(
            &ctx,
            Path::new("/consumer.ts"),
            Some("pkg"),
            "Token".to_string(),
            &mut visited,
            Some(&allowed),
        ))
        .expect("bounded chase should succeed")
        .and_then(ChasedExport::into_symbol)
        .expect("bounded chase should fall back to disk interface");
        assert_eq!(
            bounded.file_path,
            PathBuf::from("/node_modules/pkg/index.d.ts")
        );
        assert!(bounded.is_type_only());
    }

    #[test]
    fn ambient_module_root_type_only_import_is_not_evaluated_as_value() {
        let engine = build_engine(
            &[
                (
                    "/defs.d.ts",
                    r#"
                    import type { Role } from 'other-mod';
                    import { type InlineRole } from 'other-mod';
                    import { ValueRole } from 'other-mod';
                    declare module 'm-type' {
                        export default Role;
                    }
                    declare module 'm-inline-type' {
                        export default InlineRole;
                    }
                    declare module 'm-value' {
                        export default ValueRole;
                    }
                    declare module 'other-mod' {
                        export enum Role { ROW = 'row' }
                        export enum InlineRole { GRID = 'grid' }
                        export enum ValueRole { CELL = 'cell' }
                    }
                    "#,
                ),
                ("/consumer.ts", ""),
            ],
            &["/consumer.ts"],
        );
        *engine.tsconfig_dts_files.write().unwrap() = vec![PathBuf::from("/defs.d.ts")];
        let ctx = QueryContext::new(engine);

        let resolve_default = |spec: &str| {
            let mut visited = HashSet::new();
            futures::executor::block_on(cross_file_resolve(
                &ctx,
                Path::new("/consumer.ts"),
                Some(spec),
                "default".to_string(),
                &mut visited,
            ))
            .expect("chase should not error")
        };

        assert!(
            resolve_default("m-type").is_none(),
            "root `import type` must not resolve as a runtime value through ambient `export default`"
        );
        assert!(
            resolve_default("m-inline-type").is_none(),
            "root inline `import {{ type ... }}` must not resolve as a runtime value"
        );
        assert!(
            resolve_default("m-value").is_some(),
            "root value `import {{ ValueRole }}` should still resolve"
        );
    }
}
