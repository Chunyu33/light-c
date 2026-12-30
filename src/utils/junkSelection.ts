// ============================================================================
// 垃圾清理勾选状态纯函数
// 深度扫描按分类分页（每类首屏 500 条），"整类选中"必须作为显式状态维护：
// 默认勾选、全选、统计、删除排除项都从这里推导，避免界面和删除口径分叉。
// ============================================================================

import type { CategoryScanResult } from '../types';

/** 扫描模式：null 表示尚未扫描 */
export type JunkScanMode = 'quick' | 'deep' | null;

/** 勾选状态：已选文件路径 + 整类选中的分类（按后端 display_name 记录） */
export interface JunkSelection {
  selectedPaths: Set<string>;
  selectedCategoryNames: Set<string>;
}

/** 汇总后的已选数量与大小（含整类选中但尚未加载的文件） */
export interface JunkSelectionStats {
  count: number;
  size: number;
}

/** 单个分类卡片需要的勾选展示状态 */
export interface CategorySelectionState {
  /** 该分类实际会被清理的文件数（整类选中时包含未加载部分并扣除已取消项） */
  selectedCount: number;
  /** 该分类实际会被清理的文件大小 */
  selectedSize: number;
  isAllSelected: boolean;
  isPartialSelected: boolean;
  /** 是否整类选中（清理时会展开完整分类） */
  wholeSelected: boolean;
}

/** 分类是否还有未加载到前端的文件（深度扫描分页） */
export function isPagedCategory(category: CategoryScanResult): boolean {
  return category.has_more === true || category.file_count > category.files.length;
}

/** 仅深度扫描下记录在 selectedCategoryNames 的分类才按"整类选中"处理 */
export function isWholeCategorySelected(
  category: CategoryScanResult,
  selectedCategoryNames: Set<string>,
  scanMode: JunkScanMode,
): boolean {
  return scanMode === 'deep' && selectedCategoryNames.has(category.display_name);
}

/**
 * 扫描完成后的默认勾选：风险等级 <= 2 的分类全选。
 * 深度扫描下分页分类要同时标记为整类选中，否则只会清理首屏已加载的文件。
 */
export function buildDefaultSelection(
  categories: CategoryScanResult[],
  options: {
    scanMode: JunkScanMode;
    /** 系统托管 / 更新进行中等不可操作分类 */
    isBlocked?: (category: CategoryScanResult) => boolean;
  },
): JunkSelection {
  const selectedPaths = new Set<string>();
  const selectedCategoryNames = new Set<string>();

  for (const category of categories) {
    if (options.isBlocked?.(category)) continue;
    if (category.risk_level > 2) continue;
    // 首屏没有文件时不勾选，避免用户看不到内容却被默认纳入清理。
    if (category.files.length === 0) continue;
    category.files.forEach((file) => selectedPaths.add(file.path));
    if (options.scanMode === 'deep' && isPagedCategory(category)) {
      selectedCategoryNames.add(category.display_name);
    }
  }

  return { selectedPaths, selectedCategoryNames };
}

/** 全选：勾上所有已加载文件；分页分类同时标记为整类选中 */
export function buildSelectAllSelection(
  categories: CategoryScanResult[],
  isBlocked?: (category: CategoryScanResult) => boolean,
): JunkSelection {
  const selectedPaths = new Set<string>();
  const selectedCategoryNames = new Set<string>();

  for (const category of categories) {
    if (isBlocked?.(category)) continue;
    if (category.files.length === 0) continue;
    category.files.forEach((file) => selectedPaths.add(file.path));
    if (isPagedCategory(category)) {
      selectedCategoryNames.add(category.display_name);
    }
  }

  return { selectedPaths, selectedCategoryNames };
}

/** 汇总已选数量与大小，作为摘要、清理按钮、确认弹窗和 AI 摘要的唯一口径 */
export function getSelectionStats(
  categories: CategoryScanResult[],
  selectedPaths: Set<string>,
  selectedCategoryNames: Set<string>,
  scanMode: JunkScanMode,
): JunkSelectionStats {
  let count = selectedPaths.size;
  let size = 0;

  for (const category of categories) {
    let loadedSelectedSize = 0;
    let excludedSize = 0;
    for (const file of category.files) {
      if (selectedPaths.has(file.path)) {
        loadedSelectedSize += file.size;
      } else {
        excludedSize += file.size;
      }
    }
    size += loadedSelectedSize;

    if (isWholeCategorySelected(category, selectedCategoryNames, scanMode)) {
      // 整类选中：数量补上未加载部分；大小按分类全量扣除首屏里明确取消的文件。
      count += Math.max(0, category.file_count - category.files.length);
      size += Math.max(0, category.total_size - excludedSize - loadedSelectedSize);
    }
  }

  return { count, size };
}

/** 整类选中分类里被用户手动取消的已加载文件，删除时作为排除项传给后端 */
export function getExcludedPaths(
  categories: CategoryScanResult[],
  selectedPaths: Set<string>,
  selectedCategoryNames: Set<string>,
  scanMode: JunkScanMode,
): string[] {
  if (scanMode !== 'deep') return [];
  return categories
    .filter((category) => isWholeCategorySelected(category, selectedCategoryNames, scanMode))
    .flatMap((category) => category.files
      .filter((file) => !selectedPaths.has(file.path))
      .map((file) => file.path));
}

/** 计算单个分类卡片的勾选展示状态 */
export function getCategorySelectionState(
  category: CategoryScanResult,
  selectedPaths: Set<string>,
  selectedCategoryNames: Set<string>,
  scanMode: JunkScanMode,
): CategorySelectionState {
  let loadedSelectedCount = 0;
  let loadedSelectedSize = 0;
  let excludedCount = 0;
  let excludedSize = 0;

  for (const file of category.files) {
    if (selectedPaths.has(file.path)) {
      loadedSelectedCount += 1;
      loadedSelectedSize += file.size;
    } else {
      excludedCount += 1;
      excludedSize += file.size;
    }
  }

  if (isWholeCategorySelected(category, selectedCategoryNames, scanMode)) {
    const selectedCount = Math.max(0, category.file_count - excludedCount);
    const selectedSize = Math.max(0, category.total_size - excludedSize);
    return {
      selectedCount,
      selectedSize,
      isAllSelected: selectedCount > 0 && excludedCount === 0,
      isPartialSelected: selectedCount > 0 && excludedCount > 0,
      wholeSelected: true,
    };
  }

  return {
    selectedCount: loadedSelectedCount,
    selectedSize: loadedSelectedSize,
    isAllSelected: category.files.length > 0 && loadedSelectedCount === category.files.length,
    isPartialSelected: loadedSelectedCount > 0 && loadedSelectedCount < category.files.length,
    wholeSelected: false,
  };
}
