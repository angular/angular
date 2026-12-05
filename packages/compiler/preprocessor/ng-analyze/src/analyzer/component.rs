use oxc_ast::ast::{Decorator, Expression, ObjectPropertyKind};
use oxc_semantic::Semantic;
use oxc_span::GetSpan;
use std::collections::HashMap;

use crate::analyzer::class_data::{
    ComponentData, DirectiveData, ForeignImportData, ForeignImportIssue, ForeignImportIssueKind,
    StyleUrlSource, TemplateUrlSource, UrlData, ValueIssue,
};
use crate::evaluator::{evaluate_expression, EvalInput, Resolved, ResolvedValue};

use super::imports::{resolve_imports_expression, ImportInfo, ImportedSymbol};

use super::utils::{
    extract_bool, extract_property_key, extract_schemas, extract_string, js_str_to_string_lossy,
    resolve_local_expression,
};

pub fn parse_decorator<'a>(
    decorator: &Decorator<'a>,
    semantic: &Semantic<'a>,
    import_map: &HashMap<String, ImportedSymbol>,
    angular_imports: &crate::analyzer::imports::AngularImports,
    eval: &EvalInput<'a, '_>,
) -> Option<ComponentData> {
    let Expression::CallExpression(call_expr) = &decorator.expression else {
        return None;
    };

    if !crate::analyzer::utils::is_angular_decorator_named(
        decorator,
        "Component",
        semantic,
        angular_imports,
    ) {
        return None;
    }

    let directive_data = super::directive::parse_directive_args(
        call_expr,
        crate::analyzer::utils::extract_decorator_name(decorator),
        semantic,
        angular_imports,
        eval,
    )?;

    let obj = match call_expr.arguments.first() {
        Some(oxc_ast::ast::Argument::ObjectExpression(o)) => o,
        _ => {
            return Some(ComponentData {
                directive: directive_data,
                ..Default::default()
            });
        }
    };

    if directive_data.is_jit {
        return Some(ComponentData {
            directive: directive_data,
            ..Default::default()
        });
    }

    parse_component_metadata(
        obj,
        decorator.span,
        semantic,
        import_map,
        directive_data,
        eval,
    )
}

fn is_exported_or_imported_identifier<'a>(
    expr: &Expression<'a>,
    semantic: &Semantic<'a>,
) -> bool {
    let Expression::Identifier(ident_ref) = expr.get_inner_expression() else {
        return true;
    };
    let Some(ref_id) = ident_ref.reference_id.get() else {
        return true;
    };
    let scoping = semantic.scoping();
    let Some(symbol_id) = scoping.get_reference(ref_id).symbol_id() else {
        return true;
    };
    if scoping
        .symbol_flags(symbol_id)
        .contains(oxc_semantic::SymbolFlags::Import)
    {
        return true;
    }
    let decl_id = scoping.symbol_declaration(symbol_id);
    for ancestor in semantic.nodes().ancestors(decl_id) {
        if matches!(
            ancestor.kind(),
            oxc_ast::AstKind::ExportDeclaration(_)
                | oxc_ast::AstKind::ExportNamedDeclaration(_)
                | oxc_ast::AstKind::ExportDefaultDeclaration(_)
        ) {
            return true;
        }
    }
    false
}

