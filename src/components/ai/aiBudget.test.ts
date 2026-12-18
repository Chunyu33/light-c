// ============================================================================
// 整次请求预算：system + 历史 + 摘要 + 工具预留都不能突破上限
// ============================================================================

import { describe, expect, it } from 'vitest';
import { buildTurnMessages, estimateBaselineContextUsage } from './AiAssistant';
import {
  estimateOutboundMessages,
  REQUEST_INPUT_TOKEN_BUDGET,
  TOOL_SCHEMA_TOKEN_RESERVE,
} from './aiHistory';
import type { AiChatMessage, AiChatProducer } from '../../types/ai';

const producer: AiChatProducer = {
  profileId: 'p1',
  providerId: 'deepseek',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-flash',
  reasoningEffort: '',
};

function message(
  role: 'user' | 'assistant',
  content: string,
  at: number,
  extra: Partial<AiChatMessage> = {},
): AiChatMessage {
  return { id: `${role}-${at}`, role, content, at, ...extra };
}

describe('buildTurnMessages：整次请求预算是硬上限', () => {
  it('多轮历史加思维链一起计入，摘要作为 user 背景数据，工具预算按剩余额度给', () => {
    const history: AiChatMessage[] = [];
    for (let index = 0; index < 20; index += 1) {
      history.push(message('user', `第${index}个问题`.repeat(20), index * 2 + 1));
      history.push(
        message('assistant', `第${index}个回答`.repeat(30), index * 2 + 2, {
          reasoningContent: '思'.repeat(300),
          producedBy: producer,
        }),
      );
    }
    const built = buildTurnMessages(
      history,
      '继续分析',
      [],
      'junk-clean',
      producer,
      undefined,
      false,
      false,
      true,
    );
    expect(built.overBudget).toBe(false);
    const total = estimateOutboundMessages(built.messages) + TOOL_SCHEMA_TOKEN_RESERVE;
    expect(total).toBeLessThanOrEqual(REQUEST_INPUT_TOKEN_BUDGET);
    expect(built.remainingToolTokens).toBeGreaterThan(0);
    expect(built.remainingToolTokens).toBeLessThanOrEqual(
      REQUEST_INPUT_TOKEN_BUDGET - total,
    );
    expect(built.summaryState.entries.length).toBeGreaterThan(0);
    expect(built.messages.filter((item) => item.role === 'system')).toHaveLength(1);
    expect(built.messages[1]?.role).toBe('user');
    expect(built.messages[1]?.content).toContain('HISTORY_SUMMARY_DATA');
  });

  it('当前提问自身已超出总预算时明确标记 overBudget，不生成截断后的请求', () => {
    const built = buildTurnMessages(
      [],
      '问'.repeat(REQUEST_INPUT_TOKEN_BUDGET + 100),
      [],
      'junk-clean',
      producer,
      undefined,
      false,
      false,
      true,
    );
    expect(built.overBudget).toBe(true);
  });

  it('历史里的超长工具原文按实际截断副本估算，不会把最新一轮整轮挤掉', () => {
    const history: AiChatMessage[] = [
      message('user', '看文件', 1),
      message('assistant', 'a'.repeat(100_000), 2, { localToolOutput: true }),
      message('assistant', '结论', 3),
      message('user', '继续', 4),
      message('assistant', '回答', 5),
    ];
    const built = buildTurnMessages(
      history,
      '再问一句',
      [],
      'junk-clean',
      producer,
      undefined,
      false,
      false,
      true,
    );
    expect(built.overBudget).toBe(false);
    const total = estimateOutboundMessages(built.messages) + TOOL_SCHEMA_TOKEN_RESERVE;
    expect(total).toBeLessThan(10_000);
    // 送给模型的副本已经被截到约 8000 字符，而界面/磁盘仍保留 rawTurn 的原文。
    const toolMessage = built.messages.find((item) => item.content.includes('工具结果过长'));
    expect(toolMessage?.role).toBe('user');
    expect(toolMessage?.content.length).toBeLessThan(9_000);
  });
});

describe('estimateBaselineContextUsage：输入区容量提示', () => {
  it('有历史时按与真实请求相同的预算口径估算，百分比在 0–100 之间', () => {
    const history: AiChatMessage[] = [
      message('user', '这个目录里是什么？', 1),
      message('assistant', '这里主要是一些日志缓存。', 2),
    ];
    const usage = estimateBaselineContextUsage('junk-clean', history, undefined, producer, false);
    expect(usage.budgetTokens).toBe(REQUEST_INPUT_TOKEN_BUDGET);
    expect(usage.windowTokens).toBe(32_000);
    expect(usage.usedTokens).toBeGreaterThan(0);
    expect(usage.usedTokens).toBeLessThanOrEqual(REQUEST_INPUT_TOKEN_BUDGET);
    expect(usage.percent).toBeGreaterThan(0);
    expect(usage.percent).toBeLessThanOrEqual(100);
  });

  it('空历史也返回系统提示与工具预留的基础占用，不产生负百分比', () => {
    const usage = estimateBaselineContextUsage('junk-clean', [], undefined, producer, false);
    expect(usage.usedTokens).toBeGreaterThan(0);
    expect(usage.percent).toBeGreaterThanOrEqual(0);
    expect(usage.percent).toBeLessThanOrEqual(100);
  });

  it('窗口档位会同时驱动真实请求预算与容量环的分母', () => {
    const history: AiChatMessage[] = [
      message('user', '这个目录是什么？', 1),
      message('assistant', '是日志目录。', 2),
    ];
    const usage = estimateBaselineContextUsage(
      'junk-clean',
      history,
      undefined,
      producer,
      false,
      64_000,
    );
    expect(usage.budgetTokens).toBe(48_000);
    expect(usage.windowTokens).toBe(64_000);

    const built = buildTurnMessages(
      [],
      '问'.repeat(30_000),
      [],
      'junk-clean',
      producer,
      undefined,
      false,
      false,
      true,
      '',
      128_000,
    );
    expect(built.overBudget).toBe(false);
    const total = estimateOutboundMessages(built.messages) + TOOL_SCHEMA_TOKEN_RESERVE;
    expect(total).toBeGreaterThan(REQUEST_INPUT_TOKEN_BUDGET);
    expect(total).toBeLessThanOrEqual(96_000);
  });
});
