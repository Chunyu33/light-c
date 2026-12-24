// ============================================================================
// AI 面板尺寸：可拖拽调整、一键展开/还原、持久化
//
// 注意事项：
// 1. 面板的默认尺寸由 CSS（em + 视口计算）给出；一旦写入内联 px，CSS 的
//    max-height / min-height 仍会继续约束内联值 —— 所以自定义尺寸/展开时
//    必须同时把 max-* 放开，由这里的 JS 夹紧负责"不超出视口"。
// 2. 夹紧区间：最小 320×320；最大为视口四周各留 20px（与面板 right-5/bottom-5 对齐）。
// 3. 展开状态是临时的（不落盘），避免下次打开面板直接盖住整个模块页面。
// ============================================================================

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';

const STORAGE_KEY = 'c-cleanup-ai-panel-size';

export const PANEL_MIN_WIDTH = 320;
/* 拖拽下限：头部 40 + 输入区 ~70 之后还要留出可读消息区。 */
export const PANEL_MIN_HEIGHT = 320;
/** 面板距视口边缘的间距（对应 CSS right-5 / bottom-5 = 20px）。 */
export const PANEL_VIEWPORT_GAP = 20;

export interface AiPanelSize {
  width: number;
  height: number;
}

interface ViewportSize {
  width: number;
  height: number;
}

function readStoredSize(): AiPanelSize | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AiPanelSize>;
    if (typeof parsed.width !== 'number' || typeof parsed.height !== 'number') return null;
    if (!Number.isFinite(parsed.width) || !Number.isFinite(parsed.height)) return null;
    return { width: parsed.width, height: parsed.height };
  } catch {
    // 存储损坏就当没存过，不能让面板打不开
    return null;
  }
}

/** 把尺寸夹到「当前视口允许的范围」内（导出给单测）。 */
export function clampPanelSize(
  size: AiPanelSize,
  viewportWidth: number,
  viewportHeight: number,
): AiPanelSize {
  const maxWidth = Math.max(PANEL_MIN_WIDTH, viewportWidth - PANEL_VIEWPORT_GAP * 2);
  const maxHeight = Math.max(PANEL_MIN_HEIGHT, viewportHeight - PANEL_VIEWPORT_GAP * 2);
  return {
    width: Math.min(Math.max(size.width, PANEL_MIN_WIDTH), maxWidth),
    height: Math.min(Math.max(size.height, PANEL_MIN_HEIGHT), maxHeight),
  };
}

/** 展开态尺寸：铺满可用视口，四周仍留 PANEL_VIEWPORT_GAP。 */
export function maximizedPanelSize(viewportWidth: number, viewportHeight: number): AiPanelSize {
  return clampPanelSize(
    { width: Number.MAX_SAFE_INTEGER, height: Number.MAX_SAFE_INTEGER },
    viewportWidth,
    viewportHeight,
  );
}

export interface UsePanelSizeResult {
  /** 铺到面板上的内联尺寸；默认状态返回空对象，尺寸交给 CSS（em，跟随字号设置） */
  sizeStyle: CSSProperties;
  hasCustomSize: boolean;
  isMaximized: boolean;
  startResize: (event: ReactPointerEvent<HTMLElement>) => void;
  toggleMaximize: () => void;
  resetSize: () => void;
}

/** 内联尺寸必须同时解除 CSS 的最大/最小约束，否则拖拽超过 CSS 上限会失效 */
function buildSizedStyle(size: AiPanelSize): CSSProperties {
  return {
    width: size.width,
    height: size.height,
    minWidth: 0,
    minHeight: 0,
    maxWidth: 'none',
    maxHeight: 'none',
  };
}

export function usePanelSize(): UsePanelSizeResult {
  const [viewport, setViewport] = useState<ViewportSize>(() => ({
    width: typeof window === 'undefined' ? 1280 : window.innerWidth,
    height: typeof window === 'undefined' ? 800 : window.innerHeight,
  }));
  const [size, setSize] = useState<AiPanelSize | null>(() => {
    const stored = readStoredSize();
    return stored ? clampPanelSize(stored, window.innerWidth, window.innerHeight) : null;
  });
  const [isMaximized, setIsMaximized] = useState(false);

  // 窗口缩放时同步视口并重新夹紧已保存尺寸；展开态按新视口重算即可
  useEffect(() => {
    const handleResize = () => {
      const width = window.innerWidth;
      const height = window.innerHeight;
      setViewport({ width, height });
      setSize((previous) => (previous ? clampPanelSize(previous, width, height) : previous));
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const startResize = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (isMaximized) return;
    // 面板固定在右下角，拖拽发生在左上角手柄：指针向左/上移动 = 面板变大，取反即可。
    const panel = event.currentTarget.parentElement as HTMLElement | null;
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const initial = { width: rect.width, height: rect.height };

    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);

    // 用局部变量记住最新尺寸：松手时直接读它落盘。
    // 不把 localStorage 写进 setState updater（纯函数在 StrictMode 下会执行两次）。
    let latest = initial;

    const handleMove = (moveEvent: PointerEvent) => {
      latest = clampPanelSize(
        {
          width: initial.width + (startX - moveEvent.clientX),
          height: initial.height + (startY - moveEvent.clientY),
        },
        window.innerWidth,
        window.innerHeight,
      );
      setSize(latest);
    };
    const handleUp = () => {
      // 指针被系统收走时捕获可能已经没了，直接 release 会抛
      if (handle.hasPointerCapture(event.pointerId)) {
        handle.releasePointerCapture(event.pointerId);
      }
      handle.removeEventListener('pointermove', handleMove);
      handle.removeEventListener('pointerup', handleUp);
      handle.removeEventListener('pointercancel', handleUp);
      // 松手时才落盘：拖拽过程中反复写 localStorage 是没必要的 IO
      localStorage.setItem(STORAGE_KEY, JSON.stringify(latest));
    };

    handle.addEventListener('pointermove', handleMove);
    handle.addEventListener('pointerup', handleUp);
    // 触屏手势、失焦、被弹窗打断时只会来 pointercancel，不接它监听会残留
    handle.addEventListener('pointercancel', handleUp);
  }, [isMaximized]);

  const toggleMaximize = useCallback(() => {
    setIsMaximized((previous) => !previous);
  }, []);

  const resetSize = useCallback(() => {
    localStorage.removeItem(STORAGE_KEY);
    setSize(null);
    setIsMaximized(false);
  }, []);

  const sizeStyle = useMemo<CSSProperties>(() => {
    if (isMaximized) {
      return buildSizedStyle(maximizedPanelSize(viewport.width, viewport.height));
    }
    return size ? buildSizedStyle(size) : {};
  }, [isMaximized, size, viewport.height, viewport.width]);

  return {
    sizeStyle,
    hasCustomSize: size !== null,
    isMaximized,
    startResize,
    toggleMaximize,
    resetSize,
  };
}
