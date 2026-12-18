// ============================================================================
// AI 只读文件工具：列目录 + 读文件
//
// 两条铁律：
//   1. **只读**：这里没有任何写、删、执行、递归遍历的能力；
//   2. **不把二进制原样交给模型**：按类型分流 —— 文本解码后分段返回，
//      图片/Office/PDF/其他二进制只返回元信息，由前端明确告诉模型"不支持提取"。
//
// 命令层在调用前还会检查 `allow_file_read` 开关（默认关闭）；这里只做路径与内容边界，
// 不依赖前端是否已经拦过 —— 前端拦的是"别声明工具"，不是安全边界。
// ============================================================================

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

/// 列目录默认与最大返回条数
pub const DIR_DEFAULT_LIMIT: u32 = 100;
pub const DIR_MAX_LIMIT: u32 = 200;
/// 排序/截断前最多收集多少条目录项，防止超大目录把内存吃满
const DIR_COLLECT_CAP: usize = 2000;

/// 读文件默认与最大行数
pub const FILE_DEFAULT_MAX_LINES: u32 = 120;
pub const FILE_MAX_LINES_LIMIT: u32 = 300;
/// 单行最多返回多少字符（超长行截断并标记）
pub const FILE_MAX_LINE_CHARS: usize = 500;
/// 可读取的文本文件体积上限
pub const FILE_MAX_BYTES: u64 = 2 * 1024 * 1024;

/// 工具错误：`code` 供前端映射四语言文案，`detail` 给排查用（多为系统错误原文）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileToolError {
    pub code: String,
    pub detail: String,
}

impl FileToolError {
    fn new(code: &str, detail: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            detail: detail.into(),
        }
    }
}

/// 目录项类型：symlink 只标记、不跟随（避免读到意料之外的位置）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryEntry {
    pub name: String,
    /// dir / file / symlink / other
    pub kind: String,
    pub size: Option<u64>,
    pub modified: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryListing {
    pub path: String,
    pub entries: Vec<DirectoryEntry>,
    pub truncated: bool,
    pub limit: u32,
}

/// 返回给模型的一行文本（带行号，方便按行翻页）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileLine {
    pub number: u32,
    pub text: String,
    pub line_truncated: bool,
}

/// 读文件结果。`content` 只在 kind == "text" 时有值；
/// 其余类型由前端根据 kind 与元信息生成"不支持提取"的说明。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadFileResult {
    pub path: String,
    pub kind: String,
    pub size: u64,
    pub modified: Option<i64>,
    pub content: Option<String>,
    pub lines: Vec<FileLine>,
    pub start_line: u32,
    pub end_line: u32,
    pub total_lines: u32,
    pub truncated: bool,
}

fn modified_ms(metadata: &fs::Metadata) -> Option<i64> {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64)
}

/// 去掉 Windows canonicalize 加的 `\\?\` 前缀，界面和模型看到的才是正常路径。
fn display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{}", rest);
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        return rest.to_string();
    }
    raw.to_string()
}

/// 规范化已存在路径；把系统错误映射成可分类的错误码。
fn resolve_existing(path: &str) -> Result<PathBuf, FileToolError> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(FileToolError::new("invalidPath", "路径为空"));
    }
    fs::canonicalize(trimmed).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => FileToolError::new("notFound", error.to_string()),
        std::io::ErrorKind::PermissionDenied => {
            FileToolError::new("permissionDenied", error.to_string())
        }
        _ => FileToolError::new("ioError", error.to_string()),
    })
}

fn extension_lower(path: &Path) -> String {
    path.extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default()
}

