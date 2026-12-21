use serde::Serialize;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Manager};

#[cfg(windows)]
static OVERLAY_REVISION: AtomicU64 = AtomicU64::new(0);
#[cfg(windows)]
static PARTY_POSITION: std::sync::Mutex<Option<(i32, i32, std::time::Instant)>> = std::sync::Mutex::new(None);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeaserWandScreenState {
    pub cursor_x: i32,
    pub cursor_y: i32,
    pub win_x: i32,
    pub win_y: i32,
    pub win_w: i32,
    pub win_h: i32,
    pub monitor_left: i32,
    pub monitor_top: i32,
    pub monitor_right: i32,
    pub monitor_bottom: i32,
    pub scale_factor: f64,
}

#[cfg(windows)]
mod win_wand_overlay {
    use super::{OVERLAY_REVISION, PARTY_POSITION};
    use std::ptr;
    use std::sync::atomic::Ordering;
    use std::sync::Once;
    use std::thread;
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC,
        SelectObject, AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        BLENDFUNCTION, DIB_RGB_COLORS,
    };
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetCursorPos,
        IsWindowVisible, PeekMessageW, RegisterClassExW, ShowWindow, TranslateMessage, UpdateLayeredWindow,
        PM_REMOVE, SW_HIDE, SW_SHOWNOACTIVATE, ULW_ALPHA,
        WNDCLASSEXW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
        WS_EX_TRANSPARENT, WS_POPUP,
    };

    const OVL_W: usize = 320;
    const OVL_H: usize = 320;
    const HALF_W: f32 = (OVL_W as f32) * 0.5;
    const HALF_H: f32 = (OVL_H as f32) * 0.5;
    const NODE_COUNT: usize = 7;
    const SEG_LEN: f32 = 18.5;

    static REGISTER_CLASS: Once = Once::new();

    unsafe extern "system" fn wand_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    fn class_name_wide() -> Vec<u16> {
        "KuroCatTeaserWandOverlay\0".encode_utf16().collect()
    }

    #[derive(Clone, Copy)]
    struct Node {
        x: f32,
        y: f32,
        px: f32,
        py: f32,
    }

    struct Canvas {
        w: usize,
        h: usize,
        // Straight-alpha working buffer (f32 r,g,b,a in 0..1) -> converted to premul BGRA8
        buf: Vec<f32>,
    }

    impl Canvas {
        fn new(w: usize, h: usize) -> Self {
            Self {
                w,
                h,
                buf: vec![0.0; w * h * 4],
            }
        }

        fn clear(&mut self) {
            self.buf.fill(0.0);
        }

        #[inline]
        fn blend(&mut self, x: i32, y: i32, r: f32, g: f32, b: f32, a: f32) {
            if x < 0 || y < 0 || x >= self.w as i32 || y >= self.h as i32 || a <= 0.001 {
                return;
            }
            let sa = a.clamp(0.0, 1.0);
            let idx = ((y as usize) * self.w + (x as usize)) * 4;
            let da = self.buf[idx + 3];
            let out_a = sa + da * (1.0 - sa);
            if out_a <= 1e-5 {
                return;
            }
            let inv = 1.0 - sa;
            self.buf[idx] = (r * sa + self.buf[idx] * da * inv) / out_a;
            self.buf[idx + 1] = (g * sa + self.buf[idx + 1] * da * inv) / out_a;
            self.buf[idx + 2] = (b * sa + self.buf[idx + 2] * da * inv) / out_a;
            self.buf[idx + 3] = out_a;
        }

        fn draw_capsule(
            &mut self,
            ax: f32,
            ay: f32,
            bx: f32,
            by: f32,
            radius: f32,
            base: (f32, f32, f32),
            hi: (f32, f32, f32),
            shade: (f32, f32, f32),
        ) {
            let pad = radius + 2.0;
            let x0 = (ax.min(bx) - pad).floor().max(0.0) as i32;
            let x1 = (ax.max(bx) + pad).ceil().min((self.w - 1) as f32) as i32;
            let y0 = (ay.min(by) - pad).floor().max(0.0) as i32;
            let y1 = (ay.max(by) + pad).ceil().min((self.h - 1) as f32) as i32;

            let vx = bx - ax;
            let vy = by - ay;
            let len_sq = vx * vx + vy * vy;
            let len = len_sq.sqrt().max(1e-4);
            // Unit normal pointing roughly up-left for soft 3D top-left lighting
            let nx = -vy / len;
            let ny = vx / len;

            for y in y0..=y1 {
                let py = y as f32 + 0.5;
                for x in x0..=x1 {
                    let px = x as f32 + 0.5;
                    let wx = px - ax;
                    let wy = py - ay;
                    let t = if len_sq > 1e-4 {
                        (wx * vx + wy * vy) / len_sq
                    } else {
                        0.0
                    }
                    .clamp(0.0, 1.0);
                    let cx = ax + vx * t;
                    let cy = ay + vy * t;
                    let dx = px - cx;
                    let dy = py - cy;
                    let d = (dx * dx + dy * dy).sqrt();
                    let cov = (radius + 0.8 - d).clamp(0.0, 1.0);
                    if cov <= 0.001 {
                        continue;
                    }
                    // Soft 3D cylindrical lighting across radius
                    let signed_n = (dx * nx + dy * ny) / radius.max(1.0);
                    let lit = (-signed_n * 0.5 + 0.5).clamp(0.0, 1.0);
                    let (r, g, b) = if lit > 0.55 {
                        let k = ((lit - 0.55) / 0.45).clamp(0.0, 1.0);
                        (
                            base.0 + (hi.0 - base.0) * k,
                            base.1 + (hi.1 - base.1) * k,
                            base.2 + (hi.2 - base.2) * k,
                        )
                    } else {
                        let k = ((0.55 - lit) / 0.55).clamp(0.0, 1.0);
                        (
                            base.0 + (shade.0 - base.0) * k,
                            base.1 + (shade.1 - base.1) * k,
                            base.2 + (shade.2 - base.2) * k,
                        )
                    };
                    self.blend(x, y, r, g, b, cov);
                }
            }
        }

        /// Draws a soft 3D-lit sphere (for golden jingle bell, brass beads, fluffy cream tuft)
        fn draw_sphere(
            &mut self,
            cx: f32,
            cy: f32,
            radius: f32,
            base: (f32, f32, f32),
            hi: (f32, f32, f32),
            shade: (f32, f32, f32),
            spec_strength: f32,
        ) {
            let x0 = (cx - radius - 2.0).floor().max(0.0) as i32;
            let x1 = (cx + radius + 2.0).ceil().min((self.w - 1) as f32) as i32;
            let y0 = (cy - radius - 2.0).floor().max(0.0) as i32;
            let y1 = (cy + radius + 2.0).ceil().min((self.h - 1) as f32) as i32;
            for y in y0..=y1 {
                let dy = (y as f32 + 0.5) - cy;
                for x in x0..=x1 {
                    let dx = (x as f32 + 0.5) - cx;
                    let d = (dx * dx + dy * dy).sqrt();
                    let cov = (radius + 0.75 - d).clamp(0.0, 1.0);
                    if cov <= 0.001 {
                        continue;
                    }
                    let nx = (dx / radius.max(1.0)).clamp(-1.0, 1.0);
                    let ny = (dy / radius.max(1.0)).clamp(-1.0, 1.0);
                    let nz = (1.0 - nx * nx - ny * ny).max(0.0).sqrt();
                    // Warm key light from upper-left-front
                    let ndl = (-0.42 * nx - 0.62 * ny + 0.66 * nz).clamp(-1.0, 1.0) * 0.5 + 0.5;
                    let mut r = shade.0 + (base.0 - shade.0) * (ndl * 1.15).clamp(0.0, 1.0);
                    let mut g = shade.1 + (base.1 - shade.1) * (ndl * 1.15).clamp(0.0, 1.0);
                    let mut b = shade.2 + (base.2 - shade.2) * (ndl * 1.15).clamp(0.0, 1.0);
                    // Specular highlight dot
                    let spec = (-0.38 * nx - 0.56 * ny + 0.74 * nz).max(0.0).powf(12.0) * spec_strength;
                    let rim = (1.0 - nz).powf(2.4) * 0.25;
                    let boost = (spec + rim).clamp(0.0, 1.0);
                    r = (r + (hi.0 - r) * boost).clamp(0.0, 1.0);
                    g = (g + (hi.1 - g) * boost).clamp(0.0, 1.0);
                    b = (b + (hi.2 - b) * boost).clamp(0.0, 1.0);
                    self.blend(x, y, r, g, b, cov);
                }
            }
        }

        /// Draws a layered iridescent pheasant feather (cream base -> primary -> accent -> luminous tip + barring + cream quill)
        fn draw_feather(
            &mut self,
            ox: f32,
            oy: f32,
            angle: f32,
            length: f32,
            max_width: f32,
            curve: f32,
            primary_col: (f32, f32, f32),
            accent_col: (f32, f32, f32),
            tip_col: (f32, f32, f32),
        ) {
            let cos_a = angle.cos();
            let sin_a = angle.sin();
            let pad = length + max_width + curve.abs() + 4.0;
            let x0 = (ox - pad).floor().max(0.0) as i32;
            let x1 = (ox + pad).ceil().min((self.w - 1) as f32) as i32;
            let y0 = (oy - pad).floor().max(0.0) as i32;
            let y1 = (oy + pad).ceil().min((self.h - 1) as f32) as i32;
            let cream_base = (1.0, 0.969, 0.929); // #fff7ed

            for y in y0..=y1 {
                let py = y as f32 + 0.5 - oy;
                for x in x0..=x1 {
                    let px = x as f32 + 0.5 - ox;
                    // Transform into feather local coords: u along length (0..length), v across width
                    let u_px = px * cos_a + py * sin_a;
                    let v_raw = -px * sin_a + py * cos_a;
                    if u_px < -2.0 || u_px > length + 2.0 {
                        continue;
                    }
                    let u = (u_px / length).clamp(0.0, 1.0);
                    // Gentle organic feather curve along spine
                    let spine_v = curve * u * u;
                    let v = v_raw - spine_v;

                    // Lush tapered pheasant feather silhouette (narrow stem -> broad mid -> graceful rounded tip)
                    let swell = (u * std::f32::consts::PI).sin().powf(0.64);
                    let tip_full = 0.24 + 0.76 * (1.0 - (u - 0.58).max(0.0) * 0.52);
                    let half_w = (max_width * 0.5 * swell * tip_full).max(0.5);

                    // Subtle organic feather barb notch near u ~ 0.66
                    let notch = if v > 0.0 && (u - 0.66).abs() < 0.055 {
                        1.0 - 0.20 * (1.0 - (u - 0.66).abs() / 0.055)
                    } else {
                        1.0
                    };
                    let eff_hw = half_w * notch;

                    let edge_d = v.abs() - eff_hw;
                    let end_cov = ((u_px + 1.0).min(length + 1.0 - u_px)).clamp(0.0, 1.0);
                    let side_cov = (1.0 - edge_d).clamp(0.0, 1.0);
                    let cov = end_cov.min(side_cov);
                    if cov <= 0.001 {
                        continue;
                    }

                    // 4-stop iridescent feather gradient matching catWandController3d.ts buildFeatherTexture!
                    let (mut r, mut g, mut b) = if u < 0.24 {
                        let k = u / 0.24;
                        (
                            cream_base.0 + (primary_col.0 - cream_base.0) * k,
                            cream_base.1 + (primary_col.1 - cream_base.1) * k,
                            cream_base.2 + (primary_col.2 - cream_base.2) * k,
                        )
                    } else if u < 0.68 {
                        let k = (u - 0.24) / 0.44;
                        (
                            primary_col.0 + (accent_col.0 - primary_col.0) * k,
                            primary_col.1 + (accent_col.1 - primary_col.1) * k,
                            primary_col.2 + (accent_col.2 - primary_col.2) * k,
                        )
                    } else {
                        let k = (u - 0.68) / 0.32;
                        (
                            accent_col.0 + (tip_col.0 - accent_col.0) * k,
                            accent_col.1 + (tip_col.1 - accent_col.1) * k,
                            accent_col.2 + (tip_col.2 - accent_col.2) * k,
                        )
                    };

                    // Subtle dark pheasant barring bands across feather blade
                    if u > 0.16 && u < 0.84 {
                        let band = ((u * 5.2) * std::f32::consts::TAU).sin();
                        if band > 0.55 {
                            let bk = ((band - 0.55) / 0.45) * 0.20;
                            r *= 1.0 - bk;
                            g *= 1.0 - bk;
                            b *= 1.0 - bk;
                        }
                    }

                    // Cross-sectional soft 3D toon shading + warm rim lift
                    let v_norm = (v / eff_hw.max(1.0)).clamp(-1.0, 1.0);
                    if v_norm > 0.18 {
                        let sh = ((v_norm - 0.18) / 0.82) * 0.28;
                        r *= 1.0 - sh;
                        g *= 1.0 - sh;
                        b *= 1.0 - sh;
                    } else if v_norm < -0.18 {
                        let hl = ((-v_norm - 0.18) / 0.82) * 0.18;
                        r = (r + (1.0 - r) * hl).min(1.0);
                        g = (g + (1.0 - g) * hl).min(1.0);
                        b = (b + (1.0 - b) * hl).min(1.0);
                    }

                    // Crisp warm-cream central quill spine (#fff8e8)
                    if u > 0.04 && u < 0.90 && v.abs() < 1.25 {
                        let qk = (1.0 - v.abs() / 1.25) * 0.78;
                        r = r + (1.0 - r) * qk;
                        g = g + (0.973 - g) * qk;
                        b = b + (0.910 - b) * qk;
                    }

                    self.blend(x, y, r, g, b, cov);
                }
            }
        }

        fn write_premul_bgra(&self, dst: &mut [u8]) {
            for i in 0..(self.w * self.h) {
                let s = i * 4;
                let a = self.buf[s + 3].clamp(0.0, 1.0);
                let r = (self.buf[s] * a * 255.0).round().clamp(0.0, 255.0) as u8;
                let g = (self.buf[s + 1] * a * 255.0).round().clamp(0.0, 255.0) as u8;
                let b = (self.buf[s + 2] * a * 255.0).round().clamp(0.0, 255.0) as u8;
                let a8 = (a * 255.0).round().clamp(0.0, 255.0) as u8;
                dst[s] = b;
                dst[s + 1] = g;
                dst[s + 2] = r;
                dst[s + 3] = a8;
            }
        }
    }

    pub fn spawn_overlay_thread(revision: u64, party_window: Option<isize>) {
        thread::spawn(move || unsafe {
            let party = party_window.is_some();
            let hinst = GetModuleHandleW(ptr::null());
            let cls_name = class_name_wide();
            REGISTER_CLASS.call_once(|| {
                let wc = WNDCLASSEXW {
                    cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                    style: 0,
                    lpfnWndProc: Some(wand_wnd_proc),
                    cbClsExtra: 0,
                    cbWndExtra: 0,
                    hInstance: hinst,
                    hIcon: ptr::null_mut(),
                    hCursor: ptr::null_mut(),
                    hbrBackground: ptr::null_mut(),
                    lpszMenuName: ptr::null(),
                    lpszClassName: cls_name.as_ptr(),
                    hIconSm: ptr::null_mut(),
                };
                RegisterClassExW(&wc);
            });

            let ex_style = WS_EX_LAYERED
                | WS_EX_TRANSPARENT
                | if party { 0 } else { WS_EX_TOPMOST }
                | WS_EX_TOOLWINDOW
                | WS_EX_NOACTIVATE;
            let hwnd = CreateWindowExW(
                ex_style,
                cls_name.as_ptr(),
                cls_name.as_ptr(),
                WS_POPUP,
                0,
                0,
                OVL_W as i32,
                OVL_H as i32,
                if party { crate::windows_zorder::desktop_icon_view() } else { ptr::null_mut() },
                ptr::null_mut(),
                hinst,
                ptr::null_mut(),
            );
            if hwnd.is_null() {
                return;
            }

            let hdc_screen = GetDC(ptr::null_mut());
            let hdc_mem = CreateCompatibleDC(hdc_screen);
            let mut bmi: BITMAPINFO = std::mem::zeroed();
            bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
            bmi.bmiHeader.biWidth = OVL_W as i32;
            bmi.bmiHeader.biHeight = -(OVL_H as i32); // top-down DIB
            bmi.bmiHeader.biPlanes = 1;
            bmi.bmiHeader.biBitCount = 32;
            bmi.bmiHeader.biCompression = BI_RGB;

            let mut bits_ptr: *mut core::ffi::c_void = ptr::null_mut();
            let hbm = CreateDIBSection(
                hdc_mem,
                &bmi,
                DIB_RGB_COLORS,
                &mut bits_ptr,
                ptr::null_mut(),
                0,
            );
            if hbm.is_null() || bits_ptr.is_null() {
                if !hbm.is_null() {
                    DeleteObject(hbm);
                }
                DeleteDC(hdc_mem);
                ReleaseDC(ptr::null_mut(), hdc_screen);
                DestroyWindow(hwnd);
                return;
            }
            let old_obj = SelectObject(hdc_mem, hbm);
            if !party { ShowWindow(hwnd, SW_SHOWNOACTIVATE); }

            let mut pt = POINT { x: 400, y: 400 };
            if party {
                if let Some((x, y, _)) = *PARTY_POSITION.lock().unwrap() { pt = POINT { x, y }; }
            } else { let _ = GetCursorPos(&mut pt); }
            let mut nodes = [Node {
                x: pt.x as f32,
                y: pt.y as f32,
                px: pt.x as f32,
                py: pt.y as f32,
            }; NODE_COUNT];
            for i in 1..NODE_COUNT {
                let fx = pt.x as f32 - (i as f32) * SEG_LEN * 0.82;
                let fy = pt.y as f32 + (i as f32) * SEG_LEN * 0.45;
                nodes[i] = Node {
                    x: fx,
                    y: fy,
                    px: fx,
                    py: fy,
                };
            }

            let mut canvas = Canvas::new(OVL_W, OVL_H);
            let mut last_tick = Instant::now();
            let mut msg = std::mem::zeroed();

            while OVERLAY_REVISION.load(Ordering::Acquire) == revision {
                while PeekMessageW(&mut msg, hwnd, 0, 0, PM_REMOVE) != 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }

                let now = Instant::now();
                let dt = now.duration_since(last_tick).as_secs_f32().clamp(0.004, 0.033);
                last_tick = now;

                let party_target = if party {
                    let mut position = PARTY_POSITION.lock().unwrap();
                    if OVERLAY_REVISION.load(Ordering::Acquire) != revision { break; }
                    match *position {
                        Some((x, y, updated)) if updated.elapsed() < Duration::from_millis(500) => {
                            // Move the handle ahead of the lure so the existing cord can trail behind it.
                            pt = POINT { x: x + 30, y: y - 70 };
                            Some((x, y))
                        }
                        _ => { *position = None; break; }
                    }
                } else {
                    let _ = GetCursorPos(&mut pt);
                    None
                };
                let cx = pt.x as f32;
                let cy = pt.y as f32;

                // 1) Pin node 0 to the wand stick tip (right at the mouse cursor)
                nodes[0].x = cx;
                nodes[0].y = cy;
                nodes[0].px = cx;
                nodes[0].py = cy;

                // 2) Verlet integration with gravity, gentle leftward arch bias, and silky air drag
                let damping = 0.915_f32.powf(dt * 60.0);
                let grav = 980.0 * dt * dt;
                for i in 1..NODE_COUNT {
                    let vx = (nodes[i].x - nodes[i].px) * damping;
                    let vy = (nodes[i].y - nodes[i].py) * damping;
                    nodes[i].px = nodes[i].x;
                    nodes[i].py = nodes[i].y;
                    // Subtle elastic curve bias so cord arches gracefully like the reference
                    let arch_x = if i <= 2 { -180.0 * dt * dt } else { -60.0 * dt * dt };
                    nodes[i].x += vx.clamp(-36.0, 36.0) + arch_x;
                    nodes[i].y += vy.clamp(-36.0, 36.0) + grav;
                }

                // 3) Elastic spring-distance relaxation (5 iterations)
                for _ in 0..5 {
                    nodes[0].x = cx;
                    nodes[0].y = cy;
                    for i in 0..(NODE_COUNT - 1) {
                        let dx = nodes[i + 1].x - nodes[i].x;
                        let dy = nodes[i + 1].y - nodes[i].y;
                        let dist = (dx * dx + dy * dy).sqrt().max(1e-4);
                        // Slight elastic stretchiness (0.86 stiffness) so hard flicks feel springy!
                        let diff = (dist - SEG_LEN) / dist * 0.86;
                        if i == 0 {
                            nodes[1].x -= dx * diff;
                            nodes[1].y -= dy * diff;
                        } else {
                            nodes[i].x += dx * diff * 0.5;
                            nodes[i].y += dy * diff * 0.5;
                            nodes[i + 1].x -= dx * diff * 0.5;
                            nodes[i + 1].y -= dy * diff * 0.5;
                        }
                    }
                    // Keep all nodes cleanly inside the 320x320 overlay bounds (leave room for large feathers)
                    for i in 1..NODE_COUNT {
                        let rx = (nodes[i].x - cx).clamp(-(HALF_W - 62.0), HALF_W - 62.0);
                        let ry = (nodes[i].y - cy).clamp(-(HALF_H - 62.0), HALF_H - 62.0);
                        nodes[i].x = cx + rx;
                        nodes[i].y = cy + ry;
                    }
                }

                // 4) Render bamboo-rod + ivory-cord + golden-bell + 5 iridescent pheasant feathers
                //    (imitating CatWand-DevPack's look inside our native Win32 320x320 Verlet overlay!)
                canvas.clear();

                // Warm bamboo shaft + walnut handle grip + cream wrap collar + golden brass pommel & tip bead
                let stick_tip_x = HALF_W + 1.0;
                let stick_tip_y = HALF_H - 4.0;
                let stick_mid_x = HALF_W + 18.0;
                let stick_mid_y = HALF_H + 19.0;
                let stick_end_x = HALF_W + 34.0;
                let stick_end_y = HALF_H + 41.0;

                // Flexible warm bamboo rod (#d9a876 with #fff5dc rim)
                canvas.draw_capsule(
                    stick_tip_x,
                    stick_tip_y,
                    stick_mid_x,
                    stick_mid_y,
                    3.2,
                    (0.851, 0.659, 0.463),
                    (1.0, 0.961, 0.863),
                    (0.580, 0.400, 0.220),
                );
                // Tactile walnut wood grip handle (#7c4d2b with #fed7aa rim)
                canvas.draw_capsule(
                    stick_mid_x,
                    stick_mid_y,
                    stick_end_x,
                    stick_end_y,
                    5.0,
                    (0.486, 0.302, 0.169),
                    (0.996, 0.843, 0.667),
                    (0.280, 0.155, 0.080),
                );
                // Cream handle wrap collar (#fef3c7)
                canvas.draw_capsule(
                    stick_mid_x - 1.2,
                    stick_mid_y - 1.6,
                    stick_mid_x + 2.8,
                    stick_mid_y + 3.6,
                    5.3,
                    (0.996, 0.953, 0.780),
                    (1.0, 1.0, 1.0),
                    (0.760, 0.680, 0.500),
                );
                // Golden brass pommel bead at bottom of grip (#f59e0b)
                canvas.draw_sphere(
                    stick_end_x,
                    stick_end_y,
                    5.2,
                    (0.961, 0.620, 0.043),
                    (0.996, 0.976, 0.765),
                    (0.620, 0.350, 0.020),
                    0.85,
                );
                // Golden brass rod tip bead (#facc15)
                canvas.draw_sphere(
                    stick_tip_x,
                    stick_tip_y,
                    4.1,
                    (0.980, 0.800, 0.082),
                    (0.996, 0.976, 0.765),
                    (0.680, 0.470, 0.030),
                    0.90,
                );

                // Bright ivory silky elastic cord (#fff7e6 with subtle warm outline for light/dark desktop legibility)
                let mut local_pts = [(0.0_f32, 0.0_f32); NODE_COUNT];
                for i in 0..NODE_COUNT {
                    local_pts[i] = (nodes[i].x - cx + HALF_W, nodes[i].y - cy + HALF_H);
                }
                for i in 0..(NODE_COUNT - 1) {
                    let (ax, ay) = local_pts[i];
                    let (bx, by) = local_pts[i + 1];
                    // Soft warm shadow casing so ivory cord pops cleanly on white wallpapers too
                    canvas.draw_capsule(
                        ax,
                        ay,
                        bx,
                        by,
                        2.6,
                        (0.62, 0.53, 0.42),
                        (0.72, 0.64, 0.52),
                        (0.45, 0.38, 0.29),
                    );
                    // Luminous ivory silky core (#fff7e6)
                    canvas.draw_capsule(
                        ax,
                        ay,
                        bx,
                        by,
                        1.75,
                        (1.0, 0.969, 0.902),
                        (1.0, 1.0, 1.0),
                        (0.88, 0.82, 0.71),
                    );
                }

                // 5 layered iridescent pheasant feathers fanning out from the golden bell & cream tuft!
                let (prev_x, prev_y) = local_pts[NODE_COUNT - 2];
                let (tip_x, tip_y) = local_pts[NODE_COUNT - 1];
                let base_ang = (tip_y - prev_y).atan2(tip_x - prev_x);
                let dir_x = base_ang.cos();
                let dir_y = base_ang.sin();
                // Shift feather origin just past the golden bell
                let tuft_x = tip_x + dir_x * 9.5;
                let tuft_y = tip_y + dir_y * 9.5;

                // Outer-left amber -> cyan -> ice-cyan feather
                canvas.draw_feather(
                    tuft_x,
                    tuft_y,
                    base_ang - 0.48,
                    48.0,
                    17.5,
                    -6.0,
                    (0.961, 0.620, 0.043), // #f59e0b
                    (0.133, 0.827, 0.933), // #22d3ee
                    (0.812, 0.980, 0.996), // #cffafe
                );
                // Outer-right amber -> violet -> lavender feather
                canvas.draw_feather(
                    tuft_x,
                    tuft_y,
                    base_ang + 0.48,
                    48.0,
                    17.5,
                    6.0,
                    (0.961, 0.620, 0.043), // #f59e0b
                    (0.659, 0.333, 0.969), // #a855f7
                    (0.961, 0.816, 0.996), // #f5d0fe
                );
                // Inner-left sunny yellow -> sky blue feather
                canvas.draw_feather(
                    tuft_x,
                    tuft_y,
                    base_ang - 0.23,
                    39.0,
                    14.5,
                    -3.2,
                    (0.992, 0.878, 0.278), // #fde047
                    (0.220, 0.741, 0.973), // #38bdf8
                    (0.878, 0.949, 0.996), // #e0f2fe
                );
                // Inner-right sunny yellow -> coral pink feather
                canvas.draw_feather(
                    tuft_x,
                    tuft_y,
                    base_ang + 0.23,
                    39.0,
                    14.5,
                    3.2,
                    (0.992, 0.878, 0.278), // #fde047
                    (0.984, 0.443, 0.522), // #fb7185
                    (1.0, 0.945, 0.949),   // #fff1f2
                );
                // Center hero pheasant feather: warm orange -> crimson rose -> bright lemon tip
                canvas.draw_feather(
                    tuft_x,
                    tuft_y,
                    base_ang,
                    55.0,
                    22.0,
                    3.5,
                    (0.984, 0.573, 0.235), // #fb923c
                    (0.957, 0.247, 0.369), // #f43f5e
                    (0.996, 0.941, 0.541), // #fef08a
                );

                // Fluffy cream feather tuft collar (#fffbeb)
                canvas.draw_sphere(
                    tuft_x,
                    tuft_y,
                    7.2,
                    (1.0, 0.984, 0.922),
                    (1.0, 1.0, 1.0),
                    (0.82, 0.76, 0.65),
                    0.22,
                );

                // Golden jingle bell (#facc15 sphere + dark #451a03 sound slit + top brass loop)
                let bell_x = tip_x + dir_x * 2.5;
                let bell_y = tip_y + dir_y * 2.5;
                canvas.draw_sphere(
                    bell_x,
                    bell_y,
                    6.8,
                    (0.980, 0.800, 0.082),
                    (0.996, 0.988, 0.910),
                    (0.710, 0.460, 0.025),
                    0.95,
                );
                // Dark brown bell slit perpendicular to cord
                let perp_x = -dir_y;
                let perp_y = dir_x;
                let slit_cx = bell_x + dir_x * 2.6;
                let slit_cy = bell_y + dir_y * 2.6;
                canvas.draw_capsule(
                    slit_cx - perp_x * 4.4,
                    slit_cy - perp_y * 4.4,
                    slit_cx + perp_x * 4.4,
                    slit_cy + perp_y * 4.4,
                    1.2,
                    (0.271, 0.102, 0.012),
                    (0.350, 0.160, 0.040),
                    (0.180, 0.060, 0.008),
                );

                let dst_slice = std::slice::from_raw_parts_mut(bits_ptr as *mut u8, OVL_W * OVL_H * 4);
                canvas.write_premul_bgra(dst_slice);

                let win_pos = if let Some((x, y)) = party_target {
                    POINT { x: x - (tuft_x + dir_x * 14.0).round() as i32,
                        y: y - (tuft_y + dir_y * 14.0).round() as i32 }
                } else {
                    POINT { x: pt.x - (OVL_W as i32) / 2, y: pt.y - (OVL_H as i32) / 2 }
                };
                let win_size = SIZE {
                    cx: OVL_W as i32,
                    cy: OVL_H as i32,
                };
                let src_pt = POINT { x: 0, y: 0 };
                let blend = BLENDFUNCTION {
                    BlendOp: AC_SRC_OVER as u8,
                    BlendFlags: 0,
                    SourceConstantAlpha: 255,
                    AlphaFormat: AC_SRC_ALPHA as u8,
                };
                UpdateLayeredWindow(
                    hwnd,
                    hdc_screen,
                    &win_pos,
                    &win_size,
                    hdc_mem,
                    &src_pt,
                    0,
                    &blend,
                    ULW_ALPHA,
                );
                if let Some(guest) = party_window.map(|handle| handle as HWND) {
                    if IsWindowVisible(guest) == 0 || !crate::windows_zorder::place_above_without_activation(hwnd, guest) {
                        ShowWindow(hwnd, SW_HIDE);
                    }
                }

                thread::sleep(Duration::from_millis(16));
            }

            SelectObject(hdc_mem, old_obj);
            DeleteObject(hbm);
            DeleteDC(hdc_mem);
            ReleaseDC(ptr::null_mut(), hdc_screen);
            DestroyWindow(hwnd);
        });
    }
}

