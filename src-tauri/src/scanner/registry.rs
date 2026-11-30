// ============================================================================
// 注册表残留扫描模块
//
// 【安全声明】
//   1. 只读扫描：扫描阶段绝不修改任何注册表键值
//   2. 铁证条件：关联 exe 不存在 + 非系统路径 + 非系统进程，三项全部满足才输出
//   3. 范围收敛：只扫描 HKCR\Applications（文件关联残留），不碰系统关键区域
//   4. 真实备份：删除前使用 reg.exe export 创建可恢复的 .reg 文件
//   5. 用户确认：所有删除操作需用户明确选择
//
// 【为什么只扫描 HKCR\Applications】
//   程序安装时在此注册文件关联（如 "用 xxx 打开 .pdf"），卸载后经常残留。
//   这是最安全且最有价值的注册表清理目标——删错最多丢失文件关联，
//   不会影响系统稳定性。
// ============================================================================

use chrono;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use winreg::enums::*;
use winreg::RegKey;

use super::registry_scoring::{is_definitely_safe_to_delete, PathCache, PathResolver};

// ============================================================================
// 数据类型
// ============================================================================

/// 扫描结果
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegistryScanResult {
    pub entries: Vec<RegistryEntry>,
    pub total_count: u32,
    pub scan_duration_ms: u64,
    /// 残留条目超过展示上限时为 true：全量扫描已完成，仅返回截断后的列表，
    /// 前端据此提示用户"清理后重新扫描可继续发现"，而不是让用户以为已经扫完。
    pub truncated: bool,
}

/// 单个残留条目
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegistryEntry {
    /// HKCR\Applications 下的完整路径
    pub path: String,
    /// 应用程序名（注册表子键名，如 "notepad.exe"）
    pub name: String,
    /// 关联的不存在的可执行文件路径
    pub associated_path: String,
    /// 人类可读的问题描述
    pub issue: String,
    /// 同一关联 exe 注册的其他应用键路径：删除与备份必须一并处理，
    /// 否则会出现"清了一个键、同 exe 的其余键仍残留"的假清理（review 发现）。
    pub related_paths: Vec<String>,
}

/// 删除结果
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegistryDeleteResult {
    pub backup_path: String,
    pub deleted_count: u32,
    pub failed_entries: Vec<String>,
    pub errors: Vec<String>,
    /// 因权限不足（HKLM 级残留，os error 5）而失败的条目数：
    /// 前端据此给出"需以管理员身份运行"的明确提示，而不是笼统的删除失败。
    pub permission_denied_count: u32,
}

// ============================================================================
// 扫描器
// ============================================================================

/// 结果展示上限：扫描始终全量完成（同 exe 的关联键也要收集完整），
/// 仅返回列表在超过上限时截断并置 truncated=true。
const MAX_DISPLAY_ENTRIES: usize = 200;

/// 注册表残留扫描器
///
/// 扫描 HKCR\Applications 下所有子键，检查其 shell\open\command
/// 引用的可执行文件是否仍然存在。
pub struct RegistryScanner {
    path_cache: PathCache,
    path_resolver: PathResolver,
}

impl RegistryScanner {
    pub fn new() -> Self {
        log::info!("注册表残留扫描器已初始化");
        RegistryScanner {
            path_cache: PathCache::new(),
            path_resolver: PathResolver::new(),
        }
    }

