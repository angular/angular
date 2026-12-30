//! Structural HMR fingerprinting for TypeScript/JavaScript source files.
//!
//! When `enable_hmr` is enabled and the file parsed cleanly, computes:
//! - a file-level `hmr_skeleton_hash` that covers every byte outside eligible `@Component({ ... })`
//!   object literals plus every non-HMR property inside them; and
//! - a per-component `hmr_fields_hash` covering only the HMR-eligible decorator fields
//!   (`template` string/no-substitution template literals, `templateUrl`, `styles`, `styleUrl`,
//!   `styleUrls`).
//!
//! Inter-property commas and whitespace inside eligible `@Component({ ... })` object literals are
//! excluded from the skeleton hash so adding, removing, or reordering HMR fields does not force a
//! full rebuild, while any edit outside `@Component({ ... })` or to non-HMR properties changes the
//! skeleton hash.

use std::borrow::Cow;
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::Hasher;

use oxc_ast::ast::{
    Argument, Class, Expression, ObjectExpression, ObjectProperty, ObjectPropertyKind, PropertyKey,
    PropertyKind,
};
use oxc_semantic::{NodeId, Semantic};
use oxc_span::GetSpan;

use super::class_data::ClassData;
use super::imports::AngularImports;
use super::utils::{is_angular_decorator_named, js_str_to_string_lossy};

const TAG_RAW: u8 = 0x01;
const TAG_UNMASKED_OBJ: u8 = 0x02;
const TAG_COMPONENT_OBJ: u8 = 0x03;
const TAG_COMPONENT_OBJ_END: u8 = 0x04;
const TAG_PROP: u8 = 0x05;
const TAG_HMR_PROP: u8 = 0x06;

/// Accumulates tagged, length-prefixed source slices into a 64-bit hash.
///
/// `DefaultHasher::new()` has fixed keys, so equal input hashes equally across runs, but its
/// algorithm may change between Rust releases: hashes are only comparable when they come from the
/// same analyzer build and must not be persisted beyond it.
struct HmrHasher(DefaultHasher);

impl HmrHasher {
    fn new() -> Self {
        Self(DefaultHasher::new())
    }

    fn feed_tag(&mut self, tag: u8) {
        self.0.write_u8(tag);
    }

    fn feed_bytes(&mut self, bytes: &[u8]) {
        // Length-prefixed so adjacent fields cannot alias across boundaries.
        self.0.write_u64(bytes.len() as u64);
        self.0.write(bytes);
    }

    fn finish_hex(self) -> String {
        format!("{:016x}", self.0.finish())
    }
}

/// Computes the file-level `hmr_skeleton_hash` and populates `hmr_fields_hash` on each eligible
/// component in `classes`.
///
/// `class_nodes` must be in 1-to-1 lockstep with `classes`.
pub(crate) fn compute_hmr_fingerprints<'a>(
    source_text: &str,
    semantic: &Semantic<'a>,
    angular_imports: &AngularImports,
    classes: &mut [ClassData],
    class_nodes: &[NodeId],
) -> String {
    debug_assert_eq!(classes.len(), class_nodes.len());

    let mut component_name_counts: HashMap<String, usize> = HashMap::new();
    for class in classes.iter() {
        if class.as_component().is_some() {
            if let Some(name) = class.class_name.as_deref() {
                *component_name_counts.entry(name.to_string()).or_insert(0) += 1;
            }
        }
    }

    let mut candidates: Vec<(usize, &'a ObjectExpression<'a>)> = Vec::new();
    for (class_idx, (class, &node_id)) in classes.iter().zip(class_nodes.iter()).enumerate() {
        let Some(component) = class.as_component() else {
            continue;
        };
        if component.directive.is_jit {
            continue;
        }
        let Some(class_name) = class.class_name.as_deref() else {
            continue;
        };
        if component_name_counts.get(class_name).copied().unwrap_or(0) != 1 {
            continue;
        }
        let Some(class_ast) = semantic.nodes().get_node(node_id).kind().as_class() else {
            continue;
        };

        let Some(obj) = find_component_metadata_object(class_ast, semantic, angular_imports) else {
            continue;
        };
        candidates.push((class_idx, obj));
    }

    candidates.sort_by_key(|(_, obj)| (obj.span.start, std::cmp::Reverse(obj.span.end)));

    let source_bytes = source_text.as_bytes();
    let mut skeleton = HmrHasher::new();
    let mut cursor: usize = 0;

    for (class_idx, obj) in candidates {
        let start = obj.span.start as usize;
        let end = obj.span.end as usize;
        if start < cursor || start > end || end > source_bytes.len() {
            continue;
        }

        skeleton.feed_tag(TAG_RAW);
        skeleton.feed_bytes(&source_bytes[cursor..start]);

        match collect_maskable_properties(obj, source_bytes.len()) {
            None => {
                skeleton.feed_tag(TAG_UNMASKED_OBJ);
                skeleton.feed_bytes(&source_bytes[start..end]);
            }
            Some(props) => {
                let has_non_literal_template = props.iter().any(|(prop, key)| {
                    key.as_ref() == "template" && !is_direct_string_literal(&prop.value)
                });
                skeleton.feed_tag(TAG_COMPONENT_OBJ);
                let mut fields_hasher = HmrHasher::new();
                for (prop, key) in props {
                    let val_span = prop.value.span();
                    let val_bytes = &source_bytes[val_span.start as usize..val_span.end as usize];
                    if is_hmr_property(&key, &prop.value, has_non_literal_template) {
                        fields_hasher.feed_tag(TAG_HMR_PROP);
                        fields_hasher.feed_bytes(key.as_bytes());
                        fields_hasher.feed_bytes(val_bytes);
                    } else {
                        skeleton.feed_tag(TAG_PROP);
                        skeleton.feed_bytes(key.as_bytes());
                        skeleton.feed_bytes(val_bytes);
                    }
                }
                skeleton.feed_tag(TAG_COMPONENT_OBJ_END);
                if let Some(component) = classes[class_idx].as_component_mut() {
                    component.hmr_fields_hash = Some(fields_hasher.finish_hex());
                }
            }
        }

        cursor = end;
    }

    skeleton.feed_tag(TAG_RAW);
    skeleton.feed_bytes(&source_bytes[cursor..]);
    skeleton.finish_hex()
}

