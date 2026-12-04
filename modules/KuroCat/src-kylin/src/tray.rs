//! Native Kylin V10 / Linux system tray menu (AppIndicator3 -> Ayatana -> GtkStatusIcon)
//! powered by KuroCat's shared 9-locale i18n catalog.

use crate::cats::{all_cats, CatSkinConfig};
use crate::config::{save_settings, set_windows_autostart, AppSettings};
use crate::gtk_shell::{init_tray, set_tray_menu, TrayItemSpec};
use crate::i18n::{platform_click_through_key, platform_hover_fade_ctrl_key, t, tf};
use crate::updater::CURRENT_VERSION;
use crate::AppState;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager};

fn tray_tooltip(lang: &str, paused: bool) -> String {
    if paused {
        format!("KuroCat ({})", t(lang, "tray.pause_guard"))
    } else {
        t(lang, "tray.tooltip")
    }
}

fn format_tray_breed_label(lang: &str, cat: &CatSkinConfig) -> String {
    let display_name = if cat.builtin {
        let key = format!("breeds.{}", cat.id);
        let localized = t(lang, &key);
        if localized == key {
            cat.name.clone()
        } else {
            localized
        }
    } else {
        cat.name.clone()
    };
    if let Some(emoji) = cat
        .emoji
        .as_deref()
        .map(str::trim)
        .filter(|e| !e.is_empty())
    {
        if display_name.starts_with(emoji) {
            display_name
        } else {
            format!("{} {}", emoji, display_name)
        }
    } else {
        format!("🐱 {}", display_name)
    }
}

fn pause_guard_label(lang: &str, pause_hotkey: &str) -> String {
    let base = t(lang, "tray.pause_guard");
    if pause_hotkey.trim().is_empty() {
        base
    } else {
        format!("{} ({})", base, pause_hotkey.trim())
    }
}

