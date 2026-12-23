// ============================================================================
// 社交扫描结果的本地增量更新
//
// 删除成功后如果重跑一次全量扫描，代价是重新遍历所有软件的数据目录，
// 而且会把用户的勾选状态整块重置（handleScan 会按 `isSelectedByDefault` 重新勾选）。
// 这里在本地把已删除的文件从结果里摘掉并重算统计，让界面立即反映变化。
//
// 顶层总计按「各分类之和」重算 —— 后端 core.rs 就是这么汇总的
// （total_files / total_size / deletable_* 都是 categories 的求和），
// 所以本地重算与重新扫描的结果一致，不会引入语义差异。
// ============================================================================

import type { SocialCategoryStats, SocialFileEntry, SocialScanResult } from '../api/commands';
import { sortFilesBySizeOrTime, type FileListSortOrder } from './fileSort';
import { getSourceKey } from './socialSource';

/**
 * 扫描结束后是否**默认勾选**某个文件。
 *
 * 「能不能勾」和「默认勾不勾」是两件事（Issue #108），不能用同一个判断：
 *   - 能不能勾：只有聊天记录不可勾，见 `deletable`；
 *   - 默认勾不勾：传输文件（谨慎清理）可能是某份文档的唯一副本 —— 微信 4.x 只留在
 *     temp/RWTemp 里的文件就是这种情况，默认勾上后用户一路点确认会把它删掉。
 *
 * 所以默认只勾「建议清理 / 安全清理」两档；谨慎清理的文件保留手动勾选的能力。
 * 这里按白名单判断而不是排除某一档：以后新增风险等级时，默认不勾比默认勾更安全。
 */
export function isSelectedByDefault(file: SocialFileEntry): boolean {
  return file.deletable && (file.risk_level === 'low' || file.risk_level === 'none');
}

/** 单个分类被移除的文件带来的统计变化 */
interface CategoryRemoval {
  count: number;
  size: number;
  deletableCount: number;
  deletableSize: number;
}

const EMPTY_REMOVAL: CategoryRemoval = { count: 0, size: 0, deletableCount: 0, deletableSize: 0 };

/**
 * 把已成功删除的路径从扫描结果中移除，并重算分类与顶层统计。
 *
 * 只能传入**后端确认已删除**的路径：被标记为「重启后删除」的文件仍在磁盘上，
 * 算进来会让界面显示成已删除。调用方需自行排除这类路径。
 *
 * 返回新对象，不修改入参。
 */
export function applyDeletedPaths(
  result: SocialScanResult,
  removedPaths: Set<string>,
): SocialScanResult {
  if (removedPaths.size === 0) {
    return result;
  }

  const categories: SocialCategoryStats[] = [];

  for (const category of result.categories) {
    const removal = countRemoval(category, removedPaths);

    if (removal.count === 0) {
      categories.push(category);
      continue;
    }

    categories.push({
      ...category,
      files: category.files.filter(file => !removedPaths.has(file.path)),
      file_count: Math.max(0, category.file_count - removal.count),
      total_size: Math.max(0, category.total_size - removal.size),
      deletable_count: Math.max(0, category.deletable_count - removal.deletableCount),
      deletable_size: Math.max(0, category.deletable_size - removal.deletableSize),
    });
  }

  return {
    ...result,
    categories,
    total_files: categories.reduce((sum, category) => sum + category.file_count, 0),
    total_size: categories.reduce((sum, category) => sum + category.total_size, 0),
    deletable_files: categories.reduce((sum, category) => sum + category.deletable_count, 0),
    deletable_size: categories.reduce((sum, category) => sum + category.deletable_size, 0),
  };
}

/** 统计某个分类里将被移除的文件数量与大小 */
function countRemoval(category: SocialCategoryStats, removedPaths: Set<string>): CategoryRemoval {
  let removal = EMPTY_REMOVAL;

  for (const file of category.files) {
    if (!removedPaths.has(file.path)) {
      continue;
    }
    removal = {
      count: removal.count + 1,
      size: removal.size + file.size,
      deletableCount: removal.deletableCount + (file.deletable ? 1 : 0),
      deletableSize: removal.deletableSize + (file.deletable ? file.size : 0),
    };
  }

  return removal;
}

/**
 * 从删除结果里挑出「后端确认已删除」的路径。
 *
 * 返回 null 表示无法安全地做本地更新，调用方应退回重新扫描：
 *   - 删除结果中存在「重启后删除」的文件：这类文件仍在磁盘上，且后端不返回它们的路径，
 *     无法把它们和已删除的区分开；
 *   - 成功 / 失败 / 待重启三项之和与请求数量对不上：说明有路径未被归类，
 *     此时本地更新可能漏删或多删。
 */
export function resolveDeletedPaths(
  requestedPaths: string[],
  deleteResult: {
    success_count: number;
    failed_count: number;
    reboot_pending_count: number;
    failed_files?: Array<{ path: string }> | null;
  },
): Set<string> | null {
  const accounted = deleteResult.success_count
    + deleteResult.failed_count
    + deleteResult.reboot_pending_count;

  if (deleteResult.reboot_pending_count > 0 || accounted !== requestedPaths.length) {
    return null;
  }

  const failedPaths = new Set((deleteResult.failed_files ?? []).map(item => item.path));
  return new Set(requestedPaths.filter(path => !failedPaths.has(path)));
}

// ============================================================================
// 文件列表筛选与排序（Issue #116：按文件时间、大小筛选）
//
// 详情弹窗里的文件动辄上千个，用户需要「找出大文件 / 找出很久以前的文件」。
// 这里把来源、大小、时间三个筛选条件和排序收成纯函数：
// 组件只负责维护筛选状态，判定逻辑全部在这单测覆盖。
// ============================================================================

