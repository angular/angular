use std::collections::HashSet;
use std::path::Path;

use oxc_ast::ast::{Class, ClassElement, ExportDefaultDeclarationKind, Program, Statement};
use oxc_ast_visit::utf8_to_utf16::Utf8ToUtf16;
use oxc_semantic::Semantic;
use oxc_syntax::module_record::{ExportExportName, ExportImportName, ModuleRecord};

use crate::{query::ReferenceId, ConstructorParamMetadata, TemplateGuardMetadata};

use super::class_data::{
    AngularField, ClassData, ComponentData, DecoratorData, DirectiveData, HostBindingData,
    HostListenerData, InjectableData, NgModuleData, PipeData, ServiceData, TypeParameterData,
    ValueIssue,
};
use super::imports::{
    FileExportInfo, ImportDeclarationInfo, ImportedSymbol, LocalExportAlias, ReexportInfo,
    WildcardExport,
};
use super::{
    component, directive, get_constructor_params, host_binding, injectable, input_output, pipe,
    queries, service,
    utils::{
        collect_ng_field_directive_interfaces, extract_class_body_type_check_meta,
        extract_control_create, extract_property_key,
        extract_type_parameters, get_local_exported_names, get_type_only_exports,
    },
};

/// Visitor that collects Angular decorated classes (non-optimized mode)
pub struct ClassVisitor<'a, 'b> {
    source_text: &'b str,
    converter: &'b Utf8ToUtf16,
    file_path: &'b Path,
    file_id: crate::query::FileId,
    import_map: &'b std::collections::HashMap<String, ImportedSymbol>,
    angular_imports: &'b crate::analyzer::imports::AngularImports,
    semantic: &'b Semantic<'a>,
    local_exported_names: &'b HashSet<&'b str>,
    ng_field_directive_interfaces: &'b HashSet<&'b str>,
    file_exports: FileExportInfo,
    compile_non_exported_classes: bool,
    enable_hmr: bool,
    implicit_standalone: bool,
    results: Vec<ClassData>,
    registrations: Vec<RegistrationInfo>,
    di_facts: Vec<super::di_facts::ClassDiFacts>,
    signal_facts: Vec<super::signal_facts::ClassSignalFacts>,
    fallback_symbol_id: usize,
    diagnostics: Vec<crate::NgDiagnostic>,
}

impl<'a, 'b> ClassVisitor<'a, 'b> {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        source_text: &'b str,
        converter: &'b Utf8ToUtf16,
        semantic: &'b Semantic<'a>,
        file_path: &'b Path,
        file_id: crate::query::FileId,
        import_map: &'b std::collections::HashMap<String, ImportedSymbol>,
        angular_imports: &'b crate::analyzer::imports::AngularImports,
        local_exported_names: &'b HashSet<&'b str>,
        ng_field_directive_interfaces: &'b HashSet<&'b str>,
        file_exports: FileExportInfo,
        compile_non_exported_classes: bool,
        enable_hmr: bool,
        implicit_standalone: bool,
    ) -> Self {
        Self {
            source_text,
            converter,
            semantic,
            file_path,
            file_id,
            import_map,
            angular_imports,
            local_exported_names,
            ng_field_directive_interfaces,
            file_exports,
            compile_non_exported_classes,
            enable_hmr,
            implicit_standalone,
            results: Vec::new(),
            registrations: Vec::new(),
            di_facts: Vec::new(),
            signal_facts: Vec::new(),
            fallback_symbol_id: 1000000,
            diagnostics: Vec::new(),
        }
    }

    fn into_results(mut self) -> ClassVisitorOutput {
        apply_ngmodule_schemas_local(&mut self.results, Some(&mut self.registrations));
        resolve_local_imports(&mut self.results, self.source_text, self.converter);
        ClassVisitorOutput {
            classes: self.results,
            registrations: self.registrations,
            di_facts: self.di_facts,
            signal_facts: self.signal_facts,
            file_exports: self.file_exports,
            diagnostics: self.diagnostics,
        }
    }

    fn process_classes(&mut self) {
        // Visit classes in post-order (inner before enclosing outer, disjoint siblings in source
        // order) to match ngtsc's `Visitor._visit`, which recurses via `ts.visitEachChild` before
        // `visitClassDeclaration`. Downstream `ConstantPool` allocations (such as Closure
        // `MSG_<FILE>_<N>` names) depend on this class compilation order.
        let semantic = self.semantic;
        let mut classes: Vec<_> = semantic
            .classes()
            .iter_enumerated()
            .filter_map(|(_, &node_id)| {
                Some((
                    node_id,
                    semantic.nodes().get_node(node_id).kind().as_class()?,
                ))
            })
            .collect();
        classes.sort_by_key(|(_, class)| (class.span.end, std::cmp::Reverse(class.span.start)));

        for (node_id, class) in classes {
            self.process_class(class, node_id);
        }
    }

    fn process_class(&mut self, class: &Class<'a>, node_id: oxc_semantic::NodeId) {
        // The evaluator input lives for the whole class: parsers evaluate `selector` through
        // it (safe for any class — selector is never relocated for a Semantic re-run), and
        // the scope-array slots below use it under the genuine-symbol gate.
        let env = crate::evaluator::ResolvedEnv::new();
        let eval = crate::evaluator::EvalInput {
            semantic: self.semantic,
            file: self.file_id,
            import_map: self.import_map,
            mode: crate::evaluator::EvalMode::Syntax,
            env: &env,
            foreign: crate::analyzer::resolvers::angular_foreign_resolvers(),
        };

        let has_real_symbol = class
            .id
            .as_ref()
            .and_then(|id| id.symbol_id.get())
            .is_some();
        let symbol_id = class
            .id
            .as_ref()
            .and_then(|id| id.symbol_id.get())
            .unwrap_or_else(|| {
                self.fallback_symbol_id += 1;
                oxc_semantic::SymbolId::from(self.fallback_symbol_id)
            });

        let reference_id = ReferenceId::new(self.file_id, symbol_id);
        let super_class = evaluate_super_class(class, &eval);
        let ctor_params_di = super::constructor_params_di(
            class,
            self.semantic,
            self.import_map,
            self.angular_imports,
        );
        self.di_facts.extend(super::di_facts::ts_class_di_facts(
            class,
            reference_id,
            self.semantic,
            self.angular_imports,
            super_class.clone(),
            ctor_params_di.as_deref(),
        ));
        let own_signal_facts = super::signal_facts::extract_own_signal_facts(
            class,
            self.semantic,
            self.import_map,
            self.angular_imports.is_core,
            false,
        );
        let own_signal_members = own_signal_facts.signal_members.clone();
        self.signal_facts
            .extend(super::signal_facts::ts_class_signal_facts(
                class,
                reference_id,
                own_signal_facts,
                super_class.clone(),
            ));

        if class.decorators.is_empty() {
            if !self.angular_imports.is_core
                && class.is_declaration()
                && uses_angular_features(class, self.semantic, self.angular_imports)
            {
                let span = class.id.as_ref().map(|id| id.span).unwrap_or(class.span);
                super::class_data::push_issue(
                    &mut self.diagnostics,
                    self.file_path,
                    self.converter,
                    &ValueIssue::undecorated_class_using_angular_features(span),
                );
            }
            return;
        }

        let parsed = match process_class_common(
            class,
            node_id,
            self.converter,
            self.import_map,
            self.angular_imports,
            self.semantic,
            self.local_exported_names,
            self.ng_field_directive_interfaces,
            &eval,
            self.enable_hmr,
            super_class,
            ctor_params_di.unwrap_or_default(),
            own_signal_members,
        ) {
            ClassParseOutcome::NotAngular => return,
            ClassParseOutcome::DecoratorCollision(decorated_span, message) => {
                super::class_data::push_issue(
                    &mut self.diagnostics,
                    self.file_path,
                    self.converter,
                    &ValueIssue::decorator_collision(decorated_span, message),
                );
                return;
            }
            ClassParseOutcome::Parsed(parsed) => parsed,
        };

        let parent_kind = self.semantic.nodes().parent_kind(node_id);
        let has_export_keyword = matches!(
            parent_kind,
            oxc_ast::AstKind::ExportDeclaration(_) | oxc_ast::AstKind::ExportDefaultDeclaration(_)
        );
        let class_data = classify(
            reference_id,
            parsed,
            has_real_symbol,
            self.implicit_standalone,
        );

        let is_indirectly_exported = matches!(parent_kind, oxc_ast::AstKind::Program(_))
            && class_data.class_name.as_deref().is_some_and(|name| {
                self.file_exports
                    .local_aliases
                    .iter()
                    .any(|alias| !alias.is_type && alias.local_name == name)
            });
        if !self.compile_non_exported_classes
            && !has_export_keyword
            && !is_indirectly_exported
            && !is_standalone_declaration(&class_data.decorator)
        {
            return;
        }

        if let Some(registration) = class_data.to_registration(self.source_text, self.converter) {
            self.registrations.push(registration);
        }
        self.results.push(class_data);
    }
}

fn is_standalone_declaration(decorator: &DecoratorData) -> bool {
    match decorator {
        DecoratorData::Component(c) => c.directive.standalone,
        DecoratorData::Directive(d) => d.standalone,
        DecoratorData::Pipe(p) => p.standalone.unwrap_or(true),
        _ => false,
    }
}

/// Find an existing field in `fields` of the same kind and member name as `target`.
fn find_matching_field_mut<'a>(
    fields: &'a mut [AngularField],
    target: &AngularField,
) -> Option<&'a mut AngularField> {
    match target {
        AngularField::Input(input) => fields
            .iter_mut()
            .find(|f| matches!(f, AngularField::Input(i) if i.name == input.name)),
        AngularField::Output(output) => fields
            .iter_mut()
            .find(|f| matches!(f, AngularField::Output(o) if o.name == output.name)),
        AngularField::Query(query) => fields.iter_mut().find(
            |f| matches!(f, AngularField::Query(q) if q.property_name == query.property_name),
        ),
        AngularField::InputCoercion(_) => None,
    }
}

fn query_metadata_collision(
    existing: &AngularField,
    member: &AngularField,
    decorator_name: &str,
) -> Option<ValueIssue> {
    let (AngularField::Query(metadata), AngularField::Query(member)) = (existing, member) else {
        return None;
    };
    if !member.is_signal || metadata.property_span.is_some() {
        return None;
    }
    Some(ValueIssue::metadata_collision(
        metadata.decorator_span?,
        format!(
            "Query is declared multiple times. \"@{decorator_name}\" declares a query for the \
             same property."
        ),
    ))
}

fn populate_directive_members(
    d: &mut DirectiveData,
    members: ParsedMembers,
    injectable: Option<InjectableData>,
    service: Option<ServiceData>,
) {
    for member_field in members.fields {
        if let Some(existing) = find_matching_field_mut(&mut d.fields, &member_field) {
            let decorator_name = d.decorator_name.as_deref().unwrap_or("Directive");
            d.io_issues.extend(
                super::class_data::initializer_metadata_collision(&member_field, decorator_name)
                    .or_else(|| query_metadata_collision(existing, &member_field, decorator_name)),
            );
            *existing = member_field;
        } else {
            d.fields.push(member_field);
        }
    }
    d.bind_metadata_fields_to_members(&members.members);
    d.io_issues.extend(members.io_issues);
    d.input_transforms.extend(members.transform_sites);
    for site in &mut d.input_transforms {
        let coercion_member = format!("ngAcceptInputType_{}", site.input);
        site.conflicting_coercion = members.static_members.contains(&coercion_member);
    }
    if !members.pending_options.is_empty() || d.evaluated_io.is_some() {
        let pending = d.evaluated_io.get_or_insert_with(Default::default);
        pending.member_options = members.pending_options;
        pending.members = members.members;
    }
    d.host_bindings = members.host_bindings;
    d.host_listeners = members.host_listeners;
    d.injectable = injectable;
    d.service = service;
}

/// Classify a parsed class by its primary decorator and assemble its [`ClassData`]. Weak
/// decorators (`@Injectable`, `@Service`) nest inside the primary classification's data. A
/// class with more than one primary decorator never gets here (`process_class` drops it with
/// `DECORATOR_COLLISION`), so the `if` chain is a selection, not a priority.
fn classify(
    reference_id: ReferenceId,
    parsed: ParsedClass,
    has_real_symbol: bool,
    implicit_standalone: bool,
) -> ClassData {
    let ParsedClass {
        common,
        members,
        injectable,
        service,
        component,
        directive,
        pipe,
        ng_module,
    } = parsed;

    let decorator = if let Some(mut comp_data) = component {
        if !implicit_standalone && comp_data.directive.standalone_span.is_none() {
            comp_data.directive.standalone = false;
        }
        populate_directive_members(&mut comp_data.directive, members, injectable, service);
        if !has_real_symbol {
            comp_data.imports = None;
        }
        DecoratorData::Component(comp_data)
    } else if let Some(mut dir_data) = directive {
        if !implicit_standalone && dir_data.standalone_span.is_none() {
            dir_data.standalone = false;
        }
        populate_directive_members(&mut dir_data, members, injectable, service);
        DecoratorData::Directive(dir_data)
    } else if let Some(mut pipe) = pipe {
        if !implicit_standalone && pipe.standalone_span.is_none() {
            pipe.standalone = Some(false);
        }
        pipe.injectable = injectable;
        pipe.service = service;
        DecoratorData::Pipe(pipe)
    } else if let Some(mut module) = ng_module {
        module.injectable = injectable;
        module.service = service;
        if !has_real_symbol {
            module.declarations = None;
            module.imports = None;
            module.exports = None;
            module.bootstrap = None;
        }
        DecoratorData::NgModule(module)
    } else if let Some(injectable) = injectable {
        // Both decorators here are weak; a @Service alongside an @Injectable-only class is
        // dropped (the combination has no meaning).
        DecoratorData::Injectable(injectable)
    } else if let Some(service) = service {
        DecoratorData::Service(service)
    } else {
        unreachable!("process_class_common returns NotAngular when no Angular decorator matched")
    };

    ClassData {
        reference_id,
        ng_decorator_spans: common.ng_decorator_spans,
        non_ng_decorator_spans: common.non_ng_decorator_spans,
        decorator_removal_spans: common.decorator_removal_spans,
        nocollapse_insertions: common.nocollapse_insertions,
        span: common.span,
        decorated_span: common.decorated_span,
        name_span: common.name_span,
        class_name: common.class_name,
        constructor_params: common.constructor_params,
        ctor_params_di: common.ctor_params_di,
        is_abstract: common.is_abstract,
        unexpected_param_decorators: common.unexpected_param_decorators,
        decorator_issues: common.decorator_issues,
        di_issues: Vec::new(),
        member_decorators: common.member_decorators,
        later_declaration_references: common.later_declaration_references,
        decorator_function_spans: common.decorator_function_spans,
        top_level_references: common.top_level_references,
        type_parameters: common.type_parameters,
        has_ng_template_context_guard: common.has_ng_template_context_guard,
        ng_template_guards: common.ng_template_guards,
        has_ng_field_directive: common.has_ng_field_directive,
        public_methods: common.public_methods,
        signal_members: common.signal_members,
        uses_inheritance: common.uses_inheritance,
        uses_on_changes: common.uses_on_changes,
        control_create: common.control_create,
        is_exported: common.is_exported,
        has_non_exported_bounds: common.has_non_exported_bounds,
        decorator,
        super_class: common.super_class,
        flattened_fields: None,
    }
}

