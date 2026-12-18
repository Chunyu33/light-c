// ============================================================================
// AI 助手 - 前端调用层
//
// 只做 invoke 包装，不做任何业务判断：网络请求、密钥管理、协议适配全在后端。
// ⚠️ 这里永远不会拿到明文 API Key。
// ============================================================================

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type {
  AiChatDocument,
  AiChatProducer,
  AiChatReply,
  AiChatRequest,
  AiDirectoryListing,
  AiProfileInput,
  AiProviderPreset,
  AiPublicConfig,
  AiReadFileResult,
  AiSummaryState,
} from '../types/ai';

/** 取内置服务商预设列表（设置页下拉框用）。 */
export async function listAiProviders(): Promise<AiProviderPreset[]> {
  return invoke<AiProviderPreset[]>('list_ai_providers');
}

/** 读当前配置（密钥为掩码形式）。 */
export async function getAiConfig(): Promise<AiPublicConfig> {
  return invoke<AiPublicConfig>('get_ai_config');
}

/**
 * 新增或更新一份服务商档案。
 * `id` 为空 = 新增；`apiKey` 为空 = 不改动已保存的密钥
 * （前端只拿得到掩码，回传不了明文，留空是唯一的"不改"表达方式）。
 */
export async function saveAiProfile(profile: AiProfileInput): Promise<AiPublicConfig> {
  return invoke<AiPublicConfig>('save_ai_profile', { profile });
}

/** 删除一份服务商档案；删掉的正好是当前档案时，后端会切到剩下的第一份。 */
export async function deleteAiProfile(profileId: string): Promise<AiPublicConfig> {
  return invoke<AiPublicConfig>('delete_ai_profile', { profileId });
}

/**
 * 清除某份档案已保存的密钥（档案本身保留）。
 * 密钥泄露时用户必须能撤销它 —— 否则只能删掉整份档案。
 */
export async function clearAiProfileKey(profileId: string): Promise<AiPublicConfig> {
  return invoke<AiPublicConfig>('clear_ai_profile_key', { profileId });
}

/** 切换当前使用的服务商档案。 */
export async function setActiveAiProfile(profileId: string): Promise<AiPublicConfig> {
  return invoke<AiPublicConfig>('set_active_ai_profile', { profileId });
}

/** 设置 AI 数据目录（全局设置，不属于任何服务商）。 */
export async function setAiDataDir(dataDir: string): Promise<AiPublicConfig> {
  return invoke<AiPublicConfig>('set_ai_data_dir', { dataDir });
}

/**
 * 更新对话行为选项：工具轮次 + 是否允许读取本机文件。
 * 两个值一起提交，后端在同一把配置闸里校验并原子落盘。
 */
export async function setAiOptions(
  maxToolRounds: number,
  allowFileRead: boolean,
  allowedFileRoots: string[],
  contextWindowTokens: number,
): Promise<AiPublicConfig> {
  return invoke<AiPublicConfig>('set_ai_options', {
    maxToolRounds,
    allowFileRead,
    allowedFileRoots,
    contextWindowTokens,
  });
}

/**
 * 只读列出本机目录（单层）。仅在后端允许文件读取时成功；
 * 返回结构由 `aiFileTools.ts` 格式化为给模型/界面看的文本。
 */
export async function aiListDirectory(
  path: string,
  limit?: number,
): Promise<AiDirectoryListing> {
  return invoke<AiDirectoryListing>('ai_list_directory', { path, limit });
}

/** 只读读取本机文件（文本按行分页；非文本只返回元信息）。 */
export async function aiReadFile(
  path: string,
  startLine?: number,
  maxLines?: number,
): Promise<AiReadFileResult> {
  return invoke<AiReadFileResult>('ai_read_file', { path, startLine, maxLines });
}

/**
 * 测试连通性并拉取可用模型列表。
 * 能成功拿到列表，说明接口地址、密钥、网络三者都通了 —— 设置页的「测试连接」用的就是它。
 */
export async function testAiConnection(): Promise<string[]> {
  return invoke<string[]>('test_ai_connection');
}

/** 发一次对话（非流式）。模块上下文注入属于后续阶段。 */
export async function aiChat(request: AiChatRequest): Promise<AiChatReply> {
  return invoke<AiChatReply>('ai_chat', { request });
}

/** 流式增量的推送数据体，与后端 commands/ai.rs 的 AiStreamDelta 对应。 */
export interface AiStreamDelta {
  streamId: string;
  text: string;
}

/**
 * 思考过程的增量片段，与后端 commands/ai.rs 的 AiStreamReasoning 对应。
 *
 * `text` 是**本片段新增的内容**，不是累积全文；调用方自行拼接。
 * 只用于实时展示，不落盘（落盘的是回复返回的完整 `reasoningContent`）。
 */
export interface AiStreamReasoning {
  streamId: string;
  text: string;
}

