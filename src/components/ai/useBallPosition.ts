// ============================================================================
// AI 悬浮球位置：自由拖拽 + 持久化
//
// 三条硬约束（都踩过）：
// 1. 不做吸附：用户要"拖哪都可以"，屏幕中间也能停（Evan 明确改过需求）。
//    唯一限制是视口内夹紧，别把球拖没了。默认位置（没拖过）仍是右侧居中且
//    跟随窗口；一旦拖过就按绝对坐标走。
// 2. 定位只写 left/top/right/bottom，绝不写 transform —— 球自己还在用
//    framer-motion 做 scale 动画，同一个元素上两处 transform 必然打架。
// 3. 拖拽尾巴不能当成点击 —— 4px 阈值 + click 拦截，否则每次拖完都会弹出面板。
// ============================================================================

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';

const STORAGE_KEY = 'c-cleanup-ai-ball-position';
/** 球的直径（h-11 w-11），夹紧要用。 */
const BALL_SIZE = 44;
/** 视口留白，跟原来的 right-5 一致。 */
const EDGE_MARGIN = 20;
/** 超过这个位移才算拖拽；小于它仍按点击处理。 */
const DRAG_THRESHOLD = 4;

/** 球左上角在视口里的坐标。拖拽中的临时位置和落盘位置都是这个形状。 */
interface BallPosition {
  x: number;
  y: number;
}

interface DragState {
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  pointerId: number;
  element: HTMLElement;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** 只保证球完整留在视口内，不往任何边吸附。 */
function clampToViewport(point: BallPosition): BallPosition {
  return {
    x: clamp(point.x, EDGE_MARGIN, Math.max(EDGE_MARGIN, window.innerWidth - BALL_SIZE - EDGE_MARGIN)),
    y: clamp(point.y, EDGE_MARGIN, Math.max(EDGE_MARGIN, window.innerHeight - BALL_SIZE - EDGE_MARGIN)),
  };
}

function readStored(): BallPosition | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BallPosition>;
    if (typeof parsed.x !== 'number' || !Number.isFinite(parsed.x)) return null;
    if (typeof parsed.y !== 'number' || !Number.isFinite(parsed.y)) return null;
    return clampToViewport({ x: parsed.x, y: parsed.y });
  } catch {
    // 存储损坏就当没存过，回到右侧居中的默认位置
    return null;
  }
}

/** 默认位置（右侧垂直居中）不落盘：窗口缩放时才能继续自适应。 */
function isDefaultPosition(position: BallPosition): boolean {
  const defaultX = window.innerWidth - BALL_SIZE - EDGE_MARGIN;
  const defaultY = (window.innerHeight - BALL_SIZE) / 2;
  return Math.abs(position.x - defaultX) < 2 && Math.abs(position.y - defaultY) < 2;
}

// 模块级 store：设置页的「恢复默认」和悬浮球不在同一棵子树里，用订阅避开层层传 props。
// 思路跟 aiConfigSignal / aiAsk 一致 —— 只广播"变了"，谁需要谁自己重新取。
let storedPosition: BallPosition | null = readStored();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): BallPosition | null {
  return storedPosition;
}

const getServerSnapshot = (): null => null;

function notify(): void {
  listeners.forEach((listener) => listener());
}

function commit(position: BallPosition | null): void {
  storedPosition = position;
  try {
    if (position) localStorage.setItem(STORAGE_KEY, JSON.stringify(position));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 存不下只影响下次启动，本次照常生效
  }
  notify();
}

/** 设置页「恢复悬浮球默认位置」调用：清掉存储并通知球回到右侧居中。 */
export function resetBallPosition(): void {
  commit(null);
}

/**
 * 把内部状态翻成内联样式。默认位置也在这里给全，调用方不必再写任何定位 class ——
 * 定位逻辑集中在 hook 里，业务组件只管外观。
 */
