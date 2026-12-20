use serde::Deserialize;
use serde_json::Value;
use std::sync::Mutex;
use tauri::AppHandle;

#[derive(Clone, Deserialize)]
pub struct PickupRegion {
    id: String,
    bounds: [f64; 4],
}

pub fn update(app: &AppHandle, data: &Value, age: f64) {
    #[cfg(all(windows, not(feature = "win7")))]
    windows::update(app, data, age);

    #[cfg(any(not(windows), feature = "win7"))]
    let _ = (app, data, age);
}

pub fn collect(id: &str) {
    #[cfg(all(windows, not(feature = "win7")))]
    windows::collect(id);

    #[cfg(any(not(windows), feature = "win7"))]
    let _ = id;
}

pub fn mouse_input(message: u32, x: i32, y: i32) -> (bool, Option<String>) {
    #[cfg(all(windows, not(feature = "win7")))]
    {
        return windows::mouse_input(message, x, y);
    }

    #[cfg(any(not(windows), feature = "win7"))]
    {
        let _ = (message, x, y);
        (false, None)
    }
}

fn available(data: &Value, age: f64) -> bool {
    data["connected"] == true
        && (0.0..20.0).contains(&age)
        && data["me"]["user_id"]
            .as_str()
            .is_some_and(|id| !id.is_empty())
        && ((data["desktop_pickups"]["unlocked"] == true
            && data["me"]["care"]["level"].as_i64().unwrap_or(0) >= 7)
            || data["desktop_pickups"]["items"]
                .as_array()
                .is_some_and(|items| items.iter().any(|item| item["kind"] == "chest-open")))
}

