// ============================================================================
// 垃圾清理勾选状态纯函数单测：深度分页整类选中、统计口径与排除项
// ============================================================================

import { describe, expect, it } from 'vitest';
import type { CategoryScanResult, FileInfo, JunkCategory } from '../types';
import {
  buildDefaultSelection,
  buildSelectAllSelection,
  getCategorySelectionState,
  getExcludedPaths,
  getSelectionStats,
  isPagedCategory,
} from './junkSelection';

/** 生成指定数量的测试文件，路径带分类前缀避免跨分类重名 */
function makeFiles(category: JunkCategory, count: number, size = 10): FileInfo[] {
  return Array.from({ length: count }, (_, index) => ({
    path: `C:\\cache\\${category}\\file-${index}.tmp`,
    name: `file-${index}.tmp`,
    size,
    modified_time: 0,
    is_dir: false,
    category,
  }));
}

/** 构造一个分类结果；默认模拟深度扫描首屏 500 条、全量 fileCount 条 */
function makeCategory(overrides: Partial<CategoryScanResult> & { category: JunkCategory }): CategoryScanResult {
  const files = overrides.files ?? makeFiles(overrides.category, 500);
  const fileCount = overrides.file_count ?? files.length;
  const totalSize = overrides.total_size ?? fileCount * 10;
  return {
    display_name: overrides.category,
    description: '测试分类',
    risk_level: 1,
    system_managed: false,
    ...overrides,
    files,
    file_count: fileCount,
    total_size: totalSize,
  };
}

describe('junkSelection', () => {
  it('深度扫描默认勾选：低风险分页分类要标记为整类选中', () => {
    const shader = makeCategory({
      category: 'ShaderCache',
      file_count: 537,
      total_size: 5370,
    });
    const risky = makeCategory({ category: 'AppCache', risk_level: 3 });
    const locked = makeCategory({ category: 'WindowsUpdate', file_count: 800 });
    const selection = buildDefaultSelection([shader, risky, locked], {
      scanMode: 'deep',
      isBlocked: (category) => category.category === 'WindowsUpdate',
    });

    expect(selection.selectedPaths.size).toBe(500);
    expect(selection.selectedCategoryNames.has(shader.display_name)).toBe(true);
    expect(selection.selectedCategoryNames.has(risky.display_name)).toBe(false);
    expect(selection.selectedCategoryNames.has(locked.display_name)).toBe(false);

    // 统计必须按整类全量（537 条）而不是首屏 500 条
    const stats = getSelectionStats(
      [shader, risky, locked],
      selection.selectedPaths,
      selection.selectedCategoryNames,
      'deep',
    );
    expect(stats).toEqual({ count: 537, size: 5370 });
  });

  it('快速扫描默认勾选不标记整类，数量只算已加载文件', () => {
    const shader = makeCategory({ category: 'ShaderCache', file_count: 537 });
    const selection = buildDefaultSelection([shader], { scanMode: 'quick' });
    expect(selection.selectedPaths.size).toBe(500);
    expect(selection.selectedCategoryNames.size).toBe(0);
    expect(getSelectionStats(
      [shader],
      selection.selectedPaths,
      selection.selectedCategoryNames,
      'quick',
    ).count).toBe(500);
  });

  it('整类选中后取消首屏单个文件：数量大小扣除该文件，分类仍保持整类状态', () => {
    const browser = makeCategory({
      category: 'BrowserCache',
      file_count: 7327,
      total_size: 73270,
    });
    const selection = buildDefaultSelection([browser], { scanMode: 'deep' });
    // 取消首屏第一个文件
    const removedPath = browser.files[0].path;
    selection.selectedPaths.delete(removedPath);

    const stats = getSelectionStats(
      [browser],
      selection.selectedPaths,
      selection.selectedCategoryNames,
      'deep',
    );
    expect(stats.count).toBe(7326);
    expect(stats.size).toBe(73260);

    const state = getCategorySelectionState(
      browser,
      selection.selectedPaths,
      selection.selectedCategoryNames,
      'deep',
    );
    expect(state.wholeSelected).toBe(true);
    expect(state.isAllSelected).toBe(false);
    expect(state.isPartialSelected).toBe(true);
    expect(state.selectedCount).toBe(7326);
    expect(state.selectedSize).toBe(73260);

    expect(getExcludedPaths(
      [browser],
      selection.selectedPaths,
      selection.selectedCategoryNames,
      'deep',
    )).toEqual([removedPath]);
  });

  it('非整类下手动勾满首屏 500 条：不冒充整类，清理只算 500 条', () => {
    const browser = makeCategory({
      category: 'BrowserCache',
      file_count: 7327,
      total_size: 73270,
    });
    const selectedPaths = new Set(browser.files.map((file) => file.path));
    const state = getCategorySelectionState(browser, selectedPaths, new Set(), 'deep');
    expect(state.wholeSelected).toBe(false);
    expect(state.isAllSelected).toBe(true);
    expect(state.selectedCount).toBe(500);
    expect(getSelectionStats([browser], selectedPaths, new Set(), 'deep').count).toBe(500);
    expect(getExcludedPaths([browser], selectedPaths, new Set(), 'deep')).toEqual([]);
  });

  it('整类选中后首屏全部取消：仍保留未加载部分，分类显示半选', () => {
    const browser = makeCategory({
      category: 'BrowserCache',
      file_count: 7327,
      total_size: 73270,
    });
    const state = getCategorySelectionState(browser, new Set(), new Set([browser.display_name]), 'deep');
    expect(state.wholeSelected).toBe(true);
    expect(state.isPartialSelected).toBe(true);
    expect(state.isAllSelected).toBe(false);
    expect(state.selectedCount).toBe(6827);
    expect(state.selectedSize).toBe(68270);
  });

  it('全选跳过系统托管与锁定分类，分页分类标记整类', () => {
    const shader = makeCategory({ category: 'ShaderCache', file_count: 537 });
    const oldWindows = makeCategory({
      category: 'OldWindowsInstallation',
      system_managed: true,
      file_count: 100,
    });
    const selection = buildSelectAllSelection([shader, oldWindows], (category) => category.system_managed);
    expect(selection.selectedPaths.size).toBe(500);
    expect(selection.selectedCategoryNames.has(shader.display_name)).toBe(true);
    expect(selection.selectedCategoryNames.has(oldWindows.display_name)).toBe(false);
  });

  it('分页判定同时覆盖 has_more 与 file_count 大于已加载条数', () => {
    expect(isPagedCategory(makeCategory({ category: 'ShaderCache', has_more: true }))).toBe(true);
    expect(isPagedCategory(makeCategory({
      category: 'ShaderCache',
      files: makeFiles('ShaderCache', 10),
      file_count: 20,
      has_more: false,
    }))).toBe(true);
    expect(isPagedCategory(makeCategory({
      category: 'ShaderCache',
      files: makeFiles('ShaderCache', 10),
      file_count: 10,
    }))).toBe(false);
  });
});