/// The object literal passed as the only argument of `class`'s `@Component({ ... })` decorator.
/// Returns `None` if the class has several `@Component` decorators or the argument has another
/// shape.
fn find_component_metadata_object<'a>(
    class: &'a Class<'a>,
    semantic: &Semantic<'a>,
    angular_imports: &AngularImports,
) -> Option<&'a ObjectExpression<'a>> {
    let mut component_decorators = class.decorators.iter().filter(|decorator| {
        is_angular_decorator_named(decorator, "Component", semantic, angular_imports)
    });
    let decorator = component_decorators.next()?;
    if component_decorators.next().is_some() {
        return None;
    }
    let Expression::CallExpression(call_expr) = &decorator.expression else {
        return None;
    };
    let [Argument::ObjectExpression(obj)] = &call_expr.arguments[..] else {
        return None;
    };
    Some(&**obj)
}

/// Validates that every property in `obj` is a regular static `Init` property with a
/// `StaticIdentifier` or `StringLiteral` key. Returns `None` if any spread, computed key,
/// shorthand property, method, getter/setter, or numeric/bigint key is present.
fn collect_maskable_properties<'a>(
    obj: &'a ObjectExpression<'a>,
    source_len: usize,
) -> Option<Vec<(&'a ObjectProperty<'a>, Cow<'a, str>)>> {
    let mut props = Vec::with_capacity(obj.properties.len());
    for prop in &obj.properties {
        let ObjectPropertyKind::ObjectProperty(p) = prop else {
            return None;
        };
        if p.computed || p.shorthand || p.method || p.kind != PropertyKind::Init {
            return None;
        }
        let key = match &p.key {
            PropertyKey::StaticIdentifier(ident) => Cow::Borrowed(ident.name.as_str()),
            PropertyKey::StringLiteral(lit) => js_str_to_string_lossy(lit.value),
            _ => return None,
        };
        let val_span = p.value.span();
        if val_span.start > val_span.end || (val_span.end as usize) > source_len {
            return None;
        }
        props.push((&**p, key));
    }
    Some(props)
}

/// Whether `key: value` inside `@Component({ ... })` is eligible for HMR masking.
///
/// Inline `template` is preserved verbatim in `ɵsetClassMetadata`'s `RawSource` whenever
/// `templateUrl` is absent (unlike `templateUrl`/`styles`/`styleUrl`/`styleUrls`, which
/// `resourceOverride` replaces with literals). Restricting `template` masking to direct
/// string/no-substitution template literals—and leaving `templateUrl` unmasked when a non-literal
/// `template` is present—ensures edits that change the `localDependencies` captured by
/// `compileHmrInitializer` change the skeleton hash and trigger a full reload.
fn is_hmr_property(key: &str, value: &Expression<'_>, has_non_literal_template: bool) -> bool {
    match key {
        "template" => is_direct_string_literal(value),
        "templateUrl" => !has_non_literal_template,
        "styles" | "styleUrl" | "styleUrls" => true,
        _ => false,
    }
}

