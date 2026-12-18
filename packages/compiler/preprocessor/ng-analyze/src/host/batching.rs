use super::{
    AnalysisHost, HostError, HostFuture, IdKind, ImportKind, LoadKind, LoadedModule, ModuleFormat,
    ModuleId, ResolveRequest, ResolvedModule, ResolvedResourceId, ResourceKind,
    StyleTransformRequest, TransformedStyle,
};
use futures::channel::oneshot;
use futures::future::{FutureExt, Shared, WeakShared};
use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};

/// Outbound wire representation of a [`ResolveRequest`] inside a `hostRequests` pump event.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireResolveRequest {
    pub importer: ModuleId,
    pub specifier: String,
    pub kind: ImportKind,
    pub type_only: bool,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub attributes: BTreeMap<String, String>,
}

impl From<&ResolveRequest> for WireResolveRequest {
    fn from(req: &ResolveRequest) -> Self {
        Self {
            importer: req.importer.clone(),
            specifier: req.specifier.clone(),
            kind: req.kind,
            type_only: req.type_only,
            attributes: req.attributes.iter().cloned().collect(),
        }
    }
}

/// Outbound wire representation of an [`AnalysisHost::resolve_resource`] lookup inside a
/// `hostRequests` event.
#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireResourceRequest {
    pub containing_file: ModuleId,
    pub url: String,
    pub kind: ResourceKind,
}

/// Outbound wire representation of an [`AnalysisHost::load`] lookup inside a `hostRequests` event.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireLoadRequest {
    pub id: ModuleId,
    pub kind: LoadKind,
    pub external: bool,
}

/// A single wave of deduplicated host requests drained by `WasmAnalyzer::pump` / `WasmCompiler::pump`.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostRequestBatch {
    pub id: u32,
    pub resolve: Vec<WireResolveRequest>,
    #[serde(default)]
    pub resolve_resource: Vec<WireResourceRequest>,
    pub load: Vec<WireLoadRequest>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub transform_style: Vec<StyleTransformRequest>,
}

/// Per-slot non-null wire outcome supplied to [`BatchingHost::provide_results`].
///
/// `Error` is ordered before `Ok` so `{ "error": "..." }` deserializes as a slot failure while
/// objects carrying required `id`/`idKind` or `code` fields deserialize as `Ok`.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(untagged)]
pub enum WireSlotOutcome<T> {
    Error { error: String },
    Ok(T),
}

/// Inbound wire representation of a resolved module from `AnalyzerHost.resolve`.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireResolveResult {
    pub id: ModuleId,
    pub id_kind: IdKind,
    #[serde(default)]
    pub format: Option<ModuleFormat>,
    #[serde(default)]
    pub external: bool,
    #[serde(default)]
    pub code: Option<String>,
}

fn default_path_id_kind() -> IdKind {
    IdKind::Path
}

/// Inbound wire representation of a resolved resource from `AnalyzerHost.resolveResource`.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireResourceResolveResult {
    pub id: ModuleId,
    #[serde(default = "default_path_id_kind")]
    pub id_kind: IdKind,
    #[serde(default)]
    pub code: Option<String>,
}

/// Inbound wire representation of loaded file contents from `AnalyzerHost.load`.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireLoadResult {
    pub code: String,
    #[serde(default)]
    pub format: Option<ModuleFormat>,
}

/// Inbound wire representation of a transformed inline stylesheet from `CompilerHost.transformStyle`.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireStyleTransformResult {
    pub code: String,
}

/// Index-aligned batch results supplied by JS via `provideHostResults`.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostBatchResults {
    #[serde(default)]
    pub resolve: Vec<Option<WireSlotOutcome<WireResolveResult>>>,
    #[serde(default)]
    pub resolve_resource: Vec<Option<WireSlotOutcome<WireResourceResolveResult>>>,
    #[serde(default)]
    pub load: Vec<Option<WireSlotOutcome<WireLoadResult>>>,
    #[serde(default)]
    pub transform_style: Vec<Option<WireSlotOutcome<WireStyleTransformResult>>>,
}

/// Cached source lookup and fallback `AnalyzerHost.load` metadata for host-backed `getFileContent`.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostFileContentLookup {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    pub id: ModuleId,
    pub external: bool,
}

type ResolveOutcome = Result<Option<ResolvedModule>, HostError>;
type ResourceOutcome = Result<Option<ResolvedResourceId>, HostError>;
type LoadOutcome = Result<Option<LoadedModule>, HostError>;
type StyleTransformOutcome = Result<TransformedStyle, HostError>;
type SharedResolveRx = Shared<oneshot::Receiver<ResolveOutcome>>;
type SharedResourceRx = Shared<oneshot::Receiver<ResourceOutcome>>;
type SharedLoadRx = Shared<oneshot::Receiver<LoadOutcome>>;
type SharedStyleTransformRx = Shared<oneshot::Receiver<StyleTransformOutcome>>;
type WeakResolveRx = WeakShared<oneshot::Receiver<ResolveOutcome>>;
type WeakResourceRx = WeakShared<oneshot::Receiver<ResourceOutcome>>;
type WeakLoadRx = WeakShared<oneshot::Receiver<LoadOutcome>>;
type WeakStyleTransformRx = WeakShared<oneshot::Receiver<StyleTransformOutcome>>;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct LoadLookupKey {
    id: ModuleId,
    kind: LoadKind,
    external: bool,
}

#[derive(Clone, Debug)]
struct OverlayEntry {
    code: Arc<str>,
    /// Explicit format supplied via `FileUpdate.format` (`None` when unset).
    format: Option<ModuleFormat>,
}

/// Normalize an [`IdKind::Path`] ID structurally so `BatchingHost` cache entries match the
/// canonical keys `FileIdInterner` passes back to `load`. [`IdKind::Virtual`] IDs are opaque and
/// kept verbatim.
fn cache_key(id: &ModuleId, id_kind: IdKind) -> ModuleId {
    match id_kind {
        IdKind::Path => ModuleId::from_path(
            crate::fs::normalize_path_structural(std::path::Path::new(id.as_str())).as_ref(),
        ),
        IdKind::Virtual => id.clone(),
    }
}

#[derive(Default)]
struct CachedModules {
    overlay: HashMap<ModuleId, OverlayEntry>,
    inline_code: HashMap<ModuleId, Arc<str>>,
}

struct PendingResolveSlot {
    id: u64,
    key: ResolveRequest,
    tx: oneshot::Sender<ResolveOutcome>,
}

struct PendingResourceSlot {
    id: u64,
    key: WireResourceRequest,
    tx: oneshot::Sender<ResourceOutcome>,
}

struct PendingLoadSlot {
    id: u64,
    key: LoadLookupKey,
    tx: oneshot::Sender<LoadOutcome>,
}

struct PendingStyleTransformSlot {
    id: u64,
    key: StyleTransformRequest,
    tx: oneshot::Sender<StyleTransformOutcome>,
}

struct InFlightBatch {
    resolve: Vec<PendingResolveSlot>,
    resolve_resource: Vec<PendingResourceSlot>,
    load: Vec<PendingLoadSlot>,
    transform_style: Vec<PendingStyleTransformSlot>,
}

