// ============================================================================
// 社交软件清理：扫描后的默认勾选规则
//
// Issue #108 的回归用例：微信 4.x 只留在 temp/RWTemp 里的一份文档，会被归到
// 「传输文件 / 谨慎清理」。它必须**可以手动勾选**，但**不能默认勾选** ——
// 否则用户一路点确认，唯一副本就没了。
// ============================================================================

import { describe, expect, it } from 'vitest';
import { filterAndSortSocialFiles, isSelectedByDefault } from './socialScanResult';
import type { SocialFileEntry } from '../api/commands';

/** 只填判定用得到的字段，其余给一个中性默认值；需要特殊字段时用 overrides 覆盖 */
function entry(riskLevel: SocialFileEntry['risk_level'], deletable: boolean, overrides: Partial<SocialFileEntry> = {}): SocialFileEntry {
  return {
    path: `C:\\data\\${riskLevel}.bin`,
    size: 1024,
    modified_time: 0,
    app_name: '微信',
    category: 'file_transfer',
    risk_level: riskLevel,
    deletable,
    ...overrides,
  };
}

describe('isSelectedByDefault', () => {
  it('传输文件（谨慎清理）可勾选，但默认不勾选', () => {
    const document = entry('medium', true);
    expect(document.deletable).toBe(true);
    expect(isSelectedByDefault(document)).toBe(false);
  });

  it('聊天记录既不可勾选，也不默认勾选', () => {
    expect(isSelectedByDefault(entry('critical', false))).toBe(false);
  });

  it('图片视频与临时缓存按既有策略默认勾选', () => {
    expect(isSelectedByDefault(entry('low', true))).toBe(true);
    expect(isSelectedByDefault(entry('none', true))).toBe(true);
  });

  it('后端标成不可删除的文件，无论什么等级都不默认勾选', () => {
    expect(isSelectedByDefault(entry('low', false))).toBe(false);
  });
});

