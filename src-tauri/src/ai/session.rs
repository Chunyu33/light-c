// ============================================================================
// AI 会话落盘
//
// 位置：{数据目录}/ai/sessions/{模块 id}/{YYYY-MM-DD}.jsonl
//
// 三个选择都有实际理由：
// - **按模块分目录**：切换模块时只需加载该模块的历史，这既是"模块隔离"，
//   也避免了"在旧驱动里看到垃圾清理对话"这种串台。
// - **按日期分文件**：jsonl 是追加写，一次崩溃不会毁掉整份历史；
//   清理过期会话也只需删文件，不用读改写。
// - **日期由前端传入**：本机时区的"今天"前端最清楚，后端为此引入日期库不划算。
//
// ⚠️ module_id 与 date 会被拼进文件路径，**必须先校验**：
//    否则 `..\\..\\` 这类输入就能写到数据目录之外（路径穿越）。
// ============================================================================

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

/// 会话写入、截断、摘要保存必须串行：否则图片落盘可能晚于助手回复，
/// 单行追加也可能和重试截断交叉，重启后就把两条分支混在同一段历史里。
static SESSION_LOCK: Mutex<()> = Mutex::new(());
static SESSION_ID_COUNTER: AtomicU64 = AtomicU64::new(0);

/// 仅测试用：把真实文件读写的测试根隔离到临时目录，避免污染用户数据目录。
#[cfg(test)]
static TEST_SESSIONS_ROOT: std::sync::RwLock<Option<PathBuf>> = std::sync::RwLock::new(None);

fn lock_sessions() -> std::sync::MutexGuard<'static, ()> {
    SESSION_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn generated_message_id() -> String {
    let sequence = SESSION_ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("msg-{}-{}", now_millis(), sequence)
}

/// 一条会话消息。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionMessage {
    /// 消息的稳定标识。重试截断、历史游标与摘要覆盖判定都依赖它；
    /// 旧版本记录没有该字段，读取时按「日期 + 行号」补一个确定性 id。
    #[serde(default)]
    pub id: String,
    /// 只允许 user / assistant；system 提示是每次现取的，不落盘
    pub role: String,
    pub content: String,
    /// 附件文件名（存在 attachments 目录下）。
    /// **只存文件名，不存 base64** —— 否则会话文件会被图片撑爆。
    #[serde(default)]
    pub images: Vec<String>,
    /// 文本类文档附件：解码后的文本直接随会话落盘（单篇最多约 8000 字），
    /// 不保存原始二进制，重启后仍可展示与重试。
    #[serde(default)]
    pub documents: Vec<AiSessionDocument>,
    /// Unix 毫秒时间戳，便于按时间排序与展示
    pub at: i64,
    /// 思考模式下这一轮的思维链。
    ///
    /// **落盘是必须的**：服务端要求请求带 tools 时把 assistant 的 reasoning_content
    /// 原样回传（不回传 400），而重启后从磁盘恢复的历史同样要带着它发出去。
    #[serde(default)]
    pub reasoning_content: Option<String>,
    /// 这条 assistant 消息是**本地生成的**（工具查询结果），不是模型说的话。
    ///
    /// 发请求时要按用户侧内容对待 —— 一旦当成 assistant，就会变成
    /// "一条没有 reasoning_content 的 assistant"，带 tools 的请求会被服务端 400 拒掉。
    #[serde(default)]
    pub local_tool_output: bool,
    /// 产出这条回复时的模型身份签名（档案、服务商、地址、模型）。
    ///
    /// 思维链只对产出它的那家服务商有意义：换一家（尤其严格的第三方网关）就变成未知字段，
    /// 可能被 400 拒掉。所以发请求时只回传"当前档案自己产出的"那些 ——
    /// 这个字段就是判断依据，必须落盘。旧记录没有签名，按不匹配处理（宁可少回传）。
    #[serde(default)]
    pub produced_by: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionDocument {
    pub name: String,
    pub text: String,
    #[serde(default)]
    pub truncated: bool,
}

/// 滚动摘要的一条可保留记录。`at` 是这一轮的排序依据：
/// 重启后先加载最近一页、再点“加载更早”时，旧摘要仍能按时间插回正确位置。
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSummaryEntry {
    pub turn_id: String,
    pub at: i64,
    pub line: String,
}

