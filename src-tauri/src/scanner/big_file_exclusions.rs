// ============================================================================
// 大文件扫描排除名单
// ============================================================================
//
// 用户把"我就是要留着、但每次都排在前面占位置"的文件加进来，之后扫描直接跳过。
//
// 为什么不复用卸载残留白名单（`leftover_whitelist`）：
//   1. 语义相反 —— 白名单是"保护，别删"，排除是"别显示"，混在一份文件里两边界面互相污染；
//   2. 归一化口径不同 —— 白名单的路径来自注册表、fs 探查两类来源，必须 `canonicalize`
//      并去掉 `\\?\` 前缀才比得上（那是它踩过的坑）；而排除名单的路径**就是扫描结果里的
//      那一条**，下次扫描还是同一来源，所以这里只做与扫描侧完全一致的字符串口径，
//      不碰文件系统 —— 也顺带避开了"文件刚好被删掉就加不进名单"的问题。
//
// 匹配语义：精确路径 + 子树。命中规则本身，或规则后紧跟一个 `\` 的子项，都算排除。

use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

/// 名单文件，与 `leftover_whitelist.json` 同级存放在数据目录，随自定义数据目录一起迁移。
const EXCLUSIONS_FILE_NAME: &str = "big_file_exclusions.json";
const EXCLUSIONS_SCHEMA_VERSION: u32 = 1;

