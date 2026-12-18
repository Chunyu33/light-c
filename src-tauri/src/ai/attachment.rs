// ============================================================================
// AI 对话里的图片附件：落盘与回读
//
// 存放位置：{AI 数据目录}/attachments/{name}.jpg
//
// **为什么不把 base64 写进会话文件**：一张压缩后的截图仍有 200~400KB，
// base64 还要再大 1/3；会话 jsonl 是逐条追加的文本，塞进去会让文件迅速膨胀，
// 而且每次读历史都要把它们全部解析出来。改成"图片存文件、记录存文件名"之后：
//   - 会话文件仍然很小、可读、可 grep；
//   - 图片能用系统看图工具直接打开（用户想留存也方便）；
//   - 界面上按需读回来显示缩略图与预览。
//
// 文件名是唯一入参，**必须校验**：它会被拼进路径，否则 `..\\` 就能写到目录外。
// 自己生成的名字天然满足 `[a-z0-9_-]`，回读时也按同一规则卡一遍。
// ============================================================================

use std::fs;
use std::path::{Path, PathBuf};

/// 单张附件的上限（压缩后通常 200~400KB，这里留足余量）。
/// 超过说明前端没压缩或数据异常，直接拒绝，避免写坏磁盘。
const MAX_ATTACHMENT_BYTES: usize = 8 * 1024 * 1024;

fn attachments_dir() -> PathBuf {
    super::config::resolve_data_dir().join("attachments")
}

/// 文件名只允许小写字母、数字、连字符与下划线 —— 生成时满足，回读时也要卡住。
fn is_safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 96
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_' || c == '.')
        // 单独挡一下 `..`：点号本身允许（扩展名要用），但不能是路径片段
        && !name.contains("..")
}

fn attachment_path(name: &str) -> Result<PathBuf, String> {
    if !is_safe_name(name) {
        return Err(format!("非法的附件名: {}", name));
    }
    Ok(attachments_dir().join(name))
}

/// 保存一张附件，返回可用于回读的文件名。前端把这个名字写进会话记录。
pub fn save_attachment(data_base64: &str, media_type: &str) -> Result<String, String> {
    // 统一按 jpeg 落盘：前端压缩后就是 jpeg，这里再兜一层，避免奇怪的后缀进文件名
    let _ = media_type;
    let bytes = base64_decode(data_base64)?;
    if bytes.len() > MAX_ATTACHMENT_BYTES {
        return Err(format!("附件过大（{} 字节）", bytes.len()));
    }

    let directory = attachments_dir();
    fs::create_dir_all(&directory)
        .map_err(|error| format!("创建附件目录失败 {}: {}", directory.display(), error))?;

    // 用时间戳 + 进程内计数避免重名；不引第三方 uuid，够用
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let name = format!("ai-attach-{}-{}.jpg", stamp, next_sequence());

    let path = attachment_path(&name)?;
    fs::write(&path, bytes).map_err(|error| format!("写入附件失败 {}: {}", path.display(), error))?;
    Ok(name)
}

/// 读回一张附件，返回可直接放进 `<img src>` 的 data URL。
/// 文件不存在时返回空串（历史里的图可能被清理过，界面按"没有图"处理即可）。
pub fn read_attachment(name: &str) -> Result<String, String> {
    let path = attachment_path(name)?;
    if !path.is_file() {
        return Ok(String::new());
    }
    let bytes = fs::read(&path).map_err(|error| format!("读取附件失败 {}: {}", path.display(), error))?;
    Ok(format!("data:image/jpeg;base64,{}", base64_encode(&bytes)))
}

/// 原生选图对话框接受的扩展名（传给 dialog 插件的过滤器）。
pub const PICK_IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "bmp", "gif"];
/// 原生附件对话框接受的文本类文档扩展名。复杂二进制文档（PDF/Office）不在这里，
/// 避免为了直接附件再引入文档解析依赖；它们仍可通过本机文件只读工具了解元信息。
pub const PICK_DOCUMENT_EXTENSIONS: &[&str] = &[
    "txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "xml", "yaml", "yml", "toml", "ini",
    "log", "html", "htm", "cfg", "conf", "rs", "ts", "tsx", "js", "jsx", "py", "java", "c", "h",
    "cpp", "go", "cs", "sql", "sh", "bat", "ps1",
];
/// 单篇文档随消息附带的最大字符数；过长只附前一部分并明确告知。
const MAX_DOCUMENT_CHARS: usize = 8000;
const MAX_DOCUMENT_SOURCE_BYTES: u64 = 2 * 1024 * 1024;

/// 单张原图上限，与前端 `imageAttach.ts` 的 `MAX_SOURCE_BYTES` 保持一致。
const MAX_SOURCE_BYTES: u64 = 20 * 1024 * 1024;

