// ============================================================================
// 垃圾文件分类定义
// 定义了各种可清理的垃圾文件类型及其扫描规则
// ============================================================================

use serde::{Deserialize, Serialize};

/// 垃圾文件分类枚举
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum JunkCategory {
    /// Windows临时文件 (%TEMP%, Windows\Temp)
    WindowsTemp,
    /// 系统缓存文件 (Prefetch, SoftwareDistribution等)
    SystemCache,
    /// 浏览器缓存 (Chrome, Edge, Firefox等)
    BrowserCache,
    /// 回收站
    RecycleBin,
    /// Windows更新缓存
    WindowsUpdate,
    /// Windows 传递优化缓存
    DeliveryOptimization,
    /// Microsoft Defender 防病毒非关键文件
    WindowsDefenderCache,
    /// 缩略图缓存
    ThumbnailCache,
    /// 日志文件
    LogFiles,
    /// 内存转储文件
    MemoryDump,
    /// 旧版Windows安装文件 (Windows.old)
    OldWindowsInstallation,
    /// 应用程序缓存
    AppCache,
    /// 第三方应用缓存（Discord、Teams、网易云音乐等）
    ThirdPartyAppCache,
    /// 字体缓存
    FontCache,
    /// Windows错误报告
    WindowsErrorReports,
    /// 安装程序临时文件
    InstallerTemp,
    /// 剪贴板缓存
    ClipboardCache,
    /// DirectX/GPU Shader 缓存
    ShaderCache,
}