// TODO(#60): Evaluate animation trigger expressions across files instead of only resolving local identifiers.
fn collect_animation_triggers<'a>(
    expr: &Expression<'a>,
    static_trigger_names: &mut Vec<String>,
    entries: &mut Vec<super::class_data::DeclaredAnimationTriggerData>,
    includes_dynamic_animations: &mut bool,
    semantic: &Semantic<'a>,
    usage_span_override: Option<oxc_span::Span>,
    is_potential_shared: bool,
) {
    let resolved = resolve_local_expression(expr, semantic);
    match resolved.get_inner_expression() {
        Expression::CallExpression(call) => {
            let callee_resolved = resolve_local_expression(&call.callee, semantic);
            let Expression::Identifier(ident) = callee_resolved else {
                *includes_dynamic_animations = true;
                return;
            };
            if ident.name != "trigger" || call.arguments.is_empty() {
                *includes_dynamic_animations = true;
                return;
            }
            let Some(arg_expr) = call.arguments[0].as_expression() else {
                *includes_dynamic_animations = true;
                return;
            };
            let Some(name) = extract_string(arg_expr, semantic) else {
                *includes_dynamic_animations = true;
                return;
            };
            static_trigger_names.push(name.clone());
            entries.push(super::class_data::DeclaredAnimationTriggerData {
                name,
                usage_span: Some(usage_span_override.unwrap_or(call.span)),
                is_potential_shared,
            });
        }
        Expression::ArrayExpression(arr) => {
            let resolved_via_identifier = !matches!(
                expr.get_inner_expression(),
                Expression::ArrayExpression(_)
            );
            let array_is_shared = is_potential_shared
                || (resolved_via_identifier && is_exported_or_imported_identifier(expr, semantic));
            for elem in &arr.elements {
                if let oxc_ast::ast::ArrayExpressionElement::SpreadElement(spread) = elem {
                    let spread_shared = array_is_shared
                        || is_exported_or_imported_identifier(&spread.argument, semantic);
                    collect_animation_triggers(
                        &spread.argument,
                        static_trigger_names,
                        entries,
                        includes_dynamic_animations,
                        semantic,
                        None,
                        spread_shared,
                    );
                    continue;
                }
                let Some(nested_expr) = elem.as_expression() else {
                    *includes_dynamic_animations = true;
                    continue;
                };
                // If this element is directly inside the inline `animations: [...]` array literal
                // and resolves to a single `trigger(...)`, anchor diagnostics on the element span
                // itself (e.g. `MY_ANIM` or `trigger(...)`).
                let elem_override = if !resolved_via_identifier
                    && !matches!(
                        resolve_local_expression(nested_expr, semantic).get_inner_expression(),
                        Expression::ArrayExpression(_)
                    )
                {
                    Some(nested_expr.span())
                } else {
                    None
                };
                collect_animation_triggers(
                    nested_expr,
                    static_trigger_names,
                    entries,
                    includes_dynamic_animations,
                    semantic,
                    elem_override,
                    array_is_shared,
                );
            }
        }
        _ => {
            *includes_dynamic_animations = true;
        }
    }
}

/// Source span of an inline template's text (excluding delimiters) when `template` is written
/// directly as a string literal or no-substitution template literal.
///
/// Mirrors ngtsc's `extractTemplate` (`getTemplateRange`), which maps these two node kinds
/// `direct`ly into the component file. Any other expression (parenthesized, cast, identifier, or
/// substituted template literal) is evaluated instead and uses `indirect` span mapping.
fn direct_template_content_span(expr: &Expression<'_>) -> Option<oxc_span::Span> {
    let literal_span = match expr {
        Expression::StringLiteral(literal) => literal.span,
        Expression::TemplateLiteral(literal) if literal.expressions.is_empty() => literal.span,
        _ => return None,
    };
    Some(oxc_span::Span::new(
        literal_span.start + 1,
        literal_span.end - 1,
    ))
}

