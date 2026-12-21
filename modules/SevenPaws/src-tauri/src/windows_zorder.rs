#![cfg(windows)]

use crate::AppSettings;
#[cfg(not(debug_assertions))]
use std::ffi::OsStr;
#[cfg(not(debug_assertions))]
use std::os::windows::ffi::OsStrExt;
#[cfg(not(debug_assertions))]
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, WebviewWindow};
use windows_sys::Win32::Foundation::{CloseHandle, BOOL, HANDLE, HWND, LPARAM, RECT};
use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
#[cfg(not(debug_assertions))]
use windows_sys::Win32::System::Threading::GetCurrentProcess;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, FindWindowExW, GetAncestor, GetClassNameW, GetForegroundWindow, GetShellWindow,
    GetWindow, GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
    SetWindowLongPtrW, SetWindowPos, ShowWindow, GA_ROOT, GWLP_HWNDPARENT, GWL_EXSTYLE,
    GW_HWNDPREV, HWND_NOTOPMOST, HWND_TOPMOST, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER,
    SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW,
    SW_HIDE, SW_SHOWNOACTIVATE, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
};
fn hide_hwnd_from_taskbar(hwnd: HWND) {
    if hwnd.is_null() {
        return;
    }
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let next = (style | WS_EX_TOOLWINDOW as isize) & !(WS_EX_APPWINDOW as isize);
        if style == next {
            return;
        }
        // Explorer caches taskbar eligibility while a window is visible.
        let visible = IsWindowVisible(hwnd) != 0;
        if visible {
            ShowWindow(hwnd, SW_HIDE);
        }
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
        SetWindowPos(
            hwnd, std::ptr::null_mut(), 0, 0, 0, 0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        );
        if visible {
            ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
    }
}

pub fn hide_from_taskbar(window: &WebviewWindow) {
    if let Ok(handle) = window.hwnd() {
        hide_hwnd_from_taskbar(handle.0 as HWND);
    }
}

pub(crate) fn desktop_icon_view() -> HWND {
    struct Search {
        shell_pid: u32,
        view: HWND,
    }

    unsafe extern "system" fn find_view(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let search = &mut *(lparam as *mut Search);
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid != search.shell_pid {
            return 1;
        }
        let class: Vec<u16> = "SHELLDLL_DefView\0".encode_utf16().collect();
        search.view = FindWindowExW(hwnd, std::ptr::null_mut(), class.as_ptr(), std::ptr::null());
        search.view.is_null() as BOOL
    }

    let mut search = Search { shell_pid: 0, view: std::ptr::null_mut() };
    unsafe {
        let shell = GetShellWindow();
        if !shell.is_null() && GetWindowThreadProcessId(shell, &mut search.shell_pid) != 0 {
            EnumWindows(Some(find_view), (&mut search as *mut Search) as LPARAM);
        }
    }
    search.view
}

pub fn keep_visible_on_desktop(app: &AppHandle) {
    if !crate::is_deskbox_managed() {
        return;
    }
    let owner = desktop_icon_view();
    if owner.is_null() {
        return;
    }
    let guest = app.get_webview_window("guest").and_then(|window| window.hwnd().ok());
    let guest = guest.map(|handle| handle.0 as HWND);
    for hwnd in [presenter_hwnd(app), guest].into_iter().flatten() {
        // An owner keeps a top-level pet with the desktop during Show Desktop.
        // Child parenting would change its WebView, input and screen coordinates.
        unsafe {
            if GetWindowLongPtrW(hwnd, GWLP_HWNDPARENT) != owner as isize {
                SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, owner as isize);
            }
        }
    }
}

pub(crate) fn place_party_on_desktop(window: &WebviewWindow) -> bool {
    let Ok(handle) = window.hwnd() else { return false; };
    let hwnd = handle.0 as HWND;
    let view = desktop_icon_view();
    unsafe {
        if !view.is_null() && GetWindowLongPtrW(hwnd, GWLP_HWNDPARENT) != view as isize {
            SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, view as isize);
        }
        let desktop = if view.is_null() { GetShellWindow() } else { GetAncestor(view, GA_ROOT) };
        place_above_without_activation(hwnd, desktop)
    }
}