    /// 执行扫描
    pub fn scan(&mut self) -> RegistryScanResult {
        let start_time = std::time::Instant::now();
        let mut entries: Vec<RegistryEntry> = Vec::new();
        // 按 exe 路径（小写）索引 entries：同一 exe 的多个应用键合并进同一条目，
        // 保证备份与删除覆盖全部关联键
        let mut seen_exes: HashMap<String, usize> = HashMap::new();

        log::info!("开始扫描注册表残留 (HKCR\\Applications)");

        let apps_key = match RegKey::predef(HKEY_CLASSES_ROOT)
            .open_subkey_with_flags("Applications", KEY_READ)
        {
            Ok(k) => k,
            Err(e) => {
                log::warn!("无法打开 HKCR\\Applications: {}", e);
                return RegistryScanResult {
                    entries: vec![],
                    total_count: 0,
                    scan_duration_ms: start_time.elapsed().as_millis() as u64,
                    truncated: false,
                };
            }
        };

        // 全量枚举不中途停止：旧实现扫到 100 条就静默 break，
        // 既漏掉后面的残留，用户也无法知道结果被截断。
        for app_name in apps_key.enum_keys().filter_map(|k| k.ok()) {

            // 读 shell\open\command 默认值（命令行字符串）
            let shell_path = format!(r"{}\shell\open\command", app_name);
            let exe_path = match apps_key.open_subkey_with_flags(&shell_path, KEY_READ) {
                Ok(cmd_key) => match cmd_key.get_value::<String, _>("") {
                    Ok(cmd) => self
                        .path_resolver
                        .extract_and_resolve(&cmd)
                        .map(|(path, _)| path.to_string_lossy().to_string()),
                    Err(_) => None,
                },
                Err(_) => None,
            };

            let exe_path = match exe_path {
                Some(p) => p,
                None => continue,
            };

            // 铁证条件：路径不存在 + 非系统路径 + 非系统进程
            if !is_definitely_safe_to_delete(&exe_path, &mut self.path_cache) {
                continue;
            }

            merge_entry_for_exe(&mut entries, &mut seen_exes, app_name, exe_path);
        }

        // 超上限仅截断展示列表：条目数、truncated 一并交给前端提示
        let truncated = entries.len() > MAX_DISPLAY_ENTRIES;
        if truncated {
            entries.truncate(MAX_DISPLAY_ENTRIES);
        }

        entries.sort_by(|a, b| a.name.cmp(&b.name));

        let total_count = entries.len() as u32;
        let scan_duration_ms = start_time.elapsed().as_millis() as u64;

        let (cache_hits, cache_misses) = self.path_cache.stats();
        log::info!(
            "扫描完成: {} 个残留条目, 耗时 {}ms, 缓存命中率 {:.1}%",
            total_count,
            scan_duration_ms,
            if cache_hits + cache_misses > 0 {
                (cache_hits as f64 / (cache_hits + cache_misses) as f64) * 100.0
            } else {
                0.0
            }
        );

        RegistryScanResult {
            entries,
            total_count,
            scan_duration_ms,
            truncated,
        }
    }
}

impl Default for RegistryScanner {
    fn default() -> Self {
        Self::new()
    }
}

/// 按 exe 路径合并条目：同一 exe 被多个应用名注册时，其余键路径记入
/// related_paths（键名不允许含反斜杠，path 拼接无歧义），备份与删除一并处理。
fn merge_entry_for_exe(
    entries: &mut Vec<RegistryEntry>,
    seen_exes: &mut HashMap<String, usize>,
    app_name: String,
    exe_path: String,
) {
    let key_path = format!(r"HKEY_CLASSES_ROOT\Applications\{}", app_name);
    let exe_key = exe_path.to_lowercase();
    match seen_exes.get(&exe_key) {
        Some(&idx) => entries[idx].related_paths.push(key_path),
        None => {
            seen_exes.insert(exe_key, entries.len());
            entries.push(RegistryEntry {
                path: key_path,
                name: app_name,
                associated_path: exe_path.clone(),
                issue: format!("关联的可执行文件不存在: {}", exe_path),
                related_paths: Vec::new(),
            });
        }
    }
}

// ============================================================================
// 备份
// ============================================================================

/// 注册表备份管理器
///
/// 使用 `reg.exe export` 导出完整子键为 .reg 文件，可双击恢复。
pub struct RegistryBackup;

impl RegistryBackup {
    /// 批量导出注册表键到 .reg 文件
    pub fn export_backup(entries: &[RegistryEntry], backup_dir: &Path) -> Result<PathBuf, String> {
        fs::create_dir_all(backup_dir).map_err(|e| format!("创建备份目录失败: {}", e))?;

        let timestamp = chrono::Local::now().format("%Y%m%d_%H%M%S");
        let backup_file = backup_dir.join(format!("lightc_registry_backup_{}.reg", timestamp));

        let mut file =
            File::create(&backup_file).map_err(|e| format!("创建备份文件失败: {}", e))?;

        // .reg 文件头
        writeln!(file, "Windows Registry Editor Version 5.00")
            .map_err(|e| format!("写入备份文件失败: {}", e))?;
        writeln!(file).map_err(|e| format!("写入备份文件失败: {}", e))?;
        writeln!(
            file,
            "; LightC 注册表备份 — {}",
            chrono::Local::now().format("%Y-%m-%d %H:%M:%S")
        )
        .map_err(|e| format!("写入备份文件失败: {}", e))?;
        writeln!(file, "; 条目数: {}, 如需恢复请双击此文件", entries.len())
            .map_err(|e| format!("写入备份文件失败: {}", e))?;
        writeln!(file).map_err(|e| format!("写入备份文件失败: {}", e))?;

        for entry in entries {
            // 主键与同 exe 的关联键逐个导出：备份必须覆盖全部待删键，
            // 否则删除 related_paths 后这些键无法恢复
            Self::export_key_via_reg_exe(&mut file, &entry.path, &entry.associated_path)?;
            for related in &entry.related_paths {
                Self::export_key_via_reg_exe(&mut file, related, &entry.associated_path)?;
            }
        }

        file.flush()
            .map_err(|e| format!("刷新备份文件失败: {}", e))?;
        log::info!("注册表备份已保存: {:?}", backup_file);

        Ok(backup_file)
    }