impl JunkCategory {
    /// 获取分类的中文显示名称
    pub fn display_name(&self) -> &'static str {
        match self {
            JunkCategory::WindowsTemp => "Windows临时文件",
            JunkCategory::SystemCache => "系统缓存",
            JunkCategory::BrowserCache => "浏览器缓存",
            JunkCategory::RecycleBin => "回收站",
            JunkCategory::WindowsUpdate => "Windows更新缓存",
            JunkCategory::DeliveryOptimization => "传递优化文件",
            JunkCategory::WindowsDefenderCache => "Microsoft Defender 防病毒",
            JunkCategory::ThumbnailCache => "缩略图缓存",
            JunkCategory::LogFiles => "日志文件",
            JunkCategory::MemoryDump => "内存转储文件",
            JunkCategory::OldWindowsInstallation => "旧版Windows安装",
            JunkCategory::AppCache => "应用程序缓存",
            JunkCategory::ThirdPartyAppCache => "第三方应用缓存",
            JunkCategory::FontCache => "字体缓存",
            JunkCategory::WindowsErrorReports => "Windows错误报告",
            JunkCategory::InstallerTemp => "安装程序临时文件",
            JunkCategory::ClipboardCache => "剪贴板缓存",
            JunkCategory::ShaderCache => "DirectX Shader 缓存",
        }
    }

    /// 获取分类的描述信息
    pub fn description(&self) -> &'static str {
        match self {
            JunkCategory::WindowsTemp => "系统和应用程序产生的临时文件，可安全删除",
            JunkCategory::SystemCache => "Windows系统预读取和分发缓存文件",
            JunkCategory::BrowserCache => {
                "浏览器保存的网页资源缓存（不含 Cookie 和登录状态），删除后网页首次访问较慢"
            }
            JunkCategory::RecycleBin => "已删除但未彻底清除的文件",
            JunkCategory::WindowsUpdate => "Windows更新下载的安装包缓存与更新暂存残留",
            JunkCategory::DeliveryOptimization => {
                "Windows 传递优化下载和分发过程中产生的可重建缓存"
            }
            JunkCategory::WindowsDefenderCache => {
                "Microsoft Defender 生成的非关键日志和临时文件，删除后会自动重建"
            }
            JunkCategory::ThumbnailCache => "文件夹中图片和视频的缩略图缓存",
            JunkCategory::LogFiles => "系统和应用程序的日志记录文件",
            JunkCategory::MemoryDump => "系统崩溃时产生的内存转储文件",
            JunkCategory::OldWindowsInstallation => "系统升级后保留的旧版Windows文件",
            JunkCategory::AppCache => "各类应用程序产生的缓存文件",
            JunkCategory::ThirdPartyAppCache => {
                "Discord、Teams、网易云音乐等第三方应用的可重建缓存，删除后应用会自动重新生成"
            }
            JunkCategory::FontCache => "Windows字体渲染缓存，删除后会自动重建",
            JunkCategory::WindowsErrorReports => "系统和应用崩溃时生成的错误报告文件",
            JunkCategory::InstallerTemp => "软件安装过程中产生的临时文件",
            JunkCategory::ClipboardCache => "剪贴板历史记录缓存文件",
            JunkCategory::ShaderCache => "GPU 着色器编译缓存，删除后游戏和应用首次运行时会重新生成",
        }
    }

    /// 获取分类的风险等级 (1-5, 1最安全)
    pub fn risk_level(&self) -> u8 {
        match self {
            JunkCategory::WindowsTemp => 1,
            JunkCategory::ThumbnailCache => 1,
            JunkCategory::FontCache => 1,
            JunkCategory::ClipboardCache => 1,
            JunkCategory::ShaderCache => 1,
            JunkCategory::BrowserCache => 2,
            JunkCategory::WindowsUpdate => 2,
            JunkCategory::DeliveryOptimization => 2,
            JunkCategory::WindowsDefenderCache => 2,
            JunkCategory::LogFiles => 2,
            JunkCategory::WindowsErrorReports => 2,
            JunkCategory::InstallerTemp => 2,
            JunkCategory::RecycleBin => 3,
            JunkCategory::SystemCache => 3,
            JunkCategory::AppCache => 3,
            JunkCategory::ThirdPartyAppCache => 2,
            JunkCategory::MemoryDump => 3,
            JunkCategory::OldWindowsInstallation => 3,
        }
    }

    /// 该分类是否由系统托管 —— 由系统托管的分类不参与本应用的直接删除，只引导系统工具。
    ///
    /// 目前只有旧版 Windows 安装（Windows.old / $Windows.~BT / $Windows.~WS）：
    /// 这些目录归系统所有、默认保留 10 天用于回退旧版本，Windows 只开放
    /// 「磁盘清理 / 存储感知」两个入口。应用内直接删除会失败；即便删成功，
    /// 也意味着用户失去回退旧版本的能力，所以不该由本应用代劳。
    pub fn is_system_managed(&self) -> bool {
        matches!(self, JunkCategory::OldWindowsInstallation)
    }

    /// 获取该分类需要扫描的路径列表
    pub fn get_scan_paths(&self) -> Vec<ScanPath> {
        match self {
            JunkCategory::WindowsTemp => vec![
                ScanPath::env_path("TEMP", None),
                ScanPath::env_path("TMP", None),
                // 使用系统根目录而不是硬编码 C 盘，兼容 Windows 安装在其他盘符的情况。
                ScanPath::env_path("SYSTEMROOT", Some("Temp")),
                // Windows 10/11 的系统级临时目录：深度扫描早已覆盖，快速扫描补齐保持一致。
                ScanPath::env_path("SYSTEMROOT", Some("SystemTemp")),
            ],
            JunkCategory::SystemCache => vec![
                // Windows 预读取缓存
                ScanPath::env_path("SYSTEMROOT", Some("Prefetch")),
                // Windows 应用程序缓存
                ScanPath::env_path("LOCALAPPDATA", Some("Microsoft\\Windows\\Caches")),
            ],
            JunkCategory::BrowserCache => vec![
                // 兼容旧版 IE/WinINet 的 Temporary Internet Files 重解析路径，
                // 该目录只包含可重建的网页资源缓存，不包含 Cookies。
                ScanPath::env_path("LOCALAPPDATA", Some("Microsoft\\Windows\\INetCache")),
                // Chrome - 主缓存
                ScanPath::glob_path("LOCALAPPDATA", "Google\\Chrome\\User Data\\Default\\Cache"),
                ScanPath::glob_path(
                    "LOCALAPPDATA",
                    "Google\\Chrome\\User Data\\Default\\Code Cache",
                ),
                ScanPath::glob_path(
                    "LOCALAPPDATA",
                    "Google\\Chrome\\User Data\\Default\\GPUCache",
                ),
                ScanPath::glob_path(
                    "LOCALAPPDATA",
                    "Google\\Chrome\\User Data\\Profile *\\Cache",
                ),
                ScanPath::glob_path(
                    "LOCALAPPDATA",
                    "Google\\Chrome\\User Data\\Profile *\\Code Cache",
                ),
                ScanPath::glob_path("LOCALAPPDATA", "Google\\Chrome\\User Data\\ShaderCache"),
                // Edge - 主缓存
                ScanPath::glob_path("LOCALAPPDATA", "Microsoft\\Edge\\User Data\\Default\\Cache"),
                ScanPath::glob_path(
                    "LOCALAPPDATA",
                    "Microsoft\\Edge\\User Data\\Default\\Code Cache",
                ),
                ScanPath::glob_path(
                    "LOCALAPPDATA",
                    "Microsoft\\Edge\\User Data\\Default\\GPUCache",
                ),
                ScanPath::glob_path(
                    "LOCALAPPDATA",
                    "Microsoft\\Edge\\User Data\\Profile *\\Cache",
                ),
                ScanPath::glob_path(
                    "LOCALAPPDATA",
                    "Microsoft\\Edge\\User Data\\Profile *\\Code Cache",
                ),
                ScanPath::glob_path("LOCALAPPDATA", "Microsoft\\Edge\\User Data\\ShaderCache"),
                // Firefox - 具体缓存目录
                ScanPath::glob_path("LOCALAPPDATA", "Mozilla\\Firefox\\Profiles\\*\\cache2"),
                ScanPath::glob_path("APPDATA", "Mozilla\\Firefox\\Profiles\\*\\cache2"),
                // Brave 浏览器
                ScanPath::env_path(
                    "LOCALAPPDATA",
                    Some("BraveSoftware\\Brave-Browser\\User Data\\Default\\Cache"),
                ),
                ScanPath::env_path(
                    "LOCALAPPDATA",
                    Some("BraveSoftware\\Brave-Browser\\User Data\\Default\\Code Cache"),
                ),
                // Opera 浏览器
                ScanPath::env_path("APPDATA", Some("Opera Software\\Opera Stable\\Cache")),
                // 国产与国际 Chromium 系浏览器（缓存结构与 Chrome 一致，删除后自动重建）
                ScanPath::glob_path("LOCALAPPDATA", "Tencent\\QQBrowser\\User Data\\Default\\Cache"),
                ScanPath::glob_path(
                    "LOCALAPPDATA",
                    "Tencent\\QQBrowser\\User Data\\Default\\Code Cache",
                ),
                ScanPath::glob_path("LOCALAPPDATA", "360Chrome\\Chrome\\User Data\\Default\\Cache"),
                ScanPath::glob_path(
                    "LOCALAPPDATA",
                    "360Chrome\\Chrome\\User Data\\Default\\Code Cache",
                ),
                ScanPath::glob_path("LOCALAPPDATA", "360se6\\User Data\\Default\\Cache"),
                ScanPath::glob_path("LOCALAPPDATA", "UCBrowser\\User Data\\Default\\Cache"),
                ScanPath::glob_path("LOCALAPPDATA", "Vivaldi\\User Data\\Default\\Cache"),
                ScanPath::glob_path("LOCALAPPDATA", "YandexBrowser\\User Data\\Default\\Cache"),
                ScanPath::glob_path("LOCALAPPDATA", "CentBrowser\\User Data\\Default\\Cache"),
            ],
            JunkCategory::RecycleBin => get_all_drive_letters()
                .into_iter()
                .map(|letter| ScanPath::fixed_path(&format!("{}:\\$Recycle.Bin", letter)))
                .collect(),
            JunkCategory::WindowsUpdate => vec![
                ScanPath::env_path("SYSTEMROOT", Some("SoftwareDistribution\\Download")),
                // 更新暂存残留（隐藏系统目录）：归入更新缓存分类，清理前后都有更新活动检测兜底。
                ScanPath::system_drive_path("$WinREAgent"),
            ],
            JunkCategory::DeliveryOptimization => vec![
                // 新旧 Windows 版本使用不同服务账户目录，两个白名单根目录都只包含可重建缓存。
                ScanPath::env_path(
                    "SYSTEMROOT",
                    Some("SoftwareDistribution\\DeliveryOptimization"),
                ),
                ScanPath::env_path(
                    "SYSTEMROOT",
                    Some("ServiceProfiles\\NetworkService\\AppData\\Local\\Microsoft\\Windows\\DeliveryOptimization\\Cache"),
                ),
            ],
            JunkCategory::WindowsDefenderCache => vec![
                // Windows 清理向导的 Defender 项只指向这几个非关键目录，不泛扫 Defender 数据根目录。
                ScanPath::env_path(
                    "PROGRAMDATA",
                    Some("Microsoft\\Windows Defender\\LocalCopy"),
                ),
                ScanPath::env_path(
                    "PROGRAMDATA",
                    Some("Microsoft\\Windows Defender\\Support"),
                ),
                // Defender 扫描历史目录（扫描完成后自动重建），与 Windows 清理向导的 Defender 项一致。
                ScanPath::env_path(
                    "PROGRAMDATA",
                    Some("Microsoft\\Windows Defender\\Scans\\History\\Service"),
                ),
            ],
            JunkCategory::LogFiles => vec![
                ScanPath::env_path("SYSTEMROOT", Some("Logs")),
                ScanPath::env_path("LOCALAPPDATA", Some("CrashDumps")),
            ],
            JunkCategory::MemoryDump => vec![
                ScanPath::env_path("SYSTEMROOT", Some("Minidump")),
                ScanPath::env_path("SYSTEMROOT", Some("MEMORY.DMP")),
            ],
            JunkCategory::OldWindowsInstallation => vec![
                // 旧系统目录位于系统盘根目录，用 SYSTEMDRIVE 兼容非 C 盘安装。
                ScanPath::system_drive_path("Windows.old"),
                ScanPath::system_drive_path("$Windows.~BT"),
                ScanPath::system_drive_path("$Windows.~WS"),
                // 功能升级媒体残留：和 Windows.old 同性质，只展示大小并引导系统磁盘清理。
                ScanPath::system_drive_path("$GetCurrent"),
            ],
            JunkCategory::AppCache => vec![
                ScanPath::env_path("LOCALAPPDATA", Some("Microsoft\\Windows\\WebCache")),
                // 不再泛扫 Packages\*\LocalCache：MSIX 桌面应用会把 WebView2 用户 Profile、
                // 会话索引和应用状态放在这里，直接按 "*" 清理会误删 Claude 等应用的持久化数据。
            ],
            JunkCategory::ThirdPartyAppCache => vec![
                // Chromium 系桌面应用的标准缓存目录（Cache/Code Cache/GPUCache/ShaderCache），
                // 删除后应用启动时会自动重建；glob 模式在应用未安装时自动跳过，无扫描开销。
                // Discord
                ScanPath::glob_path("APPDATA", "discord\\Cache"),
                ScanPath::glob_path("APPDATA", "discord\\Code Cache"),
                ScanPath::glob_path("APPDATA", "discord\\GPUCache"),
                ScanPath::glob_path("APPDATA", "discord\\ShaderCache"),
                // Slack
                ScanPath::glob_path("APPDATA", "Slack\\Cache"),
                // Microsoft Teams
                ScanPath::glob_path("APPDATA", "Microsoft\\Teams\\Cache"),
                ScanPath::glob_path("APPDATA", "Microsoft\\Teams\\GPUCache"),
                // Steam 内置浏览器缓存
                ScanPath::glob_path("LOCALAPPDATA", "Steam\\htmlcache"),
                // Epic Games Launcher 内置浏览器缓存
                ScanPath::glob_path("LOCALAPPDATA", "EpicGamesLauncher\\Saved\\webcache"),
                // 网易云音乐
                ScanPath::glob_path("LOCALAPPDATA", "Netease\\CloudMusic\\Cache"),
                // QQ音乐
                ScanPath::glob_path("APPDATA", "Tencent\\QQMusic\\Cache"),
            ],
            JunkCategory::FontCache => vec![ScanPath::env_path(
                "SYSTEMROOT",
                Some("ServiceProfiles\\LocalService\\AppData\\Local\\FontCache"),
            )],
            JunkCategory::WindowsErrorReports => vec![
                ScanPath::env_path("LOCALAPPDATA", Some("Microsoft\\Windows\\WER")),
                // ProgramData 也使用环境变量，避免系统盘不在 C 盘时漏扫。
                ScanPath::env_path("PROGRAMDATA", Some("Microsoft\\Windows\\WER")),
            ],
            JunkCategory::InstallerTemp => vec![
                // 不再清理 Windows\Installer\$PatchCache$：Windows\Installer 属于规则文档黑名单
                // （MSI 缓存，删了已装软件无法卸载/修复），且快速扫描本来就被系统目录保护拦住，
                // 只有深度扫描能命中，两个模式口径不一致。
                // 下载的安装程序
                ScanPath::env_path("LOCALAPPDATA", Some("Downloaded Installations")),
                // C:\NVIDIA、C:\AMD、C:\Intel 是用户主动保存的驱动安装包，
                // 删除后可能导致用户无法回退驱动，不再纳入扫描范围
            ],
            JunkCategory::ClipboardCache => vec![ScanPath::env_path(
                "LOCALAPPDATA",
                Some("Microsoft\\Windows\\Clipboard"),
            )],
            JunkCategory::ThumbnailCache => vec![
                ScanPath::env_path("LOCALAPPDATA", Some("Microsoft\\Windows\\Explorer")),
                // 缩略图按用户配置文件保存，补扫同一系统盘上的其他用户，但不扩大到整个 Users。
                ScanPath::glob_path(
                    "SYSTEMDRIVE",
                    "Users\\*\\AppData\\Local\\Microsoft\\Windows\\Explorer",
                ),
            ],
            JunkCategory::ShaderCache => vec![
                // D3DCache 位于 System32 下，但它是可重建缓存，扫描器会对该白名单例外放行。
                ScanPath::env_path("SYSTEMROOT", Some("System32\\d3d_cache")),
                ScanPath::env_path("LOCALAPPDATA", Some("D3DSCache")),
                ScanPath::env_path("LOCALAPPDATA", Some("AMD\\DxCache")),
                ScanPath::env_path("LOCALAPPDATA", Some("NVIDIA\\DXCache")),
                ScanPath::env_path("LOCALAPPDATA", Some("Intel\\ShaderCache")),
            ],
        }
    }

    /// 获取该分类的文件过滤规则
    pub fn get_file_patterns(&self) -> Vec<&'static str> {
        match self {
            JunkCategory::WindowsTemp => vec!["*"],
            // 系统缓存根目录已经是明确白名单，匹配全部文件可覆盖 Prefetch 和 Caches 中
            // 不带 .pf 扩展名的可重建文件，同时不会扩大到 Windows 其他目录。
            JunkCategory::SystemCache => vec!["*"],
            JunkCategory::BrowserCache => vec!["*"],
            JunkCategory::RecycleBin => vec!["*"],
            JunkCategory::WindowsUpdate => vec!["*"],
            JunkCategory::DeliveryOptimization => vec!["*"],
            JunkCategory::WindowsDefenderCache => vec!["*"],
            JunkCategory::ThumbnailCache => vec!["thumbcache_*.db", "iconcache_*.db"],
            JunkCategory::LogFiles => vec!["*.log", "*.etl", "*.evtx", "CbsPersist_*.cab"],
            JunkCategory::MemoryDump => vec!["*.dmp", "MEMORY.DMP"],
            JunkCategory::OldWindowsInstallation => vec!["*"],
            JunkCategory::AppCache => vec!["*"],
            JunkCategory::ThirdPartyAppCache => vec!["*"],
            JunkCategory::FontCache => vec!["*"],
            JunkCategory::WindowsErrorReports => vec!["*"],
            JunkCategory::InstallerTemp => vec!["*"],
            JunkCategory::ClipboardCache => vec!["*"],
            JunkCategory::ShaderCache => vec!["*"],
        }
    }

    /// 获取所有分类
    pub fn all() -> Vec<JunkCategory> {
        vec![
            JunkCategory::WindowsTemp,
            JunkCategory::SystemCache,
            JunkCategory::BrowserCache,
            JunkCategory::RecycleBin,
            JunkCategory::WindowsUpdate,
            JunkCategory::DeliveryOptimization,
            JunkCategory::WindowsDefenderCache,
            JunkCategory::ThumbnailCache,
            JunkCategory::LogFiles,
            JunkCategory::MemoryDump,
            JunkCategory::OldWindowsInstallation,
            JunkCategory::AppCache,
            JunkCategory::ThirdPartyAppCache,
            JunkCategory::FontCache,
            JunkCategory::WindowsErrorReports,
            JunkCategory::InstallerTemp,
            JunkCategory::ClipboardCache,
            JunkCategory::ShaderCache,
        ]
    }
}

