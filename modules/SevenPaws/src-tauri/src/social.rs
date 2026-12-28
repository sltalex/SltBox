use crate::config::app_data_dir;
use crate::{AppState, BROWSER_ARGS};
use serde_json::Value;
use std::io::Read;
use tauri::{AppHandle, Manager};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

fn has_active_visit(data: &Value, age: f64) -> bool {
    party_peer_count(data, age) > 0 || has_visit_role(data, age, false)
}

fn party_peer_count(data: &Value, age: f64) -> usize {
    if data["connected"] != true || !(0.0..20.0).contains(&age)
        || !data["party"]["id"].as_str().is_some_and(|id| !id.is_empty()) { return 0; }
    let Some(me) = data["me"]["user_id"].as_str().filter(|id| !id.is_empty()) else { return 0; };
    let members: std::collections::BTreeSet<_> = data["party"]["members"].as_array().into_iter().flatten()
        .filter_map(|m| m["user_id"].as_str().filter(|id| !id.is_empty())).collect();
    if members.contains(me) { members.len().saturating_sub(1).min(5) } else { 0 }
}

pub(crate) fn in_party() -> bool {
    let age = snapshot_age().map(|age| age.as_secs_f64()).unwrap_or(20.0);
    party_peer_count(&snapshot(), age) > 0
}

#[cfg(windows)]
fn party_wand_desktop(data: &Value, age: f64) -> bool {
    let wand = &data["wand"];
    let round = &wand["round"];
    !cfg!(feature = "win7") && party_peer_count(data, age) > 0 && round["mode"] == "party"
        && match (wand["server_ms"].as_u64(), round["ends_at"].as_u64()) {
            (Some(server_ms), Some(ends_at)) => server_ms as f64 / 1000.0 + age < ends_at as f64,
            _ => false,
        }
}

pub(crate) fn can_practice_wand() -> bool {
    let data = snapshot();
    let age = snapshot_age().map(|age| age.as_secs_f64()).unwrap_or(20.0);
    data["connected"] == true && data["wand"]["owned"] == true && data["wand"]["round"]["mode"] != "party"
        && data["party"].is_null() && !has_visit_role(&data, age, false) && !has_visit_role(&data, age, true)
}

fn has_visit_role(data: &Value, age: f64, incoming_only: bool) -> bool {
    if data["connected"] != true || !(0.0..20.0).contains(&age) { return false; }
    let me = data["me"]["user_id"].as_str().unwrap_or("");
    let Some(server_time) = data["server_time"].as_f64().filter(|t| t.is_finite() && *t > 0.0) else { return false; };
    !me.is_empty() && data["sessions"].as_array().into_iter().flatten().any(|session| {
        session["kind"] == "visit" && session["status"] == "active"
            && session["id"].as_str().is_some_and(|id| !id.is_empty())
            && session["expires_at"].as_f64().is_some_and(|t| t.is_finite() && t > server_time + age)
            && (session["sender"].as_str() == Some(me) || session["recipient"].as_str() == Some(me))
            && (!incoming_only || session["recipient"].as_str() == Some(me))
            && session["sender"].as_str().is_some_and(|s| !s.is_empty())
            && session["recipient"].as_str().is_some_and(|s| !s.is_empty())
            && session["sender"] != session["recipient"]
    })
}

fn valid_activity(activity: &Value) -> bool {
    let Some(object) = activity.as_object() else { return false; };
    object.len() == 4 && object.keys().all(|key| ["epoch", "seq", "typing", "mouse"].contains(&key.as_str()))
        && activity["epoch"].as_str().is_some_and(|epoch| epoch.len() == 32 && epoch.bytes().all(|c| c.is_ascii_hexdigit()))
        && activity["seq"].as_u64().is_some_and(|seq| seq <= 9_007_199_254_740_991)
        && activity["typing"].as_u64().is_some_and(|count| count <= 8)
        && activity["mouse"].as_u64().is_some_and(|count| count <= 4)
}

