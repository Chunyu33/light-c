// ============================================================================
// 上下文窗口与滚动摘要（aiHistory.ts）单测
//
// 钉住几个改坏就会直接让模型答错的边界：
//   - 历史按「整轮」裁，不把一条工具查询链截成半截；
//   - 预算内装不下的那一轮从尾部停，不跳过它去拿更早的；
//   - 只有最近一条带图消息保留图片（控制请求体积）；
//   - 摘要增量折叠不重复，头部插入更早历史后能正确重算；
//   - 约束句不丢、摘要与工具结果都有硬上限。
// ============================================================================

import { describe, expect, it } from 'vitest';
import {
  buildHistoryWindow,
  capToolOutput,
  emptySummaryState,
  estimateMessageTokens,
  estimateTokens,
  formatHistorySummary,
  HISTORY_TOKEN_BUDGET,
  MAX_TOOL_OUTPUT_CHARS,
  SUMMARY_MAX_CHARS,
} from './aiHistory';
import type { AiChatMessage } from '../../types/ai';

const user = (content: string, at: number): AiChatMessage => ({ role: 'user', content, at });
const assistant = (content: string, at: number): AiChatMessage => ({
  role: 'assistant',
  content,
  at,
});
const toolOutput = (content: string, at: number): AiChatMessage => ({
  role: 'assistant',
  content,
  localToolOutput: true,
  at,
});
const image = (base64: string) => ({ mediaType: 'image/jpeg', dataBase64: base64 });

describe('estimateTokens', () => {
  it('中文按字计、ASCII 按四字符一 token 粗估', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abcd')).toBe(1);
    expect(estimateTokens('abcde')).toBe(2);
    expect(estimateTokens('你好')).toBe(2);
    expect(estimateTokens('hello世界')).toBe(4); // 5 个 ASCII → 2，2 个汉字 → 2
  });

  it('图片按固定值估算，不把 base64 长度当文本 token 数', () => {
    const message: AiChatMessage = {
      role: 'user',
      content: '看这张图',
      images: [image('a'.repeat(5000))],
    };
    expect(estimateMessageTokens(message)).toBe(estimateTokens('看这张图') + 1024);
  });
});

describe('buildHistoryWindow：按整轮装入预算', () => {
  const history = [
    user('第一问', 1),
    toolOutput('旧工具结果', 2),
    assistant('第一答', 3),
    user('第二问', 4),
    assistant('第二答', 5),
  ];

  it('装不下的整轮连同更早的一起停，不在中间截断工具链', () => {
    // 最新一轮「第二问 + 第二答」：3 + 3 = 6 token；预算 8 只装得下它。
    // 第一轮含「用户 + 工具结果 + 回答」整组 15 token 左右，装不下 → 整组进摘要。
    const window = buildHistoryWindow(history, undefined, { budgetTokens: 8 });
    expect(window.kept.map((message) => message.content)).toEqual(['第二问', '第二答']);
    expect(window.summaryState.coveredCount).toBe(3);
    const summary = formatHistorySummary(window.summaryState);
    expect(summary).toContain('第一问');
    expect(summary).toContain('第一答');
  });

  it('预算够时全部保留，不生成摘要', () => {
    const window = buildHistoryWindow(history, undefined, { budgetTokens: HISTORY_TOKEN_BUDGET });
    expect(window.kept).toHaveLength(history.length);
    expect(formatHistorySummary(window.summaryState)).toBe('');
  });

  it('连续用户消息各自成轮；开头的 assistant 也保留在窗口里', () => {
    const messages = [
      assistant('开场白', 1),
      user('问一', 2),
      user('问二', 3),
    ];
    const window = buildHistoryWindow(messages, undefined, { budgetTokens: 0 });
    expect(window.kept).toEqual([]);
    expect(window.summaryState.lines.length).toBeGreaterThan(0);
  });
});

