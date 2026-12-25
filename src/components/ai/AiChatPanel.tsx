// ============================================================================
// AI 对话面板
//
// 交互要求（Evan 明确提过）：可收缩、**不能挡住各个模块的主页面**。
// 因此这里刻意做成：非模态浮层 + 可收缩成细条 + 不拦截底层交互。
// 只负责展示与输入，会话状态与请求都在 AiAssistant 里。
// ============================================================================

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, memo } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import { AlertCircle, Check, Copy, Droplet, Eraser, FileText, History, Loader2, Maximize2, Minimize2, Plus, RefreshCw, Send, Square, User, X } from 'lucide-react';
import { useTheme } from '../../contexts';
import { Select } from '../ui/Select';
import { Slider } from '../ui/Slider';
import { ConfirmDialog } from '../ConfirmDialog';
import i18n from '../../i18n';
import type { AiChatDocument, AiChatMessage } from '../../types/ai';
import { pickAiAttachments, type AiPickedAttachment } from '../../api/ai';
import { AiDeleteRequestCard } from './AiDeleteRequestCard';
import { AiDeleteResultCard } from './AiDeleteResultCard';
import { AiMarkIcon } from './AiMarkIcon';
import { AiReasoningBlock } from './AiReasoningBlock';
import { AiImagePreview } from './AiImagePreview';
import type { AiDeleteOutcome, AiDeleteProposal } from './moduleActionRegistry';
import { collectImageFiles, compressImage, type AttachedImage } from './imageAttach';
import { renderMarkdown } from './markdown';
import { usePanelSize } from './usePanelSize';
import { PANEL_OPACITY_MAX, PANEL_OPACITY_MIN, usePanelOpacity } from './usePanelOpacity';
import { formatSize } from '../../utils/format';
import { contextWindowLabel } from './aiHistory';

/**
 * 消息所属日期的显示文案（跨天加载后的日期分隔线用）。
 *
 * 用 `Intl.DateTimeFormat` 跟界面语言走，不自己拼"月/日"（各语言写法不同）。
 * 没有时间戳的旧数据返回空串 —— 那就干脆不插分隔线，比插错一条好。
 */
function formatDayLabel(at: number | undefined): string {
  if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return '';
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat(i18n.language, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(date);
}

/** 输入区容量提示的紧凑数字：只做展示，不追求精确单位换算。 */
function formatTokenCount(tokens: number): string {
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}K`;
  return String(Math.round(tokens));
}

const CONTEXT_RING_RADIUS = 6;
const CONTEXT_RING_CIRCUMFERENCE = 2 * Math.PI * CONTEXT_RING_RADIUS;

/**
 * 把原生选图读回的 data URL 还原成 File。
 * 复用与粘贴/拖入完全相同的压缩流程（`compressImage` 只认 File）。
 */
async function pickedImageToFile(image: AiPickedAttachment): Promise<File> {
  if (!image.dataUrl || !image.mediaType) throw new Error('图片附件数据不完整');
  const blob = await fetch(image.dataUrl).then((response) => response.blob());
  return new File([blob], image.name, { type: image.mediaType });
}

/**
 * 单条历史消息的「头像 + 气泡」。
 *
 * 抽成 memo 组件的原因：流式回答每帧都会更新 streamingText，父级消息列表跟着重渲染；
 * 不隔离的话**每条历史消息都要重新跑一遍 Markdown 解析**，多轮长对话里这是最重的开销。
 * 隔离后历史消息的 props 不变 → 直接跳过；Markdown 结果再按正文缓存，同一条只解析一次。
 */
const ChatMessageBody = memo(function ChatMessageBody({
  message,
  reasoningText,
  onPreviewImage,
}: {
  message: AiChatMessage;
  /** 该条回答的思考过程快照（只在本次运行内存里，不落盘；没有就不显示） */
  reasoningText?: string;
  onPreviewImage: (url: string) => void;
}) {
  const { t } = useTranslation('ai');
  const isUser = message.role === 'user';
  // 助手返回的是 Markdown，要渲染（走 React 节点，不用内联 HTML）；
  // 用户自己的输入按纯文本放，不解析 —— 免得手打的标记被吃掉。
  const rendered = useMemo(
    () => (isUser ? message.content : renderMarkdown(message.content)),
    [isUser, message.content],
  );

  return (
    <div className={`flex items-start gap-2 ${isUser ? 'flex-row-reverse' : ''}`}>
      <div
        className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full ${
          isUser ? 'bg-[var(--bg-hover)] text-[var(--text-muted)]' : ''
        }`}
      >
        {isUser ? (
          <User className="h-3.5 w-3.5" />
        ) : (
          /* AI 侧头像用应用 Logo：对话里的身份标识和窗口品牌统一 */
          <img src="/logo.svg" alt="" className="h-full w-full" draggable={false} />
        )}
      </div>
      {/* 头像右侧的列：思考过程块（若有）在上、气泡在下。宽度上限放在列上，
          气泡按内容收缩（用户侧靠 items-end、助手侧靠 items-start），与原来单气泡的观感一致。 */}
      <div
        className={`flex min-w-0 max-w-[80%] flex-col gap-1 ${isUser ? 'items-end' : 'items-start'}`}
      >
        {!isUser && reasoningText ? (
          <AiReasoningBlock text={reasoningText} thinking={false} />
        ) : null}
        <div
          /* 助手侧内容由 Markdown 渲染器自行控制换行（表格/段落的空白不能被 pre-wrap 撑乱）；
              用户手打的纯文本保留原换行。 */
          className={`min-w-0 max-w-full select-text break-words rounded-xl px-2.5 py-1.5 text-sm leading-relaxed ${
            isUser
              ? 'ai-user-bubble whitespace-pre-wrap bg-[var(--brand-green)] text-white'
              : 'bg-[var(--ai-bubble-bg)] text-[var(--text-primary)]'
          }`}
        >
          {/* 用户发的图片：缩略图在上、文字在下，点击放大。
              这里显示的是随消息一起存下来的图，所以重开面板也还在。 */}
          {isUser && message.images && message.images.length > 0 ? (
            <div className="mb-1.5 flex flex-wrap gap-1.5">
              {message.images.map((image, imageIndex) => (
                <button
                  key={imageIndex}
                  type="button"
                  onClick={() => onPreviewImage(`data:${image.mediaType};base64,${image.dataBase64}`)}
                  title={t('previewImage')}
                  className="overflow-hidden rounded-lg ring-1 ring-inset ring-white/30"
                >
                  <img
                    src={`data:${image.mediaType};base64,${image.dataBase64}`}
                    alt=""
                    className="h-16 w-16 object-cover transition-transform hover:scale-105"
                  />
                </button>
              ))}
            </div>
          ) : null}
          {isUser && message.documents && message.documents.length > 0 ? (
            <div className="mb-1.5 flex flex-wrap gap-1.5">
              {message.documents.map((document, documentIndex) => (
                <span
                  key={`${document.name}-${documentIndex}`}
                  title={document.truncated ? `${document.name}（内容过长，仅附前一部分）` : document.name}
                  className="inline-flex max-w-[14em] items-center gap-1 rounded-lg bg-black/10 px-2 py-1 text-[0.7rem] leading-none text-white/90"
                >
                  <FileText className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{document.name}</span>
                </span>
              ))}
            </div>
          ) : null}
          {rendered}
        </div>
      </div>
    </div>
  );
});

