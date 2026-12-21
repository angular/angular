//! Shared parsing utility functions for extracting values from AST expressions.

use oxc_ast::ast::{
    Argument, BindingPattern, Declaration, Decorator, Expression, IdentifierReference, Program,
    PropertyKey, Statement, TSQualifiedName, TSTypeName,
};
use oxc_ast::{AstKind, StaticPropertyName};
use oxc_semantic::{Scoping, Semantic, SymbolFlags};
use oxc_span::GetSpan;
use oxc_str::JSStr;
use oxc_syntax::module_record::{ExportEntry, ExportExportName, ModuleRecord};
use oxc_syntax::operator::BinaryOperator;
use oxc_syntax::scope::ScopeId;
use std::borrow::Cow;
use std::fmt::Write;

/// Converts an Oxc JavaScript string value into a Rust string.
///
/// Values that are valid UTF-8 are borrowed as is. Rust strings cannot represent lone
/// surrogates, so each one is encoded as U+FFFD followed by its code unit in lowercase hex
/// (e.g. `\u{FFFD}d83d`), matching how Oxc stored them before 0.155.
///
/// TODO: Decide how lone surrogates should be handled.
pub fn js_str_to_string_lossy(value: JSStr<'_>) -> Cow<'_, str> {
    if let Some(value) = value.as_str() {
        return Cow::Borrowed(value);
    }
    let mut out = String::with_capacity(value.len());
    for c in value.chars() {
        match c.to_char() {
            Some(ch) => out.push(ch),
            None => {
                let _ = write!(out, "\u{FFFD}{:04x}", c.to_u32());
            }
        }
    }
    Cow::Owned(out)
}

/// Converts a statically known property name into a Rust string. See [`js_str_to_string_lossy`].
pub fn static_property_name_to_string_lossy(name: StaticPropertyName<'_>) -> Cow<'_, str> {
    match name {
        StaticPropertyName::Borrowed(value) => js_str_to_string_lossy(value),
        StaticPropertyName::Owned(value) => Cow::Owned(value.into_string()),
    }
}

/// Recursively resolves a local identifier reference to its assigned expression.
/// Returns the original expression if it cannot be resolved or is imported from another file.
pub fn resolve_local_expression<'r, 'a>(
    expr: &'r Expression<'a>,
    semantic: &Semantic<'a>,
) -> &'r Expression<'a> {
    let Expression::Identifier(ident_ref) = expr else {
        return expr;
    };
    let Some(ref_id) = ident_ref.reference_id.get() else {
        return expr;
    };
    let scoping = semantic.scoping();
    let reference = scoping.get_reference(ref_id);
    let Some(symbol_id) = reference.symbol_id() else {
        return expr;
    };

    if scoping
        .symbol_flags(symbol_id)
        .contains(SymbolFlags::Import)
    {
        return expr;
    }

    let decl_node = semantic.symbol_declaration(symbol_id);
    let AstKind::VariableDeclarator(vd) = decl_node.kind() else {
        return expr;
    };

    // Destructuring patterns bind parts of the initializer, not the whole expression.
    let BindingPattern::BindingIdentifier(_) = &vd.id else {
        return expr;
    };

    if let Some(init_expr) = &vd.init {
        resolve_local_expression(init_expr, semantic)
    } else {
        expr
    }
}

pub fn expression_to_string(expr: &Expression) -> Option<String> {
    match expr.get_inner_expression() {
        Expression::Identifier(ident) => Some(ident.name.to_string()),
        Expression::StaticMemberExpression(member) => {
            let obj = expression_to_string(&member.object)?;
            Some(format!("{}.{}", obj, member.property.name))
        }
        _ => None,
    }
}

pub fn extract_decorator_name(decorator: &Decorator<'_>) -> Option<String> {
    let expr = match decorator.expression.get_inner_expression() {
        Expression::CallExpression(call) => call.callee.get_inner_expression(),
        other => other,
    };
    expression_to_string(expr)
}

/// The span to delete when stripping a decorator: the decorator plus any whitespace after it.
///
/// Deleting only the decorator leaves a blank line between the declaration and a JSDoc above
/// it. TypeScript then treats the JSDoc as detached and may emit it elsewhere (e.g. in a lowered
/// constructor), where tsickle leaves `@param` untyped and Closure rejects it.
pub fn decorator_removal_span(decorator: &Decorator<'_>, source_text: &str) -> oxc_span::Span {
    use oxc_syntax::identifier::is_white_space_single_line;
    use oxc_syntax::line_terminator::is_line_terminator;

    let end = decorator.span.end as usize;
    let whitespace_len: usize = source_text[end..]
        .chars()
        .take_while(|&c| is_white_space_single_line(c) || is_line_terminator(c))
        .map(char::len_utf8)
        .sum();
    oxc_span::Span::new(decorator.span.start, (end + whitespace_len) as u32)
}

/// Extract arguments from a decorator.
pub fn get_decorator_args<'a, 'b>(
    decorator: &'a Decorator<'b>,
) -> Option<&'a oxc_allocator::Vec<'a, Argument<'b>>> {
    match &decorator.expression {
        Expression::CallExpression(call) => Some(&call.arguments),
        _ => None,
    }
}

pub fn reflect_object_literal<'o, 'a>(
    obj: &'o oxc_ast::ast::ObjectExpression<'a>,
) -> impl Iterator<Item = (std::borrow::Cow<'o, str>, &'o Expression<'a>)> {
    obj.properties.iter().filter_map(|prop| {
        let oxc_ast::ast::ObjectPropertyKind::ObjectProperty(p) = prop else {
            return None;
        };
        if p.computed || p.method || p.kind != oxc_ast::ast::PropertyKind::Init {
            return None;
        }
        Some((extract_property_key(&p.key)?, &p.value))
    })
}

/// Extract a string value from a PropertyKey expression.
pub fn extract_property_key<'a>(key: &'a PropertyKey<'a>) -> Option<std::borrow::Cow<'a, str>> {
    if let Some(name) = key.static_name() {
        return Some(static_property_name_to_string_lossy(name));
    }
    match key {
        PropertyKey::Identifier(ident) => Some(std::borrow::Cow::Borrowed(ident.name.as_str())),
        _ => None,
    }
}

pub fn class_member_name<'a>(key: &'a PropertyKey<'a>) -> Option<std::borrow::Cow<'a, str>> {
    if let PropertyKey::PrivateIdentifier(ident) = key {
        return Some(std::borrow::Cow::Owned(format!("#{}", ident.name)));
    }
    extract_property_key(key)
}

/// Extract a literal string value from a StringLiteral or no-substitution TemplateLiteral expression
/// without performing partial evaluation.
pub fn extract_literal_string(expr: &Expression<'_>) -> Option<String> {
    match expr {
        Expression::StringLiteral(s) => Some(js_str_to_string_lossy(s.value).into_owned()),
        Expression::TemplateLiteral(t) if t.expressions.is_empty() => {
            let q = t.quasis.first()?;
            Some(
                q.value
                    .cooked
                    .map_or(Cow::Borrowed(q.value.raw.as_str()), js_str_to_string_lossy)
                    .into_owned(),
            )
        }
        _ => None,
    }
}

/// Extract a string value from an already resolved expression.
pub fn extract_string_resolved<'a>(
    expr: &Expression<'a>,
    semantic: &Semantic<'a>,
) -> Option<String> {
    match expr {
        Expression::StringLiteral(s) => Some(js_str_to_string_lossy(s.value).into_owned()),
        Expression::NumericLiteral(n) => Some(n.value.to_string()),
        Expression::BooleanLiteral(b) => Some(b.value.to_string()),
        Expression::NullLiteral(_) => Some("null".to_string()),
        Expression::TemplateLiteral(t) => {
            // Constant-fold template literals when all interpolated expressions resolve to
            // constant strings.
            // https://github.com/angular/angular/blob/0e16bb7/packages/compiler-cli/src/ngtsc/partial_evaluator/src/interpreter.ts#L219-L232
            let mut result = String::new();
            for (i, quasi) in t.quasis.iter().enumerate() {
                let cooked = quasi.value.cooked.map_or(
                    Cow::Borrowed(quasi.value.raw.as_str()),
                    js_str_to_string_lossy,
                );
                result.push_str(&cooked);
                if let Some(sub) = t.expressions.get(i) {
                    result.push_str(&extract_string(sub, semantic)?);
                }
            }
            Some(result)
        }
        Expression::BinaryExpression(b) if matches!(b.operator, BinaryOperator::Addition) => {
            let left = extract_string(&b.left, semantic)?;
            let right = extract_string(&b.right, semantic)?;
            Some(left + &right)
        }
        _ => None,
    }
}