pub struct RegistrationInfo {
    pub reference_id: ReferenceId,
    pub class_name: String,
    /// Span of the class name in UTF-16 code units of the declaring file (a wire span, for
    /// `.ts` and `.d.ts` alike); not an oxc byte span.
    pub name_span: crate::types::metadata::SpanMetadata,
    pub class_type: crate::ClassType,
    pub selector: Option<String>,
    pub pipe_name: Option<String>,
    pub is_standalone: Option<bool>,
    pub export_as: Option<Vec<String>>,
    pub host_directives: Option<Vec<crate::types::analysis::HostDirectiveEntry>>,
    pub fields: Option<Vec<crate::AngularFieldMetadata>>,
    pub exports: Option<Vec<String>>,
    pub schemas: Option<Vec<String>>,
    pub type_parameters: Option<Vec<crate::TypeParameterMetadata>>,

    pub has_ng_template_context_guard: bool,
    pub ng_template_guards: Vec<crate::TemplateGuardMetadata>,
    pub animation_trigger_names: Option<crate::LegacyAnimationTriggerNames>,
    pub has_ng_field_directive: bool,
    pub public_methods: Vec<String>,
    pub is_structural: bool,
    pub raw_imports: Option<Vec<crate::types::analysis::DeclarationTarget>>,
    pub may_declare_providers: bool,
    pub super_class: Option<crate::types::analysis::DeclarationTarget>,
    pub ng_content_selectors: Option<Vec<String>>,
    pub is_exported: bool,
    pub has_non_exported_bounds: bool,
}

/// Class-body facts shared by every classification (everything except `symbol_id`, which
/// `process_class` assigns).
struct ParsedCommon {
    ng_decorator_spans: Vec<oxc_span::Span>,
    non_ng_decorator_spans: Vec<oxc_span::Span>,
    decorator_removal_spans: Vec<oxc_span::Span>,
    nocollapse_insertions: Vec<super::closure_nocollapse::NoCollapseInsertion>,
    span: oxc_span::Span,
    decorated_span: oxc_span::Span,
    name_span: Option<oxc_span::Span>,
    class_name: Option<String>,
    constructor_params: Option<Vec<ConstructorParamMetadata>>,
    ctor_params_di: Vec<super::CtorParamDi>,
    is_abstract: bool,
    unexpected_param_decorators: Vec<crate::analyzer::UnexpectedParamDecorator>,
    decorator_issues: Vec<crate::analyzer::class_data::ValueIssue>,
    member_decorators: Vec<crate::DecoratedMemberMetadata>,
    later_declaration_references: Vec<oxc_span::Span>,
    decorator_function_spans: Vec<oxc_span::Span>,
    top_level_references: Option<Vec<super::TopLevelReference>>,
    type_parameters: Option<Vec<TypeParameterData>>,
    has_ng_template_context_guard: bool,
    ng_template_guards: Vec<TemplateGuardMetadata>,
    has_ng_field_directive: bool,
    public_methods: Vec<String>,
    signal_members: Vec<String>,
    uses_inheritance: bool,
    uses_on_changes: bool,
    control_create: Option<crate::ControlCreateMetadata>,
    is_exported: bool,
    has_non_exported_bounds: bool,
    super_class: Option<crate::types::analysis::DeclarationTarget>,
}

/// Member-level extraction results (directive API surface; dropped for non-directive
/// classifications, matching the internal data model).
struct ParsedMembers {
    fields: Vec<AngularField>,
    transform_sites: Vec<super::transforms::InputTransformSite>,
    static_members: Vec<String>,
    /// The class members an `inputs`/`outputs` entry may bind to.
    members: Vec<crate::analyzer::evaluated_io::ClassMemberFacts>,
    /// `@Input`/`@Output` arguments still waiting on constants from other files.
    pending_options: Vec<crate::analyzer::evaluated_io::MemberIoOptions>,
    io_issues: Vec<crate::analyzer::class_data::ValueIssue>,
    host_bindings: Vec<HostBindingData>,
    host_listeners: Vec<HostListenerData>,
}

/// Outcome of inspecting a class declaration for Angular decorators.
enum ClassParseOutcome {
    /// Class has no recognized Angular decorators.
    NotAngular,
    /// Class has colliding Angular decorators (multiple primaries or a duplicate decorator).
    DecoratorCollision(oxc_span::Span, String),
    /// Class has a valid Angular decorator set ready for classification.
    Parsed(ParsedClass),
}

fn format_decorator_collision_message(
    first_name: &str,
    first_start: u32,
    second_name: &str,
    second_start: u32,
) -> String {
    let (a, b) = if first_start <= second_start {
        (first_name, second_name)
    } else {
        (second_name, first_name)
    };
    if a == b {
        format!("Cannot apply @{a} decorator more than once on the same class")
    } else {
        format!("Cannot combine @{a} and @{b} decorators on the same class")
    }
}

/// Everything `process_class_common` extracts, before classification.
struct ParsedClass {
    common: ParsedCommon,
    members: ParsedMembers,
    injectable: Option<InjectableData>,
    service: Option<ServiceData>,
    component: Option<ComponentData>,
    directive: Option<DirectiveData>,
    pipe: Option<PipeData>,
    ng_module: Option<NgModuleData>,
}

#[allow(clippy::too_many_arguments)]
fn process_class_common<'a>(
    class: &Class<'a>,
    class_node_id: oxc_semantic::NodeId,
    _converter: &Utf8ToUtf16,
    import_map: &std::collections::HashMap<String, ImportedSymbol>,
    angular_imports: &crate::analyzer::imports::AngularImports,
    semantic: &Semantic<'a>,
    local_exported_names: &HashSet<&str>,
    ng_field_directive_interfaces: &HashSet<&str>,
    eval: &crate::evaluator::EvalInput<'a, '_>,
    enable_hmr: bool,
    super_class: Option<crate::types::analysis::DeclarationTarget>,
    ctor_params_di: Vec<super::CtorParamDi>,
    signal_members: Vec<String>,
) -> ClassParseOutcome {
    let class_name = class.id.as_ref().map(|id| id.name.to_string());
    let name_span = class.id.as_ref().map(|id| id.span);
    let mut top_level_reads = enable_hmr.then(|| super::TopLevelReads {
        out: Vec::new(),
        eval,
    });
    let mut jit_removal_spans = Vec::new();
    let constructor_params_result = get_constructor_params(
        class,
        &ctor_params_di,
        semantic,
        import_map,
        angular_imports,
        &mut jit_removal_spans,
        top_level_reads.as_mut(),
    );
    let (constructor_params, unexpected_param_decorators) = match constructor_params_result {
        Some(result) => (Some(result.params), result.unexpected_decorators),
        None => (None, Vec::new()),
    };
    let mut later_declaration_references = Vec::new();
    let mut member_removal_spans = Vec::new();
    let member_decorators = super::get_member_decorators(
        class,
        semantic,
        angular_imports,
        semantic.source_text(),
        &mut later_declaration_references,
        &mut member_removal_spans,
        &mut jit_removal_spans,
        top_level_reads.as_mut(),
    );

    let mut injectable: Option<InjectableData> = None;
    let mut service: Option<ServiceData> = None;
    let mut component: Option<ComponentData> = None;
    let mut directive: Option<DirectiveData> = None;
    let mut pipe_facts: Option<PipeData> = None;
    let mut ng_module: Option<NgModuleData> = None;
    let mut first_primary: Option<(&'static str, oxc_span::Span)> = None;
    let mut first_injectable: Option<oxc_span::Span> = None;
    let mut first_service: Option<oxc_span::Span> = None;
    let mut ng_decorator_spans: Vec<oxc_span::Span> = Vec::new();
    let mut decorator_issues = Vec::new();

    for decorator in &class.decorators {
        if let Some(name) =
            super::utils::get_canonical_decorator_name(decorator, semantic, angular_imports)
        {
            let collision = match name {
                "Component" | "Directive" | "Pipe" | "NgModule" => {
                    if let Some((prev_name, prev_span)) = first_primary {
                        Some((prev_name, prev_span.start, name, decorator.span.start))
                    } else {
                        first_primary = Some((name, decorator.span));
                        None
                    }
                }
                "Injectable" => {
                    if let Some(prev_span) = first_injectable {
                        Some(("Injectable", prev_span.start, "Injectable", decorator.span.start))
                    } else {
                        first_injectable = Some(decorator.span);
                        None
                    }
                }
                "Service" => {
                    if let Some(prev_span) = first_service {
                        Some(("Service", prev_span.start, "Service", decorator.span.start))
                    } else {
                        first_service = Some(decorator.span);
                        None
                    }
                }
                _ => None,
            };
            if let Some((a_name, a_start, b_name, b_start)) = collision {
                let decorated_span = oxc_span::Span::new(
                    declaration_statement_start(class, class_node_id, semantic),
                    class.span.end,
                );
                return ClassParseOutcome::DecoratorCollision(
                    decorated_span,
                    format_decorator_collision_message(a_name, a_start, b_name, b_start),
                );
            }
            decorator_issues.extend(super::utils::class_decorator_argument_issue(
                decorator, name,
            ));
        }
        if let Some(facts) = injectable::parse_decorator(decorator, semantic, angular_imports) {
            injectable = Some(facts);
            ng_decorator_spans.push(decorator.span);
        }
        if let Some(facts) = service::parse_decorator(decorator, semantic, angular_imports) {
            service = Some(facts);
            ng_decorator_spans.push(decorator.span);
        }
        if let Some(parsed) =
            component::parse_decorator(decorator, semantic, import_map, angular_imports, eval)
        {
            component = Some(parsed);
            ng_decorator_spans.push(decorator.span);
        }
        if let Some(parsed) = directive::parse_decorator(decorator, semantic, angular_imports, eval)
        {
            directive = Some(parsed);
            ng_decorator_spans.push(decorator.span);
        }
        if let Some(facts) = pipe::parse_decorator(decorator, semantic, angular_imports, eval) {
            pipe_facts = Some(facts);
            ng_decorator_spans.push(decorator.span);
        }
        if let Some(facts) =
            super::ngmodule::parse_decorator(decorator, semantic, import_map, eval, angular_imports)
        {
            ng_module = Some(facts);
            ng_decorator_spans.push(decorator.span);
        }
    }

    if ng_decorator_spans.is_empty() {
        return ClassParseOutcome::NotAngular;
    }

    if service.is_some() && !angular_imports.is_core {
        let other_core_decorator = class.decorators.iter().find(|decorator| {
            super::utils::is_angular_decorator(decorator, semantic, angular_imports)
                && super::utils::get_canonical_decorator_name(decorator, semantic, angular_imports)
                    != Some("Service")
        });
        if let (Some(service_span), Some(other)) = (first_service, other_core_decorator) {
            let other_name =
                super::utils::get_canonical_decorator_name(other, semantic, angular_imports)
                    .map(str::to_string)
                    .or_else(|| {
                        super::utils::reported_decorator_name(other, angular_imports, import_map)
                    });
            let message = match other_name {
                Some(other_name) => format_decorator_collision_message(
                    "Service",
                    service_span.start,
                    &other_name,
                    other.span.start,
                ),
                None => {
                    "Cannot apply more than one Angular decorator on an @Service class.".to_string()
                }
            };
            decorator_issues.push(ValueIssue::decorator_collision(other.span, message));
        }
    }

    let is_jit = component.as_ref().is_some_and(|c| c.directive.is_jit)
        || directive.as_ref().is_some_and(|d| d.is_jit)
        || ng_module.as_ref().is_some_and(|m| m.is_jit);

    // Class decorators lead the removal list, followed by the member decorators.
    // For JIT classes, class decorators are preserved on the class declaration while
    // Angular constructor parameter and identifier-named member decorators are downleveled
    // into `static ctorParameters` and `static propDecorators`.
    let mut decorator_removal_spans = Vec::new();
    let mut decorator_function_spans = Vec::new();
    let mut non_ng_decorator_spans = Vec::new();
    for decorator in &class.decorators {
        if ng_decorator_spans.contains(&decorator.span) {
            super::collect_decorator_references(
                decorator,
                semantic,
                class.span.end,
                Some(&mut later_declaration_references),
                top_level_reads.as_mut(),
                Some(&mut decorator_function_spans),
            );
            if !is_jit {
                decorator_removal_spans.push(super::utils::decorator_removal_span(
                    decorator,
                    semantic.source_text(),
                ));
            }
        } else {
            non_ng_decorator_spans.push(decorator.span);
        }
    }
    if is_jit {
        decorator_removal_spans.extend(jit_removal_spans);
    } else {
        decorator_removal_spans.extend(member_removal_spans);
    }
    let nocollapse_insertions = super::closure_nocollapse::collect_nocollapse_insertions(
        class,
        &ng_decorator_spans,
        semantic,
    );

    let mut member_io =
        input_output::extract_inputs_outputs(class, angular_imports, semantic, eval);
    let mut fields = std::mem::take(&mut member_io.fields);
    fields.extend(queries::extract_queries(
        class,
        angular_imports,
        semantic,
        eval,
        top_level_reads.as_mut(),
        &mut member_io.issues,
    ));
    let (host_bindings, host_listeners) = host_binding::extract_host_bindings_listeners(
        class,
        eval,
        angular_imports,
        &mut member_io.issues,
    );

    let extracted_type_parameters = extract_type_parameters(
        &class.type_parameters,
        semantic,
        Some(import_map),
        Some(local_exported_names),
    );
    let has_non_exported_bounds = extracted_type_parameters
        .as_ref()
        .is_some_and(|tp| tp.has_non_exported_bounds);
    let type_parameters = extracted_type_parameters.map(|tp| tp.params);

    let type_check_meta = extract_class_body_type_check_meta(class);

    let uses_inheritance = class.heritage.is_some();
    let uses_on_changes = class.body.body.iter().any(|member| {
        if let ClassElement::MethodDefinition(method) = member {
            if let Some(key_name) = extract_property_key(&method.key) {
                return key_name == "ngOnChanges";
            }
        }
        false
    });
    let control_create = extract_control_create(class);
    let is_structural = constructor_params.as_ref().is_some_and(|params| {
        params
            .iter()
            .any(|p| p.type_name.as_deref() == Some("TemplateRef"))
    });

    // The structural stamp applies to the standalone @Directive only — the directive facts
    // embedded in a component keep `false` (the component wire shape has no such field).
    if let Some(ref mut data) = directive {
        data.is_structural = is_structural;
    }

    let is_top_level = matches!(
        semantic.nodes().parent_kind(class_node_id),
        oxc_ast::AstKind::Program(_)
            | oxc_ast::AstKind::ExportDeclaration(_)
            | oxc_ast::AstKind::ExportDefaultDeclaration(_)
    );
    let is_exported = is_top_level
        && class_name
            .as_ref()
            .is_some_and(|name| local_exported_names.contains(name.as_str()));
    let has_ng_field_directive = type_check_meta.has_ng_field_directive
        || (is_top_level
            && class_name
                .as_ref()
                .is_some_and(|name| ng_field_directive_interfaces.contains(name.as_str())));

    let decorated_span = oxc_span::Span::new(
        declaration_statement_start(class, class_node_id, semantic),
        class.span.end,
    );

    ClassParseOutcome::Parsed(ParsedClass {
        common: ParsedCommon {
            ng_decorator_spans,
            non_ng_decorator_spans,
            decorator_removal_spans,
            nocollapse_insertions,
            span: class.span,
            decorated_span,
            name_span,
            class_name,
            constructor_params,
            ctor_params_di,
            is_abstract: class.r#abstract,
            unexpected_param_decorators,
            decorator_issues,
            member_decorators,
            later_declaration_references,
            decorator_function_spans,
            top_level_references: top_level_reads.map(|reads| reads.out),
            type_parameters,
            has_ng_template_context_guard: type_check_meta.has_ng_template_context_guard,
            ng_template_guards: type_check_meta.ng_template_guards,
            has_ng_field_directive,
            public_methods: type_check_meta.public_methods,
            signal_members,
            uses_inheritance,
            uses_on_changes,
            control_create,
            is_exported,
            has_non_exported_bounds,
            super_class,
        },
        members: ParsedMembers {
            fields,
            members: member_io.members,
            pending_options: member_io.pending_options,
            io_issues: member_io.issues,
            transform_sites: member_io.transform_sites,
            static_members: member_io.static_members,
            host_bindings,
            host_listeners,
        },
        injectable,
        service,
        component,
        directive,
        pipe: pipe_facts,
        ng_module,
    })
}

/// The `extends` clause as a declaration to resolve, when it names a class.
fn evaluate_super_class<'a>(
    class: &Class<'a>,
    eval: &crate::evaluator::EvalInput<'a, '_>,
) -> Option<crate::types::analysis::DeclarationTarget> {
    let heritage = class.heritage.as_ref()?;
    let evaluated = crate::evaluator::evaluate_expression(&heritage.expression, eval);
    super::imports::resolved_value_to_super_class(&evaluated)
}