fn parse_component_metadata<'a>(
    obj: &oxc_ast::ast::ObjectExpression<'a>,
    decorator_span: oxc_span::Span,
    semantic: &Semantic<'a>,
    import_map: &HashMap<String, ImportedSymbol>,
    directive_data: DirectiveData,
    eval: &EvalInput<'a, '_>,
) -> Option<ComponentData> {
    let mut data = ComponentData {
        directive: directive_data,
        ..Default::default()
    };

    let mut template_url: Option<TemplateUrlSource> = None;
    let mut style_url: Option<StyleUrlSource> = None;
    let mut style_urls: Option<Vec<StyleUrlSource>> = None;

    for prop in &obj.properties {
        let ObjectPropertyKind::ObjectProperty(p) = prop else {
            continue;
        };
        let Some(key_name) = extract_property_key(&p.key) else {
            continue;
        };
        match key_name.as_ref() {
            "template" => {
                let eval_val = evaluate_expression(&p.value, eval);
                data.template = Some(Resolved::from_syntax(eval_val, eval.file));
                let span = p.value.span();
                data.template_span = Some(span);
                data.template_content_span = direct_template_content_span(&p.value);
            }
            "templateUrl" => {
                data.template_url_span = Some(p.value.span());
                template_url = Some(template_url_source(&p.value, eval));
            }
            "styles" => {
                data.styles_span = Some(p.value.span());
                data.styles = Some(Resolved::from_syntax(
                    evaluate_expression(&p.value, eval),
                    eval.file,
                ));
            }
            "styleUrl" => style_url = Some(single_style_url_source(&p.value, eval)),
            "styleUrls" => {
                let mut sources = Vec::new();
                collect_style_urls_sources(&p.value, eval, &mut sources);
                style_urls = Some(sources);
            }
            "encapsulation" => {
                let span = p.value.span();
                data.encapsulation_span = Some(span);
                data.encapsulation_text = semantic
                    .source_text()
                    .get(span.start as usize..span.end as usize)
                    .map(|text| text.trim().to_string());
                data.encapsulation = Some(Resolved::from_syntax(
                    evaluate_expression(&p.value, eval),
                    eval.file,
                ));
            }
            "schemas" => {
                data.schemas_span = Some(p.value.span());
                data.schemas = extract_schemas(&p.value, semantic);
            }
            "imports" => {
                data.imports_key_span = Some(p.key.span());
                data.raw_imports_span = Some(p.value.span());
                data.imports_factory_span = Some(p.value.span());
                data.imports_span_tree =
                    Some(crate::analyzer::ExprSpanTree::from_expression(&p.value));

                data.imports = Some(Resolved::from_syntax(
                    evaluate_expression(&p.value, eval),
                    eval.file,
                ));

                data.parsed_imports =
                    resolve_imports_expression(&p.value, true, semantic, import_map);
            }
            "deferredImports" => {
                data.deferred_imports_span = Some(p.value.span());
                data.deferred_imports = Some(Resolved::from_syntax(
                    evaluate_expression(&p.value, eval),
                    eval.file,
                ));

                let resolved_expr =
                    resolve_local_expression(&p.value, semantic).get_inner_expression();
                match resolved_expr {
                    Expression::ArrayExpression(_) => {
                        data.parsed_deferred_imports =
                            resolve_imports_expression(&p.value, true, semantic, import_map);
                        data.parsed_deferred_imports_by_block = None;
                    }
                    Expression::ObjectExpression(obj) => {
                        let object_in_decorator = matches!(
                            p.value.get_inner_expression(),
                            Expression::ObjectExpression(_)
                        );
                        let mut by_block = std::collections::HashMap::new();
                        let mut flattened = Vec::new();
                        for prop in &obj.properties {
                            let ObjectPropertyKind::ObjectProperty(prop) = prop else {
                                continue;
                            };
                            let block_name = match &prop.key {
                                oxc_ast::ast::PropertyKey::StaticIdentifier(id) => {
                                    Some(id.name.to_string())
                                }
                                oxc_ast::ast::PropertyKey::StringLiteral(s) => {
                                    Some(js_str_to_string_lossy(s.value).into_owned())
                                }
                                _ => None,
                            };
                            let Some(block_name) = block_name else {
                                continue;
                            };

                            let prop_val = resolve_local_expression(&prop.value, semantic)
                                .get_inner_expression();
                            if let Expression::ArrayExpression(_) = prop_val {
                                let block_imports = resolve_imports_expression(
                                    &prop.value,
                                    object_in_decorator,
                                    semantic,
                                    import_map,
                                );
                                for imp in &block_imports {
                                    if !flattened.iter().any(|existing: &ImportInfo| {
                                        existing.local_name == imp.local_name
                                            && existing.import_source == imp.import_source
                                    }) {
                                        flattened.push(imp.clone());
                                    }
                                }
                                by_block.insert(block_name, block_imports);
                            }
                        }
                        data.parsed_deferred_imports = flattened;
                        data.parsed_deferred_imports_by_block = Some(by_block);
                    }
                    _ => {}
                }
            }
            "foreignImports" => {
                data.foreign_imports_span = Some(p.value.span());
                let (entries, issues) = extract_foreign_imports_from_ast(&p.value);
                data.foreign_imports = entries;
                data.foreign_import_issues = issues;
            }
            "viewProviders" => {
                data.view_providers_span = Some(p.value.span());
                data.view_providers = Some(
                    crate::analyzer::di_facts::ProvidersData::from_expression(&p.value, eval),
                );
            }
            "changeDetection" => {
                data.change_detection_span = Some(p.value.span());
                data.change_detection = Some(Resolved::from_syntax(
                    evaluate_expression(&p.value, eval),
                    eval.file,
                ));
            }
            "preserveWhitespaces" => {
                data.preserve_whitespaces = extract_bool(&p.value, semantic);
            }
            "animations" => {
                data.animations_span = Some(p.value.span());
                data.animations_key_span = Some(p.key.span());

                let mut static_trigger_names = Vec::new();
                let mut trigger_entries = Vec::new();
                let mut includes_dynamic_animations = false;

                collect_animation_triggers(
                    &p.value,
                    &mut static_trigger_names,
                    &mut trigger_entries,
                    &mut includes_dynamic_animations,
                    semantic,
                    None,
                    false,
                );

                data.animation_trigger_names = Some(crate::LegacyAnimationTriggerNames {
                    static_trigger_names,
                    includes_dynamic_animations,
                });
                data.animation_trigger_entries = trigger_entries;
            }
            _ => {}
        }
    }

    let default_span = data.directive.args_span.unwrap_or(decorator_span);
    record_component_styles(style_url, style_urls, &mut data, default_span);
    data.pending_template_url = template_url;

    Some(data)
}

