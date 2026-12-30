use super::*;
use crate::fs::OverlayFileSystem;
use crate::types::{AnalysisResult, AnalyzerOptions, FileInvalidation, FileUpdate, FileUpdateType};
use crate::utils::create_resolver_with_fs;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[test]
fn test_update_file_content() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component} from '@angular/core';
            @Component({
                selector: 'app-root',
                template: '<h1>Hello</h1>'
            })
            export class AppComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();

    let content = analyzer.get_file_content("/project/app.ts".to_string());
    assert!(content.is_ok());
    let content_str = content.unwrap();
    assert!(content_str.contains("Hello"));
    assert!(!content_str.contains("Hello Updated"));

    let update = FileUpdate {
        file_path: "/project/app.ts".to_string(),
        content: r#"
            import {Component} from '@angular/core';
            @Component({
                selector: 'app-root',
                template: '<h1>Hello Updated</h1>'
            })
            export class AppComponent {}
        "#
        .to_string(),
        id_kind: None,
        format: None,
    };

    analyzer.update_file_content(vec![update]).unwrap();

    let result = analyzer.get_metadata_for_file("/project/app.ts".to_string());
    assert!(result.is_some());
    let analysis = result.unwrap();
    assert_eq!(analysis.file_path, "/project/app.ts");

    let content = analyzer.get_file_content("/project/app.ts".to_string());
    assert!(content.is_ok());
    assert!(content.unwrap().contains("Hello Updated"));
}

#[derive(Clone)]
struct DelayedFileSystem {
    fs: OverlayFileSystem,
    delayed_path: PathBuf,
    delay_ms: u64,
}

impl DelayedFileSystem {
    fn new(fs: OverlayFileSystem, delayed_path: &str, delay_ms: u64) -> Self {
        Self {
            fs,
            delayed_path: PathBuf::from(delayed_path),
            delay_ms,
        }
    }
}

impl oxc_resolver::FileSystem for DelayedFileSystem {
    fn new() -> Self {
        panic!("Not supported");
    }

    fn read(&self, path: &Path) -> std::io::Result<Vec<u8>> {
        if path == self.delayed_path {
            std::thread::sleep(std::time::Duration::from_millis(self.delay_ms));
        }
        self.fs.read(path)
    }

    fn read_to_string(&self, path: &Path) -> std::io::Result<String> {
        if path == self.delayed_path {
            std::thread::sleep(std::time::Duration::from_millis(self.delay_ms));
        }
        self.fs.read_to_string(path)
    }

    fn metadata(&self, path: &Path) -> std::io::Result<oxc_resolver::FileMetadata> {
        self.fs.metadata(path)
    }

    fn symlink_metadata(&self, path: &Path) -> std::io::Result<oxc_resolver::FileMetadata> {
        self.fs.symlink_metadata(path)
    }

    fn read_link(&self, path: &Path) -> std::result::Result<PathBuf, oxc_resolver::ResolveError> {
        self.fs.read_link(path)
    }

    fn canonicalize(&self, path: &Path) -> std::io::Result<PathBuf> {
        self.fs.canonicalize(path)
    }
}

impl crate::ResourceResolverFs for DelayedFileSystem {
    fn root_dirs(&self) -> Vec<PathBuf> {
        Vec::new()
    }
}

fn run_async_compiler_test<Fs: crate::ResourceResolverFs + Clone + 'static>(
    entrypoints: Vec<PathBuf>,
    fs: Fs,
    resolver: Arc<oxc_resolver::ResolverGeneric<Fs>>,
    final_sender: std::sync::mpsc::Sender<AnalysisResult>,
) {
    let pool = futures::executor::ThreadPool::builder()
        .pool_size(2)
        .create()
        .unwrap();

    let resource_registry = Arc::new(crate::resource_registry::ResourceRegistry::default());
    let engine = crate::query::QueryEngine::new_default(
        fs.clone(),
        resolver.clone(),
        resource_registry.clone(),
        Arc::new(std::sync::RwLock::new(entrypoints.clone())),
    );

    let mut queue = std::collections::VecDeque::from(entrypoints.clone());
    let mut seen_files: std::collections::HashSet<PathBuf> =
        std::collections::HashSet::from_iter(entrypoints.clone());
    let (batch_sender, batch_receiver) = std::sync::mpsc::channel();

    while !queue.is_empty() {
        let mut batch_count = 0;

        while let Some(file_path) = queue.pop_front() {
            let engine = engine.clone();
            let tx = batch_sender.clone();

            pool.spawn_ok(async move {
                let resolved = engine.analyze_optimized(file_path.clone()).await;
                let _ = tx.send((file_path, resolved));
            });
            batch_count += 1;
        }

        for _ in 0..batch_count {
            let (_file_path, resolved) = batch_receiver.recv().unwrap();

            let parse_res = engine.parse_file_by_id_blocking(resolved.file_id);
            let source_text = parse_res.lock().unwrap().borrow_owner().source_text.clone();

            let path_lookup = |id| engine.lookup_path(id);
            let kind_lookup = |id| engine.lookup_kind(id);
            let declaring_exports = engine.declaring_export_names_blocking(&resolved);
            let r3_symbols_path = engine.r3_symbols_file();
            let cx = crate::analyzer::WireContext {
                mode: crate::analyzer::WireMode::Semantic,
                emit_declaration_only: false,
                experimental_local_compilation: false,
                source_text: &source_text,
                converter: &resolved.converter,
                reference_strategy: &*engine.reference_strategy,
                path_lookup: Some(&path_lookup),
                kind_lookup: Some(&kind_lookup),
                declaring_exports: &declaring_exports,
                r3_symbols_path: r3_symbols_path.as_deref(),
            };

            let _ = final_sender.send(
                resolved
                    .to_wire(&cx)
                    .expect("semantic wire projection invariant"),
            );

            for dep_path in &resolved.resolved_dependencies {
                if seen_files.insert(dep_path.clone()) {
                    queue.push_back(dep_path.clone());
                }
            }
        }
    }
}

#[test]
fn test_async_streaming_behavior() {
    let fs = OverlayFileSystem::new_with_overlay();
    fs.upsert_file(
        PathBuf::from("/project/tsconfig.json"),
        r#"{"files": ["a.ts", "b.ts"]}"#.to_string(),
    );
    fs.upsert_file(
        PathBuf::from("/project/a.ts"),
        "export class A {}".to_string(),
    );
    fs.upsert_file(
        PathBuf::from("/project/b.ts"),
        "export class B {}".to_string(),
    );

    // Delay b.ts's read by 250ms so a.ts streams first even under parallel test-pool contention.
    let delayed_fs = DelayedFileSystem::new(fs, "/project/b.ts", 250);
    let resolver = Arc::new(create_resolver_with_fs(
        Some(Path::new("/project/tsconfig.json")),
        delayed_fs.clone(),
        false,
        None,
    ));

    let (final_sender, receiver) = std::sync::mpsc::channel();

    run_async_compiler_test(
        vec![
            PathBuf::from("/project/a.ts"),
            PathBuf::from("/project/b.ts"),
        ],
        delayed_fs,
        resolver,
        final_sender,
    );

    let start = std::time::Instant::now();

    let first = receiver.recv().unwrap();
    let elapsed = start.elapsed();

    assert_eq!(first.file_path, "/project/a.ts");
    assert!(
        elapsed < std::time::Duration::from_millis(250),
        "Expected a.ts to stream before b.ts's delay elapsed, but took {:?}",
        elapsed
    );

    let second = receiver.recv().unwrap();
    assert_eq!(second.file_path, "/project/b.ts");
}

#[test]
fn test_invalidate_files_html_returns_affected_ts() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component} from '@angular/core';
            @Component({
                templateUrl: './app.component.html'
            })
            export class AppComponent {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.component.html".to_string(),
        "<h1>Hello</h1>".to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze().unwrap();

    let result = futures::executor::block_on(iterator.next()).unwrap();
    assert!(result.is_some());

    let affected = analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: "/project/app.component.html".to_string(),
            update_type: FileUpdateType::Changed,
            id_kind: None,
        }])
        .unwrap();

    assert_eq!(affected.len(), 1);
    assert_eq!(affected[0], "/project/app.ts");

    let ts_metadata = analyzer.get_metadata_for_file("/project/app.ts".to_string());
    assert!(ts_metadata.is_some());
}

#[test]
fn test_invalidate_files_html_template_deletion_edge_case() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component} from '@angular/core';
            @Component({
                templateUrl: './app.component.html'
            })
            export class AppComponent {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.component.html".to_string(),
        "<h1>Hello</h1>".to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze().unwrap();

    let result = futures::executor::block_on(iterator.next()).unwrap();
    assert!(result.is_some());

    let affected = analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: "/project/app.component.html".to_string(),
            update_type: FileUpdateType::Deleted,
            id_kind: None,
        }])
        .unwrap();

    assert_eq!(affected.len(), 1);
    assert_eq!(affected[0], "/project/app.ts");

    let ts_metadata = analyzer.get_metadata_for_file("/project/app.ts".to_string());
    assert!(ts_metadata.is_some());

    // Template associations remain registered across template deletion (matching ngtsc).
    let components_after =
        analyzer.get_ts_file_for_template("/project/app.component.html".to_string());
    assert!(components_after.is_some());
}

#[test]
fn test_invalidate_files_html_multiple_components() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts", "admin.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component} from '@angular/core';
            @Component({
                selector: 'app-root',
                templateUrl: './shared.component.html'
            })
            export class AppComponent {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/admin.ts".to_string(),
        r#"
            import {Component} from '@angular/core';
            @Component({
                selector: 'app-admin',
                templateUrl: './shared.component.html'
            })
            export class AdminComponent {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/shared.component.html".to_string(),
        "<h1>Hello Shared</h1>".to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze().unwrap();

    let mut count = 0;
    while futures::executor::block_on(iterator.next())
        .unwrap()
        .is_some()
    {
        count += 1;
    }
    assert_eq!(count, 2);

    let affected = analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: "/project/shared.component.html".to_string(),
            update_type: FileUpdateType::Changed,
            id_kind: None,
        }])
        .unwrap();

    assert_eq!(affected.len(), 2);
    assert!(affected.contains(&"/project/app.ts".to_string()));
    assert!(affected.contains(&"/project/admin.ts".to_string()));
}

#[test]
fn test_invalidate_files_unregistered_file() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component} from '@angular/core';
            @Component({
                selector: 'app-root',
                template: '<h1>Hello</h1>'
            })
            export class AppComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze().unwrap();

    let result = futures::executor::block_on(iterator.next()).unwrap();
    assert!(result.is_some());

    let affected = analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: "/project/random.html".to_string(),
            update_type: FileUpdateType::Changed,
            id_kind: None,
        }])
        .unwrap();

    assert_eq!(affected.len(), 0);
}

#[test]
fn test_invalidate_files_multiple_components_in_one_file() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component} from '@angular/core';

            @Component({
                selector: 'app-root',
                templateUrl: './app.component.html'
            })
            export class AppComponent {}

            @Component({
                selector: 'app-admin',
                templateUrl: './admin.component.html'
            })
            export class AdminComponent {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.component.html".to_string(),
        "<h1>Hello App</h1>".to_string(),
    );
    virtual_files.insert(
        "/project/admin.component.html".to_string(),
        "<h1>Hello Admin</h1>".to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze().unwrap();

    let result = futures::executor::block_on(iterator.next()).unwrap();
    assert!(result.is_some());

    let app_comps = analyzer.get_ts_file_for_template("/project/app.component.html".to_string());
    assert!(app_comps.is_some());
    let app_v = app_comps.unwrap();
    assert_eq!(app_v.len(), 1);
    assert_eq!(app_v[0].ts_file_path, "/project/app.ts");

    let admin_comps =
        analyzer.get_ts_file_for_template("/project/admin.component.html".to_string());
    assert!(admin_comps.is_some());
    let admin_v = admin_comps.unwrap();
    assert_eq!(admin_v.len(), 1);
    assert_eq!(admin_v[0].ts_file_path, "/project/app.ts");

    let affected = analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: "/project/app.ts".to_string(),
            update_type: FileUpdateType::Deleted,
            id_kind: None,
        }])
        .unwrap();

    assert_eq!(affected.len(), 1);
    assert_eq!(affected[0], "/project/app.ts");

    let app_comps_after =
        analyzer.get_ts_file_for_template("/project/app.component.html".to_string());
    assert!(app_comps_after.is_none());

    let admin_comps_after =
        analyzer.get_ts_file_for_template("/project/admin.component.html".to_string());
    assert!(admin_comps_after.is_none());
}

#[test]
fn test_invalidate_files_html_partial_file_invalidation() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component} from '@angular/core';

            @Component({
                templateUrl: './app.component.html'
            })
            export class AppComponent {}

            @Component({
                templateUrl: './admin.component.html'
            })
            export class AdminComponent {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.component.html".to_string(),
        "<h1>Hello App</h1>".to_string(),
    );
    virtual_files.insert(
        "/project/admin.component.html".to_string(),
        "<h1>Hello Admin</h1>".to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze().unwrap();

    let result = futures::executor::block_on(iterator.next()).unwrap();
    assert!(result.is_some());

    let affected = analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: "/project/app.component.html".to_string(),
            update_type: FileUpdateType::Deleted,
            id_kind: None,
        }])
        .unwrap();

    assert_eq!(affected.len(), 1);
    assert_eq!(affected[0], "/project/app.ts");

    let ts_metadata = analyzer.get_metadata_for_file("/project/app.ts".to_string());
    assert!(ts_metadata.is_some());

    let app_comps = analyzer.get_ts_file_for_template("/project/app.component.html".to_string());
    assert!(app_comps.is_some());

    let admin_comps =
        analyzer.get_ts_file_for_template("/project/admin.component.html".to_string());
    assert!(admin_comps.is_some());
}

/// File updates and invalidations report transitive dependents in wire `AnalysisResult.file_path` spelling.
#[test]
fn test_file_changes_report_dependents_in_wire_spelling() {
    fn directive_source(input: &str) -> String {
        format!(
            r#"
            import {{Directive, Input}} from '@angular/core';
            @Directive({{selector: '[dir]'}})
            export class Dir {{
                @Input() {input}: string = '';
            }}
            "#
        )
    }

    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["main.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/main.ts".to_string(),
        "export const main = 1;".to_string(),
    );
    virtual_files.insert(
        "/project/Shared/Dir.ts".to_string(),
        directive_source("first"),
    );
    virtual_files.insert(
        "/project/Dependent.ts".to_string(),
        r#"
            import {Component} from '@angular/core';
            import {Dir} from './Shared/Dir';
            @Component({
                selector: 'app-dependent',
                imports: [Dir],
                template: '<div dir [first]="value"></div>'
            })
            export class DependentComponent {
                value = 'x';
            }
        "#
        .to_string(),
    );

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    let wire_path = |path: &str| {
        analyzer
            .get_metadata_for_file(path.to_string())
            .unwrap()
            .file_path
    };
    let dependent = wire_path("/project/Dependent.ts");
    let main = wire_path("/project/main.ts");

    let affected = analyzer
        .update_file_content(vec![FileUpdate {
            file_path: "/project/Shared/Dir.ts".to_string(),
            content: directive_source("second"),
            id_kind: None,
            format: None,
        }])
        .unwrap();
    assert!(affected.contains(&dependent), "{affected:?}");
    assert!(
        affected.contains(&"/project/Shared/Dir.ts".to_string()),
        "{affected:?}"
    );
    assert!(!affected.contains(&main), "{affected:?}");
    let unique: HashSet<&String> = affected.iter().collect();
    assert_eq!(unique.len(), affected.len(), "{affected:?}");

    // Re-populate the dependent's analysis, then delete the file it depends on.
    assert_eq!(wire_path("/project/Dependent.ts"), dependent);
    let affected = analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: "/project/Shared/Dir.ts".to_string(),
            update_type: FileUpdateType::Deleted,
            id_kind: None,
        }])
        .unwrap();
    assert!(affected.contains(&dependent), "{affected:?}");
    assert!(!affected.contains(&main), "{affected:?}");
}

#[test]
fn test_resource_registry_missing_template_file() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component} from '@angular/core';
            @Component({
                selector: 'app-root',
                templateUrl: './missing.component.html'
            })
            export class AppComponent {}
        "#
        .to_string(),
    );
    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze().unwrap();

    let result = futures::executor::block_on(iterator.next()).unwrap();
    assert!(result.is_some());
    assert_eq!(result.unwrap().files[0].file_path, "/project/app.ts");

    let components =
        analyzer.get_ts_file_for_template("/project/missing.component.html".to_string());
    assert!(components.is_some());
    let comps = components.unwrap();
    assert_eq!(comps.len(), 1);
    assert_eq!(comps[0].ts_file_path, "/project/app.ts");
}

#[test]
fn test_analysis_cancellation() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["a.ts"]}"#.to_string(),
    );
    virtual_files.insert("/project/a.ts".to_string(), "export class A {}".to_string());

    let fs = OverlayFileSystem::new_with_overlay();
    for (path, content) in &virtual_files {
        fs.upsert_file(PathBuf::from(path), content.clone());
    }

    fs.set_delay(PathBuf::from("/project/a.ts"), 100);

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: None,
        ..Default::default()
    };

    let analyzer = Analyzer::new_core_with_fs(options, fs).unwrap();

    let iterator = analyzer.analyze().unwrap();

    let update = FileUpdate {
        file_path: "/project/a.ts".to_string(),
        content: "export class A { updated = true; }".to_string(),
        id_kind: None,
        format: None,
    };

    std::thread::sleep(std::time::Duration::from_millis(50));
    analyzer.update_file_content(vec![update]).unwrap();

    let result = futures::executor::block_on(iterator.next()).unwrap();
    assert!(result.is_none());
}

#[test]
fn test_dynamic_optimization_switching_no_panic() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component} from '@angular/core';
            @Component({
                selector: 'app-root',
                template: '<h1>Dynamic Switching</h1>'
            })
            export class AppComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();

    let iter1 = analyzer.analyze().unwrap();
    let res1 = futures::executor::block_on(iter1.next()).unwrap();
    assert!(res1.is_some());
    assert_eq!(res1.unwrap().files[0].file_path, "/project/app.ts");

    let iter2 = analyzer.analyze_optimized().unwrap();
    let res2 = futures::executor::block_on(iter2.next()).unwrap();
    assert!(res2.is_some());
    assert_eq!(res2.unwrap().files[0].file_path, "/project/app.ts");
}

#[test]
fn test_utf16_imports_end() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        "// José is here 😊\nimport {Component} from '@angular/core';\n@Component({\n    selector: 'app-root',\n    template: '<h1>Hello</h1>'\n})\nexport class AppComponent {}\n"
            .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze().unwrap();
    while futures::executor::block_on(iterator.next())
        .unwrap()
        .is_some()
    {}

    let result = analyzer.get_metadata_for_file("/project/app.ts".to_string());
    assert!(result.is_some());
    let analysis = result.unwrap();

    // "// José is here 😊\n" is 19 UTF-16 code units (é = 1, 😊 = 2) + 40 for the import statement = 59 (vs 62 UTF-8 bytes).
    assert_eq!(analysis.imports_end, 59);
}

fn slice_utf16(text: &str, start: u32, end: u32) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    String::from_utf16(&units[start as usize..end as usize]).unwrap()
}

/// `.d.ts` declaration `nameSpan` values must be UTF-16 code unit offsets even when preceded by
/// non-ASCII text (e.g. a license header): the TS layer indexes the file's JS string with them.
#[test]
fn test_utf16_dts_declaration_name_span() {
    let dts_source = "// © ünïcode 🎉\nimport * as i0 from '@angular/core';\nexport declare class LibDir {\n  static ɵdir: i0.ɵɵDirectiveDeclaration<LibDir, \"[lib]\", never, {}, {}, never, never, true, never>;\n  static ɵfac: i0.ɵɵFactoryDeclaration<LibDir, never>;\n}\nexport declare class LibModule {\n  static ɵmod: i0.ɵɵNgModuleDeclaration<LibModule, never, never, never>;\n}\n";

    for optimize in [false, true] {
        let mut virtual_files = HashMap::new();
        virtual_files.insert(
            "/project/tsconfig.json".to_string(),
            r#"{"files": ["app.ts", "lib.d.ts"]}"#.to_string(),
        );
        virtual_files.insert("/project/lib.d.ts".to_string(), dts_source.to_string());
        virtual_files.insert(
            "/project/app.ts".to_string(),
            r#"
            import {Component} from '@angular/core';
            import {LibDir, LibModule} from './lib';

            @Component({
                selector: 'app-root',
                template: '<div lib></div>',
                imports: [LibDir, LibModule],
            })
            export class AppComponent {}
            "#
            .to_string(),
        );

        let options = AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(optimize),
            virtual_files: Some(virtual_files),
            ..Default::default()
        };
        let analyzer = Analyzer::new(options).unwrap();

        let mut results = Vec::new();
        if optimize {
            let iterator = analyzer.analyze_optimized().unwrap();
            while let Ok(Some(chunk)) = futures::executor::block_on(iterator.next()) {
                results.extend(chunk.files);
            }
        } else {
            let iterator = analyzer.analyze().unwrap();
            while futures::executor::block_on(iterator.next())
                .unwrap()
                .is_some()
            {}
            results.push(
                analyzer
                    .get_metadata_for_file("/project/app.ts".to_string())
                    .expect("app.ts metadata"),
            );
        }

        let app_meta = results
            .iter()
            .find(|res| res.file_path == "/project/app.ts")
            .expect("app.ts metadata");
        let component = app_meta
            .classes
            .iter()
            .find(|c| c.class_name.as_deref() == Some("AppComponent"))
            .and_then(|c| c.component.as_ref())
            .expect("AppComponent metadata");
        let decls = component
            .resolved_declarations
            .as_ref()
            .expect("resolved_declarations should exist");

        for name in ["LibDir", "LibModule"] {
            let decl = decls
                .iter()
                .find(|d| d.name == name)
                .unwrap_or_else(|| panic!("{name} declaration (optimize={optimize})"));
            assert_eq!(
                slice_utf16(dts_source, decl.name_span.start, decl.name_span.end),
                name,
                "nameSpan {:?} of {name} must be UTF-16 offsets into lib.d.ts (optimize={optimize})",
                decl.name_span
            );
        }
    }
}

#[test]
fn test_dts_ng_field_directive_in_resolved_declarations() {
    let forms_dts = r#"
import * as i0 from '@angular/core';
declare const ɵNgFieldDirective: unique symbol;
export declare class FormField<T> {
    readonly formField: i0.InputSignal<T>;
    readonly [ɵNgFieldDirective]: true;
    static ɵfac: i0.ɵɵFactoryDeclaration<FormField<any>, never>;
    static ɵdir: i0.ɵɵDirectiveDeclaration<FormField<any>, "[formField]", never, { "formField": { "alias": "formField"; "required": true; "isSignal": true; }; }, {}, never, never, true, never>;
}
"#;
    let lib_dts = r#"
import * as i0 from '@angular/core';
export declare class MyFieldComponent {
    readonly value: i0.ModelSignal<string>;
    static ɵfac: i0.ɵɵFactoryDeclaration<MyFieldComponent, never>;
    static ɵcmp: i0.ɵɵComponentDeclaration<MyFieldComponent, "my-field", never, { "value": { "alias": "value"; "required": true; "isSignal": true; }; }, { "value": "valueChange"; }, never, never, true, never>;
}
"#;

    for optimize in [false, true] {
        let mut virtual_files = HashMap::new();
        virtual_files.insert(
            "/project/tsconfig.json".to_string(),
            r#"{"files": ["app.ts", "forms.d.ts", "lib.d.ts"]}"#.to_string(),
        );
        virtual_files.insert("/project/forms.d.ts".to_string(), forms_dts.to_string());
        virtual_files.insert("/project/lib.d.ts".to_string(), lib_dts.to_string());
        virtual_files.insert(
            "/project/app.ts".to_string(),
            r#"
            import {Component} from '@angular/core';
            import {FormField} from './forms';
            import {MyFieldComponent} from './lib';

            @Component({
                selector: 'my-form',
                imports: [FormField, MyFieldComponent],
                template: '<my-field [formField]="name" />',
            })
            export class MyFormComponent {
                name: any;
            }
            "#
            .to_string(),
        );

        let options = AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(optimize),
            virtual_files: Some(virtual_files),
            ..Default::default()
        };
        let analyzer = Analyzer::new(options).unwrap();

        let mut results = Vec::new();
        if optimize {
            let iterator = analyzer.analyze_optimized().unwrap();
            while let Ok(Some(chunk)) = futures::executor::block_on(iterator.next()) {
                results.extend(chunk.files);
            }
        } else {
            let iterator = analyzer.analyze().unwrap();
            while futures::executor::block_on(iterator.next())
                .unwrap()
                .is_some()
            {}
            results.push(
                analyzer
                    .get_metadata_for_file("/project/app.ts".to_string())
                    .expect("app.ts metadata"),
            );
        }

        let app_meta = results
            .iter()
            .find(|res| res.file_path == "/project/app.ts")
            .expect("app.ts metadata");
        let decls = app_meta
            .classes
            .iter()
            .find(|c| c.class_name.as_deref() == Some("MyFormComponent"))
            .and_then(|c| c.component.as_ref())
            .and_then(|c| c.resolved_declarations.as_ref())
            .expect("MyFormComponent resolved_declarations");
        let decl = |name: &str| {
            decls
                .iter()
                .find(|d| d.name == name)
                .unwrap_or_else(|| panic!("{name} declaration (optimize={optimize})"))
        };

        assert!(
            decl("FormField").has_ng_field_directive,
            "FormField from .d.ts must carry hasNgFieldDirective (optimize={optimize})"
        );
        assert!(
            !decl("MyFieldComponent").has_ng_field_directive,
            "MyFieldComponent is not a field directive (optimize={optimize})"
        );
    }
}

#[test]
fn test_ng_field_directive_on_merged_interface_in_dts_and_source() {
    let forms_dts = r#"
import * as i0 from '@angular/core';
declare const ɵNgFieldDirective: unique symbol;
export declare class FormField<T> {
    readonly formField: i0.InputSignal<T>;
    static ɵfac: i0.ɵɵFactoryDeclaration<FormField<any>, never>;
    static ɵdir: i0.ɵɵDirectiveDeclaration<FormField<any>, "[formField]", never, { "formField": { "alias": "formField"; "required": true; "isSignal": true; }; }, {}, never, never, true, never>;
}
export interface FormField<T> {
    readonly [ɵNgFieldDirective]: true;
}
"#;
    let source_field_ts = r#"
import {Directive, input} from '@angular/core';
export const ɵNgFieldDirective: unique symbol = Symbol();
@Directive({selector: '[localFormField]'})
export class LocalFormField<T> {
    readonly localFormField = input.required<T>();
}
export interface LocalFormField<T> {
    readonly [ɵNgFieldDirective]: true;
}
"#;
    let lib_dts = r#"
import * as i0 from '@angular/core';
export declare class MyFieldComponent {
    readonly value: i0.ModelSignal<string>;
    static ɵfac: i0.ɵɵFactoryDeclaration<MyFieldComponent, never>;
    static ɵcmp: i0.ɵɵComponentDeclaration<MyFieldComponent, "my-field", never, { "value": { "alias": "value"; "required": true; "isSignal": true; }; }, { "value": "valueChange"; }, never, never, true, never>;
}
"#;

    for optimize in [false, true] {
        let mut virtual_files = HashMap::new();
        virtual_files.insert(
            "/project/tsconfig.json".to_string(),
            r#"{"files": ["app.ts", "local_field.ts", "forms.d.ts", "lib.d.ts"]}"#.to_string(),
        );
        virtual_files.insert("/project/forms.d.ts".to_string(), forms_dts.to_string());
        virtual_files.insert(
            "/project/local_field.ts".to_string(),
            source_field_ts.to_string(),
        );
        virtual_files.insert("/project/lib.d.ts".to_string(), lib_dts.to_string());
        virtual_files.insert(
            "/project/app.ts".to_string(),
            r#"
            import {Component} from '@angular/core';
            import {FormField} from './forms';
            import {LocalFormField} from './local_field';
            import {MyFieldComponent} from './lib';

            @Component({
                selector: 'my-form',
                imports: [FormField, LocalFormField, MyFieldComponent],
                template: '<my-field [formField]="name" /><my-field [localFormField]="name" />',
            })
            export class MyFormComponent {
                name: any;
            }
            "#
            .to_string(),
        );

        let options = AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(optimize),
            virtual_files: Some(virtual_files),
            ..Default::default()
        };
        let analyzer = Analyzer::new(options).unwrap();

        let mut results = Vec::new();
        if optimize {
            let iterator = analyzer.analyze_optimized().unwrap();
            while let Ok(Some(chunk)) = futures::executor::block_on(iterator.next()) {
                results.extend(chunk.files);
            }
        } else {
            let iterator = analyzer.analyze().unwrap();
            while futures::executor::block_on(iterator.next())
                .unwrap()
                .is_some()
            {}
            results.push(
                analyzer
                    .get_metadata_for_file("/project/app.ts".to_string())
                    .expect("app.ts metadata"),
            );
        }

        let app_meta = results
            .iter()
            .find(|res| res.file_path == "/project/app.ts")
            .expect("app.ts metadata");
        let decls = app_meta
            .classes
            .iter()
            .find(|c| c.class_name.as_deref() == Some("MyFormComponent"))
            .and_then(|c| c.component.as_ref())
            .and_then(|c| c.resolved_declarations.as_ref())
            .expect("MyFormComponent resolved_declarations");
        let decl = |name: &str| {
            decls
                .iter()
                .find(|d| d.name == name)
                .unwrap_or_else(|| panic!("{name} declaration (optimize={optimize})"))
        };

        assert!(
            decl("FormField").has_ng_field_directive,
            "FormField from .d.ts with merged interface must carry hasNgFieldDirective (optimize={optimize})"
        );
        assert!(
            decl("LocalFormField").has_ng_field_directive,
            "LocalFormField from .ts with merged interface must carry hasNgFieldDirective (optimize={optimize})"
        );
        assert!(
            !decl("MyFieldComponent").has_ng_field_directive,
            "MyFieldComponent is not a field directive (optimize={optimize})"
        );
    }
}

#[test]
fn test_ng_field_directive_on_default_exported_merged_interface_in_dts_and_source() {
    let forms_dts = r#"
import * as i0 from '@angular/core';
declare const ɵNgFieldDirective: unique symbol;
export default class FormField<T> {
    readonly formField: i0.InputSignal<T>;
    static ɵfac: i0.ɵɵFactoryDeclaration<FormField<any>, never>;
    static ɵdir: i0.ɵɵDirectiveDeclaration<FormField<any>, "[formField]", never, { "formField": { "alias": "formField"; "required": true; "isSignal": true; }; }, {}, never, never, true, never>;
}
export default interface FormField<T> {
    readonly [ɵNgFieldDirective]: true;
}
"#;
    let source_field_ts = r#"
import {Directive, input} from '@angular/core';
export const ɵNgFieldDirective: unique symbol = Symbol();
@Directive({selector: '[localFormField]'})
export default class LocalFormField<T> {
    readonly localFormField = input.required<T>();
}
export default interface LocalFormField<T> {
    readonly [ɵNgFieldDirective]: true;
}
"#;
    let lib_dts = r#"
import * as i0 from '@angular/core';
export declare class MyFieldComponent {
    readonly value: i0.ModelSignal<string>;
    static ɵfac: i0.ɵɵFactoryDeclaration<MyFieldComponent, never>;
    static ɵcmp: i0.ɵɵComponentDeclaration<MyFieldComponent, "my-field", never, { "value": { "alias": "value"; "required": true; "isSignal": true; }; }, { "value": "valueChange"; }, never, never, true, never>;
}
"#;

    for optimize in [false, true] {
        let mut virtual_files = HashMap::new();
        virtual_files.insert(
            "/project/tsconfig.json".to_string(),
            r#"{"files": ["app.ts", "local_field.ts", "forms.d.ts", "lib.d.ts"]}"#.to_string(),
        );
        virtual_files.insert("/project/forms.d.ts".to_string(), forms_dts.to_string());
        virtual_files.insert(
            "/project/local_field.ts".to_string(),
            source_field_ts.to_string(),
        );
        virtual_files.insert("/project/lib.d.ts".to_string(), lib_dts.to_string());
        virtual_files.insert(
            "/project/app.ts".to_string(),
            r#"
            import {Component} from '@angular/core';
            import FormField from './forms';
            import LocalFormField from './local_field';
            import {MyFieldComponent} from './lib';

            @Component({
                selector: 'my-form',
                imports: [FormField, LocalFormField, MyFieldComponent],
                template: '<my-field [formField]="name" /><my-field [localFormField]="name" />',
            })
            export class MyFormComponent {
                name: any;
            }
            "#
            .to_string(),
        );

        let options = AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(optimize),
            virtual_files: Some(virtual_files),
            ..Default::default()
        };
        let analyzer = Analyzer::new(options).unwrap();

        let mut results = Vec::new();
        if optimize {
            let iterator = analyzer.analyze_optimized().unwrap();
            while let Ok(Some(chunk)) = futures::executor::block_on(iterator.next()) {
                results.extend(chunk.files);
            }
        } else {
            let iterator = analyzer.analyze().unwrap();
            while futures::executor::block_on(iterator.next())
                .unwrap()
                .is_some()
            {}
            results.push(
                analyzer
                    .get_metadata_for_file("/project/app.ts".to_string())
                    .expect("app.ts metadata"),
            );
        }

        let app_meta = results
            .iter()
            .find(|res| res.file_path == "/project/app.ts")
            .expect("app.ts metadata");
        let decls = app_meta
            .classes
            .iter()
            .find(|c| c.class_name.as_deref() == Some("MyFormComponent"))
            .and_then(|c| c.component.as_ref())
            .and_then(|c| c.resolved_declarations.as_ref())
            .expect("MyFormComponent resolved_declarations");
        let decl = |name: &str| {
            decls
                .iter()
                .find(|d| d.name == name)
                .unwrap_or_else(|| panic!("{name} declaration (optimize={optimize})"))
        };

        assert!(
            decl("FormField").has_ng_field_directive,
            "Default-exported FormField from .d.ts with merged interface must carry hasNgFieldDirective (optimize={optimize})"
        );
        assert!(
            decl("LocalFormField").has_ng_field_directive,
            "Default-exported LocalFormField from .ts with merged interface must carry hasNgFieldDirective (optimize={optimize})"
        );
        assert!(
            !decl("MyFieldComponent").has_ng_field_directive,
            "MyFieldComponent is not a field directive (optimize={optimize})"
        );
    }
}

/// `exports: SHARED` with `const SHARED = [ImportedPipe, ...]` must emit a reference tuple.
#[test]
fn test_isolated_type_tuple_resolves_local_const_of_imported_classes() {
    use crate::types::metadata::IsolatedTypeElementKind;

    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{
            "compilerOptions": {"emitDeclarationOnly": true},
            "angularCompilerOptions": {"_experimentalAllowEmitDeclarationOnly": true},
            "files": ["index.ts", "greet.pipe.ts", "widget.ts", "hidden.ts"]
        }"#
        .to_string(),
    );
    virtual_files.insert(
        "/project/greet.pipe.ts".to_string(),
        r#"
        import {Pipe} from '@angular/core';
        @Pipe({name: 'greet', standalone: false})
        export class GreetPipe { transform(v: string) { return v; } }
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/widget.ts".to_string(),
        r#"
        import {Component} from '@angular/core';
        @Component({selector: 'shared-widget', template: '', standalone: false})
        export class SharedWidget {}
        "#
        .to_string(),
    );
    // `Hidden` is not exported, so `HIDDEN` falls back to the syntactic `typeof HIDDEN`.
    virtual_files.insert(
        "/project/hidden.ts".to_string(),
        r#"
        import {Pipe} from '@angular/core';
        @Pipe({name: 'hidden', standalone: false})
        class Hidden { transform(v: string) { return v; } }
        export const HIDDEN = [Hidden];
        "#
        .to_string(),
    );
    let index_src = r#"
        import {NgModule, Type} from '@angular/core';
        import {GreetPipe} from './greet.pipe';
        import {SharedWidget} from './widget';
        import {HIDDEN} from './hidden';

        const SHARED: Array<Type<unknown>> = [GreetPipe, SharedWidget];

        @NgModule({declarations: SHARED, exports: SHARED})
        export class SharedModule {}

        @NgModule({exports: [GreetPipe, HIDDEN]})
        export class MixedModule {}
        "#;
    virtual_files.insert("/project/index.ts".to_string(), index_src.to_string());

    for optimize in [false, true] {
        let options = AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(optimize),
            virtual_files: Some(virtual_files.clone()),
            ..Default::default()
        };
        let analyzer = Analyzer::new(options).unwrap();
        let iterator = if optimize {
            analyzer.analyze_optimized().unwrap()
        } else {
            analyzer.analyze().unwrap()
        };
        let mut results = Vec::new();
        while let Some(chunk) = futures::executor::block_on(iterator.next()).unwrap() {
            results.extend(chunk.files);
        }

        let index = results
            .iter()
            .find(|res| res.file_path == "/project/index.ts")
            .expect("index.ts metadata");
        let isolated_exports = |name: &str| {
            index
                .classes
                .iter()
                .find(|c| c.class_name.as_deref() == Some(name))
                .and_then(|c| c.ng_module.as_ref())
                .and_then(|m| m.isolated_exports.clone())
                .unwrap_or_else(|| panic!("{name} isolated exports (optimize={optimize})"))
        };
        let local_names = |refs: &Option<Vec<crate::types::metadata::ReferenceMetadata>>| {
            refs.iter()
                .flatten()
                .map(|r| r.local_alias.clone().unwrap_or_default())
                .collect::<Vec<_>>()
        };

        let shared = isolated_exports("SharedModule");
        assert!(!shared.is_array_literal);
        assert_eq!(shared.elements.len(), 1);
        assert_eq!(
            shared.elements[0].kind,
            IsolatedTypeElementKind::ReferenceTuple,
            "`exports: SHARED` must become a reference tuple (optimize={optimize})"
        );
        assert_eq!(
            local_names(&shared.elements[0].references),
            vec!["GreetPipe", "SharedWidget"],
            "optimize={optimize}"
        );

        let mixed = isolated_exports("MixedModule");
        assert!(mixed.is_array_literal);
        assert_eq!(mixed.elements.len(), 2);
        // Source text of a syntactic `typeof` element (ASCII source, so UTF-16 == byte offsets).
        let span_text = |el: &crate::types::metadata::IsolatedTypeElementMetadata| {
            let span = el.span.expect("syntactic element has a span");
            &index_src[span.start as usize..span.end as usize]
        };
        // A bare import resolves to the class and is emitted through the local binding.
        assert_eq!(mixed.elements[0].kind, IsolatedTypeElementKind::Typeof);
        assert_eq!(
            local_names(&mixed.elements[0].references),
            vec!["GreetPipe"],
            "optimize={optimize}"
        );
        // `Hidden` is unexported, so the reference cannot be emitted from here: syntactic form.
        assert_eq!(mixed.elements[1].kind, IsolatedTypeElementKind::Typeof);
        assert!(
            mixed.elements[1].references.is_none(),
            "optimize={optimize}"
        );
        assert_eq!(span_text(&mixed.elements[1]), "HIDDEN");
    }
}

/// Under `emitDeclarationOnly`, a same-file `const` array containing unresolvable imports must
/// expand to a `ReferenceTuple` of local import bindings (avoiding TS9017 under
/// `--isolatedDeclarations`), while cross-file arrays with unresolved imports, calls, or
/// unresolvable spreads still fall back to `typeof`.
#[test]
fn test_isolated_type_tuple_resolves_local_const_of_unresolved_imports() {
    use crate::types::metadata::IsolatedTypeElementKind;

    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{
            "compilerOptions": {"emitDeclarationOnly": true},
            "angularCompilerOptions": {"_experimentalAllowEmitDeclarationOnly": true},
            "files": ["index.ts", "resolved.module.ts", "shared.ts"]
        }"#
        .to_string(),
    );
    virtual_files.insert(
        "/project/resolved.module.ts".to_string(),
        r#"
        import {NgModule} from '@angular/core';
        @NgModule({})
        export class ResolvedModule {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/shared.ts".to_string(),
        r#"
        import {Missing} from 'missing-pkg';
        export const SHARED = [Missing];
        "#
        .to_string(),
    );
    let index_src = r#"
        import {NgModule} from '@angular/core';
        import {ExternalModuleA, EXTERNAL_ARRAY} from 'external-pkg';
        import {ResolvedModule} from './resolved.module';
        import {SHARED} from './shared';

        @NgModule({})
        export class LocalModuleB {}

        const MODULE_IMPORTS = [ExternalModuleA, LocalModuleB];
        const ALL_IMPORTS = [...MODULE_IMPORTS, ExternalModuleA, ResolvedModule];
        const WITH_CALL = [ExternalModuleA.forRoot()];
        const WITH_SPREAD = [...EXTERNAL_ARRAY];
        let MUTABLE_IMPORTS = [ExternalModuleA, ExternalModuleA.forRoot()];
        const OUTER_WITH_UNEXPANDABLE = [WITH_SPREAD, ExternalModuleA.forRoot()];
        const CYCLE_A: any = [CYCLE_B, ExternalModuleA.forRoot()];
        const CYCLE_B: any = [CYCLE_A];

        @NgModule({
            imports: [MODULE_IMPORTS],
            exports: [MODULE_IMPORTS],
        })
        export class LocalConstModule {}

        @NgModule({
            imports: [
                ALL_IMPORTS,
                WITH_CALL,
                WITH_SPREAD,
                EXTERNAL_ARRAY,
                SHARED,
                MUTABLE_IMPORTS,
                OUTER_WITH_UNEXPANDABLE,
                CYCLE_A,
            ],
        })
        export class EdgeCasesModule {}
        "#;
    virtual_files.insert("/project/index.ts".to_string(), index_src.to_string());

    for optimize in [false, true] {
        let options = AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(optimize),
            virtual_files: Some(virtual_files.clone()),
            ..Default::default()
        };
        let analyzer = Analyzer::new(options).unwrap();
        let iterator = if optimize {
            analyzer.analyze_optimized().unwrap()
        } else {
            analyzer.analyze().unwrap()
        };
        let mut results = Vec::new();
        while let Some(chunk) = futures::executor::block_on(iterator.next()).unwrap() {
            results.extend(chunk.files);
        }

        let index = results
            .iter()
            .find(|res| res.file_path == "/project/index.ts")
            .expect("index.ts metadata");
        assert!(
            index.diagnostics.is_empty(),
            "unexpected diagnostics (optimize={optimize}): {:?}",
            index.diagnostics
        );

        let ng_module = |name: &str| {
            index
                .classes
                .iter()
                .find(|c| c.class_name.as_deref() == Some(name))
                .and_then(|c| c.ng_module.as_ref())
                .unwrap_or_else(|| panic!("{name} ng_module metadata (optimize={optimize})"))
        };
        let local_names = |refs: &Option<Vec<crate::types::metadata::ReferenceMetadata>>| {
            refs.iter()
                .flatten()
                .map(|r| r.local_alias.clone().unwrap_or_default())
                .collect::<Vec<_>>()
        };
        let span_text = |el: &crate::types::metadata::IsolatedTypeElementMetadata| {
            let span = el.span.expect("syntactic element has a span");
            &index_src[span.start as usize..span.end as usize]
        };

        let local_mod = ng_module("LocalConstModule");
        for (label, tuple) in [
            ("imports", local_mod.isolated_imports.as_ref().unwrap()),
            ("exports", local_mod.isolated_exports.as_ref().unwrap()),
        ] {
            assert!(tuple.is_array_literal);
            assert_eq!(tuple.elements.len(), 1);
            assert_eq!(
                tuple.elements[0].kind,
                IsolatedTypeElementKind::ReferenceTuple,
                "{label}: MODULE_IMPORTS must expand to ReferenceTuple (optimize={optimize})"
            );
            assert_eq!(
                local_names(&tuple.elements[0].references),
                vec!["ExternalModuleA", "LocalModuleB"],
                "{label} (optimize={optimize})"
            );
            let refs = tuple.elements[0].references.as_ref().unwrap();
            assert!(
                refs[0].consumer_import.is_none(),
                "ExternalModuleA should reuse local import without consumer_import (optimize={optimize})"
            );
        }

        let edge = ng_module("EdgeCasesModule")
            .isolated_imports
            .as_ref()
            .expect("EdgeCasesModule isolated_imports");
        assert!(edge.is_array_literal);
        assert_eq!(edge.elements.len(), 8);

        // 0: `ALL_IMPORTS` (spread of same-file const + duplicate unresolved import + resolved cross-file class)
        assert_eq!(
            edge.elements[0].kind,
            IsolatedTypeElementKind::ReferenceTuple
        );
        assert_eq!(
            local_names(&edge.elements[0].references),
            vec![
                "ExternalModuleA",
                "LocalModuleB",
                "ExternalModuleA",
                "ResolvedModule"
            ],
            "optimize={optimize}"
        );

        // 1: `WITH_CALL` (`[ExternalModuleA.forRoot()]`) -> expands to ReferenceTuple([CallReturnType])
        assert_eq!(
            edge.elements[1].kind,
            IsolatedTypeElementKind::ReferenceTuple
        );
        assert!(edge.elements[1].references.is_none(), "optimize={optimize}");
        let call_elements = edge.elements[1]
            .elements
            .as_ref()
            .expect("WITH_CALL expanded elements");
        assert_eq!(call_elements.len(), 1);
        assert_eq!(
            call_elements[0].kind,
            IsolatedTypeElementKind::CallReturnType
        );
        assert_eq!(span_text(&call_elements[0]), "ExternalModuleA.forRoot");

        // 2: `WITH_SPREAD` (`[...EXTERNAL_ARRAY]`) -> falls back to `typeof WITH_SPREAD`
        assert_eq!(edge.elements[2].kind, IsolatedTypeElementKind::Typeof);
        assert!(edge.elements[2].references.is_none(), "optimize={optimize}");
        assert_eq!(span_text(&edge.elements[2]), "WITH_SPREAD");

        // 3: `EXTERNAL_ARRAY` (direct unresolved import) -> falls back to `typeof EXTERNAL_ARRAY`
        assert_eq!(edge.elements[3].kind, IsolatedTypeElementKind::Typeof);
        assert!(edge.elements[3].references.is_none(), "optimize={optimize}");
        assert_eq!(span_text(&edge.elements[3]), "EXTERNAL_ARRAY");

        // 4: `SHARED` (cross-file array containing `Missing` not imported in index.ts) -> `typeof SHARED`
        assert_eq!(edge.elements[4].kind, IsolatedTypeElementKind::Typeof);
        assert!(edge.elements[4].references.is_none(), "optimize={optimize}");
        assert_eq!(span_text(&edge.elements[4]), "SHARED");

        // 5: `MUTABLE_IMPORTS` (`let` declaration) -> falls back to `typeof MUTABLE_IMPORTS`
        assert_eq!(edge.elements[5].kind, IsolatedTypeElementKind::Typeof);
        assert!(edge.elements[5].references.is_none(), "optimize={optimize}");
        assert!(edge.elements[5].elements.is_none(), "optimize={optimize}");
        assert_eq!(span_text(&edge.elements[5]), "MUTABLE_IMPORTS");

        // 6: `OUTER_WITH_UNEXPANDABLE` (references local const `WITH_SPREAD` that cannot expand) -> falls back to `typeof OUTER_WITH_UNEXPANDABLE`
        assert_eq!(edge.elements[6].kind, IsolatedTypeElementKind::Typeof);
        assert!(edge.elements[6].references.is_none(), "optimize={optimize}");
        assert!(edge.elements[6].elements.is_none(), "optimize={optimize}");
        assert_eq!(span_text(&edge.elements[6]), "OUTER_WITH_UNEXPANDABLE");

        // 7: `CYCLE_A` (cyclic local const reference) -> falls back to `typeof CYCLE_A`
        assert_eq!(edge.elements[7].kind, IsolatedTypeElementKind::Typeof);
        assert!(edge.elements[7].references.is_none(), "optimize={optimize}");
        assert!(edge.elements[7].elements.is_none(), "optimize={optimize}");
        assert_eq!(span_text(&edge.elements[7]), "CYCLE_A");
    }
}

#[test]
fn test_injectable_with_deps() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Injectable, Optional, Self, SkipSelf, Host, Inject, InjectionToken} from '@angular/core';
            const MY_TOKEN = new InjectionToken('MY_TOKEN');
            @Injectable({
                providedIn: 'root',
                useFactory: (a: any, b: any, c: any, d: any, e: any, f: any, g: any) => {},
                deps: [
                    SomeService,
                    [new Optional(), OptionalService],
                    [new Self(), SelfService],
                    [new SkipSelf(), SkipSelfService],
                    [new Host(), HostService],
                    [new Inject(MY_TOKEN)],
                    [new Optional(), new Inject(MY_TOKEN)],
                ]
            })
            export class MyService {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze().unwrap();
    let _res = futures::executor::block_on(iterator.next()).unwrap();

    let metadata = analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .unwrap();
    let class_meta = &metadata.classes[0];

    let injectable = class_meta.injectable.as_ref().unwrap();
    let deps = injectable.deps.as_ref().unwrap();

    assert_eq!(deps.len(), 7);

    let content = analyzer
        .get_file_content("/project/app.ts".to_string())
        .unwrap();
    let get_token = |span: crate::types::metadata::SpanMetadata| {
        content[span.start as usize..span.end as usize].to_string()
    };

    // SomeService
    assert_eq!(get_token(deps[0].token_span.unwrap()), "SomeService");
    assert!(!deps[0].optional);
    assert!(!deps[0].self_qualifier);
    assert!(!deps[0].skip_self);
    assert!(!deps[0].host);

    // [new Optional(), OptionalService]
    assert_eq!(get_token(deps[1].token_span.unwrap()), "OptionalService");
    assert!(deps[1].optional);
    assert!(!deps[1].self_qualifier);
    assert!(!deps[1].skip_self);
    assert!(!deps[1].host);

    // [new Self(), SelfService]
    assert_eq!(get_token(deps[2].token_span.unwrap()), "SelfService");
    assert!(!deps[2].optional);
    assert!(deps[2].self_qualifier);
    assert!(!deps[2].skip_self);
    assert!(!deps[2].host);

    // [new SkipSelf(), SkipSelfService]
    assert_eq!(get_token(deps[3].token_span.unwrap()), "SkipSelfService");
    assert!(!deps[3].optional);
    assert!(!deps[3].self_qualifier);
    assert!(deps[3].skip_self);
    assert!(!deps[3].host);

    // [new Host(), HostService]
    assert_eq!(get_token(deps[4].token_span.unwrap()), "HostService");
    assert!(!deps[4].optional);
    assert!(!deps[4].self_qualifier);
    assert!(!deps[4].skip_self);
    assert!(!deps[4].host);

    // [new Inject(MY_TOKEN)]
    assert_eq!(get_token(deps[5].token_span.unwrap()), "MY_TOKEN");
    assert!(!deps[5].optional);
    assert!(!deps[5].self_qualifier);
    assert!(!deps[5].skip_self);
    assert!(!deps[5].host);

    // [new Optional(), new Inject(MY_TOKEN)]
    assert_eq!(get_token(deps[6].token_span.unwrap()), "MY_TOKEN");
    assert!(deps[6].optional);
    assert!(!deps[6].self_qualifier);
    assert!(!deps[6].skip_self);
    assert!(!deps[6].host);
}

#[test]
fn test_allowed_sources_allows_dts() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component, NgModule} from '@angular/core';
            import {ActivatedRoute, RouterModule} from './router';

            @Component({
                selector: 'app-root',
                template: '<h1>Hello</h1>',
                standalone: false,
            })
            export class AppComponent {
                constructor(private route: ActivatedRoute) {}
            }

            @NgModule({
                declarations: [AppComponent],
                imports: [RouterModule.forRoot([])],
                bootstrap: [AppComponent]
            })
            export class AppModule {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/router.d.ts".to_string(),
        r#"
            import * as i0 from '@angular/core';
            export declare class ActivatedRoute {
                static ɵprov: any;
            }
            export declare class RouterModule {
                static forRoot(routes: any[]): i0.ModuleWithProviders<RouterModule>;
                static ɵmod: i0.ɵɵNgModuleDeclaration<RouterModule, never, never, never>;
            }
        "#
        .to_string(),
    );

    // Only allow tsconfig.json and app.ts (blocked: router.d.ts)
    let allowed_sources = vec![
        "/project/tsconfig.json".to_string(),
        "/project/app.ts".to_string(),
    ];

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        node_modules_path_override: None,
        allowed_sources: Some(allowed_sources),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze_optimized().unwrap();

    let mut results = Vec::new();
    while let Some(chunk) = futures::executor::block_on(iterator.next()).unwrap() {
        for file in chunk.files {
            results.push(file);
        }
    }

    // Verify that the imports of AppModule are resolved successfully and not treated as Dynamic!
    let app_module_analysis = results
        .iter()
        .find(|res| res.file_path == "/project/app.ts")
        .unwrap();
    let app_module_class = app_module_analysis
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("AppModule"))
        .unwrap();
    let ng_module = app_module_class
        .ng_module
        .as_ref()
        .expect("AppModule should be an NgModule");
    let imports = ng_module
        .imports
        .as_ref()
        .expect("AppModule should have imports");

    // We expect RouterModule to be in the imports list, resolved as imported!
    assert_eq!(imports.len(), 1);
    let importable = imports[0]
        .typecheck_import
        .as_ref()
        .expect("RouterModule is declared in another file");
    assert_eq!(importable.symbol, "RouterModule");
    assert_eq!(importable.specifier, "./router");
}

/// Declaration files listed in `files` (as Bazel-style rules do for every dependency) are program
/// inputs, not compilation roots: they are never streamed to the host, but their metadata is still
/// read on demand when a source references them.
#[test]
fn test_dts_root_files_are_not_compiled() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts", "router.d.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {NgModule} from '@angular/core';
            import {RouterModule} from './router';

            @NgModule({imports: [RouterModule]})
            export class AppModule {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/router.d.ts".to_string(),
        r#"
            import * as i0 from '@angular/core';
            export declare class RouterModule {
                static ɵmod: i0.ɵɵNgModuleDeclaration<RouterModule, never, never, never>;
            }
        "#
        .to_string(),
    );

    for optimize in [false, true] {
        let options = AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(optimize),
            virtual_files: Some(virtual_files.clone()),
            ..Default::default()
        };
        let analyzer = Analyzer::new(options).unwrap();
        let iterator = if optimize {
            analyzer.analyze_optimized().unwrap()
        } else {
            analyzer.analyze().unwrap()
        };
        let mut results = Vec::new();
        while let Some(chunk) = futures::executor::block_on(iterator.next()).unwrap() {
            results.extend(chunk.files);
        }

        let paths: Vec<&str> = results.iter().map(|r| r.file_path.as_str()).collect();
        assert_eq!(paths, vec!["/project/app.ts"], "optimize={optimize}");

        if optimize {
            let imports = results[0]
                .classes
                .iter()
                .find(|c| c.class_name.as_deref() == Some("AppModule"))
                .and_then(|c| c.ng_module.as_ref())
                .and_then(|m| m.imports.as_ref())
                .expect("AppModule imports");
            let importable = imports[0]
                .typecheck_import
                .as_ref()
                .expect("RouterModule is read on demand from router.d.ts");
            assert_eq!(importable.symbol, "RouterModule");
            assert_eq!(importable.specifier, "./router");
        }
    }
}

fn analyze_app_module_importing_non_class(
    extra_files: &[(&str, &str)],
    import_source: &str,
) -> AnalysisResult {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        format!(
            r#"
            import {{NgModule}} from '@angular/core';
            import {{NotAClass}} from '{import_source}';

            @NgModule({{imports: [NotAClass]}})
            export class AppModule {{}}
        "#
        ),
    );
    for (path, content) in extra_files {
        virtual_files.insert(path.to_string(), content.to_string());
    }
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();
    analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .expect("app.ts metadata")
}

fn app_module_scope_failed(meta: &AnalysisResult) -> bool {
    // When NgModule analysis fails in full mode, NgModuleMetadata is suppressed from wire output
    // (mirroring ngtsc's failed analysis handling, which omits ɵmod/ɵinj/setClassMetadata).
    meta.classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("AppModule"))
        .and_then(|c| c.ng_module.as_ref())
        .is_none()
}

#[test]
fn test_ngmodule_non_class_reference_from_dts_reports_ng1010_on_dts() {
    for annotation in ["unknown", "NotAClassDecorator"] {
        let decl = format!(
            "export interface NotAClassDecorator {{}}\nexport declare const NotAClass: {annotation};\n"
        );
        let meta = analyze_app_module_importing_non_class(
            &[("/project/decl.d.ts", decl.as_str())],
            "./decl",
        );

        assert!(
            app_module_scope_failed(&meta),
            "AppModule analysis must fail ({annotation})"
        );
        let ng1010: Vec<_> = meta.diagnostics.iter().filter(|d| d.code == 1010).collect();
        assert_eq!(ng1010.len(), 1, "{annotation}: {:?}", meta.diagnostics);
        let diag = ng1010[0];
        assert_eq!(diag.file_path.as_deref(), Some("/project/decl.d.ts"));
        assert_eq!(
            diag.message_text,
            "Value at position 0 in the NgModule.imports of AppModule is not a class\n  \
             Value is a reference to 'NotAClass'.",
            "{annotation}"
        );
        let start = decl.find("NotAClass:").unwrap() as u32;
        let span = diag.span.as_ref().expect("NG1010 span");
        assert_eq!(
            (span.start, span.end),
            (start, start + "NotAClass".len() as u32),
            "{annotation}"
        );
    }
}

/// The same mistake with a declaration in a source file of the compilation is still NG1010,
/// reported on that declaration. (A function, since a `const` with an initializer evaluates to its
/// value rather than to a reference.)
#[test]
fn test_ngmodule_non_class_reference_from_source_reports_ng1010() {
    let consts = "export function NotAClass() {}\n";
    let meta =
        analyze_app_module_importing_non_class(&[("/project/consts.ts", consts)], "./consts");

    assert!(
        app_module_scope_failed(&meta),
        "AppModule analysis must fail"
    );
    let ng1010: Vec<_> = meta.diagnostics.iter().filter(|d| d.code == 1010).collect();
    assert_eq!(ng1010.len(), 1, "{:?}", meta.diagnostics);
    let diag = ng1010[0];
    assert_eq!(diag.file_path.as_deref(), Some("/project/consts.ts"));
    assert_eq!(
        diag.message_text,
        "Value at position 0 in the NgModule.imports of AppModule is not a class\n  \
         Value is a reference to 'NotAClass'."
    );
    let start = consts.find("NotAClass").unwrap() as u32;
    let span = diag.span.as_ref().expect("NG1010 span");
    assert_eq!(
        (span.start, span.end),
        (start, start + "NotAClass".len() as u32)
    );
}

#[test]
fn test_dts_root_files_are_not_canonicalized_during_entrypoint_discovery() {
    use crate::physical_fs::{DirEntry, PhysicalFs};
    use oxc_resolver::FileMetadata;
    use std::io::Result;
    use std::path::{Path, PathBuf};

    struct NoPhysicalFs;
    impl PhysicalFs for NoPhysicalFs {
        fn read(&self, _: &Path) -> Result<Vec<u8>> {
            Err(std::io::ErrorKind::NotFound.into())
        }
        fn read_to_string(&self, _: &Path) -> Result<String> {
            Err(std::io::ErrorKind::NotFound.into())
        }
        fn metadata(&self, _: &Path) -> Result<FileMetadata> {
            Err(std::io::ErrorKind::NotFound.into())
        }
        fn symlink_metadata(&self, _: &Path) -> Result<FileMetadata> {
            Err(std::io::ErrorKind::NotFound.into())
        }
        fn read_link(&self, _: &Path) -> Result<PathBuf> {
            Err(std::io::ErrorKind::NotFound.into())
        }
        fn read_dir(&self, _: &Path) -> Result<Vec<DirEntry>> {
            Err(std::io::ErrorKind::NotFound.into())
        }
        fn canonicalize(&self, path: &Path) -> Result<PathBuf> {
            panic!("unexpected canonicalize of {}", path.display());
        }
    }

    let virtual_files = HashMap::from([
        ("/project/app.ts".into(), "export class App {}".into()),
        (
            "/project/tsconfig.json".into(),
            r#"{"files": ["app.ts", "unused.d.ts"]}"#.into(),
        ),
    ]);

    let analyzer = Analyzer::new_core_with_physical_fs(
        AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".into()),
            virtual_files: Some(virtual_files),
            ..Default::default()
        },
        Arc::new(NoPhysicalFs),
    )
    .unwrap();

    analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: "/project/app.ts".into(),
            update_type: FileUpdateType::Changed,
            id_kind: None,
        }])
        .unwrap();
}

#[test]
fn test_resource_files_in_entrypoints_and_metadata() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts", "app.component.html", "app.component.css"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component} from '@angular/core';
            @Component({
                templateUrl: './app.component.html',
                styleUrls: ['./app.component.css']
            })
            export class AppComponent {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.component.html".to_string(),
        "<h1>Hello</h1>".to_string(),
    );
    virtual_files.insert(
        "/project/app.component.css".to_string(),
        ".app-component { background-color: color(from var(--primary) srgb r g b/.38); }"
            .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Arc::new(Analyzer::new(options).unwrap());

    // Asking for metadata on the TS file returns the component analysis without attempting to parse resource files
    let ts_meta = analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .expect("app.ts should return valid metadata");
    assert_eq!(ts_meta.classes.len(), 1);
    assert_eq!(
        ts_meta.classes[0].class_name.as_deref(),
        Some("AppComponent")
    );
}

/// Resources and other non-source files carry no class metadata, so asking for it answers `None`.
/// It must not panic: over N-API a panic here aborts the host Node process, and in the sidecar it
/// kills the child with every in-flight request unanswered.
#[test]
fn test_get_metadata_for_file_on_non_source_path_returns_none() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
        import { Component } from '@angular/core';
        @Component({ selector: 'app-root', templateUrl: './app.component.html', styleUrls: ['./app.component.css'] })
        export class AppComponent {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.component.html".to_string(),
        "<h1>Hello</h1>".to_string(),
    );
    virtual_files.insert(
        "/project/app.component.css".to_string(),
        "h1 { color: red; }".to_string(),
    );
    virtual_files.insert(
        "/project/data.json".to_string(),
        r#"{"key": "value"}"#.to_string(),
    );
    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };
    let analyzer = Analyzer::new(options).unwrap();

    for resource in [
        "/project/app.component.html",
        "/project/app.component.css",
        "/project/data.json",
        "/project/tsconfig.json",
        "/project/README",
    ] {
        assert!(
            analyzer
                .get_metadata_for_file(resource.to_string())
                .is_none(),
            "expected no metadata for {resource}"
        );
    }

    // The analyzer is still usable afterwards.
    let ts_meta = analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .expect("app.ts should return valid metadata");
    assert_eq!(ts_meta.classes.len(), 1);
}

/// A source path that names no file has no metadata. Answering an empty `AnalysisResult` instead
/// would be indistinguishable from a real file that declares no classes.
#[test]
fn test_get_metadata_for_file_on_missing_file_returns_none() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        "export class Plain {}".to_string(),
    );
    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };
    let analyzer = Analyzer::new(options).unwrap();

    assert!(analyzer
        .get_metadata_for_file("/project/missing.ts".to_string())
        .is_none());
    // An existing source with no classes still answers, with an empty result.
    let plain = analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .expect("app.ts exists");
    assert!(plain.classes.is_empty());
}

#[test]
fn test_ngmodule_array_spread_imports_resolution() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts", "extra_modules.ts", "module_a.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/module_a.ts".to_string(),
        r#"
            import {NgModule} from '@angular/core';
            @NgModule({})
            export class ModuleA {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/extra_modules.ts".to_string(),
        r#"
            import {NgModule} from '@angular/core';
            @NgModule({})
            export class ModuleB {}
            export const ExtraModules = [ModuleB];
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component, NgModule} from '@angular/core';
            import {ModuleA} from './module_a';
            import {ExtraModules} from './extra_modules';

            @Component({
                selector: 'my-comp',
                template: '<div>Test</div>',
            })
            export class MyComponent {}

            @NgModule({
                imports: [
                    ModuleA,
                    ...ExtraModules,
                    MyComponent,
                ],
                exports: [
                    MyComponent,
                ],
            })
            export class MyModule {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze_optimized().unwrap();

    let mut results = Vec::new();
    while let Some(chunk) = futures::executor::block_on(iterator.next()).unwrap() {
        for file in chunk.files {
            results.push(file);
        }
    }

    let app_meta = results
        .iter()
        .find(|res| res.file_path == "/project/app.ts")
        .unwrap();
    let my_module = app_meta
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("MyModule"))
        .unwrap();
    let ng_module = my_module.ng_module.as_ref().expect("MyModule metadata");
    let imports = ng_module.imports.as_ref().expect("imports metadata");
    let names: Vec<&str> = imports
        .iter()
        .map(|r| {
            r.local_alias
                .as_deref()
                .or_else(|| r.typecheck_import.as_ref().map(|i| i.symbol.as_str()))
                .unwrap()
        })
        .collect();

    assert_eq!(names, vec!["ModuleA", "ModuleB", "MyComponent"]);
}

#[test]
fn test_ngmodule_dts_tuple_typeof_array_spread() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts", "extra_modules.d.ts", "modules.d.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/modules.d.ts".to_string(),
        r#"
            import * as i0 from '@angular/core';
            export declare class ModuleC {
                static ɵmod: i0.ɵɵNgModuleDeclaration<ModuleC, never, never, never>;
            }
            export declare class ModuleD {
                static ɵmod: i0.ɵɵNgModuleDeclaration<ModuleD, never, never, never>;
            }
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/extra_modules.d.ts".to_string(),
        r#"
            import {ModuleC, ModuleD} from './modules';
            export declare const ExtraModules: [typeof ModuleC, typeof ModuleD];
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component, NgModule} from '@angular/core';
            import {ExtraModules} from './extra_modules';

            @Component({
                selector: 'my-comp',
                template: '<div>Test</div>',
            })
            export class MyComponent {}

            @NgModule({
                imports: [
                    ...ExtraModules,
                    MyComponent,
                ],
                exports: [
                    MyComponent,
                ],
            })
            export class MyModule {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze_optimized().unwrap();

    let mut results = Vec::new();
    while let Ok(Some(chunk)) = futures::executor::block_on(iterator.next()) {
        for file in chunk.files {
            results.push(file);
        }
    }

    let app_meta = results
        .iter()
        .find(|res| res.file_path == "/project/app.ts")
        .expect("app.ts metadata");
    let my_module = app_meta
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("MyModule"))
        .unwrap();
    let ng_module = my_module.ng_module.as_ref().expect("MyModule metadata");
    let imports = ng_module
        .imports
        .as_ref()
        .expect("imports metadata should exist");
    let names: Vec<&str> = imports
        .iter()
        .map(|r| {
            r.local_alias
                .as_deref()
                .or_else(|| r.typecheck_import.as_ref().map(|i| i.symbol.as_str()))
                .unwrap()
        })
        .collect();

    assert_eq!(names, vec!["ModuleC", "ModuleD", "MyComponent"]);
}

#[test]
fn test_component_dts_readonly_tuple_typeof_array_spread() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts", "directives.d.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/directives.d.ts".to_string(),
        r#"
            import * as i0 from '@angular/core';
            export declare class DirA {
                static ɵdir: i0.ɵɵDirectiveDeclaration<DirA, '[dirA]', never, {}, {}, never, never, true>;
            }
            export declare class DirB {
                static ɵdir: i0.ɵɵDirectiveDeclaration<DirB, '[dirB]', never, {}, {}, never, never, true>;
            }
            export declare const READONLY_DEPS: readonly [typeof DirA, typeof DirB];
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component} from '@angular/core';
            import {READONLY_DEPS} from './directives';

            @Component({
                selector: 'my-comp',
                template: '<div dirA dirB>Test</div>',
                imports: [
                    ...READONLY_DEPS,
                ],
            })
            export class MyComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze_optimized().unwrap();

    let mut results = Vec::new();
    while let Ok(Some(chunk)) = futures::executor::block_on(iterator.next()) {
        for file in chunk.files {
            results.push(file);
        }
    }

    let app_meta = results
        .iter()
        .find(|res| res.file_path == "/project/app.ts")
        .expect("app.ts metadata");
    let my_component = app_meta
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("MyComponent"))
        .unwrap();
    let component = my_component
        .component
        .as_ref()
        .expect("MyComponent metadata");
    assert!(component.raw_imports_span.is_none());
    let decls = component
        .resolved_declarations
        .as_ref()
        .expect("resolved_declarations should exist");
    let names: Vec<&str> = decls.iter().map(|d| d.name.as_str()).collect();
    assert_eq!(names, vec!["DirA", "DirB"]);
}

/// ngtsc's `ComponentDecoratorHandler` gives a component without a selector, or with an empty
/// one, the default selector `ng-component`; a directive gets none. Both the scope
/// declarations and the component's own metadata must carry that effective selector, so that
/// emit matching and the type-check block agree with ngtsc.
#[test]
fn test_component_without_selector_gets_default_selector() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component, Directive} from '@angular/core';

            @Component({template: '<span></span>'})
            export class NoSelector {}

            @Component({selector: '', template: '<span></span>'})
            export class EmptySelector {}

            @Directive({})
            export class NoSelectorDir {}

            @Component({
                selector: 'app-root',
                imports: [NoSelector, EmptySelector, NoSelectorDir],
                template: '<ng-component></ng-component>',
            })
            export class App {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let meta = analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .expect("app.ts metadata");
    let component = |name: &str| {
        meta.classes
            .iter()
            .find(|c| c.class_name.as_deref() == Some(name))
            .and_then(|c| c.component.as_ref())
            .unwrap_or_else(|| panic!("{name} component metadata"))
    };

    assert_eq!(
        component("NoSelector").selector.as_deref(),
        Some("ng-component")
    );
    assert_eq!(
        component("EmptySelector").selector.as_deref(),
        Some("ng-component")
    );

    let decls = component("App")
        .resolved_declarations
        .as_ref()
        .expect("resolved_declarations should exist");
    let selectors: Vec<(&str, Option<&str>)> = decls
        .iter()
        .map(|d| (d.name.as_str(), d.selector.as_deref()))
        .collect();
    assert_eq!(
        selectors,
        vec![
            ("NoSelector", Some("ng-component")),
            ("EmptySelector", Some("ng-component")),
            ("NoSelectorDir", None),
        ]
    );
}

#[test]
fn test_unresolvable_selector_diagnostic() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';
            const DYNAMIC_SELECTOR = 'app-' + Math.random();

            @Component({
                selector: DYNAMIC_SELECTOR,
                template: '<div></div>',
            })
            export class BadComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let res = analyzer.get_metadata_for_file("/project/app.component.ts".to_string());
    let meta = res.expect("app.component.ts metadata");
    assert_eq!(meta.diagnostics.len(), 1);
    let diag = &meta.diagnostics[0];
    assert_eq!(diag.code, 1010);
    assert_eq!(diag.category, 1);
    assert_eq!(diag.message_text, "selector must be a string");
}

#[test]
fn test_invalid_style_urls_diagnostic_ng2021() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'app-bad-styles',
                template: '<div></div>',
                styleUrl: './single.css',
                styleUrls: ['./multiple.css'],
            })
            export class BadStylesComponent {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/single.css".to_string(),
        ".single { color: red; }".to_string(),
    );
    virtual_files.insert(
        "/project/multiple.css".to_string(),
        ".multiple { color: blue; }".to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let res = analyzer.get_metadata_for_file("/project/app.component.ts".to_string());
    let meta = res.expect("app.component.ts metadata");
    assert_eq!(meta.diagnostics.len(), 1);
    let diag = &meta.diagnostics[0];
    assert_eq!(diag.code, 2021);
    assert_eq!(diag.category, 1);
    assert_eq!(
        diag.message_text,
        "@Component cannot define both `styleUrl` and `styleUrls`. Use `styleUrl` if the component has one stylesheet, or `styleUrls` if it has multiple"
    );
}

#[test]
fn test_missing_template_resource_diagnostic_ng2008() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'app-missing-template',
                templateUrl: './nonexistent.html',
            })
            export class MissingTemplateComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let res = analyzer.get_metadata_for_file("/project/app.component.ts".to_string());
    let meta = res.expect("app.component.ts metadata");
    assert_eq!(meta.diagnostics.len(), 1);
    let diag = &meta.diagnostics[0];
    assert_eq!(diag.code, 2008);
    assert_eq!(diag.category, 1);
    assert!(diag
        .message_text
        .contains("Could not find template file './nonexistent.html'."));
}

#[test]
fn test_missing_style_resource_diagnostic_ng2008() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'app-missing-style',
                template: '<div></div>',
                styleUrl: './nonexistent.css',
            })
            export class MissingStyleComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let res = analyzer.get_metadata_for_file("/project/app.component.ts".to_string());
    let meta = res.expect("app.component.ts metadata");
    assert_eq!(meta.diagnostics.len(), 1);
    let diag = &meta.diagnostics[0];
    assert_eq!(diag.code, 2008);
    assert_eq!(diag.category, 1);
    assert!(diag
        .message_text
        .contains("Could not find stylesheet file './nonexistent.css'."));
}

/// Two `rootDirs` with the generated stylesheet only under the second, as a Bazel-style build
/// lays them out.
fn two_root_dirs_files() -> HashMap<String, String> {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"compilerOptions": {"rootDirs": ["./src", "./gen"]}, "files": ["src/app/my.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/src/app/my.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'my-cmp',
                templateUrl: `./my.component.html`,
                styleUrls: [`./generated.css`],
            })
            export class MyComponent {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/src/app/my.component.html".to_string(),
        r#"<link href="generated.css" rel="stylesheet"><p>hello</p>"#.to_string(),
    );
    virtual_files.insert(
        "/project/gen/app/generated.css".to_string(),
        ".generated { color: red; }".to_string(),
    );
    virtual_files
}

/// `read_resource` is how the TypeScript layer loads stylesheets linked from a template; it must
/// find them wherever the decorator's `styleUrls` would, including a secondary `rootDirs` entry.
#[test]
fn test_read_resource_resolves_through_root_dirs() {
    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(two_root_dirs_files()),
        ..Default::default()
    };
    let analyzer = Analyzer::new(options).unwrap();

    let resource = analyzer
        .read_resource(
            "/project/src/app/my.component.ts".to_string(),
            "generated.css".to_string(),
        )
        .expect("resource should resolve");
    assert_eq!(resource.resolved_path, "/project/gen/app/generated.css");
    assert_eq!(
        resource.content.as_deref(),
        Some(".generated { color: red; }")
    );

    // The decorator path lands on the same file, so the two can never disagree.
    let meta = analyzer
        .get_metadata_for_file("/project/src/app/my.component.ts".to_string())
        .expect("my.component.ts metadata");
    assert_eq!(meta.diagnostics.len(), 0);
    let component = meta.classes[0].component.as_ref().unwrap();
    assert_eq!(
        component.style_urls.as_ref().unwrap()[0].resolved_path,
        resource.resolved_path
    );
    assert_eq!(
        component.styles_from_urls.as_deref(),
        Some(&[".generated { color: red; }".to_string()][..])
    );
}

/// A `.scss` link whose compiled `.css` sibling is what exists on disk reads the `.css`, and a
/// URL that resolves to nothing comes back without content rather than failing outright.
#[test]
fn test_read_resource_preprocessor_fallback_and_missing() {
    let mut virtual_files = two_root_dirs_files();
    virtual_files.insert(
        "/project/src/app/theme.css".to_string(),
        ".theme {}".to_string(),
    );
    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };
    let analyzer = Analyzer::new(options).unwrap();
    let containing_file = "/project/src/app/my.component.ts".to_string();

    let fallback = analyzer
        .read_resource(containing_file.clone(), "./theme.scss".to_string())
        .expect("resource should resolve");
    assert_eq!(fallback.resolved_path, "/project/src/app/theme.css");
    assert_eq!(fallback.content.as_deref(), Some(".theme {}"));

    let missing = analyzer
        .read_resource(containing_file, "./missing.css".to_string())
        .expect("a relative URL always has a candidate path");
    assert_eq!(missing.resolved_path, "/project/src/app/missing.css");
    assert_eq!(missing.content, None);
}

#[test]
fn test_missing_pipe_name_diagnostic_ng2002() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["test.pipe.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/test.pipe.ts".to_string(),
        r#"
            import { Pipe, PipeTransform } from '@angular/core';

            @Pipe({
                pure: true,
            })
            export class NamelessPipe implements PipeTransform {
                transform(value: any) { return value; }
            }
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let res = analyzer.get_metadata_for_file("/project/test.pipe.ts".to_string());
    let meta = res.expect("test.pipe.ts metadata");
    assert_eq!(meta.diagnostics.len(), 1);
    let diag = &meta.diagnostics[0];
    assert_eq!(diag.code, 2002);
    assert_eq!(diag.category, 1);
    assert!(diag
        .message_text
        .contains("@Pipe decorator is missing name field"));
}

#[test]
fn test_missing_directive_selector_diagnostic_ng2004() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["test.directive.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/test.directive.ts".to_string(),
        r#"
            import { Directive } from '@angular/core';

            @Directive({
                selector: '',
            })
            export class EmptySelectorDirective {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let res = analyzer.get_metadata_for_file("/project/test.directive.ts".to_string());
    let meta = res.expect("test.directive.ts metadata");
    assert_eq!(meta.diagnostics.len(), 1);
    let diag = &meta.diagnostics[0];
    assert_eq!(diag.code, 2004);
    assert_eq!(diag.category, 1);
    assert!(diag
        .message_text
        .contains("Directive EmptySelectorDirective has no selector, please add it!"));
}

#[test]
fn test_cross_file_selector_in_optimized_mode() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.component.ts", "constants.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/constants.ts".to_string(),
        r#"export const SELECTOR = 'app-custom';"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';
            import { SELECTOR } from './constants';

            @Component({
                selector: SELECTOR,
                template: '<div></div>',
            })
            export class CustomComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let res = analyzer.get_metadata_for_file("/project/app.component.ts".to_string());
    let meta = res.expect("app.component.ts metadata");
    assert_eq!(meta.diagnostics.len(), 0);
    assert_eq!(
        meta.classes[0].component.as_ref().unwrap().selector,
        Some("app-custom".to_string())
    );
}

#[test]
fn test_cross_file_selector_in_non_optimized_mode() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.component.ts", "constants.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/constants.ts".to_string(),
        r#"export const SELECTOR = 'app-custom';"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';
            import { SELECTOR } from './constants';

            @Component({
                selector: SELECTOR,
                template: '<div></div>',
            })
            export class CustomComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze().unwrap();
    let mut all_files = Vec::new();
    while let Ok(Some(chunk)) = futures::executor::block_on(iterator.next()) {
        all_files.extend(chunk.files);
    }

    let app_meta = all_files
        .iter()
        .find(|f| f.file_path.contains("app.component.ts"))
        .expect("app.component.ts in chunk");

    // Like ngtsc's local compilation, imported constants are evaluated.
    assert_eq!(app_meta.diagnostics.len(), 0);
    assert_eq!(
        app_meta.classes[0].component.as_ref().unwrap().selector,
        Some("app-custom".to_string())
    );
}

#[test]
fn test_unresolvable_selector_in_non_optimized_mode() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';
            import { SELECTOR } from 'external-lib';

            @Component({
                selector: SELECTOR,
                template: '<div></div>',
            })
            export class CustomComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze().unwrap();
    let mut all_files = Vec::new();
    while let Ok(Some(chunk)) = futures::executor::block_on(iterator.next()) {
        all_files.extend(chunk.files);
    }

    let app_meta = all_files
        .iter()
        .find(|f| f.file_path.contains("app.component.ts"))
        .expect("app.component.ts in chunk");

    assert_eq!(app_meta.diagnostics.len(), 1);
    assert_eq!(app_meta.diagnostics[0].code, 11001);
}

/// A component whose `styles` use template-literal arithmetic, an imported constant, an
/// imported spread and an array-destructured binding.
fn styles_evaluation_files() -> HashMap<String, String> {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["test.component.ts", "styles.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/styles.ts".to_string(),
        r#"
            export const BORDER = 2;
            export const SHARED_STYLES = ['.a { margin: 0; }', `.b { gap: ${BORDER * 4}px; }`];
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/test.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';
            import { BORDER, SHARED_STYLES } from './styles';

            const HEIGHT = 1000;
            const SIZE = 100;
            const [FIRST_STYLE] = ['.c { color: red; }', '.d {}'];

            @Component({
                selector: 'test-cmp',
                template: '<div class="box"></div>',
                styles: [
                    `:host { height: ${HEIGHT}px; border: ${BORDER}px solid black; }`,
                    `.box { top: ${HEIGHT / 2 - SIZE / 2}px; width: ${SIZE % 30 + SIZE * 2}px; }`,
                    ...SHARED_STYLES,
                    FIRST_STYLE,
                ],
            })
            export class TestComponent {}
        "#
        .to_string(),
    );
    virtual_files
}

fn expected_evaluated_styles() -> Option<Vec<String>> {
    Some(
        [
            ":host { height: 1000px; border: 2px solid black; }",
            ".box { top: 450px; width: 210px; }",
            ".a { margin: 0; }",
            ".b { gap: 8px; }",
            ".c { color: red; }",
        ]
        .map(str::to_string)
        .to_vec(),
    )
}

#[test]
fn test_styles_fold_arithmetic_and_imported_constants_in_optimized_mode() {
    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(styles_evaluation_files()),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let meta = analyzer
        .get_metadata_for_file("/project/test.component.ts".to_string())
        .expect("test.component.ts metadata");
    assert_eq!(meta.diagnostics.len(), 0);
    assert_eq!(
        meta.classes[0].component.as_ref().unwrap().styles,
        expected_evaluated_styles()
    );
}

#[test]
fn test_styles_fold_arithmetic_and_imported_constants_in_non_optimized_mode() {
    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(styles_evaluation_files()),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze().unwrap();
    let mut all_files = Vec::new();
    while let Ok(Some(chunk)) = futures::executor::block_on(iterator.next()) {
        all_files.extend(chunk.files);
    }
    let test_meta = all_files
        .iter()
        .find(|f| f.file_path.contains("test.component.ts"))
        .expect("test.component.ts in chunk");

    // Local compilation still resolves constants imported from the compilation unit.
    assert_eq!(test_meta.diagnostics.len(), 0);
    assert_eq!(
        test_meta.classes[0].component.as_ref().unwrap().styles,
        expected_evaluated_styles()
    );
}

/// A `styles` value that does not fully evaluate is `NG1010` on the `styles` expression.
#[test]
fn test_unresolvable_styles_diagnostic_ng1010() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["a.component.ts", "b.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/a.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'cmp-a',
                template: '<div></div>',
                styles: ['.a {}', `.b { top: ${Math.random()}px; }`],
            })
            export class ComponentA {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/b.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'cmp-b',
                template: '<div></div>',
                styles: 42 as any,
            })
            export class ComponentB {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files.clone()),
        ..Default::default()
    };
    let analyzer = Analyzer::new(options).unwrap();

    let cases = [
        (
            "/project/a.component.ts",
            "Failed to resolve styles at position 1 to a string",
            "['.a {}', `.b { top: ${Math.random()}px; }`]",
        ),
        (
            "/project/b.component.ts",
            "Failed to resolve @Component.styles to a string or an array of strings",
            "42 as any",
        ),
    ];
    for (path, message, node_text) in cases {
        let meta = analyzer
            .get_metadata_for_file(path.to_string())
            .unwrap_or_else(|| panic!("{path} metadata"));
        assert_eq!(meta.diagnostics.len(), 1, "{path}");
        let diag = &meta.diagnostics[0];
        assert_eq!(diag.code, 1010);
        assert_eq!(diag.category, 1);
        assert_eq!(diag.message_text, message);
        // ASCII sources, so UTF-16 offsets equal byte offsets.
        let span = diag.span.as_ref().expect("diagnostic span");
        let source = &virtual_files[path];
        assert_eq!(&source[span.start as usize..span.end as usize], node_text);
        assert_eq!(meta.classes[0].component.as_ref().unwrap().styles, None);
    }
}

#[test]
fn test_cross_file_invalid_selector_in_optimized_mode() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.component.ts", "constants.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/constants.ts".to_string(),
        r#"export const SELECTOR = 12345;"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';
            import { SELECTOR } from './constants';

            @Component({
                selector: SELECTOR,
                template: '<div></div>',
            })
            export class BadCustomComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let res = analyzer.get_metadata_for_file("/project/app.component.ts".to_string());
    let meta = res.expect("app.component.ts metadata");
    assert_eq!(meta.diagnostics.len(), 1);
    assert_eq!(meta.diagnostics[0].code, 1010);
    assert_eq!(
        meta.diagnostics[0].message_text,
        "selector must be a string"
    );
}

#[test]
fn test_cross_file_empty_directive_selector_in_optimized_mode() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["test.directive.ts", "constants.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/constants.ts".to_string(),
        r#"export const EMPTY_SEL = '';"#.to_string(),
    );
    virtual_files.insert(
        "/project/test.directive.ts".to_string(),
        r#"
            import { Directive } from '@angular/core';
            import { EMPTY_SEL } from './constants';

            @Directive({
                selector: EMPTY_SEL,
            })
            export class EmptyConstDirective {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let res = analyzer.get_metadata_for_file("/project/test.directive.ts".to_string());
    let meta = res.expect("test.directive.ts metadata");
    assert_eq!(meta.diagnostics.len(), 1);
    assert_eq!(meta.diagnostics[0].code, 2004);
    assert!(meta.diagnostics[0]
        .message_text
        .contains("Directive EmptyConstDirective has no selector, please add it!"));
}

#[test]
fn test_shadow_dom_selector_diagnostics_ng2009() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["no-hyphen.component.ts", "upper-case.component.ts", "attr-selector.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/node_modules/@angular/core/package.json".to_string(),
        r#"{"name": "@angular/core", "types": "./index.d.ts"}"#.to_string(),
    );
    virtual_files.insert(
        "/project/node_modules/@angular/core/index.d.ts".to_string(),
        r#"
            export declare enum ViewEncapsulation { Emulated = 0, None = 2, ShadowDom = 3 }
            export declare const Component: any;
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/no-hyphen.component.ts".to_string(),
        r#"
            import { Component, ViewEncapsulation } from '@angular/core';

            @Component({
                selector: 'widget',
                template: '<div></div>',
                encapsulation: ViewEncapsulation.ShadowDom,
            })
            export class NoHyphenComponent {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/upper-case.component.ts".to_string(),
        r#"
            import { Component, ViewEncapsulation } from '@angular/core';

            @Component({
                selector: 'appWidget',
                template: '<div></div>',
                encapsulation: ViewEncapsulation.ShadowDom,
            })
            export class UpperCaseComponent {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/attr-selector.component.ts".to_string(),
        r#"
            import { Component, ViewEncapsulation } from '@angular/core';

            @Component({
                selector: 'widget[foo]',
                template: '<div></div>',
                encapsulation: ViewEncapsulation.ShadowDom,
            })
            export class AttrSelectorComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();

    let meta = analyzer
        .get_metadata_for_file("/project/no-hyphen.component.ts".to_string())
        .expect("no-hyphen metadata");
    assert_eq!(meta.diagnostics.len(), 1);
    assert_eq!(meta.diagnostics[0].code, 2009);
    assert_eq!(
        meta.diagnostics[0].message_text,
        "Selector of a component that uses ViewEncapsulation.ShadowDom must contain a hyphen."
    );

    let meta = analyzer
        .get_metadata_for_file("/project/upper-case.component.ts".to_string())
        .expect("upper-case metadata");
    assert_eq!(meta.diagnostics.len(), 1);
    assert_eq!(meta.diagnostics[0].code, 2009);
    assert_eq!(
        meta.diagnostics[0].message_text,
        "Selector of a ShadowDom-encapsulated component must all be in lower case."
    );

    // Attribute selectors are deliberately exempt, matching the reference's escape hatch.
    let meta = analyzer
        .get_metadata_for_file("/project/attr-selector.component.ts".to_string())
        .expect("attr-selector metadata");
    assert_eq!(meta.diagnostics.len(), 0);
}

#[test]
fn test_pipe_field_diagnostics_ng1010() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["bad.pipe.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/bad.pipe.ts".to_string(),
        r#"
            import { Pipe } from '@angular/core';

            declare function pipeName(): string;
            declare function isPure(): boolean;

            @Pipe({
                name: pipeName(),
                pure: isPure(),
            })
            export class BadPipe {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let meta = analyzer
        .get_metadata_for_file("/project/bad.pipe.ts".to_string())
        .expect("bad.pipe.ts metadata");
    let messages: Vec<_> = meta
        .diagnostics
        .iter()
        .map(|d| {
            assert_eq!(d.code, 1010);
            d.message_text.as_str()
        })
        .collect();
    assert_eq!(
        messages,
        vec![
            "@Pipe.name must be a string",
            "@Pipe.pure must be a boolean"
        ]
    );
}

#[test]
fn test_empty_pipe_name_is_not_missing() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["empty.pipe.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/empty.pipe.ts".to_string(),
        r#"
            import { Pipe } from '@angular/core';

            @Pipe({
                name: '',
            })
            export class EmptyNamePipe {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let meta = analyzer
        .get_metadata_for_file("/project/empty.pipe.ts".to_string())
        .expect("empty.pipe.ts metadata");
    // ngtsc's pipe handler accepts an empty string as a name — NG2002 is only for a
    // missing `name` property.
    assert_eq!(meta.diagnostics.len(), 0);
}

#[test]
fn test_dynamic_standalone_flag_diagnostic_ng1010() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["bad.directive.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/bad.directive.ts".to_string(),
        r#"
            import { Directive } from '@angular/core';

            declare function isStandalone(): boolean;

            @Directive({
                selector: '[appBad]',
                standalone: isStandalone(),
            })
            export class BadDirective {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let meta = analyzer
        .get_metadata_for_file("/project/bad.directive.ts".to_string())
        .expect("bad.directive.ts metadata");
    assert_eq!(meta.diagnostics.len(), 1);
    assert_eq!(meta.diagnostics[0].code, 1010);
    assert_eq!(
        meta.diagnostics[0].message_text,
        "standalone flag must be a boolean"
    );
}

#[test]
fn test_dynamic_host_listener_args_diagnostic_ng1010() {
    // `isStringArrayOrDie` rejects `@HostListener` arguments that do not statically resolve to a
    // string array with `NG1010`:
    // https://github.com/angular/angular/blob/5b525f9/packages/compiler-cli/src/ngtsc/annotations/directive/src/shared.ts#L743-L754
    // https://github.com/angular/angular/blob/5b525f9/packages/compiler-cli/src/ngtsc/annotations/directive/src/shared.ts#L1092-L1107
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["bad.directive.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/bad.directive.ts".to_string(),
        r#"
            import { Directive, HostListener } from '@angular/core';

            declare function getArg(): string;

            @Directive({
                selector: '[appBad]',
            })
            export class BadDirective {
                @HostListener('click', [getArg()])
                onClick(arg: any) {}
            }
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let meta = analyzer
        .get_metadata_for_file("/project/bad.directive.ts".to_string())
        .expect("bad.directive.ts metadata");
    assert_eq!(meta.diagnostics.len(), 1);
    assert_eq!(meta.diagnostics[0].code, 1010);
    assert_eq!(
        meta.diagnostics[0].message_text,
        "Failed to resolve @HostListener.args at position 0 to a string"
    );
}

#[test]
fn test_host_decorator_delimiter_diagnostics_ng5001() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.directive.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.directive.ts".to_string(),
        r#"
            import { Directive, HostBinding, HostListener } from '@angular/core';

            const BRACKETED = '[class.from-const]';

            @Directive({ selector: '[appTest]' })
            export class TestDirective {
                @HostBinding('[class.active]') isActive = true;
                @HostBinding('[]') emptyBinding = true;
                @HostBinding(BRACKETED) fromConst = true;
                @HostBinding() '[class.member-no-arg]' = true;
                @HostListener('(click)') onClick() {}
                @HostListener('()') onEmpty() {}
                @HostListener('(click)', 123 as any) onBadArgs() {}
                @HostListener() '(keydown)'() {}
            }
        "#
        .to_string(),
    );

    for optimize in [false, true] {
        let options = AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(optimize),
            virtual_files: Some(virtual_files.clone()),
            ..Default::default()
        };

        let analyzer = Analyzer::new(options).unwrap();
        let meta = analyzer
            .get_metadata_for_file("/project/app.directive.ts".to_string())
            .expect("app.directive.ts metadata");
        let messages: Vec<(u32, &str)> = meta
            .diagnostics
            .iter()
            .map(|d| (d.code, d.message_text.as_str()))
            .collect();
        assert_eq!(
            messages,
            vec![
                (
                    5001,
                    "@HostBinding property name '[class.active]' cannot be wrapped in square brackets. Use 'class.active' instead."
                ),
                (
                    5001,
                    "@HostBinding property name '[]' cannot be wrapped in square brackets."
                ),
                (
                    5001,
                    "@HostBinding property name '[class.from-const]' cannot be wrapped in square brackets. Use 'class.from-const' instead."
                ),
                (
                    5001,
                    "@HostListener event name '(click)' cannot be wrapped in parentheses. Use 'click' instead."
                ),
                (
                    5001,
                    "@HostListener event name '()' cannot be wrapped in parentheses."
                ),
                (
                    5001,
                    "@HostListener event name '(click)' cannot be wrapped in parentheses. Use 'click' instead."
                ),
            ]
        );
    }
}

#[test]
fn test_non_array_host_listener_args_diagnostic_ng1010() {
    // `@HostListener` rejects a second argument that is not a string array with `NG1010`:
    // https://github.com/angular/angular/blob/5b525f9/packages/compiler-cli/src/ngtsc/annotations/directive/src/shared.ts#L743-L754
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["bad.directive.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/bad.directive.ts".to_string(),
        r#"
            import { Directive, HostListener } from '@angular/core';

            @Directive({
                selector: '[appBad]',
            })
            export class BadDirective {
                @HostListener('click', 'notAnArray' as any)
                onClick() {}
            }
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let meta = analyzer
        .get_metadata_for_file("/project/bad.directive.ts".to_string())
        .expect("bad.directive.ts metadata");
    assert_eq!(meta.diagnostics.len(), 1);
    assert_eq!(meta.diagnostics[0].code, 1010);
    assert_eq!(
        meta.diagnostics[0].message_text,
        "@HostListener's second argument must be a string array"
    );
}

#[test]
fn test_missing_template_diagnostic_ng2001() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'app-root',
            })
            export class AppComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let res = analyzer.get_metadata_for_file("/project/app.component.ts".to_string());
    let meta = res.expect("app.component.ts metadata");
    assert_eq!(meta.diagnostics.len(), 1);
    let diag = &meta.diagnostics[0];
    assert_eq!(diag.code, 2001);
    assert_eq!(diag.category, 1);
    assert_eq!(
        diag.message_text,
        "@Component is missing a template. Add either a `template` or `templateUrl`"
    );
}

#[test]
fn test_dynamic_template_diagnostic_ng1010() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'app-root',
                template: '<div>' + Math.random() + '</div>',
            })
            export class AppComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let res = analyzer.get_metadata_for_file("/project/app.component.ts".to_string());
    let meta = res.expect("app.component.ts metadata");
    assert_eq!(meta.diagnostics.len(), 1);
    let diag = &meta.diagnostics[0];
    assert_eq!(diag.code, 1010);
    assert_eq!(diag.category, 1);
    assert_eq!(diag.message_text, "template must be a string");
}

#[test]
fn test_dynamic_template_url_diagnostic_ng1010() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'app-root',
                templateUrl: './app-' + Math.random() + '.html',
            })
            export class AppComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let res = analyzer.get_metadata_for_file("/project/app.component.ts".to_string());
    let meta = res.expect("app.component.ts metadata");
    assert_eq!(meta.diagnostics.len(), 1);
    let diag = &meta.diagnostics[0];
    assert_eq!(diag.code, 1010);
    assert_eq!(diag.category, 1);
    assert_eq!(diag.message_text, "templateUrl must be a string");
}

#[test]
fn test_template_url_takes_precedence_over_dynamic_template() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'app-root',
                templateUrl: './app.component.html',
                template: '<div>' + Math.random() + '</div>',
            })
            export class AppComponent {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.component.html".to_string(),
        "<span>ok</span>".to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let res = analyzer.get_metadata_for_file("/project/app.component.ts".to_string());
    let meta = res.expect("app.component.ts metadata");
    // ngtsc's parseTemplateDeclaration never inspects `template` when `templateUrl` is
    // present, so the dynamic inline template is not an error here.
    assert_eq!(meta.diagnostics.len(), 0);
}

/// The two-compilation-unit fixture from the bug report: the URL constant is only visible as a
/// `.d.ts` initializer, the component lives in another directory, and the template sits next to
/// the component. ngtsc evaluates `templateUrl` through the partial evaluator and resolves the
/// result relative to the component file, so the preprocessor must too.
fn imported_template_url_project(template_url_initializer: &str) -> HashMap<String, String> {
    [
        (
            "/project/tsconfig.json",
            r#"{"files": ["app/header.component.ts"]}"#.to_string(),
        ),
        (
            "/project/lib/paths.d.ts",
            format!(
                "export declare const HEADER_TEMPLATE_URL = {template_url_initializer};\n\
                 export declare const HEADER_STYLE_URLS: [\"./header.css\"];\n"
            ),
        ),
        (
            "/project/app/header.component.ts",
            r#"
            import { Component } from '@angular/core';
            import { HEADER_TEMPLATE_URL, HEADER_STYLE_URLS } from '../lib/paths';

            @Component({
                selector: 'app-header',
                templateUrl: HEADER_TEMPLATE_URL,
                styleUrls: HEADER_STYLE_URLS,
            })
            export class HeaderComponent {}
        "#
            .to_string(),
        ),
        (
            "/project/app/header_templates/default_header.html",
            "<header>default</header>".to_string(),
        ),
        (
            "/project/app/header.css",
            "header { color: red; }".to_string(),
        ),
    ]
    .into_iter()
    .map(|(path, content)| (path.to_string(), content))
    .collect()
}

#[test]
fn test_template_url_from_imported_dts_constant_resolves() {
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(imported_template_url_project(
            r#""./header_templates/default_header.html""#,
        )),
        ..Default::default()
    })
    .unwrap();
    let meta = analyzer
        .get_metadata_for_file("/project/app/header.component.ts".to_string())
        .expect("header.component.ts metadata");
    assert_eq!(meta.diagnostics, vec![], "{:?}", meta.diagnostics);

    let component = meta.classes[0].component.as_ref().unwrap();
    let template_url = component
        .template_url
        .as_ref()
        .expect("templateUrl resolved");
    assert_eq!(template_url.url, "./header_templates/default_header.html");
    // Relative to the component's own file, not to `lib/paths.d.ts`.
    assert_eq!(
        template_url.resolved_path,
        "/project/app/header_templates/default_header.html"
    );
    // An imported identifier is not a string literal, so there is no literal span to map
    // template diagnostics onto.
    assert!(template_url.string_literal_span.is_none());
    assert_eq!(
        component.template.as_deref(),
        Some("<header>default</header>")
    );
    assert!(!component.template_dynamic);
    assert_eq!(
        component.styles_from_urls.as_deref(),
        Some(&["header { color: red; }".to_string()][..])
    );

    // The template was only discovered in Stage 2, but an edit to it must still invalidate the
    // component, so it is registered like a Stage-1 template.
    let usages = analyzer
        .get_ts_file_for_template("/project/app/header_templates/default_header.html".to_string())
        .expect("template registered");
    assert_eq!(
        usages
            .iter()
            .map(|usage| usage.ts_file_path.as_str())
            .collect::<Vec<_>>(),
        vec!["/project/app/header.component.ts"]
    );
}

#[test]
fn test_template_url_from_imported_non_string_constant_ng1010() {
    let files = imported_template_url_project("42");
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(files.clone()),
        ..Default::default()
    })
    .unwrap();
    let meta = analyzer
        .get_metadata_for_file("/project/app/header.component.ts".to_string())
        .expect("header.component.ts metadata");
    assert_eq!(meta.diagnostics.len(), 1, "{:?}", meta.diagnostics);
    let diag = &meta.diagnostics[0];
    assert_eq!(diag.code, 1010);
    assert_eq!(diag.category, 1);
    assert_eq!(diag.message_text, "templateUrl must be a string");
    // Reported on the `templateUrl` value expression, as before.
    let source = &files["/project/app/header.component.ts"];
    let span = diag.span.as_ref().expect("diagnostic span");
    assert_eq!(
        &source[span.start as usize..span.end as usize],
        "HEADER_TEMPLATE_URL"
    );
    let component = meta.classes[0].component.as_ref().unwrap();
    assert!(component.template_url.is_none());
}

#[test]
fn test_template_url_from_same_file_constant_resolves() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            const DIR = './templates';
            const TEMPLATE_URL = `${DIR}/app.component.html`;

            @Component({
                selector: 'app-root',
                templateUrl: TEMPLATE_URL,
            })
            export class AppComponent {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/templates/app.component.html".to_string(),
        "<span>ok</span>".to_string(),
    );

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();
    let meta = analyzer
        .get_metadata_for_file("/project/app.component.ts".to_string())
        .expect("app.component.ts metadata");
    assert_eq!(meta.diagnostics, vec![], "{:?}", meta.diagnostics);
    let component = meta.classes[0].component.as_ref().unwrap();
    let template_url = component
        .template_url
        .as_ref()
        .expect("templateUrl resolved");
    assert_eq!(template_url.url, "./templates/app.component.html");
    assert_eq!(
        template_url.resolved_path,
        "/project/templates/app.component.html"
    );
    assert_eq!(component.template.as_deref(), Some("<span>ok</span>"));
}

#[test]
fn test_foreign_imports_shape_diagnostics_ng1010() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            declare const bad: unknown;
            declare function two(a: unknown, b: unknown): unknown;
            declare const obj: { member(c: unknown): unknown };
            declare function fn(x: unknown): unknown;
            declare function ok(x: unknown): unknown;
            declare const A: unknown, B: unknown, C: unknown;
            declare const x: { y: unknown };
            declare class Kept {}

            @Component({
                selector: 'app-root',
                template: '<div></div>',
                foreignImports: [bad, two(A, B), obj.member(C), fn(x.y), ok(Kept)],
            })
            export class AppComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let res = analyzer.get_metadata_for_file("/project/app.component.ts".to_string());
    let meta = res.expect("app.component.ts metadata");

    let messages: Vec<_> = meta
        .diagnostics
        .iter()
        .map(|d| {
            assert_eq!(d.code, 1010);
            assert_eq!(d.category, 1);
            d.message_text.as_str()
        })
        .collect();
    assert_eq!(
        messages,
        vec![
            "Each foreign import must be a call expression, e.g. 'myImport(MyComponent)'.",
            "Foreign import calls must receive exactly one argument, e.g. 'myImport(MyComponent)'.",
            "The foreign import function must be a simple identifier, e.g. 'myImport(MyComponent)'.",
            "The component reference passed to the foreign import must be a simple identifier, e.g. 'myImport(MyComponent)'.",
        ]
    );

    // The well-formed trailing entry is still extracted, and the malformed entries poison the
    // component so follow-on template type-checking errors are suppressed (matching ngtsc).
    let component = meta.classes[0].component.as_ref().unwrap();
    assert!(component.is_poisoned);
    let foreign = component.foreign_imports.as_ref().unwrap();
    assert_eq!(foreign.len(), 1);
    assert_eq!(foreign[0].name, "Kept");
}

#[test]
fn test_foreign_imports_non_array_diagnostic_ng1010() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            declare const SHARED_IMPORTS: unknown;

            @Component({
                selector: 'app-root',
                template: '<div></div>',
                foreignImports: SHARED_IMPORTS,
            })
            export class AppComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let res = analyzer.get_metadata_for_file("/project/app.component.ts".to_string());
    let meta = res.expect("app.component.ts metadata");
    assert_eq!(meta.diagnostics.len(), 1);
    let diag = &meta.diagnostics[0];
    assert_eq!(diag.code, 1010);
    assert_eq!(diag.category, 1);
    assert_eq!(
        diag.message_text,
        "'foreignImports' must be an array of foreign imports, e.g. 'foreignImports: [myImport(MyComponent)]'."
    );
    assert!(meta.classes[0].component.as_ref().unwrap().is_poisoned);
}

#[test]
fn test_malformed_foreign_imports_poison_respects_use_poisoned_data() {
    let source = r#"
        import { CUSTOM_ELEMENTS_SCHEMA, Component, Directive } from '@angular/core';

        declare const bad: unknown;
        declare function ok(x: unknown): unknown;
        declare class Kept {}

        @Directive({ selector: '[validDir]' })
        export class ValidDir {}

        @Directive({ selector: '[deferredDir]' })
        export class DeferredDir {}

        @Component({
            selector: 'app-cmp',
            imports: [ValidDir],
            deferredImports: { main: [DeferredDir] },
            schemas: [CUSTOM_ELEMENTS_SCHEMA],
            foreignImports: [bad, ok(Kept)],
            template: '',
        })
        export class AppCmp {}
    "#;
    let names = |decls: &[crate::DeclarationMetadata]| {
        decls.iter().map(|d| d.name.clone()).collect::<Vec<_>>()
    };

    let without = analyze_foreign_imports_app(source, false);
    assert_eq!(
        without
            .diagnostics
            .iter()
            .map(|d| d.code)
            .collect::<Vec<_>>(),
        vec![crate::types::ErrorCode::VALUE_HAS_WRONG_TYPE.code()]
    );
    let cmp = app_cmp(&without);
    assert!(cmp.is_poisoned);
    assert!(cmp.resolved_declarations.as_ref().unwrap().is_empty());
    assert!(cmp.resolved_import_entries.is_none());
    assert!(cmp.resolved_deferred_declarations.is_none());
    assert!(cmp.resolved_deferred_declarations_by_block.is_none());
    assert!(cmp.schemas.is_none());
    // Well-formed entries are kept for template feature analysis.
    assert_eq!(cmp.foreign_imports.as_ref().unwrap()[0].name, "Kept");

    let with = analyze_foreign_imports_app(source, true);
    let cmp = app_cmp(&with);
    assert!(cmp.is_poisoned);
    assert_eq!(
        names(cmp.resolved_declarations.as_ref().unwrap()),
        vec!["ValidDir", "DeferredDir"]
    );
    assert_eq!(
        cmp.resolved_import_entries.as_ref().unwrap()[0].name,
        "ValidDir"
    );
    assert_eq!(
        names(cmp.resolved_deferred_declarations.as_ref().unwrap()),
        vec!["DeferredDir"]
    );
    assert!(cmp
        .resolved_deferred_declarations_by_block
        .as_ref()
        .unwrap()
        .contains_key("main"));
    assert_eq!(
        cmp.schemas.as_deref(),
        Some(&["CUSTOM_ELEMENTS_SCHEMA".to_string()][..])
    );
}

#[test]
fn test_malformed_foreign_imports_still_report_import_diagnostics() {
    // Invalid `imports` (NG2012) are reported alongside NG1010.
    let invalid_imports = analyze_foreign_imports_app(
        r#"
        import { Component } from '@angular/core';

        declare const bad: unknown;
        class NotADirective {}

        @Component({
            selector: 'app-cmp',
            imports: [NotADirective],
            foreignImports: [bad],
            template: '',
        })
        export class AppCmp {}
    "#,
        false,
    );
    let mut codes: Vec<_> = invalid_imports.diagnostics.iter().map(|d| d.code).collect();
    codes.sort();
    assert_eq!(
        codes,
        vec![
            crate::types::ErrorCode::VALUE_HAS_WRONG_TYPE.code(),
            crate::types::ErrorCode::COMPONENT_UNKNOWN_IMPORT.code(),
        ]
    );

    // Invalid `deferredImports` (NG2022) are reported alongside NG1010 too. Scope optimization
    // validates them after valid `imports`, so this fails if poisoning happens before it.
    let invalid_deferred_imports = analyze_foreign_imports_app(
        r#"
        import { Component, Directive } from '@angular/core';

        declare const bad: unknown;
        class NotADirective {}

        @Directive({ selector: '[validDir]' })
        export class ValidDir {}

        @Component({
            selector: 'app-cmp',
            imports: [ValidDir],
            deferredImports: [NotADirective],
            foreignImports: [bad],
            template: '',
        })
        export class AppCmp {}
    "#,
        false,
    );
    let mut codes: Vec<_> = invalid_deferred_imports
        .diagnostics
        .iter()
        .map(|d| d.code)
        .collect();
    codes.sort();
    assert_eq!(
        codes,
        vec![
            crate::types::ErrorCode::VALUE_HAS_WRONG_TYPE.code(),
            crate::types::ErrorCode::COMPONENT_UNKNOWN_DEFERRED_IMPORT.code(),
        ]
    );
}

fn app_cmp(meta: &AnalysisResult) -> &crate::types::metadata::ComponentMetadata {
    meta.classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("AppCmp"))
        .and_then(|c| c.component.as_ref())
        .unwrap()
}

fn analyze_foreign_imports_app(source: &str, use_poisoned_data: bool) -> AnalysisResult {
    let mut virtual_files = HashMap::new();
    virtual_files.insert("/project/app.ts".to_string(), source.to_string());
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        use_poisoned_data: Some(use_poisoned_data),
        ..Default::default()
    })
    .unwrap();
    analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .expect("app.ts metadata")
}

#[test]
fn test_imports_on_non_standalone_component_ng2010() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'app-other',
                template: '<span></span>',
            })
            export class OtherComponent {}

            @Component({
                selector: 'app-root',
                template: '<div></div>',
                standalone: false,
                imports: [OtherComponent],
            })
            export class AppComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let res = analyzer.get_metadata_for_file("/project/app.component.ts".to_string());
    let meta = res.expect("app.component.ts metadata");
    assert_eq!(meta.diagnostics.len(), 1);
    let diag = &meta.diagnostics[0];
    assert_eq!(diag.code, 2010);
    assert_eq!(diag.category, 1);
    assert_eq!(
        diag.message_text,
        "'imports' is only valid on a component that is standalone."
    );
}

#[test]
fn test_foreign_imports_on_non_standalone_component_ng2010() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            declare const bad: unknown;

            @Component({
                selector: 'app-root',
                template: '<div></div>',
                standalone: false,
                foreignImports: [bad],
            })
            export class AppComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let res = analyzer.get_metadata_for_file("/project/app.component.ts".to_string());
    let meta = res.expect("app.component.ts metadata");
    // ngtsc reports only the standalone violation and poisons the component, so the
    // malformed-entry NG1010s do not fire alongside it.
    assert_eq!(meta.diagnostics.len(), 1);
    let diag = &meta.diagnostics[0];
    assert_eq!(diag.code, 2010);
    assert_eq!(diag.category, 1);
    assert_eq!(
        diag.message_text,
        "'foreignImports' is only valid on a component that is standalone."
    );
}

/// Two NgModules that both declare the same component, directive and pipe. ngc rejects this with
/// NG6007 on each declared class.
fn duplicate_declaration_project() -> HashMap<String, String> {
    let module = |name: &str| {
        format!(
            r#"import {{NgModule}} from '@angular/core';
import {{C}} from './c.component';
import {{D}} from './d.directive';
import {{P}} from './p.pipe';
@NgModule({{declarations: [C, D, P]}})
export class {name} {{}}
"#
        )
    };
    [
        (
            "/project/tsconfig.json",
            r#"{"files": ["m1.module.ts", "m2.module.ts", "c.component.ts", "d.directive.ts", "p.pipe.ts"]}"#
                .to_string(),
        ),
        ("/project/m1.module.ts", module("M1Module")),
        ("/project/m2.module.ts", module("M2Module")),
        (
            "/project/c.component.ts",
            "import {Component} from '@angular/core';\n\
             @Component({selector: 'c', template: '<div d></div>', standalone: false})\n\
             export class C {}\n"
                .to_string(),
        ),
        (
            "/project/d.directive.ts",
            "import {Directive} from '@angular/core';\n\
             @Directive({selector: '[d]', standalone: false})\n\
             export class D {}\n"
                .to_string(),
        ),
        (
            "/project/p.pipe.ts",
            "import {Pipe} from '@angular/core';\n\
             @Pipe({name: 'p', standalone: false})\n\
             export class P {}\n"
                .to_string(),
        ),
    ]
    .into_iter()
    .map(|(path, content)| (path.to_string(), content))
    .collect()
}

/// A class declared by two NgModules has no declaring module and no compilation scope, and is
/// reported as NG6007 on its name — ngtsc's `LocalModuleScopeRegistry` moves it from
/// `declarationToModule` to `duplicateDeclarations`, so `getScopeForComponent` returns null and
/// `getDirectiveDiagnostics` / the pipe handler's `resolve` report `makeDuplicateDeclarationError`.
/// The declaring modules themselves get no diagnostic.
#[test]
fn test_duplicate_ngmodule_declaration_ng6007() {
    let files = duplicate_declaration_project();
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(files.clone()),
        ..Default::default()
    })
    .unwrap();

    for (file, class_name, kind) in [
        ("/project/c.component.ts", "C", "Component"),
        ("/project/d.directive.ts", "D", "Directive"),
        ("/project/p.pipe.ts", "P", "Pipe"),
    ] {
        let meta = analyzer
            .get_metadata_for_file(file.to_string())
            .expect("declaration metadata");
        let class = meta
            .classes
            .iter()
            .find(|c| c.class_name.as_deref() == Some(class_name))
            .expect("declared class");
        let declaring_ng_module = class
            .component
            .as_ref()
            .and_then(|c| c.declaring_ng_module.as_ref())
            .or_else(|| {
                class
                    .directive
                    .as_ref()
                    .and_then(|d| d.declaring_ng_module.as_ref())
            })
            .or_else(|| {
                class
                    .pipe
                    .as_ref()
                    .and_then(|p| p.declaring_ng_module.as_ref())
            });
        assert!(
            declaring_ng_module.is_none(),
            "{class_name} is declared twice and must have no declaring NgModule, got {:?}",
            declaring_ng_module.map(|m| &m.file_path)
        );

        assert_eq!(meta.diagnostics.len(), 1, "{:?}", meta.diagnostics);
        let diag = &meta.diagnostics[0];
        assert_eq!(diag.code, 6007);
        assert_eq!(diag.category, 1);
        assert_eq!(
            diag.message_text,
            format!("The {kind} '{class_name}' is declared by more than one NgModule.")
        );
        let name_start = files[file]
            .find(&format!("class {class_name} "))
            .expect("class declaration")
            + "class ".len();
        let span = diag.span.as_ref().expect("diagnostic span");
        assert_eq!(
            (span.start as usize, span.end as usize),
            (name_start, name_start + class_name.len()),
            "NG6007 is reported on the class name"
        );
    }

    // No scope: the component compiles with no template dependencies, as with a null
    // `getScopeForComponent`.
    let c = analyzer
        .get_metadata_for_file("/project/c.component.ts".to_string())
        .unwrap();
    let component = c.classes[0].component.as_ref().unwrap();
    assert_eq!(
        component
            .resolved_declarations
            .as_ref()
            .map(|decls| decls.len()),
        Some(0),
        "a duplicate declaration has no compilation scope"
    );

    for module in ["/project/m1.module.ts", "/project/m2.module.ts"] {
        let meta = analyzer.get_metadata_for_file(module.to_string()).unwrap();
        assert!(
            meta.diagnostics.is_empty(),
            "{module}: {:?}",
            meta.diagnostics
        );
    }
}

/// Which module owned a duplicate declaration used to be whichever the component mapping visited
/// last, and that order came from a `HashSet` of tsconfig files: it changed between runs, and
/// with it the component's scope and the optimized chunk partition. Every run must now agree —
/// no owner, and each duplicate declaration streamed in its own chunk rather than grouped with
/// whichever module happened to complete first.
#[test]
fn test_duplicate_ngmodule_declaration_is_deterministic() {
    let run = || {
        let analyzer = Analyzer::new(AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(true),
            virtual_files: Some(duplicate_declaration_project()),
            ..Default::default()
        })
        .unwrap();
        let iterator = analyzer.analyze_optimized().unwrap();
        let mut chunks: Vec<Vec<String>> = Vec::new();
        let mut owners: Vec<(String, Option<String>)> = Vec::new();
        while let Some(chunk) = futures::executor::block_on(iterator.next()).unwrap() {
            let mut paths: Vec<String> = chunk.files.iter().map(|f| f.file_path.clone()).collect();
            paths.sort();
            chunks.push(paths);
            for class in chunk.files.iter().flat_map(|f| f.classes.iter()) {
                let owner = class
                    .component
                    .as_ref()
                    .and_then(|c| c.declaring_ng_module.as_ref())
                    .or_else(|| {
                        class
                            .directive
                            .as_ref()
                            .and_then(|d| d.declaring_ng_module.as_ref())
                    })
                    .or_else(|| {
                        class
                            .pipe
                            .as_ref()
                            .and_then(|p| p.declaring_ng_module.as_ref())
                    })
                    .map(|m| m.file_path.clone());
                owners.push((class.class_name.clone().unwrap_or_default(), owner));
            }
        }
        chunks.sort();
        owners.sort();
        (chunks, owners)
    };

    let expected_chunks: Vec<Vec<String>> = [
        "/project/c.component.ts",
        "/project/d.directive.ts",
        "/project/m1.module.ts",
        "/project/m2.module.ts",
        "/project/p.pipe.ts",
    ]
    .iter()
    .map(|path| vec![path.to_string()])
    .collect();
    let expected_owners: Vec<(String, Option<String>)> = ["C", "D", "M1Module", "M2Module", "P"]
        .iter()
        .map(|name| (name.to_string(), None))
        .collect();

    for attempt in 0..8 {
        let (chunks, owners) = run();
        assert_eq!(
            owners, expected_owners,
            "run {attempt}: declaring NgModules"
        );
        assert_eq!(chunks, expected_chunks, "run {attempt}: chunk partition");
    }
}

#[test]
fn test_compilation_chunk_with_prefix_imports_and_cycles() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"compilerOptions": {"rootDirs": ["/project"], "paths": {"google3/*": ["*"]}}, "files": ["app.module.ts", "a.component.ts", "b.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/a.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'comp-a',
                template: '<comp-b></comp-b>',
                standalone: false,
            })
            export class CompA {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/b.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'comp-b',
                template: '<comp-a></comp-a>',
                standalone: false,
            })
            export class CompB {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.module.ts".to_string(),
        r#"
            import { NgModule } from '@angular/core';
            import { CompA } from 'google3/a.component';
            import { CompB } from 'google3/b.component';

            @NgModule({
                declarations: [CompA, CompB],
                exports: [CompA, CompB],
            })
            export class AppModule {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        workspace_name: Some("google3".to_string()),
        root_dirs: Some(vec!["/project".to_string()]),
        use_host_for_import_generation: Some(true),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze_optimized().unwrap();

    let mut chunks = Vec::new();
    while let Some(chunk) = futures::executor::block_on(iterator.next()).unwrap() {
        chunks.push(chunk);
    }

    assert_eq!(
        chunks.len(),
        1,
        "Expected all declared files to be in a single chunk"
    );
    assert_eq!(
        chunks[0].files.len(),
        3,
        "Chunk should contain AppModule, CompA, and CompB"
    );

    let file_paths: Vec<&str> = chunks[0]
        .files
        .iter()
        .map(|f| f.file_path.as_str())
        .collect();
    assert!(file_paths.contains(&"/project/app.module.ts"));
    assert!(file_paths.contains(&"/project/a.component.ts"));
    assert!(file_paths.contains(&"/project/b.component.ts"));
}

/// A component in one file using a directive declared in another, through an NgModule, so the
/// component's `resolvedDeclarations` has to import the directive. `tsconfig_extra` is spliced
/// into `angularCompilerOptions`.
fn cross_file_import_project(tsconfig_extra: &str) -> HashMap<String, String> {
    [
        (
            "/project/tsconfig.json",
            format!(
                r#"{{"compilerOptions": {{"rootDirs": ["/project"]}},
                    "angularCompilerOptions": {{"workspaceName": "google3"{tsconfig_extra}}},
                    "files": ["app.module.ts", "cmp.ts", "dir.ts"]}}"#
            ),
        ),
        (
            "/project/dir.ts",
            "import {Directive} from '@angular/core';\n\
             @Directive({selector: '[test]', standalone: false})\n\
             export class TestDir {}\n"
                .to_string(),
        ),
        (
            "/project/cmp.ts",
            "import {Component} from '@angular/core';\n\
             @Component({selector: 'cmp', template: '<div test></div>', standalone: false})\n\
             export class Cmp {}\n"
                .to_string(),
        ),
        (
            "/project/app.module.ts",
            "import {NgModule} from '@angular/core';\n\
             import {Cmp} from './cmp';\n\
             import {TestDir} from './dir';\n\
             @NgModule({declarations: [Cmp, TestDir]})\n\
             export class AppModule {}\n"
                .to_string(),
        ),
    ]
    .into_iter()
    .map(|(path, content)| (path.to_string(), content))
    .collect()
}

/// The specifier `cmp.ts` imports `TestDir` with, under `options`.
fn test_dir_import_specifier(options: AnalyzerOptions) -> String {
    let analyzer = Analyzer::new(options).unwrap();
    let meta = analyzer
        .get_metadata_for_file("/project/cmp.ts".to_string())
        .expect("cmp.ts metadata");
    let component = meta.classes[0].component.as_ref().expect("component");
    let decl = component
        .resolved_declarations
        .as_ref()
        .expect("resolved declarations")
        .iter()
        .find(|d| d.name == "TestDir")
        .expect("TestDir in scope");
    decl.r#ref
        .consumer_import
        .as_ref()
        .expect("TestDir is imported")
        .specifier
        .clone()
}

/// `_useHostForImportGeneration` switches module naming to the host's scheme, which the
/// analyzer stands in for with `workspaceName` + `rootDirs` (ngtsc's `UnifiedModulesStrategy`).
#[test]
fn test_use_host_for_import_generation_emits_prefixed_specifiers() {
    // The flag passed as an option.
    let specifier = test_dir_import_specifier(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(cross_file_import_project("")),
        use_host_for_import_generation: Some(true),
        ..Default::default()
    });
    assert_eq!(specifier, "google3/dir");

    // The flag read from the tsconfig, in either spelling.
    for flag in [
        "_useHostForImportGeneration",
        "_useHostForImportAndAliasGeneration",
    ] {
        let specifier = test_dir_import_specifier(AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(true),
            virtual_files: Some(cross_file_import_project(&format!(", \"{flag}\": true"))),
            ..Default::default()
        });
        assert_eq!(specifier, "google3/dir", "{flag}");
    }
}

/// Without the flag a `workspaceName` is inert and imports stay relative, as in ngtsc where
/// Bazel's `bazelOptions.workspaceName` is present but the host's module naming is not used.
#[test]
fn test_workspace_name_without_use_host_flag_emits_relative_specifiers() {
    for options in [
        AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(true),
            virtual_files: Some(cross_file_import_project("")),
            ..Default::default()
        },
        AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(true),
            virtual_files: Some(cross_file_import_project("")),
            workspace_name: Some("google3".to_string()),
            root_dirs: Some(vec!["/project".to_string()]),
            use_host_for_import_generation: Some(false),
            ..Default::default()
        },
    ] {
        assert_eq!(test_dir_import_specifier(options), "./dir");
    }
}

/// A `paths` import keeps a doubled separator in the path it resolves to under
/// `preserveSymlinks`, and `lib/dir.ts` is not a root file, so that is the only spelling of its
/// path the analyzer sees. ngtsc names the module after the file name TypeScript normalized, so
/// the generated specifier does not repeat the separator.
#[test]
fn test_use_host_for_import_generation_collapses_repeated_separators() {
    let mut virtual_files = cross_file_import_project("");
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"compilerOptions": {"rootDirs": ["/project"], "paths": {"google3/*": ["./*"]},
                "preserveSymlinks": true},
            "angularCompilerOptions": {"workspaceName": "google3"},
            "files": ["app.module.ts", "cmp.ts"]}"#
            .to_string(),
    );
    let dir = virtual_files.remove("/project/dir.ts").unwrap();
    virtual_files.insert("/project/lib/dir.ts".to_string(), dir);
    virtual_files.insert(
        "/project/app.module.ts".to_string(),
        "import {NgModule} from '@angular/core';\n\
         import {Cmp} from './cmp';\n\
         import {TestDir} from 'google3/lib//dir';\n\
         @NgModule({declarations: [Cmp, TestDir]})\n\
         export class AppModule {}\n"
            .to_string(),
    );

    let specifier = test_dir_import_specifier(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        use_host_for_import_generation: Some(true),
        ..Default::default()
    });
    assert_eq!(specifier, "google3/lib/dir");
}

#[test]
fn test_compilation_chunk_with_tsconfig_paths() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{
            "compilerOptions": {
                "baseUrl": ".",
                "paths": {
                    "@components/*": ["components/*"]
                }
            },
            "files": ["app.module.ts", "components/a.component.ts", "components/b.component.ts"]
        }"#
        .to_string(),
    );
    virtual_files.insert(
        "/project/components/a.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'comp-a',
                template: '<div>A</div>',
                standalone: false,
            })
            export class CompA {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/components/b.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'comp-b',
                template: '<div>B</div>',
                standalone: false,
            })
            export class CompB {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.module.ts".to_string(),
        r#"
            import { NgModule } from '@angular/core';
            import { CompA } from '@components/a.component';
            import { CompB } from '@components/b.component';

            @NgModule({
                declarations: [CompA, CompB],
                exports: [CompA, CompB],
            })
            export class AppModule {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze_optimized().unwrap();

    let mut chunks = Vec::new();
    while let Some(chunk) = futures::executor::block_on(iterator.next()).unwrap() {
        chunks.push(chunk);
    }

    assert_eq!(
        chunks.len(),
        1,
        "Expected all declared files to be in a single chunk"
    );
    assert_eq!(
        chunks[0].files.len(),
        3,
        "Chunk should contain AppModule, CompA, and CompB"
    );

    let file_paths: Vec<&str> = chunks[0]
        .files
        .iter()
        .map(|f| f.file_path.as_str())
        .collect();
    assert!(file_paths.contains(&"/project/app.module.ts"));
    assert!(file_paths.contains(&"/project/components/a.component.ts"));
    assert!(file_paths.contains(&"/project/components/b.component.ts"));
}

#[test]
fn test_syntax_mode_emits_one_file_per_chunk() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.module.ts", "a.component.ts", "b.component.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/a.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'comp-a',
                template: '<div>A</div>',
                standalone: false,
            })
            export class CompA {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/b.component.ts".to_string(),
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'comp-b',
                template: '<div>B</div>',
                standalone: false,
            })
            export class CompB {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.module.ts".to_string(),
        r#"
            import { NgModule } from '@angular/core';
            import { CompA } from './a.component';
            import { CompB } from './b.component';

            @NgModule({
                declarations: [CompA, CompB],
                exports: [CompA, CompB],
            })
            export class AppModule {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze().unwrap();

    let mut chunks = Vec::new();
    while let Some(chunk) = futures::executor::block_on(iterator.next()).unwrap() {
        chunks.push(chunk);
    }

    assert_eq!(
        chunks.len(),
        3,
        "In syntax mode, every file should be emitted in its own chunk (1 file per chunk)"
    );
    for chunk in &chunks {
        assert_eq!(
            chunk.files.len(),
            1,
            "Each chunk in syntax mode should contain exactly 1 file"
        );
        assert!(
            chunk.static_edges.is_none(),
            "Syntax mode should have no intra-chunk static edges"
        );
    }
}

/// Names of a resolved host directive list, in declaration order.
fn host_directive_names(hds: &[crate::ResolvedHostDirectiveMetadata]) -> Vec<&str> {
    hds.iter().map(|hd| hd.directive.name.as_str()).collect()
}

/// A host directive's exposed bindings, as `public:binding` pairs.
fn host_directive_bindings(bindings: &Option<Vec<crate::HostDirectiveBinding>>) -> Vec<String> {
    bindings
        .iter()
        .flatten()
        .map(|b| format!("{}:{}", b.public_name, b.binding_name))
        .collect()
}

#[test]
fn test_host_directives_resolved_declarations_cross_file_and_chained() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["components/app.ts", "directives/dir_a.ts", "directives/host_b.ts", "directives/nested/host_c.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/directives/nested/host_c.ts".to_string(),
        r#"
            import {Directive, Input} from '@angular/core';
            @Directive({
            })
            export class HostDirC {
                @Input() inputC: string = '';
            }
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/directives/host_b.ts".to_string(),
        r#"
            import {Directive, Input} from '@angular/core';
            import {HostDirC} from './nested/host_c';
            @Directive({
                hostDirectives: [{
                    directive: HostDirC,
                    inputs: ['inputC: aliasC'],
                }],
            })
            export class HostDirB {
                @Input() inputB: string = '';
            }
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/directives/dir_a.ts".to_string(),
        r#"
            import {Directive} from '@angular/core';
            import {HostDirB} from './host_b';
            @Directive({
                selector: '[dirA]',
                hostDirectives: [{
                    directive: HostDirB,
                    inputs: ['inputB', 'aliasC: finalAliasC'],
                }],
            })
            export class DirA {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/components/app.ts".to_string(),
        r#"
            import {Component} from '@angular/core';
            import {DirA} from '../directives/dir_a';
            @Component({
                selector: 'app-cmp',
                template: '<div dirA [inputB]="val" [finalAliasC]="val"></div>',
                imports: [DirA],
            })
            export class AppCmp {
                val = 'hello';
            }
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze_optimized().unwrap();

    let mut results = Vec::new();
    while let Ok(Some(chunk)) = futures::executor::block_on(iterator.next()) {
        for file in chunk.files {
            results.push(file);
        }
    }

    let app_meta = results
        .iter()
        .find(|res| res.file_path == "/project/components/app.ts")
        .expect("app.ts metadata");
    let app_class = app_meta
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("AppCmp"))
        .unwrap();
    let component = app_class
        .component
        .as_ref()
        .expect("AppCmp component metadata");
    let decls = component
        .resolved_declarations
        .as_ref()
        .expect("resolved_declarations should exist");

    // Host directives are not part of the consumer's scope (ngtsc's `createMatcherFromScope`):
    // they hang off the directive that declares them, chain included.
    let decl_names: Vec<&str> = decls.iter().map(|d| d.name.as_str()).collect();
    assert_eq!(decl_names, vec!["DirA"]);

    let dir_a_hosts = decls[0]
        .resolved_host_directives
        .as_ref()
        .expect("DirA's host directives should be resolved");
    assert_eq!(host_directive_names(dir_a_hosts), vec!["HostDirB"]);
    assert_eq!(
        host_directive_bindings(&dir_a_hosts[0].inputs),
        vec!["inputB:inputB", "aliasC:finalAliasC"]
    );

    let host_b_hosts = dir_a_hosts[0]
        .directive
        .resolved_host_directives
        .as_ref()
        .expect("HostDirB's chained host directives should be resolved");
    assert_eq!(host_directive_names(host_b_hosts), vec!["HostDirC"]);
    assert_eq!(
        host_directive_bindings(&host_b_hosts[0].inputs),
        vec!["inputC:aliasC"]
    );
    assert!(host_b_hosts[0].directive.resolved_host_directives.is_none());
}

#[test]
fn test_host_directives_on_component_itself() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts", "host.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/host.ts".to_string(),
        r#"
            import {Directive, Input} from '@angular/core';
            @Directive({
            })
            export class HostDir {
                @Input() hostInp: string = '';
            }
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component} from '@angular/core';
            import {HostDir} from './host';
            @Component({
                selector: 'app-cmp',
                template: '<div>Test</div>',
                hostDirectives: [{
                    directive: HostDir,
                    inputs: ['hostInp'],
                }],
            })
            export class AppCmp {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze_optimized().unwrap();

    let mut results = Vec::new();
    while let Ok(Some(chunk)) = futures::executor::block_on(iterator.next()) {
        for file in chunk.files {
            results.push(file);
        }
    }

    let app_meta = results
        .iter()
        .find(|res| res.file_path == "/project/app.ts")
        .expect("app.ts metadata");
    let app_class = app_meta
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("AppCmp"))
        .unwrap();
    let component = app_class
        .component
        .as_ref()
        .expect("AppCmp component metadata");
    // The component's own host directive goes on its host element, not into its template scope.
    let own_hosts = component
        .resolved_host_directives
        .as_ref()
        .expect("the component's own host directives should be resolved");
    assert_eq!(host_directive_names(own_hosts), vec!["HostDir"]);
    assert_eq!(
        host_directive_bindings(&own_hosts[0].inputs),
        vec!["hostInp:hostInp"]
    );
    assert!(component
        .resolved_declarations
        .iter()
        .flatten()
        .all(|d| d.name != "HostDir"));
}

#[test]
fn test_host_directives_cycle_prevention() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts", "dir_a.ts", "dir_b.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/dir_a.ts".to_string(),
        r#"
            import {Directive} from '@angular/core';
            import {DirB} from './dir_b';
            @Directive({
                selector: '[dirA]',
                hostDirectives: [DirB],
            })
            export class DirA {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/dir_b.ts".to_string(),
        r#"
            import {Directive} from '@angular/core';
            import {DirA} from './dir_a';
            @Directive({
                selector: '[dirB]',
                hostDirectives: [DirA],
            })
            export class DirB {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component} from '@angular/core';
            import {DirA} from './dir_a';
            @Component({
                selector: 'app-cmp',
                template: '<div dirA></div>',
                imports: [DirA],
            })
            export class AppCmp {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze_optimized().unwrap();

    let mut results = Vec::new();
    while let Ok(Some(chunk)) = futures::executor::block_on(iterator.next()) {
        for file in chunk.files {
            results.push(file);
        }
    }

    let app_meta = results
        .iter()
        .find(|res| res.file_path == "/project/app.ts")
        .expect("app.ts metadata");
    let app_class = app_meta
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("AppCmp"))
        .unwrap();
    let component = app_class
        .component
        .as_ref()
        .expect("AppCmp component metadata");
    let decls = component
        .resolved_declarations
        .as_ref()
        .expect("resolved_declarations should exist");

    let decl_names: Vec<&str> = decls.iter().map(|d| d.name.as_str()).collect();
    assert_eq!(decl_names, vec!["DirA"]);

    // The walk stops where the chain would re-enter a directive already on it.
    let dir_a_hosts = decls[0]
        .resolved_host_directives
        .as_ref()
        .expect("DirA's host directives should be resolved");
    assert_eq!(host_directive_names(dir_a_hosts), vec!["DirB"]);
    let dir_b_hosts = dir_a_hosts[0]
        .directive
        .resolved_host_directives
        .as_ref()
        .expect("DirB declares host directives");
    assert!(host_directive_names(dir_b_hosts).is_empty());
}

#[test]
fn test_inherited_input_and_output_same_name() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["base.d.ts", "child.d.ts", "app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/base.d.ts".to_string(),
        r#"
            import * as i0 from "@angular/core";
            export declare abstract class BaseSetting<T> {
                static ɵdir: i0.ɵɵDirectiveDeclaration<BaseSetting<any>, never, never, { "value": { "alias": "value"; "required": true; "isSignal": true; }; }, { "value": "valueChange"; }, never, never, true, never>;
            }
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/child.d.ts".to_string(),
        r#"
            import * as i0 from "@angular/core";
            import { BaseSetting } from "./base";
            export declare class ChildControl extends BaseSetting<string> {
                static ɵcmp: i0.ɵɵComponentDeclaration<ChildControl, "child-ctrl", never, {}, {}, never, never, true, never>;
            }
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component} from '@angular/core';
            import {ChildControl} from './child';
            @Component({
                selector: 'app-cmp',
                template: '<child-ctrl></child-ctrl>',
                imports: [ChildControl],
            })
            export class AppCmp {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze_optimized().unwrap();

    let mut results = Vec::new();
    while let Ok(Some(chunk)) = futures::executor::block_on(iterator.next()) {
        for file in chunk.files {
            results.push(file);
        }
    }

    let app_meta = results
        .iter()
        .find(|res| res.file_path == "/project/app.ts")
        .expect("app.ts metadata");
    let app_class = app_meta
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("AppCmp"))
        .unwrap();
    let component = app_class
        .component
        .as_ref()
        .expect("AppCmp component metadata");
    let decls = component
        .resolved_declarations
        .as_ref()
        .expect("resolved_declarations should exist");

    let child_decl = decls
        .iter()
        .find(|d| d.name == "ChildControl")
        .expect("ChildControl declaration");

    let flattened_fields = child_decl
        .flattened_fields
        .as_ref()
        .expect("flattened_fields should exist");

    let has_input_value = flattened_fields
        .iter()
        .any(|f| f.kind == "input" && f.input.as_ref().map(|i| i.name.as_str()) == Some("value"));
    let has_output_value = flattened_fields
        .iter()
        .any(|f| f.kind == "output" && f.output.as_ref().map(|o| o.name.as_str()) == Some("value"));

    assert!(
        has_input_value,
        "Expected flattened_fields to contain input 'value'"
    );
    assert!(
        has_output_value,
        "Expected flattened_fields to contain output 'value'"
    );
}

#[test]
fn test_inherited_model() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["base.ts", "child.ts", "app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/base.ts".to_string(),
        r#"
            import {Directive, model} from '@angular/core';
            @Directive({selector: '[base]'})
            export class BaseDirective {
                val = model(0);
            }
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/child.ts".to_string(),
        r#"
            import {Component} from '@angular/core';
            import {BaseDirective} from './base';
            @Component({
                selector: 'child-cmp',
                template: '',
            })
            export class ChildComponent extends BaseDirective {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component} from '@angular/core';
            import {ChildComponent} from './child';
            @Component({
                selector: 'app-cmp',
                template: '<child-cmp></child-cmp>',
                imports: [ChildComponent],
            })
            export class AppCmp {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };

    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze_optimized().unwrap();

    let mut results = Vec::new();
    while let Ok(Some(chunk)) = futures::executor::block_on(iterator.next()) {
        for file in chunk.files {
            results.push(file);
        }
    }

    let app_meta = results
        .iter()
        .find(|res| res.file_path == "/project/app.ts")
        .expect("app.ts metadata");
    let app_class = app_meta
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("AppCmp"))
        .unwrap();
    let component = app_class
        .component
        .as_ref()
        .expect("AppCmp component metadata");
    let decls = component
        .resolved_declarations
        .as_ref()
        .expect("resolved_declarations should exist");

    let child_decl = decls
        .iter()
        .find(|d| d.name == "ChildComponent")
        .expect("ChildComponent declaration");

    let flattened_fields = child_decl
        .flattened_fields
        .as_ref()
        .expect("flattened_fields should exist");

    let has_input_val = flattened_fields
        .iter()
        .any(|f| f.kind == "input" && f.input.as_ref().map(|i| i.name.as_str()) == Some("val"));
    let has_output_val = flattened_fields.iter().any(|f| {
        f.kind == "output"
            && f.output.as_ref().map(|o| o.name.as_str()) == Some("val")
            && f.output.as_ref().and_then(|o| o.alias.as_deref()) == Some("valChange")
    });

    assert!(
        has_input_val,
        "Expected flattened_fields to contain input 'val'"
    );
    assert!(
        has_output_val,
        "Expected flattened_fields to contain output 'val' aliased to 'valChange'"
    );
}

#[test]
fn test_legacy_inputs_outputs_through_imported_constant() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts", "common.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/common.ts".to_string(),
        r#"
            export const POPOVER_EDIT_INPUTS = [
                {name: 'template', alias: 'matPopoverEdit'},
                {name: 'context', alias: 'matPopoverEditContext'},
            ];
            export const BASE_OUTPUTS = ['opened', 'closed: matClosed'];
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component, Directive} from '@angular/core';
            import {POPOVER_EDIT_INPUTS, BASE_OUTPUTS} from './common';

            const LOCAL_INPUTS = ['size: matSize'];

            @Directive({
                selector: '[matPopoverEdit]',
                inputs: [...POPOVER_EDIT_INPUTS, 'disabled'],
                outputs: BASE_OUTPUTS,
            })
            export class MatPopoverEdit {
                template: unknown;
            }

            @Component({selector: 'my-comp', template: '', inputs: LOCAL_INPUTS})
            export class MyComponent {}
        "#
        .to_string(),
    );

    let options = AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    };
    let analyzer = Analyzer::new(options).unwrap();
    let iterator = analyzer.analyze_optimized().unwrap();
    let mut results = Vec::new();
    while let Some(chunk) = futures::executor::block_on(iterator.next()).unwrap() {
        results.extend(chunk.files);
    }

    let app = results
        .iter()
        .find(|res| res.file_path == "/project/app.ts")
        .expect("app.ts result");
    let class = |name: &str| {
        app.classes
            .iter()
            .find(|c| c.class_name.as_deref() == Some(name))
            .unwrap_or_else(|| panic!("{name} metadata"))
    };

    let directive = class("MatPopoverEdit");
    let inputs: Vec<(&str, Option<&str>, bool)> = directive
        .inputs
        .iter()
        .map(|i| {
            (
                i.name.as_str(),
                i.alias.as_deref(),
                i.property_span.is_some(),
            )
        })
        .collect();
    assert_eq!(
        inputs,
        vec![
            ("template", Some("matPopoverEdit"), true),
            ("context", Some("matPopoverEditContext"), false),
            ("disabled", None, false),
        ]
    );
    let outputs: Vec<(&str, Option<&str>)> = directive
        .outputs
        .iter()
        .map(|o| (o.name.as_str(), o.alias.as_deref()))
        .collect();
    assert_eq!(
        outputs,
        vec![("opened", None), ("closed", Some("matClosed"))]
    );

    let component = class("MyComponent");
    let inputs: Vec<(&str, Option<&str>)> = component
        .inputs
        .iter()
        .map(|i| (i.name.as_str(), i.alias.as_deref()))
        .collect();
    assert_eq!(inputs, vec![("size", Some("matSize"))]);
}

/// `app.ts` declares a standalone component that imports `LibDir` from `LIB_SPECIFIER`.
const LIB_CONSUMER_APP: &str = r#"
    import {Component} from '@angular/core';
    import {LibDir} from 'LIB_SPECIFIER';
    @Component({
        selector: 'app-cmp',
        template: '<div libOld libNew></div>',
        imports: [LibDir],
    })
    export class AppCmp {}
"#;

/// A `.d.ts` exposing `LibDir` the way a compiled Angular library does (via `ɵdir`).
fn lib_dts(selector: &str) -> String {
    format!(
        r#"
            import * as i0 from '@angular/core';
            export declare class LibDir {{
                static ɵdir: i0.ɵɵDirectiveDeclaration<LibDir, "{selector}", never, {{}}, {{}}, never, never, true, never>;
            }}
        "#
    )
}

/// A TS source (`.mts`, `.tsx`, ...) declaring `LibDir` with a decorator.
fn lib_source(selector: &str) -> String {
    format!(
        r#"
            import {{Directive}} from '@angular/core';
            @Directive({{selector: '{selector}', standalone: true}})
            export class LibDir {{}}
        "#
    )
}

fn consumer_analyzer(
    root: &str,
    lib_specifier: &str,
    mut virtual_files: HashMap<String, String>,
) -> Analyzer {
    virtual_files.insert(
        format!("{root}/app.ts"),
        LIB_CONSUMER_APP.replace("LIB_SPECIFIER", lib_specifier),
    );
    virtual_files.insert(
        format!("{root}/tsconfig.json"),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some(format!("{root}/tsconfig.json")),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap()
}

/// The selector `AppCmp` sees for its imported `LibDir`, read through `get_metadata_for_file`.
fn imported_lib_dir_selector(analyzer: &Analyzer, app_path: &str) -> Option<String> {
    let app_meta = analyzer.get_metadata_for_file(app_path.to_string())?;
    let app_class = app_meta
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("AppCmp"))?;
    let decls = app_class
        .component
        .as_ref()?
        .resolved_declarations
        .as_ref()?;
    decls
        .iter()
        .find(|d| d.name == "LibDir")
        .and_then(|d| d.selector.clone())
}

/// Editing a `.d.ts` must evict its cached parse and every query that depended on it, exactly as
/// editing a `.ts` source does: a library typings change (e.g. after `npm install`) is a
/// dependency change for every consumer.
#[test]
fn test_update_file_content_dts_invalidates_dependents() {
    let analyzer = consumer_analyzer(
        "/project",
        "./lib",
        HashMap::from([("/project/lib.d.ts".to_string(), lib_dts("[libOld]"))]),
    );
    assert_eq!(
        imported_lib_dir_selector(&analyzer, "/project/app.ts").as_deref(),
        Some("[libOld]")
    );

    let invalidated = analyzer
        .update_file_content(vec![FileUpdate {
            file_path: "/project/lib.d.ts".to_string(),
            content: lib_dts("[libNew]"),
            id_kind: None,
            format: None,
        }])
        .unwrap();
    // The edited file, then every file whose cached analysis depended on it.
    assert_eq!(
        invalidated,
        vec![
            "/project/lib.d.ts".to_string(),
            "/project/app.ts".to_string()
        ]
    );

    assert_eq!(
        imported_lib_dir_selector(&analyzer, "/project/app.ts").as_deref(),
        Some("[libNew]"),
        "the consumer must see the edited .d.ts, not the cached parse"
    );
}

/// `.mts`/`.tsx` are TS sources the analyzer reads (`is_ts_file`), so editing one must evict it too.
#[test]
fn test_update_file_content_non_dot_ts_sources_invalidate_dependents() {
    for (lib_file, specifier) in [("lib.mts", "./lib.mjs"), ("lib.tsx", "./lib")] {
        let lib_path = format!("/project/{lib_file}");
        let analyzer = consumer_analyzer(
            "/project",
            specifier,
            HashMap::from([(lib_path.clone(), lib_source("[libOld]"))]),
        );
        assert_eq!(
            imported_lib_dir_selector(&analyzer, "/project/app.ts").as_deref(),
            Some("[libOld]"),
            "{lib_file}: initial selector"
        );

        let invalidated = analyzer
            .update_file_content(vec![FileUpdate {
                file_path: lib_path.clone(),
                content: lib_source("[libNew]"),
                id_kind: None,
                format: None,
            }])
            .unwrap();
        assert_eq!(
            invalidated,
            vec![lib_path.clone(), "/project/app.ts".to_string()],
            "{lib_file}: the edited file, then its dependents"
        );

        assert_eq!(
            imported_lib_dir_selector(&analyzer, "/project/app.ts").as_deref(),
            Some("[libNew]"),
            "{lib_file}: the consumer must see the edited file, not the cached parse"
        );
    }
}

/// The language server routes on-disk `.d.ts` changes (watched files) to `invalidate_files`, which
/// must evict the file's cached queries so the new disk contents are re-read.
#[test]
fn test_invalidate_files_dts_invalidates_dependents() {
    let dir = tempfile::TempDir::new().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let root_str = root.to_string_lossy().into_owned();
    let lib_path = root.join("lib.d.ts");
    std::fs::write(&lib_path, lib_dts("[libOld]")).unwrap();
    let lib_path_str = lib_path.to_string_lossy().into_owned();
    let app_path = format!("{root_str}/app.ts");

    let analyzer = consumer_analyzer(&root_str, "./lib", HashMap::new());
    assert_eq!(
        imported_lib_dir_selector(&analyzer, &app_path).as_deref(),
        Some("[libOld]")
    );
    let app_wire_path = analyzer
        .get_metadata_for_file(app_path.clone())
        .unwrap()
        .file_path;

    std::fs::write(&lib_path, lib_dts("[libNew]")).unwrap();
    let invalidated = analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: lib_path_str.clone(),
            update_type: FileUpdateType::Changed,
            id_kind: None,
        }])
        .unwrap();

    assert_eq!(
        imported_lib_dir_selector(&analyzer, &app_path).as_deref(),
        Some("[libNew]"),
        "the consumer must see the new on-disk .d.ts, not the cached parse"
    );
    // The host drops its per-file caches for every returned path: the invalidated file, and each
    // dependent in the spelling of its wire `AnalysisResult.file_path`.
    assert_eq!(invalidated.first(), Some(&lib_path_str), "{invalidated:?}");
    assert!(invalidated.contains(&app_wire_path), "{invalidated:?}");
}

#[test]
fn test_invalidate_files_created_file_resolves_failed_import() {
    let dir = tempfile::TempDir::new().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let root_str = root.to_string_lossy().into_owned();
    let lib_path = root.join("lib.ts");
    let app_path = format!("{root_str}/app.ts");

    let analyzer = consumer_analyzer(&root_str, "./lib", HashMap::new());
    assert_eq!(imported_lib_dir_selector(&analyzer, &app_path), None);

    std::fs::write(&lib_path, lib_source("[libNew]")).unwrap();
    analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: lib_path.to_string_lossy().into_owned(),
            update_type: FileUpdateType::Created,
            id_kind: None,
        }])
        .unwrap();

    assert_eq!(
        imported_lib_dir_selector(&analyzer, &app_path).as_deref(),
        Some("[libNew]"),
        "the import of the created file must resolve"
    );
}

#[test]
fn test_update_file_content_created_file_resolves_failed_import() {
    let analyzer = consumer_analyzer("/project", "./lib", HashMap::new());
    assert_eq!(
        imported_lib_dir_selector(&analyzer, "/project/app.ts"),
        None
    );

    analyzer
        .update_file_content(vec![FileUpdate {
            file_path: "/project/lib.ts".to_string(),
            content: lib_source("[libNew]"),
            id_kind: None,
            format: None,
        }])
        .unwrap();

    assert_eq!(
        imported_lib_dir_selector(&analyzer, "/project/app.ts").as_deref(),
        Some("[libNew]"),
        "the import of the created file must resolve"
    );
}

/// Virtual files of a minimal `@angular/core` package under `root`. A fixture without one fails
/// to resolve `@angular/core`, which alone re-analyzes `app.ts` on every file creation or
/// deletion and hides whether the failed import a test is about is tracked.
fn angular_core_stub(root: &str) -> HashMap<String, String> {
    HashMap::from([
        (
            format!("{root}/node_modules/@angular/core/package.json"),
            r#"{"name": "@angular/core", "types": "./index.d.ts"}"#.to_string(),
        ),
        (
            format!("{root}/node_modules/@angular/core/index.d.ts"),
            r#"
                export declare const Component: any;
                export declare const Directive: any;
            "#
            .to_string(),
        ),
    ])
}

/// Whether `app.ts` lists a file whose path ends in the components `suffix` among its resolved
/// static imports (`AnalysisResult::static_dependencies`).
fn app_statically_imports(analyzer: &Analyzer, app_path: &str, suffix: &str) -> bool {
    analyzer
        .get_metadata_for_file(app_path.to_string())
        .is_some_and(|meta| {
            meta.static_dependencies
                .iter()
                .any(|dep| Path::new(dep).ends_with(suffix))
        })
}

#[test]
fn test_invalidate_files_created_file_resolves_failed_barrel_reexport() {
    let dir = tempfile::TempDir::new().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let root_str = root.to_string_lossy().into_owned();
    std::fs::write(root.join("barrel.ts"), "export * from './lib';\n").unwrap();
    let lib_path = root.join("lib.ts");
    let app_path = format!("{root_str}/app.ts");

    let analyzer = consumer_analyzer(&root_str, "./barrel", angular_core_stub(&root_str));
    assert_eq!(imported_lib_dir_selector(&analyzer, &app_path), None);
    let app_wire_path = analyzer
        .get_metadata_for_file(app_path.clone())
        .unwrap()
        .file_path;

    std::fs::write(&lib_path, lib_source("[libNew]")).unwrap();
    let invalidated = analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: lib_path.to_string_lossy().into_owned(),
            update_type: FileUpdateType::Created,
            id_kind: None,
        }])
        .unwrap();

    assert!(invalidated.contains(&app_wire_path), "{invalidated:?}");
    assert_eq!(
        imported_lib_dir_selector(&analyzer, &app_path).as_deref(),
        Some("[libNew]"),
        "transitive re-export of the created file must resolve"
    );
}

#[test]
fn test_update_file_content_created_file_resolves_failed_dts_reexport() {
    let mut virtual_files = angular_core_stub("/project");
    virtual_files.insert(
        "/project/barrel.d.ts".to_string(),
        "export * from './lib';\n".to_string(),
    );
    let analyzer = consumer_analyzer("/project", "./barrel", virtual_files);
    assert_eq!(
        imported_lib_dir_selector(&analyzer, "/project/app.ts"),
        None
    );

    let invalidated = analyzer
        .update_file_content(vec![FileUpdate {
            file_path: "/project/lib.d.ts".to_string(),
            content: lib_dts("[libFromDts]"),
            id_kind: None,
            format: None,
        }])
        .unwrap();

    assert!(
        invalidated.contains(&"/project/app.ts".to_string()),
        "{invalidated:?}"
    );
    assert_eq!(
        imported_lib_dir_selector(&analyzer, "/project/app.ts").as_deref(),
        Some("[libFromDts]"),
        "re-export from .d.ts to newly created .d.ts must resolve"
    );
}

#[test]
fn test_invalidate_files_deleted_file_re_resolves_importer_to_fallback() {
    let dir = tempfile::TempDir::new().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let root_str = root.to_string_lossy().into_owned();
    let lib_file = root.join("lib.ts");
    let lib_dir = root.join("lib");
    std::fs::create_dir(&lib_dir).unwrap();
    std::fs::write(&lib_file, lib_source("[libDirect]")).unwrap();
    std::fs::write(lib_dir.join("index.ts"), lib_source("[libIndex]")).unwrap();
    let app_path = format!("{root_str}/app.ts");

    let analyzer = consumer_analyzer(&root_str, "./lib", angular_core_stub(&root_str));
    assert_eq!(
        imported_lib_dir_selector(&analyzer, &app_path).as_deref(),
        Some("[libDirect]")
    );
    assert!(app_statically_imports(&analyzer, &app_path, "lib.ts"));
    let app_wire_path = analyzer
        .get_metadata_for_file(app_path.clone())
        .unwrap()
        .file_path;

    std::fs::remove_file(&lib_file).unwrap();
    let invalidated = analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: lib_file.to_string_lossy().into_owned(),
            update_type: FileUpdateType::Deleted,
            id_kind: None,
        }])
        .unwrap();

    assert!(invalidated.contains(&app_wire_path), "{invalidated:?}");
    assert_eq!(
        imported_lib_dir_selector(&analyzer, &app_path).as_deref(),
        Some("[libIndex]"),
        "deleting the resolved target must evict importer resolution so fallback resolves"
    );
    assert!(
        app_statically_imports(&analyzer, &app_path, "lib/index.ts"),
        "the importer's static dependency edge must follow the fallback"
    );
    assert!(
        !app_statically_imports(&analyzer, &app_path, "lib.ts"),
        "the importer must not keep a static dependency edge to the deleted file"
    );
}

/// A file creation or deletion stops the engine serving its cached resolutions, but an importer
/// whose queries stay cached does not resolve again. Deleting the file it resolved to must still
/// find and re-analyze it.
#[test]
fn test_invalidate_files_deleted_file_evicts_importer_after_unrelated_file_created() {
    let dir = tempfile::TempDir::new().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let root_str = root.to_string_lossy().into_owned();
    let lib_file = root.join("lib.ts");
    let lib_dir = root.join("lib");
    std::fs::create_dir(&lib_dir).unwrap();
    std::fs::write(&lib_file, lib_source("[libDirect]")).unwrap();
    std::fs::write(lib_dir.join("index.ts"), lib_source("[libIndex]")).unwrap();
    let app_path = format!("{root_str}/app.ts");

    let analyzer = consumer_analyzer(&root_str, "./lib", angular_core_stub(&root_str));
    assert!(app_statically_imports(&analyzer, &app_path, "lib.ts"));

    let unrelated = root.join("unrelated.ts");
    std::fs::write(&unrelated, "export const unrelated = 1;\n").unwrap();
    let invalidated = analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: unrelated.to_string_lossy().into_owned(),
            update_type: FileUpdateType::Created,
            id_kind: None,
        }])
        .unwrap();
    assert!(
        !invalidated
            .iter()
            .any(|path| Path::new(path).ends_with("app.ts")),
        "app.ts has no unresolved import, so an unrelated file must leave it cached: \
         {invalidated:?}"
    );

    std::fs::remove_file(&lib_file).unwrap();
    analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: lib_file.to_string_lossy().into_owned(),
            update_type: FileUpdateType::Deleted,
            id_kind: None,
        }])
        .unwrap();

    assert!(
        app_statically_imports(&analyzer, &app_path, "lib/index.ts"),
        "the importer's static dependency edge must follow the fallback"
    );
    assert!(
        !app_statically_imports(&analyzer, &app_path, "lib.ts"),
        "the importer must not keep a static dependency edge to the deleted file"
    );
}

#[test]
fn test_clear_resolution_cache_re_resolves_cached_importers() {
    let dir = tempfile::TempDir::new().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let root_str = root.to_string_lossy().into_owned();
    let lib_dir = root.join("lib");
    std::fs::create_dir(&lib_dir).unwrap();
    std::fs::write(lib_dir.join("index.ts"), lib_source("[libIndex]")).unwrap();
    let app_path = format!("{root_str}/app.ts");

    let analyzer = consumer_analyzer(&root_str, "./lib", HashMap::new());
    assert_eq!(
        imported_lib_dir_selector(&analyzer, &app_path).as_deref(),
        Some("[libIndex]")
    );
    let app_wire_path = analyzer
        .get_metadata_for_file(app_path.clone())
        .unwrap()
        .file_path;

    // Write `lib.ts` shadowing `lib/index.ts` without reporting `FileUpdateType::Created`, then
    // explicitly flush cached resolutions via `clear_resolution_cache`.
    std::fs::write(root.join("lib.ts"), lib_source("[libDirect]")).unwrap();
    let invalidated = analyzer.clear_resolution_cache().unwrap();

    assert!(invalidated.contains(&app_wire_path), "{invalidated:?}");
    assert_eq!(
        imported_lib_dir_selector(&analyzer, &app_path).as_deref(),
        Some("[libDirect]"),
        "clear_resolution_cache must evict cached positive resolutions so ./lib re-resolves"
    );
}

#[cfg(unix)]
#[test]
fn test_canonical_paths_resolves_symlinked_host_paths() {
    let dir = tempfile::TempDir::new().unwrap();
    let real = dir.path().canonicalize().unwrap().join("real");
    std::fs::create_dir(&real).unwrap();
    std::fs::write(real.join("lib.ts"), lib_source("[lib]")).unwrap();
    let link = dir.path().join("link");
    std::os::unix::fs::symlink(&real, &link).unwrap();
    let real_str = real.to_string_lossy().into_owned();
    let link_str = link.to_string_lossy().into_owned();

    let analyzer = consumer_analyzer(&real_str, "./lib", HashMap::new());
    let canonical = analyzer.canonical_paths(vec![
        format!("{link_str}/lib.ts"),
        format!("{link_str}/deleted.ts"),
        format!("{real_str}/app.ts"),
    ]);

    assert_eq!(
        canonical,
        vec![
            format!("{real_str}/lib.ts"),
            format!("{real_str}/deleted.ts"),
            format!("{real_str}/app.ts"),
        ]
    );
}

#[cfg(unix)]
#[test]
fn test_warm_invalidate_dep_dts_under_symlinked_out_dir() {
    let dir = tempfile::TempDir::new().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let execroot = root.join("execroot");
    let real_out = root.join("real_out");

    std::fs::create_dir_all(real_out.join("bin/pkg")).unwrap();
    std::fs::create_dir_all(real_out.join("bin/dep")).unwrap();
    std::fs::create_dir_all(execroot.join("pkg")).unwrap();

    std::fs::write(
        real_out.join("bin/pkg/tsconfig.json"),
        r#"{
            "compilerOptions": {
                "preserveSymlinks": true,
                "paths": {
                    "google3/*": ["../../../*", "../*"]
                }
            },
            "files": ["../../../pkg/app.ts"]
        }"#,
    )
    .unwrap();
    let dep_dts_disk = real_out.join("bin/dep/tpl.d.ts");
    std::fs::write(
        &dep_dts_disk,
        "export declare const TPL = '<span i18n>V1</span>';\n",
    )
    .unwrap();

    let app_path = execroot.join("pkg/app.ts");
    std::fs::write(
        &app_path,
        r#"
            import { Component } from '@angular/core';
            import { TPL } from 'google3/dep/tpl';

            @Component({
                selector: 'app-x',
                template: TPL,
            })
            export class AppComponent {}
        "#,
    )
    .unwrap();
    std::os::unix::fs::symlink(&real_out, execroot.join("out")).unwrap();

    let tsconfig_path = execroot.join("out/bin/pkg/tsconfig.json");
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some(tsconfig_path.to_string_lossy().into_owned()),
        optimize: Some(true),
        ..Default::default()
    })
    .unwrap();

    let app_path_str = app_path.to_string_lossy().into_owned();
    let initial = analyzer
        .get_metadata_for_file(app_path_str.clone())
        .expect("initial app.ts metadata");
    assert_eq!(
        initial.classes[0]
            .component
            .as_ref()
            .and_then(|c| c.template.as_deref()),
        Some("<span i18n>V1</span>")
    );

    std::fs::write(
        &dep_dts_disk,
        "export declare const TPL = '<span i18n>V2</span>';\n",
    )
    .unwrap();
    let exec_dep_dts = execroot
        .join("out/bin/dep/tpl.d.ts")
        .to_string_lossy()
        .into_owned();
    let invalidated = analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: exec_dep_dts,
            update_type: FileUpdateType::Changed,
            id_kind: None,
        }])
        .unwrap();

    assert!(
        invalidated.contains(&app_path_str),
        "expected app.ts to be invalidated, got {invalidated:?}"
    );
    let updated = analyzer
        .get_metadata_for_file(app_path_str)
        .expect("updated app.ts metadata");
    assert_eq!(
        updated.classes[0]
            .component
            .as_ref()
            .and_then(|c| c.template.as_deref()),
        Some("<span i18n>V2</span>")
    );
}

#[cfg(unix)]
#[test]
fn test_same_target_paths_import_under_symlinked_out_dir() {
    let dir = tempfile::TempDir::new().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let execroot = root.join("execroot");
    let real_out = root.join("real_out");

    std::fs::create_dir_all(real_out.join("bin/pkg")).unwrap();
    std::fs::create_dir_all(execroot.join("pkg")).unwrap();

    std::fs::write(
        real_out.join("bin/pkg/tsconfig.json"),
        r#"{
            "compilerOptions": {
                "preserveSymlinks": true,
                "paths": {
                    "google3/*": ["../../../*", "../*"]
                }
            },
            "files": ["../../../pkg/app.ts", "../../../pkg/consts.ts"]
        }"#,
    )
    .unwrap();
    std::fs::write(
        execroot.join("pkg/consts.ts"),
        "export const TPL = '<p i18n>Same target</p>';\n",
    )
    .unwrap();

    let app_path = execroot.join("pkg/app.ts");
    std::fs::write(
        &app_path,
        r#"
            import { Component } from '@angular/core';
            import { TPL } from 'google3/pkg/consts';

            @Component({
                selector: 'app-x',
                template: TPL,
            })
            export class AppComponent {}
        "#,
    )
    .unwrap();
    std::os::unix::fs::symlink(&real_out, execroot.join("out")).unwrap();

    let tsconfig_path = execroot.join("out/bin/pkg/tsconfig.json");
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some(tsconfig_path.to_string_lossy().into_owned()),
        optimize: Some(true),
        ..Default::default()
    })
    .unwrap();

    let meta = analyzer
        .get_metadata_for_file(app_path.to_string_lossy().into_owned())
        .expect("app.ts metadata");
    assert!(
        meta.diagnostics.iter().all(|d| d.code != 1010),
        "expected no NG1010 diagnostic, got {:?}",
        meta.diagnostics
    );
    assert_eq!(
        meta.classes[0]
            .component
            .as_ref()
            .and_then(|c| c.template.as_deref()),
        Some("<p i18n>Same target</p>")
    );
}

#[test]
fn test_invalidate_resource_moved_between_root_dirs() {
    let dir = tempfile::TempDir::new().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let src_dir = root.join("src");
    let bin_dir = root.join("bin");
    std::fs::create_dir_all(&src_dir).unwrap();
    std::fs::create_dir_all(&bin_dir).unwrap();

    let tsconfig_path = root.join("tsconfig.json");
    std::fs::write(
        &tsconfig_path,
        r#"{
            "compilerOptions": {
                "rootDirs": ["./src", "./bin"]
            },
            "files": ["src/app.ts"]
        }"#,
    )
    .unwrap();

    let src_html = src_dir.join("x.html");
    let bin_html = bin_dir.join("x.html");
    std::fs::write(&src_html, "<p i18n>V1</p>").unwrap();

    let app_path = src_dir.join("app.ts");
    std::fs::write(
        &app_path,
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'app-x',
                templateUrl: './x.html',
            })
            export class AppComponent {}
        "#,
    )
    .unwrap();

    let root_str = root.to_string_lossy().into_owned();
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some(tsconfig_path.to_string_lossy().into_owned()),
        optimize: Some(true),
        virtual_files: Some(angular_core_stub(&root_str)),
        ..Default::default()
    })
    .unwrap();

    let app_path_str = app_path.to_string_lossy().into_owned();
    let initial = analyzer
        .get_metadata_for_file(app_path_str.clone())
        .expect("initial app.ts metadata");
    assert_eq!(
        initial.classes[0]
            .component
            .as_ref()
            .and_then(|c| c.template.as_deref()),
        Some("<p i18n>V1</p>")
    );

    // Move the template from `src/x.html` to `bin/x.html` with updated content.
    std::fs::remove_file(&src_html).unwrap();
    std::fs::write(&bin_html, "<p i18n>V2</p>").unwrap();

    let invalidated = analyzer
        .invalidate_files(vec![
            FileInvalidation {
                file_path: src_html.to_string_lossy().into_owned(),
                update_type: FileUpdateType::Deleted,
                id_kind: None,
            },
            FileInvalidation {
                file_path: bin_html.to_string_lossy().into_owned(),
                update_type: FileUpdateType::Created,
                id_kind: None,
            },
        ])
        .unwrap();

    assert!(
        invalidated.contains(&app_path_str),
        "expected app.ts to be invalidated when template moved across rootDirs, got {invalidated:?}"
    );
    let updated = analyzer
        .get_metadata_for_file(app_path_str)
        .expect("updated app.ts metadata");
    assert_eq!(
        updated.classes[0]
            .component
            .as_ref()
            .and_then(|c| c.template.as_deref()),
        Some("<p i18n>V2</p>")
    );
}

#[cfg(unix)]
#[test]
fn test_invalidate_deleted_subdir_template_via_symlinked_parent_across_root_dirs() {
    let dir = tempfile::TempDir::new().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let real_src = root.join("real_src");
    let bin_dir = root.join("bin");
    std::fs::create_dir_all(real_src.join("nested")).unwrap();
    std::fs::create_dir_all(bin_dir.join("nested")).unwrap();

    let link_src = root.join("link_src");
    std::os::unix::fs::symlink(&real_src, &link_src).unwrap();

    let tsconfig_path = root.join("tsconfig.json");
    std::fs::write(
        &tsconfig_path,
        r#"{
            "compilerOptions": {
                "rootDirs": ["./real_src", "./bin"]
            },
            "files": ["real_src/app.ts"]
        }"#,
    )
    .unwrap();

    let real_html = real_src.join("nested/x.html");
    let bin_html = bin_dir.join("nested/x.html");
    std::fs::write(&real_html, "<p>V1</p>").unwrap();

    let app_path = real_src.join("app.ts");
    std::fs::write(
        &app_path,
        r#"
            import { Component } from '@angular/core';

            @Component({
                selector: 'app-x',
                templateUrl: './nested/x.html',
            })
            export class AppComponent {}
        "#,
    )
    .unwrap();

    let root_str = root.to_string_lossy().into_owned();
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some(tsconfig_path.to_string_lossy().into_owned()),
        optimize: Some(true),
        virtual_files: Some(angular_core_stub(&root_str)),
        ..Default::default()
    })
    .unwrap();

    let app_path_str = app_path.to_string_lossy().into_owned();
    let initial = analyzer
        .get_metadata_for_file(app_path_str.clone())
        .expect("initial app.ts metadata");
    assert_eq!(
        initial.classes[0]
            .component
            .as_ref()
            .and_then(|c| c.template.as_deref()),
        Some("<p>V1</p>")
    );

    // Delete the entire `real_src/nested` directory, create `bin/nested/x.html`, and report the
    // deletion through the symlinked parent path `link_src/nested/x.html` (`preserveSymlinks` is
    // `false` by default).
    std::fs::remove_dir_all(real_src.join("nested")).unwrap();
    std::fs::write(&bin_html, "<p>V2</p>").unwrap();

    let invalidated = analyzer
        .invalidate_files(vec![
            FileInvalidation {
                file_path: link_src
                    .join("nested/x.html")
                    .to_string_lossy()
                    .into_owned(),
                update_type: FileUpdateType::Deleted,
                id_kind: None,
            },
            FileInvalidation {
                file_path: bin_html.to_string_lossy().into_owned(),
                update_type: FileUpdateType::Created,
                id_kind: None,
            },
        ])
        .unwrap();

    assert!(
        invalidated.contains(&app_path_str),
        "expected app.ts to be invalidated when deleted subdir template moved across rootDirs, got {invalidated:?}"
    );
    let updated = analyzer
        .get_metadata_for_file(app_path_str)
        .expect("updated app.ts metadata");
    assert_eq!(
        updated.classes[0]
            .component
            .as_ref()
            .and_then(|c| c.template.as_deref()),
        Some("<p>V2</p>")
    );
}

#[test]
fn test_canonical_paths_does_not_fall_back_across_root_dirs() {
    let dir = tempfile::TempDir::new().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let src_dir = root.join("src");
    let bin_dir = root.join("bin");
    std::fs::create_dir_all(&src_dir).unwrap();
    std::fs::create_dir_all(bin_dir.join("nested")).unwrap();

    #[cfg(unix)]
    let link_src = {
        let link = root.join("link_src");
        std::os::unix::fs::symlink(&src_dir, &link).unwrap();
        link
    };

    let tsconfig_path = root.join("tsconfig.json");
    std::fs::write(
        &tsconfig_path,
        r#"{
            "compilerOptions": {
                "rootDirs": ["./src", "./bin"]
            },
            "files": ["src/app.ts"]
        }"#,
    )
    .unwrap();
    std::fs::write(src_dir.join("app.ts"), "export const app = 1;").unwrap();
    std::fs::write(bin_dir.join("x.html"), "<p>bin</p>").unwrap();
    std::fs::write(bin_dir.join("nested/x.html"), "<p>bin nested</p>").unwrap();

    let root_str = root.to_string_lossy().into_owned();
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some(tsconfig_path.to_string_lossy().into_owned()),
        optimize: Some(true),
        virtual_files: Some(angular_core_stub(&root_str)),
        ..Default::default()
    })
    .unwrap();

    let deleted_src_html = src_dir.join("x.html").to_string_lossy().into_owned();
    let deleted_nested_missing = src_dir
        .join("nested/missing.html")
        .to_string_lossy()
        .into_owned();

    assert_eq!(
        analyzer.canonical_paths(vec![
            deleted_src_html.clone(),
            deleted_nested_missing.clone(),
        ]),
        vec![deleted_src_html, deleted_nested_missing]
    );

    #[cfg(unix)]
    {
        let deleted_via_symlink = link_src
            .join("nested/x.html")
            .to_string_lossy()
            .into_owned();
        let expected_canonical = src_dir.join("nested/x.html").to_string_lossy().into_owned();
        assert_eq!(
            analyzer.canonical_paths(vec![deleted_via_symlink]),
            vec![expected_canonical]
        );
    }
}

#[test]
fn test_invalidate_changed_then_deleted_after_unlink_preserves_root_dirs_peer() {
    let dir = tempfile::TempDir::new().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let src_dir = root.join("src");
    let bin_dir = root.join("bin");
    std::fs::create_dir_all(&src_dir).unwrap();
    std::fs::create_dir_all(&bin_dir).unwrap();

    let tsconfig_path = root.join("tsconfig.json");
    std::fs::write(
        &tsconfig_path,
        r#"{
            "compilerOptions": {
                "rootDirs": ["./src", "./bin"]
            },
            "files": ["src/app.ts", "bin/peer.ts"]
        }"#,
    )
    .unwrap();

    let src_html = src_dir.join("x.html");
    let bin_html = bin_dir.join("x.html");
    std::fs::write(&src_html, "<p>src disk</p>").unwrap();
    std::fs::write(&bin_html, "<p>bin disk</p>").unwrap();

    let src_app = src_dir.join("app.ts");
    std::fs::write(
        &src_app,
        r#"
            import { Component } from '@angular/core';
            @Component({ selector: 'app-src', templateUrl: './x.html' })
            export class SrcComponent {}
        "#,
    )
    .unwrap();
    let bin_peer = bin_dir.join("peer.ts");
    std::fs::write(
        &bin_peer,
        r#"
            import { Component } from '@angular/core';
            @Component({ selector: 'app-bin', templateUrl: './x.html' })
            export class BinComponent {}
        "#,
    )
    .unwrap();

    let root_str = root.to_string_lossy().into_owned();
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some(tsconfig_path.to_string_lossy().into_owned()),
        optimize: Some(true),
        virtual_files: Some(angular_core_stub(&root_str)),
        ..Default::default()
    })
    .unwrap();

    let src_app_str = src_app.to_string_lossy().into_owned();
    let bin_peer_str = bin_peer.to_string_lossy().into_owned();
    let src_html_str = src_html.to_string_lossy().into_owned();
    let bin_html_str = bin_html.to_string_lossy().into_owned();

    // Give `bin/x.html` a live virtual overlay and populate both components' metadata.
    analyzer
        .update_file_content(vec![FileUpdate {
            file_path: bin_html_str.clone(),
            content: "<p>bin virtual</p>".to_string(),
            id_kind: None,
            format: None,
        }])
        .unwrap();
    assert_eq!(
        analyzer
            .get_metadata_for_file(src_app_str.clone())
            .unwrap()
            .classes[0]
            .component
            .as_ref()
            .and_then(|c| c.template.as_deref()),
        Some("<p>src disk</p>")
    );
    assert_eq!(
        analyzer
            .get_metadata_for_file(bin_peer_str.clone())
            .unwrap()
            .classes[0]
            .component
            .as_ref()
            .and_then(|c| c.template.as_deref()),
        Some("<p>bin virtual</p>")
    );

    // Unlink `src/x.html` on disk, then report a racy `[Changed, Deleted]` batch for `src/x.html`.
    std::fs::remove_file(&src_html).unwrap();
    let invalidated = analyzer
        .invalidate_files(vec![
            FileInvalidation {
                file_path: src_html_str.clone(),
                update_type: FileUpdateType::Changed,
                id_kind: None,
            },
            FileInvalidation {
                file_path: src_html_str,
                update_type: FileUpdateType::Deleted,
                id_kind: None,
            },
        ])
        .unwrap();

    assert!(
        invalidated.contains(&src_app_str),
        "expected src/app.ts to be invalidated, got {invalidated:?}"
    );
    assert!(
        !invalidated.contains(&bin_peer_str),
        "expected bin/peer.ts to remain unaffected, got {invalidated:?}"
    );
    assert_eq!(
        analyzer.get_file_content(bin_html_str).unwrap(),
        "<p>bin virtual</p>"
    );
    assert_eq!(
        analyzer.get_metadata_for_file(src_app_str).unwrap().classes[0]
            .component
            .as_ref()
            .and_then(|c| c.template.as_deref()),
        Some("<p>bin virtual</p>")
    );
}

#[test]
fn test_update_file_content_shadowing_create_does_not_overwrite_root_dirs_peer() {
    let dir = tempfile::TempDir::new().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let src_dir = root.join("src");
    let bin_dir = root.join("bin");
    std::fs::create_dir_all(&src_dir).unwrap();
    std::fs::create_dir_all(&bin_dir).unwrap();

    let tsconfig_path = root.join("tsconfig.json");
    std::fs::write(
        &tsconfig_path,
        r#"{
            "compilerOptions": {
                "rootDirs": ["./src", "./bin"]
            },
            "files": ["src/app.ts"]
        }"#,
    )
    .unwrap();
    std::fs::write(src_dir.join("app.ts"), "export const app = 1;").unwrap();

    let src_html = src_dir.join("x.html");
    let bin_html = bin_dir.join("x.html");
    std::fs::write(&bin_html, "<p>bin disk</p>").unwrap();

    let root_str = root.to_string_lossy().into_owned();
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some(tsconfig_path.to_string_lossy().into_owned()),
        optimize: Some(true),
        virtual_files: Some(angular_core_stub(&root_str)),
        ..Default::default()
    })
    .unwrap();

    let src_html_str = src_html.to_string_lossy().into_owned();
    let bin_html_str = bin_html.to_string_lossy().into_owned();

    // Upsert a brand-new virtual file at `src/x.html` while `bin/x.html` exists on disk.
    let updated = analyzer
        .update_file_content(vec![FileUpdate {
            file_path: src_html_str.clone(),
            content: "<p>src virtual</p>".to_string(),
            id_kind: None,
            format: None,
        }])
        .unwrap();

    assert_eq!(updated, vec![src_html_str.clone()]);
    assert_eq!(
        analyzer.get_file_content(src_html_str).unwrap(),
        "<p>src virtual</p>"
    );
    assert_eq!(
        analyzer.get_file_content(bin_html_str).unwrap(),
        "<p>bin disk</p>"
    );
}

/// The Angular CLI's `tsconfig.app.json` lists only `main.ts`; the NgModule and everything it
/// declares join the program because `main.ts` imports them. `C1`'s template matches `D`, which
/// `MModule` declares next to it.
pub(super) fn cli_shaped_ngmodule_project() -> HashMap<String, String> {
    let files = [
        ("/project/tsconfig.json", r#"{"files": ["main.ts"]}"#),
        (
            "/project/main.ts",
            r#"
                import {MModule} from './m.module';
                export const root = MModule;
            "#,
        ),
        (
            "/project/m.module.ts",
            r#"
                import {NgModule} from '@angular/core';
                import {C1} from './c1.component';
                import {C2} from './c2.component';
                import {D} from './d.directive';
                @NgModule({declarations: [C1, C2, D]})
                export class MModule {}
            "#,
        ),
        (
            "/project/c1.component.ts",
            r#"
                import {Component} from '@angular/core';
                @Component({selector: 'c1', template: '<div d></div>', standalone: false})
                export class C1 {}
            "#,
        ),
        (
            "/project/c2.component.ts",
            r#"
                import {Component} from '@angular/core';
                @Component({selector: 'c2', template: '<span d></span>', standalone: false})
                export class C2 {}
            "#,
        ),
        (
            "/project/d.directive.ts",
            r#"
                import {Directive} from '@angular/core';
                @Directive({selector: '[d]', standalone: false})
                export class D {}
            "#,
        ),
    ];
    files
        .into_iter()
        .map(|(path, content)| (path.to_string(), content.to_string()))
        .collect()
}

/// An NgModule reached from the tsconfig root files only through imports still owns its
/// declarations. ngtsc analyzes every file of the program (the roots plus their import closure),
/// so `LocalModuleScopeRegistry` learns `C1`'s declaring module and `C1` compiles with
/// `dependencies: [D]`.
#[test]
fn test_ngmodule_reached_through_imports_owns_its_declarations() {
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(cli_shaped_ngmodule_project()),
        ..Default::default()
    })
    .unwrap();

    for (file, class_name) in [
        ("/project/c1.component.ts", "C1"),
        ("/project/c2.component.ts", "C2"),
    ] {
        let metadata = analyzer
            .get_metadata_for_file(file.to_string())
            .expect("component metadata");
        let component = metadata
            .classes
            .iter()
            .find(|c| c.class_name.as_deref() == Some(class_name))
            .and_then(|c| c.component.as_ref())
            .expect("component class");
        assert_eq!(
            component
                .declaring_ng_module
                .as_ref()
                .map(|m| m.file_path.as_str()),
            Some("/project/m.module.ts"),
            "{class_name} must be owned by MModule"
        );
        let declarations: Vec<&str> = component
            .resolved_declarations
            .as_ref()
            .expect("resolved_declarations")
            .iter()
            .map(|d| d.name.as_str())
            .collect();
        assert!(
            declarations.contains(&"D"),
            "{class_name}'s scope must include D, got {declarations:?}"
        );
    }

    let metadata = analyzer
        .get_metadata_for_file("/project/d.directive.ts".to_string())
        .expect("directive metadata");
    let directive = metadata
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("D"))
        .and_then(|c| c.directive.as_ref())
        .expect("directive class");
    assert_eq!(
        directive
            .declaring_ng_module
            .as_ref()
            .map(|m| m.file_path.as_str()),
        Some("/project/m.module.ts"),
        "D must be owned by MModule"
    );
}

/// The component → NgModule mapping reads NgModules outside the root files, so it must record
/// them as dependencies: editing one re-derives the owner of an already-analyzed component,
/// exactly as a fresh analyzer over the edited files would.
#[test]
fn test_editing_ngmodule_reached_through_imports_refreshes_declaring_module() {
    let declaring_module_of_c1 = |analyzer: &Analyzer| {
        let metadata = analyzer
            .get_metadata_for_file("/project/c1.component.ts".to_string())
            .expect("c1 metadata");
        metadata
            .classes
            .iter()
            .find(|c| c.class_name.as_deref() == Some("C1"))
            .and_then(|c| c.component.as_ref())
            .expect("C1 component")
            .declaring_ng_module
            .as_ref()
            .map(|m| m.file_path.clone())
    };
    let analyzer_for = |files: HashMap<String, String>| {
        Analyzer::new(AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(true),
            virtual_files: Some(files),
            ..Default::default()
        })
        .unwrap()
    };

    let module_without_c1 = r#"
        import {NgModule} from '@angular/core';
        import {C2} from './c2.component';
        import {D} from './d.directive';
        @NgModule({declarations: [C2, D]})
        export class MModule {}
    "#;
    let mut files = cli_shaped_ngmodule_project();
    let module_with_c1 = files["/project/m.module.ts"].clone();
    files.insert(
        "/project/m.module.ts".to_string(),
        module_without_c1.to_string(),
    );

    let analyzer = analyzer_for(files.clone());
    assert_eq!(declaring_module_of_c1(&analyzer), None);

    analyzer
        .update_file_content(vec![FileUpdate {
            file_path: "/project/m.module.ts".to_string(),
            content: module_with_c1.clone(),
            id_kind: None,
            format: None,
        }])
        .unwrap();
    files.insert("/project/m.module.ts".to_string(), module_with_c1);
    let fresh = declaring_module_of_c1(&analyzer_for(files));
    assert_eq!(fresh.as_deref(), Some("/project/m.module.ts"));
    assert_eq!(declaring_module_of_c1(&analyzer), fresh);

    analyzer
        .update_file_content(vec![FileUpdate {
            file_path: "/project/m.module.ts".to_string(),
            content: module_without_c1.to_string(),
            id_kind: None,
            format: None,
        }])
        .unwrap();
    assert_eq!(declaring_module_of_c1(&analyzer), None);
}

/// The Angular CLI's lazy feature-module pattern: `main.ts` statically imports the routes, and the
/// router reaches `lazy/lazy.module.ts` only through `loadChildren`'s dynamic import, written here
/// as `lazy_import`. `LazyCmp`'s template matches `LazyDir`, which `LazyModule` declares next to
/// it. `directive_prelude` is spliced into `lazy.directive.ts` above `LazyDir`.
fn lazy_ngmodule_project(lazy_import: &str, directive_prelude: &str) -> HashMap<String, String> {
    let routes = r#"
        export const routes = [
            {path: 'lazy', loadChildren: () => LAZY_IMPORT.then((m) => m.LazyModule)},
        ];
    "#
    .replace("LAZY_IMPORT", lazy_import);
    let directive = r#"
        import {Directive} from '@angular/core';
        DIRECTIVE_PRELUDE
        @Directive({selector: '[lazyDir]', standalone: false})
        export class LazyDir {}
    "#
    .replace("DIRECTIVE_PRELUDE", directive_prelude);
    let module = r#"
        import {NgModule} from '@angular/core';
        import {LazyCmp} from './lazy.component';
        import {LazyDir} from './lazy.directive';
        @NgModule({declarations: [LazyCmp, LazyDir]})
        export class LazyModule {}
    "#;
    let component = r#"
        import {Component} from '@angular/core';
        @Component({selector: 'lazy-cmp', template: '<div lazyDir></div>', standalone: false})
        export class LazyCmp {}
    "#;
    let main = r#"
        import {routes} from './app.routes';
        export const root = routes;
    "#;
    [
        (
            "/project/tsconfig.json",
            r#"{"files": ["main.ts"]}"#.to_string(),
        ),
        ("/project/main.ts", main.to_string()),
        ("/project/app.routes.ts", routes),
        ("/project/lazy/lazy.module.ts", module.to_string()),
        ("/project/lazy/lazy.component.ts", component.to_string()),
        ("/project/lazy/lazy.directive.ts", directive),
    ]
    .into_iter()
    .map(|(path, content)| (path.to_string(), content))
    .collect()
}

/// `LazyCmp`'s component metadata, fetched on demand as the language service and `processFile` do.
fn lazy_component_metadata(
    files: HashMap<String, String>,
) -> crate::types::metadata::ComponentMetadata {
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(files),
        ..Default::default()
    })
    .unwrap();
    analyzer
        .get_metadata_for_file("/project/lazy/lazy.component.ts".to_string())
        .expect("LazyCmp metadata")
        .classes
        .into_iter()
        .find(|c| c.class_name.as_deref() == Some("LazyCmp"))
        .and_then(|c| c.component)
        .expect("LazyCmp component")
}

/// A dynamic `import()` with a string-literal-like specifier puts its target into the TypeScript
/// program (`collectExternalModuleReferences`), so ngtsc analyzes a lazy-loaded NgModule like any
/// other: `ngc` compiles `LazyCmp` with `dependencies: [LazyDir]` for both spellings below.
#[test]
fn test_ngmodule_reached_through_dynamic_import_owns_its_declarations() {
    for lazy_import in [
        "import('./lazy/lazy.module')",
        "import(`./lazy/lazy.module`)",
    ] {
        let component = lazy_component_metadata(lazy_ngmodule_project(lazy_import, ""));
        assert_eq!(
            component
                .declaring_ng_module
                .as_ref()
                .map(|m| m.file_path.as_str()),
            Some("/project/lazy/lazy.module.ts"),
            "{lazy_import}: LazyCmp must be owned by LazyModule"
        );
        let declarations: Vec<&str> = component
            .resolved_declarations
            .as_ref()
            .expect("resolved_declarations")
            .iter()
            .map(|d| d.name.as_str())
            .collect();
        assert!(
            declarations.contains(&"LazyDir"),
            "{lazy_import}: LazyCmp's scope must include LazyDir, got {declarations:?}"
        );
    }
}

/// A literal import type brings its target into the program too (`isLiteralImportTypeNode`):
/// with `app.routes.ts` naming `lazy.module.ts` only in a type, `ngc` still compiles all five files
/// and `LazyCmp` with `dependencies: [LazyDir]`, for both spellings below.
#[test]
fn test_ngmodule_reached_through_import_type_owns_its_declarations() {
    for type_reference in [
        "export type Lazy = import('./lazy/lazy.module').LazyModule;",
        "export type LazyExports = typeof import('./lazy/lazy.module');",
    ] {
        let mut files = lazy_ngmodule_project("import('./lazy/lazy.module')", "");
        files.insert(
            "/project/app.routes.ts".to_string(),
            format!("{type_reference}\nexport const routes: unknown[] = [];\n"),
        );
        let component = lazy_component_metadata(files);
        assert_eq!(
            component
                .declaring_ng_module
                .as_ref()
                .map(|m| m.file_path.as_str()),
            Some("/project/lazy/lazy.module.ts"),
            "{type_reference}: LazyCmp must be owned by LazyModule"
        );
    }
}

/// Cycle detection must see the static imports *inside* a lazy-loaded subtree, and must not count
/// the dynamic `import()` that reaches it. With `lazy.directive.ts` statically importing
/// `lazy.component.ts`, `ngc` falls back to remote scoping
/// (`ɵɵsetComponentScope(LazyCmp, [LazyDir], [])`); with a dynamic `import()` back-edge instead,
/// it emits `dependencies: [LazyDir]` directly — ngtsc's `ImportGraph` scans static imports only.
#[test]
fn test_import_cycle_inside_lazy_loaded_ngmodule() {
    for (directive_prelude, cycle_prone) in [
        (
            "import {LazyCmp} from './lazy.component';\nexport const host = LazyCmp;",
            Some(true),
        ),
        (
            "export const loadHost = () => import('./lazy.component');",
            None,
        ),
    ] {
        let component = lazy_component_metadata(lazy_ngmodule_project(
            "import('./lazy/lazy.module')",
            directive_prelude,
        ));
        let lazy_dir = component
            .resolved_declarations
            .as_ref()
            .expect("resolved_declarations")
            .iter()
            .find(|d| d.name == "LazyDir")
            .unwrap_or_else(|| panic!("{directive_prelude}: LazyCmp's scope must include LazyDir"));
        assert_eq!(lazy_dir.cycle_prone, cycle_prone, "{directive_prelude}");
    }
}

/// The streaming coordinator emits every file of the program, lazy-loaded ones included, as `ngc`
/// does — otherwise `ngp --out` drops the lazy chunk's sources from the output. Covers local mode
/// grouping chunks by NgModule (`generateExtraImportsInLocalMode`) too: there `LazyModule` lies
/// outside the tsconfig roots, so its declarations are streamed as ownerless and the module's
/// chunk must still be flushed.
#[test]
fn test_streaming_includes_files_reached_through_dynamic_import() {
    let files = lazy_ngmodule_project("import('./lazy/lazy.module')", "");
    let mut chunked_local = files.clone();
    chunked_local.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["main.ts"], "angularCompilerOptions": {"generateExtraImportsInLocalMode": true}}"#
            .to_string(),
    );
    for (mode, files, optimize) in [
        ("local", &files, false),
        ("local, chunked by NgModule", &chunked_local, false),
        ("optimized", &files, true),
    ] {
        let entries: Vec<(&str, &str)> = files
            .iter()
            .map(|(path, content)| (path.as_str(), content.as_str()))
            .collect();
        let results = crate::test_utils::run_analyzer(
            crate::test_utils::create_test_fs(&entries),
            "/project/tsconfig.json",
            optimize,
        );
        let mut streamed: Vec<&str> = results.iter().map(|r| r.file_path.as_str()).collect();
        streamed.sort_unstable();
        assert_eq!(
            streamed,
            [
                "/project/app.routes.ts",
                "/project/lazy/lazy.component.ts",
                "/project/lazy/lazy.directive.ts",
                "/project/lazy/lazy.module.ts",
                "/project/main.ts",
            ],
            "{mode}"
        );
    }
}

/// When a component's declaring `@NgModule` appears later in the same file:
/// - Declarations re-exported by imported `@NgModule`s (no local identifier in the component file,
///   even if the symbol is also imported at the top of the file) emit as `ExternalExpr`
///   (`i1.ExtDir`) in `ngtsc` and must not be marked `is_forward_ref`.
/// - Cross-file declarations referenced directly by identifier in the later `@NgModule` have a
///   local identifier at the `@NgModule` position (`module_span_start > comp_span_start`) and are
///   marked `is_forward_ref`, matching `ngtsc`'s `LocalIdentifierStrategy` +
///   `isExpressionForwardReference`.
/// - Same-file declarations are marked `is_forward_ref` only when declared after the component.
#[test]
fn test_same_file_ngmodule_after_component_only_marks_later_same_file_decls_forward_ref() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts", "ext_dir.ts", "direct_ext_dir.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/ext_dir.ts".to_string(),
        r#"
            import {Directive, NgModule} from '@angular/core';
            @Directive({selector: '[extDir]', standalone: false})
            export class ExtDir {}
            @NgModule({declarations: [ExtDir], exports: [ExtDir]})
            export class ExtModule {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/direct_ext_dir.ts".to_string(),
        r#"
            import {Directive} from '@angular/core';
            @Directive({selector: '[directExtDir]', standalone: false})
            export class DirectExtDir {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component, Directive, NgModule} from '@angular/core';
            import {ExtModule, ExtDir} from './ext_dir';
            import {DirectExtDir} from './direct_ext_dir';

            @Directive({selector: '[earlyDir]', standalone: false})
            export class EarlyDir {}

            @Component({
                selector: 'app-cmp',
                template: '<div extDir directExtDir earlyDir lateDir></div>',
                standalone: false,
            })
            export class AppCmp {}

            @Directive({selector: '[lateDir]', standalone: false})
            export class LateDir {}

            @NgModule({
                imports: [ExtModule],
                declarations: [EarlyDir, AppCmp, LateDir, DirectExtDir],
            })
            export class AppModule {}
        "#
        .to_string(),
    );

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    let app_meta = analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .expect("app.ts metadata");
    let component = app_meta
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("AppCmp"))
        .and_then(|c| c.component.as_ref())
        .expect("AppCmp component");
    let decls = component
        .resolved_declarations
        .as_ref()
        .expect("resolved_declarations");

    let is_fw = |name: &str| {
        decls
            .iter()
            .find(|d| d.name == name)
            .unwrap_or_else(|| panic!("missing {name} in scope"))
            .is_forward_ref
    };
    assert!(
        !is_fw("ExtDir"),
        "re-exported cross-file declaration without local identifier must not be marked is_forward_ref"
    );
    assert!(
        is_fw("DirectExtDir"),
        "directly referenced cross-file declaration in later same-file NgModule must be marked is_forward_ref"
    );
    assert!(
        !is_fw("EarlyDir"),
        "earlier same-file declaration must not be marked is_forward_ref"
    );
    assert!(
        is_fw("LateDir"),
        "later same-file declaration must be marked is_forward_ref"
    );
}

#[test]
fn test_directive_metadata_shape_diagnostics() {
    let cases: Vec<(&str, &str, u32, &str, &str)> = vec![
        (
            "/project/host-type.ts",
            r#"
            import { Directive } from '@angular/core';
            @Directive({ selector: 'test-dir', host: 'invalid-host-type' })
            export class TestDir {}
            "#,
            1010,
            "Decorator host metadata must be an object\n  Value is of type 'string'.",
            "'invalid-host-type'",
        ),
        (
            "/project/host-value.ts",
            r#"
            import { Directive } from '@angular/core';
            @Directive({ selector: 'test-dir', host: {'key': ['invalid-host-value']} })
            export class TestDir {}
            "#,
            1010,
            "Decorator host metadata must be a string -> string object, but found unparseable value\n  Value is of type '[string]'.",
            "{'key': ['invalid-host-value']}",
        ),
        (
            "/project/queries-type.ts",
            r#"
            import { Directive } from '@angular/core';
            @Directive({ selector: 'test-dir', queries: 'invalid-queries-type' })
            export class TestDir {}
            "#,
            1010,
            "Decorator queries metadata must be an object literal",
            "'invalid-queries-type'",
        ),
        (
            "/project/queries-value.ts",
            r#"
            import { Directive, Input } from '@angular/core';
            @Directive({ selector: 'test-dir', queries: { myViewQuery: new Input() } })
            export class TestDir {}
            "#,
            1010,
            "Decorator query metadata must be an instance of a query type",
            "{ myViewQuery: new Input() }",
        ),
        (
            "/project/predicate.ts",
            r#"
            import { Component, ContentChild } from '@angular/core';
            @Component({ selector: 'test-cmp', template: '...' })
            export class TestCmp {
                @ContentChild({'invalid-predicate-type': true}) foo: any;
            }
            "#,
            1010,
            "@ContentChild predicate cannot be interpreted\n  Value is of type '{ 'invalid-predicate-type': boolean }'.",
            "{'invalid-predicate-type': true}",
        ),
        (
            "/project/host-binding-arity.ts",
            r#"
            import { Component, HostBinding } from '@angular/core';
            @Component({ selector: 'test-cmp', template: '...' })
            export class TestCmp {
                @HostBinding('name', 'invalid-extra-arg') foo: any;
            }
            "#,
            1002,
            "@HostBinding can have at most one argument, got 2 argument(s)",
            "@HostBinding('name', 'invalid-extra-arg')",
        ),
        (
            "/project/ng-module-arg.ts",
            r#"
            import { NgModule } from '@angular/core';
            @NgModule('invalidNgModuleArgumentType')
            export class MyModule {}
            "#,
            1001,
            "@NgModule argument must be an object literal",
            "'invalidNgModuleArgumentType'",
        ),
        (
            "/project/injectable-arg.ts",
            r#"
            import { Injectable } from '@angular/core';
            @Injectable('invalid')
            export class TestProvider {}
            "#,
            1001,
            "@Injectable argument must be an object literal",
            "'invalid'",
        ),
        (
            "/project/injectable-bare.ts",
            r#"
            import { Injectable } from '@angular/core';
            @Injectable
            export class TestProvider {}
            "#,
            1003,
            "@Injectable must be called",
            "@Injectable",
        ),
        (
            "/project/component-arity.ts",
            r#"
            import { Component as Cmp } from '@angular/core';
            @Cmp({ selector: 'test-cmp', template: '...' }, {})
            export class TestCmp {}
            "#,
            1002,
            "Incorrect number of arguments to @Cmp decorator",
            "@Cmp({ selector: 'test-cmp', template: '...' }, {})",
        ),
        (
            "/project/pipe-arg.ts",
            r#"
            import { Pipe } from '@angular/core';
            @Pipe(('name' as any))
            export class TestPipe {}
            "#,
            1001,
            "@Pipe must have a literal argument",
            "'name'",
        ),
        (
            "/project/pipe-bare.ts",
            r#"
            import { Pipe } from '@angular/core';
            @Pipe
            export class TestPipe {}
            "#,
            1003,
            "@Pipe must be called",
            "@Pipe",
        ),
        (
            "/project/ng-module-bare.ts",
            r#"
            import { NgModule } from '@angular/core';
            @NgModule
            export class TestModule {}
            "#,
            1002,
            "Incorrect number of arguments to @NgModule decorator",
            "@NgModule",
        ),
        (
            "/project/ng-module-arity.ts",
            r#"
            import { NgModule } from '@angular/core';
            @NgModule({}, {})
            export class TestModule {}
            "#,
            1002,
            "Incorrect number of arguments to @NgModule decorator",
            "@NgModule({}, {})",
        ),
        (
            "/project/encapsulation.ts",
            r#"
            import { Component } from '@angular/core';
            @Component({ selector: 'test-cmp', template: '...', encapsulation: 'invalid-value' })
            export class TestCmp {}
            "#,
            1010,
            "encapsulation must be a member of ViewEncapsulation enum from @angular/core\n  Value is of type 'string'.",
            "'invalid-value'",
        ),
        (
            "/project/change-detection.ts",
            r#"
            import { Component } from '@angular/core';
            @Component({ selector: 'test-cmp', template: '...', changeDetection: 1 })
            export class TestCmp {}
            "#,
            1010,
            "changeDetection must be a member of ChangeDetectionStrategy enum from @angular/core\n  Value is of type 'number'.",
            "1",
        ),
        (
            "/project/two-primary.ts",
            r#"
            import { Component, Directive } from '@angular/core';
            @Component({ selector: 'test', template: 'test' })
            @Directive({ selector: 'test' })
            export class ShouldNotCompile {}
            "#,
            1006,
            "Cannot combine @Component and @Directive decorators on the same class",
            "@Component({ selector: 'test', template: 'test' })\n            @Directive({ selector: 'test' })\n            export class ShouldNotCompile {}",
        ),
        (
            "/project/duplicate-component.ts",
            r#"
            import { Component } from '@angular/core';
            @Component({ selector: 'first', template: '' })
            @Component({ selector: 'second', template: '' })
            export class DuplicateComponent {}
            "#,
            1006,
            "Cannot apply @Component decorator more than once on the same class",
            "@Component({ selector: 'first', template: '' })\n            @Component({ selector: 'second', template: '' })\n            export class DuplicateComponent {}",
        ),
        (
            "/project/duplicate-directive.ts",
            r#"
            import { Directive } from '@angular/core';
            @Directive({ selector: '[a]' })
            @Directive({ selector: '[b]' })
            export class DuplicateDirective {}
            "#,
            1006,
            "Cannot apply @Directive decorator more than once on the same class",
            "@Directive({ selector: '[a]' })\n            @Directive({ selector: '[b]' })\n            export class DuplicateDirective {}",
        ),
        (
            "/project/duplicate-pipe.ts",
            r#"
            import { Pipe } from '@angular/core';
            @Pipe({ name: 'a' })
            @Pipe({ name: 'b' })
            export class DuplicatePipe {}
            "#,
            1006,
            "Cannot apply @Pipe decorator more than once on the same class",
            "@Pipe({ name: 'a' })\n            @Pipe({ name: 'b' })\n            export class DuplicatePipe {}",
        ),
        (
            "/project/duplicate-ngmodule.ts",
            r#"
            import { NgModule } from '@angular/core';
            @NgModule({})
            @NgModule({})
            export class DuplicateModule {}
            "#,
            1006,
            "Cannot apply @NgModule decorator more than once on the same class",
            "@NgModule({})\n            @NgModule({})\n            export class DuplicateModule {}",
        ),
        (
            "/project/duplicate-injectable.ts",
            r#"
            import { Injectable } from '@angular/core';
            @Injectable({ providedIn: 'root' })
            @Injectable()
            export class DuplicateInjectable {}
            "#,
            1006,
            "Cannot apply @Injectable decorator more than once on the same class",
            "@Injectable({ providedIn: 'root' })\n            @Injectable()\n            export class DuplicateInjectable {}",
        ),
        (
            "/project/duplicate-service.ts",
            r#"
            import { Service } from '@angular/core';
            @Service()
            @Service()
            export class DuplicateService {}
            "#,
            1006,
            "Cannot apply @Service decorator more than once on the same class",
            "@Service()\n            @Service()\n            export class DuplicateService {}",
        ),
        (
            "/project/duplicate-uncalled-and-called-component.ts",
            r#"
            import { Component } from '@angular/core';
            @Component
            @Component({ selector: 'second', template: '' })
            export class UncalledAndCalledComponent {}
            "#,
            1006,
            "Cannot apply @Component decorator more than once on the same class",
            "@Component\n            @Component({ selector: 'second', template: '' })\n            export class UncalledAndCalledComponent {}",
        ),
        (
            "/project/duplicate-uncalled-component.ts",
            r#"
            import { Component } from '@angular/core';
            @Component
            @Component
            export class TwoUncalledComponents {}
            "#,
            1006,
            "Cannot apply @Component decorator more than once on the same class",
            "@Component\n            @Component\n            export class TwoUncalledComponents {}",
        ),
        (
            "/project/service-collision.ts",
            r#"
            import { Service, Pipe } from '@angular/core';
            @Service()
            @Pipe({ name: 'foo' })
            export class TestService {}
            "#,
            1006,
            "Cannot combine @Service and @Pipe decorators on the same class",
            "@Pipe({ name: 'foo' })",
        ),
        (
            "/project/injectable-service-collision.ts",
            r#"
            import { Injectable, Service } from '@angular/core';
            @Injectable()
            @Service()
            export class TestInjectableService {}
            "#,
            1006,
            "Cannot combine @Injectable and @Service decorators on the same class",
            "@Injectable()",
        ),
        (
            "/project/service-ctor.ts",
            r#"
            import { Service } from '@angular/core';
            class Dep {}
            @Service()
            export class TestService {
                constructor(dep: Dep) {}
            }
            "#,
            2028,
            "@Service class cannot use constructor dependency injection. Use the `inject` function instead.",
            "TestService",
        ),
        (
            "/project/service-bare.ts",
            r#"
            import { Service } from '@angular/core';
            @Service
            export class TestService {}
            "#,
            1003,
            "@Service must be called",
            "@Service",
        ),
        (
            "/project/service-auto-provided.ts",
            r#"
            import { Service } from '@angular/core';
            @Service({ autoProvided: 1 })
            export class TestService {}
            "#,
            1010,
            "`autoProvided` property must be a boolean literal",
            "{ autoProvided: 1 }",
        ),
        (
            "/project/bootstrap-standalone.ts",
            r#"
            import { Component, NgModule } from '@angular/core';
            @Component({ selector: 'standalone-component', template: '...' })
            class StandaloneComponent {}
            @NgModule({ bootstrap: [StandaloneComponent] })
            class BootstrapModule {}
            "#,
            6009,
            "The `StandaloneComponent` class is a standalone component, which can not be used in the `@NgModule.bootstrap` array. Use the `bootstrapApplication` function for bootstrap instead.",
            "[StandaloneComponent]",
        ),
        (
            "/project/bootstrap-forward-ref.ts",
            r#"
            import { Component, NgModule, forwardRef } from '@angular/core';
            @NgModule({ bootstrap: [forwardRef(() => StandaloneComponent)] })
            class BootstrapModule {}
            @Component({ selector: 'standalone-component', template: '...' })
            class StandaloneComponent {}
            "#,
            6009,
            "The `StandaloneComponent` class is a standalone component, which can not be used in the `@NgModule.bootstrap` array. Use the `bootstrapApplication` function for bootstrap instead.",
            "[forwardRef(() => StandaloneComponent)]",
        ),
        (
            "/project/declared-no-selector.ts",
            r#"
            import { Directive, NgModule } from '@angular/core';
            @Directive({ standalone: false })
            export class BaseDir {}
            @NgModule({ declarations: [BaseDir] })
            export class MyModule {}
            "#,
            2004,
            "Directive BaseDir has no selector, please add it!",
            "@Directive({ standalone: false })\n            export class BaseDir {}",
        ),
        (
            "/project/input-decorator-on-signal.ts",
            r#"
            import { Directive, Input, input } from '@angular/core';
            @Directive()
            export class TestDir {
                @Input() data = input('test');
            }
            "#,
            1050,
            "Using @Input with a signal input is not allowed.",
            "@Input()",
        ),
        (
            "/project/output-decorator-on-model.ts",
            r#"
            import { Directive, Output, model } from '@angular/core';
            @Directive()
            export class TestDir {
                @Output() data = model(0);
            }
            "#,
            1050,
            "Using @Output with a model input is not allowed.",
            "@Output()",
        ),
        (
            "/project/output-decorator-on-output.ts",
            r#"
            import { Directive, Output, output } from '@angular/core';
            @Directive()
            export class TestDir {
                @Output() click = output();
            }
            "#,
            1050,
            "Using \"@Output\" with \"output()\" is not allowed.",
            "@Output()",
        ),
        (
            "/project/signal-input-in-inputs.ts",
            r#"
            import { Directive, input } from '@angular/core';
            @Directive({ inputs: ['data'] })
            export class TestDir {
                data = input('test');
            }
            "#,
            1051,
            "Input \"data\" is also declared as non-signal in @Directive.",
            "data = input('test');",
        ),
        (
            "/project/output-in-outputs.ts",
            r#"
            import { Component, output } from '@angular/core';
            @Component({ selector: 'test', template: '', outputs: ['click'] })
            export class TestCmp {
                click = output();
            }
            "#,
            1051,
            "Output \"click\" is unexpectedly declared in @Component as well.",
            "click = output();",
        ),
        (
            "/project/output-required.ts",
            r#"
            import { Directive, output } from '@angular/core';
            @Directive()
            export class TestDir {
                click = output.required();
            }
            "#,
            1052,
            "Output does not support \".required()\".",
            "output.required()",
        ),
        (
            "/project/private-input.ts",
            r#"
            import { Directive, input } from '@angular/core';
            @Directive({ selector: '[dir]' })
            export class TestDir {
                private data = input.required<boolean>();
            }
            "#,
            1053,
            "Cannot use \"input\" on a class member that is declared as private.\n  Update the class field to be either: public, public readonly, protected",
            "input.required<boolean>()",
        ),
        (
            "/project/es-private-query.ts",
            r#"
            import { Directive, viewChild } from '@angular/core';
            @Directive({ selector: '[dir]' })
            export class TestDir {
                #el = viewChild('myLocator');
            }
            "#,
            1053,
            "Cannot use \"viewChild\" on a class member that is declared as ES private.\n  Update the class field to be either: public, public readonly, protected, private",
            "viewChild('myLocator')",
        ),
        (
            "/project/query-decorator-on-signal.ts",
            r#"
            import { Component, viewChild, ViewChild } from '@angular/core';
            @Component({ selector: 'test', template: '' })
            export class TestCmp {
                @ViewChild('myLocator') el = viewChild('myLocator');
            }
            "#,
            1050,
            "Using @ViewChild with a signal-based query is not allowed.",
            "@ViewChild('myLocator')",
        ),
        (
            "/project/static-signal-query.ts",
            r#"
            import { Component, viewChild } from '@angular/core';
            @Component({ selector: 'test', template: '' })
            export class TestCmp {
                static el = viewChild('myLocator');
            }
            "#,
            1100,
            "Query is incorrectly declared on a static class member.",
            "viewChild('myLocator')",
        ),
        (
            "/project/signal-query-in-queries.ts",
            r#"
            import { Directive, ViewChild, viewChild } from '@angular/core';
            @Directive({ selector: 'test', queries: { el: new ViewChild('myLocator') } })
            export class TestDir {
                el = viewChild('myLocator');
            }
            "#,
            1051,
            "Query is declared multiple times. \"@Directive\" declares a query for the same property.",
            "new ViewChild('myLocator')",
        ),
        (
            "/project/complex-read.ts",
            r#"
            import { Directive, viewChild } from '@angular/core';
            @Directive({ selector: 'test' })
            export class TestDir {
                something = null!;
                el = viewChild('myLocator', { read: this.something });
            }
            "#,
            1011,
            "Query \"read\" option expected a literal class reference.",
            "this.something",
        ),
        (
            "/project/no-locator.ts",
            r#"
            import { Directive, viewChild } from '@angular/core';
            @Directive({ selector: 'test' })
            export class TestDir {
                el = viewChild();
            }
            "#,
            1010,
            "No locator specified.",
            "viewChild()",
        ),
        (
            "/project/query-options-spread.ts",
            r#"
            import { Component, ViewChild } from '@angular/core';
            declare const opts: any;
            @Component({ selector: 'test-cmp', template: '' })
            export class TestCmp {
                @ViewChild('foo', ...opts) el: any;
            }
            "#,
            1001,
            "@ViewChild options must be an object literal",
            "...opts",
        ),
        (
            "/project/signal-input-options-spread.ts",
            r#"
            import { Directive, input } from '@angular/core';
            declare const opts: any;
            @Directive({ selector: 'test' })
            export class TestDir {
                val = input(0, ...opts);
            }
            "#,
            1010,
            "Argument needs to be an object literal that is statically analyzable.",
            "...opts",
        ),
    ];

    let mut virtual_files: HashMap<String, String> = cases
        .iter()
        .map(|(path, source, ..)| (path.to_string(), source.to_string()))
        .collect();
    let files: Vec<String> = cases
        .iter()
        .map(|(path, ..)| format!("\"{}\"", path.trim_start_matches("/project/")))
        .collect();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        format!(r#"{{"files": [{}]}}"#, files.join(", ")),
    );
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files.clone()),
        ..Default::default()
    })
    .unwrap();

    for (path, source, code, message, node_text) in cases {
        let meta = analyzer
            .get_metadata_for_file(path.to_string())
            .unwrap_or_else(|| panic!("{path} metadata"));
        assert_eq!(meta.diagnostics.len(), 1, "{path}: {:?}", meta.diagnostics);
        let diag = &meta.diagnostics[0];
        assert_eq!(diag.code, code, "{path}");
        assert_eq!(diag.message_text, message, "{path}");
        let span = diag.span.as_ref().expect("diagnostic span");
        assert_eq!(
            &source[span.start as usize..span.end as usize],
            node_text,
            "{path}"
        );
    }
}

#[test]
fn test_strict_standalone_diagnostics() {
    let source = r#"
        import { Component, Directive, Pipe } from '@angular/core';
        @Component({ selector: 'legacy-cmp', standalone: false, template: '' })
        export class LegacyCmp {}
        @Directive({ selector: '[legacy]', standalone: false })
        export class LegacyDir {}
        @Pipe({ name: 'legacy', standalone: false })
        export class LegacyPipe {}
        @Directive()
        export class ModernDir {}
    "#;
    let analyzer_for = |strict_standalone: bool, optimize: bool| {
        let mut virtual_files = HashMap::new();
        virtual_files.insert("/project/app.ts".to_string(), source.to_string());
        virtual_files.insert(
            "/project/tsconfig.json".to_string(),
            format!(
                r#"{{"files": ["app.ts"], "angularCompilerOptions": {{"strictStandalone": {strict_standalone}}}}}"#
            ),
        );
        Analyzer::new(AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(optimize),
            virtual_files: Some(virtual_files),
            ..Default::default()
        })
        .unwrap()
    };

    let analyzer = analyzer_for(false, true);
    let meta = analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .expect("app.ts metadata");
    assert!(meta.diagnostics.is_empty(), "{:?}", meta.diagnostics);

    for optimize in [true, false] {
        let analyzer = analyzer_for(true, optimize);
        let meta = if optimize {
            analyzer
                .get_metadata_for_file("/project/app.ts".to_string())
                .expect("app.ts metadata")
        } else {
            let iterator = analyzer.analyze().unwrap();
            let chunk = futures::executor::block_on(iterator.next())
                .unwrap()
                .expect("one chunk");
            chunk.files.into_iter().next().expect("app.ts result")
        };
        let found: Vec<(u32, &str, &str)> = meta
            .diagnostics
            .iter()
            .map(|diag| {
                let span = diag.span.as_ref().expect("diagnostic span");
                (
                    diag.code,
                    diag.message_text.as_str(),
                    &source[span.start as usize..span.end as usize],
                )
            })
            .collect();
        let directives = "Only standalone components/directives are allowed when \
                          'strictStandalone' is enabled.";
        assert_eq!(
            found,
            vec![
                (2023, directives, "false"),
                (2023, directives, "false"),
                (
                    2023,
                    "Only standalone pipes are allowed when 'strictStandalone' is enabled.",
                    "false"
                ),
            ],
            "optimize={optimize}"
        );
    }
}

#[test]
fn test_dependency_injection_diagnostics() {
    let files: Vec<(&str, &str)> = vec![
        (
            "/project/local.ts",
            r#"
            import { Directive, ElementRef } from '@angular/core';
            export class BasePlain {}
            export class BasePlainWithBlankConstructor {
                constructor() {}
            }
            export class BasePlainWithConstructorParameters {
                constructor(elementRef: ElementRef) {}
            }
            @Directive({ selector: '[base]' })
            export class BaseDir {
                constructor(elementRef: ElementRef) {}
            }
            "#,
        ),
        (
            "/project/lib.d.ts",
            r#"
            import { ɵɵDirectiveDeclaration, ɵɵFactoryDeclaration, ElementRef } from '@angular/core';
            export declare class DtsPlainWithConstructorParameters {
                constructor(elementRef: ElementRef);
            }
            export declare class DtsDir {
                constructor(elementRef: ElementRef);
                static ɵdir: ɵɵDirectiveDeclaration<DtsDir, '[base]', never, never, never, never>;
            }
            export declare class DtsInjectable {
                constructor(elementRef: ElementRef);
                static ɵfac: ɵɵFactoryDeclaration<DtsInjectable, never>;
            }
            "#,
        ),
        (
            "/project/inherited.ts",
            r#"
            import { Component, Directive, Injectable, Service } from '@angular/core';
            import { BasePlain, BasePlainWithBlankConstructor, BasePlainWithConstructorParameters, BaseDir } from './local';
            import { DtsPlainWithConstructorParameters, DtsDir, DtsInjectable } from './lib';

            class Parent extends BasePlainWithConstructorParameters {}
            class GrandParent extends Parent {}

            @Directive({ selector: '[a]' })
            export class DirFromPlain extends BasePlain {}
            @Directive({ selector: '[b]' })
            export class DirFromBlankCtor extends BasePlainWithBlankConstructor {}
            @Directive({ selector: '[c]' })
            export class DirFromDecorated extends BaseDir {}
            @Directive({ selector: '[d]' })
            export class DirFromParams extends BasePlainWithConstructorParameters {}
            @Component({ selector: 'e', template: '' })
            export class CmpFromGrandParent extends GrandParent {}
            @Directive({ selector: '[f]' })
            export class DirWithOwnCtor extends BasePlainWithConstructorParameters {
                constructor() { super(null!); }
            }
            @Directive({ selector: '[g]' })
            export class DirFromDts extends DtsPlainWithConstructorParameters {}
            @Directive({ selector: '[h]' })
            export class DirFromDtsDir extends DtsDir {}
            @Directive({ selector: '[i]' })
            export class DirFromDtsInjectable extends DtsInjectable {}
            @Injectable()
            export class ServiceFromParams extends BasePlainWithConstructorParameters {}
            @Injectable({ providedIn: 'root', useFactory: () => null })
            export class FactoryServiceFromParams extends BasePlainWithConstructorParameters {}
            @Service()
            export class ModernServiceFromParams extends BasePlainWithConstructorParameters {}
            @Service()
            export class ModernServiceFromDecorated extends BaseDir {}
            "#,
        ),
        (
            "/project/providers.ts",
            r#"
            import { Component, Directive, Injectable, NgModule, NgZone, Pipe } from '@angular/core';
            import { DtsPlainWithConstructorParameters } from './lib';

            @Injectable({ providedIn: 'root' })
            class Service {}
            class NotAService {
                constructor(ngZone: NgZone) {}
            }
            class TrivialClass {}
            @Pipe({ name: 'p', standalone: false })
            class SomePipe {}
            @NgModule({})
            class ProvidedModule {
                constructor(dep: Service) {}
            }

            @NgModule({
                providers: [
                    NotAService,
                    {provide: Service, useClass: NotAService},
                    {provide: Service, useClass: NotAService, deps: [NgZone]},
                    [Service, [NotAService]],
                    TrivialClass,
                    SomePipe,
                    ProvidedModule,
                    DtsPlainWithConstructorParameters,
                ],
            })
            export class SomeModule {}

            @Directive({ selector: '[dir]', providers: [NotAService] })
            export class SomeDirective {}

            @Component({ selector: 'cmp', template: '', viewProviders: [NotAService] })
            export class SomeComponent {}
            "#,
        ),
        (
            "/project/undecorated.ts",
            r#"
            import { Input, HostListener, Injectable } from '@angular/core';
            export class WithInput {
                @Input() someMember: any;
            }
            export class WithHook {
                ngOnInit() {}
            }
            export class WithStaticHook {
                static ngOnInit() {}
            }
            function custom(): any {}
            @custom
            export class CustomDecorated {
                ngOnDestroy() {}
            }
            export class Plain {
                @HostListener('click') onClick() {}
            }
            export default class {
                ngOnInit() {}
            }
            "#,
        ),
    ];

    let mut virtual_files: HashMap<String, String> = files
        .iter()
        .map(|(path, source)| (path.to_string(), source.to_string()))
        .collect();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["inherited.ts", "providers.ts", "undecorated.ts"]}"#.to_string(),
    );
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    let diagnostics_of = |path: &str| -> Vec<(u32, String, String)> {
        let source = files.iter().find(|(p, _)| *p == path).unwrap().1;
        let meta = analyzer
            .get_metadata_for_file(path.to_string())
            .unwrap_or_else(|| panic!("{path} metadata"));
        meta.diagnostics
            .iter()
            .map(|diag| {
                let span = diag.span.as_ref().expect("diagnostic span");
                (
                    diag.code,
                    diag.message_text.clone(),
                    source[span.start as usize..span.end as usize].to_string(),
                )
            })
            .collect()
    };

    let inherits = |kind: &str, class: &str, base: &str| {
        let decorator = if kind == "injectable" {
            "Injectable"
        } else {
            "Directive"
        };
        format!(
            "The {kind} {class} inherits its constructor from {base}, but the latter does not \
             have an Angular decorator of its own. Dependency injection will not be able to \
             resolve the parameters of {base}'s constructor. Either add a @{decorator} decorator \
             to {base}, or add an explicit constructor to {class}."
        )
    };
    let service_di = "@Service class cannot use constructor dependency injection. Use the \
                      `inject` function instead."
        .to_string();
    assert_eq!(
        diagnostics_of("/project/inherited.ts"),
        vec![
            (
                2006,
                inherits(
                    "directive",
                    "DirFromParams",
                    "BasePlainWithConstructorParameters"
                ),
                "DirFromParams".to_string()
            ),
            (
                2006,
                inherits(
                    "component",
                    "CmpFromGrandParent",
                    "BasePlainWithConstructorParameters"
                ),
                "CmpFromGrandParent".to_string()
            ),
            (
                2006,
                inherits(
                    "directive",
                    "DirFromDts",
                    "DtsPlainWithConstructorParameters"
                ),
                "DirFromDts".to_string()
            ),
            // ngtsc only knows a `.d.ts` class as injectable through `ɵprov`/`ɵfac`.
            (
                2006,
                inherits("directive", "DirFromDtsDir", "DtsDir"),
                "DirFromDtsDir".to_string()
            ),
            (
                2006,
                inherits(
                    "injectable",
                    "ServiceFromParams",
                    "BasePlainWithConstructorParameters"
                ),
                "ServiceFromParams".to_string()
            ),
            (
                2028,
                service_di.clone(),
                "ModernServiceFromParams".to_string()
            ),
            (2028, service_di, "ModernServiceFromDecorated".to_string()),
        ]
    );

    let undecorated_provider = "The class 'NotAService' cannot be created via dependency \
                                injection, as it does not have an Angular decorator. This will \
                                result in an error at runtime.\n\nEither add the @Injectable() \
                                decorator to 'NotAService', or configure a different provider \
                                (such as a provider with 'useFactory').\n"
        .to_string();
    assert_eq!(
        diagnostics_of("/project/providers.ts"),
        vec![
            (
                2005,
                undecorated_provider.clone(),
                "NotAService".to_string()
            ),
            (
                2005,
                undecorated_provider.clone(),
                "NotAService".to_string()
            ),
            (
                2005,
                undecorated_provider.clone(),
                "NotAService".to_string()
            ),
            (
                2005,
                undecorated_provider.clone(),
                "NotAService".to_string()
            ),
            (2005, undecorated_provider, "NotAService".to_string()),
        ]
    );

    let undecorated_class = "Class is using Angular features but is not decorated. Please add an \
                             explicit Angular decorator."
        .to_string();
    assert_eq!(
        diagnostics_of("/project/undecorated.ts"),
        vec![
            (2007, undecorated_class.clone(), "WithInput".to_string()),
            (2007, undecorated_class.clone(), "WithHook".to_string()),
            (2007, undecorated_class.clone(), "Plain".to_string()),
            (
                2007,
                undecorated_class,
                "class {\n                ngOnInit() {}\n            }".to_string(),
            ),
        ]
    );
}

#[test]
fn test_instance_io_not_clobbered_by_same_named_static_member() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/remote.ts".to_string(),
        "export const REMOTE_OPTS = { alias: 'staticAlias', required: true };".to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
        import { Directive, Input, Output, input, output } from '@angular/core';
        import { REMOTE_OPTS } from './remote';
        @Directive({ selector: '[dir]', inputs: ['metaInput'] })
        export class Dir {
            static readonly metaInput = 1;
            metaInput = 2;

            @Input() foo = 1;
            static foo = 2;

            @Output() bar: any;
            static bar() {}

            @Input(REMOTE_OPTS) static baz = 'unrelated';
            baz = input(1);

            qux = output();
            static qux = 'unrelated';
        }
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts", "remote.ts"]}"#.to_string(),
    );

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    let meta = analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .unwrap();

    // Only the static @Input on `static baz` should be rejected (NG1100).
    let diag_codes: Vec<u32> = meta.diagnostics.iter().map(|d| d.code).collect();
    assert_eq!(
        diag_codes,
        vec![1100],
        "unexpected diagnostics: {:?}",
        meta.diagnostics
    );

    assert_eq!(meta.classes.len(), 1);
    let inputs: Vec<(&str, Option<&str>, bool, bool)> = meta.classes[0]
        .inputs
        .iter()
        .map(|i| {
            (
                i.name.as_str(),
                i.alias.as_deref(),
                i.required,
                i.is_restricted,
            )
        })
        .collect();
    assert_eq!(
        inputs,
        vec![
            ("metaInput", None, false, false),
            ("foo", None, false, false),
            ("baz", None, false, false),
        ]
    );

    let outputs: Vec<&str> = meta.classes[0]
        .outputs
        .iter()
        .map(|o| o.name.as_str())
        .collect();
    assert_eq!(outputs, vec!["bar", "qux"]);
}

#[test]
fn test_use_poisoned_data_populates_poisoned_component_scope_and_schemas() {
    let app_source = r#"
        import { Component, Directive } from '@angular/core';

        @Directive({ selector: '[valid-dir]', standalone: false })
        export class ValidDir {}

        @Directive({ selector: '[valid-standalone]' })
        export class ValidStandaloneDir {}

        @Component({ selector: 'standalone-in-decl', template: '' })
        export class StandaloneInDecl {}

        @Component({ selector: 'non-standalone-cmp', standalone: false, template: '' })
        export class NonStandaloneComp {}

        @Component({
            selector: 'poisoned-standalone',
            imports: [ValidStandaloneDir, ValidDir],
            template: '',
        })
        export class PoisonedStandaloneComp {}
    "#;
    let mod_source = r#"
        import { CUSTOM_ELEMENTS_SCHEMA, NgModule } from '@angular/core';
        import { NonStandaloneComp, ValidDir, StandaloneInDecl } from './app';

        @NgModule({
            declarations: [NonStandaloneComp, ValidDir, StandaloneInDecl],
            schemas: [CUSTOM_ELEMENTS_SCHEMA],
        })
        export class PoisonedModule {}
    "#;

    let analyze_with = |use_poisoned_data: bool| {
        let mut virtual_files = HashMap::new();
        virtual_files.insert("/project/app.ts".to_string(), app_source.to_string());
        virtual_files.insert("/project/mod.ts".to_string(), mod_source.to_string());
        virtual_files.insert(
            "/project/tsconfig.json".to_string(),
            r#"{"files": ["app.ts", "mod.ts"]}"#.to_string(),
        );
        let analyzer = Analyzer::new(AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(true),
            virtual_files: Some(virtual_files),
            use_poisoned_data: Some(use_poisoned_data),
            ..Default::default()
        })
        .unwrap();
        analyzer
            .get_metadata_for_file("/project/app.ts".to_string())
            .expect("app.ts metadata")
    };

    let without_poisoned = analyze_with(false);
    let non_standalone_without = without_poisoned
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("NonStandaloneComp"))
        .and_then(|c| c.component.as_ref())
        .unwrap();
    assert!(non_standalone_without.is_poisoned);
    assert!(non_standalone_without
        .resolved_declarations
        .as_ref()
        .unwrap()
        .is_empty());
    assert!(non_standalone_without.schemas.is_none());

    let standalone_without = without_poisoned
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("PoisonedStandaloneComp"))
        .and_then(|c| c.component.as_ref())
        .unwrap();
    assert!(standalone_without.is_poisoned);
    assert!(standalone_without
        .resolved_declarations
        .as_ref()
        .unwrap()
        .is_empty());

    let with_poisoned = analyze_with(true);
    let non_standalone_with = with_poisoned
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("NonStandaloneComp"))
        .and_then(|c| c.component.as_ref())
        .unwrap();
    assert!(non_standalone_with.is_poisoned);
    let non_standalone_decls: Vec<&str> = non_standalone_with
        .resolved_declarations
        .as_ref()
        .unwrap()
        .iter()
        .map(|d| d.name.as_str())
        .collect();
    assert_eq!(
        non_standalone_decls,
        vec!["NonStandaloneComp", "ValidDir", "StandaloneInDecl"]
    );
    assert_eq!(
        non_standalone_with.schemas.as_deref(),
        Some(&["CUSTOM_ELEMENTS_SCHEMA".to_string()][..])
    );

    let standalone_with = with_poisoned
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("PoisonedStandaloneComp"))
        .and_then(|c| c.component.as_ref())
        .unwrap();
    assert!(standalone_with.is_poisoned);
    let standalone_decls: Vec<&str> = standalone_with
        .resolved_declarations
        .as_ref()
        .unwrap()
        .iter()
        .map(|d| d.name.as_str())
        .collect();
    assert_eq!(standalone_decls, vec!["ValidStandaloneDir", "ValidDir"]);
}

#[test]
fn test_constructor_dependency_diagnostics() {
    let types = r#"
        export class TypeOnly {}
        export interface Shape {}
    "#;
    let source = r#"
        import { Component, Directive, Inject, Injectable } from '@angular/core';
        import type { TypeOnly } from './types';
        import * as Ns from './types';
        import { Shape } from './types';
        import { Missing } from 'missing';

        export interface Iface {}

        @Injectable()
        export class Primitive {
            constructor(private notInjectable: string) {}
        }
        @Injectable({ providedIn: 'root' })
        export class Interface {
            constructor(param: Iface) {}
        }
        @Injectable()
        export class TypeOnlyImport {
            constructor(param: TypeOnly) {}
        }
        @Injectable()
        export class Namespace {
            constructor(param: Ns) {}
        }
        @Injectable()
        export class Untyped {
            constructor(param) {}
        }
        @Injectable()
        export class ImportedInterface {
            constructor(param: Shape) {}
        }
        @Injectable()
        export class MissingModuleType {
            constructor(param: Missing) {}
        }
        @Injectable()
        export class ExplicitToken {
            constructor(@Inject('token') param: string) {}
        }
        @Injectable()
        export abstract class AbstractService {
            constructor(param: string) {}
        }
        @Injectable({ providedIn: 'root', useValue: 1 })
        export class UseValue {
            constructor(param: string) {}
        }
        @Component({ selector: 'cmp', template: '' })
        export class Cmp {
            constructor(param: string) {}
        }
        @Directive()
        export abstract class ParentDir {
            constructor(param: string) {}
        }
        @Directive()
        export abstract class AbstractChildDir extends ParentDir {}
        @Directive()
        export class ChildDir extends AbstractChildDir {}
    "#;
    type Found = (u32, String, String, Vec<String>, Vec<(String, String)>);
    let diagnostics_for = |strict: bool| -> Vec<Found> {
        let mut virtual_files = HashMap::new();
        virtual_files.insert("/project/app.ts".to_string(), source.to_string());
        virtual_files.insert("/project/types.ts".to_string(), types.to_string());
        virtual_files.insert(
            "/project/tsconfig.json".to_string(),
            format!(
                r#"{{"files": ["app.ts"], "angularCompilerOptions": {{"strictInjectionParameters": {strict}}}}}"#
            ),
        );
        let analyzer = Analyzer::new(AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(true),
            virtual_files: Some(virtual_files),
            ..Default::default()
        })
        .unwrap();
        let meta = analyzer
            .get_metadata_for_file("/project/app.ts".to_string())
            .expect("app.ts metadata");
        let text = |span: &crate::SpanMetadata| {
            source[span.start as usize..span.end as usize].to_string()
        };
        meta.diagnostics
            .iter()
            .map(|diag| {
                (
                    diag.code,
                    diag.message_text.clone(),
                    text(diag.span.as_ref().expect("span")),
                    diag.next.clone(),
                    diag.related_information
                        .iter()
                        .map(|info| (info.message_text.clone(), text(&info.span)))
                        .collect(),
                )
            })
            .collect()
    };
    let missing = |class: &str, param: &str| {
        format!("No suitable injection token for parameter '{param}' of class '{class}'.")
    };
    let use_inject =
        vec!["Consider using the @Inject decorator to specify an injection token.".to_string()];
    let unsupported = |ty: &str| {
        vec![(
            "This type is not supported as injection token.".to_string(),
            ty.to_string(),
        )]
    };
    let no_value = "This type does not have a value, so it cannot be used as injection token.";

    let cmp = (
        2003,
        missing("Cmp", "param"),
        "param".to_string(),
        use_inject.clone(),
        unsupported("string"),
    );
    assert_eq!(diagnostics_for(false), vec![cmp.clone()]);

    assert_eq!(
        diagnostics_for(true),
        vec![
            (
                2003,
                missing("Primitive", "notInjectable"),
                "notInjectable".to_string(),
                use_inject.clone(),
                unsupported("string"),
            ),
            (
                2003,
                missing("Interface", "param"),
                "param".to_string(),
                use_inject.clone(),
                vec![
                    (no_value.to_string(), "Iface".to_string()),
                    (
                        "The type is declared here.".to_string(),
                        "interface Iface {}".to_string()
                    ),
                ],
            ),
            (
                2003,
                missing("TypeOnlyImport", "param"),
                "param".to_string(),
                vec![
                    "Consider changing the type-only import to a regular import, or use the \
                     @Inject decorator to specify an injection token."
                        .to_string()
                ],
                vec![
                    (
                        "This type is imported using a type-only import, which prevents it from \
                         being usable as an injection token."
                            .to_string(),
                        "TypeOnly".to_string()
                    ),
                    (
                        "The type-only import occurs here.".to_string(),
                        "import type { TypeOnly } from './types';".to_string()
                    ),
                ],
            ),
            (
                2003,
                missing("Namespace", "param"),
                "param".to_string(),
                use_inject.clone(),
                vec![
                    (
                        "This type corresponds with a namespace, which cannot be used as \
                         injection token."
                            .to_string(),
                        "Ns".to_string()
                    ),
                    (
                        "The namespace import occurs here.".to_string(),
                        "* as Ns".to_string()
                    ),
                ],
            ),
            (
                2003,
                missing("Untyped", "param"),
                "param".to_string(),
                vec![
                    "Consider adding a type to the parameter or use the @Inject decorator to \
                     specify an injection token."
                        .to_string()
                ],
                vec![],
            ),
            (
                2003,
                missing("ImportedInterface", "param"),
                "param".to_string(),
                use_inject.clone(),
                vec![(no_value.to_string(), "Shape".to_string())],
            ),
            (
                2003,
                missing("MissingModuleType", "param"),
                "param".to_string(),
                use_inject.clone(),
                vec![(no_value.to_string(), "Missing".to_string())],
            ),
            cmp,
            (
                2016,
                "The directive ChildDir inherits its constructor from ParentDir, but the latter \
                 has a constructor parameter that is not compatible with dependency injection. \
                 Either add an explicit constructor to ChildDir or change ParentDir's constructor \
                 to use parameters that are valid for DI."
                    .to_string(),
                "ChildDir".to_string(),
                vec![],
                vec![],
            ),
        ]
    );
}

#[test]
fn test_ambient_module_constructor_dependency_tokens() {
    let ambient_dts = r#"
        declare module 'my-ambient-rpc/client' {
            export class RpcPromiseClient {
                call(): Promise<void>;
            }
            export interface RpcOptions {
                timeout: number;
            }
        }
        declare module 'my-ambient-rpc/default' {
            export default class DefaultClient {}
        }

        // Clutz publishes a `goog.module` through an alias of its `declare namespace`: as the
        // `export =` of the module for a namespace of exports, as its `export default` for a
        // single class.
        declare namespace ಠ_ಠ.clutz.my.rpc {
            class ClutzClient {}
            class ClutzDefaultClient {}
        }
        declare module 'goog:my.rpc' {
            import alias = ಠ_ಠ.clutz.my.rpc;
            export = alias;
        }
        declare module 'goog:my.rpc.ClutzDefaultClient' {
            import ClutzDefaultClient = ಠ_ಠ.clutz.my.rpc.ClutzDefaultClient;
            export default ClutzDefaultClient;
        }
    "#;
    let source = r#"
        import { Injectable } from '@angular/core';
        import { RpcPromiseClient, RpcOptions } from 'my-ambient-rpc/client';
        import * as rpc from 'my-ambient-rpc/client';
        import DefaultClient from 'my-ambient-rpc/default';
        import { ClutzClient } from 'goog:my.rpc';
        import ClutzDefaultClient from 'goog:my.rpc.ClutzDefaultClient';

        @Injectable({ providedIn: 'root' })
        export class MyService {
            constructor(
                private readonly client: RpcPromiseClient,
                private readonly nsClient: rpc.RpcPromiseClient,
                private readonly defaultClient: DefaultClient,
                private readonly clutzClient: ClutzClient,
                private readonly clutzDefaultClient: ClutzDefaultClient,
            ) {}
        }

        @Injectable({ providedIn: 'root' })
        export class InvalidAmbientInterfaceService {
            constructor(private readonly opts: RpcOptions) {}
        }
    "#;

    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/ambient_rpc.d.ts".to_string(),
        ambient_dts.to_string(),
    );
    virtual_files.insert("/project/app.ts".to_string(), source.to_string());
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts", "ambient_rpc.d.ts"], "angularCompilerOptions": {"strictInjectionParameters": true}}"#
            .to_string(),
    );

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    let meta = analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .expect("app.ts metadata");

    let my_service = meta
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("MyService"))
        .expect("MyService should exist");
    let params = my_service.constructor_params.as_ref().unwrap();
    assert_eq!(params.len(), 5);
    for param in params {
        assert!(
            !param.is_type_only && param.is_value_verified,
            "expected verified value param for {:?}, got is_type_only={} is_value_verified={}",
            param.type_name,
            param.is_type_only,
            param.is_value_verified
        );
    }

    let invalid_service = meta
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("InvalidAmbientInterfaceService"))
        .expect("InvalidAmbientInterfaceService should exist");
    let invalid_param = &invalid_service.constructor_params.as_ref().unwrap()[0];
    assert!(invalid_param.is_type_only);

    // Only InvalidAmbientInterfaceService should trigger NG2003; MyService must have no diagnostics.
    assert_eq!(meta.diagnostics.len(), 1, "{:?}", meta.diagnostics);
    assert_eq!(meta.diagnostics[0].code, 2003);
    assert!(meta.diagnostics[0]
        .message_text
        .contains("InvalidAmbientInterfaceService"));
}

#[test]
fn test_input_transform_diagnostics() {
    let util = r#"
        interface InternalType { foo: boolean; }
        export interface PublicType { foo: boolean; }
        export const CompanionUtilType = { A: 'a' } as const;
        export type CompanionUtilType = (typeof CompanionUtilType)[keyof typeof CompanionUtilType];
        export function internalParam(val: InternalType) { return 1; }
        export function nestedInternalParam(val: {value: InternalType}) { return 1; }
        export function publicParam(val: PublicType) { return 1; }
        export function companionUtilParam(val: CompanionUtilType) { return 1; }
        export const constArrow = (val: string) => 1;
    "#;
    let source = r#"
        import { Directive, Input } from '@angular/core';
        import { internalParam, nestedInternalParam, publicParam, companionUtilParam, constArrow } from './util';
        import { publicParam as aliasedPublicParam, internalParam as aliasedInternalParam } from './util';

        const NOT_A_FUNCTION: any = null!;
        interface Hidden { foo: boolean; }
        export interface Shown { foo: boolean; }
        interface Aliased { foo: boolean; }
        export { Aliased as PublicAlias };
        export const CompanionType = { A: 'a' } as const;
        export type CompanionType = (typeof CompanionType)[keyof typeof CompanionType];
        const UnexportedConst = { A: 'a' } as const;
        export type UnexportedConst = (typeof UnexportedConst)[keyof typeof UnexportedConst];
        function overloaded(value: boolean): number;
        function overloaded(value: string): number;
        function overloaded(value: boolean | string) { return 1; }
        function spread(...value: string[]) { return 1; }
        function noParams() { return 1; }
        function createTransform(outer: number) { return (inner: string) => outer; }

        @Directive({
            selector: '[dir]',
            inputs: [{ name: 'fromArray', transform: NOT_A_FUNCTION }],
        })
        export class Dir {
            fromArray!: number;
            @Input({transform: NOT_A_FUNCTION}) literal!: number;
            @Input({transform: (val) => 1}) untyped!: number;
            @Input({transform: <T>(val: T) => 1}) generic!: number;
            @Input({transform: (val: Hidden) => 1}) hidden!: number;
            @Input({transform: (val: Shown) => 1}) shown!: number;
            @Input({transform: (val: Aliased) => 1}) aliased!: number;
            @Input({transform: (val: CompanionType) => 1}) companion!: number;
            @Input({transform: (val: UnexportedConst) => 1}) companionRedecl!: number;
            @Input({transform: overloaded}) overloads!: number;
            @Input({transform: spread}) rest!: number;
            @Input({transform: noParams}) none!: number;
            @Input({transform: parseInt}) global!: number;
            @Input({transform: createTransform(1)}) call!: number;
            @Input({transform: internalParam}) imported!: number;
            @Input({transform: nestedInternalParam}) nested!: number;
            @Input({transform: publicParam}) importedPublic!: number;
            @Input({transform: companionUtilParam}) importedCompanion!: number;
            @Input({transform: aliasedPublicParam}) aliasedPublic!: number;
            @Input({transform: aliasedInternalParam}) aliasedInternal!: number;
            @Input({transform: constArrow}) arrowConst!: number;
            @Input({transform: (val: string) => 1}) conflicting!: number;
            static ngAcceptInputType_conflicting: boolean;
        }
    "#;
    type Found = (u32, String, String);
    let diagnostics_for = |optimize: bool| -> Vec<Found> {
        let mut virtual_files = HashMap::new();
        virtual_files.insert("/project/app.ts".to_string(), source.to_string());
        virtual_files.insert("/project/util.ts".to_string(), util.to_string());
        virtual_files.insert(
            "/project/tsconfig.json".to_string(),
            r#"{"files": ["app.ts"]}"#.to_string(),
        );
        let analyzer = Analyzer::new(AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(optimize),
            virtual_files: Some(virtual_files),
            ..Default::default()
        })
        .unwrap();
        let meta = if optimize {
            analyzer
                .get_metadata_for_file("/project/app.ts".to_string())
                .expect("app.ts metadata")
        } else {
            let iterator = analyzer.analyze().unwrap();
            let chunk = futures::executor::block_on(iterator.next())
                .unwrap()
                .expect("one chunk");
            chunk
                .files
                .into_iter()
                .find(|file| file.file_path.ends_with("app.ts"))
                .expect("app.ts result")
        };
        meta.diagnostics
            .iter()
            .map(|diag| {
                let span = diag.span.as_ref().expect("span");
                let text = [diag.message_text.clone()]
                    .into_iter()
                    .chain(diag.next.iter().cloned())
                    .collect::<Vec<_>>()
                    .join("\n  ");
                (
                    diag.code,
                    text,
                    source[span.start as usize..span.end as usize].to_string(),
                )
            })
            .collect()
    };
    let not_literal = |message: &str, span: &str| {
        (
            1010,
            format!("{message}\n  Value is of type 'null'."),
            span.to_string(),
        )
    };
    let array = not_literal(
        "Transform of value at position 0 of @Directive.inputs array must be a function",
        "[{ name: 'fromArray', transform: NOT_A_FUNCTION }]",
    );
    let decorator = not_literal(
        "Input transform must be a function",
        "{transform: NOT_A_FUNCTION}",
    );

    // Local compilation only rejects transforms that are not even references.
    assert_eq!(
        diagnostics_for(false),
        vec![array.clone(), decorator.clone()]
    );

    let wrong_type = |message: &str, detail: &str, span: &str| {
        (1010, format!("{message}\n  {detail}"), span.to_string())
    };
    let dynamic = "Value could not be determined statically.";
    assert_eq!(
        diagnostics_for(true),
        vec![
            array,
            decorator,
            wrong_type(
                "Input transform function first parameter must have a type",
                dynamic,
                "(val) => 1"
            ),
            wrong_type(
                "Input transform function cannot be generic",
                dynamic,
                "<T>(val: T) => 1"
            ),
            (
                3001,
                "Symbol must be exported in order to be used as the type of an Input transform \
                 function"
                    .to_string(),
                "Hidden".to_string()
            ),
            wrong_type(
                "Input transform function cannot have multiple signatures",
                "Value is a reference to 'overloaded'.",
                "overloaded"
            ),
            wrong_type(
                "Input transform function first parameter cannot be a spread parameter",
                "Value is a reference to 'spread'.",
                "spread"
            ),
            wrong_type(
                "Input transform must be a function",
                dynamic,
                "createTransform(1)"
            ),
            (
                3004,
                "Unable to import type InternalType.".to_string(),
                "internalParam".to_string()
            ),
            (
                3004,
                "Unable to import type InternalType.".to_string(),
                "nestedInternalParam".to_string()
            ),
            (
                3004,
                "Unable to import type InternalType.".to_string(),
                "aliasedInternalParam".to_string()
            ),
            wrong_type("Input transform must be a function", dynamic, "constArrow"),
            (
                2020,
                "Class cannot have both a transform function on Input conflicting and a static \
                 member called ngAcceptInputType_conflicting"
                    .to_string(),
                "(val: string) => 1".to_string()
            ),
        ]
    );
}

#[test]
fn test_ambient_constructors_and_injectable_options() {
    let source = r#"
        import { Directive, ElementRef, Injectable } from '@angular/core';

        declare class AmbientBase {
            constructor(dep: string);
        }
        export class WithParams {
            constructor(elementRef: ElementRef) {}
        }
        declare class AmbientMiddle extends WithParams {
            constructor(dep: string);
        }

        @Directive({ selector: '[a]' })
        export class FromAmbient extends AmbientBase {}
        @Directive({ selector: '[b]' })
        export class ThroughAmbient extends AmbientMiddle {}

        const useValue = 1;
        @Injectable({ providedIn: 'root', useFactory() { return 1; } })
        export class MethodFactory {
            constructor(dep: string) {}
        }
        @Injectable({ providedIn: 'root', get useValue() { return 1; } })
        export class GetterValue {
            constructor(dep: string) {}
        }
        @Injectable({ providedIn: 'root', ['useValue']: 1 })
        export class ComputedValue {
            constructor(dep: string) {}
        }
        @Injectable({ providedIn: 'root', useValue })
        export class ShorthandValue {
            constructor(dep: string) {}
        }
    "#;
    let mut virtual_files = HashMap::new();
    virtual_files.insert("/project/app.ts".to_string(), source.to_string());
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"], "angularCompilerOptions": {"strictInjectionParameters": true}}"#
            .to_string(),
    );
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();
    let meta = analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .expect("app.ts metadata");
    let found: Vec<(u32, String, &str)> = meta
        .diagnostics
        .iter()
        .map(|diag| {
            let span = diag.span.as_ref().expect("span");
            (
                diag.code,
                diag.message_text.clone(),
                &source[span.start as usize..span.end as usize],
            )
        })
        .collect();
    let missing = |class: &str| {
        (
            2003,
            format!("No suitable injection token for parameter 'dep' of class '{class}'."),
            "dep",
        )
    };
    // A body-less constructor outside a declaration file is not a constructor for ngtsc, so the
    // walk skips ambient classes; and only `key: value`/shorthand options are read.
    assert_eq!(
        found,
        vec![
            (
                2006,
                "The directive ThroughAmbient inherits its constructor from WithParams, but the \
                 latter does not have an Angular decorator of its own. Dependency injection will \
                 not be able to resolve the parameters of WithParams's constructor. Either add a \
                 @Directive decorator to WithParams, or add an explicit constructor to \
                 ThroughAmbient."
                    .to_string(),
                "ThroughAmbient"
            ),
            missing("MethodFactory"),
            missing("GetterValue"),
            missing("ComputedValue"),
        ]
    );
}

#[test]
fn test_local_compilation_unsupported_host_directive_expression() {
    let source = r#"
        import { Component, forwardRef } from '@angular/core';
        import { ExternalDirective } from 'some_where';
        import { KnownDirective } from './known';

        @Component({
            selector: 'bad-comp',
            template: '',
            hostDirectives: [forwardRef(() => ExternalDirective)],
        })
        export class BadComp {}

        @Component({
            selector: 'good-comp',
            template: '',
            hostDirectives: [forwardRef(() => KnownDirective)],
        })
        export class GoodComp {}
    "#;
    let known = r#"
        import { Directive } from '@angular/core';
        @Directive({ selector: '[known]' })
        export class KnownDirective {}
    "#;
    let mut virtual_files = HashMap::new();
    virtual_files.insert("/project/app.ts".to_string(), source.to_string());
    virtual_files.insert("/project/known.ts".to_string(), known.to_string());
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts", "known.ts"]}"#.to_string(),
    );
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();
    let iterator = analyzer.analyze().unwrap();
    let mut app_meta = None;
    while let Some(chunk) = futures::executor::block_on(iterator.next()).unwrap() {
        for file in chunk.files {
            if file.file_path == "/project/app.ts" {
                app_meta = Some(file);
            }
        }
    }
    let meta = app_meta.expect("app.ts metadata");
    assert_eq!(meta.diagnostics.len(), 1, "{:?}", meta.diagnostics);
    let diag = &meta.diagnostics[0];
    assert_eq!(diag.code, 11003);
    assert_eq!(
        diag.message_text,
        "In local compilation mode, host directive cannot be an expression. Use an identifier instead"
    );
    let span = diag.span.as_ref().expect("span");
    assert_eq!(
        &source[span.start as usize..span.end as usize],
        "forwardRef(() => ExternalDirective)"
    );
    assert!(meta.classes[0].component.as_ref().unwrap().host_directives.is_none());
    assert!(meta.classes[1].component.as_ref().unwrap().host_directives.is_some());
}

#[test]
fn test_local_compilation_custom_decorators_diagnostic() {
    let source = r#"
        import { Component } from '@angular/core';
        import { customDecorator1, customDecorator2 } from './some-where';

        @customDecorator1('hello')
        @Component({
            template: ExternalString,
        })
        @customDecorator2
        export class Main {}
    "#;
    let mut virtual_files = HashMap::new();
    virtual_files.insert("/project/app.ts".to_string(), source.to_string());
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"], "angularCompilerOptions": {"compilationMode": "experimental-local"}}"#
            .to_string(),
    );
    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();
    let iterator = analyzer.analyze().unwrap();
    let chunk = futures::executor::block_on(iterator.next())
        .unwrap()
        .expect("chunk");
    let meta = &chunk.files[0];
    assert!(
        meta.classes.is_empty(),
        "classes with custom decorators should skip trait compilation in experimental-local mode"
    );
    assert_eq!(meta.diagnostics.len(), 2, "{:?}", meta.diagnostics);
    for (diag, expected_span) in meta
        .diagnostics
        .iter()
        .zip(["@customDecorator1('hello')", "@customDecorator2"])
    {
        assert_eq!(diag.code, 1005);
        assert_eq!(
            diag.message_text,
            "In local compilation mode, Angular does not support custom decorators. Ensure all class decorators are from Angular."
        );
        let span = diag.span.as_ref().expect("span");
        assert_eq!(
            &source[span.start as usize..span.end as usize],
            expected_span
        );
    }
}

#[test]
fn test_explicit_compilation_mode_options_without_tsconfig() {
    let source = r#"
        import { Component } from '@angular/core';
        import { customDecorator } from './some-where';

        @customDecorator
        @Component({
            template: '',
        })
        export class Main {}
    "#;
    for (options, mode_name) in [
        (
            AnalyzerOptions {
                local_compilation: Some(true),
                ..Default::default()
            },
            "local compilation",
        ),
        (
            AnalyzerOptions {
                emit_declaration_only: Some(true),
                ..Default::default()
            },
            "experimental declaration-only emission",
        ),
    ] {
        let mut virtual_files = HashMap::new();
        virtual_files.insert("/project/app.ts".to_string(), source.to_string());
        let analyzer = Analyzer::new(AnalyzerOptions {
            entry_points: Some(vec!["/project/app.ts".to_string()]),
            optimize: Some(false),
            virtual_files: Some(virtual_files),
            ..options
        })
        .unwrap();
        let iterator = analyzer.analyze().unwrap();
        let chunk = futures::executor::block_on(iterator.next())
            .unwrap()
            .expect("chunk");
        let meta = &chunk.files[0];
        assert!(meta.classes.is_empty(), "{mode_name}: {:?}", meta.classes);
        let custom_decorator_diags: Vec<_> = meta
            .diagnostics
            .iter()
            .filter(|diag| diag.code == 1005)
            .collect();
        assert_eq!(custom_decorator_diags.len(), 1, "{:?}", meta.diagnostics);
        assert_eq!(
            custom_decorator_diags[0].message_text,
            format!(
                "In {mode_name} mode, Angular does not support custom decorators. Ensure all class decorators are from Angular."
            )
        );
    }
}

#[test]
fn test_failed_ngmodule_analysis_suppresses_wire_metadata_and_preserves_diagnostics() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts", "ext.d.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/ext.d.ts".to_string(),
        r#"
            import * as i0 from '@angular/core';
            export declare class ExternalComponent {
                static ɵcmp: i0.ɵɵComponentDeclaration<ExternalComponent, 'ext-comp', never, {}, {}, never, never, false, never>;
            }
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import { Component, Injectable, NgModule } from '@angular/core';
            import { ExternalComponent } from './ext';

            @NgModule({
                declarations: [ExternalComponent],
            })
            export class BrokenModule {}

            @Injectable()
            @NgModule({
                declarations: [ExternalComponent],
            })
            export class BrokenInjectableModule {}

            @Component({
                selector: 'valid-comp',
                template: '<div>ok</div>',
            })
            export class ValidComponent {}
        "#
        .to_string(),
    );

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    let app_meta = analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .expect("app.ts metadata");

    let ng6001_count = app_meta
        .diagnostics
        .iter()
        .filter(|d| d.code == 6001)
        .count();
    assert_eq!(
        ng6001_count, 2,
        "expected 2 NG6001 diagnostics, got {:?}",
        app_meta.diagnostics
    );

    // Both BrokenModule and BrokenInjectableModule are filtered out of wire classes in full mode
    // when NgModule analysis fails, avoiding cascading TS6133/TS2339 errors on `.ng.ts`.
    assert!(
        app_meta
            .classes
            .iter()
            .all(|c| c.class_name.as_deref() != Some("BrokenModule")),
        "expected BrokenModule to be filtered out when analysis_failed is true"
    );
    assert!(
        app_meta
            .classes
            .iter()
            .all(|c| c.class_name.as_deref() != Some("BrokenInjectableModule")),
        "expected BrokenInjectableModule to be filtered out when analysis_failed is true"
    );
    assert!(
        app_meta
            .classes
            .iter()
            .any(|c| c.class_name.as_deref() == Some("ValidComponent"))
    );
}

#[test]
fn test_failed_ngmodule_strict_injection_parameters_diagnostics() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["broken_injectable.ts", "broken_pure.ts", "ext.d.ts"], "angularCompilerOptions": {"strictInjectionParameters": true}}"#
            .to_string(),
    );
    virtual_files.insert(
        "/project/ext.d.ts".to_string(),
        r#"
            import * as i0 from '@angular/core';
            export declare class ExternalComponent {
                static ɵcmp: i0.ɵɵComponentDeclaration<ExternalComponent, 'ext-comp', never, {}, {}, never, never, false, never>;
            }
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/broken_injectable.ts".to_string(),
        r#"
            import { Injectable, NgModule } from '@angular/core';
            import { ExternalComponent } from './ext';

            @Injectable()
            @NgModule({
                declarations: [ExternalComponent],
            })
            export class BrokenInjectableModule {
                constructor(dep: unknown) {}
            }
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/broken_pure.ts".to_string(),
        r#"
            import { NgModule } from '@angular/core';
            import { ExternalComponent } from './ext';

            @NgModule({
                declarations: [ExternalComponent],
            })
            export class BrokenModule {
                constructor(dep: unknown) {}
            }
        "#
        .to_string(),
    );

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    let inj_meta = analyzer
        .get_metadata_for_file("/project/broken_injectable.ts".to_string())
        .expect("broken_injectable.ts metadata");
    assert!(
        inj_meta.diagnostics.iter().any(|d| d.code == 6001),
        "expected NG6001 on BrokenInjectableModule, got {:?}",
        inj_meta.diagnostics
    );
    assert!(
        inj_meta.diagnostics.iter().any(|d| d.code == 2003),
        "expected NG2003 on BrokenInjectableModule, got {:?}",
        inj_meta.diagnostics
    );

    let pure_meta = analyzer
        .get_metadata_for_file("/project/broken_pure.ts".to_string())
        .expect("broken_pure.ts metadata");
    assert!(
        pure_meta.diagnostics.iter().any(|d| d.code == 6001),
        "expected NG6001 on BrokenModule, got {:?}",
        pure_meta.diagnostics
    );
    assert!(
        pure_meta.diagnostics.iter().all(|d| d.code != 2003),
        "expected BrokenModule NOT to emit NG2003 when NgModule analysis fails, got {:?}",
        pure_meta.diagnostics
    );
}

#[test]
fn test_foreign_function_module_with_providers_marks_remote_scopes_synthetic() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts", "feature.d.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/feature.d.ts".to_string(),
        r#"
            import * as i0 from '@angular/core';
            import { ModuleWithProviders } from '@angular/core';
            export declare class FeatureModule {
                static forRoot(): ModuleWithProviders<FeatureModule>;
                static ɵmod: i0.ɵɵNgModuleDeclaration<FeatureModule, never, never, never>;
            }
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import { NgModule } from '@angular/core';
            import { FeatureModule } from './feature';

            @NgModule({
                imports: [FeatureModule.forRoot()],
            })
            export class AppModule {}
        "#
        .to_string(),
    );

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    let app_meta =
        analyzer.get_metadata_for_file("/project/app.ts".to_string()).expect("app.ts metadata");
    let app_module = app_meta
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("AppModule"))
        .expect("AppModule class metadata");
    let ng_module = app_module.ng_module.as_ref().expect("NgModule metadata");

    assert!(
        ng_module.remote_scopes_may_require_cycle_protection,
        "expected foreign-function ModuleWithProviders to set remote_scopes_may_require_cycle_protection"
    );
    assert_eq!(ng_module.injector_import_raw_spans.as_ref().map(|raws| raws.len()), Some(1));
}

#[test]
fn test_foreign_function_module_with_providers_cross_file_type_hole_marks_remote_scopes_synthetic() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts", "addon.ts", "external.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/external.ts".to_string(),
        r#"
            import { NgModule } from '@angular/core';
            @NgModule({})
            export class ExternalModule {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/addon.ts".to_string(),
        r#"
            import { ModuleWithProviders } from '@angular/core';
            import { ExternalModule } from './external';
            export class AddonModule {
                static forRoot(): ModuleWithProviders<ExternalModule> {
                    return (globalThis as any).dynamicMwp;
                }
            }
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import { NgModule } from '@angular/core';
            import { AddonModule } from './addon';

            @NgModule({
                imports: [AddonModule.forRoot()],
            })
            export class AppModule {}
        "#
        .to_string(),
    );

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    let app_meta =
        analyzer.get_metadata_for_file("/project/app.ts".to_string()).expect("app.ts metadata");
    let app_module = app_meta
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("AppModule"))
        .expect("AppModule class metadata");
    let ng_module = app_module.ng_module.as_ref().expect("NgModule metadata");

    assert!(
        ng_module.remote_scopes_may_require_cycle_protection,
        "expected cross-file ExternalModule resolved via foreign-function ModuleWithProviders to set remote_scopes_may_require_cycle_protection"
    );
}
#[test]
fn test_ambient_dts_globals_missing_or_type_only_diagnostics() {
    // Without an ambient value declaration in `tsconfig.files` (even if Closure options are set,
    // or if `.d.ts` only declares an interface/type alias), `COMPILED` fails with NG1010 in full
    // mode and NG11001 on bare identifiers in `experimental-local` mode.
    for (tsconfig_json, extra_dts_file) in [
        (r#"{"files": ["app.ts"]}"#, None),
        (
            r#"{"files": ["app.ts"], "angularCompilerOptions": {"annotateForClosureCompiler": true}, "bazelOptions": {"tsickle": true}}"#,
            None,
        ),
        (
            r#"{"files": ["types.d.ts", "app.ts"]}"#,
            Some((
                "/project/types.d.ts",
                "declare interface COMPILED {}\ndeclare type OTHER_GLOBAL = boolean;",
            )),
        ),
        (
            r#"{"files": ["module_only.d.ts", "app.ts"]}"#,
            Some(("/project/module_only.d.ts", "export declare var COMPILED: boolean;")),
        ),
        (
            r#"{"files": ["cjs_module.d.ts", "app.ts"]}"#,
            Some((
                "/project/cjs_module.d.ts",
                "import x = require('other-pkg');\ndeclare var COMPILED: boolean;\ndeclare global { var UNRELATED_AUG: boolean; }",
            )),
        ),
    ] {
        let mut full_files = HashMap::new();
        full_files.insert("/project/tsconfig.json".to_string(), tsconfig_json.to_string());
        if let Some((dts_path, dts)) = extra_dts_file {
            full_files.insert(dts_path.to_string(), dts.to_string());
        }
        full_files.insert(
            "/project/app.ts".to_string(),
            r#"
                import { Component, NgModule } from '@angular/core';

                @NgModule({})
                export class FooModule {}

                @Component({
                    selector: 'standalone-cmp',
                    template: '',
                    imports: [COMPILED && FooModule],
                })
                export class StandaloneCmp {}
            "#
            .to_string(),
        );

        let full_analyzer = Analyzer::new(AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(true),
            virtual_files: Some(full_files),
            ..Default::default()
        })
        .unwrap();
        let full_meta = full_analyzer
            .get_metadata_for_file("/project/app.ts".to_string())
            .expect("app.ts metadata");
        assert!(
            full_meta.diagnostics.iter().any(|d| d.code == 1010),
            "Expected NG1010 for {tsconfig_json}, got: {:?}",
            full_meta.diagnostics
        );
    }

    let mut local_files = HashMap::new();
    local_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"], "angularCompilerOptions": {"compilationMode": "experimental-local"}}"#
            .to_string(),
    );
    let local_app_src = r#"
        import { Component, HostBinding, ViewChild } from '@angular/core';

        @Component({
            selector: 'app-cmp',
            template: '',
            styles: [COMPILED],
        })
        export class AppCmp {}

        @Component({
            selector: 'bad-host-cmp',
            template: '',
            host: COMPILED,
        })
        export class BadHostCmp {}

        @Component({
            selector: 'bad-host-value-cmp',
            template: '',
            host: { '[attr.x]': COMPILED, bad: 123 },
        })
        export class BadHostValueCmp {}

        @Component({
            selector: 'bad-query-cmp',
            template: '',
        })
        export class BadQueryCmp {
            @ViewChild(['ref', COMPILED]) child: any;
            @HostBinding(COMPILED ? 123 : 456) bound: any;
        }
    "#;
    local_files.insert("/project/app.ts".to_string(), local_app_src.to_string());
    let local_analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(local_files),
        ..Default::default()
    })
    .unwrap();
    let local_iter = local_analyzer.analyze().unwrap();
    let local_chunk = futures::executor::block_on(local_iter.next())
        .unwrap()
        .expect("chunk");
    let local_diags = &local_chunk.files[0].diagnostics;
    assert!(
        local_diags.iter().any(|d| d.code == 11001),
        "Expected NG11001 in experimental-local mode, got: {:?}",
        local_diags
    );
    for expected_msg in [
        "Decorator host metadata must be an object",
        "Decorator host metadata must be a string -> string object",
        "Failed to resolve @ViewChild predicate at position 1 to a string",
        "@HostBinding's argument must be a string",
    ] {
        assert!(
            local_diags
                .iter()
                .any(|d| d.code == 1010 && d.message_text.contains(expected_msg)),
            "Expected NG1010 containing {expected_msg:?} in experimental-local mode, got: {:?}",
            local_diags
        );
    }

    // Direct Stage-1 `ClassData::validate` callers (without `QueryEngine` completion) must also
    // report NG1010 on undeclared globals rather than skipping validation on lingering holes.
    let alloc = oxc_allocator::Allocator::default();
    let ret = oxc_parser::Parser::new(&alloc, local_app_src, oxc_span::SourceType::ts()).parse();
    let sem = oxc_semantic::SemanticBuilder::new()
        .with_build_nodes(true)
        .with_class_table(true)
        .build(&ret.program);
    let converter = crate::utils::Utf8ToUtf16::new(local_app_src);
    let analysis = crate::analyzer::analyze_parsed(
        Path::new("/project/app.ts"),
        0,
        local_app_src,
        &ret.program,
        &ret.module_record,
        &sem.semantic,
        &converter,
        false,
        false,
        false,
        true,
        false,
    );
    let mut stage1_diags = Vec::new();
    let vcx = crate::analyzer::ValidationContext {
        mode: crate::analyzer::WireMode::Syntax,
        strict_standalone: false,
        strict_injection_parameters: false,
        emit_declaration_only: false,
        experimental_local_compilation: true,
    };
    for class in &analysis.classes {
        class.validate(
            vcx,
            Path::new("/project/app.ts"),
            &converter,
            &mut stage1_diags,
        );
    }
    for expected_msg in [
        "Decorator host metadata must be an object",
        "Decorator host metadata must be a string -> string object",
        "Failed to resolve @ViewChild predicate at position 1 to a string",
        "@HostBinding's argument must be a string",
    ] {
        assert!(
            stage1_diags
                .iter()
                .any(|d| d.code == 1010 && d.message_text.contains(expected_msg)),
            "Expected Stage-1 NG1010 containing {expected_msg:?}, got: {:?}",
            stage1_diags
        );
    }
}

#[test]
fn test_ambient_dts_globals_in_local_compilation_modes() {
    // Full compilation is covered end to end by `closure_compiled_global_spec.ts`; local and
    // declaration-only compilation complete ambient globals in fields the spec's emitted code
    // doesn't expose directly (`host`, query predicates, `@Input` and `inputs` aliases).
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/closure.lib.d.ts".to_string(),
        "declare var COMPILED: boolean;\n".to_string(),
    );
    virtual_files.insert(
        "/project/imported.ts".to_string(),
        r#"
            import { Directive, NgModule } from '@angular/core';

            export const CROSS_SELECTOR = COMPILED && 'cross-closure-cmp';

            @Directive({
                selector: '[importedDir]',
                standalone: false,
            })
            export class ImportedDir {}

            @NgModule({
                declarations: [ImportedDir],
                exports: [ImportedDir],
            })
            export class ImportedModule {}
        "#
        .to_string(),
    );
    for (extra_tsconfig, emit_decl_only) in [
        (
            r#"{"files": ["closure.lib.d.ts", "imported.ts", "local_app.ts"], "angularCompilerOptions": {"compilationMode": "experimental-local"}}"#,
            false,
        ),
        (
            r#"{"files": ["closure.lib.d.ts", "imported.ts", "local_app.ts"], "compilerOptions": {"declaration": true, "emitDeclarationOnly": true}, "angularCompilerOptions": {"_experimentalAllowEmitDeclarationOnly": true}}"#,
            true,
        ),
    ] {
        let mut mode_files = virtual_files.clone();
        mode_files.insert(
            "/project/tsconfig.json".to_string(),
            extra_tsconfig.to_string(),
        );
        mode_files.insert(
            "/project/local_app.ts".to_string(),
            r#"
                import { Component, Directive, Input, Pipe, ViewChild } from '@angular/core';
                import { CROSS_SELECTOR } from './imported';

                @Component({
                    selector: CROSS_SELECTOR,
                    template: '',
                    host: COMPILED ? { role: 'button' } : {},
                })
                export class LocalCmp {
                    @ViewChild(COMPILED && 'myRef') child: any;
                    @Input(COMPILED && 'myAlias') prop: any;
                }

                @Directive({
                    selector: '[local-io-dir]',
                    inputs: [COMPILED && 'dirProp: dirAlias'],
                })
                export class LocalIoDir {
                    dirProp: any;
                }

                @Pipe({
                    name: COMPILED && 'closurePipe',
                })
                export class LocalPipe {}
            "#
            .to_string(),
        );
        let mode_analyzer = Analyzer::new(AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(false),
            virtual_files: Some(mode_files),
            ..Default::default()
        })
        .unwrap();
        let iter = mode_analyzer.analyze().unwrap();
        let mut all_files = Vec::new();
        while let Ok(Some(chunk)) = futures::executor::block_on(iter.next()) {
            all_files.extend(chunk.files);
        }
        let local_meta = all_files
            .iter()
            .find(|f| f.file_path.ends_with("local_app.ts"))
            .expect("local_app.ts metadata");
        assert!(
            local_meta.diagnostics.is_empty(),
            "Expected no diagnostics for emit_decl_only={emit_decl_only}, got: {:?}",
            local_meta.diagnostics
        );
        let local_cmp_class = local_meta
            .classes
            .iter()
            .find(|c| c.class_name.as_deref() == Some("LocalCmp"))
            .expect("LocalCmp class");
        let local_cmp = local_cmp_class.component.as_ref().expect("LocalCmp");
        assert_eq!(local_cmp.selector.as_deref(), Some("cross-closure-cmp"));
        let host_meta = local_cmp
            .host_metadata
            .as_ref()
            .expect("LocalCmp host_metadata");
        assert_eq!(host_meta.len(), 1);
        assert_eq!(host_meta[0].key, "role");
        assert_eq!(host_meta[0].value.as_deref(), Some("button"));
        assert_eq!(local_cmp_class.view_queries.len(), 1);
        assert_eq!(local_cmp_class.view_queries[0].property_name, "child");
        assert_eq!(
            local_cmp_class.view_queries[0]
                .predicate_selectors
                .as_deref(),
            Some(&["myRef".to_string()][..]),
        );
        assert_eq!(local_cmp_class.inputs.len(), 1);
        assert_eq!(local_cmp_class.inputs[0].name, "prop");
        assert_eq!(local_cmp_class.inputs[0].alias.as_deref(), Some("myAlias"),);

        let local_io_dir_class = local_meta
            .classes
            .iter()
            .find(|c| c.class_name.as_deref() == Some("LocalIoDir"))
            .expect("LocalIoDir class");
        assert_eq!(local_io_dir_class.inputs.len(), 1);
        assert_eq!(local_io_dir_class.inputs[0].name, "dirProp");
        assert_eq!(
            local_io_dir_class.inputs[0].alias.as_deref(),
            Some("dirAlias"),
        );
    }
}


/// Every `hostDirectives` entry either lands in the emitted metadata or reports a diagnostic, as in
/// ngtsc's `extractHostDirectives`: local and declaration-only compilation keep a dynamic entry
/// written as an identifier or property access verbatim and report NG11003 for any other
/// expression, while full compilation requires a class reference.
#[test]
fn test_host_directives_entries_are_never_dropped() {
    const UNSUPPORTED: &str = "11003";
    const NOT_REFERENCE: &str = "1010:Host directive must be a reference";
    const NOT_CLASS: &str = "1010:Host directive reference must be a class";
    const NOT_ARRAY: &str = "1010:hostDirectives must be an array";
    // (case, `hostDirectives` expression, [local, declaration-only, full] expectations), each
    // expectation being the emitted entries (`None` when not emitted) and the diagnostics.
    type Expected = (Option<&'static [&'static str]>, &'static [&'static str]);
    let cases: &[(&str, &str, [Expected; 3])] = &[
        (
            "undeclared identifier",
            "[LocalDir, UndeclaredDir]",
            [
                (Some(&["LocalDir", "UndeclaredDir"]), &[]),
                (Some(&["LocalDir", "UndeclaredDir"]), &[]),
                (Some(&["LocalDir"]), &[NOT_REFERENCE]),
            ],
        ),
        (
            "undeclared property access",
            "[GlobalNs.Dir, LocalDir]",
            [
                (Some(&["GlobalNs.Dir", "LocalDir"]), &[]),
                (Some(&["GlobalNs.Dir", "LocalDir"]), &[]),
                (Some(&["LocalDir"]), &[NOT_REFERENCE]),
            ],
        ),
        (
            "imported identifier",
            "[LocalDir, ImportedDir]",
            [
                (Some(&["LocalDir", "ImportedDir<./other:ImportedDir>"]), &[]),
                (Some(&["LocalDir", "ImportedDir<./other:ImportedDir>"]), &[]),
                (Some(&["LocalDir", "ImportedDir<./other:ImportedDir>"]), &[]),
            ],
        ),
        (
            "conditional on an import",
            "[IMPORTED_BOOL ? LocalDir : LocalDir]",
            [
                (Some(&["LocalDir"]), &[]),
                (None, &[UNSUPPORTED]),
                (Some(&["LocalDir"]), &[]),
            ],
        ),
        (
            "conditional on an ambient global",
            "[COMPILED ? LocalDir : LocalDir]",
            [
                (Some(&["LocalDir"]), &[]),
                (Some(&["LocalDir"]), &[]),
                (Some(&["LocalDir"]), &[]),
            ],
        ),
        (
            "conditional on an undeclared global",
            "[NOPE ? LocalDir : LocalDir]",
            [
                (None, &[UNSUPPORTED]),
                (None, &[UNSUPPORTED]),
                (Some(&[]), &[NOT_REFERENCE]),
            ],
        ),
        (
            "spread of an import",
            "[...IMPORTED_HDS]",
            [
                (Some(&["<./other:ImportedDir>"]), &[]),
                (None, &[UNSUPPORTED]),
                (Some(&["<./other:ImportedDir>"]), &[]),
            ],
        ),
        (
            "imported array",
            "IMPORTED_HDS",
            [
                (Some(&["<./other:ImportedDir>"]), &[]),
                (None, &[NOT_ARRAY]),
                (Some(&["<./other:ImportedDir>"]), &[]),
            ],
        ),
        (
            "imported inputs mapping",
            "[{directive: LocalDir, inputs: IMPORTED_INPUTS}]",
            [
                (Some(&["LocalDir[in:1]"]), &[]),
                (Some(&["LocalDir"]), &[]),
                (Some(&["LocalDir[in:1]"]), &[]),
            ],
        ),
        (
            "string entry",
            "['str', LocalDir]",
            [
                (None, &[NOT_REFERENCE]),
                (None, &[NOT_REFERENCE]),
                (Some(&["LocalDir"]), &[NOT_REFERENCE]),
            ],
        ),
        (
            "forward reference to an import",
            "[forwardRef(() => ImportedDir)]",
            [
                (Some(&["ImportedDir<./other:ImportedDir>"]), &[]),
                (None, &[UNSUPPORTED]),
                (Some(&["ImportedDir<./other:ImportedDir>"]), &[]),
            ],
        ),
        (
            "local array",
            "LOCAL_HDS",
            [
                (Some(&["LocalDir"]), &[]),
                (Some(&["LocalDir"]), &[]),
                (Some(&["LocalDir"]), &[]),
            ],
        ),
        (
            "function reference",
            "[LocalDir, notADirective]",
            [
                (Some(&["LocalDir", "notADirective"]), &[]),
                (Some(&["LocalDir", "notADirective"]), &[]),
                (Some(&["LocalDir", "notADirective"]), &[NOT_CLASS]),
            ],
        ),
    ];
    let modes = [
        (
            r#""angularCompilerOptions": {"compilationMode": "experimental-local"}"#,
            false,
        ),
        (
            r#""compilerOptions": {"declaration": true, "emitDeclarationOnly": true}, "angularCompilerOptions": {"_experimentalAllowEmitDeclarationOnly": true}"#,
            false,
        ),
        (r#""angularCompilerOptions": {}"#, true),
    ];
    for (case, host_directives, expectations) in cases {
        for ((options, optimize), (expected_entries, expected_diagnostics)) in
            modes.iter().zip(expectations)
        {
            let mut files = HashMap::new();
            files.insert(
                "/project/tsconfig.json".to_string(),
                format!(r#"{{"files": ["globals.d.ts", "other.ts", "app.ts"], {options}}}"#),
            );
            files.insert(
                "/project/globals.d.ts".to_string(),
                "declare var COMPILED: boolean;\n".to_string(),
            );
            files.insert(
                "/project/other.ts".to_string(),
                "import { Directive } from '@angular/core';\n\
                 @Directive({selector: '[imp]'}) export class ImportedDir {}\n\
                 export declare const IMPORTED_BOOL: boolean;\n\
                 export const IMPORTED_HDS = [ImportedDir];\n\
                 export const IMPORTED_INPUTS = ['x'];\n"
                    .to_string(),
            );
            files.insert(
                "/project/app.ts".to_string(),
                format!(
                    "import {{ Component, Directive, Input, forwardRef }} from '@angular/core';\n\
                     import {{ ImportedDir, IMPORTED_BOOL, IMPORTED_HDS, IMPORTED_INPUTS }} from './other';\n\
                     @Directive({{selector: '[loc]'}}) export class LocalDir {{ @Input() x: any; }}\n\
                     const LOCAL_HDS = [LocalDir];\n\
                     function notADirective() {{}}\n\
                     @Component({{selector: 'c', template: '', hostDirectives: {host_directives}}})\n\
                     export class Cmp {{}}\n"
                ),
            );
            let analyzer = Analyzer::new(AnalyzerOptions {
                tsconfig_path: Some("/project/tsconfig.json".to_string()),
                optimize: Some(*optimize),
                virtual_files: Some(files),
                ..Default::default()
            })
            .unwrap();
            let iter = if *optimize {
                analyzer.analyze_optimized().unwrap()
            } else {
                analyzer.analyze().unwrap()
            };
            let mut all_files = Vec::new();
            while let Ok(Some(chunk)) = futures::executor::block_on(iter.next()) {
                all_files.extend(chunk.files);
            }
            let meta = all_files
                .iter()
                .find(|f| f.file_path.ends_with("app.ts"))
                .expect("app.ts metadata");
            let entries: Option<Vec<String>> = meta
                .classes
                .iter()
                .find(|c| c.class_name.as_deref() == Some("Cmp"))
                .and_then(|c| c.component.as_ref())
                .and_then(|c| c.host_directives.as_ref())
                .map(|entries| {
                    entries
                        .iter()
                        .map(|entry| {
                            let alias = entry.directive.local_alias.clone().unwrap_or_default();
                            let import = entry
                                .directive
                                .consumer_import
                                .as_ref()
                                .map(|i| format!("<{}:{}>", i.specifier, i.symbol))
                                .unwrap_or_default();
                            let inputs = entry
                                .inputs
                                .as_ref()
                                .map(|i| format!("[in:{}]", i.len()))
                                .unwrap_or_default();
                            format!("{alias}{import}{inputs}")
                        })
                        .collect()
                });
            let diagnostics: Vec<String> = meta
                .diagnostics
                .iter()
                .map(|d| {
                    if d.code == 11003 {
                        UNSUPPORTED.to_string()
                    } else {
                        format!("{}:{}", d.code, d.message_text.lines().next().unwrap_or(""))
                    }
                })
                .collect();
            let mode = if *optimize { "full" } else { options };
            assert_eq!(
                entries
                    .as_deref()
                    .map(|e| e.iter().map(String::as_str).collect::<Vec<_>>()),
                expected_entries.map(|e| e.to_vec()),
                "entries for {case} in {mode}"
            );
            assert_eq!(
                diagnostics, *expected_diagnostics,
                "diagnostics for {case} in {mode}"
            );
        }
    }
}

#[test]
fn test_prefix_strategy_dts_ngmodule_skips_barrel_export_map() {
    let virtual_files: HashMap<String, String> = [
        (
            "/project/tsconfig.json",
            r#"{"compilerOptions": {"rootDirs": ["/project"], "paths": {"@org/pkg": ["./libs/pkg/index.d.ts"]}},
                "angularCompilerOptions": {"workspaceName": "my_ws", "_useHostForImportGeneration": true},
                "files": ["app.ts"]}"#,
        ),
        (
            "/project/libs/pkg/index.d.ts",
            "export { SharedModule } from './shared.module';\n\
             export * from './unrelated';\n",
        ),
        (
            "/project/libs/pkg/shared.module.d.ts",
            "import * as i0 from '@angular/core';\n\
             import * as i1 from './b';\n\
             export declare class SharedModule {\n\
               static ɵmod: i0.ɵɵNgModuleDeclaration<SharedModule, [typeof i1.B], never, [typeof i1.B]>;\n\
             }\n",
        ),
        (
            "/project/libs/pkg/b.d.ts",
            "import * as i0 from '@angular/core';\n\
             export declare class B {\n\
               static ɵcmp: i0.ɵɵComponentDeclaration<B, 'b-cmp', never, {}, {}, never, never, false, never>;\n\
             }\n",
        ),
        (
            "/project/libs/pkg/unrelated.d.ts",
            "export declare class Unrelated {}\n",
        ),
        (
            "/project/app.ts",
            "import { Component } from '@angular/core';\n\
             import { SharedModule } from '@org/pkg';\n\
             @Component({ selector: 'app-cmp', template: '<b-cmp></b-cmp>', imports: [SharedModule] })\n\
             export class AppCmp {}\n",
        ),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v.to_string()))
    .collect();

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    let meta = analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .expect("app.ts metadata");
    let decls = meta.classes[0]
        .component
        .as_ref()
        .and_then(|c| c.resolved_declarations.as_ref())
        .expect("resolved declarations");
    let b_decl = decls.iter().find(|d| d.name == "B").expect("B in scope");
    assert_eq!(
        b_decl
            .r#ref
            .consumer_import
            .as_ref()
            .map(|r| (r.specifier.as_str(), r.symbol.as_str())),
        Some(("my_ws/libs/pkg/b", "B"))
    );

    let unrelated_invalidated = analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: "/project/libs/pkg/unrelated.d.ts".to_string(),
            update_type: FileUpdateType::Changed,
            id_kind: None,
        }])
        .unwrap();
    assert!(!unrelated_invalidated.contains(&"/project/app.ts".to_string()));

    let b_invalidated = analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: "/project/libs/pkg/b.d.ts".to_string(),
            update_type: FileUpdateType::Changed,
            id_kind: None,
        }])
        .unwrap();
    assert!(b_invalidated.contains(&"/project/app.ts".to_string()));
}

#[test]
fn test_prefix_strategy_dts_host_directive_skips_barrel_export_map() {
    let virtual_files: HashMap<String, String> = [
        (
            "/project/tsconfig.json",
            r#"{"compilerOptions": {"rootDirs": ["/project"], "paths": {"@org/pkg": ["./libs/pkg/index.d.ts"]}},
                "angularCompilerOptions": {"workspaceName": "my_ws", "_useHostForImportGeneration": true},
                "files": ["app.ts"]}"#,
        ),
        (
            "/project/libs/pkg/index.d.ts",
            "export { ParentDir } from './parent';\n\
             export * from './unrelated';\n",
        ),
        (
            "/project/libs/pkg/parent.d.ts",
            "import * as i0 from '@angular/core';\n\
             import * as i1 from './host';\n\
             export declare class ParentDir {\n\
               static ɵdir: i0.ɵɵDirectiveDeclaration<ParentDir, '[parentDir]', never, {}, {}, never, never, true, [{ directive: typeof i1.HostDir; inputs: {}; outputs: {} }]>;\n\
             }\n",
        ),
        (
            "/project/libs/pkg/host.d.ts",
            "import * as i0 from '@angular/core';\n\
             export declare class HostDir {\n\
               static ɵdir: i0.ɵɵDirectiveDeclaration<HostDir, '[hostDir]', never, {}, {}, never, never, true, never>;\n\
             }\n",
        ),
        (
            "/project/libs/pkg/unrelated.d.ts",
            "export declare class Unrelated {}\n",
        ),
        (
            "/project/app.ts",
            "import { Component } from '@angular/core';\n\
             import { ParentDir } from '@org/pkg';\n\
             @Component({ selector: 'app-cmp', template: '<div parentDir></div>', imports: [ParentDir] })\n\
             export class AppCmp {}\n",
        ),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v.to_string()))
    .collect();

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    let meta = analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .expect("app.ts metadata");
    let decls = meta.classes[0]
        .component
        .as_ref()
        .and_then(|c| c.resolved_declarations.as_ref())
        .expect("resolved declarations");
    let parent = decls
        .iter()
        .find(|d| d.name == "ParentDir")
        .expect("ParentDir in scope");
    let host_dirs = parent
        .resolved_host_directives
        .as_ref()
        .expect("resolved host directives");
    assert_eq!(host_dirs.len(), 1);
    assert_eq!(host_dirs[0].directive.r#ref.invalid_reason, None);
    assert_eq!(
        host_dirs[0]
            .directive
            .r#ref
            .typecheck_import
            .as_ref()
            .map(|r| (r.specifier.as_str(), r.symbol.as_str())),
        Some(("my_ws/libs/pkg/host", "HostDir"))
    );

    let unrelated_invalidated = analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: "/project/libs/pkg/unrelated.d.ts".to_string(),
            update_type: FileUpdateType::Changed,
            id_kind: None,
        }])
        .unwrap();
    assert!(!unrelated_invalidated.contains(&"/project/app.ts".to_string()));

    let host_invalidated = analyzer
        .invalidate_files(vec![FileInvalidation {
            file_path: "/project/libs/pkg/host.d.ts".to_string(),
            update_type: FileUpdateType::Changed,
            id_kind: None,
        }])
        .unwrap();
    assert!(host_invalidated.contains(&"/project/app.ts".to_string()));
}

#[test]
fn test_request_metadata_core_resolves_component_and_skips_missing_or_non_ts() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
        import { Component } from '@angular/core';
        @Component({ selector: 'app-root', templateUrl: './app.component.html' })
        export class AppComponent {}
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.component.html".to_string(),
        "<h1>Hello</h1>".to_string(),
    );
    virtual_files.insert(
        "/@id/virtual-cmp".to_string(),
        r#"
        import { Component } from '@angular/core';
        @Component({ selector: 'app-virtual', template: '<span>v</span>' })
        export class VirtualCmp {}
        "#
        .to_string(),
    );

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    let spawner = crate::compiler::analyzer::get_global_pool().clone();

    let html_rx = analyzer
        .request_metadata_core(
            crate::ModuleRef::from("/project/app.component.html"),
            spawner.clone(),
        )
        .unwrap();
    let html_meta = futures::executor::block_on(html_rx).unwrap().unwrap();
    assert!(html_meta.is_none());

    let missing_rx = analyzer
        .request_metadata_core(
            crate::ModuleRef::from("/project/missing.ts"),
            spawner.clone(),
        )
        .unwrap();
    let missing_meta = futures::executor::block_on(missing_rx).unwrap().unwrap();
    assert!(missing_meta.is_none());

    let app_rx = analyzer
        .request_metadata_core(crate::ModuleRef::from("/project/app.ts"), spawner.clone())
        .unwrap();
    let app_meta = futures::executor::block_on(app_rx)
        .unwrap()
        .unwrap()
        .expect("expected metadata for app.ts");
    assert_eq!(app_meta.classes.len(), 1);
    assert_eq!(
        app_meta.classes[0].class_name.as_deref(),
        Some("AppComponent")
    );

    // Once a virtual module without a `.ts` extension is interned as `IdKind::Virtual`, follow-up
    // bare-string (`ModuleRef::Path`) lookups resolve to its virtual `FileId` instead of failing
    // `is_ts_file`.
    let explicit_virtual_rx = analyzer
        .request_metadata_core(
            crate::ModuleRef::Explicit {
                id: "/@id/virtual-cmp".to_string(),
                id_kind: crate::host::IdKind::Virtual,
            },
            spawner.clone(),
        )
        .unwrap();
    let explicit_virtual_meta = futures::executor::block_on(explicit_virtual_rx)
        .unwrap()
        .unwrap()
        .expect("expected metadata for explicit virtual module");
    assert_eq!(
        explicit_virtual_meta.classes[0].class_name.as_deref(),
        Some("VirtualCmp")
    );

    let bare_virtual_rx = analyzer
        .request_metadata_core(crate::ModuleRef::from("/@id/virtual-cmp"), spawner)
        .unwrap();
    let bare_virtual_meta = futures::executor::block_on(bare_virtual_rx)
        .unwrap()
        .unwrap()
        .expect("expected metadata for bare-string lookup of interned virtual module");
    assert_eq!(
        bare_virtual_meta.classes[0].class_name.as_deref(),
        Some("VirtualCmp")
    );

    let sync_virtual_meta = analyzer
        .get_metadata_for_file("/@id/virtual-cmp".to_string())
        .expect("expected sync metadata for bare-string lookup of interned virtual module");
    assert_eq!(
        sync_virtual_meta.classes[0].class_name.as_deref(),
        Some("VirtualCmp")
    );
}

#[test]
fn test_virtual_entry_points_updates_and_invalidations() {
    use crate::host::IdKind;

    let analyzer = Analyzer::new_core(AnalyzerOptions {
        entry_points: Some(vec!["/project/boot.ts".to_string()]),
        optimize: Some(true),
        virtual_files: Some(HashMap::from([(
            "/project/boot.ts".to_string(),
            "export const BOOT = 1;".to_string(),
        )])),
        ..Default::default()
    })
    .unwrap();

    // Relative `IdKind::Path` entry points are still rejected, while opaque `IdKind::Virtual`
    // entry points bypass path-absoluteness validation and separator normalization.
    let rel_entries = vec![crate::ModuleRef::Path("relative/app.ts".to_string())];
    let err = analyzer
        .set_entry_points_refs_core(rel_entries)
        .expect_err("relative path entry point must fail");
    assert!(err.contains("must be absolute paths"), "got: {err}");

    let virtual_id = "\0virtual:app\\cmp";
    analyzer
        .set_entry_points_refs_core(vec![crate::ModuleRef::Explicit {
            id: virtual_id.to_string(),
            id_kind: IdKind::Virtual,
        }])
        .expect("virtual entry point must succeed");

    let updated = analyzer
        .update_file_content_core(vec![FileUpdate {
            file_path: virtual_id.to_string(),
            content: "import { Component } from '@angular/core';\n\
                      @Component({ selector: 'virt-cmp', template: '<p>virt</p>' })\n\
                      export class VirtCmp {}\n"
                .to_string(),
            id_kind: Some(IdKind::Virtual),
            format: None,
        }])
        .unwrap();
    assert!(updated.contains(&virtual_id.to_string()));

    // `canonical_paths_core` must not normalize backslashes on interned virtual module IDs.
    assert_eq!(
        analyzer.canonical_paths_core(vec![virtual_id.to_string()]),
        vec![virtual_id.to_string()]
    );

    let spawner = crate::compiler::analyzer::get_global_pool().clone();
    let meta_rx = analyzer
        .request_metadata_core(
            crate::ModuleRef::Explicit {
                id: virtual_id.to_string(),
                id_kind: IdKind::Virtual,
            },
            spawner,
        )
        .unwrap();
    let meta = futures::executor::block_on(meta_rx)
        .unwrap()
        .unwrap()
        .expect("expected metadata for virtual module");
    assert_eq!(meta.file_path, virtual_id);
    assert_eq!(meta.id_kind, Some(IdKind::Virtual));
    assert_eq!(meta.classes.len(), 1);
    assert_eq!(meta.classes[0].class_name.as_deref(), Some("VirtCmp"));

    let deleted = analyzer
        .invalidate_files_core(vec![FileInvalidation {
            file_path: virtual_id.to_string(),
            update_type: FileUpdateType::Deleted,
            id_kind: Some(IdKind::Virtual),
        }])
        .unwrap();
    assert!(deleted.contains(&virtual_id.to_string()));
}

fn drive_batching_stream<F>(
    mut rx: futures::channel::mpsc::UnboundedReceiver<Result<crate::CompilationChunk, String>>,
    batch_host: &crate::host::BatchingHost,
    mut handle_batch: F,
) -> Vec<crate::CompilationChunk>
where
    F: FnMut(crate::host::HostRequestBatch) -> crate::host::HostBatchResults,
{
    use futures::FutureExt;
    use futures::StreamExt;

    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let mut chunks = Vec::new();
    loop {
        if let Some(next_item) = rx.next().now_or_never() {
            match next_item {
                Some(Ok(chunk)) => {
                    chunks.push(chunk);
                    continue;
                }
                Some(Err(err)) => panic!("analysis stream failed: {err}"),
                None => return chunks,
            }
        }
        if let Some(batch) = batch_host.take_pending_batch() {
            let results = handle_batch(batch.clone());
            batch_host.provide_results(batch.id, results).unwrap();
            continue;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "BatchingHost stream timed out"
        );
        std::thread::sleep(std::time::Duration::from_micros(200));
    }
}

#[test]
fn test_batching_host_analyzer_matches_default_fs_host_wire_output() {
    use crate::fs::OverlayFileSystem;
    use crate::host::{
        AnalysisHost, DefaultFsHost, HostBatchResults, ResolveRequest, WireLoadResult,
        WireResolveResult, WireSlotOutcome,
    };
    use crate::AnalyzerOptions;
    use futures::FutureExt;
    use std::collections::BTreeMap;

    let files = HashMap::from([
        (
            "/parity/app.module.ts".to_string(),
            "import { NgModule } from '@angular/core';\n\
             import { BannerCmp } from './banner.component';\n\
             import { SharedPipe } from './shared/shared.pipe';\n\
             import { LibDir } from '@my/lib';\n\
             @NgModule({\n\
               declarations: [BannerCmp],\n\
               imports: [SharedPipe, LibDir],\n\
               exports: [BannerCmp, SharedPipe, LibDir],\n\
             })\n\
             export class AppModule {}\n"
                .to_string(),
        ),
        (
            "/parity/banner.component.ts".to_string(),
            "import { Component } from '@angular/core';\n\
             @Component({\n\
               selector: 'app-banner',\n\
               standalone: false,\n\
               templateUrl: './banner.component.html',\n\
               styleUrl: './banner.component.css',\n\
             })\n\
             export class BannerCmp { label = 'hello'; }\n"
                .to_string(),
        ),
        (
            "/parity/banner.component.html".to_string(),
            "<div libDir>{{ label | sharedPipe }}</div>".to_string(),
        ),
        (
            "/parity/banner.component.css".to_string(),
            ".banner { display: block; }".to_string(),
        ),
        (
            "/parity/shared/shared.pipe.ts".to_string(),
            "import { Pipe } from '@angular/core';\n\
             @Pipe({ name: 'sharedPipe' })\n\
             export class SharedPipe { transform(v: string) { return v; } }\n"
                .to_string(),
        ),
        (
            "/parity/standalone.component.ts".to_string(),
            "import { Component } from '@angular/core';\n\
             import { AppModule } from './app.module';\n\
             @Component({\n\
               selector: 'app-standalone',\n\
               template: '<app-banner></app-banner>',\n\
               imports: [AppModule],\n\
             })\n\
             export class StandaloneCmp {}\n"
                .to_string(),
        ),
        (
            "/parity/node_modules/@my/lib/package.json".to_string(),
            r#"{"name": "@my/lib", "typings": "./index.d.ts"}"#.to_string(),
        ),
        (
            "/parity/node_modules/@my/lib/index.d.ts".to_string(),
            "import * as i0 from '@angular/core';\n\
             export declare class LibDir {\n\
               static ɵdir: i0.ɵɵDirectiveDeclaration<LibDir, '[libDir]', never, {}, {}, never, never, true, never>;\n\
             }\n"
                .to_string(),
        ),
    ]);

    let entry_points = vec![
        "/parity/app.module.ts".to_string(),
        "/parity/standalone.component.ts".to_string(),
    ];

    let default_analyzer = Analyzer::new_core(AnalyzerOptions {
        entry_points: Some(entry_points.clone()),
        optimize: Some(true),
        virtual_files: Some(files.clone()),
        ..Default::default()
    })
    .unwrap();
    let mut default_by_file = BTreeMap::new();
    let default_iterator = default_analyzer.analyze_optimized().unwrap();
    while let Ok(Some(chunk)) = futures::executor::block_on(default_iterator.next()) {
        for file in chunk.files {
            default_by_file.insert(
                file.file_path.clone(),
                serde_json::to_value(&file).unwrap(),
            );
        }
    }

    // Build a standalone TS-style backing host over `files` while `batch_analyzer` itself runs on
    // `NoopFs` with zero virtual files.
    let backing_fs = OverlayFileSystem::new_with_overlay();
    for (p, content) in &files {
        backing_fs.upsert_file(PathBuf::from(p), content.clone());
    }
    let backing_host = DefaultFsHost::from_fs_and_options(backing_fs, None, false, None);

    let (batch_analyzer, batch_host) = Analyzer::new_core_with_batching_host(AnalyzerOptions {
        entry_points: Some(entry_points),
        optimize: Some(true),
        ..Default::default()
    })
    .unwrap();
    assert!(!batch_analyzer.is_synchronous_host());
    assert!(batch_analyzer
        .get_file_content_core("/parity/app.module.ts".to_string())
        .is_err());
    assert!(default_analyzer
        .lookup_host_file_content_core("/parity/app.module.ts".to_string())
        .is_err());
    let pre_lookup = batch_analyzer
        .lookup_host_file_content_core("/parity/app.module.ts".to_string())
        .unwrap();
    assert_eq!(pre_lookup.code, None);
    assert_eq!(pre_lookup.id.as_str(), "/parity/app.module.ts");
    assert!(!pre_lookup.external);

    let spawner = crate::compiler::analyzer::get_global_pool().clone();
    let rx = batch_analyzer.analyze_optimized_core(spawner).unwrap();
    let batch_chunks = drive_batching_stream(rx, &batch_host, |batch| {
        let resolve = batch
            .resolve
            .into_iter()
            .map(|w| {
                let req = ResolveRequest::new(w.importer, w.specifier, w.kind)
                    .with_type_only(w.type_only)
                    .with_attributes(w.attributes.into_iter().collect());
                let resolved = backing_host
                    .resolve(req)
                    .now_or_never()
                    .unwrap()
                    .unwrap()?;
                let is_external = resolved.id.as_str().contains("/node_modules/");
                Some(WireSlotOutcome::Ok(WireResolveResult {
                    id: resolved.id,
                    id_kind: resolved.id_kind,
                    format: resolved.format,
                    external: is_external,
                    code: None,
                }))
            })
            .collect();
        let resolve_resource = batch
            .resolve_resource
            .into_iter()
            .map(|w| {
                let resolved = backing_host
                    .resolve_resource(&w.containing_file, &w.url, w.kind)
                    .now_or_never()
                    .unwrap()
                    .unwrap()?;
                Some(WireSlotOutcome::Ok(
                    crate::host::WireResourceResolveResult {
                        id: resolved.id,
                        id_kind: resolved.id_kind,
                        code: resolved.code.map(|c| c.to_string()),
                    },
                ))
            })
            .collect();
        let load = batch
            .load
            .into_iter()
            .map(|w| {
                let loaded = backing_host
                    .load(&w.id, w.kind, w.external)
                    .now_or_never()
                    .unwrap()
                    .unwrap()?;
                Some(WireSlotOutcome::Ok(WireLoadResult {
                    code: loaded.code.to_string(),
                    format: loaded.format,
                }))
            })
            .collect();
        HostBatchResults {
            resolve,
            resolve_resource,
            load,
            ..Default::default()
        }
    });

    let mut batch_by_file = BTreeMap::new();
    for chunk in batch_chunks {
        for file in chunk.files {
            batch_by_file.insert(
                file.file_path.clone(),
                serde_json::to_value(&file).unwrap(),
            );
        }
    }

    /// Replaces every `fileId` in `value` with the path `analyzer` interned it for. A `FileId` is
    /// a handle each analyzer assigns in the order it first discovers a file, and on the native
    /// pool that order depends on scheduling (the BatchingHost answers a whole batch at once,
    /// resuming several analyses together), so the two analyzers can number the same files
    /// differently.
    fn file_ids_to_paths(value: &mut serde_json::Value, analyzer: &Analyzer) {
        match value {
            serde_json::Value::Object(map) => {
                for (key, field) in map.iter_mut() {
                    if key == "fileId" {
                        let path = field
                            .as_u64()
                            .and_then(|id| analyzer.file_path(id.try_into().ok()?))
                            .unwrap_or_else(|| panic!("fileId {field} is not interned"));
                        *field = serde_json::Value::String(path);
                    } else {
                        file_ids_to_paths(field, analyzer);
                    }
                }
            }
            serde_json::Value::Array(items) => {
                for item in items {
                    file_ids_to_paths(item, analyzer);
                }
            }
            _ => {}
        }
    }
    for value in default_by_file.values_mut() {
        file_ids_to_paths(value, &default_analyzer);
    }
    for value in batch_by_file.values_mut() {
        file_ids_to_paths(value, &batch_analyzer);
    }

    assert_eq!(default_by_file.len(), 4);
    assert_eq!(batch_by_file, default_by_file);

    let module_lookup = batch_analyzer
        .lookup_host_file_content_core("/parity/app.module.ts".to_string())
        .unwrap();
    assert_eq!(
        module_lookup.code.as_deref(),
        files.get("/parity/app.module.ts").map(String::as_str)
    );
    assert!(!module_lookup.external);

    let ext_dts_path = "/parity/node_modules/@my/lib/index.d.ts";
    let ext_lookup = batch_analyzer
        .lookup_host_file_content_core(ext_dts_path.to_string())
        .unwrap();
    assert_eq!(
        ext_lookup.code.as_deref(),
        files.get(ext_dts_path).map(String::as_str)
    );
    assert!(ext_lookup.external);

    batch_analyzer
        .invalidate_files_core(vec![crate::FileInvalidation {
            file_path: ext_dts_path.to_string(),
            update_type: crate::FileUpdateType::Changed,
            id_kind: None,
        }])
        .unwrap();
    let evicted_ext = batch_analyzer
        .lookup_host_file_content_core(ext_dts_path.to_string())
        .unwrap();
    assert_eq!(evicted_ext.code, None);
    assert!(evicted_ext.external);

    batch_analyzer
        .update_file_content_core(vec![crate::FileUpdate {
            file_path: "/parity/app.module.ts".to_string(),
            content: "// overlay edit\n".to_string(),
            id_kind: None,
            format: None,
        }])
        .unwrap();
    let overlay_lookup = batch_analyzer
        .lookup_host_file_content_core("/parity/app.module.ts".to_string())
        .unwrap();
    assert_eq!(overlay_lookup.code.as_deref(), Some("// overlay edit\n"));
}

#[test]
fn test_batching_host_protocol_errors_cancellation_and_created_reresolution() {
    use crate::host::{
        HostBatchResults, IdKind, ModuleFormat, ModuleId, WireLoadResult, WireResolveResult,
        WireSlotOutcome,
    };
    use crate::{AnalyzerOptions, FileInvalidation, FileUpdateType};
    use std::sync::Mutex;

    let sources: Arc<Mutex<HashMap<String, String>>> = Arc::new(Mutex::new(HashMap::from([(
        "/proto/app.ts".to_string(),
        "import { Component } from '@angular/core';\n\
         import { BrokenDir } from './broken';\n\
         import { CreatedDir } from './created';\n\
         @Component({\n\
           selector: 'app-proto',\n\
           template: '<div createdDir></div>',\n\
           imports: [BrokenDir, CreatedDir],\n\
         })\n\
         export class ProtoCmp {}\n"
            .to_string(),
    )])));

    let (analyzer, batch_host) = Analyzer::new_core_with_batching_host(AnalyzerOptions {
        entry_points: Some(vec!["/proto/app.ts".to_string()]),
        optimize: Some(true),
        ..Default::default()
    })
    .unwrap();
    let spawner = crate::compiler::analyzer::get_global_pool().clone();

    // 1. Start an initial stream, wait until its first batch is active, then cancel mid-wave by
    //    starting a fresh stream and verify late results for the cancelled batch are ignored.
    let _abandoned_rx = analyzer.analyze_optimized_core(spawner.clone()).unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let cancelled_batch = loop {
        if let Some(batch) = batch_host.take_pending_batch() {
            break batch;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "timed out waiting for first batch"
        );
        std::thread::sleep(std::time::Duration::from_micros(200));
    };

    // Starting a new stream cancels the in-flight run and drops `cancelled_batch`.
    let rx1 = analyzer.analyze_optimized_core(spawner.clone()).unwrap();
    batch_host
        .provide_results(cancelled_batch.id, HostBatchResults::default())
        .expect("late results for cancelled batch must be ignored");

    // 2. Drive `rx1`: `./broken` returns `{ error }`, `./created` returns `null` (not created yet).
    let sources_ref = Arc::clone(&sources);
    let chunks1 = drive_batching_stream(rx1, &batch_host, |batch| {
        let map = sources_ref.lock().unwrap();
        let resolve = batch
            .resolve
            .into_iter()
            .map(|req| match req.specifier.as_str() {
                "./broken" => Some(WireSlotOutcome::Error {
                    error: "Simulated bundler resolver error".to_string(),
                }),
                "./created" => map.contains_key("/proto/created.ts").then(|| {
                    WireSlotOutcome::Ok(WireResolveResult {
                        id: ModuleId::from("/proto/created.ts"),
                        id_kind: IdKind::Path,
                        format: Some(ModuleFormat::Ts),
                        external: false,
                        code: None,
                    })
                }),
                _ => None,
            })
            .collect();
        let load = batch
            .load
            .into_iter()
            .map(|req| {
                map.get(req.id.as_str()).map(|code| {
                    WireSlotOutcome::Ok(WireLoadResult {
                        code: code.clone(),
                        format: Some(ModuleFormat::Ts),
                    })
                })
            })
            .collect();
        HostBatchResults {
            resolve,
            load,
            ..Default::default()
        }
    });

    // The names in the scope of the first class of `file`.
    let declaration_names = |file: &AnalysisResult| -> Vec<String> {
        file.classes
            .first()
            .and_then(|class| class.component.as_ref())
            .and_then(|component| component.resolved_declarations.as_ref())
            .map(|decls| decls.iter().map(|d| d.name.clone()).collect())
            .unwrap_or_default()
    };

    let app_res1 = &chunks1[0].files[0];
    assert_eq!(app_res1.file_path, "/proto/app.ts");
    // Neither `./broken` (`{error}`) nor `./created` (`null`) resolves, and neither panics. The
    // engine reports nothing for an unresolved import, a host error included, so both are simply
    // missing from the component's scope.
    let names1 = declaration_names(app_res1);
    assert!(
        !names1.iter().any(|n| n == "BrokenDir" || n == "CreatedDir"),
        "unresolved imports must not be in scope, got: {names1:?}"
    );

    // 3. Create `/proto/created.ts`, fix `./broken` to resolve to `/proto/broken.ts`, notify
    //    `FileUpdateType::Created`, and verify delta compilation re-resolves both imports.
    {
        let mut map = sources.lock().unwrap();
        map.insert(
            "/proto/created.ts".to_string(),
            "import { Directive } from '@angular/core';\n\
             @Directive({ selector: '[createdDir]' })\n\
             export class CreatedDir {}\n"
                .to_string(),
        );
        map.insert(
            "/proto/broken.ts".to_string(),
            "import { Directive } from '@angular/core';\n\
             @Directive({ selector: '[brokenDir]' })\n\
             export class BrokenDir {}\n"
                .to_string(),
        );
    }

    let invalidated = analyzer
        .invalidate_files_core(vec![FileInvalidation {
            file_path: "/proto/created.ts".to_string(),
            update_type: FileUpdateType::Created,
            id_kind: None,
        }])
        .unwrap();
    assert!(invalidated.contains(&"/proto/app.ts".to_string()));

    let rx2 = analyzer.analyze_optimized_delta_core(spawner).unwrap();
    let sources_ref = Arc::clone(&sources);
    let chunks2 = drive_batching_stream(rx2, &batch_host, |batch| {
        let map = sources_ref.lock().unwrap();
        let resolve = batch
            .resolve
            .into_iter()
            .map(|req| match req.specifier.as_str() {
                "./broken" => Some(WireSlotOutcome::Ok(WireResolveResult {
                    id: ModuleId::from("/proto/broken.ts"),
                    id_kind: IdKind::Path,
                    format: Some(ModuleFormat::Ts),
                    external: false,
                    code: None,
                })),
                "./created" => Some(WireSlotOutcome::Ok(WireResolveResult {
                    id: ModuleId::from("/proto/created.ts"),
                    id_kind: IdKind::Path,
                    format: Some(ModuleFormat::Ts),
                    external: false,
                    code: None,
                })),
                _ => None,
            })
            .collect();
        let load = batch
            .load
            .into_iter()
            .map(|req| {
                map.get(req.id.as_str()).map(|code| {
                    WireSlotOutcome::Ok(WireLoadResult {
                        code: code.clone(),
                        format: Some(ModuleFormat::Ts),
                    })
                })
            })
            .collect();
        HostBatchResults {
            resolve,
            load,
            ..Default::default()
        }
    });

    let app_res2 = chunks2
        .iter()
        .flat_map(|chunk| &chunk.files)
        .find(|file| file.file_path == "/proto/app.ts")
        .expect("expected /proto/app.ts in delta output");
    assert!(
        app_res2.diagnostics.is_empty(),
        "expected diagnostics to clear after Created re-resolution, got: {:?}",
        app_res2.diagnostics
    );
    let decls = app_res2.classes[0]
        .component
        .as_ref()
        .unwrap()
        .resolved_declarations
        .as_ref()
        .unwrap();
    assert!(decls.iter().any(|d| d.name == "CreatedDir"));
}

/// A delta stream that is cancelled while parked on the host must give back the dirty files it
/// took, including one it had already streamed: that stream never completed, so the next delta
/// pass has to stream the file again, without re-streaming completed unchanged files.
///
/// Streams here are not optimized, so nothing asks the host before the dirty files are taken, and
/// `a.ts` needs no other file to be analyzed. `c.ts` is only reached through `a.ts`, so its load
/// is requested after every request `a.ts` makes, and can be withheld without holding `a.ts` up.
#[test]
fn test_batching_host_delta_cancellation_restores_dirty_snapshot_and_normalizes_paths() {
    use crate::host::{
        HostBatchResults, IdKind, ModuleFormat, ModuleId, WireLoadResult, WireResolveResult,
        WireSlotOutcome,
    };
    use crate::{AnalyzerOptions, FileInvalidation, FileUpdate, FileUpdateType};
    use futures::FutureExt;
    use futures::StreamExt;
    use std::collections::HashSet;
    use std::sync::Mutex;

    let component_a = |text: &str| {
        format!(
            "import {{ Component }} from '@angular/core';\n\
             import {{ CmpC }} from './c';\n\
             export const KEEP_C = CmpC;\n\
             @Component({{ selector: 'cmp-a', template: '<p>{text}</p>' }})\n\
             export class CmpA {{}}\n"
        )
    };
    let component_c = |text: &str| {
        format!(
            "import {{ Component }} from '@angular/core';\n\
             @Component({{ selector: 'cmp-c', template: '<p>{text}</p>' }})\n\
             export class CmpC {{}}\n"
        )
    };
    let component_u = |text: &str| {
        format!(
            "import {{ Component }} from '@angular/core';\n\
             @Component({{ selector: 'cmp-u', template: '<p>{text}</p>' }})\n\
             export class CmpU {{}}\n"
        )
    };
    let sources: Mutex<HashMap<String, String>> = Mutex::new(HashMap::from([
        ("/delta/a.ts".to_string(), component_a("a1")),
        ("/delta/c.ts".to_string(), component_c("c1")),
        ("/delta/unchanged.ts".to_string(), component_u("u1")),
    ]));

    let (analyzer, batch_host) = Analyzer::new_core_with_batching_host(AnalyzerOptions {
        entry_points: Some(vec![
            "/delta/a.ts".to_string(),
            "/delta/unchanged.ts".to_string(),
        ]),
        ..Default::default()
    })
    .unwrap();
    let spawner = crate::compiler::analyzer::get_global_pool().clone();

    // Resolves `./c` and `@angular/core` so `unchanged.ts` has no unresolved imports that a
    // newly created file (`/delta/uninterned.ts`) would force to re-resolve, and loads `sources`.
    let answer = |batch: crate::host::HostRequestBatch| {
        let map = sources.lock().unwrap();
        let resolve = batch
            .resolve
            .into_iter()
            .map(|req| match req.specifier.as_str() {
                "./c" => Some(WireSlotOutcome::Ok(WireResolveResult {
                    id: ModuleId::from("/delta/c.ts"),
                    id_kind: IdKind::Path,
                    format: Some(ModuleFormat::Ts),
                    external: false,
                    code: None,
                })),
                "@angular/core" => Some(WireSlotOutcome::Ok(WireResolveResult {
                    id: ModuleId::from("/node_modules/@angular/core/index.d.ts"),
                    id_kind: IdKind::Path,
                    format: Some(ModuleFormat::Dts),
                    external: true,
                    code: Some("export declare const Component: any;\n".to_string()),
                })),
                _ => None,
            })
            .collect();
        let load = batch
            .load
            .into_iter()
            .map(|req| {
                map.get(req.id.as_str()).map(|code| {
                    WireSlotOutcome::Ok(WireLoadResult {
                        code: code.clone(),
                        format: Some(ModuleFormat::Ts),
                    })
                })
            })
            .collect();
        HostBatchResults {
            resolve,
            load,
            ..Default::default()
        }
    };
    let streamed = |chunks: &[crate::CompilationChunk]| -> HashSet<String> {
        chunks
            .iter()
            .flat_map(|chunk| chunk.files.iter().map(|f| f.file_path.clone()))
            .collect()
    };

    // 1. Baseline: a completed full stream over `a.ts`, `c.ts`, and `unchanged.ts`.
    let rx0 = analyzer.analyze_core(spawner.clone()).unwrap();
    let chunks0 = drive_batching_stream(rx0, &batch_host, &answer);
    assert_eq!(
        streamed(&chunks0),
        HashSet::from([
            "/delta/a.ts".to_string(),
            "/delta/c.ts".to_string(),
            "/delta/unchanged.ts".to_string(),
        ])
    );
    let unchanged_lookup = analyzer
        .lookup_host_file_content_core("/delta/unchanged.ts".to_string())
        .unwrap();
    let unchanged_code = unchanged_lookup.code.unwrap();
    assert!(unchanged_code.contains("<p>u1</p>"));

    // 2. Non-normalized `IdKind::Path` updates and lookups hit the normalized `ModuleId` key,
    //    including for uninterned files.
    analyzer
        .update_file_content_core(vec![
            FileUpdate {
                file_path: "/delta/./a.ts".to_string(),
                content: component_a("a2"),
                id_kind: None,
                format: None,
            },
            FileUpdate {
                file_path: "/delta/uninterned.ts".to_string(),
                content: "export const EXTRA = 1;\n".to_string(),
                id_kind: None,
                format: None,
            },
        ])
        .unwrap();
    assert!(analyzer
        .lookup_host_file_content_core("/delta/a.ts".to_string())
        .unwrap()
        .code
        .as_deref()
        .unwrap()
        .contains("<p>a2</p>"));
    assert_eq!(
        analyzer
            .lookup_host_file_content_core("/delta/./uninterned.ts".to_string())
            .unwrap()
            .code
            .as_deref(),
        Some("export const EXTRA = 1;\n")
    );

    // `c.ts` changes on the host without an overlay, so analyzing it again has to load it.
    sources
        .lock()
        .unwrap()
        .insert("/delta/c.ts".to_string(), component_c("c2"));
    analyzer
        .invalidate_files_core(vec![FileInvalidation {
            file_path: "/delta/./c.ts".to_string(),
            update_type: FileUpdateType::Changed,
            id_kind: None,
        }])
        .unwrap();

    // 3. Delta stream 1 takes the dirty files (`a.ts` and `c.ts`), streams `a.ts` from its
    //    overlay, and parks on the load of `c.ts`, which is withheld.
    let mut rx1 = analyzer.analyze_delta_core(spawner.clone()).unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let mut streamed_a = false;
    let mut parked_on_c = false;
    while !(streamed_a && parked_on_c) {
        if let Some(item) = rx1.next().now_or_never() {
            let chunk = item
                .expect("stream 1 cannot end while the load of c.ts is withheld")
                .expect("chunk");
            streamed_a |= chunk.files.iter().any(|f| f.file_path == "/delta/a.ts");
            continue;
        }
        if let Some(batch) = batch_host.take_pending_batch() {
            if batch.load.iter().any(|req| req.id.as_str() == "/delta/c.ts") {
                assert!(
                    batch.resolve.is_empty() && batch.load.len() == 1,
                    "the load of c.ts must not share a batch with a request a.ts needs: {batch:?}"
                );
                parked_on_c = true;
            } else {
                let results = answer(batch.clone());
                batch_host.provide_results(batch.id, results).unwrap();
            }
            continue;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "timed out in stream 1 (streamed a.ts: {streamed_a}, parked on c.ts: {parked_on_c})"
        );
        std::thread::sleep(std::time::Duration::from_micros(200));
    }

    //    Starting delta stream 2 cancels stream 1 mid-wave. `a.ts` is analyzed and cached by now,
    //    so only the dirty files stream 1 gives back make stream 2 stream it again, while
    //    completed `unchanged.ts` stays cached and is not re-emitted.
    let rx2 = analyzer.analyze_delta_core(spawner.clone()).unwrap();
    drop(rx1);
    let chunks2 = drive_batching_stream(rx2, &batch_host, &answer);
    assert_eq!(
        streamed(&chunks2),
        HashSet::from(["/delta/a.ts".to_string(), "/delta/c.ts".to_string()]),
        "delta stream 2 must re-stream dirty a.ts and c.ts without re-streaming unchanged.ts"
    );

    // 4. Dropping a `request_metadata_core` receiver mid-wave cancels its parked lookup cleanly
    //    without re-enqueuing an orphaned host request on cancellation.
    analyzer
        .invalidate_files_core(vec![FileInvalidation {
            file_path: "/delta/./a.ts".to_string(),
            update_type: FileUpdateType::Changed,
            id_kind: None,
        }])
        .unwrap();
    let meta_rx = analyzer
        .request_metadata_core(crate::ModuleRef::from("/delta/a.ts"), spawner)
        .unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        if batch_host.take_pending_batch().is_some() {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "timed out waiting for parked metadata batch"
        );
        std::thread::sleep(std::time::Duration::from_micros(200));
    }
    drop(meta_rx);
    // Give the pool time to see the dropped receiver, and then the cancellation, before checking
    // that nothing was queued again.
    std::thread::sleep(std::time::Duration::from_millis(50));
    analyzer.cancel_current_analysis();
    std::thread::sleep(std::time::Duration::from_millis(50));
    assert!(batch_host.take_pending_batch().is_none());
}

/// Editing a file while its `request_metadata_core` lookup has already parsed the pre-edit source
/// and is parked on a dependency must restart the metadata lookup against the post-edit source
/// rather than caching a stale `AnalyzeFileWire` entry after invalidation.
#[test]
fn test_batching_host_in_flight_metadata_restarts_on_file_update_without_stale_cache() {
    use crate::host::{
        HostBatchResults, IdKind, ModuleFormat, ModuleId, WireLoadResult, WireResolveResult,
        WireSlotOutcome,
    };
    use crate::{AnalyzerOptions, FileUpdate};

    let app_v1 = "import { Component } from '@angular/core';\n\
                  import { Dir } from './dir';\n\
                  @Component({ selector: 'app-v1', imports: [Dir], template: '<p dir>v1</p>' })\n\
                  export class AppV1 {}\n";
    let app_v2 = "import { Component } from '@angular/core';\n\
                  import { Dir } from './dir';\n\
                  @Component({ selector: 'app-v2', imports: [Dir], template: '<p dir>v2</p>' })\n\
                  export class AppV2 {}\n";
    let dir_src = "import { Directive } from '@angular/core';\n\
                   @Directive({ selector: '[dir]' })\n\
                   export class Dir {}\n";

    let (analyzer, batch_host) = Analyzer::new_core_with_batching_host(AnalyzerOptions {
        entry_points: Some(vec!["/meta/app.ts".to_string()]),
        optimize: Some(true),
        ..Default::default()
    })
    .unwrap();
    let spawner = crate::compiler::analyzer::get_global_pool().clone();

    let answer = |batch: crate::host::HostRequestBatch| {
        let resolve = batch
            .resolve
            .into_iter()
            .map(|req| {
                (req.specifier == "./dir").then(|| {
                    WireSlotOutcome::Ok(WireResolveResult {
                        id: ModuleId::from("/meta/dir.ts"),
                        id_kind: IdKind::Path,
                        format: Some(ModuleFormat::Ts),
                        external: false,
                        code: None,
                    })
                })
            })
            .collect();
        let load = batch
            .load
            .into_iter()
            .map(|req| {
                let code = match req.id.as_str() {
                    "/meta/app.ts" => Some(app_v1.to_string()),
                    "/meta/dir.ts" => Some(dir_src.to_string()),
                    _ => None,
                };
                code.map(|code| {
                    WireSlotOutcome::Ok(WireLoadResult {
                        code,
                        format: Some(ModuleFormat::Ts),
                    })
                })
            })
            .collect();
        HostBatchResults {
            resolve,
            load,
            ..Default::default()
        }
    };

    let target = crate::ModuleRef::from("/meta/app.ts");
    let mut meta_rx = analyzer
        .request_metadata_core(target, spawner.clone())
        .unwrap();

    // Answer `app.ts` and `./dir` resolution until the lookup parks on loading `/meta/dir.ts`.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        assert!(
            meta_rx.try_recv().unwrap().is_none(),
            "metadata cannot finish while /meta/dir.ts load is withheld"
        );
        if let Some(batch) = batch_host.take_pending_batch() {
            if batch.load.iter().any(|req| req.id.as_str() == "/meta/dir.ts") {
                break;
            }
            let results = answer(batch.clone());
            batch_host.provide_results(batch.id, results).unwrap();
            continue;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "timed out waiting for metadata lookup to park on /meta/dir.ts"
        );
        std::thread::sleep(std::time::Duration::from_micros(200));
    }

    // Update `/meta/app.ts` while `meta_rx` is parked on `/meta/dir.ts`.
    analyzer
        .update_file_content_core(vec![FileUpdate {
            file_path: "/meta/app.ts".to_string(),
            content: app_v2.to_string(),
            id_kind: None,
            format: None,
        }])
        .unwrap();

    // Drive the restarted metadata lookup to completion and verify both `meta_rx` and the cached
    // `AnalyzeFileWire` entry reflect `AppV2` rather than the pre-edit `AppV1`.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let meta = loop {
        if let Some(res) = meta_rx.try_recv().unwrap() {
            break res.unwrap().expect("expected metadata for /meta/app.ts");
        }
        if let Some(batch) = batch_host.take_pending_batch() {
            let results = answer(batch.clone());
            batch_host.provide_results(batch.id, results).unwrap();
            continue;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "timed out waiting for restarted metadata lookup"
        );
        std::thread::sleep(std::time::Duration::from_micros(200));
    };
    assert_eq!(meta.classes.len(), 1);
    assert_eq!(meta.classes[0].class_name.as_deref(), Some("AppV2"));

    let rx = analyzer.analyze_optimized_core(spawner).unwrap();
    let chunks = drive_batching_stream(rx, &batch_host, &answer);
    let app_file = chunks
        .iter()
        .flat_map(|c| c.files.iter())
        .find(|f| f.file_path == "/meta/app.ts")
        .expect("expected /meta/app.ts in optimized output");
    assert_eq!(app_file.classes[0].class_name.as_deref(), Some("AppV2"));
}

/// Virtual `.d.ts` modules resolved via `BatchingHost` carry `ModuleFormat::Dts` only in
/// `FileIdInterner` (their ID has no `.d.ts` suffix). Clearing resolution caches or creating files
/// must preserve that recorded format so subsequent `update_file_content_core` overlays still parse
/// as `.d.ts` and keep their Angular declarations.
#[test]
fn test_batching_host_virtual_dts_overlay_retains_format_after_cache_clear() {
    use crate::host::{
        HostBatchResults, IdKind, ModuleFormat, ModuleId, WireLoadResult, WireResolveResult,
        WireSlotOutcome,
    };
    use crate::{AnalyzerOptions, FileUpdate};

    let virt_id = "\0virtual:lib";
    let dts_for = |selector: &str| {
        format!(
            "import * as i0 from '@angular/core';\n\
             export declare class VirtDir {{\n\
               static ɵdir: i0.ɵɵDirectiveDeclaration<\
                 VirtDir, '{selector}', never, {{}}, {{}}, never, never, true, never\
               >;\n\
             }}\n"
        )
    };
    let app_for = |attr: &str| {
        format!(
            "import {{ Component }} from '@angular/core';\n\
             import {{ VirtDir }} from 'virtual:lib';\n\
             @Component({{\n\
               selector: 'app-cmp', imports: [VirtDir], template: '<div {attr}></div>'\n\
             }})\n\
             export class AppCmp {{}}\n"
        )
    };
    let app_initial = app_for("virt-v1");
    let dts_initial = dts_for("[virt-v1]");

    let (analyzer, batch_host) = Analyzer::new_core_with_batching_host(AnalyzerOptions {
        entry_points: Some(vec!["/vdts/app.ts".to_string()]),
        optimize: Some(true),
        ..Default::default()
    })
    .unwrap();
    let spawner = crate::compiler::analyzer::get_global_pool().clone();

    let answer = |batch: crate::host::HostRequestBatch| {
        let resolve = batch
            .resolve
            .into_iter()
            .map(|req| {
                (req.specifier == "virtual:lib").then(|| {
                    WireSlotOutcome::Ok(WireResolveResult {
                        id: ModuleId::from(virt_id),
                        id_kind: IdKind::Virtual,
                        format: Some(ModuleFormat::Dts),
                        external: true,
                        code: Some(dts_initial.clone()),
                    })
                })
            })
            .collect();
        let load = batch
            .load
            .into_iter()
            .map(|req| {
                (req.id.as_str() == "/vdts/app.ts").then(|| {
                    WireSlotOutcome::Ok(WireLoadResult {
                        code: app_initial.clone(),
                        format: Some(ModuleFormat::Ts),
                    })
                })
            })
            .collect();
        HostBatchResults {
            resolve,
            load,
            ..Default::default()
        }
    };

    let rx0 = analyzer.analyze_optimized_core(spawner.clone()).unwrap();
    let chunks0 = drive_batching_stream(rx0, &batch_host, &answer);
    let decls0 = chunks0[0].files[0].classes[0]
        .component
        .as_ref()
        .unwrap()
        .resolved_declarations
        .as_ref()
        .unwrap();
    assert!(decls0
        .iter()
        .any(|d| d.name == "VirtDir" && d.selector.as_deref() == Some("[virt-v1]")));

    // Both `clear_resolution_cache_core` and creating a new file invoke `host.clear_cache()`.
    analyzer.clear_resolution_cache_core().unwrap();
    analyzer
        .update_file_content_core(vec![
            FileUpdate {
                file_path: "/vdts/extra.ts".to_string(),
                content: "export const EXTRA = 1;\n".to_string(),
                id_kind: None,
                format: None,
            },
            FileUpdate {
                file_path: virt_id.to_string(),
                content: dts_for("[virt-v2]"),
                id_kind: Some(IdKind::Virtual),
                format: None,
            },
            FileUpdate {
                file_path: "/vdts/app.ts".to_string(),
                content: app_for("virt-v2"),
                id_kind: None,
                format: None,
            },
        ])
        .unwrap();

    let rx1 = analyzer.analyze_optimized_delta_core(spawner).unwrap();
    let chunks1 = drive_batching_stream(rx1, &batch_host, &answer);
    let app_file = chunks1
        .iter()
        .flat_map(|c| c.files.iter())
        .find(|f| f.file_path == "/vdts/app.ts")
        .expect("expected /vdts/app.ts in delta output");
    let decls1 = app_file.classes[0]
        .component
        .as_ref()
        .unwrap()
        .resolved_declarations
        .as_ref()
        .unwrap();
    assert!(
        decls1
            .iter()
            .any(|d| d.name == "VirtDir" && d.selector.as_deref() == Some("[virt-v2]")),
        "expected updated virtual .d.ts declaration VirtDir ([virt-v2]), got: {decls1:?}"
    );
}

#[test]
fn test_dts_component_ng_content_selectors_projected_to_wire() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts", "ext.d.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/ext.d.ts".to_string(),
        r#"
            import * as i0 from '@angular/core';
            export declare class NoSlotComponent {
                static ɵcmp: i0.ɵɵComponentDeclaration<NoSlotComponent, 'no-slot', never, {}, {}, never, never, true, never>;
            }
            export declare class EmptySlotComponent {
                static ɵcmp: i0.ɵɵComponentDeclaration<EmptySlotComponent, 'empty-slot', never, {}, {}, never, [], true, never>;
            }
            export declare class SlotComponent {
                static ɵcmp: i0.ɵɵComponentDeclaration<SlotComponent, 'with-slot', never, {}, {}, never, ['[header]', '*'], true, never>;
            }
            export declare class LegacyComponent {
                static ɵcmp: i0.ɵɵComponentDeclaration<LegacyComponent, 'legacy-comp', never, {}, {}, never>;
            }
            export declare class LegacyModule {
                static ɵmod: i0.ɵɵNgModuleDeclaration<LegacyModule, [typeof LegacyComponent], never, [typeof LegacyComponent]>;
            }
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import { Component } from '@angular/core';
            import { EmptySlotComponent, LegacyModule, NoSlotComponent, SlotComponent } from './ext';

            @Component({
                selector: 'app-root',
                standalone: true,
                imports: [NoSlotComponent, EmptySlotComponent, SlotComponent, LegacyModule],
                template: '<no-slot /><empty-slot /><with-slot /><legacy-comp />',
            })
            export class AppComponent {}
        "#
        .to_string(),
    );

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    let app_meta = analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .expect("app.ts metadata");
    let decls = app_meta.classes[0]
        .component
        .as_ref()
        .and_then(|c| c.resolved_declarations.as_ref())
        .expect("resolved declarations");

    let selectors_of = |name: &str| {
        decls
            .iter()
            .find(|d| d.name == name)
            .unwrap_or_else(|| panic!("missing declaration {name}"))
            .ng_content_selectors
            .clone()
    };

    assert_eq!(selectors_of("NoSlotComponent"), Some(Vec::new()));
    assert_eq!(selectors_of("EmptySlotComponent"), Some(Vec::new()));
    assert_eq!(
        selectors_of("SlotComponent"),
        Some(vec!["[header]".to_string(), "*".to_string()])
    );
    assert_eq!(selectors_of("LegacyComponent"), None);
}

#[cfg(unix)]
#[test]
fn test_clear_resolution_cache_flushes_allowed_sources_cache() {
    let dir = tempfile::TempDir::new().unwrap();
    let ws = dir.path();
    let ws_str = ws.to_string_lossy().into_owned();
    let pkg_dir = ws.join("pkg");
    let dep_dir = ws.join("dep");
    let real_dir = ws.join("real");
    std::fs::create_dir_all(&pkg_dir).unwrap();
    std::fs::create_dir_all(&dep_dir).unwrap();
    std::fs::create_dir_all(&real_dir).unwrap();

    let blocked_target = real_dir.join("blocked.ts");
    let allowed_target = real_dir.join("allowed.ts");
    std::fs::write(&blocked_target, "export class LibDir {}").unwrap();
    std::fs::write(&allowed_target, lib_source("[libNew]")).unwrap();
    std::fs::write(dep_dir.join("lib.d.ts"), lib_dts("[libOld]")).unwrap();

    let dep_link = dep_dir.join("lib.ts");
    std::os::unix::fs::symlink(&blocked_target, &dep_link).unwrap();

    let app_ts = pkg_dir.join("app.ts");
    let app_path = app_ts.to_string_lossy().into_owned();
    std::fs::write(
        &app_ts,
        LIB_CONSUMER_APP.replace("LIB_SPECIFIER", "../dep/lib"),
    )
    .unwrap();
    let tsconfig_path = ws.join("tsconfig.json");
    std::fs::write(&tsconfig_path, r#"{"files": ["pkg/app.ts"]}"#).unwrap();

    let mut virtual_files = angular_core_stub(&ws_str);
    virtual_files.insert(
        format!("{ws_str}/node_modules/@angular/core/index.d.ts"),
        r#"
            export declare const Component: any;
            export declare const Directive: any;
            export type ɵɵDirectiveDeclaration<A, B, C, D, E, F, G, H, I> = any;
        "#
        .to_string(),
    );

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some(tsconfig_path.to_string_lossy().into_owned()),
        allowed_sources: Some(vec![
            app_path.clone(),
            allowed_target.to_string_lossy().into_owned(),
        ]),
        virtual_files: Some(virtual_files),
        optimize: Some(true),
        ..Default::default()
    })
    .unwrap();

    assert_eq!(
        imported_lib_dir_selector(&analyzer, &app_path).as_deref(),
        Some("[libOld]")
    );

    std::fs::remove_file(&dep_link).unwrap();
    std::os::unix::fs::symlink(&allowed_target, &dep_link).unwrap();
    analyzer.clear_resolution_cache_core().unwrap();

    assert_eq!(
        imported_lib_dir_selector(&analyzer, &app_path).as_deref(),
        Some("[libNew]")
    );
}

#[cfg(unix)]
#[test]
fn test_lazy_tsconfig_dts_symlink_and_root_dirs_invalidation() {
    let dir = tempfile::TempDir::new().unwrap();
    let ws = dir.path();
    let ws_str = ws.to_string_lossy().into_owned();
    let real_dir = ws.join("real");
    let gen_dir = ws.join("gen");
    std::fs::create_dir_all(&real_dir).unwrap();
    std::fs::create_dir_all(&gen_dir).unwrap();

    let real_global_v1 = real_dir.join("global_v1.d.ts");
    let real_global_v2 = real_dir.join("global_v2.d.ts");
    std::fs::write(&real_global_v1, "declare const AMBIENT_SEL: 'from-v1';\n").unwrap();
    std::fs::write(&real_global_v2, "declare const AMBIENT_SEL: 'from-v2';\n").unwrap();

    let app_ts = ws.join("app.ts");
    let app_path = app_ts.to_string_lossy().into_owned();
    std::fs::write(
        &app_ts,
        r#"
            import {Component} from '@angular/core';
            import {AmbientClient} from 'virtual-ambient-mod';

            @Component({selector: AMBIENT_SEL, template: ''})
            export class AppCmp {
                constructor(private readonly client: AmbientClient) {}
            }
        "#,
    )
    .unwrap();

    let tsconfig_path = ws.join("tsconfig.json");
    std::fs::write(
        &tsconfig_path,
        r#"{
            "compilerOptions": {"rootDirs": [".", "gen"]},
            "files": ["app.ts", "ambient_global.d.ts", "ambient_mod.d.ts"]
        }"#,
    )
    .unwrap();

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some(tsconfig_path.to_string_lossy().into_owned()),
        virtual_files: Some(angular_core_stub(&ws_str)),
        optimize: Some(true),
        ..Default::default()
    })
    .unwrap();

    let inspect_app = || -> (Option<String>, bool) {
        let meta = analyzer.get_metadata_for_file(app_path.clone()).unwrap();
        let app = meta
            .classes
            .iter()
            .find(|c| c.class_name.as_deref() == Some("AppCmp"))
            .unwrap();
        (
            app.component.as_ref().unwrap().selector.clone(),
            app.constructor_params.as_ref().unwrap()[0].is_value_verified,
        )
    };

    assert_eq!(inspect_app(), (None, false));

    let link_global_dts = ws.join("ambient_global.d.ts");
    std::os::unix::fs::symlink(&real_global_v1, &link_global_dts).unwrap();
    let gen_mod_dts = gen_dir.join("ambient_mod.d.ts");
    std::fs::write(
        &gen_mod_dts,
        "declare module 'virtual-ambient-mod' { export class AmbientClient {} }\n",
    )
    .unwrap();
    analyzer
        .invalidate_files_core(vec![
            FileInvalidation {
                file_path: link_global_dts.to_string_lossy().into_owned(),
                update_type: FileUpdateType::Created,
                id_kind: None,
            },
            FileInvalidation {
                file_path: gen_mod_dts.to_string_lossy().into_owned(),
                update_type: FileUpdateType::Created,
                id_kind: None,
            },
        ])
        .unwrap();
    assert_eq!(inspect_app(), (Some("from-v1".to_string()), true));

    std::fs::remove_file(&link_global_dts).unwrap();
    std::os::unix::fs::symlink(&real_global_v2, &link_global_dts).unwrap();
    analyzer.clear_resolution_cache_core().unwrap();
    assert_eq!(inspect_app(), (Some("from-v2".to_string()), true));

    std::fs::remove_file(&link_global_dts).unwrap();
    std::fs::remove_file(&gen_mod_dts).unwrap();
    analyzer
        .invalidate_files_core(vec![
            FileInvalidation {
                file_path: link_global_dts.to_string_lossy().into_owned(),
                update_type: FileUpdateType::Deleted,
                id_kind: None,
            },
            FileInvalidation {
                file_path: gen_mod_dts.to_string_lossy().into_owned(),
                update_type: FileUpdateType::Deleted,
                id_kind: None,
            },
        ])
        .unwrap();
    assert_eq!(inspect_app(), (None, false));
}

#[test]
fn test_lazy_tsconfig_dts_directory_create_delete_invalidation() {
    let dir = tempfile::TempDir::new().unwrap();
    let ws = dir.path().canonicalize().unwrap();
    let ws_str = ws.to_string_lossy().into_owned();
    let types_dir = ws.join("types.v1");

    let app_ts = ws.join("app.ts");
    let app_path = app_ts.to_string_lossy().into_owned();
    std::fs::write(
        &app_ts,
        r#"
            import {Component} from '@angular/core';
            import {AmbientClient} from 'dir-ambient-mod';

            @Component({selector: DIR_AMBIENT_SEL, template: ''})
            export class AppCmp {
                constructor(private readonly client: AmbientClient) {}
            }
        "#,
    )
    .unwrap();

    let tsconfig_path = ws.join("tsconfig.json");
    std::fs::write(
        &tsconfig_path,
        r#"{
            "files": ["app.ts", "types.v1/ambient_global.d.ts", "types.v1/ambient_mod.d.ts"]
        }"#,
    )
    .unwrap();

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some(tsconfig_path.to_string_lossy().into_owned()),
        virtual_files: Some(angular_core_stub(&ws_str)),
        optimize: Some(true),
        ..Default::default()
    })
    .unwrap();

    let inspect_app = || -> (Option<String>, bool) {
        let meta = analyzer.get_metadata_for_file(app_path.clone()).unwrap();
        let app = meta
            .classes
            .iter()
            .find(|c| c.class_name.as_deref() == Some("AppCmp"))
            .unwrap();
        (
            app.component.as_ref().unwrap().selector.clone(),
            app.constructor_params.as_ref().unwrap()[0].is_value_verified,
        )
    };

    assert_eq!(inspect_app(), (None, false));

    std::fs::create_dir_all(&types_dir).unwrap();
    std::fs::write(
        types_dir.join("ambient_global.d.ts"),
        "declare const DIR_AMBIENT_SEL: 'from-dir';\n",
    )
    .unwrap();
    std::fs::write(
        types_dir.join("ambient_mod.d.ts"),
        "declare module 'dir-ambient-mod' { export class AmbientClient {} }\n",
    )
    .unwrap();
    analyzer
        .invalidate_files_core(vec![FileInvalidation {
            file_path: types_dir.to_string_lossy().into_owned(),
            update_type: FileUpdateType::Created,
            id_kind: None,
        }])
        .unwrap();
    assert_eq!(inspect_app(), (Some("from-dir".to_string()), true));

    std::fs::remove_dir_all(&types_dir).unwrap();
    std::fs::create_dir_all(&types_dir).unwrap();
    std::fs::write(
        types_dir.join("ambient_global.d.ts"),
        "declare const DIR_AMBIENT_SEL: 'from-dir-v2';\n",
    )
    .unwrap();
    analyzer
        .invalidate_files_core(vec![
            FileInvalidation {
                file_path: types_dir.to_string_lossy().into_owned(),
                update_type: FileUpdateType::Deleted,
                id_kind: None,
            },
            FileInvalidation {
                file_path: types_dir.to_string_lossy().into_owned(),
                update_type: FileUpdateType::Created,
                id_kind: None,
            },
        ])
        .unwrap();
    assert_eq!(inspect_app(), (Some("from-dir-v2".to_string()), false));

    std::fs::remove_dir_all(&types_dir).unwrap();
    analyzer
        .invalidate_files_core(vec![FileInvalidation {
            file_path: types_dir.to_string_lossy().into_owned(),
            update_type: FileUpdateType::Deleted,
            id_kind: None,
        }])
        .unwrap();
    assert_eq!(inspect_app(), (None, false));
}

#[cfg(unix)]
#[test]
fn test_lazy_tsconfig_dts_preserve_symlinks_repoint_on_clear_resolution_cache() {
    let dir = tempfile::TempDir::new().unwrap();
    let ws = dir.path();
    let ws_str = ws.to_string_lossy().into_owned();
    let real_dir = ws.join("real");
    std::fs::create_dir_all(&real_dir).unwrap();

    let real_global_v1 = real_dir.join("global_v1.d.ts");
    let real_global_v2 = real_dir.join("global_v2.d.ts");
    std::fs::write(&real_global_v1, "declare const PRESERVED_SEL: 'v1';\n").unwrap();
    std::fs::write(&real_global_v2, "declare const PRESERVED_SEL: 'v2';\n").unwrap();

    let link_global_dts = ws.join("ambient_global.d.ts");
    std::os::unix::fs::symlink(&real_global_v1, &link_global_dts).unwrap();

    let app_ts = ws.join("app.ts");
    let app_path = app_ts.to_string_lossy().into_owned();
    std::fs::write(
        &app_ts,
        r#"
            import {Component} from '@angular/core';

            @Component({selector: PRESERVED_SEL, template: ''})
            export class AppCmp {}
        "#,
    )
    .unwrap();

    let tsconfig_path = ws.join("tsconfig.json");
    std::fs::write(
        &tsconfig_path,
        r#"{
            "compilerOptions": {"preserveSymlinks": true},
            "files": ["app.ts", "ambient_global.d.ts"]
        }"#,
    )
    .unwrap();

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some(tsconfig_path.to_string_lossy().into_owned()),
        virtual_files: Some(angular_core_stub(&ws_str)),
        optimize: Some(true),
        ..Default::default()
    })
    .unwrap();

    let inspect_selector = || -> Option<String> {
        let meta = analyzer.get_metadata_for_file(app_path.clone()).unwrap();
        let app = meta
            .classes
            .iter()
            .find(|c| c.class_name.as_deref() == Some("AppCmp"))
            .unwrap();
        app.component.as_ref().unwrap().selector.clone()
    };

    assert_eq!(inspect_selector().as_deref(), Some("v1"));

    std::fs::remove_file(&link_global_dts).unwrap();
    std::os::unix::fs::symlink(&real_global_v2, &link_global_dts).unwrap();
    analyzer.clear_resolution_cache_core().unwrap();

    assert_eq!(inspect_selector().as_deref(), Some("v2"));
}

#[test]
fn test_updating_tsconfig_paths_flushes_resolver_cache() {
    let mut virtual_files = angular_core_stub("/pkg");
    virtual_files.insert(
        "/pkg/app.ts".to_string(),
        LIB_CONSUMER_APP.replace("LIB_SPECIFIER", "@aliased/lib"),
    );
    virtual_files.insert(
        "/pkg/tsconfig.json".to_string(),
        r#"{
            "compilerOptions": {"paths": {"@aliased/lib": ["./lib_v1.ts"]}},
            "files": ["app.ts", "lib_v1.ts", "lib_v2.ts"]
        }"#
        .to_string(),
    );
    virtual_files.insert("/pkg/lib_v1.ts".to_string(), lib_source("[v1]"));
    virtual_files.insert("/pkg/lib_v2.ts".to_string(), lib_source("[v2]"));

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/pkg/tsconfig.json".to_string()),
        optimize: Some(false),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    assert_eq!(
        imported_lib_dir_selector(&analyzer, "/pkg/app.ts").as_deref(),
        Some("[v1]")
    );

    analyzer
        .update_file_content_core(vec![FileUpdate {
            file_path: "/pkg/tsconfig.json".to_string(),
            content: r#"{
                "compilerOptions": {"paths": {"@aliased/lib": ["./lib_v2.ts"]}},
                "files": ["app.ts", "lib_v1.ts", "lib_v2.ts"]
            }"#
            .to_string(),
            id_kind: None,
            format: None,
        }])
        .unwrap();

    assert_eq!(
        imported_lib_dir_selector(&analyzer, "/pkg/app.ts").as_deref(),
        Some("[v2]")
    );

    analyzer
        .update_file_content_core(vec![FileUpdate {
            file_path: "/pkg/tsconfig.json".to_string(),
            content: r#"{
                "compilerOptions": {"paths": {"@aliased/lib": ["./lib_v1.ts"]}},
                "files": ["app.ts", "lib_v1.ts", "lib_v2.ts"]
            }"#
            .to_string(),
            id_kind: None,
            format: None,
        }])
        .unwrap();

    assert_eq!(
        imported_lib_dir_selector(&analyzer, "/pkg/app.ts").as_deref(),
        Some("[v1]")
    );
}

#[test]
fn test_batching_host_authoritative_module_format_overrides_extension_and_supports_custom_paths() {
    use crate::AnalyzerOptions;
    use crate::host::{
        HostBatchResults, IdKind, ModuleFormat, ModuleId, ModuleRef, WireLoadResult,
        WireResolveResult, WireSlotOutcome,
    };

    let app_ng = "import { NgModule } from '@angular/core';\n\
                  import { CardCmp } from './card';\n\
                  import { JsPathTsDir } from './ts-in-js';\n\
                  import { VirtDtsDir } from 'virtual:ui-dts';\n\
                  @NgModule({\n\
                    declarations: [CardCmp],\n\
                    imports: [JsPathTsDir, VirtDtsDir],\n\
                    exports: [CardCmp],\n\
                  })\n\
                  export class AppModule {}\n";
    let card_ng = "import { Component } from '@angular/core';\n\
                   @Component({\n\
                     selector: 'app-card',\n\
                     standalone: false,\n\
                     template: '<div jsPathTsDir virtDtsDir></div>',\n\
                   })\n\
                   export class CardCmp {}\n";
    let ts_in_js = "import { Directive } from '@angular/core';\n\
                    @Directive({ selector: '[jsPathTsDir]' })\n\
                    export class JsPathTsDir { label: string = 'typed'; }\n";
    let virt_dts = "import * as i0 from '@angular/core';\n\
                    export declare class VirtDtsDir {\n\
                      static ɵdir: i0.ɵɵDirectiveDeclaration<\
                        VirtDtsDir, '[virtDtsDir]', never, {}, {}, never, never, true, never\
                      >;\n\
                    }\n";
    let jsx_in_js = "import { Component } from '@angular/core';\n\
                     export const view = () => <section className=\"ok\">hi</section>;\n\
                     @Component({ selector: 'jsx-cmp', template: '' })\n\
                     export class JsxCmp {}\n";

    let (analyzer, batch_host) = Analyzer::new_core_with_batching_host_and_entry_refs(
        AnalyzerOptions {
            optimize: Some(true),
            ..Default::default()
        },
        Some(vec![
            ModuleRef::Path("/h6/app.ng".to_string()),
            ModuleRef::Path("/h6/jsx_entry.js".to_string()),
            ModuleRef::Explicit {
                id: "\0virtual:dts-entry".to_string(),
                id_kind: IdKind::Virtual,
            },
        ]),
    )
    .unwrap();

    let answer = |batch: crate::host::HostRequestBatch| {
        let resolve = batch
            .resolve
            .into_iter()
            .map(|req| match req.specifier.as_str() {
                "./card" => Some(WireSlotOutcome::Ok(WireResolveResult {
                    id: ModuleId::from("/h6/card.ng"),
                    id_kind: IdKind::Path,
                    format: Some(ModuleFormat::Ts),
                    external: false,
                    code: None,
                })),
                "./ts-in-js" => Some(WireSlotOutcome::Ok(WireResolveResult {
                    id: ModuleId::from("/h6/ts_in_js.js"),
                    id_kind: IdKind::Path,
                    format: Some(ModuleFormat::Ts),
                    external: false,
                    code: None,
                })),
                "virtual:ui-dts" => Some(WireSlotOutcome::Ok(WireResolveResult {
                    id: ModuleId::from("\0virtual:ui-dts"),
                    id_kind: IdKind::Virtual,
                    format: Some(ModuleFormat::Dts),
                    external: true,
                    code: Some(virt_dts.to_string()),
                })),
                _ => None,
            })
            .collect();
        let load = batch
            .load
            .into_iter()
            .map(|req| match req.id.as_str() {
                "/h6/app.ng" => Some(WireSlotOutcome::Ok(WireLoadResult {
                    code: app_ng.to_string(),
                    format: Some(ModuleFormat::Ts),
                })),
                "/h6/card.ng" => Some(WireSlotOutcome::Ok(WireLoadResult {
                    code: card_ng.to_string(),
                    format: None,
                })),
                "/h6/ts_in_js.js" => Some(WireSlotOutcome::Ok(WireLoadResult {
                    code: ts_in_js.to_string(),
                    format: None,
                })),
                "/h6/jsx_entry.js" => Some(WireSlotOutcome::Ok(WireLoadResult {
                    code: jsx_in_js.to_string(),
                    format: Some(ModuleFormat::Jsx),
                })),
                "\0virtual:dts-entry" => Some(WireSlotOutcome::Ok(WireLoadResult {
                    code: "export declare const AMBIENT: number;\n".to_string(),
                    format: Some(ModuleFormat::Dts),
                })),
                _ => None,
            })
            .collect();
        HostBatchResults {
            resolve,
            load,
            ..Default::default()
        }
    };

    let spawner = crate::compiler::analyzer::get_global_pool().clone();
    let rx = analyzer.analyze_optimized_core(spawner).unwrap();
    let chunks = drive_batching_stream(rx, &batch_host, &answer);

    // Virtual `.d.ts` entry point must not be emitted in any compilation chunk.
    let all_paths: Vec<&str> = chunks
        .iter()
        .flat_map(|c| c.files.iter().map(|f| f.file_path.as_str()))
        .collect();
    assert!(!all_paths.contains(&"\0virtual:dts-entry"), "{all_paths:?}");
    assert!(all_paths.contains(&"/h6/app.ng"), "{all_paths:?}");
    assert!(all_paths.contains(&"/h6/card.ng"), "{all_paths:?}");
    assert!(all_paths.contains(&"/h6/ts_in_js.js"), "{all_paths:?}");
    assert!(all_paths.contains(&"/h6/jsx_entry.js"), "{all_paths:?}");

    // `AppModule` (`/h6/app.ng`) and non-standalone `CardCmp` (`/h6/card.ng`) must be grouped into
    // the same NgModule chunk because `/h6/card.ng` has authoritative `ModuleFormat::Ts`.
    let ng_chunk = chunks
        .iter()
        .find(|c| c.files.iter().any(|f| f.file_path == "/h6/app.ng"))
        .expect("expected chunk containing /h6/app.ng");
    assert!(
        ng_chunk.files.iter().any(|f| f.file_path == "/h6/card.ng"),
        "expected /h6/card.ng to be grouped with /h6/app.ng, got: {:?}",
        ng_chunk
            .files
            .iter()
            .map(|f| &f.file_path)
            .collect::<Vec<_>>()
    );

    let card_res = ng_chunk
        .files
        .iter()
        .find(|f| f.file_path == "/h6/card.ng")
        .unwrap();
    assert_eq!(card_res.format, Some(ModuleFormat::Ts));
    let card_cmp = card_res.classes[0].component.as_ref().unwrap();
    assert_eq!(
        card_cmp
            .declaring_ng_module
            .as_ref()
            .map(|m| m.file_path.as_str()),
        Some("/h6/app.ng")
    );
    let card_decls: Vec<&str> = card_cmp
        .resolved_declarations
        .as_ref()
        .unwrap()
        .iter()
        .map(|d| d.name.as_str())
        .collect();
    assert!(card_decls.contains(&"JsPathTsDir"), "{card_decls:?}");
    assert!(card_decls.contains(&"VirtDtsDir"), "{card_decls:?}");

    let jsx_res = chunks
        .iter()
        .flat_map(|c| c.files.iter())
        .find(|f| f.file_path == "/h6/jsx_entry.js")
        .unwrap();
    assert_eq!(jsx_res.format, Some(ModuleFormat::Jsx));
    assert_eq!(jsx_res.classes.len(), 1);
    assert_eq!(jsx_res.classes[0].class_name.as_deref(), Some("JsxCmp"));
    assert_eq!(
        jsx_res.classes[0]
            .component
            .as_ref()
            .and_then(|c| c.selector.as_deref()),
        Some("jsx-cmp")
    );
}

#[test]
fn test_batching_host_resources_virtual_ids_missing_recovery_and_async_read() {
    use crate::host::{
        HostBatchResults, IdKind, LoadKind, ModuleFormat, ModuleId, ModuleRef, ResourceKind,
        WireLoadResult, WireResolveResult, WireResourceResolveResult, WireSlotOutcome,
    };
    use crate::{AnalyzerOptions, FileInvalidation, FileUpdate, FileUpdateType};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;

    let app_ts = "import { Component } from '@angular/core';\n\
                  @Component({\n\
                    selector: 'h7-app',\n\
                    templateUrl: 'virtual:tpl',\n\
                    styleUrls: ['./missing.css', 'virtual:inline.css'],\n\
                  })\n\
                  export class H7App {}\n";

    let tpl_id = "\0virtual:TPL";
    let inline_css_id = "\0virtual:InlineCss";
    let missing_css_id = "/h7/missing.css";
    let link_css_id = "\0virtual:LinkedCss";

    let style_created = Arc::new(AtomicBool::new(false));
    let tpl_content = Arc::new(Mutex::new("<p>v1</p>".to_string()));
    let link_css_content = Arc::new(Mutex::new(".link { color: red; }".to_string()));
    let load_calls: Arc<Mutex<Vec<(String, LoadKind, bool)>>> = Arc::new(Mutex::new(Vec::new()));

    let (analyzer, batch_host) = Analyzer::new_core_with_batching_host_and_entry_refs(
        AnalyzerOptions {
            optimize: Some(true),
            ..Default::default()
        },
        Some(vec![ModuleRef::Path("/h7/app.ts".to_string())]),
    )
    .unwrap();
    let spawner = crate::compiler::analyzer::get_global_pool().clone();

    let answer = {
        let style_created = Arc::clone(&style_created);
        let tpl_content = Arc::clone(&tpl_content);
        let link_css_content = Arc::clone(&link_css_content);
        let load_calls = Arc::clone(&load_calls);
        move |batch: crate::host::HostRequestBatch| {
            // Resolve `@angular/core` so `./missing.css` is the only unresolved dependency.
            let resolve = batch
                .resolve
                .into_iter()
                .map(|req| {
                    (req.specifier == "@angular/core").then(|| {
                        WireSlotOutcome::Ok(WireResolveResult {
                            id: ModuleId::from("/node_modules/@angular/core/index.d.ts"),
                            id_kind: IdKind::Path,
                            format: Some(ModuleFormat::Dts),
                            external: true,
                            code: Some("export declare const Component: any;\n".to_string()),
                        })
                    })
                })
                .collect();
            let resolve_resource = batch
                .resolve_resource
                .into_iter()
                .map(|req| match (req.url.as_str(), req.kind) {
                    ("virtual:tpl", ResourceKind::Template) => {
                        Some(WireSlotOutcome::Ok(WireResourceResolveResult {
                            id: ModuleId::from(tpl_id),
                            id_kind: IdKind::Virtual,
                            code: None,
                        }))
                    }
                    ("virtual:inline.css", ResourceKind::Style) => {
                        Some(WireSlotOutcome::Ok(WireResourceResolveResult {
                            id: ModuleId::from(inline_css_id),
                            id_kind: IdKind::Virtual,
                            code: Some(".inline { display: block; }".to_string()),
                        }))
                    }
                    ("./missing.css", ResourceKind::Style) => style_created
                        .load(Ordering::SeqCst)
                        .then(|| {
                            WireSlotOutcome::Ok(WireResourceResolveResult {
                                id: ModuleId::from(missing_css_id),
                                id_kind: IdKind::Path,
                                code: None,
                            })
                        }),
                    ("./linked.css", ResourceKind::Style) => {
                        Some(WireSlotOutcome::Ok(WireResourceResolveResult {
                            id: ModuleId::from(link_css_id),
                            id_kind: IdKind::Virtual,
                            code: None,
                        }))
                    }
                    _ => None,
                })
                .collect();
            let load = batch
                .load
                .into_iter()
                .map(|req| {
                    load_calls
                        .lock()
                        .unwrap()
                        .push((req.id.to_string(), req.kind, req.external));
                    match req.id.as_str() {
                        "/h7/app.ts" => Some(WireSlotOutcome::Ok(WireLoadResult {
                            code: app_ts.to_string(),
                            format: Some(ModuleFormat::Ts),
                        })),
                        id if id == tpl_id => Some(WireSlotOutcome::Ok(WireLoadResult {
                            code: tpl_content.lock().unwrap().clone(),
                            format: None,
                        })),
                        id if id == missing_css_id => Some(WireSlotOutcome::Ok(WireLoadResult {
                            code: ".created { color: green; }".to_string(),
                            format: None,
                        })),
                        id if id == link_css_id => Some(WireSlotOutcome::Ok(WireLoadResult {
                            code: link_css_content.lock().unwrap().clone(),
                            format: None,
                        })),
                        _ => None,
                    }
                })
                .collect();
            HostBatchResults {
                resolve,
                resolve_resource,
                load,
                ..Default::default()
            }
        }
    };

    // 1. Initial compile: `virtual:tpl` loads via `resolve_resource` + `load`, `virtual:inline.css`
    //    uses inline `code` without calling `load`, and `./missing.css` is missing.
    let rx1 = analyzer.analyze_optimized_core(spawner.clone()).unwrap();
    let chunks1 = drive_batching_stream(rx1, &batch_host, &answer);
    let file1 = &chunks1[0].files[0];
    let cmp1 = file1.classes[0].component.as_ref().unwrap();
    let tpl1 = cmp1.template_url.as_ref().unwrap();
    assert_eq!(tpl1.resolved_path, tpl_id);
    assert_eq!(tpl1.id_kind, Some(IdKind::Virtual));
    assert_eq!(cmp1.template.as_deref(), Some("<p>v1</p>"));

    let styles1 = cmp1.style_urls.as_ref().unwrap();
    assert_eq!(styles1.len(), 2);
    assert!(
        styles1[0].resolved_path.is_empty(),
        "unresolved resource must have empty resolved_path, got: {:?}",
        styles1[0]
    );
    assert_eq!(styles1[0].id_kind, None);
    assert!(
        file1.diagnostics.iter().any(|d| d.code == 2008),
        "missing styleUrl must emit NG2008, got: {:?}",
        file1.diagnostics
    );
    assert_eq!(styles1[1].resolved_path, inline_css_id);
    assert_eq!(styles1[1].id_kind, Some(IdKind::Virtual));
    assert_eq!(
        cmp1.styles_from_urls.as_deref(),
        Some(&[".inline { display: block; }".to_string()][..])
    );
    assert!(
        !load_calls
            .lock()
            .unwrap()
            .iter()
            .any(|(id, _, _)| id == inline_css_id),
        "inline resource code must skip load()"
    );
    assert!(
        load_calls
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, kind, _)| *kind != LoadKind::Module)
            .all(|(_, _, external)| !external),
        "resource loads must pass external: false"
    );

    // Reverse lookup distinguishes case on virtual resource IDs and supports `ModuleRef::Explicit`.
    assert!(analyzer
        .get_ts_file_for_template_ref_core(ModuleRef::Explicit {
            id: "\0virtual:tpl".to_string(),
            id_kind: IdKind::Virtual,
        })
        .is_none());
    let usages = analyzer
        .get_ts_file_for_template_ref_core(ModuleRef::Explicit {
            id: tpl_id.to_string(),
            id_kind: IdKind::Virtual,
        })
        .expect("exact virtual resource reverse lookup");
    assert_eq!(usages.len(), 1);
    assert_eq!(usages[0].ts_file_path, "/h7/app.ts");

    // 2. Creating `./missing.css` invalidates `/h7/app.ts` via `UNRESOLVED_IMPORTS_FILE_ID`.
    style_created.store(true, Ordering::SeqCst);
    let invalidated = analyzer
        .invalidate_files_core(vec![FileInvalidation {
            file_path: missing_css_id.to_string(),
            update_type: FileUpdateType::Created,
            id_kind: None,
        }])
        .unwrap();
    assert!(
        invalidated.contains(&"/h7/app.ts".to_string()),
        "creating missing resource must invalidate owner, got: {invalidated:?}"
    );
    let rx2 = analyzer.analyze_optimized_delta_core(spawner.clone()).unwrap();
    let chunks2 = drive_batching_stream(rx2, &batch_host, &answer);
    let file2 = &chunks2[0].files[0];
    assert!(
        file2.diagnostics.is_empty(),
        "expected NG2008 to clear after resource creation, got: {:?}",
        file2.diagnostics
    );
    let cmp2 = file2.classes[0].component.as_ref().unwrap();
    let styles2 = cmp2.style_urls.as_ref().unwrap();
    assert_eq!(styles2[0].resolved_path, missing_css_id);
    assert_eq!(styles2[0].id_kind, Some(IdKind::Path));
    assert_eq!(
        cmp2.styles_from_urls.as_deref(),
        Some(
            &[
                ".created { color: green; }".to_string(),
                ".inline { display: block; }".to_string(),
            ][..]
        )
    );

    // Once all resources are resolved, creating an unrelated file no longer invalidates `/h7/app.ts`.
    let unrelated_inv = analyzer
        .invalidate_files_core(vec![FileInvalidation {
            file_path: "/h7/unrelated.css".to_string(),
            update_type: FileUpdateType::Created,
            id_kind: None,
        }])
        .unwrap();
    assert!(
        !unrelated_inv.contains(&"/h7/app.ts".to_string()),
        "unrelated Created must not invalidate resolved owner, got: {unrelated_inv:?}"
    );

    // 3. Updating a virtual template via overlay (even with `id_kind: None`) auto-detects virtual
    //    resource ownership, invalidates `/h7/app.ts`, and re-analyzes with the overlay text.
    let tpl_inv = analyzer
        .update_file_content_core(vec![FileUpdate {
            file_path: tpl_id.to_string(),
            content: "<p>v2-overlay</p>".to_string(),
            id_kind: None,
            format: None,
        }])
        .unwrap();
    assert!(
        tpl_inv.contains(&"/h7/app.ts".to_string()),
        "virtual resource overlay update must invalidate owner, got: {tpl_inv:?}"
    );
    let rx3 = analyzer.analyze_optimized_delta_core(spawner.clone()).unwrap();
    let chunks3 = drive_batching_stream(rx3, &batch_host, &answer);
    let cmp3 = chunks3[0].files[0].classes[0].component.as_ref().unwrap();
    assert_eq!(cmp3.template.as_deref(), Some("<p>v2-overlay</p>"));

    // 4. Async `request_resource_core` works on `BatchingHost` AND restarts if a concurrent
    //    mutation arrives while parked on `load`.
    let mut res_rx = analyzer
        .request_resource_core(
            "/h7/app.ts".to_string(),
            "./linked.css".to_string(),
            spawner,
        )
        .unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        if let Some(batch) = batch_host.take_pending_batch() {
            if batch.load.iter().any(|r| r.id.as_str() == link_css_id) {
                break;
            }
            let results = answer(batch.clone());
            batch_host.provide_results(batch.id, results).unwrap();
            continue;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "timed out waiting for request_resource_core to park on load"
        );
        std::thread::sleep(std::time::Duration::from_micros(200));
    }

    *link_css_content.lock().unwrap() = ".link { color: blue; }".to_string();
    analyzer
        .update_file_content_core(vec![FileUpdate {
            file_path: link_css_id.to_string(),
            content: ".link { color: purple; }".to_string(),
            id_kind: Some(IdKind::Virtual),
            format: None,
        }])
        .unwrap();

    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let resolved_link = loop {
        if let Some(res) = res_rx.try_recv().unwrap() {
            break res.unwrap().expect("expected resolved linked stylesheet");
        }
        if let Some(batch) = batch_host.take_pending_batch() {
            let results = answer(batch.clone());
            batch_host.provide_results(batch.id, results).unwrap();
            continue;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "timed out waiting for restarted request_resource_core"
        );
        std::thread::sleep(std::time::Duration::from_micros(200));
    };
    assert_eq!(resolved_link.resolved_path, link_css_id);
    assert_eq!(resolved_link.id_kind, Some(IdKind::Virtual));
    assert_eq!(
        resolved_link.content.as_deref(),
        Some(".link { color: purple; }")
    );
}

#[test]
fn test_batching_host_linked_virtual_stylesheet_overlay_without_id_kind() {
    use crate::host::{
        HostBatchResults, IdKind, ModuleFormat, ModuleId, ModuleRef, WireLoadResult,
        WireResourceResolveResult, WireSlotOutcome,
    };
    use std::sync::atomic::{AtomicUsize, Ordering};

    // Path normalization would rewrite this ID, so its overlay only applies if the ID is kept
    // verbatim.
    let link_css_id = "\0virtual:/h7/./linked.css";
    let app_source = "import { Missing } from './missing';\nexport const REF = Missing;\n";

    let (analyzer, batch_host) = Analyzer::new_core_with_batching_host_and_entry_refs(
        AnalyzerOptions {
            optimize: Some(true),
            ..Default::default()
        },
        Some(vec![ModuleRef::Path("/h7/app.ts".to_string())]),
    )
    .unwrap();
    let spawner = crate::compiler::analyzer::get_global_pool().clone();

    let resource_loads = Arc::new(AtomicUsize::new(0));
    let resource_loads_ref = Arc::clone(&resource_loads);
    let answer = move |batch: crate::host::HostRequestBatch| {
        let resolve = batch.resolve.into_iter().map(|_| None).collect();
        let resolve_resource = batch
            .resolve_resource
            .into_iter()
            .map(|req| {
                (req.url == "./linked.css").then(|| {
                    WireSlotOutcome::Ok(WireResourceResolveResult {
                        id: ModuleId::from(link_css_id),
                        id_kind: IdKind::Virtual,
                        code: None,
                    })
                })
            })
            .collect();
        let load = batch
            .load
            .into_iter()
            .map(|req| match req.id.as_str() {
                "/h7/app.ts" => Some(WireSlotOutcome::Ok(WireLoadResult {
                    code: app_source.to_string(),
                    format: Some(ModuleFormat::Ts),
                })),
                id if id == link_css_id => {
                    resource_loads_ref.fetch_add(1, Ordering::SeqCst);
                    Some(WireSlotOutcome::Ok(WireLoadResult {
                        code: ".link { color: red; }".to_string(),
                        format: None,
                    }))
                }
                _ => None,
            })
            .collect();
        HostBatchResults {
            resolve,
            resolve_resource,
            load,
            ..Default::default()
        }
    };

    // Analyze `/h7/app.ts` first so it records an unresolved import (`./missing`); a spurious
    // `files_created` invalidation would therefore evict `/h7/app.ts`.
    let rx = analyzer.analyze_optimized_core(spawner.clone()).unwrap();
    let chunks = drive_batching_stream(rx, &batch_host, &answer);
    assert_eq!(chunks.len(), 1);

    // Reads `./linked.css` the way a `<link rel="stylesheet">` in `/h7/app.ts`'s template does.
    let read_linked = || {
        let mut rx = analyzer
            .request_resource_core(
                "/h7/app.ts".to_string(),
                "./linked.css".to_string(),
                spawner.clone(),
            )
            .unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            if let Some(res) = rx.try_recv().unwrap() {
                break res.unwrap().expect("expected resolved linked stylesheet");
            }
            if let Some(batch) = batch_host.take_pending_batch() {
                let results = answer(batch.clone());
                batch_host.provide_results(batch.id, results).unwrap();
                continue;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "timed out waiting for request_resource_core"
            );
            std::thread::sleep(std::time::Duration::from_micros(200));
        }
    };

    // 1. The first read is answered by the host and tells the engine the ID is a virtual resource.
    let first = read_linked();
    assert_eq!(first.resolved_path, link_css_id);
    assert_eq!(first.id_kind, Some(IdKind::Virtual));
    assert_eq!(first.content.as_deref(), Some(".link { color: red; }"));
    assert_eq!(resource_loads.load(Ordering::SeqCst), 1);

    // 2. An overlay that omits `id_kind` is recognized as that resource: only the verbatim ID is
    //    reported (and `/h7/app.ts` is not evicted), proving it was neither normalized as a path
    //    nor treated as a newly created file.
    let invalidated = analyzer
        .update_file_content_core(vec![FileUpdate {
            file_path: link_css_id.to_string(),
            content: ".link { color: teal; }".to_string(),
            id_kind: None,
            format: None,
        }])
        .unwrap();
    assert_eq!(invalidated, vec![link_css_id.to_string()]);

    // 3. The next read is served directly from the overlay without another `host.load`.
    let second = read_linked();
    assert_eq!(second.resolved_path, link_css_id);
    assert_eq!(second.content.as_deref(), Some(".link { color: teal; }"));
    assert_eq!(resource_loads.load(Ordering::SeqCst), 1);
}

#[test]
fn test_batching_host_deleted_unowned_virtual_resource_recreation_recovers_style_url() {
    use crate::host::{
        HostBatchResults, IdKind, ModuleFormat, ModuleId, ModuleRef, WireLoadResult,
        WireResolveResult, WireResourceResolveResult, WireSlotOutcome,
    };
    use std::sync::atomic::{AtomicBool, Ordering};

    let shared_css_id = "\0virtual:shared.css";
    let app_source = "\
import { Component } from '@angular/core';
@Component({
  selector: 'h7-shared',
  template: '<p>ok</p>',
  styleUrls: ['virtual:shared.css'],
})
export class H7Shared {}
";
    let core_dts = "export declare function Component(meta?: any): ClassDecorator;\n";

    let (analyzer, batch_host) = Analyzer::new_core_with_batching_host_and_entry_refs(
        AnalyzerOptions {
            optimize: Some(true),
            ..Default::default()
        },
        Some(vec![ModuleRef::Path("/h7/app.ts".to_string())]),
    )
    .unwrap();
    let spawner = crate::compiler::analyzer::get_global_pool().clone();

    let shared_exists = Arc::new(AtomicBool::new(true));
    let shared_exists_ref = Arc::clone(&shared_exists);
    let answer = move |batch: crate::host::HostRequestBatch| {
        let resolve = batch
            .resolve
            .into_iter()
            .map(|req| {
                (req.specifier == "@angular/core").then(|| {
                    WireSlotOutcome::Ok(WireResolveResult {
                        id: ModuleId::from("/node_modules/@angular/core/index.d.ts"),
                        id_kind: IdKind::Path,
                        format: Some(ModuleFormat::Dts),
                        external: true,
                        code: None,
                    })
                })
            })
            .collect();
        let resolve_resource = batch
            .resolve_resource
            .into_iter()
            .map(|req| {
                (req.url == "virtual:shared.css" && shared_exists_ref.load(Ordering::SeqCst))
                    .then(|| {
                        WireSlotOutcome::Ok(WireResourceResolveResult {
                            id: ModuleId::from(shared_css_id),
                            id_kind: IdKind::Virtual,
                            code: None,
                        })
                    })
            })
            .collect();
        let load = batch
            .load
            .into_iter()
            .map(|req| match req.id.as_str() {
                "/h7/app.ts" => Some(WireSlotOutcome::Ok(WireLoadResult {
                    code: app_source.to_string(),
                    format: Some(ModuleFormat::Ts),
                })),
                "/node_modules/@angular/core/index.d.ts" => {
                    Some(WireSlotOutcome::Ok(WireLoadResult {
                        code: core_dts.to_string(),
                        format: Some(ModuleFormat::Dts),
                    }))
                }
                id if id == shared_css_id && shared_exists_ref.load(Ordering::SeqCst) => {
                    Some(WireSlotOutcome::Ok(WireLoadResult {
                        code: ".shared { color: red; }".to_string(),
                        format: None,
                    }))
                }
                _ => None,
            })
            .collect();
        HostBatchResults {
            resolve,
            resolve_resource,
            load,
            ..Default::default()
        }
    };

    // 1. A template `<link>` reads `virtual:shared.css`, remembering it as an unowned resource.
    {
        let mut rx = analyzer
            .request_resource_core(
                "/h7/app.ts".to_string(),
                "virtual:shared.css".to_string(),
                spawner.clone(),
            )
            .unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let first = loop {
            if let Some(res) = rx.try_recv().unwrap() {
                break res.unwrap().expect("expected initial linked stylesheet");
            }
            if let Some(batch) = batch_host.take_pending_batch() {
                let results = answer(batch.clone());
                batch_host.provide_results(batch.id, results).unwrap();
                continue;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "timed out waiting for initial request_resource_core"
            );
            std::thread::sleep(std::time::Duration::from_micros(200));
        };
        assert_eq!(first.resolved_path, shared_css_id);
        assert_eq!(first.id_kind, Some(IdKind::Virtual));
    }

    // 2. Delete the virtual resource, then compile while missing -> NG2008.
    shared_exists.store(false, Ordering::SeqCst);
    analyzer
        .invalidate_files_core(vec![FileInvalidation {
            file_path: shared_css_id.to_string(),
            update_type: FileUpdateType::Deleted,
            id_kind: None,
        }])
        .unwrap();

    let rx1 = analyzer.analyze_optimized_core(spawner.clone()).unwrap();
    let chunks1 = drive_batching_stream(rx1, &batch_host, &answer);
    assert_eq!(chunks1.len(), 1);
    let app1 = &chunks1[0].files[0];
    assert!(
        app1.diagnostics
            .iter()
            .any(|d| d.code == crate::types::ErrorCode::COMPONENT_RESOURCE_NOT_FOUND.code()),
        "expected NG2008 while deleted virtual resource is missing, got: {:?}",
        app1.diagnostics
    );

    // 3. Recreate via `update_file_content` with `id_kind: Virtual`: forgetting on delete ensures
    //    this counts as a creation (`files_created = true`), evicting the unresolved dependency.
    shared_exists.store(true, Ordering::SeqCst);
    let invalidated = analyzer
        .update_file_content_core(vec![FileUpdate {
            file_path: shared_css_id.to_string(),
            content: ".shared { color: green; }".to_string(),
            id_kind: Some(IdKind::Virtual),
            format: None,
        }])
        .unwrap();
    assert!(
        invalidated.iter().any(|p| p == "/h7/app.ts"),
        "expected recreating deleted virtual resource to evict /h7/app.ts, got: {invalidated:?}"
    );

    let rx2 = analyzer
        .analyze_optimized_delta_core(spawner.clone())
        .unwrap();
    let chunks2 = drive_batching_stream(rx2, &batch_host, &answer);
    let app2 = chunks2
        .iter()
        .flat_map(|c| &c.files)
        .find(|f| f.file_path == "/h7/app.ts")
        .expect("expected /h7/app.ts to re-analyze in delta");
    assert!(
        app2.diagnostics.is_empty(),
        "expected NG2008 to clear after recreating deleted virtual resource, got: {:?}",
        app2.diagnostics
    );
    let styles = app2.classes[0]
        .component
        .as_ref()
        .unwrap()
        .styles_from_urls
        .as_ref()
        .unwrap();
    assert_eq!(styles, &[".shared { color: green; }".to_string()]);
}

#[test]
fn test_node_modules_source_resolves_tsconfig_paths_ngmodule_scope() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/workspace/tsconfig.json".to_string(),
        r#"{
            "compilerOptions": {
                "baseUrl": ".",
                "paths": {
                    "@angular/core": ["libs/angular/core/index"],
                    "@angular/common": ["libs/angular/common/index"]
                }
            },
            "files": [
                "third_party/node_modules/ngx_toastr/src/toast.component.ts",
                "third_party/node_modules/ngx_toastr/src/toastr.module.ts"
            ]
        }"#
        .to_string(),
    );
    virtual_files.insert(
        "/workspace/libs/angular/core/index.d.ts".to_string(),
        r#"
            export declare enum ChangeDetectionStrategy {
                OnPush = 0,
                Default = 1,
                Eager = 1,
            }
            export declare class NgZone {}
            export declare function Component(metadata: any): ClassDecorator;
            export declare function NgModule(metadata: any): ClassDecorator;
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/workspace/libs/angular/common/index.d.ts".to_string(),
        r#"
            import * as i0 from '@angular/core';
            export declare class NgIf {
                static ɵdir: i0.ɵɵDirectiveDeclaration<NgIf, '[ngIf]', never, {'ngIf': {'alias': 'ngIf'; 'required': false}}, {}, never, never, true, never>;
            }
            export declare class CommonModule {
                static ɵmod: i0.ɵɵNgModuleDeclaration<CommonModule, never, [typeof NgIf], [typeof NgIf]>;
            }
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/workspace/third_party/node_modules/ngx_toastr/src/toast.component.ts".to_string(),
        r#"
            import { ChangeDetectionStrategy, Component, NgZone } from '@angular/core';

            @Component({
                selector: '[toast-component]',
                changeDetection: ChangeDetectionStrategy.Eager,
                standalone: false,
                template: '<div *ngIf="ok"></div>',
            })
            export class Toast {
                ok = true;
                constructor(private ngZone: NgZone) {}
            }
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/workspace/third_party/node_modules/ngx_toastr/src/toastr.module.ts".to_string(),
        r#"
            import { CommonModule } from '@angular/common';
            import { NgModule } from '@angular/core';
            import { Toast } from './toast.component';

            @NgModule({
                imports: [CommonModule],
                declarations: [Toast],
                exports: [Toast],
            })
            export class ToastrModule {}
        "#
        .to_string(),
    );

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/workspace/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    let toast_meta = analyzer
        .get_metadata_for_file(
            "/workspace/third_party/node_modules/ngx_toastr/src/toast.component.ts".to_string(),
        )
        .expect("toast.component.ts metadata");

    assert!(
        toast_meta.diagnostics.is_empty(),
        "expected no diagnostics (e.g. NG1010 for ChangeDetectionStrategy.Eager), got: {:?}",
        toast_meta.diagnostics
    );

    let toast_class = &toast_meta.classes[0];
    let comp = toast_class
        .component
        .as_ref()
        .expect("expected Component metadata");
    assert_eq!(comp.change_detection_value, Some(1));

    let decls = comp
        .resolved_declarations
        .as_ref()
        .expect("expected resolved NgModule scope declarations for Toast");
    assert!(
        decls.iter().any(|d| d.name == "NgIf"),
        "expected NgIf from paths-mapped CommonModule in Toast's scope, got: {decls:?}"
    );

    let params = toast_class
        .constructor_params
        .as_ref()
        .expect("expected constructor params");
    assert_eq!(params.len(), 1);
    assert_eq!(params[0].type_name.as_deref(), Some("NgZone"));
    assert!(
        params[0].is_value_verified,
        "expected NgZone from paths-mapped @angular/core to be value-verified"
    );
}

#[test]
fn test_same_named_local_components_across_block_scopes() {
    let source = r#"
        import {Component} from '@angular/core';

        function testOne() {
            @Component({selector: 'child-one', template: ''})
            class Child {}

            @Component({template: '<child-one />', imports: [Child]})
            class Host {}
            return Host;
        }

        function testTwo() {
            @Component({selector: 'child-two', template: ''})
            class Child {}

            @Component({template: '<child-two />', imports: [Child]})
            class Host {}
            return Host;
        }

        function testThree() {
            @Component({selector: 'child-three', template: ''})
            class Child {}

            @Component({template: '<child-three />', imports: [Child]})
            class Host {}
            return Host;
        }
    "#;

    for optimize in [true, false] {
        let mut virtual_files = HashMap::new();
        virtual_files.insert(
            "/project/tsconfig.json".to_string(),
            r#"{"files": ["app.ts"]}"#.to_string(),
        );
        virtual_files.insert("/project/app.ts".to_string(), source.to_string());

        let analyzer = Analyzer::new(AnalyzerOptions {
            tsconfig_path: Some("/project/tsconfig.json".to_string()),
            optimize: Some(optimize),
            virtual_files: Some(virtual_files),
            ..Default::default()
        })
        .unwrap();

        let result = analyzer
            .get_metadata_for_file("/project/app.ts".to_string())
            .expect("expected analysis result");
        assert!(
            result.diagnostics.is_empty(),
            "optimize={optimize}: unexpected diagnostics: {:?}",
            result.diagnostics
        );

        let mut hosts: Vec<_> = result
            .classes
            .iter()
            .filter(|c| c.class_name.as_deref() == Some("Host"))
            .collect();
        hosts.sort_by_key(|c| c.span.start);
        assert_eq!(hosts.len(), 3, "optimize={optimize}: expected 3 Host classes");

        let selectors: Vec<Vec<Option<String>>> = hosts
            .iter()
            .map(|h| {
                h.component
                    .as_ref()
                    .unwrap()
                    .resolved_declarations
                    .as_deref()
                    .unwrap_or(&[])
                    .iter()
                    .map(|d| d.selector.clone())
                    .collect()
            })
            .collect();
        assert_eq!(
            selectors,
            vec![
                vec![Some("child-one".to_string())],
                vec![Some("child-two".to_string())],
                vec![Some("child-three".to_string())],
            ],
            "optimize={optimize}: each Host should resolve its own block's Child selector"
        );
    }
}

#[test]
fn test_local_class_shadowing_outer_exported_component() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts", "consumer.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component} from '@angular/core';

            @Component({selector: 'outer-child', template: ''})
            export class Child {}

            @Component({selector: 'outer-host', template: '<outer-child />', imports: [Child]})
            export class OuterHost {}

            function scoped() {
                @Component({selector: 'inner-child', template: ''})
                class Child {}

                @Component({template: '<inner-child />', imports: [Child]})
                class InnerHost {}
                return InnerHost;
            }
        "#
        .to_string(),
    );
    virtual_files.insert(
        "/project/consumer.ts".to_string(),
        r#"
            import {Component} from '@angular/core';
            import {Child} from './app';

            @Component({selector: 'ext-host', template: '<outer-child />', imports: [Child]})
            export class ExternalHost {}
        "#
        .to_string(),
    );

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    let app = analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .unwrap();
    assert!(app.diagnostics.is_empty(), "{:?}", app.diagnostics);

    let mut children: Vec<_> = app
        .classes
        .iter()
        .filter(|c| c.class_name.as_deref() == Some("Child"))
        .collect();
    children.sort_by_key(|c| c.span.start);
    assert_eq!(children.len(), 2);
    assert!(children[0].is_exported);
    assert!(!children[1].is_exported);
    assert!(
        children[1]
            .r#ref
            .as_ref()
            .and_then(|r| r.typecheck_import.as_ref())
            .is_none(),
        "shadowed inner class must not get a typecheck_import pointing to the outer export"
    );

    let outer_host = app
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("OuterHost"))
        .unwrap();
    let outer_decl = &outer_host.component.as_ref().unwrap().resolved_declarations.as_ref().unwrap()[0];
    assert_eq!(outer_decl.selector.as_deref(), Some("outer-child"));

    let inner_host = app
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("InnerHost"))
        .unwrap();
    let inner_decl = &inner_host.component.as_ref().unwrap().resolved_declarations.as_ref().unwrap()[0];
    assert_eq!(inner_decl.selector.as_deref(), Some("inner-child"));
    assert!(!inner_decl.is_exported);

    let consumer = analyzer
        .get_metadata_for_file("/project/consumer.ts".to_string())
        .unwrap();
    assert!(consumer.diagnostics.is_empty(), "{:?}", consumer.diagnostics);
    let ext_host = consumer
        .classes
        .iter()
        .find(|c| c.class_name.as_deref() == Some("ExternalHost"))
        .unwrap();
    let ext_decl = &ext_host.component.as_ref().unwrap().resolved_declarations.as_ref().unwrap()[0];
    assert_eq!(ext_decl.selector.as_deref(), Some("outer-child"));
}

#[test]
fn test_local_undecorated_class_does_not_resolve_other_scopes_component() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component} from '@angular/core';

            function validScope() {
                @Component({selector: 'child-one', template: ''})
                class Child {}
                return Child;
            }

            function invalidScope() {
                class Child {}

                @Component({template: '', imports: [Child]})
                class Host {}
                return Host;
            }
        "#
        .to_string(),
    );

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    let result = analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .unwrap();
    assert!(
        result
            .diagnostics
            .iter()
            .any(|d| d.code == crate::types::ErrorCode::COMPONENT_UNKNOWN_IMPORT.code()),
        "expected NG2012 for undecorated local Child, got: {:?}",
        result.diagnostics
    );
}

#[test]
fn test_same_named_local_ngmodules_and_components_across_block_scopes() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component, NgModule} from '@angular/core';

            function testOne() {
                @Component({selector: 'mod-child-one', template: '', standalone: false})
                class Child {}

                @Component({template: '<mod-child-one />', standalone: false})
                class Host {}

                @NgModule({declarations: [Child, Host]})
                class TestModule {}
                return TestModule;
            }

            function testTwo() {
                @Component({selector: 'mod-child-two', template: '', standalone: false})
                class Child {}

                @Component({template: '<mod-child-two />', standalone: false})
                class Host {}

                @NgModule({declarations: [Child, Host]})
                class TestModule {}
                return TestModule;
            }
        "#
        .to_string(),
    );

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    let result = analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .unwrap();
    assert!(
        result.diagnostics.is_empty(),
        "expected no NG6007 or scope errors for same-named classes in separate blocks, got: {:?}",
        result.diagnostics
    );

    let mut hosts: Vec<_> = result
        .classes
        .iter()
        .filter(|c| c.class_name.as_deref() == Some("Host"))
        .collect();
    hosts.sort_by_key(|c| c.span.start);
    assert_eq!(hosts.len(), 2);

    let child_selectors: Vec<Option<String>> = hosts
        .iter()
        .map(|h| {
            h.component
                .as_ref()
                .unwrap()
                .resolved_declarations
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .find(|d| d.name == "Child")
                .and_then(|d| d.selector.clone())
        })
        .collect();
    assert_eq!(
        child_selectors,
        vec![
            Some("mod-child-one".to_string()),
            Some("mod-child-two".to_string()),
        ]
    );
}

#[test]
fn test_same_named_local_base_class_and_host_directive_across_block_scopes() {
    let mut virtual_files = HashMap::new();
    virtual_files.insert(
        "/project/tsconfig.json".to_string(),
        r#"{"files": ["app.ts"]}"#.to_string(),
    );
    virtual_files.insert(
        "/project/app.ts".to_string(),
        r#"
            import {Component, Directive, Input} from '@angular/core';

            function testOne() {
                @Directive()
                class Base {
                    @Input() baseOne = '';
                }

                @Directive()
                class HostDir {
                    @Input() hostOne = '';
                }

                @Component({
                    selector: 'comp-one',
                    template: '',
                    hostDirectives: [{directive: HostDir, inputs: ['hostOne']}],
                })
                class Comp extends Base {}
                return Comp;
            }

            function testTwo() {
                @Directive()
                class Base {
                    @Input() baseTwo = '';
                }

                @Directive()
                class HostDir {
                    @Input() hostTwo = '';
                }

                @Component({
                    selector: 'comp-two',
                    template: '',
                    hostDirectives: [{directive: HostDir, inputs: ['hostTwo']}],
                })
                class Comp extends Base {}
                return Comp;
            }
        "#
        .to_string(),
    );

    let analyzer = Analyzer::new(AnalyzerOptions {
        tsconfig_path: Some("/project/tsconfig.json".to_string()),
        optimize: Some(true),
        virtual_files: Some(virtual_files),
        ..Default::default()
    })
    .unwrap();

    let result = analyzer
        .get_metadata_for_file("/project/app.ts".to_string())
        .unwrap();
    assert!(
        result.diagnostics.is_empty(),
        "unexpected diagnostics: {:?}",
        result.diagnostics
    );

    let mut comps: Vec<_> = result
        .classes
        .iter()
        .filter(|c| c.class_name.as_deref() == Some("Comp"))
        .collect();
    comps.sort_by_key(|c| c.span.start);
    assert_eq!(comps.len(), 2);

    let flattened_input_names = |cls: &crate::ClassMetadata| -> Vec<String> {
        cls.flattened_fields
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .filter_map(|f| f.input.as_ref().map(|i| i.name.clone()))
            .collect()
    };
    assert_eq!(flattened_input_names(comps[0]), vec!["baseOne"]);
    assert_eq!(flattened_input_names(comps[1]), vec!["baseTwo"]);

    let host_dir_input_names = |cls: &crate::ClassMetadata| -> Vec<String> {
        cls.component
            .as_ref()
            .unwrap()
            .resolved_host_directives
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .flat_map(|hd| hd.directive.fields.as_deref().unwrap_or(&[]))
            .filter_map(|f| f.input.as_ref().map(|i| i.name.clone()))
            .collect()
    };
    assert_eq!(host_dir_input_names(comps[0]), vec!["hostOne"]);
    assert_eq!(host_dir_input_names(comps[1]), vec!["hostTwo"]);
}
