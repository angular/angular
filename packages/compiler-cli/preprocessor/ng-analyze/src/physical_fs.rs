//! The physical filesystem layer beneath [`crate::fs::OverlayFileSystem`]:
//! - **native** — [`NativeFs`], a direct pass-through to [`std::fs`].
//! - **wasm32-unknown-unknown** — [`HostFs`], which calls back into the JavaScript host
//!   (`std::fs` compiles there but fails at runtime).
//!
//! Methods are synchronous because [`oxc_resolver::FileSystem`] is; on wasm the host must expose
//! sync primitives (`fs.readFileSync`, ...), which is why the wasm engine targets Node rather than
//! browsers.

use oxc_resolver::FileMetadata;
use std::io::Result;
use std::path::{Path, PathBuf};

/// A single entry produced by [`PhysicalFs::read_dir`].
#[derive(Clone, Debug)]
pub struct DirEntry {
    /// File name relative to the directory that was read.
    pub name: String,
    pub is_file: bool,
    pub is_dir: bool,
    pub is_symlink: bool,
}

/// Filesystem metadata stamp used to validate cached `.d.ts` parses without reading file bytes.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct FileStamp {
    pub dev: u64,
    pub ino: u64,
    pub size: u64,
    pub mtime_sec: i64,
    pub mtime_nsec: i64,
    pub ctime_sec: i64,
    pub ctime_nsec: i64,
}

impl FileStamp {
    #[cfg(unix)]
    pub fn from_metadata(m: &std::fs::Metadata) -> Option<Self> {
        use std::os::unix::fs::MetadataExt;
        if !m.is_file() {
            return None;
        }
        Some(Self {
            dev: m.dev(),
            ino: m.ino(),
            size: m.len(),
            mtime_sec: m.mtime(),
            mtime_nsec: m.mtime_nsec(),
            ctime_sec: m.ctime(),
            ctime_nsec: m.ctime_nsec(),
        })
    }

    /// True when both `mtime` and `ctime` are older than the kernel coarse-clock granularity
    /// (~4 ms on Linux) relative to `now`, preventing false hits on sub-millisecond same-size
    /// in-place edits or timestamp-preserving overwrites.
    pub fn is_settled(&self) -> bool {
        #[cfg(not(target_arch = "wasm32"))]
        {
            const RACY_WINDOW_NS: i128 = 20_000_000; // 20 ms
            let Ok(dur) = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH) else {
                return false;
            };
            let now_ns = dur.as_nanos() as i128;
            let mtime_ns = (self.mtime_sec as i128) * 1_000_000_000 + (self.mtime_nsec as i128);
            let ctime_ns = (self.ctime_sec as i128) * 1_000_000_000 + (self.ctime_nsec as i128);
            now_ns - mtime_ns >= RACY_WINDOW_NS && now_ns - ctime_ns >= RACY_WINDOW_NS
        }
        #[cfg(target_arch = "wasm32")]
        {
            false
        }
    }
}

/// Synchronous access to the underlying (non-virtual) filesystem.
pub trait PhysicalFs: Send + Sync {
    fn read(&self, path: &Path) -> Result<Vec<u8>>;
    fn read_to_string(&self, path: &Path) -> Result<String>;
    fn metadata(&self, path: &Path) -> Result<FileMetadata>;
    fn symlink_metadata(&self, path: &Path) -> Result<FileMetadata>;
    fn read_link(&self, path: &Path) -> Result<PathBuf>;
    fn canonicalize(&self, path: &Path) -> Result<PathBuf>;
    fn read_dir(&self, path: &Path) -> Result<Vec<DirEntry>>;

    /// Optional metadata stamp (`dev`, `ino`, `size`, `mtime`, `ctime`) for cache validation
    /// without reading file contents. Returns `None` when unsupported or not a regular file.
    fn file_stamp(&self, _path: &Path) -> Option<FileStamp> {
        None
    }

    /// Read `path` as UTF-8 and capture its [`FileStamp`] from the opened file descriptor when
    /// supported, avoiding both a second path lookup and a read-then-stat race.
    fn read_to_string_with_stamp(&self, path: &Path) -> Result<(String, Option<FileStamp>)> {
        self.read_to_string(path).map(|content| (content, None))
    }

