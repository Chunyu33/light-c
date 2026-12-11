// ============================================================================
// 通用文件列表排序（大小 / 修改时间）的回归用例
//
// 这套语义被社交专清详情弹窗和大文件清理列表共用：
// 排序方向只作用于已知时间的差值，时间未知的文件（<= 0）恒排最后。
// ============================================================================

import { describe, expect, it } from 'vitest';
import { sortFilesBySizeOrTime } from './fileSort';

interface SampleFile {
  name: string;
  size: number;
  modifiedTime: number;
}

function file(name: string, size: number, modifiedTime: number): SampleFile {
  return { name, size, modifiedTime };
}

describe('sortFilesBySizeOrTime', () => {
  const samples = () => [
    file('large-recent', 200, 1_700_000_000),
    file('large-old', 150, 1_600_000_000),
    file('tiny-unknown', 4, 0),
    file('tiny-old', 1, 1_500_000_000),
  ];

  it('default 保持原始顺序，且不修改入参数组', () => {
    const files = samples();
    const sorted = sortFilesBySizeOrTime(files, 'default', (item) => item.modifiedTime);
    expect(sorted.map(item => item.name)).toEqual(['large-recent', 'large-old', 'tiny-unknown', 'tiny-old']);
    expect(files.map(item => item.name)).toEqual(['large-recent', 'large-old', 'tiny-unknown', 'tiny-old']);
  });

  it('大小升降序生效', () => {
    const desc = sortFilesBySizeOrTime(samples(), 'size_desc', (item) => item.modifiedTime);
    expect(desc[0].name).toBe('large-recent');
    expect(desc[desc.length - 1].name).toBe('tiny-old');

    const asc = sortFilesBySizeOrTime(samples(), 'size_asc', (item) => item.modifiedTime);
    expect(asc[0].name).toBe('tiny-old');
    expect(asc[asc.length - 1].name).toBe('large-recent');
  });

  it('时间升降序生效，时间未知的文件恒排最后', () => {
    const asc = sortFilesBySizeOrTime(samples(), 'time_asc', (item) => item.modifiedTime);
    expect(asc.map(item => item.name)).toEqual(['tiny-old', 'large-old', 'large-recent', 'tiny-unknown']);

    const desc = sortFilesBySizeOrTime(samples(), 'time_desc', (item) => item.modifiedTime);
    expect(desc.map(item => item.name)).toEqual(['large-recent', 'large-old', 'tiny-old', 'tiny-unknown']);
  });
});
