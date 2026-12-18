pub use oxc_ast_visit::utf8_to_utf16::Utf8ToUtf16;

/// The `@angular/core` module specifier. Angular APIs are recognized by the module they are
/// imported from, so this is compared against import specifiers in several places.
pub const ANGULAR_CORE: &str = "@angular/core";
use futures::future::FutureExt;
#[cfg(feature = "default-fs-host")]
use oxc_resolver::{
    FileSystem, ResolveOptions, ResolverGeneric, TsconfigDiscovery, TsconfigOptions,
    TsconfigReferences,
};
use std::path::Path;

/// Generic concurrent query cache wrapping thread-safe locks and SharedQuery handles.
/// Encapsulates locking boundaries and exposes a highly ergonomic API for concurrent query caches.
pub struct QueryCache<K, V: 'static> {
    map: std::sync::RwLock<std::collections::HashMap<K, crate::SharedQuery<V>>>,
}

impl<K: Eq + std::hash::Hash + Clone, V: 'static> Default for QueryCache<K, V> {
    fn default() -> Self {
        Self::new()
    }
}

impl<K: Eq + std::hash::Hash + Clone, V: 'static> QueryCache<K, V> {
    pub fn new() -> Self {
        Self {
            map: std::sync::RwLock::new(std::collections::HashMap::new()),
        }
    }

    /// Try to get a cached query by key.
    pub fn get(&self, key: &K) -> Option<crate::SharedQuery<V>> {
        let read = self.map.read().unwrap();
        read.get(key).cloned()
    }

    /// Retrieve the query if cached, or compute and cache a new query atomically.
    pub fn get_or_create<F>(&self, key: K, creator: F) -> crate::SharedQuery<V>
    where
        F: FnOnce() -> crate::SharedQuery<V>,
    {
        if let Some(shared) = self.get(&key) {
            return shared;
        }

        let mut write = self.map.write().unwrap();
        if let Some(shared) = write.get(&key) {
            return shared.clone();
        }

        let shared = creator();
        write.insert(key, shared.clone());
        shared
    }

    /// Insert a precomputed SharedQuery into the cache.
    pub fn insert(&self, key: K, shared: crate::SharedQuery<V>) {
        let mut write = self.map.write().unwrap();
        write.insert(key, shared);
    }

    /// Remove a key from the cache.
    pub fn remove(&self, key: &K) -> Option<crate::SharedQuery<V>> {
        let mut write = self.map.write().unwrap();
        write.remove(key)
    }

    /// Remove every entry whose `SharedQuery` has not completed yet, returning the removed keys.
    ///
    /// `Shared::peek` is `None` until some `Shared` handle has been polled, and queries like
    /// `analyze_file_wire` insert a ready `RemoteHandle::shared()` without polling it, so
    /// `now_or_never()` is checked too.
    pub fn remove_incomplete(&self) -> Vec<K> {
        let mut write = self.map.write().unwrap();
        let mut removed = Vec::new();
        write.retain(|key, shared| {
            if shared.peek().is_some() || shared.clone().now_or_never().is_some() {
                true
            } else {
                removed.push(key.clone());
                false
            }
        });
        removed
    }
}

/// Build the module resolver. With a `tsconfig_path`, its `paths`/`baseUrl` mappings apply.
#[cfg(feature = "default-fs-host")]
pub fn create_resolver_with_fs<Fs: FileSystem + 'static>(
    tsconfig_path: Option<&Path>,
    fs: Fs,
    preserve_symlinks: bool,
    node_modules_path_override: Option<String>,
) -> ResolverGeneric<Fs> {
    let mut modules = vec!["node_modules".into()];
    if let Some(p) = node_modules_path_override {
        modules.push(p);
    }

    ResolverGeneric::new_with_file_system(
        fs,
        ResolveOptions {
            symlinks: !preserve_symlinks,
            extensions: vec![".ts".into(), ".tsx".into(), ".d.ts".into(), ".js".into()],
            // TypeScript resolution semantics: a `./x.js` specifier reaches `x.ts`/`x.d.ts`.
            // Published `.d.ts` entry points import their chunk files that way, so without
            // this the declaration chase stops at the package entry.
            extension_alias: vec![
                (
                    ".js".into(),
                    vec![".ts".into(), ".tsx".into(), ".d.ts".into(), ".js".into()],
                ),
                (
                    ".mjs".into(),
                    vec![".mts".into(), ".d.mts".into(), ".mjs".into()],
                ),
                (
                    ".cjs".into(),
                    vec![".cts".into(), ".d.cts".into(), ".cjs".into()],
                ),
            ],
            condition_names: vec!["types".into(), "node".into(), "import".into()],
            modules,
            tsconfig: tsconfig_path.map(|path| {
                TsconfigDiscovery::Manual(TsconfigOptions {
                    config_file: path.to_path_buf(),
                    references: TsconfigReferences::Disabled,
                })
            }),
            ..ResolveOptions::default()
        },
    )
}

pub(crate) fn is_dts(path: &Path) -> bool {
    crate::host::ModuleFormat::from_path(path).is_some_and(crate::host::ModuleFormat::is_dts)
}

pub(crate) fn is_ts_file(path: &Path) -> bool {
    crate::host::ModuleFormat::from_path(path).is_some()
}

/// Whether `path` is a root of the compilation: a TS/JS file that is not a declaration file.
///
/// A tsconfig's `files` can list declaration files (Bazel-style rules list every dependency's).
/// They are inputs to the program, and their metadata is read on demand when a source references
/// a declaration in them (see `analyze_dts`), but ngtsc never analyzes or emits them
/// (`TraitCompiler.analyzeSync` returns early for `isDeclarationFile`), so they are neither part
/// of the compilation unit nor streamed to the host.
pub(crate) fn is_compilation_root(path: &Path) -> bool {
    crate::host::ModuleFormat::from_path(path)
        .is_some_and(crate::host::ModuleFormat::is_compilation_root)
}

/// Whether `path` has a well-known non-module resource or config extension (templates,
/// stylesheets, JSON) that should not be probed as a module unless a host explicitly resolved it
/// with a [`crate::host::ModuleFormat`].
pub(crate) fn is_known_non_module_asset(path: &Path) -> bool {
    const NON_MODULE_EXTENSIONS: [&str; 9] = [
        "html", "htm", "svg", "css", "scss", "sass", "less", "styl", "json",
    ];
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            NON_MODULE_EXTENSIONS
                .iter()
                .any(|known| ext.eq_ignore_ascii_case(known))
        })
}

#[cfg(test)]
mod tests;
