use crate::config::AppSettings;
use crate::input_hook;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

/// Starts a lightweight background watcher that detects when the OS focus is inside a
/// password field (Windows UI Automation `IsPassword` + Win32 `ES_PASSWORD`; macOS native
/// `IsSecureEventInputEnabled` + `AXSecureTextField`; Linux passive AT-SPI2 D-Bus focus
/// events + native polkit/pinentry/gcr auth prompt detection), immediately suppressing
/// keystroke forwarding in `input_hook` and notifying the frontend to close/cover eyes.
pub fn start_password_privacy_watcher(
    app: AppHandle,
    settings: Arc<Mutex<AppSettings>>,
    paused_guard: Arc<AtomicBool>,
) {
    std::thread::spawn(move || {
        #[cfg(windows)]
        let mut uia = win_impl::UiaDetector::new();
        #[cfg(target_os = "macos")]
        let mut mac_ax = mac_impl::MacAxGuard::new();

        let mut active = false;
        let mut clear_streak: u8 = 0;

        loop {
            std::thread::sleep(Duration::from_millis(140));

            let guard_enabled = !paused_guard.load(Ordering::Relaxed)
                && settings
                    .lock()
                    .map(|s| s.privacy_password_guard)
                    .unwrap_or(true);

            if !guard_enabled {
                if active {
                    active = false;
                    clear_streak = 0;
                    input_hook::set_password_privacy_active(false);
                    let _ = app.emit("kuro-privacy", false);
                }
                continue;
            }

            #[cfg(windows)]
            let is_pwd = win_impl::is_focused_password_field(uia.as_mut());
            #[cfg(target_os = "macos")]
            let is_pwd = mac_impl::is_focused_password_field(&mut mac_ax);
            #[cfg(target_os = "linux")]
            let is_pwd = linux_impl::is_focused_password_field();
            #[cfg(all(not(windows), not(target_os = "macos"), not(target_os = "linux")))]
            let is_pwd = false;

            if is_pwd {
                clear_streak = 0;
                if !active {
                    active = true;
                    input_hook::set_password_privacy_active(true);
                    let _ = app.emit("kuro-privacy", true);
                }
            } else if active {
                // Brief 2-tick (~280ms) debounce before exiting so focus flickers inside a login form don't flash open
                clear_streak = clear_streak.saturating_add(1);
                if clear_streak >= 2 {
                    active = false;
                    clear_streak = 0;
                    input_hook::set_password_privacy_active(false);
                    let _ = app.emit("kuro-privacy", false);
                }
            }
        }
    });
}

/// Strict semantic password-field label matcher shared across Windows (UIA/MSAA) and macOS
/// (AXUIElement) for single-line editable inputs (e.g. financial CefSharp/Electron/web login
/// pages like 同花顺 that mask a custom text field without exposing `IsPassword` / `AXSecureTextField`).
#[cfg_attr(all(not(windows), not(target_os = "macos"), not(test)), allow(dead_code))]
pub(crate) fn looks_like_password_field_label(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 64 {
        return false;
    }
    let lower = trimmed.to_lowercase();

    // Explicit denylist prevents false positives on search bars, browser omniboxes, OTP/captcha
    // fields, or chat/editor inputs whose surrounding copy mentions passwords.
    // Note: words like "账号" / "邮箱" / "手机" / "account" / "email" / "verify" are intentionally
    // NOT denied here because real web password boxes are often labeled "请输入账号密码",
    // "邮箱密码", "Account Password", "Email Password", or "Verify Password" (#163), whereas
    // plain account/email/phone inputs contain no password keyword and already return `false`.
    const DENY_SUBSTRINGS: &[&str] = &[
        "搜索",
        "查找",
        "地址",
        "网址",
        "验证码",
        "动态码",
        "短信",
        "图形码",
        "备注",
        "标题",
        "正文",
        "评论",
        "聊天",
        "消息",
        "search",
        "find",
        "address",
        "url",
        "captcha",
        "otp",
        "sms",
        "filter",
        "query",
        "chat",
        "message",
        "comment",
        "editor",
        "console",
        "terminal",
        "pesquisar",
        "buscar",
        "suche",
        "поиск",
        "検索",
        "검색",
    ];
    if DENY_SUBSTRINGS.iter().any(|bad| lower.contains(bad)) {
        return false;
    }

    if trimmed.contains("密码")
        || trimmed.contains("口令")
        || trimmed.contains("パスワード")
        || trimmed.contains("비밀번호")
        || trimmed.contains("암호")
        || lower.contains("пароль")
        || lower.contains("contraseña")
        || lower.contains("contrasena")
        || lower.contains("mot de passe")
    {
        return true;
    }

    // Split ASCII identifiers on non-alphanumeric boundaries AND camelCase transitions so
    // `loginPassword`, `trade_pwd`, `user-passcode` match while unrelated words do not.
    let mut tokens: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut prev_lower = false;
    for ch in trimmed.chars() {
        if ch.is_ascii_alphanumeric() {
            if ch.is_ascii_uppercase() && prev_lower && !cur.is_empty() {
                tokens.push(std::mem::take(&mut cur));
            }
            prev_lower = ch.is_ascii_lowercase();
            cur.push(ch.to_ascii_lowercase());
        } else {
            if !cur.is_empty() {
                tokens.push(std::mem::take(&mut cur));
            }
            prev_lower = false;
        }
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }

    for tok in &tokens {
        if matches!(
            tok.as_str(),
            "password"
                | "passcode"
                | "passwd"
                | "passphrase"
                | "pwd"
                | "pin"
                | "senha"
                | "passwort"
                | "kennwort"
                | "clave"
        ) {
            return true;
        }
    }
    false
}

#[cfg(any(windows, target_os = "macos", test))]
const MAX_SLOW_BREAKER_PIDS: usize = 64;
#[cfg(any(windows, target_os = "macos", test))]
const UIA_SLOW_STRIKE_MS: u64 = 14;
#[cfg(any(windows, target_os = "macos", test))]
const UIA_HARD_STALL_MS: u64 = 40;
#[cfg(any(windows, target_os = "macos", test))]
const UIA_BREAKER_FIRST_COOLDOWN: Duration = Duration::from_secs(900); // 15 min
#[cfg(any(windows, target_os = "macos", test))]
const UIA_BREAKER_SECOND_COOLDOWN: Duration = Duration::from_secs(1800); // 30 min
#[cfg(any(windows, target_os = "macos", test))]
const UIA_BREAKER_MAX_COOLDOWN: Duration = Duration::from_secs(3600); // 60 min
#[cfg(any(windows, target_os = "macos", test))]
const UIA_BROWSER_SLOW_STRIKE_MS: u64 = 350;
#[cfg(any(windows, target_os = "macos", test))]
const UIA_BROWSER_STRIKES_TO_TRIP: u8 = 3;
#[cfg(any(windows, target_os = "macos", test))]
const UIA_BROWSER_COOLDOWN: Duration = Duration::from_secs(20);

#[cfg(any(windows, target_os = "macos", test))]
#[derive(Clone, Copy)]
struct SlowPidEntry {
    pid: u32,
    strikes: u8,
    trips: u8,
    cooldown_until: Option<std::time::Instant>,
}

/// Universal adaptive latency circuit breaker shared by Windows UIA and macOS AXUIElement:
/// if cross-process accessibility polling against ANY slow/heavy app stalls (`>= 40ms` once or
/// `>= 14ms` twice in a row), trip AX/UIA off for that PID (15 min -> 30 min -> 60 min) while
/// preserving zero-cost OS checks (`ES_PASSWORD` on Windows, `IsSecureEventInputEnabled` on macOS).
#[cfg(any(windows, target_os = "macos", test))]
pub(crate) struct SlowPidBreaker {
    entries: Vec<SlowPidEntry>,
}

#[cfg(any(windows, target_os = "macos", test))]
impl SlowPidBreaker {
    pub(crate) fn new() -> Self {
        Self {
            entries: Vec::with_capacity(16),
        }
    }

    pub(crate) fn is_tripped(&self, pid: u32, now: std::time::Instant) -> bool {
        if pid == 0 {
            return false;
        }
        self.entries
            .iter()
            .find(|e| e.pid == pid)
            .and_then(|e| e.cooldown_until)
            .map(|until| now < until)
            .unwrap_or(false)
    }

    pub(crate) fn record_sample(
        &mut self,
        pid: u32,
        elapsed: Duration,
        now: std::time::Instant,
    ) -> bool {
        if pid == 0 {
            return false;
        }
        let ms = elapsed.as_millis() as u64;
        if ms < UIA_SLOW_STRIKE_MS {
            if let Some(entry) = self.entries.iter_mut().find(|e| e.pid == pid) {
                entry.strikes = 0;
            }
            return false;
        }

        if let Some(pos) = self.entries.iter().position(|e| e.pid == pid) {
            let entry = &mut self.entries[pos];
            entry.strikes = entry.strikes.saturating_add(1);
            if ms >= UIA_HARD_STALL_MS || entry.strikes >= 2 {
                entry.strikes = 0;
                entry.trips = entry.trips.saturating_add(1);
                let cd = match entry.trips {
                    0 | 1 => UIA_BREAKER_FIRST_COOLDOWN,
                    2 => UIA_BREAKER_SECOND_COOLDOWN,
                    _ => UIA_BREAKER_MAX_COOLDOWN,
                };
                entry.cooldown_until = Some(now + cd);
                return true;
            }
            return false;
        }

        if self.entries.len() >= MAX_SLOW_BREAKER_PIDS {
            self.entries.remove(0);
        }
        let immediate_trip = ms >= UIA_HARD_STALL_MS;
        self.entries.push(SlowPidEntry {
            pid,
            strikes: if immediate_trip { 0 } else { 1 },
            trips: if immediate_trip { 1 } else { 0 },
            cooldown_until: if immediate_trip {
                Some(now + UIA_BREAKER_FIRST_COOLDOWN)
            } else {
                None
            },
        });
        immediate_trip
    }

    /// Gentle circuit-breaker policy dedicated to web browsers (#163):
    /// Chromium / Gecko lazy accessibility tree warm-up routinely takes 150–600ms on the first
    /// probe against a multi-tab browser, then drops to ~6–10ms thereafter. Never ban a browser
    /// for 15–60 minutes on a single cold-start wake — require 3 consecutive >= 350ms stalls and
    /// recover automatically after a short 20s cooldown.
    #[cfg(any(windows, target_os = "macos", test))]
    pub(crate) fn record_browser_sample(
        &mut self,
        pid: u32,
        elapsed: Duration,
        now: std::time::Instant,
    ) -> bool {
        if pid == 0 {
            return false;
        }
        let ms = elapsed.as_millis() as u64;
        if ms < UIA_BROWSER_SLOW_STRIKE_MS {
            if let Some(entry) = self.entries.iter_mut().find(|e| e.pid == pid) {
                entry.strikes = 0;
            }
            return false;
        }

        if let Some(pos) = self.entries.iter().position(|e| e.pid == pid) {
            let entry = &mut self.entries[pos];
            entry.strikes = entry.strikes.saturating_add(1);
            if entry.strikes >= UIA_BROWSER_STRIKES_TO_TRIP {
                entry.strikes = 0;
                entry.trips = entry.trips.saturating_add(1);
                entry.cooldown_until = Some(now + UIA_BROWSER_COOLDOWN);
                return true;
            }
            return false;
        }

        if self.entries.len() >= MAX_SLOW_BREAKER_PIDS {
            self.entries.remove(0);
        }
        self.entries.push(SlowPidEntry {
            pid,
            strikes: 1,
            trips: 0,
            cooldown_until: None,
        });
        false
    }
}

/// Pure gate deciding whether cross-process accessibility probing (Windows UIA/MSAA, macOS
/// `AXUIElement`) should be skipped while a PC game is active:
/// - Skips during active in-game 3D viewports so 140ms accessibility IPC never triggers frame
///   stutters, engine stalls, or anti-cheat warnings.
/// - Still allows probing immediately if the user Alt-Tabs into a browser during `game_detect`'s
///   grace window (`is_browser_like`) or focuses an embedded Chromium/WebView login inside a game
///   launcher (`focused_is_embedded_web`).
/// - Zero-IPC OS checks (Win32 `ES_PASSWORD`, macOS `IsSecureEventInputEnabled()`) always run
///   before this gate.
#[cfg(any(windows, target_os = "macos", test))]
pub(crate) fn should_skip_uia_for_game(
    game_active: bool,
    is_browser_like: bool,
    focused_is_embedded_web: bool,
) -> bool {
    game_active && !is_browser_like && !focused_is_embedded_web
}

