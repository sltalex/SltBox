use std::{
    ffi::c_void,
    mem::size_of,
    sync::{
        atomic::{AtomicBool, Ordering},
        OnceLock,
    },
    thread,
    time::Duration,
};

use tauri::menu::{CheckMenuItem, Submenu};
use tauri::window::Monitor;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};
use windows_sys::Win32::Foundation::{BOOL, LPARAM, RECT};
use windows_sys::Win32::Graphics::Gdi::{
    EnumDisplayDevicesW, EnumDisplayMonitors, GetMonitorInfoW, DISPLAY_DEVICEW, HDC, HMONITOR,
    MONITORINFO,
};
use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EDD_GET_DEVICE_INTERFACE_NAME, MONITORINFOF_PRIMARY,
};

use crate::config::{save_settings, AppSettings};
use crate::{win7_layered, win_needs_win7_ulw, window_dimensions, AppState};

const DISPLAY_ITEM_PREFIX: &str = "win_display:";
const FREE_PLACEMENT_ITEM: &str = "win_display_free";

#[derive(Clone, PartialEq)]
struct Display {
    id: String,
    name: String,
    origin: PhysicalPosition<i32>,
    work_size: PhysicalSize<u32>,
    scale_factor: f64,
    primary: bool,
}

#[derive(Clone, Copy)]
pub struct Placement {
    pub position: PhysicalPosition<i32>,
    pub size: PhysicalSize<u32>,
}

struct DisplayMenu(Submenu<tauri::Wry>);

fn decode_windows_string(value: &[u16]) -> String {
    let end = value
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(value.len());
    String::from_utf16_lossy(&value[..end])
}

fn display_identity(name: &str) -> (String, String) {
    let device_name: Vec<u16> = name.encode_utf16().chain([0]).collect();
    let mut target: DISPLAY_DEVICEW = unsafe { std::mem::zeroed() };
    target.cb = size_of::<DISPLAY_DEVICEW>() as u32;
    // The interface path identifies the attached display rather than its current DISPLAY number.
    let found = unsafe {
        EnumDisplayDevicesW(
            device_name.as_ptr(),
            0,
            &mut target,
            EDD_GET_DEVICE_INTERFACE_NAME,
        )
    };
    let path = decode_windows_string(&target.DeviceID);
    let label = decode_windows_string(&target.DeviceString);
    let id = if found != 0 && !path.is_empty() {
        path
    } else {
        name.to_owned()
    };
    (id, label)
}

fn connected_displays(window: &WebviewWindow) -> Vec<Display> {
    let primary = window.primary_monitor().ok().flatten();
    let mut displays: Vec<_> = window
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|monitor| {
            let name = monitor.name()?;
            let (id, name) = display_identity(name);
            let work_area = monitor.work_area();
            let (origin, work_size) = if work_area.size.width > 0 && work_area.size.height > 0 {
                (work_area.position, work_area.size)
            } else {
                (*monitor.position(), *monitor.size())
            };
            Some(Display {
                id,
                name,
                origin,
                work_size,
                scale_factor: monitor.scale_factor(),
                primary: primary.as_ref().and_then(Monitor::name) == monitor.name()
                    && primary.is_some(),
            })
        })
        .collect();
    displays.sort_by_key(|display| (!display.primary, display.origin.x, display.origin.y));
    displays
}

fn target_display<'a>(displays: &'a [Display], preferred: Option<&str>) -> Option<&'a Display> {
    preferred
        .and_then(|id| displays.iter().find(|display| display.id == id))
        .or_else(|| displays.first())
}

fn bottom_right(display: &Display, width: f64, height: f64) -> Placement {
    let scale = display.scale_factor;
    let size = PhysicalSize::new(
        (width * scale).round() as u32,
        (height * scale).round() as u32,
    );
    let right_padding = (28.0 * scale).round() as u32;
    let bottom_padding = (16.0 * scale).round() as u32;
    let x = display.origin.x
        + display
            .work_size
            .width
            .saturating_sub(size.width + right_padding) as i32;
    let y = display.origin.y
        + display
            .work_size
            .height
            .saturating_sub(size.height + bottom_padding) as i32;
    Placement {
        position: PhysicalPosition::new(x, y),
        size,
    }
}

