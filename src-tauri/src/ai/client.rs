// ============================================================================
// AI 客户端：发一次对话、拉模型列表
//
// 两种协议在这里归一 —— 上层只提交 AiChatRequest，不关心底层是 DeepSeek 还是
// Claude。鉴权头、请求体形状、响应解析、超时都集中在本文件，
// 避免这些细节散落到命令层或配置层。
// ============================================================================

use super::config::read_config;
use super::presets::{find_preset, AiProtocol};
use super::stream::StreamDecoder;
use super::stream_cancel::{CancelToken, STREAM_CANCELLED_MESSAGE};
use super::tools::{
    anthropic_tools, extract_inline_tool_calls, has_inline_tool_markup, openai_tools,
    parse_tool_calls, AiToolCall, TOOL_LIST_DIRECTORY, TOOL_READ_FILE, TOOL_READ_ITEM_DETAIL,
    TOOL_READ_ITEMS, TOOL_SUGGEST_CLEANUP,
};
use serde::{Deserialize, Serialize};
use std::time::Duration;
/// 对话超时：LLM 首字延迟可能较久，给宽松一些。
const CHAT_TIMEOUT_SECS: u64 = 60;
/// 拉模型列表是轻量请求，超时收紧，避免设置页"测试连接"卡太久。
const MODELS_TIMEOUT_SECS: u64 = 20;
/// 流式对话的整段超时（兜底上限）。reqwest 的 timeout 覆盖"直到响应体读完"，
/// 用对话那 60 秒会把长回答从中间切断，所以流式单独放宽。
/// ⚠️ 真正判断"卡住"的是下面的**空闲超时**，这里只是防止连接永不结束。
const STREAM_TIMEOUT_SECS: u64 = 600;
/// 流式的**空闲超时**：这么久没有收到任何新数据就判定卡住并断开。
/// 30 秒足够覆盖服务商的首字延迟（推理模型偶尔要十几秒），又不会让用户干等。
const STREAM_IDLE_TIMEOUT_SECS: u64 = 30;
/// 上面那个值的 Duration 形式（循环里每次都要用，不必反复转）
const STREAM_IDLE_TIMEOUT: Duration = Duration::from_secs(STREAM_IDLE_TIMEOUT_SECS);
/// Anthropic 要求显式给 max_tokens，这里给一个够用的默认值。
///
/// ⚠️ 不能给太大：超过模型自己的输出上限会被直接拒（不同 Claude 型号上限不同，
/// 小模型只到 4096）。取 4096 是所有在役 Claude 型号都接受的值 ——
/// 原来的 2048 太紧，助手一次回答带上一页明细就会被截断。
const ANTHROPIC_MAX_TOKENS: u32 = 4096;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatMessage {
    pub role: String,
    pub content: String,
    /// 图片附件。为空时按纯文本发送 —— **与加入此功能之前的请求完全一致**。
    ///
    /// 为什么不把 base64 直接塞进 content：两种协议都要求图文**分开作为分片**，
    /// 而且前端还要显示缩略图、落盘时替换成占位符，分开处理反而更简单。
    #[serde(default)]
    pub images: Vec<AiImage>,
    /// 思考模式下的思维链。**必须原样回传**给 OpenAI 兼容服务端。
    ///
    /// DeepSeek 规定：请求带 `tools` 时，中间那轮 assistant 的 reasoning_content
    /// 要在后续所有请求里完整回传，不回传直接 400
    ///（"The reasoning_content in the thinking mode must be passed back to the API"）。
    /// 只对 assistant 消息有意义 —— 前端从 `AiChatReply` 拿到后原样带回来。
    #[serde(default)]
    pub reasoning_content: Option<String>,
}

/// 一条消息里的图片附件。前端负责**先压缩再传** ——
/// 原图 base64 会让每一轮请求都膨胀好几 MB（历史每轮都要重发）。
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiImage {
    /// 例如 image/jpeg
    pub media_type: String,
    /// 不带 `data:` 前缀的纯 base64
    pub data_base64: String,
}

/// OpenAI 兼容协议的内容分片：纯文本时直接用字符串，带图时用 `image_url` 分片。
fn build_openai_content(message: &AiChatMessage) -> serde_json::Value {
    if message.images.is_empty() {
        return serde_json::json!(message.content);
    }
    let mut parts: Vec<serde_json::Value> = Vec::new();
    if !message.content.trim().is_empty() {
        parts.push(serde_json::json!({ "type": "text", "text": message.content }));
    }
    for image in &message.images {
        parts.push(serde_json::json!({
            "type": "image_url",
            "image_url": { "url": format!("data:{};base64,{}", image.media_type, image.data_base64) },
        }));
    }
    serde_json::json!(parts)
}