fn is_direct_string_literal(expr: &Expression<'_>) -> bool {
    match expr {
        Expression::StringLiteral(_) => true,
        Expression::TemplateLiteral(literal) => literal.expressions.is_empty(),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    fn analyze_source(source: &str, enable_hmr: bool) -> crate::analyzer::ParsedFileAnalysis {
        let allocator = oxc_allocator::Allocator::default();
        let ret = oxc_parser::Parser::new(&allocator, source, oxc_span::SourceType::ts()).parse();
        let semantic_ret = oxc_semantic::SemanticBuilder::new()
            .with_build_nodes(true)
            .with_class_table(true)
            .build(&ret.program);
        let converter = crate::utils::Utf8ToUtf16::new(source);
        let has_parse_errors = ret.fatal_error || !ret.diagnostics.is_empty();
        crate::analyzer::analyze_parsed(
            Path::new("/test/app.ts"),
            0,
            source,
            &ret.program,
            &ret.module_record,
            &semantic_ret.semantic,
            &converter,
            false,
            true,
            enable_hmr,
            true,
            has_parse_errors,
        )
    }

    fn component_fields_hash<'a>(
        analysis: &'a crate::analyzer::ParsedFileAnalysis,
        name: &str,
    ) -> Option<&'a str> {
        analysis
            .classes
            .iter()
            .find(|c| c.class_name.as_deref() == Some(name))
            .and_then(|c| c.as_component())
            .and_then(|c| c.hmr_fields_hash.as_deref())
    }

    fn assert_is_hex16(hash: &str) {
        assert_eq!(hash.len(), 16, "expected 16-char hex hash, got {hash:?}");
        assert!(
            hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')),
            "expected lowercase hex hash, got {hash:?}"
        );
    }

    #[test]
    fn skeleton_hash_invariant_across_hmr_field_edits_additions_removals_and_reordering() {
        let base = r#"
import { Component } from '@angular/core';

@Component({
  selector: 'app-root',
  template: '<p>hello</p>'
})
export class AppCmp {
  title = 'app';
}
"#;
        let edited_inline_template = r#"
import { Component } from '@angular/core';

@Component({
  selector: 'app-root',
  template: `<div>updated multiline</div>`,
})
export class AppCmp {
  title = 'app';
}
"#;
        let switched_to_urls_and_styles = r#"
import { Component } from '@angular/core';

@Component({
  styleUrl: './app.css',
  selector: 'app-root',
  templateUrl: './app.html',
  styles: ['.a { color: red; }'],
  styleUrls: ['./extra.css'],
})
export class AppCmp {
  title = 'app';
}
"#;
        let reordered_hmr_fields = r#"
import { Component } from '@angular/core';

@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
  styleUrls: ['./extra.css'],
  styles: ['.a { color: red; }'],
})
export class AppCmp {
  title = 'app';
}
"#;
        let removed_hmr_fields = r#"
import { Component } from '@angular/core';