fn placement(
    displays: &[Display],
    preferred: Option<&str>,
    settings: &AppSettings,
) -> Option<Placement> {
    let (width, height) = window_dimensions(&settings.keyboard_layout, settings.scale);
    Some(bottom_right(
        target_display(displays, preferred)?,
        width,
        height,
    ))
}

pub fn initial_placement(window: &WebviewWindow, settings: &AppSettings) -> Option<Placement> {
    let preferred = settings.windows_display_id.as_deref();
    if preferred.is_none() && settings.x.is_some() && settings.y.is_some() {
        return None;
    }
    placement(&connected_displays(window), preferred, settings)
}

pub fn default_primary_placement(window: &WebviewWindow, settings: &AppSettings) -> Option<Placement> {
    placement(&connected_displays(window), None, settings)
}

fn apply(window: &WebviewWindow, target: Placement) -> tauri::Result<()> {
    crate::handover_stage::cancel(window.app_handle());
    crate::bubble_headroom::collapse_for_resize(window.app_handle());
    let res = if win_needs_win7_ulw() {
        window.set_size(target.size)?;
        win7_layered::set_position(target.position.x, target.position.y);
        if win7_layered::is_overlay_active() {
            window.set_position(target.position)?;
        }
        Ok(())
    } else {
        window.set_position(target.position)?;
        window.set_size(target.size)?;
        Ok(())
    };
    crate::bubble_headroom::notify_resize_settled(window.app_handle());
    res
}

pub fn resize_pinned(
    window: &WebviewWindow,
    preferred: &str,
    width: f64,
    height: f64,
) -> Option<(i32, i32)> {
    let displays = connected_displays(window);
    let target = bottom_right(target_display(&displays, Some(preferred))?, width, height);
    apply(window, target).ok()?;
    Some((target.position.x, target.position.y))
}

pub fn reset_position(app: &AppHandle, window: &WebviewWindow) -> bool {
    let state = app.state::<AppState>();
    let mut settings = state.settings.lock().unwrap();
    let Some(target) = placement(
        &connected_displays(window),
        settings.windows_display_id.as_deref(),
        &settings,
    ) else {
        return false;
    };
    if apply(window, target).is_err() {
        return false;
    }
    settings.x = Some(target.position.x);
    settings.y = Some(target.position.y);
    save_settings(&settings);
    true
}

pub fn remember_dragged_position(app: &AppHandle, position: PhysicalPosition<i32>) {
    // Never overwrite a valid saved position with Windows minimized (-32000) or Win7 ULW parked
    // (-16000) sentinel coordinates (#214).
    if crate::is_sentinel_offscreen_pos(position.x, position.y) {
        return;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(window) = handle.get_webview_window("main") else {
            return;
        };
        let state = handle.state::<AppState>();
        let snapshot = state.settings.lock().unwrap().clone();
        let should_unpin = snapshot.windows_display_id.as_deref().is_some_and(|id| {
            placement(&connected_displays(&window), Some(id), &snapshot).is_some_and(|target| {
                position.x.abs_diff(target.position.x) > 1
                    || position.y.abs_diff(target.position.y) > 1
            })
        });
        let updated = {
            let mut settings = state.settings.lock().unwrap();
            let unpinned =
                should_unpin && settings.windows_display_id == snapshot.windows_display_id;
            if unpinned {
                settings.windows_display_id = None;
            }
            if unpinned || settings.x != Some(position.x) || settings.y != Some(position.y) {
                settings.x = Some(position.x);
                settings.y = Some(position.y);
                save_settings(&settings);
            }
            unpinned.then(|| settings.clone())
        };
        if let Some(settings) = updated {
            let _ = refresh_menu(&handle, &connected_displays(&window));
            let _ = handle.emit("kuro-settings", settings);
        }
    });
}

