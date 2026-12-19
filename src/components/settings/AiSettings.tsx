// ============================================================================
// AI 助手设置页
//
// 只做界面与交互：网络请求、密钥存储、协议适配全在后端，
// 所以这里**永远接触不到明文 API Key** —— 只显示掩码。
// ============================================================================

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, CheckCircle2, Loader2, Plus, Sparkles } from 'lucide-react';
import { Select } from '../ui/Select';
import { Switch } from '../ui/Switch';
import { useToast } from '../Toast';
import { useSettings } from '../../contexts';
import {
  clearAiProfileKey,
  deleteAiProfile,
  getAiConfig,
  listAiProviders,
  saveAiProfile,
  setActiveAiProfile,
  setAiDataDir,
  setAiOptions,
  testAiConnection,
} from '../../api/ai';
import { openInFolder, pickFolderDialog } from '../../api/commands';
import { notifyAiConfigChanged, subscribeAiConfig } from '../ai/aiConfigSignal';
import { resetBallPosition } from '../ai/useBallPosition';
import { CONTEXT_WINDOW_TIERS, contextWindowLabel } from '../ai/aiHistory';
import { ConfirmDialog } from '../ConfirmDialog';
import type { AiProviderPreset, AiPublicConfig } from '../../types/ai';

/** 统一的设置行：左侧标题与描述，右侧控件。
 *
 *  ⚠️ 窄窗口下右侧控件整体换到下一行，而不是把左侧文字压成一条竖线。
 *  之前是「左 min-w-0（可无限压缩）+ 右 shrink-0（不可压缩）」的硬两列：
 *  AI 数据目录这一行右侧是「长路径 + 打开/更改/恢复三个按钮」，宽度不够时
 *  左侧描述被挤成 4~5 行（issue 截图）。
 *  现在容器允许 wrap、左侧给一个 em 基准宽度：够宽仍是左右两列，
 *  不够时右侧整块落到下一行，描述保持可读。 */
function SettingRow({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
      <div className="min-w-0 flex-1 basis-[10em]">
        <p className="text-sm font-medium text-[var(--text-primary)]">{title}</p>
        {description ? <div className="text-xs text-[var(--text-muted)] mt-1">{description}</div> : null}
      </div>
      <div className="shrink-0 max-w-full">{children}</div>
    </div>
  );
}

/** 统一样式的文本输入框（设置页里目前只有本页用到）。 */
function TextField({
  value,
  placeholder,
  onChange,
  widthClass = 'w-64',
  password = false,
}: {
  value: string;
  placeholder?: string;
  onChange: (next: string) => void;
  widthClass?: string;
  password?: boolean;
}) {
  return (
    <input
      type={password ? 'password' : 'text'}
      value={value}
      placeholder={placeholder}
      spellCheck={false}
      onChange={(event) => onChange(event.target.value)}
      className={`${widthClass} rounded-xl border border-[var(--border-color)] bg-[var(--bg-card)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--brand-green)]`}
    />
  );
}

interface AiBehaviorOptions {
  maxToolRounds: number;
  allowFileRead: boolean;
  allowedFileRoots: string[];
  contextWindowTokens: number;
}

