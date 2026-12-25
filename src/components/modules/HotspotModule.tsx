import { useAiModuleBridge } from '../ai/useAiModuleBridge';
import { AiAskButton } from '../ai/AiAskButton';
import { buildItemQuestion } from '../ai/aiQuestions';
// ============================================================================
// 大目录分析模块
// 深度分析 AppData 目录，定位占用空间的元凶
// ============================================================================

import { useState, useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../../i18n';
import { createPortal } from 'react-dom';
import { Flame, FolderOpen, Clock, HardDrive, ChevronDown, ChevronRight, Search, ShieldAlert, Shield, Eye, Info, Trash2, X } from 'lucide-react';
import { ScanTimingPopover, type TimingGroup } from '../ScanTimingPopover';
import { AdminRequiredHint } from '../AdminRequiredHint';
import { ModuleScanProgress } from '../ModuleScanProgress';
import { StopScanButton } from '../ui/StopScanButton';
import { Switch } from '../ui/Switch';
import { listen } from '@tauri-apps/api/event';
import { AccordionContent, ModuleCard } from '../ModuleCard';
import { ConfirmDialog } from '../ConfirmDialog';
import { EmptyState } from '../EmptyState';
import {
  defaultDriveLetter,
  DriveSelect,
  driveDisplayName,
  normalizeDriveLetter,
  useLocalDrives,
} from '../ui/DriveSelect';
import { useToast } from '../Toast';
import { useModuleDashboard, useSettings } from '../../contexts';
import { scanHotspot, cancelHotspotScan, openInFolder, cleanupDirectoryContents, pickFolderDialog, type HotspotScanResult, type HotspotEntry, type HotspotScanProgress } from '../../api/commands';
import { formatSize } from '../../utils/format';
import { openSearchUrl } from '../../utils/searchEngine';
import { DrillDownModal } from './DrillDownModal';
import type { ModuleRenderProps } from './moduleProps';

// ============================================================================
// 工具函数
// ============================================================================

/**
 * 格式化时间戳为 YYYY-MM-DD HH:mm
 */
function formatDateTime(timestamp: number): string {
  if (!timestamp) return '-';
  // MFT 引擎返回 Unix 秒，常规遍历返回毫秒；这里做兼容，避免秒级时间戳被解析到 1970 年。
  const normalizedTimestamp = timestamp < 10_000_000_000 ? timestamp * 1000 : timestamp;
  const date = new Date(normalizedTimestamp);
  if (Number.isNaN(date.getTime())) return '-';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

/**
 * 中间省略长路径
 * 例如: C:\Users\xxx\AppData\Local\VeryLongFolderName -> C:\Users\...\VeryLongFolderName
 */
function middleEllipsis(path: string, maxLength: number = 45): string {
  if (path.length <= maxLength) return path;
  
  const parts = path.split('\\');
  if (parts.length <= 3) {
    // 路径太短，直接截断
    return path.slice(0, maxLength - 3) + '...';
  }
  
  // 保留前两部分和最后一部分
  const start = parts.slice(0, 2).join('\\');
  const end = parts[parts.length - 1];
  
  // 如果结尾部分太长，也需要截断
  const availableForEnd = maxLength - start.length - 5; // 5 = "\\...\\".length
  const truncatedEnd = end.length > availableForEnd 
    ? end.slice(0, availableForEnd - 3) + '...'
    : end;
  
  return `${start}\\...\\${truncatedEnd}`;
}

function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return '0.0s';
  return `${(ms / 1000).toFixed(1)}s`;
}

/** 取路径最后一段作为目录显示名（用于路径胶囊与描述后缀）。 */
function folderDisplayName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || path;
}

/** 取 Windows 绝对路径的盘符（如 D:\Games → D:）；无法识别时返回空串。 */
function driveLetterFromPath(path: string): string {
  return /^[a-zA-Z]:/.test(path) ? `${path[0].toUpperCase()}:` : '';
}

function getProgressStageLabel(stage?: string): string {
  // 传空盘符做兜底：阶段文案里若带 {{drive}} 占位符，缺参数时会被替换成空串，
  // 而不是把 "{{drive}}" 原样显示出来。热点扫描的进度事件不带盘符，实际用不到该占位符。
  return i18n.t(`scanStages.${stage || 'scanning'}`, {
    ns: 'common',
    drive: '',
    defaultValue: i18n.t('scanStages.scanning', { ns: 'common' }),
  });
}

/**
 * 获取父目录类型的显示颜色
 */
function getParentTypeColor(type: string): string {
  switch (type) {
    case 'Local':
      return 'status-chip text-blue-500';
    case 'Roaming':
      return 'status-chip text-purple-500';
    case 'LocalLow':
      return 'status-chip text-orange-500';
    case 'Windows':
      return 'status-chip text-red-500';
    case 'Program Files':
    case 'Program Files (x86)':
      return 'status-chip text-amber-500';
    case 'Users':
      return 'status-chip text-cyan-500';
    case 'System':
      return 'status-chip text-rose-500';
    default:
      return 'status-chip text-gray-500';
  }
}

/**
 * 在热区结果里按路径找条目（递归整棵树，含子目录）。
 *
 * 中文说明：read_items 只列出顶级条目，但模型常会顺着上一条详情里的子目录路径继续追问，
 * 而子目录数据本来就在内存里（后端对超大目录做了智能下钻），所以必须递归找。
 * 命中判据取"路径前缀最长"的那一条：它同时覆盖精确相等，也能兜住模型把行尾的大小、
 * 文件数说明一起当成路径带过来的情况；取最长是为了避免认成更上层的祖先目录。
 */
function findHotspotEntry(entries: HotspotEntry[], wanted: string): HotspotEntry | null {
  let best: HotspotEntry | null = null;
  for (const entry of entries) {
    if (wanted.startsWith(entry.path) && (!best || entry.path.length > best.path.length)) {
      best = entry;
    }
    const matched = findHotspotEntry(entry.children ?? [], wanted);
    if (matched && (!best || matched.path.length > best.path.length)) best = matched;
  }
  return best;
}

