//! Localhost OBS Browser Source HTTP + Server-Sent Events (SSE) server.
//!
//! Zero external crates, disabled by default (`obs_enabled: false`) with zero open ports,
//! zero threads, and a 1-nanosecond atomic fast-path when inactive or when no OBS client
//! is connected.

use crate::cats::all_cats;
use crate::AppState;
use serde::Serialize;
use serde_json::json;
use std::io::{BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Component, Path};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Manager};

const SSE_CLIENT_QUEUE_CAP: usize = 256;
const MAX_OBS_CONNS: usize = 32;
const MAX_OBS_SSE_CLIENTS: usize = 16;
const MAX_OBS_HEADER_COUNT: usize = 64;
const MAX_OBS_LINE_BYTES: usize = 8 * 1024;
const LOCAL_WHALE_ASSET: &str = "models/blue-fat-fish.glb";
const MAX_WHALE_BYTES: u64 = 24 * 1024 * 1024;
const OBS_HTML_CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

static ACTIVE_OBS_CONNS: AtomicUsize = AtomicUsize::new(0);

struct ObsConnGuard;

impl Drop for ObsConnGuard {
    fn drop(&mut self) {
        ACTIVE_OBS_CONNS.fetch_sub(1, Ordering::Relaxed);
    }
}

#[cfg(windows)]
fn fill_os_random(buf: &mut [u8]) -> bool {
    #[link(name = "advapi32")]
    extern "system" {
        fn SystemFunction036(random_buffer: *mut u8, random_buffer_length: u32) -> u8;
    }
    unsafe { SystemFunction036(buf.as_mut_ptr(), buf.len() as u32) != 0 }
}

#[cfg(not(windows))]
fn fill_os_random(buf: &mut [u8]) -> bool {
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(buf))
        .is_ok()
}

fn generate_obs_token() -> Option<String> {
    let mut bytes = [0u8; 16];
    if !fill_os_random(&mut bytes) {
        return None;
    }
    let mut out = String::with_capacity(32);
    const HEX: &[u8; 16] = b"0123456789abcdef";
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    Some(out)
}

fn inject_obs_token_meta(html_bytes: &[u8], token: &str) -> Vec<u8> {
    let meta = format!("<meta name=\"kuro-obs-token\" content=\"{token}\" />");
    let Ok(html) = std::str::from_utf8(html_bytes) else {
        return html_bytes.to_vec();
    };
    let lower = html.to_ascii_lowercase();
    if let Some(pos) = lower.find("<head>") {
        let insert_at = pos + "<head>".len();
        let mut out = String::with_capacity(html.len() + meta.len() + 1);
        out.push_str(&html[..insert_at]);
        out.push('\n');
        out.push_str(&meta);
        out.push_str(&html[insert_at..]);
        return out.into_bytes();
    }
    let mut out = String::with_capacity(html.len() + meta.len() + 1);
    out.push_str(&meta);
    out.push('\n');
    out.push_str(html);
    out.into_bytes()
}

fn extract_query_param<'a>(raw_path: &'a str, key: &str) -> Option<&'a str> {
    let (_, query) = raw_path.split_once('?')?;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key && !v.is_empty() {
                return Some(v);
            }
        }
    }
    None
}

fn has_valid_obs_token(raw_path: &str, header_token: Option<&str>, expected: &str) -> bool {
    if expected.is_empty() {
        return false;
    }
    if let Some(tok) = header_token {
        if crate::mcp::constant_time_eq(tok.trim().as_bytes(), expected.as_bytes()) {
            return true;
        }
    }
    if let Some(tok) = extract_query_param(raw_path, "token") {
        if crate::mcp::constant_time_eq(tok.trim().as_bytes(), expected.as_bytes()) {
            return true;
        }
    }
    false
}

