// ============================================================================
// 注册表和右键菜单清理命令
// ============================================================================

use crate::scanner::{
    RegistryBackup, RegistryDeleteResult, RegistryEntry, RegistryScanResult, RegistryScanner,
};
use log::info;

// ============================================================================
// 注册表冗余
// ============================================================================

/// 扫描注册表冗余
#[tauri::command]
pub async fn scan_registry_redundancy() -> Result<RegistryScanResult, String> {
    info!("开始扫描注册表冗余...");

    let result = tokio::task::spawn_blocking(|| {
        let mut scanner = RegistryScanner::new();
        scanner.scan()
    })
    .await
    .map_err(|e| format!("扫描任务失败: {}", e))?;

    info!("注册表扫描完成: 发现 {} 个冗余条目", result.total_count);

    Ok(result)
}

/// 备份并删除注册表条目
#[tauri::command]
pub async fn delete_registry_entries(
    entries: Vec<RegistryEntry>,
) -> Result<RegistryDeleteResult, String> {
    info!("开始删除 {} 个注册表条目...", entries.len());

    // 备份（逐键调 reg.exe，秒级 IO）与删除全部放进阻塞线程池：
    // 之前备份在 async runtime worker 上同步执行，条目多时会卡住 runtime。
    let result = tokio::task::spawn_blocking(move || {
        let backup_dir = RegistryBackup::get_backup_dir();
        // 备份失败绝不开始删除：可恢复性是这个模块的安全底线。
        let backup_path = RegistryBackup::export_backup(&entries, &backup_dir)
            .map_err(|e| format!("创建备份失败: {}", e))?;

        info!("注册表备份已保存到: {:?}", backup_path);

        let outcome = crate::scanner::delete_registry_entries_batch(&entries);

        info!(
            "注册表删除完成: 成功 {}, 失败 {}（其中权限不足 {}）",
            outcome.deleted_count,
            outcome.failed_entries.len(),
            outcome.permission_denied_count
        );

        Ok::<RegistryDeleteResult, String>(RegistryDeleteResult {
            backup_path: backup_path.to_string_lossy().to_string(),
            deleted_count: outcome.deleted_count,
            failed_entries: outcome.failed_entries,
            errors: outcome.errors,
            permission_denied_count: outcome.permission_denied_count,
        })
    })
    .await
    .map_err(|e| format!("删除任务失败: {}", e))??;

    Ok(result)
}

/// 打开注册表备份目录
#[tauri::command]
pub async fn open_registry_backup_dir() -> Result<(), String> {
    let backup_dir = RegistryBackup::get_backup_dir();

    std::fs::create_dir_all(&backup_dir).map_err(|e| format!("创建备份目录失败: {}", e))?;

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&backup_dir)
            .spawn()
            .map_err(|e| format!("打开目录失败: {}", e))?;
    }

    Ok(())
}

// ============================================================================
// 右键菜单
// ============================================================================

/// 扫描 Windows 注册表中的右键菜单条目
#[tauri::command]
pub async fn scan_context_menu() -> Result<crate::scanner::ContextMenuScanResult, String> {
    use crate::scanner::ContextMenuScanner;

    info!("开始扫描右键菜单注册表条目");

    let result = tokio::task::spawn_blocking(move || {
        let scanner = ContextMenuScanner::new();
        scanner.scan()
    })
    .await
    .map_err(|e| format!("扫描任务执行失败: {}", e))??;

    info!(
        "右键菜单扫描完成: {} 条目，其中 {} 个无效，耗时 {}ms",
        result.entries.len(),
        result.invalid_count,
        result.scan_duration_ms
    );

    Ok(result)
}

/// 删除选中的右键菜单注册表条目
#[tauri::command]
pub async fn delete_context_menu_entries(
    entries: Vec<crate::scanner::ContextMenuDeleteRequest>,
) -> Result<crate::scanner::ContextMenuDeleteResult, String> {
    use crate::scanner::delete_context_menu_entries as do_delete;

    info!("开始删除 {} 个右键菜单条目", entries.len());

    let result = tokio::task::spawn_blocking(move || do_delete(&entries))
        .await
        .map_err(|e| format!("删除任务执行失败: {}", e))?;

    info!(
        "右键菜单清理完成: 成功 {} 个，失败 {} 个",
        result.deleted_count, result.failed_count
    );

    Ok(result)
}

/// 打开右键菜单的注册表备份目录。
///
/// 误删之后唯一的恢复手段就是这里面的 `.reg` 文件 —— 用户得能找得到它，
/// 而不是听一句"已备份"然后自己去 AppData 里翻。
#[tauri::command]
pub async fn open_context_menu_backup_dir() -> Result<(), String> {
    let backup_dir = crate::scanner::context_menu_backup_dir();
    std::fs::create_dir_all(&backup_dir).map_err(|e| format!("创建备份目录失败: {}", e))?;

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&backup_dir)
            .spawn()
            .map_err(|e| format!("打开目录失败: {}", e))?;
    }

    Ok(())
}