/// Extract a string value from an expression.
pub fn extract_string<'a>(expr: &Expression<'a>, semantic: &Semantic<'a>) -> Option<String> {
    let resolved = resolve_local_expression(expr, semantic);
    extract_string_resolved(resolved.get_inner_expression(), semantic)
}

/// Extract a boolean value from a BooleanLiteral expression.
pub fn extract_bool<'a>(expr: &Expression<'a>, semantic: &Semantic<'a>) -> Option<bool> {
    let resolved = resolve_local_expression(expr, semantic);
    let expr = resolved.get_inner_expression();
    if let Expression::BooleanLiteral(b) = expr {
        Some(b.value)
    } else {
        None
    }
}

/// Extract an array of identifiers or member expressions as strings for schemas
pub fn extract_schemas<'a>(expr: &Expression<'a>, semantic: &Semantic<'a>) -> Option<Vec<String>> {
    let resolved = resolve_local_expression(expr, semantic);
    let expr = resolved.get_inner_expression();
    if let Expression::ArrayExpression(arr) = expr {
        let mut schemas = Vec::new();
        for elem in &arr.elements {
            match elem {
                oxc_ast::ast::ArrayExpressionElement::SpreadElement(spread) => {
                    let resolved_spread = resolve_local_expression(&spread.argument, semantic);
                    let inner_expr = resolved_spread.get_inner_expression();
                    if let Some(nested) = extract_schemas(inner_expr, semantic) {
                        schemas.extend(nested);
                    }
                }
                oxc_ast::ast::ArrayExpressionElement::Elision(_) => {}
                _ => {
                    if let Some(expr) = elem.as_expression() {
                        if let Some(name) = extract_schema_name(expr, semantic) {
                            schemas.push(name);
                        }
                    }
                }
            }
        }
        Some(schemas)
    } else {
        None
    }
}

use crate::utils::ANGULAR_CORE;

/// The import binding an identifier resolves to, as `(module specifier, imported name)`.
///
/// https://github.com/angular/angular/blob/5b525f9/packages/compiler-cli/src/ngtsc/reflection/src/typescript.ts#L131-L143
pub(crate) fn import_of_identifier<'a>(
    ident: &oxc_ast::ast::IdentifierReference<'_>,
    semantic: &Semantic<'a>,
) -> Option<(&'a str, Option<&'a str>)> {
    let ref_id = ident.reference_id.get()?;
    let scoping = semantic.scoping();
    let symbol_id = scoping.get_reference(ref_id).symbol_id()?;
    if !scoping
        .symbol_flags(symbol_id)
        .contains(SymbolFlags::Import)
    {
        return None;
    }

    let decl_node = semantic.symbol_declaration(symbol_id);
    let imported_name = match decl_node.kind() {
        AstKind::ImportSpecifier(spec) => Some(spec.imported.name().as_str()),
        AstKind::ImportNamespaceSpecifier(_) => None,
        _ => return None,
    };

    let parent = semantic.nodes().parent_node(decl_node.id());
    let AstKind::ImportDeclaration(decl) = parent.kind() else {
        return None;
    };
    Some((decl.source.value.as_str()?, imported_name))
}

/// Whether a call's callee is `@angular/core`'s `forwardRef`, reached through an import
/// binding (without following local variable aliases, matching ngtsc's syntactic helper).
/// The callee is matched as written: `tryUnwrapForwardRef` never unwraps it, so
/// `(forwardRef as any)(...)`, `(forwardRef)(...)` and `(core as any).forwardRef(...)` are
/// rejected there too.
///
/// https://github.com/angular/angular/blob/5b525f9/packages/compiler-cli/src/ngtsc/annotations/common/src/util.ts#L225-L240
fn is_angular_forward_ref_callee<'a>(callee: &Expression<'a>, semantic: &Semantic<'a>) -> bool {
    match callee {
        Expression::Identifier(ident) => {
            matches!(
                import_of_identifier(ident, semantic),
                Some((ANGULAR_CORE, Some("forwardRef")))
            )
        }
        Expression::StaticMemberExpression(member) => {
            if member.property.name.as_str() != "forwardRef" {
                return false;
            }
            // TODO(parity): ngtsc's `getFarLeftIdentifier` also walks nested property access
            // chains (`core.ns.forwardRef(...)`); we only match direct namespace member access.
            let Expression::Identifier(object) = &member.object else {
                return false;
            };
            matches!(
                import_of_identifier(object, semantic),
                Some((ANGULAR_CORE, None))
            )
        }
        _ => false,
    }
}

/// Strip parentheses and `as` casts, matching ngtsc's `unwrapExpression` (narrower than
/// [`Expression::get_inner_expression`], which also strips `!`, `<T>x`, `satisfies`, and `f<T>`).
/// https://github.com/angular/angular/blob/96b8042/packages/compiler-cli/src/ngtsc/annotations/common/src/util.ts#L176-L181
pub fn unwrap_expression<'r, 'a>(expr: &'r Expression<'a>) -> &'r Expression<'a> {
    let mut expr = expr;
    loop {
        expr = match expr {
            Expression::ParenthesizedExpression(paren) => &paren.expression,
            Expression::TSAsExpression(as_expr) => &as_expr.expression,
            _ => return expr,
        };
    }
}

