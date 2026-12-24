// ============================================================================
// 删除安全保护常量（delete_engine 和 enhanced_delete 共享）
// 避免两个引擎各自维护不一致的保护列表
// ============================================================================

/// 把路径归一化：统一分隔符、转小写，并去掉盘符前缀（如 `c:`），
/// 让保护规则与系统安装在哪个盘无关。
pub fn normalize_path_without_drive(path: &str) -> String {
    let normalized = path.replace('/', "\\").to_ascii_lowercase();
    let bytes = normalized.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        normalized[2..].to_string()
    } else {
        normalized
    }
}

/// 绝对禁止删除的路径前缀（小写，相对盘符，按路径段边界匹配）。
///
/// 早期这里写死了 `c:\` 前缀，系统盘不在 C 时整套保护会失效；
/// 现在统一存去掉盘符后的形式，由 `is_protected_path_prefix()` 做边界匹配。
pub const PROTECTED_PATH_PREFIXES: &[&str] = &[
    "\\windows\\system32",
    "\\windows\\syswow64",
    "\\windows\\winsxs",
    "\\windows\\servicing",
    "\\windows\\assembly",
    "\\windows\\boot",
    "\\windows\\fonts",
    "\\windows\\inf",
    "\\windows\\microsoft.net",
    "\\windows\\security",
    // MSI 缓存与安装器缓存：删了已装软件无法卸载/修复（规则文档黑名单）。
    "\\windows\\installer",
    // Windows 更新历史数据库：只允许清 Download，Database 永远不碰。
    "\\windows\\softwaredistribution\\database",
    "\\program files",
    "\\program files (x86)",
    "\\programdata\\package cache",
    "\\system volume information",
    "\\users\\default",
    "\\users\\public\\desktop",
    "\\programdata\\microsoft\\windows",
    "\\programdata\\microsoft\\windows defender",
    "\\recovery",
    "\\$recycle.bin",
    // 旧版 Windows 安装与功能升级残留（系统升级后保留约 10 天用于回退旧版本）。
    // 这些目录归系统所有、内部权限不一致：直接 remove_dir_all 会在中途失败并留下
    // "删一半"的状态，而清理它们只有磁盘清理 / 存储感知两个受支持的入口。
    // 前端已把该分类标为系统托管、不提供删除，这里是第二道闸门，防止有别的路径绕过去。
    "\\windows.old",
    "\\$windows.~bt",
    "\\$windows.~ws",
    "\\$getcurrent",
];

/// 判断路径是否命中受保护前缀。
///
/// 先去掉盘符再比较，并要求路径段边界（`\windows\old` 不能匹配 `\windows\oldx`）。
/// 可重建缓存目录的精确例外（`is_rebuildable_system_cache_path`）由调用方另行放行。
pub fn is_protected_path_prefix(path: &str) -> bool {
    let normalized = normalize_path_without_drive(path);
    PROTECTED_PATH_PREFIXES.iter().any(|prefix| {
        normalized
            .strip_prefix(prefix)
            .map_or(false, |rest| rest.is_empty() || rest.starts_with('\\'))
    })
}

/// 绝对禁止删除的文件名（小写，精确匹配）
pub const PROTECTED_FILES: &[&str] = &[
    // Windows 核心系统文件
    "ntoskrnl.exe",
    "hal.dll",
    "ntdll.dll",
    "kernel32.dll",
    "kernelbase.dll",
    "user32.dll",
    "gdi32.dll",
    "advapi32.dll",
    "shell32.dll",
    "ole32.dll",
    "bootmgr",
    "bcd",
    "ntldr",
    "boot.ini",
    "pagefile.sys",
    "hiberfil.sys",
    "swapfile.sys",
    "desktop.ini",
    "ntuser.dat",
    "usrclass.dat",
    // Windows 更新历史数据库（规则文档要求永远不碰）
    "datastore.edb",
    // 社交软件配置文件（防止误删导致数据丢失）
    "config.data",
    "accinfo.dat",
    "msg.db",
    "micromsg.db",
    "contact.db",
    "emotion.db",
    "favorite.db",
    "publicmsg.db",
    "nt_db",
    "nt_config",
];

