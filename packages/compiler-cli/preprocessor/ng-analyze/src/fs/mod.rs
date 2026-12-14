//! Path normalization helpers and (under `default-fs-host`) the virtual [`OverlayFileSystem`].

#[cfg(feature = "default-fs-host")]
mod overlay;

#[cfg(feature = "default-fs-host")]
pub use overlay::{OverlayFileSystem, VirtualFile};

use std::path::{Path, PathBuf};

/// Helper to convert a PathBuf to a String without allocating if it is valid UTF-8.
pub fn path_to_string(path: PathBuf) -> String {
    path.into_os_string()
        .into_string()
        .unwrap_or_else(|os_str| os_str.to_string_lossy().into_owned())
}

/// `path` spelled as an import specifier: always with `/` separators, as
/// `relative_specifier_between` spells relative ones.
pub fn path_to_import_specifier(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

/// Whether `path` is absolute. `Path::is_absolute` is always `false` on `wasm32-unknown-unknown`,
/// which has no platform path rules, so a rooted path (`/a/b`) counts as absolute there.
pub fn is_absolute_path(path: &Path) -> bool {
    path.is_absolute() || (cfg!(target_arch = "wasm32") && path.has_root())
}

/// Normalize a path for lookup (resolve . and .., remove trailing and repeated slashes)
///
/// Performs case-folding on case-insensitive platforms (Windows/macOS) to match real FS behavior.
pub fn normalize_path<'a>(path: &'a Path) -> std::borrow::Cow<'a, Path> {
    let normalized = normalize_path_structural(path);

    let needs_case_fold = cfg!(any(target_os = "windows", target_os = "macos"))
        && normalized
            .to_str()
            .map(|s| s.chars().any(|c| c.is_uppercase()))
            .unwrap_or(true);

    if !needs_case_fold {
        return normalized;
    }

    let path_str = normalized.to_string_lossy().to_lowercase();
    std::borrow::Cow::Owned(PathBuf::from(path_str))
}

pub fn normalize_path_structural<'a>(path: &'a Path) -> std::borrow::Cow<'a, Path> {
    // Fast path: check if normalization is needed
    let has_trailing_slash = path
        .as_os_str()
        .to_str()
        .map(|s| s.ends_with('/') || s.ends_with('\\'))
        .unwrap_or(true);

    let path_str = path.to_str().unwrap_or("");
    let needs_normalization = has_trailing_slash
        || path_str.trim_start_matches('/').contains("//")
        || path_str.contains("/./")
        || path_str.contains("\\.\\")
        || path_str.starts_with("./")
        || path_str.starts_with("../")
        || path_str.starts_with(".\\")
        || path_str.starts_with("..\\")
        || path_str.ends_with("/.")
        || path_str.ends_with("\\.")
        || path.components().any(|c| {
            matches!(
                c,
                std::path::Component::ParentDir | std::path::Component::CurDir
            )
        });

    if !needs_normalization {
        return std::borrow::Cow::Borrowed(path);
    }

    let mut result = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::ParentDir => {
                result.pop();
            }
            std::path::Component::CurDir => {}
            other => {
                result.push(other);
            }
        }
    }
    std::borrow::Cow::Owned(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_path_to_import_specifier_uses_forward_slashes() {
        assert_eq!(
            path_to_import_specifier(Path::new("C:\\work\\app\\cmp.ts")),
            "C:/work/app/cmp.ts"
        );
        assert_eq!(
            path_to_import_specifier(Path::new("/work/app/cmp.ts")),
            "/work/app/cmp.ts"
        );
    }

    #[test]
    fn test_normalize_path_structural_collapses_repeated_separators() {
        // Compared as strings: `Path` equality already ignores repeated separators.
        for (path, expected) in [
            ("/test/src//app.ts", "/test/src/app.ts"),
            ("/test///src//app.ts", "/test/src/app.ts"),
            ("test//src/app.ts", "test/src/app.ts"),
        ] {
            assert_eq!(
                normalize_path_structural(Path::new(path)).to_str(),
                Some(expected)
            );
        }

        // A path that is already normalized (or has only a leading UNC `//`) is returned as is,
        // without allocating.
        for path in ["/test/src/app.ts", "//server/share/app.ts"] {
            assert!(matches!(
                normalize_path_structural(Path::new(path)),
                std::borrow::Cow::Borrowed(_)
            ));
        }
    }
}