const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "bmp", "gif"];
const DOCUMENT_EXTENSIONS: &[&str] = &[
    "doc", "docx", "xls", "xlsx", "ppt", "pptx", "pdf", "odt", "ods", "odp", "wps", "et", "dps",
];
const BINARY_EXTENSIONS: &[&str] = &[
    "exe", "dll", "sys", "drv", "msi", "cab", "bin", "iso", "img", "zip", "rar", "7z", "gz", "tgz",
    "bz2", "xz", "tar", "mp3", "mp4", "mkv", "avi", "mov", "wav", "flac", "ico", "cur", "ttf",
    "otf", "woff", "woff2", "db", "sqlite", "sqlite3", "mdb", "lnk", "class", "jar", "wasm",
];

/// 敏感文件拒绝名单：密钥、浏览器凭据库、Windows 账户数据库。
///
/// 这不是"能不能读"的技术限制，而是**产品边界**：AI 读文件的用途是帮用户分析
/// 磁盘/配置/日志，不应该成为把凭据发给第三方模型的通道。
const SENSITIVE_FILE_NAMES: &[&str] = &[
    "sam",
    "security",
    "system",
    "ntds.dit",
    "login data",
    "login data for account",
    "cookies",
    "web data",
    "local state",
    "key4.db",
    "logins.json",
    "id_rsa",
    "id_ed25519",
    "credentials",
    "credentials.json",
    "application_default_credentials.json",
    ".npmrc",
    ".pypirc",
    ".netrc",
    "_netrc",
    ".git-credentials",
    ".htpasswd",
];
const SENSITIVE_EXTENSIONS: &[&str] = &[
    "key", "pem", "pfx", "p12", "jks", "keystore", "kdbx", "p8", "ppk",
];
/// 常见凭据/密钥目录：即使文件名不在黑名单里，也不允许读取。
const SENSITIVE_DIRECTORY_MARKERS: &[&str] = &[
    "\\.ssh\\",
    "\\.aws\\",
    "\\.gnupg\\",
    "\\.kube\\",
    "\\.azure\\",
    "\\.docker\\",
    "\\.config\\gh\\",
    "\\google\\chrome\\user data\\",
    "\\microsoft\\edge\\user data\\",
    "\\bravesoftware\\brave-browser\\user data\\",
    "\\mozilla\\firefox\\profiles\\",
];

fn is_sensitive_path(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if SENSITIVE_FILE_NAMES.contains(&name.as_str())
        || name.starts_with(".env")
        || (name.starts_with("id_") && !name.ends_with(".pub"))
        || (name.starts_with("service-account") && name.ends_with(".json"))
    {
        return true;
    }
    if SENSITIVE_EXTENSIONS.contains(&extension_lower(path).as_str()) {
        return true;
    }
    // 系统账户数据库所在的目录：连同同目录其它 hive 一起拒绝
    let lower = display_path(path).replace('/', "\\").to_ascii_lowercase();
    if SENSITIVE_DIRECTORY_MARKERS.iter().any(|marker| lower.contains(marker)) {
        return true;
    }
    lower.contains(r"\windows\system32\config\") || lower.contains(r"\windows\ntds\")
}

/// 校验路径是否位于用户明确授权的根目录内。
///
/// 必须在 `canonicalize` 之后比较，这样 `..`、符号链接和目录联接指向外部时
/// 也会被挡住；Windows 路径大小写不敏感，先统一小写并按目录边界判断，
/// 避免 `C:\foo` 误把 `C:\foobar` 当成子目录。
pub fn authorize_file_path(path: &str, allowed_roots: &[String]) -> Result<PathBuf, FileToolError> {
    let resolved = resolve_existing(path)?;
    let resolved_key = display_path(&resolved).replace('/', "\\").to_ascii_lowercase();
    let allowed = allowed_roots.iter().any(|root| {
        let trimmed = root.trim();
        if trimmed.is_empty() {
            return false;
        }
        let Ok(canonical_root) = fs::canonicalize(trimmed) else {
            return false;
        };
        if !canonical_root.is_dir() {
            return false;
        }
        let root_key = display_path(&canonical_root).replace('/', "\\").to_ascii_lowercase();
        let prefix = root_key.trim_end_matches('\\');
        if prefix.is_empty() {
            return false;
        }
        resolved_key == prefix || resolved_key.starts_with(&format!("{}\\", prefix))
    });
    if allowed {
        // 把已授权的规范化真实路径交给后续 I/O，避免再用原始路径二次 canonicalize。
        Ok(resolved)
    } else {
        Err(FileToolError::new(
            "notAllowed",
            "路径不在用户授权的读取目录内，请在 设置 · AI 助手 中添加允许读取的目录",
        ))
    }
}

fn file_kind_by_extension(path: &Path) -> Option<&'static str> {
    let extension = extension_lower(path);
    if IMAGE_EXTENSIONS.contains(&extension.as_str()) {
        return Some("image");
    }
    if DOCUMENT_EXTENSIONS.contains(&extension.as_str()) {
        return Some("document");
    }
    if BINARY_EXTENSIONS.contains(&extension.as_str()) {
        return Some("binary");
    }
    None
}