/// Strip parentheses, `as` casts, and non-null assertions, matching the wrappers ngtsc's partial
/// evaluator sees through.
/// https://github.com/angular/angular/blob/96b8042/packages/compiler-cli/src/ngtsc/partial_evaluator/src/interpreter.ts#L142-L153
///
/// TODO(parity): Our evaluator's `visit_expression` uses `get_inner_expression`, which also strips
/// `<T>x`, `satisfies`, and `f<T>` where ngtsc returns `DynamicValue.fromUnsupportedSyntax`, so
/// e.g. `imports: [<any>forwardRef(() => Dep)]` resolves here but is NG1010 in ngc (verified).
/// Narrowing affects every evaluated expression, so it's a separate change.
fn unwrap_evaluated_expression<'r, 'a>(expr: &'r Expression<'a>) -> &'r Expression<'a> {
    let mut expr = expr;
    loop {
        expr = match expr {
            Expression::ParenthesizedExpression(paren) => &paren.expression,
            Expression::TSAsExpression(as_expr) => &as_expr.expression,
            Expression::TSNonNullExpression(non_null) => &non_null.expression,
            _ => return expr,
        };
    }
}

/// Unwrap `forwardRef(() => Target)` or `forwardRef(function() { return Target; })` to `Target`,
/// mirroring ngtsc's syntactic `tryUnwrapForwardRef`.
/// https://github.com/angular/angular/blob/96b8042/packages/compiler-cli/src/ngtsc/annotations/common/src/util.ts#L216-L243
pub fn unwrap_forward_ref<'r, 'a>(
    expr: &'r Expression<'a>,
    semantic: &Semantic<'a>,
) -> Option<&'r Expression<'a>> {
    unwrap_forward_ref_call(unwrap_expression(expr), semantic)
}

/// [`unwrap_forward_ref`] for positions resolved through the partial evaluator (`imports` and
/// `hostDirectives`), which also unwrap outer non-null assertions (`!`).
/// https://github.com/angular/angular/blob/96b8042/packages/compiler-cli/src/ngtsc/annotations/common/src/util.ts#L253-L268
///
/// TODO(parity): Callee is matched syntactically here rather than through the reference graph, so
/// `(forwardRef)(...)`, `(forwardRef as any)(...)` and `const fref = forwardRef;` resolve in ngc
/// but not here (verified). `ForwardRefFn` in `evaluator/foreign.rs` already handles aliasing.
/// https://github.com/angular/angular/blob/96b8042/packages/compiler-cli/src/ngtsc/annotations/common/src/util.ts#L128-L137
pub fn unwrap_forward_ref_evaluated<'r, 'a>(
    expr: &'r Expression<'a>,
    semantic: &Semantic<'a>,
) -> Option<&'r Expression<'a>> {
    unwrap_forward_ref_call(unwrap_evaluated_expression(expr), semantic)
}

fn unwrap_forward_ref_call<'r, 'a>(
    expr: &'r Expression<'a>,
    semantic: &Semantic<'a>,
) -> Option<&'r Expression<'a>> {
    let Expression::CallExpression(call) = expr else {
        return None;
    };

    if call.arguments.len() != 1 {
        return None;
    }

    let expanded = expand_forward_ref(call.arguments.first()?.as_expression()?)?;
    if !is_angular_forward_ref_callee(&call.callee, semantic) {
        return None;
    }
    Some(expanded)
}

/// Unwrap `() => X`, `() => { return X; }`, or `function () { return X; }` to `X`.
/// https://github.com/angular/angular/blob/96b8042/packages/compiler-cli/src/ngtsc/annotations/common/src/util.ts#L183-L205
pub(crate) fn expand_forward_ref<'r, 'a>(arg: &'r Expression<'a>) -> Option<&'r Expression<'a>> {
    match unwrap_expression(arg) {
        Expression::ArrowFunctionExpression(arrow) => {
            if let Some(expr) = arrow.get_expression() {
                return Some(expr);
            }
            single_return_argument(&arrow.get_function_body()?.statements)
        }
        Expression::FunctionExpression(func) => {
            single_return_argument(&func.body.as_ref()?.statements)
        }
        _ => None,
    }
}

/// Returns the argument of a lone `return <expr>;` statement.
/// https://github.com/angular/angular/blob/96b8042/packages/compiler-cli/src/ngtsc/annotations/common/src/util.ts#L192-L200
fn single_return_argument<'r, 'a>(
    statements: &'r [oxc_ast::ast::Statement<'a>],
) -> Option<&'r Expression<'a>> {
    let [oxc_ast::ast::Statement::ReturnStatement(ret_stmt)] = statements else {
        return None;
    };
    ret_stmt.argument.as_ref()
}

/// Helper to extract the actual schema name from an expression (Identifier or MemberExpression)
fn extract_schema_name<'a>(expr: &Expression<'a>, semantic: &Semantic<'a>) -> Option<String> {
    let resolved = resolve_local_expression(expr, semantic);
    let expr = resolved.get_inner_expression();
    match expr {
        Expression::Identifier(ident) => Some(ident.name.to_string()),
        Expression::StaticMemberExpression(member) => Some(member.property.name.to_string()),
        _ => None,
    }
}

fn collect_type_name_parts<'t, 'a>(
    type_name: &'t TSTypeName<'a>,
    path: &mut Vec<&'t str>,
) -> Option<&'t oxc_ast::ast::IdentifierReference<'a>> {
    match type_name {
        TSTypeName::IdentifierReference(ident) => Some(ident),
        TSTypeName::QualifiedName(qn) => {
            let leftmost = collect_type_name_parts(&qn.left, path)?;
            path.push(qn.right.name.as_str());
            Some(leftmost)
        }
        _ => None,
    }
}

fn collect_type_query_parts<'t, 'a>(
    expr_name: &'t oxc_ast::ast::TSTypeQueryExprName<'a>,
    path: &mut Vec<&'t str>,
) -> Option<&'t oxc_ast::ast::IdentifierReference<'a>> {
    match expr_name {
        oxc_ast::ast::TSTypeQueryExprName::IdentifierReference(ident) => Some(ident),
        oxc_ast::ast::TSTypeQueryExprName::QualifiedName(qn) => {
            let leftmost = collect_type_name_parts(&qn.left, path)?;
            path.push(qn.right.name.as_str());
            Some(leftmost)
        }
        _ => None,
    }
}

use crate::analyzer::class_data::TypeRefData;
use crate::analyzer::imports::{ImportKind, ImportedSymbol};
use oxc_ast_visit::Visit;
use std::collections::{HashMap, HashSet};

struct TypeRefCollector<'a, 'b, 's> {
    semantic: &'b Semantic<'a>,
    import_map: &'b HashMap<String, ImportedSymbol>,
    local_exported_names: &'b HashSet<&'s str>,
    type_param_names: &'b HashSet<&'a str>,
    type_refs: Vec<TypeRefData>,
    pub has_non_exported: bool,
}

