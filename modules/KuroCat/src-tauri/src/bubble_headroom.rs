use serde::Serialize;
use std::sync::atomic::Ordering;
use std::sync::{mpsc, Mutex, OnceLock};
use std::thread::ThreadId;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::AppState;

/// Hard upper bound for temporary upward bubble headroom (logical CSS px).
/// Fits up to 4 stacked multi-session status pills even at small pet scales.
const MAX_HEADROOM_LOG: f64 = 220.0;

/// Hard upper bound for temporary horizontal bubble apron expansion (left + right combined,
/// logical CSS px). Allows shrinking the cat down to 20% (`100px`) while keeping AI status
/// bubbles at a comfortable ~280px readable width.
const MAX_HORIZ_LOG: f64 = 220.0;

static MAIN_THREAD_ID: OnceLock<ThreadId> = OnceLock::new();

pub(crate) fn init_main_thread() {
    let _ = MAIN_THREAD_ID.set(std::thread::current().id());
}

fn is_main_thread() -> bool {
    MAIN_THREAD_ID
        .get()
        .is_some_and(|&id| id == std::thread::current().id())
}

#[derive(Default, Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct BubbleInsetsPhys {
    pub top: i32,
    pub left: i32,
    pub right: i32,
}

impl BubbleInsetsPhys {
    pub(crate) fn is_active(self) -> bool {
        self.top > 0 || self.left > 0 || self.right > 0
    }
}

#[derive(Default, Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BubbleInsetsLog {
    pub top: f64,
    pub left: f64,
    pub right: f64,
    pub epoch: u64,
    pub stale: bool,
}

impl BubbleInsetsLog {
    pub(crate) fn is_active(self) -> bool {
        self.top > 0.0 || self.left > 0.0 || self.right > 0.0
    }
}

#[derive(Default, Clone, Copy)]
struct HeadroomState {
    log: BubbleInsetsLog,
    phys: BubbleInsetsPhys,
    epoch: u64,
}

#[derive(Default)]
pub(crate) struct BubbleHeadroom(Mutex<HeadroomState>);

/// Guards hit-testing and stage rect derivation against stale/desynced insets that would
/// otherwise collapse the interactive pet stage below 32px or shift it outside the window.
pub(crate) fn sanitize_insets_for_window(
    ins: BubbleInsetsPhys,
    win_w: f64,
    win_h: f64,
) -> BubbleInsetsPhys {
    if !ins.is_active() {
        return BubbleInsetsPhys::default();
    }
    let horiz = f64::from(ins.left.max(0).saturating_add(ins.right.max(0)));
    let top = f64::from(ins.top.max(0));
    if horiz >= (win_w - 32.0).max(0.0) || top >= (win_h - 32.0).max(0.0) {
        BubbleInsetsPhys::default()
    } else {
        BubbleInsetsPhys {
            top: ins.top.max(0),
            left: ins.left.max(0),
            right: ins.right.max(0),
        }
    }
}

/// Guards logical-coordinate paths (macOS AppKit points & Linux logical input regions)
/// against stale/desynced insets that would collapse the pet stage below 32 logical px.
#[allow(dead_code)]
pub(crate) fn sanitize_log_insets_for_window(
    ins: BubbleInsetsLog,
    win_w: f64,
    win_h: f64,
) -> BubbleInsetsLog {
    if !ins.is_active() {
        return BubbleInsetsLog {
            top: 0.0,
            left: 0.0,
            right: 0.0,
            ..ins
        };
    }
    let left = ins.left.max(0.0);
    let right = ins.right.max(0.0);
    let top = ins.top.max(0.0);
    if left + right >= (win_w - 32.0).max(0.0) || top >= (win_h - 32.0).max(0.0) {
        BubbleInsetsLog {
            top: 0.0,
            left: 0.0,
            right: 0.0,
            ..ins
        }
    } else {
        BubbleInsetsLog {
            top,
            left,
            right,
            ..ins
        }
    }
}

/// Clamps requested upward headroom (physical px) so the window's top edge never
/// pushes above the active monitor's `work_top`.
pub(crate) fn compute_top_extension(pet_top: i32, work_top: i32, requested: i32) -> i32 {
    let max_up = (pet_top - work_top).max(0);
    requested.max(0).min(max_up)
}