    /// 使用 reg.exe export 导出完整注册表键
    ///
    /// `associated_path` 仅用于导出失败回退时记录注释：没有 exe 路径，
    /// 用户无法凭空重建这条关联，至少留下手动重建的线索。
    fn export_key_via_reg_exe(
        file: &mut File,
        key_path: &str,
        associated_path: &str,
    ) -> Result<(), String> {
        let temp_dir = std::env::temp_dir();
        // 文件名带纳秒时间戳：同一实例内并发删除任务共用进程号，
        // 固定文件名会互相覆盖备份内容（review 发现的竞态）。
        let temp_file = temp_dir.join(format!(
            "lightc_temp_export_{}_{}.reg",
            std::process::id(),
            chrono::Utc::now()
                .timestamp_nanos_opt()
                .unwrap_or_default()
        ));

        let reg_subpath = Self::to_reg_exe_format(key_path)?;

        let output = Command::new("reg")
            .args(["export", &reg_subpath, &temp_file.to_string_lossy(), "/y"])
            .output()
            .map_err(|e| format!("执行 reg export 失败: {}", e))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            // 回退：手动记录路径头与关联 exe，保证用户至少能手动重建该键
            writeln!(
                file,
                "; [回退] reg export 失败: {}. 手动记录路径",
                stderr.trim()
            )
            .map_err(|e| format!("写入备份注释失败: {}", e))?;
            writeln!(file, "[{}]", key_path).map_err(|e| format!("写入备份路径失败: {}", e))?;
            writeln!(
                file,
                "; 此条目备份失败，关联程序路径: {}；可手动重建 shell\\open\\command 默认值指向该路径",
                associated_path
            )
            .map_err(|e| format!("写入备份注释失败: {}", e))?;
            writeln!(file).map_err(|e| format!("写入备份失败: {}", e))?;
            return Ok(());
        }

        // reg.exe 在不同语言 Windows 上输出编码不同：
        // - 中文/日文/韩文 Windows → UTF-16 LE + BOM (\xFF\xFE)
        // - 英文 Windows → UTF-8 (无 BOM) 或 ANSI
        // 直接读 bytes 按 BOM 判断，兼容所有情况
        let raw_bytes = fs::read(&temp_file).map_err(|e| format!("读取临时导出文件失败: {}", e))?;
        let content = decode_reg_export(&raw_bytes)?;

        // 跳过 .reg 文件头，追加内容
        let mut started = false;
        for line in content.lines() {
            if !started {
                if line.is_empty() || line.starts_with("Windows Registry Editor") {
                    continue;
                }
                started = true;
            }
            writeln!(file, "{}", line).map_err(|e| format!("写入备份内容失败: {}", e))?;
        }
        writeln!(file).map_err(|e| format!("写入备份换行失败: {}", e))?;

        let _ = fs::remove_file(&temp_file);
        Ok(())
    }

    /// 路径转换: HKEY_CLASSES_ROOT\Applications\xxx → Applications\xxx (供 reg.exe)
    fn to_reg_exe_format(path: &str) -> Result<String, String> {
        if let Some(subpath) = path.strip_prefix("HKEY_CURRENT_USER\\") {
            Ok(format!("HKCU\\{}", subpath))
        } else if let Some(subpath) = path.strip_prefix("HKEY_LOCAL_MACHINE\\") {
            Ok(format!("HKLM\\{}", subpath))
        } else if let Some(subpath) = path.strip_prefix("HKEY_CLASSES_ROOT\\") {
            Ok(format!("HKCR\\{}", subpath))
        } else {
            Err(format!("无法解析注册表路径: {}", path))
        }
    }

    /// 默认备份目录
    pub fn get_backup_dir() -> PathBuf {
        dirs::document_dir()
            .unwrap_or_else(|| PathBuf::from("C:\\"))
            .join("LightC")
            .join("RegistryBackups")
    }
}

