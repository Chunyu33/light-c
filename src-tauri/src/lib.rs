// ============================================================================
// C盘清理工具 - 主入口
// Windows专属的智能磁盘清理工具
// ============================================================================

// 模块声明
mod ai;
mod ai_models;
pub mod automation;
mod cleaner;
mod commands;
mod data_dir;
mod disk_growth;
mod disk_health;
mod driver_cleanup;
mod health_score;
mod logger;
mod runtime;
mod scanner;
mod system_info;
mod system_slim;

// 导出命令模块
use commands::*;

// ============================================================================
/// 应用程序入口点
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 初始化日志
    env_logger::init();

    // 便携版必须在 Tauri 自动创建窗口前指定 WebView2 绝对数据目录，
    // 否则 localStorage 会继续落到 AppData，便携包移动后设置不会跟随。
    let portable_webview_data_directory = runtime::prepare_portable_webview_data_directory();
    // 上次运行若被强制关闭，可能留下仍在改动组件存储的 DISM 进程，启动时先结束它。
    system_slim::cleanup_orphan_dism_process();
    // 开发环境把实际生效的存储路径打到日志，便于区分"数据去了哪"是模式判定还是自定义目录导致。
    #[cfg(debug_assertions)]
    data_dir::log_storage_diagnostics();
    let mut context = tauri::generate_context!();
    if portable_webview_data_directory.is_some() {
        for window_config in &mut context.config_mut().app.windows {
            window_config.create = false;
        }
    }

    tauri::Builder::default()
        // 单例插件必须第一个注册：第二个实例走到这里就该退出，
        // 不能先让它把 updater、opener 这些有副作用的插件初始化一遍。
        // 二次启动时把已有窗口从最小化还原并拉到前台，用户双击图标才有反馈。
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            // get_webview_window 来自 Manager trait，这里用全限定调用避免为一行引入 use。
            if let Some(window) = tauri::Manager::get_webview_window(app, "main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // 流式请求取消表：由 ai_chat_stream 登记、cancel_ai_stream 按 stream_id 取消
        .manage(crate::ai::StreamRegistry::default())
        .setup(move |app| {
            if let Some(webview_data_directory) = portable_webview_data_directory.clone() {
                let window_configs = app.config().app.windows.clone();
                for window_config in window_configs {
                    tauri::WebviewWindowBuilder::from_config(app.handle(), &window_config)?
                        .data_directory(webview_data_directory.join(&window_config.label))
                        .build()?;
                }
            }
            // 壁纸存到数据目录后靠 asset 协议加载，scope 不跨进程保留，启动时重新授权。
            commands::data::authorize_wallpaper(app.handle());
            // 窗口按隐藏状态创建、由前端恢复尺寸后再显示。前端如果因为脚本报错或权限缺失
            // 没走到 show 那一步，用户看到的就是"点了图标什么都没发生"。这里兜底：
            // 2 秒后窗口仍不可见就强制显示 —— 宁可露出白屏（还能开调试），也别静默不启动。
            if let Some(main_window) = tauri::Manager::get_webview_window(app, "main") {
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(2000));
                    // 读不到可见状态时按"不可见"处理：show 对已显示的窗口是空操作，
                    // 而这里一旦判断成"已经可见"就会放弃兜底 —— 窗口出不来比多显示一次严重得多。
                    if !main_window.is_visible().unwrap_or(false) {
                        log::warn!("前端未在预期时间内显示主窗口，由后端兜底显示");
                        let _ = main_window.show();
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            automation::settings::get_automation_settings,
            automation::settings::save_automation_settings,
            // 磁盘信息
            get_disk_info,
            get_local_drives,
            get_disk_health,
            // 扫描相关
            scan_junk_files,
            scan_deep_junk_files,
            cancel_deep_junk_scan,
            get_deep_junk_category_page,
            scan_category,
            scan_large_files,
            cancel_large_file_scan,
            list_big_file_exclusions,
            add_big_file_exclusion,
            remove_big_file_exclusion,
            scan_social_cache,
            scan_ai_tool_caches,
            delete_ai_tool_caches,
            list_ai_cache_files,
            get_categories,
            get_windows_update_status,
            // 删除相关
            delete_files,
            // 工具函数
            format_size,
            open_disk_cleanup,
            open_in_folder,
            open_file,
            open_recycle_bin,
            // 系统瘦身
            check_admin_privilege,
            relaunch_as_admin,
            get_system_slim_status,
            disable_hibernation,
            enable_hibernation,
            cleanup_winsxs,
            cleanup_winsxs_resetbase,
            open_virtual_memory_settings,
            rebuild_search_index,
            // 旧驱动清理
            scan_old_drivers,
            delete_old_drivers,
            restore_all_driver_backups,
            open_driver_backup_dir,
            // 健康评分
            get_health_score,
            // 卸载残留和注册表清理
            scan_uninstall_leftovers,
            delete_leftover_folders,
            list_leftover_whitelist,
            add_leftover_whitelist_entry,
            remove_leftover_whitelist_entry,
            scan_registry_redundancy,
            delete_registry_entries,
            open_registry_backup_dir,
            // 增强删除
            enhanced_delete_files,
            delete_deep_junk_files,
            get_physical_size,
            check_admin_for_path,
            // 永久删除（深度清理）
            delete_leftovers_permanent,
            check_leftover_safety,
            // 系统信息
            get_system_info,
            get_distribution_channel,
            verify_integrity,
            // 清理日志
            record_cleanup_action,
            open_logs_folder,
            get_cleanup_history,
            // C盘热点扫描
            scan_hotspot,
            cancel_hotspot_scan,
            scan_path_direct,
            cleanup_directory_contents,
            // 右键菜单清理
            scan_context_menu,
            delete_context_menu_entries,
            open_context_menu_backup_dir,
            // 系统快捷工具
            open_startup_manager,
            open_storage_settings,
            // C 盘全盘变化分析
            scan_disk_growth,
            cancel_disk_growth_scan,
            get_disk_growth_export_tree,
            save_disk_growth_html,
            get_disk_growth_file_details,
            get_disk_growth_directory_details,
            // 数据目录管理
            get_data_directory,
            get_storage_location_info,
            get_storage_write_diagnostic,
            migrate_legacy_portable_data,
            set_data_directory,
            clear_local_data,
            list_clearable_data_items,
            clear_selected_local_data,
            pick_folder_dialog,
            pick_wallpaper_dialog,
            install_wallpaper,
            clear_wallpaper,
            get_wallpaper_path,
            // AI 资产分析
            scan_ai_model_assets,
            delete_ai_model,
            // 外壳图标清理
            scan_shell_icons,
            remove_shell_icon,
            unlock_shell_icon,
            restore_shell_icon,
            restart_explorer,
            open_shell_icon_backup_dir,
            open_shell_icon_log,
            open_shell_icon_registry,
            // AI 助手（横向新增能力：只增加命令，不改动既有模块逻辑）
            list_ai_providers,
            get_ai_config,
            save_ai_profile,
            delete_ai_profile,
            clear_ai_profile_key,
            set_active_ai_profile,
            set_ai_data_dir,
            set_ai_options,
            test_ai_connection,
            ai_chat,
            ai_chat_stream,
            cancel_ai_stream,
            save_ai_attachment,
            read_ai_attachment,
            pick_ai_attachments,
            ai_list_directory,
            ai_read_file,
            append_ai_session_message,
            load_ai_session,
            load_ai_session_range,
            load_ai_session_page,
            truncate_ai_session_from,
            load_ai_summary,
            save_ai_summary,
            clear_ai_module_session,
            clear_ai_session,
            // 隐藏调试入口（标题栏 logo 连点三下）
            open_devtools,
        ])
        .run(context)
        .expect("启动应用程序时发生错误");
}
