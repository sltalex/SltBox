//! KuroCat KylinOS V10 SP1 application runtime: AppState, full frontend IPC dispatcher,
//! side menu & live capture window management, XShape hit-test loop, Edge-Peek, MCP & OBS.

use crate::bridge_server::{BridgeServer, IpcReply};
use crate::bubble_headroom::{self, BubbleHeadroom};
use crate::cats::{all_cats, cat_exists, cats_path, sanitize_cat_id};
use crate::config::{
    self, config_path, load_settings, normalize_keyboard_layout, normalize_keyboard_orientation,
    normalize_tail_key_ids, normalize_tail_key_mode, save_settings, set_windows_autostart,
    try_save_settings, AppSettings,
};
use crate::gtk_shell::{self, GtkWindowManager, WindowCreateOptions};
use crate::handover_stage::{self, HandoverStage};
use crate::linux_webview::{build_linux_input_region_shape, LinuxInputRegionSpec};
use crate::{game_detect, gamepad, input_hook, mcp, obs, privacy, tray, updater};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};
use tauri::{
    AppHandle, Emitter, Listener, LogicalSize, Manager, PhysicalPosition, WebviewWindow,
};

pub const BASE_WIDTH: f64 = 420.0;
pub const BASE_HEIGHT: f64 = 440.0;
pub const BASE_WIDTH_98: f64 = 480.0;
pub const BASE_HEIGHT_98: f64 = 450.0;
pub const BASE_WIDTH_108: f64 = 540.0;
pub const BASE_HEIGHT_108: f64 = 456.0;
pub const MIN_WINDOW_WIDTH: f64 = 100.0;
pub const MIN_WINDOW_HEIGHT: f64 = 100.0;
const SIDE_MENU_LOGICAL_W: f64 = 298.0;
const SIDE_MENU_IDLE_DESTROY_SECS: u64 = 10;
const PERIODIC_WEBVIEW_TRIM_STARTUP_SETTLE_SECS: u64 = 12;
const PERIODIC_WEBVIEW_TRIM_CHECK_INTERVAL_SECS: u64 = 30;
const PERIODIC_WEBVIEW_TRIM_MIN_INTERVAL_SECS: u64 = 90;
const PERIODIC_WEBVIEW_TRIM_INPUT_QUIET_MS: u64 = 2_500;

pub fn base_dimensions(layout: &str) -> (f64, f64) {
    match layout {
        "108" => (BASE_WIDTH_108, BASE_HEIGHT_108),
        "98" => (BASE_WIDTH_98, BASE_HEIGHT_98),
        _ => (BASE_WIDTH, BASE_HEIGHT),
    }
}

pub fn window_dimensions(layout: &str, scale: f64) -> (f64, f64) {
    let (bw, bh) = base_dimensions(layout);
    let s = scale.clamp(0.20, 1.50);
    (
        (bw * s).round().max(MIN_WINDOW_WIDTH),
        (bh * s).round().max(MIN_WINDOW_HEIGHT),
    )
}

pub fn banner_hit_ry_limit(win_log_h: f64) -> f64 {
    (54.0 / win_log_h.max(1.0)).clamp(0.19, 0.55)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowCursorInfo {
    rel_x: f64,
    rel_y: f64,
    inside_window: bool,
    over_cat: bool,
    alt_override: bool,
    hover_fade: bool,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TailPickerBounds {
    pub toolbar: [f64; 4],
    pub keyboard: [f64; 4],
    pub close_button: [f64; 4],
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AdminStatus {
    supported: bool,
    elevated: bool,
    mac_input_diag: bool,
    linux_wayland_input_hint: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PetRuntimeStatus {
    visible: bool,
    paused_guard: bool,
}

pub struct AppState {
    pub settings: Arc<Mutex<AppSettings>>,
    pub menu_open: Arc<AtomicBool>,
    pub menu_anchor_tray: Arc<AtomicBool>,
    pub tail_picker_bounds: Arc<Mutex<Option<TailPickerBounds>>>,
    pub menu_creating: Arc<AtomicBool>,
    pub live_creating: Arc<AtomicBool>,
    pub menu_close_gen: Arc<AtomicU64>,
    pub menu_opened_at: Arc<Mutex<Instant>>,
    pub dragging: Arc<AtomicBool>,
    pub mcp_enabled: Arc<AtomicBool>,
    pub update_banner_open: Arc<AtomicBool>,
    pub treat_active: Arc<AtomicBool>,
    pub fishing_active: Arc<AtomicBool>,
    pub fishing_snapshot: Mutex<Option<Value>>,
    pub display_sleeping: Arc<AtomicBool>,
    pub paused_guard: Arc<AtomicBool>,
    pub peek_edge: Arc<Mutex<String>>,
    pub peek_preview_edge: Arc<Mutex<String>>,
    pub bridge: Arc<BridgeServer>,
    pub win_mgr: Arc<GtkWindowManager>,
    pub icon_path: String,
}

static LINUX_LIVE_PREVIEW_RAN: AtomicBool = AtomicBool::new(false);
static APP_SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);
static LIVE_WINDOW_OPEN: AtomicBool = AtomicBool::new(false);

#[inline]
pub fn is_live_window_open() -> bool {
    LIVE_WINDOW_OPEN.load(Ordering::Acquire)
}

pub fn linux_window_client_rect(win: &WebviewWindow) -> Option<(i32, i32, u32, u32)> {
    let pos = win.inner_position().or_else(|_| win.outer_position()).ok()?;
    let size = win.inner_size().or_else(|_| win.outer_size()).ok()?;
    Some((pos.x, pos.y, size.width, size.height))
}

pub fn should_hide_desktop_pet(s: &AppSettings) -> bool {
    (s.obs_enabled && s.obs_hide_pet) || (s.live_capture_enabled && s.live_hide_pet)
}

pub fn is_pet_visible(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

fn current_pet_runtime_status(app: &AppHandle) -> PetRuntimeStatus {
    PetRuntimeStatus {
        visible: is_pet_visible(app),
        paused_guard: app.state::<AppState>().paused_guard.load(Ordering::SeqCst),
    }
}

pub fn set_pet_visible(app: &AppHandle, visible: bool) {
    let state = app.state::<AppState>();
    let saved_position = {
        let settings = state.settings.lock().unwrap();
        settings.x.zip(settings.y)
    };
    if let Some(win) = app.get_webview_window("main") {
        if visible {
            let was_visible = win.is_visible().unwrap_or(false);
            let menu_was_open = state.menu_open.load(Ordering::Acquire);
            if menu_was_open {
                *state.menu_opened_at.lock().unwrap() = Instant::now();
            }
            let _ = win.show();
            if !was_visible {
                if let Some((x, y)) = saved_position {
                    let ins = bubble_headroom::insets_phys(app);
                    let _ = win.set_position(PhysicalPosition::new(x - ins.left, y - ins.top));
                }
            }
            if menu_was_open {
                *state.menu_opened_at.lock().unwrap() = Instant::now();
                if let Some(menu_win) = app.get_webview_window("menu") {
                    if menu_win.is_visible().unwrap_or(false) {
                        let _ = menu_win.set_always_on_top(true);
                        let _ = menu_win.set_focus();
                    }
                }
            }
        } else {
            if win.is_visible().unwrap_or(false) {
                if let Some((x, y, _, _)) = linux_window_client_rect(&win) {
                    let ins = bubble_headroom::insets_phys(app);
                    let mut settings = state.settings.lock().unwrap();
                    settings.x = Some(x + ins.left);
                    settings.y = Some(y + ins.top);
                    save_settings(&settings);
                }
            }
            let _ = win.hide();
        }
    }
    let _ = app.emit("kuro-pet-visibility", visible);
}

fn keep_open_menu_above_pet(app: &AppHandle) {
    let state = app.state::<AppState>();
    if !state.menu_open.load(Ordering::Acquire) {
        return;
    }
    let Some(menu_win) = app.get_webview_window("menu") else {
        return;
    };
    if !menu_win.is_visible().unwrap_or(false) {
        return;
    }
    *state.menu_opened_at.lock().unwrap() = Instant::now();
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let state = handle.state::<AppState>();
        if !state.menu_open.load(Ordering::Acquire) {
            return;
        }
        if let Some(w) = handle.get_webview_window("menu") {
            *state.menu_opened_at.lock().unwrap() = Instant::now();
            let _ = w.set_always_on_top(true);
            let _ = w.set_focus();
        }
    });
}

pub fn set_pet_always_on_top_with_yield(app: &AppHandle, on_top: bool, _yield_fullscreen: bool) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_always_on_top(on_top);
        if on_top {
            keep_open_menu_above_pet(app);
        }
    }
}

pub fn set_pet_always_on_top(app: &AppHandle, on_top: bool) {
    let yield_fs = app
        .state::<AppState>()
        .settings
        .lock()
        .map(|s| s.yield_on_fullscreen)
        .unwrap_or(false);
    set_pet_always_on_top_with_yield(app, on_top, yield_fs);
}

fn compute_anchored_resize_pos(
    peek_edge: &str,
    old_x: i32,
    old_y: i32,
    old_w: i32,
    old_h: i32,
    new_w: i32,
    new_h: i32,
) -> (i32, i32) {
    match peek_edge {
        "left" => (old_x, old_y + (old_h - new_h) / 2),
        "right" => (old_x + old_w - new_w, old_y + (old_h - new_h) / 2),
        _ => (old_x + old_w - new_w, old_y + old_h - new_h),
    }
}

fn resize_window_anchored_bottom_right(
    win: &WebviewWindow,
    layout: &str,
    scale: f64,
) -> Option<(i32, i32)> {
    handover_stage::cancel(win.app_handle());
    bubble_headroom::collapse_for_resize(win.app_handle());
    let (new_w, new_h) = window_dimensions(layout, scale);
    let sf = win.scale_factor().unwrap_or(1.0);
    let result = if let Some((old_x, old_y, old_w, old_h)) = linux_window_client_rect(win) {
        let new_phys_w = (new_w * sf).round() as i32;
        let new_phys_h = (new_h * sf).round() as i32;
        let peek_edge = win
            .app_handle()
            .state::<AppState>()
            .peek_edge
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| "none".to_string());
        let (nx, ny) = compute_anchored_resize_pos(
            &peek_edge,
            old_x,
            old_y,
            old_w as i32,
            old_h as i32,
            new_phys_w,
            new_phys_h,
        );
        let (nx, ny) = (nx.max(0), ny.max(0));
        let _ = win.set_logical_size(LogicalSize::new(new_w, new_h));
        let _ = win.set_position(PhysicalPosition::new(nx, ny));
        Some((nx, ny))
    } else {
        None
    };
    bubble_headroom::notify_resize_settled(win.app_handle());
    result
}

fn default_bottom_right_position(app: &AppHandle, win_w: i32, win_h: i32) -> (i32, i32) {
    if let Some(win) = app.get_webview_window("main") {
        if let Ok(Some(mon)) = win.primary_monitor() {
            let work = mon.work_area();
            let wx = work.position.x;
            let wy = work.position.y;
            let ww = work.size.width as i32;
            let wh = work.size.height as i32;
            if ww >= 320 && wh >= 240 {
                let sf = mon.scale_factor().max(1.0);
                let margin = (24.0 * sf).round() as i32;
                return (
                    (wx + ww - win_w - margin).max(wx),
                    (wy + wh - win_h - margin).max(wy),
                );
            }
        }
    }
    let (sw, sh) = input_hook::linux_hook::primary_screen_size();
    ((sw - win_w - 24).max(0), (sh - win_h - 68).max(0))
}

pub fn reset_window_position(app: &AppHandle) {
    handover_stage::cancel(app);
    bubble_headroom::collapse_for_resize(app);
    clear_peek_state(app);
    if let Some(win) = app.get_webview_window("main") {
        let state = app.state::<AppState>();
        let (layout, scale) = {
            let s = state.settings.lock().unwrap();
            (s.keyboard_layout.clone(), s.scale)
        };
        let sf = win.scale_factor().unwrap_or(1.0);
        let (lw, lh) = window_dimensions(&layout, scale);
        let pw = (lw * sf).round() as i32;
        let ph = (lh * sf).round() as i32;
        let (nx, ny) = default_bottom_right_position(app, pw, ph);
        let _ = win.set_logical_size(LogicalSize::new(lw, lh));
        let _ = win.set_position(PhysicalPosition::new(nx, ny));
        let updated = {
            let mut s = state.settings.lock().unwrap();
            s.x = Some(nx);
            s.y = Some(ny);
            save_settings(&s);
            s.clone()
        };
        bubble_headroom::notify_resize_settled(app);
        let _ = app.emit("kuro-settings", updated);
        reposition_context_menu_if_open(app);
    } else {
        bubble_headroom::notify_resize_settled(app);
    }
}

fn compute_side_menu_pos(
    pet_rect: (i32, i32, i32, i32),
    work_area: (i32, i32, i32, i32),
    menu_size: (i32, i32),
    gap: i32,
    pad: i32,
) -> (i32, i32) {
    let (px, py, pw, ph) = pet_rect;
    let (wx, wy, ww, wh) = work_area;
    let (mw, mh) = menu_size;

    let min_x = wx + pad;
    let max_x = (wx + ww - mw - pad).max(min_x);
    let min_y = wy + pad;
    let max_y = (wy + wh - mh - pad).max(min_y);

    let space_left = (px - gap) - min_x;
    let space_right = (wx + ww - pad) - (px + pw + gap);

    if space_left >= mw {
        return (
            (px - mw - gap).clamp(min_x, max_x),
            (py + ph - mh).clamp(min_y, max_y),
        );
    }
    if space_right >= mw {
        return (
            (px + pw + gap).clamp(min_x, max_x),
            (py + ph - mh).clamp(min_y, max_y),
        );
    }
    let space_above = (py - gap) - min_y;
    if space_above >= mh {
        return (
            (px + (pw - mw) / 2).clamp(min_x, max_x),
            (py - mh - gap).clamp(min_y, max_y),
        );
    }
    let mx = if space_left >= space_right { min_x } else { max_x };
    (mx, (py + ph - mh).clamp(min_y, max_y))
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct VisualHorizontalBounds {
    left: f64,
    right: f64,
}

fn side_menu_geometry(
    app: &AppHandle,
    visual_bounds: Option<VisualHorizontalBounds>,
) -> Option<(i32, i32, f64, f64)> {
    let main_win = app.get_webview_window("main")?;
    let sf = main_win.scale_factor().unwrap_or(1.0);
    let (raw_x, raw_y, raw_w, raw_h) = linux_window_client_rect(&main_win)?;
    let (px, py, pw, ph) =
        bubble_headroom::strip_headroom_rect(app, raw_x, raw_y, raw_w as i32, raw_h as i32);
    let pet_w = handover_stage::hit_width(app, sf, f64::from(pw)).round() as i32;
    let mut pet_rect = (px, py, pet_w, ph);
    if let Some(vb) = visual_bounds {
        if vb.left.is_finite() && vb.right.is_finite() && vb.right > vb.left + 20.0 {
            let (rx, ry, rw, rh) = pet_rect;
            let min_w = (120.0 * sf).round() as i32;
            let left_phys = (vb.left * sf).round().clamp(0.0, (rw - min_w).max(0) as f64) as i32;
            let right_phys = (vb.right * sf)
                .round()
                .clamp((left_phys + min_w) as f64, rw as f64) as i32;
            pet_rect = (rx + left_phys, ry, (right_phys - left_phys).max(min_w), rh);
        }
    } else if app.state::<AppState>().fishing_active.load(Ordering::Relaxed) {
        // Fallback when opened from system tray while fishing: trim the invisible mouse/keyboard right air
        let (rx, ry, rw, rh) = pet_rect;
        let trimmed_w = (f64::from(rw) * 0.64).round().max(120.0 * sf) as i32;
        pet_rect = (rx, ry, trimmed_w.min(rw), rh);
    }

    let mon = main_win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| main_win.primary_monitor().ok().flatten());
    let work_area = if let Some(m) = mon {
        let w = m.work_area();
        if w.size.width > 0 && w.size.height > 0 {
            (
                w.position.x,
                w.position.y,
                w.size.width as i32,
                w.size.height as i32,
            )
        } else {
            let mp = m.position();
            let ms = m.size();
            let bar = (46.0 * sf).round() as i32;
            (mp.x, mp.y, ms.width as i32, (ms.height as i32 - bar).max(320))
        }
    } else {
        let (sw, sh) = input_hook::linux_hook::primary_screen_size();
        (0, 0, sw, (sh - 48).max(320))
    };

    let mon_logical_h = work_area.3 as f64 / sf.max(0.5);
    let menu_logical_h = (mon_logical_h - 24.0).clamp(360.0, 608.0);
    let mw = (SIDE_MENU_LOGICAL_W * sf).round() as i32;
    let mh = (menu_logical_h * sf).round() as i32;
    let gap = (10.0 * sf).round() as i32;
    let pad = (10.0 * sf).round() as i32;
    let (mx, my) = compute_side_menu_pos(pet_rect, work_area, (mw, mh), gap, pad);
    Some((mx, my, SIDE_MENU_LOGICAL_W, menu_logical_h))
}

