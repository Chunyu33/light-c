// ============================================================================
// 回收站扫描器
// 只返回当前用户能够在 Windows 回收站界面看到的有效条目
// ============================================================================

use super::{CategoryScanResult, FileInfo, JunkCategory};
use log::{debug, warn};
use rayon::prelude::*;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::sync::OnceLock;

/// 扫描当前登录用户的回收站。
///
/// 回收站目录同时包含多个 SID、孤儿文件和 Shell 元数据，不能复用普通目录扫描，
/// 否则会把用户手动打开回收站时不可见的内容错误地展示出来。
pub fn scan_current_user(category: &JunkCategory, result: &mut CategoryScanResult) {
    #[cfg(windows)]
    {
        let Some(user_sid) = current_user_sid() else {
            warn!("无法获取当前用户 SID，跳过回收站扫描");
            return;
        };

        let mut entries = Vec::new();
        for drive_letter in get_drive_letters() {
            let sid_path = PathBuf::from(format!("{}:\\$Recycle.Bin\\{}", drive_letter, user_sid));
            collect_drive_entries(&sid_path, category, &mut entries);
        }

        entries.sort_by(|left, right| left.path.cmp(&right.path));
        for entry in entries {
            result.add_file(entry);
        }
    }

    #[cfg(not(windows))]
    {
        let _ = (category, result);
    }
}

/// 当前用户回收站条目的实际文件路径。
///
/// 回收站条目由 `$R<id>` 数据与 `$I<id>` 元数据成对组成，删除指定条目必须
/// 同时处理这两个文件，否则会留下 Explorer 无法展示的孤儿元数据。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RecycleItemPaths {
    /// `$R<id>` 数据路径
    pub data_path: PathBuf,
    /// `$I<id>` 元数据路径
    pub metadata_path: PathBuf,
    /// 所属驱动器根路径（如 `D:\`）
    pub drive_root: String,
}

/// 校验路径是否属于当前用户可操作的回收站数据文件。
pub fn is_current_user_entry_path(path: &str) -> bool {
    resolve_current_user_item(path).is_some()
}

/// 解析当前用户回收站条目路径，返回 `$R` 与配对的 `$I` 路径。
///
/// 只接受 `X:\$Recycle.Bin\<当前用户SID>\$R<id>` 这一层的顶层条目：
/// 拒绝更深层路径、相对路径和其他用户的回收站，解析失败直接返回 None，
/// 调用方必须拒绝删除而不是猜测。
pub(crate) fn resolve_current_user_item(path: &str) -> Option<RecycleItemPaths> {
    #[cfg(windows)]
    {
        let user_sid = current_user_sid()?;
        resolve_item_with_sid(path, &user_sid)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        None
    }
}

/// 纯路径解析核心：传入 SID 便于单测，不依赖注册表或真实磁盘结构。
fn resolve_item_with_sid(path: &str, user_sid: &str) -> Option<RecycleItemPaths> {
    let normalized_slashed = path.trim().replace('/', "\\");
    let bytes = normalized_slashed.as_bytes();
    if bytes.len() < 4 || bytes[1] != b':' || !bytes[0].is_ascii_alphabetic() {
        return None;
    }
    let drive_letter = (bytes[0] as char).to_ascii_uppercase();
    let lower = normalized_slashed.to_ascii_lowercase();
    let prefix = format!(
        "{}:\\$recycle.bin\\{}\\",
        (bytes[0] as char).to_ascii_lowercase(),
        user_sid.to_ascii_lowercase()
    );
    // 只放行当前用户 SID 目录下的顶层条目，且必须以 $R 开头、不能再带子路径
    let rest = lower.strip_prefix(&prefix)?;
    if !rest.starts_with("$r") || rest.len() <= 2 || rest.contains('\\') {
        return None;
    }

    let data_path = PathBuf::from(&normalized_slashed);
    let file_name = data_path.file_name()?.to_str()?;
    if !(file_name.starts_with("$R") || file_name.starts_with("$r")) || file_name.len() <= 2 {
        return None;
    }
    // 后缀原样保留（$R 与 $I 的主体部分大小写一致，NTFS 本身大小写不敏感）
    let metadata_path = data_path
        .parent()?
        .join(format!("$I{}", &file_name[2..]));
    Some(RecycleItemPaths {
        data_path,
        metadata_path,
        drive_root: format!("{}:\\", drive_letter),
    })
}

#[cfg(windows)]
fn get_drive_letters() -> Vec<char> {
    // 只枚举当前存在的盘符，避免对未挂载卷做无谓的回收站目录枚举。
    ('A'..='Z')
        .filter(|letter| {
            let root = format!("{}:\\", letter);
            Path::new(&root).is_dir()
        })
        .collect()
}