describe('filterAndSortSocialFiles', () => {
  // 固定「当前时刻」，时间档位的边界才能精确断言
  const NOW = 1_700_000_000_000;
  const nowSec = Math.floor(NOW / 1000);
  const DAY = 86_400;

  /** 造一批覆盖各时间/大小档位的样本：路径即备注，断言里好认 */
  function sampleFiles(): SocialFileEntry[] {
    return [
      entry('low', true, { path: 'C:\\data\\large-recent.bin', size: 200 * 1024 * 1024, modified_time: nowSec - DAY }),
      entry('low', true, { path: 'C:\\data\\large-old.bin', size: 150 * 1024 * 1024, modified_time: nowSec - 100 * DAY }),
      entry('low', true, { path: 'C:\\data\\tiny-old.bin', size: 500 * 1024, modified_time: nowSec - 120 * DAY }),
      entry('low', true, { path: 'C:\\data\\tiny-recent.bin', size: 4 * 1024 * 1024, modified_time: nowSec - 3 * DAY }),
      entry('low', true, { path: 'C:\\data\\unknown-time.bin', size: 1024, modified_time: 0 }),
    ];
  }

  const noFilters = { activeSources: new Set<string>(), sizeFilter: 'all' as const, timeFilter: 'all' as const, typeFilter: 'all' as const, sortOrder: 'default' as const };

  it('无筛选时保持后端返回顺序，文件一个不少', () => {
    const files = sampleFiles();
    expect(filterAndSortSocialFiles(files, noFilters, NOW).map(f => f.path)).toEqual(files.map(f => f.path));
  });

  it('大小档位只保留不小于阈值的文件', () => {
    const visible = filterAndSortSocialFiles(sampleFiles(), { ...noFilters, sizeFilter: 'gte_100mb' }, NOW);
    expect(visible.map(f => f.path)).toEqual(['C:\\data\\large-recent.bin', 'C:\\data\\large-old.bin']);
  });

  it('时间档位「最近 N 天」与「更早」互斥，按修改时间判定', () => {
    const recent = filterAndSortSocialFiles(sampleFiles(), { ...noFilters, timeFilter: 'in_7d' }, NOW);
    expect(recent.map(f => f.path)).toEqual(['C:\\data\\large-recent.bin', 'C:\\data\\tiny-recent.bin']);

    const older = filterAndSortSocialFiles(sampleFiles(), { ...noFilters, timeFilter: 'before_90d' }, NOW);
    expect(older.map(f => f.path)).toEqual(['C:\\data\\large-old.bin', 'C:\\data\\tiny-old.bin']);
  });

  it('修改时间未知的文件只出现在「全部时间」', () => {
    for (const timeFilter of ['in_7d', 'in_30d', 'in_90d', 'before_90d'] as const) {
      const visible = filterAndSortSocialFiles(sampleFiles(), { ...noFilters, timeFilter }, NOW);
      expect(visible.some(f => f.path === 'C:\\data\\unknown-time.bin')).toBe(false);
    }
  });

  it('来源筛选按归一化 key 判定，与大小时间条件叠加', () => {
    const files = [
      entry('low', true, { path: 'C:\\data\\qq-old.bin', size: 200 * 1024 * 1024, modified_time: nowSec - 100 * DAY, app_name: 'QQ' }),
      entry('low', true, { path: 'C:\\data\\wechat-old.bin', size: 200 * 1024 * 1024, modified_time: nowSec - 100 * DAY, app_name: 'WeChat' }),
    ];
    const visible = filterAndSortSocialFiles(
      files,
      { activeSources: new Set(['qq']), sizeFilter: 'gte_100mb', timeFilter: 'before_90d', typeFilter: 'all', sortOrder: 'default' },
      NOW,
    );
    expect(visible.map(f => f.path)).toEqual(['C:\\data\\qq-old.bin']);
  });

  it('类型筛选按扩展名归类，gif 单列，大小写不敏感', () => {
    const files = [
      entry('low', true, { path: 'C:\\data\\photo.JPG' }),
      entry('low', true, { path: 'C:\\data\\clip.mp4' }),
      entry('low', true, { path: 'C:\\data\\meme.gif' }),
      entry('low', true, { path: 'C:\\data\\note.txt' }),
      entry('low', true, { path: 'C:\\data\\no-extension' }),
      entry('low', true, { path: 'C:\\data\\.hidden' }),
    ];
    expect(filterAndSortSocialFiles(files, { ...noFilters, typeFilter: 'image' }, NOW).map(f => f.path)).toEqual(['C:\\data\\photo.JPG']);
    expect(filterAndSortSocialFiles(files, { ...noFilters, typeFilter: 'video' }, NOW).map(f => f.path)).toEqual(['C:\\data\\clip.mp4']);
    expect(filterAndSortSocialFiles(files, { ...noFilters, typeFilter: 'gif' }, NOW).map(f => f.path)).toEqual(['C:\\data\\meme.gif']);
    expect(filterAndSortSocialFiles(files, { ...noFilters, typeFilter: 'other' }, NOW).map(f => f.path)).toEqual([
      'C:\\data\\note.txt', 'C:\\data\\no-extension', 'C:\\data\\.hidden',
    ]);
  });

  it('类型筛选与来源/大小条件叠加', () => {
    const files = [
      entry('low', true, { path: 'C:\\data\\qq-video.mp4', size: 200 * 1024 * 1024, app_name: 'QQ' }),
      entry('low', true, { path: 'C:\\data\\qq-photo.jpg', size: 200 * 1024 * 1024, app_name: 'QQ' }),
      entry('low', true, { path: 'C:\\data\\wechat-video.mp4', size: 200 * 1024 * 1024, app_name: 'WeChat' }),
      entry('low', true, { path: 'C:\\data\\qq-small-video.mp4', size: 1024, app_name: 'QQ' }),
    ];
    const visible = filterAndSortSocialFiles(
      files,
      { activeSources: new Set(['qq']), sizeFilter: 'gte_100mb', timeFilter: 'all', typeFilter: 'video', sortOrder: 'default' },
      NOW,
    );
    expect(visible.map(f => f.path)).toEqual(['C:\\data\\qq-video.mp4']);
  });

  it('排序：大小/时间升降序生效，时间未知的文件恒排最后', () => {
    const files = sampleFiles();
    const bySizeDesc = filterAndSortSocialFiles(files, { ...noFilters, sortOrder: 'size_desc' }, NOW);
    expect(bySizeDesc[0].path).toBe('C:\\data\\large-recent.bin');
    expect(bySizeDesc[bySizeDesc.length - 1].path).toBe('C:\\data\\unknown-time.bin');

    const byTimeAsc = filterAndSortSocialFiles(files, { ...noFilters, sortOrder: 'time_asc' }, NOW);
    expect(byTimeAsc[0].path).toBe('C:\\data\\tiny-old.bin');
    expect(byTimeAsc[byTimeAsc.length - 1].path).toBe('C:\\data\\unknown-time.bin');

    const byTimeDesc = filterAndSortSocialFiles(files, { ...noFilters, sortOrder: 'time_desc' }, NOW);
    expect(byTimeDesc[0].path).toBe('C:\\data\\large-recent.bin');
    expect(byTimeDesc[byTimeDesc.length - 1].path).toBe('C:\\data\\unknown-time.bin');
  });
});
