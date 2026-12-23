import { useAiModuleBridge } from '../ai/useAiModuleBridge';
// ============================================================================
// 社交软件清理模块组件 - 带风险分级
// 支持智能路径溯源和文件类型深度分类
// ============================================================================

import { useState, useCallback, useRef, useMemo, memo, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { createPortal } from 'react-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  MessageCircle,
  Trash2, 
  Loader2, 
  Image, 
  FileText, 
  Share2,
  ChevronRight,
  CheckCircle2,
  FolderOpen,
  X,
  File,
  FileX,
  ExternalLink,
  Database,
  AlertTriangle,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Clock
} from 'lucide-react';
import { ModuleCard } from '../ModuleCard';
import { Checkbox } from '../ui/Checkbox';
import { Select } from '../ui/Select';
import { ModuleDeleteProgress } from '../ModuleDeleteProgress';
import { ModuleOperationToolbar } from '../ModuleOperationToolbar';
import { ModuleScanProgress } from '../ModuleScanProgress';
import { EmptyState } from '../EmptyState';
import { ScanTimingPopover, type TimingGroup } from '../ScanTimingPopover';
import { useToast } from '../Toast';
import { useModuleDashboard } from '../../contexts/DashboardContext';
import {
  scanSocialCache,
  deleteFiles,
  openInFolder,
  openFile,
  recordCleanupAction,
  type SocialScanResult,
  type SocialFileEntry,
  type SocialCategoryStats,
  type RiskLevel,
  type CleanupLogEntryInput,
} from '../../api/commands';
import { formatDate, formatSize } from '../../utils/format';
import i18n from '../../i18n';
import { getSourceKey, getSourceLabel } from '../../utils/socialSource';
import { applyDeletedPaths, filterAndSortSocialFiles, isSelectedByDefault, resolveDeletedPaths } from '../../utils/socialScanResult';
import type { SocialFileSizeFilter, SocialFileSortOrder, SocialFileTimeFilter, SocialFileTypeFilter } from '../../utils/socialScanResult';
import type { ModuleRenderProps } from './moduleProps';

// ============================================================================
// 分类配置
// ============================================================================

const categoryIcons: Record<string, typeof Image> = {
  chatdatabase: Database,
  imagevideo: Image,
  filetransfer: FileText,
  tempcache: Clock,
  momentscache: Share2,
};

const categoryColors: Record<string, { bg: string; text: string }> = {
  chatdatabase: { bg: 'bg-red-500/10', text: 'text-red-600' },
  imagevideo: { bg: 'bg-emerald-500/10', text: 'text-emerald-600' },
  filetransfer: { bg: 'bg-amber-500/10', text: 'text-amber-600' },
  tempcache: { bg: 'bg-teal-500/10', text: 'text-teal-600' },
  momentscache: { bg: 'bg-cyan-500/10', text: 'text-cyan-600' },
};

/** 大小筛选档位（Issue #116）：从「全部」到 1 MB，覆盖「找出大文件」的常见粒度 */
const SIZE_FILTER_OPTIONS: Array<{ value: SocialFileSizeFilter; labelKey: string }> = [
  { value: 'all', labelKey: 'sizeFilterAll' },
  { value: 'gte_100mb', labelKey: 'sizeFilterGte100mb' },
  { value: 'gte_10mb', labelKey: 'sizeFilterGte10mb' },
  { value: 'gte_1mb', labelKey: 'sizeFilterGte1mb' },
];

/** 时间筛选档位（Issue #116）：「最近 N 天」找新文件，「更早」找堆积已久的旧文件 */
const TIME_FILTER_OPTIONS: Array<{ value: SocialFileTimeFilter; labelKey: string }> = [
  { value: 'all', labelKey: 'timeFilterAll' },
  { value: 'in_7d', labelKey: 'timeFilterIn7d' },
  { value: 'in_30d', labelKey: 'timeFilterIn30d' },
  { value: 'in_90d', labelKey: 'timeFilterIn90d' },
  { value: 'before_90d', labelKey: 'timeFilterBefore90d' },
];

/** 文件类型档位（Issue #129）：图片视频混合分类里只挑视频或只挑图片，gif 单列避免误删动图 */
const TYPE_FILTER_OPTIONS: Array<{ value: SocialFileTypeFilter; labelKey: string }> = [
  { value: 'all', labelKey: 'typeFilterAll' },
  { value: 'image', labelKey: 'typeFilterImage' },
  { value: 'video', labelKey: 'typeFilterVideo' },
  { value: 'gif', labelKey: 'typeFilterGif' },
  { value: 'other', labelKey: 'typeFilterOther' },
];

// 风险等级配置
const riskLevelConfig: Record<RiskLevel, { 
  icon: typeof Shield; 
  color: string; 
  bgColor: string;
  borderColor: string;
}> = {
  critical: { 
    icon: ShieldAlert, 
    color: 'text-red-600', 
    bgColor: 'bg-red-500/10',
    borderColor: 'border-red-500/30'
  },
  medium: { 
    icon: AlertTriangle, 
    color: 'text-amber-600', 
    bgColor: 'bg-amber-500/10',
    borderColor: 'border-amber-500/30'
  },
  low: { 
    icon: Shield, 
    color: 'text-emerald-600', 
    bgColor: 'bg-emerald-500/10',
    borderColor: 'border-emerald-500/30'
  },
  none: { 
    icon: ShieldCheck, 
    color: 'text-teal-600', 
    bgColor: 'bg-teal-500/10',
    borderColor: 'border-teal-500/30'
  },
};

// ============================================================================
// 耗时明细展示
// ============================================================================

/** 浮层里一行一个数字，用 ms / s 短格式比「1.4 秒」省地方 */
function formatElapsed(milliseconds: number): string {
  if (milliseconds <= 0) return '<1ms';
  if (milliseconds < 1000) return `${milliseconds}ms`;
  return `${(milliseconds / 1000).toFixed(1)}s`;
}

/**
 * 阶段名走 common 命名空间的 scanStages，和另外几个扫描模块共用一套文案。
 *
 * 这里用全局 i18n 而不是 useTranslation 的 t：文案在 useMemo 里生成，
 * 把 t 放进依赖数组会让这段映射在每次渲染重跑（t 的引用会变，详见
 * docs/dev/03-社交软件专清.md §4.6）。
 */
function getScanStageLabel(stage: string): string {
  return i18n.t(`scanStages.${stage}`, { ns: 'common', defaultValue: stage });
}

/** 路径太长，浮层只显示最后一级目录；同名路径靠「目录数 / 文件数」区分 */
function getLastPathSegment(path: string): string {
  const segments = path.split(/[\\/]/).filter(Boolean);
  return segments[segments.length - 1] ?? path;
}

/** 按模型给回的标识找分类：它既可能照抄分类名，也可能用分类 id，两种都认。 */
function findCategoryByIdentifier(
  categories: SocialCategoryStats[],
  identifier: string,
): SocialCategoryStats | undefined {
  const wanted = identifier.trim();
  if (!wanted) return undefined;
  return (
    categories.find((entry) => entry.name.trim() === wanted)
    ?? categories.find((entry) => entry.id.trim() === wanted)
  );
}

/**
 * 单个文件的详情；路径对不上任何文件时返回 null（公共层会统一说明"没有读到内容"）。
 *
 * 风险标签的文案由调用方给：这里不碰 i18n，保持纯函数。
 */
function describeFileDetail(
  categories: SocialCategoryStats[],
  path: string,
  riskLabel: (level: RiskLevel) => string,
): string | null {
  for (const category of categories) {
    // startsWith 兜一下：模型偶尔会把行尾的风险说明一起抄回来
    const file = category.files.find((entry) => entry.path === path || path.startsWith(entry.path));
    if (!file) continue;
    return [
      `路径：${file.path}`,
      `大小：${formatSize(file.size)}`,
      `所属分类：${category.name}（${category.description}）`,
      `风险等级：${riskLabel(file.risk_level)}`,
      // 默认勾不勾选必须说清，否则模型会顺着「可清理」说成"扫描后已经帮你选上了"
      !file.deletable
        ? '聊天记录数据库，不能在这里删除。'
        : isSelectedByDefault(file)
          ? '可以清理，扫描后默认已勾选。'
          : '可以清理，但可能是唯一副本 —— 扫描后默认不勾选，需要用户自己勾。',
    ].join('\n');
  }
  return null;
}

