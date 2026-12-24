// ============================================================================
// AI 删除请求确认卡片（独立可复用）
//
// 刻意做成**纯展示组件**：不认识 AI、不认识任何模块，只认 props。
//   - 文案全部由调用方传入（标题、每项说明、合计、警示、按钮）→ 天然支持多语言与变化
//   - 按钮动作由调用方给（onConfirm / onCancel）→ "删除"是谁来执行由模块决定
//   - 不自己发请求、不自己弹窗、不自己跳转设置
//
// 卡片支持逐项勾选：默认全选，用户可只保留想要清理的项；
// 点击确认只回调选中的 id 列表，**真正执行删除前仍由调用方弹出二次确认**。
//
// ⚠️ 设计约束：**这是写操作的最后一道门**。所以
//   1. 必须逐项列出范围，不能只说"帮你清一下"；
//   2. 不可恢复的项要单独标注（回收站这类）；
//   3. 确认按钮用危险色，和模块里原有的删除按钮保持一致。
// ============================================================================

import { useState } from 'react';
import { AlertTriangle, Loader2, ShieldAlert } from 'lucide-react';
import { Checkbox } from '../ui/Checkbox';

export interface AiDeleteRequestItem {
  /** 稳定标识，回调时原样带回，模块据此定位真实目标 */
  id: string;
  /** 主文案：名称 */
  label: string;
  /** 次要说明：大小、项数等，由调用方格式化好（组件不做单位换算） */
  detail?: string;
  /** 该项删除后不可恢复：会单独标注，提醒用户这不是普通缓存 */
  irreversible?: boolean;
}

export interface AiDeleteRequestCardProps {
  title: string;
  items: AiDeleteRequestItem[];
  /** 合计说明，按当前勾选数生成，例如 "已选 1 / 3 项" */
  totalLabel: (selectedCount: number, totalCount: number) => string;
  /** 全选 / 取消全选切换文案（由调用方本地化） */
  selectAllLabel: string;
  deselectAllLabel: string;
  /** 风险提示；不传则不显示这一段 */
  warning?: string;
  /** 被禁用时展示的原因（例如"正在生成回答"）。
   * 有值时确认按钮禁用 —— 卡片仍显示，比让用户点不动又不知道为什么清楚。
   */
  disabledReason?: string;
  /** 「不可恢复」标记的文案。有 irreversible 项时**必须**由调用方传入（保证多语言）。 */
  irreversibleLabel?: string;
  confirmLabel: string;
  cancelLabel: string;
  /** 正在执行二次确认 / 删除：勾选与按钮都禁用并转圈，避免重复提交 */
  busy?: boolean;
  /** 点击确认：只带用户勾选的 id；调用方负责弹二次确认后再真正执行 */
  onConfirm: (selectedIds: string[]) => void;
  onCancel: () => void;
}

export function AiDeleteRequestCard({
  title,
  items,
  totalLabel,
  selectAllLabel,
  deselectAllLabel,
  warning,
  disabledReason,
  irreversibleLabel,
  confirmLabel,
  cancelLabel,
  busy = false,
  onConfirm,
  onCancel,
}: AiDeleteRequestCardProps) {
  // 初始全选：AI 的建议默认采纳，用户再按需取消其中某些项
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(items.map((item) => item.id)),
  );
  const totalCount = items.length;
  const selectedCount = items.reduce(
    (count, item) => (selectedIds.has(item.id) ? count + 1 : count),
    0,
  );
  const allSelected = totalCount > 0 && selectedCount === totalCount;
  const partiallySelected = selectedCount > 0 && !allSelected;
  const confirmDisabled = busy || Boolean(disabledReason) || selectedCount === 0;

  const toggleItem = (id: string, checked: boolean) => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const toggleAll = () => {
    setSelectedIds(allSelected ? new Set() : new Set(items.map((item) => item.id)));
  };

  const handleConfirm = () => {
    const selected = items.filter((item) => selectedIds.has(item.id)).map((item) => item.id);
    if (selected.length > 0) onConfirm(selected);
  };

  return (
    <div className="overflow-hidden rounded-xl border border-[var(--color-danger)]/40 bg-[var(--bg-card)]">
      <div className="flex items-center gap-2 border-b border-[var(--color-danger)]/25 bg-[var(--color-danger)]/5 px-3 py-2">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[var(--color-danger)]" />
        <span className="min-w-0 flex-1 text-xs font-medium text-[var(--text-primary)]">{title}</span>
      </div>

      {/* 全选行：与列表项共用 Checkbox，半选态表达"只勾了其中几项" */}
      <div className="flex items-center justify-between gap-3 border-b border-[var(--border-color)] px-3 py-1.5">
        <label className="flex min-w-0 cursor-pointer items-center gap-1.5 text-xs text-[var(--text-secondary)]">
          <Checkbox
            checked={allSelected}
            indeterminate={partiallySelected}
            disabled={busy || totalCount === 0}
            onChange={toggleAll}
          />
          <span>{allSelected ? deselectAllLabel : selectAllLabel}</span>
        </label>
        <span className="shrink-0 text-[0.79rem] tabular-nums text-[var(--text-muted)]">
          {totalLabel(selectedCount, totalCount)}
        </span>
      </div>

      <ul className="max-h-[12em] space-y-1 overflow-y-auto px-3 py-2">
        {items.map((item) => (
          <li key={item.id}>
            <label className="flex cursor-pointer items-start justify-between gap-3 text-xs">
              <span className="flex min-w-0 items-start gap-1.5">
                <Checkbox
                  className="mt-0.5"
                  checked={selectedIds.has(item.id)}
                  disabled={busy}
                  onChange={(checked) => toggleItem(item.id, checked)}
                />
                <span className="min-w-0 break-words text-[var(--text-primary)]">{item.label}</span>
                {item.irreversible && irreversibleLabel ? (
                  <span className="shrink-0 rounded px-1 py-0.5 text-[0.72rem] text-[var(--color-danger)] ring-1 ring-inset ring-[var(--color-danger)]/40">
                    {irreversibleLabel}
                  </span>
                ) : null}
              </span>
              {item.detail ? (
                <span className="shrink-0 tabular-nums text-[var(--text-muted)]">{item.detail}</span>
              ) : null}
            </label>
          </li>
        ))}
      </ul>

      <div className="border-t border-[var(--border-color)] px-3 py-2">
        {warning ? (
          <p className="flex items-start gap-1.5 text-[0.79rem] text-[var(--color-warning)]">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
            <span className="min-w-0">{warning}</span>
          </p>
        ) : null}
        {disabledReason ? (
          <p className="mt-1 text-[0.79rem] text-[var(--text-muted)]">{disabledReason}</p>
        ) : null}
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-[var(--border-color)] px-3 py-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="rounded-lg border border-[var(--border-color)] px-2.5 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          onClick={handleConfirm}
          disabled={confirmDisabled}
          className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}
