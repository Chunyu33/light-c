// ============================================================================
// 卸载残留白名单管理弹窗（模块专用包装）
//
// 列表、移除、打开文件夹这些动作与"大文件排除名单"完全一致，实现在通用
// `PathListModal` 里；这里只把本模块的文案与图标喂进去。
// ============================================================================

import { ShieldCheck } from 'lucide-react';
import type { TFunction } from 'i18next';
import type { LeftoverWhitelistEntry } from '../../api/commands';
import { PathListModal, formatAddedTime } from '../PathListModal';

interface LeftoverWhitelistModalProps {
  isOpen: boolean;
  entries: LeftoverWhitelistEntry[];
  error: string | null;
  isUpdating: boolean;
  onClose: () => void;
  onOpen: (path: string) => Promise<void>;
  onRemove: (path: string) => Promise<void>;
  t: TFunction<'modules'>;
  commonT: TFunction<'common'>;
}

export function LeftoverWhitelistModal({
  isOpen,
  entries,
  error,
  isUpdating,
  onClose,
  onOpen,
  onRemove,
  t,
  commonT,
}: LeftoverWhitelistModalProps) {
  return (
    <PathListModal
      isOpen={isOpen}
      icon={<ShieldCheck className="h-5 w-5 text-[var(--brand-green)]" />}
      title={t('leftovers.whitelistManage')}
      description={t('leftovers.whitelistDesc')}
      emptyText={t('leftovers.whitelistEmpty')}
      entries={entries}
      removeTitle={t('leftovers.removeFromWhitelist')}
      closeText={commonT('close')}
      openText={commonT('openInFolder')}
      error={error}
      isUpdating={isUpdating}
      onClose={onClose}
      onOpen={onOpen}
      onRemove={onRemove}
      // 残留白名单要展示"什么时候加的"（用户据此判断这条还该不该留）；
      // 大文件排除名单不展示，所以格式化交给调用方。
      formatMeta={(entry) =>
        entry.addedAt ? t('leftovers.whitelistAddedAt', { time: formatAddedTime(entry.addedAt) }) : null
      }
    />
  );
}
