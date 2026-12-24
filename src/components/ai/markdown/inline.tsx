// ============================================================================
// Markdown 行内语法渲染
//
// 全部产出 React 节点（不走 innerHTML）：模型输出里即使带脚本字符串，
// 也只会作为普通文本渲染。支持：
//   - 行内代码 `code`、粗体 **x** / __x__、斜体 *x* / _x_、删除线 ~~x~~
//   - 链接 [text](url)、图片语法降级为链接文字、自动链接 <https://...>
//   - 反斜杠转义常见符号
//
// 链接只放行 http/https/mailto，点击统一交给系统浏览器（openUrl），
// 不让 WebView 自己跳走或执行 javascript: 等协议。
// ============================================================================

import type { ReactNode } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';

/** 允许点击打开的链接协议白名单 */
const SAFE_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** 校验并规范化链接地址；不安全的协议返回 null（调用方按普通文本渲染）。 */
export function sanitizeLinkUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/^<|>$/g, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return SAFE_LINK_PROTOCOLS.has(parsed.protocol) ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function isAsciiWordChar(char: string | undefined): boolean {
  return Boolean(char && /[A-Za-z0-9]/.test(char));
}

/** 从 from 开始找到对称分隔符的结束位置 */
function findClosingDelimiter(text: string, from: number, delimiter: string): number {
  let cursor = from;
  while (cursor < text.length) {
    const found = text.indexOf(delimiter, cursor);
    if (found === -1) return -1;
    // 前面是反斜杠代表被转义，不算结束符
    if (found > 0 && text[found - 1] === '\\') {
      cursor = found + delimiter.length;
      continue;
    }
    return found;
  }
  return -1;
}

/** 找到与 `[` 配对的 `]`，允许标签里带转义括号 */
function findMatchingBracket(text: string, openIndex: number): number {
  let depth = 0;
  for (let cursor = openIndex; cursor < text.length; cursor += 1) {
    const char = text[cursor];
    if (char === '\\') {
      cursor += 1;
      continue;
    }
    if (char === '[') depth += 1;
    else if (char === ']') {
      depth -= 1;
      if (depth === 0) return cursor;
    }
  }
  return -1;
}

/** 找到与 `(` 配对的 `)`，括号内允许嵌套一层（如 wiki 链接） */
function findMatchingParen(text: string, openIndex: number): number {
  let depth = 0;
  for (let cursor = openIndex; cursor < text.length; cursor += 1) {
    const char = text[cursor];
    if (char === '\\') {
      cursor += 1;
      continue;
    }
    if (char === '(') depth += 1;
    else if (char === ')') {
      depth -= 1;
      if (depth === 0) return cursor;
    }
  }
  return -1;
}

function renderLink(url: string, children: ReactNode, key: string): ReactNode {
  return (
    <a
      key={key}
      href={url}
      title={url}
      rel="noreferrer noopener"
      onClick={(event) => {
        // 面板运行在 WebView 里：阻止默认导航，统一交给系统默认浏览器打开
        event.preventDefault();
        event.stopPropagation();
        void openUrl(url).catch(() => undefined);
      }}
      className="break-all text-[var(--brand-green)] underline underline-offset-2 hover:opacity-80"
    >
      {children}
    </a>
  );
}

/**
 * 渲染一段行内文本。
 * `keyPrefix` 只用于生成稳定 key，调用方按块传入即可。
 */
