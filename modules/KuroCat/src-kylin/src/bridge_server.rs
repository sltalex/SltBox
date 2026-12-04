//! Localhost 127.0.0.1 asset + Tauri-compatible IPC + SSE event bridge for WebKitGTK 4.0.
//!
//! Serving `dist/` over `http://127.0.0.1:<ephemeral_port>` guarantees Secure Context, ES Modules,
//! WebGL, AudioContext, and HTTP Range audio playback work seamlessly even on older WebKitGTK 2.28.1
//! shipped in KylinOS V10 SP1, without any custom URI scheme or libsoup3 dependency.

use std::io::{BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Component, Path};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

const MAX_IPC_BODY_BYTES: usize = 8 * 1024 * 1024;
const MAX_BRIDGE_CONNS: usize = 64;
const MAX_BRIDGE_HEADER_COUNT: usize = 96;
const MAX_BRIDGE_LINE_BYTES: usize = 8 * 1024;
const SSE_QUEUE_CAP: usize = 512;

struct BridgeConnGuard(Arc<AtomicUsize>);

impl Drop for BridgeConnGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

pub enum IpcReply {
    Json(String),
    Binary(Vec<u8>),
    Error(String),
}

pub type IpcDispatcher =
    Arc<dyn Fn(&str, &str, serde_json::Value) -> IpcReply + Send + Sync + 'static>;

struct SseClient {
    label: String,
    tx: mpsc::SyncSender<String>,
}

pub struct BridgeServer {
    port: u16,
    token: String,
    running: Arc<AtomicBool>,
    active_conns: Arc<AtomicUsize>,
    clients: Arc<Mutex<Vec<SseClient>>>,
}

