use serde::Serialize;
use std::sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex};
use tauri::{AppHandle, Emitter};
use crate::config::AppSettings;

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    revision: u64,
    manual: bool,
    locked: bool,
    display_sleeping: bool,
    suspended: bool,
    hotkey_available: bool,
    monitoring: bool,
}
impl RuntimeStatus {
    fn paused(&self) -> bool { self.manual || self.locked || self.display_sleeping || self.suspended }
}
static STATUS: Mutex<RuntimeStatus> = Mutex::new(RuntimeStatus {
    revision: 0, manual: false, locked: false, display_sleeping: false,
    suspended: false, hotkey_available: false, monitoring: false,
});
static PAUSED: AtomicBool = AtomicBool::new(false);
pub fn paused() -> bool { PAUSED.load(Ordering::Acquire) }
fn update(app: &AppHandle, change: impl FnOnce(&mut RuntimeStatus)) -> RuntimeStatus {
    let mut state = STATUS.lock().unwrap();
    let previous = state.clone();
    change(&mut state);
    if *state != previous {
        state.revision += 1;
        PAUSED.store(state.paused(), Ordering::Release);
        let _ = app.emit("cat-runtime", state.clone());
    }
    state.clone()
}
#[tauri::command]
pub fn get_pet_runtime() -> RuntimeStatus { STATUS.lock().unwrap().clone() }
#[tauri::command]
pub fn toggle_pet_pause(app: AppHandle) -> RuntimeStatus {
    update(&app, |s| s.manual = !s.manual)
}
#[tauri::command]
pub fn pet_local_action(app: AppHandle, emotion: String) -> Result<(), String> {
    if !matches!(emotion.as_str(), "happy" | "angry" | "boop" | "chin" | "dizzy" | "sleep" | "wake" | "callName") {
        return Err("不支持的动作".into());
    }
    if paused() { return Err("请先恢复小猫".into()); }
    app.emit("cat-local-action", emotion).map_err(|e| e.to_string())
}

#[cfg(not(windows))]
pub fn start(_app: AppHandle, _settings: Arc<Mutex<AppSettings>>) {}

#[cfg(windows)]
pub fn start(app: AppHandle, settings: Arc<Mutex<AppSettings>>) {
    std::thread::spawn(move || windows::run(app, settings));
}

#[cfg(windows)]
mod windows {
    use super::*;
    use std::sync::OnceLock;
    use windows_sys::Win32::{Foundation::*, System::{LibraryLoader::GetModuleHandleW, Power::*, RemoteDesktop::*}, UI::{WindowsAndMessaging::*, Input::KeyboardAndMouse::*}};
    static APP: OnceLock<AppHandle> = OnceLock::new();
    // GUID_CONSOLE_DISPLAY_STATE: 0 off, 1 on, 2 dimmed.
    const DISPLAY: windows_sys::core::GUID = windows_sys::core::GUID::from_u128(0x6fe69556_704a_47a0_8f24_c28d936fda47);
    unsafe extern "system" fn procedure(hwnd: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
        if let Some(app) = APP.get() {
            match message {
                WM_HOTKEY if w == 1 => { toggle_pet_pause(app.clone()); return 0; }
                WM_WTSSESSION_CHANGE => {
                    match w as u32 {
                        WTS_SESSION_LOCK | WTS_CONSOLE_DISCONNECT | WTS_REMOTE_DISCONNECT => { update(app, |s| s.locked = true); }
                        WTS_SESSION_UNLOCK | WTS_CONSOLE_CONNECT | WTS_REMOTE_CONNECT => { update(app, |s| s.locked = false); }
                        _ => {}
                    }
                    return 0;
                }
                WM_POWERBROADCAST => {
                    match w as u32 {
                        PBT_APMSUSPEND => { update(app, |s| s.suspended = true); }
                        PBT_APMRESUMEAUTOMATIC | PBT_APMRESUMESUSPEND => { update(app, |s| s.suspended = false); }
                        PBT_POWERSETTINGCHANGE if l != 0 => {
                            let setting = &*(l as *const POWERBROADCAST_SETTING);
                            let guid = setting.PowerSetting;
                            if guid.data1 == DISPLAY.data1 && guid.data2 == DISPLAY.data2 && guid.data3 == DISPLAY.data3 && guid.data4 == DISPLAY.data4 && setting.DataLength >= 4 {
                                let value = std::ptr::read_unaligned(setting.Data.as_ptr() as *const u32);
                                update(app, |s| s.display_sleeping = value == 0);
                            }
                        }
                        _ => {}
                    }
                    return 1;
                }
                _ => {}
            }
        }
        DefWindowProcW(hwnd, message, w, l)
    }
    pub fn run(app: AppHandle, settings: Arc<Mutex<AppSettings>>) {
        let _ = APP.set(app.clone());
        unsafe {
            let name: Vec<u16> = "DeskBoxCatRuntime\0".encode_utf16().collect();
            let module = GetModuleHandleW(std::ptr::null());
            let class = WNDCLASSW { lpfnWndProc: Some(procedure), hInstance: module, lpszClassName: name.as_ptr(), ..std::mem::zeroed() };
            if RegisterClassW(&class) == 0 { return; }
            // Hidden top-level window receives power broadcasts; it never becomes a desktop pet.
            let hwnd = CreateWindowExW(0, name.as_ptr(), name.as_ptr(), 0, 0, 0, 0, 0,
                std::ptr::null_mut(), std::ptr::null_mut(), module, std::ptr::null());
            if hwnd.is_null() { return; }
            let session = WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION) != 0;
            let power = RegisterPowerSettingNotification(hwnd, &DISPLAY, 0);
            update(&app, |s| s.monitoring = session && power != 0);
            let mut configured = None;
            SetTimer(hwnd, 1, 500, None);
            let mut message: MSG = std::mem::zeroed();
            loop {
                let enabled = settings.lock().map(|s| s.pause_hotkey).unwrap_or(false);
                if configured != Some(enabled) {
                    UnregisterHotKey(hwnd, 1);
                    let registered = enabled && RegisterHotKey(hwnd, 1, MOD_ALT | MOD_SHIFT | MOD_NOREPEAT, 0x50) != 0;
                    update(&app, |s| s.hotkey_available = registered);
                    configured = Some(enabled);
                }
                if GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) <= 0 { break; }
                TranslateMessage(&message); DispatchMessageW(&message);
            }
            UnregisterHotKey(hwnd, 1); KillTimer(hwnd, 1);
            if session { WTSUnRegisterSessionNotification(hwnd); }
            if power != 0 { UnregisterPowerSettingNotification(power); }
            DestroyWindow(hwnd);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn independent_pause_reasons_do_not_resume_each_other() {
        let mut s = RuntimeStatus { manual: true, locked: true, display_sleeping: true, ..Default::default() };
        s.locked = false; assert!(s.paused());
        s.display_sleeping = false; assert!(s.paused());
        s.manual = false; assert!(!s.paused());
        s.suspended = true; assert!(s.paused());
    }
    #[test]
    fn old_settings_keep_controls_and_normalize_frame_rate() {
        let mut s: AppSettings = serde_json::from_str("{\"frameRate\":\"invalid\"}").unwrap();
        s.normalize(); assert_eq!(s.frame_rate, "auto"); assert!(s.pause_hotkey);
        assert!(!s.always_on_top);
    }
}
