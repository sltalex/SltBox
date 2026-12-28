#![recursion_limit = "256"]

mod cats;
mod social;
mod settings_navigation;
mod water_sync;
mod sketch;
mod desktop_pickups;
mod config;
mod input_hook;
mod runtime;
mod teaser_wand;
mod keymap;
#[cfg(target_os = "macos")]
mod keymap_macos;
#[cfg(target_os = "macos")]
mod macos_window;
mod mcp;
mod tray;
#[cfg(all(windows, feature = "win7"))]
mod win7;
#[cfg(windows)]
mod windows_zorder;

use config::{
    config_path, load_settings, save_settings, set_autostart, try_load_settings, AppSettings,
    MAX_SCALE, MIN_SCALE,
};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::menu::{Menu, MenuItem};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, Size, State, WebviewWindow,
};

pub const BASE_WIDTH: f64 = 660.0;
pub const BASE_HEIGHT: f64 = 480.0;
pub const BASE_WIDTH_87: f64 = 680.0;
pub const BASE_HEIGHT_87: f64 = 520.0;
pub const BASE_WIDTH_98: f64 = 700.0;
pub const BASE_HEIGHT_98: f64 = 520.0;
pub const BASE_WIDTH_104: f64 = 740.0;
pub const BASE_HEIGHT_104: f64 = 520.0;
pub const SETTINGS_WIDTH: f64 = 920.0;
pub const SETTINGS_HEIGHT: f64 = 680.0;
/// Safety cap for the server-side modal guard: even if the webview never
/// reports the picker closing, outside clicks close the window again after this.
const SETTINGS_MODAL_TIMEOUT_MS: u64 = 10 * 60 * 1000;
static TEASER_WAND_ACTIVE: AtomicBool = AtomicBool::new(false);
static TEASER_WAND_ORIGIN: Mutex<Option<PhysicalPosition<i32>>> = Mutex::new(None);
const BROWSER_ARGS: &str = if cfg!(all(windows, feature = "win7")) {
    "--autoplay-policy=no-user-gesture-required --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling --disable-features=CalculateNativeWinOcclusion"
} else {
    "--autoplay-policy=no-user-gesture-required"
};

#[cfg(all(windows, feature = "win7"))]
fn configure_win7_runtime() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Some(dir) = exe.parent() else {
        return;
    };
    let runtime = dir.join("WebView2Runtime");
    if runtime.join("msedgewebview2.exe").is_file() {
        std::env::set_var("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", runtime);
    }
    if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none() {
        let profile = std::env::var_os("LOCALAPPDATA")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| dir.to_path_buf())
            .join("7paws")
            .join("EBWebView-Win7");
        let _ = std::fs::create_dir_all(&profile);
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", profile);
    }
    if std::env::var_os("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_none() {
        std::env::set_var(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            BROWSER_ARGS,
        );
    }
}

pub struct AppState {
    settings: Arc<Mutex<AppSettings>>,
    custom_cats: Arc<Mutex<Vec<cats::CustomCat>>>,
    dragging: Arc<AtomicBool>,
    hit_regions: Arc<Mutex<Vec<[f64; 4]>>>,
    guest_hit_regions: Mutex<Vec<[f64; 4]>>,
    /// Epoch millis until which the settings window hosts a native dialog
    /// (file picker) and must not be auto-closed by the global mouse hook.
    settings_modal_until: Arc<AtomicU64>,
}

#[cfg(windows)]
struct SingleInstanceGuard(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

#[cfg(windows)]
fn acquire_single_instance(retry_until_available: bool) -> Option<SingleInstanceGuard> {
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, SetLastError, ERROR_ALREADY_EXISTS, HANDLE,
    };
    use windows_sys::Win32::System::Threading::CreateMutexW;

    let name: Vec<u16> = "Local\\com.qoder.7paws.SingleInstance\0"
        .encode_utf16()
        .collect();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        unsafe {
            SetLastError(0);
        }
        let handle: HANDLE = unsafe { CreateMutexW(std::ptr::null(), 1, name.as_ptr()) };
        if handle.is_null() {
            eprintln!("failed to create the 7paws single-instance mutex");
            return None;
        }
        let error = unsafe { GetLastError() };
        if error == ERROR_ALREADY_EXISTS {
            unsafe {
                CloseHandle(handle);
            }
            if !retry_until_available || Instant::now() >= deadline {
                return None;
            }
            std::thread::sleep(Duration::from_millis(100));
            continue;
        }
        return Some(SingleInstanceGuard(handle));
    }
}

fn base_dimensions(layout: &str) -> (f64, f64) {
    match layout {
        "87" => (BASE_WIDTH_87, BASE_HEIGHT_87),
        "98" => (BASE_WIDTH_98, BASE_HEIGHT_98),
        "104" => (BASE_WIDTH_104, BASE_HEIGHT_104),
        _ => (BASE_WIDTH, BASE_HEIGHT),
    }
}

fn window_dimensions(layout: &str, scale: f64) -> (f64, f64) {
    let s = scale.clamp(MIN_SCALE, MAX_SCALE);
    let (w, h) = base_dimensions(layout);
    ((w * s).round(), (h * s).round() + social_headroom())
}

const BASE_SOCIAL_HEADROOM: u32 = 84;
static SOCIAL_HEADROOM: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(BASE_SOCIAL_HEADROOM);

fn social_headroom() -> f64 {
    if is_deskbox_managed() && !cfg!(feature = "win7") { SOCIAL_HEADROOM.load(Ordering::Relaxed) as f64 } else { 0.0 }
}

#[tauri::command]
fn set_social_headroom(window: WebviewWindow, state: State<'_, AppState>, height: u32) -> u32 {
    if window.label() != "main" || social_headroom() == 0.0 { return 0; }
    let height = height.clamp(BASE_SOCIAL_HEADROOM, 360);
    if state.dragging.load(Ordering::Relaxed) || TEASER_WAND_ACTIVE.load(Ordering::Acquire) {
        return social_headroom() as u32;
    }
    if SOCIAL_HEADROOM.swap(height, Ordering::Relaxed) != height {
        let settings = state.settings.lock().unwrap();
        resize_anchored_bottom_center(&window, &settings.keyboard_layout, settings.scale);
    }
    height
}

// 65 layout, right-handed; the frontend reports the active regions right after boot.
fn default_regions() -> Vec<[f64; 4]> {
    vec![
        [0.392, 0.160, 0.216, 0.309],
        [0.369, 0.231, 0.262, 0.499],
        [0.508, 0.474, 0.227, 0.253],
        [0.325, 0.680, 0.428, 0.169],
        [0.248, 0.667, 0.113, 0.145],
    ]
}

#[cfg(all(windows, feature = "win7"))]
fn main_window_rect(_app: &AppHandle) -> Option<(i32, i32, i32, i32)> {
    win7::get_rect()
}

#[cfg(not(all(windows, feature = "win7")))]
fn main_window_rect(app: &AppHandle) -> Option<(i32, i32, i32, i32)> {
    let win = app.get_webview_window("main")?;
    let pos = win.outer_position().ok()?;
    let size = win.outer_size().ok()?;
    Some((pos.x, pos.y, size.width as i32, size.height as i32))
}

pub(crate) fn main_window_is_visible(app: &AppHandle) -> bool {
    #[cfg(all(windows, feature = "win7"))]
    {
        let _ = app;
        win7::is_visible()
    }
    #[cfg(not(all(windows, feature = "win7")))]
    {
        app.get_webview_window("main")
            .and_then(|win| win.is_visible().ok())
            .unwrap_or(true)
    }
}

