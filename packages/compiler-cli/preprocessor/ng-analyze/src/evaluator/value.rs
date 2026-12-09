//! Owned value types produced by partial static evaluation.
//!
//! Mirror of `@angular/compiler-cli`'s `ngtsc/partial_evaluator` `ResolvedValue` union
//! (`result.ts`, `dynamic.ts`, `synthetic.ts`, `builtin.ts`), adapted to oxc's arena-allocated
//! AST: every type here is fully owned (`'static`) so values can outlive the `ParsedFile` arena
//! they were computed from and be cached across query boundaries.
//!
//! Two additions over upstream:
//! - [`ResolvedValue::Incomplete`]: a structured *hole* recording a reference the evaluation
//!   could not chase in the current [`crate::evaluator::EvalMode`] (e.g. an import binding in
//!   `Syntax` mode). Holes appear inside the value tree and are keyed by [`HoleKey`] so the
//!   semantic driver can resolve them and re-run with a [`ResolvedEnv`].
//! - A closed [`SyntheticValue`] enum instead of upstream's generic `SyntheticValue<T>`.

use crate::analyzer::ImportKind;
use crate::query::{FileId, ReferenceId};
use crate::types::analysis::OwningReference;
use oxc_span::Span;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};

/// A value resulting from partial static evaluation. Owned — no arena lifetimes.
///
/// `PartialEq` (but not `Eq`/`Hash`) because [`ResolvedValue::Number`] carries an `f64` with JS
/// semantics (`NaN != NaN`). Hole identity uses [`HoleKey`] / [`fingerprint`] instead.
#[derive(Clone, Debug, PartialEq)]
pub enum ResolvedValue {
    String(String),
    /// JS number semantics (use [`js_number_to_string`] for string coercion).
    Number(f64),
    Boolean(bool),
    Null,
    Undefined,
    Array(Vec<ResolvedValue>),
    /// Insertion-ordered string-keyed map (upstream uses `Map<string, ResolvedValue>`).
    Map(ValueMap),
    Reference(ValueReference),
    EnumValue(Box<EnumValue>),
    KnownFn(KnownFn),
    Synthetic(SyntheticValue),
    Dynamic(Box<DynamicValue>),
    Incomplete(Box<IncompleteValue>),
    Named {
        span: Span,
        value: Box<ResolvedValue>,
        synthetic: bool,
    },
}

impl ResolvedValue {
    pub fn dynamic(file: FileId, span: Span, reason: DynamicReason) -> Self {
        ResolvedValue::Dynamic(Box::new(DynamicValue { file, span, reason }))
    }

    pub fn incomplete(
        file: FileId,
        span: Span,
        node_id: Option<oxc_semantic::NodeId>,
        dep: IncompleteDep,
    ) -> Self {
        ResolvedValue::Incomplete(Box::new(IncompleteValue {
            file,
            span,
            node_id,
            dep,
            transparent: true,
            spread: None,
            synthetic: false,
            identifiers: Vec::new(),
            expressions: Vec::new(),
        }))
    }

    pub fn is_dynamic(&self) -> bool {
        match self {
            ResolvedValue::Dynamic(_) => true,
            ResolvedValue::Named { value, .. } => value.is_dynamic(),
            _ => false,
        }
    }

    pub fn is_incomplete(&self) -> bool {
        match self {
            ResolvedValue::Incomplete(_) => true,
            ResolvedValue::Named { value, .. } => value.is_incomplete(),
            _ => false,
        }
    }

    /// True if any node in this value tree is an [`IncompleteValue`] hole.
    pub fn contains_incomplete(&self) -> bool {
        match self {
            ResolvedValue::Incomplete(_) => true,
            ResolvedValue::Array(items) => items.iter().any(|v| v.contains_incomplete()),
            ResolvedValue::Map(map) => map.iter().any(|(_, v)| v.contains_incomplete()),
            ResolvedValue::EnumValue(ev) => ev.resolved.contains_incomplete(),
            ResolvedValue::KnownFn(kf) => kf.children().iter().any(|v| v.contains_incomplete()),
            ResolvedValue::Named { value, .. } => value.contains_incomplete(),
            _ => false,
        }
    }

    /// True if any node in this value tree is a [`DynamicValue`].
    pub fn contains_dynamic(&self) -> bool {
        match self {
            ResolvedValue::Dynamic(_) => true,
            ResolvedValue::Array(items) => items.iter().any(|v| v.contains_dynamic()),
            ResolvedValue::Map(map) => map.iter().any(|(_, v)| v.contains_dynamic()),
            ResolvedValue::EnumValue(ev) => ev.resolved.contains_dynamic(),
            ResolvedValue::KnownFn(kf) => kf.children().iter().any(|v| v.contains_dynamic()),
            ResolvedValue::Named { value, .. } => value.contains_dynamic(),
            _ => false,
        }
    }

    pub fn unwrap_named(&self) -> &Self {
        let mut curr = self;
        while let ResolvedValue::Named { value, .. } = curr {
            curr = value.as_ref();
        }
        curr
    }

    pub fn unwrap_named_mut(&mut self) -> &mut Self {
        let mut curr = self;
        while let ResolvedValue::Named { value, .. } = curr {
            curr = value.as_mut();
        }
        curr
    }

    pub fn into_unwrapped_named(self) -> Self {
        let mut curr = self;
        while let ResolvedValue::Named { value, .. } = curr {
            curr = *value;
        }
        curr
    }

    /// True when any reference in this value tree satisfies `f`.
    pub fn any_reference<F>(&self, f: &mut F) -> bool
    where
        F: FnMut(&ValueReference) -> bool,
    {
        match self {
            Self::Reference(r) => f(r),
            Self::Array(items) => items.iter().any(|item| item.any_reference(f)),
            Self::Map(map) => map.iter().any(|(_, val)| val.any_reference(f)),
            Self::EnumValue(enum_val) => f(&enum_val.enum_ref),
            Self::KnownFn(kf) => kf.children().iter().any(|item| item.any_reference(f)),
            Self::Synthetic(SyntheticValue::ModuleWithProviders { ng_module, .. }) => f(ng_module),
            Self::Named { value, .. } => value.any_reference(f),
            _ => false,
        }
    }