/// 滚动摘要的持久化状态。摘要是派生缓存，但必须连同“已经折叠过哪些轮”一起保存，
/// 否则重启后重复折叠同一轮，或把已经省略的旧摘要又加回来。
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSummaryState {
    #[serde(default)]
    pub entries: Vec<AiSummaryEntry>,
    #[serde(default)]
    pub omitted_lines: usize,
    #[serde(default)]
    pub covered_turn_ids: Vec<String>,
}

/// 会话根目录：{AI 数据目录}/sessions
///
/// 统一走 config 的解析逻辑，而不是自己拼一遍 ——
/// 「清空本地数据」也要按同一个路径去算大小和删除，两处必须永远指向同一个地方。
pub fn sessions_root() -> PathBuf {
    #[cfg(test)]
    if let Ok(guard) = TEST_SESSIONS_ROOT.read() {
        if let Some(root) = guard.as_ref() {
            return root.clone();
        }
    }
    super::config::resolve_data_dir().join("sessions")
}

/// 校验模块 id：只允许小写字母、数字与连字符（内置模块 id 都是这种形状）。
/// 拒绝路径分隔符与 `..`，从源头堵住路径穿越。
fn is_safe_segment(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .chars()
            .all(|character| character.is_ascii_lowercase() || character.is_ascii_digit() || character == '-')
}

/// 校验日期：必须是严格的 YYYY-MM-DD。
fn is_safe_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 10 {
        return false;
    }
    bytes.iter().enumerate().all(|(index, byte)| match index {
        4 | 7 => *byte == b'-',
        _ => byte.is_ascii_digit(),
    })
}

fn session_file(module_id: &str, date: &str) -> Result<PathBuf, String> {
    if !is_safe_segment(module_id) {
        return Err(format!("非法的模块标识: {}", module_id));
    }
    if !is_safe_date(date) {
        return Err(format!("非法的日期格式（应为 YYYY-MM-DD）: {}", date));
    }
    Ok(sessions_root().join(module_id).join(format!("{}.jsonl", date)))
}

/// 摘要文件放在同一模块目录下：清空整个模块目录时会一起清掉，不需要额外清理入口。
fn summary_file(module_id: &str) -> Result<PathBuf, String> {
    if !is_safe_segment(module_id) {
        return Err(format!("非法的模块标识: {}", module_id));
    }
    Ok(sessions_root().join(module_id).join("summary.json"))
}

/// 临时文件必须跟目标在同一目录，`rename` 才是同卷原子替换。
fn atomic_write(path: &PathBuf, content: &str) -> Result<(), String> {
    let temporary = path.with_extension(format!(
        "{}.{}.tmp",
        path.extension().and_then(|value| value.to_str()).unwrap_or("tmp"),
        std::process::id()
    ));
    fs::write(&temporary, content)
        .map_err(|error| format!("写入临时文件失败 {}: {}", temporary.display(), error))?;
    fs::rename(&temporary, path).map_err(|error| {
        let _ = fs::remove_file(&temporary);
        format!("替换文件失败 {}: {}", path.display(), error)
    })
}

/// 追加一条消息。目录不存在时自动创建。
pub fn append_message(module_id: &str, date: &str, mut message: AiSessionMessage) -> Result<(), String> {
    let _guard = lock_sessions();
    let path = session_file(module_id, date)?;
    if message.id.trim().is_empty() {
        message.id = generated_message_id();
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("创建会话目录失败 {}: {}", parent.display(), error))?;
    }

    let line = serde_json::to_string(&message).map_err(|error| format!("序列化会话消息失败: {}", error))?;
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|error| format!("打开会话文件失败 {}: {}", path.display(), error))?;
    writeln!(file, "{}", line).map_err(|error| format!("写入会话消息失败: {}", error))?;
    Ok(())
}

/// 读取某模块某天的全部消息。
/// 文件不存在返回空列表（"还没有历史"是正常状态，不是错误）；
/// 单行解析失败只跳过该行 —— 一条坏数据不该让整份历史读不出来。
fn parse_session_text(module_id: &str, date: &str, text: &str) -> Vec<(usize, AiSessionMessage)> {
    let mut messages = Vec::new();
    for (index, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        match serde_json::from_str::<AiSessionMessage>(line) {
            Ok(mut message) => {
                if message.id.trim().is_empty() {
                    // 行号从 1 开始，保证旧记录在重试截断前也有稳定身份。
                    message.id = format!("legacy-{}-{}", date, index + 1);
                }
                messages.push((index, message));
            }
            Err(error) => log::warn!(
                "跳过损坏的会话记录 {}/{} 第 {} 行: {}",
                module_id,
                date,
                index + 1,
                error
            ),
        }
    }
    messages
}

