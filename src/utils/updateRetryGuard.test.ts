// ============================================================================
// 自动更新自检的回归用例
//
// 起因：用户反复「更新 → 重启 → 还是旧版本」，而安装器其实被拦掉了、界面全程显示成功。
// 这里的逻辑负责把这种静默失败在下一次启动时识别出来。
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearPendingUpdate,
  compareVersion,
  recordPendingUpdate,
  takeFailedUpdateTarget,
} from './updateRetryGuard';

const store = new Map<string, string>();

beforeEach(() => {
  store.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('compareVersion', () => {
  it('按数字段比较，而不是字符串顺序', () => {
    expect(compareVersion('2.19.10', '2.19.9')).toBe(1);
    expect(compareVersion('2.9.0', '2.19.0')).toBe(-1);
  });

  it('段数不同时补零，2.19 与 2.19.0 相等', () => {
    expect(compareVersion('2.19', '2.19.0')).toBe(0);
  });

  it('版本号不合法时按相等处理，不抛异常', () => {
    expect(compareVersion('未知', '2.19.3')).toBe(0);
    expect(compareVersion('', '2.19.3')).toBe(0);
  });
});

describe('更新是否真的装上', () => {
  it('装上了：返回 null 并清掉记录', () => {
    recordPendingUpdate('2.19.4');
    expect(takeFailedUpdateTarget('2.19.4')).toBeNull();
    // 已经清掉，不会在下一次启动重复提示
    expect(takeFailedUpdateTarget('2.19.4')).toBeNull();
    expect(store.size).toBe(0);
  });

  it('装上了更高版本也算成功', () => {
    recordPendingUpdate('2.19.4');
    expect(takeFailedUpdateTarget('2.19.5')).toBeNull();
  });

  it('没装上：返回目标版本，并且记录保留到装上为止', () => {
    recordPendingUpdate('2.19.4');
    expect(takeFailedUpdateTarget('2.19.3')).toBe('2.19.4');
    // 再次启动仍然能提醒，不会提示一次就丢
    expect(takeFailedUpdateTarget('2.19.3')).toBe('2.19.4');
  });

  it('版本号还没读出来时不动记录', () => {
    recordPendingUpdate('2.19.4');
    expect(takeFailedUpdateTarget('')).toBeNull();
    expect(takeFailedUpdateTarget('未知')).toBeNull();
    expect(takeFailedUpdateTarget('2.19.3')).toBe('2.19.4');
  });

  it('安装没开始就失败时主动清掉，避免误报', () => {
    recordPendingUpdate('2.19.4');
    clearPendingUpdate();
    expect(takeFailedUpdateTarget('2.19.3')).toBeNull();
  });

  it('localStorage 不可用时静默降级，不影响启动', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    });
    expect(() => recordPendingUpdate('2.19.4')).not.toThrow();
    expect(takeFailedUpdateTarget('2.19.3')).toBeNull();
    expect(() => clearPendingUpdate()).not.toThrow();
  });
});