fn refresh_menu(app: &AppHandle, displays: &[Display]) -> tauri::Result<()> {
    let Some(menu) = app.try_state::<DisplayMenu>() else {
        return Ok(());
    };
    let preferred = app
        .state::<AppState>()
        .settings
        .lock()
        .unwrap()
        .windows_display_id
        .clone();
    let selected = preferred
        .as_deref()
        .and_then(|id| target_display(displays, Some(id)));
    for index in (0..menu.0.items()?.len()).rev() {
        menu.0.remove_at(index)?;
    }
    for (index, display) in displays.iter().enumerate() {
        let role = if display.primary {
            "主显示器".to_owned()
        } else {
            format!("显示器 {}", index + 1)
        };
        let label = if display.name.is_empty() {
            role
        } else {
            format!("{}（{}）", display.name, role)
        };
        menu.0.append(&CheckMenuItem::with_id(
            app,
            format!("{DISPLAY_ITEM_PREFIX}{}", display.id),
            label,
            true,
            selected.is_some_and(|selected| selected.id == display.id),
            None::<&str>,
        )?)?;
    }
    menu.0.append(&CheckMenuItem::with_id(
        app,
        FREE_PLACEMENT_ITEM,
        "自由摆放",
        true,
        preferred.is_none(),
        None::<&str>,
    )?)
}

static TOPOLOGY_WATCHER_STARTED: AtomicBool = AtomicBool::new(false);

pub fn ensure_topology_watcher(app: &AppHandle) {
    if TOPOLOGY_WATCHER_STARTED.swap(true, Ordering::AcqRel) {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let displays = connected_displays(&window);
        watch_topology(app.clone(), displays);
    } else {
        TOPOLOGY_WATCHER_STARTED.store(false, Ordering::Release);
    }
}

pub fn create_menu(app: &AppHandle) -> tauri::Result<Submenu<tauri::Wry>> {
    let menu = Submenu::with_id(app, "win_display_menu", "选择显示器", true)?;
    app.manage(DisplayMenu(menu.clone()));
    if let Some(window) = app.get_webview_window("main") {
        let displays = connected_displays(&window);
        refresh_menu(app, &displays)?;
        ensure_topology_watcher(app);
    }
    Ok(menu)
}

type GetDpiForMonitorFn = unsafe extern "system" fn(HMONITOR, i32, *mut u32, *mut u32) -> i32;

/// Dynamically resolves `shcore.dll!GetDpiForMonitor` (Win8.1+/Win10+) once so Windows 7
/// continues to work without a hard import while Win10/11 DPI scaling changes are still detected
/// even when the taskbar is auto-hidden.
fn get_dpi_for_monitor_fn() -> Option<GetDpiForMonitorFn> {
    static FN: OnceLock<Option<GetDpiForMonitorFn>> = OnceLock::new();
    *FN.get_or_init(|| unsafe {
        let dll: [u16; 11] = [
            b's' as u16, b'h' as u16, b'c' as u16, b'o' as u16, b'r' as u16, b'e' as u16,
            b'.' as u16, b'd' as u16, b'l' as u16, b'l' as u16, 0,
        ];
        let hmod = LoadLibraryW(dll.as_ptr());
        if hmod.is_null() {
            return None;
        }
        let sym = GetProcAddress(hmod, b"GetDpiForMonitor\0".as_ptr())?;
        Some(std::mem::transmute::<*const c_void, GetDpiForMonitorFn>(
            sym as *const c_void,
        ))
    })
}