    pub fn mutate_references<F>(&mut self, f: &mut F)
    where
        F: FnMut(&mut ValueReference),
    {
        match self {
            Self::Reference(r) => f(r),
            Self::Array(items) => {
                for item in items {
                    item.mutate_references(f);
                }
            }
            Self::Map(map) => {
                for (_, val) in map.iter_mut() {
                    val.mutate_references(f);
                }
            }
            Self::EnumValue(enum_val) => {
                f(&mut enum_val.enum_ref);
            }
            Self::KnownFn(kf) => {
                for item in kf.children_mut() {
                    item.mutate_references(f);
                }
            }
            Self::Named { value, .. } => {
                value.mutate_references(f);
            }
            _ => {}
        }
    }
}

/// Insertion-ordered string-keyed map preserving JS object literal iteration order.
// TODO(perf): swap to `indexmap` if evaluated object literals ever get large enough to matter.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ValueMap {
    entries: Vec<(String, ResolvedValue)>,
}

impl ValueMap {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn get(&self, key: &str) -> Option<&ResolvedValue> {
        self.entries.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    pub fn contains_key(&self, key: &str) -> bool {
        self.entries.iter().any(|(k, _)| k == key)
    }

    /// Insert preserving first-insertion order; a duplicate key overwrites in place
    /// (JS object literal semantics: later keys win, position stays).
    pub fn insert(&mut self, key: String, value: ResolvedValue) {
        if let Some(entry) = self.entries.iter_mut().find(|(k, _)| *k == key) {
            entry.1 = value;
        } else {
            self.entries.push((key, value));
        }
    }

    pub fn iter(&self) -> impl Iterator<Item = &(String, ResolvedValue)> {
        self.entries.iter()
    }

    pub fn iter_mut(&mut self) -> impl Iterator<Item = &mut (String, ResolvedValue)> {
        self.entries.iter_mut()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

/// The kind of declaration a [`ValueReference`] points at.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DeclKind {
    Class,
    Function,
    /// A static method on a class; [`ValueReference::name`] names the class and
    /// [`ValueReference::member`] the method.
    StaticMethod,
    Enum,
    /// A `const enum`. Kept apart from [`DeclKind::Enum`] because TypeScript inlines its
    /// members, so it has no runtime object to pass by reference (HMR hands out its members
    /// as an object literal instead, like ngtsc's `getRuntimeRepresentation`).
    ConstEnum,
    /// e.g. `declare const` with no statically reducible value (upstream parity).
    Variable,
    Other,
}

/// Owned reference to a declaration in some file (`imports/src/references.ts`).
#[derive(Clone, Debug)]
pub struct ValueReference {
    /// File containing the declaration.
    pub file: FileId,
    /// Declared name of the top-level symbol (class/function/enum/variable name).
    pub name: String,
    /// `Some("forRoot")` when this references a static class member; `name` then names the
    /// owning class and `kind` is [`DeclKind::StaticMethod`].
    pub member: Option<String>,
    /// Hint: symbol id of the top-level symbol in the *current parse* of `file`. Consumers must
    /// fall back to a name lookup if the parse generation may have changed.
    pub reference_id: Option<ReferenceId>,
    /// Byte span of the referenced declaration (the member's span when `member` is `Some`).
    pub span: Span,
    pub kind: DeclKind,
    /// Package this symbol was reached through (`bestGuessOwningModule` analogue).
    pub owning_reference: Option<crate::types::analysis::OwningReference>,
    /// True when produced through a foreign-function resolver (`Reference.synthetic`): the
    /// original expression's runtime value may differ, so identity-sensitive consumers must not
    /// reuse its identifier.
    pub synthetic: bool,
    /// Local binding names in each file traversed to reach this symbol. A file absent from this
    /// list cannot name the symbol and must import it.
    pub aliases: Vec<(FileId, String)>,
    /// True when exported under the reserved `default` key (`export default class Foo {}`).
    pub is_default_export: bool,
    /// Identifier nodes traversed while resolving this reference (`Reference.identifiers` in
    /// `imports/src/references.ts`). Excluded from equality and hashing.
    pub identifiers: Vec<(FileId, Span)>,
    /// Namespace property-access expressions (`ns.Foo`) traversed while resolving this reference
    /// (`Reference.expressions` in `imports/src/references.ts`). Excluded from equality and
    /// hashing.
    pub expressions: Vec<(FileId, Span)>,
}

impl ValueReference {
    pub fn identity_in_expression(&self, file: FileId, container: Span) -> Option<Span> {
        self.identifiers
            .iter()
            .find(|&&(id_file, id_span)| {
                id_file == file && id_span.start >= container.start && id_span.end <= container.end
            })
            .map(|&(_, id_span)| id_span)
    }

    pub fn origin_for_diagnostics(&self, file: FileId, container: Span, fallback: Span) -> Span {
        self.identity_in_expression(file, container)
            .unwrap_or(fallback)
    }

    /// First local identifier or namespace property-access span for this reference in `file`
    /// (`Reference.getExpressionIn` in `imports/src/references.ts`).
    pub fn expression_in(&self, file: FileId) -> Option<Span> {
        self.identifiers
            .iter()
            .chain(self.expressions.iter())
            .find(|&&(id_file, _)| id_file == file)
            .map(|&(_, span)| span)
    }
}

impl PartialEq for ValueReference {
    fn eq(&self, other: &Self) -> bool {
        self.file == other.file
            && self.name == other.name
            && self.member == other.member
            && self.reference_id == other.reference_id
            && self.span == other.span
            && self.kind == other.kind
            && self.owning_reference == other.owning_reference
            && self.synthetic == other.synthetic
            && self.aliases == other.aliases
            && self.is_default_export == other.is_default_export
    }
}

impl Eq for ValueReference {}

impl Hash for ValueReference {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.file.hash(state);
        self.name.hash(state);
        self.member.hash(state);
        self.reference_id.hash(state);
        self.span.hash(state);
        self.kind.hash(state);
        self.owning_reference.hash(state);
        self.synthetic.hash(state);
        self.aliases.hash(state);
        self.is_default_export.hash(state);
    }
}

/// Mirror of upstream `EnumValue` (`result.ts`): a single enum member.
#[derive(Clone, Debug, PartialEq)]
pub struct EnumValue {
    /// Reference to the enum declaration (`kind` is [`DeclKind::Enum`] or
    /// [`DeclKind::ConstEnum`]).
    pub enum_ref: ValueReference,
    /// Member name.
    pub name: String,
    /// The member's statically resolved value.
    pub resolved: ResolvedValue,
}

/// Mirror of upstream `KnownFn` subclasses (`builtin.ts`): statically evaluable built-in
/// methods, each capturing its receiver.
#[derive(Clone, Debug, PartialEq)]
pub enum KnownFn {
    ArraySlice(Vec<ResolvedValue>),
    ArrayConcat(Vec<ResolvedValue>),
    StringConcat(String),
}

impl KnownFn {
    /// The receiver values captured by this built-in.
    pub fn children(&self) -> &[ResolvedValue] {
        match self {
            KnownFn::ArraySlice(receiver) | KnownFn::ArrayConcat(receiver) => receiver,
            KnownFn::StringConcat(_) => &[],
        }
    }