/// 获取当前系统中存在的驱动器盘符
fn get_all_drive_letters() -> Vec<char> {
    ('A'..='Z')
        .filter(|letter| {
            let path = std::path::PathBuf::from(format!("{}:\\", letter));
            path.exists() && path.is_dir()
        })
        .collect()
}

/// 扫描路径配置
#[derive(Debug, Clone)]
pub struct ScanPath {
    /// 路径类型
    pub path_type: PathType,
    /// 基础路径或环境变量名
    pub base: String,
    /// 子路径（可选）
    pub sub_path: Option<String>,
}

/// 路径类型
#[derive(Debug, Clone)]
pub enum PathType {
    /// 固定路径
    Fixed,
    /// 基于环境变量的路径
    EnvBased,
    /// 基于环境变量的通配符展开路径
    GlobExpand,
    /// 基于系统盘环境变量的绝对路径，避免 `C:` 被解释为盘符相对路径
    SystemDriveBased,
}

impl ScanPath {
    /// 创建固定路径
    pub fn fixed_path(path: &str) -> Self {
        ScanPath {
            path_type: PathType::Fixed,
            base: path.to_string(),
            sub_path: None,
        }
    }

    /// 创建基于环境变量的路径
    pub fn env_path(env_var: &str, sub_path: Option<&str>) -> Self {
        ScanPath {
            path_type: PathType::EnvBased,
            base: env_var.to_string(),
            sub_path: sub_path.map(|s| s.to_string()),
        }
    }

