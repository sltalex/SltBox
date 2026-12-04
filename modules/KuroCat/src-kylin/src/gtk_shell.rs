//! Safe Rust wrapper over `gtk_bridge.c` implementing `tauri::WindowDriver`
//! plus GTK main-thread dispatch, XShape silhouette click-through, and 3-tier tray.

use std::collections::HashMap;
use std::ffi::{c_char, c_void, CStr, CString};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use tauri::{
    Error, LogicalSize, Monitor, PhysicalPosition, PhysicalRect, PhysicalSize, Result,
    WindowDriver,
};

pub const WIN_EVENT_FOCUS_OUT: i32 = 1;
pub const WIN_EVENT_CLOSE_REQUESTED: i32 = 2;
pub const WIN_EVENT_DISPLAY_SLEEP: i32 = 3;
pub const WIN_EVENT_DISPLAY_WAKE: i32 = 4;

pub const TRAY_ITEM_NORMAL: i32 = 0;
pub const TRAY_ITEM_CHECK: i32 = 1;
pub const TRAY_ITEM_SEPARATOR: i32 = 2;
pub const TRAY_ITEM_SUBMENU_START: i32 = 3;
pub const TRAY_ITEM_SUBMENU_END: i32 = 4;

#[derive(Clone, Debug)]
pub struct TrayItemSpec {
    pub kind: i32,
    pub id: Option<String>,
    pub label: Option<String>,
    pub checked: bool,
    pub enabled: bool,
}

impl TrayItemSpec {
    pub fn item(id: impl Into<String>, label: impl Into<String>, enabled: bool) -> Self {
        Self {
            kind: TRAY_ITEM_NORMAL,
            id: Some(id.into()),
            label: Some(label.into()),
            checked: false,
            enabled,
        }
    }

    pub fn check(id: impl Into<String>, label: impl Into<String>, checked: bool) -> Self {
        Self {
            kind: TRAY_ITEM_CHECK,
            id: Some(id.into()),
            label: Some(label.into()),
            checked,
            enabled: true,
        }
    }

    pub fn separator() -> Self {
        Self {
            kind: TRAY_ITEM_SEPARATOR,
            id: None,
            label: None,
            checked: false,
            enabled: false,
        }
    }

    pub fn submenu_start(label: impl Into<String>) -> Self {
        Self {
            kind: TRAY_ITEM_SUBMENU_START,
            id: None,
            label: Some(label.into()),
            checked: false,
            enabled: true,
        }
    }

    pub fn submenu_end() -> Self {
        Self {
            kind: TRAY_ITEM_SUBMENU_END,
            id: None,
            label: None,
            checked: false,
            enabled: true,
        }
    }
}

#[derive(Clone, Debug)]
pub struct WindowCreateOptions {
    pub label: String,
    pub title: String,
    pub url: String,
    pub init_script: String,
    pub icon_path: String,
    pub width: i32,
    pub height: i32,
    pub decorated: bool,
    pub resizable: bool,
    pub transparent: bool,
    pub always_on_top: bool,
    pub skip_taskbar: bool,
    pub accept_focus: bool,
    pub initial_visible: bool,
}