struct BatchingState {
    next_batch_id: u32,
    next_slot_id: u64,
    queued_resolve: Vec<PendingResolveSlot>,
    queued_resolve_resource: Vec<PendingResourceSlot>,
    queued_load: Vec<PendingLoadSlot>,
    queued_transform_style: Vec<PendingStyleTransformSlot>,
    in_flight_resolve: HashMap<ResolveRequest, (u64, WeakResolveRx)>,
    in_flight_resolve_resource: HashMap<WireResourceRequest, (u64, WeakResourceRx)>,
    in_flight_load: HashMap<LoadLookupKey, (u64, WeakLoadRx)>,
    in_flight_transform_style: HashMap<StyleTransformRequest, (u64, WeakStyleTransformRx)>,
    active_batches: HashMap<u32, InFlightBatch>,
}

impl Default for BatchingState {
    fn default() -> Self {
        Self {
            next_batch_id: 1,
            next_slot_id: 1,
            queued_resolve: Vec::new(),
            queued_resolve_resource: Vec::new(),
            queued_load: Vec::new(),
            queued_transform_style: Vec::new(),
            in_flight_resolve: HashMap::new(),
            in_flight_resolve_resource: HashMap::new(),
            in_flight_load: HashMap::new(),
            in_flight_transform_style: HashMap::new(),
            active_batches: HashMap::new(),
        }
    }
}

struct BatchingHostInner {
    cache: RwLock<CachedModules>,
    state: Mutex<BatchingState>,
    enable_style_transform: AtomicBool,
}

impl BatchingHostInner {
    fn enqueue_or_join_resolve(&self, req: &ResolveRequest) -> SharedResolveRx {
        let mut state = self.state.lock().unwrap();
        if let Some(existing) = state
            .in_flight_resolve
            .get(req)
            .and_then(|(_, weak)| weak.upgrade())
        {
            return existing;
        }
        let slot_id = state.next_slot_id;
        state.next_slot_id += 1;
        let (tx, rx) = oneshot::channel();
        let shared = rx.shared();
        if let Some(weak) = shared.downgrade() {
            state.in_flight_resolve.insert(req.clone(), (slot_id, weak));
        }
        state.queued_resolve.push(PendingResolveSlot {
            id: slot_id,
            key: req.clone(),
            tx,
        });
        shared
    }

    fn enqueue_or_join_resolve_resource(&self, req: &WireResourceRequest) -> SharedResourceRx {
        let mut state = self.state.lock().unwrap();
        if let Some(existing) = state
            .in_flight_resolve_resource
            .get(req)
            .and_then(|(_, weak)| weak.upgrade())
        {
            return existing;
        }
        let slot_id = state.next_slot_id;
        state.next_slot_id += 1;
        let (tx, rx) = oneshot::channel();
        let shared = rx.shared();
        if let Some(weak) = shared.downgrade() {
            state
                .in_flight_resolve_resource
                .insert(req.clone(), (slot_id, weak));
        }
        state.queued_resolve_resource.push(PendingResourceSlot {
            id: slot_id,
            key: req.clone(),
            tx,
        });
        shared
    }

    fn enqueue_or_join_load(&self, key: &LoadLookupKey) -> SharedLoadRx {
        let mut state = self.state.lock().unwrap();
        if let Some(existing) = state
            .in_flight_load
            .get(key)
            .and_then(|(_, weak)| weak.upgrade())
        {
            return existing;
        }
        let slot_id = state.next_slot_id;
        state.next_slot_id += 1;
        let (tx, rx) = oneshot::channel();
        let shared = rx.shared();
        if let Some(weak) = shared.downgrade() {
            state.in_flight_load.insert(key.clone(), (slot_id, weak));
        }
        state.queued_load.push(PendingLoadSlot {
            id: slot_id,
            key: key.clone(),
            tx,
        });
        shared
    }

    fn enqueue_or_join_transform_style(
        &self,
        req: &StyleTransformRequest,
    ) -> SharedStyleTransformRx {
        let mut state = self.state.lock().unwrap();
        if let Some(existing) = state
            .in_flight_transform_style
            .get(req)
            .and_then(|(_, weak)| weak.upgrade())
        {
            return existing;
        }
        let slot_id = state.next_slot_id;
        state.next_slot_id += 1;
        let (tx, rx) = oneshot::channel();
        let shared = rx.shared();
        if let Some(weak) = shared.downgrade() {
            state
                .in_flight_transform_style
                .insert(req.clone(), (slot_id, weak));
        }
        state.queued_transform_style.push(PendingStyleTransformSlot {
            id: slot_id,
            key: req.clone(),
            tx,
        });
        shared
    }

    fn cached_raw_code(&self, id: &ModuleId) -> Option<Arc<str>> {
        let cache = self.cache.read().unwrap();
        cache
            .overlay
            .get(id)
            .map(|entry| Arc::clone(&entry.code))
            .or_else(|| cache.inline_code.get(id).map(Arc::clone))
    }

    /// Look up proactive overlay content for `id`, normalizing structurally for `IdKind::Path`
    /// so an overlay registered under `/a/b.html` also matches `/a/./b.html`.
    fn lookup_overlay_code(&self, id: &ModuleId, id_kind: IdKind) -> Option<Arc<str>> {
        let cache = self.cache.read().unwrap();
        if let Some(entry) = cache.overlay.get(id) {
            return Some(Arc::clone(&entry.code));
        }
        if id_kind == IdKind::Path {
            let norm_id = cache_key(id, IdKind::Path);
            if norm_id != *id {
                return cache.overlay.get(&norm_id).map(|e| Arc::clone(&e.code));
            }
        }
        None
    }

    fn lookup_cached_load(&self, id: &ModuleId, kind: LoadKind) -> Option<LoadOutcome> {
        let cache = self.cache.read().unwrap();
        // Proactive overlay content wins over inline resolve content. Only an exact match is safe:
        // `id` alone can't tell a path from an opaque virtual ID. Resource overlays are matched
        // (with path normalization) by `lookup_overlay_code` when `resolve_resource` settles, since
        // the resolution carries the resource's `IdKind`.
        let (code, stated_format) = match cache.overlay.get(id) {
            Some(overlay) => (Arc::clone(&overlay.code), overlay.format),
            None if kind != LoadKind::Module => return None,
            None => (Arc::clone(cache.inline_code.get(id)?), None),
        };
        Some(match kind {
            LoadKind::Template | LoadKind::Style => Ok(Some(strip_resource_bom(code))),
            LoadKind::Module => Ok(Some(LoadedModule {
                code,
                format: stated_format,
            })),
        })
    }
}

fn strip_resource_bom(code: Arc<str>) -> LoadedModule {
    let stripped = match code.strip_prefix('\u{feff}') {
        Some(rest) => Arc::from(rest),
        None => code,
    };
    LoadedModule {
        code: stripped,
        format: None,
    }
}

/// Asynchronous [`AnalysisHost`] that batches concurrent `resolve` and `load` requests across
/// pump waves for external bundler adapters.
#[derive(Clone)]
pub struct BatchingHost {
    inner: Arc<BatchingHostInner>,
}

impl Default for BatchingHost {
    fn default() -> Self {
        Self::new()
    }
}

impl fmt::Debug for BatchingHost {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("BatchingHost").finish_non_exhaustive()
    }
}