/// 串行化读改写，避免连续点击两次「排除」时两次写入互相覆盖。
static EXCLUSIONS_WRITE_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BigFileExclusionEntry {
    pub path: String,
    /// 记录添加时间，便于排查"这条是什么时候进来的"；界面不展示。
    pub added_at: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct ExclusionsFile {
    #[serde(default = "default_schema_version")]
    version: u32,
    #[serde(default)]
    entries: Vec<BigFileExclusionEntry>,
}

fn default_schema_version() -> u32 {
    EXCLUSIONS_SCHEMA_VERSION
}

fn exclusions_file_path() -> PathBuf {
    crate::data_dir::get_data_dir().join(EXCLUSIONS_FILE_NAME)
}

/// 读取排除名单。文件缺失视为空名单；内容损坏返回 Err，由调用方决定降级还是报错。
pub fn list_entries() -> Result<Vec<BigFileExclusionEntry>, String> {
    load_entries_from(&exclusions_file_path())
}

/// 加入排除名单。同一路径重复加入时直接返回已有条目，不重复写入。
pub fn add_entry(path: &str) -> Result<BigFileExclusionEntry, String> {
    let _guard = EXCLUSIONS_WRITE_LOCK
        .lock()
        .map_err(|_| "大文件排除名单锁定失败".to_string())?;
    let store_path = exclusions_file_path();
    let normalized_path = validate_and_normalize(path)?;
    let mut entries = load_entries_from(&store_path)?;

    let identity = path_identity(&normalized_path);
    if let Some(existing) = entries
        .iter()
        .find(|entry| path_identity(&entry.path) == identity)
    {
        return Ok(existing.clone());
    }

    let entry = BigFileExclusionEntry {
        path: normalized_path,
        added_at: Utc::now().to_rfc3339(),
    };
    entries.push(entry.clone());
    save_entries_to(&store_path, &entries)?;
    Ok(entry)
}

/// 从排除名单移除。路径已不存在也允许移除，避免配置卡在界面上无法纠正。
pub fn remove_entry(path: &str) -> Result<(), String> {
    let _guard = EXCLUSIONS_WRITE_LOCK
        .lock()
        .map_err(|_| "大文件排除名单锁定失败".to_string())?;
    let store_path = exclusions_file_path();
    let mut entries = load_entries_from(&store_path)?;
    let target = path_identity(path);
    let previous_len = entries.len();
    entries.retain(|entry| path_identity(&entry.path) != target);

    if entries.len() != previous_len {
        save_entries_to(&store_path, &entries)?;
    }
    Ok(())
}

// ============================================================================
// 匹配器
// ============================================================================

/// 预编译的匹配器：规则只归一化一次，扫描主循环里逐文件只做字节比较。
///
/// 为什么单独抽出来：大文件扫描要对全盘几十万到上百万个条目调用一次 `matches`，
/// 每个文件都归一化字符串是纯浪费；名单为空时 `matches` 直接短路，等于零开销。
#[derive(Debug, Default, Clone)]
pub struct ExclusionMatcher {
    /// 已归一化的规则（统一 `\`、去掉尾部 `\`），保持原有大小写。
    rules: Vec<String>,
}

impl ExclusionMatcher {
    pub fn from_entries(entries: &[BigFileExclusionEntry]) -> Self {
        let mut rules: Vec<String> = entries
            .iter()
            .map(|entry| normalize_path_for_storage(&entry.path))
            .filter(|rule| !rule.is_empty())
            .collect();
        // 排序 + 去重只是为了命中更早返回、以及同一路径被存两次时不重复比较。
        rules.sort_unstable();
        rules.dedup();
        Self { rules }
    }

    /// 候选路径是否被排除。
    ///
    /// 入参约定：传扫描产出的原始路径（MFT 重建 / WalkDir 遍历，均为 `\` 分隔），
    /// 这里不做归一化 —— 全盘每个文件都会调一次，逐次替换分隔符是纯浪费。
    /// 规则侧的正斜杠在 `from_entries` 里已经统一过。
    pub fn matches(&self, candidate: &str) -> bool {
        self.rules
            .iter()
            .any(|rule| rule_matches(rule, candidate))
    }
}

/// 规则命中判定（热路径，必须零分配）。
///
/// 判据：候选串与规则忽略大小写相等；或规则之后紧跟一个 `\`（子项）。
/// 用 `\` 收尾是为了让 `C:\App` 不会误伤 `C:\AppData`。
fn rule_matches(rule: &str, candidate: &str) -> bool {
    let rule_bytes = rule.as_bytes();
    let candidate_bytes = candidate.as_bytes();
    if candidate_bytes.len() < rule_bytes.len() {
        return false;
    }
    if !candidate_bytes[..rule_bytes.len()].eq_ignore_ascii_case(rule_bytes) {
        return false;
    }
    candidate_bytes.len() == rule_bytes.len() || candidate_bytes[rule_bytes.len()] == b'\\'
}

// ============================================================================
// 存储与归一化
// ============================================================================

fn load_entries_from(store_path: &Path) -> Result<Vec<BigFileExclusionEntry>, String> {
    if !store_path.exists() {
        return Ok(Vec::new());
    }

    let content = fs::read_to_string(store_path)
        .map_err(|error| format!("读取大文件排除名单失败 {}: {}", store_path.display(), error))?;
    let file: ExclusionsFile = serde_json::from_str(&content)
        .map_err(|error| format!("解析大文件排除名单失败 {}: {}", store_path.display(), error))?;
    Ok(file.entries)
}

fn save_entries_to(store_path: &Path, entries: &[BigFileExclusionEntry]) -> Result<(), String> {
    let parent = store_path
        .parent()
        .ok_or_else(|| "大文件排除名单存储路径无效".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|error| format!("创建大文件排除名单目录失败 {}: {}", parent.display(), error))?;

    let file = ExclusionsFile {
        version: EXCLUSIONS_SCHEMA_VERSION,
        entries: entries.to_vec(),
    };
    let content = serde_json::to_string_pretty(&file)
        .map_err(|error| format!("序列化大文件排除名单失败: {}", error))?;
    fs::write(store_path, content)
        .map_err(|error| format!("保存大文件排除名单失败 {}: {}", store_path.display(), error))
}

/// 入库前校验：必须是绝对路径，且不能是盘根（排除整块盘等于让扫描永久空转）。
fn validate_and_normalize(path: &str) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("排除路径不能为空".to_string());
    }
    if !Path::new(trimmed).is_absolute() {
        return Err(format!("排除路径必须是绝对路径: {}", path));
    }

    let normalized = normalize_path_for_storage(trimmed);
    if is_drive_root(&normalized) {
        return Err(format!("不能排除整个磁盘根目录: {}", path));
    }
    Ok(normalized)
}

/// 存储/比较用的统一写法：`/` → `\`、去掉无意义的尾部 `\`。大小写不在这一步处理。
fn normalize_path_for_storage(path: &str) -> String {
    trim_trailing_separator(path.trim().replace('/', "\\"))
}