/**
 * 流活动心跳，与后端 commands/ai.rs 的 AiStreamActivity 对应。
 *
 * 只在没有正文增量到达、但服务端仍在产出数据时发送（思考模式的 reasoning_content、
 * 流式 tool_calls 参数分片等）—— 前端据此刷新看门狗，避免长思考被误判成卡死。
 */
export interface AiStreamActivity {
  streamId: string;
}

/** `listenAiStream` 的回调集合。三个事件各自按 streamId 过滤，互不影响。 */
export interface AiStreamHandlers {
  /** 正文增量（必需） */
  onDelta: (delta: AiStreamDelta) => void;
  /** 思考过程增量片段（可选） */
  onReasoning?: (reasoning: AiStreamReasoning) => void;
  /** 无正文但仍在响应的心跳（可选） */
  onActivity?: (activity: AiStreamActivity) => void;
}

/**
 * 监听流式事件。返回取消监听的函数（会把已挂上的事件一起解绑）。
 *
 * 注意：调用方必须在结束（成功或失败）时取消监听 —— 否则一次对话会留下
 * 永久监听器，下次对话的增量就会被累加两遍。任一事件监听失败时，
 * 已挂上的监听会先被解绑再抛出，不留半套监听器。
 */
export async function listenAiStream(handlers: AiStreamHandlers): Promise<() => void> {
  const unlisteners: Array<() => void> = [];
  try {
    unlisteners.push(
      await listen<AiStreamDelta>('ai-stream-delta', (event) => handlers.onDelta(event.payload)),
    );
    if (handlers.onReasoning) {
      const onReasoning = handlers.onReasoning;
      unlisteners.push(
        await listen<AiStreamReasoning>('ai-stream-reasoning', (event) =>
          onReasoning(event.payload),
        ),
      );
    }
    if (handlers.onActivity) {
      const onActivity = handlers.onActivity;
      unlisteners.push(
        await listen<AiStreamActivity>('ai-stream-activity', (event) =>
          onActivity(event.payload),
        ),
      );
    }
    return () => {
      for (const unlisten of unlisteners) unlisten();
    };
  } catch (error) {
    for (const unlisten of unlisteners) unlisten();
    throw error;
  }
}

/**
 * 流式对话：增量通过事件推送（用于边生成边显示），
 * 命令返回时给出完整正文 —— 前端以返回值为准，事件只负责"实时感"。
 */
export async function aiChatStream(request: AiChatRequest, streamId: string): Promise<AiChatReply> {
  return invoke<AiChatReply>('ai_chat_stream', { request, streamId });
}

/**
 * 请后端停止一个正在进行的流式请求（前端「停止生成」按钮）。
 *
 * 幂等：流已经结束时后端直接忽略；本函数只做调用，失败由调用方决定是否记日志。
 */
export async function cancelAiStream(streamId: string): Promise<void> {
  return invoke<void>('cancel_ai_stream', { streamId });
}

/** 落盘的一条会话消息，与后端 ai/session.rs 的 AiSessionMessage 对应。 */
export interface AiSessionMessage {
  id?: string;
  role: 'user' | 'assistant';
  content: string;
  /** 附件文件名（存于 AI 数据目录的 attachments 下）。**只存名字，不存 base64** */
  images?: string[];
  /** 文本类文档附件：内容直接随会话落盘（单篇上限很小），重启后仍可重试/发送 */
  documents?: AiChatDocument[];
  /** Unix 毫秒时间戳 */
  at: number;
  /**
   * 思考模式的思维链。**必须落盘** —— 不回传给服务端会 400，
   * 而重启后从磁盘恢复的历史同样要带着它一起发出去。
   */
  reasoningContent?: string;
  /** 这条 assistant 消息是本地生成的（工具查询结果），发请求时按用户侧内容处理 */
  localToolOutput?: boolean;
  /** 产出这条回复时的完整模型身份签名；旧记录没有该字段时不回传思维链 */
  producedBy?: AiChatProducer;
}

/**
 * 一次按范围读取历史的结果（后端 `load_ai_session_range`）。
 *
 * `messages` 是**按时间正序**的，前端直接拼到消息列表顶部即可。
 * 定义在这里而不是 `types/ai.ts`：它依赖 `AiSessionMessage`，而那也在本文件里
 * （放到 types 里会形成 types ↔ api 的循环引用）。
 */
export interface AiSessionPage {
  messages: AiSessionMessage[];
  /** 还有更早的没读（界面据此显示「加载更早」） */
  hasMore: boolean;
}

/** 游标分页结果：nextCursor 为空表示已到最早，否则继续传给 loadAiSessionPage。 */
export interface AiSessionCursorPage extends AiSessionPage {
  nextCursor: string | null;
}