// The optional personal model lives outside the application bundle.
fn local_whale_bytes(app: &AppHandle) -> Option<Vec<u8>> {
    let path = app.path().app_local_data_dir().ok()?.join(LOCAL_WHALE_ASSET);
    let file = std::fs::File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    if !(20..=MAX_WHALE_BYTES).contains(&size) {
        return None;
    }
    let mut bytes = Vec::with_capacity(size as usize);
    file.take(MAX_WHALE_BYTES + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() == size as usize && bytes.starts_with(b"glTF\x02\x00\x00\x00"))
        .then_some(bytes)
}

#[tauri::command]
pub async fn load_local_whale_avatar(app: AppHandle) -> tauri::ipc::Response {
    let bytes = tauri::async_runtime::spawn_blocking(move || local_whale_bytes(&app))
        .await
        .ok()
        .flatten()
        .unwrap_or_default();
    tauri::ipc::Response::new(bytes)
}

struct ObsServerControl {
    port: u16,
    running: Arc<AtomicBool>,
}

static OBS_CONTROL: OnceLock<Mutex<Option<ObsServerControl>>> = OnceLock::new();
static OBS_CLIENTS: OnceLock<Mutex<Vec<mpsc::SyncSender<String>>>> = OnceLock::new();
static OBS_CLIENT_COUNT: AtomicUsize = AtomicUsize::new(0);
static OBS_PRIVACY_ACTIVE: AtomicBool = AtomicBool::new(false);
static OBS_GAME_ACTIVE: AtomicBool = AtomicBool::new(false);
static OBS_TABLET_ACTIVE: AtomicBool = AtomicBool::new(false);
static OBS_GAMEPAD_ACTIVE: AtomicBool = AtomicBool::new(false);

fn control_slot() -> &'static Mutex<Option<ObsServerControl>> {
    OBS_CONTROL.get_or_init(|| Mutex::new(None))
}

fn clients_slot() -> &'static Mutex<Vec<mpsc::SyncSender<String>>> {
    OBS_CLIENTS.get_or_init(|| Mutex::new(Vec::new()))
}

struct ClientGuard;

impl Drop for ClientGuard {
    fn drop(&mut self) {
        OBS_CLIENT_COUNT.fetch_sub(1, Ordering::Relaxed);
    }
}

pub fn obs_url(port: u16) -> String {
    let p = if port == 0 { 27421 } else { port };
    format!("http://127.0.0.1:{}/obs", p)
}

pub fn set_privacy_active(active: bool) {
    OBS_PRIVACY_ACTIVE.store(active, Ordering::Relaxed);
    broadcast_raw("privacy", if active { "true" } else { "false" });
}

pub fn set_game_active(active: bool, payload_json: &str) {
    OBS_GAME_ACTIVE.store(active, Ordering::Relaxed);
    broadcast_raw("gameActive", payload_json);
}

pub fn set_tablet_active(active: bool, payload_json: &str) {
    OBS_TABLET_ACTIVE.store(active, Ordering::Relaxed);
    broadcast_raw("tabletActive", payload_json);
}

pub fn set_gamepad_state(active: bool, payload_json: &str) {
    OBS_GAMEPAD_ACTIVE.store(active, Ordering::Relaxed);
    broadcast_raw("gamepad", payload_json);
}

/// Non-blocking 1ns fast-path broadcast for high-frequency keyboard/mouse events.
pub fn broadcast_input<T: Serialize>(payload: &T) {
    if OBS_CLIENT_COUNT.load(Ordering::Relaxed) == 0 {
        return;
    }
    if let Ok(json_str) = serde_json::to_string(payload) {
        broadcast_raw("input", &json_str);
    }
}

/// Non-blocking 1ns fast-path broadcast for pet interactions & expressions (petting, taps, drags, hotkeys).
pub fn broadcast_pet_interaction(payload: &serde_json::Value) {
    if OBS_CLIENT_COUNT.load(Ordering::Relaxed) == 0 {
        return;
    }
    if let Ok(json_str) = serde_json::to_string(payload) {
        broadcast_raw("petInteraction", &json_str);
    }
}