#[cfg(windows)]
mod win_impl {
    use super::{looks_like_password_field_label, should_skip_uia_for_game};
    pub(super) use super::SlowPidBreaker;
    use std::time::{Duration, Instant};
    use windows::core::{IUnknown, Interface, VARIANT};
    use windows::Win32::Foundation::{HWND, POINT};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, IDispatch, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    };
    use windows::Win32::UI::Accessibility::{
        AccessibleObjectFromWindow, CUIAutomation, IAccessible, IUIAutomation,
        IUIAutomationCondition, IUIAutomationElement, IUIAutomationLegacyIAccessiblePattern,
        TreeScope_Descendants, UIA_CustomControlTypeId, UIA_DocumentControlTypeId,
        UIA_EditControlTypeId, UIA_GroupControlTypeId, UIA_HasKeyboardFocusPropertyId,
        UIA_IsPasswordPropertyId, UIA_LegacyIAccessiblePatternId, UIA_PaneControlTypeId,
        UIA_TextControlTypeId, UIA_WindowControlTypeId,
    };
    use windows_sys::Win32::Foundation::{CloseHandle, RECT};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumChildWindows, GetClassNameW, GetForegroundWindow, GetGUIThreadInfo, GetWindowRect,
        GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible, SendMessageTimeoutW,
        GUITHREADINFO, GWL_STYLE, OBJID_CLIENT, SMTO_ABORTIFHUNG, SMTO_BLOCK,
        STATE_SYSTEM_PROTECTED,
    };

    const ES_MULTILINE: isize = 0x0004;
    const ES_PASSWORD: isize = 0x0020;
    const EM_GETPASSWORDCHAR: u32 = 0x00D2;
    const MAX_PASSWORD_BOX_HEIGHT_PX: i32 = 200;
    const MAX_SEMANTIC_PASSWORD_BOX_HEIGHT_PX: i32 = 160;
    const STATE_SYSTEM_READONLY: u32 = 0x0000_0040;
    const ROLE_SYSTEM_CLIENT: i32 = 0x0A;
    const ROLE_SYSTEM_STATICTEXT: i32 = 0x29;
    const ROLE_SYSTEM_TEXT: i32 = 0x2A;
    const SEMANTIC_CACHE_TTL: Duration = Duration::from_millis(1200);
    const SEMANTIC_CACHE_TTL_ACTIVE_INPUT: Duration = Duration::from_millis(350);
    const EM_PROBE_TTL: Duration = Duration::from_millis(900);
    const EMBEDDED_FALLBACK_TTL_IDLE: Duration = Duration::from_millis(900);
    const EMBEDDED_FALLBACK_TTL_ACTIVE: Duration = Duration::from_millis(450);
    const IDLE_UIA_BACKOFF_TTL: Duration = Duration::from_millis(560);
    const NEGATIVE_EXE_CACHE_TTL: Duration = Duration::from_secs(2);
    const WOKEN_HWND_TTL: Duration = Duration::from_secs(3);
    const THS_LATCH_DEBOUNCE: Duration = Duration::from_millis(1800);
    const PRIVACY_DEBUG_MAX_BYTES: u64 = 256 * 1024;
    const MAX_WOKEN_HWNDS: usize = 64;
    const MAX_EXE_CACHE_PIDS: usize = 32;

    fn privacy_debug_enabled() -> bool {
        static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        *ENABLED.get_or_init(|| {
            std::env::args().any(|a| a == "--privacy-debug")
                || std::env::var_os("KUROCAT_PRIVACY_DEBUG").is_some()
        })
    }

    /// Optional low-overhead diagnostic logger enabled ONLY when `--privacy-debug` or
    /// `KUROCAT_PRIVACY_DEBUG` is passed (#80). Writes sanitized metadata (never keystrokes!)
    /// to `%APPDATA%\kuro-cat-pet\privacy.log`, auto-rotating at 256 KiB.
    fn write_privacy_debug_line(line: &str) {
        use std::io::Write;
        let path = crate::config::app_data_dir().join("privacy.log");
        let needs_truncate = std::fs::metadata(&path)
            .map(|m| m.len() >= PRIVACY_DEBUG_MAX_BYTES)
            .unwrap_or(false);
        let mut opts = std::fs::OpenOptions::new();
        opts.create(true).write(true);
        if needs_truncate {
            opts.truncate(true);
        } else {
            opts.append(true);
        }
        if let Ok(mut f) = opts.open(&path) {
            let _ = writeln!(f, "{line}");
        }
    }

    #[derive(Clone, Copy)]
    pub(super) struct ThsLoginLatch {
        pub(super) pid: u32,
        pub(super) last_seen_at: Instant,
    }

    /// Pure state machine for the 同花顺远航版 (`happ.exe` / `hexin.exe`) WPF + OSR CefSharp
    /// login-dialog latch (#80):
    /// - Binds to `(pid)` rather than a single transient `HWND` so GUID-rotating `HwndWrapper[`
    ///   login windows and same-PID WPF/Win32 popup dropdowns (empty title) keep protection steady;
    /// - Immediately unlocks when a non-login titled main trading window of the same PID appears;
    /// - Holds a bounded `1.8s` debounce across momentary focus flickers (e.g. accidentally touching
    ///   topmost KuroCat or toggling login tabs) so privacy guard never flashes open mid-password
    ///   and never stays stuck when switching away.
    pub(super) fn update_ths_login_latch(
        latch: &mut Option<ThsLoginLatch>,
        fg_pid: u32,
        fg_exe_name: &str,
        fg_cls_name: &str,
        fg_title: &str,
        has_web_child: bool,
        recent_input_3s: bool,
        now: Instant,
    ) -> bool {
        let is_ths_wpf =
            is_ths_osr_exe(fg_exe_name) && fg_cls_name.to_ascii_lowercase().starts_with("hwndwrapper[");
        let is_login_title = fg_title.contains("登录");

        if let Some(mut active) = *latch {
            if fg_pid == active.pid {
                if is_login_title || fg_title.trim().is_empty() {
                    active.last_seen_at = now;
                    *latch = Some(active);
                    return true;
                }
                // User finished logging in and the titled main trading window appeared -> unlock immediately.
                *latch = None;
                return false;
            }
            if now.duration_since(active.last_seen_at) < THS_LATCH_DEBOUNCE {
                return true;
            }
            *latch = None;
        }

        if is_ths_wpf && !has_web_child && is_login_title && recent_input_3s && fg_pid != 0 {
            *latch = Some(ThsLoginLatch {
                pid: fg_pid,
                last_seen_at: now,
            });
            return true;
        }
        false
    }

    /// Heavy CAD / BIM / EDA / 3D / DCC / game-engine binaries whose single-threaded MFC/WPF/DX
    /// UI loops suffer catastrophic stalls when external tools poll `IUIAutomation::GetFocusedElement()`
    /// (activating WPF `AutomationPeer` trees / `WM_GETOBJECT` storms on AutoCAD, ZWCAD, Revit, etc.).
    /// Native Win32 `ES_PASSWORD` dialogs inside these apps STILL trigger privacy guard at zero cost.
    const UIA_SKIP_EXES: &[&str] = &[
        // CAD / Architecture / BIM
        "acad.exe",
        "acadlt.exe",
        "accoreconsole.exe",
        "acwebbrowser.exe",
        "adcefwebbrowser.exe",
        "adsso.exe",
        "aclauncher.exe",
        "cutecad.exe",
        "cutocad.exe",
        "zwcad.exe",
        "zwcadm.exe",
        "zw3d.exe",
        "gcad.exe",
        "gstarcad.exe",
        "bricscad.exe",
        "draftsight.exe",
        "nanocad.exe",
        "caxa.exe",
        "caxacad.exe",
        "caxadraft.exe",
        "revit.exe",
        "navisworks.exe",
        "archicad.exe",
        "sketchup.exe",
        "layout.exe",
        "civil3d.exe",
        "tarch.exe",
        "pkpm.exe",
        "yjk.exe",
        "glodon.exe",
        "bimmake.exe",
        "tekla.exe",
        // MCAD / CAE / CAM / EDA
        "sldworks.exe",
        "inventor.exe",
        "ugraf.exe",
        "cnext.exe",
        "catstart.exe",
        "xtop.exe",
        "parametric.exe",
        "creoagent.exe",
        "solidedge.exe",
        "fusion360.exe",
        "rhino.exe",
        "ansys.exe",
        "abaqus.exe",
        "comsol.exe",
        "mastercam.exe",
        "altium.exe",
        "allegro.exe",
        "pads.exe",
        "kicad.exe",
        "pcbnew.exe",
        "eeschema.exe",
        "lceda.exe",
        // 3D / DCC / Painting / Video / Game Engines
        "3dsmax.exe",
        "maya.exe",
        "blender.exe",
        "cinema 4d.exe",
        "houdini.exe",
        "houdinifx.exe",
        "zbrush.exe",
        "substance painter.exe",
        "adobe substance 3d painter.exe",
        "marmoset.exe",
        "photoshop.exe",
        "illustrator.exe",
        "afterfx.exe",
        "premiere pro.exe",
        "adobe premiere pro.exe",
        "resolve.exe",
        "clipstudiopaint.exe",
        "sai.exe",
        "sai2.exe",
        "krita.exe",
        "cubismeditor.exe",
        "unrealeditor.exe",
        "ue4editor.exe",
        "unity.exe",
        "godot.exe",
    ];

    /// Unambiguous versioned CAD executable families (e.g. `zwcad2024.exe`, `gstarcad2025.exe`,
    /// `caxa2024.exe`, `bricscad24.exe`) that ship year/edition suffixes on their main binary name.
    const UIA_SKIP_EXE_PREFIXES: &[&str] = &[
        "zwcad",
        "zw3d",
        "gstarcad",
        "caxa",
        "bricscad",
        "draftsight",
        "nanocad",
        "cutecad",
        "cutocad",
    ];

    /// Short CAD prefixes that require a version/edition suffix (digits, `_`, `-`, `lt`, `m`) so
    /// unrelated binaries like `academy.exe`, `gcadapter.exe`, or `tarchive.exe` are never matched.
    const UIA_SKIP_VERSIONED_PREFIXES: &[&str] = &["acad", "gcad", "tarch"];

    fn is_cad_version_suffix(suffix: &str) -> bool {
        if suffix.is_empty() {
            return true;
        }
        let b = suffix.as_bytes()[0];
        if b.is_ascii_digit() || b == b'_' || b == b'-' || b == b' ' {
            return true;
        }
        if let Some(rest) = suffix.strip_prefix("lt") {
            return rest.is_empty()
                || matches!(rest.as_bytes()[0], b'0'..=b'9' | b'_' | b'-' | b' ');
        }
        suffix == "m"
    }

    /// Microsoft Office desktop executables (Word / Excel / PowerPoint). Word 2010 and other
    /// Office builds hang or freeze their status bar / document canvas when external processes
    /// send `WM_GETOBJECT` / UIA probes during typing (#118). Native Win32 `ES_PASSWORD` dialogs
    /// (e.g. document encryption password) are checked BEFORE UIA, and embedded Chromium/WebView2
    /// sign-in popups inside Office 365 are still inspected when focused.
    const OFFICE_UIA_SKIP_EXES: &[&str] = &["winword.exe", "excel.exe", "powerpnt.exe"];

    pub(super) fn is_browser_exe(exe_name: &str) -> bool {
        let lower = exe_name.trim().replace('/', "\\").to_ascii_lowercase();
        let name = lower.rsplit('\\').next().unwrap_or("");
        matches!(
            name,
            "chrome.exe"
                | "chrome_beta.exe"
                | "chrome_dev.exe"
                | "chrome_canary.exe"
                | "chromium.exe"
                | "ungoogled-chromium.exe"
                | "thorium.exe"
                | "supermium.exe"
                | "centbrowser.exe"
                | "msedge.exe"
                | "msedge_beta.exe"
                | "msedge_dev.exe"
                | "msedge_canary.exe"
                | "msedgewebview2.exe"
                | "edge.exe"
                | "firefox.exe"
                | "firefoxdeveloperedition.exe"
                | "nightly.exe"
                | "waterfox.exe"
                | "librewolf.exe"
                | "floorp.exe"
                | "zen.exe"
                | "mullvadbrowser.exe"
                | "torbrowser.exe"
                | "palemoon.exe"
                | "brave.exe"
                | "opera.exe"
                | "opera_gx.exe"
                | "vivaldi.exe"
                | "arc.exe"
                | "dia.exe"
                | "comet.exe"
                | "yandex.exe"
                | "browser.exe"
                | "360chrome.exe"
                | "360chromex.exe"
                | "360se.exe"
                | "qqbrowser.exe"
                | "sogouexplorer.exe"
                | "quark.exe"
                | "doubao.exe"
                | "liebao.exe"
                | "maxthon.exe"
                | "2345explorer.exe"
                | "ucbrowser.exe"
                | "theworld.exe"
                | "twinkstar.exe"
                | "huaweibrowser.exe"
                | "huawei_browser.exe"
        )
    }

    pub(super) fn is_browser_window_class(class_name: &str) -> bool {
        let lower = class_name.to_ascii_lowercase();
        lower.starts_with("chrome_widgetwin")
            || lower == "mozillawindowclass"
            || lower == "360se6_frame"
            || lower.starts_with("qqbrowser_widgetwin")
            || lower == "se_sogouexplorerframe"
            || lower == "chrome_renderwidgethosthwnd"
            || lower == "cefbrowserwindow"
            || lower == "internet explorer_server"
    }

    fn is_direct_web_render_class(class_name: &str) -> bool {
        let lower = class_name.to_ascii_lowercase();
        lower == "chrome_renderwidgethosthwnd" || lower == "internet explorer_server"
    }

    fn is_ths_osr_exe(exe_name: &str) -> bool {
        matches!(exe_name, "happ.exe" | "hexin.exe")
    }

    pub(super) fn is_office_exe(exe_path_or_name: &str) -> bool {
        let lower = exe_path_or_name.trim().replace('/', "\\").to_ascii_lowercase();
        let exe_name = lower.rsplit('\\').next().unwrap_or("");
        !exe_name.is_empty() && OFFICE_UIA_SKIP_EXES.contains(&exe_name)
    }

    pub(super) fn should_skip_uia_for_exe(exe_path_or_name: &str) -> bool {
        let lower = exe_path_or_name.trim().replace('/', "\\").to_ascii_lowercase();
        let exe_name = lower.rsplit('\\').next().unwrap_or("");
        if exe_name.is_empty() {
            return false;
        }
        if UIA_SKIP_EXES.contains(&exe_name) {
            return true;
        }
        let Some(stem) = exe_name.strip_suffix(".exe") else {
            return false;
        };
        if UIA_SKIP_EXE_PREFIXES
            .iter()
            .any(|prefix| stem.starts_with(prefix))
        {
            return true;
        }
        UIA_SKIP_VERSIONED_PREFIXES.iter().any(|prefix| {
            stem.strip_prefix(prefix)
                .is_some_and(is_cad_version_suffix)
        })
    }

    /// Document & CAD viewport HWND classes that NEVER contain web/custom password fields
    /// (e.g. Word 2010/Office `_WwG`/`_WwF`/`_WwB`/`_WwN`/`_WwC`/`OpusApp`/`NetUIHWND`,
    /// Excel `EXCEL7`/`XLMAIN`, PowerPoint `paneClassDC`/`PPTFrameClass`, AutoCAD/MFC
    /// viewports `Afx:*` / `AfxFrameOrView*` / `AcAp*`, Scintilla editors). Embedded login popups
    /// inside Office use separate `Edit` / `Chrome_RenderWidgetHostHWND` HWNDs and still work!
    pub(super) fn is_known_document_canvas_class(class_name: &str) -> bool {
        let lower = class_name.to_ascii_lowercase();
        lower == "_wwg"
            || lower == "_wwf"
            || lower == "_wwb"
            || lower == "_wwn"
            || lower == "_wwc"
            || lower == "opusapp"
            || lower == "netuihwnd"
            || lower == "msocommandbar"
            || lower == "excel7"
            || lower == "xlmain"
            || lower == "paneclassdc"
            || lower == "pptframeclass"
            || lower == "mdiclass"
            || lower == "scintilla"
            || lower == "acapdocwindow"
            || lower.starts_with("acap")
            || lower.starts_with("afx:")
            || lower.starts_with("afxframeorview")
            || lower.starts_with("afxmdiframe")
    }

    pub(super) fn is_plausible_password_rect(top: i32, bottom: i32) -> bool {
        let h = bottom.saturating_sub(top);
        // Real visible single-line password boxes are always between 8px and 140px tall.
        // Reject both empty/unimplemented (0px) MSAA/UIA proxies and tall document editors
        // (e.g. WPS Word / Word / Notepad canvases at 300-1000px).
        (8..=MAX_PASSWORD_BOX_HEIGHT_PX).contains(&h)
    }

    pub(super) fn is_classic_edit_class(class_name: &str) -> bool {
        let lower = class_name.to_ascii_lowercase();
        lower == "edit"
            || lower.starts_with("richedit")
            || lower == "tedit"
            || lower == "tmaskedit"
            || lower == "wedit"
            || (lower.starts_with("thunder") && lower.contains("textbox"))
    }

    pub(super) fn is_possible_custom_edit_class(class_name: &str) -> bool {
        if is_classic_edit_class(class_name) {
            return true;
        }
        let lower = class_name.to_ascii_lowercase();
        if lower.contains("treeview")
            || lower.contains("listview")
            || lower.contains("tabcontrol")
            || lower.contains("combobox")
            || lower.contains("scrollbar")
            || lower.contains("toolbar")
            || lower.contains("statusbar")
            || lower.contains("button")
        {
            return false;
        }
        lower.contains("edit")
            || lower.contains("pwd")
            || lower.contains("pass")
            || lower.contains("textbox")
            || lower.contains("textinput")
            || lower.contains("safeinput")
    }

    pub(super) fn is_chromium_or_embedded_web_class(class_name: &str) -> bool {
        let lower = class_name.to_ascii_lowercase();
        lower == "chrome_renderwidgethosthwnd"
            || lower.starts_with("chrome_widgetwin")
            || lower == "cefbrowserwindow"
            || lower == "internet explorer_server"
            || lower == "intermediate d3d window"
            || lower == "mozillawindowclass"
            || lower == "360se6_frame"
            || lower.starts_with("qqbrowser_widgetwin")
            || lower == "se_sogouexplorerframe"
    }

    /// Pure decision gate controlling when one-shot web accessibility wake (`WM_GETOBJECT`) and
    /// throttled MSAA `accFocus` descent are allowed to run:
    /// - If UIA `GetFocusedElement()` ALREADY resolved to a real leaf control (`Edit`, `Button`,
    ///   `Hyperlink`, `TabItem`, etc.), NEVER run fallback (zero extra IPC overhead).
    /// - If UIA only saw an outer container (`Window`, `Pane`, `Document`, `Group`) or failed,
    ///   allow one-shot wake + throttled MSAA fallback for web browsers (Chrome, Edge, Firefox,
    ///   360, QQ, Quark, Sogou, Doubao, Electron — even when `hwnd_focus == fg`!) and embedded
    ///   child webviews/custom edits (e.g. WPF `HwndHost` + CefSharp), while keeping native
    ///   non-browser apps (CAD, Office, Explorer, games) completely untouched.
    pub(super) fn should_run_web_or_embedded_fallback(
        is_browser_like: bool,
        fg_is_same_as_focus: bool,
        uia_resolved_leaf: bool,
        focus_cls: &str,
        fg_cls: &str,
    ) -> bool {
        if uia_resolved_leaf {
            return false;
        }
        if is_browser_like
            || is_chromium_or_embedded_web_class(focus_cls)
            || is_chromium_or_embedded_web_class(fg_cls)
        {
            return true;
        }
        !fg_is_same_as_focus && is_possible_custom_edit_class(focus_cls)
    }

    /// Finds the active web renderer child HWND (`Chrome_RenderWidgetHostHWND` /
    /// `Internet Explorer_Server`) under a browser top-level window using a fast, bounded,
    /// pure-kernel `EnumChildWindows` + `GetWindowRect` walk (zero cross-process messages).
    /// Prefers the visible renderer child containing `click_pt` (if known), falling back to the
    /// largest visible renderer child so browser sidebars (Copilot / Gemini / extensions) cannot
    /// hijack the main webpage HWND. Returns `(target_hwnd, found_web_render_child)`.
    fn find_web_render_target_hwnd(
        fg: windows_sys::Win32::Foundation::HWND,
        hwnd_focus: windows_sys::Win32::Foundation::HWND,
        focus_cls: &str,
        click_pt: Option<(i32, i32)>,
    ) -> (windows_sys::Win32::Foundation::HWND, bool) {
        if !hwnd_focus.is_null() && is_direct_web_render_class(focus_cls) {
            return (hwnd_focus, true);
        }
        struct ChildSearchState {
            seen: usize,
            click_pt: Option<(i32, i32)>,
            click_target: windows_sys::Win32::Foundation::HWND,
            largest_visible_target: windows_sys::Win32::Foundation::HWND,
            largest_visible_area: i64,
            fallback_target: windows_sys::Win32::Foundation::HWND,
        }
        unsafe extern "system" fn enum_child_cb(
            hwnd: windows_sys::Win32::Foundation::HWND,
            lparam: isize,
        ) -> i32 {
            let state = &mut *(lparam as *mut ChildSearchState);
            state.seen += 1;
            let mut buf = [0u16; 96];
            let len = GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
            if len > 0 {
                let cls = String::from_utf16_lossy(&buf[..len as usize]);
                if is_direct_web_render_class(&cls) {
                    if IsWindowVisible(hwnd) != 0 {
                        let mut rc = RECT {
                            left: 0,
                            top: 0,
                            right: 0,
                            bottom: 0,
                        };
                        let has_rect = GetWindowRect(hwnd, &mut rc) != 0;
                        if has_rect {
                            if let Some((cx, cy)) = state.click_pt {
                                if cx >= rc.left
                                    && cx <= rc.right
                                    && cy >= rc.top
                                    && cy <= rc.bottom
                                {
                                    state.click_target = hwnd;
                                    return 0;
                                }
                            }
                            let area = (rc.right.saturating_sub(rc.left) as i64).max(0)
                                * (rc.bottom.saturating_sub(rc.top) as i64).max(0);
                            if state.largest_visible_target.is_null()
                                || area > state.largest_visible_area
                            {
                                state.largest_visible_target = hwnd;
                                state.largest_visible_area = area;
                            }
                        } else if state.largest_visible_target.is_null() {
                            state.largest_visible_target = hwnd;
                        }
                    } else if state.fallback_target.is_null() {
                        state.fallback_target = hwnd;
                    }
                }
            }
            if state.seen >= 32 {
                0
            } else {
                1
            }
        }
        if !fg.is_null() {
            let mut state = ChildSearchState {
                seen: 0,
                click_pt,
                click_target: std::ptr::null_mut(),
                largest_visible_target: std::ptr::null_mut(),
                largest_visible_area: -1,
                fallback_target: std::ptr::null_mut(),
            };
            unsafe {
                let _ = EnumChildWindows(
                    fg,
                    Some(enum_child_cb),
                    &mut state as *mut ChildSearchState as isize,
                );
            }
            if !state.click_target.is_null() {
                return (state.click_target, true);
            }
            if !state.largest_visible_target.is_null() {
                return (state.largest_visible_target, true);
            }
            if !state.fallback_target.is_null() {
                return (state.fallback_target, true);
            }
        }
        let fallback = if !hwnd_focus.is_null() { hwnd_focus } else { fg };
        (fallback, false)
    }

    fn get_window_title_truncated(hwnd: windows_sys::Win32::Foundation::HWND) -> String {
        if hwnd.is_null() {
            return String::new();
        }
        let mut buf = [0u16; 128];
        let len = unsafe { GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
        if len > 0 {
            String::from_utf16_lossy(&buf[..len as usize])
        } else {
            String::new()
        }
    }

    struct Win32FocusSnapshot {
        fg: windows_sys::Win32::Foundation::HWND,
        fg_pid: u32,
        fg_cls_name: String,
        hwnd_focus: windows_sys::Win32::Foundation::HWND,
        focus_pid: u32,
        cls_name: String,
        is_classic_password: bool,
        is_multiline_classic_edit: bool,
        needs_em_probe: bool,
    }

    fn inspect_win32_focus() -> Option<Win32FocusSnapshot> {
        unsafe {
            let fg = GetForegroundWindow();
            if fg.is_null() {
                return None;
            }
            let mut fg_pid: u32 = 0;
            let tid = GetWindowThreadProcessId(fg, &mut fg_pid);
            if tid == 0 {
                return None;
            }
            let mut fg_cls_buf = [0u16; 128];
            let fg_cls_len = GetClassNameW(fg, fg_cls_buf.as_mut_ptr(), fg_cls_buf.len() as i32);
            let fg_cls_name = if fg_cls_len > 0 {
                String::from_utf16_lossy(&fg_cls_buf[..fg_cls_len as usize])
            } else {
                String::new()
            };

            let mut info: GUITHREADINFO = std::mem::zeroed();
            info.cbSize = std::mem::size_of::<GUITHREADINFO>() as u32;
            if GetGUIThreadInfo(tid, &mut info) == 0 {
                return Some(Win32FocusSnapshot {
                    fg,
                    fg_pid,
                    fg_cls_name,
                    hwnd_focus: std::ptr::null_mut(),
                    focus_pid: 0,
                    cls_name: String::new(),
                    is_classic_password: false,
                    is_multiline_classic_edit: false,
                    needs_em_probe: false,
                });
            }
            let hwnd_focus = info.hwndFocus;
            if hwnd_focus.is_null() {
                return Some(Win32FocusSnapshot {
                    fg,
                    fg_pid,
                    fg_cls_name,
                    hwnd_focus,
                    focus_pid: 0,
                    cls_name: String::new(),
                    is_classic_password: false,
                    is_multiline_classic_edit: false,
                    needs_em_probe: false,
                });
            }

            let mut focus_pid: u32 = 0;
            let _ = GetWindowThreadProcessId(hwnd_focus, &mut focus_pid);

            let mut cls_buf = [0u16; 128];
            let cls_len = GetClassNameW(hwnd_focus, cls_buf.as_mut_ptr(), cls_buf.len() as i32);
            let cls_name = if cls_len > 0 {
                String::from_utf16_lossy(&cls_buf[..cls_len as usize])
            } else {
                String::new()
            };

            let style = crate::win_get_window_long_ptr_w(hwnd_focus, GWL_STYLE);
            let is_multiline = (style & ES_MULTILINE) != 0;
            let is_classic = is_classic_edit_class(&cls_name);

            // ES_PASSWORD (0x0020) is ONLY valid on Edit / RichEdit window classes!
            // On other Win32 controls (e.g. SysTreeView32 TVS_SHOWSELALWAYS, SysTabControl32
            // TCS_FORCELABELLEFT, Explorer/WPS widgets), bit 0x0020 has an unrelated meaning
            // and would falsely lock KuroCat in closed-eyes password mode.
            let is_classic_password = is_classic && (style & ES_PASSWORD) != 0 && !is_multiline;
            let is_multiline_classic_edit = is_classic && is_multiline;

            let needs_em_probe =
                !is_classic_password && !is_multiline && is_possible_custom_edit_class(&cls_name);

            Some(Win32FocusSnapshot {
                fg,
                fg_pid,
                fg_cls_name,
                hwnd_focus,
                focus_pid,
                cls_name,
                is_classic_password,
                is_multiline_classic_edit,
                needs_em_probe,
            })
        }
    }

    #[derive(Clone, Copy, PartialEq, Eq)]
    struct SemanticCacheKey {
        hwnd_focus: isize,
        ctrl_type: i32,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    /// RAII COM teardown guard placed as the LAST field of `UiaDetector` so `uia` and
    /// `pwd_focus_cond` always call `IUnknown::Release()` BEFORE `CoUninitialize()` runs.
    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe {
                    CoUninitialize();
                }
            }
        }
    }

    pub struct UiaDetector {
        uia: IUIAutomation,
        pwd_focus_cond: Option<IUIAutomationCondition>,
        woken_hwnds: Vec<(isize, Instant)>,
        /// `(pid, exe_name, negative_cached_at)`: positive matches (`None`) stay cached for the
        /// process lifetime; transient `OpenProcess` failures (`Some(Instant)`) expire after 2s so
        /// AV/EDR denials never permanently blind CAD UIA skip checks.
        exe_cache: Vec<(u32, String, Option<Instant>)>,
        slow_breaker: SlowPidBreaker,
        last_idle_uia: Option<((isize, isize), Instant, bool)>,
        last_em_probe: Option<(isize, Instant, bool)>,
        last_semantic: Option<(SemanticCacheKey, Instant, bool)>,
        last_embedded_fallback: Option<((isize, isize, Option<(i32, i32)>), Instant, bool)>,
        ths_login_latch: Option<ThsLoginLatch>,
        last_fg_hwnd: isize,
        just_woke_renderer: bool,
        last_debug_log: Option<(Instant, bool, isize, bool)>,
        _com_guard: ComGuard,
    }

    impl UiaDetector {
        pub fn new() -> Option<Self> {
            unsafe {
                let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
                let com_guard = ComGuard(hr.is_ok());
                let uia: IUIAutomation =
                    CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
                let pwd_focus_cond = uia
                    .CreatePropertyCondition(UIA_IsPasswordPropertyId, &VARIANT::from(true))
                    .and_then(|c_pwd| {
                        uia.CreatePropertyCondition(
                            UIA_HasKeyboardFocusPropertyId,
                            &VARIANT::from(true),
                        )
                        .and_then(|c_foc| uia.CreateAndCondition(&c_pwd, &c_foc))
                    })
                    .ok();
                Some(Self {
                    uia,
                    pwd_focus_cond,
                    woken_hwnds: Vec::with_capacity(MAX_WOKEN_HWNDS),
                    exe_cache: Vec::with_capacity(MAX_EXE_CACHE_PIDS),
                    slow_breaker: SlowPidBreaker::new(),
                    last_idle_uia: None,
                    last_em_probe: None,
                    last_semantic: None,
                    last_embedded_fallback: None,
                    ths_login_latch: None,
                    last_fg_hwnd: 0,
                    just_woke_renderer: false,
                    last_debug_log: None,
                    _com_guard: com_guard,
                })
            }
        }

        fn resolve_exe_name_cached(&mut self, pid: u32) -> String {
            if pid == 0 {
                return String::new();
            }
            if let Some(pos) = self.exe_cache.iter().position(|(p, _, _)| *p == pid) {
                let (_, ref name, neg_at) = self.exe_cache[pos];
                if !name.is_empty() {
                    return name.clone();
                }
                if let Some(at) = neg_at {
                    if at.elapsed() < NEGATIVE_EXE_CACHE_TTL {
                        return String::new();
                    }
                }
                self.exe_cache.remove(pos);
            }
            let name = unsafe {
                let hproc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                if hproc.is_null() {
                    String::new()
                } else {
                    let mut buf = [0u16; 320];
                    let mut len = buf.len() as u32;
                    let ok = QueryFullProcessImageNameW(hproc, 0, buf.as_mut_ptr(), &mut len);
                    let _ = CloseHandle(hproc);
                    if ok != 0 && len > 0 {
                        let full = String::from_utf16_lossy(&buf[..len as usize]);
                        full.rsplit('\\')
                            .next()
                            .unwrap_or("")
                            .to_ascii_lowercase()
                    } else {
                        String::new()
                    }
                }
            };
            if self.exe_cache.len() >= MAX_EXE_CACHE_PIDS {
                self.exe_cache.remove(0);
            }
            let neg_at = if name.is_empty() {
                Some(Instant::now())
            } else {
                None
            };
            self.exe_cache.push((pid, name.clone(), neg_at));
            name
        }

        fn probe_em_password_char_cached(
            &mut self,
            hwnd_focus: windows_sys::Win32::Foundation::HWND,
        ) -> bool {
            let key = hwnd_focus as isize;
            if let Some((prev_key, at, cached)) = self.last_em_probe {
                if prev_key == key && at.elapsed() < EM_PROBE_TTL {
                    return cached;
                }
            }
            let mut mask_char: usize = 0;
            let ok = unsafe {
                SendMessageTimeoutW(
                    hwnd_focus,
                    EM_GETPASSWORDCHAR,
                    0,
                    0,
                    SMTO_ABORTIFHUNG | SMTO_BLOCK,
                    30,
                    &mut mask_char,
                )
            };
            let is_pwd = ok != 0 && (0x21..=0xFFFF).contains(&mask_char);
            self.last_em_probe = Some((key, Instant::now(), is_pwd));
            is_pwd
        }

        fn maybe_wake_accessibility_once(
            &mut self,
            target_hwnd: windows_sys::Win32::Foundation::HWND,
        ) -> bool {
            if target_hwnd.is_null() {
                return false;
            }
            let key = target_hwnd as isize;
            let now = Instant::now();
            if let Some(pos) = self.woken_hwnds.iter().position(|(k, _)| *k == key) {
                if now.duration_since(self.woken_hwnds[pos].1) < WOKEN_HWND_TTL {
                    return false;
                }
                self.woken_hwnds.remove(pos);
            }
            // One-shot lazy Blink/Gecko/CEF/Trident accessibility activation via official COM RAII
            // calls (zero leaked `LresultFromObject` stubs, at most once per renderer HWND per 30s):
            // 1. `AccessibleObjectFromWindow(OBJID_CLIENT)` + `get_accChildCount()` triggers
            //    Chromium `LegacyRenderWidgetHostHWND` (`kWebContents`), legacy Chromium <126
            //    (360 / QQ / Quark / CefSharp / Electron), Gecko, and Trident immediately.
            // 2. `ElementFromHandle` + `CurrentName()` also primes native UIA providers (Chrome/Edge
            //    126+ / WebView2).
            let woke = unsafe {
                let mut ok = false;
                let mut raw_ptr: *mut core::ffi::c_void = std::ptr::null_mut();
                if AccessibleObjectFromWindow(
                    HWND(target_hwnd),
                    OBJID_CLIENT as u32,
                    &IAccessible::IID,
                    &mut raw_ptr,
                )
                .is_ok()
                    && !raw_ptr.is_null()
                {
                    let acc = IAccessible::from_raw(raw_ptr);
                    let _ = acc.accChildCount();
                    ok = true;
                }
                if let Ok(el) = self.uia.ElementFromHandle(HWND(target_hwnd)) {
                    let _ = el.CurrentName();
                    ok = true;
                }
                ok
            };
            if woke {
                if self.woken_hwnds.len() >= MAX_WOKEN_HWNDS {
                    self.woken_hwnds.remove(0);
                }
                self.woken_hwnds.push((key, now));
                self.just_woke_renderer = true;
            }
            woke
        }

        /// Returns `(is_password, resolved_leaf)`.
        /// `resolved_leaf` is `false` when UIA only returned an outer container (`Window`, `Pane`,
        /// `Group`, `Document`) so callers know the web DOM accessibility tree may still be asleep.
        pub(super) unsafe fn inspect_uia_element(
            &mut self,
            el: &IUIAutomationElement,
            hwnd_focus: windows_sys::Win32::Foundation::HWND,
        ) -> (bool, bool) {
            let Ok(ctrl_type) = el.CurrentControlType() else {
                return (false, false);
            };
            let is_outer_container = ctrl_type == UIA_WindowControlTypeId
                || ctrl_type == UIA_PaneControlTypeId
                || ctrl_type == UIA_GroupControlTypeId
                || ctrl_type == UIA_DocumentControlTypeId;
            let resolved_leaf = !is_outer_container;

            // Guard against buggy third-party UIA/MSAA providers (e.g. WPS Office on Windows 7)
            // that falsely report IsPassword=TRUE on Document/Pane editor surfaces: only allow
            // Edit / Custom / Text leaf inputs with plausible single-line height (8..=200px).
            let is_edit = ctrl_type == UIA_EditControlTypeId;
            if !is_edit
                && ctrl_type != UIA_CustomControlTypeId
                && ctrl_type != UIA_TextControlTypeId
            {
                return (false, resolved_leaf);
            }

            let Ok(rc) = el.CurrentBoundingRectangle() else {
                return (false, resolved_leaf);
            };
            if !is_plausible_password_rect(rc.top, rc.bottom) {
                return (false, resolved_leaf);
            }

            // Fast native IsPassword check always runs live (handles show/hide eye toggles immediately).
            if el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(false) {
                return (true, resolved_leaf);
            }

            // Cache the heavier LegacyIAccessible + semantic COM probes while typing in the exact
            // same control rectangle, using a shorter negative TTL during active clicks/keystrokes
            // so 2-step web logins that reuse the same input box (Email -> Password) switch quickly.
            let cache_key = SemanticCacheKey {
                hwnd_focus: hwnd_focus as isize,
                ctrl_type: ctrl_type.0,
                left: rc.left,
                top: rc.top,
                right: rc.right,
                bottom: rc.bottom,
            };
            if let Some((prev_key, at, cached_pwd)) = self.last_semantic {
                let ttl = if !cached_pwd && crate::input_hook::has_recent_key_or_click(260) {
                    SEMANTIC_CACHE_TTL_ACTIVE_INPUT
                } else {
                    SEMANTIC_CACHE_TTL
                };
                if prev_key == cache_key && at.elapsed() < ttl {
                    return (cached_pwd, resolved_leaf);
                }
            }

            let legacy = el
                .GetCurrentPatternAs::<IUIAutomationLegacyIAccessiblePattern>(
                    UIA_LegacyIAccessiblePatternId,
                )
                .ok();
            let legacy_state = legacy
                .as_ref()
                .and_then(|pat| pat.CurrentState().ok())
                .unwrap_or(0);
            if (legacy_state & STATE_SYSTEM_PROTECTED) != 0 {
                self.last_semantic = Some((cache_key, Instant::now(), true));
                return (true, resolved_leaf);
            }

            // Semantic fallback ONLY for editable single-line Edit controls (<=160px tall, not
            // read-only) whose own accessible Name / AutomationId / HelpText / LabeledBy explicitly
            // marks them as a password input (covers JS-masked `<input type="text">` web/financial boxes).
            let height = rc.bottom.saturating_sub(rc.top);
            let mut semantic_match = false;
            if is_edit
                && height <= MAX_SEMANTIC_PASSWORD_BOX_HEIGHT_PX
                && (legacy_state & STATE_SYSTEM_READONLY) == 0
            {
                let mut candidates: Vec<String> = Vec::with_capacity(6);
                if let Ok(s) = el.CurrentName() {
                    candidates.push(s.to_string());
                }
                if let Ok(s) = el.CurrentAutomationId() {
                    candidates.push(s.to_string());
                }
                if let Ok(s) = el.CurrentHelpText() {
                    candidates.push(s.to_string());
                }
                if let Ok(label_el) = el.CurrentLabeledBy() {
                    if let Ok(s) = label_el.CurrentName() {
                        candidates.push(s.to_string());
                    }
                }
                if let Some(pat) = legacy.as_ref() {
                    if let Ok(s) = pat.CurrentName() {
                        candidates.push(s.to_string());
                    }
                    if let Ok(s) = pat.CurrentDescription() {
                        candidates.push(s.to_string());
                    }
                }
                semantic_match = candidates
                    .iter()
                    .any(|label| looks_like_password_field_label(label));
            }

            self.last_semantic = Some((cache_key, Instant::now(), semantic_match));
            (semantic_match, resolved_leaf)
        }

        /// Rescues Chromium cross-origin iframe (OOPIF) focus disconnects (e.g. QQ OAuth
        /// `ptlogin2.qq.com` clicked while the parent tab is still loading) where global
        /// `GetFocusedElement()` / MSAA `accFocus()` stay stuck on the parent `Document` or stale
        /// link even though the OOPIF `<input type="password">` already reports `HasKeyboardFocus`.
        unsafe fn uia_focused_password_descendant_in_hwnd(
            &mut self,
            target_hwnd: windows_sys::Win32::Foundation::HWND,
        ) -> bool {
            let Some(ref cond) = self.pwd_focus_cond else {
                return false;
            };
            let Ok(root) = self.uia.ElementFromHandle(HWND(target_hwnd)) else {
                return false;
            };
            let Ok(el) = root.FindFirst(TreeScope_Descendants, cond) else {
                return false;
            };
            self.inspect_uia_element(&el, target_hwnd).0
        }

        /// Strict hit-test rescue for Chromium cross-origin OOPIF password inputs clicked before
        /// the iframe finished loading (where Chromium never retroactively updates `GetFocusedElement`
        /// or `HasKeyboardFocus` until blur+refocus, #163). Only checks native `IsPassword` /
        /// `STATE_SYSTEM_PROTECTED` on a single-line `Edit` control owned by `fg_pid` whose
        /// bounding rect still contains the user's exact last un-invalidated left-click point.
        pub(super) unsafe fn uia_point_is_password_in_window(
            &self,
            fg: windows_sys::Win32::Foundation::HWND,
            fg_pid: u32,
            cx: i32,
            cy: i32,
        ) -> bool {
            if fg.is_null() || fg_pid == 0 {
                return false;
            }
            let mut win_rc = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            if GetWindowRect(fg, &mut win_rc) == 0 {
                return false;
            }
            if cx < win_rc.left || cx > win_rc.right || cy < win_rc.top || cy > win_rc.bottom {
                return false;
            }
            let Ok(el) = self.uia.ElementFromPoint(POINT { x: cx, y: cy }) else {
                return false;
            };
            if el.CurrentProcessId().ok() != Some(fg_pid as i32) {
                return false;
            }
            if el.CurrentControlType().ok() != Some(UIA_EditControlTypeId) {
                return false;
            }
            let Ok(rc) = el.CurrentBoundingRectangle() else {
                return false;
            };
            if !is_plausible_password_rect(rc.top, rc.bottom) {
                return false;
            }
            if cx < rc.left || cx > rc.right || cy < rc.top || cy > rc.bottom {
                return false;
            }
            if el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(false) {
                return true;
            }
            el.GetCurrentPatternAs::<IUIAutomationLegacyIAccessiblePattern>(
                UIA_LegacyIAccessiblePatternId,
            )
            .ok()
            .and_then(|pat| pat.CurrentState().ok())
            .map(|state| (state & STATE_SYSTEM_PROTECTED) != 0)
            .unwrap_or(false)
        }

        fn focused_is_password(
            &mut self,
            focus: Option<&Win32FocusSnapshot>,
            is_browser_like: bool,
            fg_exe_name: &str,
        ) -> bool {
            unsafe {
                let hwnd_focus = focus.map(|s| s.hwnd_focus).unwrap_or(std::ptr::null_mut());
                let mut uia_resolved_leaf = false;
                let mut uia_resolved_edit = false;

                // Eliminate TOCTOU focus-switch race: if foreground switched (e.g. user clicked
                // into AutoCAD) between inspect_win32_focus() and here, bail immediately so UIA
                // never touches a newly focused skipped process.
                if let Some(snap) = focus {
                    if GetForegroundWindow() != snap.fg {
                        return false;
                    }
                }

                if let Ok(el) = self.uia.GetFocusedElement() {
                    let is_edit = el.CurrentControlType().ok() == Some(UIA_EditControlTypeId);
                    let (is_pwd, resolved_leaf) = self.inspect_uia_element(&el, hwnd_focus);
                    if is_pwd {
                        return true;
                    }
                    uia_resolved_leaf = resolved_leaf;
                    uia_resolved_edit = is_edit && resolved_leaf;
                }

                let Some(snap) = focus else {
                    return false;
                };
                let focus_hwnd = if !snap.hwnd_focus.is_null() {
                    snap.hwnd_focus
                } else {
                    snap.fg
                };
                if focus_hwnd.is_null() {
                    return false;
                }

                let last_click_pt = if is_browser_like {
                    crate::input_hook::last_windows_left_click_pos(12_000, 30_000)
                        .map(|(x, y, _)| (x, y))
                } else {
                    None
                };

                let fg_is_same = focus_hwnd == snap.fg;
                let run_standard_fallback = should_run_web_or_embedded_fallback(
                    is_browser_like,
                    fg_is_same,
                    uia_resolved_leaf,
                    &snap.cls_name,
                    &snap.fg_cls_name,
                );
                // When focused inside a browser and global `GetFocusedElement()` did NOT resolve a
                // confirmed non-password `Edit` (e.g. stuck on outer Document/Pane OR stale link
                // like QQ's "密码登录" after early-clicking a loading cross-origin iframe), allow
                // targeted OOPIF password rescue without adding any overhead to normal text inputs.
                let run_browser_oopif_rescue = is_browser_like && !uia_resolved_edit;

                if !run_standard_fallback && !run_browser_oopif_rescue {
                    // Special OSR CefSharp fallback strictly for 同花顺远航版 (`happ.exe` / `hexin.exe`)
                    // WPF login dialogs that expose zero child HWNDs and empty UIA/MSAA trees (#80).
                    if is_ths_osr_exe(fg_exe_name)
                        && snap.fg_cls_name.to_ascii_lowercase().starts_with("hwndwrapper[")
                    {
                        let (_, has_web_child) = find_web_render_target_hwnd(
                            snap.fg,
                            focus_hwnd,
                            &snap.cls_name,
                            None,
                        );
                        let title = get_window_title_truncated(snap.fg);
                        return update_ths_login_latch(
                            &mut self.ths_login_latch,
                            snap.fg_pid,
                            fg_exe_name,
                            &snap.fg_cls_name,
                            &title,
                            has_web_child,
                            crate::input_hook::has_recent_key_or_click(3000),
                            Instant::now(),
                        );
                    }
                    return false;
                }

                if GetForegroundWindow() != snap.fg {
                    return false;
                }

                // Resolve the active web renderer child HWND (`Chrome_RenderWidgetHostHWND` /
                // `Internet Explorer_Server`) when focus sits on the browser outer frame
                // (`Chrome_WidgetWin_1`, `360se6_Frame`, `QQBrowser_WidgetWin_1`, etc.).
                let (target_hwnd, _has_web_child) = find_web_render_target_hwnd(
                    snap.fg,
                    focus_hwnd,
                    &snap.cls_name,
                    last_click_pt,
                );

                // One-shot wake (retried at most every 3s while still stuck on an outer container
                // so newly mounted cross-origin iframes like QQ `ptlogin_iframe` are woken too)
                // + immediate UIA re-check.
                if run_standard_fallback && self.maybe_wake_accessibility_once(target_hwnd) {
                    if GetForegroundWindow() != snap.fg {
                        return false;
                    }
                    if let Ok(el) = self.uia.GetFocusedElement() {
                        let is_edit = el.CurrentControlType().ok() == Some(UIA_EditControlTypeId);
                        let (is_pwd, resolved_leaf) = self.inspect_uia_element(&el, target_hwnd);
                        if is_pwd {
                            return true;
                        }
                        if is_edit && resolved_leaf {
                            return false;
                        }
                    }
                }

                if GetForegroundWindow() != snap.fg {
                    return false;
                }

                // Throttled fallback block (MSAA `accFocus` descent + browser OOPIF `HasKeyboardFocus`
                // descendant check + strict `ElementFromPoint` rescue for early-clicked loading iframes).
                // Keying by `last_click_pt` guarantees clicking onto or off a password input bypasses
                // any stale cache on the very next tick!
                let cache_key = (snap.fg as isize, target_hwnd as isize, last_click_pt);
                let recent_interaction = crate::input_hook::has_recent_key_or_click(260);
                if let Some((prev_key, at, cached)) = self.last_embedded_fallback {
                    let ttl = if cached {
                        EMBEDDED_FALLBACK_TTL_ACTIVE
                    } else if recent_interaction {
                        Duration::from_millis(120)
                    } else {
                        EMBEDDED_FALLBACK_TTL_IDLE
                    };
                    if prev_key == cache_key && at.elapsed() < ttl {
                        return cached;
                    }
                }

                let mut is_pwd = if run_standard_fallback {
                    msaa_hwnd_focused_is_password(target_hwnd)
                } else {
                    false
                };

                if !is_pwd && run_browser_oopif_rescue {
                    if GetForegroundWindow() != snap.fg {
                        return false;
                    }
                    is_pwd = self.uia_focused_password_descendant_in_hwnd(target_hwnd);
                    if !is_pwd {
                        if let Some((cx, cy)) = last_click_pt {
                            if GetForegroundWindow() == snap.fg {
                                is_pwd = self.uia_point_is_password_in_window(
                                    snap.fg,
                                    snap.fg_pid,
                                    cx,
                                    cy,
                                );
                            }
                        }
                    }
                }

                self.last_embedded_fallback = Some((cache_key, Instant::now(), is_pwd));
                is_pwd
            }
        }
    }

    /// Direct MSAA (`IAccessible`) fallback for older CefSharp/CEF (pre-Chromium 126 UIA) and
    /// WPF-hosted embedded web login views where UIA focus does not cross the HwndHost boundary.
    fn msaa_hwnd_focused_is_password(hwnd_focus: windows_sys::Win32::Foundation::HWND) -> bool {
        if hwnd_focus.is_null() {
            return false;
        }
        unsafe {
            let mut raw_ptr: *mut core::ffi::c_void = std::ptr::null_mut();
            if AccessibleObjectFromWindow(
                HWND(hwnd_focus),
                OBJID_CLIENT as u32,
                &IAccessible::IID,
                &mut raw_ptr,
            )
            .is_err()
                || raw_ptr.is_null()
            {
                return false;
            }
            let mut cur: IAccessible = IAccessible::from_raw(raw_ptr);
            let mut child_id: i32 = 0; // CHILDID_SELF

            // Descend through nested IAccessible focus objects (e.g. RootWebArea -> Document ->
            // Main -> Form -> Group -> Input — modern web DOMs often nest 8–14 levels deep).
            // Per the Microsoft MSAA specification, `get_accFocus` returns `VT_DISPATCH`
            // (`IDispatch`) when the focused descendant exposes its own `IAccessible` interface
            // (Chrome, Edge, Firefox, CefSharp, Trident), `VT_UNKNOWN` in rare providers, or
            // `VT_I4` (`child_id`, which may itself resolve to an `IDispatch` via `get_accChild`).
            for _ in 0..16 {
                let Ok(focus_var) = cur.accFocus() else {
                    break;
                };
                if let Ok(disp) = IDispatch::try_from(&focus_var) {
                    if let Ok(next_acc) = disp.cast::<IAccessible>() {
                        if next_acc.as_raw() == cur.as_raw() {
                            child_id = 0;
                            break;
                        }
                        cur = next_acc;
                        child_id = 0;
                        continue;
                    }
                    break;
                }
                if let Ok(unk) = IUnknown::try_from(&focus_var) {
                    if let Ok(next_acc) = unk.cast::<IAccessible>() {
                        if next_acc.as_raw() == cur.as_raw() {
                            child_id = 0;
                            break;
                        }
                        cur = next_acc;
                        child_id = 0;
                        continue;
                    }
                    break;
                }
                if let Ok(id) = i32::try_from(&focus_var) {
                    if id == 0 {
                        child_id = 0;
                        break;
                    }
                    if let Ok(child_disp) = cur.get_accChild(&focus_var) {
                        if let Ok(next_acc) = child_disp.cast::<IAccessible>() {
                            if next_acc.as_raw() != cur.as_raw() {
                                cur = next_acc;
                                child_id = 0;
                                continue;
                            }
                        }
                    }
                    child_id = id;
                }
                break;
            }

            let child_var = VARIANT::from(child_id);
            let role = cur
                .get_accRole(&child_var)
                .ok()
                .and_then(|v| i32::try_from(&v).ok())
                .unwrap_or(0);
            if !matches!(role, ROLE_SYSTEM_TEXT | ROLE_SYSTEM_CLIENT | ROLE_SYSTEM_STATICTEXT) {
                return false;
            }

            let (mut x, mut y, mut w, mut h) = (0i32, 0i32, 0i32, 0i32);
            if cur
                .accLocation(&mut x, &mut y, &mut w, &mut h, &child_var)
                .is_err()
            {
                return false;
            }
            if !is_plausible_password_rect(y, y.saturating_add(h)) {
                return false;
            }

            let state = cur
                .get_accState(&child_var)
                .ok()
                .and_then(|v| i32::try_from(&v).ok())
                .unwrap_or(0) as u32;
            if (state & STATE_SYSTEM_PROTECTED) != 0 {
                return true;
            }

            if role == ROLE_SYSTEM_TEXT
                && h <= MAX_SEMANTIC_PASSWORD_BOX_HEIGHT_PX
                && (state & STATE_SYSTEM_READONLY) == 0
            {
                if let Ok(name) = cur.get_accName(&child_var) {
                    if looks_like_password_field_label(&name.to_string()) {
                        return true;
                    }
                }
                if let Ok(desc) = cur.get_accDescription(&child_var) {
                    if looks_like_password_field_label(&desc.to_string()) {
                        return true;
                    }
                }
                if let Ok(help) = cur.get_accHelp(&child_var) {
                    if looks_like_password_field_label(&help.to_string()) {
                        return true;
                    }
                }
            }

            false
        }
    }

    /// Tracks foreground HWND transitions and reports whether the cached Windows left-click
    /// coordinate should be cleared. Always clears when KuroCat itself owns foreground/focus or
    /// whenever the foreground HWND changes, so clicking KuroCat never leaves a stale coordinate
    /// behind for the Chromium OOPIF `ElementFromPoint` fallback (#163).
    pub(super) fn sync_fg_hwnd_for_click_cache(
        last_fg_hwnd: &mut isize,
        fg_hwnd_key: isize,
        is_own_process: bool,
    ) -> bool {
        let changed = *last_fg_hwnd != fg_hwnd_key;
        if changed {
            *last_fg_hwnd = fg_hwnd_key;
        }
        is_own_process || changed
    }

    pub fn is_focused_password_field(mut uia: Option<&mut UiaDetector>) -> bool {
        if crate::input_hook::is_windows_display_sleeping() {
            return false;
        }
        let snap = inspect_win32_focus();
        let own_pid = std::process::id();
        let now = Instant::now();
        if let Some(ref s) = snap {
            // Fast, zero-IPC Win32 ES_PASSWORD bit check ALWAYS runs first — covers native
            // password dialogs even inside CAD / Office / circuit-broken processes!
            if s.is_classic_password {
                return true;
            }
            // If the 同花顺 OSR login latch is already active and the user momentarily clicks
            // topmost KuroCat itself, hold the latch across the 1.8s debounce window (#80).
            if (s.fg_pid == own_pid || s.focus_pid == own_pid)
                && uia.as_deref().and_then(|d| d.ths_login_latch).is_some()
            {
                if let Some(det) = uia.as_deref_mut() {
                    let held = update_ths_login_latch(
                        &mut det.ths_login_latch,
                        s.fg_pid,
                        "",
                        &s.fg_cls_name,
                        "",
                        false,
                        false,
                        now,
                    );
                    if held {
                        return true;
                    }
                }
            }
            if s.fg_pid == own_pid || s.focus_pid == own_pid {
                if let Some(det) = uia.as_deref_mut() {
                    if sync_fg_hwnd_for_click_cache(&mut det.last_fg_hwnd, s.fg as isize, true) {
                        crate::input_hook::clear_windows_left_click_pos();
                    }
                } else {
                    crate::input_hook::clear_windows_left_click_pos();
                }
                return false;
            }
            let focused_is_embedded_web = is_chromium_or_embedded_web_class(&s.cls_name);
            if s.is_multiline_classic_edit
                || is_known_document_canvas_class(&s.cls_name)
                || (!focused_is_embedded_web && is_known_document_canvas_class(&s.fg_cls_name))
            {
                return false;
            }
        }

        let Some(det) = uia.as_deref_mut() else {
            return false;
        };

        let fg_hwnd_key = snap.as_ref().map(|s| s.fg as isize).unwrap_or(0);
        if sync_fg_hwnd_for_click_cache(&mut det.last_fg_hwnd, fg_hwnd_key, false) {
            crate::input_hook::clear_windows_left_click_pos();
        }
        let fg_pid = snap.as_ref().map(|s| s.fg_pid).unwrap_or(0);
        let focus_pid = snap.as_ref().map(|s| s.focus_pid).unwrap_or(0);
        let focused_is_embedded_web = snap
            .as_ref()
            .is_some_and(|s| is_chromium_or_embedded_web_class(&s.cls_name));
        let fg_is_browser_cls = snap
            .as_ref()
            .is_some_and(|s| is_browser_window_class(&s.fg_cls_name) || is_browser_window_class(&s.cls_name));

        let mut fg_exe_name = String::new();
        let mut is_browser_fg = fg_is_browser_cls;
        if fg_pid != 0 {
            fg_exe_name = det.resolve_exe_name_cached(fg_pid);
            if is_browser_exe(&fg_exe_name) {
                is_browser_fg = true;
            }
        }

        // Maintain active 同花顺 OSR login latch across same-PID WPF Popup dropdowns (empty title)
        // and brief 1.8s focus flickers; immediately clear if the titled main trading window opens (#80).
        if det.ths_login_latch.is_some() {
            let fg_cls = snap.as_ref().map(|s| s.fg_cls_name.as_str()).unwrap_or("");
            let title = snap
                .as_ref()
                .map(|s| get_window_title_truncated(s.fg))
                .unwrap_or_default();
            if update_ths_login_latch(
                &mut det.ths_login_latch,
                fg_pid,
                &fg_exe_name,
                fg_cls,
                &title,
                false,
                false,
                now,
            ) {
                det.maybe_log_privacy_debug(snap.as_ref(), &fg_exe_name, true, now);
                return true;
            }
        }

        if fg_pid != 0
            && (should_skip_uia_for_exe(&fg_exe_name)
                || (is_office_exe(&fg_exe_name) && !focused_is_embedded_web)
                || det.slow_breaker.is_tripped(fg_pid, now))
        {
            return false;
        }

        let mut is_browser_focus = fg_is_browser_cls;
        if focus_pid != 0 && focus_pid != fg_pid {
            let focus_exe = det.resolve_exe_name_cached(focus_pid);
            if is_browser_exe(&focus_exe) {
                is_browser_focus = true;
            }
            if should_skip_uia_for_exe(&focus_exe)
                || (is_office_exe(&focus_exe) && !focused_is_embedded_web)
                || det.slow_breaker.is_tripped(focus_pid, now)
            {
                return false;
            }
        }

        let is_browser_like = is_browser_fg || is_browser_focus;
        // Skip cross-process UIA/MSAA/EM probes while an active PC game is foreground so 140ms
        // accessibility IPC never stutters gameplay or triggers anti-cheat warnings. Browsers
        // (including immediate Alt-Tab during game_detect's grace window) and embedded launcher
        // WebViews (`Chrome_RenderWidgetHostHWND`) remain protected without delay.
        if should_skip_uia_for_game(
            crate::game_detect::is_game_active(),
            is_browser_like,
            focused_is_embedded_web,
        ) && det.ths_login_latch.is_none()
        {
            return false;
        }

        if let Some(ref s) = snap {
            if s.needs_em_probe && det.probe_em_password_char_cached(s.hwnd_focus) {
                return true;
            }
            // Smart idle backoff: when the same non-password window/control stays focused and the
            // user hasn't clicked or typed in the last 1.2s, throttle UIA from 140ms to 560ms.
            let focus_pair = (s.fg as isize, s.hwnd_focus as isize);
            if let Some((prev_pair, checked_at, prev_pwd)) = det.last_idle_uia {
                if !prev_pwd
                    && prev_pair == focus_pair
                    && now.duration_since(checked_at) < IDLE_UIA_BACKOFF_TTL
                    && !crate::input_hook::has_recent_key_or_click(1200)
                {
                    return false;
                }
            }
        }

        let probe_start = Instant::now();
        det.just_woke_renderer = false;
        let is_pwd = det.focused_is_password(snap.as_ref(), is_browser_like, &fg_exe_name);
        let elapsed = probe_start.elapsed();
        let sample_now = Instant::now();
        // Never trip the slow breaker on a confirmed password hit. Web browsers use a dedicated
        // gentle breaker (3 consecutive >= 350ms stalls -> 20s cooldown) so one-time Chromium/Gecko
        // accessibility tree warm-up can never disable password guard for 15-60 minutes (#163).
        if !is_pwd {
            if fg_pid != 0 {
                if is_browser_fg {
                    det.slow_breaker
                        .record_browser_sample(fg_pid, elapsed, sample_now);
                } else {
                    det.slow_breaker.record_sample(fg_pid, elapsed, sample_now);
                }
            }
            if focus_pid != 0 && focus_pid != fg_pid {
                if is_browser_focus {
                    det.slow_breaker
                        .record_browser_sample(focus_pid, elapsed, sample_now);
                } else {
                    det.slow_breaker
                        .record_sample(focus_pid, elapsed, sample_now);
                }
            }
        }
        if let Some(ref s) = snap {
            // If we JUST woke a cold web renderer on this tick, skip the 560ms idle backoff so the
            // very next 140ms tick re-queries Blink once its async DOM accessibility tree lands.
            if det.just_woke_renderer && !is_pwd {
                det.last_idle_uia = None;
            } else {
                det.last_idle_uia =
                    Some(((s.fg as isize, s.hwnd_focus as isize), sample_now, is_pwd));
            }
        }
        det.maybe_log_privacy_debug(snap.as_ref(), &fg_exe_name, is_pwd, sample_now);
        is_pwd
    }

    impl UiaDetector {
        fn maybe_log_privacy_debug(
            &mut self,
            snap: Option<&Win32FocusSnapshot>,
            fg_exe_name: &str,
            is_pwd: bool,
            now: Instant,
        ) {
            if !privacy_debug_enabled() {
                return;
            }
            let fg_hwnd = snap.map(|s| s.fg as isize).unwrap_or(0);
            let latched = self.ths_login_latch.is_some();
            if let Some((prev_at, prev_pwd, prev_fg, prev_latched)) = self.last_debug_log {
                if prev_pwd == is_pwd
                    && prev_fg == fg_hwnd
                    && prev_latched == latched
                    && now.duration_since(prev_at) < Duration::from_millis(500)
                {
                    return;
                }
            }
            self.last_debug_log = Some((now, is_pwd, fg_hwnd, latched));
            let ts_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            let fg_pid = snap.map(|s| s.fg_pid).unwrap_or(0);
            let fg_cls = snap.map(|s| s.fg_cls_name.as_str()).unwrap_or("");
            let focus_hwnd = snap.map(|s| s.hwnd_focus as isize).unwrap_or(0);
            let focus_cls = snap.map(|s| s.cls_name.as_str()).unwrap_or("");
            let fg_title = snap
                .map(|s| get_window_title_truncated(s.fg))
                .unwrap_or_default()
                .replace(['\r', '\n', '|'], " ");
            let recent_3s = crate::input_hook::has_recent_key_or_click(3000);
            let line = format!(
                "ts={ts_ms} | pwd={is_pwd} | latched={latched} | fg=0x{fg_hwnd:x} | pid={fg_pid} | exe={fg_exe_name} | fg_cls={fg_cls} | title={fg_title} | focus=0x{focus_hwnd:x} | focus_cls={focus_cls} | recent3s={recent_3s}"
            );
            write_privacy_debug_line(&line);
        }
    }

    #[cfg(test)]
    pub(super) fn test_probe_em_password_char(
        det: &mut UiaDetector,
        hwnd: windows_sys::Win32::Foundation::HWND,
    ) -> bool {
        det.probe_em_password_char_cached(hwnd)
    }

    #[cfg(test)]
    pub(super) fn test_find_and_wake(
        det: &mut UiaDetector,
        fg: windows_sys::Win32::Foundation::HWND,
    ) -> (windows_sys::Win32::Foundation::HWND, bool) {
        let (target, has_child) = find_web_render_target_hwnd(fg, fg, "Chrome_WidgetWin_1", None);
        let _ = det.maybe_wake_accessibility_once(target);
        (target, has_child)
    }

    #[cfg(test)]
    pub(super) unsafe fn test_uia_root(
        det: &UiaDetector,
        fg: windows_sys::Win32::Foundation::HWND,
    ) -> windows::core::Result<IUIAutomationElement> {
        det.uia.ElementFromHandle(HWND(fg))
    }

    #[cfg(test)]
    pub(super) unsafe fn test_uia_aid_cond(
        det: &UiaDetector,
        aid: &str,
    ) -> windows::core::Result<windows::Win32::UI::Accessibility::IUIAutomationCondition> {
        det.uia.CreatePropertyCondition(
            windows::Win32::UI::Accessibility::UIA_AutomationIdPropertyId,
            &VARIANT::from(aid),
        )
    }
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn is_macos_browser_bundle_id(bundle_id: &str) -> bool {
    let lower = bundle_id.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    matches!(
        lower.as_str(),
        "com.apple.safari"
            | "com.apple.safaritechnologypreview"
            | "com.google.chrome"
            | "com.google.chrome.beta"
            | "com.google.chrome.dev"
            | "com.google.chrome.canary"
            | "org.chromium.chromium"
            | "com.microsoft.edgemac"
            | "com.microsoft.edgemac.beta"
            | "com.microsoft.edgemac.dev"
            | "com.microsoft.edgemac.canary"
            | "org.mozilla.firefox"
            | "org.mozilla.firefoxdeveloperedition"
            | "org.mozilla.nightly"
            | "net.waterfox.waterfox"
            | "org.mozilla.librewolf"
            | "org.mozilla.floorp"
            | "app.zen-browser.zen"
            | "com.brave.browser"
            | "com.brave.browser.beta"
            | "com.brave.browser.nightly"
            | "com.operasoftware.opera"
            | "com.operasoftware.operagx"
            | "com.vivaldi.vivaldi"
            | "company.thebrowser.browser"
            | "company.thebrowser.dia"
            | "ai.perplexity.comet"
            | "com.kagi.kagimacos"
            | "ru.yandex.desktop.yandex-browser"
            | "com.tencent.qqbrowser"
            | "com.alibaba.quark"
            | "com.bytedance.doubao"
            | "com.360.browser"
            | "org.torproject.torbrowser"
    ) || lower.contains("browser")
        || lower.contains("chromium")
        || lower.contains("firefox")
}