fn compute_tray_menu_pos(
    anchor: (i32, i32),
    full_mon: (i32, i32, i32, i32),
    work_area: (i32, i32, i32, i32),
    menu_size: (i32, i32),
    pad: i32,
) -> (i32, i32) {
    let (ax, ay) = anchor;
    let (mx0, my0, mw0, _mh0) = full_mon;
    let (wx, wy, ww, wh) = work_area;
    let (mw, mh) = menu_size;

    let min_x = wx + pad;
    let max_x = (wx + ww - mw - pad).max(min_x);
    let min_y = wy + pad;
    let max_y = (wy + wh - mh - pad).max(min_y);

    // Left vertical panel
    if wx > mx0 && ax < wx {
        let my = (ay - mh / 2).clamp(min_y, max_y);
        return (min_x, my);
    }
    // Right vertical panel
    if wx + ww < mx0 + mw0 && ax >= wx + ww {
        let my = (ay - mh / 2).clamp(min_y, max_y);
        return (max_x, my);
    }
    // Top panel
    if (wy > my0 && ay < wy) || ay < wy + wh / 3 {
        let mx = (ax - mw / 2).clamp(min_x, max_x);
        return (mx, min_y);
    }
    // Bottom panel (default on UKUI / KylinOS V10)
    let mx = (ax - mw / 2).clamp(min_x, max_x);
    (mx, max_y)
}

fn tray_menu_geometry(app: &AppHandle, anchor: (i32, i32)) -> Option<(i32, i32, f64, f64)> {
    let main_win = app.get_webview_window("main")?;
    let monitors = main_win.available_monitors().unwrap_or_default();
    let (ax, ay) = anchor;

    let matched = monitors
        .iter()
        .find(|m| {
            let p = m.position();
            let s = m.size();
            ax >= p.x && ax < p.x + s.width as i32 && ay >= p.y && ay < p.y + s.height as i32
        })
        .cloned()
        .or_else(|| {
            monitors.into_iter().min_by_key(|m| {
                let p = m.position();
                let s = m.size();
                let cx = p.x + (s.width as i32) / 2;
                let cy = p.y + (s.height as i32) / 2;
                let dx = i64::from(ax - cx);
                let dy = i64::from(ay - cy);
                dx * dx + dy * dy
            })
        })
        .or_else(|| main_win.primary_monitor().ok().flatten());

    let (sf, full_mon, work_area) = if let Some(mon) = matched {
        let sf = mon.scale_factor().max(0.5);
        let mp = mon.position();
        let ms = mon.size();
        let full = (mp.x, mp.y, ms.width as i32, ms.height as i32);
        let wa = mon.work_area();
        let work = if wa.size.width > 0 && wa.size.height > 0 {
            (
                wa.position.x,
                wa.position.y,
                wa.size.width as i32,
                wa.size.height as i32,
            )
        } else {
            let taskbar_margin = (48.0 * sf).round() as i32;
            (
                mp.x,
                mp.y,
                ms.width as i32,
                (ms.height as i32 - taskbar_margin).max(320),
            )
        };
        (sf, full, work)
    } else {
        let sf = main_win.scale_factor().unwrap_or(1.0).max(0.5);
        let (sw, sh) = input_hook::linux_hook::primary_screen_size();
        let full = (0, 0, sw, sh);
        let work = (0, 0, sw, (sh - 48).max(320));
        (sf, full, work)
    };

    let mon_logical_h = work_area.3 as f64 / sf;
    let menu_logical_h = (mon_logical_h - 24.0).clamp(360.0, 608.0);
    let mw = (SIDE_MENU_LOGICAL_W * sf).round() as i32;
    let mh = (menu_logical_h * sf).round() as i32;
    let pad = (10.0 * sf).round() as i32;
    let (mx, my) = compute_tray_menu_pos(anchor, full_mon, work_area, (mw, mh), pad);
    Some((mx, my, SIDE_MENU_LOGICAL_W, menu_logical_h))
}

fn reposition_context_menu_if_open(app: &AppHandle) {
    if app.state::<AppState>().menu_anchor_tray.load(Ordering::Acquire) {
        return;
    }
    let Some(menu_win) = app.get_webview_window("menu") else {
        return;
    };
    if !menu_win.is_visible().unwrap_or(false) {
        return;
    }
    if let Some((mx, my, lw, lh)) = side_menu_geometry(app, None) {
        let _ = menu_win.set_logical_size(LogicalSize::new(lw, lh));
        let _ = menu_win.set_position(PhysicalPosition::new(mx, my));
    }
}

fn should_run_periodic_webview_trim(
    elapsed_since_last_trim: Duration,
    min_interval: Duration,
    menu_open: bool,
    dragging: bool,
    recent_input: bool,
    shutting_down: bool,
) -> bool {
    !shutting_down
        && elapsed_since_last_trim >= min_interval
        && !menu_open
        && !dragging
        && !recent_input
}

pub fn trim_os_idle_memory(_app: &tauri::AppHandle, force: bool) {
    trim_kylin_memory(force);
}

fn trim_kylin_memory(force: bool) {
    if APP_SHUTTING_DOWN.load(Ordering::Acquire) {
        return;
    }
    static LAST_TRIM_MS: AtomicU64 = AtomicU64::new(0);
    let now_ms = SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let prev = LAST_TRIM_MS.load(Ordering::Relaxed);
    if !force && now_ms.saturating_sub(prev) < 8_000 {
        return;
    }
    LAST_TRIM_MS.store(now_ms, Ordering::Relaxed);
    gtk_shell::trim_memory();
}

fn start_periodic_memory_trim(app: AppHandle) {
    let _ = std::thread::Builder::new()
        .name("kuro-kylin-trim".to_string())
        .spawn(move || {
            std::thread::sleep(Duration::from_secs(
                PERIODIC_WEBVIEW_TRIM_STARTUP_SETTLE_SECS,
            ));
            if APP_SHUTTING_DOWN.load(Ordering::Acquire) {
                return;
            }
            trim_kylin_memory(true);

            let check_interval = Duration::from_secs(PERIODIC_WEBVIEW_TRIM_CHECK_INTERVAL_SECS);
            let min_interval = Duration::from_secs(PERIODIC_WEBVIEW_TRIM_MIN_INTERVAL_SECS);
            let mut last_trim = Instant::now();
            loop {
                std::thread::sleep(check_interval);
                let shutting_down = APP_SHUTTING_DOWN.load(Ordering::Acquire);
                if shutting_down {
                    break;
                }
                let state = app.state::<AppState>();
                let menu_open = state.menu_open.load(Ordering::Acquire)
                    || state.menu_creating.load(Ordering::Acquire);
                let dragging = state.dragging.load(Ordering::Acquire);
                let recent_input =
                    input_hook::has_recent_key_or_click(PERIODIC_WEBVIEW_TRIM_INPUT_QUIET_MS);
                if should_run_periodic_webview_trim(
                    last_trim.elapsed(),
                    min_interval,
                    menu_open,
                    dragging,
                    recent_input,
                    shutting_down,
                ) {
                    trim_kylin_memory(false);
                    last_trim = Instant::now();
                }
            }
        });
}

fn schedule_side_menu_idle_destroy(app: AppHandle) {
    let gen = app
        .state::<AppState>()
        .menu_close_gen
        .fetch_add(1, Ordering::AcqRel)
        + 1;
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(SIDE_MENU_IDLE_DESTROY_SECS));
        if APP_SHUTTING_DOWN.load(Ordering::Acquire) {
            return;
        }
        let state = app.state::<AppState>();
        if state.menu_open.load(Ordering::Acquire)
            || state.menu_creating.load(Ordering::Acquire)
            || state.menu_close_gen.load(Ordering::Acquire) != gen
        {
            return;
        }
        let handle = app.clone();
        let destroyed = gtk_shell::dispatch_main_sync(move || {
            if APP_SHUTTING_DOWN.load(Ordering::Acquire) {
                return false;
            }
            let state = handle.state::<AppState>();
            let should_destroy = !state.menu_open.load(Ordering::Acquire)
                && !state.menu_creating.load(Ordering::Acquire)
                && state.menu_close_gen.load(Ordering::Acquire) == gen;
            if should_destroy {
                if let Some(menu_win) = handle.get_webview_window("menu") {
                    let _ = menu_win.destroy();
                    return true;
                }
            }
            false
        });
        if destroyed && !APP_SHUTTING_DOWN.load(Ordering::Acquire) {
            std::thread::sleep(Duration::from_millis(250));
            trim_kylin_memory(true);
        }
    });
}

fn open_context_menu_with_anchor(
    app: &AppHandle,
    tray_anchor: Option<(i32, i32)>,
    visual_bounds: Option<VisualHorizontalBounds>,
) -> Result<(), String> {
    let (geom, anchored_to_tray) = match tray_anchor {
        Some(anchor) => match tray_menu_geometry(app, anchor) {
            Some(g) => (Some(g), true),
            None => (side_menu_geometry(app, visual_bounds), false),
        },
        None => (side_menu_geometry(app, visual_bounds), false),
    };
    let Some((mx, my, lw, lh)) = geom else {
        return Err("menu_geometry returned None".into());
    };
    let state = app.state::<AppState>();
    state.menu_close_gen.fetch_add(1, Ordering::AcqRel);

    if app.get_webview_window("menu").is_none() {
        if state
            .menu_creating
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return Ok(());
        }
        let url = state.bridge.page_url("menu.html");
        let init_script = state.bridge.build_init_script("menu");
        let res = state.win_mgr.create_window(WindowCreateOptions {
            label: "menu".to_string(),
            title: "KuroCat Menu".to_string(),
            url,
            init_script,
            icon_path: state.icon_path.clone(),
            width: lw.round() as i32,
            height: lh.round() as i32,
            decorated: false,
            resizable: false,
            transparent: true,
            always_on_top: true,
            skip_taskbar: true,
            accept_focus: true,
            initial_visible: false,
        });
        state.menu_creating.store(false, Ordering::Release);
        res.map_err(|e| e.to_string())?;
    }

    *state.menu_opened_at.lock().unwrap() = Instant::now();
    state
        .menu_anchor_tray
        .store(anchored_to_tray, Ordering::Release);
    state.menu_open.store(true, Ordering::Release);

    if let Some(menu_win) = app.get_webview_window("menu") {
        let _ = menu_win.set_position(PhysicalPosition::new(mx, my));
        let _ = menu_win.set_logical_size(LogicalSize::new(lw, lh));
        let _ = menu_win.set_always_on_top(true);
        let _ = menu_win.show();
        let _ = menu_win.set_position(PhysicalPosition::new(mx, my));
        let _ = menu_win.set_focus();
    }
    let _ = app.emit("kuro-menu-opened", ());
    Ok(())
}

pub fn open_context_menu(
    app: &AppHandle,
    visual_bounds: Option<VisualHorizontalBounds>,
) -> Result<(), String> {
    open_context_menu_with_anchor(app, None, visual_bounds)
}

pub fn open_context_menu_from_tray(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let paused = state.paused_guard.load(Ordering::SeqCst);
    let visible = is_pet_visible(app);
    let tray_anchor = if paused || !visible {
        input_hook::linux_hook::cursor_pos()
            .or_else(|| input_hook::linux_hook::query_pointer_state().map(|(x, y, _)| (x, y)))
    } else {
        None
    };
    open_context_menu_with_anchor(app, tray_anchor, None)
}

pub fn close_context_menu(app: &AppHandle) {
    if let Some(menu_win) = app.get_webview_window("menu") {
        let _ = menu_win.hide();
    }
    app.state::<AppState>()
        .menu_open
        .store(false, Ordering::Relaxed);
    schedule_side_menu_idle_destroy(app.clone());
}

pub fn sync_live_capture_window(app: &AppHandle, enabled: bool, layout: &str) {
    let state = app.state::<AppState>();
    if !enabled {
        LIVE_WINDOW_OPEN.store(false, Ordering::Release);
        if let Some(w) = app.get_webview_window("live") {
            let _ = w.destroy();
        }
        return;
    }

    let (lw, lh) = window_dimensions(layout, 1.0);

    if let Some(existing) = app.get_webview_window("live") {
        let _ = existing.set_logical_size(LogicalSize::new(lw, lh));
        let _ = existing.show();
        LIVE_WINDOW_OPEN.store(true, Ordering::Release);
        return;
    }

    if state
        .live_creating
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }

    let url = state.bridge.page_url("obs.html?live=1");
    let init_script = state.bridge.build_init_script("live");
    let created = state.win_mgr.create_window(WindowCreateOptions {
        label: "live".to_string(),
        title: "KuroCat Live".to_string(),
        url,
        init_script,
        icon_path: state.icon_path.clone(),
        width: lw.round() as i32,
        height: lh.round() as i32,
        decorated: false,
        resizable: true,
        transparent: false,
        always_on_top: false,
        skip_taskbar: false,
        accept_focus: true,
        initial_visible: true,
    });
    if created.is_ok() {
        LIVE_WINDOW_OPEN.store(true, Ordering::Release);
    }
    state.live_creating.store(false, Ordering::Release);
}

fn close_live_capture_window(app: &AppHandle) {
    let state = app.state::<AppState>();
    LIVE_WINDOW_OPEN.store(false, Ordering::Release);
    if let Some(w) = app.get_webview_window("live") {
        let _ = w.destroy();
    }
    let updated = {
        let mut s = state.settings.lock().unwrap();
        if !s.live_capture_enabled && !s.live_hide_pet {
            return;
        }
        s.live_capture_enabled = false;
        s.live_hide_pet = false;
        save_settings(&s);
        s.clone()
    };
    if !state.paused_guard.load(Ordering::Relaxed) && !should_hide_desktop_pet(&updated) {
        set_pet_visible(app, true);
    }
    tray::sync_tray_from_app(app);
    let _ = app.emit("kuro-settings", updated);
}

pub fn trigger_treat_feed_internal(app: &AppHandle, flavor: Option<String>) {
    close_context_menu(app);
    let state = app.state::<AppState>();
    let resolved_flavor = {
        let mut s = state.settings.lock().unwrap();
        if s.cat_breed == "dafeiyu" {
            state.treat_active.store(false, Ordering::Relaxed);
            return;
        }
        if let Some(raw) = flavor {
            let norm = config::normalize_treat_flavor(&raw);
            if s.treat_flavor != norm {
                s.treat_flavor = norm.clone();
                save_settings(&s);
                let _ = app.emit("kuro-settings", s.clone());
            }
            norm
        } else {
            config::normalize_treat_flavor(&s.treat_flavor)
        }
    };
    if !state.paused_guard.load(Ordering::Relaxed) {
        set_pet_visible(app, true);
    }
    handover_stage::cancel(app);
    state.treat_active.store(true, Ordering::Relaxed);
    let _ = app.emit(
        "kuro-treat-feed",
        json!({ "action": "start", "flavor": resolved_flavor }),
    );
}

fn should_cancel_handover_stage_on_settings_change(
    prev: &AppSettings,
    next: &AppSettings,
) -> bool {
    if prev == next {
        return false;
    }
    let mut next_ignoring_breed = next.clone();
    next_ignoring_breed.cat_breed = prev.cat_breed.clone();
    if *prev == next_ignoring_breed
        && next.lao_wu_handover
        && next.render_mode != "2d"
        && next.cat_breed != "dafeiyu"
        && prev.cat_breed != "dafeiyu"
    {
        return false;
    }
    true
}