    fn exists(&self, path: &Path) -> bool {
        self.metadata(path).is_ok()
    }

    fn is_file(&self, path: &Path) -> bool {
        self.metadata(path).map(|m| m.is_file()).unwrap_or(false)
    }

    fn is_dir(&self, path: &Path) -> bool {
        self.metadata(path).map(|m| m.is_dir()).unwrap_or(false)
    }
}

/// Pass-through to [`std::fs`]. Used on every non-wasm target.
#[cfg(not(target_arch = "wasm32"))]
#[derive(Debug, Default, Clone, Copy)]
pub struct NativeFs;

#[cfg(not(target_arch = "wasm32"))]
impl PhysicalFs for NativeFs {
    fn read(&self, path: &Path) -> Result<Vec<u8>> {
        std::fs::read(path)
    }

    fn read_to_string(&self, path: &Path) -> Result<String> {
        std::fs::read_to_string(path)
    }

    fn metadata(&self, path: &Path) -> Result<FileMetadata> {
        std::fs::metadata(path).map(|m| FileMetadata::new(m.is_file(), m.is_dir(), m.is_symlink()))
    }

    fn symlink_metadata(&self, path: &Path) -> Result<FileMetadata> {
        std::fs::symlink_metadata(path)
            .map(|m| FileMetadata::new(m.is_file(), m.is_dir(), m.is_symlink()))
    }

    fn read_link(&self, path: &Path) -> Result<PathBuf> {
        std::fs::read_link(path)
    }

    fn canonicalize(&self, path: &Path) -> Result<PathBuf> {
        std::fs::canonicalize(path)
    }

    fn read_dir(&self, path: &Path) -> Result<Vec<DirEntry>> {
        let mut out = Vec::new();
        for entry in std::fs::read_dir(path)? {
            let entry = entry?;
            // `file_type()` does not follow symlinks, matching symlink_metadata.
            let file_type = entry.file_type()?;
            out.push(DirEntry {
                name: entry.file_name().to_string_lossy().into_owned(),
                is_file: file_type.is_file(),
                is_dir: file_type.is_dir(),
                is_symlink: file_type.is_symlink(),
            });
        }
        Ok(out)
    }

    #[cfg(unix)]
    fn file_stamp(&self, path: &Path) -> Option<FileStamp> {
        let m = std::fs::metadata(path).ok()?;
        FileStamp::from_metadata(&m)
    }

    #[cfg(unix)]
    fn read_to_string_with_stamp(&self, path: &Path) -> Result<(String, Option<FileStamp>)> {
        use std::io::Read;
        let mut file = std::fs::File::open(path)?;
        let meta = file.metadata().ok();
        let stamp = meta.as_ref().and_then(FileStamp::from_metadata);
        let cap = meta
            .and_then(|m| usize::try_from(m.len()).ok())
            .unwrap_or(0);
        let mut content = String::new();
        let _ = content.try_reserve(cap.saturating_add(1));
        file.read_to_string(&mut content)?;
        Ok((content, stamp))
    }
}

/// JavaScript-backed filesystem for `wasm32-unknown-unknown`.
///
/// Owns its host handle so multiple `WasmAnalyzer` instances remain isolated.
/// `JsValue` implements `Send + Sync` on single-threaded wasm (without `+atomics`),
/// so `Arc` satisfies `oxc_resolver::FileSystem`'s `Send + Sync` bound without `unsafe`; under
/// `+atomics` those impls vanish and this fails to compile rather than becoming unsound. No
/// `Mutex` is needed: every host call takes `&self`.
#[cfg(target_arch = "wasm32")]
#[derive(Clone)]
pub struct HostFs {
    host: std::sync::Arc<host::JsHostFs>,
}

#[cfg(target_arch = "wasm32")]
impl HostFs {
    pub fn new(host: host::JsHostFs) -> Self {
        Self {
            host: std::sync::Arc::new(host),
        }
    }
}

#[cfg(target_arch = "wasm32")]
mod host {
    use super::{DirEntry, FileMetadata};
    use std::io::{Error, ErrorKind, Result};
    use std::path::{Path, PathBuf};
    use wasm_bindgen::prelude::*;

