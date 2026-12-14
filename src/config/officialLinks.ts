// ============================================================================
// 作者官方渠道链接
// 远端 download.json 只用于更新这些入口；远端不可用时始终使用这里的安全兜底。
// ============================================================================

export interface OfficialProjectLinks {
  /** 项目展示名称。 */
  name: string;
  /** 作者网盘下载入口。 */
  quarkUrl: string;
  /** GitHub Releases 入口，部分项目可能暂未提供。 */
  githubReleasesUrl?: string;
}

/** 官方网站统一从配置读取，避免设置页重复硬编码并确保入口保持一致。 */
export const LIGHTC_OFFICIAL_WEBSITE_URL = 'https://lightc.app/';

/**
 * 官网各语言目录段。
 *
 * 应用内语言码是 `zh`，而站点用的是 `zh-CN` —— 直接拼 `zh` 会 404。
 * 站点只有这四个语言目录（均已上线），未知语言一律回落简体，不猜。
 */
const OFFICIAL_SITE_LOCALES: Record<string, string> = {
  zh: 'zh-CN',
  'zh-TW': 'zh-TW',
  en: 'en',
  ja: 'ja',
};

/**
 * 官网赞助名单页（页内锚点）。
 *
 * 站点是每语言一份静态页，锚点不会跨语言保留，所以语言段和 `#acknowledgements`
 * 必须一起给：`https://lightc.app/<locale>/#acknowledgements`。
 */
export function officialAcknowledgementsUrl(language: string): string {
  const locale = OFFICIAL_SITE_LOCALES[language] ?? OFFICIAL_SITE_LOCALES.zh;
  return `${LIGHTC_OFFICIAL_WEBSITE_URL}${locale}/#acknowledgements`;
}

/** 项目仓库主页。侧边栏底部与关于页共用，避免两处各写一份地址。 */
export const LIGHTC_GITHUB_URL = 'https://github.com/Chunyu33/light-c';

/** 英文更新日志（仓库里的 CHANGELOG.md）。侧边栏底部的文档入口用它。 */
export const LIGHTC_CHANGELOG_URL = 'https://github.com/Chunyu33/light-c/blob/main/CHANGELOG.md';

/** 作者维护的项目下载入口，后续新增项目只需在这里补充。 */
export const OFFICIAL_PROJECT_LINKS: Record<string, OfficialProjectLinks> = {
  lightc: {
    name: 'LightC',
    quarkUrl: 'https://pan.quark.cn/s/bce8f722bf33',
    githubReleasesUrl: 'https://github.com/Chunyu33/light-c/releases',
  },
  viap: {
    name: 'Viap',
    quarkUrl: 'https://pan.quark.cn/s/4761ee4ba698',
    githubReleasesUrl: 'https://github.com/chunyu33/viap/releases',
  },
  binlockx: {
    name: 'BinlockX',
    quarkUrl: 'https://pan.quark.cn/s/4243a5142b29',
    githubReleasesUrl: 'https://github.com/chunyu33/binlockx/releases',
  },
  nanostat: {
    name: 'NanoStat',
    quarkUrl: 'https://pan.quark.cn/s/6587438bd702',
  },
  duoduomao: {
    name: '躲躲猫',
    quarkUrl: 'https://pan.quark.cn/s/3bdd5d36b71b',
  },
};

/** 作者本人平台入口，作为远端渠道配置缺失时的固定兜底。 */
export const OFFICIAL_PLATFORM_LINKS = {
  bilibili: 'https://space.bilibili.com/387797235',
  douyin: 'https://www.douyin.com/search/Evan%E7%9A%84%E5%83%8F%E7%B4%A0%E7%A9%BA%E9%97%B4',
} as const;

/** SecuritySettings 与更新提示共用的 LightC 默认下载配置。 */
export const LIGHTC_DEFAULT_DOWNLOAD_CONFIG = {
  githubReleasesUrl: OFFICIAL_PROJECT_LINKS.lightc.githubReleasesUrl,
  netDiskUrl: OFFICIAL_PROJECT_LINKS.lightc.quarkUrl,
  bilibiliUrl: OFFICIAL_PLATFORM_LINKS.bilibili,
  douyinUrl: OFFICIAL_PLATFORM_LINKS.douyin,
} as const;