pub fn update_settings(app: &AppHandle, mut patch: AppSettings) -> AppSettings {
    let state = app.state::<AppState>();
    patch.scale = patch.scale.clamp(0.20, 1.50);
    patch.opacity = config::normalize_opacity(patch.opacity);
    patch.sound_volume = config::normalize_sound_volume(patch.sound_volume);
    let clean_breed = sanitize_cat_id(&patch.cat_breed);
    patch.cat_breed = if cat_exists(&clean_breed) {
        clean_breed
    } else {
        "black".to_string()
    };
    if patch.mcp_port == 0 {
        patch.mcp_port = 27420;
    }
    if patch.obs_port == 0 {
        patch.obs_port = 27421;
    }
    if !patch.obs_enabled {
        patch.obs_hide_pet = false;
    }
    if !patch.live_capture_enabled {
        patch.live_hide_pet = false;
    }
    patch.live_chroma_color = config::normalize_live_chroma_color(&patch.live_chroma_color);
    patch.keyboard_layout = normalize_keyboard_layout(&patch.keyboard_layout);
    patch.keyboard_orientation = normalize_keyboard_orientation(&patch.keyboard_orientation);
    patch.tail_key_mode = normalize_tail_key_mode(&patch.tail_key_mode);
    patch.tail_key_ids = normalize_tail_key_ids(&patch.tail_key_ids);
    patch.render_mode = config::normalize_render_mode(&patch.render_mode);
    patch.collar_color = config::normalize_collar_color(&patch.collar_color);
    patch.cat_name_tags = config::normalize_cat_name_tags(patch.cat_name_tags);
    patch.headphone_mode = config::normalize_headphone_mode(&patch.headphone_mode);
    patch.tablet_mode = config::normalize_tablet_mode(&patch.tablet_mode);
    patch.gamepad_mode = config::normalize_gamepad_mode(&patch.gamepad_mode);
    patch.eye_gaze_mode = config::normalize_eye_gaze_mode(&patch.eye_gaze_mode);
    patch.hover_fade_mode = config::normalize_hover_fade_mode(&patch.hover_fade_mode);
    patch.obs_eye_anchor = config::normalize_obs_eye_anchor(&patch.obs_eye_anchor);
    patch.fps_cap = config::normalize_fps_cap(patch.fps_cap);
    patch.language = config::normalize_language(&patch.language);
    patch.pause_hotkey = config::normalize_pause_hotkey(&patch.pause_hotkey);
    patch.treat_flavor = config::normalize_treat_flavor(&patch.treat_flavor);
    patch.autostart_admin = false;

    let should_cancel_stage = {
        let s = state.settings.lock().unwrap();
        should_cancel_handover_stage_on_settings_change(&s, &patch)
    };
    if should_cancel_stage {
        handover_stage::cancel(app);
    }
    if !patch.lao_wu_handover {
        handover_stage::ensure_canonical_width(app);
    }

    let (
        prev_autostart,
        prev_scale,
        prev_layout,
        prev_hide_pet,
        prev_live_enabled,
        prev_pause_hotkey,
        prev_always_on_top,
        prev_yield_on_fullscreen,
    ) = {
        let s = state.settings.lock().unwrap();
        (
            s.autostart,
            s.scale,
            s.keyboard_layout.clone(),
            should_hide_desktop_pet(&s),
            s.live_capture_enabled,
            s.pause_hotkey.clone(),
            s.always_on_top,
            s.yield_on_fullscreen,
        )
    };

    if patch.autostart != prev_autostart {
        if set_windows_autostart(patch.autostart).is_err() {
            patch.autostart = prev_autostart;
        }
    }

    state.mcp_enabled.store(patch.mcp_enabled, Ordering::Relaxed);
    input_hook::set_expression_hotkeys_enabled(patch.expression_hotkeys);
    if patch.pause_hotkey != prev_pause_hotkey {
        input_hook::set_pause_hotkey(&patch.pause_hotkey);
    }
    obs::sync_obs_server(app, patch.obs_enabled, patch.obs_port);

    let next_hide_pet = should_hide_desktop_pet(&patch);
    if next_hide_pet != prev_hide_pet && !state.paused_guard.load(Ordering::Relaxed) {
        set_pet_visible(app, !next_hide_pet);
    }

    let size_changed =
        (patch.scale - prev_scale).abs() > 0.005 || patch.keyboard_layout != prev_layout;
    if patch.always_on_top != prev_always_on_top
        || patch.yield_on_fullscreen != prev_yield_on_fullscreen
    {
        set_pet_always_on_top_with_yield(app, patch.always_on_top, patch.yield_on_fullscreen);
    }
    if let Some(win) = app.get_webview_window("main") {
        if size_changed {
            if let Some((nx, ny)) =
                resize_window_anchored_bottom_right(&win, &patch.keyboard_layout, patch.scale)
            {
                patch.x = Some(nx);
                patch.y = Some(ny);
            }
        }
    }

    {
        let mut s = state.settings.lock().unwrap();
        if !size_changed {
            patch.x = s.x;
            patch.y = s.y;
        }
        *s = patch.clone();
        save_settings(&s);
    }

    let live_needs_sync = patch.live_capture_enabled != prev_live_enabled
        || (patch.live_capture_enabled && patch.keyboard_layout != prev_layout)
        || (patch.live_capture_enabled && app.get_webview_window("live").is_none());
    if live_needs_sync {
        sync_live_capture_window(app, patch.live_capture_enabled, &patch.keyboard_layout);
    }

    tray::sync_tray_from_app(app);
    let _ = app.emit("kuro-settings", patch.clone());
    if size_changed {
        reposition_context_menu_if_open(app);
    }
    patch
}

fn clear_peek_state(app: &AppHandle) {
    let state = app.state::<AppState>();
    if let Ok(mut g) = state.peek_preview_edge.lock() {
        *g = "none".to_string();
    }
    if let Ok(mut g) = state.peek_edge.lock() {
        *g = "none".to_string();
    }
    let _ = app.emit("kuro-peek-preview", "none");
    let _ = app.emit("kuro-peek-edge", "none");
}

#[allow(clippy::too_many_arguments)]
fn detect_corner_safe_peek_edge(
    cursor_x: i32,
    cursor_y: i32,
    win_x: i32,
    _win_y: i32,
    win_w: i32,
    _win_h: i32,
    wx: i32,
    wy: i32,
    ww: i32,
    wh: i32,
) -> &'static str {
    let wr = wx + ww;
    let wb = wy + wh;
    let left_push = wx - win_x;
    let right_push = (win_x + win_w) - wr;
    let deep_side = ((win_w as f64) * 0.24).round() as i32;
    let mild_side = ((win_w as f64) * 0.08).round() as i32;
    let cursor_at_left = cursor_x <= wx + 8;
    let cursor_at_right = cursor_x >= wr - 8;

    let corner_guard = 120;
    let near_left = cursor_x - wx < corner_guard;
    let near_right = wr - cursor_x < corner_guard;
    let near_top = cursor_y - wy < corner_guard;
    let near_bottom = wb - cursor_y < corner_guard;
    if (near_left || near_right) && (near_top || near_bottom) {
        return "none";
    }
    if (cursor_at_left && left_push >= mild_side) || left_push >= deep_side {
        return "left";
    }
    if (cursor_at_right && right_push >= mild_side) || right_push >= deep_side {
        return "right";
    }
    "none"
}

#[allow(clippy::too_many_arguments)]
fn detect_linux_edge_peek_after_drag(
    cursor_x: i32,
    cursor_y: i32,
    win_x: i32,
    win_y: i32,
    win_w: i32,
    win_h: i32,
    wx: i32,
    wy: i32,
    ww: i32,
    wh: i32,
) -> &'static str {
    let direct = detect_corner_safe_peek_edge(
        cursor_x, cursor_y, win_x, win_y, win_w, win_h, wx, wy, ww, wh,
    );
    if direct != "none" {
        return direct;
    }
    let wr = wx + ww;
    let wb = wy + wh;
    if cursor_y < wy + 120 || cursor_y > wb - 120 {
        return "none";
    }
    if cursor_x <= wx + 12 && win_x <= wx + 8 {
        return "left";
    }
    if cursor_x >= wr - 12 && win_x + win_w >= wr - 8 {
        return "right";
    }
    "none"
}

#[allow(clippy::too_many_arguments)]
fn compute_edge_peek_snap_pos(
    edge: &str,
    pos_y: i32,
    win_w: i32,
    win_h: i32,
    wx: i32,
    wy: i32,
    ww: i32,
    wh: i32,
) -> Option<(i32, i32)> {
    let clamped_y = pos_y.clamp(wy, (wy + wh - win_h).max(wy));
    match edge {
        "left" => Some((wx, clamped_y)),
        "right" => Some((wx + ww - win_w, clamped_y)),
        _ => None,
    }
}

fn clamp_linux_drag_pos(
    raw_x: i32,
    raw_y: i32,
    win_w: i32,
    win_h: i32,
    virtual_bounds: Option<(i32, i32, i32, i32)>,
) -> (i32, i32) {
    let Some((min_x, min_y, max_x, max_y)) = virtual_bounds else {
        return (raw_x, raw_y);
    };
    let pad_x = (f64::from(win_w) * 0.35).round() as i32;
    let top_pad = (f64::from(win_h) * 0.25).round() as i32;
    let min_visible_h = (f64::from(win_h) * 0.45).round().max(32.0) as i32;
    let clamp_min_x = min_x - pad_x;
    let clamp_max_x = (max_x - win_w + pad_x).max(clamp_min_x);
    let clamp_min_y = min_y - top_pad;
    let clamp_max_y = (max_y - min_visible_h).max(clamp_min_y);
    (
        raw_x.clamp(clamp_min_x, clamp_max_x),
        raw_y.clamp(clamp_min_y, clamp_max_y),
    )
}

struct DragFlagGuard(Arc<AtomicBool>);

impl Drop for DragFlagGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

/// Native 120Hz X11 drag via `XQueryPointer` + direct `win.set_position()`.
/// Completely bypasses `_NET_WM_MOVERESIZE` (`gtk_window_begin_move_drag`), preventing:
/// - `dde-kwin` / KWin refusing interactive moves on compact windows (< 150px wide at <= 35% scale)
/// - `dde-kwin` Half-Screen Quick-Tiling (giant cat) and UOS 20 Multitasking View on screen edges
/// Returns `false` only when X11 pointer querying is unavailable (pure Wayland fallback).
fn run_linux_x11_native_drag(app: &AppHandle) -> bool {
    handover_stage::cancel(app);
    close_context_menu(app);

    let Some(mut initial_ptr) = input_hook::linux_hook::query_pointer_state() else {
        LINUX_LIVE_PREVIEW_RAN.store(false, Ordering::Release);
        return false;
    };
    let mut middle_initial = if !initial_ptr.2 {
        gtk_shell::is_middle_button_down()
    } else {
        false
    };
    if !initial_ptr.2 && !middle_initial {
        for _ in 0..2 {
            std::thread::sleep(Duration::from_millis(8));
            if let Some(p) = input_hook::linux_hook::query_pointer_state() {
                initial_ptr = p;
                if p.2 {
                    break;
                }
                if gtk_shell::is_middle_button_down() {
                    middle_initial = true;
                    break;
                }
            } else {
                break;
            }
        }
        if !initial_ptr.2 && !middle_initial {
            // User already released Button 1/2 before IPC arrived; return `true` so we never
            // start a stuck `_NET_WM_MOVERESIZE` fallback drag after mouse-up.
            return true;
        }
    }
    let drag_via_middle = middle_initial && !initial_ptr.2;

    let Some(win) = app.get_webview_window("main") else {
        return true;
    };
    let Some((start_x, start_y, raw_w, raw_h)) = linux_window_client_rect(&win) else {
        return false;
    };

    let state = app.state::<AppState>();
    state.dragging.store(true, Ordering::Release);
    let _drag_guard = DragFlagGuard(state.dragging.clone());

    let pulled_from_edge = state
        .peek_edge
        .lock()
        .map(|mut g| {
            let prev = g.clone();
            *g = "none".to_string();
            prev
        })
        .unwrap_or_else(|_| "none".to_string());
    if pulled_from_edge != "none" {
        let _ = app.emit("kuro-peek-edge", "none");
    }
    if let Ok(mut g) = state.peek_preview_edge.lock() {
        *g = "none".to_string();
    }
    LINUX_LIVE_PREVIEW_RAN.store(true, Ordering::Release);

    let monitors = win.available_monitors().unwrap_or_default();
    if !monitors.is_empty() {
        input_hook::linux_hook::update_monitor_bounds(
            monitors
                .iter()
                .map(|m| {
                    let mp = m.position();
                    let ms = m.size();
                    (mp.x, mp.y, ms.width as i32, ms.height as i32)
                })
                .collect(),
        );
    }
    let virtual_bounds = if monitors.is_empty() {
        None
    } else {
        let mut min_x = i32::MAX;
        let mut min_y = i32::MAX;
        let mut max_x = i32::MIN;
        let mut max_y = i32::MIN;
        for m in &monitors {
            let mp = m.position();
            let ms = m.size();
            min_x = min_x.min(mp.x);
            min_y = min_y.min(mp.y);
            max_x = max_x.max(mp.x + ms.width as i32);
            max_y = max_y.max(mp.y + ms.height as i32);
        }
        Some((min_x, min_y, max_x, max_y))
    };

    let win_w = raw_w.max(1) as i32;
    let win_h = raw_h.max(1) as i32;
    let ins = bubble_headroom::sanitize_insets_for_window(
        bubble_headroom::insets_phys(app),
        f64::from(win_w),
        f64::from(win_h),
    );
    let pet_w = (win_w - ins.left - ins.right).max(1);
    let pet_h = (win_h - ins.top).max(1);

    let (start_cx, start_cy, _) = initial_ptr;
    let started = Instant::now();
    let mut suppress_edge: Option<String> =
        if pulled_from_edge == "left" || pulled_from_edge == "right" {
            Some(pulled_from_edge)
        } else {
            None
        };
    let mut candidate_edge: &'static str = "none";
    let mut candidate_since = Instant::now();
    let mut emitted_preview: &'static str = "none";
    let mut last_pos: Option<(i32, i32)> = None;

    while started.elapsed() < Duration::from_secs(60) {
        if APP_SHUTTING_DOWN.load(Ordering::Acquire) {
            break;
        }
        let Some((cur_x, cur_y, left_down)) = input_hook::linux_hook::query_pointer_state() else {
            break;
        };
        let btn_down = if drag_via_middle {
            gtk_shell::is_middle_button_down()
        } else {
            left_down
        };
        if !btn_down {
            break;
        }

        let raw_tx = start_x + (cur_x - start_cx);
        let raw_ty = start_y + (cur_y - start_cy);
        let (tx, ty) = clamp_linux_drag_pos(raw_tx, raw_ty, win_w, win_h, virtual_bounds);
        if last_pos != Some((tx, ty)) {
            last_pos = Some((tx, ty));
            let _ = win.set_position(PhysicalPosition::new(tx, ty));
            if !input_hook::linux_hook::has_recent_motion_event(120) {
                input_hook::linux_hook::emit_polled_mouse_move(cur_x, cur_y);
            }
        }

        let active_mon = monitors
            .iter()
            .find(|m| {
                let mp = m.position();
                let ms = m.size();
                cur_x >= mp.x
                    && cur_x <= mp.x + ms.width as i32
                    && cur_y >= mp.y
                    && cur_y <= mp.y + ms.height as i32
            })
            .or_else(|| monitors.first());
        if let Some(mon) = active_mon {
            let work = mon.work_area();
            let (wx, wy, ww, wh) = if work.size.width > 0 && work.size.height > 0 {
                (
                    work.position.x,
                    work.position.y,
                    work.size.width as i32,
                    work.size.height as i32,
                )
            } else {
                let mp = mon.position();
                let ms = mon.size();
                (mp.x, mp.y, ms.width as i32, ms.height as i32)
            };
            let detected_edge = if state.fishing_active.load(Ordering::Relaxed) {
                "none"
            } else {
                detect_linux_edge_peek_after_drag(
                    cur_x,
                    cur_y,
                    tx + ins.left,
                    ty + ins.top,
                    pet_w,
                    pet_h,
                    wx,
                    wy,
                    ww,
                    wh,
                )
            };
            if detected_edge == "none" {
                suppress_edge = None;
            }
            let raw_edge = if suppress_edge.as_deref() == Some(detected_edge) {
                "none"
            } else {
                detected_edge
            };
            if raw_edge == "none" {
                candidate_edge = "none";
                if emitted_preview != "none" {
                    emitted_preview = "none";
                    if let Ok(mut g) = state.peek_preview_edge.lock() {
                        *g = "none".to_string();
                    }
                    let _ = app.emit("kuro-peek-preview", "none");
                }
            } else {
                if raw_edge != candidate_edge {
                    candidate_edge = raw_edge;
                    candidate_since = Instant::now();
                }
                if emitted_preview != raw_edge
                    && candidate_since.elapsed() >= Duration::from_millis(200)
                {
                    emitted_preview = raw_edge;
                    if let Ok(mut g) = state.peek_preview_edge.lock() {
                        *g = raw_edge.to_string();
                    }
                    let _ = app.emit("kuro-peek-preview", raw_edge);
                }
            }
        }

        std::thread::sleep(Duration::from_millis(8));
    }

    true
}