/// Non-blocking broadcast for settings, cats, privacy, or arbitrary JSON payloads.
pub fn broadcast_raw(event_name: &str, json_data: &str) {
    if OBS_CLIENT_COUNT.load(Ordering::Relaxed) == 0 {
        return;
    }
    let frame = format_sse_frame(event_name, json_data);
    if let Ok(mut guard) = clients_slot().lock() {
        guard.retain(|tx| match tx.try_send(frame.clone()) {
            Ok(()) => true,
            // Drop oldest overflow safely without ever blocking input hooks
            Err(mpsc::TrySendError::Full(_)) => true,
            Err(mpsc::TrySendError::Disconnected(_)) => false,
        });
    }
}

fn format_sse_frame(event_name: &str, json_data: &str) -> String {
    let clean = json_data.replace('\r', "").replace('\n', " ");
    format!("event: {}\ndata: {}\n\n", event_name, clean)
}

fn build_state_snapshot_json(app: &AppHandle) -> String {
    let settings = app.state::<AppState>().settings.lock().unwrap().clone();
    let cats = all_cats();
    let privacy = OBS_PRIVACY_ACTIVE.load(Ordering::Relaxed);
    let game_active = OBS_GAME_ACTIVE.load(Ordering::Relaxed);
    let tablet_active = OBS_TABLET_ACTIVE.load(Ordering::Relaxed);
    let gamepad_active = OBS_GAMEPAD_ACTIVE.load(Ordering::Relaxed);
    let resolved_locale = crate::i18n::effective_locale(&settings.language);
    serde_json::to_string(&json!({
        "settings": settings,
        "resolvedLocale": resolved_locale,
        "cats": cats,
        "privacy": privacy,
        "gameActive": game_active,
        "tabletActive": tablet_active,
        "gamepadActive": gamepad_active,
    }))
    .unwrap_or_else(|_| "{}".to_string())
}

fn stop_locked(slot: &mut Option<ObsServerControl>) {
    if let Some(ctrl) = slot.take() {
        ctrl.running.store(false, Ordering::SeqCst);
        // Disconnect all active SSE clients immediately
        if let Ok(mut guard) = clients_slot().lock() {
            guard.clear();
        }
        // Wake the blocking TcpListener::accept() call so the port releases immediately
        let _ = TcpStream::connect_timeout(
            &format!("127.0.0.1:{}", ctrl.port).parse().unwrap(),
            Duration::from_millis(150),
        );
    }
}

/// Starts, stops, or restarts the local OBS Browser Source server to match `enabled` & `port`.
pub fn sync_obs_server(app: &AppHandle, enabled: bool, port: u16) {
    let actual_port = if port == 0 { 27421 } else { port };
    let mut slot = control_slot().lock().unwrap();

    if !enabled {
        stop_locked(&mut slot);
        return;
    }

    if let Some(existing) = slot.as_ref() {
        if existing.port == actual_port && existing.running.load(Ordering::Relaxed) {
            return;
        }
    }

    stop_locked(&mut slot);

    let Some(token_str) = generate_obs_token() else {
        eprintln!("[KuroCat OBS] Failed to generate CSPRNG session token; refusing to start server");
        return;
    };
    let session_token = Arc::new(token_str);

    let running = Arc::new(AtomicBool::new(true));
    let running_thread = running.clone();
    let app_handle = app.clone();

    let Ok(listener) = TcpListener::bind(("127.0.0.1", actual_port)) else {
        eprintln!("[KuroCat OBS] Failed to bind 127.0.0.1:{}", actual_port);
        return;
    };

    *slot = Some(ObsServerControl {
        port: actual_port,
        running,
    });
    drop(slot);

    std::thread::spawn(move || {
        for incoming in listener.incoming() {
            if !running_thread.load(Ordering::SeqCst) {
                break;
            }
            let Ok(stream) = incoming else {
                continue;
            };
            if !running_thread.load(Ordering::SeqCst) {
                break;
            }
            if ACTIVE_OBS_CONNS.fetch_add(1, Ordering::Relaxed) >= MAX_OBS_CONNS {
                ACTIVE_OBS_CONNS.fetch_sub(1, Ordering::Relaxed);
                continue;
            }
            let app_conn = app_handle.clone();
            let run_conn = running_thread.clone();
            let tok_conn = session_token.clone();
            std::thread::spawn(move || {
                let _guard = ObsConnGuard;
                handle_connection(stream, &app_conn, &run_conn, actual_port, &tok_conn);
            });
        }
    });
}