impl BatchingHost {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(BatchingHostInner {
                cache: RwLock::new(CachedModules::default()),
                state: Mutex::new(BatchingState::default()),
                enable_style_transform: AtomicBool::new(false),
            }),
        }
    }

    /// Enable or disable suspending inline stylesheet transforms into host request batches.
    ///
    /// Disabled by default so hosts without a `transformStyle` callback avoid extra pump waves.
    pub fn set_style_transform_enabled(&self, enabled: bool) {
        self.inner
            .enable_style_transform
            .store(enabled, Ordering::Relaxed);
    }

    /// Whether inline stylesheet transforms suspend into host request batches.
    pub fn style_transform_enabled(&self) -> bool {
        self.inner.enable_style_transform.load(Ordering::Relaxed)
    }

    /// Seed or update proactive file contents (from `virtualFiles` or `updateFileContent`).
    pub fn upsert_overlay(&self, id: ModuleId, code: Arc<str>, format: Option<ModuleFormat>) {
        let mut cache = self.inner.cache.write().unwrap();
        cache.inline_code.remove(&id);
        let effective_format = format.or_else(|| cache.overlay.get(&id).and_then(|m| m.format));
        cache.overlay.insert(
            id,
            OverlayEntry {
                code,
                format: effective_format,
            },
        );
    }

    /// Drop proactive or inline-resolved file contents for `id` on file invalidation.
    pub fn remove_overlay(&self, id: &ModuleId) {
        let mut cache = self.inner.cache.write().unwrap();
        cache.inline_code.remove(id);
        cache.overlay.remove(id);
    }

    /// Whether `id` currently has proactive content in the overlay.
    pub fn has_overlay(&self, id: &ModuleId) -> bool {
        self.inner.cache.read().unwrap().overlay.contains_key(id)
    }

    /// Cached module source text from the proactive overlay or inline resolve cache, if present.
    pub fn cached_module_code(&self, id: &ModuleId) -> Option<Arc<str>> {
        self.inner.cached_raw_code(id)
    }

    /// Drain all requests queued in the current wave into a numbered [`HostRequestBatch`], or
    /// return `None` if no live requests are pending.
    pub fn take_pending_batch(&self) -> Option<HostRequestBatch> {
        let mut state = self.inner.state.lock().unwrap();
        let raw_resolve = std::mem::take(&mut state.queued_resolve);
        let raw_resolve_resource = std::mem::take(&mut state.queued_resolve_resource);
        let raw_load = std::mem::take(&mut state.queued_load);
        let raw_transform_style = std::mem::take(&mut state.queued_transform_style);

        let mut live_resolve = Vec::with_capacity(raw_resolve.len());
        for slot in raw_resolve {
            if slot.tx.is_canceled() {
                if state
                    .in_flight_resolve
                    .get(&slot.key)
                    .is_some_and(|(id, _)| *id == slot.id)
                {
                    state.in_flight_resolve.remove(&slot.key);
                }
            } else {
                live_resolve.push(slot);
            }
        }

        let mut live_resolve_resource = Vec::with_capacity(raw_resolve_resource.len());
        for slot in raw_resolve_resource {
            if slot.tx.is_canceled() {
                if state
                    .in_flight_resolve_resource
                    .get(&slot.key)
                    .is_some_and(|(id, _)| *id == slot.id)
                {
                    state.in_flight_resolve_resource.remove(&slot.key);
                }
            } else {
                live_resolve_resource.push(slot);
            }
        }

        let mut live_load = Vec::with_capacity(raw_load.len());
        for slot in raw_load {
            if slot.tx.is_canceled() {
                if state
                    .in_flight_load
                    .get(&slot.key)
                    .is_some_and(|(id, _)| *id == slot.id)
                {
                    state.in_flight_load.remove(&slot.key);
                }
            } else {
                live_load.push(slot);
            }
        }

        let mut live_transform_style = Vec::with_capacity(raw_transform_style.len());
        for slot in raw_transform_style {
            if slot.tx.is_canceled() {
                if state
                    .in_flight_transform_style
                    .get(&slot.key)
                    .is_some_and(|(id, _)| *id == slot.id)
                {
                    state.in_flight_transform_style.remove(&slot.key);
                }
            } else {
                live_transform_style.push(slot);
            }
        }

        if live_resolve.is_empty()
            && live_resolve_resource.is_empty()
            && live_load.is_empty()
            && live_transform_style.is_empty()
        {
            return None;
        }

        let id = state.next_batch_id;
        state.next_batch_id += 1;

        let wire_resolve = live_resolve
            .iter()
            .map(|slot| WireResolveRequest::from(&slot.key))
            .collect();
        let wire_resolve_resource = live_resolve_resource
            .iter()
            .map(|slot| slot.key.clone())
            .collect();
        let wire_load = live_load
            .iter()
            .map(|slot| WireLoadRequest {
                id: slot.key.id.clone(),
                kind: slot.key.kind,
                external: slot.key.external,
            })
            .collect();
        let wire_transform_style = live_transform_style
            .iter()
            .map(|slot| slot.key.clone())
            .collect();

        state.active_batches.insert(
            id,
            InFlightBatch {
                resolve: live_resolve,
                resolve_resource: live_resolve_resource,
                load: live_load,
                transform_style: live_transform_style,
            },
        );

        Some(HostRequestBatch {
            id,
            resolve: wire_resolve,
            resolve_resource: wire_resolve_resource,
            load: wire_load,
            transform_style: wire_transform_style,
        })
    }

    /// Fulfil an active request batch with results from the host adapter.
    ///
    /// Results arriving for an unknown or cancelled `batch_id` are ignored (`Ok(())`).
    pub fn provide_results(&self, batch_id: u32, results: HostBatchResults) -> Result<(), String> {
        let in_flight = {
            let mut state = self.inner.state.lock().unwrap();
            let Some(expected) = state.active_batches.get(&batch_id) else {
                return Ok(());
            };
            if results.resolve.len() != expected.resolve.len() {
                return Err(format!(
                    "host batch {batch_id} expected {} resolve results, got {}",
                    expected.resolve.len(),
                    results.resolve.len()
                ));
            }
            if results.resolve_resource.len() != expected.resolve_resource.len() {
                return Err(format!(
                    "host batch {batch_id} expected {} resolveResource results, got {}",
                    expected.resolve_resource.len(),
                    results.resolve_resource.len()
                ));
            }
            if results.load.len() != expected.load.len() {
                return Err(format!(
                    "host batch {batch_id} expected {} load results, got {}",
                    expected.load.len(),
                    results.load.len()
                ));
            }
            if results.transform_style.len() != expected.transform_style.len() {
                return Err(format!(
                    "host batch {batch_id} expected {} transformStyle results, got {}",
                    expected.transform_style.len(),
                    results.transform_style.len()
                ));
            }
            let batch = state.active_batches.remove(&batch_id).unwrap();
            for slot in &batch.resolve {
                if state
                    .in_flight_resolve
                    .get(&slot.key)
                    .is_some_and(|(id, _)| *id == slot.id)
                {
                    state.in_flight_resolve.remove(&slot.key);
                }
            }
            for slot in &batch.resolve_resource {
                if state
                    .in_flight_resolve_resource
                    .get(&slot.key)
                    .is_some_and(|(id, _)| *id == slot.id)
                {
                    state.in_flight_resolve_resource.remove(&slot.key);
                }
            }
            for slot in &batch.load {
                if state
                    .in_flight_load
                    .get(&slot.key)
                    .is_some_and(|(id, _)| *id == slot.id)
                {
                    state.in_flight_load.remove(&slot.key);
                }
            }
            for slot in &batch.transform_style {
                if state
                    .in_flight_transform_style
                    .get(&slot.key)
                    .is_some_and(|(id, _)| *id == slot.id)
                {
                    state.in_flight_transform_style.remove(&slot.key);
                }
            }
            batch
        };

        for (slot, item) in in_flight.resolve.into_iter().zip(results.resolve) {
            let outcome = match item {
                None => Ok(None),
                Some(WireSlotOutcome::Error { error }) => Err(HostError::new(error)),
                Some(WireSlotOutcome::Ok(res)) => {
                    if let Some(text) = res.code {
                        let mut cache = self.inner.cache.write().unwrap();
                        let key = cache_key(&res.id, res.id_kind);
                        if !cache.overlay.contains_key(&key) {
                            cache.inline_code.insert(key, Arc::from(text));
                        }
                    }
                    Ok(Some(ResolvedModule {
                        id: res.id,
                        id_kind: res.id_kind,
                        format: res.format,
                        external: res.external,
                    }))
                }
            };
            let _ = slot.tx.send(outcome);
        }

        for (slot, item) in in_flight
            .resolve_resource
            .into_iter()
            .zip(results.resolve_resource)
        {
            let outcome = match item {
                None => Ok(None),
                Some(WireSlotOutcome::Error { error }) => Err(HostError::new(error)),
                Some(WireSlotOutcome::Ok(res)) => {
                    // Proactive overlay content wins over inline `ResourceResolveResult.code`.
                    let code = self
                        .inner
                        .lookup_overlay_code(&res.id, res.id_kind)
                        .or_else(|| res.code.map(Arc::from));
                    Ok(Some(ResolvedResourceId {
                        id: res.id,
                        id_kind: res.id_kind,
                        code,
                    }))
                }
            };
            let _ = slot.tx.send(outcome);
        }

        for (slot, item) in in_flight.load.into_iter().zip(results.load) {
            let kind = slot.key.kind;
            let outcome = match item {
                None => Ok(None),
                Some(WireSlotOutcome::Error { error }) => Err(HostError::new(error)),
                Some(WireSlotOutcome::Ok(res)) => match kind {
                    LoadKind::Template | LoadKind::Style => {
                        Ok(Some(strip_resource_bom(Arc::from(res.code))))
                    }
                    LoadKind::Module => Ok(Some(LoadedModule {
                        code: Arc::from(res.code),
                        format: res.format,
                    })),
                },
            };
            let _ = slot.tx.send(outcome);
        }

        for (slot, item) in in_flight
            .transform_style
            .into_iter()
            .zip(results.transform_style)
        {
            let outcome = match item {
                None => Ok(TransformedStyle {
                    code: slot.key.data,
                }),
                Some(WireSlotOutcome::Error { error }) => Err(HostError::new(error)),
                Some(WireSlotOutcome::Ok(res)) => Ok(TransformedStyle { code: res.code }),
            };
            let _ = slot.tx.send(outcome);
        }

        Ok(())
    }
}

