// ============================================================================
// C 盘空间变化分析
//
// 对比本次 MFT 聚合结果和上一次快照，找出新增、减少和增长最快的目录。
// 这里只做变化分析，不做清理判断，避免把“能不能删”的语义误加到全盘目录上。
// ============================================================================

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

use super::mft_scan::{
    normalize_path, scan_drive_with_progress, DirSizeEntry, DiskGrowthPhaseDuration,
    DiskGrowthScanProgress, FileSnapshotEntry,
};
use super::snapshot::{build_snapshot, DiskSnapshot, DiskSnapshotEntry, DiskSnapshotManager};

const SIGNIFICANT_THRESHOLD: i64 = 1024 * 1024 * 1024;
const FAST_THRESHOLD: i64 = 300 * 1024 * 1024;
// 小变化也需要进入列表，否则会出现汇总有净变化、明细变化量为空的割裂体验。
const MINOR_THRESHOLD: i64 = 1;
const DEFAULT_MAX_CHANGE_ENTRIES: usize = 300;
const MIN_CHANGE_ENTRIES: usize = 50;
const MAX_CHANGE_ENTRIES: usize = 1000;
const MAX_DETAIL_ENTRIES: usize = 50;
/// HTML 报告的最大节点数。
///
/// 中文说明：每个节点会渲染成一段完整的详情卡片，节点数决定报告体积与浏览器解析成本。
/// 实测（无头浏览器，扣掉启动开销）约每 MB 需要 300 ms 解析 + 建 DOM：5000 节点约 3.2 MB / 1.0 s，
/// 10000 节点约 6.5 MB / 2.1 s，20000 节点约 12.9 MB / 4.7 s。
/// 10000 是本模块给出的平衡点：单次导出仍能覆盖所有 1000 个变化目录的多数细节，
/// 打开耗时控制在 2 s 量级，且报告页脚会明确提示内容被截断。真实体积取决于数据量，
/// 目录结构扁平时节点数远小于上限，导出的报告可能只有几百 KB。
const MAX_EXPORT_TREE_NODES: usize = 10_000;
const DEFAULT_DETAIL_PAGE_SIZE: usize = 200;
const MAX_DETAIL_PAGE_SIZE: usize = 1000;
const DETAIL_SUBTREE_FALLBACK_DEPTH: u8 = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DiskGrowthLevel {
    Significant,
    Fast,
    Minor,
    Stable,
    Decreased,
    New,
}