pub fn shutdown_obs_server() {
    let mut slot = control_slot().lock().unwrap();
    stop_locked(&mut slot);
}

fn sanitize_asset_path(raw_path: &str) -> Option<String> {
    let no_query = raw_path.split('?').next().unwrap_or("");
    let trimmed = no_query.trim_start_matches('/');
    if trimmed.is_empty() || trimmed == "obs" || trimmed == "obs/" {
        return Some("obs.html".to_string());
    }
    if trimmed.contains("..")
        || trimmed.contains('\\')
        || trimmed.contains('\0')
        || trimmed.contains(':')
        || trimmed.contains('%')
        || trimmed.chars().any(|c| c.is_control())
    {
        return None;
    }
    let mut saw_component = false;
    for comp in Path::new(trimmed).components() {
        match comp {
            Component::Normal(_) => saw_component = true,
            _ => return None,
        }
    }
    if !saw_component {
        return None;
    }
    Some(trimmed.to_string())
}

#[cfg(debug_assertions)]
fn guess_mime(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".html") {
        "text/html; charset=utf-8"
    } else if lower.ends_with(".js") || lower.ends_with(".mjs") {
        "application/javascript; charset=utf-8"
    } else if lower.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".json") {
        "application/json; charset=utf-8"
    } else if lower.ends_with(".ico") {
        "image/x-icon"
    } else {
        "application/octet-stream"
    }
}

fn load_asset(app: &AppHandle, rel_path: &str) -> Option<(Vec<u8>, String)> {
    let clean_rel = sanitize_asset_path(rel_path)?;
    if let Some(asset) = app.asset_resolver().get(clean_rel.clone()) {
        return Some((asset.bytes, asset.mime_type));
    }
    // Development-only fallback when running `cargo run` / `tauri dev` against built `../dist`.
    // Never compiled into release binaries, and strictly confined inside canonical `dist/`.
    #[cfg(debug_assertions)]
    {
        let dist_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("dist");
        if let Ok(canon_root) = std::fs::canonicalize(&dist_root) {
            let candidate = canon_root.join(&clean_rel);
            if let Ok(canon_file) = std::fs::canonicalize(&candidate) {
                if canon_file.starts_with(&canon_root) {
                    if let Ok(bytes) = std::fs::read(&canon_file) {
                        return Some((bytes, guess_mime(&clean_rel).to_string()));
                    }
                }
            }
        }
    }
    None
}

fn write_response_with_headers(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    cache_control: &str,
    extra_headers: &str,
    content_length: usize,
    body: &[u8],
) {
    let header = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: {}\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nCross-Origin-Resource-Policy: same-origin\r\n{}Connection: close\r\n\r\n",
        status,
        content_type,
        content_length,
        cache_control,
        extra_headers
    );
    let _ = stream.write_all(header.as_bytes());
    if !body.is_empty() {
        let _ = stream.write_all(body);
    }
    let _ = stream.flush();
}

fn write_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    cache_control: &str,
    body: &[u8],
) {
    write_response_with_headers(
        stream,
        status,
        content_type,
        cache_control,
        "",
        body.len(),
        body,
    );
}

