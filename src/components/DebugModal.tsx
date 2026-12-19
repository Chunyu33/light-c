// ============================================================================
// 隐藏 Debug 弹窗
//
// 标题栏 logo 连点三下才出现，正式包也保留 —— 用户遇到问题时得能在现场
// 打开开发者工具抓日志，不能只在 dev 构建里可用。平时完全隐藏，不占界面。
// 配色、字号、动画沿用 ConfirmDialog / UpdateModal 的既有范式。
// ============================================================================

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bug, Code2, Bell, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { openDevtools } from '../api/commands';
import { PREVIEW_UPDATE_EVENT } from '../utils/debugEvents';
import { useToast } from './Toast';

interface DebugModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function DebugModal({ isOpen, onClose }: DebugModalProps) {
  const { t } = useTranslation('ui');
  const { showToast } = useToast();
  const [isVisible, setIsVisible] = useState(false);
  const [isAnimating, setIsAnimating] = useState(false);
  const enteredRef = useRef(false);
  if (isVisible) enteredRef.current = true;

  // 与 ConfirmDialog 同一套显隐节奏：退场动画播完再卸载 DOM
  useEffect(() => {
    if (isOpen) {
      setIsAnimating(true);
      setIsVisible(true);
      return;
    }
    setIsVisible(false);
    const timer = setTimeout(() => setIsAnimating(false), 190);
    return () => clearTimeout(timer);
  }, [isOpen]);

  if (!isOpen && !isAnimating) return null;

  const handleOpenDevtools = async () => {
    try {
      await openDevtools();
      onClose();
    } catch (error) {
      console.error('打开开发者工具失败:', error);
      showToast({
        type: 'error',
        title: t('debugDevtoolsFailed'),
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const handlePreviewUpdate = () => {
    // 只让 UpdateModal 用假版本渲染一次，不查网络、不下载
    window.dispatchEvent(new Event(PREVIEW_UPDATE_EVENT));
    onClose();
  };

  return createPortal(
    <div className="fixed inset-0 z-[10060] flex items-center justify-center">
      <div
        className={`absolute inset-0 bg-black/50 backdrop-blur-sm glass-backdrop ${isVisible ? 'modal-overlay-in' : enteredRef.current ? 'modal-overlay-out' : 'opacity-0'}`}
        onClick={onClose}
      />

      <div
        className={`glass-dialog relative mx-[1em] w-[26em] max-w-[calc(100vw-2em)] max-h-[calc(100vh-2em)] overflow-y-auto rounded-[0.86em] border border-[var(--border-default)] bg-[var(--bg-card)] shadow-2xl ${isVisible ? 'modal-content-in' : enteredRef.current ? 'modal-content-out' : 'opacity-0'}`}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-default)] px-[1.43em] py-[1.14em]">
          <div className="flex items-center gap-[0.71em]">
            <div className="flex h-[2.14em] w-[2.14em] items-center justify-center rounded-[0.57em] bg-[var(--brand-green-10)]">
              <Bug className="h-[1.14em] w-[1.14em] text-[var(--brand-green)]" />
            </div>
            <div>
              <h3 className="text-[1em] font-semibold text-[var(--text-primary)]">{t('debugTitle')}</h3>
              <p className="mt-[0.14em] text-[0.79em] text-[var(--text-muted)]">{t('debugSubtitle')}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('debugClose')}
            className="flex h-[2em] w-[2em] items-center justify-center rounded-[0.57em] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-[1.14em] w-[1.14em]" />
          </button>
        </div>

        <div className="space-y-[0.71em] p-[1.43em]">
          <button
            type="button"
            onClick={() => void handleOpenDevtools()}
            className="flex w-full items-center gap-[0.86em] rounded-[0.71em] border border-[var(--border-default)] bg-[var(--bg-main)] px-[1em] py-[0.86em] text-left transition-colors hover:bg-[var(--bg-hover)]"
          >
            <Code2 className="h-[1.14em] w-[1.14em] shrink-0 text-[var(--brand-green)]" />
            <span className="min-w-0">
              <span className="block text-[0.86em] font-medium text-[var(--text-primary)]">{t('debugOpenDevtools')}</span>
              <span className="mt-[0.14em] block text-[0.79em] text-[var(--text-muted)]">{t('debugOpenDevtoolsDesc')}</span>
            </span>
          </button>

          <button
            type="button"
            onClick={handlePreviewUpdate}
            className="flex w-full items-center gap-[0.86em] rounded-[0.71em] border border-[var(--border-default)] bg-[var(--bg-main)] px-[1em] py-[0.86em] text-left transition-colors hover:bg-[var(--bg-hover)]"
          >
            <Bell className="h-[1.14em] w-[1.14em] shrink-0 text-[var(--brand-green)]" />
            <span className="min-w-0">
              <span className="block text-[0.86em] font-medium text-[var(--text-primary)]">{t('debugPreviewUpdate')}</span>
              <span className="mt-[0.14em] block text-[0.79em] text-[var(--text-muted)]">{t('debugPreviewUpdateDesc')}</span>
            </span>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