fn load_session_unlocked(module_id: &str, date: &str) -> Result<Vec<AiSessionMessage>, String> {
    let path = session_file(module_id, date)?;
    if !path.exists() {
        return Ok(Vec::new());
    }

    let text = fs::read_to_string(&path)
        .map_err(|error| format!("读取会话文件失败 {}: {}", path.display(), error))?;

    Ok(parse_session_text(module_id, date, &text)
        .into_iter()
        .map(|(_, message)| message)
        .collect())
}

pub fn load_session(module_id: &str, date: &str) -> Result<Vec<AiSessionMessage>, String> {
    let _guard = lock_sessions();
    load_session_unlocked(module_id, date)
}

/// 删除某模块某天的会话文件（界面的「清空对话」）。
/// 文件本来就不存在时也算成功 —— 目标是"清空后是这个状态"，不是"必须删掉一个文件"。
pub fn clear_session(module_id: &str, date: &str) -> Result<(), String> {
    let _guard = lock_sessions();
    let path = session_file(module_id, date)?;
    if path.exists() {
        fs::remove_file(&path).map_err(|error| format!("删除会话文件失败 {}: {}", path.display(), error))?;
    }
    if let Ok(summary) = summary_file(module_id) {
        let _ = fs::remove_file(summary);
    }
    Ok(())
}

/// 一次按范围读取的结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionPage {
    /// **按时间正序**（旧 → 新），前端拼到消息列表顶部即可
    pub messages: Vec<AiSessionMessage>,
    /// 还有更早的没读（界面据此显示「加载更早」）
    pub has_more: bool,
}

/// 游标分页结果。`next_cursor` 指向当前页之前剩余的消息，不按整天粗暴截断。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionCursorPage {
    pub messages: Vec<AiSessionMessage>,
    pub has_more: bool,
    pub next_cursor: Option<String>,
}

/// 单次最多读多少条：前端传什么都夹在这个范围内，**从源头防止一次读爆**。
const MAX_RANGE_MESSAGES: usize = 200;

/// 从候选文件名里挑出要读的日期：只留合法且**不晚于** `end_date` 的，按时间倒序。
///
/// 单独抽出来是为了能单测 —— 它决定"读哪几天"，出错的后果是"历史少了"或"读到未来"。
fn candidate_dates(names: Vec<String>, end_date: &str) -> Vec<String> {
    let mut dates: Vec<String> = names
        .into_iter()
        .filter_map(|name| name.strip_suffix(".jsonl").map(str::to_string))
        // `YYYY-MM-DD` 直接按字典序比较就是时间序，不需要引入日期库
        .filter(|date| is_safe_date(date) && date.as_str() <= end_date)
        .collect();
    dates.sort_unstable();
    dates.reverse();
    dates
}

/// 从 `end_date` 往前读，攒够 `max_messages` 条就停。
///
/// 会话是**每天一个文件**，所以"加载更早"天然就是"再往前读几天"：
/// 按日期倒序逐天读，够数就返回，不做日期运算。
fn load_session_range_unlocked(
    module_id: &str,
    end_date: &str,
    max_messages: usize,
) -> Result<AiSessionPage, String> {
    if !is_safe_segment(module_id) {
        return Err(format!("非法的模块标识: {}", module_id));
    }
    if !is_safe_date(end_date) {
        return Err(format!("非法的日期格式（应为 YYYY-MM-DD）: {}", end_date));
    }
    let limit = max_messages.clamp(1, MAX_RANGE_MESSAGES);

    let directory = sessions_root().join(module_id);
    if !directory.is_dir() {
        return Ok(AiSessionPage { messages: Vec::new(), has_more: false });
    }

    let names = fs::read_dir(&directory)
        .map_err(|error| format!("读取会话目录失败 {}: {}", directory.display(), error))?
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| entry.file_name().to_str().map(str::to_string))
        .collect::<Vec<String>>();
    let dates = candidate_dates(names, end_date);

    let mut collected: Vec<AiSessionMessage> = Vec::new();
    let mut consumed = 0usize;
    for date in &dates {
        // 逐天从新往旧读：新的一天拼在**前面**，读完后整体就是正序
        let mut merged = load_session_unlocked(module_id, date)?;
        merged.append(&mut collected);
        collected = merged;
        consumed += 1;
        if collected.len() >= limit {
            break;
        }
    }

    // ⚠️ **按整日返回**，不在一天中间截断：
    // 「加载更早」用的是"当前最早那条所在日期的前一天"作边界 —— 如果这里切在某天中间，
    // 那半天就永远读不到了（用户看到的历史会缺一截）。
    // 只有**单日就超过两倍上限**这种极端情况才截断：宁可留个缺口，也不一次读爆。
    let mut has_more = dates.len() > consumed;
    if collected.len() > limit.saturating_mul(2) {
        collected.drain(0..collected.len() - limit);
        has_more = true;
    }

    Ok(AiSessionPage { messages: collected, has_more })
}

