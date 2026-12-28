use crate::config::{app_data_dir, atomic_json_write};
use serde_json::Value;
use std::sync::{atomic::{AtomicU64, Ordering}, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, WebviewWindow};

pub(crate) fn show_window(app: &AppHandle) {
    if !crate::is_deskbox_managed() { return; }
    static CREATE: Mutex<()> = Mutex::new(());
    let app = app.clone();
    std::thread::spawn(move || {
        let Ok(_guard) = CREATE.try_lock() else { return; };
        let window = app.get_webview_window("sketch").map_or_else(
            || tauri::WebviewWindowBuilder::new(&app, "sketch", tauri::WebviewUrl::App("sketch.html".into()))
                .title("喵咪 · 你比划我猜").inner_size(760.0, 720.0).min_inner_size(430.0, 480.0)
                .additional_browser_args(crate::BROWSER_ARGS).build(),
            Ok,
        );
        match window {
            Ok(window) => { let _ = window.show(); let _ = window.set_focus(); }
            Err(error) => eprintln!("failed to open sketch relay window: {error}"),
        }
    });
}

#[tauri::command]
pub fn open_sketch_relay(app: AppHandle, window: WebviewWindow) {
    if window.label() == "main" { show_window(&app); }
}

#[tauri::command]
pub fn sketch_notice(window: WebviewWindow) -> Option<Value> {
    if window.label() != "main" || !crate::is_deskbox_managed() { return None; }
    let path = app_data_dir().join("sketch-notice.json");
    let age = std::fs::metadata(&path).ok()?.modified().ok()?.elapsed().ok()?;
    if age > Duration::from_secs(40) { return None; }
    let mut state: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    state["age"] = serde_json::json!(age.as_secs_f64());
    Some(state)
}

#[tauri::command]
pub async fn sketch_request(window: WebviewWindow, command: Value) -> Result<Value, String> {
    if window.label() != "sketch" || !crate::is_deskbox_managed() {
        return Err("请从 Box 的小猫菜单打开接力。".into());
    }
    let data = command.to_string();
    if data.len() > 65536 || !matches!(command["action"].as_str(), Some("state" | "claim" | "draft" | "publish" | "guess" | "podium" | "result")) {
        return Err("你比划我猜请求无效。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        static SERIAL: AtomicU64 = AtomicU64::new(0);
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|error| error.to_string())?.as_secs();
        let id = format!("{now:016x}{:08x}{:08x}", std::process::id(), SERIAL.fetch_add(1, Ordering::Relaxed) as u32);
        let directory = app_data_dir().join("sketch-bridge");
        let request = directory.join(format!("{id}.request.json"));
        let reply = directory.join(format!("{id}.reply.json"));
        atomic_json_write(&request, &data)?;
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(16) {
            if let Ok(data) = std::fs::read(&reply) {
                let _ = std::fs::remove_file(&reply);
                return serde_json::from_slice(&data).map_err(|error| error.to_string());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = std::fs::remove_file(request);
        Err("暂未收到回执，可以重试同一操作。".into())
    }).await.map_err(|error| error.to_string())?
}