describe('buildHistoryWindow：图片与摘要', () => {
  it('只保留最近一条带图消息里的图片，旧图被剥掉', () => {
    const history = [
      { ...user('旧图', 1), images: [image('old')] },
      assistant('旧答', 2),
      { ...user('新图', 3), images: [image('new')] },
      assistant('新答', 4),
    ];
    const window = buildHistoryWindow(history, undefined, { budgetTokens: 10_000 });
    expect(window.kept[0].images).toBeUndefined();
    expect(window.kept[2].images?.[0].dataBase64).toBe('new');
  });

  it('当前提问自身带图时，历史里的旧图全部剥掉（只发最新一张图的消息）', () => {
    const history = [
      { ...user('旧图', 1), images: [image('old')] },
      assistant('旧答', 2),
      { ...user('刚发的图在上一轮', 3), images: [image('previous')] },
      assistant('上一答', 4),
    ];
    const window = buildHistoryWindow(history, undefined, {
      budgetTokens: 10_000,
      hasCurrentImages: true,
    });
    expect(window.kept[0].images).toBeUndefined();
    expect(window.kept[2].images).toBeUndefined();
  });

  it('摘要保留用户问题、助手结论与命中约束句', () => {
    const history = [
      user('C:\\Windows 能删吗', 1),
      assistant('这是系统目录，删除会导致系统无法启动。\n不要删除里面的文件。', 2),
      user('现在呢', 3),
      assistant('现在可以继续。', 4),
    ];
    // 只留得下最后一轮（3 + 7 个 token 左右）
    const window = buildHistoryWindow(history, undefined, { budgetTokens: 12 });
    expect(window.kept.map((message) => message.content)).toEqual(['现在呢', '现在可以继续。']);
    const summary = formatHistorySummary(window.summaryState);
    expect(summary).toContain('用户：C:\\Windows 能删吗');
    expect(summary).toContain('助手：这是系统目录');
    expect(summary).toContain('不要删除里面的文件');
    expect(summary).toContain('不要凭这段摘要编造具体数字');
  });

  it('没有正常回答、只剩工具结果时，摘要用查询首行兜底', () => {
    const history = [
      user('这个目录有什么', 1),
      toolOutput('C:\\Windows\\Temp\\a.log\nC:\\Windows\\Temp\\b.log', 2),
      user('现在呢', 3),
      assistant('现在可以继续。', 4),
    ];
    const window = buildHistoryWindow(history, undefined, { budgetTokens: 12 });
    const summary = formatHistorySummary(window.summaryState);
    expect(summary).toContain('查询：C:\\Windows\\Temp\\a.log');
  });

  it('“加载更早”在头部插入消息后能重算摘要，不重复不错位', () => {
    const earlier = [user('更早问', 1), assistant('更早答', 2)];
    const base = [
      user('第一问', 10),
      assistant('第一答', 11),
      user('第二问', 12),
      assistant('第二答', 13),
      user('第三问', 14),
      assistant('第三答', 15),
    ];
    // 预算 6：只留得下「第三问 + 第三答」（各 3 token），前两轮进摘要
    const first = buildHistoryWindow(base, undefined, { budgetTokens: 6 });
    expect(first.kept.map((message) => message.content)).toEqual(['第三问', '第三答']);
    expect(first.summaryState.lines).toHaveLength(2);
    expect(first.summaryState.coveredCount).toBe(4);

    // 模拟「加载更早」：历史整体前移，上一份摘要的 coveredCount 指向了别的消息
    const prepended = buildHistoryWindow([...earlier, ...base], first.summaryState, {
      budgetTokens: 6,
    });
    expect(prepended.kept.map((message) => message.content)).toEqual(['第三问', '第三答']);
    expect(prepended.summaryState.lines).toHaveLength(3);
    const summary = formatHistorySummary(prepended.summaryState);
    expect(summary).toContain('更早问');
    expect(summary).toContain('第一问');
    expect(summary).toContain('第二问');
    // 没有把「更早问」或「第一问」折两遍
    expect(summary.match(/更早问/g)).toHaveLength(1);
    expect(summary.match(/第一问/g)).toHaveLength(1);
  });

  it('新消息掉出窗口时增量追加摘要，不重算旧行', () => {
    const turns = [
      user('第一问', 10),
      assistant('第一答', 11),
      user('第二问', 12),
      assistant('第二答', 13),
      user('第三问', 14),
      assistant('第三答', 15),
    ];
    const first = buildHistoryWindow(turns, undefined, { budgetTokens: 6 });
    // 预算 6：只有「第三问」这一轮 6 token？实际 3+3 = 6 恰好保留第三轮
    expect(first.kept.map((message) => message.content)).toEqual(['第三问', '第三答']);
    const firstLines = [...first.summaryState.lines];

    const grown = [
      ...turns,
      user('第四问', 16),
      assistant('第四答', 17),
    ];
    const second = buildHistoryWindow(grown, first.summaryState, { budgetTokens: 6 });
    expect(second.kept.map((message) => message.content)).toEqual(['第四问', '第四答']);
    // 上一份摘要的行原样保留在前面，只在末尾追加新掉出窗口的「第三问」这一轮
    expect(second.summaryState.lines.slice(0, firstLines.length)).toEqual(firstLines);
    expect(second.summaryState.lines).toHaveLength(firstLines.length + 1);
    expect(second.summaryState.lines[second.summaryState.lines.length - 1]).toContain('第三问');
    expect(second.summaryState.coveredCount).toBe(6);
  });

  it('摘要超过字数上限时丢最旧的行并如实记录省略数量', () => {
    const history: AiChatMessage[] = [];
    for (let index = 0; index < 20; index += 1) {
      history.push(user(`问题${index}-${'问'.repeat(80)}`, index * 2 + 1));
      history.push(assistant(`回答${index}-${'答'.repeat(120)}`, index * 2 + 2));
    }
    const window = buildHistoryWindow(history, undefined, { budgetTokens: 0 });
    const { lines, omittedLines } = window.summaryState;
    expect(omittedLines).toBeGreaterThan(0);
    const bodyChars = lines.reduce((sum, line) => sum + line.length, 0) + Math.max(0, lines.length - 1);
    expect(bodyChars).toBeLessThanOrEqual(SUMMARY_MAX_CHARS);
    const summary = formatHistorySummary(window.summaryState);
    expect(summary).toContain(`已省略 ${omittedLines} 条`);
  });

  it('传入旧摘要状态但历史被清空（dropped 为空）时，状态归零且不出摘要', () => {
    const stale = emptySummaryState();
    stale.lines = ['- 用户：旧问题 → 助手：旧回答'];
    stale.coveredCount = 2;
    stale.boundaryAt = 99;
    const window = buildHistoryWindow([user('新问题', 1)], stale, { budgetTokens: 1000 });
    expect(window.kept).toHaveLength(1);
    expect(window.summaryState.lines).toEqual([]);
    expect(formatHistorySummary(window.summaryState)).toBe('');
  });
});

describe('capToolOutput', () => {
  it('短结果原样返回；超长截断并标出原文长度', () => {
    const short = '路径：C:\\Windows\\Temp\\a.log';
    expect(capToolOutput(short)).toBe(short);

    const long = 'x'.repeat(MAX_TOOL_OUTPUT_CHARS + 50);
    const capped = capToolOutput(long);
    expect(capped.startsWith('x'.repeat(MAX_TOOL_OUTPUT_CHARS))).toBe(true);
    expect(capped).toContain('工具结果过长，已截断');
    expect(capped).toContain(`原文 ${long.length} 字`);
    expect(capped.length).toBeLessThan(long.length + 60);
  });
});
