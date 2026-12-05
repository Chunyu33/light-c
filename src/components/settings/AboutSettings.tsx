// ============================================================================
// 关于页面
// ============================================================================

import { useEffect, useState } from 'react';
import { ArrowUpRight, Code2, Cpu, Download, ExternalLink, HardDrive, HelpCircle, Info, Monitor as MonitorIcon, RefreshCw, Rocket, User, Clock, ClipboardList } from 'lucide-react';
import { getVersion } from '@tauri-apps/api/app';
import { getDistributionChannel, getSystemInfo, type DistributionChannel, type SystemInfo } from '../../api/commands';
import { formatSize } from '../../utils/format';
import binlockxIcon from '../../assets/binlockx.svg';
import viapIcon from '../../assets/viap.svg';
import nanostatIcon from '../../assets/nanostat.svg';
import { useTranslation } from 'react-i18next';
import i18n from '../../i18n';
import { LIGHTC_OFFICIAL_WEBSITE_URL } from '../../config/officialLinks';

export function AboutSettings() {
  const { t } = useTranslation('settings');
  const [appVersion, setAppVersion] = useState('');
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [loadingSystemInfo, setLoadingSystemInfo] = useState(true);
  const [distributionChannel, setDistributionChannel] = useState<DistributionChannel>('installer');

  // 获取应用版本号和系统信息
  useEffect(() => {
    getVersion().then(setAppVersion).catch(() => setAppVersion(i18n.t('unknown', { ns: 'common' })));

    // 获取系统信息
    getSystemInfo()
      .then(setSystemInfo)
      .catch(err => console.error('获取系统信息失败:', err))
      .finally(() => setLoadingSystemInfo(false));

    // 便携版使用 zip 覆盖更新，关于页需要把入口文案改成作者渠道下载，避免误导用户走安装器更新。
    getDistributionChannel()
      .then(setDistributionChannel)
      .catch(err => console.error('获取发行渠道失败:', err));
  }, []);

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <h4 className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider flex items-center gap-2">
          <Info className="w-3.5 h-3.5" />
          {t('about.appInfo')}
        </h4>
        <div className="glass-block bg-[var(--bg-main)] rounded-2xl p-5">
          <div className="flex items-center gap-4">
            {/* 和标题栏、欢迎弹窗统一用项目 logo：之前这里是绿底 + C: 文字，
                rounded-2xl 的圆角（16/64 = 25%）比 logo 自身的 18.75% 更圆。
                logo 自带底色与圆角，容器只控制尺寸。 */}
            <img src="/logo.svg" alt="" aria-hidden="true" className="h-16 w-16 shrink-0 object-contain" />
            <div>
              <h3 className="text-lg font-semibold text-[var(--text-primary)]">LightC</h3>
              <p className="text-sm text-[var(--text-muted)]">{t('about.appDescription')}</p>
              <p className="text-xs text-[var(--text-faint)] mt-1">
                {t('about.version', { version: appVersion || '...' })} · {distributionChannel === 'portable' ? t('about.portable') : t('about.installer')}
              </p>
            </div>
          </div>
          {/* 官网独立成轻量入口，既位于应用信息之后，又不会抢占应用版本和更新提示的视觉焦点。 */}
          <div className="mt-4 border-t border-[var(--border-color)] pt-3">
            <a
              href={LIGHTC_OFFICIAL_WEBSITE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-[var(--bg-hover)] group"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium text-[var(--text-primary)]">{t('about.officialWebsite')}</p>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">{t('about.officialWebsiteDesc')}</p>
              </div>
              <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-[var(--brand-green)]">
                lightc.app
                <ExternalLink className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
              </span>
            </a>
          </div>
          {/* 检查更新按钮。
              与「安全与校验」里的「校验文件完整性」保持一致：整宽单行动作按钮用实心品牌绿。
              原来是淡绿底 + 绿字，同一个设置页里两个同级别操作长得不一样，
              看起来像一个是主操作、一个是未启用的次要操作。 */}
          <button
            onClick={() => window.dispatchEvent(new CustomEvent('lightc:check-update'))}
            className="mt-3 w-full flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-[var(--brand-green)] rounded-xl hover:opacity-90 transition-colors"
          >
            <RefreshCw className="w-4 h-4" />
            {/* 两个发行版共用同一个入口文案：点下去都是"看有没有新版本"，只是便携版走手动替换引导。 */}
            {t('about.checkUpdates')}
          </button>
          <p className="text-xs text-[var(--text-faint)] mt-3">
            {distributionChannel === 'portable'
              ? t('about.portableUpdateHint')
              : t('about.updateHint')}
          </p>
        </div>
      </div>

      {/* 系统信息 */}
      <div className="space-y-3">
        <h4 className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider flex items-center gap-2">
          <MonitorIcon className="w-3.5 h-3.5" />
          {t('about.systemInfo')}
        </h4>
        <div className="glass-block bg-[var(--bg-main)] rounded-2xl p-5">
          {loadingSystemInfo ? (
            <div className="flex items-center justify-center py-4">
              <RefreshCw className="w-5 h-5 text-[var(--brand-green)] animate-spin" />
              <span className="ml-2 text-sm text-[var(--text-muted)]">{t('about.loadingSystemInfo')}</span>
            </div>
          ) : systemInfo ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <MonitorIcon className="w-4 h-4 text-[var(--text-muted)]" />
                  <span className="text-sm text-[var(--text-secondary)]">{t('about.operatingSystem')}</span>
                </div>
                <span className="text-sm font-medium text-[var(--text-primary)] text-right max-w-[20.0rem] truncate" title={systemInfo.os_version}>
                  {systemInfo.os_version}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-[var(--text-muted)]" />
                  <span className="text-sm text-[var(--text-secondary)]">{t('about.architecture')}</span>
                </div>
                <span className="text-sm font-medium text-[var(--text-primary)]">{systemInfo.os_arch}</span>
              </div>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-[var(--text-muted)]" />
                  <span className="text-sm text-[var(--text-secondary)]">{t('about.processor')}</span>
                </div>
                <span className="text-sm font-medium text-[var(--text-primary)] text-right max-w-[20.0rem] truncate" title={systemInfo.cpu_info}>
                  {systemInfo.cpu_info}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-[var(--text-muted)]" />
                  <span className="text-sm text-[var(--text-secondary)]">{t('about.cpuCores')}</span>
                </div>
                <span className="text-sm font-medium text-[var(--text-primary)]">{systemInfo.cpu_cores} {t('about.cpuCores')}</span>
              </div>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-[var(--text-muted)]" />
                  <span className="text-sm text-[var(--text-secondary)]">{t('about.memory')}</span>
                </div>
                <span className="text-sm font-medium text-[var(--text-primary)]">
                  {t('about.memoryValue', { free: formatSize(systemInfo.available_memory), total: formatSize(systemInfo.total_memory) })}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <User className="w-4 h-4 text-[var(--text-muted)]" />
                  <span className="text-sm text-[var(--text-secondary)]">{t('about.computerName')}</span>
                </div>
                <span className="text-sm font-medium text-[var(--text-primary)]">{systemInfo.computer_name}</span>
              </div>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <User className="w-4 h-4 text-[var(--text-muted)]" />
                  <span className="text-sm text-[var(--text-secondary)]">{t('about.currentUser')}</span>
                </div>
                <span className="text-sm font-medium text-[var(--text-primary)]">{systemInfo.user_name}</span>
              </div>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 text-[var(--text-muted)]" />
                  <span className="text-sm text-[var(--text-secondary)]">{t('about.uptime')}</span>
                </div>
                <span className="text-sm font-medium text-[var(--text-primary)]">
                  {t('about.uptimeValue', { days: Math.floor(systemInfo.uptime_seconds / 86400), hours: Math.floor((systemInfo.uptime_seconds % 86400) / 3600), minutes: Math.floor((systemInfo.uptime_seconds % 3600) / 60) })}
                </span>
              </div>
            </div>
          ) : (
            <p className="text-sm text-[var(--text-muted)] text-center py-4">{t('about.systemInfoFailed')}</p>
          )}
        </div>
      </div>

      <div className="space-y-3">
        <h4 className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider flex items-center gap-2">
          <HelpCircle className="w-3.5 h-3.5" />
          {t('about.nameSection')}
        </h4>
        <div className="glass-block bg-[var(--bg-main)] rounded-2xl p-5">
          <p className="text-sm text-[var(--text-secondary)] leading-relaxed">{t('about.nameDescription')}</p>
        </div>
      </div>

      <div className="space-y-3">
        <h4 className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider flex items-center gap-2">
          <Code2 className="w-3.5 h-3.5" />
          {t('about.developer')}
        </h4>
        <div className="glass-block bg-[var(--bg-main)] rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm text-[var(--text-secondary)]">{t('about.author')}</span>
            {/* 作者个人主页，样式和下面的 GitHub / Source Available 保持一致 */}
            <a
              href="https://www.evan666.cc/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-medium text-[var(--brand-green)] hover:opacity-80 flex items-center gap-1"
            >
              Evan Lau
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
          {/* <div className="flex items-center justify-between">
            <span className="text-sm text-[var(--text-secondary)]">{t('about.source')}</span>
            <a
              href="https://evanspace.icu/lightc"
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-medium text-[var(--brand-green)] hover:opacity-80 flex items-center gap-1"
            >
              LightC
              <ExternalLink className="w-3 h-3" />
            </a>
          </div> */}
          <div className="flex items-center justify-between">
            <span className="text-sm text-[var(--text-secondary)]">{t('about.source')}</span>
            <a
              href="https://github.com/Chunyu33/light-c"
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-medium text-[var(--brand-green)] hover:opacity-80 flex items-center gap-1"
            >
              GitHub
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-sm text-[var(--text-secondary)]">{t('about.license')}</span>
            <a
              href="https://github.com/Chunyu33/light-c/blob/main/LICENSE"
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-medium text-[var(--brand-green)] hover:opacity-80 flex items-center gap-1"
            >
              Source Available
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>
      </div>

      {/* 更新日志 */}
      <div className="space-y-3">
        <h4 className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider flex items-center gap-2">
          <ClipboardList className="w-3.5 h-3.5" />
          {t('about.changelog')}
        </h4>
        <a
          href="https://github.com/Chunyu33/light-c/blob/main/CHANGELOG.md"
          target="_blank"
          rel="noopener noreferrer"
          className="glass-block flex items-center justify-between p-4 rounded-2xl bg-[var(--bg-main)] hover:bg-[var(--bg-hover)] transition-colors group"
        >
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg flex items-center justify-center">
              <Clock className="w-4 h-4 text-[var(--brand-green)]" />
            </div>
            <div>
              <p className="text-sm font-medium text-[var(--text-primary)]">{t('about.changelog')}</p>
              <p className="text-xs text-[var(--text-muted)]">{t('about.changelogDesc')}</p>
            </div>
          </div>
          <ExternalLink className="w-4 h-4 text-[var(--text-faint)] group-hover:text-[var(--text-muted)]" />
        </a>
      </div>

      <MoreToolsSection />

      <div className="text-center pt-4">
        <p className="text-xs text-[var(--text-faint)]">
          Copyright &copy; {new Date().getFullYear()} LightC. All rights reserved.
        </p>
      </div>
    </div>
  );
}

