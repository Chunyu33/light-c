import { describe, expect, it } from 'vitest';
import type { FileInfo } from '../types';
import { filterRecycleFiles, estimateRecycleCleanupSeconds } from './recycleBin';

const NOW = 1_800_000_000;
const DAY = 24 * 60 * 60;

function recycleFile(overrides: Partial<FileInfo>): FileInfo {
  return {
    path: 'D:\\$Recycle.Bin\\S-1-5-21-1\\$RABC',
    name: 'file.bin',
    size: 1024,
    original_path: 'D:\\projects\\a\\file.bin',
    modified_time: NOW - DAY,
    is_dir: false,
    category: 'RecycleBin',
    ...overrides,
  };
}

describe('filterRecycleFiles', () => {
  const files = [
    recycleFile({ path: 'r1', original_path: 'D:\\projects\\node_modules\\a.js', size: 2 * 1024 * 1024, modified_time: NOW - 2 * DAY }),
    recycleFile({ path: 'r2', original_path: 'D:\\videos\\big.mkv', size: 200 * 1024 * 1024, modified_time: NOW - 40 * DAY }),
    recycleFile({ path: 'r3', original_path: null, size: 5 * 1024 * 1024, modified_time: NOW - 10 * DAY }),
  ];

  it('按原路径前缀筛选且不区分大小写', () => {
    const result = filterRecycleFiles(files, { prefix: 'd:\\projects', age: 'all', minSize: 'all' }, NOW);
    expect(result.map((file) => file.path)).toEqual(['r1']);
  });

  it('按删除时间和大小筛选', () => {
    expect(filterRecycleFiles(files, { prefix: '', age: '7d', minSize: 'all' }, NOW).map((f) => f.path)).toEqual(['r1']);
    expect(filterRecycleFiles(files, { prefix: '', age: 'older', minSize: 'all' }, NOW).map((f) => f.path)).toEqual(['r2']);
    expect(filterRecycleFiles(files, { prefix: '', age: 'all', minSize: '100m' }, NOW).map((f) => f.path)).toEqual(['r2']);
  });

  it('缺少原始路径的条目只在无前缀条件时出现', () => {
    expect(filterRecycleFiles(files, { prefix: '', age: 'all', minSize: 'all' }, NOW)).toHaveLength(3);
    expect(filterRecycleFiles(files, { prefix: 'D:\\', age: 'all', minSize: 'all' }, NOW).map((f) => f.path)).toEqual(['r1', 'r2']);
  });
});

describe('estimateRecycleCleanupSeconds', () => {
  it('按条目数给出量级估算，空列表为 0', () => {
    expect(estimateRecycleCleanupSeconds(0)).toBe(0);
    expect(estimateRecycleCleanupSeconds(300)).toBe(1);
    expect(estimateRecycleCleanupSeconds(300_000)).toBe(1000);
  });
});