/** 大小筛选档位（单选）：all 之外的成员对应「不小于」的最小字节数 */
export type SocialFileSizeFilter = 'all' | 'gte_100mb' | 'gte_10mb' | 'gte_1mb';

/** 时间筛选档位（单选）：in_* 表示修改时间距今不超过对应天数，before_90d 表示更早 */
export type SocialFileTimeFilter = 'all' | 'in_7d' | 'in_30d' | 'in_90d' | 'before_90d';

/** 文件类型档位（单选）：按路径里的扩展名归类，gif 单列是因为动图常被当成图片误删 */
export type SocialFileTypeFilter = 'all' | 'image' | 'video' | 'gif' | 'other';

/** 排序方式；语义与通用文件排序（fileSort.ts）一致，别名导出保持模块内命名习惯 */
export type SocialFileSortOrder = FileListSortOrder;

/** 大小档位对应的最小字节数 */
const SIZE_FILTER_MIN_BYTES: Record<Exclude<SocialFileSizeFilter, 'all'>, number> = {
  gte_100mb: 100 * 1024 * 1024,
  gte_10mb: 10 * 1024 * 1024,
  gte_1mb: 1024 * 1024,
};

/** 「最近 N 天」档位对应的天数 */
const RECENT_FILTER_DAYS: Record<'in_7d' | 'in_30d' | 'in_90d', number> = {
  in_7d: 7,
  in_30d: 30,
  in_90d: 90,
};

/** 「更早」档位的分界天数；与 RECENT_FILTER_DAYS 的最大档保持同一口径 */
const OLDER_FILTER_DAYS = 90;

const DAY_SECONDS = 86_400;

/** 常见图片扩展名。只在纯前端按路径归类，后端不需要改字段。 */
const IMAGE_EXTENSIONS = new Set([
  'jpg', 'jpeg', 'png', 'bmp', 'webp', 'heic', 'heif', 'tif', 'tiff', 'ico', 'svg',
]);

/** 常见视频扩展名。 */
const VIDEO_EXTENSIONS = new Set([
  'mp4', 'mov', 'avi', 'mkv', 'wmv', 'flv', 'webm', 'm4v', '3gp', 'mpg', 'mpeg', 'ts', 'vob',
]);

/** 从路径末段取扩展名并归类。无扩展名、点开头的文件名都归 other。 */
export function getSocialFileType(file: SocialFileEntry): Exclude<SocialFileTypeFilter, 'all'> {
  const name = file.path.split(/[\\/]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return 'other';
  const extension = name.slice(dot + 1).toLowerCase();
  if (extension === 'gif') return 'gif';
  if (IMAGE_EXTENSIONS.has(extension)) return 'image';
  if (VIDEO_EXTENSIONS.has(extension)) return 'video';
  return 'other';
}

/** 详情弹窗的整套筛选条件 */
export interface SocialFileListFilters {
  /** 来源 key 集合，空集合代表「全部来源」 */
  activeSources: Set<string>;
  sizeFilter: SocialFileSizeFilter;
  timeFilter: SocialFileTimeFilter;
  typeFilter: SocialFileTypeFilter;
  sortOrder: SocialFileSortOrder;
}

/**
 * 按来源 / 大小 / 时间 / 文件类型筛选并排序文件列表，供详情弹窗使用，各条件是「与」关系。
 *
 * `now` 只为测试注入当前时刻，生产代码不用传。
 * 修改时间未知（<= 0）的文件不进「最近 N 天」也进不了「更早」——
 * 替后端猜时间等于编数据，让它只出现在「全部时间」里更诚实。
 */
export function filterAndSortSocialFiles(
  files: SocialFileEntry[],
  filters: SocialFileListFilters,
  now: number = Date.now(),
): SocialFileEntry[] {
  const minSize = filters.sizeFilter === 'all' ? 0 : SIZE_FILTER_MIN_BYTES[filters.sizeFilter];
  // modified_time 是秒级时间戳，而调用方传入的 now（默认 Date.now()）是毫秒：
  // 边界必须先换算成秒，否则「最近 N 天」会永远为空、「更早」会把新文件也放进来。
  const nowSec = Math.floor(now / 1000);
  // 「最近 N 天」的下界时间戳；undefined 表示当前档位不做这个限制
  const recentSince = filters.timeFilter in RECENT_FILTER_DAYS
    ? nowSec - RECENT_FILTER_DAYS[filters.timeFilter as keyof typeof RECENT_FILTER_DAYS] * DAY_SECONDS
    : undefined;
  // 「更早」的上界时间戳
  const olderBefore = filters.timeFilter === 'before_90d'
    ? nowSec - OLDER_FILTER_DAYS * DAY_SECONDS
    : undefined;

  const visible = files.filter((file) => {
    if (filters.activeSources.size > 0 && !filters.activeSources.has(getSourceKey(file.app_name))) {
      return false;
    }
    if (file.size < minSize) {
      return false;
    }
    if (recentSince !== undefined && file.modified_time < recentSince) {
      return false;
    }
    if (olderBefore !== undefined && (file.modified_time <= 0 || file.modified_time >= olderBefore)) {
      return false;
    }
    if (filters.typeFilter !== 'all' && getSocialFileType(file) !== filters.typeFilter) {
      return false;
    }
    return true;
  });

  // 排序语义（含「时间未知恒排最后」）在 fileSort.ts 统一维护，这里不再自带比较器
  return sortFilesBySizeOrTime(visible, filters.sortOrder, (file) => file.modified_time);
}
