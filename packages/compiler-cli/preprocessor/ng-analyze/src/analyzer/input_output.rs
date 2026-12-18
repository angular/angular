use oxc_ast::ast::{Argument, Expression, ObjectPropertyKind};
use oxc_span::GetSpan;

use crate::analyzer::class_data::{
    AngularField, InputData, MemberAccessLevel, OutputData, TransformData, ValueIssue,
};
use crate::analyzer::evaluated_io::{
    read_input_options, read_output_alias, ClassMemberFacts, IoKind, MemberIoOptions, Read,
};
use crate::analyzer::transforms::InputTransformSite;
use crate::evaluator::{evaluate_expression, EvalInput, Resolved};
use oxc_semantic::Semantic;

pub struct ExtractContext<'a, 'e> {
    pub angular_imports: &'e crate::analyzer::imports::AngularImports,
    pub semantic: &'e Semantic<'a>,
    pub eval: &'e EvalInput<'a, 'e>,
}

use super::utils::{
    decorator_local_name, extract_literal_string, extract_property_key,
    get_canonical_decorator_name, get_decorator_args, is_angular_decorator_named,
    resolve_angular_call, ResolvedAngularCall,
};

fn check_io_decorator_arity<'a, 'b>(
    decorator: &'b oxc_ast::ast::Decorator<'a>,
    name: &str,
    out: &mut MemberIo,
) -> Result<&'b [Argument<'a>], ()> {
    let args: &[Argument<'a>] = get_decorator_args(decorator).map_or(&[], |args| args);
    if args.len() <= 1 {
        return Ok(args);
    }
    out.issues.push(ValueIssue::arity_wrong(
        decorator.span,
        format!(
            "@{name} can have at most one argument, got {} argument(s)",
            args.len()
        ),
    ));
    Err(())
}

/// Member-level input/output extraction results, including class member facts for binding
/// decorator metadata arrays, pending cross-file `@Input`/`@Output` arguments, and diagnostics.
#[derive(Default)]
pub struct MemberIo {
    pub fields: Vec<AngularField>,
    pub members: Vec<ClassMemberFacts>,
    pub pending_options: Vec<MemberIoOptions>,
    pub issues: Vec<ValueIssue>,
    pub transform_sites: Vec<InputTransformSite>,
    /// The names of the class's static members.
    pub static_members: Vec<String>,
    /// Spans of class members rejected for duplicate `@Input`/`@Output` decorators,
    /// used to suppress cascading query and host-binding diagnostics on the same member.
    pub duplicate_io_members: Vec<oxc_span::Span>,
}

#[derive(Default)]
struct InputOptions {
    alias: Option<String>,
    required: bool,
    transform: Option<TransformData>,
}

/// Evaluate the argument of `@Input(...)`/`@Output(...)`. Returns the value when it can be read
/// now; otherwise records it as pending (a constant from another file) or as an issue.
fn evaluate_member_argument<'a, T>(
    kind: IoKind,
    arg: &Expression<'a>,
    member: &str,
    decorator_span: oxc_span::Span,
    read: fn(&crate::evaluator::ResolvedValue) -> Read<T>,
    ctx: &ExtractContext<'a, '_>,
    out: &mut MemberIo,
) -> Option<T> {
    let value = evaluate_expression(arg, ctx.eval);
    match read(&value) {
        Read::Ready(parsed) => Some(parsed),
        Read::Pending => {
            out.pending_options.push(MemberIoOptions {
                kind,
                member: member.to_string(),
                value: Resolved::from_syntax(value, ctx.eval.file),
                decorator_span,
            });
            None
        }
        Read::Invalid(message) => {
            out.issues
                .push(ValueIssue::wrong_type(decorator_span, message));
            None
        }
    }
}

/// `@Input('alias')` or `@Input({alias, required, transform})`. ngtsc evaluates the argument;
/// a transform is emitted from its source text, so it is read from an object literal only.
fn decorator_input_options<'a>(
    args: &[Argument<'a>],
    member: &str,
    decorator_span: oxc_span::Span,
    ctx: &ExtractContext<'a, '_>,
    out: &mut MemberIo,
) -> InputOptions {
    let Some(arg) = args.first().and_then(Argument::as_expression) else {
        return InputOptions::default();
    };
    let transform = match arg.get_inner_expression() {
        Expression::ObjectExpression(obj) => {
            record_transform_site(obj, member, arg.span(), ctx, out);
            object_literal_transform(obj)
        }
        _ => None,
    };
    let options = evaluate_member_argument(
        IoKind::Input,
        arg,
        member,
        decorator_span,
        read_input_options,
        ctx,
        out,
    );
    let Some(options) = options else {
        return InputOptions {
            transform,
            ..Default::default()
        };
    };
    InputOptions {
        alias: options.alias,
        required: options.required,
        transform,
    }
}

pub fn parse_input_decorator<'a>(
    decorator: &oxc_ast::ast::Decorator<'a>,
    prop_name: &str,
    property_span: Option<oxc_span::Span>,
    ctx: &ExtractContext<'a, '_>,
    out: &mut MemberIo,
) -> Option<(InputData, bool)> {
    if !is_angular_decorator_named(decorator, "Input", ctx.semantic, ctx.angular_imports) {
        return None;
    }
    // ngtsc names the decorator as written (`decorator.name`), e.g. an import alias.
    let written_name = decorator_local_name(decorator).unwrap_or("Input");
    let args = check_io_decorator_arity(decorator, written_name, out).ok()?;
    let options = decorator_input_options(args, prop_name, decorator.span, ctx, out);

    let has_transform = options.transform.is_some();
    Some((
        InputData {
            name: prop_name.to_string(),
            alias: options.alias,
            required: options.required,
            is_signal: false,
            decorator_span: Some(decorator.span),
            property_span,
            transform: options.transform,
            is_restricted: false,
            is_literal: false,
        },
        has_transform,
    ))
}

pub fn parse_output_decorator<'a>(
    decorator: &oxc_ast::ast::Decorator<'a>,
    prop_name: &str,
    property_span: Option<oxc_span::Span>,
    ctx: &ExtractContext<'a, '_>,
    out: &mut MemberIo,
) -> Option<OutputData> {
    if !is_angular_decorator_named(decorator, "Output", ctx.semantic, ctx.angular_imports) {
        return None;
    }
    let args = check_io_decorator_arity(decorator, "Output", out).ok()?;
    let alias = args
        .first()
        .and_then(Argument::as_expression)
        .and_then(|arg| {
            evaluate_member_argument(
                IoKind::Output,
                arg,
                prop_name,
                decorator.span,
                read_output_alias,
                ctx,
                out,
            )
        });

    Some(OutputData {
        name: prop_name.to_string(),
        alias,
        decorator_span: Some(decorator.span),
        property_span,
        is_signal: false,
    })
}
/// Check if property is initialized with input(), output() or model()
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SignalMember {
    Input,
    Model,
    Output,
}