/// 将字节解码成文本：UTF-8（含 BOM）→ UTF-16（BOM）→ Windows ANSI(936/GBK，系统原生 API)。
/// 解码不了返回 None，由调用方按"binary"处理。
pub(super) fn decode_text(bytes: &[u8]) -> Option<String> {
    // UTF-16 BOM 必须在 UTF-8 判断之前处理（LE 的 FF FE 字节序列本身不是合法 UTF-8）
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return decode_utf16(&bytes[2..], true);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return decode_utf16(&bytes[2..], false);
    }
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    if let Ok(text) = std::str::from_utf8(body) {
        return Some(text.to_string());
    }
    // 到这一步已经确认不是 UTF-8：按中文 Windows 默认代码页(GBK)兜底
    decode_gbk(bytes)
}

fn decode_utf16(bytes: &[u8], little_endian: bool) -> Option<String> {
    if bytes.len() % 2 != 0 {
        return None;
    }
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|pair| {
            if little_endian {
                u16::from_le_bytes([pair[0], pair[1]])
            } else {
                u16::from_be_bytes([pair[0], pair[1]])
            }
        })
        .collect();
    Some(String::from_utf16_lossy(&units))
}

/// GBK(CP936) → UTF-16 → String。调用系统原生转换，不引第三方编码库。
fn decode_gbk(bytes: &[u8]) -> Option<String> {
    use winapi::um::stringapiset::MultiByteToWideChar;

    const CP_GBK: u32 = 936;
    if bytes.is_empty() {
        return Some(String::new());
    }
    // 先探测目标长度
    let needed = unsafe {
        MultiByteToWideChar(
            CP_GBK,
            0,
            bytes.as_ptr() as *const i8,
            bytes.len() as i32,
            std::ptr::null_mut(),
            0,
        )
    };
    if needed <= 0 {
        return None;
    }
    let mut wide = vec![0u16; needed as usize];
    let written = unsafe {
        MultiByteToWideChar(
            CP_GBK,
            0,
            bytes.as_ptr() as *const i8,
            bytes.len() as i32,
            wide.as_mut_ptr(),
            needed,
        )
    };
    if written <= 0 {
        return None;
    }
    wide.truncate(written as usize);
    Some(String::from_utf16_lossy(&wide))
}

/// 文件内容里的 NUL 字节：几乎可以断定不是文本（UTF-16 已在前面单独处理）。
fn looks_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(8192).any(|byte| *byte == 0)
}