/// Member decorators and lifecycle hooks by which ngtsc's directive handler recognizes an
/// undecorated class as using Angular features (`findClassFieldWithAngularFeatures`).
/// https://github.com/angular/angular/blob/e3ac727/packages/compiler-cli/src/ngtsc/annotations/directive/src/handler.ts#L100-L119
const FIELD_DECORATORS: [&str; 8] = [
    "Input",
    "Output",
    "ViewChild",
    "ViewChildren",
    "ContentChild",
    "ContentChildren",
    "HostBinding",
    "HostListener",
];
const LIFECYCLE_HOOKS: [&str; 8] = [
    "ngOnChanges",
    "ngOnInit",
    "ngOnDestroy",
    "ngDoCheck",
    "ngAfterViewInit",
    "ngAfterViewChecked",
    "ngAfterContentInit",
    "ngAfterContentChecked",
];

/// https://github.com/angular/angular/blob/e3ac727/packages/compiler-cli/src/ngtsc/annotations/directive/src/handler.ts#L536-L554
fn uses_angular_features<'a>(
    class: &Class<'a>,
    semantic: &Semantic<'a>,
    angular_imports: &crate::analyzer::imports::AngularImports,
) -> bool {
    class.body.body.iter().any(|member| {
        // Decorators on static members count too: ngtsc's `isStatic` guards only the hook arm.
        let decorators = match member {
            ClassElement::MethodDefinition(method) => {
                if !method.r#static
                    && method.kind == oxc_ast::ast::MethodDefinitionKind::Method
                    && extract_property_key(&method.key)
                        .is_some_and(|name| LIFECYCLE_HOOKS.contains(&name.as_ref()))
                {
                    return true;
                }
                &method.decorators
            }
            ClassElement::PropertyDefinition(prop) => &prop.decorators,
            ClassElement::AccessorProperty(accessor) => &accessor.decorators,
            _ => return false,
        };
        decorators.iter().any(|decorator| {
            super::utils::get_canonical_decorator_name(decorator, semantic, angular_imports)
                .is_some_and(|name| FIELD_DECORATORS.contains(&name))
        })
    })
}

/// Where the statement declaring `class` begins: the earliest of its first decorator (Angular or
/// not), its `class` keyword, and an enclosing `export` / `export default` keyword.
fn declaration_statement_start(
    class: &Class<'_>,
    class_node_id: oxc_semantic::NodeId,
    semantic: &Semantic<'_>,
) -> u32 {
    let class_start = class
        .decorators
        .first()
        .map_or(class.span.start, |d| d.span.start.min(class.span.start));
    let parent = semantic.nodes().parent_node(class_node_id);
    match parent.kind() {
        oxc_ast::AstKind::ExportNamedDeclaration(decl) => decl.span.start.min(class_start),
        oxc_ast::AstKind::ExportDefaultDeclaration(decl) => decl.span.start.min(class_start),
        _ => class_start,
    }
}

/// Everything derivable from a single file's AST: the decorated classes (each component carrying
/// its own parsed imports) plus the curated facts (registrations, re-exports). Produced by
/// [`analyze_parsed`] without touching the filesystem; `templateUrl`/`styleUrl(s)` are recorded
/// on each component's `pending_*` fields and loaded by a subsequent
/// [`super::load_syntax_resources`] pass. The semantic query layers cross-file resolution on top.
pub struct ParsedFileAnalysis {
    pub classes: Vec<ClassData>,
    pub registrations: Vec<RegistrationInfo>,
    /// Constructor facts for every class in the file, decorated or not.
    pub di_facts: Vec<super::di_facts::ClassDiFacts>,
    /// Signal member facts for every class in the file, decorated or not.
    pub signal_facts: Vec<super::signal_facts::ClassSignalFacts>,
    /// Facts for the top-level function declarations, by name.
    pub function_facts: std::collections::HashMap<String, super::transforms::FunctionFacts>,
    pub file_exports: FileExportInfo,
    pub imports_end: u32,
    /// The file's static `import` declarations, in source order. Drives import removal for
    /// `@defer`, which needs the exact declaration text and would otherwise have to re-parse the
    /// source downstream.
    pub import_declarations: Vec<ImportDeclarationInfo>,
    /// The file's top-level `import X = …` statements, in source order, which the emitter hoists
    /// alongside [`Self::import_declarations`].
    pub import_equals_declarations: Vec<super::imports::ImportEqualsDeclarationInfo>,
    pub type_only_exports: Vec<String>,
    pub static_dependencies: Vec<super::imports::ExtractedDependency>,
    /// Type-only static imports/re-exports, `import()` calls, and literal import types
    /// ([`super::imports::extract_dynamic_imports`]). Kept apart from
    /// [`Self::static_dependencies`]: both bring a file into the program, but only a runtime static
    /// import is an edge for cycle detection.
    pub dynamic_dependencies: Vec<super::imports::ExtractedDependency>,
    pub diagnostics: Vec<crate::NgDiagnostic>,
    pub source_file_validator_diagnostics: Vec<crate::NgDiagnostic>,
    /// Where ngtsc's `signalMetadataTransform` would add a `debugName` to a signal-creating
    /// call ([`super::signal_debug_name`]). Byte offsets.
    pub signal_debug_names: Vec<super::signal_debug_name::SignalDebugNameInsertion>,
    /// Whether the file belongs to `@angular/core` itself.
    pub is_core: bool,
    /// Root-scope runtime binding names for HMR ([`super::top_level_value_bindings`]); `None`
    /// unless analyzed with `enable_hmr`.
    pub top_level_value_bindings: Option<Vec<String>>,
    /// Names in the file a generated namespace import alias must avoid
    /// ([`super::imports::namespace_alias_conflicts`]); empty when `classes` is, as nothing then
    /// generates an import.
    pub namespace_alias_conflicts: Vec<String>,
}

/// Raw output of [`ClassVisitor`] before the file-level fields (`imports_end`, …) are attached.
struct ClassVisitorOutput {
    classes: Vec<ClassData>,
    registrations: Vec<RegistrationInfo>,
    di_facts: Vec<super::di_facts::ClassDiFacts>,
    signal_facts: Vec<super::signal_facts::ClassSignalFacts>,
    file_exports: FileExportInfo,
    diagnostics: Vec<crate::NgDiagnostic>,
}

/// The single-file syntactic pass over an already-parsed file: every decorated class, the
/// symbol/registration tables, re-exports, and the raw static/dynamic import specifiers.
///
/// This is deliberately a pure AST/semantic walk — it performs no module resolution and no
/// filesystem reads — so the caller can run it while holding the `ParsedFile` lock and release
/// that lock before any I/O. Component `templateUrl` and `styleUrl(s)` expressions are only
/// *recorded* (on `pending_template_url` / `pending_style_urls`); the caller must follow up with
/// [`super::load_syntax_resources`] to complete Stage 1, otherwise `template`, `template_url` and
/// `style_urls` stay unset.
#[allow(clippy::too_many_arguments)]
pub fn analyze_parsed<'a>(
    path: &Path,
    file_id: crate::query::FileId,
    source_text: &str,
    program: &oxc_ast::ast::Program<'a>,
    module_record: &oxc_syntax::module_record::ModuleRecord<'a>,
    semantic: &Semantic<'a>,
    converter: &Utf8ToUtf16,
    is_core: bool,
    compile_non_exported_classes: bool,
    enable_hmr: bool,
    implicit_standalone: bool,
) -> ParsedFileAnalysis {
    let import_map = super::imports::extract_import_map(module_record);
    let angular_imports = super::imports::extract_angular_imports(module_record, semantic, is_core);
    let local_exported_names = get_local_exported_names(module_record);
    let ng_field_directive_interfaces = collect_ng_field_directive_interfaces(program);
    let file_exports = extract_file_exports(module_record, program);

    let mut visitor = ClassVisitor::new(
        source_text,
        converter,
        semantic,
        path,
        file_id,
        &import_map,
        &angular_imports,
        &local_exported_names,
        &ng_field_directive_interfaces,
        file_exports,
        compile_non_exported_classes,
        enable_hmr,
        implicit_standalone,
    );
    visitor.process_classes();

    let imports_end = super::imports::find_imports_end(program, source_text);

    let output = visitor.into_results();
    let mut source_file_validator_diagnostics = Vec::new();
    for issue in super::initializer_api_usage::initializer_api_usage_issues(
        semantic,
        &angular_imports,
        source_text,
    ) {
        super::class_data::push_issue(
            &mut source_file_validator_diagnostics,
            path,
            converter,
            &issue,
        );
    }

    let import_declarations = super::imports::collect_import_declarations(
        program,
        semantic,
        source_text,
        &dependency_array_references(&output.classes),
    );
    let import_equals_declarations =
        super::imports::collect_import_equals_declarations(program, source_text);
    let type_only_exports = get_type_only_exports(module_record, semantic);
    let (static_dependencies, type_only_static_dependencies) =
        super::imports::extract_imports(module_record, program);
    let mut dynamic_dependencies = type_only_static_dependencies;
    dynamic_dependencies.extend(super::imports::extract_dynamic_imports(semantic));
    let signal_debug_names =
        super::signal_debug_name::collect_signal_debug_names(program, semantic, source_text);
    let top_level_value_bindings = enable_hmr.then(|| super::top_level_value_bindings(semantic));
    // The emitter generates namespace imports only for code it compiles from these classes, so a
    // file without any has no alias to keep clear.
    let namespace_alias_conflicts = if output.classes.is_empty() {
        Vec::new()
    } else {
        super::imports::namespace_alias_conflicts(semantic)
    };

    ParsedFileAnalysis {
        classes: output.classes,
        registrations: output.registrations,
        di_facts: output.di_facts,
        signal_facts: output.signal_facts,
        function_facts: super::transforms::collect_function_facts(program, semantic),
        file_exports: output.file_exports,
        imports_end,
        import_declarations,
        import_equals_declarations,
        type_only_exports,
        static_dependencies,
        dynamic_dependencies,
        diagnostics: output.diagnostics,
        source_file_validator_diagnostics,
        signal_debug_names,
        is_core,
        top_level_value_bindings,
        namespace_alias_conflicts,
    }
}

/// Every identifier occurrence a `@Component.imports` array in this file resolved to. The
/// decorator is stripped wholesale from the output, so those uses do not reach it and must not
/// count as eager references to an imported symbol.
fn dependency_array_references(
    classes: &[ClassData],
) -> HashSet<oxc_syntax::reference::ReferenceId> {
    classes
        .iter()
        .filter_map(|class| match &class.decorator {
            DecoratorData::Component(component) => {
                let by_block_refs = component
                    .parsed_deferred_imports_by_block
                    .iter()
                    .flat_map(|map| map.values().flatten());
                Some(
                    component
                        .parsed_imports
                        .iter()
                        .chain(component.parsed_deferred_imports.iter())
                        .chain(by_block_refs)
                        .filter(|import| import.in_decorator)
                        .map(|import| import.reference_id),
                )
            }
            _ => None,
        })
        .flatten()
        .collect()
}

/// Extract a file's re-export table (`export { x } from …`, `export * from …`) from its module
/// record.
fn extract_file_exports(module_record: &ModuleRecord<'_>, program: &Program<'_>) -> FileExportInfo {
    let mut named = Vec::new();
    let mut wildcards = Vec::new();
    let mut local_aliases = Vec::new();

    for entry in &module_record.indirect_export_entries {
        let Some(ref source) = entry.module_request else {
            continue;
        };
        let source_str = source.name.to_string();

        let exported_name = match &entry.export_name {
            ExportExportName::Name(ns) => ns.name.to_string(),
            ExportExportName::Default(_) => "default".to_string(),
            ExportExportName::Null => continue,
        };

        let local_name = match &entry.import_name {
            ExportImportName::Name(ns) => ns.name.to_string(),
            ExportImportName::All => "*".to_string(),
            _ => continue,
        };

        let binds_locally = module_record
            .import_entries
            .iter()
            .any(|import| import.local_name.name.as_str() == exported_name);

        named.push(ReexportInfo {
            exported_name,
            local_name,
            source: source_str,
            binds_locally,
            is_type: entry.is_type,
        });
    }

    for entry in &module_record.local_export_entries {
        let Some(local_name) = entry.local_name.name() else {
            continue;
        };
        let exported_name = match &entry.export_name {
            ExportExportName::Name(ns) => ns.name.to_string(),
            ExportExportName::Default(_) => "default".to_string(),
            ExportExportName::Null => continue,
        };
        local_aliases.push(LocalExportAlias {
            exported_name,
            local_name: local_name.to_string(),
            is_type: entry.is_type,
        });
    }

    for stmt in &program.body {
        let Statement::ExportDefaultDeclaration(decl) = stmt else {
            continue;
        };
        let ExportDefaultDeclarationKind::Identifier(ident) = &decl.declaration else {
            continue;
        };
        if !local_aliases.iter().any(|a| a.exported_name == "default") {
            local_aliases.push(LocalExportAlias {
                exported_name: "default".to_string(),
                local_name: ident.name.to_string(),
                is_type: false,
            });
        }
    }

    for entry in &module_record.star_export_entries {
        let Some(ref source) = entry.module_request else {
            continue;
        };
        wildcards.push(WildcardExport {
            source: source.name.to_string(),
            is_type: entry.is_type,
        });
    }

    FileExportInfo {
        named,
        wildcards,
        local_aliases,
    }
}

