// ============================================================================
// AI 悬浮球位置：自由拖拽 + 持久化
//
// 三条硬约束（都踩过）：
// 1. 不做吸附：用户要"拖哪都可以"，屏幕中间也能停（Evan 明确改过需求）。
//    唯一限制是视口内夹紧，别把球拖没了。
// 2. 定位只写 left/top/right/bottom，绝不写 transform —— 球自己还在用
//    framer-motion 做 scale 动画，同一个元素上两处 transform 必然打架。
// 3. 拖拽尾巴不能当成点击 —— 4px 阈值 + click 拦截，否则每次拖完都会弹出面板。
//
// ⚠️ 启动时序坑：主窗口在 tauri.conf.json 里是隐藏创建的，前端模块加载时窗口还是
// 配置尺寸（1188×792），之后才恢复到用户保存的尺寸。所以 readStored 不能按当时的
// innerWidth 夹紧坐标 —— 那会把用户在大窗口拖到右边的位置钉死在旧宽度上，重启后
// 球就偏了。此外靠右停放时记「距右边缘的间距」而非绝对 x，窗口变宽后仍能贴右。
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
import { subscribeWindowReady } from '../../utils/windowState';

const STORAGE_KEY = 'c-cleanup-ai-ball-position';
/** 球的直径（h-11 w-11），夹紧要用。 */
const BALL_SIZE = 44;
/** 视口留白：从 20 缩到 8，让球能拉得更靠边（Evan 反馈 20 太远）。 */
const EDGE_MARGIN = 8;
/** 判为「靠右停放」的距离阈值：落在这里就记右边缘间距，窗口变宽后继续贴右。 */
const RIGHT_ANCHOR_THRESHOLD = 28;
/** 超过这个位移才算拖拽；小于它仍按点击处理。 */
const DRAG_THRESHOLD = 4;

/** 球左上角在视口里的坐标。x/y 是落盘时的绝对坐标，渲染时按锚点重新解释。 */
interface BallPosition {
  x: number;
  y: number;
  /**
   * 靠右停放时距右边缘的间距（px）。有这个值就不按绝对 x 渲染，
   * 而是 `innerWidth - BALL_SIZE - gap`，窗口尺寸变化后自然贴右。
   */
  rightGap?: number;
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

function maxX(): number {
  return Math.max(EDGE_MARGIN, window.innerWidth - BALL_SIZE - EDGE_MARGIN);
}

function maxY(): number {
  return Math.max(EDGE_MARGIN, window.innerHeight - BALL_SIZE - EDGE_MARGIN);
}

/** 把存储状态翻成当前视口下的左上角坐标。靠右锚点在这里按实时宽度重算。 */
function toViewportPoint(position: BallPosition): { x: number; y: number } {
  const rawX =
    position.rightGap === undefined
      ? position.x
      : window.innerWidth - BALL_SIZE - position.rightGap;
  return {
    x: clamp(rawX, EDGE_MARGIN, maxX()),
    y: clamp(position.y, EDGE_MARGIN, maxY()),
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
    // 这里刻意不 clamp：模块加载时窗口可能还是隐藏的配置尺寸，
    // 现在夹紧会把用户在大窗口拖到右边的位置永久钉死在旧宽度上。
    const rightGap =
      typeof parsed.rightGap === 'number' && Number.isFinite(parsed.rightGap)
        ? parsed.rightGap
        : undefined;
    return { x: parsed.x, y: parsed.y, ...(rightGap === undefined ? {} : { rightGap }) };
  } catch {
    // 存储损坏就当没存过，回到右侧居中的默认位置
    return null;
  }
}

/** 默认位置（右侧垂直居中）不落盘：窗口缩放时才能继续自适应。 */
function isDefaultPosition(position: BallPosition): boolean {
  const point = toViewportPoint(position);
  return Math.abs(point.x - maxX()) < 2 && Math.abs(point.y - (window.innerHeight - BALL_SIZE) / 2) < 2;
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
function resolveStyle(position: BallPosition | null, dragPoint: { x: number; y: number } | null): CSSProperties {
  const point = dragPoint ?? (position ? toViewportPoint(position) : null);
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
  const [dragPoint, setDragPoint] = useState<{ x: number; y: number } | null>(null);
  // 窗口尺寸恢复完成前不显示：否则先按隐藏创建时的配置尺寸出现，再瞬移到正确位置
  const [isWindowReady, setIsWindowReady] = useState(false);
  const onClickRef = useRef(onClick);
  const dragStateRef = useRef<DragState | null>(null);
  /** 每次 pointerdown 重置；pointerup 后若为真，紧跟着的 click 必须吞掉 */
  const draggedRef = useRef(false);

  // 回调用 ref 透传：直接捕获注册那刻的闭包，会在 handleToggle 换引用后点开旧状态
  onClickRef.current = onClick;

  // 等窗口尺寸落定再显示球（见 windowState 的订阅说明）
  useEffect(() => subscribeWindowReady(() => setIsWindowReady(true)), []);

  // 窗口尺寸变化后重新解析坐标（靠右锚点要按新宽度算）。
  // 不写盘：锚点存的是间距，绝对坐标的越界修正等下次拖动时自然落盘。
  useEffect(() => {
    const handleResize = () => notify();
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
    setDragPoint({
      x: clamp(state.originX + dx, EDGE_MARGIN, maxX()),
      y: clamp(state.originY + dy, EDGE_MARGIN, maxY()),
    });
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

    const x = clamp(state.originX + (event.clientX - state.startX), EDGE_MARGIN, maxX());
    const y = clamp(state.originY + (event.clientY - state.startY), EDGE_MARGIN, maxY());
    const rightGap = window.innerWidth - BALL_SIZE - x;
    // 靠右停放：记间距而非绝对 x，窗口尺寸变化（含启动恢复尺寸）后仍然贴右。
    // 其余位置照旧记绝对坐标，中间也能停。
    const next: BallPosition = {
      x,
      y,
      ...(rightGap <= RIGHT_ANCHOR_THRESHOLD ? { rightGap } : {}),
    };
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
    positionStyle: {
      ...resolveStyle(position, dragPoint),
      // visibility 而非 opacity：未就绪时完全不接收指针事件，避免误触
      ...(isWindowReady ? {} : { visibility: 'hidden' as const }),
    },
    isDragging: dragPoint !== null,
    handleClick,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handlePointerCancel,
  };
}