#[cfg(target_os = "linux")]
mod ffi {
    use super::*;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    pub struct KuroMonitorInfo {
        pub x: i32,
        pub y: i32,
        pub w: i32,
        pub h: i32,
        pub work_x: i32,
        pub work_y: i32,
        pub work_w: i32,
        pub work_h: i32,
        pub scale_factor: i32,
        pub is_primary: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    pub struct KuroWindowGeom {
        pub x: i32,
        pub y: i32,
        pub w: i32,
        pub h: i32,
        pub scale_factor: i32,
        pub visible: i32,
    }

    #[repr(C)]
    pub struct KuroTrayMenuItemDesc {
        pub kind: i32,
        pub id: *const c_char,
        pub label: *const c_char,
        pub checked: i32,
        pub enabled: i32,
    }

    pub type KuroDispatchFn = unsafe extern "C" fn(*mut c_void);
    pub type KuroWindowEventFn = unsafe extern "C" fn(*const c_char, i32) -> i32;
    pub type KuroTrayActionFn = unsafe extern "C" fn(*const c_char);

    extern "C" {
        pub fn kuro_gtk_init(win_cb: KuroWindowEventFn, tray_cb: KuroTrayActionFn) -> i32;
        pub fn kuro_gtk_dispatch(func: KuroDispatchFn, user_data: *mut c_void);
        pub fn kuro_gtk_run_main();
        pub fn kuro_gtk_quit_main();
        pub fn kuro_webkit_version(maj: *mut u32, min: *mut u32, mic: *mut u32);
        pub fn kuro_trim_memory();
        pub fn kuro_win_create(
            label: *const c_char,
            title: *const c_char,
            url: *const c_char,
            init_script: *const c_char,
            icon_path: *const c_char,
            width: i32,
            height: i32,
            decorated: i32,
            resizable: i32,
            transparent: i32,
            always_on_top: i32,
            skip_taskbar: i32,
            accept_focus: i32,
            initial_visible: i32,
        ) -> *mut c_void;
        pub fn kuro_win_destroy(raw: *mut c_void);
        pub fn kuro_win_show(raw: *mut c_void);
        pub fn kuro_win_hide(raw: *mut c_void);
        pub fn kuro_win_focus(raw: *mut c_void);
        pub fn kuro_win_set_always_on_top(raw: *mut c_void, on_top: i32);
        pub fn kuro_win_set_opacity(raw: *mut c_void, opacity: f64);
        pub fn kuro_win_set_pos_phys(raw: *mut c_void, px: i32, py: i32);
        pub fn kuro_win_set_size_logical(raw: *mut c_void, lw: i32, lh: i32);
        pub fn kuro_win_set_size_phys(raw: *mut c_void, pw: i32, ph: i32);
        pub fn kuro_win_get_geom(raw: *mut c_void, out: *mut KuroWindowGeom);
        pub fn kuro_win_begin_drag(raw: *mut c_void);
        pub fn kuro_get_pointer_button_mask() -> i32;
        pub fn kuro_win_set_input_region(
            raw: *mut c_void,
            mode: i32,
            rects_xywh: *const i32,
            count: i32,
        );
        pub fn kuro_get_monitors(out: *mut KuroMonitorInfo, max_count: i32) -> i32;
        pub fn kuro_win_get_current_monitor(raw: *mut c_void, out: *mut KuroMonitorInfo) -> i32;
        pub fn kuro_tray_init(
            icon_dir: *const c_char,
            icon_name: *const c_char,
            icon_file_path: *const c_char,
            tooltip: *const c_char,
        ) -> i32;
        pub fn kuro_tray_set_menu(
            items: *const KuroTrayMenuItemDesc,
            count: i32,
            tooltip: *const c_char,
        );
    }
}

type WinEventHandler = Arc<dyn Fn(&str, i32) -> bool + Send + Sync>;
type TrayActionHandler = Arc<dyn Fn(&str) + Send + Sync>;

static WIN_EVENT_HANDLER: OnceLock<Mutex<Option<WinEventHandler>>> = OnceLock::new();
static TRAY_ACTION_HANDLER: OnceLock<Mutex<Option<TrayActionHandler>>> = OnceLock::new();

#[cfg(target_os = "linux")]
unsafe extern "C" fn win_event_trampoline(label_ptr: *const c_char, kind: i32) -> i32 {
    if label_ptr.is_null() {
        return 0;
    }
    let label = CStr::from_ptr(label_ptr).to_string_lossy();
    let handler = WIN_EVENT_HANDLER
        .get()
        .and_then(|m| m.lock().ok())
        .and_then(|g| g.clone());
    if let Some(cb) = handler {
        if cb(&label, kind) {
            return 1;
        }
    }
    0
}

#[cfg(target_os = "linux")]
unsafe extern "C" fn tray_action_trampoline(id_ptr: *const c_char) {
    if id_ptr.is_null() {
        return;
    }
    let id = CStr::from_ptr(id_ptr).to_string_lossy().into_owned();
    let handler = TRAY_ACTION_HANDLER
        .get()
        .and_then(|m| m.lock().ok())
        .and_then(|g| g.clone());
    if let Some(cb) = handler {
        // Run tray commands off the GTK menu callback frame to avoid re-entrancy when rebuilding menus.
        std::thread::spawn(move || cb(&id));
    }
}

#[cfg(target_os = "linux")]
unsafe extern "C" fn dispatch_trampoline(raw: *mut c_void) {
    if raw.is_null() {
        return;
    }
    let closure: Box<Box<dyn FnOnce() + Send>> = Box::from_raw(raw as *mut Box<dyn FnOnce() + Send>);
    closure();
}

pub fn dispatch_main_async<F>(f: F)
where
    F: FnOnce() + Send + 'static,
{
    #[cfg(target_os = "linux")]
    unsafe {
        let boxed: Box<Box<dyn FnOnce() + Send>> = Box::new(Box::new(f));
        ffi::kuro_gtk_dispatch(dispatch_trampoline, Box::into_raw(boxed) as *mut c_void);
    }
    #[cfg(not(target_os = "linux"))]
    {
        f();
    }
}

pub fn dispatch_main_sync<F, R>(f: F) -> R
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    let (tx, rx) = mpsc::sync_channel(1);
    dispatch_main_async(move || {
        let _ = tx.send(f());
    });
    rx.recv().expect("GTK main thread dispatch closed")
}