/// 扩展名 → MIME：前端要用 `File.type` 过滤 `image/*`，压缩前需要准确类型。
fn image_media_type(extension: &str) -> Option<&'static str> {
    match extension {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

/// 读取用户通过**原生对话框**选中的图片，返回 (MIME, data URL)。
///
/// 为什么由后端读：WebView2 的 `<input type="file">` 在某些运行环境（如提权）
/// 不弹选择框，改走 Tauri 原生对话框后前端只拿到路径；前端没有文件系统权限，
/// 由这里校验扩展名/体积后读成 data URL 交回去，前端再走同一套压缩逻辑。
pub fn read_picked_image(path: &Path) -> Result<(String, String), String> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    let media_type = image_media_type(&extension).ok_or_else(|| {
        let shown = if extension.is_empty() { "未知" } else { extension.as_str() };
        format!("不支持的图片格式：{}", shown)
    })?;
    let metadata = fs::metadata(path)
        .map_err(|error| format!("读取图片失败 {}: {}", path.display(), error))?;
    if metadata.len() > MAX_SOURCE_BYTES {
        return Err("图片太大，请先裁剪或压缩后再试".to_string());
    }
    let bytes = fs::read(path)
        .map_err(|error| format!("读取图片失败 {}: {}", path.display(), error))?;
    Ok((media_type.to_string(), format!("data:{};base64,{}", media_type, base64_encode(&bytes))))
}

fn is_document_extension(extension: &str) -> bool {
    PICK_DOCUMENT_EXTENSIONS.contains(&extension)
}

fn truncate_document_text(text: String) -> (String, bool) {
    if text.chars().count() <= MAX_DOCUMENT_CHARS {
        return (text, false);
    }
    let prefix: String = text.chars().take(MAX_DOCUMENT_CHARS).collect();
    (
        format!(
            "{}\n\n（文档内容过长，仅附带前 {} 字）",
            prefix, MAX_DOCUMENT_CHARS
        ),
        true,
    )
}

/// 读取用户通过原生对话框选中的文本类文档，返回 (文本, 是否截断)。
/// 复用本机文件工具的解码能力（UTF-8 / UTF-16 BOM / GBK）；不支持 PDF/Office 等二进制格式。
pub fn read_picked_document(path: &Path) -> Result<(String, bool), String> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    if !is_document_extension(&extension) {
        return Err("暂不支持该文档类型（目前支持 TXT、Markdown、CSV、JSON、代码等文本类文档）".to_string());
    }
    let metadata = fs::metadata(path)
        .map_err(|error| format!("读取文档失败 {}: {}", path.display(), error))?;
    if metadata.len() > MAX_DOCUMENT_SOURCE_BYTES {
        return Err("文档太大，超过可读取的上限（2 MB）".to_string());
    }
    let bytes = fs::read(path)
        .map_err(|error| format!("读取文档失败 {}: {}", path.display(), error))?;
    let Some(text) = crate::ai::file_tools::decode_text(&bytes) else {
        return Err("该文档不是可读取的文本格式，无法作为附件发送".to_string());
    };
    Ok(truncate_document_text(text))
}

// --- 极小的 base64：只为附件服务，不引依赖 ---

const BASE64_TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    let cleaned: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace() && *b != b'=')
        .collect();
    let mut out = Vec::with_capacity(cleaned.len() * 3 / 4);
    let mut buffer = 0u32;
    let mut bits = 0u32;
    for byte in cleaned {
        let value = BASE64_TABLE
            .iter()
            .position(|c| *c == byte)
            .ok_or_else(|| "base64 内容非法".to_string())? as u32;
        buffer = (buffer << 6) | value;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buffer >> bits) as u8);
        }
    }
    Ok(out)
}

fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(BASE64_TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(BASE64_TABLE[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            BASE64_TABLE[((triple >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            BASE64_TABLE[(triple & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

/// 进程内自增序号：同一毫秒内连存两张也不会重名。
fn next_sequence() -> u64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    COUNTER.fetch_add(1, Ordering::Relaxed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_path_traversal_in_names() {
        assert!(!is_safe_name("../../windows"));
        assert!(!is_safe_name("a/b.jpg"));
        assert!(!is_safe_name("a\\b.jpg"));
        assert!(!is_safe_name(""));
        assert!(is_safe_name("ai-attach-1760000000000-0.jpg"));
    }

    #[test]
    fn maps_picked_image_extensions_to_mime() {
        assert_eq!(image_media_type("png"), Some("image/png"));
        assert_eq!(image_media_type("jpg"), Some("image/jpeg"));
        assert_eq!(image_media_type("jpeg"), Some("image/jpeg"));
        assert_eq!(image_media_type("webp"), Some("image/webp"));
        // 未列出的格式必须拒绝，不能悄悄当 jpeg 交给前端
        assert_eq!(image_media_type("svg"), None);
        assert_eq!(image_media_type(""), None);
    }

    #[test]
    fn base64_round_trips() {
        // 长度 1/2/3 的边界都要对（补 = 的位置不同）
        for raw in [b"a".as_slice(), b"ab".as_slice(), b"abc".as_slice(), b"abcd".as_slice()] {
            let encoded = base64_encode(raw);
            assert_eq!(base64_decode(&encoded).unwrap(), raw, "编码 {}", encoded);
        }
    }

    #[test]
    fn document_extensions_are_limited_to_text_like_types() {
        assert!(is_document_extension("md"));
        assert!(is_document_extension("csv"));
        assert!(!is_document_extension("pdf"));
        assert!(!is_document_extension("docx"));
        assert!(!is_document_extension("exe"));
    }

    #[test]
    fn long_document_text_is_truncated_with_notice() {
        let (short, truncated) = truncate_document_text("hello".to_string());
        assert_eq!(short, "hello");
        assert!(!truncated);
        let (long, truncated) = truncate_document_text("字".repeat(MAX_DOCUMENT_CHARS + 10));
        assert!(truncated);
        assert!(long.starts_with(&"字".repeat(MAX_DOCUMENT_CHARS)));
        assert!(long.contains("仅附带前 8000 字"));
    }
}
