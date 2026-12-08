use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io::Read;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, WebviewWindow};

const COMMAND_FILE: &str = "cat-activities-command.request";
const STATUS_FILE: &str = "cat-activities-state.json";
const ACCESS_FILE: &str = "cat-activities-access.json";
const MAX_COMMAND_SIZE: u64 = 512;
const MAX_COMMAND_AGE: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, Deserialize, Serialize)]
struct ActivityCommand {
    id: String,
    action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    flavor: Option<String>,
}

fn valid_command_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

impl ActivityCommand {
    fn valid(&self) -> bool {
        if !valid_command_id(&self.id) {
            return false;
        }
        match self.action.as_str() {
            "exchangeTreat" | "feedTreat" => {
                matches!(self.flavor.as_deref(), Some("chicken" | "salmon" | "lobster"))
            }
            "startFishing" | "stopFishing" | "setFishingCasual" | "setFishingFocus"
            | "startKnitting" | "stopKnitting" | "wearSantaHat" | "removeSantaHat"
            | "wearCrown" | "removeCrown" | "useGoldRod" | "useNormalRod" => self.flavor.is_none(),
            _ => false,
        }
    }
}

fn take_command(root: &Path, now: SystemTime) -> Option<ActivityCommand> {
    let request = root.join(COMMAND_FILE);
    let claimed = request.with_extension(format!("{}.processing", std::process::id()));
    // Claim the request first so deleting it cannot remove a concurrent replacement.
    fs::rename(request, &claimed).ok()?;
    let command = (|| {
        let file = fs::File::open(&claimed).ok()?;
        let metadata = file.metadata().ok()?;
        let age = match now.duration_since(metadata.modified().ok()?) {
            Ok(age) => age,
            Err(error) if error.duration() <= Duration::from_secs(1) => Duration::ZERO,
            Err(_) => return None,
        };
        if age > MAX_COMMAND_AGE || metadata.len() > MAX_COMMAND_SIZE {
            return None;
        }
        let mut bytes = Vec::new();
        file.take(MAX_COMMAND_SIZE + 1).read_to_end(&mut bytes).ok()?;
        if bytes.len() as u64 > MAX_COMMAND_SIZE {
            return None;
        }
        let command: ActivityCommand = serde_json::from_slice(&bytes).ok()?;
        command.valid().then_some(command)
    })();
    let _ = fs::remove_file(claimed);
    command
}

fn has_managed_access(root: &Path) -> bool {
    let mut bytes = Vec::new();
    fs::File::open(root.join(ACCESS_FILE))
        .and_then(|file| file.take(17).read_to_end(&mut bytes))
        .is_ok()
        && bytes.len() <= 16
        && matches!(serde_json::from_slice::<bool>(&bytes), Ok(true))
}

pub fn has_access(root: &Path) -> bool {
    std::env::var_os("DESKBOX_SEVENPAWS_HOME").is_none() || has_managed_access(root)
}

#[tauri::command]
pub fn get_cat_activity_access() -> bool {
    has_access(&crate::config::app_data_dir())
}

pub fn poll(app: &AppHandle, root: &Path, last_access: &mut bool) {
    let allowed = has_managed_access(root);
    if allowed != *last_access && app.emit_to("main", "cat-activity-access", allowed).is_ok() {
        *last_access = allowed;
    }
    if !allowed {
        let _ = fs::remove_file(root.join(COMMAND_FILE));
        return;
    }
    if let Some(command) = take_command(root, SystemTime::now()) {
        if has_managed_access(root) {
            let _ = app.emit_to("main", "cat-activity-action", command);
        }
    }
}

#[tauri::command]
pub fn publish_cat_activity_status(window: WebviewWindow, mut status: Value) -> Result<(), String> {
    if window.label() != "main" {
        return Err("请从桌面小猫更新玩法状态。".into());
    }
    let root = crate::config::app_data_dir();
    if std::env::var_os("DESKBOX_SEVENPAWS_HOME").is_none() {
        return Ok(());
    }
    let state = status.as_object_mut().ok_or("猫咪玩法状态无效。")?;
    if ["ready", "enabled", "supportsKnitting"]
        .iter()
        .any(|key| !state.get(*key).is_some_and(Value::is_boolean))
        || ["fishing", "knitting"]
            .iter()
            .any(|key| !state.get(*key).is_some_and(Value::is_object))
    {
        return Err("猫咪玩法状态无效。".into());
    }
    if !has_managed_access(&root) {
        state.insert("enabled".into(), Value::Bool(false));
    }
    let timestamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    state.insert("timestamp".into(), Value::from(timestamp));
    let json = serde_json::to_string(&status).map_err(|error| error.to_string())?;
    if json.len() > 16 * 1024 {
        return Err("猫咪玩法状态过大。".into());
    }
    crate::config::atomic_json_write(&root.join(STATUS_FILE), &json)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn managed_access_only_accepts_a_bounded_json_true() {
        let root = std::env::temp_dir().join(format!(
            "sevenpaws-activity-access-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        let path = root.join(ACCESS_FILE);
        assert!(!has_managed_access(&root));
        for (value, allowed) in [("true", true), (" false ", false), ("\"true\"", false),
            ("{\"allowed\":true}", false), ("true                 ", false)] {
            fs::write(&path, value).unwrap();
            assert_eq!(has_managed_access(&root), allowed);
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn activity_commands_are_validated_consumed_once_and_expire() {
        let root = std::env::temp_dir().join(format!(
            "sevenpaws-activity-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        let path = root.join(COMMAND_FILE);
        let id = "0123456789abcdef0123456789abcdef";
        for (action, flavor, valid) in [
            ("startFishing", None, true),
            ("startFishing", Some("chicken"), false),
            ("feedTreat", Some("salmon"), true),
            ("feedTreat", Some("fish"), false),
            ("exchangeTreat", None, false),
            ("unknown", None, false),
        ] {
            let body = serde_json::json!({"id": id, "action": action, "flavor": flavor});
            fs::write(&path, body.to_string()).unwrap();
            assert_eq!(take_command(&root, SystemTime::now()).is_some(), valid);
            assert!(take_command(&root, SystemTime::now()).is_none());
        }
        fs::write(&path, serde_json::json!({"id": id, "action": "stopFishing"}).to_string()).unwrap();
        let expired = fs::metadata(&path).unwrap().modified().unwrap() + MAX_COMMAND_AGE + Duration::from_secs(1);
        assert!(take_command(&root, expired).is_none());
        assert!(!path.exists());
        fs::remove_dir_all(root).unwrap();
    }
}