/// 在 Windows 目录下禁止删除的扩展名（小写）
pub const PROTECTED_EXTENSIONS_IN_WINDOWS: &[&str] = &[
    "sys", "dll", "exe", "drv", "ocx", "cpl", "msi", "msp", "msu", "cat", "mum", "manifest",
];

/// 判断是否为 Windows 清理向导明确允许重建的系统缓存子目录。
/// 这些目录位于受保护的系统根目录下，因此删除引擎必须只放行精确子路径，不能放宽整个父目录。
pub fn is_rebuildable_system_cache_path(path: &str) -> bool {
    let normalized = path.replace('/', "\\").to_ascii_lowercase();
    [
        "\\windows\\system32\\d3d_cache",
        "\\programdata\\microsoft\\windows defender\\localcopy",
        "\\programdata\\microsoft\\windows defender\\support",
        "\\programdata\\microsoft\\windows defender\\scans\\history\\service",
        // Windows 错误报告的队列与归档目录：只存放崩溃报告，系统会在下次崩溃时重建。
        // 深度扫描会命中 ReportQueue/ReportArchive，这里必须同样放行，否则会扫出来却删不掉。
        "\\programdata\\microsoft\\windows\\wer\\reportqueue",
        "\\programdata\\microsoft\\windows\\wer\\reportarchive",
    ]
    .iter()
    .any(|marker| {
        let Some(start) = normalized.find(marker) else {
            return false;
        };
        let suffix = &normalized[start + marker.len()..];
        let has_drive_root_boundary = start > 0 && normalized.as_bytes()[start - 1] == b':';
        // 必须同时匹配系统盘根目录和完整目录名，避免误放行嵌套伪造路径或 Support2。
        has_drive_root_boundary && (suffix.is_empty() || suffix.starts_with('\\'))
    })
}

/// 判断路径是否属于 Windows 更新相关目录（下载缓存、传递优化缓存、更新暂存残留）。
///
/// 这些目录里的文件常被 `wuauserv` / `dosvc` 占用：清理时禁止走“重启删除”和
/// 强行接管所有权，避免把正在安装的更新负载排进重启删除队列。
pub fn is_windows_update_cache_path(path: &str) -> bool {
    let normalized = normalize_path_without_drive(path);
    const MARKERS: &[&str] = &[
        "\\windows\\softwaredistribution\\download",
        "\\windows\\softwaredistribution\\deliveryoptimization",
        "\\windows\\serviceprofiles\\networkservice\\appdata\\local\\microsoft\\windows\\deliveryoptimization",
        "\\$winreagent",
    ];
    MARKERS.iter().any(|marker| {
        normalized
            .strip_prefix(marker)
            .map_or(false, |rest| rest.is_empty() || rest.starts_with('\\'))
    })
}

/// 判断是否为 CBS 历史日志包（`Windows\Logs\CBS\CbsPersist_*.cab`）。
///
/// 只认这一种历史归档：`CBS.log` 及其它 CBS 文件是排查更新故障的依据，继续排除。
pub fn is_cbs_persist_archive(path: &str) -> bool {
    let normalized = normalize_path_without_drive(path);
    let Some(rest) = normalized.strip_prefix("\\windows\\logs\\cbs\\") else {
        return false;
    };
    // 只允许 CBS 目录直属文件，避免放行子目录里的同名文件。
    !rest.contains('\\') && rest.starts_with("cbspersist_") && rest.ends_with(".cab")
}

/// 判断路径中是否包含 `..` 或 `.` 路径段。
///
/// 深度清理的白名单校验是子串匹配，`Download\..\Database\DataStore.edb` 这类路径
/// 能骗过规则；删除入口统一拒绝含相对路径段的输入。
pub fn contains_relative_path_segment(path: &str) -> bool {
    path.split(|ch| ch == '\\' || ch == '/')
        .any(|segment| segment == ".." || segment == ".")
}

#[cfg(test)]
mod tests {
    use super::{
        contains_relative_path_segment, is_cbs_persist_archive, is_protected_path_prefix,
        is_rebuildable_system_cache_path, is_windows_update_cache_path,
    };

