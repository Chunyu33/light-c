// ============================================================================
// 扫描引擎 - 核心扫描逻辑实现
// 使用并行扫描优化性能
// ============================================================================

use log::{debug, info};
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Instant;
use walkdir::WalkDir;

use super::{CategoryScanResult, FileInfo, JunkCategory, ScanResult};
use crate::cleaner::safety_constants::{
    is_cbs_persist_archive, is_rebuildable_system_cache_path,
};

/// 扫描引擎
pub struct ScanEngine {
    /// 要扫描的分类列表
    categories: Vec<JunkCategory>,
    /// 最大扫描深度
    max_depth: usize,
}

impl ScanEngine {
    /// 创建新的扫描引擎
    pub fn new() -> Self {
        ScanEngine {
            categories: JunkCategory::all(),
            max_depth: 10,
        }
    }

    /// 设置要扫描的分类
    pub fn with_categories(mut self, categories: Vec<JunkCategory>) -> Self {
        self.categories = categories;
        self
    }

    /// 设置最大扫描深度
    pub fn with_max_depth(mut self, depth: usize) -> Self {
        self.max_depth = depth;
        self
    }

    /// 执行完整扫描（并行扫描所有分类）
    pub fn scan(&self) -> ScanResult {
        let start_time = Instant::now();
        let categories = self.categories.clone();
        let max_depth = self.max_depth;

        info!("开始并行扫描，共 {} 个分类", categories.len());

        // 使用线程并行扫描所有分类
        let results: Arc<Mutex<Vec<CategoryScanResult>>> = Arc::new(Mutex::new(Vec::new()));
        let mut handles = vec![];

        for category in categories {
            let results_clone = Arc::clone(&results);
            let handle = thread::spawn(move || {
                let engine = ScanEngine {
                    categories: vec![category.clone()],
                    max_depth,
                };
                let category_result = engine.scan_category(&category);

                info!(
                    "分类 {} 扫描完成: {} 个文件, {}",
                    category.display_name(),
                    category_result.file_count,
                    category_result.human_readable_total_size()
                );

                let mut results = results_clone.lock().unwrap();
                results.push(category_result);
            });
            handles.push(handle);
        }

        // 等待所有线程完成
        for handle in handles {
            let _ = handle.join();
        }

        // 汇总结果
        let mut result = ScanResult::new();
        let category_results = results.lock().unwrap();
        for category_result in category_results.iter() {
            result.add_category_result(category_result.clone());
        }

        let duration = start_time.elapsed();
        result.set_duration(duration.as_millis() as u64);

        info!(
            "扫描完成，共发现 {} 个文件，总大小 {}，耗时 {}ms",
            result.total_file_count,
            result.human_readable_total_size(),
            result.scan_duration_ms
        );

        result
    }

    /// 扫描单个分类
    pub fn scan_category(&self, category: &JunkCategory) -> CategoryScanResult {
        let mut result = CategoryScanResult::new(category.clone());

        // 回收站的物理目录包含多用户 SID 和 Shell 元数据，必须使用专用扫描器保持与 Explorer 一致。
        if matches!(category, JunkCategory::RecycleBin) {
            super::recycle_bin::scan_current_user(category, &mut result);
            result.sort_files_by_size_desc();
            return result;
        }

        let scan_paths = category.get_scan_paths();
        let patterns = category.get_file_patterns();

        // 收集所有解析后的路径，去重后再扫描
        // 例如 %TEMP% 和 %TMP% 可能指向同一个目录，避免重复扫描
        let mut unique_paths: HashSet<std::path::PathBuf> = HashSet::new();
        let mut resolved_list: Vec<std::path::PathBuf> = Vec::new();

        for scan_path in scan_paths {
            for resolved_path in scan_path.resolve_all() {
                // 尝试规范化路径以消除符号链接、大小写等差异
                let canonical = match std::fs::canonicalize(&resolved_path) {
                    Ok(p) => p,
                    Err(_) => resolved_path.clone(), // 规范化失败则使用原路径的克隆
                };
                if unique_paths.insert(canonical.clone()) {
                    resolved_list.push(canonical);
                } else {
                    debug!("跳过重复路径: {:?}", resolved_path);
                }
            }
        }

        for resolved_path in &resolved_list {
            debug!("扫描路径: {:?}", resolved_path);
            self.scan_path(resolved_path, category, &patterns, &mut result);
        }

        // 并行线程与目录遍历的完成顺序会随机化文件顺序，统一按大小倒序展示，
        // 让用户先在每个分类里看到占用空间最大的文件。
        result.sort_files_by_size_desc();
        result
    }

