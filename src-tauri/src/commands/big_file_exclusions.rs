// ============================================================================
// 大文件排除名单命令
//
// 三个命令都只是把磁盘读写丢进 spawn_blocking —— 名单文件很小，但读写、
// 创建目录、串行化都是阻塞操作，不能在 async 上下文里直接做。
// ============================================================================

use crate::scanner::big_file_exclusions::{self, BigFileExclusionEntry};

/// 读取大文件扫描的排除名单
#[tauri::command]
pub async fn list_big_file_exclusions() -> Result<Vec<BigFileExclusionEntry>, String> {
    tokio::task::spawn_blocking(big_file_exclusions::list_entries)
        .await
        .map_err(|error| format!("读取大文件排除名单任务失败: {}", error))?
}

/// 把扫描结果里的路径加入排除名单：之后的扫描不再返回它
#[tauri::command]
pub async fn add_big_file_exclusion(path: String) -> Result<BigFileExclusionEntry, String> {
    tokio::task::spawn_blocking(move || big_file_exclusions::add_entry(&path))
        .await
        .map_err(|error| format!("添加大文件排除名单任务失败: {}", error))?
}

/// 从排除名单移除：下次扫描会重新出现
#[tauri::command]
pub async fn remove_big_file_exclusion(path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || big_file_exclusions::remove_entry(&path))
        .await
        .map_err(|error| format!("移除大文件排除名单任务失败: {}", error))?
}
