// ============================================================================
// Tauri 鍛戒护璋冪敤灏佽
// 灏佽鎵€鏈変笌Rust鍚庣鐨勯€氫俊鎺ュ彛
// ============================================================================

import { invoke } from '@tauri-apps/api/core';
import type {
  DiskInfo,
  ScanResult,
  DeepJunkScanResult,
  CategoryScanResult,
  DeleteResult,
  CategoryInfo,
  ScanRequest,
  DeleteRequest,
  LargeFileEntry,
} from '../types';

export type DistributionChannel = 'installer' | 'portable';
export type VerifyIntegrityStatus =
  | 'verified'
  | 'failed'
  | 'network_error'
  | 'release_unavailable'
  | 'signature_error';

export interface VerifyIntegrityResult {
  verified: boolean;
  status: VerifyIntegrityStatus;
  version: string;
  channel: string;
  message: string;
  official_url: string;
}

/** 获取当前发行渠道；后端兼容旧 marker 和新版 manifest。 */
export async function getDistributionChannel(): Promise<DistributionChannel> {
  return invoke<DistributionChannel>('get_distribution_channel');
}

/** 打开开发者工具：标题栏 logo 连点三下的隐藏 Debug 入口，正式包同样可用。 */
export async function openDevtools(): Promise<void> {
  await invoke('open_devtools');
}

export interface StorageLocationInfo {
  distribution_channel: DistributionChannel;
  config_directory: string;
  config_file: string;
  default_data_directory: string;
  current_data_directory: string;
  data_directory_is_custom: boolean;
  portable_root?: string | null;
  webview_data_directory?: string | null;
  legacy_data_directory?: string | null;
  can_write: boolean;
  migration_available: boolean;
  migration_completed: boolean;
}

/** 获取统一的配置、数据目录和便携版迁移状态。 */
export async function getStorageLocationInfo(): Promise<StorageLocationInfo> {
  return invoke<StorageLocationInfo>('get_storage_location_info');
}

/** 便携目录写入能力诊断：不可写时数据只能临时放在 AppData。 */
export interface StorageWriteDiagnostic {
  /** 便携包（exe）所在目录，安装版为 null。 */
  portable_root?: string | null;
  /** 期望写入的数据目录（便携版即 exe 目录下的 data）。 */
  preferred_data_directory: string;
  /** 期望目录是否真的可写。 */
  preferred_writable: boolean;
  /** 是否发生了"便携目录不可写 → 回落到 AppData"。 */
  fell_back_to_app_data: boolean;
  /** 当前实际使用的数据目录是否可写。 */
  active_writable: boolean;
  reason?: string | null;
}

export async function getStorageWriteDiagnostic(): Promise<StorageWriteDiagnostic> {
  return invoke<StorageWriteDiagnostic>('get_storage_write_diagnostic');
}

/** 重试旧版便携数据迁移，后端只复制 LightC 自有数据且保留源文件。 */
export async function migrateLegacyPortableData(): Promise<StorageLocationInfo> {
  return invoke<StorageLocationInfo>('migrate_legacy_portable_data');
}

/**
 * 校验当前 LightC.exe 是否能通过官方 minisign 签名验证。
 * 网络失败由后端转换为 network_error，便于前端给出不同于篡改风险的提示。
 */
export async function verifyIntegrity(): Promise<VerifyIntegrityResult> {
  return invoke<VerifyIntegrityResult>('verify_integrity');
}

/**
 * 鑾峰彇C鐩樼鐩樹俊鎭? */
export async function getDiskInfo(): Promise<DiskInfo> {
  return invoke<DiskInfo>('get_disk_info');
}

/** 本机固定磁盘分区信息，供多盘分析模块复用。 */
export interface LocalDriveInfo {
  /** 磁盘盘符，例如 C: */
  drive_letter: string;
  /** 根路径，例如 C:\ */
  root_path: string;
  /** 卷标，可能为空 */
  volume_name: string;
  /** 文件系统，例如 NTFS */
  file_system: string;
  /** 磁盘总容量 */
  total_space: number;
  /** 已用空间 */
  used_space: number;
  /** 可用空间 */
  free_space: number;
  /** 使用率百分比 */
  usage_percent: number;
  /** 是否为系统盘 */
  is_system: boolean;
  /** MFT 扫描当前仅支持 NTFS */
  is_ntfs: boolean;
}

/** 获取本机固定磁盘分区列表。 */
export async function getLocalDrives(): Promise<LocalDriveInfo[]> {
  return invoke<LocalDriveInfo[]>('get_local_drives');
}

export interface DiskVolumeInfo {
  drive_letter: string;
  volume_name: string;
  file_system: string;
  total_space: number;
  used_space: number;
  free_space: number;
  usage_percent: number;
}

export interface DiskHealthInfo {
  number: number | null;
  model: string;
  serial_number: string;
  firmware_version: string;
  media_type: string;
  bus_type: string;
  health_status: 'Healthy' | 'Warning' | 'Unhealthy' | 'Unknown';
  operational_status: string;
  size: number;
  drive_letters: string[];
  volumes: DiskVolumeInfo[];
}

/** 获取物理磁盘基础信息和 Windows Storage 报告的健康状态。 */
export async function getDiskHealth(): Promise<DiskHealthInfo[]> {
  return invoke<DiskHealthInfo[]>('get_disk_health');
}

/**
 * 鎵ц鍨冨溇鏂囦欢鎵弿
 * @param request 鎵弿璇锋眰鍙傛暟锛堝彲閫夛級
 */
export async function scanJunkFiles(request?: ScanRequest): Promise<ScanResult> {
  return invoke<ScanResult>('scan_junk_files', { request });
}

/** Windows 更新活动状态：active 为真时前端应禁用更新缓存分类的勾选。 */
export interface WindowsUpdateStatus {
  active: boolean;
  /** 原因码：trusted_installer / wuauserv_active / winreagent_recent */
  reason: string | null;
}

/** 查询 Windows 更新是否正在进行（下载/安装/暂存写入）。 */
export async function getWindowsUpdateStatus(): Promise<WindowsUpdateStatus> {
  return invoke<WindowsUpdateStatus>('get_windows_update_status');
}

/** 扫描所有固定分区的深度垃圾，NTFS 分区优先使用 MFT。 */
/**
 * 深度扫描垃圾文件。
 * @param maxDepth 目录递归层数上限，来自设置页的「深度发现扫描深度」。
 *                 后端还会再收敛一次（1-24 内兜底），传异常值不会让扫描失控。
 */
export async function scanDeepJunkFiles(maxDepth: number): Promise<DeepJunkScanResult> {
  return invoke<DeepJunkScanResult>('scan_deep_junk_files', { maxDepth });
}

/** 取消深度垃圾扫描。 */
export async function cancelDeepJunkScan(): Promise<void> {
  return invoke<void>('cancel_deep_junk_scan');
}

/** 按需读取深度扫描分类的下一页文件。 */
export async function getDeepJunkCategoryPage(
  scanId: string,
  categoryName: string,
  offset: number,
  limit = 500,
): Promise<CategoryScanResult> {
  return invoke<CategoryScanResult>('get_deep_junk_category_page', {
    scanId,
    categoryName,
    offset,
    limit,
  });
}

/**
 * 鎵弿鍗曚釜鍒嗙被
 * @param categoryName 鍒嗙被鍚嶇О
 */
export async function scanCategory(categoryName: string): Promise<CategoryScanResult> {
  return invoke<CategoryScanResult>('scan_category', { categoryName });
}

/**
 * 鍒犻櫎鎸囧畾鏂囦欢
 * @param paths 瑕佸垹闄ょ殑鏂囦欢璺緞鍒楄〃
 */
export async function deleteFiles(paths: string[]): Promise<DeleteResult> {
  const request: DeleteRequest = { paths };
  return invoke<DeleteResult>('delete_files', { request });
}

/**
 * 鑾峰彇鎵€鏈夊彲鐢ㄧ殑娓呯悊鍒嗙被
 */
export async function getCategories(): Promise<CategoryInfo[]> {
  return invoke<CategoryInfo[]>('get_categories');
}

/**
 * 鏍煎紡鍖栨枃浠跺ぇ灏忥紙璋冪敤Rust绔級
 * @param bytes 瀛楄妭鏁? */
export async function formatSizeFromRust(bytes: number): Promise<string> {
  return invoke<string>('format_size', { bytes });
}

/**
 * 鎵撳紑Windows纾佺洏娓呯悊宸ュ叿
 */
export async function openDiskCleanup(): Promise<void> {
  return invoke<void>('open_disk_cleanup');
}

/**
 * 扫描指定磁盘的大文件
 * @param topN 返回前 N 个最大文件（10-500，默认 50）
 * @param driveLetter 目标盘符，如 C: / D:
 */
export async function scanLargeFiles(topN?: number, driveLetter?: string): Promise<LargeFileEntry[]> {
  return invoke<LargeFileEntry[]>('scan_large_files', { topN, driveLetter });
}

/**
 * 鍙栨秷澶ф枃浠舵壂鎻? */
export async function cancelLargeFileScan(): Promise<void> {
  return invoke<void>('cancel_large_file_scan');
}

/**
 * 大文件排除名单条目。
 * path 是扫描结果里的原始路径（不是 canonicalize 后的路径），
 * 后端按"忽略大小写 + 反斜杠边界"比较，因此前端只管原样回传即可。
 */
export interface BigFileExclusionEntry {
  path: string;
  addedAt: string;
}

/** 读取大文件扫描的排除名单 */
export async function listBigFileExclusions(): Promise<BigFileExclusionEntry[]> {
  return invoke<BigFileExclusionEntry[]>('list_big_file_exclusions');
}

/** 把扫描结果中的路径加入排除名单，之后的扫描不再返回它 */
export async function addBigFileExclusion(path: string): Promise<BigFileExclusionEntry> {
  return invoke<BigFileExclusionEntry>('add_big_file_exclusion', { path });
}