pub(crate) fn restore_visit_z_order(window: &WebviewWindow, topmost: bool) {
    let Ok(handle) = window.hwnd() else { return; };
    let hwnd = handle.0 as HWND;
    // The desktop placement updates Win32 directly, independently of Tao's flags.
    if is_topmost(hwnd) != topmost {
        unsafe {
            SetWindowPos(hwnd, if topmost { HWND_TOPMOST } else { HWND_NOTOPMOST },
                0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOOWNERZORDER);
        }
    }
}

// Insert at the anchor's existing level, without raising its owner or taking focus.
pub(crate) fn place_above_without_activation(hwnd: HWND, anchor: HWND) -> bool {
    if hwnd.is_null() || anchor.is_null() || hwnd == anchor || is_topmost(anchor) { return false; }
    unsafe {
        let predecessor = GetWindow(anchor, GW_HWNDPREV);
        let mut flags = SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOOWNERZORDER;
        if IsWindowVisible(hwnd) == 0 { flags |= SWP_SHOWWINDOW; }
        if predecessor == hwnd && !is_topmost(hwnd) {
            return flags & SWP_SHOWWINDOW == 0 || SetWindowPos(hwnd, std::ptr::null_mut(),
                0, 0, 0, 0, flags | SWP_NOZORDER) != 0;
        }
        let insert_after = if predecessor.is_null() || is_topmost(predecessor) {
            HWND_NOTOPMOST
        } else { predecessor };
        SetWindowPos(hwnd, insert_after, 0, 0, 0, 0, flags) != 0
    }
}

fn repair_taskbar_styles(app: &AppHandle) {
    for label in ["main", "settings", "guest"] {
        let Some(window) = app.get_webview_window(label) else { continue };
        let Ok(handle) = window.hwnd() else { continue };
        let style = unsafe { GetWindowLongPtrW(handle.0 as HWND, GWL_EXSTYLE) };
        if style & WS_EX_APPWINDOW as isize != 0 || style & WS_EX_TOOLWINDOW as isize == 0 {
            let owner = app.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(window) = owner.get_webview_window(label) {
                    hide_from_taskbar(&window);
                }
            });
        }
    }
}

fn foreground_hwnd() -> HWND {
    unsafe { GetForegroundWindow() }
}

fn is_topmost(hwnd: HWND) -> bool {
    if hwnd.is_null() {
        return false;
    }
    let style = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) };
    style & WS_EX_TOPMOST as isize != 0
}

fn is_iconic(hwnd: HWND) -> bool {
    !hwnd.is_null() && unsafe { IsIconic(hwnd) != 0 }
}

fn is_ignored_shell_window(hwnd: HWND) -> bool {
    let mut buffer = [0u16; 64];
    let length = unsafe { GetClassNameW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32) };
    if length <= 0 {
        return false;
    }
    let class_name = String::from_utf16_lossy(&buffer[..length as usize]);
    matches!(
        class_name.as_str(),
        "Shell_TrayWnd"
            | "Shell_SecondaryTrayWnd"
            | "Progman"
            | "WorkerW"
            | "Windows.UI.Core.CoreWindow"
            | "XamlExplorerHostIslandWindow"
            | "MultitaskingViewFrame"
            | "TaskListThumbnailWnd"
    )
}

fn rects_overlap(first: HWND, second: HWND) -> bool {
    let mut first_rect = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    let mut second_rect = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    unsafe {
        if GetWindowRect(first, &mut first_rect) == 0
            || GetWindowRect(second, &mut second_rect) == 0
        {
            return true;
        }
    }
    first_rect.left < second_rect.right
        && first_rect.right > second_rect.left
        && first_rect.top < second_rect.bottom
        && first_rect.bottom > second_rect.top
}

fn window_is_above(candidate: HWND, model: HWND) -> bool {
    if candidate.is_null() || model.is_null() || candidate == model {
        return false;
    }
    if is_ignored_shell_window(candidate) || !rects_overlap(candidate, model) {
        return false;
    }

    struct OrderContext {
        candidate: HWND,
        model: HWND,
        candidate_above: bool,
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let context = &mut *(lparam as *mut OrderContext);
        if hwnd == context.candidate {
            context.candidate_above = true;
            0
        } else if hwnd == context.model {
            0
        } else {
            1
        }
    }

    let mut context = OrderContext {
        candidate,
        model,
        candidate_above: false,
    };
    unsafe {
        EnumWindows(
            Some(enum_proc),
            (&mut context as *mut OrderContext) as LPARAM,
        );
    }
    context.candidate_above
}

