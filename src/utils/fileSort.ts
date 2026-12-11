// ============================================================================
// 文件列表排序（大小 / 修改时间）
//
// 社交专清详情弹窗和大文件清理列表共用同一套排序语义：
//   - default 保持后端返回顺序；
//   - 时间未知的文件（<= 0）恒排最后，升序降序都一样。
// 规则只写这一份，两个调用方都从这里拿，改语义不要在组件里另写比较器。
// ============================================================================

/** 排序方式：default 保持原始顺序，其余按字段名方向排序 */
export type FileListSortOrder = 'default' | 'size_desc' | 'size_asc' | 'time_desc' | 'time_asc';

/**
 * 按大小或修改时间排序，返回**新数组**（不修改入参）。
 *
 * `getModifiedTime` 由调用方提供：两个模块的时间字段名不同
 * （SocialFileEntry 是 `modified_time`，LargeFileEntry 是 `modified`），
 * 与其在泛型上做字段名适配，不如把取值显式交给调用方一行写完。
 */
export function sortFilesBySizeOrTime<T extends { size: number }>(
  files: T[],
  order: FileListSortOrder,
  getModifiedTime: (item: T) => number,
): T[] {
  const sorted = [...files];

  switch (order) {
    case 'size_desc':
      sorted.sort((left, right) => right.size - left.size);
      break;
    case 'size_asc':
      sorted.sort((left, right) => left.size - right.size);
      break;
    case 'time_desc':
      sorted.sort((left, right) => compareModifiedTime(getModifiedTime(left), getModifiedTime(right), 'desc'));
      break;
    case 'time_asc':
      sorted.sort((left, right) => compareModifiedTime(getModifiedTime(left), getModifiedTime(right), 'asc'));
      break;
    case 'default':
      break;
  }

  return sorted;
}

/**
 * 按修改时间比较，时间未知的文件恒排最后（升序降序都一样）。
 *
 * 「未知排最后」不能用数值哨兵加取反实现：降序取反比较器会把未知一起翻到
 * 最前面，所以方向只作用于已知时间的差值，未知分支显式返回。
 */
function compareModifiedTime(left: number, right: number, direction: 'asc' | 'desc'): number {
  const leftKnown = left > 0;
  const rightKnown = right > 0;
  if (leftKnown !== rightKnown) {
    return leftKnown ? -1 : 1;
  }
  if (!leftKnown) {
    return 0;
  }
  const diff = left - right;
  return direction === 'asc' ? diff : -diff;
}
