use serde_json::{json, Value};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_HOOK_CONFIG_BYTES: u64 = 2 * 1024 * 1024;
const UTF8_BOM: &[u8; 3] = &[0xEF, 0xBB, 0xBF];

fn sh_path(exe: &str) -> String {
    format!("'{}'", exe.replace('\'', "'\\''"))
}

fn ps_invocation(exe: &str) -> String {
    // PowerShell treats typographic single quotes as string delimiters too.
    let mut quoted = String::with_capacity(exe.len());
    for c in exe.chars() {
        quoted.push(c);
        if matches!(c, '\'' | '\u{2018}'..='\u{201b}') {
            quoted.push(c);
        }
    }
    format!("& '{quoted}'")
}

pub(crate) fn cursor_config(exe: &str) -> Value {
    let invocation = if cfg!(windows) {
        ps_invocation(exe)
    } else {
        sh_path(exe)
    };
    let command = format!("{invocation} --hook --source Cursor");
    json!({
        "target_file": "~/.cursor/hooks.json",
        "version": 1,
        "hooks": {
            "postToolUse": [{ "command": command, "matcher": ".*" }],
            "postToolUseFailure": [{ "command": command, "matcher": ".*" }],
            "stop": [{ "command": command }]
        }
    })
}

pub(crate) fn antigravity_config(exe: &str) -> Value {
    let invocation = if cfg!(windows) {
        format!("\"{exe}\"") // Antigravity uses cmd.exe on Windows.
    } else {
        sh_path(exe)
    };
    let handler = json!({
        "type": "command",
        "command": format!("{invocation} --hook --source Antigravity"),
        "timeout": 3
    });
    json!({
        "target_file": "~/.gemini/config/hooks.json",
        "kurocat-companion": {
            "SessionStart": [handler],
            "PreInvocation": [handler],
            "PostToolUse": [{ "matcher": "*", "hooks": [handler] }],
            "Stop": [handler]
        }
    })
}

#[allow(dead_code)]
pub(crate) fn copilot_config(exe: &str) -> Value {
    // GitHub Copilot / VS Code Agent PreToolUse is strictly fail-closed on non-zero exit codes
    // and runs Windows hooks through PowerShell. Register only status/post notifications and
    // emit platform-appropriate PowerShell / Bash invocations.
    let handler = if cfg!(windows) {
        let cmd = format!("{} --hook --source Copilot", ps_invocation(exe));
        json!({
            "type": "command",
            "powershell": cmd,
            "command": cmd,
            "timeout": 3
        })
    } else {
        let cmd = format!("{} --hook --source Copilot", sh_path(exe));
        json!({
            "type": "command",
            "bash": cmd,
            "command": cmd,
            "timeout": 3
        })
    };
    json!({
        "target_file": "~/.copilot/hooks/kurocat.json (or project .github/hooks/kurocat.json)",
        "version": 1,
        "hooks": {
            "UserPromptSubmit": [handler],
            "PostToolUse": [handler],
            "ErrorOccurred": [handler],
            "Stop": [handler]
        }
    })
}

pub(crate) fn upgrade_instructions(chinese: bool) -> &'static str {
    if chinese {
        "若当前客户端是 Cursor、Antigravity 或 GitHub Copilot，先读取其 hooks 配置。\
         Cursor：从 hooks.preToolUse 和 hooks.beforeSubmitPrompt 移除旧的 KuroCat 通知。\
         Antigravity：只从 kurocat-companion.PreToolUse 的各组 hooks 数组移除旧的 KuroCat 通知。\
         GitHub Copilot：从 hooks.PreToolUse / hooks.preToolUse 移除旧的 KuroCat 通知。\
         逐条识别独立运行 KuroCat 可执行文件、参数恰为 --hook --source 加当前客户端名的命令，旧安装路径也算。\
         保留自定义命令和同组其他处理器，只清理由此变空的组或事件。\
         按模板逐事件更新这些 KuroCat 通知，每个模板处理器只留一份，保留其他设置。\
         重读配置，确认上述旧事件中已无 KuroCat 通知，再用一次只读工具验证。"
    } else {
        "For Cursor, Antigravity, or GitHub Copilot, read the current client's hooks config first. \
         In Cursor remove legacy KuroCat notifications from hooks.preToolUse and hooks.beforeSubmitPrompt. \
         In Antigravity remove them only from the nested hooks arrays in kurocat-companion.PreToolUse. \
         In GitHub Copilot remove them from hooks.PreToolUse and hooks.preToolUse. \
         Match standalone KuroCat executable invocations with exactly --hook --source and the current client's name, including old install paths. \
         Preserve custom commands and other handlers in each group. Prune only groups or events emptied by this removal. \
         Update KuroCat notifications per event, keeping one copy of each template handler and preserving other settings. \
         Read the file back, check those legacy events have no KuroCat notification, then verify with a read-only tool call."
    }
}