    #[test]
    fn matches_only_explicit_cache_directory_boundaries() {
        // 只允许清理向导明确列出的目录，避免相似目录名被误放行。
        assert!(is_rebuildable_system_cache_path(
            r"C:\ProgramData\Microsoft\Windows Defender\Support\MPLog.log"
        ));
        assert!(is_rebuildable_system_cache_path(
            r"C:\ProgramData\Microsoft\Windows Defender\Scans\History\Service\DetectionHistory\entry.bin"
        ));
        assert!(!is_rebuildable_system_cache_path(
            r"C:\ProgramData\Microsoft\Windows Defender\Support2\MPLog.log"
        ));
        // 仿冒目录名不得放行删除。
        assert!(!is_rebuildable_system_cache_path(
            r"C:\ProgramData\Microsoft\Windows Defender\Scans\History\ServiceEvil\entry.bin"
        ));
        assert!(!is_rebuildable_system_cache_path(
            r"C:\ProgramData\Microsoft\Windows Defender\Quarantine\entry.bin"
        ));
        assert!(!is_rebuildable_system_cache_path(
            r"C:\Temp\ProgramData\Microsoft\Windows Defender\Support\entry.bin"
        ));
    }

    #[test]
    fn protected_prefix_is_drive_agnostic_and_segment_bounded() {
        // 系统盘不在 C 时保护同样生效。
        assert!(is_protected_path_prefix(r"D:\Windows\WinSxS\Temp\x.dll"));
        assert!(is_protected_path_prefix(r"C:\Windows\System32\kernel32.dll"));
        assert!(is_protected_path_prefix(
            r"C:\Windows\SoftwareDistribution\Database\DataStore.edb"
        ));
        assert!(is_protected_path_prefix(r"C:\System Volume Information\x"));
        assert!(is_protected_path_prefix(r"C:\ProgramData\Package Cache\a.msi"));
        assert!(is_protected_path_prefix(r"C:\$GetCurrent\setup.exe"));
        // 相似目录名不能被当成受保护前缀，也不应误伤正常缓存目录。
        assert!(!is_protected_path_prefix(r"C:\Windows\System32x\a.dll"));
        assert!(!is_protected_path_prefix(r"C:\Windows\SoftwareDistribution\Download\a.cab"));
        assert!(!is_protected_path_prefix(r"C:\$WinREAgent\Scratch\x"));
    }

    #[test]
    fn windows_update_cache_path_matches_only_update_directories() {
        assert!(is_windows_update_cache_path(
            r"C:\Windows\SoftwareDistribution\Download\abc.cab"
        ));
        assert!(is_windows_update_cache_path(
            r"D:\Windows\ServiceProfiles\NetworkService\AppData\Local\Microsoft\Windows\DeliveryOptimization\Cache\x"
        ));
        assert!(is_windows_update_cache_path(r"C:\$WinREAgent\Scratch\a"));
        assert!(!is_windows_update_cache_path(
            r"C:\Windows\SoftwareDistribution\Database\DataStore.edb"
        ));
        assert!(!is_windows_update_cache_path(r"C:\Windows\Temp\a.tmp"));
    }

    #[test]
    fn cbs_persist_archive_matches_only_history_cabs() {
        assert!(is_cbs_persist_archive(
            r"C:\Windows\Logs\CBS\CbsPersist_20261201.cab"
        ));
        assert!(!is_cbs_persist_archive(r"C:\Windows\Logs\CBS\CBS.log"));
        assert!(!is_cbs_persist_archive(
            r"C:\Windows\Logs\CBS\sub\CbsPersist_20261201.cab"
        ));
        assert!(!is_cbs_persist_archive(r"C:\Windows\Temp\CbsPersist_1.cab"));
    }

    #[test]
    fn relative_path_segments_are_rejected() {
        assert!(contains_relative_path_segment(
            r"C:\Windows\SoftwareDistribution\Download\..\Database\DataStore.edb"
        ));
        assert!(contains_relative_path_segment(r"C:\Windows\.\Temp\a"));
        assert!(!contains_relative_path_segment(
            r"C:\Windows\SoftwareDistribution\Download\a.cab"
        ));
    }
}