#[cfg(feature = "win7")]
fn presenter_hwnd(_app: &AppHandle) -> Option<HWND> {
    crate::win7::presenter_hwnd()
}

#[cfg(not(feature = "win7"))]
fn presenter_hwnd(app: &AppHandle) -> Option<HWND> {
    app.get_webview_window("main")?
        .hwnd()
        .ok()
        .map(|handle| handle.0 as HWND)
}

#[cfg(feature = "win7")]
fn presenter_is_visible(_app: &AppHandle) -> bool {
    crate::win7::is_visible()
}

#[cfg(not(feature = "win7"))]
fn presenter_is_visible(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .and_then(|window| window.is_visible().ok())
        .unwrap_or(false)
}

#[cfg(feature = "win7")]
fn reassert_topmost(_app: &AppHandle) {
    crate::win7::reassert_topmost();
}

#[cfg(not(feature = "win7"))]
fn reassert_topmost(app: &AppHandle) {
    let app = app.clone();
    let _ = app.clone().run_on_main_thread(move || {
        let Some(window) = app.get_webview_window("main") else {
            return;
        };
        if !window.is_visible().unwrap_or(false) {
            return;
        }
        let Ok(handle) = window.hwnd() else {
            return;
        };
        unsafe {
            SetWindowPos(
                handle.0 as HWND,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    });
}

fn settings_window_open(app: &AppHandle) -> bool {
    app.get_webview_window("settings")
        .and_then(|window| window.is_visible().ok())
        .unwrap_or(false)
}

#[cfg(not(debug_assertions))]
fn wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain(Some(0)).collect()
}

#[cfg(not(debug_assertions))]
#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteW(
        window: HWND,
        operation: *const u16,
        file: *const u16,
        parameters: *const u16,
        directory: *const u16,
        show_command: i32,
    ) -> isize;
}

#[cfg(not(debug_assertions))]
#[link(name = "advapi32")]
extern "system" {
    fn OpenProcessToken(process: HANDLE, access: u32, token: *mut HANDLE) -> BOOL;
    fn GetTokenInformation(
        token: HANDLE,
        information_class: u32,
        information: *mut std::ffi::c_void,
        information_length: u32,
        return_length: *mut u32,
    ) -> BOOL;
}

#[cfg(not(debug_assertions))]
fn is_elevated() -> bool {
    #[repr(C)]
    struct TokenElevation {
        token_is_elevated: u32,
    }
    unsafe {
        let mut token = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), 0x0008, &mut token) == 0 || token.is_null() {
            return false;
        }
        let mut elevation = TokenElevation {
            token_is_elevated: 0,
        };
        let mut returned = 0u32;
        let ok = GetTokenInformation(
            token,
            20,
            (&mut elevation as *mut TokenElevation).cast(),
            std::mem::size_of::<TokenElevation>() as u32,
            &mut returned,
        );
        CloseHandle(token);
        ok != 0 && elevation.token_is_elevated != 0
    }
}

#[cfg(not(debug_assertions))]
fn launch_elevated(exe: &Path, parameters: &str) -> bool {
    let operation = wide(OsStr::new("runas"));
    let file = wide(exe.as_os_str());
    let parameters = wide(OsStr::new(parameters));
    let directory = exe.parent().map(|parent| wide(parent.as_os_str()));
    let directory = directory
        .as_ref()
        .map_or(std::ptr::null(), |value| value.as_ptr());
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            operation.as_ptr(),
            file.as_ptr(),
            parameters.as_ptr(),
            directory,
            1,
        )
    };
    result > 32
}

#[cfg(debug_assertions)]
pub fn is_elevated_now() -> bool {
    false
}

#[cfg(not(debug_assertions))]
pub fn is_elevated_now() -> bool {
    is_elevated()
}

#[cfg(debug_assertions)]
pub fn request_elevated_startup(_enabled: bool) -> bool {
    false
}

#[cfg(not(debug_assertions))]
pub fn request_elevated_startup(enabled: bool) -> bool {
    if !enabled || is_elevated() {
        return false;
    }
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    launch_elevated(&exe, &format!("--wait-pid {}", std::process::id()))
}

pub fn wait_for_owner_exit(process_id: u32) {
    unsafe {
        let process: HANDLE = OpenProcess(PROCESS_SYNCHRONIZE, 0, process_id);
        if !process.is_null() {
            WaitForSingleObject(process, u32::MAX);
            CloseHandle(process);
        }
    }
}