#[cfg(windows)]
fn collect_drive_entries(sid_path: &Path, category: &JunkCategory, entries: &mut Vec<FileInfo>) {
    let directory_entries = match fs::read_dir(sid_path) {
        Ok(entries) => entries,
        Err(error) => {
            debug!("无法读取回收站目录 {:?}: {}", sid_path, error);
            return;
        }
    };

    // 一次 read_dir 同时收下 $I 与 $R：原实现对每个条目还要 exists() + is_dir()
    // 两次 stat，冷读时四个分区几千个条目就是上万次元数据访问——实测首次扫描
    // 回收站要 7.3 秒，热起来只要 2 秒，慢的全在这里。
    // DirEntry::file_type() 在 Windows 上直接取自目录枚举结果，不额外发系统调用。
    let mut metadata_files: Vec<(PathBuf, String)> = Vec::new();
    // 后缀统一转小写比较：NTFS 大小写不敏感，$I/$R 的主体部分可能不是同一大小写
    let mut data_dirs: HashMap<String, bool> = HashMap::new();

    for directory_entry in directory_entries.filter_map(Result::ok) {
        let Ok(file_name) = directory_entry.file_name().into_string() else {
            continue;
        };
        if let Some(suffix) = file_name.strip_prefix("$I") {
            // Windows 回收站条目由 $I 元数据和同后缀的 $R 数据组成
            if !suffix.is_empty() {
                metadata_files.push((directory_entry.path(), suffix.to_owned()));
            }
        } else if let Some(suffix) = file_name.strip_prefix("$R") {
            if !suffix.is_empty() {
                let is_dir = directory_entry
                    .file_type()
                    .map(|kind| kind.is_dir())
                    .unwrap_or(false);
                data_dirs.insert(suffix.to_ascii_lowercase(), is_dir);
            }
        }
    }

    // 每个 $I 都要单独打开读一次，彼此完全独立，必须并行。
    // 冷盘上串行读几万个小文件就是几万次随机 I/O：
    // 实测 E 盘回收站 33052 个条目时，首次扫描 16.3 秒、热了只要 1.3 秒。
    let found: Vec<FileInfo> = metadata_files
        .into_par_iter()
        .filter_map(|(metadata_path, suffix)| {
            // 缺失 $R 数据的 $I 文件是孤儿元数据，Explorer 不会将其展示为回收站条目。
            let &is_dir = data_dirs.get(&suffix.to_ascii_lowercase())?;

            let (logical_size, original_path, deleted_at) = parse_metadata(&metadata_path)?;

            let visible_name = Path::new(&original_path)
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .filter(|name| !name.is_empty())
                .unwrap_or_else(|| original_path.clone());

            Some(
                FileInfo::new(
                    sid_path
                        .join(format!("$R{}", suffix))
                        .to_string_lossy()
                        .into_owned(),
                    visible_name,
                    logical_size,
                    deleted_at,
                    is_dir,
                    category.clone(),
                )
                .with_original_path(original_path),
            )
        })
        .collect();

    entries.extend(found);
}

#[cfg(windows)]
fn parse_metadata(metadata_path: &Path) -> Option<(u64, String, i64)> {
    let bytes = fs::read(metadata_path).ok()?;
    parse_metadata_bytes(&bytes)
}

#[cfg(windows)]
fn parse_metadata_bytes(bytes: &[u8]) -> Option<(u64, String, i64)> {
    if bytes.len() < 28 {
        return None;
    }

    // Windows Vista 及以后版本的 $I 文件：版本、原始大小、删除时间、路径长度、UTF-16 路径。
    let version = u64::from_le_bytes(bytes[0..8].try_into().ok()?);
    if version != 2 {
        return None;
    }

    let logical_size = u64::from_le_bytes(bytes[8..16].try_into().ok()?);
    let filetime = u64::from_le_bytes(bytes[16..24].try_into().ok()?);
    let path_length = u32::from_le_bytes(bytes[24..28].try_into().ok()?) as usize;
    let path_end = 28usize.checked_add(path_length.checked_mul(2)?)?;
    if path_length == 0 || path_end > bytes.len() {
        return None;
    }

    // 偏移 24 是路径长度字段，真正的 UTF-16 路径从偏移 28 开始，否则首字符会变成控制字符。
    let path_bytes = &bytes[28..path_end];
    let utf16_path: Vec<u16> = path_bytes
        .chunks_exact(2)
        .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
        .take_while(|character| *character != 0)
        .collect();
    if utf16_path.is_empty() {
        return None;
    }

    let original_path = String::from_utf16_lossy(&utf16_path);
    if original_path.trim().is_empty() {
        return None;
    }

    // FILETIME 从 1601 年开始，转换为项目现有结构使用的 Unix 时间戳。
    const WINDOWS_TO_UNIX_SECONDS: u64 = 11_644_473_600;
    let deleted_at = filetime
        .checked_div(10_000_000)
        .and_then(|seconds| seconds.checked_sub(WINDOWS_TO_UNIX_SECONDS))
        .map(|seconds| seconds as i64)
        .unwrap_or(0);

    Some((logical_size, original_path, deleted_at))
}