/// Splits requested horizontal expansion `(left, right)` symmetrically around the pet stage
/// and spills any edge-clamped remainder onto the opposite side so the expanded bubble apron
/// never overflows `[work_left, work_right]`.
pub(crate) fn compute_horizontal_extension(
    pet_left: i32,
    pet_width: i32,
    work_left: i32,
    work_right: i32,
    requested_total: i32,
) -> (i32, i32) {
    let req = requested_total.max(0);
    if req == 0 {
        return (0, 0);
    }
    let avail_left = (pet_left - work_left).max(0);
    let avail_right = (work_right - (pet_left + pet_width)).max(0);
    let total = req.min(avail_left.saturating_add(avail_right));
    if total <= 0 {
        return (0, 0);
    }
    let ideal_left = total / 2;
    let ideal_right = total - ideal_left;
    if ideal_left > avail_left {
        let left = avail_left;
        let right = (total - left).min(avail_right);
        (left, right)
    } else if ideal_right > avail_right {
        let right = avail_right;
        let left = (total - right).min(avail_left);
        (left, right)
    } else {
        (ideal_left, ideal_right)
    }
}

pub(crate) fn insets_phys(app: &AppHandle) -> BubbleInsetsPhys {
    app.state::<BubbleHeadroom>()
        .0
        .lock()
        .map(|s| s.phys)
        .unwrap_or_default()
}

#[allow(dead_code)]
pub(crate) fn insets_log(app: &AppHandle) -> BubbleInsetsLog {
    app.state::<BubbleHeadroom>()
        .0
        .lock()
        .map(|s| s.log)
        .unwrap_or_default()
}

/// Converts a raw native window rect `(x, y, w, h)` (physical px, Y-down) into
/// the underlying un-extended pet stage rect by stripping active top/left/right aprons.
#[allow(dead_code)]
pub(crate) fn strip_headroom_rect(
    app: &AppHandle,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
) -> (i32, i32, i32, i32) {
    let ins = sanitize_insets_for_window(insets_phys(app), f64::from(w), f64::from(h));
    if !ins.is_active() {
        return (x, y, w, h);
    }
    (
        x + ins.left,
        y + ins.top,
        (w - ins.left - ins.right).max(1),
        (h - ins.top).max(1),
    )
}

fn on_window_thread<T: Send + 'static>(
    app: &AppHandle,
    action: impl FnOnce(&AppHandle) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    if is_main_thread() {
        return action(app);
    }
    let (send, recv) = mpsc::sync_channel(1);
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = send.send(action(&handle));
    })
    .map_err(|e| e.to_string())?;
    recv.recv().map_err(|e| e.to_string())?
}

#[cfg(windows)]
fn apply_atomic_frame(
    win: &WebviewWindow,
    new_x: i32,
    new_y: i32,
    new_w: u32,
    new_h: u32,
) -> Result<(), String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_NOZORDER,
    };
    let hwnd = win.hwnd().map_err(|e| e.to_string())?.0;
    let ok = unsafe {
        SetWindowPos(
            hwnd,
            std::ptr::null_mut(),
            new_x,
            new_y,
            new_w as i32,
            new_h as i32,
            SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
        )
    };
    if ok == 0 {
        return Err("SetWindowPos failed while adjusting bubble headroom".into());
    }
    Ok(())
}