    /// 扫描指定路径
    fn scan_path(
        &self,
        path: &Path,
        category: &JunkCategory,
        patterns: &[&str],
        result: &mut CategoryScanResult,
    ) {
        // 检查路径是否存在
        if !path.exists() {
            debug!("路径不存在: {:?}", path);
            return;
        }

        // 如果是文件，直接处理
        if path.is_file() {
            if let Some(file_info) = self.get_file_info(path, category) {
                result.add_file(file_info);
            }
            return;
        }

        // 遍历目录，只统计文件，跳过目录条目避免与文件重复计数
        let walker = WalkDir::new(path)
            .max_depth(self.max_depth)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| {
                !self.is_system_protected(e.path())
                    && !self.is_persistent_app_profile_path(e.path())
            });

        for entry in walker.filter_map(|e| e.ok()) {
            let entry_path = entry.path();

            // 跳过根目录本身
            if entry_path == path {
                continue;
            }

            // 只处理文件，跳过目录（避免 calculate_dir_size 与逐文件统计重复计数）
            if !entry.file_type().is_file() {
                continue;
            }

            // 检查是否匹配模式
            if !self.matches_patterns(entry_path, patterns) {
                continue;
            }

            // 二次防线：即便未来新增扫描根，也不要把 WebView/Chromium 的持久化 Profile 数据当垃圾。
            if self.is_persistent_app_profile_path(entry_path) {
                continue;
            }

            // 获取文件信息
            if let Some(file_info) = self.get_file_info(entry_path, category) {
                result.add_file(file_info);
            }
        }
    }

    /// 获取文件信息（仅处理文件，目录已在 scan_path 中跳过）
    fn get_file_info(&self, path: &Path, category: &JunkCategory) -> Option<FileInfo> {
        let metadata = match fs::metadata(path) {
            Ok(m) => m,
            Err(e) => {
                debug!("无法获取文件元数据 {:?}: {}", path, e);
                return None;
            }
        };

        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "未知".to_string());

        let size = metadata.len();

        let modified_time = metadata
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);

        Some(FileInfo::new(
            path.to_string_lossy().to_string(),
            name,
            size,
            modified_time,
            false, // 始终为文件，目录不会传入此函数
            category.clone(),
        ))
    }

    /// 检查文件名是否匹配模式
    fn matches_patterns(&self, path: &Path, patterns: &[&str]) -> bool {
        // 如果模式包含 "*"，匹配所有文件
        if patterns.contains(&"*") {
            return true;
        }

        let file_name = match path.file_name() {
            Some(name) => name.to_string_lossy().to_lowercase(),
            None => return false,
        };

        for pattern in patterns {
            if self.matches_glob(&file_name, pattern) {
                return true;
            }
        }

        false
    }

    /// 简单的glob模式匹配
    fn matches_glob(&self, name: &str, pattern: &str) -> bool {
        // Windows 文件名匹配不区分大小写，名称和模式必须使用同一规范化口径。
        let name = name.to_lowercase();
        let pattern = pattern.to_lowercase();

        if pattern == "*" {
            return true;
        }

        // 将单个星号视为任意长度字符串，支持前缀、后缀和中间通配符组合。
        let starts_with_wildcard = pattern.starts_with('*');
        let ends_with_wildcard = pattern.ends_with('*');
        let parts: Vec<&str> = pattern.split('*').filter(|part| !part.is_empty()).collect();
        if parts.is_empty() {
            return true;
        }

        let mut cursor = 0usize;
        for (index, part) in parts.iter().enumerate() {
            let is_first = index == 0;
            let is_last = index == parts.len() - 1;

            if is_first && !starts_with_wildcard {
                if !name[cursor..].starts_with(part) {
                    return false;
                }
                cursor += part.len();
                continue;
            }

            let Some(relative_position) = name[cursor..].find(part) else {
                return false;
            };
            let match_start = cursor + relative_position;
            if is_last && !ends_with_wildcard && !name[match_start..].ends_with(part) {
                return false;
            }
            cursor = match_start + part.len();
        }

        true
    }

    /// 检查是否为系统保护路径（不应扫描）
    fn is_system_protected(&self, path: &Path) -> bool {
        let path_str = path.to_string_lossy().to_lowercase();

        // Windows 更新缓存目录（Download / 传递优化 / 更新暂存）里的 .exe、.msu 等本身就是
        // 更新负载，不属于系统文件；提前放行，避免被下面的系统扩展名规则误拦，
        // 导致快速扫描比深度扫描少文件（例如 Download\Install\AM_Delta_Patch_*.exe）。
        if crate::cleaner::safety_constants::is_windows_update_cache_path(&path_str) {
            return false;
        }

        // 保护关键系统目录
        let protected_paths = [
            "system32",
            "syswow64",
            "winsxs",
            "assembly",
            "\\windows\\servicing",
            "\\windows\\installer",
            "\\windows\\logs\\cbs",
            "\\program files",
            "\\program files (x86)",
            "\\programdata\\microsoft\\windows defender",
            "\\users\\default",
        ];

        for protected in &protected_paths {
            // Defender 和 System32 下只有清理向导明确标记的缓存子目录可扫描，父目录仍保持保护。
            if path_str.contains(protected) && !is_rebuildable_system_cache_path(&path_str) {
                // CBS 目录本身要放行以便遍历到历史日志包（CbsPersist_*.cab），
                // 目录内其他文件仍由下面的文件级判断拦住，CBS.log 不会被扫到。
                let is_cbs_dir = path_str.ends_with("\\windows\\logs\\cbs");
                if is_cbs_persist_archive(&path_str) || is_cbs_dir {
                    continue;
                }
                return true;
            }
        }

        // 保护系统关键文件扩展名
        if let Some(ext) = path.extension() {
            let ext_str = ext.to_string_lossy().to_lowercase();
            let protected_exts = ["sys", "dll", "exe", "msi", "cat", "mum", "manifest"];
            // 只在Windows目录下保护这些扩展名
            if path_str.contains("\\windows\\") && protected_exts.contains(&ext_str.as_str()) {
                return true;
            }
        }

        false
    }

    /// 检查是否为 WebView/Chromium 应用的持久化 Profile 数据。
    ///
    /// 中文说明：
    /// MSIX/Tauri/Electron/WebView2 应用常把用户状态放在 LocalCache 下，例如 Claude 的
    /// EBWebView\Default。这里面的 IndexedDB、Local Storage、各种 SQLite/LevelDB 文件
    /// 不是纯缓存，删除后会导致会话列表、应用偏好或索引丢失。
    fn is_persistent_app_profile_path(&self, path: &Path) -> bool {
        let path_str = path.to_string_lossy().to_lowercase();
        if !path_str.contains("\\appdata\\local\\packages\\") && !path_str.contains("\\ebwebview\\")
        {
            return false;
        }

        let persistent_markers = [
            "\\ebwebview\\default\\",
            "\\local storage\\",
            "\\indexeddb\\",
            "\\session storage\\",
            "\\databases\\",
            "\\file system\\",
            "\\shared_proto_db\\",
            "\\shared dictionary\\",
            "\\autofillaimodelcache\\",
            "\\autofillstrikedatabase\\",
            "\\budgetdatabase\\",
            "\\browsingtopicssitedata",
            "\\browsingtopicsstate",
            "\\bookmarkmergedsurfaceordering",
        ];

        persistent_markers
            .iter()
            .any(|marker| path_str.contains(marker))
    }
}