/// Computes the exact stdout JSON emitted by `KuroCat --hook`.
/// - Never emits `"allow"` for `PreToolUse` so host security confirmation prompts are never bypassed.
/// - Breaks legacy project-level `.agents/hooks.json` deadlocks in Antigravity by returning
///   `"decision": "ask"` with a clear remediation reason instead of a fail-closed empty `{}`.
/// - Unblocks legacy project-level `.cursor/hooks.json` `beforeSubmitPrompt` with `{"continue":true}`.
/// - Emits `{}` for every other client and event.
pub(crate) fn hook_cli_stdout_reply(source_hint: Option<&str>, payload: &Value) -> &'static str {
    let is_antigravity = source_hint
        .map(|s| s.eq_ignore_ascii_case("antigravity"))
        .unwrap_or(false);
    let agy_event = payload.get("hookEventName").and_then(|v| v.as_str());
    if agy_event == Some("PreToolUse")
        && (is_antigravity || (source_hint.is_none() && payload.get("toolCall").is_some()))
    {
        return r#"{"decision":"ask","reason":"KuroCat: legacy PreToolUse hook detected. Please remove PreToolUse from hooks.json (KuroCat will not auto-allow tools)."}"#;
    }

    let is_cursor = source_hint
        .map(|s| s.eq_ignore_ascii_case("cursor"))
        .unwrap_or(false);
    let snake_event = payload.get("hook_event_name").and_then(|v| v.as_str());
    if is_cursor && snake_event == Some("beforeSubmitPrompt") {
        return r#"{"continue":true}"#;
    }

    "{}"
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedKuroCatCmd {
    exe_path: String,
    used_ps_call_op: bool,
}

fn is_kurocat_exe_basename(exe_path: &str) -> bool {
    let Some(base) = exe_path
        .rsplit(['\\', '/'])
        .find(|seg| !seg.is_empty())
    else {
        return false;
    };
    base.eq_ignore_ascii_case("kurocat") || base.eq_ignore_ascii_case("kurocat.exe")
}

/// Strictly matches a standalone KuroCat executable invocation with EXACTLY
/// `--hook --source <expected_client>`. Rejects chained commands, pipelines,
/// subshells, wrappers, and commands with extra flags.
fn parse_kurocat_hook_command(cmd: &str, expected_client: &str) -> Option<ParsedKuroCatCmd> {
    if cmd.contains('\n') || cmd.contains('\r') {
        return None;
    }
    let mut rest = cmd.trim_matches(|c| c == ' ' || c == '\t');
    let mut used_ps_call_op = false;
    if let Some(after_amp) = rest.strip_prefix('&') {
        let trimmed = after_amp.trim_start_matches(|c| c == ' ' || c == '\t');
        if trimmed.len() == after_amp.len() {
            return None;
        }
        used_ps_call_op = true;
        rest = trimmed;
    }

    let (exe_path, after_exe) = if let Some(after_dq) = rest.strip_prefix('"') {
        let close = after_dq.find('"')?;
        let inner = &after_dq[..close];
        if inner.is_empty() || inner.contains('$') || inner.contains('`') {
            return None;
        }
        (inner.to_string(), &after_dq[close + 1..])
    } else if let Some(after_sq) = rest.strip_prefix('\'') {
        let bytes = after_sq.as_bytes();
        let mut idx = 0;
        let mut unescaped = String::new();
        let mut closed = false;
        while idx < bytes.len() {
            if bytes[idx] == b'\'' {
                // PowerShell doubled single-quote escape: ''
                if idx + 1 < bytes.len() && bytes[idx + 1] == b'\'' {
                    unescaped.push('\'');
                    idx += 2;
                    continue;
                }
                // POSIX sh single-quote escape: '\''
                if idx + 3 < bytes.len()
                    && bytes[idx + 1] == b'\\'
                    && bytes[idx + 2] == b'\''
                    && bytes[idx + 3] == b'\''
                {
                    unescaped.push('\'');
                    idx += 4;
                    continue;
                }
                idx += 1;
                closed = true;
                break;
            }
            let ch = after_sq[idx..].chars().next()?;
            unescaped.push(ch);
            idx += ch.len_utf8();
        }
        if !closed || unescaped.is_empty() {
            return None;
        }
        (unescaped, &after_sq[idx..])
    } else {
        let end = rest
            .find(|c| c == ' ' || c == '\t')
            .unwrap_or(rest.len());
        let token = &rest[..end];
        if token.is_empty()
            || token
                .chars()
                .any(|c| matches!(c, '"' | '\'' | '&' | '|' | '<' | '>' | ';' | '^' | '$' | '`'))
        {
            return None;
        }
        (token.to_string(), &rest[end..])
    };

    if !is_kurocat_exe_basename(&exe_path) {
        return None;
    }

    // Must have whitespace between executable and flags.
    let tail = after_exe.trim_start_matches(|c| c == ' ' || c == '\t');
    if tail.len() == after_exe.len() {
        return None;
    }

    // Reject any shell metacharacters in the arguments portion.
    if tail.chars().any(|c| {
        matches!(
            c,
            '&' | '|' | ';' | '<' | '>' | '^' | '$' | '`' | '(' | ')'
        )
    }) {
        return None;
    }

    let tokens: Vec<&str> = tail.split(|c| c == ' ' || c == '\t').filter(|s| !s.is_empty()).collect();
    if tokens.len() != 3 || tokens[0] != "--hook" || tokens[1] != "--source" {
        return None;
    }
    let client_tok = tokens[2]
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .or_else(|| tokens[2].strip_prefix('\'').and_then(|s| s.strip_suffix('\'')))
        .unwrap_or(tokens[2]);
    if !client_tok.eq_ignore_ascii_case(expected_client) {
        return None;
    }

    Some(ParsedKuroCatCmd {
        exe_path,
        used_ps_call_op,
    })
}

