//! 自动化只返回统计和排名，不把聊天记录、缓存明细或文件内容传给客户端。
use crate::commands;
use crate::scanner::{big_file_exclusions, big_files};
use serde_json::{json, Value};
use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::fs;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use winapi::um::winnt::FILE_ATTRIBUTE_REPARSE_POINT;

const TOP_N: usize = 50;

pub(super) async fn analyze(tool: &str, args: &Value) -> Result<Value, String> {
    match tool {
        "get_disk_info" => {
            let drives = commands::get_local_drives()?
                .into_iter()
                .map(|drive| {
                    json!({
                        "drive_letter": drive.drive_letter, "is_system": drive.is_system,
                        "total_space": drive.total_space, "free_space": drive.free_space,
                        "used_space": drive.used_space, "usage_percent": drive.usage_percent
                    })
                })
                .collect::<Vec<_>>();
            Ok(json!({"drives": drives}))
        }
        "scan_ai_cache" => {
            let scan = commands::scan_ai_tool_caches().await?;
            let categories = scan
                .groups
                .iter()
                .map(|group| {
                    json!({
                        "id": group.tool_id, "name": group.tool_name,
                        "file_count": group.file_count, "total_size": group.total_size
                    })
                })
                .collect::<Vec<_>>();
            Ok(
                json!({"total_files": scan.total_files, "total_size": scan.total_size, "categories": categories}),
            )
        }
        "scan_social_cache" => {
            let scan = commands::scan_social_cache().await?;
            let categories = scan
                .categories
                .iter()
                .map(|category| {
                    json!({
                        "id": category.id, "name": category.name,
                        "file_count": category.file_count, "total_size": category.total_size
                    })
                })
                .collect::<Vec<_>>();
            Ok(
                json!({"total_files": scan.total_files, "total_size": scan.total_size, "categories": categories}),
            )
        }
        "analyze_directory" | "scan_large_files" => {
            let root = local_root(args["path"].as_str().ok_or("缺少目录 path")?)?;
            let minimum = if tool == "scan_large_files" {
                Some(minimum_bytes(args)?)
            } else {
                None
            };
            tokio::task::spawn_blocking(move || rank_entries(&root, minimum))
                .await
                .map_err(|error| format!("目录扫描任务异常: {error}"))?
        }
        _ => Err("未知分析工具".into()),
    }
}

fn minimum_bytes(args: &Value) -> Result<u64, String> {
    match args.get("min_mb") {
        None => Ok(100 * 1024 * 1024),
        Some(minimum) => minimum
            .as_u64()
            .filter(|mb| *mb > 0)
            .and_then(|mb| mb.checked_mul(1024 * 1024))
            .ok_or_else(|| "min_mb 必须是有效的正整数".into()),
    }
}

fn should_skip(metadata: &fs::Metadata) -> bool {
    let flags = metadata.file_attributes();
    flags & FILE_ATTRIBUTE_REPARSE_POINT != 0 || big_files::has_cloud_placeholder_attributes(flags)
}

fn local_root(raw: &str) -> Result<PathBuf, String> {
    // 先校验盘符再访问文件系统，避免 UNC、设备路径或映射网络盘发起远程访问。
    let path = raw.replace('/', "\\");
    if !matches!(path.as_bytes(), [letter, b':', b'\\', ..] if letter.is_ascii_alphabetic())
        || path[3..].contains([':', '\0'])
        || path[3..].split('\\').any(|part| part.ends_with(['.', ' ']))
        || !commands::get_local_drives()?
            .iter()
            .any(|drive| drive.drive_letter.eq_ignore_ascii_case(&path[..2]))
    {
        return Err("path 必须是本机固定磁盘上的绝对目录".into());
    }
    // 逐级核对，防止父目录为联接点而末级目录正常。
    let mut root = PathBuf::from(&path[..3]);
    for part in path[3..].split('\\').filter(|part| !part.is_empty()) {
        root.push(part);
        let metadata = root
            .symlink_metadata()
            .map_err(|error| format!("目录不可访问: {error}"))?;
        if !metadata.is_dir() || should_skip(&metadata) {
            return Err("仅允许普通本地目录，禁止重解析点或云端占位目录".into());
        }
    }
    Ok(root)
}