impl<'a, 'b, 's> TypeRefCollector<'a, 'b, 's> {
    fn record_reference(
        &mut self,
        leftmost: &oxc_ast::ast::IdentifierReference<'_>,
        path: &[&str],
        span: oxc_span::Span,
    ) {
        let name = leftmost.name.as_str();

        if self.type_param_names.contains(name) {
            return;
        }

        let scoping = self.semantic.scoping();
        let Some(ref_id) = leftmost.reference_id.get() else {
            return;
        };
        let reference = scoping.get_reference(ref_id);
        let Some(symbol_id) = reference.symbol_id() else {
            return;
        };
        let flags = scoping.symbol_flags(symbol_id);

        if flags.contains(SymbolFlags::TypeParameter) {
            return;
        }

        if self.import_map.contains_key(name)
            || flags.contains(SymbolFlags::Import)
            || flags.contains(SymbolFlags::TypeImport)
        {
            let symbol_name = scoping.symbol_name(symbol_id);
            if let Some(imported) = self
                .import_map
                .get(symbol_name)
                .or_else(|| self.import_map.get(name))
            {
                let (full_name, symbol) = if path.is_empty() {
                    let symbol = match &imported.kind {
                        ImportKind::Named(orig_name) => orig_name.clone(),
                        ImportKind::Default => "default".to_string(),
                        ImportKind::Namespace => name.to_string(),
                    };
                    (name.to_string(), symbol)
                } else {
                    let path_str = path.join(".");
                    let symbol = match &imported.kind {
                        ImportKind::Namespace => path_str.clone(),
                        ImportKind::Named(orig_name) => format!("{}.{}", orig_name, path_str),
                        ImportKind::Default => format!("default.{}", path_str),
                    };
                    (format!("{}.{}", name, path_str), symbol)
                };
                self.type_refs.push(TypeRefData {
                    span,
                    name: full_name,
                    module_specifier: imported.source.clone(),
                    symbol,
                });
                return;
            }
        }

        if self.local_exported_names.contains(name) {
            let full_name = if path.is_empty() {
                name.to_string()
            } else {
                format!("{}.{}", name, path.join("."))
            };
            self.type_refs.push(TypeRefData {
                span,
                name: full_name.clone(),
                module_specifier: String::new(),
                symbol: full_name,
            });
            return;
        }

        self.has_non_exported = true;
    }
}

impl<'a, 'b, 's> Visit<'a> for TypeRefCollector<'a, 'b, 's> {
    fn visit_ts_type_reference(&mut self, type_ref: &oxc_ast::ast::TSTypeReference<'a>) {
        let mut path = Vec::new();
        if let Some(leftmost) = collect_type_name_parts(&type_ref.type_name, &mut path) {
            self.record_reference(leftmost, &path, type_ref.type_name.span());
        }
        oxc_ast_visit::walk::walk_ts_type_reference(self, type_ref);
    }

    fn visit_ts_type_query(&mut self, type_query: &oxc_ast::ast::TSTypeQuery<'a>) {
        let mut path = Vec::new();
        if let Some(leftmost) = collect_type_query_parts(&type_query.expr_name, &mut path) {
            self.record_reference(leftmost, &path, type_query.expr_name.span());
        }
        oxc_ast_visit::walk::walk_ts_type_query(self, type_query);
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ExtractedTypeParameters {
    pub params: Vec<crate::analyzer::class_data::TypeParameterData>,
    pub has_non_exported_bounds: bool,
}

/// Extract type parameters from a class declaration or signature.
pub fn extract_type_parameters<'a>(
    type_parameters: &Option<oxc_allocator::Box<oxc_ast::ast::TSTypeParameterDeclaration<'a>>>,
    semantic: &Semantic<'a>,
    import_map: Option<&HashMap<String, ImportedSymbol>>,
    local_exported_names: Option<&HashSet<&str>>,
) -> Option<ExtractedTypeParameters> {
    let tp = type_parameters.as_ref()?;
    let empty_set = HashSet::new();
    let empty_map = HashMap::new();

    let type_param_names: HashSet<&'a str> =
        tp.params.iter().map(|p| p.name.name.as_str()).collect();

    let mut collector = TypeRefCollector {
        semantic,
        import_map: import_map.unwrap_or(&empty_map),
        local_exported_names: local_exported_names.unwrap_or(&empty_set),
        type_param_names: &type_param_names,
        type_refs: Vec::new(),
        has_non_exported: false,
    };

    let params = tp
        .params
        .iter()
        .map(|p| {
            let name = p.name.name.to_string();

            let end = if let Some(constraint) = &p.constraint {
                constraint.span().end
            } else {
                p.name.span.end
            };

            let span_base = oxc_span::Span::new(p.span.start, end);
            let span = if p.default.is_some() {
                p.span
            } else {
                span_base
            };
            let span_with_default = span;

            let mut type_refs = Vec::new();
            if import_map.is_some() {
                if let Some(constraint) = &p.constraint {
                    collector.visit_ts_type(constraint);
                }
                if let Some(default) = &p.default {
                    collector.visit_ts_type(default);
                }
                let mut seen = HashSet::new();
                for r in collector.type_refs.drain(..) {
                    if seen.insert(r.clone()) {
                        type_refs.push(r);
                    }
                }
            }

            crate::analyzer::class_data::TypeParameterData {
                name,
                span,
                span_with_default,
                has_default: p.default.is_some(),
                type_refs,
            }
        })
        .collect();

    Some(ExtractedTypeParameters {
        params,
        has_non_exported_bounds: collector.has_non_exported,
    })
}

/// Extract a provider span, detecting and unwrapping forwardRef if present.
pub fn extract_provider_span_with_forward_ref<'a>(
    expr: &oxc_ast::ast::Expression<'a>,
    semantic: &Semantic<'a>,
) -> crate::analyzer::class_data::ProviderFieldData {
    let mut is_forward_ref = false;
    let target_expr = if let Some(unwrapped) = unwrap_forward_ref(expr, semantic) {
        is_forward_ref = true;
        unwrapped
    } else {
        expr
    };

    let target_expr = target_expr.get_inner_expression();
    let base_expr = match target_expr {
        oxc_ast::ast::Expression::TSInstantiationExpression(inst) => &inst.expression,
        _ => target_expr,
    };

    crate::analyzer::class_data::ProviderFieldData {
        span: base_expr.span(),
        is_forward_ref,
    }
}

/// Type-checking facts read off a class body in a single pass.
#[derive(Clone, Debug, Default)]
pub struct ClassBodyTypeCheckMeta {
    pub has_ng_template_context_guard: bool,
    pub ng_template_guards: Vec<crate::TemplateGuardMetadata>,
    pub has_ng_field_directive: bool,
    /// Names of the class's own public instance methods, in declaration order and deduplicated
    /// (overload signatures share a name). Signal-forms type-checking reads these to recognize
    /// `ControlValueAccessor`-shaped directives.
    pub public_methods: Vec<String>,
}

