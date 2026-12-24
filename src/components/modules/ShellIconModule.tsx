import { useAiModuleBridge } from '../ai/useAiModuleBridge';
// ============================================================================
// 外壳入口包含“此电脑”和左侧导航窗格，不涉及真实磁盘驱动器。
// 后端负责重新校验 CLSID、Hive、入口类型和系统保护边界，前端只维护选择与交互状态。
// ============================================================================

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CheckCircle2,
  FileText,
  FolderOpen,
  HardDriveDownload,
  Loader2,
  Lock,
  PanelLeft,
  RefreshCw,
  Shield,
  Trash2,
} from 'lucide-react';
import { ModuleCard } from '../ModuleCard';
import { ModuleScanProgress } from '../ModuleScanProgress';
import { ConfirmDialog } from '../ConfirmDialog';
import { EmptyState } from '../EmptyState';
import { useToast } from '../Toast';
import { AdminRequiredHint, useAdminPrivilege } from '../AdminRequiredHint';
import {
  openShellIconBackupDir,
  openShellIconLog,
  openShellIconRegistry,
  removeShellIcon,
  restoreShellIcon,
  restartExplorer,
  scanShellIcons,
  unlockShellIcon,
  type ShellIconInfo,
  type ShellIconTarget,
} from '../../api/commands';
import { useModuleDashboard } from '../../contexts/DashboardContext';
import type { ModuleRenderProps } from './moduleProps';

type PendingAction = { target: ShellIconTarget; mode: 'remove' | 'lock' | 'restore' | 'unlock' };

function getRiskStyle(entry: ShellIconInfo, translate: (key: string) => string): { label: string; className: string } {
  if (entry.isSystemProtected || entry.riskLevel === 'protected') {
    return { label: translate('shellIcons.riskProtected'), className: 'bg-[var(--color-danger)]/10 text-[var(--color-danger)]' };
  }
  if (entry.riskLevel === 'unknown') {
    return { label: translate('shellIcons.riskUnknown'), className: 'bg-[var(--color-warning)]/10 text-[var(--color-warning)]' };
  }
  if (entry.isLocked || entry.riskLevel === 'locked') {
    return { label: translate('shellIcons.riskLocked'), className: 'bg-blue-500/10 text-blue-600 dark:text-blue-400' };
  }
  return { label: translate('shellIcons.riskThirdParty'), className: 'bg-[var(--brand-green-10)] text-[var(--brand-green)]' };
}

function targetOf(entry: ShellIconInfo): ShellIconTarget {
  // 入口类型参与后端固定路径校验，不能仅凭 CLSID 推断，以免同一 CLSID 的不同挂载点互相影响。
  return { clsid: entry.clsid, hive: entry.hive, registryView: entry.registryView, entryKind: entry.entryKind as ShellIconTarget['entryKind'] };
}

/** AI 目标 id：包含挂载类型 / Hive / 视图 / CLSID，和行 key 同源，保证同 CLSID 不同挂载点不会冲突。 */
function shellIconEntryId(entry: ShellIconInfo): string {
  return `${entry.entryKind}:${entry.hive}:${entry.registryView}:${entry.clsid}`;
}

/**
 * 当前为什么不能由 AI 移除该入口：
 * 系统保护 / 无法确认应用的节点不能动；已锁定项只能解锁或恢复；HKLM 且非管理员会写失败。
 */
function getShellIconBlockedReason(entry: ShellIconInfo, isAdmin: boolean | null): string | undefined {
  if (entry.isSystemProtected || entry.riskLevel === 'protected' || entry.riskLevel === 'unknown') {
    return '系统保护或无法确认的入口，不允许清理';
  }
  if (entry.isLocked || entry.riskLevel === 'locked') return '已移除或锁定，只能解锁或恢复';
  if (entry.hive.toUpperCase() === 'HKLM' && isAdmin === false) return '需要管理员权限';
  return undefined;
}