/** 从排除名单移除，下次扫描会重新出现 */
export async function removeBigFileExclusion(path: string): Promise<void> {
  return invoke<void>('remove_big_file_exclusion', { path });
}

/**
 * 鍦ㄦ枃浠惰祫婧愮鐞嗗櫒涓墦寮€鏂囦欢鎵€鍦ㄧ洰褰? */
export async function openInFolder(path: string): Promise<void> {
  return invoke<void>('open_in_folder', { path });
}

/**
 * 鐩存帴鎵撳紑鏂囦欢锛堜娇鐢ㄧ郴缁熼粯璁ょ▼搴忥級
 */
export async function openFile(path: string): Promise<void> {
  return invoke<void>('open_file', { path });
}

/** 打开 Windows 系统回收站视图，避免暴露内部 SID 目录。 */
export async function openRecycleBin(): Promise<void> {
  return invoke<void>('open_recycle_bin');
}

// ============================================================================
// 绯荤粺鐦﹁韩鐩稿叧
// ============================================================================

/** 绯荤粺鐦﹁韩椤圭姸鎬?*/
export interface SlimItemStatus {
  id: string;
  name: string;
  description: string;
  warning: string;
  statusText: string;
  enabled: boolean;
  size: number;
  actionable: boolean;
  actionText: string;
  /** 该项仍在后台分析（目前只有 WinSxS 两项会为 true），分析结束后由事件补推 */
  analyzing: boolean;
}

/** 绯荤粺鐦﹁韩鐘舵€佹眹鎬?*/
export interface SystemSlimStatus {
  isAdmin: boolean;
  items: SlimItemStatus[];
  totalReclaimable: number;
}

/**
 * 妫€鏌ユ槸鍚︿互绠＄悊鍛樻潈闄愯繍琛? */
export async function checkAdminPrivilege(): Promise<boolean> {
  return invoke<boolean>('check_admin_privilege');
}

/**
 * 以管理员权限重新启动当前程序。
 *
 * 走系统 UAC，用户要在弹窗里点确认。
 * @returns true = 管理员实例已拉起（当前进程随后自动退出）；false = 用户取消了 UAC
 */
export async function relaunchAsAdmin(): Promise<boolean> {
  return invoke<boolean>('relaunch_as_admin');
}

/**
 * 鑾峰彇绯荤粺鐦﹁韩鐘舵€? */
export async function getSystemSlimStatus(forceRefresh = false): Promise<SystemSlimStatus> {
  // forceRefresh：手动"重新检测"时跳过组件存储分析的 10 分钟缓存，否则点了也像没反应
  return invoke<SystemSlimStatus>('get_system_slim_status', { forceRefresh });
}

/**
 * 系统瘦身操作进度（后端事件 system-slim:progress）。
 */
export interface SlimOperationProgress {
  /** 操作项 id（hibernation / winsxs / winsxs_resetbase）。 */
  itemId: string;
  /** 阶段：preparing / running / waiting / done / error。 */
  phase: string;
  /** 面向用户的阶段说明。 */
  message: string;
  /** 0-100，0 表示暂时无法估算。 */
  percent: number;
  /** running / done / error。 */
  status: 'running' | 'done' | 'error';
  /** 已用时间（毫秒）。 */
  elapsedMs: number;
}

/**
 * 关闭休眠功能（异步执行，进度通过 system-slim:progress 事件推送）
 */
export async function disableHibernation(): Promise<string> {
  return invoke<string>('disable_hibernation');
}

/**
 * 开启休眠功能（异步执行，进度通过 system-slim:progress 事件推送）
 */
export async function enableHibernation(): Promise<string> {
  return invoke<string>('enable_hibernation');
}

/**
 * 娓呯悊 WinSxS 缁勪欢瀛樺偍
 */
export async function cleanupWinsxs(): Promise<string> {
  return invoke<string>('cleanup_winsxs');
}

/**
 * 娣卞害娓呯悊 WinSxS 缁勪欢鍩虹嚎
 */
export async function cleanupWinsxsResetbase(): Promise<string> {
  return invoke<string>('cleanup_winsxs_resetbase');
}

/**
 * 鎵撳紑绯荤粺铏氭嫙鍐呭瓨璁剧疆
 */
export async function openVirtualMemorySettings(): Promise<void> {
  return invoke<void>('open_virtual_memory_settings');
}

export async function rebuildSearchIndex(): Promise<string> {
  return invoke<string>('rebuild_search_index');
}

// ============================================================================
// 旧驱动清理 API
// ============================================================================

export interface DriverPackageInfo {
  published_name: string;
  original_name: string;
  provider_name: string;
  class_name: string;
  driver_version: string;
  family_id: string;
  signer_name: string;
  driver_store_path: string;
  device_count: number;
  active_device_count: number;
  installed_device_count: number;
  outranked_device_count: number;
  file_count: number;
  /** 驱动包目录的估算占用（字节），0 表示无法读取 */
  total_size: number;
  status: 'old_confirmed' | 'recommended' | 'in_use' | 'no_newer_version' | 'unknown';
  actionable: boolean;
  reason: string;
}

export interface DriverScanResult {
  is_admin: boolean;
  packages: DriverPackageInfo[];
  total_count: number;
  candidate_count: number;
  high_confidence_count: number;
  device_match_data_available: boolean;
}

export interface DriverDeleteDetail {
  published_name: string;
  success: boolean;
  verified_removed: boolean;
  error_message: string | null;
}

export interface DriverDeleteResult {
  backup_directory: string;
  success_count: number;
  failed_count: number;
  needs_reboot: boolean;
  details: DriverDeleteDetail[];
}

export interface DriverRestoreResult {
  backup_directory: string;
  success: boolean;
  needs_reboot: boolean;
  message: string;
}

/** 检测第三方驱动包，后端只返回经过安全分类的结果。 */
export async function scanOldDrivers(): Promise<DriverScanResult> {
  return invoke<DriverScanResult>('scan_old_drivers');
}

/** 由后端重新校验、备份并删除选中的驱动包。 */
export async function deleteOldDrivers(publishedNames: string[]): Promise<DriverDeleteResult> {
  return invoke<DriverDeleteResult>('delete_old_drivers', { publishedNames });
}

/** 递归恢复当前数据目录中所有已保存的驱动包备份。 */
export async function restoreAllDriverBackups(): Promise<DriverRestoreResult> {
  return invoke<DriverRestoreResult>('restore_all_driver_backups');
}

/** 打开当前数据目录下的独立驱动备份目录。 */
export async function openDriverBackupDir(): Promise<void> {
  return invoke<void>('open_driver_backup_dir');
}

// ============================================================================
// 鍋ュ悍璇勫垎鐩稿叧
// ============================================================================

/** 绯荤粺鍋ュ悍璇勫垎缁撴灉 */
export interface HealthScoreResult {
  score: number;
  disk_score: number;
  hibernation_score: number;
  junk_score: number;
  disk_free_percent: number;
  has_hibernation: boolean;
  hibernation_size: number;
  junk_size: number;
}

/**
 * 鑾峰彇绯荤粺鍋ュ悍璇勫垎
 */
export async function getHealthScore(driveLetter?: string): Promise<HealthScoreResult> {
  // 不传盘符时后端按系统盘算；切盘后带上选中的盘符，
  // 让磁盘空间这一维跟着顶栏走（休眠 / 垃圾仍是系统级指标）。
  return driveLetter
    ? invoke<HealthScoreResult>('get_health_score', { driveLetter })
    : invoke<HealthScoreResult>('get_health_score');
}

// ============================================================================
// 绀句氦杞欢鎵弿 - 甯﹂闄╁垎绾?// ============================================================================

/** 椋庨櫓绛夌骇 */
export type RiskLevel = 'critical' | 'medium' | 'low' | 'none';

/** 鏂囦欢鍒嗙被 */
export type FileCategory = 'chat_database' | 'image_video' | 'file_transfer' | 'temp_cache' | 'moments_cache';

/** 绀句氦杞欢鏂囦欢鏉＄洰 */
export interface SocialFileEntry {
  /** 鏂囦欢瀹屾暣璺緞 */
  path: string;
  /** 鏂囦欢澶у皬锛堝瓧鑺傦級 */
  size: number;
  /** 文件修改时间（Unix 秒级时间戳，0 表示取不到，前端按时间未知处理） */
  modified_time: number;
  /** 鎵€灞炲簲鐢ㄥ悕绉?*/
  app_name: string;
  /** 鏂囦欢鍒嗙被 */
  category: FileCategory;
  /** 椋庨櫓绛夌骇 */
  risk_level: RiskLevel;
  /** 鏄惁鍙垹闄わ紙Critical 绾у埆寮哄埗涓?false锛?*/
  deletable: boolean;
}

/** 绀句氦杞欢鍒嗙被缁熻 */
export interface SocialCategoryStats {
  /** 鍒嗙被ID */
  id: string;
  /** 鍒嗙被鍚嶇О */
  name: string;
  /** 鍒嗙被鎻忚堪 */
  description: string;
  /** 鏂囦欢鏁伴噺 */
  file_count: number;
  /** 鎬诲ぇ灏忥紙瀛楄妭锛?*/
  total_size: number;
  /** 鍙垹闄ょ殑鏂囦欢鏁伴噺 */
  deletable_count: number;
  /** 鍙垹闄ょ殑鏂囦欢澶у皬 */
  deletable_size: number;
  /** 鏂囦欢鍒楄〃 */
  files: SocialFileEntry[];
}