/// Extract `hasNgTemplateContextGuard`, `ngTemplateGuards`, `hasNgFieldDirective` and
/// `publicMethods` from a class body.
///
/// Mirrors ngtsc's `extractDirectiveTypeCheckMeta`, which works on the class's own members only;
/// inherited members are merged in by `flattenInheritedDirectiveMetadata`.
/// https://github.com/angular/angular/blob/96b8042/packages/compiler-cli/src/ngtsc/metadata/src/util.ts#L180-L255
pub fn extract_class_body_type_check_meta(
    class: &oxc_ast::ast::Class<'_>,
) -> ClassBodyTypeCheckMeta {
    let mut has_ng_template_context_guard = false;
    let mut ng_template_guards = Vec::new();
    let mut has_ng_field_directive = false;
    let mut public_methods: Vec<String> = Vec::new();

    for member in &class.body.body {
        match member {
            oxc_ast::ast::ClassElement::MethodDefinition(method) => {
                if !method.r#static {
                    let Some(name) = public_instance_method_name(method) else {
                        continue;
                    };
                    if !public_methods.iter().any(|existing| *existing == name) {
                        public_methods.push(name.into_owned());
                    }
                    continue;
                }
                let Some(property_name) = extract_property_key(&method.key) else {
                    continue;
                };

                if property_name == "ngTemplateContextGuard" {
                    has_ng_template_context_guard = true;
                } else if let Some(input_name) = property_name.strip_prefix("ngTemplateGuard_") {
                    ng_template_guards.push(crate::TemplateGuardMetadata {
                        input_name: input_name.to_string(),
                        type_: "invocation".to_string(),
                    });
                }
            }
            oxc_ast::ast::ClassElement::PropertyDefinition(prop) => {
                let is_field_directive = matches!(
                    prop.key.as_expression(),
                    Some(oxc_ast::ast::Expression::Identifier(ident)) if ident.name == "ɵNgFieldDirective"
                );
                if is_field_directive {
                    has_ng_field_directive = true;
                    continue;
                }

                if !prop.r#static {
                    continue;
                }

                let Some(property_name) = extract_property_key(&prop.key) else {
                    continue;
                };

                let Some(input_name) = property_name.strip_prefix("ngTemplateGuard_") else {
                    continue;
                };

                let Some(type_ann) = &prop.type_annotation else {
                    continue;
                };
                let oxc_ast::ast::TSType::TSLiteralType(literal) = &type_ann.type_annotation else {
                    continue;
                };
                let oxc_ast::ast::TSLiteral::StringLiteral(s) = &literal.literal else {
                    continue;
                };

                if s.value == "binding" {
                    ng_template_guards.push(crate::TemplateGuardMetadata {
                        input_name: input_name.to_string(),
                        type_: "binding".to_string(),
                    });
                }
            }
            _ => {}
        }
    }

    ClassBodyTypeCheckMeta {
        has_ng_template_context_guard,
        ng_template_guards,
        has_ng_field_directive,
        public_methods,
    }
}

/// Returns the names of top-level `interface` declarations (exported or not) in `program` that
/// declare a computed property `[ɵNgFieldDirective]`.
///
/// Mirrors ngtsc's `tcb_adapter.ts`, which checks both class members and declaration-merged
/// sibling `InterfaceDeclaration`s (used under TypeScript `--isolatedDeclarations`, where
/// computed symbol properties on classes cannot be emitted).
pub fn collect_ng_field_directive_interfaces<'a>(
    program: &'a oxc_ast::ast::Program<'a>,
) -> std::collections::HashSet<&'a str> {
    let mut names = std::collections::HashSet::new();
    for stmt in &program.body {
        let iface = match stmt {
            oxc_ast::ast::Statement::TSInterfaceDeclaration(iface) => Some(iface.as_ref()),
            oxc_ast::ast::Statement::ExportDeclaration(export) => match &export.declaration {
                oxc_ast::ast::Declaration::TSInterfaceDeclaration(iface) => Some(iface.as_ref()),
                _ => None,
            },
            oxc_ast::ast::Statement::ExportDefaultDeclaration(export) => match &export.declaration {
                oxc_ast::ast::ExportDefaultDeclarationKind::TSInterfaceDeclaration(iface) => {
                    Some(iface.as_ref())
                }
                _ => None,
            },
            _ => None,
        };
        let Some(iface) = iface else {
            continue;
        };
        let has_marker = iface.body.body.iter().any(|sig| match sig {
            oxc_ast::ast::TSSignature::TSPropertySignature(prop) => {
                prop.computed
                    && matches!(
                        prop.key.as_expression(),
                        Some(oxc_ast::ast::Expression::Identifier(ident))
                            if ident.name == "ɵNgFieldDirective"
                    )
            }
            _ => false,
        });
        if has_marker {
            names.insert(iface.id.name.as_str());
        }
    }
    names
}

/// Extracts the `controlCreate` definition for the private `ɵngControlCreate` control directive
/// lifecycle hook from a class body.
///
/// Mirrors ngtsc's `extractControlDirectiveDefinition` in
/// `packages/compiler-cli/src/ngtsc/annotations/directive/src/shared.ts`.
pub fn extract_control_create(
    class: &oxc_ast::ast::Class<'_>,
) -> Option<crate::ControlCreateMetadata> {
    use oxc_ast::ast::{ClassElement, MethodDefinitionKind, TSLiteral, TSType};

    let method = class.body.body.iter().find_map(|member| {
        let ClassElement::MethodDefinition(method) = member else {
            return None;
        };
        if method.r#static || method.kind != MethodDefinitionKind::Method {
            return None;
        }
        let name = extract_property_key(&method.key)?;
        (name == "ɵngControlCreate").then_some(method)
    })?;

    let first_param_type = if let Some(this_param) = &method.value.this_param {
        this_param.type_annotation.as_ref()
    } else {
        method
            .value
            .params
            .items
            .first()
            .and_then(|param| param.type_annotation.as_ref())
    };

    let pass_through_input = (|| -> Option<String> {
        let TSType::TSTypeReference(type_ref) = &first_param_type?.type_annotation else {
            return None;
        };
        let type_args = type_ref.type_arguments.as_ref()?;
        if type_args.params.len() != 1 {
            return None;
        }
        let TSType::TSLiteralType(lit_type) = &type_args.params[0] else {
            return None;
        };
        let TSLiteral::StringLiteral(str_lit) = &lit_type.literal else {
            return None;
        };
        Some(js_str_to_string_lossy(str_lit.value).into_owned())
    })();

    Some(crate::ControlCreateMetadata { pass_through_input })
}

fn public_instance_method_name<'a>(
    method: &'a oxc_ast::ast::MethodDefinition<'a>,
) -> Option<Cow<'a, str>> {
    use oxc_ast::ast::{MethodDefinitionKind, PropertyKey, TSAccessibility};

    if method.kind != MethodDefinitionKind::Method {
        return None;
    }
    if matches!(
        method.accessibility,
        Some(TSAccessibility::Private | TSAccessibility::Protected)
    ) {
        return None;
    }
    match &method.key {
        PropertyKey::StaticIdentifier(ident) => Some(Cow::Borrowed(ident.name.as_str())),
        PropertyKey::StringLiteral(literal) => Some(js_str_to_string_lossy(literal.value)),
        _ => None,
    }
}

fn is_local_type_export(entry: &ExportEntry<'_>, scoping: &Scoping, root_scope: ScopeId) -> bool {
    let Some(local_name) = entry.local_name.name() else {
        return false;
    };
    let Some(symbol_id) = scoping.get_binding(root_scope, local_name.into()) else {
        return false;
    };
    let flags = scoping.symbol_flags(symbol_id);
    (flags.contains(oxc_syntax::symbol::SymbolFlags::Interface)
        || flags.contains(oxc_syntax::symbol::SymbolFlags::TypeAlias)
        || flags.contains(oxc_syntax::symbol::SymbolFlags::TypeImport))
        && !flags.intersects(oxc_syntax::symbol::SymbolFlags::Value)
}