// ============================================================================
// 删除
// ============================================================================

/// 批量删除结果摘要：与 RegistryDeleteResult 字段一一对应，
/// 由 command 层包成完整结果返回。
pub struct RegistryBatchDeleteOutcome {
    pub deleted_count: u32,
    pub failed_entries: Vec<String>,
    pub errors: Vec<String>,
    pub permission_denied_count: u32,
}

/// 批量删除注册表条目（含同 exe 关联键）。调用前必须已完成备份。
///
/// 父键 HKCR\Applications 只打开一次循环复用；权限不足（os error 5，
/// 多为 HKLM 级残留经 HKCR 删除）单独计数，让前端能给出明确的
/// "需要管理员"提示，而不是笼统的删除失败。
pub fn delete_registry_entries_batch(entries: &[RegistryEntry]) -> RegistryBatchDeleteOutcome {
    let mut outcome = RegistryBatchDeleteOutcome {
        deleted_count: 0,
        failed_entries: Vec::new(),
        errors: Vec::new(),
        permission_denied_count: 0,
    };

    let parent_key = match RegKey::predef(HKEY_CLASSES_ROOT)
        .open_subkey_with_flags("Applications", KEY_WRITE)
    {
        Ok(k) => k,
        Err(e) => {
            // 父键都打不开（极罕见）：全部条目按失败处理，避免静默丢条目
            for entry in entries {
                outcome.failed_entries.push(entry.path.clone());
                outcome
                    .errors
                    .push(format!("打开 HKCR\\Applications 失败: {}", e));
            }
            return outcome;
        }
    };

    for entry in entries {
        match delete_entry_keys(&parent_key, entry) {
            Ok(()) => outcome.deleted_count += 1,
            Err((key_path, e)) => {
                outcome.failed_entries.push(entry.path.clone());
                if is_access_denied(&e) {
                    outcome.permission_denied_count += 1;
                }
                outcome
                    .errors
                    .push(format!("删除 {} 失败: {}", key_path, e));
            }
        }
    }

    outcome
}

/// 删除条目的主键与全部同 exe 关联键；任意一个失败都算该条目失败，
/// 已删成功的键保留删除状态（完整备份可整体恢复）。
fn delete_entry_keys(
    parent_key: &RegKey,
    entry: &RegistryEntry,
) -> Result<(), (String, std::io::Error)> {
    for key_path in std::iter::once(&entry.path).chain(entry.related_paths.iter()) {
        let child_name = application_key_name(key_path).map_err(|reason| {
            // 兼容旧版 Rust 工具链：不用 1.74+ 才有的 io::Error::other
            (
                key_path.clone(),
                std::io::Error::new(std::io::ErrorKind::Other, reason),
            )
        })?;
        parent_key
            .delete_subkey_all(child_name)
            .map_err(|e| (key_path.clone(), e))?;
    }
    Ok(())
}