/// Pure idle backoff decision for macOS cross-process `AXUIElement` probes (#161):
/// - Always probe immediately on foreground app switches or recent key/click activity.
/// - While focus stays on a confirmed password field during idle, re-check slowly every 2s so
///   session timeouts or auto-closing prompts still clear privacy promptly.
/// - When the same non-password app stays foreground with no keyboard/mouse input for >= 15s,
///   pause cross-process AX IPC completely (zero-IPC `IsSecureEventInputEnabled()` still runs
///   every 140ms, and the first keystroke/click/app-switch immediately resumes 140ms AX probing).
#[cfg(any(target_os = "macos", test))]
pub(crate) fn should_skip_idle_macos_ax_probe(
    prev_pid: u32,
    cur_pid: u32,
    prev_pwd: bool,
    elapsed_since_check: Duration,
    recent_short: bool,
    recent_deep: bool,
) -> bool {
    if prev_pid == 0 || prev_pid != cur_pid || recent_short {
        return false;
    }
    if prev_pwd {
        return elapsed_since_check < Duration::from_secs(2);
    }
    if !recent_deep {
        return true;
    }
    elapsed_since_check < Duration::from_millis(1_500)
}

#[cfg(target_os = "macos")]
mod mac_impl {
    use super::{
        is_macos_browser_bundle_id, looks_like_password_field_label,
        should_skip_idle_macos_ax_probe, should_skip_uia_for_game, SlowPidBreaker,
    };
    use objc2::rc::autoreleasepool;
    use std::ffi::c_void;
    use std::time::Instant;

    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
    const AX_MESSAGING_TIMEOUT_SECS: f32 = 0.08;

