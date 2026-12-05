use super::api::{DeclarationMetadata, ResolvedHostDirectiveMetadata};
#[cfg(feature = "napi")]
use napi_derive::napi;

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpanMetadata {
    pub start: u32,
    pub end: u32,
}

impl SpanMetadata {
    pub fn new(span: oxc_span::Span, converter: &crate::utils::Utf8ToUtf16) -> Self {
        let mut start = span.start;
        let mut end = span.end;
        if let Some(mut c) = converter.converter() {
            c.convert_offset(&mut start);
            c.convert_offset(&mut end);
        }
        Self { start, end }
    }

    /// A span kept in UTF-8 byte offsets, the unit of every span the analyzer holds internally
    /// (the Rust emitter slices the source `&str` with them). Only a wire projection
    /// (`to_wire`) may re-express it in UTF-16 code units, through [`Self::to_utf16`].
    pub fn from_byte_span(span: oxc_span::Span) -> Self {
        Self {
            start: span.start,
            end: span.end,
        }
    }

    /// Re-expresses a span built with [`Self::from_byte_span`] in the UTF-16 code units the JS
    /// side of the napi boundary indexes strings with.
    pub fn to_utf16(self, converter: &crate::utils::Utf8ToUtf16) -> Self {
        Self::new(oxc_span::Span::new(self.start, self.end), converter)
    }
}

/// Text to splice into the source at `position`, a UTF-16 offset.
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextInsertionMetadata {
    pub position: u32,
    pub text: String,
}

impl TextInsertionMetadata {
    pub fn new(position: u32, text: String, converter: &crate::utils::Utf8ToUtf16) -> Self {
        let mut position = position;
        if let Some(mut c) = converter.converter() {
            c.convert_offset(&mut position);
        }
        Self { position, text }
    }
}

/// One binding introduced by a static `import` declaration.
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportBindingMetadata {
    /// Source span of the individual specifier (`Foo`, `Foo as Bar`, `type Foo`, or `* as ns`).
    pub span: SpanMetadata,
    /// Identifier bound in the importing file.
    pub local: String,
    /// Exported symbol name (`"default"` for default imports, `None` for namespace imports).
    pub imported: Option<String>,
    /// True when `local` is referenced outside stripped decorator metadata (`@Component.imports`).
    pub eagerly_referenced: bool,
    /// True when `local` has a surviving value-position reference; ngtsc decides `@defer`
    /// eligibility on this. `eagerly_referenced` then decides whether a deferrable import is
    /// deleted outright or has its non-type specifiers converted to `type`.
    pub value_referenced: bool,
    /// True for `import type { X }` / `import { type X }` (ignored by ngtsc's deferrability check).
    pub is_type: bool,
}

/// Static `import` declaration metadata used for `@defer` import pruning; deferral is
/// all-or-nothing per declaration (`DeferredSymbolTracker`).
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportDeclarationMetadata {
    /// Statement span for diagnostic anchoring.
    pub span: SpanMetadata,
    /// `span` extended over any trailing line terminator for clean removal (diagnostics use `span`
    /// so the squiggle stays on one line).
    pub removal_span: SpanMetadata,
    /// Raw module specifier.
    pub specifier: String,
    /// Introduced bindings (empty for bare side-effect imports).
    pub bindings: Vec<ImportBindingMetadata>,
}

impl ImportDeclarationMetadata {
    pub(crate) fn to_wire(
        info: &crate::analyzer::ImportDeclarationInfo,
        converter: &crate::utils::Utf8ToUtf16,
    ) -> Self {
        Self {
            span: SpanMetadata::new(info.span, converter),
            removal_span: SpanMetadata::new(info.removal_span, converter),
            specifier: info.specifier.clone(),
            bindings: info
                .bindings
                .iter()
                .map(|binding| ImportBindingMetadata {
                    span: SpanMetadata::new(binding.span, converter),
                    local: binding.local.clone(),
                    imported: binding.imported.clone(),
                    eagerly_referenced: binding.eagerly_referenced,
                    value_referenced: binding.value_referenced,
                    is_type: binding.is_type,
                })
                .collect(),
        }
    }
}

/// A top-level `import X = …` statement, which the emitter hoists like the `import` declarations.
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportEqualsDeclarationMetadata {
    /// Statement span, including a leading `export`.
    pub span: SpanMetadata,
    /// `span` extended over any trailing line terminator for clean removal.
    pub removal_span: SpanMetadata,
}

impl ImportEqualsDeclarationMetadata {
    pub(crate) fn to_wire(
        info: &crate::analyzer::ImportEqualsDeclarationInfo,
        converter: &crate::utils::Utf8ToUtf16,
    ) -> Self {
        Self {
            span: SpanMetadata::new(info.span, converter),
            removal_span: SpanMetadata::new(info.removal_span, converter),
        }
    }
}

