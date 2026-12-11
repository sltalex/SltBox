use serde_json::{json, Value};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::WebviewWindow;

const MAX_OPERATION_BYTES: usize = 55_000;
static LAST_SEQUENCE: AtomicU64 = AtomicU64::new(0);

fn signed_in() -> bool {
    std::env::var("DESKBOX_SEVENPAWS_WATER_SYNC").as_deref() == Ok("1")
}

fn read_json(path: &Path, limit: u64) -> Option<Value> {
    use std::io::Read;
    let file = fs::File::open(path).ok()?;
    let mut data = Vec::new();
    file.take(limit + 1).read_to_end(&mut data).ok()?;
    if data.len() as u64 > limit { return None; }
    serde_json::from_slice(&data).ok()
}

#[tauri::command]
pub fn get_water_sync(window: WebviewWindow) -> Result<Value, String> {
    if !matches!(window.label(), "main" | "water") { return Err("无法打开饮水同步。".into()); }
    if !signed_in() { return Ok(json!({"signedIn":false})); }
    let root = crate::config::app_data_dir();
    let mut files: Vec<_> = fs::read_dir(root.join("water-outbox")).ok().into_iter().flatten()
        .filter_map(Result::ok).map(|entry| entry.path())
        .filter(|path| path.extension().and_then(|ext| ext.to_str()) == Some("json")).collect();
    files.sort_unstable();
    let pending: Vec<_> = files.into_iter().filter_map(|path| read_json(&path, MAX_OPERATION_BYTES as u64)).collect();
    let cloud = read_json(&root.join("water-cloud.json"), 2 * 1024 * 1024).unwrap_or(Value::Null);
    let ack = cloud["ack"].as_array();
    let pending: Vec<_> = pending.into_iter()
        .filter(|operation| !ack.is_some_and(|ids| ids.contains(&operation["id"]))).collect();
    Ok(json!({"signedIn":true, "cloud":cloud, "pending":pending}))
}

#[tauri::command]
pub fn set_water_ledger(window: WebviewWindow, request: Option<Value>) -> Result<(), String> {
    if window.label() != "water" || !signed_in() { return Err("请先登录 Box 再查询云端账本。".into()); }
    let path = crate::config::app_data_dir().join("water-ledger-request.json");
    crate::config::atomic_json_write(&path, &request.unwrap_or(Value::Null).to_string())
}

#[tauri::command]
pub fn queue_water_operation(window: WebviewWindow, operation: Value) -> Result<(), String> {
    if window.label() != "water" || !signed_in() { return Err("请先登录 Box 再同步饮水记录。".into()); }
    let id = operation["id"].as_str().filter(|id| id.len() == 32 &&
        id.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())).ok_or("饮水操作编号无效。")?;
    if !matches!(operation["kind"].as_str(), Some("prefs" | "seed" | "add" | "edit" | "remove" | "handle_nudge" |
        "clink")) {
        return Err("未知饮水操作。".into());
    }
    let json = operation.to_string();
    if json.len() > MAX_OPERATION_BYTES { return Err("饮水操作过大，请缩小范围。".into()); }
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_micros() as u64;
    let previous = LAST_SEQUENCE.fetch_update(Ordering::Relaxed, Ordering::Relaxed,
        |previous| Some(now.max(previous + 1))).unwrap_or(0);
    let root = crate::config::app_data_dir().join("water-outbox");
    crate::config::atomic_json_write(&root.join(format!("{:020}-{id}.json", now.max(previous + 1))), &json)
}
