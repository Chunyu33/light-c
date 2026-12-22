// ============================================================================
// 主窗口尺寸持久化
// 保存用户调整后的普通窗口尺寸，避免最大化尺寸覆盖下次启动的默认尺寸。
// ============================================================================

import { useEffect } from 'react';
import { currentMonitor, getCurrentWindow, LogicalSize } from '@tauri-apps/api/window';
import { getEffectiveWindowMinimumSize, getMaximumLogicalWindowSize, prepareWindowForSavedLayout, WINDOW_MIN_SIZE } from './windowLayout';

// 窗口尺寸恢复完成的信号。主窗口是隐藏创建的，前端首帧拿到的还是配置尺寸，
// 恢复到用户保存的尺寸要等一次异步 setSize。依赖视口尺寸的浮层（AI 悬浮球）
// 必须等这个信号再出现，否则会先按临时尺寸显示在错误位置，再瞬移到正确位置。
// 正常恢复与 3 秒兜底都经过 showWindowOnce，所以在那里广播一次即可覆盖两条路径。
type WindowReadyListener = () => void;
const windowReadyListeners = new Set<WindowReadyListener>();
let windowReady = false;

/** 订阅窗口尺寸就绪；返回取消订阅函数。订阅时若已就绪会立即回调一次。 */
export function subscribeWindowReady(listener: WindowReadyListener): () => void {
  if (windowReady) {
    listener();
    return () => {};
  }
  windowReadyListeners.add(listener);
  return () => {
    windowReadyListeners.delete(listener);
  };
}

function notifyWindowReady(): void {
  if (windowReady) return;
  windowReady = true;
  windowReadyListeners.forEach((listener) => {
    try {
      listener();
    } catch (error) {
      console.error('窗口就绪通知处理失败:', error);
    }
  });
  windowReadyListeners.clear();
}

const WINDOW_STATE_STORAGE_KEY = 'c-cleanup-window-state';
const WINDOW_STATE_VERSION = 1;
const WINDOW_RESIZE_SAVE_DELAY = 250;

// 与 tauri.conf.json 保持一致，防止历史缓存把窗口恢复到不可用尺寸。
interface WindowSize {
  width: number;
  height: number;
}

interface PersistedWindowState extends WindowSize {
  version: number;
}

function readPersistedWindowSize(): WindowSize | null {
  try {
    const raw = localStorage.getItem(WINDOW_STATE_STORAGE_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<PersistedWindowState>;
    const width = Number(parsed.width);
    const height = Number(parsed.height);

    // 只接受有限正数，避免手动修改 localStorage 后向 Tauri 传入非法尺寸。
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return null;
    }

    return {
      width: Math.round(width),
      height: Math.round(height),
    };
  } catch (error) {
    console.error('读取窗口尺寸失败:', error);
    return null;
  }
}

function clampWindowSize(size: WindowSize, maximumSize: WindowSize | null, minimumSize: WindowSize): WindowSize {
  const maxWidth = Math.max(minimumSize.width, maximumSize?.width ?? Number.POSITIVE_INFINITY);
  const maxHeight = Math.max(minimumSize.height, maximumSize?.height ?? Number.POSITIVE_INFINITY);

  return {
    width: Math.min(maxWidth, Math.max(minimumSize.width, Math.round(size.width))),
    height: Math.min(maxHeight, Math.max(minimumSize.height, Math.round(size.height))),
  };
}

async function getMaximumLogicalSize(): Promise<WindowSize | null> {
  const [monitor, scaleFactor] = await Promise.all([currentMonitor(), getCurrentWindow().scaleFactor()]);
  if (!monitor || !Number.isFinite(scaleFactor) || scaleFactor <= 0) return null;

  // Tauri 的显示器工作区尺寸是物理像素，恢复窗口时需要转换为逻辑像素。
  return getMaximumLogicalWindowSize(
    { width: monitor.workArea.size.width, height: monitor.workArea.size.height },
    scaleFactor,
  );
}