pub fn get_local_exported_names<'a>(module_record: &'a ModuleRecord<'a>) -> HashSet<&'a str> {
    let mut local_exported_names = HashSet::new();
    for entry in &module_record.local_export_entries {
        let Some(local_name) = entry.local_name.name() else {
            continue;
        };
        let ExportExportName::Name(ref export_name) = entry.export_name else {
            continue;
        };
        // Only consider same-name exports, ignoring aliases and defaults
        if local_name == export_name.name {
            local_exported_names.insert(local_name.as_str());
        }
    }
    local_exported_names
}

/// Whether this file binds the local name `local_name` through `import type` (including the inline
/// `import { type X }` form). Such a binding has no runtime value to hand on, even when it goes on
/// to resolve to a class: `import type { X } from './x'; export { X };` re-exports a class that
/// importers still cannot name as a value.
pub fn binds_type_only(module_record: &ModuleRecord<'_>, local_name: &str) -> bool {
    module_record
        .import_entries
        .iter()
        .any(|entry| entry.is_type && entry.local_name.name.as_str() == local_name)
}

/// Whether this file exports `exported_name` in type position only, through `export type { … }`
/// or `export { type … }`, with or without a `from` clause.
///
/// The name is matched against what the file *exports*, so a rename is judged by its outer name:
/// `class X {} export { X as Y }; export type { X };` exports `Y` as a value and `X` as a type.
/// Exported names are unique within a module, so at most one specifier can match.
///
/// Exports are read from the AST rather than the module record, for two reasons. oxc folds
/// `import { X } from './x'; export type { X };` into a single indirect entry (ECMA-262
/// ParseModule, step 10.a.ii.3) that takes `is_type` from the import, dropping the export's own
/// modifier. And it marks `export declare class X {}` as TypeScript-only syntax although the
/// declaration has a runtime value. Only specifier lists (`export { … }`) are considered: whether an
/// exported *declaration* has a value is its symbol's business, which the caller already checked.
pub fn exports_type_only(program: &Program<'_>, exported_name: &str) -> bool {
    program.body.iter().any(|stmt| {
        let Statement::ExportNamedDeclaration(decl) = stmt else {
            return false;
        };
        decl.specifiers.iter().any(|specifier| {
            specifier.exported.name() == exported_name
                && (decl.export_kind.is_type() || specifier.export_kind.is_type())
        })
    })
}

/// Whether this file exports `ITS_JUST_ANGULAR = true`, the marker of `@angular/core`'s own
/// `r3_symbols.ts`. As in ngtsc's `isAngularCorePackage`, an exported variable statement must
/// declare the name itself and initialize it to the literal `true`.
/// https://github.com/angular/angular/blob/4f6d294917/packages/compiler-cli/src/ngtsc/core/src/compiler.ts#L1751-L1786
pub fn exports_its_just_angular(program: &Program<'_>) -> bool {
    program.body.iter().any(|stmt| {
        let Statement::ExportDeclaration(export) = stmt else {
            return false;
        };
        let Declaration::VariableDeclaration(variables) = &export.declaration else {
            return false;
        };
        variables.declarations.iter().any(|declarator| {
            let Some(Expression::BooleanLiteral(init)) = &declarator.init else {
                return false;
            };
            init.value
                && declarator
                    .id
                    .get_binding_identifier()
                    .is_some_and(|id| id.name == "ITS_JUST_ANGULAR")
        })
    })
}

pub fn get_type_only_exports(
    module_record: &ModuleRecord<'_>,
    semantic: &Semantic<'_>,
) -> Vec<String> {
    let mut type_only = Vec::new();
    let scoping = semantic.scoping();
    let root_scope = scoping.root_scope_id();

    let entries = module_record
        .local_export_entries
        .iter()
        .chain(module_record.indirect_export_entries.iter());

    for entry in entries {
        let is_type = entry.is_type || is_local_type_export(entry, scoping, root_scope);
        if !is_type {
            continue;
        }

        match &entry.export_name {
            ExportExportName::Name(name_span) => {
                type_only.push(name_span.name.to_string());
            }
            ExportExportName::Default(_) => {
                type_only.push("default".to_string());
            }
            ExportExportName::Null => {}
        }
    }
    type_only
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ResolvedAngularCall {
    Input { is_required: bool },
    Model { is_required: bool },
    Output { is_required: bool },
    OutputFromObservable { is_required: bool },
    ViewChild { is_required: bool },
    ViewChildren,
    ContentChild { is_required: bool },
    ContentChildren,
}

impl ResolvedAngularCall {
    pub fn function_name(self) -> &'static str {
        match self {
            Self::Input { .. } => "input",
            Self::Model { .. } => "model",
            Self::Output { .. } => "output",
            Self::OutputFromObservable { .. } => "outputFromObservable",
            Self::ViewChild { .. } => "viewChild",
            Self::ViewChildren => "viewChildren",
            Self::ContentChild { .. } => "contentChild",
            Self::ContentChildren => "contentChildren",
        }
    }

    pub fn is_required(self) -> bool {
        match self {
            Self::Input { is_required }
            | Self::Model { is_required }
            | Self::Output { is_required }
            | Self::OutputFromObservable { is_required }
            | Self::ViewChild { is_required }
            | Self::ContentChild { is_required } => is_required,
            Self::ViewChildren | Self::ContentChildren => false,
        }
    }

    pub fn is_required_initializer_candidate(self) -> bool {
        !matches!(
            self,
            Self::Output { .. } | Self::OutputFromObservable { .. }
        )
    }
}

/// Resolve an initializer-API call such as `input()`, `input.required()` or `core.viewChild()` to
/// the API it invokes.
pub fn resolve_angular_call(
    call: &oxc_ast::ast::CallExpression<'_>,
    semantic: &Semantic<'_>,
    angular_imports: &crate::analyzer::imports::AngularImports,
) -> Option<ResolvedAngularCall> {
    use crate::analyzer::imports::AngularImportSymbol;

    let callee = parse_initializer_callee(&call.callee)?;
    let is_required = callee.is_required;

    let ref_id = callee.binding.reference_id.get()?;
    let symbol_id = semantic.scoping().get_reference(ref_id).symbol_id()?;
    let bound_symbol = angular_imports.symbols.get(&symbol_id).copied()?;

    let matched_symbol = match (bound_symbol, callee.namespace_property) {
        (AngularImportSymbol::CoreNamespace, Some(property)) => {
            AngularImportSymbol::from_core_export(property)
                .filter(|symbol| symbol.is_initializer_fn())?
        }
        (AngularImportSymbol::RxjsInteropNamespace, Some("outputFromObservable")) => {
            AngularImportSymbol::OutputFromObservableFn
        }
        (_, Some(_)) => return None,
        (symbol, None) => symbol,
    };

    match matched_symbol {
        AngularImportSymbol::InputFn => Some(ResolvedAngularCall::Input { is_required }),
        AngularImportSymbol::ModelFn => Some(ResolvedAngularCall::Model { is_required }),
        AngularImportSymbol::OutputFn => Some(ResolvedAngularCall::Output { is_required }),
        AngularImportSymbol::OutputFromObservableFn => {
            Some(ResolvedAngularCall::OutputFromObservable { is_required })
        }
        AngularImportSymbol::ViewChildFn => Some(ResolvedAngularCall::ViewChild { is_required }),
        AngularImportSymbol::ViewChildrenFn => Some(ResolvedAngularCall::ViewChildren),
        AngularImportSymbol::ContentChildFn => {
            Some(ResolvedAngularCall::ContentChild { is_required })
        }
        AngularImportSymbol::ContentChildrenFn => Some(ResolvedAngularCall::ContentChildren),
        _ => None,
    }
}