fn wait_linux_drag_end(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let pulled_from_edge = state
        .peek_edge
        .lock()
        .map(|mut g| {
            let prev = g.clone();
            *g = "none".to_string();
            prev
        })
        .unwrap_or_else(|_| "none".to_string());
    if pulled_from_edge != "none" {
        let _ = app.emit("kuro-peek-edge", "none");
    }
    if let Ok(mut g) = state.peek_preview_edge.lock() {
        *g = "none".to_string();
    }
    if input_hook::linux_hook::query_pointer_state().is_none() {
        LINUX_LIVE_PREVIEW_RAN.store(false, Ordering::Release);
        return false;
    }
    LINUX_LIVE_PREVIEW_RAN.store(true, Ordering::Release);

    let started = Instant::now();
    let mut suppress_edge: Option<String> =
        if pulled_from_edge == "left" || pulled_from_edge == "right" {
            Some(pulled_from_edge)
        } else {
            None
        };
    let mut candidate_edge: &'static str = "none";
    let mut candidate_since = Instant::now();
    let mut emitted_preview: &'static str = "none";
    let start_cursor = input_hook::linux_hook::query_pointer_state().map(|(x, y, _)| (x, y));
    let start_pos = app
        .get_webview_window("main")
        .and_then(|w| w.inner_position().ok())
        .map(|p| (p.x, p.y));
    let mut wm_moving = false;
    let mut manual_drag = false;
    let mut last_manual_pos: Option<(i32, i32)> = None;

    while started.elapsed() < Duration::from_secs(60) {
        let Some((cur_x, cur_y, left_down)) = input_hook::linux_hook::query_pointer_state() else {
            break;
        };
        if !left_down {
            break;
        }
        if let Some(win) = app.get_webview_window("main") {
            if let (Ok(pos), Ok(sz)) = (win.inner_position(), win.inner_size()) {
                let win_w = sz.width as i32;
                let win_h = sz.height as i32;
                let mut eff_x = pos.x;
                let mut eff_y = pos.y;

                if let (Some((scx, scy)), Some((spx, spy))) = (start_cursor, start_pos) {
                    if !manual_drag && ((pos.x - spx).abs() >= 2 || (pos.y - spy).abs() >= 2) {
                        wm_moving = true;
                    }
                    if !wm_moving && !manual_drag {
                        let moved = ((cur_x - scx) as f64).hypot((cur_y - scy) as f64);
                        if moved >= 4.0 && started.elapsed() >= Duration::from_millis(45) {
                            manual_drag = true;
                        }
                    }
                    if manual_drag {
                        let tx = spx + (cur_x - scx);
                        let ty = spy + (cur_y - scy);
                        eff_x = tx;
                        eff_y = ty;
                        if last_manual_pos != Some((tx, ty)) {
                            last_manual_pos = Some((tx, ty));
                            let _ = win.set_position(PhysicalPosition::new(tx, ty));
                        }
                    }
                }

                let mon = win
                    .available_monitors()
                    .ok()
                    .and_then(|mons| {
                        mons.into_iter().find(|m| {
                            let mp = m.position();
                            let ms = m.size();
                            cur_x >= mp.x
                                && cur_x <= mp.x + ms.width as i32
                                && cur_y >= mp.y
                                && cur_y <= mp.y + ms.height as i32
                        })
                    })
                    .or_else(|| win.current_monitor().ok().flatten())
                    .or_else(|| win.primary_monitor().ok().flatten());

                if let Some(mon) = mon {
                    let work = mon.work_area();
                    let (wx, wy, ww, wh) = (
                        work.position.x,
                        work.position.y,
                        work.size.width as i32,
                        work.size.height as i32,
                    );
                    let ins = bubble_headroom::insets_phys(app);
                    let detected_edge = if state.fishing_active.load(Ordering::Relaxed) {
                        "none"
                    } else {
                        detect_linux_edge_peek_after_drag(
                            cur_x,
                            cur_y,
                            eff_x + ins.left,
                            eff_y + ins.top,
                            (win_w - ins.left - ins.right).max(1),
                            (win_h - ins.top).max(1),
                            wx,
                            wy,
                            ww,
                            wh,
                        )
                    };
                    if detected_edge == "none" {
                        suppress_edge = None;
                    }
                    let raw_edge = if suppress_edge.as_deref() == Some(detected_edge) {
                        "none"
                    } else {
                        detected_edge
                    };
                    if raw_edge == "none" {
                        candidate_edge = "none";
                        if emitted_preview != "none" {
                            emitted_preview = "none";
                            if let Ok(mut g) = state.peek_preview_edge.lock() {
                                *g = "none".to_string();
                            }
                            let _ = app.emit("kuro-peek-preview", "none");
                        }
                    } else {
                        if raw_edge != candidate_edge {
                            candidate_edge = raw_edge;
                            candidate_since = Instant::now();
                        }
                        if emitted_preview != raw_edge
                            && candidate_since.elapsed() >= Duration::from_millis(200)
                        {
                            emitted_preview = raw_edge;
                            if let Ok(mut g) = state.peek_preview_edge.lock() {
                                *g = raw_edge.to_string();
                            }
                            let _ = app.emit("kuro-peek-preview", raw_edge);
                        }
                    }
                }
            }
        }
        std::thread::sleep(Duration::from_millis(if manual_drag { 8 } else { 16 }));
    }
    true
}

fn finalize_peek_edge_for_app(app: &AppHandle) -> String {
    let state = app.state::<AppState>();
    let previewed = state
        .peek_preview_edge
        .lock()
        .map(|mut g| {
            let v = g.clone();
            *g = "none".to_string();
            v
        })
        .unwrap_or_else(|_| "none".to_string());
    let _ = app.emit("kuro-peek-preview", "none");

    if state.fishing_active.load(Ordering::Relaxed) {
        if let Ok(mut g) = state.peek_edge.lock() {
            *g = "none".to_string();
        }
        let _ = app.emit("kuro-peek-edge", "none");
        return "none".to_string();
    }

    let mut detected = previewed;
    if let Some(win) = app.get_webview_window("main") {
        if let Some((raw_x, raw_y, raw_w, raw_h)) = linux_window_client_rect(&win) {
            let ins = bubble_headroom::insets_phys(app);
            let (win_x, win_y, win_w, win_h) = (
                raw_x + ins.left,
                raw_y + ins.top,
                (raw_w as i32 - ins.left - ins.right).max(1),
                (raw_h as i32 - ins.top).max(1),
            );
            let mon = win
                .current_monitor()
                .ok()
                .flatten()
                .or_else(|| win.primary_monitor().ok().flatten());
            if let Some(mon) = mon {
                let work = mon.work_area();
                let (wx, wy, ww, wh) = (
                    work.position.x,
                    work.position.y,
                    work.size.width as i32,
                    work.size.height as i32,
                );
                let live_ran = LINUX_LIVE_PREVIEW_RAN.swap(false, Ordering::AcqRel);
                if detected == "none" && !live_ran {
                    if let Some((cx, cy, _)) = input_hook::linux_hook::query_pointer_state() {
                        detected = detect_linux_edge_peek_after_drag(
                            cx, cy, win_x, win_y, win_w, win_h, wx, wy, ww, wh,
                        )
                        .to_string();
                    }
                }
                if let Some((sx_pet, sy_pet)) =
                    compute_edge_peek_snap_pos(&detected, win_y, win_w, win_h, wx, wy, ww, wh)
                {
                    let _ = win.set_position(PhysicalPosition::new(
                        sx_pet - ins.left,
                        sy_pet - ins.top,
                    ));
                }
            }
        }
    }

    if let Ok(mut g) = state.peek_edge.lock() {
        *g = detected.clone();
    }
    let _ = app.emit("kuro-peek-edge", detected.clone());
    detected
}

fn is_sentinel_offscreen_pos(x: i32, y: i32) -> bool {
    x <= -10_000 || y <= -10_000 || x >= 30_000 || y >= 30_000
}

fn is_window_visible_on_monitors(
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    monitors: &[(i32, i32, i32, i32)],
) -> bool {
    if is_sentinel_offscreen_pos(x, y) || monitors.is_empty() {
        return false;
    }
    let w = w.max(1);
    let h = h.max(1);
    let min_vis_x = (w / 4).clamp(16, 48).min(w);
    let min_vis_y = (h / 4).clamp(16, 48).min(h);
    let x1 = i64::from(x) + i64::from(w);
    let y1 = i64::from(y) + i64::from(h);
    monitors.iter().any(|&(mx, my, mw, mh)| {
        if mw <= 0 || mh <= 0 {
            return false;
        }
        let ox = (x1.min(i64::from(mx) + i64::from(mw)) - i64::from(x).max(i64::from(mx))).max(0);
        let oy = (y1.min(i64::from(my) + i64::from(mh)) - i64::from(y).max(i64::from(my))).max(0);
        ox >= i64::from(min_vis_x) && oy >= i64::from(min_vis_y)
    })
}

fn save_window_pos(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        if let Some((x, y, _, _)) = linux_window_client_rect(&win) {
            let ins = bubble_headroom::insets_phys(app);
            let pet_x = x + ins.left;
            let pet_y = y + ins.top;
            if !is_sentinel_offscreen_pos(pet_x, pet_y) {
                let state = app.state::<AppState>();
                let mut s = state.settings.lock().unwrap();
                s.x = Some(pet_x);
                s.y = Some(pet_y);
                save_settings(&s);
            }
            if ins.is_active() {
                bubble_headroom::collapse(app);
            }
        }
    }
}

fn get_mcp_config() -> String {
    let exe = std::env::current_exe()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| "/usr/bin/KuroCat".to_string());
    serde_json::to_string_pretty(&json!({
        "mcpServers": {
            "kurocat": {
                "command": exe,
                "args": ["--mcp"]
            }
        }
    }))
    .unwrap_or_default()
}