    /// Mutable counterpart of [`Self::children`].
    pub fn children_mut(&mut self) -> &mut [ResolvedValue] {
        match self {
            KnownFn::ArraySlice(receiver) | KnownFn::ArrayConcat(receiver) => receiver,
            KnownFn::StringConcat(_) => &mut [],
        }
    }

    /// Rebuild the same variant with its receiver passed through `f`.
    pub fn map_receiver(self, f: impl FnOnce(Vec<ResolvedValue>) -> Vec<ResolvedValue>) -> Self {
        match self {
            KnownFn::ArraySlice(receiver) => KnownFn::ArraySlice(f(receiver)),
            KnownFn::ArrayConcat(receiver) => KnownFn::ArrayConcat(f(receiver)),
            KnownFn::StringConcat(_) => self,
        }
    }

    pub fn evaluate(self, file: FileId, span: Span, args: Vec<ResolvedValue>) -> ResolvedValue {
        match self {
            KnownFn::ArraySlice(receiver) => {
                // Parity: only the zero-argument `arr.slice()` form is supported.
                // https://github.com/angular/angular/blob/5b525f9/packages/compiler-cli/src/ngtsc/partial_evaluator/src/builtin.ts#L19-L25
                if args.is_empty() {
                    ResolvedValue::Array(receiver)
                } else {
                    ResolvedValue::dynamic(file, span, DynamicReason::Unknown)
                }
            }
            KnownFn::ArrayConcat(receiver) => {
                let mut result = receiver;
                for arg in args {
                    match arg {
                        ResolvedValue::Array(items) => result.extend(items),
                        ResolvedValue::Dynamic(d) => {
                            result.push(chain_dynamic_boxed(file, span, d));
                        }
                        other => result.push(other),
                    }
                }
                ResolvedValue::Array(result)
            }
            KnownFn::StringConcat(receiver) => {
                let mut result = receiver;
                for arg in args {
                    let arg = match arg {
                        ResolvedValue::EnumValue(ev) => ev.resolved,
                        other => other,
                    };
                    match arg {
                        ResolvedValue::String(s) => result.push_str(&s),
                        ResolvedValue::Number(n) => result.push_str(&js_number_to_string(n)),
                        ResolvedValue::Boolean(b) => {
                            result.push_str(if b { "true" } else { "false" })
                        }
                        ResolvedValue::Null => result.push_str("null"),
                        ResolvedValue::Undefined => result.push_str("undefined"),
                        _ => return ResolvedValue::dynamic(file, span, DynamicReason::Unknown),
                    }
                }
                ResolvedValue::String(result)
            }
        }
    }
}

/// Mirror of upstream `DynamicValue.fromDynamicInput` (`dynamic.ts`), except an inner dynamic
/// already at `(file, span)` passes through unwrapped: spans are node identity here, so wrapping
/// would chain the node to itself.
pub(crate) fn chain_dynamic(file: FileId, span: Span, inner: DynamicValue) -> ResolvedValue {
    chain_dynamic_boxed(file, span, Box::new(inner))
}

/// [`chain_dynamic`] for an already-boxed [`DynamicValue`]. Reuses the allocation (free on the
/// identity path); this runs once per evaluated expression.
pub(crate) fn chain_dynamic_boxed(
    file: FileId,
    span: Span,
    inner: Box<DynamicValue>,
) -> ResolvedValue {
    if inner.span == span && inner.file == file {
        ResolvedValue::Dynamic(inner)
    } else {
        ResolvedValue::dynamic(file, span, DynamicReason::DynamicInput(inner))
    }
}

/// Mirror of upstream `SyntheticValue<T>` (`synthetic.ts`). Property access or calls on synthetic
/// values produce `Dynamic(SyntheticInput)`.
#[derive(Clone, Debug, PartialEq)]
pub enum SyntheticValue {
    /// `ResolvedModuleWithProviders` (`annotations/ng_module/src/module_with_providers.ts`):
    /// the result of a `Module.forRoot(...)`-style call whose return type names the module.
    ModuleWithProviders {
        /// The resolved `ngModule` class (`kind == DeclKind::Class`).
        ng_module: ValueReference,
        /// Span of the originating `X.forRoot(...)` call, in `call_file`.
        call_span: Span,
        call_file: FileId,
    },
}

/// Mirror of upstream `DynamicValue` (`dynamic.ts`): a node that could not be statically
/// evaluated, with a reason that may chain to the root cause.
#[derive(Clone, Debug, PartialEq)]
pub struct DynamicValue {
    /// File containing the dynamic expression.
    pub file: FileId,
    /// Span of the dynamic expression.
    pub span: Span,
    pub reason: DynamicReason,
}

impl DynamicValue {
    /// Follow [`DynamicReason::DynamicInput`] links to the innermost cause
    /// (the core of upstream `traceDynamicValue`).
    pub fn root_cause(&self) -> &DynamicValue {
        match &self.reason {
            DynamicReason::DynamicInput(inner) => inner.root_cause(),
            _ => self,
        }
    }
}

/// Mirror of upstream `DynamicValueReason`, with payloads folded into the variants, plus
/// driver-produced reasons for cross-file resolution failures.
#[derive(Clone, Debug, PartialEq)]
pub enum DynamicReason {
    /// A sub-expression was dynamic; chains to it (upstream `DYNAMIC_INPUT`).
    DynamicInput(Box<DynamicValue>),
    /// A string could not be determined statically — computed object key or template
    /// substitution (upstream `DYNAMIC_STRING`).
    DynamicString,
    /// A reference to an external declaration that could not be evaluated
    /// (upstream `EXTERNAL_REFERENCE`).
    ExternalReference(Box<ValueReference>),
    /// Syntax the interpreter does not support (upstream `UNSUPPORTED_SYNTAX`).
    UnsupportedSyntax,
    /// An identifier with no resolvable declaration, e.g. `window`
    /// (upstream `UNKNOWN_IDENTIFIER`); carries the identifier text.
    UnknownIdentifier(String),
    /// A value resolved, but had the wrong type for the operation performed on it
    /// (upstream `INVALID_EXPRESSION_TYPE`).
    InvalidExpressionType,
    /// A function body that is not a single `return` statement
    /// (upstream `COMPLEX_FUNCTION_CALL`).
    ComplexFunctionCall,
    /// Property access or call on a [`SyntheticValue`] (upstream `SYNTHETIC_INPUT`).
    SyntheticInput,
    // ---- Driver-produced reasons (Semantic mode demotes unresolvable holes to these). ----
    /// An import whose target could not be resolved or evaluated in Semantic mode.
    UnresolvedImport(Box<UnresolvedReference>),
    /// Evaluation followed a cycle of imports/exports back to itself.
    ImportCycle,
    /// Cross-file recursion exceeded the depth limit.
    DepthLimit,
    /// The named export was not found in the target module.
    ExportNotFound,
    /// A `ModuleWithProviders` return type without a generic type argument (upstream `NG6005`).
    ModuleWithProvidersMissingGeneric { symbol_name: String },
    Unknown,
}

/// An import binding whose target lives in another file.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct UnresolvedReference {
    /// File containing the import binding (and resolution context for relative specifiers).
    pub importer: FileId,
    /// The module specifier (e.g. `./shared` or `@angular/router`).
    pub specifier: String,
    /// Which binding of the module is referenced (named/default/namespace).
    pub symbol: ImportKind,
    /// The local name of the import binding in the importer's file (`None` for namespace members like `ns.Foo`).
    pub local_name: Option<String>,
    /// Whether this reference came from property access on a namespace import (e.g. `ns.Member`).
    pub is_namespace_member: bool,
}