#[cfg(windows)]
pub fn show_wand_overlay(active: bool) {
    let mut party = PARTY_POSITION.lock().unwrap();
    if !active && party.is_some() { return; }
    if active { *party = None; }
    let revision = OVERLAY_REVISION.fetch_add(1, Ordering::AcqRel) + 1;
    if active { win_wand_overlay::spawn_overlay_thread(revision, None); }
}

#[tauri::command]
pub fn set_party_wand_position(window: tauri::WebviewWindow, point: Option<[f64; 2]>) -> Result<(), String> {
    if window.label() != "guest" || !crate::social::in_party() { return Err("聚会窗口已关闭。".into()); }
    #[cfg(all(windows, not(feature = "win7")))]
    {
        let mut position = PARTY_POSITION.lock().unwrap();
        if let Some([x, y]) = point.filter(|point| !crate::runtime::paused() &&
            point.iter().all(|value| (0.0..=1.0).contains(value))) {
            let origin = window.inner_position().map_err(|error| error.to_string())?;
            let size = window.inner_size().map_err(|error| error.to_string())?;
            let guest = window.hwnd().map_err(|error| error.to_string())?.0 as isize;
            let start = position.is_none();
            *position = Some((origin.x + (x * f64::from(size.width)).round() as i32,
                origin.y + (y * f64::from(size.height)).round() as i32, std::time::Instant::now()));
            if start {
                let revision = OVERLAY_REVISION.fetch_add(1, Ordering::AcqRel) + 1;
                win_wand_overlay::spawn_overlay_thread(revision, Some(guest));
            }
        } else if position.take().is_some() {
            OVERLAY_REVISION.fetch_add(1, Ordering::AcqRel);
        }
    }
    #[cfg(not(all(windows, not(feature = "win7"))))]
    let _ = point;
    Ok(())
}

