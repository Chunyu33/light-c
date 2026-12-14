// ============================================================================
// 官网赞助名单入口（一行可点卡片）
//
// 弹窗底部和设置页的赞助卡片共用这一份：文案、语言段、打开方式只有一处。
// 分两份会立刻分叉——最常见的就是一边改了 URL 语言段、另一边没改，
// 用户点进去落在英文页，找不到自己语言的名单。
// ============================================================================

import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { openUrl } from '@tauri-apps/plugin-opener';
import { officialAcknowledgementsUrl } from '../config/officialLinks';
import { useToast } from './Toast';

interface SponsorListEntryProps {
  /** 外部间距由调用方决定：弹窗里 1em，设置卡片里靠 space-y 排列 */
  className?: string;
}

export function SponsorListEntry({ className = '' }: SponsorListEntryProps) {
  const { t, i18n } = useTranslation('common');
  const { showToast } = useToast();

  /**
   * 必须走 openUrl：WebView 里 `<a target="_blank">` 不会交给系统浏览器，点了没反应。
   * 语言段按当前界面语言给（应用内 `zh` 对应站点 `zh-CN`），锚点跟着同一语言页。
   */
  const handleOpen = async () => {
    try {
      await openUrl(officialAcknowledgementsUrl(i18n.language));
    } catch (error) {
      console.error('打开官网赞助名单失败:', error);
      showToast({ type: 'error', title: t('supportOpenFailed') });
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleOpen()}
      className={`flex w-full items-center justify-between gap-[0.71em] rounded-xl border border-[var(--border-color)] bg-[var(--bg-hover)] px-[0.86em] py-[0.64em] text-left transition-colors hover:bg-[var(--bg-active)] ${className}`}
    >
      {/* 文案只写官网真在做的事（名单含昵称与金额、每周更新）：
          承诺过头会在"我赞助了怎么没有我"上反噬 */}
      <span className="text-xs leading-relaxed text-[var(--text-muted)]">
        {t('supportAckHint')}
      </span>
      <span className="flex shrink-0 items-center gap-[0.35em] text-xs font-medium text-[var(--brand-green)]">
        {t('supportAcknowledgements')}
        <ExternalLink className="h-[1em] w-[1em]" />
      </span>
    </button>
  );
}