/**
 * 把一条热区目录渲染成给模型看的详情文本。
 *
 * 中文说明：只吐内存里已有的字段 —— 这些数字界面上本来就展示，模型照着念不会和用户
 * 看到的不一致。子目录一条不落地列出：后端只对超大目录做智能下钻，每层本来就只给
 * 几个，再截断就把"哪个子目录最占地方"这个用户最常问的答案切掉了。
 */
function buildHotspotEntryDetail(entry: HotspotEntry): string {
  const flags = [
    entry.is_cache ? '缓存目录' : '',
    entry.is_program ? '程序目录' : '',
    entry.is_protected ? '系统保护目录' : '',
  ].filter(Boolean);

  const lines = [
    `路径：${entry.path}`,
    `大小：${formatSize(entry.total_size)}（${entry.file_count} 个文件）`,
    `最后修改：${formatDateTime(entry.last_modified)}`,
    `所在位置类型：${entry.parent_type}`,
    `属性：${flags.length > 0 ? flags.join('、') : '无特殊属性'}`,
    `是否可安全清理：${entry.is_safe_to_clean ? '是' : '否'}`,
  ];

  const children = [...(entry.children ?? [])].sort((left, right) => right.total_size - left.total_size);
  if (children.length > 0) {
    lines.push(
      '',
      '其中占用最大的子目录：',
      ...children.map(
        (child) => `- ${child.path}  ${formatSize(child.total_size)}（${child.file_count} 个文件）`,
      ),
    );
  } else {
    // ⚠️ "没有子目录"必须**说出来**。不说的话模型会以为"还没读到"，
    // 于是反复调用 read_items 去要同一份数据，直到轮次用尽、一句结论都没有（实测踩过）。
    lines.push(
      '',
      '子目录：无（这一层已经到底了）。',
      '说明：后端只对超大目录做智能下钻；要看到这个目录里**具体是哪些文件**，需要在界面上点开它。',
    );
  }

  return lines.join('\n');
}

// ============================================================================
// 大目录分析条目组件
// ============================================================================

interface HotspotItemProps {
  entry: HotspotEntry;
  rank: number;
  maxSize: number;
  isFullScan: boolean; // 是否为深度扫描模式
  onOpenFolder: (path: string) => void;
  onCleanup: (entry: HotspotEntry) => void;
  onSearch: (path: string) => void;
  /** 父目录名称（用于路径简写展示） */
  parentName?: string;
  /** 是否为子目录（下钻结果） */
  isChild?: boolean;
  /** 当前在树中的绝对深度（0=顶级） */
  treeDepth?: number;
  /** 下钻回调：点击后进入 drilldown 模式 */
  onDrillDown?: (path: string) => void;
}