/// Cross-file dependency hole inside an evaluated value tree.
///
/// A tree containing any hole is non-final until re-evaluated or substituted with a
/// [`ResolvedEnv`].
#[derive(Clone, Debug)]
pub struct IncompleteValue {
    /// File in which the hole originated.
    pub file: FileId,
    /// Span of the originating expression (not part of env-key identity).
    pub span: Span,
    pub node_id: Option<oxc_semantic::NodeId>,
    pub dep: IncompleteDep,
    /// True when substituting the env entry yields the final value directly; false when propagated
    /// through an enclosing operation (spread, operator, call, etc.) that requires re-evaluation.
    pub transparent: bool,
    /// Upstream `Reference.synthetic`, preserved on the hole until it is filled (e.g. `forwardRef(() => ImportedDir)`).
    pub synthetic: bool,
    /// `Some` when the hole is a spread element (`...expr`) whose completed value must be spliced
    /// into the enclosing list; `node_id` is the spread's argument. Never `transparent`. Needed
    /// because the env key alone cannot tell `...LIST` from `LIST[0]`.
    pub spread: Option<SpreadArgument>,
    /// Identifier nodes traversed while producing this transparent hole, transferred onto a
    /// resolved [`ValueReference`] when the hole is filled.
    pub identifiers: Vec<(FileId, Span)>,
    /// Namespace property-access expressions (`ns.Foo`) traversed while producing this
    /// transparent hole, transferred onto a resolved [`ValueReference`] when the hole is filled.
    pub expressions: Vec<(FileId, Span)>,
}

impl PartialEq for IncompleteValue {
    fn eq(&self, other: &Self) -> bool {
        self.file == other.file
            && self.span == other.span
            && self.node_id == other.node_id
            && self.dep == other.dep
            && self.transparent == other.transparent
            && self.synthetic == other.synthetic
            && self.spread == other.spread
    }
}

/// The argument of a spread hole (`...expr`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SpreadArgument {
    /// `expr` is the hole's dependency itself (`...LIST`, or a parameter bound to it): the env
    /// entry is the value to splice.
    Dependency,
    /// `expr` is a larger expression over the dependency (`...LIST.slice()`): the value to
    /// splice comes from re-evaluating `node_id` with the env.
    Expression,
}

impl IncompleteValue {
    /// Whether the env entry for [`Self::key`] directly completes this hole without re-evaluating
    /// an enclosing expression. A hole propagated out of `LIST[0]` or `LIST.concat(..)` shares the
    /// key but stands for a different value, which only re-evaluation can produce.
    pub fn is_env_value(&self) -> bool {
        self.transparent || self.spread == Some(SpreadArgument::Dependency)
    }

    /// This hole as the spread element at `span` whose argument is `argument`. A hole that is
    /// already a spread stays one, so completing one spread with another is idempotent.
    pub(crate) fn into_spread(
        mut self,
        span: Span,
        argument: Option<oxc_semantic::NodeId>,
    ) -> Self {
        if self.spread.is_some() {
            return self;
        }
        self.spread = Some(if self.transparent {
            SpreadArgument::Dependency
        } else {
            SpreadArgument::Expression
        });
        self.transparent = false;
        self.identifiers.clear();
        self.expressions.clear();
        self.span = span;
        self.node_id = argument.or(self.node_id);
        self
    }

    /// Identity of this hole for the [`ResolvedEnv`]. Span-independent: every use of the same
    /// import binding shares one env entry, and call holes are keyed by callee + argument
    /// fingerprint so the same call site under different parameter scopes keys separately.
    pub fn key(&self) -> HoleKey {
        match &self.dep {
            IncompleteDep::Reference(target) => HoleKey::Reference(target.clone()),
            IncompleteDep::AmbientGlobal { file, name } => HoleKey::AmbientGlobal {
                file: *file,
                name: name.clone(),
            },
            IncompleteDep::Member { base, member } => HoleKey::Member {
                base: base.clone(),
                member: member.clone(),
            },
            IncompleteDep::Call { callee, args } => HoleKey::Call {
                callee: callee.clone(),
                args_fingerprint: fingerprint_args(args),
            },
        }
    }
}

