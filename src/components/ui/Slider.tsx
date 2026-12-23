// ============================================================================
// 主题化滑杆
// 与 Switch 同一套约定：原生 input 承担点击/键盘/无障碍语义，视觉层用主题变量绘制。
// 原生 range 在亮色模式下会画出近黑的轨道，和极简浅色界面冲突，所以 appearance-none
// 后自己画轨道与滑块；尺寸用 em，跟随全局字号设置。
// ============================================================================

import type { InputHTMLAttributes } from 'react';

export interface SliderProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'onChange'> {
  /** 当前值 */
  value: number;
  /** 最小值，默认 0 */
  min?: number;
  /** 最大值，默认 100 */
  max?: number;
  /** 步长，默认 5 */
  step?: number;
  /** 值变化回调 */
  onChange: (value: number) => void;
  /** 轨道宽度 class，默认 w-full；窄布局可传 w-28 等 */
  widthClass?: string;
}

export function Slider({
  value,
  min = 0,
  max = 100,
  step = 5,
  onChange,
  widthClass = 'w-full',
  className = '',
  ...props
}: SliderProps) {
  // 已填充比例：原生 range 的 thumb 中心在轨道两端各留半个滑块宽，
  // 这里按可视轨道比例算，thumb 位置用 calc 修正，避免 0%/100% 时溢出轨道。
  const safeMax = max > min ? max : min + 1;
  const percent = Math.min(100, Math.max(0, ((value - min) / (safeMax - min)) * 100));
  const thumbLeft = `calc(0.41em + (100% - 0.82em) * ${percent / 100})`;

  return (
    <span className={`relative inline-flex h-[1.1em] items-center ${widthClass} ${className}`}>
      {/* 原生 input：透明覆盖轨道，承担点击、拖动、键盘和读屏语义。
          放在最前并用 peer，让后面的装饰层能响应 focus-visible。 */}
      <input
        {...props}
        type="range"
        min={min}
        max={safeMax}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer appearance-none bg-transparent opacity-0 focus:outline-none"
      />
      {/* 轨道：未填充用 --bg-switch（亮色浅灰/深色深灰），已填充用品牌绿。
          focus-visible 时给一圈淡绿环，键盘操作才有焦点反馈。 */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-1/2 h-[0.28em] -translate-y-1/2 overflow-hidden rounded-full bg-[var(--bg-switch)] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--brand-green)]/30"
      >
        <span
          className="block h-full rounded-full bg-[var(--brand-green)]"
          style={{ width: `${percent}%` }}
        />
      </span>
      {/* 滑块：白底 + 1px 绿边，不使用阴影（项目极简约定） */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 h-[0.82em] w-[0.82em] -translate-x-1/2 -translate-y-1/2 rounded-full border border-[var(--brand-green)] bg-white"
        style={{ left: thumbLeft }}
      />
    </span>
  );
}