export function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let plain = '';
  let index = 0;
  let tokenIndex = 0;

  const flushPlain = () => {
    if (plain) {
      nodes.push(plain);
      plain = '';
    }
  };
  const pushNode = (node: ReactNode) => {
    flushPlain();
    const key = `${keyPrefix}-i${tokenIndex}`;
    tokenIndex += 1;
    // 给节点补 key：避免 React 对动态数组报 key 警告
    nodes.push(
      node && typeof node === 'object' && 'key' in (node as object) && (node as { key?: unknown }).key
        ? node
        : <span key={key} className="contents">{node}</span>,
    );
  };

  while (index < text.length) {
    const char = text[index];

    // 反斜杠转义：\* \| \[ 等按字面输出
    if (char === '\\' && index + 1 < text.length) {
      plain += text[index + 1];
      index += 2;
      continue;
    }

    // 行内代码：`code` / ``code with ` ``（反引号数量必须配对）
    if (char === '`') {
      let fenceEnd = index;
      while (text[fenceEnd] === '`') fenceEnd += 1;
      const fence = text.slice(index, fenceEnd);
      const close = text.indexOf(fence, fenceEnd);
      if (close !== -1) {
        let content = text.slice(fenceEnd, close);
        // CommonMark：首尾各有一个空格时去掉一个，保留用户原本要显示的反引号
        if (content.startsWith(' ') && content.endsWith(' ') && content.trim()) {
          content = content.slice(1, -1);
        }
        const key = `${keyPrefix}-code${tokenIndex}`;
        tokenIndex += 1;
        nodes.push(
          <code
            key={key}
            className="rounded bg-[var(--bg-hover)] px-1 py-0.5 font-mono text-[0.92em]"
          >
            {content}
          </code>,
        );
        plain = '';
        index = close + fence.length;
        continue;
      }
      plain += fence;
      index = fenceEnd;
      continue;
    }

    // 链接 / 图片：[label](url) / ![alt](url)
    if (char === '[' || (char === '!' && text[index + 1] === '[')) {
      const isImage = char === '!';
      const bracketStart = isImage ? index + 1 : index;
      const bracketEnd = findMatchingBracket(text, bracketStart);
      if (bracketEnd !== -1 && text[bracketEnd + 1] === '(') {
        const parenEnd = findMatchingParen(text, bracketEnd + 1);
        if (parenEnd !== -1) {
          const label = text.slice(bracketStart + 1, bracketEnd);
          // 忽略 Markdown 标题部分： [text](url "title")
          const rawTarget = text.slice(bracketEnd + 2, parenEnd).trim().split(/\s+/)[0] ?? '';
          const url = sanitizeLinkUrl(rawTarget);
          if (url) {
            const key = `${keyPrefix}-link${tokenIndex}`;
            tokenIndex += 1;
            pushNode(
              renderLink(
                url,
                // 图片语法没有内嵌渲染能力，降级成可点开的文字链接
                isImage ? (label || `图片：${rawTarget}`) : renderInline(label, `${key}-label`),
                key,
              ),
            );
            index = parenEnd + 1;
            continue;
          }
          // 不安全/无法解析的链接：只显示标签文本，避免把 javascript: 等带进 DOM
          if (label) {
            pushNode(renderInline(label, `${keyPrefix}-unsafe${tokenIndex}`));
            tokenIndex += 1;
            index = parenEnd + 1;
            continue;
          }
        }
      }
    }

    // 自动链接：<https://example.com>
    if (char === '<') {
      const autoMatch = /^<((?:https?:\/\/|mailto:)[^>\s]+)>/i.exec(text.slice(index));
      if (autoMatch) {
        const url = sanitizeLinkUrl(autoMatch[1]);
        if (url) {
          pushNode(renderLink(url, autoMatch[1], `${keyPrefix}-auto${tokenIndex}`));
          tokenIndex += 1;
          index += autoMatch[0].length;
          continue;
        }
      }
    }

    // 删除线 ~~text~~
    if (char === '~' && text[index + 1] === '~') {
      const close = findClosingDelimiter(text, index + 2, '~~');
      if (close > index + 2) {
        const inner = text.slice(index + 2, close);
        pushNode(
          <del key={`${keyPrefix}-del${tokenIndex}`} className="opacity-75">
            {renderInline(inner, `${keyPrefix}-del${tokenIndex}-inner`)}
          </del>,
        );
        tokenIndex += 1;
        index = close + 2;
        continue;
      }
    }

    // 粗体 **text** / __text__
    if ((char === '*' || char === '_') && text[index + 1] === char) {
      const delimiter = char + char;
      const close = findClosingDelimiter(text, index + 2, delimiter);
      if (close > index + 2) {
        const inner = text.slice(index + 2, close);
        pushNode(
          <strong key={`${keyPrefix}-strong${tokenIndex}`} className="font-semibold">
            {renderInline(inner, `${keyPrefix}-strong${tokenIndex}-inner`)}
          </strong>,
        );
        tokenIndex += 1;
        index = close + 2;
        continue;
      }
    }

    // 斜体 *text* / _text_（下划线不做词内强调，避免破坏 snake_case 变量名）
    if (char === '*' || char === '_') {
      const prev = text[index - 1];
      const next = text[index + 1];
      const intrawordBlocked = char === '_' && (isAsciiWordChar(prev) || isAsciiWordChar(next));
      if (!intrawordBlocked) {
        const close = findClosingDelimiter(text, index + 1, char);
        if (close > index + 1) {
          const inner = text.slice(index + 1, close);
          pushNode(
            <em key={`${keyPrefix}-em${tokenIndex}`}>
              {renderInline(inner, `${keyPrefix}-em${tokenIndex}-inner`)}
            </em>,
          );
          tokenIndex += 1;
          index = close + 1;
          continue;
        }
      }
    }

    plain += char;
    index += 1;
  }

  flushPlain();
  return nodes;
}