/** 绀句氦杞欢鎵弿缁撴灉 V2 */
export interface SocialScanResult {
  /** 鎸夊垎绫荤粺璁?*/
  categories: SocialCategoryStats[];
  /** 鎬绘枃浠舵暟 */
  total_files: number;
  /** 鎬诲ぇ灏?*/
  total_size: number;
  /** 鍙垹闄ょ殑鏂囦欢鏁?*/
  deletable_files: number;
  /** 鍙垹闄ょ殑鏂囦欢澶у皬 */
  deletable_size: number;
  /** 妫€娴嬪埌鐨勭ぞ浜よ蒋浠跺垪琛?*/
  detected_apps: string[];
  /** 阶段耗时明细（排查性能用，前端收在「耗时明细」浮层里） */
  phase_durations: SocialPhaseDuration[];
  /** 最慢的几条扫描路径（最多 5 条），按耗时降序 */
  slow_paths: SocialSlowPath[];
}

/** 社交扫描的单个阶段耗时 */
export interface SocialPhaseDuration {
  /** 阶段标识：detect（路径探测）/ categorize（遍历并分级）/ total（合计） */
  stage: string;
  /** 阶段耗时，单位毫秒 */
  duration_ms: number;
}

/**
 * 单条扫描路径的耗时明细。
 *
 * `directory_count` 是排查关键：这个模块的开销主要在「列目录」而不是「读文件」，
 * 目录数远大于文件数时（例如 QQ 的 Image：4388 个目录只有 1803 个文件），
 * 慢的原因就是 readdir 次数，看这一项就能判断。
 */
export interface SocialSlowPath {
  /** 扫描路径 */
  path: string;
  /** 所属应用 */
  app_name: string;
  /** 耗时，单位毫秒 */
  duration_ms: number;
  /** 该路径下的文件数 */
  file_count: number;
  /** 该路径下的目录数（含自身） */
  directory_count: number;
}

/**
 * 扫描社交软件缓存（带风险分级）。
 *
 * 这里保留中文说明，是为了让前端风险标签和后端分类语义保持一致，避免后续维护时误改删除策略。
 */
export async function scanSocialCache(): Promise<SocialScanResult> {
  return invoke<SocialScanResult>('scan_social_cache');
}

/** 获取风险等级的中文描述，用于社交专清列表里的风险标签展示。 */
export function getRiskLevelDescription(level: RiskLevel): string {
  switch (level) {
    case 'critical': return '危险（聊天记录）';
    case 'medium': return '谨慎清理';
    case 'low': return '建议清理';
    case 'none': return '安全清理';
  }
}

/** 获取风险等级的提示信息，用于 hover 时解释为什么这样分级。 */
export function getRiskLevelTooltip(level: RiskLevel): string {
  switch (level) {
    case 'critical': return '聊天记录数据库，删除后会永久丢失，强烈建议保留';
    case 'medium': return '可能包含重要文档或附件，请确认后再删除';
    case 'low': return '图片或视频缓存，删除后通常可重新下载';
    case 'none': return '临时缓存文件，通常可以安全删除';
  }
}

// ============================================================================
// 鍗歌浇娈嬬暀鎵弿鐩稿叧
// ============================================================================

/** 鍗歌浇娈嬬暀鎵弿缁撴灉 */
export interface LeftoverScanResult {
  /** 鍙戠幇鐨勬畫鐣欐枃浠跺す鍒楄〃 */
  leftovers: LeftoverEntry[];
  /** 鎬诲ぇ灏忥紙瀛楄妭锛?*/
  total_size: number;
  /** 鎵弿鑰楁椂锛堟绉掞級 */
  scan_duration_ms: number;
  /** 实际检查过的一级目录数（含被白名单 / 体积阈值挡掉的） */
  scanned_directories: number;
  /** 进入评分、但低于门槛被丢弃的条数 */
  below_threshold: number;
  /** 参与评分的目录里的最高置信度（0~1） */
  highest_confidence: number;
  /** 当前判定门槛（0~1），和后端同源，前端不要另写死 */
  confidence_threshold: number;
}

/** 娈嬬暀绫诲瀷 */
export type LeftoverType = 'Normal' | 'Emulator' | 'VirtualDisk' | 'RegistryOrphan';

/** 妫€娴嬪垎绫伙紙缃俊搴﹀垎绾э級 */
export type DetectionCategory = 'HighConfidenceLeftover' | 'Suspicious' | 'LikelyAppData' | 'SystemShared' | 'UpdaterCache' | 'CacheDir';

/** 鍗曚釜娈嬬暀鏉＄洰 */
export interface LeftoverEntry {
  /** 鏂囦欢澶硅矾寰?*/
  path: string;
  /** 鏂囦欢澶瑰ぇ灏忥紙瀛楄妭锛?*/
  size: number;
  /** 鍙兘鐨勮蒋浠跺悕绉?*/
  app_name: string;
  /** 鏉ユ簮绫诲瀷 */
  source: 'LocalAppData' | 'RoamingAppData' | 'LocalLowAppData' | 'ProgramData' | 'VirtualDiskFile';
  /** 鏈€鍚庝慨鏀规椂闂达紙Unix鏃堕棿鎴筹級 */
  last_modified: number;
  /** 鍖呭惈鐨勬枃浠舵暟閲?*/
  file_count: number;
  /** 鏄惁涓烘ā鎷熷櫒娈嬬暀 */
  is_emulator: boolean;
  /** 鏄惁涓鸿櫄鎷熺鐩樻枃浠?*/
  is_virtual_disk: boolean;
  /** 娈嬬暀绫诲瀷 */
  leftover_type: LeftoverType;
  /** 缃俊搴﹀垎鏁?(0.0 ~ 1.0)锛岃秺楂樿秺鍙兘鏄畫鐣?*/
  confidence: number;
  /** 妫€娴嬪垎绫?*/
  detection_category: DetectionCategory;
  /** 璇勫垎鐞嗙敱鍒楄〃锛堜腑鏂囷級 */
  reasons: string[];
}

/** 鍗歌浇娈嬬暀鍒犻櫎缁撴灉 */
export interface LeftoverDeleteResult {
  /** 鎴愬姛鍒犻櫎鐨勬枃浠跺す鏁?*/
  deleted_count: number;
  /** 閲婃斁鐨勭┖闂村ぇ灏忥紙瀛楄妭锛?*/
  deleted_size: number;
  /** 鍒犻櫎澶辫触鐨勮矾寰?*/
  failed_paths: string[];
  /** 閿欒淇℃伅鍒楄〃 */
  errors: string[];
  /** 鍥犲寘鍚彲鎵ц鏂囦欢琚烦杩囩殑璺緞锛堥渶閫氳繃娣卞害娓呯悊澶勭悊锛?*/
  skipped_executables: string[];
}

/** 用户确认保留的卸载残留路径 */
export interface LeftoverWhitelistEntry {
  path: string;
  addedAt: string;
}

/**
 * 鎵弿鍗歌浇娈嬬暀
 * 鎵弿 AppData 鍜?ProgramData 涓凡鍗歌浇杞欢閬楃暀鐨勫绔嬫枃浠跺す
 * @param deepScan 鏄惁鍚敤娣卞害鎵弿妯″紡锛堟壂鎻忔ā鎷熷櫒娈嬬暀銆佽櫄鎷熺鐩樻枃浠剁瓑锛? */
export async function scanUninstallLeftovers(deepScan?: boolean): Promise<LeftoverScanResult> {
  return invoke<LeftoverScanResult>('scan_uninstall_leftovers', { deepScan });
}

/**
 * 鍒犻櫎鍗歌浇娈嬬暀鏂囦欢澶? * @param paths 瑕佸垹闄ょ殑鏂囦欢澶硅矾寰勫垪琛? */
export async function deleteLeftoverFolders(paths: string[]): Promise<LeftoverDeleteResult> {
  return invoke<LeftoverDeleteResult>('delete_leftover_folders', { paths });
}

/** 获取卸载残留用户白名单 */
export async function listLeftoverWhitelist(): Promise<LeftoverWhitelistEntry[]> {
  return invoke<LeftoverWhitelistEntry[]>('list_leftover_whitelist');
}

/** 将扫描结果路径加入卸载残留白名单 */
export async function addLeftoverWhitelistEntry(path: string): Promise<LeftoverWhitelistEntry> {
  return invoke<LeftoverWhitelistEntry>('add_leftover_whitelist_entry', { path });
}

/** 移除卸载残留路径保护 */
export async function removeLeftoverWhitelistEntry(path: string): Promise<void> {
  return invoke<void>('remove_leftover_whitelist_entry', { path });
}

// ============================================================================
// 娉ㄥ唽琛ㄥ啑浣欐壂鎻忕浉鍏?(v3 鈥?纭繃婊ゆ敹鏁?
// ============================================================================

/** 娉ㄥ唽琛ㄦ壂鎻忕粨鏋?*/
export interface RegistryScanResult {
  entries: RegistryEntry[];
  total_count: number;
  scan_duration_ms: number;
  /** 条目超过展示上限时为 true：全量已扫描，仅展示截断后的列表 */
  truncated: boolean;
}

/** 鍗曚釜娉ㄥ唽琛ㄦ潯鐩?*/
export interface RegistryEntry {
  /** HKCR\Applications 涓嬬殑瀹屾暣璺緞 */
  path: string;
  /** 搴旂敤绋嬪簭鍚?*/
  name: string;
  /** 鍏宠仈鐨勪笉瀛樺湪鐨勫彲鎵ц鏂囦欢璺緞 */
  associated_path: string;
  /** 闂鎻忚堪 */
  issue: string;
  /** 同一关联 exe 注册的其他应用键路径，删除与备份时一并处理 */
  related_paths: string[];
}

/** 娉ㄥ唽琛ㄥ垹闄ょ粨鏋?*/
export interface RegistryDeleteResult {
  backup_path: string;
  deleted_count: number;
  failed_entries: string[];
  errors: string[];
  /** 因权限不足（HKLM 级残留，需管理员）而失败的条目数 */
  permission_denied_count: number;
}

/**
 * 鎵弿娉ㄥ唽琛ㄥ啑浣? * 鍙壂鎻?MUI 缂撳瓨鍜?HKCR\Applications锛岄€氳繃閾佽瘉鏉′欢杩囨护
 */
