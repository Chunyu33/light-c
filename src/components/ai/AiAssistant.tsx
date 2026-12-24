// ============================================================================
// AI 助手：悬浮球 + 对话面板
//
// 横向新增的独立功能，挂载在 App 的全局 layer 里，**不参与任何模块的逻辑**。
// 面板做成"非模态浮层 + 可收缩"，保证不遮挡模块主页面（Evan 明确要求）。
//
// 会话状态（消息、发送中、错误）都在这一层，面板只负责展示与输入。
// ============================================================================

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'framer-motion';
import {
  aiChatStream,
  aiListDirectory,
  aiReadFile,
  appendAiSessionMessage,
  clearAiModuleSession,
  getAiConfig,
  listenAiStream,
  loadAiSessionPage,
  loadAiSummary,
  localDateKey,
  readAiAttachment,
  saveAiAttachment,
  saveAiSummary,
  saveAiProfile,
  truncateAiSessionFrom,
} from '../../api/ai';
import type { AiSessionMessage } from '../../api/ai';
import type {
  AiChatDocument,
  AiChatMessage,
  AiChatProducer,
  AiChatReply,
  AiPublicConfig,
  AiToolCall,
} from '../../types/ai';
import { AiChatPanel } from './AiChatPanel';
import { AiMarkIcon } from './AiMarkIcon';
import {
  buildSystemPrompt,
  estimateRequestMessageTokens,
  getModuleDisplayName,
  normalizeOutboundMessages,
  producerForProfile,
} from './aiContext';
import { formatFileToolError, formatDirectoryListing, formatReadFileResult } from './aiFileTools';
import {
  TOOL_LIST_DIRECTORY,
  TOOL_READ_FILE,
  TOOL_SUGGEST_CLEANUP,
  buildToolPolicy,
  toolsForRound,
} from './aiToolPolicy';
import {
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  SUMMARY_MAX_CHARS,
  TOOL_SCHEMA_TOKEN_RESERVE,
  buildHistoryWindow,
  contextTokenBudgetForWindow,
  emptySummaryState,
  estimateOutboundMessages,
  estimateTokens,
  fitToolMessagesForTurn,
  formatHistorySummary,
  resolveContextWindowTokens,
  trimReasoningEntries,
  type HistorySummaryState,
} from './aiHistory';
import { getModuleDataSummary } from './moduleDataRegistry';
import { getModuleActions } from './moduleActionRegistry';
import type { AiDeleteOutcome, AiDeleteProposal } from './moduleActionRegistry';
import { formatReadPage } from './useAiModuleBridge';
import { clearAiAsk, useAiAskRequest } from './aiAsk';
import { useBallPosition } from './useBallPosition';
import { notifyAiConfigChanged, subscribeAiConfig } from './aiConfigSignal';
import { isStreamAbortedError, SendAbort, StreamAbortedError } from './sendAbort';
import { useToast } from '../Toast';
import type { AttachedImage } from './imageAttach';

/** 一次从磁盘加载多少条历史（打开面板时），「加载更早」每次也加这么多。 */
const HISTORY_PAGE_SIZE = 40;

/**
 * 内存里最多保留多少条历史。
 *
 * 加载多少只影响**界面**和滚动摘要的输入 —— 真正进上下文的历史由
 * `aiHistory.ts` 按 token 预算与整轮分组决定。到顶就停，避免无限往列表里塞。
 */
const MAX_LOADED_HISTORY = 200;

/**
 * 工具轮次的兜底值：正常情况下由「设置 · AI 助手」里的 `maxToolRounds` 决定（默认 8、2~20）。
 * 该数值是“可调用工具的轮数”，循环末尾还会固定再给一轮不带工具的强制作答。
 *
 * 一轮 = 一次请求，而且**只有第一轮声明工具** —— 原因见 `handleSend` 里的详细说明
 * （带 `tools` 的后续请求会被思考模式要求回传那一轮的思维链，而我们拿不出来）。
 * 配置还没加载到或异常时按 8 轮；结束后照旧走"最后一轮强制作答"。
 */
const FALLBACK_TOOL_ROUNDS = 8;
const MIN_TOOL_ROUNDS = 2;
const MAX_TOOL_ROUNDS = 20;
/** 剩余工具上下文预算低于这个值就不再继续查，直接把已有结果交给模型作答。 */
const MIN_TOOL_CONTINUE_TOKENS = 256;

/**
 * 前端看门狗：这么久没有收到任何流活动（正文增量或活动心跳）就判定卡住。
 *
 * 比后端的空闲超时（30 秒）**稍长一点**，让后端先报错 ——
 * 后端能给出具体原因，前端只能给一句通用提示。
 * 前端这一层存在的意义是"后端也失效时"的兜底：事件没送达、进程被挂起、
 * 或者哪天后端逻辑被改坏了。**没有它，按钮会永远停在"正在思考"，用户只能重启。**
 */
const STREAM_IDLE_MS = 45_000;

/** 没有思考快照时传给面板的稳定空对象（避免每次渲染新建引用）。 */
const EMPTY_REASONING: Record<string, string> = {};

interface AiAssistantProps {
  /** 当前模块 id（App 里的 visibleModuleId）；用于让助手知道"用户现在在哪" */
  activeModuleId: string | null;
}

/** 当前对话在下一轮请求前的上下文预算占用估算（展示用，真实发送预算以 builtTurn 为准）。 */
export interface AiContextUsage {
  usedTokens: number;
  budgetTokens: number;
  percent: number;
  windowTokens: number;
}