/// Implicit signal `debugName` insertion (`signalMetadataTransform`).
/// https://github.com/angular/angular/blob/5b525f9/packages/compiler-cli/src/ngtsc/transform/src/implicit_signal_debug_name_transform.ts#L11-L93
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignalDebugNameMetadata {
    /// UTF-16 insertion offset (after `{` when spreading into options, or at the end of the call's arguments).
    pub position: u32,
    /// Unescaped variable or property name.
    pub debug_name: String,
    /// Spread `debugName` into the existing options object literal instead of appending an argument.
    pub into_options: bool,
    /// Whether a `, ` separator is needed (after when spreading into non-empty options, before when appending).
    pub needs_separator: bool,
    /// Prepend `undefined, ` when appending options to a zero-argument call whose first parameter is the initial value.
    pub prepend_undefined: bool,
}

impl SignalDebugNameMetadata {
    pub(crate) fn to_wire(
        insertion: &crate::analyzer::signal_debug_name::SignalDebugNameInsertion,
        converter: &crate::utils::Utf8ToUtf16,
    ) -> Self {
        use crate::analyzer::signal_debug_name::SignalDebugNameInsertionKind;
        let mut position = insertion.position;
        if let Some(mut c) = converter.converter() {
            c.convert_offset(&mut position);
        }
        let (into_options, needs_separator, prepend_undefined) = match insertion.kind {
            SignalDebugNameInsertionKind::Arguments {
                has_arguments,
                prepend_undefined,
            } => (false, has_arguments, prepend_undefined),
            SignalDebugNameInsertionKind::Options { has_properties } => {
                (true, has_properties, false)
            }
        };
        Self {
            position,
            debug_name: insertion.debug_name.clone(),
            into_options,
            needs_separator,
            prepend_undefined,
        }
    }
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyAnimationTriggerNames {
    pub static_trigger_names: Vec<String>,
    pub includes_dynamic_animations: bool,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnimationTriggerEntryMetadata {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage_span: Option<SpanMetadata>,
    pub is_potential_shared: bool,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TypeRefMetadata {
    pub name: String,
    pub module_specifier: String,
    pub symbol: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub span: Option<SpanMetadata>,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TypeParameterMetadata {
    pub name: String,
    pub representation: String,
    pub representation_with_default: String,
    pub has_default: bool,
    pub type_refs: Option<Vec<TypeRefMetadata>>,
}

impl TypeParameterMetadata {
    /// Rebase/resolve relative module specifiers in this type parameter's type references
    /// from `declaring_path` into `consumer_path` using the given reference strategy. A `None`
    /// `consumer_path` is a [`crate::host::IdKind::Virtual`] consumer.
    pub fn resolve_specifiers(
        &mut self,
        strategy: &dyn crate::analyzer::import_emit::ReferenceEmitStrategy,
        declaring_path: &std::path::Path,
        consumer_path: Option<&std::path::Path>,
    ) {
        let Some(type_refs) = &mut self.type_refs else {
            return;
        };
        for r in type_refs {
            r.module_specifier = match consumer_path {
                Some(consumer_path) => strategy.resolve_import_specifier(
                    declaring_path,
                    consumer_path,
                    &r.module_specifier,
                ),
                None => strategy.resolve_import_specifier_for_virtual_consumer(
                    declaring_path,
                    &r.module_specifier,
                ),
            };
        }
    }
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderField {
    pub span: SpanMetadata,
    pub is_forward_ref: bool,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DependencyMetadata {
    pub token_span: Option<SpanMetadata>,
    pub host: bool,
    pub optional: bool,
    #[cfg_attr(feature = "napi", napi(js_name = "self"))]
    #[serde(rename = "self")]
    pub self_qualifier: bool,
    pub skip_self: bool,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InjectableMetadata {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decorator_name: Option<String>,
    pub provided_in: Option<ProviderField>,
    pub use_class: Option<ProviderField>,
    pub use_existing: Option<ProviderField>,
    pub use_factory: Option<ProviderField>,
    pub use_value: Option<ProviderField>,
    pub args_span: Option<SpanMetadata>,
    pub deps: Option<Vec<DependencyMetadata>>,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceMetadata {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decorator_name: Option<String>,
    pub auto_provided: Option<bool>,
    pub factory: Option<ProviderField>,
    pub args_span: Option<SpanMetadata>,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeclaringNgModule {
    pub file_path: String,
    pub symbol_id: u32,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PipeMetadata {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decorator_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub pure: Option<bool>,
    pub standalone: Option<bool>,
    pub args_span: Option<SpanMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub declaring_ng_module: Option<DeclaringNgModule>,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostDirectiveBinding {
    pub public_name: String,
    pub binding_name: String,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostDirectiveMetadata {
    /// Reference to the host directive class in the emitting file's frame.
    pub directive: ReferenceMetadata,
    pub inputs: Option<Vec<HostDirectiveBinding>>,
    pub outputs: Option<Vec<HostDirectiveBinding>>,
    pub is_forward_ref: bool,
}

/// URL resource (template or stylesheet) referenced in a component decorator, with its resolved
/// path and literal span (used for Kythe cross-references).
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UrlMetadata {
    pub url: String,
    pub resolved_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id_kind: Option<crate::host::IdKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub string_literal_span: Option<SpanMetadata>,
    /// `true` when the resource failed to resolve or load. For `style_urls` entries, this means it
    /// has no corresponding entry in `styles_from_urls`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_missing: Option<bool>,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentImportEntryMetadata {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    pub declaration_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pipe_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_standalone: Option<bool>,
    pub is_potential_shared: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage_span: Option<SpanMetadata>,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentMetadata {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub class_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decorator_name: Option<String>,
    pub selector: Option<String>,
    pub imports: Option<Vec<ReferenceMetadata>>,
    pub template: Option<String>,
    /// Span of an inline string/template literal's content (excluding delimiters; `getTemplateRange`
    /// for `sourceMapping.type === 'direct'`). `None` for external or indirectly computed templates.
    pub template_content_span: Option<SpanMetadata>,
    /// Span of the inline `template` expression (used to anchor template diagnostics).
    pub template_span: Option<SpanMetadata>,
    /// True when an inline `template` is present but not statically resolvable.
    pub template_dynamic: bool,
    /// Span of the `templateUrl` value expression, present whenever the property is, whatever
    /// its syntax. This is the node ngtsc anchors diagnostics about an external template
    /// declaration on (`getTemplateDeclarationNodeForError`), e.g. a stylesheet linked from
    /// the template that cannot be found.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub template_url_span: Option<SpanMetadata>,
    pub template_url: Option<UrlMetadata>,
    pub styles: Option<Vec<String>>,
    pub styles_from_urls: Option<Vec<String>>,
    pub style_urls: Option<Vec<UrlMetadata>>,
    pub standalone: bool,
    pub export_as: Option<Vec<String>>,
    pub schemas: Option<Vec<String>>,
    pub raw_imports_span: Option<SpanMetadata>,
    /// Span of the `imports` property key in `@Component({ imports: ... })`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub imports_key_span: Option<SpanMetadata>,
    /// Preserved `@Component.imports` expression span for local compilation mode.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub imports_factory_span: Option<SpanMetadata>,
    /// Resolved entries of `@Component.imports` (prior to NgModule export expansion), used by
    /// `unusedStandaloneImports` (`NG8113`) validation.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_import_entries: Option<Vec<ComponentImportEntryMetadata>>,
    pub resolved_declarations: Option<Vec<DeclarationMetadata>>,
    /// The component's own `hostDirectives`, resolved in its own frame for the type-check block.
    pub resolved_host_directives: Option<Vec<ResolvedHostDirectiveMetadata>>,
    /// Bare side-effect import specifiers (`import '<specifier>';`) for non-standalone components
    /// whose declaring `@NgModule` is in another file (`LocalCompilationExtraImportsTracker`).
    /// Already projected into this file's frame by Rust; emit verbatim.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_compilation_extra_imports: Option<Vec<String>>,
    /// Syntax of the `host` object literal, for the type-check block.
    pub host_properties: Vec<HostPropertyMetadata>,
    /// The `host` property's value expression span — the node ngtsc anchors host binding
    /// parse/verify diagnostics on.
    pub host_span: Option<SpanMetadata>,
    /// The `host` object reduced by the partial evaluator, in source order. `None` when the
    /// decorator has no `host` field or it did not evaluate to an object.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host_metadata: Option<Vec<HostMetadataEntry>>,
    /// Raw hostDirectives expression from the decorator
    pub host_directives: Option<Vec<HostDirectiveMetadata>>,
    pub providers_span: Option<SpanMetadata>,
    pub view_providers_span: Option<SpanMetadata>,
    /// `encapsulation` resolved to its numeric `ViewEncapsulation` value (`None` when absent or
    /// unresolved; consumers default to `Emulated`).
    /// https://github.com/angular/angular/blob/83622ee/packages/compiler-cli/src/ngtsc/annotations/component/src/handler.ts#L532-L542
    #[serde(skip_serializing_if = "Option::is_none")]
    pub encapsulation: Option<i32>,
    /// `changeDetection` expression as written in the decorator, matching ngtsc's local compilation behavior. `None` when absent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub change_detection: Option<String>,
    /// Resolved numeric `ChangeDetectionStrategy` value (`0` for `OnPush`, `1` for `Default`/`Eager`)
    /// in semantic mode, preserving `0` (unlike `change_detection`, which filters `OnPush`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub change_detection_value: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub change_detection_span: Option<SpanMetadata>,
    pub preserve_whitespaces: Option<bool>,
    pub animations_span: Option<SpanMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub animations_key_span: Option<SpanMetadata>,
    pub animation_trigger_names: Option<LegacyAnimationTriggerNames>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub animation_trigger_entries: Option<Vec<AnimationTriggerEntryMetadata>>,
    pub args_span: Option<SpanMetadata>,
    pub preserved_decorator_properties: Option<Vec<SpanMetadata>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub declaring_ng_module: Option<DeclaringNgModule>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub foreign_imports: Option<Vec<ForeignImportMetadata>>,
    #[serde(default)]
    pub is_jit: bool,
    #[serde(default)]
    pub is_poisoned: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deferred_imports: Option<Vec<ReferenceMetadata>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deferred_imports_by_block:
        Option<std::collections::HashMap<String, Vec<ReferenceMetadata>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deferred_imports_span: Option<SpanMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_deferred_declarations: Option<Vec<DeclarationMetadata>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_deferred_declarations_by_block:
        Option<std::collections::HashMap<String, Vec<DeclarationMetadata>>>,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForeignImportMetadata {
    pub name: String,
    pub span: SpanMetadata,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostPropertyMetadata {
    pub key: ExpressionValueMetadata,
    pub value: ExpressionValueMetadata,
}

/// One entry of the `host` object reduced by the partial evaluator (`Record<string, string | Expression>`).
/// https://github.com/angular/angular/blob/e3ac727/packages/compiler-cli/src/ngtsc/annotations/directive/src/shared.ts#L2021-L2047
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostMetadataEntry {
    pub key: String,
    /// The string the evaluator folded this entry to. Exactly one of `value` and `expression`
    /// is set.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    /// Source text of a value that is not statically evaluable, for verbatim re-emission.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expression: Option<String>,
    /// Span of `expression` in the declaring file, for HMR's local-dependency capture.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expression_span: Option<SpanMetadata>,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectiveMetadata {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decorator_name: Option<String>,
    pub selector: Option<String>,
    pub standalone: bool,
    pub is_structural: bool,
    pub export_as: Option<Vec<String>>,
    /// Syntax of the `host` object literal, for the type-check block.
    pub host_properties: Vec<HostPropertyMetadata>,
    /// The `host` property's value expression span — the node ngtsc anchors host binding
    /// parse/verify diagnostics on.
    pub host_span: Option<SpanMetadata>,
    /// The `host` object reduced by the partial evaluator, in source order. `None` when the
    /// decorator has no `host` field or it did not evaluate to an object.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host_metadata: Option<Vec<HostMetadataEntry>>,
    /// Raw hostDirectives expression from the decorator
    pub host_directives: Option<Vec<HostDirectiveMetadata>>,
    /// The directive's own `hostDirectives`, resolved in its own frame for the type-check block.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_host_directives: Option<Vec<ResolvedHostDirectiveMetadata>>,
    pub providers_span: Option<SpanMetadata>,
    pub args_span: Option<SpanMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub declaring_ng_module: Option<DeclaringNgModule>,
    #[serde(default)]
    pub is_jit: bool,
    #[serde(default)]
    pub is_poisoned: bool,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateGuardMetadata {
    pub input_name: String,
    pub type_: String, // "binding" or "invocation"
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransformMetadata {
    pub kind: String, // "type" or "expression"
    pub span: SpanMetadata,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub type_span: Option<SpanMetadata>,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InputMetadata {
    pub name: String, // class property name
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alias: Option<String>, // binding property name (if different)
    pub required: bool,
    pub is_signal: bool, // true for input() signal version
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decorator_span: Option<SpanMetadata>, // span for @Input() decorator (None for signals)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub property_span: Option<SpanMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transform: Option<TransformMetadata>,
    #[serde(default)]
    pub is_restricted: bool,
    #[serde(default)]
    pub is_literal: bool,
    #[serde(default)]
    pub is_coerced: bool,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputMetadata {
    pub name: String, // class property name
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alias: Option<String>, // binding property name (if different)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decorator_span: Option<SpanMetadata>, // span for @Output() decorator (None for signals)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub property_span: Option<SpanMetadata>,
    #[serde(default)]
    pub is_signal: bool,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryMetadata {
    pub property_name: String,
    pub first: bool,
    pub is_forward_ref: bool,
    /// Predicate expression with `forwardRef` stripped (emitted verbatim when `predicate_selectors`
    /// is `None`, and used for signal query class metadata).
    pub predicate_span: SpanMetadata,
    /// Selector strings when the predicate evaluated to `string[]` (unsplit on commas).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub predicate_selectors: Option<Vec<String>>,
    pub descendants: bool,
    pub emit_distinct_changes_only: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_span: Option<SpanMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options_span: Option<SpanMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options_string: Option<String>,
    pub is_static: bool,
    pub is_signal: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decorator_span: Option<SpanMetadata>,
    pub is_view: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub property_span: Option<SpanMetadata>,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AngularFieldMetadata {
    pub kind: String, // "input" | "output" | "query" | "coercion"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input: Option<InputMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<OutputMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub query: Option<QueryMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub coercion: Option<String>,
}

// NOTE: `ExpressionValueKindMetadata` requires duplicated #[cfg] blocks rather than #[cfg_attr] because
// `napi-derive` proc macro limitations prevent evaluating #[cfg_attr] on individual enum variants
// inside a `#[napi(string_enum)]` container.
#[cfg(feature = "napi")]
#[napi(string_enum)]
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExpressionValueKindMetadata {
    #[napi(value = "string")]
    String,
    #[napi(value = "identifier")]
    Identifier,
    #[napi(value = "unspecified")]
    Unspecified,
}

#[cfg(not(feature = "napi"))]
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExpressionValueKindMetadata {
    String,
    Identifier,
    Unspecified,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpressionValueMetadata {
    pub kind: ExpressionValueKindMetadata,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    pub source_span: SpanMetadata,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostBindingMetadata {
    pub member_name: ExpressionValueMetadata,
    pub arguments: Vec<ExpressionValueMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host_property_name: Option<String>,
    pub decorator_span: SpanMetadata,
    pub member_span: SpanMetadata,
    pub is_accessor: bool,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeclarationTuple {
    /// The local binding: `Bar` in `import {Foo as Bar}`.
    pub local_name: String,
    /// The exported name, when it differs from `local_name`: `Foo` in `import {Foo as Bar}`,
    /// `default` for a default import.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub imported_name: Option<String>,
    pub import_source: Option<String>,
}

impl DeclarationTuple {
    /// The name to look the symbol up by in `import_source`.
    pub fn export_name(&self) -> &str {
        self.imported_name.as_deref().unwrap_or(&self.local_name)
    }
}

/// How to write an import for a symbol, if the consumer decides it needs one.
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportableRef {
    /// Module specifier to import from.
    pub specifier: String,
    /// Exported symbol name on `specifier`.
    pub symbol: String,
}

/// How a consuming file can refer to a symbol. Encodes how to reference the target both in-situ
/// (within the consumer file) and for type-checking (`.ngtypecheck.ts`).
///
/// Fields are independent, not alternatives: a cross-file symbol the consumer already imports has
/// both `local_alias` and an import. Callers pick per use: expressions prefer the local binding,
/// while emits that need a specifier (e.g. extra side-effect imports) read `consumer_import`.
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceMetadata {
    /// How to import the target into the consumer file (in-situ), if not bound locally.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub consumer_import: Option<ImportableRef>,
    /// How to import the target into an external type-checking file (.ngtypecheck.ts).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub typecheck_import: Option<ImportableRef>,
    /// Identifier in the consumer file's lexical scope (for same-file declarations or local aliases).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_alias: Option<String>,
    /// Reason the target could not be imported from its owning package.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub invalid_reason: Option<String>,
    /// `true` when the symbol is declared in the consumer file itself (rather than imported under
    /// a local alias from another file).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub declared_in_consumer: Option<bool>,
}

impl ReferenceMetadata {
    pub(crate) fn for_local_declaration(name: String) -> Self {
        Self {
            consumer_import: None,
            typecheck_import: None,
            local_alias: Some(name),
            invalid_reason: None,
            declared_in_consumer: Some(true),
        }
    }

    pub(crate) fn for_consumer(
        reference: &crate::types::analysis::Reference,
        consumer: crate::query::FileId,
        specifier: Option<String>,
    ) -> Self {
        let declared_in_consumer = reference.is_declared_in(consumer);
        let importable = specifier.map(|specifier| ImportableRef {
            specifier,
            symbol: reference.export_name().to_string(),
        });
        Self {
            consumer_import: importable.clone(),
            typecheck_import: importable,
            local_alias: reference.aliases.get(&consumer).cloned(),
            invalid_reason: None,
            declared_in_consumer: declared_in_consumer.then_some(true),
        }
    }
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NgModuleMetadata {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decorator_name: Option<String>,
    /// True when any declaration or import came from a `forwardRef`-like foreign resolver, so
    /// remote-scope arrays must be wrapped in a closure.
    /// https://github.com/angular/angular/blob/c1829f6/packages/compiler-cli/src/ngtsc/annotations/ng_module/src/handler.ts#L719-L720
    pub remote_scopes_may_require_cycle_protection: bool,
    pub declarations: Option<Vec<ReferenceMetadata>>,
    /// Subset of `declarations` also listed in `exports`, in declaration order (`exportedDeclarations`
    /// for `onlyPublishPublicTypingsForNgModules`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub public_declarations: Option<Vec<ReferenceMetadata>>,
    pub imports: Option<Vec<ReferenceMetadata>>,
    pub injector_imports: Option<Vec<ReferenceMetadata>>,
    pub exports: Option<Vec<ReferenceMetadata>>,
    pub bootstrap: Option<Vec<ReferenceMetadata>>,
    /// `imports` elements to re-emit verbatim into `ɵinj.imports` because they contain a
    /// `ModuleWithProviders` call. `index` is the position in the final list, interleaved
    /// with the resolved injector imports.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub injector_import_raw_spans: Option<Vec<RawInjectorImportMetadata>>,
    pub providers_span: Option<SpanMetadata>,
    pub id_span: Option<SpanMetadata>,
    pub schemas: Option<Vec<String>>,

    pub args_span: Option<SpanMetadata>,

    /// Raw source spans of the `declarations`/`imports`/`exports`/`bootstrap` value
    /// expressions, emitted verbatim in LOCAL compilation mode's `ɵɵsetNgModuleScope`.
    pub declarations_span: Option<SpanMetadata>,
    pub imports_span: Option<SpanMetadata>,
    pub exports_span: Option<SpanMetadata>,
    pub bootstrap_span: Option<SpanMetadata>,
    /// Raw source spans of the top-level `imports`/`exports` array elements, emitted
    /// verbatim (concatenated) in LOCAL compilation mode's `ɵinj.imports`.
    pub local_imports_element_spans: Option<Vec<SpanMetadata>>,
    pub local_exports_element_spans: Option<Vec<SpanMetadata>>,
    /// Syntactic type-tuple representation of `imports` for `emitDeclarationOnly`
    /// (`R3NgModuleMetadataKind.Isolated`), mirroring `transformToTypeTupleExpression` in
    /// `ngtsc/annotations/ng_module/src/handler.ts`. `None` when the slot is absent or an
    /// empty array literal (both emit `never`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub isolated_imports: Option<IsolatedTypeTupleMetadata>,
    /// Syntactic type-tuple representation of `exports` for `emitDeclarationOnly`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub isolated_exports: Option<IsolatedTypeTupleMetadata>,
    pub is_jit: bool,
}

#[cfg(feature = "napi")]
#[napi(string_enum)]
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IsolatedTypeElementKind {
    /// `typeof <span|refs>`: an entity-name expression (`Foo`, `ns.Foo`), optionally
    /// pre-evaluated to one or more references when it aliases a local const.
    #[napi(value = "typeof")]
    Typeof,
    /// `ReturnType<typeof <span>>`: a call expression whose callee is an entity name
    /// (`StoreModule.forFeature(...)`, `fn()`), where `span` covers the callee.
    #[napi(value = "callReturnType")]
    CallReturnType,
    /// `[typeof A, typeof B, ...]`: an element that locally evaluates to an array of
    /// references.
    #[napi(value = "referenceTuple")]
    ReferenceTuple,
    /// `never`: an expression that cannot be represented with `typeof`.
    #[napi(value = "never")]
    Never,
}

#[cfg(not(feature = "napi"))]
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IsolatedTypeElementKind {
    Typeof,
    CallReturnType,
    ReferenceTuple,
    Never,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IsolatedTypeElementMetadata {
    pub kind: IsolatedTypeElementKind,
    /// Source span to slice: the unwrapped entity name for `Typeof`, the callee entity name
    /// for `CallReturnType`, or the offending expression for `Never` diagnostics.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub span: Option<SpanMetadata>,
    /// Resolved references when the element was folded through the partial evaluator (a single
    /// reference for `Typeof`, or the full list for `ReferenceTuple`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub references: Option<Vec<ReferenceMetadata>>,
    /// Nested tuple elements when `kind` is `ReferenceTuple` and the tuple was expanded from a
    /// same-file `const` array containing non-reference elements (such as `CallReturnType`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elements: Option<Vec<IsolatedTypeElementMetadata>>,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IsolatedTypeTupleMetadata {
    /// True when the decorator slot was written as an array literal (`imports: [...]`), so the
    /// emitter wraps `elements` in a tuple `[...]`; false when the whole slot is a single
    /// non-array expression (`imports: MY_IMPORTS`), emitted bare as `typeof MY_IMPORTS`.
    pub is_array_literal: bool,
    pub elements: Vec<IsolatedTypeElementMetadata>,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RawInjectorImportMetadata {
    pub index: u32,
    pub span: SpanMetadata,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostListenerMetadata {
    pub method_name: ExpressionValueMetadata, // class method name
    #[serde(skip_serializing_if = "Option::is_none")]
    pub event_name: Option<ExpressionValueMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_event_name: Option<String>,
    pub args: Vec<ExpressionValueMetadata>, // arguments like ['$event']
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime_args: Option<Vec<String>>,
    pub decorator_span: SpanMetadata,
    pub member_span: SpanMetadata,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConstructorParamMetadata {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub type_name: Option<String>,
    /// Boxed runtime constructor name (`String`, `Boolean`, `Number`, `Object`, `Array`,
    /// `Function`) for non-`TSTypeReference` parameter types (primitives, literals, arrays/tuples,
    /// functions/constructors, type predicates, and nullable `T | null` unions), mirroring
    /// `ngtsc`'s `downlevel_decorators_transform` for `jit: true` `static ctorParameters`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub jit_type_name: Option<String>,
    /// Whether the parameter carries a TypeScript type annotation in source (`param.type != null`
    /// in `downlevel_decorators_transform`). Untyped, undecorated parameters emit `null` in
    /// `jit: true` `static ctorParameters`, whereas typed parameters whose type has no runtime
    /// value emit `{ type: undefined }`.
    pub has_type: bool,
    pub is_type_only: bool,
    /// Whether `type_name` was resolved to a declaration that has a runtime value, either in this
    /// file or by chasing the import across files. References we could not resolve at all —
    /// ambient globals, members of an ambient namespace, specifiers outside the compilation — are
    /// emitted optimistically, so the `ɵsetClassMetadata` entry has to be guarded with
    /// `@ts-ignore`. This is the inverse of ngtsc's `TypeValueReference#valueUnverified`.
    pub is_value_verified: bool,
    pub decorators: Vec<DecoratorMetadata>,
}

impl ConstructorParamMetadata {
    /// The wire projection: decorator spans re-expressed in UTF-16 code units (see
    /// [`DecoratorMetadata::to_wire`]).
    pub fn to_wire(&self, converter: &crate::utils::Utf8ToUtf16) -> Self {
        Self {
            decorators: self
                .decorators
                .iter()
                .map(|d| d.to_wire(converter))
                .collect(),
            ..self.clone()
        }
    }
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecoratorArg {
    pub value: String,
    pub is_literal: bool,
}

/// A single decorator captured on a class member or constructor parameter for `ɵsetClassMetadata`.
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecoratorMetadata {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub canonical_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub args: Option<Vec<DecoratorArg>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decorator_span: Option<SpanMetadata>,
    /// Span of the decorator's argument list (first arg start..last arg end), used to emit the
    /// `args: [...]` of `ɵsetClassMetadata` verbatim from source. `None` when there are no args.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub args_span: Option<SpanMetadata>,
    /// Pre-rendered argument string with type arguments stripped (e.g. for `ChildComponent<T>` -> `ChildComponent`),
    /// emitted when generic type arguments are stripped for static block compatibility in `ɵsetClassMetadata`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub args_string: Option<String>,
    /// Whether the decorator is imported from `@angular/core`. Only Angular decorators are
    /// captured in the `ɵsetClassMetadata` constructor-parameter metadata.
    /// https://github.com/angular/angular/blob/83622ee/packages/compiler-cli/src/ngtsc/annotations/common/src/metadata.ts#L172-L179
    pub is_angular: bool,
}

impl DecoratorMetadata {
    /// The wire projection. While held in the analyzer's `ClassData`, `decorator_span` and
    /// `args_span` are UTF-8 byte offsets ([`SpanMetadata::from_byte_span`]) like every other
    /// internal span, since the Rust emitter slices the source `&str` with them; the JS side
    /// indexes strings in UTF-16 code units, so they are converted here.
    pub fn to_wire(&self, converter: &crate::utils::Utf8ToUtf16) -> Self {
        Self {
            decorator_span: self.decorator_span.map(|s| s.to_utf16(converter)),
            args_span: self.args_span.map(|s| s.to_utf16(converter)),
            ..self.clone()
        }
    }
}

/// A non-static, non-private class member that carries at least one decorator. Mirrors the
/// per-member entries ngtsc builds for the property-decorator map of `ɵsetClassMetadata`.
/// https://github.com/angular/angular/blob/83622ee/packages/compiler-cli/src/ngtsc/annotations/common/src/metadata.ts#L91-L131
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecoratedMemberMetadata {
    pub property_name: String,
    /// Whether the member name must be quoted (the name node is a string literal).
    pub is_string_literal: bool,
    pub decorators: Vec<DecoratorMetadata>,
}

impl DecoratedMemberMetadata {
    /// The wire projection: decorator spans re-expressed in UTF-16 code units (see
    /// [`DecoratorMetadata::to_wire`]).
    pub fn to_wire(&self, converter: &crate::utils::Utf8ToUtf16) -> Self {
        Self {
            decorators: self
                .decorators
                .iter()
                .map(|d| d.to_wire(converter))
                .collect(),
            ..self.clone()
        }
    }
}

/// Which primitive a [`ConstEnumMemberMetadata::value`] encodes.
// NOTE: duplicated #[cfg] blocks rather than #[cfg_attr] for the same `napi-derive` reason as
// `ExpressionValueKindMetadata`.
#[cfg(feature = "napi")]
#[napi(string_enum)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConstEnumMemberKind {
    #[napi(value = "string")]
    String,
    #[napi(value = "number")]
    Number,
    #[napi(value = "boolean")]
    Boolean,
    #[napi(value = "null")]
    Null,
    #[napi(value = "undefined")]
    Undefined,
}

#[cfg(not(feature = "napi"))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConstEnumMemberKind {
    String,
    Number,
    Boolean,
    Null,
    Undefined,
}

/// A const enum member the HMR update callback receives as an object-literal entry (const
/// enums are inlined by TypeScript and have no runtime object to pass by reference).
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConstEnumMemberMetadata {
    pub key: String,
    pub kind: ConstEnumMemberKind,
    /// The primitive's text: the raw string, the JS number (`js_number_to_string`), `true` /
    /// `false`; empty for `null` and `undefined`.
    pub value: String,
}

/// A read of a root-scope value binding (import, class, function, enum, variable) inside this
/// class's Angular decorator metadata — the identifiers ngtsc's `PotentialTopLevelReadsVisitor`
/// finds in the `WrappedNodeExpr`s of a compiled component. The TypeScript layer keeps the
/// ones whose `span` falls inside source text it actually re-emits and passes them to the HMR
/// update callback.
/// https://github.com/angular/angular/blob/e3ac727/packages/compiler-cli/src/ngtsc/hmr/src/extract_dependencies.ts#L229-L263
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopLevelReferenceMetadata {
    pub name: String,
    pub span: SpanMetadata,
    /// The identifier is the object of a `Name.member` access and resolves to a `const enum`.
    pub is_const_enum: bool,
    /// The const enum's members when every one folded to a primitive. `None` with
    /// `is_const_enum` set means a member did not; ngtsc disables HMR for the class then.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub const_enum_members: Option<Vec<ConstEnumMemberMetadata>>,
}

/// Extracted metadata for the private `ɵngControlCreate` control directive lifecycle hook.
/// Mirrors ngtsc's `extractControlDirectiveDefinition` (`R3DirectiveMetadata['controlCreate']`).
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ControlCreateMetadata {
    pub pass_through_input: Option<String>,
}

#[cfg_attr(feature = "napi", napi(object))]
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassMetadata {
    pub symbol_id: u32,
    pub span: SpanMetadata,
    pub decorated_span: SpanMetadata,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name_span: Option<SpanMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub class_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub r#ref: Option<ReferenceMetadata>,

    #[serde(skip_serializing_if = "Option::is_none")]
    pub constructor_params: Option<Vec<ConstructorParamMetadata>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub member_decorators: Option<Vec<DecoratedMemberMetadata>>,
    pub later_declaration_references: Vec<SpanMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decorator_function_spans: Option<Vec<SpanMetadata>>,
    /// Root-scope value bindings read inside the class's Angular decorator metadata, for HMR's
    /// local-dependency capture. Only collected when the analyzer runs with `enable_hmr`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_level_references: Option<Vec<TopLevelReferenceMetadata>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub injectable: Option<InjectableMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub service: Option<ServiceMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub component: Option<ComponentMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub directive: Option<DirectiveMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pipe: Option<PipeMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ng_module: Option<NgModuleMetadata>,
    pub fields: Vec<AngularFieldMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flattened_fields: Option<Vec<AngularFieldMetadata>>,
    /// Member API surface pre-derived from `fields`: `model()` members are expanded into a
    /// signal input plus a `<name>Change` output, and inputs matched by an
    /// `ngAcceptInputType_` coercion member are marked coerced. Query lists are sorted
    /// signal-first, then `first`, then the rest (stable). `fields` stays on the wire for
    /// consumers that need the raw per-member view (TCB adapter, indexer).
    pub inputs: Vec<InputMetadata>,
    pub outputs: Vec<OutputMetadata>,
    pub queries: Vec<QueryMetadata>,
    pub view_queries: Vec<QueryMetadata>,
    /// Every span the preprocessor must delete for this class: the class's Angular decorators
    /// plus each member-level `@Input`/`@Output`/query/`@HostBinding`/`@HostListener`
    /// decorator.
    pub removal_spans: Vec<SpanMetadata>,
    /// Edits adding the `@nocollapse` tsickle would have put on static properties had the
    /// class decorators not been stripped. Apply only when annotating for Closure Compiler.
    pub nocollapse_insertions: Vec<TextInsertionMetadata>,
    /// The ready-to-splice `declare static ngAcceptInputType_...` member block for
    /// decorator-based inputs with a `transform`, empty when there are none.
    pub coercion_members: String,
    pub host_bindings: Vec<HostBindingMetadata>,
    pub host_listeners: Vec<HostListenerMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub type_parameters: Option<Vec<TypeParameterMetadata>>,

    pub has_ng_template_context_guard: bool,
    pub ng_template_guards: Vec<TemplateGuardMetadata>,
    pub has_ng_field_directive: bool,
    pub public_methods: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_animation_trigger_names: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub signal_members: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub super_class: Option<DeclarationTuple>,
    pub uses_inheritance: bool,
    pub uses_on_changes: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub control_create: Option<ControlCreateMetadata>,
    pub is_exported: bool,
    pub has_non_exported_bounds: bool,
    #[serde(default)]
    pub has_non_angular_class_decorators: bool,
}
