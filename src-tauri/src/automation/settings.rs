use crate::runtime::{current_application_root, current_executable_path};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Policy {
    pub enabled: bool,
    pub protected_dirs: Vec<String>,
}

#[derive(Serialize)]
pub(crate) struct Settings {
    #[serde(flatten)]
    policy: Policy,
    cli_path: PathBuf,
    cli_installed: bool,
}

pub(super) fn config_dir() -> Result<PathBuf, String> {
    current_application_root()
        .map(|root| root.join("config"))
        .ok_or("无法确定 LightC 配置目录".into())
}

fn validate(policy: &Policy) -> Result<(), String> {
    for dir in &policy.protected_dirs {
        let normalized = dir.replace('/', "\\");
        if !matches!(normalized.as_bytes(), [drive,b':',b'\\',..] if drive.is_ascii_alphabetic())
            || normalized[3..].contains([':', '\0', '*', '?', '"', '<', '>', '|'])
            || normalized[3..]
                .split('\\')
                .any(|part| part.ends_with(['.', ' ']))
        {
            return Err("保护目录必须为本地绝对路径，不能含相对路径段".into());
        }
    }
    Ok(())
}

impl Policy {
    // 受保护目录按路径段比较，防止 Temp2 被误判为 Temp 的子目录。
    pub fn allows(&self, path: &Path) -> bool {
        let lower = path.to_string_lossy().to_lowercase();
        // Windows 规范化后带设备前缀，两边都解析才能识别短文件名和目录别名。
        let canonical = fs::canonicalize(path).ok();
        !self.protected_dirs.iter().any(|dir| {
            Path::new(&lower).starts_with(dir.to_lowercase())
                || canonical.as_ref().is_some_and(|root| {
                    fs::canonicalize(dir).is_ok_and(|resolved| root.starts_with(resolved))
                })
        })
    }
}

pub(super) fn load() -> Result<Policy, String> {
    // 仅初次使用可取默认值，损坏的配置必须阻止执行。
    let policy = match fs::read(config_dir()?.join("automation.json")) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|err| format!("自动化配置无效: {err}"))?
        }
        Err(err) if err.kind() == ErrorKind::NotFound => Policy::default(),
        Err(err) => return Err(err.to_string()),
    };
    validate(&policy)?;
    Ok(policy)
}

#[tauri::command]
pub(crate) fn get_automation_settings() -> Result<Settings, String> {
    let cli_path = current_executable_path()?.with_file_name("lightc-cli.exe");
    Ok(Settings {
        policy: load()?,
        cli_installed: cli_path.is_file(),
        cli_path,
    })
}

// 只有桌面设置页暴露写入入口，CLI 与 MCP 都无法通过工具给自己授权。
#[tauri::command]
pub(crate) fn save_automation_settings(
    enabled: bool,
    protected_dirs: Vec<String>,
) -> Result<Settings, String> {
    let policy = Policy {
        enabled,
        protected_dirs,
    };
    validate(&policy)?;
    let dir = config_dir()?;
    fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
    let contents = serde_json::to_vec_pretty(&policy).map_err(|err| err.to_string())?;
    let pending = dir.join(super::identifier("automation-settings"));
    fs::write(&pending, contents)
        .and_then(|_| fs::rename(pending, dir.join("automation.json")))
        .map_err(|err| format!("无法保存自动化设置: {err}"))?;
    get_automation_settings()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn protection_respects_boundaries() {
        let mut policy = Policy {
            enabled: false,
            protected_dirs: vec!["D:/Temp".into()],
        };
        assert!(!policy.allows(Path::new(r"d:\TEMP\file.tmp")));
        assert!(policy.allows(Path::new(r"D:\temp2\file.tmp")));
        policy.protected_dirs = vec![r"D:\abc\..\Temp".into()];
        assert!(validate(&policy).is_err());
    }
}