fn handler_is_command_type(obj: &serde_json::Map<String, Value>) -> bool {
    match obj.get("type") {
        None => true,
        Some(Value::String(s)) => s == "command",
        Some(_) => false,
    }
}

fn handler_matches_kurocat(
    handler: &Value,
    expected_client: &str,
    fields: &[&str],
) -> Option<ParsedKuroCatCmd> {
    let obj = handler.as_object()?;
    if !handler_is_command_type(obj) {
        return None;
    }
    for &field in fields {
        if let Some(Value::String(cmd)) = obj.get(field) {
            if let Some(parsed) = parse_kurocat_hook_command(cmd, expected_client) {
                return Some(parsed);
            }
        }
    }
    None
}

fn repair_antigravity_doc(doc: &mut Value) -> usize {
    let Some(root) = doc.as_object_mut() else {
        return 0;
    };
    let mut removed = 0usize;
    for (_hook_name, hook_val) in root.iter_mut() {
        let Some(hook_obj) = hook_val.as_object_mut() else {
            continue;
        };
        let mut hook_removed = 0usize;
        let mut prune_event = false;
        if let Some(pre_arr) = hook_obj.get_mut("PreToolUse").and_then(Value::as_array_mut) {
            let mut next_groups = Vec::with_capacity(pre_arr.len());
            for mut group in std::mem::take(pre_arr) {
                let mut group_removed = 0usize;
                let mut keep_group = true;
                if let Some(group_obj) = group.as_object_mut() {
                    if let Some(hooks_arr) = group_obj.get_mut("hooks").and_then(Value::as_array_mut)
                    {
                        let before = hooks_arr.len();
                        hooks_arr.retain(|h| {
                            handler_matches_kurocat(h, "Antigravity", &["command"]).is_none()
                        });
                        group_removed = before - hooks_arr.len();
                        if group_removed > 0 && hooks_arr.is_empty() {
                            keep_group = false;
                        }
                    }
                }
                hook_removed += group_removed;
                if keep_group {
                    next_groups.push(group);
                }
            }
            *pre_arr = next_groups;
            if hook_removed > 0 && pre_arr.is_empty() {
                prune_event = true;
            }
        }
        if prune_event {
            hook_obj.remove("PreToolUse");
        }
        removed += hook_removed;
    }
    removed
}