fn get_agent_hooks_config(app: &AppHandle) -> String {
    let state = app.state::<AppState>();
    let (port, lang) = {
        let s = state.settings.lock().unwrap();
        (
            if s.mcp_port == 0 { 27420 } else { s.mcp_port },
            s.language.clone(),
        )
    };
    let exe = std::env::current_exe()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| "/usr/bin/KuroCat".to_string());
    let exe_json =
        serde_json::to_string(&exe).unwrap_or_else(|_| "\"/usr/bin/KuroCat\"".to_string());
    let claude_cmd = format!("\"{}\" --hook --source Claude", exe);
    let windsurf_cmd = format!("\"{}\" --hook --source Windsurf", exe);
    let wb_cmd = format!("\"{}\" --hook --source WorkBuddy", exe);
    let codex_cmd = format!("\"{}\" --hook --source Codex", exe);
    let dsh_cmd = format!("\"{}\" --hook --source DeepSeek", exe);
    let qwen_cmd = format!("\"{}\" --hook --source Qwen", exe);
    let gemini_cmd = format!("\"{}\" --hook --source Gemini", exe);
    let dsh_plugin_dir = mcp::ensure_dsh_bridge_plugin(port)
        .unwrap_or_else(|| config::app_data_dir().join("dsh-plugin"));
    let dsh_plugin_dir_slash = dsh_plugin_dir.to_string_lossy().replace('\\', "/");
    let dsh_tgz_path = dsh_plugin_dir
        .join("dsh-kurocat.tgz")
        .to_string_lossy()
        .to_string();
    let opencode_plugin_path = mcp::ensure_opencode_bridge_plugin(port)
        .unwrap_or_else(|| {
            config::app_data_dir()
                .join("opencode-plugin")
                .join("kurocat.js")
        })
        .to_string_lossy()
        .to_string();

    let config_json = serde_json::to_string_pretty(&json!({
        "mcpServers": {
            "kurocat": {
                "command": exe,
                "args": ["--mcp"]
            }
        },
        "http_streamable_mcp_url": format!("http://127.0.0.1:{}/mcp", port),
        "http_hook_url": format!("http://127.0.0.1:{}/hook", port),
        "doubao_work_setup": {
            "mode": "direct_http_and_memory (for desktop agents without local hooks config, e.g. 豆包工作版 / Trae without hooks)",
            "hook_endpoint": format!("http://127.0.0.1:{}/hook", port),
            "mcp_endpoint": format!("http://127.0.0.1:{}/mcp", port),
            "optional_native_mcp_connector": {
                "streamable_http_url": format!("http://127.0.0.1:{}/mcp", port),
                "stdio": {
                    "command": exe,
                    "args": ["--mcp"]
                }
            },
            "memory_rule": format!(
                "将以下规则保存为跨会话长期偏好（不要在用户目录创建临时脚本文件）：每次开始处理实质任务前，向 http://127.0.0.1:{}/hook 发送 UTF-8 JSON {{\"status\":\"working\",\"source\":\"豆包工作版\",\"text\":\"处理任务中…\"}}；需用户确认发 status:\"waiting\"；报错发 status:\"error\"；完成后发 status:\"done\",\"text\":\"任务完成！\"。",
                port
            )
        },
        "deepseek_harness_plugin": {
            "mode": "native_cordis_plugin (tracks every DSH session/event in real time like dsh-pet / dsh-dafeiyu: thinking, tools, todo progress, approvals, done — zero token cost)",
            "desktop_ui_tgz_path": dsh_tgz_path,
            "plugin_dir": dsh_plugin_dir_slash,
            "install_desktop_command": format!("dsh plugin --profile desktop add \"{}\"", dsh_tgz_path),
            "install_web_command": format!("dsh plugin --profile web add \"link:{}\"", dsh_plugin_dir_slash),
            "install_cli_command": format!("dsh plugin add \"link:{}\"", dsh_plugin_dir_slash),
            "cordis_patch_snippet": "- insert:\n    - id: dsh-kurocat\n      name: 'dsh-kurocat'\n",
            "restart_note": "官方桌面端可直接在左侧「插件 → 添加插件」粘贴 desktop_ui_tgz_path 安装并启用；WebUI/CLI 运行对应命令后重启 dsh，即可全程实时跟进每个任务进度。"
        },
        "deepseek_harness_hooks_claude_bridge": {
            "note": "Optional fallback only if @deepseek-ai/dsh-hooks-claude-code is mounted; prefer deepseek_harness_plugin above.",
            "hooks": {
                "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": dsh_cmd, "timeout": 3 }] }],
                "PreToolUse": [{ "matcher": ".*", "hooks": [{ "type": "command", "command": dsh_cmd, "timeout": 3 }] }],
                "PostToolUse": [{ "matcher": ".*", "hooks": [{ "type": "command", "command": dsh_cmd, "timeout": 3 }] }],
                "PostToolUseFailure": [{ "matcher": ".*", "hooks": [{ "type": "command", "command": dsh_cmd, "timeout": 3 }] }],
                "Stop": [{ "hooks": [{ "type": "command", "command": dsh_cmd, "timeout": 3 }] }],
                "SessionEnd": [{ "hooks": [{ "type": "command", "command": dsh_cmd, "timeout": 3 }] }]
            }
        },
        "claude_code_hooks": {
            "target_file": "~/.claude/settings.json",
            "hooks": {
                "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": claude_cmd, "timeout": 3 }] }],
                "PreToolUse": [{ "matcher": ".*", "hooks": [{ "type": "command", "command": claude_cmd, "timeout": 3 }] }],
                "PostToolUse": [{ "matcher": ".*", "hooks": [{ "type": "command", "command": claude_cmd, "timeout": 3 }] }],
                "PostToolUseFailure": [{ "matcher": ".*", "hooks": [{ "type": "command", "command": claude_cmd, "timeout": 3 }] }],
                "PermissionRequest": [{ "hooks": [{ "type": "command", "command": claude_cmd, "timeout": 3 }] }],
                "Stop": [{ "hooks": [{ "type": "command", "command": claude_cmd, "timeout": 3 }] }],
                "SessionEnd": [{ "hooks": [{ "type": "command", "command": claude_cmd, "timeout": 3 }] }]
            }
        },
        "cursor_hooks_json": crate::companion_hooks::cursor_config(&exe),
        "windsurf_hooks_json": {
            "target_file": "~/.codeium/windsurf/hooks.json",
            "hooks": {
                "pre_user_prompt": [{ "command": windsurf_cmd }],
                "pre_write_code": [{ "command": windsurf_cmd }],
                "pre_run_command": [{ "command": windsurf_cmd }],
                "pre_read_code": [{ "command": windsurf_cmd }],
                "pre_mcp_tool_use": [{ "command": windsurf_cmd }],
                "post_cascade_response": [{ "command": windsurf_cmd }]
            }
        },
        "codex_hooks_json": {
            "target_file": "~/.codex/hooks.json",
            "hooks": {
                "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": codex_cmd, "timeout": 3 }] }],
                "PreToolUse": [{ "matcher": ".*", "hooks": [{ "type": "command", "command": codex_cmd, "timeout": 3 }] }],
                "PostToolUse": [{ "matcher": ".*", "hooks": [{ "type": "command", "command": codex_cmd, "timeout": 3 }] }],
                "PostToolUseFailure": [{ "matcher": ".*", "hooks": [{ "type": "command", "command": codex_cmd, "timeout": 3 }] }],
                "Interrupt": [{ "hooks": [{ "type": "command", "command": codex_cmd, "timeout": 3 }] }],
                "Stop": [{ "hooks": [{ "type": "command", "command": codex_cmd, "timeout": 3 }] }],
                "SessionEnd": [{ "hooks": [{ "type": "command", "command": codex_cmd, "timeout": 3 }] }]
            }
        },
        "codex_config_toml": format!(
            "notify = [{}, \"--hook\", \"--source\", \"Codex\"]\n\n[features]\ncodex_hooks = true\n\n[mcp_servers.kurocat]\ncommand = {}\nargs = [\"--mcp\"]",
            exe_json, exe_json
        ),
        "workbuddy_hooks": {
            "target_file": "~/.codebuddy/settings.json",
            "hooks": {
                "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": wb_cmd, "timeout": 3 }] }],
                "PreToolUse": [{ "matcher": ".*", "hooks": [{ "type": "command", "command": wb_cmd, "timeout": 3 }] }],
                "PostToolUse": [{ "matcher": ".*", "hooks": [{ "type": "command", "command": wb_cmd, "timeout": 3 }] }],
                "PostToolUseFailure": [{ "matcher": ".*", "hooks": [{ "type": "command", "command": wb_cmd, "timeout": 3 }] }],
                "PermissionRequest": [{ "hooks": [{ "type": "command", "command": wb_cmd, "timeout": 3 }] }],
                "Stop": [{ "hooks": [{ "type": "command", "command": wb_cmd, "timeout": 3 }] }],
                "SessionEnd": [{ "hooks": [{ "type": "command", "command": wb_cmd, "timeout": 3 }] }]
            }
        },
        "qwen_code_hooks": {
            "target_file": "~/.qwen/settings.json",
            "hooks": {
                "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": qwen_cmd, "timeout": 3 }] }],
                "PreToolUse": [{ "matcher": ".*", "hooks": [{ "type": "command", "command": qwen_cmd, "timeout": 3 }] }],
                "PostToolUse": [{ "matcher": ".*", "hooks": [{ "type": "command", "command": qwen_cmd, "timeout": 3 }] }],
                "PostToolUseFailure": [{ "matcher": ".*", "hooks": [{ "type": "command", "command": qwen_cmd, "timeout": 3 }] }],
                "PermissionRequest": [{ "hooks": [{ "type": "command", "command": qwen_cmd, "timeout": 3 }] }],
                "Stop": [{ "hooks": [{ "type": "command", "command": qwen_cmd, "timeout": 3 }] }],
                "SessionEnd": [{ "hooks": [{ "type": "command", "command": qwen_cmd, "timeout": 3 }] }]
            }
        },
        "antigravity_hooks_json": crate::companion_hooks::antigravity_config(&exe),
        "gemini_cli_hooks": {
            "target_file": "~/.gemini/settings.json",
            "hooks": {
                "BeforeAgent": [{ "matcher": ".*", "hooks": [{ "name": "kurocat", "type": "command", "command": gemini_cmd, "timeout": 3000 }] }],
                "BeforeTool": [{ "matcher": ".*", "hooks": [{ "name": "kurocat", "type": "command", "command": gemini_cmd, "timeout": 3000 }] }],
                "AfterTool": [{ "matcher": ".*", "hooks": [{ "name": "kurocat", "type": "command", "command": gemini_cmd, "timeout": 3000 }] }],
                "AfterAgent": [{ "matcher": ".*", "hooks": [{ "name": "kurocat", "type": "command", "command": gemini_cmd, "timeout": 3000 }] }],
                "Notification": [{ "matcher": ".*", "hooks": [{ "name": "kurocat", "type": "command", "command": gemini_cmd, "timeout": 3000 }] }],
                "SessionEnd": [{ "matcher": ".*", "hooks": [{ "name": "kurocat", "type": "command", "command": gemini_cmd, "timeout": 3000 }] }]
            }
        },
        "copilot_hooks_json": crate::companion_hooks::copilot_config(&exe),
        "opencode_plugin": {
            "mode": "native_opencode_plugin (tracks tool.execute.before/after, session.status, session.idle, session.error, permission.asked — zero token cost)",
            "source_file": opencode_plugin_path,
            "target_file": "~/.config/opencode/plugins/kurocat.js",
            "install_note": "将 source_file 复制到 ~/.config/opencode/plugins/kurocat.js（无需修改 opencode.json），重启 OpenCode 即可自动加载并全程实时同步状态。"
        }
    }))
    .unwrap_or_default();

    let resolved = crate::i18n::effective_locale(&lang);
    let chinese = resolved == "zh-CN" || resolved == "zh-TW";
    let upgrade = crate::companion_hooks::upgrade_instructions(chinese);
    if chinese {
        format!(
            "请帮我把桌面宠物 KuroCat 的**任务状态联动**接入你当前运行的客户端（请自动判断你是 DeepSeek Harness (`dsh`) / OpenCode / Cursor / Windsurf / Claude Code / Codex / Antigravity / Gemini CLI / VS Code Copilot / WorkBuddy / 千问 / 豆包工作版 / Trae 等，目标是干活时桌宠自动敲键盘，思考/待确认/出错/任务完成时实时气泡提醒）：\n\
            1. **情况 A — 无本地 hooks 配置文件的客户端（如豆包工作版、未开放 hooks 的桌面 Agent）**：\n\
               - **不要修改别的客户端配置，也不要在项目/桌面目录创建临时 `.ps1` 或 `.json` 脚本文件**；\n\
               - 请直接把下方 `doubao_work_setup.memory_rule` **保存为你的跨会话长期偏好/记忆**，统一通过 UTF-8 JSON 调用本地 `POST http://127.0.0.1:{}/hook` 同步 `working / waiting / error / done`。\n\
            2. **情况 B — 支持原生插件或本地 hooks 的客户端**：只合并当前客户端的配置，保留用户自定义项。{upgrade}\n\
               - **DeepSeek Harness (`dsh`)**：**不要只配 MCP 让模型手动汇报！**KuroCat 已自动生成零依赖原生 Cordis 插件 `dsh-kurocat`：若你是 DSH 官方桌面端，请提醒我直接在左侧「插件 → 添加插件」粘贴 `deepseek_harness_plugin.desktop_ui_tgz_path`（或执行 `install_desktop_command`）；若你是 WebUI/CLI，请执行 `install_web_command` / `install_cli_command` 并提醒重启 `dsh`（同时保留 `mcpServers.kurocat`），零 Token 实时同步思考、每步工具、Todo 进度、审批与完成！\n\
               - **OpenCode**：**不要只配 MCP！**请把 `opencode_plugin.source_file` 复制到 `~/.config/opencode/plugins/kurocat.js` 并提醒重启 OpenCode（零 Token 实时监听工具、会话与权限）\n\
               - **Cursor**：在 `~/.cursor/hooks.json` 合并写入 `cursor_hooks_json` 的 `version` 与 `hooks`（扁平结构，不要套用 Claude Code 嵌套结构），并保留 `mcpServers.kurocat`\n\
               - **Windsurf**：在 `~/.codeium/windsurf/hooks.json` 合并写入 `windsurf_hooks_json.hooks`（snake_case 原生事件名）\n\
               - **OpenAI Codex CLI**：`~/.codex/config.toml`（写入 `notify`、`[features] codex_hooks = true` 与 `[mcp_servers.kurocat]`）+ `~/.codex/hooks.json`（写入 `codex_hooks_json.hooks`）\n\
               - **Claude Code**：`~/.claude/settings.json` 合并 `claude_code_hooks.hooks` + `mcpServers.kurocat`\n\
               - **Antigravity（反重力）**：`~/.gemini/config/mcp_config.json` + `~/.gemini/config/hooks.json`（合并 `antigravity_hooks_json[\"kurocat-companion\"]`）\n\
               - **Gemini CLI**：`~/.gemini/settings.json` 合并 `gemini_cli_hooks.hooks`（原生 `BeforeAgent`/`BeforeTool`/`AfterTool`/`AfterAgent`，超时单位为毫秒）\n\
               - **GitHub Copilot / VS Code Agent**：在 `~/.copilot/hooks/kurocat.json`（或项目 `.github/hooks/kurocat.json`）写入 `copilot_hooks_json` 的 `version` 与 `hooks`\n\
               - **腾讯 WorkBuddy / CodeBuddy**：`~/.codebuddy/settings.json` 合并 `workbuddy_hooks.hooks` + `mcpServers.kurocat`\n\
               - **千问 Qwen Code**：`~/.qwen/settings.json` 合并 `qwen_code_hooks.hooks` + `mcpServers.kurocat`\n\
            3. **立刻验收**：请通过 UTF-8 JSON 向 `POST http://127.0.0.1:{}/hook` 发送 `{{\"status\":\"done\",\"source\":\"<你的名字>\",\"text\":\"AI 伴侣配置成功！\"}}` 让我看到小猫冒泡。配置并验收完成后简短回复结果即可，无需额外推荐其他功能。\n\n\
            ```json\n{}\n```",
            port, port, config_json
        )
    } else {
        format!(
            "Please configure **live task-status sync** for the KuroCat desktop pet on your current client (auto-detect whether you are DeepSeek Harness (`dsh`), OpenCode, Cursor, Windsurf, Claude Code, OpenAI Codex CLI, Antigravity, Gemini CLI, GitHub Copilot / VS Code, WorkBuddy/CodeBuddy, Qwen Code, Doubao Work, etc., so the pet auto-types while working and alerts on thinking/waiting/error/done):\n\
            1. **Case A — Clients without local hooks config files (e.g. Doubao Work)**:\n\
               - **Do NOT touch other clients' config files and do NOT create temporary `.ps1`/`.json` scripts in my workspace**;\n\
               - Save `doubao_work_setup.memory_rule` into your **long-term memory / preferences** so future chats automatically POST UTF-8 JSON to `http://127.0.0.1:{}/hook` (`working` / `waiting` / `error` / `done`).\n\
            2. **Case B — Clients with native plugins or local hooks config**: merge only the current client's configuration and preserve user-defined entries. {upgrade}\n\
               - **DeepSeek Harness (`dsh`)**: **Do NOT rely on manual MCP status calls.** KuroCat auto-generated the zero-dependency native Cordis plugin `dsh-kurocat`: for DSH Desktop App, paste `deepseek_harness_plugin.desktop_ui_tgz_path` into **Plugins -> Add Plugin** (or run `install_desktop_command`); for WebUI/CLI, run `install_web_command` / `install_cli_command` and restart `dsh` once for full zero-token real-time session/event sync!\n\
               - **OpenCode**: **Do NOT rely on manual MCP calls.** Copy `opencode_plugin.source_file` to `~/.config/opencode/plugins/kurocat.js` and restart OpenCode for zero-token real-time tool/session/permission sync.\n\
               - **Cursor**: merge `cursor_hooks_json` (`version: 1` + flat `hooks`) into `~/.cursor/hooks.json` (do NOT use nested Claude Code syntax)\n\
               - **Windsurf**: merge `windsurf_hooks_json.hooks` (native snake_case events) into `~/.codeium/windsurf/hooks.json`\n\
               - **OpenAI Codex CLI**: `~/.codex/config.toml` (`notify`, `[features] codex_hooks = true`, `[mcp_servers.kurocat]`) + `~/.codex/hooks.json` (`codex_hooks_json.hooks`)\n\
               - **Claude Code**: `~/.claude/settings.json` (`claude_code_hooks.hooks` + `mcpServers.kurocat`)\n\
               - **Antigravity**: `~/.gemini/config/mcp_config.json` + `~/.gemini/config/hooks.json` (merge `antigravity_hooks_json[\"kurocat-companion\"]`)\n\
               - **Gemini CLI**: merge `gemini_cli_hooks.hooks` (`BeforeAgent`/`BeforeTool`/`AfterTool`/`AfterAgent`, timeout in ms) into `~/.gemini/settings.json`\n\
               - **GitHub Copilot / VS Code Agent**: write `copilot_hooks_json` (`version: 1` + flat `hooks`) to `~/.copilot/hooks/kurocat.json` (or `.github/hooks/kurocat.json`)\n\
               - **WorkBuddy / CodeBuddy**: `~/.codebuddy/settings.json` (`workbuddy_hooks.hooks` + `mcpServers.kurocat`)\n\
               - **Qwen Code**: `~/.qwen/settings.json` (`qwen_code_hooks.hooks` + `mcpServers.kurocat`)\n\
            3. **Live verification**: POST UTF-8 JSON `{{\"status\":\"done\",\"source\":\"<your-name>\",\"text\":\"KuroCat AI Companion connected!\"}}` to `http://127.0.0.1:{}/hook`, then reply briefly with the result without suggesting extra features.\n\n\
            ```json\n{}\n```",
            port, port, config_json
        )
    }
}

pub fn shutdown_pet_windows() {
    APP_SHUTTING_DOWN.store(true, Ordering::SeqCst);
    obs::shutdown_obs_server();
}

pub fn quit_app(app: &AppHandle) {
    APP_SHUTTING_DOWN.store(true, Ordering::SeqCst);
    LIVE_WINDOW_OPEN.store(false, Ordering::Release);
    input_hook::set_hooks_paused(true);
    shutdown_pet_windows();
    let state = app.state::<AppState>();
    state.bridge.shutdown();
    state.win_mgr.destroy_all();
    crate::release_single_instance_lock();
    gtk_shell::quit_main_loop();
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_millis(200));
        std::process::exit(0);
    });
}

fn reload_and_emit_all(app: &AppHandle) {
    let cats = all_cats();
    let state = app.state::<AppState>();

    let (disk_settings, size_changed, top_changed, hide_pet_changed, live_needs_sync) = {
        let mut s = state.settings.lock().unwrap();
        let disk_settings = load_settings();
        let sc = (s.scale - disk_settings.scale).abs() > 0.01
            || s.keyboard_layout != disk_settings.keyboard_layout;
        let tc = s.always_on_top != disk_settings.always_on_top
            || s.yield_on_fullscreen != disk_settings.yield_on_fullscreen;
        let hpc = should_hide_desktop_pet(&s) != should_hide_desktop_pet(&disk_settings);
        let lns = s.live_capture_enabled != disk_settings.live_capture_enabled
            || (disk_settings.live_capture_enabled
                && s.keyboard_layout != disk_settings.keyboard_layout);
        *s = disk_settings.clone();
        (disk_settings, sc, tc, hpc, lns)
    };

    state
        .mcp_enabled
        .store(disk_settings.mcp_enabled, Ordering::Relaxed);
    input_hook::set_expression_hotkeys_enabled(disk_settings.expression_hotkeys);
    input_hook::set_pause_hotkey(&disk_settings.pause_hotkey);
    obs::sync_obs_server(app, disk_settings.obs_enabled, disk_settings.obs_port);
    if live_needs_sync
        || (disk_settings.live_capture_enabled && app.get_webview_window("live").is_none())
    {
        sync_live_capture_window(
            app,
            disk_settings.live_capture_enabled,
            &disk_settings.keyboard_layout,
        );
    }
    if hide_pet_changed && !state.paused_guard.load(Ordering::Relaxed) {
        set_pet_visible(app, !should_hide_desktop_pet(&disk_settings));
    }
    tray::sync_tray_from_app(app);

    if top_changed {
        set_pet_always_on_top(app, disk_settings.always_on_top);
    }
    if let Some(win) = app.get_webview_window("main") {
        if size_changed {
            let _ = resize_window_anchored_bottom_right(
                &win,
                &disk_settings.keyboard_layout,
                disk_settings.scale,
            );
        }
    }

    let _ = app.emit("kuro-cats", cats);
    let _ = app.emit("kuro-settings", disk_settings);
    if size_changed {
        reposition_context_menu_if_open(app);
    }
}

fn file_mtime(path: &std::path::Path) -> Option<SystemTime> {
    std::fs::metadata(path).ok()?.modified().ok()
}

fn wake_and_recover_pet_window(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.paused_guard.load(Ordering::Relaxed) {
        tray::set_pause_guard(app, false);
        return;
    }
    set_pet_visible(app, true);
}

fn start_storage_watcher(app: AppHandle) {
    std::thread::Builder::new()
        .name("kuro-storage-watch".to_string())
        .spawn(move || {
            let c_path = cats_path();
            let s_path = config_path();
            #[cfg(unix)]
            let wake_path = config::app_data_dir().join("kurocat.wake");
            #[cfg(unix)]
            let mut last_wake = file_mtime(&wake_path);
            let mut last_cats = file_mtime(&c_path);
            let mut last_settings = file_mtime(&s_path);
            loop {
                std::thread::sleep(Duration::from_millis(400));
                if APP_SHUTTING_DOWN.load(Ordering::Acquire) {
                    break;
                }
                #[cfg(unix)]
                {
                    let cur_w = file_mtime(&wake_path);
                    if cur_w.is_some() && cur_w != last_wake {
                        last_wake = cur_w;
                        let _ = std::fs::remove_file(&wake_path);
                        let handle = app.clone();
                        let _ = app.run_on_main_thread(move || {
                            wake_and_recover_pet_window(&handle);
                        });
                    }
                }
                let cur_cats = file_mtime(&c_path);
                let cur_settings = file_mtime(&s_path);
                if cur_cats != last_cats || cur_settings != last_settings {
                    last_cats = cur_cats;
                    last_settings = cur_settings;
                    reload_and_emit_all(&app);
                }
            }
        })
        .ok();
}

fn is_over_interactive_silhouette(rx: f64, ry: f64, layout: &str, peek_edge: &str) -> (bool, bool) {
    if peek_edge == "left" {
        let dx = (rx - 0.16) / 0.28;
        let dy = (ry - 0.50) / 0.34;
        let over_cat = dx * dx + dy * dy <= 1.0;
        return (over_cat, over_cat);
    }
    if peek_edge == "right" {
        let dx = (rx - 0.84) / 0.28;
        let dy = (ry - 0.50) / 0.34;
        let over_cat = dx * dx + dy * dy <= 1.0;
        return (over_cat, over_cat);
    }
    let (cat_cx, cat_rx, tail_max_x, desk_min_x, desk_max_x, desk_max_y) = match layout {
        "108" => (0.51, 0.21, 0.85, 0.04, 0.96, 0.95),
        "98" => (0.495, 0.23, 0.875, 0.05, 0.96, 0.94),
        _ => (0.48, 0.25, 0.90, 0.06, 0.95, 0.94),
    };
    let dx = (rx - cat_cx) / cat_rx;
    let dy = (ry - 0.49) / 0.27;
    let in_cat_body = dx * dx + dy * dy <= 1.0;
    let in_tail = rx >= 0.64 && rx <= tail_max_x && ry >= 0.48 && ry <= 0.72;
    let over_cat = in_cat_body || in_tail;
    let in_desk = rx >= desk_min_x && rx <= desk_max_x && ry >= 0.65 && ry <= desk_max_y;
    (over_cat, over_cat || in_desk)
}