export function AiSettings() {
  const { t } = useTranslation('settings');
  const { showToast } = useToast();
  const { settings, updateSettings } = useSettings();

  const [providers, setProviders] = useState<AiProviderPreset[]>([]);
  const [saved, setSaved] = useState<AiPublicConfig | null>(null);
  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [isTesting, setIsTesting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [loaded, setLoaded] = useState(false);

  // 表单草稿：与已保存配置分开，改动不落盘直到点保存/测试
  /** 档案显示名。可留空 —— 后端会回落到服务商名，避免列表出现空白项。 */
  const [profileName, setProfileName] = useState('');
  const [providerId, setProviderId] = useState('deepseek');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  // 密钥输入框始终为空：留空 = 沿用已保存的密钥（后端约定）
  const [apiKey, setApiKey] = useState('');
  // AI 数据目录：留空 = 跟随主数据目录（默认位置，显示为占位提示）。
  // 它是**全局设置**，不属于某个服务商 —— 换服务商不该把聊天记录也搬走。
  const [dataDir, setDataDir] = useState('');
  // 全局对话行为选项：文件读取开关（默认关）与工具轮次（2~20，默认 8）。
  // 与数据目录一样落在后端配置里，改动即保存，不跟档案草稿走。
  const [allowFileRead, setAllowFileRead] = useState(false);
  const [maxToolRoundsText, setMaxToolRoundsText] = useState('8');
  const [allowedFileRoots, setAllowedFileRoots] = useState<string[]>([]);
  const [contextWindowTokens, setContextWindowTokens] = useState(0);
  /**
   * 全局选项的即时镜像与写入队列：
   * 失焦提交轮次、点击开关、添加目录可能在同一帧各自读到旧的 React state，
   * 直接发多个 setAiOptions 会发生“后发请求覆盖先发请求”的丢更新。所有修改都基于
   * optionsRef 的最新快照，按队列顺序落盘；回滚以最后一次成功保存的快照为准。
   */
  const optionsRef = useRef<AiBehaviorOptions>({
    maxToolRounds: 8,
    allowFileRead: false,
    allowedFileRoots: [],
    contextWindowTokens: 0,
  });
  const savedOptionsRef = useRef<AiBehaviorOptions>({
    maxToolRounds: 8,
    allowFileRead: false,
    allowedFileRoots: [],
    contextWindowTokens: 0,
  });
  const optionsSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const pendingOptionSavesRef = useRef(0);

  const mirrorOptions = useCallback((next: AiBehaviorOptions) => {
    optionsRef.current = next;
    setAllowFileRead(next.allowFileRead);
    setMaxToolRoundsText(String(next.maxToolRounds));
    setAllowedFileRoots(next.allowedFileRoots);
    setContextWindowTokens(next.contextWindowTokens);
  }, []);

  const syncOptionsFromConfig = useCallback(
    (config: AiPublicConfig, updateSaved: boolean) => {
      const next: AiBehaviorOptions = {
        maxToolRounds: config.maxToolRounds ?? 8,
        allowFileRead: Boolean(config.allowFileRead),
        allowedFileRoots: config.allowedFileRoots ?? [],
        contextWindowTokens: config.contextWindowTokens ?? 0,
      };
      if (updateSaved) savedOptionsRef.current = next;
      mirrorOptions(next);
    },
    [mirrorOptions],
  );
  // 当前正在编辑的档案 id。表单里的字段都属于它。
  const [activeId, setActiveId] = useState('');
  // 思考强度。**默认空 = 不发这个参数** —— 无法自动探测模型是否支持，
  // 发了不支持的模型可能直接报错，所以默认保持安静。
  const [reasoningEffort, setReasoningEffort] = useState('');
  /**
   * 是否展开了编辑区。
   * 列表默认是**只读**的：字段只在点「编辑」或「新增」时展开，
   * 平时不占版面、也不会让人误以为"随便改改就生效了"。
   */
  const [isEditing, setIsEditing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [presetList, config] = await Promise.all([listAiProviders(), getAiConfig()]);
        if (cancelled) return;
        setProviders(presetList);
        setSaved(config);
        // 表单初值取自"当前档案"，不是某个全局字段 —— 多档案之后只有档案才是配置单位
        const active = config.profiles.find((item) => item.id === config.activeProfileId) ?? config.profiles[0];
        const preset = presetList.find((item) => item.id === active?.providerId);
        setActiveId(active?.id ?? '');
        setProfileName(active?.name ?? '');
        setProviderId(active?.providerId || preset?.id || 'deepseek');
        setBaseUrl(active?.baseUrl || preset?.baseUrl || '');
        setModel(active?.model || '');
        // 模型下拉直接读档案里缓存的列表：重启后也还在，不用每次进来重新拉
        setModelOptions(active?.models ?? []);
        setReasoningEffort(active?.reasoningEffort ?? '');
        setDataDir(config.dataDir || '');
        syncOptionsFromConfig(config, true);

        // 模型列表为空时自动拉一次：用户不该为了"看见有哪些模型"先去点一次测试连接。
        // 失败在这里静默忽略 —— 多半是还没填密钥或没联网，点「测试连接」会给明确错误。
        if (active && active.hasApiKey && active.models.length === 0) {
          void testAiConnection()
            .then((models) => {
              if (cancelled || models.length === 0) return;
              setModelOptions(models);
              // 还没选模型就顺手选第一个，省一步
              if (!active.model) setModel(models[0]);
            })
            .catch(() => undefined);
        }
      } catch (error) {
        if (!cancelled) setErrorMessage(String(error));
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /** 当前档案：密钥状态与新档案名都取它 —— 多档案之后没有"全局密钥"这种东西。 */
  const activeProfile = useMemo(
    () => saved?.profiles.find((item) => item.id === saved.activeProfileId) ?? saved?.profiles[0],
    [saved],
  );

  const currentPreset = useMemo(
    () => providers.find((item) => item.id === providerId),
    [providers, providerId],
  );

  /** 切换服务商时，把地址与默认模型一并带过去 —— 用户只需要再填一个密钥。 */
  const handleProviderChange = useCallback(
    (nextId: string) => {
      const previousPreset = providers.find((item) => item.id === providerId);
      const preset = providers.find((item) => item.id === nextId);
      setProviderId(nextId);
      if (preset) {
        setBaseUrl(preset.baseUrl);
        setModel(preset.defaultModel);
        // 名称跟随服务商**仅在用户没改过名时**：还是空或仍等于旧预设名，说明没自定义过。
        // 用户手填过就保留，别把他起的名字覆盖掉。
        setProfileName((current) =>
          current.trim() === '' || current === previousPreset?.name ? preset.name : current,
        );
      }
      setModelOptions([]);
      setErrorMessage('');
    },
    [providers, providerId],
  );

  /** 保存草稿。apiKey 为空时后端会沿用已保存的密钥。 */
  const persist = useCallback(async () => {
    // 密钥留空 = 后端沿用已保存的（前端只拿得到掩码，回传不了明文）
    const next = await saveAiProfile({
      id: activeId,
      // 用户填的名称；留空交给后端回落到服务商名（避免列表出现空白项）
      name: profileName.trim(),
      providerId,
      baseUrl,
      model,
      apiKey,
      reasoningEffort,
    });
    // 数据目录是全局的，单独保存；它不属于任何一份档案。
    // **只有真的变了才写** —— 否则每次保存都要多写一次磁盘、多广播一次"配置已变更"。
    const withDir =
      dataDir === (saved?.dataDir ?? '') ? await getAiConfig() : await setAiDataDir(dataDir);
    setSaved(withDir);
    setActiveId(withDir.activeProfileId);
    // 保存后端会回填 id（新增档案时），这里同步一次，否则再保存会又插入一份
    const active = withDir.profiles.find((item) => item.id === withDir.activeProfileId);
    if (active) setActiveId(active.id);
    setApiKey(''); // 保存成功后清空输入框，回到"掩码显示"状态
    // ⚠️ 保存**不走** applyConfig，所以这里要单独广播一次：
    // 不广播的话助手那份配置副本还是旧的，"刚配好 Key 就点快捷提问"仍会被误拦（Evan 反馈过）。
    notifyAiConfigChanged();
    return next;
  }, [activeId, profileName, providerId, baseUrl, model, apiKey, reasoningEffort, dataDir, saved]);

  const handleSave = useCallback(async () => {
    setIsSaving(true);
    setErrorMessage('');
    try {
      await persist();
      setIsEditing(false); // 保存即完成：收起编辑区，回到只读列表
      showToast({ type: 'success', title: t('aiAssistant.saved') });
    } catch (error) {
      setErrorMessage(String(error));
    } finally {
      setIsSaving(false);
    }
  }, [persist, showToast, t]);

  /**
   * 测试连接 = 先保存再拉模型列表。
   * 必须先保存：后端拉列表时读的是**已保存**的配置，不保存就会拿着旧配置去测。
   */
  const handleTest = useCallback(async () => {
    setIsTesting(true);
    setErrorMessage('');
    try {
      await persist();
      const models = await testAiConnection();
      setModelOptions(models);
      // 拉到了列表但还没选模型时，自动选中第一个，省一步操作
      if (!model.trim() && models.length > 0) setModel(models[0]);
      showToast({
        type: 'success',
        title: t('aiAssistant.testOk'),
        description: t('aiAssistant.testOkDesc', { count: models.length }),
      });
    } catch (error) {
      setErrorMessage(String(error));
    } finally {
      setIsTesting(false);
    }
  }, [persist, model, showToast, t]);

  /** 把一个配置应用到表单上（切换档案、保存后回填都走这里，保证只有一处同步逻辑）。 */
  const applyConfig = useCallback(
    (config: AiPublicConfig) => {
      const active = config.profiles.find((item) => item.id === config.activeProfileId) ?? config.profiles[0];
      const preset = providers.find((item) => item.id === active?.providerId);
      setSaved(config);
      setActiveId(active?.id ?? '');
      setProfileName(active?.name ?? '');
      setProviderId(active?.providerId || preset?.id || 'deepseek');
      setBaseUrl(active?.baseUrl || preset?.baseUrl || '');
      setModel(active?.model || '');
      setModelOptions(active?.models ?? []);
      setReasoningEffort(active?.reasoningEffort ?? '');
      syncOptionsFromConfig(config, true);
      setApiKey('');
      setErrorMessage('');
      // 磁盘上的配置已经变了 —— 通知助手重新读取，否则它那份副本还是旧的，
      // 刚配好服务商就点快捷提问会被误判成没配好
      notifyAiConfigChanged();
    },
    [providers],
  );

  /** 编辑态镜像：订阅回调里读它，避免每次展开/收起编辑区都重新订阅。 */
  const isEditingRef = useRef(isEditing);
  useEffect(() => {
    isEditingRef.current = isEditing;
  }, [isEditing]);

  /**
   * 外部改了配置时同步过来：助手面板在输入框里就地切模型后，磁盘上的 model 已变，
   * 这里不更新的话用户随后点「保存」会用旧模型把它写回去。
   *
   * ⚠️ 只更新状态、**不再广播** —— persist / applyConfig 都会广播，
   * 这里再广播就会和设置页自己形成通知循环。
   */
  useEffect(() => subscribeAiConfig(() => {
    void getAiConfig()
      .then((config) => {
        setSaved(config);
        // 全局选项（不是档案草稿）：外部改动也要同步，避免这里是旧值
        // 本地还有未完成的选项写入时，广播回来的可能是旧快照；不要用它覆盖更新的草稿。
        // 队列完成后会成功广播并重新触发这里，最终与后端一致。
        if (pendingOptionSavesRef.current === 0) syncOptionsFromConfig(config, true);
        // 编辑中保留用户草稿：只换基准值，别覆盖他正在填的模型名
        if (isEditingRef.current) return;
        const active = config.profiles.find((item) => item.id === config.activeProfileId) ?? config.profiles[0];
        setActiveId(active?.id ?? '');
        setModel(active?.model ?? '');
        setModelOptions(active?.models ?? []);
      })
      .catch((error) => console.error('同步 AI 配置失败:', error));
  }), []);

  /**
   * 表单里有没有没保存的改动。
   *
   * 只是用来在"切档案 / 新增 / 删除"这三个**会丢改动**的入口先问一句。
   * 判据是"和新密钥是否填了 + 四个字段是否偏离已保存值"，不比时间戳 —— 简单且不会误报。
   */
  const isDirty = useMemo(() => {
    if (apiKey.trim()) return true;
    const current = saved?.profiles.find((item) => item.id === activeId);
    // 新建中的草稿没有对照物，不当作"未保存改动"（用户本来就在编辑）
    if (!current) return false;
    return (
      profileName.trim() !== current.name ||
      providerId !== current.providerId ||
      baseUrl !== current.baseUrl ||
      model !== current.model ||
      reasoningEffort !== current.reasoningEffort
    );
  }, [apiKey, saved, activeId, profileName, providerId, baseUrl, model, reasoningEffort]);

  /** 待确认的"丢弃改动"动作：有未保存改动时先把动作挂在这里，确认后再执行 */
  const [pendingDiscard, setPendingDiscard] = useState<(() => void) | null>(null);

  /** 执行一个会丢改动的操作：干净就直接执行，脏就先问一句 */
  const confirmUnsaved = useCallback(
    (action: () => void) => {
      if (!isDirty) {
        action();
        return;
      }
      setPendingDiscard(() => action);
    },
    [isDirty],
  );

  const handleSwitchProfile = useCallback(
    async (profileId: string) => {
      if (profileId === activeId) return;
      try {
        applyConfig(await setActiveAiProfile(profileId));
      } catch (error) {
        setErrorMessage(String(error));
      }
    },
    [activeId, applyConfig],
  );

  /**
   * 新增：**先不建档**，只展开一张空白表单。
   * 保存成功后才真正创建并出现在列表里 —— 否则列表里会先多出一条半成品配置，
   * 用户取消掉还留着一条空壳（Evan 反馈过）。
   *
   * ⚠️ 默认服务商（DeepSeek）的**地址和默认模型也要一并带出来**：
   * 只设 providerId 的话，下拉框显示 DeepSeek、接口地址却是空的，
   * 用户得先切到别家再切回来才出现（Evan 反馈过）。这里复用同一份预设，和切换时一致。
   */
  const handleAddProfile = useCallback(() => {
    const preset = providers.find((item) => item.id === 'deepseek') ?? providers[0];
    setActiveId('');
    // 预填服务商名作为初始名，用户可以改成自己好认的；留空则由后端回落到服务商名。
    setProfileName(preset?.name ?? '');
    setProviderId(preset?.id ?? 'deepseek');
    setBaseUrl(preset?.baseUrl ?? '');
    setModel(preset?.defaultModel ?? '');
    setModelOptions([]);
    setApiKey('');
    setErrorMessage('');
    setIsEditing(true);
  }, [providers]);

  const handleDeleteProfile = useCallback(
    async (profileId: string) => {
      try {
        applyConfig(await deleteAiProfile(profileId));
      } catch (error) {
        setErrorMessage(String(error));
      }
    },
    [applyConfig],
  );

  /**
   * 移除这块档案已保存的密钥（档案保留）。
   * 撤销一份可能泄露的 Key 是安全操作，所以要能单独做 —— 不必删掉整份档案。
   */
  const handleClearKey = useCallback(async () => {
    if (!activeId) return;
    setIsSaving(true);
    setErrorMessage('');
    try {
      applyConfig(await clearAiProfileKey(activeId));
      setApiKey('');
      showToast({ type: 'success', title: t('aiAssistant.removeKeyDone') });
    } catch (error) {
      setErrorMessage(String(error));
    } finally {
      setIsSaving(false);
    }
  }, [activeId, applyConfig, showToast, t]);

  /**
   * 下拉选项：拉取到的模型 + **当前模型本身**。
   *
   * 必须把当前值也放进去：模型可能不在拉取结果里（列表还没拉到、或这个模型已下线），
   * 那种情况下 Select 找不到匹配项会显示成空白，用户会以为配置丢了。
   */
  const modelSelectOptions = useMemo(() => {
    const options = modelOptions.map((id) => ({ value: id, label: id }));
    if (model && !modelOptions.includes(model)) options.unshift({ value: model, label: model });
    return options;
  }, [modelOptions, model]);

  /** 上下文窗口档位：与设置页其它下拉一样复用通用 Select，不直接暴露原生 select。 */
  const contextWindowOptions = useMemo(
    () => [
      { value: '0', label: t('aiAssistant.contextWindowAuto') },
      ...CONTEXT_WINDOW_TIERS.map((tokens) => ({
        value: String(tokens),
        label: contextWindowLabel(tokens),
      })),
    ],
    [t],
  );

  /** 点某一行的「编辑」：先切到它（表单永远编辑当前档案），再展开编辑区。 */
  const handleStartEdit = useCallback(
    async (profileId: string) => {
      if (profileId !== activeId) await handleSwitchProfile(profileId);
      setIsEditing(true);
    },
    [activeId, handleSwitchProfile],
  );

  /** 取消编辑：收起并**把表单恢复成已保存的样子**，丢弃这次改动。 */
  const handleCancelEdit = useCallback(() => {
    if (saved) applyConfig(saved);
    setIsEditing(false);
  }, [saved, applyConfig]);

  /** 打开 AI 数据目录（用系统文件管理器）。目录不存在时提示一下，不要静默失败。 */
  const handleOpenDataDir = useCallback(async () => {
    const target = saved?.resolvedDataDir;
    if (!target) return;
    try {
      await openInFolder(target);
    } catch (error) {
      setErrorMessage(String(error));
    }
  }, [saved]);

  /**
   * 选择 AI 数据目录。reset = 恢复默认位置（跟随主数据目录）。
   * 选完**立即保存** —— 文件夹选择器点完还要用户再去找"保存"按钮很反直觉。
   */
  const handlePickDataDir = useCallback(
    async (reset: boolean) => {
      try {
        const folder = reset ? '' : await pickFolderDialog();
        if (folder === null) return; // 用户取消
        applyConfig(await setAiDataDir(folder));
      } catch (error) {
        setErrorMessage(String(error));
      }
    },
    [applyConfig],
  );

  /** 把最新选项快照排进串行保存队列；并发修改按顺序落盘，最后一次快照一定胜出。 */
  const queuePersistOptions = useCallback(
    (next: AiBehaviorOptions) => {
      const snapshot: AiBehaviorOptions = {
        ...next,
        allowedFileRoots: [...next.allowedFileRoots],
      };
      mirrorOptions(snapshot);
      pendingOptionSavesRef.current += 1;
      setErrorMessage('');
      const task = optionsSaveChainRef.current.then(async () => {
        try {
          const returned = await setAiOptions(
            snapshot.maxToolRounds,
            snapshot.allowFileRead,
            snapshot.allowedFileRoots,
            snapshot.contextWindowTokens,
          );
          const savedSnapshot: AiBehaviorOptions = {
            maxToolRounds: returned.maxToolRounds ?? snapshot.maxToolRounds,
            allowFileRead: Boolean(returned.allowFileRead),
            allowedFileRoots: returned.allowedFileRoots ?? [],
            contextWindowTokens: returned.contextWindowTokens ?? 0,
          };
          savedOptionsRef.current = savedSnapshot;
          // 只有当前没有任何更新的本地修改时，才用后端响应回填界面与整份 saved；
          // 否则保留用户更新的快照，等队列里后面的请求把它写进去。
          if (optionsRef.current === snapshot) {
            optionsRef.current = savedSnapshot;
            mirrorOptions(savedSnapshot);
            setSaved(returned);
            setErrorMessage('');
          }
          // 助手面板持有一份配置副本：不广播的话开关/轮次要等重开面板才生效。
          notifyAiConfigChanged();
        } catch (error) {
          if (optionsRef.current === snapshot) {
            const rollback = savedOptionsRef.current;
            mirrorOptions({ ...rollback, allowedFileRoots: [...rollback.allowedFileRoots] });
            setErrorMessage(String(error));
          } else {
            // 已有更新的本地修改，失败的是旧快照；后续队列项会继续尝试写最新值。
            console.error('保存 AI 选项旧快照失败:', error);
          }
        } finally {
          pendingOptionSavesRef.current = Math.max(0, pendingOptionSavesRef.current - 1);
        }
      });
      optionsSaveChainRef.current = task;
    },
    [mirrorOptions],
  );

  /** 轮次输入框失焦/回车时提交；非 2~20 的整数直接回退到已保存值。 */
  const handleCommitToolRounds = useCallback(() => {
    const parsed = Number(maxToolRoundsText.trim());
    const current = optionsRef.current;
    if (!Number.isInteger(parsed) || parsed < 2 || parsed > 20) {
      setMaxToolRoundsText(String(current.maxToolRounds));
      return;
    }
    if (parsed === current.maxToolRounds) {
      setMaxToolRoundsText(String(parsed));
      return;
    }
    queuePersistOptions({ ...current, maxToolRounds: parsed });
  }, [maxToolRoundsText, queuePersistOptions]);

  /** 添加一个用户明确授权的读取根目录；后端仍会在每次文件调用时校验真实路径。 */
  const handleAddFileRoot = useCallback(async () => {
    try {
      const folder = await pickFolderDialog();
      if (folder === null || !folder.trim()) return;
      const current = optionsRef.current;
      const key = folder.trim().split('/').join('\\').toLowerCase();
      if (current.allowedFileRoots.some((root) => root.split('/').join('\\').toLowerCase() === key)) return;
      queuePersistOptions({
        ...current,
        allowedFileRoots: [...current.allowedFileRoots, folder.trim()],
      });
    } catch (error) {
      setErrorMessage(String(error));
    }
  }, [queuePersistOptions]);

  const handleRemoveFileRoot = useCallback(
    (root: string) => {
      const current = optionsRef.current;
      queuePersistOptions({
        ...current,
        allowedFileRoots: current.allowedFileRoots.filter((item) => item !== root),
      });
    },
    [queuePersistOptions],
  );

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <h4 className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider flex items-center gap-2">
          <Sparkles className="w-3.5 h-3.5" />
          {t('aiAssistant.section')}
        </h4>

        {/* 入口显示开关：没配服务商的用户不希望右下角悬浮球和行内 AI 按钮一直占着界面。
            关掉只隐藏入口，服务商配置与密钥全部保留（重新打开立刻恢复）。 */}
        <div className="glass-block bg-[var(--bg-main)] rounded-2xl px-5 py-3.5 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-medium text-[var(--text-primary)]">{t('aiAssistant.enableEntry')}</p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">{t('aiAssistant.enableEntryDesc')}</p>
            {/* 球拖走后不用一点点拖回去。位置存在 localStorage，与设置页不共享状态 ——
                调用 hook 导出的函数清掉存储并广播，悬浮球自己回到右侧居中。 */}
            <button
              type="button"
              onClick={resetBallPosition}
              className="mt-1.5 text-xs text-[var(--brand-green)] transition-opacity hover:opacity-80"
            >
              {t('aiAssistant.resetBallPosition')}
            </button>
          </div>
          <Switch
            checked={settings.aiAssistantEnabled}
            onChange={(checked) => updateSettings({ aiAssistantEnabled: checked })}
            aria-label={t('aiAssistant.enableEntry')}
          />
        </div>

        <div className="glass-block bg-[var(--bg-main)] rounded-2xl p-5 space-y-5">
          {/* 服务商列表：参考 deepseek harness —— 竖排列表、每行一个删除、
              底部整行「新增服务商」。
              ⚠️ 只剩一条时**也允许删除**：之前按"至少保留一条"藏起删除按钮，
              用户想清空就得先加一条再删，非常别扭（Evan 反馈过）。*/}
          <div className="space-y-1.5">
            {saved?.profiles.map((profile) => {
              const isActive = profile.id === saved.activeProfileId;
              const label =
                profile.name ||
                providers.find((item) => item.id === profile.providerId)?.name ||
                profile.providerId ||
                t('aiAssistant.profileUnnamed');
              return (
                <div
                  key={profile.id}
                  className={`flex items-center gap-2 rounded-xl border px-3 py-1.5 transition-colors ${
                    isActive
                      ? 'border-[var(--brand-green)] bg-[var(--brand-green-10)]'
                      : 'border-[var(--border-color)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => confirmUnsaved(() => void handleSwitchProfile(profile.id))}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    {/* 圆点 = 是否已配置密钥，一眼看出哪条能用 */}
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        profile.hasApiKey ? 'bg-[var(--brand-green)]' : 'bg-[var(--text-muted)]'
                      }`}
                      title={profile.hasApiKey ? t('aiAssistant.profileReady') : t('aiAssistant.profileNoKey')}
                    />
                    <span className="truncate text-sm text-[var(--text-primary)]">{label}</span>
                    {profile.model ? (
                      <span className="truncate text-xs text-[var(--text-muted)]">· {profile.model}</span>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleStartEdit(profile.id)}
                    className="shrink-0 rounded-lg border border-[var(--border-color)] px-2.5 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    {t('aiAssistant.profileEdit')}
                  </button>
                  <button
                    type="button"
                    onClick={() => confirmUnsaved(() => void handleDeleteProfile(profile.id))}
                    className="shrink-0 rounded-lg px-2 py-1 text-xs text-[var(--text-muted)] transition-colors hover:bg-[var(--color-danger)]/10 hover:text-[var(--color-danger)]"
                  >
                    {t('aiAssistant.profileDelete')}
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              onClick={() => confirmUnsaved(() => handleAddProfile())}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--border-color)] py-2 text-xs text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              <Plus className="h-3.5 w-3.5" />
              {t('aiAssistant.profileAdd')}
            </button>
          </div>

          {isEditing ? (
          <>
          {/* 名称放在服务商之上：先给这份配置起个名字，再看它接的是哪家。
              留空会回落到服务商名，列表里不会出现空白项。 */}
          <SettingRow title={t('aiAssistant.profileName')} description={t('aiAssistant.profileNameDesc')}>
            <TextField
              value={profileName}
              onChange={setProfileName}
              placeholder={currentPreset?.name}
              widthClass="w-64"
            />
          </SettingRow>

          <div className="border-t border-[var(--border-color)] pt-5">
          <SettingRow title={t('aiAssistant.provider')} description={t('aiAssistant.providerDesc')}>
            <Select<string>
              value={providerId}
              options={providers.map((item) => ({ value: item.id, label: item.name }))}
              onChange={handleProviderChange}
              widthClass="w-64"
            />
          </SettingRow>
          </div>

          <div className="border-t border-[var(--border-color)] pt-5">
            <SettingRow title={t('aiAssistant.baseUrl')} description={t('aiAssistant.baseUrlDesc')}>
              <TextField value={baseUrl} onChange={setBaseUrl} widthClass="w-64" />
            </SettingRow>
          </div>

          <div className="border-t border-[var(--border-color)] pt-5">
            <SettingRow
              title={t('aiAssistant.apiKey')}
              description={
                activeProfile?.hasApiKey
                  ? t('aiAssistant.apiKeySaved', { masked: activeProfile?.apiKeyMasked ?? '' })
                  : currentPreset?.local
                    // 本地推理（Ollama / LM Studio / vLLM）不需要鉴权，提示可以直接留空，
                    // 不然用户会以为必填而卡在这一步。
                    ? t('aiAssistant.apiKeyOptionalDesc')
                    : t('aiAssistant.apiKeyDesc')
              }
            >
              <div className="flex items-center gap-2">
                <TextField
                  value={apiKey}
                  onChange={setApiKey}
                  placeholder={
                    activeProfile?.hasApiKey
                      ? t('aiAssistant.apiKeyKeep')
                      : currentPreset?.local
                        ? t('aiAssistant.apiKeyOptionalHint')
                        : 'sk-...'
                  }
                  widthClass="w-64"
                  password
                />
                {/* 已配置时才出现：撤销一份可能泄露的 Key 必须做得到，但不能误点到空白按钮上 */}
                {activeProfile?.hasApiKey ? (
                  <button
                    type="button"
                    onClick={() => void handleClearKey()}
                    disabled={isSaving}
                    className="shrink-0 rounded-lg px-2 py-1 text-xs text-[var(--color-danger)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                  >
                    {t('aiAssistant.removeKey')}
                  </button>
                ) : null}
              </div>
            </SettingRow>
          </div>

          <div className="border-t border-[var(--border-color)] pt-5">
            <SettingRow title={t('aiAssistant.model')} description={t('aiAssistant.modelDesc')}>
              {/* 用项目自己的 Select（与通用设置里"语言"那个是同一个组件），
                  不自己造下拉 —— 之前用原生 datalist 时它会按已输入内容过滤候选，
                  结果当前值把其它候选项全筛掉了，看起来"选不上"。 */}
              {modelSelectOptions.length > 0 ? (
                <Select<string>
                  value={model}
                  options={modelSelectOptions}
                  onChange={setModel}
                  widthClass="w-64"
                  searchable
                  searchPlaceholder={t('aiAssistant.modelSearch')}
                  emptyText={t('aiAssistant.modelNoMatch')}
                />
              ) : (
                /* 连当前值都没有（没配过、也没拉到列表）：退化成文本输入，
                   避免出现一个点不动的空下拉。 */
                <TextField
                  value={model}
                  onChange={setModel}
                  placeholder={currentPreset?.defaultModel || 'model-name'}
                  widthClass="w-64"
                />
              )}
            </SettingRow>
          </div>

          {/* 思考强度：只在用户主动选择时才发送。
              ⚠️ 无法自动探测模型支持与否（模型列表不返回能力信息），
              所以默认留空不发送 —— 这比替用户猜要不要发更可靠。 */}
          <div className="border-t border-[var(--border-color)] pt-5">
            <SettingRow
              title={t('aiAssistant.reasoningEffort')}
              description={t('aiAssistant.reasoningEffortDesc')}
            >
              <Select<string>
                value={reasoningEffort}
                options={[
                  { value: '', label: t('aiAssistant.reasoningDefault') },
                  { value: 'low', label: 'low' },
                  { value: 'medium', label: 'medium' },
                  { value: 'high', label: 'high' },
                ]}
                onChange={setReasoningEffort}
                widthClass="w-64"
              />
            </SettingRow>
          </div>


          </>) : null}


          {/* 动作行也只在编辑态出现：不编辑时看到「保存」会让人以为有未保存的改动 */}
          {isEditing ? (
          <div className="border-t border-[var(--border-color)] pt-5 flex items-center justify-between gap-4">
            <div className="min-w-0 text-xs">
              {currentPreset?.local ? (
                <span className="flex items-center gap-1.5 text-[var(--brand-green)]">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  {t('aiAssistant.localHint')}
                </span>
              ) : (
                <span className="text-[var(--text-muted)]">{t('aiAssistant.remoteHint')}</span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={handleCancelEdit}
                className="rounded-lg border border-[var(--border-color)] px-3 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                {t('aiAssistant.profileCancel')}
              </button>
              <button
                type="button"
                onClick={() => void handleTest()}
                disabled={isTesting || isSaving}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--brand-green)] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[var(--brand-green-hover)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isTesting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                {isTesting ? t('aiAssistant.testing') : t('aiAssistant.test')}
              </button>
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={isSaving || isTesting}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--brand-green)] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[var(--brand-green-hover)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                {t('aiAssistant.save')}
              </button>
            </div>
          </div>
          ) : null}

          {errorMessage ? (
            <div className="flex items-start gap-2 rounded-xl border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/5 p-3 text-xs text-[var(--color-danger)]">
              <AlertCircle className="mt-0.5 w-3.5 h-3.5 shrink-0" />
              <span className="min-w-0 break-all">{errorMessage}</span>
            </div>
          ) : null}

          {!loaded ? (
            <p className="text-xs text-[var(--text-muted)]">{t('aiAssistant.loading')}</p>
          ) : null}
        </div>
      </div>

      {/* AI 数据目录：**全局设置**，不属于任何一份厂商档案，所以单独一张卡片。
          厂商卡片回答"用哪家模型"，这张回答"东西存在哪"，是两件事。 */}
      <div className="glass-block bg-[var(--bg-main)] rounded-2xl p-5">
        <SettingRow title={t('aiAssistant.dataDir')} description={t('aiAssistant.dataDirDesc')}>
          {/* 路径 + 按钮本身也允许换行：窄窗口下三个按钮排到路径下一行，
              而不是让整块溢出卡片。路径给了 min-w-0 才能正常截断。 */}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {/* 直接显示解析后的**真实路径**：用户问的就是"到底存在哪"，
                只写一句"数据目录下的 ai 文件夹"等于没回答。 */}
            <span
              className="min-w-0 max-w-[20em] truncate text-xs text-[var(--text-muted)]"
              title={saved?.resolvedDataDir || ''}
            >
              {saved?.resolvedDataDir || t('aiAssistant.dataDirDefault')}
            </span>
            <button
              type="button"
              onClick={() => void handleOpenDataDir()}
              className="shrink-0 rounded-xl border border-[var(--border-color)] px-3 py-2 text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              {t('aiAssistant.dataDirOpen')}
            </button>
            <button
              type="button"
              onClick={() => void handlePickDataDir(false)}
              className="shrink-0 rounded-xl border border-[var(--border-color)] px-3 py-2 text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              {t('aiAssistant.dataDirPick')}
            </button>
            {dataDir ? (
              <button
                type="button"
                onClick={() => void handlePickDataDir(true)}
                className="shrink-0 rounded-xl px-2 py-2 text-xs text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                {t('aiAssistant.dataDirReset')}
              </button>
            ) : null}
          </div>
        </SettingRow>
      </div>

      {/* 对话行为（全局）：先放模型/预算相关的高频配置，再放文件读取权限；
          这些改动都立即保存，不归属某份档案草稿。 */}
      <div className="glass-block bg-[var(--bg-main)] rounded-2xl p-5 space-y-5">
        <SettingRow
          title={t('aiAssistant.maxToolRounds')}
          description={t('aiAssistant.maxToolRoundsDesc')}
        >
          <input
            type="number"
            min={2}
            max={20}
            step={1}
            value={maxToolRoundsText}
            aria-label={t('aiAssistant.maxToolRounds')}
            onChange={(event) => setMaxToolRoundsText(event.target.value)}
            onBlur={handleCommitToolRounds}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
            className="w-20 rounded-xl border border-[var(--border-color)] bg-[var(--bg-card)] px-3 py-2 text-center text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--brand-green)]"
          />
        </SettingRow>
        <div className="border-t border-[var(--border-color)] pt-5">
          <SettingRow
            title={t('aiAssistant.contextWindow')}
            description={t('aiAssistant.contextWindowDesc')}
          >
            <Select<string>
              value={String(contextWindowTokens)}
              options={contextWindowOptions}
              widthClass="w-44"
              onChange={(value) => {
                queuePersistOptions({
                  ...optionsRef.current,
                  contextWindowTokens: Number(value) || 0,
                });
              }}
            />
          </SettingRow>
        </div>
        <div className="border-t border-[var(--border-color)] pt-5 space-y-3">
          <SettingRow
            title={t('aiAssistant.fileReadEnable')}
            description={t('aiAssistant.fileReadEnableDesc')}
          >
            <Switch
              checked={allowFileRead}
              onChange={(checked) => {
                queuePersistOptions({
                  ...optionsRef.current,
                  allowFileRead: checked,
                });
              }}
              aria-label={t('aiAssistant.fileReadEnable')}
            />
          </SettingRow>
          <SettingRow
            title={t('aiAssistant.fileReadRoots')}
            description={t('aiAssistant.fileReadRootsDesc')}
          >
            <button
              type="button"
              onClick={() => void handleAddFileRoot()}
              className="shrink-0 rounded-xl border border-[var(--border-color)] px-3 py-2 text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              {t('aiAssistant.fileReadRootAdd')}
            </button>
          </SettingRow>
          {allowedFileRoots.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">{t('aiAssistant.fileReadRootsEmpty')}</p>
          ) : (
            <div className="space-y-1.5">
              {allowedFileRoots.map((root) => (
                <div
                  key={root}
                  className="flex items-center gap-2 rounded-xl border border-[var(--border-color)] px-3 py-1.5"
                >
                  <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-secondary)]" title={root}>
                    {root}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleRemoveFileRoot(root)}
                    className="shrink-0 rounded-lg px-2 py-1 text-xs text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--color-danger)]"
                  >
                    {t('aiAssistant.fileReadRootRemove')}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <p className="text-xs text-[var(--text-muted)] leading-relaxed">{t('aiAssistant.privacyNote')}</p>

      {/* 有未保存改动时才拦一次：切档案 / 新增 / 删除都会把当前表单冲掉 */}
      <ConfirmDialog
        isOpen={pendingDiscard !== null}
        title={t('aiAssistant.unsavedTitle')}
        description={t('aiAssistant.unsavedDesc')}
        confirmText={t('aiAssistant.unsavedDiscard')}
        onConfirm={() => {
          const action = pendingDiscard;
          setPendingDiscard(null);
          action?.();
        }}
        onCancel={() => setPendingDiscard(null)}
      />
    </div>
  );
}