#[cfg(windows)]
fn query_cursor_and_work_area() -> Option<(i32, i32, i32, i32, i32, i32)> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

    unsafe {
        let mut pt = POINT { x: 0, y: 0 };
        if GetCursorPos(&mut pt) == 0 {
            return None;
        }
        let hmon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if !hmon.is_null() && GetMonitorInfoW(hmon, &mut mi) != 0 {
            let rc = mi.rcWork;
            return Some((pt.x, pt.y, rc.left, rc.top, rc.right, rc.bottom));
        }
        Some((pt.x, pt.y, 0, 0, 1920, 1080))
    }
}

#[cfg(not(windows))]
fn monitor_work_bounds(mon: &tauri::Monitor) -> (i32, i32, i32, i32) {
    let wa = mon.work_area();
    if wa.size.width > 0 && wa.size.height > 0 {
        (
            wa.position.x,
            wa.position.y,
            wa.position.x + wa.size.width as i32,
            wa.position.y + wa.size.height as i32,
        )
    } else {
        let mp = mon.position();
        let ms = mon.size();
        (mp.x, mp.y, mp.x + ms.width as i32, mp.y + ms.height as i32)
    }
}

#[cfg(not(windows))]
fn query_non_win_monitor_bounds(
    win: &tauri::WebviewWindow,
    pt_x: i32,
    pt_y: i32,
    sf: f64,
) -> (i32, i32, i32, i32) {
    let found = win
        .available_monitors()
        .ok()
        .and_then(|mons| {
            mons.into_iter().find(|m| {
                let p = m.position();
                let s = m.size();
                pt_x >= p.x
                    && pt_x < p.x + s.width as i32
                    && pt_y >= p.y
                    && pt_y < p.y + s.height as i32
            })
        })
        .or_else(|| win.current_monitor().ok().flatten())
        .or_else(|| win.primary_monitor().ok().flatten());
    if let Some(mon) = found {
        monitor_work_bounds(&mon)
    } else {
        (
            0,
            0,
            (1920.0 * sf.max(1.0)).round() as i32,
            (1080.0 * sf.max(1.0)).round() as i32,
        )
    }
}