/// Anthropic 协议的内容分片：图片用 `source.base64`，不是 data URI。
fn build_anthropic_content(message: &AiChatMessage) -> serde_json::Value {
    if message.images.is_empty() {
        return serde_json::json!(message.content);
    }
    let mut parts: Vec<serde_json::Value> = Vec::new();
    if !message.content.trim().is_empty() {
        parts.push(serde_json::json!({ "type": "text", "text": message.content }));
    }
    for image in &message.images {
        parts.push(serde_json::json!({
            "type": "image",
            "source": {
                "type": "base64",
                "media_type": image.media_type,
                "data": image.data_base64,
            },
        }));
    }
    serde_json::json!(parts)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatRequest {
    pub messages: Vec<AiChatMessage>,
    /// 单次调用覆盖模型；不填则用设置里保存的
    #[serde(default)]
    pub model: Option<String>,
    /// 采样温度；不填用服务端默认
    #[serde(default)]
    pub temperature: Option<f32>,
    /// 本次允许使用的工具名。
    /// **由前端按「该模块登记了哪些动作」决定** —— 只分析不删除的模块不会传
    /// propose_delete，于是模型连这个工具都看不到，也就无从提议删除。
    #[serde(default)]
    pub tools: Vec<String>,
    /// 本次对话的会话 id。前端按模块生成，只在需要会话亲和的服务商那里变成请求头。
    #[serde(default)]
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatReply {
    pub content: String,
    pub model: String,
    /// 这一轮的思维链（思考模式下才有）。前端要把它存到下一条 assistant 消息上，
    /// 后续请求必须原样回传 —— 否则服务端 400。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_content: Option<String>,
    /// 模型请求调用的工具。有值时 content 通常为空 —— 它不是"回复"，而是一个动作意图。
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<AiToolCall>,
}

/// 拼接接口地址，容忍 base_url 带或不带结尾斜杠。
fn join_url(base_url: &str, path: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    let suffix = path.trim_start_matches('/');
    format!("{}/{}", trimmed, suffix)
}

/// 地址是否指向本机。
///
/// 只做字符串判断：`base_url` 是用户手填的，值不会带奇怪的结构；
/// 而引入 URL 解析只为这一处判断不划算。
fn is_local_endpoint(base_url: &str) -> bool {
    let lower = base_url.to_ascii_lowercase();
    lower.contains("127.0.0.1")
        || lower.contains("localhost")
        || lower.contains("[::1]")
        || lower.contains("://0.0.0.0")
}

fn http_client(timeout_secs: u64, base_url: &str) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        // 用自身客户端名而不是 reqwest 默认 UA：部分网关按 UA 校验客户端身份，
        // 通用 HTTP 库名容易被当成脚本流量（OpenCode Console 的文档也明确要求这一点）。
        .user_agent(format!("LightC/{}", env!("CARGO_PKG_VERSION")));

    // ⚠️ 本地推理必须绕过系统代理。
    // reqwest 默认会读取系统/环境变量代理，若用户开着 Clash 这类代理，
    // 发往 127.0.0.1:11434 的请求会被转给代理，代理返回 502 ——
    // 界面上显示"服务商暂时不可用"，但本地模型其实一个请求都没收到。
    // 云端请求保持原样，国内用户访问外部服务仍走代理。
    if is_local_endpoint(base_url) {
        builder = builder.no_proxy();
    }

    builder
        .build()
        .map_err(|error| format!("创建网络请求客户端失败: {}", error))
}

/// 取"当前生效"的连接信息：预设里的协议 + 配置里的地址/密钥/模型。
/// 地址留空时回落到预设默认值，用户只填密钥也能用。
/// 把档案里配置的"思考强度"挂到请求体上。
///
/// ⚠️ **无法自动探测哪些模型支持**：`/models` 只返回模型名，不含能力信息。
/// 所以做法是"用户设了才发"，并且只走 OpenAI 兼容协议 —— 那是国内多数服务商
/// 采用的字段名；Anthropic 的思考是 `thinking` 对象、形状完全不同，不在这里猜测。
///
/// 不支持的模型收到这个字段：有的直接忽略，有的会报错。后者会在界面上看到原文，
/// 用户把这一项改回"默认"即可 —— 这比替他猜要不要发要可靠。
fn attach_reasoning_effort(body: &mut serde_json::Value, protocol: AiProtocol) {
    if protocol != AiProtocol::OpenAi {
        return;
    }
    let Some(effort) = read_config()
        .active_profile()
        .map(|profile| profile.reasoning_effort.trim().to_string())
    else {
        return;
    };
    if effort.is_empty() {
        return;
    }
    body["reasoning_effort"] = serde_json::json!(effort);
}

fn resolve_connection() -> Result<(AiProtocol, String, String, String), String> {
    let stored = read_config();
    // 一切以"当前档案"为准：用户切了服务商，下一次调用就该换一套
    let profile = stored
        .active_profile()
        .ok_or_else(|| "还没有添加 AI 服务商，请到「设置 - AI 助手」里添加。".to_string())?;
    let preset = find_preset(&profile.provider_id);

    // 密钥允许为空：本地推理（Ollama / LM Studio / vLLM）本来就不需要鉴权。
    // 不再在这里拦截，改为"空就不发认证头"—— 云端服务商漏填会在 401 时给出更准确的提示。
    let api_key = profile.api_key.trim().to_string();

    let base_url = if profile.base_url.trim().is_empty() {
        preset.base_url.to_string()
    } else {
        profile.base_url.trim().to_string()
    };
    if base_url.is_empty() {
        return Err("还没有填写接口地址，请到「设置 - AI 助手」里填写。".to_string());
    }

    let model = if profile.model.trim().is_empty() {
        preset.default_model.to_string()
    } else {
        profile.model.trim().to_string()
    };

    Ok((preset.protocol, base_url, api_key, model))
}

// ---------------------------------------------------------------------------
// 请求体构造（抽成纯函数，便于单测；不依赖网络）
// ---------------------------------------------------------------------------

/// OpenAI 兼容协议：system 与 user/assistant 混在同一个 messages 数组里。
fn build_openai_body(request: &AiChatRequest, model: &str) -> serde_json::Value {
    let messages: Vec<serde_json::Value> = request
        .messages
        .iter()
        .map(|message| {
            let mut value = serde_json::json!({
                "role": message.role,
                "content": build_openai_content(message),
            });
            // 思考模式：带 tools 的请求必须把中间那轮 assistant 的 reasoning_content
            // 一起回传，不回传服务端直接 400（见 AiChatMessage.reasoning_content 的说明）。
            // 只往 assistant 上加 —— 塞到 user/system 上没有意义，也可能被服务端拒。
            if message.role == "assistant" {
                if let Some(reasoning) = message.reasoning_content.as_deref() {
                    if !reasoning.trim().is_empty() {
                        value["reasoning_content"] = serde_json::json!(reasoning);
                    }
                }
            }
            value
        })
        .collect();

    let mut body = serde_json::json!({
        "model": model,
        "messages": messages,
        "stream": false,
    });
    if let Some(temperature) = request.temperature {
        body["temperature"] = serde_json::json!(temperature);
    }
    body
}

/// Anthropic 协议：**system 不在 messages 里**，要提到顶层单独传；
/// 而且 max_tokens 是必填项。
fn build_anthropic_body(request: &AiChatRequest, model: &str) -> serde_json::Value {
    let mut system_parts: Vec<String> = Vec::new();
    let mut messages: Vec<serde_json::Value> = Vec::new();

    for message in &request.messages {
        if message.role == "system" {
            system_parts.push(message.content.clone());
            continue;
        }
        messages.push(serde_json::json!({
            "role": message.role,
            "content": build_anthropic_content(message),
        }));
    }

    let mut body = serde_json::json!({
        "model": model,
        "max_tokens": ANTHROPIC_MAX_TOKENS,
        "messages": messages,
    });
    if !system_parts.is_empty() {
        body["system"] = serde_json::json!(system_parts.join("\n\n"));
    }
    if let Some(temperature) = request.temperature {
        body["temperature"] = serde_json::json!(temperature);
    }
    body
}

// ---------------------------------------------------------------------------
// 响应解析（同样是纯函数）
// ---------------------------------------------------------------------------

/// OpenAI 兼容：choices[0].message.content
fn parse_openai_reply(value: &serde_json::Value) -> Option<String> {
    value
        .get("choices")?
        .get(0)?
        .get("message")?
        .get("content")?
        .as_str()
        .map(|text| text.to_string())
}

/// 非流式响应里的思维链。与流式那份（stream.rs）是同一个约束：必须回传，否则 400。
fn parse_openai_reasoning(value: &serde_json::Value) -> Option<String> {
    value
        .get("choices")?
        .get(0)?
        .get("message")?
        .get("reasoning_content")?
        .as_str()
        .map(|text| text.to_string())
}

/// Anthropic：content 是数组，取其中 type == "text" 的部分拼起来。
fn parse_anthropic_reply(value: &serde_json::Value) -> Option<String> {
    let blocks = value.get("content")?.as_array()?;
    let text: String = blocks
        .iter()
        .filter(|block| block.get("type").and_then(|t| t.as_str()) == Some("text"))
        .filter_map(|block| block.get("text").and_then(|t| t.as_str()))
        .collect::<Vec<_>>()
        .join("");
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

/// 模型列表：两种协议的返回都是 `{ "data": [ { "id": ... } ] }`，可以共用。
fn parse_model_ids(value: &serde_json::Value) -> Vec<String> {
    value
        .get("data")
        .and_then(|data| data.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get("id").and_then(|id| id.as_str()))
                .map(|id| id.to_string())
                .collect()
        })
        .unwrap_or_default()
}