pub fn wait_for_process_exit(process_id: u32) -> bool {
    if process_id == 0 {
        return false;
    }
    unsafe {
        let process: HANDLE = OpenProcess(PROCESS_SYNCHRONIZE, 0, process_id);
        if process.is_null() {
            return false;
        }
        let result = WaitForSingleObject(process, 15_000);
        CloseHandle(process);
        result == 0
    }
}

#[cfg(debug_assertions)]
pub fn restart_as_admin(_app: AppHandle) -> Result<String, String> {
    Err("开发模式不支持管理员重启，请使用 Windows 发布包验证".to_string())
}

#[cfg(not(debug_assertions))]
pub fn restart_as_admin(app: AppHandle) -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    let process_id = std::process::id();
    if let Some(settings) = app.get_webview_window("settings") {
        let _ = settings.hide();
    }
    std::thread::spawn(move || {
        if launch_elevated(&exe, &format!("--wait-pid {process_id}")) {
            #[cfg(not(feature = "win7"))]
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.hide();
            }
            #[cfg(feature = "win7")]
            crate::win7::set_visible(false);
            app.exit(0);
        }
    });
    Ok("已发起管理员重启请求，请确认 UAC；取消后当前实例会继续运行".to_string())
}

pub fn start_guard(app: AppHandle, settings: Arc<Mutex<AppSettings>>, dragging: Arc<AtomicBool>) {
    thread::spawn(move || {
        let mut last_foreground = 0isize;
        let mut foreground_attempts = 0u32;
        let mut last_reassert = Instant::now() - Duration::from_secs(10);
        let mut last_enum_check = Instant::now() - Duration::from_secs(2);
        let mut foreground_just_changed = true;
        let mut last_taskbar_check = Instant::now();

        loop {
            thread::sleep(Duration::from_millis(150));

            // Tauri may recreate extended styles after show/resize/topmost changes.
            if last_taskbar_check.elapsed() >= Duration::from_secs(1) {
                repair_taskbar_styles(&app);
                let owner = app.clone();
                let _ = app.run_on_main_thread(move || keep_visible_on_desktop(&owner));
                last_taskbar_check = Instant::now();
            }

            if dragging.load(Ordering::Relaxed) || settings_window_open(&app) {
                last_foreground = 0;
                foreground_attempts = 0;
                foreground_just_changed = true;
                continue;
            }
            let always_on_top = settings
                .lock()
                .map(|settings| settings.always_on_top)
                .unwrap_or(false);
            if !always_on_top || !presenter_is_visible(&app) {
                last_foreground = 0;
                foreground_attempts = 0;
                foreground_just_changed = true;
                continue;
            }
            let Some(our_hwnd) = presenter_hwnd(&app) else {
                foreground_just_changed = true;
                continue;
            };
            if is_iconic(our_hwnd) {
                foreground_just_changed = true;
                continue;
            }

            let foreground = foreground_hwnd();
            if foreground as isize != last_foreground {
                last_foreground = foreground as isize;
                foreground_attempts = 0;
                foreground_just_changed = true;
                last_reassert = Instant::now() - Duration::from_secs(10);
            }

            let lost_topmost = !is_topmost(our_hwnd);
            // EnumWindows is the expensive part; run it on foreground changes, while
            // recovering, or occasionally as a safety net instead of every tick.
            let run_enum = foreground_just_changed
                || foreground_attempts > 0
                || last_enum_check.elapsed() >= Duration::from_millis(900);
            let foreground_above = !lost_topmost
                && run_enum
                && !foreground.is_null()
                && foreground != our_hwnd
                && window_is_above(foreground, our_hwnd);
            if run_enum {
                last_enum_check = Instant::now();
            }
            foreground_just_changed = false;

            if !lost_topmost && !foreground_above {
                if run_enum {
                    foreground_attempts = 0;
                }
                continue;
            }

            let cooldown = if lost_topmost {
                Duration::from_millis(250)
            } else {
                match foreground_attempts {
                    0 => Duration::ZERO,
                    1 => Duration::from_millis(350),
                    _ => Duration::from_millis(900),
                }
            };
            if last_reassert.elapsed() >= cooldown {
                reassert_topmost(&app);
                last_reassert = Instant::now();
                foreground_attempts = foreground_attempts.saturating_add(1);
            }
        }
    });
}