function ShellIconRow({
  entry,
  busy,
  onAction,
  onOpenRegistry,
}: {
  entry: ShellIconInfo;
  busy: boolean;
  onAction: (action: PendingAction) => void;
  onOpenRegistry: (target: ShellIconTarget) => void;
}) {
  const { t } = useTranslation('common');
  const { t: moduleT } = useTranslation('modules');
  const risk = getRiskStyle(entry, moduleT);
  const protectedEntry = entry.isSystemProtected || entry.riskLevel === 'unknown';
  const isNavigationEntry = entry.entryKind === 'navigationPane';
  // 锁定态两种来源：旧版锁定保留的空节点，以及新版彻底删除后从备份找回的节点。
  // 两者都不能再删除/锁定，只能恢复或解锁；导航窗格不支持防复活锁，只有恢复。
  const isRemovedEntry = entry.isLocked;

  return (
    <div className="glass-block rounded-xl border border-[var(--border-color)] bg-[var(--bg-main)] p-4">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--brand-green-10)]">
          {protectedEntry ? <Shield className="h-5 w-5 text-[var(--color-warning)]" /> : isNavigationEntry ? <PanelLeft className="h-5 w-5 text-[var(--brand-green)]" /> : <HardDriveDownload className="h-5 w-5 text-[var(--brand-green)]" />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate text-sm font-semibold text-[var(--text-primary)]" title={entry.name}>{entry.name}</p>
            <span className={`rounded-full px-2 py-0.5 text-[0.71rem] font-medium ${risk.className}`}>{risk.label}</span>
            <span className="rounded-full bg-[var(--bg-hover)] px-2 py-0.5 text-[0.71rem] text-[var(--text-muted)]">{moduleT(isNavigationEntry ? 'shellIcons.navigationPane' : 'shellIcons.myComputer')}</span>
            <span className="rounded-full bg-[var(--bg-hover)] px-2 py-0.5 text-[0.71rem] text-[var(--text-muted)]">{entry.hive} / {entry.registryView}</span>
          </div>
          <p className="mt-1 break-all font-mono text-[0.79rem] text-[var(--text-muted)]">{entry.clsid}</p>
          <p className="mt-1 break-all text-xs font-medium text-[var(--text-secondary)]">{t('associatedApp')}：{entry.applicationName || t('unknownApp')}</p>
          <p className="mt-1 break-all text-xs text-[var(--text-faint)]">{moduleT('shellIcons.component')}: {entry.sourcePath || entry.riskReason}</p>
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
          {!protectedEntry && !isRemovedEntry && (
            <>
              <button type="button" disabled={busy} onClick={() => onAction({ target: targetOf(entry), mode: 'remove' })} className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-color)] px-2 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-50" title={t('shellRemoveTitle')}>
                <Trash2 className="h-3.5 w-3.5" />{moduleT('shellIcons.remove')}
              </button>
              {!isNavigationEntry && <button type="button" disabled={busy} onClick={() => onAction({ target: targetOf(entry), mode: 'lock' })} className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2 py-1 text-xs text-white hover:bg-red-700 disabled:opacity-50" title={t('shellLockTitle')}>
                <Lock className="h-3.5 w-3.5" />{moduleT('shellIcons.lock')}
              </button>}
            </>
          )}
          {isRemovedEntry && !isNavigationEntry && (
            <>
              <button type="button" disabled={busy} onClick={() => onAction({ target: targetOf(entry), mode: 'restore' })} className="inline-flex items-center gap-1 rounded-lg bg-[var(--brand-green)] px-2 py-1 text-xs text-white hover:opacity-90 disabled:opacity-50"><RefreshCw className="h-3.5 w-3.5" />{moduleT('shellIcons.restore')}</button>
              <button type="button" disabled={busy} onClick={() => onAction({ target: targetOf(entry), mode: 'unlock' })} className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-color)] px-2 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-50" title={moduleT('shellIcons.unlockTitle')}>
                <Lock className="h-3.5 w-3.5" />{moduleT('shellIcons.unlock')}
              </button>
            </>
          )}
          {isRemovedEntry && isNavigationEntry && <button type="button" disabled={busy} onClick={() => onAction({ target: targetOf(entry), mode: 'restore' })} className="inline-flex items-center gap-1 rounded-lg bg-[var(--brand-green)] px-2 py-1 text-xs text-white hover:opacity-90 disabled:opacity-50"><RefreshCw className="h-3.5 w-3.5" />{moduleT('shellIcons.restore')}</button>}
        </div>
      </div>
      <div className="mt-3 flex items-center justify-between gap-2 border-t border-[var(--border-muted)] pt-2">
        <p className="min-w-0 break-all text-[0.79rem] text-[var(--text-faint)]">{entry.regPath}</p>
        <button type="button" disabled={busy} onClick={() => onOpenRegistry(targetOf(entry))} className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border-color)] px-2 py-1 text-[0.79rem] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] disabled:opacity-50" title={t('openRegistryNode')}>
          <FolderOpen className="h-3.5 w-3.5" />{moduleT('shellIcons.openRegistry')}
        </button>
      </div>
    </div>
  );
}

