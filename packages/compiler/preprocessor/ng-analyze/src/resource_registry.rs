use crate::fs::{normalize_path, normalize_path_structural};
use crate::host::{IdKind, ModuleId};
use oxc_semantic::SymbolId;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::RwLock;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum ResourceKey {
    /// Path-kind IDs are case-folded (lowercased on Windows/macOS) to support case-insensitive
    /// lookups while values retain their original case.
    Path(PathBuf),
    /// Virtual host IDs are opaque strings matched verbatim.
    Virtual(ModuleId),
}

impl ResourceKey {
    fn new(id: &ModuleId, id_kind: IdKind) -> Self {
        match id_kind {
            IdKind::Path => Self::Path(normalize_path(Path::new(id.as_str())).into_owned()),
            IdKind::Virtual => Self::Virtual(id.clone()),
        }
    }
}

#[derive(Default)]
pub struct ResourceRegistry {
    /// Map from resource key (template or stylesheet) to owning components `(owner_id, owner_kind,
    /// symbol_id)`. Path values retain original case (structurally normalized); virtual values are
    /// stored verbatim.
    resource_to_components: RwLock<HashMap<ResourceKey, Vec<(ModuleId, IdKind, SymbolId)>>>,
    /// Map from owning component key to the set of resource keys it references.
    owner_to_resources: RwLock<HashMap<ResourceKey, HashSet<ResourceKey>>>,
    /// Virtual IDs of resources that were read on demand rather than named by a component's
    /// `templateUrl` or `styleUrls` (a stylesheet a template links). No component owns them here,
    /// since the TypeScript layer tracks which files use them. They are kept so that an update
    /// which omits its `IdKind` is recognized as a virtual resource instead of a path.
    unowned_virtual_resources: RwLock<HashSet<ModuleId>>,
}

// https://github.com/angular/angular/blob/c64ee96/packages/compiler-cli/src/ngtsc/metadata/src/resource_registry.ts#L53-L132
impl ResourceRegistry {
    pub fn register_resource(
        &self,
        resource_id: &ModuleId,
        resource_kind: IdKind,
        owner_id: &ModuleId,
        owner_kind: IdKind,
        symbol_id: SymbolId,
    ) {
        if resource_id.as_str().is_empty() {
            return;
        }
        let res_key = ResourceKey::new(resource_id, resource_kind);
        let owner_key = ResourceKey::new(owner_id, owner_kind);
        let stored_owner = match owner_kind {
            IdKind::Path => {
                ModuleId::from_path(&normalize_path_structural(Path::new(owner_id.as_str())))
            }
            IdKind::Virtual => owner_id.clone(),
        };

        {
            let mut write_resources = self.resource_to_components.write().unwrap();
            let vec = write_resources.entry(res_key.clone()).or_default();
            vec.push((stored_owner, owner_kind, symbol_id));
        }

        {
            let mut write_owners = self.owner_to_resources.write().unwrap();
            let resources = write_owners.entry(owner_key).or_default();
            resources.insert(res_key);
        }
    }

    pub fn get_components_for_resource(
        &self,
        resource_id: &ModuleId,
        resource_kind: IdKind,
    ) -> Option<Vec<(ModuleId, IdKind, SymbolId)>> {
        let map_key = ResourceKey::new(resource_id, resource_kind);
        let read = self.resource_to_components.read().unwrap();
        read.get(&map_key).cloned()
    }

    /// Whether any component currently references the resource `resource_id` of kind
    /// `resource_kind`.
    pub fn has_resource(&self, resource_id: &ModuleId, resource_kind: IdKind) -> bool {
        let map_key = ResourceKey::new(resource_id, resource_kind);
        self.resource_to_components
            .read()
            .unwrap()
            .contains_key(&map_key)
    }

    /// Record `id` as a virtual resource that no component owns here because it was read on
    /// demand (see [`crate::query::QueryEngine::read_resource`]).
    pub fn remember_virtual_resource(&self, id: &ModuleId) {
        if id.as_str().is_empty() {
            return;
        }
        let mut unowned = self.unowned_virtual_resources.write().unwrap();
        unowned.insert(id.clone());
    }

