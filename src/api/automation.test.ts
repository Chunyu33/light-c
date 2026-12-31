import { describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { formatMcpConfig, saveAutomationSettings } from './automation';

// 只检查前端发送的结构，不修改本机实际权限。
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

describe('自动化配置', () => {
  it('中文、空格和反斜杠在客户端解析后仍属于同一条命令路径', () => {
    const command = 'D:\\应用 工具\\LightC\\lightc-cli.exe';
    expect(JSON.parse(formatMcpConfig(command))).toEqual({
      mcpServers: { lightc: { command, args: ['mcp'] } },
    });
  });

  it('关闭自动清理时保留保护目录且不回写可执行文件信息', async () => {
    const settings = { enabled: false, protected_dirs: ['C:\\Users'], cli_path: 'untrusted', cli_installed: true };
    await saveAutomationSettings(settings);
    expect(invoke).toHaveBeenCalledWith('save_automation_settings', {
      enabled: false, protectedDirs: settings.protected_dirs,
    });
  });
});