/// Applies NgModule schemas to the components it declares within the same file.
fn apply_ngmodule_schemas_local(
    classes: &mut [ClassData],
    mut registrations: Option<&mut [RegistrationInfo]>,
) {
    let mut module_schemas: Vec<(Option<ReferenceId>, String, Vec<String>)> = Vec::new();

    for class in classes.iter() {
        let Some(module) = class.as_ng_module() else {
            continue;
        };
        let Some(decls) = module.declarations.as_ref().and_then(|d| d.get_optional()) else {
            continue;
        };
        let Some(ref schemas) = module.schemas else {
            continue;
        };
        for decl in decls {
            module_schemas.push((decl.reference_id(), decl.name().to_string(), schemas.clone()));
        }
    }

    if module_schemas.is_empty() {
        return;
    }

    for class in classes.iter_mut() {
        let Some(name) = class.class_name.clone() else {
            continue;
        };
        let class_ref_id = class.reference_id;
        let Some(component) = class.as_component_mut() else {
            continue;
        };
        for (decl_ref_id, decl_name, schemas) in &module_schemas {
            let matches = decl_ref_id.map_or_else(|| &name == decl_name, |id| class_ref_id == id);
            if !matches {
                continue;
            }
            let mut combined = component.schemas.clone().unwrap_or_default();
            for schema in schemas {
                if !combined.contains(schema) {
                    combined.push(schema.clone());
                }
            }
            component.schemas = Some(combined);
        }
    }

    let Some(regs) = registrations.as_mut() else {
        return;
    };
    for reg in regs.iter_mut() {
        if reg.class_type != crate::ClassType::Component {
            continue;
        }
        for (decl_ref_id, decl_name, schemas) in &module_schemas {
            let matches =
                decl_ref_id.map_or_else(|| &reg.class_name == decl_name, |id| reg.reference_id == id);
            if !matches {
                continue;
            }
            let mut combined = reg.schemas.clone().unwrap_or_default();
            for schema in schemas {
                if !combined.contains(schema) {
                    combined.push(schema.clone());
                }
            }
            reg.schemas = Some(combined);
        }
    }
}

pub fn resolve_local_imports(
    classes: &mut [ClassData],
    source_text: &str,
    converter: &Utf8ToUtf16,
) {
    let mut symbol_registry = std::collections::HashMap::new();
    let mut name_registry = std::collections::HashMap::new();
    for class in classes.iter() {
        symbol_registry.insert(class.reference_id, class.clone());
        if let Some(ref name) = class.class_name {
            name_registry.insert(name.clone(), class.clone());
        }
    }

    let lookup_local = |file_id: crate::query::FileId, imp: &super::imports::ImportInfo| {
        match imp.target_symbol_id {
            Some(sym) => symbol_registry.get(&ReferenceId::new(file_id, sym)),
            None => name_registry.get(&imp.local_name),
        }
    };

    for class in classes.iter_mut() {
        let file_id = class.reference_id.file;
        let DecoratorData::Component(component) = &mut class.decorator else {
            continue;
        };
        let imports = component.parsed_imports.clone();
        let def_imports = component.parsed_deferred_imports.clone();
        if imports.is_empty() && def_imports.is_empty() {
            continue;
        }

        let mut resolved_declarations = component.resolved_declarations.clone().unwrap_or_default();
        let mut resolved_eager_count = 0;

        for imp in &imports {
            if imp.import_source.is_some() {
                continue;
            }
            let Some(local_class) = lookup_local(file_id, imp) else {
                continue;
            };

            if let Some(decl) = crate::types::analysis::DeclarationData::from_class_data(
                imp.local_name.clone(),
                local_class,
                imp.is_forward_ref,
                source_text,
                converter,
            ) {
                resolved_declarations.push(decl);
                resolved_eager_count += 1;
            }
        }

        if !imports.is_empty() && resolved_eager_count > 0 {
            let has_ngmodule = resolved_declarations
                .iter()
                .any(|decl| decl.declaration_type == crate::types::analysis::ClassType::NgModule);
            if resolved_eager_count == imports.len() && !has_ngmodule {
                component.raw_imports_span = None;
            }
        }

        if !def_imports.is_empty() {
            let mut resolved_def = Vec::new();
            let mut resolved_def_by_block: std::collections::HashMap<
                String,
                Vec<crate::types::analysis::DeclarationData>,
            > = std::collections::HashMap::new();

            let mut target_to_blocks: std::collections::HashMap<
                (Option<oxc_semantic::SymbolId>, String),
                Vec<String>,
            > = std::collections::HashMap::new();
            if let Some(ref by_block) = component.parsed_deferred_imports_by_block {
                for (block_name, block_imps) in by_block {
                    for imp in block_imps {
                        target_to_blocks
                            .entry((imp.target_symbol_id, imp.local_name.clone()))
                            .or_default()
                            .push(block_name.clone());
                    }
                }
            }

            for imp in &def_imports {
                if imp.import_source.is_some() {
                    continue;
                }
                let Some(local_class) = lookup_local(file_id, imp) else {
                    continue;
                };

                if let Some(mut decl) = crate::types::analysis::DeclarationData::from_class_data(
                    imp.local_name.clone(),
                    local_class,
                    imp.is_forward_ref,
                    source_text,
                    converter,
                ) {
                    decl.is_explicitly_deferred = true;
                    if let Some(blocks) =
                        target_to_blocks.get(&(imp.target_symbol_id, imp.local_name.clone()))
                    {
                        decl.deferred_blocks = Some(blocks.clone());
                        for b in blocks {
                            resolved_def_by_block
                                .entry(b.clone())
                                .or_default()
                                .push(decl.clone());
                        }
                    }
                    resolved_def.push(decl.clone());
                    resolved_declarations.push(decl);
                }
            }

            if !resolved_def.is_empty() {
                component.resolved_deferred_declarations = Some(resolved_def);
                if !resolved_def_by_block.is_empty() {
                    component.resolved_deferred_declarations_by_block = Some(resolved_def_by_block);
                }
            }
        }

        if !resolved_declarations.is_empty() {
            component.resolved_declarations = Some(resolved_declarations);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_utils::{create_test_fs, find_class, run_analyzer};
    use oxc_allocator::Allocator;
    use oxc_ast::ast::Statement;
    use oxc_parser::Parser;
    use oxc_span::SourceType;
    use std::collections::HashMap;

    fn get_exported_names(source: &str) -> std::collections::HashSet<String> {
        let allocator = Allocator::default();
        let source_type = SourceType::default().with_typescript(true);
        let ret = Parser::new(&allocator, source, source_type).parse();
        get_local_exported_names(&ret.module_record)
            .into_iter()
            .map(|s| s.to_string())
            .collect()
    }

    #[test]
    fn test_named_export_alias() {
        let source = "class A {}; export { A as B };";
        let names = get_exported_names(source);
        assert!(names.is_empty());
    }

    #[test]
    fn test_named_export_class() {
        let source = "export class MyComp {}";
        let names = get_exported_names(source);
        assert!(names.contains("MyComp"));
    }

    #[test]
    fn test_default_export_class() {
        let source = "export default class AppComponent {}";
        let names = get_exported_names(source);
        assert!(names.is_empty());
    }
    use oxc_semantic::SemanticBuilder;

    fn has_non_exported_generic_bounds<'a>(
        type_parameters: &Option<oxc_allocator::Box<oxc_ast::ast::TSTypeParameterDeclaration<'a>>>,
        semantic: &Semantic<'a>,
        local_exported_names: &HashSet<&str>,
        import_map: &HashMap<String, ImportedSymbol>,
    ) -> bool {
        extract_type_parameters(
            type_parameters,
            semantic,
            Some(import_map),
            Some(local_exported_names),
        )
        .is_some_and(|extracted| extracted.has_non_exported_bounds)
    }

    #[test]
    fn test_has_non_exported_generic_bounds_local_not_exported() {
        let source = "
            interface Local {}
            class Test<T extends Local> {}
        ";
        let allocator = Allocator::default();
        let source_type = SourceType::default().with_typescript(true);
        let ret = Parser::new(&allocator, source, source_type).parse();
        let semantic_ret = SemanticBuilder::new()
            .with_build_nodes(true)
            .build(&ret.program);
        let semantic = semantic_ret.semantic;
        let local_exported_names = get_local_exported_names(&ret.module_record);
        let import_map = crate::analyzer::imports::extract_import_map(&ret.module_record);

        let mut found = false;
        for stmt in &ret.program.body {
            if let Statement::ClassDeclaration(class_decl) = stmt {
                if class_decl.id.as_ref().is_some_and(|id| id.name == "Test") {
                    let result = has_non_exported_generic_bounds(
                        &class_decl.type_parameters,
                        &semantic,
                        &local_exported_names,
                        &import_map,
                    );
                    assert!(result, "Expected true for non-exported generic bound");
                    found = true;
                    break;
                }
            }
        }
        assert!(found, "Class Test not found");
    }

    #[test]
    fn test_has_non_exported_generic_bounds_local_exported() {
        let source = "
            interface Local {}
            export { Local };
            class Test<T extends Local> {}
        ";
        let allocator = Allocator::default();
        let source_type = SourceType::default().with_typescript(true);
        let ret = Parser::new(&allocator, source, source_type).parse();
        let semantic_ret = SemanticBuilder::new()
            .with_build_nodes(true)
            .build(&ret.program);
        let semantic = semantic_ret.semantic;
        let local_exported_names = get_local_exported_names(&ret.module_record);
        let import_map = crate::analyzer::imports::extract_import_map(&ret.module_record);

        let mut found = false;
        for stmt in &ret.program.body {
            if let Statement::ClassDeclaration(class_decl) = stmt {
                if class_decl.id.as_ref().is_some_and(|id| id.name == "Test") {
                    let result = has_non_exported_generic_bounds(
                        &class_decl.type_parameters,
                        &semantic,
                        &local_exported_names,
                        &import_map,
                    );
                    assert!(!result, "Expected false for exported generic bound");
                    found = true;
                    break;
                }
            }
        }
        assert!(found, "Class Test not found");
    }

    #[test]
    fn test_has_non_exported_generic_bounds_imported() {
        let source = "
            import { Imported } from './somewhere';
            class Test<T extends Imported> {}
        ";
        let allocator = Allocator::default();
        let source_type = SourceType::default().with_typescript(true);
        let ret = Parser::new(&allocator, source, source_type).parse();
        let semantic_ret = SemanticBuilder::new()
            .with_build_nodes(true)
            .build(&ret.program);
        let semantic = semantic_ret.semantic;
        let local_exported_names = get_local_exported_names(&ret.module_record);
        let import_map = crate::analyzer::imports::extract_import_map(&ret.module_record);

        let mut found = false;
        for stmt in &ret.program.body {
            if let Statement::ClassDeclaration(class_decl) = stmt {
                if class_decl.id.as_ref().is_some_and(|id| id.name == "Test") {
                    let result = has_non_exported_generic_bounds(
                        &class_decl.type_parameters,
                        &semantic,
                        &local_exported_names,
                        &import_map,
                    );
                    assert!(!result, "Expected false for imported generic bound");
                    found = true;
                    break;
                }
            }
        }
        assert!(found, "Class Test not found");
    }

    #[test]
    fn test_has_non_exported_generic_bounds_nested_arguments() {
        let source = "
            export interface Outer<T> {}
            interface Local {}
            class Test<T extends Outer<Local>> {}
        ";
        let allocator = Allocator::default();
        let source_type = SourceType::default().with_typescript(true);
        let ret = Parser::new(&allocator, source, source_type).parse();
        let semantic_ret = SemanticBuilder::new()
            .with_build_nodes(true)
            .build(&ret.program);
        let semantic = semantic_ret.semantic;
        let local_exported_names = get_local_exported_names(&ret.module_record);
        let import_map = crate::analyzer::imports::extract_import_map(&ret.module_record);

        let mut found = false;
        for stmt in &ret.program.body {
            if let Statement::ClassDeclaration(class_decl) = stmt {
                if class_decl.id.as_ref().is_some_and(|id| id.name == "Test") {
                    let result = has_non_exported_generic_bounds(
                        &class_decl.type_parameters,
                        &semantic,
                        &local_exported_names,
                        &import_map,
                    );
                    assert!(
                        result,
                        "Expected true for nested non-exported generic bound"
                    );
                    found = true;
                    break;
                }
            }
        }
        assert!(found, "Class Test not found");
    }

    #[test]
    fn test_has_non_exported_generic_bounds_array_type() {
        let source = "
            interface Local {}
            class Test<T extends Local[]> {}
        ";
        let allocator = Allocator::default();
        let source_type = SourceType::default().with_typescript(true);
        let ret = Parser::new(&allocator, source, source_type).parse();
        let semantic_ret = SemanticBuilder::new()
            .with_build_nodes(true)
            .build(&ret.program);
        let semantic = semantic_ret.semantic;
        let local_exported_names = get_local_exported_names(&ret.module_record);
        let import_map = crate::analyzer::imports::extract_import_map(&ret.module_record);

        let mut found = false;
        for stmt in &ret.program.body {
            if let Statement::ClassDeclaration(class_decl) = stmt {
                if class_decl.id.as_ref().is_some_and(|id| id.name == "Test") {
                    let result = has_non_exported_generic_bounds(
                        &class_decl.type_parameters,
                        &semantic,
                        &local_exported_names,
                        &import_map,
                    );
                    assert!(result, "Expected true for non-exported array generic bound");
                    found = true;
                    break;
                }
            }
        }
        assert!(found, "Class Test not found");
    }

    #[test]
    fn test_has_non_exported_generic_bounds_union_type() {
        let source = "
            interface Local {}
            class Test<T extends string | Local> {}
        ";
        let allocator = Allocator::default();
        let source_type = SourceType::default().with_typescript(true);
        let ret = Parser::new(&allocator, source, source_type).parse();
        let semantic_ret = SemanticBuilder::new()
            .with_build_nodes(true)
            .build(&ret.program);
        let semantic = semantic_ret.semantic;
        let local_exported_names = get_local_exported_names(&ret.module_record);
        let import_map = crate::analyzer::imports::extract_import_map(&ret.module_record);

        let mut found = false;
        for stmt in &ret.program.body {
            if let Statement::ClassDeclaration(class_decl) = stmt {
                if class_decl.id.as_ref().is_some_and(|id| id.name == "Test") {
                    let result = has_non_exported_generic_bounds(
                        &class_decl.type_parameters,
                        &semantic,
                        &local_exported_names,
                        &import_map,
                    );
                    assert!(result, "Expected true for non-exported union generic bound");
                    found = true;
                    break;
                }
            }
        }
        assert!(found, "Class Test not found");
    }

    #[test]
    fn test_has_non_exported_generic_bounds_default_value() {
        let source = "
            interface Local {}
            class Test<T = Local> {}
        ";
        let allocator = Allocator::default();
        let source_type = SourceType::default().with_typescript(true);
        let ret = Parser::new(&allocator, source, source_type).parse();
        let semantic_ret = SemanticBuilder::new()
            .with_build_nodes(true)
            .build(&ret.program);
        let semantic = semantic_ret.semantic;
        let local_exported_names = get_local_exported_names(&ret.module_record);
        let import_map = crate::analyzer::imports::extract_import_map(&ret.module_record);

        let mut found = false;
        for stmt in &ret.program.body {
            if let Statement::ClassDeclaration(class_decl) = stmt {
                if class_decl.id.as_ref().is_some_and(|id| id.name == "Test") {
                    let result = has_non_exported_generic_bounds(
                        &class_decl.type_parameters,
                        &semantic,
                        &local_exported_names,
                        &import_map,
                    );
                    assert!(
                        result,
                        "Expected true for non-exported default generic parameter"
                    );
                    found = true;
                    break;
                }
            }
        }
        assert!(found, "Class Test not found");
    }

    #[test]
    fn test_has_non_exported_generic_bounds_type_literal() {
        let source = "
            interface Local {}
            class Test<T extends { key: Local }> {}
        ";
        let allocator = Allocator::default();
        let source_type = SourceType::default().with_typescript(true);
        let ret = Parser::new(&allocator, source, source_type).parse();
        let semantic_ret = SemanticBuilder::new()
            .with_build_nodes(true)
            .build(&ret.program);
        let semantic = semantic_ret.semantic;
        let local_exported_names = get_local_exported_names(&ret.module_record);
        let import_map = crate::analyzer::imports::extract_import_map(&ret.module_record);

        let mut found = false;
        for stmt in &ret.program.body {
            if let Statement::ClassDeclaration(class_decl) = stmt {
                if class_decl.id.as_ref().is_some_and(|id| id.name == "Test") {
                    let result = has_non_exported_generic_bounds(
                        &class_decl.type_parameters,
                        &semantic,
                        &local_exported_names,
                        &import_map,
                    );
                    assert!(
                        result,
                        "Expected true for unexported type inside Type Literal constraint"
                    );
                    found = true;
                    break;
                }
            }
        }
        assert!(found, "Class Test not found");
    }

    #[test]
    fn test_has_non_exported_used_declaration_true() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Component } from '@angular/core';

@Component({
    selector: 'local-dir',
    template: '',
})
class LocalDir {} // NOT exported

@Component({
    selector: 'app-comp',
    template: '<local-dir></local-dir>',
    imports: [LocalDir],
})
export class AppComp {}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(results.len(), 1);
        let local_dir = find_class(&results, "LocalDir").expect("LocalDir should exist");
        assert!(
            !local_dir.is_exported,
            "Expected LocalDir is_exported to be false"
        );
        let app_comp = find_class(&results, "AppComp").expect("AppComp should exist");
        assert!(
            app_comp.is_exported,
            "Expected AppComp is_exported to be true"
        );
    }

    #[test]
    fn test_has_non_exported_used_declaration_false() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Component } from '@angular/core';