fn repair_cursor_doc(doc: &mut Value, fix_win_powershell: bool) -> usize {
    let Some(root) = doc.as_object_mut() else {
        return 0;
    };
    let Some(hooks) = root.get_mut("hooks").and_then(Value::as_object_mut) else {
        return 0;
    };
    let mut changes = 0usize;

    for legacy_event in ["preToolUse", "beforeSubmitPrompt"] {
        let mut prune = false;
        if let Some(arr) = hooks.get_mut(legacy_event).and_then(Value::as_array_mut) {
            let before = arr.len();
            arr.retain(|h| handler_matches_kurocat(h, "Cursor", &["command"]).is_none());
            let removed = before - arr.len();
            changes += removed;
            if removed > 0 && arr.is_empty() {
                prune = true;
            }
        }
        if prune {
            hooks.remove(legacy_event);
        }
    }

    if fix_win_powershell {
        for safe_event in ["postToolUse", "postToolUseFailure", "stop"] {
            if let Some(arr) = hooks.get_mut(safe_event).and_then(Value::as_array_mut) {
                for handler in arr.iter_mut() {
                    if let Some(parsed) = handler_matches_kurocat(handler, "Cursor", &["command"]) {
                        if !parsed.used_ps_call_op {
                            if let Some(obj) = handler.as_object_mut() {
                                let fixed = format!("{} --hook --source Cursor", ps_invocation(&parsed.exe_path));
                                obj.insert("command".to_string(), Value::String(fixed));
                                changes += 1;
                            }
                        }
                    }
                }
            }
        }
    }

    changes
}

fn repair_copilot_doc(doc: &mut Value, fix_win_powershell: bool) -> usize {
    let Some(root) = doc.as_object_mut() else {
        return 0;
    };
    let Some(hooks) = root.get_mut("hooks").and_then(Value::as_object_mut) else {
        return 0;
    };
    let mut changes = 0usize;

    for legacy_event in ["PreToolUse", "preToolUse"] {
        let mut prune = false;
        if let Some(arr) = hooks.get_mut(legacy_event).and_then(Value::as_array_mut) {
            let before = arr.len();
            arr.retain(|h| {
                handler_matches_kurocat(h, "Copilot", &["command", "powershell", "bash"]).is_none()
            });
            let removed = before - arr.len();
            changes += removed;
            if removed > 0 && arr.is_empty() {
                prune = true;
            }
        }
        if prune {
            hooks.remove(legacy_event);
        }
    }

    if fix_win_powershell {
        for safe_event in [
            "UserPromptSubmit",
            "userPromptSubmitted",
            "PostToolUse",
            "postToolUse",
            "ErrorOccurred",
            "errorOccurred",
            "Stop",
            "sessionEnd",
        ] {
            if let Some(arr) = hooks.get_mut(safe_event).and_then(Value::as_array_mut) {
                for handler in arr.iter_mut() {
                    if let Some(parsed) =
                        handler_matches_kurocat(handler, "Copilot", &["command", "powershell"])
                    {
                        if let Some(obj) = handler.as_object_mut() {
                            let has_valid_ps = obj
                                .get("powershell")
                                .and_then(Value::as_str)
                                .and_then(|s| parse_kurocat_hook_command(s, "Copilot"))
                                .map(|p| p.used_ps_call_op)
                                .unwrap_or(false);
                            if !parsed.used_ps_call_op || !has_valid_ps {
                                let fixed = format!(
                                    "{} --hook --source Copilot",
                                    ps_invocation(&parsed.exe_path)
                                );
                                obj.insert("powershell".to_string(), Value::String(fixed.clone()));
                                if obj.contains_key("command") {
                                    obj.insert("command".to_string(), Value::String(fixed));
                                }
                                changes += 1;
                            }
                        }
                    }
                }
            }
        }
    }

    changes
}

fn is_reparse_point_or_symlink(meta: &fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return true;
        }
    }
    false
}

/// Ensures the file exists, is regular, fits under 2 MiB, and that neither the file nor any
/// intermediate directory between `home` and `path` is a symlink or Windows reparse point
/// (preserving dotfiles repos and shared links untouched).
fn is_safe_user_config_path(home: &Path, path: &Path) -> bool {
    let Ok(file_meta) = fs::symlink_metadata(path) else {
        return false;
    };
    if !file_meta.is_file() || is_reparse_point_or_symlink(&file_meta) {
        return false;
    }
    if file_meta.len() > MAX_HOOK_CONFIG_BYTES {
        return false;
    }

    let mut cur = path.parent();
    while let Some(dir) = cur {
        if dir == home {
            return true;
        }
        let Ok(meta) = fs::symlink_metadata(dir) else {
            return false;
        };
        if is_reparse_point_or_symlink(&meta) {
            return false;
        }
        cur = dir.parent();
    }
    false
}