#[derive(Debug, PartialEq, Eq)]
enum ObsRouteDecision {
    WhaleModel { is_head: bool },
    Events { is_head: bool },
    State { is_head: bool },
    Asset { rel: String, is_head: bool },
}

/// Parses and authorizes an incoming OBS HTTP request over `stream`.
/// Writes an immediate HTTP error response (400 / 403 / 405 / 431) and returns `None`
/// whenever Host/Origin/Sec-Fetch-Site/method/session-token/asset-path validation fails.
fn parse_and_authorize_obs_request(
    stream: &mut TcpStream,
    bound_port: u16,
    session_token: &str,
) -> Option<ObsRouteDecision> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut host: Option<String> = None;
    let mut duplicate_host = false;
    let mut origin: Option<String> = None;
    let mut sec_fetch_site: Option<String> = None;
    let mut header_token: Option<String> = None;

    let request_line = {
        let mut reader = BufReader::new(&*stream);
        let req = match crate::mcp::read_line_bounded(&mut reader, MAX_OBS_LINE_BYTES) {
            Ok(Some(line)) if !line.trim().is_empty() => line,
            _ => return None,
        };
        let mut header_count = 0usize;
        loop {
            if header_count >= MAX_OBS_HEADER_COUNT {
                drop(reader);
                write_response(
                    stream,
                    "431 Request Header Fields Too Large",
                    "text/plain; charset=utf-8",
                    "no-store",
                    b"Too Many Headers",
                );
                return None;
            }
            let line = match crate::mcp::read_line_bounded(&mut reader, MAX_OBS_LINE_BYTES) {
                Ok(Some(l)) => l,
                Ok(None) => break,
                Err("line_too_long") => {
                    drop(reader);
                    write_response(
                        stream,
                        "431 Request Header Fields Too Large",
                        "text/plain; charset=utf-8",
                        "no-store",
                        b"Header Too Long",
                    );
                    return None;
                }
                Err(_) => return None,
            };
            let trimmed = line.trim();
            if trimmed.is_empty() {
                break;
            }
            header_count += 1;
            if let Some((k, v)) = trimmed.split_once(':') {
                let val = v.trim();
                if k.eq_ignore_ascii_case("host") {
                    if host.is_some() {
                        duplicate_host = true;
                    } else {
                        host = Some(val.to_string());
                    }
                } else if k.eq_ignore_ascii_case("origin") {
                    origin = Some(val.to_string());
                } else if k.eq_ignore_ascii_case("sec-fetch-site") {
                    sec_fetch_site = Some(val.to_string());
                } else if k.eq_ignore_ascii_case("x-kuro-obs-token") {
                    header_token = Some(val.to_string());
                }
            }
        }
        req
    };

    // Reject cross-origin browser requests, cross-port localhost web calls, and DNS-rebinding attempts.
    if duplicate_host
        || !crate::mcp::validate_obs_request_headers(
            bound_port,
            host.as_deref(),
            origin.as_deref(),
            sec_fetch_site.as_deref(),
        )
    {
        write_response(
            stream,
            "403 Forbidden",
            "text/plain; charset=utf-8",
            "no-store",
            b"Forbidden",
        );
        return None;
    }

    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_path = parts.next().unwrap_or("/");

    if method != "GET" && method != "HEAD" {
        write_response_with_headers(
            stream,
            "405 Method Not Allowed",
            "text/plain; charset=utf-8",
            "no-store",
            "Allow: GET, HEAD\r\n",
            b"Method Not Allowed".len(),
            b"Method Not Allowed",
        );
        return None;
    }
    let is_head = method == "HEAD";
    let clean_route = raw_path.split('?').next().unwrap_or("/");

    if clean_route == "/obs/models/blue-fat-fish.glb" {
        if !has_valid_obs_token(raw_path, header_token.as_deref(), session_token) {
            write_response(
                stream,
                "403 Forbidden",
                "text/plain; charset=utf-8",
                "no-store",
                b"Forbidden",
            );
            return None;
        }
        return Some(ObsRouteDecision::WhaleModel { is_head });
    }

    if clean_route == "/obs/events" {
        if !has_valid_obs_token(raw_path, header_token.as_deref(), session_token) {
            write_response(
                stream,
                "403 Forbidden",
                "text/plain; charset=utf-8",
                "no-store",
                b"Forbidden",
            );
            return None;
        }
        return Some(ObsRouteDecision::Events { is_head });
    }

    if clean_route == "/obs/state" {
        if !has_valid_obs_token(raw_path, header_token.as_deref(), session_token) {
            write_response(
                stream,
                "403 Forbidden",
                "text/plain; charset=utf-8",
                "no-store",
                b"Forbidden",
            );
            return None;
        }
        return Some(ObsRouteDecision::State { is_head });
    }

    let Some(rel) = sanitize_asset_path(raw_path) else {
        write_response(
            stream,
            "400 Bad Request",
            "text/plain; charset=utf-8",
            "no-store",
            b"Invalid path",
        );
        return None;
    };
    Some(ObsRouteDecision::Asset { rel, is_head })
}