fn monitor_dpi_x(hmonitor: HMONITOR) -> u32 {
    if let Some(f) = get_dpi_for_monitor_fn() {
        let mut dpi_x: u32 = 0;
        let mut dpi_y: u32 = 0;
        // MDT_EFFECTIVE_DPI = 0
        if unsafe { f(hmonitor, 0, &mut dpi_x, &mut dpi_y) } == 0 {
            return dpi_x;
        }
    }
    0
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct MonitorTopologyEntry {
    non_primary: bool,
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    work_left: i32,
    work_top: i32,
    work_right: i32,
    work_bottom: i32,
    dpi_x: u32,
    hmonitor: usize,
}

unsafe extern "system" fn collect_monitor_topology(
    hmonitor: HMONITOR,
    _hdc: HDC,
    _rect: *mut RECT,
    data: LPARAM,
) -> BOOL {
    if data == 0 {
        return 1;
    }
    let out = &mut *(data as *mut Vec<MonitorTopologyEntry>);
    let mut info: MONITORINFO = std::mem::zeroed();
    info.cbSize = size_of::<MONITORINFO>() as u32;
    if GetMonitorInfoW(hmonitor, &mut info) != 0 {
        out.push(MonitorTopologyEntry {
            non_primary: (info.dwFlags & MONITORINFOF_PRIMARY) == 0,
            left: info.rcMonitor.left,
            top: info.rcMonitor.top,
            right: info.rcMonitor.right,
            bottom: info.rcMonitor.bottom,
            work_left: info.rcWork.left,
            work_top: info.rcWork.top,
            work_right: info.rcWork.right,
            work_bottom: info.rcWork.bottom,
            dpi_x: monitor_dpi_x(hmonitor),
            hmonitor: hmonitor as usize,
        });
    }
    1
}

/// Pure Win32 display geometry & DPI signature via `EnumDisplayMonitors` + `GetMonitorInfoW`.
/// Runs directly on the watcher thread with ZERO Tauri main-thread dispatch and ZERO
/// `EnumDisplayDevicesW` GPU/Optimus driver queries.
fn monitor_topology_signature() -> Vec<MonitorTopologyEntry> {
    let mut entries = Vec::with_capacity(4);
    unsafe {
        let _ = EnumDisplayMonitors(
            std::ptr::null_mut(),
            std::ptr::null(),
            Some(collect_monitor_topology),
            (&mut entries as *mut Vec<MonitorTopologyEntry>) as LPARAM,
        );
    }
    entries.sort();
    entries
}

fn watch_topology(app: AppHandle, mut previous: Vec<Display>) {
    let mut previous_sig = monitor_topology_signature();
    thread::spawn(move || loop {
        let interval_secs = if crate::game_detect::is_heavy_gpu_app_active() {
            5
        } else {
            3
        };
        thread::sleep(Duration::from_secs(interval_secs));
        let Some(window) = app.get_webview_window("main") else {
            break;
        };
        if app
            .state::<AppState>()
            .dragging
            .load(std::sync::atomic::Ordering::Relaxed)
        {
            continue;
        }
        let sig = monitor_topology_signature();
        if sig.is_empty() || sig == previous_sig {
            continue;
        }
        previous_sig = sig;
        let displays = connected_displays(&window);
        if displays.is_empty() || displays == previous {
            continue;
        }
        previous.clone_from(&displays);
        let handle = app.clone();
        let queued = app.run_on_main_thread(move || {
            update_placement(&handle, &window, &displays);
        });
        if queued.is_err() {
            break;
        }
    });
}

fn update_placement(app: &AppHandle, window: &WebviewWindow, displays: &[Display]) {
    let snapshot = app.state::<AppState>().settings.lock().unwrap().clone();
    if let Some(id) = snapshot.windows_display_id.as_deref() {
        if let Some(target) = placement(displays, Some(id), &snapshot) {
            let _ = apply(window, target);
        }
    }
    let _ = refresh_menu(app, displays);
}

pub fn refresh_placement(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = handle.get_webview_window("main") {
            update_placement(&handle, &window, &connected_displays(&window));
        }
    });
}