pub fn build_tray_items(s: &AppSettings, paused: bool) -> Vec<TrayItemSpec> {
    let lang = &s.language;
    let mut items = Vec::with_capacity(64);

    items.push(TrayItemSpec::item("open_menu", t(lang, "tray.open_menu"), true));
    items.push(TrayItemSpec::item(
        "toggle_visible",
        t(lang, "tray.toggle_show"),
        true,
    ));
    items.push(TrayItemSpec::check(
        "pause_guard",
        pause_guard_label(lang, &s.pause_hotkey),
        paused,
    ));
    items.push(TrayItemSpec::item(
        "feed_treat",
        t(lang, "tray.feed_treat"),
        s.cat_breed != "dafeiyu",
    ));
    items.push(TrayItemSpec::separator());

    // Breeds submenu
    items.push(TrayItemSpec::submenu_start(t(lang, "tray.breed_menu")));
    for cat in all_cats() {
        items.push(TrayItemSpec::check(
            format!("breed:{}", cat.id),
            format_tray_breed_label(lang, &cat),
            s.cat_breed == cat.id,
        ));
    }
    items.push(TrayItemSpec::submenu_end());

    // Scale submenu
    items.push(TrayItemSpec::submenu_start(t(lang, "tray.scale_menu")));
    for (key, val) in [
        ("tray.scale_25", 0.25_f64),
        ("tray.scale_50", 0.50),
        ("tray.scale_75", 0.75),
        ("tray.scale_100", 1.00),
        ("tray.scale_125", 1.25),
        ("tray.scale_150", 1.50),
    ] {
        let pct = (val * 100.0).round() as u32;
        items.push(TrayItemSpec::check(
            format!("scale:{}", pct),
            t(lang, key),
            (s.scale - val).abs() < 0.04,
        ));
    }
    items.push(TrayItemSpec::submenu_end());

    // Keyboard layout submenu
    items.push(TrayItemSpec::submenu_start(t(lang, "tray.kb_menu")));
    items.push(TrayItemSpec::check(
        "kb:65",
        t(lang, "tray.kb_65"),
        s.keyboard_layout == "65",
    ));
    items.push(TrayItemSpec::check(
        "kb:98",
        t(lang, "tray.kb_98"),
        s.keyboard_layout == "98",
    ));
    items.push(TrayItemSpec::check(
        "kb:108",
        t(lang, "tray.kb_108"),
        s.keyboard_layout == "108",
    ));
    items.push(TrayItemSpec::check(
        "kb:macbook",
        t(lang, "tray.kb_macbook"),
        s.keyboard_layout == "macbook",
    ));
    items.push(TrayItemSpec::submenu_start(t(lang, "menu.kb_finish")));
    items.push(TrayItemSpec::check(
        "finish:black",
        t(lang, "menu.kb_black"),
        !s.white_keyboard,
    ));
    items.push(TrayItemSpec::check(
        "finish:white",
        t(lang, "menu.kb_white"),
        s.white_keyboard,
    ));
    items.push(TrayItemSpec::submenu_end());
    items.push(TrayItemSpec::separator());
    items.push(TrayItemSpec::check(
        "orient:cat",
        t(lang, "tray.kb_cat"),
        s.keyboard_orientation != "viewer",
    ));
    items.push(TrayItemSpec::check(
        "orient:viewer",
        t(lang, "tray.kb_viewer"),
        s.keyboard_orientation == "viewer",
    ));
    items.push(TrayItemSpec::submenu_end());

    // Tail key mode submenu
    items.push(TrayItemSpec::submenu_start(t(lang, "tray.tail_menu")));
    items.push(TrayItemSpec::check(
        "tail:smart",
        t(lang, "tray.tail_smart"),
        s.tail_key_mode == "smart",
    ));
    items.push(TrayItemSpec::check(
        "tail:custom",
        t(lang, "tray.tail_custom"),
        s.tail_key_mode == "custom",
    ));
    items.push(TrayItemSpec::check(
        "tail:edge",
        t(lang, "tray.tail_edge"),
        s.tail_key_mode == "edge",
    ));
    items.push(TrayItemSpec::check(
        "tail:off",
        t(lang, "tray.tail_off"),
        s.tail_key_mode == "off",
    ));
    items.push(TrayItemSpec::separator());
    items.push(TrayItemSpec::item(
        "tail_pick_keys",
        t(lang, "tray.tail_pick"),
        true,
    ));
    items.push(TrayItemSpec::submenu_end());

    // Appearance & Interaction submenu
    items.push(TrayItemSpec::submenu_start(t(lang, "tray.interact_menu")));
    items.push(TrayItemSpec::check(
        "render:3d",
        t(lang, "menu.render_3d"),
        s.render_mode != "2d",
    ));
    items.push(TrayItemSpec::check(
        "render:2d",
        t(lang, "menu.render_2d"),
        s.render_mode == "2d",
    ));
    items.push(TrayItemSpec::separator());
    items.push(TrayItemSpec::check(
        "toggle_lock",
        t(lang, platform_click_through_key()),
        s.click_through_locked,
    ));
    items.push(TrayItemSpec::submenu_start(t(lang, "tray.hover_fade_menu")));
    items.push(TrayItemSpec::check(
        "hover_fade:off",
        t(lang, "tray.hover_fade_off"),
        s.hover_fade_mode == "off",
    ));
    items.push(TrayItemSpec::check(
        "hover_fade:ctrl",
        t(lang, platform_hover_fade_ctrl_key()),
        s.hover_fade_mode == "ctrl",
    ));
    items.push(TrayItemSpec::check(
        "hover_fade:locked",
        t(lang, "tray.hover_fade_locked"),
        s.hover_fade_mode == "locked",
    ));
    items.push(TrayItemSpec::submenu_end());
    items.push(TrayItemSpec::check(
        "toggle_privacy",
        t(lang, "tray.privacy_guard"),
        s.privacy_password_guard,
    ));
    items.push(TrayItemSpec::check(
        "toggle_bubbles",
        t(lang, "tray.key_bubbles"),
        s.show_key_bubbles,
    ));
    items.push(TrayItemSpec::check(
        "toggle_sound",
        t(lang, "tray.sound_toggle"),
        s.sound_enabled,
    ));
    items.push(TrayItemSpec::check(
        "toggle_idle_purr",
        t(lang, "tray.idle_purr_toggle"),
        s.idle_purr_enabled,
    ));
    items.push(TrayItemSpec::check(
        "toggle_typing_sound",
        t(lang, "tray.typing_sound_toggle"),
        s.typing_sound_enabled,
    ));
    let effectively_muted = s.sound_muted || s.sound_volume <= 0.001;
    items.push(TrayItemSpec::submenu_start(t(lang, "tray.volume_menu")));
    for (id, label, val) in [
        ("vol:100", "100%", 1.00_f64),
        ("vol:75", "75%", 0.75),
        ("vol:50", "50%", 0.50),
        ("vol:25", "25%", 0.25),
    ] {
        items.push(TrayItemSpec::check(
            id,
            label,
            !effectively_muted && (s.sound_volume - val).abs() < 0.02,
        ));
    }
    items.push(TrayItemSpec::separator());
    items.push(TrayItemSpec::check(
        "toggle_mute",
        t(lang, "tray.sound_muted"),
        effectively_muted,
    ));
    items.push(TrayItemSpec::submenu_end());
    items.push(TrayItemSpec::submenu_end());

    // System submenu
    items.push(TrayItemSpec::submenu_start(t(lang, "tray.system_menu")));
    items.push(TrayItemSpec::check(
        "toggle_top",
        t(lang, "tray.always_on_top"),
        s.always_on_top,
    ));
    items.push(TrayItemSpec::check(
        "toggle_yield_fullscreen",
        t(lang, "tray.yield_on_fullscreen"),
        s.yield_on_fullscreen,
    ));
    items.push(TrayItemSpec::check(
        "toggle_autostart",
        t(lang, "tray.autostart"),
        s.autostart,
    ));
    items.push(TrayItemSpec::check(
        "toggle_mcp",
        t(lang, "tray.mcp_toggle"),
        s.mcp_enabled,
    ));
    items.push(TrayItemSpec::submenu_start(t(lang, "tray.fps_menu")));
    items.push(TrayItemSpec::check(
        "fps:0",
        t(lang, "tray.fps_auto"),
        s.fps_cap == 0,
    ));
    items.push(TrayItemSpec::check(
        "fps:60",
        t(lang, "tray.fps_60"),
        s.fps_cap == 60,
    ));
    items.push(TrayItemSpec::check(
        "fps:30",
        t(lang, "tray.fps_30"),
        s.fps_cap == 30,
    ));
    items.push(TrayItemSpec::submenu_end());
    items.push(TrayItemSpec::separator());
    let obs_port = if s.obs_port == 0 { 27421 } else { s.obs_port };
    items.push(TrayItemSpec::submenu_start(t(lang, "tray.obs_menu")));
    items.push(TrayItemSpec::check(
        "toggle_obs",
        tf(lang, "tray.obs_toggle", &[("port", obs_port.to_string())]),
        s.obs_enabled,
    ));
    items.push(TrayItemSpec::check(
        "toggle_obs_hide_pet",
        t(lang, "tray.obs_hide_pet"),
        s.obs_enabled && s.obs_hide_pet,
    ));
    items.push(TrayItemSpec::item(
        "obs_open_browser",
        t(lang, "tray.obs_open_browser"),
        true,
    ));
    items.push(TrayItemSpec::separator());
    items.push(TrayItemSpec::check(
        "toggle_live",
        t(lang, "tray.live_capture_toggle"),
        s.live_capture_enabled,
    ));
    items.push(TrayItemSpec::check(
        "toggle_live_hide_pet",
        t(lang, "tray.live_hide_pet"),
        s.live_capture_enabled && s.live_hide_pet,
    ));
    items.push(TrayItemSpec::separator());
    items.push(TrayItemSpec::submenu_start(t(
        lang,
        "tray.obs_eye_anchor_menu",
    )));
    for (anchor, key) in [
        ("center", "menu.obs_eye_anchor_center"),
        ("bottom-left", "menu.obs_eye_anchor_bottom_left"),
        ("bottom-right", "menu.obs_eye_anchor_bottom_right"),
        ("top-left", "menu.obs_eye_anchor_top_left"),
        ("top-right", "menu.obs_eye_anchor_top_right"),
        ("left", "menu.obs_eye_anchor_left"),
        ("right", "menu.obs_eye_anchor_right"),
    ] {
        items.push(TrayItemSpec::check(
            format!("obs_anchor:{}", anchor),
            t(lang, key),
            s.obs_eye_anchor == anchor,
        ));
    }
    items.push(TrayItemSpec::submenu_end());
    items.push(TrayItemSpec::submenu_end());
    items.push(TrayItemSpec::separator());
    items.push(TrayItemSpec::item(
        "desktop_shortcut",
        t(lang, "tray.desktop_shortcut"),
        true,
    ));
    items.push(TrayItemSpec::item(
        "reset_pos",
        t(lang, "tray.reset_pos"),
        true,
    ));
    items.push(TrayItemSpec::submenu_end());

    // Language submenu
    items.push(TrayItemSpec::submenu_start(t(lang, "tray.lang_menu")));
    for (code, label) in [
        ("auto", t(lang, "tray.lang_auto")),
        ("zh-CN", "简体中文".to_string()),
        ("zh-TW", "繁體中文".to_string()),
        ("en-US", "English".to_string()),
        ("ja-JP", "日本語".to_string()),
        ("ko-KR", "한국어".to_string()),
        ("es-ES", "Español".to_string()),
        ("pt-BR", "Português".to_string()),
        ("ru-RU", "Русский".to_string()),
        ("de-DE", "Deutsch".to_string()),
    ] {
        items.push(TrayItemSpec::check(
            format!("lang:{}", code),
            label,
            s.language == code,
        ));
    }
    items.push(TrayItemSpec::submenu_end());

    items.push(TrayItemSpec::separator());
    items.push(TrayItemSpec::item(
        "check_update",
        tf(lang, "tray.check_update", &[("ver", CURRENT_VERSION.to_string())]),
        true,
    ));
    items.push(TrayItemSpec::item("quit", t(lang, "tray.quit"), true));

    items
}

