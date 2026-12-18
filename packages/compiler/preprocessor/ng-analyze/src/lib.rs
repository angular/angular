// g3 requires extra security review for any `unsafe` Rust code; do not introduce `unsafe` without
// explicit human approval.
#![deny(unsafe_code)]
// This crate is embedded via napi/wasm and backs a stdio JSON-RPC sidecar where stdout carries the
// protocol and stderr is noise on every compilation. Debug prints are denied unless explicitly
// allowed with justification.
#![deny(clippy::print_stdout, clippy::print_stderr, clippy::dbg_macro)]
#![cfg_attr(test, allow(clippy::print_stdout, clippy::print_stderr))]
// Unused helpers drift from the live path; delete them rather than keep them alive via tests.
// This misses `pub` items in the `pub mod`s below (treated as API surface); review those by hand.
#![deny(dead_code)]
#![allow(clippy::too_many_arguments)]

pub mod analyzer;
pub mod compiler;
pub mod evaluator;
pub mod fs;
pub mod host;
pub mod perf;
#[cfg(feature = "default-fs-host")]
pub mod physical_fs;
pub mod query;
#[cfg(feature = "default-fs-host")]
pub mod resource_loader;
#[cfg(feature = "default-fs-host")]
pub use resource_loader::{ResourceResolver, ResourceResolverFs};
pub mod resource_registry;
#[cfg(feature = "default-fs-host")]
pub mod tsconfig_resolution;
pub mod types;
pub mod utils;

#[cfg(feature = "default-fs-host")]
pub mod test_analyzer;
#[cfg(feature = "default-fs-host")]
pub use test_analyzer::{TestAnalyzer, TestAnalyzerOptions};

#[cfg(target_arch = "wasm32")]
pub mod wasm;

pub use analyzer::{
    flatten_class_info, resolve_declaration_async, strip_extension_str, ApfImportStrategy,
    ImportBindingInfo, ImportDeclarationInfo, ParsedFileAnalysis, PrefixImportStrategy,
    ReferenceEmitStrategy, SignalDebugNameInsertion, SignalDebugNameInsertionKind, WireContext,
    WireMode,
};
pub use compiler::{AnalysisIterator, Analyzer, SharedQuery, Spawner};
pub use evaluator::cross_file::{cross_file_resolve, ChaseSymbolError, DeclaredSymbol};
#[cfg(feature = "default-fs-host")]
pub use host::{DefaultFsHost, HybridFsHost};
pub use host::{
    AnalysisHost, BatchingHost, HostBatchResults, HostCapabilities, HostError,
    HostFileContentLookup, HostFuture, HostRequestBatch, IdKind, ImportKind, InlineStyleOrigin,
    LoadKind, LoadedModule, ModuleFormat, ModuleId, ModuleRef, ResolveRequest, ResolvedModule,
    ResolvedResourceId, ResourceKind, StyleOrigin, StyleTransformRequest, TransformedStyle,
    WireLoadRequest, WireLoadResult, WireResolveRequest, WireResolveResult, WireResourceRequest,
    WireResourceResolveResult, WireSlotOutcome, WireStyleTransformResult,
};
#[cfg(feature = "default-fs-host")]
pub use physical_fs::{DirEntry, PhysicalFs};
pub use query::{FileId, QueryCtx, QueryEngine, QueryKey, QueryValue, ReferenceId};
#[cfg(feature = "default-fs-host")]
pub use utils::create_resolver_with_fs;
pub use utils::QueryCache;

pub use types::*;

#[cfg(all(test, feature = "default-fs-host"))]
mod test_utils;