pub fn resolve_expression_symbol<'a>(
    expr: &Expression<'a>,
    semantic: &Semantic<'a>,
    angular_imports: &crate::analyzer::imports::AngularImports,
) -> Option<crate::analyzer::imports::AngularImportSymbol> {
    let callee = match expr.get_inner_expression() {
        Expression::CallExpression(call) => &call.callee,
        Expression::NewExpression(new_expr) => &new_expr.callee,
        other => other,
    };

    let (callee_ident, property_name) = get_callee_identifier_and_property(callee)?;

    let ref_id = callee_ident.reference_id.get()?;
    let symbol_id = semantic.scoping().get_reference(ref_id).symbol_id()?;

    let matched_symbol = angular_imports.symbols.get(&symbol_id).copied();

    // `a.b` only resolves when `a` is an Angular namespace import; any other qualified callee
    // (e.g. `someObject.Component`) is not an Angular reference.
    let Some(property) = property_name else {
        return matched_symbol;
    };
    if matched_symbol != Some(crate::analyzer::imports::AngularImportSymbol::CoreNamespace) {
        return None;
    }

    // Only decorators resolve here; `core.input()` and the other initializer functions are
    // resolved by `resolve_angular_call`, which is the entry point for call expressions.
    let symbol = crate::analyzer::imports::AngularImportSymbol::from_core_export(property)?;
    symbol.decorator_name().map(|_| symbol)
}

pub fn resolve_decorator<'a>(
    decorator: &oxc_ast::ast::Decorator<'a>,
    semantic: &Semantic<'a>,
    angular_imports: &crate::analyzer::imports::AngularImports,
) -> Option<crate::analyzer::imports::AngularImportSymbol> {
    resolve_expression_symbol(&decorator.expression, semantic, angular_imports)
}

/// The name a decorator is exported under from `@angular/core` (or its local name when `is_core`
/// is true), or `None` if it is not a known Angular decorator.
/// https://github.com/angular/angular/blob/5b525f9/packages/compiler-cli/src/ngtsc/annotations/common/src/util.ts#L147-L154
pub fn get_canonical_decorator_name<'a>(
    decorator: &Decorator<'a>,
    semantic: &Semantic<'a>,
    angular_imports: &crate::analyzer::imports::AngularImports,
) -> Option<&'static str> {
    if let Some(symbol) = resolve_decorator(decorator, semantic, angular_imports) {
        return symbol.decorator_name();
    }

    if !angular_imports.is_core {
        return None;
    }
    crate::analyzer::imports::AngularImportSymbol::from_core_export(decorator_local_name(
        decorator,
    )?)?
    .decorator_name()
}

/// The decorator's local name as written (`Cmp` for `@Cmp()`, `Component` for `@core.Component()`),
/// mirroring ngtsc's `Decorator.name`.
/// https://github.com/angular/angular/blob/5b525f9/packages/compiler-cli/src/ngtsc/reflection/src/typescript.ts#L446-L450
pub(crate) fn decorator_local_name<'r>(decorator: &'r Decorator<'_>) -> Option<&'r str> {
    let callee = match decorator.expression.get_inner_expression() {
        Expression::CallExpression(call) => call.callee.get_inner_expression(),
        Expression::NewExpression(new_expr) => new_expr.callee.get_inner_expression(),
        other => other,
    };
    match callee {
        Expression::Identifier(ident) => Some(ident.name.as_str()),
        // ngtsc only accepts a single-level `a.b` namespaced decorator, never `a.b.c`.
        Expression::StaticMemberExpression(member)
            if matches!(
                member.object.get_inner_expression(),
                Expression::Identifier(_)
            ) =>
        {
            Some(member.property.name.as_str())
        }
        _ => None,
    }
}

/// Returns the decorator name to report in diagnostics, matching ngtsc's exported vs local name logic.
pub fn reported_decorator_name<'a>(
    decorator: &'a Decorator<'a>,
    angular_imports: &crate::analyzer::imports::AngularImports,
    import_map: &std::collections::HashMap<String, crate::analyzer::ImportedSymbol>,
) -> Option<String> {
    let callee = match &decorator.expression {
        Expression::CallExpression(call) => &call.callee,
        other => other,
    };
    match callee {
        Expression::StaticMemberExpression(member)
            if matches!(member.object, Expression::Identifier(_)) =>
        {
            Some(member.property.name.to_string())
        }
        Expression::Identifier(ident) => {
            let local = ident.name.as_str();
            if angular_imports.is_core {
                return Some(local.to_string());
            }
            match import_map.get(local).map(|symbol| &symbol.kind) {
                Some(crate::analyzer::ImportKind::Named(exported)) => Some(exported.clone()),
                _ => Some(local.to_string()),
            }
        }
        _ => None,
    }
}

/// Whether `decorator` is an Angular decorator (any decorator in `is_core` mode, or any binding
/// imported from `@angular/core`). Name-agnostic like ngtsc, so a decorator with no
/// [`crate::analyzer::imports::AngularImportSymbol`] still counts and is emitted into
/// `ɵsetClassMetadata` with its arguments.
/// https://github.com/angular/angular/blob/5b525f9/packages/compiler-cli/src/ngtsc/annotations/common/src/metadata.ts#L229-L231
pub fn is_angular_decorator<'a>(
    decorator: &Decorator<'a>,
    semantic: &Semantic<'a>,
    angular_imports: &crate::analyzer::imports::AngularImports,
) -> bool {
    if angular_imports.is_core {
        return true;
    }
    let callee = match decorator.expression.get_inner_expression() {
        Expression::CallExpression(call) => &call.callee,
        Expression::NewExpression(new_expr) => &new_expr.callee,
        other => other,
    };
    let Some((callee_ident, _)) = get_callee_identifier_and_property(callee) else {
        return false;
    };
    let Some(symbol_id) = callee_ident
        .reference_id
        .get()
        .and_then(|ref_id| semantic.scoping().get_reference(ref_id).symbol_id())
    else {
        return false;
    };
    angular_imports.core_bindings.contains(&symbol_id)
}

/// Whether `decorator` is the Angular decorator exported from `@angular/core` as `name`.
/// https://github.com/angular/angular/blob/5b525f9/packages/compiler-cli/src/ngtsc/annotations/common/src/util.ts#L147-L154
pub fn is_angular_decorator_named<'a>(
    decorator: &Decorator<'a>,
    name: &str,
    semantic: &Semantic<'a>,
    angular_imports: &crate::analyzer::imports::AngularImports,
) -> bool {
    get_canonical_decorator_name(decorator, semantic, angular_imports) == Some(name)
}