#[derive(Default)]
struct Ranking {
    total_files: u64,
    total_size: u64,
    skipped: u64,
    matched: u64,
    minimum: Option<u64>,
    exclusions: big_file_exclusions::ExclusionMatcher,
    top: BinaryHeap<Reverse<(u64, PathBuf, bool)>>,
}

impl Ranking {
    fn record(&mut self, size: u64, path: PathBuf, is_dir: bool) {
        self.matched += 1;
        self.top.push(Reverse((size, path, is_dir)));
        if self.top.len() > TOP_N {
            self.top.pop();
        }
    }

    // 图形界面的大文件扫描依赖窗口和整盘进度事件。此处只遍历指定子树，
    // 目录排名只累计直接子项，避免祖先和后代重复计入总量。
    fn visit(&mut self, children: fs::ReadDir, depth: usize) {
        for child in children {
            let Ok(entry) = child else {
                self.skipped += 1;
                continue;
            };
            let Ok(metadata) = entry.metadata() else {
                self.skipped += 1;
                continue;
            };
            let path = entry.path();
            if should_skip(&metadata) || self.exclusions.matches(&path.to_string_lossy()) {
                self.skipped += 1;
                continue;
            }
            let before = self.total_size;
            if metadata.is_file() {
                self.total_files += 1;
                self.total_size = self.total_size.saturating_add(metadata.len());
            } else if metadata.is_dir() && depth < 128 {
                // 先检查重解析点再打开目录；限制递归层数，异常深度计入未统计项。
                match path.read_dir() {
                    Ok(nested) => self.visit(nested, depth + 1),
                    Err(_) => {
                        self.skipped += 1;
                        continue;
                    }
                }
            } else {
                self.skipped += 1;
                continue;
            }
            let size = self.total_size - before;
            let include = match self.minimum {
                Some(minimum) => metadata.is_file() && size >= minimum,
                None => depth == 0,
            };
            if include {
                self.record(size, path, metadata.is_dir());
            }
        }
    }
}

fn rank_entries(root: &Path, minimum: Option<u64>) -> Result<Value, String> {
    let mut ranking = Ranking {
        minimum,
        ..Ranking::default()
    };
    if minimum.is_some() {
        ranking.exclusions = big_file_exclusions::ExclusionMatcher::from_entries(
            &big_file_exclusions::list_entries()?,
        );
        if ranking.exclusions.matches(&root.to_string_lossy()) {
            return Err("该目录已被大文件扫描排除".into());
        }
    }
    ranking.visit(
        root.read_dir()
            .map_err(|error| format!("无法读取目录: {error}"))?,
        0,
    );
    let entries = ranking.top.into_sorted_vec().into_iter().map(|Reverse((size, path, is_dir))| {
        let name = path.to_string_lossy();
        if minimum.is_some() {
            json!({"path": name, "size": size, "risk_level": big_files::compute_file_risk_level(&name),
                "source_label": big_files::compute_source_label(&name)})
        } else {
            json!({"path": name, "size": size, "is_directory": is_dir})
        }
    }).collect::<Vec<_>>();
    Ok(json!({
        "path": root, "total_files": ranking.total_files, "total_size": ranking.total_size,
        "matched_count": ranking.matched, "skipped_count": ranking.skipped,
        "truncated": ranking.matched > TOP_N as u64, "entries": entries
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_external_or_ambiguous_roots() {
        for path in [
            r"\\host\share",
            r"\\?\C:\",
            "C:relative",
            r"C:\a\..\b",
            "C:/a:b",
            ".",
        ] {
            assert!(local_root(path).is_err(), "{path}");
        }
    }

    #[test]
    fn validate_size_and_cap_results() {
        for invalid in [json!(0), json!(-1), json!(0.25), json!(u64::MAX)] {
            assert!(minimum_bytes(&json!({"min_mb": invalid})).is_err());
        }
        let mut ranking = Ranking::default();
        for size in 1..=60 {
            ranking.record(size, PathBuf::new(), false);
        }
        assert_eq!(ranking.matched, 60);
        let top = ranking.top.into_sorted_vec();
        assert_eq!(top.len(), TOP_N);
        assert_eq!(top[0], Reverse((60, PathBuf::new(), false)));
        assert_eq!(top[TOP_N - 1], Reverse((11, PathBuf::new(), false)));
    }
}