/// What a hole is waiting on.
#[derive(Clone, Debug, PartialEq)]
pub enum IncompleteDep {
    /// An import binding used as a value — the reference we couldn't chase.
    Reference(UnresolvedReference),
    /// An unbound identifier in value position that may resolve to an ambient global value
    /// declared in one of the tsconfig's `.d.ts` files (e.g. `declare var COMPILED: boolean`).
    AmbientGlobal { file: FileId, name: String },
    /// Property access on a [`ValueReference`] whose declaration lives in another file
    /// (e.g. `.forRoot` on a resolved foreign class reference).
    Member {
        base: ValueReference,
        member: String,
    },
    /// A call whose callee is a function-like [`ValueReference`] in another file; the
    /// arguments were evaluated in the current file (and may themselves contain holes).
    Call {
        callee: ValueReference,
        args: Vec<ResolvedValue>,
    },
}

/// Identity of a hole, used as the [`ResolvedEnv`] key. `Eq + Hash` — [`ResolvedValue`] itself
/// cannot be (`f64`), so call identity uses a structural [`fingerprint`] of the arguments.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum HoleKey {
    Reference(UnresolvedReference),
    AmbientGlobal {
        file: FileId,
        name: String,
    },
    Member {
        base: ValueReference,
        member: String,
    },
    Call {
        callee: ValueReference,
        args_fingerprint: u64,
    },
}

/// Resolved-holes environment supplied by the semantic driver's fixpoint loop. Empty in
/// `Syntax` mode.
pub type ResolvedEnv = HashMap<HoleKey, ResolvedValue>;

/// Walk a value tree collecting all holes, deduplicated by [`HoleKey`]. Driver entry point.
pub fn collect_holes(value: &ResolvedValue) -> Vec<IncompleteValue> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    visit_holes(value, &mut |hole| {
        if seen.insert(hole.key()) {
            out.push(hole.clone());
        }
    });
    out
}

/// Walk a value tree collecting the holes that only a re-evaluation of their node can
/// complete (not [`IncompleteValue::is_env_value`]), one per node (`file`, `span`).
pub fn collect_reevaluation_holes(value: &ResolvedValue) -> Vec<IncompleteValue> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    visit_holes(value, &mut |hole| {
        if !hole.is_env_value() && seen.insert((hole.file, hole.span)) {
            out.push(hole.clone());
        }
    });
    out
}

/// Visit every hole of a value tree, a Call hole's argument holes before the Call hole.
fn visit_holes(value: &ResolvedValue, visit: &mut impl FnMut(&IncompleteValue)) {
    match value {
        ResolvedValue::Incomplete(hole) => {
            // A Call hole's arguments may themselves contain holes that must resolve first.
            if let IncompleteDep::Call { args, .. } = &hole.dep {
                for arg in args {
                    visit_holes(arg, visit);
                }
            }
            visit(hole);
        }
        ResolvedValue::Array(items) => {
            for item in items {
                visit_holes(item, visit);
            }
        }
        ResolvedValue::Map(map) => {
            for (_, v) in map.iter() {
                visit_holes(v, visit);
            }
        }
        ResolvedValue::EnumValue(ev) => visit_holes(&ev.resolved, visit),
        ResolvedValue::KnownFn(kf) => {
            for item in kf.children() {
                visit_holes(item, visit);
            }
        }
        ResolvedValue::Named { value, .. } => visit_holes(value, visit),
        _ => {}
    }
}

/// Mark a foreign-function resolver's result synthetic (upstream `visitFfrExpression`), including holes.
pub fn mark_value_synthetic(value: ResolvedValue) -> ResolvedValue {
    match value {
        ResolvedValue::Reference(mut reference) => {
            reference.synthetic = true;
            ResolvedValue::Reference(reference)
        }
        ResolvedValue::Synthetic(SyntheticValue::ModuleWithProviders {
            mut ng_module,
            call_span,
            call_file,
        }) => {
            ng_module.synthetic = true;
            ResolvedValue::Synthetic(SyntheticValue::ModuleWithProviders {
                ng_module,
                call_span,
                call_file,
            })
        }
        ResolvedValue::Incomplete(mut hole) => {
            hole.synthetic = true;
            ResolvedValue::Incomplete(hole)
        }
        ResolvedValue::Named {
            span,
            value: inner,
            synthetic: _,
        } => ResolvedValue::Named {
            span,
            value: Box::new(mark_value_synthetic(*inner)),
            synthetic: true,
        },
        other => other,
    }
}
/// Anchor a dynamic value that filled a hole onto the local referencing node `(file, span)`,
/// matching upstream's `visitExpression` postlude.
fn anchor_on_hole(value: ResolvedValue, (file, span): (FileId, Span)) -> ResolvedValue {
    match value {
        ResolvedValue::Dynamic(dynamic) => chain_dynamic_boxed(file, span, dynamic),
        other => other,
    }
}

/// Point an ambient global that no `.d.ts` declares at its identifier rather than at the
/// expression wrapping it.
fn anchor_unknown_ambient_identifier(
    hole: &IncompleteValue,
    mut filled: ResolvedValue,
) -> ResolvedValue {
    let is_ambient = matches!(hole.dep, IncompleteDep::AmbientGlobal { .. });
    match &mut filled {
        ResolvedValue::Dynamic(d)
            if is_ambient && matches!(d.reason, DynamicReason::UnknownIdentifier(_)) =>
        {
            d.span = hole.identifiers.first().map_or(hole.span, |&(_, s)| s);
        }
        _ => {}
    }
    filled
}

