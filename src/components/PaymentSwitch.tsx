// ============================================================================
// 赞赏支付方式：类型、配色与切换控件
//
// 设置页的赞助卡片、侧边栏打开的赞助弹窗、放大预览弹窗三处共用。
// 颜色和文案只在这里定义一份，避免某个入口改成了支付宝主题色、另一个还是旧色。
// ============================================================================

import { useTranslation } from 'react-i18next';

export type PaymentType = 'wechat' | 'alipay';

/** 支付方式元数据：按钮选中后的底色与文案键 */
export const PAYMENT_OPTIONS: { type: PaymentType; activeClass: string; labelKey: string }[] = [
  { type: 'wechat', activeClass: 'bg-[#07C160]', labelKey: 'wechat' },
  { type: 'alipay', activeClass: 'bg-[#1677FF]', labelKey: 'alipay' },
];

interface PaymentSwitchProps {
  value: PaymentType;
  onChange: (type: PaymentType) => void;
  /** 外部间距由调用方决定（卡片里是 mt-3、弹窗里是 mt-[0.71em]） */
  className?: string;
}

export function PaymentSwitch({ value, onChange, className = '' }: PaymentSwitchProps) {
  const { t } = useTranslation('common');

  return (
    <div
      className={`inline-flex rounded-xl border border-[var(--border-color)] bg-[var(--bg-card)] p-1 ${className}`}
    >
      {PAYMENT_OPTIONS.map((option) => (
        <button
          key={option.type}
          type="button"
          onClick={() => onChange(option.type)}
          className={`rounded-lg px-4 py-1.5 text-xs font-medium transition-all duration-200 ${
            value === option.type
              ? `${option.activeClass} text-white shadow-sm`
              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
          }`}
        >
          {t(option.labelKey)}
        </button>
      ))}
    </div>
  );
}