/// The access levels `input()`, `model()`, `output()` and `outputFromObservable()` accept.
const IO_ALLOWED_ACCESS_LEVELS: [MemberAccessLevel; 3] = [
    MemberAccessLevel::PublicWritable,
    MemberAccessLevel::PublicReadonly,
    MemberAccessLevel::Protected,
];

/// Check if property is initialized with input(), output() or model(), recording the field.
/// Returns which API it was, or `None` when the initializer is not one (or was rejected).
fn parse_signal_input_output<'a>(
    prop: &oxc_ast::ast::PropertyDefinition<'a>,
    parse_signal_output: bool,
    ctx: &ExtractContext<'a, '_>,
    out: &mut MemberIo,
) -> Option<SignalMember> {
    let init = prop.value.as_ref()?;
    let Expression::CallExpression(call) = init.get_inner_expression() else {
        return None;
    };
    let prop_name = super::utils::class_member_name(&prop.key)?.into_owned();
    let resolved_call = resolve_angular_call(call, ctx.semantic, ctx.angular_imports)?;

    let (kind, is_required, options_arg) = match resolved_call {
        ResolvedAngularCall::Input { is_required } => (
            SignalMember::Input,
            is_required,
            call.arguments.get(usize::from(!is_required)),
        ),
        ResolvedAngularCall::Model { is_required } => (
            SignalMember::Model,
            is_required,
            call.arguments.get(usize::from(!is_required)),
        ),
        ResolvedAngularCall::Output { is_required } => {
            (SignalMember::Output, is_required, call.arguments.first())
        }
        ResolvedAngularCall::OutputFromObservable { is_required } => {
            (SignalMember::Output, is_required, call.arguments.get(1))
        }
        _ => return None,
    };

    if kind == SignalMember::Output && !parse_signal_output {
        return None;
    }

    if kind == SignalMember::Output && is_required {
        out.issues.push(ValueIssue::no_required_function(
            call.span,
            "Output does not support \".required()\".",
        ));
        return None;
    }

    let access_level = MemberAccessLevel::of(&prop.key, prop.accessibility, prop.readonly);
    if !IO_ALLOWED_ACCESS_LEVELS.contains(&access_level) {
        out.issues.push(ValueIssue::disallowed_member_visibility(
            call.span,
            resolved_call.function_name(),
            access_level,
            &IO_ALLOWED_ACCESS_LEVELS,
        ));
        return None;
    }

    let options = signal_options(options_arg, out)?;
    match kind {
        SignalMember::Input => {
            out.fields.push(AngularField::Input(InputData {
                name: prop_name,
                alias: options.alias,
                required: is_required,
                is_signal: true,
                decorator_span: None,
                property_span: Some(prop.span),
                transform: options.transform,
                is_restricted: false,
                is_literal: false,
            }));
        }
        SignalMember::Model => {
            let output_alias = Some(format!(
                "{}Change",
                options.alias.as_deref().unwrap_or(&prop_name)
            ));
            out.fields.push(AngularField::Input(InputData {
                name: prop_name.clone(),
                alias: options.alias,
                required: is_required,
                is_signal: true,
                decorator_span: None,
                property_span: Some(prop.span),
                transform: None,
                is_restricted: false,
                is_literal: false,
            }));
            if parse_signal_output {
                out.fields.push(AngularField::Output(OutputData {
                    name: prop_name,
                    alias: output_alias,
                    decorator_span: None,
                    property_span: Some(prop.span),
                    is_signal: true,
                }));
            }
        }
        SignalMember::Output => {
            out.fields.push(AngularField::Output(OutputData {
                name: prop_name,
                alias: options.alias,
                is_signal: true,
                decorator_span: None,
                property_span: Some(prop.span),
            }));
        }
    }
    Some(kind)
}

/// The options argument of `input()`, `model()`, `output()` or `outputFromObservable()`, read
/// the way ngtsc's `parseAndValidateInputAndOutputOptions` reads it: *not* evaluated. The
/// argument must be an object literal and its `alias` a string literal; anything else is
/// reported rather than followed through a constant, and `None` says so.
fn signal_options(arg: Option<&Argument>, out: &mut MemberIo) -> Option<InputOptions> {
    let Some(arg) = arg else {
        return Some(InputOptions::default());
    };
    let Some(Expression::ObjectExpression(obj)) = arg.as_expression() else {
        out.issues.push(ValueIssue::wrong_type(
            arg.span(),
            "Argument needs to be an object literal that is statically analyzable.",
        ));
        return None;
    };

    let mut alias = None;
    for prop in &obj.properties {
        let ObjectPropertyKind::ObjectProperty(p) = prop else {
            continue;
        };
        if extract_property_key(&p.key).as_deref() != Some("alias") {
            continue;
        }
        alias = extract_literal_string(&p.value);
        if alias.is_none() {
            out.issues.push(ValueIssue::wrong_type(
                p.value.span(),
                "Alias needs to be a string that is statically analyzable.",
            ));
            return None;
        }
    }

    Some(InputOptions {
        alias,
        required: false,
        transform: signal_object_literal_transform(obj),
    })
}

/// The `transform` property value of an input options object written as a literal.
pub(crate) fn transform_property<'o, 'a>(
    obj: &'o oxc_ast::ast::ObjectExpression<'a>,
) -> Option<&'o Expression<'a>> {
    obj.properties.iter().find_map(|prop| {
        let ObjectPropertyKind::ObjectProperty(p) = prop else {
            return None;
        };
        (extract_property_key(&p.key).as_deref() == Some("transform")).then_some(&p.value)
    })
}

pub(crate) fn object_literal_transform(
    obj: &oxc_ast::ast::ObjectExpression<'_>,
) -> Option<TransformData> {
    let value = transform_property(obj)?;
    let t_type = crate::analyzer::transforms::extract_decorator_transform_type(value);
    Some(match t_type {
        crate::analyzer::transforms::ExtractedTransformType::Type(type_span) => {
            TransformData::Type {
                type_span,
                value_span: value.span(),
            }
        }
        crate::analyzer::transforms::ExtractedTransformType::Expression(span) => {
            TransformData::Expression(span)
        }
    })
}

fn signal_object_literal_transform(
    obj: &oxc_ast::ast::ObjectExpression<'_>,
) -> Option<TransformData> {
    let value = transform_property(obj)?;
    let t_type = crate::analyzer::transforms::extract_transform_type(value)?;
    Some(match t_type {
        crate::analyzer::transforms::ExtractedTransformType::Type(type_span) => {
            TransformData::Type {
                type_span,
                value_span: value.span(),
            }
        }
        crate::analyzer::transforms::ExtractedTransformType::Expression(span) => {
            TransformData::Expression(span)
        }
    })
}