impl BridgeServer {
    pub fn start(dispatcher: IpcDispatcher) -> Result<Arc<Self>, String> {
        let token = generate_session_token()
            .ok_or_else(|| "Failed to generate CSPRNG session token".to_string())?;
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|e| format!("Failed to bind local bridge port: {}", e))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("Failed to read bridge address: {}", e))?
            .port();
        let running = Arc::new(AtomicBool::new(true));
        let active_conns = Arc::new(AtomicUsize::new(0));
        let clients: Arc<Mutex<Vec<SseClient>>> = Arc::new(Mutex::new(Vec::new()));

        let server = Arc::new(Self {
            port,
            token,
            running,
            active_conns,
            clients,
        });

        let srv = server.clone();
        std::thread::Builder::new()
            .name("kuro-kylin-bridge".to_string())
            .spawn(move || {
                for incoming in listener.incoming() {
                    if !srv.running.load(Ordering::SeqCst) {
                        break;
                    }
                    let Ok(stream) = incoming else {
                        continue;
                    };
                    if !srv.running.load(Ordering::SeqCst) {
                        break;
                    }
                    if srv.active_conns.fetch_add(1, Ordering::Relaxed) >= MAX_BRIDGE_CONNS {
                        srv.active_conns.fetch_sub(1, Ordering::Relaxed);
                        continue;
                    }
                    let s = srv.clone();
                    let d = dispatcher.clone();
                    let counter = srv.active_conns.clone();
                    if std::thread::Builder::new()
                        .name("kuro-kylin-http".to_string())
                        .spawn(move || {
                            let _guard = BridgeConnGuard(counter);
                            handle_http_connection(stream, &s, &d);
                        })
                        .is_err()
                    {
                        srv.active_conns.fetch_sub(1, Ordering::Relaxed);
                    }
                }
            })
            .map_err(|e| format!("Failed to spawn bridge thread: {}", e))?;

        Ok(server)
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn page_url(&self, page: &str) -> String {
        let clean = page.trim_start_matches('/');
        format!("http://127.0.0.1:{}/{}", self.port, clean)
    }

    pub fn build_init_script(&self, label: &str) -> String {
        build_tauri_shim_js(label, &self.token)
    }

    pub fn broadcast_event(&self, target: Option<&str>, event_name: &str, payload_json: &str) {
        let envelope = format!(
            "{{\"event\":{},\"payload\":{}}}",
            serde_json::to_string(event_name).unwrap_or_else(|_| "\"\"".to_string()),
            payload_json
        );
        let clean = envelope.replace('\r', "").replace('\n', " ");
        let frame = format!("event: kuro\ndata: {}\n\n", clean);

        if let Ok(mut guard) = self.clients.lock() {
            guard.retain(|c| {
                if let Some(t) = target {
                    if c.label != t {
                        return true;
                    }
                }
                match c.tx.try_send(frame.clone()) {
                    Ok(()) => true,
                    Err(mpsc::TrySendError::Full(_)) => true,
                    Err(mpsc::TrySendError::Disconnected(_)) => false,
                }
            });
        }
    }

    pub fn shutdown(&self) {
        self.running.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = self.clients.lock() {
            guard.clear();
        }
        let _ = TcpStream::connect_timeout(
            &format!("127.0.0.1:{}", self.port).parse().unwrap(),
            Duration::from_millis(120),
        );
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

fn generate_session_token() -> Option<String> {
    let mut buf = [0u8; 16];
    if !fill_os_random(&mut buf) {
        return None;
    }
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(32);
    for b in buf {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    Some(out)
}

/// Builds the DocumentStart JS shim injected into each WebKitGTK 4.0 WebView.
/// Provides minimal Safari 13 / WebKit 2.28 polyfills plus full `@tauri-apps/api` v2
/// (`core.invoke`, `event.listen`, `window.getCurrentWindow`) compatibility.
pub fn build_tauri_shim_js(label: &str, token: &str) -> String {
    let label_js = serde_json::to_string(label).unwrap_or_else(|_| "\"main\"".to_string());
    let token_js = serde_json::to_string(token).unwrap_or_else(|_| "\"\"".to_string());

    format!(
        r#"(function() {{
  if (typeof globalThis === 'undefined') {{
    window.globalThis = window;
  }}
  if (typeof Object.hasOwn !== 'function') {{
    Object.hasOwn = function(obj, prop) {{
      return Object.prototype.hasOwnProperty.call(obj, prop);
    }};
  }}
  if (typeof Array.prototype.at !== 'function') {{
    Object.defineProperty(Array.prototype, 'at', {{
      value: function(n) {{
        var idx = Math.trunc(n) || 0;
        if (idx < 0) idx += this.length;
        if (idx < 0 || idx >= this.length) return undefined;
        return this[idx];
      }},
      writable: true,
      configurable: true
    }});
  }}
  if (typeof String.prototype.at !== 'function') {{
    Object.defineProperty(String.prototype, 'at', {{
      value: function(n) {{
        var idx = Math.trunc(n) || 0;
        if (idx < 0) idx += this.length;
        if (idx < 0 || idx >= this.length) return undefined;
        return this.charAt(idx);
      }},
      writable: true,
      configurable: true
    }});
  }}
  if (typeof String.prototype.replaceAll !== 'function') {{
    Object.defineProperty(String.prototype, 'replaceAll', {{
      value: function(search, replacement) {{
        if (search instanceof RegExp) {{
          if (!search.global) throw new TypeError('String.prototype.replaceAll called with a non-global RegExp');
          return this.replace(search, replacement);
        }}
        return this.split(String(search)).join(String(replacement));
      }},
      writable: true,
      configurable: true
    }});
  }}
  if (typeof window.queueMicrotask !== 'function') {{
    window.queueMicrotask = function(fn) {{ Promise.resolve().then(fn); }};
  }}
  if (typeof window.WeakRef !== 'function') {{
    window.WeakRef = function(target) {{ this._t = target; }};
    window.WeakRef.prototype.deref = function() {{ return this._t; }};
  }}
  if (typeof window.FinalizationRegistry !== 'function') {{
    window.FinalizationRegistry = function() {{}};
    window.FinalizationRegistry.prototype.register = function() {{}};
    window.FinalizationRegistry.prototype.unregister = function() {{ return false; }};
  }}
  if (
    typeof CanvasRenderingContext2D !== 'undefined' &&
    typeof CanvasRenderingContext2D.prototype.roundRect !== 'function'
  ) {{
    CanvasRenderingContext2D.prototype.roundRect = function(x, y, w, h, radii) {{
      var r = [0, 0, 0, 0];
      function toNum(v) {{
        if (v && typeof v === 'object') v = typeof v.x === 'number' ? v.x : 0;
        v = Number(v);
        return isFinite(v) && v > 0 ? v : 0;
      }}
      if (typeof radii === 'number') {{
        var rv = toNum(radii);
        r = [rv, rv, rv, rv];
      }} else if (Array.isArray(radii)) {{
        if (radii.length === 1) {{
          var v0 = toNum(radii[0]);
          r = [v0, v0, v0, v0];
        }} else if (radii.length === 2) {{
          var v0 = toNum(radii[0]), v1 = toNum(radii[1]);
          r = [v0, v1, v0, v1];
        }} else if (radii.length === 3) {{
          var v0 = toNum(radii[0]), v1 = toNum(radii[1]), v2 = toNum(radii[2]);
          r = [v0, v1, v2, v1];
        }} else if (radii.length >= 4) {{
          r = [toNum(radii[0]), toNum(radii[1]), toNum(radii[2]), toNum(radii[3])];
        }}
      }} else if (radii && typeof radii === 'object') {{
        var vo = toNum(radii);
        r = [vo, vo, vo, vo];
      }}
      if (w < 0) {{ x += w; w = -w; }}
      if (h < 0) {{ y += h; h = -h; }}
      var scale = Math.min(
        1,
        w / Math.max(1e-6, r[0] + r[1]),
        h / Math.max(1e-6, r[1] + r[2]),
        w / Math.max(1e-6, r[2] + r[3]),
        h / Math.max(1e-6, r[3] + r[0])
      );
      if (scale < 1) {{
        r = [r[0] * scale, r[1] * scale, r[2] * scale, r[3] * scale];
      }}
      this.moveTo(x + r[0], y);
      this.lineTo(x + w - r[1], y);
      if (r[1] > 0) this.arcTo(x + w, y, x + w, y + r[1], r[1]);
      this.lineTo(x + w, y + h - r[2]);
      if (r[2] > 0) this.arcTo(x + w, y + h, x + w - r[2], y + h, r[2]);
      this.lineTo(x + r[3], y + h);
      if (r[3] > 0) this.arcTo(x, y + h, x, y + h - r[3], r[3]);
      this.lineTo(x, y + r[0]);
      if (r[0] > 0) this.arcTo(x, y, x + r[0], y, r[0]);
      this.closePath();
    }};
  }}

  var LABEL = {label_js};
  var TOKEN = {token_js};

  if (LABEL !== 'menu') {{
    window.addEventListener('keydown', function(e) {{
      var k = String(e.key || '').toLowerCase();
      var mod = !!(e.ctrlKey || e.metaKey);
      var isReload = e.key === 'F5' || (mod && k === 'r');
      var isChrome = mod && (k === 'p' || k === 'f' || k === 'g' || k === '+' || k === '-' || k === '=' || k === '0');
      var isNav = !!e.altKey && !mod && (e.key === 'ArrowLeft' || e.key === 'ArrowRight');
      if (isReload || isChrome || isNav) {{
        e.preventDefault();
      }}
    }}, true);
  }}

  var nextCbId = 1;
  var nextEventId = 1;
  var callbacks = Object.create(null);
  var listenersByEvent = Object.create(null);

  function transformCallback(cb, once) {{
    var id = nextCbId++;
    callbacks[id] = {{ fn: cb, once: !!once }};
    return id;
  }}

  function unregisterCallback(id) {{
    delete callbacks[id];
  }}

  function dispatchEventFrame(eventName, payload) {{
    var list = listenersByEvent[eventName];
    if (!list || list.length === 0) return;
    var snapshot = list.slice();
    for (var i = 0; i < snapshot.length; i++) {{
      var entry = snapshot[i];
      var cbObj = callbacks[entry.handlerId];
      if (!cbObj || typeof cbObj.fn !== 'function') continue;
      if (cbObj.once) {{
        delete callbacks[entry.handlerId];
      }}
      try {{
        cbObj.fn({{ event: eventName, id: entry.eventId, payload: payload }});
      }} catch (err) {{
        console.error('[kurocat-kylin] listener error for ' + eventName, err);
      }}
    }}
  }}

  function registerEventListener(eventName, handlerId) {{
    var eventId = nextEventId++;
    if (!listenersByEvent[eventName]) {{
      listenersByEvent[eventName] = [];
    }}
    listenersByEvent[eventName].push({{ eventId: eventId, handlerId: handlerId }});
    return eventId;
  }}

  function unregisterEventListener(eventName, eventId) {{
    var list = listenersByEvent[eventName];
    if (!list) return;
    for (var i = list.length - 1; i >= 0; i--) {{
      if (list[i].eventId === eventId) {{
        var hid = list[i].handlerId;
        list.splice(i, 1);
        delete callbacks[hid];
      }}
    }}
  }}

  function connectEvents() {{
    try {{
      var es = new EventSource('/__kuro_events?label=' + encodeURIComponent(LABEL) + '&token=' + encodeURIComponent(TOKEN));
      es.addEventListener('kuro', function(ev) {{
        try {{
          var msg = JSON.parse(ev.data);
          if (msg && typeof msg.event === 'string') {{
            dispatchEventFrame(msg.event, msg.payload);
          }}
        }} catch (_) {{}}
      }});
      es.onerror = function() {{
        try {{ es.close(); }} catch (_) {{}}
        setTimeout(connectEvents, 500);
      }};
    }} catch (_) {{
      setTimeout(connectEvents, 500);
    }}
  }}
  connectEvents();

  function invoke(cmd, args, options) {{
    var safeArgs = args && typeof args === 'object' ? args : {{}};
    if (cmd === 'plugin:event|listen') {{
      var eid = registerEventListener(String(safeArgs.event || ''), safeArgs.handler);
      return Promise.resolve(eid);
    }}
    if (cmd === 'plugin:event|unlisten') {{
      unregisterEventListener(String(safeArgs.event || ''), safeArgs.eventId);
      return Promise.resolve();
    }}
    return fetch('/__kuro_ipc', {{
      method: 'POST',
      headers: {{
        'Content-Type': 'application/json',
        'X-Kuro-Token': TOKEN,
        'X-Kuro-Label': LABEL
      }},
      body: JSON.stringify({{ cmd: cmd, args: safeArgs, label: LABEL }})
    }}).then(function(res) {{
      var ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!res.ok) {{
        return res.text().then(function(txt) {{
          throw new Error(txt || ('IPC error ' + res.status));
        }});
      }}
      if (ct.indexOf('application/octet-stream') !== -1) {{
        return res.arrayBuffer();
      }}
      if (res.status === 204) {{
        return null;
      }}
      return res.text().then(function(txt) {{
        if (!txt) return null;
        try {{ return JSON.parse(txt); }} catch (_) {{ return txt; }}
      }});
    }});
  }}

  var diagCount = 0;
  function sendDiag(level, parts) {{
    if (diagCount >= 24) return;
    diagCount++;
    try {{
      var text = '';
      for (var i = 0; i < parts.length; i++) {{
        var p = parts[i];
        if (i > 0) text += ' ';
        if (p instanceof Error) {{
          text += (p.message || String(p));
        }} else if (typeof p === 'string') {{
          text += p;
        }} else {{
          try {{ text += String(p); }} catch (_) {{ text += '[obj]'; }}
        }}
      }}
      if (!text) return;
      invoke('__kuro_diag', {{ level: level, msg: text.slice(0, 480) }}).catch(function() {{}});
    }} catch (_) {{}}
  }}
  ['info', 'warn', 'error'].forEach(function(level) {{
    var orig = console && typeof console[level] === 'function' ? console[level].bind(console) : null;
    if (!orig) return;
    console[level] = function() {{
      orig.apply(console, arguments);
      var first = arguments.length > 0 ? String(arguments[0] || '') : '';
      if (
        first.indexOf('[KuroCat-3D]') !== -1 ||
        first.indexOf('[KuroCat-Fishing]') !== -1 ||
        first.indexOf('THREE.WebGLProgram') !== -1 ||
        first.indexOf('THREE.WebGLRenderer') !== -1
      ) {{
        sendDiag(level, arguments);
      }}
    }};
  }});
  window.addEventListener('error', function(ev) {{
    sendDiag('error', ['uncaught:', ev && ev.message ? ev.message : 'unknown']);
  }});

  window.isTauri = true;
  window.__KUROCAT_KYLIN_V10__ = true;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {{
    unregisterListener: unregisterEventListener
  }};
  window.__TAURI_INTERNALS__ = {{
    metadata: {{
      currentWindow: {{ label: LABEL }},
      currentWebview: {{ label: LABEL, windowLabel: LABEL }}
    }},
    transformCallback: transformCallback,
    unregisterCallback: unregisterCallback,
    invoke: invoke,
    convertFileSrc: function(filePath) {{ return filePath; }}
  }};
}})();"#,
        label_js = label_js,
        token_js = token_js
    )
}

