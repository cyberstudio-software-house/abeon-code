use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::supervisor::workdir::{hook_command, hook_group, session_hooks, write_json};

const HOOKS_FILE: &str = "huddle-hooks.json";
const HUDDLE_CHANNEL: &str = "huddle";
const SUPERVISED_CHANNEL: &str = "huddle-supervised";
const PERMISSION_TIMEOUT: u64 = 600;
const QUICK_TIMEOUT: u64 = 15;

fn huddle_hooks(exe: &Path, supervised: bool) -> Value {
    let mut settings = if supervised { session_hooks(exe) } else { json!({ "hooks": {} }) };
    let command = hook_command(exe, if supervised { SUPERVISED_CHANNEL } else { HUDDLE_CHANNEL });
    for (event, timeout) in [
        ("PermissionRequest", PERMISSION_TIMEOUT),
        ("Stop", QUICK_TIMEOUT),
        ("UserPromptSubmit", QUICK_TIMEOUT),
    ] {
        let groups = &mut settings["hooks"][event];
        if !groups.is_array() {
            *groups = json!([]);
        }
        if let Some(groups) = groups.as_array_mut() {
            groups.push(hook_group(None, &command, timeout));
        }
    }
    settings
}

pub fn write_huddle_hooks(dir: &Path, exe: &Path, supervised: bool) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let path = dir.join(HOOKS_FILE);
    write_json(&path, &huddle_hooks(exe, supervised))?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn commands(settings: &Value, event: &str) -> Vec<(String, u64)> {
        settings["hooks"][event]
            .as_array()
            .unwrap()
            .iter()
            .map(|group| {
                let hook = &group["hooks"][0];
                (hook["command"].as_str().unwrap().to_string(), hook["timeout"].as_u64().unwrap())
            })
            .collect()
    }

    #[test]
    fn without_the_supervisor_only_widget_hooks_are_written() {
        let dir = tempfile::tempdir().unwrap();
        let path = write_huddle_hooks(dir.path(), Path::new("/opt/app"), false).unwrap();
        let settings: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert_eq!(settings["hooks"].as_object().unwrap().len(), 3);
        assert_eq!(commands(&settings, "PermissionRequest"), vec![("'/opt/app' hook huddle".into(), 600)]);
        assert_eq!(commands(&settings, "Stop"), vec![("'/opt/app' hook huddle".into(), 15)]);
    }

    #[test]
    fn with_the_supervisor_its_groups_stay_first_and_unchanged() {
        let exe = Path::new("/opt/app");
        let merged = huddle_hooks(exe, true);
        let original = session_hooks(exe);
        for (event, groups) in original["hooks"].as_object().unwrap() {
            let kept = &merged["hooks"][event].as_array().unwrap()[..groups.as_array().unwrap().len()];
            assert_eq!(kept, groups.as_array().unwrap().as_slice(), "{event}");
        }
        assert_eq!(commands(&merged, "Stop").len(), 2);
        assert_eq!(
            commands(&merged, "PermissionRequest"),
            vec![("'/opt/app' hook huddle-supervised".into(), 600)]
        );
    }
}