/// 把服务端返回的错误体摘成人话，避免直接把一大坨 JSON 甩给用户。
/// `api_key_missing`：本次请求是否没有携带任何密钥。
/// 用来把"根本没填"和"填错了"分开说 —— 这两种情况用户要做的事完全不同。
fn describe_http_error(status: u16, body: &str, api_key_missing: bool) -> String {
    // 服务商返回的是一坨 JSON，直接把整段甩给用户等于没说。
    // 先把里面的 message 抠出来 —— 那句话通常才是真正有用的信息。
    let detail = extract_error_message(body);
    match status {
        // 没填密钥 + 401：多半是把云端服务商当成本地模型用了。
        // 不能只说"检查 Key 是否正确"，用户会去找一个根本不存在的 Key。
        401 | 403 if api_key_missing => format!(
            "这个服务商要求填写 API Key（{}）：本地模型可以留空，云端服务商需要到「设置 - AI 助手」里填写。{}",
            status, detail
        ),
        401 | 403 => format!("鉴权失败（{}），请检查 API Key 是否正确、是否已开通该模型。{}", status, detail),
        404 => format!("接口地址不对（404），请检查「接口地址」是否填成了正确的服务商地址。{}", detail),
        429 => format!("请求太频繁或额度不足（429）。{}", detail),
        // 5xx 是**服务商那边**的问题，不是本机也不是配置错了。
        // 说清楚这一点，用户才不会去反复改设置（实测 503 时错误原文就建议"换个服务商"）。
        500..=599 => format!(
            "服务商暂时不可用（{}），稍后重试通常就好；持续不行的话可以换一个服务商。{}",
            status, detail
        ),
        _ => format!("请求失败（{}）：{}", status, detail),
    }
}

/// 从错误响应里取出一句人能看懂的话。
///
/// 见到的形状不止一种：OpenAI 兼容是 `{"error":{"message":"..."}}`，
/// Anthropic 是 `{"error":{"type":"...","message":"..."}}`，
/// 也有直接 `{"message":"..."}` 的。取不到就退回原文（截断），**绝不返回空串** ——
/// 宁可给原始内容，也不能让用户只看到一句"请求失败"。
fn extract_error_message(body: &str) -> String {
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(body) {
        let error = value.get("error");
        // 形状一：{"error": {"message": "..."}}（OpenAI 兼容、Anthropic 都是这个）
        if let Some(text) = error
            .and_then(|item| item.get("message"))
            .and_then(|item| item.as_str())
        {
            if !text.trim().is_empty() {
                return text.trim().to_string();
            }
        }
        // 形状二：{"error": "..."}（少数服务商直接给字符串）
        if let Some(text) = error.and_then(|item| item.as_str()) {
            if !text.trim().is_empty() {
                return text.trim().to_string();
            }
        }
        // 形状三：{"message": "..."} / {"detail": "..."}
        for key in ["message", "detail"] {
            if let Some(text) = value.get(key).and_then(|item| item.as_str()) {
                if !text.trim().is_empty() {
                    return text.trim().to_string();
                }
            }
        }
        // 连 message 都没有（有些服务商只给 code），把 code 报出来便于排查
        if let Some(code) = error
            .and_then(|item| item.get("code"))
            .and_then(|item| item.as_str())
        {
            return format!("错误代码：{}", code);
        }
    }
    body.chars().take(200).collect()
}

// ---------------------------------------------------------------------------
// 流式与非流式共用的步骤
//
// 两条路径除了"怎么收响应"以外完全一样：构造请求体、发请求、收尾解析。
// 这三步以前各抄了一份 —— 后果是实打实的：加了"只交回本次声明过的工具"之后，
// 它只生效在流式那一份上。抄一份就多一处会忘记同步的地方。
// ---------------------------------------------------------------------------

/// 构造请求体：按协议选形状 + 挂上本次声明的工具 + 采样参数。
/// `streaming` 只影响 `stream` 字段，其余完全一致。
fn build_request_body(
    request: &AiChatRequest,
    protocol: AiProtocol,
    model: &str,
    streaming: bool,
) -> serde_json::Value {
    let mut body = match protocol {
        AiProtocol::OpenAi => build_openai_body(request, model),
        AiProtocol::Anthropic => build_anthropic_body(request, model),
    };
    if streaming {
        body["stream"] = serde_json::json!(true);
    }

    // 工具声明与"要不要流式"是两件独立的事：流式下工具参数会分片到达，
    // 由 stream.rs 按索引拼回去，所以照样声明，不必为了工具放弃流式。
    if !request.tools.is_empty() {
        let declarations = match protocol {
            AiProtocol::OpenAi => openai_tools(&request.tools),
            AiProtocol::Anthropic => anthropic_tools(&request.tools),
        };
        if !declarations.is_empty() {
            body["tools"] = serde_json::json!(declarations);
        }
    }

    attach_reasoning_effort(&mut body, protocol);
    body
}

/// 是否给这次请求带上 OpenCode Console 的会话头。
///
/// 只认 `opencode.ai` 及其子域：给别的服务商发陌生头没有意义，还可能被严格网关拒掉。
/// host 只取 scheme 之后、第一个路径分隔符之前的部分，避免 `opencode.ai.evil.com`
/// 这类后缀骗进白名单。
fn opencode_session_header<'a>(
    base_url: &str,
    session_id: Option<&'a str>,
) -> Option<(&'static str, &'a str)> {
    let id = session_id?.trim();
    if id.is_empty() {
        return None;
    }
    let host = base_url
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or(base_url)
        .split('/')
        .next()?
        .split(':')
        .next()?
        .to_ascii_lowercase();
    (host == "opencode.ai" || host.ends_with(".opencode.ai"))
        .then_some(("x-opencode-session", id))
}

/// 给请求加上鉴权头；密钥为空时**原样返回，不加任何认证头**。
///
/// 本地模型（Ollama、LM Studio、vLLM）不需要密钥，这是它们能跑通的前提。
/// 抽成函数是为了让两条调用路径（对话、拉模型）共用同一个判断，
/// 也便于单测直接验证"空密钥不产生 Authorization"。
fn apply_auth(
    request: reqwest::RequestBuilder,
    protocol: AiProtocol,
    api_key: &str,
) -> reqwest::RequestBuilder {
    if api_key.is_empty() {
        return request;
    }
    match protocol {
        AiProtocol::OpenAi => request.bearer_auth(api_key),
        AiProtocol::Anthropic => request.header("x-api-key", api_key),
    }
}