    /// Forget a previously remembered on-demand virtual resource (e.g. when it is deleted), so
    /// recreating it later via `update_file_content` counts as a creation rather than an edit.
    pub fn forget_virtual_resource(&self, id: &ModuleId) {
        let mut unowned = self.unowned_virtual_resources.write().unwrap();
        unowned.remove(id);
    }

    /// Whether `id` is a known virtual resource: one a component currently references, or one
    /// that was read on demand.
    pub fn has_virtual_resource(&self, id: &str) -> bool {
        let id = ModuleId::from(id);
        if self.has_resource(&id, IdKind::Virtual) {
            return true;
        }
        let unowned = self.unowned_virtual_resources.read().unwrap();
        unowned.contains(&id)
    }

    pub fn unregister_owner(&self, owner_id: &ModuleId, owner_kind: IdKind) {
        let map_key = ResourceKey::new(owner_id, owner_kind);

        let resources = {
            let mut write_owners = self.owner_to_resources.write().unwrap();
            write_owners.remove(&map_key)
        };

        let Some(resources) = resources else {
            return;
        };

        let mut write_resources = self.resource_to_components.write().unwrap();
        for resource in resources {
            use std::collections::hash_map::Entry;
            let Entry::Occupied(mut e) = write_resources.entry(resource) else {
                continue;
            };

            e.get_mut()
                .retain(|(id, kind, _)| ResourceKey::new(id, *kind) != map_key);
            if e.get().is_empty() {
                e.remove();
            }
        }
    }

    /// Register the resource a component's `templateUrl` or `styleUrls` entry resolved to. A URL
    /// the host could not resolve has an empty `resolved_path`, which
    /// [`Self::register_resource`] skips.
    pub fn register_url(
        &self,
        url: &crate::analyzer::UrlData,
        owner_id: &ModuleId,
        owner_kind: IdKind,
        symbol_id: SymbolId,
    ) {
        self.register_resource(
            &ModuleId::from(url.resolved_path.as_str()),
            url.id_kind.unwrap_or(IdKind::Path),
            owner_id,
            owner_kind,
            symbol_id,
        );
    }

