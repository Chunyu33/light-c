// ============================================================================
// Windows 更新活动检测
//
// 依据清理规则文档 §四：正在下载/安装更新时跳过更新缓存清理。
// 不做 30 秒阻塞采样（会卡住扫描/清理流程），改用「服务运行状态 + 目标目录最近写入」
// 判断；判定偏保守 —— 宁可误跳过，也不在安装过程中删更新负载。
// ============================================================================

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use walkdir::WalkDir;

/// 判定为“最近仍在写入”的时间窗口：10 分钟内有过文件修改。
const RECENT_WRITE_WINDOW: Duration = Duration::from_secs(10 * 60);
/// `$WinREAgent` 的安装暂存窗口：2 小时内有过写入视为安装进行中。
const WINREAGENT_WINDOW: Duration = Duration::from_secs(2 * 60 * 60);

/// 原因码：TrustedInstaller 正在安装更新
pub const REASON_TRUSTED_INSTALLER: &str = "trusted_installer";
/// 原因码：更新相关服务运行中且缓存目录最近有写入
pub const REASON_WUAUSERV_ACTIVE: &str = "wuauserv_active";
/// 原因码：`$WinREAgent` 最近有写入（更新暂存中）
pub const REASON_WINREAGENT_RECENT: &str = "winreagent_recent";

/// 检测 Windows 更新是否正在进行；返回原因码，未检测到返回 None。
pub fn detect_update_activity() -> Option<&'static str> {
    #[cfg(not(target_os = "windows"))]
    {
        None
    }

    #[cfg(target_os = "windows")]
    {
        // 安装阶段：TrustedInstaller 运行即视为正在安装/回滚更新。
        if is_service_running("TrustedInstaller") {
            return Some(REASON_TRUSTED_INSTALLER);
        }

        let windows_dir = system_root_dir();
        let winre_agent_dir = system_drive_root().join("$WinREAgent");
        // 暂存目录最近有写入：可能正在写入安装暂存，先跳过。
        if dir_has_recent_write(&winre_agent_dir, WINREAGENT_WINDOW) {
            return Some(REASON_WINREAGENT_RECENT);
        }

        // 下载/安装阶段：更新相关服务运行中，且更新缓存目录最近有写入。
        let update_service_running = ["wuauserv", "dosvc", "bits"]
            .iter()
            .any(|name| is_service_running(name));
        if update_service_running {
            let cache_dirs = [
                windows_dir.join("SoftwareDistribution\\Download"),
                windows_dir.join("SoftwareDistribution\\DeliveryOptimization"),
                windows_dir.join(
                    "ServiceProfiles\\NetworkService\\AppData\\Local\\Microsoft\\Windows\\DeliveryOptimization\\Cache",
                ),
            ];
            if cache_dirs
                .iter()
                .any(|dir| dir_has_recent_write(dir, RECENT_WRITE_WINDOW))
            {
                return Some(REASON_WUAUSERV_ACTIVE);
            }
        }

        None
    }
}

/// 系统盘下的 Windows 目录（取 SYSTEMROOT，缺失时退回 C:\Windows）。
#[cfg(target_os = "windows")]
fn system_root_dir() -> PathBuf {
    std::env::var("SYSTEMROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(r"C:\Windows"))
}

/// 系统盘根目录（由 SYSTEMROOT 的父目录推导，缺失时退回 C:\）。
#[cfg(target_os = "windows")]
fn system_drive_root() -> PathBuf {
    system_root_dir()
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from(r"C:\"))
}

/// 查询指定 Windows 服务是否处于运行状态。
#[cfg(target_os = "windows")]
fn is_service_running(service_name: &str) -> bool {
    use winapi::um::winsvc::{
        CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceStatus, SC_MANAGER_CONNECT,
        SERVICE_QUERY_STATUS, SERVICE_RUNNING, SERVICE_STATUS,
    };

    unsafe {
        use std::os::windows::ffi::OsStrExt;

        let scm = OpenSCManagerW(std::ptr::null_mut(), std::ptr::null_mut(), SC_MANAGER_CONNECT);
        if scm.is_null() {
            // 拿不到服务管理器（权限受限等）时不阻塞清理流程。
            return false;
        }
        let wide_name: Vec<u16> = std::ffi::OsStr::new(service_name)
            .encode_wide()
            .chain(Some(0))
            .collect();
        let service = OpenServiceW(scm, wide_name.as_ptr(), SERVICE_QUERY_STATUS);
        if service.is_null() {
            CloseServiceHandle(scm);
            return false;
        }
        let mut status: SERVICE_STATUS = std::mem::zeroed();
        let ok = QueryServiceStatus(service, &mut status);
        CloseServiceHandle(service);
        CloseServiceHandle(scm);
        ok != 0 && status.dwCurrentState == SERVICE_RUNNING
    }
}

/// 目录内是否存在最近 `window` 时间内被修改过的文件。
///
/// 只做浅层遍历（最多 8 层）并在命中后立即返回，避免目录很大时拖慢扫描/清理。
fn dir_has_recent_write(dir: &Path, window: Duration) -> bool {
    if !dir.is_dir() {
        return false;
    }
    let now = SystemTime::now();
    for entry in WalkDir::new(dir)
        .max_depth(8)
        .follow_links(false)
        .into_iter()
        .filter_map(Result::ok)
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let Some(modified) = entry
            .metadata()
            .ok()
            .and_then(|meta| meta.modified().ok())
        else {
            continue;
        };
        if now
            .duration_since(modified)
            .map_or(false, |elapsed| elapsed <= window)
        {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recent_write_detects_fresh_file_and_ignores_missing_dir() {
        let dir = std::env::temp_dir().join(format!(
            "lightc-update-activity-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("创建测试目录");
        let file = dir.join("pending.cab");
        std::fs::write(&file, b"x").expect("写入测试文件");

        // 刚写入的文件在 10 分钟窗口内应命中。
        assert!(dir_has_recent_write(&dir, RECENT_WRITE_WINDOW));
        // 不存在的目录不能误判。
        assert!(!dir_has_recent_write(&dir.join("missing"), RECENT_WRITE_WINDOW));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
