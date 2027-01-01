use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};

use super::mft_scan::{
    normalize_path, DirSizeEntry, FileSizeRecord, FileSnapshotEntry, FullDiskScanResult,
};

const SNAPSHOT_DIR: &str = "disk_growth_snapshots";
const SNAPSHOT_PREFIX: &str = "disk_growth_";
const SNAPSHOT_SUFFIX: &str = ".json";
// 文件级明细体量远大于目录聚合快照，单独落到同名 .files 分片目录，避免主 JSON 过大。
const FILE_SHARD_SUFFIX: &str = "files";
// 256 个桶能让百万级文件分散到较小 JSONL 文件，同时不会产生过多目录项。
const FILE_SHARD_BUCKETS: u64 = 256;
const MAX_SNAPSHOTS: usize = 3;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskSnapshotEntry {
    pub path: String,
    pub size: u64,
    pub depth: u8,
    #[serde(default)]
    pub modified: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskSnapshot {
    pub timestamp: i64,
    pub date: String,
    pub total_size: u64,
    pub total_files_scanned: usize,
    pub root_path: String,
    pub entries: Vec<DiskSnapshotEntry>,
    #[serde(default)]
    pub file_entries: Vec<FileSnapshotEntry>,
    pub version: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskFileShardEntry {
    // parent 和 name 分开存储，减少每行重复完整路径带来的快照膨胀。
    pub parent: String,
    pub name: String,
    pub size: u64,
    #[serde(default)]
    pub modified: i64,
}

#[derive(Debug, Clone)]
pub struct FileSnapshotDiffEntry {
    pub path: String,
    pub old_size: u64,
    pub new_size: u64,
    pub modified: i64,
}

#[derive(Debug, Clone, Copy)]
struct ShardSnapshotValue {
    size: u64,
    modified: i64,
}

struct SubtreeDiffCollector {
    entries: Vec<FileSnapshotDiffEntry>,
    max_entries: usize,
    total_changed_files: usize,
}

pub struct DiskSnapshotManager {
    snapshot_dir: PathBuf,
    snapshot_prefix: String,
}

#[derive(Debug, Clone)]
pub struct DiskSnapshotHandle {
    // 明细查询需要同时知道快照内容和快照文件路径，才能定位旁路分片目录。
    pub snapshot: DiskSnapshot,
    pub path: PathBuf,
}

impl DiskSnapshotManager {
    pub fn for_drive(drive_letter: &str) -> Result<Self, String> {
        let snapshot_dir = crate::data_dir::get_data_dir().join(SNAPSHOT_DIR);
        fs::create_dir_all(&snapshot_dir).map_err(|e| format!("创建全盘快照目录失败: {}", e))?;
        Ok(Self {
            snapshot_dir,
            snapshot_prefix: snapshot_prefix_for_drive(drive_letter)?,
        })
    }

    pub fn save_snapshot(&self, snapshot: &DiskSnapshot) -> Result<PathBuf, String> {
        let timestamp = chrono::Local::now().format("%Y%m%d_%H%M%S%9f");
        // 文件名带纳秒：%9f 固定 9 位小数秒，同秒内字典序仍等于时间序；
        // 旧版（秒级）文件名混排时跨秒比较不受影响。
        let path = self.snapshot_dir.join(format!(
            "{}{}{}",
            self.snapshot_prefix, timestamp, SNAPSHOT_SUFFIX
        ));
        // 先写临时文件再原子 rename：断电/磁盘满不会留下半截 JSON ——
        // 坏快照会让下一次扫描的 load_latest_snapshot 解析失败整体报错（review 发现的故障路径）。
        // 临时文件后缀是 .tmp，不会被 list_snapshots 当作有效快照。
        let temp_path = self.snapshot_dir.join(format!(
            "{}{}.tmp",
            self.snapshot_prefix, timestamp
        ));
        let file = File::create(&temp_path)
            .map_err(|e| format!("创建全盘快照临时文件失败: {}", e))?;
        // to_writer 直写文件，避免先在内存里生成几十 MB 的完整字符串再落盘
        serde_json::to_writer(BufWriter::new(&file), snapshot)
            .map_err(|e| format!("序列化全盘快照失败: {}", e))?;
        file.sync_all()
            .map_err(|e| format!("刷新全盘快照失败: {}", e))?;
        drop(file);
        fs::rename(&temp_path, &path).map_err(|e| {
            let _ = fs::remove_file(&temp_path);
            format!("提交全盘快照失败: {}", e)
        })?;
        Ok(path)
    }

    pub fn save_scan_snapshot(
        &self,
        scan: &FullDiskScanResult,
        file_records: Vec<FileSizeRecord>,
    ) -> Result<PathBuf, String> {
        let snapshot = build_snapshot(scan);
        let path = self.save_snapshot(&snapshot)?;
        // 文件级明细单独按目录分片保存，避免主 JSON 在百万文件场景下膨胀到数百 MB。
        if let Err(error) = self.save_file_shards(&path, file_records) {
            // 主快照和文件分片必须成对成功，否则明细查询会拿到不完整的新快照。
            let _ = fs::remove_file(&path);
            let _ = fs::remove_dir_all(self.file_shard_dir(&path));
            return Err(error);
        }
        // 清理放在整组快照写入成功之后，避免磁盘满等异常导致旧快照被提前删掉。
        self.cleanup_old_snapshots()?;
        Ok(path)
    }

    pub fn load_latest_snapshot(&self) -> Result<Option<DiskSnapshot>, String> {
        let snapshots = self.list_snapshots()?;
        // 从新到旧找到第一个能正常解析的快照：坏快照（断电留下的半截文件）
        // 只跳过并记日志，不再让一次损坏卡死后续所有扫描。
        for path in &snapshots {
            match self.load_snapshot(path) {
                Ok(Some(snapshot)) => return Ok(Some(snapshot)),
                Ok(None) => continue,
                Err(error) => {
                    log::warn!("跳过无法解析的全盘快照 {}: {}", path.display(), error);
                }
            }
        }
        Ok(None)
    }

    pub fn load_latest_two_snapshots(
        &self,
    ) -> Result<Option<(DiskSnapshot, DiskSnapshot)>, String> {
        Ok(self
            .load_latest_two_snapshot_handles()?
            .map(|(previous, current)| (previous.snapshot, current.snapshot)))
    }

    pub fn load_latest_two_snapshot_handles(
        &self,
    ) -> Result<Option<(DiskSnapshotHandle, DiskSnapshotHandle)>, String> {
        let snapshots = self.list_snapshots()?;
        // 与 load_latest_snapshot 同一容错策略：坏快照跳过，
        // 取“最近的两个可解析快照”做对比，中间夹着的坏文件不影响可用性。
        let mut handles = Vec::with_capacity(2);
        for path in &snapshots {
            match self.load_snapshot_handle(path) {
                Ok(Some(handle)) => {
                    handles.push(handle);
                    if handles.len() == 2 {
                        // list_snapshots 按文件名降序返回，handles[0] 是最新（current），
                        // handles[1] 是上一次（previous）。这里必须按这个顺序返回，
                        // 否则明细与导出里的 old/new 会整体互换，增减符号全反。
                        let current = handles.remove(0);
                        let previous = handles.remove(0);
                        return Ok(Some((previous, current)));
                    }
                }
                Ok(None) => continue,
                Err(error) => {
                    log::warn!("跳过无法解析的全盘快照 {}: {}", path.display(), error);
                }
            }
        }
        Ok(None)
    }

    fn list_snapshots(&self) -> Result<Vec<PathBuf>, String> {
        let mut snapshots = Vec::new();
        let entries =
            fs::read_dir(&self.snapshot_dir).map_err(|e| format!("读取全盘快照目录失败: {}", e))?;

        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            if name.starts_with(&self.snapshot_prefix) && name.ends_with(SNAPSHOT_SUFFIX) {
                snapshots.push(path);
            }
        }

        snapshots.sort_by(|left, right| right.file_name().cmp(&left.file_name()));
        Ok(snapshots)
    }

    fn load_snapshot(&self, path: &Path) -> Result<Option<DiskSnapshot>, String> {
        if !path.exists() {
            return Ok(None);
        }

        let file = File::open(path)
            .map_err(|e| format!("读取全盘快照失败 {}: {}", path.display(), e))?;
        // from_reader 流式解析：旧版快照可能包含数百 MB 的文件级明细，
        // 先整份读进 String 再解析会翻倍内存峰值。
        let snapshot = serde_json::from_reader(BufReader::new(file))
            .map_err(|e| format!("解析全盘快照失败 {}: {}", path.display(), e))?;
        Ok(Some(snapshot))
    }

    fn load_snapshot_handle(&self, path: &Path) -> Result<Option<DiskSnapshotHandle>, String> {
        let Some(snapshot) = self.load_snapshot(path)? else {
            return Ok(None);
        };
        Ok(Some(DiskSnapshotHandle {
            snapshot,
            path: path.to_path_buf(),
        }))
    }

    pub fn load_file_entries_for_parent(
        &self,
        snapshot_path: &Path,
        snapshot: &DiskSnapshot,
        parent_path: &str,
    ) -> Result<Vec<FileSnapshotEntry>, String> {
        let parent = normalize_path(parent_path)
            .trim_end_matches('/')
            .to_string();
        let shard_dir = self.file_shard_dir(snapshot_path);
        if shard_dir.exists() {
            let shard_path = self.file_shard_path(snapshot_path, &parent);
            if !shard_path.exists() {
                return Ok(Vec::new());
            }
            return self.load_file_shard(&shard_path, &parent);
        }

        // 旧版快照兼容：历史 JSON 里可能仍包含 file_entries，只在没有分片时回退使用。
        Ok(snapshot
            .file_entries
            .iter()
            .filter(|entry| parent_path_of(&entry.path).as_deref() == Some(parent.as_str()))
            .cloned()
            .collect())
    }

    pub fn collect_subtree_file_diffs(
        &self,
        previous_snapshot_path: &Path,
        previous_snapshot: &DiskSnapshot,
        current_snapshot_path: &Path,
        current_snapshot: &DiskSnapshot,
        parent_path: &str,
        max_entries: usize,
    ) -> Result<(Vec<FileSnapshotDiffEntry>, usize), String> {
        let parent = normalize_path(parent_path)
            .trim_end_matches('/')
            .to_string();
        let prefix = format!("{}/", parent);
        let previous_shard_dir = self.file_shard_dir(previous_snapshot_path);
        let current_shard_dir = self.file_shard_dir(current_snapshot_path);
        if previous_shard_dir.exists() && current_shard_dir.exists() {
            return self.collect_subtree_shard_diffs(
                &previous_shard_dir,
                &current_shard_dir,
                &prefix,
                max_entries,
            );
        }

        // 旧版快照兼容：旧主 JSON 本身已经把文件明细读入内存，这里只在没有分片时回退。
        Ok(collect_subtree_legacy_diffs(
            previous_snapshot,
            current_snapshot,
            &prefix,
            max_entries,
        ))
    }

    pub fn has_file_detail_storage(&self, snapshot_path: &Path, snapshot: &DiskSnapshot) -> bool {
        // 新版快照使用旁路分片，旧版快照可能仍把文件级明细塞在主 JSON 里；两者都算可查询。
        self.file_shard_dir(snapshot_path).exists() || !snapshot.file_entries.is_empty()
    }

    fn cleanup_old_snapshots(&self) -> Result<(), String> {
        let snapshots = self.list_snapshots()?;
        if snapshots.len() <= MAX_SNAPSHOTS {
            return Ok(());
        }

        for path in snapshots.iter().skip(MAX_SNAPSHOTS) {
            if let Err(error) = fs::remove_file(path) {
                log::warn!("删除旧全盘快照失败 {}: {}", path.display(), error);
            }
            if let Err(error) = fs::remove_dir_all(self.file_shard_dir(path)) {
                if error.kind() != std::io::ErrorKind::NotFound {
                    log::warn!("删除旧全盘文件分片失败 {}: {}", path.display(), error);
                }
            }
        }

        // 清理进程中断留下的临时文件（原子写引入）：
        // 正常流程里 rename 已把它们改成正式快照，只剩异常退出时的残留。
        if let Ok(entries) = fs::read_dir(&self.snapshot_dir) {
            for entry in entries.flatten() {
                // 先把 file_name() 返回的 OsString 绑定下来，避免临时值被语句末丢弃
                let file_name = entry.file_name();
                let Some(name) = file_name.to_str() else {
                    continue;
                };
                if name.starts_with(&self.snapshot_prefix) && name.ends_with(".tmp") {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }

        Ok(())
    }

    fn save_file_shards(
        &self,
        snapshot_path: &Path,
        entries: Vec<FileSizeRecord>,
    ) -> Result<(), String> {
        let dir = self.file_shard_dir(snapshot_path);
        if dir.exists() {
            fs::remove_dir_all(&dir)
                .map_err(|e| format!("清理旧文件级快照分片失败 {}: {}", dir.display(), e))?;
        }
        fs::create_dir_all(&dir)
            .map_err(|e| format!("创建文件级快照分片目录失败 {}: {}", dir.display(), e))?;

        let mut writers: Vec<Option<BufWriter<File>>> =
            (0..FILE_SHARD_BUCKETS).map(|_| None).collect();

        for entry in entries {
            let Some(parent) = parent_path_of(&entry.path) else {
                continue;
            };
            let name = display_name_from_path(&entry.path);
            let bucket = shard_bucket(&parent) as usize;
            if writers[bucket].is_none() {
                let path = dir.join(format!("{:03}.jsonl", bucket));
                let file = File::create(&path)
                    .map_err(|e| format!("创建文件级快照分片失败 {}: {}", path.display(), e))?;
                writers[bucket] = Some(BufWriter::new(file));
            }

            let Some(writer) = writers[bucket].as_mut() else {
                continue;
            };
            let row = DiskFileShardEntry {
                parent,
                name,
                size: entry.size,
                modified: entry.modified,
            };
            serde_json::to_writer(&mut *writer, &row)
                .map_err(|e| format!("写入文件级快照分片失败: {}", e))?;
            writer
                .write_all(b"\n")
                .map_err(|e| format!("写入文件级快照分片失败: {}", e))?;
        }

        for writer in writers.into_iter().flatten() {
            writer
                .into_inner()
                .map_err(|e| format!("刷新文件级快照分片失败: {}", e))?;
        }

        Ok(())
    }

    fn load_file_shard(
        &self,
        shard_path: &Path,
        parent_path: &str,
    ) -> Result<Vec<FileSnapshotEntry>, String> {
        let file = File::open(shard_path)
            .map_err(|e| format!("读取文件级快照分片失败 {}: {}", shard_path.display(), e))?;
        let reader = BufReader::new(file);
        let mut entries = Vec::new();

        for line in reader.lines() {
            let line = line
                .map_err(|e| format!("读取文件级快照分片失败 {}: {}", shard_path.display(), e))?;
            if line.trim().is_empty() {
                continue;
            }
            let row: DiskFileShardEntry = serde_json::from_str(&line)
                .map_err(|e| format!("解析文件级快照分片失败 {}: {}", shard_path.display(), e))?;
            if row.parent == parent_path {
                entries.push(FileSnapshotEntry {
                    path: format!("{}/{}", row.parent.trim_end_matches('/'), row.name),
                    size: row.size,
                    modified: row.modified,
                });
            }
        }

        Ok(entries)
    }

    fn collect_subtree_shard_diffs(
        &self,
        previous_shard_dir: &Path,
        current_shard_dir: &Path,
        parent_prefix: &str,
        max_entries: usize,
    ) -> Result<(Vec<FileSnapshotDiffEntry>, usize), String> {
        let mut collector = SubtreeDiffCollector::new(max_entries);
        for index in 0..FILE_SHARD_BUCKETS {
            let shard_name = format!("{:03}.jsonl", index);
            let previous_shard_path = previous_shard_dir.join(&shard_name);
            let current_shard_path = current_shard_dir.join(&shard_name);
            let mut previous_map = load_shard_prefix_map(&previous_shard_path, parent_prefix)?;

            for (path, current_entry) in load_shard_prefix_map(&current_shard_path, parent_prefix)?
            {
                let previous_entry = previous_map.remove(&path);
                collector.push(
                    path,
                    previous_entry.map(|entry| entry.size).unwrap_or(0),
                    current_entry.size,
                    current_entry.modified,
                );
            }

            for (path, previous_entry) in previous_map {
                collector.push(path, previous_entry.size, 0, previous_entry.modified);
            }
        }
        Ok(collector.finish())
    }

    fn file_shard_dir(&self, snapshot_path: &Path) -> PathBuf {
        snapshot_path.with_extension(FILE_SHARD_SUFFIX)
    }

    fn file_shard_path(&self, snapshot_path: &Path, parent_path: &str) -> PathBuf {
        self.file_shard_dir(snapshot_path)
            .join(format!("{:03}.jsonl", shard_bucket(parent_path)))
    }
}

pub fn build_snapshot(scan: &FullDiskScanResult) -> DiskSnapshot {
    let now = chrono::Local::now();
    DiskSnapshot {
        timestamp: now.timestamp_millis(),
        date: now.format("%Y-%m-%d %H:%M:%S").to_string(),
        total_size: scan.total_size,
        total_files_scanned: scan.total_files_scanned,
        root_path: scan.root_path.clone(),
        entries: scan.entries.iter().map(snapshot_entry_from_dir).collect(),
        // 文件级明细已拆到旁路分片文件，主 JSON 只保留目录聚合快照，避免极端文件数下主快照过大。
        file_entries: Vec::new(),
        version: 2,
    }
}

fn snapshot_entry_from_dir(entry: &DirSizeEntry) -> DiskSnapshotEntry {
    DiskSnapshotEntry {
        path: normalize_path(&entry.path),
        size: entry.size,
        depth: entry.depth,
        modified: entry.modified,
    }
}

fn parent_path_of(path: &str) -> Option<String> {
    let normalized = normalize_path(path).trim_end_matches('/').to_string();
    normalized
        .rsplit_once('/')
        .map(|(parent, _)| parent.to_string())
        .filter(|parent| !parent.is_empty())
}

fn display_name_from_path(path: &str) -> String {
    path.rsplit('/')
        .next()
        .filter(|name| !name.is_empty())
        .unwrap_or(path)
        .to_string()
}

impl SubtreeDiffCollector {
    fn new(max_entries: usize) -> Self {
        Self {
            entries: Vec::new(),
            max_entries: max_entries.max(1),
            total_changed_files: 0,
        }
    }

    fn push(&mut self, path: String, old_size: u64, new_size: u64, modified: i64) {
        if old_size == new_size {
            return;
        }

        self.total_changed_files += 1;
        let diff_abs = (new_size as i64 - old_size as i64).unsigned_abs();
        let entry = FileSnapshotDiffEntry {
            path,
            old_size,
            new_size,
            modified,
        };

        if self.entries.len() < self.max_entries {
            self.insert_sorted(entry);
            return;
        }

        // 递归兜底可能命中极大目录，只保留前端当前分页真正需要的 Top N，避免全量变化明细常驻内存。
        // 之前满了之后每次插入都全量 sort：百万文件子树里就是百万次 × 千元素排序。
        let Some(last) = self.entries.last() else {
            return;
        };
        let last_diff_abs = (last.new_size as i64 - last.old_size as i64).unsigned_abs();
        if diff_abs > last_diff_abs || (diff_abs == last_diff_abs && entry.path < last.path) {
            self.entries.pop();
            self.insert_sorted(entry);
        }
    }

    /// 往已排序的 entries 里二分找插入点，保持按 |diff| 降序、同值按路径升序。
    /// 每次插入最多移动一次数组，不再付 O(N log N) 的整段重排。
    fn insert_sorted(&mut self, entry: FileSnapshotDiffEntry) {
        let position = self.entries.partition_point(|existing| {
            compare_diff_entry(existing, &entry) == std::cmp::Ordering::Less
        });
        self.entries.insert(position, entry);
    }

    fn finish(self) -> (Vec<FileSnapshotDiffEntry>, usize) {
        (self.entries, self.total_changed_files)
    }
}

fn compare_diff_entry(
    left: &FileSnapshotDiffEntry,
    right: &FileSnapshotDiffEntry,
) -> std::cmp::Ordering {
    let left_abs = (left.new_size as i64 - left.old_size as i64).unsigned_abs();
    let right_abs = (right.new_size as i64 - right.old_size as i64).unsigned_abs();
    right_abs
        .cmp(&left_abs)
        .then_with(|| left.path.cmp(&right.path))
}

fn load_shard_prefix_map(
    shard_path: &Path,
    parent_prefix: &str,
) -> Result<HashMap<String, ShardSnapshotValue>, String> {
    let mut entries = HashMap::new();
    if !shard_path.exists() {
        return Ok(entries);
    }

    let file = File::open(shard_path)
        .map_err(|e| format!("读取文件级快照分片失败 {}: {}", shard_path.display(), e))?;
    let reader = BufReader::new(file);
    for line in reader.lines() {
        let line =
            line.map_err(|e| format!("读取文件级快照分片失败 {}: {}", shard_path.display(), e))?;
        if line.trim().is_empty() {
            continue;
        }
        let row: DiskFileShardEntry = serde_json::from_str(&line)
            .map_err(|e| format!("解析文件级快照分片失败 {}: {}", shard_path.display(), e))?;
        // 兜底只关心当前目录后代，提前过滤可以把单分片内的临时 HashMap 控制在局部范围。
        if row.parent.starts_with(parent_prefix) {
            entries.insert(
                format!("{}/{}", row.parent.trim_end_matches('/'), row.name),
                ShardSnapshotValue {
                    size: row.size,
                    modified: row.modified,
                },
            );
        }
    }
    Ok(entries)
}

fn collect_subtree_legacy_diffs(
    previous_snapshot: &DiskSnapshot,
    current_snapshot: &DiskSnapshot,
    parent_prefix: &str,
    max_entries: usize,
) -> (Vec<FileSnapshotDiffEntry>, usize) {
    let mut collector = SubtreeDiffCollector::new(max_entries);
    let mut previous_map: HashMap<String, ShardSnapshotValue> = previous_snapshot
        .file_entries
        .iter()
        .filter(|entry| normalize_path(&entry.path).starts_with(parent_prefix))
        .map(|entry| {
            (
                normalize_path(&entry.path),
                ShardSnapshotValue {
                    size: entry.size,
                    modified: entry.modified,
                },
            )
        })
        .collect();

    for entry in current_snapshot
        .file_entries
        .iter()
        .filter(|entry| normalize_path(&entry.path).starts_with(parent_prefix))
    {
        let path = normalize_path(&entry.path);
        let previous_entry = previous_map.remove(&path);
        collector.push(
            path,
            previous_entry.map(|entry| entry.size).unwrap_or(0),
            entry.size,
            entry.modified,
        );
    }

    for (path, previous_entry) in previous_map {
        collector.push(path, previous_entry.size, 0, previous_entry.modified);
    }

    collector.finish()
}

fn shard_bucket(parent_path: &str) -> u64 {
    // 分片文件是持久化数据，不能依赖 std::DefaultHasher 这类实现细节不稳定的哈希器。
    let mut hash = 0xcbf29ce484222325u64;
    for byte in parent_path.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash % FILE_SHARD_BUCKETS
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 二分插入版的 Top-N 必须和“全收集+排序+截断”的参考实现完全一致：
    /// 这是把满员后的整段重排换成二分插入的等价性依据。
    #[test]
    fn subtree_collector_matches_reference_top_n() {
        // xorshift 伪随机：可复现，覆盖大小写平盘、新增、删除、同值等多种输入形态
        let mut rng_state = 12345u64;
        let mut next = move || {
            rng_state ^= rng_state << 13;
            rng_state ^= rng_state >> 7;
            rng_state ^= rng_state << 17;
            rng_state
        };

        const MAX: usize = 37;
        let mut collector = SubtreeDiffCollector::new(MAX);
        let mut reference: Vec<FileSnapshotDiffEntry> = Vec::new();
        let mut expected_changed = 0usize;

        for _ in 0..2_000u64 {
            let old_size = next() % 1_000_000;
            let new_size = if next() % 3 == 0 { old_size } else { next() % 1_000_000 };
            let path = format!("c:/data/dir{:04}/file.bin", next() % 500);
            let modified = (next() % 1_000_000) as i64;
            collector.push(path.clone(), old_size, new_size, modified);
            if old_size != new_size {
                expected_changed += 1;
                reference.push(FileSnapshotDiffEntry {
                    path,
                    old_size,
                    new_size,
                    modified,
                });
            }
        }

        reference.sort_by(compare_diff_entry);
        reference.truncate(MAX);

        let (entries, total_changed) = collector.finish();
        assert_eq!(total_changed, expected_changed, "变化文件总数不能漏计");
        assert_eq!(entries.len(), MAX.min(expected_changed));
        // 两个独立 map 而不是复用同一闭包：闭包参数借用两个不同变量会让生命周期冲突
        let collector_tuples: Vec<_> = entries
            .iter()
            .map(|entry| (entry.path.as_str(), entry.old_size, entry.new_size, entry.modified))
            .collect();
        let reference_tuples: Vec<_> = reference
            .iter()
            .map(|entry| (entry.path.as_str(), entry.old_size, entry.new_size, entry.modified))
            .collect();
        assert_eq!(collector_tuples, reference_tuples);
    }

    /// max_entries=1 的边界：任何一条都比已保留的差时直接丢弃，数组长度不越界。
    #[test]
    fn subtree_collector_handles_single_slot() {
        let mut collector = SubtreeDiffCollector::new(1);
        collector.push("c:/a.bin".to_string(), 0, 900, 1);
        collector.push("c:/b.bin".to_string(), 0, 1_000, 2);
        collector.push("c:/c.bin".to_string(), 0, 500, 3);

        let (entries, total_changed) = collector.finish();
        assert_eq!(total_changed, 3);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].path, "c:/b.bin", "只应保留变化最大的那条");
    }

    /// 最新两份快照必须按 (previous, current) 返回。
    /// 回归：旧实现用 pop() 取当前，结果把最新快照当成了 previous，明细与导出的增减符号整体反转。
    #[test]
    fn latest_two_handles_returns_previous_then_current() {
        let base = std::env::temp_dir().join(format!(
            "lightc-snapshot-order-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let manager = DiskSnapshotManager {
            snapshot_dir: base.clone(),
            snapshot_prefix: SNAPSHOT_PREFIX.to_string(),
        };
        let write_snapshot = |file_name: &str, date: &str, size: u64| {
            let snapshot = DiskSnapshot {
                timestamp: 0,
                date: date.to_string(),
                total_size: size,
                total_files_scanned: 1,
                root_path: "C:/".to_string(),
                entries: Vec::new(),
                file_entries: Vec::new(),
                version: 2,
            };
            let file = fs::File::create(base.join(file_name)).unwrap();
            serde_json::to_writer(file, &snapshot).unwrap();
        };
        write_snapshot(
            "disk_growth_20260101_000000_000000000.json",
            "2026-01-01 00:00:00",
            100,
        );
        write_snapshot(
            "disk_growth_20260102_000000_000000000.json",
            "2026-01-02 00:00:00",
            200,
        );

        let (previous, current) = manager
            .load_latest_two_snapshot_handles()
            .unwrap()
            .expect("应加载到两份快照");
        assert_eq!(previous.snapshot.date, "2026-01-01 00:00:00");
        assert_eq!(current.snapshot.date, "2026-01-02 00:00:00");

        let _ = fs::remove_dir_all(&base);
    }
}

fn snapshot_prefix_for_drive(drive_letter: &str) -> Result<String, String> {
    let Some(letter) = drive_letter
        .chars()
        .find(|character| character.is_ascii_alphabetic())
        .map(|character| character.to_ascii_lowercase())
    else {
        return Err("无效的磁盘盘符，无法创建全盘快照".to_string());
    };

    // C 盘沿用历史文件名前缀，确保已发布版本生成的快照无需迁移即可继续对比。
    if letter == 'c' {
        Ok(SNAPSHOT_PREFIX.to_string())
    } else {
        Ok(format!("{}_{}", letter, SNAPSHOT_PREFIX))
    }
}
