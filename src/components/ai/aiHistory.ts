// ============================================================================
// AI 历史上下文窗口与滚动摘要（纯函数）
//
// 上下文治理只做两件事：
//   1. 决定哪些历史消息还能进请求 —— 按 token 粗估预算、按「轮」整组装入，
//      不把一条工具查询链截成半截；
//   2. 被裁掉的整轮压成摘要（本地规则，不额外调模型），支持增量折叠：
//      每次只把新掉出窗口的轮折进摘要，而不是重读全部历史。
//
// 这里不碰 React、不碰请求、不读写磁盘：输入历史与上一份摘要状态，
// 输出保留的历史与新的摘要状态。保持纯函数是为了用单测钉住这几种边界：
//   当前轮永远保留（由调用方另拼）、旧图片不重发、摘要增量不重复、加载更早后能重算。
// ============================================================================

import type { AiChatMessage } from '../../types/ai';

/**
 * 历史窗口的 token 粗估预算。
 * 只约束「历史」这一块；系统提示、数据摘要、滚动摘要与当前轮都不占这里 ——
 * 当前轮可能带一条很长的工具结果，它必须完整保留，不能为了塞旧历史去裁它。
 */
export const HISTORY_TOKEN_BUDGET = 6000;

/**
 * 单条工具结果最多带多少字符进模型上下文。
 * 只截断发给模型的副本：界面显示与落盘仍是完整记录（用户能看到原始输出）。
 */
export const MAX_TOOL_OUTPUT_CHARS = 8000;

/** 滚动摘要正文的字符硬上限（不含头尾说明行）。 */
export const SUMMARY_MAX_CHARS = 1600;

/** 一张图在请求里按固定值估算：不把 base64 的字符数当 token（既失真又会把预算吃光）。 */
const IMAGE_TOKEN_ESTIMATE = 1024;

/** 摘要每行里各部分的截取上限，控制单行长度、让有限额度装下更多轮。 */
const SUMMARY_USER_CHARS = 60;
const SUMMARY_ANSWER_CHARS = 100;
const SUMMARY_TOOL_CHARS = 60;
const SUMMARY_CONSTRAINT_CHARS = 80;
const SUMMARY_MAX_CONSTRAINTS = 2;

/**
 * 「像是约束/提醒」的用词。摘要里只保留命中的短句 ——
 * 用户说过的「不要动 X」如果只留在被裁掉的历史里，模型下一轮就可能动 X。
 */
const CONSTRAINT_HINTS = [
  '不要', '不能', '不可', '不建议', '禁止', '切勿', '慎',
  '别动', '别删', '别改', '别碰', '小心',
  "don't", 'do not', 'never', 'avoid', 'not recommended', 'caution', 'warning',
  'しないで', '危険', '注意',
];

/** 增量摘要状态：随每次发送在组件里按模块保存，下一次原样传回来。 */
export interface HistorySummaryState {
  /** 每条被折叠的轮生成一行「用户：… → 助手：…」 */
  lines: string[];
  /** 超出字数上限被裁掉的更早摘要行数（用于如实告知，而不是假装没丢） */
  omittedLines: number;
  /** 当前摘要已覆盖 dropped 数组前多少条消息 */
  coveredCount: number;
  /** 已覆盖的最后一条消息的 at；用来识别「加载更早」在头部插入导致下标错位 */
  boundaryAt: number | null;
}

/** 本次发送可用的历史窗口 + 新的摘要状态。 */
export interface HistoryWindow {
  /** 正序保留的最近若干整轮（已按旧图规则处理过 images） */
  kept: AiChatMessage[];
  /** 传给 formatHistorySummary 生成摘要 system 文本 */
  summaryState: HistorySummaryState;
}

/** 空摘要状态（每次返回新对象，避免调用方误改共享常量）。 */
export function emptySummaryState(): HistorySummaryState {
  return { lines: [], omittedLines: 0, coveredCount: 0, boundaryAt: null };
}

/**
 * 粗估一段文本的 token 数。
 * 只做预算阈值，不追求与具体分词器一致：
 * CJK/假名/全角等按 1 字符 ≈ 1 token，ASCII 按 4 字符 ≈ 1 token，其余非 ASCII 按 1 字符 1 token。
 */
export function estimateTokens(text: string): number {
  let wide = 0;
  let narrow = 0;
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if (code >= 0x2e80) wide += 1;
    else narrow += 1;
  }
  return wide + Math.ceil(narrow / 4);
}

/** 单条消息的 token 粗估（文本 + 图片固定值）。 */
export function estimateMessageTokens(message: AiChatMessage): number {
  const images = message.images?.length ?? 0;
  return estimateTokens(message.content) + images * IMAGE_TOKEN_ESTIMATE;
}

/**
 * 工具结果超长时截断给模型的副本，并明确标出原文长度。
 * 不静默截断：模型需要知道自己看到的不是全部，避免据此下「全部都是…」的结论。
 */
