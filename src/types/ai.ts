// ============================================================================
// AI 助手 - 前端类型
//
// 与 src-tauri/src/ai/ 下的 Rust 结构一一对应（camelCase）。
// ⚠️ 这里**没有**密钥字段：后端只返回掩码，前端拿不到明文 Key。
// ============================================================================

/** 服务商使用的协议族。目前只需区分这两种，其余服务商都归入 OpenAI 兼容。 */
export type AiProtocol = 'openAi' | 'anthropic';

/** 内置服务商预设（由后端下发，前端不做硬编码）。 */
export interface AiProviderPreset {
  id: string;
  name: string;
  protocol: AiProtocol;
  /** 默认接口地址（不带结尾斜杠） */
  baseUrl: string;
  /** 默认模型，仅作提示 */
  defaultModel: string;
  /** 本地推理：界面据此提示"数据不会离开本机" */
  local: boolean;
}

/** 一份服务商档案的界面视图：密钥已掩码。 */
export interface AiPublicProfile {
  id: string;
  name: string;
  providerId: string;
  baseUrl: string;
  model: string;
  apiKeyMasked: string;
  hasApiKey: boolean;
  /** 上次成功拉取到的模型列表 */
  models: string[];
  modelsFetchedAt: number;
  /** 思考强度；空字符串 = 不发送该参数 */
  reasoningEffort: string;
}

/** 后端返回给界面的配置视图：多份档案 + 当前选中。 */
export interface AiPublicConfig {
  activeProfileId: string;
  profiles: AiPublicProfile[];
  /** 自定义 AI 数据目录；为空表示跟随主数据目录（全局设置，不属于某份档案） */
  dataDir: string;
  /** 解析后的真实目录，界面直接显示并支持一键打开 */
  resolvedDataDir: string;
  /** 单次对话最多工具轮次（全局设置，2~20，默认 8） */
  maxToolRounds: number;
  /** 是否允许 AI 读取本机文件（全局设置，默认关闭） */
  allowFileRead: boolean;
  /** 用户明确授权的本机读取根目录（默认空；为空时即使总开关打开也拒绝读取） */
  allowedFileRoots: string[];
  /** 上下文窗口档位；0 = 自动按模型名推断，其它值见 aiHistory.ts 的档位表 */
  contextWindowTokens: number;
}

/** 产出某条 assistant 消息时的模型身份签名。思维链只在签名完全一致时回传。 */
export interface AiChatProducer {
  profileId: string;
  providerId: string;
  baseUrl: string;
  model: string;
  reasoningEffort: string;
}

/** 滚动摘要持久化状态（与 Rust 的 AiSummaryState 一致）。 */
export interface AiSummaryEntry {
  turnId: string;
  at: number;
  line: string;
}

export interface AiSummaryState {
  entries: AiSummaryEntry[];
  omittedLines: number;
  coveredTurnIds: string[];
}

/** 本机文件只读工具：目录项类型。 */
export type AiDirectoryEntryKind = 'dir' | 'file' | 'symlink' | 'other';

/** 列目录返回的单条目录项。 */
export interface AiDirectoryEntry {
  name: string;
  kind: AiDirectoryEntryKind;
  size: number | null;
  /** Unix 毫秒时间戳；取不到时为 null */
  modified: number | null;
}

/** `ai_list_directory` 的返回值。 */
export interface AiDirectoryListing {
  path: string;
  entries: AiDirectoryEntry[];
  truncated: boolean;
  limit: number;
}

/** `ai_read_file` 返回的一行文本。 */
export interface AiFileLine {
  number: number;
  text: string;
  lineTruncated: boolean;
}

/** `ai_read_file` 的返回值；非文本类型没有 content/lines，只有元信息。 */
export interface AiReadFileResult {
  path: string;
  /** text / image / document / binary */
  kind: 'text' | 'image' | 'document' | 'binary';
  size: number;
  modified: number | null;
  content: string | null;
  lines: AiFileLine[];
  startLine: number;
  endLine: number;
  totalLines: number;
  truncated: boolean;
}

/** 文件工具的失败原因（后端按 code 分类，前端映射四语言文案）。 */
export interface AiFileToolError {
  code: string;
  detail: string;
}