@Component({
    selector: 'local-dir',
    template: '',
})
export class LocalDir {} // IS exported

@Component({
    selector: 'app-comp',
    template: '<local-dir></local-dir>',
    imports: [LocalDir],
})
export class AppComp {}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(results.len(), 1);
        let local_dir = find_class(&results, "LocalDir").expect("LocalDir should exist");
        assert!(
            local_dir.is_exported,
            "Expected LocalDir is_exported to be true"
        );
        let class = find_class(&results, "AppComp").expect("AppComp should exist");
        assert!(class.is_exported, "Expected AppComp is_exported to be true");
    }

    #[test]
    fn test_default_export_is_not_exported() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Component } from '@angular/core';

@Component({
    selector: 'app-comp',
    template: '',
})
export default class AppComp {}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(results.len(), 1);
        let class = find_class(&results, "AppComp").expect("AppComp should exist");
        assert!(
            !class.is_exported,
            "Expected is_exported to be false for default export"
        );
    }

    #[test]
    fn test_aliased_export_is_not_exported() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Component } from '@angular/core';

@Component({
    selector: 'app-comp',
    template: '',
    
})
class AppComp {}

export { AppComp as AliasedComp };
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(results.len(), 1);
        let class = find_class(&results, "AppComp").expect("AppComp should exist");
        assert!(
            !class.is_exported,
            "Expected is_exported to be false for aliased export"
        );
    }

    #[test]
    fn test_has_non_exported_generic_bounds_type_query() {
        let source = "
            const localVal = { foo: 'bar' };
            class Test<T extends typeof localVal> {}
        ";
        let allocator = Allocator::default();
        let source_type = SourceType::default().with_typescript(true);
        let ret = Parser::new(&allocator, source, source_type).parse();
        let semantic_ret = SemanticBuilder::new()
            .with_build_nodes(true)
            .build(&ret.program);
        let semantic = semantic_ret.semantic;
        let local_exported_names = get_local_exported_names(&ret.module_record);
        let import_map = crate::analyzer::imports::extract_import_map(&ret.module_record);

        let mut found = false;
        for stmt in &ret.program.body {
            if let Statement::ClassDeclaration(class_decl) = stmt {
                if class_decl.id.as_ref().is_some_and(|id| id.name == "Test") {
                    let result = has_non_exported_generic_bounds(
                        &class_decl.type_parameters,
                        &semantic,
                        &local_exported_names,
                        &import_map,
                    );
                    assert!(result, "Expected true for unexported typeof query");
                    found = true;
                    break;
                }
            }
        }
        assert!(found, "Class Test not found");
    }

    #[test]
    fn test_has_non_exported_generic_bounds_self_reference() {
        let source = "
            class Test<T, U extends T> {}
        ";
        let allocator = Allocator::default();
        let source_type = SourceType::default().with_typescript(true);
        let ret = Parser::new(&allocator, source, source_type).parse();
        let semantic_ret = SemanticBuilder::new()
            .with_build_nodes(true)
            .build(&ret.program);
        let semantic = semantic_ret.semantic;
        let local_exported_names = get_local_exported_names(&ret.module_record);
        let import_map = crate::analyzer::imports::extract_import_map(&ret.module_record);

        let mut found = false;
        for stmt in &ret.program.body {
            if let Statement::ClassDeclaration(class_decl) = stmt {
                if class_decl.id.as_ref().is_some_and(|id| id.name == "Test") {
                    let result = has_non_exported_generic_bounds(
                        &class_decl.type_parameters,
                        &semantic,
                        &local_exported_names,
                        &import_map,
                    );
                    assert!(
                        !result,
                        "Expected false for self-referencing generic bounds"
                    );
                    found = true;
                    break;
                }
            }
        }
        assert!(found, "Class Test not found");
    }

    #[test]
    fn test_directive_is_not_exported() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Directive } from '@angular/core';

@Directive({
    selector: '[local-dir]',
})
class LocalDir {} // NOT exported
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(results.len(), 1);
        let class = find_class(&results, "LocalDir").expect("LocalDir should exist");
        assert!(
            !class.is_exported,
            "Expected is_exported to be false for non-exported directive"
        );
    }

    #[test]
    fn test_pipe_is_not_exported() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Pipe } from '@angular/core';

@Pipe({
    name: 'local-pipe',
})
class LocalPipe {} // NOT exported
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(results.len(), 1);
        let class = find_class(&results, "LocalPipe").expect("LocalPipe should exist");
        assert!(
            !class.is_exported,
            "Expected is_exported to be false for non-exported pipe"
        );
    }

    #[test]
    fn test_reexports_extraction_optimized() {
        let source = r#"
export { foo } from 'bar';
export { default as baz } from 'qux';
export * as ns from 'star-source';
export * from 'wildcard-source';
"#;
        let fs = create_test_fs(&[("/test/file.ts", source)]);
        let resolver = std::sync::Arc::new(crate::utils::create_resolver_with_fs(
            Some(std::path::Path::new("/test/tsconfig.json")),
            fs.clone(),
            false,
            None,
        ));
        let engine = crate::query::QueryEngine::new_default(
            fs,
            resolver,
            std::sync::Arc::new(crate::resource_registry::ResourceRegistry::default()),
            std::sync::Arc::new(std::sync::RwLock::new(Vec::new())),
        );
        let file_id = engine.intern_path("/test/file.ts");
        let result = futures::executor::block_on(
            crate::query::QueryContext::new(engine).analyze_file_syntax(file_id),
        );

        let file_exports = &result.file_exports;

        // Verify named re-exports
        assert_eq!(file_exports.named.len(), 3);

        let foo_exp = file_exports
            .named
            .iter()
            .find(|e| e.exported_name == "foo")
            .unwrap();
        assert_eq!(foo_exp.local_name, "foo");
        assert_eq!(foo_exp.source, "bar");

        let baz_exp = file_exports
            .named
            .iter()
            .find(|e| e.exported_name == "baz")
            .unwrap();
        assert_eq!(baz_exp.local_name, "default");
        assert_eq!(baz_exp.source, "qux");

        let ns_exp = file_exports
            .named
            .iter()
            .find(|e| e.exported_name == "ns")
            .unwrap();
        assert_eq!(ns_exp.local_name, "*");
        assert_eq!(ns_exp.source, "star-source");

        // Verify wildcard re-exports
        assert_eq!(file_exports.wildcards.len(), 1);
        assert_eq!(file_exports.wildcards[0].source, "wildcard-source");
    }

    #[test]
    fn test_aliased_angular_decorators() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import {
    Service as AngularService,
    Injectable as AngularInjectable,
    Directive as AngularDirective,
    Pipe as AngularPipe,
    NgModule as AngularNgModule,
    Component as AngularComponent,
} from '@angular/core';

@AngularService()
export class MyService {}

@AngularInjectable()
export class MyInjectable {}

@AngularDirective({ selector: '[my-dir]', standalone: true })
export class MyDirective {}

@AngularPipe({ name: 'my-pipe', standalone: true })
export class MyPipe {}

@AngularNgModule({})
export class MyNgModule {}

@AngularComponent({ selector: 'my-comp', template: '<div></div>', standalone: true })
export class MyComponent {}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(results.len(), 1);

        let service = find_class(&results, "MyService").expect("MyService should exist");
        assert_eq!(
            service.service.as_ref().unwrap().decorator_name.as_deref(),
            Some("AngularService")
        );

        let injectable = find_class(&results, "MyInjectable").expect("MyInjectable should exist");
        assert_eq!(
            injectable
                .injectable
                .as_ref()
                .unwrap()
                .decorator_name
                .as_deref(),
            Some("AngularInjectable")
        );

        let directive = find_class(&results, "MyDirective").expect("MyDirective should exist");
        assert_eq!(
            directive
                .directive
                .as_ref()
                .unwrap()
                .decorator_name
                .as_deref(),
            Some("AngularDirective")
        );

        let pipe = find_class(&results, "MyPipe").expect("MyPipe should exist");
        assert_eq!(
            pipe.pipe.as_ref().unwrap().decorator_name.as_deref(),
            Some("AngularPipe")
        );

        let ng_module = find_class(&results, "MyNgModule").expect("MyNgModule should exist");
        assert_eq!(
            ng_module
                .ng_module
                .as_ref()
                .unwrap()
                .decorator_name
                .as_deref(),
            Some("AngularNgModule")
        );

        let component = find_class(&results, "MyComponent").expect("MyComponent should exist");
        assert_eq!(
            component
                .component
                .as_ref()
                .unwrap()
                .decorator_name
                .as_deref(),
            Some("AngularComponent")
        );
    }

    #[test]
    fn test_aliased_decorator_collision_does_not_misclassify() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Directive as Component } from '@angular/core';

@Component({ selector: '[my-dir]', standalone: true })
export class MyDirective {}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(results.len(), 1);

        let directive_class =
            find_class(&results, "MyDirective").expect("MyDirective should exist");
        assert!(
            directive_class.directive.is_some(),
            "Should be classified as a directive"
        );
        assert!(
            directive_class.component.is_none(),
            "Should NOT be classified as a component"
        );
        assert_eq!(
            directive_class
                .directive
                .as_ref()
                .unwrap()
                .decorator_name
                .as_deref(),
            Some("Component")
        );
    }

    #[test]
    fn test_aliased_duplicate_component_decorator_collides() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Component, Component as Comp } from '@angular/core';

@Component({ selector: 'first', template: '', standalone: true })
@Comp({ selector: 'second', template: '', standalone: true })
export class DuplicateComp {}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert!(
            find_class(&results, "DuplicateComp").is_none(),
            "Class with duplicate @Component decorators should be dropped with a collision error"
        );
    }

    #[test]
    fn test_namespaced_decorators() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import * as core from '@angular/core';

@core.Injectable
export class MyInjectable {}

@core.Service
export class MyService {}

@core.Component({ selector: 'my-comp', template: '<div></div>', standalone: true })
export class MyComponent {}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(results.len(), 1);

        let injectable = find_class(&results, "MyInjectable").expect("MyInjectable should exist");
        assert_eq!(
            injectable
                .injectable
                .as_ref()
                .unwrap()
                .decorator_name
                .as_deref(),
            Some("core.Injectable")
        );

        let service = find_class(&results, "MyService").expect("MyService should exist");
        assert_eq!(
            service.service.as_ref().unwrap().decorator_name.as_deref(),
            Some("core.Service")
        );

        let component = find_class(&results, "MyComponent").expect("MyComponent should exist");
        assert_eq!(
            component
                .component
                .as_ref()
                .unwrap()
                .decorator_name
                .as_deref(),
            Some("core.Component")
        );
    }

    #[test]
    fn test_foreign_decorator_with_angular_name_ignored() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Component } from 'not-angular';

@Component({ selector: 'fake-comp' })
export class FakeComponent {}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(results.len(), 1);
        assert!(find_class(&results, "FakeComponent").is_none());
    }

    #[test]
    fn test_aliased_member_and_host_decorators() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import {
    Component as NgComp,
    Input as NgInput,
    Output as NgOutput,
    HostBinding as NgHostBinding,
    HostListener as NgHostListener,
    Inject as NgInject,
} from '@angular/core';