export async function scanRegistryRedundancy(): Promise<RegistryScanResult> {
  return invoke<RegistryScanResult>('scan_registry_redundancy');
}

/**
 * 澶囦唤骞跺垹闄ゆ敞鍐岃〃鏉＄洰
 * @param entries 瑕佸垹闄ょ殑娉ㄥ唽琛ㄦ潯鐩垪琛? */
export async function deleteRegistryEntries(entries: RegistryEntry[]): Promise<RegistryDeleteResult> {
  return invoke<RegistryDeleteResult>('delete_registry_entries', { entries });
}

/**
 * 鎵撳紑娉ㄥ唽琛ㄥ浠界洰褰? */
export async function openRegistryBackupDir(): Promise<void> {
  return invoke<void>('open_registry_backup_dir');
}

// ============================================================================
// 澧炲己鍒犻櫎 API - 鏀寔閿佸畾鏂囦欢澶勭悊鍜岀墿鐞嗗ぇ灏忚绠?// ============================================================================

/** 鍒犻櫎澶辫触鍘熷洜 */
export type DeleteFailureReason = 
  | 'NotFound'
  | 'PermissionDenied'
  | 'FileLocked'
  | 'SystemProtected'
  | 'OutOfScope'
  | 'MarkedForReboot'
  | { Other: string };

/** 鍗曚釜鏂囦欢鍒犻櫎缁撴灉 */
export interface FileDeleteResult {
  /** 鏂囦欢璺緞 */
  path: string;
  /** 鏄惁鎴愬姛鍒犻櫎 */
  success: boolean;
  /** 閫昏緫澶у皬锛堟枃浠跺唴瀹瑰ぇ灏忥級 */
  logical_size: number;
  /** 鐗╃悊澶у皬锛堝疄闄呯鐩樺崰鐢級 */
  physical_size: number;
  /** 澶辫触鍘熷洜 */
  failure_reason: DeleteFailureReason | null;
  /** 鏄惁鏍囪涓洪噸鍚垹闄?*/
  marked_for_reboot: boolean;
}

/** 澧炲己鍒犻櫎缁撴灉 */
export interface EnhancedDeleteResult {
  /** 鎴愬姛鍒犻櫎鐨勬枃浠舵暟 */
  success_count: number;
  /** 澶辫触鐨勬枃浠舵暟 */
  failed_count: number;
  /** 鏍囪涓洪噸鍚垹闄ょ殑鏂囦欢鏁?*/
  reboot_pending_count: number;
  /** 瀹為檯閲婃斁鐨勭墿鐞嗙┖闂达紙瀛楄妭锛?*/
  freed_physical_size: number;
  /** 閫昏緫澶у皬鎬昏 */
  freed_logical_size: number;
  /** 璺宠繃鐨勬枃浠跺ぇ灏?*/
  skipped_size: number;
  /** 璇︾粏鐨勬枃浠跺垹闄ょ粨鏋?*/
  file_results: FileDeleteResult[];
  /** 鏄惁闇€瑕侀噸鍚畬鎴愭竻鐞?*/
  needs_reboot: boolean;
  /** 汇总消息（WeChat 风格） */
  summary_message: string;
  /** 清理过程的警告提示（如深度扫描会话过期导致的降级），正常删除时为 null */
  warning?: string | null;
  /** 是否因用户点击停止而提前结束（已处理的条目结果仍然有效） */
  cancelled: boolean;
}

/**
 * 澧炲己鍒犻櫎鏂囦欢
 * 鏀寔鐗╃悊澶у皬璁＄畻銆侀攣瀹氭枃浠跺鐞嗐€佽缁嗗け璐ュ師鍥犲弽棣? * @param paths 瑕佸垹闄ょ殑鏂囦欢璺緞鍒楄〃
 */
export async function enhancedDeleteFiles(paths: string[]): Promise<EnhancedDeleteResult> {
  return invoke<EnhancedDeleteResult>('enhanced_delete_files', { paths });
}

/** 请求停止正在进行的删除，后端在条目之间检查取消标记。 */
export async function cancelDelete(): Promise<void> {
  return invoke<void>('cancel_delete');
}

export interface DeepJunkDeleteOptions {
  /** 深度扫描会话 ID，用于在后端取出未分页返回的完整分类文件。 */
  scanId?: string;
  /** 当前页全部选中且分类仍有分页时，按分类删除完整扫描结果。 */
  categoryNames?: string[];
  /** 用户在完整分类中取消选中的路径，保留接口以避免误删。 */
  excludedPaths?: string[];
}

/** 删除深度扫描结果，后端会重新校验路径规则并展开完整分类。 */
export async function deleteDeepJunkFiles(
  paths: string[],
  options: DeepJunkDeleteOptions = {},
): Promise<EnhancedDeleteResult> {
  return invoke<EnhancedDeleteResult>('delete_deep_junk_files', {
    paths,
    // Tauri 命令参数默认使用 camelCase；传 snake_case 会被命令层忽略，导致只删除当前页。
    scanId: options.scanId,
    categoryNames: options.categoryNames,
    excludedPaths: options.excludedPaths,
  });
}

/**
 * 鑾峰彇鏂囦欢鐨勭墿鐞嗗ぇ灏忥紙鎸夌皣瀵归綈锛? * @param logicalSize 閫昏緫澶у皬锛堝瓧鑺傦級
 */
export async function getPhysicalSize(logicalSize: number): Promise<number> {
  return invoke<number>('get_physical_size', { logicalSize });
}

/**
 * 妫€鏌ヨ矾寰勬槸鍚﹂渶瑕佺鐞嗗憳鏉冮檺
 * @param path 鏂囦欢璺緞
 */
export async function checkAdminForPath(path: string): Promise<boolean> {
  return invoke<boolean>('check_admin_for_path', { path });
}

/**
 * 鑾峰彇澶辫触鍘熷洜鐨勭敤鎴峰弸濂芥弿杩? */
export function getFailureReasonMessage(reason: DeleteFailureReason | null): string {
  if (!reason) return '';
  switch (reason) {
    case 'NotFound': return '文件不存在';
    case 'PermissionDenied': return '权限不足';
    case 'FileLocked': return '文件被系统占用';
    case 'SystemProtected': return '系统保护文件';
    case 'OutOfScope': return '不在清理范围内';
    case 'MarkedForReboot': return '已标记重启后删除';
    // Other 携带后端逐层尝试的原始错误（如 os error 5），仅在 tooltip 展示；
    // 列表内统一显示简短"删除失败"，避免冗长的系统错误打扰用户。
    default: return '删除失败';
  }
}

/**
 * 鑾峰彇澶辫触鍘熷洜鐨勮缁嗘彁绀猴紙鐢ㄤ簬 tooltip锛? */
export function getFailureReasonTooltip(reason: DeleteFailureReason | null): string {
  if (!reason) return '';
  switch (reason) {
    case 'NotFound': return '该文件可能已被其他程序删除';
    case 'PermissionDenied': return '需要管理员权限才能删除此文件';
    case 'FileLocked': return '文件正在被系统或其他程序使用，将在重启后删除';
    case 'SystemProtected': return '这是系统关键文件，删除可能导致系统不稳定';
    case 'OutOfScope': return '该文件不在安全清理范围内';
    case 'MarkedForReboot': return '文件已标记，将在下次重启时自动删除';
    default: return typeof reason === 'object' && 'Other' in reason ? reason.Other : '未知错误';
  }
}

// ============================================================================
// 姘镐箙鍒犻櫎 API - 鍗歌浇娈嬬暀娣卞害娓呯悊
// ============================================================================

/** 瀹夊叏妫€鏌ョ粨鏋滅被鍨?*/
export type SafetyCheckResult = 
  | 'Safe'  // 閫氳繃鎵€鏈夋鏌ワ紝鍙互瀹夊叏鍒犻櫎
  | { FoundInRegistry: { matched_field: string; matched_value: string } }
  | { ContainsExecutables: { files: string[] } }
  | { InProtectedPath: { reason: string } };

/** 鍗曚釜娈嬬暀鐨勬案涔呭垹闄ょ粨鏋?*/
export interface LeftoverPermanentDeleteDetail {
  /** 鏂囦欢澶硅矾寰?*/
  path: string;
  /** 鏄惁鎴愬姛鍒犻櫎 */
  success: boolean;
  /** 鍒犻櫎鐨勬枃浠舵暟閲?*/
  deleted_files: number;
  /** 閲婃斁鐨勭┖闂达紙瀛楄妭锛?*/
  freed_size: number;
  /** 澶辫触鍘熷洜 */
  failure_reason: string | null;
  /** 鏄惁鏍囪涓洪噸鍚垹闄?*/
  marked_for_reboot: boolean;
  /** 鏄惁闇€瑕佷汉宸ュ鏍?*/
  needs_manual_review: boolean;
  /** 瀹夊叏妫€鏌ョ粨鏋?*/
  safety_check: SafetyCheckResult;
}

/** 姘镐箙鍒犻櫎鐨勬€讳綋缁撴灉 */
export interface PermanentDeleteResult {
  /** 鎴愬姛鍒犻櫎鐨勬枃浠跺す鏁?*/
  success_count: number;
  /** 澶辫触鐨勬枃浠跺す鏁?*/
  failed_count: number;
  /** 闇€瑕佷汉宸ュ鏍哥殑鏁伴噺 */
  manual_review_count: number;
  /** 鏍囪涓洪噸鍚垹闄ょ殑鏁伴噺 */
  reboot_pending_count: number;
  /** 瀹為檯閲婃斁鐨勭┖闂达紙瀛楄妭锛?*/
  freed_size: number;
  /** 鍚勬枃浠跺す鐨勮缁嗙粨鏋?*/
  details: LeftoverPermanentDeleteDetail[];
  /** 鍒犻櫎鑰楁椂锛堟绉掞級 */
  duration_ms: number;
}