#[derive(Debug, Clone, Copy)]
struct SnapshotValue {
    size: u64,
    modified: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskGrowthDetailEntry {
    pub path: String,
    pub name: String,
    pub old_size: u64,
    pub new_size: u64,
    pub diff: i64,
    pub modified: i64,
    pub level: DiskGrowthLevel,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskGrowthEntry {
    pub path: String,
    pub old_size: u64,
    pub new_size: u64,
    pub diff: i64,
    pub diff_percent: f64,
    pub modified: i64,
    pub level: DiskGrowthLevel,
    pub explanation: String,
    pub suggestion: String,
    pub details: Vec<DiskGrowthDetailEntry>,
}

/// HTML 导出专用的目录变化树节点。
/// 将多级明细在后端一次性构造，避免前端为每个目录重复发起分页 IPC 请求。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskGrowthExportNode {
    pub path: String,
    pub name: String,
    pub old_size: u64,
    pub new_size: u64,
    pub diff: i64,
    pub modified: i64,
    pub level: DiskGrowthLevel,
    pub children: Vec<DiskGrowthExportNode>,
}

/// HTML 导出目录树响应。
/// 显式返回截断状态，避免极端目录数量超出保护上限时让用户误以为报告包含全部明细。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskGrowthExportTreeResponse {
    pub nodes: Vec<DiskGrowthExportNode>,
    pub total_nodes: usize,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskGrowthReport {
    pub entries: Vec<DiskGrowthEntry>,
    pub total_growth: i64,
    pub significant_count: usize,
    pub fast_count: usize,
    pub new_count: usize,
    pub decreased_count: usize,
    pub time_span: String,
    pub summary: String,
    /// 全量口径的增/减绝对值合计：条目列表被截断展示后，
    /// 这两个数字仍与 total_growth 保持同一口径，前端顶部“增加了/减少了”取自这里。
    pub total_increased: i64,
    pub total_decreased: i64,
    /// 变化条目超过展示上限被截断时为 true，前端提示用户结果不完整。
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskAnalyzeEntry {
    pub path: String,
    pub size: u64,
    pub depth: u8,
    pub category: String,
    pub modified: i64,
    pub reason: String,
    pub suggestion: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskAnalyzeResult {
    pub entries: Vec<DiskAnalyzeEntry>,
    pub changed_size: u64,
    pub increased_size: u64,
    pub decreased_size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskScanAndAnalyzeResponse {
    pub drive_letter: String,
    pub total_size: u64,
    pub total_files_scanned: usize,
    pub scan_duration_ms: u64,
    pub root_path: String,
    pub previous_scan_time: Option<String>,
    pub current_scan_time: String,
    pub backend: String,
    pub phase_durations: Vec<DiskGrowthPhaseDuration>,
    pub mft_size_count: usize,
    pub metadata_fallback_count: usize,
    /// $MFT 的段数 / 读盘耗时 / 解析耗时，用来判断瓶颈在盘还是 CPU。
    pub mft_fragments: usize,
    pub mft_io_ms: u64,
    pub mft_parse_ms: u64,
    pub analyze: DiskAnalyzeResult,
    pub growth: DiskGrowthReport,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskGrowthFileDetailEntry {
    pub path: String,
    pub name: String,
    pub old_size: u64,
    pub new_size: u64,
    pub diff: i64,
    pub modified: i64,
    pub level: DiskGrowthLevel,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskGrowthFileDetailsResponse {
    pub path: String,
    pub previous_scan_time: String,
    pub current_scan_time: String,
    pub entries: Vec<DiskGrowthFileDetailEntry>,
    pub total_changed_files: usize,
    pub returned_files: usize,
    pub offset: usize,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskGrowthDirectoryDetailsResponse {
    pub path: String,
    pub previous_scan_time: String,
    pub current_scan_time: String,
    pub entries: Vec<DiskGrowthDetailEntry>,
    pub total_changed_dirs: usize,
    pub returned_dirs: usize,
    pub offset: usize,
    pub has_more: bool,
}

pub fn scan_and_analyze_drive_with_progress<F>(
    progress: &F,
    max_change_entries: Option<usize>,
    drive_letter: Option<String>,
) -> Result<DiskScanAndAnalyzeResponse, String>
where
    F: Fn(DiskGrowthScanProgress) + Sync,
{
    let drive_letter = normalize_growth_drive_letter(drive_letter.as_deref())?;
    let drive_label = format!("{} 盘", drive_letter);
    let max_change_entries = normalize_max_change_entries(max_change_entries);
    let manager = DiskSnapshotManager::for_drive(&drive_letter)?;
    let previous = manager.load_latest_snapshot()?;
    let previous_scan_time = previous.as_ref().map(|snapshot| snapshot.date.clone());
    let mut scan = scan_drive_with_progress(&drive_letter, progress)?;
    let current_snapshot = build_snapshot(&scan);
    let growth = compare_snapshots(
        &current_snapshot,
        previous.as_ref(),
        max_change_entries,
        &drive_label,
    );
    // 文件级明细只用于写入旁路分片，移动出去可以避免超大盘下再复制一份完整文件列表。
    let file_records = std::mem::take(&mut scan.file_records);
    manager.save_scan_snapshot(&scan, file_records)?;

    let analyze_entries = build_analyze_entries(&scan.entries, &growth);

    Ok(DiskScanAndAnalyzeResponse {
        drive_letter: format!("{}:", drive_letter),
        total_size: scan.total_size,
        total_files_scanned: scan.total_files_scanned,
        scan_duration_ms: scan.scan_duration_ms,
        root_path: scan.root_path,
        previous_scan_time,
        current_scan_time: current_snapshot.date,
        backend: scan.backend,
        phase_durations: scan.phase_durations,
        mft_size_count: scan.mft_size_count,
        metadata_fallback_count: scan.metadata_fallback_count,
        mft_fragments: scan.mft_fragments,
        mft_io_ms: scan.mft_io_ms,
        mft_parse_ms: scan.mft_parse_ms,
        analyze: DiskAnalyzeResult {
            entries: analyze_entries,
            changed_size: growth.total_growth.unsigned_abs(),
            // 增/减合计改取报告里的全量口径字段：条目列表被截断展示后，
            // 截断后求和的数字会与 total_growth 对不上（review 发现的口径不一致）。
            increased_size: growth.total_increased.unsigned_abs(),
            decreased_size: growth.total_decreased.unsigned_abs(),
        },
        growth,
    })
}

pub fn get_file_change_details(
    path: String,
    offset: Option<usize>,
    limit: Option<usize>,
    drive_letter: Option<String>,
) -> Result<DiskGrowthFileDetailsResponse, String> {
    let drive_letter = normalize_growth_drive_letter(drive_letter.as_deref())?;
    let manager = DiskSnapshotManager::for_drive(&drive_letter)?;
    let Some((previous_handle, current_handle)) = manager.load_latest_two_snapshot_handles()?
    else {
        return Err(format!(
            "至少完成两次 {} 盘全盘扫描后，才能查看文件级变化明细",
            drive_letter
        ));
    };
    if !manager.has_file_detail_storage(&previous_handle.path, &previous_handle.snapshot)
        || !manager.has_file_detail_storage(&current_handle.path, &current_handle.snapshot)
    {
        return Err("最近快照不包含文件级明细，请再完成一次全盘扫描后重试".to_string());
    }

    let normalized_path = normalize_query_path(&path);
    let offset = offset.unwrap_or(0);
    let limit = limit
        .unwrap_or(DEFAULT_DETAIL_PAGE_SIZE)
        .clamp(1, MAX_DETAIL_PAGE_SIZE);
    let previous_entries = manager.load_file_entries_for_parent(
        &previous_handle.path,
        &previous_handle.snapshot,
        &normalized_path,
    )?;
    let current_entries = manager.load_file_entries_for_parent(
        &current_handle.path,
        &current_handle.snapshot,
        &normalized_path,
    )?;
    let mut entries = build_file_detail_entries(&previous_entries, &current_entries);

    let mut total_changed_files = entries.len();

    if entries.is_empty() && should_use_subtree_fallback(&normalized_path, &current_handle.snapshot)
    {
        // 目录聚合快照只保留有限层级；当父目录变化来自更深层文件时，直属文件可能没有变化。
        // 兜底只在深度边界目录启用，并且只保留当前分页需要的 Top N，避免超大目录把所有后代文件读进内存。
        let (subtree_entries, subtree_total) = manager.collect_subtree_file_diffs(
            &previous_handle.path,
            &previous_handle.snapshot,
            &current_handle.path,
            &current_handle.snapshot,
            &normalized_path,
            offset.saturating_add(limit),
        )?;
        total_changed_files = subtree_total;
        entries = subtree_entries
            .into_iter()
            .map(|entry| {
                let diff = entry.new_size as i64 - entry.old_size as i64;
                DiskGrowthFileDetailEntry {
                    name: display_name_from_path(&entry.path),
                    path: entry.path,
                    old_size: entry.old_size,
                    new_size: entry.new_size,
                    diff,
                    modified: entry.modified,
                    level: determine_level(diff, entry.old_size),
                }
            })
            .collect();
    }

    entries.sort_by(|left, right| {
        right
            .diff
            .abs()
            .cmp(&left.diff.abs())
            .then_with(|| left.path.cmp(&right.path))
    });
    let paged_entries: Vec<DiskGrowthFileDetailEntry> =
        entries.into_iter().skip(offset).take(limit).collect();
    let returned_files = paged_entries.len();

    Ok(DiskGrowthFileDetailsResponse {
        path: normalized_path,
        previous_scan_time: previous_handle.snapshot.date,
        current_scan_time: current_handle.snapshot.date,
        returned_files,
        total_changed_files,
        has_more: offset + returned_files < total_changed_files,
        offset,
        entries: paged_entries,
    })
}

fn build_file_detail_entries(
    previous_entries: &[FileSnapshotEntry],
    current_entries: &[FileSnapshotEntry],
) -> Vec<DiskGrowthFileDetailEntry> {
    let previous_map = file_snapshot_map(previous_entries);
    let current_map = file_snapshot_map(current_entries);
    let mut all_paths: HashSet<String> = previous_map.keys().cloned().collect();
    all_paths.extend(current_map.keys().cloned());

    all_paths
        .into_iter()
        .filter_map(|file_path| {
            let previous_value = previous_map.get(&file_path).copied();
            let current_value = current_map.get(&file_path).copied();
            let old_size = previous_value.map(|value| value.size).unwrap_or(0);
            let new_size = current_value.map(|value| value.size).unwrap_or(0);
            let diff = new_size as i64 - old_size as i64;
            if diff == 0 {
                return None;
            }
            // 删除或减少时当前快照可能没有该文件，退回上次快照的最后已知修改时间。
            let modified = current_value
                .map(|value| value.modified)
                .or_else(|| previous_value.map(|value| value.modified))
                .unwrap_or(0);

            Some(DiskGrowthFileDetailEntry {
                name: display_name_from_path(&file_path),
                path: file_path,
                old_size,
                new_size,
                diff,
                modified,
                level: determine_level(diff, old_size),
            })
        })
        .collect()
}

pub fn get_directory_change_details(
    path: String,
    offset: Option<usize>,
    limit: Option<usize>,
    drive_letter: Option<String>,
) -> Result<DiskGrowthDirectoryDetailsResponse, String> {
    let drive_letter = normalize_growth_drive_letter(drive_letter.as_deref())?;
    let manager = DiskSnapshotManager::for_drive(&drive_letter)?;
    let Some((previous, current)) = manager.load_latest_two_snapshots()? else {
        return Err(format!(
            "至少完成两次 {} 盘全盘扫描后，才能查看目录变化明细",
            drive_letter
        ));
    };

    let normalized_path = normalize_query_path(&path);
    let offset = offset.unwrap_or(0);
    let limit = limit
        .unwrap_or(DEFAULT_DETAIL_PAGE_SIZE)
        .clamp(1, MAX_DETAIL_PAGE_SIZE);
    let previous_children = direct_child_map(&previous.entries);
    let current_children = direct_child_map(&current.entries);
    let details =
        build_detail_entries_unlimited(&normalized_path, &previous_children, &current_children);
    let total_changed_dirs = details.len();
    let paged_entries: Vec<DiskGrowthDetailEntry> =
        details.into_iter().skip(offset).take(limit).collect();
    let returned_dirs = paged_entries.len();

    Ok(DiskGrowthDirectoryDetailsResponse {
        path: normalized_path,
        previous_scan_time: previous.date,
        current_scan_time: current.date,
        returned_dirs,
        total_changed_dirs,
        has_more: offset + returned_dirs < total_changed_dirs,
        offset,
        entries: paged_entries,
    })
}

/// 为导出报告构造最多三级目录变化明细。
/// 快照只读取一次，并在内存中复用父子索引，避免导出操作放大磁盘 IO 和 IPC 次数。
pub fn get_export_directory_tree(
    paths: Vec<String>,
    max_depth: Option<usize>,
    drive_letter: Option<String>,
) -> Result<DiskGrowthExportTreeResponse, String> {
    let drive_letter = normalize_growth_drive_letter(drive_letter.as_deref())?;
    let manager = DiskSnapshotManager::for_drive(&drive_letter)?;
    let Some((previous_handle, current_handle)) = manager.load_latest_two_snapshot_handles()?
    else {
        return Ok(DiskGrowthExportTreeResponse {
            nodes: Vec::new(),
            total_nodes: 0,
            truncated: false,
        });
    };

    let max_depth = max_depth.unwrap_or(3).clamp(1, 3);
    let previous_map = snapshot_map(&previous_handle.snapshot.entries);
    let current_map = snapshot_map(&current_handle.snapshot.entries);
    let previous_children = direct_child_map(&previous_handle.snapshot.entries);
    let current_children = direct_child_map(&current_handle.snapshot.entries);
    let mut remaining_nodes = MAX_EXPORT_TREE_NODES;
    let mut truncated = false;

    let nodes: Vec<DiskGrowthExportNode> = paths
        .into_iter()
        .map(|path| normalize_query_path(&path))
        .filter(|path| !path.is_empty())
        .filter_map(|path| {
            let old_size = previous_map.get(&path).map(|value| value.size).unwrap_or(0);
            let new_size = current_map.get(&path).map(|value| value.size).unwrap_or(0);
            let modified = current_map
                .get(&path)
                .or_else(|| previous_map.get(&path))
                .map(|value| value.modified)
                .unwrap_or(0);
            build_export_node(
                path,
                old_size,
                new_size,
                modified,
                0,
                max_depth,
                &previous_children,
                &current_children,
                &mut remaining_nodes,
                &mut truncated,
            )
        })
        .collect();
    let total_nodes = count_export_nodes(&nodes);

    Ok(DiskGrowthExportTreeResponse {
        nodes,
        total_nodes,
        truncated,
    })
}

fn build_export_node(
    path: String,
    old_size: u64,
    new_size: u64,
    modified: i64,
    depth: usize,
    max_depth: usize,
    previous_children: &HashMap<String, HashMap<String, SnapshotValue>>,
    current_children: &HashMap<String, HashMap<String, SnapshotValue>>,
    remaining_nodes: &mut usize,
    truncated: &mut bool,
) -> Option<DiskGrowthExportNode> {
    let diff = new_size as i64 - old_size as i64;
    if diff == 0 {
        return None;
    }
    if *remaining_nodes == 0 {
        *truncated = true;
        return None;
    }
    // 极端目录结构也不能无限制放大导出报告的内存占用和文件体积。
    *remaining_nodes -= 1;

    let children = if depth < max_depth {
        build_detail_entries_unlimited(&path, previous_children, current_children)
            .into_iter()
            .filter_map(|detail| {
                build_export_node(
                    detail.path,
                    detail.old_size,
                    detail.new_size,
                    detail.modified,
                    depth + 1,
                    max_depth,
                    previous_children,
                    current_children,
                    remaining_nodes,
                    truncated,
                )
            })
            .collect()
    } else {
        Vec::new()
    };

    Some(DiskGrowthExportNode {
        name: display_name_from_path(&path),
        path,
        old_size,
        new_size,
        diff,
        modified,
        level: determine_level(diff, old_size),
        children,
    })
}

fn count_export_nodes(nodes: &[DiskGrowthExportNode]) -> usize {
    nodes
        .iter()
        .map(|node| 1 + count_export_nodes(&node.children))
        .sum()
}

pub fn compare_snapshots(
    current: &DiskSnapshot,
    previous: Option<&DiskSnapshot>,
    max_change_entries: usize,
    drive_label: &str,
) -> DiskGrowthReport {
    let Some(previous) = previous else {
        return first_scan_report(current, drive_label);
    };

    let current_map = snapshot_map(&current.entries);
    let previous_map = snapshot_map(&previous.entries);
    let current_children = direct_child_map(&current.entries);
    let previous_children = direct_child_map(&previous.entries);
    let mut all_paths: HashSet<String> = current_map.keys().cloned().collect();
    all_paths.extend(previous_map.keys().cloned());

    let mut entries: Vec<DiskGrowthEntry> = all_paths
        .into_iter()
        .filter(|path| !is_root_path(path))
        .filter_map(|path| {
            let previous_value = previous_map.get(&path).copied();
            let current_value = current_map.get(&path).copied();
            let old_size = previous_value.map(|value| value.size).unwrap_or(0);
            let new_size = current_value.map(|value| value.size).unwrap_or(0);
            let modified = current_value
                .map(|value| value.modified)
                .or_else(|| previous_value.map(|value| value.modified))
                .unwrap_or(0);
            let details = build_detail_entries(&path, &previous_children, &current_children);
            create_growth_entry(path, old_size, new_size, modified, details)
        })
        .collect();

    remove_redundant_parent_entries(&mut entries);
    entries.sort_by(|left, right| {
        right
            .diff
            .abs()
            .cmp(&left.diff.abs())
            .then_with(|| left.path.cmp(&right.path))
    });

    let total_growth = current.total_size as i64 - previous.total_size as i64;
    // 计数与增减合计都基于截断前的全量列表：之前在 truncate 之后统计，
    // 条目超过展示上限时横幅数字偏小，“增加了/减少了”也与全量的 total_growth 对不上。
    let significant_count = entries
        .iter()
        .filter(|entry| entry.level == DiskGrowthLevel::Significant)
        .count();
    let fast_count = entries
        .iter()
        .filter(|entry| entry.level == DiskGrowthLevel::Fast)
        .count();
    let new_count = entries
        .iter()
        .filter(|entry| entry.level == DiskGrowthLevel::New)
        .count();
    let decreased_count = entries
        .iter()
        .filter(|entry| entry.level == DiskGrowthLevel::Decreased)
        .count();
    let total_increased: i64 = entries
        .iter()
        .filter(|entry| entry.diff > 0)
        .map(|entry| entry.diff)
        .sum();
    let total_decreased: i64 = entries
        .iter()
        .filter(|entry| entry.diff < 0)
        .map(|entry| entry.diff.unsigned_abs() as i64)
        .sum();

    let truncated = entries.len() > max_change_entries;
    entries.truncate(max_change_entries);

    DiskGrowthReport {
        summary: build_summary(
            total_growth,
            significant_count,
            fast_count,
            decreased_count,
            drive_label,
        ),
        entries,
        total_growth,
        significant_count,
        fast_count,
        new_count,
        decreased_count,
        time_span: format!("{} -> {}", previous.date, current.date),
        total_increased,
        total_decreased,
        truncated,
    }
}

fn normalize_max_change_entries(value: Option<usize>) -> usize {
    value
        .unwrap_or(DEFAULT_MAX_CHANGE_ENTRIES)
        .clamp(MIN_CHANGE_ENTRIES, MAX_CHANGE_ENTRIES)
}

fn normalize_growth_drive_letter(value: Option<&str>) -> Result<String, String> {
    let raw_value = value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .or_else(|| std::env::var("SystemDrive").ok())
        .unwrap_or_else(|| "C:".to_string());
    // 只接受 "C" / "C:" / "C:\" / "C:/" 这类盘符表达式；
    // 之前用“找第一个字母”的宽松写法，传 "/data" 之类路径会误取 d 当盘符。
    let normalized = raw_value
        .trim_end_matches(|character| character == '\\' || character == '/')
        .to_string();
    let bytes = normalized.as_bytes();
    let is_drive_form = bytes.len() == 1 || (bytes.len() == 2 && bytes[1] == b':');
    let is_letter = bytes.first().is_some_and(|byte| byte.is_ascii_alphabetic());
    if !is_drive_form || !is_letter {
        return Err(format!("无效的磁盘盘符: {}", raw_value));
    }
    // 盘符在快照、扫描和摘要中统一为大写，避免 D / d / D: 产生多组数据。
    Ok((bytes[0] as char).to_ascii_uppercase().to_string())
}

fn first_scan_report(current: &DiskSnapshot, drive_label: &str) -> DiskGrowthReport {
    DiskGrowthReport {
        entries: Vec::new(),
        total_growth: 0,
        significant_count: 0,
        fast_count: 0,
        new_count: 0,
        decreased_count: 0,
        time_span: "暂无历史快照".to_string(),
        summary: format!(
            "首次完成 {} 快照，已记录 {} 个文件。下次扫描后会展示空间新增和减少的目录。",
            drive_label, current.total_files_scanned
        ),
        total_increased: 0,
        total_decreased: 0,
        truncated: false,
    }
}

fn snapshot_map(entries: &[DiskSnapshotEntry]) -> HashMap<String, SnapshotValue> {
    entries
        .iter()
        .map(|entry| {
            (
                entry.path.clone(),
                SnapshotValue {
                    size: entry.size,
                    modified: entry.modified,
                },
            )
        })
        .collect()
}

fn file_snapshot_map(entries: &[FileSnapshotEntry]) -> HashMap<String, SnapshotValue> {
    entries
        .iter()
        .map(|entry| {
            (
                entry.path.clone(),
                SnapshotValue {
                    size: entry.size,
                    modified: entry.modified,
                },
            )
        })
        .collect()
}

fn normalize_query_path(path: &str) -> String {
    normalize_path(path).trim_end_matches('/').to_string()
}

fn should_use_subtree_fallback(path: &str, snapshot: &DiskSnapshot) -> bool {
    snapshot
        .entries
        .iter()
        .find(|entry| entry.path == path)
        .map(|entry| entry.depth >= DETAIL_SUBTREE_FALLBACK_DEPTH)
        .unwrap_or(false)
}

fn is_root_path(path: &str) -> bool {
    let normalized = normalize_path(path).trim_end_matches('/').to_string();
    normalized.len() == 2 && normalized.ends_with(':')
}

fn remove_redundant_parent_entries(entries: &mut Vec<DiskGrowthEntry>) {
    let diff_by_path: HashMap<String, i64> = entries
        .iter()
        .map(|entry| (entry.path.clone(), entry.diff))
        .collect();

    entries.retain(|entry| {
        // 只有父目录变化量与某个直接子目录完全一致时才折叠父级，避免多个子目录共同变化时误删有效汇总。
        // （== 相等时符号必然一致，无需再比一次 signum。）
        !entry.details.iter().any(|detail| {
            detail.diff == entry.diff
                && diff_by_path.get(&detail.path).copied() == Some(detail.diff)
        })
    });
}

fn direct_child_map(
    entries: &[DiskSnapshotEntry],
) -> HashMap<String, HashMap<String, SnapshotValue>> {
    let mut child_map: HashMap<String, HashMap<String, SnapshotValue>> = HashMap::new();
    for entry in entries {
        let Some(parent) = parent_path(&entry.path) else {
            continue;
        };
        // 变化明细只展示直接子目录，避免把所有后代目录重复摊开造成列表噪音。
        child_map.entry(parent).or_default().insert(
            entry.path.clone(),
            SnapshotValue {
                size: entry.size,
                modified: entry.modified,
            },
        );
    }
    child_map
}

fn build_detail_entries(
    parent: &str,
    previous_children: &HashMap<String, HashMap<String, SnapshotValue>>,
    current_children: &HashMap<String, HashMap<String, SnapshotValue>>,
) -> Vec<DiskGrowthDetailEntry> {
    let mut details = build_detail_entries_unlimited(parent, previous_children, current_children);
    details.truncate(MAX_DETAIL_ENTRIES);
    details
}

fn build_detail_entries_unlimited(
    parent: &str,
    previous_children: &HashMap<String, HashMap<String, SnapshotValue>>,
    current_children: &HashMap<String, HashMap<String, SnapshotValue>>,
) -> Vec<DiskGrowthDetailEntry> {
    let previous = previous_children.get(parent);
    let current = current_children.get(parent);
    let mut all_paths = HashSet::new();

    if let Some(previous) = previous {
        all_paths.extend(previous.keys().cloned());
    }
    if let Some(current) = current {
        all_paths.extend(current.keys().cloned());
    }

    let mut details: Vec<DiskGrowthDetailEntry> = all_paths
        .into_iter()
        .filter_map(|path| {
            let previous_value = previous.and_then(|map| map.get(&path)).copied();
            let current_value = current.and_then(|map| map.get(&path)).copied();
            let old_size = previous_value.map(|value| value.size).unwrap_or(0);
            let new_size = current_value.map(|value| value.size).unwrap_or(0);
            let diff = new_size as i64 - old_size as i64;
            if diff == 0 {
                return None;
            }
            let modified = current_value
                .map(|value| value.modified)
                .or_else(|| previous_value.map(|value| value.modified))
                .unwrap_or(0);

            Some(DiskGrowthDetailEntry {
                name: display_name_from_path(&path),
                path,
                old_size,
                new_size,
                diff,
                modified,
                level: determine_level(diff, old_size),
            })
        })
        .collect();

    details.sort_by(|left, right| {
        right
            .diff
            .abs()
            .cmp(&left.diff.abs())
            .then_with(|| left.path.cmp(&right.path))
    });
    details
}

fn parent_path(path: &str) -> Option<String> {
    let normalized = path.trim_end_matches('/');
    let separator_index = normalized.rfind('/')?;
    if separator_index <= 2 {
        return Some(format!("{}/", &normalized[..separator_index]));
    }
    Some(normalized[..separator_index].to_string())
}

fn display_name_from_path(path: &str) -> String {
    path.trim_end_matches('/')
        .rsplit('/')
        .next()
        .filter(|name| !name.is_empty())
        .unwrap_or(path)
        .to_string()
}

fn create_growth_entry(
    path: String,
    old_size: u64,
    new_size: u64,
    modified: i64,
    details: Vec<DiskGrowthDetailEntry>,
) -> Option<DiskGrowthEntry> {
    let diff = new_size as i64 - old_size as i64;
    if diff == 0 {
        return None;
    }

    let level = determine_level(diff, old_size);
    if level == DiskGrowthLevel::Stable {
        return None;
    }

    let diff_percent = if old_size > 0 {
        diff as f64 / old_size as f64 * 100.0
    } else {
        100.0
    };
    let (explanation, suggestion) = explain_path(&path, diff, level);

    Some(DiskGrowthEntry {
        path,
        old_size,
        new_size,
        diff,
        diff_percent,
        modified,
        level,
        explanation,
        suggestion,
        details,
    })
}

fn determine_level(diff: i64, old_size: u64) -> DiskGrowthLevel {
    if old_size == 0 && diff > 0 {
        DiskGrowthLevel::New
    } else if diff >= SIGNIFICANT_THRESHOLD {
        DiskGrowthLevel::Significant
    } else if diff >= FAST_THRESHOLD {
        DiskGrowthLevel::Fast
    } else if diff >= MINOR_THRESHOLD {
        DiskGrowthLevel::Minor
    } else if diff <= -MINOR_THRESHOLD {
        DiskGrowthLevel::Decreased
    } else {
        DiskGrowthLevel::Stable
    }
}

fn build_analyze_entries(
    scan_entries: &[DirSizeEntry],
    growth: &DiskGrowthReport,
) -> Vec<DiskAnalyzeEntry> {
    if growth.entries.is_empty() {
        return scan_entries
            .iter()
            .take(50)
            .map(|entry| DiskAnalyzeEntry {
                path: entry.path.clone(),
                size: entry.size,
                depth: entry.depth,
                category: classify_path(&entry.path),
                modified: entry.modified,
                reason: "当前占用较大的目录".to_string(),
                suggestion: "下次扫描后会显示该目录的空间变化".to_string(),
            })
            .collect();
    }

    growth
        .entries
        .iter()
        .map(|entry| DiskAnalyzeEntry {
            path: entry.path.clone(),
            size: entry.new_size,
            depth: path_depth(&entry.path),
            category: classify_path(&entry.path),
            modified: entry.modified,
            reason: entry.explanation.clone(),
            suggestion: entry.suggestion.clone(),
        })
        .collect()
}

fn explain_path(path: &str, diff: i64, level: DiskGrowthLevel) -> (String, String) {
    let lower_path = path.to_lowercase();
    let readable = format_size(diff.abs() as u64);
    let direction = if diff > 0 { "增加" } else { "减少" };

    if lower_path.contains("/windows/softwaredistribution") {
        (
            format!("Windows 更新缓存{}了 {}", direction, readable),
            "可在系统更新完成后通过 Windows 磁盘清理处理".to_string(),
        )
    } else if lower_path.contains("/users/") && lower_path.contains("/appdata/") {
        (
            format!("用户 AppData 目录{}了 {}", direction, readable),
            "建议展开对应用户目录，确认具体应用缓存来源".to_string(),
        )
    } else if lower_path.contains("/program files") || lower_path.contains("/program files (x86)") {
        (
            format!("程序安装目录{}了 {}", direction, readable),
            "通常与软件安装、更新或游戏资源变化有关，请谨慎处理".to_string(),
        )
    } else if lower_path.contains("/programdata") {
        (
            format!("ProgramData 后台数据{}了 {}", direction, readable),
            "可能来自系统组件、驱动或应用后台缓存".to_string(),
        )
    } else if lower_path.contains("cache") || lower_path.contains("temp") {
        (
            format!("缓存/临时目录{}了 {}", direction, readable),
            "可结合应用状态判断是否需要清理缓存".to_string(),
        )
    } else {
        let label = match level {
            DiskGrowthLevel::Significant => "显著变化",
            DiskGrowthLevel::Fast => "快速变化",
            DiskGrowthLevel::Minor => "轻微变化",
            DiskGrowthLevel::Decreased => "空间释放",
            DiskGrowthLevel::New => "新增目录",
            DiskGrowthLevel::Stable => "基本稳定",
        };
        (
            format!("{}，空间{} {}", label, direction, readable),
            "建议打开目录确认具体文件来源".to_string(),
        )
    }
}

fn classify_path(path: &str) -> String {
    let lower_path = path.to_lowercase();
    if lower_path.contains("/windows") {
        "Windows".to_string()
    } else if lower_path.contains("/users/") {
        "用户数据".to_string()
    } else if lower_path.contains("/program files") || lower_path.contains("/program files (x86)") {
        "程序目录".to_string()
    } else if lower_path.contains("/programdata") {
        "后台数据".to_string()
    } else if lower_path.contains("$recycle.bin") {
        "回收站".to_string()
    } else {
        "其他目录".to_string()
    }
}

fn build_summary(
    total_growth: i64,
    significant_count: usize,
    fast_count: usize,
    decreased_count: usize,
    drive_label: &str,
) -> String {
    if total_growth > 0 {
        format!(
            "相比上次扫描，{}净增加 {}。发现 {} 个显著增长目录、{} 个快速增长目录。",
            drive_label,
            format_size(total_growth as u64),
            significant_count,
            fast_count
        )
    } else if total_growth < 0 {
        format!(
            "相比上次扫描，{}净减少 {}，其中 {} 个目录释放了明显空间。",
            drive_label,
            format_size(total_growth.unsigned_abs()),
            decreased_count
        )
    } else {
        format!("相比上次扫描，{}总占用基本没有变化。", drive_label)
    }
}

fn path_depth(path: &str) -> u8 {
    path.trim_matches('/')
        .split('/')
        .filter(|part| !part.is_empty())
        .count()
        .saturating_sub(1) as u8
}

fn format_size(bytes: u64) -> String {
    let value = bytes as f64;
    if value >= 1024.0 * 1024.0 * 1024.0 {
        format!("{:.2} GB", value / 1024.0 / 1024.0 / 1024.0)
    } else if value >= 1024.0 * 1024.0 {
        format!("{:.1} MB", value / 1024.0 / 1024.0)
    } else if value >= 1024.0 {
        format!("{:.1} KB", value / 1024.0)
    } else {
        format!("{} B", bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_growth_levels() {
        assert_eq!(
            determine_level(2 * 1024 * 1024 * 1024, 1),
            DiskGrowthLevel::Significant
        );
        assert_eq!(
            determine_level(-100 * 1024 * 1024, 1),
            DiskGrowthLevel::Decreased
        );
    }

    #[test]
    fn export_tree_node_budget_stays_browser_friendly() {
        // 导出上限直接决定 HTML 体积与浏览器解析成本：实测 20000 节点约 12.9 MB、需要约 4.7 s
        // 解析建 DOM，浏览器打开后会长时间占用主线程。这里锁定合理区间：过低会丢用户要看的
        // 变化明细，过高会让报告卡死。
        assert!(
            (5_000..=10_000).contains(&MAX_EXPORT_TREE_NODES),
            "导出树节点上限需要落在 5000-10000：过低会丢数据，过高会让报告在浏览器中卡死"
        );
    }

    #[test]
    fn recursive_export_node_count_handles_deep_trees() {
        // count_export_nodes 是递归实现，这里确认深层嵌套不会算错数量。
        let leaf = |diff: i64| DiskGrowthExportNode {
            name: "leaf".to_string(),
            path: r"C:\a\leaf".to_string(),
            old_size: 0,
            new_size: diff as u64,
            diff,
            modified: 0,
            level: DiskGrowthLevel::New,
            children: Vec::new(),
        };
        let mut node = leaf(1);
        for _ in 0..64 {
            let mut parent = leaf(1);
            parent.children.push(node);
            node = parent;
        }
        assert_eq!(count_export_nodes(&[node]), 65);
    }

    fn snapshot_entry(path: &str, size: u64) -> DiskSnapshotEntry {
        DiskSnapshotEntry {
            path: path.to_string(),
            size,
            depth: 2,
            modified: 0,
        }
    }

    fn test_snapshot(paths: &[(&str, u64)]) -> DiskSnapshot {
        DiskSnapshot {
            timestamp: 0,
            date: "2026-11-30 09:00:00".to_string(),
            total_size: paths.iter().map(|(_, size)| size).sum(),
            total_files_scanned: 0,
            root_path: r"C:\".to_string(),
            entries: paths
                .iter()
                .map(|(path, size)| snapshot_entry(path, *size))
                .collect(),
            file_entries: Vec::new(),
            version: 2,
        }
    }

    /// 计数与增减合计必须在截断前统计（全量口径）：之前在 truncate 之后统计，
    /// 条目超上限时横幅数字偏小，“增加了/减少了”与 total_growth 对不上。
    #[test]
    fn compare_snapshots_counts_use_full_list_before_truncation() {
        let gb: u64 = 1024 * 1024 * 1024;
        let previous = test_snapshot(&[
            ("c:/a1", 2 * gb),
            ("c:/a2", 2 * gb),
            ("c:/a3", 2 * gb),
            ("c:/a4", 2 * gb),
            ("c:/a5", 2 * gb),
            ("c:/a6", 2 * gb),
        ]);
        let current = test_snapshot(&[
            ("c:/a1", 4 * gb),
            ("c:/a2", 4 * gb),
            ("c:/a3", 4 * gb),
            ("c:/a4", 2 * gb),
            ("c:/a5", 2 * gb - 100 * 1024 * 1024),
            ("c:/a6", 2 * gb - 100 * 1024 * 1024),
        ]);

        let report = compare_snapshots(&current, Some(&previous), 3, "C 盘");

        assert!(report.truncated, "超过展示上限必须标记截断");
        assert_eq!(report.entries.len(), 3);
        assert_eq!(report.significant_count, 3, "显著增长计数应为全量口径");
        assert_eq!(report.decreased_count, 2);
        assert_eq!(report.total_increased, 6 * gb as i64, "三条各 +2GB");
        assert_eq!(report.total_decreased, 200 * 1024 * 1024);
        assert_eq!(
            report.total_growth,
            current.total_size as i64 - previous.total_size as i64
        );
    }

    /// 首次扫描报告的口径字段：无历史快照时全零且不截断。
    #[test]
    fn first_scan_report_zero_counts() {
        let current = test_snapshot(&[("c:/a1", 1024)]);
        let report = first_scan_report(&current, "C 盘");
        assert_eq!(report.total_growth, 0);
        assert_eq!(report.total_increased, 0);
        assert_eq!(report.total_decreased, 0);
        assert!(!report.truncated);
    }

    /// 盘符解析只接受盘符表达式：路径式输入不能被误当成盘符。
    #[test]
    fn normalize_growth_drive_letter_rejects_paths() {
        assert_eq!(normalize_growth_drive_letter(Some("d")).unwrap(), "D");
        assert_eq!(normalize_growth_drive_letter(Some("e:")).unwrap(), "E");
        assert_eq!(normalize_growth_drive_letter(Some("f:\\")).unwrap(), "F");
        // 空输入与 None 等价：回落到 SystemDrive（本机为 C:），而不是报错
        assert_eq!(normalize_growth_drive_letter(Some("")).unwrap(), "C");
        assert!(normalize_growth_drive_letter(Some("/data")).is_err());
        assert!(normalize_growth_drive_letter(Some("E:\\backup")).is_err());
    }
}