/// Fill holes in place on an owned tree using `env` (for [`IncompleteValue::is_env_value`] holes)
/// or `ast_results` (for re-evaluated enclosing expressions, keyed by hole span).
pub fn substitute(
    value: ResolvedValue,
    env: &ResolvedEnv,
    ast_results: &std::collections::HashMap<oxc_span::Span, ResolvedValue>,
) -> ResolvedValue {
    if !value.contains_incomplete() {
        return value;
    }
    match value {
        ResolvedValue::Incomplete(ref hole) => {
            let anchor = (hole.file, hole.span);
            let inherit = |mut filled: ResolvedValue| {
                if hole.spread.is_none() {
                    if let ResolvedValue::Reference(ref mut r) = filled.unwrap_named_mut() {
                        if !r.synthetic {
                            for &id in &hole.identifiers {
                                if !r.identifiers.contains(&id) {
                                    r.identifiers.push(id);
                                }
                            }
                            for &expr in &hole.expressions {
                                if !r.expressions.contains(&expr) {
                                    r.expressions.push(expr);
                                }
                            }
                        }
                    }
                }
                if hole.synthetic {
                    mark_value_synthetic(filled)
                } else {
                    filled
                }
            };
            let env_value = env.get(&hole.key()).filter(|_| hole.is_env_value());
            if let Some(replacement) = env_value {
                let filled = inherit(substitute(replacement.clone(), env, ast_results));
                return anchor_on_hole(anchor_unknown_ambient_identifier(hole, filled), anchor);
            }
            if let Some(reevaluated) = ast_results.get(&hole.span) {
                return anchor_on_hole(inherit(reevaluated.clone()), anchor);
            }
            value
        }
        ResolvedValue::Array(items) => {
            ResolvedValue::Array(substitute_items(items, env, ast_results))
        }
        ResolvedValue::Map(mut map) => {
            for entry in map.iter_mut() {
                let v = std::mem::replace(&mut entry.1, ResolvedValue::Undefined);
                entry.1 = substitute(v, env, ast_results);
            }
            ResolvedValue::Map(map)
        }
        ResolvedValue::EnumValue(mut ev) => {
            let resolved = std::mem::replace(&mut ev.resolved, ResolvedValue::Undefined);
            ev.resolved = substitute(resolved, env, ast_results);
            ResolvedValue::EnumValue(ev)
        }
        ResolvedValue::KnownFn(kf) => ResolvedValue::KnownFn(
            kf.map_receiver(|items| substitute_items(items, env, ast_results)),
        ),
        ResolvedValue::Named {
            span,
            value,
            synthetic,
        } => {
            let inner_subst = substitute(*value, env, ast_results);
            match inner_subst {
                ResolvedValue::Incomplete(_) | ResolvedValue::Dynamic(_) => ResolvedValue::Named {
                    span,
                    value: Box::new(inner_subst),
                    synthetic,
                },
                other => other,
            }
        }
        other => other,
    }
}

/// Substitute each item of an array literal or `KnownFn` receiver, splicing (rather than
/// nesting) what a spread hole (`[...HOLE]`) completes to.
fn substitute_items(
    items: Vec<ResolvedValue>,
    env: &ResolvedEnv,
    ast_results: &std::collections::HashMap<oxc_span::Span, ResolvedValue>,
) -> Vec<ResolvedValue> {
    let mut new_items = Vec::with_capacity(items.len());
    for item in items {
        let Some(spread_at) = spread_hole_anchor(&item) else {
            new_items.push(substitute(item, env, ast_results));
            continue;
        };
        splice_spread(
            substitute(item, env, ast_results),
            spread_at,
            &mut new_items,
        );
    }
    new_items
}

/// Where a spread hole stands, or `None` for any other value.
fn spread_hole_anchor(value: &ResolvedValue) -> Option<(FileId, Span)> {
    let ResolvedValue::Incomplete(hole) = value.unwrap_named() else {
        return None;
    };
    hole.spread.map(|_| (hole.file, hole.span))
}

/// Splice what the spread element at `spread_at` completed to into `out`, with the same
/// outcomes as evaluating the spread directly (upstream `visitSpreadElement`): an array
/// splices, a dynamic value chains onto the spread, and any other value is an invalid spread.
fn splice_spread(value: ResolvedValue, spread_at: (FileId, Span), out: &mut Vec<ResolvedValue>) {
    let (file, span) = spread_at;
    match value.into_unwrapped_named() {
        ResolvedValue::Array(items) => out.extend(items),
        ResolvedValue::Incomplete(hole) => {
            out.push(ResolvedValue::Incomplete(Box::new(
                hole.into_spread(span, None),
            )));
        }
        ResolvedValue::Dynamic(dynamic) => out.push(chain_dynamic_boxed(file, span, dynamic)),
        _ => out.push(ResolvedValue::dynamic(
            file,
            span,
            DynamicReason::InvalidExpressionType,
        )),
    }
}

/// The first spread hole among `items`: until it completes, the element count of the array
/// holding it, and every position from it on, are unknown.
pub(crate) fn first_spread_hole(items: &[ResolvedValue]) -> Option<&ResolvedValue> {
    items
        .iter()
        .find(|item| spread_hole_anchor(item).is_some())
        .map(ResolvedValue::unwrap_named)
}

/// Rewrite every surviving [`IncompleteValue`] hole into a [`DynamicValue`] after Stage 2
/// resolution fails. `Incomplete` is only meaningful in Syntax mode; demoting leaves consumers a
/// single fallback branch and keeps them from resolving a hole outside the query system (which
/// would bypass dependency recording).
pub fn demote_incomplete_to_dynamic(value: ResolvedValue) -> ResolvedValue {
    match value {
        ResolvedValue::Incomplete(hole) => {
            let ident_span = hole.identifiers.first().map_or(hole.span, |&(_, s)| s);
            let is_wrapped_ambient =
                matches!(hole.dep, IncompleteDep::AmbientGlobal { .. }) && hole.span != ident_span;
            let inner_span = if is_wrapped_ambient {
                ident_span
            } else {
                hole.span
            };
            let inner_reason = match hole.dep {
                IncompleteDep::Reference(unresolved) => {
                    DynamicReason::UnresolvedImport(Box::new(unresolved))
                }
                IncompleteDep::AmbientGlobal { name, .. } => DynamicReason::UnknownIdentifier(name),
                IncompleteDep::Member { base, .. } => {
                    DynamicReason::ExternalReference(Box::new(base))
                }
                IncompleteDep::Call { callee, .. } => {
                    DynamicReason::ExternalReference(Box::new(callee))
                }
            };
            let reason = if hole.transparent && !is_wrapped_ambient {
                inner_reason
            } else {
                DynamicReason::DynamicInput(Box::new(DynamicValue {
                    file: hole.file,
                    span: inner_span,
                    reason: inner_reason,
                }))
            };
            ResolvedValue::dynamic(hole.file, hole.span, reason)
        }
        ResolvedValue::Array(items) => ResolvedValue::Array(
            items
                .into_iter()
                .map(demote_incomplete_to_dynamic)
                .collect(),
        ),
        ResolvedValue::Map(mut map) => {
            for entry in map.iter_mut() {
                let v = std::mem::replace(&mut entry.1, ResolvedValue::Undefined);
                entry.1 = demote_incomplete_to_dynamic(v);
            }
            ResolvedValue::Map(map)
        }
        ResolvedValue::EnumValue(mut ev) => {
            let resolved = std::mem::replace(&mut ev.resolved, ResolvedValue::Undefined);
            ev.resolved = demote_incomplete_to_dynamic(resolved);
            ResolvedValue::EnumValue(ev)
        }
        ResolvedValue::KnownFn(kf) => ResolvedValue::KnownFn(kf.map_receiver(|items| {
            items
                .into_iter()
                .map(demote_incomplete_to_dynamic)
                .collect()
        })),
        ResolvedValue::Named {
            span,
            value,
            synthetic,
        } => ResolvedValue::Named {
            span,
            value: Box::new(demote_incomplete_to_dynamic(*value)),
            synthetic,
        },
        other => other,
    }
}