/// 单层列目录。只列名字与元信息，不读任何文件内容。
pub fn list_directory_resolved(
    resolved: &Path,
    limit: Option<u32>,
) -> Result<DirectoryListing, FileToolError> {
    let metadata = fs::metadata(resolved)
        .map_err(|error| FileToolError::new("ioError", error.to_string()))?;
    if !metadata.is_dir() {
        return Err(FileToolError::new("notDirectory", "目标不是目录"));
    }
    let limit = limit
        .unwrap_or(DIR_DEFAULT_LIMIT)
        .clamp(1, DIR_MAX_LIMIT);

    let read_dir = fs::read_dir(resolved)
        .map_err(|error| match error.kind() {
            std::io::ErrorKind::PermissionDenied => {
                FileToolError::new("permissionDenied", error.to_string())
            }
            _ => FileToolError::new("ioError", error.to_string()),
        })?;

    let mut entries: Vec<DirectoryEntry> = Vec::new();
    let mut truncated = false;
    for item in read_dir {
        let Ok(entry) = item else {
            // 个别目录项没权限/已被删：跳过，不让整次列举失败
            continue;
        };
        if entries.len() >= DIR_COLLECT_CAP {
            truncated = true;
            break;
        }
        let Ok(link_metadata) = fs::symlink_metadata(entry.path()) else {
            // 不跟随符号链接：只给出链接自身的元信息，避免指到意外位置
            continue;
        };
        let file_type = link_metadata.file_type();
        let kind = if file_type.is_symlink() {
            "symlink"
        } else if file_type.is_dir() {
            "dir"
        } else if file_type.is_file() {
            "file"
        } else {
            "other"
        };
        entries.push(DirectoryEntry {
            name: entry.file_name().to_string_lossy().to_string(),
            kind: kind.to_string(),
            size: if file_type.is_file() {
                Some(link_metadata.len())
            } else {
                None
            },
            modified: modified_ms(&link_metadata),
        });
    }

    // 目录在前、文件在后，各自按名称（小写）排序；同名按原名兜底保证顺序稳定
    entries.sort_by(|left, right| {
        let left_is_dir = left.kind == "dir";
        let right_is_dir = right.kind == "dir";
        right_is_dir
            .cmp(&left_is_dir)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
            .then_with(|| left.name.cmp(&right.name))
    });
    if entries.len() > limit as usize {
        entries.truncate(limit as usize);
        truncated = true;
    }

    Ok(DirectoryListing {
        path: display_path(resolved),
        entries,
        truncated,
        limit,
    })
}

/// 公开入口：路径规范化后转交已解析路径版本，命令层直接调用后者以防二次解析。
pub fn list_directory(path: &str, limit: Option<u32>) -> Result<DirectoryListing, FileToolError> {
    let resolved = resolve_existing(path)?;
    list_directory_resolved(&resolved, limit)
}

/// 截断超长单行（按字符数，避免把 UTF-8 汉字切一半）。
fn truncate_line(line: &str) -> (String, bool) {
    let mut chars = line.chars();
    let collected: String = chars.by_ref().take(FILE_MAX_LINE_CHARS).collect();
    let truncated = chars.next().is_some();
    (collected, truncated)
}

