// ============================================================================
// 大目录分析与下钻命令
// ============================================================================

use log::info;
use serde::{Deserialize, Serialize};

/// 目录清理结果
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupDirectoryResult {
    pub deleted_count: usize,
    pub failed_count: usize,
    pub freed_size: u64,
    pub errors: Vec<String>,
}

/// 取消大目录扫描
#[tauri::command]
pub fn cancel_hotspot_scan() {
    crate::scanner::cancel_hotspot_scan();
}

/// 扫描大目录
#[tauri::command]
pub async fn scan_hotspot(
    app: tauri::AppHandle,
    top_n: Option<usize>,
    full_scan: Option<bool>,
    max_depth: Option<usize>,
    size_threshold_mb: Option<u64>,
    ignore_system_dirs: Option<bool>,
    drive_letter: Option<String>,
    custom_path: Option<String>,
) -> Result<crate::scanner::HotspotScanResult, String> {
    use crate::scanner::HotspotScanner;

    let depth = max_depth.unwrap_or(3);
    let threshold = size_threshold_mb
        .map(|mb| mb * 1024 * 1024)
        .unwrap_or(50 * 1024 * 1024);
    let ignore = ignore_system_dirs.unwrap_or(true);
    // 自定义目录与盘符模式二选一：传了目录就按目录所在盘选择引擎，盘根（X:\）归一成盘符模式。
    let mut custom_root = normalize_hotspot_custom_path(custom_path.as_deref())?;
    // 自定义目录固定按完整分析走（只读）：该模式没有"浅扫 AppData / 整盘深度"的二选一，
    // 即使调用方把 full_scan 传成 false 也强制开启；选到盘根时同理按整盘深度扫描处理。
    let custom_requested = custom_root.is_some();
    let is_full_scan = full_scan.unwrap_or(false) || custom_requested;
    let n = top_n.unwrap_or(if is_full_scan { 80 } else { 50 });
    let drive = if let Some(root) = &custom_root {
        let letter = hotspot_drive_letter_from_path(root)?;
        if root.parent().is_none() {
            custom_root = None;
        }
        letter
    } else {
        normalize_hotspot_drive_letter(drive_letter.as_deref())?
    };

    match &custom_root {
        Some(root) if is_full_scan => info!(
            "开始深度扫描所选目录 {}，Top {}，最大深度 {}，阈值 {}MB，忽略系统目录: {}",
            root.display(),
            n,
            depth,
            threshold / 1024 / 1024,
            ignore
        ),
        Some(root) => info!(
            "开始分析所选目录 {}，Top {}，展示深度 {}，阈值 {}MB",
            root.display(),
            n,
            depth,
            threshold / 1024 / 1024
        ),
        None if is_full_scan => info!(
            "开始 {} 盘深度扫描，Top {}，最大深度 {}，阈值 {}MB，忽略系统目录: {}",
            drive,
            n,
            depth,
            threshold / 1024 / 1024,
            ignore
        ),
        None => info!(
            "开始扫描 AppData 目录，Top {}，展示深度 {}，阈值 {}MB",
            n,
            depth,
            threshold / 1024 / 1024
        ),
    }

    if is_full_scan {
        crate::scanner::reset_hotspot_cancelled();
    }

    let result = tokio::task::spawn_blocking(move || {
        let mut scanner = HotspotScanner::new(is_full_scan, n)
            .with_display_depth(depth)
            .with_size_threshold(threshold)
            .with_ignore_system_dirs(ignore)
            .with_drive_letter(drive);
        if let Some(root) = custom_root {
            scanner = scanner.with_custom_root(root);
        }
        scanner.scan_with_ui(&app)
    })
    .await
    .map_err(|e| format!("扫描任务执行失败: {}", e))?;

    match &result {
        Ok(scan_result) => {
            info!(
                "大目录扫描完成: {} 个目录，耗时 {}ms，扫描范围总大小 {} bytes，深度扫描: {}",
                scan_result.entries.len(),
                scan_result.scan_duration_ms,
                scan_result.scanned_total_size,
                scan_result.is_full_scan
            );
        }
        Err(e) => {
            log::warn!("大目录扫描失败: {}", e);
        }
    }

    result
}