/// Whether `value` contains any surviving [`IncompleteDep::AmbientGlobal`] hole.
pub(crate) fn contains_ambient_global_hole(value: &ResolvedValue) -> bool {
    match value {
        ResolvedValue::Incomplete(hole) => matches!(hole.dep, IncompleteDep::AmbientGlobal { .. }),
        ResolvedValue::Array(items) => items.iter().any(contains_ambient_global_hole),
        ResolvedValue::Map(map) => map.iter().any(|(_, v)| contains_ambient_global_hole(v)),
        ResolvedValue::EnumValue(ev) => contains_ambient_global_hole(&ev.resolved),
        ResolvedValue::KnownFn(kf) => kf.children().iter().any(contains_ambient_global_hole),
        ResolvedValue::Named { value, .. } => contains_ambient_global_hole(value),
        _ => false,
    }
}

/// Demotes only [`IncompleteDep::AmbientGlobal`] holes to `UnknownIdentifier` dynamics while
/// leaving cross-file import/member/call holes intact, for Stage 1 callers that inspect
/// `ResolvedValue` directly without running `driver.rs`.
pub(crate) fn demote_ambient_global_holes(value: ResolvedValue) -> ResolvedValue {
    match value {
        ResolvedValue::Incomplete(hole) => {
            if matches!(hole.dep, IncompleteDep::AmbientGlobal { .. }) {
                demote_incomplete_to_dynamic(ResolvedValue::Incomplete(hole))
            } else {
                ResolvedValue::Incomplete(hole)
            }
        }
        ResolvedValue::Array(items) => {
            ResolvedValue::Array(items.into_iter().map(demote_ambient_global_holes).collect())
        }
        ResolvedValue::Map(mut map) => {
            for entry in map.iter_mut() {
                let v = std::mem::replace(&mut entry.1, ResolvedValue::Undefined);
                entry.1 = demote_ambient_global_holes(v);
            }
            ResolvedValue::Map(map)
        }
        ResolvedValue::EnumValue(mut ev) => {
            let resolved = std::mem::replace(&mut ev.resolved, ResolvedValue::Undefined);
            ev.resolved = demote_ambient_global_holes(resolved);
            ResolvedValue::EnumValue(ev)
        }
        ResolvedValue::KnownFn(kf) => ResolvedValue::KnownFn(
            kf.map_receiver(|items| items.into_iter().map(demote_ambient_global_holes).collect()),
        ),
        ResolvedValue::Named {
            span,
            value,
            synthetic,
        } => ResolvedValue::Named {
            span,
            value: Box::new(demote_ambient_global_holes(*value)),
            synthetic,
        },
        other => other,
    }
}

/// Record `(consumer_file, name)` in `aliases` on non-synthetic references to an ambient global
/// declared in `dts_file` so `Reference::is_in_scope_of(consumer_file)` is `true` and emission
/// uses the bare global identifier rather than attempting a relative import to a script `.d.ts`.
pub(crate) fn record_ambient_global_alias(
    value: ResolvedValue,
    dts_file: FileId,
    consumer_file: FileId,
    name: &str,
) -> ResolvedValue {
    let add_alias = |ref_val: &mut ValueReference| {
        if !ref_val.synthetic
            && ref_val.file == dts_file
            && ref_val.name == name
            && !ref_val.aliases.iter().any(|(f, _)| *f == consumer_file)
        {
            ref_val.aliases.push((consumer_file, name.to_string()));
        }
    };
    match value {
        ResolvedValue::Reference(mut ref_val) => {
            add_alias(&mut ref_val);
            ResolvedValue::Reference(ref_val)
        }
        ResolvedValue::Array(items) => ResolvedValue::Array(
            items
                .into_iter()
                .map(|v| record_ambient_global_alias(v, dts_file, consumer_file, name))
                .collect(),
        ),
        ResolvedValue::Map(mut map) => {
            for entry in map.iter_mut() {
                let v = std::mem::replace(&mut entry.1, ResolvedValue::Undefined);
                entry.1 = record_ambient_global_alias(v, dts_file, consumer_file, name);
            }
            ResolvedValue::Map(map)
        }
        ResolvedValue::EnumValue(mut ev) => {
            add_alias(&mut ev.enum_ref);
            let resolved = std::mem::replace(&mut ev.resolved, ResolvedValue::Undefined);
            ev.resolved = record_ambient_global_alias(resolved, dts_file, consumer_file, name);
            ResolvedValue::EnumValue(ev)
        }
        ResolvedValue::KnownFn(kf) => ResolvedValue::KnownFn(kf.map_receiver(|items| {
            items
                .into_iter()
                .map(|v| record_ambient_global_alias(v, dts_file, consumer_file, name))
                .collect()
        })),
        ResolvedValue::Named {
            span,
            value,
            synthetic,
        } => ResolvedValue::Named {
            span,
            value: Box::new(record_ambient_global_alias(
                *value,
                dts_file,
                consumer_file,
                name,
            )),
            synthetic,
        },
        other => other,
    }
}

