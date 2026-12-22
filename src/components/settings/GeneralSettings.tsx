// ============================================================================
// 通用设置页面
// ============================================================================

import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, ClipboardList, ChevronRight, FolderOpen, HardDrive, History, Image as ImageIcon, Info, MonitorCog, RefreshCw, Rocket, Search, Trash2, Type } from 'lucide-react';
import { Select } from '../ui/Select';
import { Switch } from '../ui/Switch';
import { useFontSize, CUSTOM_FONT_SIZE_MIN, CUSTOM_FONT_SIZE_MAX, useSettings, useTheme, useWallpaper, type Language, type ThemeMode, type WallpaperFit } from '../../contexts';
import { useToast } from '../Toast';
import { clearSelectedLocalData, getStorageLocationInfo, getStorageWriteDiagnostic, listClearableDataItems, migrateLegacyPortableData, openInFolder, openLogsFolder, openStartupManager, openStorageSettings, pickFolderDialog, setDataDirectory, type ClearableDataItem, type StorageLocationInfo, type StorageWriteDiagnostic } from '../../api/commands';
import { formatSize } from '../../utils/format';
import { getStoredSearchEngine, SEARCH_ENGINE_CHANGED_EVENT, SEARCH_ENGINE_OPTIONS, setStoredSearchEngine, type SearchEngine } from '../../utils/searchEngine';
import { ClearLocalDataDialog } from './ClearLocalDataDialog';
import { FONT_SIZE_CONFIGS, FONT_SIZE_OPTIONS, THEME_OPTIONS } from './constants';

const LANGUAGE_OPTIONS: { value: Language; labelKey: string }[] = [
  { value: 'zh', labelKey: 'language.zh' },
  { value: 'zh-TW', labelKey: 'language.zhTW' },
  { value: 'en', labelKey: 'language.en' },
  { value: 'ja', labelKey: 'language.ja' },
];