#[tauri::command]
pub fn set_social_activity(window: tauri::WebviewWindow, activity: Value) -> Result<(), String> {
    if crate::runtime::paused() { return Err("小猫已暂停。".into()); }
    if window.label() != "main" || std::env::var_os("DESKBOX_SEVENPAWS_HOME").is_none() {
        return Err("只能由 Box 的本机小猫同步动作。".into());
    }
    if !valid_activity(&activity) { return Err("动作信号无效。".into()); }
    let data = snapshot();
    let age = snapshot_age().map(|age| age.as_secs_f64()).unwrap_or(20.0);
    if age >= 5.0 || data["capabilities"]["visit_input"] != true || !has_active_visit(&data, age) {
        return Err("当前没有可同步的聚会。".into());
    }
    let updated = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?.as_secs();
    let record = serde_json::json!({"user_id":data["me"]["user_id"],"activity":activity,"updated_at":updated});
    let root = app_data_dir();
    crate::config::atomic_json_write(&root.join("input-activity.json"), &record.to_string())
}
fn snapshot_age() -> Option<Duration> {
    let path = app_data_dir().join("social.json");
    std::fs::metadata(path).and_then(|m| m.modified()).ok()
        .and_then(|t| SystemTime::now().duration_since(t).ok())
}

fn snapshot() -> Value {
    let path = app_data_dir().join("social.json");
    if !snapshot_age().is_some_and(|age| age.as_secs() < 20) {
        return serde_json::json!({"connected":false,"message":"正在等待 Box 同步…"});
    }
    std::fs::read(path).ok().and_then(|s| serde_json::from_slice(&s).ok())
        .unwrap_or_else(|| serde_json::json!({"connected":false,"message":"正在同步…"}))
}

fn incoming_visitor_count(data: &Value, snapshot_age_seconds: f64) -> usize {
    let party = party_peer_count(data, snapshot_age_seconds);
    if party > 0 { return party; }
    if !has_visit_role(data, snapshot_age_seconds, true) { return 0; }
    let me = data["me"]["user_id"].as_str().unwrap_or("");
    let mut peers = std::collections::BTreeSet::new();
    if let Some(roster) = data["visit_roster"].as_array() {
        for profile in roster {
            if let Some(id) = profile["user_id"].as_str().filter(|id| !id.is_empty() && *id != me) { peers.insert(id); }
        }
    } else {
        let now = data["server_time"].as_f64().unwrap_or(0.0) + snapshot_age_seconds;
        for session in data["sessions"].as_array().into_iter().flatten() {
            if session["kind"] != "visit" || session["status"] != "active" || session["expires_at"].as_f64().unwrap_or(0.0) <= now { continue; }
            let sender = session["sender"].as_str().unwrap_or("");
            let recipient = session["recipient"].as_str().unwrap_or("");
            let id = if sender == me { recipient } else if recipient == me { sender } else { "" };
            if !id.is_empty() && id != me && session["id"].as_str().is_some_and(|id| !id.is_empty()) { peers.insert(id); }
        }
    }
    peers.len().min(5)
}

fn incoming_visit_key(data: &Value, snapshot_age_seconds: f64) -> String {
    if incoming_visitor_count(data, snapshot_age_seconds) == 0 { return String::new(); }
    if party_peer_count(data, snapshot_age_seconds) > 0 {
        return format!("{}:party:{}", data["me"]["user_id"].as_str().unwrap_or(""), data["party"]["id"].as_str().unwrap_or(""));
    }
    format!("{}:visitors", data["me"]["user_id"].as_str().unwrap_or(""))
}

