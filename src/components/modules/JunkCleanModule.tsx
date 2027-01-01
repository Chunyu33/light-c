// ============================================================================
// 垃圾清理模块组件
// 在仪表盘中展示垃圾文件扫描和清理功能
// ============================================================================

import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import i18n from '../../i18n';
import { useSettings } from '../../contexts';
import { useTranslation } from 'react-i18next';
import { RefreshCw, Trash2 } from 'lucide-react';
import { listen } from '@tauri-apps/api/event';
import { ModuleCard } from '../ModuleCard';
import { ModuleDeleteProgress } from '../ModuleDeleteProgress';
import { ModuleOperationToolbar } from '../ModuleOperationToolbar';
import { ModuleScanProgress } from '../ModuleScanProgress';
import { StopScanButton } from '../ui/StopScanButton';
import { CategoryCard } from '../CategoryCard';
import { AdminRequiredHint } from '../AdminRequiredHint';
import { ScanSummary } from '../ScanSummary';
import { ScanTimingPopover, type TimingGroup } from '../ScanTimingPopover';
import { ConfirmDialog } from '../ConfirmDialog';
import { EmptyState } from '../EmptyState';
import { Switch } from '../ui/Switch';
import { useToast } from '../Toast';
import { useModuleDashboard } from '../../contexts/DashboardContext';
import {
  cancelDeepJunkScan,
  cancelDelete,
  deleteDeepJunkFiles,
  enhancedDeleteFiles,
  getDeepJunkCategoryPage,
  getWindowsUpdateStatus,
  recordCleanupAction,
  scanDeepJunkFiles,
  scanJunkFiles,
  type CleanupLogEntryInput,
  type EnhancedDeleteResult,
  type WindowsUpdateStatus,
} from '../../api/commands';
import { formatSize } from '../../utils/format';
import {
  buildDefaultSelection,
  buildSelectAllSelection,
  getCategorySelectionState,
  getExcludedPaths,
  getSelectionStats,
  isPagedCategory,
} from '../../utils/junkSelection';
import { openSearchUrl } from '../../utils/searchEngine';
import { RECYCLE_BULK_WARNING_THRESHOLD } from '../../utils/recycleBin';
import type {
  CategoryScanResult,
  DeepJunkScanResult,
  EnhancedDeleteProgress,
  FileInfo,
  ScanResult,
} from '../../types';
import { useAiModuleBridge } from '../ai/useAiModuleBridge';
import type { ModuleRenderProps } from './moduleProps';

const DEEP_SCAN_STORAGE_KEY = 'lightc.junkClean.deepScan';

/** 受 Windows 更新活动影响的分类：更新下载/安装期间禁止勾选与清理。 */
const UPDATE_LOCKED_CATEGORIES = new Set(['WindowsUpdate', 'DeliveryOptimization']);
/** 后端可能返回的更新原因码；未知原因回退到通用文案，避免界面显示原始 key。 */
const UPDATE_LOCK_REASONS = new Set(['trusted_installer', 'wuauserv_active', 'winreagent_recent']);

/**
 * 分类当前为什么不能由 AI 操作（用于目标列表标注与防御性过滤）。
 * 返回 undefined 表示可操作；文案会进模型上下文，要说清原因。
 */
function getCategoryBlockedReason(
  category: CategoryScanResult,
  updateActive: boolean,
): string | undefined {
  if (category.system_managed) return '系统托管，需使用系统磁盘清理';
  if (updateActive && UPDATE_LOCKED_CATEGORIES.has(category.category)) {
    return 'Windows 更新进行中，暂不可清理';
  }
  return undefined;
}

function loadDeepScanPreference(): boolean {
  try {
    return JSON.parse(localStorage.getItem(DEEP_SCAN_STORAGE_KEY) ?? 'false') === true;
  } catch {
    // 旧版本或手工修改 localStorage 时回退到快速模式，避免阻断模块加载。
    return false;
  }
}

function mergeDeepCategoryPage(result: ScanResult, page: CategoryScanResult): ScanResult {
  return {
    ...result,
    categories: result.categories.map((category) => (
      category.display_name === page.display_name
        ? {
          ...category,
          files: [...category.files, ...page.files],
          has_more: page.has_more,
        }
        : category
    )),
  };
}

/**
 * 深度扫描只返回分类首屏；当前页全部选中且仍有后续页时，删除应覆盖完整分类。
 * 这样用户看到分类总量时，不会因为分页而只清理首屏几百 MB。
 */
// 阶段名 → 中文标签的映射；原先还有一个按阶段估算进度的 DEEP_SCAN_STAGES 常量，
// 因为估算值会往回跳已整体移除，这个常量也随之删除。

function getScanStageLabel(stage: string, isDeep: boolean): string {
  if (!isDeep) return i18n.t('scanStages.quick', { ns: 'junkClean' });
  switch (stage) {
    case 'discover': return i18n.t('scanStages.discover', { ns: 'junkClean' });
    case 'mft': return i18n.t('scanStages.mft', { ns: 'junkClean' });
    case 'path': return i18n.t('scanStages.path', { ns: 'junkClean' });
    case 'walkdir': return i18n.t('scanStages.walkdir', { ns: 'junkClean' });
    // 补扫现在和 MFT 枚举同时跑，单独一个 key 让耗时明细上说清它不是串行叠加的
    case 'walkdir_overlap': return i18n.t('scanStages.walkdirOverlap', { ns: 'junkClean' });
    case 'filter': return i18n.t('scanStages.filter', { ns: 'junkClean' });
    case 'recycle': return i18n.t('scanStages.recycle', { ns: 'junkClean' });
    case 'parallel': return i18n.t('scanStages.parallel', { ns: 'junkClean' });
    case 'merge': return i18n.t('scanStages.merge', { ns: 'junkClean' });
    case 'metadata': return i18n.t('scanStages.metadata', { ns: 'junkClean' });
    case 'result': return i18n.t('scanStages.result', { ns: 'junkClean' });
    case 'summary': return i18n.t('scanStages.summary', { ns: 'junkClean' });
    default: return i18n.t('scanStages.default', { ns: 'junkClean' });
  }
}

function formatScanDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 60) return i18n.t('seconds', { ns: 'common', count: seconds });
  return i18n.t('minutes', { ns: 'common', min: Math.floor(seconds / 60), sec: seconds % 60 });
}

