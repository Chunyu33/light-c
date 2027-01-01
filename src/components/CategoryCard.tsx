// ============================================================================
// 分类卡片组件 - 支持主题切换
// 使用虚拟列表优化大量文件的渲染性能
// ============================================================================

import { useState, useRef, memo, useCallback, useMemo, useDeferredValue, useEffect } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ChevronDown,
  Folder,
  File,
  AlertTriangle,
  FolderOpen,
  ExternalLink,
  Search,
} from 'lucide-react';
import { openInFolder, openFile, openRecycleBin, openDiskCleanup } from '../api/commands';
import { Checkbox } from './ui/Checkbox';
import { stripWindowsDevicePrefix } from '../utils/searchEngine';
import type { CategorySelectionState } from '../utils/junkSelection';
import type { CategoryScanResult, FileInfo } from '../types';
import { formatSize } from '../utils/format';
import {
  estimateRecycleCleanupSeconds,
  filterRecycleFiles,
  RECYCLE_BULK_WARNING_THRESHOLD,
  type RecycleAgeFilter,
  type RecycleSizeFilter,
} from '../utils/recycleBin';
import { useTranslation } from 'react-i18next';

// 微信风格风险等级样式配置
const getRiskBadgeStyle = (level: number) => {
  switch (level) {
    case 1:
      return 'bg-[var(--brand-green-10)] text-[var(--brand-green)] border-[var(--brand-green-20)]';  // 微信绿 - 安全
    case 2:
      return 'bg-[var(--brand-green-10)] text-[var(--brand-green)] border-[var(--brand-green-20)]';  // 微信绿 - 低风险
    case 3:
      return 'bg-[var(--color-warning)]/10 text-[var(--color-warning)] border-[var(--color-warning)]/20';  // 柔和橙 - 中等
    case 4:
      return 'bg-[var(--color-warning)]/10 text-[var(--color-warning)] border-[var(--color-warning)]/20';  // 柔和橙 - 较高
    default:
      return 'bg-[var(--color-danger)]/10 text-[var(--color-danger)] border-[var(--color-danger)]/20';  // 柔和红 - 高风险
  }
};

const getRiskText = (level: number) => {
  switch (level) {
    case 1: return 'safe';
    case 2: return 'lowRisk';
    case 3: return 'mediumRisk';
    case 4: return 'highRisk';
    default: return 'criticalRisk';
  }
};

interface CategoryCardProps {
  category: CategoryScanResult;
  selectedPaths: Set<string>;
  /** 父层按整类口径算好的勾选展示状态（深度扫描含未加载文件） */
  selectionState: CategorySelectionState;
  onToggleFile: (path: string) => void;
  onToggleCategory: (categoryName: string, files: FileInfo[], selected: boolean) => void;
  onSearchFile: (file: FileInfo) => void;
  hasMore?: boolean;
  onLoadMore?: () => void;
  isLoadingMore?: boolean;
  /** 非空时禁用该分类的勾选，并在展开区顶部展示原因（如：Windows 更新进行中） */
  lockedHint?: string;
  /** 回收站分类专属：点击「永久清空回收站」时把全部回收站条目交给父层确认清理 */
  onEmptyRecycle?: (files: FileInfo[]) => void;
}

/**
 * 分类卡片组件 - 桌面应用风格
 */