/// 只读打开一个文件，按行分页返回内容或元信息。
pub fn read_file_resolved(
    resolved: &Path,
    start_line: Option<u32>,
    max_lines: Option<u32>,
) -> Result<ReadFileResult, FileToolError> {
    if is_sensitive_path(resolved) {
        return Err(FileToolError::new(
            "sensitive",
            "该文件属于凭据或系统敏感文件，不能读取",
        ));
    }
    let metadata =
        fs::metadata(resolved).map_err(|error| FileToolError::new("ioError", error.to_string()))?;
    if metadata.is_dir() {
        return Err(FileToolError::new("isDirectory", "目标是目录，请先用 list_directory"));
    }
    if !metadata.is_file() {
        return Err(FileToolError::new("unsupported", "不是普通文件"));
    }
    let size = metadata.len();
    let modified = modified_ms(&metadata);
    let start_line = start_line.unwrap_or(1).max(1);
    let max_lines = max_lines
        .unwrap_or(FILE_DEFAULT_MAX_LINES)
        .clamp(1, FILE_MAX_LINES_LIMIT);

    // 已知图片/文档/二进制：只返回元信息，绝不把原始字节交给模型
    if let Some(kind) = file_kind_by_extension(resolved) {
        return Ok(ReadFileResult {
            path: display_path(resolved),
            kind: kind.to_string(),
            size,
            modified,
            content: None,
            lines: Vec::new(),
            start_line,
            end_line: 0,
            total_lines: 0,
            truncated: false,
        });
    }

    if size > FILE_MAX_BYTES {
        return Err(FileToolError::new(
            "tooLarge",
            format!("文件大小 {} 字节，超过上限 {} 字节", size, FILE_MAX_BYTES),
        ));
    }
    let bytes = fs::read(resolved).map_err(|error| match error.kind() {
        std::io::ErrorKind::PermissionDenied => {
            FileToolError::new("permissionDenied", error.to_string())
        }
        _ => FileToolError::new("ioError", error.to_string()),
    })?;

    // 未知扩展名：先排除二进制再尝试解码；UTF-16 BOM 的文本里天然有空字节，不能按 NUL 判死
    let has_utf16_bom = bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]);
    let decoded = if !has_utf16_bom && looks_binary(&bytes) {
        None
    } else {
        decode_text(&bytes)
    };
    let Some(text) = decoded else {
        return Ok(ReadFileResult {
            path: display_path(resolved),
            kind: "binary".to_string(),
            size,
            modified,
            content: None,
            lines: Vec::new(),
            start_line,
            end_line: 0,
            total_lines: 0,
            truncated: false,
        });
    };

    let all_lines: Vec<&str> = text.lines().collect();
    let total_lines = all_lines.len() as u32;
    // start_line 超过总行数时返回空页，由前端按"已到末尾"提示，不当成错误
    let mut lines: Vec<FileLine> = Vec::new();
    let mut end_line = 0u32;
    if total_lines > 0 && start_line <= total_lines {
        let skip = (start_line - 1) as usize;
        let end_exclusive = (skip + max_lines as usize).min(all_lines.len());
        for (offset, line) in all_lines[skip..end_exclusive].iter().enumerate() {
            let (line_text, line_truncated) = truncate_line(line);
            let number = start_line + offset as u32;
            end_line = number;
            lines.push(FileLine {
                number,
                text: line_text,
                line_truncated,
            });
        }
    }
    let truncated = end_line > 0 && end_line < total_lines;
    let content = Some(
        lines
            .iter()
            .map(|line| format!("{}{}", line.text, if line.line_truncated { "…" } else { "" }))
            .collect::<Vec<_>>()
            .join("\n"),
    );

    Ok(ReadFileResult {
        path: display_path(resolved),
        kind: "text".to_string(),
        size,
        modified,
        content,
        lines,
        start_line,
        end_line,
        total_lines,
        truncated,
    })
}

