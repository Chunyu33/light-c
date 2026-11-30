// ============================================================================
// 降级扫描引擎 — jwalk 文件系统遍历 + 祖先聚合
// 当无法使用 MFT 直读（非管理员 / 非 NTFS）时的回退方案
// 从 hotspot.rs 的 aggregate_ancestor_stats 迁移而来
// ============================================================================

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use jwalk::WalkDir as JWalkDir;

use crate::scanner::hotspot::{
    is_heavy_system_dir, is_hidden_by_path, FolderStats, HotspotScanner,
};

/// jwalk 并行目录遍历 + 祖先聚合（核心扫描引擎）
///
/// 使用 jwalk 替代 walkdir 的关键优势：
/// - 多线程并行列出目录内容，抵消 Win11 Defender 单次 IO 延迟
/// - DirEntry 内部缓存 metadata，后续 `.metadata()` 零开销
/// - process_read_dir 回调在列目录阶段预过滤，防止进入 WinSxS 等巨型目录
///
/// 每个目录的 total_size 包含全部后代文件（先记到直接父目录，再向上传播）。
///
/// 返回 (根目录统计, 所有祖先目录统计 map)
///
/// 性能说明：早期实现是每遇到一个文件就沿祖先链逐层 clone PathBuf 入 map，
/// 120 万文件 × 平均 5 层就是数百万次字符串分配，是降级引擎最大的热点；
/// 现在改成「文件只记一层 + 目录自底向上传播」，分配量从
/// 「文件数 × 深度」降到「目录数 × 1」，聚合结果与旧实现逐字节一致。
pub fn aggregate_ancestor_stats(
    root: &Path,
    max_depth: u8,
    track_modified: bool,
    cancel_flag: &AtomicBool,
    ignore_system_dirs: bool,
) -> (FolderStats, HashMap<PathBuf, FolderStats>) {
    let mut root_stats = FolderStats {
        total_size: 0,
        file_count: 0,
        last_modified: 0,
    };
    // 每个目录先只记「直属文件」的合计，祖先部分交给传播阶段
    let mut direct_stats: HashMap<PathBuf, FolderStats> = HashMap::new();

    // jwalk 并行目录遍历，process_read_dir 在列目录后、递归前过滤
    let walker = JWalkDir::new(root)
        .max_depth(max_depth as usize)
        .skip_hidden(false)
        .process_read_dir(move |_depth, _path, _state, children| {
            // 预过滤：阻止 jwalk 进入巨型系统目录和隐藏目录
            // 当用户关闭系统目录过滤时，WinSxS/DriverStore 等也允许进入扫描
            children.retain(|dir_entry_result| {
                dir_entry_result
                    .as_ref()
                    .map(|e| {
                        let p = e.path();
                        let skip_heavy = ignore_system_dirs && is_heavy_system_dir(&p);
                        !skip_heavy && !is_hidden_by_path(&p)
                    })
                    .unwrap_or(false) // 读取失败的条目无法进入，安全移除
            });
        })
        .into_iter();

    for entry in walker {
        // 取消检查
        if cancel_flag.load(Ordering::SeqCst) {
            break;
        }

        let e = match entry {
            Ok(e) => e,
            Err(_) => continue, // 权限拒绝等错误静默跳过
        };

        // 只处理文件
        if !e.file_type().is_file() {
            continue;
        }

        // jwalk 的 metadata() 是缓存的，不会触发额外 syscall
        let metadata = match e.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let file_size = metadata.len();

        // 仅在 Accurate 模式下收集修改时间
        let modified_ts = if track_modified {
            metadata
                .modified()
                .ok()
                .map(|t| HotspotScanner::system_time_to_millis(t))
                .unwrap_or(0)
        } else {
            0
        };

        // 累加到根目录
        root_stats.total_size += file_size;
        root_stats.file_count += 1;
        if track_modified && modified_ts > root_stats.last_modified {
            root_stats.last_modified = modified_ts;
        }

        if let Some(parent) = e.path().parent() {
            // 根目录直属的文件不再记进 map：根的合计已经在 root_stats 里，
            // 旧实现的 map 也只包含 root 之下的目录，口径保持一致
            if parent == root {
                continue;
            }
            let stats = direct_stats.entry(parent.to_path_buf()).or_default();
            stats.total_size += file_size;
            stats.file_count += 1;
            if track_modified && modified_ts > stats.last_modified {
                stats.last_modified = modified_ts;
            }
        }
    }

    let ancestor_map = propagate_to_ancestors(root, &mut direct_stats);

    (root_stats, ancestor_map)
}