// ============================================================================
// 组件实现
// ============================================================================

export function SocialCleanModule({ isPageActive = true }: ModuleRenderProps) {
  const { t: navT } = useTranslation('nav');
  const { t } = useTranslation('common');
  const { t: moduleT } = useTranslation('modules');
  const { moduleState, updateModuleState, triggerHealthRefresh, oneClickScanTrigger } = useModuleDashboard('social');
  const { showToast } = useToast();

  // 用于跟踪是否已处理过当前的一键扫描触发
  const lastScanTriggerRef = useRef(0);

  // 本地状态
  const [scanResult, setScanResult] = useState<SocialScanResult | null>(null);

  /**
   * 耗时明细：默认不显示，点秒表才展开。
   *
   * 只在扫描结果变化时重建 —— 勾选、筛选、列表滚动都不重算。
   * 数据本身由后端在阶段边界收集（一次扫描多花 8 µs，实测上界），
   * 见 docs/dev/扫描性能优化.md §6.7。
   */
  const timingGroups = useMemo<TimingGroup[]>(() => {
    if (!scanResult) return [];

    const totalPhase = scanResult.phase_durations.find((phase) => phase.stage === 'total');
    const phaseRows = scanResult.phase_durations
      .filter((phase) => phase.stage !== 'total')
      .map((phase) => ({
        label: getScanStageLabel(phase.stage),
        value: formatElapsed(phase.duration_ms),
      }));

    const slowRows = scanResult.slow_paths.map((slow) => ({
      label: `${slow.app_name} · ${getLastPathSegment(slow.path)}`,
      value: i18n.t('social.slowPathValue', {
        ns: 'modules',
        time: formatElapsed(slow.duration_ms),
        directories: slow.directory_count.toLocaleString(),
        files: slow.file_count.toLocaleString(),
      }),
    }));

    const groups: TimingGroup[] = [
      {
        title: '',
        rows: phaseRows,
        note: totalPhase
          ? i18n.t('social.timingTotal', { ns: 'modules', time: formatElapsed(totalPhase.duration_ms) })
          : undefined,
      },
    ];

    if (slowRows.length > 0) {
      groups.push({
        title: i18n.t('social.slowPaths', { ns: 'modules' }),
        rows: slowRows,
        note: i18n.t('social.slowPathsHint', { ns: 'modules' }),
      });
    }

    return groups;
  }, [scanResult]);
  // 接入 AI 助手（只读）：只给摘要，不提供操作动作。
  useAiModuleBridge('social-clean', {
    // 只读读取。不给 targetId = 分类列表（界面上那一列）；
    // 给了 = 那个分类下的文件 —— 模型问「传输文件里有哪些文件」时要能往下看一层。
    // ⚠️ 不能无视 targetId 一律回分类列表：那和摘要是同一份数据，模型拿不到新东西，
    //    只会反复要同一份、直到轮次用尽也答不出来（大目录分析那边踩过同样的坑）。
    readItems: (targetId, offset, limit) => {
      const categories = scanResult?.categories ?? [];
      if (categories.length === 0) return null;
      const category = findCategoryByIdentifier(categories, targetId);
      if (!category) {
        return {
          total: categories.length,
          lines: categories.slice(offset, offset + limit).map(
            (item) => `${item.name}  ${formatSize(item.total_size)}  （${item.file_count} 个文件，其中可清理 ${item.deletable_count} 个）`,
          ),
        };
      }
      return {
        total: category.files.length,
        lines: category.files.slice(offset, offset + limit).map(
          (file) => `${file.path}  ${formatSize(file.size)}  ${getSocialRiskLabel(moduleT, file.risk_level)}`,
        ),
      };
    },
    // 只读：单条详情。itemId 先按分类找（分类名或分类 id）—— 该模块每行开头就是它；
    // 对不上再按文件路径找（read_items 带了 targetId 之后，行首就是文件路径）。
    readItemDetail: (itemId) => {
      const wanted = itemId.trim();
      if (!wanted) return null;
      const list = scanResult?.categories ?? [];
      const item = findCategoryByIdentifier(list, wanted);
      if (!item) return describeFileDetail(list, wanted, (level) => getSocialRiskLabel(moduleT, level));
      // 「能删不能删」是这里最容易说错的地方：可清理数与总数是两件事，
      // 所以两个数都给出来，别让模型只看到总量就说"都能删"。
      const keepCount = Math.max(0, item.file_count - item.deletable_count);
      return [
        `分类：${item.name}`,
        `说明：${item.description || '（未提供说明）'}`,
        `占用：${formatSize(item.total_size)}（共 ${item.file_count} 个文件）`,
        `其中可清理：${item.deletable_count} 个`,
        `不建议清理：${keepCount} 个（通常是聊天记录、账号数据等，删了会丢内容）`,
        '结论：只有"可清理"那部分是缓存；用户确认后由模块原有的清理流程处理。',
      ].join('\n');
    },
    summary: () => {
      if (!scanResult) return null;
      const apps = scanResult.detected_apps.slice(0, 8).join('、');
      return [
        `扫描到 ${scanResult.total_files} 个文件，合计 ${formatSize(scanResult.total_size)}；`,
        `其中可清理 ${scanResult.deletable_files} 个（${formatSize(scanResult.deletable_size)}）。`,
        apps ? `涉及的聊天软件：${apps}${scanResult.detected_apps.length > 8 ? ' 等' : ''}。` : '未检测到已安装的聊天软件。',
      ].join('');
    },
  });

  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [expandedCategory, setExpandedCategory] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  /**
   * 详情弹窗只记录「在看哪个分类」，文件列表实时从 scanResult 取。
   * 不再持有文件快照，这样删除后本地更新 scanResult 时弹窗自动跟着更新，
   * 也不会出现「弹窗里还是旧快照」的问题。
   */
  const [fileModalData, setFileModalData] = useState<{ categoryId: string; name: string } | null>(null);
  /** 待删除范围：由触发动作决定（工具栏＝全局选中；详情弹窗＝当前筛选内选中）。
   *  确认弹窗的统计与文案都基于这个范围，保证「确认里写的」和「实际删的」始终一致。 */
  const [pendingDeletePaths, setPendingDeletePaths] = useState<string[]>([]);
  /** 本次删除的文件数快照：进度遮罩用它，避免删除完成后统计被清空导致数字闪回 0 */
  const [deletingCount, setDeletingCount] = useState(0);

  // 开始扫描
  const handleScan = useCallback(async () => {
    updateModuleState('social', { status: 'scanning', error: null });
    setScanResult(null);
    setSelectedPaths(new Set());
    setExpandedCategory(null);

    try {
      const result = await scanSocialCache();
      setScanResult(result);
      
      // 默认只勾选「建议清理 / 安全清理」两档。聊天记录不可勾；
      // 「谨慎清理」的传输文件可能是唯一副本，要用户自己勾（Issue #108）。
      const defaultSelectedPaths = result.categories
        .flatMap(c => c.files)
        .filter(isSelectedByDefault)
        .map(f => f.path);
      setSelectedPaths(new Set(defaultSelectedPaths));

      updateModuleState('social', {
        status: 'done',
        fileCount: result.total_files,
        totalSize: result.total_size,
      });
    } catch (err) {
      console.error('扫描社交软件缓存失败:', err);
      updateModuleState('social', { status: 'error', error: String(err) });
    }
  }, [updateModuleState]);

  // 监听一键扫描触发器
  useEffect(() => {
    if (oneClickScanTrigger > 0 && oneClickScanTrigger !== lastScanTriggerRef.current) {
      lastScanTriggerRef.current = oneClickScanTrigger;
      handleScan();
    }
  }, [oneClickScanTrigger, handleScan]);

  // 切换单个文件选中（只允许可删除的文件）
  const toggleFile = useCallback((file: SocialFileEntry) => {
    if (!file.deletable) return; // Critical 级别不允许选中
    
    setSelectedPaths(prev => {
      const next = new Set(prev);
      if (next.has(file.path)) {
        next.delete(file.path);
      } else {
        next.add(file.path);
      }
      return next;
    });
  }, []);

  // 批量设置选中状态：筛选内全选一次性提交，避免逐条 toggle 产生成百上千次状态更新
  const setSelectionForPaths = useCallback((paths: string[], select: boolean) => {
    setSelectedPaths(previous => {
      const next = new Set(previous);
      for (const path of paths) {
        if (select) {
          next.add(path);
        } else {
          next.delete(path);
        }
      }
      return next;
    });
  }, []);

  // 切换分类选中（只选中可删除的文件）
  const toggleCategory = useCallback((category: SocialCategoryStats) => {
    const deletableFiles = category.files.filter(f => f.deletable);
    const categoryPaths = deletableFiles.map(f => f.path);
    const allSelected = categoryPaths.every(p => selectedPaths.has(p));
    
    setSelectedPaths(prev => {
      const next = new Set(prev);
      if (allSelected) {
        categoryPaths.forEach(p => next.delete(p));
      } else {
        categoryPaths.forEach(p => next.add(p));
      }
      return next;
    });
  }, [selectedPaths]);

  // 全选/取消全选（只选中可删除的文件）
  const toggleSelectAll = useCallback(() => {
    if (!scanResult) return;
    const deletablePaths = scanResult.categories
      .flatMap(c => c.files)
      .filter(f => f.deletable)
      .map(f => f.path);
    
    const allSelected = deletablePaths.every(p => selectedPaths.has(p));
    if (allSelected) {
      setSelectedPaths(new Set());
    } else {
      setSelectedPaths(new Set(deletablePaths));
    }
  }, [scanResult, selectedPaths]);

  // 扫描结果按路径建索引：删除日志与确认统计都要按路径反查文件，
  // 用 Array.find 逐条线性查找在十万级文件下会退化成 O(n²)。
  const allFilesByPath = useMemo(() => {
    const index = new Map<string, SocialFileEntry>();
    for (const category of scanResult?.categories ?? []) {
      for (const file of category.files) {
        index.set(file.path, file);
      }
    }
    return index;
  }, [scanResult]);

  // 发起删除：范围由调用方给定，避免出现「点了当前筛选、却删了别处」的偏差
  const requestDelete = useCallback((paths: string[]) => {
    if (paths.length === 0) return;
    setPendingDeletePaths(paths);
    setShowDeleteConfirm(true);
  }, []);

  // 执行删除：只删 pendingDeletePaths 记录的范围
  const handleDelete = useCallback(async () => {
    const paths = pendingDeletePaths;
    if (paths.length === 0) return;

    setIsDeleting(true);
    // 快照本次删除数量：进度遮罩用它，避免本地更新后统计变 0 导致数字闪回
    setDeletingCount(paths.length);
    try {
      const result = await deleteFiles(paths);

      // 记录清理日志
      const failedPathIndex = new Map((result.failed_files ?? []).map((item) => [item.path, item]));
      const logEntries: CleanupLogEntryInput[] = paths.map((path) => {
        const file = allFilesByPath.get(path);
        return {
          category: '社交软件清理',
          path,
          size: file?.size || 0,
          success: !failedPathIndex.has(path),
          error_message: failedPathIndex.get(path)?.reason,
        };
      });
      recordCleanupAction(logEntries).catch((err) => {
        console.warn('记录清理日志失败:', err);
      });
      
      if (result.failed_count === 0) {
        showToast({
          type: 'success',
          title: moduleT('social.deleteSuccess', { count: result.success_count }),
          description: moduleT('social.deleteSuccessDesc', { size: formatSize(result.freed_size) }),
        });
      } else if (result.success_count === 0) {
        showToast({
          type: 'error',
          title: moduleT('social.deleteFailed'),
          description: moduleT('social.deleteFailedDesc', { count: result.failed_count }),
        });
      } else {
        showToast({
          type: 'warning',
          title: moduleT('social.deletePartial'),
          description: moduleT('social.deletePartialDesc', { success: result.success_count, failed: result.failed_count }),
        });
      }

      // 删除成功后本地更新结果集，不再重跑一次全量扫描：
      // 重扫既昂贵（要重新遍历所有软件的数据目录），又会把用户的勾选整块重置成「默认勾选」。
      // resolveDeletedPaths 返回 null 表示有文件无法确认是否真的被删掉（例如被标记为重启后删除），
      // 这时退回重新扫描 —— 宁可慢一点，也不能把还在磁盘上的文件显示成已删除。
      const removedPaths = resolveDeletedPaths(paths, result);
      if (result.success_count > 0) {
        if (removedPaths && removedPaths.size > 0 && scanResult) {
          const nextResult = applyDeletedPaths(scanResult, removedPaths);
          setScanResult(nextResult);
          updateModuleState('social', {
            status: 'done',
            fileCount: nextResult.total_files,
            totalSize: nextResult.total_size,
          });
          setSelectedPaths((previous) => {
            const remaining = new Set(previous);
            for (const path of removedPaths) {
              remaining.delete(path);
            }
            return remaining;
          });
        } else {
          // 本地无法安全更新，退回重扫；重扫期间结果集先被清空，关掉弹窗避免闪一下空白
          setFileModalData(null);
          handleScan();
        }
        triggerHealthRefresh();
      }
    } catch (err) {
      console.error('删除失败:', err);
      showToast({ type: 'error', title: moduleT('social.deleteFailed'), description: String(err) });
    } finally {
      setIsDeleting(false);
    }
  }, [pendingDeletePaths, allFilesByPath, scanResult, handleScan, triggerHealthRefresh, showToast, moduleT, updateModuleState]);

  // 工具栏用的全局选中统计。原本每次渲染都重算，选择变化会反复遍历整个结果集，改成缓存 +
  // 走路径索引，复杂度从 O(全量文件) 降到 O(选中数量)。
  const selectedStats = useMemo(() => {
    let files = 0;
    let size = 0;
    for (const path of selectedPaths) {
      const file = allFilesByPath.get(path);
      if (file) {
        files += 1;
        size += file.size;
      }
    }
    return { files, size };
  }, [selectedPaths, allFilesByPath]);

  // 待删除范围的统计：确认弹窗与删除进度都基于它，保证与实际删除范围一致
  const pendingDeleteStats = useMemo(() => {
    let files = 0;
    let size = 0;
    for (const path of pendingDeletePaths) {
      const file = allFilesByPath.get(path);
      if (file) {
        files += 1;
        size += file.size;
      }
    }
    return { files, size };
  }, [pendingDeletePaths, allFilesByPath]);

  // 确认文案里的名称占位符只认「本次真正要删的文件所属分类」，避免把未涉及的软件名列出来
  const confirmTargetName = useMemo(() => {
    const pendingPathSet = new Set(pendingDeletePaths);
    const categoryNames = Array.from(new Set(
      (scanResult?.categories ?? [])
        .filter(category => category.files.some(file => pendingPathSet.has(file.path)))
        .map(category => moduleT(`social.category.${category.id}.name`)),
    ));
    return categoryNames.length > 0
      ? categoryNames.join('、')
      : moduleT('social.confirmTargetFallback');
  }, [pendingDeletePaths, scanResult, moduleT]);

  // 详情弹窗的文件列表实时取自 scanResult，不另存快照：
  // 删除后本地更新 scanResult 时弹窗自动跟着更新，也不会出现「弹窗里还是旧数据」的问题。
  const fileModalFiles = useMemo(() => {
    if (!fileModalData || !scanResult) {
      return [];
    }
    return scanResult.categories.find(category => category.id === fileModalData.categoryId)?.files ?? [];
  }, [fileModalData, scanResult]);
  // 由当前模块控制可见性，避免误判为共用操作区。
  const shouldShowOperationToolbar = isPageActive;

  if (!isPageActive && !isDeleting && !showDeleteConfirm && !fileModalData) {
    return null;
  }

  return (
    <>
      {/* 删除进度遮罩 */}
      {/* 删除确认弹窗 */}
      <SocialDeleteConfirmModal
        isOpen={showDeleteConfirm}
        onConfirm={() => {
          setShowDeleteConfirm(false);
          handleDelete();
        }}
        onCancel={() => setShowDeleteConfirm(false)}
        targetName={confirmTargetName}
        selectedFiles={pendingDeleteStats.files}
        selectedSize={pendingDeleteStats.size}
      />

      <ModuleCard
        id="social"
        title={navT('socialClean')}
        description={navT('socialCleanDesc')}
        icon={<MessageCircle className="w-6 h-6 text-[var(--brand-green)]" />}
        status={moduleState.status}
        fileCount={moduleState.fileCount}
        totalSize={moduleState.totalSize}
        onScan={handleScan}
        error={moduleState.error}
        allowStickyContent
      >
            {/* 删除进度改挂在悬浮操作区上（见上面的 busyContent）：
                那是 position: fixed 的层，不占文档流，所以列表既不被撑开也没有位移 ——
                社交专清需要保留"我在删哪几条"的参照。 */}
            {/* 展开内容 */}
            <div className="min-h-[21.43rem]">
              {shouldShowOperationToolbar && scanResult && scanResult.total_files > 0 && (
            // 公共操作条统一处理底部定位，按钮内容仍由社交软件模块维护。
            <ModuleOperationToolbar
              moduleId="social"
              busy={isDeleting}
              busyContent={
                <ModuleDeleteProgress
                  variant="floating"
                  phaseLabel={moduleT('social.deleting')}
                  progressLabel={moduleT('social.deletingDesc', { count: deletingCount })}
                />
              }
            >
              <button
                onClick={toggleSelectAll}
                className="module-operation-toolbar__button module-operation-toolbar__button--muted"
              >
                {selectedPaths.size === scanResult.deletable_files ? moduleT('social.deselectAll') : moduleT('social.selectAll')}
              </button>
              <button
                onClick={() => requestDelete(Array.from(selectedPaths))}
                disabled={selectedPaths.size === 0}
                className="module-operation-toolbar__button module-operation-toolbar__button--danger"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {moduleT('social.clean')} ({selectedStats.files})
              </button>
            </ModuleOperationToolbar>
          )}


          {/* 空状态 */}
          {moduleState.status === 'idle' && (
            <div className="p-4">
              <EmptyState
                icon={MessageCircle}
              title={t('notScannedSocialCache')}
                description={moduleT('social.idleDesc')}
              />
            </div>
          )}

          {/* 扫描中状态 */}
          {/* 外层 p-4 与本模块其余状态（空状态 / 提示条）保持一致：
              模块内容容器只设了 min-h，不留内边距，padding 由各状态自己补 */}
          {moduleState.status === 'scanning' && (
            <div className="p-4">
              <ModuleScanProgress
                title={moduleT('social.scanning')}
                description={moduleT('social.scanningDesc')}
                icon={<Loader2 className="h-7 w-7 animate-spin text-[var(--brand-green)]" />}
              />
            </div>
          )}

          {/* 无结果状态 */}
          {moduleState.status === 'done' && scanResult && scanResult.total_files === 0 && (
            <div className="p-4">
              <EmptyState
                icon={CheckCircle2}
                tone="success"
              title={t('nothingToClean')}
                description={moduleT('social.emptyDesc')}
              />
            </div>
          )}

          {/* 分类列表：改成和垃圾清理一致的"卡片列"——每行是一张独立卡片，靠留白分组，
              不再用分隔线把整块连成一条长表。 */}
          {moduleState.status === 'done' && scanResult && (
            // pb-20：底部操作条是 fixed 悬浮层，末端留白免得最后一条分类被它压住
            <div className="space-y-2 p-4 pb-20">
              {/* 耗时明细默认不展开：多数用户只看分类和大小，排查的人点秒表才看阶段与慢路径。
                  刻意放左边 —— 右边是 ModuleOperationToolbar 的专属区域（fixed 悬浮、z-index 20），
                  浮在右侧时秒表会被它盖住，点不到。 */}
              {scanResult.phase_durations.length > 0 && (
                <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
                  <span className="tabular-nums">
                    {moduleT('social.scanElapsed', {
                      time: formatElapsed(
                        scanResult.phase_durations.find((phase) => phase.stage === 'total')?.duration_ms ?? 0,
                      ),
                    })}
                  </span>
                  <ScanTimingPopover groups={timingGroups} align="left" />
                </div>
              )}
              {scanResult.categories.map((category) => {
                const Icon = categoryIcons[category.id] || FolderOpen;
                const colors = categoryColors[category.id] || categoryColors.imagevideo;
                const isCategoryExpanded = expandedCategory === category.id;
                const hasFiles = category.file_count > 0;
                const deletableFiles = category.files.filter(f => f.deletable);
                const categoryPaths = deletableFiles.map(f => f.path);
                const selectedInCategory = categoryPaths.filter(p => selectedPaths.has(p)).length;
                const isAllSelected = selectedInCategory === categoryPaths.length && categoryPaths.length > 0;
                const isPartialSelected = selectedInCategory > 0 && selectedInCategory < categoryPaths.length;
            
                // 判断是否为危险分类（聊天记录）
                const isCriticalCategory = category.id === 'chatdatabase';

                return (
                  <div
                    key={category.id}
                    className={`rounded-2xl shadow-sm overflow-hidden ${isCriticalCategory ? 'bg-red-500/5 border border-red-500/20' : 'bg-[var(--bg-card)]'}`}
                  >
                    {/* 分类行 */}
                    <div
                      className={`px-5 py-4 flex items-center gap-4 transition-all ${hasFiles ? 'cursor-pointer hover:bg-[var(--bg-hover)]' : 'opacity-50'}`}
                      onClick={() => hasFiles && setExpandedCategory(isCategoryExpanded ? null : category.id)}
                    >
                      <div className={`text-[var(--fg-muted)] transition-transform duration-200 ${isCategoryExpanded ? 'rotate-90' : ''}`}>
                        <ChevronRight className="w-5 h-5" />
                      </div>

                      {/* 复选框：复用 ui/Checkbox（旧驱动清理同款）。危险分类禁用勾选，
                          原因提示保留在 title 上；emerald 色统一成组件的品牌绿。
                          input 的 click 已 stopPropagation，不会触发外层分类行的展开/收起 */}
                      <Checkbox
                        checked={isAllSelected}
                        indeterminate={isPartialSelected}
                        disabled={!hasFiles || isCriticalCategory}
                        locked={isCriticalCategory}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => toggleCategory(category)}
                        title={isCriticalCategory ? moduleT('social.chatUndeletable') : undefined}
                      />

                      {/* 图标容器统一成垃圾清理那套：40px、rounded-xl、品牌绿 10% 底 + 绿色图标。
                          原来按分类换颜色，会和右侧标签抢表达，一屏里颜色太多。 */}
                      <div className="w-10 h-10 shrink-0 rounded-xl bg-[var(--brand-green-10)] flex items-center justify-center text-[var(--brand-green)]">
                        <Icon className="w-5 h-5" />
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="text-[1rem] font-bold text-[var(--text-primary)] truncate">{moduleT(`social.category.${category.id}.name`)}</p>
                          {isCriticalCategory ? (
                            <span className="shrink-0 whitespace-nowrap px-2 py-0.5 rounded border text-[0.79rem] font-medium bg-red-500/10 border-red-500/20 text-red-600 flex items-center gap-1">
                              <ShieldAlert className="w-2.5 h-2.5" />
                              {moduleT('social.chatUndeletable')}
                            </span>
                          ) : (
                            <span className={`shrink-0 whitespace-nowrap px-2 py-0.5 rounded border text-[0.79rem] font-medium ${colors.bg} ${colors.text}`}>
                              {hasFiles ? `${moduleT('social.deletable')} ${category.deletable_count}` : t('noData')}
                            </span>
                          )}
                        </div>
                        <p className="text-[0.93rem] text-[var(--text-muted)] mt-1 truncate">{moduleT(`social.category.${category.id}.description`)}</p>
                      </div>

                      <div className="text-right shrink-0">
                        <p className={`text-[1.07rem] font-bold tabular-nums ${isCriticalCategory ? 'text-red-600' : 'text-[var(--text-primary)]'}`}>
                          {formatSize(category.total_size)}
                        </p>
                        <p className="text-[0.93rem] text-[var(--text-muted)] tabular-nums">{category.file_count.toLocaleString()} {moduleT('social.files')}</p>
                      </div>
                    </div>

                    {/* 展开的文件列表 */}
                    <AnimatePresence initial={false}>
                      {isCategoryExpanded && hasFiles && (
                        <motion.div
                          key={`${category.id}-files`}
                          className="overflow-hidden bg-[var(--bg-base)] border-t border-[var(--border-default)]"
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: 'auto', opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
                        >
                          <div className="max-h-48 overflow-auto">
                            {category.files.slice(0, 20).map((file, index) => (
                              <FileRow
                                key={file.path}
                                index={index}
                                file={file}
                                isSelected={selectedPaths.has(file.path)}
                                onToggle={() => toggleFile(file)}
                              />
                            ))}
                          </div>
                          {category.files.length > 20 && (
                            <button
                              onClick={(e) => { e.stopPropagation(); setFileModalData({ categoryId: category.id, name: moduleT(`social.category.${category.id}.name`) }); }}
                              // 不再画上边框：它上面已经是数据行的分隔线，再加一条会让这一块显得很密。
                              // 用主题色文字本身表达"可点"，悬停给一层淡底作为反馈。
                              className="w-full rounded-b-xl px-4 py-2.5 text-center text-xs text-emerald-600 hover:bg-emerald-500/5 transition"
                            >
                              {moduleT('social.viewFiles')} ({category.files.length.toLocaleString()} {moduleT('social.files')}) →
                            </button>
                          )}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </ModuleCard>

      {/* 文件详情弹窗 */}
      <FileListModal
        isOpen={fileModalData !== null}
        title={fileModalData?.name || ''}
        files={fileModalFiles}
        selectedPaths={selectedPaths}
        onToggleFile={toggleFile}
        onSetSelectionForPaths={setSelectionForPaths}
        onRequestDelete={requestDelete}
        onClose={() => setFileModalData(null)}
      />
    </>
  );
}

// ============================================================================
// 文件行组件
// ============================================================================

interface SocialDeleteConfirmModalProps {
  isOpen: boolean;
  /** 本次实际会被清理的范围描述，用于填充确认文案里的名称占位符 */
  targetName: string;
  selectedFiles: number;
  selectedSize: number;
  onConfirm: () => void;
  onCancel: () => void;
}

function SocialDeleteConfirmModal({
  isOpen,
  targetName,
  selectedFiles,
  selectedSize,
  onConfirm,
  onCancel,
}: SocialDeleteConfirmModalProps) {
  const { t } = useTranslation('common');
  const { t: moduleT } = useTranslation('modules');
  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <motion.div
          className="fixed inset-0 z-[10050] flex items-center justify-center"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
        >
          <div className="absolute inset-0 bg-black/50 backdrop-blur-sm glass-backdrop" onClick={onCancel} />
          {/* 尺寸统一用 em：body 继承 :root 字号，弹窗随全局字号设置缩放，30em ≈ 420px。
              高度同样要叠加视口约束，避免矮窗口下标题与确认按钮被顶出可视区。 */}
          <motion.div
            className="glass-dialog relative bg-[var(--bg-elevated)] rounded-xl shadow-2xl border border-[var(--border-default)] w-[30em] max-w-[calc(100vw-2em)] max-h-[calc(100vh-2em)] overflow-y-auto"
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between px-[1.43em] py-[1.14em] border-b border-[var(--border-default)]">
              <div className="flex items-center gap-[0.86em]">
                <div className="w-[2.86em] h-[2.86em] rounded-full bg-amber-500/15 flex items-center justify-center">
                  <AlertTriangle className="w-[1.43em] h-[1.43em] text-amber-500" />
                </div>
                <h3 className="text-[1.14em] font-semibold text-[var(--fg-primary)]">
                  {moduleT('social.confirmDelete')}
                </h3>
              </div>
              <button
                onClick={onCancel}
                className="p-[0.43em] rounded-lg text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] transition-colors"
              >
                <X className="w-[1.14em] h-[1.14em]" />
              </button>
            </div>

            <div className="px-[1.43em] py-[1.14em] space-y-[1.14em]">
              <p className="text-[1em] text-[var(--fg-secondary)] leading-relaxed">
                {moduleT('social.confirmDeleteDesc', {
                  name: targetName,
                  count: selectedFiles.toLocaleString(),
                  size: formatSize(selectedSize),
                })}
              </p>
              <div className="bg-amber-500/10 border border-amber-500/30 rounded-lg p-[0.86em]">
                <p className="text-[0.86em] text-amber-600 dark:text-amber-400 leading-relaxed">
                  {moduleT('social.risk.mediumTip')}
                </p>
              </div>
            </div>

            <div className="glass-bar flex items-center justify-end gap-[0.86em] px-[1.43em] py-[1.14em] border-t border-[var(--border-default)] bg-[var(--bg-card)]">
              <button
                onClick={onCancel}
                className="px-[1.14em] py-[0.57em] rounded-lg text-[1em] font-medium text-[var(--fg-secondary)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-hover)] transition-colors"
              >
                {t('cancel')}
              </button>
              <button
                onClick={onConfirm}
                className="px-[1.14em] py-[0.57em] rounded-lg text-[1em] font-medium text-white transition-all bg-gradient-to-r from-rose-500 to-red-500 hover:from-rose-600 hover:to-red-600 shadow-lg shadow-rose-500/25"
              >
                {moduleT('social.clean')}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}

interface FileRowProps {
  index: number;
  file: SocialFileEntry;
  isSelected: boolean;
  onToggle: () => void;
}

// 风险文案由稳定的风险枚举驱动，避免直接展示后端返回的中文文本。
function getSocialRiskLabel(translate: (key: string) => string, level: RiskLevel): string {
  return translate(`social.risk.${level}`);
}

function getSocialRiskTooltip(translate: (key: string) => string, level: RiskLevel): string {
  return translate(`social.risk.${level}Tip`);
}

function FileRow({ index, file, isSelected, onToggle }: FileRowProps) {
  const { t } = useTranslation('common');
  const { t: moduleT } = useTranslation('modules');
  const riskConfig = riskLevelConfig[file.risk_level];
  const RiskIcon = riskConfig.icon;
  const isCritical = file.risk_level === 'critical';
  
  // 不再逐行画分隔线：卡片本身有外框、分类之间也有分隔，再给每条数据加线会非常密
  //（Evan 反馈"数据行分割是边框…太密集了"）。改用略大的行高 + 悬停底色来区隔。
  // 这是组件类名的改动，所以**所有外观模式下都生效**，不只是液态玻璃。
  return (
    <div
      className={`px-4 py-2.5 flex items-center gap-2 text-xs hover:bg-[var(--bg-hover)] transition-colors
        ${isCritical ? 'bg-red-500/5 cursor-not-allowed' : 'cursor-pointer'}
        ${isSelected && !isCritical ? 'bg-emerald-500/5' : ''}`}
      onClick={() => !isCritical && onToggle()}
    >
      {/* 复选框：复用 ui/Checkbox（旧驱动清理同款）。点击切换仍由整行统一处理，
          组件 input 的 click 已 stopPropagation，不会双重勾选；critical 项锁定（红色交叉） */}
      <Checkbox
        checked={isSelected}
        disabled={isCritical}
        locked={isCritical}
        onClick={(e) => e.stopPropagation()}
        onChange={onToggle}
        title={isCritical ? getSocialRiskTooltip(moduleT, file.risk_level) : undefined}
      />
      
      {/* 序号 */}
      <span className="w-5 text-center text-[var(--fg-faint)]">{index + 1}</span>
      
      {/* 风险等级图标 */}
      <div 
        className={`p-0.5 rounded ${riskConfig.bgColor}`}
        title={getSocialRiskTooltip(moduleT, file.risk_level)}
      >
        <RiskIcon className={`w-3 h-3 ${riskConfig.color}`} />
      </div>
      
      {/* 应用名称 */}
      <span className="px-2 py-0.5 rounded bg-[var(--bg-hover)] text-[var(--fg-muted)] shrink-0 text-[0.79rem]">
        {getSourceLabel(getSourceKey(file.app_name), moduleT)}
      </span>
      
      {/* 文件路径 */}
      <span className="flex-1 truncate text-[var(--fg-secondary)]" title={file.path}>
        {file.path}
      </span>
      
      {/* 风险标签 */}
      <span className={`px-2 py-0.5 rounded text-[0.79rem] font-medium ${riskConfig.bgColor} ${riskConfig.color}`}>
        {getSocialRiskLabel(moduleT, file.risk_level)}
      </span>
      
      {/* 文件大小 */}
      <span className={`font-medium shrink-0 tabular-nums ${isCritical ? 'text-red-600' : 'text-[var(--text-primary)]'}`}>
        {formatSize(file.size)}
      </span>
      
      {/* 操作按钮 */}
      <div className="flex items-center gap-0.5 shrink-0">
        <button 
          onClick={(e) => { e.stopPropagation(); openInFolder(file.path); }} 
          className="p-1 hover:bg-[var(--bg-elevated)] rounded transition text-[var(--fg-muted)] hover:text-emerald-600" 
          title={t('openInFolder')}
        >
          <FolderOpen className="w-3 h-3" />
        </button>
        <button 
          onClick={(e) => { e.stopPropagation(); openFile(file.path); }} 
          className="p-1 hover:bg-[var(--bg-elevated)] rounded transition text-[var(--fg-muted)] hover:text-emerald-600" 
          title={t('openFile')}
        >
          <ExternalLink className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
}

// ============================================================================
// 文件列表弹窗组件
// ============================================================================

interface FileListModalProps {
  title: string;
  files: SocialFileEntry[];
  selectedPaths: Set<string>;
  onToggleFile: (file: SocialFileEntry) => void;
  /** 批量设置选中状态：筛选内全选一次性提交，避免逐条更新触发大量重渲染 */
  onSetSelectionForPaths: (paths: string[], select: boolean) => void;
  /** 请求打开删除确认框。作用范围由弹窗给定（当前筛选内已选中的文件），
   *  避免因为「扫描后默认勾选」而误删其它分类的文件。 */
  onRequestDelete: (paths: string[]) => void;
  isOpen: boolean;
  onClose: () => void;
}

/** 来源分组：同一应用的多种写法已由 getSourceKey 归一化 */
interface SourceGroup {
  key: string;
  count: number;
}

function FileListModal({
  title,
  files,
  selectedPaths,
  onToggleFile,
  onSetSelectionForPaths,
  onRequestDelete,
  isOpen,
  onClose,
}: FileListModalProps) {
  const { t: moduleT } = useTranslation('modules');
  const parentRef = useRef<HTMLDivElement>(null);
  /** 当前筛选的来源 key 集合，空集合代表「全部」 */
  const [activeSources, setActiveSources] = useState<Set<string>>(new Set());
  /** 大小筛选档位（Issue #116）：快速定位大文件 */
  const [sizeFilter, setSizeFilter] = useState<SocialFileSizeFilter>('all');
  /** 时间筛选档位（Issue #116）：快速定位堆积已久的旧文件 */
  const [timeFilter, setTimeFilter] = useState<SocialFileTimeFilter>('all');
  /** 文件类型档位（Issue #129）：图片视频混合分类里只挑一类 */
  const [typeFilter, setTypeFilter] = useState<SocialFileTypeFilter>('all');
  /** 排序方式：默认保持扫描顺序，点表头「修改时间 / 大小」切换 */
  const [sortOrder, setSortOrder] = useState<SocialFileSortOrder>('default');

  // 关闭时清空筛选，避免下次打开还停在上一次的来源状态
  useEffect(() => {
    if (!isOpen) {
      setActiveSources(new Set());
      setSizeFilter('all');
      setTimeFilter('all');
      setTypeFilter('all');
      setSortOrder('default');
    }
  }, [isOpen]);

  // 表头统计与来源分组只依赖 files，一律收进 useMemo：
  // 虚拟列表滚动会触发重渲染，不缓存的话每一帧都要重新遍历整个列表
  const totalSize = useMemo(() => files.reduce((sum, file) => sum + file.size, 0), [files]);
  const deletableCount = useMemo(() => files.filter(file => file.deletable).length, [files]);

  // 来源分组只依赖 files，不依赖 moduleT：
  // t 函数的引用可能随渲染变化，一旦进依赖数组会让这个 O(N) 遍历在每次滚动重渲染时都重跑。
  // 展示名放到渲染时按 key 取（分组数很少，开销可忽略）。
  const sourceGroups = useMemo<SourceGroup[]>(() => {
    const groups = new Map<string, SourceGroup>();
    for (const file of files) {
      const key = getSourceKey(file.app_name);
      const existing = groups.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        groups.set(key, { key, count: 1 });
      }
    }
    return Array.from(groups.values()).sort((left, right) => right.count - left.count);
  }, [files]);

  // 来源 / 大小 / 时间 / 文件类型四个条件与排序统一交给纯函数处理（判定逻辑在 socialScanResult.ts，
  // 那边有单测覆盖）；万级列表一次筛选排序是毫秒级，不再做「无筛选直接复用原数组」的特例。
  const visibleFiles = useMemo(
    () => filterAndSortSocialFiles(files, { activeSources, sizeFilter, timeFilter, typeFilter, sortOrder }),
    [files, activeSources, sizeFilter, timeFilter, typeFilter, sortOrder],
  );

  const virtualizer = useVirtualizer({
    count: visibleFiles.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 44,
    overscan: 20,
  });

  // 切换来源后列表长度变化，旧滚动位置可能落到新内容高度之外导致空白，统一回到顶部。
  // 弹窗关闭时 portal 内容已卸载、parentRef 为空，这里必须判空避免对空实例调用。
  useEffect(() => {
    if (parentRef.current) {
      virtualizer.scrollToOffset(0);
    }
  }, [activeSources, sizeFilter, timeFilter, typeFilter, sortOrder]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 当前筛选下可删除的文件路径 */
  const visibleDeletablePaths = useMemo(
    () => visibleFiles.filter(file => file.deletable).map(file => file.path),
    [visibleFiles],
  );
  // 同样要缓存：不缓存的话每次滚动重渲染都要对可见集合做一次全量 every 判断
  const allVisibleSelected = useMemo(
    () => visibleDeletablePaths.length > 0
      && visibleDeletablePaths.every(path => selectedPaths.has(path)),
    [visibleDeletablePaths, selectedPaths],
  );

  // 全选/取消全选只作用于当前筛选结果，避免选中界面上看不见的文件
  const handleToggleSelectAll = useCallback(() => {
    onSetSelectionForPaths(visibleDeletablePaths, !allVisibleSelected);
  }, [onSetSelectionForPaths, visibleDeletablePaths, allVisibleSelected]);

  // 来源标签支持多选；再点一次已选中的标签即取消
  const handleToggleSource = useCallback((sourceKey: string) => {
    setActiveSources(previous => {
      const next = new Set(previous);
      if (next.has(sourceKey)) {
        next.delete(sourceKey);
      } else {
        next.add(sourceKey);
      }
      return next;
    });
  }, []);

  const handleClearSources = useCallback(() => setActiveSources(new Set()), []);

  /** 表头排序：同一列在 降序 → 升序 → 默认 之间循环，与筛选档位互不影响 */
  const handleToggleSort = useCallback((column: 'size' | 'time') => {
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

  /** 当前筛选内、且已选中的文件路径。这就是详情弹窗里删除按钮的实际作用范围。 */
  const visibleSelectedPaths = useMemo(
    () => visibleDeletablePaths.filter(path => selectedPaths.has(path)),
    [visibleDeletablePaths, selectedPaths],
  );

  // 被当前筛选（来源/大小/时间）隐藏、但仍处于选中状态的项。它们不会被本次删除波及，
  // 但必须告知用户，否则用户会以为「删除」等于删掉全部已选。
  // 直接用「可见路径集合」反查选中项：新增筛选维度时这里不用再跟着改条件。
  const hiddenSelectedCount = useMemo(() => {
    const visiblePaths = new Set(visibleFiles.map(file => file.path));
    let count = 0;
    for (const file of files) {
      if (selectedPaths.has(file.path) && !visiblePaths.has(file.path)) {
        count += 1;
      }
    }
    return count;
  }, [files, visibleFiles, selectedPaths]);

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <motion.div
          className="fixed inset-0 z-[9999] flex items-center justify-center p-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
        >
          <div className="absolute inset-0 bg-black/50 backdrop-blur-sm glass-backdrop" onClick={onClose} />
          <motion.div
            className="social-detail-modal glass-dialog relative bg-[var(--bg-card)] rounded-2xl border border-[var(--border-default)] shadow-2xl w-full max-w-5xl max-h-[80vh] flex flex-col overflow-hidden"
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-[var(--border-default)] flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-lg font-semibold text-[var(--fg-primary)]">{title}</h3>
                <p className="text-xs text-[var(--fg-muted)] mt-0.5">
                  {files.length.toLocaleString()} {moduleT('social.files')}，{formatSize(totalSize)}
                  <span className="mx-2">|</span>
                  {moduleT('social.deletable')} {deletableCount}
                </p>
              </div>
              <button onClick={onClose} className="p-2 hover:bg-[var(--bg-hover)] rounded-lg transition">
                <X className="w-5 h-5 text-[var(--fg-muted)]" />
              </button>
            </div>

            {/* 来源筛选：标签可多选，再点一次已选中的标签即取消。
                「全部」仅在存在多个来源时出现，单一来源时它和来源标签等价，显示出来反而冗余。 */}
            {/* 来源 / 大小 / 时间筛选合并成一行（Issue #116）：两行各画一条分隔线在玻璃模式下
                会显得格子太多，合并后靠细分隔点分组、换行自适应，不再画整行边框。 */}
            <div className="px-6 py-3 flex items-start gap-3 text-xs shrink-0">
              <div className="flex-1 min-w-0 flex flex-wrap items-center gap-x-2 gap-y-2">
                {sourceGroups.length > 1 && (
                  <button
                    onClick={handleClearSources}
                    className={`shrink-0 px-3 py-1 rounded-full border transition-colors ${
                      activeSources.size === 0
                        ? 'bg-[var(--brand-green)] border-[var(--brand-green)] text-white'
                        : 'bg-[var(--bg-card)] border-[var(--border-default)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                    }`}
                  >
                    {moduleT('social.allSources')} {files.length.toLocaleString()}
                  </button>
                )}
                {sourceGroups.map(group => {
                  const isActive = activeSources.has(group.key);
                  return (
                    <button
                      key={group.key}
                      onClick={() => handleToggleSource(group.key)}
                      className={`shrink-0 px-3 py-1 rounded-full border transition-colors ${
                        isActive
                          ? 'bg-[var(--brand-green)] border-[var(--brand-green)] text-white'
                          : 'bg-[var(--bg-card)] border-[var(--border-default)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                      }`}
                    >
                      {getSourceLabel(group.key, moduleT)} {group.count.toLocaleString()}
                    </button>
                  );
                })}
                {/* 大小/时间档位（Issue #116）：找大文件或堆积已久的旧文件；排序做在表头。
                    与来源共用同一套 pill 样式，分组之间用细分隔点，不画整行边框。 */}
                <span className="mx-1 h-4 w-px bg-[var(--border-default)]" />
                <span className="text-[var(--fg-muted)]">{moduleT('social.size')}</span>
                {SIZE_FILTER_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    onClick={() => setSizeFilter(option.value)}
                    className={`shrink-0 px-2.5 py-1 rounded-full border transition-colors ${
                      sizeFilter === option.value
                        ? 'bg-[var(--brand-green)] border-[var(--brand-green)] text-white'
                        : 'bg-[var(--bg-card)] border-[var(--border-default)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                    }`}
                  >
                    {moduleT(`social.${option.labelKey}`)}
                  </button>
                ))}
                <span className="mx-1 h-4 w-px bg-[var(--border-default)]" />
                <span className="text-[var(--fg-muted)]">{moduleT('social.modifiedTime')}</span>
                {TIME_FILTER_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    onClick={() => setTimeFilter(option.value)}
                    className={`shrink-0 px-2.5 py-1 rounded-full border transition-colors ${
                      timeFilter === option.value
                        ? 'bg-[var(--brand-green)] border-[var(--brand-green)] text-white'
                        : 'bg-[var(--bg-card)] border-[var(--border-default)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                    }`}
                  >
                    {moduleT(`social.${option.labelKey}`)}
                  </button>
                ))}
                {/* 文件类型（Issue #129）：图片视频混在一起时，直接选「视频」就能只删视频。
                    用下拉而不是再加一排 chip —— 来源/大小/时间已经三排，再铺开会挤压列表。 */}
                <span className="mx-1 h-4 w-px bg-[var(--border-default)]" />
                <Select<SocialFileTypeFilter>
                  value={typeFilter}
                  options={TYPE_FILTER_OPTIONS.map(option => ({
                    value: option.value,
                    label: moduleT(`social.${option.labelKey}`),
                  }))}
                  onChange={setTypeFilter}
                  size="sm"
                  widthClass="w-24"
                />
              </div>
              {/* 全选只覆盖当前筛选结果，避免选中界面上看不见的文件；
                  档位多行换行时按钮居中，避免顶到右上角显得突兀 */}
              <button
                onClick={handleToggleSelectAll}
                disabled={visibleDeletablePaths.length === 0}
                className="shrink-0 self-center text-[var(--brand-green)] hover:underline disabled:opacity-40 disabled:no-underline disabled:cursor-not-allowed"
              >
                {allVisibleSelected ? moduleT('social.deselectAll') : moduleT('social.selectAll')}
                {` (${visibleDeletablePaths.length.toLocaleString()})`}
              </button>
            </div>
            {/* 表头只保留分隔数据行的下边框：去掉底色带，玻璃模式下少一层「色块」感。
                detail-table-head / detail-table-body 是玻璃态统一材质用的语义类，非玻璃态没有样式。 */}
            <div className="detail-table-head px-6 py-2 border-b border-[var(--border-color)] flex items-center gap-4 text-xs font-medium text-[var(--text-muted)] shrink-0">
              <span className="w-8"></span>
              <span className="w-8 text-center">#</span>
              <span className="w-6"></span>
              <span className="w-16">{moduleT('social.source')}</span>
              <span className="flex-1">{moduleT('social.path')}</span>
              <span className="w-20">{moduleT('social.riskHeader')}</span>
              {/* 修改时间/大小两列的表头可点击排序（Issue #116）：图标即状态——
                  双向箭头＝可排序但未激活，单向上/下箭头＝升/降序，当前列用品牌色高亮 */}
              <button
                onClick={() => handleToggleSort('time')}
                title={moduleT('social.sortByModifiedTime')}
                className={`w-28 shrink-0 flex items-center gap-1 text-left transition-colors ${
                  sortOrder === 'time_desc' || sortOrder === 'time_asc'
                    ? 'text-[var(--brand-green)]'
                    : 'hover:text-[var(--fg-primary)]'
                }`}
              >
                {moduleT('social.modifiedTime')}
                {sortOrder === 'time_desc' ? (
                  <ArrowDown className="w-3 h-3" />
                ) : sortOrder === 'time_asc' ? (
                  <ArrowUp className="w-3 h-3" />
                ) : (
                  <ArrowUpDown className="w-3 h-3 opacity-40" />
                )}
              </button>
              <button
                onClick={() => handleToggleSort('size')}
                title={moduleT('social.sortBySize')}
                className={`w-20 shrink-0 flex items-center justify-end gap-1 transition-colors ${
                  sortOrder === 'size_desc' || sortOrder === 'size_asc'
                    ? 'text-[var(--brand-green)]'
                    : 'hover:text-[var(--fg-primary)]'
                }`}
              >
                {moduleT('social.size')}
                {sortOrder === 'size_desc' ? (
                  <ArrowDown className="w-3 h-3" />
                ) : sortOrder === 'size_asc' ? (
                  <ArrowUp className="w-3 h-3" />
                ) : (
                  <ArrowUpDown className="w-3 h-3 opacity-40" />
                )}
              </button>
              <span className="w-16"></span>
            </div>
            <div ref={parentRef} className="detail-table-body flex-1 overflow-auto">
              {visibleFiles.length === 0 ? (
                // 空结果改用公共 EmptyState 占位（compact 档适配弹窗高度）：
                // 空列表大多是筛选条件的产物，文案引导「换条件」而不是单纯说没数据
                <div className="h-full flex items-stretch p-4">
                  <EmptyState
                    compact
                    icon={FileX}
                    title={moduleT('social.filterEmptyTitle')}
                    description={moduleT('social.filterEmptyDesc')}
                    className="w-full"
                  />
                </div>
              ) : (
                <div style={{ height: `${virtualizer.getTotalSize()}px`, width: '100%', position: 'relative' }}>
                  {virtualizer.getVirtualItems().map((virtualRow) => {
                    const file = visibleFiles[virtualRow.index];
                    return (
                      <VirtualFileRow
                        key={file.path}
                        index={virtualRow.index}
                        file={file}
                        isSelected={selectedPaths.has(file.path)}
                        onToggle={() => onToggleFile(file)}
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: 0,
                          width: '100%',
                          height: `${virtualRow.size}px`,
                          transform: `translateY(${virtualRow.start}px)`,
                        }}
                      />
                    );
                  })}
                </div>
              )}
            </div>

            {/* 底栏：选中统计 + 删除入口。删除作用域是全局选中项，不限于当前分类，
                所以要把「被当前筛选隐藏」和「在其它分类」的数量分别说明清楚。 */}
            <div className="glass-bar px-6 py-3 border-t border-[var(--border-default)] bg-[var(--bg-elevated)] flex items-center justify-between gap-4 shrink-0">
              <div className="flex-1 min-w-0 flex items-center gap-x-2 gap-y-1 text-xs text-[var(--fg-muted)] flex-wrap">
                {visibleSelectedPaths.length > 0 ? (
                  <>
                    <span className="text-[var(--fg-primary)] font-medium">
                      {moduleT('social.deleteScopeHint', { count: visibleSelectedPaths.length })}
                    </span>
                    {hiddenSelectedCount > 0 && (
                      <span>· {moduleT('social.hiddenByFilterHint', { count: hiddenSelectedCount })}</span>
                    )}
                  </>
                ) : (
                  <span>{visibleFiles.length.toLocaleString()} {moduleT('social.files')}</span>
                )}
              </div>
              <button
                onClick={() => onRequestDelete(visibleSelectedPaths)}
                disabled={visibleSelectedPaths.length === 0}
                className="shrink-0 px-4 py-1.5 rounded-lg text-xs font-medium bg-[var(--brand-green)] text-white transition-opacity disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {moduleT('social.deleteSelected')}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}

// ============================================================================
// 虚拟文件行组件
// ============================================================================

interface VirtualFileRowProps {
  index: number;
  file: SocialFileEntry;
  isSelected: boolean;
  onToggle: () => void;
  style: React.CSSProperties;
}

const VirtualFileRow = memo(function VirtualFileRow({ index, file, isSelected, onToggle, style }: VirtualFileRowProps) {
  const { t } = useTranslation('common');
  const { t: moduleT } = useTranslation('modules');
  const riskConfig = riskLevelConfig[file.risk_level];
  const RiskIcon = riskConfig.icon;
  const isCritical = file.risk_level === 'critical';
  
  const canToggle = !isCritical;

  return (
    <div
      style={style}
      // 整行可点击切换勾选：先前只有复选框本身能点，行内大片区域点了没反应。
      // 行尾两个操作按钮各自 stopPropagation，它们的优先级高于"点行勾选"。
      onClick={() => canToggle && onToggle()}
      className={`px-6 flex items-center gap-4 text-xs hover:bg-[var(--bg-hover)] transition-colors
        ${canToggle ? 'cursor-pointer' : ''}
        ${isCritical ? 'bg-red-500/5' : ''}`}
    >
      {/* 复选框：复用 ui/Checkbox（旧驱动清理同款）。点击切换仍交给整行统一处理，
          组件 input 的 click 已 stopPropagation —— 不会再冒泡到行造成双重勾选；
          危险项禁用，原因提示保留在 title 上 */}
      <Checkbox
        checked={isSelected}
        disabled={isCritical}
        locked={isCritical}
        onClick={(e) => e.stopPropagation()}
        onChange={onToggle}
        title={isCritical ? getSocialRiskTooltip(moduleT, file.risk_level) : undefined}
      />
      
      <span className="w-8 text-center text-[var(--fg-faint)]">{index + 1}</span>
      
      {/* 风险图标 */}
      <div 
        className={`p-1 rounded ${riskConfig.bgColor}`}
        title={getSocialRiskTooltip(moduleT, file.risk_level)}
      >
        <RiskIcon className={`w-3.5 h-3.5 ${riskConfig.color}`} />
      </div>
      
      <span className="w-16 px-2 py-0.5 rounded bg-[var(--bg-hover)] text-[var(--fg-muted)] text-center truncate">
        {getSourceLabel(getSourceKey(file.app_name), moduleT)}
      </span>
      
      <div className="flex-1 min-w-0 flex items-center gap-2">
        <File className="w-3.5 h-3.5 text-[var(--fg-faint)] shrink-0" />
        <span className="truncate text-[var(--fg-secondary)]" title={file.path}>{file.path}</span>
      </div>
      
      {/* 风险标签 */}
      <span className={`w-20 px-1.5 py-0.5 rounded text-[0.64rem] font-medium text-center ${riskConfig.bgColor} ${riskConfig.color}`}>
        {getSocialRiskLabel(moduleT, file.risk_level)}
      </span>
      
      {/* 修改时间：时间筛选与排序的判据，展示出来用户才能核对结果（Issue #116） */}
      <span className="w-28 shrink-0 tabular-nums text-[var(--fg-muted)]" title={file.modified_time > 0 ? formatDate(file.modified_time) : undefined}>
        {file.modified_time > 0 ? formatDate(file.modified_time) : moduleT('social.unknownTime')}
      </span>
      <span className={`w-20 text-right font-medium tabular-nums ${isCritical ? 'text-red-600' : 'text-emerald-600'}`}>
        {formatSize(file.size)}
      </span>
      
      <div className="w-16 flex items-center justify-end gap-0.5 shrink-0">
        {/* 两个操作按钮阻止冒泡：点它们只执行自身动作，不触发整行的勾选切换 */}
        <button
          onClick={(event) => { event.stopPropagation(); openInFolder(file.path); }}
          className="p-1.5 hover:bg-[var(--bg-elevated)] rounded transition text-[var(--fg-muted)] hover:text-emerald-600"
          title={t('openInFolder')}
        >
          <FolderOpen className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={(event) => { event.stopPropagation(); openFile(file.path); }}
          className="p-1.5 hover:bg-[var(--bg-elevated)] rounded transition text-[var(--fg-muted)] hover:text-emerald-600"
          title={t('openFile')}
        >
          <ExternalLink className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
});

export default SocialCleanModule;
