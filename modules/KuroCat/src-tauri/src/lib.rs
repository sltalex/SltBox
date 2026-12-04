#![recursion_limit = "256"]

mod bubble_headroom;
mod cats;
mod companion_hooks;
mod config;
mod game_detect;
mod gamepad;
mod handover_stage;
mod i18n;
mod input_hook;
mod linux_webview;
#[cfg(any(target_os = "macos", test))]
mod mac_keycodes;
#[cfg(any(target_os = "macos", test))]
mod mac_modifier_mapping;
#[cfg(target_os = "macos")]
mod macos_window;
mod mcp;
mod obs;
mod privacy;
mod tray;
#[cfg(target_os = "macos")]
mod trackpad;
mod updater;
mod win_autostart;
#[cfg(windows)]
mod win7_layered;
#[cfg(windows)]
mod windows_display;

pub use win_autostart::{parse_admin_autostart_cli_action, run_admin_autostart_cli};

#[cfg(windows)]
const WIN7_OFFSCREEN_PARK_POS: i32 = -16000;

use cats::{all_cats, cat_exists, cats_path, sanitize_cat_id, CatSkinConfig};
use config::{
    config_path, load_settings, normalize_keyboard_layout, normalize_keyboard_orientation,
    normalize_tail_key_ids, normalize_tail_key_mode, save_settings, set_windows_autostart,
    try_save_settings, AppSettings,
};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Emitter, Listener, LogicalSize, Manager, PhysicalPosition, Size, State};

pub const BASE_WIDTH: f64 = 420.0;
pub const BASE_HEIGHT: f64 = 440.0;
pub const BASE_WIDTH_98: f64 = 480.0;
pub const BASE_HEIGHT_98: f64 = 450.0;
pub const BASE_WIDTH_108: f64 = 540.0;
pub const BASE_HEIGHT_108: f64 = 456.0;
pub const MIN_WINDOW_WIDTH: f64 = 100.0;
pub const MIN_WINDOW_HEIGHT: f64 = 100.0;
#[cfg(windows)]
pub const WIN7_MIN_WINDOW_WIDTH: f64 = 260.0;
#[cfg(windows)]
pub const WIN7_MIN_WINDOW_HEIGHT: f64 = 410.0;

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
    #[cfg(windows)]
    let (min_w, min_h) = if win_needs_win7_ulw() {
        (WIN7_MIN_WINDOW_WIDTH, WIN7_MIN_WINDOW_HEIGHT)
    } else {
        (MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT)
    };
    #[cfg(not(windows))]
    let (min_w, min_h) = (MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT);
    (
        (bw * s).round().max(min_w),
        (bh * s).round().max(min_h),
    )
}

/// Clamps a dragged pet window's top-left physical position against the virtual desktop bounds
/// while explicitly allowing the transparent headspace above the cat's ears (~17% of window height)
/// to slide above the screen top edge (`y < v_top`), so the cat itself can reach the very top bezel
/// without ever getting lost off-screen.
#[cfg(any(windows, test))]
fn clamp_pet_drag_position(
    x: i32,
    y: i32,
    win_w: i32,
    win_h: i32,
    v_left: i32,
    v_top: i32,
    v_width: i32,
    v_height: i32,
) -> (i32, i32) {
    let v_right = v_left + v_width.max(320);
    let v_bottom = v_top + v_height.max(240);

    // Transparent visual padding around the cat/keyboard inside the window:
    // ~17% empty air above the ears/headset; 28% side margin allows intentional deep edge-peek push (>=24%)
    // while always keeping >=72% of the pet window safely on-screen and grabbable on primary/secondary monitors.
    let top_headroom = ((win_h as f64) * 0.17).round() as i32;
    let side_margin = ((win_w as f64) * 0.28).round() as i32;
    let min_visible_h = ((win_h as f64) * 0.56).round() as i32;

    let min_x = v_left - side_margin;
    let max_x = (v_right - win_w + side_margin).max(min_x);
    let min_y = v_top - top_headroom;
    let max_y = (v_bottom - min_visible_h).max(min_y);

    (x.clamp(min_x, max_x), y.clamp(min_y, max_y))
}

/// Computes the union bounding box `(min_x, min_y, max_x, max_y)` in AppKit Y-up points
/// across all connected `NSScreen` frames `(origin_x, origin_y, width, height)`.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn macos_screens_union(frames: &[(f64, f64, f64, f64)]) -> Option<(f64, f64, f64, f64)> {
    let mut iter = frames.iter().copied();
    let (x0, y0, w0, h0) = iter.next()?;
    let mut min_x = x0;
    let mut min_y = y0;
    let mut max_x = x0 + w0.max(0.0);
    let mut max_y = y0 + h0.max(0.0);
    for (x, y, w, h) in iter {
        min_x = min_x.min(x);
        min_y = min_y.min(y);
        max_x = max_x.max(x + w.max(0.0));
        max_y = max_y.max(y + h.max(0.0));
    }
    Some((min_x, min_y, max_x, max_y))
}

/// Computes valid AppKit bottom-left `frame.origin` bounds `(min_x, max_x, min_y, max_y)` for a
/// dragged pet window across the multi-screen union box, allowing ~17% transparent headspace
/// above the cat's ears to slide past the screen top edge while keeping >=68% visible above the
/// bottom edge and 28% side margins so users can deliberately push >=24% to enter Edge-Peek.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn macos_drag_bounds(
    win_w: f64,
    win_h: f64,
    union_min_x: f64,
    union_min_y: f64,
    union_max_x: f64,
    union_max_y: f64,
) -> (f64, f64, f64, f64) {
    let win_w = win_w.max(1.0);
    let win_h = win_h.max(1.0);
    let v_width = (union_max_x - union_min_x).max(320.0);
    let v_height = (union_max_y - union_min_y).max(240.0);
    let v_right = union_min_x + v_width;
    let v_top = union_min_y + v_height;

    let top_headroom = (win_h * 0.17).round();
    let side_margin = (win_w * 0.28).round();
    let min_visible_h = (win_h * 0.68).round();

    let min_x = union_min_x - side_margin;
    let max_x = (v_right - win_w + side_margin).max(min_x);
    // AppKit Y-up: `origin.y` is the window bottom edge; `origin.y + win_h` is the top edge.
    let min_y = union_min_y + min_visible_h - win_h;
    let max_y = (v_top - win_h + top_headroom).max(min_y);

    (min_x, max_x, min_y, max_y)
}

/// Pure macOS NSWindow level coordinator for `"main"` and `"menu"` (#168):
/// - `"menu"` uses `NSModalPanelWindowLevel` (`8`): strictly above normal apps (`0`) and
///   floating palettes (`3`), yet strictly below macOS built-in SCIM IME candidate windows
///   (`~20`), menu bar (`24`), third-party IMK IMEs (`25`), and native `<select>` popups (`101`).
/// - `"main"` stays at `NSStatusWindowLevel` (`25`) when `always_on_top && !menu_open && !yielded_rdp`,
///   smoothly yields to `NSFloatingWindowLevel` (`3`) while `"menu"` is open (so `"menu"` always
///   renders above `"main"`), and drops to `NSNormalWindowLevel` (`0`) when unpinned or yielded to RDP.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn macos_window_levels(
    always_on_top: bool,
    menu_open: bool,
    yielded_rdp: bool,
) -> (isize, isize) {
    const NORMAL_LEVEL: isize = 0;
    const FLOATING_LEVEL: isize = 3;
    const MODAL_PANEL_LEVEL: isize = 8;
    const STATUS_LEVEL: isize = 25;

    let main_level = if !always_on_top || yielded_rdp {
        NORMAL_LEVEL
    } else if menu_open {
        FLOATING_LEVEL
    } else {
        STATUS_LEVEL
    };
    (main_level, MODAL_PANEL_LEVEL)
}

/// Returns `true` when at least one connected macOS `NSScreen` (full `frame`, AppKit Y-up
/// logical points) overlaps `frame` by a meaningful visible region (`>= min(48pt, 45%)` in
/// both axes). Preserves valid Edge-Peek push (up to 28% off-edge) and 17% top ear headroom
/// while rejecting corrupted, NaN, DPI-mismatched, or disconnected-monitor coordinates (#169, #104).
#[cfg(any(target_os = "macos", test))]
pub(crate) fn macos_frame_is_on_screens(
    frame: (f64, f64, f64, f64),
    screens: &[(f64, f64, f64, f64)],
) -> bool {
    let (fx, fy, fw, fh) = frame;
    if !(fx.is_finite() && fy.is_finite() && fw.is_finite() && fh.is_finite())
        || fw < 1.0
        || fh < 1.0
        || screens.is_empty()
    {
        return false;
    }
    let min_w = (fw * 0.45).max(48.0).min(fw);
    let min_h = (fh * 0.45).max(48.0).min(fh);
    screens.iter().any(|&(sx, sy, sw, sh)| {
        if !(sx.is_finite() && sy.is_finite() && sw.is_finite() && sh.is_finite())
            || sw <= 0.0
            || sh <= 0.0
        {
            return false;
        }
        let ix = (fx + fw).min(sx + sw) - fx.max(sx);
        let iy = (fy + fh).min(sy + sh) - fy.max(sy);
        ix >= min_w && iy >= min_h
    })
}

/// Ensures a macOS window frame `(x, y, w, h)` in AppKit Y-up logical points lies visibly on
/// at least one connected screen (`screens` = `(full_frame, visible_frame)` pairs, primary first).
/// - Valid on-screen positions (including Edge-Peek & ear headroom) are returned untouched.
/// - Frames that partially drifted off an edge (e.g. scaling up near top-left) clamp gently onto
///   the nearest screen's `visibleFrame`.
/// - Wildly off-screen / NaN / disconnected-monitor coordinates snap cleanly to the primary
///   screen's bottom-right home corner (#169, #104).
#[cfg(any(target_os = "macos", test))]
pub(crate) fn macos_clamp_frame_to_screens(
    frame: (f64, f64, f64, f64),
    screens: &[((f64, f64, f64, f64), (f64, f64, f64, f64))],
) -> (f64, f64, f64, f64) {
    let (fx, fy, raw_w, raw_h) = frame;
    let fw = if raw_w.is_finite() && raw_w >= 1.0 {
        raw_w
    } else {
        420.0
    };
    let fh = if raw_h.is_finite() && raw_h >= 1.0 {
        raw_h
    } else {
        440.0
    };
    let Some(&(_, primary_vis)) = screens.first() else {
        return (
            if fx.is_finite() { fx } else { 0.0 },
            if fy.is_finite() { fy } else { 0.0 },
            fw,
            fh,
        );
    };
    let home_frame = |vis: (f64, f64, f64, f64)| -> (f64, f64, f64, f64) {
        let (vx, vy, vw, _vh) = vis;
        let hx = (vx + vw - fw - 28.0).max(vx);
        let hy = vy + 16.0;
        (hx, hy, fw, fh)
    };
    if !fx.is_finite() || !fy.is_finite() {
        return home_frame(primary_vis);
    }

    let fulls: Vec<(f64, f64, f64, f64)> = screens.iter().map(|s| s.0).collect();
    if macos_frame_is_on_screens((fx, fy, fw, fh), &fulls) {
        return (fx, fy, fw, fh);
    }

    // Measure proximity & overlap against every connected screen to distinguish edge-overflow
    // from corrupted / disconnected-monitor coordinates.
    let cx = fx + fw * 0.5;
    let cy = fy + fh * 0.5;
    let mut best_idx = 0usize;
    let mut best_dist = f64::INFINITY;
    let mut best_edge_dist = f64::INFINITY;
    for (idx, &(full, _)) in screens.iter().enumerate() {
        let (sx, sy, sw, sh) = full;
        if !(sx.is_finite() && sy.is_finite() && sw.is_finite() && sh.is_finite())
            || sw <= 0.0
            || sh <= 0.0
        {
            continue;
        }
        let dx = if cx < sx {
            sx - cx
        } else if cx > sx + sw {
            cx - (sx + sw)
        } else {
            0.0
        };
        let dy = if cy < sy {
            sy - cy
        } else if cy > sy + sh {
            cy - (sy + sh)
        } else {
            0.0
        };
        let edge_dist = dx.hypot(dy);
        let center_dist = (cx - (sx + sw * 0.5)).hypot(cy - (sy + sh * 0.5));
        if edge_dist < best_edge_dist
            || ((edge_dist - best_edge_dist).abs() < 1e-6 && center_dist < best_dist)
        {
            best_edge_dist = edge_dist;
            best_dist = center_dist;
            best_idx = idx;
        }
    }

    // Far away from every connected display (e.g. disconnected external monitor or DPI-corrupted
    // PhysicalPosition from <=v5.1.7) -> recover cleanly to primary bottom-right home corner.
    let edge_threshold = fw.max(fh);
    if best_edge_dist > edge_threshold {
        return home_frame(primary_vis);
    }

    let (_, vis) = screens[best_idx];
    let (vx, vy, vw, vh) = vis;
    let max_x = (vx + vw - fw).max(vx);
    let max_y = (vy + vh - fh).max(vy);
    (fx.clamp(vx, max_x), fy.clamp(vy, max_y), fw, fh)
}

/// Computes the post-resize macOS AppKit Y-up logical frame keeping bottom-right (or Edge-Peek
/// flush edge & vertical midpoint) anchored, then clamps cleanly onto connected screens (#169).
#[cfg(any(target_os = "macos", test))]
pub(crate) fn macos_anchored_resize_frame(
    old_frame: (f64, f64, f64, f64),
    new_w: f64,
    new_h: f64,
    peek_edge: &str,
    screens: &[((f64, f64, f64, f64), (f64, f64, f64, f64))],
) -> (f64, f64, f64, f64) {
    let (ox, oy, ow, oh) = old_frame;
    let nw = new_w.max(1.0);
    let nh = new_h.max(1.0);
    let (cand_x, cand_y) = match peek_edge {
        "left" => (ox, (oy + (oh - nh) * 0.5).round()),
        "right" => ((ox + ow - nw).round(), (oy + (oh - nh) * 0.5).round()),
        // AppKit Y-up: `origin.y` IS the bottom edge! Keeping `oy` fixed anchors the bottom edge
        // without any fragile `CGDisplay::main().pixels_high()` Y-flip!
        _ => ((ox + ow - nw).round(), oy),
    };
    if peek_edge == "none" {
        if let Some((vx, vy, vw, vh)) =
            macos_active_visible_frame(screens, ox + ow * 0.5, oy + oh * 0.5)
        {
            let max_x = (vx + vw - nw).max(vx);
            let max_y = (vy + vh - nh).max(vy);
            // If scaling up pushes past the active display's visible bounds, clamp cleanly inside
            // visibleFrame while preserving normal on-screen bottom-right anchored positions.
            if cand_x < vx || cand_x > max_x || cand_y < vy || cand_y > max_y {
                return (cand_x.clamp(vx, max_x), cand_y.clamp(vy, max_y), nw, nh);
            }
        }
    }
    macos_clamp_frame_to_screens((cand_x, cand_y, nw, nh), screens)
}

/// Converts a Quartz Y-down point (logical pts) into AppKit Y-up global coordinates (logical pts).
#[cfg(any(target_os = "macos", test))]
pub(crate) fn macos_quartz_to_appkit_point(
    cg_x: f64,
    cg_y: f64,
    primary_height: f64,
) -> (f64, f64) {
    (cg_x, primary_height - cg_y)
}

/// Finds the active macOS screen's `visibleFrame` `(vx, vy, vw, vh)` in AppKit logical points
/// containing the query point `(px, py)` (in AppKit logical points), matching against full
/// `frame` bounds so points over the Dock or menu bar still resolve to the right display.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn macos_active_visible_frame(
    screens: &[((f64, f64, f64, f64), (f64, f64, f64, f64))],
    px: f64,
    py: f64,
) -> Option<(f64, f64, f64, f64)> {
    screens
        .iter()
        .copied()
        .find(|&((fx, fy, fw, fh), _)| px >= fx && px < fx + fw && py >= fy && py < fy + fh)
        .map(|(_, vis)| vis)
        .or_else(|| {
            screens
                .iter()
                .copied()
                .min_by(|((ax, ay, aw, ah), _), ((bx, by, bw, bh), _)| {
                    let da = (px - (ax + aw * 0.5)).hypot(py - (ay + ah * 0.5));
                    let db = (px - (bx + bw * 0.5)).hypot(py - (by + bh * 0.5));
                    da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
                })
                .map(|(_, vis)| vis)
        })
}

/// Computes the flush AppKit logical-point `frame.origin` `(sx, sy)` when snapping into
/// left/right Edge-Peek against a screen's `visibleFrame` `(vx, vy, vw, vh)`.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn macos_peek_snap_origin(
    edge: &str,
    win_y: f64,
    win_w: f64,
    win_h: f64,
    visible_frame: (f64, f64, f64, f64),
) -> Option<(f64, f64)> {
    let (vx, vy, vw, vh) = visible_frame;
    let clamped_y = win_y.clamp(vy, (vy + vh - win_h).max(vy));
    match edge {
        "left" => Some((vx, clamped_y)),
        "right" => Some((vx + vw - win_w, clamped_y)),
        _ => None,
    }
}

/// Converts a Quartz Y-down cursor delta `(cur_cursor - start_cursor)` into a clamped AppKit
/// Y-up window `frame.origin`.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn macos_drag_target_origin(
    start_origin: (f64, f64),
    start_cursor: (f64, f64),
    cur_cursor: (f64, f64),
    bounds: (f64, f64, f64, f64),
) -> (f64, f64) {
    let dx = cur_cursor.0 - start_cursor.0;
    let dy = cur_cursor.1 - start_cursor.1;
    let raw_x = start_origin.0 + dx;
    let raw_y = start_origin.1 - dy;
    let (min_x, max_x, min_y, max_y) = bounds;
    (raw_x.clamp(min_x, max_x), raw_y.clamp(min_y, max_y))
}

/// Computes the flush physical-pixel top-left origin `(sx, sy)` when snapping into left/right
/// Edge-Peek against a monitor work area `(wx, wy, ww, wh)`.
#[cfg(any(not(target_os = "macos"), test))]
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

/// Computes the anchored window top-left `(new_x, new_y)` after changing scale or keyboard layout:
/// - In `"left"` Edge-Peek, keeps the LEFT edge flush against the bezel and preserves vertical midpoint.
/// - In `"right"` Edge-Peek, keeps the RIGHT edge flush against the bezel and preserves vertical midpoint.
/// - Otherwise preserves the classic bottom-right anchor.
#[cfg(any(not(target_os = "macos"), test))]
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
    win: &tauri::WebviewWindow,
    layout: &str,
    scale: f64,
) -> Option<(i32, i32)> {
    handover_stage::cancel(win.app_handle());
    bubble_headroom::collapse_for_resize(win.app_handle());
    let (new_w, new_h) = window_dimensions(layout, scale);
    let active_peek_edge = win
        .state::<AppState>()
        .peek_edge
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "none".to_string());
    #[cfg(target_os = "macos")]
    {
        // Route ALL macOS resizes (both pinned display and free placement) through atomic native
        // AppKit logical-point `setFrame:display:YES` with screen clamping and `orderFrontRegardless`
        // so scale/layout changes can never mix 1x/2x DPI coordinates or hide the pet (#169).
        if let Some((px, py, mx, my)) =
            macos_window::resize_anchored(win, new_w, new_h, &active_peek_edge)
        {
            let state = win.state::<AppState>();
            let mut s = state.settings.lock().unwrap();
            s.mac_origin_x = Some(mx);
            s.mac_origin_y = Some(my);
            return Some((px, py));
        }
        bubble_headroom::notify_resize_settled(win.app_handle());
        return None;
    }
    #[cfg(not(target_os = "macos"))]
    {
        #[cfg(windows)]
        {
            let preferred = win
                .state::<AppState>()
                .settings
                .lock()
                .unwrap()
                .windows_display_id
                .clone();
            if let Some(id) = preferred.as_deref() {
                if active_peek_edge == "none" {
                    let res = windows_display::resize_pinned(win, id, new_w, new_h);
                    if res.is_none() {
                        bubble_headroom::notify_resize_settled(win.app_handle());
                    }
                    return res;
                }
            }
        }
        let sf = win.scale_factor().unwrap_or(1.0);

        #[cfg(windows)]
        if win_needs_win7_ulw() {
            let old_rect = win7_layered::get_rect();
            let _ = win.set_size(Size::Logical(LogicalSize::new(new_w, new_h)));
            let new_pw = (new_w * sf).round() as i32;
            let new_ph = (new_h * sf).round() as i32;
            let result = if let Some((ox, oy, ow, oh)) = old_rect {
                let (new_x, new_y) = compute_anchored_resize_pos(
                    &active_peek_edge,
                    ox,
                    oy,
                    ow,
                    oh,
                    new_pw,
                    new_ph,
                );
                if new_x != ox || new_y != oy {
                    win7_layered::set_position(new_x, new_y);
                }
                if win7_layered::is_overlay_active() {
                    let _ = win.set_position(PhysicalPosition::new(new_x, new_y));
                } else {
                    let _ = win.set_position(PhysicalPosition::new(
                        WIN7_OFFSCREEN_PARK_POS,
                        WIN7_OFFSCREEN_PARK_POS,
                    ));
                }
                Some((new_x, new_y))
            } else {
                None
            };
            bubble_headroom::notify_resize_settled(win.app_handle());
            return result;
        }

        let old_pos = win.outer_position().ok();
        let old_size = win.outer_size().ok();
        let _ = win.set_size(Size::Logical(LogicalSize::new(new_w, new_h)));

        let result = if let (Some(pos), Some(sz)) = (old_pos, old_size) {
            // Read actual post-resize physical outer_size when available so fractional DPI (125%/150%)
            // never introduces a 1px right-edge rounding seam during Edge-Peek.
            let actual_sz = win.outer_size().ok();
            let new_pw = actual_sz
                .map(|s| s.width as i32)
                .unwrap_or_else(|| (new_w * sf).round() as i32);
            let new_ph = actual_sz
                .map(|s| s.height as i32)
                .unwrap_or_else(|| (new_h * sf).round() as i32);
            let (new_x, new_y) = compute_anchored_resize_pos(
                &active_peek_edge,
                pos.x,
                pos.y,
                sz.width as i32,
                sz.height as i32,
                new_pw,
                new_ph,
            );
            #[cfg(not(windows))]
            let (new_x, new_y) = (new_x.max(0), new_y.max(0));
            if new_x != pos.x || new_y != pos.y {
                let _ = win.set_position(PhysicalPosition::new(new_x, new_y));
            }
            Some((new_x, new_y))
        } else {
            None
        };
        bubble_headroom::notify_resize_settled(win.app_handle());
        result
    }
}

#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Copy, Debug)]
pub(crate) struct MacWindowGeomSnapshot {
    pub visible: bool,
    pub scale_factor: f64,
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
    pub refreshed_at: Instant,
}

#[cfg(any(target_os = "macos", test))]
impl MacWindowGeomSnapshot {
    pub(crate) fn is_fresh(&self, now: Instant, max_age: Duration) -> bool {
        now.saturating_duration_since(self.refreshed_at) < max_age
    }
}

#[cfg(any(target_os = "macos", test))]
#[derive(Default)]
struct MacWindowGeomCache {
    snap: Option<MacWindowGeomSnapshot>,
}

#[cfg(any(target_os = "macos", test))]
impl MacWindowGeomCache {
    fn get_fresh(&self, now: Instant, max_age: Duration) -> Option<MacWindowGeomSnapshot> {
        self.snap.filter(|s| s.is_fresh(now, max_age))
    }

    fn store_full(
        &mut self,
        visible: bool,
        scale_factor: f64,
        x: i32,
        y: i32,
        w: u32,
        h: u32,
        now: Instant,
    ) {
        self.snap = Some(MacWindowGeomSnapshot {
            visible,
            scale_factor,
            x,
            y,
            w,
            h,
            refreshed_at: now,
        });
    }

    fn update_visible(&mut self, visible: bool) {
        if let Some(ref mut s) = self.snap {
            s.visible = visible;
        }
    }

    fn update_moved(&mut self, x: i32, y: i32) {
        if let Some(ref mut s) = self.snap {
            s.x = x;
            s.y = y;
        }
    }

    fn update_resized(&mut self, w: u32, h: u32) {
        if let Some(ref mut s) = self.snap {
            s.w = w;
            s.h = h;
        }
    }

    fn update_scale_factor(&mut self, sf: f64) {
        if let Some(ref mut s) = self.snap {
            s.scale_factor = sf;
        }
    }

    fn invalidate(&mut self) {
        self.snap = None;
    }
}

#[cfg(target_os = "macos")]
const MACOS_WINDOW_GEOM_CACHE_TTL_SECS: u64 = 30;

/// Pure pacing planner for the macOS hit-test thread during user inactivity (#161).
/// When the user has been idle and the cursor is away from the pet window with no active
/// drag/menu/banner interaction, skips redundant `CGEventCreate(NULL)` cursor queries and
/// backs off polling from 50 ms to 180–300 ms while preserving instant responsiveness near
/// the pet window or immediately upon any input event.
#[cfg(any(target_os = "macos", test))]
fn macos_hit_test_idle_plan(
    idle_secs: f64,
    last_cursor_known: bool,
    near_window: bool,
    active_interaction: bool,
) -> (bool, u64) {
    if active_interaction
        || near_window
        || !last_cursor_known
        || !idle_secs.is_finite()
        || idle_secs < 3.0
    {
        (false, 0)
    } else if idle_secs >= 30.0 {
        (true, 300)
    } else {
        (true, 180)
    }
}

/// Tracks independent macOS display/system sleep, fast-user-switch, and lock-screen states
/// (`com.apple.screenIsLocked` / `com.apple.screenIsUnlocked`) so waking the screen while still
/// on the lock screen never resumes rendering prematurely (#161).
#[cfg(any(target_os = "macos", test))]
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct MacDisplaySleepTracker {
    screen_locked: bool,
    screens_asleep: bool,
    system_sleeping: bool,
    session_resigned: bool,
}

#[cfg(any(target_os = "macos", test))]
impl MacDisplaySleepTracker {
    pub(crate) const fn new() -> Self {
        Self {
            screen_locked: false,
            screens_asleep: false,
            system_sleeping: false,
            session_resigned: false,
        }
    }

    #[inline]
    pub(crate) const fn is_sleeping(&self) -> bool {
        self.screen_locked
            || self.screens_asleep
            || self.system_sleeping
            || self.session_resigned
    }

    #[inline]
    fn transition(&mut self, update: impl FnOnce(&mut Self)) -> Option<bool> {
        let before = self.is_sleeping();
        update(self);
        let after = self.is_sleeping();
        if after != before {
            Some(after)
        } else {
            None
        }
    }

    pub(crate) fn on_screen_lock(&mut self) -> Option<bool> {
        self.transition(|s| s.screen_locked = true)
    }

    pub(crate) fn on_screen_unlock(&mut self) -> Option<bool> {
        self.transition(|s| {
            s.screen_locked = false;
            s.screens_asleep = false;
            s.system_sleeping = false;
            s.session_resigned = false;
        })
    }

    pub(crate) fn on_screens_sleep(&mut self) -> Option<bool> {
        self.transition(|s| s.screens_asleep = true)
    }

    pub(crate) fn on_screens_wake(&mut self) -> Option<bool> {
        self.transition(|s| s.screens_asleep = false)
    }

    pub(crate) fn on_system_sleep(&mut self) -> Option<bool> {
        self.transition(|s| s.system_sleeping = true)
    }

    pub(crate) fn on_system_wake(&mut self) -> Option<bool> {
        self.transition(|s| {
            s.system_sleeping = false;
            s.screens_asleep = false;
        })
    }

    pub(crate) fn on_session_resign(&mut self) -> Option<bool> {
        self.transition(|s| s.session_resigned = true)
    }

    pub(crate) fn on_session_become_active(&mut self) -> Option<bool> {
        self.transition(|s| {
            s.session_resigned = false;
            s.screens_asleep = false;
            s.system_sleeping = false;
        })
    }
}

/// Decides whether `start_hit_test_loop` needs to emit a `kuro-cursor` WebView event (#161).
/// In default `"screen"` gaze mode, `kuro-input` (`MouseMove`) already drives global eye gaze
/// once the cursor leaves the pet's local-gaze halo (`hypot(rx-0.5, ry-0.42) > 0.95`), so
/// suppressing off-pet `kuro-cursor` events avoids redundant WKWebView/WebView2 IPC.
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

static LIVE_WINDOW_OPEN: AtomicBool = AtomicBool::new(false);

#[inline]
pub(crate) fn is_live_window_open() -> bool {
    LIVE_WINDOW_OPEN.load(Ordering::Acquire)
}

#[cfg(target_os = "macos")]
fn macos_window_geom_cache() -> &'static Mutex<MacWindowGeomCache> {
    static CACHE: std::sync::OnceLock<Mutex<MacWindowGeomCache>> = std::sync::OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(MacWindowGeomCache::default()))
}

#[cfg(target_os = "macos")]
pub(crate) fn invalidate_macos_window_geom_cache() {
    if let Ok(mut g) = macos_window_geom_cache().lock() {
        g.invalidate();
    }
}

#[cfg(target_os = "macos")]
fn update_macos_window_visible_cache(visible: bool) {
    if let Ok(mut g) = macos_window_geom_cache().lock() {
        g.update_visible(visible);
    }
}

pub fn is_pet_visible(app: &AppHandle) -> bool {
    #[cfg(windows)]
    if win_needs_win7_ulw() {
        return win7_layered::is_visible();
    }
    app.get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(true)
}

#[cfg(windows)]
fn win_keep_open_menu_above_pet(app: &AppHandle) {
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
    // Showing/re-asserting the pet window can briefly activate `main` on Windows; refresh the
    // focus-loss grace timestamp and restore menu topmost + focus so the open menu never self-dismisses.
    *state.menu_opened_at.lock().unwrap() = Instant::now();
    win_activate_menu_window(&menu_win);
}

#[cfg(target_os = "macos")]
fn macos_keep_open_menu_above_pet(app: &AppHandle) {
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
    macos_window::activate_menu_window(&menu_win);
}

#[cfg(target_os = "linux")]
fn linux_keep_open_menu_above_pet(app: &AppHandle) {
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
            let _ = w.show();
            let _ = w.set_focus();
        }
    });
}

pub fn set_pet_visible(app: &AppHandle, visible: bool) {
    #[cfg(windows)]
    let on_top = app
        .state::<AppState>()
        .settings
        .lock()
        .unwrap()
        .always_on_top;
    #[cfg(target_os = "linux")]
    let saved_position = {
        let state = app.state::<AppState>();
        let settings = state.settings.lock().unwrap();
        settings.x.zip(settings.y)
    };

    #[cfg(windows)]
    if win_needs_win7_ulw() {
        win7_layered::set_visible(visible);
        if !visible {
            let _ = app.emit("kuro-win7-close-menu", ());
            win7_layered::set_overlay_active(false);
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_position(PhysicalPosition::new(
                    WIN7_OFFSCREEN_PARK_POS,
                    WIN7_OFFSCREEN_PARK_POS,
                ));
            }
        } else if on_top {
            win7_layered::reassert_topmost();
        }
        let _ = app.emit("kuro-win7-visibility", visible);
        let _ = app.emit("kuro-pet-visibility", visible);
        return;
    }

    if let Some(win) = app.get_webview_window("main") {
        if visible {
            let _ = win.show();
            #[cfg(target_os = "macos")]
            {
                if let Some((px, py, mx, my)) = macos_window::ensure_on_screen(&win, true) {
                    let state = app.state::<AppState>();
                    let mut s = state.settings.lock().unwrap();
                    s.x = Some(px);
                    s.y = Some(py);
                    s.mac_origin_x = Some(mx);
                    s.mac_origin_y = Some(my);
                    save_settings(&s);
                }
                update_macos_window_visible_cache(true);
                macos_keep_open_menu_above_pet(app);
            }
            #[cfg(target_os = "linux")]
            {
                if let Some((x, y)) = saved_position {
                    let _ = win.set_position(PhysicalPosition::new(x, y));
                }
                linux_keep_open_menu_above_pet(app);
            }
            #[cfg(windows)]
            {
                if on_top {
                    win_gentle_reassert_topmost(&win);
                }
                win_keep_open_menu_above_pet(app);
            }
        } else {
            #[cfg(target_os = "linux")]
            if let Some((px, py, _, _)) = linux_window_client_rect(&win) {
                let ins = bubble_headroom::insets_phys(app);
                let state = app.state::<AppState>();
                let mut settings = state.settings.lock().unwrap();
                settings.x = Some(px + ins.left);
                settings.y = Some(py + ins.top);
                save_settings(&settings);
            }
            let _ = win.hide();
            #[cfg(target_os = "macos")]
            update_macos_window_visible_cache(false);
        }
    }
    let _ = app.emit("kuro-pet-visibility", visible);
}

pub fn set_pet_always_on_top_with_yield(
    app: &AppHandle,
    on_top: bool,
    #[allow(unused_variables)] yield_on_fullscreen: bool,
) {
    #[cfg(windows)]
    if win_needs_win7_ulw() {
        win7_layered::set_always_on_top(on_top);
    }
    if let Some(win) = app.get_webview_window("main") {
        #[cfg(target_os = "macos")]
        {
            macos_window::configure_fullscreen(&win, on_top, yield_on_fullscreen);
            if on_top {
                macos_keep_open_menu_above_pet(app);
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = win.set_always_on_top(on_top);
        #[cfg(windows)]
        if on_top {
            win_keep_open_menu_above_pet(app);
        }
        #[cfg(target_os = "linux")]
        if on_top {
            linux_keep_open_menu_above_pet(app);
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

static APP_SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);
static APP_HANDLE_FOR_SHUTDOWN: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

pub(crate) fn should_hide_desktop_pet(s: &AppSettings) -> bool {
    (s.obs_enabled && s.obs_hide_pet) || (s.live_capture_enabled && s.live_hide_pet)
}

pub fn shutdown_pet_windows() {
    APP_SHUTTING_DOWN.store(true, Ordering::SeqCst);
    obs::shutdown_obs_server();
    if let Some(app) = APP_HANDLE_FOR_SHUTDOWN.get() {
        if let Some(w) = app.get_webview_window("live") {
            let _ = w.destroy();
        }
    }
    #[cfg(windows)]
    if win_needs_win7_ulw() {
        win7_layered::shutdown();
    }
    release_single_instance_lock();
}

/// Synchronizes the dedicated borderless chroma-key capture window (`KuroCat Live`) used by
/// Douyin / Kuaishou / Huya / Bilibili Live Companion Window Capture + Chroma Key.
/// Always builds new WebView2 windows on a background thread guarded by `live_creating` so
/// synchronous Tauri commands and tray menu handlers never deadlock the Windows UI message loop.
pub fn sync_live_capture_window(app: &AppHandle, enabled: bool, layout: &str) {
    if !enabled {
        LIVE_WINDOW_OPEN.store(false, Ordering::Release);
        if let Some(w) = app.get_webview_window("live") {
            let _ = w.destroy();
        }
        return;
    }

    let (lw, lh) = window_dimensions(layout, 1.0);
    if let Some(existing) = app.get_webview_window("live") {
        LIVE_WINDOW_OPEN.store(true, Ordering::Release);
        let _ = existing.set_size(Size::Logical(LogicalSize::new(lw, lh)));
        let _ = existing.unminimize();
        let _ = existing.show();
        return;
    }

    let creating_flag = app.state::<AppState>().live_creating.clone();
    if creating_flag
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }

    let app_c = app.clone();
    let layout_c = layout.to_string();
    std::thread::spawn(move || {
        struct ResetFlag(Arc<AtomicBool>);
        impl Drop for ResetFlag {
            fn drop(&mut self) {
                self.0.store(false, Ordering::Release);
            }
        }
        let _reset_guard = ResetFlag(creating_flag);

        if APP_SHUTTING_DOWN.load(Ordering::Acquire) {
            return;
        }
        if !app_c
            .state::<AppState>()
            .settings
            .lock()
            .unwrap()
            .live_capture_enabled
        {
            return;
        }
        if let Some(existing) = app_c.get_webview_window("live") {
            let (cur_lw, cur_lh) = window_dimensions(&layout_c, 1.0);
            let _ = existing.set_size(Size::Logical(LogicalSize::new(cur_lw, cur_lh)));
            let _ = existing.unminimize();
            let _ = existing.show();
            return;
        }

        let created = match tauri::WebviewWindowBuilder::new(
            &app_c,
            "live",
            tauri::WebviewUrl::App("obs.html?live=1".into()),
        )
        .title("KuroCat Live")
        .inner_size(lw, lh)
        .min_inner_size(240.0, 170.0)
        .decorations(false)
        .resizable(true)
        .transparent(false)
        .shadow(false)
        .always_on_top(false)
        .skip_taskbar(false)
        .additional_browser_args(WEBVIEW_BROWSER_ARGS)
        .build()
        {
            Ok(w) => {
                #[cfg(windows)]
                win_apply_webview_low_memory(&w);
                #[cfg(target_os = "macos")]
                macos_window::apply_webview_low_memory(&w);
                #[cfg(target_os = "linux")]
                linux_webview::apply_low_memory(&w);
                LIVE_WINDOW_OPEN.store(true, Ordering::Release);
                w
            }
            Err(err) => {
                eprintln!(
                    "[kurocat] sync_live_capture_window: failed to build live window: {err}"
                );
                return;
            }
        };

        let (still_enabled, cur_layout) = {
            let state = app_c.state::<AppState>();
            let s = state.settings.lock().unwrap();
            (s.live_capture_enabled, s.keyboard_layout.clone())
        };
        if APP_SHUTTING_DOWN.load(Ordering::Acquire) || !still_enabled {
            LIVE_WINDOW_OPEN.store(false, Ordering::Release);
            let _ = created.destroy();
            return;
        }
        if cur_layout != layout_c {
            let (nlw, nlh) = window_dimensions(&cur_layout, 1.0);
            let _ = created.set_size(Size::Logical(LogicalSize::new(nlw, nlh)));
        }

        let app_ev = app_c.clone();
        created.on_window_event(move |event| match event {
            tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed => {
                LIVE_WINDOW_OPEN.store(false, Ordering::Release);
                if APP_SHUTTING_DOWN.load(Ordering::Acquire) {
                    return;
                }
                let state = app_ev.state::<AppState>();
                let updated_opt = {
                    let mut s = state.settings.lock().unwrap();
                    if s.live_capture_enabled || s.live_hide_pet {
                        s.live_capture_enabled = false;
                        s.live_hide_pet = false;
                        save_settings(&s);
                        Some(s.clone())
                    } else {
                        None
                    }
                };
                if let Some(updated) = updated_opt {
                    if !should_hide_desktop_pet(&updated)
                        && !state.paused_guard.load(Ordering::Relaxed)
                    {
                        set_pet_visible(&app_ev, true);
                    }
                    tray::sync_checkmarks(&updated);
                    let _ = app_ev.emit("kuro-settings", updated);
                }
            }
            _ => {}
        });
    });
}

#[tauri::command]
async fn close_live_capture_window(app: AppHandle) {
    let state = app.state::<AppState>();
    let updated = {
        let mut s = state.settings.lock().unwrap();
        s.live_capture_enabled = false;
        s.live_hide_pet = false;
        save_settings(&s);
        s.clone()
    };
    if !should_hide_desktop_pet(&updated) && !state.paused_guard.load(Ordering::Relaxed) {
        set_pet_visible(&app, true);
    }
    tray::sync_checkmarks(&updated);
    let _ = app.emit("kuro-settings", updated);
    if let Some(w) = app.get_webview_window("live") {
        let _ = w.destroy();
    }
}

pub fn run_mcp_stdio() {
    mcp::run_stdio_mcp();
}

pub fn run_hook_cli(args: &[String]) {
    mcp::run_hook_cli(args);
}

pub struct AppState {
    pub settings: Arc<Mutex<AppSettings>>,
    pub menu_open: Arc<AtomicBool>,
    pub menu_anchor_tray: Arc<AtomicBool>,
    tail_picker_bounds: Arc<Mutex<Option<TailPickerBounds>>>,
    pub menu_creating: Arc<AtomicBool>,
    pub live_creating: Arc<AtomicBool>,
    pub menu_close_gen: Arc<AtomicU64>,
    pub menu_opened_at: Arc<Mutex<Instant>>,
    pub menu_last_hidden_at: Arc<Mutex<Instant>>,
    pub dragging: Arc<AtomicBool>,
    pub mcp_enabled: Arc<AtomicBool>,
    pub update_banner_open: Arc<AtomicBool>,
    pub treat_active: Arc<AtomicBool>,
    pub fishing_active: Arc<AtomicBool>,
    pub fishing_snapshot: Mutex<Option<serde_json::Value>>,
    pub paused_guard: Arc<AtomicBool>,
    pub peek_edge: Arc<Mutex<String>>,
    pub peek_preview_edge: Arc<Mutex<String>>,
}

/// Shared Chromium / WebView2 lean runtime flags.
/// Includes anti-occlusion & anti-background-throttling switches so the unfocused (`focus: false`),
/// transparent click-through overlay window does not collapse to 1-7 FPS when maximized DirectX /
/// CAD windows (e.g. AutoCAD 2020) are in the foreground on Windows 10/11 (#185), alongside
/// lean single-raster-thread, 1 MB disk-cache cap, spare-renderer/spellcheck/autofill suppression,
/// and V8 size-optimized heap switches (`--js-flags="--max-old-space-size=40 --optimize-for-size"`).
/// IMPORTANT: Must match `src-tauri/tauri.conf.json`'s `additionalBrowserArgs` byte-for-byte;
/// otherwise Windows WebView2 rejects creating the 2nd ("menu") window with HRESULT 0x8007139F.
const WEBVIEW_BROWSER_ARGS: &str = "--autoplay-policy=no-user-gesture-required --disable-background-networking --disable-sync --disable-extensions --disable-gpu-shader-disk-cache --disable-component-update --disable-default-apps --disable-domain-reliability --disable-speech-api --disable-print-preview --no-pings --renderer-process-limit=1 --num-raster-threads=1 --disk-cache-size=1048576 --disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-features=Translate,BackForwardCache,MediaRouter,OptimizationHints,CalculateNativeWinOcclusion,SpareRendererForSitePerProcess,SpellCheck,AutofillServerCommunication,AudioServiceOutOfProcess,GlobalMediaControls,HardwareMediaKeyHandling,MediaSessionService,PictureInPicture,LiveCaption,HeavyAdIntervention,InterestFeedContentSuggestions,OptimizationTargetPrediction --js-flags=\"--max-old-space-size=40 --optimize-for-size\"";

const SIDE_MENU_IDLE_DESTROY_SECS: u64 = 10;

/// Opts a Windows WebView2 instance into Microsoft's official Low-Memory target level
/// (`ICoreWebView2_19::SetMemoryUsageTargetLevel(LOW)`), instructing Chromium/V8/Blink/Skia
/// to aggressively shed idle caches, and disables built-in browser accelerator keys
/// (`ICoreWebView2Settings3::SetAreBrowserAcceleratorKeysEnabled(false)` — e.g. F5/Ctrl+R/Ctrl+F/Ctrl+P/zoom)
/// while keeping standard editing shortcuts intact. Gracefully no-ops on older WebView2 runtimes.
#[cfg(windows)]
fn win_apply_webview_low_memory(win: &tauri::WebviewWindow) {
    let _ = win.with_webview(|wv| {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2Settings3, ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        };
        use windows_core::Interface;
        unsafe {
            if let Ok(core) = wv.controller().CoreWebView2() {
                if let Ok(wv19) = core.cast::<ICoreWebView2_19>() {
                    let _ = wv19.SetMemoryUsageTargetLevel(COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW);
                }
                if let Ok(settings) = core.Settings() {
                    if let Ok(settings3) = settings.cast::<ICoreWebView2Settings3>() {
                        let _ = settings3.SetAreBrowserAcceleratorKeysEnabled(false);
                    }
                }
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
        let state = app.state::<AppState>();
        if state.menu_open.load(Ordering::Acquire)
            || state.menu_creating.load(Ordering::Acquire)
            || state.menu_close_gen.load(Ordering::Acquire) != gen
        {
            return;
        }
        let handle = app.clone();
        let (done_tx, done_rx) = std::sync::mpsc::sync_channel::<bool>(1);
        let queued = app.run_on_main_thread(move || {
            let state = handle.state::<AppState>();
            let should_destroy = !state.menu_open.load(Ordering::Acquire)
                && !state.menu_creating.load(Ordering::Acquire)
                && state.menu_close_gen.load(Ordering::Acquire) == gen;
            if should_destroy {
                if let Some(menu_win) = handle.get_webview_window("menu") {
                    // Fully destroy the hidden 2nd WebView2 renderer process on the main thread
                    // after atomically re-verifying it was not reopened.
                    let _ = menu_win.destroy();
                    let _ = done_tx.send(true);
                    return;
                }
            }
            let _ = done_tx.send(false);
        });
        if queued.is_ok() && done_rx.recv().unwrap_or(false) {
            std::thread::sleep(Duration::from_millis(250));
            trim_os_idle_memory(&app, true);
        }
    });
}

#[tauri::command]
fn get_resolved_locale() -> String {
    i18n::detect_system_locale().to_string()
}

const PERIODIC_WEBVIEW_TRIM_STARTUP_SETTLE_SECS: u64 = 12;
const PERIODIC_WEBVIEW_TRIM_CHECK_INTERVAL_SECS: u64 = 30;
const PERIODIC_WEBVIEW_TRIM_MIN_INTERVAL_SECS: u64 = 90;
const PERIODIC_WEBVIEW_TRIM_INPUT_QUIET_MS: u64 = 2_500;

/// Pure decision helper for the cross-platform periodic WebView / heap idle trim loop.
/// Triggers at most once per `min_interval` and only during a brief interaction lull
/// (menu closed, not dragging, and no recent keyboard/mouse-click input).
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

#[cfg(target_os = "linux")]
fn linux_trim_idle_memory(app: &AppHandle, force: bool) {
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
    linux_webview::clear_webview_cache(app);
    #[cfg(target_env = "gnu")]
    unsafe {
        extern "C" {
            fn malloc_trim(pad: usize) -> i32;
        }
        let _ = malloc_trim(0);
    }
}

pub(crate) fn trim_os_idle_memory(app: &AppHandle, force: bool) {
    #[cfg(windows)]
    {
        let _ = app;
        win_trim_process_tree_working_set(force);
    }
    #[cfg(target_os = "macos")]
    {
        macos_window::trim_idle_memory(app, force);
    }
    #[cfg(target_os = "linux")]
    {
        linux_trim_idle_memory(app, force);
    }
    #[cfg(all(not(windows), not(target_os = "macos"), not(target_os = "linux")))]
    {
        let _ = (app, force);
    }
}

#[cfg(windows)]
fn win_trim_process_tree_working_set(force: bool) {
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

    #[link(name = "kernel32")]
    extern "system" {
        fn SetProcessWorkingSetSize(
            h_process: isize,
            dw_minimum_working_set_size: usize,
            dw_maximum_working_set_size: usize,
        ) -> i32;
    }
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        JobObjectBasicProcessIdList, QueryInformationJobObject, JOBOBJECT_BASIC_PROCESS_ID_LIST,
    };
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA};

    unsafe {
        // Keep KuroCat.exe's own working set hot in RAM so WH_MOUSE_LL / WH_KEYBOARD_LL hooks,
        // input dispatch, and the hit-test thread never suffer hard page-fault stalls (#152).
        // Only trim WebView2 child processes (browser / GPU / renderer / utility) assigned to
        // our Job Object so Chromium sheds cold V8, Blink, and Skia working-set pages.
        let raw_job = WINDOWS_JOB_HANDLE.load(Ordering::Relaxed);
        if raw_job == 0 {
            return;
        }
        let job = raw_job as HANDLE;
        const MAX_PIDS: usize = 64;
        let header_size = std::mem::size_of::<JOBOBJECT_BASIC_PROCESS_ID_LIST>();
        let buf_len = header_size + MAX_PIDS * std::mem::size_of::<usize>();
        let mut buf = vec![0u8; buf_len];
        let mut returned = 0u32;
        let ok = QueryInformationJobObject(
            job,
            JobObjectBasicProcessIdList,
            buf.as_mut_ptr() as *mut core::ffi::c_void,
            buf_len as u32,
            &mut returned,
        );
        if ok == 0 {
            return;
        }
        let list = &*(buf.as_ptr() as *const JOBOBJECT_BASIC_PROCESS_ID_LIST);
        let count = (list.NumberOfProcessIdsInList as usize).min(MAX_PIDS);
        let pids_ptr = std::ptr::addr_of!(list.ProcessIdList) as *const usize;
        let self_pid = std::process::id();
        for i in 0..count {
            let pid = *pids_ptr.add(i) as u32;
            if pid == 0 || pid == self_pid {
                continue;
            }
            let h = OpenProcess(PROCESS_SET_QUOTA, 0, pid);
            if !h.is_null() {
                let _ = SetProcessWorkingSetSize(h as isize, usize::MAX, usize::MAX);
                let _ = CloseHandle(h);
            }
        }
    }
}

#[tauri::command]
async fn trim_idle_memory(app: AppHandle, force: Option<bool>) {
    let force_trim = force.unwrap_or(false);
    let _ = tauri::async_runtime::spawn_blocking(move || {
        trim_os_idle_memory(&app, force_trim);
    })
    .await;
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
struct TailPickerBounds {
    toolbar: [f64; 4],
    keyboard: [f64; 4],
    close_button: [f64; 4],
}

#[tauri::command]
fn trackpad_unavailable() -> bool {
    #[cfg(target_os = "macos")]
    {
        trackpad::UNAVAILABLE.load(Ordering::Relaxed)
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> AppSettings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
fn get_cats() -> Vec<CatSkinConfig> {
    all_cats()
}

#[tauri::command]
fn get_game_active() -> bool {
    game_detect::is_game_active()
}

#[tauri::command]
fn get_gpu_eco_active() -> bool {
    game_detect::is_heavy_gpu_app_active()
}

#[tauri::command]
fn get_tablet_active() -> bool {
    game_detect::is_tablet_active()
}

#[tauri::command]
fn get_gamepad_active() -> bool {
    gamepad::is_gamepad_active()
}

#[tauri::command]
fn get_mcp_config() -> String {
    let exe = std::env::current_exe()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| "KuroCat.exe".to_string());
    // Pure, conflict-free Stdio MCP config (compatible with Antigravity, Claude Desktop/Code,
    // Cursor, Codex, WorkBuddy, Windsurf, Trae; HTTP Streamable endpoint is also live on /mcp).
    serde_json::to_string_pretty(&serde_json::json!({
        "mcpServers": {
            "kurocat": {
                "command": exe,
                "args": ["--mcp"]
            }
        }
    }))
    .unwrap_or_default()
}

#[tauri::command]
fn get_agent_hooks_config(state: State<'_, AppState>) -> String {
    let (port, lang) = {
        let s = state.settings.lock().unwrap();
        (if s.mcp_port == 0 { 27420 } else { s.mcp_port }, s.language.clone())
    };
    let exe = std::env::current_exe()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| "KuroCat.exe".to_string());
    let exe_json = serde_json::to_string(&exe).unwrap_or_else(|_| "\"KuroCat.exe\"".to_string());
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
    let dsh_tgz_path = dsh_plugin_dir.join("dsh-kurocat.tgz").to_string_lossy().to_string();
    let opencode_plugin_path = mcp::ensure_opencode_bridge_plugin(port)
        .unwrap_or_else(|| config::app_data_dir().join("opencode-plugin").join("kurocat.js"))
        .to_string_lossy()
        .to_string();

    let config_json = serde_json::to_string_pretty(&serde_json::json!({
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
        "cursor_hooks_json": companion_hooks::cursor_config(&exe),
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
        "antigravity_hooks_json": companion_hooks::antigravity_config(&exe),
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
        "copilot_hooks_json": companion_hooks::copilot_config(&exe),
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
    let upgrade = companion_hooks::upgrade_instructions(chinese);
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

/// Must be `async fn` + `spawn_blocking` so window resizes/topmost updates/IPC emits never
/// re-enter Windows WebView2 COM STA synchronously inside `WebMessageReceived` (which deadlocks
/// the Win32 message loop and ghosts `KuroCat Menu (未响应)`).
/// Keep the expanded desktop handover stage alive across pure `cat_breed` switches
/// between 3D cast cats so rapid consecutive clicks reuse the Win32 window without
/// thrashing DXGI SwapChains or bypassing frontend click coalescing.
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

#[tauri::command]
async fn update_settings(app: AppHandle, mut patch: AppSettings) -> Result<AppSettings, String> {
    tauri::async_runtime::spawn_blocking(move || {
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

        let should_cancel_stage = {
            let s = state.settings.lock().unwrap();
            should_cancel_handover_stage_on_settings_change(&s, &patch)
        };
        if should_cancel_stage {
            handover_stage::cancel(&app);
        }
        if !patch.lao_wu_handover {
            handover_stage::ensure_canonical_width(&app);
        }

        let (
            prev_autostart,
            prev_autostart_admin,
            prev_scale,
            prev_layout,
            prev_hide_pet,
            prev_live_enabled,
            prev_language,
            prev_pause_hotkey,
            prev_always_on_top,
            prev_yield_on_fullscreen,
        ) = {
            let s = state.settings.lock().unwrap();
            (
                s.autostart,
                s.autostart_admin,
                s.scale,
                s.keyboard_layout.clone(),
                should_hide_desktop_pet(&s),
                s.live_capture_enabled,
                s.language.clone(),
                s.pause_hotkey.clone(),
                s.always_on_top,
                s.yield_on_fullscreen,
            )
        };
        patch.autostart_admin = cfg!(windows) && patch.autostart && patch.autostart_admin;
        // Elevated autostart transitions are owned by the async `set_autostart_mode` command so UAC never blocks
        // unrelated setting writes; only apply non-elevated legacy `autostart` toggles inline here.
        if patch.autostart_admin != prev_autostart_admin || prev_autostart_admin {
            patch.autostart = prev_autostart;
            patch.autostart_admin = prev_autostart_admin;
        } else if patch.autostart != prev_autostart {
            if set_windows_autostart(patch.autostart).is_err() {
                patch.autostart = prev_autostart;
            }
        }

        state.mcp_enabled.store(patch.mcp_enabled, Ordering::Relaxed);
        input_hook::set_expression_hotkeys_enabled(patch.expression_hotkeys);
        if patch.pause_hotkey != prev_pause_hotkey {
            input_hook::set_pause_hotkey(&patch.pause_hotkey);
        }
        obs::sync_obs_server(&app, patch.obs_enabled, patch.obs_port);

        let next_hide_pet = should_hide_desktop_pet(&patch);
        if next_hide_pet != prev_hide_pet && !state.paused_guard.load(Ordering::Relaxed) {
            set_pet_visible(&app, !next_hide_pet);
        }

        let size_changed =
            (patch.scale - prev_scale).abs() > 0.005 || patch.keyboard_layout != prev_layout;
        #[cfg(windows)]
        if win_needs_win7_ulw() {
            win7_layered::set_opacity(patch.opacity);
        }
        if patch.always_on_top != prev_always_on_top
            || patch.yield_on_fullscreen != prev_yield_on_fullscreen
        {
            set_pet_always_on_top_with_yield(&app, patch.always_on_top, patch.yield_on_fullscreen);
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

        let to_save = {
            let mut s = state.settings.lock().unwrap();
            #[cfg(target_os = "macos")]
            {
                // Display placement & DPI-independent logical origin are owned by AppKit window
                // operations (drag, resize, display switch), never overwritten by web patches (#169).
                patch.display_id = s.display_id.clone();
                patch.mac_origin_x = s.mac_origin_x;
                patch.mac_origin_y = s.mac_origin_y;
                if patch.display_id.is_some() || !size_changed {
                    patch.x = s.x;
                    patch.y = s.y;
                }
            }
            #[cfg(windows)]
            {
                patch.windows_display_id = s.windows_display_id.clone();
                if !size_changed {
                    patch.x = s.x;
                    patch.y = s.y;
                }
            }
            *s = patch.clone();
            s.clone()
        };
        save_settings(&to_save);

        let live_needs_sync = patch.live_capture_enabled != prev_live_enabled
            || (patch.live_capture_enabled && patch.keyboard_layout != prev_layout)
            || (patch.live_capture_enabled && app.get_webview_window("live").is_none());
        if live_needs_sync {
            sync_live_capture_window(&app, patch.live_capture_enabled, &patch.keyboard_layout);
        }
        let _ = app.emit("kuro-settings", patch.clone());
        if patch.language != prev_language {
            tray::refresh_tray_language(&app);
        } else if patch.pause_hotkey != prev_pause_hotkey {
            tray::refresh_tray_menu(&app);
        } else {
            let patch_for_tray = patch.clone();
            let _ = app.run_on_main_thread(move || {
                tray::sync_checkmarks(&patch_for_tray);
            });
        }
        if size_changed {
            reposition_context_menu_if_open(&app);
        }
        patch
    })
    .await
    .map_err(|e| e.to_string())
}

pub(crate) fn apply_autostart_and_sync(
    app: &AppHandle,
    want_autostart: bool,
    want_admin: bool,
) -> Result<AppSettings, String> {
    static AUTOSTART_APPLY_LOCK: std::sync::OnceLock<Mutex<()>> = std::sync::OnceLock::new();
    let _serial = AUTOSTART_APPLY_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap();

    let res = win_autostart::apply_windows_autostart_mode(want_autostart, want_admin);
    let state = app.state::<AppState>();
    match res {
        Ok((actual_autostart, actual_admin)) => {
            let updated = {
                let mut s = state.settings.lock().unwrap();
                s.autostart = actual_autostart;
                s.autostart_admin = actual_admin;
                save_settings(&s);
                s.clone()
            };
            tray::sync_checkmarks(&updated);
            let _ = app.emit("kuro-settings", updated.clone());
            Ok(updated)
        }
        Err(err) => {
            let current = state.settings.lock().unwrap().clone();
            tray::sync_checkmarks(&current);
            let _ = app.emit("kuro-settings", current);
            Err(err.message)
        }
    }
}

#[tauri::command]
async fn set_autostart_mode(
    app: AppHandle,
    autostart: bool,
    autostart_admin: bool,
) -> Result<AppSettings, String> {
    tauri::async_runtime::spawn_blocking(move || {
        apply_autostart_and_sync(&app, autostart, autostart_admin)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(crate) const SIDE_MENU_LOGICAL_W: f64 = 298.0;

/// Computes a non-overlapping physical position `(mx, my)` for the floating menu popover
/// beside the cat window: prefers LEFT (since the cat defaults to bottom-right), then RIGHT,
/// then ABOVE, never covering the cat when screen space allows.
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
        let mx = px - mw - gap;
        let my = (py + ph - mh).clamp(min_y, max_y);
        return (mx.clamp(min_x, max_x), my);
    }
    if space_right >= mw {
        let mx = px + pw + gap;
        let my = (py + ph - mh).clamp(min_y, max_y);
        return (mx.clamp(min_x, max_x), my);
    }

    // Tight horizontal screen fallback: try placing directly above the cat
    let space_above = (py - gap) - min_y;
    if space_above >= mh {
        let mx = (px + (pw - mw) / 2).clamp(min_x, max_x);
        let my = (py - mh - gap).clamp(min_y, max_y);
        return (mx, my);
    }

    // Last resort on very small viewports: pick side with more space, clamped on-screen
    let mx = if space_left >= space_right { min_x } else { max_x };
    let my = (py + ph - mh).clamp(min_y, max_y);
    (mx, my)
}

/// On Linux, `tao`'s `outer_position()` / `outer_size()` reads `gdk_window_get_frame_extents()`,
/// which includes WM shadow/decoration extents (e.g. WSLg Weston WM reports `_NET_FRAME_EXTENTS`
/// `38, 38, 59, 38` even on undecorated windows), whereas `inner_position()` / `inner_size()`
/// (`ConfigureNotify`) returns the exact client canvas origin & size matching `set_position()`.
#[cfg(target_os = "linux")]
fn linux_window_client_rect(win: &tauri::WebviewWindow) -> Option<(i32, i32, u32, u32)> {
    let pos = win.inner_position().or_else(|_| win.outer_position()).ok()?;
    let size = win.inner_size().or_else(|_| win.outer_size()).ok()?;
    Some((pos.x, pos.y, size.width, size.height))
}

fn current_pet_rect_and_monitor(app: &AppHandle) -> Option<((i32, i32, i32, i32), (i32, i32, i32, i32), f64)> {
    let main_win = app.get_webview_window("main")?;
    let sf = main_win.scale_factor().unwrap_or(1.0);

    #[cfg(windows)]
    let pet_rect = if win_needs_win7_ulw() {
        win7_layered::get_rect().map(|(x, y, w, h)| (x, y, w as i32, h as i32))
    } else {
        match (main_win.outer_position().ok(), main_win.outer_size().ok()) {
            (Some(p), Some(sz)) => Some((p.x, p.y, sz.width as i32, sz.height as i32)),
            _ => None,
        }
    };
    #[cfg(target_os = "linux")]
    let pet_rect = linux_window_client_rect(&main_win)
        .map(|(x, y, w, h)| (x, y, w as i32, h as i32));
    #[cfg(all(not(windows), not(target_os = "linux")))]
    let pet_rect = match (main_win.outer_position().ok(), main_win.outer_size().ok()) {
        (Some(p), Some(sz)) => Some((p.x, p.y, sz.width as i32, sz.height as i32)),
        _ => None,
    };

    let (px, py, pw, ph) = pet_rect?;
    let (px, py, pw, ph) = bubble_headroom::strip_headroom_rect(app, px, py, pw, ph);
    let pet_rect = (
        px,
        py,
        handover_stage::hit_width(app, sf, f64::from(pw)).round() as i32,
        ph,
    );
    let monitor = main_win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| main_win.primary_monitor().ok().flatten());

    let work_area = if let Some(mon) = monitor {
        let mp = mon.position();
        let ms = mon.size();
        let taskbar_margin = (46.0 * sf).round() as i32;
        (mp.x, mp.y, ms.width as i32, (ms.height as i32 - taskbar_margin).max(320))
    } else {
        (0, 0, (1920.0 * sf).round() as i32, (1030.0 * sf).round() as i32)
    };

    Some((pet_rect, work_area, sf))
}

#[derive(Debug, Clone, Copy, serde::Deserialize)]
struct VisualHorizontalBounds {
    left: f64,
    right: f64,
}

fn side_menu_geometry(
    app: &AppHandle,
    visual_bounds: Option<VisualHorizontalBounds>,
) -> Option<(i32, i32, f64, f64, u32, u32)> {
    let (mut pet_rect, work_area, sf) = current_pet_rect_and_monitor(app)?;
    if let Some(vb) = visual_bounds {
        if vb.left.is_finite() && vb.right.is_finite() && vb.right > vb.left + 20.0 {
            let (px, py, pw, ph) = pet_rect;
            let min_w = (120.0 * sf).round() as i32;
            let left_phys = (vb.left * sf).round().clamp(0.0, (pw - min_w).max(0) as f64) as i32;
            let right_phys = (vb.right * sf)
                .round()
                .clamp((left_phys + min_w) as f64, pw as f64) as i32;
            pet_rect = (px + left_phys, py, (right_phys - left_phys).max(min_w), ph);
        }
    } else if app.state::<AppState>().fishing_active.load(Ordering::Relaxed) {
        // Fallback when opened from system tray while fishing: trim the invisible mouse/keyboard right air
        let (px, py, pw, ph) = pet_rect;
        let trimmed_w = (f64::from(pw) * 0.64).round().max(120.0 * sf) as i32;
        pet_rect = (px, py, trimmed_w.min(pw), ph);
    }
    let mon_logical_h = work_area.3 as f64 / sf.max(0.5);
    let menu_logical_h = (mon_logical_h - 24.0).clamp(360.0, 608.0);
    let mw = (SIDE_MENU_LOGICAL_W * sf).round() as i32;
    let mh = (menu_logical_h * sf).round() as i32;
    let gap = (10.0 * sf).round() as i32;
    let pad = (10.0 * sf).round() as i32;
    let (mx, my) = compute_side_menu_pos(pet_rect, work_area, (mw, mh), gap, pad);
    Some((
        mx,
        my,
        SIDE_MENU_LOGICAL_W,
        menu_logical_h,
        mw.max(1) as u32,
        mh.max(1) as u32,
    ))
}

/// Computes the AppKit Y-up logical-point frame `(ox, oy, mw, mh)` for the floating menu
/// popover anchored under a macOS menu bar status item click `(ax, ay)`.
/// Handles notched MacBook menu bars (~37pt), fullscreen auto-hiding menu bars where
/// `visibleFrame == screen_frame`, multi-monitor negative-X screens, and bottom/left/right Docks.
#[cfg(any(target_os = "macos", test))]
#[allow(clippy::too_many_arguments)]
pub(crate) fn compute_macos_tray_menu_frame_appkit(
    anchor_pt: (f64, f64),
    screen_frame: (f64, f64, f64, f64),
    visible_frame: (f64, f64, f64, f64),
    logical_w: f64,
    max_logical_h: f64,
    pad: f64,
) -> (f64, f64, f64, f64) {
    let (_fx, fy, _fw, fh) = screen_frame;
    let (vx, vy, vw, vh) = visible_frame;

    let menu_bar_floor = (vy + vh).min(fy + fh - 28.0).min(anchor_pt.1);
    let avail_h = (menu_bar_floor - 6.0 - (vy + pad)).max(320.0);
    let mh = avail_h
        .clamp(360.0, max_logical_h)
        .min((menu_bar_floor - vy - pad).max(240.0));
    let mw = logical_w;
    let min_x = vx + pad;
    let max_x = (vx + vw - mw - pad).max(min_x);
    let ox = (anchor_pt.0 - mw * 0.5).clamp(min_x, max_x);
    let oy = (menu_bar_floor - 6.0 - mh).clamp(vy + pad, (menu_bar_floor - mh).max(vy + pad));
    (ox, oy, mw, mh)
}

/// Computes a physical `(mx, my)` position for the floating menu popover anchored directly
/// to a system tray icon click `(ax, ay)` on any taskbar edge (bottom, top, left, right)
/// as well as the Windows 11 hidden-icons overflow drawer, always clamped inside `work_area`.
#[cfg(any(not(target_os = "macos"), test))]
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

    // Left vertical taskbar
    if wx > mx0 && ax < wx {
        let my = (ay - mh / 2).clamp(min_y, max_y);
        return (min_x, my);
    }
    // Right vertical taskbar
    if wx + ww < mx0 + mw0 && ax >= wx + ww {
        let my = (ay - mh / 2).clamp(min_y, max_y);
        return (max_x, my);
    }
    // Top taskbar / macOS menu bar
    if (wy > my0 && ay < wy) || ay < wy + wh / 3 {
        let mx = (ax - mw / 2).clamp(min_x, max_x);
        return (mx, min_y);
    }
    // Bottom taskbar (default on Windows, including Win11 overflow flyout in bottom half)
    let mx = (ax - mw / 2).clamp(min_x, max_x);
    (mx, max_y)
}

#[cfg(not(target_os = "macos"))]
fn tray_menu_geometry(
    app: &AppHandle,
    anchor: (i32, i32),
) -> Option<(i32, i32, f64, f64, u32, u32)> {
    let main_win = app.get_webview_window("main")?;
    let monitors = main_win.available_monitors().unwrap_or_default();
    let (ax, ay) = anchor;

    let matched = monitors
        .iter()
        .find(|m| {
            let p = m.position();
            let s = m.size();
            ax >= p.x
                && ax < p.x + s.width as i32
                && ay >= p.y
                && ay < p.y + s.height as i32
        })
        .cloned()
        .or_else(|| {
            monitors
                .into_iter()
                .min_by_key(|m| {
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
        let full = (0, 0, (1920.0 * sf).round() as i32, (1080.0 * sf).round() as i32);
        let work = (0, 0, (1920.0 * sf).round() as i32, (1032.0 * sf).round() as i32);
        (sf, full, work)
    };

    let mon_logical_h = work_area.3 as f64 / sf;
    let menu_logical_h = (mon_logical_h - 24.0).clamp(360.0, 608.0);
    let mw = (SIDE_MENU_LOGICAL_W * sf).round() as i32;
    let mh = (menu_logical_h * sf).round() as i32;
    let pad = (10.0 * sf).round() as i32;
    let (mx, my) = compute_tray_menu_pos(anchor, full_mon, work_area, (mw, mh), pad);
    Some((
        mx,
        my,
        SIDE_MENU_LOGICAL_W,
        menu_logical_h,
        mw.max(1) as u32,
        mh.max(1) as u32,
    ))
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
    if let Some((mx, my, lw, lh, _pw, _ph)) = side_menu_geometry(app, None) {
        let _ = menu_win.set_size(Size::Logical(LogicalSize::new(lw, lh)));
        let _ = menu_win.set_position(PhysicalPosition::new(mx, my));
    }
}

#[cfg(windows)]
fn win_is_menu_still_focused(menu_win: &tauri::WebviewWindow) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, IsChild};
    let Ok(raw_hwnd) = menu_win.hwnd() else {
        return false;
    };
    let menu_hwnd = raw_hwnd.0 as windows_sys::Win32::Foundation::HWND;
    if menu_hwnd.is_null() {
        return false;
    }
    let fg = unsafe { GetForegroundWindow() };
    if fg.is_null() {
        return false;
    }
    fg == menu_hwnd
        || unsafe { IsChild(menu_hwnd, fg) != 0 }
        || is_ime_overlay_class(&win_window_class_name(fg))
}

#[cfg(windows)]
fn win_activate_menu_window(menu_win: &tauri::WebviewWindow) {
    use windows_sys::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow,
        SetWindowPos, HWND_TOPMOST, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
    };
    let Ok(raw_hwnd) = menu_win.hwnd() else {
        return;
    };
    let hwnd = raw_hwnd.0 as windows_sys::Win32::Foundation::HWND;
    if hwnd.is_null() {
        return;
    }
    unsafe {
        let _ = SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
        );
        let _ = BringWindowToTop(hwnd);
        if SetForegroundWindow(hwnd) == 0 {
            let fg = GetForegroundWindow();
            if !fg.is_null() && fg != hwnd {
                let cur_tid = GetCurrentThreadId();
                let fg_tid = GetWindowThreadProcessId(fg, std::ptr::null_mut());
                if fg_tid != 0 && fg_tid != cur_tid {
                    let attached = AttachThreadInput(cur_tid, fg_tid, 1) != 0;
                    let _ = BringWindowToTop(hwnd);
                    let _ = SetForegroundWindow(hwnd);
                    if attached {
                        let _ = AttachThreadInput(cur_tid, fg_tid, 0);
                    }
                }
            }
        }
    }
}

/// IMPORTANT: Must be `async fn` so Tauri executes it off the Windows UI main thread!
/// Calling `WebviewWindowBuilder::build()` inside a synchronous `#[tauri::command]`
/// deadlocks the Windows WebView2 / tao event loop (freezing right-click, left-drag, and tray exit).
pub(crate) async fn open_context_menu_from_tray(app: AppHandle) -> Result<(), String> {
    let paused = app.state::<AppState>().paused_guard.load(Ordering::SeqCst);
    let anchor = if is_pet_visible(&app) && !paused {
        None
    } else {
        #[cfg(target_os = "linux")]
        {
            input_hook::linux_hook::cursor_pos()
        }
        #[cfg(windows)]
        {
            let mut pt = windows_sys::Win32::Foundation::POINT { x: 0, y: 0 };
            if unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut pt) } != 0 {
                Some((pt.x, pt.y))
            } else {
                None
            }
        }
        #[cfg(all(not(target_os = "linux"), not(windows)))]
        {
            None
        }
    };
    open_context_menu_with_anchor(app, anchor, None).await
}

/// Toggles the floating `menu.html` panel anchored directly at the taskbar/tray icon click
/// coordinates `(ax, ay)`. Includes an anti-flicker guard so right-clicking the tray icon while
/// the tray-anchored menu is open cleanly closes it instead of blur-closing on MouseDown and
/// immediately reopening on MouseUp.
pub(crate) async fn toggle_context_menu_from_tray(
    app: AppHandle,
    anchor: Option<(i32, i32)>,
) -> Result<(), String> {
    {
        let state = app.state::<AppState>();
        if state.menu_open.load(Ordering::Acquire) {
            close_context_menu_inner(&app);
            return Ok(());
        }
        if state.menu_anchor_tray.load(Ordering::Acquire)
            && state.menu_last_hidden_at.lock().unwrap().elapsed() < Duration::from_millis(320)
        {
            return Ok(());
        }
    }
    open_context_menu_with_anchor(app, anchor, None).await
}

#[tauri::command]
async fn open_context_menu(
    app: AppHandle,
    visual_bounds: Option<VisualHorizontalBounds>,
) -> Result<(), String> {
    open_context_menu_with_anchor(app, None, visual_bounds).await
}

async fn open_context_menu_with_anchor(
    app: AppHandle,
    tray_anchor: Option<(i32, i32)>,
    visual_bounds: Option<VisualHorizontalBounds>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let geom = match tray_anchor {
        Some(_) => Some((0, 0, SIDE_MENU_LOGICAL_W, 608.0, 0u32, 0u32)),
        None => side_menu_geometry(&app, visual_bounds),
    };
    #[cfg(not(target_os = "macos"))]
    let geom = match tray_anchor {
        Some(anchor) => {
            tray_menu_geometry(&app, anchor).or_else(|| side_menu_geometry(&app, visual_bounds))
        }
        None => side_menu_geometry(&app, visual_bounds),
    };
    #[cfg_attr(target_os = "macos", allow(unused_variables))]
    let Some((mx, my, lw, lh, phys_w, phys_h)) = geom else {
        return Err("menu_geometry returned None".into());
    };

    struct ResetFlag(Arc<AtomicBool>);
    impl Drop for ResetFlag {
        fn drop(&mut self) {
            self.0.store(false, Ordering::Release);
        }
    }

    // Cancel any pending idle destroy before reusing or building the side menu.
    app.state::<AppState>()
        .menu_close_gen
        .fetch_add(1, Ordering::AcqRel);

    let menu_win = if let Some(existing) = app.get_webview_window("menu") {
        existing
    } else {
        let creating_flag = app.state::<AppState>().menu_creating.clone();
        if creating_flag
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return Ok(());
        }
        let _reset_guard = ResetFlag(creating_flag);

        // Re-check after acquiring creation guard in case a concurrent call just finished.
        if let Some(existing) = app.get_webview_window("menu") {
            existing
        } else {
            #[cfg(windows)]
            let use_transparent = !win_needs_win7_ulw();
            #[cfg(not(windows))]
            let use_transparent = true;

            let created = match tauri::WebviewWindowBuilder::new(
                &app,
                "menu",
                tauri::WebviewUrl::App("menu.html".into()),
            )
            .title("KuroCat Menu")
            .inner_size(lw, lh)
            .decorations(false)
            .resizable(false)
            .transparent(use_transparent)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .visible(false)
            // MUST match `tauri.conf.json` main window's `additionalBrowserArgs` identically;
            // otherwise Windows WebView2 rejects creating a 2nd window in the same userDataFolder
            // with HRESULT 0x8007139F (ERROR_INVALID_STATE)!
            .additional_browser_args(WEBVIEW_BROWSER_ARGS)
            .build()
            {
                Ok(w) => {
                    #[cfg(windows)]
                    win_apply_webview_low_memory(&w);
                    #[cfg(target_os = "macos")]
                    macos_window::apply_webview_low_memory(&w);
                    #[cfg(target_os = "linux")]
                    linux_webview::apply_low_memory(&w);
                    w
                }
                Err(err) => {
                    eprintln!("[kurocat] open_context_menu: failed to build menu window: {err}");
                    return Err(err.to_string());
                }
            };

            let app_ev = app.clone();
            created.on_window_event(move |event| match event {
                tauri::WindowEvent::Focused(false) => {
                    let state = app_ev.state::<AppState>();
                    let elapsed = state.menu_opened_at.lock().unwrap().elapsed();
                    if elapsed >= Duration::from_millis(360) {
                        // Defer hiding to the next message-loop turn so we never call `w.hide()`
                        // re-entrantly inside Win32 `WM_KILLFOCUS` / `WM_ACTIVATE` / IME transitions.
                        let handle = app_ev.clone();
                        let _ = app_ev.run_on_main_thread(move || {
                            let state = handle.state::<AppState>();
                            if !state.menu_open.load(Ordering::Acquire) {
                                return;
                            }
                            if state.menu_opened_at.lock().unwrap().elapsed()
                                < Duration::from_millis(360)
                            {
                                return;
                            }
                            if let Some(w) = handle.get_webview_window("menu") {
                                #[cfg(windows)]
                                if win_is_menu_still_focused(&w) {
                                    return;
                                }
                                #[cfg(target_os = "macos")]
                                if macos_window::is_menu_still_focused(&w) {
                                    return;
                                }
                                let _ = w.hide();
                            }
                            *state.menu_last_hidden_at.lock().unwrap() = Instant::now();
                            state.menu_open.store(false, Ordering::Relaxed);
                            #[cfg(target_os = "macos")]
                            macos_window::on_menu_closed(&handle);
                            schedule_side_menu_idle_destroy(handle.clone());
                        });
                    }
                }
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    let handle = app_ev.clone();
                    let _ = app_ev.run_on_main_thread(move || {
                        if let Some(w) = handle.get_webview_window("menu") {
                            let _ = w.hide();
                        }
                        let state = handle.state::<AppState>();
                        *state.menu_last_hidden_at.lock().unwrap() = Instant::now();
                        state.menu_open.store(false, Ordering::Relaxed);
                        #[cfg(target_os = "macos")]
                        macos_window::on_menu_closed(&handle);
                        schedule_side_menu_idle_destroy(handle.clone());
                    });
                }
                _ => {}
            });
            created
        }
    };

    let state = app.state::<AppState>();
    *state.menu_opened_at.lock().unwrap() = Instant::now();
    state
        .menu_anchor_tray
        .store(tray_anchor.is_some(), Ordering::Release);
    state.menu_open.store(true, Ordering::Release);

    #[cfg(target_os = "macos")]
    {
        if tray_anchor.is_none() {
            let _ = menu_win.set_size(Size::Logical(LogicalSize::new(lw, lh)));
            let _ = menu_win.set_position(PhysicalPosition::new(mx, my));
        }
        macos_window::present_menu_window(&app, &menu_win, tray_anchor);
    }
    #[cfg(not(target_os = "macos"))]
    {
        if tray_anchor.is_some() {
            // Move to target monitor first so mixed-DPI monitors apply the right scale factor,
            // then apply exact physical size and re-pin position cleanly above the taskbar.
            let _ = menu_win.set_position(PhysicalPosition::new(mx, my));
            let _ = menu_win.set_size(Size::Physical(tauri::PhysicalSize::new(phys_w, phys_h)));
            let _ = menu_win.set_position(PhysicalPosition::new(mx, my));
        } else {
            let _ = menu_win.set_size(Size::Logical(LogicalSize::new(lw, lh)));
            let _ = menu_win.set_position(PhysicalPosition::new(mx, my));
        }
        let _ = menu_win.set_always_on_top(true);
        let _ = menu_win.show();
        let _ = menu_win.set_focus();
        #[cfg(windows)]
        if tray_anchor.is_some() {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(w) = handle.get_webview_window("menu") {
                    win_activate_menu_window(&w);
                }
            });
        }
    }
    let _ = app.emit("kuro-menu-opened", ());
    Ok(())
}

fn close_context_menu_inner(app: &AppHandle) {
    if let Some(menu_win) = app.get_webview_window("menu") {
        let _ = menu_win.hide();
    }
    let state = app.state::<AppState>();
    *state.menu_last_hidden_at.lock().unwrap() = Instant::now();
    state.menu_open.store(false, Ordering::Relaxed);
    #[cfg(target_os = "macos")]
    macos_window::on_menu_closed(app);
    schedule_side_menu_idle_destroy(app.clone());
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PetRuntimeStatus {
    visible: bool,
    paused_guard: bool,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayOption {
    pub id: String,
    pub name: String,
    pub index: usize,
    pub primary: bool,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplaySelectorState {
    pub supported: bool,
    pub selected_id: Option<String>,
    pub displays: Vec<DisplayOption>,
}

fn current_pet_runtime_status(app: &AppHandle) -> PetRuntimeStatus {
    PetRuntimeStatus {
        visible: is_pet_visible(app),
        paused_guard: app.state::<AppState>().paused_guard.load(Ordering::SeqCst),
    }
}

#[tauri::command]
fn get_pet_runtime_status(app: AppHandle) -> PetRuntimeStatus {
    current_pet_runtime_status(&app)
}

#[tauri::command]
fn set_pet_visible_from_menu(app: AppHandle, visible: bool) -> PetRuntimeStatus {
    let state = app.state::<AppState>();
    if visible {
        if state.paused_guard.load(Ordering::SeqCst) {
            tray::set_pause_guard(&app, false);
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
            tray::sync_checkmarks(&updated);
            let _ = app.emit("kuro-settings", updated);
        }
        set_pet_visible(&app, true);
    } else {
        set_pet_visible(&app, false);
    }
    current_pet_runtime_status(&app)
}

#[tauri::command]
fn toggle_pause_guard_from_menu(app: AppHandle) -> PetRuntimeStatus {
    let _ = tray::toggle_pause_guard(&app);
    current_pet_runtime_status(&app)
}

#[tauri::command]
fn get_display_selector_state(app: AppHandle) -> DisplaySelectorState {
    #[cfg(windows)]
    {
        windows_display::selector_state(&app)
    }
    #[cfg(target_os = "macos")]
    {
        macos_window::selector_state(&app)
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let _ = app;
        DisplaySelectorState {
            supported: false,
            selected_id: None,
            displays: Vec::new(),
        }
    }
}

#[tauri::command]
fn select_display_from_menu(
    app: AppHandle,
    display_id: Option<String>,
) -> DisplaySelectorState {
    #[cfg(any(windows, target_os = "macos"))]
    let clean = display_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    #[cfg(windows)]
    {
        windows_display::select_display(&app, clean)
    }
    #[cfg(target_os = "macos")]
    {
        macos_window::select_display(&app, clean)
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let _ = (app, display_id);
        DisplaySelectorState {
            supported: false,
            selected_id: None,
            displays: Vec::new(),
        }
    }
}

#[tauri::command]
async fn close_context_menu(app: AppHandle) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        close_context_menu_inner(&app);
    })
    .await;
}

#[tauri::command]
async fn open_tail_picker_from_menu(app: AppHandle) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        close_context_menu_inner(&app);
        set_pet_visible(&app, true);
        let _ = app.emit("kuro-open-tail-picker", ());
    })
    .await;
}

pub(crate) fn trigger_treat_feed_internal(app: &AppHandle, flavor: Option<String>) {
    close_context_menu_inner(app);
    let state = app.state::<AppState>();
    let resolved_flavor = {
        let mut s = state.settings.lock().unwrap();
        if s.cat_breed == "dafeiyu" {
            state.treat_active.store(false, Ordering::Relaxed);
            return;
        }
        if let Some(f) = flavor {
            s.treat_flavor = config::normalize_treat_flavor(&f);
            save_settings(&s);
            let _ = app.emit("kuro-settings", s.clone());
        }
        s.treat_flavor.clone()
    };
    if !state.paused_guard.load(Ordering::Relaxed) {
        set_pet_visible(app, true);
    }
    handover_stage::cancel(app);
    state.treat_active.store(true, Ordering::Relaxed);
    let _ = app.emit(
        "kuro-treat-feed",
        serde_json::json!({ "action": "start", "flavor": resolved_flavor }),
    );
}

#[tauri::command]
async fn start_treat_feed_from_menu(app: AppHandle, flavor: Option<String>) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        trigger_treat_feed_internal(&app, flavor);
    })
    .await;
}

#[tauri::command]
fn set_treat_active(state: State<'_, AppState>, active: bool) {
    state.treat_active.store(active, Ordering::Relaxed);
}

#[tauri::command]
fn set_fishing_active(app: AppHandle, state: State<'_, AppState>, active: bool) {
    state.fishing_active.store(active, Ordering::Release);
    if active {
        handover_stage::cancel(&app);
    } else {
        #[cfg(windows)]
        if win_needs_win7_ulw() {
            win7_layered::release_fishing_capture();
        }
    }
}

#[tauri::command]
fn sync_fishing_state(
    app: AppHandle,
    state: State<'_, AppState>,
    snapshot: serde_json::Value,
) {
    *state.fishing_snapshot.lock().unwrap() = Some(snapshot.clone());
    let _ = app.emit("kuro-fishing-state", snapshot);
}

#[tauri::command]
fn get_fishing_state(state: State<'_, AppState>) -> Option<serde_json::Value> {
    state.fishing_snapshot.lock().unwrap().clone()
}

#[tauri::command]
async fn fishing_command_from_menu(app: AppHandle, cmd: serde_json::Value) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let action = cmd.get("action").and_then(|v| v.as_str());
        if matches!(action, Some("start" | "feed-treat" | "summon-test")) {
            close_context_menu_inner(&app);
            if !state.paused_guard.load(Ordering::Relaxed) {
                set_pet_visible(&app, true);
            }
            handover_stage::cancel(&app);
        }
        match action {
            Some("start") => {
                state.fishing_active.store(true, Ordering::Release);
            }
            Some("stop") => {
                state.fishing_active.store(false, Ordering::Release);
                #[cfg(windows)]
                if win_needs_win7_ulw() {
                    win7_layered::release_fishing_capture();
                }
            }
            _ => {}
        }
        let _ = app.emit("kuro-fishing-cmd", cmd);
    })
    .await;
}

#[tauri::command]
async fn record_treat_fed(
    app: AppHandle,
    flavor: Option<String>,
) -> Result<AppSettings, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let updated = {
            let mut s = state.settings.lock().unwrap();
            if let Some(f) = flavor {
                s.treat_flavor = config::normalize_treat_flavor(&f);
            }
            s.treat_fed_count = s.treat_fed_count.saturating_add(1);
            s.clone()
        };
        save_settings(&updated);
        let _ = app.emit("kuro-settings", updated.clone());
        updated
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn preview_scale(app: AppHandle, scale: f64) {
    let clamped = scale.clamp(0.20, 1.50);
    let _ = app.emit("kuro-scale-preview", clamped);
}

#[tauri::command]
async fn preview_opacity(app: AppHandle, opacity: f64) {
    let clamped = config::normalize_opacity(opacity);
    #[cfg(windows)]
    if win_needs_win7_ulw() {
        win7_layered::set_opacity(clamped);
    }
    let _ = app.emit("kuro-opacity-preview", clamped);
}

#[tauri::command]
async fn preview_sound_volume(app: AppHandle, volume: f64, muted: bool) {
    let clamped = config::normalize_sound_volume(volume);
    let _ = app.emit(
        "kuro-volume-preview",
        serde_json::json!({ "volume": clamped, "muted": muted }),
    );
}

#[tauri::command]
fn get_obs_url(state: State<'_, AppState>) -> String {
    let port = state.settings.lock().unwrap().obs_port;
    obs::obs_url(port)
}

#[tauri::command]
async fn broadcast_pet_interaction(
    app: AppHandle,
    payload: serde_json::Value,
    exclude_main: Option<bool>,
) {
    obs::broadcast_pet_interaction(&payload);
    if exclude_main.unwrap_or(false) {
        if let Some(live) = app.get_webview_window("live") {
            let _ = live.emit("kuro-pet-interaction", &payload);
        }
    } else {
        let _ = app.emit("kuro-pet-interaction", &payload);
    }
}

#[tauri::command]
async fn trigger_pet_emotion(app: AppHandle, emotion: String) {
    let clean = match emotion.trim().to_ascii_lowercase().as_str() {
        "happy" | "pet" => "happy",
        "angry" | "cross" => "angry",
        "boop" | "sneeze" => "boop",
        "chin" | "heart" | "hearts" => "chin",
        "dizzy" => "dizzy",
        "sleep" | "nap" => "sleep",
        "curious" => "curious",
        "wake" | "reset" => "wake",
        _ => return,
    };
    let payload = serde_json::json!({
        "kind": "emotion",
        "emotion": clean,
        "source": "menu",
    });
    obs::broadcast_pet_interaction(&payload);
    let _ = app.emit("kuro-pet-interaction", payload);
}

#[tauri::command]
fn set_menu_open(state: State<'_, AppState>, open: bool) {
    state.menu_open.store(open, Ordering::Relaxed);
}

#[tauri::command]
fn set_tail_picker_bounds(state: State<'_, AppState>, bounds: Option<TailPickerBounds>) {
    *state.tail_picker_bounds.lock().unwrap() = bounds;
}

#[tauri::command]
async fn save_tail_picker_selection(
    app: AppHandle,
    key_ids: Vec<String>,
) -> Result<AppSettings, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let mut updated = {
            let settings = state.settings.lock().unwrap();
            settings.clone()
        };
        updated.tail_key_mode = "custom".to_string();
        updated.tail_key_ids = normalize_tail_key_ids(&key_ids);
        try_save_settings(&updated)
            .map_err(|error| format!("保存自定义尾巴按键失败: {error}"))?;
        {
            let mut settings = state.settings.lock().unwrap();
            settings.tail_key_mode = updated.tail_key_mode.clone();
            settings.tail_key_ids = updated.tail_key_ids.clone();
            updated = settings.clone();
        }
        let _ = app.emit("kuro-settings", updated.clone());
        Ok(updated)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
static WIN_NATIVE_DRAG_ACTIVE: AtomicBool = AtomicBool::new(false);
#[cfg(windows)]
static WIN_FALLBACK_FINALIZED: AtomicBool = AtomicBool::new(false);

#[cfg(windows)]
pub(crate) fn is_win_native_drag_active() -> bool {
    WIN_NATIVE_DRAG_ACTIVE.load(Ordering::Acquire)
}

#[cfg(windows)]
pub(crate) fn start_win7_native_drag(app: AppHandle) {
    if WIN_NATIVE_DRAG_ACTIVE.load(Ordering::Acquire) {
        return;
    }
    std::thread::spawn(move || {
        let _ = run_windows_native_drag(app, None);
    });
}

#[cfg(windows)]
struct WinDragGuard {
    dragging: Arc<AtomicBool>,
    app: Option<AppHandle>,
}

#[cfg(windows)]
impl Drop for WinDragGuard {
    fn drop(&mut self) {
        if let Some(app) = self.app.take() {
            let _ = app.emit("kuro-native-drag", false);
        }
        self.dragging.store(false, Ordering::Release);
        WIN_NATIVE_DRAG_ACTIVE.store(false, Ordering::Release);
    }
}

/// Decides what `run_windows_native_drag` should return when neither `GetAsyncKeyState` nor
/// `WH_MOUSE_LL`/Raw Input reports the primary button held on entry:
/// - Hit-test fallback (`from_fallback = true`): returns `false` (no drag started; caller ignores).
/// - Win7 ULW (`is_win7 = true`): returns `true` so JS never invokes `startDragging()` on the
///   offscreen-parked WebView2 HWND.
/// - Regular mouse/touchpad (`!pen_active`): returns `true` ("handled / cleanly ended") because the
///   user already released the button during JS's 320ms hold timer / IPC transit; returning `false`
///   would invoke `tao`'s `startDragging()` (`WM_NCLBUTTONDOWN(HTCAPTION)`) with no button held,
///   which can activate the window and leave `tao`'s internal `dragging` flag stuck `true`.
/// - Live stylus/pen (`pen_active = true` on Win10/11): returns `false` so pen drivers that bypass
///   `VK_LBUTTON` / `WH_MOUSE_LL` can still fall back to Tauri's native `startDragging()`.
#[cfg(any(windows, test))]
fn win_native_drag_handled_when_buttons_up(
    from_fallback: bool,
    is_win7: bool,
    pen_active: bool,
) -> bool {
    if from_fallback {
        return false;
    }
    is_win7 || !pen_active
}

/// Native 120Hz unclamped pointer drag loop for Windows (#87, #26):
/// - Honors left-handed swapped mouse buttons (`SM_SWAPBUTTON`) via `win_async_primary_button_down()`
///   and falls back to `WH_MOUSE_LL` left-button state for precision touchpad tap-drag / virtual mice.
/// - If neither button source is down on entry, regular mouse/touchpad releases return `true` so
///   JS exits cleanly without invoking broken `startDragging()` on an already-released button, while
///   active stylus/pen drivers (or immediate `SetWindowPos` failure) still return `false` for fallback.
/// - Also callable directly from `start_hit_test_loop` (`initial_cursor = Some(...)`) as an
///   unfocused/swallowed-mousedown safety net identical to macOS (#59).
#[cfg(windows)]
fn run_windows_native_drag(app: AppHandle, initial_cursor: Option<(i32, i32)>) -> bool {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetCursorPos, GetSystemMetrics, SetWindowPos, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
        SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER,
    };

    let from_fallback = initial_cursor.is_some();
    if WIN_NATIVE_DRAG_ACTIVE
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        if !from_fallback {
            while WIN_NATIVE_DRAG_ACTIVE.load(Ordering::Acquire) {
                std::thread::sleep(Duration::from_millis(8));
            }
            return true;
        }
        return false;
    }

    WIN_FALLBACK_FINALIZED.store(false, Ordering::Release);
    handover_stage::cancel(&app);
    let Some(win) = app.get_webview_window("main") else {
        WIN_NATIVE_DRAG_ACTIVE.store(false, Ordering::Release);
        return false;
    };
    let is_win7 = win_needs_win7_ulw();
    let hwnd_raw: isize = match win.hwnd() {
        Ok(h) => h.0 as isize,
        Err(_) => {
            WIN_NATIVE_DRAG_ACTIVE.store(false, Ordering::Release);
            return false;
        }
    };
    let (start_wx, start_wy, win_w, win_h) = if is_win7 {
        match win7_layered::get_rect() {
            Some((x, y, w, h)) => (x, y, w, h),
            None => {
                WIN_NATIVE_DRAG_ACTIVE.store(false, Ordering::Release);
                return false;
            }
        }
    } else {
        let Ok(pos) = win.outer_position() else {
            WIN_NATIVE_DRAG_ACTIVE.store(false, Ordering::Release);
            return false;
        };
        let Ok(sz) = win.outer_size() else {
            WIN_NATIVE_DRAG_ACTIVE.store(false, Ordering::Release);
            return false;
        };
        (pos.x, pos.y, sz.width as i32, sz.height as i32)
    };

    let (start_cx, start_cy) = if let Some(pt) = initial_cursor {
        pt
    } else {
        let mut pt = POINT { x: 0, y: 0 };
        if unsafe { GetCursorPos(&mut pt) } == 0 {
            WIN_NATIVE_DRAG_ACTIVE.store(false, Ordering::Release);
            return false;
        }
        (pt.x, pt.y)
    };

    let async_initial = input_hook::win_async_primary_button_down();
    let hook_initial = input_hook::win_hook_left_button_down();
    let middle_initial = unsafe {
        (windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState(0x04) as u16 & 0x8000)
            != 0
    };
    let drag_via_middle = middle_initial && !async_initial && !hook_initial;
    if !async_initial && !hook_initial && !middle_initial {
        WIN_NATIVE_DRAG_ACTIVE.store(false, Ordering::Release);
        return win_native_drag_handled_when_buttons_up(
            from_fallback,
            is_win7,
            input_hook::is_live_pen_active(),
        );
    }

    if is_win7 {
        win7_layered::release_fishing_capture();
    }

    let ins = bubble_headroom::insets_phys(&app);
    let pet_win_w = (win_w - ins.left - ins.right).max(1);
    let pet_win_h = (win_h - ins.top).max(1);
    let offset_x = start_cx - start_wx;
    let offset_y = start_cy - start_wy;

    let (dragging_flag, paused_guard, peek_edge_state, peek_preview_state, fishing_active_state) = {
        let state = app.state::<AppState>();
        (
            state.dragging.clone(),
            state.paused_guard.clone(),
            state.peek_edge.clone(),
            state.peek_preview_edge.clone(),
            state.fishing_active.clone(),
        )
    };
    dragging_flag.store(true, Ordering::Release);
    let mut guard = WinDragGuard {
        dragging: dragging_flag,
        app: None,
    };

    if from_fallback {
        guard.app = Some(app.clone());
        let _ = app.emit("kuro-native-drag", true);
    }

    let pulled_from_edge: &'static str = peek_edge_state
        .lock()
        .map(|mut g| {
            let prev = match g.as_str() {
                "left" => "left",
                "right" => "right",
                _ => "none",
            };
            *g = "none".to_string();
            prev
        })
        .unwrap_or("none");
    if pulled_from_edge != "none" {
        let _ = app.emit("kuro-peek-edge", "none");
    }
    if let Ok(mut g) = peek_preview_state.lock() {
        *g = "none".to_string();
    }

    let monitor_areas: Vec<((i32, i32, i32, i32), (i32, i32, i32, i32))> = win
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|m| {
            let mp = m.position();
            let ms = m.size();
            let w = m.work_area();
            (
                (mp.x, mp.y, ms.width as i32, ms.height as i32),
                (
                    w.position.x,
                    w.position.y,
                    w.size.width as i32,
                    w.size.height as i32,
                ),
            )
        })
        .collect();

    let mut last_x = start_wx;
    let mut last_y = start_wy;
    let mut moved_any = false;
    let mut set_pos_failed_immediately = false;
    let mut use_async_only = async_initial;
    let mut candidate_edge: &'static str = "none";
    let mut candidate_since = Instant::now();
    let mut emitted_preview: &'static str = "none";
    let mut suppress_edge: &'static str = pulled_from_edge;
    let hwnd = hwnd_raw as windows_sys::Win32::Foundation::HWND;

    loop {
        if paused_guard.load(Ordering::Relaxed) {
            break;
        }
        let btn_down = if drag_via_middle {
            unsafe {
                (windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState(0x04) as u16
                    & 0x8000)
                    != 0
            }
        } else {
            let async_down = input_hook::win_async_primary_button_down();
            if async_down {
                use_async_only = true;
            }
            if use_async_only {
                async_down
            } else {
                async_down || input_hook::win_hook_left_button_down()
            }
        };
        if !btn_down {
            break;
        }

        let mut pt = POINT { x: 0, y: 0 };
        if unsafe { GetCursorPos(&mut pt) } != 0 {
            let (v_left, v_top, v_w, v_h) = unsafe {
                (
                    GetSystemMetrics(SM_XVIRTUALSCREEN),
                    GetSystemMetrics(SM_YVIRTUALSCREEN),
                    GetSystemMetrics(SM_CXVIRTUALSCREEN),
                    GetSystemMetrics(SM_CYVIRTUALSCREEN),
                )
            };
            let (nx_pet, ny_pet) = clamp_pet_drag_position(
                pt.x - offset_x + ins.left,
                pt.y - offset_y + ins.top,
                pet_win_w,
                pet_win_h,
                v_left,
                v_top,
                v_w,
                v_h,
            );
            let nx = nx_pet - ins.left;
            let ny = ny_pet - ins.top;
            if nx != last_x || ny != last_y {
                let mut ok = true;
                if is_win7 {
                    win7_layered::set_position(nx, ny);
                    if win7_layered::is_overlay_active() {
                        unsafe {
                            let _ = SetWindowPos(
                                hwnd,
                                std::ptr::null_mut(),
                                nx,
                                ny,
                                0,
                                0,
                                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                            );
                        }
                    }
                } else {
                    let res = unsafe {
                        SetWindowPos(
                            hwnd,
                            std::ptr::null_mut(),
                            nx,
                            ny,
                            0,
                            0,
                            SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                        )
                    };
                    if res == 0 {
                        ok = false;
                    }
                }
                if !ok && !moved_any && !from_fallback {
                    set_pos_failed_immediately = true;
                    break;
                }
                last_x = nx;
                last_y = ny;
                moved_any = true;
            }

            let active_mon = monitor_areas
                .iter()
                .copied()
                .find(|&((mx, my, mw, mh), _)| {
                    pt.x >= mx && pt.x < mx + mw && pt.y >= my && pt.y < my + mh
                })
                .map(|(_, work)| work)
                .or_else(|| monitor_areas.first().map(|(_, work)| *work))
                .unwrap_or((v_left, v_top, v_w, v_h));
            let detected_edge = if fishing_active_state.load(Ordering::Relaxed) {
                "none"
            } else {
                detect_corner_safe_peek_edge(
                    pt.x,
                    pt.y,
                    last_x + ins.left,
                    last_y + ins.top,
                    pet_win_w,
                    pet_win_h,
                    active_mon.0,
                    active_mon.1,
                    active_mon.2,
                    active_mon.3,
                )
            };
            if suppress_edge != "none" && detected_edge == "none" {
                suppress_edge = "none";
            }
            let raw_edge = if suppress_edge != "none" && detected_edge == suppress_edge {
                "none"
            } else {
                detected_edge
            };

            if raw_edge == "none" {
                candidate_edge = "none";
                if emitted_preview != "none" {
                    emitted_preview = "none";
                    if let Ok(mut g) = peek_preview_state.lock() {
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
                    if let Ok(mut g) = peek_preview_state.lock() {
                        *g = raw_edge.to_string();
                    }
                    let _ = app.emit("kuro-peek-preview", raw_edge);
                }
            }
        }
        std::thread::sleep(Duration::from_millis(8));
    }

    if set_pos_failed_immediately {
        drop(guard);
        return false;
    }

    if from_fallback {
        let _ = finalize_peek_edge_for_app(&app);
        WIN_FALLBACK_FINALIZED.store(true, Ordering::Release);
    }
    drop(guard);
    save_window_pos_inner(app.clone());
    if ins.is_active() {
        // Re-clamp top/left/right bubble aprons to the new monitor & screen edges.
        bubble_headroom::collapse(&app);
    }
    true
}

#[cfg(target_os = "macos")]
static MACOS_NATIVE_DRAG_ACTIVE: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "macos")]
static MACOS_FALLBACK_FINALIZED: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "macos")]
struct MacosDragGuard {
    dragging: Arc<AtomicBool>,
    app: Option<AppHandle>,
}

#[cfg(target_os = "macos")]
impl Drop for MacosDragGuard {
    fn drop(&mut self) {
        if let Some(app) = self.app.take() {
            let _ = app.emit("kuro-native-drag", false);
        }
        self.dragging.store(false, Ordering::Release);
        MACOS_NATIVE_DRAG_ACTIVE.store(false, Ordering::Release);
    }
}

/// Native 120Hz AppKit drag loop for macOS (#59):
/// Drives `NSWindow::setFrameOrigin:` directly from CoreGraphics cursor & left-button state
/// (`CGEventCreate`/`CGEventGetLocation` + `CGEventSourceButtonState`, requiring zero
/// Accessibility/Input Monitoring permissions). Bypasses `performWindowDragWithEvent:`, which
/// silently fails when WebKit delivers `mousedown` asynchronously or when an Accessory/unfocused
/// borderless window loses `[NSApp currentEvent]`.
#[cfg(target_os = "macos")]
fn run_macos_native_drag(app: AppHandle, initial_cursor_pts: Option<(f64, f64)>) -> bool {
    let from_fallback = initial_cursor_pts.is_some();
    let left_initial = input_hook::macos_hook::is_left_mouse_down();
    let middle_initial = input_hook::macos_hook::is_middle_mouse_down();
    if !from_fallback && !left_initial && !middle_initial {
        // Short click already released before JS `start_pet_drag` reached Rust: do not tear down
        // handover stage, collapse bubble headroom, or clear Edge-Peek (matching Windows parity).
        return true;
    }
    if MACOS_NATIVE_DRAG_ACTIVE
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        // If JS `start_pet_drag` arrived right after the unfocused hit-test fallback already
        // claimed this drag, wait until the active drag finishes and return `true` so JS never
        // falls back to broken `getCurrentWindow().startDragging()`.
        if !from_fallback {
            while MACOS_NATIVE_DRAG_ACTIVE.load(Ordering::Acquire) {
                std::thread::sleep(Duration::from_millis(8));
            }
            return true;
        }
        return false;
    }

    MACOS_FALLBACK_FINALIZED.store(false, Ordering::Release);
    let left_down_now = input_hook::macos_hook::is_left_mouse_down();
    let middle_down_now = input_hook::macos_hook::is_middle_mouse_down();
    if !from_fallback && !left_down_now && !middle_down_now {
        MACOS_NATIVE_DRAG_ACTIVE.store(false, Ordering::Release);
        return true;
    }
    let drag_via_middle = !from_fallback && middle_down_now && !left_down_now;
    handover_stage::cancel(&app);
    bubble_headroom::collapse(&app);
    let (dragging_flag, paused_guard, peek_edge_state, peek_preview_state, fishing_active_state) = {
        let state = app.state::<AppState>();
        (
            state.dragging.clone(),
            state.paused_guard.clone(),
            state.peek_edge.clone(),
            state.peek_preview_edge.clone(),
            state.fishing_active.clone(),
        )
    };
    dragging_flag.store(true, Ordering::Release);
    let mut guard = MacosDragGuard {
        dragging: dragging_flag,
        app: None,
    };

    let Some((start_cx, start_cy)) =
        initial_cursor_pts.or_else(input_hook::macos_hook::cursor_pos_points)
    else {
        return false;
    };
    let Some(snap) = macos_window::drag_snapshot(&app) else {
        return false;
    };
    if snap.width <= 0.0 || snap.height <= 0.0 {
        return false;
    }

    if from_fallback {
        guard.app = Some(app.clone());
        let _ = app.emit("kuro-native-drag", true);
    }

    // Record whether this drag is pulling the pet OUT of an existing left/right peek edge,
    // and immediately clear `peek_edge` so we never immediately re-snap back onto that same edge.
    let pulled_from_edge: &'static str = peek_edge_state
        .lock()
        .map(|mut g| {
            let prev = match g.as_str() {
                "left" => "left",
                "right" => "right",
                _ => "none",
            };
            *g = "none".to_string();
            prev
        })
        .unwrap_or("none");
    if pulled_from_edge != "none" {
        let _ = app.emit("kuro-peek-edge", "none");
    }
    if let Ok(mut g) = peek_preview_state.lock() {
        *g = "none".to_string();
    }

    let screen_pairs: Vec<((f64, f64, f64, f64), (f64, f64, f64, f64))> = snap
        .screens
        .iter()
        .map(|s| (s.frame, s.visible_frame))
        .collect();
    let fallback_vis = (
        snap.min_x,
        snap.min_y,
        (snap.max_x - snap.min_x + snap.width).max(320.0),
        (snap.max_y - snap.min_y + snap.height).max(240.0),
    );

    let bounds = (snap.min_x, snap.max_x, snap.min_y, snap.max_y);
    let mut last_x = snap.origin_x;
    let mut last_y = snap.origin_y;
    let mut none_streak: u8 = 0;
    let mut candidate_edge: &'static str = "none";
    let mut candidate_since = Instant::now();
    let mut emitted_preview: &'static str = "none";
    let mut suppress_edge: &'static str = pulled_from_edge;

    while if drag_via_middle {
        input_hook::macos_hook::is_middle_mouse_down()
    } else {
        input_hook::macos_hook::is_left_mouse_down()
    } {
        if paused_guard.load(Ordering::Relaxed) {
            break;
        }
        if let Some((cur_x, cur_y)) = input_hook::macos_hook::cursor_pos_points() {
            none_streak = 0;
            let (nx, ny) = macos_drag_target_origin(
                (snap.origin_x, snap.origin_y),
                (start_cx, start_cy),
                (cur_x, cur_y),
                bounds,
            );
            if (nx - last_x).abs() >= 0.5 || (ny - last_y).abs() >= 0.5 {
                last_x = nx;
                last_y = ny;
                macos_window::set_window_origin(&app, nx, ny);
            }

            // Live corner-safe edge peek preview in AppKit logical points with 200ms dwell!
            let (ak_cx, ak_cy) = macos_quartz_to_appkit_point(cur_x, cur_y, snap.primary_height);
            let active_vis =
                macos_active_visible_frame(&screen_pairs, ak_cx, ak_cy).unwrap_or(fallback_vis);
            let detected_edge = if fishing_active_state.load(Ordering::Relaxed) {
                "none"
            } else {
                detect_corner_safe_peek_edge(
                    ak_cx.round() as i32,
                    ak_cy.round() as i32,
                    last_x.round() as i32,
                    last_y.round() as i32,
                    snap.width.round() as i32,
                    snap.height.round() as i32,
                    active_vis.0.round() as i32,
                    active_vis.1.round() as i32,
                    active_vis.2.round() as i32,
                    active_vis.3.round() as i32,
                )
            };
            if suppress_edge != "none" && detected_edge == "none" {
                suppress_edge = "none";
            }
            let raw_edge = if suppress_edge != "none" && detected_edge == suppress_edge {
                "none"
            } else {
                detected_edge
            };

            if raw_edge == "none" {
                candidate_edge = "none";
                if emitted_preview != "none" {
                    emitted_preview = "none";
                    if let Ok(mut g) = peek_preview_state.lock() {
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
                    if let Ok(mut g) = peek_preview_state.lock() {
                        *g = raw_edge.to_string();
                    }
                    let _ = app.emit("kuro-peek-preview", raw_edge);
                }
            }
        } else {
            none_streak = none_streak.saturating_add(1);
            if none_streak >= 10 {
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(8));
    }

    if from_fallback {
        let _ = finalize_peek_edge_for_app(&app);
        MACOS_FALLBACK_FINALIZED.store(true, Ordering::Release);
    }
    drop(guard);
    save_window_pos_inner(app);
    true
}

#[tauri::command]
async fn set_dragging(app: AppHandle, dragging: bool) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        if dragging {
            handover_stage::cancel(&app);
        }
        #[cfg(windows)]
        if !dragging && WIN_NATIVE_DRAG_ACTIVE.load(Ordering::Acquire) {
            return;
        }
        #[cfg(target_os = "macos")]
        if !dragging && MACOS_NATIVE_DRAG_ACTIVE.load(Ordering::Acquire) {
            return;
        }
        app.state::<AppState>()
            .dragging
            .store(dragging, Ordering::Release);
    })
    .await;
}

fn clear_peek_state(app: &AppHandle) {
    let state = app.state::<AppState>();
    if let Ok(mut guard) = state.peek_preview_edge.lock() {
        *guard = "none".to_string();
    }
    if let Ok(mut guard) = state.peek_edge.lock() {
        *guard = "none".to_string();
    }
    let _ = app.emit("kuro-peek-preview", "none");
    let _ = app.emit("kuro-peek-edge", "none");
}

#[tauri::command]
async fn set_peek_edge(app: AppHandle, edge: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        handover_stage::cancel(&app);
        let clean = match edge.as_str() {
            "left" | "right" => edge,
            _ => "none".to_string(),
        };
        let state = app.state::<AppState>();
        if let Ok(mut guard) = state.peek_preview_edge.lock() {
            *guard = "none".to_string();
        }
        if let Ok(mut guard) = state.peek_edge.lock() {
            *guard = clean.clone();
        }
        let _ = app.emit("kuro-peek-preview", "none");
        let _ = app.emit("kuro-peek-edge", clean);
    })
    .await;
}

/// Corner-safe screen-edge peek intent detector (left/right vertical edges only):
/// - Parking the cat neatly in any of the 4 monitor corners (120px/pt corner safe zone) or along
///   the top/bottom edges NEVER triggers peek.
/// - Entering peek along the middle vertical band requires deliberately pushing the cat deep past
///   the LEFT or RIGHT edge (>=24%) OR pinning the cursor itself flush against that outer side edge
///   (<=8px/pt) with a mild push (>=8%).
/// - Axis-symmetric in Y, so it works identically in Windows/Linux Y-down physical pixels and
///   macOS AppKit Y-up logical points when all arguments share the same coordinate space.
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

    // 120px/pt Corner Safe Zone: any of the four monitor corners is reserved for normal parking
    // and never triggers side-edge peek.
    let corner_guard = 120;
    let near_left = cursor_x - wx < corner_guard;
    let near_right = wr - cursor_x < corner_guard;
    let near_top = cursor_y - wy < corner_guard;
    let near_bottom = wb - cursor_y < corner_guard;
    let in_corner_zone = (near_left || near_right) && (near_top || near_bottom);

    if in_corner_zone {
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

/// Linux post-drag Edge-Peek detector supporting both unclamped WMs (off-edge push >=24%)
/// and clamping X11/Wayland WMs (GNOME Mutter / KDE KWin / XFCE that clamp `win_x == wx` or
/// `win_x + win_w == wr`): outside the 120px top/bottom corner safe zones, pinning the cursor
/// flush against the left/right work-area edge (<=12px) with the window resting on that edge
/// (<=8px) cleanly enters Edge-Peek.
#[cfg(any(target_os = "linux", test))]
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

/// Shared post-drag Edge-Peek finalizer:
/// - On Windows & macOS, honors the exact live WYSIWYG preview state shown right before mouse-up
///   and snaps flush to the active monitor's work-area edge (physical px on Windows; AppKit logical
///   points via `macos_window::set_window_origin` on macOS — zero Retina 2x mixup).
/// - On Linux, evaluates `detect_linux_edge_peek_after_drag` with live cursor coordinates to handle
///   both unclamped and clamping X11/Wayland WMs cleanly.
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
        if let Ok(mut guard) = state.peek_edge.lock() {
            *guard = "none".to_string();
        }
        let _ = app.emit("kuro-peek-edge", "none");
        return "none".to_string();
    }

    #[cfg(target_os = "macos")]
    let detected = {
        let detected = previewed;
        if detected == "left" || detected == "right" {
            if let Some(snap) = macos_window::drag_snapshot(app) {
                let screen_pairs: Vec<((f64, f64, f64, f64), (f64, f64, f64, f64))> = snap
                    .screens
                    .iter()
                    .map(|s| (s.frame, s.visible_frame))
                    .collect();
                let win_cx = snap.origin_x + snap.width * 0.5;
                let win_cy = snap.origin_y + snap.height * 0.5;
                if let Some(vis) = macos_active_visible_frame(&screen_pairs, win_cx, win_cy) {
                    if let Some((sx, sy)) = macos_peek_snap_origin(
                        &detected,
                        snap.origin_y,
                        snap.width,
                        snap.height,
                        vis,
                    ) {
                        macos_window::set_window_origin(app, sx, sy);
                    }
                }
            }
        }
        detected
    };

    #[cfg(not(target_os = "macos"))]
    let detected = {
        #[cfg_attr(windows, allow(unused_mut))]
        let mut detected = previewed;
        if let Some(win) = app.get_webview_window("main") {
            #[cfg(windows)]
            let pet_rect = if win_needs_win7_ulw() {
                win7_layered::get_rect()
            } else {
                match (win.outer_position().ok(), win.outer_size().ok()) {
                    (Some(p), Some(s)) => Some((p.x, p.y, s.width as i32, s.height as i32)),
                    _ => None,
                }
            };
            #[cfg(target_os = "linux")]
            let pet_rect = linux_window_client_rect(&win)
                .map(|(x, y, w, h)| (x, y, w as i32, h as i32));
            #[cfg(all(not(windows), not(target_os = "linux")))]
            let pet_rect = match (win.outer_position().ok(), win.outer_size().ok()) {
                (Some(p), Some(s)) => Some((p.x, p.y, s.width as i32, s.height as i32)),
                _ => None,
            };

            if let Some((raw_x, raw_y, raw_w, raw_h)) = pet_rect {
                let ins = bubble_headroom::insets_phys(app);
                let (pos_x, pos_y, win_w, win_h) = (
                    raw_x + ins.left,
                    raw_y + ins.top,
                    (raw_w - ins.left - ins.right).max(1),
                    (raw_h - ins.top).max(1),
                );
                let cx = pos_x + win_w / 2;
                let cy = pos_y + win_h / 2;
                let sf = win.scale_factor().unwrap_or(1.0);
                let (probe_x, probe_y) = get_cursor_pos(sf).unwrap_or((cx, cy));
                let monitors = win.available_monitors().ok().unwrap_or_default();
                let find_mon = |px: i32, py: i32| {
                    monitors
                        .iter()
                        .find(|m| {
                            let mp = m.position();
                            let ms = m.size();
                            px >= mp.x
                                && px < mp.x + ms.width as i32
                                && py >= mp.y
                                && py < mp.y + ms.height as i32
                        })
                        .cloned()
                };
                let monitor = find_mon(probe_x, probe_y)
                    .or_else(|| find_mon(cx, cy))
                    .or_else(|| win.current_monitor().ok().flatten())
                    .or_else(|| win.primary_monitor().ok().flatten());

                if let Some(mon) = monitor {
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

                    // Linux / non-native-drag platforms evaluate post-drag edge peek here
                    // (skip fallback if `wait_linux_drag_end` already drove WYSIWYG live preview on X11)
                    #[cfg(target_os = "linux")]
                    let linux_preview_ran = LINUX_LIVE_PREVIEW_RAN.swap(false, Ordering::AcqRel);
                    #[cfg(target_os = "linux")]
                    if detected == "none" && !linux_preview_ran {
                        let (cur_x, cur_y) =
                            input_hook::linux_hook::cursor_pos().unwrap_or((cx, cy));
                        detected = detect_linux_edge_peek_after_drag(
                            cur_x, cur_y, pos_x, pos_y, win_w, win_h, wx, wy, ww, wh,
                        )
                        .to_string();
                    }
                    #[cfg(all(not(windows), not(target_os = "linux")))]
                    if detected == "none" {
                        detected = detect_corner_safe_peek_edge(
                            cx, cy, pos_x, pos_y, win_w, win_h, wx, wy, ww, wh,
                        )
                        .to_string();
                    }

                    let snap_pos = compute_edge_peek_snap_pos(
                        detected.as_str(),
                        pos_y,
                        win_w,
                        win_h,
                        wx,
                        wy,
                        ww,
                        wh,
                    );

                    if let Some((sx_pet, sy_pet)) = snap_pos {
                        let sx = sx_pet - ins.left;
                        let sy = sy_pet - ins.top;
                        #[cfg(windows)]
                        if win_needs_win7_ulw() {
                            win7_layered::set_position(sx, sy);
                            if win7_layered::is_overlay_active() {
                                let _ = win.set_position(PhysicalPosition::new(sx, sy));
                            }
                        } else {
                            let _ = win.set_position(PhysicalPosition::new(sx, sy));
                        }
                        #[cfg(not(windows))]
                        {
                            let _ = win.set_position(PhysicalPosition::new(sx, sy));
                        }
                    }
                }
            }
        }
        detected
    };

    if let Ok(mut guard) = state.peek_edge.lock() {
        *guard = detected.clone();
    }
    let _ = app.emit("kuro-peek-edge", detected.clone());
    detected
}

#[tauri::command]
async fn sync_peek_edge_after_drag(app: AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        if WIN_FALLBACK_FINALIZED.swap(false, Ordering::AcqRel) {
            return app
                .state::<AppState>()
                .peek_edge
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "none".to_string());
        }
        #[cfg(target_os = "macos")]
        if MACOS_FALLBACK_FINALIZED.swap(false, Ordering::AcqRel) {
            return app
                .state::<AppState>()
                .peek_edge
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "none".to_string());
        }
        finalize_peek_edge_for_app(&app)
    })
    .await
    .map_err(|e| e.to_string())
}

/// Native 120Hz unclamped pointer drag on Windows and macOS:
/// - Windows: bypasses `WM_NCLBUTTONDOWN(HTCAPTION)` so Aero Snap never fights the user and
///   transparent headspace above the cat's ears can slide cleanly above `y = 0`. Honors
///   `SM_SWAPBUTTON` + `WH_MOUSE_LL`, and returns `false` if native button polling cannot engage
///   so the frontend falls back to `startDragging()`.
/// - macOS: bypasses `performWindowDragWithEvent:` (broken under Accessory + unfocused borderless
///   windows / async WebKit IPC on modern macOS, #59) via CoreGraphics + `NSWindow::setFrameOrigin:`.
/// Returns `true` when handled natively; `false` on other platforms so the frontend falls back
/// to Tauri's `startDragging()`.
#[cfg(any(target_os = "linux", test))]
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

#[cfg(target_os = "linux")]
struct LinuxDragFlagGuard(Arc<AtomicBool>);

#[cfg(target_os = "linux")]
impl Drop for LinuxDragFlagGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

#[cfg(target_os = "linux")]
fn run_linux_x11_native_drag(app: AppHandle) -> bool {
    let Some(mut initial_ptr) = input_hook::linux_hook::query_pointer_buttons() else {
        LINUX_LIVE_PREVIEW_RAN.store(false, Ordering::Release);
        return false;
    };
    if !initial_ptr.2 && !initial_ptr.3 {
        for _ in 0..2 {
            std::thread::sleep(Duration::from_millis(8));
            if let Some(p) = input_hook::linux_hook::query_pointer_buttons() {
                initial_ptr = p;
                if p.2 || p.3 {
                    break;
                }
            } else {
                break;
            }
        }
        if !initial_ptr.2 && !initial_ptr.3 {
            return true;
        }
    }
    let drag_via_middle = initial_ptr.3 && !initial_ptr.2;

    let Some(win) = app.get_webview_window("main") else {
        return true;
    };
    let Some((start_x, start_y, raw_w, raw_h)) = linux_window_client_rect(&win) else {
        return false;
    };

    let state = app.state::<AppState>();
    let paused_guard = state.paused_guard.clone();
    let fishing_active_state = state.fishing_active.clone();
    state.dragging.store(true, Ordering::Release);
    let _drag_guard = LinuxDragFlagGuard(state.dragging.clone());

    let pulled_from_edge: String = state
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
    let peek_preview_state = state.peek_preview_edge.clone();
    if let Ok(mut g) = peek_preview_state.lock() {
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
        bubble_headroom::insets_phys(&app),
        f64::from(win_w),
        f64::from(win_h),
    );
    let pet_w = (win_w - ins.left - ins.right).max(1);
    let pet_h = (win_h - ins.top).max(1);

    let (start_cx, start_cy, _, _) = initial_ptr;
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
        if paused_guard.load(Ordering::Relaxed) {
            break;
        }
        let Some((cur_x, cur_y, left_down, middle_down)) =
            input_hook::linux_hook::query_pointer_buttons()
        else {
            break;
        };
        let btn_down = if drag_via_middle {
            middle_down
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
            let detected_edge = if fishing_active_state.load(Ordering::Relaxed) {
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
                    if let Ok(mut g) = peek_preview_state.lock() {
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
                    if let Ok(mut g) = peek_preview_state.lock() {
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

#[tauri::command]
async fn start_pet_drag(app: AppHandle) -> bool {
    handover_stage::cancel(&app);
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || run_windows_native_drag(app, None))
            .await
            .unwrap_or(false)
    }
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || run_macos_native_drag(app, None))
            .await
            .unwrap_or(false)
    }
    #[cfg(target_os = "linux")]
    {
        tauri::async_runtime::spawn_blocking(move || run_linux_x11_native_drag(app))
            .await
            .unwrap_or(false)
    }
    #[cfg(all(not(windows), not(target_os = "macos"), not(target_os = "linux")))]
    {
        let _ = app;
        false
    }
}

#[cfg(target_os = "linux")]
static LINUX_LIVE_PREVIEW_RAN: AtomicBool = AtomicBool::new(false);

/// On Linux, `gtk::Window::begin_move_drag` (`startDragging()`) returns immediately (~1ms)
/// before the user actually releases the mouse button. This command blocks until X11 `Button1Mask`
/// is released while running the same `pulled_from_edge` suppression + 200ms dwell live
/// `kuro-peek-preview` loop used on Windows and macOS. Returns `false` on pure Wayland without X11
/// so the frontend can fall back to awaiting `mouseUp`.
#[tauri::command]
async fn wait_linux_drag_end(app: AppHandle) -> bool {
    #[cfg(target_os = "linux")]
    {
        let state = app.state::<AppState>();
        let pulled_from_edge: String = state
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
        let peek_preview_state = state.peek_preview_edge.clone();
        let fishing_active_state = state.fishing_active.clone();
        if let Ok(mut g) = peek_preview_state.lock() {
            *g = "none".to_string();
        }
        let Some(initial_btn_ptr) = input_hook::linux_hook::query_pointer_buttons() else {
            LINUX_LIVE_PREVIEW_RAN.store(false, Ordering::Release);
            return false;
        };
        let drag_via_middle = initial_btn_ptr.3 && !initial_btn_ptr.2;
        LINUX_LIVE_PREVIEW_RAN.store(true, Ordering::Release);

        let drag_app = app.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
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
            let start_cursor = Some((initial_btn_ptr.0, initial_btn_ptr.1));
            let start_pos = drag_app
                .get_webview_window("main")
                .and_then(|w| linux_window_client_rect(&w))
                .map(|(x, y, _, _)| (x, y));
            let mut wm_moving = false;
            let mut manual_drag = false;
            let mut last_manual_pos: Option<(i32, i32)> = None;

            while started.elapsed() < Duration::from_secs(60) {
                let Some((cur_x, cur_y, left_down, middle_down)) =
                    input_hook::linux_hook::query_pointer_buttons()
                else {
                    break;
                };
                let btn_down = if drag_via_middle {
                    middle_down
                } else {
                    left_down
                };
                if !btn_down {
                    break;
                }
                if let Some(win) = drag_app.get_webview_window("main") {
                    if let Some((pos_x, pos_y, raw_w, raw_h)) = linux_window_client_rect(&win) {
                        let win_w = raw_w as i32;
                        let win_h = raw_h as i32;
                        let mut eff_x = pos_x;
                        let mut eff_y = pos_y;

                        // Auto-fallback when the window manager ignores `_NET_WM_MOVERESIZE`
                        // (`gtk_window_begin_move_drag`), e.g. WSLg Weston RDP-RAIL or minimal/tiling WMs:
                        // if the WM moves the window natively, stay completely hands-off; otherwise
                        // smoothly drive `set_position()` from the initial client origin + cursor delta.
                        if let (Some((scx, scy)), Some((spx, spy))) = (start_cursor, start_pos) {
                            if !manual_drag
                                && ((pos_x - spx).abs() >= 2 || (pos_y - spy).abs() >= 2)
                            {
                                wm_moving = true;
                            }
                            if !wm_moving && !manual_drag {
                                let moved = ((cur_x - scx) as f64).hypot((cur_y - scy) as f64);
                                if moved >= 4.0 && started.elapsed() >= Duration::from_millis(45) {
                                    manual_drag = true;
                                }
                            }
                            if manual_drag {
                                let raw_tx = spx + (cur_x - scx);
                                let raw_ty = spy + (cur_y - scy);
                                let (tx, ty) = if let Ok(mons) = win.available_monitors() {
                                    if !mons.is_empty() {
                                        let mut min_x = i32::MAX;
                                        let mut min_y = i32::MAX;
                                        let mut max_x = i32::MIN;
                                        let mut max_y = i32::MIN;
                                        for m in &mons {
                                            let mp = m.position();
                                            let ms = m.size();
                                            min_x = min_x.min(mp.x);
                                            min_y = min_y.min(mp.y);
                                            max_x = max_x.max(mp.x + ms.width as i32);
                                            max_y = max_y.max(mp.y + ms.height as i32);
                                        }
                                        let pad_x = (win_w as f64 * 0.35).round() as i32;
                                        let top_pad = (win_h as f64 * 0.20).round() as i32;
                                        let clamp_max_x = (max_x - win_w + pad_x).max(min_x - pad_x);
                                        let clamp_max_y =
                                            (max_y - (win_h as f64 * 0.55).round() as i32)
                                                .max(min_y - top_pad);
                                        (
                                            raw_tx.clamp(min_x - pad_x, clamp_max_x),
                                            raw_ty.clamp(min_y - top_pad, clamp_max_y),
                                        )
                                    } else {
                                        (raw_tx, raw_ty)
                                    }
                                } else {
                                    (raw_tx, raw_ty)
                                };
                                eff_x = tx;
                                eff_y = ty;
                                if last_manual_pos != Some((tx, ty)) {
                                    last_manual_pos = Some((tx, ty));
                                    let _ = win.set_position(PhysicalPosition::new(tx, ty));
                                }
                            }
                        }

                        let monitor = win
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
                        if let Some(mon) = monitor {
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
                            let detected_edge = if fishing_active_state.load(Ordering::Relaxed) {
                                "none"
                            } else {
                                detect_linux_edge_peek_after_drag(
                                    cur_x, cur_y, eff_x, eff_y, win_w, win_h, wx, wy, ww, wh,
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
                                    if let Ok(mut g) = peek_preview_state.lock() {
                                        *g = "none".to_string();
                                    }
                                    let _ = drag_app.emit("kuro-peek-preview", "none");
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
                                    if let Ok(mut g) = peek_preview_state.lock() {
                                        *g = raw_edge.to_string();
                                    }
                                    let _ = drag_app.emit("kuro-peek-preview", raw_edge);
                                }
                            }
                        }
                    }
                }
                std::thread::sleep(Duration::from_millis(if manual_drag { 8 } else { 16 }));
            }
        })
        .await;
        true
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = app;
        true
    }
}

#[tauri::command]
fn set_update_banner_open(state: State<'_, AppState>, open: bool) {
    state.update_banner_open.store(open, Ordering::Relaxed);
}

#[tauri::command]
fn get_app_version() -> String {
    updater::CURRENT_VERSION.to_string()
}

#[tauri::command]
fn get_cached_update_info() -> Option<updater::UpdateInfo> {
    updater::get_cached_update_info()
}

#[tauri::command]
async fn check_for_update() -> Result<updater::UpdateInfo, String> {
    tauri::async_runtime::spawn_blocking(updater::check_latest_update)
        .await
        .map_err(|e| format!("检查更新任务异常: {}", e))?
}

#[tauri::command]
async fn install_update(app: AppHandle, info: updater::UpdateInfo) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || updater::perform_update_install(&app, info))
        .await
        .map_err(|e| format!("安装更新任务异常: {}", e))?
}

#[tauri::command]
fn open_release_page(url: String) {
    updater::open_url_in_browser(&url);
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AdminStatus {
    supported: bool,
    elevated: bool,
    mac_input_diag: bool,
    linux_wayland_input_hint: bool,
}

#[tauri::command]
fn get_admin_status() -> AdminStatus {
    #[cfg(windows)]
    {
        AdminStatus {
            supported: true,
            elevated: win_is_elevated(),
            mac_input_diag: false,
            linux_wayland_input_hint: false,
        }
    }
    #[cfg(target_os = "macos")]
    {
        AdminStatus {
            supported: false,
            elevated: false,
            mac_input_diag: true,
            linux_wayland_input_hint: false,
        }
    }
    #[cfg(target_os = "linux")]
    {
        AdminStatus {
            supported: false,
            elevated: false,
            mac_input_diag: false,
            linux_wayland_input_hint: input_hook::linux_hook::is_wayland_input_group_needed(),
        }
    }
    #[cfg(all(not(windows), not(target_os = "macos"), not(target_os = "linux")))]
    {
        AdminStatus {
            supported: false,
            elevated: false,
            mac_input_diag: false,
            linux_wayland_input_hint: false,
        }
    }
}

#[tauri::command]
fn diagnose_macos_input() {
    #[cfg(target_os = "macos")]
    {
        std::thread::spawn(|| {
            input_hook::macos_hook::show_macos_diagnostics_dialog();
        });
    }
}

#[tauri::command]
async fn restart_as_admin(app: AppHandle) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        if !win_is_elevated() {
            win_restart_as_admin(app);
        }
        #[cfg(not(windows))]
        let _ = app;
    })
    .await;
}

/// Detects OS off-screen sentinel coordinates such as Windows minimized (`-32000, -32000`)
/// or Win7 ULW parked (`-16000, -16000`) so they are never persisted or restored at startup (#214).
pub(crate) fn is_sentinel_offscreen_pos(x: i32, y: i32) -> bool {
    x <= -10_000 || y <= -10_000 || x >= 30_000 || y >= 30_000
}

/// Checks whether a saved pet window rect `[x, x+w] x [y, y+h]` has enough visible overlap
/// with at least one connected monitor `(mx, my, mw, mh)` to be seen and grabbed by the user (#214).
/// Preserves legitimate Edge-Peek positions (~35% peeking on-screen) while catching windows left
/// on unplugged external monitors or corrupted coordinates.
pub(crate) fn is_window_visible_on_monitors(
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

#[cfg(windows)]
fn save_window_pos_inner(app: AppHandle) {
    if win_needs_win7_ulw() {
        if let Some((x, y, _, _)) = win7_layered::get_rect() {
            if !is_sentinel_offscreen_pos(x, y) {
                windows_display::remember_dragged_position(&app, PhysicalPosition::new(x, y));
            }
        }
    } else if let Some(position) = app
        .get_webview_window("main")
        .and_then(|win| win.outer_position().ok())
    {
        let ins = bubble_headroom::insets_phys(&app);
        let nx = position.x + ins.left;
        let ny = position.y + ins.top;
        if !is_sentinel_offscreen_pos(nx, ny) {
            windows_display::remember_dragged_position(&app, PhysicalPosition::new(nx, ny));
        }
    }
}

#[cfg(target_os = "macos")]
fn save_window_pos_inner(app: AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(win) = handle.get_webview_window("main") else {
            return;
        };
        let Ok(position) = win.outer_position() else {
            return;
        };
        let ins = bubble_headroom::insets_phys(&handle);
        let state = handle.state::<AppState>();
        let unpinned = {
            let mut settings = state.settings.lock().unwrap();
            let unpinned = settings
                .display_id
                .as_deref()
                .is_some_and(|id| !macos_window::is_at_display_corner(&win, id));
            if unpinned {
                settings.display_id = None;
            }
            settings.x = Some(position.x + ins.left);
            settings.y = Some(position.y + ins.top);
            if let Some((mx, my)) = macos_window::current_logical_origin(&win) {
                settings.mac_origin_x = Some(mx);
                settings.mac_origin_y = Some(my);
            }
            save_settings(&settings);
            unpinned.then(|| settings.clone())
        };
        if let Some(settings) = unpinned {
            let _ = macos_window::refresh_menu(&handle);
            let _ = handle.emit("kuro-settings", settings);
        }
    });
}

#[cfg(all(not(windows), not(target_os = "macos")))]
fn save_window_pos_inner(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        #[cfg(target_os = "linux")]
        let pos_opt = linux_window_client_rect(&win).map(|(x, y, _, _)| (x, y));
        #[cfg(not(target_os = "linux"))]
        let pos_opt = win.outer_position().ok().map(|p| (p.x, p.y));
        if let Some((x, y)) = pos_opt {
            let ins = bubble_headroom::insets_phys(&app);
            let nx = x + ins.left;
            let ny = y + ins.top;
            if !is_sentinel_offscreen_pos(nx, ny) {
                let state = app.state::<AppState>();
                let mut s = state.settings.lock().unwrap();
                s.x = Some(nx);
                s.y = Some(ny);
                save_settings(&s);
            }
        }
    }
}

#[tauri::command]
async fn save_window_pos(app: AppHandle) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        save_window_pos_inner(app);
    })
    .await;
}

#[tauri::command]
async fn reset_position(app: AppHandle) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        reset_window_position(&app);
    })
    .await;
}

#[tauri::command]
async fn create_desktop_shortcut() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(config::create_desktop_shortcut)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_pause_hotkey_status() -> String {
    input_hook::pause_hotkey_status().to_string()
}

#[tauri::command]
async fn quit_app(app: AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        shutdown_pet_windows();
        if let Some(w) = handle.get_webview_window("live") {
            let _ = w.destroy();
        }
        handle.exit(0);
    });
}

pub fn apply_breed_and_save(app: &AppHandle, breed: &str) {
    handover_stage::cancel(app);
    let clean = sanitize_cat_id(breed);
    let normalized = if cat_exists(&clean) {
        clean
    } else {
        "black".to_string()
    };
    let state = app.state::<AppState>();
    let updated = {
        let mut s = state.settings.lock().unwrap();
        s.cat_breed = normalized;
        save_settings(&s);
        s.clone()
    };
    let _ = app.emit("kuro-settings", updated);
}

pub fn reload_and_emit_all(app: &AppHandle) {
    let cats = all_cats();
    let state = app.state::<AppState>();

    let (
        disk_settings,
        size_changed,
        top_changed,
        display_changed,
        hide_pet_changed,
        live_needs_sync,
        lang_changed,
    ) = {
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
        let lc = s.language != disk_settings.language;
        #[cfg(target_os = "macos")]
        let display_changed = s.display_id != disk_settings.display_id;
        #[cfg(windows)]
        let display_changed = s.windows_display_id != disk_settings.windows_display_id;
        #[cfg(all(not(windows), not(target_os = "macos")))]
        let display_changed = false;
        *s = disk_settings.clone();
        (disk_settings, sc, tc, display_changed, hpc, lns, lc)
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
    tray::sync_checkmarks(&disk_settings);
    if lang_changed {
        tray::refresh_tray_language(app);
    } else {
        tray::refresh_tray_menu(app);
    }

    if top_changed {
        set_pet_always_on_top(app, disk_settings.always_on_top);
    }
    #[cfg(windows)]
    if win_needs_win7_ulw() {
        win7_layered::set_opacity(disk_settings.opacity);
    }
    #[cfg(target_os = "macos")]
    if display_changed {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            macos_window::restore_pinned_position(&handle);
            let _ = macos_window::refresh_menu(&handle);
        });
    }
    #[cfg(windows)]
    if display_changed {
        windows_display::refresh_placement(app);
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let _ = display_changed;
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
}

fn file_mtime(path: &std::path::Path) -> Option<SystemTime> {
    std::fs::metadata(path).ok().and_then(|m| m.modified().ok())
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
    std::thread::spawn(move || {
        let c_path = cats_path();
        let s_path = config_path();
        #[cfg(unix)]
        let wake_path = config::app_data_dir().join("kurocat.wake");
        #[cfg(unix)]
        let mut last_wake_m = file_mtime(&wake_path);
        let mut last_cats_m = file_mtime(&c_path);
        let mut last_settings_m = file_mtime(&s_path);

        loop {
            std::thread::sleep(Duration::from_millis(400));
            #[cfg(unix)]
            {
                let cur_w = file_mtime(&wake_path);
                if cur_w.is_some() && cur_w != last_wake_m {
                    last_wake_m = cur_w;
                    let _ = std::fs::remove_file(&wake_path);
                    let handle = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        wake_and_recover_pet_window(&handle);
                    });
                }
            }
            let cur_c = file_mtime(&c_path);
            let cur_s = file_mtime(&s_path);
            if cur_c != last_cats_m || cur_s != last_settings_m {
                last_cats_m = cur_c;
                last_settings_m = cur_s;
                reload_and_emit_all(&app);
            }
        }
    });
}

pub fn apply_scale_and_save(app: &AppHandle, scale: f64) {
    let clamped = scale.clamp(0.20, 1.50);
    let state = app.state::<AppState>();
    let layout = { state.settings.lock().unwrap().keyboard_layout.clone() };
    let new_pos = app
        .get_webview_window("main")
        .and_then(|win| resize_window_anchored_bottom_right(&win, &layout, clamped));
    let updated = {
        let mut s = state.settings.lock().unwrap();
        s.scale = clamped;
        if let Some((nx, ny)) = new_pos {
            s.x = Some(nx);
            s.y = Some(ny);
        }
        save_settings(&s);
        s.clone()
    };
    let _ = app.emit("kuro-settings", updated);
}

pub fn apply_keyboard_layout_and_save(app: &AppHandle, layout: &str) {
    let normalized = normalize_keyboard_layout(layout);
    let state = app.state::<AppState>();
    let cur_scale = { state.settings.lock().unwrap().scale };
    let new_pos = app
        .get_webview_window("main")
        .and_then(|win| resize_window_anchored_bottom_right(&win, &normalized, cur_scale));
    let updated = {
        let mut s = state.settings.lock().unwrap();
        s.keyboard_layout = normalized;
        if let Some((nx, ny)) = new_pos {
            s.x = Some(nx);
            s.y = Some(ny);
        }
        save_settings(&s);
        s.clone()
    };
    if updated.live_capture_enabled {
        sync_live_capture_window(app, true, &updated.keyboard_layout);
    }
    let _ = app.emit("kuro-settings", updated);
}

pub fn apply_keyboard_orientation_and_save(app: &AppHandle, orientation: &str) {
    handover_stage::cancel(app);
    let normalized = normalize_keyboard_orientation(orientation);
    let state = app.state::<AppState>();
    let updated = {
        let mut s = state.settings.lock().unwrap();
        s.keyboard_orientation = normalized;
        save_settings(&s);
        s.clone()
    };
    let _ = app.emit("kuro-settings", updated);
}

pub fn apply_tail_key_mode_and_save(app: &AppHandle, mode: &str) {
    handover_stage::cancel(app);
    let normalized = normalize_tail_key_mode(mode);
    let state = app.state::<AppState>();
    let updated = {
        let mut s = state.settings.lock().unwrap();
        s.tail_key_mode = normalized;
        save_settings(&s);
        s.clone()
    };
    let _ = app.emit("kuro-settings", updated);
}

#[cfg(target_os = "macos")]
pub fn reset_window_position(app: &AppHandle) {
    handover_stage::cancel(app);
    bubble_headroom::collapse_for_resize(app);
    clear_peek_state(app);
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(win) = handle.get_webview_window("main") else {
            return;
        };
        let state = handle.state::<AppState>();
        let mut settings = state.settings.lock().unwrap();
        if macos_window::place(&win, settings.display_id.as_deref()) {
            let _ = macos_window::ensure_on_screen(&win, true);
            if let Ok(position) = win.outer_position() {
                settings.x = Some(position.x);
                settings.y = Some(position.y);
            }
            if let Some((mx, my)) = macos_window::current_logical_origin(&win) {
                settings.mac_origin_x = Some(mx);
                settings.mac_origin_y = Some(my);
            }
            save_settings(&settings);
        }
    });
}

#[cfg(not(target_os = "macos"))]
pub fn reset_window_position(app: &AppHandle) {
    handover_stage::cancel(app);
    bubble_headroom::collapse_for_resize(app);
    clear_peek_state(app);
    if let Some(win) = app.get_webview_window("main") {
        #[cfg(windows)]
        if windows_display::reset_position(app, &win) {
            return;
        }
        let size = win.outer_size().unwrap_or(tauri::PhysicalSize::new(420, 440));
        let sf = win.scale_factor().unwrap_or(1.0);
        #[cfg(windows)]
        let (w_px, h_px) = if win_needs_win7_ulw() {
            win7_layered::get_rect()
                .map(|(_, _, w, h)| (w, h))
                .unwrap_or((size.width as i32, size.height as i32))
        } else {
            (size.width as i32, size.height as i32)
        };
        #[cfg(not(windows))]
        let (w_px, h_px) = (size.width as i32, size.height as i32);

        let (target_x, target_y) = default_bottom_right_position(w_px, h_px, sf);
        #[cfg(windows)]
        if win_needs_win7_ulw() {
            win7_layered::set_position(target_x, target_y);
            if win7_layered::is_overlay_active() {
                let _ = win.set_position(PhysicalPosition::new(target_x, target_y));
            }
        } else {
            let _ = win.set_position(PhysicalPosition::new(target_x, target_y));
        }
        #[cfg(not(windows))]
        {
            let _ = win.set_position(PhysicalPosition::new(target_x, target_y));
        }

        let state = app.state::<AppState>();
        let mut s = state.settings.lock().unwrap();
        s.x = Some(target_x);
        s.y = Some(target_y);
        save_settings(&s);
        bubble_headroom::notify_resize_settled(app);
    }
}

#[cfg(windows)]
fn default_bottom_right_position(win_w: i32, win_h: i32, _scale_factor: f64) -> (i32, i32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};
    unsafe {
        let sw = GetSystemMetrics(SM_CXSCREEN);
        let sh = GetSystemMetrics(SM_CYSCREEN);
        ((sw - win_w - 28).max(20), (sh - win_h - 68).max(20))
    }
}

#[cfg(target_os = "linux")]
fn default_bottom_right_position(win_w: i32, win_h: i32, _scale_factor: f64) -> (i32, i32) {
    let (sw, sh) = input_hook::linux_hook::primary_screen_size();
    ((sw - win_w - 28).max(20), (sh - win_h - 68).max(20))
}

#[cfg(all(not(windows), not(target_os = "macos"), not(target_os = "linux")))]
fn default_bottom_right_position(_win_w: i32, _win_h: i32, _scale_factor: f64) -> (i32, i32) {
    (900, 500)
}

#[cfg(windows)]
fn get_cursor_pos(_scale_factor: f64) -> Option<(i32, i32)> {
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

#[cfg(target_os = "macos")]
fn get_cursor_pos(scale_factor: f64) -> Option<(i32, i32)> {
    input_hook::macos_hook::cursor_pos_points().map(|(x, y)| {
        (
            (x * scale_factor).round() as i32,
            (y * scale_factor).round() as i32,
        )
    })
}

#[cfg(target_os = "linux")]
fn get_cursor_pos(_scale_factor: f64) -> Option<(i32, i32)> {
    input_hook::linux_hook::cursor_pos()
}

#[cfg(all(not(windows), not(target_os = "macos"), not(target_os = "linux")))]
fn get_cursor_pos(_scale_factor: f64) -> Option<(i32, i32)> {
    None
}

#[cfg(windows)]
#[inline]
pub(crate) unsafe fn win_get_window_long_ptr_w(
    hwnd: windows_sys::Win32::Foundation::HWND,
    index: windows_sys::Win32::UI::WindowsAndMessaging::WINDOW_LONG_PTR_INDEX,
) -> isize {
    #[cfg(target_pointer_width = "64")]
    {
        windows_sys::Win32::UI::WindowsAndMessaging::GetWindowLongPtrW(hwnd, index)
    }
    #[cfg(target_pointer_width = "32")]
    {
        windows_sys::Win32::UI::WindowsAndMessaging::GetWindowLongW(hwnd, index) as isize
    }
}

#[cfg(windows)]
#[inline]
pub(crate) unsafe fn win_set_window_long_ptr_w(
    hwnd: windows_sys::Win32::Foundation::HWND,
    index: windows_sys::Win32::UI::WindowsAndMessaging::WINDOW_LONG_PTR_INDEX,
    new_long: isize,
) -> isize {
    #[cfg(target_pointer_width = "64")]
    {
        windows_sys::Win32::UI::WindowsAndMessaging::SetWindowLongPtrW(hwnd, index, new_long)
    }
    #[cfg(target_pointer_width = "32")]
    {
        windows_sys::Win32::UI::WindowsAndMessaging::SetWindowLongW(hwnd, index, new_long as i32)
            as isize
    }
}

#[cfg(windows)]
fn win_is_click_through_hwnd(hwnd: windows_sys::Win32::Foundation::HWND) -> Option<bool> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GWL_EXSTYLE, WS_EX_TRANSPARENT};
    if hwnd.is_null() {
        return None;
    }
    let ex = unsafe { win_get_window_long_ptr_w(hwnd, GWL_EXSTYLE) };
    Some((ex & (WS_EX_TRANSPARENT as isize)) != 0)
}

/// Fast per-monitor DPI query directly from user32 (`GetDpiForWindow`, Win10 1607+) without
/// marshaling onto Tauri's main UI thread. Returns `None` on Win7/8/8.1 so callers fall back
/// cleanly to a cached `win.scale_factor()`.
#[cfg(windows)]
fn win_window_scale_factor_fast(hwnd: windows_sys::Win32::Foundation::HWND) -> Option<f64> {
    use std::sync::OnceLock;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};

    if hwnd.is_null() {
        return None;
    }

    type GetDpiForWindowFn = unsafe extern "system" fn(HWND) -> u32;
    static GET_DPI_FOR_WINDOW: OnceLock<Option<GetDpiForWindowFn>> = OnceLock::new();
    let f = *GET_DPI_FOR_WINDOW.get_or_init(|| unsafe {
        let user32: [u16; 11] = [
            b'u' as u16,
            b's' as u16,
            b'e' as u16,
            b'r' as u16,
            b'3' as u16,
            b'2' as u16,
            b'.' as u16,
            b'd' as u16,
            b'l' as u16,
            b'l' as u16,
            0,
        ];
        let hmod = GetModuleHandleW(user32.as_ptr());
        if hmod.is_null() {
            return None;
        }
        let proc = GetProcAddress(hmod, b"GetDpiForWindow\0".as_ptr())?;
        Some(std::mem::transmute::<*const std::ffi::c_void, GetDpiForWindowFn>(
            proc as *const std::ffi::c_void,
        ))
    });

    let dpi = unsafe { f?(hwnd) };
    if dpi >= 48 {
        Some((dpi as f64) / 96.0)
    } else {
        None
    }
}

#[cfg(windows)]
fn win_force_click_through(win: &tauri::WebviewWindow, ignore: bool) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, GWL_EXSTYLE, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        SWP_NOZORDER, WS_EX_LAYERED, WS_EX_TRANSPARENT,
    };
    let Ok(raw_hwnd) = win.hwnd() else {
        return;
    };
    let hwnd = raw_hwnd.0 as windows_sys::Win32::Foundation::HWND;
    let is_win7 = win_needs_win7_ulw();
    unsafe {
        let ex = win_get_window_long_ptr_w(hwnd, GWL_EXSTYLE);
        let new_ex = if ignore {
            ex | (WS_EX_TRANSPARENT as isize) | (WS_EX_LAYERED as isize)
        } else if is_win7 {
            // Keep the offscreen/overlay WebView2 HWND free of WS_EX_LAYERED so popup overlays
            // (context menu / toast) never hit Win7's layered-alpha=0 invisibility quirk.
            ex & !(WS_EX_TRANSPARENT as isize) & !(WS_EX_LAYERED as isize)
        } else {
            ex & !(WS_EX_TRANSPARENT as isize)
        };
        if new_ex != ex {
            win_set_window_long_ptr_w(hwnd, GWL_EXSTYLE, new_ex);
            let _ = SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }
}

#[cfg(windows)]
fn win_foreground_hwnd() -> windows_sys::Win32::Foundation::HWND {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    unsafe { GetForegroundWindow() }
}

#[cfg(windows)]
fn win_is_topmost(hwnd: windows_sys::Win32::Foundation::HWND) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GWL_EXSTYLE, WS_EX_TOPMOST};
    if hwnd.is_null() {
        return false;
    }
    let ex = unsafe { win_get_window_long_ptr_w(hwnd, GWL_EXSTYLE) };
    (ex & (WS_EX_TOPMOST as isize)) != 0
}

#[cfg(windows)]
fn win_is_iconic(hwnd: windows_sys::Win32::Foundation::HWND) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::IsIconic;
    if hwnd.is_null() {
        return false;
    }
    unsafe { IsIconic(hwnd) != 0 }
}

/// Returns true for Windows remote-desktop / VM console windows that should NEVER be covered by
/// KuroCat when running fullscreen on the same monitor (#40).
#[cfg(any(windows, test))]
pub(crate) fn is_remote_desktop_window(class_name: &str, exe_name: &str) -> bool {
    if class_name.eq_ignore_ascii_case("TscShellContainerClass") {
        return true;
    }
    let lower_exe = exe_name.to_ascii_lowercase();
    matches!(
        lower_exe.as_str(),
        "mstsc.exe"
            | "msrdc.exe"
            | "windowsapp.exe"
            | "rdclient.exe"
            | "wfica32.exe"
            | "vmware-view.exe"
            | "vmplayer.exe"
            | "vmware.exe"
            | "virtualboxvm.exe"
            | "rustdesk.exe"
            | "todesk.exe"
            | "sunloginclient.exe"
            | "parsec.exe"
    )
}

/// Returns true for Windows system flyouts / notification surfaces (Win11 Calendar, Notification
/// Center, Quick Settings, Start/Search, Tray Overflow, Alt-Tab) that have higher user priority
/// than a desktop pet and should NEVER be occluded when visible & overlapping (#40).
#[cfg(any(windows, test))]
pub(crate) fn is_system_shell_flyout_class(class_name: &str) -> bool {
    matches!(
        class_name,
        "Windows.UI.Core.CoreWindow"
            | "XamlExplorerHostIslandWindow"
            | "ControlCenterWindow"
            | "TopLevelWindowForOverflowXamlIsland"
            | "NotifyIconOverflowWindow"
            | "MultitaskingViewFrame"
            | "TaskListThumbnailWnd"
            | "PopupHost"
    )
}

/// Returns true for Windows IME candidate / composition / status windows (Sogou, Microsoft Pinyin,
/// WeType, Baidu IME, iFlytek, TSF) that must NEVER trigger Z-order toast-yield churn while typing.
#[cfg(any(windows, test))]
pub(crate) fn is_ime_overlay_class(class_name: &str) -> bool {
    if class_name.is_empty() {
        return false;
    }
    let lower = class_name.to_ascii_lowercase();
    lower == "ime"
        || lower == "default ime"
        || lower == "msctfime ui"
        || lower == "cicerouiwndframe"
        || lower.starts_with("sopy_")
        || lower.starts_with("microsoft.ime.")
        || lower.starts_with("ime_")
        || lower.contains("sogou")
        || lower.contains("baiduime")
        || lower.contains("wetype")
        || lower.contains("qqpinyin")
        || lower.contains("iflyime")
        || lower.contains("candidatewindow")
        || lower.contains("imecandidate")
}

/// Pure, unit-testable classifier distinguishing TRUE fullscreen windows (HTML5 fullscreen video,
/// media players, F11 browsers, borderless fullscreen games) from normal maximized desktop windows.
///
/// - `win_rect`: `(left, top, right, bottom)` from DWM extended frame bounds (or `GetWindowRect`).
/// - `mon_rect`: full `MONITORINFO.rcMonitor` `(left, top, right, bottom)`.
/// - `work_rect`: `MONITORINFO.rcWork` (excludes taskbar).
/// - `is_maximized_with_caption`: true when `IsZoomed(hwnd)` AND `(GWL_STYLE & WS_CAPTION) == WS_CAPTION`.
#[cfg(any(windows, test))]
pub(crate) fn is_true_fullscreen_rect(
    win_rect: (i32, i32, i32, i32),
    mon_rect: (i32, i32, i32, i32),
    work_rect: (i32, i32, i32, i32),
    is_maximized_with_caption: bool,
) -> bool {
    let (wl, wt, wr, wb) = win_rect;
    let (ml, mt, mr, mb) = mon_rect;
    let (kl, kt, kr, kb) = work_rect;
    let mw = mr - ml;
    let mh = mb - mt;
    if mw <= 0 || mh <= 0 {
        return false;
    }
    // Must cover the entire monitor edge-to-edge (within 2px DWM rounding tolerance)
    let covers_monitor = wl <= ml + 2 && wt <= mt + 2 && wr >= mr - 2 && wb >= mb - 2;
    if !covers_monitor {
        return false;
    }
    // When a visible taskbar shrinks work_rect relative to mon_rect, any normal maximized window
    // stops at work_rect and fails `covers_monitor` above; covering mon_rect proves true fullscreen!
    let has_visible_taskbar_strip =
        (kl - ml) > 4 || (kt - mt) > 4 || (mr - kr) > 4 || (mb - kb) > 4;
    if has_visible_taskbar_strip {
        return true;
    }
    // With an auto-hidden taskbar (work_rect == mon_rect), normal maximized apps still carry
    // `IsZoomed && WS_CAPTION`, whereas fullscreen videos/games drop WS_CAPTION or aren't zoomed.
    !is_maximized_with_caption
}

/// Returns true for dedicated Windows screenshot / pin-image utilities (Snipaste, PixPin,
/// Windows Snipping Tool, ShareX, FastStone, Flameshot, etc.) whose visible `WS_EX_TOPMOST`
/// overlays (capture canvas, magnifier, toolbar, or `F3` pinned images of ANY size) must NEVER
/// be covered or fought by KuroCat's topmost guard.
#[cfg(any(windows, test))]
pub(crate) fn is_dedicated_screenshot_exe(exe_name: &str) -> bool {
    let lower = exe_name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "snipaste.exe"
            | "pixpin.exe"
            | "screenclippinghost.exe"
            | "snippingtool.exe"
            | "sharex.exe"
            | "fscapture.exe"
            | "flameshot.exe"
            | "greenshot.exe"
            | "lightshot.exe"
            | "picpick.exe"
            | "snip.exe"
            | "iscreenshot.exe"
    )
}

/// Returns true when a visible, non-click-through window from another process is an active
/// screenshot capture overlay or pinned reference image that KuroCat should smoothly yield below:
/// - Any visible `WS_EX_TOPMOST` window from a dedicated screenshot/pin utility (covers both `F1`
///   fullscreen capture overlays AND `F3` pinned images of any size, while ignoring non-topmost
///   settings dialogs).
/// - Fullscreen `WS_EX_TOPMOST` capture overlays created by IM suites (WeChat, QQ, TIM, DingTalk,
///   Feishu/Lark, WeCom) while NOT yielding to normal chat windows or non-fullscreen pinned chats.
#[cfg(any(windows, test))]
pub(crate) fn is_screenshot_overlay_window(
    exe_name: &str,
    is_topmost: bool,
    is_fullscreen: bool,
) -> bool {
    if !is_topmost || exe_name.is_empty() {
        return false;
    }
    if is_dedicated_screenshot_exe(exe_name) {
        return true;
    }
    if !is_fullscreen {
        return false;
    }
    let lower = exe_name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "wechat.exe"
            | "weixin.exe"
            | "wechatappex.exe"
            | "qq.exe"
            | "tim.exe"
            | "dingtalk.exe"
            | "feishu.exe"
            | "lark.exe"
            | "wxwork.exe"
    )
}

/// Returns true if a non-activating / tool topmost popup from another process has plausible
/// notification-toast dimensions (e.g. Telegram, WeChat, QQ, Slack, or OS corner toast popups)
/// across 100%–250% DPI (#40).
#[cfg(any(windows, test))]
pub(crate) fn is_plausible_toast_popup_size(width: i32, height: i32) -> bool {
    (100..=960).contains(&width) && (44..=640).contains(&height)
}

#[cfg(windows)]
fn win_window_class_name(hwnd: windows_sys::Win32::Foundation::HWND) -> String {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetClassNameW;
    let mut buf = [0u16; 96];
    let len = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
    if len <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..len as usize])
}

#[cfg(windows)]
fn win_process_exe_name_by_pid(pid: u32) -> String {
    use std::sync::OnceLock;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    if pid == 0 {
        return String::new();
    }

    const CACHE_MAX: usize = 64;
    const CACHE_TTL: Duration = Duration::from_secs(30);
    static EXE_CACHE: OnceLock<Mutex<Vec<(u32, String, Instant)>>> = OnceLock::new();
    let cache = EXE_CACHE.get_or_init(|| Mutex::new(Vec::with_capacity(CACHE_MAX)));
    let now = Instant::now();

    if let Ok(mut guard) = cache.lock() {
        if let Some(idx) = guard.iter().position(|(cached_pid, _, _)| *cached_pid == pid) {
            if now.saturating_duration_since(guard[idx].2) < CACHE_TTL {
                return guard[idx].1.clone();
            }
            guard.swap_remove(idx);
        }
    }

    let resolved = unsafe {
        let handle: HANDLE = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return String::new();
        }
        let mut buf = [0u16; 520];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut size);
        let _ = CloseHandle(handle);
        if ok == 0 || size == 0 {
            return String::new();
        }
        let full = String::from_utf16_lossy(&buf[..size as usize]);
        std::path::Path::new(&full)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
    };

    // Never permanently cache empty strings (e.g. transient access denied or exiting PID).
    if !resolved.is_empty() {
        if let Ok(mut guard) = cache.lock() {
            guard.retain(|(cached_pid, _, ts)| {
                *cached_pid != pid && now.saturating_duration_since(*ts) < CACHE_TTL
            });
            if guard.len() >= CACHE_MAX {
                if let Some((oldest_idx, _)) = guard
                    .iter()
                    .enumerate()
                    .min_by_key(|(_, (_, _, ts))| *ts)
                {
                    guard.swap_remove(oldest_idx);
                }
            }
            guard.push((pid, resolved.clone(), now));
        }
    }

    resolved
}

#[cfg(windows)]
#[allow(dead_code)]
fn win_process_exe_name(hwnd: windows_sys::Win32::Foundation::HWND) -> String {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;

    let mut pid: u32 = 0;
    unsafe {
        let _ = GetWindowThreadProcessId(hwnd, &mut pid);
    }
    win_process_exe_name_by_pid(pid)
}

#[cfg(windows)]
fn win_is_window_cloaked(hwnd: windows_sys::Win32::Foundation::HWND) -> bool {
    use windows_sys::Win32::Foundation::HWND;
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(
            hwnd: HWND,
            dwattribute: u32,
            pvattribute: *mut std::ffi::c_void,
            cbattribute: u32,
        ) -> i32;
    }
    const DWMWA_CLOAKED: u32 = 14;
    let mut cloaked: u32 = 0;
    let hr = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&mut cloaked as *mut u32).cast(),
            std::mem::size_of::<u32>() as u32,
        )
    };
    hr == 0 && cloaked != 0
}

#[cfg(windows)]
fn win_is_fullscreen_on_monitor(hwnd: windows_sys::Win32::Foundation::HWND) -> bool {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowRect;

    let mut rc = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    unsafe {
        if GetWindowRect(hwnd, &mut rc) == 0 {
            return false;
        }
        let mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if mon.is_null() {
            return false;
        }
        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(mon, &mut mi) == 0 {
            return false;
        }
        let mw = (mi.rcMonitor.right - mi.rcMonitor.left).max(1);
        let mh = (mi.rcMonitor.bottom - mi.rcMonitor.top).max(1);
        let rw = rc.right - rc.left;
        let rh = rc.bottom - rc.top;
        rw * 100 >= mw * 96
            && rh * 100 >= mh * 96
            && rc.left <= mi.rcMonitor.left + 8
            && rc.top <= mi.rcMonitor.top + 8
    }
}

#[cfg(windows)]
fn win_point_belongs_to_pet(
    x: i32,
    y: i32,
    our_hwnd: windows_sys::Win32::Foundation::HWND,
) -> bool {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT};
    if our_hwnd.is_null() {
        return false;
    }
    unsafe {
        let hit = WindowFromPoint(POINT { x, y });
        if hit.is_null() {
            return false;
        }
        if hit == our_hwnd {
            return true;
        }
        GetAncestor(hit, GA_ROOT) == our_hwnd
    }
}

#[cfg(windows)]
fn is_ignored_shell_window_class(class_name: &str) -> bool {
    matches!(
        class_name,
        "Shell_TrayWnd"
            | "Shell_SecondaryTrayWnd"
            | "Progman"
            | "WorkerW"
            | "Windows.UI.Core.CoreWindow"
            | "XamlExplorerHostIslandWindow"
            | "ControlCenterWindow"
            | "TopLevelWindowForOverflowXamlIsland"
            | "NotifyIconOverflowWindow"
            | "MultitaskingViewFrame"
            | "TaskListThumbnailWnd"
            | "PopupHost"
    )
}

#[cfg(windows)]
#[cfg_attr(not(test), allow(dead_code))]
fn win_is_ignored_shell_window(hwnd: windows_sys::Win32::Foundation::HWND) -> bool {
    let class_name = win_window_class_name(hwnd);
    !class_name.is_empty() && is_ignored_shell_window_class(&class_name)
}

#[cfg(windows)]
fn win_rect_overlaps_hwnd(
    our_rc: &windows_sys::Win32::Foundation::RECT,
    other: windows_sys::Win32::Foundation::HWND,
) -> bool {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowRect;
    let mut rc = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    if unsafe { GetWindowRect(other, &mut rc) } == 0 {
        return true;
    }
    our_rc.left < rc.right
        && our_rc.right > rc.left
        && our_rc.top < rc.bottom
        && our_rc.bottom > rc.top
}

/// Pure foreground yield classification for Windows Z-order guard:
/// distinguishes true Direct3D/Vulkan exclusive fullscreen (`QUNS_RUNNING_D3D_FULL_SCREEN`,
/// which MUST yield unconditionally when overlapping/same-monitor because fighting `HWND_TOPMOST`
/// breaks exclusive swapchains and triggers stutter/DXGI device-lost crashes) from borderless
/// fullscreen games (which stay visible unless the user enables `yield_on_fullscreen`) and
/// fullscreen Remote Desktop / screenshot utilities.
#[cfg(any(windows, test))]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub(crate) enum WinFgYieldDecision {
    None,
    DemoteD3dExclusive,
    DemoteFullscreenOrRdp,
}

#[cfg(any(windows, test))]
pub(crate) fn classify_fg_yield_decision(
    fg_is_other_visible_app: bool,
    fg_overlaps_or_same_monitor: bool,
    fg_overlaps: bool,
    is_d3d_exclusive_fullscreen: bool,
    yield_on_fullscreen: bool,
    is_true_fullscreen_app: bool,
    is_rdp_or_fullscreen_screenshot: bool,
) -> WinFgYieldDecision {
    if !fg_is_other_visible_app {
        return WinFgYieldDecision::None;
    }
    if is_d3d_exclusive_fullscreen && fg_overlaps_or_same_monitor {
        return WinFgYieldDecision::DemoteD3dExclusive;
    }
    if fg_overlaps
        && ((yield_on_fullscreen && is_true_fullscreen_app) || is_rdp_or_fullscreen_screenshot)
    {
        return WinFgYieldDecision::DemoteFullscreenOrRdp;
    }
    WinFgYieldDecision::None
}

/// Pure deduplication guard for `DemoteBehind` so yielded fullscreen/D3D sessions never spam
/// repeated `SetWindowPos` or `EnumWindows` calls while staying behind the same foreground HWND.
#[cfg(any(windows, test))]
pub(crate) fn should_issue_demote(
    already_yielded: bool,
    yielded_target_hwnd: isize,
    new_target_hwnd: isize,
    our_is_topmost: bool,
    is_d3d_exclusive: bool,
    since_last_demote: Duration,
) -> bool {
    // If D3D exclusive fullscreen is active and DWM/DXGI already dropped our WS_EX_TOPMOST bit,
    // avoid issuing SetWindowPos at all so we never disturb the exclusive swapchain.
    if is_d3d_exclusive && !our_is_topmost {
        return false;
    }
    if !already_yielded || yielded_target_hwnd != new_target_hwnd {
        return true;
    }
    // Re-demote the same target only if WS_EX_TOPMOST somehow reappeared after our previous
    // async main-thread SetWindowPos had time to settle.
    our_is_topmost && since_last_demote >= Duration::from_millis(450)
}

/// Pure timing and retry-budget state machine for the Windows Z-order guard loop.
/// Minimizes `EnumWindows` and `SetWindowPos(HWND_TOPMOST)` churn during active PC games and
/// heavy GPU/CAD apps, and prevents infinite Z-order wars when a game repeatedly promotes itself
/// or strips `WS_EX_TOPMOST`.
#[cfg(any(windows, test))]
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct WinZOrderGuardState {
    pub(crate) last_fg_hwnd: isize,
    pub(crate) fg_just_changed: bool,
    pub(crate) reassert_attempts: u8,
    pub(crate) pending_verify: bool,
    pub(crate) yielded_notopmost: bool,
    pub(crate) yielded_by_fg: bool,
    pub(crate) yielded_d3d_exclusive: bool,
    pub(crate) yielded_target_hwnd: isize,
}

#[cfg(any(windows, test))]
impl WinZOrderGuardState {
    pub(crate) fn on_foreground_observed(&mut self, fg_hwnd: isize) {
        if fg_hwnd != self.last_fg_hwnd {
            self.last_fg_hwnd = fg_hwnd;
            self.reassert_attempts = 0;
            self.pending_verify = false;
            self.fg_just_changed = true;
        }
    }

    pub(crate) fn max_reassert_attempts(heavy_gpu_active: bool) -> u8 {
        if heavy_gpu_active { 2 } else { 3 }
    }

    pub(crate) fn reassert_cooldown(
        attempt: u8,
        lost_topmost: bool,
        heavy_gpu_active: bool,
    ) -> Duration {
        if lost_topmost {
            match (heavy_gpu_active, attempt) {
                (true, 0) => Duration::from_millis(350),
                (true, _) => Duration::from_millis(1000),
                (false, 0) => Duration::from_millis(250),
                (false, 1) => Duration::from_millis(600),
                (false, _) => Duration::from_millis(1200),
            }
        } else {
            match (heavy_gpu_active, attempt) {
                (true, 0) => Duration::from_millis(0),
                (true, _) => Duration::from_millis(700),
                (false, 0) => Duration::from_millis(0),
                (false, 1) => Duration::from_millis(350),
                (false, _) => Duration::from_millis(900),
            }
        }
    }

    pub(crate) fn check_interval(&self, heavy_gpu_active: bool) -> Duration {
        if self.yielded_notopmost && self.yielded_by_fg {
            if self.yielded_d3d_exclusive || heavy_gpu_active {
                Duration::from_millis(800)
            } else {
                Duration::from_millis(450)
            }
        } else if heavy_gpu_active {
            Duration::from_millis(450)
        } else {
            Duration::from_millis(200)
        }
    }

    pub(crate) fn should_run_guard_tick(
        &self,
        since_last_check: Duration,
        heavy_gpu_active: bool,
    ) -> bool {
        self.fg_just_changed || since_last_check >= self.check_interval(heavy_gpu_active)
    }

    pub(crate) fn enum_scan_interval(&self, heavy_gpu_active: bool) -> Duration {
        if self.yielded_notopmost && !self.yielded_by_fg {
            Duration::from_millis(400)
        } else if heavy_gpu_active {
            Duration::from_millis(3000)
        } else {
            Duration::from_millis(900)
        }
    }

    pub(crate) fn should_run_enum_scan(
        &self,
        heavy_gpu_active: bool,
        fg_yield_active: bool,
        lost_topmost: bool,
        since_last_enum: Duration,
        since_last_reassert: Duration,
    ) -> bool {
        if fg_yield_active {
            return false;
        }
        if self.fg_just_changed {
            return true;
        }
        if self.yielded_notopmost {
            // Foreground D3D/fullscreen/RDP yield just ended: scan once immediately to confirm
            // no shell flyout/toast overlaps before restoring HWND_TOPMOST.
            if self.yielded_by_fg {
                return true;
            }
            return since_last_enum >= self.enum_scan_interval(heavy_gpu_active);
        }
        let max_attempts = Self::max_reassert_attempts(heavy_gpu_active);
        if lost_topmost && self.reassert_attempts < max_attempts {
            let cd = Self::reassert_cooldown(self.reassert_attempts, true, heavy_gpu_active);
            if since_last_reassert >= cd {
                return true;
            }
        }
        if self.pending_verify && self.reassert_attempts < max_attempts {
            let cd = Self::reassert_cooldown(self.reassert_attempts, false, heavy_gpu_active);
            if since_last_reassert >= cd {
                return true;
            }
        }
        since_last_enum >= self.enum_scan_interval(heavy_gpu_active)
    }

    pub(crate) fn can_reassert_now(
        &self,
        lost_topmost: bool,
        heavy_gpu_active: bool,
        since_last_reassert: Duration,
    ) -> bool {
        let max_attempts = Self::max_reassert_attempts(heavy_gpu_active);
        if self.reassert_attempts >= max_attempts {
            return false;
        }
        let cd = Self::reassert_cooldown(self.reassert_attempts, lost_topmost, heavy_gpu_active);
        since_last_reassert >= cd
    }

    pub(crate) fn record_reassert(&mut self, heavy_gpu_active: bool) {
        self.reassert_attempts = self.reassert_attempts.saturating_add(1);
        let max_attempts = Self::max_reassert_attempts(heavy_gpu_active);
        self.pending_verify = self.reassert_attempts < max_attempts;
    }

    pub(crate) fn on_enum_clean_topmost(
        &mut self,
        heavy_gpu_active: bool,
        since_last_reassert: Duration,
    ) {
        self.pending_verify = false;
        // On normal desktop windows, recover the retry budget after 30s of zero Z-order conflict.
        // During active PC games / heavy GPU apps, keep the per-HWND cap strict so a game that
        // re-promotes itself every few seconds can NEVER trigger an infinite ping-pong war.
        if !heavy_gpu_active && since_last_reassert >= Duration::from_secs(30) {
            self.reassert_attempts = 0;
        }
    }

    pub(crate) fn clear_yield(&mut self) {
        self.yielded_notopmost = false;
        self.yielded_by_fg = false;
        self.yielded_d3d_exclusive = false;
        self.yielded_target_hwnd = 0;
        self.pending_verify = false;
    }

    pub(crate) fn on_guard_suspended(&mut self, always_on_top: bool) {
        self.fg_just_changed = false;
        self.pending_verify = false;
        if !always_on_top {
            self.clear_yield();
            self.reassert_attempts = 0;
        }
    }
}

#[cfg(windows)]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
enum WinYieldAction {
    None,
    /// An overlapping shell flyout or toast popup is already above KuroCat; suppress topmost fight.
    HoldBelow,
    /// Place KuroCat directly beneath a topmost flyout/toast while staying above normal windows.
    PlaceBelowTopmost(isize),
    /// Temporarily drop HWND_TOPMOST behind a D3D exclusive fullscreen game, fullscreen Remote
    /// Desktop, fullscreen video/game (`yield_on_fullscreen`), or non-topmost shell flyout.
    DemoteBehind {
        target: isize,
        from_fg: bool,
        is_d3d_exclusive: bool,
    },
}

#[cfg(windows)]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
struct WinYieldScanResult {
    action: WinYieldAction,
    fg_above_our: bool,
}

#[cfg(windows)]
#[derive(Copy, Clone)]
struct WinFgYieldCheck {
    decision: WinFgYieldDecision,
    fg_pid: u32,
    track_fg_above: bool,
    our_rc: windows_sys::Win32::Foundation::RECT,
    our_rc_valid: bool,
}

#[cfg(windows)]
fn win_is_d3d_exclusive_fullscreen() -> bool {
    use windows_sys::Win32::UI::Shell::{
        SHQueryUserNotificationState, QUNS_RUNNING_D3D_FULL_SCREEN,
    };
    let mut quns: i32 = 0;
    unsafe { SHQueryUserNotificationState(&mut quns) == 0 && quns == QUNS_RUNNING_D3D_FULL_SCREEN }
}

#[cfg(windows)]
fn win_same_monitor(
    a: windows_sys::Win32::Foundation::HWND,
    b: windows_sys::Win32::Foundation::HWND,
) -> bool {
    use windows_sys::Win32::Graphics::Gdi::{MonitorFromWindow, MONITOR_DEFAULTTONEAREST};
    if a.is_null() || b.is_null() {
        return false;
    }
    unsafe {
        let ma = MonitorFromWindow(a, MONITOR_DEFAULTTONEAREST);
        let mb = MonitorFromWindow(b, MONITOR_DEFAULTTONEAREST);
        !ma.is_null() && ma == mb
    }
}

#[cfg(windows)]
fn win_is_true_fullscreen_geometry(fg_hwnd: windows_sys::Win32::Foundation::HWND) -> bool {
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowRect, IsZoomed, GWL_STYLE, WS_CAPTION,
    };

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(
            hwnd: HWND,
            dwattribute: u32,
            pvattribute: *mut std::ffi::c_void,
            cbattribute: u32,
        ) -> i32;
    }
    const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;

    unsafe {
        let mut rc = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        let hr = DwmGetWindowAttribute(
            fg_hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&mut rc as *mut RECT).cast(),
            std::mem::size_of::<RECT>() as u32,
        );
        if hr != 0 && GetWindowRect(fg_hwnd, &mut rc) == 0 {
            return false;
        }

        let mon = MonitorFromWindow(fg_hwnd, MONITOR_DEFAULTTONEAREST);
        if mon.is_null() {
            return false;
        }
        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(mon, &mut mi) == 0 {
            return false;
        }

        let style = win_get_window_long_ptr_w(fg_hwnd, GWL_STYLE);
        let has_caption = (style & (WS_CAPTION as isize)) == (WS_CAPTION as isize);
        let is_maximized_with_caption = IsZoomed(fg_hwnd) != 0 && has_caption;

        is_true_fullscreen_rect(
            (rc.left, rc.top, rc.right, rc.bottom),
            (
                mi.rcMonitor.left,
                mi.rcMonitor.top,
                mi.rcMonitor.right,
                mi.rcMonitor.bottom,
            ),
            (
                mi.rcWork.left,
                mi.rcWork.top,
                mi.rcWork.right,
                mi.rcWork.bottom,
            ),
            is_maximized_with_caption,
        )
    }
}

/// Fast O(1) foreground-only Windows yield check (zero `EnumWindows`):
/// 1. True D3D/Vulkan exclusive fullscreen (`QUNS_RUNNING_D3D_FULL_SCREEN`) overlapping or on the
///    same monitor as KuroCat -> always yields safely regardless of `yield_on_fullscreen`.
/// 2. True fullscreen video/game overlapping KuroCat when `yield_on_fullscreen` is enabled.
/// 3. Fullscreen Remote Desktop (`mstsc.exe` / `TscShellContainerClass`, etc.) or non-topmost
///    fullscreen dedicated screenshot utility overlapping KuroCat.
#[cfg(windows)]
fn win_detect_fg_yield_action(
    our_hwnd: windows_sys::Win32::Foundation::HWND,
    fg_hwnd: windows_sys::Win32::Foundation::HWND,
    yield_on_fullscreen: bool,
) -> WinFgYieldCheck {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetWindowRect, GetWindowThreadProcessId};

    let empty_rc = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    let mut check = WinFgYieldCheck {
        decision: WinFgYieldDecision::None,
        fg_pid: 0,
        track_fg_above: false,
        our_rc: empty_rc,
        our_rc_valid: false,
    };
    if our_hwnd.is_null() {
        return check;
    }
    if unsafe { GetWindowRect(our_hwnd, &mut check.our_rc) } == 0 {
        return check;
    }
    check.our_rc_valid = true;

    if fg_hwnd.is_null() || fg_hwnd == our_hwnd {
        return check;
    }

    let mut fg_pid: u32 = 0;
    unsafe {
        let _ = GetWindowThreadProcessId(fg_hwnd, &mut fg_pid);
    }
    check.fg_pid = fg_pid;
    if fg_pid == 0 || fg_pid == std::process::id() {
        return check;
    }

    let fg_cls = win_window_class_name(fg_hwnd);
    let fg_ignored_shell = !fg_cls.is_empty() && is_ignored_shell_window_class(&fg_cls);
    let fg_overlaps = win_rect_overlaps_hwnd(&check.our_rc, fg_hwnd);
    check.track_fg_above = !fg_ignored_shell && fg_overlaps;

    let fg_is_other_visible_app = !fg_ignored_shell && !win_is_iconic(fg_hwnd);
    if !fg_is_other_visible_app {
        return check;
    }

    let is_d3d_exclusive = win_is_d3d_exclusive_fullscreen();
    let fg_overlaps_or_same_monitor =
        fg_overlaps || (is_d3d_exclusive && win_same_monitor(fg_hwnd, our_hwnd));
    if is_d3d_exclusive && fg_overlaps_or_same_monitor {
        check.decision = classify_fg_yield_decision(
            true,
            true,
            fg_overlaps,
            true,
            yield_on_fullscreen,
            false,
            false,
        );
        return check;
    }

    let mut is_true_fs = false;
    let mut is_rdp_or_ss = false;
    if fg_overlaps {
        if yield_on_fullscreen && win_is_true_fullscreen_geometry(fg_hwnd) {
            is_true_fs = true;
        } else {
            let fg_exe = win_process_exe_name_by_pid(fg_pid);
            if (is_remote_desktop_window(&fg_cls, &fg_exe)
                || (!win_is_topmost(fg_hwnd) && is_dedicated_screenshot_exe(&fg_exe)))
                && win_is_fullscreen_on_monitor(fg_hwnd)
            {
                is_rdp_or_ss = true;
            }
        }
    }

    check.decision = classify_fg_yield_decision(
        fg_is_other_visible_app,
        fg_overlaps_or_same_monitor,
        fg_overlaps,
        is_d3d_exclusive,
        yield_on_fullscreen,
        is_true_fs,
        is_rdp_or_ss,
    );
    check
}

/// Tier-2 single-pass `EnumWindows` scan covering (#40, #152):
/// - whether `fg_hwnd` sits above `our_hwnd` in Z-order (eliminating a 2nd `EnumWindows`),
/// - visible, uncloaked Windows 10/11 Shell flyouts overlapping KuroCat (Clock Calendar,
///   Notification Center, Quick Settings, Tray Overflow, Windows Toast Notifications),
/// - small/medium `WS_EX_TOPMOST` + (`WS_EX_TOOLWINDOW` | `WS_EX_NOACTIVATE`) notification toast
///   popups from other apps (e.g. Telegram, WeChat, QQ, Slack) overlapping KuroCat (excluding IME),
/// - gentle `HoldBelow` for heavy GPU/CAD foreground popups (e.g. AutoCAD Dynamic Input / palettes).
#[cfg(windows)]
fn win_scan_yield_windows(
    our_hwnd: windows_sys::Win32::Foundation::HWND,
    fg_hwnd: windows_sys::Win32::Foundation::HWND,
    fg_check: &WinFgYieldCheck,
    heavy_gpu_active: bool,
) -> WinYieldScanResult {
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
        GWL_EXSTYLE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT,
    };

    if our_hwnd.is_null() || !fg_check.our_rc_valid {
        return WinYieldScanResult {
            action: WinYieldAction::None,
            fg_above_our: false,
        };
    }

    #[repr(C)]
    struct YieldScanCtx {
        our_hwnd: HWND,
        our_pid: u32,
        our_rc: RECT,
        fg_hwnd: HWND,
        fg_pid: u32,
        heavy_gpu_active: bool,
        track_fg_above: bool,
        seen_our_hwnd: bool,
        fg_is_above_our: bool,
        any_blocker_above: bool,
        lowest_topmost_below: isize,
        lowest_non_topmost_flyout_below: isize,
    }

    unsafe extern "system" fn scan_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam as *mut YieldScanCtx);
        if hwnd == ctx.our_hwnd {
            ctx.seen_our_hwnd = true;
            return 1;
        }
        if ctx.track_fg_above && !ctx.seen_our_hwnd && hwnd == ctx.fg_hwnd {
            ctx.fg_is_above_our = true;
        }
        if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
            return 1;
        }
        let mut pid: u32 = 0;
        let _ = GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == ctx.our_pid {
            return 1;
        }

        let mut rc = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if GetWindowRect(hwnd, &mut rc) == 0 {
            return 1;
        }
        let w = rc.right - rc.left;
        let h = rc.bottom - rc.top;
        let is_fg_heavy_pid = ctx.heavy_gpu_active && ctx.fg_pid != 0 && pid == ctx.fg_pid;
        if is_fg_heavy_pid {
            if w < 16 || h < 16 {
                return 1;
            }
        } else if w < 40 || h < 40 {
            return 1;
        }
        if !(rc.left < ctx.our_rc.right
            && rc.right > ctx.our_rc.left
            && rc.top < ctx.our_rc.bottom
            && rc.bottom > ctx.our_rc.top)
        {
            return 1;
        }

        let ex = win_get_window_long_ptr_w(hwnd, GWL_EXSTYLE);
        // Never yield to click-through transparent overlays (e.g. HUDs / crosshair / other pets).
        if (ex & (WS_EX_TRANSPARENT as isize)) != 0 {
            return 1;
        }

        let is_topmost = (ex & (WS_EX_TOPMOST as isize)) != 0;
        let cls = win_window_class_name(hwnd);
        if is_ime_overlay_class(&cls) {
            return 1;
        }
        let is_flyout = is_system_shell_flyout_class(&cls);
        let is_tool_or_noactivate = (ex & (WS_EX_TOOLWINDOW as isize)) != 0
            || (ex & (WS_EX_NOACTIVATE as isize)) != 0;

        // While a heavy GPU/CAD app is foreground, treat its overlapping WS_EX_TOPMOST tool or
        // non-activating popups gently: HoldBelow if already above us, and avoid SetWindowPos
        // Z-order churn if they sit below us (#152).
        if !is_flyout && is_fg_heavy_pid && is_topmost && is_tool_or_noactivate {
            if !ctx.seen_our_hwnd && !win_is_window_cloaked(hwnd) {
                ctx.any_blocker_above = true;
            }
            return 1;
        }

        if w < 40 || h < 40 {
            return 1;
        }

        let is_toast = !is_flyout
            && is_topmost
            && is_tool_or_noactivate
            && is_plausible_toast_popup_size(w, h);
        let is_screenshot_overlay = if !is_flyout && !is_toast && is_topmost {
            let exe = win_process_exe_name_by_pid(pid);
            is_screenshot_overlay_window(&exe, true, win_is_fullscreen_on_monitor(hwnd))
        } else {
            false
        };

        if !is_flyout && !is_toast && !is_screenshot_overlay {
            return 1;
        }
        if win_is_window_cloaked(hwnd) {
            return 1;
        }

        if !ctx.seen_our_hwnd {
            ctx.any_blocker_above = true;
        } else if is_topmost {
            ctx.lowest_topmost_below = hwnd as isize;
        } else if is_flyout {
            ctx.lowest_non_topmost_flyout_below = hwnd as isize;
        }
        1
    }

    let mut ctx = YieldScanCtx {
        our_hwnd,
        our_pid: std::process::id(),
        our_rc: fg_check.our_rc,
        fg_hwnd,
        fg_pid: fg_check.fg_pid,
        heavy_gpu_active,
        track_fg_above: fg_check.track_fg_above,
        seen_our_hwnd: false,
        fg_is_above_our: false,
        any_blocker_above: false,
        lowest_topmost_below: 0,
        lowest_non_topmost_flyout_below: 0,
    };
    unsafe {
        let _ = EnumWindows(Some(scan_proc), (&mut ctx as *mut YieldScanCtx) as LPARAM);
    }

    let action = if ctx.lowest_non_topmost_flyout_below != 0 {
        WinYieldAction::DemoteBehind {
            target: ctx.lowest_non_topmost_flyout_below,
            from_fg: false,
            is_d3d_exclusive: false,
        }
    } else if ctx.lowest_topmost_below != 0 {
        WinYieldAction::PlaceBelowTopmost(ctx.lowest_topmost_below)
    } else if ctx.any_blocker_above {
        WinYieldAction::HoldBelow
    } else {
        WinYieldAction::None
    };
    WinYieldScanResult {
        action,
        fg_above_our: ctx.fg_is_above_our,
    }
}

#[cfg(windows)]
fn win_place_below_hwnd(
    our_hwnd: windows_sys::Win32::Foundation::HWND,
    target_hwnd: windows_sys::Win32::Foundation::HWND,
    drop_topmost: bool,
) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_NOTOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    };
    if our_hwnd.is_null() {
        return;
    }
    unsafe {
        if drop_topmost {
            let _ = SetWindowPos(
                our_hwnd,
                HWND_NOTOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
            // If `target_hwnd` is itself WS_EX_TOPMOST, HWND_NOTOPMOST already placed `our_hwnd`
            // strictly beneath it — calling SetWindowPos(our_hwnd, target_hwnd) would re-promote
            // `our_hwnd` back into the topmost band! Only insert below non-topmost targets.
            if !target_hwnd.is_null() && target_hwnd != our_hwnd && !win_is_topmost(target_hwnd) {
                let _ = SetWindowPos(
                    our_hwnd,
                    target_hwnd,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
            }
        } else if !target_hwnd.is_null() && target_hwnd != our_hwnd {
            let _ = SetWindowPos(
                our_hwnd,
                target_hwnd,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }
}

#[cfg(windows)]
#[cfg_attr(not(test), allow(dead_code))]
fn win_rects_overlap(
    a: windows_sys::Win32::Foundation::HWND,
    b: windows_sys::Win32::Foundation::HWND,
) -> bool {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowRect;
    let mut ra = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    let mut rb = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    unsafe {
        if GetWindowRect(a, &mut ra) == 0 || GetWindowRect(b, &mut rb) == 0 {
            return true;
        }
    }
    ra.left < rb.right && ra.right > rb.left && ra.top < rb.bottom && ra.bottom > rb.top
}

/// Inspired by BongoCat ADR-0096: determine whether the foreground window is
/// currently stacked above our pet window in Windows Z-order using early-exit
/// synchronous EnumWindows (covering both WS_EX_TOPMOST fullscreen windows and
/// Shell-elevated borderless / FSO fullscreen windows on any monitor).
#[cfg(windows)]
#[cfg_attr(not(test), allow(dead_code))]
fn win_window_is_above(
    candidate: windows_sys::Win32::Foundation::HWND,
    model: windows_sys::Win32::Foundation::HWND,
) -> bool {
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::EnumWindows;

    if candidate.is_null() || model.is_null() || candidate == model {
        return false;
    }
    if win_is_ignored_shell_window(candidate) || !win_rects_overlap(candidate, model) {
        return false;
    }

    #[repr(C)]
    struct OrderCtx {
        candidate: HWND,
        model: HWND,
        candidate_above: bool,
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam as *mut OrderCtx);
        if hwnd == ctx.candidate {
            ctx.candidate_above = true;
            0
        } else if hwnd == ctx.model {
            0
        } else {
            1
        }
    }

    let mut ctx = OrderCtx {
        candidate,
        model,
        candidate_above: false,
    };
    unsafe {
        let _ = EnumWindows(Some(enum_proc), (&mut ctx as *mut OrderCtx) as LPARAM);
    }
    ctx.candidate_above
}

#[cfg(windows)]
pub fn win_gentle_reassert_topmost(win: &tauri::WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    };
    let Ok(raw_hwnd) = win.hwnd() else {
        return;
    };
    let hwnd = raw_hwnd.0 as windows_sys::Win32::Foundation::HWND;
    unsafe {
        let _ = SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
    }
}

#[cfg(windows)]
pub fn win_is_elevated() -> bool {
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::{BOOL, CloseHandle, HANDLE};
    use windows_sys::Win32::System::Threading::GetCurrentProcess;

    #[link(name = "advapi32")]
    extern "system" {
        fn OpenProcessToken(
            process_handle: HANDLE,
            desired_access: u32,
            token_handle: *mut HANDLE,
        ) -> BOOL;
        fn GetTokenInformation(
            token_handle: HANDLE,
            token_information_class: u32,
            token_information: *mut c_void,
            token_information_length: u32,
            return_length: *mut u32,
        ) -> BOOL;
    }

    const TOKEN_QUERY: u32 = 0x0008;
    const TOKEN_ELEVATION_CLASS: u32 = 20;

    #[repr(C)]
    struct TokenElevation {
        token_is_elevated: u32,
    }

    unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 || token.is_null() {
            return false;
        }
        let mut elevation = TokenElevation {
            token_is_elevated: 0,
        };
        let mut ret_len: u32 = 0;
        let ok = GetTokenInformation(
            token,
            TOKEN_ELEVATION_CLASS,
            (&mut elevation as *mut TokenElevation).cast(),
            std::mem::size_of::<TokenElevation>() as u32,
            &mut ret_len,
        );
        let _ = CloseHandle(token);
        ok != 0 && elevation.token_is_elevated != 0
    }
}

#[cfg(windows)]
static WIN_ADMIN_RESTART_IN_PROGRESS: AtomicBool = AtomicBool::new(false);
#[cfg(windows)]
static WIN_HANDOFF_NONCE: AtomicU64 = AtomicU64::new(1);

#[cfg(windows)]
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct WinStartupHandoffArgs {
    wait_pid: Option<u32>,
    handoff_event: Option<String>,
    cleanup_old_exe: Option<String>,
}

#[cfg(windows)]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct WinStartupHandoff {
    waited_for_prev: bool,
    prev_exited_cleanly: bool,
    had_handoff_event: bool,
}

#[cfg(windows)]
fn parse_win_startup_handoff_args<I, S>(args: I) -> WinStartupHandoffArgs
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut parsed = WinStartupHandoffArgs::default();
    let mut iter = args.into_iter();
    while let Some(arg) = iter.next() {
        match arg.as_ref() {
            "--wait-pid" => {
                if let Some(pid_str) = iter.next() {
                    parsed.wait_pid = pid_str.as_ref().parse::<u32>().ok();
                }
            }
            "--handoff-event" => {
                if let Some(ev_name) = iter.next() {
                    let trimmed = ev_name.as_ref().trim();
                    if !trimmed.is_empty() {
                        parsed.handoff_event = Some(trimmed.to_string());
                    }
                }
            }
            "--cleanup-old-exe" => {
                if let Some(path) = iter.next() {
                    let trimmed = path.as_ref().trim();
                    if !trimmed.is_empty() {
                        parsed.cleanup_old_exe = Some(trimmed.to_string());
                    }
                }
            }
            _ => {}
        }
    }
    parsed
}

/// Creates a per-session named Win32 Event (`Local\...`) with a permissive DACL so both
/// standard-integrity and elevated (or cross-admin-credential UAC) KuroCat processes within
/// the same interactive logon session can reliably signal each other.
#[cfg(windows)]
fn win_create_session_event(
    name: &str,
    manual_reset: bool,
) -> windows_sys::Win32::Foundation::HANDLE {
    use windows_sys::Win32::Security::{
        InitializeSecurityDescriptor, SetSecurityDescriptorDacl, SECURITY_ATTRIBUTES,
        SECURITY_DESCRIPTOR,
    };
    use windows_sys::Win32::System::Threading::CreateEventW;

    const SECURITY_DESCRIPTOR_REVISION: u32 = 1;
    let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let mut sd: SECURITY_DESCRIPTOR = std::mem::zeroed();
        let sd_ok = InitializeSecurityDescriptor(
            (&mut sd as *mut SECURITY_DESCRIPTOR).cast(),
            SECURITY_DESCRIPTOR_REVISION,
        ) != 0
            && SetSecurityDescriptorDacl(
                (&mut sd as *mut SECURITY_DESCRIPTOR).cast(),
                1,
                std::ptr::null(),
                0,
            ) != 0;
        let sa = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: (&mut sd as *mut SECURITY_DESCRIPTOR).cast(),
            bInheritHandle: 0,
        };
        let sa_ptr = if sd_ok { &sa as *const _ } else { std::ptr::null() };
        CreateEventW(sa_ptr, if manual_reset { 1 } else { 0 }, 0, wide.as_ptr())
    }
}

#[cfg(windows)]
fn win_signal_named_event(name: &str) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenEventW, SetEvent};

    const EVENT_MODIFY_STATE: u32 = 0x0002;
    let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let ev = OpenEventW(EVENT_MODIFY_STATE, 0, wide.as_ptr());
        if ev.is_null() {
            return false;
        }
        let ok = SetEvent(ev) != 0;
        let _ = CloseHandle(ev);
        ok
    }
}

/// If `child_process` unexpectedly ended up inside our kill-on-close Job Object (e.g. when UAC
/// is disabled and `ShellExecuteExW("runas")` spawns a direct child instead of going through
/// `AppInfo`), clear `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` before exiting so the OS kernel does
/// not terminate the newly restarted KuroCat instance when the old process exits.
#[cfg(windows)]
fn win_disarm_job_kill_if_child_in_job(
    child_process: windows_sys::Win32::Foundation::HANDLE,
) -> bool {
    use windows_sys::Win32::Foundation::{BOOL, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        IsProcessInJob, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_BREAKAWAY_OK,
    };

    if child_process.is_null() {
        return false;
    }
    let raw_job = WINDOWS_JOB_HANDLE.load(Ordering::Relaxed);
    if raw_job == 0 {
        return false;
    }
    let job = raw_job as HANDLE;
    unsafe {
        let mut in_job: BOOL = 0;
        if IsProcessInJob(child_process, job, &mut in_job) == 0 || in_job == 0 {
            return false;
        }
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_BREAKAWAY_OK;
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &limits as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) != 0
    }
}

#[cfg(windows)]
fn win_show_message_box(title: &str, body: &str, is_error: bool) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        MessageBoxW, MB_ICONERROR, MB_ICONWARNING, MB_OK, MB_TOPMOST,
    };

    let title_w: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    let body_w: Vec<u16> = body.encode_utf16().chain(std::iter::once(0)).collect();
    let style = MB_OK | MB_TOPMOST | if is_error { MB_ICONERROR } else { MB_ICONWARNING };
    unsafe {
        MessageBoxW(std::ptr::null_mut(), body_w.as_ptr(), title_w.as_ptr(), style);
    }
}

#[cfg(windows)]
fn win_admin_restart_alert_text(lang: &str, kind: &str, detail: Option<&str>) -> (String, String) {
    let suffix = detail
        .filter(|s| !s.trim().is_empty())
        .map(|s| format!("\n\n({})", s.trim()))
        .unwrap_or_default();
    match (lang, kind) {
        ("zh-TW", "handoff_timeout") => (
            "KuroCat 無法切換為管理員模式".to_string(),
            format!(
                "新的管理員實例未能順利啟動，已保留目前執行中的 KuroCat。\n如需管理員權限，請先完全退出 KuroCat，再右鍵以管理員身分執行。{}",
                suffix
            ),
        ),
        ("zh-TW", "lock_busy") => (
            "KuroCat 重新啟動交接逾時".to_string(),
            format!(
                "舊的 KuroCat 實例仍佔用單實例鎖，新的實例無法接管並已取消啟動。\n請先完全退出原本的 KuroCat 後再試一次。{}",
                suffix
            ),
        ),
        ("zh-TW", "startup_error") => (
            "KuroCat 啟動失敗".to_string(),
            format!("KuroCat 初始化視窗或 WebView2 時發生錯誤。{}", suffix),
        ),
        ("ja-JP", "handoff_timeout") => (
            "KuroCat 管理者モードへの切り替えに失敗".to_string(),
            format!(
                "管理者権限の新しいインスタンスが起動しなかったため、現在の KuroCat を維持しました。\n完全に終了してから右クリックで「管理者として実行」をお試しください。{}",
                suffix
            ),
        ),
        ("ja-JP", "lock_busy") => (
            "KuroCat 再起動の引き継ぎがタイムアウト".to_string(),
            format!(
                "以前の KuroCat がまだ終了していないため、新しいインスタンスを起動できませんでした。\n一度終了してから再度起動してください。{}",
                suffix
            ),
        ),
        ("ja-JP", "startup_error") => (
            "KuroCat の起動に失敗".to_string(),
            format!("ウィンドウまたは WebView2 の初期化中にエラーが発生しました。{}", suffix),
        ),
        ("ko-KR", "handoff_timeout") => (
            "KuroCat 관리자 모드 전환 실패".to_string(),
            format!(
                "새 관리자 인스턴스가 정상적으로 시작되지 않아 현재 KuroCat을 계속 유지했습니다.\n완전히 종료한 뒤 마우스 오른쪽 버튼으로 '관리자 권한으로 실행'을 시도해 주세요.{}",
                suffix
            ),
        ),
        ("ko-KR", "lock_busy") => (
            "KuroCat 재시작 인수 시간 초과".to_string(),
            format!(
                "이전 KuroCat 인스턴스가 아직 종료되지 않아 새 인스턴스를 시작하지 못했습니다.\n기존 KuroCat을 완전히 종료한 뒤 다시 실행해 주세요.{}",
                suffix
            ),
        ),
        ("ko-KR", "startup_error") => (
            "KuroCat 시작 실패".to_string(),
            format!("창 또는 WebView2 초기화 중 오류가 발생했습니다.{}", suffix),
        ),
        ("en-US", "handoff_timeout") => (
            "KuroCat Admin Restart Failed".to_string(),
            format!(
                "The elevated KuroCat instance did not finish starting, so the current instance was kept running.\nTo run as administrator, fully quit KuroCat first and then choose \"Run as administrator\".{}",
                suffix
            ),
        ),
        ("en-US", "lock_busy") => (
            "KuroCat Restart Handoff Timed Out".to_string(),
            format!(
                "The previous KuroCat instance is still holding the single-instance lock, so the new instance could not take over.\nPlease fully quit KuroCat and launch it again.{}",
                suffix
            ),
        ),
        ("en-US", "startup_error") => (
            "KuroCat Failed to Start".to_string(),
            format!("KuroCat failed to initialize its window or WebView2 runtime.{}", suffix),
        ),
        (_, "handoff_timeout") => (
            "KuroCat 管理员重启未完成".to_string(),
            format!(
                "新的管理员实例未能顺利启动，已为你保留当前运行中的 KuroCat。\n如需管理员权限，请先完全退出 KuroCat，再右键选择「以管理员身份运行」。{}",
                suffix
            ),
        ),
        (_, "lock_busy") => (
            "KuroCat 重启交接超时".to_string(),
            format!(
                "旧的 KuroCat 实例尚未完全退出并释放单实例锁，新实例未能接管。\n请先完全退出旧实例后重新启动。{}",
                suffix
            ),
        ),
        _ => (
            "KuroCat 启动失败".to_string(),
            format!("KuroCat 初始化窗口或 WebView2 时发生错误。{}", suffix),
        ),
    }
}

#[cfg(windows)]
pub fn win_restart_as_admin(app: AppHandle) {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::System::Com::{
        CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, HANDLE};
    use windows_sys::Win32::System::Threading::{WaitForMultipleObjects, WaitForSingleObject};
    use windows_sys::Win32::UI::Shell::{
        ShellExecuteExW, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    const ERROR_CANCELLED: u32 = 1223;
    const WAIT_OBJECT_0: u32 = 0;

    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    if WIN_ADMIN_RESTART_IN_PROGRESS
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }

    let current_pid = std::process::id();
    let lang = i18n::effective_locale(&load_settings().language);

    std::thread::spawn(move || {
        struct ResetRestartFlag;
        impl Drop for ResetRestartFlag {
            fn drop(&mut self) {
                WIN_ADMIN_RESTART_IN_PROGRESS.store(false, Ordering::Release);
            }
        }
        struct ComStaGuard(bool);
        impl Drop for ComStaGuard {
            fn drop(&mut self) {
                if self.0 {
                    unsafe {
                        CoUninitialize();
                    }
                }
            }
        }

        let reset_guard = ResetRestartFlag;
        let com_init_ok = unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).is_ok()
        };
        let _com_guard = ComStaGuard(com_init_ok);

        let to_wide = |s: &std::ffi::OsStr| -> Vec<u16> {
            s.encode_wide().chain(std::iter::once(0)).collect()
        };

        let nonce = WIN_HANDOFF_NONCE.fetch_add(1, Ordering::Relaxed);
        let event_name = format!("Local\\KuroCat.AdminHandoff.{}.{}", current_pid, nonce);
        let handoff_ev = win_create_session_event(&event_name, true);

        let verb = to_wide(std::ffi::OsStr::new("runas"));
        let file = to_wide(exe.as_os_str());
        let params_str = if !handoff_ev.is_null() {
            format!("--wait-pid {} --handoff-event {}", current_pid, event_name)
        } else {
            format!("--wait-pid {}", current_pid)
        };
        let params = to_wide(std::ffi::OsStr::new(&params_str));
        let dir = exe.parent().map(|p| to_wide(p.as_os_str()));
        let dir_ptr = dir.as_ref().map_or(std::ptr::null(), |v| v.as_ptr());

        let mut sei: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
        sei.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
        sei.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC;
        sei.lpVerb = verb.as_ptr();
        sei.lpFile = file.as_ptr();
        sei.lpParameters = params.as_ptr();
        sei.lpDirectory = dir_ptr;
        sei.nShow = SW_SHOWNORMAL;

        let launched = unsafe { ShellExecuteExW(&mut sei) != 0 };
        if !launched {
            let err = unsafe { GetLastError() };
            if !handoff_ev.is_null() {
                unsafe {
                    let _ = CloseHandle(handoff_ev);
                }
            }
            if err != ERROR_CANCELLED {
                let detail = format!("ShellExecuteExW error {}", err);
                let (title, body) = win_admin_restart_alert_text(lang, "handoff_timeout", Some(&detail));
                win_show_message_box(&title, &body, false);
            }
            return;
        }

        // Wait for the elevated child to prove it actually launched and reached `run()` before
        // tearing down the current instance (#98). If the child dies early or never checks in,
        // keep the current instance alive instead of disappearing.
        let child_proc: HANDLE = sei.hProcess;
        let handoff_confirmed = if !handoff_ev.is_null() {
            unsafe {
                if !child_proc.is_null() {
                    let handles = [handoff_ev, child_proc];
                    WaitForMultipleObjects(2, handles.as_ptr(), 0, 15_000) == WAIT_OBJECT_0
                } else {
                    WaitForSingleObject(handoff_ev, 15_000) == WAIT_OBJECT_0
                }
            }
        } else if !child_proc.is_null() {
            // Fallback when creating the named event failed: ensure child stays alive briefly.
            unsafe { WaitForSingleObject(child_proc, 300) != WAIT_OBJECT_0 }
        } else {
            true
        };

        if !handoff_ev.is_null() {
            unsafe {
                let _ = CloseHandle(handoff_ev);
            }
        }

        if !handoff_confirmed {
            if !child_proc.is_null() {
                unsafe {
                    let _ = CloseHandle(child_proc);
                }
            }
            let (title, body) = win_admin_restart_alert_text(lang, "handoff_timeout", None);
            win_show_message_box(&title, &body, false);
            return;
        }

        // Protect against UAC-disabled direct-child spawns inheriting our kill-on-close job.
        let _ = win_disarm_job_kill_if_child_in_job(child_proc);
        if !child_proc.is_null() {
            unsafe {
                let _ = CloseHandle(child_proc);
            }
        }

        // Handoff confirmed: prevent re-entry and tear down cleanly.
        // Deliberately keep the single-instance mutex held until our process actually exits so
        // the elevated child wakes up from `WaitForSingleObject(old_pid)` only once our windows
        // and Job-Object WebView2 helpers are being reaped. A hard-exit watchdog guarantees the
        // old instance cannot stall `app.exit(0)` and starve the elevated child.
        std::mem::forget(reset_guard);
        APP_SHUTTING_DOWN.store(true, Ordering::SeqCst);
        crate::input_hook::set_hooks_paused(true);
        obs::shutdown_obs_server();
        if win_needs_win7_ulw() {
            win7_layered::shutdown();
        }

        std::thread::spawn(|| {
            std::thread::sleep(Duration::from_millis(3500));
            release_single_instance_lock();
            std::process::exit(0);
        });

        let app_exit = app.clone();
        if app
            .run_on_main_thread(move || {
                if let Some(w) = app_exit.get_webview_window("live") {
                    let _ = w.destroy();
                }
                app_exit.exit(0);
            })
            .is_err()
        {
            app.exit(0);
        }
    });
}

#[cfg(windows)]
fn win_wait_for_previous_pid_if_requested() -> WinStartupHandoff {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject};

    const PROCESS_SYNCHRONIZE: u32 = 0x0010_0000;
    const WAIT_OBJECT_0: u32 = 0;

    let parsed = parse_win_startup_handoff_args(std::env::args().skip(1));
    let mut result = WinStartupHandoff {
        waited_for_prev: parsed.wait_pid.is_some(),
        prev_exited_cleanly: false,
        had_handoff_event: parsed.handoff_event.is_some(),
    };

    // Signal the outgoing instance FIRST so it begins its clean shutdown right away while we
    // wait on its PID to finish exiting (#98).
    if let Some(ref ev_name) = parsed.handoff_event {
        let _ = win_signal_named_event(ev_name);
    }

    if let Some(pid) = parsed.wait_pid {
        if pid != 0 && pid != std::process::id() {
            unsafe {
                let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
                if !handle.is_null() {
                    let wait_rc = WaitForSingleObject(handle, 15_000);
                    result.prev_exited_cleanly = wait_rc == WAIT_OBJECT_0;
                    let _ = CloseHandle(handle);
                } else {
                    // Process already exited before we could open it.
                    result.prev_exited_cleanly = true;
                }
            }
            // Give the kernel a short moment to finalize Job-Object WebView2 child teardown.
            std::thread::sleep(Duration::from_millis(250));
        }
    }

    if let Some(old_path) = parsed.cleanup_old_exe {
        let path = std::path::PathBuf::from(old_path);
        for _ in 0..10 {
            if !path.exists() || std::fs::remove_file(&path).is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    }

    // Opportunistically remove any leftover `.exe.old` renamed aside by NSIS_HOOK_PREINSTALL (#73).
    if let Ok(exe) = std::env::current_exe() {
        let stale_old = exe.with_extension("exe.old");
        if stale_old.exists() {
            let _ = std::fs::remove_file(&stale_old);
        }
    }

    result
}

fn is_over_interactive_silhouette(rx: f64, ry: f64, layout: &str, peek_edge: &str) -> (bool, bool) {
    if peek_edge == "left" {
        let dx = (rx - 0.16) / 0.28;
        let dy = (ry - 0.50) / 0.34;
        let over_head = (dx * dx + dy * dy) <= 1.0;
        return (over_head, over_head);
    }
    if peek_edge == "right" {
        let dx = (rx - 0.84) / 0.28;
        let dy = (ry - 0.50) / 0.34;
        let over_head = (dx * dx + dy * dy) <= 1.0;
        return (over_head, over_head);
    }

    // Cat body/head oval centered around (0.48, 0.49) for 65%, (0.495, 0.49) for 98, or (0.51, 0.49) for 108
    let (cat_cx, cat_rx) = match layout {
        "108" => (0.51, 0.21),
        "98" => (0.495, 0.23),
        _ => (0.48, 0.25),
    };
    let dx_cat = (rx - cat_cx) / cat_rx;
    let dy_cat = (ry - 0.49) / 0.27;
    let over_cat = (dx_cat * dx_cat + dy_cat * dy_cat) <= 1.0;

    // Tail curve extending to the right of the cat's hip (covering full 2D & 3D resting/swaying tail tips!)
    let over_tail = match layout {
        "108" => rx >= 0.60 && rx <= 0.92 && ry >= 0.38 && ry <= 0.75,
        "98" => rx >= 0.60 && rx <= 0.94 && ry >= 0.38 && ry <= 0.75,
        _ => rx >= 0.60 && rx <= 0.96 && ry >= 0.38 && ry <= 0.75,
    };

    // Keyboard & mouse lower area
    let over_desk = match layout {
        "108" => rx >= 0.04 && rx <= 0.96 && ry >= 0.65 && ry <= 0.95,
        "98" => rx >= 0.05 && rx <= 0.96 && ry >= 0.65 && ry <= 0.94,
        _ => rx >= 0.06 && rx <= 0.95 && ry >= 0.65 && ry <= 0.94,
    };

    (over_cat || over_tail || over_desk, over_cat)
}

#[cfg(any(not(target_os = "linux"), test))]
fn tail_picker_captures_cursor(
    bounds: Option<TailPickerBounds>,
    rx: f64,
    ry: f64,
    allow_keyboard: bool,
) -> bool {
    let Some(bounds) = bounds else {
        return false;
    };
    let contains = |[left, top, right, bottom]: [f64; 4]| {
        (left..=right).contains(&rx) && (top..=bottom).contains(&ry)
    };
    if contains(bounds.toolbar) || (allow_keyboard && contains(bounds.keyboard)) {
        return true;
    }

    let [left, top, right, bottom] = bounds.close_button;
    let radius_x = (right - left) * 0.5;
    let radius_y = (bottom - top) * 0.5;
    // The close button is circular in screen pixels, with separate radii in normalized space.
    radius_x > 0.0
        && radius_y > 0.0
        && ((rx - left - radius_x) / radius_x).powi(2)
            + ((ry - top - radius_y) / radius_y).powi(2)
            <= 1.0
}

#[cfg(test)]
mod tail_picker_hit_tests {
    use super::{tail_picker_captures_cursor, TailPickerBounds};

    #[test]
    fn captures_picker_controls_and_keyboard_only_while_open() {
        let bounds = Some(TailPickerBounds {
            toolbar: [0.05, 0.02, 0.95, 0.16],
            keyboard: [0.13, 0.65, 0.95, 0.91],
            close_button: [0.96, 0.08, 0.995, 0.16],
        });
        assert!(tail_picker_captures_cursor(bounds, 0.87, 0.05, false));
        assert!(tail_picker_captures_cursor(bounds, 0.5, 0.8, true));
        assert!(tail_picker_captures_cursor(bounds, 0.9775, 0.12, true));
        assert!(tail_picker_captures_cursor(bounds, 0.9775, 0.12, false));
        assert!(tail_picker_captures_cursor(bounds, 0.9775, 0.152, false));
        assert!(!tail_picker_captures_cursor(bounds, 0.961, 0.081, true));
        assert!(!tail_picker_captures_cursor(bounds, 0.955, 0.12, true));
        assert!(!tail_picker_captures_cursor(bounds, 0.5, 0.8, false));
        assert!(!tail_picker_captures_cursor(bounds, 0.99, 0.05, true));
        assert!(!tail_picker_captures_cursor(bounds, 0.10, 0.89, true));
        assert!(!tail_picker_captures_cursor(bounds, 0.5, 0.45, true));
        assert!(!tail_picker_captures_cursor(None, 0.87, 0.05, false));
        assert!(!tail_picker_captures_cursor(None, 0.5, 0.8, true));
        assert!(!tail_picker_captures_cursor(None, 0.9775, 0.12, false));
    }
}

/// Ensures the top update/unlock toast pill (up to ~54px tall including top margin)
/// remains clickable even when the pet window is scaled down to 20%-36%.
pub(crate) fn banner_hit_ry_limit(win_log_h: f64) -> f64 {
    (54.0 / win_log_h.max(1.0)).clamp(0.19, 0.55)
}

/// Shared Remote Desktop app detector for macOS (#40 parity with Windows RDP yield).
#[cfg_attr(all(not(target_os = "macos"), not(test)), allow(dead_code))]
pub(crate) fn macos_is_remote_desktop_app(bundle_id: &str, localized_name: &str) -> bool {
    let bid = bundle_id.trim().to_ascii_lowercase();
    let name = localized_name.trim().to_ascii_lowercase();
    const RDP_BUNDLES: &[&str] = &[
        "com.microsoft.rdc.macos",
        "com.microsoft.rdc.osx",
        "com.microsoft.rdc.mac",
        "com.apple.screensharing",
        "com.carriez.rustdesk",
        "com.youqu.todesk.mac",
        "tv.parsec.www",
        "com.teamviewer.teamviewer",
        "com.philandro.anydesk",
        "com.realvnc.vncviewer",
        "com.moonlight-stream.moonlight",
        "com.sunlogin.client",
        "com.oray.sunlogin",
        "com.vmware.horizon",
        "com.citrix.receiver",
        "com.citrix.icaclient",
        "com.parallels.desktop.console",
    ];
    if RDP_BUNDLES.iter().any(|p| bid == *p || bid.starts_with(p)) {
        return true;
    }
    matches!(
        name.as_str(),
        "windows app"
            | "microsoft remote desktop"
            | "screen sharing"
            | "屏幕共享"
            | "rustdesk"
            | "todesk"
            | "parsec"
            | "anydesk"
            | "teamviewer"
            | "vnc viewer"
            | "moonlight"
    )
}

/// Shared Remote Desktop `WM_CLASS` detector for Linux X11 (#40 parity with Windows RDP yield).
#[cfg_attr(all(not(target_os = "linux"), not(test)), allow(dead_code))]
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
/// for the current hit-test tick (#211):
/// - `"off"`: disabled.
/// - `"ctrl"`: active while cursor is over the pet stage and `Ctrl` (macOS `Control`) is held;
///   normal clicks/drags/right-click menu remain 100% intact when `Ctrl` is not held.
/// - `"locked"`: active while cursor is over the pet stage if `click_through_locked` is enabled
///   OR `Ctrl` is held.
/// Holding `Alt`/`Option` (`alt_override`) or performing an active interaction always suppresses
/// fade so users can reliably interact with or drag the pet.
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

/// Decides whether Linux's static `cairo::Region` input shape should collapse to empty while
/// `Ctrl` is held for hover-fade (#211): only collapse when cursor coordinates are unknown
/// (pure Wayland without X11 pointer queries) or the cursor is near/over the pet stage, so
/// pressing `Ctrl+C`/`Ctrl+S` in another app never churns GTK `input_shape_combine_region`.
#[cfg(any(target_os = "linux", test))]
fn should_linux_ctrl_click_through(
    hover_fade_mode: &str,
    cursor_unknown_or_near: bool,
    alt_override: bool,
    ctrl_pressed: bool,
    suppressed_by_interaction: bool,
) -> bool {
    matches!(hover_fade_mode, "ctrl" | "locked")
        && cursor_unknown_or_near
        && ctrl_pressed
        && !alt_override
        && !suppressed_by_interaction
}

fn start_hit_test_loop(
    app: AppHandle,
    settings: Arc<Mutex<AppSettings>>,
    menu_open: Arc<AtomicBool>,
    dragging: Arc<AtomicBool>,
    update_banner_open: Arc<AtomicBool>,
    paused_guard: Arc<AtomicBool>,
) {
    let tail_picker_bounds = app.state::<AppState>().tail_picker_bounds.clone();
    let peek_edge_state = app.state::<AppState>().peek_edge.clone();
    let treat_active = app.state::<AppState>().treat_active.clone();
    let fishing_active = app.state::<AppState>().fishing_active.clone();
    std::thread::spawn(move || {
        #[cfg(not(target_os = "linux"))]
        let mut last_ignore: Option<bool> = None;
        let mut last_cursor: (i32, i32) = (i32::MIN, i32::MIN);
        let mut last_over_cat = false;
        let mut last_inside_pet = false;
        let mut last_alt_override = false;
        let mut last_effective_locked = false;
        let mut last_hover_fade = false;
        let mut last_near_local_gaze = false;
        let mut last_cursor_emit = Instant::now() - Duration::from_secs(1);
        let mut sleep_ms: u64 = 25;
        #[cfg(windows)]
        let mut drift_ticks: u8 = 0;
        #[cfg(windows)]
        let mut last_drift_check = Instant::now() - Duration::from_secs(1);
        #[cfg(windows)]
        let mut zorder_guard = WinZOrderGuardState::default();
        #[cfg(windows)]
        let mut last_topmost_check = Instant::now() - Duration::from_secs(1);
        #[cfg(windows)]
        let mut last_enum_check = Instant::now() - Duration::from_secs(4);
        #[cfg(windows)]
        let mut last_topmost_reassert = Instant::now() - Duration::from_secs(35);
        #[cfg(windows)]
        let mut last_demote_at = Instant::now() - Duration::from_secs(5);
        #[cfg(windows)]
        let mut win_lbtn_was_down = false;
        #[cfg(windows)]
        let mut win_press_start: Option<(i32, i32, Instant)> = None;
        #[cfg(windows)]
        let mut win_cached_hwnd: isize = 0;
        #[cfg(windows)]
        let mut win_cached_sf: f64 = 1.0;
        #[cfg(windows)]
        let mut win_last_sf_refresh = Instant::now() - Duration::from_secs(10);
        #[cfg(windows)]
        let mut win_last_size: (i32, i32) = (0, 0);
        #[cfg(target_os = "macos")]
        let mut mac_lbtn_was_down = false;
        #[cfg(target_os = "macos")]
        let mut mac_press_start: Option<(f64, f64, Instant)> = None;
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let mut last_near_window = false;
        #[cfg(target_os = "linux")]
        let mut linux_cursor_known = false;
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let mut unix_last_rdp_check = Instant::now() - Duration::from_secs(5);
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let mut unix_yielded_rdp = false;
        #[cfg(target_os = "linux")]
        let mut last_linux_region_spec: Option<linux_webview::LinuxInputRegionSpec> = None;
        #[cfg(target_os = "linux")]
        let mut last_linux_mon_sync = Instant::now() - Duration::from_secs(10);
        // Cache the main `WebviewWindow` handle across loop iterations so macOS avoids
        // cloning `tao::EventLoopProxy` (which locks and wakes the main `CFRunLoop`) 20–40×/sec (#161).
        let mut cached_main_win: Option<tauri::WebviewWindow> = None;

        loop {
            std::thread::sleep(Duration::from_millis(sleep_ms));

            if APP_SHUTTING_DOWN.load(Ordering::Acquire) {
                break;
            }

            if paused_guard.load(Ordering::Relaxed) {
                #[cfg(windows)]
                {
                    win_press_start = None;
                    win_lbtn_was_down = true;
                    if win_needs_win7_ulw() {
                        win7_layered::set_hover_fade(false);
                    }
                }
                #[cfg(target_os = "macos")]
                {
                    mac_press_start = None;
                    mac_lbtn_was_down = true;
                }
                sleep_ms = 120;
                continue;
            }
            #[cfg(windows)]
            if input_hook::is_windows_display_sleeping() {
                win_press_start = None;
                win_lbtn_was_down = true;
                if win_needs_win7_ulw() {
                    win7_layered::set_hover_fade(false);
                }
                sleep_ms = 500;
                continue;
            }
            #[cfg(target_os = "macos")]
            if macos_window::is_display_sleeping() {
                mac_press_start = None;
                mac_lbtn_was_down = true;
                sleep_ms = 500;
                continue;
            }
            #[cfg(target_os = "linux")]
            if input_hook::is_linux_display_sleeping() {
                sleep_ms = 500;
                continue;
            }
            if cached_main_win.is_none() {
                cached_main_win = app.get_webview_window("main");
            }
            let Some(win) = cached_main_win.as_ref() else {
                #[cfg(windows)]
                {
                    win_press_start = None;
                    win_lbtn_was_down = true;
                    win_cached_hwnd = 0;
                }
                #[cfg(target_os = "macos")]
                {
                    mac_press_start = None;
                    mac_lbtn_was_down = true;
                }
                sleep_ms = 120;
                continue;
            };
            #[cfg(windows)]
            let is_win7_ulw = win_needs_win7_ulw();
            #[cfg(not(windows))]
            let is_win7_ulw = false;

            // Resolve our HWND once and validate via user32 `IsWindow` on the hit-test thread
            // so we avoid 4+ synchronous Tauri main-UI-thread round-trips on every 25-80ms tick (#152).
            #[cfg(windows)]
            let win_our_hwnd_opt: Option<windows_sys::Win32::Foundation::HWND> = if is_win7_ulw {
                win7_layered::hwnd()
            } else {
                let cached = win_cached_hwnd as windows_sys::Win32::Foundation::HWND;
                if !cached.is_null()
                    && unsafe { windows_sys::Win32::UI::WindowsAndMessaging::IsWindow(cached) } != 0
                {
                    Some(cached)
                } else if let Ok(raw) = win.hwnd() {
                    win_cached_hwnd = raw.0 as isize;
                    Some(raw.0 as windows_sys::Win32::Foundation::HWND)
                } else {
                    win_cached_hwnd = 0;
                    None
                }
            };

            #[cfg(target_os = "macos")]
            let cached_mac_geom = if !dragging.load(Ordering::Acquire)
                && !MACOS_NATIVE_DRAG_ACTIVE.load(Ordering::Acquire)
            {
                macos_window_geom_cache()
                    .lock()
                    .ok()
                    .and_then(|g| {
                        g.get_fresh(
                            Instant::now(),
                            Duration::from_secs(MACOS_WINDOW_GEOM_CACHE_TTL_SECS),
                        )
                    })
            } else {
                None
            };

            let (sf, cached_win_rect) = {
                #[cfg(target_os = "macos")]
                if let Some(snap) = cached_mac_geom {
                    if !snap.visible {
                        mac_press_start = None;
                        mac_lbtn_was_down = true;
                        sleep_ms = 120;
                        continue;
                    }
                    (
                        snap.scale_factor,
                        Some((snap.x, snap.y, snap.w.max(1) as f64, snap.h.max(1) as f64)),
                    )
                } else {
                    let Some((visible, sf, px, py, pw, ph)) =
                        macos_window::query_main_window_geom(win)
                    else {
                        sleep_ms = 120;
                        continue;
                    };
                    if let Ok(mut g) = macos_window_geom_cache().lock() {
                        g.store_full(visible, sf, px, py, pw, ph, Instant::now());
                    }
                    if !visible {
                        mac_press_start = None;
                        mac_lbtn_was_down = true;
                        sleep_ms = 120;
                        continue;
                    }
                    (sf, Some((px, py, pw.max(1) as f64, ph.max(1) as f64)))
                }
                #[cfg(windows)]
                {
                    if is_win7_ulw {
                        if !win7_layered::is_visible() {
                            win_press_start = None;
                            win_lbtn_was_down = true;
                            win7_layered::set_hover_fade(false);
                            sleep_ms = 120;
                            continue;
                        }
                        let Some((ux, uy, uw, uh)) = win7_layered::get_rect() else {
                            continue;
                        };
                        let rw = uw.max(1);
                        let rh = uh.max(1);
                        if (rw, rh) != win_last_size
                            || win_last_sf_refresh.elapsed() >= Duration::from_secs(2)
                        {
                            win_cached_sf = win_our_hwnd_opt
                                .and_then(win_window_scale_factor_fast)
                                .or_else(|| win.scale_factor().ok())
                                .unwrap_or(win_cached_sf);
                            win_last_size = (rw, rh);
                            win_last_sf_refresh = Instant::now();
                        }
                        (win_cached_sf, Some((ux, uy, rw as f64, rh as f64)))
                    } else {
                        let Some(our_hwnd) = win_our_hwnd_opt else {
                            win_press_start = None;
                            win_lbtn_was_down = true;
                            sleep_ms = 50;
                            continue;
                        };
                        if unsafe {
                            windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible(our_hwnd)
                        } == 0
                        {
                            win_press_start = None;
                            win_lbtn_was_down = true;
                            sleep_ms = 120;
                            continue;
                        }
                        let mut rc = windows_sys::Win32::Foundation::RECT {
                            left: 0,
                            top: 0,
                            right: 0,
                            bottom: 0,
                        };
                        if unsafe {
                            windows_sys::Win32::UI::WindowsAndMessaging::GetWindowRect(
                                our_hwnd, &mut rc,
                            )
                        } == 0
                        {
                            continue;
                        }
                        let rw = (rc.right - rc.left).max(1);
                        let rh = (rc.bottom - rc.top).max(1);
                        let sf = if let Some(fast_sf) = win_window_scale_factor_fast(our_hwnd) {
                            win_cached_sf = fast_sf;
                            win_last_size = (rw, rh);
                            fast_sf
                        } else {
                            if (rw, rh) != win_last_size
                                || win_last_sf_refresh.elapsed() >= Duration::from_secs(2)
                            {
                                if let Ok(queried_sf) = win.scale_factor() {
                                    win_cached_sf = queried_sf;
                                }
                                win_last_size = (rw, rh);
                                win_last_sf_refresh = Instant::now();
                            }
                            win_cached_sf
                        };
                        (sf, Some((rc.left, rc.top, rw as f64, rh as f64)))
                    }
                }
                #[cfg(all(not(target_os = "macos"), not(windows)))]
                {
                    if !win.is_visible().unwrap_or(false) {
                        sleep_ms = 120;
                        continue;
                    }
                    (win.scale_factor().unwrap_or(1.0), None::<(i32, i32, f64, f64)>)
                }
            };

            // On Linux (X11, XWayland/WSLg, and pure Wayland), apply a native static silhouette
            // `cairo::Region` input shape instead of toggling `set_ignore_cursor_events(true/false)`
            // per cursor tick. Running this before `get_cursor_pos` guarantees transparent margins
            // pass clicks through while the cat/keyboard stay clickable even when `XQueryPointer`
            // is frozen (XWayland/WSLg) or unavailable (pure Wayland).
            #[cfg(target_os = "linux")]
            {
                if last_linux_mon_sync.elapsed() >= Duration::from_secs(2) {
                    last_linux_mon_sync = Instant::now();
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
                if let Some((_, _, raw_w, raw_h)) = linux_window_client_rect(win) {
                    let win_log_w = ((raw_w.max(1) as f64) / sf).round() as i32;
                    let win_log_h = ((raw_h.max(1) as f64) / sf).round() as i32;
                    let (locked_l, hover_fade_mode_l, layout_l, scale_l, is_2d_stage_l) = {
                        let s = settings.lock().unwrap();
                        let layout: &'static str = match s.keyboard_layout.as_str() {
                            "108" => "108",
                            "98" => "98",
                            _ => "65",
                        };
                        let hf_mode: &'static str = match s.hover_fade_mode.as_str() {
                            "ctrl" => "ctrl",
                            "locked" => "locked",
                            _ => "off",
                        };
                        let use_2d = s.render_mode == "2d" || s.cat_breed == "dafeiyu";
                        (
                            s.click_through_locked,
                            hf_mode,
                            layout,
                            s.scale.clamp(0.20, 1.50),
                            use_2d,
                        )
                    };
                    let alt_override_l = input_hook::is_alt_pressed();
                    let effective_locked_l = locked_l && !alt_override_l;
                    let is_drag_l = dragging.load(Ordering::Relaxed);
                    let is_menu_l = menu_open.load(Ordering::Relaxed);
                    let is_banner_l = update_banner_open.load(Ordering::Relaxed);
                    let is_treat_l = treat_active.load(Ordering::Relaxed);
                    let is_fishing_l = fishing_active.load(Ordering::Relaxed);
                    let picker_l = *tail_picker_bounds.lock().unwrap();
                    let ctrl_click_through_l = should_linux_ctrl_click_through(
                        hover_fade_mode_l,
                        !linux_cursor_known || last_near_window || last_inside_pet || last_hover_fade,
                        alt_override_l,
                        input_hook::is_ctrl_pressed(),
                        is_drag_l
                            || is_menu_l
                            || is_banner_l
                            || is_treat_l
                            || is_fishing_l
                            || picker_l.is_some(),
                    );
                    let peek_l: &'static str = peek_edge_state
                        .lock()
                        .map(|g| match g.as_str() {
                            "left" => "left",
                            "right" => "right",
                            _ => "none",
                        })
                        .unwrap_or("none");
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
                        f64::from(raw_w.max(1)),
                        f64::from(raw_h.max(1)),
                    );
                    let base_stage_phys_w =
                        (f64::from(raw_w.max(1)) - f64::from(ins_phys.left + ins_phys.right))
                            .max(1.0);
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
                    let picker_rects = picker_l.map(|b| {
                        [
                            shift_rect(linux_webview::norm_box_to_logical_rect(
                                b.toolbar,
                                stage_log_w,
                                stage_log_h,
                            )),
                            shift_rect(linux_webview::norm_box_to_logical_rect(
                                b.keyboard,
                                stage_log_w,
                                stage_log_h,
                            )),
                            shift_rect(linux_webview::norm_box_to_logical_rect(
                                b.close_button,
                                stage_log_w,
                                stage_log_h,
                            )),
                        ]
                    });
                    let spec = linux_webview::LinuxInputRegionSpec {
                        win_log_w,
                        win_log_h,
                        full_capture: is_drag_l || is_treat_l || is_fishing_l,
                        locked: (effective_locked_l || ctrl_click_through_l) && !(is_treat_l || is_fishing_l),
                        layout: layout_l,
                        scale_millis: (scale_l * 1000.0).round() as u16,
                        peek_edge: peek_l,
                        banner_open: is_banner_l,
                        top_offset_log,
                        left_offset_log,
                        right_offset_log,
                        is_2d_stage: is_2d_stage_l,
                        picker_rects,
                    };
                    if last_linux_region_spec.as_ref() != Some(&spec) {
                        let shape = linux_webview::build_linux_input_region_shape(&spec);
                        last_linux_region_spec = Some(spec);
                        let app_for_shape = app.clone();
                        let _ = app.run_on_main_thread(move || {
                            if let Some(w) = app_for_shape.get_webview_window("main") {
                                linux_webview::apply_input_region(&w, &shape);
                            }
                        });
                    }
                }
            }

            #[cfg(target_os = "macos")]
            let (mac_idle_skip_poll, mac_idle_sleep_ms) = {
                let active_interaction = mac_press_start.is_some()
                    || mac_lbtn_was_down
                    || dragging.load(Ordering::Acquire)
                    || MACOS_NATIVE_DRAG_ACTIVE.load(Ordering::Acquire)
                    || menu_open.load(Ordering::Relaxed)
                    || update_banner_open.load(Ordering::Relaxed)
                    || treat_active.load(Ordering::Relaxed)
                    || fishing_active.load(Ordering::Relaxed)
                    || input_hook::is_alt_pressed()
                    || last_hover_fade
                    || tail_picker_bounds.lock().map(|g| g.is_some()).unwrap_or(false);
                let idle_secs = input_hook::macos_hook::seconds_since_last_input();
                macos_hit_test_idle_plan(
                    idle_secs,
                    last_cursor.0 != i32::MIN,
                    last_near_window,
                    active_interaction,
                )
            };
            #[cfg(not(target_os = "macos"))]
            let (mac_idle_skip_poll, mac_idle_sleep_ms) = (false, 0u64);

            let (cx, cy) = if mac_idle_skip_poll {
                last_cursor
            } else {
                let Some(pos) = get_cursor_pos(sf) else {
                    continue;
                };
                pos
            };

            let (win_x, win_y, w, h) = if let Some(rect) = cached_win_rect {
                rect
            } else {
                #[cfg(target_os = "linux")]
                {
                    let Some((lx, ly, lw, lh)) = linux_window_client_rect(win) else {
                        continue;
                    };
                    (lx, ly, lw.max(1) as f64, lh.max(1) as f64)
                }
                #[cfg(not(target_os = "linux"))]
                {
                    let Ok(pos) = win.outer_position() else {
                        continue;
                    };
                    let Ok(size) = win.outer_size() else {
                        continue;
                    };
                    (pos.x, pos.y, size.width.max(1) as f64, size.height.max(1) as f64)
                }
            };
            // The transparent handover stage and top/left/right bubble headroom aprons must not
            // stretch the original hit silhouettes or capture desktop clicks above/beside the cat.
            let ins = bubble_headroom::sanitize_insets_for_window(
                bubble_headroom::insets_phys(&app),
                w,
                h,
            );
            let pet_x = win_x + ins.left;
            let pet_y = win_y + ins.top;
            let w = handover_stage::hit_width(
                &app,
                sf,
                (w - f64::from(ins.left + ins.right)).max(1.0),
            );
            let h = (h - f64::from(ins.top)).max(1.0);
            let rx = (cx - pet_x) as f64 / w;
            let ry = (cy - pet_y) as f64 / h;
            let inside = rx >= 0.0 && rx <= 1.0 && ry >= 0.0 && ry <= 1.0;
            let (
                locked,
                hover_fade_mode,
                always_on_top,
                yield_on_fullscreen,
                layout_str,
                cur_scale,
                is_2d_stage,
                eye_gaze_is_window,
            ) = {
                let s = settings.lock().unwrap();
                let layout = match s.keyboard_layout.as_str() {
                    "108" => "108",
                    "98" => "98",
                    _ => "65",
                };
                let hf_mode: &'static str = match s.hover_fade_mode.as_str() {
                    "ctrl" => "ctrl",
                    "locked" => "locked",
                    _ => "off",
                };
                let use_2d = is_win7_ulw || s.render_mode == "2d" || s.cat_breed == "dafeiyu";
                (
                    s.click_through_locked,
                    hf_mode,
                    s.always_on_top,
                    s.yield_on_fullscreen,
                    layout,
                    s.scale.clamp(0.20, 1.50),
                    use_2d,
                    s.eye_gaze_mode == "window",
                )
            };
            #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
            let _ = (always_on_top, yield_on_fullscreen);
            #[cfg(target_os = "macos")]
            let _ = yield_on_fullscreen;

            let is_menu = menu_open.load(Ordering::Relaxed);
            let picker_bounds = *tail_picker_bounds.lock().unwrap();
            #[cfg(windows)]
            let is_drag =
                dragging.load(Ordering::Acquire) || WIN_NATIVE_DRAG_ACTIVE.load(Ordering::Acquire);
            #[cfg(target_os = "macos")]
            let is_drag =
                dragging.load(Ordering::Acquire) || MACOS_NATIVE_DRAG_ACTIVE.load(Ordering::Acquire);
            #[cfg(all(not(windows), not(target_os = "macos")))]
            let is_drag = dragging.load(Ordering::Relaxed);
            let is_banner = update_banner_open.load(Ordering::Relaxed);
            let is_treat = treat_active.load(Ordering::Relaxed);
            let is_fishing = fishing_active.load(Ordering::Relaxed);

            // Continuous ADR-0096-style Windows Z-order guard with #40 yield & D3D exclusive safety:
            // - Always yields safely below true Direct3D/Vulkan exclusive-fullscreen games
            //   (`QUNS_RUNNING_D3D_FULL_SCREEN`) on the same monitor so repeated `HWND_TOPMOST`
            //   battles never break exclusive swapchains or trigger stutter / DXGI device-lost crashes.
            // - Yields below fullscreen Remote Desktop (`mstsc.exe`, etc.), fullscreen apps (when
            //   `yield_on_fullscreen` is enabled), visible Windows 10/11 system flyouts, and
            //   overlapping topmost notification toasts without hiding the pet.
            // - Restores `HWND_TOPMOST` promptly once the exclusive game / Remote Desktop / flyout closes.
            // - Throttles `EnumWindows` and strictly caps per-HWND `SetWindowPos(HWND_TOPMOST)`
            //   retries during active borderless games / heavy GPU apps to prevent Z-order fighting.
            #[cfg(windows)]
            if always_on_top && !is_menu && picker_bounds.is_none() && !is_drag {
                let fg_raw = win_foreground_hwnd();
                let fg_id = fg_raw as isize;
                zorder_guard.on_foreground_observed(fg_id);
                let heavy_gpu_now = game_detect::is_heavy_gpu_app_active();
                let need_check = zorder_guard
                    .should_run_guard_tick(last_topmost_check.elapsed(), heavy_gpu_now);
                if need_check {
                    last_topmost_check = Instant::now();
                    if let Some(our_hwnd) = win_our_hwnd_opt {
                        if !win_is_iconic(our_hwnd) {
                            let fg_check =
                                win_detect_fg_yield_action(our_hwnd, fg_raw, yield_on_fullscreen);
                            let fg_yield_active = fg_check.decision != WinFgYieldDecision::None;
                            let our_is_topmost = win_is_topmost(our_hwnd);
                            let lost_topmost = !zorder_guard.yielded_notopmost && !our_is_topmost;
                            let run_enum = zorder_guard.should_run_enum_scan(
                                heavy_gpu_now,
                                fg_yield_active,
                                lost_topmost,
                                last_enum_check.elapsed(),
                                last_topmost_reassert.elapsed(),
                            );
                            zorder_guard.fg_just_changed = false;

                            let yield_res = match fg_check.decision {
                                WinFgYieldDecision::DemoteD3dExclusive => WinYieldScanResult {
                                    action: WinYieldAction::DemoteBehind {
                                        target: fg_id,
                                        from_fg: true,
                                        is_d3d_exclusive: true,
                                    },
                                    fg_above_our: false,
                                },
                                WinFgYieldDecision::DemoteFullscreenOrRdp => WinYieldScanResult {
                                    action: WinYieldAction::DemoteBehind {
                                        target: fg_id,
                                        from_fg: true,
                                        is_d3d_exclusive: false,
                                    },
                                    fg_above_our: false,
                                },
                                WinFgYieldDecision::None => {
                                    if run_enum {
                                        last_enum_check = Instant::now();
                                        win_scan_yield_windows(
                                            our_hwnd,
                                            fg_raw,
                                            &fg_check,
                                            heavy_gpu_now,
                                        )
                                    } else {
                                        WinYieldScanResult {
                                            action: WinYieldAction::None,
                                            fg_above_our: false,
                                        }
                                    }
                                }
                            };

                            match yield_res.action {
                                WinYieldAction::DemoteBehind {
                                    target: target_raw,
                                    from_fg,
                                    is_d3d_exclusive,
                                } => {
                                    zorder_guard.reassert_attempts = 0;
                                    zorder_guard.pending_verify = false;
                                    let needs_demote = should_issue_demote(
                                        zorder_guard.yielded_notopmost,
                                        zorder_guard.yielded_target_hwnd,
                                        target_raw,
                                        our_is_topmost,
                                        is_d3d_exclusive,
                                        last_demote_at.elapsed(),
                                    );
                                    zorder_guard.yielded_notopmost = true;
                                    zorder_guard.yielded_by_fg = from_fg;
                                    zorder_guard.yielded_d3d_exclusive = is_d3d_exclusive;
                                    zorder_guard.yielded_target_hwnd = target_raw;
                                    if needs_demote {
                                        last_demote_at = Instant::now();
                                        if is_win7_ulw {
                                            win7_layered::set_always_on_top(false);
                                            win_place_below_hwnd(
                                                our_hwnd,
                                                target_raw as windows_sys::Win32::Foundation::HWND,
                                                true,
                                            );
                                        } else {
                                            let app_for_yield = app.clone();
                                            let _ = app.run_on_main_thread(move || {
                                                if let Some(w) =
                                                    app_for_yield.get_webview_window("main")
                                                {
                                                    if let Ok(h) = w.hwnd() {
                                                        win_place_below_hwnd(
                                                            h.0 as windows_sys::Win32::Foundation::HWND,
                                                            target_raw
                                                                as windows_sys::Win32::Foundation::HWND,
                                                            true,
                                                        );
                                                    }
                                                }
                                            });
                                        }
                                    }
                                }
                                WinYieldAction::PlaceBelowTopmost(target_raw) => {
                                    zorder_guard.pending_verify = false;
                                    if !heavy_gpu_now {
                                        zorder_guard.reassert_attempts = 0;
                                    }
                                    if is_win7_ulw {
                                        win_place_below_hwnd(
                                            our_hwnd,
                                            target_raw as windows_sys::Win32::Foundation::HWND,
                                            false,
                                        );
                                    } else {
                                        let app_for_yield = app.clone();
                                        let _ = app.run_on_main_thread(move || {
                                            if let Some(w) =
                                                app_for_yield.get_webview_window("main")
                                            {
                                                if let Ok(h) = w.hwnd() {
                                                    win_place_below_hwnd(
                                                        h.0 as windows_sys::Win32::Foundation::HWND,
                                                        target_raw
                                                            as windows_sys::Win32::Foundation::HWND,
                                                        false,
                                                    );
                                                }
                                            }
                                        });
                                    }
                                }
                                WinYieldAction::HoldBelow => {
                                    zorder_guard.pending_verify = false;
                                    if !heavy_gpu_now {
                                        zorder_guard.reassert_attempts = 0;
                                    }
                                }
                                WinYieldAction::None => {
                                    if zorder_guard.yielded_notopmost && run_enum {
                                        zorder_guard.clear_yield();
                                        zorder_guard.reassert_attempts = 0;
                                        if is_win7_ulw {
                                            win7_layered::set_always_on_top(true);
                                        } else {
                                            let app_for_top = app.clone();
                                            let _ = app.run_on_main_thread(move || {
                                                if let Some(w) =
                                                    app_for_top.get_webview_window("main")
                                                {
                                                    if w.is_visible().unwrap_or(false) {
                                                        win_gentle_reassert_topmost(&w);
                                                    }
                                                }
                                            });
                                        }
                                        last_topmost_reassert = Instant::now();
                                    } else if !zorder_guard.yielded_notopmost {
                                        let fg_above =
                                            !lost_topmost && run_enum && yield_res.fg_above_our;

                                        if !lost_topmost && !fg_above {
                                            if run_enum {
                                                zorder_guard.on_enum_clean_topmost(
                                                    heavy_gpu_now,
                                                    last_topmost_reassert.elapsed(),
                                                );
                                            }
                                        } else if run_enum
                                            && zorder_guard.can_reassert_now(
                                                lost_topmost,
                                                heavy_gpu_now,
                                                last_topmost_reassert.elapsed(),
                                            )
                                        {
                                            if is_win7_ulw {
                                                win7_layered::reassert_topmost();
                                            } else {
                                                let app_for_top = app.clone();
                                                let _ = app.run_on_main_thread(move || {
                                                    if let Some(w) =
                                                        app_for_top.get_webview_window("main")
                                                    {
                                                        if w.is_visible().unwrap_or(false) {
                                                            win_gentle_reassert_topmost(&w);
                                                        }
                                                    }
                                                });
                                            }
                                            last_topmost_reassert = Instant::now();
                                            zorder_guard.record_reassert(heavy_gpu_now);
                                        } else if run_enum
                                            && zorder_guard.reassert_attempts
                                                >= WinZOrderGuardState::max_reassert_attempts(
                                                    heavy_gpu_now,
                                                )
                                        {
                                            zorder_guard.pending_verify = false;
                                        }
                                    }
                                }
                            }
                        } else {
                            zorder_guard.fg_just_changed = false;
                        }
                    } else {
                        zorder_guard.fg_just_changed = false;
                    }
                }
            } else {
                zorder_guard.on_guard_suspended(always_on_top);
            }
            // Cross-platform #40 Remote Desktop & exclusive/fullscreen Metal game yield for macOS:
            // temporarily drop from `NSStatusWindowLevel` to `NSNormalWindowLevel` while a Remote
            // Desktop client or fullscreen game is frontmost, then restore promptly.
            #[cfg(target_os = "macos")]
            if always_on_top && !is_menu && picker_bounds.is_none() && !is_drag {
                if unix_last_rdp_check.elapsed() >= Duration::from_millis(450) {
                    unix_last_rdp_check = Instant::now();
                    let should_yield = macos_window::frontmost_is_remote_desktop()
                        || macos_window::frontmost_is_fullscreen_game();
                    if should_yield != unix_yielded_rdp {
                        unix_yielded_rdp = should_yield;
                        macos_window::set_yielded_below_remote_desktop(win, should_yield);
                    }
                }
            } else if !always_on_top && unix_yielded_rdp {
                unix_yielded_rdp = false;
                macos_window::set_yielded_below_remote_desktop(win, false);
            }
            // Cross-platform #40 Remote Desktop & fullscreen game yield for Linux X11: yield
            // beneath fullscreen Remote Desktop sessions, active fullscreen games (enabling
            // compositor unredirect / direct scanout), or any fullscreen app when opted in.
            #[cfg(target_os = "linux")]
            if always_on_top && !is_menu && picker_bounds.is_none() && !is_drag {
                if unix_last_rdp_check.elapsed() >= Duration::from_millis(450) {
                    unix_last_rdp_check = Instant::now();
                    let should_yield = input_hook::linux_hook::query_active_window_fullscreen_wm_class()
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
            let alt_override = input_hook::is_alt_pressed();
            let effective_locked = locked && !alt_override;

            // Map window-relative (rx, ry) into exact pet-local (pet_rx, pet_ry):
            // - In 2D mode (and Win7 ULW), when the window hits a min floor larger than `base * scale`,
            //   `catEngine.ts` anchors the pet bottom-right (`offsetX = cw - drawW`, `offsetY = ch - drawH`).
            // - In 3D mode, `catEngine3d.ts` always frames the pet centered across the full `#pet-stage`.
            let (bw, bh) = base_dimensions(layout_str);
            let win_log_w = (w / sf).max(1.0);
            let win_log_h = (h / sf).max(1.0);
            let (pet_rx, pet_ry) = if is_2d_stage {
                let pet_w_frac = ((bw * cur_scale) / win_log_w).clamp(0.05, 1.0);
                let pet_h_frac = ((bh * cur_scale) / win_log_h).clamp(0.05, 1.0);
                let pet_x0 = 1.0 - pet_w_frac;
                let pet_y0 = 1.0 - pet_h_frac;
                ((rx - pet_x0) / pet_w_frac, (ry - pet_y0) / pet_h_frac)
            } else {
                (rx, ry)
            };
            let inside_pet = pet_rx >= 0.0 && pet_rx <= 1.0 && pet_ry >= 0.0 && pet_ry <= 1.0;

            let cur_peek = peek_edge_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "none".to_string());
            let inside_pet_area = if cur_peek == "left" || cur_peek == "right" {
                inside
            } else {
                inside_pet
            };
            let ctrl_pressed = if hover_fade_mode != "off" {
                input_hook::is_ctrl_pressed()
            } else {
                false
            };
            #[cfg(windows)]
            let pointer_press_armed = win_press_start.is_some();
            #[cfg(target_os = "macos")]
            let pointer_press_armed = mac_press_start.is_some();
            #[cfg(all(not(windows), not(target_os = "macos")))]
            let pointer_press_armed = false;
            let hover_fade_suppressed = is_drag
                || pointer_press_armed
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

            let (over_interactive, raw_over_cat) = if cur_peek == "left" || cur_peek == "right" {
                if inside {
                    is_over_interactive_silhouette(rx, ry, layout_str, &cur_peek)
                } else {
                    (false, false)
                }
            } else if inside_pet {
                is_over_interactive_silhouette(pet_rx, pet_ry, layout_str, &cur_peek)
            } else {
                (false, false)
            };
            #[cfg(target_os = "linux")]
            let _ = over_interactive;
            // While click-through is locked (and Alt is not held) or hover-peek fade is active,
            // suppress petting hover so users aren't misled by squinting eyes during pass-through.
            let over_cat = if effective_locked || hover_fade_active {
                false
            } else {
                raw_over_cat
            };

            #[cfg(windows)]
            if is_win7_ulw {
                win7_layered::set_over_cat(over_cat);
                win7_layered::set_hover_fade(hover_fade_active);
            }

            #[cfg(not(target_os = "linux"))]
            let over_banner = is_banner && inside && ry <= banner_hit_ry_limit(win_log_h);
            // The picker lives inside the pet window, unlike the separate side menu.
            #[cfg(not(target_os = "linux"))]
            let over_tail_picker =
                inside && tail_picker_captures_cursor(picker_bounds, rx, ry, !is_win7_ulw);

            // Windows unfocused / swallowed-mousedown drag fallback (#87, #26):
            // 1. Keep `WS_EX_TRANSPARENT` cleared while the user is holding the primary button
            //    after pressing over the interactive pet silhouette (eliminates fast-drag edge
            //    cutoff before JS reaches the 4px threshold).
            // 2. If WebView2 drops/delays `mousedown` (e.g. unfocused `focus:false` borderless
            //    window on Win11 25H2/26H2), launch the native 120Hz Windows drag loop directly
            //    once the pointer moves >= 6px while still confirming via `WindowFromPoint` that
            //    the initial press landed on our own pet window (never hijacking overlapping apps).
            #[cfg(windows)]
            let win_drag_armed = {
                let lbtn = input_hook::win_async_primary_button_down()
                    || input_hook::win_hook_left_button_down();
                if is_drag
                    || is_win7_ulw
                    || effective_locked
                    || hover_fade_active
                    || is_menu
                    || is_banner
                    || is_treat
                    || is_fishing
                    || picker_bounds.is_some()
                {
                    win_press_start = None;
                } else if !win_lbtn_was_down && lbtn {
                    let hit_pet = if over_interactive {
                        win_our_hwnd_opt
                            .map(|h| win_point_belongs_to_pet(cx, cy, h))
                            .unwrap_or(false)
                    } else {
                        false
                    };
                    win_press_start = if hit_pet {
                        Some((cx, cy, Instant::now()))
                    } else {
                        None
                    };
                } else if lbtn {
                    if let Some((px, py, pressed_at)) = win_press_start {
                        if !dragging.load(Ordering::Acquire)
                            && !WIN_NATIVE_DRAG_ACTIVE.load(Ordering::Acquire)
                        {
                            let dist = ((cx - px) as f64).hypot((cy - py) as f64);
                            if (dist >= 6.0 && pressed_at.elapsed() >= Duration::from_millis(45))
                                || dist >= 10.0
                            {
                                win_press_start = None;
                                let app_for_drag = app.clone();
                                std::thread::spawn(move || {
                                    let _ = run_windows_native_drag(app_for_drag, Some((px, py)));
                                });
                            }
                        } else {
                            win_press_start = None;
                        }
                    }
                } else {
                    // Unfocused WebView2 quick-tap fallback: if the user pressed & released quickly
                    // (< 6px, <= 320ms) over our pet window without starting a drag, notify JS so
                    // nose boop & tail poke NEVER get swallowed by an unfocused focus:false window!
                    if let Some((px, py, pressed_at)) = win_press_start.take() {
                        if !dragging.load(Ordering::Acquire)
                            && !WIN_NATIVE_DRAG_ACTIVE.load(Ordering::Acquire)
                            && pressed_at.elapsed() <= Duration::from_millis(320)
                        {
                            let dist = ((cx - px) as f64).hypot((cy - py) as f64);
                            if dist < 6.0 {
                                let client_x = (px - win_x) as f64 / sf.max(0.1);
                                let client_y = (py - win_y) as f64 / sf.max(0.1);
                                let _ = app.emit_to(
                                    "main",
                                    "kuro-native-tap",
                                    serde_json::json!({
                                        "clientX": client_x,
                                        "clientY": client_y,
                                    }),
                                );
                            }
                        }
                    }
                }
                win_lbtn_was_down = lbtn;
                win_press_start.is_some()
            };
            #[cfg(not(windows))]
            let win_drag_armed = false;

            #[cfg(not(target_os = "linux"))]
            let should_ignore = if is_drag
                || win_drag_armed
                || over_banner
                || over_tail_picker
                || is_treat
                || is_fishing
            {
                false
            } else if effective_locked || hover_fade_active {
                true
            } else if is_win7_ulw {
                false
            } else {
                !over_interactive
            };

            #[cfg(not(target_os = "linux"))]
            if last_ignore != Some(should_ignore) {
                #[cfg(windows)]
                if is_win7_ulw {
                    win7_layered::set_click_through(should_ignore);
                } else {
                    let _ = win.set_ignore_cursor_events(should_ignore);
                }
                #[cfg(not(windows))]
                {
                    let _ = win.set_ignore_cursor_events(should_ignore);
                }
                last_ignore = Some(should_ignore);
                #[cfg(windows)]
                {
                    drift_ticks = 0;
                }
            } else {
                // Self-heal Windows WS_EX_TRANSPARENT if DWM / Wallpaper Engine / Show-Desktop drifted it
                #[cfg(windows)]
                if inside || last_drift_check.elapsed() >= Duration::from_millis(250) {
                    last_drift_check = Instant::now();
                    let actual_opt = if is_win7_ulw {
                        win7_layered::is_click_through()
                    } else {
                        win_our_hwnd_opt.and_then(win_is_click_through_hwnd)
                    };
                    if let Some(actual_transparent) = actual_opt {
                        if actual_transparent != should_ignore {
                            drift_ticks = drift_ticks.saturating_add(1);
                            if drift_ticks >= 3 {
                                if is_win7_ulw {
                                    win7_layered::set_click_through(should_ignore);
                                } else {
                                    win_force_click_through(win, should_ignore);
                                    let _ = win.set_ignore_cursor_events(should_ignore);
                                }
                                drift_ticks = 0;
                            }
                        } else {
                            drift_ticks = 0;
                        }
                    }
                }
            }

            // macOS unfocused first-click drag & quick-tap fallback (#59, non-focusable main parity):
            // Under ActivationPolicy::Accessory + set_focusable(false), WKWebView may swallow or
            // delay the first left-mouse press when another app is active. Detect drags (>= 4pt)
            // and quick taps (< 6pt, <= 320ms) directly via CoreGraphics after confirming the press
            // landed on KuroCat's own window (`point_belongs_to_pet`), matching Windows parity.
            #[cfg(target_os = "macos")]
            if !mac_idle_skip_poll {
                let lbtn = input_hook::macos_hook::is_left_mouse_down();
                if is_drag
                    || effective_locked
                    || hover_fade_active
                    || is_menu
                    || is_banner
                    || is_treat
                    || is_fishing
                    || picker_bounds.is_some()
                {
                    mac_press_start = None;
                } else if !mac_lbtn_was_down && lbtn {
                    mac_press_start = if over_interactive {
                        input_hook::macos_hook::cursor_pos_points()
                            .filter(|&(px, py)| macos_window::point_belongs_to_pet(px, py))
                            .map(|(px, py)| (px, py, Instant::now()))
                    } else {
                        None
                    };
                } else if lbtn {
                    if let Some((px, py, _pressed_at)) = mac_press_start {
                        if !dragging.load(Ordering::Acquire)
                            && !MACOS_NATIVE_DRAG_ACTIVE.load(Ordering::Acquire)
                        {
                            if let Some((cur_x, cur_y)) = input_hook::macos_hook::cursor_pos_points()
                            {
                                if (cur_x - px).hypot(cur_y - py) >= 4.0 {
                                    mac_press_start = None;
                                    let app_for_drag = app.clone();
                                    std::thread::spawn(move || {
                                        let _ = run_macos_native_drag(app_for_drag, Some((px, py)));
                                    });
                                }
                            }
                        } else {
                            mac_press_start = None;
                        }
                    }
                } else if let Some((px, py, pressed_at)) = mac_press_start.take() {
                    if !dragging.load(Ordering::Acquire)
                        && !MACOS_NATIVE_DRAG_ACTIVE.load(Ordering::Acquire)
                        && pressed_at.elapsed() <= Duration::from_millis(320)
                    {
                        let (cur_x, cur_y) = input_hook::macos_hook::cursor_pos_points()
                            .unwrap_or((px, py));
                        if (cur_x - px).hypot(cur_y - py) < 6.0 {
                            let inv_sf = 1.0 / sf.max(0.1);
                            let client_x = px - (win_x as f64 * inv_sf);
                            let client_y = py - (win_y as f64 * inv_sf);
                            let _ = app.emit_to(
                                "main",
                                "kuro-native-tap",
                                serde_json::json!({
                                    "clientX": client_x,
                                    "clientY": client_y,
                                }),
                            );
                        }
                    }
                }
                mac_lbtn_was_down = lbtn;
            }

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
                Duration::from_millis(90)
            } else {
                Duration::from_millis(45)
            };
            let gap_elapsed = last_cursor_emit.elapsed() >= min_emit_gap;
            let near_local_gaze = (pet_rx - 0.5).hypot(pet_ry - 0.42) <= 0.95;
            let has_recent_global_mouse = input_hook::has_recent_global_mouse_emit(1_500);

            #[cfg(target_os = "linux")]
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

            // Adaptive polling interval: fast 25ms near/over pet window, low-overhead 50-80ms elsewhere,
            // and 180-300ms idle backoff on macOS when cursor is away and input is quiet (#161).
            let near_window = rx >= -0.15 && rx <= 1.15 && ry >= -0.15 && ry <= 1.15;
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            {
                last_near_window = near_window;
            }
            #[cfg(target_os = "linux")]
            {
                linux_cursor_known = true;
            }
            #[cfg(target_os = "macos")]
            let mac_drag_armed = mac_press_start.is_some();
            #[cfg(not(target_os = "macos"))]
            let mac_drag_armed = false;
            sleep_ms = if mac_drag_armed || win_drag_armed {
                12
            } else if near_window
                || is_drag
                || is_menu
                || picker_bounds.is_some()
                || alt_override
                || hover_fade_active
            {
                25
            } else if mac_idle_skip_poll && mac_idle_sleep_ms > 0 {
                mac_idle_sleep_ms
            } else if game_now {
                80
            } else {
                50
            };
        }
    });
}

#[cfg(windows)]
fn win_needs_win7_ulw() -> bool {
    use std::sync::OnceLock;
    static NEEDS_ULW: OnceLock<bool> = OnceLock::new();
    *NEEDS_ULW.get_or_init(|| {
        for var in ["KUROCAT_WIN7_ULW", "KUROCAT_WIN7_MASK"] {
            if let Ok(v) = std::env::var(var) {
                let t = v.trim();
                if t == "1" || t.eq_ignore_ascii_case("true") {
                    return true;
                }
                if t == "0" || t.eq_ignore_ascii_case("false") {
                    return false;
                }
            }
        }
        // Query real OS version via ntdll!RtlGetVersion (immune to compatibility manifest lies).
        // Windows 7 = 6.1, Windows 8 = 6.2, Windows 8.1 = 6.3, Windows 10/11 = 10.0+.
        #[repr(C)]
        struct RtlOsVersionInfoW {
            dw_os_version_info_size: u32,
            dw_major_version: u32,
            dw_minor_version: u32,
            dw_build_number: u32,
            dw_platform_id: u32,
            sz_csd_version: [u16; 128],
        }
        #[link(name = "ntdll")]
        extern "system" {
            fn RtlGetVersion(lpVersionInformation: *mut RtlOsVersionInfoW) -> i32;
        }
        unsafe {
            let mut info: RtlOsVersionInfoW = std::mem::zeroed();
            info.dw_os_version_info_size = std::mem::size_of::<RtlOsVersionInfoW>() as u32;
            if RtlGetVersion(&mut info) == 0 {
                return info.dw_major_version < 10;
            }
        }
        false
    })
}

/// Build a rounded GDI HRGN from `[left, top, right, bottom, corner_radius_px]` tuples
/// for on-demand DOM overlays (`#context-menu` and `#update-toast`) on Windows 7/8.
#[cfg(windows)]
fn build_rounded_overlay_hrgn(rects: &[i32]) -> windows_sys::Win32::Graphics::Gdi::HRGN {
    use windows_sys::Win32::Graphics::Gdi::{
        CombineRgn, CreateRoundRectRgn, DeleteObject, HRGN, RGN_OR,
    };

    let mut final_rgn: HRGN = std::ptr::null_mut();
    for chunk in rects.chunks_exact(5) {
        let (l, t, r, b, radius) = (chunk[0], chunk[1], chunk[2], chunk[3], chunk[4]);
        if r <= l || b <= t {
            continue;
        }
        let w = r - l;
        let h = b - t;
        let diam = (radius.max(0) * 2).min(w).min(h);
        unsafe {
            let ov = CreateRoundRectRgn(l, t, r + 1, b + 1, diam, diam);
            if ov.is_null() {
                continue;
            }
            if final_rgn.is_null() {
                final_rgn = ov;
            } else {
                CombineRgn(final_rgn, final_rgn, ov, RGN_OR);
                DeleteObject(ov as _);
            }
        }
    }
    final_rgn
}

#[tauri::command]
fn is_win7_ulw_mode() -> bool {
    #[cfg(windows)]
    {
        return win_needs_win7_ulw();
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[tauri::command]
fn win7_present_frame(request: tauri::ipc::Request<'_>) {
    #[cfg(windows)]
    {
        if !win_needs_win7_ulw() {
            return;
        }
        let w = request
            .headers()
            .get("x-w")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(0);
        let h = request
            .headers()
            .get("x-h")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(0);
        if w == 0 || h == 0 || w > 4096 || h > 4096 {
            return;
        }
        if let tauri::ipc::InvokeBody::Raw(bytes) = request.body() {
            win7_layered::submit_rgba_frame(w, h, bytes);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = request;
    }
}

#[tauri::command]
fn win7_sync_overlay(window: tauri::WebviewWindow, rects: Vec<i32>, focus_menu: bool) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Graphics::Gdi::{DeleteObject, SetWindowRgn};
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SetForegroundWindow, SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOSIZE,
            SWP_NOZORDER,
        };
        if !win_needs_win7_ulw() {
            return;
        }
        let Ok(raw_hwnd) = window.hwnd() else {
            return;
        };
        let main_hwnd = raw_hwnd.0 as windows_sys::Win32::Foundation::HWND;

        let rgn = build_rounded_overlay_hrgn(&rects);
        if rgn.is_null() {
            win7_layered::set_overlay_active(false);
            unsafe {
                let _ = SetWindowRgn(main_hwnd, std::ptr::null_mut(), 0);
                let _ = SetWindowPos(
                    main_hwnd,
                    std::ptr::null_mut(),
                    WIN7_OFFSCREEN_PARK_POS,
                    WIN7_OFFSCREEN_PARK_POS,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                );
            }
            return;
        }

        // Ensure WebView2 overlay HWND is opaque & clickable on Win7 (no WS_EX_LAYERED/TRANSPARENT)
        win_force_click_through(&window, false);
        let Some((ux, uy, _, _)) = win7_layered::get_rect() else {
            unsafe {
                DeleteObject(rgn as _);
            }
            return;
        };
        win7_layered::set_overlay_active(true);
        unsafe {
            if SetWindowRgn(main_hwnd, rgn, 1) == 0 {
                DeleteObject(rgn as _);
            }
            let flags = if focus_menu {
                SWP_NOSIZE
            } else {
                SWP_NOSIZE | SWP_NOACTIVATE
            };
            let _ = SetWindowPos(main_hwnd, HWND_TOPMOST, ux, uy, 0, 0, flags);
            if focus_menu {
                let _ = SetForegroundWindow(main_hwnd);
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (window, rects, focus_menu);
    }
}

#[cfg(windows)]
fn win_elevated_webview2_user_data_folder(
    local_app_data: Option<&std::path::Path>,
    exe_dir: &std::path::Path,
) -> std::path::PathBuf {
    local_app_data
        .map(|base| base.join("com.kurocat.pet").join("EBWebView-Admin"))
        .unwrap_or_else(|| exe_dir.join("WebView2Data-Admin"))
}

#[cfg(windows)]
fn win_configure_local_webview2_runtime() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Some(dir) = exe.parent() else {
        return;
    };
    let mut found_local_rt = false;
    if std::env::var_os("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER").is_none() {
        for candidate in ["WebView2Runtime", "WebView2"] {
            let rt = dir.join(candidate);
            if rt.join("msedgewebview2.exe").is_file() {
                std::env::set_var("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", &rt);
                found_local_rt = true;
                break;
            }
        }
    }
    // Isolate Fixed-Version WebView2 (v109 for Win7) user data folder so it never collides
    // with a newer system WebView2 (Chromium 13x/14x) profile when tested or co-installed.
    if (found_local_rt || cfg!(feature = "win7"))
        && std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none()
    {
        let udf = std::env::var_os("LOCALAPPDATA")
            .map(std::path::PathBuf::from)
            .map(|base| base.join("KuroCat").join("EBWebView-Win7"))
            .unwrap_or_else(|| dir.join("WebView2Data"));
        let _ = std::fs::create_dir_all(&udf);
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &udf);
    } else if win_is_elevated() && std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none() {
        // Isolate elevated (High-integrity) WebView2 from the standard (Medium-integrity)
        // `EBWebView` profile so "Restart as Administrator" can never hit WebView2's cross-
        // integrity `E_ACCESSDENIED` / `ERROR_INVALID_STATE` lock conflict while the previous
        // non-elevated `msedgewebview2.exe` is still flushing disk (#98).
        let local_app_data = std::env::var_os("LOCALAPPDATA").map(std::path::PathBuf::from);
        let udf = win_elevated_webview2_user_data_folder(local_app_data.as_deref(), dir);
        let _ = std::fs::create_dir_all(&udf);
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &udf);
    }
    if win_needs_win7_ulw() {
        // Dark surface matching `#context-menu` / `#update-toast` so rounded overlays blend cleanly.
        if std::env::var_os("WEBVIEW2_DEFAULT_BACKGROUND_COLOR").is_none() {
            std::env::set_var("WEBVIEW2_DEFAULT_BACKGROUND_COLOR", "FF18191E");
        }
        // Keep offscreen-parked WebView2 rendering smoothly at 30-60 FPS without Chromium occlusion throttling!
        let existing = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default();
        let mut merged = existing.trim().to_string();
        for flag in [
            "--autoplay-policy=no-user-gesture-required",
            "--disable-backgrounding-occluded-windows",
            "--disable-renderer-backgrounding",
        ] {
            if !merged.contains(flag) {
                if !merged.is_empty() {
                    merged.push(' ');
                }
                merged.push_str(flag);
            }
        }
        std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", merged);
    }
}

/// Keeps the kill-on-close job object handle alive for the whole process lifetime.
/// The handle must never be closed: closing it is what triggers the kill, so it is the
/// job's only owner and dies with us (the kernel closes it on exit, which is the point).
#[cfg(windows)]
static WINDOWS_JOB_HANDLE: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

#[cfg(windows)]
pub(crate) fn win_has_kill_on_close_job() -> bool {
    WINDOWS_JOB_HANDLE.load(Ordering::Relaxed) != 0
}

#[cfg(windows)]
const WIN_JOB_LIMIT_FLAGS: u32 = {
    use windows_sys::Win32::System::JobObjects::{
        JOB_OBJECT_LIMIT_BREAKAWAY_OK, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK
};

/// WebView2 spawns its `msedgewebview2.exe` browser/GPU/renderer helpers as ordinary
/// child processes. When KuroCat dies hard (crash or Task Manager "End task"), nothing
/// gets to run our exit code and the whole helper tree can survive as orphans.
///
/// Assigning ourselves to a `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` Job Object before Tauri
/// starts moves cleanup into the kernel (matching Electron/Chromium). We also set
/// `JOB_OBJECT_LIMIT_BREAKAWAY_OK` so self-update installers and restarted binaries spawned
/// by `updater.rs` with `CREATE_BREAKAWAY_FROM_JOB` survive `app.exit(0)`.
#[cfg(windows)]
fn win_kill_webview2_children_on_exit() {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcess;

    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return;
        }
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = WIN_JOB_LIMIT_FLAGS;
        let configured = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &limits as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if configured == 0 || AssignProcessToJobObject(job, GetCurrentProcess()) == 0 {
            // Best effort only: Windows 7 cannot nest job objects, so being launched from
            // a process that already owns a job (some terminals / installers) makes the
            // assignment fail. Leave the old behaviour untouched in that case.
            let _ = CloseHandle(job);
            return;
        }
        // Deliberately never closed: the handle must outlive everything else, because
        // closing it is precisely what fires the kill.
        WINDOWS_JOB_HANDLE.store(job as usize, Ordering::Relaxed);
    }
}

/// Process-lifetime single-instance guard (Fixes #74 duplicate tray icons/processes).
/// Note: `--mcp` stdio mode exits in `main.rs` before `run()`, so AI MCP clients are never blocked.
#[cfg(windows)]
static WINDOWS_SINGLE_INSTANCE_MUTEX: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new(0);

#[cfg(windows)]
const WIN_SINGLE_INSTANCE_MUTEX_NAME: &str = "Local\\KuroCat.SingleInstance.Mutex";
#[cfg(windows)]
const WIN_SINGLE_INSTANCE_WAKE_EVENT: &str = "Local\\KuroCat.ShowExisting.Event";

#[cfg(windows)]
fn win_try_acquire_named_mutex(name: &str) -> Result<usize, bool> {
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS,
    };
    use windows_sys::Win32::System::Threading::CreateMutexW;

    let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let handle = CreateMutexW(std::ptr::null(), 0, wide.as_ptr());
        let err = GetLastError();
        if handle.is_null() {
            if err == ERROR_ACCESS_DENIED {
                // Another (e.g. elevated admin) instance owns the mutex in this session.
                return Err(true);
            }
            // Unexpected OS error: fail open so we never prevent startup.
            return Err(false);
        }
        if err == ERROR_ALREADY_EXISTS {
            let _ = CloseHandle(handle);
            return Err(true);
        }
        Ok(handle as usize)
    }
}

#[cfg(windows)]
fn win_signal_existing_instance() {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenEventW, SetEvent};

    const EVENT_MODIFY_STATE: u32 = 0x0002;
    let wide: Vec<u16> = WIN_SINGLE_INSTANCE_WAKE_EVENT
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        let ev = OpenEventW(EVENT_MODIFY_STATE, 0, wide.as_ptr());
        if !ev.is_null() {
            let _ = SetEvent(ev);
            let _ = CloseHandle(ev);
        }
    }
}

#[cfg(windows)]
fn win_start_single_instance_wake_listener(app: AppHandle) {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::WaitForSingleObject;

    const INFINITE: u32 = 0xFFFF_FFFF;
    const WAIT_OBJECT_0: u32 = 0;

    std::thread::spawn(move || {
        let ev = win_create_session_event(WIN_SINGLE_INSTANCE_WAKE_EVENT, false);
        if ev.is_null() {
            return;
        }
        loop {
            let wait_res = unsafe { WaitForSingleObject(ev, INFINITE) };
            if wait_res != WAIT_OBJECT_0 {
                break;
            }
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                wake_and_recover_pet_window(&handle);
            });
        }
        unsafe {
            let _ = CloseHandle(ev);
        }
    });
}

#[cfg(unix)]
fn unix_wait_for_previous_pid_if_requested() -> bool {
    extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }
    const ESRCH: i32 = 3;

    let mut wait_pid: Option<u32> = None;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        if arg == "--wait-pid" {
            if let Some(pid_str) = args.next() {
                wait_pid = pid_str.parse::<u32>().ok();
            }
        }
    }

    let waited = wait_pid.is_some();
    if let Some(pid) = wait_pid {
        if pid != 0 && pid != std::process::id() && pid <= i32::MAX as u32 {
            let started = Instant::now();
            while started.elapsed() < Duration::from_secs(15) {
                let rc = unsafe { kill(pid as i32, 0) };
                if rc != 0 && std::io::Error::last_os_error().raw_os_error() == Some(ESRCH) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    }
    waited
}

#[cfg(unix)]
fn unix_single_instance_slot() -> &'static Mutex<Option<std::fs::File>> {
    use std::sync::OnceLock;
    static SLOT: OnceLock<Mutex<Option<std::fs::File>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

fn acquire_single_instance_lock(wait_briefly: bool) -> bool {
    #[cfg(windows)]
    {
        let attempts = if wait_briefly { 80 } else { 1 };
        for i in 0..attempts {
            match win_try_acquire_named_mutex(WIN_SINGLE_INSTANCE_MUTEX_NAME) {
                Ok(handle) => {
                    WINDOWS_SINGLE_INSTANCE_MUTEX.store(handle, Ordering::Relaxed);
                    return true;
                }
                Err(true) => {
                    if i + 1 < attempts {
                        std::thread::sleep(Duration::from_millis(100));
                        continue;
                    }
                    win_signal_existing_instance();
                    return false;
                }
                Err(false) => return true,
            }
        }
        win_signal_existing_instance();
        false
    }
    #[cfg(unix)]
    {
        use std::fs::OpenOptions;
        use std::os::unix::io::AsRawFd;

        extern "C" {
            fn flock(fd: i32, operation: i32) -> i32;
        }
        const LOCK_EX: i32 = 2;
        const LOCK_NB: i32 = 4;

        let dir = config::app_data_dir();
        let _ = std::fs::create_dir_all(&dir);
        let lock_path = dir.join("kurocat.lock");
        let (attempts, delay_ms) = if wait_briefly { (80, 100) } else { (6, 60) };
        for i in 0..attempts {
            let Ok(file) = OpenOptions::new()
                .create(true)
                .read(true)
                .write(true)
                .open(&lock_path)
            else {
                return true;
            };
            let rc = unsafe { flock(file.as_raw_fd(), LOCK_EX | LOCK_NB) };
            if rc == 0 {
                if let Ok(mut guard) = unix_single_instance_slot().lock() {
                    *guard = Some(file);
                }
                return true;
            }
            if i + 1 < attempts {
                std::thread::sleep(Duration::from_millis(delay_ms));
            }
        }
        // Signal the already-running Unix/macOS instance to unhide and self-heal on screen (#104).
        let wake_path = dir.join("kurocat.wake");
        let _ = std::fs::write(
            &wake_path,
            format!("{}", std::process::id()),
        );
        false
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = wait_briefly;
        true
    }
}

pub(crate) fn release_single_instance_lock() {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
        let raw = WINDOWS_SINGLE_INSTANCE_MUTEX.swap(0, Ordering::AcqRel);
        if raw != 0 {
            unsafe {
                let _ = CloseHandle(raw as HANDLE);
            }
        }
    }
    #[cfg(unix)]
    {
        if let Ok(mut guard) = unix_single_instance_slot().lock() {
            *guard = None;
        }
    }
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct LinuxWebkitEnvPlan {
    force_shm: bool,
    disable_dmabuf: bool,
    disable_nv_explicit_sync: bool,
    prefer_x11: bool,
}

/// Decides Linux WebKitGTK & GDK environment defaults before GTK/WebKit initializes.
///
/// Historically setting `WEBKIT_DISABLE_DMABUF_RENDERER=1` unconditionally prevented crashes
/// on NVIDIA/VMs/KylinOS, but on WebKitGTK 2.44+ (including Ubuntu 22.04 LTS security updates
/// 2.46–2.54) it forces transparent overlay windows onto the legacy non-DMABUF backing store,
/// causing persistent animation ghosting/trails (Issue #56, tauri#14924) and blanking/crashes
/// on 2.54+. Instead:
/// - Explicit user/packager env overrides always win.
/// - Healthy Mesa hardware GPUs (Intel/AMD/etc.) keep native DMA-BUF compositing (clean RGBA swap).
/// - NVIDIA / VMs / KylinOS / software GL use `WEBKIT_DMABUF_RENDERER_FORCE_SHM=1` on WebKitGTK
///   >= 2.44 (preserving the modern full-frame swap chain while bypassing hardware DMA-BUF/GBM
///   imports), falling back to `WEBKIT_DISABLE_DMABUF_RENDERER=1` only on WebKitGTK < 2.44.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[allow(clippy::too_many_arguments)]
fn select_linux_webkit_env(
    webkit_ver: Option<(u32, u32, u32)>,
    has_explicit_webkit_override: bool,
    has_nv_explicit_sync_override: bool,
    nvidia_driver: bool,
    kylin_or_software_gl: bool,
    has_wayland_display: bool,
    has_x11_display: bool,
    has_gdk_backend_override: bool,
    has_kurocat_wayland_override: bool,
) -> LinuxWebkitEnvPlan {
    let needs_shm_fallback = nvidia_driver || kylin_or_software_gl;
    let supports_force_shm = webkit_ver.map_or(true, |(maj, min, _)| (maj, min) >= (2, 44));

    let (force_shm, disable_dmabuf) = if has_explicit_webkit_override || !needs_shm_fallback {
        (false, false)
    } else if supports_force_shm {
        (true, false)
    } else {
        (false, true)
    };

    let disable_nv_explicit_sync = nvidia_driver && !has_nv_explicit_sync_override;
    let prefer_x11 = has_wayland_display
        && has_x11_display
        && !has_gdk_backend_override
        && !has_kurocat_wayland_override;

    LinuxWebkitEnvPlan {
        force_shm,
        disable_dmabuf,
        disable_nv_explicit_sync,
        prefer_x11,
    }
}

#[cfg(target_os = "linux")]
fn probe_linux_webkitgtk_version() -> Option<(u32, u32, u32)> {
    use std::ffi::{c_char, c_int, c_void};

    const RTLD_LAZY: c_int = 0x00001;
    const RTLD_NOLOAD: c_int = 0x00004;
    extern "C" {
        fn dlopen(filename: *const c_char, flag: c_int) -> *mut c_void;
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    }

    type VersionFn = unsafe extern "C" fn() -> u32;

    unsafe {
        // Check already-linked symbols first (RTLD_DEFAULT = NULL on glibc), and only
        // fall back to libwebkit2gtk-4.1.so.0 (NEVER dlopen libwebkit2gtk-4.0.so.37,
        // which pulls in libsoup2 alongside wry's libsoup3 and aborts with SIGTRAP!).
        let try_handle = |h: *mut c_void| -> Option<(u32, u32, u32)> {
            let maj_sym = dlsym(h, b"webkit_get_major_version\0".as_ptr() as *const c_char);
            let min_sym = dlsym(h, b"webkit_get_minor_version\0".as_ptr() as *const c_char);
            let mic_sym = dlsym(h, b"webkit_get_micro_version\0".as_ptr() as *const c_char);
            if !maj_sym.is_null() && !min_sym.is_null() && !mic_sym.is_null() {
                let maj: VersionFn = std::mem::transmute(maj_sym);
                let min: VersionFn = std::mem::transmute(min_sym);
                let mic: VersionFn = std::mem::transmute(mic_sym);
                let v = (maj(), min(), mic());
                if v.0 > 0 {
                    return Some(v);
                }
            }
            None
        };

        if let Some(v) = try_handle(std::ptr::null_mut()) {
            return Some(v);
        }
        let h_noload = dlopen(
            b"libwebkit2gtk-4.1.so.0\0".as_ptr() as *const c_char,
            RTLD_LAZY | RTLD_NOLOAD,
        );
        if !h_noload.is_null() {
            if let Some(v) = try_handle(h_noload) {
                return Some(v);
            }
        }
        let h_41 = dlopen(
            b"libwebkit2gtk-4.1.so.0\0".as_ptr() as *const c_char,
            RTLD_LAZY,
        );
        if !h_41.is_null() {
            if let Some(v) = try_handle(h_41) {
                return Some(v);
            }
        }
    }
    None
}

#[cfg(target_os = "linux")]
fn probe_linux_nvidia_driver() -> bool {
    use std::path::Path;
    if Path::new("/proc/driver/nvidia/version").exists()
        || Path::new("/sys/module/nvidia").exists()
        || Path::new("/sys/module/nvidia_drm").exists()
    {
        return true;
    }
    let Ok(entries) = std::fs::read_dir("/sys/class/drm") else {
        return false;
    };
    entries.flatten().any(|entry| {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !name.starts_with("card") || name.contains('-') {
            return false;
        }
        let device = entry.path().join("device");
        let vendor = std::fs::read_to_string(device.join("vendor")).unwrap_or_default();
        let driver = std::fs::read_link(device.join("driver")).ok();
        vendor.trim().eq_ignore_ascii_case("0x10de")
            && driver
                .as_deref()
                .and_then(Path::file_name)
                .is_some_and(|d| d == "nvidia")
    })
}

#[cfg(target_os = "linux")]
fn probe_linux_kylin_or_software_gl() -> bool {
    use std::path::Path;
    if Path::new("/etc/kylin-release").exists() {
        return true;
    }
    if std::env::var("LIBGL_ALWAYS_SOFTWARE")
        .map(|v| !v.is_empty() && v != "0")
        .unwrap_or(false)
    {
        return true;
    }
    const HW_MESA_DRIVERS: &[&str] = &[
        "amdgpu", "asahi", "etnaviv", "i915", "lima", "msm", "nouveau", "panfrost", "panthor",
        "radeon", "v3d", "xe",
    ];
    let has_hw_mesa = std::fs::read_dir("/sys/class/drm")
        .ok()
        .map(|entries| {
            entries.flatten().any(|entry| {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if !name.starts_with("card") || name.contains('-') {
                    return false;
                }
                std::fs::read_link(entry.path().join("device/driver"))
                    .ok()
                    .and_then(|p| p.file_name().map(|s| s.to_string_lossy().into_owned()))
                    .is_some_and(|drv| HW_MESA_DRIVERS.iter().any(|&hw| hw == drv))
            })
        })
        .unwrap_or(false);

    if has_hw_mesa {
        return false;
    }

    // WSL2 (/dev/dxg) and Linux VMs/containers without any /dev/dri DRM/GBM device nodes cannot
    // export DMA-BUF textures; leaving WebKitGTK 2.44+ DMA-BUF enabled yields an empty transparent
    // window. Route them onto WEBKIT_DMABUF_RENDERER_FORCE_SHM=1 automatically.
    if Path::new("/dev/dxg").exists() {
        return true;
    }
    let has_dri_node = std::fs::read_dir("/dev/dri")
        .ok()
        .map(|entries| {
            entries.flatten().any(|entry| {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                name.starts_with("renderD") || name.starts_with("card")
            })
        })
        .unwrap_or(false);
    if !has_dri_node {
        return true;
    }

    // No hardware Mesa GPU detected: check common VM DMI markers (VMware/VirtualBox/QEMU/KVM/etc.)
    for dmi_path in [
        "/sys/class/dmi/id/product_name",
        "/sys/class/dmi/id/sys_vendor",
    ] {
        if let Ok(text) = std::fs::read_to_string(dmi_path) {
            let lower = text.to_ascii_lowercase();
            if ["vmware", "virtualbox", "qemu", "kvm", "parallels", "bochs", "hyper-v"]
                .iter()
                .any(|vm| lower.contains(vm))
            {
                return true;
            }
        }
    }
    false
}

#[cfg(target_os = "linux")]
fn linux_configure_display_env() {
    let webkit_ver = probe_linux_webkitgtk_version();
    let has_explicit_webkit_override = [
        "WEBKIT_DISABLE_DMABUF_RENDERER",
        "WEBKIT_DMABUF_RENDERER_FORCE_SHM",
        "WEBKIT_FORCE_DMABUF_RENDERER",
        "WEBKIT_DISABLE_COMPOSITING_MODE",
    ]
    .iter()
    .any(|k| std::env::var_os(k).is_some());

    let has_nv_explicit_sync_override = std::env::var_os("__NV_DISABLE_EXPLICIT_SYNC").is_some();
    let nvidia_driver = probe_linux_nvidia_driver();
    let kylin_or_software_gl = probe_linux_kylin_or_software_gl();
    let has_wayland_display = std::env::var_os("WAYLAND_DISPLAY").is_some();
    let has_x11_display = std::env::var("DISPLAY")
        .map(|v| !v.is_empty())
        .unwrap_or(false);
    let has_gdk_backend_override = std::env::var_os("GDK_BACKEND").is_some();
    let has_kurocat_wayland_override = std::env::var_os("KUROCAT_WAYLAND").is_some();

    let plan = select_linux_webkit_env(
        webkit_ver,
        has_explicit_webkit_override,
        has_nv_explicit_sync_override,
        nvidia_driver,
        kylin_or_software_gl,
        has_wayland_display,
        has_x11_display,
        has_gdk_backend_override,
        has_kurocat_wayland_override,
    );

    if plan.force_shm {
        std::env::set_var("WEBKIT_DMABUF_RENDERER_FORCE_SHM", "1");
    }
    if plan.disable_dmabuf {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    if plan.disable_nv_explicit_sync {
        std::env::set_var("__NV_DISABLE_EXPLICIT_SYNC", "1");
    }
    if plan.prefer_x11 {
        // Prefer X11/XWayland when DISPLAY is available so bottom-right window placement,
        // XShape click-through, and zero-root XRecord global input work reliably across desktop environments.
        std::env::set_var("GDK_BACKEND", "x11");
    }

    eprintln!(
        "[kurocat] linux display: webkit={:?} nvidia={} kylin_or_vm={} force_shm={} disable_dmabuf={} nv_no_sync={} prefer_x11={}",
        webkit_ver,
        nvidia_driver,
        kylin_or_software_gl,
        plan.force_shm,
        plan.disable_dmabuf,
        plan.disable_nv_explicit_sync,
        plan.prefer_x11
    );
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Emergency CLI escape hatch: launching with `--unlock` clears click-through lock immediately,
    // even if an existing instance is already running (its storage watcher reloads within 400ms).
    let unlock_requested = std::env::args().any(|a| a == "--unlock");
    if unlock_requested {
        let mut s = load_settings();
        if s.click_through_locked {
            s.click_through_locked = false;
            save_settings(&s);
        }
    }

    #[cfg(windows)]
    let handoff = win_wait_for_previous_pid_if_requested();
    #[cfg(windows)]
    let wait_briefly = handoff.waited_for_prev;
    #[cfg(unix)]
    let wait_briefly = unix_wait_for_previous_pid_if_requested();
    #[cfg(not(any(windows, unix)))]
    let wait_briefly = false;

    if !acquire_single_instance_lock(wait_briefly) {
        #[cfg(windows)]
        if handoff.waited_for_prev || handoff.had_handoff_event {
            let lang = i18n::effective_locale(&load_settings().language);
            let detail = if handoff.prev_exited_cleanly {
                Some("single-instance mutex still occupied after exit")
            } else {
                Some("previous PID did not exit within 15s")
            };
            let (title, body) = win_admin_restart_alert_text(lang, "lock_busy", detail);
            win_show_message_box(&title, &body, false);
        }
        #[cfg(unix)]
        if wait_briefly {
            eprintln!("[kurocat] single-instance lock still occupied after --wait-pid handoff");
        }
        return;
    }

    #[cfg(windows)]
    {
        win_kill_webview2_children_on_exit();
        win_configure_local_webview2_runtime();
    }
    #[cfg(target_os = "linux")]
    {
        linux_configure_display_env();
    }

    let is_first_run = !config::config_path().exists();
    updater::init_first_run_flag(is_first_run);
    let mut initial_settings = load_settings();
    if is_first_run && initial_settings.autostart {
        // Fresh install: enable standard (non-admin, zero-UAC) OS autostart by default and
        // persist settings.json immediately so turning it off later is always remembered.
        if set_windows_autostart(true).is_err() {
            initial_settings.autostart = false;
        }
        save_settings(&initial_settings);
    }
    let settings_arc = Arc::new(Mutex::new(initial_settings.clone()));
    let menu_open = Arc::new(AtomicBool::new(false));
    let menu_creating = Arc::new(AtomicBool::new(false));
    let menu_opened_at = Arc::new(Mutex::new(Instant::now() - Duration::from_secs(10)));
    let dragging = Arc::new(AtomicBool::new(false));
    let mcp_enabled = Arc::new(AtomicBool::new(initial_settings.mcp_enabled));
    let update_banner_open = Arc::new(AtomicBool::new(false));
    let paused_guard = Arc::new(AtomicBool::new(false));

    let settings_for_setup = settings_arc.clone();
    let menu_for_setup = menu_open.clone();
    let drag_for_setup = dragging.clone();
    let mcp_for_setup = mcp_enabled.clone();
    let banner_for_setup = update_banner_open.clone();
    let paused_for_setup = paused_guard.clone();

    let run_result = tauri::Builder::default()
        .manage(handover_stage::HandoverStage::default())
        .manage(bubble_headroom::BubbleHeadroom::default())
        .manage(AppState {
            settings: settings_arc,
            menu_open,
            menu_anchor_tray: Arc::new(AtomicBool::new(false)),
            tail_picker_bounds: Arc::new(Mutex::new(None)),
            menu_creating,
            live_creating: Arc::new(AtomicBool::new(false)),
            menu_close_gen: Arc::new(AtomicU64::new(0)),
            menu_opened_at,
            menu_last_hidden_at: Arc::new(Mutex::new(Instant::now() - Duration::from_secs(10))),
            dragging,
            mcp_enabled,
            update_banner_open,
            treat_active: Arc::new(AtomicBool::new(false)),
            fishing_active: Arc::new(AtomicBool::new(false)),
            fishing_snapshot: Mutex::new(None),
            paused_guard,
            peek_edge: Arc::new(Mutex::new("none".to_string())),
            peek_preview_edge: Arc::new(Mutex::new("none".to_string())),
        })
        .setup(move |app| {
            handover_stage::init_main_thread();
            bubble_headroom::init_main_thread();
            let handle = app.handle().clone();
            let _ = APP_HANDLE_FOR_SHUTDOWN.set(handle.clone());
            let s = settings_for_setup.lock().unwrap().clone();

            #[cfg(target_os = "macos")]
            {
                let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            }

            if let Some(win) = app.get_webview_window("main") {
                let stage_handle = handle.clone();
                win.on_window_event(move |event| match event {
                    tauri::WindowEvent::ScaleFactorChanged { scale_factor, .. } => {
                        #[cfg(target_os = "macos")]
                        if let Ok(mut g) = macos_window_geom_cache().lock() {
                            g.update_scale_factor(*scale_factor);
                        }
                        #[cfg(not(target_os = "macos"))]
                        let _ = scale_factor;
                        handover_stage::dpi_changed(&stage_handle);
                        bubble_headroom::dpi_changed(&stage_handle);
                    }
                    #[cfg(target_os = "macos")]
                    tauri::WindowEvent::Moved(pos) => {
                        if let Ok(mut g) = macos_window_geom_cache().lock() {
                            g.update_moved(pos.x, pos.y);
                        }
                    }
                    #[cfg(target_os = "macos")]
                    tauri::WindowEvent::Resized(size) => {
                        if let Ok(mut g) = macos_window_geom_cache().lock() {
                            g.update_resized(size.width, size.height);
                        }
                    }
                    _ => {}
                });
                #[cfg(target_os = "linux")]
                linux_webview::configure_transparent_webview(&win)?;
                #[cfg(windows)]
                let allow_small_min_size = !win_needs_win7_ulw();
                #[cfg(not(windows))]
                let allow_small_min_size = true;
                if allow_small_min_size {
                    // Override OS/WM default minimum track sizes (Windows SM_CXMINTRACK ~136px,
                    // macOS AppKit / Linux GTK geometry hints) so small pet scales (20%-30%,
                    // down to 100x100 logical px) shrink cleanly without clamping or hitbox drift.
                    let _ = win.set_min_size(Some(Size::Logical(LogicalSize::new(60.0, 60.0))));
                }
                let (win_w, win_h) = window_dimensions(&s.keyboard_layout, s.scale);
                let _ = win.set_size(Size::Logical(LogicalSize::new(win_w, win_h)));
                #[cfg(not(target_os = "macos"))]
                let (mut target_x, mut target_y, mut sz) = {
                    let sz = win.outer_size().unwrap_or(tauri::PhysicalSize::new(420, 440));
                    let sf = win.scale_factor().unwrap_or(1.0);
                    let (x, y) = if let (Some(x), Some(y)) = (s.x, s.y) {
                        (x, y)
                    } else {
                        default_bottom_right_position(sz.width as i32, sz.height as i32, sf)
                    };
                    (x, y, sz)
                };

                #[cfg(windows)]
                let anchored = {
                    if let Some(target) = windows_display::initial_placement(&win, &s) {
                        target_x = target.position.x;
                        target_y = target.position.y;
                        sz = target.size;
                        true
                    } else {
                        // Guard saved free-placement coordinates against off-screen / unplugged
                        // monitor / minimized (-32000) / Win7 parked (-16000) positions (#214).
                        let mon_rects: Vec<(i32, i32, i32, i32)> = win
                            .available_monitors()
                            .unwrap_or_default()
                            .into_iter()
                            .map(|m| {
                                let mp = m.position();
                                let ms = m.size();
                                (mp.x, mp.y, ms.width as i32, ms.height as i32)
                            })
                            .collect();
                        let offscreen = is_sentinel_offscreen_pos(target_x, target_y)
                            || (!mon_rects.is_empty()
                                && !is_window_visible_on_monitors(
                                    target_x,
                                    target_y,
                                    sz.width as i32,
                                    sz.height as i32,
                                    &mon_rects,
                                ));
                        if offscreen {
                            eprintln!(
                                "[kurocat] saved startup position ({}, {}) is off-screen; recovering to primary display (#214)",
                                target_x, target_y
                            );
                            let recovered = if let Some(target) =
                                windows_display::default_primary_placement(&win, &s)
                            {
                                target_x = target.position.x;
                                target_y = target.position.y;
                                sz = target.size;
                                true
                            } else {
                                let sf = win.scale_factor().unwrap_or(1.0);
                                let (rx, ry) = default_bottom_right_position(
                                    sz.width as i32,
                                    sz.height as i32,
                                    sf,
                                );
                                target_x = rx;
                                target_y = ry;
                                false
                            };
                            if let Ok(mut guard) = settings_for_setup.lock() {
                                guard.x = Some(target_x);
                                guard.y = Some(target_y);
                                save_settings(&guard);
                            }
                            recovered
                        } else {
                            false
                        }
                    }
                };

                #[cfg(all(not(windows), not(target_os = "macos")))]
                {
                    let mon_rects: Vec<(i32, i32, i32, i32)> = win
                        .available_monitors()
                        .unwrap_or_default()
                        .into_iter()
                        .map(|m| {
                            let mp = m.position();
                            let ms = m.size();
                            (mp.x, mp.y, ms.width as i32, ms.height as i32)
                        })
                        .collect();
                    let offscreen = is_sentinel_offscreen_pos(target_x, target_y)
                        || (!mon_rects.is_empty()
                            && !is_window_visible_on_monitors(
                                target_x,
                                target_y,
                                sz.width as i32,
                                sz.height as i32,
                                &mon_rects,
                            ));
                    if offscreen {
                        let sf = win.scale_factor().unwrap_or(1.0);
                        let (rx, ry) = default_bottom_right_position(
                            sz.width as i32,
                            sz.height as i32,
                            sf,
                        );
                        target_x = rx;
                        target_y = ry;
                        if let Ok(mut guard) = settings_for_setup.lock() {
                            guard.x = Some(target_x);
                            guard.y = Some(target_y);
                            save_settings(&guard);
                        }
                    }
                    let _ = &mut sz;
                }

                #[cfg(windows)]
                win_apply_webview_low_memory(&win);
                #[cfg(target_os = "macos")]
                macos_window::apply_webview_low_memory(&win);
                #[cfg(target_os = "linux")]
                linux_webview::apply_low_memory(&win);

                {
                    let trim_handle = handle.clone();
                    let _ = std::thread::Builder::new()
                        .name("kuro-webview-trim".to_string())
                        .spawn(move || {
                            std::thread::sleep(Duration::from_secs(
                                PERIODIC_WEBVIEW_TRIM_STARTUP_SETTLE_SECS,
                            ));
                            if APP_SHUTTING_DOWN.load(Ordering::Acquire) {
                                return;
                            }
                            trim_os_idle_memory(&trim_handle, true);

                            let check_interval =
                                Duration::from_secs(PERIODIC_WEBVIEW_TRIM_CHECK_INTERVAL_SECS);
                            let min_interval =
                                Duration::from_secs(PERIODIC_WEBVIEW_TRIM_MIN_INTERVAL_SECS);
                            let mut last_trim = Instant::now();
                            loop {
                                std::thread::sleep(check_interval);
                                let shutting_down = APP_SHUTTING_DOWN.load(Ordering::Acquire);
                                if shutting_down {
                                    break;
                                }
                                let state = trim_handle.state::<AppState>();
                                let menu_open = state.menu_open.load(Ordering::Acquire)
                                    || state.menu_creating.load(Ordering::Acquire);
                                #[cfg(windows)]
                                let native_drag = WIN_NATIVE_DRAG_ACTIVE.load(Ordering::Acquire);
                                #[cfg(target_os = "macos")]
                                let native_drag = MACOS_NATIVE_DRAG_ACTIVE.load(Ordering::Acquire);
                                #[cfg(all(not(windows), not(target_os = "macos")))]
                                let native_drag = false;
                                let dragging =
                                    state.dragging.load(Ordering::Acquire) || native_drag;
                                let recent_input = crate::input_hook::has_recent_key_or_click(
                                    PERIODIC_WEBVIEW_TRIM_INPUT_QUIET_MS,
                                );
                                if should_run_periodic_webview_trim(
                                    last_trim.elapsed(),
                                    min_interval,
                                    menu_open,
                                    dragging,
                                    recent_input,
                                    shutting_down,
                                ) {
                                    trim_os_idle_memory(&trim_handle, false);
                                    last_trim = Instant::now();
                                }
                            }
                        });
                }

                #[cfg(windows)]
                if win_needs_win7_ulw() {
                    // On Windows 7/8: spawn our dedicated Win32 UpdateLayeredWindow (ULW_ALPHA)
                    // 256-level anti-aliased presenter window at (target_x, target_y), and park the
                    // WebView2 offscreen renderer at (-16000, -16000) so there is ZERO white box!
                    win_force_click_through(&win, false);
                    let _ = win.set_always_on_top(s.always_on_top);
                    let _ = win.set_position(PhysicalPosition::new(
                        WIN7_OFFSCREEN_PARK_POS,
                        WIN7_OFFSCREEN_PARK_POS,
                    ));
                    if anchored {
                        let _ = win.set_size(sz);
                    }
                    win7_layered::init(
                        handle.clone(),
                        target_x,
                        target_y,
                        sz.width,
                        sz.height,
                        s.always_on_top,
                    );
                    win7_layered::set_opacity(s.opacity);
                    win7_layered::set_click_through(s.click_through_locked);
                } else {
                    // Keep `tao`'s `WindowFlags::FOCUSABLE = false` so `WS_EX_NOACTIVATE` survives
                    // every `set_ignore_cursor_events(bool)` hover toggle on Windows 10/11,
                    // preventing left-clicks / pokes / drags on the pet from stealing foreground
                    // focus from the user's editor, browser, or game.
                    let _ = win.set_focusable(false);
                    let _ = win.set_always_on_top(s.always_on_top);
                    let _ = win.set_position(PhysicalPosition::new(target_x, target_y));
                    if anchored {
                        let _ = win.set_size(sz);
                    }
                }

                #[cfg(all(not(windows), not(target_os = "macos")))]
                {
                    let _ = win.set_always_on_top(s.always_on_top);
                    #[cfg(target_os = "linux")]
                    {
                        let _ = win.set_focusable(false);
                        let _ = win.set_visible_on_all_workspaces(true);
                        let _ = win.set_skip_taskbar(true);
                    }
                    let _ = win.set_position(PhysicalPosition::new(target_x, target_y));
                }

                #[cfg(target_os = "macos")]
                {
                    let _ = win.set_focusable(false);
                    let should_show = !should_hide_desktop_pet(&s);
                    if let Some((px, py, mx, my)) =
                        macos_window::setup_initial_window(&win, &s, should_show)
                    {
                        let state = handle.state::<AppState>();
                        let mut guard = state.settings.lock().unwrap();
                        guard.x = Some(px);
                        guard.y = Some(py);
                        guard.mac_origin_x = Some(mx);
                        guard.mac_origin_y = Some(my);
                        save_settings(&guard);
                    }
                }
            }

            tray::setup_tray(&handle, &s)?;
            #[cfg(target_os = "macos")]
            trackpad::watch(handle.clone());
            input_hook::set_expression_hotkeys_enabled(s.expression_hotkeys);
            input_hook::set_pause_hotkey(&s.pause_hotkey);
            input_hook::start_global_hooks(handle.clone());
            privacy::start_password_privacy_watcher(
                handle.clone(),
                settings_for_setup.clone(),
                paused_for_setup.clone(),
            );
            game_detect::start_game_detection_watcher(
                handle.clone(),
                settings_for_setup.clone(),
                paused_for_setup.clone(),
            );
            gamepad::start_gamepad_watcher(handle.clone(), paused_for_setup.clone());
            start_hit_test_loop(
                handle.clone(),
                settings_for_setup,
                menu_for_setup,
                drag_for_setup,
                banner_for_setup,
                paused_for_setup,
            );
            start_storage_watcher(handle.clone());
            #[cfg(windows)]
            win_start_single_instance_wake_listener(handle.clone());
            updater::start_background_update_checker(handle.clone());
            std::thread::spawn(|| {
                companion_hooks::repair_legacy_companion_hooks_on_startup();
            });

            let http_handle = handle.clone();
            let agent_handle = handle.clone();
            let mcp_port = if s.mcp_port == 0 { 27420 } else { s.mcp_port };
            if s.mcp_enabled {
                let _ = mcp::ensure_dsh_bridge_plugin(mcp_port);
            }
            mcp::start_http_mcp_server(
                mcp_port,
                mcp_for_setup,
                move || {
                    reload_and_emit_all(&http_handle);
                },
                move |ev| {
                    let _ = agent_handle.emit("kuro-agent-event", &ev);
                    if let Ok(raw) = serde_json::to_string(&ev) {
                        obs::broadcast_raw("agentEvent", &raw);
                    }
                },
            );

            // Forward settings / cats / privacy broadcasts to OBS SSE clients (1ns no-op when OBS is off)
            handle.listen("kuro-settings", |ev| {
                obs::broadcast_raw("settings", ev.payload());
            });
            handle.listen("kuro-cats", |ev| {
                obs::broadcast_raw("cats", ev.payload());
            });
            handle.listen("kuro-privacy", |ev| {
                let active = ev.payload().trim() == "true";
                obs::set_privacy_active(active);
            });
            handle.listen("kuro-game-active", |ev| {
                let raw = ev.payload();
                let active = serde_json::from_str::<serde_json::Value>(raw)
                    .ok()
                    .and_then(|v| v.get("active").and_then(|a| a.as_bool()))
                    .unwrap_or(false);
                obs::set_game_active(active, raw);
            });
            handle.listen("kuro-tablet-active", |ev| {
                let raw = ev.payload();
                let active = serde_json::from_str::<serde_json::Value>(raw)
                    .ok()
                    .and_then(|v| v.get("active").and_then(|a| a.as_bool()))
                    .unwrap_or(false);
                obs::set_tablet_active(active, raw);
            });
            handle.listen("kuro-gamepad", |ev| {
                let raw = ev.payload();
                let active = serde_json::from_str::<serde_json::Value>(raw)
                    .ok()
                    .and_then(|v| v.get("active").and_then(|a| a.as_bool()))
                    .unwrap_or(false);
                obs::set_gamepad_state(active, raw);
            });
            obs::sync_obs_server(&handle, s.obs_enabled, s.obs_port);
            if s.live_capture_enabled {
                sync_live_capture_window(&handle, true, &s.keyboard_layout);
            }
            if should_hide_desktop_pet(&s) {
                set_pet_visible(&handle, false);
            }

            if std::env::args().any(|a| a == "--demo") {
                let demo_handle = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(1200));
                    let keys: &[u32] = &[0x46, 0x53, 0x41, 0x45, 0x20, 0xA0, 0x4B];
                    for &vk in keys {
                        let _ = demo_handle.emit(
                            "kuro-input",
                            serde_json::json!({ "kind": "keyDown", "vk": vk, "scan": 0, "repeat": false }),
                        );
                        std::thread::sleep(Duration::from_millis(100));
                        let _ = demo_handle.emit(
                            "kuro-input",
                            serde_json::json!({ "kind": "keyUp", "vk": vk, "scan": 0 }),
                        );
                    }
                    let _ = demo_handle.emit(
                        "kuro-input",
                        serde_json::json!({ "kind": "mouseMove", "x": 400, "y": 400, "nx": 0.25, "ny": 0.4 }),
                    );
                    let _ = demo_handle.emit(
                        "kuro-input",
                        serde_json::json!({ "kind": "mouseDown", "button": "left" }),
                    );
                    let _ = demo_handle.emit(
                        "kuro-input",
                        serde_json::json!({ "kind": "keyDown", "vk": 0x4B, "scan": 0, "repeat": false }),
                    );
                });
            }

            #[cfg(windows)]
            {
                let sync_handle = app.handle().clone();
                let _ = std::thread::Builder::new()
                    .name("kuro-autostart-sync".to_string())
                    .spawn(move || {
                        let Ok(exe) = std::env::current_exe() else {
                            return;
                        };
                        let exe_str = exe.to_string_lossy().to_string();
                        let self_elevated = win_is_elevated();
                        let run_entry = win_autostart::query_windows_run_autostart();
                        let task_query = win_autostart::query_admin_autostart_task();
                        let state = sync_handle.state::<AppState>();
                        let (saved_auto, saved_admin) = {
                            let s = state.settings.lock().unwrap();
                            (s.autostart, s.autostart_admin)
                        };
                        let (next_auto, next_admin, fix_run, fix_task) =
                            win_autostart::reconcile_windows_autostart_state(
                                saved_auto,
                                saved_admin,
                                run_entry.as_deref(),
                                &task_query,
                                &exe_str,
                                self_elevated,
                            );
                        if fix_run {
                            // When admin task is active, remove stray Run key; when normal autostart moved, refresh Run path.
                            let _ = set_windows_autostart(next_auto && !next_admin);
                        }
                        if fix_task && self_elevated {
                            let _ = win_autostart::register_admin_autostart_task_direct(None);
                        }
                        if next_auto != saved_auto || next_admin != saved_admin {
                            let updated = {
                                let mut s = state.settings.lock().unwrap();
                                s.autostart = next_auto;
                                s.autostart_admin = next_admin;
                                save_settings(&s);
                                s.clone()
                            };
                            tray::sync_checkmarks(&updated);
                            let _ = sync_handle.emit("kuro-settings", updated);
                        }
                    });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            obs::load_local_whale_avatar,
            get_settings,
            trackpad_unavailable,
            get_resolved_locale,
            trim_idle_memory,
            get_cats,
            get_game_active,
            get_gpu_eco_active,
            get_tablet_active,
            get_gamepad_active,
            get_admin_status,
            diagnose_macos_input,
            restart_as_admin,
            get_mcp_config,
            get_agent_hooks_config,
            get_obs_url,
            broadcast_pet_interaction,
            trigger_pet_emotion,
            get_app_version,
            update_settings,
            set_autostart_mode,
            open_context_menu,
            close_context_menu,
            get_pet_runtime_status,
            set_pet_visible_from_menu,
            toggle_pause_guard_from_menu,
            get_display_selector_state,
            select_display_from_menu,
            close_live_capture_window,
            open_tail_picker_from_menu,
            start_treat_feed_from_menu,
            set_treat_active,
            set_fishing_active,
            sync_fishing_state,
            get_fishing_state,
            fishing_command_from_menu,
            record_treat_fed,
            preview_scale,
            preview_opacity,
            preview_sound_volume,
            set_menu_open,
            set_tail_picker_bounds,
            save_tail_picker_selection,
            set_dragging,
            set_peek_edge,
            sync_peek_edge_after_drag,
            start_pet_drag,
            wait_linux_drag_end,
            set_update_banner_open,
            is_win7_ulw_mode,
            win7_present_frame,
            win7_sync_overlay,
            save_window_pos,
            reset_position,
            create_desktop_shortcut,
            get_cached_update_info,
            check_for_update,
            install_update,
            open_release_page,
            handover_stage::begin_handover_stage,
            handover_stage::end_handover_stage,
            bubble_headroom::set_agent_bubble_headroom,
            get_pause_hotkey_status,
            quit_app,
        ])
        .build(tauri::generate_context!());

    match run_result {
        Ok(app) => {
            app.run(|_app_handle, _event| {
                #[cfg(target_os = "macos")]
                if let tauri::RunEvent::Reopen { .. } = _event {
                    wake_and_recover_pet_window(_app_handle);
                }
            });
        }
        Err(err) => {
            #[cfg(windows)]
            {
                let lang = i18n::effective_locale(&load_settings().language);
                let detail = err.to_string();
                let (title, body) =
                    win_admin_restart_alert_text(lang, "startup_error", Some(&detail));
                win_show_message_box(&title, &body, true);
            }
            #[cfg(not(windows))]
            panic!("error while running KuroCat: {}", err);
        }
    }
}

#[cfg(all(test, windows))]
mod windows_zorder_tests {
    use super::*;
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE,
        SWP_NOSIZE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
    };

    static ZORDER_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn detects_and_recovers_topmost_zorder_without_stealing_focus() {
        let _guard = ZORDER_TEST_LOCK.lock().unwrap();
        let class_name: Vec<u16> = "STATIC\0".encode_utf16().collect();
        let title: Vec<u16> = "KuroCatZOrderTest\0".encode_utf16().collect();
        unsafe {
            let hinst = GetModuleHandleW(std::ptr::null());
            let ex = WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
            let model = CreateWindowExW(
                ex,
                class_name.as_ptr(),
                title.as_ptr(),
                WS_POPUP,
                100,
                100,
                200,
                200,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                hinst,
                std::ptr::null(),
            );
            let fg = CreateWindowExW(
                ex,
                class_name.as_ptr(),
                title.as_ptr(),
                WS_POPUP,
                120,
                120,
                200,
                200,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                hinst,
                std::ptr::null(),
            );
            assert!(!model.is_null() && !fg.is_null());
            assert!(win_is_topmost(model));
            assert!(win_is_topmost(fg));

            // Place simulated foreground topmost window above model
            SetWindowPos(
                fg,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
            assert!(
                win_window_is_above(fg, model),
                "expected fg topmost window to be detected above model"
            );

            // Reassert model to HWND_TOPMOST (same call as win_gentle_reassert_topmost)
            SetWindowPos(
                model,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
            assert!(
                !win_window_is_above(fg, model),
                "expected model to sit above fg after HWND_TOPMOST reassert"
            );

            // Move fg away so rectangles no longer overlap (e.g. another monitor)
            SetWindowPos(fg, HWND_TOPMOST, 2000, 2000, 200, 200, SWP_NOACTIVATE);
            assert!(
                !win_window_is_above(fg, model),
                "non-overlapping fg window should never trigger topmost reorder"
            );

            // Verify SetWindowPos allows borderless pet window top headroom above y=0 (no Aero top-edge lock!)
            SetWindowPos(
                model,
                std::ptr::null_mut(),
                300,
                -70,
                0,
                0,
                SWP_NOSIZE
                    | windows_sys::Win32::UI::WindowsAndMessaging::SWP_NOZORDER
                    | SWP_NOACTIVATE,
            );
            let mut rc = windows_sys::Win32::Foundation::RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            assert_ne!(
                windows_sys::Win32::UI::WindowsAndMessaging::GetWindowRect(model, &mut rc),
                0
            );
            assert_eq!(rc.top, -70, "SetWindowPos should place pet window cleanly at y=-70 without top-edge clamp");

            let _ = DestroyWindow(fg);
            let _ = DestroyWindow(model);
        }

        // Verify elevation query runs safely without panicking
        let _ = win_is_elevated();
    }

    #[test]
    fn yields_below_topmost_toast_and_classifies_rdp_and_shell_flyouts() {
        let _guard = ZORDER_TEST_LOCK.lock().unwrap();
        assert!(is_remote_desktop_window("TscShellContainerClass", "mstsc.exe"));
        assert!(is_remote_desktop_window("AnyClass", "MSTSC.EXE"));
        assert!(is_remote_desktop_window("AnyClass", "msrdc.exe"));
        assert!(is_remote_desktop_window("AnyClass", "RustDesk.exe"));
        assert!(!is_remote_desktop_window("Chrome_WidgetWin_1", "chrome.exe"));
        assert!(!is_remote_desktop_window("UnrealWindow", "Game.exe"));

        assert!(is_system_shell_flyout_class("Windows.UI.Core.CoreWindow"));
        assert!(is_system_shell_flyout_class("XamlExplorerHostIslandWindow"));
        assert!(is_system_shell_flyout_class("ControlCenterWindow"));
        assert!(is_system_shell_flyout_class("NotifyIconOverflowWindow"));
        assert!(!is_system_shell_flyout_class("Shell_TrayWnd"));
        assert!(!is_system_shell_flyout_class("Progman"));

        assert!(is_plausible_toast_popup_size(360, 120)); // Telegram / Windows toast at 100% DPI
        assert!(is_plausible_toast_popup_size(720, 240)); // Toast at 200% DPI
        assert!(!is_plausible_toast_popup_size(20, 20));  // tiny hidden helper window
        assert!(!is_plausible_toast_popup_size(1920, 1080)); // fullscreen game/app

        // Verify win_place_below_hwnd cleanly slips model beneath a topmost notification popup
        // while keeping model topmost (drop_topmost = false) AND demotes when drop_topmost = true.
        let class_name: Vec<u16> = "STATIC\0".encode_utf16().collect();
        let title: Vec<u16> = "KuroCatYieldTest\0".encode_utf16().collect();
        unsafe {
            let hinst = GetModuleHandleW(std::ptr::null());
            let ex = WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
            let toast = CreateWindowExW(
                ex,
                class_name.as_ptr(),
                title.as_ptr(),
                WS_POPUP,
                200,
                200,
                340,
                110,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                hinst,
                std::ptr::null(),
            );
            let model = CreateWindowExW(
                ex,
                class_name.as_ptr(),
                title.as_ptr(),
                WS_POPUP,
                220,
                210,
                260,
                260,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                hinst,
                std::ptr::null(),
            );
            assert!(!toast.is_null() && !model.is_null());

            // Put model above toast first, then yield directly below toast.
            SetWindowPos(
                model,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
            assert!(win_window_is_above(model, toast));

            win_place_below_hwnd(model, toast, false);
            assert!(
                win_window_is_above(toast, model),
                "toast popup must sit above model after yielding"
            );
            assert!(
                win_is_topmost(model),
                "model must retain WS_EX_TOPMOST when yielding below a topmost toast"
            );

            // Simulate fullscreen Remote Desktop demotion (drop_topmost = true)
            win_place_below_hwnd(model, toast, true);
            assert!(
                !win_is_topmost(model),
                "model must drop WS_EX_TOPMOST when demoting behind fullscreen RDP"
            );

            let _ = DestroyWindow(model);
            let _ = DestroyWindow(toast);
        }
    }

    #[test]
    fn win7_rounded_overlay_region_clips_menu_and_toast_cleanly() {
        use windows_sys::Win32::Graphics::Gdi::{DeleteObject, PtInRegion};
        // Context menu card (radius 12) + update toast pill (radius 20)
        let rects = vec![
            10, 10, 224, 310, 12,
            60, 8, 340, 42, 20,
        ];
        unsafe {
            let rgn = build_rounded_overlay_hrgn(&rects);
            assert!(!rgn.is_null(), "CreateRoundRectRgn + CombineRgn should produce valid HRGN");
            assert_ne!(PtInRegion(rgn, 100, 150), 0, "inside context menu");
            assert_ne!(PtInRegion(rgn, 200, 24), 0, "inside update toast");
            assert_eq!(PtInRegion(rgn, 10, 10), 0, "sharp 12px corner tip should be rounded off");
        assert_eq!(PtInRegion(rgn, 350, 200), 0, "empty area outside overlays must be clipped away");
        DeleteObject(rgn as _);
    }
}
}

#[cfg(test)]
mod side_menu_layout_tests {
    use super::compute_side_menu_pos;

    #[test]
    fn places_menu_to_left_of_bottom_right_cat_with_zero_overlap() {
        // 1920x1040 monitor, cat at bottom-right (1580, 620, 315, 410)
        let pet = (1580, 620, 315, 410);
        let work = (0, 0, 1920, 1040);
        let menu = (266, 620);
        let (mx, my) = compute_side_menu_pos(pet, work, menu, 10, 10);
        assert_eq!(mx, 1580 - 266 - 10, "should open cleanly to the left of the cat");
        assert!(mx + menu.0 <= pet.0, "menu must NOT overlap the cat horizontally");
        assert_eq!(my, 620 + 410 - 620, "should align cleanly to cat bottom edge");
    }

    #[test]
    fn flips_menu_to_right_when_cat_sits_near_left_edge() {
        let pet = (16, 620, 315, 410);
        let work = (0, 0, 1920, 1040);
        let menu = (266, 620);
        let (mx, _my) = compute_side_menu_pos(pet, work, menu, 10, 10);
        assert_eq!(mx, 16 + 315 + 10, "should flip cleanly to the right of the cat");
        assert!(mx >= pet.0 + pet.2, "menu must NOT overlap the cat horizontally");
    }

    #[test]
    fn places_menu_above_cat_when_horizontal_space_is_tight() {
        let pet = (100, 560, 300, 300);
        let work = (0, 0, 520, 900);
        let menu = (266, 400);
        let (_mx, my) = compute_side_menu_pos(pet, work, menu, 10, 10);
        assert!(my + menu.1 <= pet.1, "should open cleanly above the cat");
    }

    #[test]
    fn places_scheme_a_298px_side_menu_with_zero_overlap() {
        assert!((super::SIDE_MENU_LOGICAL_W - 298.0).abs() < 1e-6);
        let pet = (1580, 620, 315, 410);
        let work = (0, 0, 1920, 1040);
        let menu = (298, 568);
        let (mx, my) = compute_side_menu_pos(pet, work, menu, 10, 10);
        assert_eq!(mx, 1580 - 298 - 10);
        assert!(mx + menu.0 <= pet.0);
        assert_eq!(my, 620 + 410 - 568);
    }

    #[test]
    fn places_tray_menu_cleanly_on_all_taskbar_edges_and_overflow_drawer() {
        let full = (0, 0, 1920, 1080);
        let menu = (298, 608);
        let pad = 10;

        // Bottom taskbar (standard Windows): anchored directly above taskbar, horizontally centered over icon & clamped
        let work_bottom = (0, 0, 1920, 1032);
        let (bx, by) = super::compute_tray_menu_pos((1750, 1056), full, work_bottom, menu, pad);
        assert_eq!(bx, 1750 - 149);
        assert_eq!(by, 1032 - 608 - 10);

        // Win11 hidden-icons overflow popup near right edge: clamps cleanly to right margin and sits snug above taskbar
        let (ox, oy) = super::compute_tray_menu_pos((1850, 960), full, work_bottom, menu, pad);
        assert_eq!(ox, 1920 - 298 - 10);
        assert_eq!(oy, 1032 - 608 - 10);

        // Top taskbar: opens cleanly below top bar
        let work_top = (0, 48, 1920, 1032);
        let (tx, ty) = super::compute_tray_menu_pos((1700, 20), full, work_top, menu, pad);
        assert_eq!(tx, 1700 - 149);
        assert_eq!(ty, 48 + 10);

        // Left vertical taskbar: opens cleanly to right of taskbar
        let work_left = (64, 0, 1856, 1080);
        let (lx, ly) = super::compute_tray_menu_pos((32, 950), full, work_left, menu, pad);
        assert_eq!(lx, 64 + 10);
        assert_eq!(ly, 1080 - 608 - 10);

        // Right vertical taskbar: opens cleanly to left of taskbar
        let work_right = (0, 0, 1856, 1080);
        let (rx, ry) = super::compute_tray_menu_pos((1890, 950), full, work_right, menu, pad);
        assert_eq!(rx, 1856 - 298 - 10);
        assert_eq!(ry, 1080 - 608 - 10);

        // Negative-X secondary monitor (150% DPI scaled work area)
        let full_sec = (-2880, 0, 2880, 1620);
        let work_sec = (-2880, 0, 2880, 1548);
        let (sx, sy) = super::compute_tray_menu_pos((-120, 1580), full_sec, work_sec, (447, 912), 15);
        assert_eq!(sx, -447 - 15);
        assert_eq!(sy, 1548 - 912 - 15);
    }

    #[test]
    fn drag_clamp_allows_cat_ears_to_reach_top_of_screen_without_losing_window() {
        // 1920x1080 virtual desktop, 420x440 window: transparent top headroom (~75px) may go above y=0
        let (x, y) = super::clamp_pet_drag_position(500, -140, 420, 440, 0, 0, 1920, 1080);
        assert_eq!(x, 500);
        assert_eq!(y, -75, "cat window should smoothly slide up by ~17% headroom so ears touch y=0");

        // Trying to drag way off-screen left/right/bottom allows intentional deep peek push (>=24%)
        // while keeping >=72% of the pet window safely reachable on-screen.
        let (lx, by) = super::clamp_pet_drag_position(-500, 2000, 420, 440, 0, 0, 1920, 1080);
        assert_eq!(lx, -118);
        let (rx, _) = super::clamp_pet_drag_position(4000, 300, 420, 440, 0, 0, 1920, 1080);
        assert_eq!(rx, 1920 - 420 + 118);
        assert!(by <= 1080 - 240 && by >= 700, "pet body stays safely visible at bottom edge");
    }

    #[test]
    fn peek_silhouette_hitbox_covers_head_and_gripping_hands_on_both_edges() {
        // Left peek: head & gripping hands near left edge are interactive; far right is click-through
        assert_eq!(super::is_over_interactive_silhouette(0.05, 0.50, "65", "left"), (true, true));
        assert_eq!(super::is_over_interactive_silhouette(0.35, 0.50, "65", "left"), (true, true));
        assert_eq!(super::is_over_interactive_silhouette(0.16, 0.25, "65", "left"), (true, true));
        assert_eq!(super::is_over_interactive_silhouette(0.80, 0.50, "65", "left"), (false, false));

        // Right peek: head & gripping hands near right edge are interactive; far left is click-through
        assert_eq!(super::is_over_interactive_silhouette(0.95, 0.50, "65", "right"), (true, true));
        assert_eq!(super::is_over_interactive_silhouette(0.65, 0.50, "65", "right"), (true, true));
        assert_eq!(super::is_over_interactive_silhouette(0.84, 0.75, "65", "right"), (true, true));
        assert_eq!(super::is_over_interactive_silhouette(0.20, 0.50, "65", "right"), (false, false));

        // Normal stance: tail hitbox (including upper/outer resting 3D & 2D tail tip) is interactive without click-through
        assert_eq!(super::is_over_interactive_silhouette(0.80, 0.58, "65", "none"), (true, false));
        assert_eq!(super::is_over_interactive_silhouette(0.92, 0.42, "65", "none"), (true, false));
        assert_eq!(super::is_over_interactive_silhouette(0.80, 0.58, "98", "none"), (true, false));
        assert_eq!(super::is_over_interactive_silhouette(0.90, 0.42, "98", "none"), (true, false));
        assert_eq!(super::is_over_interactive_silhouette(0.80, 0.58, "108", "none"), (true, false));
        assert_eq!(super::is_over_interactive_silhouette(0.88, 0.42, "108", "none"), (true, false));
    }

    #[test]
    fn corner_safe_peek_detection_guards_all_four_corners_and_triggers_on_mid_edge() {
        // 1920x1040 work area, 420x440 pet window (deep_side = 101px, mild_side = 34px)
        let (wx, wy, ww, wh) = (0, 0, 1920, 1040);
        let (win_w, win_h) = (420, 440);

        // All four 120px corner safe zones NEVER trigger — even with deep push OR cursor pinned in corner!
        assert_eq!(super::detect_corner_safe_peek_edge(1860, 980, 1618, 600, win_w, win_h, wx, wy, ww, wh), "none");
        assert_eq!(super::detect_corner_safe_peek_edge(1918, 1035, 1618, 600, win_w, win_h, wx, wy, ww, wh), "none");
        assert_eq!(super::detect_corner_safe_peek_edge(1860, 60, 1618, 0, win_w, win_h, wx, wy, ww, wh), "none");
        assert_eq!(super::detect_corner_safe_peek_edge(1918, 5, 1618, 0, win_w, win_h, wx, wy, ww, wh), "none");
        assert_eq!(super::detect_corner_safe_peek_edge(60, 980, -118, 600, win_w, win_h, wx, wy, ww, wh), "none");
        assert_eq!(super::detect_corner_safe_peek_edge(2, 1035, -118, 600, win_w, win_h, wx, wy, ww, wh), "none");
        assert_eq!(super::detect_corner_safe_peek_edge(60, 60, -118, 0, win_w, win_h, wx, wy, ww, wh), "none");
        assert_eq!(super::detect_corner_safe_peek_edge(2, 5, -118, 0, win_w, win_h, wx, wy, ww, wh), "none");

        // Mid-edge deep push (>= 24% = 101px) triggers left/right cleanly
        assert_eq!(super::detect_corner_safe_peek_edge(90, 500, -105, 300, win_w, win_h, wx, wy, ww, wh), "left");
        assert_eq!(super::detect_corner_safe_peek_edge(1820, 500, 1605, 300, win_w, win_h, wx, wy, ww, wh), "right");

        // Mid-edge cursor pinned (<= 8px) with mild push (>= 8% = 34px) triggers left/right cleanly
        assert_eq!(super::detect_corner_safe_peek_edge(6, 500, -40, 300, win_w, win_h, wx, wy, ww, wh), "left");
        assert_eq!(super::detect_corner_safe_peek_edge(1914, 500, 1540, 300, win_w, win_h, wx, wy, ww, wh), "right");

        // Mild push WITHOUT cursor pin does NOT trigger
        assert_eq!(super::detect_corner_safe_peek_edge(90, 500, -40, 300, win_w, win_h, wx, wy, ww, wh), "none");
        assert_eq!(super::detect_corner_safe_peek_edge(1820, 500, 1540, 300, win_w, win_h, wx, wy, ww, wh), "none");

        // Top / bottom mid-edges NEVER trigger (left/right vertical edges only)
        assert_eq!(super::detect_corner_safe_peek_edge(960, 2, 750, -75, win_w, win_h, wx, wy, ww, wh), "none");
        assert_eq!(super::detect_corner_safe_peek_edge(960, 1038, 750, 700, win_w, win_h, wx, wy, ww, wh), "none");
    }

    #[test]
    fn macos_drag_delta_converts_quartz_y_down_to_appkit_y_up_with_clamping() {
        // Single M3 MacBook Retina logical display: 1512x982 pts, AppKit origin (0, 0)
        let union = super::macos_screens_union(&[(0.0, 0.0, 1512.0, 982.0)]).unwrap();
        assert_eq!(union, (0.0, 0.0, 1512.0, 982.0));

        let bounds = super::macos_drag_bounds(420.0, 440.0, union.0, union.1, union.2, union.3);
        // side_margin = round(420 * 0.28) = 118, top_headroom = 75, min_visible_h = 299
        assert_eq!(bounds, (-118.0, 1210.0, -141.0, 617.0));

        // Dragging right +100pt and UP -120pt in Quartz Y-down must move AppKit origin (+100, +120)
        let (nx, ny) =
            super::macos_drag_target_origin((500.0, 200.0), (600.0, 500.0), (700.0, 380.0), bounds);
        assert_eq!((nx, ny), (600.0, 320.0));

        // Dragging far UP lets ~17% transparent headspace slide past top bezel (982 - 440 + 75 = 617)
        let (tx, ty) =
            super::macos_drag_target_origin((500.0, 200.0), (600.0, 500.0), (600.0, -400.0), bounds);
        assert_eq!((tx, ty), (500.0, 617.0));

        // Dragging far DOWN keeps >=68% visible above bottom edge (0 + 299 - 440 = -141)
        let (bx, by) =
            super::macos_drag_target_origin((500.0, 200.0), (600.0, 500.0), (600.0, 1800.0), bounds);
        assert_eq!((bx, by), (500.0, -141.0));

        // Dragging far LEFT / RIGHT clamps to 28% side margins (enough for >=24% Edge-Peek push!)
        let (lx, _) =
            super::macos_drag_target_origin((500.0, 200.0), (600.0, 500.0), (-900.0, 500.0), bounds);
        let (rx, _) =
            super::macos_drag_target_origin((500.0, 200.0), (600.0, 500.0), (2900.0, 500.0), bounds);
        assert_eq!(lx, -118.0);
        assert_eq!(rx, 1210.0);
    }

    #[test]
    fn macos_drag_spans_multi_monitor_union_across_negative_external_display() {
        // External monitor to the left at (-2304, 120, 2304x1296) + primary at (0, 0, 1512x982)
        let union = super::macos_screens_union(&[
            (0.0, 0.0, 1512.0, 982.0),
            (-2304.0, 120.0, 2304.0, 1296.0),
        ])
        .unwrap();
        assert_eq!(union, (-2304.0, 0.0, 1512.0, 1416.0));
        assert_eq!(super::macos_screens_union(&[]), None);

        let bounds = super::macos_drag_bounds(420.0, 440.0, union.0, union.1, union.2, union.3);
        assert_eq!(bounds, (-2422.0, 1210.0, -141.0, 1051.0));

        // Moving left by 800pt and up by 500pt crosses cleanly into the negative-X external display
        let (nx, ny) = super::macos_drag_target_origin(
            (100.0, 200.0),
            (300.0, 600.0),
            (-500.0, 100.0),
            bounds,
        );
        assert_eq!((nx, ny), (-700.0, 700.0));
    }

    #[test]
    fn macos_retina_logical_edge_peek_bounds_and_snap_origin() {
        // Retina 2x primary 1512x982 logical pts (visibleFrame excludes 70pt Dock + 37pt Menu Bar)
        // plus negative-X external display (-2304, 120, 2304x1296, visibleFrame height 1271).
        let primary_h = 982.0;
        let screens = [
            ((0.0, 0.0, 1512.0, 982.0), (0.0, 70.0, 1512.0, 875.0)),
            ((-2304.0, 120.0, 2304.0, 1296.0), (-2304.0, 120.0, 2304.0, 1271.0)),
        ];

        // Quartz cursor at mid-height on primary right edge: cg=(1506, 482) -> AppKit=(1506, 500)
        let (ak_x, ak_y) = super::macos_quartz_to_appkit_point(1506.0, 482.0, primary_h);
        assert_eq!((ak_x, ak_y), (1506.0, 500.0));
        let vis = super::macos_active_visible_frame(&screens, ak_x, ak_y).unwrap();
        assert_eq!(vis, (0.0, 70.0, 1512.0, 875.0));

        // Deep right push (110pt >= 24% of 420pt) at AppKit origin (1202, 280) triggers "right"
        let edge = super::detect_corner_safe_peek_edge(
            ak_x.round() as i32,
            ak_y.round() as i32,
            1202,
            280,
            420,
            440,
            vis.0 as i32,
            vis.1 as i32,
            vis.2 as i32,
            vis.3 as i32,
        );
        assert_eq!(edge, "right");

        // Flush logical-point snap aligns right edge cleanly to 1512 - 420 = 1092 (ZERO 2x scaling bug!)
        let snap = super::macos_peek_snap_origin("right", 280.0, 420.0, 440.0, vis).unwrap();
        assert_eq!(snap, (1092.0, 280.0));
        // Out-of-range Y clamps into [70, 70 + 875 - 440 = 505] (never under Dock or menu bar)
        assert_eq!(super::macos_peek_snap_origin("right", 10.0, 420.0, 440.0, vis), Some((1092.0, 70.0)));
        assert_eq!(super::macos_peek_snap_origin("right", 700.0, 420.0, 440.0, vis), Some((1092.0, 505.0)));

        // Bottom-right corner above Dock (Quartz y = 892 -> AppKit y = 90, only 20pt above Dock vy=70) NEVER triggers
        let (corner_x, corner_y) = super::macos_quartz_to_appkit_point(1480.0, 892.0, primary_h);
        assert_eq!((corner_x, corner_y), (1480.0, 90.0));
        assert_eq!(
            super::detect_corner_safe_peek_edge(
                corner_x as i32,
                corner_y as i32,
                1202,
                70,
                420,
                440,
                vis.0 as i32,
                vis.1 as i32,
                vis.2 as i32,
                vis.3 as i32,
            ),
            "none"
        );

        // External negative-X display left edge: Quartz (-2300, 232) -> AppKit (-2300, 750)
        let (ext_x, ext_y) = super::macos_quartz_to_appkit_point(-2300.0, 232.0, primary_h);
        assert_eq!((ext_x, ext_y), (-2300.0, 750.0));
        let ext_vis = super::macos_active_visible_frame(&screens, ext_x, ext_y).unwrap();
        assert_eq!(ext_vis, (-2304.0, 120.0, 2304.0, 1271.0));
        assert_eq!(
            super::detect_corner_safe_peek_edge(
                ext_x as i32,
                ext_y as i32,
                -2348,
                520,
                420,
                440,
                ext_vis.0 as i32,
                ext_vis.1 as i32,
                ext_vis.2 as i32,
                ext_vis.3 as i32,
            ),
            "left"
        );
        assert_eq!(
            super::macos_peek_snap_origin("left", 520.0, 420.0, 440.0, ext_vis),
            Some((-2304.0, 520.0))
        );
    }

    #[test]
    fn linux_native_drag_clamp_allows_edge_peek_and_compact_scales() {
        let screen = Some((0, 0, 1920, 1080));
        assert_eq!(super::clamp_linux_drag_pos(-500, -500, 147, 154, screen), (-51, -39));
        assert_eq!(
            super::clamp_linux_drag_pos(4000, 4000, 147, 154, screen),
            (1920 - 147 + 51, 1080 - 69)
        );
        assert_eq!(super::clamp_linux_drag_pos(640, 320, 420, 440, screen), (640, 320));
        assert_eq!(super::clamp_linux_drag_pos(-200, 300, 147, 154, None), (-200, 300));
    }

    #[test]
    fn startup_offscreen_visibility_recovers_missing_pet_while_preserving_edge_peek() {
        let primary = [(0, 0, 1920, 1080)];
        let dual = [(0, 0, 1920, 1080), (-1920, 0, 1920, 1080)];

        // Normal on-screen placement
        assert!(super::is_window_visible_on_monitors(1472, 624, 420, 440, &primary));
        // Legitimate left/right Edge-Peek (~35% visible on-screen) is preserved
        assert!(super::is_window_visible_on_monitors(-260, 300, 420, 440, &primary));
        assert!(super::is_window_visible_on_monitors(1760, 300, 420, 440, &primary));
        // Secondary left monitor when still connected
        assert!(super::is_window_visible_on_monitors(-1000, 400, 420, 440, &dual));
        // Unplugged secondary monitor -> off-screen on primary-only setup (#214)
        assert!(!super::is_window_visible_on_monitors(-1000, 400, 420, 440, &primary));
        assert!(!super::is_window_visible_on_monitors(2400, 400, 420, 440, &primary));
        // Windows minimized (-32000) and Win7 ULW parked (-16000) sentinels are always rejected
        assert!(super::is_sentinel_offscreen_pos(-32000, -32000));
        assert!(super::is_sentinel_offscreen_pos(-16000, -16000));
        assert!(!super::is_window_visible_on_monitors(-32000, -32000, 420, 440, &primary));
        assert!(!super::is_window_visible_on_monitors(-16000, -16000, 420, 440, &primary));
    }

    #[test]
    fn linux_wm_clamped_edge_peek_triggers_mid_edge_and_never_in_corners() {
        // 1920x1040 work area (e.g. GNOME Mutter / KDE KWin / XFCE clamping window inside work area)
        let (wx, wy, ww, wh) = (0, 0, 1920, 1040);
        let (win_w, win_h) = (420, 440);

        // Clamped left edge (`win_x == 0`) with cursor pinned mid-height -> triggers "left"
        assert_eq!(
            super::detect_linux_edge_peek_after_drag(4, 500, 0, 280, win_w, win_h, wx, wy, ww, wh),
            "left"
        );
        // Clamped right edge (`win_x + win_w == 1920`) with cursor pinned mid-height -> triggers "right"
        assert_eq!(
            super::detect_linux_edge_peek_after_drag(1914, 500, 1500, 280, win_w, win_h, wx, wy, ww, wh),
            "right"
        );

        // All four 120px corners NEVER trigger even when clamped & cursor pinned!
        assert_eq!(
            super::detect_linux_edge_peek_after_drag(2, 60, 0, 0, win_w, win_h, wx, wy, ww, wh),
            "none"
        );
        assert_eq!(
            super::detect_linux_edge_peek_after_drag(2, 980, 0, 600, win_w, win_h, wx, wy, ww, wh),
            "none"
        );
        assert_eq!(
            super::detect_linux_edge_peek_after_drag(1918, 60, 1500, 0, win_w, win_h, wx, wy, ww, wh),
            "none"
        );
        assert_eq!(
            super::detect_linux_edge_peek_after_drag(1918, 980, 1500, 600, win_w, win_h, wx, wy, ww, wh),
            "none"
        );

        // Normal edge parking with cursor inside the cat (NOT pinned <= 12px) does NOT trigger
        assert_eq!(
            super::detect_linux_edge_peek_after_drag(180, 500, 0, 280, win_w, win_h, wx, wy, ww, wh),
            "none"
        );
        assert_eq!(
            super::detect_linux_edge_peek_after_drag(1740, 500, 1500, 280, win_w, win_h, wx, wy, ww, wh),
            "none"
        );

        // Unclamped Linux WM (deep off-edge push >= 24% mid-height) also triggers cleanly
        assert_eq!(
            super::detect_linux_edge_peek_after_drag(95, 500, -110, 280, win_w, win_h, wx, wy, ww, wh),
            "left"
        );
        assert_eq!(
            super::detect_linux_edge_peek_after_drag(1825, 500, 1610, 280, win_w, win_h, wx, wy, ww, wh),
            "right"
        );
    }

    #[test]
    fn banner_hit_limit_covers_toast_at_mini_scales() {
        // 100% scale (~440px tall): preserves classic 19% top band (~83.6px)
        assert!((super::banner_hit_ry_limit(440.0) - 0.19).abs() < 1e-6);
        // 36% scale (~160px tall): 54/160 = 0.3375 so 54px toast stays 100% clickable
        let lim36 = super::banner_hit_ry_limit(160.0);
        assert!(lim36 * 160.0 >= 53.9 && lim36 <= 0.55);
        // 20% mini scale (~95px tall): clamped at 55% so toast never steals the whole cat
        let lim20 = super::banner_hit_ry_limit(95.0);
        assert!((lim20 - 0.55).abs() < 1e-6);
    }

    #[test]
    fn linux_webkit_env_avoids_stale_shm_ghosting_on_modern_webkit() {
        // Intel/AMD Mesa on Ubuntu 22.04/24.04 (WebKitGTK 2.50.4): native DMABUF stays enabled
        let mesa = super::select_linux_webkit_env(
            Some((2, 50, 4)),
            false,
            false,
            false,
            false,
            true,
            true,
            false,
            false,
        );
        assert!(!mesa.disable_dmabuf);
        assert!(!mesa.force_shm);
        assert!(!mesa.disable_nv_explicit_sync);
        assert!(mesa.prefer_x11);

        // NVIDIA on WebKitGTK 2.50.4: uses WEBKIT_DMABUF_RENDERER_FORCE_SHM=1 instead of DISABLE_DMABUF
        let nv_modern = super::select_linux_webkit_env(
            Some((2, 50, 4)),
            false,
            false,
            true,
            false,
            true,
            true,
            false,
            false,
        );
        assert!(nv_modern.force_shm);
        assert!(!nv_modern.disable_dmabuf);
        assert!(nv_modern.disable_nv_explicit_sync);

        // Legacy KylinOS WebKitGTK 2.38 (< 2.44): keeps WEBKIT_DISABLE_DMABUF_RENDERER=1
        let kylin_legacy = super::select_linux_webkit_env(
            Some((2, 38, 6)),
            false,
            false,
            false,
            true,
            false,
            true,
            false,
            false,
        );
        assert!(!kylin_legacy.force_shm);
        assert!(kylin_legacy.disable_dmabuf);
        assert!(!kylin_legacy.prefer_x11);

        // Explicit user override always wins
        let overridden = super::select_linux_webkit_env(
            Some((2, 54, 1)),
            true,
            true,
            true,
            true,
            true,
            true,
            false,
            true,
        );
        assert!(!overridden.force_shm);
        assert!(!overridden.disable_dmabuf);
        assert!(!overridden.disable_nv_explicit_sync);
        assert!(!overridden.prefer_x11);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_webkit_version_probe_never_loads_webkit_4_0() {
        // Must safely query the linked webkit2gtk-4.1 (libsoup3) without pulling in libsoup2.
        let ver = super::probe_linux_webkitgtk_version();
        if let Some((major, minor, _)) = ver {
            assert_eq!(major, 2);
            assert!(minor >= 32);
        }
    }

    #[test]
    fn edge_peek_snap_and_resize_preserve_flush_bezel_alignment() {
        let (wx, wy, ww, wh) = (0, 0, 1920, 1040);
        // 65%, 98% & 108% layouts across 0.5x / 1.0x / 1.25x scales snap flush to wx (left) & wx+ww (right)
        for (layout, scale) in [
            ("65", 0.5),
            ("65", 1.0),
            ("65", 1.25),
            ("98", 0.5),
            ("98", 1.0),
            ("98", 1.25),
            ("108", 0.5),
            ("108", 1.0),
            ("108", 1.25),
        ] {
            let (lw, lh) = super::window_dimensions(layout, scale);
            let (w, h) = (lw as i32, lh as i32);
            let left = super::compute_edge_peek_snap_pos("left", 300, w, h, wx, wy, ww, wh).unwrap();
            assert_eq!(left.0, wx, "left edge must be flush for {layout} @ {scale}");
            let right = super::compute_edge_peek_snap_pos("right", 300, w, h, wx, wy, ww, wh).unwrap();
            assert_eq!(right.0 + w, wx + ww, "right edge must be flush for {layout} @ {scale}");
        }

        // Resizing while in LEFT Edge-Peek stays flush at x=0 instead of pulling inward!
        let left_resized = super::compute_anchored_resize_pos("left", 0, 280, 420, 440, 540, 456);
        assert_eq!(left_resized.0, 0);
        assert_eq!(left_resized.1, 272);

        // Resizing while in RIGHT Edge-Peek stays flush at x+w == 1920!
        let right_resized = super::compute_anchored_resize_pos("right", 1500, 280, 420, 440, 540, 456);
        assert_eq!(right_resized.0 + 540, 1920);
        assert_eq!(right_resized.1, 272);

        // Normal (non-peek) resize keeps bottom-right anchor
        let normal_resized = super::compute_anchored_resize_pos("none", 1472, 532, 420, 440, 540, 456);
        assert_eq!(normal_resized, (1352, 516));
    }

    #[test]
    fn click_through_lock_persists_in_settings_json() {
        let mut s = crate::config::AppSettings::default();
        s.click_through_locked = true;
        let json = serde_json::to_string(&s).expect("serialize settings");
        let parsed: crate::config::AppSettings = serde_json::from_str(&json).expect("deserialize settings");
        assert!(parsed.click_through_locked, "clickThroughLocked must round-trip as true");
    }

    #[test]
    fn should_cancel_handover_stage_preserves_pure_cast_breed_switch() {
        let mut base = crate::config::AppSettings::default();
        base.cat_breed = "black".to_string();
        base.render_mode = "3d".to_string();
        base.lao_wu_handover = true;

        // Identical settings never cancel an active handover stage.
        assert!(!super::should_cancel_handover_stage_on_settings_change(&base, &base));

        // Pure 3D cast breed switch keeps the expanded desktop stage open for reuse/coalescing.
        let mut pure_switch = base.clone();
        pure_switch.cat_breed = "calico".to_string();
        assert!(!super::should_cancel_handover_stage_on_settings_change(&base, &pure_switch));

        // Switching into or out of 2D-only dafeiyu MUST cancel the stage.
        let mut to_dafeiyu = base.clone();
        to_dafeiyu.cat_breed = "dafeiyu".to_string();
        assert!(super::should_cancel_handover_stage_on_settings_change(&base, &to_dafeiyu));
        assert!(super::should_cancel_handover_stage_on_settings_change(&to_dafeiyu, &base));

        // Changing scale, layout, render_mode, or disabling lao_wu_handover MUST cancel the stage.
        let mut scaled = pure_switch.clone();
        scaled.scale = 1.25;
        assert!(super::should_cancel_handover_stage_on_settings_change(&base, &scaled));

        let mut mode_2d = pure_switch.clone();
        mode_2d.render_mode = "2d".to_string();
        assert!(super::should_cancel_handover_stage_on_settings_change(&base, &mode_2d));

        let mut handover_off = pure_switch.clone();
        handover_off.lao_wu_handover = false;
        assert!(super::should_cancel_handover_stage_on_settings_change(&base, &handover_off));
    }

    #[cfg(any(windows, test))]
    #[test]
    fn true_fullscreen_classifier_distinguishes_maximized_from_fullscreen_and_excludes_ime() {
        let mon = (0, 0, 1920, 1080);
        let work_with_taskbar = (0, 0, 1920, 1032);

        // Normal maximized browser/editor with visible taskbar: must NOT trigger fullscreen yield!
        assert!(!super::is_true_fullscreen_rect((0, 0, 1920, 1032), mon, work_with_taskbar, true));
        // Normal maximized app with auto-hidden taskbar (work == mon) still has WS_CAPTION + IsZoomed: must NOT trigger!
        assert!(!super::is_true_fullscreen_rect((0, 0, 1920, 1080), mon, mon, true));
        // True fullscreen HTML5 video / PotPlayer / borderless game covering taskbar: MUST trigger!
        assert!(super::is_true_fullscreen_rect((0, 0, 1920, 1080), mon, work_with_taskbar, false));
        assert!(super::is_true_fullscreen_rect((0, 0, 1920, 1080), mon, work_with_taskbar, true));
        // True fullscreen with auto-hidden taskbar (no WS_CAPTION): MUST trigger!
        assert!(super::is_true_fullscreen_rect((0, 0, 1920, 1080), mon, mon, false));

        // IME overlay classes must be excluded from toast-yield Z-order churn
        assert!(super::is_ime_overlay_class("SoPY_Comp"));
        assert!(super::is_ime_overlay_class("MSCTFIME UI"));
        assert!(super::is_ime_overlay_class("Microsoft.IME.UIManager.CandidateWindow.Host"));
        assert!(super::is_ime_overlay_class("WeTypeCandidateWnd"));
        assert!(!super::is_ime_overlay_class("Qt5QWindowToolSaveBits"));
        assert!(!super::is_ime_overlay_class("Chrome_WidgetWin_1"));
    }

    #[cfg(any(windows, test))]
    #[test]
    fn screenshot_overlay_classifier_yields_to_snipaste_pixpin_and_im_capture_without_false_positives() {
        // Dedicated screenshot/pin utilities: yield for BOTH F1 fullscreen capture AND F3 large pins when topmost
        assert!(super::is_screenshot_overlay_window("Snipaste.exe", true, true));
        assert!(super::is_screenshot_overlay_window("snipaste.exe", true, false));
        assert!(super::is_screenshot_overlay_window("PixPin.exe", true, true));
        assert!(super::is_screenshot_overlay_window("pixpin.exe", true, false));
        assert!(super::is_screenshot_overlay_window("ScreenClippingHost.exe", true, true));
        assert!(super::is_screenshot_overlay_window("ShareX.exe", true, false));
        assert!(super::is_screenshot_overlay_window("FSCapture.exe", true, true));
        // Non-topmost Snipaste/PixPin settings windows must NOT force yield
        assert!(!super::is_screenshot_overlay_window("Snipaste.exe", false, false));
        assert!(!super::is_screenshot_overlay_window("PixPin.exe", false, false));

        // IM built-in screenshot overlays (WeChat/QQ/Feishu/DingTalk): ONLY when BOTH topmost AND fullscreen
        assert!(super::is_screenshot_overlay_window("WeChat.exe", true, true));
        assert!(super::is_screenshot_overlay_window("Weixin.exe", true, true));
        assert!(super::is_screenshot_overlay_window("QQ.exe", true, true));
        assert!(super::is_screenshot_overlay_window("Feishu.exe", true, true));
        // Normal or pinned non-fullscreen chat windows must NOT trigger yield!
        assert!(!super::is_screenshot_overlay_window("WeChat.exe", true, false));
        assert!(!super::is_screenshot_overlay_window("WeChat.exe", false, true));
        assert!(!super::is_screenshot_overlay_window("QQ.exe", true, false));
        // Unrelated browsers/editors must NEVER trigger screenshot overlay yield
        assert!(!super::is_screenshot_overlay_window("chrome.exe", true, true));
        assert!(!super::is_screenshot_overlay_window("Code.exe", true, true));
    }

    #[cfg(any(windows, test))]
    #[test]
    fn d3d_exclusive_fullscreen_always_yields_when_overlapping_without_blocking_borderless_games() {
        use super::{classify_fg_yield_decision, WinFgYieldDecision};

        // True D3D/Vulkan exclusive fullscreen overlapping KuroCat MUST yield even when yield_on_fullscreen=false
        assert_eq!(
            classify_fg_yield_decision(true, true, true, true, false, false, false),
            WinFgYieldDecision::DemoteD3dExclusive
        );
        // Same-monitor mode-switch (e.g. 1280x960 exclusive game while pet sat at bottom-right) MUST yield too
        assert_eq!(
            classify_fg_yield_decision(true, true, false, true, false, false, false),
            WinFgYieldDecision::DemoteD3dExclusive
        );
        // Dual-monitor: D3D exclusive game on Monitor 1, KuroCat on Monitor 2 -> stay visible on Monitor 2
        assert_eq!(
            classify_fg_yield_decision(true, false, false, true, false, false, false),
            WinFgYieldDecision::None
        );
        // Borderless fullscreen game: stays visible when yield_on_fullscreen=false, yields when true
        assert_eq!(
            classify_fg_yield_decision(true, true, true, false, false, true, false),
            WinFgYieldDecision::None
        );
        assert_eq!(
            classify_fg_yield_decision(true, true, true, false, true, true, false),
            WinFgYieldDecision::DemoteFullscreenOrRdp
        );
        // Fullscreen Remote Desktop yields even when yield_on_fullscreen=false
        assert_eq!(
            classify_fg_yield_decision(true, true, true, false, false, false, true),
            WinFgYieldDecision::DemoteFullscreenOrRdp
        );
        // Ignored shell / own window / iconic foreground must NEVER trigger yield
        assert_eq!(
            classify_fg_yield_decision(false, true, true, true, true, true, true),
            WinFgYieldDecision::None
        );
    }

    #[cfg(any(windows, test))]
    #[test]
    fn zorder_guard_deduplicates_demote_and_avoids_d3d_swapchain_churn() {
        use std::time::Duration;

        // First entry into D3D exclusive while KuroCat is topmost -> demote ONCE
        assert!(super::should_issue_demote(
            false,
            0,
            1001,
            true,
            true,
            Duration::from_secs(5),
        ));
        // If DXGI/DWM already dropped our WS_EX_TOPMOST during D3D exclusive -> skip SetWindowPos completely
        assert!(!super::should_issue_demote(
            false,
            0,
            1001,
            false,
            true,
            Duration::from_secs(5),
        ));
        // Steady-state yielded behind same fullscreen HWND with WS_EX_TOPMOST cleared -> zero SetWindowPos
        assert!(!super::should_issue_demote(
            true,
            1001,
            1001,
            false,
            false,
            Duration::from_secs(10),
        ));
        // Same target while async main-thread demote hasn't settled yet (<450ms) -> do not double-queue
        assert!(!super::should_issue_demote(
            true,
            1001,
            1001,
            true,
            true,
            Duration::from_millis(200),
        ));
        // Same target if WS_EX_TOPMOST somehow came back after settle window (>=450ms) -> re-demote once
        assert!(super::should_issue_demote(
            true,
            1001,
            1001,
            true,
            true,
            Duration::from_millis(500),
        ));
        // Switching to a different non-D3D fullscreen target HWND -> demote behind the new window
        assert!(super::should_issue_demote(
            true,
            1001,
            2002,
            false,
            false,
            Duration::from_millis(100),
        ));
    }

    #[cfg(any(windows, test))]
    #[test]
    fn zorder_guard_throttles_enum_and_caps_reasserts_during_active_games() {
        use std::time::Duration;

        let mut g = super::WinZOrderGuardState::default();

        // 1. Desktop vs active game check and EnumWindows intervals
        assert_eq!(g.check_interval(false), Duration::from_millis(200));
        assert_eq!(g.check_interval(true), Duration::from_millis(450));
        assert_eq!(g.enum_scan_interval(false), Duration::from_millis(900));
        assert_eq!(g.enum_scan_interval(true), Duration::from_millis(3000));

        // 2. While yielded behind a D3D exclusive fullscreen game: slow O(1) check, ZERO EnumWindows
        g.on_foreground_observed(100);
        assert!(g.should_run_guard_tick(Duration::from_millis(10), true));
        g.fg_just_changed = false;
        g.yielded_notopmost = true;
        g.yielded_by_fg = true;
        g.yielded_d3d_exclusive = true;
        g.yielded_target_hwnd = 100;
        assert_eq!(g.check_interval(true), Duration::from_millis(800));
        assert!(!g.should_run_enum_scan(
            true,
            true,
            true,
            Duration::from_secs(60),
            Duration::from_secs(60),
        ));

        // 3. The moment D3D exclusive ends (same HWND switched to windowed OR Alt-Tab), scan immediately
        //    to confirm no flyout and restore HWND_TOPMOST cleanly
        assert!(g.should_run_enum_scan(
            true,
            false,
            true,
            Duration::from_millis(50),
            Duration::from_secs(60),
        ));
        g.clear_yield();

        // 4. Borderless game fighting Z-order: strictly capped at 2 reasserts per foreground HWND
        //    and NEVER resets on clean ticks while the same game HWND stays foreground
        g.on_foreground_observed(200);
        assert!(g.should_run_enum_scan(
            true,
            false,
            false,
            Duration::from_millis(0),
            Duration::from_secs(10),
        ));
        g.fg_just_changed = false;
        assert!(g.can_reassert_now(false, true, Duration::from_secs(10)));
        g.record_reassert(true);
        assert_eq!(g.reassert_attempts, 1);
        assert!(g.pending_verify);

        // During 700ms cooldown after attempt #1, do NOT waste EnumWindows scans
        assert!(!g.should_run_enum_scan(
            true,
            false,
            false,
            Duration::from_millis(450),
            Duration::from_millis(450),
        ));
        // After 700ms cooldown, run one follow-up verify scan
        assert!(g.should_run_enum_scan(
            true,
            false,
            false,
            Duration::from_millis(750),
            Duration::from_millis(750),
        ));
        // Even if the game briefly let KuroCat stay on top for 40s, heavy_gpu_active keeps the
        // per-HWND counter intact so periodic game self-promotion cannot ping-pong forever
        g.on_enum_clean_topmost(true, Duration::from_secs(40));
        assert_eq!(g.reassert_attempts, 1);
        assert!(!g.pending_verify);
        // Attempt #2 succeeds when game promotes itself again
        assert!(g.can_reassert_now(false, true, Duration::from_secs(2)));
        g.record_reassert(true);
        assert_eq!(g.reassert_attempts, 2);
        assert!(!g.pending_verify);

        // Budget exhausted: refuse both fg_above and lost_topmost retries for the same game HWND
        assert!(!g.can_reassert_now(false, true, Duration::from_secs(60)));
        assert!(!g.can_reassert_now(true, true, Duration::from_secs(60)));
        assert!(!g.should_run_enum_scan(
            true,
            false,
            true,
            Duration::from_millis(1500),
            Duration::from_secs(60),
        ));

        // 5. Alt-Tabbing to another window resets the per-HWND budget immediately
        g.on_foreground_observed(300);
        assert_eq!(g.reassert_attempts, 0);
        assert!(g.fg_just_changed);
        assert!(g.can_reassert_now(true, false, Duration::from_secs(1)));

        // 6. On normal desktop (!heavy_gpu_active), a 30s calm period recovers the retry budget
        g.fg_just_changed = false;
        g.record_reassert(false);
        assert_eq!(g.reassert_attempts, 1);
        g.on_enum_clean_topmost(false, Duration::from_secs(10));
        assert_eq!(g.reassert_attempts, 1);
        g.on_enum_clean_topmost(false, Duration::from_secs(30));
        assert_eq!(g.reassert_attempts, 0);

        // 7. Turning always_on_top off clears yield & retry state cleanly
        g.yielded_notopmost = true;
        g.yielded_by_fg = true;
        g.yielded_d3d_exclusive = true;
        g.yielded_target_hwnd = 300;
        g.reassert_attempts = 2;
        g.on_guard_suspended(false);
        assert!(!g.yielded_notopmost);
        assert!(!g.yielded_by_fg);
        assert!(!g.yielded_d3d_exclusive);
        assert_eq!(g.yielded_target_hwnd, 0);
        assert_eq!(g.reassert_attempts, 0);
    }

    #[test]
    fn should_hide_desktop_pet_respects_both_obs_and_live_capture_flags() {
        let mut s = crate::config::AppSettings::default();
        assert!(!super::should_hide_desktop_pet(&s));

        s.obs_hide_pet = true;
        assert!(!super::should_hide_desktop_pet(&s), "obs_hide_pet alone without obs_enabled must not hide");
        s.obs_enabled = true;
        assert!(super::should_hide_desktop_pet(&s));

        s.obs_enabled = false;
        s.obs_hide_pet = false;
        s.live_hide_pet = true;
        assert!(!super::should_hide_desktop_pet(&s), "live_hide_pet alone without live_capture_enabled must not hide");
        s.live_capture_enabled = true;
        assert!(super::should_hide_desktop_pet(&s));

        s.obs_enabled = true;
        s.obs_hide_pet = true;
        assert!(super::should_hide_desktop_pet(&s));

        s.live_capture_enabled = false;
        assert!(super::should_hide_desktop_pet(&s), "still hidden while OBS hide is active");
        s.obs_hide_pet = false;
        assert!(!super::should_hide_desktop_pet(&s));
    }

    #[test]
    fn webview_browser_args_matches_tauri_conf_byte_for_byte() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json must parse");
        let main_args = conf["app"]["windows"][0]["additionalBrowserArgs"]
            .as_str()
            .expect("main window must define additionalBrowserArgs");
        assert_eq!(
            main_args,
            super::WEBVIEW_BROWSER_ARGS,
            "WEBVIEW_BROWSER_ARGS must match tauri.conf.json byte-for-byte to avoid WebView2 0x8007139F on 2nd window"
        );
        for required_flag in [
            "--disable-background-timer-throttling",
            "--disable-backgrounding-occluded-windows",
            "--disable-renderer-backgrounding",
            "CalculateNativeWinOcclusion",
            "--num-raster-threads=1",
            "--disk-cache-size=1048576",
            "SpareRendererForSitePerProcess",
            "SpellCheck",
            "AutofillServerCommunication",
            "--js-flags=\"--max-old-space-size=40 --optimize-for-size\"",
        ] {
            assert!(
                main_args.contains(required_flag),
                "additionalBrowserArgs must include {required_flag}"
            );
        }

        // Verify on Windows that CommandLineToArgvW (used by WebView2 / Chromium's
        // base::CommandLine::ParseFromString) keeps `--js-flags` as one intact argument.
        #[cfg(windows)]
        {
            use windows_sys::Win32::Foundation::LocalFree;
            use windows_sys::Win32::UI::Shell::CommandLineToArgvW;

            let full_cmd = format!("msedgewebview2.exe {main_args}");
            let wide: Vec<u16> = full_cmd.encode_utf16().chain(std::iter::once(0)).collect();
            let mut argc = 0i32;
            let argv = unsafe { CommandLineToArgvW(wide.as_ptr(), &mut argc) };
            assert!(!argv.is_null(), "CommandLineToArgvW must succeed");
            let mut parsed = Vec::with_capacity(argc.max(0) as usize);
            unsafe {
                for i in 0..argc {
                    let p = *argv.add(i as usize);
                    let mut len = 0usize;
                    while *p.add(len) != 0 {
                        len += 1;
                    }
                    parsed.push(String::from_utf16_lossy(std::slice::from_raw_parts(p, len)));
                }
                let _ = LocalFree(argv as *mut core::ffi::c_void);
            }
            assert!(
                parsed
                    .iter()
                    .any(|a| a == "--js-flags=--max-old-space-size=40 --optimize-for-size"),
                "CommandLineToArgvW must decode --js-flags into one combined V8 flag string; got: {parsed:?}"
            );
            assert!(
                parsed.iter().any(|a| a == "--num-raster-threads=1"),
                "CommandLineToArgvW must preserve --num-raster-threads=1; got: {parsed:?}"
            );
            assert!(
                parsed.iter().any(|a| a == "--disk-cache-size=1048576"),
                "CommandLineToArgvW must preserve --disk-cache-size=1048576; got: {parsed:?}"
            );
        }
    }

    #[test]
    fn periodic_webview_trim_decision_gates_interval_interaction_and_shutdown() {
        use std::time::Duration;

        let min_interval = Duration::from_secs(super::PERIODIC_WEBVIEW_TRIM_MIN_INTERVAL_SECS);
        assert_eq!(min_interval, Duration::from_secs(90));

        // Too soon since last trim -> skip
        assert!(!super::should_run_periodic_webview_trim(
            Duration::from_secs(89),
            min_interval,
            false,
            false,
            false,
            false,
        ));
        // Exact boundary and idle -> allow
        assert!(super::should_run_periodic_webview_trim(
            Duration::from_secs(90),
            min_interval,
            false,
            false,
            false,
            false,
        ));
        // Past boundary and idle -> allow
        assert!(super::should_run_periodic_webview_trim(
            Duration::from_secs(120),
            min_interval,
            false,
            false,
            false,
            false,
        ));
        // Menu open -> defer
        assert!(!super::should_run_periodic_webview_trim(
            Duration::from_secs(600),
            min_interval,
            true,
            false,
            false,
            false,
        ));
        // Dragging -> defer
        assert!(!super::should_run_periodic_webview_trim(
            Duration::from_secs(600),
            min_interval,
            false,
            true,
            false,
            false,
        ));
        // Active typing / clicking within quiet window -> defer
        assert!(!super::should_run_periodic_webview_trim(
            Duration::from_secs(600),
            min_interval,
            false,
            false,
            true,
            false,
        ));
        // App shutting down -> never trim
        assert!(!super::should_run_periodic_webview_trim(
            Duration::from_secs(600),
            min_interval,
            false,
            false,
            false,
            true,
        ));
    }

    #[cfg(windows)]
    #[test]
    fn windows_job_object_configures_kill_on_close_and_breakaway() {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::JobObjects::{
            CreateJobObjectW, JobObjectExtendedLimitInformation, QueryInformationJobObject,
            SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_BREAKAWAY_OK, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };

        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            assert!(!job.is_null(), "CreateJobObjectW must succeed");
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = super::WIN_JOB_LIMIT_FLAGS;
            let set_ok = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as *const core::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            assert_ne!(set_ok, 0, "SetInformationJobObject must succeed");

            let mut queried: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            let mut returned = 0u32;
            let query_ok = QueryInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &mut queried as *mut _ as *mut core::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                &mut returned,
            );
            let _ = CloseHandle(job);

            assert_ne!(query_ok, 0, "QueryInformationJobObject must succeed");
            let flags = queried.BasicLimitInformation.LimitFlags;
            assert_ne!(flags & JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, 0);
            assert_ne!(flags & JOB_OBJECT_LIMIT_BREAKAWAY_OK, 0);
        }
    }

    #[cfg(windows)]
    #[test]
    fn single_instance_mutex_blocks_duplicate_until_released() {
        use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};

        let name = format!("Local\\KuroCat.UnitTest.Mutex.{}", std::process::id());
        let first = super::win_try_acquire_named_mutex(&name)
            .expect("first acquire of fresh named mutex must succeed");
        assert_eq!(
            super::win_try_acquire_named_mutex(&name),
            Err(true),
            "second acquire while first handle is open must report duplicate"
        );
        unsafe {
            let _ = CloseHandle(first as HANDLE);
        }
        let reacquired = super::win_try_acquire_named_mutex(&name)
            .expect("acquire after closing previous handle must succeed");
        unsafe {
            let _ = CloseHandle(reacquired as HANDLE);
        }
    }

    #[cfg(windows)]
    #[test]
    fn parses_admin_restart_handoff_cli_args() {
        let parsed = super::parse_win_startup_handoff_args([
            "--wait-pid",
            "4242",
            "--handoff-event",
            "Local\\KuroCat.AdminHandoff.4242.1",
            "--cleanup-old-exe",
            "C:\\Users\\test\\KuroCat.exe.old",
        ]);
        assert_eq!(parsed.wait_pid, Some(4242));
        assert_eq!(
            parsed.handoff_event.as_deref(),
            Some("Local\\KuroCat.AdminHandoff.4242.1")
        );
        assert_eq!(
            parsed.cleanup_old_exe.as_deref(),
            Some("C:\\Users\\test\\KuroCat.exe.old")
        );
    }

    #[cfg(windows)]
    #[test]
    fn session_handoff_event_signals_and_wakes_waiter() {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::WaitForSingleObject;

        const WAIT_OBJECT_0: u32 = 0;
        const WAIT_TIMEOUT: u32 = 258;

        let name = format!("Local\\KuroCat.UnitTest.Handoff.{}", std::process::id());
        let ev = super::win_create_session_event(&name, true);
        assert!(!ev.is_null(), "session event creation must succeed");
        unsafe {
            assert_eq!(WaitForSingleObject(ev, 0), WAIT_TIMEOUT);
        }
        assert!(
            super::win_signal_named_event(&name),
            "signaling session handoff event by name must succeed"
        );
        unsafe {
            assert_eq!(WaitForSingleObject(ev, 0), WAIT_OBJECT_0);
            let _ = CloseHandle(ev);
        }
    }

    #[cfg(windows)]
    #[test]
    fn elevated_webview2_user_data_folder_isolates_from_standard_profile() {
        let local = std::path::Path::new(r"C:\Users\alice\AppData\Local");
        let exe_dir = std::path::Path::new(r"C:\Users\alice\AppData\Local\KuroCat");
        let isolated = super::win_elevated_webview2_user_data_folder(Some(local), exe_dir);
        assert_eq!(
            isolated,
            std::path::PathBuf::from(r"C:\Users\alice\AppData\Local\com.kurocat.pet\EBWebView-Admin")
        );
        let fallback = super::win_elevated_webview2_user_data_folder(None, exe_dir);
        assert_eq!(
            fallback,
            std::path::PathBuf::from(r"C:\Users\alice\AppData\Local\KuroCat\WebView2Data-Admin")
        );
    }

    #[test]
    fn cross_platform_remote_desktop_classifiers_match_rdp_without_false_positives() {
        assert!(super::macos_is_remote_desktop_app(
            "com.microsoft.rdc.macos",
            "Windows App"
        ));
        assert!(super::macos_is_remote_desktop_app(
            "com.carriez.rustdesk",
            "RustDesk"
        ));
        assert!(super::macos_is_remote_desktop_app(
            "com.apple.ScreenSharing",
            "Screen Sharing"
        ));
        assert!(!super::macos_is_remote_desktop_app(
            "com.google.Chrome",
            "Google Chrome"
        ));
        assert!(!super::macos_is_remote_desktop_app(
            "com.microsoft.VSCode",
            "Code"
        ));

        assert!(super::linux_is_remote_desktop_wm_class("org.remmina.Remmina Remmina"));
        assert!(super::linux_is_remote_desktop_wm_class("xfreerdp xfreerdp"));
        assert!(super::linux_is_remote_desktop_wm_class("rustdesk Rustdesk"));
        assert!(super::linux_is_remote_desktop_wm_class("todesk ToDesk"));
        assert!(!super::linux_is_remote_desktop_wm_class("google-chrome Google-chrome"));
        assert!(!super::linux_is_remote_desktop_wm_class("code Code"));
    }

    #[test]
    fn macos_window_geom_cache_tracks_events_ttl_and_invalidation() {
        use std::time::{Duration, Instant};

        let mut cache = super::MacWindowGeomCache::default();
        let t0 = Instant::now();
        let ttl = Duration::from_millis(400);
        assert!(cache.get_fresh(t0, ttl).is_none());

        cache.store_full(true, 2.0, 100, 200, 840, 880, t0);
        let s1 = cache.get_fresh(t0 + Duration::from_millis(120), ttl).unwrap();
        assert!(s1.visible);
        assert_eq!((s1.x, s1.y, s1.w, s1.h), (100, 200, 840, 880));
        assert!((s1.scale_factor - 2.0).abs() < 1e-6);

        cache.update_moved(320, 440);
        cache.update_resized(630, 660);
        cache.update_scale_factor(1.5);
        cache.update_visible(false);
        let s2 = cache.get_fresh(t0 + Duration::from_millis(200), ttl).unwrap();
        assert!(!s2.visible);
        assert_eq!((s2.x, s2.y, s2.w, s2.h), (320, 440, 630, 660));
        assert!((s2.scale_factor - 1.5).abs() < 1e-6);

        // Expires cleanly after TTL
        assert!(cache.get_fresh(t0 + Duration::from_millis(450), ttl).is_none());

        // Invalidation clears cache immediately
        cache.store_full(true, 2.0, 10, 20, 400, 400, t0);
        cache.invalidate();
        assert!(cache.get_fresh(t0, ttl).is_none());
    }

    #[test]
    fn macos_tray_menu_frame_appkit_handles_retina_notch_fullscreen_multimonitor_and_dock() {
        let w = super::SIDE_MENU_LOGICAL_W;
        let max_h = 608.0;
        let pad = 10.0;

        // 1. Retina 2x primary (non-notch 1440x900 logical pts, 25pt menu bar, 64pt bottom Dock)
        let (ox, oy, mw, mh) = super::compute_macos_tray_menu_frame_appkit(
            (1200.0, 875.0),
            (0.0, 0.0, 1440.0, 900.0),
            (0.0, 64.0, 1440.0, 811.0),
            w,
            max_h,
            pad,
        );
        assert_eq!((mw, mh), (298.0, 608.0));
        assert_eq!(ox, 1200.0 - 149.0);
        assert_eq!(oy, 872.0 - 6.0 - 608.0);
        assert!(oy >= 64.0 + pad && oy + mh <= 872.0 - 6.0 + 1e-6);

        // 2. Notch MacBook Pro 14" (1512x982 pts, 37pt notch menu bar -> visible top 945, 70pt bottom Dock)
        // Clicking near right bezel clamps cleanly inside right margin while clearing notch menu bar
        let (nx, ny, nw, nh) = super::compute_macos_tray_menu_frame_appkit(
            (1450.0, 945.0),
            (0.0, 0.0, 1512.0, 982.0),
            (0.0, 70.0, 1512.0, 875.0),
            w,
            max_h,
            pad,
        );
        assert_eq!((nw, nh), (298.0, 608.0));
        assert_eq!(nx, 1512.0 - 298.0 - pad);
        assert_eq!(ny, 945.0 - 6.0 - 608.0);
        assert!(ny + nh <= 945.0 - 6.0 + 1e-6);

        // 3. Fullscreen Space where `visibleFrame == frame` (auto-hiding menu bar):
        // ceiling must still drop at least 28pt below top of screen even when cursor is at y=980
        let (fx, fy, fw, fh) = super::compute_macos_tray_menu_frame_appkit(
            (1280.0, 980.0),
            (0.0, 0.0, 1512.0, 982.0),
            (0.0, 0.0, 1512.0, 982.0),
            w,
            max_h,
            pad,
        );
        assert_eq!((fw, fh), (298.0, 608.0));
        assert_eq!(fx, 1280.0 - 149.0);
        assert_eq!(fy, (982.0 - 28.0) - 6.0 - 608.0);
        assert!(fy + fh <= 982.0 - 28.0 - 6.0 + 1e-6);

        // 4. Negative-X external display (-2304, 120, 2304x1296, visibleFrame height 1271)
        let (ex_r, ey_r, ew_r, eh_r) = super::compute_macos_tray_menu_frame_appkit(
            (-100.0, 1391.0),
            (-2304.0, 120.0, 2304.0, 1296.0),
            (-2304.0, 120.0, 2304.0, 1271.0),
            w,
            max_h,
            pad,
        );
        assert_eq!((ew_r, eh_r), (298.0, 608.0));
        assert_eq!(ex_r, -298.0 - pad);
        assert_eq!(ey_r, (120.0 + 1296.0 - 28.0) - 6.0 - 608.0);

        let (ex_l, _, _, _) = super::compute_macos_tray_menu_frame_appkit(
            (-2280.0, 1391.0),
            (-2304.0, 120.0, 2304.0, 1296.0),
            (-2304.0, 120.0, 2304.0, 1271.0),
            w,
            max_h,
            pad,
        );
        assert_eq!(ex_l, -2304.0 + pad);

        // 5. Dock on LEFT: clamps cleanly to right of left Dock
        let (lx, ly, lw, lh) = super::compute_macos_tray_menu_frame_appkit(
            (40.0, 945.0),
            (0.0, 0.0, 1512.0, 982.0),
            (72.0, 0.0, 1440.0, 945.0),
            w,
            max_h,
            pad,
        );
        assert_eq!((lw, lh), (298.0, 608.0));
        assert_eq!(lx, 72.0 + pad);
        assert!(ly >= pad && ly + lh <= 945.0 - 6.0 + 1e-6);

        // 6. Dock on RIGHT: clamps cleanly to left of right Dock
        let (rx, ry, rw, rh) = super::compute_macos_tray_menu_frame_appkit(
            (1480.0, 945.0),
            (0.0, 0.0, 1512.0, 982.0),
            (0.0, 0.0, 1440.0, 945.0),
            w,
            max_h,
            pad,
        );
        assert_eq!((rw, rh), (298.0, 608.0));
        assert_eq!(rx, 1440.0 - 298.0 - pad);
        assert!(rx + rw <= 1440.0 - pad + 1e-6);
        assert!(ry >= pad);

        // 7. Short display with bottom Dock: shrinks height below 360 so it never overlaps Dock
        let (_sx, sy, _sw, sh) = super::compute_macos_tray_menu_frame_appkit(
            (700.0, 395.0),
            (0.0, 0.0, 1024.0, 420.0),
            (0.0, 64.0, 1024.0, 331.0),
            w,
            max_h,
            pad,
        );
        assert!(sh < 360.0 && sh >= 240.0);
        assert!(sy >= 64.0 + pad, "menu bottom must stay above bottom Dock");
        assert!(sy + sh <= 420.0 - 28.0 + 1e-6, "menu top must stay below menu bar");
    }

    #[test]
    fn macos_anchored_resize_clamps_scale_up_and_preserves_anchors() {
        let primary = ((0.0, 0.0, 1512.0, 982.0), (0.0, 48.0, 1512.0, 897.0));
        let screens = [primary];

        // 1. Default bottom-right anchor ("none"): shrinking 1.0 (420x440) -> 0.5 (210x220)
        // keeps right edge (origin.x + w) and AppKit Y-up bottom edge (origin.y) exact!
        let (nx, ny, nw, nh) = super::macos_anchored_resize_frame(
            (1064.0, 64.0, 420.0, 440.0),
            210.0,
            220.0,
            "none",
            &screens,
        );
        assert_eq!((nw, nh), (210.0, 220.0));
        assert_eq!(nx + nw, 1064.0 + 420.0);
        assert_eq!(ny, 64.0);

        // 2. Scaling up dramatically near top-left edge clamps cleanly inside visibleFrame
        // instead of producing negative / off-screen coordinates (#169)!
        let (ux, uy, uw, uh) = super::macos_anchored_resize_frame(
            (10.0, 800.0, 105.0, 110.0),
            630.0,
            660.0,
            "none",
            &screens,
        );
        assert_eq!((uw, uh), (630.0, 660.0));
        assert!(ux >= 0.0 && ux + uw <= 1512.0);
        assert!(uy >= 48.0 && uy + uh <= 48.0 + 897.0);

        // 3. Edge-Peek "left" preserves flush left edge & vertical midpoint
        let (lx, ly, lw, lh) = super::macos_anchored_resize_frame(
            (-60.0, 300.0, 420.0, 440.0),
            252.0,
            264.0,
            "left",
            &screens,
        );
        assert_eq!((lw, lh), (252.0, 264.0));
        assert_eq!(lx, -60.0);
        assert_eq!(ly, 300.0 + ((440.0_f64 - 264.0) * 0.5).round());

        // 4. Edge-Peek "right" preserves flush right edge & vertical midpoint
        let (rx, ry, rw, rh) = super::macos_anchored_resize_frame(
            (1152.0, 300.0, 420.0, 440.0),
            252.0,
            264.0,
            "right",
            &screens,
        );
        assert_eq!((rw, rh), (252.0, 264.0));
        assert_eq!(rx + rw, 1152.0 + 420.0);
        assert_eq!(ry, 300.0 + ((440.0_f64 - 264.0) * 0.5).round());
    }

    #[test]
    fn macos_offscreen_self_heal_recovers_corrupted_or_disconnected_coords() {
        let primary_full = (0.0, 0.0, 1512.0, 982.0);
        let primary_vis = (0.0, 48.0, 1512.0, 897.0);
        let ext_full = (1512.0, 400.0, 1920.0, 1080.0);
        let ext_vis = (1512.0, 400.0, 1920.0, 1055.0);
        let single = [(primary_full, primary_vis)];
        let dual = [(primary_full, primary_vis), (ext_full, ext_vis)];

        // Valid on-screen positions (including 24% Edge-Peek & 17% top ear headroom) pass untouched
        assert!(super::macos_frame_is_on_screens(
            (1064.0, 64.0, 420.0, 440.0),
            &[primary_full]
        ));
        assert!(super::macos_frame_is_on_screens(
            (-100.0, 300.0, 420.0, 440.0),
            &[primary_full]
        ));
        assert!(super::macos_frame_is_on_screens(
            (500.0, 982.0 - 440.0 + 74.0, 420.0, 440.0),
            &[primary_full]
        ));

        // Corrupted v5.1.7 2x->1x DPI-mismatched coords (2548, -814) -> snap to primary home corner
        assert!(!super::macos_frame_is_on_screens(
            (2548.0, -814.0, 420.0, 440.0),
            &[primary_full]
        ));
        let (hx, hy, _, _) =
            super::macos_clamp_frame_to_screens((2548.0, -814.0, 420.0, 440.0), &single);
        assert_eq!(hx, 1512.0 - 420.0 - 28.0);
        assert_eq!(hy, 48.0 + 16.0);

        // NaN / Infinity coords -> snap cleanly to primary home corner
        let (nx, ny, _, _) =
            super::macos_clamp_frame_to_screens((f64::NAN, f64::INFINITY, 420.0, 440.0), &single);
        assert_eq!(nx, 1512.0 - 420.0 - 28.0);
        assert_eq!(ny, 48.0 + 16.0);

        // Diagonal dual-monitor dead corner (inside union box, outside both actual NSScreen frames)
        // at (1700, 0) where external monitor starts at y=400 -> detected off-screen & clamped on-screen!
        assert!(!super::macos_frame_is_on_screens(
            (1700.0, -50.0, 420.0, 440.0),
            &[primary_full, ext_full]
        ));
        let (dx, dy, dw, dh) =
            super::macos_clamp_frame_to_screens((1700.0, -50.0, 420.0, 440.0), &dual);
        assert!(super::macos_frame_is_on_screens(
            (dx, dy, dw, dh),
            &[primary_full, ext_full]
        ));
    }

    #[test]
    fn macos_window_levels_keep_menu_below_ime_and_above_pet() {
        // #168: menu MUST stay strictly below macOS SCIM IME (~20), menu bar (24), and IMK IMEs (25),
        // yet strictly above `"main"` whenever the settings panel is open!
        let (main_open, menu_open) = super::macos_window_levels(true, true, false);
        assert_eq!(menu_open, 8);
        assert_eq!(main_open, 3);
        assert!(main_open > 0 && main_open < menu_open && menu_open < 20);

        // When menu closes, `"main"` returns to NSStatusWindowLevel (25)
        let (main_closed, menu_closed) = super::macos_window_levels(true, false, false);
        assert_eq!(main_closed, 25);
        assert_eq!(menu_closed, 8);

        // When always_on_top is off or yielded below Remote Desktop, `"main"` stays NSNormalWindowLevel (0)
        assert_eq!(super::macos_window_levels(false, false, false), (0, 8));
        assert_eq!(super::macos_window_levels(false, true, false), (0, 8));
        assert_eq!(super::macos_window_levels(true, false, true), (0, 8));
        assert_eq!(super::macos_window_levels(true, true, true), (0, 8));
    }

    #[test]
    fn config_roundtrip_optional_mac_logical_origin() {
        // Legacy settings.json without macOriginX/macOriginY deserializes cleanly with None
        let legacy: super::config::AppSettings =
            serde_json::from_str(r#"{"x":100,"y":200,"scale":0.8,"alwaysOnTop":true,"clickThroughLocked":false,"showKeyBubbles":true,"soundEnabled":true}"#)
                .expect("legacy AppSettings JSON should deserialize");
        assert_eq!(legacy.mac_origin_x, None);
        assert_eq!(legacy.mac_origin_y, None);

        // New settings with macOriginX/macOriginY round-trip accurately
        let mut s = super::config::AppSettings::default();
        s.mac_origin_x = Some(1064.5);
        s.mac_origin_y = Some(64.0);
        let raw = serde_json::to_string(&s).expect("serialize AppSettings");
        assert!(raw.contains("macOriginX") && raw.contains("macOriginY"));
        let decoded: super::config::AppSettings =
            serde_json::from_str(&raw).expect("deserialize roundtrip");
        assert_eq!(decoded.mac_origin_x, Some(1064.5));
        assert_eq!(decoded.mac_origin_y, Some(64.0));
    }

    #[test]
    fn windows_native_drag_buttons_up_avoids_post_release_fallback() {
        // Regular mouse/touchpad button already released before `start_pet_drag` starts:
        // return `true` so JS does NOT invoke `tao`'s `startDragging()` with no button held.
        assert!(super::win_native_drag_handled_when_buttons_up(
            false, false, false
        ));
        // Win7 ULW never falls back to `startDragging()` on the offscreen WebView2 HWND.
        assert!(super::win_native_drag_handled_when_buttons_up(
            false, true, false
        ));
        assert!(super::win_native_drag_handled_when_buttons_up(
            false, true, true
        ));
        // Active stylus/pen on Win10/11 keeps `false` fallback for pen drivers bypassing VK_LBUTTON.
        assert!(!super::win_native_drag_handled_when_buttons_up(
            false, false, true
        ));
        // Background hit-test fallback thread always reports `false` (not started).
        assert!(!super::win_native_drag_handled_when_buttons_up(
            true, false, false
        ));
        assert!(!super::win_native_drag_handled_when_buttons_up(
            true, true, true
        ));
    }

    #[test]
    fn macos_hit_test_idle_plan_backs_off_only_when_quiet_and_away_from_pet() {
        // Active user input (< 3s) or NaN -> never skip cursor polling
        assert_eq!(super::macos_hit_test_idle_plan(0.0, true, false, false), (false, 0));
        assert_eq!(super::macos_hit_test_idle_plan(2.9, true, false, false), (false, 0));
        assert_eq!(super::macos_hit_test_idle_plan(f64::NAN, true, false, false), (false, 0));
        // Unknown initial cursor -> must poll at least once
        assert_eq!(super::macos_hit_test_idle_plan(60.0, false, false, false), (false, 0));
        // Near pet window or active interaction -> keep responsive polling
        assert_eq!(super::macos_hit_test_idle_plan(60.0, true, true, false), (false, 0));
        assert_eq!(super::macos_hit_test_idle_plan(60.0, true, false, true), (false, 0));
        // Moderate idle (3s..30s) away from pet -> skip CGEventCreate and sleep 180ms
        assert_eq!(super::macos_hit_test_idle_plan(3.0, true, false, false), (true, 180));
        assert_eq!(super::macos_hit_test_idle_plan(29.9, true, false, false), (true, 180));
        // Deep idle (>= 30s) away from pet -> skip CGEventCreate and sleep 300ms
        assert_eq!(super::macos_hit_test_idle_plan(30.0, true, false, false), (true, 300));
        assert_eq!(super::macos_hit_test_idle_plan(36000.0, true, false, false), (true, 300));
    }

    #[test]
    fn kuro_cursor_emit_skips_far_off_pet_noise_in_screen_gaze_mode() {
        // Far from pet in default screen gaze mode with active global mouse hook -> suppress IPC
        assert!(!super::should_emit_kuro_cursor(
            false, true, true, false, false, false, false, false, false, false, false, false, true
        ));
        // Entering or leaving local-gaze halo -> must emit
        assert!(super::should_emit_kuro_cursor(
            false, true, true, false, false, false, false, false, false, true, false, false, true
        ));
        assert!(super::should_emit_kuro_cursor(
            false, true, true, false, false, false, false, false, false, false, true, false, true
        ));
        // Inside pet or state transition -> always emit
        assert!(super::should_emit_kuro_cursor(
            false, true, true, true, false, false, false, false, false, true, false, false, true
        ));
        assert!(super::should_emit_kuro_cursor(
            true, false, false, false, false, false, false, false, false, false, false, false, true
        ));
        // Window eye-gaze mode or missing global mouse hook -> emit so eye gaze stays responsive
        assert!(super::should_emit_kuro_cursor(
            false, true, true, false, false, false, false, false, false, false, false, true, true
        ));
        assert!(super::should_emit_kuro_cursor(
            false, true, true, false, false, false, false, false, false, false, false, false, false
        ));
        // Rate-limited when no state change
        assert!(!super::should_emit_kuro_cursor(
            false, true, false, true, true, true, true, false, false, true, true, true, false
        ));
    }

    #[test]
    fn hover_fade_active_respects_all_three_modes_and_interaction_guards() {
        assert!(!super::compute_hover_fade_active("off", true, false, false, true, false));
        assert!(!super::compute_hover_fade_active("off", true, true, false, true, false));

        assert!(!super::compute_hover_fade_active("ctrl", true, false, false, false, false));
        assert!(super::compute_hover_fade_active("ctrl", true, false, false, true, false));
        assert!(super::compute_hover_fade_active("ctrl", true, true, false, true, false));
        assert!(!super::compute_hover_fade_active("ctrl", false, false, false, true, false));
        assert!(!super::compute_hover_fade_active("ctrl", true, false, true, true, false));
        assert!(!super::compute_hover_fade_active("ctrl", true, false, false, true, true));

        assert!(!super::compute_hover_fade_active("locked", true, false, false, false, false));
        assert!(super::compute_hover_fade_active("locked", true, false, false, true, false));
        assert!(super::compute_hover_fade_active("locked", true, true, false, false, false));
        assert!(!super::compute_hover_fade_active("locked", true, true, true, false, false));
        assert!(!super::compute_hover_fade_active("locked", true, true, true, true, false));
        assert!(!super::compute_hover_fade_active("locked", false, true, false, false, false));
        assert!(!super::compute_hover_fade_active("locked", true, true, false, false, true));
    }

    #[test]
    fn macos_display_sleep_tracker_prevents_premature_wake_while_locked() {
        let mut tr = super::MacDisplaySleepTracker::new();
        assert!(!tr.is_sleeping());

        // Lock screen -> sleep
        assert_eq!(tr.on_screen_lock(), Some(true));
        assert!(tr.is_sleeping());
        // Display then turns off -> still sleeping, no duplicate transition
        assert_eq!(tr.on_screens_sleep(), None);
        assert!(tr.is_sleeping());
        // User taps a key to wake display while still on lock screen -> MUST stay sleeping!
        assert_eq!(tr.on_screens_wake(), None);
        assert!(tr.is_sleeping());
        // Unlocking screen wakes cleanly
        assert_eq!(tr.on_screen_unlock(), Some(false));
        assert!(!tr.is_sleeping());

        // Lid close + system wake (without lock) wakes cleanly even if ScreensDidWake is skipped
        assert_eq!(tr.on_system_sleep(), Some(true));
        assert_eq!(tr.on_screens_sleep(), None);
        assert_eq!(tr.on_system_wake(), Some(false));
        assert!(!tr.is_sleeping());

        // Lid close + screen lock + system wake -> stays sleeping until screenIsUnlocked
        assert_eq!(tr.on_system_sleep(), Some(true));
        assert_eq!(tr.on_screen_lock(), None);
        assert_eq!(tr.on_system_wake(), None);
        assert!(tr.is_sleeping());
        assert_eq!(tr.on_screen_unlock(), Some(false));
        assert!(!tr.is_sleeping());

        // Fast user switch resign / become active
        assert_eq!(tr.on_session_resign(), Some(true));
        assert_eq!(tr.on_session_become_active(), Some(false));
        assert!(!tr.is_sleeping());
    }

    #[test]
    fn linux_ctrl_click_through_avoids_churn_away_from_pet_and_respects_fishing() {
        // Off mode -> never collapses input region
        assert!(!super::should_linux_ctrl_click_through("off", true, false, true, false));
        // Cursor known & away from pet -> pressing Ctrl+C in another app must NOT churn GTK region
        assert!(!super::should_linux_ctrl_click_through("ctrl", false, false, true, false));
        assert!(!super::should_linux_ctrl_click_through("locked", false, false, true, false));
        // Cursor near/over pet (or pure Wayland unknown) + Ctrl -> collapse for click-through
        assert!(super::should_linux_ctrl_click_through("ctrl", true, false, true, false));
        assert!(super::should_linux_ctrl_click_through("locked", true, false, true, false));
        // Without Ctrl -> do not trigger ctrl-click-through
        assert!(!super::should_linux_ctrl_click_through("ctrl", true, false, false, false));
        // Alt override or active fishing/drag/menu/treat/banner/picker suppresses Ctrl click-through
        assert!(!super::should_linux_ctrl_click_through("ctrl", true, true, true, false));
        assert!(!super::should_linux_ctrl_click_through("ctrl", true, false, true, true));
        assert!(!super::should_linux_ctrl_click_through("locked", true, false, true, true));
    }
}