export function AiAssistant({ activeModuleId }: AiAssistantProps) {
  const { t } = useTranslation('ai');
  /** 快捷提问在"没配服务商"时面板不会打开，只能靠 toast 传达 */
  const { showToast } = useToast();
  const [isOpen, setIsOpen] = useState(false);
  /**
   * **按模块隔离**的会话历史：每个模块一份，切换模块就换一套，没有就是空的。
   * 用「模块 id → 消息数组」而不是单一数组，是为了让"在垃圾清理聊过的话"
   * 不会出现在旧驱动的面板里（Evan 反馈过这个串台）。
   */
  const [historyByModule, setHistoryByModule] = useState<Record<string, AiChatMessage[]>>({});
  /** 与 state 同步的即时镜像：发送前可能刚 await 过加载，不能读渲染闭包里的旧值。 */
  const historyByModuleRef = useRef<Record<string, AiChatMessage[]>>({});
  historyByModuleRef.current = historyByModule;
  const updateModuleHistory = useCallback(
    (moduleId: string, updater: (messages: AiChatMessage[]) => AiChatMessage[]) => {
      const previous = historyByModuleRef.current;
      const nextForModule = updater(previous[moduleId] ?? []);
      historyByModuleRef.current = { ...previous, [moduleId]: nextForModule };
      setHistoryByModule(historyByModuleRef.current);
    },
    [],
  );
  /**
   * 某模块的会话上下文**是否已压缩**（存在滚动摘要）。
   * 只服务于面板顶部的低干扰标记；摘要本体仍在 ref 里，不改这里避免每次发送整份状态进渲染。
   */
  const [compressedByModule, setCompressedByModule] = useState<Record<string, boolean>>({});
  /** 某个模块是否还有更早的历史没加载（界面据此显示「加载更早」） */
  const [hasEarlierByModule, setHasEarlierByModule] = useState<Record<string, boolean>>({});
  const [isLoadingEarlier, setIsLoadingEarlier] = useState(false);
  /** 同步锁：按钮 disabled 要等下一次渲染，同一帧的第二次点击/重试只能靠 ref 立即挡住。 */
  const loadingEarlierRef = useRef(false);
  /** 「清空对话」的二次确认（清空是**所有日期**，不能只靠点一下） */
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  // 流式增量拼起来的"正在生成的回答"。它不进历史 —— 只有命令返回的完整正文才入库，
  // 这样即使漏掉几个事件，最终内容也不会残缺。
  const [streamingText, setStreamingText] = useState('');
  // 正在流式生成的思考过程。只用于展示，不写入消息/磁盘；规则同上，按帧合并更新。
  const [streamingReasoning, setStreamingReasoning] = useState('');
  /**
   * 已落定回答的思考过程快照：模块 → (消息 id → 思考内容)。
   *
   * **只在内存里**：刷新/重启后消失；清空对话、重试截断时随消息一起清理。
   * 它是展示用的副本，不代表协议要求的 `reasoningContent`（那个按原规则随消息落盘回传）。
   */
  const [reasoningByModule, setReasoningByModule] = useState<
    Record<string, Record<string, string>>
  >({});

  // 流式增量先攒在 ref 里，按动画帧合并后再写入 state。
  // 后端每个 SSE 分片发一个事件，不合并的话每片都会让整个面板重渲染一次；
  // 按帧合并后最多每帧渲染一次，肉眼仍然是连续打字。正文与思考共用一个帧调度。
  const streamBufferRef = useRef('');
  const reasoningBufferRef = useRef('');
  const streamFlushHandleRef = useRef<number | null>(null);
  const flushStreamingBuffer = useCallback(() => {
    streamFlushHandleRef.current = null;
    const bufferedText = streamBufferRef.current;
    const bufferedReasoning = reasoningBufferRef.current;
    streamBufferRef.current = '';
    reasoningBufferRef.current = '';
    if (bufferedText) setStreamingText((previous) => previous + bufferedText);
    if (bufferedReasoning) setStreamingReasoning((previous) => previous + bufferedReasoning);
  }, []);
  /** 丢弃尚未落盘的增量：在 streamingText/streamingReasoning 被整体清空的那些时机调用，
      否则挂起的那一帧会在清空之后又把旧文字贴回来。 */
  const discardStreamingBuffer = useCallback(() => {
    if (streamFlushHandleRef.current !== null) {
      cancelAnimationFrame(streamFlushHandleRef.current);
      streamFlushHandleRef.current = null;
    }
    streamBufferRef.current = '';
    reasoningBufferRef.current = '';
  }, []);
  // 卸载时取消未落地的帧，避免对已卸载组件 setState
  useEffect(() => () => {
    if (streamFlushHandleRef.current !== null) cancelAnimationFrame(streamFlushHandleRef.current);
  }, []);

  // 用 ref 保存"正在请求"的标记，避免快速连点导致并发请求
  const sendingRef = useRef(false);
  /** 当前这一轮发送的停止控制器；没有在发送时为 null（「停止」按钮据此取消）。 */
  const activeAbortRef = useRef<SendAbort | null>(null);
  /** 清空对话时递增；旧的异步请求在每个 await 后都要对不上这个代次并停止回写。 */
  const generationRef = useRef(0);
  // 已经向磁盘要过历史的模块，避免来回切换时反复读文件
  const loadedModulesRef = useRef<Set<string>>(new Set());
  /** 每个模块只允许一个正在进行的首次加载；handleSend 会等待同一 Promise，避免绕过加载。 */
  const loadingModulesRef = useRef<Map<string, Promise<void>>>(new Map());
  /** 每个模块“加载更早”的游标（后端给出，前端不再自己算日期）。 */
  const earlierCursorByModuleRef = useRef<Record<string, string | null>>({});
  /**
   * 每个模块一份滚动摘要状态（按模块隔离，和 historyByModule 同一生命周期）。
   * 只是增量折叠用的内部状态，不参与渲染 —— 放 ref 里避免每次发送都多一轮重渲染。
   * 重试/清空会改写历史，必须同步清掉对应状态。
   */
  const summaryStateByModuleRef = useRef<Record<string, HistorySummaryState>>({});
  /**
   * 清掉某模块的摘要状态与「已压缩」标记。
   * 重试截断历史、清空对话都会改写历史，不清理的话旧摘要会继续带进下一次请求。
   */
  const resetModuleSummary = useCallback((moduleId: string) => {
    delete summaryStateByModuleRef.current[moduleId];
    setCompressedByModule((previous) => {
      if (!previous[moduleId]) return previous;
      const next = { ...previous };
      delete next[moduleId];
      return next;
    });
  }, []);

  /** 记住某条回答的思考过程快照（只在本次运行内可展开查看，不落盘）。
      每模块按最近 30 条 / 20 万字符裁剪，超出丢最旧，避免长聊时内存只增不减。 */
  const rememberReasoning = useCallback(
    (moduleId: string, messageId: string | undefined, reasoning: string | undefined) => {
      const text = reasoning?.trim();
      if (!messageId || !text) return;
      setReasoningByModule((previous) => ({
        ...previous,
        [moduleId]: trimReasoningEntries({ ...(previous[moduleId] ?? {}), [messageId]: text }),
      }));
    },
    [],
  );

  /** 重试截断后只保留仍在历史里的思考快照，被截掉的消息不再保留。 */
  const retainReasoningForMessages = useCallback(
    (moduleId: string, messages: AiChatMessage[]) => {
      setReasoningByModule((previous) => {
        const current = previous[moduleId];
        if (!current) return previous;
        const keptIds = new Set(messages.map((message) => message.id).filter(Boolean));
        const next = Object.fromEntries(
          Object.entries(current).filter(([messageId]) => keptIds.has(messageId)),
        );
        if (Object.keys(next).length === Object.keys(current).length) return previous;
        return { ...previous, [moduleId]: next };
      });
    },
    [],
  );

  /** 清空某模块的思考快照（清空对话时用）。 */
  const clearModuleReasoning = useCallback((moduleId: string) => {
    setReasoningByModule((previous) => {
      if (!previous[moduleId]) return previous;
      const next = { ...previous };
      delete next[moduleId];
      return next;
    });
  }, []);

  /**
   * 每个模块一份会话 id：同一对话的多轮请求共用一个值，「清空对话」后换新。
   * 只活在内存里 —— 它不是密钥，也不该跨重启沿用（重启本来就是新会话）。
   */
  const sessionIdByModuleRef = useRef<Record<string, string>>({});
  const getSessionId = useCallback((moduleId: string) => {
    const existing = sessionIdByModuleRef.current[moduleId];
    if (existing) return existing;
    // 官方示例用 ses_ 前缀；uuid 用 Webview 原生能力，不引新依赖
    const generated = `ses_${crypto.randomUUID()}`;
    sessionIdByModuleRef.current[moduleId] = generated;
    return generated;
  }, []);

  const moduleName = useMemo(() => getModuleDisplayName(activeModuleId), [activeModuleId]);

  /**
   * 当前实际使用的模型与服务商，只用于**显示**。
   *
   * 必须让用户看得到：出问题时（答得差、报错）第一句话一定是"这是什么模型"。
   * 每次打开面板时读一次 —— 用户可能在设置里改过配置，面板还开着。
   */
  /**
   * 当前配置（整份）。存整份而不是一段显示文本，是因为面板还要据此判断：
   * 有没有配置密钥、有哪些模型可选、当前选的是哪个 —— 没配置时要禁用输入与发送。
   */
  const [aiConfig, setAiConfig] = useState<AiPublicConfig | null>(null);

  const reloadAiConfig = useCallback(async () => {
    try {
      setAiConfig(await getAiConfig());
    } catch (error) {
      console.error('读取当前 AI 配置失败:', error);
    }
  }, []);

  /**
   * 面板已 portal 到 document.body（见 AiChatPanel），和模块卡彻底解耦 ——
   * 原来"面板打开时关掉模块磨砂"的规避手段已经不需要了，对应 CSS 规则也已移除。
   */

  // 挂载时先读一次：否则在「打开过面板」之前，aiConfig 一直是 null，
  // canChat 恒为 false —— 快捷提问会被误判成「没配服务商」。
  // 关掉入口再打开会让本组件重新挂载，状态清空，这条就是那个 bug 的直接修复。
  useEffect(() => {
    void reloadAiConfig();
  }, [reloadAiConfig]);

  // 订阅「AI 配置已变更」：设置页保存 / 切换档案 / 删除档案 / 换数据目录后都会广播。
  // 只在打开面板时刷新是不够的：刚配好服务商就直接点快捷提问，那条路径不经过面板，
  // 判断用的还是旧值，会被误拦（Evan 反馈过）。
  useEffect(() => subscribeAiConfig(() => void reloadAiConfig()), [reloadAiConfig]);

  // 打开面板时刷新：用户可能刚在设置里改过配置
  useEffect(() => {
    if (!isOpen) return;
    void reloadAiConfig();
  }, [isOpen, reloadAiConfig]);

  /** 当前档案：显示与判断都以它为准。 */
  const activeProfile = useMemo(
    () =>
      aiConfig
        ? aiConfig.profiles.find((item) => item.id === aiConfig.activeProfileId) ?? aiConfig.profiles[0]
        : undefined,
    [aiConfig],
  );
  /** 思维链只在这个完整签名一致时回传；仅 profileId 相同不够。 */
  const activeProducer = useMemo(
    () => (activeProfile ? producerForProfile(activeProfile) : null),
    [activeProfile],
  );
  /** 自动按模型名推断，或使用设置页的全局手动档位；0 表示自动。 */
  const contextWindowTokens = useMemo(
    () => resolveContextWindowTokens(activeProfile?.model ?? '', aiConfig?.contextWindowTokens),
    [activeProfile?.model, aiConfig?.contextWindowTokens],
  );

  /**
   * 能不能对话：**配好服务商即可**，不再要求必须有密钥。
   * 本地模型（Ollama / LM Studio / vLLM）本来就不需要鉴权，用 hasApiKey 判断会把它们
   * 误拦成"没配置服务商"；云端漏填密钥会在第一次请求时收到明确的 401 提示。
   */
  const canChat = Boolean(activeProfile?.providerId);

  /** 就地切换模型：写回当前档案，下一句话即生效。 */
  const handleSwitchModel = useCallback(
    async (model: string) => {
      if (!activeProfile || !aiConfig) return;
      try {
        const next = await saveAiProfile({
          id: activeProfile.id,
          name: activeProfile.name,
          providerId: activeProfile.providerId,
          baseUrl: activeProfile.baseUrl,
          model,
          apiKey: '', // 留空 = 不改动已保存的密钥
          // 原样带回：这一项用户在设置里配过，切换模型不该把它清掉
          reasoningEffort: activeProfile.reasoningEffort,
        });
        setAiConfig(next);
        // 设置页可能正开着，它那份配置是挂载时的快照。不广播的话用户随后在设置页
        // 点「保存」，会用旧模型把刚切好的值写回去 —— 表现就是"模型没切成功"。
        notifyAiConfigChanged();
      } catch (error) {
        // 写回失败必须让人看见：下拉框看起来已经切过去了，其实没生效
        setErrorMessage(t('switchModelFailed', { message: String(error) }));
      }
    },
    [activeProfile, aiConfig, t],
  );
  const currentHistory = historyByModule[activeModuleId ?? ''] ?? [];
  /**
   * 输入区旁的上下文占用：只在已有对话时显示，估算的是“现在再发一轮”的基础上下文
   * （不含用户尚未输入的新问题）。工具声明预留与真实请求同一口径。
   * 依赖历史/摘要标记/配置变化触发重算，不随流式每个增量重复 run。
   */
  const contextUsage = useMemo<AiContextUsage | null>(() => {
    if (!activeModuleId || currentHistory.length === 0) return null;
    return estimateBaselineContextUsage(
      activeModuleId,
      currentHistory,
      summaryStateByModuleRef.current[activeModuleId],
      activeProducer,
      Boolean(aiConfig?.allowFileRead),
      contextWindowTokens,
    );
  }, [
    activeModuleId,
    currentHistory,
    activeProducer,
    aiConfig?.allowFileRead,
    contextWindowTokens,
    compressedByModule,
  ]);

  /** 写一条消息到该模块的历史（内存）。补齐稳定 id 与 at，并把同一个对象返回给落盘复用。 */
  const pushMessage = useCallback((moduleId: string, message: AiChatMessage) => {
    const stamped = stampMessage(message);
    updateModuleHistory(moduleId, (messages) => [...messages, stamped]);
    return stamped;
  }, [updateModuleHistory]);

  /**
   * 首次进入某个模块时读取最近一页历史、持久化摘要和游标。
   * 页面从中间切开时把开头连续的 assistant 一并补入，尽量让内存从一轮的用户消息开始。
   * 读取失败只记日志并解除 Promise，不把整个助手卡死；下次发送会再尝试加载。
   */
  const ensureModuleLoaded = useCallback(async (moduleId: string): Promise<void> => {
    if (!moduleId || loadedModulesRef.current.has(moduleId)) return;
    const pending = loadingModulesRef.current.get(moduleId);
    if (pending) return pending;
    const generation = generationRef.current;
    const taskRef: { current?: Promise<void> } = {};
    const task = (async () => {
      try {
        let page = await loadAiSessionPage(moduleId, null, HISTORY_PAGE_SIZE);
        if (generationRef.current !== generation) return;
        let messages = page.messages;
        let cursor = page.nextCursor;
        let hasMore = page.hasMore;
        while (
          messages[0]?.role === 'assistant' &&
          hasMore &&
          cursor &&
          messages.length < MAX_LOADED_HISTORY
        ) {
          const older = await loadAiSessionPage(moduleId, cursor, HISTORY_PAGE_SIZE);
          if (generationRef.current !== generation) return;
          messages = [...older.messages, ...messages];
          cursor = older.nextCursor;
          hasMore = older.hasMore;
          if (older.messages.length === 0) break;
        }
        const restored = await restoreMessages(messages);
        if (generationRef.current !== generation) return;
        let summary: Awaited<ReturnType<typeof loadAiSummary>> = null;
        try {
          summary = await loadAiSummary(moduleId);
        } catch (error) {
          console.error('读取 AI 历史摘要失败:', error);
        }
        if (generationRef.current !== generation) return;
        updateModuleHistory(moduleId, (current) => mergeRestoredMessages(restored, current));
        if (restored.length > 0 && summary) {
          summaryStateByModuleRef.current[moduleId] = summary;
          const hasSummary = summary.entries.length > 0;
          setCompressedByModule((previous) =>
            Boolean(previous[moduleId]) === hasSummary
              ? previous
              : { ...previous, [moduleId]: hasSummary },
          );
        } else if (restored.length === 0) {
          resetModuleSummary(moduleId);
          // 消息已不存在时，旧的摘要缓存不能留着；否则下次新对话可能把上一条对话的摘要读回来。
          if (summary) {
            void saveAiSummary(moduleId, emptySummaryState()).catch((error) =>
              console.error('清理 AI 历史摘要失败:', error),
            );
          }
        }
        earlierCursorByModuleRef.current[moduleId] = hasMore ? cursor : null;
        setHasEarlierByModule((previous) => ({
          ...previous,
          [moduleId]: hasMore && Boolean(cursor),
        }));
        loadedModulesRef.current.add(moduleId);
      } catch (error) {
        console.error('读取 AI 会话历史失败:', error);
      } finally {
        // 清空后可能已经为同一模块启动了新一代加载；只能删除自己这一条，
        // 不能把新加载的 Promise 从表里误删（否则同模块会并发读两次）。
        if (taskRef.current && loadingModulesRef.current.get(moduleId) === taskRef.current) {
          loadingModulesRef.current.delete(moduleId);
        }
      }
    })();
    taskRef.current = task;
    loadingModulesRef.current.set(moduleId, task);
    return task;
  }, [resetModuleSummary, updateModuleHistory]);

  useEffect(() => {
    const moduleId = activeModuleId ?? '';
    if (moduleId) void ensureModuleLoaded(moduleId);
  }, [activeModuleId, ensureModuleLoaded]);

  /**
   * 待确认的清理提案。**它不是历史消息**：卡片带回调、不可序列化，
   * 所以只作为临时状态展示在消息列表末尾，确认或取消后即消失。
   * `propose_delete`（用户明确要求删除）与 `suggest_cleanup`（评估后的建议清单）共用这一份状态。
   */
  const [pendingDelete, setPendingDelete] = useState<AiDeleteProposal | null>(null);
  /** 提案序号：每次新提案递增，作为卡片 key 让勾选状态从"全选"重新开始 */
  const proposalSeqRef = useRef(0);
  /** 最近一次删除结果，同样只在本次会话里展示 */
  const [deleteResult, setDeleteResult] = useState<AiDeleteOutcome | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  /**
   * 当前模块 id 的 ref。
   *
   * 异步回调（流式增量、删除结果、请求失败）落地时，闭包里的 activeModuleId 是**发起时**的值，
   * 要判断"用户现在还在不在那个模块"只能靠 ref。不在那个模块时就不要往界面上写 ——
   * 否则在 A 模块问出来的回答、错误、删除结果会显示到 B 模块的面板上。
   */
  const activeModuleIdRef = useRef(activeModuleId);
  activeModuleIdRef.current = activeModuleId;

  // 切模块时清掉上一个模块残留的提案、结果卡片、错误提示与流式正文。
  // 不清就会出现：在垃圾清理里生成的删除提案，切到旧驱动后**卡片还留在面板上**，
  // 用户点确认才发现"当前模块没有删除能力" —— 看着像旧驱动也能触发删除，其实是串台。
  // 流式正文同理：它是"当前这一轮"的临时内容，在 A 里生成中切到 B 时不该出现在 B 上。
  useEffect(() => {
    setPendingDelete(null);
    setDeleteResult(null);
    // 错误提示同样是"上一个模块的"：不清就会串到别的模块对话框里
    setErrorMessage('');
    discardStreamingBuffer();
    setStreamingText('');
    setStreamingReasoning('');
  }, [activeModuleId, discardStreamingBuffer]);

  /**
   * 推一条消息并**同时落盘**：工具执行结果也要进历史，否则切走再回来就看不到。
   *
   * `extra` 带三件事：
   *   - `reasoningContent`：思考模式的思维链，后续请求必须原样回传，否则 400；
   *   - `localToolOutput`：这条是本地生成的工具结果，发出去时按用户侧内容处理；
   *   - `producedBy`：模型身份签名 —— 换档案/服务商/地址/模型后不再回传旧思维链。
   */
  const pushAndPersist = useCallback(
    (
      moduleId: string,
      content: string,
      extra?: {
        reasoningContent?: string;
        localToolOutput?: boolean;
        producedBy?: AiChatProducer;
        /** 后端回传的实际模型名，只在界面显示 */
        model?: string;
      },
    ) => {
      const message = stampMessage({
        role: 'assistant' as const,
        content,
        reasoningContent: extra?.reasoningContent,
        localToolOutput: extra?.localToolOutput,
        producedBy: extra?.producedBy,
        model: extra?.model,
      });
      pushMessage(moduleId, message);
      void appendAiSessionMessage(moduleId, localDateKey(), {
        id: message.id,
        role: 'assistant' as const,
        content: message.content,
        at: message.at ?? Date.now(),
        reasoningContent: message.reasoningContent,
        localToolOutput: message.localToolOutput,
        producedBy: message.producedBy,
      }).catch((error) => console.error('写入 AI 会话历史失败:', error));
      return message;
    },
    [pushMessage],
  );

  /** 用户完成二次确认后：只执行卡片里勾选出来的那部分。 */
  const handleConfirmDelete = useCallback(async (selectedIds: string[]) => {
    if (!pendingDelete) return;
    const { moduleId, items } = pendingDelete;
    // 只接受卡片里列出的 id：防止越权或陈旧子集进入模块删除流程
    const allowedIds = new Set(items.map((item) => item.id));
    const ids = selectedIds.filter((id) => allowedIds.has(id));
    if (ids.length === 0) return;
    const actions = getModuleActions(moduleId);
    if (!actions?.deleteItems) {
      // 走到这里说明提案所属的模块已经不可用（多半是切了模块或模块被卸载）。
      // 明确告诉用户原因与怎么办，不要只让卡片默默消失。
      setDeleteResult({
        deletedCount: 0,
        failures: [{ name: '', reason: t('delete.wrongModule') }],
      });
      setPendingDelete(null);
      return;
    }
    setIsDeleting(true);
    const generation = generationRef.current;
    try {
      const outcome = await actions.deleteItems(ids);
      // 删除执行期间若用户清空了会话，旧结果不能再写回新对话。
      if (generationRef.current !== generation) return;
      // 用户可能在删除执行期间切走了模块：结果卡片只贴给发起时那个模块看，
      // 文字记录照旧落进该模块历史（切回去能看到这次删除确实发生过）。
      if (activeModuleIdRef.current === moduleId) setDeleteResult(outcome);
      // 结果卡片是临时的（带回调、不可序列化），所以另外落一条文字记录：
      // 否则用户切走模块再回来，会以为"这次删除根本没发生过"。
      pushAndPersist(
        moduleId,
        outcome.failures.length > 0
          ? t('delete.persistedWithFailures', {
              count: outcome.deletedCount,
              failed: outcome.failures.length,
            })
          : t('delete.persisted', { count: outcome.deletedCount }),
        // 这是本地生成的操作结果，不是模型发言；不打标记会让下一轮带 tools 的请求
        // 把它当成缺少 reasoning_content 的 assistant，服务端可能直接 400。
        { localToolOutput: true },
      );
    } catch (error) {
      // 失败也要给用户一个明确交代，而不是卡片消失、什么都没发生
      if (generationRef.current === generation && activeModuleIdRef.current === moduleId) {
        setDeleteResult({ deletedCount: 0, failures: [{ name: '', reason: String(error) }] });
      } else {
        console.error('执行删除失败（用户已切走模块）:', error);
      }
    } finally {
      setIsDeleting(false);
      setPendingDelete(null);
    }
  }, [pendingDelete, pushAndPersist, t]);

  /**
   * 用户点卡片「取消」：卡片只是临时状态，直接清空会让这段对话失去记录 ——
   * 下一轮模型不知道这次清理已被取消，可能重复建议或答非所问。
   * 因此和删除结果一样落一条本地记录（含项数和名称），作为后续对话的上下文。
   */
  const handleCancelDelete = useCallback(() => {
    if (!pendingDelete) return;
    const { moduleId, items } = pendingDelete;
    setPendingDelete(null);
    // 列表太长时只保留前几项，完整清单本来也已在建议卡片里展示过，避免把上下文撑满。
    const listedNames = items.slice(0, 8).map((item) => item.label).join(', ');
    const names = items.length > 8 ? `${listedNames} ...` : listedNames;
    pushAndPersist(
      moduleId,
      t('delete.cancelled', { count: items.length, names }),
      { localToolOutput: true },
    );
  }, [pendingDelete, pushAndPersist, t]);

  /**
   * 执行模型请求的工具调用，把结果作为一条**本地消息**写进对话。
   *
   * 结果文案由这里生成、不交给模型转述 —— 做了什么、影响了几项，
   * 一律以本地事实为准，避免出现"AI 说自己删了、其实没删"。
   *
   * `allowedTools` 是**本轮声明给模型的那几个工具**：执行前必须再卡一遍。
   */
  const runToolCalls = useCallback(
    async (
      moduleId: string,
      calls: AiToolCall[],
      allowedTools: string[],
      isCancelled: () => boolean,
    ): Promise<{ texts: string[]; messages: AiChatMessage[]; changedData: boolean }> => {
      const actions = getModuleActions(moduleId);
      // 结果既落进对话，也收集起来还给调用方 ——
      // 只读工具跑完之后要**带着这些结果再问模型一轮**，它才能据此作答。
      // 只显示工具输出、不给模型下一次机会的话，用户看到的就是一堆原始数据、没有结论。
      const texts: string[] = [];
      const messages: AiChatMessage[] = [];
      /** 是否真的改动了数据（勾选 / 删除提案）。只读工具不会把它置为 true。 */
      let changedData = false;
      const report = (text: string) => {
        texts.push(text);
        // 标成"本地工具结果"：发请求时会转成用户侧内容 ——
        // 否则它就是一条没有 reasoning_content 的 assistant，带 tools 的请求会被 400 拒掉。
        messages.push(pushAndPersist(moduleId, text, { localToolOutput: true }));
      };

      for (const call of calls) {
        // 清空对话/卸载后立刻停止；已经异步返回的文件读取结果也不能再写回历史。
        if (isCancelled()) break;
        // ⚠️ 第二道闸只做在"声明"那一层是不够的：模型可以在正文里直接写出一段调用，
        // 后端的内联兜底会把它解析出来 —— 那条路径根本不经过工具声明。
        // 它落到 select_items 上就是**直接改勾选、没有任何确认环节**，所以执行前必须再挡一次。
        if (!allowedTools.includes(call.name)) continue;
        const rawIds = (call.arguments as { ids?: unknown }).ids;
        const ids = Array.isArray(rawIds)
          ? rawIds.filter((id): id is string => typeof id === 'string')
          : [];

        // 本机文件只读工具：不依赖任何模块，白名单已经保证只有用户打开开关后才会到这里。
        // 失败不抛给外层（抛了整轮对话直接报错），而是当成一条工具结果交给模型，
        // 让它如实告诉用户"路径不存在/没权限/是敏感文件/暂不支持提取"。
        if (call.name === TOOL_LIST_DIRECTORY) {
          const args = call.arguments as { path?: unknown; limit?: unknown };
          const path = typeof args.path === 'string' ? args.path : '';
          const limit = Number.isFinite(Number(args.limit)) ? Math.trunc(Number(args.limit)) : undefined;
          try {
            const listing = await aiListDirectory(path, limit);
            if (isCancelled()) break;
            report(formatDirectoryListing(listing, t));
          } catch (error) {
            if (isCancelled()) break;
            report(formatFileToolError(error, t));
          }
          continue;
        }

        if (call.name === TOOL_READ_FILE) {
          const args = call.arguments as {
            path?: unknown;
            start_line?: unknown;
            max_lines?: unknown;
          };
          const path = typeof args.path === 'string' ? args.path : '';
          const startLine = Number.isFinite(Number(args.start_line))
            ? Math.trunc(Number(args.start_line))
            : undefined;
          const maxLines = Number.isFinite(Number(args.max_lines))
            ? Math.trunc(Number(args.max_lines))
            : undefined;
          try {
            const result = await aiReadFile(path, startLine, maxLines);
            if (isCancelled()) break;
            report(formatReadFileResult(result, t));
          } catch (error) {
            if (isCancelled()) break;
            report(formatFileToolError(error, t));
          }
          continue;
        }

        // 只读读取：**先把结果落进对话**，模型下一轮就能引用这些内容。
        // 这两个工具不改任何东西，所以不受"必须用户明确要求"的限制。
        if (call.name === 'read_items') {
          // ⚠️ 失败原因**分开报**。这三种情况的排查方向完全不同：
          // 没登记 / 没实现 / 数据为空。合成一句"没有读到内容"，
          // 会让问题看起来像"功能没做"，排查时白绕很多圈。
          if (!actions) {
            report(t('tool.moduleNotReady', { module: moduleId }));
            continue;
          }
          if (!actions.readItems) {
            report(t('tool.readNotProvided', { module: moduleId }));
            continue;
          }
          const args = call.arguments as { target_id?: unknown; offset?: unknown; limit?: unknown };
          const targetId = typeof args.target_id === 'string' ? args.target_id : '';
          // 取整：模型偶尔会给出小数，不取整的话分页边界会重复或漏条
          const offset = Math.max(0, Math.trunc(Number(args.offset)) || 0);
          // 上限 100：再大就把上下文吃光了，而"看得多"并不等于"答得准"
          const limit = Math.min(100, Math.max(1, Number(args.limit) || 30));
          const page = actions.readItems(targetId, offset, limit);
          if (!page || page.lines.length === 0) {
            // 翻过末尾 ≠ 没有内容：工具说明让模型"加大 offset 再要"，它照做而出界时，
            // 回一句"可能已经不存在"会把它带偏（转而去猜别的条目），这里如实说"到头了"。
            if (page && page.total > 0 && offset >= page.total) {
              report(t('tool.readEnd', { total: page.total }));
            } else {
              report(t(emptyReadMessageKey(moduleId), { module: moduleId }));
            }
            continue;
          }
          report(formatReadPage(page, offset));
          continue;
        }

        if (call.name === 'read_item_detail') {
          if (!actions) {
            report(t('tool.moduleNotReady', { module: moduleId }));
            continue;
          }
          if (!actions.readItemDetail) {
            report(t('tool.detailNotProvided', { module: moduleId }));
            continue;
          }
          const args = call.arguments as { item_id?: unknown };
          const itemId = typeof args.item_id === 'string' ? args.item_id : '';
          const detail = actions.readItemDetail(itemId);
          report(detail || t(emptyReadMessageKey(moduleId), { module: moduleId }));
          continue;
        }

        // 一律拿 id 反查模块当前数据：提案到执行之间用户可能又改过勾选、模块可能重扫过，
        // 解析不到的项直接剔除，绝不照着旧 id 硬执行。
        const resolved = actions?.resolveTargets?.(ids) ?? [];
        // 标注了不可操作原因的项（系统托管、更新进行中等）不进入勾选/建议/删除流程，
        // 只保留在模块摘要里供模型解释；这里统一过滤，避免每个工具各写一份判断。
        const actionable = resolved.filter((target) => !target.blockedReason);
        const noActionableMessage = resolved.length > 0
          ? t('tool.notActionable')
          : t('tool.selectNotFound');

        if (call.name === 'select_items') {
          // ⚠️ 模块没登记"勾选"动作时**必须挡在这里**：`?.()` 是静默 no-op，
          // 而下面会照报"已按你的要求勾选 N 项" —— 那就成了**谎报已执行**（项目最忌讳的）。
          // 正常路径到不了这里（没登记就不声明、执行层白名单也会挡），这是最后一道兜底，
          // 用来保证"说了已勾选就一定真的勾了"。
          if (!actions?.selectItems) {
            report(t('tool.selectNotProvided', { module: moduleId }));
            continue;
          }
          if (actionable.length === 0) {
            report(noActionableMessage);
            continue;
          }
          actions.selectItems(actionable.map((target) => target.id));
          changedData = true;
          report(
            t('tool.selected', {
              count: actionable.length,
              names: actionable.map((target) => target.label).join('、'),
            }),
          );
          continue;
        }

        if (call.name === 'propose_delete') {
          // 同理：模块没有"删除"能力时**不要弹卡片** —— 弹了也执行不了，
          // 用户点确认只会拿到一句"当前模块未提供删除能力"（那个报错应该在确认前就说清）。
          if (!actions?.deleteItems) {
            report(t('tool.deleteNotProvided', { module: moduleId }));
            continue;
          }
          if (actionable.length === 0) {
            report(noActionableMessage);
            continue;
          }
          // **不执行**，只弹出确认卡片 —— AI 只能提案，执行权在用户手里
          setDeleteResult(null);
          setPendingDelete({
            key: ++proposalSeqRef.current,
            moduleId,
            source: 'propose',
            items: actionable,
          });
          changedData = true;
          continue;
        }

        if (call.name === TOOL_SUGGEST_CLEANUP) {
          if (!actions?.deleteItems) {
            report(t('tool.deleteNotProvided', { module: moduleId }));
            continue;
          }
          if (actionable.length === 0) {
            report(noActionableMessage);
            continue;
          }
          // 只是展示"可勾选建议清单"：不删除、不勾选、**不结束工具循环**，
          // 模型还要继续把文字判断说完；用户勾选并二次确认后才会真正执行删除。
          setDeleteResult(null);
          setPendingDelete({
            key: ++proposalSeqRef.current,
            moduleId,
            source: 'suggest',
            items: actionable,
          });
          report(
            t('tool.suggested', {
              count: actionable.length,
              names: actionable.map((target) => target.label).join('、'),
            }),
          );
        }
      }

      return { texts, messages, changedData };
    },
    [pushAndPersist, t],
  );

  const handleSend = useCallback(
    async (
      text: string,
      images: AttachedImage[] = [],
      historyOverride?: AiChatMessage[],
      // 从"用户自己展开看到的那一行"发起的提问：数据就在问句里，本轮不查数据（见 aiAsk.ts）
      skipLookup = false,
      documents: AiChatDocument[] = [],
    ) => {
      if (sendingRef.current) return;
      sendingRef.current = true;
      const generation = generationRef.current;
      const isCurrent = () => generationRef.current === generation;
      /** 停止控制器：用户点「停止生成」后 aborted 置位，所有 await 后的检查都靠它退出 */
      const abort = new SendAbort();
      activeAbortRef.current = abort;
      // 本次发送是否仍然有效：既没被清空对话作废（代次），也没被用户停止
      const isActive = () => isCurrent() && !abort.aborted;
      // 记住这一轮"要不要查数据"：重试同一问时要沿用（见 handleRetry）
      lastSkipLookupRef.current = skipLookup;

      // 抓一份"发送时"的模块、配置与身份签名：用户可能在生成过程中切模块/改配置，
      // 这一轮必须按发起时的快照完成，结果也只能落回发起时那个模块。
      const moduleId = activeModuleId ?? '';
      const sessionId = getSessionId(moduleId);
      const producer = activeProducer;
      const allowFileRead = Boolean(aiConfig?.allowFileRead);
      const windowTokens = contextWindowTokens;
      const streamId = `s${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setIsSending(true);
      setErrorMessage('');
      setStreamingText('');
      setStreamingReasoning('');

      try {
        // 首次历史/摘要还在读盘时先等它完成：否则发送会拿空历史构造请求，
        // 随后加载返回又可能覆盖刚发出的新消息。同一个模块的等待共用 ensure 的 Promise。
        await ensureModuleLoaded(moduleId);
        if (!isActive()) return;
        const history = historyOverride ?? historyByModuleRef.current[moduleId] ?? [];
        const toolPolicy = buildToolPolicy({
          actions: getModuleActions(moduleId),
          // ⚠️ 必须传**转换前**的历史：请求里的工具查询结果已被转成用户侧消息
          history,
          userText: text,
          skipLookup,
          fileReadEnabled: allowFileRead,
        });
        const tools = toolPolicy.declared;
        const maxToolRounds = Math.min(
          MAX_TOOL_ROUNDS,
          Math.max(
            MIN_TOOL_ROUNDS,
            Math.trunc(aiConfig?.maxToolRounds ?? FALLBACK_TOOL_ROUNDS) || FALLBACK_TOOL_ROUNDS,
          ),
        );
        const forcedAnswerPrompt = t('tool.answerFromKnowledge');
        const previousSummary = summaryStateByModuleRef.current[moduleId];
        const builtTurn = buildTurnMessages(
          history,
          text,
          images,
          moduleId,
          producer,
          previousSummary,
          skipLookup,
          allowFileRead,
          tools.length > 0,
          forcedAnswerPrompt,
          windowTokens,
          documents,
        );
        if (builtTurn.overBudget) {
          if (activeModuleIdRef.current === moduleId) setErrorMessage(t('contextTooLong'));
          return;
        }

        // 用户原文与图片先入内存/落盘。正文保留原文，不把"[已附加 N 张图片]"拼进去：
        // 这样重试时可以原样重发文字，缩略图由 images 恢复。
        const userMessage = stampMessage({
          role: 'user' as const,
          content: text,
          images: images.map((image) => ({ mediaType: image.mediaType, dataBase64: image.base64 })),
          documents: documents.length > 0 ? documents : undefined,
        });
        pushMessage(moduleId, userMessage);
        // 等用户消息落盘后再发模型请求：失败重试时磁盘顺序始终是「用户在前、助手在后」。
        await persistUserTurn(moduleId, userMessage, images);
        if (!isActive()) return;

        summaryStateByModuleRef.current[moduleId] = builtTurn.summaryState;
        const compressed = builtTurn.summaryState.entries.length > 0;
        setCompressedByModule((previous) =>
          Boolean(previous[moduleId]) === compressed
            ? previous
            : { ...previous, [moduleId]: compressed },
        );
        // 之前有摘要、这次预算变宽后所有轮都重新进入 kept：必须把空状态写回去，
        // 否则磁盘上的旧摘要会在下次重启时又冒出来，与 kept 历史重复。
        if (compressed || Boolean(previousSummary?.entries.length)) {
          // 摘要是派生缓存，写盘失败只让重启后回退为从已加载历史重建，不阻断本轮。
          // 这里等待写盘完成，保证连续发送时后一次的摘要不会被前一次迟到的写入覆盖。
          try {
            await saveAiSummary(moduleId, builtTurn.summaryState);
          } catch (error) {
            console.error('保存 AI 历史摘要失败:', error);
          }
          if (!isActive()) return;
        }

        // 后续工具轮维护的是**原始消息**（本地结果带 localToolOutput），每轮发送前
        // 统一经过 normalizeOutboundMessages：本地结果转用户侧、连续角色合并、思维链过滤。
        let turnMessages = builtTurn.rawTurn;
        let remainingToolTokens = builtTurn.remainingToolTokens;
        let previousToolFingerprint = '';
        let stopToolUse = false;
        let forcedAnswerRequested = false;

        try {
          // 一轮 = 一次允许调用工具的模型请求；最后固定再给一轮强制作答。
          for (let round = 0; round <= maxToolRounds; round += 1) {
            if (!isActive()) return;
            const isFinalAnswerRound = round === maxToolRounds || stopToolUse;
            // ⚠️ 只有第一轮声明 tools：DeepSeek 思考模式要求带 tools 的请求回传所有历史
            // assistant 的 reasoning_content，而当前工具结果不是标准 tool_calls 协议。
            // 后续轮靠文本兜底表达读取意图，不再声明 tools；写工具也只在声明轮放行。
            let roundTools = round === 0 && !stopToolUse ? tools : [];

            if (isFinalAnswerRound && !forcedAnswerRequested) {
              turnMessages = [
                ...turnMessages,
                { role: 'user' as const, content: forcedAnswerPrompt },
              ];
              forcedAnswerRequested = true;
            }

            const onDelta = (delta: string) => {
              if (!isActive() || activeModuleIdRef.current !== moduleId) return;
              streamBufferRef.current += delta;
              if (streamFlushHandleRef.current === null) {
                streamFlushHandleRef.current = requestAnimationFrame(flushStreamingBuffer);
              }
            };
            const onReasoning = (fragment: string) => {
              if (!isActive() || activeModuleIdRef.current !== moduleId) return;
              reasoningBufferRef.current += fragment;
              if (streamFlushHandleRef.current === null) {
                streamFlushHandleRef.current = requestAnimationFrame(flushStreamingBuffer);
              }
            };
            const callModel = (attemptTools: string[]) => {
              // 每一轮都从同一套归一化函数生成请求消息；工具结果在原始侧追加后再转换，
              // 避免手写 assistant 消息绕过本地结果/思维链规则。
              const outbound = [
                builtTurn.systemMessage,
                ...normalizeOutboundMessages(turnMessages, producer),
              ];
              return requestStreamReply({
                streamId: `${streamId}-r${round}-${attemptTools.length}`,
                messages: outbound,
                tools: attemptTools,
                sessionId,
                timeoutMessage: t('streamTimeout'),
                abort,
                onDelta,
                onReasoning,
              });
            };

            let reply: AiChatReply;
            try {
              reply = await callModel(roundTools);
            } catch (error) {
              if (!isActive()) return;
              // 兜底：万一仍撞上必须回传 reasoning_content 的 400，摘掉工具重试一次。
              if (roundTools.length === 0 || !/reasoning_content/i.test(String(error))) throw error;
              console.warn('服务端要求回传思维链，本轮改为不带工具重试:', error);
              roundTools = [];
              reply = await callModel(roundTools);
            }
            if (!isActive()) return;

            const calls = reply.toolCalls ?? [];
            if (calls.length === 0) {
              // 没有工具调用 = 这一轮就是答案；签名为当前模型快照。
              const message = pushAndPersist(moduleId, reply.content, {
                reasoningContent: reply.reasoningContent,
                producedBy: producer ?? undefined,
                model: reply.model,
              });
              // 思考过程快照只留在本次运行内存里，刷新即消失（不随消息落盘展示字段）
              rememberReasoning(moduleId, message.id, reply.reasoningContent);
              return;
            }

            // 已经是强制作答轮/预算耗尽/原地打转：不再执行新工具，有正文就收尾，
            // 否则明确给一句“没得出结论”，不能让用户对着空回复发愣。
            if (isFinalAnswerRound) {
              if (reply.content.trim()) {
                const message = pushAndPersist(moduleId, reply.content, {
                  reasoningContent: reply.reasoningContent,
                  producedBy: producer ?? undefined,
                  model: reply.model,
                });
                rememberReasoning(moduleId, message.id, reply.reasoningContent);
              } else {
                pushAndPersist(moduleId, t('tool.noConclusion'), { localToolOutput: true });
              }
              return;
            }

            // 这一轮已经结束、接下来要执行工具：立刻清掉流式正文与思考。
            // 不清就会出现两个问题：工具执行期间还挂着上一轮的思考/正文；
            // 下一轮请求的增量又拼在上一轮后面（含 continue 跳过的分支）。
            discardStreamingBuffer();
            setStreamingText('');
            setStreamingReasoning('');

            // 执行前按「本轮可执行白名单」再过滤一次：
            // 只读工具（含已开启的文件工具）任何时候都算；会改数据的工具只随声明轮放行。
            const { texts, messages: resultMessages, changedData } = await runToolCalls(
              moduleId,
              calls,
              toolsForRound(toolPolicy, roundTools),
              () => !isActive(),
            );
            if (!isActive()) return;

            // 会改数据的动作到此为止：勾选已经改了、删除提案在等用户确认。
            if (changedData) return;

            const fingerprint = texts.join('\n');
            const madeNoProgress =
              texts.length === 0 || (fingerprint.length > 0 && fingerprint === previousToolFingerprint);
            if (madeNoProgress) {
              // 不把无进展/重复结果再喂给模型，下一轮明确要求用已有知识作答。
              stopToolUse = true;
              continue;
            }
            previousToolFingerprint = fingerprint;

            // 只截断“发给模型的副本”；完整结果已经落进对话与磁盘。
            // 截断按整次对话累计的工具预算计算，不能每轮都重新放行 8000。
            const fitted = fitToolMessagesForTurn(resultMessages, remainingToolTokens);
            if (fitted.messages.length === 0) {
              stopToolUse = true;
              continue;
            }
            turnMessages = [...turnMessages, ...fitted.messages];
            remainingToolTokens = Math.max(0, remainingToolTokens - fitted.usedTokens);
            if (remainingToolTokens < MIN_TOOL_CONTINUE_TOKENS) stopToolUse = true;
          }
        } catch (error) {
          // 用户主动停止：半截回复直接丢弃，不弹错误框（用户自己点的停止不是故障）
          if (!isActive() || isStreamAbortedError(error)) return;
          // 失败时保留用户输入在历史里，方便直接重试；错误单独展示，不混进对话正文。
          if (activeModuleIdRef.current === moduleId) {
            setErrorMessage(String(error));
          } else {
            console.error('AI 请求失败（用户已切走模块）:', error);
          }
        }
      } catch (error) {
        // 用户主动停止触发的结束不应展示成错误
        if (!isActive() || isStreamAbortedError(error)) return;
        // ensureModuleLoaded 自己已兜底日志；这里接住构建/写盘等意外，避免永远停在发送态。
        if (activeModuleIdRef.current === moduleId) {
          setErrorMessage(String(error));
        } else {
          console.error('AI 发送流程失败:', error);
        }
      } finally {
        // 监听、看门狗与停止控制器的清理：只有当前代次才能回收发送态，
        // 否则清空后新发起的请求会被旧请求的 finally 错误解锁。
        if (activeAbortRef.current === abort) activeAbortRef.current = null;
        if (isCurrent()) {
          discardStreamingBuffer();
          setStreamingText('');
          setStreamingReasoning('');
          sendingRef.current = false;
          setIsSending(false);
        }
      }
    },
    [
      activeModuleId,
      activeProducer,
      aiConfig,
      contextWindowTokens,
      discardStreamingBuffer,
      ensureModuleLoaded,
      flushStreamingBuffer,
      getSessionId,
      pushAndPersist,
      pushMessage,
      rememberReasoning,
      runToolCalls,
      t,
    ],
  );

  /** 停止当前生成：丢弃半截回复，保留用户提问，并让后端断开连接。 */
  const handleStop = useCallback(() => {
    activeAbortRef.current?.abort();
  }, []);

  /**
   * 重试某条用户消息：磁盘与内存都截断到它之前，再用原文字和原图片重发一次。
   * 只截内存会让旧回答在下次重启后复活，所以必须先成功后端截断。
   */
  const handleRetry = useCallback(
    async (index: number) => {
      if (sendingRef.current || isLoadingEarlier || loadingEarlierRef.current) return;
      const moduleId = activeModuleId ?? '';
      const history = historyByModuleRef.current[moduleId] ?? [];
      const target = history[index];
      if (!target || target.role !== 'user') return;
      const targetId = target.id;
      if (!targetId) {
        setErrorMessage('这条历史消息缺少标识，无法安全重试，请清空对话后重新提问');
        return;
      }
      const skipLookup = index === history.length - 1 && lastSkipLookupRef.current;
      const truncated = history.slice(0, index);
      sendingRef.current = true;
      setIsSending(true);
      setErrorMessage('');
      try {
        await truncateAiSessionFrom(moduleId, targetId, target.at);
        updateModuleHistory(moduleId, () => truncated);
        // 思考快照只展示仍在历史里的消息：被截掉的那几条不再保留
        retainReasoningForMessages(moduleId, truncated);
        // 摘要是从旧历史派生的缓存，重试截断后必须一起清掉；后端截断命令已删除摘要文件。
        resetModuleSummary(moduleId);
        setPendingDelete(null);
        setDeleteResult(null);
        const retryImages: AttachedImage[] = (target.images ?? []).map((image) => ({
          mediaType: image.mediaType,
          base64: image.dataBase64,
          previewUrl: `data:${image.mediaType};base64,${image.dataBase64}`,
        }));
        const retryText = stripLegacyImagePlaceholder(target.content, target.images?.length ?? 0);
        const retryDocuments = target.documents ?? [];
        // handleSend 自己会置发送态；先放掉这里的临时占用，避免被防并发逻辑挡住。
        sendingRef.current = false;
        setIsSending(false);
        void handleSend(retryText, retryImages, truncated, skipLookup, retryDocuments);
      } catch (error) {
        sendingRef.current = false;
        setIsSending(false);
        setErrorMessage(String(error));
      }
    },
    [activeModuleId, handleSend, isLoadingEarlier, resetModuleSummary, retainReasoningForMessages, updateModuleHistory],
  );

  /** 重试最近一次提问：从后往前找最后一条用户消息，走与单条重试同一条路径。 */
  const handleRetryLast = useCallback(() => {
    const moduleId = activeModuleId ?? '';
    const history = historyByModuleRef.current[moduleId] ?? [];
    for (let index = history.length - 1; index >= 0; index -= 1) {
      if (history[index].role === 'user') {
        void handleRetry(index);
        return;
      }
    }
  }, [activeModuleId, handleRetry]);

  /**
   * 加载更早的消息：只使用后端游标，不按日期跳页。
   * 每次把“当前页开头的 assistant”补到它所属轮的用户消息，避免把一轮摘要拆成半截。
   */
  const handleLoadEarlier = useCallback(async () => {
    const moduleId = activeModuleId ?? '';
    const cursor = earlierCursorByModuleRef.current[moduleId];
    if (!moduleId || isLoadingEarlier || loadingEarlierRef.current || sendingRef.current || !cursor) return;
    const generation = generationRef.current;
    const currentLength = (historyByModuleRef.current[moduleId] ?? []).length;
    if (currentLength >= MAX_LOADED_HISTORY) {
      setHasEarlierByModule((previous) => ({ ...previous, [moduleId]: false }));
      return;
    }

    loadingEarlierRef.current = true;
    setIsLoadingEarlier(true);
    try {
      let page = await loadAiSessionPage(moduleId, cursor, HISTORY_PAGE_SIZE);
      if (generationRef.current !== generation) return;
      let pageMessages = page.messages;
      let nextCursor = page.nextCursor;
      let hasMore = page.hasMore;
      while (
        pageMessages[0]?.role === 'assistant' &&
        hasMore &&
        nextCursor &&
        currentLength + pageMessages.length < MAX_LOADED_HISTORY
      ) {
        const older = await loadAiSessionPage(moduleId, nextCursor, HISTORY_PAGE_SIZE);
        if (generationRef.current !== generation) return;
        pageMessages = [...older.messages, ...pageMessages];
        nextCursor = older.nextCursor;
        hasMore = older.hasMore;
        if (older.messages.length === 0) break;
      }
      const restored = await restoreMessages(pageMessages);
      if (generationRef.current !== generation) return;
      updateModuleHistory(moduleId, (current) => {
        const existingIds = new Set(current.map((message) => message.id).filter(Boolean));
        const olderOnly = restored.filter((message) => !message.id || !existingIds.has(message.id));
        // 超出内存上限就丢掉最早的（剩下的会随滚动摘要进 prompt）。
        return [...olderOnly, ...current].slice(-MAX_LOADED_HISTORY);
      });
      const mergedLength = (historyByModuleRef.current[moduleId] ?? []).length;
      const canLoadMore = hasMore && Boolean(nextCursor) && mergedLength < MAX_LOADED_HISTORY;
      earlierCursorByModuleRef.current[moduleId] = canLoadMore ? nextCursor : null;
      setHasEarlierByModule((previous) => ({ ...previous, [moduleId]: canLoadMore }));
    } catch (error) {
      if (generationRef.current !== generation) return;
      // 游标失效（如历史被重写）时停止继续翻页，避免拿错位数据拼进上下文。
      console.error('加载更早的对话失败:', error);
      earlierCursorByModuleRef.current[moduleId] = null;
      setHasEarlierByModule((previous) => ({ ...previous, [moduleId]: false }));
    } finally {
      loadingEarlierRef.current = false;
      setIsLoadingEarlier(false);
    }
  }, [activeModuleId, isLoadingEarlier, updateModuleHistory]);

  /** 点「清空」只负责弹确认；生成过程中不开放清空，避免和历史回写交叉。 */
  const handleClearRequest = useCallback(() => {
    if (sendingRef.current || isDeleting || isLoadingEarlier || loadingEarlierRef.current) return;
    setShowClearConfirm(true);
  }, [isDeleting, isLoadingEarlier]);

  /**
   * 确认后真正清空：**内存与磁盘一起清，而且是该模块的所有日期**。
   * 同时递增代次，作废任何仍在校验/等待中的旧请求回写。
   */
  const handleClearConfirmed = useCallback(async () => {
    const moduleId = activeModuleId ?? '';
    if (sendingRef.current || isLoadingEarlier || loadingEarlierRef.current) return;
    setShowClearConfirm(false);
    // 等后端把整个模块目录删完再放开输入：否则清空命令与紧接着的新消息追加会竞争，
    // 可能把刚发的新对话也一起删掉，或旧文件晚于清空重新出现。
    sendingRef.current = true;
    setIsSending(true);
    generationRef.current += 1;
    // 作废可能还在读盘/逐张回读附件的旧加载；下次发送会为这个模块重新建加载任务。
    loadedModulesRef.current.delete(moduleId);
    loadingModulesRef.current.delete(moduleId);
    discardStreamingBuffer();
    setStreamingText('');
    setStreamingReasoning('');
    // 清空对话 = 开一段新会话：会话 id 必须换，否则新对话还粘着上一段的路由/缓存
    delete sessionIdByModuleRef.current[moduleId];
    // 摘要状态引用的是旧历史，不清就会把已清空的内容继续带进下一次请求
    resetModuleSummary(moduleId);
    // 思考快照同理：属于已清空的对话，不能留给下一段
    clearModuleReasoning(moduleId);
    earlierCursorByModuleRef.current[moduleId] = null;
    updateModuleHistory(moduleId, () => []);
    setPendingDelete(null);
    setDeleteResult(null);
    setHasEarlierByModule((previous) => ({ ...previous, [moduleId]: false }));
    setErrorMessage('');
    try {
      await clearAiModuleSession(moduleId);
    } catch (error) {
      console.error('清空 AI 会话历史失败:', error);
      if (activeModuleIdRef.current === moduleId) setErrorMessage(String(error));
    } finally {
      sendingRef.current = false;
      setIsSending(false);
    }
  }, [
    activeModuleId,
    clearModuleReasoning,
    discardStreamingBuffer,
    isLoadingEarlier,
    resetModuleSummary,
    updateModuleHistory,
  ]);

  const handleToggle = useCallback(() => {
    setIsOpen((previous) => !previous);
  }, []);

  // 悬浮球的拖拽/贴边/持久化全在 hook 里，这里只把「点击要做什么」注进去。
  // 面板位置不跟着球走（Evan 明确要求），所以 hook 不碰面板那一半。
  const {
    positionStyle: ballPositionStyle,
    isDragging: isBallDragging,
    handleClick: handleBallClick,
    handlePointerDown: handleBallPointerDown,
    handlePointerMove: handleBallPointerMove,
    handlePointerUp: handleBallPointerUp,
    handlePointerCancel: handleBallPointerCancel,
  } = useBallPosition(handleToggle);

  // "AI" 小气泡只在鼠标悬停时出现：一直挂着会挡住列表右侧的操作图标。
  // 不做「点击后展示两秒」—— 点击球会直接开面板、球随即卸载，气泡没机会展示；
  // 而且鼠标还停在球上时定时消失会很突兀，hover 本身就是临时的。
  const [isBallHovered, setIsBallHovered] = useState(false);

  // 模块里的「咨询 AI 助手」按钮 → 打开面板并直接发送，用户不用再打一遍。
  // 用 id 去重：同一个问题连点两次也要能触发两次，但又不能被重建的 handleSend 重复触发。
  const askRequest = useAiAskRequest();
  const lastAskIdRef = useRef(0);
  /**
   * 上一次发送是不是"不用查数据"（从弹窗明细那一行发起的提问）。
   *
   * 重试时要沿用同一条规则，否则同一问重试会变成另一种行为（先去查、碰壁，再作答）。
   * 只记最近一条：重试更早的历史消息不带这个标记 —— 那种情况很少见，最坏也只是多查一次。
   */
  const lastSkipLookupRef = useRef(false);
  useEffect(() => {
    if (!askRequest || askRequest.id === lastAskIdRef.current) return;

    // aiConfig === null 表示**还不知道**（没读回来），不等于「没配服务商」。
    // 这里不能消费这次请求：补一次加载，等配置回来这个 effect 会重跑
    // （aiConfig 在依赖里），那时才能判断。
    if (!aiConfig) {
      void reloadAiConfig();
      return;
    }

    lastAskIdRef.current = askRequest.id;

    // 上一条还在回答：handleSend 为了防并发会直接返回，这次提问就被悄悄吞掉了 ——
    // 面板照样打开、请求照样清掉，用户以为已经问出去了。必须明确告知。
    if (sendingRef.current) {
      showToast({ type: 'warning', title: t('askBusy'), description: t('askBusyHint') });
      clearAiAsk();
      return;
    }

    // ⚠️ 没配好服务商时**什么都不做**：不弹面板、不入库、不发请求。
    // 快捷提问是从模块里点的，弹出一个空面板再报错，用户会以为问题已经发出去了；
    // 更糟的是那句话会被写进会话历史（面板一开就已经落盘）。
    // 这里只给一条提示（面板不打开，所以只能用 toast 传达），并清掉这次请求 ——
    // 否则用户配好服务商后它会自己"补发"，那是另一种意外。
    if (!canChat) {
      showToast({
        type: 'warning',
        title: t('needConfigPlaceholder'),
        description: t('needConfigHint'),
      });
      clearAiAsk();
      return;
    }

    setIsOpen(true);
    void handleSend(askRequest.text, [], undefined, askRequest.skipLookup);
    clearAiAsk();
  }, [askRequest, aiConfig, reloadAiConfig, handleSend, canChat, showToast, t]);

  return (
    /* AnimatePresence 负责"离场动画"：React 卸载节点时它会把 exit 播完再移除。
       两个子节点都要有稳定 key，否则切换时会被当成同一个节点、动画不触发。 */
    <AnimatePresence mode="wait">
      {isOpen ? (
        <AiChatPanel
          key="panel"
          messages={currentHistory}
          streamingText={streamingText}
          streamingReasoning={streamingReasoning}
          reasoningByMessage={reasoningByModule[activeModuleId ?? ''] ?? EMPTY_REASONING}
          pendingDelete={pendingDelete}
          deleteResult={deleteResult}
          isDeleting={isDeleting}
          onConfirmDelete={(selectedIds) => void handleConfirmDelete(selectedIds)}
          onCancelDelete={handleCancelDelete}
          onRetry={handleRetry}
          isSending={isSending}
          errorMessage={errorMessage}
          onRetryLast={handleRetryLast}
          moduleName={moduleName}
          contextCompressed={Boolean(compressedByModule[activeModuleId ?? ''])}
          contextUsage={contextUsage}
          modelOptions={activeProfile?.models ?? []}
          activeModel={activeProfile?.model ?? ''}
          canChat={canChat}
          onSwitchModel={handleSwitchModel}
          onSend={(text, attached, attachedDocuments) =>
            void handleSend(text, attached, undefined, false, attachedDocuments)
          }
          onStop={handleStop}
          onCollapse={handleToggle}
          onClear={handleClearRequest}
          hasEarlier={(hasEarlierByModule[activeModuleId ?? ''] ?? false) && currentHistory.length > 0}
          isLoadingEarlier={isLoadingEarlier}
          onLoadEarlier={() => void handleLoadEarlier()}
          isClearConfirmOpen={showClearConfirm}
          onConfirmClear={handleClearConfirmed}
          onCancelClear={() => setShowClearConfirm(false)}
        />
      ) : (
        <motion.button
          key="ball"
          type="button"
          initial={{ opacity: 0, scale: 0.6 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.6 }}
          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          /* 悬停/按下的缩放交给 framer-motion（不再写 CSS 的 hover:scale-*，否则两者会打架） */
          whileHover={{ scale: 1.06 }}
          whileTap={{ scale: 0.94 }}
          /* 气泡的显隐只跟着悬停走，拖拽时由下面的条件强制收起 */
          onHoverStart={() => setIsBallHovered(true)}
          onHoverEnd={() => setIsBallHovered(false)}
          /* 拖拽尾巴由 hook 吞掉，不会误开面板 */
          onClick={handleBallClick}
          onPointerDown={handleBallPointerDown}
          onPointerMove={handleBallPointerMove}
          onPointerUp={handleBallPointerUp}
          onPointerCancel={handleBallPointerCancel}
          /* 定位（贴边 / 纵坐标 / 默认垂直居中）全由 useBallPosition 给内联样式，
             这里只留 fixed 与外观：不再写任何定位类，也不写 transform ——
             framer-motion 会往同一元素写 inline transform，两处 transform 必然打架。 */
          style={ballPositionStyle}
          title={t('ballTitle')}
          aria-label={t('ballTitle')}
          /* touch-none 阻止触屏手势抢走 pointer 事件，否则拖两下页面先滚了。
             静止时用 pointer 而不是 grab：这个球的首要操作是点开面板，
             常驻抓手光标会让人以为它只能拖、不能点（Evan 反馈）。拖拽中仍显示 grabbing。 */
          className={`glass-item fixed z-40 flex h-11 w-11 touch-none items-center justify-center rounded-full border border-[var(--border-color)] bg-[var(--bg-elevated)] text-[var(--brand-green)] shadow-lg ${
            isBallDragging ? 'cursor-grabbing' : 'cursor-pointer'
          }`}
        >
          {/* 上方的小气泡：只在悬停时出现，不再一直挂着占地方。
              居中不用 transform：motion 元素自己会写 inline transform，
              交给「左右都贴 0 + margin auto + w-fit」更稳。 */}
          <AnimatePresence>
            {isBallHovered && !isBallDragging && (
              <motion.span
                aria-hidden="true"
                initial={{ opacity: 0, scale: 0.7, y: 6 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.7, y: 6 }}
                transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                className="pointer-events-none absolute bottom-full left-0 right-0 mx-auto mb-2 w-fit"
              >
                <span className="relative block rounded-lg border border-[var(--brand-green-20)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[0.72rem] font-medium leading-4 text-[var(--brand-green)] shadow-sm">
                  {t('ballBadge')}
                  {/* 指向小球的小尖角：旋转 45° 的方块只留底边与右边，拼出朝下三角。 */}
                  <span className="absolute left-1/2 top-full h-1.5 w-1.5 -translate-x-1/2 -translate-y-[0.21rem] rotate-45 border-b border-r border-[var(--brand-green-20)] bg-[var(--bg-elevated)]" />
                </span>
              </motion.span>
            )}
          </AnimatePresence>
          {/* 图标要比别处大一号：这个 SVG 的 viewBox 是 24 格，但图形本身只占
              中间一带（左右各让出 4 格、底部让出 6 格），所以 h-5 渲染出来
              可见的机器人还不到 14px，放在 44px 的圆里显得很空。
              提到 h-7 之后实际大小才和相邻的其他图标相当。 */}
          <AiMarkIcon className="h-7 w-7" />
        </motion.button>
      )}
    </AnimatePresence>
  );
}

// ============================================================================
// 发送流程里的几个步骤
//
// 拆出来不是因为"看起来长"，而是这几步各自有独立的约束（谁能声明工具、什么必须
// 先于什么、失败时怎么办），混在一个函数里改一处很容易碰坏另一处。
// ============================================================================

/**
 * 组装发给模型的这一轮基础消息：
 *   system 提示 + 滚动摘要数据块（如有）+ 预算内最近若干整轮 + 本次提问。
 *
 * 预算口径是「整次请求」而不是只裁旧历史：system、模块摘要、滚动摘要、工具声明预留、
 * 当前提问和保留历史全部计入当前窗口档位的输入预算；若仍超，再缩历史并重新折叠摘要。
 * 返回的 `rawTurn` 保留原始消息角色与 localToolOutput 标记，后续工具轮必须继续走
 * `normalizeOutboundMessages`，不能手拼请求消息。
 */
export function buildTurnMessages(
  history: AiChatMessage[],
  text: string,
  images: AttachedImage[],
  moduleId: string,
  activeProducer: AiChatProducer | null,
  previousSummary: HistorySummaryState | undefined,
  skipLookup = false,
  fileReadEnabled = false,
  toolsDeclared = false,
  forcedAnswerPrompt = '',
  contextWindowTokens = DEFAULT_CONTEXT_WINDOW_TOKENS,
  documents: AiChatDocument[] = [],
): {
  messages: AiChatMessage[];
  rawTurn: AiChatMessage[];
  systemMessage: AiChatMessage;
  summaryState: HistorySummaryState;
  remainingToolTokens: number;
  overBudget: boolean;
} {
  const tokenBudget = contextTokenBudgetForWindow(contextWindowTokens);
  const inputBudget = tokenBudget.inputTokens;
  const maxHistoryBudget = tokenBudget.historyTokens;
  const maxToolOutputBudget = tokenBudget.toolOutputTokens;
  const dataSummary = getModuleDataSummary(moduleId);
  const systemText = buildSystemPrompt(
    moduleId,
    dataSummary,
    skipLookup,
    fileReadEnabled,
  );
  const systemMessage: AiChatMessage = { role: 'system', content: systemText };
  const currentUser: AiChatMessage = {
    role: 'user',
    content: text,
    images:
      images.length > 0
        ? images.map((image) => ({ mediaType: image.mediaType, dataBase64: image.base64 }))
        : undefined,
    documents: documents.length > 0 ? documents : undefined,
  };
  const toolReserve = toolsDeclared ? TOOL_SCHEMA_TOKEN_RESERVE : 0;
  const summaryReserve = SUMMARY_MAX_CHARS + 512;
  // 强制作答提示可能只在最后一轮/预算耗尽时才追加，但必须从一开始就从工具预算里扣掉，
  // 否则工具副本刚好用满总预算时，这条提示会把最后一轮推过输入预算。额外留 8 token 给消息间换行。
  const forcedAnswerReserve = forcedAnswerPrompt
    ? estimateRequestMessageTokens({ role: 'user', content: forcedAnswerPrompt }, activeProducer) + 8
    : 0;
  const fixedTokens =
    estimateTokens(systemText) + estimateRequestMessageTokens(currentUser, activeProducer);
  let historyBudget = Math.min(
    maxHistoryBudget,
    Math.max(
      0,
      inputBudget - toolReserve - summaryReserve - fixedTokens - forcedAnswerReserve,
    ),
  );
  let window = buildHistoryWindow(history, previousSummary, {
    budgetTokens: historyBudget,
    // 本次提问带图时，历史里只保留文字（旧图全部剥掉），避免重发两张 base64 图
    hasCurrentImages: images.length > 0,
    estimateMessage: (message) => estimateRequestMessageTokens(message, activeProducer),
  });
  let summaryText = formatHistorySummary(window.summaryState);
  let rawTurn: AiChatMessage[] = [
    ...(summaryText ? [{ role: 'user' as const, content: summaryText }] : []),
    ...window.kept,
    currentUser,
  ];
  let messages: AiChatMessage[] = [systemMessage, ...normalizeOutboundMessages(rawTurn, activeProducer)];
  let totalTokens = estimateOutboundMessages(messages) + toolReserve;

  // 预算口径可能因摘要变大而为负；逐步缩历史重算，最多几轮即可收敛（摘要还有硬上限）。
  for (
    let attempt = 0;
    attempt < 8 &&
    totalTokens + forcedAnswerReserve > inputBudget &&
    historyBudget > 0;
    attempt += 1
  ) {
    historyBudget = Math.max(
      0,
      historyBudget - (totalTokens + forcedAnswerReserve - inputBudget) - 64,
    );
    window = buildHistoryWindow(history, previousSummary, {
      budgetTokens: historyBudget,
      hasCurrentImages: images.length > 0,
      estimateMessage: (message) => estimateRequestMessageTokens(message, activeProducer),
    });
    summaryText = formatHistorySummary(window.summaryState);
    rawTurn = [
      ...(summaryText ? [{ role: 'user' as const, content: summaryText }] : []),
      ...window.kept,
      currentUser,
    ];
    messages = [systemMessage, ...normalizeOutboundMessages(rawTurn, activeProducer)];
    totalTokens = estimateOutboundMessages(messages) + toolReserve;
  }
  const overBudget = totalTokens + forcedAnswerReserve > inputBudget;
  return {
    messages,
    rawTurn,
    systemMessage,
    summaryState: window.summaryState,
    remainingToolTokens: overBudget
      ? 0
      : Math.max(
          0,
          Math.min(
            maxToolOutputBudget,
            inputBudget - totalTokens - forcedAnswerReserve,
          ),
        ),
    overBudget,
  };
}

/**
 * 估算“当前对话不再输入新内容时”的上下文占用，用于输入区旁的容量提示。
 * 只做展示，不提交新的摘要状态、不消耗预算；百分比封顶 100（超预算由发送时明确报错）。
 */
export function estimateBaselineContextUsage(
  moduleId: string,
  history: AiChatMessage[],
  previousSummary: HistorySummaryState | undefined,
  activeProducer: AiChatProducer | null,
  fileReadEnabled = false,
  contextWindowTokens = DEFAULT_CONTEXT_WINDOW_TOKENS,
): AiContextUsage {
  const tokenBudget = contextTokenBudgetForWindow(contextWindowTokens);
  const toolPolicy = buildToolPolicy({
    actions: getModuleActions(moduleId),
    history,
    userText: '',
    fileReadEnabled,
  });
  const toolsDeclared = toolPolicy.declared.length > 0;
  const built = buildTurnMessages(
    history,
    '',
    [],
    moduleId,
    activeProducer,
    previousSummary,
    false,
    fileReadEnabled,
    toolsDeclared,
    '',
    contextWindowTokens,
  );
  const usedTokens =
    estimateOutboundMessages(built.messages) +
    (toolsDeclared ? TOOL_SCHEMA_TOKEN_RESERVE : 0);
  return {
    usedTokens,
    budgetTokens: tokenBudget.inputTokens,
    windowTokens: tokenBudget.windowTokens,
    percent: Math.min(
      100,
      Math.round((usedTokens / tokenBudget.inputTokens) * 100),
    ),
  };
}

/** 这个模块当前有没有扫描数据（摘要为空 = 还没有）。用于把"空结果"的原因说清。 */
function moduleHasData(moduleId: string): boolean {
  return Boolean(getModuleDataSummary(moduleId)?.trim());
}

/**
 * 只读工具拿到空结果时，到底该说哪句话。
 *
 * ⚠️ 这两件事的下一步**完全不同**：模块还没扫描 → 让用户去扫描；没匹配到 → 换个条目问。
 * 混成一句"没有读到内容：这一项可能已经不存在，或者当前还没有扫描数据"，
 * 用户不知道该做什么，排查的人还得反过来猜 —— 这个坑实际踩了两次
 *（AI 模型空间的模型文件、旧驱动的驱动包，两次都不是"这一项不存在"）。
 */
function emptyReadMessageKey(moduleId: string): 'tool.readEmpty' | 'tool.moduleNoData' {
  return moduleHasData(moduleId) ? 'tool.readEmpty' : 'tool.moduleNoData';
}

/**
 * 把这一轮的用户消息写进磁盘：图片先落成文件，会话记录里只留文件名。
 * 失败只记控制台 —— 会话记录是附属能力，不能因为写盘失败就把这一轮对话拦下来。
 */
async function persistUserTurn(
  moduleId: string,
  userMessage: AiChatMessage,
  images: AttachedImage[],
): Promise<void> {
  try {
    const names = await Promise.all(
      images.map((image) => saveAiAttachment(image.base64, image.mediaType)),
    );
    await appendAiSessionMessage(moduleId, localDateKey(), {
      id: userMessage.id,
      role: 'user',
      content: userMessage.content,
      images: names,
      documents: userMessage.documents ?? [],
      at: userMessage.at ?? Date.now(),
    });
  } catch (error) {
    console.error('写入 AI 会话历史失败:', error);
  }
}

/**
 * 发一次流式请求并把增量交给 `onDelta` / `onReasoning`，最后返回模型回复。
 *
 * `messages` 在调用前已经归一化并放入预算；看门狗、事件监听与停止控制仍在这里统一收口。
 *
 * 这里集中了三件容易写错的事，所以单独成函数：
 *   1. **先挂监听再发请求** —— 否则首批增量可能赶在监听挂上之前就到了；
 *   2. **看门狗** —— 45 秒没有任何「流活动」就判定卡住并结束这一轮。它是"后端也失效时"的
 *      兜底（事件没送达、进程被挂起），没有它按钮会永远停在"正在思考"。
 *      注意「活动」不只是正文增量：思考模式下长时间只吐 `reasoning_content`、
 *      或流式 tool_calls 参数分片时，正文还没有字，后端会另发活动心跳；
 *   3. **无论成功失败都要解绑监听、清掉定时器** —— 一次对话留下一个永久监听器，
 *      下次的增量会被累加两遍。
 *
 * 停止由 `abort` 负责：它的 Promise 与请求/看门狗赛跑，先 settle 者决定这一轮结果。
 */
async function requestStreamReply(options: {
  streamId: string;
  /** 已经是完整请求消息（含 system、摘要、历史与当前轮） */
  messages: AiChatMessage[];
  tools: string[];
  /** 本次对话的会话 id，整轮工具循环复用同一个值 */
  sessionId: string;
  /** 看门狗触发时的提示语；由调用方传入，好跟着界面语言走 */
  timeoutMessage: string;
  /** 本轮发送的停止控制器 */
  abort: SendAbort;
  onDelta: (text: string) => void;
  /** 思考过程增量片段（不是累积全文） */
  onReasoning: (fragment: string) => void;
}): Promise<AiChatReply> {
  const {
    streamId,
    messages,
    tools,
    sessionId,
    timeoutMessage,
    abort,
    onDelta,
    onReasoning,
  } = options;
  // 已经被停止过就不必再发请求（例如上一轮刚被停止、循环还没退出）
  if (abort.aborted) throw new StreamAbortedError();
  let unlisten: (() => void) | null = null;
  let watchdogHandle: number | undefined;
  let rejectTimeout: ((error: Error) => void) | null = null;

  // 超时 Promise 先建好，之后每次「流还活着」的信号都重新计时。
  // 必须在发起请求前就布好，避免首批事件或超时竞态漏接。
  const timeoutPromise = new Promise<never>((_, reject) => {
    rejectTimeout = reject;
  });
  const abortPromise = abort.abortPromise();
  const resetWatchdog = () => {
    window.clearTimeout(watchdogHandle);
    watchdogHandle = window.setTimeout(
      () => rejectTimeout?.(new Error(timeoutMessage)),
      STREAM_IDLE_MS,
    );
  };

  try {
    // 先挂监听再发请求，否则首批增量可能在挂上之前就到了。
    // 正文增量、思考片段与活动心跳都算「服务端还在响应」，各自按 streamId 过滤掉别的请求。
    unlisten = await listenAiStream({
      onDelta: (delta) => {
        if (delta.streamId !== streamId) return;
        resetWatchdog();
        onDelta(delta.text);
      },
      onReasoning: (reasoning) => {
        if (reasoning.streamId !== streamId) return;
        resetWatchdog();
        onReasoning(reasoning.text);
      },
      onActivity: (activity) => {
        if (activity.streamId !== streamId) return;
        resetWatchdog();
      },
    });
    resetWatchdog();
    // 挂监听期间用户可能已经点了停止：这时不发请求，直接按已停止结束
    if (abort.aborted) throw new StreamAbortedError();

    // 登记当前请求：停止时后端按这个 streamId 取消；本函数结束时解除登记
    abort.setActiveStream(streamId);

    // 与看门狗、停止信号赛跑：任一先到就结束这一轮
    return await Promise.race([
      aiChatStream({ messages, tools, sessionId }, streamId),
      timeoutPromise,
      abortPromise,
    ]);
  } finally {
    // 清理看门狗：不清理虽然无害（已结束的 Promise 再 reject 是空操作），
    // 但会留一个无意义的定时器
    window.clearTimeout(watchdogHandle);
    // 必须取消监听：否则一次对话留下一个永久监听器，下次的增量会被累加两遍
    unlisten?.();
    abort.setActiveStream(null);
  }
}

/**
 * 把磁盘上的会话记录还原成界面用的消息（打开面板、以及「加载更早」都走它）。
 *
 * 附件要读回成 data URL：这样重开面板也能看到当时发的图。
 * 稳定 id、思维链、本地结果标记、模型身份签名四个字段也必须一起恢复 ——
 * 前者不回传会被服务端 400，第二个决定这条算 assistant 还是用户侧内容，
 * 第三个决定换服务商/模型之后它还要不要带出去。
 * `at` 只给界面用（插日期分隔线），请求构造不会带它。
 */
async function restoreMessages(stored: AiSessionMessage[]): Promise<AiChatMessage[]> {
  return Promise.all(
    stored.map(async (item) => {
      const carried = {
        id: item.id,
        at: item.at,
        reasoningContent: item.reasoningContent,
        localToolOutput: item.localToolOutput,
        producedBy: item.producedBy,
        documents: item.documents,
      };
      const names = item.images ?? [];
      if (names.length === 0) {
        return { role: item.role, content: item.content, ...carried };
      }
      const dataUrls = await Promise.all(names.map((name) => readAiAttachment(name)));
      return {
        role: item.role,
        content: stripLegacyImagePlaceholder(item.content, names.length),
        images: dataUrls
          .filter((url) => url.length > 0)
          .map((url) => ({ mediaType: 'image/jpeg', dataBase64: url.split(',')[1] ?? '' })),
        ...carried,
      };
    }),
  );
}

/** 给新消息补稳定 id 与时间戳；已有值保持不动，供内存与落盘共用同一条记录。 */
function stampMessage(message: AiChatMessage): AiChatMessage & { id: string; at: number } {
  return {
    ...message,
    id: message.id ?? crypto.randomUUID(),
    at: message.at ?? Date.now(),
  };
}

/**
 * 合并异步恢复的历史与内存里已有的消息：恢复的排前，重复 id 只保留已有项。
 * 这样用户在首次读盘期间发出的新消息不会被 `setState(restored)` 覆盖。
 */
function mergeRestoredMessages(
  restored: AiChatMessage[],
  current: AiChatMessage[],
): AiChatMessage[] {
  if (current.length === 0) return restored;
  const existingIds = new Set(current.map((message) => message.id).filter(Boolean));
  const olderOnly = restored.filter((message) => !message.id || !existingIds.has(message.id));
  return [...olderOnly, ...current];
}

/** 旧版本把图片占位符拼进了正文；重试或重新显示时只在确实有图的情况下去掉该后缀。 */
function stripLegacyImagePlaceholder(content: string, imageCount: number): string {
  if (imageCount <= 0) return content;
  const stripped = content.replace(/\n?\[已附加 \d+ 张图片\]\s*$/, '');
  return stripped.trim() ? stripped : '';
}