function ShellEntrySection({
  title,
  entries,
  busy,
  onAction,
  onOpenRegistry,
}: {
  title: string;
  entries: ShellIconInfo[];
  busy: boolean;
  onAction: (action: PendingAction) => void;
  onOpenRegistry: (target: ShellIconTarget) => void;
}) {
  return (
    <section className="space-y-2">
      <h3 className="text-xs font-semibold text-[var(--text-secondary)]">{title}</h3>
      <div className="space-y-2">
        {entries.map(entry => (
          <ShellIconRow
            key={`${entry.entryKind}-${entry.hive}-${entry.registryView}-${entry.clsid}`}
            entry={entry}
            busy={busy}
            onAction={onAction}
            onOpenRegistry={onOpenRegistry}
          />
        ))}
      </div>
    </section>
  );
}

export function ShellIconModule({ isPageActive = true }: ModuleRenderProps) {
  const { t: navT } = useTranslation('nav');
  const { t } = useTranslation('common');
  const { t: moduleT } = useTranslation('modules');
  const { moduleState, updateModuleState, oneClickScanTrigger } = useModuleDashboard('shellIcons');
  const isAdmin = useAdminPrivilege();
  const { showToast } = useToast();
  const [entries, setEntries] = useState<ShellIconInfo[] | null>(null);
  // 接入 AI 助手：可读 + 可按条目移除（移除前后端自动备份，复用 remove_shell_icon）。
  useAiModuleBridge('shell-icons', {
    // 只读读取：让助手能"往下看"到底有哪些条目（一次一页，由模型决定要不要继续）。
    readItems: (_targetId, offset, limit) => {
      const list = entries ?? [];
      if (list.length === 0) return null;
      return {
        total: list.length,
        lines: list.slice(offset, offset + limit).map(
          (item) => `${item.name}  ${item.clsid}  （${item.hive}）`,
        ),
      };
    },
    // 只读：单条详情。itemId 用 read_items 行首那个入口名，找不到再用 CLSID 兜一次。
    readItemDetail: (itemId) => {
      const wanted = itemId.trim();
      if (!wanted) return null;
      const list = entries ?? [];
      const item =
        list.find((entry) => entry.name.trim() === wanted) ??
        list.find((entry) => entry.clsid.trim() === wanted);
      if (!item) return null;
      // 挂载位置与风险判定都由后端给出，这里只做转述，不自己下结论。
      return [
        `名称：${item.name}`,
        `关联应用：${item.applicationName || '（无法识别，可能是第三方或已卸载的程序）'}`,
        `CLSID：${item.clsid}`,
        `挂载位置：${item.entryKind === 'navigationPane' ? '资源管理器左侧导航窗格' : '「此电脑」'}`
          + `（${item.hive}${item.registryView && item.registryView !== 'default' ? ` / ${item.registryView} 位视图` : ''}）`,
        `注册表路径：${item.regPath}`,
        `程序路径：${item.sourcePath || '（未记录）'}`,
        `风险判定：${item.riskReason || item.riskLevel}`,
        item.isSystemProtected
          ? '结论：系统保护项，界面上不允许处理。'
          : item.isLocked
            ? '结论：当前处于锁定状态（已由 LightC 移除/锁定），需要先解锁才能再操作。'
            : '结论：可以移除（移除前会自动备份，可恢复）。',
      ].join('\n');
    },
    summary: () => {
      if (!entries || entries.length === 0) return null;
      const names = entries.slice(0, 8).map((entry) => entry.name).filter(Boolean).join('、');
      return [
        `共 ${entries.length} 项第三方外壳入口（桌面「此电脑」等位置）。`,
        names ? `包括：${names}${entries.length > 8 ? ' 等' : ''}。` : '',
      ].filter(Boolean).join('');
    },
    // 可操作项 = 扫描到的全部入口；受保护/无法识别/已锁定/当前无权限的项会带不可操作原因。
    targets: () =>
      (entries ?? []).map((entry) => ({
        id: shellIconEntryId(entry),
        label: entry.name,
        detail: [
          entry.applicationName ? `关联应用：${entry.applicationName}` : '',
          entry.entryKind === 'navigationPane' ? '导航窗格' : '此电脑',
          entry.hive,
          entry.riskReason,
        ].filter(Boolean).join(' · '),
        actionBlockedReason: getShellIconBlockedReason(entry, isAdmin),
      })),
    // 外壳图标没有勾选模型，AI 只支持「移除」；等待用户勾选并二次确认后才执行。
    onDelete: (ids) => deleteShellIconsByIds(ids),
  });

  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [busyTarget, setBusyTarget] = useState<string | null>(null);
  const [isOpeningBackup, setIsOpeningBackup] = useState(false);
  const lastScanTrigger = useRef(0);

  const scan = useCallback(async () => {
    updateModuleState('shellIcons', { status: 'scanning', error: null });
    try {
      const result = await scanShellIcons();
      setEntries(result);
      updateModuleState('shellIcons', { status: 'done', fileCount: result.length, totalSize: 0 });
    } catch (error) {
      updateModuleState('shellIcons', { status: 'error', error: String(error) });
    }
  }, [updateModuleState]);

  /**
   * 按 id 子集移除外壳入口：逐个调用现有 remove_shell_icon(mode=1)，
   * 后端会重新校验目标并自动备份；失败逐项收集，成功数以后端返回为准。
   */
  const deleteShellIconsByIds = useCallback(async (ids: string[]) => {
    const byId = new Map((entries ?? []).map((entry) => [shellIconEntryId(entry), entry]));
    const targetEntries = ids
      .map((id) => byId.get(id))
      .filter((entry): entry is ShellIconInfo => Boolean(entry));
    const failures: { name: string; reason: string }[] = [];
    const actionable: ShellIconInfo[] = [];
    for (const entry of targetEntries) {
      const blocked = getShellIconBlockedReason(entry, isAdmin);
      if (blocked) failures.push({ name: entry.name, reason: blocked });
      else actionable.push(entry);
    }
    if (actionable.length === 0) {
      return {
        deletedCount: 0,
        failures: failures.length > 0
          ? failures
          : [{ name: '', reason: '目标已不存在或当前不可处理，请重新扫描' }],
      };
    }

    setBusyTarget('ai-cleanup');
    let deletedCount = 0;
    try {
      for (const entry of actionable) {
        try {
          const result = await removeShellIcon(targetOf(entry), 1);
          if (result.success) deletedCount += 1;
          else failures.push({ name: entry.name, reason: result.message || '移除失败' });
        } catch (error) {
          failures.push({ name: entry.name, reason: String(error) });
        }
      }
    } finally {
      setBusyTarget(null);
    }
    if (deletedCount > 0) await scan();
    return { deletedCount, failures };
  }, [entries, isAdmin, scan]);

  useEffect(() => {
    if (oneClickScanTrigger > 0 && oneClickScanTrigger !== lastScanTrigger.current) {
      lastScanTrigger.current = oneClickScanTrigger;
      void scan();
    }
  }, [oneClickScanTrigger, scan]);

  // 旧版本遗留的空锁定节点仍保留操作入口，重新执行时会物理删除并校验结果。
  const actionableCount = useMemo(() => entries?.filter(entry => !entry.isSystemProtected && entry.riskLevel !== 'unknown').length ?? 0, [entries]);
  const myComputerEntries = useMemo(() => entries?.filter(entry => entry.entryKind !== 'navigationPane') ?? [], [entries]);
  const navigationEntries = useMemo(() => entries?.filter(entry => entry.entryKind === 'navigationPane') ?? [], [entries]);

  const executeAction = useCallback(async (action: PendingAction) => {
    const key = `${action.target.hive}:${action.target.registryView}:${action.target.clsid}`;
    setBusyTarget(key);
    try {
      const result = action.mode === 'remove'
        ? await removeShellIcon(action.target, 1)
        : action.mode === 'lock'
          ? await removeShellIcon(action.target, 2)
          : action.mode === 'unlock'
            ? await unlockShellIcon(action.target)
            : await restoreShellIcon(action.target);
      showToast({ type: 'success', title: moduleT('shellIcons.actionCompleted'), description: result.message });
      await scan();
    } catch (error) {
      showToast({ type: 'error', title: moduleT('shellIcons.actionFailed'), description: String(error) });
    } finally {
      setBusyTarget(null);
      setPendingAction(null);
    }
  }, [scan, showToast]);
  if (!isPageActive && !pendingAction) return null;

  return (
    <>
      <ModuleCard
        id="shellIcons"
        title={navT('shellIcons')}
        description={navT('shellIconsDesc')}
        icon={<HardDriveDownload className="h-6 w-6 text-[var(--brand-green)]" />}
        status={moduleState.status}
        fileCount={moduleState.fileCount}
        totalSize={0}
        countLabel={moduleT('shellIcons.nodes')}
        hideTotalSize
        onScan={() => void scan()}
        scanDisabled={Boolean(busyTarget)}
        scanButtonText={moduleState.status === 'scanning' ? t('scanningShort') : entries ? t('rescan') : moduleT('shellIcons.scan')}
        error={moduleState.error}
        titleExtra={<span className="rounded-full bg-orange-500/10 px-2 py-1 text-[0.71rem] font-medium text-orange-600 dark:text-orange-400">{moduleT('shellIcons.caution')}</span>}
      >
        <div className="space-y-4 p-5">
        {/* HKLM 下的节点与父级锁定都需要管理员权限；标准用户下应提前告知，而不是逐项报错 */}
        {isAdmin === false && <AdminRequiredHint description={moduleT('shellIcons.adminHint')} />}
        {!entries && moduleState.status === 'idle' && <EmptyState icon={HardDriveDownload} title={t('notScannedShellIcons')} description={t('shellScanDescription')} />}
          {moduleState.status === 'scanning' && !entries && (
            <ModuleScanProgress
              title={t('scanningShort')}
              description={moduleT('shellIcons.scanningDesc')}
              icon={<Loader2 className="h-7 w-7 animate-spin text-[var(--brand-green)]" />}
            />
          )}

          {entries && (
            <>
              <div className="grid grid-cols-3 gap-3">
                <div className="glass-block rounded-xl bg-[var(--bg-main)] p-3 text-center"><p className="text-xl font-bold text-[var(--text-primary)]">{entries.length}</p><p className="text-xs text-[var(--text-muted)]">{moduleT('shellIcons.scannedNodes')}</p></div>
                <div className="rounded-xl bg-[var(--brand-green-10)] p-3 text-center"><p className="text-xl font-bold text-[var(--brand-green)]">{actionableCount}</p><p className="text-xs text-[var(--text-muted)]">{moduleT('shellIcons.actionableNodes')}</p></div>
                <div className="rounded-xl bg-blue-500/10 p-3 text-center"><p className="text-xl font-bold text-blue-600 dark:text-blue-400">{entries.filter(entry => entry.isLocked).length}</p><p className="text-xs text-[var(--text-muted)]">{moduleT('shellIcons.lockedNodes')}</p></div>
              </div>
              <div className="glass-block flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-color)] bg-[var(--bg-main)] p-3">
                <div className="flex flex-wrap gap-2 text-xs text-[var(--text-muted)]"><span className="inline-flex items-center gap-1"><Shield className="h-3.5 w-3.5 text-[var(--color-warning)]" />{moduleT('shellIcons.protectedHint')}</span><span className="inline-flex items-center gap-1"><CheckCircle2 className="h-3.5 w-3.5 text-[var(--brand-green)]" />{moduleT('shellIcons.backupHint')}</span></div>
                <div className="flex gap-2">
                  <button type="button" disabled={isOpeningBackup} onClick={() => { setIsOpeningBackup(true); void openShellIconBackupDir().catch(error => showToast({ type: 'error', title: moduleT('shellIcons.openBackupFailed'), description: String(error) })).finally(() => setIsOpeningBackup(false)); }} className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-color)] px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:bg-[var(--bg-hover)] disabled:opacity-50"><FolderOpen className="h-3.5 w-3.5" />{moduleT('shellIcons.backupDir')}</button>
                  <button type="button" onClick={() => void openShellIconLog().catch(error => showToast({ type: 'error', title: moduleT('shellIcons.openLogFailed'), description: String(error) }))} className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-color)] px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"><FileText className="h-3.5 w-3.5" />{moduleT('shellIcons.operationLog')}</button>
                  <button type="button" onClick={() => void restartExplorer().then(() => showToast({ type: 'success', title: moduleT('shellIcons.explorerRefreshed'), description: moduleT('shellIcons.explorerRefreshedDesc') })).catch(error => showToast({ type: 'error', title: moduleT('shellIcons.refreshFailed'), description: String(error) }))} className="inline-flex items-center gap-1 rounded-lg border border-[var(--brand-green-20)] px-2.5 py-1.5 text-xs text-[var(--brand-green)] hover:bg-[var(--brand-green-10)]"><RefreshCw className="h-3.5 w-3.5" />{moduleT('shellIcons.refresh')}</button>
                </div>
              </div>
              {entries.length === 0 ? <EmptyState icon={CheckCircle2} title={t('noThirdPartyShellIcons')} description={t('noShellIconsDescription')} tone="success" compact /> : <div className="space-y-4">
                {myComputerEntries.length > 0 && <ShellEntrySection title={moduleT('shellIcons.myComputer')} entries={myComputerEntries} busy={busyTarget !== null} onAction={setPendingAction} onOpenRegistry={(target) => { void openShellIconRegistry(target).catch(error => showToast({ type: 'error', title: t('registryLocationFailed'), description: String(error) })); }} />}
                {navigationEntries.length > 0 && <ShellEntrySection title={moduleT('shellIcons.navigationPane')} entries={navigationEntries} busy={busyTarget !== null} onAction={setPendingAction} onOpenRegistry={(target) => { void openShellIconRegistry(target).catch(error => showToast({ type: 'error', title: t('registryLocationFailed'), description: String(error) })); }} />}
              </div>}
            </>
          )}
        </div>
      </ModuleCard>

      <ConfirmDialog
        isOpen={pendingAction !== null}
        onCancel={() => setPendingAction(null)}
        onConfirm={() => { if (pendingAction) void executeAction(pendingAction); }}
        title={pendingAction?.mode === 'lock' ? moduleT('shellIcons.confirmLock') : pendingAction?.mode === 'restore' ? moduleT('shellIcons.confirmRestore') : pendingAction?.mode === 'unlock' ? moduleT('shellIcons.confirmUnlock') : moduleT('shellIcons.confirmRemove')}
        description={pendingAction?.mode === 'lock' ? moduleT('shellIcons.confirmLockDesc') : pendingAction?.mode === 'restore' ? moduleT('shellIcons.confirmRestoreDesc') : pendingAction?.mode === 'unlock' ? moduleT('shellIcons.confirmUnlockDesc') : pendingAction?.target.entryKind === 'navigationPane' ? moduleT('shellIcons.confirmNavigationRemoveDesc') : moduleT('shellIcons.confirmRemoveDesc')}
        warning={t('shellDeleteWarning')}
        confirmText={pendingAction?.mode === 'lock' ? moduleT('shellIcons.lock') : pendingAction?.mode === 'restore' ? moduleT('shellIcons.restore') : pendingAction?.mode === 'unlock' ? moduleT('shellIcons.unlock') : moduleT('shellIcons.remove')}
        isDanger
      />
    </>
  );
}

export default ShellIconModule;
