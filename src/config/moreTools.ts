// ============================================================================
// 同作者的其他工具
//
// 设置 - 关于 的「更多实用工具」区块和侧边栏的「更多工具」弹窗共用这一份清单：
// 图标、文案 key、下载地址只在这里改一处。两边各抄一份迟早对不上 ——
// 之前关于页里是写死的数组，再抄一份到弹窗就会出现"改了官网地址只改了一边"。
// ============================================================================

import binlockxIcon from '../assets/binlockx.svg';
import nanostatIcon from '../assets/nanostat.svg';
import viapIcon from '../assets/viap.svg';
import { OFFICIAL_PROJECT_LINKS } from './officialLinks';

export interface MoreTool {
  name: string;
  icon: string;
  /** i18n key，取值在 ui 命名空间 */
  descriptionKey: string;
  /** 网盘下载地址：统一从 OFFICIAL_PROJECT_LINKS 取，地址只维护一处 */
  downloadUrl: string;
  /** 官网详情页，只有关于页展示 */
  detailUrl: string;
}

export const MORE_TOOLS: MoreTool[] = [
  {
    name: 'Viap',
    icon: viapIcon,
    descriptionKey: 'toolViapDesc',
    downloadUrl: OFFICIAL_PROJECT_LINKS.viap.quarkUrl,
    detailUrl: 'https://viap.evan666.cc/',
  },
  {
    name: 'BinlockX',
    icon: binlockxIcon,
    descriptionKey: 'toolBinlockxDesc',
    downloadUrl: OFFICIAL_PROJECT_LINKS.binlockx.quarkUrl,
    detailUrl: 'https://binlockx.evan666.cc/',
  },
  {
    name: 'NanoStat',
    icon: nanostatIcon,
    descriptionKey: 'toolNanostatDesc',
    downloadUrl: OFFICIAL_PROJECT_LINKS.nanostat.quarkUrl,
    detailUrl: 'https://nanostat.evan666.cc/',
  },
];