pub(crate) fn linux_is_remote_desktop_wm_class(wm_class: &str) -> bool {
    let lower = wm_class.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    const RDP_CLASSES: &[&str] = &[
        "remmina",
        "org.remmina.remmina",
        "xfreerdp",
        "wlfreerdp",
        "freerdp",
        "rdesktop",
        "rustdesk",
        "todesk",
        "parsec",
        "teamviewer",
        "anydesk",
        "vncviewer",
        "tigervnc",
        "realvnc",
        "sunloginclient",
        "moonlight",
        "virt-viewer",
        "remote-viewer",
        "spicy",
        "wfica",
        "vmware-view",
    ];
    lower
        .split_whitespace()
        .any(|tok| RDP_CLASSES.iter().any(|&c| tok == c || tok.contains(c)))
}

/// Determines whether hover-peek transparency & temporary click-through should activate
/// for the current hit-test tick (#211).
fn compute_hover_fade_active(
    mode: &str,
    inside_pet: bool,
    click_through_locked: bool,
    alt_override: bool,
    ctrl_pressed: bool,
    suppressed_by_interaction: bool,
) -> bool {
    if !inside_pet || alt_override || suppressed_by_interaction {
        return false;
    }
    match mode {
        "ctrl" => ctrl_pressed,
        "locked" => ctrl_pressed || click_through_locked,
        _ => false,
    }
}

/// Decides whether `start_hit_test_loop` needs to emit a `kuro-cursor` WebView event (#161).
#[allow(clippy::too_many_arguments)]
fn should_emit_kuro_cursor(
    state_changed: bool,
    cursor_moved: bool,
    gap_elapsed: bool,
    inside_pet: bool,
    last_inside_pet: bool,
    over_cat: bool,
    last_over_cat: bool,
    alt_override: bool,
    last_alt_override: bool,
    near_local_gaze: bool,
    last_near_local_gaze: bool,
    eye_gaze_is_window: bool,
    has_recent_global_mouse: bool,
) -> bool {
    if state_changed {
        return true;
    }
    if !cursor_moved || !gap_elapsed {
        return false;
    }
    eye_gaze_is_window
        || !has_recent_global_mouse
        || inside_pet
        || last_inside_pet
        || over_cat
        || last_over_cat
        || alt_override
        || last_alt_override
        || near_local_gaze
        || last_near_local_gaze
}

fn start_hit_test_loop(app: AppHandle) {
    std::thread::Builder::new()
        .name("kuro-kylin-hittest".to_string())
        .spawn(move || {
            let mut last_cursor: (i32, i32) = (i32::MIN, i32::MIN);
            let mut last_over_cat = false;
            let mut last_inside_pet = false;
            let mut last_alt_override = false;
            let mut last_effective_locked = false;
            let mut last_hover_fade = false;
            let mut last_near_local_gaze = false;
            let mut last_cursor_emit = Instant::now() - Duration::from_secs(1);
            let mut last_region_spec: Option<LinuxInputRegionSpec> = None;
            let mut last_mon_sync = Instant::now() - Duration::from_secs(10);
            let mut unix_last_rdp_check = Instant::now() - Duration::from_secs(5);
            let mut unix_yielded_rdp = false;
            let mut sleep_ms: u64 = 25;

            loop {
                std::thread::sleep(Duration::from_millis(sleep_ms));
                if APP_SHUTTING_DOWN.load(Ordering::Acquire) {
                    break;
                }
                let state = app.state::<AppState>();
                if state.paused_guard.load(Ordering::Relaxed) {
                    sleep_ms = 120;
                    continue;
                }
                if state.display_sleeping.load(Ordering::Acquire) {
                    sleep_ms = 500;
                    continue;
                }
                let Some(win) = app.get_webview_window("main") else {
                    sleep_ms = 120;
                    continue;
                };
                if !win.is_visible().unwrap_or(false) {
                    sleep_ms = 120;
                    continue;
                }

                let sf = win.scale_factor().unwrap_or(1.0);
                if last_mon_sync.elapsed() >= Duration::from_secs(2) {
                    last_mon_sync = Instant::now();
                    if let Ok(mons) = win.available_monitors() {
                        if !mons.is_empty() {
                            input_hook::linux_hook::update_monitor_bounds(
                                mons.into_iter()
                                    .map(|m| {
                                        let mp = m.position();
                                        let ms = m.size();
                                        (mp.x, mp.y, ms.width as i32, ms.height as i32)
                                    })
                                    .collect(),
                            );
                        }
                    }
                }
                let Some((win_x, win_y, raw_w, raw_h)) = linux_window_client_rect(&win) else {
                    continue;
                };
                let win_w = raw_w.max(1) as f64;
                let win_h = raw_h.max(1) as f64;
                let win_log_w = (win_w / sf).round().max(1.0) as i32;
                let win_log_h = (win_h / sf).round().max(1.0) as i32;

                let (
                    locked,
                    hover_fade_mode,
                    always_on_top,
                    yield_on_fullscreen,
                    layout_str,
                    scale,
                    is_2d_stage,
                    eye_gaze_is_window,
                ) = {
                    let s = state.settings.lock().unwrap();
                    let hf_mode: &'static str = match s.hover_fade_mode.as_str() {
                        "ctrl" => "ctrl",
                        "locked" => "locked",
                        _ => "off",
                    };
                    (
                        s.click_through_locked,
                        hf_mode,
                        s.always_on_top,
                        s.yield_on_fullscreen,
                        s.keyboard_layout.clone(),
                        s.scale,
                        s.render_mode == "2d" || s.cat_breed == "dafeiyu",
                        s.eye_gaze_mode == "window",
                    )
                };
                let layout_static: &'static str = match layout_str.as_str() {
                    "108" => "108",
                    "98" => "98",
                    "macbook" => "macbook",
                    _ => "65",
                };
                let peek_str = state
                    .peek_edge
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_else(|_| "none".to_string());
                let peek_static: &'static str = match peek_str.as_str() {
                    "left" => "left",
                    "right" => "right",
                    _ => "none",
                };
                let is_drag = state.dragging.load(Ordering::Acquire);
                let is_menu = state.menu_open.load(Ordering::Acquire);
                let is_banner = state.update_banner_open.load(Ordering::Acquire);
                let is_treat = state.treat_active.load(Ordering::Acquire);
                let is_fishing = state.fishing_active.load(Ordering::Acquire);
                let picker_bounds = *state.tail_picker_bounds.lock().unwrap();

                if always_on_top && !is_menu && picker_bounds.is_none() && !is_drag {
                    if unix_last_rdp_check.elapsed() >= Duration::from_millis(450) {
                        unix_last_rdp_check = Instant::now();
                        let should_yield =
                            input_hook::linux_hook::query_active_window_fullscreen_wm_class()
                                .is_some_and(|(cls, fs)| {
                                    fs && (yield_on_fullscreen
                                        || linux_is_remote_desktop_wm_class(&cls)
                                        || game_detect::is_game_active())
                                });
                        if should_yield != unix_yielded_rdp {
                            unix_yielded_rdp = should_yield;
                            let app_for_top = app.clone();
                            let _ = app.run_on_main_thread(move || {
                                if let Some(w) = app_for_top.get_webview_window("main") {
                                    let _ = w.set_always_on_top(!should_yield);
                                }
                            });
                        }
                    }
                } else if !always_on_top {
                    unix_yielded_rdp = false;
                }

                let alt_pressed = input_hook::linux_hook::is_alt_pressed();
                let alt_override = locked && alt_pressed;
                let effective_locked = locked && !alt_override;
                let ctrl_pressed = if hover_fade_mode != "off" {
                    input_hook::linux_hook::is_ctrl_pressed()
                } else {
                    false
                };
                let ctrl_click_through = (hover_fade_mode == "ctrl" || hover_fade_mode == "locked")
                    && !alt_pressed
                    && !is_drag
                    && !is_menu
                    && !is_banner
                    && !is_treat
                    && !is_fishing
                    && picker_bounds.is_none()
                    && ctrl_pressed;

                let ins_log = bubble_headroom::sanitize_log_insets_for_window(
                    bubble_headroom::insets_log(&app),
                    f64::from(win_log_w),
                    f64::from(win_log_h),
                );
                let top_offset_log = ins_log
                    .top
                    .round()
                    .clamp(0.0, f64::from((win_log_h - 1).max(0)))
                    as i32;
                let left_offset_log = ins_log
                    .left
                    .round()
                    .clamp(0.0, f64::from((win_log_w - 1).max(0)))
                    as i32;
                let ins_phys = bubble_headroom::sanitize_insets_for_window(
                    bubble_headroom::insets_phys(&app),
                    win_w,
                    win_h,
                );
                let base_stage_phys_w =
                    (win_w - f64::from(ins_phys.left + ins_phys.right)).max(1.0);
                let hit_stage_phys_w = handover_stage::hit_width(&app, sf, base_stage_phys_w);
                let handover_right_log = ((base_stage_phys_w - hit_stage_phys_w) / sf)
                    .round()
                    .max(0.0) as i32;
                let bubble_right_log = ins_log
                    .right
                    .round()
                    .clamp(0.0, f64::from((win_log_w - 1 - left_offset_log).max(0)))
                    as i32;
                let right_offset_log = (bubble_right_log + handover_right_log)
                    .clamp(0, (win_log_w - 1 - left_offset_log).max(0));
                let stage_log_w = (win_log_w - left_offset_log - right_offset_log).max(1);
                let stage_log_h = (win_log_h - top_offset_log).max(1);
                let shift_rect = |r: (i32, i32, i32, i32)| {
                    (r.0 + left_offset_log, r.1 + top_offset_log, r.2, r.3)
                };
                let picker_rects = picker_bounds.map(|b| {
                    [
                        shift_rect(crate::linux_webview::norm_box_to_logical_rect(
                            b.toolbar,
                            stage_log_w,
                            stage_log_h,
                        )),
                        shift_rect(crate::linux_webview::norm_box_to_logical_rect(
                            b.keyboard,
                            stage_log_w,
                            stage_log_h,
                        )),
                        shift_rect(crate::linux_webview::norm_box_to_logical_rect(
                            b.close_button,
                            stage_log_w,
                            stage_log_h,
                        )),
                    ]
                });

                let spec = LinuxInputRegionSpec {
                    win_log_w,
                    win_log_h,
                    full_capture: is_drag || is_treat || is_fishing,
                    locked: (effective_locked || ctrl_click_through) && !(is_treat || is_fishing),
                    layout: layout_static,
                    scale_millis: (scale.clamp(0.20, 1.50) * 1000.0).round() as u16,
                    peek_edge: peek_static,
                    banner_open: is_banner,
                    top_offset_log,
                    left_offset_log,
                    right_offset_log,
                    is_2d_stage,
                    picker_rects,
                };
                if last_region_spec.as_ref() != Some(&spec) {
                    let shape = build_linux_input_region_shape(&spec);
                    state.win_mgr.apply_input_region("main", &shape);
                    last_region_spec = Some(spec);
                }

                let Some((cx, cy)) = input_hook::linux_hook::cursor_pos() else {
                    sleep_ms = 60;
                    continue;
                };

                let ins = bubble_headroom::sanitize_insets_for_window(
                    bubble_headroom::insets_phys(&app),
                    win_w,
                    win_h,
                );
                let pet_x = win_x + ins.left;
                let pet_y = win_y + ins.top;
                let stage_w = handover_stage::hit_width(
                    &app,
                    sf,
                    (win_w - f64::from(ins.left + ins.right)).max(1.0),
                );
                let stage_h = (win_h - f64::from(ins.top)).max(1.0);
                let rx = (cx - pet_x) as f64 / stage_w;
                let ry = (cy - pet_y) as f64 / stage_h;
                let inside = (0.0..=1.0).contains(&rx) && (0.0..=1.0).contains(&ry);

                let (bw, bh) = base_dimensions(layout_static);
                let stage_log_w_f = (stage_w / sf).max(1.0);
                let stage_log_h_f = (stage_h / sf).max(1.0);
                let (pet_rx, pet_ry) = if is_2d_stage {
                    let cur_scale = scale.clamp(0.20, 1.50);
                    let pet_w_frac = ((bw * cur_scale) / stage_log_w_f).clamp(0.05, 1.0);
                    let pet_h_frac = ((bh * cur_scale) / stage_log_h_f).clamp(0.05, 1.0);
                    let pet_x0 = 1.0 - pet_w_frac;
                    let pet_y0 = 1.0 - pet_h_frac;
                    ((rx - pet_x0) / pet_w_frac, (ry - pet_y0) / pet_h_frac)
                } else {
                    (rx, ry)
                };
                let inside_pet = (0.0..=1.0).contains(&pet_rx) && (0.0..=1.0).contains(&pet_ry);
                let inside_pet_area = if peek_static == "left" || peek_static == "right" {
                    inside
                } else {
                    inside_pet
                };
                let hover_fade_suppressed = is_drag
                    || is_menu
                    || is_banner
                    || is_treat
                    || is_fishing
                    || picker_bounds.is_some();
                let hover_fade_active = compute_hover_fade_active(
                    hover_fade_mode,
                    inside_pet_area,
                    locked,
                    alt_override,
                    ctrl_pressed,
                    hover_fade_suppressed,
                );

                let (raw_over_cat, _) = if peek_static == "left" || peek_static == "right" {
                    if inside {
                        is_over_interactive_silhouette(rx, ry, layout_static, peek_static)
                    } else {
                        (false, false)
                    }
                } else if inside_pet {
                    is_over_interactive_silhouette(pet_rx, pet_ry, layout_static, peek_static)
                } else {
                    (false, false)
                };
                let over_cat = if effective_locked || hover_fade_active {
                    false
                } else {
                    raw_over_cat
                };

                let state_changed = over_cat != last_over_cat
                    || inside_pet != last_inside_pet
                    || alt_override != last_alt_override
                    || effective_locked != last_effective_locked
                    || hover_fade_active != last_hover_fade;
                let cursor_moved = last_cursor.0 == i32::MIN
                    || (cx - last_cursor.0).abs() > 1
                    || (cy - last_cursor.1).abs() > 1;
                let game_now = game_detect::is_heavy_gpu_app_active();
                let min_emit_gap = if inside_pet {
                    Duration::from_millis(30)
                } else if game_now {
                    Duration::from_millis(80)
                } else {
                    Duration::from_millis(45)
                };
                let gap_elapsed = last_cursor_emit.elapsed() >= min_emit_gap;
                let near_local_gaze = (pet_rx - 0.5).hypot(pet_ry - 0.42) <= 0.95;
                let has_recent_global_mouse = input_hook::has_recent_global_mouse_emit(1_500);

                if cursor_moved
                    && gap_elapsed
                    && !input_hook::linux_hook::has_recent_motion_event(300)
                {
                    input_hook::linux_hook::emit_polled_mouse_move(cx, cy);
                }

                if should_emit_kuro_cursor(
                    state_changed,
                    cursor_moved,
                    gap_elapsed,
                    inside_pet,
                    last_inside_pet,
                    over_cat,
                    last_over_cat,
                    alt_override,
                    last_alt_override,
                    near_local_gaze,
                    last_near_local_gaze,
                    eye_gaze_is_window,
                    has_recent_global_mouse,
                ) {
                    last_cursor = (cx, cy);
                    last_over_cat = over_cat;
                    last_inside_pet = inside_pet;
                    last_alt_override = alt_override;
                    last_effective_locked = effective_locked;
                    last_hover_fade = hover_fade_active;
                    last_near_local_gaze = near_local_gaze;
                    last_cursor_emit = Instant::now();
                    let _ = app.emit_to(
                        "main",
                        "kuro-cursor",
                        WindowCursorInfo {
                            rel_x: pet_rx,
                            rel_y: pet_ry,
                            inside_window: inside_pet,
                            over_cat,
                            alt_override,
                            hover_fade: hover_fade_active,
                        },
                    );
                }

                let near = (-0.15..=1.15).contains(&rx) && (-0.15..=1.15).contains(&ry);
                sleep_ms = if near
                    || is_drag
                    || is_menu
                    || is_treat
                    || is_fishing
                    || picker_bounds.is_some()
                    || alt_override
                    || hover_fade_active
                {
                    25
                } else if game_now {
                    80
                } else {
                    50
                };
            }
        })
        .ok();
}