fn sanitize_path(raw_path: &str) -> Option<String> {
    let no_query = raw_path.split('?').next().unwrap_or("/");
    let trimmed = no_query.trim_start_matches('/');
    if trimmed.is_empty() {
        return Some("index.html".to_string());
    }
    if trimmed.contains("..")
        || trimmed.contains('\\')
        || trimmed.contains('\0')
        || trimmed.contains(':')
        || trimmed.contains('%')
        || trimmed.chars().any(|c| c.is_control())
        || trimmed.split('/').any(|seg| seg == "." || seg == "..")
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

fn parse_query_param<'a>(raw_path: &'a str, key: &str) -> Option<&'a str> {
    let query = raw_path.split_once('?')?.1;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key {
                return Some(v);
            }
        }
    }
    None
}

fn parse_range_header(range_val: &str, total_len: usize) -> Option<(usize, usize)> {
    let spec = range_val.trim().strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (start_s, end_s) = first.split_once('-')?;
    if total_len == 0 {
        return None;
    }
    if start_s.is_empty() {
        let suffix: usize = end_s.parse().ok()?;
        let start = total_len.saturating_sub(suffix);
        return Some((start, total_len - 1));
    }
    let start: usize = start_s.parse().ok()?;
    if start >= total_len {
        return None;
    }
    let end = if end_s.is_empty() {
        total_len - 1
    } else {
        end_s.parse::<usize>().ok()?.min(total_len - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

fn write_http_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    extra_headers: &str,
    body: &[u8],
    head_only: bool,
) {
    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nCross-Origin-Resource-Policy: same-origin\r\n{extra_headers}Connection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(header.as_bytes());
    if !head_only && !body.is_empty() {
        let _ = stream.write_all(body);
    }
    let _ = stream.flush();
}

fn handle_http_connection(
    mut stream: TcpStream,
    server: &Arc<BridgeServer>,
    dispatcher: &IpcDispatcher,
) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let _ = stream.set_nodelay(true);

    let Ok(read_stream) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::new(read_stream);
    let request_line = match crate::mcp::read_line_bounded(&mut reader, MAX_BRIDGE_LINE_BYTES) {
        Ok(Some(line)) if !line.trim().is_empty() => line,
        Err("line_too_long") => {
            drop(reader);
            write_http_response(
                &mut stream,
                "431 Request Header Fields Too Large",
                "text/plain; charset=utf-8",
                "Cache-Control: no-store\r\n",
                b"Request Line Too Long",
                false,
            );
            return;
        }
        _ => return,
    };

    let mut content_length: usize = 0;
    let mut host: Option<String> = None;
    let mut duplicate_host = false;
    let mut origin: Option<String> = None;
    let mut sec_fetch_site: Option<String> = None;
    let mut header_token = String::new();
    let mut header_label = String::new();
    let mut range_header: Option<String> = None;

    let mut header_count = 0usize;
    loop {
        if header_count >= MAX_BRIDGE_HEADER_COUNT {
            drop(reader);
            write_http_response(
                &mut stream,
                "431 Request Header Fields Too Large",
                "text/plain; charset=utf-8",
                "Cache-Control: no-store\r\n",
                b"Too Many Headers",
                false,
            );
            return;
        }
        let line = match crate::mcp::read_line_bounded(&mut reader, MAX_BRIDGE_LINE_BYTES) {
            Ok(Some(l)) => l,
            Ok(None) => break,
            Err("line_too_long") => {
                drop(reader);
                write_http_response(
                    &mut stream,
                    "431 Request Header Fields Too Large",
                    "text/plain; charset=utf-8",
                    "Cache-Control: no-store\r\n",
                    b"Header Too Long",
                    false,
                );
                return;
            }
            Err(_) => return,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            break;
        }
        header_count += 1;
        if let Some((k, v)) = trimmed.split_once(':') {
            let k_low = k.trim().to_ascii_lowercase();
            let v_trim = v.trim();
            match k_low.as_str() {
                "host" => {
                    if host.is_some() {
                        duplicate_host = true;
                    } else {
                        host = Some(v_trim.to_string());
                    }
                }
                "origin" => {
                    origin = Some(v_trim.to_string());
                }
                "sec-fetch-site" => {
                    sec_fetch_site = Some(v_trim.to_string());
                }
                "content-length" => {
                    content_length = v_trim.parse::<usize>().unwrap_or(0);
                }
                "x-kuro-token" => {
                    header_token = v_trim.to_string();
                }
                "x-kuro-label" => {
                    header_label = v_trim.to_string();
                }
                "range" => {
                    range_header = Some(v_trim.to_string());
                }
                _ => {}
            }
        }
    }

    // Reject cross-origin browser requests, cross-port localhost web calls, and DNS-rebinding attempts.
    if duplicate_host
        || !crate::mcp::validate_obs_request_headers(
            server.port,
            host.as_deref(),
            origin.as_deref(),
            sec_fetch_site.as_deref(),
        )
    {
        drop(reader);
        write_http_response(
            &mut stream,
            "403 Forbidden",
            "text/plain; charset=utf-8",
            "Cache-Control: no-store\r\n",
            b"Forbidden",
            false,
        );
        return;
    }

    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_path = parts.next().unwrap_or("/");
    let clean_route = raw_path.split('?').next().unwrap_or("/");

    if method == "GET" && clean_route == "/__kuro_events" {
        let tok = parse_query_param(raw_path, "token").unwrap_or("");
        if !crate::mcp::constant_time_eq(tok.as_bytes(), server.token.as_bytes()) {
            drop(reader);
            write_http_response(
                &mut stream,
                "403 Forbidden",
                "text/plain; charset=utf-8",
                "Cache-Control: no-store\r\n",
                b"Forbidden",
                false,
            );
            return;
        }
        let label = parse_query_param(raw_path, "label")
            .unwrap_or("main")
            .to_string();
        drop(reader);
        handle_sse_stream(stream, server, label);
        return;
    }

    if method == "POST" && clean_route == "/__kuro_ipc" {
        if !crate::mcp::constant_time_eq(header_token.as_bytes(), server.token.as_bytes()) {
            drop(reader);
            write_http_response(
                &mut stream,
                "403 Forbidden",
                "text/plain; charset=utf-8",
                "Cache-Control: no-store\r\n",
                b"Forbidden",
                false,
            );
            return;
        }
        if content_length > MAX_IPC_BODY_BYTES {
            drop(reader);
            write_http_response(
                &mut stream,
                "413 Payload Too Large",
                "text/plain; charset=utf-8",
                "Cache-Control: no-store\r\n",
                b"Payload too large",
                false,
            );
            return;
        }
        let mut body = vec![0u8; content_length];
        if content_length > 0 && reader.read_exact(&mut body).is_err() {
            drop(reader);
            write_http_response(
                &mut stream,
                "400 Bad Request",
                "text/plain; charset=utf-8",
                "Cache-Control: no-store\r\n",
                b"Incomplete body",
                false,
            );
            return;
        }
        drop(reader);

        let parsed: serde_json::Value = match serde_json::from_slice(&body) {
            Ok(v) => v,
            Err(e) => {
                write_http_response(
                    &mut stream,
                    "400 Bad Request",
                    "text/plain; charset=utf-8",
                    "Cache-Control: no-store\r\n",
                    format!("Invalid JSON: {}", e).as_bytes(),
                    false,
                );
                return;
            }
        };
        let cmd = parsed.get("cmd").and_then(|v| v.as_str()).unwrap_or("");
        let label = parsed
            .get("label")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(if header_label.is_empty() {
                "main"
            } else {
                header_label.as_str()
            });
        let args = parsed
            .get("args")
            .cloned()
            .unwrap_or_else(|| serde_json::json!({}));

        if cmd == "__kuro_diag" {
            let level = args
                .get("level")
                .and_then(|v| v.as_str())
                .unwrap_or("info");
            let raw_msg = args.get("msg").and_then(|v| v.as_str()).unwrap_or("");
            let sanitized: String = raw_msg
                .chars()
                .take(480)
                .map(|c| if c.is_control() { ' ' } else { c })
                .collect();
            if !sanitized.is_empty() {
                eprintln!("[kurocat-kylin] [js:{}:{}] {}", label, level, sanitized);
            }
            write_http_response(
                &mut stream,
                "204 No Content",
                "text/plain; charset=utf-8",
                "Cache-Control: no-store\r\n",
                b"",
                false,
            );
            return;
        }

        match dispatcher(label, cmd, args) {
            IpcReply::Json(json) => write_http_response(
                &mut stream,
                "200 OK",
                "application/json; charset=utf-8",
                "Cache-Control: no-store\r\n",
                json.as_bytes(),
                false,
            ),
            IpcReply::Binary(bytes) => write_http_response(
                &mut stream,
                "200 OK",
                "application/octet-stream",
                "Cache-Control: no-store\r\n",
                &bytes,
                false,
            ),
            IpcReply::Error(msg) => write_http_response(
                &mut stream,
                "500 Internal Server Error",
                "text/plain; charset=utf-8",
                "Cache-Control: no-store\r\n",
                msg.as_bytes(),
                false,
            ),
        }
        return;
    }

    drop(reader);
    if method != "GET" && method != "HEAD" {
        write_http_response(
            &mut stream,
            "405 Method Not Allowed",
            "text/plain; charset=utf-8",
            "Cache-Control: no-store\r\n",
            b"Method Not Allowed",
            false,
        );
        return;
    }

    let head_only = method == "HEAD";
    let Some(rel) = sanitize_path(raw_path) else {
        write_http_response(
            &mut stream,
            "400 Bad Request",
            "text/plain; charset=utf-8",
            "Cache-Control: no-store\r\n",
            b"Bad path",
            head_only,
        );
        return;
    };

    match crate::assets::load_dist_asset(&rel) {
        Some((bytes, mime)) => {
            let cache = if rel.starts_with("assets/") {
                "Cache-Control: public, max-age=3600\r\nAccept-Ranges: bytes\r\n"
            } else {
                "Cache-Control: no-store\r\nAccept-Ranges: bytes\r\n"
            };
            if let Some(ref rh) = range_header {
                if let Some((start, end)) = parse_range_header(rh, bytes.len()) {
                    let slice = &bytes[start..=end];
                    let extra = format!(
                        "{}Content-Range: bytes {}-{}/{}\r\n",
                        cache,
                        start,
                        end,
                        bytes.len()
                    );
                    write_http_response(
                        &mut stream,
                        "206 Partial Content",
                        &mime,
                        &extra,
                        slice,
                        head_only,
                    );
                    return;
                }
            }
            write_http_response(
                &mut stream,
                "200 OK",
                &mime,
                cache,
                &bytes,
                head_only,
            );
        }
        None => write_http_response(
            &mut stream,
            "404 Not Found",
            "text/plain; charset=utf-8",
            "Cache-Control: no-store\r\n",
            b"Not Found",
            head_only,
        ),
    }
}

fn handle_sse_stream(mut stream: TcpStream, server: &Arc<BridgeServer>, label: String) {
    let _ = stream.set_read_timeout(None);
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_nodelay(true);

    let header = concat!(
        "HTTP/1.1 200 OK\r\n",
        "Content-Type: text/event-stream; charset=utf-8\r\n",
        "Cache-Control: no-cache, no-transform\r\n",
        "X-Content-Type-Options: nosniff\r\n",
        "X-Frame-Options: DENY\r\n",
        "Cross-Origin-Resource-Policy: same-origin\r\n",
        "Connection: keep-alive\r\n",
        "X-Accel-Buffering: no\r\n\r\n",
        ": connected\n\n"
    );
    if stream.write_all(header.as_bytes()).is_err() || stream.flush().is_err() {
        return;
    }

    let (tx, rx) = mpsc::sync_channel::<String>(SSE_QUEUE_CAP);
    {
        let mut guard = server.clients.lock().unwrap();
        guard.push(SseClient { label, tx });
    }

    loop {
        if !server.running.load(Ordering::Relaxed) {
            break;
        }
        match rx.recv_timeout(Duration::from_secs(15)) {
            Ok(frame) => {
                if stream.write_all(frame.as_bytes()).is_err() || stream.flush().is_err() {
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if !server.running.load(Ordering::Relaxed) {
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
    fn parses_http_byte_ranges_for_audio() {
        assert_eq!(parse_range_header("bytes=0-99", 500), Some((0, 99)));
        assert_eq!(parse_range_header("bytes=100-", 500), Some((100, 499)));
        assert_eq!(parse_range_header("bytes=-50", 500), Some((450, 499)));
        assert_eq!(parse_range_header("bytes=600-700", 500), None);
    }

    #[test]
    fn sanitizes_paths_and_blocks_traversal() {
        assert_eq!(sanitize_path("/"), Some("index.html".to_string()));
        assert_eq!(sanitize_path("/menu.html?v=1"), Some("menu.html".to_string()));
        assert_eq!(sanitize_path("/../etc/passwd"), None);
        assert_eq!(sanitize_path("/assets\\foo"), None);
        assert_eq!(sanitize_path("/%2e%2e/etc/passwd"), None);
        assert_eq!(sanitize_path("/C:/Windows/win.ini"), None);
        assert_eq!(sanitize_path("/./index.html"), None);
        assert_eq!(sanitize_path("/assets/./a.js"), None);
        assert_eq!(sanitize_path("/foo\nbar"), None);
    }

    #[test]
    fn parses_query_params_past_valueless_flags() {
        assert_eq!(parse_query_param("/__kuro_events?foo&token=bar", "token"), Some("bar"));
        assert_eq!(
            parse_query_param("/__kuro_events?label=main&debug&token=abc123", "token"),
            Some("abc123")
        );
        assert_eq!(parse_query_param("/__kuro_events?foo&bar", "token"), None);
    }

    #[test]
    fn generates_valid_init_script_with_label_and_token() {
        let js = build_tauri_shim_js("menu", "deadbeef");
        assert!(js.contains("window.__TAURI_INTERNALS__"));
        assert!(js.contains("window.__TAURI_EVENT_PLUGIN_INTERNALS__"));
        assert!(js.contains("CanvasRenderingContext2D.prototype.roundRect"));
        assert!(js.contains("\"menu\""));
        assert!(js.contains("\"deadbeef\""));
    }

    #[test]
    fn generates_32_char_hex_csprng_token() {
        let tok = generate_session_token().expect("OS entropy available");
        assert_eq!(tok.len(), 32);
        assert!(tok.bytes().all(|b| b.is_ascii_hexdigit()));
    }
}