@NgComp({
    selector: 'my-comp',
    template: '<div></div>',
    inputs: ['declaredInput'],
})
export class MyComponent {
    @NgInput() boundInput: string = '';
    @NgOutput() boundOutput: any;
    @NgHostBinding('class.active') isActive = true;
    @NgHostListener('click', ['$event']) onClick(e: any) {}

    constructor(@NgInject('TOKEN') public myToken: string) {}
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(results.len(), 1);

        let component = find_class(&results, "MyComponent").expect("MyComponent should exist");

        let input_names: Vec<&str> = component.inputs.iter().map(|i| i.name.as_str()).collect();
        assert!(
            input_names.contains(&"boundInput"),
            "Missing boundInput: {:?}",
            input_names
        );
        assert!(
            input_names.contains(&"declaredInput"),
            "Missing declaredInput: {:?}",
            input_names
        );

        let output_names: Vec<&str> = component.outputs.iter().map(|o| o.name.as_str()).collect();
        assert!(
            output_names.contains(&"boundOutput"),
            "Missing boundOutput: {:?}",
            output_names
        );

        assert_eq!(component.host_bindings.len(), 1);
        assert_eq!(
            component.host_bindings[0].member_name.text.as_deref(),
            Some("isActive")
        );

        assert_eq!(component.host_listeners.len(), 1);
        assert_eq!(
            component.host_listeners[0]
                .event_name
                .as_ref()
                .unwrap()
                .text
                .as_deref(),
            Some("click")
        );

        let params = component.constructor_params.as_ref().unwrap();
        assert_eq!(params.len(), 1);
        assert!(
            params[0].is_type_only,
            "Expected is_type_only to be true for @NgInject"
        );
        assert_eq!(params[0].decorators[0].name, "NgInject");

        let member_dec_names: Vec<(&str, &str)> = component
            .member_decorators
            .as_ref()
            .unwrap()
            .iter()
            .flat_map(|m| {
                m.decorators
                    .iter()
                    .map(move |d| (m.property_name.as_str(), d.name.as_str()))
            })
            .collect();
        assert!(member_dec_names.contains(&("boundInput", "NgInput")));
        assert!(member_dec_names.contains(&("boundOutput", "NgOutput")));
        assert!(member_dec_names.contains(&("isActive", "NgHostBinding")));
        assert!(member_dec_names.contains(&("onClick", "NgHostListener")));
    }

    #[test]
    fn test_namespaced_member_and_host_decorators() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import * as core from '@angular/core';

@core.Component({
    selector: 'my-comp',
    template: '<div></div>',
})
export class MyComponent {
    @core.Input() boundInput: string = '';
    @core.Output() boundOutput: any;
    @core.HostBinding('class.active') isActive = true;
    @core.HostListener('click', ['$event']) onClick(e: any) {}

    constructor(@core.Inject('TOKEN') public myToken: string) {}
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(results.len(), 1);

        let component = find_class(&results, "MyComponent").expect("MyComponent should exist");

        assert!(component.inputs.iter().any(|i| i.name == "boundInput"));
        assert!(component.outputs.iter().any(|o| o.name == "boundOutput"));
        assert_eq!(component.host_bindings.len(), 1);
        assert_eq!(component.host_listeners.len(), 1);

        let params = component.constructor_params.as_ref().unwrap();
        assert_eq!(params.len(), 1);
        assert!(params[0].is_type_only);
        assert_eq!(params[0].decorators[0].name, "core.Inject");

        let member_dec_names: Vec<(&str, &str)> = component
            .member_decorators
            .as_ref()
            .unwrap()
            .iter()
            .flat_map(|m| {
                m.decorators
                    .iter()
                    .map(move |d| (m.property_name.as_str(), d.name.as_str()))
            })
            .collect();
        assert!(member_dec_names.contains(&("boundInput", "core.Input")));
        assert!(member_dec_names.contains(&("boundOutput", "core.Output")));
        assert!(member_dec_names.contains(&("isActive", "core.HostBinding")));
        assert!(member_dec_names.contains(&("onClick", "core.HostListener")));
    }

    #[test]
    fn test_foreign_member_decorators_ignored() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Component } from '@angular/core';
import { Input, Output, HostBinding, HostListener, Inject } from 'not-angular';

@Component({
    selector: 'my-comp',
    template: '<div></div>',
})
export class MyComponent {
    @Input() fakeInput: string = '';
    @Output() fakeOutput: any;
    @HostBinding('class.active') fakeActive = true;
    @HostListener('click') fakeClick() {}

    constructor(@Inject('TOKEN') public myToken: string) {}
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(results.len(), 1);

        let component = find_class(&results, "MyComponent").expect("MyComponent should exist");

        assert!(!component.inputs.iter().any(|i| i.name == "fakeInput"));
        assert!(!component.outputs.iter().any(|o| o.name == "fakeOutput"));
        assert_eq!(component.host_bindings.len(), 0);
        assert_eq!(component.host_listeners.len(), 0);

        let params = component.constructor_params.as_ref().unwrap();
        assert_eq!(params.len(), 1);
        assert!(!params[0].is_type_only);
    }

    /// ngtsc classifies a decorator purely by where it was imported from
    /// (`decorator.import.from === '@angular/core'`) and never by bare identifier text, so a
    /// locally declared function that merely shares a name with an Angular decorator must not be
    /// picked up. Guards against being more permissive than ngtsc.
    #[test]
    fn test_locally_declared_decorator_with_angular_name_ignored() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
function Component(cfg: any): any { return () => {}; }
function Input(): any { return () => {}; }

@Component({ selector: 'fake-comp', template: '' })
export class FakeComponent {
    @Input() foo: string = '';
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert!(
            find_class(&results, "FakeComponent").is_none(),
            "a locally declared @Component must not be treated as Angular's"
        );
    }

    /// ngtsc derives the `type:` of a constructor parameter in `ɵsetClassMetadata` from the
    /// parameter's type value reference alone; `@Attribute` supplies a DI token but does not
    /// suppress the type the way `@Inject` does in this analyzer.
    #[test]
    fn test_attribute_decorator_preserves_parameter_type() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Directive, Attribute, ElementRef } from '@angular/core';

@Directive({ selector: '[d]', standalone: true })
export class D {
    constructor(@Attribute('attr') public el: ElementRef) {}
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        let d = find_class(&results, "D").expect("D should exist");
        let params = d.constructor_params.as_ref().unwrap();
        assert_eq!(params[0].type_name.as_deref(), Some("ElementRef"));
        assert!(
            !params[0].is_type_only,
            "@Attribute must not mark the parameter type-only"
        );
    }

    /// A namespaced decorator used without parentheses (`@core.HostBinding`) binds to the property
    /// name, the same as the unqualified `@HostBinding` form.
    #[test]
    fn test_namespaced_host_binding_without_parens() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import * as core from '@angular/core';

@core.Directive({ selector: '[d]', standalone: true })
export class D {
    @core.HostBinding role = 'button';
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        let d = find_class(&results, "D").expect("D should exist");
        assert_eq!(d.host_bindings.len(), 1);
        assert_eq!(d.host_bindings[0].member_name.text.as_deref(), Some("role"));
        assert!(d.host_bindings[0].arguments.is_empty());
    }

    /// A decorator wrapped in parentheses is not a `DecoratorIdentifier` for ngtsc
    /// (`isDecoratorIdentifier` accepts only an identifier or a single-level `a.b`), so it is
    /// ignored outright. It must never be mistaken for the no-argument `@HostBinding` form, which
    /// would silently drop the argument and bind to the property name instead.
    #[test]
    fn test_parenthesized_host_binding_is_ignored() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Directive, HostBinding } from '@angular/core';

@Directive({ selector: '[d]', standalone: true })
export class D {
    @(HostBinding('class.active')) isActive = true;
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        let d = find_class(&results, "D").expect("D should exist");
        assert!(
            d.host_bindings.is_empty(),
            "expected the wrapped decorator to be ignored, got {:?}",
            d.host_bindings
        );
    }

    /// ngtsc's `getDep` only accepts a bare identifier or `new Ident(...)` for the DI qualifiers in
    /// `@Injectable({deps})`; a namespaced `core.Optional` fails its `ts.isIdentifier` check and is
    /// therefore treated as an ordinary token rather than an `optional` flag.
    #[test]
    fn test_namespaced_qualifier_in_deps_is_a_token_not_a_flag() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import * as core from '@angular/core';

export class Dep {}

@core.Injectable({ useFactory: () => null, deps: [[core.Optional, Dep]] })
export class MyService {}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        let svc = find_class(&results, "MyService").expect("MyService should exist");
        let deps = svc.injectable.as_ref().unwrap().deps.as_ref().unwrap();
        assert_eq!(deps.len(), 1);
        assert!(
            !deps[0].optional,
            "namespaced core.Optional is a token for ngtsc, not an optional qualifier"
        );
    }

    /// The unqualified `new Optional()` form, by contrast, *is* recognised, including through an
    /// aliased import.
    #[test]
    fn test_aliased_qualifier_in_deps_is_recognized() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Injectable, Optional as NgOptional } from '@angular/core';

export class Dep {}

@Injectable({ useFactory: () => null, deps: [[new NgOptional(), Dep]] })
export class MyService {}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        let svc = find_class(&results, "MyService").expect("MyService should exist");
        let deps = svc.injectable.as_ref().unwrap().deps.as_ref().unwrap();
        assert_eq!(deps.len(), 1);
        assert!(
            deps[0].optional,
            "aliased new NgOptional() must be honoured"
        );
    }

    /// ngtsc's `isAngularDecorator(decorator, isCore)` for `ɵsetClassMetadata` is name-agnostic:
    /// anything imported from `@angular/core` is emitted with its arguments, even decorators this
    /// analyzer has no dedicated symbol for.
    #[test]
    fn test_unknown_core_decorator_still_counts_as_angular() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Component, SomeFutureDecorator } from '@angular/core';
import { Whatever } from 'not-angular';

@Component({ selector: 'my-comp', template: '', standalone: true })
export class MyComponent {
    @SomeFutureDecorator('x') a: string = '';
    @Whatever('y') b: string = '';
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        let c = find_class(&results, "MyComponent").expect("MyComponent should exist");
        let members = c.member_decorators.as_ref().unwrap();
        let by_name = |prop: &str| {
            members
                .iter()
                .find(|m| m.property_name == prop)
                .unwrap_or_else(|| panic!("missing member {prop}"))
        };
        assert!(
            by_name("a").decorators[0].is_angular,
            "a decorator imported from @angular/core is Angular's regardless of its name"
        );
        assert!(
            !by_name("b").decorators[0].is_angular,
            "a decorator from another package is not"
        );
    }

    #[test]
    fn test_decorator_args_reference_later_declarations() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Component, ContentChild, Directive, Inject, Injectable, forwardRef } from '@angular/core';

@Directive()
export class Earlier {}

@Component({ template: '<ng-content/>' })
export class MemberRefsLater {
    @ContentChild(Later) set later(value: Later) {}
}

@Directive({ providers: [Later] })
export class ClassRefsLater {}

@Component({ template: '', providers: [forwardRef(() => Later)] })
export class ForwardRef {}

@Directive({ providers: [Earlier, hoisted] })
export class RefsEarlierAndVar {
    @ContentChild(Earlier) earlier!: Earlier;
}

@Injectable()
export class CtorParamRefsLater {
    constructor(@Inject(Later) later: Later) {}
}

@Directive()
export class Later {}

@Directive()
export class GenericRefsLater {
    @ContentChild(GenericLater<string>) generic!: GenericLater<string>;
}

@Directive()
export class GenericLater<T> {}

@Directive({ providers: [{ provide: Earlier, useValue: window.LATER_WINDOW_PROP }] })
export class RefsLaterWindowProp {}

declare global {
    interface Window {
        EARLIER_WINDOW_PROP: string;
    }
}

@Directive({ providers: [{ provide: Earlier, useValue: window.EARLIER_WINDOW_PROP }] })
export class RefsEarlierWindowProp {}

declare global {
    interface Window {
        LATER_WINDOW_PROP: string;
    }
}

var hoisted = 1;
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        let class = |name: &str| {
            find_class(&results, name).unwrap_or_else(|| panic!("missing class {name}"))
        };
        let count = |name: &str| class(name).later_declaration_references.len();
        assert_eq!(
            count("MemberRefsLater"),
            1,
            "member decorator references a later class"
        );
        assert_eq!(
            count("ClassRefsLater"),
            1,
            "class decorator references a later class"
        );
        assert_eq!(count("ForwardRef"), 0, "forwardRef defers the reference");
        assert_eq!(
            count("RefsEarlierAndVar"),
            0,
            "earlier classes and hoisted vars are initialized"
        );
        assert_eq!(
            count("CtorParamRefsLater"),
            0,
            "ctor param decorators are wrapped in an arrow function"
        );
        assert_eq!(
            count("RefsLaterWindowProp"),
            1,
            "static member expression references a property declared after the class"
        );
        assert_eq!(
            count("RefsEarlierWindowProp"),
            0,
            "static member expression references a property declared before the class"
        );

        // When type arguments are stripped the args are pre-rendered, so the guard is inserted here.
        let generic = class("GenericRefsLater");
        assert_eq!(generic.later_declaration_references.len(), 1);
        assert_eq!(
            generic.member_decorators.as_ref().unwrap()[0].decorators[0]
                .args_string
                .as_deref(),
            Some("// @ts-ignore\nGenericLater")
        );
    }

    const HMR_TSCONFIG: &str = r#"{"compilerOptions": {}, "angularCompilerOptions": {"_enableHmr": true}, "files": ["app.ts"]}"#;

    const HMR_APP_SOURCE: &str = r#"
import { Component, Directive, Inject, Input, forwardRef, viewChild } from '@angular/core';
import { TOKEN, factory } from './tokens';
import type { OnlyAType } from './tokens';
import * as ns from './tokens';

export interface Shape {}
export type Alias = string;
const LOCAL = 'local';
function helper() {}
export const enum LocalConst { A = 1, B = 'b' }
export enum LocalEnum { A }
declare const GLOBAL_LIKE: number;

@Directive({ selector: '[dep]' })
export class Dep {}

@Component({
    selector: 'app',
    template: '',
    imports: [Dep],
    providers: [
        { provide: TOKEN, useFactory: (Dep: unknown) => factory(Dep, LOCAL, helper) },
        { provide: 'const', useValue: LocalConst.A },
        { provide: 'enum', useValue: LocalEnum.A },
        { provide: 'ns', useValue: ns.TOKEN },
        { provide: 'global', useValue: GLOBAL_LIKE },
        { provide: 'forward', useExisting: forwardRef(() => Dep) },
    ],
    host: { '[attr.shape]': 'shape' },
})
export class AppComponent {
    @Input({ transform: (v: Alias) => helper() }) value: Shape | OnlyAType | undefined;
    query = viewChild('ref', { read: Dep<unknown> });
    constructor(@Inject(TOKEN) token: unknown) {}
}
"#;

    const HMR_TOKENS_SOURCE: &str = r#"
