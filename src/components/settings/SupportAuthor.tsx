// ============================================================================
// 支持作者组件（设置 - 意见反馈 里的卡片）
//
// 卡片本身只负责"摆出赞赏码 + 切换"；点「点击放大」直接弹出大图预览 `QrZoomModal`，
// 不再绕一层侧边栏的赞助介绍弹窗（那个只留给侧边栏爱心入口）。
// 两个入口共用 `PaymentSwitch` 的支付方式切换，二维码与配色只有一份。
// ============================================================================

import { useState } from 'react';
import { Check, Coffee } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import wechatQr from '../../assets/r_wechat_qr.jpg';
import alipayQr from '../../assets/r_alipay_qr.jpg';
import { PaymentSwitch, type PaymentType } from '../PaymentSwitch';
import { QrZoomButton, QrZoomModal } from '../QrZoomModal';
import { SponsorListEntry } from '../SponsorListEntry';

/**
 * 卡片里赞赏码的展示尺寸（像素）。
 * 项目根字号被字号设置改成 14px，Tailwind 的 rem 尺寸会等比缩小（w-32 实际只有 112px），
 * 二维码缩到 96px 后将无法识别，因此这里用不随字号变化的像素值固定尺寸。
 */
const QR_DISPLAY_SIZE = 176;

export function SupportAuthor() {
  const { t } = useTranslation('common');
  const [paymentType, setPaymentType] = useState<PaymentType>('wechat');
  const [isTransitioning, setIsTransitioning] = useState(false);
  // 点击放大后的大图预览弹窗
  const [isZoomOpen, setIsZoomOpen] = useState(false);

  // 切换支付方式时先淡出再换图：直接换 src 会瞬间跳变，观感生硬
  const handlePaymentChange = (type: PaymentType) => {
    if (type === paymentType) return;
    setIsTransitioning(true);
    setTimeout(() => {
      setPaymentType(type);
      setIsTransitioning(false);
    }, 150);
  };

  const qrAlt = paymentType === 'wechat' ? t('wechatQr') : t('alipayQr');
  const qrSrc = paymentType === 'wechat' ? wechatQr : alipayQr;

  return (
    <>
      <div className="space-y-3">
        <h4 className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider flex items-center gap-2">
          <Coffee className="w-3.5 h-3.5" />
          {t('supportTitle')}
        </h4>
        <div className="glass-block @container bg-[var(--bg-main)] rounded-2xl p-5">
          {/* 左右两列：左列是赞赏码与支付方式切换（同属"扫码支持"这一件事），右列只放文案。
              这里用容器查询而不是视口断点：设置弹窗只占视口 76%，右侧内容区更窄，
              按视口宽度判断会在中等窗口下把文案压成一列几个字。 */}
          <div className="flex flex-col @[24rem]:flex-row items-center @[24rem]:items-start gap-5">
            {/* 左列：赞赏码、扫描提示、支付方式切换 */}
            <div className="flex flex-col items-center shrink-0">
              {/* 二维码 + 底部「点击放大」说明条合为一张卡片，点击直接开大图预览；
                  原图片下方的「点击放大，扫码支持」与说明条重复，已移除 */}
              <QrZoomButton
                src={qrSrc}
                alt={qrAlt}
                size={QR_DISPLAY_SIZE}
                fading={isTransitioning}
                onClick={() => setIsZoomOpen(true)}
              />

              {/* 支付方式切换：跟赞赏码同列，切换结果直接作用在上方图片上 */}
              <PaymentSwitch value={paymentType} onChange={handlePaymentChange} className="mt-3" />
            </div>

            {/* 右列：说明文案 + 支持要点 */}
            <div className="min-w-0 flex-1 space-y-3">
              <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
                {t('supportDesc')}
              </p>
              <ul className="space-y-1.5 text-xs text-[var(--text-muted)]">
                <li className="flex items-start gap-1.5">
                  <Check className="w-3.5 h-3.5 mt-px shrink-0 text-[var(--brand-green)]" />
                  <span>{t('supportPointDev')}</span>
                </li>
                <li className="flex items-start gap-1.5">
                  <Check className="w-3.5 h-3.5 mt-px shrink-0 text-[var(--brand-green)]" />
                  <span>{t('supportPointVoluntary')}</span>
                </li>
              </ul>
              {/* 官网赞助名单入口：和弹窗底部同一个组件，
                  让"赞助会露名"这件事在决定掏钱之前就看得到，而不是只有弹窗里有。 */}
              <SponsorListEntry />
            </div>
          </div>
        </div>
      </div>

      {/* 大图预览：直接读卡片当前选中的支付方式，点放大不用再经过赞助介绍弹窗 */}
      <QrZoomModal
        isOpen={isZoomOpen}
        onClose={() => setIsZoomOpen(false)}
        initialPayment={paymentType}
        onPaymentChange={setPaymentType}
      />
    </>
  );
}
