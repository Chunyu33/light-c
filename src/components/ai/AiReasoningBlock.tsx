// ============================================================================
// 思考过程展示块（只在内存里，不落盘）
//
// 行为：
//   - 思考进行中（thinking=true）：自动展开，小号灰字、内部滚动，并跟随最新思路；
//   - 开始输出正文后：自动收成一行「思考过程」，用户可点开重看；
//   - 落定后的思考快照（thinking=false）：默认折叠。
// 由调用方决定传什么文本；本组件不读会话记录，也不知道内容来自哪里。
// ============================================================================

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, Loader2 } from 'lucide-react';

interface AiReasoningBlockProps {
  /** 思考内容；流式阶段是截至此刻收到的全部片段拼接 */
  text: string;
  /** 是否还在产生思考内容（还没开始输出正文） */
  thinking: boolean;
}

export function AiReasoningBlock({ text, thinking }: AiReasoningBlockProps) {
  const { t } = useTranslation('ai');
  const [expanded, setExpanded] = useState(thinking);
  const contentRef = useRef<HTMLDivElement>(null);

  // 思考中自动展开；开始出正文（thinking 变 false）后自动收起成一行，用户可点开重看。
  // 不随每次文本增量重置展开态，否则用户手动收起后又被下一片增量弹开。
  useEffect(() => {
    setExpanded(thinking);
  }, [thinking]);

  // 思考继续时把内层滚动钉在底部，最新思路始终可见；只滚这个块，不动外层消息列表
  useEffect(() => {
    if (!thinking || !expanded) return;
    const node = contentRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [text, thinking, expanded]);

  if (!text) return null;

  return (
    <div className="w-full min-w-0">
      <button
        type="button"
        onClick={() => setExpanded((previous) => !previous)}
        aria-expanded={expanded}
        className="flex items-center gap-1 text-[0.72rem] leading-none text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
      >
        {thinking ? (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden="true" />
        ) : expanded ? (
          <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />
        )}
        <span>{thinking ? t('thinking') : t('reasoningTitle')}</span>
      </button>
      {expanded ? (
        <div
          ref={contentRef}
          className="mt-1 max-h-[12em] select-text overflow-y-auto whitespace-pre-wrap break-words border-l-2 border-[var(--border-color)] pl-2 text-xs leading-relaxed text-[var(--text-muted)]"
        >
          {text}
        </div>
      ) : null}
    </div>
  );
}