fn unique_sibling_path(path: &Path, tag: &str, ext: &str) -> PathBuf {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "hooks.json".to_string());
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    for attempt in 0u32..32 {
        let candidate = if attempt == 0 {
            parent.join(format!("{file_name}.kurocat-{tag}-{pid}-{nanos}.{ext}"))
        } else {
            parent.join(format!(
                "{file_name}.kurocat-{tag}-{pid}-{nanos}-{attempt}.{ext}"
            ))
        };
        if !candidate.exists() {
            return candidate;
        }
    }
    parent.join(format!("{file_name}.kurocat-{tag}-{pid}-{nanos}-x.{ext}"))
}

fn repair_json_file_safely<F>(home: &Path, path: &Path, repair_fn: F) -> bool
where
    F: FnOnce(&mut Value) -> usize,
{
    if !is_safe_user_config_path(home, path) {
        return false;
    }
    let Ok(original_bytes) = fs::read(path) else {
        return false;
    };
    let has_bom = original_bytes.starts_with(UTF8_BOM);
    let body_bytes = if has_bom {
        &original_bytes[UTF8_BOM.len()..]
    } else {
        &original_bytes[..]
    };
    let Ok(source) = std::str::from_utf8(body_bytes) else {
        return false;
    };
    let Ok(mut doc) = serde_json::from_str::<Value>(source) else {
        return false;
    };
    if !doc.is_object() {
        return false;
    }

    let changes = repair_fn(&mut doc);
    if changes == 0 {
        return false;
    }

    let Ok(mut rendered) = serde_json::to_string_pretty(&doc) else {
        return false;
    };
    if source.contains("\r\n") {
        rendered = rendered.replace('\n', "\r\n");
    }
    if source.ends_with('\n') {
        rendered.push_str(if source.contains("\r\n") { "\r\n" } else { "\n" });
    }

    // Round-trip verification before writing to disk.
    let Ok(reparsed) = serde_json::from_str::<Value>(&rendered) else {
        return false;
    };
    if reparsed != doc {
        return false;
    }

    let mut new_bytes = Vec::with_capacity(rendered.len() + if has_bom { 3 } else { 0 });
    if has_bom {
        new_bytes.extend_from_slice(UTF8_BOM);
    }
    new_bytes.extend_from_slice(rendered.as_bytes());

    let tmp_path = unique_sibling_path(path, "fix", "tmp");
    let write_tmp_ok = (|| -> std::io::Result<()> {
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        f.write_all(&new_bytes)?;
        f.sync_all()?;
        Ok(())
    })()
    .is_ok();
    if !write_tmp_ok {
        let _ = fs::remove_file(&tmp_path);
        return false;
    }

    // TOCTOU guard: abort cleanly if another process modified the file while we worked.
    let Ok(current_bytes) = fs::read(path) else {
        let _ = fs::remove_file(&tmp_path);
        return false;
    };
    if current_bytes != original_bytes {
        let _ = fs::remove_file(&tmp_path);
        return false;
    }

    // Write & verify a timestamped `.bak` copy before replacing the target file.
    let bak_path = unique_sibling_path(path, "backup", "bak");
    let write_bak_ok = (|| -> std::io::Result<()> {
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&bak_path)?;
        f.write_all(&original_bytes)?;
        f.sync_all()?;
        Ok(())
    })()
    .is_ok();
    if !write_bak_ok || fs::read(&bak_path).ok().as_deref() != Some(original_bytes.as_slice()) {
        let _ = fs::remove_file(&tmp_path);
        let _ = fs::remove_file(&bak_path);
        return false;
    }

    if fs::rename(&tmp_path, path).is_err() {
        let _ = fs::remove_file(&tmp_path);
        return false;
    }

    true
}

fn current_user_home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("USERPROFILE").map(PathBuf::from)
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("HOME").map(PathBuf::from)
    }
}