/// Stamp `owning_module` onto references declared in `file` that do not yet have one, so package
/// declarations reached via a package specifier (e.g. `@angular/router`) remain importable via
/// that specifier.
// TODO(parity): follow upstream `bestGuessOwningModule` package-format conventions more closely.
pub fn stamp_owning_reference(
    value: ResolvedValue,
    file: FileId,
    owning_module: &OwningReference,
) -> ResolvedValue {
    // Only the specifier carries over: packages re-export declarations under their declared name,
    // and renamed exports arise only on chased chains that already carry an `OwningReference`.
    let owning_for = |name: &str| owning_module.with_export_name(name);
    match value {
        ResolvedValue::Reference(mut reference) => {
            if reference.file == file && reference.owning_reference.is_none() {
                reference.owning_reference = Some(owning_for(&reference.name));
            }
            ResolvedValue::Reference(reference)
        }
        ResolvedValue::Array(items) => ResolvedValue::Array(
            items
                .into_iter()
                .map(|v| stamp_owning_reference(v, file, owning_module))
                .collect(),
        ),
        ResolvedValue::Map(mut map) => {
            for entry in map.iter_mut() {
                let v = std::mem::replace(&mut entry.1, ResolvedValue::Undefined);
                entry.1 = stamp_owning_reference(v, file, owning_module);
            }
            ResolvedValue::Map(map)
        }
        ResolvedValue::Synthetic(SyntheticValue::ModuleWithProviders {
            mut ng_module,
            call_span,
            call_file,
        }) => {
            if ng_module.owning_reference.is_none() {
                ng_module.owning_reference = Some(owning_for(&ng_module.name));
            }
            ResolvedValue::Synthetic(SyntheticValue::ModuleWithProviders {
                ng_module,
                call_span,
                call_file,
            })
        }
        ResolvedValue::EnumValue(mut ev) => {
            // Take the owning module from the import site regardless of `ev.enum_ref.file`, since
            // published `@angular/core` declares enums in a chunk `.d.ts` rather than the entry point.
            if ev.enum_ref.owning_reference.is_none() {
                ev.enum_ref.owning_reference = Some(owning_for(&ev.enum_ref.name));
            }
            ResolvedValue::EnumValue(ev)
        }
        ResolvedValue::KnownFn(kf) => ResolvedValue::KnownFn(kf.map_receiver(|items| {
            items
                .into_iter()
                .map(|v| stamp_owning_reference(v, file, owning_module))
                .collect()
        })),
        ResolvedValue::Named {
            span,
            value,
            synthetic,
        } => ResolvedValue::Named {
            span,
            value: Box::new(stamp_owning_reference(*value, file, owning_module)),
            synthetic,
        },
        other => other,
    }
}

/// JS truthiness. Literals follow JS; every non-literal (Array, Map, Reference, EnumValue,
/// KnownFn, Synthetic) is truthy, mirroring upstream where `condition ? a : b` sees a JS
/// object.
///
/// NOTE: upstream quirk preserved — an `EnumValue` is an object and therefore truthy even when
/// its resolved value is `0`.
pub fn is_truthy(value: &ResolvedValue) -> bool {
    match value.unwrap_named() {
        ResolvedValue::String(s) => !s.is_empty(),
        ResolvedValue::Number(n) => *n != 0.0 && !n.is_nan(),
        ResolvedValue::Boolean(b) => *b,
        ResolvedValue::Null | ResolvedValue::Undefined => false,
        _ => true,
    }
}

/// ECMA-ish `Number::toString` for template/`+` string coercion: integral values print without
/// a fractional part (`"1"`, not `"1.0"`); `NaN`, `±Infinity`, and `-0` are handled.
// TODO(parity): full ECMA-262 7.1.12.1 shortest-roundtrip formatting for exotic doubles
// (very large magnitudes should switch to exponential notation).
pub fn js_number_to_string(n: f64) -> String {
    if n.is_nan() {
        return "NaN".to_string();
    }
    if n.is_infinite() {
        return if n > 0.0 { "Infinity" } else { "-Infinity" }.to_string();
    }
    if n == 0.0 {
        // Covers -0: JS String(-0) === "0".
        return "0".to_string();
    }
    if n.fract() == 0.0 && n.abs() < 9_007_199_254_740_992.0 {
        return format!("{}", n as i64);
    }
    format!("{}", n)
}

/// Structural fingerprint of a value tree, for [`HoleKey::Call`] identity. Hashes enum
/// discriminants, strings, and `f64` bit patterns; stable within a process.
pub fn fingerprint(value: &ResolvedValue) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    hash_value(value, &mut hasher);
    hasher.finish()
}

/// Structural fingerprint of an argument list, for [`HoleKey::Call`] identity.
pub fn fingerprint_args(values: &[ResolvedValue]) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    for value in values {
        hash_value(value, &mut hasher);
    }
    hasher.finish()
}

fn hash_value<H: Hasher>(value: &ResolvedValue, hasher: &mut H) {
    std::mem::discriminant(value).hash(hasher);
    match value {
        ResolvedValue::String(s) => s.hash(hasher),
        ResolvedValue::Number(n) => n.to_bits().hash(hasher),
        ResolvedValue::Boolean(b) => b.hash(hasher),
        ResolvedValue::Null | ResolvedValue::Undefined => {}
        ResolvedValue::Array(items) => {
            items.len().hash(hasher);
            for item in items {
                hash_value(item, hasher);
            }
        }
        ResolvedValue::Map(map) => {
            map.len().hash(hasher);
            for (k, v) in map.iter() {
                k.hash(hasher);
                hash_value(v, hasher);
            }
        }
        ResolvedValue::Reference(r) => r.hash(hasher),
        ResolvedValue::EnumValue(ev) => {
            ev.enum_ref.hash(hasher);
            ev.name.hash(hasher);
            hash_value(&ev.resolved, hasher);
        }
        ResolvedValue::KnownFn(f) => {
            std::mem::discriminant(f).hash(hasher);
            match f {
                KnownFn::ArraySlice(items) | KnownFn::ArrayConcat(items) => {
                    for item in items {
                        hash_value(item, hasher);
                    }
                }
                KnownFn::StringConcat(s) => s.hash(hasher),
            }
        }
        ResolvedValue::Synthetic(SyntheticValue::ModuleWithProviders {
            ng_module,
            call_span,
            call_file,
        }) => {
            ng_module.hash(hasher);
            call_span.hash(hasher);
            call_file.hash(hasher);
        }
        ResolvedValue::Dynamic(d) => {
            d.file.hash(hasher);
            d.span.hash(hasher);
        }
        ResolvedValue::Incomplete(hole) => hole.key().hash(hasher),
        ResolvedValue::Named {
            span,
            value,
            synthetic,
        } => {
            span.hash(hasher);
            hash_value(value, hasher);
            synthetic.hash(hasher);
        }
    }
}