pub(crate) fn set_main_window_visible(app: &AppHandle, visible: bool) {
    #[cfg(all(windows, feature = "win7"))]
    {
        let _ = app;
        win7::set_visible(visible);
    }
    #[cfg(not(all(windows, feature = "win7")))]
    {
        if let Some(win) = app.get_webview_window("main") {
            if visible {
                let _ = win.show();
            } else {
                let _ = win.hide();
            }
        }
    }
}

fn resize_anchored_bottom_center(
    win: &WebviewWindow,
    layout: &str,
    scale: f64,
) -> Option<(i32, i32)> {
    let (new_w, new_h) = window_dimensions(layout, scale);
    #[cfg(all(windows, feature = "win7"))]
    let (old_pos, old_size) = win7::get_rect()
        .map(|(x, y, w, h)| {
            (
                Some(PhysicalPosition::new(x, y)),
                Some(tauri::PhysicalSize::new(w as u32, h as u32)),
            )
        })
        .unwrap_or((None, None));
    #[cfg(not(all(windows, feature = "win7")))]
    let (old_pos, old_size) = (win.outer_position().ok(), win.outer_size().ok());
    let sf = win.scale_factor().unwrap_or(1.0);

    let _ = win.set_size(Size::Logical(LogicalSize::new(new_w, new_h)));

    let mut anchored = None;
    if let (Some(pos), Some(sz)) = (old_pos, old_size) {
        let new_pw = (new_w * sf).round() as i32;
        let new_ph = (new_h * sf).round() as i32;
        let mut new_x = pos.x + (sz.width as i32 - new_pw) / 2;
        let mut new_y = pos.y + sz.height as i32 - new_ph;
        if let Ok(Some(monitor)) = win.current_monitor() {
            let mx = monitor.position().x;
            let my = monitor.position().y;
            let mw = monitor.size().width as i32;
            let mh = monitor.size().height as i32;
            new_x = new_x.clamp(mx, (mx + mw - new_pw).max(mx));
            new_y = new_y.clamp(my, (my + mh - new_ph).max(my));
        }
        #[cfg(not(all(windows, feature = "win7")))]
        let _ = win.set_position(PhysicalPosition::new(new_x, new_y));
        anchored = Some((new_x, new_y));
    }
    #[cfg(all(windows, feature = "win7"))]
    {
        let physical_w = (new_w * sf).round() as u32;
        let physical_h = (new_h * sf).round() as u32;
        win7::set_size(physical_w, physical_h);
        if let Some((x, y)) = anchored {
            win7::set_position(x, y);
        }
    }
    anchored
}

fn bottom_right_position(app: &AppHandle, layout: &str, scale: f64, sf: f64) -> PhysicalPosition<i32> {
    let (lw, lh) = window_dimensions(layout, scale);
    let w = (lw * sf).round() as i32;
    let h = (lh * sf).round() as i32;
    let pad_x = (28.0 * sf).round() as i32;
    let pad_y = (64.0 * sf).round() as i32;

    if let Ok(Some(monitor)) = app.primary_monitor() {
        let size = monitor.size();
        let pos = monitor.position();
        return PhysicalPosition::new(
            pos.x + size.width as i32 - w - pad_x,
            pos.y + size.height as i32 - h - pad_y,
        );
    }
    PhysicalPosition::new(pad_x, pad_y)
}

fn clamp_to_primary(app: &AppHandle, x: i32, y: i32, w: i32, h: i32) -> PhysicalPosition<i32> {
    if let Ok(Some(monitor)) = app.primary_monitor() {
        let mx = monitor.position().x;
        let my = monitor.position().y;
        let mw = monitor.size().width as i32;
        let mh = monitor.size().height as i32;
        return PhysicalPosition::new(
            x.clamp(mx, (mx + mw - w).max(mx)),
            y.clamp(my, (my + mh - h).max(my)),
        );
    }
    PhysicalPosition::new(x, y)
}

#[cfg(windows)]
fn cursor_pos() -> Option<(i32, i32)> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;
    unsafe {
        let mut pt = POINT { x: 0, y: 0 };
        if GetCursorPos(&mut pt) != 0 {
            Some((pt.x, pt.y))
        } else {
            None
        }
    }
}

#[cfg(windows)]
fn cursor_pos_for(_win: &WebviewWindow) -> Option<(f64, f64)> {
    cursor_pos().map(|(x, y)| (x as f64, y as f64))
}

#[cfg(any(target_os = "macos", test))]
fn cursor_to_window_pixels(
    cursor: PhysicalPosition<f64>,
    cursor_scale: f64,
    window_scale: f64,
) -> PhysicalPosition<f64> {
    cursor
        .to_logical::<f64>(cursor_scale)
        .to_physical(window_scale)
}

// macOS scales the global cursor by the primary display, but window rectangles
// by their own display. Convert through points before comparing the two.
#[cfg(target_os = "macos")]
fn cursor_pos_for(win: &WebviewWindow) -> Option<(f64, f64)> {
    let cursor = win.cursor_position().ok()?;
    let cursor_scale = win.app_handle().primary_monitor().ok()??.scale_factor();
    let window_scale = win.scale_factor().ok()?;
    let cursor = cursor_to_window_pixels(cursor, cursor_scale, window_scale);
    Some((cursor.x, cursor.y))
}

#[cfg(not(any(windows, target_os = "macos")))]
fn cursor_pos_for(_win: &WebviewWindow) -> Option<(f64, f64)> {
    None
}

fn start_hit_test_loop(
    app: AppHandle,
    settings: Arc<Mutex<AppSettings>>,
    dragging: Arc<AtomicBool>,
    regions: Arc<Mutex<Vec<[f64; 4]>>>,
) {
    thread::spawn(move || {
        let mut last_ignore: Option<bool> = None;
        let mut sleep_ms: u64 = 25;

        loop {
            thread::sleep(Duration::from_millis(sleep_ms));

            social::update_guest_hit_test(&app);

            let Some(win) = app.get_webview_window("main") else {
                sleep_ms = 120;
                continue;
            };
            if !main_window_is_visible(&app) {
                sleep_ms = 120;
                continue;
            }
            let Some((cx, cy)) = cursor_pos_for(&win) else {
                sleep_ms = 50;
                continue;
            };
            let Some((px, py, pw, ph)) = main_window_rect(&app) else {
                sleep_ms = 50;
                continue;
            };

            let w = pw.max(1) as f64;
            let h = ph.max(1) as f64;
            let rx = (cx - px as f64) / w;
            let ry = (cy - py as f64) / h;
            let inside = rx >= 0.0 && rx <= 1.0 && ry >= 0.0 && ry <= 1.0;
            let forced = dragging.load(Ordering::Relaxed);

            let locked = settings
                .lock()
                .map(|s| s.click_through_locked)
                .unwrap_or(false);
            let effective_locked = locked && !input_hook::is_alt_pressed();

            let over = if forced {
                true
            } else if effective_locked || !inside {
                false
            } else {
                regions
                    .lock()
                    .map(|list| {
                        list.iter().any(|[x, y, rw, rh]| {
                            rx >= *x && rx <= x + rw && ry >= *y && ry <= y + rh
                        })
                    })
                    .unwrap_or(true)
            };

            let should_ignore = !over;
            if last_ignore != Some(should_ignore) {
                #[cfg(all(windows, feature = "win7"))]
                {
                    win7::set_click_through(should_ignore);
                }
                #[cfg(not(all(windows, feature = "win7")))]
                {
                    let _ = win.set_ignore_cursor_events(should_ignore);
                }
                last_ignore = Some(should_ignore);
            }

            // Poll fast only while the cursor is at or near the cat; a resting cursor
            // elsewhere does not need 40 wakeups per second.
            let near = rx >= -0.15 && rx <= 1.15 && ry >= -0.15 && ry <= 1.15;
            sleep_ms = if forced || near { 25 } else { 50 };
        }
    });
}

