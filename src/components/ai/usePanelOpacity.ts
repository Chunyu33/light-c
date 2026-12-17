// ============================================================================
// AI 面板不透明度：顶部滑杆的值 + 持久化
//
// 只调「面板背景的 alpha」，不动正文与子元素 —— 所以是写到面板的内联
// CSS 变量 --ai-panel-opacity 上，由 glass.css 的 html.glass .ai-panel 消费。
// 非玻璃模式下不生效（面板本来就是不透明实底，没有可调的透过量）。
//
// 存 localStorage 而不是后端配置文件：和面板尺寸（usePanelSize）同属
// 「本机外观偏好」，换机器不需要跟随，也省一次配置读写与迁移。
// ============================================================================

import { useCallback, useState, type CSSProperties } from 'react';
import { useTheme, useWallpaper } from '../../contexts';

const STORAGE_KEY = 'c-cleanup-ai-panel-opacity';

/** 滑杆范围（百分比）：再低正文就糊在背景上了，最高 100% 即完全不透明。 */
export const PANEL_OPACITY_MIN = 35;
export const PANEL_OPACITY_MAX = 100;

/**
 * 主题默认不透明度（%），与 glass.css 里的 --glass-panel-alpha 一一对应：
 * 亮色 0.8、亮色+壁纸 0.72、深色 0.74。只用于滑杆初始位置与「恢复默认」。
 */
function defaultPercent(theme: 'light' | 'dark', hasWallpaper: boolean): number {
  if (theme === 'dark') return 74;
  return hasWallpaper ? 72 : 80;
}

function clampPercent(value: number): number {
  return Math.min(PANEL_OPACITY_MAX, Math.max(PANEL_OPACITY_MIN, Math.round(value)));
}

function readStoredPercent(): number | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampPercent(parsed) : null;
  } catch {
    // 存储损坏或不可用就当没设置过，退回主题默认
    return null;
  }
}

export interface UsePanelOpacityResult {
  /** 当前百分比（未自定义时是主题默认值），给滑杆显示 */
  percent: number;
  /** 贴到面板上的内联变量；未自定义时为空对象，走 CSS 主题默认 */
  style: CSSProperties;
  setPercent: (value: number) => void;
  reset: () => void;
}

export function usePanelOpacity(): UsePanelOpacityResult {
  const { theme } = useTheme();
  const { active: hasWallpaper } = useWallpaper();
  const fallback = defaultPercent(theme, hasWallpaper);
  const [stored, setStored] = useState<number | null>(() => readStoredPercent());

  const setPercent = useCallback(
    (value: number) => {
      const next = clampPercent(value);
      // 滑回主题默认值时清掉存储：否则以后切主题/加壁纸会被这个旧数值卡住，
      // 看起来像「默认值变了」。清掉后重新跟随主题。
      if (next === fallback) {
        try {
          localStorage.removeItem(STORAGE_KEY);
        } catch {
          /* 存储不可用不影响本次生效 */
        }
        setStored(null);
        return;
      }
      try {
        localStorage.setItem(STORAGE_KEY, String(next));
      } catch {
        /* 存不下就只在本次生效，不阻断调整 */
      }
      setStored(next);
    },
    [fallback],
  );

  const reset = useCallback(() => {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* 忽略存储异常，状态照常恢复 */
    }
    setStored(null);
  }, []);

  const style =
    stored === null ? {} : ({ '--ai-panel-opacity': String(stored / 100) } as CSSProperties);

  return { percent: stored ?? fallback, style, setPercent, reset };
}