pub fn setup_tray(app: &AppHandle, initial: &AppSettings) {
    let (icon_dir, tray_png) = crate::assets::materialize_tray_icons();
    let paused = app.state::<AppState>().paused_guard.load(Ordering::SeqCst);
    let tip = tray_tooltip(&initial.language, paused);
    let _ = init_tray(
        &icon_dir.to_string_lossy(),
        "kurocat-tray",
        &tray_png.to_string_lossy(),
        &tip,
    );
    set_tray_menu(build_tray_items(initial, paused), tip);
}

pub fn sync_tray_from_app(app: &AppHandle) {
    let state = app.state::<AppState>();
    let s = state.settings.lock().unwrap().clone();
    let paused = state.paused_guard.load(Ordering::SeqCst);
    let tip = tray_tooltip(&s.language, paused);
    set_tray_menu(build_tray_items(&s, paused), tip);
}

pub fn set_pause_guard(app: &AppHandle, paused: bool) -> bool {
    let state = app.state::<AppState>();
    state.paused_guard.store(paused, Ordering::SeqCst);
    crate::input_hook::set_hooks_paused(paused);

    let should_hide = {
        let s = state.settings.lock().unwrap();
        crate::app::should_hide_desktop_pet(&s)
    };
    crate::app::set_pet_visible(app, !paused && !should_hide);
    let _ = app.emit("kuro-pause-guard", paused);
    sync_tray_from_app(app);
    paused
}

