use super::{
    AnalysisHost, HostError, HostFuture, IdKind, LoadKind, LoadedModule, ModuleFormat, ModuleId,
    ResolveRequest, ResolvedModule, ResolvedResourceId, ResourceKind,
};
use crate::fs::OverlayFileSystem;
use crate::{ResourceResolver, ResourceResolverFs};
use futures::future::FutureExt;
use oxc_resolver::{Resolution, ResolveOptions, ResolverGeneric, TsconfigDiscovery};
use std::fmt;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

/// Synchronous [`AnalysisHost`] backed by [`oxc_resolver::ResolverGeneric`] and a
/// [`ResourceResolverFs`] (typically [`crate::fs::OverlayFileSystem`]).
///
/// Every returned future wraps [`futures::future::ready`], so polling completes in a single step
/// without yielding and blocking entry points keep working.
pub struct DefaultFsHost<Fs: ResourceResolverFs> {
    fs: Fs,
    resolver: Arc<ResolverGeneric<Fs>>,
    /// Sibling resolver with `tsconfig: None`, used when probing `paths`/`baseUrl` candidates
    /// from inside `node_modules` without re-entering `tsconfig` options (in particular
    /// `rootDirs`). Cleared alongside `resolver` in `clear_cache()` because `clone_with_options`
    /// isolates caches when `tsconfig` differs.
    candidate_resolver: Option<Arc<ResolverGeneric<Fs>>>,
}

impl<Fs: ResourceResolverFs + Clone> Clone for DefaultFsHost<Fs> {
    fn clone(&self) -> Self {
        Self {
            fs: self.fs.clone(),
            resolver: Arc::clone(&self.resolver),
            candidate_resolver: self.candidate_resolver.as_ref().map(Arc::clone),
        }
    }
}

impl<Fs: ResourceResolverFs> fmt::Debug for DefaultFsHost<Fs> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DefaultFsHost").finish_non_exhaustive()
    }
}

impl<Fs: ResourceResolverFs> DefaultFsHost<Fs> {
    pub fn new(fs: Fs, resolver: Arc<ResolverGeneric<Fs>>) -> Self
    where
        Fs: 'static,
    {
        let candidate_resolver = resolver.options().tsconfig.is_some().then(|| {
            Arc::new(resolver.clone_with_options(ResolveOptions {
                tsconfig: None,
                node_path: false,
                ..resolver.options().clone()
            }))
        });
        Self {
            fs,
            resolver,
            candidate_resolver,
        }
    }

    pub fn fs(&self) -> &Fs {
        &self.fs
    }

    pub fn resolver(&self) -> &Arc<ResolverGeneric<Fs>> {
        &self.resolver
    }

    fn canonicalize_resolved_path(&self, resolved: PathBuf) -> PathBuf {
        let resolved = self
            .fs
            .resolve_root_dirs_backing_path(&resolved)
            .unwrap_or(resolved);
        self.fs.canonicalize(&resolved).unwrap_or(resolved)
    }

    /// `oxc_resolver` skips `tsconfig.json`'s `paths`/`baseUrl` whenever the importing directory
    /// contains a `node_modules` path segment, whereas TypeScript's
    /// `tryLoadModuleUsingOptionalResolutionSettings` always applies them. Mirror TypeScript's
    /// precedence (tsconfig `paths`/`baseUrl` before `node_modules` lookup) for non-relative
    /// specifiers imported from paths under a `node_modules` segment (e.g. third-party sources
    /// checked into a monorepo directory named `node_modules`).
    fn resolve_tsconfig_inside_node_modules(
        &self,
        file_dir: &Path,
        specifier: &str,
    ) -> Option<Resolution> {
        if specifier.is_empty() || specifier.starts_with('.') || !is_inside_node_modules(file_dir) {
            return None;
        }
        let candidate_resolver = self.candidate_resolver.as_ref()?;
        let Some(TsconfigDiscovery::Manual(tsconfig_opts)) = &self.resolver.options().tsconfig
        else {
            return None;
        };
        let tsconfig = self
            .resolver
            .resolve_tsconfig(&tsconfig_opts.config_file)
            .ok()?;
        for candidate in tsconfig.resolve_path_alias_or_base_url(specifier) {
            if let Some(resolution) = Self::resolve_candidate_path(candidate_resolver, &candidate) {
                return Some(resolution);
            }
        }
        None
    }