/**
 * 提交一份档案。
 * `id` 为空 = 新增；`apiKey` 为空 = 不改动已保存的密钥
 * （前端只拿得到掩码，回传不了明文，留空是唯一的"不改"表达方式）。
 */
export interface AiProfileInput {
  /** 思考强度；空字符串 = 不发送该参数（默认）。并非所有模型都支持 */
  reasoningEffort: string;
  id: string;
  name: string;
  providerId: string;
  baseUrl: string;
  model: string;
  apiKey: string;
}

/** 对话消息。role 用 OpenAI 的写法（system / user / assistant），Anthropic 由后端转译。 */
/**
 * 图片附件（已压缩，见 components/ai/imageAttach.ts）。
 * 只在**发送**时携带：历史与显示仍以 content 为准。
 */
export interface AiChatImage {
  /** 例如 image/jpeg */
  mediaType: string;
  /** 不带 data: 前缀的纯 base64 */
  dataBase64: string;
}

/** 随用户消息发送的文本类文档（后端原生选择后已解码并截断）。 */
export interface AiChatDocument {
  name: string;
  text: string;
  /** 原文档过长、只附带前一部分时为 true */
  truncated?: boolean;
}

export interface AiChatMessage {
  /** 稳定标识：重试截断、摘要去重依赖；旧消息可能没有 */
  id?: string;
  role: 'system' | 'user' | 'assistant';
  content: string;
  /** 图片附件；为空时按纯文本发送，与加入此功能之前的请求完全一致 */
  images?: AiChatImage[];
  /** 文本类文档附件；只在用户消息上出现，发给协议前会拼进该条用户内容 */
  documents?: AiChatDocument[];
  /**
   * 思考模式下这一轮的思维链。**必须原样回传**给服务端 ——
   * 请求带 tools 时，中间那轮 assistant 的 reasoning_content 不回传就直接 400。
   * 它不显示、也不参与正文，只是跟着消息走。
   */
  reasoningContent?: string;
  /**
   * 产出这条回复时的模型身份签名。只有档案、服务商、地址、模型都一致时才回传思维链；
   * 旧记录没有签名，按不匹配处理（宁可少回传）。
   */
  producedBy?: AiChatProducer;
  /**
   * 这条 assistant 消息是**本地生成的**（工具查询结果），不是模型说的话。
   * 发请求时会按用户侧内容处理 —— 否则会变成"一条没有 reasoning_content 的 assistant"。
   */
  localToolOutput?: boolean;
  /**
   * 产出这条回复的**实际模型名**（后端回传的真值，只在界面显示）。
   * 切换模型后逐条对照就能确认是否生效，而不是只能盲信输入框里的下拉值。
   * 不进请求体：后端构造 messages 时只挑协议字段，界面专用字段会被丢掉。
   */
  model?: string;
  /**
   * Unix 毫秒时间戳（**只在界面用**：跨天加载后靠它插日期分隔线）。
   * 请求构造不会带它 —— `toRequestMessage` 只挑 role/content 这类协议字段。
   */
  at?: number;
}

/** 模型请求调用某个工具。 */
export interface AiToolCall {
  callId: string;
  name: string;
  /** 已解析成对象的参数；解析失败时为空对象 */
  arguments: Record<string, unknown>;
}

export interface AiChatRequest {
  messages: AiChatMessage[];
  /** 单次覆盖模型；不传则用设置里保存的 */
  model?: string;
  temperature?: number;
  /**
   * 本次允许使用的工具名。
   * **由前端按「该模块登记了哪些动作」决定** —— 只分析不删除的模块不会传
   * propose_delete，模型也就看不到这个工具，无从提议删除。
   */
  tools?: string[];
  /**
   * 本次对话的会话 id。由前端按模块生成、「清空对话」时更换，
   * 只在需要会话亲和的服务商那里变成请求头；不是配置项，也不落盘。
   */
  sessionId?: string;
}

export interface AiChatReply {
  content: string;
  model: string;
  /** 思考模式下这一轮的思维链（不显示）；前端要把它存到下一条 assistant 消息上并回传 */
  reasoningContent?: string;
  /** 有值时表示模型想做某个动作而不是回话 */
  toolCalls?: AiToolCall[];
}