#[cfg(all(test, windows))]
mod tests {
    use super::{parse_metadata_bytes, resolve_item_with_sid};

    const SID: &str = "S-1-5-21-1000-2000-3000-1001";

    #[test]
    fn resolves_item_paths_for_current_user_sid() {
        let path = format!(r"D:\$Recycle.Bin\{}\$RABC123.txt", SID);
        let resolved = resolve_item_with_sid(&path, SID).expect("应解析出 $R/$I 配对路径");
        assert_eq!(resolved.data_path, std::path::PathBuf::from(&path));
        assert_eq!(
            resolved.metadata_path,
            std::path::PathBuf::from(format!(r"D:\$Recycle.Bin\{}\$IABC123.txt", SID))
        );
        assert_eq!(resolved.drive_root, r"D:\");
    }

    #[test]
    fn rejects_other_users_and_nested_recycle_paths() {
        // 其他用户的 SID 目录不属于当前用户，不能放行
        assert!(resolve_item_with_sid(
            r"D:\$Recycle.Bin\S-1-5-21-9-9-9-9\$RABC.txt",
            SID
        )
        .is_none());
        // 不允许条目里再往里钻子路径，否则校验会被前缀绕过
        assert!(resolve_item_with_sid(
            &format!(r"D:\$Recycle.Bin\{}\$RABC\child.txt", SID),
            SID
        )
        .is_none());
        // 非 $R 前缀、缺少主体、缺盘符一律拒绝
        assert!(resolve_item_with_sid(
            &format!(r"D:\$Recycle.Bin\{}\$IABC.txt", SID),
            SID
        )
        .is_none());
        assert!(resolve_item_with_sid(
            &format!(r"D:\$Recycle.Bin\{}\$R", SID),
            SID
        )
        .is_none());
        assert!(resolve_item_with_sid(r"relative\path\$RABC", SID).is_none());
    }


    #[test]
    fn parses_v2_metadata_path_without_length_prefix() {
        let original_path = r"D:\C_Map\download\Viap发布封面.png";
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&2u64.to_le_bytes());
        bytes.extend_from_slice(&1_648_597u64.to_le_bytes());
        bytes.extend_from_slice(&132_000_000_000_000_000u64.to_le_bytes());
        bytes.extend_from_slice(&(original_path.encode_utf16().count() as u32).to_le_bytes());
        for character in original_path.encode_utf16() {
            bytes.extend_from_slice(&character.to_le_bytes());
        }

        let (_, parsed_path, _) = parse_metadata_bytes(&bytes).expect("应解析有效的 $I 元数据");
        assert_eq!(parsed_path, original_path);
    }
}

#[cfg(windows)]
fn current_user_sid() -> Option<String> {
    static CURRENT_USER_SID: OnceLock<Option<String>> = OnceLock::new();
    CURRENT_USER_SID
        .get_or_init(current_user_sid_uncached)
        .clone()
}

#[cfg(windows)]
fn current_user_sid_uncached() -> Option<String> {
    use std::ptr::null_mut;
    use winapi::shared::minwindef::{DWORD, HLOCAL, LPVOID};
    use winapi::shared::ntdef::HANDLE;
    use winapi::shared::sddl::ConvertSidToStringSidW;
    use winapi::um::handleapi::CloseHandle;
    use winapi::um::processthreadsapi::{GetCurrentProcess, OpenProcessToken};
    use winapi::um::securitybaseapi::GetTokenInformation;
    use winapi::um::winbase::LocalFree;
    use winapi::um::winnt::{TokenUser, TOKEN_QUERY, TOKEN_USER};

    unsafe {
        let mut token_handle: HANDLE = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token_handle) == 0 {
            return None;
        }

        let mut required_size: DWORD = 0;
        GetTokenInformation(token_handle, TokenUser, null_mut(), 0, &mut required_size);
        if required_size == 0 {
            CloseHandle(token_handle);
            return None;
        }

        // 使用 u64 缓冲区保证 TOKEN_USER 在 Windows 目标上的对齐要求。
        let mut buffer = vec![0u64; (required_size as usize + 7) / 8];
        let success = GetTokenInformation(
            token_handle,
            TokenUser,
            buffer.as_mut_ptr() as LPVOID,
            required_size,
            &mut required_size,
        );
        if success == 0 {
            CloseHandle(token_handle);
            return None;
        }

        let token_user = buffer.as_ptr() as *const TOKEN_USER;
        let mut sid_string: *mut u16 = null_mut();
        let converted = ConvertSidToStringSidW((*token_user).User.Sid, &mut sid_string);
        CloseHandle(token_handle);
        if converted == 0 || sid_string.is_null() {
            return None;
        }

        let sid_length = (0..)
            .take_while(|offset| *sid_string.add(*offset) != 0)
            .count();
        let sid = String::from_utf16_lossy(std::slice::from_raw_parts(sid_string, sid_length));
        LocalFree(sid_string as HLOCAL);
        Some(sid)
    }
}