pub fn selector_state(app: &AppHandle) -> crate::DisplaySelectorState {
    let preferred = app
        .state::<AppState>()
        .settings
        .lock()
        .unwrap()
        .windows_display_id
        .clone();
    let Some(window) = app.get_webview_window("main") else {
        return crate::DisplaySelectorState {
            supported: true,
            selected_id: preferred,
            displays: Vec::new(),
        };
    };
    let displays = connected_displays(&window);
    let selected_id = preferred
        .as_deref()
        .and_then(|id| target_display(&displays, Some(id)).map(|d| d.id.clone()));
    let options = displays
        .into_iter()
        .enumerate()
        .map(|(idx, d)| crate::DisplayOption {
            id: d.id,
            name: d.name,
            index: idx + 1,
            primary: d.primary,
        })
        .collect();
    crate::DisplaySelectorState {
        supported: true,
        selected_id,
        displays: options,
    }
}

pub fn select_display(app: &AppHandle, preferred: Option<String>) -> crate::DisplaySelectorState {
    apply_display_selection(app, preferred);
    selector_state(app)
}

pub fn handle_menu(app: &AppHandle, item_id: &str) {
    let preferred = match item_id.strip_prefix(DISPLAY_ITEM_PREFIX) {
        Some(id) => Some(id.to_owned()),
        None if item_id == FREE_PLACEMENT_ITEM => None,
        None => return,
    };
    apply_display_selection(app, preferred);
}

fn apply_display_selection(app: &AppHandle, preferred: Option<String>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let displays = connected_displays(&window);
    let state = app.state::<AppState>();
    let snapshot = state.settings.lock().unwrap().clone();
    let position = if let Some(id) = preferred.as_deref() {
        let Some(target) = placement(&displays, Some(id), &snapshot) else {
            return;
        };
        if apply(&window, target).is_err() {
            return;
        }
        Some(target.position)
    } else if win_needs_win7_ulw() {
        win7_layered::get_rect().map(|(x, y, _, _)| PhysicalPosition::new(x, y))
    } else {
        window.outer_position().ok()
    };
    let updated = {
        let mut settings = state.settings.lock().unwrap();
        settings.windows_display_id = preferred;
        if let Some(position) = position {
            settings.x = Some(position.x);
            settings.y = Some(position.y);
        }
        save_settings(&settings);
        settings.clone()
    };
    let _ = refresh_menu(app, &displays);
    let _ = app.emit("kuro-settings", updated);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn display(id: &str, x: i32, primary: bool, scale_factor: f64) -> Display {
        Display {
            id: id.into(),
            name: id.into(),
            origin: PhysicalPosition::new(x, -100),
            work_size: PhysicalSize::new(1920, 1040),
            scale_factor,
            primary,
        }
    }

    #[test]
    fn uses_target_dpi_and_work_area_on_a_display_left_of_primary() {
        let placement = bottom_right(&display("external", -1920, false, 1.5), 420.0, 440.0);
        assert_eq!(placement.size, PhysicalSize::new(630, 660));
        assert_eq!(placement.position, PhysicalPosition::new(-672, 256));
    }

    #[test]
    fn missing_preference_falls_back_to_primary() {
        let connected = [
            display("main", 0, true, 1.0),
            display("external", -1920, false, 1.5),
        ];
        assert_eq!(
            target_display(&connected, Some("external")).unwrap().id,
            "external"
        );
        assert_eq!(
            target_display(&connected, Some("unplugged")).unwrap().id,
            "main"
        );
    }

    #[test]
    fn topology_signature_entries_sort_deterministically_primary_first() {
        let primary = MonitorTopologyEntry {
            non_primary: false,
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1080,
            work_left: 0,
            work_top: 0,
            work_right: 1920,
            work_bottom: 1040,
            dpi_x: 96,
            hmonitor: 1,
        };
        let secondary_left = MonitorTopologyEntry {
            non_primary: true,
            left: -1920,
            top: 0,
            right: 0,
            bottom: 1080,
            work_left: -1920,
            work_top: 0,
            work_right: 0,
            work_bottom: 1040,
            dpi_x: 144,
            hmonitor: 2,
        };
        let mut a = vec![secondary_left, primary];
        let mut b = vec![primary, secondary_left];
        a.sort();
        b.sort();
        assert_eq!(a, b);
        assert_eq!(a[0], primary);
        assert_eq!(a[1], secondary_left);
    }
}