export function CategoryCard({
  category,
  selectedPaths,
  selectionState,
  onToggleFile,
  onToggleCategory,
  onSearchFile,
  hasMore = false,
  onLoadMore,
  isLoadingMore = false,
  lockedHint,
  onEmptyRecycle,
}: CategoryCardProps) {
  const { t: commonT } = useTranslation('common');
  const { t } = useTranslation('junkClean');
  const categoryName = t(`categories.${category.category}.name`, { defaultValue: category.display_name });
  const categoryDescription = t(`categories.${category.category}.description`, { defaultValue: category.description });
  const [expanded, setExpanded] = useState(false);
  const parentRef = useRef<HTMLDivElement>(null);

  // ── 回收站专属：筛选与清理前概览 ─────────────────────────────────────────
  // 只在回收站分类启用；其他分类原样展示全部文件，不受筛选状态影响。
  const isRecycleCategory = category.category === 'RecycleBin';
  const [recyclePrefix, setRecyclePrefix] = useState('');
  // 32 万条记录下输入时过滤较重，用延迟值避免每个按键都同步阻塞输入框
  const deferredRecyclePrefix = useDeferredValue(recyclePrefix);
  const [recycleAge, setRecycleAge] = useState<RecycleAgeFilter>('all');
  const [recycleMinSize, setRecycleMinSize] = useState<RecycleSizeFilter>('all');

  const displayedFiles = useMemo(() => {
    if (!isRecycleCategory) return category.files;
    return filterRecycleFiles(category.files, {
      prefix: deferredRecyclePrefix,
      age: recycleAge,
      minSize: recycleMinSize,
    });
  }, [category.files, deferredRecyclePrefix, isRecycleCategory, recycleAge, recycleMinSize]);

  const displayedSize = useMemo(
    () => displayedFiles.reduce((sum, file) => sum + file.size, 0),
    [displayedFiles],
  );

  // 清理前先告诉用户最大的几项是谁，避免为了找大文件硬翻列表。
  // 只维护 3 个槽位而不是全量排序：32 万条时排序会拖慢展开/扫描后的渲染。
  const topRecycleItems = useMemo(() => {
    if (!isRecycleCategory) return [];
    const top: FileInfo[] = [];
    for (const file of category.files) {
      let position = top.findIndex((item) => file.size > item.size);
      if (position === -1) position = top.length;
      if (position >= 3) continue;
      top.splice(position, 0, file);
      if (top.length > 3) top.pop();
    }
    return top;
  }, [category.files, isRecycleCategory]);

  const isBulkRecycle = isRecycleCategory && category.file_count >= RECYCLE_BULK_WARNING_THRESHOLD;
  const recycleEstimateSeconds = estimateRecycleCleanupSeconds(category.file_count);
  const hasRecycleFilter = deferredRecyclePrefix.trim() !== ''
    || recycleAge !== 'all'
    || recycleMinSize !== 'all';

  // 筛选条件变化后列表长度会变，把滚动位置拉回顶部，避免停在旧列表深处看到空白
  useEffect(() => {
    if (parentRef.current) parentRef.current.scrollTop = 0;
  }, [deferredRecyclePrefix, recycleAge, recycleMinSize]);

  const {
    selectedCount,
    selectedSize,
    isAllSelected,
    isPartialSelected,
    wholeSelected,
  } = selectionState;

  // 回收站筛选后，分类头的全选/半选必须按当前可见列表计算，
  // 否则「全选筛选结果」会因为未显示条目没被选中而无法再次取消。
  const displayedSelectedCount = useMemo(() => {
    if (!isRecycleCategory) return selectedCount;
    let count = 0;
    for (const file of displayedFiles) {
      if (selectedPaths.has(file.path)) count += 1;
    }
    return count;
  }, [displayedFiles, isRecycleCategory, selectedCount, selectedPaths]);
  const headerAllSelected = isRecycleCategory
    ? displayedFiles.length > 0 && displayedSelectedCount === displayedFiles.length
    : isAllSelected;
  const headerPartialSelected = isRecycleCategory
    ? displayedSelectedCount > 0 && !headerAllSelected
    : isPartialSelected;

  // 虚拟列表配置
  const virtualizer = useVirtualizer({
    count: displayedFiles.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 44, // 每行高度
    overscan: 10, // 预渲染数量
  });

  // 由系统托管的分类（旧版 Windows 安装）：应用内删不掉，也不该由应用删 ——
  // 删了用户就失去回退旧版本的能力。这里统一拦掉勾选，只保留
  // 「看占用大小 + 引导到系统磁盘清理」两条路径。
  const isSystemManaged = category.system_managed === true;
  // 更新进行中的分类（更新缓存/传递优化）：同样拦掉勾选，只展示原因与已有结果。
  const isLocked = Boolean(lockedHint);
  const selectable = !isSystemManaged && !isLocked;

  const handleCategoryToggle = useCallback(() => {
    if (!selectable) return;
    // 回收站筛选后只勾选/取消当前可见条目；其他分类仍是整类
    onToggleCategory(category.display_name, displayedFiles, !headerAllSelected);
  }, [category.display_name, displayedFiles, headerAllSelected, onToggleCategory, selectable]);

  const handleExpand = useCallback(() => {
    setExpanded(prev => !prev);
  }, []);

  if (category.files.length === 0) return null;

  return (
    <div className="bg-[var(--bg-card)] rounded-2xl overflow-hidden shadow-sm">
      {/* 分类头部 - 增加内边距 */}
      <div
        className="px-5 py-4 cursor-pointer hover:bg-[var(--bg-hover)] transition-colors select-none"
        onClick={handleExpand}
      >
        {/* 多语言分类名称长度不同，允许窄窗口换行，避免风险标签和统计信息互相挤压。 */}
        <div className="flex flex-wrap items-center gap-3 sm:flex-nowrap sm:gap-4">
          {/* 展开图标 */}
          <div className="text-[var(--text-faint)] transition-transform duration-200" style={{ transform: expanded ? 'rotate(0deg)' : 'rotate(-90deg)' }}>
            <ChevronDown className="w-5 h-5" />
          </div>

          {/* 复选框：复用 ui/Checkbox（旧驱动清理同款）；系统托管的分类禁用勾选。
              半选态由组件的 indeterminate 表达，不再自绘"减号"图标；
              input 的 click 已 stopPropagation，不会触发外层卡片的展开/收起 */}
          <Checkbox
            checked={headerAllSelected}
            indeterminate={headerPartialSelected}
            disabled={!selectable}
            onClick={(e) => e.stopPropagation()}
            onChange={handleCategoryToggle}
          />

          {/* 分类图标 - 微信绿 10% 透明度圆角容器 */}
          <div className="w-10 h-10 rounded-xl bg-[var(--brand-green-10)] flex items-center justify-center text-[var(--brand-green)]">
            <Folder className="w-5 h-5" />
          </div>

          {/* 分类信息 */}
          <div className="min-w-[10.0rem] flex-1 sm:min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <span className="text-[1rem] font-bold text-[var(--text-primary)] truncate">
                {categoryName}
              </span>
              <span className={`shrink-0 whitespace-nowrap px-2 py-0.5 text-[0.79rem] font-medium rounded border ${getRiskBadgeStyle(category.risk_level)}`}>
                {commonT(getRiskText(category.risk_level))}
              </span>
            </div>
            <p className="text-[0.93rem] text-[var(--text-muted)] truncate mt-1">{categoryDescription}</p>
          </div>

          {/* 统计信息 - tabular-nums 确保数字稳定 */}
          <div className="ml-auto shrink-0 text-right">
            <p className="text-[1.07rem] font-bold text-[var(--text-primary)] tabular-nums">
              {formatSize(category.total_size)}
            </p>
            <p className="text-[0.93rem] text-[var(--text-muted)] tabular-nums">
              {commonT('fileCount', { count: category.file_count.toLocaleString() })}
              {selectedCount > 0 && (
                <span className="text-[var(--brand-green)] ml-1">
                  {/* 只有真正整类选中（深度分页且无排除项）才提示"包含完整分类"，
                      避免把首屏 500 条全选误报成整类清理。 */}
                  {wholeSelected && hasMore && selectedCount === category.file_count
                    ? commonT('selectedPage', { count: category.files.length.toLocaleString() })
                    : commonT('selectedFiles', { count: selectedCount.toLocaleString(), size: formatSize(selectedSize) })}
                </span>
              )}
            </p>
          </div>
        </div>
      </div>

      {/* 文件列表 - 虚拟滚动。用高度动画包住列表，展开/折叠时不会再硬切。 */}
      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            className="overflow-hidden border-t border-[var(--border-color)]"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
          >
            {/* 回收站：清理前概览（条目数/占用/最大几项/预估耗时）+ 按条件筛选入口 */}
            {isRecycleCategory && (
              <div className="space-y-3 border-b border-[var(--border-muted)] bg-[var(--bg-main)] px-4 py-3">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text-muted)]">
                  <span className="font-medium text-[var(--text-secondary)]">
                    {t('recycle.countSize', {
                      count: category.file_count.toLocaleString(),
                      size: formatSize(category.total_size),
                    })}
                  </span>
                  <span>·</span>
                  <span>
                    {recycleEstimateSeconds < 60
                      ? t('recycle.estimateUnderMinute')
                      : t('recycle.estimateMinutes', {
                          minutes: Math.max(1, Math.round(recycleEstimateSeconds / 60)).toLocaleString(),
                        })}
                  </span>
                </div>

                {topRecycleItems.length > 0 && (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text-muted)]">
                    <span className="shrink-0 text-[var(--text-faint)]">{t('recycle.topItems')}</span>
                    {topRecycleItems.map((item, index) => (
                      <span
                        key={item.path}
                        className="max-w-[15rem] truncate"
                        title={item.original_path ?? item.name}
                      >
                        {index + 1}. {item.name} ({formatSize(item.size)})
                      </span>
                    ))}
                  </div>
                )}

                {isBulkRecycle && (
                  <div className="flex items-start gap-2 rounded-lg border border-[var(--color-warning)]/25 bg-[var(--color-warning)]/10 px-3 py-2 text-xs text-[var(--color-warning)]">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      {t('recycle.bulkWarning', {
                        count: category.file_count.toLocaleString(),
                        size: formatSize(category.total_size),
                      })}
                    </span>
                  </div>
                )}

                <div className="grid gap-2 sm:grid-cols-3">
                  <input
                    type="text"
                    value={recyclePrefix}
                    onChange={(event) => setRecyclePrefix(event.target.value)}
                    placeholder={t('recycleFilter.prefixPlaceholder')}
                    aria-label={t('recycleFilter.prefixLabel')}
                    className="w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] outline-none transition-colors placeholder:text-[var(--text-faint)] focus:border-[var(--brand-green)]"
                  />
                  <select
                    value={recycleAge}
                    onChange={(event) => setRecycleAge(event.target.value as RecycleAgeFilter)}
                    aria-label={t('recycleFilter.timeLabel')}
                    className="w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--brand-green)]"
                  >
                    <option value="all">{t('recycleFilter.timeAll')}</option>
                    <option value="7d">{t('recycleFilter.time7d')}</option>
                    <option value="30d">{t('recycleFilter.time30d')}</option>
                    <option value="older">{t('recycleFilter.timeOlder')}</option>
                  </select>
                  <select
                    value={recycleMinSize}
                    onChange={(event) => setRecycleMinSize(event.target.value as RecycleSizeFilter)}
                    aria-label={t('recycleFilter.sizeLabel')}
                    className="w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--brand-green)]"
                  >
                    <option value="all">{t('recycleFilter.sizeAll')}</option>
                    <option value="10m">{t('recycleFilter.size10m')}</option>
                    <option value="100m">{t('recycleFilter.size100m')}</option>
                    <option value="1g">{t('recycleFilter.size1g')}</option>
                  </select>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
                  <span className="tabular-nums">
                    {t('recycleFilter.result', {
                      count: displayedFiles.length.toLocaleString(),
                      size: formatSize(displayedSize),
                    })}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {hasRecycleFilter && (
                      <button
                        type="button"
                        onClick={() => {
                          setRecyclePrefix('');
                          setRecycleAge('all');
                          setRecycleMinSize('all');
                        }}
                        className="rounded-full border border-[var(--border-default)] px-3 py-1 text-[0.79rem] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        {t('recycleFilter.reset')}
                      </button>
                    )}
                    {onEmptyRecycle && (
                      <button
                        type="button"
                        onClick={() => onEmptyRecycle(category.files)}
                        className="rounded-full border border-[var(--color-danger)]/40 px-3 py-1 text-[0.79rem] font-medium text-[var(--color-danger)] transition-colors hover:bg-[var(--color-danger)]/10"
                      >
                        {t('recycle.emptyAll')}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* 系统托管的分类：不给删除入口，改为引导系统磁盘清理。
                这类目录应用内删不掉（权限/占用），而且删掉会让用户失去回退旧版本的能力，
                所以规范做法是交给 Windows 自带的磁盘清理。 */}
            {isSystemManaged ? (
              <div className="px-5 py-2.5 bg-[var(--color-warning)]/10 border-b border-[var(--color-warning)]/20 flex flex-wrap items-center gap-2 text-[0.93rem] text-[var(--color-warning)]">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span className="flex-1 min-w-[12em]">{commonT('systemManagedHint')}</span>
                <button
                  onClick={() => openDiskCleanup()}
                  className="shrink-0 px-2.5 py-1 rounded-lg border border-[var(--color-warning)]/40 hover:bg-[var(--color-warning)]/15 transition text-[0.86rem] font-medium"
                >
                  {commonT('openDiskCleanup')}
                </button>
              </div>
            ) : isLocked ? (
              // 更新进行中：禁用勾选并说明原因，等更新结束后重新扫描再清理。
              <div className="px-5 py-2.5 bg-[var(--color-warning)]/10 border-b border-[var(--color-warning)]/20 flex items-center gap-2 text-[0.93rem] text-[var(--color-warning)]">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{lockedHint}</span>
              </div>
            ) : category.risk_level >= 3 && (
              <div className="px-5 py-2.5 bg-[var(--color-warning)]/10 border-b border-[var(--color-warning)]/20 flex items-center gap-2 text-[0.93rem] text-[var(--color-warning)]">
                <AlertTriangle className="w-4 h-4" />
                <span>{commonT('highRiskWarning')}</span>
              </div>
            )}

            {/* 虚拟列表容器：回收站筛选无匹配时给明确空态，不展示一片空白 */}
            {displayedFiles.length === 0 && isRecycleCategory ? (
              <div className="flex h-32 items-center justify-center px-4 text-center text-xs text-[var(--text-faint)]">
                {t('recycleFilter.noMatch')}
              </div>
            ) : (
              <div ref={parentRef} className="h-64 overflow-auto bg-[var(--bg-main)]">
                <div style={{ height: `${virtualizer.getTotalSize()}px`, width: '100%', position: 'relative' }}>
                  {virtualizer.getVirtualItems().map((virtualRow) => {
                    const file = displayedFiles[virtualRow.index];
                    const isSelected = selectedPaths.has(file.path);
                    return (
                        <VirtualFileItem
                          key={file.path}
                          file={file}
                          selected={isSelected}
                          selectable={selectable}
                          onToggle={() => onToggleFile(file.path)}
                          onSearch={() => onSearchFile(file)}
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
              </div>
            )}
            {hasMore && onLoadMore && (
              <div className="px-5 py-2.5 border-t border-[var(--border-color)] flex justify-center">
                <button
                  onClick={onLoadMore}
                  disabled={isLoadingMore}
                  className="text-xs text-[var(--brand-green)] hover:text-[var(--brand-green-hover)] disabled:text-[var(--text-faint)] transition"
                >
                  {isLoadingMore ? commonT('loading') : commonT('loadMore', { shown: category.files.length.toLocaleString(), total: category.file_count.toLocaleString() })}
                </button>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ============================================================================
// 虚拟文件项组件 - 使用memo优化
// ============================================================================
interface VirtualFileItemProps {
  file: FileInfo;
  selected: boolean;
  /** 该项是否可勾选。系统托管的分类整片不可选，行也不显示可点光标。 */
  selectable?: boolean;
  onToggle: () => void;
  onSearch: () => void;
  style: React.CSSProperties;
}

const VirtualFileItem = memo(function VirtualFileItem({ file, selected, selectable = true, onToggle, onSearch, style }: VirtualFileItemProps) {
  const { t } = useTranslation('common');
  // 回收站的真实删除路径是隐藏的 $R 文件，界面展示元数据中的原始文件名，避免与 Explorer 看到的内容脱节。
  const displayPath = file.category === 'RecycleBin'
    ? file.name
    : stripWindowsDevicePrefix(file.path);
  const displayTitle = file.category === 'RecycleBin' && file.original_path
    ? t('originalLocation', { path: stripWindowsDevicePrefix(file.original_path) })
    : displayPath;

  return (
    <div
      style={style}
      className={`px-5 flex items-center gap-4 transition-colors
        ${selectable ? 'cursor-pointer' : 'cursor-default'}
        ${selected ? 'bg-[var(--brand-green-10)]' : 'hover:bg-[var(--bg-hover)]'}`}
      onClick={() => { if (selectable) onToggle(); }}
    >
      {/* 复选框：复用 ui/Checkbox（旧驱动清理同款）。点击切换仍由整行统一处理，
          组件 input 的 click 会 stopPropagation，不会双重勾选 */}
      <Checkbox
        checked={selected}
        disabled={!selectable}
        onClick={(e) => e.stopPropagation()}
        onChange={onToggle}
      />

      {/* 文件图标 */}
      <div className="text-[var(--text-faint)]">
        {file.is_dir ? <Folder className="w-4 h-4" /> : <File className="w-4 h-4" />}
      </div>

      {/* 文件路径 */}
      <div className="flex-1 min-w-0">
        <p className="text-[0.93rem] text-[var(--text-secondary)] truncate" title={displayTitle}>
          {displayPath}
        </p>
      </div>

      {/* 文件大小 */}
      <div className="text-[0.93rem] text-[var(--text-muted)] tabular-nums">
        {formatSize(file.size)}
      </div>

      {/* 操作按钮 */}
      <div className="flex items-center gap-1 shrink-0">
        <button
          onClick={(e) => {
            e.stopPropagation();
            onSearch();
          }}
          className="p-1.5 hover:bg-[var(--bg-active)] rounded-lg transition text-[var(--text-muted)] hover:text-[var(--brand-green)]"
          title={t('searchDeletionAdvice')}
        >
          <Search className="w-4 h-4" />
        </button>
        <button
          onClick={(e) => {
            e.stopPropagation();
            if (file.category === 'RecycleBin') {
              openRecycleBin();
            } else {
              openInFolder(file.path);
            }
          }}
          className="p-1.5 hover:bg-[var(--bg-active)] rounded-lg transition text-[var(--text-muted)] hover:text-[var(--brand-green)]"
          title={file.category === 'RecycleBin' ? t('openRecycleBin') : t('openInFolder')}
        >
          <FolderOpen className="w-4 h-4" />
        </button>
        <button
          onClick={(e) => {
            e.stopPropagation();
            if (file.category === 'RecycleBin') {
              openRecycleBin();
            } else {
              openFile(file.path);
            }
          }}
          className="p-1.5 hover:bg-[var(--bg-active)] rounded-lg transition text-[var(--text-muted)] hover:text-[var(--brand-green)]"
          title={file.category === 'RecycleBin' ? t('openRecycleBin') : t('openFile')}
        >
          <ExternalLink className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
});