/// `templateUrl`: evaluated like `template` (ngtsc's `parseTemplateDeclaration` runs the
/// partial evaluator on it) and required to be a string.
fn template_url_source<'a>(expr: &Expression<'a>, eval: &EvalInput<'a, '_>) -> TemplateUrlSource {
    TemplateUrlSource {
        url: Resolved::from_syntax(evaluate_expression(expr, eval), eval.file),
        string_literal_span: string_literal_span(expr),
    }
}

/// The span of `expr` when it is written as a string literal (under TypeScript-only wrappers).
fn string_literal_span(expr: &Expression<'_>) -> Option<oxc_span::Span> {
    match expr.get_inner_expression() {
        Expression::StringLiteral(s) => Some(s.span),
        _ => None,
    }
}

/// `styleUrl`, or one element of a `styleUrls` array literal: evaluated on its own and
/// required to be a string.
fn single_style_url_source<'a>(expr: &Expression<'a>, eval: &EvalInput<'a, '_>) -> StyleUrlSource {
    StyleUrlSource::Single {
        url: Resolved::from_syntax(evaluate_expression(expr, eval), eval.file),
        span: expr.span(),
        string_literal_span: string_literal_span(expr),
    }
}

/// Mirrors ngtsc's `extractStyleUrlsFromExpression`: an array literal is walked element by
/// element (a spread recursing into its argument), while any other expression is evaluated as
/// a whole and must yield an array of strings.
fn collect_style_urls_sources<'a>(
    expr: &Expression<'a>,
    eval: &EvalInput<'a, '_>,
    out: &mut Vec<StyleUrlSource>,
) {
    let Expression::ArrayExpression(arr) = expr.get_inner_expression() else {
        out.push(StyleUrlSource::List {
            urls: Resolved::from_syntax(evaluate_expression(expr, eval), eval.file),
            span: expr.span(),
        });
        return;
    };
    for element in &arr.elements {
        match element {
            oxc_ast::ast::ArrayExpressionElement::SpreadElement(spread) => {
                collect_style_urls_sources(&spread.argument, eval, out);
            }
            oxc_ast::ast::ArrayExpressionElement::Elision(elision) => {
                // An array hole evaluates to `undefined`, which is not a string.
                out.push(StyleUrlSource::Single {
                    url: Resolved::from_syntax(ResolvedValue::Undefined, eval.file),
                    span: elision.span,
                    string_literal_span: None,
                });
            }
            _ => {
                let Some(element) = element.as_expression() else {
                    continue;
                };
                out.push(single_style_url_source(element, eval));
            }
        }
    }
}