    #[wasm_bindgen]
    extern "C" {
        /// The host object supplied by JavaScript. Method names mirror
        /// `WasmHostFs` in `src/wasm_host_fs.ts`.
        pub type JsHostFs;

        #[wasm_bindgen(method, catch, js_name = "read")]
        fn read(this: &JsHostFs, path: &str) -> std::result::Result<JsValue, JsValue>;
        #[wasm_bindgen(method, catch, js_name = "metadata")]
        fn metadata(this: &JsHostFs, path: &str) -> std::result::Result<JsValue, JsValue>;
        #[wasm_bindgen(method, catch, js_name = "symlinkMetadata")]
        fn symlink_metadata(this: &JsHostFs, path: &str) -> std::result::Result<JsValue, JsValue>;
        #[wasm_bindgen(method, catch, js_name = "readLink")]
        fn read_link(this: &JsHostFs, path: &str) -> std::result::Result<JsValue, JsValue>;
        #[wasm_bindgen(method, catch, js_name = "canonicalize")]
        fn canonicalize(this: &JsHostFs, path: &str) -> std::result::Result<JsValue, JsValue>;
        #[wasm_bindgen(method, catch, js_name = "readDir")]
        fn read_dir(this: &JsHostFs, path: &str) -> std::result::Result<JsValue, JsValue>;
    }

    fn missing(path: &Path) -> Error {
        Error::new(ErrorKind::NotFound, format!("{}", path.display()))
    }

    /// Calls `f` against `host`, mapping a thrown or absent result to an `io::Error`
    /// so callers see ordinary filesystem semantics.
    fn with_host<T>(
        host: &JsHostFs,
        op: &str,
        path: &Path,
        f: impl FnOnce(&JsHostFs, &str) -> std::result::Result<JsValue, JsValue>,
        convert: impl FnOnce(JsValue) -> Option<T>,
    ) -> Result<T> {
        let path_str = path.to_string_lossy();
        let value = f(host, &path_str).map_err(|err| {
            Error::other(format!(
                "{op} failed for {}: {}",
                path.display(),
                describe(&err)
            ))
        })?;
        if value.is_null() || value.is_undefined() {
            return Err(missing(path));
        }
        convert(value).ok_or_else(|| {
            Error::other(format!(
                "{op} returned an unexpected shape for {}",
                path.display()
            ))
        })
    }

    fn describe(value: &JsValue) -> String {
        value
            .as_string()
            .or_else(|| {
                js_sys::Reflect::get(value, &JsValue::from_str("message"))
                    .ok()?
                    .as_string()
            })
            .unwrap_or_else(|| format!("{value:?}"))
    }

    fn to_metadata(value: JsValue) -> Option<FileMetadata> {
        let get = |key: &str| {
            js_sys::Reflect::get(&value, &JsValue::from_str(key))
                .ok()
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
        };
        Some(FileMetadata::new(
            get("isFile"),
            get("isDir"),
            get("isSymlink"),
        ))
    }

    pub fn read(host: &JsHostFs, path: &Path) -> Result<Vec<u8>> {
        with_host(
            host,
            "read",
            path,
            |h, p| h.read(p),
            |v| Some(js_sys::Uint8Array::new(&v).to_vec()),
        )
    }

    pub fn metadata(host: &JsHostFs, path: &Path) -> Result<FileMetadata> {
        with_host(host, "metadata", path, |h, p| h.metadata(p), to_metadata)
    }

    pub fn symlink_metadata(host: &JsHostFs, path: &Path) -> Result<FileMetadata> {
        with_host(
            host,
            "symlinkMetadata",
            path,
            |h, p| h.symlink_metadata(p),
            to_metadata,
        )
    }

    pub fn read_link(host: &JsHostFs, path: &Path) -> Result<PathBuf> {
        with_host(
            host,
            "readLink",
            path,
            |h, p| h.read_link(p),
            |v| v.as_string().map(PathBuf::from),
        )
    }

    pub fn canonicalize(host: &JsHostFs, path: &Path) -> Result<PathBuf> {
        with_host(
            host,
            "canonicalize",
            path,
            |h, p| h.canonicalize(p),
            |v| v.as_string().map(PathBuf::from),
        )
    }