fn record_transform_site<'a>(
    obj: &oxc_ast::ast::ObjectExpression<'a>,
    member: &str,
    options_span: oxc_span::Span,
    ctx: &ExtractContext<'a, '_>,
    out: &mut MemberIo,
) {
    let Some(value) = transform_property(obj) else {
        return;
    };
    match InputTransformSite::new(member, value, ctx.eval) {
        Ok(site) => out.transform_sites.push(site),
        Err(detail) => out.issues.push(ValueIssue::wrong_type_with_detail(
            options_span,
            "Input transform must be a function",
            &detail,
        )),
    }
}

fn disallowed_decorator_message(decorator: &str, signal: SignalMember) -> Option<&'static str> {
    match (decorator, signal) {
        ("Input", SignalMember::Input) => Some("Using @Input with a signal input is not allowed."),
        ("Input", SignalMember::Model) => Some("Using @Input with a model input is not allowed."),
        ("Output", SignalMember::Output) => {
            Some("Using \"@Output\" with \"output()\" is not allowed.")
        }
        ("Output", SignalMember::Model) => Some("Using @Output with a model input is not allowed."),
        _ => None,
    }
}

/// Result of scanning a class member's decorators for a single Angular `@Input` or `@Output`.
enum MemberIoDecorator<'a, 'b> {
    None,
    Single(&'b oxc_ast::ast::Decorator<'a>),
    Duplicate(oxc_span::Span),
}

impl<'a, 'b> MemberIoDecorator<'a, 'b> {
    fn record(&mut self, decorator: &'b oxc_ast::ast::Decorator<'a>) {
        match *self {
            Self::None => *self = Self::Single(decorator),
            Self::Single(_) => *self = Self::Duplicate(decorator.span),
            Self::Duplicate(_) => {}
        }
    }
}

struct MemberIoDecorators<'a, 'b> {
    input: MemberIoDecorator<'a, 'b>,
    output: MemberIoDecorator<'a, 'b>,
}

fn scan_member_io_decorators<'a, 'b>(
    decorators: &'b [oxc_ast::ast::Decorator<'a>],
    semantic: &Semantic<'a>,
    angular_imports: &crate::analyzer::imports::AngularImports,
) -> MemberIoDecorators<'a, 'b> {
    let mut input = MemberIoDecorator::None;
    let mut output = MemberIoDecorator::None;
    for decorator in decorators {
        match get_canonical_decorator_name(decorator, semantic, angular_imports) {
            Some("Input") => input.record(decorator),
            Some("Output") => output.record(decorator),
            _ => {}
        }
    }
    MemberIoDecorators { input, output }
}

#[allow(clippy::too_many_arguments)]
fn process_decorators<'a>(
    decorators: &[oxc_ast::ast::Decorator<'a>],
    prop: Option<&oxc_ast::ast::PropertyDefinition<'a>>,
    prop_name: &str,
    key: &oxc_ast::ast::PropertyKey<'a>,
    accessibility: Option<oxc_ast::ast::TSAccessibility>,
    readonly: bool,
    is_static: bool,
    property_span: Option<oxc_span::Span>,
    fields_start: usize,
    ctx: &ExtractContext<'a, '_>,
    out: &mut MemberIo,
) {
    let is_restricted = accessibility == Some(oxc_ast::ast::TSAccessibility::Private)
        || accessibility == Some(oxc_ast::ast::TSAccessibility::Protected)
        || readonly;
    let is_literal = matches!(key, oxc_ast::ast::PropertyKey::StringLiteral(_));
    if !is_static {
        if let Some(span) = property_span {
            out.members.push(ClassMemberFacts {
                name: prop_name.to_string(),
                span,
                is_restricted,
                is_literal,
            });
        }
    }

    let scanned = scan_member_io_decorators(decorators, ctx.semantic, ctx.angular_imports);
    if let MemberIoDecorator::Duplicate(span) = scanned.input {
        if let Some(member_span) = property_span {
            out.duplicate_io_members.push(member_span);
        }
        out.issues.push(ValueIssue::decorator_collision(
            span,
            "Cannot apply @Input decorator more than once on the same class member",
        ));
        return;
    }

    let dup_output_span = match scanned.output {
        MemberIoDecorator::Duplicate(span) => Some(span),
        _ => None,
    };
    let input_issues_before = out.issues.len();

    let signal = prop.and_then(|prop| {
        parse_signal_input_output(prop, dup_output_span.is_none(), ctx, out)
    });
    let mut is_input = matches!(signal, Some(SignalMember::Input | SignalMember::Model));

    if let MemberIoDecorator::Single(decorator) = scanned.input {
        if let Some(message) = signal.and_then(|s| disallowed_decorator_message("Input", s)) {
            out.issues
                .push(ValueIssue::disallowed_decorator(decorator.span, message));
        } else if let Some((input, _transform)) =
            parse_input_decorator(decorator, prop_name, property_span, ctx, out)
        {
            out.fields.push(AngularField::Input(input));
            is_input = true;
        }
    }

    if let Some(span) = dup_output_span {
        if let Some(member_span) = property_span {
            out.duplicate_io_members.push(member_span);
        }
        // Match ngtsc's parseInputFields -> parseOutputFields order: when input-side
        // validation already reported an issue (or will reject a static input), keep
        // only that diagnostic instead of also reporting duplicate @Output.
        if out.issues.len() == input_issues_before && !(is_static && is_input) {
            out.fields.truncate(fields_start);
            out.issues.push(ValueIssue::decorator_collision(
                span,
                "Cannot apply @Output decorator more than once on the same class member",
            ));
        }
        return;
    }

    if let MemberIoDecorator::Single(decorator) = scanned.output {
        if let Some(message) = signal.and_then(|s| disallowed_decorator_message("Output", s)) {
            out.issues
                .push(ValueIssue::disallowed_decorator(decorator.span, message));
        } else if let Some(output) =
            parse_output_decorator(decorator, prop_name, property_span, ctx, out)
        {
            out.fields.push(AngularField::Output(output));
        }
    }

    if !is_input {
        return;
    }
    let input = out.fields[fields_start..].iter_mut().find_map(|f| match f {
        AngularField::Input(i) if i.name == prop_name => Some(i),
        _ => None,
    });
    if let Some(input) = input {
        input.is_restricted = is_restricted;
        input.is_literal = is_literal;
    }
}