#[cfg(not(windows))]
fn query_non_win_cursor_pos(scale_factor: f64) -> Option<(i32, i32)> {
    let _ = scale_factor;
    None
}

#[tauri::command]
pub fn get_teaser_wand_screen_state(app: AppHandle, window: tauri::WebviewWindow) -> Option<TeaserWandScreenState> {
    if window.label() != "main" || !crate::TEASER_WAND_ACTIVE.load(Ordering::Acquire) { return None; }
    let win = app.get_webview_window("main")?;
    let sf = win.scale_factor().unwrap_or(1.0);

    let (win_x, win_y, win_w, win_h) = crate::main_window_rect(&app)?;

    #[cfg(windows)]
    let (cx, cy, ml, mt, mr, mb) = query_cursor_and_work_area().unwrap_or((
        win_x + win_w / 2,
        win_y + win_h / 2,
        0,
        0,
        1920,
        1080,
    ));

    #[cfg(not(windows))]
    let (cx, cy, ml, mt, mr, mb) = {
        let raw_cursor = query_non_win_cursor_pos(sf);
        let (probe_x, probe_y) = raw_cursor.unwrap_or((win_x + win_w / 2, win_y + win_h / 2));
        let (ml, mt, mr, mb) = query_non_win_monitor_bounds(&win, probe_x, probe_y, sf);
        let (cx, cy) = match raw_cursor {
            Some((x, y)) => (x, y),
            None => (probe_x.clamp(ml, mr), probe_y.clamp(mt, mb)),
        };
        (cx, cy, ml, mt, mr, mb)
    };

    Some(TeaserWandScreenState {
        cursor_x: cx,
        cursor_y: cy,
        win_x,
        win_y,
        win_w,
        win_h,
        monitor_left: ml,
        monitor_top: mt,
        monitor_right: mr,
        monitor_bottom: mb,
        scale_factor: sf,
    })
}