/// 按协议发对话请求：两种协议只有路径与鉴权头不同。
async fn send_chat_request(
    client: &reqwest::Client,
    protocol: AiProtocol,
    base_url: &str,
    api_key: &str,
    session_id: Option<&str>,
    body: &serde_json::Value,
) -> Result<reqwest::Response, String> {
    // match 只产 builder：会话头与请求体在两个协议上完全一样，没必要各写一份 .send()
    // 鉴权头统一走 apply_auth：空密钥不能发 `Authorization: Bearer `（空值），
    // 部分服务会把空 Bearer 当成错误凭据直接 401，比不发这个头更糟。
    let request = match protocol {
        AiProtocol::OpenAi => apply_auth(
            client.post(join_url(base_url, "/chat/completions")),
            protocol,
            api_key,
        ),
        AiProtocol::Anthropic => apply_auth(
            client
                .post(join_url(base_url, "/v1/messages"))
                .header("anthropic-version", "2023-06-01"),
            protocol,
            api_key,
        ),
    };
    let request = match opencode_session_header(base_url, session_id) {
        Some((name, value)) => request.header(name, value),
        None => request,
    };
    request
        .json(body)
        .send()
        .await
        .map_err(describe_request_error)
}

/// 错误信息里是否点名了 `reasoning_effort`。
///
/// 只在**点名**时才去掉它重试 —— 否则会把别的 400（模型名写错、余额不足）也重试一遍，
/// 白花一次请求，还把真正的错误盖住。
fn error_blames_reasoning_effort(error_text: &str) -> bool {
    error_text.to_ascii_lowercase().contains("reasoning_effort")
}

/// 把 reqwest 的错误连**底层原因**一起说出来。
///
/// ⚠️ reqwest 的 `Display` 只给一句 `error sending request for url (…)`，
/// 真正的原因（连接被重置 / 握手失败 / DNS / 超时）在 `source()` 链里 ——
/// 只打第一层，用户和排查的人都只能对着这句话猜（实测踩过）。
fn describe_request_error(error: reqwest::Error) -> String {
    let mut parts = vec![error.to_string()];
    let mut cause = std::error::Error::source(&error);
    while let Some(current) = cause {
        parts.push(current.to_string());
        cause = current.source();
    }
    format!("网络请求失败: {}", parts.join(" → "))
}

/// 发一次请求；**发送阶段的失败重试一次**。
///
/// 单次网络抖动（连接被重置、握手失败）不该让用户把问题重打一遍。
/// 发送失败时请求根本没到服务端，所以重试是安全的 —— 不会重复计费。
async fn send_chat_request_with_retry(
    client: &reqwest::Client,
    protocol: AiProtocol,
    base_url: &str,
    api_key: &str,
    session_id: Option<&str>,
    body: &serde_json::Value,
) -> Result<reqwest::Response, String> {
    match send_chat_request(client, protocol, base_url, api_key, session_id, body).await {
        Ok(response) => Ok(response),
        Err(first_error) => {
            log::info!("首次发送失败，重试一次：{}", first_error);
            // 重试必须用同一个会话 id：换值会把一次对话拆成两段
            send_chat_request(client, protocol, base_url, api_key, session_id, body).await
        }
    }
}

/// 发请求；如果服务端明确表示不认 `reasoning_effort`，去掉它再试一次。
///
/// 为什么值得单独做：思考强度是**用户自己填的**，而支持它的模型有限。
/// 让用户吃一个 400 再回设置页猜"该清哪一栏"，是很糟的体验。
/// 另外：非 2xx 一律在这里变成 Err —— 流式与非流式共用同一套状态处理，不再各写一份。
async fn send_with_reasoning_fallback(
    client: &reqwest::Client,
    protocol: AiProtocol,
    base_url: &str,
    api_key: &str,
    session_id: Option<&str>,
    body: &serde_json::Value,
) -> Result<reqwest::Response, String> {
    let response =
        send_chat_request_with_retry(client, protocol, base_url, api_key, session_id, body).await?;
    let status = response.status().as_u16();
    if (200..300).contains(&status) {
        return Ok(response);
    }

    let text = response.text().await.unwrap_or_default();
    if body.get("reasoning_effort").is_none() || !error_blames_reasoning_effort(&text) {
        return Err(describe_http_error(status, &text, api_key.is_empty()));
    }

    log::info!("服务端不认 reasoning_effort，去掉该参数重试一次");
    let mut retry_body = body.clone();
    if let Some(object) = retry_body.as_object_mut() {
        object.remove("reasoning_effort");
    }

    let retry =
        send_chat_request_with_retry(client, protocol, base_url, api_key, session_id, &retry_body)
            .await?;
    let retry_status = retry.status().as_u16();
    if (200..300).contains(&retry_status) {
        return Ok(retry);
    }
    let retry_text = retry.text().await.unwrap_or_default();
    Err(describe_http_error(retry_status, &retry_text, api_key.is_empty()))
}

/// 只读工具名：**任何时候都放行**，不需要"本轮声明过"这个前提。
///
/// 理由：它们的共同前提是"不改任何数据"，本来就答应过用户随时可用；
/// 而这条放行是**必须**的 —— 后续轮次为了绕开思考模式的 `reasoning_content` 回传要求
/// 不声明任何工具，模型于是改用文本 / DSML 标记表达读取意图。
/// 一刀切挡住的话，那条回复就变成"正文空 + 无工具" → 前端报
/// 「服务端没有返回任何内容」（实测踩过）。
/// ⚠️ **会改数据的工具仍然必须在本轮声明里**，这条底线不动；`suggest_cleanup` 只展示
/// 建议清单、不改任何数据，因此按只读工具放行。
/// ⚠️ 文件工具也列在这里，但**是否真的允许读受用户开关控制**：
/// 开关与执行白名单在前端 `aiToolPolicy.ts`，后端命令还会再查一次 `allow_file_read`；
/// 这里放行只是避免后续轮次的 DSML 读取意图被后端提前剔除。命令拒绝时前端会收到
/// `disabled` 并作为工具结果告诉模型，不会读到任何内容。
const READ_ONLY_TOOL_NAMES: [&str; 5] = [
    TOOL_READ_ITEMS,
    TOOL_READ_ITEM_DETAIL,
    TOOL_LIST_DIRECTORY,
    TOOL_READ_FILE,
    TOOL_SUGGEST_CLEANUP,
];

/// 收尾：正文兜底解析 + 只保留本次声明过的工具（只读工具恒放行）。
fn finalize_reply(
    mut content: String,
    mut tool_calls: Vec<AiToolCall>,
    allowed_tools: &[String],
) -> (String, Vec<AiToolCall>) {
    // 有些模型（实测轻量档）不走标准 function calling，而是把调用当文本吐在正文里。
    // 只在标准解析一无所获时兜底 —— 否则会把正文里正常的说明文字也当成调用。
    if tool_calls.is_empty() {
        let (inline_calls, cleaned) = extract_inline_tool_calls(&content);
        if !inline_calls.is_empty() {
            tool_calls = inline_calls;
            content = cleaned;
        } else if has_inline_tool_markup(&content) {
            // 兜底解析没产出调用，但原文确实带内联标记（未知工具 / 只有外层包装 / 残缺块）：
            // 认不出就只清理、不执行，否则标记会原样显示给用户。
            // 只对带标记的文本采用清理结果，避免普通回复被折叠空行、去首尾空白。
            content = cleaned;
        }
    }

    // 只交回**本次声明过**的工具（只读工具除外，见上面常量的说明）：
    // 模型可能在正文里写出一个根本没声明过的调用（上面那段兜底就会把它解析出来）。
    // 前端执行前还会再挡一次，两层都要有。
    tool_calls.retain(|call| {
        allowed_tools.iter().any(|name| name == &call.name)
            || READ_ONLY_TOOL_NAMES.contains(&call.name.as_str())
    });
    (content, tool_calls)
}

