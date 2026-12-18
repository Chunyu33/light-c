// ============================================================================
// AI 助手命令
//
// 这一层只做三件事：整形参数、调用 ai 模块、把错误转成可展示的字符串。
// 真正的业务逻辑都在 src/ai/ 下，不要写在这里。
// ============================================================================

use crate::ai::{
    AiChatReply, AiChatRequest, AiProfile, AiProviderPreset, AiPublicConfig, AiSessionMessage,
};

/// 返回内置服务商预设，供设置页渲染下拉框。
#[tauri::command]
pub fn list_ai_providers() -> Vec<AiProviderPreset> {
    crate::ai::list_providers()
}

/// 读取当前 AI 配置。**密钥以掩码返回**，原文永远不出后端。
#[tauri::command]
pub fn get_ai_config() -> AiPublicConfig {
    crate::ai::read_public_config()
}

/// 保存 AI 配置。
///
/// 约定：前端传来的 apiKey 为空字符串时表示"不改动已保存的密钥" ——
/// 否则用户每次只想换个模型，都得把密钥重新粘贴一遍。
#[tauri::command]
pub fn save_ai_profile(profile: AiProfile) -> Result<AiPublicConfig, String> {
    crate::ai::upsert_profile(profile)?;
    Ok(crate::ai::read_public_config())
}

/// 清除某份档案已保存的密钥（档案保留）。密钥泄露时用户必须能撤销它。
#[tauri::command]
pub fn clear_ai_profile_key(profile_id: String) -> Result<AiPublicConfig, String> {
    crate::ai::clear_profile_key(&profile_id)?;
    Ok(crate::ai::read_public_config())
}

/// 删除一份服务商档案。删掉的正好是当前档案时，后端会自动切到剩下的第一份。
#[tauri::command]
pub fn delete_ai_profile(profile_id: String) -> Result<AiPublicConfig, String> {
    crate::ai::delete_profile(&profile_id)?;
    Ok(crate::ai::read_public_config())
}

/// 切换当前使用的服务商档案。
#[tauri::command]
pub fn set_active_ai_profile(profile_id: String) -> Result<AiPublicConfig, String> {
    crate::ai::set_active_profile(&profile_id)?;
    Ok(crate::ai::read_public_config())
}

/// 设置 AI 数据目录（全局，不属于任何服务商 —— 换服务商不该把聊天记录搬走）。
#[tauri::command]
pub fn set_ai_data_dir(data_dir: String) -> Result<AiPublicConfig, String> {
    crate::ai::set_data_dir(data_dir)?;
    Ok(crate::ai::read_public_config())
}

/// 更新对话行为选项（工具轮次 + 是否允许读取本机文件）。两个值原子写入，避免半更新。
#[tauri::command]
pub fn set_ai_options(
    max_tool_rounds: u32,
    allow_file_read: bool,
    allowed_file_roots: Vec<String>,
    context_window_tokens: u32,
) -> Result<AiPublicConfig, String> {
    crate::ai::update_options(
        max_tool_rounds,
        allow_file_read,
        allowed_file_roots,
        context_window_tokens,
    )?;
    Ok(crate::ai::read_public_config())
}

/// 测试连通性：能成功拉到模型列表，说明地址、密钥、网络三者都通了。
#[tauri::command]
pub async fn test_ai_connection() -> Result<Vec<String>, String> {
    let models = crate::ai::fetch_models().await?;
    // 拉到了就缓存：设置页与面板都要显示"有哪些模型可选"，
    // 不能只让它在这一次会话里可见。缓存失败不影响本次测试的成功结论。
    if let Err(error) = crate::ai::cache_fetched_models(models.clone()) {
        log::warn!("缓存模型列表失败: {}", error);
    }
    Ok(models)
}

/// 发一次对话（非流式）。
/// 流式版本见 ai_chat_stream；非流式保留下来，便于排查"是不是流式解析的问题"。
#[tauri::command]
pub async fn ai_chat(request: AiChatRequest) -> Result<AiChatReply, String> {
    crate::ai::chat_once(request).await
}

/// 流式增量的推送数据体。
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStreamDelta {
    /// 与发起请求时传入的一致；前端据此过滤（同一时刻只允许一个流，加上更稳妥）
    pub stream_id: String,
    pub text: String,
}

/// 流式思考的增量片段：还没出正文时推给前端展示（不入库）。
///
/// 与 `AiStreamDelta` 分开事件：展示层需要把两者放在不同区域（思考块 / 正文气泡）。
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStreamReasoning {
    /// 与发起请求时传入的一致；前端据此过滤
    pub stream_id: String,
    /// 本片段新增的思考内容（不是累积全文）
    pub text: String,
}