#[tauri::command]
pub fn set_teaser_wand_window_pos(app: AppHandle, window: tauri::WebviewWindow, x: i32, y: i32) {
    if window.label() != "main" { return; }
    let origin = crate::TEASER_WAND_ORIGIN.lock().unwrap();
    if origin.is_none() { return; }
    let Some(win) = app.get_webview_window("main") else {
        return;
    };

    let Some((_, _, win_w, win_h)) = crate::main_window_rect(&app) else { return; };

    #[cfg(windows)]
    let (ml, mt, mr, mb) = {
        use windows_sys::Win32::Foundation::POINT;
        use windows_sys::Win32::Graphics::Gdi::{
            GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
        };
        unsafe {
            let pt = POINT {
                x: x.saturating_add(win_w / 2),
                y: y.saturating_add(win_h / 2),
            };
            let hmon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
            let mut mi: MONITORINFO = std::mem::zeroed();
            mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
            if !hmon.is_null() && GetMonitorInfoW(hmon, &mut mi) != 0 {
                (mi.rcWork.left, mi.rcWork.top, mi.rcWork.right, mi.rcWork.bottom)
            } else {
                (0, 0, 1920, 1080)
            }
        }
    };
    #[cfg(not(windows))]
    let (ml, mt, mr, mb) = {
        let sf = win.scale_factor().unwrap_or(1.0);
        query_non_win_monitor_bounds(&win, x + win_w / 2, y + win_h / 2, sf)
    };

    let max_x = (mr - win_w).max(ml);
    let max_y = (mb - win_h).max(mt);
    let clamped_x = x.clamp(ml, max_x);
    let clamped_y = y.clamp(mt, max_y);

    #[cfg(all(windows, feature = "win7"))]
    crate::win7::set_position(clamped_x, clamped_y);
    #[cfg(not(all(windows, feature = "win7")))]
    let _ = win.set_position(tauri::PhysicalPosition::new(clamped_x, clamped_y));
}