pub fn init_gtk(
    on_window_event: impl Fn(&str, i32) -> bool + Send + Sync + 'static,
    on_tray_action: impl Fn(&str) + Send + Sync + 'static,
) -> std::result::Result<(), String> {
    *WIN_EVENT_HANDLER
        .get_or_init(|| Mutex::new(None))
        .lock()
        .unwrap() = Some(Arc::new(on_window_event));
    *TRAY_ACTION_HANDLER
        .get_or_init(|| Mutex::new(None))
        .lock()
        .unwrap() = Some(Arc::new(on_tray_action));

    #[cfg(target_os = "linux")]
    {
        let ok = unsafe { ffi::kuro_gtk_init(win_event_trampoline, tray_action_trampoline) };
        if ok == 0 {
            return Err(
                "gtk_init_check failed (check DISPLAY / X11 session environment)".to_string(),
            );
        }
        Ok(())
    }
    #[cfg(not(target_os = "linux"))]
    {
        Err("GTK shell is only supported on Linux".to_string())
    }
}

pub fn run_main_loop() {
    #[cfg(target_os = "linux")]
    unsafe {
        ffi::kuro_gtk_run_main();
    }
}

pub fn quit_main_loop() {
    dispatch_main_async(|| {
        #[cfg(target_os = "linux")]
        unsafe {
            ffi::kuro_gtk_quit_main();
        }
    });
}

pub fn webkit_version() -> (u32, u32, u32) {
    #[cfg(target_os = "linux")]
    unsafe {
        let (mut maj, mut min, mut mic) = (0, 0, 0);
        ffi::kuro_webkit_version(&mut maj, &mut min, &mut mic);
        (maj, min, mic)
    }
    #[cfg(not(target_os = "linux"))]
    {
        (0, 0, 0)
    }
}

pub fn trim_memory() {
    #[cfg(target_os = "linux")]
    unsafe {
        ffi::kuro_trim_memory();
    }
}

/// Queries live GDK root pointer button bitmask (`bit 0` = left, `bit 1` = middle, `bit 2` = right)
/// on the GTK main thread so Fishing mode's middle-click window drag works seamlessly on X11/UKUI.
pub fn is_middle_button_down() -> bool {
    dispatch_main_sync(|| {
        #[cfg(target_os = "linux")]
        unsafe {
            (ffi::kuro_get_pointer_button_mask() & 2) != 0
        }
        #[cfg(not(target_os = "linux"))]
        {
            false
        }
    })
}