pub fn toggle_pause_guard(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let next = !state.paused_guard.load(Ordering::SeqCst);
    set_pause_guard(app, next)
}

pub fn handle_tray_action(app: &AppHandle, id: &str) {
    match id {
        "open_menu" => {
            let _ = crate::app::open_context_menu_from_tray(app);
        }
        "toggle_visible" => {
            let state = app.state::<AppState>();
            if state.paused_guard.load(Ordering::SeqCst) {
                set_pause_guard(app, false);
                let updated = {
                    let mut s = state.settings.lock().unwrap();
                    if s.obs_hide_pet || s.live_hide_pet {
                        s.obs_hide_pet = false;
                        s.live_hide_pet = false;
                        save_settings(&s);
                        Some(s.clone())
                    } else {
                        None
                    }
                };
                if let Some(updated) = updated {
                    sync_tray_from_app(app);
                    let _ = app.emit("kuro-settings", updated);
                }
                crate::app::set_pet_visible(app, true);
            } else {
                let next_vis = !crate::app::is_pet_visible(app);
                if next_vis {
                    let updated = {
                        let mut s = state.settings.lock().unwrap();
                        if s.obs_hide_pet || s.live_hide_pet {
                            s.obs_hide_pet = false;
                            s.live_hide_pet = false;
                            save_settings(&s);
                            Some(s.clone())
                        } else {
                            None
                        }
                    };
                    if let Some(updated) = updated {
                        sync_tray_from_app(app);
                        let _ = app.emit("kuro-settings", updated);
                    }
                }
                crate::app::set_pet_visible(app, next_vis);
            }
        }
        "pause_guard" => {
            toggle_pause_guard(app);
        }
        "feed_treat" => {
            crate::app::trigger_treat_feed_internal(app, None);
        }
        "tail_pick_keys" => {
            crate::app::close_context_menu(app);
            crate::app::set_pet_visible(app, true);
            let _ = app.emit("kuro-open-tail-picker", ());
        }
        "obs_open_browser" => {
            let mut patch = app.state::<AppState>().settings.lock().unwrap().clone();
            if patch.obs_port == 0 {
                patch.obs_port = 27421;
            }
            let port = patch.obs_port;
            if !patch.obs_enabled {
                patch.obs_enabled = true;
                let _ = crate::app::update_settings(app, patch);
            } else {
                crate::obs::sync_obs_server(app, true, port);
            }
            crate::updater::open_url_in_browser(&crate::obs::obs_url(port));
        }
        "reset_pos" => {
            crate::app::reset_window_position(app);
        }
        "desktop_shortcut" => {
            let _ = crate::config::create_desktop_shortcut();
        }
        "check_update" => {
            let app_clone = app.clone();
            let lang = app
                .state::<AppState>()
                .settings
                .lock()
                .unwrap()
                .language
                .clone();
            crate::app::set_pet_visible(app, true);
            let _ = app_clone.emit(
                "kuro-update-status",
                crate::updater::UpdateProgressEvent {
                    stage: "checking".to_string(),
                    message: t(&lang, "toast.checking"),
                    info: None,
                },
            );
            std::thread::spawn(move || match crate::updater::check_latest_update() {
                Ok(info) => {
                    let (stage, msg) = if info.has_update {
                        (
                            "available",
                            tf(
                                &lang,
                                "toast.available",
                                &[("ver", info.latest_version.clone())],
                            ),
                        )
                    } else {
                        (
                            "up_to_date",
                            tf(
                                &lang,
                                "toast.up_to_date",
                                &[("ver", info.current_version.clone())],
                            ),
                        )
                    };
                    let _ = app_clone.emit(
                        "kuro-update-status",
                        crate::updater::UpdateProgressEvent {
                            stage: stage.to_string(),
                            message: msg,
                            info: Some(info),
                        },
                    );
                }
                Err(err) => {
                    let _ = app_clone.emit(
                        "kuro-update-status",
                        crate::updater::UpdateProgressEvent {
                            stage: "error".to_string(),
                            message: err,
                            info: None,
                        },
                    );
                }
            });
        }
        "quit" => {
            crate::app::quit_app(app);
        }
        _ => {
            let mut patch = app.state::<AppState>().settings.lock().unwrap().clone();
            let mut changed = true;
            if let Some(breed) = id.strip_prefix("breed:") {
                patch.cat_breed = breed.to_string();
            } else if let Some(pct_s) = id.strip_prefix("scale:") {
                if let Ok(pct) = pct_s.parse::<f64>() {
                    patch.scale = (pct / 100.0).clamp(0.20, 1.50);
                } else {
                    changed = false;
                }
            } else if let Some(kb) = id.strip_prefix("kb:") {
                patch.keyboard_layout = kb.to_string();
            } else if let Some(finish) = id.strip_prefix("finish:") {
                patch.white_keyboard = finish == "white";
            } else if let Some(orient) = id.strip_prefix("orient:") {
                patch.keyboard_orientation = orient.to_string();
            } else if let Some(tail) = id.strip_prefix("tail:") {
                patch.tail_key_mode = tail.to_string();
            } else if let Some(hf) = id.strip_prefix("hover_fade:") {
                patch.hover_fade_mode = hf.to_string();
            } else if let Some(anchor) = id.strip_prefix("obs_anchor:") {
                patch.obs_eye_anchor = anchor.to_string();
            } else if let Some(fps_s) = id.strip_prefix("fps:") {
                if let Ok(fps) = fps_s.parse::<u16>() {
                    patch.fps_cap = fps;
                } else {
                    changed = false;
                }
            } else if let Some(vol_s) = id.strip_prefix("vol:") {
                if let Ok(pct) = vol_s.parse::<f64>() {
                    patch.sound_volume = (pct / 100.0).clamp(0.0, 1.0);
                    patch.sound_muted = false;
                } else {
                    changed = false;
                }
            } else if let Some(rm) = id.strip_prefix("render:") {
                patch.render_mode = rm.to_string();
            } else if let Some(lang) = id.strip_prefix("lang:") {
                patch.language = lang.to_string();
            } else {
                match id {
                    "toggle_lock" => patch.click_through_locked = !patch.click_through_locked,
                    "toggle_privacy" => {
                        patch.privacy_password_guard = !patch.privacy_password_guard
                    }
                    "toggle_bubbles" => patch.show_key_bubbles = !patch.show_key_bubbles,
                    "toggle_sound" => patch.sound_enabled = !patch.sound_enabled,
                    "toggle_idle_purr" => patch.idle_purr_enabled = !patch.idle_purr_enabled,
                    "toggle_typing_sound" => {
                        patch.typing_sound_enabled = !patch.typing_sound_enabled
                    }
                    "toggle_mute" => {
                        let currently_muted = patch.sound_muted || patch.sound_volume <= 0.001;
                        if currently_muted {
                            patch.sound_muted = false;
                            if patch.sound_volume <= 0.001 {
                                patch.sound_volume = 0.5;
                            }
                        } else {
                            patch.sound_muted = true;
                        }
                    }
                    "toggle_top" => patch.always_on_top = !patch.always_on_top,
                    "toggle_yield_fullscreen" => {
                        patch.yield_on_fullscreen = !patch.yield_on_fullscreen
                    }
                    "toggle_autostart" => {
                        let next = !patch.autostart;
                        if set_windows_autostart(next).is_ok() {
                            patch.autostart = next;
                            save_settings(&patch);
                        } else {
                            changed = false;
                        }
                    }
                    "toggle_mcp" => patch.mcp_enabled = !patch.mcp_enabled,
                    "toggle_obs" => patch.obs_enabled = !patch.obs_enabled,
                    "toggle_obs_hide_pet" => {
                        let next_hide = !(patch.obs_enabled && patch.obs_hide_pet);
                        if next_hide {
                            patch.obs_enabled = true;
                        }
                        patch.obs_hide_pet = next_hide;
                    }
                    "toggle_live" => patch.live_capture_enabled = !patch.live_capture_enabled,
                    "toggle_live_hide_pet" => {
                        let next_hide = !(patch.live_capture_enabled && patch.live_hide_pet);
                        if next_hide {
                            patch.live_capture_enabled = true;
                        }
                        patch.live_hide_pet = next_hide;
                    }
                    _ => changed = false,
                }
            }
            if changed {
                let _ = crate::app::update_settings(app, patch);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gtk_shell::{TRAY_ITEM_SUBMENU_END, TRAY_ITEM_SUBMENU_START};

    #[test]
    fn tray_menu_submenus_are_balanced_and_include_v519_controls() {
        let s = AppSettings::default();
        let items = build_tray_items(&s, false);
        let mut depth: i32 = 0;
        let mut max_depth: i32 = 0;
        for it in &items {
            if it.kind == TRAY_ITEM_SUBMENU_START {
                depth += 1;
                max_depth = max_depth.max(depth);
            } else if it.kind == TRAY_ITEM_SUBMENU_END {
                depth -= 1;
                assert!(depth >= 0, "unmatched submenu_end in tray menu");
            }
        }
        assert_eq!(depth, 0, "unclosed submenu_start in tray menu");
        assert!(max_depth < 8, "submenu nesting exceeds C stack[8]");

        let ids: Vec<&str> = items.iter().filter_map(|i| i.id.as_deref()).collect();
        for required in [
            "hover_fade:off",
            "hover_fade:ctrl",
            "hover_fade:locked",
            "toggle_idle_purr",
            "vol:100",
            "fps:0",
            "fps:60",
            "fps:30",
            "finish:black",
            "tail:smart",
            "obs_anchor:center",
            "obs_open_browser",
            "toggle_obs_hide_pet",
            "toggle_live_hide_pet",
        ] {
            assert!(ids.contains(&required), "missing tray item: {required}");
        }
        for forbidden in ["typing_sound_profile", "crown", "gold_rod"] {
            assert!(
                !ids.iter().any(|id| id.contains(forbidden)),
                "forbidden tray item matched {forbidden}"
            );
        }
    }
}