    #[link(name = "Carbon", kind = "framework")]
    extern "C" {
        fn IsSecureEventInputEnabled() -> u8;
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrusted() -> bool;
        fn AXUIElementCreateSystemWide() -> *mut c_void;
        fn AXUIElementSetMessagingTimeout(element: *mut c_void, timeout_in_seconds: f32) -> i32;
        fn AXUIElementCopyAttributeValue(
            element: *mut c_void,
            attribute: *const c_void,
            value: *mut *mut c_void,
        ) -> i32;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: *const c_void);
        fn CFStringCreateWithBytes(
            alloc: *const c_void,
            bytes: *const u8,
            num_bytes: isize,
            encoding: u32,
            is_external_rep: u8,
        ) -> *mut c_void;
        fn CFStringGetCString(
            the_string: *const c_void,
            buffer: *mut u8,
            buffer_size: isize,
            encoding: u32,
        ) -> u8;
        fn CFGetTypeID(cf: *const c_void) -> usize;
        fn CFStringGetTypeID() -> usize;
        fn CFEqual(cf1: *const c_void, cf2: *const c_void) -> u8;
    }

    pub struct MacAxGuard {
        breaker: SlowPidBreaker,
        last_ax: Option<(u32, Instant, bool)>,
    }

    impl MacAxGuard {
        pub fn new() -> Self {
            Self {
                breaker: SlowPidBreaker::new(),
                last_ax: None,
            }
        }
    }

    fn frontmost_app_info() -> (u32, bool) {
        let front = crate::macos_window::cached_frontmost_app();
        let pid = if front.pid > 0 { front.pid as u32 } else { 0 };
        let is_browser = !front.bundle_id.is_empty() && is_macos_browser_bundle_id(&front.bundle_id);
        (pid, is_browser)
    }

    unsafe fn make_cf_string(s: &str) -> *mut c_void {
        CFStringCreateWithBytes(
            std::ptr::null(),
            s.as_ptr(),
            s.len() as isize,
            K_CF_STRING_ENCODING_UTF8,
            0,
        )
    }

    unsafe fn ax_copy_string_attr(element: *mut c_void, attr_name: &str) -> Option<String> {
        let attr = make_cf_string(attr_name);
        if attr.is_null() {
            return None;
        }
        let mut val: *mut c_void = std::ptr::null_mut();
        let err = AXUIElementCopyAttributeValue(element, attr, &mut val);
        CFRelease(attr);
        if err != 0 || val.is_null() {
            return None;
        }
        let out = if CFGetTypeID(val) == CFStringGetTypeID() {
            let mut buf = [0u8; 512];
            if CFStringGetCString(val, buf.as_mut_ptr(), buf.len() as isize, K_CF_STRING_ENCODING_UTF8) != 0 {
                let len = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
                std::str::from_utf8(&buf[..len]).ok().map(|s| s.to_string())
            } else {
                None
            }
        } else {
            None
        };
        CFRelease(val);
        out
    }

    unsafe fn ax_focused_is_secure_text_field() -> bool {
        autoreleasepool(|_| {
            if !AXIsProcessTrusted() {
                return false;
            }
            let sys_wide = AXUIElementCreateSystemWide();
            if sys_wide.is_null() {
                return false;
            }
            let _ = AXUIElementSetMessagingTimeout(sys_wide, AX_MESSAGING_TIMEOUT_SECS);
            let attr_focused = make_cf_string("AXFocusedUIElement");
            let attr_subrole = make_cf_string("AXSubrole");
            let secure_subrole = make_cf_string("AXSecureTextField");

            let mut is_secure = false;
            if !attr_focused.is_null() && !attr_subrole.is_null() && !secure_subrole.is_null() {
                let mut focused: *mut c_void = std::ptr::null_mut();
                let err1 = AXUIElementCopyAttributeValue(sys_wide, attr_focused, &mut focused);
                if err1 == 0 && !focused.is_null() {
                    let _ = AXUIElementSetMessagingTimeout(focused, AX_MESSAGING_TIMEOUT_SECS);
                    let mut subrole: *mut c_void = std::ptr::null_mut();
                    let err2 = AXUIElementCopyAttributeValue(focused, attr_subrole, &mut subrole);
                    if err2 == 0 && !subrole.is_null() {
                        if CFGetTypeID(subrole) == CFStringGetTypeID()
                            && CFEqual(subrole, secure_subrole) != 0
                        {
                            is_secure = true;
                        }
                        CFRelease(subrole);
                    }

                    // Fallback for Electron / Chromium / CEF / financial login forms on macOS (#80)
                    // that expose an `AXTextField` without `AXSecureTextField` or SecureEventInput.
                    if !is_secure {
                        if let Some(role) = ax_copy_string_attr(focused, "AXRole") {
                            if role == "AXTextField" || role == "AXComboBox" {
                                if let Some(role_desc) =
                                    ax_copy_string_attr(focused, "AXRoleDescription")
                                {
                                    let lower = role_desc.to_ascii_lowercase();
                                    if lower.contains("secure")
                                        || role_desc.contains("安全")
                                        || role_desc.contains("密码")
                                        || role_desc.contains("密碼")
                                    {
                                        is_secure = true;
                                    }
                                }
                                if !is_secure && role == "AXTextField" {
                                    for attr in ["AXDescription", "AXPlaceholderValue", "AXTitle"] {
                                        if let Some(label) = ax_copy_string_attr(focused, attr) {
                                            if looks_like_password_field_label(&label) {
                                                is_secure = true;
                                                break;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    CFRelease(focused);
                }
            }

            if !secure_subrole.is_null() {
                CFRelease(secure_subrole);
            }
            if !attr_subrole.is_null() {
                CFRelease(attr_subrole);
            }
            if !attr_focused.is_null() {
                CFRelease(attr_focused);
            }
            CFRelease(sys_wide);
            is_secure
        })
    }

    pub fn is_focused_password_field(guard: &mut MacAxGuard) -> bool {
        if crate::macos_window::is_display_sleeping() {
            return false;
        }
        unsafe {
            // Fast, zero-IPC kernel flag always runs every tick (~140ms)
            if IsSecureEventInputEnabled() != 0 {
                return true;
            }
            if !AXIsProcessTrusted() {
                return false;
            }
            let (fg_pid, is_browser) = frontmost_app_info();
            // Never hammer KuroCat's own WKWebView/menu process with cross-process AX probes
            if fg_pid == std::process::id() {
                return false;
            }
            // Skip cross-process AXUIElement probes while an active game or heavy CAD/3D GPU app
            // is foreground (unless the user switched into a browser during game_detect's grace
            // window); zero-IPC `IsSecureEventInputEnabled()` above still covers native secure inputs.
            if should_skip_uia_for_game(
                crate::game_detect::is_heavy_gpu_app_active(),
                is_browser,
                false,
            ) {
                return false;
            }
            let now = Instant::now();
            if guard.breaker.is_tripped(fg_pid, now) {
                return false;
            }
            // Pause cross-process AX IPC while the user is idle on the same app (#161);
            // the moment any keystroke, click, or app switch occurs, resume immediate 140ms probing.
            if let Some((prev_pid, checked_at, prev_pwd)) = guard.last_ax {
                let recent_short = crate::input_hook::has_recent_key_or_click(1_500);
                let recent_deep = recent_short || crate::input_hook::has_recent_key_or_click(15_000);
                if should_skip_idle_macos_ax_probe(
                    prev_pid,
                    fg_pid,
                    prev_pwd,
                    now.duration_since(checked_at),
                    recent_short,
                    recent_deep,
                ) {
                    return prev_pwd;
                }
            }

            let probe_start = Instant::now();
            let is_pwd = ax_focused_is_secure_text_field();
            let elapsed = probe_start.elapsed();
            if fg_pid != 0 && !is_pwd {
                if is_browser {
                    // Use browser-safe gentle slow-breaker (#163 cross-platform parity):
                    // never ban Chrome/Safari/Firefox/Electron for 15-60 min on a single
                    // cold AX tree wake stall.
                    guard
                        .breaker
                        .record_browser_sample(fg_pid, elapsed, Instant::now());
                } else {
                    guard.breaker.record_sample(fg_pid, elapsed, Instant::now());
                }
            }
            guard.last_ax = Some((fg_pid, Instant::now(), is_pwd));
            is_pwd
        }
    }
}

/// `GDBusConnectionFlags` for connecting to the AT-SPI2 accessibility message bus (#165):
/// `G_DBUS_CONNECTION_FLAGS_AUTHENTICATION_CLIENT (1 << 0 = 1)`
/// | `G_DBUS_CONNECTION_FLAGS_MESSAGE_BUS_CONNECTION (1 << 3 = 8)`.
/// NOTE: `1 << 1 = 2` is `AUTHENTICATION_SERVER`, which is mutually exclusive with
/// `AUTHENTICATION_CLIENT` and causes `g_dbus_connection_new_for_address_sync` to fail!
#[cfg(any(target_os = "linux", test))]
pub(crate) const ATSPI_GDBUS_CONN_FLAGS: u32 = 1 | 8;

#[cfg(any(target_os = "linux", test))]
pub(crate) const ATSPI_ROLE_COMBO_BOX: u32 = 11;
#[cfg(any(target_os = "linux", test))]
pub(crate) const ATSPI_ROLE_PASSWORD_TEXT: u32 = 40;
#[cfg(any(target_os = "linux", test))]
pub(crate) const ATSPI_ROLE_TEXT: u32 = 61;
#[cfg(any(target_os = "linux", test))]
pub(crate) const ATSPI_ROLE_ENTRY: u32 = 79;

#[cfg(any(target_os = "linux", test))]
pub(crate) fn is_atspi_password_role_id(role_id: u32) -> bool {
    role_id == ATSPI_ROLE_PASSWORD_TEXT
}

#[cfg(any(target_os = "linux", test))]
pub(crate) fn is_atspi_text_entry_role_id(role_id: u32) -> bool {
    matches!(
        role_id,
        ATSPI_ROLE_ENTRY | ATSPI_ROLE_TEXT | ATSPI_ROLE_COMBO_BOX
    )
}

#[cfg(any(target_os = "linux", test))]
pub(crate) fn is_atspi_text_entry_role_name(role_name: &str) -> bool {
    matches!(
        role_name.trim().to_ascii_lowercase().as_str(),
        "entry" | "text" | "combo box" | "combo-box"
    )
}

#[cfg(any(target_os = "linux", test))]
pub(crate) fn is_atspi_password_role_or_label(role_name: &str, accessible_name: &str) -> bool {
    let role = role_name.trim().to_ascii_lowercase();
    if matches!(role.as_str(), "password text" | "password-text" | "password") {
        return true;
    }
    if is_atspi_text_entry_role_name(&role) {
        return looks_like_password_field_label(accessible_name);
    }
    false
}

/// Strict native Linux authentication / password prompt window classifier (polkit, pinentry,
/// gcr-prompter, ssh-askpass, kwallet unlock) used alongside AT-SPI2 so password prompts are
/// still shielded even on minimal X11 setups where `at-spi2-core` is disabled.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn is_linux_password_prompt_window(wm_class: &str, wm_name: &str) -> bool {
    let cls = wm_class.trim().to_ascii_lowercase();
    let title = wm_name.trim().to_lowercase();
    if cls.is_empty() && title.is_empty() {
        return false;
    }
    const PROMPT_CLASSES: &[&str] = &[
        "gcr-prompter",
        "polkit-gnome-authentication-agent",
        "polkit-kde-authentication-agent",
        "polkit-mate-authentication-agent",
        "lxqt-policykit-agent",
        "xfce-polkit",
        "pinentry",
        "ssh-askpass",
        "ksshaskpass",
        "gnome-keyring-prompt",
        "seahorse-prompt",
        "kwalletd",
    ];
    if PROMPT_CLASSES.iter().any(|p| cls.contains(p)) {
        return true;
    }
    // Strict title fallback ONLY for standalone dialog apps (never browsers/terminals/IDEs/chat)
    const NEVER_TITLE_CLASSES: &[&str] = &[
        "firefox",
        "chrome",
        "chromium",
        "brave",
        "edge",
        "vivaldi",
        "code",
        "cursor",
        "kitty",
        "alacritty",
        "konsole",
        "gnome-terminal",
        "xterm",
        "wechat",
        "qq",
        "discord",
        "telegram",
        "slack",
        "kurocat",
    ];
    if NEVER_TITLE_CLASSES.iter().any(|b| cls.contains(b)) {
        return false;
    }
    title == "authentication required"
        || title == "authenticate"
        || title == "unlock keyring"
        || title == "需要身份验证"
        || title == "解锁密钥环"
        || title == "autenticação necessária"
        || title == "autenticar"
        || title == "desbloquear chaveiro"
        || title == "se requiere autenticación"
        || title == "authentifizierung erforderlich"
        || title == "authentification requise"
        || title.starts_with("enter password for")
        || title.starts_with("unlock login keyring")
}

#[cfg(target_os = "linux")]
mod linux_impl {
    use super::{
        is_atspi_password_role_id, is_atspi_password_role_or_label, is_atspi_text_entry_role_id,
        is_atspi_text_entry_role_name, is_linux_password_prompt_window,
        looks_like_password_field_label, ATSPI_GDBUS_CONN_FLAGS,
    };
    use std::ffi::{c_char, c_int, c_void, CStr, CString};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Mutex, Once};

    const RTLD_LAZY: c_int = 0x1;
    const RTLD_LOCAL: c_int = 0x0;
    const G_BUS_TYPE_SESSION: c_int = 2;
    const G_DBUS_CALL_FLAGS_NONE: u32 = 0;
    const G_DBUS_SIGNAL_FLAGS_NONE: u32 = 0;

    extern "C" {
        fn dlopen(filename: *const c_char, flag: c_int) -> *mut c_void;
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    }

    type GDBusSignalCallback = unsafe extern "C" fn(
        connection: *mut c_void,
        sender_name: *const c_char,
        object_path: *const c_char,
        interface_name: *const c_char,
        signal_name: *const c_char,
        parameters: *mut c_void,
        user_data: *mut c_void,
    );

    type GMainContextNewFn = unsafe extern "C" fn() -> *mut c_void;
    type GMainContextPushDefaultFn = unsafe extern "C" fn(*mut c_void);
    type GMainLoopNewFn = unsafe extern "C" fn(*mut c_void, c_int) -> *mut c_void;
    type GMainLoopRunFn = unsafe extern "C" fn(*mut c_void);
    type GBusGetSyncFn = unsafe extern "C" fn(c_int, *mut c_void, *mut *mut c_void) -> *mut c_void;
    type GDBusConnForAddrSyncFn = unsafe extern "C" fn(
        *const c_char,
        u32,
        *mut c_void,
        *mut c_void,
        *mut *mut c_void,
    ) -> *mut c_void;
    type GDBusConnCallSyncFn = unsafe extern "C" fn(
        *mut c_void,
        *const c_char,
        *const c_char,
        *const c_char,
        *const c_char,
        *mut c_void,
        *const c_void,
        u32,
        c_int,
        *mut c_void,
        *mut *mut c_void,
    ) -> *mut c_void;
    type GDBusSignalSubscribeFn = unsafe extern "C" fn(
        *mut c_void,
        *const c_char,
        *const c_char,
        *const c_char,
        *const c_char,
        *const c_char,
        u32,
        GDBusSignalCallback,
        *mut c_void,
        *const c_void,
    ) -> u32;
    type GVariantNewStringFn = unsafe extern "C" fn(*const c_char) -> *mut c_void;
    type GVariantNewTupleFn = unsafe extern "C" fn(*const *mut c_void, usize) -> *mut c_void;
    type GVariantNChildrenFn = unsafe extern "C" fn(*mut c_void) -> usize;
    type GVariantGetChildValueFn = unsafe extern "C" fn(*mut c_void, usize) -> *mut c_void;
    type GVariantGetStringFn = unsafe extern "C" fn(*mut c_void, *mut usize) -> *const c_char;
    type GVariantGetInt32Fn = unsafe extern "C" fn(*mut c_void) -> i32;
    type GVariantGetUint32Fn = unsafe extern "C" fn(*mut c_void) -> u32;
    type GVariantGetVariantFn = unsafe extern "C" fn(*mut c_void) -> *mut c_void;
    type GVariantIsOfTypeFn = unsafe extern "C" fn(*mut c_void, *const c_char) -> c_int;
    type GVariantUnrefFn = unsafe extern "C" fn(*mut c_void);
    type GObjectUnrefFn = unsafe extern "C" fn(*mut c_void);
    type GErrorFreeFn = unsafe extern "C" fn(*mut c_void);

    struct GioDbusApi {
        main_context_new: GMainContextNewFn,
        main_context_push_default: GMainContextPushDefaultFn,
        main_loop_new: GMainLoopNewFn,
        main_loop_run: GMainLoopRunFn,
        bus_get_sync: GBusGetSyncFn,
        conn_for_address_sync: GDBusConnForAddrSyncFn,
        conn_call_sync: GDBusConnCallSyncFn,
        signal_subscribe: GDBusSignalSubscribeFn,
        variant_new_string: GVariantNewStringFn,
        variant_new_tuple: GVariantNewTupleFn,
        variant_n_children: GVariantNChildrenFn,
        variant_get_child_value: GVariantGetChildValueFn,
        variant_get_string: GVariantGetStringFn,
        variant_get_int32: GVariantGetInt32Fn,
        variant_get_uint32: Option<GVariantGetUint32Fn>,
        variant_get_variant: GVariantGetVariantFn,
        variant_is_of_type: GVariantIsOfTypeFn,
        variant_unref: GVariantUnrefFn,
        object_unref: GObjectUnrefFn,
        error_free: GErrorFreeFn,
    }

    static ATSPI_INIT: Once = Once::new();
    static ATSPI_PWD_FOCUSED: AtomicBool = AtomicBool::new(false);
    static ATSPI_LAST_PWD_TARGET: Mutex<Option<(String, String)>> = Mutex::new(None);

    unsafe fn load_sym<T>(libs: &[*mut c_void], name: &'static [u8]) -> Option<T> {
        for &lib in libs {
            if lib.is_null() {
                continue;
            }
            let ptr = dlsym(lib, name.as_ptr() as *const c_char);
            if !ptr.is_null() {
                return Some(std::mem::transmute_copy(&ptr));
            }
        }
        None
    }

    unsafe fn load_gio_dbus_api() -> Option<GioDbusApi> {
        let lib_gio = dlopen(b"libgio-2.0.so.0\0".as_ptr() as *const c_char, RTLD_LAZY | RTLD_LOCAL);
        let lib_glib = dlopen(b"libglib-2.0.so.0\0".as_ptr() as *const c_char, RTLD_LAZY | RTLD_LOCAL);
        let lib_gobj = dlopen(b"libgobject-2.0.so.0\0".as_ptr() as *const c_char, RTLD_LAZY | RTLD_LOCAL);
        let libs = [lib_gio, lib_glib, lib_gobj];
        if lib_gio.is_null() {
            return None;
        }
        Some(GioDbusApi {
            main_context_new: load_sym(&libs, b"g_main_context_new\0")?,
            main_context_push_default: load_sym(&libs, b"g_main_context_push_thread_default\0")?,
            main_loop_new: load_sym(&libs, b"g_main_loop_new\0")?,
            main_loop_run: load_sym(&libs, b"g_main_loop_run\0")?,
            bus_get_sync: load_sym(&libs, b"g_bus_get_sync\0")?,
            conn_for_address_sync: load_sym(&libs, b"g_dbus_connection_new_for_address_sync\0")?,
            conn_call_sync: load_sym(&libs, b"g_dbus_connection_call_sync\0")?,
            signal_subscribe: load_sym(&libs, b"g_dbus_connection_signal_subscribe\0")?,
            variant_new_string: load_sym(&libs, b"g_variant_new_string\0")?,
            variant_new_tuple: load_sym(&libs, b"g_variant_new_tuple\0")?,
            variant_n_children: load_sym(&libs, b"g_variant_n_children\0")?,
            variant_get_child_value: load_sym(&libs, b"g_variant_get_child_value\0")?,
            variant_get_string: load_sym(&libs, b"g_variant_get_string\0")?,
            variant_get_int32: load_sym(&libs, b"g_variant_get_int32\0")?,
            variant_get_uint32: load_sym(&libs, b"g_variant_get_uint32\0"),
            variant_get_variant: load_sym(&libs, b"g_variant_get_variant\0")?,
            variant_is_of_type: load_sym(&libs, b"g_variant_is_of_type\0")?,
            variant_unref: load_sym(&libs, b"g_variant_unref\0")?,
            object_unref: load_sym(&libs, b"g_object_unref\0")?,
            error_free: load_sym(&libs, b"g_error_free\0")?,
        })
    }

    unsafe fn read_gvariant_string(api: &GioDbusApi, val: *mut c_void) -> Option<String> {
        if val.is_null() {
            return None;
        }
        if (api.variant_is_of_type)(val, b"s\0".as_ptr() as *const c_char) == 0 {
            return None;
        }
        let ptr = (api.variant_get_string)(val, std::ptr::null_mut());
        if ptr.is_null() {
            return None;
        }
        Some(CStr::from_ptr(ptr).to_string_lossy().into_owned())
    }

    /// Locale-independent AT-SPI2 numeric role query (`GetRole() -> (u)`).
    /// `40` (`ATSPI_ROLE_PASSWORD_TEXT`) is stable across every toolkit and desktop locale.
    unsafe fn query_atspi_role_id(
        api: &GioDbusApi,
        conn: *mut c_void,
        sender: *const c_char,
        path: *const c_char,
    ) -> Option<u32> {
        let get_u32 = api.variant_get_uint32?;
        let mut err: *mut c_void = std::ptr::null_mut();
        let reply = (api.conn_call_sync)(
            conn,
            sender,
            path,
            b"org.a11y.atspi.Accessible\0".as_ptr() as *const c_char,
            b"GetRole\0".as_ptr() as *const c_char,
            std::ptr::null_mut(),
            std::ptr::null(),
            G_DBUS_CALL_FLAGS_NONE,
            150,
            std::ptr::null_mut(),
            &mut err,
        );
        if !err.is_null() {
            (api.error_free)(err);
        }
        if reply.is_null() {
            return None;
        }
        let out = if (api.variant_n_children)(reply) >= 1 {
            let child = (api.variant_get_child_value)(reply, 0);
            let val = if !child.is_null()
                && (api.variant_is_of_type)(child, b"u\0".as_ptr() as *const c_char) != 0
            {
                Some(get_u32(child))
            } else {
                None
            };
            if !child.is_null() {
                (api.variant_unref)(child);
            }
            val
        } else {
            None
        };
        (api.variant_unref)(reply);
        out
    }

    unsafe fn query_atspi_role_name(
        api: &GioDbusApi,
        conn: *mut c_void,
        sender: *const c_char,
        path: *const c_char,
    ) -> Option<String> {
        let mut err: *mut c_void = std::ptr::null_mut();
        let reply = (api.conn_call_sync)(
            conn,
            sender,
            path,
            b"org.a11y.atspi.Accessible\0".as_ptr() as *const c_char,
            b"GetRoleName\0".as_ptr() as *const c_char,
            std::ptr::null_mut(),
            std::ptr::null(),
            G_DBUS_CALL_FLAGS_NONE,
            150,
            std::ptr::null_mut(),
            &mut err,
        );
        if !err.is_null() {
            (api.error_free)(err);
        }
        if reply.is_null() {
            return None;
        }
        let out = if (api.variant_n_children)(reply) >= 1 {
            let child = (api.variant_get_child_value)(reply, 0);
            let s = read_gvariant_string(api, child);
            if !child.is_null() {
                (api.variant_unref)(child);
            }
            s
        } else {
            None
        };
        (api.variant_unref)(reply);
        out
    }

    unsafe fn query_atspi_accessible_prop(
        api: &GioDbusApi,
        conn: *mut c_void,
        sender: *const c_char,
        path: *const c_char,
        prop_name_nul: &'static [u8],
    ) -> Option<String> {
        let iface = (api.variant_new_string)(
            b"org.a11y.atspi.Accessible\0".as_ptr() as *const c_char,
        );
        let prop = (api.variant_new_string)(prop_name_nul.as_ptr() as *const c_char);
        let items = [iface, prop];
        let params = (api.variant_new_tuple)(items.as_ptr(), 2);
        let mut err: *mut c_void = std::ptr::null_mut();
        let reply = (api.conn_call_sync)(
            conn,
            sender,
            path,
            b"org.freedesktop.DBus.Properties\0".as_ptr() as *const c_char,
            b"Get\0".as_ptr() as *const c_char,
            params,
            std::ptr::null(),
            G_DBUS_CALL_FLAGS_NONE,
            150,
            std::ptr::null_mut(),
            &mut err,
        );
        if !err.is_null() {
            (api.error_free)(err);
        }
        if reply.is_null() {
            return None;
        }
        let out = if (api.variant_n_children)(reply) >= 1 {
            let v_wrap = (api.variant_get_child_value)(reply, 0);
            let s = if !v_wrap.is_null()
                && (api.variant_is_of_type)(v_wrap, b"v\0".as_ptr() as *const c_char) != 0
            {
                let inner = (api.variant_get_variant)(v_wrap);
                let text = read_gvariant_string(api, inner);
                if !inner.is_null() {
                    (api.variant_unref)(inner);
                }
                text
            } else {
                read_gvariant_string(api, v_wrap)
            };
            if !v_wrap.is_null() {
                (api.variant_unref)(v_wrap);
            }
            s
        } else {
            None
        };
        (api.variant_unref)(reply);
        out
    }

    unsafe fn evaluate_atspi_focus(
        api: &GioDbusApi,
        conn: *mut c_void,
        sender_name: *const c_char,
        object_path: *const c_char,
        focused: bool,
    ) {
        let sender_str = CStr::from_ptr(sender_name).to_string_lossy().into_owned();
        let path_str = CStr::from_ptr(object_path).to_string_lossy().into_owned();

        if !focused {
            if let Ok(mut guard) = ATSPI_LAST_PWD_TARGET.lock() {
                if guard
                    .as_ref()
                    .is_some_and(|(s, p)| s == &sender_str && p == &path_str)
                {
                    *guard = None;
                    ATSPI_PWD_FOCUSED.store(false, Ordering::Relaxed);
                }
            }
            return;
        }

        // 1. Prefer locale-independent numeric AtspiRole (`40` == ATSPI_ROLE_PASSWORD_TEXT).
        let role_id = query_atspi_role_id(api, conn, sender_name, object_path);
        let is_pwd = if role_id.is_some_and(is_atspi_password_role_id) {
            true
        } else {
            let role_name = if role_id.is_some_and(is_atspi_text_entry_role_id) {
                String::new()
            } else {
                query_atspi_role_name(api, conn, sender_name, object_path).unwrap_or_default()
            };
            if is_atspi_password_role_or_label(&role_name, "") {
                true
            } else if role_id.is_some_and(is_atspi_text_entry_role_id)
                || is_atspi_text_entry_role_name(&role_name)
            {
                // Query Name first, then Description (Chromium/GTK often expose placeholder text in Description).
                let name = query_atspi_accessible_prop(
                    api,
                    conn,
                    sender_name,
                    object_path,
                    b"Name\0",
                )
                .unwrap_or_default();
                if looks_like_password_field_label(&name) {
                    true
                } else {
                    let desc = query_atspi_accessible_prop(
                        api,
                        conn,
                        sender_name,
                        object_path,
                        b"Description\0",
                    )
                    .unwrap_or_default();
                    looks_like_password_field_label(&desc)
                }
            } else {
                false
            }
        };

        if let Ok(mut guard) = ATSPI_LAST_PWD_TARGET.lock() {
            if is_pwd {
                *guard = Some((sender_str, path_str));
            } else {
                *guard = None;
            }
        }
        ATSPI_PWD_FOCUSED.store(is_pwd, Ordering::Relaxed);
    }

    unsafe extern "C" fn on_atspi_state_changed(
        conn: *mut c_void,
        sender_name: *const c_char,
        object_path: *const c_char,
        _interface_name: *const c_char,
        _signal_name: *const c_char,
        parameters: *mut c_void,
        user_data: *mut c_void,
    ) {
        if conn.is_null()
            || sender_name.is_null()
            || object_path.is_null()
            || parameters.is_null()
            || user_data.is_null()
        {
            return;
        }
        let api = &*(user_data as *const GioDbusApi);
        if (api.variant_n_children)(parameters) < 2 {
            return;
        }
        let c0 = (api.variant_get_child_value)(parameters, 0);
        let detail_name = read_gvariant_string(api, c0);
        if !c0.is_null() {
            (api.variant_unref)(c0);
        }
        if detail_name.as_deref() != Some("focused") {
            return;
        }
        let c1 = (api.variant_get_child_value)(parameters, 1);
        let focused = if !c1.is_null()
            && (api.variant_is_of_type)(c1, b"i\0".as_ptr() as *const c_char) != 0
        {
            (api.variant_get_int32)(c1) != 0
        } else {
            false
        };
        if !c1.is_null() {
            (api.variant_unref)(c1);
        }

        evaluate_atspi_focus(api, conn, sender_name, object_path, focused);
    }

    /// Secondary listener for legacy/toolkit `focus:` (`org.a11y.atspi.Event.Focus::Focus`)
    /// signals emitted by some Qt/Electron/Chromium builds alongside or instead of
    /// `object:state-changed:focused`.
    unsafe extern "C" fn on_atspi_focus(
        conn: *mut c_void,
        sender_name: *const c_char,
        object_path: *const c_char,
        _interface_name: *const c_char,
        _signal_name: *const c_char,
        _parameters: *mut c_void,
        user_data: *mut c_void,
    ) {
        if conn.is_null()
            || sender_name.is_null()
            || object_path.is_null()
            || user_data.is_null()
        {
            return;
        }
        let api = &*(user_data as *const GioDbusApi);
        evaluate_atspi_focus(api, conn, sender_name, object_path, true);
    }

    fn clear_atspi_pwd_for_sender(sender_str: &str) {
        if let Ok(mut guard) = ATSPI_LAST_PWD_TARGET.lock() {
            if guard.as_ref().is_some_and(|(s, _)| s == sender_str) {
                *guard = None;
                ATSPI_PWD_FOCUSED.store(false, Ordering::Relaxed);
            }
        }
    }

    /// Clears password latch when the focused application's window deactivates (e.g., switching
    /// to a non-AT-SPI app or closing a dialog without emitting `focused=0`, #165).
    unsafe extern "C" fn on_atspi_window_deactivate(
        _conn: *mut c_void,
        sender_name: *const c_char,
        _object_path: *const c_char,
        _interface_name: *const c_char,
        _signal_name: *const c_char,
        _parameters: *mut c_void,
        _user_data: *mut c_void,
    ) {
        if sender_name.is_null() {
            return;
        }
        let sender_str = CStr::from_ptr(sender_name).to_string_lossy();
        clear_atspi_pwd_for_sender(&sender_str);
    }

    /// Clears password latch if the application owning the focused password field exits/crashes
    /// without emitting focus-out or `window:deactivate` (#165).
    unsafe extern "C" fn on_atspi_name_owner_changed(
        _conn: *mut c_void,
        _sender_name: *const c_char,
        _object_path: *const c_char,
        _interface_name: *const c_char,
        _signal_name: *const c_char,
        parameters: *mut c_void,
        user_data: *mut c_void,
    ) {
        if parameters.is_null() || user_data.is_null() {
            return;
        }
        let api = &*(user_data as *const GioDbusApi);
        if (api.variant_n_children)(parameters) < 3 {
            return;
        }
        let c1 = (api.variant_get_child_value)(parameters, 1);
        let c2 = (api.variant_get_child_value)(parameters, 2);
        let old_owner = read_gvariant_string(api, c1).unwrap_or_default();
        let new_owner = read_gvariant_string(api, c2).unwrap_or_default();
        if !c1.is_null() {
            (api.variant_unref)(c1);
        }
        if !c2.is_null() {
            (api.variant_unref)(c2);
        }
        if !old_owner.is_empty() && new_owner.is_empty() {
            clear_atspi_pwd_for_sender(&old_owner);
        }
    }

    unsafe fn register_atspi_event(
        api: &GioDbusApi,
        a11y_conn: *mut c_void,
        event_nul: &'static [u8],
    ) {
        let mut err: *mut c_void = std::ptr::null_mut();
        let ev_str = (api.variant_new_string)(event_nul.as_ptr() as *const c_char);
        let params = (api.variant_new_tuple)(&ev_str as *const *mut c_void, 1);
        let reg_reply = (api.conn_call_sync)(
            a11y_conn,
            b"org.a11y.atspi.Registry\0".as_ptr() as *const c_char,
            b"/org/a11y/atspi/registry\0".as_ptr() as *const c_char,
            b"org.a11y.atspi.Registry\0".as_ptr() as *const c_char,
            b"RegisterEvent\0".as_ptr() as *const c_char,
            params,
            std::ptr::null(),
            G_DBUS_CALL_FLAGS_NONE,
            1500,
            std::ptr::null_mut(),
            &mut err,
        );
        if !err.is_null() {
            (api.error_free)(err);
        }
        if !reg_reply.is_null() {
            (api.variant_unref)(reg_reply);
        }
    }

    fn ensure_atspi_listener_started() {
        ATSPI_INIT.call_once(|| {
            std::thread::spawn(|| unsafe {
                let Some(api) = load_gio_dbus_api() else {
                    return;
                };
                let ctx = (api.main_context_new)();
                if ctx.is_null() {
                    return;
                }
                (api.main_context_push_default)(ctx);

                let mut err: *mut c_void = std::ptr::null_mut();
                let session = (api.bus_get_sync)(G_BUS_TYPE_SESSION, std::ptr::null_mut(), &mut err);
                if !err.is_null() {
                    (api.error_free)(err);
                    err = std::ptr::null_mut();
                }
                if session.is_null() {
                    return;
                }

                // Resolve AT-SPI2 dedicated accessibility bus address via org.a11y.Bus.GetAddress()
                let reply = (api.conn_call_sync)(
                    session,
                    b"org.a11y.Bus\0".as_ptr() as *const c_char,
                    b"/org/a11y/bus\0".as_ptr() as *const c_char,
                    b"org.a11y.Bus\0".as_ptr() as *const c_char,
                    b"GetAddress\0".as_ptr() as *const c_char,
                    std::ptr::null_mut(),
                    std::ptr::null(),
                    G_DBUS_CALL_FLAGS_NONE,
                    1500,
                    std::ptr::null_mut(),
                    &mut err,
                );
                (api.object_unref)(session);
                if !err.is_null() {
                    (api.error_free)(err);
                    err = std::ptr::null_mut();
                }
                if reply.is_null() {
                    return;
                }
                let addr_str = if (api.variant_n_children)(reply) >= 1 {
                    let c0 = (api.variant_get_child_value)(reply, 0);
                    let s = read_gvariant_string(&api, c0);
                    if !c0.is_null() {
                        (api.variant_unref)(c0);
                    }
                    s
                } else {
                    None
                };
                (api.variant_unref)(reply);
                let Some(addr_cstr) = addr_str.and_then(|s| CString::new(s).ok()) else {
                    return;
                };

                let a11y_conn = (api.conn_for_address_sync)(
                    addr_cstr.as_ptr(),
                    ATSPI_GDBUS_CONN_FLAGS,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    &mut err,
                );
                if !err.is_null() {
                    (api.error_free)(err);
                }
                if a11y_conn.is_null() {
                    return;
                }

                // Register passive interest in focus + window deactivation signals with AT-SPI2 Registry (#165)
                register_atspi_event(&api, a11y_conn, b"object:state-changed:focused\0");
                register_atspi_event(&api, a11y_conn, b"focus:\0");
                register_atspi_event(&api, a11y_conn, b"window:deactivate\0");

                let api_box = Box::into_raw(Box::new(api));
                ((*api_box).signal_subscribe)(
                    a11y_conn,
                    std::ptr::null(),
                    b"org.a11y.atspi.Event.Object\0".as_ptr() as *const c_char,
                    b"StateChanged\0".as_ptr() as *const c_char,
                    std::ptr::null(),
                    b"focused\0".as_ptr() as *const c_char,
                    G_DBUS_SIGNAL_FLAGS_NONE,
                    on_atspi_state_changed,
                    api_box as *mut c_void,
                    std::ptr::null(),
                );
                ((*api_box).signal_subscribe)(
                    a11y_conn,
                    std::ptr::null(),
                    b"org.a11y.atspi.Event.Focus\0".as_ptr() as *const c_char,
                    b"Focus\0".as_ptr() as *const c_char,
                    std::ptr::null(),
                    std::ptr::null(),
                    G_DBUS_SIGNAL_FLAGS_NONE,
                    on_atspi_focus,
                    api_box as *mut c_void,
                    std::ptr::null(),
                );
                ((*api_box).signal_subscribe)(
                    a11y_conn,
                    std::ptr::null(),
                    b"org.a11y.atspi.Event.Window\0".as_ptr() as *const c_char,
                    b"Deactivate\0".as_ptr() as *const c_char,
                    std::ptr::null(),
                    std::ptr::null(),
                    G_DBUS_SIGNAL_FLAGS_NONE,
                    on_atspi_window_deactivate,
                    api_box as *mut c_void,
                    std::ptr::null(),
                );
                ((*api_box).signal_subscribe)(
                    a11y_conn,
                    b"org.freedesktop.DBus\0".as_ptr() as *const c_char,
                    b"org.freedesktop.DBus\0".as_ptr() as *const c_char,
                    b"NameOwnerChanged\0".as_ptr() as *const c_char,
                    b"/org/freedesktop/DBus\0".as_ptr() as *const c_char,
                    std::ptr::null(),
                    G_DBUS_SIGNAL_FLAGS_NONE,
                    on_atspi_name_owner_changed,
                    api_box as *mut c_void,
                    std::ptr::null(),
                );

                let main_loop = ((*api_box).main_loop_new)(ctx, 0);
                if !main_loop.is_null() {
                    ((*api_box).main_loop_run)(main_loop);
                }
            });
        });
    }

    pub fn is_focused_password_field() -> bool {
        if crate::input_hook::is_linux_display_sleeping() {
            return false;
        }
        ensure_atspi_listener_started();
        if ATSPI_PWD_FOCUSED.load(Ordering::Relaxed) {
            return true;
        }
        // Skip synchronous X11 active-window property queries during active gameplay / heavy CAD
        // viewports when there is no recent keyboard/click interaction; passive AT-SPI2 D-Bus
        // focus signals above remain active at zero polling cost.
        if crate::game_detect::is_heavy_gpu_app_active()
            && !crate::input_hook::has_recent_key_or_click(1200)
        {
            return false;
        }
        if let Some(info) = crate::input_hook::linux_hook::query_active_window_info() {
            if is_linux_password_prompt_window(&info.wm_class, &info.wm_name) {
                return true;
            }
        }
        false
    }
}

#[cfg(test)]
mod tests {
    #[cfg(windows)]
    #[test]
    fn windows_password_detector_initializes_and_probes_safely() {
        let mut det = super::win_impl::UiaDetector::new();
        assert!(det.is_some(), "CUIAutomation COM object should initialize cleanly on Windows");
        let _ = super::win_impl::is_focused_password_field(det.as_mut());
    }

    #[cfg(windows)]
    #[test]
    fn classic_edit_class_filter_rejects_non_edit_win32_controls() {
        assert!(super::win_impl::is_classic_edit_class("Edit"));
        assert!(super::win_impl::is_classic_edit_class("RICHEDIT50W"));
        assert!(super::win_impl::is_classic_edit_class("RichEdit20W"));
        assert!(!super::win_impl::is_classic_edit_class("SysTreeView32"));
        assert!(!super::win_impl::is_classic_edit_class("SysListView32"));
        assert!(!super::win_impl::is_classic_edit_class("SysTabControl32"));
        assert!(!super::win_impl::is_classic_edit_class("DirectUIHWND"));
        assert!(!super::win_impl::is_classic_edit_class("Chrome_RenderWidgetHostHWND"));
        assert!(super::win_impl::is_possible_custom_edit_class("THSPwdEdit"));
        assert!(super::win_impl::is_possible_custom_edit_class("SafeEdit"));
        assert!(!super::win_impl::is_possible_custom_edit_class("SysTreeView32"));
        assert!(super::win_impl::is_chromium_or_embedded_web_class("Chrome_RenderWidgetHostHWND"));
        assert!(super::win_impl::is_chromium_or_embedded_web_class("Chrome_WidgetWin_1"));
        assert!(super::win_impl::is_plausible_password_rect(100, 132)); // 32px real password box
        assert!(super::win_impl::is_plausible_password_rect(100, 180)); // 80px HiDPI password box
        assert!(super::win_impl::is_plausible_password_rect(100, 260)); // 160px 4K 250% HiDPI web box
        assert!(!super::win_impl::is_plausible_password_rect(0, 0));    // broken empty UIA proxy
        assert!(!super::win_impl::is_plausible_password_rect(100, 720)); // 620px WPS Word document

        // Regression guard: NEVER run fallback when UIA already resolved a real leaf control!
        assert!(!super::win_impl::should_run_web_or_embedded_fallback(
            true,
            true,
            true,
            "Chrome_WidgetWin_1",
            "Chrome_WidgetWin_1"
        ));
        assert!(!super::win_impl::should_run_web_or_embedded_fallback(
            false,
            false,
            true,
            "Chrome_RenderWidgetHostHWND",
            "HwndWrapper[app]"
        ));
        // When UIA only returns an outer container (Window/Pane/Document) on a web browser or
        // embedded Chromium/Gecko host, allow one-shot wake + throttled MSAA fallback (#163)
        assert!(super::win_impl::should_run_web_or_embedded_fallback(
            true,
            true,
            false,
            "Chrome_WidgetWin_1",
            "Chrome_WidgetWin_1"
        ));
        assert!(super::win_impl::should_run_web_or_embedded_fallback(
            true,
            true,
            false,
            "MozillaWindowClass",
            "MozillaWindowClass"
        ));
        assert!(super::win_impl::should_run_web_or_embedded_fallback(
            false,
            false,
            false,
            "Chrome_RenderWidgetHostHWND",
            "HwndWrapper[app]"
        ));
        assert!(super::win_impl::should_run_web_or_embedded_fallback(
            false,
            false,
            false,
            "SafeEdit",
            "LoginDialog"
        ));
        // Never run on ordinary non-browser native windows
        assert!(!super::win_impl::should_run_web_or_embedded_fallback(
            false,
            true,
            false,
            "Notepad",
            "Notepad"
        ));
        assert!(!super::win_impl::should_run_web_or_embedded_fallback(
            false,
            false,
            false,
            "SysListView32",
            "CabinetWClass"
        ));

        // Expanded browser executable & class coverage (#163)
        assert!(super::win_impl::is_browser_exe("chrome.exe"));
        assert!(super::win_impl::is_browser_exe("msedge.exe"));
        assert!(super::win_impl::is_browser_exe("360chromex.exe"));
        assert!(super::win_impl::is_browser_exe("doubao.exe"));
        assert!(super::win_impl::is_browser_exe("zen.exe"));
        assert!(super::win_impl::is_browser_exe("yandex.exe"));
        assert!(super::win_impl::is_browser_exe("browser.exe"));
        assert!(super::win_impl::is_browser_exe("chromium.exe"));
        assert!(super::win_impl::is_browser_exe("msedgewebview2.exe"));
        assert!(!super::win_impl::is_browser_exe("acad.exe"));
        assert!(super::win_impl::is_browser_window_class("Chrome_WidgetWin_1"));
        assert!(super::win_impl::is_browser_window_class("MozillaWindowClass"));
        assert!(super::win_impl::is_browser_window_class("360se6_Frame"));
        assert!(super::win_impl::is_browser_window_class("QQBrowser_WidgetWin_1"));
        assert!(!super::win_impl::is_browser_window_class("Notepad"));
    }

    #[cfg(windows)]
    #[test]
    fn skips_uia_on_heavy_cad_3d_apps_and_office_document_canvases() {
        assert!(super::win_impl::should_skip_uia_for_exe(r"C:\Program Files\Autodesk\AutoCAD 2024\acad.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("acadlt.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("ZWCAD.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("gcad.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("Revit.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("SLDWORKS.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("ugraf.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("CNEXT.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("blender.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("Photoshop.exe"));
        // Versioned CAD binaries & AutoCAD/CAD companion processes (#152)
        assert!(super::win_impl::should_skip_uia_for_exe("acad2024.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("acadlt2025.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("zwcad2025.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("gcad2024.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("gstarcad2025.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("tarch2014.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("tarch9.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("caxa2024.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("bricscad24.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("draftsight2024.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("nanocad23.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("acwebbrowser.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("AdCefWebBrowser.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("AdSSO.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("AcLauncher.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("accoreconsole.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("cutecad.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("cutocad.exe"));
        assert!(super::win_impl::should_skip_uia_for_exe("caxadraft.exe"));
        // Browsers, password managers, chat, and financial clients MUST remain protected by UIA!
        assert!(!super::win_impl::should_skip_uia_for_exe("chrome.exe"));
        assert!(!super::win_impl::should_skip_uia_for_exe("msedge.exe"));
        assert!(!super::win_impl::should_skip_uia_for_exe("firefox.exe"));
        assert!(!super::win_impl::should_skip_uia_for_exe("1password.exe"));
        assert!(!super::win_impl::should_skip_uia_for_exe("Bitwarden.exe"));
        assert!(!super::win_impl::should_skip_uia_for_exe("KeePassXC.exe"));
        assert!(!super::win_impl::should_skip_uia_for_exe("WeChat.exe"));
        assert!(!super::win_impl::should_skip_uia_for_exe("hexin.exe"));
        assert!(!super::win_impl::should_skip_uia_for_exe("WINWORD.EXE"));

        // Office apps skip UIA on native surfaces (fixes Word 2010 status bar freeze #118)
        // while keeping zero-IPC ES_PASSWORD and embedded WebView2/Chromium sign-in popups active.
        assert!(super::win_impl::is_office_exe("WINWORD.EXE"));
        assert!(super::win_impl::is_office_exe(r"C:\Program Files (x86)\Microsoft Office\Office14\WINWORD.EXE"));
        assert!(super::win_impl::is_office_exe("EXCEL.EXE"));
        assert!(super::win_impl::is_office_exe("POWERPNT.EXE"));
        assert!(!super::win_impl::is_office_exe("chrome.exe"));

        // Office document surfaces & MFC/AutoCAD viewports skip UIA directly (fixes Word 2010 #118 & AutoCAD #152!)
        assert!(super::win_impl::is_known_document_canvas_class("_WwG"));
        assert!(super::win_impl::is_known_document_canvas_class("_WwF"));
        assert!(super::win_impl::is_known_document_canvas_class("OpusApp"));
        assert!(super::win_impl::is_known_document_canvas_class("NetUIHWND"));
        assert!(super::win_impl::is_known_document_canvas_class("EXCEL7"));
        assert!(super::win_impl::is_known_document_canvas_class("XLMAIN"));
        assert!(super::win_impl::is_known_document_canvas_class("paneClassDC"));
        assert!(super::win_impl::is_known_document_canvas_class("PPTFrameClass"));
        assert!(super::win_impl::is_known_document_canvas_class("AfxFrameOrView140u"));
        assert!(super::win_impl::is_known_document_canvas_class(
            "Afx:00007FF6A1230000:8:00010003:00000000:00000000"
        ));
        assert!(super::win_impl::is_known_document_canvas_class("AcApDocWindow"));
        assert!(super::win_impl::is_known_document_canvas_class("AcApCmdLine"));
        assert!(!super::win_impl::is_known_document_canvas_class("Edit"));
        assert!(!super::win_impl::is_known_document_canvas_class("Chrome_RenderWidgetHostHWND"));
    }

    #[test]
    fn slow_pid_circuit_breaker_trips_and_escalates_cleanly() {
        use std::time::{Duration, Instant};
        let mut br = super::SlowPidBreaker::new();
        let t0 = Instant::now();

        // Fast probes (< 14ms) never trip
        assert!(!br.record_sample(42, Duration::from_millis(3), t0));
        assert!(!br.record_sample(42, Duration::from_millis(8), t0));
        assert!(!br.record_sample(42, Duration::from_millis(13), t0));
        assert!(!br.is_tripped(42, t0));

        // 1 slow probe (15ms) arms strike 1 without tripping; a fast probe resets strikes
        assert!(!br.record_sample(42, Duration::from_millis(15), t0));
        assert!(!br.is_tripped(42, t0));
        assert!(!br.record_sample(42, Duration::from_millis(4), t0));
        assert!(!br.record_sample(42, Duration::from_millis(14), t0));
        assert!(!br.is_tripped(42, t0));

        // 2 consecutive slow probes (>= 14ms) trip for 15 min (900s)
        assert!(br.record_sample(42, Duration::from_millis(16), t0));
        assert!(br.is_tripped(42, t0 + Duration::from_secs(899)));
        assert!(!br.is_tripped(42, t0 + Duration::from_secs(901)));

        // Single hard stall (>= 40ms) on a fresh PID trips immediately for 15 min (900s)
        assert!(br.record_sample(99, Duration::from_millis(40), t0));
        assert!(br.is_tripped(99, t0 + Duration::from_secs(899)));
        assert!(!br.is_tripped(99, t0 + Duration::from_secs(901)));

        // Second trip escalates cooldown to 30 min (1800s)
        let t1 = t0 + Duration::from_secs(910);
        assert!(br.record_sample(99, Duration::from_millis(45), t1));
        assert!(br.is_tripped(99, t1 + Duration::from_secs(1790)));
        assert!(!br.is_tripped(99, t1 + Duration::from_secs(1805)));

        // Third trip escalates cooldown to 60 min (3600s)
        let t2 = t1 + Duration::from_secs(1810);
        assert!(br.record_sample(99, Duration::from_millis(42), t2));
        assert!(br.is_tripped(99, t2 + Duration::from_secs(3590)));
        assert!(!br.is_tripped(99, t2 + Duration::from_secs(3605)));

        // Browser-safe policy (#163): single cold-start wake (500ms) NEVER bans a browser!
        assert!(!br.record_browser_sample(777, Duration::from_millis(500), t0));
        assert!(!br.is_tripped(777, t0));
        // Second stall arms strike 2, fast probe resets strikes
        assert!(!br.record_browser_sample(777, Duration::from_millis(400), t0));
        assert!(!br.is_tripped(777, t0));
        assert!(!br.record_browser_sample(777, Duration::from_millis(8), t0));
        assert!(!br.is_tripped(777, t0));
        // Only 3 consecutive >= 350ms stalls trip, and recover cleanly after 20s (never 15-60 min!)
        assert!(!br.record_browser_sample(777, Duration::from_millis(360), t0));
        assert!(!br.record_browser_sample(777, Duration::from_millis(370), t0));
        assert!(br.record_browser_sample(777, Duration::from_millis(380), t0));
        assert!(br.is_tripped(777, t0 + Duration::from_secs(19)));
        assert!(!br.is_tripped(777, t0 + Duration::from_secs(21)));
    }

    #[test]
    fn semantic_password_label_matches_financial_inputs_without_false_positives() {
        // Real password labels (including CefSharp / Electron / 同花顺 financial login screens)
        assert!(super::looks_like_password_field_label("密码"));
        assert!(super::looks_like_password_field_label("请输入登录密码"));
        assert!(super::looks_like_password_field_label("请输入账号密码"));
        assert!(super::looks_like_password_field_label("邮箱密码"));
        assert!(super::looks_like_password_field_label("手机服务密码"));
        assert!(super::looks_like_password_field_label("交易密码"));
        assert!(super::looks_like_password_field_label("资金密码"));
        assert!(super::looks_like_password_field_label("Password"));
        assert!(super::looks_like_password_field_label("Account Password"));
        assert!(super::looks_like_password_field_label("Email Password"));
        assert!(super::looks_like_password_field_label("Verify Password"));
        assert!(super::looks_like_password_field_label("loginPassword"));
        assert!(super::looks_like_password_field_label("trade_pwd"));
        assert!(super::looks_like_password_field_label("Enter passcode"));
        assert!(super::looks_like_password_field_label("PIN"));

        // Multi-language password labels (pt/es/de/fr/ru/ja/ko)
        assert!(super::looks_like_password_field_label("Senha"));
        assert!(super::looks_like_password_field_label("Digite sua senha"));
        assert!(super::looks_like_password_field_label("Contraseña"));
        assert!(super::looks_like_password_field_label("Passwort"));
        assert!(super::looks_like_password_field_label("Kennwort"));
        assert!(super::looks_like_password_field_label("Mot de passe"));
        assert!(super::looks_like_password_field_label("パスワード"));
        assert!(super::looks_like_password_field_label("비밀번호"));
        assert!(super::looks_like_password_field_label("Пароль"));

        // Must NEVER false-positive on search bars, omniboxes, accounts, OTP, or normal prose
        assert!(!super::looks_like_password_field_label(""));
        assert!(!super::looks_like_password_field_label("地址和搜索栏"));
        assert!(!super::looks_like_password_field_label("Address and search bar"));
        assert!(!super::looks_like_password_field_label("搜索密码管理器"));
        assert!(!super::looks_like_password_field_label("请输入账号或手机号"));
        assert!(!super::looks_like_password_field_label("请输入验证码"));
        assert!(!super::looks_like_password_field_label("Username"));
        assert!(!super::looks_like_password_field_label("Shipping address"));
        assert!(!super::looks_like_password_field_label("spinner"));
        assert!(!super::looks_like_password_field_label("Search password"));
        assert!(!super::looks_like_password_field_label("Pesquisar senha"));
        assert!(!super::looks_like_password_field_label("Buscar contraseña"));
        assert!(!super::looks_like_password_field_label("パスワードを検索"));
        assert!(!super::looks_like_password_field_label(
            "这是一段超过六十四个字符的非常长的普通文档内容，哪怕里面提到了密码两个字也绝对不能被误判为密码输入框以免正文编辑闭眼"
        ));
    }

    #[test]
    fn linux_atspi_role_and_native_auth_prompt_classifiers_work_safely() {
        use super::{
            is_atspi_password_role_id, is_atspi_password_role_or_label, is_atspi_text_entry_role_id,
            is_linux_password_prompt_window, ATSPI_GDBUS_CONN_FLAGS, ATSPI_ROLE_COMBO_BOX,
            ATSPI_ROLE_ENTRY, ATSPI_ROLE_PASSWORD_TEXT, ATSPI_ROLE_TEXT,
        };

        // Regression guard for #165: AUTHENTICATION_CLIENT (1) | MESSAGE_BUS_CONNECTION (8) == 9;
        // bit 2 (AUTHENTICATION_SERVER) is mutually exclusive and breaks GLib AT-SPI2 connection!
        assert_eq!(ATSPI_GDBUS_CONN_FLAGS, 1 | 8);
        assert_eq!(ATSPI_GDBUS_CONN_FLAGS & 2, 0);

        assert!(is_atspi_password_role_id(ATSPI_ROLE_PASSWORD_TEXT));
        assert!(is_atspi_password_role_id(40));
        assert!(!is_atspi_password_role_id(39)); // ATSPI_ROLE_PANEL must NEVER match!
        assert!(!is_atspi_password_role_id(ATSPI_ROLE_ENTRY));
        assert!(is_atspi_text_entry_role_id(ATSPI_ROLE_ENTRY));
        assert!(is_atspi_text_entry_role_id(ATSPI_ROLE_TEXT));
        assert!(is_atspi_text_entry_role_id(ATSPI_ROLE_COMBO_BOX));
        assert!(!is_atspi_text_entry_role_id(ATSPI_ROLE_PASSWORD_TEXT));

        assert!(is_atspi_password_role_or_label("password text", ""));
        assert!(is_atspi_password_role_or_label("password-text", ""));
        assert!(is_atspi_password_role_or_label("password", ""));
        assert!(is_atspi_password_role_or_label("entry", "请输入密码"));
        assert!(is_atspi_password_role_or_label("entry", "Digite sua senha"));
        assert!(is_atspi_password_role_or_label("text", "loginPassword"));
        assert!(is_atspi_password_role_or_label("combo-box", "Senha"));
        assert!(!is_atspi_password_role_or_label("entry", "Search messages"));
        assert!(!is_atspi_password_role_or_label("push button", "Password"));

        assert!(is_linux_password_prompt_window("gcr-prompter Gcr-prompter", "Unlock Keyring"));
        assert!(is_linux_password_prompt_window("polkit-gnome-authentication-agent-1", "Authenticate"));
        assert!(is_linux_password_prompt_window("pinentry-gtk-2", "PIN Entry"));
        assert!(is_linux_password_prompt_window("dialog", "Authentication Required"));
        assert!(is_linux_password_prompt_window("dialog", "Autenticação necessária"));
        assert!(!is_linux_password_prompt_window("Navigator firefox", "Authentication Required"));
        assert!(!is_linux_password_prompt_window("brave-browser Brave-browser", "Autenticação necessária"));
        assert!(!is_linux_password_prompt_window("kitty kitty", "sudo"));
    }

    #[test]
    fn macos_browser_bundle_id_classifier_covers_common_browsers() {
        assert!(super::is_macos_browser_bundle_id("com.apple.Safari"));
        assert!(super::is_macos_browser_bundle_id("com.google.Chrome"));
        assert!(super::is_macos_browser_bundle_id("com.microsoft.edgemac"));
        assert!(super::is_macos_browser_bundle_id("org.mozilla.firefox"));
        assert!(super::is_macos_browser_bundle_id("company.thebrowser.browser"));
        assert!(super::is_macos_browser_bundle_id("company.thebrowser.dia"));
        assert!(super::is_macos_browser_bundle_id("ai.perplexity.comet"));
        assert!(super::is_macos_browser_bundle_id("app.zen-browser.zen"));
        assert!(super::is_macos_browser_bundle_id("com.brave.browser"));
        assert!(super::is_macos_browser_bundle_id("com.tencent.qqbrowser"));
        assert!(super::is_macos_browser_bundle_id("com.alibaba.quark"));
        assert!(super::is_macos_browser_bundle_id("com.bytedance.doubao"));
        assert!(!super::is_macos_browser_bundle_id("com.apple.Notes"));
        assert!(!super::is_macos_browser_bundle_id("com.microsoft.Word"));
        assert!(!super::is_macos_browser_bundle_id("com.autodesk.AutoCAD"));
    }

    #[test]
    fn skips_cross_process_uia_during_games_except_browsers_and_embedded_web() {
        use super::should_skip_uia_for_game;

        // In-game 3D viewport -> skip cross-process UIA / MSAA / AX completely
        assert!(should_skip_uia_for_game(true, false, false));

        // Alt-Tabbed from game to browser during game_detect's grace window -> DO NOT skip
        assert!(!should_skip_uia_for_game(true, true, false));
        assert!(!should_skip_uia_for_game(true, true, true));

        // Embedded Chromium/WebView login inside game launcher (`Chrome_RenderWidgetHostHWND`) -> DO NOT skip
        assert!(!should_skip_uia_for_game(true, false, true));

        // No game active -> never skip regardless of browser / embedded-web flags
        assert!(!should_skip_uia_for_game(false, false, false));
        assert!(!should_skip_uia_for_game(false, true, false));
        assert!(!should_skip_uia_for_game(false, false, true));
        assert!(!should_skip_uia_for_game(false, true, true));
    }

    #[cfg(windows)]
    #[test]
    fn ths_login_latch_handles_popups_flickers_and_main_window_transition() {
        use std::time::{Duration, Instant};
        let mut latch = None;
        let t0 = Instant::now();
        let ths_pid = 4242;
        let own_pid = 9999;

        // Idle login dialog with no recent input does NOT trigger latch
        assert!(!super::win_impl::update_ths_login_latch(
            &mut latch,
            ths_pid,
            "happ.exe",
            "HwndWrapper[happ;;guid-1]",
            "同花顺远航版 - 登录",
            false,
            false,
            t0,
        ));
        assert!(latch.is_none());

        // Recent key/click on OSR login dialog triggers PID-bound latch
        assert!(super::win_impl::update_ths_login_latch(
            &mut latch,
            ths_pid,
            "happ.exe",
            "HwndWrapper[happ;;guid-1]",
            "同花顺远航版 - 登录",
            false,
            true,
            t0,
        ));
        assert!(latch.is_some());

        // Same-PID WPF account dropdown popup (empty title, different HWND/GUID) refreshes latch
        let t1 = t0 + Duration::from_secs(1);
        assert!(super::win_impl::update_ths_login_latch(
            &mut latch,
            ths_pid,
            "happ.exe",
            "HwndWrapper[happ;;guid-popup]",
            "",
            false,
            false,
            t1,
        ));

        // Accidental brief click on topmost KuroCat (< 1.8s debounce) holds latch steady
        let t2 = t1 + Duration::from_millis(800);
        assert!(super::win_impl::update_ths_login_latch(
            &mut latch,
            own_pid,
            "",
            "TAURI_WINDOW",
            "",
            false,
            false,
            t2,
        ));

        // Deliberate focus away beyond 1.8s releases latch cleanly (never stuck!)
        let t3 = t1 + Duration::from_millis(2000);
        assert!(!super::win_impl::update_ths_login_latch(
            &mut latch,
            own_pid,
            "",
            "TAURI_WINDOW",
            "",
            false,
            false,
            t3,
        ));
        assert!(latch.is_none());

        // Re-trigger latch, then transition to titled main trading window -> unlocks IMMEDIATELY!
        let t4 = t3 + Duration::from_millis(200);
        assert!(super::win_impl::update_ths_login_latch(
            &mut latch,
            ths_pid,
            "happ.exe",
            "HwndWrapper[happ;;guid-2]",
            "登录",
            false,
            true,
            t4,
        ));
        assert!(!super::win_impl::update_ths_login_latch(
            &mut latch,
            ths_pid,
            "happ.exe",
            "HwndWrapper[happ;;guid-main]",
            "同花顺远航版",
            false,
            true,
            t4 + Duration::from_millis(100),
        ));
        assert!(latch.is_none());
    }

    #[cfg(windows)]
    #[test]
    fn windows_own_process_focus_updates_fg_hwnd_and_clears_click_cache() {
        let browser_hwnd: isize = 0x1111;
        let kuro_hwnd: isize = 0x2222;
        let mut last_fg_hwnd: isize = browser_hwnd;

        // Staying in the same browser window preserves the cached OOPIF click coordinate.
        assert!(!super::win_impl::sync_fg_hwnd_for_click_cache(
            &mut last_fg_hwnd,
            browser_hwnd,
            false,
        ));
        assert_eq!(last_fg_hwnd, browser_hwnd);

        // Clicking KuroCat updates `last_fg_hwnd` and clears any stale click coordinate.
        assert!(super::win_impl::sync_fg_hwnd_for_click_cache(
            &mut last_fg_hwnd,
            kuro_hwnd,
            true,
        ));
        assert_eq!(last_fg_hwnd, kuro_hwnd);

        // Repeated own-process clicks/polls still clear the cached click coordinate.
        assert!(super::win_impl::sync_fg_hwnd_for_click_cache(
            &mut last_fg_hwnd,
            kuro_hwnd,
            true,
        ));
        assert_eq!(last_fg_hwnd, kuro_hwnd);

        // Returning to the original browser window sees the HWND transition and clears again.
        assert!(super::win_impl::sync_fg_hwnd_for_click_cache(
            &mut last_fg_hwnd,
            browser_hwnd,
            false,
        ));
        assert_eq!(last_fg_hwnd, browser_hwnd);
    }

    #[cfg(windows)]
    #[test]
    fn windows_classic_edit_es_password_and_em_probe_work_on_real_hwnds() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, GetWindowLongPtrW, SendMessageW, GWL_STYLE,
        };
        const ES_MULTILINE_STYLE: u32 = 0x0004;
        const ES_PASSWORD_STYLE: u32 = 0x0020;
        const EM_SETPASSWORDCHAR: u32 = 0x00CC;

        let class: Vec<u16> = "EDIT\0".encode_utf16().collect();
        let empty: Vec<u16> = "\0".encode_utf16().collect();
        let mut det = super::win_impl::UiaDetector::new().expect("init UIA");

        unsafe {
            // 1. Standard ES_PASSWORD edit control -> detected via style bit AND EM_GETPASSWORDCHAR
            let h_pwd = CreateWindowExW(
                0,
                class.as_ptr(),
                empty.as_ptr(),
                ES_PASSWORD_STYLE,
                0,
                0,
                200,
                28,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            );
            assert!(!h_pwd.is_null(), "CreateWindowExW(ES_PASSWORD) failed");
            let style_pwd = GetWindowLongPtrW(h_pwd, GWL_STYLE);
            assert_ne!(style_pwd & (ES_PASSWORD_STYLE as isize), 0);
            assert!(super::win_impl::test_probe_em_password_char(&mut det, h_pwd));
            let _ = DestroyWindow(h_pwd);

            // 2. Normal single-line Edit -> NOT password; after EM_SETPASSWORDCHAR('*') -> IS password!
            let h_plain = CreateWindowExW(
                0,
                class.as_ptr(),
                empty.as_ptr(),
                0,
                0,
                0,
                200,
                28,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            );
            assert!(!h_plain.is_null(), "CreateWindowExW(plain EDIT) failed");
            assert!(!super::win_impl::test_probe_em_password_char(&mut det, h_plain));
            let _ = DestroyWindow(h_plain);

            let h_custom_mask = CreateWindowExW(
                0,
                class.as_ptr(),
                empty.as_ptr(),
                0,
                0,
                0,
                200,
                28,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            );
            assert!(!h_custom_mask.is_null(), "CreateWindowExW(custom mask) failed");
            SendMessageW(h_custom_mask, EM_SETPASSWORDCHAR, '*' as usize, 0);
            assert!(super::win_impl::test_probe_em_password_char(
                &mut det,
                h_custom_mask
            ));
            let _ = DestroyWindow(h_custom_mask);

            // 3. Multiline Edit -> ES_MULTILINE bit set, never misclassified as password
            let h_multi = CreateWindowExW(
                0,
                class.as_ptr(),
                empty.as_ptr(),
                ES_MULTILINE_STYLE,
                0,
                0,
                200,
                120,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            );
            assert!(!h_multi.is_null(), "CreateWindowExW(multiline EDIT) failed");
            let style_multi = GetWindowLongPtrW(h_multi, GWL_STYLE);
            assert_ne!(style_multi & (ES_MULTILINE_STYLE as isize), 0);
            assert!(!super::win_impl::test_probe_em_password_char(&mut det, h_multi));
            let _ = DestroyWindow(h_multi);
        }
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "Launches local Chrome/Edge to verify real Windows UIA/MSAA web password detection"]
    fn live_windows_browsers_password_detection() {
        use std::path::Path;
        use std::process::Command;
        use std::time::Duration;
        use windows::Win32::UI::Accessibility::TreeScope_Descendants;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            EnumWindows, GetWindowTextW, IsWindowVisible,
        };

        let html_path = std::env::temp_dir().join("kurocat_live_pwd_test.html");
        let html = r#"<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>KuroCat Live Rust UIA Test</title></head><body>
          <input id="p1" type="password" autofocus />
          <input id="p2" type="password" placeholder="请输入密码" />
          <label for="p3">密码</label><input id="p3" type="password" />
          <input id="p4" type="text" placeholder="请输入账号密码" />
          <label for="p5">Account Password</label><input id="p5" type="text" />
          <input id="p6" type="text" aria-label="交易密码" />
          <iframe id="f7" style="width:400px;height:70px" srcdoc="<html><body><input id='p7' type='password' placeholder='iframe pwd' /></body></html>"></iframe>
          <div id="sh"></div>
          <input id="n1" type="search" placeholder="搜索密码管理器" />
          <input id="n2" type="text" placeholder="请输入账号或手机号" />
          <input id="n3" type="text" placeholder="请输入验证码" />
          <script>
            const sr = document.getElementById('sh').attachShadow({mode:'open'});
            sr.innerHTML = '<input id="p8" type="password" placeholder="shadow pwd" />';
          </script>
        </body></html>"#;
        std::fs::write(&html_path, html).expect("write temp test html");
        let url = format!("file:///{}", html_path.to_string_lossy().replace('\\', "/"));

        unsafe extern "system" fn find_test_win(
            hwnd: windows_sys::Win32::Foundation::HWND,
            lparam: isize,
        ) -> i32 {
            if IsWindowVisible(hwnd) != 0 {
                let mut buf = [0u16; 256];
                let len = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
                if len > 0 {
                    let title = String::from_utf16_lossy(&buf[..len as usize]);
                    if title.contains("KuroCat Live Rust UIA Test") {
                        *(lparam as *mut windows_sys::Win32::Foundation::HWND) = hwnd;
                        return 0;
                    }
                }
            }
            1
        }

        let browsers = [
            ("Chrome", r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
            ("Edge", r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
        ];
        let cases = [
            ("p1", true),
            ("p2", true),
            ("p3", true),
            ("p4", true),
            ("p5", true),
            ("p6", true),
            ("p7", true),
            ("p8", true),
            ("n1", false),
            ("n2", false),
            ("n3", false),
        ];

        let mut det = super::win_impl::UiaDetector::new().expect("init UIA");
        let mut tested = 0;

        for (label, exe) in browsers {
            if !Path::new(exe).exists() {
                continue;
            }
            tested += 1;
            let prof = std::env::temp_dir().join(format!("kurocat_live_prof_{}", label.to_lowercase()));
            let _ = std::fs::remove_dir_all(&prof);
            let child = Command::new(exe)
                .arg(format!("--user-data-dir={}", prof.display()))
                .arg("--no-first-run")
                .arg("--no-default-browser-check")
                .arg(format!("--app={}", url))
                .spawn()
                .expect("spawn browser");

            let mut win_hwnd: windows_sys::Win32::Foundation::HWND = std::ptr::null_mut();
            for _ in 0..30 {
                std::thread::sleep(Duration::from_millis(250));
                unsafe {
                    let _ = EnumWindows(Some(find_test_win), &mut win_hwnd as *mut _ as isize);
                }
                if !win_hwnd.is_null() {
                    break;
                }
            }
            assert!(!win_hwnd.is_null(), "{label} test window did not appear");
            std::thread::sleep(Duration::from_millis(500));

            // 1. Verify find_web_render_target_hwnd locates Chrome_RenderWidgetHostHWND & wakes it once!
            let wake_start = std::time::Instant::now();
            let (rwh, has_child) = super::win_impl::test_find_and_wake(&mut det, win_hwnd);
            assert!(has_child, "{label} should expose Chrome_RenderWidgetHostHWND child");
            assert!(!rwh.is_null(), "{label} rwh should be non-null");

            // 2. Poll until Blink finishes serializing the DOM accessibility tree (typically 100-500ms)
            //    and verify RootWebArea (Document) is classified as outer container (`leaf=false`) while
            //    all 11 web inputs (including iframe + Shadow DOM) classify with 100% accuracy!
            unsafe {
                let cond_p1 =
                    super::win_impl::test_uia_aid_cond(&det, "p1").expect("CreatePropertyCondition");
                let mut search_root = None;
                for _ in 0..16 {
                    std::thread::sleep(Duration::from_millis(150));
                    if let Ok(root) = super::win_impl::test_uia_root(&det, win_hwnd) {
                        if root.FindFirst(TreeScope_Descendants, &cond_p1).is_ok() {
                            search_root = Some(("win_hwnd", root));
                            break;
                        }
                    }
                    if let Ok(rwh_root) = super::win_impl::test_uia_root(&det, rwh) {
                        if rwh_root.FindFirst(TreeScope_Descendants, &cond_p1).is_ok() {
                            search_root = Some(("rwh", rwh_root));
                            break;
                        }
                    }
                }
                let Some((where_found, search_root)) = search_root else {
                    let _ = Command::new("taskkill")
                        .args(["/F", "/T", "/PID", &child.id().to_string()])
                        .output();
                    let _ = std::fs::remove_dir_all(&prof);
                    panic!("{label} p1 NOT found under win_hwnd OR rwh after wake!");
                };
                println!(
                    "[{label}] DOM woke via {where_found} in {}ms",
                    wake_start.elapsed().as_millis()
                );

                // Verify outer Document container returns (is_pwd=false, resolved_leaf=false)
                if let Ok(doc_cond) = super::win_impl::test_uia_aid_cond(&det, "RootWebArea") {
                    if let Ok(doc_el) = search_root.FindFirst(TreeScope_Descendants, &doc_cond) {
                        let (doc_pwd, doc_leaf) = det.inspect_uia_element(&doc_el, rwh);
                        println!("[{label}] RootWebArea(Document): got={doc_pwd} leaf={doc_leaf}");
                        assert!(!doc_pwd, "{label} RootWebArea must not be password");
                        assert!(!doc_leaf, "{label} RootWebArea(Document) must NOT be treated as leaf");
                    }
                }

                for (aid, expected) in cases {
                    let cond = super::win_impl::test_uia_aid_cond(&det, aid).expect("CreatePropertyCondition");
                    let el = search_root
                        .FindFirst(TreeScope_Descendants, &cond)
                        .unwrap_or_else(|e| panic!("{label} FindFirst({aid}) failed: {e:?}"));
                    let (got, resolved_leaf) = det.inspect_uia_element(&el, rwh);
                    println!("[{label}] #{aid}: expected={expected} got={got} leaf={resolved_leaf}");
                    assert!(resolved_leaf, "{label} #{aid} should resolve as leaf");
                    assert_eq!(got, expected, "{label} #{aid} mismatch");

                    // Also verify strict ElementFromPoint OOPIF rescue on native password inputs
                    // (#p1, #p7 iframe) and non-password negatives (#n1, #n2, #n3) + wrong PID guard!
                    if matches!(aid, "p1" | "p7" | "n1" | "n2" | "n3") {
                        if let Ok(rc) = el.CurrentBoundingRectangle() {
                            let cx = rc.left + (rc.right - rc.left) / 2;
                            let cy = rc.top + (rc.bottom - rc.top) / 2;
                            let mut win_pid: u32 = 0;
                            let _ = windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(
                                win_hwnd,
                                &mut win_pid,
                            );
                            let pt_got =
                                det.uia_point_is_password_in_window(win_hwnd, win_pid, cx, cy);
                            println!("[{label}] ElementFromPoint(#{aid} @ {cx},{cy}): got={pt_got} expected={expected}");
                            assert_eq!(pt_got, expected, "{label} ElementFromPoint(#{aid}) mismatch");
                            assert!(
                                !det.uia_point_is_password_in_window(win_hwnd, win_pid.wrapping_add(1), cx, cy),
                                "{label} ElementFromPoint must reject wrong PID"
                            );
                        }
                    }
                }
            }

            let _ = Command::new("taskkill")
                .args(["/F", "/T", "/PID", &child.id().to_string()])
                .output();
            let _ = std::fs::remove_dir_all(&prof);
        }

        let _ = std::fs::remove_file(&html_path);
        assert!(tested > 0, "Expected at least one browser installed on host");
    }

    #[test]
    fn macos_idle_ax_probe_pauses_on_same_app_and_resumes_immediately_on_input_or_switch() {
        use super::should_skip_idle_macos_ax_probe;
        use std::time::Duration;

        // App switch or unknown PID -> always probe immediately
        assert!(!should_skip_idle_macos_ax_probe(
            0,
            100,
            false,
            Duration::from_secs(60),
            false,
            false
        ));
        assert!(!should_skip_idle_macos_ax_probe(
            100,
            200,
            false,
            Duration::from_secs(60),
            false,
            false
        ));
        // Recent keyboard/click activity (< 1.5s) -> always probe immediately
        assert!(!should_skip_idle_macos_ax_probe(
            100,
            100,
            false,
            Duration::from_millis(100),
            true,
            true
        ));
        // Brief lull (1.5s..15s) on non-password app -> throttle to 1.5s
        assert!(should_skip_idle_macos_ax_probe(
            100,
            100,
            false,
            Duration::from_millis(1_499),
            false,
            true
        ));
        assert!(!should_skip_idle_macos_ax_probe(
            100,
            100,
            false,
            Duration::from_millis(1_500),
            false,
            true
        ));
        // Deep idle (>= 15s quiet) on same non-password app -> pause AX IPC indefinitely
        assert!(should_skip_idle_macos_ax_probe(
            100,
            100,
            false,
            Duration::from_secs(3600),
            false,
            false
        ));
        // Confirmed password field during idle -> still re-check every 2s so auto-closing prompts clear
        assert!(should_skip_idle_macos_ax_probe(
            100,
            100,
            true,
            Duration::from_millis(1_900),
            false,
            false
        ));
        assert!(!should_skip_idle_macos_ax_probe(
            100,
            100,
            true,
            Duration::from_secs(2),
            false,
            false
        ));
    }
}