    /// 创建基于环境变量的通配符路径
    pub fn glob_path(env_var: &str, pattern: &str) -> Self {
        ScanPath {
            path_type: PathType::GlobExpand,
            base: env_var.to_string(),
            sub_path: Some(pattern.to_string()),
        }
    }

    /// 创建基于 SYSTEMDRIVE 的绝对路径。
    pub fn system_drive_path(sub_path: &str) -> Self {
        ScanPath {
            path_type: PathType::SystemDriveBased,
            base: "SYSTEMDRIVE".to_string(),
            sub_path: Some(sub_path.to_string()),
        }
    }

    /// 解析为实际路径
    pub fn resolve(&self) -> Option<std::path::PathBuf> {
        match &self.path_type {
            PathType::Fixed => {
                let path = std::path::PathBuf::from(&self.base);
                if path.exists() {
                    Some(path)
                } else {
                    log::debug!("扫描路径不存在，跳过: {:?}", path);
                    None
                }
            }
            PathType::EnvBased => std::env::var(&self.base).ok().and_then(|base_path| {
                let mut path = std::path::PathBuf::from(base_path);
                if let Some(sub) = &self.sub_path {
                    path.push(sub);
                }
                if path.exists() {
                    Some(path)
                } else {
                    log::debug!("扫描路径不存在，跳过: {:?}", path);
                    None
                }
            }),
            PathType::SystemDriveBased => {
                // SYSTEMDRIVE 通常为 `C:`，显式补上根目录，避免生成 `C:Windows.old` 盘符相对路径。
                let drive = std::env::var(&self.base)
                    .or_else(|_| {
                        // 某些精简环境可能没有 SYSTEMDRIVE，使用 SYSTEMROOT 的盘符作为兜底。
                        std::env::var("SYSTEMROOT")
                            .map(|system_root| system_root.chars().take(2).collect::<String>())
                    })
                    .unwrap_or_else(|_| "C:".to_string());
                let drive_root =
                    format!("{}\\", drive.trim_end_matches('\\').trim_end_matches('/'));
                let mut path = std::path::PathBuf::from(drive_root);
                if let Some(sub) = &self.sub_path {
                    path.push(sub);
                }
                if path.exists() {
                    Some(path)
                } else {
                    log::debug!("扫描路径不存在，跳过: {:?}", path);
                    None
                }
            }
            PathType::GlobExpand => None,
        }
    }

