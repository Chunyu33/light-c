import { useAiModuleBridge } from '../ai/useAiModuleBridge';
import { AiAskButton } from '../ai/AiAskButton';
import { buildItemQuestion } from '../ai/aiQuestions';
// ============================================================================
// 大文件清理模块组件
// 在仪表盘中展示大文件扫描和清理功能
// ============================================================================

import { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { FileBox, Trash2, FileWarning, FolderOpen, Copy, StopCircle, Search, ArrowDown, ArrowUp, ArrowUpDown, Loader2, EyeOff } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { Checkbox } from '../ui/Checkbox';
import { ScanTimingPopover } from '../ScanTimingPopover';
import { AdminRequiredHint } from '../AdminRequiredHint';
import { listen } from '@tauri-apps/api/event';
import { ModuleCard } from '../ModuleCard';
import { ModuleDeleteProgress } from '../ModuleDeleteProgress';
import { ModuleOperationToolbar } from '../ModuleOperationToolbar';
import { ModuleScanProgress } from '../ModuleScanProgress';
import { ConfirmDialog } from '../ConfirmDialog';
import { EmptyState } from '../EmptyState';
import { useToast } from '../Toast';
import {
  defaultDriveLetter,
  DriveSelect,
  driveDisplayName,
  normalizeDriveLetter,
  useLocalDrives,
} from '../ui/DriveSelect';
import { useModuleDashboard } from '../../contexts/DashboardContext';
import { useSettings } from '../../contexts';
import {
  scanLargeFiles,
  cancelLargeFileScan,
  deleteFiles,
  openInFolder,
  recordCleanupAction,
  listBigFileExclusions,
  addBigFileExclusion,
  removeBigFileExclusion,
  type BigFileExclusionEntry,
  type CleanupLogEntryInput,
} from '../../api/commands';
import { formatSize, formatDate, getRiskLevelColor, getRiskLevelBgColor, getRiskLevelKey } from '../../utils/format';
import { sortFilesBySizeOrTime, type FileListSortOrder } from '../../utils/fileSort';
import { openSearchUrl } from '../../utils/searchEngine';
import type { LargeFileEntry, LargeFileScanProgress } from '../../types';
import type { ModuleRenderProps } from './moduleProps';

// 后端当前返回固定来源标签；只映射已知枚举，未知值不展示，避免误译真实文件信息。
function getLocalizedSourceLabel(sourceLabel: string, translate: (key: string) => string): string {
  const sourceKey: Record<string, string> = {
    '虚拟机磁盘': 'bigFiles.source.virtualDisk',
    '内存转储': 'bigFiles.source.memoryDump',
    '光盘镜像': 'bigFiles.source.diskImage',
    '数据库文件': 'bigFiles.source.database',
    '压缩包': 'bigFiles.source.archive',
    '日志文件': 'bigFiles.source.log',
    '系统临时文件': 'bigFiles.source.systemTemp',
    'Windows 更新缓存': 'bigFiles.source.windowsUpdate',
    'Steam 游戏文件': 'bigFiles.source.steam',
    '微信文件': 'bigFiles.source.wechat',
    'Chrome 浏览器': 'bigFiles.source.chrome',
    'Edge 浏览器': 'bigFiles.source.edge',
    'Firefox 浏览器': 'bigFiles.source.firefox',
    '下载文件': 'bigFiles.source.downloads',
    '桌面文件': 'bigFiles.source.desktop',
    '回收站': 'bigFiles.source.recycleBin',
    '视频文件': 'bigFiles.source.video',
    '音频文件': 'bigFiles.source.audio',
    '图片文件': 'bigFiles.source.image',
  };
  const key = sourceKey[sourceLabel];
  return key ? translate(key) : '';
}

// ============================================================================
// 组件实现
// ============================================================================

export function BigFilesModule({ isPageActive = true }: ModuleRenderProps) {
  const { t: navT } = useTranslation('nav');
  const { t } = useTranslation('common');
  const { moduleState, updateModuleState, triggerHealthRefresh, oneClickScanTrigger } = useModuleDashboard('bigFiles');
  const { showToast } = useToast();
  const { settings } = useSettings();
  const { drives } = useLocalDrives();

  // 防止重复扫描
  const scanningRef = useRef(false);
  // 扫描开始时间
  const scanStartRef = useRef(0);
  // 用于跟踪是否已处理过当前的一键扫描触发
  const lastScanTriggerRef = useRef(0);

  // 本地状态
  const [files, setFiles] = useState<LargeFileEntry[]>([]);
  /** 列头排序方式：默认保持后端返回顺序（Top N 本就按大小降序收集） */
  const [sortOrder, setSortOrder] = useState<FileListSortOrder>('default');

  // 排序只重排本地 Top N（默认 50 条，设置上限 500），毫秒级开销；入参数组不改
  const sortedFiles = useMemo(
    () => sortFilesBySizeOrTime(files, sortOrder, (file) => file.modified),
    [files, sortOrder],
  );

  /** 列头排序：同一列在 降序 → 升序 → 默认 之间循环，语义与社交专清详情弹窗一致 */
  const toggleSort = useCallback((column: 'size' | 'time') => {
    setSortOrder(previous => {
      const desc = column === 'size' ? 'size_desc' : 'time_desc';
      const asc = column === 'size' ? 'size_asc' : 'time_asc';
      if (previous === desc) {
        return asc;
      }
      if (previous === asc) {
        return 'default';
      }
      return desc;
    });
  }, []);

  /** 排除名单：挂载时读一次，加入/移除时本地同步；扫描侧由后端自己读同一份文件。 */
  const [exclusions, setExclusions] = useState<BigFileExclusionEntry[]>([]);
  const [isExclusionPanelOpen, setIsExclusionPanelOpen] = useState(false);
  /** 正在提交排除的路径：只锁某一行，避免整张列表不可点。 */
  const [pendingExclusionPath, setPendingExclusionPath] = useState<string | null>(null);

  // 名单读失败不打扰用户：最坏的后果只是"少显示几条"，扫描本身照常进行。
  useEffect(() => {
    let active = true;
    listBigFileExclusions()
      .then((entries) => {
        if (active) setExclusions(entries);
      })
      .catch((error) => {
        console.warn('读取大文件排除名单失败:', error);
      });
    return () => {
      active = false;
    };
  }, []);

  // 接入 AI 助手（只读）：只给摘要，不提供操作动作。
  useAiModuleBridge('big-files', {
    // 只读：单条详情。itemId 是 read_items 行首的完整路径。
    readItemDetail: (itemId) => {
      const wanted = itemId.trim();
      const file = files.find((item) => item.path === wanted || wanted.startsWith(item.path));
      if (!file) return null;
      return [
        `路径：${file.path}`,
        `大小：${formatSize(file.size)}`,
        `来源：${file.source_label || '未知来源'}`,
        `风险等级：${file.risk_level}`,
      ].join('\n');
    },
    // 只读读取：让助手能"往下看"到底有哪些条目（一次一页，由模型决定要不要继续）。
    readItems: (_targetId, offset, limit) => {
      if (files.length === 0) return null;
      return {
        total: files.length,
        lines: files.slice(offset, offset + limit).map(
          (file) => `${file.path}  ${formatSize(file.size)}  （${file.source_label || '未知来源'}）`,
        ),
      };
    },
    summary: () => {
      if (files.length === 0) return null;
      const totalSize = files.reduce((sum, file) => sum + file.size, 0);
      const topThree = [...files]
        .sort((a, b) => b.size - a.size)
        .slice(0, 3)
        .map((file) => `${file.source_label || '未知来源'} ${formatSize(file.size)}`)
        .join('、');
      // 名单非空时说明一句，否则用户会疑惑"为什么这些文件不见了"。
      const excludedLine = exclusions.length > 0
        ? `已排除 ${exclusions.length} 个路径，它们不会出现在扫描结果里。`
        : '';
      return [
        `共 ${files.length} 个大文件，合计 ${formatSize(totalSize)}；`,
        `当前已勾选 ${selectedFiles.size} 个。`,
        `最大的三个：${topThree}。`,
        excludedLine,
      ].filter(Boolean).join('');
    },
  });

  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  // 扫描路径只写不读：表头不再展示路径（实现细节），保留事件监听以免后续需要
  const [, setCurrentPath] = useState('');
  const [scanBackend, setScanBackend] = useState(''); // "mft" | "walkdir"

  // 复制路径比打开文件更适合清理列表：用户可以先在其他工具中确认文件用途，再决定是否删除。
  const copyFilePath = useCallback(async (path: string) => {
    try {
      await navigator.clipboard.writeText(path);
      showToast({ type: 'success', title: t('copyFilePathSuccess') });
    } catch (error) {
      showToast({ type: 'error', title: t('copyFilePathFailed'), description: String(error) });
    }
  }, [showToast, t]);
  const [scanStage, setScanStage] = useState('');
  const [scanDetail, setScanDetail] = useState('');
  const [backendElapsedMs, setBackendElapsedMs] = useState(0);
  // 已扫描计数只写不读：表头不再展示计数（ModuleCard 顶部已有文件总数）
  const [, setScannedCount] = useState(0);
  const [scanElapsed, setScanElapsed] = useState(0);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [selectedDriveLetter, setSelectedDriveLetter] = useState('C:');
  const selectedDriveLabel = driveDisplayName(selectedDriveLetter);

  useEffect(() => {
    if (drives.length > 0) {
      setSelectedDriveLetter((current) => {
        const normalized = normalizeDriveLetter(current);
        return drives.some((drive) => drive.drive_letter === normalized)
          ? normalized
          : defaultDriveLetter(drives);
      });
    }
  }, [drives]);

  const resetBigFilesResult = useCallback(() => {
    // 切换磁盘后旧结果已经不再对应当前目标盘，必须清空避免用户误删其他盘文件。
    setFiles([]);
    setSelectedFiles(new Set());
    setCurrentPath('');
    setScanBackend('');
    setScanStage('');
    setBackendElapsedMs(0);
    setScannedCount(0);
    updateModuleState('bigFiles', { status: 'idle', error: null, fileCount: 0, totalSize: 0, progress: 0 });
  }, [updateModuleState]);

  const handleDriveChange = useCallback((driveLetter: string) => {
    if (scanningRef.current) return;
    setSelectedDriveLetter(normalizeDriveLetter(driveLetter));
    resetBigFilesResult();
  }, [resetBigFilesResult]);

  // 监听扫描进度事件
  useEffect(() => {
    let unlisten: (() => void) | null = null;

    const setupListener = async () => {
      unlisten = await listen<LargeFileScanProgress>('large-file-scan:progress', (event) => {
        const { current_path, scanned_count, backend, stage, elapsed_ms, detail } = event.payload;
        setCurrentPath(current_path);
        setScannedCount(scanned_count);
        setScanStage(stage || '');
        setBackendElapsedMs(elapsed_ms || 0);
        setScanDetail(detail || '');
        if (backend) {
          setScanBackend(backend);
        }
      });
    };

    setupListener();

    return () => {
      if (unlisten) {
        unlisten();
      }
    };
  }, []);

  // 扫描计时器
  useEffect(() => {
    if (moduleState.status !== 'scanning') { setScanElapsed(0); return; }
    const interval = setInterval(() => {
      if (scanStartRef.current > 0) {
        setScanElapsed(Math.floor((performance.now() - scanStartRef.current) / 1000));
      }
    }, 200);
    return () => clearInterval(interval);
  }, [moduleState.status]);

  // 开始扫描 (带防抖 — scanningRef 防止重复触发)
  const handleScan = useCallback(async () => {
    if (scanningRef.current) return;
    scanningRef.current = true;

    updateModuleState('bigFiles', { status: 'scanning', error: null });
    setFiles([]);
    setCurrentPath('');
    setScanBackend('');
    setScanStage('');
    setBackendElapsedMs(0);
    setScannedCount(0);
    setScanElapsed(0);
    scanStartRef.current = performance.now();
    setSelectedFiles(new Set());

    try {
      const results = await scanLargeFiles(settings.bigFilesScanLimit, selectedDriveLetter);
      setFiles(results);

      const totalSize = results.reduce((sum, f) => sum + f.size, 0);
      updateModuleState('bigFiles', {
        status: 'done',
        fileCount: results.length,
        totalSize,
      });
    } catch (err) {
      console.error('扫描大文件失败:', err);
      updateModuleState('bigFiles', { status: 'error', error: String(err) });
    } finally {
      scanningRef.current = false;
    }
  }, [updateModuleState, settings.bigFilesScanLimit, selectedDriveLetter]);

  // 监听一键扫描触发器
  useEffect(() => {
    if (oneClickScanTrigger > 0 && oneClickScanTrigger !== lastScanTriggerRef.current) {
      lastScanTriggerRef.current = oneClickScanTrigger;
      handleScan();
    }
  }, [oneClickScanTrigger, handleScan]);

  // 停止扫描
  const handleStopScan = useCallback(async () => {
    try {
      await cancelLargeFileScan();
      showToast({ type: 'info', title: t('bigFiles.scanStopped'), description: t('bigFiles.scanStoppedDesc') });
    } catch (err) {
      console.error('停止扫描失败:', err);
    }
  }, [showToast, t]);

  // 切换文件选中状态（后端风险等级 >= 4 锁定不可选）
  const handleSearchFile = useCallback(async (path: string) => {
    try {
      // 搜索时带上完整路径，帮助用户在删除前确认文件来源和风险。
      await openSearchUrl(t('bigFiles.searchQuery', { path }));
    } catch (err) {
      console.error('搜索文件用途失败:', err);
      showToast({
        type: 'error',
        title: t('openSearchFailed'),
        description: String(err),
      });
    }
  }, [showToast, t]);

  const toggleFileSelection = useCallback((path: string, riskLevel: number) => {
    if (riskLevel >= 4) return;

    setSelectedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }, []);

  // 全选/取消全选（后端风险等级 >= 4 锁定不可选）
  const toggleSelectAll = useCallback(() => {
    const selectable = files.filter((f) => f.risk_level <= 3);
    if (selectedFiles.size === selectable.length) {
      setSelectedFiles(new Set());
    } else {
      setSelectedFiles(new Set(selectable.map((f) => f.path)));
    }
  }, [selectedFiles.size, files]);

  // 加入排除名单：本次立即从结果里移除（不必重扫），下次扫描由后端直接跳过。
  const handleExcludeFile = useCallback(async (path: string) => {
    if (pendingExclusionPath) return;
    setPendingExclusionPath(path);

    try {
      const entry = await addBigFileExclusion(path);
      setExclusions((prev) =>
        prev.some((item) => item.path === entry.path) ? prev : [...prev, entry]
      );

      // 行内移除后要同步三处状态：列表、选中集、卡片头部的合计。
      // 少同步任何一处，就会出现"清理选中 N 个"里还挂着一个已经排除掉的路径。
      const nextFiles = files.filter((file) => file.path !== path);
      setFiles(nextFiles);
      setSelectedFiles((prev) => {
        if (!prev.has(path)) return prev;
        const next = new Set(prev);
        next.delete(path);
        return next;
      });
      updateModuleState('bigFiles', {
        fileCount: nextFiles.length,
        totalSize: nextFiles.reduce((sum, file) => sum + file.size, 0),
      });

      showToast({
        type: 'success',
        title: t('bigFiles.excludeSuccess'),
        description: t('bigFiles.excludeSuccessDesc'),
      });
    } catch (error) {
      console.error('加入大文件排除名单失败:', error);
      showToast({
        type: 'error',
        title: t('bigFiles.exclusionOpFailed'),
        description: String(error),
      });
    } finally {
      setPendingExclusionPath(null);
    }
  }, [pendingExclusionPath, files, updateModuleState, showToast, t]);

  // 从名单移除：当前列表是上一轮扫描的产物，不擅自改它，让用户重扫更可预期。
  const handleRemoveExclusion = useCallback(async (path: string) => {
    try {
      await removeBigFileExclusion(path);
      setExclusions((prev) => prev.filter((item) => item.path !== path));
      showToast({ type: 'success', title: t('bigFiles.exclusionRemoved') });
    } catch (error) {
      console.error('移除大文件排除项失败:', error);
      showToast({
        type: 'error',
        title: t('bigFiles.exclusionOpFailed'),
        description: String(error),
      });
    }
  }, [showToast, t]);

  // 执行删除
  const handleDelete = useCallback(async () => {
    const paths = Array.from(selectedFiles);
    if (paths.length === 0) return;

    setIsDeleting(true);

    try {
      const result = await deleteFiles(paths);

      // 记录清理日志（所有操作都记录）
      const failedPathSet = new Set(result.failed_files?.map((f) => f.path) || []);
      const logEntries: CleanupLogEntryInput[] = paths.map((path) => {
        const file = files.find((f) => f.path === path);
        const failedFile = result.failed_files?.find((f) => f.path === path);
        return {
          category: '大文件清理',
          path,
          size: file?.size || 0,
          success: !failedPathSet.has(path),
          error_message: failedFile?.reason,
        };
      });
      recordCleanupAction(logEntries).catch((err) => {
        console.warn('记录清理日志失败:', err);
      });

      if (result.failed_count === 0) {
        showToast({
          type: 'success',
          title: t('bigFiles.deleteSuccess', { count: result.success_count }),
          description: t('bigFiles.deleteSuccessDesc', { size: formatSize(result.freed_size) }),
        });
      } else if (result.success_count === 0) {
        showToast({
          type: 'error',
          title: t('bigFiles.deleteFailed'),
          description: t('bigFiles.deleteFailedDesc', { count: result.failed_count }),
        });
      } else {
        showToast({
          type: 'warning',
          title: t('bigFiles.deletePartial'),
          description: t('bigFiles.deletePartialDesc', { success: result.success_count, failed: result.failed_count }),
        });
      }

      // 从列表中移除成功删除的文件，以返回结果为准重建状态
      if (result.success_count > 0) {
        const failedPaths = new Set(result.failed_files?.map((f) => f.path) ?? []);

        // 从文件列表中移除成功删除的（选中且不在失败列表中的）
        const newFiles = files.filter(
          (file) => !selectedFiles.has(file.path) || failedPaths.has(file.path)
        );
        setFiles(newFiles);

        // 选中状态只保留实际失败的文件
        setSelectedFiles(
          new Set([...failedPaths].filter((p) => selectedFiles.has(p)))
        );

        const newTotalSize = newFiles.reduce((sum, f) => sum + f.size, 0);
        updateModuleState('bigFiles', {
          fileCount: newFiles.length,
          totalSize: newTotalSize,
        });

        triggerHealthRefresh();
      }
    } catch (err) {
      console.error('删除大文件失败:', err);
      showToast({
        type: 'error',
        title: t('bigFiles.deleteFailed'),
        description: String(err),
      });
    } finally {
      setIsDeleting(false);
    }
  }, [selectedFiles, files, updateModuleState, triggerHealthRefresh, showToast, t]);

  // 计算选中文件的总大小
  const selectedSize = files
    .filter((f) => selectedFiles.has(f.path))
    .reduce((sum, f) => sum + f.size, 0);

  // 可选中文件数量（risk_level >= 4 被锁定，不可选）
  const selectableCount = files.filter((f) => f.risk_level <= 3).length;
  // 由当前模块控制可见性，确保操作区跟随对应结果。
  const shouldShowOperationToolbar = isPageActive;
  const isScanning = moduleState.status === 'scanning';
  const displayElapsedSeconds = isScanning
    ? scanElapsed
    : Math.round(backendElapsedMs / 1000);
  // 当前后端所有进度分支都提供稳定 stage，未知阶段统一回退到本地化提示，避免显示历史中文 message。
  const localizedScanStage = scanStage
    ? t(`bigFilesStages.${scanStage}`, { defaultValue: t('bigFiles.detecting') })
    : t('bigFiles.detecting');
  const driveSelector = (
    <div className="flex items-center gap-2 shrink-0" onClick={(event) => event.stopPropagation()}>
      <DriveSelect
        value={selectedDriveLetter}
        drives={drives}
        onChange={handleDriveChange}
        disabled={isScanning}
      />
    </div>
  );

  if (!isPageActive && !isDeleting && !showDeleteConfirm) {
    return null;
  }

  return (
    <>
      {/* 删除确认弹窗 */}
      <ConfirmDialog
        isOpen={showDeleteConfirm}
        title={t('confirmDeleteLargeFiles')}
        description={t('bigFiles.confirmDesc', { count: selectedFiles.size.toLocaleString(), size: formatSize(selectedSize) })}
        warning={t('largeFileDeleteWarning')}
        confirmText={t('confirmDelete')}
        cancelText={t('cancel')}
        onConfirm={() => {
          setShowDeleteConfirm(false);
          handleDelete();
        }}
        onCancel={() => setShowDeleteConfirm(false)}
        isDanger
      />

      <ModuleCard
        id="bigFiles"
        title={navT('bigFiles')}
        description={`${navT('bigFilesDesc')} (${selectedDriveLabel})`}
        icon={<FileBox className="w-6 h-6 text-[var(--brand-green)]" />}
        status={moduleState.status}
        fileCount={moduleState.fileCount}
        totalSize={moduleState.totalSize}
        onScan={handleScan}
        error={moduleState.error}
        titleExtra={driveSelector}
        headerExtra={
          <>
            {isScanning && (
              <button
                onClick={handleStopScan}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-500/10 hover:bg-amber-500/20 rounded-lg text-xs font-medium text-amber-600 transition"
              >
                <StopCircle className="w-3.5 h-3.5" />
                {t('stop')}
              </button>
            )}
            {/* 名单为空就不占头部空间；但面板开着时必须保留入口，
                否则删掉最后一项后面板会留在展开态、用户没有地方收起它 */}
            {(exclusions.length > 0 || isExclusionPanelOpen) && (
              <button
                onClick={() => setIsExclusionPanelOpen((open) => !open)}
                aria-expanded={isExclusionPanelOpen}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition ${
                  isExclusionPanelOpen
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                    : 'bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <EyeOff className="w-3.5 h-3.5" />
                {t('bigFiles.exclusionList')}
                <span className="tabular-nums">{exclusions.length}</span>
              </button>
            )}
          </>
        }
        allowStickyContent
      >
            {/* 删除进度改挂在悬浮操作区上（见上面的 busyContent）：
                那是 position: fixed 的层，不占文档流，所以列表既不被撑开也没有位移 ——
                大文件需要保留"我在删哪几个"的参照。 */}
            {/* 展开内容 */}
            {/* pb-20：底部操作条是 fixed 悬浮层，末端留白免得最后一行文件被它压住 */}
            <div className="pb-20">
              {shouldShowOperationToolbar && files.length > 0 && !isScanning && (
            // 公共操作条统一处理底部定位，按钮内容仍由大文件模块维护。
            <ModuleOperationToolbar
              moduleId="bigFiles"
              busy={isDeleting}
              busyContent={
                <ModuleDeleteProgress
                  variant="floating"
                  phaseLabel={t('bigFiles.deleting')}
                  progressLabel={t('bigFiles.deletingDesc', { count: selectedFiles.size.toLocaleString() })}
                />
              }
            >
              <button
                onClick={toggleSelectAll}
                className="module-operation-toolbar__button module-operation-toolbar__button--muted"
              >
                {selectedFiles.size === selectableCount && selectableCount > 0 ? t('deselectAll') : t('selectAll')}
              </button>
              <button
                onClick={() => setShowDeleteConfirm(true)}
                disabled={selectedFiles.size === 0}
                className="module-operation-toolbar__button module-operation-toolbar__button--danger"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {t('cleanSelected', { count: selectedFiles.size })}
              </button>
            </ModuleOperationToolbar>
          )}

          {/* 排除名单内联面板：名单本质是"一串路径"，再套一层弹窗只是多一次点击和多一层遮挡。
              折叠动画沿用项目统一的 height 0→auto（0.24s）。 */}
          <AnimatePresence initial={false}>
            {isExclusionPanelOpen && (
              <motion.div
                key="big-files-exclusions"
                className="overflow-hidden"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
              >
                <div className="border-b border-[var(--border-color)] px-4 py-3">
                  <p className="text-xs text-[var(--text-muted)]">{t('bigFiles.exclusionListDesc')}</p>
                  {exclusions.length === 0 ? (
                    <p className="py-3 text-center text-xs text-[var(--fg-muted)]">
                      {t('bigFiles.exclusionListEmpty')}
                    </p>
                  ) : (
                    <div className="mt-2 space-y-1.5">
                      {exclusions.map((entry) => (
                        <div
                          key={entry.path}
                          className="flex items-center gap-2 rounded-lg bg-[var(--bg-hover)] px-2.5 py-2"
                        >
                          <p className="min-w-0 flex-1 truncate text-xs text-[var(--text-primary)]" title={entry.path}>
                            {entry.path}
                          </p>
                          <button
                            onClick={() => void handleRemoveExclusion(entry.path)}
                            className="shrink-0 rounded p-1 text-[var(--fg-muted)] transition-colors hover:bg-[var(--bg-active)] hover:text-[var(--color-danger)]"
                            title={t('bigFiles.removeFromExclusion')}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* 非管理员时退回常规遍历（几十秒 vs 几秒）。只说「可加速」——不提权也能扫完。 */}
          <AdminRequiredHint className="mx-4 mt-3" variant="performance" />

          {/* 列表表头：仅在有结果时出现（files.length === 0 的扫描中状态由下方大进度块负责，
              两者互斥，避免同一时刻两个 loading）；扫描中左侧显示当前阶段，扫完只留列名。
              不再展示扫描模式（MFT/常规）、计数与路径——引擎是实现细节，
              用户只关心结果与耗时；大小/修改时间可点击排序（图标语义与社交专清弹窗一致）；
              扫描耗时与耗时明细固定在表头最右。 */}
          {files.length > 0 && (
            <div className="px-4 py-2 border-b border-[var(--border-color)] flex items-center gap-3 text-xs shrink-0">
              <div className="flex-1 min-w-0 flex items-center gap-2 text-[var(--text-muted)]">
                {isScanning && (
                  <>
                    <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                    <span className="truncate">{localizedScanStage}</span>
                  </>
                )}
              </div>
              <button
                onClick={() => toggleSort('size')}
                title={t('bigFiles.sortBySize')}
                className={`shrink-0 flex items-center gap-1 transition-colors ${
                  sortOrder === 'size_desc' || sortOrder === 'size_asc'
                    ? 'text-[var(--brand-green)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {t('bigFiles.sizeColumn')}
                {sortOrder === 'size_desc' ? (
                  <ArrowDown className="w-3 h-3" />
                ) : sortOrder === 'size_asc' ? (
                  <ArrowUp className="w-3 h-3" />
                ) : (
                  <ArrowUpDown className="w-3 h-3 opacity-40" />
                )}
              </button>
              <button
                onClick={() => toggleSort('time')}
                title={t('bigFiles.sortByModifiedTime')}
                className={`shrink-0 flex items-center gap-1 transition-colors ${
                  sortOrder === 'time_desc' || sortOrder === 'time_asc'
                    ? 'text-[var(--brand-green)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {t('bigFiles.modifiedTimeColumn')}
                {sortOrder === 'time_desc' ? (
                  <ArrowDown className="w-3 h-3" />
                ) : sortOrder === 'time_asc' ? (
                  <ArrowUp className="w-3 h-3" />
                ) : (
                  <ArrowUpDown className="w-3 h-3 opacity-40" />
                )}
              </button>
              {displayElapsedSeconds > 0 && (
                <span className="shrink-0 text-[var(--fg-faint)] tabular-nums">
                  {t('bigFiles.scanElapsed', { time: `${displayElapsedSeconds}s` })}
                </span>
              )}
              {/* 耗时明细：默认收起，点秒表才看；靠近右边缘用 right 对齐防溢出 */}
              <ScanTimingPopover
                groups={scanDetail ? [{ title: '', rows: [], note: scanDetail }] : []}
                align="right"
              />
            </div>
          )}

          {/* 空状态 */}
          {moduleState.status === 'idle' && files.length === 0 && (
            <div className="p-4">
              <EmptyState
                icon={FileBox}
                  title={t('notScannedLargeFiles')}
                description={t('bigFiles.emptyDesc')}
              />
            </div>
          )}

          {/* 扫描中状态：统一走公共组件。
              引擎名（MFT / 常规遍历）、当前阶段、正在扫描的路径都属于实现细节，
              用户看结果时不需要；阶段耗时要看有 ScanTimingPopover。
              这里只留"在扫什么"和"结果大概长什么样"。 */}
          {isScanning && files.length === 0 && (
            <div className="p-4">
              <ModuleScanProgress
                title={
                  scanBackend === 'mft'
                    ? t('bigFiles.mftScanning', { drive: selectedDriveLabel })
                    : scanBackend === 'walkdir'
                      ? t('bigFiles.walkdirScanning', { drive: selectedDriveLabel })
                      : t('scanningShort')
                }
                description={t('bigFiles.scanningDesc')}
              />
            </div>
          )}

          {/* 文件列表：每行是公共 .list-row-card 圆角小片（定义见 styles/layout.css）。
              不画任何行分隔线 —— 液态玻璃下靠留白 + 材质分隔，
              通栏实线/渐隐 hairline 都会把半透明列表切成"色带" */}
          {files.length > 0 && (
            <div>
              {sortedFiles.map((file, index) => {
                const riskLevel = file.risk_level;
                const isSelected = selectedFiles.has(file.path);
                const isLocked = riskLevel >= 4; // 后端风险等级 >= 4，锁定不可删除
                const localizedSourceLabel = getLocalizedSourceLabel(file.source_label, t);

                return (
                  <div
                    key={file.path}
                    onClick={() => toggleFileSelection(file.path, riskLevel)}
                    className={`
                      list-row-card
                      px-4 py-3 flex items-center gap-3 cursor-pointer transition-all
                      ${isLocked ? 'bg-rose-500/5 cursor-not-allowed' :
                        isSelected ? 'bg-[var(--brand-green-10)] hover:bg-[var(--brand-green-10)]' : 'hover:bg-[var(--bg-hover)]'}
                    `}
                  >
                    {/* 序号 + 复选框 */}
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="w-5 text-center text-xs font-medium text-[var(--fg-faint)]">
                        {index + 1}
                      </span>
                      {/* 复用 ui/Checkbox（旧驱动清理同款）。锁定项禁用勾选，
                          "为什么不可删"由行内的 🔒 风险标签表达，不再在勾选框里画 X */}
                      <Checkbox
                        checked={isSelected}
                        disabled={isLocked}
                        locked={isLocked}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => toggleFileSelection(file.path, riskLevel)}
                      />
                    </div>

                    {/* 文件图标 */}
                    <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${getRiskLevelBgColor(riskLevel)}`}>
                      <FileWarning className={`w-4 h-4 ${getRiskLevelColor(riskLevel)}`} />
                    </div>

                    {/* 文件信息 */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-sm text-[var(--fg-primary)] truncate font-medium" title={file.path}>
                          {file.path.split('\\').pop() || file.path}
                        </p>
                        {localizedSourceLabel && (
                          <span className="shrink-0 px-1.5 py-0.5 rounded text-[0.64rem] font-medium bg-[var(--bg-hover)] text-[var(--fg-muted)]">
                            {localizedSourceLabel}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[var(--fg-muted)] truncate mt-0.5" title={file.path}>
                        {file.path}
                      </p>
                    </div>

                    {/* 右侧信息 */}
                    <div className="text-right shrink-0">
                      <p className="text-sm font-bold text-emerald-600">{formatSize(file.size)}</p>
                      <div className="flex items-center justify-end gap-2 mt-0.5">
                        <span className="text-[0.71rem] text-[var(--fg-muted)]">{formatDate(file.modified)}</span>
                        <span className={`px-1.5 py-0.5 rounded-full text-[0.64rem] font-semibold ${getRiskLevelColor(riskLevel)} ${getRiskLevelBgColor(riskLevel)}`}>
                          {isLocked ? '🔒 ' : ''}{t(getRiskLevelKey(riskLevel))}
                        </span>
                      </div>
                    </div>

                    {/* 操作按钮 */}
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSearchFile(file.path);
                        }}
                        className="p-1.5 hover:bg-[var(--bg-hover)] rounded-lg transition text-[var(--fg-muted)] hover:text-emerald-600"
                  title={t('searchDeletionAdvice')}
                      >
                        <Search className="w-4 h-4" />
                      </button>
                      {/* 快捷提问：问的是"这个文件是什么、能不能删"，
                          所以用完整问句而不是搜索引擎关键字（见 aiQuestions 的说明）。 */}
                      <AiAskButton
                        question={buildItemQuestion(file.path, 'file')}
                        className="inline-flex h-7 w-7 items-center justify-center"
                      />
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          openInFolder(file.path);
                        }}
                        className="p-1.5 hover:bg-[var(--bg-hover)] rounded-lg transition text-[var(--fg-muted)] hover:text-emerald-600"
                  title={t('openInFolder')}
                      >
                        <FolderOpen className="w-4 h-4" />
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          void copyFilePath(file.path);
                        }}
                        className="p-1.5 hover:bg-[var(--bg-hover)] rounded-lg transition text-[var(--fg-muted)] hover:text-emerald-600"
                  title={t('copyFilePath')}
                      >
                        <Copy className="w-4 h-4" />
                      </button>
                      {/* 排除：连锁定项（风险 >= 4、不可选）也允许排除 —— "删不了但不想再看见它"
                          恰恰是这个按钮最主要的用途。 */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleExcludeFile(file.path);
                        }}
                        disabled={pendingExclusionPath === file.path}
                        className="p-1.5 hover:bg-[var(--bg-hover)] rounded-lg transition text-[var(--fg-muted)] hover:text-emerald-600 disabled:opacity-40 disabled:cursor-not-allowed"
                        title={t('bigFiles.excludeFromScan')}
                      >
                        <EyeOff className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </ModuleCard>
    </>
  );
}

export default BigFilesModule;