#[cfg(all(test, windows))]
mod tests {
    use super::{hide_hwnd_from_taskbar, is_topmost, place_above_without_activation, window_is_above};
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, GetForegroundWindow, GetWindowLongPtrW, GetWindowRect,
        IsWindowVisible, SetWindowLongPtrW, SetWindowPos, ShowWindow, GWL_EXSTYLE, HWND_NOTOPMOST, HWND_TOPMOST,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_SHOWNOACTIVATE, WS_EX_APPWINDOW,
        WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
    };

    fn wide(value: &str) -> Vec<u16> {
        OsStr::new(value).encode_wide().chain(Some(0)).collect()
    }

    fn create_window(title: &str) -> HWND {
        let class_name = wide("STATIC");
        let title = wide(title);
        unsafe {
            CreateWindowExW(
                WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                class_name.as_ptr(),
                title.as_ptr(),
                WS_POPUP,
                100,
                100,
                200,
                200,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                GetModuleHandleW(std::ptr::null()),
                std::ptr::null(),
            )
        }
    }

    #[test]
    fn taskbar_style_preserves_visibility_bounds_and_focus() {
        for visible in [false, true] {
            let window = create_window("7paws taskbar style");
            assert!(!window.is_null());
            unsafe {
                let initial = GetWindowLongPtrW(window, GWL_EXSTYLE);
                SetWindowLongPtrW(window, GWL_EXSTYLE,
                    (initial | WS_EX_APPWINDOW as isize) & !(WS_EX_TOOLWINDOW as isize));
                if visible { ShowWindow(window, SW_SHOWNOACTIVATE); }
                let mut before = std::mem::zeroed();
                GetWindowRect(window, &mut before);
                let foreground = GetForegroundWindow();
                hide_hwnd_from_taskbar(window);
                hide_hwnd_from_taskbar(window);
                let style = GetWindowLongPtrW(window, GWL_EXSTYLE);
                assert_eq!(style & WS_EX_APPWINDOW as isize, 0);
                assert_ne!(style & WS_EX_TOOLWINDOW as isize, 0);
                assert_ne!(style & WS_EX_TOPMOST as isize, 0);
                assert_eq!(IsWindowVisible(window) != 0, visible);
                assert_eq!(GetForegroundWindow(), foreground);
                let mut after = std::mem::zeroed();
                GetWindowRect(window, &mut after);
                assert_eq!((before.left, before.top, before.right, before.bottom),
                    (after.left, after.top, after.right, after.bottom));
                DestroyWindow(window);
            }
        }
    }

    #[test]
    fn detects_and_recovers_topmost_order_without_activation() {
        let model = create_window("7paws Z-order model");
        let foreground = create_window("7paws Z-order foreground");
        assert!(!model.is_null() && !foreground.is_null());
        unsafe {
            SetWindowPos(
                foreground,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
            assert!(is_topmost(model));
            assert!(window_is_above(foreground, model));

            SetWindowPos(
                model,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
            assert!(!window_is_above(foreground, model));

            DestroyWindow(foreground);
            DestroyWindow(model);
        }
    }

    #[test]
    fn desktop_scene_and_feather_stay_below_a_normal_application() {
        let desktop = create_window("7paws desktop anchor");
        let application = create_window("7paws ordinary application");
        let guest = create_window("7paws party scene");
        let feather = create_window("7paws party feather");
        unsafe {
            for window in [desktop, application] {
                assert!(!window.is_null());
                assert_ne!(SetWindowPos(window, HWND_NOTOPMOST, 0, 0, 0, 0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE), 0);
            }
            let foreground = GetForegroundWindow();
            assert!(place_above_without_activation(guest, desktop));
            assert!(place_above_without_activation(feather, guest));
            assert!(place_above_without_activation(guest, desktop));
            assert!(place_above_without_activation(feather, guest));
            for window in [guest, feather] {
                assert!(!is_topmost(window));
                assert_ne!(IsWindowVisible(window), 0);
            }
            assert!(window_is_above(application, feather));
            assert!(window_is_above(feather, guest));
            assert!(window_is_above(guest, desktop));
            assert_eq!(GetForegroundWindow(), foreground);
            for window in [feather, guest, application, desktop] { DestroyWindow(window); }
        }
    }
}