function getDeletePhaseLabel(phase: EnhancedDeleteProgress['phase']): string {
  return i18n.t(`deleteProgress.${phase === 'preparing' ? 'preparing' : 'cleaning'}`, { ns: 'junkClean' });
}

function formatDeleteSpeed(progress: EnhancedDeleteProgress | null): string {
  if (!progress || progress.elapsed_ms < 1000 || progress.processed_count === 0) return i18n.t('calculating', { ns: 'common' });
  const filesPerSecond = progress.processed_count / (progress.elapsed_ms / 1000);
  return i18n.t('filesPerSecond', { ns: 'common', count: filesPerSecond.toFixed(0) });
}

function getDeleteRemainingTime(progress: EnhancedDeleteProgress | null): string {
  if (!progress || progress.processed_count === 0 || progress.total_count <= progress.processed_count) {
    return progress?.processed_count === progress?.total_count
      ? i18n.t('almostDone', { ns: 'common' })
      : i18n.t('calculating', { ns: 'common' });
  }
  const remainingCount = progress.total_count - progress.processed_count;
  const remainingMilliseconds = (progress.elapsed_ms / progress.processed_count) * remainingCount;
  return i18n.t('estimatedRemaining', { ns: 'common', time: formatScanDuration(remainingMilliseconds) });
}

// ============================================================================
// 组件实现
// ============================================================================

/**
 * 把删除失败明细按原因归并。
 *
 * 一次清理失败几十上百条很常见，逐条列出只会淹没信息。归并后每条 =
 * 一类原因 + 条数 + 一个例子路径，用户一眼看出"卡在哪"。
 * 最多 6 类，避免原因本身就很多时又变回长列表。
 */
function groupFailuresByReason(
  failed: { path: string; failure_reason?: unknown }[],
): { name: string; reason: string }[] {
  const groups = new Map<string, { count: number; example: string }>();
  for (const file of failed) {
    const reason = file.failure_reason ? JSON.stringify(file.failure_reason) : '未知原因';
    const existing = groups.get(reason);
    if (existing) {
      existing.count += 1;
    } else {
      groups.set(reason, { count: 1, example: file.path });
    }
  }
  return [...groups.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 6)
    .map(([reason, info]) => ({
      name: info.count > 1 ? `${info.count} 项（例如 ${info.example}）` : info.example,
      reason,
    }));
}