fn record_component_styles(
    style_url: Option<StyleUrlSource>,
    style_urls: Option<Vec<StyleUrlSource>>,
    data: &mut ComponentData,
    default_span: oxc_span::Span,
) {
    let literal_span = |source: &StyleUrlSource| match source {
        StyleUrlSource::Single {
            string_literal_span,
            ..
        } => *string_literal_span,
        StyleUrlSource::List { .. } => None,
    };
    if let (Some(style_url), Some(style_urls)) = (&style_url, &style_urls) {
        data.style_conflict_span = Some(
            literal_span(style_url)
                .or_else(|| style_urls.first().and_then(literal_span))
                .or(data.directive.args_span)
                .unwrap_or(default_span),
        );
    }

    if style_url.is_none() && style_urls.is_none() {
        return;
    }
    data.pending_style_urls = Some(
        style_url
            .into_iter()
            .chain(style_urls.into_iter().flatten())
            .collect(),
    );
}

/// Stage 1 resource pass: resolve and read every `templateUrl` and `styleUrl(s)` whose expression
/// already evaluated within this file, leaving expressions that still reference constants from
/// other files parked on `pending_template_url` / `pending_style_urls` for Stage 2.
///
/// Runs outside the `ParsedFile` mutex guard so resource resolution and file reads do not hold the
/// AST lock.
pub(crate) async fn load_syntax_resources(
    classes: &mut [crate::analyzer::ClassData],
    host: &dyn crate::host::AnalysisHost,
    containing: &crate::host::ModuleId,
    eval_file: crate::query::FileId,
) {
    futures::future::join_all(classes.iter_mut().filter_map(|class| {
        let data = class.as_component_mut()?;
        Some(async move {
            let pending_styles = data.pending_style_urls.take();
            let pending_template = data.pending_template_url.take();
            let load_template = pending_template
                .as_ref()
                .is_some_and(|source| !source.url.contains_incomplete());

            let styles_fut = async {
                match pending_styles.as_ref() {
                    Some(sources) => Some(resolve_style_urls(sources, host, containing).await),
                    None => None,
                }
            };
            let template_fut = async {
                match (pending_template.as_ref(), load_template) {
                    (Some(source), true) => {
                        Some(resolve_template_url(source, host, containing, eval_file).await)
                    }
                    _ => None,
                }
            };

            let (styles_res, template_res) = futures::future::join(styles_fut, template_fut).await;
            if let Some(sources) = pending_styles {
                if let Some((styles_from_urls, style_urls, issues)) = styles_res {
                    data.styles_from_urls = Some(styles_from_urls);
                    data.style_urls = Some(style_urls);
                    data.style_url_issues = issues;
                }
                if sources.iter().any(StyleUrlSource::contains_incomplete) {
                    data.pending_style_urls = Some(sources);
                }
            }
            if let Some(source) = pending_template {
                if load_template {
                    if let Some((template, template_url)) = template_res {
                        if let Some(template) = template {
                            data.template = Some(template);
                        }
                        if let Some(template_url) = template_url {
                            data.template_url = Some(template_url);
                        }
                    }
                } else {
                    data.pending_template_url = Some(source);
                }
            }
        })
    }))
    .await;
}

/// Read every stylesheet `sources` names, in order, into `data.style_urls` and
/// `data.styles_from_urls`, recording each source that did not evaluate to the expected shape
/// as an `NG1010` issue with ngtsc's `extractComponentStyleUrls` message. Shared by Stage 1 and
/// by Stage 2, which reloads once constants imported from other files are known.
pub(crate) async fn load_style_urls(
    sources: &[StyleUrlSource],
    data: &mut ComponentData,
    host: &dyn crate::host::AnalysisHost,
    containing: &crate::host::ModuleId,
) {
    let (styles_from_urls, style_urls, issues) =
        resolve_style_urls(sources, host, containing).await;
    data.styles_from_urls = Some(styles_from_urls);
    data.style_urls = Some(style_urls);
    data.style_url_issues = issues;
}