pub fn init_tray(icon_dir: &str, icon_name: &str, icon_file_path: &str, tooltip: &str) -> bool {
    let icon_dir = icon_dir.to_string();
    let icon_name = icon_name.to_string();
    let icon_file_path = icon_file_path.to_string();
    let tooltip = tooltip.to_string();
    dispatch_main_sync(move || {
        #[cfg(target_os = "linux")]
        unsafe {
            let c_dir = CString::new(icon_dir).unwrap_or_default();
            let c_name = CString::new(icon_name).unwrap_or_default();
            let c_file = CString::new(icon_file_path).unwrap_or_default();
            let c_tip = CString::new(tooltip).unwrap_or_default();
            ffi::kuro_tray_init(c_dir.as_ptr(), c_name.as_ptr(), c_file.as_ptr(), c_tip.as_ptr()) != 0
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (icon_dir, icon_name, icon_file_path, tooltip);
            false
        }
    })
}

pub fn set_tray_menu(items: Vec<TrayItemSpec>, tooltip: String) {
    dispatch_main_async(move || {
        #[cfg(target_os = "linux")]
        unsafe {
            let mut id_strings: Vec<Option<CString>> = Vec::with_capacity(items.len());
            let mut label_strings: Vec<Option<CString>> = Vec::with_capacity(items.len());
            for it in &items {
                id_strings.push(it.id.as_deref().and_then(|s| CString::new(s).ok()));
                label_strings.push(it.label.as_deref().and_then(|s| CString::new(s).ok()));
            }
            let mut descs: Vec<ffi::KuroTrayMenuItemDesc> = Vec::with_capacity(items.len());
            for (idx, it) in items.iter().enumerate() {
                descs.push(ffi::KuroTrayMenuItemDesc {
                    kind: it.kind,
                    id: id_strings[idx]
                        .as_ref()
                        .map_or(std::ptr::null(), |s| s.as_ptr()),
                    label: label_strings[idx]
                        .as_ref()
                        .map_or(std::ptr::null(), |s| s.as_ptr()),
                    checked: i32::from(it.checked),
                    enabled: i32::from(it.enabled),
                });
            }
            let c_tip = CString::new(tooltip).unwrap_or_default();
            ffi::kuro_tray_set_menu(descs.as_ptr(), descs.len() as i32, c_tip.as_ptr());
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (items, tooltip);
        }
    });
}

#[derive(Clone, Copy)]
struct RawPtr(usize);

pub struct GtkWindowManager {
    windows: Arc<Mutex<HashMap<String, RawPtr>>>,
}