fn start_position_watcher(app: AppHandle, settings: Arc<Mutex<AppSettings>>) {
    thread::spawn(move || {
        let mut last: Option<(i32, i32)> = None;
        loop {
            thread::sleep(Duration::from_millis(700));
            let Some(_win) = app.get_webview_window("main") else {
                continue;
            };
            if !main_window_is_visible(&app) || TEASER_WAND_ACTIVE.load(Ordering::Acquire) {
                continue;
            }
            let Some((x, mut y, _, _)) = main_window_rect(&app) else {
                continue;
            };
            if social_headroom() > 0.0 {
                let scale = _win.scale_factor().unwrap_or(1.0);
                y = y.saturating_add(((social_headroom() - BASE_SOCIAL_HEADROOM as f64) * scale).round() as i32);
            }
            if last == Some((x, y)) {
                continue;
            }
            last = Some((x, y));
            let mut s = settings.lock().unwrap();
            if s.x != Some(x) || s.y != Some(y) {
                s.x = Some(x);
                s.y = Some(y);
                save_settings(&s);
            }
        }
    });
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> AppSettings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
fn update_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    mut patch: AppSettings,
) -> Result<AppSettings, String> {
    let mut s = state.settings.lock().unwrap();
    let prev_scale = s.scale;
    let prev_layout = s.keyboard_layout.clone();
    let prev_autostart = s.autostart;

    patch.normalize();
    s.scale = patch.scale;
    s.opacity = patch.opacity;
    s.render_mode = patch.render_mode;
    s.frame_rate = patch.frame_rate;
    s.pause_hotkey = patch.pause_hotkey;
    s.always_on_top = patch.always_on_top;
    s.click_through_locked = patch.click_through_locked;
    s.purr_pet = patch.purr_pet;
    s.purr_sleep = patch.purr_sleep;
    s.autostart = patch.autostart;
    s.privacy_mode = patch.privacy_mode;
    s.left_mouse = patch.left_mouse;
    s.mouse_style = patch.mouse_style;
    s.coat = patch.coat;
    if !cats::is_builtin_coat(&s.coat) {
        let known = state
            .custom_cats
            .lock()
            .unwrap()
            .iter()
            .any(|c| c.id == s.coat);
        if !known {
            s.coat = "tuxedo".to_string();
        }
    }
    s.sleep_minutes = patch.sleep_minutes;
    s.idle_actions = patch.idle_actions;
    s.show_key_labels = patch.show_key_labels;
    s.keyboard_layout = patch.keyboard_layout;
    s.show_tray_icon = patch.show_tray_icon;
    s.mcp_enabled = patch.mcp_enabled;
    s.run_as_admin = patch.run_as_admin;
    s.reminder_enabled = patch.reminder_enabled;
    s.reminder_text = patch.reminder_text;
    s.reminder_interval_minutes = patch.reminder_interval_minutes;

    if std::env::var_os("DESKBOX_SEVENPAWS_HOME").is_some() {
        s.autostart = false;
        s.run_as_admin = false;
        s.mcp_enabled = false;
    }

    if prev_autostart != s.autostart {
        let _ = set_autostart(s.autostart);
    }

    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_always_on_top(s.always_on_top);
        #[cfg(all(windows, feature = "win7"))]
        win7::set_always_on_top(s.always_on_top);
        if (s.scale - prev_scale).abs() > 0.0005 || s.keyboard_layout != prev_layout {
            if let Some((x, y)) = resize_anchored_bottom_center(&win, &s.keyboard_layout, s.scale) {
                s.x = Some(x);
                s.y = Some(y);
            }
        }
    }

    // Never leave the app with both the pet and the tray hidden.
    if !s.show_tray_icon {
        if !main_window_is_visible(&app) {
            set_main_window_visible(&app, true);
        }
    }

    config::try_save_settings(&s)?;
    let out = s.clone();
    drop(s);

    let _ = app.emit("cat-settings", out.clone());
    Ok(out)
}

#[tauri::command]
fn set_dragging(state: State<'_, AppState>, dragging: bool) {
    state.dragging.store(dragging, Ordering::Relaxed);
}

fn peek_snap_position(
    cursor: (f64, f64),
    position: PhysicalPosition<i32>,
    size: tauri::PhysicalSize<u32>,
    work_position: PhysicalPosition<i32>,
    work_size: tauri::PhysicalSize<u32>,
    scale: f64,
) -> Option<(&'static str, PhysicalPosition<i32>)> {
    let (cx, cy) = cursor;
    let left = work_position.x;
    let top = work_position.y;
    let right = left + work_size.width as i32;
    let bottom = top + work_size.height as i32;
    let corner = 120.0 * scale;
    if (cx - f64::from(left) < corner || f64::from(right) - cx < corner)
        && (cy - f64::from(top) < corner || f64::from(bottom) - cy < corner)
    {
        return None;
    }
    let width = f64::from(size.width);
    let left_push = f64::from(left - position.x);
    let right_push = f64::from(position.x + size.width as i32 - right);
    let edge_margin = 8.0 * scale;
    let (edge, x) = if left_push >= width * 0.24
        || (left_push >= width * 0.08 && cx <= f64::from(left) + edge_margin)
    {
        ("left", left)
    } else if right_push >= width * 0.24
        || (right_push >= width * 0.08 && cx >= f64::from(right) - edge_margin)
    {
        ("right", right - size.width as i32)
    } else {
        return None;
    };
    let y = position.y.clamp(top, (bottom - size.height as i32).max(top));
    Some((edge, PhysicalPosition::new(x, y)))
}