/**
 * 姘镐箙鍒犻櫎鍗歌浇娈嬬暀锛堟繁搴︽竻鐞嗭級
 * 
 * 鈿狅笍 璀﹀憡锛氭鎿嶄綔灏嗙洿鎺ヤ粠纾佺洏姘镐箙鍒犻櫎鏂囦欢锛屼笉鍙仮澶嶏紒
 * 
 * 鎵ц鍒犻櫎鍓嶄細杩涜涓夐噸瀹夊叏妫€鏌ワ細
 * 1. 娉ㄥ唽琛ㄦ鏌?- 纭鐩綍涓嶅湪浠讳綍宸插畨瑁呯▼搴忎腑
 * 2. 鍙墽琛屾枃浠舵鏌?- 鎵弿 .exe/.dll/.sys 鏂囦欢锛屽彂鐜板垯璺宠繃
 * 3. 鏍稿績鐧藉悕鍗曟鏌?- 纭繚璺緞涓嶅湪绯荤粺鍏抽敭鐩綍鍐? * 
 * @param paths 瑕佹案涔呭垹闄ょ殑鏂囦欢澶硅矾寰勫垪琛? */
export async function deleteLeftoversPermanent(
  paths: string[],
  /**
   * 是否放行「目录里含可执行文件」。默认 false。
   *
   * 只在用户在结果弹窗里明确点过「强制删除」时为 true：白名单与系统目录保护
   * 始终生效，放开的只是「有 .exe/.dll/.sys 就拒绝」这一道。
   */
  allowExecutables = false,
): Promise<PermanentDeleteResult> {
  return invoke<PermanentDeleteResult>('delete_leftovers_permanent', { paths, allowExecutables });
}

/**
 * 鎵ц鍗曚釜璺緞鐨勫畨鍏ㄦ鏌? * 鍦ㄧ敤鎴风‘璁ゅ垹闄ゅ墠锛屽彲浠ュ厛璋冪敤姝ゆ帴鍙ｆ鏌ヨ矾寰勬槸鍚﹀畨鍏? * @param path 瑕佹鏌ョ殑鏂囦欢澶硅矾寰? */
export async function checkLeftoverSafety(path: string): Promise<SafetyCheckResult> {
  return invoke<SafetyCheckResult>('check_leftover_safety', { path });
}

/**
 * 鑾峰彇瀹夊叏妫€鏌ョ粨鏋滅殑鐢ㄦ埛鍙嬪ソ鎻忚堪
 */
export function getSafetyCheckMessage(result: SafetyCheckResult): string {
  if (result === 'Safe') return '瀹夊叏';
  if (typeof result === 'object') {
    if ('FoundInRegistry' in result) {
      return `娉ㄥ唽琛ㄤ腑瀛樺湪鍖归厤: ${result.FoundInRegistry.matched_field} = ${result.FoundInRegistry.matched_value}`;
    }
    if ('ContainsExecutables' in result) {
      const files = result.ContainsExecutables.files;
      const count = files.length;
      const preview = files.slice(0, 3).join(', ');
      return count > 3 
        ? `包含 ${count} 个可执行文件: ${preview} 等`
        : `鍖呭惈鍙墽琛屾枃浠? ${preview}`;
    }
    if ('InProtectedPath' in result) {
      return `绯荤粺淇濇姢璺緞: ${result.InProtectedPath.reason}`;
    }
  }
  return '未知状态';
}

/**
 * 妫€鏌ュ畨鍏ㄦ鏌ョ粨鏋滄槸鍚﹀畨鍏? */
export function isSafetyCheckPassed(result: SafetyCheckResult): boolean {
  return result === 'Safe';
}

// ============================================================================
// 绯荤粺淇℃伅 API
// ============================================================================

/** 绯荤粺淇℃伅 */
export interface SystemInfo {
  /** 鎿嶄綔绯荤粺鍚嶇О */
  os_name: string;
  /** 鎿嶄綔绯荤粺鐗堟湰 */
  os_version: string;
  /** 绯荤粺鏋舵瀯 */
  os_arch: string;
  /** 璁＄畻鏈哄悕绉?*/
  computer_name: string;
  /** 鐢ㄦ埛鍚?*/
  user_name: string;
  /** CPU 淇℃伅 */
  cpu_info: string;
  /** CPU 鏍稿績鏁?*/
  cpu_cores: number;
  /** 鎬诲唴瀛橈紙瀛楄妭锛?*/
  total_memory: number;
  /** 鍙敤鍐呭瓨锛堝瓧鑺傦級 */
  available_memory: number;
  /** 绯荤粺鍚姩鏃堕棿锛堢锛?*/
  uptime_seconds: number;
}

/**
 * 鑾峰彇绯荤粺淇℃伅
 */
export async function getSystemInfo(): Promise<SystemInfo> {
  return invoke<SystemInfo>('get_system_info');
}

// ============================================================================
// 娓呯悊鏃ュ織鐩稿叧 API
// ============================================================================

/**
 * 娓呯悊鏃ュ織鏉＄洰杈撳叆
 */
export interface CleanupLogEntryInput {
  /** 娓呯悊妯″潡鍒嗙被 */
  category: string;
  /** 鏂囦欢璺緞 */
  path: string;
  /** 鏂囦欢澶у皬锛堝瓧鑺傦級 */
  size: number;
  /** 鏄惁鎴愬姛 */
  success: boolean;
  /** 閿欒淇℃伅锛堝彲閫夛級 */
  error_message?: string;
}

/**
 * 娓呯悊鍘嗗彶鎽樿
 */
export interface CleanupHistorySummary {
  /** 鏃ュ織鏂囦欢鍚?*/
  filename: string;
  /** 浼氳瘽寮€濮嬫椂闂?*/
  session_start: string;
  /** 浼氳瘽缁撴潫鏃堕棿 */
  session_end: string;
  /** 鎬绘枃浠舵暟 */
  total_files: number;
  /** 鎴愬姛鏁?*/
  success_count: number;
  /** 澶辫触鏁?*/
  failed_count: number;
  /** 鎬婚噴鏀剧┖闂达紙瀛楄妭锛?*/
  total_freed_bytes: number;
}

const APP_SETTINGS_STORAGE_KEY = 'c-cleanup-settings';
const DEFAULT_CLEANUP_LOG_RETENTION = 10;