impl AnalysisHost for BatchingHost {
    fn resolve(&self, req: ResolveRequest) -> HostFuture<ResolveOutcome> {
        let inner = Arc::clone(&self.inner);
        async move {
            loop {
                let rx = inner.enqueue_or_join_resolve(&req);
                match rx.await {
                    Ok(outcome) => return outcome,
                    Err(_) => continue,
                }
            }
        }
        .boxed()
    }

    fn load(&self, id: &ModuleId, kind: LoadKind, external: bool) -> HostFuture<LoadOutcome> {
        if let Some(cached) = self.inner.lookup_cached_load(id, kind) {
            return futures::future::ready(cached).boxed();
        }
        let inner = Arc::clone(&self.inner);
        let key = LoadLookupKey {
            id: id.clone(),
            kind,
            external,
        };
        async move {
            loop {
                if let Some(cached) = inner.lookup_cached_load(&key.id, key.kind) {
                    return cached;
                }
                let rx = inner.enqueue_or_join_load(&key);
                match rx.await {
                    Ok(outcome) => return outcome,
                    Err(_) => continue,
                }
            }
        }
        .boxed()
    }

    /// Always forwards to the host through a `resolveResource` slot. When the JavaScript
    /// `AnalyzerHost` does not implement `resolveResource`, lowering the URL to `resolve` is the
    /// adapter's job (`resolveResourcesViaResolveFallback` in `src/analyzer_wasm.ts`), so any
    /// other embedder of `BatchingHost` has to answer these slots itself.
    fn resolve_resource(
        &self,
        containing: &ModuleId,
        url: &str,
        kind: ResourceKind,
    ) -> HostFuture<Result<Option<ResolvedResourceId>, HostError>> {
        if url.is_empty() {
            return futures::future::ready(Ok(None)).boxed();
        }
        let inner = Arc::clone(&self.inner);
        let req = WireResourceRequest {
            containing_file: containing.clone(),
            url: url.to_owned(),
            kind,
        };
        async move {
            loop {
                let rx = inner.enqueue_or_join_resolve_resource(&req);
                match rx.await {
                    Ok(outcome) => return outcome,
                    Err(_) => continue,
                }
            }
        }
        .boxed()
    }

    fn transform_style(
        &self,
        req: StyleTransformRequest,
    ) -> HostFuture<Result<TransformedStyle, HostError>> {
        if !self.style_transform_enabled() {
            return futures::future::ready(Ok(TransformedStyle { code: req.data })).boxed();
        }
        let inner = Arc::clone(&self.inner);
        async move {
            loop {
                let rx = inner.enqueue_or_join_transform_style(&req);
                match rx.await {
                    Ok(outcome) => return outcome,
                    Err(_) => continue,
                }
            }
        }
        .boxed()
    }

    fn is_synchronous(&self) -> bool {
        false
    }

    fn has_overlay(&self, id: &ModuleId) -> bool {
        BatchingHost::has_overlay(self, id)
    }

    fn clear_cache(&self) {
        self.inner.cache.write().unwrap().inline_code.clear();
    }

