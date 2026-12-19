// ============================================================================
// 应用运行环境命令
// ============================================================================

pub use crate::runtime::DistributionChannel;

/// 获取当前发行渠道。
///
/// 发行模式由统一运行时解析器判断，保证更新、完整性校验和数据目录使用同一结果。
#[tauri::command]
pub fn get_distribution_channel() -> DistributionChannel {
    std::env::current_exe()
        .map(|exe_path| crate::runtime::detect_distribution_channel(&exe_path))
        .unwrap_or(DistributionChannel::Installer)
}

/// 打开开发者工具（标题栏 logo 连点三下的隐藏 Debug 入口）。
///
/// 正式包也要能调试，所以 Cargo.toml 里启用了 tauri 的 devtools feature ——
/// 缺了它 open_devtools 在 release 构建里不会被编译进去，点了没反应。
#[tauri::command]
pub fn open_devtools(window: tauri::WebviewWindow) {
    window.open_devtools();
}