interface AiChatPanelProps {
  messages: AiChatMessage[];
  /** 正在流式生成的正文；为空表示这一轮还没开始出字 */
  streamingText: string;
  /** 正在流式生成的思考过程；为空表示这一轮没有思考或还没开始 */
  streamingReasoning: string;
  /** 已落定回答的思考过程快照（messageId → 思考内容；只在内存，不落盘） */
  reasoningByMessage: Record<string, string>;
  /** 待确认的清理提案（propose_delete 或 suggest_cleanup 共用）；非空时在消息列表下方显示卡片 */
  pendingDelete: AiDeleteProposal | null;
  /** 最近一次删除结果 */
  deleteResult: AiDeleteOutcome | null;
  /** 删除执行中：按钮都会禁用并转圈 */
  isDeleting: boolean;
  /** 二次确认通过后真正执行删除（ids 为用户最终勾选的子集） */
  onConfirmDelete: (selectedIds: string[]) => void;
  onCancelDelete: () => void;
  /** 重试某条用户消息（网络或接口出错时用）：组件只上报序号，截断与重发由上层决定 */
  onRetry: (index: number) => void;
  /** 重试最近一次提问 —— 错误提示旁边那个按钮用，用户不用去上面找 */
  onRetryLast: () => void;
  isSending: boolean;
  errorMessage: string;
  /** 当前模块显示名，只用于标题，让用户知道在跟"哪个模块的助手"说话 */
  moduleName: string;
  /** 当前会话历史是否已被滚动摘要压缩过（聊天流内的低干扰提示用） */
  contextCompressed: boolean;
  /** 当前对话的上下文预算占用估算；未开始对话时为 null */
  contextUsage: {
    usedTokens: number;
    budgetTokens: number;
    percent: number;
    windowTokens: number;
  } | null;
  /** 当前档案可选的模型，用于输入框旁的就地切换 */
  modelOptions: string[];
  activeModel: string;
  onSwitchModel: (model: string) => void;
  /** 是否已配置密钥。没配置时不允许输入，也不允许发送 —— 否则用户白打一串再吃一个报错 */
  canChat: boolean;
  /** images 为空时就是纯文字发送 */
  onSend: (text: string, images: AttachedImage[], documents: AiChatDocument[]) => void;
  /** 停止正在进行的生成（丢弃半截回复，用户提问保留在历史里） */
  onStop: () => void;
  onCollapse: () => void;
  /** 点「清空」：只负责**弹出二次确认**，不直接清 */
  onClear: () => void;
  /** 是否还有更早的历史没加载（顶部「加载更早」按钮） */
  hasEarlier: boolean;
  isLoadingEarlier: boolean;
  onLoadEarlier: () => void;
  /** 「清空对话」二次确认的开关与回调（清空的是**所有日期**，必须确认） */
  isClearConfirmOpen: boolean;
  onConfirmClear: () => void;
  onCancelClear: () => void;
}