export function capToolOutput(text: string): string {
  const sliced = sliceText(text, MAX_TOOL_OUTPUT_CHARS);
  if (!sliced.truncated) return text;
  return `${sliced.text}…\n（工具结果过长，已截断；原文 ${text.length} 字）`;
}

/**
 * 把历史切成「轮」：每条用户消息起一轮，其后连续的 assistant（含本地工具结果）都归这一轮。
 * 开头如果是 assistant（理论上不该出现），也单独成组，保证不丢消息。
 */
function splitIntoTurns(messages: AiChatMessage[]): AiChatMessage[][] {
  const turns: AiChatMessage[][] = [];
  for (const message of messages) {
    if (message.role === 'user' || turns.length === 0) {
      turns.push([message]);
    } else {
      turns[turns.length - 1].push(message);
    }
  }
  return turns;
}

/**
 * 从新到旧按整轮装入预算；装不下的那一轮连同更早的一起停（不在中间留缺口）。
 */
function selectRecentTurns(turns: AiChatMessage[][], budget: number): AiChatMessage[][] {
  const keptTurns: AiChatMessage[][] = [];
  let used = 0;
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    const cost = turn.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
    if (used + cost > budget) break;
    keptTurns.unshift(turn);
    used += cost;
  }
  return keptTurns;
}

/**
 * 只保留最近一条带图消息里的图片。
 * 图片是 base64 进请求的、每轮全量重发，旧截图对回答当前问题帮助很小却非常贵。
 * `hasCurrentImages`：当前提问本身带图时，历史里的图**全部**剥掉 ——
 * 当前提问不在 history 里、由调用方另拼，不传这个标记就会出现「当前图 + 上一张旧图」两张都发。
 */
function stripOlderImages(messages: AiChatMessage[], hasCurrentImages: boolean): AiChatMessage[] {
  const result = [...messages];
  let seenPicture = hasCurrentImages;
  for (let index = result.length - 1; index >= 0; index -= 1) {
    const message = result[index];
    if (!message.images?.length) continue;
    if (!seenPicture) {
      seenPicture = true;
      continue;
    }
    result[index] = { ...message, images: undefined };
  }
  return result;
}

/**
 * 编排一次历史窗口：
 *   - kept：最近若干整轮（预算内）
 *   - summaryState：被裁掉的整轮折叠出的增量摘要
 */
export function buildHistoryWindow(
  history: AiChatMessage[],
  previousSummary?: HistorySummaryState,
  options: { budgetTokens?: number; hasCurrentImages?: boolean } = {},
): HistoryWindow {
  const budget = options.budgetTokens ?? HISTORY_TOKEN_BUDGET;
  const candidates = history.filter((message) => message.role !== 'system');
  const turns = splitIntoTurns(candidates);
  const kept = stripOlderImages(
    selectRecentTurns(turns, budget).flat(),
    options.hasCurrentImages === true,
  );
  const dropped = candidates.slice(0, Math.max(0, candidates.length - kept.length));
  return { kept, summaryState: foldSummary(dropped, previousSummary) };
}

/**
 * 折叠被裁掉的历史：
 *   - 常规情况：只把新掉出窗口的尾部折进上一份摘要（增量，不重复）；
 *   - 「加载更早」在头部插入了更早的消息，或历史被截短、上一份状态对不上时：
 *     丢弃旧摘要、按当前全部 dropped 重算（结果完整且不会错位）。
 */
function foldSummary(
  dropped: AiChatMessage[],
  previous?: HistorySummaryState,
): HistorySummaryState {
  if (dropped.length === 0) return emptySummaryState();

  const boundaryAt = normalizeAt(dropped[dropped.length - 1]?.at);
  const previousBoundary = previous?.coveredCount
    ? normalizeAt(dropped[previous.coveredCount - 1]?.at)
    : undefined;
  const canAppend =
    previous !== undefined &&
    previous.coveredCount > 0 &&
    previous.coveredCount <= dropped.length &&
    previousBoundary === previous.boundaryAt;

  if (canAppend) {
    const fresh = dropped.slice(previous.coveredCount);
    const merged = pruneSummaryLines(
      [...previous.lines, ...buildSummaryLines(fresh)],
      previous.omittedLines,
    );
    return { ...merged, coveredCount: dropped.length, boundaryAt };
  }

  const rebuilt = pruneSummaryLines(buildSummaryLines(dropped), 0);
  return { ...rebuilt, coveredCount: dropped.length, boundaryAt };
}

/** 时间戳统一成 number | null，避免 undefined 与 null 比较时无谓重算。 */
function normalizeAt(at: number | undefined): number | null {
  return typeof at === 'number' ? at : null;
}

/** 把一组消息（按轮）转成摘要行。 */
function buildSummaryLines(messages: AiChatMessage[]): string[] {
  const lines: string[] = [];
  for (const turn of splitIntoTurns(messages)) {
    const line = describeTurn(turn);
    if (line) lines.push(line);
  }
  return lines;
}

/**
 * 一轮对话压成一行：
 *   用户问什么 → 助手结论是什么 + 命中的约束句。
 * 不把整段回答都塞进去：摘要是「别忘光」，不是把所有内容重存一份。
 */
