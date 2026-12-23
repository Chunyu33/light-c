// ============================================================================
// 赞赏码放大预览弹窗
//
// 卡片和赞助弹窗里的赞赏码只有 ~176–200px，手机扫起来容易对不上焦；
// 点「点击放大」后弹出这个更大的独立弹窗，把码放大到 ~440px 方便扫描。
//
// 不复用 `SupportModal`：那个是「赞助介绍」弹窗（文案 + 名单 + 版本号），
// 用户点放大只是想看清二维码，不该再把介绍弹窗套一层。
// ============================================================================

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { Maximize2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import wechatQr from '../assets/r_wechat_qr.jpg';
import alipayQr from '../assets/r_alipay_qr.jpg';
import { MODAL_BACKDROP_MOTION, MODAL_CARD_MOTION } from '../utils/modalMotion';
import { PaymentSwitch, type PaymentType } from './PaymentSwitch';

/**
 * 放大视图里赞赏码的边长（像素）。
 * 用 clamp + px：项目根字号被字号设置改小，rem 尺寸会跟着缩；
 * 下限 260px 保证小窗口下依然可扫，上限 440px 避免大屏上撑爆弹窗。
 */
const QR_ZOOM_SIZE = 'clamp(260px, 62vmin, 440px)';

/**
 * 可点击放大的赞赏码卡片：二维码 + 底部一行「点击放大」说明条。
 *
 * 设置页卡片与赞助弹窗共用，两处的二维码尺寸、淡出动画、提示条样式只有这一份。
 * 说明条放在图片下方而不是压在码面右下角：既不会盖住赞赏码自带的底部横幅
 * （微信「的赞赏码」/ 支付宝「Open Scan」），圆角也与卡片外框对齐，不再像贴上去的补丁。
 */
interface QrZoomButtonProps {
  src: string;
  alt: string;
  /** 二维码边长（像素）；用 px 而非 rem，根字号调小后二维码不至于缩到扫不动 */
  size: number;
  /** 切换支付方式时的淡出状态 */
  fading?: boolean;
  onClick: () => void;
}

export function QrZoomButton({ src, alt, size, fading = false, onClick }: QrZoomButtonProps) {
  const { t } = useTranslation('common');

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={t('zoom')}
      /* qr-zoom-button 是玻璃态专用语义类：这是带说明条的二维码卡片，
         不能被弹窗内的小按钮胶囊规则收成药丸（说明条会被削成弧形）。 */
      className="qr-zoom-button group block cursor-zoom-in overflow-hidden rounded-xl border border-[var(--border-color)] bg-white transition-all duration-200 hover:border-[var(--text-faint)] hover:shadow-md"
    >
      <div style={{ width: size, height: size }}>
        <img
          src={src}
          alt={alt}
          className={`h-full w-full object-contain transition-opacity duration-150 ${
            fading ? 'opacity-0' : 'opacity-100'
          }`}
        />
      </div>
      {/* 说明条是卡片的附属信息：默认弱化，hover 时底色微亮、字色加深，只做中性灰变化，不绑品牌色 */}
      <span className="flex items-center justify-center gap-1 border-t border-[var(--border-color)] py-[0.42rem] text-[0.71rem] leading-none text-[var(--text-muted)] transition-colors duration-200 group-hover:bg-[var(--bg-hover)] group-hover:text-[var(--text-primary)]">
        <Maximize2 className="h-3 w-3" />
        {t('zoom')}
      </span>
    </button>
  );
}

interface QrZoomModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** 打开时默认选中的支付方式：跟随下方卡片/弹窗当前选的那个 */
  initialPayment?: PaymentType;
  /** 在放大视图里切换支付方式后通知调用方，关掉后下面的界面保持一致 */
  onPaymentChange?: (type: PaymentType) => void;
}

export function QrZoomModal({
  isOpen,
  onClose,
  initialPayment = 'wechat',
  onPaymentChange,
}: QrZoomModalProps) {
  const { t } = useTranslation('common');
  const [paymentType, setPaymentType] = useState<PaymentType>(initialPayment);
  const [isTransitioning, setIsTransitioning] = useState(false);

  // 每次打开对齐到调用方的选择：上次在预览里切到支付宝，关掉后在卡片上又切回微信，
  // 再打开时不能还停在支付宝。
  useEffect(() => {
    if (isOpen) setPaymentType(initialPayment);
  }, [isOpen, initialPayment]);

  // 切换支付方式时先淡出再换图，和卡片 / 赞助弹窗保持同一观感
  const handlePaymentChange = (type: PaymentType) => {
    if (type === paymentType) return;
    setIsTransitioning(true);
    window.setTimeout(() => {
      setPaymentType(type);
      setIsTransitioning(false);
      onPaymentChange?.(type);
    }, 150);
  };

  // ESC 只关最上层的放大视图；嵌套在 SupportModal 上时由那边跳过自己的监听
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const qrAlt = paymentType === 'wechat' ? t('wechatQr') : t('alipayQr');
  const qrSrc = paymentType === 'wechat' ? wechatQr : alipayQr;

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        // z-[10050]：要压在 SupportModal（z-[10000]）之上，与确认类弹窗同一层。
        // 遮罩不再加模糊：它下面往往已经有一层带 backdrop-filter 的弹窗，再叠一层既费性能也没有额外观感。
        <motion.div
          {...MODAL_BACKDROP_MOTION}
          className="fixed inset-0 z-[10050] flex items-center justify-center bg-black/60"
          onClick={onClose}
        >
          <motion.div
            {...MODAL_CARD_MOTION}
            role="dialog"
            aria-modal="true"
            aria-label={t('supportTitle')}
            className="glass-dialog relative max-h-[calc(100vh-2em)] max-w-[calc(100vw-2em)] overflow-y-auto rounded-2xl bg-[var(--glass-modal-bg,var(--bg-card))] p-[1.43em] shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              onClick={onClose}
              aria-label={t('close')}
              className="absolute right-[0.86em] top-[0.86em] rounded-lg p-[0.35em] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-[1.14em] w-[1.14em]" />
            </button>

            <h3 className="mb-[0.86em] pr-[2em] text-[1.14em] font-semibold text-[var(--text-primary)]">
              {t('supportTitle')}
            </h3>

            <div className="flex flex-col items-center">
              <div
                style={{ width: QR_ZOOM_SIZE, height: QR_ZOOM_SIZE }}
                className="overflow-hidden rounded-xl border border-[var(--border-color)] bg-white"
              >
                <img
                  src={qrSrc}
                  alt={qrAlt}
                  className={`h-full w-full object-contain transition-opacity duration-150 ${
                    isTransitioning ? 'opacity-0' : 'opacity-100'
                  }`}
                />
              </div>

              {/* 放大后依然可以切微信/支付宝：不用关掉弹窗回到下面再切一次 */}
              <PaymentSwitch
                value={paymentType}
                onChange={handlePaymentChange}
                className="mt-[0.86em]"
              />
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
