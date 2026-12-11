use std::path::Path;

pub fn request_box_settings(root:&Path,now:u64)->Result<(),String> {
    crate::config::atomic_json_write(&root.join("open-box-settings.request"),&now.to_string())
}

pub fn take_appearance_request(root:&Path,now:u64)->bool {
    take_recent_request(root, "open-appearance-settings.request", now)
}

pub fn take_water_request(root: &Path, now: u64) -> bool {
    take_recent_request(root, "open-water-reminder.request", now)
}

fn take_recent_request(root: &Path, name: &str, now: u64) -> bool {
    let path = root.join(name);
    let Ok(text)=std::fs::read_to_string(&path) else{return false};
    // Consume once, including stale or invalid requests left by an earlier process.
    if std::fs::remove_file(&path).is_err(){return false;}
    text.len()<=32 && text.trim().parse::<u64>().ok().is_some_and(|time|
        time>=now.saturating_sub(15)&&time<=now.saturating_add(1))
}

#[cfg(test)]mod tests {
    use super::*;
    #[test]fn appearance_requests_are_recent_one_shot_and_isolated(){
        let root=std::env::temp_dir().join(format!("cat-navigation-{}-{}",std::process::id(),crate::now_millis()));
        std::fs::create_dir_all(&root).unwrap();
        let path=root.join("open-appearance-settings.request");
        assert!(!take_appearance_request(&root,100));
        for (text,valid) in [("100",true),("85",true),("84",false),("102",false),("invalid",false)] {
            std::fs::write(&path,text).unwrap();assert_eq!(take_appearance_request(&root,100),valid);
            assert!(!take_appearance_request(&root,100));assert!(!path.exists());
        }
        request_box_settings(&root,100).unwrap();
        assert_eq!(std::fs::read_to_string(root.join("open-box-settings.request")).unwrap(),"100");
        assert!(!path.exists());std::fs::remove_dir_all(root).unwrap();
    }
}