// 为并行扫描实现Send和Sync
unsafe impl Send for ScanEngine {}
unsafe impl Sync for ScanEngine {}

impl Default for ScanEngine {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_glob_matching() {
        let engine = ScanEngine::new();

        assert!(engine.matches_glob("test.log", "*.log"));
        assert!(engine.matches_glob("test.LOG", "*.log"));
        assert!(!engine.matches_glob("test.txt", "*.log"));
        assert!(engine.matches_glob("thumbcache_256.db", "thumbcache_*.db"));
    }

    #[test]
    fn test_webview_profile_data_is_protected() {
        let engine = ScanEngine::new();

        assert!(engine.is_persistent_app_profile_path(Path::new(
            r"C:\Users\PC\AppData\Local\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Local\app.formatif.desktop\EBWebView\Default\IndexedDB\index.leveldb\LOG"
        )));
        assert!(engine.is_persistent_app_profile_path(Path::new(
            r"C:\Users\PC\AppData\Local\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Local\app.formatif.desktop\EBWebView\Default\BrowsingTopicsSiteData"
        )));
        assert!(!engine.is_persistent_app_profile_path(Path::new(
            r"C:\Users\PC\AppData\Local\Google\Chrome\User Data\Default\Code Cache\js\cache"
        )));
    }