/// 从 HKEY_CLASSES_ROOT\Applications\{name} 取子键名。
/// 防御式校验：路径必须在本模块扫描范围内，且键名不允许含反斜杠，
/// 防止把非法路径交给已打开的父键越级删除。
fn application_key_name(key_path: &str) -> Result<&str, String> {
    let rest = key_path
        .strip_prefix(r"HKEY_CLASSES_ROOT\Applications\")
        .ok_or_else(|| format!("路径不在 HKCR\\Applications 下: {}", key_path))?;
    if rest.is_empty() || rest.contains('\\') {
        return Err(format!("非法的应用键路径: {}", key_path));
    }
    Ok(rest)
}

/// 判断是否权限不足（ERROR_ACCESS_DENIED, os error 5）。
fn is_access_denied(e: &std::io::Error) -> bool {
    e.raw_os_error() == Some(5)
}

/// 解码 reg.exe 导出的 .reg 文件内容
///
/// reg.exe 输出编码随系统语言变化：
/// - 中日韩 Windows → UTF-16 LE + BOM (0xFF 0xFE)
/// - 英文/其他 Windows → UTF-8 (有/无 BOM)
/// 按前导 BOM 判断编码，无 BOM 则按 UTF-8/lossy 兜底
fn decode_reg_export(raw: &[u8]) -> Result<String, String> {
    if raw.len() >= 2 && raw[0] == 0xFF && raw[1] == 0xFE {
        // UTF-16 LE with BOM — 中文/日文/韩文 Windows 的默认输出
        let utf16: Vec<u16> = raw[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16(&utf16).map_err(|e| format!("UTF-16 解码失败: {}", e))
    } else if raw.len() >= 3 && raw[0] == 0xEF && raw[1] == 0xBB && raw[2] == 0xBF {
        // UTF-8 with BOM
        String::from_utf8(raw[3..].to_vec()).map_err(|e| format!("UTF-8 解码失败: {}", e))
    } else {
        // 无 BOM，按 UTF-8 尝试，失败则 lossy 兜底（兼容英文 Windows 的 ANSI 输出）
        Ok(String::from_utf8(raw.to_vec())
            .unwrap_or_else(|_| String::from_utf8_lossy(raw).into_owned()))
    }
}

// ============================================================================
// 测试
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_scanner_creation() {
        let scanner = RegistryScanner::new();
        assert!(scanner.path_cache.stats().0 == 0);
    }

    #[test]
    fn test_to_reg_exe_format() {
        // HKCR\Applications\xxx → HKCR\Applications\xxx
        let result =
            RegistryBackup::to_reg_exe_format(r"HKEY_CLASSES_ROOT\Applications\notepad.exe");
        assert_eq!(result.unwrap(), r"HKCR\Applications\notepad.exe");
    }

    #[test]
    fn test_is_definitely_safe_with_fake_path() {
        let mut cache = PathCache::new();
        assert!(is_definitely_safe_to_delete(
            r"C:\ThisPathDoesNotExist\fake.exe",
            &mut cache
        ));
    }

    #[test]
    fn test_is_definitely_safe_system32_rejected() {
        let mut cache = PathCache::new();
        assert!(!is_definitely_safe_to_delete(
            r"C:\Windows\System32\some.exe",
            &mut cache
        ));
    }

    #[test]
    fn test_is_definitely_safe_svchost_rejected() {
        let mut cache = PathCache::new();
        assert!(!is_definitely_safe_to_delete(
            r"C:\Program Files\SomeApp\svchost.exe",
            &mut cache
        ));
    }

    /// 同一 exe 的多个应用键应合并进同一条目的 related_paths，
    /// 保证备份与删除覆盖全部关联键（review 发现的假清理问题）。
    #[test]
    fn test_merge_entry_for_exe_groups_related_keys() {
        let mut entries = Vec::new();
        let mut seen = HashMap::new();

        merge_entry_for_exe(
            &mut entries,
            &mut seen,
            "app-a.exe".to_string(),
            r"C:\Gone\tool.exe".to_string(),
        );
        merge_entry_for_exe(
            &mut entries,
            &mut seen,
            "app-b.exe".to_string(),
            r"C:\Gone\tool.exe".to_string(),
        );
        merge_entry_for_exe(
            &mut entries,
            &mut seen,
            "other.exe".to_string(),
            r"C:\Gone\other.exe".to_string(),
        );

        assert_eq!(entries.len(), 2, "同 exe 两条应合并为一条");
        assert_eq!(entries[0].name, "app-a.exe");
        assert_eq!(
            entries[0].related_paths,
            vec![r"HKEY_CLASSES_ROOT\Applications\app-b.exe".to_string()]
        );
        assert!(entries[1].related_paths.is_empty());
    }

    /// 删除前防御式校验：仅接受本模块扫描产出的 Applications 键路径。
    #[test]
    fn test_application_key_name_validation() {
        assert_eq!(
            application_key_name(r"HKEY_CLASSES_ROOT\Applications\notepad.exe").unwrap(),
            "notepad.exe"
        );
        assert!(application_key_name(r"HKEY_LOCAL_MACHINE\SOFTWARE\x").is_err());
        assert!(application_key_name(r"HKEY_CLASSES_ROOT\Applications\a\b").is_err());
        assert!(application_key_name(r"HKEY_CLASSES_ROOT\Applications\").is_err());
    }

    /// 权限不足（HKLM 级残留）单独计数的前提是能准确识别 os error 5。
    #[test]
    fn test_is_access_denied() {
        assert!(is_access_denied(&std::io::Error::from_raw_os_error(5)));
        assert!(!is_access_denied(&std::io::Error::from_raw_os_error(2)));
    }
}