fn handle_connection(
    mut stream: TcpStream,
    app: &AppHandle,
    running: &Arc<AtomicBool>,
    bound_port: u16,
    session_token: &str,
) {
    let Some(decision) = parse_and_authorize_obs_request(&mut stream, bound_port, session_token) else {
        return;
    };

    match decision {
        ObsRouteDecision::WhaleModel { is_head } => {
            let bytes = local_whale_bytes(app);
            let status = if bytes.is_some() { "200 OK" } else { "404 Not Found" };
            let body = bytes.as_deref().unwrap_or_default();
            write_response_with_headers(
                &mut stream,
                status,
                "model/gltf-binary",
                "no-store",
                "",
                body.len(),
                if is_head { b"" } else { body },
            );
        }
        ObsRouteDecision::Events { is_head } => {
            if is_head {
                write_response_with_headers(
                    &mut stream,
                    "200 OK",
                    "text/event-stream; charset=utf-8",
                    "no-cache, no-transform",
                    "",
                    0,
                    b"",
                );
                return;
            }
            handle_sse(stream, app, running);
        }
        ObsRouteDecision::State { is_head } => {
            let body = build_state_snapshot_json(app);
            write_response_with_headers(
                &mut stream,
                "200 OK",
                "application/json; charset=utf-8",
                "no-store",
                "",
                body.len(),
                if is_head { b"" } else { body.as_bytes() },
            );
        }
        ObsRouteDecision::Asset { rel, is_head } => match load_asset(app, &rel) {
            Some((raw_bytes, mime)) => {
                let is_obs_html = rel == "obs.html";
                let bytes = if is_obs_html {
                    inject_obs_token_meta(&raw_bytes, session_token)
                } else {
                    raw_bytes
                };
                let cache = if !is_obs_html && rel.starts_with("assets/") {
                    "public, max-age=3600"
                } else {
                    "no-store"
                };
                let extra = if is_obs_html {
                    format!("Content-Security-Policy: {OBS_HTML_CSP}\r\n")
                } else {
                    String::new()
                };
                write_response_with_headers(
                    &mut stream,
                    "200 OK",
                    &mime,
                    cache,
                    &extra,
                    bytes.len(),
                    if is_head { b"" } else { &bytes },
                );
            }
            None => {
                write_response(
                    &mut stream,
                    "404 Not Found",
                    "text/plain; charset=utf-8",
                    "no-store",
                    b"Not Found",
                );
            }
        },
    }
}

