import { useEffect, useState } from 'react';
import { Copy, FolderPlus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  formatMcpConfig,
  getAutomationSettings,
  saveAutomationSettings,
  type AutomationConfig,
  type AutomationPolicy,
} from '../../api/automation';
import { pickFolderDialog } from '../../api/commands';
import { ConfirmDialog } from '../ConfirmDialog';
import { useToast } from '../Toast';
import { Switch } from '../ui/Switch';

export function AutomationSettings() {
  const { t } = useTranslation('settings');
  const [config, setConfig] = useState<AutomationConfig | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    // 读取失败时禁用整个编辑区，避免用空列表覆盖用户之前设置的保护目录。
    let active = true;
    setLoadError(null);
    getAutomationSettings().then(
      (settings) => { if (active) setConfig(settings); },
      (error) => { if (active) setLoadError(String(error)); },
    );
    return () => { active = false; };
  }, [attempt]);

  if (loadError !== null) {
    return (
      <div role="alert" className="space-y-3 break-all text-sm text-[var(--text-secondary)]">
        <p>{t('automation.loadFailed')} {loadError}</p>
        <button className="text-[var(--brand-green)]" onClick={() => setAttempt(attempt + 1)}>
          {t('common:retry')}
        </button>
      </div>
    );
  }
  if (!config) return <p className="text-sm text-[var(--text-muted)]">{t('common:loading')}</p>;

  return (
    <div className="space-y-5 text-sm text-[var(--text-primary)]">
      <McpConnection config={config} />
      <CleanupPermissions config={config} onSaved={setConfig} />
    </div>
  );
}

function McpConnection({ config }: { config: AutomationConfig }) {
  const { t } = useTranslation('settings');
  const { showToast } = useToast();
  const copyConfig = async () => {
    try {
      await navigator.clipboard.writeText(formatMcpConfig(config.cli_path));
      showToast({ type: 'success', title: t('feedback.copied') });
    } catch (error) {
      showToast({ type: 'error', title: t('automation.copyFailed'), description: String(error) });
    }
  };

  return (
    <div className="glass-block space-y-3 rounded-2xl bg-[var(--bg-main)] p-5">
      <h4 className="font-medium">{t('automation.connection')}</h4>
      <p className="text-xs leading-relaxed text-[var(--text-muted)]">{t('automation.connectionHint')}</p>
      <code className="block select-text break-all rounded-xl bg-[var(--bg-card)] p-3 text-xs">{config.cli_path}</code>
      {config.cli_installed ? (
        <button onClick={copyConfig} className="flex items-center gap-2 rounded-xl bg-[var(--brand-green)] px-4 py-2 text-white hover:opacity-90">
          <Copy className="h-4 w-4" />{t('automation.copy')}
        </button>
      ) : (
        <p className="text-xs text-[var(--color-warning)]">{t('automation.missing')}</p>
      )}
    </div>
  );
}

interface PermissionProps {
  config: AutomationConfig;
  onSaved: (settings: AutomationConfig) => void;
}

function CleanupPermissions({ config, onSaved }: PermissionProps) {
  const { t } = useTranslation('settings');
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ policy: AutomationPolicy; removedFolder?: string } | null>(null);
  const { enabled, protected_dirs: folders } = config;
  // 弹窗打开时键盘仍可能聚焦到后面的控件，避免旧提案覆盖更新后的权限。
  const locked = busy || pending !== null;

  // 只有后端持久化成功才更新开关，关闭权限失败时保留真实状态。
  const save = async (policy: AutomationPolicy) => {
    setBusy(true);
    try {
      onSaved(await saveAutomationSettings(policy));
    } catch (error) {
      showToast({ type: 'error', title: t('automation.saveFailed'), description: String(error) });
    } finally {
      setBusy(false);
      setPending(null);
    }
  };

  const addFolder = async () => {
    setBusy(true);
    try {
      const folder = await pickFolderDialog(t('automation.add'));
      // 同一目录被重复选择时不写盘，避免列表出现重复项。
      if (folder && !folders.includes(folder)) {
        await save({ enabled, protected_dirs: [...folders, folder] });
      }
    } catch (error) {
      showToast({ type: 'error', title: t('automation.pickFailed'), description: String(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="glass-block space-y-4 rounded-2xl bg-[var(--bg-main)] p-5">
      <div className="flex items-center justify-between gap-3">
        <h4 className="font-medium">{t('automation.enable')}</h4>
        <Switch
          aria-label={t('automation.enable')}
          disabled={locked}
          checked={enabled}
          onChange={(checked) => {
            // 扩大权限必须确认，关闭则立即保存。
            const policy = { enabled: checked, protected_dirs: folders };
            if (checked) setPending({ policy });
            else void save(policy);
          }}
        />
      </div>
      <p className="text-xs leading-relaxed text-[var(--text-muted)]">{t('automation.scope')}</p>
      <div className="space-y-2 border-t border-[var(--border-color)] pt-4">
        <h4 className="font-medium">{t('automation.protected')}</h4>
        <p className="text-xs text-[var(--text-muted)]">{t('automation.protectedHint')}</p>
        {folders.map((path) => (
          <div key={path} className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg-card)] px-3 py-2">
            <span className="select-text break-all text-xs">{path}</span>
            <button
              disabled={locked}
              aria-label={t('automation.remove', { path })}
              title={t('automation.remove', { path })}
              onClick={() => setPending({
                policy: { enabled, protected_dirs: folders.filter((entry) => entry !== path) },
                removedFolder: path,
              })}
              className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
        <button disabled={locked} onClick={addFolder} className="flex items-center gap-2 py-1 text-[var(--brand-green)] disabled:opacity-50">
          <FolderPlus className="h-4 w-4" />{t('automation.add')}
        </button>
      </div>
      <ConfirmDialog
        isOpen={pending !== null}
        title={t(pending?.removedFolder ? 'automation.removeTitle' : 'automation.enable')}
        description={t('automation.scope')}
        warning={pending?.removedFolder}
        isDanger
        isConfirming={busy}
        onCancel={() => { if (!busy) setPending(null); }}
        onConfirm={() => { if (pending && !busy) void save(pending.policy); }}
      />
    </div>
  );
}