export function useWindowStatePersistence(): void {
  useEffect(() => {
    const appWindow = getCurrentWindow();
    let disposed = false;
    let restoring = true;
    let resizeTimer: number | null = null;
    let unlistenResize: (() => void) | null = null;

    const persistCurrentSize = async (physicalSize?: { width: number; height: number }) => {
      try {
        // 最大化时记录到的是工作区尺寸，最小化时 Windows 会把窗口报成 144×19 这类极小值。
        // 两者都会覆盖用户真正拖出来的普通窗口尺寸，必须一起排除 ——
        // 之前只挡了最大化，用户每次最小化都把好值冲成 144×19，下次启动就被夹到最小尺寸。
        if (await appWindow.isMaximized() || await appWindow.isMinimized()) return;

        const scaleFactor = await appWindow.scaleFactor();
        const size = physicalSize ?? await appWindow.innerSize();
        if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) return;

        const width = size.width / scaleFactor;
        const height = size.height / scaleFactor;
        // 兜底：明显小于最小尺寸的读数一律当作异常状态（最小化中间态、DPI 切换），不写入。
        if (width < WINDOW_MIN_SIZE.width / 2 || height < WINDOW_MIN_SIZE.height / 2) return;

        const state: PersistedWindowState = {
          version: WINDOW_STATE_VERSION,
          width: Math.round(width),
          height: Math.round(height),
        };
        localStorage.setItem(WINDOW_STATE_STORAGE_KEY, JSON.stringify(state));
      } catch (error) {
        console.error('保存窗口尺寸失败:', error);
      }
    };

    let windowShown = false;
    const showWindowOnce = async () => {
      if (windowShown) return;
      windowShown = true;
      try {
        await appWindow.show();
        // 尺寸已经落定（正常恢复完成，或兜底 timer 到期），通知依赖视口的浮层可以出现了
        notifyWindowReady();
      } catch (error) {
        console.error('显示主窗口失败:', error);
        // 显示失败也要放行，否则悬浮球会一直不出现
        notifyWindowReady();
      }
    };
    // 窗口在 tauri.conf.json 里以隐藏状态创建，恢复尺寸后才显示：
    // 否则首帧会先按配置尺寸出现，再被最小尺寸扩张，最后才到保存值，
    // 开屏动画会连跳两次尺寸。恢复流程万一卡住也不能让窗口一直不出现，3 秒后兜底显示。
    const showFallbackTimer = window.setTimeout(() => {
      void showWindowOnce();
    }, 3000);

    const restoreWindowSize = async () => {
      try {
        await prepareWindowForSavedLayout();
        const maximumSize = await getMaximumLogicalSize();
        const minimumSize = getEffectiveWindowMinimumSize(maximumSize);
        // 没有保存值时用统一的初始尺寸（与配置、最小尺寸同一个值），并同样按工作区裁剪：
        // 小屏工作区不足 1188×792 时不会一启动就超出屏幕，大屏保持默认值不动。
        const targetSize = readPersistedWindowSize() ?? WINDOW_MIN_SIZE;
        const restoredSize = clampWindowSize(targetSize, maximumSize, minimumSize);
        await appWindow.setSize(new LogicalSize(restoredSize.width, restoredSize.height));
      } catch (error) {
        console.error('恢复窗口尺寸失败:', error);
      } finally {
        restoring = false;
        window.clearTimeout(showFallbackTimer);
        await showWindowOnce();
      }
    };

    const registerResizeListener = async () => {
      try {
        const unlisten = await appWindow.onResized(({ payload }) => {
          if (disposed || restoring) return;

          if (resizeTimer !== null) {
            window.clearTimeout(resizeTimer);
          }
          resizeTimer = window.setTimeout(() => {
            resizeTimer = null;
            void persistCurrentSize(payload);
          }, WINDOW_RESIZE_SAVE_DELAY);
        });
        if (disposed) {
          // 监听注册期间组件可能已经卸载，立即解除异步完成后才拿到的监听器。
          unlisten();
          return;
        }
        unlistenResize = unlisten;
      } catch (error) {
        console.error('监听窗口尺寸变化失败:', error);
      }
    };

    // 先注册监听再恢复尺寸，确保用户恢复后继续拖拽时不会漏掉事件。
    void registerResizeListener();
    void restoreWindowSize();

    return () => {
      disposed = true;
      restoring = true;
      window.clearTimeout(showFallbackTimer);
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }
      unlistenResize?.();
    };
  }, []);
}