async fn resolve_style_urls(
    sources: &[StyleUrlSource],
    host: &dyn crate::host::AnalysisHost,
    containing: &crate::host::ModuleId,
) -> (Vec<String>, Vec<UrlData>, Vec<ValueIssue>) {
    let mut pending_urls: Vec<(String, Option<oxc_span::Span>)> = Vec::new();
    let mut issues = Vec::new();

    for source in sources {
        match source {
            StyleUrlSource::Single {
                url,
                span,
                string_literal_span,
            } => {
                let Some(url) = url.get_optional() else {
                    issues.push(ValueIssue::wrong_type_of(
                        *span,
                        url.raw(),
                        "styleUrl must be a string",
                    ));
                    continue;
                };
                pending_urls.push((url, *string_literal_span));
            }
            StyleUrlSource::List { urls, span } => {
                let Some(urls) = urls.get_optional() else {
                    issues.push(ValueIssue::wrong_type_of(
                        *span,
                        urls.raw(),
                        "styleUrls must be an array of strings",
                    ));
                    continue;
                };
                for url in urls.0 {
                    pending_urls.push((url, None));
                }
            }
        }
    }

    let loaded = futures::future::join_all(pending_urls.into_iter().map(
        |(url, string_literal_span)| async move {
            let kind = crate::host::ResourceKind::Style;
            load_url(host, containing, url, kind, string_literal_span).await
        },
    ))
    .await;

    let mut styles_from_urls = Vec::new();
    let mut style_urls = Vec::with_capacity(loaded.len());
    for (url_data, content) in loaded {
        styles_from_urls.extend(content);
        style_urls.push(url_data);
    }

    (styles_from_urls, style_urls, issues)
}

fn strip_bom(content: &str) -> String {
    content.strip_prefix('\u{feff}').unwrap_or(content).to_owned()
}

/// Resource ID, kind, loaded content, and optional host load error returned by
/// [`resolve_and_load_resource`].
pub(crate) struct LoadedResource {
    pub id: String,
    pub id_kind: crate::host::IdKind,
    pub content: Option<String>,
    pub error: Option<String>,
}

/// Resolve and read `url` for `containing` through `host`.
///
/// Returns `Ok(None)` when the host reports the resource does not exist, `Err(HostError)` when
/// `resolve_resource` itself fails, or `Ok(Some(LoadedResource))` with the resolved ID (and either
/// `content`, `error` from `host.load`, or both `None` when `host.load` returned `Ok(None)`).
pub(crate) async fn resolve_and_load_resource(
    host: &dyn crate::host::AnalysisHost,
    containing: &crate::host::ModuleId,
    url: &str,
    kind: crate::host::ResourceKind,
) -> Result<Option<LoadedResource>, crate::host::HostError> {
    let Some(resolved) = host.resolve_resource(containing, url, kind).await? else {
        return Ok(None);
    };
    let (content, error) = match resolved.code {
        Some(code) => (Some(strip_bom(&code)), None),
        None => {
            let load_kind = match kind {
                crate::host::ResourceKind::Template => crate::host::LoadKind::Template,
                crate::host::ResourceKind::Style => crate::host::LoadKind::Style,
            };
            match host.load(&resolved.id, load_kind, false).await {
                Ok(Some(loaded)) => (Some(strip_bom(&loaded.code)), None),
                Ok(None) => (None, None),
                Err(err) => (None, Some(err.message)),
            }
        }
    };
    Ok(Some(LoadedResource {
        id: resolved.id.to_string(),
        id_kind: resolved.id_kind,
        content,
        error,
    }))
}