function describeTurn(turn: AiChatMessage[]): string {
  const userText = turn.find((message) => message.role === 'user')?.content ?? '';
  const asked = firstLine(userText, SUMMARY_USER_CHARS);

  const assistantText =
    turn
      .filter((message) => message.role === 'assistant' && !message.localToolOutput)
      .map((message) => message.content)
      .find((content) => content.trim().length > 0) ?? '';
  const answer = firstLine(assistantText, SUMMARY_ANSWER_CHARS);

  // 只有「没拿到正常回答、只有工具结果」时才用查询首行兜底；
  // 否则原始数据行（路径等）对摘要没价值，模型结论才是有用的信息。
  const toolText = answer
    ? ''
    : turn
        .filter((message) => message.role === 'assistant' && message.localToolOutput)
        .map((message) => message.content)
        .find((content) => content.trim().length > 0) ?? '';
  const toolBrief = toolText ? firstLine(toolText, SUMMARY_TOOL_CHARS) : '';

  const answerPart = answer || (toolBrief ? `查询：${toolBrief}` : '');
  const core = [
    asked ? `用户：${asked}` : '',
    answerPart ? `助手：${answerPart}` : '',
  ]
    .filter(Boolean)
    .join(' → ');
  const constraints = collectConstraints(turn, core);
  if (!core && constraints.length === 0) return '';

  const note = constraints.length > 0 ? `〔约束：${constraints.join('；')}〕` : '';
  return `- ${core}${note}`;
}

/**
 * 找这一轮里的约束句（不要删、先备份之类）。
 * 只取前 `SUMMARY_MAX_CONSTRAINTS` 句，且跳过已经出现在正文摘要里的句子，避免同一句话写两遍。
 */
function collectConstraints(turn: AiChatMessage[], core: string): string[] {
  const found: string[] = [];
  for (const message of turn) {
    if (message.role === 'system' || message.localToolOutput) continue;
    for (const raw of message.content.split(/\r?\n|[。！？!?；;]+/)) {
      const sentence = raw.replace(/\s+/g, ' ').trim();
      if (!sentence) continue;
      const lower = sentence.toLowerCase();
      if (!CONSTRAINT_HINTS.some((hint) => lower.includes(hint))) continue;
      // 已经作为「问句/结论」展示过的，不再重复成约束
      if (core.includes(sentence.slice(0, Math.min(12, sentence.length)))) continue;
      const shortened = firstLine(sentence, SUMMARY_CONSTRAINT_CHARS);
      if (shortened && !found.includes(shortened)) found.push(shortened);
      if (found.length >= SUMMARY_MAX_CONSTRAINTS) return found;
    }
  }
  return found;
}

/**
 * 摘要正文按字数上限裁剪：优先保留最新的行（离当前上下文最近，更可能相关），
 * 丢掉最旧的行并记下 omittedLines，不静默丢弃。
 */
function pruneSummaryLines(
  input: string[],
  initialOmitted: number,
): Pick<HistorySummaryState, 'lines' | 'omittedLines'> {
  const lines = [...input];
  let omittedLines = initialOmitted;
  while (totalChars(lines) > SUMMARY_MAX_CHARS && lines.length > 1) {
    lines.shift();
    omittedLines += 1;
  }
  if (lines.length === 1 && totalChars(lines) > SUMMARY_MAX_CHARS) {
    const sliced = sliceText(lines[0], SUMMARY_MAX_CHARS);
    lines[0] = `${sliced.text}…`;
  }
  return { lines, omittedLines };
}

function totalChars(lines: string[]): number {
  return lines.reduce((sum, line) => sum + line.length, 0) + Math.max(0, lines.length - 1);
}

/** 先把摘要状态渲染成注入 system 的文本；没有折叠过任何内容时返回空串。 */
export function formatHistorySummary(state: HistorySummaryState): string {
  if (state.lines.length === 0) return '';
  const body = [
    ...(state.omittedLines > 0
      ? [`- 更早的摘要条目已省略 ${state.omittedLines} 条`]
      : []),
    ...state.lines,
  ].join('\n');
  return [
    '【更早的对话摘要（原始消息已从上下文移除）】',
    body,
    '需要细节时请让用户重新说明，不要凭这段摘要编造具体数字。',
  ].join('\n');
}

/** 取第一条非空行并折叠空白。 */
function firstLine(content: string, limit: number): string {
  const line =
    content
      .split(/\r?\n/)
      .map((item) => item.trim())
      .find(Boolean) ?? '';
  const collapsed = line.replace(/\s+/g, ' ');
  const sliced = sliceText(collapsed, limit);
  return sliced.truncated ? `${sliced.text}…` : sliced.text;
}

/** 按长度截断，但不切开 UTF-16 代理对（避免把 emoji 等切成半个字符）。 */
function sliceText(text: string, limit: number): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  let end = Math.max(0, limit);
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1;
  return { text: text.slice(0, end), truncated: true };
}
