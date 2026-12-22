// ============================================================================
// AI 对话附件图片预览
//
// 从消息里的图片缩略图点开。全屏深色遮罩 + 右上角关闭按钮，点图片本身不关
// （否则想仔细看时一点就没了）。滚轮以鼠标位置为锚点缩放，放大后可拖动查看。
// 用 createPortal 挂到 body：AI 面板自身带 transform，内部 fixed 会被裁掉。
//
// ⚠️ transform 分层：framer-motion 的入场动画会往同一元素写 inline transform，
// 缩放/平移也写 transform —— 两边必须落在不同元素上，否则互相覆盖导致抖动。
// 入场放外层 motion.div，缩放平移放内层 img 的 style。
// ============================================================================

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { MODAL_BACKDROP_MOTION, MODAL_CARD_MOTION } from '../../utils/modalMotion';

interface AiImagePreviewProps {
  /** 图片的 data URL；空串表示关闭 */
  url: string;
  onClose: () => void;
}

interface Point {
  x: number;
  y: number;
}

interface DragState {
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  pointerId: number;
}

/** 最小 1 倍（原图已按视口适配，没必要再缩）；上限 6 倍够看文字细节。 */
const MIN_SCALE = 1;
const MAX_SCALE = 6;

export function AiImagePreview({ url, onClose }: AiImagePreviewProps) {
  const { t } = useTranslation('common');
  const { t: aiT } = useTranslation('ai');

  // 回调用 ref 透传：调用方不必为了稳定的 effect 依赖去 useCallback
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState<Point>({ x: 0, y: 0 });
  const containerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);

  // 原生 wheel 监听要读最新值，但不想每次缩放都重绑监听 —— 用 ref 镜像状态
  const scaleRef = useRef(scale);
  const offsetRef = useRef(offset);
  scaleRef.current = scale;
  offsetRef.current = offset;

  // 换一张图时重置缩放与位移，避免上一张的放大状态带到下一张
  useEffect(() => {
    if (!url) return;
    scaleRef.current = 1;
    offsetRef.current = { x: 0, y: 0 };
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, [url]);

  // ESC 关闭：和 QrZoomModal 同一套，预览只在自己打开时响应
  useEffect(() => {
    if (!url) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [url]);

  /**
   * 原生 wheel 而非 React onWheel：React 把事件委托到 root，浏览器按 passive 处理，
   * 里面 preventDefault 只会打警告而拦不住滚动。绑到具体元素显式声明 passive:false 才生效。
   * 缩放锚点取鼠标相对容器中心的坐标，保证"指针下的那一点"缩放前后不动。
   */
  useEffect(() => {
    if (!url) return;
    const container = containerRef.current;
    if (!container) return;

    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = container.getBoundingClientRect();
      const pointerX = event.clientX - rect.left - rect.width / 2;
      const pointerY = event.clientY - rect.top - rect.height / 2;

      // 不同设备的 deltaY 单位不同（像素 / 行 / 页），先归一到像素再算倍率
      const delta =
        event.deltaMode === 1
          ? event.deltaY * 16
          : event.deltaMode === 2
            ? event.deltaY * rect.height
            : event.deltaY;
      const previous = scaleRef.current;
      const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, previous * Math.exp(-delta * 0.0015)));
      if (next === previous) return;

      const ratio = next / previous;
      const current = offsetRef.current;
      const nextOffset = {
        x: pointerX - (pointerX - current.x) * ratio,
        y: pointerY - (pointerY - current.y) * ratio,
      };
      scaleRef.current = next;
      offsetRef.current = nextOffset;
      setScale(next);
      setOffset(nextOffset);
    };

    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => container.removeEventListener('wheel', handleWheel);
  }, [url]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLImageElement>) => {
    if (scale <= MIN_SCALE || event.button !== 0) return;
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: offset.x,
      originY: offset.y,
      pointerId: event.pointerId,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLImageElement>) => {
    const state = dragRef.current;
    if (!state) return;
    const next = {
      x: state.originX + event.clientX - state.startX,
      y: state.originY + event.clientY - state.startY,
    };
    offsetRef.current = next;
    setOffset(next);
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLImageElement>) => {
    const state = dragRef.current;
    if (!state) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(state.pointerId)) {
      event.currentTarget.releasePointerCapture(state.pointerId);
    }
  };

  /** 双击图片恢复 1 倍并居中，省得一下下往回滚 */
  const handleDoubleClick = () => {
    scaleRef.current = 1;
    offsetRef.current = { x: 0, y: 0 };
    setScale(1);
    setOffset({ x: 0, y: 0 });
  };

  return createPortal(
    <AnimatePresence>
      {url && (
        <motion.div
          {...MODAL_BACKDROP_MOTION}
          ref={containerRef}
          role="dialog"
          aria-modal="true"
          aria-label={aiT('previewImage')}
          /* 不加 backdrop-blur：下面 AI 面板本身带玻璃层，再叠一层既费性能又看不出差别 */
          className="fixed inset-0 z-[10055] flex items-center justify-center bg-black/85 p-[4.29em]"
          onClick={() => onCloseRef.current()}
        >
          {/* 右上角关闭按钮：必须常驻可见，不能靠用户猜"点空白处能关" */}
          <button
            type="button"
            onClick={() => onCloseRef.current()}
            aria-label={t('close')}
            title={t('close')}
            className="absolute right-[1.43em] top-[1.43em] z-10 flex h-[2.57em] w-[2.57em] items-center justify-center rounded-full border border-[var(--border-default)] bg-[var(--glass-modal-bg,var(--bg-elevated))] text-[var(--text-primary)] shadow-lg transition-colors hover:bg-[var(--bg-hover)]"
          >
            <X className="h-[1.29em] w-[1.29em]" />
          </button>

          {/* 入场动画只在外层：内层 img 的 transform 留给缩放/平移，两者不抢同一个属性 */}
          <motion.div {...MODAL_CARD_MOTION} className="flex h-full w-full items-center justify-center">
            <img
              src={url}
              alt=""
              /* 点图片本身不关闭：想放大细看时不能一点就没 */
              onClick={(event) => event.stopPropagation()}
              onDoubleClick={handleDoubleClick}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}
              className={`max-h-full max-w-full rounded-xl object-contain shadow-2xl touch-none ${
                scale > MIN_SCALE ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'
              }`}
            />
          </motion.div>

          {/* 底部操作提示：pointer-events-none 让点击与滚轮都穿透到遮罩，
              不会挡住"点空白处关闭"和滚轮缩放。水平居中用盒模型，不用 transform
              —— 外层 motion.div 自己要写 transform 做入场动画。 */}
          <p className="pointer-events-none absolute bottom-[1.43em] left-0 right-0 mx-auto w-fit max-w-[calc(100vw-2.86em)] rounded-lg border border-[var(--border-default)] bg-[var(--glass-modal-bg,var(--bg-elevated))] px-[1em] py-[0.57em] text-center text-[0.79em] leading-relaxed text-[var(--text-muted)]">
            {aiT('previewHint')}
          </p>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