/// Resolve and read `url` into its [`UrlData`] and the file's text when it could be read. A URL
/// the host cannot resolve keeps an empty `resolved_path` and no `id_kind`.
pub(crate) async fn load_url(
    host: &dyn crate::host::AnalysisHost,
    containing: &crate::host::ModuleId,
    url: String,
    kind: crate::host::ResourceKind,
    string_literal_span: Option<oxc_span::Span>,
) -> (UrlData, Option<String>) {
    let kind_label = match kind {
        crate::host::ResourceKind::Template => "template",
        crate::host::ResourceKind::Style => "stylesheet",
    };
    match resolve_and_load_resource(host, containing, &url, kind).await {
        Err(err) => {
            let message = format!("Failed to resolve {kind_label} '{url}': {}", err.message);
            let unresolved = UrlData {
                url,
                resolved_path: String::new(),
                id_kind: None,
                string_literal_span,
                is_missing: true,
                host_error: Some(message),
            };
            (unresolved, None)
        }
        Ok(None) => {
            let unresolved = UrlData {
                url,
                resolved_path: String::new(),
                id_kind: None,
                string_literal_span,
                is_missing: true,
                host_error: None,
            };
            (unresolved, None)
        }
        Ok(Some(loaded)) => {
            let host_error = loaded
                .error
                .map(|msg| format!("Failed to load {kind_label} '{url}': {msg}"));
            let url_data = UrlData {
                url,
                resolved_path: loaded.id,
                id_kind: Some(loaded.id_kind),
                string_literal_span,
                is_missing: loaded.content.is_none(),
                host_error,
            };
            (url_data, loaded.content)
        }
    }
}

/// Read the template `source` names, relative to the component's own `containing` module, into
/// `data.template_url` and `data.template`. A value that did not evaluate to a string leaves
/// `data.template_url` unset, which `validate()` reports as ngtsc's `NG1010`
/// "templateUrl must be a string". Shared by Stage 1 and by Stage 2, which reloads once
/// constants imported from other files are known.
pub(crate) async fn load_template_url(
    source: &TemplateUrlSource,
    data: &mut ComponentData,
    host: &dyn crate::host::AnalysisHost,
    containing: &crate::host::ModuleId,
    eval_file: crate::query::FileId,
) {
    let (template, template_url) = resolve_template_url(source, host, containing, eval_file).await;
    if let Some(template) = template {
        data.template = Some(template);
    }
    if let Some(template_url) = template_url {
        data.template_url = Some(template_url);
    }
}

async fn resolve_template_url(
    source: &TemplateUrlSource,
    host: &dyn crate::host::AnalysisHost,
    containing: &crate::host::ModuleId,
    eval_file: crate::query::FileId,
) -> (Option<Resolved<String>>, Option<UrlData>) {
    let Some(url) = source.url.get_optional() else {
        return (None, None);
    };

    let kind = crate::host::ResourceKind::Template;
    let (template_url, content) =
        load_url(host, containing, url, kind, source.string_literal_span).await;
    let template =
        content.map(|content| Resolved::from_syntax(ResolvedValue::String(content), eval_file));
    (template, Some(template_url))
}

/// Extract each well-formed `myImport(MyComponent)` entry, recording an issue (rather than a
/// diagnostic — `validate()` owns those) for every malformed shape ngtsc reports `NG1010` on.
/// Check order matches the reference: call expression, then callee, then arity, then argument.
/// https://github.com/angular/angular/blob/e3ac727/packages/compiler-cli/src/ngtsc/annotations/component/src/util.ts#L167-L241
fn extract_foreign_imports_from_ast(
    value: &Expression,
) -> (Option<Vec<ForeignImportData>>, Vec<ForeignImportIssue>) {
    let mut issues = Vec::new();
    let Expression::ArrayExpression(arr) = value.get_inner_expression() else {
        issues.push(ForeignImportIssue {
            kind: ForeignImportIssueKind::NotAnArray,
            span: value.span(),
        });
        return (None, issues);
    };
    let mut entries = Vec::with_capacity(arr.elements.len());
    for elem in &arr.elements {
        // Array holes and spreads are not call expressions either; ngtsc reports the same
        // shape error for them.
        let Some(Expression::CallExpression(call)) = elem
            .as_expression()
            .map(|el_expr| el_expr.get_inner_expression())
        else {
            issues.push(ForeignImportIssue {
                kind: ForeignImportIssueKind::EntryNotCall,
                span: elem.span(),
            });
            continue;
        };
        if !matches!(
            call.callee.get_inner_expression(),
            Expression::Identifier(_)
        ) {
            issues.push(ForeignImportIssue {
                kind: ForeignImportIssueKind::CalleeNotIdentifier,
                span: call.callee.span(),
            });
            continue;
        }
        if call.arguments.len() != 1 {
            issues.push(ForeignImportIssue {
                kind: ForeignImportIssueKind::WrongArity,
                span: elem.span(),
            });
            continue;
        }
        let arg_ident = match call.arguments[0]
            .as_expression()
            .map(|arg| arg.get_inner_expression())
        {
            Some(Expression::Identifier(arg_ident)) => arg_ident,
            _ => {
                issues.push(ForeignImportIssue {
                    kind: ForeignImportIssueKind::ArgNotIdentifier,
                    span: call.arguments[0].span(),
                });
                continue;
            }
        };
        entries.push(ForeignImportData {
            name: arg_ident.name.to_string(),
            span: call.span,
        });
    }
    (Some(entries), issues)
}

