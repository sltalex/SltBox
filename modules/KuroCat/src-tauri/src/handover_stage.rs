use serde::Serialize;
use std::sync::atomic::Ordering;
use std::sync::{mpsc, Mutex, OnceLock};
use std::thread::ThreadId;
#[cfg(target_os = "linux")]
use tauri::{AppHandle, Emitter, LogicalSize, Manager, Size, WebviewWindow};
#[cfg(not(target_os = "linux"))]
use tauri::{AppHandle, Emitter, Manager, PhysicalSize, Size, WebviewWindow};

use crate::AppState;

static MAIN_THREAD_ID: OnceLock<ThreadId> = OnceLock::new();

pub(crate) fn init_main_thread() {
    let _ = MAIN_THREAD_ID.set(std::thread::current().id());
}

fn is_main_thread() -> bool {
    MAIN_THREAD_ID
        .get()
        .is_some_and(|&id| id == std::thread::current().id())
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StageBounds {
    base_width: f64,
    base_height: f64,
    width: f64,
    height: f64,
    offset_x: f64,
    offset_y: f64,
}

#[derive(Clone, Copy)]
struct Active {
    id: u64,
    bounds: StageBounds,
}

#[derive(Default)]
pub(crate) struct HandoverStage(Mutex<Session>);

#[derive(Default)]
struct Session {
    latest: u64,
    active: Option<Active>,
}

fn on_window_thread<T: Send + 'static>(
    app: &AppHandle,
    action: impl FnOnce(&AppHandle) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    if is_main_thread() {
        return action(app);
    }
    // A drag can originate on the input thread. Serialize it with begin/end
    // before reading the host's width for anchoring, without locking across IPC.
    let (send, recv) = mpsc::sync_channel(1);
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = send.send(action(&handle));
    })
    .map_err(|e| e.to_string())?;
    recv.recv().map_err(|e| e.to_string())?
}

/// Computes the canonical un-expanded stage dimensions `(base_w_phys, base_h_phys)` so a
/// previously delayed/dropped WM shrink (e.g. KWin Wayland/XWayland, #210) can never poison
/// `base_width` with an already-expanded handover width and ratchet the window wider on repeat switches.
fn canonical_stage_base_phys(
    canon_log_w: f64,
    canon_log_h: f64,
    live_phys_w: u32,
    live_phys_h: u32,
    dpi: f64,
) -> (u32, u32) {
    let safe_dpi = if dpi.is_finite() && dpi > 0.1 { dpi } else { 1.0 };
    let canon_phys_w = (canon_log_w.max(60.0) * safe_dpi).round().max(1.0) as u32;
    let canon_phys_h = (canon_log_h.max(60.0) * safe_dpi).round().max(1.0) as u32;
    // Allow tiny WM/fractional-DPI rounding (±8px) around canonical width, but never adopt a
    // stale wide handover stage as the new base width.
    let base_w = if live_phys_w > 0 && live_phys_w.abs_diff(canon_phys_w) <= 8 {
        live_phys_w
    } else {
        canon_phys_w
    };
    let base_h = if live_phys_h > 0 {
        live_phys_h.max(canon_phys_h)
    } else {
        canon_phys_h
    };
    (base_w, base_h)
}

fn apply_stage_size(win: &WebviewWindow, phys_w: u32, phys_h: u32, dpi: f64) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        // Match `resize_window_anchored_bottom_right` on Linux GTK3/XWayland/Wayland by using
        // logical coordinates so KWin fractional scaling never mismatches physical vs logical pixels (#210).
        let safe_dpi = if dpi.is_finite() && dpi > 0.1 { dpi } else { 1.0 };
        win.set_size(Size::Logical(LogicalSize::new(
            (f64::from(phys_w) / safe_dpi).max(60.0),
            (f64::from(phys_h) / safe_dpi).max(60.0),
        )))
        .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = dpi;
        win.set_size(Size::Physical(PhysicalSize::new(phys_w, phys_h)))
            .map_err(|e| e.to_string())
    }
}