fn trim_trailing_separator(mut path: String) -> String {
    // `C:\` 只有 3 个字符，保留尾部 `\` 才能表达"盘根"；更长的路径去掉尾部 `\`。
    while path.len() > 3 && path.ends_with('\\') {
        path.pop();
    }
    path
}

fn is_drive_root(normalized: &str) -> bool {
    (normalized.len() == 2 && normalized.ends_with(':'))
        || (normalized.len() == 3 && normalized.ends_with(":\\"))
}

/// 判"是否同一条目"的口径：统一分隔符 + 忽略大小写，只用于增删去重（冷路径）。
fn path_identity(path: &str) -> String {
    normalize_path_for_storage(path).to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn matcher(rules: &[&str]) -> ExclusionMatcher {
        let entries: Vec<BigFileExclusionEntry> = rules
            .iter()
            .map(|rule| BigFileExclusionEntry {
                path: rule.to_string(),
                added_at: "2026-01-01T00:00:00Z".to_string(),
            })
            .collect();
        ExclusionMatcher::from_entries(&entries)
    }

    #[test]
    fn matches_exact_path_and_children_but_not_similar_names() {
        let compiled = matcher(&[r"C:\Users\Test\Videos\holiday.mkv"]);

        assert!(compiled.matches(r"C:\Users\Test\Videos\holiday.mkv"));
        // 子项也算排除（规则若指向目录，整棵子树都不再出现）。
        assert!(compiled.matches(r"C:\Users\Test\Videos\holiday.mkv\part1.bin"));
        // 名字前缀相同的兄弟文件不能被误伤。
        assert!(!compiled.matches(r"C:\Users\Test\Videos\holiday.mkv2"));
        assert!(!compiled.matches(r"C:\Users\Test\Videos\holiday"));
    }

    #[test]
    fn matching_ignores_case_and_rule_separator_style() {
        // 规则侧可能来自前端回传或手改的 json，用正斜杠也能对上 ——
        // 构造匹配器时已统一成反斜杠；扫描产出的候选路径本身就是反斜杠，
        // 热路径不再做逐文件替换（见 matches 的入参约定）。
        let compiled = matcher(&["C:/Users/Test/backup.7z"]);

        assert!(compiled.matches(r"c:\users\test\BACKUP.7Z"));
        assert!(compiled.matches(r"C:\Users\Test\backup.7z"));
    }

    #[test]
    fn empty_and_duplicate_rules_are_harmless() {
        let compiled = matcher(&[]);
        // 空名单必须短路：全盘每个文件都调用 matches，不能有额外开销。
        assert!(!compiled.matches(r"C:\anything.txt"));

        let duplicated = matcher(&[r"C:\A\big.iso", r"C:\A\big.iso", "  "]);
        assert!(duplicated.matches(r"C:\A\big.iso"));
    }

    #[test]
    fn rejects_drive_root_and_relative_path() {
        // 盘根进名单会让整块盘永久扫不出文件，属于不可逆误操作，必须拦住。
        assert!(validate_and_normalize("C:\\").is_err());
        assert!(validate_and_normalize("D:").is_err());
        assert!(validate_and_normalize("relative\\path.txt").is_err());
        assert!(validate_and_normalize("   ").is_err());

        // 正常路径会被统一成正斜杠 → 反斜杠，且去掉尾部多余分隔符。
        assert_eq!(
            validate_and_normalize("C:/Users/Test/big.iso").unwrap(),
            r"C:\Users\Test\big.iso"
        );
    }

    #[test]
    fn store_round_trip_preserves_entries() {
        let root = std::env::temp_dir().join(format!(
            "lightc-big-file-exclusions-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        let store_path = root.join(EXCLUSIONS_FILE_NAME);
        let entries = vec![BigFileExclusionEntry {
            path: r"C:\Fixture\big.iso".to_string(),
            added_at: "2026-01-01T00:00:00Z".to_string(),
        }];

        save_entries_to(&store_path, &entries).expect("保存测试排除名单失败");
        let loaded = load_entries_from(&store_path).expect("读取测试排除名单失败");
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].path, entries[0].path);

        let _ = fs::remove_dir_all(root);
    }
}