// 更多工具推荐放在关于页底部，用轻量入口承接同作者的其他实用工具，不打断主设置流程。
function MoreToolsSection() {
  const { t } = useTranslation('ui');
  const tools = [
    {
      name: 'Viap',
      icon: viapIcon,
      description: t('toolViapDesc'),
      downloadUrl: 'https://pan.quark.cn/s/4761ee4ba698',
      // 官网详情页：介绍比弹窗里这一句话完整得多
      detailUrl: 'https://viap.evan666.cc/',
    },
    {
      name: 'BinlockX',
      icon: binlockxIcon,
      description:
        t('toolBinlockxDesc'),
      downloadUrl: 'https://pan.quark.cn/s/4243a5142b29',
      detailUrl: 'https://binlockx.evan666.cc/',
    },
    {
      name: 'NanoStat',
      icon: nanostatIcon,
      description: t('toolNanostatDesc'),
      downloadUrl: 'https://pan.quark.cn/s/6587438bd702',
      detailUrl: 'https://nanostat.evan666.cc/',
    },
  ];

  return (
    <div className="space-y-3">
      <h4 className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider flex items-center gap-2">
        <Rocket className="w-3.5 h-3.5" />
        {t('moreTools')}
      </h4>
      <div className="space-y-3">
        {tools.map(({ name, icon, description, downloadUrl, detailUrl }) => (
          <div
            key={name}
            className="glass-block rounded-2xl bg-[var(--bg-main)] border border-[var(--border-color)] p-4"
          >
            <div className="flex items-center mb-3">
              <div className="w-8 h-8 rounded-lg flex items-center justify-center">
                {/* 使用项目原始图标，避免推荐卡片和 LightC 自身功能图标混淆。 */}
                <img src={icon} alt={`${name} ${t('toolIcon')}`} className="w-5 h-5 object-contain border border-[var(--border-color)]" />
              </div>
              <h5 className="text-sm font-semibold text-[var(--text-primary)]">{name}</h5>
            </div>
            <p className="text-sm text-[var(--text-secondary)] leading-relaxed">{description}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              {/* 详情放在下载前面：先了解、再下载，读起来是自然顺序 */}
              <a
                href={detailUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-color)] bg-[var(--bg-card)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--brand-green)] hover:border-[var(--brand-green)]/40 transition-colors"
              >
                <ArrowUpRight className="w-3.5 h-3.5" />
                {t('detail')}
              </a>
              <a
                href={downloadUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-color)] bg-[var(--bg-card)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--brand-green)] hover:border-[var(--brand-green)]/40 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                {t('download')}
              </a>
            </div>
          </div>
        ))}
      </div>
      <p className="text-[0.79rem] text-[var(--text-faint)] text-center">{t('moreToolsHint')}</p>
    </div>
  );
}