/// 收完一个流之后的产物。
struct StreamOutcome {
    content: String,
    tool_calls: Vec<AiToolCall>,
    /// 思维链（只有思考模式的模型会给）。**必须原样回传**给服务端，
    /// 见 `AiChatMessage.reasoning_content` 的说明。
    reasoning: Option<String>,
}

/// 收完整个流：增量逐个交给 `on_delta`，思维链片段交给 `on_reasoning`，
/// 返回累积正文、工具调用与思维链。
///
/// 超时是**空闲超时**而不是整段超时：长回答慢慢吐是正常的，"一个字节都不来"才该断。
/// `on_activity` 在「收到了数据、但这一段没有正文增量」时调用（思考模式的
/// `reasoning_content`、流式 tool_calls 参数分片等）—— 上层据此向前端发活动心跳，
/// 避免前端看门狗把长思考误判成卡死。
/// `cancel` 在每等一块数据前与读取赛跑：用户点「停止」时立即返回，不再继续消耗流。
async fn consume_stream<F, A, R>(
    response: &mut reqwest::Response,
    protocol: AiProtocol,
    cancel: &CancelToken,
    on_delta: &mut F,
    on_activity: &mut A,
    on_reasoning: &mut R,
) -> Result<StreamOutcome, String>
where
    F: FnMut(&str),
    A: FnMut(),
    R: FnMut(&str),
{
    let mut decoder = StreamDecoder::new(protocol);
    let mut full = String::new();

    loop {
        // 已经取消过就先退出，不必再等下一块
        if cancel.is_cancelled() {
            return Err(STREAM_CANCELLED_MESSAGE.to_string());
        }
        // 取消与空闲超时竞争：取消优先（biased），用户点了停止不该再等 30 秒
        let next = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(STREAM_CANCELLED_MESSAGE.to_string()),
            result = tokio::time::timeout(STREAM_IDLE_TIMEOUT, response.chunk()) => match result {
                Ok(result) => result.map_err(|error| format!("读取流式响应失败: {}", error))?,
                Err(_) => {
                    return Err(format!(
                        "已经 {} 秒没有收到任何数据，连接已中断。可能是网络不稳定，或该服务商暂时没有响应。",
                        STREAM_IDLE_TIMEOUT_SECS
                    ))
                }
            },
        };
        // 流正常结束
        let Some(chunk) = next else { break };

        // 直接把字节喂给解码器：**不能在这里按分片解码** ——
        // 网络分片边界可能落在一个多字节字符中间，那样一个汉字会被解成两个替换字符，
        // 而这段文本既要实时显示、也要写进会话记录。解码在解码器里按"完整行"做。
        let mut saw_progress = false;
        let content_deltas = decoder.push_bytes(&chunk);
        // 先推思考片段、再推正文：同一块里若两者都有，思考本来就在正文之前
        for fragment in decoder.take_reasoning_fragments() {
            saw_progress = true;
            on_reasoning(&fragment);
        }
        for delta in content_deltas {
            saw_progress = true;
            full.push_str(&delta);
            on_delta(&delta);
        }
        // 这一片有数据但既没有正文也没有思考片段（tool_calls 分片 / SSE 心跳注释）：
        // 告诉上层连接还活着。正文/思考增量本身已能刷新看门狗，不额外发心跳。
        if !saw_progress {
            on_activity();
        }
        if decoder.finished {
            break;
        }
    }

    // 服务端一直吐不含换行的数据时解码器会放弃缓冲，这里明确报错，而不是静默截断
    if decoder.overflowed {
        return Err("服务端返回的数据格式异常（长时间没有换行），连接已中断。".to_string());
    }
    for delta in decoder.finish() {
        full.push_str(&delta);
        on_delta(&delta);
    }
    // 流末尾没有换行的最后一行也可能带思考片段
    for fragment in decoder.take_reasoning_fragments() {
        on_reasoning(&fragment);
    }

    // 思维链要单独取走再判断：空串表示这个模型这一轮没有思考内容
    let reasoning = decoder.take_reasoning();
    Ok(StreamOutcome {
        content: full,
        tool_calls: decoder.take_tool_calls(),
        reasoning: if reasoning.trim().is_empty() {
            None
        } else {
            Some(reasoning)
        },
    })
}

// ---------------------------------------------------------------------------
// 对外能力
// ---------------------------------------------------------------------------

/// 发一次对话（非流式）。流式输出属于后续阶段，这里先保证"能问能答"。
pub async fn chat_once(request: AiChatRequest) -> Result<AiChatReply, String> {
    let (protocol, base_url, api_key, model) = resolve_connection()?;
    let model = request.model.clone().unwrap_or(model);
    if model.trim().is_empty() {
        return Err("还没有选择模型，请在设置里拉取模型列表后选择，或手动填写模型名。".to_string());
    }

    let client = http_client(CHAT_TIMEOUT_SECS, &base_url)?;
    let body = build_request_body(&request, protocol, &model, false);
    // 发送与非 2xx 处理都在这里面（含"不认 reasoning_effort 就去掉重试一次"）
    let response =
        send_with_reasoning_fallback(&client, protocol, &base_url, &api_key, request.session_id.as_deref(), &body)
            .await?;

    let text = response
        .text()
        .await
        .map_err(|error| format!("读取响应内容失败: {}", error))?;

    let value: serde_json::Value =
        serde_json::from_str(&text).map_err(|error| format!("响应不是合法 JSON: {}", error))?;
    let parsed_content = match protocol {
        AiProtocol::OpenAi => parse_openai_reply(&value),
        AiProtocol::Anthropic => parse_anthropic_reply(&value),
    };
    // 先记下"当初解析出正文没有"：下面判断"是不是完全没解析出东西"用的是这个事实，
    // 而不是兜底清洗之后的结果（清洗只会删内容，不该把"有正文"变成"没正文"）。
    let had_content = parsed_content.is_some();
    let (content, tool_calls) = finalize_reply(
        parsed_content.unwrap_or_default(),
        parse_tool_calls(protocol, &value),
        &request.tools,
    );

    // 有工具调用时正文通常是空的 —— 那是动作意图，不是失败；
    // 两者都没有才算真的没解析出东西。
    if !had_content && tool_calls.is_empty() {
        return Err(format!(
            "响应里没有找到回复正文，可能模型不支持该调用方式。原始响应片段: {}",
            text.chars().take(300).collect::<String>()
        ));
    }

    // 思考模式的思维链（只有 OpenAI 兼容协议有；我们的 Anthropic 路径不开启思考）
    let reasoning_content = match protocol {
        AiProtocol::OpenAi => parse_openai_reasoning(&value),
        AiProtocol::Anthropic => None,
    };

    Ok(AiChatReply {
        content,
        model,
        reasoning_content,
        tool_calls,
    })
}