    pub fn read_dir(host: &JsHostFs, path: &Path) -> Result<Vec<DirEntry>> {
        with_host(
            host,
            "readDir",
            path,
            |h, p| h.read_dir(p),
            |value| {
                let array = js_sys::Array::from(&value);
                let mut out = Vec::with_capacity(array.length() as usize);
                for item in array.iter() {
                    let get_bool = |key: &str| {
                        js_sys::Reflect::get(&item, &JsValue::from_str(key))
                            .ok()
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false)
                    };
                    let name = js_sys::Reflect::get(&item, &JsValue::from_str("name"))
                        .ok()
                        .and_then(|v| v.as_string())?;
                    out.push(DirEntry {
                        name,
                        is_file: get_bool("isFile"),
                        is_dir: get_bool("isDir"),
                        is_symlink: get_bool("isSymlink"),
                    });
                }
                Some(out)
            },
        )
    }
}

#[cfg(target_arch = "wasm32")]
pub use host::JsHostFs;

#[cfg(target_arch = "wasm32")]
impl PhysicalFs for HostFs {
    fn read(&self, path: &Path) -> Result<Vec<u8>> {
        host::read(&self.host, path)
    }

    fn read_to_string(&self, path: &Path) -> Result<String> {
        let bytes = host::read(&self.host, path)?;
        String::from_utf8(bytes).map_err(|_| {
            std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                format!("{} is not valid UTF-8", path.display()),
            )
        })
    }

    fn metadata(&self, path: &Path) -> Result<FileMetadata> {
        host::metadata(&self.host, path)
    }

    fn symlink_metadata(&self, path: &Path) -> Result<FileMetadata> {
        host::symlink_metadata(&self.host, path)
    }

    fn read_link(&self, path: &Path) -> Result<PathBuf> {
        host::read_link(&self.host, path)
    }

    fn canonicalize(&self, path: &Path) -> Result<PathBuf> {
        host::canonicalize(&self.host, path)
    }

    fn read_dir(&self, path: &Path) -> Result<Vec<DirEntry>> {
        host::read_dir(&self.host, path)
    }
}

// ---------------------------------------------------------------------------
// Default selection
// ---------------------------------------------------------------------------

/// A physical filesystem that has nothing behind it.
///
/// The wasm default when no host is supplied, and the filesystem under a
/// [`crate::host::BatchingHost`] on every target. Every operation reports "unsupported"
/// rather than "not found", so a caller who forgot the host gets an actionable error
/// instead of a project that mysteriously contains no files. Virtual files are
/// unaffected — the overlay answers those before consulting this layer.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoopFs;

impl NoopFs {
    fn unsupported<T>(op: &str, path: &Path) -> Result<T> {
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            format!(
                "{op} {}: the WebAssembly engine has no filesystem host installed, so it \
                 can only reach files supplied via `virtualFiles`.",
                path.display()
            ),
        ))
    }
}

impl PhysicalFs for NoopFs {
    fn read(&self, path: &Path) -> Result<Vec<u8>> {
        Self::unsupported("read", path)
    }
    fn read_to_string(&self, path: &Path) -> Result<String> {
        Self::unsupported("read", path)
    }
    fn metadata(&self, path: &Path) -> Result<FileMetadata> {
        Self::unsupported("metadata", path)
    }
    fn symlink_metadata(&self, path: &Path) -> Result<FileMetadata> {
        Self::unsupported("symlinkMetadata", path)
    }
    fn read_link(&self, path: &Path) -> Result<PathBuf> {
        Self::unsupported("readLink", path)
    }
    fn canonicalize(&self, path: &Path) -> Result<PathBuf> {
        Self::unsupported("canonicalize", path)
    }
    fn read_dir(&self, path: &Path) -> Result<Vec<DirEntry>> {
        Self::unsupported("readDir", path)
    }
}

/// The [`PhysicalFs`] used when a caller does not supply one.
#[cfg(not(target_arch = "wasm32"))]
pub type DefaultPhysicalFs = NativeFs;

/// The [`PhysicalFs`] used when a caller does not supply one.
///
/// Not [`HostFs`]: that needs a JavaScript host, and there is no ambient one to fall
/// back on now that each analyzer owns its own.
#[cfg(target_arch = "wasm32")]
pub type DefaultPhysicalFs = NoopFs;

/// Constructs the default physical filesystem for this build.
pub fn default_physical_fs() -> DefaultPhysicalFs {
    DefaultPhysicalFs::default()
}
