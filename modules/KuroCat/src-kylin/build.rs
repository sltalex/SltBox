use std::env;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

fn collect_dist_files(root: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) {
    println!("cargo:rerun-if-changed={}", dir.display());
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();
    for path in paths {
        if path.is_dir() {
            collect_dist_files(root, &path, out);
        } else if path.is_file() {
            if let Ok(rel) = path.strip_prefix(root) {
                let rel_slash = rel.to_string_lossy().replace('\\', "/");
                out.push((rel_slash, path));
            }
        }
    }
}

fn generate_embedded_assets(manifest_dir: &Path, out_dir: &Path) {
    let dist_dir = manifest_dir.join("..").join("dist");
    println!("cargo:rerun-if-changed={}", dist_dir.display());

    let mut files = Vec::new();
    if dist_dir.is_dir() {
        collect_dist_files(&dist_dir, &dist_dir, &mut files);
    }
    // Guarantee strict lexicographical order on the slash-normalized relative key for binary_search_by_key.
    files.sort_by(|a, b| a.0.cmp(&b.0));

    let generated = out_dir.join("embedded_assets.rs");
    let mut f = fs::File::create(&generated).expect("create embedded_assets.rs");
    writeln!(f, "pub static EMBEDDED_DIST: &[(&str, &[u8])] = &[").unwrap();
    for (rel, abs) in &files {
        println!("cargo:rerun-if-changed={}", abs.display());
        let abs_str = abs.canonicalize().unwrap_or_else(|_| abs.clone());
        writeln!(
            f,
            "    ({:?}, include_bytes!({:?})),",
            rel,
            abs_str.to_string_lossy()
        )
        .unwrap();
    }
    writeln!(f, "];").unwrap();

    // Also embed tray icons from ../src-tauri/icons so the Kylin binary is 100% self-contained.
    let icon_32 = manifest_dir
        .join("..")
        .join("src-tauri")
        .join("icons")
        .join("32x32.png");
    let icon_128 = manifest_dir
        .join("..")
        .join("src-tauri")
        .join("icons")
        .join("128x128.png");
    println!("cargo:rerun-if-changed={}", icon_32.display());
    println!("cargo:rerun-if-changed={}", icon_128.display());
    writeln!(
        f,
        "pub static TRAY_ICON_PNG: &[u8] = include_bytes!({:?});",
        icon_128
            .canonicalize()
            .unwrap_or(icon_128)
            .to_string_lossy()
    )
    .unwrap();
    writeln!(
        f,
        "pub static TRAY_ICON_SMALL_PNG: &[u8] = include_bytes!({:?});",
        icon_32
            .canonicalize()
            .unwrap_or(icon_32)
            .to_string_lossy()
    )
    .unwrap();
}

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let out_dir = PathBuf::from(env::var("OUT_DIR").unwrap());

    generate_embedded_assets(&manifest_dir, &out_dir);

    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os != "linux" {
        return;
    }

    println!("cargo:rerun-if-changed=src/gtk_bridge.c");

    // Link strictly against GTK3 + WebKitGTK-4.0 (libsoup2, Ubuntu 20.04 / Kylin V10 SP1 ABI).
    // NEVER link against webkit2gtk-4.1 or libsoup-3.0 in this crate!
    // Probe with cargo_metadata(false) first so we can compile our static C bridge
    // BEFORE emitting dynamic GTK/WebKit link flags (required by GNU ld --as-needed,
    // especially when cross-linking aarch64).
    let gtk = pkg_config::Config::new()
        .atleast_version("3.22")
        .cargo_metadata(false)
        .probe("gtk+-3.0")
        .expect("pkg-config could not find gtk+-3.0 (install libgtk-3-dev)");
    let webkit = pkg_config::Config::new()
        .atleast_version("2.22")
        .cargo_metadata(false)
        .probe("webkit2gtk-4.0")
        .expect("pkg-config could not find webkit2gtk-4.0 (install libwebkit2gtk-4.0-dev)");

    let mut build = cc::Build::new();
    build.file("src/gtk_bridge.c");
    build.flag_if_supported("-std=c99");
    build.flag_if_supported("-Wall");
    build.flag_if_supported("-Wextra");
    build.flag_if_supported("-Wno-unused-parameter");
    build.flag_if_supported("-Wno-deprecated-declarations");
    build.define("_GNU_SOURCE", None);

    for inc in gtk.include_paths.iter().chain(webkit.include_paths.iter()) {
        build.include(inc);
    }

    build.compile("kuro_gtk_bridge");

    // Emit dynamic library flags AFTER libkuro_gtk_bridge.a so --as-needed keeps all GTK/WebKit symbols.
    let _ = pkg_config::Config::new()
        .atleast_version("2.22")
        .probe("webkit2gtk-4.0")
        .expect("pkg-config could not emit webkit2gtk-4.0 link flags");
    let _ = pkg_config::Config::new()
        .atleast_version("3.22")
        .probe("gtk+-3.0")
        .expect("pkg-config could not emit gtk+-3.0 link flags");
    println!("cargo:rustc-link-lib=dl");
    println!("cargo:rustc-link-lib=pthread");
}