export function GeneralSettings({ mode, setMode }: { mode: ThemeMode; setMode: (mode: ThemeMode) => void }) {
  const { t } = useTranslation('settings');
  // 玻璃开关直接从上下文取，避免再往 SettingsModal 传一层 props
  const { glass, setGlass, glassMask, setGlassMask, theme: appliedTheme } = useTheme();
  const wallpaper = useWallpaper();
  const { t: commonT } = useTranslation('common');
  const { level: fontSizeLevel, setLevel: setFontSizeLevel, customFontSize, setCustomFontSize } = useFontSize();
  const { settings, updateSettings } = useSettings();
  const { showToast } = useToast();
  const [dataDir, setDataDir] = useState('');
  const [storageInfo, setStorageInfo] = useState<StorageLocationInfo | null>(null);
  const [writeDiagnostic, setWriteDiagnostic] = useState<StorageWriteDiagnostic | null>(null);
  /** 界面数据目录：只有便携版有值；提前取成字符串，避免可选链在回调里丢掉窄化。 */
  const webviewDataDir = storageInfo?.webview_data_directory ?? '';
  const [isChangingDir, setIsChangingDir] = useState(false);
  const [isMigratingLegacyData, setIsMigratingLegacyData] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  const [clearDialogOpen, setClearDialogOpen] = useState(false);
  const [clearableItems, setClearableItems] = useState<ClearableDataItem[]>([]);
  const [selectedClearItemIds, setSelectedClearItemIds] = useState<string[]>([]);
  const [customFontSizeDraft, setCustomFontSizeDraft] = useState(String(customFontSize));

  /** 壁纸操作统一在这里给反馈：选图、安装、清除都会失败（取消选图除外）。 */
  const handleChooseWallpaper = async () => {
    try {
      await wallpaper.choose();
    } catch (error) {
      showToast({ type: 'error', title: t('wallpaper.pickFailed'), description: String(error) });
    }
  };

  const handleRemoveWallpaper = async () => {
    try {
      await wallpaper.remove();
    } catch (error) {
      showToast({ type: 'error', title: t('wallpaper.removeFailed'), description: String(error) });
    }
  };

  /**
   * 界面上暴露「壁纸透明度」：数值越大图片越清晰，符合直觉。
   * 内部存的是遮罩浓度（越大越糊），两者互补，所以读写时都要 100 - x 换算。
   * 存储格式不动，老配置照常兼容。
   */
  const activeDim = appliedTheme === 'dark' ? wallpaper.dimDark : wallpaper.dimLight;
  const wallpaperOpacity = 100 - activeDim;
  const setWallpaperOpacity = (opacity: number) => {
    const dim = 100 - opacity;
    if (appliedTheme === 'dark') wallpaper.setDimDark(dim);
    else wallpaper.setDimLight(dim);
  };

  useEffect(() => {
    setCustomFontSizeDraft(String(customFontSize));
  }, [customFontSize]);

  // 后端统一返回发行模式和路径，避免前端重复推断便携版目录。
  useEffect(() => {
    getStorageLocationInfo()
      .then((info) => {
        setStorageInfo(info);
        setDataDir(info.current_data_directory);
      })
      .catch(() => setDataDir(commonT('unknown')));

    // 便携包被解压到不可写目录时，需要明确告诉用户数据临时落在 AppData，
    // 否则用户会以为便携版又去写 C 盘了。
    getStorageWriteDiagnostic()
      .then(setWriteDiagnostic)
      .catch((error) => console.error('读取便携目录写入诊断失败:', error));
  }, []);

  const handleOpenLogsFolder = async () => {
    try {
      await openLogsFolder();
    } catch (error) {
      console.error('打开日志文件夹失败:', error);
    }
  };

  const handleOpenStoragePath = async (path: string, label: string) => {
    try {
      await openInFolder(path);
    } catch (error) {
      showToast({
        type: 'error',
        title: t('dataDir.openFailed', { label }),
        description: String(error),
      });
    }
  };

  // 更改数据目录
  const handleChangeDataDir = async () => {
    try {
      setIsChangingDir(true);
      const folder = await pickFolderDialog();
      if (!folder) { setIsChangingDir(false); return; }
      await setDataDirectory(folder);
      try {
        const info = await getStorageLocationInfo();
        setStorageInfo(info);
        setDataDir(info.current_data_directory);
      } catch {
        // 设置命令已经成功时，状态刷新失败不能误报为迁移失败。
        setDataDir(folder);
      }
      showToast({
        type: 'success',
        title: t('dataDir.changeDirSuccess'),
        description: folder,
      });
    } catch (error) {
      console.error('更改数据目录失败:', error);
      showToast({
        type: 'error',
        title: t('dataDir.changeDirFailed'),
        description: String(error),
      });
    } finally {
      setIsChangingDir(false);
    }
  };

  const handleMigrateLegacyData = async () => {
    try {
      setIsMigratingLegacyData(true);
      const info = await migrateLegacyPortableData();
      setStorageInfo(info);
      setDataDir(info.current_data_directory);
      showToast({
        type: 'success',
        title: t('dataDir.migrateSuccess'),
        description: t('dataDir.migrateSuccessDesc'),
      });
    } catch (error) {
      showToast({
        type: 'error',
        title: t('dataDir.migrateFailed'),
        description: String(error),
      });
    } finally {
      setIsMigratingLegacyData(false);
    }
  };

  // 清空本地数据
  const handleClearData = async () => {
    try {
      setIsClearing(true);
      const items = await listClearableDataItems();
      setClearableItems(items);
      // 驱动备份文件通常较大且承担误删后的手动恢复作用，必须由用户单独确认清理。
      setSelectedClearItemIds(items
        .filter(item => item.id !== 'driver_backups' && item.exists && item.file_count > 0)
        .map(item => item.id));
      setClearDialogOpen(true);
    } catch (error) {
      showToast({
        type: 'error',
        title: t('dataDir.readItemsFailed'),
        description: String(error),
      });
    } finally {
      setIsClearing(false);
    }
  };

  const executeClearData = async () => {
    if (selectedClearItemIds.length === 0) {
      showToast({ type: 'info', title: t('dataDir.noItemsSelected') });
      return;
    }

    try {
      setIsClearing(true);
      const result = await clearSelectedLocalData(selectedClearItemIds);
      setClearDialogOpen(false);

      // 单项失败不再中断整批，所以结果要分三种情况说清楚：
      // 全成功只报释放量；部分失败补上「哪项没删掉、为什么」；全失败直接报错。
      const failedCount = result.failed_items.length;
      const firstFailureReason = result.failed_items[0]?.reason ?? '';

      if (failedCount === 0) {
        showToast({
          type: 'success',
          title: t('dataDir.clearSuccess'),
          description: t('dataDir.clearSuccessDesc', { files: result.deleted_files, size: formatSize(result.freed_bytes) }),
        });
      } else if (result.cleared_items === 0) {
        showToast({
          type: 'error',
          title: t('dataDir.clearFailed'),
          description: t('dataDir.clearAllFailedDesc', { count: failedCount, detail: firstFailureReason }),
        });
      } else {
        showToast({
          type: 'warning',
          title: t('dataDir.clearPartial'),
          description: t('dataDir.clearPartialDesc', {
            cleared: result.cleared_items,
            failed: failedCount,
            size: formatSize(result.freed_bytes),
            detail: firstFailureReason,
          }),
        });
      }
    } catch (error) {
      showToast({
        type: 'error',
        title: t('dataDir.clearFailed'),
        description: String(error),
      });
    } finally {
      setIsClearing(false);
    }
  };

  const toggleClearItem = (itemId: string) => {
    setSelectedClearItemIds(prev =>
      prev.includes(itemId) ? prev.filter(id => id !== itemId) : [...prev, itemId]
    );
  };

  return (
    <div className="space-y-6">
      {/* 常规设置 */}
      <div className="space-y-3">
        <h4 className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider flex items-center gap-2">
          <MonitorCog className="w-3.5 h-3.5" />
          {t('sections.general')}
        </h4>
        <div className="glass-block bg-[var(--bg-main)] rounded-2xl p-5 space-y-5">
          {/* 主题模式 */}
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-[var(--text-primary)]">{t('theme.label')}</p>
              <p className="text-xs text-[var(--text-muted)] mt-1">{t('theme.desc')}</p>
            </div>
            {/* 分段控制器 - 仅显示图标 */}
            <div className="flex items-center gap-1 p-1 bg-[var(--bg-card)] rounded-xl border border-[var(--border-color)]">
              {THEME_OPTIONS.map(({ mode: m, label, icon: Icon }) => (
                <button
                  key={m}
                  onClick={() => setMode(m)}
                  title={t(label)}
                  className={`flex items-center justify-center p-2 rounded-lg transition-all duration-200 ${mode === m
                      ? 'bg-[var(--brand-green)] text-white'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                    }`}
                >
                  <Icon className="w-4 h-4" aria-label={t(label)} />
                </button>
              ))}
            </div>
          </div>

          {/* 液态玻璃：默认关闭。开启后顶层表面会持续占用 GPU 合成资源，
              所以把代价直接写在界面上，而不是等用户发现卡顿 */}
          <div className="flex items-center justify-between gap-4 border-t border-[var(--border-color)] pt-4">
            <div className="min-w-0">
              {/* Beta 标记用 ASCII 括号：这是唯一一处硬编码后缀，
                  用全角「（）」在西文界面里会显得是中文标点混入 */}
              <p className="text-sm font-medium text-[var(--text-primary)]">{t('theme.glassLabel')}</p>
              <p className="mt-1 text-xs text-[var(--text-muted)]">{t('theme.glassDesc')}</p>
              <p className="mt-1 text-xs text-[var(--color-warning)]">{t('theme.glassWarning')}</p>
            </div>
            <Switch
              checked={glass}
              onChange={setGlass}
              aria-label={t('theme.glassLabel')}
            />
          </div>

          {/* 磨砂强度只在玻璃开启时可调：非玻璃态没有背景模糊，调它没有意义。
              数值越大，玻璃背后的壁纸糊得越彻底，文字从复杂画面里浮出来。 */}
          {glass && (
            <div className="border-t border-[var(--border-color)] pt-4 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-[var(--text-primary)]">{t('theme.glassMaskLabel')}</p>
                  <p className="mt-1 text-xs text-[var(--text-muted)]">{t('theme.glassMaskDesc')}</p>
                </div>
                <span className="shrink-0 text-xs tabular-nums text-[var(--text-secondary)]">{glassMask}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={glassMask}
                onChange={(event) => setGlassMask(Number(event.target.value))}
                className="w-full accent-[var(--brand-green)]"
                aria-label={t('theme.glassMaskLabel')}
              />
            </div>
          )}

          {/* 背景壁纸：图片存数据目录，这里只放开关和适配选项。 */}
          <div className="border-t border-[var(--border-color)] pt-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-[var(--text-primary)] flex items-center gap-1.5">
                  <ImageIcon className="w-4 h-4 text-[var(--text-muted)]" />
                  {t('wallpaper.label')}
                </p>
                <p className="text-xs text-[var(--text-muted)] mt-1">{t('wallpaper.desc')}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => void handleChooseWallpaper()}
                  className="px-3 py-1.5 text-xs rounded-lg border border-[var(--brand-green)] bg-[var(--brand-green)] text-white hover:bg-[var(--brand-green-hover)] transition-colors"
                >
                  {t(wallpaper.active ? 'wallpaper.replace' : 'wallpaper.choose')}
                </button>
                {wallpaper.active && (
                  <button
                    onClick={() => void handleRemoveWallpaper()}
                    className="px-3 py-1.5 text-xs rounded-lg border border-[var(--border-color)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] transition-colors"
                  >
                    {t('wallpaper.remove')}
                  </button>
                )}
              </div>
            </div>

            {/* 没有壁纸时隐藏细项，避免一屏出现一堆用不上的控件。 */}
            {wallpaper.active && (
              <div className="space-y-3 pl-5 border-l-2 border-[var(--border-muted)]">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-xs text-[var(--text-secondary)]">{t('wallpaper.fitLabel')}</p>
                  <Select<WallpaperFit>
                    value={wallpaper.fit}
                    options={[
                      { value: 'cover', label: t('wallpaper.fitCover') },
                      { value: 'contain', label: t('wallpaper.fitContain') },
                      { value: 'center', label: t('wallpaper.fitCenter') },
                    ]}
                    onChange={wallpaper.setFit}
                    widthClass="w-32"
                  />
                </div>

                {/* 透明度只显示当前主题那一档，深浅各存各的，切换主题不用重调。 */}
                <div className="flex items-center justify-between gap-4">
                  <p className="text-xs text-[var(--text-secondary)]">{t('wallpaper.opacityLabel')}</p>
                  <div className="flex items-center gap-2">
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={wallpaperOpacity}
                      onChange={(event) => setWallpaperOpacity(Number(event.target.value))}
                      className="w-28 accent-[var(--brand-green)]"
                      aria-label={t('wallpaper.opacityLabel')}
                    />
                    <span className="w-8 text-xs tabular-nums text-[var(--text-muted)]">{wallpaperOpacity}</span>
                  </div>
                </div>

              </div>
            )}
          </div>

          {/* 使用通用下拉选择器，语言名称长度变化时不会撑开设置页布局。 */}
          <div className="flex items-center justify-between border-t border-[var(--border-color)] pt-4">
            <div>
              <p className="text-sm font-medium text-[var(--text-primary)]">{t('language.label')}</p>
              <p className="mt-1 text-xs text-[var(--text-muted)]">{t('language.desc')}</p>
            </div>
            <Select<Language>
              value={settings.language}
              options={LANGUAGE_OPTIONS.map(({ value, labelKey }) => ({
                value,
                label: t(labelKey),
              }))}
              onChange={(language) => updateSettings({ language })}
              widthClass="w-32"
            />
          </div>

          {/* 字体大小 */}
          <div className="pt-4 border-t border-[var(--border-color)]">
            <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-[10.0rem] flex-1">
              <p className="text-sm font-medium text-[var(--text-primary)] flex items-center gap-1.5">
                <Type className="w-4 h-4 text-[var(--text-muted)]" />
                {t('fontSize.label')}
              </p>
              <p className="text-xs text-[var(--text-muted)] mt-1">{t('fontSize.desc')}</p>
            </div>
            {/* 字号分段控制器 */}
            <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1 p-1 bg-[var(--bg-card)] rounded-xl border border-[var(--border-color)]">
              {FONT_SIZE_OPTIONS.map(({ level, label }) => (
                <button
                  key={level}
                  onClick={() => setFontSizeLevel(level)}
                  title={level === 'custom'
                    ? `${t(label)} (${customFontSize}px)`
                    : `${t(label)} (+${FONT_SIZE_CONFIGS[level].offset}px)`}
                  className={`whitespace-nowrap px-3 py-2 rounded-lg text-xs font-medium transition-all duration-200 ${fontSizeLevel === level
                      ? 'bg-[var(--brand-green)] text-white'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                    }`}
                >
                  {t(label)}
                </button>
              ))}
            </div>
            </div>

            {/* 自定义字号单独展开，避免未选择时占用通用设置空间。 */}
            <AnimatePresence initial={false}>
              {fontSizeLevel === 'custom' && (
                <motion.div
                  initial={{ opacity: 0, height: 0, y: -6 }}
                  animate={{ opacity: 1, height: 'auto', y: 0 }}
                  exit={{ opacity: 0, height: 0, y: -6 }}
                  transition={{ duration: 0.2, ease: 'easeOut' }}
                  className="overflow-hidden"
                >
                  <div className="glass-block mt-3 flex items-center justify-between gap-3 rounded-xl border border-[var(--border-color)] bg-[var(--bg-main)] px-3 py-2.5">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-[var(--text-secondary)]">{t('fontSize.customLabel')}</p>
                      <p className="mt-0.5 text-[0.79rem] text-[var(--text-muted)]">{t('fontSize.customRange', { min: CUSTOM_FONT_SIZE_MIN, max: CUSTOM_FONT_SIZE_MAX })}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <input
                        type="number"
                        min={CUSTOM_FONT_SIZE_MIN}
                        max={CUSTOM_FONT_SIZE_MAX}
                        step={1}
                        value={customFontSizeDraft}
                        onChange={(event) => setCustomFontSizeDraft(event.target.value)}
                        onBlur={() => {
                          const parsedValue = Number(customFontSizeDraft);
                          const nextValue = Number.isFinite(parsedValue)
                            ? Math.min(CUSTOM_FONT_SIZE_MAX, Math.max(CUSTOM_FONT_SIZE_MIN, Math.floor(parsedValue)))
                            : customFontSize;
                          setCustomFontSize(nextValue);
                          setCustomFontSizeDraft(String(nextValue));
                        }}
                        className="h-9 w-20 rounded-xl border border-[var(--border-color)] bg-[var(--bg-card)] px-3 text-right text-sm text-[var(--text-primary)] outline-none transition focus:border-[var(--brand-green)]"
                        title={t('fontSize.customTitle', { min: CUSTOM_FONT_SIZE_MIN, max: CUSTOM_FONT_SIZE_MAX })}
                      />
                      <span className="text-xs text-[var(--text-muted)]">px</span>
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <SearchEngineSettings />

          {/* 清理日志保留 */}
          <div className="flex items-center justify-between pt-4 border-t border-[var(--border-color)]">
            <div>
              <p className="text-sm font-medium text-[var(--text-primary)] flex items-center gap-1.5">
                <ClipboardList className="w-4 h-4 text-[var(--text-muted)]" />
                {t('logRetention.label')}
              </p>
              <p className="text-xs text-[var(--text-muted)] mt-1">{t('logRetention.desc')}</p>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={1}
                max={100}
                step={1}
                value={settings.cleanupLogRetention}
                onChange={(event) => {
                  const nextValue = Math.min(100, Math.max(1, Math.floor(Number(event.target.value) || 10)));
                  updateSettings({ cleanupLogRetention: nextValue });
                }}
                className="h-9 w-20 rounded-xl border border-[var(--border-color)] bg-[var(--bg-card)] px-3 text-right text-sm text-[var(--text-primary)] outline-none transition focus:border-[var(--brand-green)]"
                title={t('logRetention.title')}
              />
              <span className="text-xs text-[var(--text-muted)]">{t('logRetention.unit')}</span>
            </div>
          </div>
        </div>
      </div>

      {/* 数据管理 */}
      <div className="space-y-3 pt-2 border-t border-[var(--border-color)]">
        <h4 className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider flex items-center gap-2">
          <History className="w-3.5 h-3.5" />
          {t('sections.dataManagement')}
        </h4>
        <div className="glass-block bg-[var(--bg-main)] rounded-2xl divide-y divide-[var(--border-color)]">
          {/* 当前存储位置 */}
          <div className="space-y-3 p-4">
            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0 text-xs text-[var(--text-muted)]">{t('dataDir.configLocation')}</span>
              <div className="flex min-w-0 items-center gap-2">
                <span className="max-w-[16.43rem] truncate text-right text-[0.71rem] text-[var(--text-faint)]" title={storageInfo?.config_file}>
                  {storageInfo?.config_file ? shortenPathMiddle(storageInfo.config_file) : t('dataDir.loadingPath')}
                </span>
                <button
                  onClick={() => storageInfo?.config_file && handleOpenStoragePath(storageInfo.config_file, t('dataDir.configLocation'))}
                  disabled={!storageInfo?.config_file}
                  className="shrink-0 text-[0.71rem] text-[var(--brand-green)] transition hover:opacity-80 disabled:opacity-40"
                >
                  {commonT('go')}
                </button>
              </div>
            </div>
            {webviewDataDir && (
              <div className="flex items-center justify-between gap-3">
                <span className="shrink-0 text-xs text-[var(--text-muted)]">{t('dataDir.webviewData')}</span>
                {/* 与「配置位置」「数据位置」保持一致：可截断的路径 + 前往按钮。
                    这行只有便携版会出现（安装版用系统默认目录），但能打开就该能点。 */}
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="max-w-[16.43rem] truncate text-right text-[0.71rem] text-[var(--text-faint)]"
                    title={webviewDataDir}
                  >
                    {shortenPathMiddle(webviewDataDir)}
                  </span>
                  <button
                    onClick={() => handleOpenStoragePath(webviewDataDir, t('dataDir.webviewData'))}
                    className="shrink-0 text-[0.71rem] text-[var(--brand-green)] transition hover:opacity-80"
                  >
                    {commonT('go')}
                  </button>
                </div>
              </div>
            )}
            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0 text-xs text-[var(--text-muted)]">{t('dataDir.dataLocation')}</span>
              <div className="flex min-w-0 items-center gap-2">
                <span className="max-w-[16.43rem] truncate text-[0.71rem] text-[var(--text-faint)]" title={dataDir}>
                  {dataDir || t('dataDir.loadingPath')}
                </span>
                <button
                  onClick={() => handleOpenStoragePath(dataDir, t('dataDir.dataLocation'))}
                  className="shrink-0 text-[0.71rem] text-[var(--brand-green)] transition hover:opacity-80"
                >
                  {commonT('go')}
                </button>
              </div>
            </div>
            {writeDiagnostic?.portable_root && writeDiagnostic.preferred_writable === false && (
              // 便携目录不可写：数据只能临时存放在 AppData，必须明确告知并给出解决办法。
              <div className="space-y-1 rounded-xl bg-[var(--color-warning)]/10 px-3 py-2">
                <p className="flex items-start gap-1.5 text-[0.79rem] text-[var(--color-warning)]">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {writeDiagnostic.active_writable
                    ? t('dataDir.portableFallbackWarning', { path: writeDiagnostic.preferred_data_directory })
                    : t('dataDir.portableReadOnlyBlocked')}
                </p>
                <p className="break-all pl-5 text-[0.71rem] text-[var(--text-faint)]">
                  {t('dataDir.portableRootLabel')}: {writeDiagnostic.portable_root}
                </p>
              </div>
            )}
            {storageInfo && !storageInfo.can_write && (
              <p className="flex items-start gap-1.5 text-[0.79rem] text-[var(--color-danger)]">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {t('dataDir.cannotWrite')}
              </p>
            )}
            {storageInfo?.migration_completed && storageInfo.distribution_channel === 'portable' && (
              <p className="flex items-center gap-1.5 text-[0.79rem] text-[var(--brand-green)]">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                {t('dataDir.migrationDone')}
              </p>
            )}
            {storageInfo?.migration_available && (
              <button
                onClick={handleMigrateLegacyData}
                disabled={isMigratingLegacyData}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--brand-green)] px-3 py-2 text-xs text-[var(--brand-green)] transition hover:bg-[var(--brand-green-10)] disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isMigratingLegacyData ? 'animate-spin' : ''}`} />
                {isMigratingLegacyData ? t('dataDir.migratingBtn') : t('dataDir.migrateBtn')}
              </button>
            )}
          </div>
          {/* 更改数据目录 */}
          <button
            onClick={handleChangeDataDir}
            disabled={isChangingDir}
            className="w-full flex items-center justify-between p-4 hover:bg-[var(--bg-hover)] transition-colors group disabled:opacity-50"
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-[var(--brand-green-10)] flex items-center justify-center">
                {isChangingDir ? (
                  <RefreshCw className="w-4.5 h-4.5 text-[var(--brand-green)] animate-spin" />
                ) : (
                  <FolderOpen className="w-4.5 h-4.5 text-[var(--brand-green)]" />
                )}
              </div>
              <div className="text-left">
                <p className="text-sm font-medium text-[var(--text-primary)]">{t('dataDir.changeDir')}</p>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">{t('dataDir.changeDirDesc')}</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--text-secondary)] transition-colors" />
          </button>
          {/* 打开日志文件夹 */}
          <button
            onClick={handleOpenLogsFolder}
            className="w-full flex items-center justify-between p-4 hover:bg-[var(--bg-hover)] transition-colors group"
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-[var(--brand-green-10)] flex items-center justify-center">
                <History className="w-4.5 h-4.5 text-[var(--brand-green)]" />
              </div>
              <div className="text-left">
                <p className="text-sm font-medium text-[var(--text-primary)]">{t('dataDir.viewLogs')}</p>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">{t('dataDir.viewLogsDesc')}</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--text-secondary)] transition-colors" />
          </button>
          {/* 清空本地数据 */}
          <button
            onClick={handleClearData}
            disabled={isClearing}
            className="w-full flex items-center justify-between p-4 hover:bg-[var(--bg-hover)] rounded-b-2xl transition-colors group disabled:opacity-50"
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-[var(--color-danger)]/10 flex items-center justify-center">
                {isClearing ? (
                  <RefreshCw className="w-4.5 h-4.5 text-[var(--color-danger)] animate-spin" />
                ) : (
                  <Trash2 className="w-4.5 h-4.5 text-[var(--color-danger)]" />
                )}
              </div>
              <div className="text-left">
                <p className="text-sm font-medium text-[var(--text-primary)]">{t('dataDir.clearData')}</p>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">{t('dataDir.clearDataDesc')}</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--text-secondary)] transition-colors" />
          </button>
        </div>
      </div>

      <ClearLocalDataDialog
        isOpen={clearDialogOpen}
        items={clearableItems}
        selectedIds={selectedClearItemIds}
        isClearing={isClearing}
        onToggleItem={toggleClearItem}
        onCancel={() => setClearDialogOpen(false)}
        onConfirm={executeClearData}
      />

      {/* 系统快捷工具 */}
      <div className="space-y-3 pt-2 border-t border-[var(--border-color)]">
        <h4 className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider flex items-center gap-2">
          <Rocket className="w-3.5 h-3.5" />
          {t('sections.systemTools')}
        </h4>
        <div className="glass-block bg-[var(--bg-main)] rounded-2xl divide-y divide-[var(--border-color)]">
          {/* 开机启动管理 */}
          <button
            onClick={() => openStartupManager().catch(console.error)}
            className="w-full flex items-center justify-between p-4 hover:bg-[var(--bg-hover)] first:rounded-t-2xl transition-colors group"
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-[var(--brand-green-10)] flex items-center justify-center">
                <Rocket className="w-4.5 h-4.5 text-[var(--brand-green)]" />
              </div>
              <div className="text-left">
                <p className="text-sm font-medium text-[var(--text-primary)]">{t('systemTools.startup')}</p>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">{t('systemTools.startupDesc')}</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--text-secondary)] transition-colors" />
          </button>
          {/* 存储感知 */}
          <button
            onClick={() => openStorageSettings().catch(console.error)}
            className="w-full flex items-center justify-between p-4 hover:bg-[var(--bg-hover)] last:rounded-b-2xl transition-colors group"
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-[var(--brand-green-10)] flex items-center justify-center">
                <HardDrive className="w-4.5 h-4.5 text-[var(--brand-green)]" />
              </div>
              <div className="text-left">
                <p className="text-sm font-medium text-[var(--text-primary)]">{t('systemTools.storage')}</p>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">{t('systemTools.storageDesc')}</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--text-secondary)] transition-colors" />
          </button>
        </div>
      </div>
    </div>
  );
}

// 中间省略可以同时保留盘符、目录层级和配置文件名，用户仍可通过 title 查看完整路径。
function shortenPathMiddle(path: string, maxLength = 54): string {
  if (path.length <= maxLength) {
    return path;
  }

  const visibleLength = maxLength - 3;
  const leftLength = Math.ceil(visibleLength * 0.45);
  const rightLength = visibleLength - leftLength;
  return `${path.slice(0, leftLength)}...${path.slice(-rightLength)}`;
}

function SearchEngineSettings() {
  const { t } = useTranslation('settings');
  const [searchEngine, setSearchEngine] = useState<SearchEngine>(() => getStoredSearchEngine());

  useEffect(() => {
    const handleSearchEngineChange = (event: Event) => {
      const nextEngine = (event as CustomEvent<SearchEngine>).detail;
      setSearchEngine(nextEngine);
    };

    window.addEventListener(SEARCH_ENGINE_CHANGED_EVENT, handleSearchEngineChange);
    return () => window.removeEventListener(SEARCH_ENGINE_CHANGED_EVENT, handleSearchEngineChange);
  }, []);

  const handleChange = (engine: SearchEngine) => {
    setSearchEngine(engine);
    setStoredSearchEngine(engine);
  };

  return (
    <div className="flex items-center justify-between pt-4 border-t border-[var(--border-color)]">
      <div>
        <p className="text-sm font-medium text-[var(--text-primary)] flex items-center gap-1.5">
          <Search className="w-4 h-4 text-[var(--text-muted)]" />
          {t('searchEngine.label')}
        </p>
        <p className="text-xs text-[var(--text-muted)] mt-1">
          {t('searchEngine.desc')}
        </p>
      </div>
      <Select<SearchEngine>
        value={searchEngine}
        options={SEARCH_ENGINE_OPTIONS}
        onChange={handleChange}
        widthClass="w-32"
      />
    </div>
  );
}
