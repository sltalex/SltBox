pub use tauri_shim_macros::command;

use serde::Serialize;
use std::any::{Any, TypeId};
use std::collections::HashMap;
use std::fmt;
use std::future::Future;
use std::ops::Deref;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{mpsc, Arc, Mutex, RwLock};
use std::task::{Context, Poll};

#[derive(Debug, Clone)]
pub struct Error(pub String);

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

impl From<String> for Error {
    fn from(s: String) -> Self {
        Self(s)
    }
}

impl From<&str> for Error {
    fn from(s: &str) -> Self {
        Self(s.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct PhysicalPosition<T> {
    pub x: T,
    pub y: T,
}

impl<T> PhysicalPosition<T> {
    pub fn new(x: T, y: T) -> Self {
        Self { x, y }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct PhysicalSize<T> {
    pub width: T,
    pub height: T,
}

impl<T> PhysicalSize<T> {
    pub fn new(width: T, height: T) -> Self {
        Self { width, height }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct LogicalSize<T> {
    pub width: T,
    pub height: T,
}

impl<T> LogicalSize<T> {
    pub fn new(width: T, height: T) -> Self {
        Self { width, height }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Size {
    Physical(PhysicalSize<u32>),
    Logical(LogicalSize<f64>),
}

impl From<PhysicalSize<u32>> for Size {
    fn from(size: PhysicalSize<u32>) -> Self {
        Self::Physical(size)
    }
}

impl From<LogicalSize<f64>> for Size {
    fn from(size: LogicalSize<f64>) -> Self {
        Self::Logical(size)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PhysicalRect {
    pub position: PhysicalPosition<i32>,
    pub size: PhysicalSize<u32>,
}

#[derive(Debug, Clone)]
pub struct Monitor {
    pub position: PhysicalPosition<i32>,
    pub size: PhysicalSize<u32>,
    pub work_area: PhysicalRect,
    pub scale_factor: f64,
    pub is_primary: bool,
}

impl Monitor {
    pub fn position(&self) -> &PhysicalPosition<i32> {
        &self.position
    }

    pub fn size(&self) -> &PhysicalSize<u32> {
        &self.size
    }

    pub fn work_area(&self) -> &PhysicalRect {
        &self.work_area
    }

    pub fn scale_factor(&self) -> f64 {
        self.scale_factor
    }
}

#[derive(Debug, Clone)]
pub struct Event {
    payload: String,
}

impl Event {
    pub fn new(payload: String) -> Self {
        Self { payload }
    }

    pub fn payload(&self) -> &str {
        &self.payload
    }
}

pub trait Emitter {
    fn emit<S: Serialize>(&self, event: &str, payload: S) -> Result<()>;
    fn emit_to<S: Serialize>(&self, target: &str, event: &str, payload: S) -> Result<()>;
}

pub trait Listener {
    fn listen<F>(&self, event: impl Into<String>, handler: F) -> u32
    where
        F: Fn(Event) + Send + Sync + 'static;
}

pub struct State<'a, T: Send + Sync + 'static>(&'a T);

impl<'a, T: Send + Sync + 'static> State<'a, T> {
    pub fn inner(&self) -> &'a T {
        self.0
    }
}

impl<T: Send + Sync + 'static> Deref for State<'_, T> {
    type Target = T;
    fn deref(&self) -> &Self::Target {
        self.0
    }
}

pub struct Asset {
    pub bytes: Vec<u8>,
    pub mime_type: String,
}

pub type AssetLookupFn = Arc<dyn Fn(&str) -> Option<(Vec<u8>, String)> + Send + Sync>;

pub struct AssetResolver {
    lookup: Option<AssetLookupFn>,
}

impl AssetResolver {
    pub fn get(&self, key: String) -> Option<Asset> {
        let lookup = self.lookup.as_ref()?;
        let (bytes, mime_type) = lookup(&key)?;
        Some(Asset { bytes, mime_type })
    }
}

pub struct PathResolver;

impl PathResolver {
    pub fn app_local_data_dir(&self) -> Result<PathBuf> {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            let trimmed = xdg.trim();
            if !trimmed.is_empty() {
                return Ok(PathBuf::from(trimmed).join("com.kurocat.pet"));
            }
        }
        let home = std::env::var("HOME")
            .map_err(|_| Error("HOME environment variable not set".into()))?;
        Ok(PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("com.kurocat.pet"))
    }
}

pub trait WindowDriver: Send + Sync {
    fn scale_factor(&self, label: &str) -> Result<f64>;
    fn inner_size(&self, label: &str) -> Result<PhysicalSize<u32>>;
    fn outer_size(&self, label: &str) -> Result<PhysicalSize<u32>>;
    fn inner_position(&self, label: &str) -> Result<PhysicalPosition<i32>>;
    fn outer_position(&self, label: &str) -> Result<PhysicalPosition<i32>>;
    fn current_monitor(&self, label: &str) -> Result<Option<Monitor>>;
    fn primary_monitor(&self, label: &str) -> Result<Option<Monitor>>;
    fn available_monitors(&self, label: &str) -> Result<Vec<Monitor>>;
    fn set_size(&self, label: &str, size: PhysicalSize<u32>) -> Result<()>;
    fn set_logical_size(&self, label: &str, size: LogicalSize<f64>) -> Result<()>;
    fn set_position(&self, label: &str, pos: PhysicalPosition<i32>) -> Result<()>;
    fn set_always_on_top(&self, label: &str, on_top: bool) -> Result<()>;
    fn set_opacity(&self, label: &str, opacity: f64) -> Result<()>;
    fn show(&self, label: &str) -> Result<()>;
    fn hide(&self, label: &str) -> Result<()>;
    fn is_visible(&self, label: &str) -> Result<bool>;
    fn set_focus(&self, label: &str) -> Result<()>;
    fn start_dragging(&self, label: &str) -> Result<()>;
    fn destroy(&self, label: &str) -> Result<()>;
    fn exists(&self, label: &str) -> bool;
}

#[derive(Clone)]
pub struct WebviewWindow {
    label: String,
    app: AppHandle,
    driver: Arc<dyn WindowDriver>,
}

impl WebviewWindow {
    pub fn label(&self) -> &str {
        &self.label
    }

    pub fn app_handle(&self) -> &AppHandle {
        &self.app
    }

    pub fn scale_factor(&self) -> Result<f64> {
        self.driver.scale_factor(&self.label)
    }

    pub fn inner_size(&self) -> Result<PhysicalSize<u32>> {
        self.driver.inner_size(&self.label)
    }

    pub fn outer_size(&self) -> Result<PhysicalSize<u32>> {
        self.driver.outer_size(&self.label)
    }

    pub fn inner_position(&self) -> Result<PhysicalPosition<i32>> {
        self.driver.inner_position(&self.label)
    }

    pub fn outer_position(&self) -> Result<PhysicalPosition<i32>> {
        self.driver.outer_position(&self.label)
    }

    pub fn current_monitor(&self) -> Result<Option<Monitor>> {
        self.driver.current_monitor(&self.label)
    }

    pub fn primary_monitor(&self) -> Result<Option<Monitor>> {
        self.driver.primary_monitor(&self.label)
    }

    pub fn available_monitors(&self) -> Result<Vec<Monitor>> {
        self.driver.available_monitors(&self.label)
    }

    pub fn set_size<S: Into<Size>>(&self, size: S) -> Result<()> {
        match size.into() {
            Size::Physical(phys) => self.driver.set_size(&self.label, phys),
            Size::Logical(log) => self.driver.set_logical_size(&self.label, log),
        }
    }

    pub fn set_logical_size(&self, size: LogicalSize<f64>) -> Result<()> {
        self.driver.set_logical_size(&self.label, size)
    }

    pub fn set_position(&self, pos: PhysicalPosition<i32>) -> Result<()> {
        self.driver.set_position(&self.label, pos)
    }

    pub fn set_always_on_top(&self, on_top: bool) -> Result<()> {
        self.driver.set_always_on_top(&self.label, on_top)
    }

    pub fn set_opacity(&self, opacity: f64) -> Result<()> {
        self.driver.set_opacity(&self.label, opacity)
    }

    pub fn show(&self) -> Result<()> {
        self.driver.show(&self.label)
    }

    pub fn hide(&self) -> Result<()> {
        self.driver.hide(&self.label)
    }

    pub fn is_visible(&self) -> Result<bool> {
        self.driver.is_visible(&self.label)
    }

    pub fn set_focus(&self) -> Result<()> {
        self.driver.set_focus(&self.label)
    }

    pub fn start_dragging(&self) -> Result<()> {
        self.driver.start_dragging(&self.label)
    }

    pub fn destroy(&self) -> Result<()> {
        self.driver.destroy(&self.label)
    }
}

impl Emitter for WebviewWindow {
    fn emit<S: Serialize>(&self, event: &str, payload: S) -> Result<()> {
        self.app.emit_to(&self.label, event, payload)
    }

    fn emit_to<S: Serialize>(&self, target: &str, event: &str, payload: S) -> Result<()> {
        self.app.emit_to(target, event, payload)
    }
}

type EmitHook = Arc<dyn Fn(Option<&str>, &str, &str) + Send + Sync>;
type ListenerCb = Arc<dyn Fn(Event) + Send + Sync>;
type MainThreadRunner = Arc<dyn Fn(Box<dyn FnOnce() + Send>) + Send + Sync>;
type ExitHook = Arc<dyn Fn(i32) + Send + Sync>;

struct AppHandleInner {
    states: RwLock<HashMap<TypeId, &'static (dyn Any + Send + Sync)>>,
    emit_hook: RwLock<Option<EmitHook>>,
    listeners: RwLock<HashMap<String, Vec<(u32, ListenerCb)>>>,
    next_listener_id: AtomicU32,
    main_thread_runner: RwLock<Option<MainThreadRunner>>,
    window_driver: RwLock<Option<Arc<dyn WindowDriver>>>,
    asset_lookup: RwLock<Option<AssetLookupFn>>,
    exit_hook: RwLock<Option<ExitHook>>,
}

#[derive(Clone)]
pub struct AppHandle {
    inner: Arc<AppHandleInner>,
}

impl AppHandle {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(AppHandleInner {
                states: RwLock::new(HashMap::new()),
                emit_hook: RwLock::new(None),
                listeners: RwLock::new(HashMap::new()),
                next_listener_id: AtomicU32::new(1),
                main_thread_runner: RwLock::new(None),
                window_driver: RwLock::new(None),
                asset_lookup: RwLock::new(None),
                exit_hook: RwLock::new(None),
            }),
        }
    }

    pub fn set_emit_hook<F>(&self, f: F)
    where
        F: Fn(Option<&str>, &str, &str) + Send + Sync + 'static,
    {
        if let Ok(mut guard) = self.inner.emit_hook.write() {
            *guard = Some(Arc::new(f));
        }
    }

    pub fn set_main_thread_runner<F>(&self, f: F)
    where
        F: Fn(Box<dyn FnOnce() + Send>) + Send + Sync + 'static,
    {
        if let Ok(mut guard) = self.inner.main_thread_runner.write() {
            *guard = Some(Arc::new(f));
        }
    }

    pub fn set_window_driver(&self, driver: Arc<dyn WindowDriver>) {
        if let Ok(mut guard) = self.inner.window_driver.write() {
            *guard = Some(driver);
        }
    }

    pub fn set_asset_lookup<F>(&self, f: F)
    where
        F: Fn(&str) -> Option<(Vec<u8>, String)> + Send + Sync + 'static,
    {
        if let Ok(mut guard) = self.inner.asset_lookup.write() {
            *guard = Some(Arc::new(f));
        }
    }

    pub fn set_exit_hook<F>(&self, f: F)
    where
        F: Fn(i32) + Send + Sync + 'static,
    {
        if let Ok(mut guard) = self.inner.exit_hook.write() {
            *guard = Some(Arc::new(f));
        }
    }

    pub fn run_on_main_thread<F>(&self, f: F) -> Result<()>
    where
        F: FnOnce() + Send + 'static,
    {
        let runner = self
            .inner
            .main_thread_runner
            .read()
            .ok()
            .and_then(|g| g.clone());
        if let Some(runner) = runner {
            runner(Box::new(f));
            Ok(())
        } else {
            f();
            Ok(())
        }
    }

    pub fn exit(&self, code: i32) {
        let hook = self.inner.exit_hook.read().ok().and_then(|g| g.clone());
        if let Some(hook) = hook {
            hook(code);
        } else {
            std::process::exit(code);
        }
    }

    fn dispatch_emit(&self, target: Option<&str>, event: &str, json_payload: String) {
        if let Some(hook) = self.inner.emit_hook.read().ok().and_then(|g| g.clone()) {
            hook(target, event, &json_payload);
        }
        let cbs: Vec<ListenerCb> = self
            .inner
            .listeners
            .read()
            .ok()
            .and_then(|map| map.get(event).map(|v| v.iter().map(|(_, cb)| cb.clone()).collect()))
            .unwrap_or_default();
        if !cbs.is_empty() {
            let ev = Event::new(json_payload);
            for cb in cbs {
                cb(ev.clone());
            }
        }
    }
}

impl Default for AppHandle {
    fn default() -> Self {
        Self::new()
    }
}

impl Emitter for AppHandle {
    fn emit<S: Serialize>(&self, event: &str, payload: S) -> Result<()> {
        let json = serde_json::to_string(&payload).map_err(|e| Error(e.to_string()))?;
        self.dispatch_emit(None, event, json);
        Ok(())
    }

    fn emit_to<S: Serialize>(&self, target: &str, event: &str, payload: S) -> Result<()> {
        let json = serde_json::to_string(&payload).map_err(|e| Error(e.to_string()))?;
        self.dispatch_emit(Some(target), event, json);
        Ok(())
    }
}

impl Listener for AppHandle {
    fn listen<F>(&self, event: impl Into<String>, handler: F) -> u32
    where
        F: Fn(Event) + Send + Sync + 'static,
    {
        let id = self.inner.next_listener_id.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut map) = self.inner.listeners.write() {
            map.entry(event.into())
                .or_default()
                .push((id, Arc::new(handler)));
        }
        id
    }
}

pub trait Manager {
    fn state<T: Send + Sync + 'static>(&self) -> State<'_, T>;
    fn manage<T: Send + Sync + 'static>(&self, state: T) -> bool;
    fn get_webview_window(&self, label: &str) -> Option<WebviewWindow>;
    fn path(&self) -> PathResolver;
    fn asset_resolver(&self) -> AssetResolver;
}

impl Manager for AppHandle {
    fn state<T: Send + Sync + 'static>(&self) -> State<'_, T> {
        let map = self.inner.states.read().expect("states lock poisoned");
        let any_ref = map
            .get(&TypeId::of::<T>())
            .unwrap_or_else(|| panic!("state not managed: {}", std::any::type_name::<T>()));
        let typed = any_ref
            .downcast_ref::<T>()
            .expect("state type mismatch");
        State(typed)
    }

    fn manage<T: Send + Sync + 'static>(&self, state: T) -> bool {
        let mut map = self.inner.states.write().expect("states lock poisoned");
        let tid = TypeId::of::<T>();
        if map.contains_key(&tid) {
            return false;
        }
        let leaked: &'static (dyn Any + Send + Sync) = Box::leak(Box::new(state));
        map.insert(tid, leaked);
        true
    }

    fn get_webview_window(&self, label: &str) -> Option<WebviewWindow> {
        let driver = self.inner.window_driver.read().ok()?.clone()?;
        if !driver.exists(label) {
            return None;
        }
        Some(WebviewWindow {
            label: label.to_string(),
            app: self.clone(),
            driver,
        })
    }

    fn path(&self) -> PathResolver {
        PathResolver
    }

    fn asset_resolver(&self) -> AssetResolver {
        let lookup = self.inner.asset_lookup.read().ok().and_then(|g| g.clone());
        AssetResolver { lookup }
    }
}

pub mod ipc {
    pub struct Response(Vec<u8>);

    impl Response {
        pub fn new(bytes: Vec<u8>) -> Self {
            Self(bytes)
        }

        pub fn into_bytes(self) -> Vec<u8> {
            self.0
        }
    }
}

pub mod async_runtime {
    use super::*;

    pub struct JoinHandle<R> {
        rx: Mutex<mpsc::Receiver<R>>,
    }

    impl<R> Future for JoinHandle<R> {
        type Output = std::result::Result<R, Error>;

        fn poll(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<Self::Output> {
            let rx = self.rx.lock().expect("join handle lock");
            match rx.recv() {
                Ok(v) => Poll::Ready(Ok(v)),
                Err(e) => Poll::Ready(Err(Error(e.to_string()))),
            }
        }
    }

    pub fn spawn_blocking<F, R>(f: F) -> JoinHandle<R>
    where
        F: FnOnce() -> R + Send + 'static,
        R: Send + 'static,
    {
        let (tx, rx) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let res = f();
            let _ = tx.send(res);
        });
        JoinHandle { rx: Mutex::new(rx) }
    }

    /// Minimal single-shot future executor for calling shared `async fn` commands
    /// (such as `obs::load_local_whale_avatar`) without pulling in tokio.
    pub fn block_on<F: Future>(mut fut: F) -> F::Output {
        use std::task::{RawWaker, RawWakerVTable, Waker};
        fn dummy_raw_waker() -> RawWaker {
            fn no_op(_: *const ()) {}
            fn clone(_: *const ()) -> RawWaker {
                dummy_raw_waker()
            }
            static VTABLE: RawWakerVTable = RawWakerVTable::new(clone, no_op, no_op, no_op);
            RawWaker::new(std::ptr::null(), &VTABLE)
        }
        let waker = unsafe { Waker::from_raw(dummy_raw_waker()) };
        let mut cx = Context::from_waker(&waker);
        let mut pinned = unsafe { Pin::new_unchecked(&mut fut) };
        loop {
            match pinned.as_mut().poll(&mut cx) {
                Poll::Ready(out) => return out,
                Poll::Pending => std::thread::yield_now(),
            }
        }
    }
}
