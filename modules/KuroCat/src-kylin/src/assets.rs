//! Embedded frontend `dist/` assets + tray icon materialization.

use std::path::PathBuf;

include!(concat!(env!("OUT_DIR"), "/embedded_assets.rs"));

pub fn guess_mime(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".html") {
        "text/html; charset=utf-8"
    } else if lower.ends_with(".js") || lower.ends_with(".mjs") {
        "application/javascript; charset=utf-8"
    } else if lower.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if lower.ends_with(".json") {
        "application/json; charset=utf-8"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".ico") {
        "image/x-icon"
    } else if lower.ends_with(".mp3") {
        "audio/mpeg"
    } else if lower.ends_with(".ogg") {
        "audio/ogg"
    } else if lower.ends_with(".wav") {
        "audio/wav"
    } else if lower.ends_with(".glb") {
        "model/gltf-binary"
    } else if lower.ends_with(".wasm") {
        "application/wasm"
    } else if lower.ends_with(".woff2") {
        "font/woff2"
    } else if lower.ends_with(".ttf") {
        "font/ttf"
    } else {
        "application/octet-stream"
    }
}

pub fn load_dist_asset(rel_path: &str) -> Option<(Vec<u8>, String)> {
    let clean = rel_path.trim_start_matches('/');
    let key = if clean.is_empty() { "index.html" } else { clean };

    if let Ok(idx) = EMBEDDED_DIST.binary_search_by_key(&key, |&(k, _)| k) {
        return Some((
            EMBEDDED_DIST[idx].1.to_vec(),
            guess_mime(key).to_string(),
        ));
    }

    // Development-only fallback when running `cargo run` against built `../dist`.
    // Never compiled into release binaries, and strictly confined inside canonical `dist/`.
    #[cfg(debug_assertions)]
    {
        let dist_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("dist");
        if let Ok(canon_root) = std::fs::canonicalize(&dist_root) {
            let candidate = canon_root.join(key);
            if let Ok(canon_file) = std::fs::canonicalize(&candidate) {
                if canon_file.starts_with(&canon_root) {
                    if let Ok(bytes) = std::fs::read(&canon_file) {
                        return Some((bytes, guess_mime(key).to_string()));
                    }
                }
            }
        }
    }
    None
}

/// Writes embedded tray/window PNG icons into the user's app data directory so
/// AppIndicator3, Ayatana AppIndicator, GtkStatusIcon, and GtkWindow can load them directly.
pub fn materialize_tray_icons() -> (PathBuf, PathBuf) {
    let dir = crate::config::app_data_dir().join("icons");
    let _ = std::fs::create_dir_all(&dir);
    let tray_png = dir.join("kurocat-tray.png");
    let small_png = dir.join("kurocat-tray-32.png");
    if !tray_png.is_file() || std::fs::metadata(&tray_png).map(|m| m.len()).unwrap_or(0) == 0 {
        let _ = std::fs::write(&tray_png, TRAY_ICON_PNG);
    }
    if !small_png.is_file() || std::fs::metadata(&small_png).map(|m| m.len()).unwrap_or(0) == 0 {
        let _ = std::fs::write(&small_png, TRAY_ICON_SMALL_PNG);
    }
    (dir, tray_png)
}