/// 公开入口：路径规范化后转交已解析路径版本。
pub fn read_file(
    path: &str,
    start_line: Option<u32>,
    max_lines: Option<u32>,
) -> Result<ReadFileResult, FileToolError> {
    let resolved = resolve_existing(path)?;
    read_file_resolved(&resolved, start_line, max_lines)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

    /// 测试用临时目录：进程号 + 自增序号，退出时清理。
    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(label: &str) -> Self {
            let unique = format!(
                "lightc-ai-fs-{}-{}-{}",
                label,
                std::process::id(),
                TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
            );
            let path = std::env::temp_dir().join(unique);
            fs::create_dir_all(&path).expect("创建临时目录");
            Self { path }
        }

        fn write(&self, name: &str, bytes: &[u8]) -> PathBuf {
            let path = self.path.join(name);
            let mut file = fs::File::create(&path).expect("创建测试文件");
            file.write_all(bytes).expect("写测试文件");
            path
        }

        fn path_string(&self) -> String {
            self.path.to_string_lossy().to_string()
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn display_path_strips_windows_verbatim_prefix() {
        assert_eq!(display_path(Path::new(r"\\?\C:\logs\app.log")), r"C:\logs\app.log");
        assert_eq!(
            display_path(Path::new(r"\\?\UNC\server\share\a.txt")),
            r"\\server\share\a.txt"
        );
        assert_eq!(display_path(Path::new(r"C:\logs\a.txt")), r"C:\logs\a.txt");
    }

    #[test]
    fn directory_listing_sorts_dirs_first_and_marks_truncated() {
        let dir = TempDir::new("list");
        fs::create_dir(dir.path.join("zeta-dir")).unwrap();
        fs::create_dir(dir.path.join("Alpha-dir")).unwrap();
        dir.write("beta.txt", b"b");
        dir.write("alpha.txt", b"a");

        let listing = list_directory(&dir.path_string(), Some(3)).expect("列目录");
        let names: Vec<&str> = listing.entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, vec!["Alpha-dir", "zeta-dir", "alpha.txt"]);
        assert!(listing.truncated, "有 4 项只返回 3 项应标记截断");

        let listing = list_directory(&dir.path_string(), None).expect("列目录");
        assert!(!listing.truncated);
        assert_eq!(listing.entries.len(), 4);
    }

    #[test]
    fn rejects_missing_path_directory_as_file_and_file_as_directory() {
        let dir = TempDir::new("errors");
        let file = dir.write("a.txt", b"hello");
        assert_eq!(
            read_file(&dir.path_string(), None, None).unwrap_err().code,
            "isDirectory"
        );
        assert_eq!(
            list_directory(&file.to_string_lossy(), None).unwrap_err().code,
            "notDirectory"
        );
        assert_eq!(
            read_file("", None, None).unwrap_err().code,
            "invalidPath"
        );
    }

    #[test]
    fn text_file_pages_by_line_and_truncates_long_lines() {
        let dir = TempDir::new("text");
        let long = "字".repeat(FILE_MAX_LINE_CHARS + 5);
        let content = format!("第一行\n第二行\n第三行\n{}\n第五行", long);
        let path = dir.write("app.log", content.as_bytes());

        let page = read_file(&path.to_string_lossy(), Some(2), Some(2)).expect("读文本");
        assert_eq!(page.kind, "text");
        assert_eq!(page.total_lines, 5);
        assert_eq!(page.start_line, 2);
        assert_eq!(page.end_line, 3);
        assert!(page.truncated, "还有后续行应标记 truncated");
        assert_eq!(page.lines.len(), 2);
        assert_eq!(page.lines[0].text, "第二行");

        let long_page = read_file(&path.to_string_lossy(), Some(4), Some(1)).expect("读长行");
        assert_eq!(long_page.lines[0].text.chars().count(), FILE_MAX_LINE_CHARS);
        assert!(long_page.lines[0].line_truncated);
        assert_eq!(long_page.end_line, 4);
        assert!(long_page.truncated);

        let tail = read_file(&path.to_string_lossy(), Some(5), Some(5)).expect("读末行");
        assert_eq!(tail.end_line, 5);
        assert!(!tail.truncated);

        // 超出范围：返回空页，不当成错误
        let beyond = read_file(&path.to_string_lossy(), Some(99), Some(5)).expect("越界读");
        assert!(beyond.lines.is_empty());
        assert_eq!(beyond.end_line, 0);
        assert!(!beyond.truncated);
    }

    #[test]
    fn decodes_utf16_bom_and_gbk_text() {
        let dir = TempDir::new("decode");

        // UTF-16 LE BOM："你好\n世界"
        let mut utf16 = vec![0xFF, 0xFE];
        for unit in "你好\n世界".encode_utf16() {
            utf16.extend_from_slice(&unit.to_le_bytes());
        }
        let utf16_path = dir.write("utf16.txt", &utf16);
        let page = read_file(&utf16_path.to_string_lossy(), None, None).expect("UTF-16");
        assert_eq!(page.kind, "text");
        assert_eq!(page.total_lines, 2);
        assert_eq!(page.lines[0].text, "你好");

        // GBK："中文日志" -> D6 D0 CE C4 C8 D5 D6 BE
        let gbk = [0xD6, 0xD0, 0xCE, 0xC4, 0xC8, 0xD5, 0xD6, 0xBE];
        let gbk_path = dir.write("gbk.log", &gbk);
        let page = read_file(&gbk_path.to_string_lossy(), None, None).expect("GBK");
        assert_eq!(page.kind, "text");
        assert_eq!(page.lines[0].text, "中文日志");
    }

    #[test]
    fn binary_and_media_only_return_metadata() {
        let dir = TempDir::new("binary");
        let unknown = dir.write("blob.unknown", &[0x00, 0x01, 0x02, 0x03]);
        let result = read_file(&unknown.to_string_lossy(), None, None).expect("二进制元信息");
        assert_eq!(result.kind, "binary");
        assert!(result.content.is_none(), "二进制不能返回内容");

        let png = dir.write("shot.png", b"\x89PNG\r\n\x1a\nfake");
        let result = read_file(&png.to_string_lossy(), None, None).expect("图片元信息");
        assert_eq!(result.kind, "image");
        assert!(result.content.is_none());

        let docx = dir.write("report.docx", b"PK\x03\x04");
        let result = read_file(&docx.to_string_lossy(), None, None).expect("文档元信息");
        assert_eq!(result.kind, "document");
        assert!(result.content.is_none());
    }

    #[test]
    fn sensitive_credentials_and_oversize_files_are_rejected() {
        let dir = TempDir::new("sensitive");
        let key = dir.write("server.pem", b"-----BEGIN PRIVATE KEY-----");
        assert_eq!(
            read_file(&key.to_string_lossy(), None, None).unwrap_err().code,
            "sensitive"
        );
        let login = dir.write("Login Data", b"sqlite");
        assert_eq!(
            read_file(&login.to_string_lossy(), None, None).unwrap_err().code,
            "sensitive"
        );

        let oversize = vec![b'a'; (FILE_MAX_BYTES + 1) as usize];
        let large = dir.write("large.log", &oversize);
        assert_eq!(
            read_file(&large.to_string_lossy(), None, None).unwrap_err().code,
            "tooLarge"
        );
    }

    #[test]
    fn authorization_requires_path_inside_an_explicit_root() {
        let allowed = TempDir::new("allowed-root");
        let other = TempDir::new("outside-root");
        let inside = allowed.write("logs.txt", b"hello");
        let outside = other.write("secret.log", b"world");
        let roots = vec![allowed.path_string()];
        assert!(authorize_file_path(&inside.to_string_lossy(), &roots).is_ok());
        assert_eq!(
            authorize_file_path(&outside.to_string_lossy(), &roots).unwrap_err().code,
            "notAllowed"
        );
        assert_eq!(
            authorize_file_path(&inside.to_string_lossy(), &[]).unwrap_err().code,
            "notAllowed",
            "空授权目录必须拒绝所有路径"
        );
        // 用 `..` 指向授权根之外：canonicalize 后仍必须被拒绝。
        let escaped = allowed.path.join("..").join(other.path.file_name().unwrap());
        let escaped_file = escaped.join("secret.log");
        assert_eq!(
            authorize_file_path(&escaped_file.to_string_lossy(), &roots).unwrap_err().code,
            "notAllowed"
        );
    }

    #[test]
    fn credential_like_files_and_directories_are_sensitive() {
        for path in [
            r"C:\project\.env",
            r"C:\project\.env.local",
            r"C:\Users\me\.npmrc",
            r"C:\Users\me\.aws\credentials",
            r"C:\Users\me\.ssh\id_ecdsa",
            r"C:\Users\me\.ssh\id_ed25519.pub",
            r"C:\Users\me\AppData\Local\Google\Chrome\User Data\Default\History",
            r"C:\backup\credentials.json",
            r"C:\backup\server.kdbx",
        ] {
            assert!(is_sensitive_path(Path::new(path)), "应当拒绝: {}", path);
        }
        assert!(!is_sensitive_path(Path::new(r"C:\project\src\main.rs")));
    }
}