fn normalize_hotspot_drive_letter(value: Option<&str>) -> Result<char, String> {
    // 只接受单个盘符的四种形态：「C」「C:」「C:\」「C:/」。
    // 以前的宽松匹配（找第一个字母）会把 "/data" 误认成 D 盘、把 "C:\Windows"
    // 静默当成 C 盘；磁盘变化分析模块已同款收紧，这里保持一致。
    // 未提供时回落 SystemDrive 环境变量（如 "C:"），再不行默认 C:。
    let raw_value = value
        .map(str::to_string)
        .or_else(|| std::env::var("SystemDrive").ok())
        .unwrap_or_else(|| "C:".to_string());
    let mut characters = raw_value.trim().chars();
    let Some(letter) = characters.next().filter(|c| c.is_ascii_alphabetic()) else {
        return Err(format!("无效的磁盘盘符: {}", raw_value));
    };
    // 盘符后面只允许没有内容或冒号加可选的分隔符，多一个字符都拒绝
    if !matches!(characters.as_str(), "" | ":" | ":\\" | ":/") {
        return Err(format!("无效的磁盘盘符: {}", raw_value));
    }
    // 统一大写，避免 d/D 触发不同扫描根
    Ok(letter.to_ascii_uppercase())
}

/// 校验并规范化用户选择的自定义分析目录。
fn normalize_hotspot_custom_path(value: Option<&str>) -> Result<Option<std::path::PathBuf>, String> {
    use std::path::{Component, PathBuf};

    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim().trim_matches('"');
    if trimmed.is_empty() {
        return Err("未选择要分析的目录".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err(format!("目录必须是绝对路径: {}", trimmed));
    }
    // 相对路径段会让前缀比较与展示目录出现歧义，直接拒绝。
    if path
        .components()
        .any(|component| matches!(component, Component::ParentDir | Component::CurDir))
    {
        return Err(format!("目录路径不能包含相对路径段: {}", trimmed));
    }
    if !path.exists() {
        return Err(format!("目录不存在: {}", trimmed));
    }
    if !path.is_dir() {
        return Err(format!("路径不是文件夹: {}", trimmed));
    }
    // 统一去掉末尾分隔符（盘根如 C:\ 由调用方归一成盘符模式）。
    let normalized = if path.parent().is_none() {
        path
    } else {
        let text = trimmed.trim_end_matches(|ch| ch == '\\' || ch == '/');
        PathBuf::from(text)
    };
    Ok(Some(normalized))
}

/// 从绝对路径提取盘符（用于决定 MFT/walkdir 引擎）。
fn hotspot_drive_letter_from_path(path: &std::path::Path) -> Result<char, String> {
    let text = path.to_string_lossy();
    let mut chars = text.chars();
    match (chars.next(), chars.next()) {
        (Some(letter), Some(':')) if letter.is_ascii_alphabetic() => Ok(letter.to_ascii_uppercase()),
        _ => Err(format!("无法识别目录所在盘符: {}", text)),
    }
}

/// 单层路径钻取扫描
#[tauri::command]
pub async fn scan_path_direct(path: String) -> Result<crate::scanner::HotspotScanResult, String> {
    use crate::scanner::HotspotScanner;

    info!("路径钻取扫描: {}", path);

    let result = tokio::task::spawn_blocking(move || HotspotScanner::scan_path_direct(&path))
        .await
        .map_err(|e| format!("路径钻取扫描任务执行失败: {}", e))?;

    match &result {
        Ok(scan_result) => {
            info!(
                "路径钻取扫描完成: {} 个子目录，耗时 {}ms",
                scan_result.entries.len(),
                scan_result.scan_duration_ms,
            );
        }
        Err(e) => {
            log::warn!("路径钻取扫描失败: {}", e);
        }
    }

    result
}

/// 清理目录内容（保留根目录）
#[tauri::command]
pub async fn cleanup_directory_contents(path: String) -> Result<CleanupDirectoryResult, String> {
    use std::fs;
    use walkdir::WalkDir;

    info!("开始清理目录内容: {}", path);

    let target_path = std::path::PathBuf::from(&path);

    if !target_path.exists() {
        return Err(format!("目录不存在: {}", path));
    }
    if !target_path.is_dir() {
        return Err(format!("路径不是目录: {}", path));
    }

    // 服务端防线：前端按钮的判定（非深度扫描 + 缓存目录 + 非程序/保护目录）不能只信 UI，
    // IPC 这一层必须用同一套黑名单再拦一遍，防住界面判定被绕过时的误删。
    if let Some(reason) = crate::scanner::cleanup_denied_reason(&target_path) {
        return Err(format!("已拒绝清理 {}: {}", path, reason));
    }

    let result = tokio::task::spawn_blocking(move || {
        let mut deleted_count: usize = 0;
        let mut failed_count: usize = 0;
        let mut freed_size: u64 = 0;
        let mut errors: Vec<String> = Vec::new();

        let mut entries: Vec<_> = WalkDir::new(&target_path)
            .follow_links(false)
            .into_iter()
            .filter_map(|e| e.ok())
            .filter(|e| e.path() != target_path)
            .collect();

        entries.sort_by(|a, b| b.depth().cmp(&a.depth()));

        for entry in entries {
            let entry_path = entry.path();

            let file_size = if entry_path.is_file() {
                entry_path.metadata().map(|m| m.len()).unwrap_or(0)
            } else {
                0
            };

            let delete_result = if entry_path.is_dir() {
                fs::remove_dir(entry_path)
            } else {
                fs::remove_file(entry_path)
            };

            match delete_result {
                Ok(_) => {
                    deleted_count += 1;
                    freed_size += file_size;
                }
                Err(e) => {
                    failed_count += 1;
                    if errors.len() < 10 {
                        errors.push(format!("{}: {}", entry_path.display(), e));
                    }
                }
            }
        }

        CleanupDirectoryResult {
            deleted_count,
            failed_count,
            freed_size,
            errors,
        }
    })
    .await
    .map_err(|e| format!("清理任务执行失败: {}", e))?;

    info!(
        "目录清理完成: 删除 {} 项，失败 {} 项，释放 {} 字节",
        result.deleted_count, result.failed_count, result.freed_size
    );

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::{
        hotspot_drive_letter_from_path, normalize_hotspot_custom_path,
        normalize_hotspot_drive_letter,
    };
    use std::path::Path;

    #[test]
    fn normalize_drive_letter_accepts_only_single_letter_forms() {
        assert_eq!(normalize_hotspot_drive_letter(Some("C")).unwrap(), 'C');
        assert_eq!(normalize_hotspot_drive_letter(Some("d:")).unwrap(), 'D');
        assert_eq!(normalize_hotspot_drive_letter(Some("E:\\")).unwrap(), 'E');
        assert_eq!(normalize_hotspot_drive_letter(Some("f:/")).unwrap(), 'F');
        // 未提供时回落 SystemDrive（如 "C:"）
        assert_eq!(normalize_hotspot_drive_letter(None).unwrap(), 'C');
        // 宽松匹配曾把 "/data" 误认成 D 盘，现在必须拒绝
        assert!(normalize_hotspot_drive_letter(Some("/data")).is_err());
        assert!(normalize_hotspot_drive_letter(Some("C:\\Windows")).is_err());
        assert!(normalize_hotspot_drive_letter(Some("")).is_err());
        assert!(normalize_hotspot_drive_letter(Some("AB")).is_err());
    }

    #[test]
    fn custom_path_rejects_relative_segments_and_extracts_drive() {
        // 未传目录：沿用盘符模式
        assert!(normalize_hotspot_custom_path(None).unwrap().is_none());
        // 空目录名 / 不存在 / 相对路径段都必须拒绝
        assert!(normalize_hotspot_custom_path(Some("   ")).is_err());
        assert!(normalize_hotspot_custom_path(Some("relative\\dir")).is_err());
        assert!(normalize_hotspot_custom_path(Some("C:\\not-exist-lightc")).is_err());
        assert_eq!(hotspot_drive_letter_from_path(Path::new("D:\\Games")).unwrap(), 'D');
        assert!(hotspot_drive_letter_from_path(Path::new("\\\\server\\share")).is_err());
        // 盘根与尾部分隔符都要保持可识别
        assert!(normalize_hotspot_custom_path(Some("C:\\")).unwrap().is_some());
    }
}