/// 流活动心跳：这一段收到了服务端数据、但没有正文增量（思考模式的思维链、
/// 流式工具参数分片等）。前端据此刷新看门狗，长思考不会被误判成卡死。
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStreamActivity {
    pub stream_id: String,
}

/// 保存一张对话里的图片附件，返回文件名（前端把它写进会话记录）。
#[tauri::command]
pub fn save_ai_attachment(data_base64: String, media_type: String) -> Result<String, String> {
    crate::ai::save_attachment(&data_base64, &media_type)
}

/// 读回一张附件，返回可直接放进 <img src> 的 data URL；文件不在时返回空串。
#[tauri::command]
pub fn read_ai_attachment(name: String) -> Result<String, String> {
    crate::ai::read_attachment(&name)
}

/// 原生对话框选回的一项附件：图片带 dataUrl，文本类文档带已解码的 text。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiPickedAttachment {
    pub name: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub truncated: Option<bool>,
}

/// 原生附件选择结果：`total` 是选中的总数（可能大于实际读回的 items）。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiPickedAttachments {
    pub items: Vec<AiPickedAttachment>,
    pub total: usize,
}

/// 打开系统附件选择框：图片读成 data URL，文本类文档解码成文本；最多取回 `max_files` 项。
///
/// 为什么不用 `<input type="file">`：WebView2 在部分运行环境（如管理员提权）下
/// 点击不弹系统选择框，改走 Tauri 原生对话框 + 后端读文件，前端只收结果。
#[tauri::command]
pub async fn pick_ai_attachments(
    app: tauri::AppHandle,
    max_files: usize,
) -> Result<AiPickedAttachments, String> {
    use tauri_plugin_dialog::DialogExt;

    if max_files == 0 {
        return Ok(AiPickedAttachments { items: Vec::new(), total: 0 });
    }
    let extensions: Vec<&str> = crate::ai::PICK_IMAGE_EXTENSIONS
        .iter()
        .chain(crate::ai::PICK_DOCUMENT_EXTENSIONS.iter())
        .copied()
        .collect();
    let selected = app
        .dialog()
        .file()
        .set_title("选择图片或文本类文档")
        .add_filter("图片与文本类文档", &extensions)
        .blocking_pick_files();
    let Some(files) = selected else {
        return Ok(AiPickedAttachments { items: Vec::new(), total: 0 });
    };
    let total = files.len();
    let mut items = Vec::with_capacity(total.min(max_files));
    for file in files.into_iter().take(max_files) {
        let path = file
            .into_path()
            .map_err(|error| format!("无法读取所选文件：{}", error))?;
        let name = path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("attachment")
            .to_string();
        let extension = path
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| value.to_ascii_lowercase())
            .unwrap_or_default();
        if crate::ai::PICK_IMAGE_EXTENSIONS.contains(&extension.as_str()) {
            let (media_type, data_url) = crate::ai::read_picked_image(&path)?;
            items.push(AiPickedAttachment {
                name,
                kind: "image".to_string(),
                media_type: Some(media_type),
                data_url: Some(data_url),
                text: None,
                truncated: None,
            });
        } else if crate::ai::PICK_DOCUMENT_EXTENSIONS.contains(&extension.as_str()) {
            let (text, truncated) = crate::ai::read_picked_document(&path)?;
            items.push(AiPickedAttachment {
                name,
                kind: "document".to_string(),
                media_type: None,
                data_url: None,
                text: Some(text),
                truncated: Some(truncated),
            });
        } else {
            return Err(format!("暂不支持该附件类型：{}", name));
        }
    }
    Ok(AiPickedAttachments { items, total })
}

/// 追加一条会话消息。
/// 模块 id 与日期由前端给出（后端不为此引入日期库），语义与安全校验在 ai::session 里。
#[tauri::command]
pub fn append_ai_session_message(
    module_id: String,
    date: String,
    message: AiSessionMessage,
) -> Result<(), String> {
    crate::ai::append_message(&module_id, &date, message)
}

/// 清空某模块某天的会话历史（界面的「清空对话」）。
/// 只删当天的文件：更早的历史留给'按日期清理'，不做隐式的大范围删除。
#[tauri::command]
pub fn clear_ai_session(module_id: String, date: String) -> Result<(), String> {
    crate::ai::clear_session(&module_id, &date)
}

/// 读取某模块某天的会话历史。文件不存在返回空列表（"还没有历史"是正常状态）。
#[tauri::command]
pub fn load_ai_session(module_id: String, date: String) -> Result<Vec<AiSessionMessage>, String> {
    crate::ai::load_session(&module_id, &date)
}

/// 按范围读取历史：从 `end_date` 往前读，攒够 `max_messages` 条就停。
///
/// 界面打开时用它加载"最近 N 条"（跨天），「加载更早」也走它 ——
/// 单次条数在 `ai::session` 里夹了上限，**从源头防止一次读爆**。
#[tauri::command]
pub fn load_ai_session_range(
    module_id: String,
    end_date: String,
    max_messages: usize,
) -> Result<crate::ai::AiSessionPage, String> {
    crate::ai::load_session_range(&module_id, &end_date, max_messages)
}

