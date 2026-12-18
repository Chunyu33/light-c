// ============================================================================
// AI 只读文件工具命令
//
// 前端只有在用户打开「允许 AI 读取本机文件」后才会声明这两个工具；
// 但这里仍然自己查一次开关 —— 命令是安全边界，不能只依赖前端不声明。
// 文件 I/O 丢进 spawn_blocking，不阻塞界面线程。
// ============================================================================

use crate::ai::{DirectoryListing, FileToolError, ReadFileResult};

/// 开关关闭时统一返回的错误：前端映射成"文件读取未开启"的提示。
fn disabled_error() -> FileToolError {
    FileToolError {
        code: "disabled".to_string(),
        detail: "未开启「允许 AI 读取本机文件」".to_string(),
    }
}

fn blocked_error(error: impl std::fmt::Display) -> FileToolError {
    FileToolError {
        code: "ioError".to_string(),
        detail: error.to_string(),
    }
}

/// 单层列出目录。只返回名称与元信息，不读取内容、不递归。
#[tauri::command]
pub async fn ai_list_directory(
    path: String,
    limit: Option<u32>,
) -> Result<DirectoryListing, FileToolError> {
    if !crate::ai::is_file_read_allowed() {
        return Err(disabled_error());
    }
    // 路径校验必须在命令层完成：提示词里写“别读范围外”只是软约束，
    // 前端也会把用户授权目录交给模型，但真正的边界是这里按真实路径判断。
    let resolved = crate::ai::authorize_file_path(&path, &crate::ai::allowed_file_roots())?;
    tokio::task::spawn_blocking(move || crate::ai::list_directory_resolved(&resolved, limit))
        .await
        .map_err(blocked_error)?
}

/// 只读打开一个文件。文本按行分页返回；图片/文档/二进制只给元信息。
#[tauri::command]
pub async fn ai_read_file(
    path: String,
    start_line: Option<u32>,
    max_lines: Option<u32>,
) -> Result<ReadFileResult, FileToolError> {
    if !crate::ai::is_file_read_allowed() {
        return Err(disabled_error());
    }
    let resolved = crate::ai::authorize_file_path(&path, &crate::ai::allowed_file_roots())?;
    tokio::task::spawn_blocking(move || crate::ai::read_file_resolved(&resolved, start_line, max_lines))
        .await
        .map_err(blocked_error)?
}