function getCleanupLogRetentionSetting(): number {
  if (typeof window === 'undefined') {
    return DEFAULT_CLEANUP_LOG_RETENTION;
  }

  try {
    const raw = window.localStorage.getItem(APP_SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_CLEANUP_LOG_RETENTION;
    const parsed = JSON.parse(raw) as { cleanupLogRetention?: unknown };
    const count = Math.floor(Number(parsed.cleanupLogRetention) || DEFAULT_CLEANUP_LOG_RETENTION);
    // 前端读取本地设置时也做边界收敛，后端仍会二次校验，避免手动篡改 localStorage。
    return Math.min(100, Math.max(1, count));
  } catch {
    return DEFAULT_CLEANUP_LOG_RETENTION;
  }
}

/**
 * 璁板綍娓呯悊鎿嶄綔鍒版棩蹇楁枃浠? * @param entries 娓呯悊璁板綍鏁扮粍
 */
export async function recordCleanupAction(entries: CleanupLogEntryInput[]): Promise<string> {
  return invoke<string>('record_cleanup_action', {
    entries,
    maxLogFiles: getCleanupLogRetentionSetting(),
  });
}

/**
 * 鎵撳紑鏃ュ織鏂囦欢澶? */
export async function openLogsFolder(): Promise<void> {
  return invoke<void>('open_logs_folder');
}

/**
 * 鑾峰彇娓呯悊鍘嗗彶璁板綍鍒楄〃
 */
export async function getCleanupHistory(): Promise<CleanupHistorySummary[]> {
  return invoke<CleanupHistorySummary[]>('get_cleanup_history');
}

// ============================================================================
// 澶х洰褰曞垎鏋愮浉鍏?API
// ============================================================================

/**
 * 澶х洰褰曟潯鐩俊鎭? */
export interface HotspotEntry {
  /** 鏂囦欢澶瑰畬鏁磋矾寰?*/
  path: string;
  /** 鏂囦欢澶瑰悕绉?*/
  name: string;
  /** 鎬诲ぇ灏忥紙瀛楄妭锛?*/
  total_size: number;
  /** 鏂囦欢鏁伴噺 */
  file_count: number;
  /** 鏈€鍚庝慨鏀规椂闂达紙Unix 鏃堕棿鎴筹紝姣锛?*/
  last_modified: number;
  /** 鐖剁洰褰曠被鍨嬶紙Local/Roaming/LocalLow/System/Program 绛夛級 */
  parent_type: string;
  /** 鏄惁涓虹紦瀛樼洰褰?*/
  is_cache: boolean;
  /** 鏄惁涓虹▼搴忕洰褰?*/
  is_program: boolean;
  /** 鏄惁鍙畨鍏ㄦ竻鐞嗭紙娣卞害鎵弿妯″紡涓嬪己鍒朵负 false锛?*/
  is_safe_to_clean: boolean;
  /** 鏄惁涓虹郴缁熶繚鎶ょ洰褰曪紙榛戝悕鍗曠洰褰曪級 */
  is_protected: boolean;
  /** 瀛愮洰褰曞垪琛紙鏅鸿兘涓嬮捇锛氬綋鐩綍 >5GB 涓?>1000 鏂囦欢鏃讹紝灞曠ず鍓?3 涓渶澶у瓙鐩綍锛?*/
  children: HotspotEntry[];
  /** 褰撳墠鐩綍鐨勪笅閽绘繁搴︼紙0 = 椤剁骇鐩綍锛?*/
  depth: number;
}

/**
 * 澶х洰褰曟壂鎻忕粨鏋? */
export interface HotspotScanResult {
  /** 澶х洰褰曞垪琛紙宸叉寜澶у皬闄嶅簭鎺掑垪锛?*/
  entries: HotspotEntry[];
  /** 鎵弿鐨勬€绘枃浠跺す鏁?*/
  total_folders_scanned: number;
  /** 鎵弿鑰楁椂锛堟绉掞級 */
  scan_duration_ms: number;
  /** 鎵弿鑼冨洿鎬诲ぇ灏忥紙AppData 鎴?C 鐩樻€昏锛?*/
  scanned_total_size: number;
  /** 鏄惁涓烘繁搴︽壂鎻忔ā寮?*/
  is_full_scan: boolean;
  /** 本次实际扫描的根目录（AppData、盘根或用户自选目录） */
  scan_root?: string;
  /** 实际使用的引擎：mft / walkdir。深度扫描降级时前端据此提示口径差异 */
  backend?: string;
}

/**
 * 鎵弿杩涘害浜嬩欢锛堜粎娣辨壂鎻忔椂鎺ㄩ€侊級
 */
export interface HotspotScanProgress {
  /** 褰撳墠姝ｅ湪鎵弿鐨勭洰褰?*/
  current_dir: string;
  /** 宸叉壂鎻忕殑鏂囦欢澶规暟 */
  scanned_dirs: number;
  /** 鍙戠幇鐨勫ぇ鐩綍鏁帮紙鈮?00MB锛?*/
  found_entries: number;
  /** 宸叉壂鎻忚寖鍥寸殑鎬诲ぇ灏忥紙瀛楄妭锛?*/
  total_size: number;
  /** 涓€绾х洰褰曟€绘暟锛堢敤浜庤繘搴︾櫨鍒嗘瘮锛?*/
  total_first_level_dirs: number;
  /** 宸插畬鎴愮殑涓€绾х洰褰曟暟锛堢敤浜庣簿纭繘搴︾櫨鍒嗘瘮锛?*/
  completed_roots: number;
  /** 当前扫描后端：mft / walkdir */
  backend?: string;
  /** 当前阶段：mft / index / metadata / aggregate / result / walkdir */
  stage?: string;
  /** 当前阶段说明，用于前端展示瓶颈 */
  message?: string;
  /** 扫描总耗时，单位毫秒 */
  elapsed_ms?: number;
  /** 当前阶段耗时，单位毫秒 */
  stage_elapsed_ms?: number;
  /** 当前阶段的关键数字（分段/读盘/解析、目录数、回退 stat 数…），用于定位瓶颈 */
  detail?: string;
}

/**
 * 鎵弿澶х洰褰? * @param topN 杩斿洖 Top N 缁撴灉锛岄粯璁?20
 * @param fullScan 鏄惁鍚敤鍏ㄧ洏娣卞害鎵弿锛岄粯璁?false锛堜粎鎵弿 AppData锛? *
 * 銆愬畨鍏ㄦ帾鏂姐€戞繁搴︽壂鎻忔ā寮忎笅锛屾墍鏈夌粨鏋滅殑 is_safe_to_clean 涓?false锛? * 鍓嶇搴旂鐢ㄦ竻鐞嗘寜閽紝浠呭厑璁?鎵撳紑浣嶇疆"鍜?鎼滅储"鎿嶄綔
 *
 * 銆愯繘搴︿簨浠躲€戞繁搴︽壂鎻忔椂鐩戝惉 `hotspot-scan:progress` 鑾峰彇瀹炴椂杩涘害锛? * `hotspot-scan:cancelled` 琛ㄧず鎵弿琚彇娑? */
export async function scanHotspot(
  topN?: number,
  fullScan?: boolean,
  maxDepth?: number,
  sizeThresholdMb?: number,
  ignoreSystemDirs?: boolean,
  driveLetter?: string,
  customPath?: string | null,
): Promise<HotspotScanResult> {
  return invoke<HotspotScanResult>('scan_hotspot', { topN, fullScan, maxDepth, sizeThresholdMb, ignoreSystemDirs, driveLetter, customPath });
}

/**
 * 鍙栨秷姝ｅ湪鎵ц鐨勫ぇ鐩綍鎵弿
 */
export async function cancelHotspotScan(): Promise<void> {
  return invoke<void>('cancel_hotspot_scan');
}

/**
 * 鍗曞眰璺緞閽诲彇鎵弿锛堝姩鎬佷笅閽诲姛鑳斤級
 * 鎵弿鎸囧畾璺緞鐨勭洿鎺ュ瓙鏂囦欢澶癸紝鐢ㄤ簬閫愬眰灞曞紑娣卞眰鐩綍缁撴瀯
 * @param path 瑕佹壂鎻忕殑鐩爣鐩綍缁濆璺緞
 */
export async function scanPathDirect(path: string): Promise<HotspotScanResult> {
  return invoke<HotspotScanResult>('scan_path_direct', { path });
}

/**
 * 鐩綍娓呯悊缁撴灉
 */
export interface CleanupDirectoryResult {
  /** 鎴愬姛鍒犻櫎鐨勬枃浠?鐩綍鏁?*/
  deleted_count: number;
  /** 鍒犻櫎澶辫触鐨勬暟閲?*/
  failed_count: number;
  /** 閲婃斁鐨勭┖闂村ぇ灏忥紙瀛楄妭锛?*/
  freed_size: number;
  /** 閿欒淇℃伅鍒楄〃 */
  errors: string[];
}

/**
 * 娓呯悊鐩綍鍐呭锛堜繚鐣欐牴鐩綍锛? * @param path 鐩綍璺緞
 */
export async function cleanupDirectoryContents(path: string): Promise<CleanupDirectoryResult> {
  return invoke<CleanupDirectoryResult>('cleanup_directory_contents', { path });
}

// ============================================================================
// 鍙抽敭鑿滃崟娓呯悊鐩稿叧 API
// ============================================================================

/** 鍗曚釜鍙抽敭鑿滃崟鏉＄洰 */
export interface ContextMenuEntry {
  /** 鍞竴 ID锛坮eg_root + "||" + reg_subpath锛?*/
  id: string;
  /** 鑿滃崟鏄剧ず鍚嶇О锛堝凡瑙ｆ瀽 MUIVerb 闂存帴瀛楃涓诧級 */
  display_name: string;
  /** 娉ㄥ唽琛ㄥ瓙閿悕 */
  key_name: string;
  /** 瀹屾暣娉ㄥ唽琛ㄨ矾寰勶紙鐢ㄤ簬 UI 灞曠ず锛?*/
  registry_path: string;
  /** 娉ㄥ唽琛ㄦ牴 ("HKCU" | "HKLM") */
  reg_root: 'HKCU' | 'HKLM';
  /** 鐩稿浜庢牴鐨勫瓙璺緞 */
  reg_subpath: string;
  /** 浣滅敤鑼冨洿锛?浠绘剰鏂囦欢", "鏂囦欢澶?, "妗岄潰鑳屾櫙", "纾佺洏椹卞姩鍣?, "搴撴枃浠跺す"锛?*/
  scope: string;
  /** 鍥炬爣璺緞锛堝師濮嬪€硷紝鍙兘鍚?index 鍚庣紑锛?*/
  icon_path: string | null;
  /** 鍘熷鍛戒护瀛楃涓?*/
  command: string | null;
  /** 浠庡懡浠や腑鎻愬彇鐨?exe 璺緞 */
  exe_path: string | null;
  /** 目标程序三态：ok 文件在 / missing 文件已不在（唯一算"失效"的）/ unknown 提不出路径无法判定 */
  exe_status: 'ok' | 'missing' | 'unknown';
  /** 鏄惁闇€瑕佺鐞嗗憳鏉冮檺鎵嶈兘鍒犻櫎 */
  needs_admin: boolean;
  /** 鏄惁涓虹郴缁熶繚鎶ゆ潯鐩紙涓嶅彲閫変腑鍒犻櫎锛?*/
  is_system_protected: boolean;
  /** 是否为第三方 COM 右键扩展（DLL 存在但不在 Windows 系统目录；只读，用于界面归类） */
  is_third_party_handler: boolean;
  /** 椋庨櫓绛夌骇锛?safe" | "caution" | "danger"锛?*/
  risk_level: string;
}

/** 鍙抽敭鑿滃崟鎵弿缁撴灉 */
export interface ContextMenuScanResult {
  /** 鎵€鏈夋壂鎻忓埌鐨勬潯鐩?*/
  entries: ContextMenuEntry[];
  /** 鍏朵腑鏃犳晥锛坋xe 涓嶅瓨鍦級鐨勬潯鐩暟 */
  invalid_count: number;
  /** 鎵弿鑰楁椂锛堟绉掞級 */
  scan_duration_ms: number;
}

/** 鍙抽敭鑿滃崟鏉＄洰鍒犻櫎璇锋眰 */
export interface ContextMenuDeleteRequest {
  /** 鏉＄洰鍞竴 ID */
  id: string;
  /** 娉ㄥ唽琛ㄦ牴 */
  reg_root: 'HKCU' | 'HKLM';
  /** 鐩稿浜庢牴鐨勫瓙璺緞 */
  reg_subpath: string;
}

/** 鍗曚釜鏉＄洰鐨勫垹闄よ鎯?*/
export interface ContextMenuDeleteDetail {
  /** 鏉＄洰 ID */
  id: string;
  /** 鏄惁鎴愬姛 */
  success: boolean;
  /** 澶辫触鍘熷洜 */
  error: string | null;
}

/** 鍙抽敭鑿滃崟鍒犻櫎缁撴灉 */
export interface ContextMenuDeleteResult {
  /** 鎴愬姛鍒犻櫎鐨勬潯鐩暟 */
  deleted_count: number;
  /** 鍒犻櫎澶辫触鐨勬潯鐩暟 */
  failed_count: number;
  /** 姣忎釜鏉＄洰鐨勮缁嗙粨鏋?*/
  details: ContextMenuDeleteDetail[];
}

/**
 * 鎵弿 Windows 娉ㄥ唽琛ㄤ腑鐨勫彸閿彍鍗曟潯鐩? *
 * 瑕嗙洊 HKCU 鍜?HKLM 涓嬬殑 *\shell, Directory\shell,
 * Directory\Background\shell, Drive\shell 绛夋牳蹇冭矾寰? */
export async function scanContextMenu(): Promise<ContextMenuScanResult> {
  return invoke<ContextMenuScanResult>('scan_context_menu');
}

/**
 * 鍒犻櫎閫変腑鐨勫彸閿彍鍗曟敞鍐岃〃鏉＄洰
 * @param entries 瑕佸垹闄ょ殑鏉＄洰鍒楄〃
 */
export async function deleteContextMenuEntries(
  entries: ContextMenuDeleteRequest[]
): Promise<ContextMenuDeleteResult> {
  return invoke<ContextMenuDeleteResult>('delete_context_menu_entries', { entries });
}

/** 打开右键菜单条目的 .reg 备份目录（误删后手动恢复用） */
export async function openContextMenuBackupDir(): Promise<void> {
  return invoke<void>('open_context_menu_backup_dir');
}

// ============================================================================
// 绯荤粺蹇嵎宸ュ叿
// ============================================================================

/**
 * 鎵撳紑浠诲姟绠＄悊鍣ㄧ殑鍚姩椤圭鐞嗛〉闈? */
export async function openStartupManager(): Promise<void> {
  return invoke<void>('open_startup_manager');
}

/**
 * 鎵撳紑 Windows 瀛樺偍鎰熺煡璁剧疆椤甸潰
 */
export async function openStorageSettings(): Promise<void> {
  return invoke<void>('open_storage_settings');
}

// ============================================================================
// 多盘全盘变化分析 API
// ============================================================================

/** 全盘变化条目 */
export interface DiskGrowthDetailEntry {
  /** 发生变化的直接子目录路径 */
  path: string;
  /** 子目录名称，用于弹窗列表展示 */
  name: string;
  /** 上次快照大小 */
  old_size: number;
  /** 本次快照大小 */
  new_size: number;
  /** 与上次快照相比的变化量，正数为新增，负数为减少 */
  diff: number;
  /** 该目录子树内最新文件修改时间，Unix 秒；旧快照缺失时为 0 */
  modified: number;
  /** 明细变化级别 */
  level: 'significant' | 'fast' | 'minor' | 'stable' | 'decreased' | 'new';
}

export interface DiskGrowthFileDetailEntry {
  /** 发生变化的文件路径 */
  path: string;
  /** 文件名，用于弹窗列表展示 */
  name: string;
  /** 上次快照大小 */
  old_size: number;
  /** 本次快照大小 */
  new_size: number;
  /** 与上次快照相比的变化量，正数为新增，负数为减少 */
  diff: number;
  /** 文件最后修改时间，Unix 秒；旧快照缺失时为 0 */
  modified: number;
  /** 文件变化级别 */
  level: 'significant' | 'fast' | 'minor' | 'stable' | 'decreased' | 'new';
}

export interface DiskGrowthFileDetailsResponse {
  /** 查询目录 */
  path: string;
  /** 上次扫描时间 */
  previous_scan_time: string;
  /** 本次扫描时间 */
  current_scan_time: string;
  /** 文件级变化明细 */
  entries: DiskGrowthFileDetailEntry[];
  /** 实际变化文件数量 */
  total_changed_files: number;
  /** 本次返回文件数量 */
  returned_files: number;
  /** 分页偏移 */
  offset: number;
  /** 是否还有更多文件 */
  has_more: boolean;
}

export interface DiskGrowthDirectoryDetailsResponse {
  /** 查询目录 */
  path: string;
  /** 上次扫描时间 */
  previous_scan_time: string;
  /** 本次扫描时间 */
  current_scan_time: string;
  /** 目录级变化明细 */
  entries: DiskGrowthDetailEntry[];
  /** 实际变化目录数量 */
  total_changed_dirs: number;
  /** 本次返回目录数量 */
  returned_dirs: number;
  /** 分页偏移 */
  offset: number;
  /** 是否还有更多目录 */
  has_more: boolean;
}

export interface DiskGrowthEntry {
  /** 目录路径 */
  path: string;
  /** 上次快照大小，首次出现时为 0 */
  old_size: number;
  /** 本次快照大小 */
  new_size: number;
  /** 与上次快照相比的变化量，正数为新增，负数为减少 */
  diff: number;
  /** 该目录子树内最新文件修改时间，Unix 秒；旧快照缺失时为 0 */
  modified: number;
  /** 相对上次快照的变化百分比 */
  diff_percent: number;
  /** 用于前端提示强弱，避免把小波动渲染成高风险 */
  level: 'significant' | 'fast' | 'minor' | 'stable' | 'decreased' | 'new';
  /** 后端根据路径和变化方向生成的说明 */
  explanation: string;
  /** 排查建议，不代表该目录可以直接清理 */
  suggestion: string;
  /** 该目录下一级子目录的变化明细，后端默认最多返回 50 条 */
  details: DiskGrowthDetailEntry[];
}

/** HTML 导出用的多级目录变化树，最多由后端返回三级子目录。 */
export interface DiskGrowthExportNode {
  path: string;
  name: string;
  old_size: number;
  new_size: number;
  diff: number;
  modified: number;
  level: 'significant' | 'fast' | 'minor' | 'stable' | 'decreased' | 'new';
  children: DiskGrowthExportNode[];
}

/** HTML 导出目录树响应，明确告知是否触发了极端数据量保护上限。 */
export interface DiskGrowthExportTreeResponse {
  nodes: DiskGrowthExportNode[];
  total_nodes: number;
  truncated: boolean;
}

/** 全盘变化报告 */
export interface DiskGrowthReport {
  /** 变化目录按绝对变化量排序，后端最多返回 300 项 */
  entries: DiskGrowthEntry[];
  /** 所选磁盘净变化量，正数为新增，负数为减少 */
  total_growth: number;
  /** 显著增长目录数量 */
  significant_count: number;
  /** 快速增长目录数量 */
  fast_count: number;
  /** 新增目录数量 */
  new_count: number;
  /** 减少目录数量 */
  decreased_count: number;
  /** 全量口径的增加绝对值合计：条目列表被截断展示后仍与 total_growth 同一口径 */
  total_increased: number;
  /** 全量口径的减少绝对值合计 */
  total_decreased: number;
  /** 变化条目超过展示上限被截断时为 true，界面据此提示结果不完整 */
  truncated: boolean;
  /** 两次快照的时间跨度 */
  time_span: string;
  /** 用户可读的变化摘要 */
  summary: string;
}

/** 全盘目录分析条目 */
export interface DiskGrowthAnalyzeEntry {
  /** 目录路径 */
  path: string;
  /** 当前目录聚合大小 */
  size: number;
  /** 全盘扫描聚合深度 */
  depth?: number;
  /** 目录分类，仅用于帮助用户定位来源 */
  category: string;
  /** 该目录子树内最新文件修改时间，Unix 秒；旧快照缺失时为 0 */
  modified: number;
  /** 变化或占用原因说明 */
  reason: string;
  /** 排查建议，不承诺可删除 */
  suggestion: string;
  /** 兼容 ModuleCard 行组件的展示字段，全盘分析不做风险判定 */
  risk?: 'safe' | 'warning' | 'dangerous';
  /** 兼容旧行数据结构，全盘分析不提供清理动作 */
  action?: 'delete' | 'suggest' | 'ignore' | 'protect';
  /** 全盘分析不匹配清理规则，保留空值便于旧展示逻辑复用 */
  matched_rule_id?: string | null;
  /** 全盘分析暂无规则标签 */
  tags?: string[];
}

/** 全盘目录分析结果 */
export interface DiskGrowthAnalyzeResult {
  /** 变化目录；首次扫描时回退为当前占用较大的目录 */
  entries: DiskGrowthAnalyzeEntry[];
  /** 本次变化绝对值 */
  changed_size: number;
  /** 本次新增空间 */
  increased_size: number;
  /** 本次减少空间 */
  decreased_size: number;
}

/** 所选磁盘全盘变化扫描响应 */
export interface DiskGrowthScanResponse {
  /** 本次扫描的磁盘盘符 */
  drive_letter: string;
  /** 本次通过 MFT 聚合到的所选磁盘文件总大小 */
  total_size: number;
  /** 本次成功读取大小的文件数量 */
  total_files_scanned: number;
  /** 扫描耗时，单位毫秒 */
  scan_duration_ms: number;
  /** 扫描根路径 */
  root_path: string;
  /** 上一次快照时间，首次扫描时为空 */
  previous_scan_time?: string | null;
  /** 本次快照时间 */
  current_scan_time: string;
  /** 扫描后端，当前应为 mft */
  backend: string;
  /** 后端各阶段耗时，用于判断性能瓶颈 */
  phase_durations: DiskGrowthPhaseDuration[];
  /** 直接从 MFT FILE record 解析到大小的文件数量 */
  mft_size_count: number;
  /** MFT 大小解析失败后回退 metadata 的文件数量 */
  metadata_fallback_count: number;
  /** $MFT 的 data run 段数 */
  mft_fragments?: number;
  /** 读 $MFT 等磁盘的时间 */
  mft_io_ms?: number;
  /** 解析 $MFT 记录的时间 */
  mft_parse_ms?: number;
  /** 分析结果 */
  analyze: DiskGrowthAnalyzeResult;
  /** 与上次快照相比的变化报告 */
  growth: DiskGrowthReport;
}

/** 后端扫描阶段耗时 */
export interface DiskGrowthPhaseDuration {
  /** 阶段标识：mft/path/metadata/aggregate */
  stage: string;
  /** 阶段耗时，单位毫秒 */
  duration_ms: number;
}

/** 后端扫描阶段进度事件 */
export interface DiskGrowthScanProgress {
  /** 阶段标识：mft/path/metadata/aggregate */
  stage: string;
  /** 当前阶段说明 */
  message: string;
  /** 已处理数量 */
  processed: number;
  /** 总数量，无法预估时为空 */
  total?: number | null;
  /** 扫描总已用时，单位毫秒 */
  elapsed_ms: number;
}

/**
 * 扫描所选磁盘并与上次快照对比。
 * 这里只保留全盘变化分析入口，避免前端继续误用旧 ProgramData 清理命令。
 */
export async function scanDiskGrowth(
  maxChangeEntries?: number,
  driveLetter?: string
): Promise<DiskGrowthScanResponse> {
  return invoke<DiskGrowthScanResponse>('scan_disk_growth', { maxChangeEntries, driveLetter });
}

export async function cancelDiskGrowthScan(): Promise<void> {
  return invoke<void>('cancel_disk_growth_scan');
}

export async function getDiskGrowthFileDetails(
  path: string,
  offset?: number,
  limit?: number,
  driveLetter?: string
): Promise<DiskGrowthFileDetailsResponse> {
  return invoke<DiskGrowthFileDetailsResponse>('get_disk_growth_file_details', { path, offset, limit, driveLetter });
}

export async function getDiskGrowthDirectoryDetails(
  path: string,
  offset?: number,
  limit?: number,
  driveLetter?: string
): Promise<DiskGrowthDirectoryDetailsResponse> {
  return invoke<DiskGrowthDirectoryDetailsResponse>('get_disk_growth_directory_details', { path, offset, limit, driveLetter });
}

/** 获取 HTML 导出所需的最多三级目录变化树。 */
export async function getDiskGrowthExportTree(
  paths: string[],
  maxDepth?: number,
  driveLetter?: string,
): Promise<DiskGrowthExportTreeResponse> {
  return invoke<DiskGrowthExportTreeResponse>('get_disk_growth_export_tree', { paths, maxDepth, driveLetter });
}

/** 通过系统保存对话框导出磁盘空间变化 HTML。 */
export async function saveDiskGrowthHtml(
  content: string,
  defaultFileName: string,
  dialogTitle: string,
): Promise<string | null> {
  return invoke<string | null>('save_disk_growth_html', { content, defaultFileName, dialogTitle });
}

// ============================================================================
// AI资产分析 API
// ============================================================================

/** AI资产中的单个模型或缓存条目 */
export interface AiModelItem {
  name: string;
  size: number;
  path: string;
}

/** 按平台或深度发现来源聚合后的 AI资产来源 */
export interface AiAssetSource {
  name: string;
  path: string;
  total_size: number;
  model_count: number;
  models: AiModelItem[];
}

/** AI资产扫描结果，前端基于它派生首页洞察和列表 */
export interface AiModelScanResult {
  total_size: number;
  total_model_count: number;
  source_count: number;
  sources: AiAssetSource[];
  warnings: string[];
  scan_duration_ms: number;
  discovery_mode: 'quick' | 'deep';
  phase_durations: AiModelPhaseDuration[];
}

/** AI模型空间扫描阶段耗时，用于解释 MFT 兜底瓶颈 */
export interface AiModelPhaseDuration {
  stage: string;
  label: string;
  duration_ms: number;
}

/** AI模型空间扫描实时阶段反馈 */
export interface AiModelScanProgress {
  stage: string;
  message: string;
  elapsed_ms: number;
  stage_elapsed_ms: number;
  /** 当前阶段涉及的盘符（MFT 阶段才有），用于阶段文案插值 */
  drive_label?: string | null;
}

/**
 * 快速扫描已知 AI 平台目录。
 * 深度发现由用户显式开启，后端才会追加 MFT 兜底扫描，避免默认行为带来全盘 IO 压力。
 */
export async function scanAiModelAssets(enableDeepDiscovery: boolean): Promise<AiModelScanResult> {
  return invoke<AiModelScanResult>('scan_ai_model_assets', { enableDeepDiscovery });
}

/** 删除单个 AI 模型文件，后端会再次校验模型格式和文件安全边界。 */
export async function deleteAiModel(path: string): Promise<EnhancedDeleteResult> {
  return invoke<EnhancedDeleteResult>('delete_ai_model', { path });
}

// ============================================================================
// 外壳图标清理 API
// ============================================================================

export interface ShellIconInfo {
  entryKind: 'myComputer' | 'navigationPane' | string;
  clsid: string;
  name: string;
  applicationName?: string | null;
  regPath: string;
  hive: string;
  registryView: string;
  sourcePath?: string | null;
  riskLevel: 'safe' | 'protected' | 'unknown' | 'locked' | string;
  riskReason: string;
  isSystemProtected: boolean;
  isLocked: boolean;
}

export interface ShellIconTarget {
  clsid: string;
  hive: string;
  registryView: string;
  entryKind: 'myComputer' | 'navigationPane';
}

export interface ShellIconOperationResult {
  success: boolean;
  message: string;
  backupPath?: string | null;
  needsExplorerRefresh: boolean;
}

/** 扫描 Explorer 中的第三方外壳入口，并按挂载位置返回分类。 */
export async function scanShellIcons(): Promise<ShellIconInfo[]> {
  return invoke<ShellIconInfo[]>('scan_shell_icons');
}

/** mode=1 为删除节点，mode=2 为彻底清理并防复活。 */
export async function removeShellIcon(target: ShellIconTarget, mode: 1 | 2): Promise<ShellIconOperationResult> {
  return invoke<ShellIconOperationResult>('remove_shell_icon', { target, mode });
}

/** 只恢复原始 ACL，适合允许软件重新注册但不立即恢复图标的场景。 */
export async function unlockShellIcon(target: ShellIconTarget): Promise<ShellIconOperationResult> {
  return invoke<ShellIconOperationResult>('unlock_shell_icon', { target });
}

/** 从最近一次备份恢复注册表内容和原始 ACL。 */
export async function restoreShellIcon(target: ShellIconTarget): Promise<ShellIconOperationResult> {
  return invoke<ShellIconOperationResult>('restore_shell_icon', { target });
}

export async function restartExplorer(): Promise<void> {
  return invoke<void>('restart_explorer');
}

export async function openShellIconBackupDir(): Promise<void> {
  return invoke<void>('open_shell_icon_backup_dir');
}

/** 打开虚拟磁盘操作记录，记录文件位于当前配置数据目录的 logs 下。 */
export async function openShellIconLog(): Promise<void> {
  return invoke<void>('open_shell_icon_log');
}

/** 通过注册表编辑器的 LastKey 定位到目标外壳节点。 */
export async function openShellIconRegistry(target: ShellIconTarget): Promise<void> {
  return invoke<void>('open_shell_icon_registry', { target });
}

// ============================================================================
// 鏁版嵁鐩綍绠＄悊 API
// ============================================================================

/**
 * 鑾峰彇褰撳墠鏁版嵁鐩綍璺緞
 */
export async function getDataDirectory(): Promise<string> {
  return invoke<string>('get_data_directory');
}

/**
 * 璁剧疆鏁版嵁鐩綍骞惰縼绉诲凡鏈夋暟鎹? * @param path 鏂扮殑鏁版嵁鐩綍璺緞
 */
export async function setDataDirectory(path: string): Promise<string> {
  return invoke<string>('set_data_directory', { path });
}

export interface ClearableDataItem {
  id: string;
  label: string;
  description: string;
  path: string;
  item_type: 'file' | 'directory';
  exists: boolean;
  file_count: number;
  size: number;
  warning?: string | null;
}

export interface ClearLocalDataResult {
  deleted_files: number;
  freed_bytes: number;
  /** 成功清理的项数 */
  cleared_items: number;
  /**
   * 清理失败的项。
   *
   * 单项失败不会中断整批：其余项照常清理，这里只带回失败的那几项，
   * 界面据此提示「哪一项没删掉、为什么」。
   */
  failed_items: ClearLocalDataFailure[];
}

/** 单个清理项的失败原因 */
export interface ClearLocalDataFailure {
  /** 清理项标识 */
  item: string;
  /** 失败原因（可直接展示） */
  reason: string;
}

/**
 * 清空本地数据（安装历史缓存、清理日志、注册表备份和模块专属记录）。
 * @returns [删除文件数, 释放字节数]
 */
export async function clearLocalData(): Promise<[number, number]> {
  return invoke<[number, number]>('clear_local_data');
}

export async function listClearableDataItems(): Promise<ClearableDataItem[]> {
  return invoke<ClearableDataItem[]>('list_clearable_data_items');
}

export async function clearSelectedLocalData(itemIds: string[]): Promise<ClearLocalDataResult> {
  return invoke<ClearLocalDataResult>('clear_selected_local_data', { itemIds });
}

/**
 * 鎵撳紑绯荤粺鏂囦欢澶归€夋嫨瀵硅瘽妗? * @returns 鐢ㄦ埛閫夋嫨鐨勬枃浠跺す璺緞锛屽彇娑堝垯杩斿洖 null
 */
export async function pickFolderDialog(title?: string): Promise<string | null> {
  return invoke<string | null>('pick_folder_dialog', { title: title ?? null });
}

// ============================================================================
// 背景壁纸
// ============================================================================

/** 打开系统图片选择框；取消时返回 null。 */
export async function pickWallpaperDialog(): Promise<string | null> {
  return invoke<string | null>('pick_wallpaper_dialog');
}

/** 把选中的图片装进数据目录，返回文件名（配合数据目录拼 asset URL）。 */
export async function installWallpaper(source: string): Promise<string> {
  return invoke<string>('install_wallpaper', { source });
}

/** 清除已安装的壁纸。 */
export async function clearWallpaper(): Promise<void> {
  return invoke<void>('clear_wallpaper');
}

/** 读取当前壁纸的绝对路径；没有安装时返回空字符串。 */
export async function getWallpaperPath(): Promise<string> {
  return invoke<string>('get_wallpaper_path');
}