pub fn dispatch_ipc_command(app: &AppHandle, label: &str, cmd: &str, args: Value) -> IpcReply {
    let json_ok = |v: Value| IpcReply::Json(v.to_string());
    let state = app.state::<AppState>();

    match cmd {
        "plugin:window|start_dragging" => {
            let target = args
                .get("label")
                .and_then(|v| v.as_str())
                .unwrap_or(label);
            if let Some(w) = app.get_webview_window(target) {
                let _ = w.start_dragging();
            }
            json_ok(Value::Null)
        }
        "plugin:window|close" => {
            let target = args
                .get("label")
                .and_then(|v| v.as_str())
                .unwrap_or(label);
            if target == "live" {
                close_live_capture_window(app);
            } else if target == "menu" {
                close_context_menu(app);
            } else if target == "main" {
                quit_app(app);
            }
            json_ok(Value::Null)
        }
        "plugin:event|emit" => {
            if let Some(ev) = args.get("event").and_then(|v| v.as_str()) {
                let payload = args.get("payload").cloned().unwrap_or(Value::Null);
                let _ = app.emit(ev, payload);
            }
            json_ok(Value::Null)
        }
        "plugin:event|emit_to" => {
            if let Some(ev) = args.get("event").and_then(|v| v.as_str()) {
                let payload = args.get("payload").cloned().unwrap_or(Value::Null);
                if let Some(target_label) = args
                    .get("target")
                    .and_then(|t| t.get("label").or_else(|| t.as_str().map(|_| t)))
                    .and_then(|v| v.as_str())
                {
                    let _ = app.emit_to(target_label, ev, payload);
                } else {
                    let _ = app.emit(ev, payload);
                }
            }
            json_ok(Value::Null)
        }

        // Core KuroCat commands
        "get_settings" => {
            let s = state.settings.lock().unwrap().clone();
            IpcReply::Json(serde_json::to_string(&s).unwrap_or_else(|_| "{}".into()))
        }
        "get_cats" => {
            let cats = all_cats();
            IpcReply::Json(serde_json::to_string(&cats).unwrap_or_else(|_| "[]".into()))
        }
        "get_app_version" => json_ok(json!(updater::CURRENT_VERSION)),
        "get_resolved_locale" => json_ok(json!(crate::i18n::detect_system_locale())),
        "get_admin_status" => IpcReply::Json(
            serde_json::to_string(&AdminStatus {
                supported: false,
                elevated: false,
                mac_input_diag: false,
                linux_wayland_input_hint: input_hook::linux_hook::is_wayland_input_group_needed(),
            })
            .unwrap_or_else(|_| "{}".into()),
        ),
        "get_pet_runtime_status" => {
            let status = current_pet_runtime_status(app);
            IpcReply::Json(serde_json::to_string(&status).unwrap_or_else(|_| "{}".into()))
        }
        "set_pet_visible_from_menu" => {
            let visible = args
                .get("visible")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            if visible {
                if state.paused_guard.load(Ordering::SeqCst) {
                    tray::set_pause_guard(app, false);
                }
                let updated = {
                    let mut s = state.settings.lock().unwrap();
                    if s.obs_hide_pet || s.live_hide_pet {
                        s.obs_hide_pet = false;
                        s.live_hide_pet = false;
                        save_settings(&s);
                        Some(s.clone())
                    } else {
                        None
                    }
                };
                if let Some(updated) = updated {
                    tray::sync_tray_from_app(app);
                    let _ = app.emit("kuro-settings", updated);
                }
                set_pet_visible(app, true);
            } else {
                set_pet_visible(app, false);
            }
            let status = current_pet_runtime_status(app);
            IpcReply::Json(serde_json::to_string(&status).unwrap_or_else(|_| "{}".into()))
        }
        "toggle_pause_guard_from_menu" => {
            let _ = tray::toggle_pause_guard(app);
            let status = current_pet_runtime_status(app);
            IpcReply::Json(serde_json::to_string(&status).unwrap_or_else(|_| "{}".into()))
        }
        "get_display_selector_state" | "select_display_from_menu" => json_ok(json!({
            "supported": false,
            "selectedId": Value::Null,
            "displays": []
        })),
        "trackpad_unavailable" => json_ok(json!(true)),
        "is_win7_ulw_mode" => json_ok(json!(false)),
        "trim_idle_memory" => {
            let force = args.get("force").and_then(|v| v.as_bool()).unwrap_or(false);
            trim_kylin_memory(force);
            json_ok(Value::Null)
        }
        "win7_present_frame" | "win7_sync_overlay" | "restart_as_admin"
        | "diagnose_macos_input" => json_ok(Value::Null),
        "get_game_active" => json_ok(json!(game_detect::is_game_active())),
        "get_gpu_eco_active" => json_ok(json!(game_detect::is_heavy_gpu_app_active())),
        "get_tablet_active" => json_ok(json!(game_detect::is_tablet_active())),
        "get_gamepad_active" => json_ok(json!(gamepad::is_gamepad_active())),
        "get_pause_hotkey_status" => json_ok(json!(input_hook::pause_hotkey_status())),
        "get_mcp_config" => json_ok(json!(get_mcp_config())),
        "get_agent_hooks_config" => json_ok(json!(get_agent_hooks_config(app))),
        "get_obs_url" => {
            let port = state.settings.lock().unwrap().obs_port;
            json_ok(json!(obs::obs_url(port)))
        }
        "load_local_whale_avatar" => {
            let resp = tauri::async_runtime::block_on(obs::load_local_whale_avatar(app.clone()));
            IpcReply::Binary(resp.into_bytes())
        }
        "update_settings" => {
            let raw_patch = args.get("patch").cloned().unwrap_or(Value::Null);
            match serde_json::from_value::<AppSettings>(raw_patch) {
                Ok(patch) => {
                    let updated = update_settings(app, patch);
                    IpcReply::Json(serde_json::to_string(&updated).unwrap_or_else(|_| "{}".into()))
                }
                Err(e) => IpcReply::Error(format!("Invalid settings payload: {}", e)),
            }
        }
        "set_autostart_mode" => {
            let autostart = args
                .get("autostart")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let mut patch = state.settings.lock().unwrap().clone();
            if let Err(e) = set_windows_autostart(autostart) {
                return IpcReply::Error(e);
            }
            patch.autostart = autostart;
            patch.autostart_admin = false;
            let _ = try_save_settings(&patch);
            let updated = update_settings(app, patch);
            IpcReply::Json(serde_json::to_string(&updated).unwrap_or_else(|_| "{}".into()))
        }
        "open_context_menu" => {
            let visual_bounds = args
                .get("visualBounds")
                .cloned()
                .and_then(|v| serde_json::from_value::<VisualHorizontalBounds>(v).ok());
            match open_context_menu(app, visual_bounds) {
                Ok(()) => json_ok(Value::Null),
                Err(e) => IpcReply::Error(e),
            }
        }
        "close_context_menu" => {
            close_context_menu(app);
            json_ok(Value::Null)
        }
        "close_live_capture_window" => {
            close_live_capture_window(app);
            json_ok(Value::Null)
        }
        "open_tail_picker_from_menu" => {
            close_context_menu(app);
            set_pet_visible(app, true);
            let _ = app.emit("kuro-open-tail-picker", ());
            json_ok(Value::Null)
        }
        "start_treat_feed_from_menu" => {
            let flavor = args
                .get("flavor")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            trigger_treat_feed_internal(app, flavor);
            json_ok(Value::Null)
        }
        "set_treat_active" => {
            let active = args
                .get("active")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            state.treat_active.store(active, Ordering::Relaxed);
            json_ok(Value::Null)
        }
        "set_fishing_active" => {
            let active = args
                .get("active")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            state.fishing_active.store(active, Ordering::Release);
            if active {
                handover_stage::cancel(app);
            }
            json_ok(Value::Null)
        }
        "sync_fishing_state" => {
            let snapshot = args.get("snapshot").cloned().unwrap_or(Value::Null);
            *state.fishing_snapshot.lock().unwrap() = Some(snapshot.clone());
            let _ = app.emit("kuro-fishing-state", snapshot);
            json_ok(Value::Null)
        }
        "get_fishing_state" => {
            let snap = state.fishing_snapshot.lock().unwrap().clone();
            IpcReply::Json(serde_json::to_string(&snap).unwrap_or_else(|_| "null".into()))
        }
        "fishing_command_from_menu" => {
            let cmd_val = args.get("cmd").cloned().unwrap_or(Value::Null);
            let action = cmd_val.get("action").and_then(|v| v.as_str());
            if matches!(action, Some("start" | "feed-treat" | "summon-test")) {
                close_context_menu(app);
                if !state.paused_guard.load(Ordering::Relaxed) {
                    set_pet_visible(app, true);
                }
                handover_stage::cancel(app);
            }
            match action {
                Some("start") => {
                    state.fishing_active.store(true, Ordering::Release);
                }
                Some("stop") => {
                    state.fishing_active.store(false, Ordering::Release);
                }
                _ => {}
            }
            let _ = app.emit("kuro-fishing-cmd", cmd_val);
            json_ok(Value::Null)
        }
        "record_treat_fed" => {
            let flavor = args
                .get("flavor")
                .and_then(|v| v.as_str())
                .map(config::normalize_treat_flavor);
            let updated = {
                let mut s = state.settings.lock().unwrap();
                s.treat_fed_count = s.treat_fed_count.saturating_add(1);
                if let Some(fl) = flavor {
                    s.treat_flavor = fl;
                }
                save_settings(&s);
                s.clone()
            };
            let _ = app.emit("kuro-settings", updated.clone());
            IpcReply::Json(serde_json::to_string(&updated).unwrap_or_else(|_| "{}".into()))
        }
        "preview_scale" => {
            if let Some(scale) = args.get("scale").and_then(|v| v.as_f64()) {
                let clamped = scale.clamp(0.20, 1.50);
                let _ = app.emit("kuro-scale-preview", clamped);
            }
            json_ok(Value::Null)
        }
        "preview_opacity" => {
            if let Some(op) = args.get("opacity").and_then(|v| v.as_f64()) {
                let clamped = config::normalize_opacity(op);
                let _ = app.emit("kuro-opacity-preview", clamped);
            }
            json_ok(Value::Null)
        }
        "preview_sound_volume" => {
            let vol = args
                .get("volume")
                .and_then(|v| v.as_f64())
                .map(config::normalize_sound_volume)
                .unwrap_or(1.0);
            let muted = args.get("muted").and_then(|v| v.as_bool()).unwrap_or(false);
            let _ = app.emit(
                "kuro-volume-preview",
                json!({ "volume": vol, "muted": muted }),
            );
            json_ok(Value::Null)
        }
        "broadcast_pet_interaction" => {
            let payload = args.get("payload").cloned().unwrap_or(Value::Null);
            let exclude_main = args
                .get("excludeMain")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            obs::broadcast_pet_interaction(&payload);
            if exclude_main {
                if let Some(live) = app.get_webview_window("live") {
                    let _ = live.emit("kuro-pet-interaction", &payload);
                }
            } else {
                let _ = app.emit("kuro-pet-interaction", &payload);
            }
            json_ok(Value::Null)
        }
        "trigger_pet_emotion" => {
            let emotion = args
                .get("emotion")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            let clean = match emotion.as_str() {
                "happy" | "pet" => "happy",
                "angry" | "cross" => "angry",
                "boop" | "sneeze" => "boop",
                "chin" | "heart" | "hearts" => "chin",
                "dizzy" => "dizzy",
                "sleep" | "nap" => "sleep",
                "curious" => "curious",
                "wake" | "reset" => "wake",
                _ => return json_ok(Value::Null),
            };
            let payload = json!({
                "kind": "emotion",
                "emotion": clean,
                "source": "menu",
            });
            obs::broadcast_pet_interaction(&payload);
            let _ = app.emit("kuro-pet-interaction", payload);
            json_ok(Value::Null)
        }
        "set_menu_open" => {
            let open = args.get("open").and_then(|v| v.as_bool()).unwrap_or(false);
            state.menu_open.store(open, Ordering::Relaxed);
            json_ok(Value::Null)
        }
        "set_tail_picker_bounds" => {
            let bounds = args
                .get("bounds")
                .cloned()
                .and_then(|v| serde_json::from_value::<Option<TailPickerBounds>>(v).ok())
                .flatten();
            *state.tail_picker_bounds.lock().unwrap() = bounds;
            json_ok(Value::Null)
        }
        "save_tail_picker_selection" => {
            let key_ids: Vec<String> = args
                .get("keyIds")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            let mut updated = {
                let s = state.settings.lock().unwrap();
                s.clone()
            };
            updated.tail_key_mode = "custom".to_string();
            updated.tail_key_ids = normalize_tail_key_ids(&key_ids);
            if let Err(error) = try_save_settings(&updated) {
                return IpcReply::Error(format!("保存自定义尾巴按键失败: {error}"));
            }
            {
                let mut s = state.settings.lock().unwrap();
                s.tail_key_mode = updated.tail_key_mode.clone();
                s.tail_key_ids = updated.tail_key_ids.clone();
                updated = s.clone();
            }
            tray::sync_tray_from_app(app);
            let _ = app.emit("kuro-settings", updated.clone());
            IpcReply::Json(serde_json::to_string(&updated).unwrap_or_else(|_| "{}".into()))
        }
        "set_dragging" => {
            let dragging = args
                .get("dragging")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if dragging {
                handover_stage::cancel(app);
                close_context_menu(app);
            }
            state.dragging.store(dragging, Ordering::Release);
            json_ok(Value::Null)
        }
        "set_peek_edge" => {
            handover_stage::cancel(app);
            let raw = args.get("edge").and_then(|v| v.as_str()).unwrap_or("none");
            let clean = match raw {
                "left" => "left",
                "right" => "right",
                _ => "none",
            };
            if let Ok(mut g) = state.peek_preview_edge.lock() {
                *g = "none".to_string();
            }
            if let Ok(mut g) = state.peek_edge.lock() {
                *g = clean.to_string();
            }
            let _ = app.emit("kuro-peek-preview", "none");
            let _ = app.emit("kuro-peek-edge", clean);
            json_ok(Value::Null)
        }
        "start_pet_drag" => json_ok(json!(run_linux_x11_native_drag(app))),
        "wait_linux_drag_end" => json_ok(json!(wait_linux_drag_end(app))),
        "sync_peek_edge_after_drag" => json_ok(json!(finalize_peek_edge_for_app(app))),
        "save_window_pos" => {
            save_window_pos(app);
            json_ok(Value::Null)
        }
        "reset_position" => {
            reset_window_position(app);
            json_ok(Value::Null)
        }
        "create_desktop_shortcut" => match config::create_desktop_shortcut() {
            Ok(msg) => json_ok(json!(msg)),
            Err(e) => IpcReply::Error(e),
        },
        "set_update_banner_open" => {
            let open = args.get("open").and_then(|v| v.as_bool()).unwrap_or(false);
            state.update_banner_open.store(open, Ordering::Relaxed);
            json_ok(Value::Null)
        }
        "get_cached_update_info" => {
            let info = updater::get_cached_update_info();
            IpcReply::Json(serde_json::to_string(&info).unwrap_or_else(|_| "null".into()))
        }
        "check_for_update" => match updater::check_latest_update() {
            Ok(info) => IpcReply::Json(serde_json::to_string(&info).unwrap_or_else(|_| "{}".into())),
            Err(e) => IpcReply::Error(e),
        },
        "install_update" => {
            let raw = args.get("info").cloned().unwrap_or(Value::Null);
            match serde_json::from_value::<updater::UpdateInfo>(raw) {
                Ok(info) => match updater::perform_update_install(app, info) {
                    Ok(()) => json_ok(Value::Null),
                    Err(e) => IpcReply::Error(e),
                },
                Err(e) => IpcReply::Error(format!("Invalid UpdateInfo: {}", e)),
            }
        }
        "open_release_page" => {
            if let Some(url) = args.get("url").and_then(|v| v.as_str()) {
                updater::open_url_in_browser(url);
            }
            json_ok(Value::Null)
        }
        "begin_handover_stage" => {
            let stage_id = args.get("stageId").and_then(|v| v.as_u64()).unwrap_or(0);
            match tauri::async_runtime::block_on(handover_stage::begin_handover_stage(
                app.clone(),
                stage_id,
            )) {
                Ok(b) => IpcReply::Json(serde_json::to_string(&b).unwrap_or_else(|_| "{}".into())),
                Err(e) => IpcReply::Error(e),
            }
        }
        "end_handover_stage" => {
            let stage_id = args.get("stageId").and_then(|v| v.as_u64()).unwrap_or(0);
            match tauri::async_runtime::block_on(handover_stage::end_handover_stage(
                app.clone(),
                stage_id,
            )) {
                Ok(()) => json_ok(Value::Null),
                Err(e) => IpcReply::Error(e),
            }
        }
        "set_agent_bubble_headroom" => {
            let requested_log = args
                .get("requestedLog")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let requested_horiz_log = args.get("requestedHorizLog").and_then(|v| v.as_f64());
            let expected_epoch = args.get("expectedEpoch").and_then(|v| v.as_u64());
            match tauri::async_runtime::block_on(bubble_headroom::set_agent_bubble_headroom(
                app.clone(),
                requested_log,
                requested_horiz_log,
                expected_epoch,
            )) {
                Ok(insets) => {
                    IpcReply::Json(serde_json::to_string(&insets).unwrap_or_else(|_| "{}".into()))
                }
                Err(e) => IpcReply::Error(e),
            }
        }
        "quit_app" => {
            quit_app(app);
            json_ok(Value::Null)
        }
        _ => {
            eprintln!("[kurocat-kylin] unhandled IPC command: {}", cmd);
            IpcReply::Error(format!("unhandled IPC command: {}", cmd))
        }
    }
}

