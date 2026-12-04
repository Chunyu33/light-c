// ============================================================================
// 主题化复选框
// 统一处理勾选、半选、禁用和键盘焦点状态，避免各模块重复维护原生样式。
// 尺寸用 em 而非 rem，跟随 :root 的全局字号设置一起缩放。
// ============================================================================

import type { ChangeEvent, InputHTMLAttributes } from 'react';

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'onChange'> {
  /** 复选框状态变化回调。 */
  onChange?: (checked: boolean, event: ChangeEvent<HTMLInputElement>) => void;
  /** 半选态（分组内只有部分子项被勾选）：显示"一横"图标。
      垃圾清理 / 社交专清 / AI 工具清理的分组头需要它，避免各模块再自绘一套。 */
  indeterminate?: boolean;
  /** 锁定态（此项不可清理）：禁用并显示**红色交叉**，比单纯的禁用更明确地回答"为什么点不动"。
      与 disabled 的区别：disabled 只是暂时不可点（删除中 / 无权限），不表示这项被保护；
      locked 表示这项本身不可清理（社交专清的危险分类、大文件的高风险系统文件、右键菜单的受保护项）。 */
  locked?: boolean;
}

export function Checkbox({ className = '', indeterminate = false, locked = false, onChange, ...props }: CheckboxProps) {
  return (
    <span className="relative inline-flex h-[1.14em] w-[1.14em] shrink-0 items-center justify-center">
      <input
        {...props}
        type="checkbox"
        onChange={(event) => onChange?.(event.currentTarget.checked, event)}
        className={`peer absolute inset-0 m-0 h-full w-full cursor-pointer appearance-none rounded-[0.29em] border transition-all duration-150 focus:outline-none focus:ring-2 focus:ring-[var(--brand-green)]/25 disabled:cursor-not-allowed ${
          locked
            // 锁定：红色描边 + 淡红底，不叠 opacity —— 否则红叉会淡到看不清
            ? 'border-[var(--color-danger)]/40 bg-[var(--color-danger)]/5'
            : indeterminate
              // 半选：绿色描边 + 半透明绿底，与勾选态同色系但可区分；
              // 半选时通常 checked=false，若同时传了 checked=true 以半选图标为准。
              ? 'border-[var(--brand-green)] bg-[var(--brand-green)]/50'
              // 常规态：淡描边 + 半透明底（玻璃模式下自动半透明），勾选后整块变品牌绿
              : 'border-[var(--border-color)] bg-[var(--bg-card)] hover:border-[var(--brand-green)] checked:border-[var(--brand-green)] checked:bg-[var(--brand-green)] disabled:opacity-50'
        } ${className}`}
      />
      {locked ? (
        // 锁定图标：红色交叉，颜色走 --color-danger，深浅主题各取一套
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
          className="pointer-events-none relative z-10 h-[0.86em] w-[0.86em] text-[var(--color-danger)]"
        >
          <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth={2} />
        </svg>
      ) : indeterminate ? (
        // 半选图标不走 peer-checked 门控：半选与勾选互斥渲染
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
          className="pointer-events-none relative z-10 h-[0.86em] w-[0.86em] text-white"
        >
          <path d="M3.5 8h9" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="2" />
        </svg>
      ) : (
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
          className="pointer-events-none relative z-10 h-[0.86em] w-[0.86em] scale-75 text-white opacity-0 transition-all duration-150 peer-checked:scale-100 peer-checked:opacity-100"
        >
          <path d="m3.25 8.25 3 3 6.5-6.5" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" />
        </svg>
      )}
    </span>
  );
}

export default Checkbox;