pub fn load_session_range(
    module_id: &str,
    end_date: &str,
    max_messages: usize,
) -> Result<AiSessionPage, String> {
    let _guard = lock_sessions();
    load_session_range_unlocked(module_id, end_date, max_messages)
}

/// 模块目录下的所有合法会话日期，正序。读取摘要文件时只用 `.jsonl` 文件名。
fn all_session_dates(module_id: &str) -> Result<Vec<String>, String> {
    let directory = sessions_root().join(module_id);
    if !directory.is_dir() {
        return Ok(Vec::new());
    }
    let mut dates: Vec<String> = fs::read_dir(&directory)
        .map_err(|error| format!("读取会话目录失败 {}: {}", directory.display(), error))?
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| entry.file_name().to_str().map(str::to_string))
        .filter_map(|name| name.strip_suffix(".jsonl").map(str::to_string))
        .filter(|date| is_safe_date(date))
        .collect();
    dates.sort_unstable();
    Ok(dates)
}

/// 解析并校验前端游标：`YYYY-MM-DD|该日文件前多少行`。
fn parse_cursor(raw: &str) -> Result<(&str, usize), String> {
    let Some((date, before)) = raw.rsplit_once('|') else {
        return Err("会话游标格式无效，请重新打开对话".to_string());
    };
    if !is_safe_date(date) {
        return Err("会话游标日期无效，请重新打开对话".to_string());
    }
    let before_line = before
        .parse::<usize>()
        .map_err(|_| "会话游标位置无效，请重新打开对话".to_string())?;
    Ok((date, before_line))
}

/// 游标分页：按“日期|该日文件前多少行”向前取，保证单日大文件也能完整翻完。
///
/// 行号只在文件尾部追加时保持稳定；重试截断会使旧游标失效，此时返回明确错误，
/// 前端会刷新历史页而不是拿错位的数据继续拼。
pub fn load_session_page(
    module_id: &str,
    cursor: Option<String>,
    max_messages: usize,
) -> Result<AiSessionCursorPage, String> {
    let _guard = lock_sessions();
    if !is_safe_segment(module_id) {
        return Err(format!("非法的模块标识: {}", module_id));
    }
    let limit = max_messages.clamp(1, MAX_RANGE_MESSAGES);
    let dates = all_session_dates(module_id)?;
    if dates.is_empty() {
        return Ok(AiSessionCursorPage { messages: Vec::new(), has_more: false, next_cursor: None });
    }

    let (start_date_index, before_line) = match cursor.as_deref() {
        None => (dates.len() - 1, None),
        Some(raw) => {
            let (date, before_line) = parse_cursor(raw)?;
            let Some(index) = dates.iter().position(|item| item == date) else {
                return Err("会话游标已失效（对应日期不存在），请重新打开对话".to_string());
            };
            (index, Some(before_line))
        }
    };

    // 多取一条用来判断 has_more，并按「最新 → 更早」收集。
    let mut collected: Vec<(String, usize, AiSessionMessage)> = Vec::new();
    'dates: for (date_index, date) in dates.iter().enumerate().rev().skip(dates.len() - 1 - start_date_index) {
        let path = session_file(module_id, date)?;
        if !path.exists() {
            continue;
        }
        let text = fs::read_to_string(&path)
            .map_err(|error| format!("读取会话文件失败 {}: {}", path.display(), error))?;
        let parsed = parse_session_text(module_id, date, &text);
        let line_limit = if date_index == start_date_index { before_line } else { None };
        for (line_index, message) in parsed.into_iter().rev() {
            if line_limit.is_some_and(|limit_line| line_index >= limit_line) {
                continue;
            }
            collected.push((date.clone(), line_index, message));
            if collected.len() > limit {
                break 'dates;
            }
        }
    }

    let has_more = collected.len() > limit;
    if has_more {
        collected.truncate(limit);
    }
    let next_cursor = if has_more {
        collected
            .last()
            .map(|(date, line_index, _)| format!("{}|{}", date, line_index))
    } else {
        None
    };
    // 收集时是最新在前，返回给前端时保持旧 → 新顺序。
    collected.reverse();
    Ok(AiSessionCursorPage {
        messages: collected.into_iter().map(|(_, _, message)| message).collect(),
        has_more,
        next_cursor,
    })
}