/// 清空某模块**所有日期**的会话（界面的「清空对话」，前端已做二次确认）。
///
/// 与上面的 `clear_ai_session`（只删一天）的区别：历史现在是跨天加载的，
/// 只删当天会出现"清空了、昨天的又回来了"，所以「清空对话」走这一个。
#[tauri::command]
pub fn clear_ai_module_session(module_id: String) -> Result<(), String> {
    crate::ai::clear_all_sessions(&module_id)
}

/// 游标分页加载历史：不按整天截断，单日消息再多也能逐页完整翻到。
#[tauri::command]
pub fn load_ai_session_page(
    module_id: String,
    cursor: Option<String>,
    max_messages: usize,
) -> Result<crate::ai::AiSessionCursorPage, String> {
    crate::ai::load_session_page(&module_id, cursor, max_messages)
}

/// 重试时从目标消息起截断磁盘历史（目标及其后的内容都删除）。
#[tauri::command]
pub fn truncate_ai_session_from(
    module_id: String,
    target_id: String,
    target_at: Option<i64>,
) -> Result<usize, String> {
    crate::ai::truncate_from(&module_id, &target_id, target_at)
}

/// 读取滚动摘要的持久化状态（不存在或损坏时返回 None，由前端重建）。
#[tauri::command]
pub fn load_ai_summary(module_id: String) -> Result<Option<crate::ai::AiSummaryState>, String> {
    crate::ai::load_summary(&module_id)
}

/// 保存滚动摘要状态。派生的缓存，失败只影响重启后的连续性，不阻塞本轮对话。
#[tauri::command]
pub fn save_ai_summary(
    module_id: String,
    summary: crate::ai::AiSummaryState,
) -> Result<(), String> {
    crate::ai::save_summary(&module_id, &summary)
}

/// 流式对话：增量通过事件推送，命令最终返回完整正文。
///
/// 为什么用事件而不是"返回值就是流"：Tauri 命令只能返回一次性结果，
/// 要"边生成边显示"就必须在生成过程中主动往前端推。
/// 命令返回的完整正文还能兜底 —— 即使前端漏掉了事件，也不会丢内容。
#[tauri::command]
pub async fn ai_chat_stream(
    app: tauri::AppHandle,
    registry: tauri::State<'_, crate::ai::StreamRegistry>,
    request: AiChatRequest,
    stream_id: String,
) -> Result<AiChatReply, String> {
    use tauri::Emitter;

    // 先登记取消信号并把守卫留在本函数作用域：命令返回（成功/失败/取消）时 Drop 自动注销。
    // 前端点「停止」时通过 `cancel_ai_stream` 查找同一个 stream_id 发取消。
    let registration = registry.register(stream_id.clone());
    let cancel = registration.token();

    let emitter = app.clone();
    let event_stream_id = stream_id.clone();
    let activity_emitter = app.clone();
    let activity_stream_id = stream_id.clone();
    let reasoning_emitter = app.clone();
    let reasoning_stream_id = stream_id;
    crate::ai::chat_stream(
        request,
        &cancel,
        move |delta: &str| {
            // 事件发送失败不作为致命错误：命令的返回值里还有完整正文
            let _ = emitter.emit(
                "ai-stream-delta",
                AiStreamDelta {
                    stream_id: event_stream_id.clone(),
                    text: delta.to_string(),
                },
            );
        },
        move || {
            // 活动心跳同样只是辅助信号：发不出去不影响本轮最终返回值
            let _ = activity_emitter.emit(
                "ai-stream-activity",
                AiStreamActivity {
                    stream_id: activity_stream_id.clone(),
                },
            );
        },
        move |fragment: &str| {
            // 思考片段同样只是展示信号：最终思维链随命令返回值回传
            let _ = reasoning_emitter.emit(
                "ai-stream-reasoning",
                AiStreamReasoning {
                    stream_id: reasoning_stream_id.clone(),
                    text: fragment.to_string(),
                },
            );
        },
    )
    .await
}

/// 停止正在进行的流式对话（前端「停止生成」按钮）。
///
/// 幂等：流已经结束或 id 不存在时直接忽略。取消后 `ai_chat_stream`
/// 会在下一块数据前退出并返回 `STREAM_CANCELLED_MESSAGE`，前端不把它当错误展示。
#[tauri::command]
pub fn cancel_ai_stream(
    registry: tauri::State<'_, crate::ai::StreamRegistry>,
    stream_id: String,
) {
    // 返回值未命中也不报错：通常只是流刚好自然结束了
    let _ = registry.cancel(&stream_id);
}