/// 拉取可用模型列表。设置页的「测试连接」用的就是它 ——
/// 能成功拉到列表，说明地址、密钥、网络三者都没问题。
pub async fn fetch_models() -> Result<Vec<String>, String> {
    let (protocol, base_url, api_key, _) = resolve_connection()?;
    let client = http_client(MODELS_TIMEOUT_SECS, &base_url)?;

    let path = match protocol {
        AiProtocol::OpenAi => "/models",
        AiProtocol::Anthropic => "/v1/models",
    };
    // Anthropic 的版本头与鉴权无关，任何情况下都要带；鉴权本身交给 apply_auth。
    let mut request = client.get(join_url(&base_url, path));
    if protocol == AiProtocol::Anthropic {
        request = request.header("anthropic-version", "2023-06-01");
    }
    request = apply_auth(request, protocol, &api_key);

    let response = request.send().await.map_err(describe_request_error)?;
    let status = response.status().as_u16();
    let text = response
        .text()
        .await
        .map_err(|error| format!("读取响应内容失败: {}", error))?;
    if !(200..300).contains(&status) {
        return Err(describe_http_error(status, &text, api_key.is_empty()));
    }

    let value: serde_json::Value =
        serde_json::from_str(&text).map_err(|error| format!("响应不是合法 JSON: {}", error))?;
    let mut ids = parse_model_ids(&value);
    ids.sort();
    if ids.is_empty() {
        return Err("连上了，但这个服务商没有返回模型列表，请在设置里手动填写模型名。".to_string());
    }
    Ok(ids)
}

/// 流式对话：每收到一段增量就调用一次 `on_delta`，思维链片段调用 `on_reasoning`，
/// 没有正文增量但有流数据时调用 `on_activity`（见 `consume_stream` 的说明）。
///
/// 用 `reqwest::Response::chunk()` 增量读取 —— 它不需要额外依赖，也不要求开 feature
/// （`bytes_stream()` 会引入 futures-util）。SSE 的拆包与协议差异交给 stream.rs。
///
/// `cancel` 同时覆盖两个阶段：还没拿到响应头时点停止也能立即断开，
/// 已经开始收流后由 `consume_stream` 每块之间检查。
pub async fn chat_stream<F, A, R>(
    request: AiChatRequest,
    cancel: &CancelToken,
    mut on_delta: F,
    mut on_activity: A,
    mut on_reasoning: R,
) -> Result<AiChatReply, String>
where
    F: FnMut(&str),
    A: FnMut(),
    R: FnMut(&str),
{
    let (protocol, base_url, api_key, model) = resolve_connection()?;
    let model = request.model.clone().unwrap_or(model);
    if model.trim().is_empty() {
        return Err("还没有选择模型，请在设置里拉取模型列表后选择，或手动填写模型名。".to_string());
    }

    let client = http_client(STREAM_TIMEOUT_SECS, &base_url)?;
    let body = build_request_body(&request, protocol, &model, true);
    // 发送阶段也听取消：连接建立/等待响应头期间用户点停止，直接丢弃请求，不等它返回。
    // 发送、重试与非 2xx 处理都在 send_with_reasoning_fallback 里（见其说明）。
    let mut response = tokio::select! {
        biased;
        _ = cancel.cancelled() => return Err(STREAM_CANCELLED_MESSAGE.to_string()),
        result = send_with_reasoning_fallback(
            &client,
            protocol,
            &base_url,
            &api_key,
            request.session_id.as_deref(),
            &body,
        ) => result?,
    };

    // 边收边发：用户能立刻看到字出来，而不是等整段返回
    let outcome = consume_stream(
        &mut response,
        protocol,
        cancel,
        &mut on_delta,
        &mut on_activity,
        &mut on_reasoning,
    )
    .await?;
    let (content, tool_calls) = finalize_reply(outcome.content, outcome.tool_calls, &request.tools);

    // 只有正文空**且**没有工具调用才算真的没内容：
    // 模型决定调工具时正文本来就可能为空，那不是错误。
    if content.trim().is_empty() && tool_calls.is_empty() {
        return Err("服务端没有返回任何内容，请确认所选模型支持流式输出。".to_string());
    }
    Ok(AiChatReply {
        content,
        model,
        reasoning_content: outcome.reasoning,
        tool_calls,
    })
}

