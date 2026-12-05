// 启动时的窗口尺寸协调
// 侧边栏需要稳定的内容宽度，因此在恢复窗口前先完成最小尺寸约束和必要的扩展。

import { currentMonitor, getCurrentWindow, LogicalSize, PhysicalPosition } from '@tauri-apps/api/window';

// 侧边栏包含完整功能菜单和页面内容，792px 高度可减少底部菜单被截断的情况。
// 1188×792 = 原 1080×720 放大 10%，与 tauri.conf.json 的默认窗口尺寸保持同一个值：
// 两端不一致时，启动会先按配置尺寸出现、再被最小尺寸扩张，开屏会看到尺寸跳变。
export const WINDOW_MIN_SIZE = { width: 1188, height: 792 } as const;
// 预留少量工作区边距，避免窗口贴边时被任务栏或系统缩放误判为超出屏幕。
export const WINDOW_WORK_AREA_MARGIN = 24;

interface WindowLayoutSize {
  width: number;
  height: number;
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

function toLogicalSize(physicalSize: { width: number; height: number }, scaleFactor: number): WindowLayoutSize {
  return {
    width: physicalSize.width / scaleFactor,
    height: physicalSize.height / scaleFactor,
  };
}

export function getMaximumLogicalWindowSize(
  workArea: { width: number; height: number },
  scaleFactor: number,
): WindowLayoutSize | null {
  if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) return null;

  // 工作区尺寸来自物理像素，边距也先按物理像素扣除，保证不同 DPI 下规则一致。
  return {
    width: Math.max(1, Math.floor((workArea.width - WINDOW_WORK_AREA_MARGIN) / scaleFactor)),
    height: Math.max(1, Math.floor((workArea.height - WINDOW_WORK_AREA_MARGIN) / scaleFactor)),
  };
}

export function getEffectiveWindowMinimumSize(maximumSize: WindowLayoutSize | null): WindowLayoutSize {
  if (!maximumSize) return WINDOW_MIN_SIZE;

  // 小分辨率设备无法达到设计目标时服从工作区，避免最小尺寸大于屏幕可用空间。
  return {
    width: Math.max(1, Math.min(WINDOW_MIN_SIZE.width, maximumSize.width)),
    height: Math.max(1, Math.min(WINDOW_MIN_SIZE.height, maximumSize.height)),
  };
}

interface WindowBounds {
  currentSize: WindowLayoutSize;
  maximumSize: WindowLayoutSize | null;
  outerPosition: { x: number; y: number };
  outerSize: WindowLayoutSize;
}

async function readWindowBounds(): Promise<WindowBounds> {
  const appWindow = getCurrentWindow();
  const scaleFactor = await appWindow.scaleFactor();
  if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) {
    throw new Error('无法读取当前窗口缩放比例');
  }

  const [physicalInnerSize, monitor, outerPosition, physicalOuterSize] = await Promise.all([
    appWindow.innerSize(),
    currentMonitor(),
    appWindow.outerPosition(),
    appWindow.outerSize(),
  ]);

  return {
    currentSize: toLogicalSize(physicalInnerSize, scaleFactor),
    maximumSize: monitor
      ? getMaximumLogicalWindowSize({ width: monitor.workArea.size.width, height: monitor.workArea.size.height }, scaleFactor)
      : null,
    outerPosition,
    outerSize: toLogicalSize(physicalOuterSize, scaleFactor),
  };
}

async function setWindowMinimumSize(maximumSize: WindowLayoutSize | null) {
  const minimumSize = getEffectiveWindowMinimumSize(maximumSize);
  await getCurrentWindow().setMinSize(new LogicalSize(minimumSize.width, minimumSize.height));
}

async function expandWindowForSidebar(bounds: WindowBounds, minimumSize: WindowLayoutSize): Promise<void> {
  const appWindow = getCurrentWindow();
  if (await appWindow.isMaximized()) return;

  const scaleFactor = await appWindow.scaleFactor();
  if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) return;

  const nextWidth = Math.max(bounds.currentSize.width, minimumSize.width);
  const nextHeight = Math.max(bounds.currentSize.height, minimumSize.height);
  if (nextWidth === bounds.currentSize.width && nextHeight === bounds.currentSize.height) return;

  // 当前窗口如果已经大于工作区，不因布局准备而强制缩小，避免覆盖用户主动设置的尺寸。
  const safeWidth = bounds.maximumSize
    ? Math.max(bounds.currentSize.width, Math.min(nextWidth, bounds.maximumSize.width))
    : nextWidth;
  const safeHeight = bounds.maximumSize
    ? Math.max(bounds.currentSize.height, Math.min(nextHeight, bounds.maximumSize.height))
    : nextHeight;
  const nextSize = new LogicalSize(Math.round(safeWidth), Math.round(safeHeight));
  await appWindow.setSize(nextSize);

  const monitor = await currentMonitor();
  if (!monitor) return;

  // 扩展时尽量保持窗口中心不变，并把结果限制在当前显示器工作区内，避免窗口边缘跑出屏幕。
  const nextOuterWidth = bounds.outerSize.width + (safeWidth - bounds.currentSize.width) * scaleFactor;
  const nextOuterHeight = bounds.outerSize.height + (safeHeight - bounds.currentSize.height) * scaleFactor;
  const centeredX = bounds.outerPosition.x - (nextOuterWidth - bounds.outerSize.width) / 2;
  const centeredY = bounds.outerPosition.y - (nextOuterHeight - bounds.outerSize.height) / 2;
  const workAreaLeft = monitor.workArea.position.x;
  const workAreaTop = monitor.workArea.position.y;
  const workAreaRight = workAreaLeft + monitor.workArea.size.width;
  const workAreaBottom = workAreaTop + monitor.workArea.size.height;
  // 极端情况下旧窗口本来就大于工作区，此时保留原位置，不制造反向跳动。
  const nextX = nextOuterWidth <= monitor.workArea.size.width
    ? clamp(centeredX, workAreaLeft, workAreaRight - nextOuterWidth)
    : bounds.outerPosition.x;
  const nextY = nextOuterHeight <= monitor.workArea.size.height
    ? clamp(centeredY, workAreaTop, workAreaBottom - nextOuterHeight)
    : bounds.outerPosition.y;
  if (Math.round(nextX) !== bounds.outerPosition.x || Math.round(nextY) !== bounds.outerPosition.y) {
    await appWindow.setPosition(new PhysicalPosition(Math.round(nextX), Math.round(nextY)));
  }
}

export async function prepareWindowForSavedLayout(): Promise<void> {
  const bounds = await readWindowBounds();
  const minimumSize = getEffectiveWindowMinimumSize(bounds.maximumSize);

  // 先更新最小尺寸，再扩展当前窗口，保证用户不能立即把窗口拖回不适合的宽度。
  await setWindowMinimumSize(bounds.maximumSize);
  await expandWindowForSidebar(bounds, minimumSize);
}
