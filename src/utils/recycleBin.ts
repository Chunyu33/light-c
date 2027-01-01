// ============================================================================
// 回收站筛选与清理前提醒的纯函数
//
// 口径集中在这里，CategoryCard（筛选展示）和 JunkCleanModule（确认弹窗）共用，
// 避免两处各写一套阈值或筛选规则导致提示与结果不一致。
// ============================================================================

import type { FileInfo } from '../types';

/** 回收站条目数达到该值时给出明显提醒：逐项删除耗时可能明显变长。 */
export const RECYCLE_BULK_WARNING_THRESHOLD = 10_000;

/**
 * 清理前粗略估算耗时的保守吞吐（条/秒）。
 * 只用于给用户一个量级感受，不是承诺值；真实速度受文件数量、磁盘类型和杀软影响。
 */
const ESTIMATED_ITEMS_PER_SECOND = 300;

export type RecycleAgeFilter = 'all' | '7d' | '30d' | 'older';
export type RecycleSizeFilter = 'all' | '10m' | '100m' | '1g';

export interface RecycleFilterState {
  /** 原路径前缀（不区分大小写） */
  prefix: string;
  /** 删除时间范围 */
  age: RecycleAgeFilter;
  /** 最小体积 */
  minSize: RecycleSizeFilter;
}

const DAY_SECONDS = 24 * 60 * 60;
const MIN_SIZE_BYTES: Record<Exclude<RecycleSizeFilter, 'all'>, number> = {
  '10m': 10 * 1024 * 1024,
  '100m': 100 * 1024 * 1024,
  '1g': 1024 * 1024 * 1024,
};

/** 按原路径前缀、删除时间、大小筛选回收站条目。 */
export function filterRecycleFiles(
  files: FileInfo[],
  filter: RecycleFilterState,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): FileInfo[] {
  const prefix = filter.prefix.trim().toLowerCase();
  const minBytes = filter.minSize === 'all' ? 0 : MIN_SIZE_BYTES[filter.minSize];

  return files.filter((file) => {
    if (prefix) {
      // 回收站条目的 original_path 可能缺失（坏元数据），按不匹配处理而不是崩溃
      const original = (file.original_path ?? '').toLowerCase();
      if (!original.startsWith(prefix)) return false;
    }
    if (minBytes > 0 && file.size < minBytes) return false;
    if (filter.age !== 'all') {
      // 回收站条目的 modified_time 承载的是删除时间（Unix 秒）
      const ageSeconds = nowSeconds - file.modified_time;
      if (filter.age === '7d' && ageSeconds > 7 * DAY_SECONDS) return false;
      if (filter.age === '30d' && ageSeconds > 30 * DAY_SECONDS) return false;
      if (filter.age === 'older' && ageSeconds <= 30 * DAY_SECONDS) return false;
    }
    return true;
  });
}

/** 估算清理耗时（秒），按条目数粗略折算，仅用于清理前的量级提示。 */
export function estimateRecycleCleanupSeconds(itemCount: number): number {
  if (itemCount <= 0) return 0;
  return Math.ceil(itemCount / ESTIMATED_ITEMS_PER_SECOND);
}