#[cfg(all(windows, not(feature = "win7")))]
mod windows {
    use super::*;
    use png::Transformations;
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::io::Cursor;
    use std::ptr::{null, null_mut};
    use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, Ordering};
    use std::sync::OnceLock;
    use std::thread;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, POINT, RECT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC,
        ScreenToClient, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
        HBITMAP, HDC, RGBQUAD,
    };
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, EnumWindows, FindWindowExW, GetAncestor,
        GetParent, GetSystemMetrics, GetWindowRect, IsWindow, IsWindowVisible, RegisterClassW,
        SetWindowPos, ShowWindow, UpdateLayeredWindow, WindowFromPoint, WNDCLASSW, WS_CHILD,
        WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT, GA_ROOT, HWND_TOP,
        SM_CXDRAG, SM_CYDRAG, SW_HIDE, SW_SHOW, SWP_NOACTIVATE, SWP_SHOWWINDOW, ULW_ALPHA,
        WM_ERASEBKGND, WM_NCHITTEST, HTTRANSPARENT,
    };
    use windows_sys::Win32::Graphics::Gdi::{BLENDFUNCTION, AC_SRC_ALPHA, AC_SRC_OVER};

    const STRIP_HEIGHT: f64 = 128.0;
    const TASKBAR_CLEARANCE: f64 = 6.0;
    const ITEM_COUNT: usize = 12;
    const MAX_RENDER_FAILURES: u8 = 3;

    static WINDOW: AtomicIsize = AtomicIsize::new(0);
    static RENDERER_STARTED: AtomicBool = AtomicBool::new(false);
    static NEXT_OPERATION: AtomicU64 = AtomicU64::new(0);
    static REGIONS: Mutex<Vec<PickupRegion>> = Mutex::new(Vec::new());
    static STATE: Mutex<Scene> = Mutex::new(Scene::empty());
    static REGISTERED: OnceLock<bool> = OnceLock::new();
    static SPRITES: OnceLock<HashMap<&'static str, SpriteSheet>> = OnceLock::new();

    #[derive(Clone)]
    struct Pickup {
        id: String,
        kind: &'static str,
        slot: usize,
        visible_since: Instant,
    }

    #[derive(Clone)]
    struct Animation {
        id: String,
        kind: &'static str,
        slot: usize,
        started: Instant,
    }

    struct PendingPickup {
        id: String,
        operation: String,
        started: Instant,
    }

    struct Scene {
        items: Vec<Pickup>,
        animations: Vec<Animation>,
        pending: Vec<PendingPickup>,
        logical_width: f64,
        logical_height: f64,
        scale_factor: f64,
        visible: bool,
    }

    impl Scene {
        const fn empty() -> Self {
            Self {
                items: Vec::new(),
                animations: Vec::new(),
                pending: Vec::new(),
                logical_width: 1.0,
                logical_height: STRIP_HEIGHT,
                scale_factor: 1.0,
                visible: false,
            }
        }
    }

    struct SpriteSheet {
        width: u32,
        height: u32,
        frames: u32,
        fps: u32,
        origin_x: f64,
        origin_y: f64,
        rgba: Vec<u8>,
    }

    impl SpriteSheet {
        fn frame_pixels(&self, frame: u32) -> &[u8] {
            let frame_bytes = (self.width * self.height * 4) as usize;
            let start = (frame % self.frames) as usize * frame_bytes;
            &self.rgba[start..start + frame_bytes]
        }
    }

    struct LayeredSurface {
        dc: HDC,
        bitmap: HBITMAP,
        previous: *mut c_void,
        pixels: *mut u32,
        width: i32,
        height: i32,
        failures: u8,
    }

    unsafe impl Send for LayeredSurface {}

    impl LayeredSurface {
        fn create(width: i32, height: i32) -> Option<Self> {
            if width <= 0 || height <= 0 {
                return None;
            }
            unsafe {
                let dc = CreateCompatibleDC(null_mut());
                if dc.is_null() {
                    return None;
                }
                let mut info = BITMAPINFO {
                    bmiHeader: BITMAPINFOHEADER {
                        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                        biWidth: width,
                        biHeight: -height,
                        biPlanes: 1,
                        biBitCount: 32,
                        biCompression: BI_RGB,
                        biSizeImage: 0,
                        biXPelsPerMeter: 0,
                        biYPelsPerMeter: 0,
                        biClrUsed: 0,
                        biClrImportant: 0,
                    },
                    bmiColors: [RGBQUAD {
                        rgbBlue: 0,
                        rgbGreen: 0,
                        rgbRed: 0,
                        rgbReserved: 0,
                    }],
                };
                let mut bits: *mut c_void = null_mut();
                let bitmap = CreateDIBSection(
                    dc,
                    &mut info,
                    DIB_RGB_COLORS,
                    &mut bits,
                    null_mut(),
                    0,
                );
                if bitmap.is_null() || bits.is_null() {
                    DeleteDC(dc);
                    return None;
                }
                let previous = SelectObject(dc, bitmap);
                if previous.is_null() {
                    DeleteObject(bitmap as _);
                    DeleteDC(dc);
                    return None;
                }
                Some(Self {
                    dc,
                    bitmap,
                    previous,
                    pixels: bits.cast(),
                    width,
                    height,
                    failures: 0,
                })
            }
        }

        fn clear(&mut self) {
            unsafe {
                std::ptr::write_bytes(
                    self.pixels,
                    0,
                    self.width as usize * self.height as usize,
                );
            }
        }

        fn present(&mut self, hwnd: HWND) -> bool {
            unsafe {
                let mut rect = RECT {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                };
                if GetWindowRect(hwnd, &mut rect) == 0 {
                    return false;
                }
                let screen = GetDC(null_mut());
                if screen.is_null() {
                    return false;
                }
                let destination = POINT {
                    x: rect.left,
                    y: rect.top,
                };
                let source = POINT { x: 0, y: 0 };
                let size = windows_sys::Win32::Foundation::SIZE {
                    cx: self.width,
                    cy: self.height,
                };
                let blend = BLENDFUNCTION {
                    BlendOp: AC_SRC_OVER as u8,
                    BlendFlags: 0,
                    SourceConstantAlpha: 255,
                    AlphaFormat: AC_SRC_ALPHA as u8,
                };
                let succeeded = UpdateLayeredWindow(
                    hwnd,
                    screen,
                    &destination,
                    &size,
                    self.dc,
                    &source,
                    0,
                    &blend,
                    ULW_ALPHA,
                ) != 0;
                ReleaseDC(null_mut(), screen);
                succeeded
            }
        }
    }

    impl Drop for LayeredSurface {
        fn drop(&mut self) {
            unsafe {
                SelectObject(self.dc, self.previous);
                DeleteObject(self.bitmap as _);
                DeleteDC(self.dc);
            }
        }
    }

    fn pickup_kind(value: &str) -> Option<&'static str> {
        match value {
            "power-star" | "coin-spin" | "gem-spin" | "crystal-shard" | "chest-open" => {
                Some(match value {
                    "power-star" => "power-star",
                    "coin-spin" => "coin-spin",
                    "gem-spin" => "gem-spin",
                    "crystal-shard" => "crystal-shard",
                    _ => "chest-open",
                })
            }
            _ => None,
        }
    }

    fn current_items(data: &Value, age: f64) -> Vec<Pickup> {
        if !available(data, age) {
            return Vec::new();
        }
        let now = data["server_time"].as_f64().unwrap_or(0.0) + age.max(0.0);
        data["desktop_pickups"]["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| {
                let id = item["id"].as_str()?;
                let kind = pickup_kind(item["kind"].as_str()?)?;
                let slot = item["slot"].as_u64()? as usize;
                let spawned_at = item["spawned_at"].as_f64()?;
                let expires_at = item["expires_at"].as_f64()?;
                if id.len() != 32
                    || !id.bytes().all(|byte| byte.is_ascii_hexdigit())
                    || slot >= ITEM_COUNT
                    || !spawned_at.is_finite()
                    || !expires_at.is_finite()
                    || expires_at.min(spawned_at + 10_800.0) <= now
                    || (kind != "chest-open" && !available_for_random_drop(data))
                {
                    return None;
                }
                Some(Pickup {
                    id: id.to_string(),
                    kind,
                    slot,
                    visible_since: Instant::now(),
                })
            })
            .take(ITEM_COUNT)
            .collect()
    }

    fn available_for_random_drop(data: &Value) -> bool {
        data["desktop_pickups"]["unlocked"] == true
            && data["me"]["care"]["level"].as_i64().unwrap_or(0) >= 7
    }

    pub fn update(app: &AppHandle, data: &Value, age: f64) {
        let items = current_items(data, age);
        {
            let mut scene = STATE.lock().unwrap();
            if data["connected"] != true
                || !(0.0..20.0).contains(&age)
                || data["me"]["user_id"].as_str().is_none_or(str::is_empty)
            {
                scene.pending.clear();
                scene.animations.clear();
            }
            let started_by_id: HashMap<String, Instant> = scene
                .items
                .iter()
                .map(|item| (item.id.clone(), item.visible_since))
                .collect();
            scene.visible = data["connected"] == true
                && (0.0..20.0).contains(&age)
                && data["me"]["user_id"].as_str().is_some_and(|id| !id.is_empty())
                && (!items.is_empty() || !scene.animations.is_empty())
                && !crate::runtime::paused();
            let active: std::collections::HashSet<&str> =
                items.iter().map(|item| item.id.as_str()).collect();
            let now = Instant::now();
            scene.pending.retain(|pending| {
                active.contains(pending.id.as_str())
                    && now.duration_since(pending.started) < Duration::from_secs(125)
                    && !(data["result_id"].as_str() == Some(pending.operation.as_str())
                        && now.duration_since(pending.started) >= Duration::from_millis(4600))
            });
            let pending: std::collections::HashSet<&str> =
                scene.pending.iter().map(|item| item.id.as_str()).collect();
            scene.items = items
                .into_iter()
                .filter(|item| !pending.contains(item.id.as_str()))
                .map(|mut item| {
                    if let Some(started) = started_by_id.get(item.id.as_str()) {
                        item.visible_since = *started;
                    }
                    item
                })
                .collect();
            scene.logical_width = 1.0;
            scene.logical_height = STRIP_HEIGHT;
        }

        let owner = app.clone();
        let _ = app.run_on_main_thread(move || {
            let host = desktop_view();
            let Some(monitor) = owner.primary_monitor().ok().flatten() else {
                hide_window();
                return;
            };
            let scale = monitor.scale_factor().max(1.0);
            let work = monitor.work_area();
            let width = work.size.width as i32;
            let height = (STRIP_HEIGHT * scale).round().min(work.size.height as f64) as i32;
            let logical_width = width as f64 / scale;
            let logical_height = height as f64 / scale;
            {
                let mut scene = STATE.lock().unwrap();
                scene.logical_width = logical_width.max(1.0);
                scene.logical_height = logical_height.max(1.0);
                scene.scale_factor = scale;
            }
            update_regions(logical_width, logical_height);

            if !STATE.lock().unwrap().visible || host.is_null() {
                hide_window();
                return;
            }

            let current = WINDOW.load(Ordering::Relaxed) as HWND;
            if !current.is_null()
                && unsafe {
                    IsWindow(current) == 0 || GetParent(current) != host
                }
            {
                unsafe { DestroyWindow(current) };
                WINDOW.store(0, Ordering::Relaxed);
            }

            let hwnd = if WINDOW.load(Ordering::Relaxed) == 0 {
                create_window(host)
            } else {
                WINDOW.load(Ordering::Relaxed) as HWND
            };
            if hwnd.is_null() {
                return;
            }

            let clearance = (TASKBAR_CLEARANCE * scale).round() as i32;
            let mut point = POINT {
                x: work.position.x,
                y: work.position.y + work.size.height as i32 - height - clearance,
            };
            unsafe {
                ScreenToClient(host, &mut point);
                SetWindowPos(
                    hwnd,
                    HWND_TOP,
                    point.x,
                    point.y,
                    width,
                    height,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
                ShowWindow(hwnd, SW_SHOW);
            }
            start_renderer();
        });
    }

    fn update_regions(width: f64, height: f64) {
        let regions = STATE
            .lock()
            .unwrap()
            .items
            .iter()
            .map(|item| {
                let pose = position(item.slot, width, height, &item.id);
                PickupRegion {
                    id: item.id.clone(),
                    bounds: [
                        pose.hit[0] / width,
                        pose.hit[1] / height,
                        pose.hit[2] / width,
                        pose.hit[3] / height,
                    ],
                }
            })
            .collect();
        *REGIONS.lock().unwrap() = regions;
    }

    pub fn collect(id: &str) {
        let (item, operation) = {
            let mut scene = STATE.lock().unwrap();
            let Some(item) = scene.items.iter().find(|item| item.id == id).cloned() else {
                return;
            };
            if scene.pending.iter().any(|pending| pending.id == id) {
                return;
            }
            let operation = next_operation_id();
            scene.pending.push(PendingPickup {
                id: id.to_string(),
                operation: operation.clone(),
                started: Instant::now(),
            });
            scene.animations.push(Animation {
                id: item.id.clone(),
                kind: if item.kind == "chest-open" {
                    "chest-open"
                } else {
                    "collect-burst"
                },
                slot: item.slot,
                started: Instant::now(),
            });
            scene.items.retain(|current| current.id != id);
            (item, operation)
        };
        let (width, height) = {
            let scene = STATE.lock().unwrap();
            (scene.logical_width, scene.logical_height)
        };
        update_regions(width, height);
        let command = serde_json::json!({
            "action": "collect_pickup",
            "pickup": item.id,
            "operation_id": operation,
        });
        if let Err(error) = crate::social::queue_social_command(command) {
            let mut scene = STATE.lock().unwrap();
            scene.pending.retain(|pending| pending.id != item.id);
            eprintln!("[DesktopPickups] Could not queue collection: {error}");
        }
    }

    fn next_operation_id() -> String {
        let ticks = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos() as u64)
            .unwrap_or_default();
        let sequence = NEXT_OPERATION.fetch_add(1, Ordering::Relaxed);
        format!("{ticks:016x}{sequence:016x}")
    }

    fn hide_window() {
        REGIONS.lock().unwrap().clear();
        let hwnd = WINDOW.load(Ordering::Relaxed) as HWND;
        if !hwnd.is_null() && unsafe { IsWindow(hwnd) != 0 } {
            unsafe { ShowWindow(hwnd, SW_HIDE); }
        }
    }

    fn desktop_view() -> HWND {
        unsafe extern "system" fn find(hwnd: HWND, param: LPARAM) -> BOOL {
            let class: Vec<u16> = "SHELLDLL_DefView\0".encode_utf16().collect();
            let view = FindWindowExW(hwnd, null_mut(), class.as_ptr(), null());
            if !view.is_null() && IsWindowVisible(view) != 0 {
                *(param as *mut HWND) = view;
                return 0;
            }
            1
        }
        let mut result = null_mut();
        unsafe { EnumWindows(Some(find), (&mut result as *mut HWND) as LPARAM); }
        result
    }

    fn create_window(parent: HWND) -> HWND {
        let registered = REGISTERED.get_or_init(|| unsafe {
            let name: Vec<u16> = "DeskBoxSevenPawsPickupOverlay\0".encode_utf16().collect();
            let instance = GetModuleHandleW(null());
            let class = WNDCLASSW {
                style: 0,
                lpfnWndProc: Some(window_proc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: instance,
                hIcon: null_mut(),
                hCursor: null_mut(),
                hbrBackground: null_mut(),
                lpszMenuName: null(),
                lpszClassName: name.as_ptr(),
            };
            RegisterClassW(&class) != 0
        });
        if !registered {
            return null_mut();
        }
        let name: Vec<u16> = "DeskBoxSevenPawsPickupOverlay\0".encode_utf16().collect();
        let title: Vec<u16> = "桌面寻宝\0".encode_utf16().collect();
        let instance = unsafe { GetModuleHandleW(null()) };
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                name.as_ptr(),
                title.as_ptr(),
                WS_CHILD,
                0,
                0,
                1,
                1,
                parent,
                null_mut(),
                instance,
                null(),
            )
        };
        if !hwnd.is_null() {
            WINDOW.store(hwnd as isize, Ordering::Relaxed);
        }
        hwnd
    }

    unsafe extern "system" fn window_proc(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> isize {
        if message == WM_NCHITTEST {
            return HTTRANSPARENT as isize;
        }
        if message == WM_ERASEBKGND {
            return 1;
        }
        DefWindowProcW(hwnd, message, wparam, lparam)
    }

    fn start_renderer() {
        if RENDERER_STARTED
            .compare_exchange(false, true, Ordering::Relaxed, Ordering::Relaxed)
            .is_err()
        {
            return;
        }
        thread::Builder::new()
            .name("sevenpaws-pickup-renderer".into())
            .spawn(render_loop)
            .expect("start desktop pickup renderer");
    }

    fn render_loop() {
        let mut surface: Option<LayeredSurface> = None;
        let mut retry_surface_after = Instant::now();
        loop {
            thread::sleep(Duration::from_millis(1000 / 30));
            let hwnd = WINDOW.load(Ordering::Relaxed) as HWND;
            let (visible, scale, logical_width, logical_height, items, animations) = {
                let state = STATE.lock().unwrap();
                (
                    state.visible,
                    state.scale_factor,
                    state.logical_width,
                    state.logical_height,
                    state.items.clone(),
                    state.animations.clone(),
                )
            };
            if !visible || hwnd.is_null() || unsafe { IsWindow(hwnd) == 0 } {
                surface = None;
                continue;
            }
            let width = unsafe {
                let mut rect = RECT { left: 0, top: 0, right: 0, bottom: 0 };
                if GetWindowRect(hwnd, &mut rect) == 0 { 0 } else { rect.right - rect.left }
            };
            let height = unsafe {
                let mut rect = RECT { left: 0, top: 0, right: 0, bottom: 0 };
                if GetWindowRect(hwnd, &mut rect) == 0 { 0 } else { rect.bottom - rect.top }
            };
            if surface.as_ref().is_none_or(|current| current.width != width || current.height != height) {
                if Instant::now() < retry_surface_after {
                    continue;
                }
                surface = LayeredSurface::create(width, height);
            }
            let Some(target) = surface.as_mut() else {
                unsafe { ShowWindow(hwnd, SW_HIDE); }
                retry_surface_after = Instant::now() + Duration::from_secs(1);
                continue;
            };
            target.clear();
            let now = Instant::now();
            for item in &items {
                let pose = position(item.slot, logical_width, logical_height, &item.id);
                let sheet = sprite_sheet(item.kind);
                let draw_scale = if item.kind == "chest-open" {
                    (pose.scale * 1.5).min((pose.floor - 2.0) / 96.0)
                } else {
                    pose.scale
                };
                draw_sprite(
                    target,
                    sheet,
                    if item.kind == "chest-open" {
                        0
                    } else {
                        ((now.duration_since(item.visible_since).as_secs_f64()
                            * sheet.fps as f64) as u32)
                            % sheet.frames
                    },
                    (pose.x - sheet.origin_x * draw_scale) * scale,
                    (pose.floor - sheet.origin_y * draw_scale) * scale,
                    draw_scale * scale,
                );
            }
            let mut completed = Vec::new();
            for animation in &animations {
                let sheet = sprite_sheet(animation.kind);
                let elapsed = now.duration_since(animation.started).as_secs_f64();
                if elapsed >= sheet.frames as f64 / sheet.fps as f64 {
                    completed.push(animation.started);
                    continue;
                }
                let pose = animation_position(
                    animation.slot,
                    logical_width,
                    logical_height,
                    &animation.id,
                );
                let frame = (elapsed * sheet.fps as f64) as u32;
                let (x, y, draw_scale) = if animation.kind == "chest-open" {
                    let chest_scale = (pose.scale * 1.5).min((pose.floor - 2.0) / 96.0);
                    (
                        pose.x - sheet.origin_x * chest_scale,
                        pose.floor - sheet.origin_y * chest_scale,
                        chest_scale,
                    )
                } else {
                    let width = 112.0 * pose.scale;
                    let center_y = pose.floor - 25.0 * pose.scale;
                    (
                        pose.x - width / 2.0,
                        center_y - 64.0 * pose.scale,
                        pose.scale,
                    )
                };
                draw_sprite(target, sheet, frame, x * scale, y * scale, draw_scale * scale);
            }
            if !completed.is_empty() {
                STATE.lock().unwrap().animations.retain(|animation| {
                    !completed.contains(&animation.started)
                });
            }
            let succeeded = target.present(hwnd);
            if succeeded {
                target.failures = 0;
                unsafe { ShowWindow(hwnd, SW_SHOW); }
            } else {
                target.failures = target.failures.saturating_add(1);
                if target.failures >= MAX_RENDER_FAILURES {
                    unsafe { ShowWindow(hwnd, SW_HIDE); }
                    surface = None;
                    retry_surface_after = Instant::now() + Duration::from_secs(1);
                }
            }
        }
    }

    fn sprite_sheet(kind: &str) -> &'static SpriteSheet {
        let sheets = SPRITES.get_or_init(|| {
            HashMap::from([
                (
                    "power-star",
                    decode_sheet(include_bytes!("../assets/pickup-frames/power-star.png"), 88, 84, 44.0, 76.0, 48, 30),
                ),
                (
                    "coin-spin",
                    decode_sheet(include_bytes!("../assets/pickup-frames/coin-spin.png"), 56, 56, 28.0, 48.0, 48, 30),
                ),
                (
                    "gem-spin",
                    decode_sheet(include_bytes!("../assets/pickup-frames/gem-spin.png"), 64, 64, 32.0, 56.0, 72, 30),
                ),
                (
                    "crystal-shard",
                    decode_sheet(include_bytes!("../assets/pickup-frames/crystal-shard.png"), 64, 76, 32.0, 68.0, 96, 30),
                ),
                (
                    "collect-burst",
                    decode_sheet(include_bytes!("../assets/pickup-frames/collect-burst.png"), 112, 108, 56.0, 94.0, 41, 30),
                ),
                (
                    "chest-open",
                    decode_sheet(include_bytes!("../assets/pickup-frames/chest-open.png"), 176, 112, 88.0, 96.0, 138, 30),
                ),
            ])
        });
        sheets.get(kind).unwrap_or_else(|| sheets.get("power-star").unwrap())
    }

    fn decode_sheet(
        data: &[u8],
        frame_width: u32,
        frame_height: u32,
        origin_x: f64,
        origin_y: f64,
        frames: u32,
        fps: u32,
    ) -> SpriteSheet {
        let mut decoder = png::Decoder::new(Cursor::new(data));
        decoder.set_transformations(Transformations::IDENTITY);
        let mut reader = decoder.read_info().expect("read pickup animation PNG");
        let mut output = vec![0; reader.output_buffer_size().expect("pickup PNG size")];
        let info = reader.next_frame(&mut output).expect("decode pickup animation PNG");
        assert_eq!(info.width, frame_width, "pickup frame width");
        assert_eq!(info.height, frame_height * frames, "pickup animation height");
        assert_eq!(info.color_type, png::ColorType::Rgba, "pickup animation format");
        output.truncate(info.buffer_size());
        SpriteSheet {
            width: frame_width,
            height: frame_height,
            frames,
            fps,
            origin_x,
            origin_y,
            rgba: output,
        }
    }

    fn draw_sprite(
        target: &mut LayeredSurface,
        sheet: &SpriteSheet,
        frame: u32,
        left: f64,
        top: f64,
        scale: f64,
    ) {
        if !left.is_finite() || !top.is_finite() || !scale.is_finite() || scale <= 0.0 {
            return;
        }
        let pixel_width = (sheet.width as f64 * scale).round().max(1.0) as i32;
        let pixel_height = (sheet.height as f64 * scale).round().max(1.0) as i32;
        let left = left.round() as i32;
        let top = top.round() as i32;
        let source = sheet.frame_pixels(frame);
        for y in 0..pixel_height {
            let destination_y = top + y;
            if !(0..target.height).contains(&destination_y) {
                continue;
            }
            let source_y = ((y as f64 / scale) as u32).min(sheet.height - 1);
            for x in 0..pixel_width {
                let destination_x = left + x;
                if !(0..target.width).contains(&destination_x) {
                    continue;
                }
                let source_x = ((x as f64 / scale) as u32).min(sheet.width - 1);
                let source_index = ((source_y * sheet.width + source_x) * 4) as usize;
                let destination_index =
                    (destination_y as usize * target.width as usize) + destination_x as usize;
                unsafe {
                    blend_pixel(
                        target.pixels.add(destination_index),
                        &source[source_index..source_index + 4],
                    );
                }
            }
        }
    }

    unsafe fn blend_pixel(destination: *mut u32, source: &[u8]) {
        let alpha = source[3] as u32;
        if alpha == 0 {
            return;
        }
        let inverse = 255 - alpha;
        let old = *destination;
        let old_blue = old & 0xff;
        let old_green = (old >> 8) & 0xff;
        let old_red = (old >> 16) & 0xff;
        let old_alpha = (old >> 24) & 0xff;
        let blue = source[2] as u32 * alpha / 255 + old_blue * inverse / 255;
        let green = source[1] as u32 * alpha / 255 + old_green * inverse / 255;
        let red = source[0] as u32 * alpha / 255 + old_red * inverse / 255;
        let output_alpha = alpha + old_alpha * inverse / 255;
        *destination = blue | (green << 8) | (red << 16) | (output_alpha << 24);
    }

    #[derive(Debug, PartialEq)]
    pub(super) struct Pose {
        x: f64,
        floor: f64,
        scale: f64,
        hit: [f64; 4],
    }

    pub(super) fn position(slot: usize, width: f64, height: f64, id: &str) -> Pose {
        let mut seed = 2_166_136_261_u32;
        for byte in format!("{id}:{slot}").encode_utf16() {
            seed = (seed ^ byte as u32).wrapping_mul(16_777_619);
        }
        let mut random = || {
            seed = seed.wrapping_add(0x6d2b79f5);
            let mut value = (seed ^ (seed >> 15)).wrapping_mul(seed | 1);
            value ^= value.wrapping_add((value ^ (value >> 7)).wrapping_mul(value | 61));
            (value ^ (value >> 14)) as f64 / 4_294_967_296.0
        };
        let cell = width / ITEM_COUNT as f64;
        let scale = 0.8_f64.min(cell * 0.44 / 88.0);
        let x = (slot as f64 + 0.25 + 0.5 * random()) * cell;
        let floor = height - TASKBAR_CLEARANCE - 24.0 * random();
        Pose {
            x,
            floor,
            scale,
            hit: [
                (x - 20.0 * scale).max(0.0),
                (floor - 54.0 * scale).max(0.0),
                40.0 * scale,
                54.0 * scale,
            ],
        }
    }

    pub(super) fn animation_position(
        slot: usize,
        width: f64,
        height: f64,
        id: &str,
    ) -> Pose {
        position(slot, width, height, id)
    }

    fn pickup_at(x: i32, y: i32) -> Option<String> {
        let hwnd = WINDOW.load(Ordering::Relaxed) as HWND;
        if hwnd.is_null() || crate::runtime::paused() {
            return None;
        }
        let mut rect = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        unsafe {
            let parent = GetParent(hwnd);
            if IsWindowVisible(hwnd) == 0
                || parent.is_null()
                || GetWindowRect(hwnd, &mut rect) == 0
                || x < rect.left
                || x >= rect.right
                || y < rect.top
                || y >= rect.bottom
            {
                return None;
            }
            if GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT)
                != GetAncestor(parent, GA_ROOT)
            {
                return None;
            }
        }
        let width = (rect.right - rect.left).max(1) as f64;
        let height = (rect.bottom - rect.top).max(1) as f64;
        let nx = (x - rect.left) as f64 / width;
        let ny = (y - rect.top) as f64 / height;
        REGIONS.try_lock().ok()?.iter().find(|region| {
            let [rx, ry, w, h] = region.bounds;
            nx >= rx && nx <= rx + w && ny >= ry && ny <= ry + h
        }).map(|region| region.id.clone())
    }

    static PRESSED: Mutex<Option<(String, i32, i32)>> = Mutex::new(None);

    pub fn mouse_input(message: u32, x: i32, y: i32) -> (bool, Option<String>) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{WM_LBUTTONDOWN, WM_LBUTTONUP};
        if message != WM_LBUTTONDOWN && message != WM_LBUTTONUP {
            return (false, None);
        }
        let Ok(mut pressed) = PRESSED.try_lock() else {
            return (false, None);
        };
        if message == WM_LBUTTONDOWN {
            *pressed = pickup_at(x, y).map(|id| (id, x, y));
            return (pressed.is_some(), None);
        }
        let Some((id, start_x, start_y)) = pressed.take() else {
            return (false, None);
        };
        let click = unsafe {
            (x - start_x).abs() <= GetSystemMetrics(SM_CXDRAG).max(4)
                && (y - start_y).abs() <= GetSystemMetrics(SM_CYDRAG).max(4)
        } && pickup_at(x, y).as_deref() == Some(id.as_str());
        (true, click.then_some(id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[cfg(all(windows, not(feature = "win7")))]
    #[test]
    fn pickup_animation_keeps_the_clicked_items_stable_jitter_position() {
        let id = "0123456789abcdef0123456789abcdef";
        let item = windows::position(7, 1920.0, 128.0, id);
        let animation = windows::animation_position(7, 1920.0, 128.0, id);
        assert_eq!(animation, item);
    }

    #[test]
    fn locked_accounts_and_stale_snapshots_never_show_desktop_pickups() {
        let mut data = json!({
            "connected": true,
            "me": {"user_id": "a", "care": {"level": 7}},
            "desktop_pickups": {"unlocked": true}
        });
        assert!(available(&data, 0.0));
        assert!(!available(&data, 20.0));
        assert!(!available(&data, f64::NAN));
        data["me"]["care"]["level"] = json!(6);
        assert!(!available(&data, 0.0));
        data["me"]["care"]["level"] = json!(7);
        data["connected"] = json!(false);
        assert!(!available(&data, 0.0));
    }

    #[test]
    fn returned_chest_opens_desktop_layer_for_low_level_cats() {
        let mut data = json!({
            "connected": true,
            "me": {"user_id": "a", "care": {"level": 1}},
            "desktop_pickups": {"unlocked": false, "items": [{"kind": "chest-open"}]}
        });
        assert!(available(&data, 0.0));
        assert!(!available(&data, 20.0));
        data["desktop_pickups"]["items"] = json!([]);
        assert!(!available(&data, 0.0));
    }
}