#[cfg(test)]
mod tests {
    use super::*;
    use oxc_allocator::Allocator;
    use oxc_parser::Parser;
    use oxc_span::SourceType;

    /// Parse `source` as a single expression and run `extract_foreign_imports_from_ast` on it,
    /// returning each entry's `(name, sliced call text)` plus each recorded issue's
    /// `(kind, sliced span text)`.
    #[allow(clippy::type_complexity)]
    fn extract(
        source: &str,
    ) -> (
        Option<Vec<(String, String)>>,
        Vec<(ForeignImportIssueKind, String)>,
    ) {
        let allocator = Allocator::default();
        let ret = Parser::new(&allocator, source, SourceType::ts()).parse();
        let Some(oxc_ast::ast::Statement::ExpressionStatement(stmt)) = ret.program.body.first()
        else {
            panic!("expected a single expression statement");
        };
        let (entries, issues) = extract_foreign_imports_from_ast(&stmt.expression);
        (
            entries.map(|entries| {
                entries
                    .iter()
                    .map(|fi| {
                        (
                            fi.name.clone(),
                            source[fi.span.start as usize..fi.span.end as usize].to_string(),
                        )
                    })
                    .collect()
            }),
            issues
                .iter()
                .map(|issue| {
                    (
                        issue.kind,
                        source[issue.span.start as usize..issue.span.end as usize].to_string(),
                    )
                })
                .collect(),
        )
    }

    #[test]
    fn keeps_valid_entries_with_any_callee_identifier() {
        let (got, issues) = extract("[frameworkImport(FancyButton), myImport(OtherCmp)]");
        assert_eq!(
            got.unwrap(),
            vec![
                (
                    "FancyButton".to_string(),
                    "frameworkImport(FancyButton)".to_string()
                ),
                ("OtherCmp".to_string(), "myImport(OtherCmp)".to_string()),
            ]
        );
        assert_eq!(issues, vec![]);
    }

    #[test]
    fn records_issue_per_malformed_entry() {
        let (got, issues) =
            extract("[bad, two(A, B), obj.member(C), fn(x.y), frameworkImport(Kept)]");
        assert_eq!(
            got.unwrap(),
            vec![("Kept".to_string(), "frameworkImport(Kept)".to_string())]
        );
        assert_eq!(
            issues,
            vec![
                (ForeignImportIssueKind::EntryNotCall, "bad".to_string()),
                (ForeignImportIssueKind::WrongArity, "two(A, B)".to_string()),
                (
                    ForeignImportIssueKind::CalleeNotIdentifier,
                    "obj.member".to_string()
                ),
                (ForeignImportIssueKind::ArgNotIdentifier, "x.y".to_string()),
            ]
        );
    }

    #[test]
    fn non_array_value_records_issue() {
        let (got, issues) = extract("SHARED_IMPORTS");
        assert!(got.is_none());
        assert_eq!(
            issues,
            vec![(
                ForeignImportIssueKind::NotAnArray,
                "SHARED_IMPORTS".to_string()
            )]
        );
    }
}