    pub fn register_resources<'a>(
        &self,
        owner_id: &ModuleId,
        owner_kind: IdKind,
        classes: impl IntoIterator<Item = &'a crate::analyzer::ClassData>,
    ) {
        self.unregister_owner(owner_id, owner_kind);
        for cls in classes {
            let Some(component) = cls.as_component() else {
                continue;
            };
            if let Some(ref template_url) = component.template_url {
                self.register_url(template_url, owner_id, owner_kind, cls.reference_id.symbol);
            }
            if let Some(ref style_urls) = component.style_urls {
                for style_url in style_urls {
                    self.register_url(style_url, owner_id, owner_kind, cls.reference_id.symbol);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::host::{IdKind, ModuleId};
    use crate::{Analyzer, AnalyzerOptions, FileInvalidation, FileUpdate, FileUpdateType};
    use oxc_semantic::SymbolId;

    #[test]
    fn test_resource_registry_normalization() {
        let registry = super::ResourceRegistry::default();

        // Test case-insensitivity on Win/Mac and case-sensitivity on Linux
        registry.register_resource(
            &ModuleId::from("/Project/App.component.html"),
            IdKind::Path,
            &ModuleId::from("/Project/App.ts"),
            IdKind::Path,
            SymbolId::from(123),
        );

        #[cfg(any(target_os = "windows", target_os = "macos"))]
        {
            // Forward lookup should be case insensitive - maybe templateUrl was written with
            // mismatching case.
            let components = registry.get_components_for_resource(
                &ModuleId::from("/project/app.component.html"),
                IdKind::Path,
            );
            assert!(components.is_some());
            let comps = components.unwrap();
            assert_eq!(comps.len(), 1);
            // Values should retain original case!
            assert_eq!(comps[0].0, ModuleId::from("/Project/App.ts"));
            assert_eq!(comps[0].1, IdKind::Path);
        }

        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        {
            let components = registry.get_components_for_resource(
                &ModuleId::from("/project/app.component.html"),
                IdKind::Path,
            );
            assert!(components.is_none());
        }

        // Test structural normalization (removing ./)
        registry.register_resource(
            &ModuleId::from("/Project/./app.html"),
            IdKind::Path,
            &ModuleId::from("/Project/./app.ts"),
            IdKind::Path,
            SymbolId::from(123),
        );

        let components = registry
            .get_components_for_resource(&ModuleId::from("/Project/app.html"), IdKind::Path);
        assert!(components.is_some());
        let comps = components.unwrap();
        assert_eq!(comps.len(), 1);
        // Values should be normalized (no ./)
        assert_eq!(comps[0].0, ModuleId::from("/Project/app.ts"));
        assert_eq!(comps[0].1, IdKind::Path);
    }

    #[test]
    fn test_resource_registry_unregistration() {
        let registry = super::ResourceRegistry::default();

        // Register with mixed case
        registry.register_resource(
            &ModuleId::from("/Project/App.component.html"),
            IdKind::Path,
            &ModuleId::from("/Project/App.ts"),
            IdKind::Path,
            SymbolId::from(123),
        );

        // Verify it is registered
        let components = registry.get_components_for_resource(
            &ModuleId::from("/Project/App.component.html"),
            IdKind::Path,
        );
        assert!(components.is_some());

        // Unregister with different case on Windows/Mac
        #[cfg(any(target_os = "windows", target_os = "macos"))]
        {
            registry.unregister_owner(&ModuleId::from("/project/app.ts"), IdKind::Path);

            // Should be removed!
            let components_after = registry.get_components_for_resource(
                &ModuleId::from("/Project/App.component.html"),
                IdKind::Path,
            );
            assert!(components_after.is_none());
        }

        // Unregister with exact case on Linux
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        {
            // Try to unregister with different case (should NOT remove on Linux!)
            registry.unregister_owner(&ModuleId::from("/project/app.ts"), IdKind::Path);

            // Should STILL BE REGISTERED!
            let components_after = registry.get_components_for_resource(
                &ModuleId::from("/Project/App.component.html"),
                IdKind::Path,
            );
            assert!(components_after.is_some());

            // Now unregister with exact case
            registry.unregister_owner(&ModuleId::from("/Project/App.ts"), IdKind::Path);

            // Should be removed!
            let components_after_exact = registry.get_components_for_resource(
                &ModuleId::from("/Project/App.component.html"),
                IdKind::Path,
            );
            assert!(components_after_exact.is_none());
        }
    }

    #[test]
    fn test_resource_registry_virtual_ids_are_matched_verbatim() {
        let registry = super::ResourceRegistry::default();
        let tpl_id = ModuleId::from("\0virtual:/App/./Main.html?v=1");
        let owner_id = ModuleId::from("\0virtual:/App/./Main.ts");

        registry.register_resource(
            &tpl_id,
            IdKind::Virtual,
            &owner_id,
            IdKind::Virtual,
            SymbolId::from(7),
        );
        assert!(registry.has_virtual_resource(tpl_id.as_str()));
        // Virtual keys are never case-folded or structurally normalized, and never collide with
        // `IdKind::Path` lookups for the same string.
        assert!(registry
            .get_components_for_resource(&tpl_id, IdKind::Path)
            .is_none());
        assert!(registry
            .get_components_for_resource(
                &ModuleId::from("\0virtual:/app/./main.html?v=1"),
                IdKind::Virtual,
            )
            .is_none());
        assert!(registry
            .get_components_for_resource(
                &ModuleId::from("\0virtual:/App/Main.html?v=1"),
                IdKind::Virtual,
            )
            .is_none());

        let comps = registry
            .get_components_for_resource(&tpl_id, IdKind::Virtual)
            .expect("exact virtual lookup");
        assert_eq!(comps.len(), 1);
        assert_eq!(comps[0].0, owner_id);
        assert_eq!(comps[0].1, IdKind::Virtual);

        registry.unregister_owner(&owner_id, IdKind::Virtual);
        assert!(!registry.has_virtual_resource(tpl_id.as_str()));
        assert!(registry
            .get_components_for_resource(&tpl_id, IdKind::Virtual)
            .is_none());
    }

    #[test]
    fn test_resource_registry_remembers_unowned_virtual_resources() {
        let registry = super::ResourceRegistry::default();
        let css_id = ModuleId::from("\0virtual:/App/./Linked.css");
        assert!(!registry.has_virtual_resource(css_id.as_str()));

        registry.remember_virtual_resource(&ModuleId::from(""));
        assert!(!registry.has_virtual_resource(""));

        registry.remember_virtual_resource(&css_id);
        assert!(registry.has_virtual_resource(css_id.as_str()));
        // Matched verbatim, like every virtual ID.
        assert!(!registry.has_virtual_resource("\0virtual:/App/Linked.css"));
        // No component owns it, so a change to it evicts no analysis.
        assert!(registry
            .get_components_for_resource(&css_id, IdKind::Virtual)
            .is_none());

        registry.forget_virtual_resource(&css_id);
        assert!(!registry.has_virtual_resource(css_id.as_str()));
    }

    #[test]
    fn test_resource_registry_population() {
        let mut virtual_files = std::collections::HashMap::new();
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

        // Consume the result from the background thread
        let result = futures::executor::block_on(iterator.next()).unwrap();
        assert!(result.is_some());
        assert_eq!(result.unwrap().files[0].file_path, "/project/app.ts");

        let components =
            analyzer.get_ts_file_for_template("/project/app.component.html".to_string());
        assert!(components.is_some());
        let comps = components.unwrap();
        assert_eq!(comps.len(), 1);
        assert_eq!(comps[0].ts_file_path, "/project/app.ts");
    }

    #[test]
    fn test_resource_registry_invalidation() {
        let mut virtual_files = std::collections::HashMap::new();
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

        // Consume the result
        let result = futures::executor::block_on(iterator.next()).unwrap();
        assert!(result.is_some());

        let components =
            analyzer.get_ts_file_for_template("/project/app.component.html".to_string());
        assert!(components.is_some());

        // invalidating a virtual file causes it to be entirely removed. We will no longer
        // have an association to the template
        analyzer
            .invalidate_files(vec![FileInvalidation {
                file_path: "/project/app.ts".to_string(),
                update_type: FileUpdateType::Deleted,
                id_kind: None,
            }])
            .unwrap();

        let components_after =
            analyzer.get_ts_file_for_template("/project/app.component.html".to_string());
        assert!(components_after.is_none());
    }

    #[test]
    fn test_resource_registry_update() {
        let mut virtual_files = std::collections::HashMap::new();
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

        // Consume the result
        let result = futures::executor::block_on(iterator.next()).unwrap();
        assert!(result.is_some());

        let components =
            analyzer.get_ts_file_for_template("/project/app.component.html".to_string());
        assert!(components.is_some());
        let comps = components.unwrap();
        assert_eq!(comps.len(), 1);
        assert_eq!(comps[0].ts_file_path, "/project/app.ts");

        // Now update the file to use a different template
        let update = FileUpdate {
            file_path: "/project/app.ts".to_string(),
            content: r#"
                import {Component} from '@angular/core';
                @Component({
                    templateUrl: './new.component.html'
                })
                export class AppComponent {}
            "#
            .to_string(),
            id_kind: None,
            format: None,
        };

        analyzer.update_file_content(vec![update]).unwrap();
        let mut rx = analyzer
            .analyze_delta_core(crate::compiler::analyzer::get_global_pool().clone())
            .unwrap();
        use futures::StreamExt;
        futures::executor::block_on(async { while rx.next().await.is_some() {} });

        // The old template should be unregistered
        let old_components =
            analyzer.get_ts_file_for_template("/project/app.component.html".to_string());
        assert!(old_components.is_none());

        // The new template should be registered
        let new_components =
            analyzer.get_ts_file_for_template("/project/new.component.html".to_string());
        assert!(new_components.is_some());
        let new_comps = new_components.unwrap();
        assert_eq!(new_comps.len(), 1);
        assert_eq!(new_comps[0].ts_file_path, "/project/app.ts");
    }

    #[test]
    fn test_resource_registry_skips_empty_paths() {
        let registry = super::ResourceRegistry::default();
        registry.register_resource(
            &ModuleId::from(""),
            IdKind::Path,
            &ModuleId::from("/Project/App.ts"),
            IdKind::Path,
            SymbolId::from(1),
        );
        assert!(registry.resource_to_components.read().unwrap().is_empty());
        assert!(registry.owner_to_resources.read().unwrap().is_empty());
    }
}