/// 从指定消息开始截断该模块的所有会话（含这条消息及其后的全部内容）。
///
/// 重试语义是“丢弃旧分支再重发”，所以磁盘必须一起截断；只改内存会让旧回答
/// 在下次重启时原样复活。目标所在日期原子重写，更晚的日期文件直接删除。
pub fn truncate_from(
    module_id: &str,
    target_id: &str,
    fallback_at: Option<i64>,
) -> Result<usize, String> {
    let _guard = lock_sessions();
    if !is_safe_segment(module_id) {
        return Err(format!("非法的模块标识: {}", module_id));
    }
    let trimmed = target_id.trim();
    if trimmed.is_empty() {
        return Err("缺少要重试的消息标识".to_string());
    }
    let dates = all_session_dates(module_id)?;
    for (position, date) in dates.iter().enumerate() {
        let messages = load_session_unlocked(module_id, date)?;
        let found_by_id = messages.iter().position(|message| message.id == trimmed);
        // 用户消息可能在落盘失败后才重试：磁盘没有这个 id，但若后续助手/工具消息
        // 已写入，它们的时间必然 >= 用户消息。按时间作后备截断点，避免旧分支残留。
        let found_by_time = fallback_at
            .and_then(|at| messages.iter().position(|message| message.at >= at));
        let Some(found) = found_by_id.or(found_by_time) else {
            continue;
        };
        let mut content = String::new();
        for message in &messages[..found] {
            content.push_str(&serde_json::to_string(message).map_err(|error| error.to_string())?);
            content.push('\n');
        }
        let path = session_file(module_id, date)?;
        atomic_write(&path, &content)?;
        let mut removed_later = 0usize;
        for later in &dates[position + 1..] {
            let later_path = session_file(module_id, later)?;
            if later_path.exists() {
                removed_later += load_session_unlocked(module_id, later).map(|items| items.len()).unwrap_or(0);
                fs::remove_file(&later_path).map_err(|error| {
                    format!("删除重试后的会话文件失败 {}: {}", later_path.display(), error)
                })?;
            }
        }
        if let Ok(summary) = summary_file(module_id) {
            let _ = fs::remove_file(summary);
        }
        return Ok((messages.len() - found) + removed_later);
    }
    if fallback_at.is_some() {
        // 用户消息及其后的消息都不在磁盘：没有需要截断的分支，重试照常继续。
        return Ok(0);
    }
    Err("没有找到要重试的消息，可能历史已被清空或更新".to_string())
}

/// 摘要保存为派生缓存。读取失败/格式不合法按“没有摘要”处理，不能阻塞对话。
pub fn load_summary(module_id: &str) -> Result<Option<AiSummaryState>, String> {
    let _guard = lock_sessions();
    let path = summary_file(module_id)?;
    if !path.exists() {
        return Ok(None);
    }
    let text = fs::read_to_string(&path)
        .map_err(|error| format!("读取历史摘要失败 {}: {}", path.display(), error))?;
    match serde_json::from_str::<AiSummaryState>(&text) {
        Ok(state) => Ok(Some(state)),
        Err(error) => {
            log::warn!("历史摘要格式无效，已忽略 {}: {}", path.display(), error);
            Ok(None)
        }
    }
}

pub fn save_summary(module_id: &str, state: &AiSummaryState) -> Result<(), String> {
    let _guard = lock_sessions();
    let path = summary_file(module_id)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("创建会话目录失败 {}: {}", parent.display(), error))?;
    }
    let text = serde_json::to_string(state)
        .map_err(|error| format!("序列化历史摘要失败: {}", error))?;
    atomic_write(&path, &text)
}