    /// Resolve a `paths`/`baseUrl` candidate path through a `tsconfig: None` sibling resolver so
    /// extensions, `extension_alias`, directory `index`/`package.json`, and `symlinks` options all
    /// match normal resolution without re-entering `tsconfig` options like `rootDirs`.
    fn resolve_candidate_path(
        resolver: &ResolverGeneric<Fs>,
        candidate: &Path,
    ) -> Option<Resolution> {
        let has_trailing_sep = candidate
            .as_os_str()
            .to_str()
            .is_some_and(|s| s.chars().next_back().is_some_and(std::path::is_separator));
        let normalized = crate::fs::normalize_path_structural(candidate);
        if normalized.as_os_str().is_empty() {
            return None;
        }
        if has_trailing_sep || normalized.file_name().is_none() {
            return resolver.resolve(normalized.as_ref(), "./").ok();
        }
        let file_name = normalized.file_name()?.to_str()?;
        // `oxc_resolver`'s specifier parser unconditionally splits at `?` (query), so a filename
        // containing `?` cannot be resolved literally and would instead resolve the prefix.
        if file_name.contains('?') {
            return None;
        }
        let relative_specifier = if file_name.contains('#') {
            // Escape `#` as `\0#` per enhanced-resolve/oxc_resolver so `#` is treated as part of
            // the filename rather than a URI fragment (e.g. `baseUrl` probing `#subpath`).
            format!("./{}", file_name.replace('#', "\0#"))
        } else {
            format!("./{file_name}")
        };
        let parent = normalized
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        resolver.resolve(parent, &relative_specifier).ok()
    }
}

fn is_inside_node_modules(dir: &Path) -> bool {
    dir.components().any(|component| {
        matches!(
            component,
            Component::Normal(name) if name == "node_modules"
        )
    })
}

impl DefaultFsHost<OverlayFileSystem> {
    /// Build a host over `fs` with a new resolver. `preserve_symlinks` is applied to `fs` as well
    /// as the resolver because resolved paths are canonicalized through `fs`.
    pub fn from_fs_and_options(
        fs: OverlayFileSystem,
        tsconfig_path: Option<&Path>,
        preserve_symlinks: bool,
        node_modules_path_override: Option<String>,
    ) -> Self {
        fs.set_preserve_symlinks(preserve_symlinks);
        let resolver = Arc::new(crate::utils::create_resolver_with_fs(
            tsconfig_path,
            fs.clone(),
            preserve_symlinks,
            node_modules_path_override,
        ));
        Self::new(fs, resolver)
    }
}