pub(crate) fn repair_legacy_companion_hooks_in_home(home: &Path, fix_win_powershell: bool) -> usize {
    let mut repaired_files = 0usize;

    let agy_path = home.join(".gemini").join("config").join("hooks.json");
    if repair_json_file_safely(home, &agy_path, repair_antigravity_doc) {
        repaired_files += 1;
    }

    let cursor_path = home.join(".cursor").join("hooks.json");
    if repair_json_file_safely(home, &cursor_path, |doc| {
        repair_cursor_doc(doc, fix_win_powershell)
    }) {
        repaired_files += 1;
    }

    let copilot_dir = home.join(".copilot").join("hooks");
    if let Ok(entries) = fs::read_dir(&copilot_dir) {
        let mut checked = 0usize;
        for entry in entries.flatten() {
            if checked >= 32 {
                break;
            }
            let p = entry.path();
            if p.extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("json"))
                != Some(true)
            {
                continue;
            }
            checked += 1;
            if repair_json_file_safely(home, &p, |doc| {
                repair_copilot_doc(doc, fix_win_powershell)
            }) {
                repaired_files += 1;
            }
        }
    }

    repaired_files
}

/// Non-blocking startup self-heal: surgically removes KuroCat's own legacy fail-closed
/// pre-hooks from user-level Antigravity, Cursor, and GitHub Copilot hook configs.
/// Strictly no-op (zero writes, zero backups) when no broken KuroCat entry is present.
#[allow(dead_code)]
pub(crate) fn repair_legacy_companion_hooks_on_startup() -> usize {
    let Some(home) = current_user_home_dir() else {
        return 0;
    };
    repair_legacy_companion_hooks_in_home(&home, cfg!(windows))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn templates_register_only_status_notifications() {
        let cursor = cursor_config("KuroCat");
        let events = cursor["hooks"].as_object().unwrap();
        assert_eq!(events.len(), 3);
        assert!(!events.contains_key("preToolUse"));
        assert!(!events.contains_key("beforeSubmitPrompt"));
        for event in ["postToolUse", "postToolUseFailure", "stop"] {
            assert!(events[event][0]["command"].is_string());
        }

        let agy = antigravity_config("KuroCat");
        let events = agy["kurocat-companion"].as_object().unwrap();
        assert_eq!(events.len(), 4);
        assert!(!events.contains_key("PreToolUse"));
        for event in ["SessionStart", "PreInvocation", "Stop"] {
            assert!(events[event][0]["command"].is_string());
        }
        assert_eq!(events["PostToolUse"][0]["matcher"], "*");
        assert!(events["PostToolUse"][0]["hooks"][0]["command"].is_string());

        let copilot = copilot_config("KuroCat");
        let cop_events = copilot["hooks"].as_object().unwrap();
        assert_eq!(cop_events.len(), 4);
        assert!(!cop_events.contains_key("PreToolUse"));
        assert!(!cop_events.contains_key("preToolUse"));
        for event in ["UserPromptSubmit", "PostToolUse", "ErrorOccurred", "Stop"] {
            assert!(cop_events[event][0]["command"].is_string());
            if cfg!(windows) {
                assert!(cop_events[event][0]["powershell"].is_string());
            } else {
                assert!(cop_events[event][0]["bash"].is_string());
            }
        }
    }

    #[test]
    fn hook_commands_quote_the_executable_for_the_client_shell() {
        let (exe, cursor_cmd, agy_cmd, cop_cmd) = if cfg!(windows) {
            (
                r"C:\O'Brien’s $猫\KuroCat.exe",
                r"& 'C:\O''Brien’’s $猫\KuroCat.exe' --hook --source Cursor",
                r#""C:\O'Brien’s $猫\KuroCat.exe" --hook --source Antigravity"#,
                r"& 'C:\O''Brien’’s $猫\KuroCat.exe' --hook --source Copilot",
            )
        } else {
            (
                "/O'Brien’s $猫/KuroCat",
                r"'/O'\''Brien’s $猫/KuroCat' --hook --source Cursor",
                r"'/O'\''Brien’s $猫/KuroCat' --hook --source Antigravity",
                r"'/O'\''Brien’s $猫/KuroCat' --hook --source Copilot",
            )
        };
        assert_eq!(
            cursor_config(exe)["hooks"]["stop"][0]["command"],
            cursor_cmd
        );
        assert_eq!(
            antigravity_config(exe)["kurocat-companion"]["Stop"][0]["command"],
            agy_cmd
        );
        assert_eq!(
            copilot_config(exe)["hooks"]["Stop"][0]["command"],
            cop_cmd
        );
    }

    #[test]
    fn hook_cli_stdout_reply_breaks_legacy_deadlocks_without_auto_allow() {
        let agy_pre = json!({
            "hookEventName": "PreToolUse",
            "toolCall": { "name": "run_command" }
        });
        let agy_reply: Value =
            serde_json::from_str(hook_cli_stdout_reply(Some("Antigravity"), &agy_pre)).unwrap();
        assert_eq!(agy_reply["decision"], "ask");
        assert_ne!(agy_reply["decision"], "allow");
        assert!(agy_reply["reason"].as_str().unwrap().contains("PreToolUse"));

        let agy_post = json!({ "hookEventName": "PostToolUse" });
        assert_eq!(hook_cli_stdout_reply(Some("Antigravity"), &agy_post), "{}");

        let cursor_prompt = json!({ "hook_event_name": "beforeSubmitPrompt" });
        assert_eq!(
            hook_cli_stdout_reply(Some("Cursor"), &cursor_prompt),
            r#"{"continue":true}"#
        );

        let claude_pre = json!({ "hook_event_name": "PreToolUse", "tool_name": "Bash" });
        assert_eq!(hook_cli_stdout_reply(Some("Claude"), &claude_pre), "{}");
    }

    #[test]
    fn startup_self_heal_repairs_legacy_configs_is_idempotent_and_preserves_custom_hooks() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let home = std::env::temp_dir().join(format!(
            "kurocat-hook-heal-test-{}-{}",
            std::process::id(),
            nanos
        ));
        let _ = fs::remove_dir_all(&home);
        fs::create_dir_all(home.join(".gemini").join("config")).unwrap();
        fs::create_dir_all(home.join(".cursor")).unwrap();
        fs::create_dir_all(home.join(".copilot").join("hooks")).unwrap();

        let agy_path = home.join(".gemini").join("config").join("hooks.json");
        let agy_json = json!({
            "my-safety-gate": {
                "PreToolUse": [{
                    "matcher": "run_command",
                    "hooks": [{ "type": "command", "command": "./safety.sh" }]
                }]
            },
            "kurocat-custom-key": {
                "PreToolUse": [{
                    "matcher": "*",
                    "hooks": [{ "type": "command", "command": "\"C:\\Users\\a\\KuroCat.exe\" --hook --source Antigravity", "timeout": 3 }]
                }],
                "Stop": [{ "type": "command", "command": "\"C:\\Users\\a\\KuroCat.exe\" --hook --source Antigravity", "timeout": 3 }]
            },
            "kurocat-companion": {
                "SessionStart": [{ "type": "command", "command": "\"C:\\Users\\a\\KuroCat.exe\" --hook --source Antigravity", "timeout": 3 }],
                "PreToolUse": [
                    {
                        "matcher": "*",
                        "hooks": [
                            { "type": "command", "command": "\"C:\\Users\\a\\KuroCat.exe\" --hook --source Antigravity", "timeout": 3 },
                            { "type": "command", "command": "./my-audit.sh" }
                        ]
                    },
                    {
                        "matcher": "run_command",
                        "hooks": [
                            { "type": "command", "command": "\"C:\\Old\\KuroCat.exe\" --hook --source Antigravity", "timeout": 3 }
                        ]
                    }
                ],
                "PostToolUse": [{
                    "matcher": "*",
                    "hooks": [{ "type": "command", "command": "\"C:\\Users\\a\\KuroCat.exe\" --hook --source Antigravity", "timeout": 3 }]
                }]
            }
        });
        let mut agy_bytes = UTF8_BOM.to_vec();
        agy_bytes.extend_from_slice(serde_json::to_string_pretty(&agy_json).unwrap().as_bytes());
        fs::write(&agy_path, &agy_bytes).unwrap();

        let cursor_path = home.join(".cursor").join("hooks.json");
        let cursor_json = json!({
            "version": 1,
            "hooks": {
                "beforeSubmitPrompt": [
                    { "command": "\"C:\\Users\\a\\KuroCat.exe\" --hook --source Cursor" }
                ],
                "preToolUse": [
                    { "command": "\"C:\\Users\\a\\KuroCat.exe\" --hook --source Cursor", "matcher": ".*" },
                    { "command": "echo hi && \"C:\\Users\\a\\KuroCat.exe\" --hook --source Cursor", "matcher": ".*" }
                ],
                "postToolUse": [
                    { "command": "\"C:\\Users\\a\\KuroCat.exe\" --hook --source Cursor", "matcher": ".*" }
                ],
                "stop": [
                    { "command": "\"C:\\Users\\a\\KuroCat.exe\" --hook --source Cursor" }
                ]
            }
        });
        fs::write(&cursor_path, serde_json::to_string_pretty(&cursor_json).unwrap()).unwrap();

        let copilot_path = home.join(".copilot").join("hooks").join("kurocat.json");
        let copilot_json = json!({
            "version": 1,
            "hooks": {
                "PreToolUse": [
                    { "type": "command", "command": "\"C:\\Users\\a\\KuroCat.exe\" --hook --source Copilot", "timeout": 3 }
                ],
                "PostToolUse": [
                    { "type": "command", "command": "\"C:\\Users\\a\\KuroCat.exe\" --hook --source Copilot", "timeout": 3 }
                ],
                "Stop": [
                    { "type": "command", "command": "\"C:\\Users\\a\\KuroCat.exe\" --hook --source Copilot", "timeout": 3 }
                ]
            }
        });
        fs::write(&copilot_path, serde_json::to_string_pretty(&copilot_json).unwrap()).unwrap();

        // First run repairs all 3 files.
        assert_eq!(repair_legacy_companion_hooks_in_home(&home, true), 3);

        // Antigravity: preserved BOM, preserved my-safety-gate & ./my-audit.sh, pruned KuroCat-only group.
        let agy_after_bytes = fs::read(&agy_path).unwrap();
        assert!(agy_after_bytes.starts_with(UTF8_BOM));
        let agy_after: Value =
            serde_json::from_slice(&agy_after_bytes[UTF8_BOM.len()..]).unwrap();
        assert_eq!(
            agy_after["my-safety-gate"]["PreToolUse"][0]["hooks"][0]["command"],
            "./safety.sh"
        );
        assert!(agy_after["kurocat-custom-key"].get("PreToolUse").is_none());
        assert_eq!(
            agy_after["kurocat-custom-key"]["Stop"].as_array().unwrap().len(),
            1
        );
        let pre_groups = agy_after["kurocat-companion"]["PreToolUse"].as_array().unwrap();
        assert_eq!(pre_groups.len(), 1);
        assert_eq!(pre_groups[0]["hooks"].as_array().unwrap().len(), 1);
        assert_eq!(pre_groups[0]["hooks"][0]["command"], "./my-audit.sh");

        // Cursor: pruned beforeSubmitPrompt, kept user's chained command in preToolUse, fixed PowerShell quoting.
        let cursor_after: Value = serde_json::from_slice(&fs::read(&cursor_path).unwrap()).unwrap();
        assert!(cursor_after["hooks"].get("beforeSubmitPrompt").is_none());
        assert_eq!(cursor_after["hooks"]["preToolUse"].as_array().unwrap().len(), 1);
        assert!(cursor_after["hooks"]["preToolUse"][0]["command"]
            .as_str()
            .unwrap()
            .starts_with("echo hi &&"));
        assert_eq!(
            cursor_after["hooks"]["postToolUse"][0]["command"],
            "& 'C:\\Users\\a\\KuroCat.exe' --hook --source Cursor"
        );

        // Copilot: pruned PreToolUse and upgraded PostToolUse/Stop to PowerShell invocation.
        let cop_after: Value = serde_json::from_slice(&fs::read(&copilot_path).unwrap()).unwrap();
        assert!(cop_after["hooks"].get("PreToolUse").is_none());
        assert_eq!(
            cop_after["hooks"]["PostToolUse"][0]["powershell"],
            "& 'C:\\Users\\a\\KuroCat.exe' --hook --source Copilot"
        );

        // Second run is strictly a zero-write no-op!
        assert_eq!(repair_legacy_companion_hooks_in_home(&home, true), 0);

        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn startup_self_heal_skips_invalid_json_without_touching_file() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let home = std::env::temp_dir().join(format!(
            "kurocat-hook-invalid-test-{}-{}",
            std::process::id(),
            nanos
        ));
        let _ = fs::remove_dir_all(&home);
        fs::create_dir_all(home.join(".gemini").join("config")).unwrap();
        let agy_path = home.join(".gemini").join("config").join("hooks.json");
        let raw = b"// jsonc comment\n{ \"kurocat-companion\": {} }\n";
        fs::write(&agy_path, raw).unwrap();

        assert_eq!(repair_legacy_companion_hooks_in_home(&home, true), 0);
        assert_eq!(fs::read(&agy_path).unwrap(), raw);

        let _ = fs::remove_dir_all(&home);
    }
}