/// 清空某模块**所有日期**的会话（界面的「清空对话」）。
///
/// 只删当天那一个文件是不够的：历史是按天加载的，删了今天、昨天的还会被加载回来 ——
/// 用户看到的就是"清空了又冒出来"。所以清空 = 把这个模块的整个目录删掉。
pub fn clear_all_sessions(module_id: &str) -> Result<(), String> {
    let _guard = lock_sessions();
    if !is_safe_segment(module_id) {
        return Err(format!("非法的模块标识: {}", module_id));
    }
    let directory = sessions_root().join(module_id);
    if !directory.is_dir() {
        return Ok(());
    }
    fs::remove_dir_all(&directory)
        .map_err(|error| format!("清空会话目录失败 {}: {}", directory.display(), error))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_path_traversal_in_module_id_and_date() {
        // 这两个是拼进路径的，必须挡住
        assert!(!is_safe_segment("../../windows"));
        assert!(!is_safe_segment("junk/clean"));
        assert!(!is_safe_segment("junk\\clean"));
        assert!(!is_safe_segment(""));
        assert!(is_safe_segment("junk-clean"));
        assert!(is_safe_segment("driver-cleanup"));
    }

    #[test]
    fn rejects_malformed_dates() {
        assert!(!is_safe_date("2026-1-1"));
        assert!(!is_safe_date("2026/10/14"));
        assert!(!is_safe_date("../2026-10"));
        assert!(is_safe_date("2026-10-14"));
    }

    #[test]
    fn session_file_is_built_under_the_module_directory() {
        let path = session_file("junk-clean", "2026-10-14").expect("合法输入应通过");
        let text = path.to_string_lossy().replace('\\', "/");
        assert!(text.ends_with("ai/sessions/junk-clean/2026-10-14.jsonl"), "实际得到 {}", text);
    }

    #[test]
    fn candidate_dates_keep_valid_past_dates_newest_first() {
        // 只读合法日期、且**不晚于** end_date；顺序必须是最新在前（加载顺序依赖它）
        let names = vec![
            "2026-10-14.jsonl".to_string(),
            "2026-10-16.jsonl".to_string(),
            "2026-10-15.jsonl".to_string(),
            "2026-10-17.jsonl".to_string(),
            "not-a-date.jsonl".to_string(),
            "2026-10-1.jsonl".to_string(),
            "README.txt".to_string(),
        ];
        let dates = candidate_dates(names, "2026-10-16");
        assert_eq!(
            dates.iter().map(String::as_str).collect::<Vec<_>>(),
            vec!["2026-10-16", "2026-10-15", "2026-10-14"]
        );
    }

    #[test]
    fn candidate_dates_are_empty_when_nothing_is_old_enough() {
        let names = vec!["2026-10-18.jsonl".to_string()];
        assert!(candidate_dates(names, "2026-10-16").is_empty());
    }

    #[test]
    fn cursor_parser_rejects_malformed_values() {
        assert_eq!(parse_cursor("2026-10-16|12").unwrap(), ("2026-10-16", 12));
        assert!(parse_cursor("2026-10-16").is_err());
        assert!(parse_cursor("2026-10-16|abc").is_err());
        assert!(parse_cursor("../2026-10-16|3").is_err());
    }

    #[test]
    fn legacy_messages_get_stable_ids_and_new_fields_have_defaults() {
        let text = concat!(
            r#"{"role":"user","content":"旧问题","at":100}"#,
            "\n",
            r#"{"role":"assistant","content":"旧回答","at":101,"reasoningContent":"思考"}"#,
            "\n"
        );
        let parsed = parse_session_text("junk-clean", "2026-10-16", text);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].1.id, "legacy-2026-10-16-1");
        assert_eq!(parsed[1].1.id, "legacy-2026-10-16-2");
        assert!(parsed[0].1.produced_by.is_none(), "旧记录没有签名只能按不匹配处理");
    }

    #[test]
    fn summary_state_round_trips_through_json() {
        let state = AiSummaryState {
            entries: vec![AiSummaryEntry {
                turn_id: "u1".to_string(),
                at: 100,
                line: "- 用户：问题 → 助手：结论".to_string(),
            }],
            omitted_lines: 2,
            covered_turn_ids: vec!["u1".to_string()],
        };
        let text = serde_json::to_string(&state).unwrap();
        let restored: AiSummaryState = serde_json::from_str(&text).unwrap();
        assert_eq!(restored.entries.len(), 1);
        assert_eq!(restored.entries[0].turn_id, "u1");
        assert_eq!(restored.omitted_lines, 2);
    }

    struct TestRoot {
        root: PathBuf,
    }

    impl TestRoot {
        fn install() -> Self {
            let counter = SESSION_ID_COUNTER.fetch_add(1, Ordering::Relaxed);
            let root = std::env::temp_dir()
                .join(format!("lightc-session-test-{}-{}", std::process::id(), counter))
                .join("ai")
                .join("sessions");
            fs::create_dir_all(&root).unwrap();
            *TEST_SESSIONS_ROOT.write().unwrap() = Some(root.clone());
            Self { root }
        }
    }

    impl Drop for TestRoot {
        fn drop(&mut self) {
            *TEST_SESSIONS_ROOT.write().unwrap() = None;
            if let Some(base) = self.root.parent().and_then(|path| path.parent()) {
                let _ = fs::remove_dir_all(base);
            }
        }
    }

    fn test_message(id: &str, role: &str, content: &str, at: i64) -> AiSessionMessage {
        AiSessionMessage {
            id: id.to_string(),
            role: role.to_string(),
            content: content.to_string(),
            images: Vec::new(),
            documents: Vec::new(),
            at,
            reasoning_content: None,
            local_tool_output: false,
            produced_by: None,
        }
    }

    #[test]
    fn cursor_pages_cover_every_message_and_retry_truncates_disk_and_summary() {
        let _root = TestRoot::install();
        let module = "paging-test";
        append_message(module, "2026-01-01", test_message("m1", "user", "一", 1)).unwrap();
        append_message(module, "2026-01-01", test_message("m2", "assistant", "二", 2)).unwrap();
        append_message(module, "2026-01-02", test_message("m3", "user", "三", 3)).unwrap();
        append_message(module, "2026-01-02", test_message("m4", "assistant", "四", 4)).unwrap();
        append_message(module, "2026-01-03", test_message("m5", "user", "五", 5)).unwrap();

        let mut ids = Vec::new();
        let mut cursor = None;
        loop {
            let page = load_session_page(module, cursor, 2).unwrap();
            let page_ids: Vec<String> = page.messages.iter().map(|message| message.id.clone()).collect();
            ids = [page_ids, ids].concat();
            if !page.has_more {
                assert!(page.next_cursor.is_none());
                break;
            }
            cursor = page.next_cursor;
        }
        assert_eq!(ids, vec!["m1", "m2", "m3", "m4", "m5"]);

        let summary = AiSummaryState {
            entries: vec![AiSummaryEntry {
                turn_id: "m1".to_string(),
                at: 1,
                line: "- 用户：一".to_string(),
            }],
            omitted_lines: 0,
            covered_turn_ids: vec!["m1".to_string()],
        };
        save_summary(module, &summary).unwrap();
        assert_eq!(load_summary(module).unwrap().unwrap().entries.len(), 1);

        truncate_from(module, "m3", None).unwrap();
        assert_eq!(
            load_session(module, "2026-01-01")
                .unwrap()
                .iter()
                .map(|message| message.id.as_str())
                .collect::<Vec<_>>(),
            vec!["m1", "m2"]
        );
        assert!(load_session(module, "2026-01-02").unwrap().is_empty());
        assert!(load_session(module, "2026-01-03").unwrap().is_empty());
        assert!(load_summary(module).unwrap().is_none(), "截断后摘要缓存必须删除");

        // 用户消息落盘失败（id 不在磁盘）时，按时间截断它之后已写入的助手消息。
        append_message(module, "2026-01-04", test_message("orphan-assistant", "assistant", "孤儿", 500)).unwrap();
        assert_eq!(truncate_from(module, "missing-user-id", Some(499)).unwrap(), 1);
        assert!(load_session(module, "2026-01-04").unwrap().is_empty());
        // 磁盘上连它之后的消息都没有：无需报错，重试可以继续。
        assert_eq!(truncate_from(module, "missing-user-id", Some(499)).unwrap(), 0);

        clear_all_sessions(module).unwrap();
        assert!(load_session_page(module, None, 2).unwrap().messages.is_empty());
    }
}