export const TOKEN = 'token';
export function factory(...args: unknown[]) {}
export const enum RemoteConst { X = 2, Y = 'y' }
export enum RemoteEnum { X }
export const enum Opaque { Z = Math.random() }
export const EMPTY = {};
export enum Empty {}
"#;

    fn hmr_reference_names(class: &crate::ClassMetadata) -> Vec<&str> {
        class
            .top_level_references
            .as_ref()
            .expect("HMR reads should be collected")
            .iter()
            .map(|reference| reference.name.as_str())
            .collect()
    }

    #[test]
    fn hmr_reads_are_only_collected_when_enabled() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            ("/test/app.ts", HMR_APP_SOURCE),
            ("/test/tokens.ts", HMR_TOKENS_SOURCE),
        ]);
        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert!(find_class(&results, "AppComponent")
            .unwrap()
            .top_level_references
            .is_none());
        assert!(results[0].top_level_value_bindings.is_none());
    }

    #[test]
    fn hmr_reads_resolve_root_scope_value_bindings() {
        let fs = create_test_fs(&[
            ("/test/tsconfig.json", HMR_TSCONFIG),
            ("/test/app.ts", HMR_APP_SOURCE),
            ("/test/tokens.ts", HMR_TOKENS_SOURCE),
        ]);
        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        let class = find_class(&results, "AppComponent").unwrap();

        // Constructor parameter decorators, then member decorators, then class decorators, then
        // signal initializer calls. `Dep` inside the `useFactory` arrow is a parameter, not the
        // directive; `GLOBAL_LIKE` is `declare`d (ambient) but still a root-scope value; types
        // never count, but the instantiation `Dep<unknown>` is a value read of `Dep`.
        assert_eq!(
            hmr_reference_names(class),
            [
                "TOKEN",
                "helper",
                "Dep",
                "TOKEN",
                "factory",
                "LOCAL",
                "helper",
                "LocalConst",
                "LocalEnum",
                "ns",
                "GLOBAL_LIKE",
                "forwardRef",
                "Dep",
                "Dep",
            ]
        );
        let reads = class.top_level_references.as_ref().unwrap();
        for read in reads {
            assert_eq!(
                &HMR_APP_SOURCE[read.span.start as usize..read.span.end as usize],
                read.name,
                "span must cover the identifier"
            );
        }

        let local_const = reads.iter().find(|r| r.name == "LocalConst").unwrap();
        assert!(local_const.is_const_enum);
        let members = local_const.const_enum_members.as_ref().unwrap();
        assert_eq!(
            members
                .iter()
                .map(|m| (m.key.as_str(), m.kind, m.value.as_str()))
                .collect::<Vec<_>>(),
            [
                (
                    "A",
                    crate::types::metadata::ConstEnumMemberKind::Number,
                    "1"
                ),
                (
                    "B",
                    crate::types::metadata::ConstEnumMemberKind::String,
                    "b"
                ),
            ]
        );
        assert!(
            !reads
                .iter()
                .find(|r| r.name == "LocalEnum")
                .unwrap()
                .is_const_enum
        );
        assert!(!reads.iter().find(|r| r.name == "ns").unwrap().is_const_enum);

        let app = results
            .iter()
            .find(|r| r.file_path.ends_with("/app.ts"))
            .unwrap();
        assert_eq!(
            app.top_level_value_bindings.as_deref().unwrap(),
            [
                "Component",
                "Directive",
                "Inject",
                "Input",
                "forwardRef",
                "viewChild",
                "TOKEN",
                "factory",
                "ns",
                "LOCAL",
                "helper",
                "LocalConst",
                "LocalEnum",
                "GLOBAL_LIKE",
                "Dep",
                "AppComponent",
            ]
        );

        // The later-declaration half of the walk is unaffected by the HMR half.
        assert!(class.later_declaration_references.is_empty());
    }

    #[test]
    fn hmr_reads_resolve_imported_const_enums_in_optimized_mode() {
        let app = r#"
import { Component } from '@angular/core';
import { RemoteConst, RemoteEnum, Opaque, TOKEN, EMPTY, Empty } from './tokens';

@Component({
    template: '',
    providers: [
        { provide: 'a', useValue: RemoteConst.X },
        { provide: 'b', useValue: RemoteEnum.X },
        { provide: 'c', useValue: Opaque.Z },
        { provide: 'd', useValue: TOKEN },
        { provide: 'e', useValue: EMPTY.foo },
        { provide: 'f', useValue: Empty.foo },
    ],
})
export class AppComponent {}
"#;
        let fs = create_test_fs(&[
            ("/test/tsconfig.json", HMR_TSCONFIG),
            ("/test/app.ts", app),
            ("/test/tokens.ts", HMR_TOKENS_SOURCE),
        ]);
        let results = run_analyzer(fs, "/test/tsconfig.json", true);
        let class = find_class(&results, "AppComponent").unwrap();
        let reads = class.top_level_references.as_ref().unwrap();
        let read = |name: &str| reads.iter().find(|r| r.name == name).unwrap();

        let remote_const = read("RemoteConst");
        assert!(remote_const.is_const_enum);
        assert_eq!(
            remote_const
                .const_enum_members
                .as_ref()
                .unwrap()
                .iter()
                .map(|m| (m.key.as_str(), m.value.as_str()))
                .collect::<Vec<_>>(),
            [("X", "2"), ("Y", "y")]
        );
        assert!(!read("RemoteEnum").is_const_enum);
        // A const enum with a member the evaluator cannot fold: flagged so HMR is disabled.
        let opaque = read("Opaque");
        assert!(opaque.is_const_enum);
        assert!(opaque.const_enum_members.is_none());
        // A bare import (not `Name.member`) is never evaluated.
        assert!(!read("TOKEN").is_const_enum);
        // An empty object or enum has no member to prove it is a const enum: by reference.
        assert!(!read("EMPTY").is_const_enum);
        assert!(!read("Empty").is_const_enum);
    }

    fn diagnostics(results: &[crate::AnalysisResult]) -> Vec<(u32, String)> {
        results
            .iter()
            .flat_map(|file| file.diagnostics.iter())
            .map(|diag| (diag.code, diag.message_text.clone()))
            .collect()
    }

    #[test]
    fn test_unexpected_core_param_decorator_is_reported() {
        let source = r#"
import { Component, Injectable } from '@angular/core';

export class Dep {}

@Component({ selector: 'my-comp', template: '', standalone: true })
export class MyComponent {
    constructor(@Injectable() dep: Dep) {}
}
"#;
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            ("/test/app.ts", source),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(
            diagnostics(&results),
            vec![(
                1005,
                "Unexpected decorator Injectable on parameter.".to_string()
            )]
        );
        let span = results[0].diagnostics[0]
            .span
            .as_ref()
            .expect("the diagnostic must point at the decorator");
        assert_eq!(
            &source[span.start as usize..span.end as usize],
            "@Injectable()"
        );
    }

    #[test]
    fn test_unexpected_core_param_decorator_reports_its_exported_name() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Component, Injectable as Inj } from '@angular/core';
import * as core from '@angular/core';

export class Dep {}

@Component({ selector: 'aliased', template: '', standalone: true })
export class AliasedComponent {
    constructor(@Inj() dep: Dep) {}
}

@Component({ selector: 'namespaced', template: '', standalone: true })
export class NamespacedComponent {
    constructor(@core.Injectable() dep: Dep) {}
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(
            diagnostics(&results),
            vec![
                (
                    1005,
                    "Unexpected decorator Injectable on parameter.".to_string()
                ),
                (
                    1005,
                    "Unexpected decorator Injectable on parameter.".to_string()
                )
            ]
        );
    }

    #[test]
    fn test_foreign_param_decorator_is_accepted() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/logged.ts",
                "export function Logged() { return (_t: object, _k: unknown, _i: number) => {}; }",
            ),
            (
                "/test/app.ts",
                r#"
import { Component } from '@angular/core';
import { Logged } from './logged';

export class Dep {}

@Component({ selector: 'my-comp', template: '', standalone: true })
export class MyComponent {
    constructor(@Logged() dep: Dep) {}
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(diagnostics(&results), Vec::new());
    }

    #[test]
    fn test_parenthesized_param_decorator_is_ignored() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Component, Injectable } from '@angular/core';

export class Dep {}

@Component({ selector: 'my-comp', template: '', standalone: true })
export class MyComponent {
    constructor(@(Injectable()) dep: Dep) {}
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(diagnostics(&results), Vec::new());
    }

    #[test]
    fn test_di_param_decorators_are_accepted() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import {
    Attribute,
    Component,
    Host,
    Inject,
    Optional,
    Self,
    SkipSelf as NgSkipSelf,
} from '@angular/core';

export class Dep {}
export const TOKEN = 'token';

@Component({ selector: 'my-comp', template: '', standalone: true })
export class MyComponent {
    constructor(
        @Inject(TOKEN) a: Dep,
        @Optional() b: Dep,
        @Self() c: Dep,
        @NgSkipSelf() d: Dep,
        @Host() e: Dep,
        @Attribute('name') f: string,
    ) {}
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(diagnostics(&results), Vec::new());
    }

    #[test]
    fn test_param_decorator_on_undecorated_class_is_ignored() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Component, Injectable } from '@angular/core';

export class Dep {}

export class PlainClass {
    constructor(@Injectable() dep: Dep) {}
}

@Component({ selector: 'my-comp', template: '', standalone: true })
export class MyComponent {}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(diagnostics(&results), Vec::new());
    }

    #[test]
    fn test_unexpected_param_decorator_on_injectable_is_reported() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Injectable, Pipe } from '@angular/core';

export class Dep {}

@Injectable({ providedIn: 'root' })
export class MyService {
    constructor(@Pipe({ name: 'p' }) dep: Dep) {}
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(
            diagnostics(&results),
            vec![(1005, "Unexpected decorator Pipe on parameter.".to_string())]
        );
    }

    #[test]
    fn test_unexpected_param_decorator_on_service_is_not_reported() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Injectable, Service } from '@angular/core';

export class Dep {}

@Service()
export class MyService {
    constructor(@Injectable() dep: Dep) {}
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(
            diagnostics(&results),
            vec![(
                2028,
                "@Service class cannot use constructor dependency injection. Use the `inject` \
                 function instead."
                    .to_string()
            )]
        );
    }

    #[test]
    fn test_core_reports_any_unrecognized_param_decorator() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "angularCompilerOptions": {"_isAngularCoreCompilation": true}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/di.ts",
                r#"