#[cfg(all(not(windows), not(target_os = "macos")))]
fn apply_atomic_frame(
    win: &WebviewWindow,
    new_x: i32,
    new_y: i32,
    new_w: u32,
    new_h: u32,
) -> Result<(), String> {
    use tauri::{PhysicalPosition, PhysicalSize};
    win.set_position(PhysicalPosition::new(new_x, new_y))
        .map_err(|e| e.to_string())?;
    win.set_size(PhysicalSize::new(new_w, new_h))
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn apply_headroom_on_main(
    app: &AppHandle,
    requested_top_log: f64,
    requested_horiz_log: f64,
    expected_epoch: Option<u64>,
) -> Result<BubbleInsetsLog, String> {
    let holder = app.state::<BubbleHeadroom>();
    let cur = *holder.0.lock().unwrap();
    if let Some(exp) = expected_epoch {
        if exp != cur.epoch {
            return Ok(BubbleInsetsLog {
                epoch: cur.epoch,
                stale: true,
                ..cur.log
            });
        }
    }

    #[cfg(windows)]
    if crate::win_needs_win7_ulw() {
        return Ok(BubbleInsetsLog {
            epoch: cur.epoch,
            stale: false,
            ..BubbleInsetsLog::default()
        });
    }

    let win = app
        .get_webview_window("main")
        .ok_or("Pet window is closed")?;
    let dpi = win.scale_factor().unwrap_or(1.0).max(0.1);

    #[cfg(target_os = "linux")]
    let (pos_x, pos_y, win_w, win_h) = crate::linux_window_client_rect(&win)
        .ok_or("Failed to query Linux pet window client rect")?;
    #[cfg(not(target_os = "linux"))]
    let (pos_x, pos_y, win_w, win_h) = {
        let pos = win.outer_position().map_err(|e| e.to_string())?;
        let sz = win.outer_size().map_err(|e| e.to_string())?;
        (pos.x, pos.y, sz.width, sz.height)
    };

    let safe_cur = sanitize_insets_for_window(cur.phys, f64::from(win_w), f64::from(win_h));
    let base_x = pos_x + safe_cur.left;
    let base_y = pos_y + safe_cur.top;
    let base_w = (win_w as i32 - safe_cur.left - safe_cur.right).max(1);
    let base_h = (win_h as i32 - safe_cur.top).max(1);

    let clamped_top_log = if requested_top_log.is_finite() {
        requested_top_log.clamp(0.0, MAX_HEADROOM_LOG)
    } else {
        0.0
    };
    let clamped_horiz_log = if crate::handover_stage::is_active(app) || !requested_horiz_log.is_finite()
    {
        0.0
    } else {
        requested_horiz_log.clamp(0.0, MAX_HORIZ_LOG)
    };

    let req_top_phys = (clamped_top_log * dpi).round() as i32;
    let req_horiz_phys = (clamped_horiz_log * dpi).round() as i32;

    let (work_left, work_top, work_right) = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| win.primary_monitor().ok().flatten())
        .map(|m| {
            let wa = m.work_area();
            if wa.size.width > 0 && wa.size.height > 0 {
                (
                    wa.position.x,
                    wa.position.y,
                    wa.position.x.saturating_add(wa.size.width as i32),
                )
            } else {
                let mp = m.position();
                let ms = m.size();
                (mp.x, mp.y, mp.x.saturating_add(ms.width as i32))
            }
        })
        .unwrap_or((base_x, 0, base_x.saturating_add(base_w)));

    let target_top_phys = compute_top_extension(base_y, work_top, req_top_phys);
    let (target_left_phys, target_right_phys) = compute_horizontal_extension(
        base_x,
        base_w,
        work_left,
        work_right,
        req_horiz_phys,
    );

    let target_phys = BubbleInsetsPhys {
        top: target_top_phys,
        left: target_left_phys,
        right: target_right_phys,
    };
    if target_phys == cur.phys && safe_cur == cur.phys {
        return Ok(BubbleInsetsLog {
            epoch: cur.epoch,
            stale: false,
            ..cur.log
        });
    }

    let new_x = base_x - target_phys.left;
    let new_y = base_y - target_phys.top;
    let new_w = (base_w + target_phys.left + target_phys.right).max(1) as u32;
    let new_h = (base_h + target_phys.top).max(1) as u32;
    apply_atomic_frame(&win, new_x, new_y, new_w, new_h)?;

    // Read back the actual post-resize geometry so OS minimum-track clamping never desyncs
    // stored insets from the real window bounds.
    let actual_phys = if !target_phys.is_active() {
        BubbleInsetsPhys::default()
    } else {
        #[cfg(target_os = "linux")]
        let actual_rect = crate::linux_window_client_rect(&win);
        #[cfg(not(target_os = "linux"))]
        let actual_rect = win
            .outer_position()
            .ok()
            .zip(win.outer_size().ok())
            .map(|(p, s)| (p.x, p.y, s.width, s.height));
        if let Some((ax, ay, aw, ah)) = actual_rect {
            if aw == new_w && ah == new_h {
                target_phys
            } else {
                let extra_w = (aw as i32 - base_w).max(0);
                let extra_h = (ah as i32 - base_h).max(0);
                let left = (base_x - ax).clamp(0, extra_w);
                let right = (extra_w - left).max(0);
                let top = (base_y - ay).clamp(0, extra_h);
                sanitize_insets_for_window(
                    BubbleInsetsPhys { top, left, right },
                    f64::from(aw),
                    f64::from(ah),
                )
            }
        } else {
            target_phys
        }
    };

    let mut guard = holder.0.lock().unwrap();
    if let Some(exp) = expected_epoch {
        if exp != guard.epoch {
            return Ok(BubbleInsetsLog {
                epoch: guard.epoch,
                stale: true,
                ..guard.log
            });
        }
    }
    let actual_log = BubbleInsetsLog {
        top: f64::from(actual_phys.top) / dpi,
        left: f64::from(actual_phys.left) / dpi,
        right: f64::from(actual_phys.right) / dpi,
        epoch: guard.epoch,
        stale: false,
    };
    guard.log = actual_log;
    guard.phys = actual_phys;
    Ok(actual_log)
}