    #[test]
    fn test_rebuildable_system_cache_exception_is_narrow() {
        let engine = ScanEngine::new();

        // 例外只覆盖明确的缓存目录，不能把整个 System32 或 Defender 根目录放开。
        assert!(!engine.is_system_protected(Path::new(r"C:\Windows\System32\d3d_cache\shader.bin")));
        assert!(!engine.is_system_protected(Path::new(
            r"C:\ProgramData\Microsoft\Windows Defender\Support\MPLog.log"
        )));
        assert!(engine.is_system_protected(Path::new(r"C:\Windows\System32\kernel32.dll")));
        assert!(engine.is_system_protected(Path::new(
            r"C:\ProgramData\Microsoft\Windows Defender\Quarantine\entry.bin"
        )));
        // CBS 目录本身与历史日志包需要放行，正在写入的 CBS.log 继续被保护。
        assert!(!engine.is_system_protected(Path::new(r"C:\Windows\Logs\CBS")));
        assert!(!engine.is_system_protected(Path::new(
            r"C:\Windows\Logs\CBS\CbsPersist_20261201.cab"
        )));
        assert!(engine.is_system_protected(Path::new(r"C:\Windows\Logs\CBS\CBS.log")));
        // 更新缓存目录里的 exe/msu 是更新负载本身，快速扫描也要能扫到（与深度扫描一致）。
        assert!(!engine.is_system_protected(Path::new(
            r"C:\Windows\SoftwareDistribution\Download\Install\AM_Delta_Patch_1.467.130.0.exe"
        )));
        assert!(!engine.is_system_protected(Path::new(
            r"C:\Windows\SoftwareDistribution\Download\update.msu"
        )));
    }

    #[test]
    fn test_category_files_are_sorted_by_size_desc() {
        let mut result = CategoryScanResult::new(JunkCategory::WindowsTemp);
        for (name, size) in [("small.tmp", 10_u64), ("large.tmp", 4096), ("medium.tmp", 512)] {
            result.add_file(FileInfo::new(
                format!(r"C:\Users\Test\AppData\Local\Temp\{}", name),
                name.to_string(),
                size,
                0,
                false,
                JunkCategory::WindowsTemp,
            ));
        }

        result.sort_files_by_size_desc();

        let sizes = result.files.iter().map(|file| file.size).collect::<Vec<_>>();
        assert_eq!(sizes, vec![4096, 512, 10]);
        // 排序只调整展示顺序，不能改变分类统计口径。
        assert_eq!(result.file_count, 3);
        assert_eq!(result.total_size, 4618);
    }
}