#[tauri::command]
fn snap_pet_peek_edge(window: WebviewWindow, state: State<'_, AppState>) -> Result<&'static str, String> {
    if window.label() != "main" || cfg!(feature = "win7") || social::in_party()
        || window.app_handle().get_webview_window("guest").is_some() || runtime::paused()
        || state.settings.lock().unwrap().privacy_mode
    {
        return Ok("none");
    }
    let Some(cursor) = cursor_pos_for(&window) else { return Ok("none"); };
    let Some(monitor) = window.monitor_from_point(cursor.0, cursor.1).map_err(|error| error.to_string())? else {
        return Ok("none");
    };
    let work = monitor.work_area();
    let position = window.outer_position().map_err(|error| error.to_string())?;
    let size = window.outer_size().map_err(|error| error.to_string())?;
    let Some((edge, snap_position)) = peek_snap_position(cursor, position, size, work.position, work.size, monitor.scale_factor()) else {
        return Ok("none");
    };
    window.set_position(snap_position).map_err(|error| error.to_string())?;
    Ok(edge)
}

#[tauri::command]
fn move_pet_window(app: AppHandle, window: WebviewWindow, state: State<'_, AppState>, dx: f64, dy: f64) -> Result<(), String> {
    if !matches!(window.label(), "main" | "guest") || !state.dragging.load(Ordering::Relaxed)
        || !dx.is_finite() || !dy.is_finite() || dx.abs() > 10000.0 || dy.abs() > 10000.0 {
        return Err("无效的猫咪拖动。".into());
    }
    let main = app.get_webview_window("main").ok_or("猫咪窗口已关闭。")?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let offset_x = (dx * scale).round() as i32;
    let offset_y = (dy * scale).round() as i32;
    let position = main.outer_position().map_err(|e| e.to_string())?;
    main.set_position(PhysicalPosition::new(position.x.saturating_add(offset_x), position.y.saturating_add(offset_y))).map_err(|e| e.to_string())?;
    if let Some(guest) = app.get_webview_window("guest") {
        let p = guest.outer_position().map_err(|e| e.to_string())?;
        guest.set_position(PhysicalPosition::new(p.x.saturating_add(offset_x), p.y.saturating_add(offset_y))).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn set_teaser_wand_active(window: WebviewWindow, state: State<'_, AppState>, active: bool) -> bool {
    if window.label() != "main" { return false; }
    let mut origin = TEASER_WAND_ORIGIN.lock().unwrap();
    if active {
        if !cfg!(all(windows, not(feature = "win7"))) || !is_deskbox_managed()
            || !social::can_practice_wand() || runtime::paused() || state.dragging.load(Ordering::Relaxed)
        { return false; }
        let settings = state.settings.lock().unwrap();
        if settings.privacy_mode || settings.click_through_locked { return false; }
        if origin.is_none() {
            let Ok(position) = window.outer_position() else { return false; };
            *origin = Some(position);
            TEASER_WAND_ACTIVE.store(true, Ordering::Release);
            #[cfg(windows)]
            teaser_wand::show_wand_overlay(true);
        }
    } else {
        #[cfg(windows)]
        teaser_wand::show_wand_overlay(false);
        if let Some(position) = origin.take() {
            let _ = window.set_position(position);
        }
        TEASER_WAND_ACTIVE.store(false, Ordering::Release);
    }
    true
}

fn place_settings_window(app: &AppHandle, win: &WebviewWindow) {
    let Some((pet_x, pet_y, pet_w, pet_h)) = main_window_rect(app) else {
        return;
    };
    let sf = app
        .get_webview_window("main")
        .and_then(|pet| pet.scale_factor().ok())
        .unwrap_or(1.0);
    let gap = (4.0 * sf).round() as i32;
    let monitor = app
        .get_webview_window("main")
        .and_then(|pet| pet.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    let (ax, ay, aw, ah) = if let Some(m) = monitor {
        let wa = m.work_area();
        (
            wa.position.x,
            wa.position.y,
            wa.size.width as i32,
            wa.size.height as i32,
        )
    } else {
        (0, 0, 1920, 1080)
    };
    // Fit the editor to the current work area, including small and high-DPI displays.
    let sw = ((SETTINGS_WIDTH * sf).round() as i32).min(aw.max(1));
    let sh = ((SETTINGS_HEIGHT * sf).round() as i32).min(ah.max(1));
    let _ = win.set_size(tauri::PhysicalSize::new(sw as u32, sh as u32));
    // Anchor to the visible cat/keyboard/mouse bounds instead of the window edge:
    // both layouts leave a wide transparent margin around the drawing.
    let regions = app
        .state::<AppState>()
        .hit_regions
        .lock()
        .map(|list| list.clone())
        .unwrap_or_default();
    let (nx0, nx1, ny1) = if regions.is_empty() {
        (0.0, 1.0, 1.0)
    } else {
        let mut nx0 = 1.0f64;
        let mut nx1 = 0.0f64;
        let mut ny1 = 0.0f64;
        for [x, y, w, h] in &regions {
            nx0 = nx0.min(*x);
            nx1 = nx1.max(x + w);
            ny1 = ny1.max(y + h);
        }
        (nx0, nx1, ny1)
    };
    let pet_w = pet_w as f64;
    let pet_h = pet_h as f64;
    let content_left = pet_x as f64 + nx0 * pet_w;
    let content_right = pet_x as f64 + nx1 * pet_w;
    let content_bottom = pet_y as f64 + ny1 * pet_h;

    let mut x = content_right + gap as f64;
    if x + sw as f64 > (ax + aw) as f64 {
        x = content_left - gap as f64 - sw as f64;
    }
    let x = (x.round() as i32).clamp(ax, (ax + aw - sw).max(ax));
    let y = ((content_bottom - sh as f64).round() as i32).clamp(ay, (ay + ah - sh).max(ay));
    #[cfg(all(windows, feature = "win7"))]
    win7::debug_log(format!(
        "settings:place pet={pet_x},{pet_y},{pet_w},{pet_h} size={sw}x{sh} work={ax},{ay},{aw},{ah} target={x},{y}"
    ));
    // Screen points avoid applying the settings window's old display scale.
    #[cfg(target_os = "macos")]
    let position = PhysicalPosition::new(x, y).to_logical::<f64>(sf);
    #[cfg(not(target_os = "macos"))]
    let position = PhysicalPosition::new(x, y);
    let _ = win.set_position(position);
    #[cfg(all(windows, feature = "win7"))]
    win7::set_window_position(win, x, y);
}

// Webview windows must not be created inside an IPC/tray callback on the main
// thread: the inline creation deadlocks WebView2 initialization.
static SETTINGS_CREATE_LOCK: Mutex<()> = Mutex::new(());

fn point_in_rect(pos: PhysicalPosition<i32>, size: tauri::PhysicalSize<u32>, x: f64, y: f64) -> bool {
    x >= pos.x as f64
        && x <= (pos.x + size.width as i32) as f64
        && y >= pos.y as f64
        && y <= (pos.y + size.height as i32) as f64
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

fn settings_modal_active(app: &AppHandle) -> bool {
    app.state::<AppState>()
        .settings_modal_until
        .load(Ordering::Relaxed)
        > now_millis()
}

#[cfg(windows)]
fn settings_window_disabled(win: &WebviewWindow) -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled;
    win.hwnd()
        .map(|handle| unsafe { IsWindowEnabled(handle.0 as _) } == 0)
        .unwrap_or(false)
}

/// Closes on outside clicks are only safe when no native dialog owns the
/// settings window; destroying the webview underneath a live file picker can
/// corrupt the heap.
fn settings_auto_close_allowed(app: &AppHandle, win: &WebviewWindow) -> bool {
    // The appearance editor owns an unsaved draft; close it explicitly.
    if win.label() == "settings" { return false; }
    if settings_modal_active(app) {
        return false;
    }
    #[cfg(windows)]
    if settings_window_disabled(win) {
        return false;
    }
    #[cfg(not(windows))]
    let _ = win;
    true
}

pub(crate) fn close_settings_if_clicked_outside(app: &AppHandle) {
    let Some(settings) = app.get_webview_window("settings") else {
        return;
    };
    if !settings.is_visible().unwrap_or(false) {
        return;
    }
    if !settings_auto_close_allowed(app, &settings) {
        return;
    }
    let Some((cx, cy)) = cursor_pos_for(&settings) else {
        return;
    };
    let (Ok(pos), Ok(size)) = (settings.outer_position(), settings.outer_size()) else {
        return;
    };
    if point_in_rect(pos, size, cx, cy) {
        return;
    }
    let pet_cursor = app
        .get_webview_window("main")
        .and_then(|pet| cursor_pos_for(&pet));
    if let (Some((pet_x, pet_y, pet_w, pet_h)), Some((cx, cy))) =
        (main_window_rect(app), pet_cursor)
    {
        if main_window_is_visible(app)
            && point_in_rect(
                PhysicalPosition::new(pet_x, pet_y),
                tauri::PhysicalSize::new(pet_w as u32, pet_h as u32),
                cx,
                cy,
            )
        {
            let _ = settings.destroy();
            return;
        }
    }
    // Native <select> popups live outside the window but keep it focused, so
    // wait for the click to settle and only close if focus actually moved.
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(160));
        if let Some(settings) = app.get_webview_window("settings") {
            if settings.is_visible().unwrap_or(false)
                && !settings.is_focused().unwrap_or(true)
                && settings_auto_close_allowed(&app, &settings)
            {
                let _ = settings.destroy();
            }
        }
    });
}

pub(crate) fn show_settings_window(app: &AppHandle) {
    if std::env::var_os("DESKBOX_SEVENPAWS_HOME").is_some() {
        let _=settings_navigation::request_box_settings(&config::app_data_dir(),now_millis()/1000);
        return;
    }
    show_appearance_window(app);
}

fn show_appearance_window(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        let Ok(_guard) = SETTINGS_CREATE_LOCK.try_lock() else {
            return;
        };
        show_settings_window_blocking(&app);
    });
}

