// ============================================================================
// AI 工具策略单测：声明清单与执行白名单必须同步更新
// ============================================================================

import { describe, expect, it } from 'vitest';
import type { AiChatMessage } from '../../types/ai';
import type { ModuleActions } from './moduleActionRegistry';
import {
  FILE_TOOLS,
  TOOL_LIST_DIRECTORY,
  TOOL_PROPOSE_DELETE,
  TOOL_READ_FILE,
  TOOL_READ_ITEM_DETAIL,
  TOOL_READ_ITEMS,
  TOOL_SELECT_ITEMS,
  TOOL_SUGGEST_CLEANUP,
  buildToolPolicy,
  toolsForRound,
} from './aiToolPolicy';

const user = (content: string): AiChatMessage => ({ role: 'user', content });

const allActions: ModuleActions = {
  readItems: () => ({ lines: ['row'], total: 1 }),
  readItemDetail: () => 'detail',
  selectItems: () => undefined,
  deleteItems: async () => ({ deletedCount: 1, failures: [] }),
  resolveTargets: () => [],
};

describe('buildToolPolicy', () => {
  it('文件读取开关关闭时：不声明也不放行文件工具', () => {
    const policy = buildToolPolicy({
      actions: allActions,
      history: [],
      userText: '帮我看看 D:\\logs\\app.log 里写了什么',
      fileReadEnabled: false,
    });
    expect(policy.declared).not.toContain(TOOL_LIST_DIRECTORY);
    expect(policy.declared).not.toContain(TOOL_READ_FILE);
    expect(policy.alwaysExecutable).not.toContain(TOOL_READ_FILE);
    // 只读模块工具 + 评估用建议工具正常声明与放行（建议工具不改数据）
    expect(policy.declared).toEqual([TOOL_READ_ITEMS, TOOL_READ_ITEM_DETAIL, TOOL_SUGGEST_CLEANUP]);
    expect(policy.alwaysExecutable).toEqual([
      TOOL_READ_ITEMS,
      TOOL_READ_ITEM_DETAIL,
      TOOL_SUGGEST_CLEANUP,
    ]);
    expect(toolsForRound(policy, policy.declared)).toContain(TOOL_READ_ITEMS);
  });

  it('开关打开时：声明并放行两个文件工具，且不依赖模块登记', () => {
    const policy = buildToolPolicy({
      actions: null,
      history: [],
      userText: '读一下 D:\\logs\\app.log',
      fileReadEnabled: true,
    });
    expect(policy.declared).toEqual(FILE_TOOLS);
    expect(policy.alwaysExecutable).toEqual([TOOL_READ_ITEMS, TOOL_READ_ITEM_DETAIL, ...FILE_TOOLS]);
    expect(toolsForRound(policy, policy.declared)).toEqual([
      ...FILE_TOOLS,
      TOOL_READ_ITEMS,
      TOOL_READ_ITEM_DETAIL,
    ]);
  });

  it('skipLookup 场景：既不声明文件工具，也不在执行层放行', () => {
    const policy = buildToolPolicy({
      actions: allActions,
      history: [],
      userText: '这个文件是什么',
      skipLookup: true,
      fileReadEnabled: true,
    });
    expect(policy.declared).toEqual([]);
    const executable = toolsForRound(policy, policy.declared);
    expect(executable).not.toContain(TOOL_READ_FILE);
    expect(executable).not.toContain(TOOL_LIST_DIRECTORY);
    expect(executable).not.toContain(TOOL_READ_ITEMS);
    expect(executable).not.toContain(TOOL_READ_ITEM_DETAIL);
    expect(executable).not.toContain(TOOL_SUGGEST_CLEANUP);
  });

  it('会改数据的工具只在用户要求动手时声明；且后续轮（未重新声明）不放行', () => {
    const ask = buildToolPolicy({
      actions: allActions,
      history: [],
      userText: '回收站里面有什么',
      fileReadEnabled: true,
    });
    expect(ask.declared).not.toContain(TOOL_SELECT_ITEMS);
    expect(ask.declared).not.toContain(TOOL_PROPOSE_DELETE);
    // 评估类提问也能拿到建议工具（只展示可勾选清单，不改数据）
    expect(ask.declared).toContain(TOOL_SUGGEST_CLEANUP);

    const act = buildToolPolicy({
      actions: allActions,
      history: [user('帮我把回收站删了')],
      userText: '好，删吧',
    });
    expect(act.declared).toContain(TOOL_SELECT_ITEMS);
    expect(act.declared).toContain(TOOL_PROPOSE_DELETE);
    const firstRound = toolsForRound(act, act.declared);
    expect(firstRound).toContain(TOOL_PROPOSE_DELETE);
    expect(firstRound).toContain(TOOL_SELECT_ITEMS);
    // 后续轮次没有 tools 声明：会改数据的工具不能再放行，只读工具照旧
    const laterRound = toolsForRound(act, []);
    expect(laterRound).not.toContain(TOOL_PROPOSE_DELETE);
    expect(laterRound).not.toContain(TOOL_SELECT_ITEMS);
    expect(laterRound).toContain(TOOL_READ_ITEMS);
    // 建议工具不改数据：后续轮次仍可放行
    expect(laterRound).toContain(TOOL_SUGGEST_CLEANUP);
  });

  it('模块没登记的能力不会出现在声明或白名单里', () => {
    const policy = buildToolPolicy({
      actions: { readItemDetail: () => 'detail' },
      history: [user('帮我删掉它')],
      userText: '删掉',
      fileReadEnabled: false,
    });
    expect(policy.declared).toEqual([TOOL_READ_ITEM_DETAIL]);
    expect(policy.alwaysExecutable).toEqual([TOOL_READ_ITEMS, TOOL_READ_ITEM_DETAIL]);
    expect(toolsForRound(policy, policy.declared)).toEqual([TOOL_READ_ITEM_DETAIL, TOOL_READ_ITEMS]);
  });
});