@Component({
  selector: 'app-root',
})
export class AppCmp {
  title = 'app';
}
"#;

        let a_base = analyze_source(base, true);
        let a_edited = analyze_source(edited_inline_template, true);
        let a_urls = analyze_source(switched_to_urls_and_styles, true);
        let a_reordered = analyze_source(reordered_hmr_fields, true);
        let a_removed = analyze_source(removed_hmr_fields, true);

        let skel = a_base.hmr_skeleton_hash.as_deref().unwrap();
        assert_is_hex16(skel);
        assert_eq!(a_edited.hmr_skeleton_hash.as_deref(), Some(skel));
        assert_eq!(a_urls.hmr_skeleton_hash.as_deref(), Some(skel));
        assert_eq!(a_reordered.hmr_skeleton_hash.as_deref(), Some(skel));
        assert_eq!(a_removed.hmr_skeleton_hash.as_deref(), Some(skel));

        let f_base = component_fields_hash(&a_base, "AppCmp").unwrap();
        let f_edited = component_fields_hash(&a_edited, "AppCmp").unwrap();
        let f_urls = component_fields_hash(&a_urls, "AppCmp").unwrap();
        let f_reordered = component_fields_hash(&a_reordered, "AppCmp").unwrap();
        let f_removed = component_fields_hash(&a_removed, "AppCmp").unwrap();
        for hash in [f_base, f_edited, f_urls, f_reordered, f_removed] {
            assert_is_hex16(hash);
        }
        assert_ne!(f_base, f_edited);
        assert_ne!(f_edited, f_urls);
        assert_ne!(f_urls, f_reordered);
        assert_ne!(f_base, f_removed);
    }

    #[test]
    fn skeleton_hash_supports_aliased_and_namespaced_component_imports() {
        let aliased_v1 = r#"
import { Component as NgCmp } from '@angular/core';
@NgCmp({ selector: 'app-a', template: '<p>v1</p>' })
export class AliasedCmp {}
"#;
        let aliased_v2 = r#"
import { Component as NgCmp } from '@angular/core';
@NgCmp({ selector: 'app-a', template: '<p>v2</p>', styles: ['p {}'] })
export class AliasedCmp {}
"#;
        let a1 = analyze_source(aliased_v1, true);
        let a2 = analyze_source(aliased_v2, true);
        assert_eq!(a1.hmr_skeleton_hash, a2.hmr_skeleton_hash);
        assert_ne!(
            component_fields_hash(&a1, "AliasedCmp"),
            component_fields_hash(&a2, "AliasedCmp")
        );

        let ns_v1 = r#"
import * as core from '@angular/core';
@core.Component({ selector: 'app-b', template: '<p>v1</p>' })
export class NamespacedCmp {}
"#;
        let ns_v2 = r#"
import * as core from '@angular/core';
@core.Component({ selector: 'app-b', template: '<p>v2</p>' })
export class NamespacedCmp {}
"#;
        let n1 = analyze_source(ns_v1, true);
        let n2 = analyze_source(ns_v2, true);
        assert_eq!(n1.hmr_skeleton_hash, n2.hmr_skeleton_hash);
        assert_ne!(
            component_fields_hash(&n1, "NamespacedCmp"),
            component_fields_hash(&n2, "NamespacedCmp")
        );
    }

    #[test]
    fn skeleton_hash_sensitive_to_non_hmr_changes() {
        let base = r#"
import { Component } from '@angular/core';
const TPL = '<p>hi</p>';

@Component({
  selector: 'app-root',
  standalone: true,
  template: '<p>hello</p>',
})
export class AppCmp extends Base {
  count = 1;
}
"#;
        let base_skel = analyze_source(base, true).hmr_skeleton_hash.unwrap();

        let cases = [
            ("selector change", base.replace("'app-root'", "'app-other'")),
            (
                "added non-HMR property",
                base.replace("standalone: true,", "standalone: true, host: {'[id]': 'x'},"),
            ),
            (
                "reordered non-HMR properties",
                base.replace(
                    "selector: 'app-root',\n  standalone: true,",
                    "standalone: true,\n  selector: 'app-root',",
                ),
            ),
            ("class member change", base.replace("count = 1;", "count = 2;")),
            ("heritage change", base.replace("extends Base", "extends OtherBase")),
            (
                "modifier change",
                base.replace("export class AppCmp", "export abstract class AppCmp"),
            ),
            ("top-level const change", base.replace("'<p>hi</p>'", "'<p>bye</p>'")),
            (
                "import change",
                base.replace(
                    "import { Component } from '@angular/core';",
                    "import { Component, signal } from '@angular/core';",
                ),
            ),
        ];

        for (label, mutated) in cases {
            let mutated_skel = analyze_source(&mutated, true).hmr_skeleton_hash.unwrap();
            assert_ne!(
                base_skel, mutated_skel,
                "{label} must change hmr_skeleton_hash"
            );
        }
    }

    #[test]
    fn sibling_decorator_allows_hmr_when_unchanged_and_bails_when_edited() {
        let v1 = r#"
import { Component } from '@angular/core';
declare function Custom(arg: string): ClassDecorator;

@Custom('a')
@Component({ selector: 'app-root', template: '<p>v1</p>' })
export class AppCmp {}
"#;
        let v2_template = v1.replace("<p>v1</p>", "<p>v2</p>");
        let v3_decorator = v1.replace("@Custom('a')", "@Custom('b')");

        let a1 = analyze_source(v1, true);
        let a2 = analyze_source(&v2_template, true);
        let a3 = analyze_source(&v3_decorator, true);

        assert_eq!(a1.hmr_skeleton_hash, a2.hmr_skeleton_hash);
        assert_ne!(
            component_fields_hash(&a1, "AppCmp"),
            component_fields_hash(&a2, "AppCmp")
        );
        assert_ne!(a1.hmr_skeleton_hash, a3.hmr_skeleton_hash);
    }

    #[test]
    fn non_literal_template_expression_is_not_masked() {
        let literal = r#"
import { Component } from '@angular/core';
const TPL_A = '<p>a</p>';
const TPL_B = '<p>b</p>';
@Component({ selector: 'app-root', template: '<p>a</p>' })
export class AppCmp {}
"#;
        let ident_a = literal.replace("template: '<p>a</p>'", "template: TPL_A");
        let ident_b = literal.replace("template: '<p>a</p>'", "template: TPL_B");
        let interpolated = literal.replace("template: '<p>a</p>'", "template: `<p>${TPL_A}</p>`");

        let s_lit = analyze_source(literal, true).hmr_skeleton_hash.unwrap();
        let s_a = analyze_source(&ident_a, true).hmr_skeleton_hash.unwrap();
        let s_b = analyze_source(&ident_b, true).hmr_skeleton_hash.unwrap();
        let s_interp = analyze_source(&interpolated, true).hmr_skeleton_hash.unwrap();

        assert_ne!(s_lit, s_a);
        assert_ne!(s_a, s_b);
        assert_ne!(s_lit, s_interp);
    }

    #[test]
    fn toggling_template_url_alongside_non_literal_template_changes_skeleton_hash() {
        let with_url = r#"
import { Component, Input } from '@angular/core';
const TPL = '<p>inline</p>';

@Component({
  selector: 'app-root',
  template: TPL,
  templateUrl: './app.html',
})
export class AppCmp {
  @Input() label = '';
}
"#;
        let without_url = with_url.replace("  templateUrl: './app.html',\n", "");
        let edited_styles = with_url.replace(
            "  templateUrl: './app.html',\n",
            "  templateUrl: './app.html',\n  styles: ['p { color: red; }'],\n",
        );

        let a_with = analyze_source(with_url, true);
        let a_without = analyze_source(&without_url, true);
        let a_styles = analyze_source(&edited_styles, true);

        // Removing (or adding) `templateUrl` while a non-literal `template` is present shifts
        // `TPL` into/out of `ɵsetClassMetadata` and `localDependencies`, so the skeleton must
        // change to force a full reload.
        assert_ne!(a_with.hmr_skeleton_hash, a_without.hmr_skeleton_hash);
        // Styles still remain maskable alongside a non-literal `template` + `templateUrl`.
        assert_eq!(a_with.hmr_skeleton_hash, a_styles.hmr_skeleton_hash);
        assert_ne!(
            component_fields_hash(&a_with, "AppCmp"),
            component_fields_hash(&a_styles, "AppCmp")
        );

        // Toggling `templateUrl` alongside a literal `template` keeps the skeleton unchanged.
        let lit_with_url = with_url.replace("template: TPL,", "template: '<p>inline</p>',");
        let lit_without_url = lit_with_url.replace("  templateUrl: './app.html',\n", "");
        let l_with = analyze_source(&lit_with_url, true);
        let l_without = analyze_source(&lit_without_url, true);
        assert_eq!(l_with.hmr_skeleton_hash, l_without.hmr_skeleton_hash);
        assert_ne!(
            component_fields_hash(&l_with, "AppCmp"),
            component_fields_hash(&l_without, "AppCmp")
        );
    }

    #[test]
    fn non_literal_style_and_url_expressions_are_masked() {
        let base = r#"
import { Component } from '@angular/core';
const A = './a';
const B = './b';
@Component({ selector: 'app-root', FIELD })
export class AppCmp {}
"#;
        let cases = [
            ("styles: [A]", "styles: [B]"),
            ("styleUrl: A", "styleUrl: B"),
            ("styleUrls: [A]", "styleUrls: [B]"),
            ("templateUrl: A", "templateUrl: B"),
        ];
        for (before, after) in cases {
            let a1 = analyze_source(&base.replace("FIELD", before), true);
            let a2 = analyze_source(&base.replace("FIELD", after), true);
            assert!(a1.hmr_skeleton_hash.is_some());
            assert_eq!(
                a1.hmr_skeleton_hash, a2.hmr_skeleton_hash,
                "{before} -> {after} must not change hmr_skeleton_hash"
            );
            assert!(component_fields_hash(&a1, "AppCmp").is_some());
            assert_ne!(
                component_fields_hash(&a1, "AppCmp"),
                component_fields_hash(&a2, "AppCmp"),
                "{before} -> {after} must change hmr_fields_hash"
            );
        }
    }

    #[test]
    fn unmasked_object_properties_bail_without_affecting_siblings() {
        let with_spread_v1 = r#"
import { Component } from '@angular/core';
declare const BASE: any;

@Component({ ...BASE, template: '<p>spread-v1</p>' })
export class SpreadCmp {}

@Component({ selector: 'app-sib', template: '<p>sib-v1</p>' })
export class SiblingCmp {}
"#;
        let with_spread_edit_sibling = with_spread_v1.replace("sib-v1", "sib-v2");
        let with_spread_edit_self = with_spread_v1.replace("spread-v1", "spread-v2");

        let a1 = analyze_source(with_spread_v1, true);
        let a_sib = analyze_source(&with_spread_edit_sibling, true);
        let a_self = analyze_source(&with_spread_edit_self, true);

        assert!(component_fields_hash(&a1, "SpreadCmp").is_none());
        assert!(component_fields_hash(&a1, "SiblingCmp").is_some());
        assert_eq!(a1.hmr_skeleton_hash, a_sib.hmr_skeleton_hash);
        assert_ne!(
            component_fields_hash(&a1, "SiblingCmp"),
            component_fields_hash(&a_sib, "SiblingCmp")
        );
        assert_ne!(a1.hmr_skeleton_hash, a_self.hmr_skeleton_hash);

        // Computed key, shorthand property, getter, method, and numeric key must all stay unmasked.
        let ineligible_variants = [
            "declare const KEY: string;\n@Component({ [KEY]: 'x', template: '<p>v1</p>' })\nexport class C {}",
            "const template = '<p>v1</p>';\n@Component({ selector: 'a', template })\nexport class C {}",
            "@Component({ get template() { return '<p>v1</p>'; } })\nexport class C {}",
            "@Component({ template() { return '<p>v1</p>'; } })\nexport class C {}",
            "@Component({ 0: 'x', template: '<p>v1</p>' })\nexport class C {}",
        ];
        for body in ineligible_variants {
            let v1 = format!("import {{ Component }} from '@angular/core';\n{body}");
            let v2 = v1.replace("v1", "v2");
            let r1 = analyze_source(&v1, true);
            let r2 = analyze_source(&v2, true);
            assert!(
                component_fields_hash(&r1, "C").is_none(),
                "expected unmasked component for: {body}"
            );
            assert_ne!(
                r1.hmr_skeleton_hash, r2.hmr_skeleton_hash,
                "edit inside unmasked object must change skeleton hash for: {body}"
            );
        }

        // Adding a spread to a previously masked object must change the skeleton hash.
        let masked = "import { Component } from '@angular/core';\n@Component({ selector: 'a', template: '<p>x</p>' })\nexport class C {}";
        let unmasked = "import { Component } from '@angular/core';\n@Component({ ...BASE, selector: 'a', template: '<p>x</p>' })\nexport class C {}";
        assert_ne!(
            analyze_source(masked, true).hmr_skeleton_hash,
            analyze_source(unmasked, true).hmr_skeleton_hash
        );
    }

    #[test]
    fn jit_anonymous_and_duplicate_name_components_are_not_masked() {
        let jit_v1 = r#"
import { Component } from '@angular/core';
@Component({ selector: 'app-jit', jit: true, template: '<p>v1</p>' })
export class JitCmp {}
"#;
        let jit_v2 = jit_v1.replace("v1", "v2");
        let j1 = analyze_source(jit_v1, true);
        let j2 = analyze_source(&jit_v2, true);
        assert!(component_fields_hash(&j1, "JitCmp").is_none());
        assert_ne!(j1.hmr_skeleton_hash, j2.hmr_skeleton_hash);

        let anon_v1 = r#"
import { Component } from '@angular/core';
@Component({ selector: 'app-anon', template: '<p>v1</p>' })
export default class {}
"#;
        let anon_v2 = anon_v1.replace("v1", "v2");
        let an1 = analyze_source(anon_v1, true);
        let an2 = analyze_source(&anon_v2, true);
        assert!(an1
            .classes
            .iter()
            .filter_map(|c| c.as_component())
            .all(|c| c.hmr_fields_hash.is_none()));
        assert_ne!(an1.hmr_skeleton_hash, an2.hmr_skeleton_hash);

        let dup_v1 = r#"
import { Component } from '@angular/core';
export function first() {
  @Component({ selector: 'dup-1', template: '<p>v1</p>' })
  class DupCmp {}
  return DupCmp;
}
export function second() {
  @Component({ selector: 'dup-2', template: '<p>v2</p>' })
  class DupCmp {}
  return DupCmp;
}
"#;
        let dup_v2 = dup_v1.replace("<p>v1</p>", "<p>v1-edited</p>");
        let d1 = analyze_source(dup_v1, true);
        let d2 = analyze_source(&dup_v2, true);
        assert!(d1
            .classes
            .iter()
            .filter_map(|c| c.as_component())
            .all(|c| c.hmr_fields_hash.is_none()));
        assert_ne!(d1.hmr_skeleton_hash, d2.hmr_skeleton_hash);
    }

    #[test]
    fn nested_component_inside_decorator_argument_is_not_masked() {
        let v1 = r#"
import { Component } from '@angular/core';

@Component({
  selector: 'outer-cmp',
  providers: [
    {
      provide: 'INNER',
      useValue: (() => {
        @Component({ selector: 'inner-cmp', template: '<p>inner-v1</p>' })
        class InnerCmp {}
        return InnerCmp;
      })(),
    },
  ],
  template: '<p>outer-v1</p>',
})
export class OuterCmp {}
"#;
        let v2_outer = v1.replace("outer-v1", "outer-v2");
        let v3_inner = v1.replace("inner-v1", "inner-v2");

        let a1 = analyze_source(v1, true);
        let a2 = analyze_source(&v2_outer, true);
        let a3 = analyze_source(&v3_inner, true);

        assert!(component_fields_hash(&a1, "OuterCmp").is_some());
        assert!(component_fields_hash(&a1, "InnerCmp").is_none());
        assert_eq!(a1.hmr_skeleton_hash, a2.hmr_skeleton_hash);
        assert_ne!(
            component_fields_hash(&a1, "OuterCmp"),
            component_fields_hash(&a2, "OuterCmp")
        );
        assert_ne!(a1.hmr_skeleton_hash, a3.hmr_skeleton_hash);
    }

    #[test]
    fn multi_component_file_changes_only_edited_component_fields_hash() {
        let v1 = r#"
import { Component } from '@angular/core';

@Component({ selector: 'cmp-a', template: '<p>a-v1</p>' })
export class CmpA {}

@Component({ selector: 'cmp-b', template: '<p>b-v1</p>' })
export class CmpB {}
"#;
        let v2 = v1.replace("a-v1", "a-v2");

        let a1 = analyze_source(v1, true);
        let a2 = analyze_source(&v2, true);

        assert_eq!(a1.hmr_skeleton_hash, a2.hmr_skeleton_hash);
        assert_ne!(
            component_fields_hash(&a1, "CmpA"),
            component_fields_hash(&a2, "CmpA")
        );
        assert_eq!(
            component_fields_hash(&a1, "CmpB"),
            component_fields_hash(&a2, "CmpB")
        );
    }

    #[test]
    fn whitespace_and_comments_inside_vs_outside_component_decorator() {
        let v1 = r#"
import { Component } from '@angular/core';
@Component({ selector: 'app-root', template: '<p>hi</p>' })
export class AppCmp {}
"#;
        let v2_inside_ws = r#"
import { Component } from '@angular/core';
@Component({
  // comment inside component metadata
  selector: 'app-root',
  template: '<p>hi</p>',
})
export class AppCmp {}
"#;
        let v3_outside_ws = format!("// comment outside\n{v1}");

        let a1 = analyze_source(v1, true);
        let a2 = analyze_source(v2_inside_ws, true);
        let a3 = analyze_source(&v3_outside_ws, true);

        assert_eq!(a1.hmr_skeleton_hash, a2.hmr_skeleton_hash);
        assert_eq!(
            component_fields_hash(&a1, "AppCmp"),
            component_fields_hash(&a2, "AppCmp")
        );
        assert_ne!(a1.hmr_skeleton_hash, a3.hmr_skeleton_hash);
    }

    #[test]
    fn non_component_ts_file_gets_skeleton_hash_and_detects_edits() {
        let v1 = "export const answer = 42;\n";
        let v2 = "export const answer = 43;\n";

        let a1 = analyze_source(v1, true);
        let a2 = analyze_source(v2, true);
        let a1_again = analyze_source(v1, true);

        let h1 = a1.hmr_skeleton_hash.as_deref().unwrap();
        let h2 = a2.hmr_skeleton_hash.as_deref().unwrap();
        assert_is_hex16(h1);
        assert_is_hex16(h2);
        assert_ne!(h1, h2);
        assert_eq!(a1.hmr_skeleton_hash, a1_again.hmr_skeleton_hash);
    }

    #[test]
    fn parse_errors_skip_fingerprinting_for_recovered_and_fatal_errors() {
        // Setter with optional parameter produces a non-fatal (recovered) oxc_parser diagnostic.
        let recovered_src = r#"
import { Component } from '@angular/core';
@Component({ selector: 'app-a', template: '<p>hi</p>' })
export class RecoveredCmp {
  set value(val?: string) {}
}
"#;
        let allocator = oxc_allocator::Allocator::default();
        let ret =
            oxc_parser::Parser::new(&allocator, recovered_src, oxc_span::SourceType::ts()).parse();
        assert!(
            !ret.fatal_error && !ret.diagnostics.is_empty(),
            "expected recovered (non-fatal) parse diagnostic"
        );
        let recovered = analyze_source(recovered_src, true);
        assert!(recovered.hmr_skeleton_hash.is_none());
        assert!(component_fields_hash(&recovered, "RecoveredCmp").is_none());

        let fatal_src = "export class {\n";
        let fatal = analyze_source(fatal_src, true);
        assert!(fatal.hmr_skeleton_hash.is_none());
    }

    #[cfg(feature = "default-fs-host")]
    #[test]
    fn wire_serialization_gates_hashes_on_enable_hmr_and_handles_dts_and_parse_errors() {
        use crate::test_utils::{create_test_fs, find_class, run_analyzer};

        let app_src = r#"
import { Component } from '@angular/core';
import { helper } from './helper';
@Component({ selector: 'app-root', template: '<p>hi</p>' })
export class AppCmp {
  v = helper();
}
"#;
        let helper_src = "export function helper() { return 1; }\n";
        let recovered_src = r#"
import { Component } from '@angular/core';
@Component({ selector: 'app-rec', template: '<p>hi</p>' })
export class RecoveredCmp {
  set value(val?: string) {}
}
"#;
        let dts_src = "export declare class Ambient {}\n";

        // 1. enable_hmr = false: fields are None and omitted from JSON wire payload.
        let fs_off = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "files": ["app.ts"]}"#,
            ),
            ("/test/app.ts", app_src),
            ("/test/helper.ts", helper_src),
        ]);
        let results_off = run_analyzer(fs_off, "/test/tsconfig.json", false);
        let app_off = results_off
            .iter()
            .find(|r| r.file_path.ends_with("/app.ts"))
            .unwrap();
        assert!(app_off.hmr_skeleton_hash.is_none());
        assert!(find_class(&results_off, "AppCmp")
            .unwrap()
            .component
            .as_ref()
            .unwrap()
            .hmr_fields_hash
            .is_none());
        let json_off = serde_json::to_value(app_off).unwrap();
        assert!(json_off.get("hmrSkeletonHash").is_none());
        assert!(json_off["classes"][0]["component"]
            .get("hmrFieldsHash")
            .is_none());

        // 2. enable_hmr = true: hashes are serialized in camelCase, recovered parse error skips
        //    fingerprinting in QueryEngine, and .d.ts files have hmr_skeleton_hash: None.
        let fs_on = create_test_fs(&[
            (
                "/test/tsconfig.json",
                r#"{"compilerOptions": {}, "angularCompilerOptions": {"_enableHmr": true}, "files": ["app.ts", "recovered.ts"]}"#,
            ),
            ("/test/app.ts", app_src),
            ("/test/helper.ts", helper_src),
            ("/test/recovered.ts", recovered_src),
            ("/test/types.d.ts", dts_src),
        ]);
        let results_on = run_analyzer(fs_on.clone(), "/test/tsconfig.json", false);
        let app_on = results_on
            .iter()
            .find(|r| r.file_path.ends_with("/app.ts"))
            .unwrap();
        assert_is_hex16(app_on.hmr_skeleton_hash.as_deref().unwrap());
        let cmp_hash = find_class(&results_on, "AppCmp")
            .unwrap()
            .component
            .as_ref()
            .unwrap()
            .hmr_fields_hash
            .as_deref()
            .unwrap();
        assert_is_hex16(cmp_hash);
        let json_on = serde_json::to_value(app_on).unwrap();
        assert_eq!(
            json_on["hmrSkeletonHash"].as_str(),
            app_on.hmr_skeleton_hash.as_deref()
        );
        assert_eq!(
            json_on["classes"][0]["component"]["hmrFieldsHash"].as_str(),
            Some(cmp_hash)
        );

        let helper_on = results_on
            .iter()
            .find(|r| r.file_path.ends_with("/helper.ts"))
            .unwrap();
        assert_is_hex16(helper_on.hmr_skeleton_hash.as_deref().unwrap());

        let recovered_on = results_on
            .iter()
            .find(|r| r.file_path.ends_with("/recovered.ts"))
            .unwrap();
        assert!(recovered_on.hmr_skeleton_hash.is_none());
        assert!(find_class(&results_on, "RecoveredCmp")
            .unwrap()
            .component
            .as_ref()
            .unwrap()
            .hmr_fields_hash
            .is_none());

        let analyzer = crate::Analyzer::new_core_with_fs(
            crate::AnalyzerOptions {
                tsconfig_path: Some("/test/tsconfig.json".to_string()),
                enable_hmr: Some(true),
                ..Default::default()
            },
            fs_on,
        )
        .unwrap();
        let dts_meta = analyzer
            .get_metadata_for_file("/test/types.d.ts".to_string())
            .unwrap();
        assert!(dts_meta.hmr_skeleton_hash.is_none());
    }
}