fn show_water_window(app: &AppHandle) {
    static WATER_CREATE_LOCK: Mutex<()> = Mutex::new(());
    let app = app.clone();
    thread::spawn(move || {
        let Ok(_guard) = WATER_CREATE_LOCK.try_lock() else { return };
        let window = app.get_webview_window("water").map_or_else(
            || tauri::WebviewWindowBuilder::new(&app, "water", tauri::WebviewUrl::App("water.html".into()))
                .title("喵咪 · 喝水提醒")
                .inner_size(390.0, 480.0)
                .min_inner_size(340.0, 400.0)
                .additional_browser_args(BROWSER_ARGS)
                .build()
                .map(|window| {
                    window.on_window_event(|event| {
                        if matches!(event, tauri::WindowEvent::Destroyed) {
                            let _ = std::fs::remove_file(config::app_data_dir().join("water-ledger-request.json"));
                        }
                    });
                    window
                }),
            Ok,
        );
        match window {
            Ok(window) => { let _ = window.show(); let _ = window.set_focus(); }
            Err(error) => eprintln!("failed to open water reminder window: {error}"),
        }
    });
}

#[tauri::command]
fn open_water_reminder(app: AppHandle, window: WebviewWindow) {
    if window.label() == "main" { show_water_window(&app); }
}

fn show_and_place_settings_window(app: &AppHandle, win: &WebviewWindow) {
    #[cfg(windows)]
    windows_zorder::hide_from_taskbar(win);
    #[cfg(target_os = "macos")]
    let _ = macos_window::configure_spaces(win);
    #[cfg(not(all(windows, feature = "win7")))]
    {
        place_settings_window(app, win);
        let _ = win.show();
        let _ = win.set_focus();
    }
    #[cfg(all(windows, feature = "win7"))]
    {
        let _ = win.show();
        place_settings_window(app, win);
        win7::force_tool_window(win);
        let _ = win.set_focus();
        place_settings_window(app, win);
    }
}

fn show_settings_window_blocking(app: &AppHandle) {
    app.state::<AppState>()
        .settings_modal_until
        .store(0, Ordering::Relaxed);
    if let Some(win) = app.get_webview_window("settings") {
        show_and_place_settings_window(app, &win);
        return;
    }
    let built = tauri::WebviewWindowBuilder::new(
        app,
        "settings",
        tauri::WebviewUrl::App("settings.html".into()),
    )
    .title("猫咪外观设置")
    .inner_size(SETTINGS_WIDTH, SETTINGS_HEIGHT)
    .resizable(false)
    .decorations(false)
    .transparent(cfg!(not(all(windows, feature = "win7"))))
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    // Must match the main window: WebView2 rejects a second webview that
    // requests different browser arguments against the shared environment.
    .additional_browser_args(BROWSER_ARGS)
    .visible(false)
    .build();
    match built {
        Ok(win) => show_and_place_settings_window(app, &win),
        Err(e) => eprintln!("failed to open settings window: {e}"),
    }
}

fn show_pet_context_menu(window: &WebviewWindow, own_cat: bool) -> tauri::Result<()> {
    let app = window.app_handle();
    if !is_deskbox_managed() {
        show_settings_window(app);
        return Ok(());
    }

    let panel = MenuItem::with_id(app, "pet_context_box_panel", "BOX控制面板", true, None::<&str>)?;
    let water = MenuItem::with_id(app, "pet_context_water", "喝水", true, None::<&str>)?;
    let sketch = MenuItem::with_id(app, "pet_context_sketch", "你比划我猜", true, None::<&str>)?;
    let appearance = MenuItem::with_id(app, "pet_context_appearance", "猫咪外观", true, None::<&str>)?;
    let teaser_label = if TEASER_WAND_ACTIVE.load(Ordering::Relaxed) { "停止自由逗猫" } else { "自由逗猫" };
    let teaser = MenuItem::with_id(app, "pet_context_teaser_wand", teaser_label,
        window.label() == "main" && cfg!(all(windows, not(feature = "win7"))) &&
            (TEASER_WAND_ACTIVE.load(Ordering::Relaxed) || social::can_practice_wand()), None::<&str>)?;
    let menu = if own_cat && social::in_party() {
        let home = MenuItem::with_id(app, "pet_context_party_home", "回家", true, None::<&str>)?;
        if app.get_webview_window("guest").is_some() {
            let interactions = MenuItem::with_id(app, "pet_context_party_interactions", "聚会互动", true, None::<&str>)?;
            Menu::with_items(app, &[&interactions, &home, &panel, &water, &appearance, &sketch])?
        } else {
            Menu::with_items(app, &[&home, &panel, &water, &appearance, &sketch])?
        }
    } else if window.label() == "main" && !cfg!(feature = "win7") {
        let fish = MenuItem::with_id(app, "pet_context_feed_fish", "喂鱼干", true, None::<&str>)?;
        Menu::with_items(app, &[&panel, &water, &fish, &appearance, &teaser, &sketch])?
    } else {
        Menu::with_items(app, &[&panel, &water, &appearance, &sketch])?
    };
    window.popup_menu(&menu)
}

#[tauri::command]
async fn open_pet_context_menu(window: WebviewWindow, own_cat: Option<bool>) -> Result<(), String> {
    if matches!(window.label(), "main" | "guest") {
        show_pet_context_menu(&window, own_cat.unwrap_or(false)).map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn close_settings(app: AppHandle) {
    // Destroy rather than hide so the settings WebView process exits;
    // show_settings_window recreates the window on demand.
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.destroy();
    }
}

#[tauri::command]
fn set_settings_modal(state: State<'_, AppState>, open: bool) {
    let until = if open {
        now_millis() + SETTINGS_MODAL_TIMEOUT_MS
    } else {
        0
    };
    state.settings_modal_until.store(until, Ordering::Relaxed);
}

#[tauri::command]
fn get_custom_cats(state: State<'_, AppState>) -> Vec<cats::CustomCat> {
    state.custom_cats.lock().unwrap().clone()
}

#[tauri::command]
fn save_custom_cat(
    app: AppHandle,
    state: State<'_, AppState>,
    mut cat: cats::CustomCat,
    activate: bool,
) -> Result<cats::CustomCat, String> {
    let mut list = state.custom_cats.lock().unwrap();
    if cat.id.trim().is_empty() {
        cat.id = cats::unique_cat_id(&cat.name, &list);
    }
    cat.normalize();
    if cats::is_builtin_coat(&cat.id) { cat.id = cats::unique_cat_id(&format!("{}-custom", cat.id), &list); }
    let saved = cat;
    let mut snapshot = list.clone();
    if let Some(existing) = snapshot.iter_mut().find(|c| c.id == saved.id) { *existing = saved.clone(); }
    else {
        if snapshot.len() >= 16 { return Err("最多保存 16 只我的猫".into()); }
        snapshot.push(saved.clone());
    }
    cats::try_save_custom_cats(&snapshot)?;
    *list = snapshot.clone();
    drop(list);

    if activate {
        let mut s = state.settings.lock().unwrap();
        let mut out = s.clone();
        out.coat = saved.id.clone();
        config::try_save_settings(&out)?;
        *s = out.clone();
        drop(s);
        let _ = app.emit("cat-settings", out);
    }
    let _ = app.emit("cat-cats", snapshot);
    Ok(saved)
}

#[tauri::command]
fn delete_custom_cat(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<bool, String> {
    let mut list = state.custom_cats.lock().unwrap();
    let snapshot: Vec<_> = list.iter().filter(|c| c.id != id).cloned().collect();
    if snapshot.len() == list.len() { return Ok(false); }
    cats::try_save_custom_cats(&snapshot)?;
    *list = snapshot.clone();
    drop(list);
    let fallback = {
        let mut s = state.settings.lock().unwrap();
        if s.coat == id {
            s.coat = "tuxedo".to_string();
            save_settings(&s);
            Some(s.clone())
        } else {
            None
        }
    };
    if let Some(out) = fallback {
        let _ = app.emit("cat-settings", out);
    }
    let _ = app.emit("cat-cats", snapshot);
    Ok(true)
}

#[tauri::command]
fn get_mcp_command() -> String {
    std::env::current_exe()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| "喵咪.exe".to_string())
}

#[tauri::command]
fn is_portable_install() -> bool {
    config::is_portable_install()
}

#[tauri::command]
fn create_desktop_shortcut() -> Result<String, String> {
    config::create_desktop_shortcut()
}

#[tauri::command]
fn open_project_page() {
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", "https://github.com/7wdn/7paws"])
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open")
            .arg("https://github.com/7wdn/7paws")
            .spawn();
    }
}