/// 把「直接父目录」的统计从深到浅向上传播，得到每个祖先目录的完整合计。
///
/// 传播过程中会为新出现的父目录（本身没有直属文件的目录）建条目并继续向上，
/// 所以必须按层处理，不能一次性排序后遍历——新父目录不在初始键集合里。
/// 根目录自身不入结果 map（根的合计由 root_stats 直接累计，与旧口径一致）。
fn propagate_to_ancestors(
    root: &Path,
    direct_stats: &mut HashMap<PathBuf, FolderStats>,
) -> HashMap<PathBuf, FolderStats> {
    // 按组件深度分桶，从最深层开始处理：处理到某层时它的所有后代都已汇总完
    let mut by_level: Vec<Vec<PathBuf>> = Vec::new();
    for path in direct_stats.keys() {
        let level = path.components().count();
        if by_level.len() <= level {
            by_level.resize(level + 1, Vec::new());
        }
        by_level[level].push(path.clone());
    }

    for level in (0..by_level.len()).rev() {
        // 传播时会往更浅层追加新目录，先取出本层避免借用冲突
        let level_dirs = std::mem::take(&mut by_level[level]);
        for dir in &level_dirs {
            let Some(parent_level) = level.checked_sub(1) else {
                continue; // 空路径不该出现，防御一下避免下层下溢
            };
            let Some(stats) = direct_stats.get(dir).copied() else {
                continue;
            };
            let Some(parent_path) = dir.parent() else {
                continue;
            };
            // 根目录不再向上传播：它的合计已经在 root_stats 里
            if parent_path == root {
                continue;
            }
            match direct_stats.get_mut(parent_path) {
                Some(parent_stats) => {
                    parent_stats.total_size = parent_stats
                        .total_size
                        .saturating_add(stats.total_size);
                    parent_stats.file_count += stats.file_count;
                    if stats.last_modified > parent_stats.last_modified {
                        parent_stats.last_modified = stats.last_modified;
                    }
                }
                None => {
                    // 父目录本身没有直属文件：建条目并加入更浅层继续向上传播
                    direct_stats.insert(parent_path.to_path_buf(), stats);
                    by_level[parent_level].push(parent_path.to_path_buf());
                }
            }
        }
    }

    std::mem::take(direct_stats)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 造一棵临时目录树验证逐层聚合：
    ///
    /// root\top.txt          10
    /// root\a\f1.txt        100
    /// root\b\c\f2.txt       50
    /// root\b\c\f3.txt       70
    ///
    /// 期望：a=100、b=120（b 本身没有直属文件）、b\c=120、根不进 map、root_stats=230。
    /// 「本身没有直属文件的目录也要有合计」靠的就是向上传播这一步，
    /// 少一层聚合不会报错、只会显示偏小，必须有用例锁住。
    #[test]
    fn ancestor_stats_cover_every_level() {
        let root = std::env::temp_dir().join(format!(
            "lightc_fallback_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(root.join("a")).unwrap();
        std::fs::create_dir_all(root.join("b").join("c")).unwrap();
        std::fs::write(root.join("top.txt"), "x".repeat(10)).unwrap();
        std::fs::write(root.join("a").join("f1.txt"), "x".repeat(100)).unwrap();
        std::fs::write(root.join("b").join("c").join("f2.txt"), "x".repeat(50)).unwrap();
        std::fs::write(root.join("b").join("c").join("f3.txt"), "x".repeat(70)).unwrap();

        let cancel_flag = AtomicBool::new(false);
        let (root_stats, map) = aggregate_ancestor_stats(&root, 8, false, &cancel_flag, true);

        assert_eq!(root_stats.total_size, 230);
        assert_eq!(root_stats.file_count, 4);
        // 根自身不进 map（与旧口径一致）
        assert!(!map.contains_key(&root));
        assert_eq!(map[&root.join("a")].total_size, 100);
        assert_eq!(map[&root.join("a")].file_count, 1);
        assert_eq!(map[&root.join("b")].total_size, 120);
        assert_eq!(map[&root.join("b")].file_count, 2);
        assert_eq!(map[&root.join("b").join("c")].total_size, 120);
        assert_eq!(map[&root.join("b").join("c")].file_count, 2);

        std::fs::remove_dir_all(&root).unwrap();
    }
}