#[cfg(target_os = "macos")]
fn apply_headroom_on_main(
    app: &AppHandle,
    requested_top_log: f64,
    requested_horiz_log: f64,
    expected_epoch: Option<u64>,
) -> Result<BubbleInsetsLog, String> {
    let holder = app.state::<BubbleHeadroom>();
    let cur = *holder.0.lock().unwrap();
    if let Some(exp) = expected_epoch {
        if exp != cur.epoch {
            return Ok(BubbleInsetsLog {
                epoch: cur.epoch,
                stale: true,
                ..cur.log
            });
        }
    }
    let win = app
        .get_webview_window("main")
        .ok_or("Pet window is closed")?;
    let dpi = win.scale_factor().unwrap_or(1.0).max(0.1);
    let clamped_top_log = if requested_top_log.is_finite() {
        requested_top_log.clamp(0.0, MAX_HEADROOM_LOG)
    } else {
        0.0
    };
    let clamped_horiz_log = if crate::handover_stage::is_active(app) || !requested_horiz_log.is_finite()
    {
        0.0
    } else {
        requested_horiz_log.clamp(0.0, MAX_HORIZ_LOG)
    };

    let (top, left, right) = crate::macos_window::set_window_bubble_insets(
        &win,
        (cur.log.top, cur.log.left, cur.log.right),
        clamped_top_log,
        clamped_horiz_log,
    )
    .ok_or("Failed to apply macOS bubble headroom")?;
    let stale_result = {
        let mut guard = holder.0.lock().unwrap();
        if let Some(exp) = expected_epoch {
            if exp != guard.epoch {
                Some(BubbleInsetsLog {
                    epoch: guard.epoch,
                    stale: true,
                    ..guard.log
                })
            } else {
                let actual_log = BubbleInsetsLog {
                    top,
                    left,
                    right,
                    epoch: guard.epoch,
                    stale: false,
                };
                let actual_phys = BubbleInsetsPhys {
                    top: (top * dpi).round() as i32,
                    left: (left * dpi).round() as i32,
                    right: (right * dpi).round() as i32,
                };
                guard.log = actual_log;
                guard.phys = actual_phys;
                return Ok(actual_log);
            }
        } else {
            let actual_log = BubbleInsetsLog {
                top,
                left,
                right,
                epoch: guard.epoch,
                stale: false,
            };
            let actual_phys = BubbleInsetsPhys {
                top: (top * dpi).round() as i32,
                left: (left * dpi).round() as i32,
                right: (right * dpi).round() as i32,
            };
            guard.log = actual_log;
            guard.phys = actual_phys;
            return Ok(actual_log);
        }
    };
    if let Some(stale) = stale_result {
        // Epoch changed mid-flight (e.g. concurrent scale/layout resize): immediately revert any
        // expansion we just applied on the main thread so the window frame never leaks stale aprons (#169).
        if top > 0.0 || left > 0.0 || right > 0.0 {
            let _ = crate::macos_window::set_window_bubble_insets(
                &win,
                (top, left, right),
                0.0,
                0.0,
            );
        }
        return Ok(stale);
    }
    unreachable!()
}