impl<Fs: ResourceResolverFs + Send + Sync + 'static> AnalysisHost for DefaultFsHost<Fs> {
    fn resolve(
        &self,
        req: ResolveRequest,
    ) -> HostFuture<Result<Option<ResolvedModule>, HostError>> {
        let importer_path = Path::new(req.importer.as_str());
        let file_dir = importer_path.parent().unwrap_or_else(|| Path::new("."));
        let resolved = self
            .resolve_tsconfig_inside_node_modules(file_dir, &req.specifier)
            .or_else(|| self.resolver.resolve(file_dir, &req.specifier).ok())
            .map(|resolution| {
                let canonical = self.canonicalize_resolved_path(resolution.into_path_buf());
                let format = ModuleFormat::from_path(&canonical);
                ResolvedModule {
                    id: ModuleId::from_path(&canonical),
                    id_kind: IdKind::Path,
                    format,
                    external: false,
                }
            });
        futures::future::ready(Ok(resolved)).boxed()
    }

    fn load(
        &self,
        id: &ModuleId,
        kind: LoadKind,
        _external: bool,
    ) -> HostFuture<Result<Option<LoadedModule>, HostError>> {
        let path = Path::new(id.as_str());
        let result = match self.fs.read_to_string(path) {
            Ok(code) => {
                let code: Arc<str> = match kind {
                    // No format: the engine infers it from the extension, and stating it here
                    // would override one a `FileUpdate` supplied for the file.
                    LoadKind::Module => Arc::from(code),
                    // Drop a leading BOM, as `resolve_resource` does via `ResourceResolver`.
                    LoadKind::Template | LoadKind::Style => {
                        Arc::from(code.strip_prefix('\u{feff}').unwrap_or(&code))
                    }
                };
                Ok(Some(LoadedModule { code, format: None }))
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(err) => Err(HostError::from(err)),
        };
        futures::future::ready(result).boxed()
    }

    fn resolve_resource(
        &self,
        containing: &ModuleId,
        url: &str,
        _kind: ResourceKind,
    ) -> HostFuture<Result<Option<ResolvedResourceId>, HostError>> {
        let resource_resolver = ResourceResolver::new(&self.fs, &self.resolver);
        let result = match resource_resolver.load_resource(Path::new(containing.as_str()), url) {
            Ok(loaded) => Ok(Some(ResolvedResourceId {
                id: ModuleId::from_path(&loaded.resolved_path),
                id_kind: IdKind::Path,
                code: loaded.content.map(Arc::from),
            })),
            Err(err) => Err(HostError::new(err)),
        };
        futures::future::ready(result).boxed()
    }

    fn is_synchronous(&self) -> bool {
        true
    }

    fn clear_cache(&self) {
        self.resolver.clear_cache();
        if let Some(candidate_resolver) = &self.candidate_resolver {
            candidate_resolver.clear_cache();
        }
    }

    fn resolve_backing_path(&self, path: &Path) -> Option<PathBuf> {
        self.fs.resolve_root_dirs_backing_path(path)
    }

    fn canonicalize_path(&self, path: &Path) -> Option<PathBuf> {
        self.fs.canonicalize(path).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::ImportKind;

    fn make_overlay_host(
        files: &[(&str, &str)],
        root_dirs: &[&str],
    ) -> DefaultFsHost<OverlayFileSystem> {
        let fs = OverlayFileSystem::new_with_overlay();
        for (path, content) in files {
            fs.upsert_file(PathBuf::from(path), (*content).to_string());
        }
        if !root_dirs.is_empty() {
            fs.set_root_dirs(root_dirs.iter().map(PathBuf::from).collect());
        }
        DefaultFsHost::from_fs_and_options(fs, None, false, None)
    }

    #[test]
    fn test_default_fs_host_resolves_ts_and_dts_synchronously() {
        let host = make_overlay_host(
            &[
                ("/app/src/main.ts", "import { Dep } from './dep';"),
                ("/app/src/dep.ts", "export class Dep {}"),
                (
                    "/app/node_modules/pkg/package.json",
                    r#"{"name": "pkg", "types": "./index.d.ts"}"#,
                ),
                (
                    "/app/node_modules/pkg/index.d.ts",
                    "export declare class Lib {}",
                ),
            ],
            &[],
        );

        assert!(host.is_synchronous());

        let local = host
            .resolve(ResolveRequest::new(
                "/app/src/main.ts",
                "./dep",
                ImportKind::Static,
            ))
            .now_or_never()
            .expect("DefaultFsHost::resolve must complete on first poll")
            .unwrap()
            .expect("expected ./dep to resolve");
        assert_eq!(local.id, ModuleId::from("/app/src/dep.ts"));
        assert_eq!(local.id_kind, IdKind::Path);
        assert_eq!(local.format, Some(ModuleFormat::Ts));
        assert!(!local.external);

        let pkg = host
            .resolve(ResolveRequest::new(
                "/app/src/main.ts",
                "pkg",
                ImportKind::Static,
            ))
            .now_or_never()
            .unwrap()
            .unwrap()
            .expect("expected pkg to resolve to index.d.ts");
        assert_eq!(pkg.id, ModuleId::from("/app/node_modules/pkg/index.d.ts"));
        assert_eq!(pkg.id_kind, IdKind::Path);
        assert_eq!(pkg.format, Some(ModuleFormat::Dts));

        let missing = host
            .resolve(ResolveRequest::new(
                "/app/src/main.ts",
                "./does-not-exist",
                ImportKind::Static,
            ))
            .now_or_never()
            .unwrap()
            .unwrap();
        assert_eq!(missing, None);
    }

    #[test]
    fn test_default_fs_host_resolves_root_dirs_to_backing_path() {
        let host = make_overlay_host(
            &[
                ("/app/src/entry.ts", "import { Generated } from './gen_dep';"),
                ("/app/bazel-bin/gen_dep.ts", "export class Generated {}"),
            ],
            &["/app/src", "/app/bazel-bin"],
        );

        let resolved = host
            .resolve(ResolveRequest::new(
                "/app/src/entry.ts",
                "./gen_dep",
                ImportKind::Static,
            ))
            .now_or_never()
            .unwrap()
            .unwrap()
            .expect("expected ./gen_dep to resolve across rootDirs");

        assert_eq!(resolved.id, ModuleId::from("/app/bazel-bin/gen_dep.ts"));
        assert_eq!(resolved.format, Some(ModuleFormat::Ts));
        assert_eq!(
            host.resolve_backing_path(Path::new("/app/src/gen_dep.ts")),
            Some(PathBuf::from("/app/bazel-bin/gen_dep.ts"))
        );
    }

    #[cfg(unix)]
    #[test]
    fn test_from_fs_and_options_applies_preserve_symlinks_to_canonicalization() {
        let dir = tempfile::TempDir::new().unwrap();
        let real_dir = dir.path().join("real");
        std::fs::create_dir(&real_dir).unwrap();
        std::fs::write(real_dir.join("dep.ts"), "export const x = 1;").unwrap();
        let link_dir = dir.path().join("link");
        std::os::unix::fs::symlink(&real_dir, &link_dir).unwrap();

        let resolve_dep = |preserve_symlinks: bool| {
            let host = DefaultFsHost::from_fs_and_options(
                OverlayFileSystem::new_with_overlay(),
                None,
                preserve_symlinks,
                None,
            );
            let importer = ModuleId::from_path(&link_dir.join("main.ts"));
            host.resolve(ResolveRequest::new(importer, "./dep", ImportKind::Static))
                .now_or_never()
                .unwrap()
                .unwrap()
                .expect("expected ./dep to resolve")
                .id
        };

        // The resolver and the canonicalization step must agree on symlink handling.
        assert_eq!(
            resolve_dep(true),
            ModuleId::from_path(&link_dir.join("dep.ts"))
        );
        assert_eq!(
            resolve_dep(false),
            ModuleId::from_path(&std::fs::canonicalize(real_dir.join("dep.ts")).unwrap())
        );
    }

    #[test]
    fn test_default_fs_host_clear_cache_picks_up_newly_created_file() {
        let host = make_overlay_host(&[("/app/src/main.ts", "import './later';")], &[]);

        let before = host
            .resolve(ResolveRequest::new(
                "/app/src/main.ts",
                "./later",
                ImportKind::Static,
            ))
            .now_or_never()
            .unwrap()
            .unwrap();
        assert_eq!(before, None);

        host.fs().upsert_file(
            PathBuf::from("/app/src/later.ts"),
            "export const x = 1;".to_string(),
        );
        host.clear_cache();

        let after = host
            .resolve(ResolveRequest::new(
                "/app/src/main.ts",
                "./later",
                ImportKind::Static,
            ))
            .now_or_never()
            .unwrap()
            .unwrap()
            .expect("expected ./later to resolve after clear_cache");
        assert_eq!(after.id, ModuleId::from("/app/src/later.ts"));
    }

    #[test]
    fn test_default_fs_host_load_module_missing_and_directory_error() {
        let host = make_overlay_host(
            &[
                ("/app/src/comp.tsx", "export const v = 1;"),
                ("/app/src/comp.html", "<div>Hello</div>"),
            ],
            &[],
        );

        let loaded_mod = host
            .load(&ModuleId::from("/app/src/comp.tsx"), LoadKind::Module, false)
            .now_or_never()
            .unwrap()
            .unwrap()
            .expect("expected module to load");
        assert_eq!(&*loaded_mod.code, "export const v = 1;");
        // The engine infers `tsx` from the extension; the host doesn't restate it.
        assert_eq!(loaded_mod.format, None);

        let loaded_tpl = host
            .load(
                &ModuleId::from("/app/src/comp.html"),
                LoadKind::Template,
                false,
            )
            .now_or_never()
            .unwrap()
            .unwrap()
            .expect("expected template to load");
        assert_eq!(&*loaded_tpl.code, "<div>Hello</div>");
        assert_eq!(loaded_tpl.format, None);

        let missing = host
            .load(
                &ModuleId::from("/app/src/missing.ts"),
                LoadKind::Module,
                false,
            )
            .now_or_never()
            .unwrap()
            .unwrap();
        assert_eq!(missing, None);

        // Reading a directory yields an actionable HostError rather than None.
        let dir_err = host
            .load(&ModuleId::from("/app/src"), LoadKind::Module, false)
            .now_or_never()
            .unwrap()
            .expect_err("expected directory read to return HostError");
        assert!(
            dir_err.message.contains("directory"),
            "unexpected error: {dir_err}"
        );
    }

    #[test]
    fn test_default_fs_host_resolve_resource_inline_and_lenient_missing() {
        let host = make_overlay_host(
            &[
                ("/app/src/app.component.ts", ""),
                ("/app/src/app.component.css", ".btn { color: red; }"),
            ],
            &[],
        );

        // `.scss` falls back to `.css` via ResourceResolver and returns inline `code`.
        let style = host
            .resolve_resource(
                &ModuleId::from("/app/src/app.component.ts"),
                "./app.component.scss",
                ResourceKind::Style,
            )
            .now_or_never()
            .unwrap()
            .unwrap()
            .expect("expected style resource resolution");
        assert_eq!(style.id, ModuleId::from("/app/src/app.component.css"));
        assert_eq!(style.id_kind, IdKind::Path);
        assert_eq!(style.code.as_deref(), Some(".btn { color: red; }"));

        // Missing template still returns lenient candidate path with `code: None`.
        let missing_tpl = host
            .resolve_resource(
                &ModuleId::from("/app/src/app.component.ts"),
                "./missing.component.html",
                ResourceKind::Template,
            )
            .now_or_never()
            .unwrap()
            .unwrap()
            .expect("expected lenient candidate ID for missing template");
        assert_eq!(
            missing_tpl.id,
            ModuleId::from("/app/src/missing.component.html")
        );
        assert_eq!(missing_tpl.id_kind, IdKind::Path);
        assert_eq!(missing_tpl.code, None);
    }

    #[test]
    fn test_default_fs_host_load_strips_resource_bom_like_resolve_resource() {
        let host = make_overlay_host(
            &[
                ("/app/src/app.component.ts", ""),
                ("/app/src/app.component.html", "\u{feff}<div>Hello</div>"),
                ("/app/src/app.component.css", "\u{feff}.box { color: red; }"),
            ],
            &[],
        );
        let containing = ModuleId::from("/app/src/app.component.ts");
        for (url, resource_kind, load_kind, expected) in [
            (
                "./app.component.html",
                ResourceKind::Template,
                LoadKind::Template,
                "<div>Hello</div>",
            ),
            (
                "./app.component.css",
                ResourceKind::Style,
                LoadKind::Style,
                ".box { color: red; }",
            ),
        ] {
            let resolved = host
                .resolve_resource(&containing, url, resource_kind)
                .now_or_never()
                .unwrap()
                .unwrap()
                .expect("expected resource resolution");
            assert_eq!(resolved.code.as_deref(), Some(expected), "{url}");

            let loaded = host
                .load(&resolved.id, load_kind, false)
                .now_or_never()
                .unwrap()
                .unwrap()
                .expect("expected resource to load");
            assert_eq!(&*loaded.code, expected, "{url}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn test_paths_resolution_preserves_symlinked_tsconfig_ancestor() {
        let dir = tempfile::TempDir::new().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        let execroot = root.join("execroot");
        let real_out = root.join("real_out");

        std::fs::create_dir_all(real_out.join("bin/pkg")).unwrap();
        std::fs::create_dir_all(real_out.join("bin/dep")).unwrap();
        std::fs::create_dir_all(execroot.join("pkg")).unwrap();

        std::fs::write(
            real_out.join("bin/pkg/tsconfig.json"),
            r#"{
                "compilerOptions": {
                    "paths": {
                        "google3/*": ["../../../*", "../*"]
                    }
                }
            }"#,
        )
        .unwrap();
        std::fs::write(
            real_out.join("bin/dep/consts.d.ts"),
            "export declare const TPL = '<b>hi</b>';",
        )
        .unwrap();
        std::fs::write(execroot.join("pkg/local.ts"), "export const LOCAL = 'ok';").unwrap();
        std::os::unix::fs::symlink(&real_out, execroot.join("out")).unwrap();

        let tsconfig_path = execroot.join("out/bin/pkg/tsconfig.json");
        let fs = OverlayFileSystem::new_with_overlay();
        let host = DefaultFsHost::from_fs_and_options(fs, Some(&tsconfig_path), true, None);
        let importer = ModuleId::from_path(&execroot.join("pkg/app.ts"));

        let dep = host
            .resolve(ResolveRequest::new(
                importer.clone(),
                "google3/dep/consts",
                ImportKind::Static,
            ))
            .now_or_never()
            .unwrap()
            .unwrap()
            .expect("expected google3/dep/consts to resolve");
        assert_eq!(
            dep.id,
            ModuleId::from_path(&execroot.join("out/bin/dep/consts.d.ts"))
        );

        let local = host
            .resolve(ResolveRequest::new(
                importer,
                "google3/pkg/local",
                ImportKind::Static,
            ))
            .now_or_never()
            .unwrap()
            .unwrap();
        assert_eq!(
            local.map(|r| r.id),
            Some(ModuleId::from_path(&execroot.join("pkg/local.ts")))
        );
    }

    #[test]
    fn test_paths_and_base_url_resolve_for_importer_inside_node_modules() {
        let fs = OverlayFileSystem::new_with_overlay();
        for (path, content) in [
            (
                "/workspace/tsconfig.json",
                r#"{
                    "compilerOptions": {
                        "baseUrl": ".",
                        "paths": {
                            "@angular/core": ["libs/angular/core/index"],
                            "@angular/common": ["libs/angular/common"],
                            "@dir/*": ["libs/dir/*"],
                            "@multi/*": ["missing/*", "libs/multi/*"],
                            "@ext/*": ["libs/ext/*"],
                            "@shadowed": ["libs/shadowed/index"],
                            "@unmatched-target/*": ["does-not-exist/*"]
                        }
                    }
                }"#,
            ),
            ("/workspace/index.ts", "export const rootIndex = true;"),
            (
                "/workspace/libs/angular/core/index.d.ts",
                "export declare class NgZone {}",
            ),
            (
                "/workspace/libs/angular/common/index.d.ts",
                "export declare class CommonModule {}",
            ),
            ("/workspace/libs/dir.ts", "export const fileNotDir = true;"),
            (
                "/workspace/libs/dir/index.ts",
                "export const dirIndex = true;",
            ),
            ("/workspace/libs/multi/dep.ts", "export const multi = 1;"),
            (
                "/workspace/libs/ext/chunk.d.ts",
                "export declare const chunk: number;",
            ),
            (
                "/workspace/libs/shadowed/index.ts",
                "export const fromPaths = true;",
            ),
            (
                "/workspace/base_only/util.ts",
                "export const fromBaseUrl = true;",
            ),
            // Exists at baseUrl, but `@unmatched-target/*` matches in `paths` with no target on
            // disk; TypeScript does not fall back to `baseUrl` when a `paths` pattern matched.
            (
                "/workspace/@unmatched-target/foo.ts",
                "export const shouldNotMatchViaBaseUrl = true;",
            ),
            // Real node_modules packages to test precedence and fallback.
            (
                "/workspace/third_party/node_modules/@shadowed/package.json",
                r#"{"name": "@shadowed", "main": "./index.js"}"#,
            ),
            (
                "/workspace/third_party/node_modules/@shadowed/index.js",
                "export const fromNodeModules = true;",
            ),
            (
                "/workspace/third_party/node_modules/real-dep/package.json",
                r#"{"name": "real-dep", "types": "./index.d.ts"}"#,
            ),
            (
                "/workspace/third_party/node_modules/real-dep/index.d.ts",
                "export declare const realDep: number;",
            ),
            // Importer under a `node_modules` path segment, plus package `#imports` and relative sibling.
            (
                "/workspace/third_party/node_modules/ngx_toastr/package.json",
                r##"{"name": "ngx-toastr", "imports": {"#internal": "./src/internal.ts"}}"##,
            ),
            (
                "/workspace/third_party/node_modules/ngx_toastr/src/toastr.module.ts",
                "export class ToastrModule {}",
            ),
            (
                "/workspace/third_party/node_modules/ngx_toastr/src/sibling.ts",
                "export class Sibling {}",
            ),
            (
                "/workspace/third_party/node_modules/ngx_toastr/src/internal.ts",
                "export const internal = 1;",
            ),
        ] {
            fs.upsert_file(PathBuf::from(path), content.to_string());
        }

        let host = DefaultFsHost::from_fs_and_options(
            fs,
            Some(Path::new("/workspace/tsconfig.json")),
            false,
            None,
        );
        let importer = "/workspace/third_party/node_modules/ngx_toastr/src/toastr.module.ts";
        let resolve = |from: &str, spec: &str| {
            host.resolve(ResolveRequest::new(from, spec, ImportKind::Static))
                .now_or_never()
                .unwrap()
                .unwrap()
                .map(|r| r.id)
        };

        // Exact `paths` match to `.d.ts`.
        assert_eq!(
            resolve(importer, "@angular/core"),
            Some(ModuleId::from("/workspace/libs/angular/core/index.d.ts"))
        );
        // Directory `paths` match resolving `index.d.ts`.
        assert_eq!(
            resolve(importer, "@angular/common"),
            Some(ModuleId::from("/workspace/libs/angular/common/index.d.ts"))
        );
        // Wildcard `paths` with multi-target fallback (first missing, second exists).
        assert_eq!(
            resolve(importer, "@multi/dep"),
            Some(ModuleId::from("/workspace/libs/multi/dep.ts"))
        );
        // Extension alias (`.js` -> `.d.ts`) through `paths`.
        assert_eq!(
            resolve(importer, "@ext/chunk.js"),
            Some(ModuleId::from("/workspace/libs/ext/chunk.d.ts"))
        );
        // `paths` takes precedence over `node_modules` walk (matching TypeScript).
        assert_eq!(
            resolve(importer, "@shadowed"),
            Some(ModuleId::from("/workspace/libs/shadowed/index.ts"))
        );
        // `baseUrl` fallback when no `paths` pattern matches.
        assert_eq!(
            resolve(importer, "base_only/util"),
            Some(ModuleId::from("/workspace/base_only/util.ts"))
        );
        // Matched `paths` pattern whose targets do not exist does NOT fall back to `baseUrl`.
        assert_eq!(resolve(importer, "@unmatched-target/foo"), None);
        // Falls back to `node_modules` lookup when neither `paths` nor `baseUrl` finds a file.
        assert_eq!(
            resolve(importer, "real-dep"),
            Some(ModuleId::from(
                "/workspace/third_party/node_modules/real-dep/index.d.ts"
            ))
        );
        // Relative imports inside `node_modules` resolve normally.
        assert_eq!(
            resolve(importer, "./sibling"),
            Some(ModuleId::from(
                "/workspace/third_party/node_modules/ngx_toastr/src/sibling.ts"
            ))
        );
        // `#subpath` package imports must NOT falsely match `/workspace/index.ts` via `baseUrl`
        // fragment stripping.
        assert_eq!(
            resolve(importer, "#internal"),
            Some(ModuleId::from(
                "/workspace/third_party/node_modules/ngx_toastr/src/internal.ts"
            ))
        );
        // Trailing slash in `paths` candidate resolves as a directory, not a sibling `.ts` file.
        assert_eq!(
            resolve(importer, "@dir/"),
            Some(ModuleId::from("/workspace/libs/dir/index.ts"))
        );
        // Query-prefixed specifier must NOT falsely resolve `/workspace/index.ts` via `baseUrl`.
        assert_eq!(resolve(importer, "?query"), None);

        // Updating `tsconfig.json` and clearing cache picks up new `paths` mappings.
        host.fs().upsert_file(
            PathBuf::from("/workspace/libs/added/index.ts"),
            "export const added = 1;".to_string(),
        );
        host.fs().upsert_file(
            PathBuf::from("/workspace/tsconfig.json"),
            r#"{
                "compilerOptions": {
                    "paths": {
                        "@added": ["libs/added/index"]
                    }
                }
            }"#
            .to_string(),
        );
        host.clear_cache();
        assert_eq!(
            resolve(importer, "@added"),
            Some(ModuleId::from("/workspace/libs/added/index.ts"))
        );
    }

    #[cfg(unix)]
    #[test]
    fn test_paths_inside_node_modules_preserves_symlinked_tsconfig_ancestor() {
        let dir = tempfile::TempDir::new().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        let execroot = root.join("execroot");
        let real_out = root.join("real_out");

        std::fs::create_dir_all(real_out.join("bin/pkg")).unwrap();
        std::fs::create_dir_all(real_out.join("bin/dep")).unwrap();
        std::fs::create_dir_all(execroot.join("third_party/node_modules/ngx_toastr/src")).unwrap();

        std::fs::write(
            real_out.join("bin/pkg/tsconfig.json"),
            r#"{
                "compilerOptions": {
                    "paths": {
                        "@angular/core": ["../dep/core"]
                    }
                }
            }"#,
        )
        .unwrap();
        std::fs::write(
            real_out.join("bin/dep/core.d.ts"),
            "export declare class Component {}",
        )
        .unwrap();
        std::os::unix::fs::symlink(&real_out, execroot.join("out")).unwrap();

        let tsconfig_path = execroot.join("out/bin/pkg/tsconfig.json");
        let fs = OverlayFileSystem::new_with_overlay();
        let host = DefaultFsHost::from_fs_and_options(fs, Some(&tsconfig_path), true, None);
        let importer =
            ModuleId::from_path(&execroot.join("third_party/node_modules/ngx_toastr/src/toast.ts"));

        let resolved = host
            .resolve(ResolveRequest::new(
                importer,
                "@angular/core",
                ImportKind::Static,
            ))
            .now_or_never()
            .unwrap()
            .unwrap()
            .expect("expected @angular/core to resolve from inside node_modules");
        assert_eq!(
            resolved.id,
            ModuleId::from_path(&execroot.join("out/bin/dep/core.d.ts"))
        );
    }

    #[test]
    fn test_paths_and_base_url_inside_node_modules_with_root_dirs_and_rooted_paths() {
        let fs = OverlayFileSystem::new_with_overlay();
        for (path, content) in [
            (
                "/workspace/tsconfig.json",
                r#"{
                    "compilerOptions": {
                        "baseUrl": ".",
                        "rootDirs": [".", "bazel-bin"],
                        "paths": {
                            "@multi/*": ["missing_dir/*", "libs/multi/*"],
                            "@sub/*": ["libs/*"],
                            "/*": ["src/*"]
                        }
                    }
                }"#,
            ),
            // Decoy files at workspace root that `oxc_resolver`'s `load_tsconfig_root_dirs` would
            // mistakenly resolve if `resolve_candidate_path` re-entered `rootDirs` when a candidate's
            // parent directory does not exist.
            ("/workspace/core.ts", "export const decoyCore = true;"),
            ("/workspace/dep.ts", "export const decoyDep = true;"),
            // Real `@angular/core` package in `node_modules`.
            (
                "/workspace/node_modules/@angular/core/package.json",
                r#"{"name": "@angular/core", "types": "./index.d.ts"}"#,
            ),
            (
                "/workspace/node_modules/@angular/core/index.d.ts",
                "export declare class Component {}",
            ),
            // Multi-target `paths` candidate 2.
            ("/workspace/libs/multi/dep.ts", "export const multiDep = 1;"),
            // Trailing-slash directory candidate with sibling `.ts` file and parent decoy files.
            ("/workspace/libs.ts", "export const parentFile = true;"),
            (
                "/workspace/libs/index.ts",
                "export const parentIndex = true;",
            ),
            ("/workspace/libs/dir.ts", "export const siblingFile = true;"),
            (
                "/workspace/libs/dir/index.ts",
                "export const dirIndex = true;",
            ),
            // Target for leading-`/` `paths` alias (`"/*": ["src/*"]`).
            ("/workspace/src/foo.ts", "export const rootedFoo = 1;"),
            // Importer inside `node_modules`.
            (
                "/workspace/node_modules/pkg/src/a.ts",
                "export class Entry {}",
            ),
        ] {
            fs.upsert_file(PathBuf::from(path), content.to_string());
        }

        let host = DefaultFsHost::from_fs_and_options(
            fs,
            Some(Path::new("/workspace/tsconfig.json")),
            false,
            None,
        );
        let importer = "/workspace/node_modules/pkg/src/a.ts";
        let resolve = |spec: &str| {
            host.resolve(ResolveRequest::new(importer, spec, ImportKind::Static))
                .now_or_never()
                .unwrap()
                .unwrap()
                .map(|r| r.id)
        };

        // `baseUrl: "."` probing `@angular/core` must not re-enter `rootDirs` and hijack to
        // `/workspace/core.ts`; it must fall back to `node_modules/@angular/core`.
        assert_eq!(
            resolve("@angular/core"),
            Some(ModuleId::from(
                "/workspace/node_modules/@angular/core/index.d.ts"
            ))
        );
        // Missing first `paths` target directory (`missing_dir/*`) must not pop to `/workspace`
        // via `rootDirs` and hijack to `/workspace/dep.ts`; it must reach candidate 2.
        assert_eq!(
            resolve("@multi/dep"),
            Some(ModuleId::from("/workspace/libs/multi/dep.ts"))
        );
        // Trailing-slash candidate with `rootDirs` configured must resolve the directory's
        // `index.ts`, not the sibling `dir.ts` file.
        assert_eq!(
            resolve("@sub/dir/"),
            Some(ModuleId::from("/workspace/libs/dir/index.ts"))
        );
        // Missing trailing-slash directory must return `None`, not pop via `rootDirs` to
        // `/workspace/libs.ts` or `/workspace/libs/index.ts`.
        assert_eq!(resolve("@sub/missing/"), None);
        // Leading-`/` `paths` alias (`"/*": ["src/*"]`) resolves inside `node_modules`.
        assert_eq!(
            resolve("/foo"),
            Some(ModuleId::from("/workspace/src/foo.ts"))
        );

        // Cache invalidation check: `clear_cache()` invalidates negative results probed via
        // `candidate_resolver`.
        assert_eq!(resolve("/later"), None);
        host.fs().upsert_file(
            PathBuf::from("/workspace/src/later.ts"),
            "export const later = 1;".to_string(),
        );
        host.clear_cache();
        assert_eq!(
            resolve("/later"),
            Some(ModuleId::from("/workspace/src/later.ts"))
        );
    }
}
