// ============================================================================
// 更多工具弹窗
//
// 侧边栏底部的「更多工具」入口打开这个弹窗。这里只给网盘下载按钮：
// 从网盘安装能带来推广分成，详情页留给「设置 - 关于」，不在弹窗里分流。
// 弹窗外壳（portal / 动画 / ESC 关闭）与 SupportModal 保持同一套。
// ============================================================================

import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { Download, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { openUrl } from '@tauri-apps/plugin-opener';
import { MORE_TOOLS } from '../config/moreTools';
import { MODAL_BACKDROP_MOTION, MODAL_CARD_MOTION } from '../utils/modalMotion';
import { useToast } from './Toast';

interface MoreToolsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function MoreToolsModal({ isOpen, onClose }: MoreToolsModalProps) {
  const { t } = useTranslation('ui');
  const { showToast } = useToast();

  // 必须走 openUrl：WebView 里 target="_blank" 不会交给系统浏览器，
  // 点了没有任何反应。项目里 UpdateModal 打开下载渠道也是这条路。
  const handleOpenDownload = async (url: string) => {
    try {
      await openUrl(url);
    } catch (error) {
      console.error('打开网盘下载页失败:', error);
      showToast({ type: 'error', title: t('downloadOpenFailed') });
    }
  };

  // ESC 关闭。只在打开时挂监听，避免常驻。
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
          {...MODAL_BACKDROP_MOTION}
          className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/50 backdrop-blur-sm glass-backdrop"
          onClick={onClose}
        >
          <motion.div
            {...MODAL_CARD_MOTION}
            role="dialog"
            aria-modal="true"
            aria-label={t('moreTools')}
            className="glass-dialog relative w-[32em] max-w-[calc(100vw-2em)] max-h-[calc(100vh-2em)] overflow-y-auto rounded-2xl bg-[var(--glass-modal-bg,var(--bg-card))] p-[1.43em] shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              onClick={onClose}
              aria-label={t('common:close')}
              className="absolute right-[0.86em] top-[0.86em] rounded-lg p-[0.35em] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-[1.14em] w-[1.14em]" />
            </button>

            <h3 className="mb-[1em] pr-[2em] text-[1.14em] font-semibold text-[var(--text-primary)]">
              {t('moreTools')}
            </h3>

            {/* 一行一个工具：名称和下载按钮同一行，描述在下面 ——
                比关于页的竖排卡片紧凑，弹窗里不用滚太远。 */}
            <div className="space-y-[0.71em]">
              {MORE_TOOLS.map((tool) => (
                <div
                  key={tool.name}
                  className="flex gap-[0.71em] rounded-xl border border-[var(--border-color)] bg-[var(--bg-card)] p-[0.86em]"
                >
                  <img
                    src={tool.icon}
                    alt={`${tool.name} ${t('toolIcon')}`}
                    className="mt-[0.15em] h-[1.29em] w-[1.29em] shrink-0 rounded border border-[var(--border-color)] object-contain"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-[0.71em]">
                      <span className="text-sm font-semibold text-[var(--text-primary)]">{tool.name}</span>
                      <button
                        type="button"
                        onClick={() => { void handleOpenDownload(tool.downloadUrl); }}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border-color)] bg-[var(--bg-main)] px-[0.57em] py-[0.28em] text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--brand-green)]/40 hover:text-[var(--brand-green)]"
                      >
                        <Download className="h-3.5 w-3.5" />
                        {t('download')}
                      </button>
                    </div>
                    <p className="mt-[0.35em] text-xs leading-relaxed text-[var(--text-secondary)]">
                      {t(tool.descriptionKey)}
                    </p>
                  </div>
                </div>
              ))}
            </div>

            {/* 说明为什么推荐走网盘：这是用户实际能拿到收益的入口，
                写清楚"点下载就是在支持"比含糊其辞更可信，也不占版面。 */}
            <p className="mt-[1.14em] text-center text-[0.79em] leading-relaxed text-[var(--text-faint)]">
              {t('moreToolsSupportNote')}
            </p>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