fn handle_sse(mut stream: TcpStream, app: &AppHandle, running: &Arc<AtomicBool>) {
    if OBS_CLIENT_COUNT.load(Ordering::Relaxed) >= MAX_OBS_SSE_CLIENTS {
        write_response(
            &mut stream,
            "503 Service Unavailable",
            "text/plain; charset=utf-8",
            "no-store",
            b"Too Many OBS Clients",
        );
        return;
    }

    let _ = stream.set_read_timeout(None);
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_nodelay(true);

    let header = concat!(
        "HTTP/1.1 200 OK\r\n",
        "Content-Type: text/event-stream; charset=utf-8\r\n",
        "Cache-Control: no-cache, no-transform\r\n",
        "Connection: keep-alive\r\n",
        "X-Content-Type-Options: nosniff\r\n",
        "X-Frame-Options: DENY\r\n",
        "Cross-Origin-Resource-Policy: same-origin\r\n",
        "X-Accel-Buffering: no\r\n\r\n",
    );
    if stream.write_all(header.as_bytes()).is_err() {
        return;
    }

    // Push immediate initial snapshot so OBS renders the exact active skin & layout on frame 1
    let init_frame = format_sse_frame("state", &build_state_snapshot_json(app));
    if stream.write_all(init_frame.as_bytes()).is_err() || stream.flush().is_err() {
        return;
    }

    let (tx, rx) = mpsc::sync_channel::<String>(SSE_CLIENT_QUEUE_CAP);
    {
        let mut guard = clients_slot().lock().unwrap();
        guard.push(tx);
    }
    OBS_CLIENT_COUNT.fetch_add(1, Ordering::Relaxed);
    let _guard = ClientGuard;

    loop {
        if !running.load(Ordering::Relaxed) {
            break;
        }
        match rx.recv_timeout(Duration::from_secs(15)) {
            Ok(frame) => {
                if stream.write_all(frame.as_bytes()).is_err() || stream.flush().is_err() {
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if !running.load(Ordering::Relaxed) {
                    break;
                }
                if stream.write_all(b": ping\n\n").is_err() || stream.flush().is_err() {
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_obs_routes_and_blocks_traversal_and_windows_drives() {
        assert_eq!(sanitize_asset_path("/"), Some("obs.html".to_string()));
        assert_eq!(sanitize_asset_path("/obs"), Some("obs.html".to_string()));
        assert_eq!(sanitize_asset_path("/obs?scale=1.2"), Some("obs.html".to_string()));
        assert_eq!(
            sanitize_asset_path("/assets/obs-abc.js?v=1"),
            Some("assets/obs-abc.js".to_string())
        );
        assert_eq!(sanitize_asset_path("/../Cargo.toml"), None);
        assert_eq!(sanitize_asset_path("/assets/..\\secret"), None);
        // Must block Windows drive letters, colon prefixes, percent-encoded segments, and dot segments
        assert_eq!(sanitize_asset_path("/C:/Windows/win.ini"), None);
        assert_eq!(sanitize_asset_path("/c:/Users/admin/.ssh/id_rsa"), None);
        assert_eq!(sanitize_asset_path("/D:secret.txt"), None);
        assert_eq!(sanitize_asset_path("/%2e%2e/Cargo.toml"), None);
        assert_eq!(sanitize_asset_path("/./obs.html"), None);
    }

    #[test]
    fn obs_session_token_generation_injection_and_validation() {
        let tok = generate_obs_token().expect("CSPRNG token should succeed");
        assert_eq!(tok.len(), 32);
        assert!(tok.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
        let tok2 = generate_obs_token().expect("second token");
        assert_ne!(tok, tok2);

        let html = b"<!doctype html><html><head><title>OBS</title></head><body></body></html>";
        let injected = String::from_utf8(inject_obs_token_meta(html, &tok)).unwrap();
        assert!(injected.contains(&format!("<meta name=\"kuro-obs-token\" content=\"{tok}\" />")));

        assert!(has_valid_obs_token(&format!("/obs/events?token={tok}"), None, &tok));
        assert!(has_valid_obs_token("/obs/state", Some(&tok), &tok));
        assert!(!has_valid_obs_token("/obs/events", None, &tok));
        assert!(!has_valid_obs_token("/obs/events?token=wrong", None, &tok));
        assert!(!has_valid_obs_token("/obs/state", Some("wrong"), &tok));
    }

    #[test]
    fn http_obs_gate_end_to_end_blocks_cross_origin_missing_token_and_drive_paths() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind ephemeral obs port");
        let port = listener.local_addr().unwrap().port();
        let token = generate_obs_token().expect("token");

        let probe = |raw_req: &str| -> (Option<ObsRouteDecision>, String) {
            let mut client = TcpStream::connect(("127.0.0.1", port)).expect("connect");
            client.write_all(raw_req.as_bytes()).unwrap();
            client.flush().unwrap();
            let (mut server_stream, _) = listener.accept().unwrap();
            let decision = parse_and_authorize_obs_request(&mut server_stream, port, &token);
            drop(server_stream);
            let mut resp = String::new();
            let _ = client.read_to_string(&mut resp);
            (decision, resp)
        };

        // 1) Cross-origin browser EventSource -> 403, no CORS header
        let (d1, r1) = probe(&format!(
            "GET /obs/events HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: https://evil.example\r\nSec-Fetch-Site: cross-site\r\n\r\n"
        ));
        assert_eq!(d1, None);
        assert!(r1.starts_with("HTTP/1.1 403 Forbidden"), "got: {r1}");
        assert!(!r1.to_ascii_lowercase().contains("access-control-allow-origin"));

        // 2) Cross-port localhost web app -> 403
        let (d2, r2) = probe(&format!(
            "GET /obs/events?token={token} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://localhost:3000\r\n\r\n"
        ));
        assert_eq!(d2, None);
        assert!(r2.starts_with("HTTP/1.1 403 Forbidden"), "got: {r2}");

        // 3) DNS rebinding Host -> 403
        let (d3, r3) = probe(&format!(
            "GET /obs HTTP/1.1\r\nHost: rebind.evil.example:{port}\r\n\r\n"
        ));
        assert_eq!(d3, None);
        assert!(r3.starts_with("HTTP/1.1 403 Forbidden"), "got: {r3}");

        // 4) Same-origin /obs/events WITHOUT token -> 403
        let (d4, r4) = probe(&format!(
            "GET /obs/events HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nSec-Fetch-Site: same-origin\r\n\r\n"
        ));
        assert_eq!(d4, None);
        assert!(r4.starts_with("HTTP/1.1 403 Forbidden"), "got: {r4}");

        // 5) Windows absolute drive path read attempt -> 400 Bad Request, no CORS header
        let (d5, r5) = probe(&format!(
            "GET /C:/Windows/win.ini HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
        ));
        assert_eq!(d5, None);
        assert!(r5.starts_with("HTTP/1.1 400 Bad Request"), "got: {r5}");
        assert!(!r5.to_ascii_lowercase().contains("access-control-allow-origin"));

        // 6) Legitimate OBS Browser Source initial page load -> authorized obs.html
        let (d6, _) = probe(&format!(
            "GET /obs HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nSec-Fetch-Site: none\r\n\r\n"
        ));
        assert_eq!(
            d6,
            Some(ObsRouteDecision::Asset {
                rel: "obs.html".to_string(),
                is_head: false,
            })
        );

        // 7) Legitimate OBS EventSource with injected session token -> authorized Events
        let (d7, _) = probe(&format!(
            "GET /obs/events?token={token} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nSec-Fetch-Site: same-origin\r\n\r\n"
        ));
        assert_eq!(d7, Some(ObsRouteDecision::Events { is_head: false }));
    }

    #[test]
    fn formats_valid_sse_frames() {
        let frame = format_sse_frame("input", "{\"kind\":\"keyDown\",\n\"vk\":65}");
        assert_eq!(frame, "event: input\ndata: {\"kind\":\"keyDown\", \"vk\":65}\n\n");
    }
}
