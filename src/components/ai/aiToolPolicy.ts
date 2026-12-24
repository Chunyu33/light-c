// ============================================================================
// AI 工具策略：本轮声明哪些工具、执行时放行哪些工具
//
// 以前这两份清单散落在 AiAssistant.tsx 里（buildAllowedTools / executableTools /
// READ_ONLY_TOOLS），新增文件工具后容易出现"声明了却不放行"或"关掉开关仍能执行"。
// 这里收成唯一入口，纯函数、无 React 依赖，单测直接锁行为。
//
// 规则：
//   - 只读的模块工具（read_items / read_item_detail）任何时候都放行；
//   - 本机文件工具（list_directory / read_file）只有**用户开启开关且不是 skipLookup** 时
//     才声明并放行 —— 开关关闭时模型即使从正文里写出调用也会在执行层被挡掉；
//   - 会改数据的工具（select_items / propose_delete）必须同时满足"模块登记了"与
//     "用户最近在要求动手"，而且只放行本轮声明过的。
// ============================================================================

import type { AiChatMessage } from '../../types/ai';
import type { ModuleActions } from './moduleActionRegistry';
import { looksLikeActionRequest } from './aiContext';

export const TOOL_READ_ITEMS = 'read_items';
export const TOOL_READ_ITEM_DETAIL = 'read_item_detail';
export const TOOL_LIST_DIRECTORY = 'list_directory';
export const TOOL_READ_FILE = 'read_file';
export const TOOL_SELECT_ITEMS = 'select_items';
export const TOOL_PROPOSE_DELETE = 'propose_delete';
/** 评估类建议：只展示可勾选的清理建议，不删数据、不改勾选（后续轮次也能放行） */
export const TOOL_SUGGEST_CLEANUP = 'suggest_cleanup';

/** 修改模块数据的只读工具：不改任何东西，任何时候都放行 */
const MODULE_READ_TOOLS = [TOOL_READ_ITEMS, TOOL_READ_ITEM_DETAIL];

/** 本机文件只读工具：受用户开关控制，不属于任何模块 */
export const FILE_TOOLS = [TOOL_LIST_DIRECTORY, TOOL_READ_FILE];

export interface ToolPolicyInput {
  /** 当前模块登记的动作；模块未接入时为 null */
  actions: ModuleActions | null;
  /** **转换前**的历史（只读 user 消息用于判断用户是否在要求动手） */
  history: AiChatMessage[];
  /** 本轮用户输入的文本 */
  userText: string;
  /** 从界面某一行的「咨询」发起：不声明、不允许文件工具 */
  skipLookup?: boolean;
  /** 用户是否开启「允许 AI 读取本机文件」 */
  fileReadEnabled?: boolean;
}

export interface ToolPolicy {
  /** 发给模型的工具声明（只有第一轮会带） */
  declared: string[];
  /**
   * **任何轮次都放行的只读工具**：模块只读工具 + 已开启的本机文件工具。
   * 不含会改数据的工具 —— 那些只在第一轮随 `declared` 走。
   */
  alwaysExecutable: string[];
}

/** 某一轮真正的执行白名单 = 该轮声明的工具 ∪ 永远放行的只读工具 */
export function toolsForRound(policy: ToolPolicy, declaredThisRound: string[]): string[] {
  return [...new Set([...declaredThisRound, ...policy.alwaysExecutable])];
}

/** 本轮文件工具是否允许（既要开关打开，也要不是 skipLookup 场景） */
function fileToolsEnabled(input: ToolPolicyInput): boolean {
  return Boolean(input.fileReadEnabled) && !input.skipLookup;
}

/**
 * 计算一次请求的工具策略。
 *
 * ⚠️ 声明与放行必须来自同一份策略：只改一边会踩两类坑 ——
 * 前面"只读工具永远放行"防止后续轮次读取被自己人挡掉；
 * 这里"文件工具必须开关开启"防止开关关闭时模型靠正文兜底绕过。
 */
export function buildToolPolicy(input: ToolPolicyInput): ToolPolicy {
  const fileToolsAllowed = fileToolsEnabled(input);

  // 展开某一行明细的快捷提问：一个工具都不声明，也不允许任何工具通过文本兜底执行。
  // 只声明为空还不够：模型可能用 DSML 表达调用，执行层必须一起挡住。
  if (input.skipLookup) {
    return { declared: [], alwaysExecutable: [] };
  }

  const declared: string[] = [];
  const { actions } = input;
  if (actions?.readItems) declared.push(TOOL_READ_ITEMS);
  if (actions?.readItemDetail) declared.push(TOOL_READ_ITEM_DETAIL);
  if (fileToolsAllowed) declared.push(...FILE_TOOLS);

  // 建议工具不改数据：只要模块同时具备目标列表与删除能力，评估类提问也允许声明
  const canSuggestCleanup = Boolean(actions?.resolveTargets && actions?.deleteItems);
  if (canSuggestCleanup) declared.push(TOOL_SUGGEST_CLEANUP);

  // 会改数据的工具只在用户最近确实在要求动手时才声明；提问/了解情况不声明。
  if (looksLikeActionRequest(input.history, input.userText)) {
    if (actions?.selectItems) declared.push(TOOL_SELECT_ITEMS);
    if (actions?.deleteItems) declared.push(TOOL_PROPOSE_DELETE);
  }

  // **只读且与用户动作无关**的工具才能跨轮放行：
  // 会改数据的工具即使本轮声明了，也只能随第一轮一起（后续轮不声明工具，见 handleSend 的说明）。
  const alwaysExecutable = [
    ...MODULE_READ_TOOLS,
    ...(canSuggestCleanup ? [TOOL_SUGGEST_CLEANUP] : []),
    ...(fileToolsAllowed ? FILE_TOOLS : []),
  ];
  return { declared, alwaysExecutable };
}
