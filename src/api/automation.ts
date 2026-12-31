import { invoke } from '@tauri-apps/api/core';

export interface AutomationPolicy {
  enabled: boolean;
  protected_dirs: string[];
}

export interface AutomationConfig extends AutomationPolicy {
  cli_path: string;
  cli_installed: boolean;
}

export function getAutomationSettings(): Promise<AutomationConfig> {
  return invoke('get_automation_settings');
}

// CLI 位置始终由后端提供，不能作为可写的权限配置回传。
export function saveAutomationSettings(policy: AutomationPolicy): Promise<AutomationConfig> {
  return invoke('save_automation_settings', {
    enabled: policy.enabled,
    protectedDirs: policy.protected_dirs,
  });
}

export function formatMcpConfig(cliPath: string): string {
  // 由 JSON 序列化处理 Windows 路径，避免手动转义破坏空格或反斜杠。
  return JSON.stringify({ mcpServers: { lightc: { command: cliPath, args: ['mcp'] } } }, null, 2);
}