    /// 解析为实际路径列表
    pub fn resolve_all(&self) -> Vec<std::path::PathBuf> {
        match &self.path_type {
            PathType::Fixed | PathType::EnvBased | PathType::SystemDriveBased => {
                self.resolve().into_iter().collect()
            }
            PathType::GlobExpand => {
                let Some(pattern) = &self.sub_path else {
                    return Vec::new();
                };

                let Ok(base_path) = std::env::var(&self.base) else {
                    log::debug!("环境变量不存在，跳过 Glob 展开: {}", self.base);
                    return Vec::new();
                };

                let mut full_pattern = std::path::PathBuf::from(base_path);
                full_pattern.push(pattern);
                let pattern_string = full_pattern.to_string_lossy().to_string();

                let results: Vec<std::path::PathBuf> = match glob::glob(&pattern_string) {
                    Ok(paths) => paths
                        .filter_map(|entry| entry.ok())
                        .filter(|path| path.exists())
                        .collect(),
                    Err(err) => {
                        log::debug!("Glob 模式无效，跳过: {} ({})", pattern_string, err);
                        Vec::new()
                    }
                };

                log::debug!(
                    "Glob 展开 '{}' 得到 {} 个路径",
                    pattern_string,
                    results.len()
                );
                results
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_all_categories_covered() {
        const JUNK_CATEGORY_VARIANT_COUNT: usize = 18;
        assert_eq!(JunkCategory::all().len(), JUNK_CATEGORY_VARIANT_COUNT);
    }

    #[test]
    fn test_recycle_bin_multi_drive() {
        assert!(get_all_drive_letters().contains(&'C'));
    }

    #[test]
    fn test_glob_path_resolve_all() {
        let fixed_path = ScanPath::fixed_path("C:\\");
        assert_eq!(
            fixed_path.resolve_all().len(),
            fixed_path.resolve().map_or(0, |_| 1)
        );

        let env_path = ScanPath::env_path("LOCALAPPDATA", None);
        assert_eq!(
            env_path.resolve_all().len(),
            env_path.resolve().map_or(0, |_| 1)
        );
    }

    #[test]
    fn test_legacy_internet_cache_belongs_to_browser_cache() {
        // INetCache 是 Temporary Internet Files 的实际目标，放入浏览器缓存才能使用全量缓存规则。
        let browser_paths = JunkCategory::BrowserCache.get_scan_paths();
        assert!(browser_paths.iter().any(|path| {
            matches!(&path.path_type, PathType::EnvBased)
                && path.base == "LOCALAPPDATA"
                && path.sub_path.as_deref() == Some("Microsoft\\Windows\\INetCache")
        }));
        assert!(!JunkCategory::SystemCache
            .get_scan_paths()
            .iter()
            .any(|path| { path.sub_path.as_deref() == Some("Microsoft\\Windows\\INetCache") }));
        // 明确白名单根目录内可以匹配全部缓存文件，避免只识别 .pf 导致普通缓存漏扫。
        assert_eq!(JunkCategory::SystemCache.get_file_patterns(), vec!["*"]);
    }

    #[test]
    fn test_windows_paths_use_dynamic_environment_roots() {
        // 这些路径不能固定为 C 盘，否则 Windows 安装在其他分区时会静默漏扫。
        let dynamic_paths = [
            (JunkCategory::WindowsTemp, "Temp"),
            (JunkCategory::SystemCache, "Prefetch"),
            (
                JunkCategory::WindowsUpdate,
                "SoftwareDistribution\\Download",
            ),
            (JunkCategory::LogFiles, "Logs"),
            (JunkCategory::MemoryDump, "Minidump"),
            (
                JunkCategory::FontCache,
                "ServiceProfiles\\LocalService\\AppData\\Local\\FontCache",
            ),
            (JunkCategory::WindowsTemp, "SystemTemp"),
        ];

        for (category, sub_path) in dynamic_paths {
            assert!(JunkCategory::get_scan_paths(&category).iter().any(|path| {
                matches!(&path.path_type, PathType::EnvBased)
                    && path.base == "SYSTEMROOT"
                    && path.sub_path.as_deref() == Some(sub_path)
            }));
        }
        // 系统盘根目录项：旧版安装残留 + 功能升级残留 + 更新暂存，都必须走盘符无关路径。
        for (category, sub_path) in [
            (JunkCategory::OldWindowsInstallation, "$GetCurrent"),
            (JunkCategory::WindowsUpdate, "$WinREAgent"),
        ] {
            assert!(JunkCategory::get_scan_paths(&category).iter().any(|path| {
                matches!(&path.path_type, PathType::SystemDriveBased)
                    && path.sub_path.as_deref() == Some(sub_path)
            }));
        }
        assert!(JunkCategory::OldWindowsInstallation
            .get_scan_paths()
            .iter()
            .all(|path| matches!(&path.path_type, PathType::SystemDriveBased)));
        // CBS 历史日志包是唯一允许清理的 CBS 文件类型。
        assert!(JunkCategory::LogFiles
            .get_file_patterns()
            .contains(&"CbsPersist_*.cab"));
        // Windows\Installer 属黑名单，不再扫描补丁缓存。
        assert!(!JunkCategory::InstallerTemp
            .get_scan_paths()
            .iter()
            .any(|path| path
                .sub_path
                .as_deref()
                .map_or(false, |sub| sub.contains("$PatchCache$"))));
    }
}