fn restore(win: &WebviewWindow, active: Active) -> Result<(), String> {
    let b = active.bounds;
    let dpi = win.scale_factor().map_err(|e| e.to_string())?;
    let target_w = (b.base_width * dpi).round().max(1.0) as u32;
    let live_sz = win.inner_size().ok();
    // Preserve live window height so orthogonal top bubble headroom is never clobbered.
    let live_h = live_sz
        .map(|s| s.height)
        .unwrap_or_else(|| (b.base_height * dpi).round().max(1.0) as u32);
    // Even if `b.width == b.base_width`, still shrink back whenever the live window is stuck wider (#210).
    let live_w = live_sz.map(|s| s.width).unwrap_or(target_w);
    if b.width == b.base_width && live_w <= target_w.saturating_add(4) {
        return Ok(());
    }
    apply_stage_size(win, target_w, live_h, dpi)
}

/// Recovery helper for Linux/Wayland when `lao_wu_handover` is turned off or a prior WM shrink
/// raced past `end_handover_stage`: snaps a stuck-wide window back to canonical layout width (#210).
pub(crate) fn ensure_canonical_width(app: &AppHandle) {
    let handle = app.clone();
    let _ = on_window_thread(&handle, move |app| {
        if is_active(app) {
            return Ok(());
        }
        let Some(win) = app.get_webview_window("main") else {
            return Ok(());
        };
        let (canon_w, canon_h) = {
            let state = app.state::<AppState>();
            let s = state.settings.lock().unwrap();
            crate::window_dimensions(&s.keyboard_layout, s.scale)
        };
        let dpi = win.scale_factor().unwrap_or(1.0);
        let ins = crate::bubble_headroom::insets_phys(app);
        let expected_phys_w =
            (canon_w * dpi).round().max(1.0) as u32 + (ins.left.max(0) + ins.right.max(0)) as u32;
        if let Ok(live) = win.inner_size() {
            if live.width > expected_phys_w.saturating_add(16) {
                let target_h = live
                    .height
                    .max((canon_h * dpi).round().max(1.0) as u32);
                let _ = apply_stage_size(&win, expected_phys_w, target_h, dpi);
            }
        }
        Ok(())
    });
}

fn right_extension(left: i32, width: u32, work_right: i64, requested: u32) -> u32 {
    (work_right - i64::from(left) - i64::from(width)).clamp(0, i64::from(requested)) as u32
}