export function JunkCleanModule({ isPageActive = true }: ModuleRenderProps) {
  const { t } = useTranslation('junkClean');
  // 深度扫描的递归层数来自设置页，扫描时作为参数传给命令。
  const { settings } = useSettings();
  const {
    moduleState,
    updateModuleState,
    triggerHealthRefresh,
    oneClickScanTrigger,
    stopScanTrigger,
  } = useModuleDashboard('junk');
  const { showToast } = useToast();

  // 用于跟踪是否已处理过当前的一键扫描触发
  const lastScanTriggerRef = useRef(0);

  // 本地状态
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [deleteResult, setDeleteResult] = useState<EnhancedDeleteResult | null>(null);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteProgress, setDeleteProgress] = useState<EnhancedDeleteProgress | null>(null);
  // 已点击「停止清理」后禁用按钮，避免重复发取消请求
  const [deleteCancelRequested, setDeleteCancelRequested] = useState(false);
  // 深度分类首屏分页展示，但分类勾选必须保留“整类清理”的明确语义。
  const [selectedCategoryNames, setSelectedCategoryNames] = useState<Set<string>>(new Set());
  const [deepScanEnabled, setDeepScanEnabled] = useState(loadDeepScanPreference);
  const [deepScanResult, setDeepScanResult] = useState<DeepJunkScanResult | null>(null);
  const [scanMode, setScanMode] = useState<'quick' | 'deep' | null>(null);
  // Windows 更新活动状态：active 时更新缓存分类不默认勾选、不允许勾选与清理。
  const [updateStatus, setUpdateStatus] = useState<WindowsUpdateStatus | null>(null);

  // 接入 AI 助手：模块侧只写这一处。
  // 分工：模块说清"数据长什么样、哪些能被操作"，管道（id 格式、注入时机、
  // 确认卡片、权限）全在公共层 —— 所以各模块的写法形状一致，便于长期维护。
  useAiModuleBridge('junk-clean', {
    summary: () => {
      const result = deepScanResult ?? scanResult;
      if (!result) return null;
      // 统一走 getSelectionStats：深度扫描整类选中时要把未加载文件也计入。
      const stats = getSelectionStats(
        result.categories,
        selectedPaths,
        selectedCategoryNames,
        scanMode,
      );
      return [
        `扫描结果：共 ${result.total_file_count} 个文件，合计 ${formatSize(result.total_size)}。`,
        `用户已勾选 ${stats.count} 个文件。`,
      ].join('\n');
    },
    // 可操作项 = 分类。id 用 **category 枚举**（序列化成 "RecycleBin" 这种稳定键），
    // 不用 display_name —— 后者是本地化名称，换语言后历史里的 id 就对不上了。
    targets: () => {
      const result = deepScanResult ?? scanResult;
      if (!result) return [];
      return result.categories.map((category) => ({
        id: category.category,
        label: category.display_name,
        detail: [
          formatSize(category.total_size),
          `${category.file_count} 个文件`,
          // 已勾选数同样按整类口径统计，避免深度扫描时只报首屏 500 条。
          `已勾选 ${getCategorySelectionState(category, selectedPaths, selectedCategoryNames, scanMode).selectedCount} 个`,
          category.description,
        ].filter(Boolean).join(' · '),
        // 回收站清空后无法恢复，卡片上要单独标出来。
        // 注意不能用 system_managed：那个字段是给 Windows.old 这类系统托管目录用的。
        irreversible: category.category === 'RecycleBin',
        // 系统托管 / 更新进行中的分类仍提供给模型解释用途，但会标注不可由 AI 操作
        actionBlockedReason: getCategoryBlockedReason(category, updateStatus?.active === true),
      }));
    },
    // P3a：把 AI 点名的分类勾上。**复用模块自己的 toggleCategorySelection** ——
    // 它已经处理了"整类勾选要连带勾上分页加载的文件"等细节，
    // 另写一套必然分叉（而且那正是"AI 和手动操作结果不一致"的来源）。
    onSelect: (ids) => {
      const result = deepScanResult ?? scanResult;
      if (!result) return;
      for (const id of ids) {
        const category = result.categories.find((item) => item.category === id);
        if (!category) continue;
        // 系统托管 / 更新进行中的分类不参与 AI 勾选（后端删除入口也会再拦一道）
        if (getCategoryBlockedReason(category, updateStatus?.active === true)) continue;
        toggleCategorySelection(category.display_name, category.files, true);
      }
    },
    // 只读读取：让助手能"往下看"某个分类里到底有哪些文件（一次一页）。
    // 摘要只给到分类，这里才给到文件级 —— 但**不是全给**，一次最多一页，
    // 由模型自己决定要不要继续读。
    readItems: (targetId, offset, limit) => {
      const result = deepScanResult ?? scanResult;
      // 模型手上的是摘要里的分类 id，但它也可能照抄分类名称，两种都认
      const wanted = targetId.trim();
      const category = result?.categories.find(
        (item) => item.category === wanted || item.display_name === wanted,
      );
      if (!category) return null;
      // ⚠️ 深度扫描的分类只加载了首屏，file_count 才是全量：总数必须按**已加载的**算。
      // 否则模型照着「还有更多」往后翻，翻出已加载范围只会得到一句「没有读到内容」。
      // 首屏那条说明占一行，所以这一页少放一个文件，条数才对得上。
      const unloadedCount = Math.max(0, category.file_count - category.files.length);
      const notes = unloadedCount > 0 && offset === 0
        ? [`（这个分类共 ${category.file_count} 个文件，这里只能读到已加载的前 ${category.files.length} 个）`]
        : [];
      return {
        total: category.files.length,
        lines: [
          ...notes,
          ...category.files
            .slice(offset, offset + limit - notes.length)
            .map((file) => `${file.path}  ${formatSize(file.size)}`),
        ],
      };
    },
    // 只读：单条详情。itemId 就是 read_items 里行首那个完整路径 ——
    // 用 startsWith 兜一下，模型偶尔会把后面的说明文字一起带上。
    readItemDetail: (itemId) => {
      const result = deepScanResult ?? scanResult;
      const wanted = itemId.trim();
      if (!result || !wanted) return null;
      for (const category of result.categories) {
        const file = category.files.find((item) => item.path === wanted || wanted.startsWith(item.path));
        if (!file) continue;
        return [
          `路径：${file.path}`,
          `大小：${formatSize(file.size)}`,
          `所属分类：${category.display_name}（${category.description}）`,
          `分类风险等级：${category.risk_level}`,
        ].join('\n');
      }
      return null;
    },
    // P3b：AI 提案 + 用户确认之后才会走到这里。
    // **复用 handleDelete**（不另写删除逻辑），并显式把目标路径传进去 ——
    // 刚写进 state 的勾选在同一个 tick 里读不到。
    onDelete: async (ids) => {
      const result = deepScanResult ?? scanResult;
      if (!result) {
        return { deletedCount: 0, failures: [{ name: '', reason: '当前没有扫描结果' }] };
      }

      const paths: string[] = [];
      // 后端按 display_name 匹配分类并展开未加载文件；分类枚举 id 只用于前端定位。
      const categoryDisplayNames: string[] = [];
      const blockedFailures: { name: string; reason: string }[] = [];
      for (const id of ids) {
        const category = result.categories.find((item) => item.category === id);
        if (!category) continue;
        const blockedReason = getCategoryBlockedReason(category, updateStatus?.active === true);
        if (blockedReason) {
          blockedFailures.push({ name: category.display_name, reason: blockedReason });
          continue;
        }
        category.files.forEach((file) => paths.push(file.path));
        categoryDisplayNames.push(category.display_name);
      }
      if (paths.length === 0) {
        return {
          deletedCount: 0,
          failures: blockedFailures.length > 0
            ? blockedFailures
            : [{ name: '', reason: '目标已不存在，请重新扫描' }],
        };
      }

      const outcome = await handleDelete(paths, categoryDisplayNames);
      if (!outcome) {
        return { deletedCount: 0, failures: [{ name: '', reason: '删除未执行或失败，详情见界面提示' }] };
      }
      return {
        deletedCount: outcome.success_count,
        freedBytes: outcome.freed_physical_size,
        needsReboot: outcome.reboot_pending_count > 0,
        // 失败明细**按原因归并**再给：一次清理失败几十条是常事，
        // 逐条列出来只是噪音，用户真正要的是"哪几类原因、各多少条、举个例子"。
        failures: [
          ...blockedFailures,
          ...groupFailuresByReason(outcome.file_results.filter((file) => !file.success)),
        ],
      };
    },
  });
  const [loadingDeepCategory, setLoadingDeepCategory] = useState<string | null>(null);
  const scanningRef = useRef(false);
  const cancelRequestedRef = useRef(false);
  // 这里原来按「阶段序号」估算一个扫描百分比：后端并不上报进度总量
  //（DeepJunkScanProgress 只有 stage / processed / matched_count / elapsed_ms），
  // 阶段一变、或换分区重新走阶段，序号就可能变小 → 进度条往回退。
  // 没有真实的分子分母就不显示百分比，只显示已用时间。

  // 已选数量/大小统一由纯函数推导：摘要、清理按钮、确认弹窗和 AI 摘要共用同一口径。
  const selectionStats = useMemo(() => (
    scanResult
      ? getSelectionStats(scanResult.categories, selectedPaths, selectedCategoryNames, scanMode)
      : { count: selectedPaths.size, size: 0 }
  ), [scanMode, scanResult, selectedCategoryNames, selectedPaths]);
  const selectedSize = selectionStats.size;
  const selectedFileCount = selectionStats.count;

  /** 选中项里的回收站条目：确认框据此提示「不可恢复」与大批量耗时风险。 */
  const selectedRecycleStats = useMemo(() => {
    if (!scanResult) return { count: 0, size: 0 };
    const recycleCategory = scanResult.categories.find((category) => category.category === 'RecycleBin');
    if (!recycleCategory) return { count: 0, size: 0 };
    let count = 0;
    let size = 0;
    for (const file of recycleCategory.files) {
      if (selectedPaths.has(file.path)) {
        count += 1;
        size += file.size;
      }
    }
    return { count, size };
  }, [scanResult, selectedPaths]);

  const fullySelectedDeepCategoryNames = useMemo(() => (
    scanMode === 'deep' ? Array.from(selectedCategoryNames) : []
  ), [scanMode, selectedCategoryNames]);

  const excludedDeepPaths = useMemo(() => (
    scanResult
      ? getExcludedPaths(scanResult.categories, selectedPaths, selectedCategoryNames, scanMode)
      : []
  ), [scanMode, scanResult, selectedCategoryNames, selectedPaths]);

  useEffect(() => {
    localStorage.setItem(DEEP_SCAN_STORAGE_KEY, JSON.stringify(deepScanEnabled));
  }, [deepScanEnabled]);

  // 删除进度只传递批量统计，避免大批量文件逐条更新前端造成额外渲染压力。
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    listen<EnhancedDeleteProgress>('junk-clean:delete-progress', (event) => {
      if (!disposed) setDeleteProgress(event.payload);
    }).then((dispose) => {
      if (disposed) dispose();
      else unlisten = dispose;
    }).catch((error) => {
      if (!disposed) showToast({ type: 'warning', title: t('toast.listenDeleteProgressFailed'), description: String(error) });
    });

    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [showToast, t]);

  // 开始扫描
  const handleScan = useCallback(async () => {
    // 删除命令执行中禁止并发启动新扫描覆盖即将落地的数据。
    if (scanningRef.current) return;

    scanningRef.current = true;
    cancelRequestedRef.current = false;
    const currentScanMode = deepScanEnabled ? 'deep' : 'quick';
    setScanMode(currentScanMode);
    updateModuleState('junk', { status: 'scanning', error: null });
    setScanResult(null);
    setDeepScanResult(null);
    setDeleteResult(null);
    setDeleteProgress(null);
    setSelectedPaths(new Set());
    setSelectedCategoryNames(new Set());

    try {
      const result = currentScanMode === 'deep'
        ? await scanDeepJunkFiles(settings.junkDeepScanDepth)
        : await scanJunkFiles();
      setScanResult(result);
      if (currentScanMode === 'deep') setDeepScanResult(result as DeepJunkScanResult);

      // 更新进行中时更新缓存分类不参与默认勾选：它们 risk_level=2 会被默认预选，
      // 直接点清理可能删掉正在下载/安装的更新负载。状态查询失败不阻塞结果展示，
      // 后端删除入口还会再拦一道。
      let status: WindowsUpdateStatus | null = null;
      try {
        status = await getWindowsUpdateStatus();
      } catch (statusError) {
        console.warn('获取 Windows 更新状态失败:', statusError);
      }
      setUpdateStatus(status);
      const updateLocked = status?.active === true;

      // 默认选中风险等级 <= 2 的分类；深度扫描分页分类同时标记为整类选中，
      // 否则删除只会清理首屏已加载的 500 条。
      const defaultSelection = buildDefaultSelection(result.categories, {
        scanMode: currentScanMode,
        isBlocked: (category) => updateLocked && UPDATE_LOCKED_CATEGORIES.has(category.category),
      });
      setSelectedPaths(defaultSelection.selectedPaths);
      setSelectedCategoryNames(defaultSelection.selectedCategoryNames);

      updateModuleState('junk', {
        status: 'done',
        fileCount: result.total_file_count,
        totalSize: result.total_size,
      });

      // 自动展开模块
    } catch (err) {
      if (cancelRequestedRef.current) {
        updateModuleState('junk', { status: 'idle', error: null });
      } else {
        console.error('扫描失败:', err);
        updateModuleState('junk', { status: 'error', error: String(err) });
      }
    } finally {
      scanningRef.current = false;
    }
  }, [deepScanEnabled, updateModuleState, settings.junkDeepScanDepth]);

  const handleStopScan = useCallback(async () => {
    if (!scanningRef.current || scanMode !== 'deep') return;

    cancelRequestedRef.current = true;
    try {
      await cancelDeepJunkScan();
      showToast({ type: 'info', title: t('toast.scanStopped'), description: t('toast.scanStoppedDesc') });
    } catch (error) {
      cancelRequestedRef.current = false;
      showToast({ type: 'error', title: t('toast.stopScanFailed'), description: String(error) });
    }
  }, [scanMode, showToast, t]);

  // 顶部全局停止按钮复用深度扫描取消命令。
  useEffect(() => {
    if (stopScanTrigger > 0 && moduleState.status === 'scanning') {
      handleStopScan();
    }
  }, [handleStopScan, moduleState.status, stopScanTrigger]);

  // 监听一键扫描触发器
  useEffect(() => {
    if (oneClickScanTrigger > 0 && oneClickScanTrigger !== lastScanTriggerRef.current) {
      lastScanTriggerRef.current = oneClickScanTrigger;
      handleScan();
    }
  }, [oneClickScanTrigger, handleScan]);

  // 执行删除。
  // overridePaths / overrideCategoryNames 是给「AI 助手代删」用的：
  // 它刚把勾选写进 state，同一 tick 里读不到新值，所以显式把目标传进来。
  // 不传时行为与以前完全一致。
  const handleDelete = useCallback(async (overridePaths?: string[], overrideCategoryNames?: string[]) => {
    const targetPaths = overridePaths ?? Array.from(selectedPaths);
    const targetCategoryNames = overrideCategoryNames ?? Array.from(selectedCategoryNames);
    if (targetPaths.length === 0 && targetCategoryNames.length === 0) return;

    // 与 handleScan 共用同一个"忙"标记：删除期间点「重新扫描」或切「深度发现」都会
    // 清空 scanResult，把正在进行中的删除的界面上下文拆掉（handleScan 那里的注释也提到了这点）。
    // 原来的标记只在扫描时置位，删除时是空的，等于没拦住。
    scanningRef.current = true;

    // 先给出准备阶段反馈，后端展开深度分类时用户不会看到无响应的遮罩。
    setDeleteProgress({
      phase: 'preparing',
      processed_count: 0,
      total_count: selectedFileCount,
      success_count: 0,
      failed_count: 0,
      reboot_pending_count: 0,
      freed_physical_size: 0,
      elapsed_ms: 0,
    });
    setDeleteCancelRequested(false);
    setIsDeleting(true);
    try {
      const paths = targetPaths;
      const result = scanMode === 'deep'
        ? await deleteDeepJunkFiles(paths, {
          scanId: deepScanResult?.scan_id,
          // 正常路径用"整类被勾选的分类"；AI 代删时用显式传进来的目标分类
          categoryNames: overrideCategoryNames ?? fullySelectedDeepCategoryNames,
          excludedPaths: excludedDeepPaths,
        })
        : await enhancedDeleteFiles(paths);

      // 记录清理日志（所有操作都记录，包括成功和失败）
      if (result.file_results.length > 0) {
        const logEntries: CleanupLogEntryInput[] = result.file_results.map((f) => ({
          category: '垃圾清理',
          path: f.path,
          size: f.physical_size,
          success: f.success,
          error_message: f.failure_reason ? JSON.stringify(f.failure_reason) : undefined,
        }));
        // 异步记录日志，不阻塞 UI
        recordCleanupAction(logEntries).catch((err) => {
          console.warn('记录清理日志失败:', err);
          showToast({
            type: 'warning',
            title: t('toast.logFailed'),
            description: String(err),
          });
        });
      }

      // 清理完成：清空扫描与选择状态，只保留清理结果供界面展示。
      // 删除接口的 file_results 已包含真实成功/失败/待重启明细，无需重扫核验。
      setDeleteResult(result);
      setScanResult(null);
      setDeepScanResult(null);
      setSelectedPaths(new Set());
      setSelectedCategoryNames(new Set());
      setDeleteProgress(null);
      updateModuleState('junk', { status: 'done', fileCount: 0, totalSize: 0, error: null });
      triggerHealthRefresh();

      if (result.cancelled) {
        // 用户主动停止：已处理的条目仍然生效，提示成功/失败数量，剩余条目需重新扫描后继续。
        showToast({
          type: 'info',
          title: t('toast.cleanStopped'),
          description: t('toast.cleanStoppedDesc', {
            success: result.success_count.toLocaleString(),
            failed: result.failed_count.toLocaleString(),
          }),
        });
      } else if (result.success_count > 0) {
        // 后端 summary_message 固定为中文，因此使用结构化结果在前端生成当前语言的摘要。
        const releasedText = result.freed_physical_size > 0
          ? i18n.t('freedSize', { ns: 'common', size: formatSize(result.freed_physical_size) })
          : '';
        const skippedText = result.skipped_size > 0
          ? i18n.t('skippedSize', { ns: 'common', size: formatSize(result.skipped_size) })
          : '';
        const blockedText = result.failed_count > 0
          ? t('toast.blocked', { count: result.failed_count })
          : '';
        const rebootText = result.reboot_pending_count > 0
          ? t('toast.reboot', { count: result.reboot_pending_count })
          : '';
        showToast({
          // 已经有文件成功删除时使用成功色；失败/待重启数量通过文案和明细表达，避免用户误以为整体未执行。
          type: 'success',
          title: t('toast.cleanDone'),
          description: t('toast.cleanDoneDesc', {
            summary: `${releasedText}${skippedText}`,
            blocked: blockedText,
            reboot: rebootText,
          }),
        });

        // 深度扫描会话失效时后端降级为只清理当前页，需明确提示避免用户以为整类已清理。
        if (result.warning) {
          showToast({ type: 'warning', title: t('toast.cleanDone'), description: t('toast.degradedClean') });
        }
      } else if (result.failed_count > 0 || result.reboot_pending_count > 0) {
        const firstFailure = result.file_results.find((f) => !f.success && !f.marked_for_reboot);
        // 先取路径再看有没有：直接写 firstFailure.path 在联合类型下会被判为可能 undefined
        const blockedPath = firstFailure?.path;
        showToast({
          type: 'warning',
          title: t('toast.cleanBlocked'),
          description: blockedPath
            ? t('toast.cleanBlockedDesc', { path: blockedPath })
            : t('toast.cleanBlockedReboot'),
        });
      } else {
        showToast({
          type: 'info',
          title: t('toast.noFileCleaned'),
          description: t('toast.noFileCleanedDesc'),
        });
      }

      // 把结果返回出去：AI 代删时要用它生成"删了多少、失败几项"的结果卡片 ——
      // 这些数字必须来自后端返回，不能由模型转述。
      return result;
    } catch (err) {
      console.error('删除失败:', err);
      const errorText = String(err);
      if (errorText.includes('WINDOWS_UPDATE_IN_PROGRESS')) {
        // 后端兜底拦截：扫描之后更新才开始下载/安装。同步锁定状态并清掉更新缓存分类的勾选，
        // 避免用户再次点击清理重复被拦（更新结束后重新扫描即可恢复）。
        setUpdateStatus({ active: true, reason: null });
        const lockedCategories = (deepScanResult ?? scanResult)?.categories.filter(
          (category) => UPDATE_LOCKED_CATEGORIES.has(category.category),
        ) ?? [];
        if (lockedCategories.length > 0) {
          const lockedPaths = new Set(
            lockedCategories.flatMap((category) => category.files.map((file) => file.path)),
          );
          setSelectedPaths((previous) => new Set([...previous].filter((path) => !lockedPaths.has(path))));
          const lockedNames = new Set(lockedCategories.map((category) => category.display_name));
          setSelectedCategoryNames((previous) => new Set([...previous].filter((name) => !lockedNames.has(name))));
        }
        showToast({
          type: 'warning',
          title: t('updateLocked.toastTitle'),
          description: t('updateLocked.toastDesc'),
        });
      } else if (errorText.includes('DELETE_PATH_INVALID')) {
        // 含相对路径段的路径被后端拒绝，属于异常输入，提示重新扫描。
        showToast({
          type: 'error',
          title: t('toast.cleanFailed'),
          description: t('toast.invalidPath'),
        });
      } else {
        showToast({ type: 'error', title: t('toast.cleanFailed'), description: errorText });
      }
    } finally {
      setIsDeleting(false);
      setDeleteProgress(null);
      setDeleteCancelRequested(false);
      // 与上面的置位配对，退出时务必恢复，否则之后再也扫不了。
      scanningRef.current = false;
    }
  }, [deepScanResult, scanResult, excludedDeepPaths, fullySelectedDeepCategoryNames, scanMode, selectedFileCount, selectedPaths, selectedCategoryNames, showToast, t, triggerHealthRefresh, updateModuleState]);

  /** 回收站「永久清空」：只勾选回收站全部条目并打开确认框，不连带其它已选分类。 */
  const handleEmptyRecycle = useCallback((files: FileInfo[]) => {
    setSelectedPaths(new Set(files.map((file) => file.path)));
    setSelectedCategoryNames(new Set());
    setShowDeleteConfirm(true);
  }, []);

  /** 请求后端停止删除：后端在条目之间检查标记，已处理的条目仍然生效。 */
  const handleCancelDelete = useCallback(() => {
    if (deleteCancelRequested) return;
    setDeleteCancelRequested(true);
    cancelDelete().catch((error) => {
      console.error('停止清理失败:', error);
      setDeleteCancelRequested(false);
      showToast({ type: 'error', title: t('toast.stopFailed'), description: String(error) });
    });
  }, [deleteCancelRequested, showToast, t]);

  // 垃圾文件默认使用完整路径搜索，回收站条目则搜索原始路径，避免把内部 $R 文件名交给搜索引擎。
  const handleSearchFile = useCallback(async (file: FileInfo) => {
    const searchPath = file.category === 'RecycleBin'
      ? file.original_path || file.name
      : file.path;
    try {
      await openSearchUrl(t('searchQuery', { path: searchPath }));
    } catch (error) {
      console.error('搜索文件用途失败:', error);
      showToast({ type: 'error', title: t('toast.openSearchFailed'), description: String(error) });
    }
  }, [showToast, t]);

  // 切换文件选中状态
  const toggleFileSelection = useCallback((path: string) => {
    // 整类选择保持到删除结束，单项取消通过 excludedPaths 传给后端，避免漏删分页之外的文件。
    setSelectedPaths((prev) => {
      const newSet = new Set(prev);
      if (newSet.has(path)) {
        newSet.delete(path);
      } else {
        newSet.add(path);
      }
      return newSet;
    });
  }, []);

  // 切换分类选中状态
  const toggleCategorySelection = useCallback((categoryName: string, files: FileInfo[], selected: boolean) => {
    setSelectedCategoryNames((previous) => {
      const next = new Set(previous);
      if (selected) next.add(categoryName);
      else next.delete(categoryName);
      return next;
    });
    setSelectedPaths((prev) => {
      const newSet = new Set(prev);
      files.forEach((file) => {
        if (selected) {
          newSet.add(file.path);
        } else {
          newSet.delete(file.path);
        }
      });
      return newSet;
    });
  }, []);

  // 全选/取消全选
  const toggleAllSelection = useCallback((selected: boolean) => {
    if (!scanResult) return;
    if (!selected) {
      setSelectedCategoryNames(new Set());
      setSelectedPaths(new Set());
      return;
    }
    // 系统托管的分类（旧版 Windows 安装）不参与全选：应用内删不掉，
    // 删了还会丢掉回退旧版本的能力，只能走系统磁盘清理；
    // 更新进行中的更新缓存分类同样不参与全选（后端删除入口会再拦一道）。
    const selection = buildSelectAllSelection(scanResult.categories, (category) => (
      category.system_managed
      || Boolean(updateStatus?.active && UPDATE_LOCKED_CATEGORIES.has(category.category))
    ));
    setSelectedCategoryNames(selection.selectedCategoryNames);
    setSelectedPaths(selection.selectedPaths);
  }, [scanResult, updateStatus]);

  const handleDeepScanToggle = useCallback((enabled: boolean) => {
    if (scanningRef.current) return;
    setDeepScanEnabled(enabled);
    // 模式变化后旧结果不再代表当前扫描范围，必须清空以防误删上一种模式的结果。
    setScanResult(null);
    setDeepScanResult(null);
    setSelectedPaths(new Set());
    setSelectedCategoryNames(new Set());
    setDeleteResult(null);
    setScanMode(null);
    setUpdateStatus(null);
    updateModuleState('junk', { status: 'idle', error: null, fileCount: 0, totalSize: 0 });
  }, [updateModuleState]);

  const handleLoadMoreDeepCategory = useCallback(async (categoryName: string) => {
    if (scanMode !== 'deep' || !deepScanResult || loadingDeepCategory) return;
    const category = scanResult?.categories.find((item) => item.display_name === categoryName);
    if (!category || !category.has_more) return;

    setLoadingDeepCategory(categoryName);
    try {
      const page = await getDeepJunkCategoryPage(
        deepScanResult.scan_id,
        categoryName,
        category.files.length,
      );
      setScanResult((previous) => previous ? mergeDeepCategoryPage(previous, page) : previous);
      setDeepScanResult((previous) => previous ? mergeDeepCategoryPage(previous, page) as DeepJunkScanResult : previous);
      if (selectedCategoryNames.has(categoryName)) {
        // 整类已选中时，后续加载的分页也必须自动加入选择，避免用户滚动加载后意外漏删。
        setSelectedPaths((previous) => {
          const next = new Set(previous);
          page.files.forEach((file) => next.add(file.path));
          return next;
        });
      }
    } catch (error) {
      showToast({ type: 'warning', title: t('toast.loadDeepPageFailed'), description: String(error) });
    } finally {
      setLoadingDeepCategory(null);
    }
  }, [deepScanResult, loadingDeepCategory, scanMode, scanResult, selectedCategoryNames, showToast]);
  // 由当前模块控制可见性，避免跨模块共用显示条件。
  const shouldShowOperationToolbar = isPageActive;
  // 底部操作条只在"有可删结果"时出现；删除中、以及清理完只剩结果卡时都没有它。
  // 正文底部那 80px 留白必须跟着同一个判断走，否则条子不在了还白留一块。
  const showOperations = !isDeleting
    && shouldShowOperationToolbar
    && !!scanResult
    && scanResult.total_file_count > 0;
  const deleteTotalCount = deleteProgress?.total_count || selectedFileCount;
  const deleteProcessedCount = Math.min(deleteProgress?.processed_count ?? 0, deleteTotalCount);
  const deleteProgressPercent = deleteTotalCount > 0
    ? Math.min(100, Math.round((deleteProcessedCount / deleteTotalCount) * 100))
    : 0;

  // 耗时明细：原来这一整块「每盘阶段耗时」直接印在页面上，发版后收进浮层，页面只留一个小秒表图标。
  // 数据本身留着 —— 它是排查卡顿和继续优化的第一手依据，只是不该占用户的地方。
  const timingGroups: TimingGroup[] = [];
  if (deepScanResult) {
    for (const drive of deepScanResult.drives) {
      const rows = (drive.stage_durations ?? []).map((item) => ({
        label: getScanStageLabel(item.stage, true),
        value: `${(item.duration_ms / 1000).toFixed(1)}s`,
      }));
      // MFT 分段/读盘/解析不放进 rows：读盘和解析是同时跑的，摆成并列阶段会让人以为要相加
      const notes: string[] = [];
      if (drive.mft_fragments) {
        notes.push(
          t('drives.mftStats', {
            count: drive.mft_fragments,
            io: ((drive.mft_io_ms ?? 0) / 1000).toFixed(1),
            parse: ((drive.mft_parse_ms ?? 0) / 1000).toFixed(1),
          }),
        );
      }
      if (drive.total_duration_ms) {
        notes.push(`${(drive.total_duration_ms / 1000).toFixed(1)}s`);
      }
      timingGroups.push({
        title: `${drive.drive_letter} · ${formatSize(drive.matched_size)}`,
        rows,
        note: notes.join(' · '),
      });
    }

    const outerStages = deepScanResult.outer_stages ?? [];
    if (outerStages.length > 0) {
      timingGroups.push({
        title: t('drives.outerStages'),
        rows: outerStages.map((item) => ({
          label: getScanStageLabel(item.stage, true),
          value: `${(item.duration_ms / 1000).toFixed(1)}s`,
        })),
        note: (deepScanResult.emit_wait_ms ?? 0) > 0
          ? t('drives.emitWait', { time: ((deepScanResult.emit_wait_ms ?? 0) / 1000).toFixed(1) })
          : undefined,
      });
    }
  }
  // 扫描失败/降级的盘必须留在页面上，不能被收进浮层
  const driveWarnings = (deepScanResult?.drives ?? []).filter((drive) => Boolean(drive.warning));

  if (!isPageActive && !isDeleting && !showDeleteConfirm) {
    return null;
  }

  return (
    <>
      {/* 删除确认弹窗 */}
      <ConfirmDialog
        isOpen={showDeleteConfirm}
        title={t('confirmTitle')}
        description={t('confirmDesc', { count: selectedFileCount.toLocaleString(), size: formatSize(selectedSize) })}
        warning={
          selectedRecycleStats.count > 0
            ? `${selectedRecycleStats.count >= RECYCLE_BULK_WARNING_THRESHOLD
                ? t('confirmRecycleBulkWarning', {
                    count: selectedRecycleStats.count.toLocaleString(),
                    size: formatSize(selectedRecycleStats.size),
                  })
                : t('confirmRecycleWarning')} ${i18n.t('disclaimer', { ns: 'common' })}`
            : i18n.t('disclaimer', { ns: 'common' })
        }
        confirmText={t('confirmTitle')}
        cancelText={i18n.t('cancel', { ns: 'common' })}
        onConfirm={() => {
          setShowDeleteConfirm(false);
          handleDelete();
        }}
        onCancel={() => setShowDeleteConfirm(false)}
        isDanger
      />

      <ModuleCard
        id="junk"
        title={t('title')}
        description={t('desc')}
        icon={<Trash2 className="w-6 h-6 text-[var(--brand-green)]" />}
        status={moduleState.status}
        // 删除期间不显示上一次扫描的计数 —— 那批文件正在被清掉，继续摆在标题右侧会让人误以为还有东西可删。
        // fileCount 归零会让 ModuleCard 走"已完成但无结果"分支，所以同时关掉那个徽标。
        fileCount={isDeleting ? 0 : moduleState.fileCount}
        totalSize={moduleState.totalSize}
        hideDoneBadge={isDeleting}
        onScan={handleScan}
        error={moduleState.error}
        headerExtra={
          <div className="flex max-w-full flex-wrap items-center gap-2">
            <label
              className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--bg-hover)] text-xs text-[var(--fg-muted)] cursor-pointer select-none"
              title={t('deepDiscoveryTitle')}
            >
              <span>{t('deepDiscovery')}</span>
              {/* 改用共享的 ui/Switch。原先这里自绘了一套"轨道 + 滑块"，
                  底色用的是 --border-color，在亮色玻璃下几乎看不见滑块。 */}
              <Switch
                checked={deepScanEnabled}
                disabled={moduleState.status === 'scanning'}
                onChange={handleDeepScanToggle}
                aria-label={t('deepDiscovery')}
              />
            </label>
            {moduleState.status === 'scanning' && deepScanEnabled && (
              <StopScanButton onClick={handleStopScan} />
            )}
          </div>
        }
        allowStickyContent
      >
        {/* 展开内容 */}
        {/* pb-20：底部操作条是 fixed 悬浮层，末端留白免得最后一条分类被它压住。
            条子不显示时（删除中 / 清理完）不留这块空档。 */}
        <div className={`p-4 space-y-3 ${showOperations ? 'pb-20' : ''}`}>
          {/* 深度发现靠直读各盘 $MFT，打开原始卷需要管理员权限；非管理员会退回逐目录遍历，
              耗时差一个量级。只在用户开了深度发现时提示 —— 用快速扫描的人不需要这条噪音。 */}
          {!isDeleting && deepScanEnabled && (
            <AdminRequiredHint variant="performance" description={t('deepAdminHint')} />
          )}

          {/* 删除期间只显示进度面板，下面的统计卡与分类列表都是"删除前"的数据，
              继续摆着会让人以为没删干净。删除本身在后端线程执行，界面不必阻塞。 */}
          {isDeleting && (
            <ModuleDeleteProgress
              phaseLabel={getDeletePhaseLabel(deleteProgress?.phase ?? 'preparing')}
              progressLabel={t('deleteProgress.processed', { current: deleteProcessedCount.toLocaleString(), total: deleteTotalCount.toLocaleString() })}
              percent={deleteProgressPercent}
              details={[
                // 统计卡改为 label + value 两段：排版交给 ModuleDeleteProgress，
                // 这里只提供已本地化的分类名和数值。
                {
                  label: t('deleteProgress.freedLabel'),
                  value: formatSize(deleteProgress?.freed_physical_size ?? 0),
                },
                {
                  label: t('deleteProgress.failedLabel'),
                  value: (deleteProgress?.failed_count ?? 0).toLocaleString(),
                },
                { label: t('deleteProgress.speedLabel'), value: formatDeleteSpeed(deleteProgress) },
                {
                  label: t('deleteProgress.remainingLabel'),
                  value: getDeleteRemainingTime(deleteProgress),
                },
              ]}
              hint={t('deleteProgress.doNotClose')}
              onCancel={handleCancelDelete}
              cancelLabel={t('deleteProgress.stop')}
              cancellingLabel={t('deleteProgress.stopping')}
              cancelling={deleteCancelRequested}
            />
          )}

          {showOperations && (
            // 公共操作条统一处理底部定位，按钮内容仍由垃圾清理模块维护。
            <ModuleOperationToolbar moduleId="junk">
              <button
                onClick={() => toggleAllSelection(true)}
                title={scanMode === 'deep' ? t('selectAllDeepTitle') : undefined}
                className="module-operation-toolbar__button module-operation-toolbar__button--muted"
              >
                {scanMode === 'deep' ? i18n.t('selectAllLoaded', { ns: 'common' }) : i18n.t('selectAll', { ns: 'common' })}
              </button>
              <button
                onClick={() => toggleAllSelection(false)}
                className="module-operation-toolbar__button module-operation-toolbar__button--muted"
              >
                {i18n.t('deselect', { ns: 'common' })}
              </button>
              <button
                onClick={() => setShowDeleteConfirm(true)}
                disabled={selectedPaths.size === 0 && selectedCategoryNames.size === 0}
                className="module-operation-toolbar__button module-operation-toolbar__button--danger"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {t('cleanBtn', { count: selectedFileCount })}
              </button>
            </ModuleOperationToolbar>
          )}

          {/* 扫描结果摘要：有扫描数据时展示统计卡；清理完成后 scanResult 被清空，
              此时仅有 deleteResult 时仍展示清理结果卡 */}
          {!isDeleting && (scanResult || deleteResult) && (
            <ScanSummary
              scanResult={scanResult}
              deleteResult={deleteResult}
              selectedCount={selectedFileCount}
              selectedSize={selectedSize}
              timingDetail={timingGroups.length > 0 ? <ScanTimingPopover groups={timingGroups} /> : undefined}
              action={
                // 清理完成态的主操作：头部的小按钮不显眼，面板里给一个真正的 CTA
                // 形成闭环。样式沿用 ModuleCard 完成态按钮（淡绿底、悬停变实心绿），
                // 不另发明一套；扫描进行中禁用，与头部按钮语义一致。
                deleteResult ? (
                  <button
                    onClick={handleScan}
                    disabled={moduleState.status === 'scanning'}
                    className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-[0.93rem] font-semibold transition-all duration-200 border shadow-sm active:scale-[0.98] border-[var(--brand-green-20)] bg-[var(--brand-green-10)] text-[var(--brand-green)] hover:enabled:bg-[var(--brand-green)] hover:enabled:text-white hover:enabled:border-[var(--brand-green)] hover:enabled:shadow-[0_6px_18px_rgba(7,193,96,0.18)] disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none"
                  >
                    <RefreshCw className="w-4 h-4" />
                    {i18n.t('rescan', { ns: 'common' })}
                  </button>
                ) : undefined
              }
            />
          )}

          {/* 扫描中状态：统一走公共组件。
              阶段名（枚举 NTFS 文件记录）、已处理记录数、候选文件数都是实现细节，
              用户看结果时不需要；要排查耗时点 ScanTimingPopover。这里只留"在查什么"。 */}
          {moduleState.status === 'scanning' && (
            <div className="p-4">
              <ModuleScanProgress
                title={scanMode === 'deep' ? t('scanning.deepTitle') : t('scanning.quickTitle')}
                description={scanMode === 'deep' ? t('scanning.deepDesc') : t('scanning.quickDesc')}
                footer={
                  scanMode === 'deep' ? (
                    <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                      {t('scanning.safetyNote')}
                    </p>
                  ) : undefined
                }
              />
            </div>
          )}

          {/* 扫描失败或降级的盘：这类提示必须留在页面上，不随耗时明细一起收进浮层 */}
          {!isDeleting && driveWarnings.length > 0 && (
            <div className="space-y-1 text-[0.72rem] text-[var(--color-warning,inherit)]">
              {driveWarnings.map((drive) => (
                <div key={drive.drive_letter}>
                  {drive.drive_letter} · {drive.warning}
                </div>
              ))}
            </div>
          )}

          {/* 分类列表 */}
          {!isDeleting && scanResult ? (
            <div className="space-y-2">
              {scanResult.categories
                .filter((c) => c.files.length > 0)
                .sort((a, b) => b.total_size - a.total_size)
                .map((category) => (
                  <CategoryCard
                    key={category.display_name}
                    category={category}
                    selectedPaths={selectedPaths}
                    selectionState={getCategorySelectionState(
                      category,
                      selectedPaths,
                      selectedCategoryNames,
                      scanMode,
                    )}
                    onToggleFile={toggleFileSelection}
                    onToggleCategory={toggleCategorySelection}
                    onSearchFile={handleSearchFile}
                    onEmptyRecycle={
                      category.category === 'RecycleBin' ? handleEmptyRecycle : undefined
                    }
                    hasMore={scanMode === 'deep' && isPagedCategory(category)}
                    onLoadMore={() => handleLoadMoreDeepCategory(category.display_name)}
                    isLoadingMore={loadingDeepCategory === category.display_name}
                    // 更新进行中时禁用更新缓存分类的勾选，并说明原因（按原因码映射文案）
                    lockedHint={
                      updateStatus?.active && UPDATE_LOCKED_CATEGORIES.has(category.category)
                        ? t(`updateLocked.${
                          updateStatus.reason && UPDATE_LOCK_REASONS.has(updateStatus.reason)
                            ? updateStatus.reason
                            : 'default'
                        }`)
                        : undefined
                    }
                  />
                ))}

              {scanResult.categories.every((c) => c.files.length === 0) && (
                <EmptyState
                  icon={Trash2}
                  title={t('emptyTitle')}
                  description={t('emptyDesc')}
                  tone="success"
                  compact
                />
              )}
            </div>
          ) : moduleState.status === 'idle' ? (
            <EmptyState
              icon={Trash2}
              title={t('idleTitle')}
              description={t('idleDesc')}
            />
          ) : null}
        </div>
      </ModuleCard>
    </>
  );
}

export default JunkCleanModule;