function resolveStyle(position: BallPosition | null, dragPoint: BallPosition | null): CSSProperties {
  const point = dragPoint ?? position;
  if (point) {
    return { left: point.x, top: point.y, right: 'auto', bottom: 'auto', margin: 0 };
  }
  // 没拖过：纯盒模型垂直居中并贴右，不用 transform（理由见文件头）
  return { right: EDGE_MARGIN, top: 0, bottom: 0, margin: 'auto' };
}

export interface UseBallPositionResult {
  /** 贴到球上的定位样式；业务组件不需要再写定位类 */
  positionStyle: CSSProperties;
  /** 正在拖拽中，业务组件可据此切光标 */
  isDragging: boolean;
  /** 包装后的点击：拖拽尾巴会被吞掉，不会误开面板 */
  handleClick: () => void;
  handlePointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  handlePointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  handlePointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  handlePointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
}

/**
 * @param onClick 真正要执行的点击逻辑（由业务组件注入，hook 不碰业务）
 */
export function useBallPosition(onClick: () => void): UseBallPositionResult {
  const position = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const [dragPoint, setDragPoint] = useState<BallPosition | null>(null);
  const onClickRef = useRef(onClick);
  const dragStateRef = useRef<DragState | null>(null);
  /** 每次 pointerdown 重置；pointerup 后若为真，紧跟着的 click 必须吞掉 */
  const draggedRef = useRef(false);

  // 回调用 ref 透传：直接捕获注册那刻的闭包，会在 handleToggle 换引用后点开旧状态
  onClickRef.current = onClick;

  // 窗口缩放后球不能留在视口外；没越界时只广播不写盘，避免拖窗口时高频同步 IO
  useEffect(() => {
    const handleResize = () => {
      if (!storedPosition) return;
      const next = clampToViewport(storedPosition);
      if (next.x !== storedPosition.x || next.y !== storedPosition.y) {
        commit(next);
      } else {
        notify();
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    // 只响应主键：右键/中键不该拖动球
    if (event.button !== 0) return;
    draggedRef.current = false;
    const element = event.currentTarget;
    const rect = element.getBoundingClientRect();
    dragStateRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: rect.left,
      originY: rect.top,
      pointerId: event.pointerId,
      element,
    };
    // 指针被系统收走（拖出窗口、触屏手势）时仍能把 move/up 送回这个元素
    element.setPointerCapture(event.pointerId);
  }, []);

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const state = dragStateRef.current;
    if (!state) return;
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    if (!draggedRef.current && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    draggedRef.current = true;
    setDragPoint(
      clampToViewport({ x: state.originX + dx, y: state.originY + dy }),
    );
  }, []);

  const handlePointerUp = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const state = dragStateRef.current;
    if (!state) return;
    dragStateRef.current = null;
    if (state.element.hasPointerCapture(state.pointerId)) {
      state.element.releasePointerCapture(state.pointerId);
    }
    setDragPoint(null);
    if (!draggedRef.current) return; // 只是点击，交给 handleClick

    // 松手就地落盘：不吸附，中间也可以停
    const next = clampToViewport({
      x: state.originX + (event.clientX - state.startX),
      y: state.originY + (event.clientY - state.startY),
    });
    // 拖回默认位置时清存储，让它继续跟随窗口自适应
    commit(isDefaultPosition(next) ? null : next);
  }, []);

  const handlePointerCancel = useCallback(() => {
    const state = dragStateRef.current;
    if (!state) return;
    dragStateRef.current = null;
    if (state.element.hasPointerCapture(state.pointerId)) {
      state.element.releasePointerCapture(state.pointerId);
    }
    // 取消不改位置、不落盘；draggedRef 交给下一次 pointerdown 重置
    setDragPoint(null);
  }, []);

  const handleClick = useCallback(() => {
    if (draggedRef.current) {
      draggedRef.current = false;
      return;
    }
    onClickRef.current();
  }, []);

  return {
    positionStyle: resolveStyle(position, dragPoint),
    isDragging: dragPoint !== null,
    handleClick,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handlePointerCancel,
  };
}