export function AiChatPanel({
  messages,
  streamingText,
  streamingReasoning,
  reasoningByMessage,
  pendingDelete,
  deleteResult,
  isDeleting,
  onConfirmDelete,
  onCancelDelete,
  onRetry,
  isSending,
  errorMessage,
  onRetryLast,
  moduleName,
  contextCompressed,
  contextUsage,
  modelOptions,
  activeModel,
  onSwitchModel,
  canChat,
  onSend,
  onStop,
  onCollapse,
  onClear,
  hasEarlier,
  isLoadingEarlier,
  onLoadEarlier,
  isClearConfirmOpen,
  onConfirmClear,
  onCancelClear,
}: AiChatPanelProps) {
  const { t } = useTranslation('ai');
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  /** 输入框节点：高度要跟着内容长，所以需要拿到它量 scrollHeight */
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  /**
   * 卡片勾选后、等待二次确认的 id 子集；非 null 时弹出 ConfirmDialog。
   * 真正执行删除必须经过这一步，避免卡片上的「确认」一点就直接删。
   */
  const [confirmDeleteIds, setConfirmDeleteIds] = useState<string[] | null>(null);
  // 提案被取消 / 被新提案替换 / 切模块清空时，同步关掉残留的二次确认弹窗
  useEffect(() => {
    setConfirmDeleteIds(null);
  }, [pendingDelete]);

  /**
   * 输入框随内容长高。
   *
   * 顺序有讲究：**先归零再按 scrollHeight 设高** —— 直接设 scrollHeight 的话，
   * 删字时高度只会增不会减（scrollHeight 不会自己变小）。
   *
   * 上下限交给 CSS 的 min-h / max-h，这里只给"自然高度"：
   * 将来调边界不用改这段逻辑。⚠️ max-h 里额外叠了 30vh ——
   * 窗口很矮时不能让它把上面的消息列表整个挤没（与弹窗尺寸同一套写法）。
   */
  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
  }, [draft]);
  /** 待发送的图片（已压缩）。发出去即清空 —— 图片不进会话历史。 */
  const [attachments, setAttachments] = useState<AttachedImage[]>([]);
  /** 待发送的文本类文档（已由后端解码并截断）。随手发送时一起清空。 */
  const [documents, setDocuments] = useState<AiChatDocument[]>([]);
  /** 附件相关的提示（压缩失败、超出张数等），显示在输入区左下角 */
  const [attachError, setAttachError] = useState('');
  /** 正在放大预览的图片（data URL）；为空表示没有预览 */
  const [previewUrl, setPreviewUrl] = useState('');

  /** 单条消息最多带几张：再多对模型没有帮助，只会让每轮请求越来越重。 */
  const MAX_ATTACHMENTS = 4;

  const handleAddImages = async (files: File[]) => {
    if (files.length === 0) return;
    const room = MAX_ATTACHMENTS - attachments.length - documents.length;
    if (room <= 0) {
      setAttachError(t('attachTooMany', { count: MAX_ATTACHMENTS }));
      return;
    }
    const accepted = files.slice(0, room);
    if (files.length > room) setAttachError(t('attachTooMany', { count: MAX_ATTACHMENTS }));

    const compressed: AttachedImage[] = [];
    for (const file of accepted) {
      try {
        compressed.push(await compressImage(file));
      } catch (error) {
        // 逐张处理：一张失败不该把其余几张也丢掉
        setAttachError(error instanceof Error ? error.message : String(error));
      }
    }
    if (compressed.length > 0) {
      setAttachments((previous) => [...previous, ...compressed]);
      if (files.length <= room) setAttachError('');
    }
  };

  /**
   * 原生选附件：WebView2 的 `<input type="file">` 在部分运行环境（如管理员提权）下
   * 点击不弹系统选择框，改走 Tauri 原生对话框；图片还原成 File 后复用压缩逻辑，
   * 文本类文档直接收下后端解码好的内容；两类共享同一个附件数量上限。
   */
  const handlePickAttachments = async () => {
    const room = MAX_ATTACHMENTS - attachments.length - documents.length;
    if (room <= 0) {
      setAttachError(t('attachTooMany', { count: MAX_ATTACHMENTS }));
      return;
    }
    try {
      const picked = await pickAiAttachments(room);
      if (picked.total === 0) return;
      const nextImages: AttachedImage[] = [];
      const nextDocuments: AiChatDocument[] = [];
      let failure = '';
      for (const item of picked.items) {
        if (item.kind === 'image') {
          try {
            nextImages.push(await compressImage(await pickedImageToFile(item)));
          } catch (error) {
            failure ||= error instanceof Error ? error.message : String(error);
          }
        } else if (item.text !== undefined) {
          nextDocuments.push({
            name: item.name,
            text: item.text,
            truncated: item.truncated === true,
          });
        }
      }
      if (nextImages.length > 0) setAttachments((previous) => [...previous, ...nextImages]);
      if (nextDocuments.length > 0) setDocuments((previous) => [...previous, ...nextDocuments]);
      if (picked.total > picked.items.length) {
        failure ||= t('attachTooMany', { count: MAX_ATTACHMENTS });
      }
      if (failure) setAttachError(failure);
      else setAttachError('');
    } catch (error) {
      setAttachError(error instanceof Error ? error.message : String(error));
    }
  };
  /** 刚复制成功的那条消息序号：图标短暂变成对勾，给"确实复制了"一个反馈 */
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  /** 复制反馈的定时器句柄：卸载时要清掉，否则面板收起后回调还会跑，连点还会叠出好几个 */
  const copyResetHandleRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(copyResetHandleRef.current), []);

  const handleCopy = async (content: string, index: number) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedIndex(index);
      // 先清掉上一个：连点两次不该留下两个回调
      window.clearTimeout(copyResetHandleRef.current);
      copyResetHandleRef.current = window.setTimeout(
        () => setCopiedIndex((previous) => (previous === index ? null : previous)),
        1500,
      );
    } catch (error) {
      console.error('复制对话内容失败:', error);
    }
  };

  /**
   * 是否跟随到底部。
   *
   * 为什么需要这个开关：流式输出时**每个增量都会触发跟随** —— 无条件拉到底的话，
   * 用户想往回读上半段会被每一帧拽回来，等于没法回看。所以只在"他本来就贴着底部"
   * 时跟随；往上滚就停止跟随，自己滚回底部（或重新发消息）才恢复。
   */
  const stickToBottomRef = useRef(true);

  /** 距底部多少像素以内算"还贴着底"。字号缩放与浮点累积都可能差几像素。 */
  const FOLLOW_BOTTOM_THRESHOLD_PX = 24;

  const handleListScroll = () => {
    const node = listRef.current;
    if (!node) return;
    // scrollHeight - clientHeight - scrollTop 就是"离底部还有多远"
    const overflow = node.scrollHeight - node.clientHeight;
    // 内容不足一屏时不存在"贴不贴底"，直接恢复跟随 ——
    // 否则清空会话之后会一直卡在"不跟随"，新回答不再自动滚动。
    stickToBottomRef.current =
      overflow <= FOLLOW_BOTTOM_THRESHOLD_PX ||
      overflow - node.scrollTop <= FOLLOW_BOTTOM_THRESHOLD_PX;
  };

  // 消息、流式增量、发送状态变化时跟随到底部；用 scrollTop 而不是 scrollIntoView，
  // 避免连带滚动整个页面。
  //
  // ⚠️ 依赖里必须有 streamingText / streamingReasoning：两者都是一段段追加的，
  // 而 messages 在整轮结束前不会变 —— 少了它们，流式输出期间就完全不会滚动，
  // 只有回答落定那一下才跳到底部。
  useEffect(() => {
    const node = listRef.current;
    if (!node || !stickToBottomRef.current) return;
    node.scrollTop = node.scrollHeight;
  }, [messages, streamingText, streamingReasoning, isSending]);

  const handleSubmit = () => {
    const text = draft.trim();
    // 只带附件、没有文字也允许发送（截图或文档本身就是问题材料）。
    if ((!text && attachments.length === 0 && documents.length === 0) || isSending || !canChat) return;
    // 用户主动发了消息：无论刚才翻到哪儿都回到跟随状态，否则自己的消息会落在视口外
    stickToBottomRef.current = true;
    onSend(text, attachments, documents);
    setDraft('');
    setAttachments([]);
    setDocuments([]);
    setAttachError('');
  };

  const visibleMessages = messages.filter((message) => message.role !== 'system');
  const contextUsageTitle = contextUsage
    ? t('contextUsageHint', {
        used: formatTokenCount(contextUsage.usedTokens),
        budget: formatTokenCount(contextUsage.budgetTokens),
        percent: contextUsage.percent,
        window: contextWindowLabel(contextUsage.windowTokens),
      })
    : '';
  const contextRingColor =
    (contextUsage?.percent ?? 0) >= 90
      ? 'var(--color-danger)'
      : (contextUsage?.percent ?? 0) >= 70
        ? 'var(--color-warning)'
        : 'var(--brand-green)';

  // 尺寸可拖拽调整并持久化；未调整时用 CSS 里的 em + 视口计算值
  const { sizeStyle, hasCustomSize, isMaximized, startResize, toggleMaximize, resetSize } = usePanelSize();
  const panelRef = useRef<HTMLDivElement>(null);
  /**
   * 展开/还原前的面板矩形。按钮/双击会先量当前尺寸再触发状态变化，
   * 布局更新后由 useLayoutEffect 用 Web Animations 补齐宽高过渡；
   * 拖拽时直接改尺寸，不走这条路径，避免跟手延迟。
   */
  const sizeTransitionFromRef = useRef<{ width: number; height: number } | null>(null);
  const sizeAnimationRef = useRef<Animation | null>(null);
  const capturePanelRect = useCallback(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    sizeTransitionFromRef.current = { width: rect.width, height: rect.height };
  }, []);
  const handleToggleMaximize = useCallback(() => {
    capturePanelRect();
    toggleMaximize();
  }, [capturePanelRect, toggleMaximize]);
  const handleResetSize = useCallback(() => {
    // 已经是默认尺寸时 resetSize 不会改变状态，别留下待消费的起始矩形给下一次变化
    if (!hasCustomSize && !isMaximized) return;
    capturePanelRect();
    resetSize();
  }, [capturePanelRect, hasCustomSize, isMaximized, resetSize]);
  // sizeStyle 变化后的首次布局：只有主动触发的切换才补过渡（拖拽/窗口缩放保持即时）。
  useLayoutEffect(() => {
    const from = sizeTransitionFromRef.current;
    sizeTransitionFromRef.current = null;
    const panel = panelRef.current;
    if (!from || !panel) return;
    // 快速连点可能还在上一段过渡中：先停掉，量到的目标尺寸才准确
    sizeAnimationRef.current?.cancel();
    sizeAnimationRef.current = null;
    const to = panel.getBoundingClientRect();
    if (Math.abs(to.width - from.width) < 0.5 && Math.abs(to.height - from.height) < 0.5) return;
    if (typeof panel.animate !== 'function') return;
    const animation = panel.animate(
      [
        { width: `${from.width}px`, height: `${from.height}px` },
        { width: `${to.width}px`, height: `${to.height}px` },
      ],
      { duration: 280, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
    sizeAnimationRef.current = animation;
    animation.onfinish = () => {
      if (sizeAnimationRef.current === animation) sizeAnimationRef.current = null;
    };
  }, [sizeStyle]);
  useEffect(() => () => {
    sizeAnimationRef.current?.cancel();
    sizeAnimationRef.current = null;
  }, []);
  const { glass } = useTheme();
  // 面板背景不透明度：只在液态玻璃外观下可见可调；未自定义时跟随主题默认
  const {
    percent: panelOpacity,
    style: panelOpacityStyle,
    setPercent: setPanelOpacity,
    reset: resetPanelOpacity,
  } = usePanelOpacity();

  /**
   * 整块 portal 到 `document.body`。
   *
   * 为什么：面板是 `position: fixed`，DOM 位置不影响布局；但留在 App 根节点里时，
   * 它和模块卡共享同一套合成上下文 —— WebView2 会把模块卡的 `backdrop-filter` 层
   * 画到面板之上（"幽灵残影"）。移到 body 下，两者彻底解耦。
   *
   * ⚠️ 不会丢样式/上下文：主题类挂在 `<html>` 上，CSS 变量照样继承；
   * React 的 portal 也保留 context。预览浮层一起搬（它本来就该在最顶层）。
   */
  return createPortal(
    <>
    {/* 放大预览：独立组件自己 portal 到 body，不受面板 transform 影响；
        全屏深色遮罩 + 右上角关闭按钮，点图片本身不误关。 */}
    <AiImagePreview url={previewUrl} onClose={() => setPreviewUrl('')} />
    {/* 尺寸全部用 em + vw/vh 计算，不写死像素：em 跟随全局字号设置缩放，
        上限再被视口夹住，窗口变小会自动收窄。
        ⚠️ calc 里的减号必须带空格 —— Tailwind 里要写成下划线形式，
        否则整条属性会被浏览器丢掉（这个坑踩过）。
        ⚠️ 上面这两句原本写成 JS 注释，自从 return 被包进 Fragment 之后，
        它就成了 JSX 的兄弟节点；而 JSX 里裸写 JS 注释会被当**文本渲染到界面上**。
        所以这里必须是花括号包起来的形式。（注释里也不能出现闭合符本身，
        否则这段注释会提前结束。） */}
    <motion.div
      ref={panelRef}
      /* 应用根节点设了 select-none（防止界面像网页一样被拖选），
         但对话内容**必须能选中复制** —— 这里显式覆盖回来。 */
      initial={{ opacity: 0, y: 12, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 8, scale: 0.97 }}
      transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
      style={{ ...sizeStyle, ...panelOpacityStyle }}
      className="ai-panel fixed right-5 bottom-5 z-40 flex w-[min(28em,calc(100vw_-_2.5em))] max-h-[min(38em,calc(100vh_-_8em))] min-h-[22em] flex-col overflow-hidden rounded-2xl border border-[var(--border-color)] bg-[var(--bg-elevated)] shadow-lg select-text"
    >
      {/* 左上角拖拽手柄：面板固定在右下角，所以「左上角」才是符合直觉的缩放角。
          双击恢复默认尺寸（回到跟随字号与窗口的自适应状态）；展开态不需要拖拽。 */}
      {!isMaximized ? (
        <div
          onPointerDown={startResize}
          onDoubleClick={handleResetSize}
          title={hasCustomSize ? t('resizeHintCustom') : t('resizeHint')}
          className="group absolute left-0 top-0 z-10 h-8 w-8 cursor-nwse-resize"
        >
          {/* 极简的缩放标记：一个角括号，不抢视觉但能让人知道这里可以拖。
              热区比角标大一圈，方便鼠标命中。颜色走品牌绿。 */}
          <div className="pointer-events-none absolute left-1.5 top-1.5 h-3 w-3 border-l border-t border-[var(--brand-green)] opacity-40 transition-opacity group-hover:opacity-90" />
        </div>
      ) : null}

      {/* ⚠️ 这里**不能**挂 glass-block：「去边框去底色」是给"卡片里的子区块"用的，
          挂到浮层的头部上就等于让头部完全透明，背后的模块内容会清晰透上来（看着像一块幽灵）。
          头部现在跟面板共用同一层底色，分隔线也保留。 */}
      <header className="flex shrink-0 items-center gap-2 border-b border-[var(--border-color)] px-3 py-2">
        <AiMarkIcon className="h-3.5 w-3.5 shrink-0 text-[var(--brand-green)]" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--text-primary)]">
          {t('panelTitle')}
          {moduleName ? <span className="text-[var(--text-muted)]"> · {moduleName}</span> : null}
        </span>
        {/* 面板背景不透明度：只在液态玻璃下有可调空间，普通模式是实底所以不显示。
            拖动即时生效，双击恢复主题默认（和左上角缩放手柄同一套交互习惯）。 */}
        {glass ? (
          <label
            title={t('panelOpacityHint')}
            className="flex shrink-0 items-center gap-1 text-[var(--text-muted)]"
          >
            <Droplet className="h-3 w-3 shrink-0" aria-hidden="true" />
            <Slider
              min={PANEL_OPACITY_MIN}
              max={PANEL_OPACITY_MAX}
              step={1}
              value={panelOpacity}
              onChange={setPanelOpacity}
              onDoubleClick={resetPanelOpacity}
              aria-label={t('panelOpacity')}
              widthClass="w-12"
            />
          </label>
        ) : null}
        <button
          type="button"
          onClick={handleToggleMaximize}
          title={isMaximized ? t('restore') : t('expand')}
          aria-label={isMaximized ? t('restore') : t('expand')}
          className="shrink-0 rounded-lg p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          {isMaximized ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          onClick={onClear}
          disabled={isSending || isDeleting || isLoadingEarlier}
          title={t('clear')}
          aria-label={t('clear')}
          className="shrink-0 rounded-lg p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Eraser className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onCollapse}
          title={t('close')}
          aria-label={t('close')}
          className="shrink-0 rounded-lg p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </header>

      <div ref={listRef} onScroll={handleListScroll} className="min-h-0 flex-1 space-y-2.5 overflow-x-hidden overflow-y-auto px-3 py-3">
        {/* 加载更早：历史是跨天读取的，到底或到内存上限时按钮就消失 */}
        {hasEarlier && visibleMessages.length > 0 ? (
          <button
            type="button"
            onClick={onLoadEarlier}
            disabled={isLoadingEarlier || isSending || isDeleting}
            className="mx-auto flex items-center gap-1 rounded-full border border-[var(--border-color)] px-2.5 py-1 text-[0.79rem] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-60"
          >
            {isLoadingEarlier ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <History className="h-3 w-3" />
            )}
            {isLoadingEarlier ? t('history.loadingEarlier') : t('history.loadEarlier')}
          </button>
        ) : null}
        {/* 压缩提示放在聊天流内部：很小的字号、最淡的文字、居中，不抢标题栏与操作按钮。 */}
        {contextCompressed && visibleMessages.length > 0 ? (
          <div
            title={t('contextCompressedHint')}
            className="flex select-none items-center justify-center gap-2 py-0.5 text-[0.68rem] leading-none text-[var(--text-faint)] opacity-80"
          >
            <span aria-hidden="true" className="h-px w-4 bg-[var(--border-color)] opacity-60" />
            <span>{t('contextCompressed')}</span>
            <span aria-hidden="true" className="h-px w-4 bg-[var(--border-color)] opacity-60" />
          </div>
        ) : null}
        {visibleMessages.length === 0 ? (
          <p className="text-sm leading-relaxed text-[var(--text-muted)]">{t('emptyHint')}</p>
        ) : (
          visibleMessages.map((message, index) => {
            const isUser = message.role === 'user';
            // 跨天加载后插一条日期分隔线：不然看不出这段是昨天还是今天
            const dayLabel = formatDayLabel(message.at);
            const previousDayLabel = index > 0 ? formatDayLabel(visibleMessages[index - 1]?.at) : '';
            return (
              <div
                key={message.id ?? index}
                className={`group flex flex-col gap-0.5 ${isUser ? 'items-end' : 'items-start'}`}
              >
                {dayLabel && dayLabel !== previousDayLabel ? (
                  /* 首条消息的日期不画横线：它紧贴面板头部的下边框，
                     两条线离得太近，看起来像重复的边框。只留文字并居中。 */
                  <div className="flex w-full items-center justify-center gap-2 py-1 text-[0.72rem] text-[var(--text-faint)]">
                    {index > 0 && <span className="h-px flex-1 bg-[var(--border-color)]" />}
                    <span className="shrink-0">{dayLabel}</span>
                    {index > 0 && <span className="h-px flex-1 bg-[var(--border-color)]" />}
                  </div>
                ) : null}
                <ChatMessageBody
                  message={message}
                  reasoningText={!isUser && message.id ? reasoningByMessage[message.id] : undefined}
                  onPreviewImage={setPreviewUrl}
                />
                {/* 本轮实际使用的模型（后端回传的真值）：常驻显示，不跟着动作条一起等 hover。
                    切换模型后前后两条回答并排一看就知道有没有生效。 */}
                {!isUser && message.model ? (
                  <span className="pl-8 text-xs text-[var(--text-faint)]">{message.model}</span>
                ) : null}
                {/* 动作条放在**气泡下方**（悬停出现）：复制每条、重试仅对用户消息。
                    放在上方会和头像挤在一起，也不符合这类界面的习惯。 */}
                <div
                  className={`flex items-center gap-0.5 pl-8 pr-1 opacity-0 transition-opacity group-hover:opacity-100 ${
                    isUser ? 'justify-end self-end' : ''
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => void handleCopy(message.content, index)}
                    title={t('copy')}
                    aria-label={t('copy')}
                    className="rounded-lg p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    {copiedIndex === index ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  </button>
                  {isUser ? (
                    <button
                      type="button"
                      onClick={() => onRetry(index)}
                      disabled={isSending || isDeleting || isLoadingEarlier}
                      title={t('retry')}
                      aria-label={t('retry')}
                      className="rounded-lg p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <RefreshCw className="h-3 w-3" />
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })
        )}

        {/* 正在生成的回答/思考：边收边显示，让人看到"它在想/它在写"而不是干等 */}
        {streamingText || streamingReasoning ? (
          <div className="flex items-start gap-2">
            <div className="mt-0.5 h-6 w-6 shrink-0 overflow-hidden rounded-full">
              <img src="/logo.svg" alt="" className="h-full w-full" draggable={false} />
            </div>
            <div className="flex min-w-0 max-w-[80%] flex-col items-start gap-1">
              {/* 开始出正文后 thinking 变 false，思考块自动收起成一行，用户可点开重看 */}
              {streamingReasoning ? (
                <AiReasoningBlock text={streamingReasoning} thinking={!streamingText} />
              ) : null}
              {streamingText ? (
                /* 流式过程中的气泡必须与落定后的**同一个底色**：
                   否则回答结束的一瞬间气泡会变一次色，很跳。 */
                <div className="min-w-0 max-w-full select-text break-words rounded-xl bg-[var(--ai-bubble-bg)] px-2.5 py-1.5 text-sm leading-relaxed text-[var(--text-primary)]">
                  {renderMarkdown(streamingText)}
                  {/* 光标：暗示还在继续输出 */}
                  <span className="ml-0.5 inline-block h-3 w-1 translate-y-0.5 animate-pulse bg-[var(--brand-green)]" />
                </div>
              ) : null}
            </div>
          </div>
        ) : isSending ? (
          <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {t('thinking')}
          </div>
        ) : null}
      </div>

      {/* 清理提案（删除请求 / 评估建议共用）：**不执行、只确认**。
          卡片里勾选后点确认，还要经过下面的二次确认弹窗才会真正删除。 */}
      {pendingDelete && pendingDelete.items.length > 0 ? (
        <div className="shrink-0 px-3 pb-2">
          <AiDeleteRequestCard
            key={pendingDelete.key}
            title={
              pendingDelete.source === 'suggest'
                ? t('delete.suggestTitle')
                : t('delete.title')
            }
            items={pendingDelete.items}
            totalLabel={(selectedCount, totalCount) =>
              t('delete.total', { selected: selectedCount, total: totalCount })
            }
            selectAllLabel={t('delete.selectAll')}
            deselectAllLabel={t('delete.deselectAll')}
            warning={t('delete.warning')}
            disabledReason={isSending ? t('delete.waitGeneration') : undefined}
            irreversibleLabel={t('delete.irreversible')}
            confirmLabel={t('delete.confirm')}
            cancelLabel={t('delete.cancel')}
            busy={isDeleting}
            onConfirm={setConfirmDeleteIds}
            onCancel={onCancelDelete}
          />
        </div>
      ) : null}

      {/* 删除结果：数字全部来自后端返回，不由模型转述 */}
      {deleteResult ? (
        <div className="shrink-0 px-3 pb-2">
          <AiDeleteResultCard
            successLabel={
              deleteResult.freedBytes
                ? t('delete.doneWithSize', {
                    count: deleteResult.deletedCount,
                    size: formatSize(deleteResult.freedBytes),
                  })
                : t('delete.doneCount', { count: deleteResult.deletedCount })
            }
            failedLabel={
              deleteResult.failures.length > 0
                ? t('delete.failedCount', { count: deleteResult.failures.length })
                : undefined
            }
            failures={deleteResult.failures}
            detailsLabel={t('delete.details')}
            rebootNotice={deleteResult.needsReboot ? t('delete.needsReboot') : undefined}
          />
        </div>
      ) : null}

      {errorMessage ? (
        <div className="mx-3 mb-2 flex shrink-0 items-start gap-2 rounded-xl border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/5 p-2 text-[0.79rem] text-[var(--color-danger)]">
          <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
          {/* break-all 会把服务商返回的英文长句切得很难读，用 normal 断词 + 允许换行 */}
          <span className="min-w-0 whitespace-pre-wrap break-words select-text">{errorMessage}</span>
          {/* 出错时最可能想做的就是"再试一次"。让用户去上面悬停找重试按钮，
              等于把最有用的动作藏起来了。 */}
          <button
            type="button"
            onClick={onRetryLast}
            disabled={isSending || isDeleting || isLoadingEarlier}
            className="ml-auto shrink-0 rounded-lg border border-[var(--color-danger)]/40 px-2 py-0.5 transition-colors hover:bg-[var(--color-danger)]/10 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {t('retry')}
          </button>
        </div>
      ) : null}

      {/* 输入区：**整体一个容器**，文字在上、底部一行放模型与发送 —— 与 ds harness 一致。
          模型放在右下角，因为它属于"这条消息用什么发"，和输入内容是一体的。 */}
      <div className="mx-2.5 mb-2.5 flex shrink-0 flex-col gap-1.5 rounded-2xl border border-[var(--border-color)] bg-[var(--bg-card)] p-2.5 transition-colors focus-within:border-[var(--brand-green)]">
        {/* 已附加的图片：缩略图 + 移除。放在输入框上方，一眼能看到自己带了什么 */}
        {attachments.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {attachments.map((image, index) => (
              <div key={index} className="group relative">
                <img
                  src={image.previewUrl}
                  alt=""
                  className="h-14 w-14 rounded-lg border border-[var(--border-color)] object-cover"
                />
                <button
                  type="button"
                  onClick={() => setAttachments((previous) => previous.filter((_, i) => i !== index))}
                  title={t('attachRemove')}
                  aria-label={t('attachRemove')}
                  className="absolute -right-1 -top-1 rounded-full bg-[var(--bg-elevated)] p-0.5 text-[var(--text-muted)] shadow ring-1 ring-[var(--border-color)] transition-colors hover:text-[var(--color-danger)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        ) : null}
        {/* 已附加的文本类文档：只显示文件名；完整文本已由后端解码、随消息发送并落盘。 */}
        {documents.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {documents.map((document, index) => (
              <div
                key={`${document.name}-${index}`}
                className="group relative flex max-w-[16em] items-center gap-1.5 rounded-lg border border-[var(--border-color)] bg-[var(--bg-elevated)] px-2.5 py-2 pr-5 text-xs text-[var(--text-secondary)]"
                title={document.truncated ? `${document.name}（内容过长，仅附前一部分）` : document.name}
              >
                <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                <span className="truncate">{document.name}</span>
                <button
                  type="button"
                  onClick={() => setDocuments((previous) => previous.filter((_, i) => i !== index))}
                  title={t('attachRemoveDocument')}
                  aria-label={t('attachRemoveDocument')}
                  className="absolute -right-1 -top-1 rounded-full bg-[var(--bg-elevated)] p-0.5 text-[var(--text-muted)] shadow ring-1 ring-[var(--border-color)] transition-colors hover:text-[var(--color-danger)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        ) : null}

        {/* ⚠️ 注释不能写在属性之间（rows={1} 那一带是属性位置，只能放属性）。
            rows 只是初始值：真实高度由上面的 effect 按内容算。
            真正定边界的是 min-h / max-h —— 少了 max-h，长提示词会一直长到把消息区挤没。 */}
        <textarea
          ref={textareaRef}
          value={draft}
          disabled={!canChat}
          onChange={(event) => setDraft(event.target.value)}
          onPaste={(event) => {
            // 粘贴截图是最顺手的入口：用户刚截完图直接 Ctrl+V
            const files = collectImageFiles(event.clipboardData?.files);
            if (files.length > 0) {
              event.preventDefault();
              void handleAddImages(files);
            }
          }}
          onKeyDown={(event) => {
            // Enter 发送、Shift+Enter 换行：长问题可以分行写
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              handleSubmit();
            }
          }}
          rows={1}
          placeholder={canChat ? t('inputPlaceholder') : t('needConfigPlaceholder')}
          className="min-h-[3em] max-h-[min(13em,30vh)] w-full resize-none overflow-y-auto bg-transparent px-0.5 text-sm leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] disabled:cursor-not-allowed disabled:opacity-60"
        />
        <div className="flex items-center justify-between gap-2">
          {/* 左侧：加附件入口 + 附件出错/未配置提示（都为空时保持安静） */}
          <div className="flex min-w-0 items-center gap-1.5">
            {/* 图片与文本类文档共用原生选择框：WebView2 的 input[type=file]
                在部分提权环境不弹框，改走 Tauri 原生对话框（见 handlePickAttachments）。 */}
            <button
              type="button"
              onClick={() => void handlePickAttachments()}
              disabled={!canChat}
              title={t('attachAdd')}
              aria-label={t('attachAdd')}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border-color)] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <span className="min-w-0 truncate text-[0.72rem] text-[var(--text-muted)]">
              {attachError || (canChat ? '' : t('needConfig'))}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {contextUsage ? (
              <span
                title={contextUsageTitle}
                aria-label={contextUsageTitle}
                role="img"
                className="flex shrink-0 cursor-default items-center gap-1 whitespace-nowrap text-[0.68rem] tabular-nums leading-none text-[var(--text-faint)]"
              >
                <svg viewBox="0 0 16 16" className="h-4 w-4 -rotate-90" aria-hidden="true">
                  <circle
                    cx="8"
                    cy="8"
                    r={CONTEXT_RING_RADIUS}
                    fill="none"
                    stroke="var(--border-color)"
                    strokeWidth="1.5"
                  />
                  <circle
                    cx="8"
                    cy="8"
                    r={CONTEXT_RING_RADIUS}
                    fill="none"
                    stroke={contextRingColor}
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeDasharray={CONTEXT_RING_CIRCUMFERENCE}
                    strokeDashoffset={
                      CONTEXT_RING_CIRCUMFERENCE *
                      (1 - Math.min(100, contextUsage.percent) / 100)
                    }
                    className="transition-all duration-500 ease-out"
                  />
                </svg>
                <span>{contextUsage.percent}%</span>
              </span>
            ) : null}
            {modelOptions.length > 0 ? (
              <Select<string>
                value={activeModel}
                options={modelOptions.map((id) => ({ value: id, label: id }))}
                onChange={onSwitchModel}
                size="sm"
                widthClass="w-56"
                searchable
                searchPlaceholder={t('modelSearch')}
                emptyText={t('modelNoMatch')}
              />
            ) : (
              <span className="truncate text-[0.79rem] text-[var(--text-muted)]">
                {activeModel || t('noModel')}
              </span>
            )}
            {isSending ? (
              /* 生成中：同一个位置的按钮切成「停止」。点击后丢弃半截回复并中断请求，
                 用户提问保留在历史里，可直接重试。 */
              <button
                type="button"
                onClick={onStop}
                title={t('stop')}
                aria-label={t('stop')}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--brand-green)] text-white transition-colors hover:bg-[var(--brand-green-hover)]"
              >
                <Square className="h-3 w-3 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={
                  !canChat
                  || (!draft.trim() && attachments.length === 0 && documents.length === 0)
                }
                title={t('send')}
                aria-label={t('send')}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--brand-green)] text-white transition-colors hover:bg-[var(--brand-green-hover)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </motion.div>
      {/* 删除前二次确认：卡片勾选只是选择范围，真正执行前必须再确认一次 */}
      <ConfirmDialog
        isOpen={confirmDeleteIds !== null}
        title={t('delete.confirmTitle')}
        description={t('delete.confirmDesc', { count: confirmDeleteIds?.length ?? 0 })}
        warning={t('delete.warning')}
        confirmText={t('delete.confirm')}
        cancelText={t('delete.cancel')}
        isDanger
        isConfirming={isDeleting}
        onConfirm={() => {
          if (!confirmDeleteIds || confirmDeleteIds.length === 0) return;
          const selected = confirmDeleteIds;
          setConfirmDeleteIds(null);
          onConfirmDelete(selected);
        }}
        onCancel={() => setConfirmDeleteIds(null)}
      />
      {/* 清空对话的二次确认：清空的是该模块**所有日期**的历史，不能点一下就执行 */}
      <ConfirmDialog
        isOpen={isClearConfirmOpen}
        title={t('clearTitle')}
        description={t('clearBody')}
        confirmText={t('clearConfirm')}
        isDanger
        onConfirm={onConfirmClear}
        onCancel={onCancelClear}
      />
    </>,
    document.body,
  );
}
