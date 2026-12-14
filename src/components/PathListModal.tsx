// ============================================================================
// 路径名单管理弹窗（通用）
//
// 卸载残留的"用户白名单"和大文件清理的"排除名单"是同一件事：
// 一串路径 + 每条一个"移除"，只是文案与图标不同。这个弹窗只负责列表与动作，
// 标题/说明/空态/按钮文案全由调用方给 —— 组件本身不拼任何业务文案。
//
// ⚠️ 进出场用 AnimatePresence 包住 `isOpen && …`：调用方可以一直挂载它，
// 由 isOpen 控制显示，否则 exit 动画会被跳过。
// ============================================================================

import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { FolderOpen, Trash2 } from 'lucide-react';
import { MODAL_BACKDROP_MOTION, MODAL_CARD_MOTION } from '../utils/modalMotion';

export interface PathListEntry {
  path: string;
  /** 可选：仅用于展示"什么时候加进来的"，两个模块的存储里都有这个字段。 */
  addedAt?: string;
}

interface PathListModalProps {
  isOpen: boolean;
  /** 头部图标：调用方按语义给（白名单是盾牌、排除名单是眼睛划掉） */
  icon: ReactNode;
  title: string;
  description: string;
  emptyText: string;
  entries: PathListEntry[];
  /** 每行移除按钮的 title */
  removeTitle: string;
  /** 关闭按钮文案 */
  closeText: string;
  /** 打开所在文件夹按钮的 title；不传则不渲染该按钮 */
  openText?: string;
  error?: string | null;
  isUpdating?: boolean;
  onClose: () => void;
  onOpen?: (path: string) => void | Promise<void>;
  onRemove: (path: string) => void | Promise<void>;
  /** 每行第二行的小字（如"添加时间：…"）；不传就不渲染，避免留空行 */
  formatMeta?: (entry: PathListEntry) => string | null;
}

export function PathListModal({
  isOpen,
  icon,
  title,
  description,
  emptyText,
  entries,
  removeTitle,
  closeText,
  openText,
  error,
  isUpdating,
  onClose,
  onOpen,
  onRemove,
  formatMeta,
}: PathListModalProps) {
  // 与项目其它弹窗一致支持 Esc 关闭，避免用户只能点关闭按钮。只在打开时挂监听。
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <motion.div
          className="fixed inset-0 z-[9999] flex items-center justify-center p-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16, ease: 'easeOut' }}
        >
          <motion.div
            className="absolute inset-0 bg-black/50 backdrop-blur-sm glass-backdrop"
            onClick={onClose}
            {...MODAL_BACKDROP_MOTION}
          />
          <motion.div
            className="relative flex max-h-[80vh] w-[34em] max-w-[calc(100vw-2em)] flex-col overflow-hidden rounded-2xl bg-[var(--bg-card)] glass-dialog shadow-2xl"
            {...MODAL_CARD_MOTION}
          >
            <div className="flex items-center gap-3 border-b border-[var(--border-color)] px-5 py-4">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--brand-green-10)]">
                {icon}
              </span>
              <div className="min-w-0 flex-1">
                <h3 className="text-base font-semibold text-[var(--text-primary)]">{title}</h3>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">{description}</p>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              {error && (
                <p className="mb-3 break-all rounded-lg bg-[var(--color-danger)]/10 p-3 text-xs text-[var(--color-danger)]">
                  {error}
                </p>
              )}
              {entries.length === 0 ? (
                <p className="py-6 text-center text-sm text-[var(--text-muted)]">{emptyText}</p>
              ) : (
                <div>
                  {entries.map((entry) => {
                    const meta = formatMeta?.(entry) ?? null;
                    return (
                      <div
                        key={entry.path}
                        className="flex items-center gap-3 border-b border-[var(--border-color)] px-1 py-2.5 last:border-b-0"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm text-[var(--text-primary)]" title={entry.path}>
                            {entry.path}
                          </p>
                          {meta && <p className="mt-1 text-xs text-[var(--text-muted)]">{meta}</p>}
                        </div>
                        {onOpen && openText && (
                          <button
                            onClick={() => void onOpen(entry.path)}
                            className="shrink-0 rounded-lg p-2 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--brand-green)]"
                            title={openText}
                          >
                            <FolderOpen className="h-4 w-4" />
                          </button>
                        )}
                        <button
                          onClick={() => void onRemove(entry.path)}
                          disabled={isUpdating}
                          className="shrink-0 rounded-lg p-2 text-[var(--text-muted)] hover:bg-[var(--color-danger)]/10 hover:text-[var(--color-danger)] disabled:cursor-not-allowed disabled:opacity-50"
                          title={removeTitle}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="border-t border-[var(--border-color)] p-3">
              <button
                onClick={onClose}
                className="w-full rounded-lg bg-[var(--bg-hover)] px-4 py-2.5 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)]"
              >
                {closeText}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/** 把 ISO 时间转成本地时间；历史数据缺字段时保留原值，比显示 Invalid Date 更好排查。 */
export function formatAddedTime(addedAt: string): string {
  const date = new Date(addedAt);
  return Number.isNaN(date.getTime()) ? addedAt : date.toLocaleString();
}