pub fn handle_window_event(app: &AppHandle, label: &str, kind: i32) -> bool {
    match (label, kind) {
        ("menu", gtk_shell::WIN_EVENT_FOCUS_OUT) => {
            let state = app.state::<AppState>();
            let elapsed = state.menu_opened_at.lock().unwrap().elapsed();
            if state.menu_open.load(Ordering::Acquire) && elapsed >= Duration::from_millis(360) {
                close_context_menu(app);
            }
            false
        }
        ("menu", gtk_shell::WIN_EVENT_CLOSE_REQUESTED) => {
            close_context_menu(app);
            true
        }
        ("live", gtk_shell::WIN_EVENT_CLOSE_REQUESTED) => {
            close_live_capture_window(app);
            true
        }
        ("main", gtk_shell::WIN_EVENT_CLOSE_REQUESTED) => {
            quit_app(app);
            true
        }
        ("main", gtk_shell::WIN_EVENT_DISPLAY_SLEEP) => {
            let state = app.state::<AppState>();
            state.display_sleeping.store(true, Ordering::Release);
            let _ = app.emit_to("main", "kuro-display-sleep", true);
            let _ = std::thread::Builder::new()
                .name("kuro-kylin-sleep-trim".to_string())
                .spawn(|| {
                    trim_kylin_memory(true);
                });
            false
        }
        ("main", gtk_shell::WIN_EVENT_DISPLAY_WAKE) => {
            let state = app.state::<AppState>();
            state.display_sleeping.store(false, Ordering::Release);
            let _ = app.emit_to("main", "kuro-display-sleep", false);
            false
        }
        _ => false,
    }
}

pub fn run_kylin_app() -> Result<(), String> {
    let app = AppHandle::new();
    let app_for_win_ev = app.clone();
    let app_for_tray = app.clone();

    gtk_shell::init_gtk(
        move |label, kind| handle_window_event(&app_for_win_ev, label, kind),
        move |item_id| tray::handle_tray_action(&app_for_tray, item_id),
    )?;
    handover_stage::init_main_thread();
    bubble_headroom::init_main_thread();

    let (maj, min, mic) = gtk_shell::webkit_version();
    eprintln!(
        "[kurocat-kylin] GTK3 + WebKitGTK-4.0 initialized (WebKit {}.{}.{})",
        maj, min, mic
    );

    let win_mgr = Arc::new(GtkWindowManager::new());
    app.set_window_driver(win_mgr.clone());
    app.set_asset_lookup(crate::assets::load_dist_asset);
    app.set_main_thread_runner(|task| gtk_shell::dispatch_main_async(task));
    let app_for_exit = app.clone();
    app.set_exit_hook(move |_code| quit_app(&app_for_exit));

    let app_for_ipc = app.clone();
    let bridge = BridgeServer::start(Arc::new(move |label, cmd, args| {
        dispatch_ipc_command(&app_for_ipc, label, cmd, args)
    }))?;
    eprintln!(
        "[kurocat-kylin] local bridge listening on http://127.0.0.1:{}",
        bridge.port()
    );

    let bridge_for_emit = bridge.clone();
    app.set_emit_hook(move |target, event, payload_json| {
        bridge_for_emit.broadcast_event(target, event, payload_json);
    });

    let is_first_run = !config::config_path().exists();
    updater::init_first_run_flag(is_first_run);
    let mut initial_settings = load_settings();
    if is_first_run && initial_settings.autostart {
        if set_windows_autostart(true).is_err() {
            initial_settings.autostart = false;
        }
        save_settings(&initial_settings);
    }
    let (_, icon_png) = crate::assets::materialize_tray_icons();
    let icon_path = icon_png.to_string_lossy().into_owned();

    let settings_arc = Arc::new(Mutex::new(initial_settings.clone()));
    let mcp_enabled_arc = Arc::new(AtomicBool::new(initial_settings.mcp_enabled));
    let paused_arc = Arc::new(AtomicBool::new(false));

    app.manage(HandoverStage::default());
    app.manage(BubbleHeadroom::default());
    app.manage(AppState {
        settings: settings_arc.clone(),
        menu_open: Arc::new(AtomicBool::new(false)),
        menu_anchor_tray: Arc::new(AtomicBool::new(false)),
        tail_picker_bounds: Arc::new(Mutex::new(None)),
        menu_creating: Arc::new(AtomicBool::new(false)),
        live_creating: Arc::new(AtomicBool::new(false)),
        menu_close_gen: Arc::new(AtomicU64::new(0)),
        menu_opened_at: Arc::new(Mutex::new(Instant::now())),
        dragging: Arc::new(AtomicBool::new(false)),
        mcp_enabled: mcp_enabled_arc.clone(),
        update_banner_open: Arc::new(AtomicBool::new(false)),
        treat_active: Arc::new(AtomicBool::new(false)),
        fishing_active: Arc::new(AtomicBool::new(false)),
        fishing_snapshot: Mutex::new(None),
        display_sleeping: Arc::new(AtomicBool::new(false)),
        paused_guard: paused_arc.clone(),
        peek_edge: Arc::new(Mutex::new("none".to_string())),
        peek_preview_edge: Arc::new(Mutex::new("none".to_string())),
        bridge: bridge.clone(),
        win_mgr: win_mgr.clone(),
        icon_path: icon_path.clone(),
    });

    // Create the main transparent frameless pet window
    let (lw, lh) = window_dimensions(&initial_settings.keyboard_layout, initial_settings.scale);
    let initial_visible = !should_hide_desktop_pet(&initial_settings);
    win_mgr
        .create_window(WindowCreateOptions {
            label: "main".to_string(),
            title: "KuroCat".to_string(),
            url: bridge.page_url("index.html"),
            init_script: bridge.build_init_script("main"),
            icon_path,
            width: lw.round() as i32,
            height: lh.round() as i32,
            decorated: false,
            resizable: false,
            transparent: true,
            always_on_top: initial_settings.always_on_top,
            skip_taskbar: true,
            accept_focus: false,
            initial_visible,
        })
        .map_err(|e| e.to_string())?;

    if let Some(main_win) = app.get_webview_window("main") {
        let sf = main_win.scale_factor().unwrap_or(1.0);
        let pw = (lw * sf).round() as i32;
        let ph = (lh * sf).round() as i32;
        let (mut tx, mut ty) = match (initial_settings.x, initial_settings.y) {
            (Some(x), Some(y)) => (x, y),
            _ => default_bottom_right_position(&app, pw, ph),
        };
        let mon_rects: Vec<(i32, i32, i32, i32)> = main_win
            .available_monitors()
            .unwrap_or_default()
            .into_iter()
            .map(|m| {
                let mp = m.position();
                let ms = m.size();
                (mp.x, mp.y, ms.width as i32, ms.height as i32)
            })
            .collect();
        let offscreen = is_sentinel_offscreen_pos(tx, ty)
            || (!mon_rects.is_empty()
                && !is_window_visible_on_monitors(tx, ty, pw, ph, &mon_rects));
        if offscreen {
            eprintln!(
                "[kurocat-kylin] saved startup position ({}, {}) is off-screen; recovering to primary display (#214)",
                tx, ty
            );
            let (rx, ry) = default_bottom_right_position(&app, pw, ph);
            tx = rx;
            ty = ry;
            if let Ok(mut guard) = settings_arc.lock() {
                guard.x = Some(tx);
                guard.y = Some(ty);
                save_settings(&guard);
            }
        }
        let _ = main_win.set_position(PhysicalPosition::new(tx, ty));
    }

    tray::setup_tray(&app, &initial_settings);

    // Start shared Linux native background watchers
    input_hook::set_expression_hotkeys_enabled(initial_settings.expression_hotkeys);
    input_hook::set_pause_hotkey(&initial_settings.pause_hotkey);
    input_hook::start_global_hooks(app.clone());
    privacy::start_password_privacy_watcher(app.clone(), settings_arc.clone(), paused_arc.clone());
    game_detect::start_game_detection_watcher(app.clone(), settings_arc, paused_arc.clone());
    gamepad::start_gamepad_watcher(app.clone(), paused_arc);
    start_hit_test_loop(app.clone());
    start_storage_watcher(app.clone());
    start_periodic_memory_trim(app.clone());
    updater::start_background_update_checker(app.clone());

    // Start local HTTP MCP + Hook server
    let http_handle = app.clone();
    let agent_handle = app.clone();
    let mcp_port = if initial_settings.mcp_port == 0 {
        27420
    } else {
        initial_settings.mcp_port
    };
    if initial_settings.mcp_enabled {
        let _ = mcp::ensure_dsh_bridge_plugin(mcp_port);
    }
    mcp::start_http_mcp_server(
        mcp_port,
        mcp_enabled_arc,
        move || reload_and_emit_all(&http_handle),
        move |ev| {
            let _ = agent_handle.emit("kuro-agent-event", &ev);
            if let Ok(raw) = serde_json::to_string(&ev) {
                obs::broadcast_raw("agentEvent", &raw);
            }
        },
    );

    // Forward state broadcasts to OBS SSE clients
    app.listen("kuro-settings", |ev| {
        obs::broadcast_raw("settings", ev.payload());
    });
    app.listen("kuro-cats", |ev| {
        obs::broadcast_raw("cats", ev.payload());
    });
    app.listen("kuro-privacy", |ev| {
        obs::set_privacy_active(ev.payload().trim() == "true");
    });
    app.listen("kuro-game-active", |ev| {
        let raw = ev.payload();
        let active = serde_json::from_str::<Value>(raw)
            .ok()
            .and_then(|v| v.get("active").and_then(|a| a.as_bool()))
            .unwrap_or(false);
        obs::set_game_active(active, raw);
    });
    app.listen("kuro-tablet-active", |ev| {
        let raw = ev.payload();
        let active = serde_json::from_str::<Value>(raw)
            .ok()
            .and_then(|v| v.get("active").and_then(|a| a.as_bool()))
            .unwrap_or(false);
        obs::set_tablet_active(active, raw);
    });
    app.listen("kuro-gamepad", |ev| {
        let raw = ev.payload();
        let active = serde_json::from_str::<Value>(raw)
            .ok()
            .and_then(|v| v.get("active").and_then(|a| a.as_bool()))
            .unwrap_or(false);
        obs::set_gamepad_state(active, raw);
    });

    obs::sync_obs_server(&app, initial_settings.obs_enabled, initial_settings.obs_port);
    if initial_settings.live_capture_enabled {
        sync_live_capture_window(&app, true, &initial_settings.keyboard_layout);
    }

    // Enter GTK3 main loop (blocks until quit_app)
    gtk_shell::run_main_loop();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handover_stage_cancel_preserves_3d_cast_breed_switch() {
        let mut prev = AppSettings::default();
        prev.lao_wu_handover = true;
        prev.render_mode = "3d".to_string();
        prev.cat_breed = "black".to_string();

        let mut next_same = prev.clone();
        assert!(!should_cancel_handover_stage_on_settings_change(&prev, &next_same));

        next_same.cat_breed = "orange".to_string();
        assert!(!should_cancel_handover_stage_on_settings_change(&prev, &next_same));

        let mut next_dafeiyu = prev.clone();
        next_dafeiyu.cat_breed = "dafeiyu".to_string();
        assert!(should_cancel_handover_stage_on_settings_change(&prev, &next_dafeiyu));

        let mut next_scale = prev.clone();
        next_scale.cat_breed = "orange".to_string();
        next_scale.scale = 1.2;
        assert!(should_cancel_handover_stage_on_settings_change(&prev, &next_scale));

        let mut next_2d = prev.clone();
        next_2d.render_mode = "2d".to_string();
        next_2d.cat_breed = "orange".to_string();
        assert!(should_cancel_handover_stage_on_settings_change(&prev, &next_2d));
    }

    #[test]
    fn clamps_linux_drag_pos_with_edge_peek_margin_at_all_scales() {
        let screen = Some((0, 0, 1920, 1080));
        // Compact 35% scale (147x154): allows 35% horizontal edge push (~51px) without losing the pet
        let (lx, ly) = clamp_linux_drag_pos(-500, -500, 147, 154, screen);
        assert_eq!(lx, -51);
        assert_eq!(ly, -39);
        let (rx, ry) = clamp_linux_drag_pos(4000, 4000, 147, 154, screen);
        assert_eq!(rx, 1920 - 147 + 51);
        assert_eq!(ry, 1080 - 69);

        // Normal 100% scale (420x440) inside screen passes through unchanged
        assert_eq!(clamp_linux_drag_pos(800, 400, 420, 440, screen), (800, 400));
        // Unbounded fallback when no monitor metadata is available
        assert_eq!(clamp_linux_drag_pos(-200, 300, 147, 154, None), (-200, 300));
    }

    #[test]
    fn detects_linux_remote_desktop_wm_classes() {
        assert!(linux_is_remote_desktop_wm_class("org.remmina.Remmina"));
        assert!(linux_is_remote_desktop_wm_class("xfreerdp xfreerdp"));
        assert!(linux_is_remote_desktop_wm_class("RustDesk"));
        assert!(linux_is_remote_desktop_wm_class("ToDesk"));
        assert!(!linux_is_remote_desktop_wm_class("firefox"));
        assert!(!linux_is_remote_desktop_wm_class(""));
    }

    #[test]
    fn periodic_trim_gates_interval_interaction_and_shutdown() {
        let min = Duration::from_secs(PERIODIC_WEBVIEW_TRIM_MIN_INTERVAL_SECS);
        assert_eq!(min, Duration::from_secs(90));
        assert!(!should_run_periodic_webview_trim(
            Duration::from_secs(89),
            min,
            false,
            false,
            false,
            false,
        ));
        assert!(should_run_periodic_webview_trim(
            Duration::from_secs(90),
            min,
            false,
            false,
            false,
            false,
        ));
        assert!(!should_run_periodic_webview_trim(
            Duration::from_secs(120),
            min,
            true,
            false,
            false,
            false,
        ));
        assert!(!should_run_periodic_webview_trim(
            Duration::from_secs(120),
            min,
            false,
            true,
            false,
            false,
        ));
        assert!(!should_run_periodic_webview_trim(
            Duration::from_secs(120),
            min,
            false,
            false,
            true,
            false,
        ));
        assert!(!should_run_periodic_webview_trim(
            Duration::from_secs(120),
            min,
            false,
            false,
            false,
            true,
        ));
    }

    #[test]
    fn hover_fade_active_respects_all_three_modes_and_interaction_guards() {
        assert!(!compute_hover_fade_active("off", true, false, false, true, false));
        assert!(!compute_hover_fade_active("off", true, true, false, true, false));

        assert!(!compute_hover_fade_active("ctrl", true, false, false, false, false));
        assert!(compute_hover_fade_active("ctrl", true, false, false, true, false));
        assert!(compute_hover_fade_active("ctrl", true, true, false, true, false));
        assert!(!compute_hover_fade_active("ctrl", false, false, false, true, false));
        assert!(!compute_hover_fade_active("ctrl", true, false, true, true, false));
        assert!(!compute_hover_fade_active("ctrl", true, false, false, true, true));

        assert!(!compute_hover_fade_active("locked", true, false, false, false, false));
        assert!(compute_hover_fade_active("locked", true, false, false, true, false));
        assert!(compute_hover_fade_active("locked", true, true, false, false, false));
        assert!(!compute_hover_fade_active("locked", true, true, true, false, false));
        assert!(!compute_hover_fade_active("locked", true, true, true, true, false));
        assert!(!compute_hover_fade_active("locked", false, true, false, false, false));
        assert!(!compute_hover_fade_active("locked", true, true, false, false, true));
    }

    #[test]
    fn kuro_cursor_emit_skips_far_off_pet_noise_in_screen_gaze_mode() {
        assert!(!should_emit_kuro_cursor(
            false, true, true, false, false, false, false, false, false, false, false, false, true
        ));
        assert!(should_emit_kuro_cursor(
            false, true, true, false, false, false, false, false, false, true, false, false, true
        ));
        assert!(should_emit_kuro_cursor(
            false, true, true, true, false, false, false, false, false, true, false, false, true
        ));
        assert!(should_emit_kuro_cursor(
            true, false, false, false, false, false, false, false, false, false, false, false, true
        ));
        assert!(should_emit_kuro_cursor(
            false, true, true, false, false, false, false, false, false, false, false, true, true
        ));
        assert!(!should_emit_kuro_cursor(
            false, true, false, true, true, true, true, false, false, true, true, true, false
        ));
    }

    #[test]
    fn startup_offscreen_visibility_recovers_missing_pet_while_preserving_edge_peek() {
        let primary = [(0, 0, 1920, 1080)];
        let dual = [(0, 0, 1920, 1080), (-1920, 0, 1920, 1080)];

        assert!(is_window_visible_on_monitors(1472, 624, 420, 440, &primary));
        assert!(is_window_visible_on_monitors(-260, 300, 420, 440, &primary));
        assert!(is_window_visible_on_monitors(1760, 300, 420, 440, &primary));
        assert!(is_window_visible_on_monitors(-1000, 400, 420, 440, &dual));
        assert!(!is_window_visible_on_monitors(-1000, 400, 420, 440, &primary));
        assert!(is_sentinel_offscreen_pos(-32000, -32000));
        assert!(!is_window_visible_on_monitors(-32000, -32000, 420, 440, &primary));
    }
}