/**
 * 本地日期键（YYYY-MM-DD）。
 * 用本地时间手工拼，**不能用 toISOString** —— 那是 UTC，
 * 东八区晚上 8 点之后会算成"明天"，会话就会跨日错位。
 */
export function localDateKey(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * 保存一张图片附件，返回文件名。
 * 图片存成独立文件、会话里只记文件名 —— 否则 jsonl 会被 base64 撑爆。
 */
export async function saveAiAttachment(dataBase64: string, mediaType: string): Promise<string> {
  return invoke<string>('save_ai_attachment', { dataBase64, mediaType });
}

/** 读回一张附件，返回可直接放进 <img src> 的 data URL；文件不在时返回空串。 */
export async function readAiAttachment(name: string): Promise<string> {
  return invoke<string>('read_ai_attachment', { name });
}

/** 原生附件对话框选回的一项：图片返回 dataUrl，文本类文档返回 text。 */
export interface AiPickedAttachment {
  name: string;
  kind: 'image' | 'document';
  mediaType?: string;
  dataUrl?: string;
  text?: string;
  truncated?: boolean;
}

/** 原生附件选择结果：`total` 是选中总数，`items` 最多包含 `maxFiles` 项。 */
export interface AiPickedAttachments {
  items: AiPickedAttachment[];
  total: number;
}

/** 打开系统附件选择框（原生对话框），返回图片或文本类文档。 */
export async function pickAiAttachments(maxFiles: number): Promise<AiPickedAttachments> {
  return invoke<AiPickedAttachments>('pick_ai_attachments', { maxFiles });
}

/** 追加一条会话消息到本地文件（{AI数据目录}/ai/sessions/{模块}/{日期}.jsonl）。 */
export async function appendAiSessionMessage(
  moduleId: string,
  date: string,
  message: AiSessionMessage,
): Promise<void> {
  return invoke<void>('append_ai_session_message', { moduleId, date, message });
}

/** 清空某模块某天的会话历史。 */
export async function clearAiSession(moduleId: string, date: string): Promise<void> {
  return invoke<void>('clear_ai_session', { moduleId, date });
}

/** 读取某模块某天的会话历史；没有历史时返回空数组。 */
export async function loadAiSession(moduleId: string, date: string): Promise<AiSessionMessage[]> {
  return invoke<AiSessionMessage[]>('load_ai_session', { moduleId, date });
}

/**
 * 按范围读取历史：从 `endDate` 往前读，攒够 `maxMessages` 条就停。
 *
 * 会话按天分文件，所以"加载更早"天然就是"再往前读几天" —— 不需要日期运算。
 * 单次条数在后端夹了上限（200），前端传什么都不会真的读爆。
 */
export async function loadAiSessionRange(
  moduleId: string,
  endDate: string,
  maxMessages: number,
): Promise<AiSessionPage> {
  return invoke<AiSessionPage>('load_ai_session_range', { moduleId, endDate, maxMessages });
}

/** 游标分页加载历史。cursor 传上一页的 nextCursor，首次传 null。 */
export async function loadAiSessionPage(
  moduleId: string,
  cursor: string | null,
  maxMessages: number,
): Promise<AiSessionCursorPage> {
  return invoke<AiSessionCursorPage>('load_ai_session_page', { moduleId, cursor, maxMessages });
}

/** 重试前截断磁盘会话：目标消息及其后的全部内容都删除，并清掉摘要缓存。 */
export async function truncateAiSessionFrom(
  moduleId: string,
  targetId: string,
  targetAt?: number,
): Promise<number> {
  return invoke<number>('truncate_ai_session_from', { moduleId, targetId, targetAt });
}

/** 读取滚动摘要缓存；没有或损坏时返回 null。 */
export async function loadAiSummary(moduleId: string): Promise<AiSummaryState | null> {
  return invoke<AiSummaryState | null>('load_ai_summary', { moduleId });
}

/** 保存滚动摘要缓存。失败只影响重启后的连续性，由调用方记录日志。 */
export async function saveAiSummary(moduleId: string, summary: AiSummaryState): Promise<void> {
  return invoke<void>('save_ai_summary', { moduleId, summary });
}

/**
 * 清空某模块**所有日期**的会话（界面的「清空对话」，前端已做二次确认）。
 *
 * 与 `clearAiSession`（只删一天）的区别：历史现在跨天加载，
 * 只删当天会出现"清空了、昨天的又回来了"。
 */
export async function clearAiModuleSession(moduleId: string): Promise<void> {
  return invoke<void>('clear_ai_module_session', { moduleId });
}

/** `YYYY-MM-DD` 偏移 N 天。用本地时间算，与 `localDateKey` 保持同一口径。 */
export function shiftDateKey(dateKey: string, days: number): string {
  const [year, month, day] = dateKey.split('-').map(Number);
  return localDateKey(new Date(year, (month || 1) - 1, (day || 1) + days));
}