#[tauri::command]
fn open_release_page() {
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", "https://github.com/7wdn/7paws/releases/latest"])
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open")
            .arg("https://github.com/7wdn/7paws/releases/latest")
            .spawn();
    }
}

#[tauri::command]
fn set_hit_regions(window: WebviewWindow, state: State<'_, AppState>, regions: Vec<[f64; 4]>) {
    if window.label() == "guest" {
        *state.guest_hit_regions.lock().unwrap() = sanitize_hit_regions(regions);
    } else if window.label() == "main" {
        *state.hit_regions.lock().unwrap() = sanitize_hit_regions(regions);
    }
}

fn sanitize_hit_regions(regions: Vec<[f64; 4]>) -> Vec<[f64; 4]> {
    let explicitly_empty = regions.is_empty();
    let mut sanitized: Vec<[f64; 4]> = Vec::new();
    for rect in regions.into_iter().take(512) {
        if !rect.iter().all(|n| n.is_finite()) { continue; }
        let x = rect[0].clamp(0.0, 1.0);
        let y = rect[1].clamp(0.0, 1.0);
        let w = rect[2].clamp(0.0, 1.0 - x);
        let h = rect[3].clamp(0.0, 1.0 - y);
        if w > 0.001 && h > 0.001 {
            sanitized.push([x, y, w, h]);
        }
    }
    if sanitized.is_empty() && !explicitly_empty {
        sanitized = default_regions();
    }
    sanitized
}

#[tauri::command]
fn reset_position(app: AppHandle, state: State<'_, AppState>) {
    let mut s = state.settings.lock().unwrap();
    if let Some(win) = app.get_webview_window("main") {
        let sf = win.scale_factor().unwrap_or(1.0);
        let pos = bottom_right_position(&app, &s.keyboard_layout, s.scale, sf);
        #[cfg(not(all(windows, feature = "win7")))]
        let _ = win.set_position(pos);
        #[cfg(all(windows, feature = "win7"))]
        win7::set_position(pos.x, pos.y);
        s.x = Some(pos.x);
        s.y = Some(pos.y);
        save_settings(&s);
        let out = s.clone();
        drop(s);
        let _ = app.emit("cat-settings", out);
    }
}

#[tauri::command]
fn get_app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
fn is_win7_mode() -> bool {
    cfg!(all(windows, feature = "win7"))
}

#[tauri::command]
fn win7_present_frame(request: tauri::ipc::Request<'_>) {
    #[cfg(all(windows, feature = "win7"))]
    {
        let width = request
            .headers()
            .get("x-w")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<u32>().ok())
            .unwrap_or(0);
        let height = request
            .headers()
            .get("x-h")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<u32>().ok())
            .unwrap_or(0);
        if let tauri::ipc::InvokeBody::Raw(bytes) = request.body() {
            win7::submit_rgba_frame(width, height, bytes);
        }
    }
    #[cfg(not(all(windows, feature = "win7")))]
    {
        let _ = request;
    }
}

#[tauri::command]
fn win7_debug_log(message: String) {
    #[cfg(all(windows, feature = "win7"))]
    {
        if message.len() <= 512 {
            win7::debug_log(message);
        }
    }
    #[cfg(not(all(windows, feature = "win7")))]
    {
        let _ = message;
    }
}

#[tauri::command]
fn win7_begin_drag() {
    #[cfg(all(windows, feature = "win7"))]
    win7::begin_drag();
}

#[tauri::command]
fn win7_set_over_head(over: bool) {
    #[cfg(all(windows, feature = "win7"))]
    win7::set_over_head(over);
    #[cfg(not(all(windows, feature = "win7")))]
    {
        let _ = over;
    }
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    #[cfg(all(windows, feature = "win7"))]
    win7::shutdown();
    app.exit(0);
}

fn file_mtime(path: &std::path::Path) -> Option<std::time::SystemTime> {
    std::fs::metadata(path).ok().and_then(|m| m.modified().ok())
}

fn settings_equal_ignoring_position(a: &AppSettings, b: &AppSettings) -> bool {
    let mut a = a.clone();
    let mut b = b.clone();
    a.x = None;
    b.x = None;
    a.y = None;
    b.y = None;
    a == b
}

// The MCP stdio server and hand edits write these files directly; poll them so
// a running pet picks the change up live. Parsing failures are treated as a
// half-written file and skipped until the next tick.
fn start_storage_watcher(
    app: AppHandle,
    settings: Arc<Mutex<AppSettings>>,
    custom_cats: Arc<Mutex<Vec<cats::CustomCat>>>,
) {
    thread::spawn(move || {
        let mut last_settings = file_mtime(&config_path());
        let mut last_cats = file_mtime(&cats::cats_path());
        let root = config::app_data_dir();
        loop {
            thread::sleep(Duration::from_millis(400));
            if settings_navigation::take_appearance_request(&root,now_millis()/1000) {
                show_appearance_window(&app);
            }
            if settings_navigation::take_water_request(&root, now_millis() / 1000) {
                show_water_window(&app);
            }
            let now_cats = file_mtime(&cats::cats_path());
            if now_cats != last_cats {
                last_cats = now_cats;
                if let Some(disk) = cats::try_load_custom_cats() {
                    let changed = {
                        let mut current = custom_cats.lock().unwrap();
                        if *current == disk {
                            false
                        } else {
                            *current = disk.clone();
                            true
                        }
                    };
                    if changed {
                        let fallback = {
                            let mut s = settings.lock().unwrap();
                            if !cats::is_builtin_coat(&s.coat)
                                && !disk.iter().any(|c| c.id == s.coat)
                            {
                                s.coat = "tuxedo".to_string();
                                save_settings(&s);
                                Some(s.clone())
                            } else {
                                None
                            }
                        };
                        let _ = app.emit("cat-cats", disk);
                        if let Some(out) = fallback {
                            let _ = app.emit("cat-settings", out);
                        }
                    }
                }
            }
            let now_settings = file_mtime(&config_path());
            if now_settings != last_settings {
                last_settings = now_settings;
                if let Some(mut disk) = try_load_settings() {
                    let adopted = {
                        let mut s = settings.lock().unwrap();
                        if settings_equal_ignoring_position(&s, &disk) {
                            None
                        } else {
                            if !cats::is_builtin_coat(&disk.coat) {
                                let known = custom_cats
                                    .lock()
                                    .unwrap()
                                    .iter()
                                    .any(|c| c.id == disk.coat);
                                if !known {
                                    disk.coat = "tuxedo".to_string();
                                }
                            }
                            // Window position stays runtime-owned.
                            disk.x = s.x;
                            disk.y = s.y;
                            let prev_scale = s.scale;
                            let prev_layout = s.keyboard_layout.clone();
                            let prev_top = s.always_on_top;
                            *s = disk.clone();
                            Some((disk, prev_scale, prev_layout, prev_top))
                        }
                    };
                    if let Some((out, prev_scale, prev_layout, prev_top)) = adopted {
                        if prev_top != out.always_on_top {
                            if let Some(win) = app.get_webview_window("main") {
                                let _ = win.set_always_on_top(out.always_on_top);
                                #[cfg(all(windows, feature = "win7"))]
                                win7::set_always_on_top(out.always_on_top);
                            }
                        }
                        if (out.scale - prev_scale).abs() > 0.0005
                            || out.keyboard_layout != prev_layout
                        {
                            if let Some(win) = app.get_webview_window("main") {
                                let _ = resize_anchored_bottom_center(
                                    &win,
                                    &out.keyboard_layout,
                                    out.scale,
                                );
                            }
                        }
                        let _ = app.emit("cat-settings", out);
                    }
                }
            }
        }
    });
}