#[tauri::command]
pub(crate) async fn begin_handover_stage(
    app: AppHandle,
    stage_id: u64,
) -> Result<StageBounds, String> {
    tauri::async_runtime::spawn_blocking(move || {
        on_window_thread(&app, move |app| {
            let holder = app.state::<HandoverStage>();
            let old = {
                let mut session = holder.0.lock().unwrap();
                if session.latest == stage_id {
                    if let Some(active) = session.active.filter(|a| a.id == stage_id) {
                        return Ok(active.bounds);
                    }
                }
                if stage_id <= session.latest {
                    return Err("Stage request has ended".into());
                }
                session.latest = stage_id;
                session.active
            };
            let win = app
                .get_webview_window("main")
                .ok_or("Pet window is closed")?;
            if let Some(active) = old {
                restore(&win, active)?;
                holder.0.lock().unwrap().active = None;
            }
            crate::bubble_headroom::collapse_on_main_thread(app);
            let state = app.state::<AppState>();
            if state.dragging.load(Ordering::Acquire) {
                return Err("Pet is being dragged".into());
            }
            if state.fishing_active.load(Ordering::Acquire) {
                return Err("Handover is disabled while fishing".into());
            }
            let (scale, canon_w, canon_h) = {
                let s = state.settings.lock().unwrap();
                if !s.lao_wu_handover {
                    return Err("Handover animation is disabled".into());
                }
                let (cw, ch) = crate::window_dimensions(&s.keyboard_layout, s.scale);
                (s.scale.clamp(0.2, 1.5), cw, ch)
            };
            let dpi = win.scale_factor().map_err(|e| e.to_string())?;
            let live_size = win.inner_size().map_err(|e| e.to_string())?;
            let (base_w_phys, base_h_phys) = canonical_stage_base_phys(
                canon_w,
                canon_h,
                live_size.width,
                live_size.height,
                dpi,
            );
            let origin = win.inner_position().map_err(|e| e.to_string())?;
            let monitor = win
                .current_monitor()
                .map_err(|e| e.to_string())?
                .ok_or("No pet monitor")?;
            let area = monitor.work_area();
            let right = i64::from(area.position.x) + i64::from(area.size.width);
            let extension = right_extension(
                origin.x,
                base_w_phys,
                right,
                (470.0 * scale * dpi).round() as u32,
            );
            #[cfg(windows)]
            let extension = if crate::win_needs_win7_ulw() {
                0
            } else {
                extension
            };
            let target_w_phys = base_w_phys.saturating_add(extension);
            if target_w_phys != live_size.width {
                apply_stage_size(&win, target_w_phys, base_h_phys, dpi)?;
            }
            let bounds = StageBounds {
                base_width: f64::from(base_w_phys) / dpi,
                base_height: f64::from(base_h_phys) / dpi,
                width: f64::from(target_w_phys) / dpi,
                height: f64::from(base_h_phys) / dpi,
                offset_x: 0.0,
                offset_y: 0.0,
            };
            holder.0.lock().unwrap().active = Some(Active {
                id: stage_id,
                bounds,
            });
            Ok(bounds)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn finish(app: &AppHandle, id: u64, notify: bool) -> Result<(), String> {
    on_window_thread(app, move |app| {
        let holder = app.state::<HandoverStage>();
        let active = {
            let mut session = holder.0.lock().unwrap();
            // A cancelled begin may still be queued behind this command.
            session.latest = session.latest.max(id);
            session.active.filter(|a| a.id == id)
        };
        if let Some(active) = active {
            if let Some(win) = app.get_webview_window("main") {
                restore(&win, active)?;
            }
            holder.0.lock().unwrap().active = None;
            if notify {
                let _ = app.emit_to(
                    "main",
                    "kuro-handover-stage-cancelled",
                    serde_json::json!({"stageId":id}),
                );
            }
        }
        Ok(())
    })
}

#[tauri::command]
pub(crate) async fn end_handover_stage(app: AppHandle, stage_id: u64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || finish(&app, stage_id, false))
        .await
        .map_err(|e| e.to_string())?
}

pub(crate) fn cancel(app: &AppHandle) {
    let active = app.state::<HandoverStage>().0.lock().unwrap().active;
    if let Some(active) = active {
        let _ = finish(app, active.id, true);
    }
}

pub(crate) fn dpi_changed(app: &AppHandle) {
    let active = app.state::<HandoverStage>().0.lock().unwrap().active;
    if let Some(active) = active {
        // Let the OS finish applying the suggested rectangle first, then
        // restore the logical host size at the new DPI. A later stage is safe.
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let _ = finish(&app, active.id, true);
        });
    }
}

pub(crate) fn is_active(app: &AppHandle) -> bool {
    app.state::<HandoverStage>().0.lock().unwrap().active.is_some()
}

pub(crate) fn hit_width(app: &AppHandle, dpi: f64, actual: f64) -> f64 {
    app.state::<HandoverStage>()
        .0
        .lock()
        .unwrap()
        .active
        .map_or(actual, |a| a.bounds.base_width * dpi)
}

#[cfg(test)]
mod tests {
    use super::{canonical_stage_base_phys, right_extension};
    #[test]
    fn clips_extension_at_the_current_monitor_without_moving_the_host() {
        assert_eq!(right_extension(200, 420, 1920, 470), 470);
        assert_eq!(right_extension(1450, 420, 1920, 470), 50);
        assert_eq!(right_extension(1510, 420, 1920, 470), 0);
        assert_eq!(right_extension(-1100, 630, -100, 705), 370);
    }

    #[test]
    fn canonical_stage_base_prevents_wide_window_ratcheting_on_delayed_shrink() {
        // Normal window within ±8px rounding adopts live pixels
        assert_eq!(
            canonical_stage_base_phys(420.0, 440.0, 422, 440, 1.0),
            (422, 440)
        );
        // Previously expanded 890px window on KWin/Wayland must snap back to canonical 420px (#210)
        assert_eq!(
            canonical_stage_base_phys(420.0, 440.0, 890, 440, 1.0),
            (420, 440)
        );
        // Fractional HiDPI (1.5x) computes canonical 630px rather than adopting stuck 1335px
        assert_eq!(
            canonical_stage_base_phys(420.0, 440.0, 1335, 660, 1.5),
            (630, 660)
        );
    }
}