#[tauri::command]
pub(crate) async fn set_agent_bubble_headroom(
    app: AppHandle,
    requested_log: f64,
    requested_horiz_log: Option<f64>,
    expected_epoch: Option<u64>,
) -> Result<BubbleInsetsLog, String> {
    // Must be `async fn` + `spawn_blocking` so `SetWindowPos` -> `WM_SIZE` -> WebView2 `SetBounds`
    // NEVER re-enters COM STA synchronously inside WebView2's `WebMessageReceived` callback!
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        if state.dragging.load(Ordering::Acquire) {
            let holder = app.state::<BubbleHeadroom>();
            let cur = *holder.0.lock().unwrap();
            return Ok(BubbleInsetsLog {
                epoch: cur.epoch,
                stale: true,
                ..cur.log
            });
        }
        let horiz = requested_horiz_log.unwrap_or(0.0);
        on_window_thread(&app, move |app| {
            apply_headroom_on_main(app, requested_log, horiz, expected_epoch)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn bump_epoch(app: &AppHandle) -> (u64, bool) {
    let holder = app.state::<BubbleHeadroom>();
    let mut guard = holder.0.lock().unwrap();
    guard.epoch = guard.epoch.wrapping_add(1);
    let active = guard.phys.is_active() || guard.log.is_active();
    (guard.epoch, active)
}

/// Phase 1 of an anchor-sensitive resize (`scale` / layout / monitor pin):
/// bumps the epoch so in-flight frontend headroom requests are rejected as stale, and
/// collapses any active native apron synchronously WITHOUT emitting reset yet (so the
/// frontend does not re-measure and lock the OLD large window dimensions before `set_size`).
pub(crate) fn collapse_for_resize(app: &AppHandle) {
    let (_, active) = bump_epoch(app);
    if active {
        let _ = on_window_thread(app, |app| apply_headroom_on_main(app, 0.0, 0.0, None));
    }
}

/// Same as [`collapse_for_resize`] when the caller is ALREADY executing on the OS main thread
/// (e.g. macOS `resize_pinned` / `place` closures) so it never deadlocks or emits a premature reset.
#[allow(dead_code)]
pub(crate) fn collapse_for_resize_on_main_thread(app: &AppHandle) {
    let (_, active) = bump_epoch(app);
    if active {
        let _ = apply_headroom_on_main(app, 0.0, 0.0, None);
    }
}

/// Phase 2 of an anchor-sensitive resize (called AFTER `set_size` / `set_position` finish):
/// ensures stored insets are zeroed, bumps the epoch, and unconditionally notifies the frontend
/// so any pre-resize CSS stage locks are cleared and layout re-measures the NEW window size.
pub(crate) fn notify_resize_settled(app: &AppHandle) {
    let epoch = {
        let holder = app.state::<BubbleHeadroom>();
        let mut guard = holder.0.lock().unwrap();
        guard.epoch = guard.epoch.wrapping_add(1);
        guard.phys = BubbleInsetsPhys::default();
        guard.log = BubbleInsetsLog {
            top: 0.0,
            left: 0.0,
            right: 0.0,
            epoch: guard.epoch,
            stale: false,
        };
        guard.epoch
    };
    let _ = app.emit_to("main", "kuro-bubble-headroom-reset", epoch);
}

/// Synchronously collapses any active top/left/right bubble aprons before an anchor-sensitive
/// native window operation (reset position, drag end, DPI change).
/// Emits `kuro-bubble-headroom-reset` so the frontend unlocks stage locks and re-syncs.
pub(crate) fn collapse(app: &AppHandle) {
    let (epoch, active) = bump_epoch(app);
    if active {
        let _ = on_window_thread(app, |app| apply_headroom_on_main(app, 0.0, 0.0, None));
    }
    let _ = app.emit_to("main", "kuro-bubble-headroom-reset", epoch);
}

/// Same as [`collapse`] when the caller is ALREADY executing on the OS main thread
/// (avoids re-entering `run_on_main_thread` and deadlocking).
pub(crate) fn collapse_on_main_thread(app: &AppHandle) {
    let (epoch, active) = bump_epoch(app);
    if active {
        let _ = apply_headroom_on_main(app, 0.0, 0.0, None);
    }
    let _ = app.emit_to("main", "kuro-bubble-headroom-reset", epoch);
}

pub(crate) fn dpi_changed(app: &AppHandle) {
    let active = {
        let holder = app.state::<BubbleHeadroom>();
        let cur = *holder.0.lock().unwrap();
        cur.phys.is_active() || cur.log.is_active()
    };
    if !active {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        collapse(&app);
    });
}

#[cfg(test)]
mod tests {
    use super::{
        compute_horizontal_extension, compute_top_extension, sanitize_insets_for_window,
        sanitize_log_insets_for_window, BubbleInsetsLog, BubbleInsetsPhys,
    };

    #[test]
    fn sanitize_insets_rejects_stale_aprons_that_would_crush_pet_stage() {
        let valid = BubbleInsetsPhys {
            top: 48,
            left: 90,
            right: 90,
        };
        assert_eq!(sanitize_insets_for_window(valid, 280.0, 150.0), valid);
        // Window shrank to 100x100 while insets still reflect 280x150 -> must drop stale insets.
        assert_eq!(
            sanitize_insets_for_window(valid, 100.0, 100.0),
            BubbleInsetsPhys::default()
        );
        // Edge-case where top alone would leave < 32px stage height
        assert_eq!(
            sanitize_insets_for_window(
                BubbleInsetsPhys {
                    top: 80,
                    left: 0,
                    right: 0,
                },
                100.0,
                100.0,
            ),
            BubbleInsetsPhys::default()
        );

        // Logical variant used by macOS AppKit & Linux input regions
        let valid_log = BubbleInsetsLog {
            top: 48.0,
            left: 90.0,
            right: 90.0,
            epoch: 3,
            stale: false,
        };
        assert_eq!(
            sanitize_log_insets_for_window(valid_log, 280.0, 150.0),
            valid_log
        );
        let dropped_log = sanitize_log_insets_for_window(valid_log, 100.0, 100.0);
        assert_eq!((dropped_log.top, dropped_log.left, dropped_log.right), (0.0, 0.0, 0.0));
        assert_eq!(dropped_log.epoch, 3);
    }

    #[test]
    fn clamps_upward_extension_at_monitor_work_area_top() {
        assert_eq!(compute_top_extension(500, 0, 80), 80);
        assert_eq!(compute_top_extension(40, 0, 80), 40);
        assert_eq!(compute_top_extension(0, 0, 80), 0);
        assert_eq!(compute_top_extension(-30, 0, 80), 0);
        assert_eq!(compute_top_extension(120, 60, 100), 60);
        assert_eq!(compute_top_extension(500, 0, -10), 0);
        // Secondary monitor above primary with negative Y coordinates
        assert_eq!(compute_top_extension(-400, -1080, 90), 90);
        assert_eq!(compute_top_extension(-1050, -1080, 90), 30);
    }

    #[test]
    fn centers_horizontal_extension_and_spills_inward_at_screen_edges() {
        // Middle of monitor: symmetric split
        assert_eq!(compute_horizontal_extension(800, 126, 0, 1920, 154), (77, 77));
        assert_eq!(compute_horizontal_extension(800, 125, 0, 1920, 155), (77, 78));
        // Flush against right bezel: spills 100% leftward inside work area
        assert_eq!(compute_horizontal_extension(1794, 126, 0, 1920, 154), (154, 0));
        // Near right bezel (20px room on right): uses 20px right, spills 134px left
        assert_eq!(compute_horizontal_extension(1774, 126, 0, 1920, 154), (134, 20));
        // Flush against left bezel: spills 100% rightward inside work area
        assert_eq!(compute_horizontal_extension(0, 126, 0, 1920, 154), (0, 154));
        // Multi-monitor left of primary with negative X coordinates
        assert_eq!(
            compute_horizontal_extension(-126, 126, -1920, 0, 154),
            (154, 0)
        );
        // Zero / negative request or zero room
        assert_eq!(compute_horizontal_extension(800, 126, 0, 1920, 0), (0, 0));
        assert_eq!(compute_horizontal_extension(800, 126, 0, 1920, -20), (0, 0));
        assert_eq!(compute_horizontal_extension(0, 126, 0, 126, 154), (0, 0));
    }
}