fn visit_width(visitor_count: usize) -> f64 {
    1600.0 + visitor_count.clamp(1, 5).saturating_sub(1) as f64 * 120.0
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct VisitBounds { x: i32, y: i32, width: u32, height: u32 }

fn visit_bounds(anchor: VisitBounds, work: VisitBounds, scale: f64, dpi: f64, visitor_count: usize) -> VisitBounds {
    let scale = scale.clamp(crate::config::MIN_SCALE, crate::config::MAX_SCALE);
    let desired_width = visit_width(visitor_count) * scale * dpi;
    let desired_height = 480.0 * scale * dpi;
    let fit = (work.width as f64 / desired_width)
        .min(work.height as f64 / desired_height).min(1.0);
    let width = (desired_width * fit).round().max(1.0) as u32;
    let height = (desired_height * fit).round().max(1.0) as u32;
    let x = anchor.x as i64 + (anchor.width as i64 - width as i64) / 2;
    let y = anchor.y as i64 + anchor.height as i64 - height as i64;
    VisitBounds {
        x: x.clamp(work.x as i64, work.x as i64 + work.width.saturating_sub(width) as i64) as i32,
        y: y.clamp(work.y as i64, work.y as i64 + work.height.saturating_sub(height) as i64) as i32,
        width, height,
    }
}

fn position_visit(app: &AppHandle, guest: &tauri::WebviewWindow, visitor_count: usize) {
    if app.state::<AppState>().dragging.load(std::sync::atomic::Ordering::Relaxed) { return; }
    let Some(main) = app.get_webview_window("main") else { return; };
    let (Ok(position), Ok(size)) = (main.outer_position(), main.outer_size()) else { return; };
    let monitor = main.current_monitor().ok().flatten()
        .or_else(|| app.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else { return; };
    let work = monitor.work_area();
    let settings = app.state::<AppState>().settings.lock().unwrap().clone();
    let bounds = visit_bounds(
        VisitBounds { x: position.x, y: position.y, width: size.width, height: size.height },
        VisitBounds { x: work.position.x, y: work.position.y, width: work.size.width, height: work.size.height },
        settings.scale, monitor.scale_factor(), visitor_count,
    );
    if guest.outer_size().ok() != Some(tauri::PhysicalSize::new(bounds.width, bounds.height)) {
        let _ = guest.set_size(tauri::PhysicalSize::new(bounds.width, bounds.height));
    }
    if guest.outer_position().ok() != Some(tauri::PhysicalPosition::new(bounds.x, bounds.y)) {
        let _ = guest.set_position(tauri::PhysicalPosition::new(bounds.x, bounds.y));
    }
}

fn present_visit(guest: &tauri::WebviewWindow, always_on_top: bool, desktop_only: bool) {
    #[cfg(windows)]
    let _ = guest.set_focusable(!desktop_only);
    let topmost = always_on_top && !desktop_only;
    if guest.is_always_on_top().ok() != Some(topmost) {
        let _ = guest.set_always_on_top(topmost);
    }
    #[cfg(windows)]
    if desktop_only {
        if !crate::windows_zorder::place_party_on_desktop(guest) { let _ = guest.hide(); }
        return;
    }
    if guest.is_visible().ok() != Some(true) { let _ = guest.show(); }
    #[cfg(windows)]
    crate::windows_zorder::restore_visit_z_order(guest, topmost);
}

#[tauri::command]
pub fn get_social(window: tauri::WebviewWindow) -> Value {
    let mut state = snapshot();
    if window.label() == "main" && std::env::var_os("DESKBOX_SEVENPAWS_HOME").is_some() {
        let path = app_data_dir().join("settings-notices.json");
        let mut bytes = Vec::new();
        if let Ok(file) = std::fs::File::open(path) {
            if file.take(32_769).read_to_end(&mut bytes).is_ok() && bytes.len() <= 32_768 {
                if let Ok(mut data) = serde_json::from_slice::<Value>(&bytes) {
                    if let (Some(state), Some(items)) = (state.as_object_mut(), data.get_mut("items")) {
                        state.insert("settings_notices".to_owned(), items.take());
                    }
                }
            }
        }
    }
    state
}

#[tauri::command]
pub fn get_wand_portrait_request(window: tauri::WebviewWindow, previous: String) -> Option<Value> {
    if window.label() != "main" || !crate::is_deskbox_managed() { return None; }
    let file = std::fs::File::open(app_data_dir().join("wand-portraits.request.json")).ok()?;
    if file.metadata().ok()?.modified().ok()?.elapsed().ok()? >= Duration::from_secs(15) { return None; }
    let mut bytes = Vec::new();
    file.take(26 * 1024 * 1024).read_to_end(&mut bytes).ok()?;
    let request: Value = serde_json::from_slice(&bytes).ok()?;
    let id = request["id"].as_str()?;
    if id == previous || id.len() != 32 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) { return None; }
    Some(request)
}

#[tauri::command]
pub fn save_wand_portraits(window: tauri::WebviewWindow, reply: Value) -> Result<(), String> {
    let request = get_wand_portrait_request(window, String::new()).ok_or("领奖台预览请求已结束。")?;
    if request["id"] != reply["id"] { return Err("领奖台预览请求已更新。".into()); }
    let data = reply.to_string();
    if data.len() > 768 * 1024 { return Err("领奖台预览过大。".into()); }
    crate::config::atomic_json_write(&app_data_dir().join("wand-portraits.reply.json"), &data)
}

pub(crate) fn update_guest_hit_test(app: &AppHandle) {
    let Some(win) = app.get_webview_window("guest") else { return; };
    let (Some((cx, cy)), Ok(position), Ok(size)) = (crate::cursor_pos_for(&win), win.outer_position(), win.outer_size()) else { return; };
    let state = app.state::<AppState>();
    let locked = state.settings.lock().map(|s| s.click_through_locked).unwrap_or(false)
        && !crate::input_hook::is_alt_pressed();
    let rx = (cx - position.x as f64) / size.width.max(1) as f64;
    let ry = (cy - position.y as f64) / size.height.max(1) as f64;
    let over = state.dragging.load(std::sync::atomic::Ordering::Relaxed) || (!locked && state.guest_hit_regions.lock().map(|regions| regions.iter()
        .any(|[x,y,w,h]| rx >= *x && rx <= x+w && ry >= *y && ry <= y+h)).unwrap_or(false));
    let _ = win.set_ignore_cursor_events(!over);
}

#[tauri::command]
pub fn submit_social(window: tauri::WebviewWindow, command: Value) -> Result<(), String> {
    if command["action"] == "party_interact" && (window.label() != "guest" || crate::runtime::paused()) {
        return Err("聚会状态已变化，请重试。".into());
    }
    queue_social_command(command)
}

pub(crate) fn queue_social_command(command: Value) -> Result<(), String> {
    if std::env::var_os("DESKBOX_SEVENPAWS_HOME").is_none() { return Err("请从 Box 启动小猫。".into()); }
    let id = command["operation_id"].as_str().ok_or("操作编号无效。")?;
    if id.len()!=32 || !id.bytes().all(|c| c.is_ascii_hexdigit()) { return Err("操作编号无效。".into()); }
    let current = snapshot();
    if current["connected"] != true { return Err("请先登录并等待服务连接。".into()); }
    if command["action"] == "party_interact" && (current["capabilities"]["party_interactions"] != true
        || command["party"].as_str().is_none() || current["party"]["id"] != command["party"]) {
        return Err("聚会状态已变化，请重试。".into());
    }
    let data = serde_json::to_vec(&command).map_err(|e|e.to_string())?;
    if data.len()>32768 { return Err("请求过大。".into()); }
    let dir = app_data_dir().join("social-commands");
    std::fs::create_dir_all(&dir).map_err(|e|e.to_string())?;
    let queued = std::fs::read_dir(&dir).map_err(|e|e.to_string())?.filter_map(Result::ok)
        .filter(|entry| entry.path().extension().is_some_and(|extension| extension == "json")).count();
    if queued >= 32 { return Err("请等待之前的操作完成。".into()); }
    let prefix = match command["action"].as_str() {
        Some("feed_fish") => "desktop-feed-",
        Some("party_interact") => "desktop-party-",
        _ => "",
    };
    let temp = dir.join(format!("{id}.tmp"));
    std::fs::write(&temp, data).map_err(|e|e.to_string())?;
    let result = std::fs::rename(&temp, dir.join(format!("{prefix}{id}.json")));
    if result.is_err() { let _ = std::fs::remove_file(temp); }
    result.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn submit_wand_pounce(window: tauri::WebviewWindow, command: Value) -> Result<Value, String> {
    if !matches!(window.label(), "main" | "guest") || cfg!(feature = "win7") || !crate::is_deskbox_managed() || crate::runtime::paused() {
        return Err("当前无法扑抓。".into());
    }
    let state = snapshot();
    if window.label() == "guest" && state["wand"]["round"]["mode"] != "party" {
        return Err("聚会逗猫棒尚未开始。".into());
    }
    if state["connected"] != true || state["wand"]["round"]["id"].as_str() != command["round"].as_str()
        || command["round"].as_str().is_none() {
        return Err("赛事状态已更新，请等待下一次机会。".into());
    }
    let data = command.to_string();
    if data.len() > 512 { return Err("扑抓参数无效。".into()); }
    let dir = app_data_dir().join("wand-pounces");
    tauri::async_runtime::spawn_blocking(move || {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|error| error.to_string())?.as_nanos();
        let base = format!("{now:032x}");
        let request = dir.join(format!("{base}.request.json"));
        let reply = dir.join(format!("{base}.reply.json"));
        std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
        crate::config::atomic_json_write(&request, &data)?;
        let start = std::time::Instant::now();
        while start.elapsed() < Duration::from_secs(3) {
            if let Ok(data) = std::fs::read(&reply) {
                let _ = std::fs::remove_file(&reply);
                let payload: Value = serde_json::from_slice(&data).map_err(|error| error.to_string())?;
                if let Some(error) = payload["error"].as_str() { return Err(error.to_owned()); }
                return Ok(payload);
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        let _ = std::fs::remove_file(request);
        Err("正在等待扑抓判定，请查看本局分数。".into())
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn open_social(app: AppHandle) -> Result<(),String> {
    if std::env::var_os("DESKBOX_SEVENPAWS_HOME").is_some() {
        let timestamp = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?.as_secs();
        crate::settings_navigation::request_box_settings(&app_data_dir(),timestamp)?;
        return Ok(());
    }
    if let Some(win)=app.get_webview_window("social") { let _=win.show(); let _=win.set_focus(); return Ok(()); }
    tauri::WebviewWindowBuilder::new(&app,"social",tauri::WebviewUrl::App("social.html".into()))
        .title("Box · 猫咪互动").inner_size(620.0,680.0).min_inner_size(440.0,460.0)
        .additional_browser_args(BROWSER_ARGS).build().map_err(|e|e.to_string())?;
    Ok(())
}

pub fn start(app: AppHandle) {
    if std::env::var_os("DESKBOX_SEVENPAWS_HOME").is_none() { return; }
    std::thread::spawn(move || {
        let mut active = String::new();
        loop {
            std::thread::sleep(Duration::from_secs(1));
            let data=snapshot();
            let age = snapshot_age().map(|age| age.as_secs_f64()).unwrap_or(20.0);
            crate::desktop_pickups::update(&app,&data,age);
            if !has_active_visit(&data, age) { let _ = std::fs::remove_file(app_data_dir().join("input-activity.json")); }
            let visitor_count = incoming_visitor_count(&data, age);
            let id = incoming_visit_key(&data, age);
            #[cfg(windows)]
            let desktop_only = party_wand_desktop(&data, age);
            #[cfg(not(windows))]
            let desktop_only = false;
            let settings = app.state::<AppState>().settings.lock().unwrap().clone();
            if id != active || (!id.is_empty() && app.get_webview_window("guest").is_none()) {
                if let Some(win)=app.get_webview_window("guest") { let _=win.destroy(); }
                app.state::<AppState>().guest_hit_regions.lock().unwrap().clear();
                active.clear();
                if !id.is_empty() {
                    let built=tauri::WebviewWindowBuilder::new(&app,"guest",tauri::WebviewUrl::App("index.html?guest=1".into()))
                        .title("小猫聚会").inner_size(visit_width(visitor_count)*settings.scale,480.0*settings.scale)
                        .decorations(false).transparent(true).shadow(false).resizable(false)
                        .focused(false).focusable(!desktop_only).always_on_top(settings.always_on_top && !desktop_only).skip_taskbar(true)
                        .additional_browser_args(BROWSER_ARGS).visible(false).build();
                    if let Ok(win)=built {
                        let _=win.set_ignore_cursor_events(true);
                        #[cfg(windows)]
                        {
                            crate::windows_zorder::hide_from_taskbar(&win);
                            let owner = app.clone();
                            let _ = app.run_on_main_thread(move || crate::windows_zorder::keep_visible_on_desktop(&owner));
                        }
                        active=id;
                    }
                }
            }
            if let Some(guest) = app.get_webview_window("guest") {
                position_visit(&app, &guest, visitor_count);
                let always_on_top = settings.always_on_top;
                let _ = app.run_on_main_thread(move || present_visit(&guest, always_on_top, desktop_only));
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn active_visit() -> Value {
        json!({"connected":true,"server_time":1000,"me":{"user_id":"host"},"sessions":[
            {"id":"visit-1","kind":"visit","status":"active","sender":"friend-1","recipient":"host","expires_at":1010}
        ]})
    }

    #[test]
    fn party_window_is_shared_by_all_online_members_and_removed_at_snapshot_expiry() {
        let mut data = json!({"connected":true,"me":{"user_id":"a"},"party":{
            "id":"room-1","members":[{"user_id":"a"},{"user_id":"b"},{"user_id":"c"}]}});
        assert_eq!(party_peer_count(&data,0.0),2);
        assert_eq!(incoming_visit_key(&data,0.0),"a:party:room-1");
        assert!(has_active_visit(&data,0.0));
        data["me"]["user_id"]=json!("b");
        assert_eq!(incoming_visit_key(&data,0.0),"b:party:room-1");
        data["me"]["user_id"]=json!("outside");
        assert_eq!(party_peer_count(&data,0.0),0);
        data["me"]["user_id"]=json!("a");
        assert_eq!(party_peer_count(&data,20.0),0);
        data["connected"]=json!(false);
        assert!(incoming_visit_key(&data,0.0).is_empty());
    }

    #[cfg(all(windows, not(feature = "win7")))]
    #[test]
    fn desktop_only_spans_party_countdown_and_game_until_server_end() {
        let mut data = json!({"connected":true,"me":{"user_id":"a"},"party":{
            "id":"room-1","members":[{"user_id":"a"},{"user_id":"b"}]},
            "wand":{"server_ms":3599000,"round":{"id":"round-1","mode":"party","starts_at":3600,"ends_at":3900}}});
        assert!(party_wand_desktop(&data, 0.0));
        assert!(party_wand_desktop(&data, 1.0));
        assert!(!party_wand_desktop(&data, 20.0));
        data["wand"]["server_ms"] = json!(3899999);
        assert!(party_wand_desktop(&data, 0.0));
        assert!(!party_wand_desktop(&data, 0.001));
        data["wand"]["round"]["mode"] = json!("practice");
        assert!(!party_wand_desktop(&data, 0.0));
    }

    #[test]
    fn anonymous_activity_rejects_input_content_and_invalid_counts() {
        let activity = json!({"epoch":"0123456789abcdef0123456789abcdef","seq":2,"typing":8,"mouse":4});
        assert!(valid_activity(&activity));
        for (field, value) in [("epoch", json!("short")), ("seq", json!(-1)), ("seq", json!(9007199254740992u64)),
            ("typing", json!(9)), ("typing", json!(1.5)), ("mouse", json!(-1)), ("mouse", json!(5))] {
            let mut invalid = activity.clone(); invalid[field] = value;
            assert!(!valid_activity(&invalid), "invalid {field}");
        }
        for field in ["code", "text", "nx", "ny", "button"] {
            let mut invalid = activity.clone(); invalid[field] = json!("private");
            assert!(!valid_activity(&invalid));
        }
        for field in ["epoch", "seq", "typing", "mouse"] {
            let mut invalid = activity.clone(); invalid.as_object_mut().unwrap().remove(field);
            assert!(!valid_activity(&invalid));
        }
    }

    #[test]
    fn activity_only_uses_current_incoming_or_outgoing_visits() {
        let mut data = active_visit();
        assert!(has_active_visit(&data, 0.0));
        assert!(!has_active_visit(&data, 20.0));
        assert!(!has_active_visit(&data, f64::NAN));
        data["sessions"][0]["expires_at"] = json!(1002);
        assert!(!has_active_visit(&data, 2.0));
        data["sessions"][0]["expires_at"] = json!(1010);
        data["me"]["user_id"] = json!("friend-1");
        assert!(has_active_visit(&data, 0.0));
        data["me"]["user_id"] = json!("stranger");
        assert!(!has_active_visit(&data, 0.0));
        data["me"]["user_id"] = json!("host");
        data["sessions"][0]["kind"] = json!("focus");
        assert!(!has_active_visit(&data, 0.0));
        data["sessions"][0]["kind"] = json!("visit");
        data["connected"] = json!(false);
        assert!(!has_active_visit(&data, 0.0));
    }

    #[test]
    fn only_a_current_incoming_visit_creates_a_scene() {
        let data = active_visit();
        assert_eq!(incoming_visit_key(&data, 0.0), "host:visitors");
        assert_eq!(incoming_visit_key(&data, 9.0), "host:visitors");
        assert!(incoming_visit_key(&data, 10.0).is_empty());
        assert!(incoming_visit_key(&data, 20.0).is_empty());
        for field in ["connected", "server_time", "me"] {
            let mut invalid = data.clone(); invalid[field] = Value::Null;
            assert!(incoming_visit_key(&invalid, 0.0).is_empty());
        }
        for (field, value) in [("kind", "focus"), ("status", "invited"), ("recipient", "someone-else"), ("id", "")] {
            let mut invalid = data.clone(); invalid["sessions"][0][field] = json!(value);
            assert!(incoming_visit_key(&invalid, 0.0).is_empty());
        }
    }

    #[test]
    fn account_switch_changes_the_window_identity() {
        let mut data = active_visit();
        data["me"]["user_id"] = json!("other");
        data["sessions"][0]["recipient"] = json!("other");
        assert_eq!(incoming_visit_key(&data, 0.0), "other:visitors");
    }

    #[test]
    fn outgoing_visit_shares_activity_without_creating_a_local_scene() {
        let mut data = active_visit();
        data["visit_roster"] = json!([{"user_id":"host"},{"user_id":"friend-1"}]);
        assert_eq!(incoming_visitor_count(&data, 0.0), 1);
        data["me"]["user_id"] = json!("friend-1");
        assert!(has_active_visit(&data, 0.0));
        assert_eq!(incoming_visitor_count(&data, 0.0), 0);
        assert!(incoming_visit_key(&data, 0.0).is_empty());
        assert!(!has_active_visit(&data, 10.0));
    }

    #[test]
    fn scene_fits_negative_monitor_coordinates_and_small_work_areas() {
        let work = VisitBounds { x:-1280, y:-100, width:1280, height:720 };
        let anchor = VisitBounds { x:-1600, y:550, width:660, height:480 };
        let bounds = visit_bounds(anchor, work, 1.5, 2.0, 5);
        assert!(bounds.x >= work.x && bounds.y >= work.y);
        assert!(bounds.x as i64 + bounds.width as i64 <= work.x as i64 + work.width as i64);
        assert!(bounds.y as i64 + bounds.height as i64 <= work.y as i64 + work.height as i64);
        assert!(bounds.width > bounds.height);
    }

    #[test]
    fn visitors_share_a_stable_window_until_the_last_one_leaves() {
        let mut data = active_visit();
        let mut second = data["sessions"][0].clone();
        second["id"] = json!("visit-2"); second["sender"] = json!("friend-2"); second["expires_at"] = json!(1020);
        data["sessions"].as_array_mut().unwrap().push(second.clone());
        assert_eq!(incoming_visitor_count(&data, 0.0), 2);
        assert_eq!(incoming_visit_key(&data, 0.0), "host:visitors");
        data["sessions"].as_array_mut().unwrap().push(second);
        assert_eq!(incoming_visitor_count(&data, 0.0), 2);
        data["sessions"][0]["status"] = json!("ended");
        assert_eq!(incoming_visitor_count(&data, 0.0), 1);
        assert_eq!(incoming_visit_key(&data, 0.0), "host:visitors");
        assert_eq!(incoming_visitor_count(&data, 19.0), 1);
        data["sessions"] = json!([]);
        assert!(incoming_visit_key(&data, 0.0).is_empty());
    }

    #[test]
    fn visitor_count_is_bounded_and_larger_groups_get_more_space() {
        let mut data = active_visit();
        for index in 2..=8 {
            let mut session = data["sessions"][0].clone();
            session["id"] = json!(format!("visit-{index}"));
            session["sender"] = json!(format!("friend-{index}"));
            data["sessions"].as_array_mut().unwrap().push(session);
        }
        assert_eq!(incoming_visitor_count(&data, 0.0), 5);
        assert_eq!(visit_width(1), 1600.0);
        assert_eq!(visit_width(5), 2080.0);
        assert_eq!(visit_width(9), 2080.0);
        let work = VisitBounds { x: 0, y: 0, width: 1920, height: 1080 };
        let anchor = VisitBounds { x: 500, y: 500, width: 396, height: 372 };
        assert!(visit_bounds(anchor, work, 0.6, 1.0, 5).width > visit_bounds(anchor, work, 0.6, 1.0, 1).width);
    }
}