impl GtkWindowManager {
    pub fn new() -> Self {
        Self {
            windows: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn get_ptr(&self, label: &str) -> Option<usize> {
        self.windows.lock().ok()?.get(label).map(|p| p.0)
    }

    pub fn create_window(&self, opts: WindowCreateOptions) -> Result<()> {
        let windows = self.windows.clone();
        let label_key = opts.label.clone();
        let ptr_opt = dispatch_main_sync(move || {
            #[cfg(target_os = "linux")]
            unsafe {
                let c_label = CString::new(opts.label).unwrap_or_default();
                let c_title = CString::new(opts.title).unwrap_or_default();
                let c_url = CString::new(opts.url).unwrap_or_default();
                let c_script = CString::new(opts.init_script).unwrap_or_default();
                let c_icon = CString::new(opts.icon_path).unwrap_or_default();
                let ptr = ffi::kuro_win_create(
                    c_label.as_ptr(),
                    c_title.as_ptr(),
                    c_url.as_ptr(),
                    c_script.as_ptr(),
                    c_icon.as_ptr(),
                    opts.width,
                    opts.height,
                    i32::from(opts.decorated),
                    i32::from(opts.resizable),
                    i32::from(opts.transparent),
                    i32::from(opts.always_on_top),
                    i32::from(opts.skip_taskbar),
                    i32::from(opts.accept_focus),
                    i32::from(opts.initial_visible),
                );
                if ptr.is_null() {
                    None
                } else {
                    Some(ptr as usize)
                }
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = opts;
                None
            }
        });
        let Some(ptr) = ptr_opt else {
            return Err(Error("Failed to create GTK WebKit4.0 window".into()));
        };
        windows.lock().unwrap().insert(label_key, RawPtr(ptr));
        Ok(())
    }

    pub(crate) fn apply_input_region(
        &self,
        label: &str,
        shape: &crate::linux_webview::LinuxInputRegionShape,
    ) {
        let Some(ptr) = self.get_ptr(label) else {
            return;
        };
        let (mode, flat): (i32, Vec<i32>) = match shape {
            crate::linux_webview::LinuxInputRegionShape::FullWindow => (0, Vec::new()),
            crate::linux_webview::LinuxInputRegionShape::Empty => (1, Vec::new()),
            crate::linux_webview::LinuxInputRegionShape::Rects(rects) => {
                let mut v = Vec::with_capacity(rects.len() * 4);
                for &(x, y, w, h) in rects {
                    v.push(x);
                    v.push(y);
                    v.push(w);
                    v.push(h);
                }
                (2, v)
            }
        };
        dispatch_main_async(move || {
            #[cfg(target_os = "linux")]
            unsafe {
                let count = (flat.len() / 4) as i32;
                let data_ptr = if flat.is_empty() {
                    std::ptr::null()
                } else {
                    flat.as_ptr()
                };
                ffi::kuro_win_set_input_region(ptr as *mut c_void, mode, data_ptr, count);
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = (ptr, mode, flat);
            }
        });
    }

    pub fn destroy_all(&self) {
        let ptrs: Vec<usize> = {
            let mut guard = self.windows.lock().unwrap();
            guard.drain().map(|(_, p)| p.0).collect()
        };
        if ptrs.is_empty() {
            return;
        }
        dispatch_main_sync(move || {
            #[cfg(target_os = "linux")]
            unsafe {
                for ptr in ptrs {
                    ffi::kuro_win_destroy(ptr as *mut c_void);
                }
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = ptrs;
            }
        });
    }
}

#[cfg(target_os = "linux")]
fn monitor_from_ffi(m: ffi::KuroMonitorInfo) -> Monitor {
    Monitor {
        position: PhysicalPosition::new(m.x, m.y),
        size: PhysicalSize::new(m.w.max(1) as u32, m.h.max(1) as u32),
        work_area: PhysicalRect {
            position: PhysicalPosition::new(m.work_x, m.work_y),
            size: PhysicalSize::new(m.work_w.max(1) as u32, m.work_h.max(1) as u32),
        },
        scale_factor: f64::from(m.scale_factor.max(1)),
        is_primary: m.is_primary != 0,
    }
}

impl WindowDriver for GtkWindowManager {
    fn scale_factor(&self, label: &str) -> Result<f64> {
        let ptr = self
            .get_ptr(label)
            .ok_or_else(|| Error(format!("window '{}' not found", label)))?;
        let sf = dispatch_main_sync(move || {
            #[cfg(target_os = "linux")]
            unsafe {
                let mut g = ffi::KuroWindowGeom::default();
                ffi::kuro_win_get_geom(ptr as *mut c_void, &mut g);
                f64::from(g.scale_factor.max(1))
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = ptr;
                1.0
            }
        });
        Ok(sf)
    }

    fn inner_size(&self, label: &str) -> Result<PhysicalSize<u32>> {
        let ptr = self
            .get_ptr(label)
            .ok_or_else(|| Error(format!("window '{}' not found", label)))?;
        let sz = dispatch_main_sync(move || {
            #[cfg(target_os = "linux")]
            unsafe {
                let mut g = ffi::KuroWindowGeom::default();
                ffi::kuro_win_get_geom(ptr as *mut c_void, &mut g);
                PhysicalSize::new(g.w.max(1) as u32, g.h.max(1) as u32)
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = ptr;
                PhysicalSize::new(420, 440)
            }
        });
        Ok(sz)
    }

    fn outer_size(&self, label: &str) -> Result<PhysicalSize<u32>> {
        self.inner_size(label)
    }

    fn inner_position(&self, label: &str) -> Result<PhysicalPosition<i32>> {
        let ptr = self
            .get_ptr(label)
            .ok_or_else(|| Error(format!("window '{}' not found", label)))?;
        let pos = dispatch_main_sync(move || {
            #[cfg(target_os = "linux")]
            unsafe {
                let mut g = ffi::KuroWindowGeom::default();
                ffi::kuro_win_get_geom(ptr as *mut c_void, &mut g);
                PhysicalPosition::new(g.x, g.y)
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = ptr;
                PhysicalPosition::new(0, 0)
            }
        });
        Ok(pos)
    }

    fn outer_position(&self, label: &str) -> Result<PhysicalPosition<i32>> {
        self.inner_position(label)
    }

    fn current_monitor(&self, label: &str) -> Result<Option<Monitor>> {
        let ptr = self.get_ptr(label).unwrap_or(0);
        let mon = dispatch_main_sync(move || {
            #[cfg(target_os = "linux")]
            unsafe {
                let mut info = ffi::KuroMonitorInfo::default();
                if ffi::kuro_win_get_current_monitor(ptr as *mut c_void, &mut info) != 0 {
                    Some(monitor_from_ffi(info))
                } else {
                    None
                }
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = ptr;
                None
            }
        });
        Ok(mon)
    }

    fn primary_monitor(&self, label: &str) -> Result<Option<Monitor>> {
        let mons = self.available_monitors(label)?;
        Ok(mons
            .iter()
            .find(|m| m.is_primary)
            .cloned()
            .or_else(|| mons.into_iter().next()))
    }

    fn available_monitors(&self, _label: &str) -> Result<Vec<Monitor>> {
        let mons = dispatch_main_sync(|| {
            #[cfg(target_os = "linux")]
            unsafe {
                let mut buf = [ffi::KuroMonitorInfo::default(); 16];
                let n = ffi::kuro_get_monitors(buf.as_mut_ptr(), 16);
                (0..n.max(0) as usize)
                    .map(|i| monitor_from_ffi(buf[i]))
                    .collect::<Vec<_>>()
            }
            #[cfg(not(target_os = "linux"))]
            {
                Vec::new()
            }
        });
        Ok(mons)
    }

    fn set_size(&self, label: &str, size: PhysicalSize<u32>) -> Result<()> {
        let ptr = self
            .get_ptr(label)
            .ok_or_else(|| Error(format!("window '{}' not found", label)))?;
        dispatch_main_async(move || {
            #[cfg(target_os = "linux")]
            unsafe {
                ffi::kuro_win_set_size_phys(
                    ptr as *mut c_void,
                    size.width as i32,
                    size.height as i32,
                );
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = (ptr, size);
            }
        });
        Ok(())
    }

    fn set_logical_size(&self, label: &str, size: LogicalSize<f64>) -> Result<()> {
        let ptr = self
            .get_ptr(label)
            .ok_or_else(|| Error(format!("window '{}' not found", label)))?;
        dispatch_main_async(move || {
            #[cfg(target_os = "linux")]
            unsafe {
                ffi::kuro_win_set_size_logical(
                    ptr as *mut c_void,
                    size.width.round() as i32,
                    size.height.round() as i32,
                );
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = (ptr, size);
            }
        });
        Ok(())
    }

    fn set_position(&self, label: &str, pos: PhysicalPosition<i32>) -> Result<()> {
        let ptr = self
            .get_ptr(label)
            .ok_or_else(|| Error(format!("window '{}' not found", label)))?;
        dispatch_main_async(move || {
            #[cfg(target_os = "linux")]
            unsafe {
                ffi::kuro_win_set_pos_phys(ptr as *mut c_void, pos.x, pos.y);
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = (ptr, pos);
            }
        });
        Ok(())
    }

    fn set_always_on_top(&self, label: &str, on_top: bool) -> Result<()> {
        let ptr = self
            .get_ptr(label)
            .ok_or_else(|| Error(format!("window '{}' not found", label)))?;
        dispatch_main_async(move || {
            #[cfg(target_os = "linux")]
            unsafe {
                ffi::kuro_win_set_always_on_top(ptr as *mut c_void, i32::from(on_top));
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = (ptr, on_top);
            }
        });
        Ok(())
    }

    fn set_opacity(&self, label: &str, opacity: f64) -> Result<()> {
        let ptr = self
            .get_ptr(label)
            .ok_or_else(|| Error(format!("window '{}' not found", label)))?;
        dispatch_main_async(move || {
            #[cfg(target_os = "linux")]
            unsafe {
                ffi::kuro_win_set_opacity(ptr as *mut c_void, opacity);
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = (ptr, opacity);
            }
        });
        Ok(())
    }

    fn show(&self, label: &str) -> Result<()> {
        let ptr = self
            .get_ptr(label)
            .ok_or_else(|| Error(format!("window '{}' not found", label)))?;
        dispatch_main_async(move || {
            #[cfg(target_os = "linux")]
            unsafe {
                ffi::kuro_win_show(ptr as *mut c_void);
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = ptr;
            }
        });
        Ok(())
    }

    fn hide(&self, label: &str) -> Result<()> {
        let ptr = self
            .get_ptr(label)
            .ok_or_else(|| Error(format!("window '{}' not found", label)))?;
        dispatch_main_async(move || {
            #[cfg(target_os = "linux")]
            unsafe {
                ffi::kuro_win_hide(ptr as *mut c_void);
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = ptr;
            }
        });
        Ok(())
    }

    fn is_visible(&self, label: &str) -> Result<bool> {
        let ptr = self
            .get_ptr(label)
            .ok_or_else(|| Error(format!("window '{}' not found", label)))?;
        let vis = dispatch_main_sync(move || {
            #[cfg(target_os = "linux")]
            unsafe {
                let mut g = ffi::KuroWindowGeom::default();
                ffi::kuro_win_get_geom(ptr as *mut c_void, &mut g);
                g.visible != 0
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = ptr;
                false
            }
        });
        Ok(vis)
    }

    fn set_focus(&self, label: &str) -> Result<()> {
        let ptr = self
            .get_ptr(label)
            .ok_or_else(|| Error(format!("window '{}' not found", label)))?;
        dispatch_main_async(move || {
            #[cfg(target_os = "linux")]
            unsafe {
                ffi::kuro_win_focus(ptr as *mut c_void);
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = ptr;
            }
        });
        Ok(())
    }

    fn start_dragging(&self, label: &str) -> Result<()> {
        let ptr = self
            .get_ptr(label)
            .ok_or_else(|| Error(format!("window '{}' not found", label)))?;
        dispatch_main_async(move || {
            #[cfg(target_os = "linux")]
            unsafe {
                ffi::kuro_win_begin_drag(ptr as *mut c_void);
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = ptr;
            }
        });
        Ok(())
    }

    fn destroy(&self, label: &str) -> Result<()> {
        let removed = self.windows.lock().unwrap().remove(label).map(|p| p.0);
        if let Some(ptr) = removed {
            dispatch_main_async(move || {
                #[cfg(target_os = "linux")]
                unsafe {
                    ffi::kuro_win_destroy(ptr as *mut c_void);
                }
                #[cfg(not(target_os = "linux"))]
                {
                    let _ = ptr;
                }
            });
        }
        Ok(())
    }

    fn exists(&self, label: &str) -> bool {
        self.get_ptr(label).is_some()
    }
}
