// ============================================================================
// 主题上下文 - 支持浅色/深色/跟随系统
// ============================================================================

import { createContext, useContext, useEffect, useState, useCallback, type ReactNode } from 'react';
import { useGlassSpecular } from '../hooks/useGlassSpecular';

/** 主题类型 */
export type ThemeMode = 'light' | 'dark' | 'system';

/** 实际应用的主题 */
export type AppliedTheme = 'light' | 'dark';

interface ThemeContextValue {
  /** 用户选择的主题模式 */
  mode: ThemeMode;
  /** 实际应用的主题 */
  theme: AppliedTheme;
  /** 设置主题模式 */
  setMode: (mode: ThemeMode) => void;
  /** 液态玻璃外观是否开启（与明暗模式正交，默认关闭） */
  glass: boolean;
  /** 开关液态玻璃 */
  setGlass: (enabled: boolean) => void;
  /** 玻璃磨砂强度 0-100：调高背景模糊，让文字从复杂壁纸里浮出来 */
  glassMask: number;
  /** 调整玻璃磨砂强度 */
  setGlassMask: (value: number) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

const STORAGE_KEY = 'c-cleanup-theme';
/** 液态玻璃单独持久化：它与明暗模式是两个正交的轴，切换明暗不该影响这个开关 */
const GLASS_STORAGE_KEY = 'c-cleanup-glass';
/** 玻璃磨砂强度单独持久化，默认 0（保持当前观感，用户觉得文字糊了再自己调） */
const GLASS_MASK_STORAGE_KEY = 'c-cleanup-glass-mask';

/** 获取系统主题 */
function getSystemTheme(): AppliedTheme {
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'dark';
}

/** 根据模式获取实际主题 */
function resolveTheme(mode: ThemeMode): AppliedTheme {
  if (mode === 'system') {
    return getSystemTheme();
  }
  return mode;
}

interface ThemeProviderProps {
  children: ReactNode;
}

export function ThemeProvider({ children }: ThemeProviderProps) {
  // 从localStorage读取保存的主题模式
  const [mode, setModeState] = useState<ThemeMode>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'light' || saved === 'dark' || saved === 'system') {
        return saved;
      }
    }
    return 'dark'; // 默认深色主题
  });

  const [theme, setTheme] = useState<AppliedTheme>(() => resolveTheme(mode));

  // 液态玻璃默认开启（v2.16.15 起）。它现在是产品的主视觉，默认给到最好的一面；
  // 低配设备上 backdrop-filter 确实会掉帧，用户可以在「设置 - 通用」里关掉。
  //
  // 判断刻意写成「不等于 disabled」而不是「等于 enabled」：
  // 老用户本地没有这个键，这样他们升级后也能拿到新的默认值，
  // 而主动关过的用户存的是 'disabled'，不会被重新打开。
  const [glass, setGlassState] = useState<boolean>(
    () => localStorage.getItem(GLASS_STORAGE_KEY) !== 'disabled',
  );

  // 切换玻璃并持久化，写法与上面的 setMode 保持一致
  const setGlass = useCallback((enabled: boolean) => {
    setGlassState(enabled);
    localStorage.setItem(GLASS_STORAGE_KEY, enabled ? 'enabled' : 'disabled');
  }, []);

  // 磨砂强度：0-100 映射到额外的模糊半径（0 → 0px，100 → 40px）。
  // 默认 0 —— 当前这套玻璃观感是调过的，不能因为加了设置项就突然变样。
  // 上限给到 40px：主卡基础已有 30px 模糊，低频壁纸上 20px 的增量肉眼看不出来。
  const [glassMask, setGlassMaskState] = useState<number>(() => {
    const saved = Number(localStorage.getItem(GLASS_MASK_STORAGE_KEY));
    return Number.isFinite(saved) ? Math.min(100, Math.max(0, Math.floor(saved))) : 0;
  });
  const setGlassMask = useCallback((value: number) => {
    const clamped = Math.min(100, Math.max(0, Math.floor(value)));
    setGlassMaskState(clamped);
    localStorage.setItem(GLASS_MASK_STORAGE_KEY, String(clamped));
  }, []);

  // 两套变量分开注入，原因：侧栏基础没有 blur，主卡/顶栏基础已有 blur(30px) saturate(210%)。
  // 之前只注入「增量」片段，在低频壁纸上 30px 已糊到极限、再叠 saturate 肉眼分辨不出 ——
  // 用户看到的就是"只有侧栏跟着变"。现在给主卡/顶栏注入**完整 filter**，直接替换基础值。
  useEffect(() => {
    const ratio = glassMask / 100;
    const root = document.documentElement;
    // 侧栏：从清晰直接走到明显模糊
    const sideRadius = Math.round(ratio * 28);
    const sideSaturation = Math.round(100 - ratio * 60);
    root.style.setProperty(
      '--glass-mask-blur',
      `blur(${sideRadius}px) saturate(${sideSaturation}%)`,
    );
    // 主卡 / 顶栏：完整替换，0 档 = 当前观感，100 档 = 强磨砂。
    // 基础饱和深浅不同（浅 210% / 深 175%），0 档必须对齐，否则切主题会突然变色。
    const baseSaturation = theme === 'dark' ? 175 : 210;
    const panelRadius = Math.round(30 + ratio * 45);
    const panelSaturation = Math.round(baseSaturation - ratio * (baseSaturation - 25));
    root.style.setProperty(
      '--glass-panel-filter',
      `blur(${panelRadius}px) saturate(${panelSaturation}%)`,
    );
  }, [glassMask, theme]);

  // 设置主题模式
  const setMode = useCallback((newMode: ThemeMode) => {
    setModeState(newMode);
    localStorage.setItem(STORAGE_KEY, newMode);
  }, []);

  // 监听系统主题变化
  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    
    const handleChange = () => {
      if (mode === 'system') {
        setTheme(getSystemTheme());
      }
    };

    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, [mode]);

  // 当模式改变时更新实际主题
  useEffect(() => {
    setTheme(resolveTheme(mode));
  }, [mode]);

  // 应用主题到document
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.classList.remove('light', 'dark');
    document.documentElement.classList.add(theme);
  }, [theme]);

  // 玻璃开关只切换 html 上的标记类，具体配色、模糊半径和背景层都由 App.css 的 .glass 规则统一负责，
  // 这样新增表面时不需要再写任何 JS 逻辑。
  useEffect(() => {
    document.documentElement.classList.toggle('glass', glass);
  }, [glass]);

  // 低配机器自动降一档玻璃模糊（不加设置项，用户无感）：
  // Chromium 的 deviceMemory 上限封顶 8，32G 机器也只报 8，所以高配永远不会被误判成低配；
  // 内存 ≤ 4G 或逻辑核 ≤ 4 才算低配。字段缺失时按高配处理 —— 宁可多耗一点也不丢效果。
  // 只切一个标记类，具体降多少全在 glass.css 的 html.glass.glass-lite 里，与玻璃开关同一个套路。
  const [glassLite] = useState(() => {
    const nav = navigator as Navigator & { deviceMemory?: number };
    return (nav.deviceMemory ?? 8) <= 4 || navigator.hardwareConcurrency <= 4;
  });
  useEffect(() => {
    document.documentElement.classList.toggle('glass-lite', glass && glassLite);
  }, [glass, glassLite]);

  // 玻璃态下让模块卡的镜面反光跟着指针走；关闭时这个钩子不挂任何监听。
  useGlassSpecular(glass);

  return (
    <ThemeContext.Provider value={{ mode, theme, setMode, glass, setGlass, glassMask, setGlassMask }}>
      {children}
    </ThemeContext.Provider>
  );
}

/** 使用主题Hook */
export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}