/// Extract the inputs and outputs a class declares through its members.
pub fn extract_inputs_outputs<'a>(
    class: &oxc_ast::ast::Class<'a>,
    angular_imports: &crate::analyzer::imports::AngularImports,
    semantic: &Semantic<'a>,
    eval: &EvalInput<'a, '_>,
) -> MemberIo {
    let ctx = ExtractContext {
        angular_imports,
        semantic,
        eval,
    };
    let mut out = MemberIo::default();
    let mut static_coerced = Vec::new();
    let class_name = class.id.as_ref().map(|id| id.name.as_str());

    for element in &class.body.body {
        let fields_start = out.fields.len();
        let pending_start = out.pending_options.len();
        let (prop_name, is_static, declaration_span) = match element {
            oxc_ast::ast::ClassElement::PropertyDefinition(prop) => {
                let Some(prop_name) =
                    super::utils::class_member_name(&prop.key).map(|n| n.into_owned())
                else {
                    continue;
                };

                if !prop.computed && prop.r#static && prop_name.starts_with("ngAcceptInputType_") {
                    static_coerced.push(prop_name["ngAcceptInputType_".len()..].to_string());
                }

                process_decorators(
                    &prop.decorators,
                    Some(prop),
                    &prop_name,
                    &prop.key,
                    prop.accessibility,
                    prop.readonly,
                    prop.r#static,
                    Some(prop.span),
                    fields_start,
                    &ctx,
                    &mut out,
                );
                let declaration_span = prop.value.as_ref().map_or(prop.span, GetSpan::span);
                (prop_name, prop.r#static, declaration_span)
            }
            oxc_ast::ast::ClassElement::MethodDefinition(method) => {
                let Some(prop_name) = extract_property_key(&method.key).map(|n| n.into_owned())
                else {
                    continue;
                };

                process_decorators(
                    &method.decorators,
                    None,
                    &prop_name,
                    &method.key,
                    method.accessibility,
                    false,
                    method.r#static,
                    Some(method.span),
                    fields_start,
                    &ctx,
                    &mut out,
                );
                (prop_name, method.r#static, method.span)
            }
            oxc_ast::ast::ClassElement::AccessorProperty(acc) => {
                let Some(prop_name) = extract_property_key(&acc.key).map(|n| n.into_owned()) else {
                    continue;
                };

                process_decorators(
                    &acc.decorators,
                    None,
                    &prop_name,
                    &acc.key,
                    acc.accessibility,
                    false,
                    acc.r#static,
                    Some(acc.span),
                    fields_start,
                    &ctx,
                    &mut out,
                );
                (prop_name, acc.r#static, acc.span)
            }
            _ => continue,
        };

        if is_static {
            out.static_members.push(prop_name.clone());
            reject_static_member_io(
                &prop_name,
                class_name,
                element.span(),
                declaration_span,
                fields_start,
                pending_start,
                &mut out,
            );
        }
    }

    for field in static_coerced {
        out.fields.push(AngularField::InputCoercion(field));
    }
    out
}

fn reject_static_member_io(
    prop_name: &str,
    class_name: Option<&str>,
    member_span: oxc_span::Span,
    declaration_span: oxc_span::Span,
    fields_start: usize,
    pending_start: usize,
    out: &mut MemberIo,
) {
    let mut declares_input = false;
    let mut output_anchor = None;
    for field in out.fields.drain(fields_start..) {
        match field {
            AngularField::Input(_) => {
                declares_input = true;
            }
            AngularField::Output(output) => {
                output_anchor = Some(output.decorator_span.unwrap_or(declaration_span));
            }
            _ => {}
        }
    }
    out.pending_options.truncate(pending_start);

    if declares_input {
        let class_name = class_name.unwrap_or_default();
        out.issues.push(ValueIssue::declared_on_static_member(
            member_span,
            format!(
                "Input \"{prop_name}\" is incorrectly declared as static member of \"{class_name}\"."
            ),
        ));
    } else if let Some(anchor) = output_anchor {
        out.issues.push(ValueIssue::declared_on_static_member(
            anchor,
            "Output is incorrectly declared on a static class member.",
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use oxc_semantic::SemanticBuilder;

    struct TestExtracted {
        inputs: Vec<InputData>,
        outputs: Vec<OutputData>,
        coerced: Vec<String>,
        pending: Vec<MemberIoOptions>,
        issues: Vec<ValueIssue>,
    }

    use oxc_allocator::Allocator;
    use oxc_parser::Parser;
    use oxc_span::SourceType;

    fn parse_class(source_text: &str) -> TestExtracted {
        let allocator = Allocator::default();
        let source_type = SourceType::default().with_typescript(true);
        let ret = Parser::new(&allocator, source_text, source_type).parse();
        let semantic_ret = SemanticBuilder::new()
            .with_build_nodes(true)
            .build(&ret.program);
        let semantic = semantic_ret.semantic;
        let angular_imports =
            crate::analyzer::imports::extract_angular_imports(&ret.module_record, &semantic, false);
        let import_map = crate::analyzer::extract_import_map(&ret.module_record);
        let env = crate::evaluator::ResolvedEnv::new();
        let interner = crate::query::FileIdInterner::new();
        let eval = EvalInput {
            semantic: &semantic,
            file: interner.intern_path("/test/file.ts"),
            import_map: &import_map,
            mode: crate::evaluator::EvalMode::Syntax,
            env: &env,
            foreign: crate::analyzer::resolvers::angular_foreign_resolvers(),
        };

        let mut inputs = Vec::new();
        let mut outputs = Vec::new();
        let mut coerced = Vec::new();
        let mut pending = Vec::new();
        let mut issues = Vec::new();

        for stmt in &ret.program.body {
            if let oxc_ast::ast::Statement::ClassDeclaration(class_decl) = stmt {
                let res = extract_inputs_outputs(class_decl, &angular_imports, &semantic, &eval);
                pending.extend(res.pending_options);
                issues.extend(res.issues);
                for field in res.fields {
                    match field {
                        AngularField::Input(i) => inputs.push(i),
                        AngularField::Output(o) => outputs.push(o),
                        AngularField::InputCoercion(name) => coerced.push(name),
                        _ => {}
                    }
                }
            }
        }

        TestExtracted {
            inputs,
            outputs,
            coerced,
            pending,
            issues,
        }
    }

    #[test]
    fn test_extract_inputs_outputs_from_properties() {
        let source = r#"import {Input, Output} from '@angular/core';
        class TestComponent {
            @Input() simpleInput: string;
            @Input('alias') aliasedInput: string;
            @Input({ required: true, alias: 'reqAlias' }) configInput: string;
            @Input({ transform: (v: boolean) => !v }) transformInput: boolean;


            @Output() simpleOutput = new EventEmitter();
            @Output('outAlias') aliasedOutput = new EventEmitter();
        }
        "#;

        let ext = parse_class(source);
        let inputs = ext.inputs;
        let outputs = ext.outputs;

        assert_eq!(inputs.len(), 4);
        assert_eq!(inputs[0].name, "simpleInput");
        assert_eq!(inputs[0].alias, None);
        assert!(!inputs[0].required);

        assert_eq!(inputs[1].name, "aliasedInput");
        assert_eq!(inputs[1].alias.as_deref(), Some("alias"));

        assert_eq!(inputs[2].name, "configInput");
        assert_eq!(inputs[2].alias.as_deref(), Some("reqAlias"));
        assert!(inputs[2].required);

        assert_eq!(inputs[3].name, "transformInput");
        let tt = inputs[3].transform.as_ref().unwrap();
        let (type_span, value_span) = match tt {
            TransformData::Type {
                type_span,
                value_span,
            } => (type_span, value_span),
            TransformData::Expression(s) => (s, s),
        };
        assert!(matches!(tt, TransformData::Type { .. }));
        assert_eq!(
            &source[type_span.start as usize..type_span.end as usize],
            "boolean"
        );
        assert_eq!(
            &source[value_span.start as usize..value_span.end as usize],
            "(v: boolean) => !v"
        );

        assert_eq!(outputs.len(), 2);
        assert_eq!(outputs[0].name, "simpleOutput");
        assert_eq!(outputs[0].alias, None);

        assert_eq!(outputs[1].name, "aliasedOutput");
        assert_eq!(outputs[1].alias.as_deref(), Some("outAlias"));
    }

    #[test]
    fn test_extract_inputs_outputs_from_methods_and_accessors() {
        let source = r#"import {Input, Output} from '@angular/core';
        class TestComponent {
            @Input()
            set routerLink(commands: any[] | string | null | undefined) {}

            @Input('rtAlias')
            set aliasedLink(val: string) {}

            @Output()
            get activeStateChange() { return this._output; }

            @Input() accessor myAccessorProp: string;
        }
        "#;

        let ext = parse_class(source);
        let inputs = ext.inputs;
        let outputs = ext.outputs;

        assert_eq!(inputs.len(), 3);
        assert_eq!(inputs[0].name, "routerLink");
        assert_eq!(inputs[0].alias, None);

        assert_eq!(inputs[1].name, "aliasedLink");
        assert_eq!(inputs[1].alias.as_deref(), Some("rtAlias"));

        assert_eq!(inputs[2].name, "myAccessorProp");

        assert_eq!(outputs.len(), 1);
        assert_eq!(outputs[0].name, "activeStateChange");
    }

    #[test]
    fn test_extract_signal_inputs_outputs() {
        let source = r#"
        import { input, model, output } from '@angular/core';
        class SignalComponent {
            name = input<string>('World');
            aliasObj = input(123, { alias: 'inputAlias' });
            req = input.required<number>();
            reqAlias = input.required<string>({ alias: 'reqInputAlias' });

            submitted = output<string>();
            aliasedOut = output<void>({ alias: 'outLimit' });

            val = model(0);
            checked = model(false, { alias: 'isChecked' });
            reqModel = model.required<string>();
            reqModelAlias = model.required<number>({ alias: 'reqModelAlias' });
        }
        "#;

        let ext = parse_class(source);
        let inputs = ext.inputs;
        let outputs = ext.outputs;

        assert_eq!(inputs.len(), 8);

        assert_eq!(inputs[0].name, "name");
        assert!(inputs[0].is_signal);
        assert!(!inputs[0].required);
        assert_eq!(inputs[0].alias, None);

        assert_eq!(inputs[1].name, "aliasObj");
        assert_eq!(inputs[1].alias.as_deref(), Some("inputAlias"));

        assert_eq!(inputs[2].name, "req");
        assert!(inputs[2].required);

        assert_eq!(inputs[3].name, "reqAlias");
        assert!(inputs[3].required);
        assert_eq!(inputs[3].alias.as_deref(), Some("reqInputAlias"));

        assert_eq!(inputs[4].name, "val");
        assert!(inputs[4].is_signal);

        assert_eq!(inputs[5].name, "checked");
        assert_eq!(inputs[5].alias.as_deref(), Some("isChecked"));

        assert_eq!(inputs[6].name, "reqModel");
        assert!(inputs[6].required);

        assert_eq!(inputs[7].name, "reqModelAlias");
        assert_eq!(inputs[7].alias.as_deref(), Some("reqModelAlias"));

        assert_eq!(outputs.len(), 6);

        assert_eq!(outputs[0].name, "submitted");
        assert_eq!(outputs[0].alias, None);

        assert_eq!(outputs[1].name, "aliasedOut");
        assert_eq!(outputs[1].alias.as_deref(), Some("outLimit"));

        assert_eq!(outputs[2].name, "val");
        assert_eq!(outputs[2].alias.as_deref(), Some("valChange"));

        assert_eq!(outputs[3].name, "checked");
        assert_eq!(outputs[3].alias.as_deref(), Some("isCheckedChange"));

        assert_eq!(outputs[4].name, "reqModel");
        assert_eq!(outputs[4].alias.as_deref(), Some("reqModelChange"));

        assert_eq!(outputs[5].name, "reqModelAlias");
        assert_eq!(outputs[5].alias.as_deref(), Some("reqModelAliasChange"));
    }

    #[test]
    fn test_extract_output_from_observable() {
        let source = r#"
        import { outputFromObservable } from '@angular/core/rxjs-interop';
        class ObservableOutputComponent {
            basic = outputFromObservable(myObs);
            aliased = outputFromObservable(myObs, { alias: 'customAlias' });
        }
        "#;

        let ext = parse_class(source);
        let outputs = ext.outputs;

        assert_eq!(outputs.len(), 2);
        assert_eq!(outputs[0].name, "basic");
        assert_eq!(outputs[0].alias, None);

        assert_eq!(outputs[1].name, "aliased");
        assert_eq!(outputs[1].alias.as_deref(), Some("customAlias"));
    }

    #[test]
    fn test_extract_inputs_outputs_without_parens() {
        let source = r#"import {Input, Output} from '@angular/core';
        class NoParensComponent {
            @Input inputNoParens: string;
            @Output outputNoParens = new EventEmitter();
        }
        "#;

        let ext = parse_class(source);
        let inputs = ext.inputs;
        let outputs = ext.outputs;

        assert_eq!(inputs.len(), 1, "Should detect @Input without parens");
        assert_eq!(inputs[0].name, "inputNoParens");

        assert_eq!(outputs.len(), 1, "Should detect @Output without parens");
        assert_eq!(outputs[0].name, "outputNoParens");
    }

    #[test]
    fn test_extract_signal_inputs_initial_value_object() {
        let source = r#"
        import { input } from '@angular/core';
        class InitialValueComponent {
            // Single object arg is the initial value, not options.
            state = input({ alias: 'internal', count: 0 });
            correct = input({ count: 0 }, { alias: 'external' });
        }
        "#;

        let ext = parse_class(source);
        let inputs = ext.inputs;

        assert_eq!(inputs.len(), 2);

        assert_eq!(inputs[0].name, "state");
        assert_eq!(inputs[0].alias, None);

        assert_eq!(inputs[1].name, "correct");
        assert_eq!(inputs[1].alias.as_deref(), Some("external"));
    }

    #[test]
    fn test_extract_options_with_template_literal() {
        let source = r#"
        import { input, Input } from '@angular/core';
        class TemplateLiteralComponent {
            input1 = input(0, { alias: `tmplAlias` });
            @Input(`decAlias`) input2: string;
        }
        "#;

        let ext = parse_class(source);
        let inputs = ext.inputs;

        assert_eq!(inputs.len(), 2);
        assert_eq!(inputs[0].alias.as_deref(), Some("tmplAlias"));
        assert_eq!(inputs[1].alias.as_deref(), Some("decAlias"));
    }
    #[test]
    fn test_extract_string_literal_property_keys() {
        let source = r#"import {Input} from '@angular/core';
        class LiteralKeysComponent {
            @Input() 'stringLiteral'!: string;
            @Input() 123!: number;
        }
        "#;

        let ext = parse_class(source);
        let literal_inputs: Vec<String> = ext
            .inputs
            .iter()
            .filter(|i| i.is_literal)
            .map(|i| i.name.clone())
            .collect();
        assert_eq!(literal_inputs, vec!["stringLiteral"]);
    }

    #[test]
    fn test_extract_coerced_input_fields() {
        let source = r#"
        import { input, Input } from '@angular/core';
        class CoercedComponent {
            @Input() noTransform: string;
            @Input({ transform: booleanAttribute }) withTransform: boolean;

            static ngAcceptInputType_staticCoerced: string | boolean;
            @Input() staticCoerced: string;

            static ngAcceptInputType_signalField: string | number;
            signalField = input<number>(0);

            signalWithTransform = input(false, { transform: booleanAttribute });
        }
        "#;

        let ext = parse_class(source);
        let mut coerced: Vec<String> = ext
            .coerced
            .into_iter()
            .filter(|name| ext.inputs.iter().any(|i| &i.name == name && !i.is_signal))
            .collect();
        let coerced_transforms: Vec<String> = ext
            .inputs
            .iter()
            .filter(|i| !i.is_signal && i.transform.is_some())
            .map(|i| i.name.clone())
            .collect();
        coerced.extend(coerced_transforms);
        coerced.sort();
        let mut expected = vec!["staticCoerced", "withTransform"];
        expected.sort();
        assert_eq!(coerced, expected);
    }

    #[test]
    fn test_extract_restricted_input_fields() {
        let source = r#"import {Input} from '@angular/core';
        class RestrictedComponent {
            @Input() private privateField: string;
            @Input() protected protectedField: string;
            @Input() readonly readonlyField: string;

            @Input() private set privateSetter(v: string) {}
            @Input() protected set protectedSetter(v: string) {}

            @Input() publicField: string;
            @Input() set publicSetter(v: string) {}

            @Input() private accessor privateAccessor: string;
        }
        "#;

        let ext = parse_class(source);
        let mut restricted: Vec<String> = ext
            .inputs
            .iter()
            .filter(|i| i.is_restricted)
            .map(|i| i.name.clone())
            .collect();
        restricted.sort();
        let mut expected = vec![
            "privateAccessor",
            "privateField",
            "privateSetter",
            "protectedField",
            "protectedSetter",
            "readonlyField",
        ];
        expected.sort();
        assert_eq!(restricted, expected);
    }

    #[test]
    fn test_extract_transform_type_variations() {
        let source = r#"
        import { input, Input } from '@angular/core';
        class TransformTests {
            @Input({ transform: (v) => v }) noType: any;
            @Input({ transform: (v: string | number) => v }) unionType: any;
            @Input({ transform: function(v: boolean[]) { return v; } }) funcExpr: any;
            @Input({ transform: booleanAttribute }) identifier: any;

            sigNoType = input(null, { transform: (v) => v });
            sigUnionType = input(null, { transform: (v: 'a' | 'b') => v });
            sigFuncExpr = input(null, { transform: function(v: {a: string}) { return v; } });
        }
        "#;

        let ext = parse_class(source);
        let inputs = ext.inputs;
        assert_eq!(inputs.len(), 7);

        assert_eq!(inputs[0].name, "noType");
        let nt = inputs[0].transform.as_ref().unwrap();
        let TransformData::Type {
            type_span,
            value_span,
        } = nt
        else {
            panic!("Expected Type variant")
        };
        assert!(type_span.is_empty());
        assert_eq!(
            &source[value_span.start as usize..value_span.end as usize],
            "(v) => v"
        );

        assert_eq!(inputs[1].name, "unionType");
        let ut = inputs[1].transform.as_ref().unwrap();
        let TransformData::Type {
            type_span,
            value_span,
        } = ut
        else {
            panic!("Expected Type variant")
        };
        assert_eq!(
            &source[type_span.start as usize..type_span.end as usize],
            "string | number"
        );
        assert_eq!(
            &source[value_span.start as usize..value_span.end as usize],
            "(v: string | number) => v"
        );

        assert_eq!(inputs[2].name, "funcExpr");
        let fe = inputs[2].transform.as_ref().unwrap();
        let TransformData::Type {
            type_span,
            value_span,
        } = fe
        else {
            panic!("Expected Type variant")
        };
        assert_eq!(
            &source[type_span.start as usize..type_span.end as usize],
            "boolean[]"
        );
        assert_eq!(
            &source[value_span.start as usize..value_span.end as usize],
            "function(v: boolean[]) { return v; }"
        );

        assert_eq!(inputs[3].name, "identifier");
        let id = inputs[3].transform.as_ref().unwrap();
        let TransformData::Expression(span) = id else {
            panic!("Expected Expression variant")
        };
        assert_eq!(
            &source[span.start as usize..span.end as usize],
            "booleanAttribute"
        );

        assert_eq!(inputs[4].name, "sigNoType");
        assert!(inputs[4].transform.is_none());

        assert_eq!(inputs[5].name, "sigUnionType");
        let sut = inputs[5].transform.as_ref().unwrap();
        let TransformData::Type {
            type_span,
            value_span,
        } = sut
        else {
            panic!("Expected Type variant")
        };
        assert_eq!(
            &source[type_span.start as usize..type_span.end as usize],
            "'a' | 'b'"
        );
        assert_eq!(
            &source[value_span.start as usize..value_span.end as usize],
            "(v: 'a' | 'b') => v"
        );

        assert_eq!(inputs[6].name, "sigFuncExpr");
        let sfe = inputs[6].transform.as_ref().unwrap();
        let TransformData::Type {
            type_span,
            value_span,
        } = sfe
        else {
            panic!("Expected Type variant")
        };
        assert_eq!(
            &source[type_span.start as usize..type_span.end as usize],
            "{a: string}"
        );
        assert_eq!(
            &source[value_span.start as usize..value_span.end as usize],
            "function(v: {a: string}) { return v; }"
        );
    }

    #[test]
    fn test_member_decorator_arguments_are_evaluated() {
        let source = r#"import {Input, Output, EventEmitter} from '@angular/core';
        import {REMOTE_ALIAS} from './remote';
        const ALIAS = 'local' + 'Alias';
        const OPTIONS = {alias: 'optionsAlias', required: true};
        class TestComponent {
            @Input(ALIAS) viaConstant: string;
            @Input(OPTIONS) viaOptionsConstant: string;
            @Input({alias: ALIAS, required: true}) viaLiteralOptions: string;
            @Input(REMOTE_ALIAS) viaImport: string;
            @Output(ALIAS) event = new EventEmitter();
            @Input(42) wrongShape: string;
        }
        "#;

        let ext = parse_class(source);
        let aliases: Vec<(&str, Option<&str>, bool)> = ext
            .inputs
            .iter()
            .map(|i| (i.name.as_str(), i.alias.as_deref(), i.required))
            .collect();
        assert_eq!(
            aliases,
            vec![
                ("viaConstant", Some("localAlias"), false),
                ("viaOptionsConstant", Some("optionsAlias"), true),
                ("viaLiteralOptions", Some("localAlias"), true),
                // Waits for Stage 2, which can follow the import.
                ("viaImport", None, false),
                ("wrongShape", None, false),
            ]
        );
        assert_eq!(ext.outputs[0].alias.as_deref(), Some("localAlias"));

        assert_eq!(ext.pending.len(), 1);
        assert_eq!(ext.pending[0].member, "viaImport");
        assert_eq!(ext.pending[0].kind, IoKind::Input);

        let messages: Vec<&str> = ext.issues.iter().map(|i| i.message.as_str()).collect();
        assert_eq!(
            messages,
            vec!["@Input decorator argument must resolve to a string or an object literal\n  Value is of type 'number'."]
        );
    }

    #[test]
    fn test_io_decorator_arity_issues() {
        let source = r#"import {Input, Output, Input as NgInput} from '@angular/core';
        class TestComponent {
            @Input('name', 'invalid-extra-arg') tooManyInput: string;
            @NgInput('a', 'b', 'c') aliased: string;
            @Output('name', 'invalid-extra-arg') tooManyOutput = new EventEmitter();
            @Input('ok') fine: string;
        }
        "#;

        let ext = parse_class(source);
        assert_eq!(
            ext.inputs
                .iter()
                .map(|i| i.name.as_str())
                .collect::<Vec<_>>(),
            vec!["fine"]
        );
        assert!(ext.outputs.is_empty());
        let issues: Vec<(crate::ErrorCode, &str, &str)> = ext
            .issues
            .iter()
            .map(|i| {
                (
                    i.code,
                    i.message.as_str(),
                    &source[i.span.start as usize..i.span.end as usize],
                )
            })
            .collect();
        assert_eq!(
            issues,
            vec![
                (
                    crate::ErrorCode::DECORATOR_ARITY_WRONG,
                    "@Input can have at most one argument, got 2 argument(s)",
                    "@Input('name', 'invalid-extra-arg')"
                ),
                (
                    crate::ErrorCode::DECORATOR_ARITY_WRONG,
                    "@NgInput can have at most one argument, got 3 argument(s)",
                    "@NgInput('a', 'b', 'c')"
                ),
                (
                    crate::ErrorCode::DECORATOR_ARITY_WRONG,
                    "@Output can have at most one argument, got 2 argument(s)",
                    "@Output('name', 'invalid-extra-arg')"
                ),
            ]
        );
    }

    #[test]
    fn test_static_member_io_issues() {
        let source = r#"import {Input, Output, input, output, model} from '@angular/core';
        class TestDir {
            @Input() static someInput: string = '';
            static signalInput = input<string>();
            @Output() static someOutput = new EventEmitter();
            static signalOutput = output<string>();
            static someModel = model(0);
            @Input() fine: string;
        }
        "#;

        let ext = parse_class(source);
        assert_eq!(
            ext.inputs
                .iter()
                .map(|i| i.name.as_str())
                .collect::<Vec<_>>(),
            vec!["fine"]
        );
        assert!(ext.outputs.is_empty());
        let issues: Vec<(crate::ErrorCode, &str, &str)> = ext
            .issues
            .iter()
            .map(|i| {
                (
                    i.code,
                    i.message.as_str(),
                    &source[i.span.start as usize..i.span.end as usize],
                )
            })
            .collect();
        assert_eq!(
            issues,
            vec![
                (
                    crate::ErrorCode::INCORRECTLY_DECLARED_ON_STATIC_MEMBER,
                    "Input \"someInput\" is incorrectly declared as static member of \"TestDir\".",
                    "@Input() static someInput: string = '';"
                ),
                (
                    crate::ErrorCode::INCORRECTLY_DECLARED_ON_STATIC_MEMBER,
                    "Input \"signalInput\" is incorrectly declared as static member of \"TestDir\".",
                    "static signalInput = input<string>();"
                ),
                (
                    crate::ErrorCode::INCORRECTLY_DECLARED_ON_STATIC_MEMBER,
                    "Output is incorrectly declared on a static class member.",
                    "@Output()"
                ),
                (
                    crate::ErrorCode::INCORRECTLY_DECLARED_ON_STATIC_MEMBER,
                    "Output is incorrectly declared on a static class member.",
                    "output<string>()"
                ),
                (
                    crate::ErrorCode::INCORRECTLY_DECLARED_ON_STATIC_MEMBER,
                    "Input \"someModel\" is incorrectly declared as static member of \"TestDir\".",
                    "static someModel = model(0);"
                ),
            ]
        );
    }

    #[test]
    fn test_signal_options_are_not_evaluated() {
        // ngtsc's `parseAndValidateInputAndOutputOptions` requires literals here rather than
        // evaluating them, so neither a constant alias nor a constant options object is read.
        let source = r#"import {input, output} from '@angular/core';
        const ALIAS = 'constantAlias';
        const OPTIONS = {alias: 'optionsAlias'};
        class TestComponent {
            viaConstant = input(0, {alias: ALIAS});
            viaOptionsConstant = input(0, OPTIONS);
            literal = output({alias: 'literalAlias'});
        }
        "#;

        let ext = parse_class(source);
        assert!(ext.inputs.is_empty(), "{:?}", ext.inputs);
        assert_eq!(ext.outputs[0].alias.as_deref(), Some("literalAlias"));

        let messages: Vec<&str> = ext.issues.iter().map(|i| i.message.as_str()).collect();
        assert_eq!(
            messages,
            vec![
                "Alias needs to be a string that is statically analyzable.",
                "Argument needs to be an object literal that is statically analyzable.",
            ]
        );
    }

    #[test]
    fn test_duplicate_input_output_decorator_issues() {
        let source = r#"
        import * as core from '@angular/core';
        import {
            Input, Input as MyInput,
            Output, Output as MyOutput,
            input, output, model,
        } from '@angular/core';
        import {Input as CustomInput, Output as CustomOutput} from './custom';

        class TestComponent {
            @Input({required: true})
            @Input()
            dupInput: string;

            @Input('a')
            @Input('b')
            @Input('c')
            tripleInput: string;

            @Input('a', 'extra')
            @MyInput('aliased')
            aliasedWithArityOnFirst: string;

            @core.Input()
            @core.Input('ns')
            namespacedInput: string;

            @Input
            @Input('uncalled')
            uncalledInput: string;

            @Input()
            @CustomInput()
            @Input('interleaved')
            interleavedInput: string;

            @Input()
            @Input('on-get')
            get dupGetter(): string { return ''; }

            @Input()
            @Input('on-acc')
            accessor dupAccessor: string;

            @Input()
            @Input('sig-in')
            dupWithSignalInput = input<string>();

            @Input()
            @Input('static-in')
            static dupStaticInput: string = '';

            @Output()
            @Output('dup-out')
            dupOutput = new EventEmitter();

            @Output()
            @MyOutput('aliased-out')
            aliasedOutput = new EventEmitter();

            @Output()
            @Output('sig-out')
            dupWithSignalOutput = output<void>();

            @Output()
            @Output('model-out')
            dupWithModel = model<string>();

            @Output()
            @Output('static-out')
            static dupStaticOutput = new EventEmitter();

            @Input()
            @Input('both-in')
            @Output()
            @Output('both-out')
            bothDup: any;

            // Valid cases that must remain allowed:
            @Input()
            @Output()
            inputAndOutput: any;

            @Input()
            @CustomInput()
            withCustomInput: string;

            @Output()
            @CustomOutput()
            withCustomOutput = new EventEmitter();

            @Input()
            get okGetter(): string { return ''; }
            set okGetter(_v: string) {}
        }
        "#;

        let ext = parse_class(source);
        assert!(ext.pending.is_empty(), "{:?}", ext.pending);
        assert_eq!(
            ext.inputs
                .iter()
                .map(|i| i.name.as_str())
                .collect::<Vec<_>>(),
            vec!["inputAndOutput", "withCustomInput", "okGetter"]
        );
        assert_eq!(
            ext.outputs
                .iter()
                .map(|o| o.name.as_str())
                .collect::<Vec<_>>(),
            vec!["inputAndOutput", "withCustomOutput"]
        );

        let issues: Vec<(crate::ErrorCode, &str, &str)> = ext
            .issues
            .iter()
            .map(|i| {
                (
                    i.code,
                    i.message.as_str(),
                    &source[i.span.start as usize..i.span.end as usize],
                )
            })
            .collect();
        let dup_in = "Cannot apply @Input decorator more than once on the same class member";
        let dup_out = "Cannot apply @Output decorator more than once on the same class member";
        assert_eq!(
            issues,
            vec![
                (crate::ErrorCode::DECORATOR_COLLISION, dup_in, "@Input()"),
                (crate::ErrorCode::DECORATOR_COLLISION, dup_in, "@Input('b')"),
                (
                    crate::ErrorCode::DECORATOR_COLLISION,
                    dup_in,
                    "@MyInput('aliased')"
                ),
                (
                    crate::ErrorCode::DECORATOR_COLLISION,
                    dup_in,
                    "@core.Input('ns')"
                ),
                (
                    crate::ErrorCode::DECORATOR_COLLISION,
                    dup_in,
                    "@Input('uncalled')"
                ),
                (
                    crate::ErrorCode::DECORATOR_COLLISION,
                    dup_in,
                    "@Input('interleaved')"
                ),
                (
                    crate::ErrorCode::DECORATOR_COLLISION,
                    dup_in,
                    "@Input('on-get')"
                ),
                (
                    crate::ErrorCode::DECORATOR_COLLISION,
                    dup_in,
                    "@Input('on-acc')"
                ),
                (
                    crate::ErrorCode::DECORATOR_COLLISION,
                    dup_in,
                    "@Input('sig-in')"
                ),
                (
                    crate::ErrorCode::DECORATOR_COLLISION,
                    dup_in,
                    "@Input('static-in')"
                ),
                (
                    crate::ErrorCode::DECORATOR_COLLISION,
                    dup_out,
                    "@Output('dup-out')"
                ),
                (
                    crate::ErrorCode::DECORATOR_COLLISION,
                    dup_out,
                    "@MyOutput('aliased-out')"
                ),
                (
                    crate::ErrorCode::DECORATOR_COLLISION,
                    dup_out,
                    "@Output('sig-out')"
                ),
                (
                    crate::ErrorCode::DECORATOR_COLLISION,
                    dup_out,
                    "@Output('model-out')"
                ),
                (
                    crate::ErrorCode::DECORATOR_COLLISION,
                    dup_out,
                    "@Output('static-out')"
                ),
                (
                    crate::ErrorCode::DECORATOR_COLLISION,
                    dup_in,
                    "@Input('both-in')"
                ),
            ]
        );
    }

    #[test]
    fn test_duplicate_output_preserves_input_validation_order() {
        let source = r#"
        import { Input, Output, input, model, output } from '@angular/core';

        class TestDirective {
            @Output() @Output('dup-priv') private privIn = input<string>();
            @Output() @Output('dup-stat') static statIn = input<string>();
            @Input() @Output() @Output('dup-model') modelIn = model<string>();
            @Input(42) @Output() @Output('dup-bad') badIn: any;
            @Output() @Output('dup-out') private privOut = output<void>();
        }
        "#;

        let ext = parse_class(source);
        let issues: Vec<(crate::ErrorCode, &str)> = ext
            .issues
            .iter()
            .map(|i| {
                (
                    i.code,
                    &source[i.span.start as usize..i.span.end as usize],
                )
            })
            .collect();
        assert_eq!(
            issues,
            vec![
                (crate::ErrorCode::INITIALIZER_API_DISALLOWED_MEMBER_VISIBILITY, "input<string>()"),
                (
                    crate::ErrorCode::INCORRECTLY_DECLARED_ON_STATIC_MEMBER,
                    "@Output() @Output('dup-stat') static statIn = input<string>();"
                ),
                (crate::ErrorCode::INITIALIZER_API_WITH_DISALLOWED_DECORATOR, "@Input()"),
                (crate::ErrorCode::VALUE_HAS_WRONG_TYPE, "@Input(42)"),
                (crate::ErrorCode::DECORATOR_COLLISION, "@Output('dup-out')"),
            ]
        );
    }
}