pub fn run_mcp_stdio() {
    mcp::run_stdio();
}

#[cfg(windows)]
pub fn wait_for_process_exit(process_id: u32) {
    windows_zorder::wait_for_process_exit(process_id);
}

#[tauri::command]
fn is_elevated() -> bool {
    #[cfg(windows)]
    {
        windows_zorder::is_elevated_now()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[tauri::command]
fn restart_as_admin(app: AppHandle) -> Result<String, String> {
    #[cfg(windows)]
    {
        windows_zorder::restart_as_admin(app)
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("只有 Windows 支持以管理员身份重启".to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    run_inner(false);
}

#[cfg(windows)]
pub fn run_after_restart() {
    std::thread::sleep(std::time::Duration::from_millis(1_000));
    run_inner(true);
}

fn run_inner(_restarting: bool) {
    #[cfg(windows)]
    let Some(_single_instance_guard) = acquire_single_instance(_restarting) else {
        return;
    };

    #[cfg(all(windows, feature = "win7"))]
    configure_win7_runtime();

    let mut initial = load_settings();
    if std::env::var_os("DESKBOX_SEVENPAWS_HOME").is_some() {
        initial.autostart = false;
        initial.run_as_admin = false;
        initial.mcp_enabled = false;
    }
    #[cfg(windows)]
    if windows_zorder::request_elevated_startup(initial.run_as_admin) {
        std::process::exit(0);
    }
    let custom_cats = Arc::new(Mutex::new(cats::load_custom_cats()));
    if !cats::is_builtin_coat(&initial.coat)
        && !custom_cats
            .lock()
            .unwrap()
            .iter()
            .any(|c| c.id == initial.coat)
    {
        initial.coat = "tuxedo".to_string();
        save_settings(&initial);
    }
    let settings = Arc::new(Mutex::new(initial.clone()));
    let dragging = Arc::new(AtomicBool::new(false));
    let hit_regions = Arc::new(Mutex::new(default_regions()));
    let settings_modal_until = Arc::new(AtomicU64::new(0));

    let settings_setup = settings.clone();
    let cats_setup = custom_cats.clone();
    let drag_setup = dragging.clone();
    let regions_setup = hit_regions.clone();

    tauri::Builder::default()
        .manage(AppState {
            settings: settings.clone(),
            custom_cats: custom_cats.clone(),
            dragging,
            hit_regions,
            guest_hit_regions: Mutex::new(Vec::new()),
            settings_modal_until,
        })
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            {
                // Tray-only pet: no Dock icon, no app menu bar.
                let _ = app
                    .handle()
                    .set_activation_policy(tauri::ActivationPolicy::Accessory);
            }

            let handle = app.handle().clone();
            #[cfg(windows)]
            if let Ok(parent) = std::env::var("DESKBOX_SEVENPAWS_PARENT_PID") {
                if let Ok(pid) = parent.parse::<u32>() {
                    let owner = handle.clone();
                    std::thread::spawn(move || {
                        windows_zorder::wait_for_owner_exit(pid);
                        owner.exit(0);
                    });
                }
            }
            let s = settings_setup.lock().unwrap().clone();

            if s.autostart {
                // Re-register under the new name after the 7paws rename.
                let _ = set_autostart(true);
            }

            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_skip_taskbar(true);
                #[cfg(target_os = "macos")]
                macos_window::configure_spaces(&win)?;
                #[cfg(all(windows, feature = "win7"))]
                win7::debug_log("setup:main_window_found");
                let (w, h) = window_dimensions(&s.keyboard_layout, s.scale);
                let _ = win.set_size(Size::Logical(LogicalSize::new(w, h)));
                let _ = win.set_always_on_top(s.always_on_top);

                let sf = win.scale_factor().unwrap_or(1.0);
                let pw = (w * sf).round() as i32;
                let ph = (h * sf).round() as i32;
                let pos = if let (Some(x), Some(y)) = (s.x, s.y) {
                    clamp_to_primary(&handle, x, y, pw, ph)
                } else {
                    bottom_right_position(&handle, &s.keyboard_layout, s.scale, sf)
                };
                #[cfg(not(all(windows, feature = "win7")))]
                let _ = win.set_position(pos);
                #[cfg(all(windows, feature = "win7"))]
                {
                    if !win7::init(handle.clone(), pos.x, pos.y, pw as u32, ph as u32, s.always_on_top) {
                        win7::debug_log("setup:presenter_init_failed");
                        eprintln!("failed to create the Windows 7 layered presenter");
                    }
                    let _ = win.set_position(PhysicalPosition::new(-30000, -30000));
                    let _ = win.set_ignore_cursor_events(true);
                    let _ = win.show();
                    win7::force_tool_window(&win);
                }
                #[cfg(windows)]
                windows_zorder::hide_from_taskbar(&win);
            } else {
                #[cfg(all(windows, feature = "win7"))]
                win7::debug_log("setup:main_window_missing");
            }

            tray::setup_tray(&handle, settings_setup.clone())?;
            #[cfg(windows)]
            windows_zorder::keep_visible_on_desktop(&handle);
            input_hook::start_global_hooks(handle.clone(), settings_setup.clone());
            runtime::start(handle.clone(), settings_setup.clone());
            #[cfg(windows)]
            windows_zorder::start_guard(handle.clone(), settings_setup.clone(), drag_setup.clone());
            start_hit_test_loop(
                handle.clone(),
                settings_setup.clone(),
                drag_setup.clone(),
                regions_setup.clone(),
            );
            start_position_watcher(handle.clone(), settings_setup.clone());
            start_storage_watcher(handle.clone(), settings_setup.clone(), cats_setup.clone());
            social::start(handle.clone());

            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "pet_context_box_panel" => show_settings_window(app),
            "pet_context_water" => show_water_window(app),
            "pet_context_sketch" => sketch::show_window(app),
            "pet_context_feed_fish" => { let _ = app.emit_to("main", "cat-feed-fish", ()); }
            "pet_context_teaser_wand" => {
                let action=if TEASER_WAND_ACTIVE.load(Ordering::Relaxed) { "stop" } else { "start" };
                let _=app.emit_to("main", "cat-teaser-wand", serde_json::json!({"action":action}));
            }
            "pet_context_appearance" => show_appearance_window(app),
            "pet_context_party_home" => { let _ = app.emit_to("main", "cat-party-home", ()); }
            "pet_context_party_interactions" => { let _ = app.emit_to("guest", "cat-party-interactions", ()); }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            runtime::get_pet_runtime,
            runtime::toggle_pet_pause,
            runtime::pet_local_action,
            social::get_social,
            social::get_wand_portrait_request,
            social::save_wand_portraits,
            water_sync::get_water_sync,
            water_sync::queue_water_operation,
            water_sync::set_water_ledger,
            open_water_reminder,
            sketch::open_sketch_relay,
            sketch::sketch_notice,
            sketch::sketch_request,
            social::submit_social,
            social::submit_wand_pounce,
            social::set_social_activity,
            social::open_social,
            is_deskbox_managed,
            get_settings,
            update_settings,
            open_pet_context_menu,
            close_settings,
            set_settings_modal,
            get_custom_cats,
            save_custom_cat,
            delete_custom_cat,
            get_mcp_command,
            is_portable_install,
            create_desktop_shortcut,
            is_elevated,
            restart_as_admin,
            open_project_page,
            open_release_page,
            set_dragging,
            snap_pet_peek_edge,
            move_pet_window,
            set_hit_regions,
            set_social_headroom,
            set_teaser_wand_active,
            teaser_wand::set_party_wand_position,
            teaser_wand::get_teaser_wand_screen_state,
            teaser_wand::set_teaser_wand_window_pos,
            reset_position,
            get_app_version,
            is_win7_mode,
            win7_present_frame,
            win7_debug_log,
            win7_begin_drag,
            win7_set_over_head,
            quit_app,
        ])
        .run(tauri::generate_context!())
        .expect("error while running 喵咪");
}

#[tauri::command]
fn is_deskbox_managed() -> bool {
    std::env::var_os("DESKBOX_SEVENPAWS_HOME").is_some()
}

#[cfg(test)]
mod tests {
    use super::{cursor_to_window_pixels, point_in_rect};
    use tauri::{PhysicalPosition, PhysicalSize};

    #[test]
    fn edge_peek_distinguishes_side_drags_from_parking_in_corners() {
        let work_origin = PhysicalPosition::new(-1920, 0);
        let work_size = PhysicalSize::new(1920, 1040);
        let pet_size = PhysicalSize::new(420, 300);
        let placement = |x, y, cursor_x, cursor_y| {
            super::peek_snap_position(
                (cursor_x, cursor_y),
                PhysicalPosition::new(x, y),
                pet_size,
                work_origin,
                work_size,
                1.0,
            )
        };
        assert_eq!(placement(-2030, 300, -1830.0, 500.0), Some(("left", PhysicalPosition::new(-1920, 300))));
        assert_eq!(placement(-380, 300, -6.0, 500.0), Some(("right", PhysicalPosition::new(-420, 300))));
        assert_eq!(placement(-2030, 30, -1850.0, 80.0), None);
        assert_eq!(placement(-305, 800, -60.0, 980.0), None);
        assert_eq!(placement(-1930, 300, -1700.0, 500.0), None);
    }

    #[test]
    fn compact_keyboard_selection_survives_reload_and_uses_intermediate_width() {
        for layout in ["65", "87", "98", "104"] {
            let mut settings = super::config::AppSettings::default();
            settings.keyboard_layout = layout.into();
            settings.normalize();
            let json = serde_json::to_string(&settings).unwrap();
            let mut loaded: super::config::AppSettings = serde_json::from_str(&json).unwrap();
            loaded.normalize();
            assert_eq!(loaded.keyboard_layout, layout);
        }
        let compact = super::base_dimensions("98");
        let tkl = super::base_dimensions("87");
        assert!(super::base_dimensions("65").0 < tkl.0);
        assert!(tkl.0 < compact.0);
        assert_eq!(tkl.1, compact.1);
        assert!(compact.0 < super::base_dimensions("104").0);
        assert_eq!(compact.1, super::base_dimensions("104").1);
        let mut invalid = super::config::AppSettings::default();
        invalid.keyboard_layout = "unknown".into();
        invalid.normalize();
        assert_eq!(invalid.keyboard_layout, "65");
    }

    #[test]
    fn hit_regions_keep_all_six_cats_and_reject_non_finite_rectangles() {
        let regions = vec![[0.1, 0.2, 0.03, 0.04]; 216];
        assert_eq!(super::sanitize_hit_regions(regions).len(), 216);
        assert!(super::sanitize_hit_regions(vec![]).is_empty());
        let clean = super::sanitize_hit_regions(vec![[f64::NAN, 0.0, 0.5, 0.5], [0.9, 0.8, 0.5, 0.5]]);
        assert_eq!(clean.len(), 1);
        assert!(clean[0][0] + clean[0][2] <= 1.0);
        assert!(clean[0][1] + clean[0][3] <= 1.0);
    }

    #[test]
    fn secondary_display_cursor_hits_the_window_with_mixed_scales() {
        // Cursor and window share a screen point, but use different pixel scales.
        for (cursor_scale, window_scale) in [(2.0, 1.0), (1.0, 2.0), (2.0, 2.0), (1.0, 1.0)] {
            let cursor = PhysicalPosition::new(1600.0 * cursor_scale, 600.0 * cursor_scale);
            let pos = PhysicalPosition::new(
                (1440.0 * window_scale) as i32,
                (480.0 * window_scale) as i32,
            );
            let size =
                PhysicalSize::new((396.0 * window_scale) as u32, (288.0 * window_scale) as u32);
            let cursor = cursor_to_window_pixels(cursor, cursor_scale, window_scale);
            assert!(point_in_rect(pos, size, cursor.x, cursor.y));
            let rx = (cursor.x - pos.x as f64) / size.width as f64;
            let ry = (cursor.y - pos.y as f64) / size.height as f64;
            assert!((rx - 160.0 / 396.0).abs() < 1e-9);
            assert!((ry - 120.0 / 288.0).abs() < 1e-9);
        }
    }

    #[test]
    fn secondary_displays_left_of_or_above_primary_keep_negative_coordinates() {
        let size = PhysicalSize::new(396, 288);
        for (pos, cursor) in [
            (
                PhysicalPosition::new(-1200, 480),
                PhysicalPosition::new(-2080.0, 1200.0),
            ),
            (
                PhysicalPosition::new(1440, -720),
                PhysicalPosition::new(3200.0, -1200.0),
            ),
        ] {
            let cursor = cursor_to_window_pixels(cursor, 2.0, 1.0);
            assert!(point_in_rect(pos, size, cursor.x, cursor.y));
        }
    }

    #[test]
    fn outside_click_checks_use_the_target_windows_scale() {
        let cursor = PhysicalPosition::new(3200.0, 1200.0);
        let pet_pos = PhysicalPosition::new(1440, 480);
        let pet_size = PhysicalSize::new(396, 288);
        let settings_pos = PhysicalPosition::new(3400, 400);
        let settings_size = PhysicalSize::new(488, 1032);

        let settings_cursor = cursor_to_window_pixels(cursor, 2.0, 2.0);
        assert!(!point_in_rect(
            settings_pos,
            settings_size,
            settings_cursor.x,
            settings_cursor.y,
        ));
        let pet_cursor = cursor_to_window_pixels(cursor, 2.0, 1.0);
        assert!(point_in_rect(pet_pos, pet_size, pet_cursor.x, pet_cursor.y));

        let outside = cursor_to_window_pixels(PhysicalPosition::new(4000.0, 1200.0), 2.0, 1.0);
        assert!(!point_in_rect(pet_pos, pet_size, outside.x, outside.y));
    }
}