// ---------------------------------------------------------------------------
// 单元测试：只覆盖纯函数（不发网络请求）。
// 请求体形状是这里最容易出错的地方 —— 尤其 Anthropic 的 system 必须提到顶层。
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    /// 本地地址要被识别出来，否则会走系统代理、拿到代理的 502。
    #[test]
    fn local_endpoints_are_detected() {
        assert!(is_local_endpoint("http://127.0.0.1:11434/v1"));
        assert!(is_local_endpoint("http://localhost:1234/v1"));
        assert!(is_local_endpoint("http://[::1]:8000/v1"));
        assert!(!is_local_endpoint("https://api.deepseek.com/v1"));
        assert!(!is_local_endpoint("https://api.openai.com/v1"));
    }

    /// 本地模型没有密钥：必须**完全不发** Authorization。
    /// 发一个空的 `Bearer ` 更糟 —— 部分服务会把它当成错误凭据直接 401。
    #[test]
    fn empty_api_key_sends_no_auth_header() {
        let client = reqwest::Client::new();

        let openai = apply_auth(
            client.get("http://127.0.0.1:11434/v1/models"),
            AiProtocol::OpenAi,
            "",
        )
        .build()
        .expect("构造请求失败");
        assert!(
            openai.headers().get("authorization").is_none(),
            "空密钥不该带 Authorization"
        );

        let anthropic = apply_auth(
            client.get("http://127.0.0.1:8000/v1/models"),
            AiProtocol::Anthropic,
            "",
        )
        .build()
        .expect("构造请求失败");
        assert!(
            anthropic.headers().get("x-api-key").is_none(),
            "空密钥不该带 x-api-key"
        );
    }

    /// 非空密钥仍按协议正确注入，别把原来能用的路径改坏。
    #[test]
    fn non_empty_api_key_is_sent_per_protocol() {
        let client = reqwest::Client::new();

        let openai = apply_auth(
            client.get("https://api.deepseek.com/v1/models"),
            AiProtocol::OpenAi,
            "sk-test",
        )
        .build()
        .expect("构造请求失败");
        assert_eq!(
            openai.headers().get("authorization").map(|v| v.to_str().unwrap()),
            Some("Bearer sk-test")
        );

        let anthropic = apply_auth(
            client.get("https://api.anthropic.com/v1/models"),
            AiProtocol::Anthropic,
            "sk-ant",
        )
        .build()
        .expect("构造请求失败");
        assert_eq!(
            anthropic.headers().get("x-api-key").map(|v| v.to_str().unwrap()),
            Some("sk-ant")
        );
    }

    /// 没填密钥时收到 401，提示要说清"是没填"而不是"填错了"。
    #[test]
    fn missing_key_401_asks_for_a_key() {
        let text = describe_http_error(401, r#"{"error":{"message":"unauthorized"}}"#, true);
        assert!(text.contains("要求填写 API Key"), "{}", text);
        assert!(!text.contains("请检查 API Key 是否正确"), "{}", text);
    }

    /// 会话头只发给 OpenCode Console，不能被形近域名骗过去；
    /// 没带会话 id 或空串时一律不发，其它服务商的请求保持原样。
    #[test]
    fn opencode_session_header_only_targets_console_hosts() {
        let session = Some("ses_abc123");
        assert_eq!(
            opencode_session_header("https://opencode.ai/inference/go", session),
            Some(("x-opencode-session", "ses_abc123"))
        );
        assert_eq!(
            opencode_session_header("https://zen.opencode.ai/inference", session),
            Some(("x-opencode-session", "ses_abc123"))
        );
        assert!(opencode_session_header("https://opencode.ai:8443/v1", session).is_some());
        assert_eq!(
            opencode_session_header("https://opencode.ai.evil.com/v1", session),
            None
        );
        assert_eq!(opencode_session_header("https://api.deepseek.com", session), None);
        assert_eq!(opencode_session_header("https://opencode.ai/inference/go", None), None);
        assert_eq!(
            opencode_session_header("https://opencode.ai/inference/go", Some("  ")),
            None
        );
    }

    fn sample_request() -> AiChatRequest {
        AiChatRequest {
            messages: vec![
                AiChatMessage {
                    role: "system".to_string(),
                    content: "你是助手".to_string(),
                    images: Vec::new(),
                    reasoning_content: None,
                },
                AiChatMessage {
                    role: "user".to_string(),
                    content: "你好".to_string(),
                    images: Vec::new(),
                    reasoning_content: None,
                },
            ],
            model: None,
            temperature: Some(0.3),
            // 默认不带工具：工具声明由前端按模块能力决定
            tools: Vec::new(),
            session_id: None,
        }
    }

    #[test]
    fn joins_url_with_or_without_trailing_slash() {
        assert_eq!(
            join_url("https://api.deepseek.com/v1", "/chat/completions"),
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(
            join_url("https://api.deepseek.com/v1/", "/chat/completions"),
            "https://api.deepseek.com/v1/chat/completions"
        );
    }

    #[test]
    fn openai_body_keeps_system_inside_messages() {
        let body = build_openai_body(&sample_request(), "deepseek-chat");
        assert_eq!(body["model"], "deepseek-chat");
        assert_eq!(body["stream"], false);
        let messages = body["messages"].as_array().expect("messages 应为数组");
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0]["role"], "system");
        assert!((body["temperature"].as_f64().unwrap() - 0.3).abs() < 1e-6);
    }

    #[test]
    fn images_become_parts_for_both_protocols() {
        // 带图时内容必须从字符串变成分片数组，而且两家形状不同：
        // OpenAI 用 data URI，Anthropic 用 source.base64 —— 混了就直接被服务端拒绝。
        let request = AiChatRequest {
            messages: vec![AiChatMessage {
                role: "user".to_string(),
                content: "这是什么".to_string(),
                images: vec![AiImage {
                    media_type: "image/jpeg".to_string(),
                    data_base64: "AAAA".to_string(),
                }],
                reasoning_content: None,
            }],
            model: None,
            temperature: None,
            tools: Vec::new(),
            session_id: None,
        };

        let openai = build_openai_body(&request, "m");
        let parts = openai["messages"][0]["content"].as_array().expect("应为分片数组");
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0]["type"], "text");
        assert_eq!(parts[1]["type"], "image_url");
        assert_eq!(parts[1]["image_url"]["url"], "data:image/jpeg;base64,AAAA");

        let anthropic = build_anthropic_body(&request, "m");
        let parts = anthropic["messages"][0]["content"].as_array().expect("应为分片数组");
        assert_eq!(parts[1]["type"], "image");
        assert_eq!(parts[1]["source"]["media_type"], "image/jpeg");
        assert_eq!(parts[1]["source"]["data"], "AAAA");
    }

    #[test]
    fn plain_text_messages_still_send_a_plain_string() {
        // 没图时必须保持原来的字符串形态：不改变既有请求，也少一条服务端分支
        let request = AiChatRequest {
            messages: vec![AiChatMessage {
                role: "user".to_string(),
                content: "你好".to_string(),
                images: Vec::new(),
                reasoning_content: None,
            }],
            model: None,
            temperature: None,
            tools: Vec::new(),
            session_id: None,
        };
        assert_eq!(build_openai_body(&request, "m")["messages"][0]["content"], "你好");
        assert_eq!(build_anthropic_body(&request, "m")["messages"][0]["content"], "你好");
    }

    #[test]
    fn provider_error_json_is_reduced_to_its_message() {
        // 服务商返回一坨 JSON，直接甩给用户等于没说。
        // 实测 503 就是这样：真正有用的只有 message 那一句。
        let body = r#"{"error":{"message":"Service is too busy. We advise users to temporarily switch to alternative LLM API service providers.","type":"service_unavailable_error","code":"service_unavailable_error"}}"#;
        let text = describe_http_error(503, body, false);
        assert!(text.contains("Service is too busy"), "应保留服务商的原文：{}", text);
        assert!(!text.contains("request_id"), "不该把整坨 JSON 带出来：{}", text);
        // 5xx 必须说清"是服务商那边的问题"，否则用户会去反复改设置
        assert!(text.contains("服务商暂时不可用"), "{}", text);
    }

    #[test]
    fn error_extraction_falls_back_gracefully() {
        // 不是 JSON：退回原文，绝不能返回空串
        assert_eq!(extract_error_message("plain gateway error"), "plain gateway error");
        // 只有 code 没有 message
        assert_eq!(
            extract_error_message(r#"{"error":{"code":"rate_limited"}}"#),
            "错误代码：rate_limited"
        );
        // 顶层 message
        assert_eq!(extract_error_message(r#"{"message":"bad request"}"#), "bad request");
    }

    #[test]
    fn anthropic_body_hoists_system_and_sets_max_tokens() {
        let body = build_anthropic_body(&sample_request(), "claude-sonnet-4-5");
        // system 必须提到顶层，**不能**留在 messages 里（否则 Anthropic 直接报错）
        assert_eq!(body["system"], "你是助手");
        let messages = body["messages"].as_array().expect("messages 应为数组");
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0]["role"], "user");
        assert!(body["max_tokens"].as_u64().unwrap_or(0) > 0);
    }

    #[test]
    fn parses_openai_reply() {
        let value = serde_json::json!({
            "choices": [{ "message": { "role": "assistant", "content": "你好呀" } }]
        });
        assert_eq!(parse_openai_reply(&value), Some("你好呀".to_string()));
    }

    #[test]
    fn parses_anthropic_reply_and_ignores_non_text_blocks() {
        let value = serde_json::json!({
            "content": [
                { "type": "thinking", "thinking": "内部推理" },
                { "type": "text", "text": "前半" },
                { "type": "text", "text": "后半" }
            ]
        });
        assert_eq!(parse_anthropic_reply(&value), Some("前半后半".to_string()));
    }

    #[test]
    fn parses_model_ids_from_data_array() {
        let value = serde_json::json!({
            "data": [{ "id": "b-model" }, { "id": "a-model" }, { "object": "x" }]
        });
        assert_eq!(parse_model_ids(&value), vec!["b-model", "a-model"]);
    }

    #[test]
    fn only_a_named_reasoning_effort_error_triggers_the_retry() {
        // 只有点名 reasoning_effort 才该去掉它重试 —— 别的 400 重试只会白花一次请求、
        // 还把真正的错误盖住。
        assert!(error_blames_reasoning_effort(
            "{\"error\":{\"message\":\"Unrecognized request argument supplied: reasoning_effort\"}}"
        ));
        assert!(error_blames_reasoning_effort("unknown parameter: REASONING_EFFORT"));
        assert!(!error_blames_reasoning_effort(
            "{\"error\":{\"message\":\"Model Not Exist\"}}"
        ));
        assert!(!error_blames_reasoning_effort("Insufficient Balance"));
    }

    #[test]
    fn reasoning_content_is_attached_only_to_assistant_messages() {
        // 思考模式：只有 assistant 消息该带 reasoning_content。
        // 塞到 user/system 上没有意义，严格的网关还可能因此拒掉整个请求。
        let request = AiChatRequest {
            messages: vec![
                AiChatMessage {
                    role: "system".to_string(),
                    content: "你是助手".to_string(),
                    images: Vec::new(),
                    reasoning_content: Some("不该被带上".to_string()),
                },
                AiChatMessage {
                    role: "assistant".to_string(),
                    content: "之前的回答".to_string(),
                    images: Vec::new(),
                    reasoning_content: Some("当时的思考".to_string()),
                },
            ],
            model: None,
            temperature: None,
            tools: Vec::new(),
            session_id: None,
        };
        let body = build_openai_body(&request, "test-model");
        let messages = body["messages"].as_array().expect("messages 应是数组");
        assert!(messages[0].get("reasoning_content").is_none(), "system 不该带");
        assert_eq!(
            messages[1].get("reasoning_content").and_then(|value| value.as_str()),
            Some("当时的思考")
        );
    }

    #[test]
    fn read_only_tool_calls_survive_an_undeclared_round() {
        // 后续轮次为了绕开思考模式的 reasoning_content 回传要求，`tools` 是空的；
        // 模型于是改用文本 / DSML 标记表达读取意图。一刀切挡住的话，
        // 这一轮会变成"正文空 + 无工具" → 前端报「服务端没有返回任何内容」（实测踩过）。
        let content =
            "<invoke name=\"read_items\"><parameter name=\"path\">D:\\models</parameter></invoke>";
        let (cleaned, calls) = finalize_reply(content.to_string(), Vec::new(), &[]);
        assert_eq!(calls.len(), 1, "只读工具不该被挡掉");
        assert_eq!(calls[0].name, "read_items");
        assert!(cleaned.trim().is_empty(), "调用块应当从正文里剔除");

        // 文件只读工具同理：后续轮次用 DSML 发起 read_file 时要能到前端执行层，
        // 由前端按开关决定放行/拦截（后端命令也会再查一次 allow_file_read）
        let file_content =
            "<invoke name=\"read_file\"><parameter name=\"path\">D:\\logs\\app.log</parameter></invoke>";
        let (cleaned, file_calls) = finalize_reply(file_content.to_string(), Vec::new(), &[]);
        assert_eq!(file_calls.len(), 1, "文件只读工具不该被后端白名单挡掉");
        assert_eq!(file_calls[0].name, "read_file");
        assert!(cleaned.trim().is_empty());

        // ⚠️ 但**会改数据的工具**在没声明的轮次里必须挡住 —— 这条底线不动
        let write_content =
            "<invoke name=\"select_items\"><parameter name=\"ids\">[\"a\"]</parameter></invoke>";
        let (_, write_calls) = finalize_reply(write_content.to_string(), Vec::new(), &[]);
        assert!(write_calls.is_empty(), "未声明的写工具必须被挡掉");

        // 声明过的时候照旧放行（不能把口子收得太紧）
        let declared = vec!["select_items".to_string()];
        let (_, declared_calls) = finalize_reply(write_content.to_string(), Vec::new(), &declared);
        assert_eq!(declared_calls.len(), 1);
    }

    #[test]
    fn unrecognized_inline_markup_is_cleaned_instead_of_leaking_to_the_user() {
        // 未声明的工具：不执行，但标记也必须从正文里去掉
        let unknown = "说明文字\n<invoke name=\"run_shell\"><parameter name=\"cmd\">dir</parameter></invoke>";
        let (cleaned, calls) = finalize_reply(unknown.to_string(), Vec::new(), &[]);
        assert!(calls.is_empty(), "未声明的工具不能执行");
        assert!(!cleaned.contains("invoke"), "工具标记不该显示给用户: {}", cleaned);
        assert!(cleaned.contains("说明文字"));

        // 只有外层 DSML 包装（单竖线）同样只清理不执行
        let bar = "\u{ff5c}";
        let wrapper = format!("说明文字\n<{bar}DSML{bar} calls>\n</{bar}DSML{bar} calls>");
        let (cleaned, calls) = finalize_reply(wrapper, Vec::new(), &[]);
        assert!(calls.is_empty());
        assert_eq!(cleaned.trim(), "说明文字");
    }

    #[test]
    fn plain_reply_keeps_its_blank_lines_through_finalize() {
        let plain = "第一段\n\n第二段";
        let (cleaned, calls) = finalize_reply(plain.to_string(), Vec::new(), &[]);
        assert!(calls.is_empty());
        assert_eq!(cleaned, plain, "普通回复不该被折叠空行或去空白");
    }

    #[test]
    fn tag_json_file_tool_call_is_parsed_and_cleaned() {
        // 模型把文件工具写成 `<list_directory>{json}</list_directory>` 时，
        // 兜底解析要产出调用并清掉标记，不能原样显示给用户。
        let content = "看下这个目录。\n<list_directory>\n{\"path\":\n\"F:\\\\videos_res\"}\n</list_directory>";
        let (cleaned, calls) = finalize_reply(content.to_string(), Vec::new(), &[]);
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].name, "list_directory");
        assert_eq!(calls[0].arguments["path"], r"F:\videos_res");
        assert!(cleaned.contains("看下这个目录。"));
        assert!(!cleaned.contains("list_directory"), "标记不能泄漏: {}", cleaned);
    }
}