pub(crate) fn class_decorator_argument_issue<'a>(
    decorator: &'a Decorator<'a>,
    canonical_name: &str,
) -> Option<crate::analyzer::class_data::ValueIssue> {
    use crate::analyzer::class_data::ValueIssue;

    // `decorator.args` is `null` for a decorator that is not a call.
    let args: Option<&[Argument<'a>]> = get_decorator_args(decorator).map(|args| &args[..]);
    let written_name = decorator_local_name(decorator).unwrap_or(canonical_name);
    match canonical_name {
        "Component" | "Directive" => {
            let args = args.unwrap_or(&[]);
            match args {
                [] => None,
                [meta] => object_literal_argument_issue(
                    meta,
                    format!("@{written_name} argument must be an object literal"),
                ),
                _ => Some(ValueIssue::arity_wrong(
                    decorator.span,
                    format!("Incorrect number of arguments to @{written_name} decorator"),
                )),
            }
        }
        "NgModule" => match args {
            Some([]) => None,
            Some([meta]) => object_literal_argument_issue(
                meta,
                "@NgModule argument must be an object literal".to_string(),
            ),
            _ => Some(ValueIssue::arity_wrong(
                decorator.span,
                "Incorrect number of arguments to @NgModule decorator",
            )),
        },
        "Injectable" => match args {
            None => Some(ValueIssue::decorator_not_called(
                decorator.span,
                "@Injectable must be called",
            )),
            Some([]) => None,
            // Checked as written, without `unwrapExpression`.
            Some([meta]) => (!matches!(meta, Argument::ObjectExpression(_))).then(|| {
                ValueIssue::arg_not_literal(
                    meta.span(),
                    "@Injectable argument must be an object literal",
                )
            }),
            Some(args) => Some(ValueIssue::arity_wrong(
                args.get(2).map_or(decorator.span, GetSpan::span),
                "Too many arguments to @Injectable",
            )),
        },
        "Pipe" => {
            let Some(args) = args else {
                return Some(ValueIssue::decorator_not_called(
                    decorator.span,
                    "@Pipe must be called",
                ));
            };
            let meta = args.first()?;
            // `@Pipe(null!)` is tolerated while the public API still requires a name.
            if let Argument::TSNonNullExpression(non_null) = meta {
                if matches!(non_null.expression, Expression::NullLiteral(_)) {
                    return None;
                }
            }
            object_literal_argument_issue(meta, "@Pipe must have a literal argument".to_string())
        }
        "Service" => match args {
            None => Some(ValueIssue::decorator_not_called(
                decorator.span,
                "@Service must be called",
            )),
            Some([]) => None,
            Some([Argument::ObjectExpression(meta)]) => service_auto_provided_issue(meta),
            Some([meta]) => Some(ValueIssue::arg_not_literal(
                meta.span(),
                "@Service argument must be an object literal",
            )),
            Some(args) => Some(ValueIssue::arity_wrong(
                args.get(2).map_or(decorator.span, GetSpan::span),
                "Too many arguments to @Service",
            )),
        },
        _ => None,
    }
}

fn service_auto_provided_issue(
    meta: &oxc_ast::ast::ObjectExpression<'_>,
) -> Option<crate::analyzer::class_data::ValueIssue> {
    let value = meta.properties.iter().find_map(|prop| {
        let oxc_ast::ast::ObjectPropertyKind::ObjectProperty(prop) = prop else {
            return None;
        };
        (extract_property_key(&prop.key)? == "autoProvided").then_some(&prop.value)
    })?;
    if matches!(value, Expression::BooleanLiteral(_)) {
        return None;
    }
    Some(crate::analyzer::class_data::ValueIssue::wrong_type(
        meta.span,
        "`autoProvided` property must be a boolean literal",
    ))
}

fn object_literal_argument_issue(
    meta: &Argument<'_>,
    message: String,
) -> Option<crate::analyzer::class_data::ValueIssue> {
    let unwrapped = meta.as_expression().map(unwrap_expression);
    if matches!(unwrapped, Some(Expression::ObjectExpression(_))) {
        return None;
    }
    let span = unwrapped.map_or(meta.span(), GetSpan::span);
    Some(crate::analyzer::class_data::ValueIssue::arg_not_literal(
        span, message,
    ))
}

/// An initializer-API callee decomposed into its import-binding identifier, optional namespace property,
/// and whether `.required` was invoked.
struct InitializerCallee<'a> {
    binding: &'a IdentifierReference<'a>,
    namespace_property: Option<&'a str>,
    is_required: bool,
}

/// Match an initializer-API callee against the shapes accepted by ngtsc:
/// `input()`, `input.required()`, `core.input()`, or `core.input.required()`.
fn parse_initializer_callee<'a>(callee: &'a Expression<'a>) -> Option<InitializerCallee<'a>> {
    if let Expression::Identifier(ident) = callee {
        return Some(InitializerCallee {
            binding: ident,
            namespace_property: None,
            is_required: false,
        });
    }

    let Expression::StaticMemberExpression(member) = callee else {
        return None;
    };

    let is_required = member.property.name == "required";
    match &member.object {
        Expression::Identifier(ident) if is_required => Some(InitializerCallee {
            binding: ident,
            namespace_property: None,
            is_required: true,
        }),
        Expression::Identifier(ident) => Some(InitializerCallee {
            binding: ident,
            namespace_property: Some(member.property.name.as_str()),
            is_required: false,
        }),
        Expression::StaticMemberExpression(inner) if is_required => {
            let Expression::Identifier(ident) = &inner.object else {
                return None;
            };
            Some(InitializerCallee {
                binding: ident,
                namespace_property: Some(inner.property.name.as_str()),
                is_required: true,
            })
        }
        _ => None,
    }
}

/// Extract the base identifier and optional property name for decorator expressions.
fn get_callee_identifier_and_property<'r, 'a>(
    callee: &'r oxc_ast::ast::Expression<'a>,
) -> Option<(&'r oxc_ast::ast::IdentifierReference<'a>, Option<&'r str>)> {
    match callee.get_inner_expression() {
        Expression::Identifier(ident) => Some((ident, None)),
        Expression::StaticMemberExpression(member) => {
            let Expression::Identifier(obj_ident) = member.object.get_inner_expression() else {
                return None;
            };
            Some((obj_ident, Some(member.property.name.as_str())))
        }
        _ => None,
    }
}

/// Recursively stringify a TypeScript qualified type name (e.g. `a.b.c`).
pub fn qualified_name_to_string(qualified: &TSQualifiedName) -> String {
    let left_str = match &qualified.left {
        TSTypeName::IdentifierReference(ident) => ident.name.to_string(),
        TSTypeName::QualifiedName(inner) => qualified_name_to_string(inner),
        TSTypeName::ThisExpression(_) => "this".to_string(),
    };
    format!("{}.{}", left_str, qualified.right.name)
}

/// Retrieve the leftmost (root) identifier of a TypeScript qualified name (`a` in `a.b.c`).
pub fn get_leftmost_identifier_in_qualified<'r, 'a>(
    mut qualified: &'r TSQualifiedName<'a>,
) -> Option<&'r IdentifierReference<'a>> {
    loop {
        match &qualified.left {
            TSTypeName::IdentifierReference(ident) => return Some(&**ident),
            TSTypeName::QualifiedName(inner) => qualified = inner,
            TSTypeName::ThisExpression(_) => return None,
        }
    }
}

#[cfg(test)]
mod tests;