export function Component(_meta: unknown): any {}
export function Optional(): any {}
export function Logged(): any {}
"#,
            ),
            (
                "/test/app.ts",
                r#"
import { Component, Logged, Optional } from './di';

export class Dep {}

@Component({ selector: 'my-comp', template: '', standalone: true })
export class MyComponent {
    constructor(@Optional() a: Dep, @Logged() b: Dep) {}
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        assert_eq!(
            diagnostics(&results),
            vec![(
                1005,
                "Unexpected decorator Logged on parameter.".to_string()
            )]
        );
    }

    #[test]
    fn test_namespaced_initializer_apis() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import * as core from '@angular/core';
import * as rxjsInterop from '@angular/core/rxjs-interop';
import { of } from 'rxjs';

export class ItemCmp {}

@core.Component({ selector: 'my-comp', template: '', standalone: true })
export class Cmp {
    name = core.input<string>();
    reqName = core.input.required<string>();
    val = core.model<string>();
    reqVal = core.model.required<string>();
    changed = core.output<string>();
    obs = rxjsInterop.outputFromObservable(of(1));
    vc = core.viewChild(ItemCmp);
    vcReq = core.viewChild.required(ItemCmp);
    vcs = core.viewChildren(ItemCmp);
    cc = core.contentChild(ItemCmp);
    ccReq = core.contentChild.required(ItemCmp);
    ccs = core.contentChildren(ItemCmp);
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        let c = find_class(&results, "Cmp").expect("Cmp should exist");
        assert!(
            c.component.is_some(),
            "@core.Component must classify the class"
        );

        let inputs: Vec<(&str, bool, bool)> = c
            .inputs
            .iter()
            .map(|i| (i.name.as_str(), i.required, i.is_signal))
            .collect();
        assert_eq!(
            inputs,
            vec![
                ("name", false, true),
                ("reqName", true, true),
                ("val", false, true),
                ("reqVal", true, true),
            ]
        );

        let outputs: Vec<(&str, Option<&str>)> = c
            .outputs
            .iter()
            .map(|o| (o.name.as_str(), o.alias.as_deref()))
            .collect();
        assert_eq!(
            outputs,
            vec![
                ("val", Some("valChange")),
                ("reqVal", Some("reqValChange")),
                ("changed", None),
                ("obs", None),
            ]
        );

        let view_queries: Vec<(&str, bool, bool)> = c
            .view_queries
            .iter()
            .map(|q| (q.property_name.as_str(), q.first, q.is_signal))
            .collect();
        assert_eq!(
            view_queries,
            vec![
                ("vc", true, true),
                ("vcReq", true, true),
                ("vcs", false, true)
            ]
        );

        let content_queries: Vec<(&str, bool, bool)> = c
            .queries
            .iter()
            .map(|q| (q.property_name.as_str(), q.first, q.is_signal))
            .collect();
        assert_eq!(
            content_queries,
            vec![
                ("cc", true, true),
                ("ccReq", true, true),
                ("ccs", false, true)
            ]
        );
    }

    #[test]
    fn test_namespace_only_exposes_its_own_modules_initializer_apis() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import * as core from '@angular/core';
import * as rxjsInterop from '@angular/core/rxjs-interop';
import { of } from 'rxjs';

@core.Component({ selector: 'my-comp', template: '', standalone: true })
export class Cmp {
    fromWrongModule = core.outputFromObservable(of(1));
    alsoWrongModule = rxjsInterop.input<string>();
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        let c = find_class(&results, "Cmp").expect("Cmp should exist");
        assert!(
            c.outputs.is_empty(),
            "outputFromObservable is not an @angular/core export, got {:?}",
            c.outputs
        );
        assert!(
            c.inputs.is_empty(),
            "input is not an @angular/core/rxjs-interop export, got {:?}",
            c.inputs
        );
    }

    #[test]
    fn test_malformed_initializer_callees_are_not_initializer_apis() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import * as core from '@angular/core';
import { Component, input, viewChild } from '@angular/core';

export class ItemCmp {}

@Component({ selector: 'my-comp', template: '', standalone: true })
export class Cmp {
    chained = input.required.required<string>();
    chainedNamespaced = core.input.required.required<string>();
    unknownProperty = input.notAnApi<string>();
    computed = core['input']<string>();
    parenthesized = (input)<string>();
    parenthesizedQuery = (core.viewChild)(ItemCmp);
    namespaceRequired = core.required<string>();
    queryChained = viewChild.required.required(ItemCmp);
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        let c = find_class(&results, "Cmp").expect("Cmp should exist");
        assert!(
            c.inputs.is_empty(),
            "none of these callees is an initializer API for ngtsc, got {:?}",
            c.inputs
        );
        assert!(
            c.view_queries.is_empty(),
            "none of these callees is a query for ngtsc, got {:?}",
            c.view_queries
        );
    }

    #[test]
    fn test_initializer_apis_through_casts_and_parentheses() {
        let fs = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            (
                "/test/app.ts",
                r#"
import * as core from '@angular/core';

export class ItemCmp {}

@core.Component({ selector: 'my-comp', template: '', standalone: true })
export class Cmp {
    castInput = core.input<string>() as core.InputSignal<string>;
    castQuery = core.viewChild(ItemCmp) as core.Signal<ItemCmp | undefined>;
    parenthesizedQuery = (core.contentChild(ItemCmp));
}
"#,
            ),
        ]);

        let results = run_analyzer(fs, "/test/tsconfig.json", false);
        let c = find_class(&results, "Cmp").expect("Cmp should exist");
        let inputs: Vec<&str> = c.inputs.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(inputs, vec!["castInput"]);
        let view_queries: Vec<&str> = c
            .view_queries
            .iter()
            .map(|q| q.property_name.as_str())
            .collect();
        assert_eq!(view_queries, vec!["castQuery"]);
        let content_queries: Vec<&str> =
            c.queries.iter().map(|q| q.property_name.as_str()).collect();
        assert_eq!(content_queries, vec!["parenthesizedQuery"]);
    }

    #[test]
    fn test_analyze_parsed_defers_resource_loading_to_stage1_pass() {
        let source = r#"
import { Component } from '@angular/core';
import { EXTRA_CSS } from './styles';
import DefaultHelper, { type InlineHelperType } from './mixed-default';
export { helper } from './reexport';
import type { Foo } from './foo';
export type { Bar } from './bar-types';

export type InlineType = import('./ts-import-type').Quux;
export const loadLazy = (): Promise<Foo> => import('./lazy').then(m => m.foo);

@Component({
    selector: 'my-comp',
    templateUrl: './app.html',
    styleUrl: './base.css',
    styleUrls: ['./extra.css', EXTRA_CSS],
    standalone: true,
})
export class Cmp {}
"#;

        let allocator = oxc_allocator::Allocator::default();
        let ret = oxc_parser::Parser::new(&allocator, source, oxc_span::SourceType::ts()).parse();
        let semantic_ret = oxc_semantic::SemanticBuilder::new()
            .with_build_nodes(true)
            .with_class_table(true)
            .build(&ret.program);
        let converter = Utf8ToUtf16::new(source);
        let file_path = Path::new("/test/app.ts");

        let mut analysis = analyze_parsed(
            file_path,
            0,
            source,
            &ret.program,
            &ret.module_record,
            &semantic_ret.semantic,
            &converter,
            false,
            false,
            false,
            true,
        );

        use crate::host::ImportKind as HostImportKind;
        fn dep_summary<'a>(
            source: &str,
            deps: &'a [crate::analyzer::ExtractedDependency],
        ) -> Vec<(&'a str, crate::host::ImportKind, bool)> {
            deps.iter()
                .map(|d| {
                    let span = d.span.expect("extracted dependency must carry a span");
                    let text = &source[span.start as usize..span.end as usize];
                    assert_eq!(
                        text,
                        format!("'{}'", d.specifier),
                        "span for {} must cover its string literal",
                        d.specifier
                    );
                    (d.specifier.as_str(), d.kind, d.type_only)
                })
                .collect()
        }
        assert_eq!(
            dep_summary(source, &analysis.static_dependencies),
            vec![
                ("@angular/core", HostImportKind::Static, false),
                ("./styles", HostImportKind::Static, false),
                ("./reexport", HostImportKind::ReExport, false),
            ]
        );
        assert_eq!(
            dep_summary(source, &analysis.dynamic_dependencies),
            vec![
                // Outside the static import graph, as in ngtsc, yet a runtime import to the host.
                ("./mixed-default", HostImportKind::Static, false),
                ("./foo", HostImportKind::Static, true),
                ("./bar-types", HostImportKind::ReExport, true),
                ("./ts-import-type", HostImportKind::TypeImport, true),
                ("./lazy", HostImportKind::Dynamic, false),
            ]
        );

        let comp = analysis.classes[0]
            .as_component()
            .expect("Cmp should be a component");
        assert!(comp.template.is_none());
        assert!(comp.template_url.is_none());
        assert!(comp.pending_template_url.is_some());
        assert!(comp.style_urls.is_none());
        assert!(comp.styles_from_urls.is_none());
        assert_eq!(comp.pending_style_urls.as_ref().unwrap().len(), 3);
        assert!(comp.style_conflict_span.is_some());

        let fs = create_test_fs(&[
            ("/test/app.html", "<p>hi</p>"),
            ("/test/base.css", ".base {}"),
            ("/test/extra.css", ".extra {}"),
        ]);
        let host = crate::host::DefaultFsHost::from_fs_and_options(fs, None, false, None);
        futures::executor::block_on(crate::analyzer::load_syntax_resources(
            &mut analysis.classes,
            &host,
            &crate::host::ModuleId::from_path(file_path),
            0,
        ));

        let comp = analysis.classes[0]
            .as_component()
            .expect("Cmp should be a component");
        assert!(comp.pending_template_url.is_none());
        let tpl_url = comp
            .template_url
            .as_ref()
            .expect("template_url should be loaded");
        assert_eq!(tpl_url.url, "./app.html");
        assert!(tpl_url.resolved_path.ends_with("/test/app.html"));
        assert!(!tpl_url.is_missing);
        assert_eq!(
            comp.template.as_ref().and_then(|t| t.get_optional()),
            Some("<p>hi</p>".to_string())
        );
        assert_eq!(
            comp.styles_from_urls.as_deref(),
            Some(&[".base {}".to_string(), ".extra {}".to_string()][..])
        );
        // `EXTRA_CSS` is an imported constant, so `pending_style_urls` stays parked for Stage 2.
        assert_eq!(comp.pending_style_urls.as_ref().unwrap().len(), 3);
    }

    /// Generated namespace imports only come with a compiled class, so a file without one reports
    /// no names for their aliases to avoid.
    #[test]
    fn test_analyze_parsed_reports_namespace_alias_conflicts_only_with_classes() {
        let conflicts_of = |source: &str| {
            let allocator = oxc_allocator::Allocator::default();
            let ret =
                oxc_parser::Parser::new(&allocator, source, oxc_span::SourceType::ts()).parse();
            let semantic_ret = oxc_semantic::SemanticBuilder::new()
                .with_build_nodes(true)
                .with_class_table(true)
                .build(&ret.program);
            let converter = Utf8ToUtf16::new(source);
            analyze_parsed(
                Path::new("/test/app.ts"),
                0,
                source,
                &ret.program,
                &ret.module_record,
                &semantic_ret.semantic,
                &converter,
                false,
                false,
                false,
                true,
            )
            .namespace_alias_conflicts
        };

        assert!(conflicts_of("const i0 = 1;\nexport class Plain {}\n").is_empty());
        assert_eq!(
            conflicts_of(
                "import { Injectable } from '@angular/core';\nconst i0 = 1;\n\
                 @Injectable()\nexport class Svc {}\n"
            ),
            ["i0"]
        );
    }

    #[test]
    fn test_load_syntax_resources_parks_cross_file_template_url_per_class() {
        let source = r#"
import { Component } from '@angular/core';
import { SHARED_TEMPLATE } from './paths';

@Component({
    selector: 'cross-file',
    templateUrl: SHARED_TEMPLATE,
    standalone: true,
})
export class CrossFileCmp {}

@Component({
    selector: 'literal',
    templateUrl: './literal.html',
    standalone: true,
})
export class LiteralCmp {}
"#;

        let allocator = oxc_allocator::Allocator::default();
        let ret = oxc_parser::Parser::new(&allocator, source, oxc_span::SourceType::ts()).parse();
        let semantic_ret = oxc_semantic::SemanticBuilder::new()
            .with_build_nodes(true)
            .with_class_table(true)
            .build(&ret.program);
        let converter = Utf8ToUtf16::new(source);
        let file_path = Path::new("/test/app.ts");

        let mut analysis = analyze_parsed(
            file_path,
            0,
            source,
            &ret.program,
            &ret.module_record,
            &semantic_ret.semantic,
            &converter,
            false,
            false,
            false,
            true,
        );
        assert_eq!(analysis.classes.len(), 2);
        for class in &analysis.classes {
            let comp = class.as_component().expect("component");
            assert!(comp.pending_template_url.is_some());
            assert!(comp.template_url.is_none());
            assert!(comp.template.is_none());
        }

        let fs = create_test_fs(&[("/test/literal.html", "<b>lit</b>")]);
        let host = crate::host::DefaultFsHost::from_fs_and_options(fs, None, false, None);
        futures::executor::block_on(crate::analyzer::load_syntax_resources(
            &mut analysis.classes,
            &host,
            &crate::host::ModuleId::from_path(file_path),
            0,
        ));

        // The cross-file `templateUrl` is left parked for Stage 2 and nothing is loaded for it.
        let cross_file = analysis.classes[0].as_component().expect("component");
        assert!(cross_file.pending_template_url.is_some());
        assert!(cross_file.template_url.is_none());
        assert!(cross_file.template.is_none());

        // A sibling class in the same file with a literal `templateUrl` is loaded independently.
        let literal = analysis.classes[1].as_component().expect("component");
        assert!(literal.pending_template_url.is_none());
        let tpl_url = literal
            .template_url
            .as_ref()
            .expect("template_url should be loaded");
        assert_eq!(tpl_url.url, "./literal.html");
        assert!(!tpl_url.is_missing);
        assert_eq!(
            literal.template.as_ref().and_then(|t| t.get_optional()),
            Some("<b>lit</b>".to_string())
        );
    }

    #[test]
    fn test_process_classes_post_order_for_nested_and_sibling_components() {
        let source = r#"
import { Component } from '@angular/core';

@Component({ selector: 'outer', template: '<p i18n>outer</p>' })
export class OuterCmp {
  buildHelper() {
    @Component({ selector: 'inner', template: '<p i18n>inner</p>' })
    class InnerCmp {}
    return InnerCmp;
  }
}

@Component({ selector: 'second', template: '<p i18n>second</p>' })
export class SecondCmp {}
"#;

        let allocator = oxc_allocator::Allocator::default();
        let ret = oxc_parser::Parser::new(&allocator, source, oxc_span::SourceType::ts()).parse();
        let semantic_ret = oxc_semantic::SemanticBuilder::new()
            .with_build_nodes(true)
            .with_class_table(true)
            .build(&ret.program);
        let converter = Utf8ToUtf16::new(source);
        let analysis = analyze_parsed(
            Path::new("/test/app.ts"),
            0,
            source,
            &ret.program,
            &ret.module_record,
            &semantic_ret.semantic,
            &converter,
            false,
            true,
            false,
            true,
        );

        let class_names: Vec<&str> = analysis
            .classes
            .iter()
            .filter_map(|c| c.class_name.as_deref())
            .collect();
        assert_eq!(class_names, vec!["InnerCmp", "OuterCmp", "SecondCmp"]);
    }

    #[test]
    fn test_duplicate_member_io_decorators_and_class_metadata_precedence() {
        let source = r#"
import { Directive, EventEmitter, Input, Output, ViewChild, input, viewChild } from '@angular/core';

@Directive({
    selector: '[dir]',
    inputs: ['classOnly: clsAlias', 'overridden: clsOverridden', 'dupMember: clsDup'],
    outputs: ['outOverridden: clsOutOverridden', 'dupOut: clsDupOut'],
})
export class PrecedenceDir {
    classOnly!: string;

    @Input('memberAlias')
    overridden!: string;

    @Input({ required: true, alias: 'firstMember' })
    @Input('secondMember')
    dupMember!: string;

    @Output('memberOut')
    outOverridden = new EventEmitter<void>();

    @Output('firstOut')
    @Output('secondOut')
    dupOut = new EventEmitter<void>();
}

@Directive({
    selector: '[collisions]',
    inputs: ['sigIn'],
    queries: { sigQ: new ViewChild('x') },
})
export class CollisionDir {
    sigIn = input<string>();
    sigQ = viewChild('x');

    @Input()
    @Input()
    @ViewChild('y')
    queryColl: any;
}
"#;

        let allocator = oxc_allocator::Allocator::default();
        let ret = oxc_parser::Parser::new(&allocator, source, oxc_span::SourceType::ts()).parse();
        let semantic_ret = oxc_semantic::SemanticBuilder::new()
            .with_build_nodes(true)
            .with_class_table(true)
            .build(&ret.program);
        let converter = Utf8ToUtf16::new(source);
        let analysis = analyze_parsed(
            Path::new("/test/app.ts"),
            0,
            source,
            &ret.program,
            &ret.module_record,
            &semantic_ret.semantic,
            &converter,
            false,
            false,
            false,
            true,
        );

        let DecoratorData::Directive(precedence) = &analysis.classes[0].decorator else {
            panic!("expected PrecedenceDir to be a directive");
        };
        assert!(
            precedence.io_issues.is_empty(),
            "unexpected issues: {:?}",
            precedence.io_issues
        );
        let inputs: Vec<(&str, Option<&str>, bool)> = precedence
            .fields
            .iter()
            .filter_map(|f| match f {
                AngularField::Input(i) => Some((i.name.as_str(), i.alias.as_deref(), i.required)),
                _ => None,
            })
            .collect();
        assert_eq!(
            inputs,
            vec![
                ("classOnly", Some("clsAlias"), false),
                ("overridden", Some("memberAlias"), false),
                ("dupMember", Some("firstMember"), true),
            ]
        );
        let outputs: Vec<(&str, Option<&str>)> = precedence
            .fields
            .iter()
            .filter_map(|f| match f {
                AngularField::Output(o) => Some((o.name.as_str(), o.alias.as_deref())),
                _ => None,
            })
            .collect();
        assert_eq!(
            outputs,
            vec![
                ("outOverridden", Some("memberOut")),
                ("dupOut", Some("firstOut")),
            ]
        );

        let DecoratorData::Directive(collisions) = &analysis.classes[1].decorator else {
            panic!("expected CollisionDir to be a directive");
        };
        let issue_codes: Vec<crate::ErrorCode> =
            collisions.io_issues.iter().map(|i| i.code).collect();
        assert_eq!(
            issue_codes,
            vec![
                crate::ErrorCode::INITIALIZER_API_DECORATOR_METADATA_COLLISION,
                crate::ErrorCode::INITIALIZER_API_DECORATOR_METADATA_COLLISION,
                crate::ErrorCode::DECORATOR_COLLISION,
            ]
        );
    }
}
