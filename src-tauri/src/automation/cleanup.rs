use super::settings::Policy;
use crate::cleaner::safety_constants::is_protected_path_prefix;
use std::{
    fs::{File, OpenOptions},
    io,
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};
use winapi::um::{
    fileapi::{
        GetFileInformationByHandle, SetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        FILE_DISPOSITION_INFO,
    },
    minwinbase::FileDispositionInfo,
    winbase::FILE_FLAG_OPEN_REPARSE_POINT,
    winnt::{
        DELETE, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_READONLY, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_ATTRIBUTE_SYSTEM, FILE_READ_ATTRIBUTES,
    },
};

#[derive(Debug, PartialEq)]
pub(super) struct Candidate {
    pub path: PathBuf,
    pub size: u64,
    modified: SystemTime,
    created: SystemTime,
    identity: (u32, u32, u32),
}

pub(super) fn root() -> Result<PathBuf, String> {
    // 不信任客户端的 TEMP/TMP 环境变量，也不允许通过联接点重定向删除范围。
    let root = dirs::data_local_dir()
        .ok_or("无法获取本地用户目录")?
        .join("Temp");
    check_root(&root)?;
    Ok(root)
}

fn check_root(root: &Path) -> Result<(), String> {
    if is_protected_path_prefix(&root.to_string_lossy()) {
        return Err("临时目录命中系统保护规则".into());
    }
    for ancestor in root.ancestors() {
        let meta = ancestor
            .symlink_metadata()
            .map_err(|e| format!("无法验证临时目录: {e}"))?;
        if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("临时目录包含重解析点或不是普通目录".into());
        }
    }
    Ok(())
}

fn inspect(file: &File, path: &Path) -> io::Result<Option<Candidate>> {
    let meta = file.metadata()?;
    let blocked = FILE_ATTRIBUTE_REPARSE_POINT
        | FILE_ATTRIBUTE_READONLY
        | FILE_ATTRIBUTE_SYSTEM
        | FILE_ATTRIBUTE_HIDDEN;
    let modified = meta.modified()?;
    if !meta.is_file()
        || meta.file_attributes() & blocked != 0
        || modified.elapsed().unwrap_or_default() <= Duration::from_secs(7 * 86400)
    {
        return Ok(None);
    }
    // 使用同一文件句柄获取卷和文件编号，排除硬链接以及预览后被替换的同名文件。
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    if unsafe { GetFileInformationByHandle(file.as_raw_handle().cast(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if info.nNumberOfLinks != 1 {
        return Ok(None);
    }
    Ok(Some(Candidate {
        path: path.into(),
        size: meta.len(),
        modified,
        created: meta.created()?,
        identity: (
            info.dwVolumeSerialNumber,
            info.nFileIndexHigh,
            info.nFileIndexLow,
        ),
    }))
}

fn snapshot(path: &Path) -> io::Result<Option<Candidate>> {
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("tmp"))
        || path.to_str().is_none()
    {
        return Ok(None);
    }
    let file = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    inspect(&file, path)
}

pub(super) fn candidates(root: &Path, policy: &Policy) -> Result<(Vec<Candidate>, usize), String> {
    if !policy.allows(root) {
        return Ok((vec![], 0));
    }
    let mut files = Vec::new();
    let mut skipped = 0;
    // 只枚举快照当时存在的顶层文件，不会在执行时扩展目录或加入新文件。
    for entry in root.read_dir().map_err(|e| e.to_string())? {
        match entry.and_then(|entry| snapshot(&entry.path())) {
            Ok(Some(item)) => files.push(item),
            Ok(None) => {}
            Err(_) => skipped += 1,
        }
    }
    files.sort_by_key(|item| std::cmp::Reverse(item.size));
    Ok((files, skipped))
}

pub(super) fn remove(root: &Path, item: &Candidate) -> io::Result<bool> {
    if item.path.parent() != Some(root)
        || !item
            .path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("tmp"))
    {
        return Ok(false);
    }
    // 只请求当前用户已有的删除权限。独占打开后在同一句柄上复核并删除，不重试、提权或安排重启。
    let file = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES | DELETE)
        .share_mode(0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(&item.path)?;
    if inspect(&file, &item.path)?.as_ref() != Some(item) {
        return Ok(false);
    }
    let mut disposition = FILE_DISPOSITION_INFO { DeleteFile: 1 };
    let ok = unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle().cast(),
            FileDispositionInfo,
            (&mut disposition as *mut FILE_DISPOSITION_INFO).cast(),
            std::mem::size_of_val(&disposition) as u32,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    fn only_deletes_unchanged_old_tmp_in_fixture() {
        let dir = std::env::temp_dir().join(format!(
            "lightc-fixture-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_micros()
        ));
        fs::create_dir(&dir).unwrap();
        let file = dir.join("fixture.tmp");
        let old = SystemTime::now() - Duration::from_secs(8 * 86400);
        let handle = File::create_new(&file).unwrap();
        drop(handle);
        assert!(snapshot(&file).unwrap().is_none());
        File::options()
            .write(true)
            .open(&file)
            .unwrap()
            .set_modified(old)
            .unwrap();
        let original = snapshot(&file).unwrap().unwrap();
        assert!(!remove(dir.parent().unwrap(), &original).unwrap());
        fs::write(&file, b"changed").unwrap();
        assert!(!remove(&dir, &original).unwrap());
        File::options()
            .write(true)
            .open(&file)
            .unwrap()
            .set_modified(old)
            .unwrap();
        let current = snapshot(&file).unwrap().unwrap();
        assert!(remove(&dir, &current).unwrap());
        assert!(!file.exists());
        fs::remove_dir(dir).unwrap();
    }
}