    fn cancel_pending(&self) {
        let mut state = self.inner.state.lock().unwrap();
        state.queued_resolve.clear();
        state.queued_resolve_resource.clear();
        state.queued_load.clear();
        state.queued_transform_style.clear();
        state.in_flight_resolve.clear();
        state.in_flight_resolve_resource.clear();
        state.in_flight_load.clear();
        state.in_flight_transform_style.clear();
        state.active_batches.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::executor::LocalPool;
    use futures::task::LocalSpawnExt;
    use std::cell::RefCell;
    use std::rc::Rc;

    /// Poll `fut` once without consuming it, returning its output if it is ready.
    fn poll_once<T>(fut: &mut HostFuture<T>) -> Option<T> {
        let waker = futures::task::noop_waker();
        let mut cx = std::task::Context::from_waker(&waker);
        match fut.as_mut().poll(&mut cx) {
            std::task::Poll::Ready(value) => Some(value),
            std::task::Poll::Pending => None,
        }
    }

    #[test]
    fn test_batching_host_dedupes_in_flight_requests_within_and_across_waves() {
        let host = BatchingHost::new();
        assert!(!host.is_synchronous());

        let mut pool = LocalPool::new();
        let spawner = pool.spawner();

        let r1 = Rc::new(RefCell::new(None));
        let r2 = Rc::new(RefCell::new(None));
        let l1 = Rc::new(RefCell::new(None));
        let l2 = Rc::new(RefCell::new(None));

        let req = ResolveRequest::new("/app/main.ts", "./dep", ImportKind::Static);
        let dep_id = ModuleId::from("/app/dep.ts");

        {
            let h = host.clone();
            let req = req.clone();
            let out = Rc::clone(&r1);
            spawner
                .spawn_local(async move {
                    *out.borrow_mut() = Some(h.resolve(req).await);
                })
                .unwrap();
        }
        {
            let h = host.clone();
            let req = req.clone();
            let out = Rc::clone(&r2);
            spawner
                .spawn_local(async move {
                    *out.borrow_mut() = Some(h.resolve(req).await);
                })
                .unwrap();
        }
        {
            let h = host.clone();
            let id = dep_id.clone();
            let out = Rc::clone(&l1);
            spawner
                .spawn_local(async move {
                    *out.borrow_mut() = Some(h.load(&id, LoadKind::Module, false).await);
                })
                .unwrap();
        }
        {
            let h = host.clone();
            let id = dep_id.clone();
            let out = Rc::clone(&l2);
            spawner
                .spawn_local(async move {
                    *out.borrow_mut() = Some(h.load(&id, LoadKind::Module, false).await);
                })
                .unwrap();
        }

        pool.run_until_stalled();

        let batch = host.take_pending_batch().expect("expected batch 1");
        assert_eq!(batch.id, 1);
        assert_eq!(batch.resolve.len(), 1);
        assert_eq!(batch.load.len(), 1);
        assert!(host.take_pending_batch().is_none());

        // A third caller joining while batch 1 is still active shares batch 1's slot instead of
        // emitting a duplicate request in batch 2.
        let r3 = Rc::new(RefCell::new(None));
        {
            let h = host.clone();
            let req = req.clone();
            let out = Rc::clone(&r3);
            spawner
                .spawn_local(async move {
                    *out.borrow_mut() = Some(h.resolve(req).await);
                })
                .unwrap();
        }
        pool.run_until_stalled();
        assert!(host.take_pending_batch().is_none());

        host.provide_results(
            batch.id,
            HostBatchResults {
                resolve: vec![Some(WireSlotOutcome::Ok(WireResolveResult {
                    id: dep_id.clone(),
                    id_kind: IdKind::Path,
                    format: Some(ModuleFormat::Ts),
                    external: false,
                    code: None,
                }))],
                load: vec![Some(WireSlotOutcome::Ok(WireLoadResult {
                    code: "export const X = 1;".to_string(),
                    format: Some(ModuleFormat::Ts),
                }))],
                ..Default::default()
            },
        )
        .unwrap();

        pool.run_until_stalled();

        for slot in [&r1, &r2, &r3] {
            let settled = slot.borrow();
            let resolved = settled
                .as_ref()
                .expect("settled")
                .as_ref()
                .expect("ok")
                .as_ref()
                .expect("some");
            assert_eq!(resolved.id, dep_id);
        }
        for slot in [&l1, &l2] {
            let settled = slot.borrow();
            let loaded = settled
                .as_ref()
                .expect("settled")
                .as_ref()
                .expect("ok")
                .as_ref()
                .expect("some");
            assert_eq!(loaded.code.as_ref(), "export const X = 1;");
        }
    }

    #[test]
    fn test_batching_host_error_slots_cancellation_and_late_results() {
        let host = BatchingHost::new();
        let mut pool = LocalPool::new();
        let spawner = pool.spawner();

        let err_out = Rc::new(RefCell::new(None));
        {
            let h = host.clone();
            let out = Rc::clone(&err_out);
            spawner
                .spawn_local(async move {
                    let req = ResolveRequest::new("/app/a.ts", "./broken", ImportKind::Static);
                    *out.borrow_mut() = Some(h.resolve(req).await);
                })
                .unwrap();
        }

        pool.run_until_stalled();
        let batch1 = host.take_pending_batch().expect("batch 1");
        let results: HostBatchResults =
            serde_json::from_str(r#"{"resolve":[{"error":"plugin failed"}],"load":[]}"#).unwrap();
        host.provide_results(batch1.id, results).unwrap();
        pool.run_until_stalled();

        assert_eq!(
            *err_out.borrow(),
            Some(Err(HostError::new("plugin failed")))
        );

        // Start a second wave, cancel mid-wave, and verify late results for the cancelled batch ID
        // are ignored while subsequent batches advance monotonically.
        let (cancel_tx, cancel_rx) = oneshot::channel::<()>();
        {
            let h = host.clone();
            spawner
                .spawn_local(async move {
                    let fut = h.load(&ModuleId::from("/app/slow.ts"), LoadKind::Module, false);
                    futures::pin_mut!(fut);
                    let _ = futures::future::select(fut, cancel_rx).await;
                })
                .unwrap();
        }
        pool.run_until_stalled();
        let batch2 = host.take_pending_batch().expect("batch 2");
        assert_eq!(batch2.id, 2);

        let _ = cancel_tx.send(());
        pool.run_until_stalled();
        host.cancel_pending();

        // Late results for batch 2 (even with wrong length) are ignored because batch 2 is gone.
        host.provide_results(batch2.id, HostBatchResults::default())
            .expect("late batch results must be ignored");

        let fresh_out = Rc::new(RefCell::new(None));
        {
            let h = host.clone();
            let out = Rc::clone(&fresh_out);
            spawner
                .spawn_local(async move {
                    let id = ModuleId::from("/app/next.ts");
                    *out.borrow_mut() = Some(h.load(&id, LoadKind::Module, true).await);
                })
                .unwrap();
        }
        pool.run_until_stalled();
        let batch3 = host.take_pending_batch().expect("batch 3");
        assert_eq!(batch3.id, 3);
        assert!(batch3.load[0].external);
    }

    #[test]
    fn test_batching_host_inline_resolve_code_and_overlay_skip_load_round_trip() {
        let host = BatchingHost::new();
        let overlay_id = ModuleId::from("/app/overlay.ts");
        host.upsert_overlay(
            overlay_id.clone(),
            Arc::from("export const OVERLAY = true;"),
            Some(ModuleFormat::Ts),
        );

        // Overlay loads complete immediately on first poll without queuing a load batch.
        let immediate = host
            .load(&overlay_id, LoadKind::Module, false)
            .now_or_never()
            .expect("overlay load must resolve immediately")
            .unwrap()
            .unwrap();
        assert_eq!(immediate.code.as_ref(), "export const OVERLAY = true;");
        assert!(host.take_pending_batch().is_none());

        // Inline `code` on a `ResolveResult` also satisfies the subsequent `load` without a batch.
        let mut pool = LocalPool::new();
        let spawner = pool.spawner();
        let inline_id = ModuleId::from("/app/inline.ts");
        let loaded_out = Rc::new(RefCell::new(None));
        {
            let h = host.clone();
            let out = Rc::clone(&loaded_out);
            spawner
                .spawn_local(async move {
                    let req = ResolveRequest::new(
                        "/app/overlay.ts",
                        "./inline",
                        ImportKind::Static,
                    );
                    let resolved = h.resolve(req).await.unwrap().unwrap();
                    let loaded = h.load(&resolved.id, LoadKind::Module, false).await;
                    *out.borrow_mut() = Some(loaded);
                })
                .unwrap();
        }
        pool.run_until_stalled();
        let batch = host.take_pending_batch().expect("resolve batch");
        assert_eq!(batch.resolve.len(), 1);
        assert!(batch.load.is_empty());

        host.provide_results(
            batch.id,
            HostBatchResults {
                resolve: vec![Some(WireSlotOutcome::Ok(WireResolveResult {
                    id: inline_id.clone(),
                    id_kind: IdKind::Path,
                    format: Some(ModuleFormat::Ts),
                    external: false,
                    code: Some("export const INLINE = 42;".to_string()),
                }))],
                ..Default::default()
            },
        )
        .unwrap();
        pool.run_until_stalled();

        // No second `load` batch was queued!
        assert!(host.take_pending_batch().is_none());
        let loaded = loaded_out
            .borrow()
            .as_ref()
            .unwrap()
            .as_ref()
            .unwrap()
            .as_ref()
            .unwrap()
            .clone();
        assert_eq!(loaded.code.as_ref(), "export const INLINE = 42;");

        // Invalidating `inline_id` clears the inline cache so a live load queues a host batch.
        host.remove_overlay(&inline_id);
        {
            let h = host.clone();
            let id = inline_id.clone();
            spawner
                .spawn_local(async move {
                    let _ = h.load(&id, LoadKind::Module, false).await;
                })
                .unwrap();
        }
        pool.run_until_stalled();
        assert!(host.take_pending_batch().is_some());
    }

    #[test]
    fn test_batching_host_skips_dropped_requests_before_batch_drain() {
        let host = BatchingHost::new();

        // `.now_or_never()` polls once (queuing a slot) and immediately drops the future.
        assert!(host
            .resolve(ResolveRequest::new(
                "/app/a.ts",
                "./dropped",
                ImportKind::Static,
            ))
            .now_or_never()
            .is_none());
        assert!(host
            .resolve_resource(
                &ModuleId::from("/app/a.ts"),
                "./dropped.html",
                ResourceKind::Template,
            )
            .now_or_never()
            .is_none());
        assert!(host
            .load(&ModuleId::from("/app/dropped.ts"), LoadKind::Module, false)
            .now_or_never()
            .is_none());

        // Dropped futures must not emit dead wire requests.
        assert!(host.take_pending_batch().is_none());
    }

    #[test]
    fn test_batching_host_resource_overlays_normalize_path_ids_but_not_virtual_ids() {
        let host = BatchingHost::new();
        host.upsert_overlay(
            ModuleId::from("/app/cmp.html"),
            Arc::from("<p>overlay</p>"),
            None,
        );
        host.upsert_overlay(
            ModuleId::from("\0virtual:/app/cmp.css"),
            Arc::from(".overlay {}"),
            None,
        );

        let containing = ModuleId::from("/app/cmp.ts");
        let mut path_fut = host.resolve_resource(&containing, "./cmp.html", ResourceKind::Template);
        let mut virt_fut = host.resolve_resource(&containing, "./cmp.css", ResourceKind::Style);
        assert!(poll_once(&mut path_fut).is_none());
        assert!(poll_once(&mut virt_fut).is_none());

        let batch = host.take_pending_batch().expect("resource batch");
        assert_eq!(batch.resolve_resource.len(), 2);
        host.provide_results(
            batch.id,
            HostBatchResults {
                resolve_resource: vec![
                    Some(WireSlotOutcome::Ok(WireResourceResolveResult {
                        id: ModuleId::from("/app/./cmp.html"),
                        id_kind: IdKind::Path,
                        code: None,
                    })),
                    Some(WireSlotOutcome::Ok(WireResourceResolveResult {
                        id: ModuleId::from("\0virtual:/app/./cmp.css"),
                        id_kind: IdKind::Virtual,
                        code: None,
                    })),
                ],
                ..Default::default()
            },
        )
        .unwrap();

        // A path ID matches the overlay registered under its structurally normalized form.
        let path_res = poll_once(&mut path_fut).unwrap().unwrap().unwrap();
        assert_eq!(path_res.code.as_deref(), Some("<p>overlay</p>"));

        // A virtual ID is opaque: it only matches an overlay registered verbatim, both when the
        // resolution settles and when the resource is then loaded.
        let virt_res = poll_once(&mut virt_fut).unwrap().unwrap().unwrap();
        assert!(virt_res.code.is_none());
        let mut virt_load = host.load(&virt_res.id, LoadKind::Style, false);
        assert!(poll_once(&mut virt_load).is_none());
        let load_batch = host
            .take_pending_batch()
            .expect("virtual resource load batch");
        assert_eq!(load_batch.load.len(), 1);
        assert_eq!(load_batch.load[0].id, virt_res.id);
    }

    #[test]
    fn test_batching_host_overlay_wins_over_inline_code_and_retains_external() {
        let host = BatchingHost::new();
        let mut pool = LocalPool::new();
        let spawner = pool.spawner();

        // 1. Proactive overlay beats stale inline `code` returned by `resolveResource` (and
        //    concurrent identical `(containing, url, kind)` requests deduplicate to one slot).
        let tpl_id = ModuleId::from("/app/cmp.html");
        host.upsert_overlay(tpl_id.clone(), Arc::from("<p>edited</p>"), None);

        let res_out_1 = Rc::new(RefCell::new(None));
        let res_out_2 = Rc::new(RefCell::new(None));
        for out in [Rc::clone(&res_out_1), Rc::clone(&res_out_2)] {
            let h = host.clone();
            spawner
                .spawn_local(async move {
                    let resolved = h
                        .resolve_resource(
                            &ModuleId::from("/app/cmp.ts"),
                            "./cmp.html",
                            ResourceKind::Template,
                        )
                        .await;
                    *out.borrow_mut() = Some(resolved);
                })
                .unwrap();
        }
        pool.run_until_stalled();
        let batch1 = host.take_pending_batch().expect("batch 1");
        assert!(batch1.resolve.is_empty());
        assert_eq!(batch1.resolve_resource.len(), 1);
        assert_eq!(batch1.resolve_resource[0].url, "./cmp.html");
        assert_eq!(batch1.resolve_resource[0].kind, ResourceKind::Template);
        host.provide_results(
            batch1.id,
            HostBatchResults {
                resolve_resource: vec![Some(WireSlotOutcome::Ok(WireResourceResolveResult {
                    id: tpl_id,
                    id_kind: IdKind::Path,
                    code: Some("<p>stale on disk</p>".to_string()),
                }))],
                ..Default::default()
            },
        )
        .unwrap();
        pool.run_until_stalled();
        for out in [&res_out_1, &res_out_2] {
            let resolved_tpl = out
                .borrow()
                .as_ref()
                .unwrap()
                .as_ref()
                .unwrap()
                .as_ref()
                .unwrap()
                .clone();
            assert_eq!(resolved_tpl.code.as_deref(), Some("<p>edited</p>"));
        }

        // 2. `resolve` format carries forward to `load` when `WireLoadResult.format` is `None`,
        //    and a subsequent `upsert_overlay(..., None)` preserves that format; resource loads
        //    following `resolve_resource` use `external: false` and strip UTF-8 BOM.
        let virt_dts_id = ModuleId::from("\0virtual:types");
        let ext_css_id = ModuleId::from("/node_modules/pkg/theme.css");
        let dts_loaded = Rc::new(RefCell::new(None));
        let css_loaded = Rc::new(RefCell::new(None));
        {
            let h = host.clone();
            let out = Rc::clone(&dts_loaded);
            let virt_id = virt_dts_id.clone();
            spawner
                .spawn_local(async move {
                    let resolved = h
                        .resolve(ResolveRequest::new(
                            "/app/cmp.ts",
                            "virtual:types",
                            ImportKind::Static,
                        ))
                        .await
                        .unwrap()
                        .unwrap();
                    assert_eq!(resolved.id, virt_id);
                    let loaded = h.load(&resolved.id, LoadKind::Module, false).await;
                    *out.borrow_mut() = Some(loaded);
                })
                .unwrap();
        }
        {
            let h = host.clone();
            let out = Rc::clone(&css_loaded);
            spawner
                .spawn_local(async move {
                    let resolved = h
                        .resolve_resource(
                            &ModuleId::from("/app/cmp.ts"),
                            "./theme.css",
                            ResourceKind::Style,
                        )
                        .await
                        .unwrap()
                        .unwrap();
                    let loaded = h.load(&resolved.id, LoadKind::Style, false).await;
                    *out.borrow_mut() = Some(loaded);
                })
                .unwrap();
        }
        pool.run_until_stalled();
        let batch2 = host.take_pending_batch().expect("batch 2");
        assert_eq!(batch2.resolve.len(), 1);
        assert_eq!(batch2.resolve_resource.len(), 1);
        host.provide_results(
            batch2.id,
            HostBatchResults {
                resolve: vec![Some(WireSlotOutcome::Ok(WireResolveResult {
                    id: virt_dts_id.clone(),
                    id_kind: IdKind::Virtual,
                    format: Some(ModuleFormat::Dts),
                    external: false,
                    code: None,
                }))],
                resolve_resource: vec![Some(WireSlotOutcome::Ok(WireResourceResolveResult {
                    id: ext_css_id,
                    id_kind: IdKind::Path,
                    code: None,
                }))],
                ..Default::default()
            },
        )
        .unwrap();
        pool.run_until_stalled();

        let batch3 = host.take_pending_batch().expect("batch 3");
        assert_eq!(batch3.load.len(), 2);
        let style_req = batch3
            .load
            .iter()
            .find(|r| r.kind == LoadKind::Style)
            .expect("style load request");
        assert!(
            !style_req.external,
            "resource loads always request external: false"
        );
        host.provide_results(
            batch3.id,
            HostBatchResults {
                load: vec![
                    Some(WireSlotOutcome::Ok(WireLoadResult {
                        code: "export declare class VirtType {}".to_string(),
                        format: None,
                    })),
                    Some(WireSlotOutcome::Ok(WireLoadResult {
                        code: "\u{feff}.theme { color: blue; }".to_string(),
                        format: None,
                    })),
                ],
                ..Default::default()
            },
        )
        .unwrap();
        pool.run_until_stalled();

        let dts = dts_loaded
            .borrow()
            .as_ref()
            .unwrap()
            .as_ref()
            .unwrap()
            .as_ref()
            .unwrap()
            .clone();
        // `WireLoadResult.format` was `None`, so `LoadedModule.format` stays `None` (allowing
        // `QueryEngine` / `FileIdInterner` to own effective format resolution).
        assert_eq!(dts.format, None);

        let css = css_loaded
            .borrow()
            .as_ref()
            .unwrap()
            .as_ref()
            .unwrap()
            .as_ref()
            .unwrap()
            .clone();
        assert_eq!(css.code.as_ref(), ".theme { color: blue; }");

        // Clearing the host cache drops `inline_code` while keeping proactive overlays intact.
        host.clear_cache();
        host.upsert_overlay(
            virt_dts_id.clone(),
            Arc::from("export declare class VirtType2 {}"),
            None,
        );
        let updated_dts = host
            .load(&virt_dts_id, LoadKind::Module, false)
            .now_or_never()
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(updated_dts.code.as_ref(), "export declare class VirtType2 {}");
        assert_eq!(updated_dts.format, None);
        assert!(host.has_overlay(&virt_dts_id));
    }

    #[test]
    fn batching_host_forwards_load_format_and_prefers_overlay_over_inline_code() {
        let host = BatchingHost::new();

        // `LoadResult.format` is forwarded verbatim without being mutated by `BatchingHost`.
        let override_id = ModuleId::from("/app/override.js");
        let mut l_override = host.load(&override_id, LoadKind::Module, false);
        assert!(poll_once(&mut l_override).is_none());
        let batch = host.take_pending_batch().unwrap();
        host.provide_results(
            batch.id,
            HostBatchResults {
                load: vec![Some(WireSlotOutcome::Ok(WireLoadResult {
                    code: "export const el = <div />;".into(),
                    format: Some(ModuleFormat::Jsx),
                }))],
                ..Default::default()
            },
        )
        .unwrap();
        let loaded = poll_once(&mut l_override).unwrap().unwrap().unwrap();
        assert_eq!(loaded.format, Some(ModuleFormat::Jsx));

        // Inline resolve code serves module loads with `format: None` (so `FileIdInterner`'s
        // `resolved_format` decides without latching `content_format`) and loses to overlays.
        let virt_id = ModuleId::from("\0virtual:inline");
        let mut r_fut = host.resolve(ResolveRequest::new(
            ModuleId::from("/app/main.ts"),
            "virtual:inline",
            ImportKind::Static,
        ));
        assert!(poll_once(&mut r_fut).is_none());
        let b2 = host.take_pending_batch().unwrap();
        host.provide_results(
            b2.id,
            HostBatchResults {
                resolve: vec![Some(WireSlotOutcome::Ok(WireResolveResult {
                    id: virt_id.clone(),
                    id_kind: IdKind::Virtual,
                    format: Some(ModuleFormat::Ts),
                    external: false,
                    code: Some("export const INLINE = 1;".into()),
                }))],
                ..Default::default()
            },
        )
        .unwrap();
        let _ = poll_once(&mut r_fut).unwrap().unwrap().unwrap();

        let from_inline = host
            .load(&virt_id, LoadKind::Module, false)
            .now_or_never()
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(from_inline.code.as_ref(), "export const INLINE = 1;");
        assert_eq!(from_inline.format, None);

        host.upsert_overlay(
            virt_id.clone(),
            Arc::from("export const OVERLAY = 2;"),
            Some(ModuleFormat::Tsx),
        );
        let from_overlay = host
            .load(&virt_id, LoadKind::Module, false)
            .now_or_never()
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(from_overlay.code.as_ref(), "export const OVERLAY = 2;");
        assert_eq!(from_overlay.format, Some(ModuleFormat::Tsx));

        // Removing the overlay drops both overlay and inline cache entries.
        host.remove_overlay(&virt_id);
        assert!(!host.has_overlay(&virt_id));
        assert_eq!(host.cached_module_code(&virt_id), None);
    }

    #[test]
    fn batching_host_normalizes_path_cache_keys_and_keeps_virtual_ids_verbatim() {
        let host = BatchingHost::new();

        // 1. A non-normalized `IdKind::Path` resolution with inline code normalizes its cache key
        //    so canonical lookups from `FileIdInterner` hit it; subsequent resource loads keep
        //    `external: false` rather than inheriting module `external: true`.
        let mut r_path = host.resolve(ResolveRequest::new(
            ModuleId::from("/app/main.ts"),
            "./page.ng",
            ImportKind::Static,
        ));
        assert!(poll_once(&mut r_path).is_none());
        let b1 = host.take_pending_batch().unwrap();
        host.provide_results(
            b1.id,
            HostBatchResults {
                resolve: vec![Some(WireSlotOutcome::Ok(WireResolveResult {
                    id: ModuleId::from("/app/./page.ng"),
                    id_kind: IdKind::Path,
                    format: Some(ModuleFormat::Ts),
                    external: true,
                    code: Some("export class PageCmp {}".into()),
                }))],
                ..Default::default()
            },
        )
        .unwrap();
        let _ = poll_once(&mut r_path).unwrap().unwrap().unwrap();

        let canonical_page = ModuleId::from("/app/page.ng");
        let loaded = host
            .load(&canonical_page, LoadKind::Module, false)
            .now_or_never()
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(loaded.code.as_ref(), "export class PageCmp {}");

        host.clear_cache();
        let mut l_res = host.load(&canonical_page, LoadKind::Template, false);
        assert!(poll_once(&mut l_res).is_none());
        let b2 = host.take_pending_batch().unwrap();
        assert_eq!(b2.load.len(), 1);
        assert!(!b2.load[0].external);
        host.cancel_pending();

        // 2. `resolve_resource` matches a normalized overlay for non-normalized `IdKind::Path`,
        //    while keeping `IdKind::Virtual` IDs containing `./` verbatim.
        let canonical_tpl = ModuleId::from("/app/cmp.html");
        host.upsert_overlay(canonical_tpl, Arc::from("<p>from overlay</p>"), None);
        let virt_tpl = ModuleId::from("\0virtual:./cmp.html");
        host.upsert_overlay(virt_tpl.clone(), Arc::from("<p>virtual overlay</p>"), None);

        let mut rr_path = host.resolve_resource(
            &ModuleId::from("/app/cmp.ts"),
            "./cmp.html",
            ResourceKind::Template,
        );
        let mut rr_virt = host.resolve_resource(
            &ModuleId::from("/app/cmp.ts"),
            "./virt.html",
            ResourceKind::Template,
        );
        assert!(poll_once(&mut rr_path).is_none());
        assert!(poll_once(&mut rr_virt).is_none());
        let b3 = host.take_pending_batch().unwrap();
        assert!(b3.resolve.is_empty());
        assert_eq!(b3.resolve_resource.len(), 2);
        host.provide_results(
            b3.id,
            HostBatchResults {
                resolve_resource: vec![
                    Some(WireSlotOutcome::Ok(WireResourceResolveResult {
                        id: ModuleId::from("/app/./cmp.html"),
                        id_kind: IdKind::Path,
                        code: None,
                    })),
                    Some(WireSlotOutcome::Ok(WireResourceResolveResult {
                        id: virt_tpl.clone(),
                        id_kind: IdKind::Virtual,
                        code: None,
                    })),
                ],
                ..Default::default()
            },
        )
        .unwrap();

        let res_path = poll_once(&mut rr_path).unwrap().unwrap().unwrap();
        assert_eq!(res_path.code.as_deref(), Some("<p>from overlay</p>"));
        let res_virt = poll_once(&mut rr_virt).unwrap().unwrap().unwrap();
        assert_eq!(res_virt.id, virt_tpl);
        assert_eq!(res_virt.code.as_deref(), Some("<p>virtual overlay</p>"));
    }

    #[test]
    fn test_batching_host_module_inline_code_does_not_intercept_resource_load() {
        let host = BatchingHost::new();
        let theme_id = ModuleId::from("/app/theme.css");

        // `resolve` returns inline JS module code (e.g. from `import './theme.css'`).
        let mut r_fut = host.resolve(ResolveRequest::new(
            ModuleId::from("/app/cmp.ts"),
            "./theme.css",
            ImportKind::Static,
        ));
        assert!(poll_once(&mut r_fut).is_none());
        let b1 = host.take_pending_batch().expect("resolve batch");
        host.provide_results(
            b1.id,
            HostBatchResults {
                resolve: vec![Some(WireSlotOutcome::Ok(WireResolveResult {
                    id: theme_id.clone(),
                    id_kind: IdKind::Path,
                    format: Some(ModuleFormat::Js),
                    external: false,
                    code: Some("export default '.a {}';".to_string()),
                }))],
                ..Default::default()
            },
        )
        .unwrap();
        assert!(poll_once(&mut r_fut).unwrap().unwrap().is_some());

        // A `LoadKind::Module` load uses the cached inline JS code without a host round-trip.
        let mut mod_load = host.load(&theme_id, LoadKind::Module, false);
        let mod_res = poll_once(&mut mod_load).unwrap().unwrap().unwrap();
        assert_eq!(mod_res.code.as_ref(), "export default '.a {}';");
        assert!(host.take_pending_batch().is_none());

        // A `LoadKind::Style` load for the same ID must bypass `inline_code` and ask the host.
        let mut style_load = host.load(&theme_id, LoadKind::Style, false);
        assert!(poll_once(&mut style_load).is_none());
        let b2 = host
            .take_pending_batch()
            .expect("style load must reach the host");
        assert_eq!(b2.load.len(), 1);
        assert_eq!(b2.load[0].id, theme_id);
        assert_eq!(b2.load[0].kind, LoadKind::Style);
        host.provide_results(
            b2.id,
            HostBatchResults {
                load: vec![Some(WireSlotOutcome::Ok(WireLoadResult {
                    code: ".a { color: green; }".to_string(),
                    format: None,
                }))],
                ..Default::default()
            },
        )
        .unwrap();
        let style_res = poll_once(&mut style_load).unwrap().unwrap().unwrap();
        assert_eq!(style_res.code.as_ref(), ".a { color: green; }");
    }

    #[test]
    fn test_batching_host_transform_style_disabled_passes_through_without_wave() {
        let host = BatchingHost::new();
        assert!(!host.style_transform_enabled());

        let req = StyleTransformRequest {
            containing_file: ModuleId::from("/app/app.ts"),
            class_name: "AppComponent".to_string(),
            index: 0,
            origin: crate::host::StyleOrigin::Component,
            resource_path: None,
            data: ".a { color: red; }".to_string(),
        };
        let mut fut = host.transform_style(req);
        let res = poll_once(&mut fut)
            .expect("disabled transform_style must complete synchronously")
            .unwrap();
        assert_eq!(res.code, ".a { color: red; }");
        assert!(host.take_pending_batch().is_none());
    }

    #[test]
    fn test_batching_host_transform_style_batches_dedupes_passthrough_and_errors() {
        let host = BatchingHost::new();
        host.set_style_transform_enabled(true);

        let req_same = StyleTransformRequest {
            containing_file: ModuleId::from("/app/app.ts"),
            class_name: "AppComponent".to_string(),
            index: 0,
            origin: crate::host::StyleOrigin::Component,
            resource_path: None,
            data: "$c: red; .a { color: $c; }".to_string(),
        };
        let req_passthrough = StyleTransformRequest {
            containing_file: ModuleId::from("/app/app.ts"),
            class_name: "AppComponent".to_string(),
            index: 1,
            origin: crate::host::StyleOrigin::External,
            resource_path: Some(ModuleId::from("/app/app.scss")),
            data: ".keep { display: block; }".to_string(),
        };
        let req_err = StyleTransformRequest {
            containing_file: ModuleId::from("/app/app.html"),
            class_name: "AppComponent".to_string(),
            index: 0,
            origin: crate::host::StyleOrigin::Template,
            resource_path: None,
            data: "@bad {}".to_string(),
        };

        let mut f1 = host.transform_style(req_same.clone());
        let mut f2 = host.transform_style(req_same);
        let mut f3 = host.transform_style(req_passthrough);
        let mut f4 = host.transform_style(req_err);

        assert!(poll_once(&mut f1).is_none());
        assert!(poll_once(&mut f2).is_none());
        assert!(poll_once(&mut f3).is_none());
        assert!(poll_once(&mut f4).is_none());

        let batch = host
            .take_pending_batch()
            .expect("transformStyle batch pending");
        assert_eq!(batch.transform_style.len(), 3, "identical requests deduplicate");
        assert_eq!(
            batch.transform_style[0].origin,
            crate::host::InlineStyleOrigin::Component
        );
        assert_eq!(
            batch.transform_style[2].origin,
            crate::host::InlineStyleOrigin::Template
        );

        host.provide_results(
            batch.id,
            HostBatchResults {
                transform_style: vec![
                    Some(WireSlotOutcome::Ok(WireStyleTransformResult {
                        code: ".a { color: red; }".to_string(),
                    })),
                    None,
                    Some(WireSlotOutcome::Error {
                        error: "sass syntax error".to_string(),
                    }),
                ],
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(poll_once(&mut f1).unwrap().unwrap().code, ".a { color: red; }");
        assert_eq!(poll_once(&mut f2).unwrap().unwrap().code, ".a { color: red; }");
        assert_eq!(
            poll_once(&mut f3).unwrap().unwrap().code,
            ".keep { display: block; }"
        );
        assert_eq!(
            poll_once(&mut f4).unwrap().unwrap_err().message,
            "sass syntax error"
        );
    }
}