function HotspotItem({ entry, rank, maxSize, isFullScan, onOpenFolder, onCleanup, onSearch, parentName, isChild, treeDepth = 0, onDrillDown }: HotspotItemProps) {
  const { t: moduleT } = useTranslation('modules');
  const { settings } = useSettings();
  // 子目录默认折叠：一次扫描可能带出上百行，默认全展开会让用户先看到一大片层级噪音。
  // 这里按行各自记录展开状态（手风琴是过渡形式，不是"同时只允许一行展开"），用户自己控制看哪一支。
  const [isChildrenExpanded, setIsChildrenExpanded] = useState(false);
  // 根据用户设置的展示深度动态控制树形展开层数：treeDepth 0 为顶级，settings.hotspotDepth 限制最多展示层数
  const maxTreeDepth = settings.hotspotDepth;
  // 是否还有可展开的下一层：到达深度上限后改由下钻弹窗承接
  const hasNestedChildren = treeDepth < maxTreeDepth - 1 && Boolean(entry.children?.length);
  // 计算占比条宽度
  const percentage = maxSize > 0 ? (entry.total_size / maxSize) * 100 : 0;
  
  // 【安全措施】深度扫描模式下，或者 is_safe_to_clean 为 false 时，禁用清理按钮
  const canCleanup = !isFullScan && entry.is_safe_to_clean && entry.is_cache && !entry.is_program && !entry.is_protected;
  
  // 生成路径简写：父目录 > 子目录
  const displayName = parentName ? `${parentName} > ${entry.name}` : entry.name;
  
  // 树形结构渐进缩进：每层递进 24px，随用户设置的深度动态调整上限
  const indentStyle = treeDepth > 0
    ? { paddingLeft: `${Math.min(treeDepth, maxTreeDepth) * 24}px`, borderLeft: '2px solid var(--border-color)' }
    : {};

  const toggleChildren = () => setIsChildrenExpanded((current) => !current);

  /**
   * 判断点击是否落在行内的按钮上。
   * 右侧下钻/清理/搜索/打开各自已有独立行为，整行点击不能把它们吞掉，
   * 否则会出现"点清理却只展开列表"这类误操作；子行里的按钮冒泡到父行时同样要放行。
   * 只匹配 button/a/表单控件，不匹配 [role="button"]：行自身为了键盘可达也带 role="button"，
   * 把它算进来会导致整行点击反而被判定成"点在按钮上"而失效。
   */
  const isInteractiveTarget = (target: EventTarget | null) => (
    target instanceof Element
    && Boolean(target.closest('button, a, input, select, textarea'))
  );

  /** 整行点击展开/折叠：只对有下级的行生效，没有下级时保持纯展示，不产生误导性的可点观感。 */
  const handleRowClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!hasNestedChildren || isInteractiveTarget(event.target)) return;
    // 用户正在选中路径文本时不触发折叠，避免复制路径时列表突然收起。
    // 注意顺序：按钮先放行，否则"选中文字后点按钮"会因为选中态而点不动按钮。
    if (window.getSelection()?.toString()) return;
    toggleChildren();
  };

  /** 键盘可达：Enter / Space 等价于点击整行 */
  const handleRowKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!hasNestedChildren || event.target !== event.currentTarget) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    toggleChildren();
  };

  return (
    <div style={indentStyle}>
      <div
        onClick={handleRowClick}
        onKeyDown={handleRowKeyDown}
        role={hasNestedChildren ? 'button' : undefined}
        tabIndex={hasNestedChildren ? 0 : undefined}
        aria-expanded={hasNestedChildren ? isChildrenExpanded : undefined}
        title={hasNestedChildren ? moduleT(isChildrenExpanded ? 'hotspot.collapseChildren' : 'hotspot.expandChildren') : undefined}
        className={`group relative bg-[var(--bg-main)] rounded-xl p-3 hover:bg-[var(--bg-hover)] transition-colors ${
          hasNestedChildren ? 'cursor-pointer' : ''
        } ${
        entry.is_protected ? 'border border-[var(--hotspot-danger-border)]' : ''
      } ${isChild ? 'bg-opacity-50' : ''}`}>
      {/* 占比背景条。危险目录用 `--hotspot-danger-fill`（主题变量，明暗各一份）——
          不要用 `bg-red-100 dark:…`：本项目没启用 dark 变体，深色下会命中浅色的红 ✗ */}
      <div 
        className={`absolute inset-0 rounded-xl opacity-50 transition-all ${
          entry.is_protected ? 'bg-[var(--hotspot-danger-fill)]' : 'bg-[var(--brand-green-10)]'
        }`}
        style={{ width: `${percentage}%` }}
      />
      
      <div className="relative flex items-center gap-3">
        {/* 展开/折叠指示：整行都可点击，这里只承担"有下级/已展开"的视觉提示。
            去掉 click 处理，避免和整行点击叠加成一次点击切换两次。 */}
        {hasNestedChildren && (
          <span
            className="flex-shrink-0 flex items-center gap-1 px-1.5 py-1 rounded-lg text-[var(--text-muted)]"
            aria-hidden="true"
          >
            <ChevronRight className={`w-3.5 h-3.5 transition-transform duration-300 ${isChildrenExpanded ? 'rotate-90' : ''}`} />
            {!isChildrenExpanded && (
              <span className="text-[0.71rem] tabular-nums">{entry.children.length}</span>
            )}
          </span>
        )}

        {/* 文件夹徽标：用文件夹作为主视觉，序号作为角标，避免纯序号块和树线抢视觉焦点。 */}
        <div className="flex-shrink-0 relative w-10 h-9 flex items-center justify-center">
          <div className={`relative w-9 h-7 rounded-md shadow-sm ${
            entry.is_protected
              ? 'bg-red-400'
              : rank <= 3
                ? 'bg-amber-400'
                : 'bg-amber-300'
          }`}>
            <div className={`absolute -top-1 left-1.5 h-2.5 w-4 rounded-t-md ${
              entry.is_protected
                ? 'bg-red-300'
                : rank <= 3
                  ? 'bg-amber-300'
                  : 'bg-amber-200'
            }`} />
            <div className="absolute inset-x-0 bottom-0 h-5 rounded-md bg-gradient-to-b from-yellow-300 to-amber-500" />
          </div>
          <span className={`absolute -right-0.5 -bottom-0.5 min-w-5 h-5 px-1 rounded-full flex items-center justify-center text-[0.71rem] font-bold shadow-sm ${
            entry.is_protected ? 'bg-red-500 text-white' : 'bg-[var(--brand-green)] text-white'
          }`}>
            {rank}
          </span>
        </div>
        
        {/* 文件夹信息 */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-medium text-sm text-[var(--text-primary)] truncate">
              {isChild ? displayName : entry.name}
            </span>
            {/* 下钻深度指示器 */}
            {entry.depth > 0 && (
              <span className="flex-shrink-0 text-[0.71rem] px-1.5 py-0.5 rounded status-chip text-purple-500">
                L{entry.depth}
              </span>
            )}
            <span className={`flex-shrink-0 text-[0.71rem] px-1.5 py-0.5 rounded ${getParentTypeColor(entry.parent_type)}`}>
              {entry.parent_type}
            </span>
            {/* 系统保护目录标签 - 深度扫描时显示 */}
            {entry.is_protected && (
              <span className="flex-shrink-0 flex items-center gap-0.5 text-[0.71rem] px-1.5 py-0.5 rounded status-chip text-red-500">
                <Shield className="w-3 h-3" />
                {moduleT('hotspot.systemProtected')}
              </span>
            )}
            {/* 程序目录标签 - 红色警告，禁止删除 */}
            {entry.is_program && !entry.is_protected && (
              <span className="flex-shrink-0 flex items-center gap-0.5 text-[0.71rem] px-1.5 py-0.5 rounded status-chip text-red-500">
                <ShieldAlert className="w-3 h-3" />
                {moduleT('hotspot.systemProgram')}
              </span>
            )}
            {/* 缓存目录标签 - 建议清理（仅非深度扫描模式显示） */}
            {entry.is_cache && !entry.is_program && !entry.is_protected && !isFullScan && (
              <span className="flex-shrink-0 flex items-center gap-0.5 text-[0.71rem] px-1.5 py-0.5 rounded status-chip text-orange-500">
                <Trash2 className="w-3 h-3" />
                {moduleT('hotspot.temporaryCache')}
              </span>
            )}
            {/* 深度扫描只读提示 */}
            {isFullScan && !entry.is_protected && (
              <span className="flex-shrink-0 flex items-center gap-0.5 text-[0.71rem] px-1.5 py-0.5 rounded status-chip text-blue-500">
                <Eye className="w-3 h-3" />
                {moduleT('hotspot.viewOnly')}
              </span>
            )}
          </div>
          <div 
            className="text-xs text-[var(--text-muted)] mt-0.5 truncate"
            title={entry.path}
          >
            {middleEllipsis(entry.path)}
          </div>
        </div>
        
        {/* 统计信息 */}
        <div className="flex-shrink-0 flex items-center gap-4 text-xs">
          {/* 文件数 */}
          <div className="hidden sm:flex items-center gap-1 text-[var(--text-muted)]">
            <HardDrive className="w-3 h-3" />
            <span>{moduleT('hotspot.fileCount', { count: entry.file_count.toLocaleString() })}</span>
          </div>
          
          {/* 最后修改时间 */}
          <div className="hidden md:flex items-center gap-1 text-[var(--text-muted)]">
            <Clock className="w-3 h-3" />
            <span>{formatDateTime(entry.last_modified)}</span>
          </div>
          
          {/* 大小 */}
          <div className={`font-semibold min-w-[5.0rem] text-right ${
            entry.is_protected ? 'text-red-500' : 'text-[var(--brand-green)]'
          }`}>
            {formatSize(entry.total_size)}
          </div>
          
          {/* 操作按钮组 */}
          <div className="flex items-center gap-1">
            {/* 下钻按钮 — 始终显示，已展示3个子节点时用户可能还想继续探索 */}
            {onDrillDown && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onDrillDown(entry.path);
                }}
                className="p-1.5 rounded-lg hover:bg-[var(--brand-green-10)] text-[var(--brand-green)] transition-all"
                title={moduleT('drillDown.expand')}
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            )}

            {/* 清理按钮 - 仅在非深度扫描模式且可清理时显示 */}
            {canCleanup && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onCleanup(entry);
                }}
                className="p-1.5 rounded-lg hover:bg-[var(--hotspot-danger-fill)] text-[var(--color-warning)] transition-all"
                title={moduleT('drillDown.cleanup')}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
            
            {/* 搜索按钮 - 搜索该文件夹是否可以删除 全路径用.path，文件夹名称用.name */}
            <button
              onClick={(e) => {
                e.stopPropagation();
                onSearch(entry.path);
              }}
              className="p-1.5 rounded-lg hover:bg-[var(--bg-card)] text-[var(--text-muted)] hover:text-blue-500 transition-all"
              title={moduleT('drillDown.search')}
            >
              <Search className="w-4 h-4" />
            </button>
            {/* 快捷提问：与大目录分析里的搜索按钮同级，行为保持一致 */}
            <AiAskButton
              question={buildItemQuestion(entry.path, 'folder')}
              className="inline-flex h-7 w-7 items-center justify-center"
            />
            
            {/* 打开文件夹按钮 */}
            <button
              onClick={(e) => {
                e.stopPropagation();
                onOpenFolder(entry.path);
              }}
              className="p-1.5 rounded-lg hover:bg-[var(--bg-card)] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-all"
              title={moduleT('drillDown.open')}
            >
              <FolderOpen className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
      </div>
      
      {/* 递归渲染子目录 — 默认折叠，展开时用手风琴过渡；最多展示 maxTreeDepth 层树形结构 */}
      {hasNestedChildren && (
        // 缩进与树线放在动画容器外层：AccordionContent 需要 overflow:hidden，
        // 若边框和左内边距放在里面会被裁掉。
        <div
          className="mt-1"
          style={{ paddingLeft: `${Math.min(treeDepth + 1, maxTreeDepth) * 24}px`, borderLeft: '2px solid var(--border-color)' }}
        >
          <AccordionContent expanded={isChildrenExpanded}>
            <div className="space-y-1 pt-1">
              {entry.children.map((child, idx) => (
                <HotspotItem
                  key={child.path}
                  entry={child}
                  rank={idx + 1}
                  maxSize={entry.total_size}
                  isFullScan={isFullScan}
                  onOpenFolder={onOpenFolder}
                  onCleanup={onCleanup}
                  onSearch={onSearch}
                  parentName={entry.name}
                  isChild={true}
                  treeDepth={treeDepth + 1}
                  onDrillDown={onDrillDown}
                />
              ))}
            </div>
          </AccordionContent>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 主组件
// ============================================================================

export function HotspotModule({ isPageActive = true }: ModuleRenderProps) {
  const { t: navT } = useTranslation('nav');
  const { t } = useTranslation('common');
  const { t: moduleT } = useTranslation('modules');
  const { moduleState, updateModuleState, oneClickScanTrigger, stopScanTrigger } = useModuleDashboard('hotspot');
  const { showToast } = useToast();
  const { settings } = useSettings();
  const { drives } = useLocalDrives();

  const lastScanTriggerRef = useRef(0);
  const scanningRef = useRef(false);
  const cancelRequestedRef = useRef(false);
  const scanRunIdRef = useRef(0);

  // 本地状态
  const [scanResult, setScanResult] = useState<HotspotScanResult | null>(null);
  // 接入 AI 助手（**只读**：大目录分析只做分析，不提供删除动作）。
  useAiModuleBridge('hotspot', {
    // 只读读取：让助手能"往下看"到底有哪些条目（一次一页，由模型决定要不要继续）。
    readItems: (targetId, offset, limit) => {
      const all = scanResult?.entries ?? [];
      // ⚠️ **必须认 targetId**：用户问的是"这个文件夹里有什么"，
      // 只回顶层列表等于没回答，模型会反复调用去要同一份东西，直到轮次用尽、
      // 一句结论都没有（实测踩过）。给了 targetId 就读那一条的**子目录**。
      const wanted = targetId.trim();
      const list = wanted ? (findHotspotEntry(all, wanted)?.children ?? []) : all;
      if (list.length === 0) {
        if (!wanted) return null;
        // 说清"这儿没有下一层"，否则模型会一直要
        return {
          total: 0,
          lines: [
            `（「${wanted}」下没有可继续下钻的子目录）`,
            '后端只对超大目录做智能下钻；要看这个目录里具体是哪些文件，需要在界面上点开它。',
          ],
        };
      }
      return {
        total: list.length,
        lines: list.slice(offset, offset + limit).map(
          (item) => `${item.path}  ${formatSize(item.total_size)}  （${item.file_count} 个文件）`,
        ),
      };
    },
    // 只读：单条详情。itemId 就是 read_items 里行首那个完整路径 ——
    // 找不到时返回 null，让公共层统一说明"没有读到内容"，不在这里编理由。
    readItemDetail: (itemId) => {
      const wanted = itemId.trim();
      if (!wanted) return null;
      const entry = findHotspotEntry(scanResult?.entries ?? [], wanted);
      return entry ? buildHotspotEntryDetail(entry) : null;
    },
    summary: () => {
      if (!scanResult) return null;
      return [
        scanResult.scan_root ? `扫描目录：${scanResult.scan_root}。` : '',
        `已递归扫描 ${scanResult.total_folders_scanned} 个目录，累计 ${formatSize(scanResult.scanned_total_size)}。`,
        scanResult.is_full_scan
          ? customDir && scanResult.scan_root === customDir
            ? '这是自选目录的完整分析结果（只读）。'
            : '这是深度扫描结果。'
          : '当前是限量扫描，只覆盖了部分目录。',
      ].join('');
    },
  });

  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  // 深度扫描开关状态
  const [fullScanEnabled, setFullScanEnabled] = useState(false);
  const [selectedDriveLetter, setSelectedDriveLetter] = useState('C:');
  // 用户自选的分析目录；为 null 时按盘符（深度）/ AppData（快速）模式扫描
  const [customDir, setCustomDir] = useState<string | null>(null);
  // 清理确认对话框状态
  const [cleanupTarget, setCleanupTarget] = useState<HotspotEntry | null>(null);
  const [isCleaning, setIsCleaning] = useState(false);

  // ====== 扫描进度状态（仅深度扫描时有效） ======
  const [progressLogs, setProgressLogs] = useState<HotspotScanProgress[]>([]);

  // ====== 下钻模态框状态 ======
  /** 选中的路径：非空时弹出 DrillDownModal */
  const [selectedPath, setSelectedPath] = useState<string | null>(null);

  // 是否展开
  const selectedDrive = drives.find((drive) => drive.drive_letter === selectedDriveLetter) ?? null;
  const selectedDriveLabel = driveDisplayName(selectedDriveLetter);
  // 自定义目录时按目录所在盘判断引擎/文件系统提示；否则跟随所选盘符
  const targetDriveLetter = customDir ? driveLetterFromPath(customDir) : selectedDriveLetter;
  const targetDrive = drives.find((drive) => drive.drive_letter === targetDriveLetter) ?? null;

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

  /** 点击下钻按钮 → 打开模态框 */
  const handleDrillDown = useCallback((targetPath: string) => {
    setSelectedPath(targetPath);
  }, []);

  /** 模态框内发生清理后的同步回调 → 重新扫描主列表 */
  const handleModalCleanupDone = useCallback(() => {
    // 延迟触发重新扫描，避免与模态框关闭动画冲突
    setTimeout(() => {
      handleScanRef.current?.();
    }, 100);
  }, []);

  // 使用 ref 打破 handleScan ↔ handleModalCleanupDone 的循环依赖
  const handleScanRef = useRef<(() => void) | null>(null);

  // ====== 监听扫描进度事件 ======
  useEffect(() => {
    let unlistenProgress: (() => void) | null = null;
    let unlistenCancelled: (() => void) | null = null;

    const setupListeners = async () => {
      unlistenProgress = await listen<HotspotScanProgress>('hotspot-scan:progress', (event) => {
        const progress = event.payload;
        setProgressLogs((prev) => {
          const last = prev[prev.length - 1];
          // 相同阶段只保留最新一条，避免 MFT 每 10k 条刷屏导致前端日志噪音过大。
          if (last?.stage === progress.stage) {
            return [...prev.slice(0, -1), progress].slice(-6);
          }
          return [...prev, progress].slice(-6);
        });
      });
      unlistenCancelled = await listen('hotspot-scan:cancelled', () => {
        // 扫描被取消，UI 由 handleScan 的 catch/finally 处理
      });
    };

    setupListeners();

    return () => {
      if (unlistenProgress) unlistenProgress();
      if (unlistenCancelled) unlistenCancelled();
    };
  }, []);

  // 执行扫描
  const handleScan = useCallback(async () => {
    if (scanningRef.current) return;
    // 盘符深度模式且选了非 NTFS 分区才阻断；自定义目录由后端按目录所在盘决定 MFT/walkdir（可降级）。
    if (!customDir && fullScanEnabled && selectedDrive && !selectedDrive.is_ntfs) {
      const message = moduleT('hotspotExtra.ntfsError', { drive: selectedDriveLabel, fileSystem: selectedDrive.file_system || moduleT('hotspotExtra.unknownFileSystem') });
      setError(message);
      updateModuleState('hotspot', { status: 'error', error: message });
      return;
    }
    scanningRef.current = true;
    cancelRequestedRef.current = false;
    const scanRunId = ++scanRunIdRef.current;

    updateModuleState('hotspot', { status: 'scanning' });
    setError(null);
    setScanResult(null);
    setShowAll(false);
    setSelectedPath(null);
    setProgressLogs([]);

    try {
      // 自定义目录固定完整分析（80 条）；盘符/AppData 模式由深度开关决定
      const topN = fullScanEnabled || customDir ? 80 : 50;
      const result = await scanHotspot(
        topN,
        customDir ? true : fullScanEnabled,
        settings.hotspotDepth,
        settings.hotspotSizeThreshold,
        settings.hotspotIgnoreSystemDirs,
        selectedDriveLetter,
        customDir,
      );
      if (cancelRequestedRef.current || scanRunId !== scanRunIdRef.current) {
        // 用户主动停止时不接收后端可能返回的半截结果，避免列表只剩一级目录造成误判。
        return;
      }
      setScanResult(result);

      // 卡片摘要：展示的目录数 + 扫描覆盖总大小（与内部统计行一致）
      updateModuleState('hotspot', {
        status: 'done',
        fileCount: result.entries.length,
        totalSize: result.scanned_total_size,
      });
    } catch (err) {
      if (cancelRequestedRef.current || scanRunId !== scanRunIdRef.current) {
        updateModuleState('hotspot', { status: 'idle', progress: 0 });
        return;
      }
      console.error('大目录分析扫描失败:', err);
      setError(String(err));
      updateModuleState('hotspot', { status: 'error' });
    } finally {
      if (scanRunId === scanRunIdRef.current) {
        scanningRef.current = false;
      }
    }
  }, [updateModuleState, fullScanEnabled, settings, selectedDriveLetter, selectedDrive, selectedDriveLabel, customDir, moduleT]);

  const resetHotspotResult = useCallback(() => {
    setScanResult(null);
    setError(null);
    setShowAll(false);
    setSelectedPath(null);
    setProgressLogs([]);
    updateModuleState('hotspot', { status: 'idle', error: null, fileCount: 0, totalSize: 0, progress: 0 });
  }, [updateModuleState]);

  const handleDriveChange = useCallback((driveLetter: string) => {
    if (scanningRef.current) return;
    setSelectedDriveLetter(normalizeDriveLetter(driveLetter));
    resetHotspotResult();
  }, [resetHotspotResult]);

  // 深度开关切换会改变扫描口径：清空上一次结果，和垃圾清理的深度开关行为一致。
  const handleDeepScanToggle = useCallback((enabled: boolean) => {
    if (scanningRef.current) return;
    setFullScanEnabled(enabled);
    resetHotspotResult();
  }, [resetHotspotResult]);

  // 选择自定义分析目录：盘根（如 C:\）自动归一成盘符模式，与后端口径一致。
  const handlePickFolder = useCallback(async () => {
    if (scanningRef.current) return;
    try {
      const picked = await pickFolderDialog(moduleT('hotspot.pickFolderTitle'));
      if (!picked) return;
      const driveRoot = /^[a-zA-Z]:[\\/]*$/.test(picked);
      if (driveRoot) {
        setCustomDir(null);
        setSelectedDriveLetter(normalizeDriveLetter(`${picked[0].toUpperCase()}:`));
        // 选到盘根就是整盘分析：自动打开深度模式，否则快速模式下盘符下拉不显示会像没反应
        setFullScanEnabled(true);
      } else {
        setCustomDir(picked);
      }
      resetHotspotResult();
    } catch (err) {
      console.error('选择分析目录失败:', err);
      showToast({ type: 'error', title: moduleT('hotspot.pickFolderFailed'), description: String(err) });
    }
  }, [moduleT, resetHotspotResult, showToast]);

  const handleClearCustomDir = useCallback(() => {
    if (scanningRef.current) return;
    setCustomDir(null);
    resetHotspotResult();
  }, [resetHotspotResult]);

  // 取消扫描
  const handleStopScan = useCallback(async () => {
    cancelRequestedRef.current = true;
    scanRunIdRef.current += 1;
    scanningRef.current = false;
    updateModuleState('hotspot', { status: 'idle', progress: 0 });
    try {
      await cancelHotspotScan();
      showToast({ type: 'info', title: moduleT('hotspot.scanStopped'), description: moduleT('hotspot.scanStoppedDesc') });
    } catch (err) {
      console.error('停止扫描失败:', err);
    }
  }, [showToast, updateModuleState]);

  // 同步 handleScanRef 供模态框清理回调使用
  handleScanRef.current = handleScan;

  // 响应一键扫描
  useEffect(() => {
    if (oneClickScanTrigger > 0 && oneClickScanTrigger !== lastScanTriggerRef.current) {
      lastScanTriggerRef.current = oneClickScanTrigger;
      handleScan();
    }
  }, [oneClickScanTrigger, handleScan]);

  useEffect(() => {
    if (stopScanTrigger > 0 && scanningRef.current) {
      // 全局停止按钮已经通知后端取消，这里只负责阻止旧 Promise 回写半截结果。
      cancelRequestedRef.current = true;
      scanRunIdRef.current += 1;
      scanningRef.current = false;
    }
  }, [stopScanTrigger]);

  // 打开文件夹
  const handleOpenFolder = useCallback(async (path: string) => {
    try {
      await openInFolder(path);
    } catch (err) {
      console.error('打开文件夹失败:', err);
    }
  }, []);

  // 触发清理确认对话框
  const handleCleanupClick = useCallback((entry: HotspotEntry) => {
    setCleanupTarget(entry);
  }, []);

  // 执行清理操作
  const handleCleanupConfirm = useCallback(async () => {
    if (!cleanupTarget) return;
    
    setIsCleaning(true);
    try {
      const result = await cleanupDirectoryContents(cleanupTarget.path);
      
      if (result.deleted_count > 0) {
        showToast({
          type: 'success',
          title: moduleT('hotspot.cleanupDone'),
          description: moduleT('hotspot.cleanupDoneDesc', { count: result.deleted_count, size: formatSize(result.freed_size) }),
        });
        // 清理完成后重新扫描以更新数据
        handleScan();
      } else if (result.failed_count > 0) {
        showToast({
          type: 'warning',
          title: moduleT('hotspot.cleanupBlocked'),
          description: moduleT('hotspot.cleanupBlockedDesc', { count: result.failed_count }),
        });
      } else {
        showToast({
          type: 'info',
          title: moduleT('hotspot.empty'),
          description: moduleT('hotspot.emptyDesc'),
        });
      }
    } catch (err) {
      console.error('清理失败:', err);
      showToast({
        type: 'error',
        title: moduleT('hotspot.cleanupFailed'),
        description: String(err),
      });
    } finally {
      setIsCleaning(false);
      setCleanupTarget(null);
    }
  }, [cleanupTarget, handleScan, showToast, moduleT]);

  // 搜索文件夹是否可以删除 - 使用 Tauri opener 插件打开浏览器
  const handleSearch = useCallback(async (path: string) => {
    try {
      await openSearchUrl(`${moduleT('hotspotExtra.searchPrefix')} ${path} ${moduleT('hotspotExtra.searchSuffix')}`);
    } catch (err) {
      console.error('打开搜索链接失败:', err);
    }
  }, [moduleT]);

  // 显示的条目（默认显示 10 条，展开显示全部）
  const displayedEntries = showAll 
    ? scanResult?.entries || []
    : (scanResult?.entries || []).slice(0, 10);

  // 最大大小（用于计算占比条）
  const maxSize = scanResult?.entries[0]?.total_size || 0;
  const driveSelector = (
    <div className="flex items-center gap-2 shrink-0" onClick={(event) => event.stopPropagation()}>
      <DriveSelect
        value={selectedDriveLetter}
        drives={drives}
        onChange={handleDriveChange}
        disabled={moduleState.status === 'scanning'}
      />
    </div>
  );
  // 标题后的范围槽：固定 w-28、固定高度（与 DriveSelect 的 sm 尺寸 2rem+2px 对齐），
  // 切换深度/选目录都不会撑高或挤动标题行。
  // 配色按"字段"统一：可选时（盘符/自选目录）用和 Select 一样的描边+卡片底；
  // 不可选的「仅 AppData」只留一行次级文字，不再做成和按钮一样的实心胶囊，避免抢视觉。
  const scopeSlot = customDir ? (
    <div
      className="flex items-center gap-1 h-[calc(2rem_+_2px)] w-28 min-w-0 shrink-0 pl-2.5 pr-1 rounded-lg border border-[var(--border-color)] bg-[var(--bg-card)] text-xs leading-5 text-[var(--text-primary)] transition-colors hover:border-[var(--brand-green)]/50"
      title={customDir}
      onClick={(event) => event.stopPropagation()}
    >
      <FolderOpen className="w-3.5 h-3.5 shrink-0 text-[var(--brand-green)]" />
      {/* 点胶囊主体重新弹选择框，点 × 清除自定义目录回到盘符/AppData 模式 */}
      <button
        type="button"
        onClick={handlePickFolder}
        disabled={moduleState.status === 'scanning'}
        className="min-w-0 flex-1 truncate text-left hover:text-[var(--brand-green)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        title={customDir}
      >
        {folderDisplayName(customDir)}
      </button>
      <button
        type="button"
        onClick={handleClearCustomDir}
        disabled={moduleState.status === 'scanning'}
        className="p-0.5 rounded hover:bg-[var(--bg-card)] text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        title={moduleT('hotspot.clearFolder')}
        aria-label={moduleT('hotspot.clearFolder')}
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  ) : fullScanEnabled ? (
    driveSelector
  ) : (
    <span
      className="inline-flex h-[calc(2rem_+_2px)] w-28 shrink-0 items-center px-2.5 text-xs text-[var(--text-muted)] select-none"
      title={moduleT('hotspot.appDataOnly')}
    >
      {moduleT('hotspot.scopeAppData')}
    </span>
  );

  // 结果页原来挂一整套阶段耗时卡片，发版后收进浮层：数字留着，位置还给结果列表
  const stageRows = progressLogs
    .filter((log) => log.stage && log.stage !== 'result')
    .map((log) => ({
      label: getProgressStageLabel(log.stage),
      value: formatDuration(log.stage_elapsed_ms),
    }));
  const detailNotes = progressLogs
    .map((log) => log.detail)
    .filter((detail): detail is string => Boolean(detail));
  const timingGroups: TimingGroup[] = stageRows.length > 0
    ? [{ title: '', rows: stageRows, note: detailNotes.join(' · ') }]
    : [];

  if (!isPageActive && !cleanupTarget && !selectedPath) {
    return null;
  }

  return (
    <ModuleCard
      id="hotspot"
        title={navT('hotspot')}
        description={navT('hotspotDesc')}
      icon={<Flame className="w-5 h-5 text-[var(--brand-green)]" />}
      status={moduleState.status}
      fileCount={moduleState.fileCount}
      totalSize={moduleState.totalSize}
      countLabel={moduleT('hotspot.folders')}
      onScan={handleScan}
      scanButtonText={moduleState.status === 'scanning' ? t('scanningShort') : t('startScan')}
      scanDisabled={Boolean(fullScanEnabled && !customDir && selectedDrive && !selectedDrive.is_ntfs)}
      error={error}
      titleExtra={scopeSlot}
      headerExtra={
        // 右侧操作区：自定义目录固定完整分析后只剩停止/开始，不再堆盘符与深度开关。
        // 停止按钮和"扫描中…"按钮同一行：用户要中断时视线在右上角，不该去正文里找。
        <div className="flex items-center gap-2">
          {!customDir && (
            <>
              <button
                type="button"
                onClick={handlePickFolder}
                disabled={moduleState.status === 'scanning'}
                title={moduleT('hotspot.pickFolder')}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--bg-hover)] text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>{moduleT('hotspot.pickFolder')}</span>
              </button>
              {/* 深度开关统一走 ui/Switch 胶囊，和垃圾清理的「深度发现」保持同一种交互；
                  自定义目录没有深浅二选一，直接隐藏。 */}
              <label
                className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--bg-hover)] text-xs text-[var(--text-muted)] cursor-pointer select-none"
                title={fullScanEnabled ? moduleT('hotspot.fullScanOn') : moduleT('hotspot.appDataOnly')}
              >
                <span>{moduleT('hotspot.deepScan')}</span>
                <Switch
                  checked={fullScanEnabled}
                  disabled={moduleState.status === 'scanning'}
                  onChange={handleDeepScanToggle}
                  aria-label={moduleT('hotspot.deepScan')}
                />
              </label>
            </>
          )}
          {moduleState.status === 'scanning' && (customDir || fullScanEnabled) && (
            <StopScanButton onClick={handleStopScan} />
          )}
        </div>
      }
    >
      {/* 非管理员时全盘分析会退回逐目录遍历（几十秒 vs 几秒）。
          这里只说「可加速」而不是「需要权限」—— 不提权也能完成，说成必需会让人以为功能坏了。
          左右留白跟本模块其他状态块的 p-5 对齐。 */}
      <AdminRequiredHint className="mx-5 mt-4" variant="performance" />

      {/* 扫描中状态：统一走公共组件。
          引擎模式（MFT / 常规遍历）、逐阶段诊断面板都属于实现细节 ——
          排查耗时有结果的 ScanTimingPopover，扫描中只留"在扫什么"和用户该知道的提示。 */}
      {moduleState.status === 'scanning' && (
        <div className="p-4">
          <ModuleScanProgress
            title={
              customDir
                ? moduleT('hotspot.scanningFolder', { name: folderDisplayName(customDir) })
                : fullScanEnabled
                  ? moduleT('hotspot.deepScanning', { drive: selectedDriveLabel })
                  : moduleT('hotspot.scanningAppData')
            }
            description={
              customDir
                ? moduleT('hotspot.folderScanWait')
                : fullScanEnabled
                  ? moduleT('hotspot.deepScanWait')
                  : moduleT('hotspot.quickScanWait')
            }
            footer={
              (customDir || fullScanEnabled) &&
              (!settings.hotspotIgnoreSystemDirs || (targetDrive && !targetDrive.is_ntfs)) ? (
                <div className="space-y-1 text-xs text-[var(--color-warning)]">
                  {!settings.hotspotIgnoreSystemDirs && (
                    <p>⚠ {moduleT('hotspot.systemFilterOff')}</p>
                  )}
                  {targetDrive && !targetDrive.is_ntfs && (
                    <p>{moduleT('hotspot.notNtfs')}</p>
                  )}
                </div>
              ) : undefined
            }
          />
        </div>
      )}

      {/* 扫描结果 */}
      {moduleState.status === 'done' && scanResult && (
        <div className="space-y-3">
          {/* 深度扫描安全提示。底色/文字走主题变量 ——
              原来写 `bg-blue-50 dark:bg-blue-900/20`，而 dark 变体不跟应用主题，
              深色下就是一条亮蓝色横幅 ✗ */}
          {scanResult.is_full_scan && (
            <div className="flex items-center gap-2 px-3 py-2 bg-[var(--notice-info-fill)] rounded-lg text-xs text-[var(--notice-info-text)]">
              <Eye className="w-4 h-4 flex-shrink-0" />
              <span>{customDir ? moduleT('hotspot.customReadOnly') : moduleT('hotspot.deepScanReadOnly')}</span>
            </div>
          )}

          {/* 降级引擎口径提示：MFT 不可用（非管理员/非 NTFS）时走 jwalk，
              它只统计前几层文件。不加这条说明，用户拿降级结果和 MFT 结果
              对比时会误以为是扫描出错 */}
          {scanResult.is_full_scan && scanResult.backend === 'walkdir' && (
            <div className="flex items-center gap-2 px-3 py-2 bg-[var(--notice-info-fill)] rounded-lg text-xs text-[var(--notice-info-text)]">
              <Info className="w-4 h-4 flex-shrink-0" />
              <span>{moduleT('hotspot.walkdirHint')}</span>
            </div>
          )}

          {/* 本次扫描的目录：自定义目录 / 盘根 / AppData 都明确展示，方便确认分析范围 */}
          {scanResult.scan_root && (
            <div
              className="flex items-center gap-1.5 px-3 pt-4 text-xs text-[var(--text-muted)]"
              title={scanResult.scan_root}
            >
              <FolderOpen className="w-3.5 h-3.5 shrink-0 text-[var(--brand-green)]" />
              <span className="shrink-0">{moduleT('hotspot.scanRoot')}:</span>
              <span className="truncate font-medium text-[var(--text-primary)]">{scanResult.scan_root}</span>
            </div>
          )}

          {/* 统计摘要 */}
          <div className="flex items-center justify-between px-1 text-xs text-[var(--text-muted)]">
            <div className="flex items-center gap-4">
              <span>{moduleT('hotspot.folderCount', { count: scanResult.total_folders_scanned.toLocaleString() })}</span>
              <span title={moduleT('hotspot.coverageTitle')}>
                {moduleT('hotspot.coverage')}{' '}
                <strong className="text-[var(--brand-green)]">{formatSize(scanResult.scanned_total_size)}</strong>
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <span>{moduleT('hotspot.durationValue', { time: (scanResult.scan_duration_ms / 1000).toFixed(1) })}</span>
              <ScanTimingPopover groups={timingGroups} />
            </div>
          </div>

          {/* 目录列表：左右留出内边距，避免行卡片与模块边框贴在一起 */}
          <div className="space-y-2 px-2">
            {displayedEntries.map((entry, index) => (
              <HotspotItem
                key={entry.path}
                entry={entry}
                rank={index + 1}
                maxSize={maxSize}
                isFullScan={scanResult.is_full_scan}
                onOpenFolder={handleOpenFolder}
                onCleanup={handleCleanupClick}
                onSearch={handleSearch}
                treeDepth={0}
                onDrillDown={handleDrillDown}
              />
            ))}
          </div>

          {/* 展开/收起按钮 */}
          {scanResult.entries.length > 10 && (
            <button
              onClick={() => setShowAll(!showAll)}
              className="w-full flex items-center justify-center gap-1 py-2 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
            >
              <span>{showAll ? moduleT('hotspot.collapse') : moduleT('hotspot.showAll', { count: scanResult.entries.length })}</span>
              <ChevronDown className={`w-4 h-4 transition-transform ${showAll ? 'rotate-180' : ''}`} />
            </button>
          )}

          {/* 空状态 */}
          {scanResult.entries.length === 0 && (
            <div className="p-4">
              <EmptyState
                icon={Flame}
                tone="success"
                title={moduleT('hotspot.noResult')}
                description={moduleT('hotspot.noResultDesc')}
              />
            </div>
          )}
        </div>
      )}

      {/* 初始状态 */}
      {moduleState.status === 'idle' && !scanResult && (
        <div className="p-4">
          <EmptyState
            icon={Flame}
            title={moduleT('hotspot.idle')}
            description={moduleT('hotspot.idleDesc')}
          />
        </div>
      )}

      {/* 清理确认对话框 */}
      {cleanupTarget && createPortal(
        <ConfirmDialog
          isOpen={!!cleanupTarget}
          title={moduleT('hotspot.confirmCleanup')}
          description={moduleT('hotspot.cleanupConfirm', { name: cleanupTarget.name })}
          warning={moduleT('hotspot.occupiedWarning')}
          confirmText={isCleaning ? t('deleting') : moduleT('hotspot.confirmCleanup')}
          cancelText={t('cancel')}
          onConfirm={handleCleanupConfirm}
          onCancel={() => setCleanupTarget(null)}
          isDanger={false}
        />,
        document.body
      )}

      {/* 下钻模态框 - Portal 渲染到 body */}
      {selectedPath && (
        <DrillDownModal
          initialPath={selectedPath}
          readOnly={Boolean(customDir)}
          onClose={() => setSelectedPath(null)}
          onCleanupDone={handleModalCleanupDone}
        />
      )}
    </ModuleCard>
  );
}
