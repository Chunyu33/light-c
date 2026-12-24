// ============================================================================
// Markdown 块级解析
//
// 只覆盖模型回答里实际会出现的语法子集：标题、段落、围栏代码、引用、
// 有序/无序列表（含嵌套与续行）、分割线、GFM 表格。
// 解析结果是与 React 无关的纯 AST，便于单测与后续复用。
// ============================================================================

import type { MarkdownBlock, TableAlign } from './types';

const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.*)$/;
const HR_RE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE_RE = /^\s{0,3}>\s?(.*)$/;
const LIST_ITEM_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

function leadingSpaces(line: string): number {
  const match = /^\s*/.exec(line);
  return match ? match[0].length : 0;
}

function dedentLine(line: string, removableIndent: number): string {
  let removed = 0;
  while (removed < removableIndent && removed < line.length && line[removed] === ' ') {
    removed += 1;
  }
  return line.slice(removed);
}

/**
 * 拆分表格行。处理 `\|` 转义与行内代码里的 `|`（代码中的竖线不当作列分隔）。
 * 去掉首尾可选的外层竖线，返回去空白的单元格文本。
 */
export function splitTableRow(line: string): string[] {
  let content = line.trim();
  if (content.startsWith('|')) content = content.slice(1);
  if (content.endsWith('|') && !content.endsWith('\\|')) content = content.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  let insideCode = false;
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    if (char === '\\' && content[index + 1] === '|') {
      current += '|';
      index += 1;
      continue;
    }
    if (char === '`') {
      insideCode = !insideCode;
      current += char;
      continue;
    }
    if (char === '|' && !insideCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

/** 解析表格对齐行（`| --- | :---: | ---: |`）；不是合法对齐行返回 null */
function parseTableAligns(line: string): TableAlign[] | null {
  if (!line.includes('-')) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const aligns: TableAlign[] = [];
  for (const cell of cells) {
    const trimmed = cell.trim();
    if (!/^:?-{1,}:?$/.test(trimmed)) return null;
    const left = trimmed.startsWith(':');
    const right = trimmed.endsWith(':');
    aligns.push(left && right ? 'center' : right ? 'right' : left ? 'left' : null);
  }
  return aligns;
}

function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false;
  const headerLine = lines[index];
  if (!headerLine.includes('|')) return false;
  const aligns = parseTableAligns(lines[index + 1]);
  if (!aligns) return false;
  return splitTableRow(headerLine).length === aligns.length;
}

function isBlockStart(lines: string[], index: number): boolean {
  const line = lines[index];
  return (
    FENCE_RE.test(line)
    || HR_RE.test(line)
    || HEADING_RE.test(line)
    || QUOTE_RE.test(line)
    || LIST_ITEM_RE.test(line)
    || isTableStart(lines, index)
  );
}

function isClosingFence(line: string, marker: string, minimumLength: number): boolean {
  const trimmed = line.trim();
  if (trimmed.length < minimumLength) return false;
  for (const char of trimmed) {
    if (char !== marker) return false;
  }
  return true;
}

function parseFence(lines: string[], start: number): { block: MarkdownBlock; next: number } | null {
  const match = FENCE_RE.exec(lines[start]);
  if (!match) return null;
  const fence = match[1];
  const marker = fence[0];
  const language = (match[2] ?? '').trim().split(/\s+/)[0] ?? '';
  const content: string[] = [];
  let index = start + 1;
  while (index < lines.length) {
    if (isClosingFence(lines[index], marker, fence.length)) {
      index += 1;
      break;
    }
    content.push(lines[index]);
    index += 1;
  }
  return {
    block: { type: 'code', lang: language, content: content.join('\n') },
    next: index,
  };
}

function parseTable(lines: string[], start: number): { block: MarkdownBlock; next: number } {
  const header = splitTableRow(lines[start]);
  const align = parseTableAligns(lines[start + 1]) ?? header.map(() => null);
  const rows: string[][] = [];
  let index = start + 2;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim() || !line.includes('|')) break;
    if (isBlockStart(lines, index)) break;
    const cells = splitTableRow(line);
    // 列数与表头对齐：少补空、多截断，渲染层不需要再判断 undefined
    rows.push(header.map((_, column) => cells[column] ?? ''));
    index += 1;
  }
  return { block: { type: 'table', align, header, rows }, next: index };
}

function parseList(lines: string[], start: number): { block: MarkdownBlock; next: number } | null {
  const first = LIST_ITEM_RE.exec(lines[start]);
  if (!first) return null;
  const baseIndent = first[1].length;
  const ordered = /\d/.test(first[2]);
  const startNumber = ordered ? Number.parseInt(first[2], 10) || 1 : 1;
  const items: MarkdownBlock[][] = [];
  let index = start;

  while (index < lines.length) {
    const match = LIST_ITEM_RE.exec(lines[index]);
    if (!match) break;
    if (match[1].length !== baseIndent || /\d/.test(match[2]) !== ordered) break;

    const itemLines: string[] = [match[3]];
    index += 1;

    while (index < lines.length) {
      const line = lines[index];
      if (!line.trim()) {
        // 空行：后面若仍是本项缩进内容/嵌套列表则保留空行继续；否则结束当前项，
        // 跳到下一个非空行让外层判断是不是同级列表项
        let lookahead = index + 1;
        while (lookahead < lines.length && !lines[lookahead].trim()) lookahead += 1;
        if (lookahead >= lines.length) {
          index = lookahead;
          break;
        }
        if (leadingSpaces(lines[lookahead]) > baseIndent) {
          itemLines.push('');
          index += 1;
          continue;
        }
        index = lookahead;
        break;
      }

      const lineIndent = leadingSpaces(line);
      if (lineIndent <= baseIndent) break;

      // 嵌套列表或续行：统一去掉父级缩进，交给递归解析保持相对层级
      const dedentAmount = LIST_ITEM_RE.test(line)
        ? baseIndent + 2
        : Math.min(lineIndent, baseIndent + 2);
      itemLines.push(dedentLine(line, dedentAmount));
      index += 1;
    }

    items.push(parseBlocks(itemLines));
  }

  if (items.length === 0) return null;
  return { block: { type: 'list', ordered, start: startNumber, items }, next: index };
}

function parseBlocks(lines: string[]): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }

    if (FENCE_RE.test(line)) {
      const parsed = parseFence(lines, index)!;
      blocks.push(parsed.block);
      index = parsed.next;
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      index += 1;
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2].trim() });
      index += 1;
      continue;
    }

    if (isTableStart(lines, index)) {
      const parsed = parseTable(lines, index);
      blocks.push(parsed.block);
      index = parsed.next;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const innerLines: string[] = [];
      while (index < lines.length) {
        const quote = QUOTE_RE.exec(lines[index]);
        if (!quote) break;
        innerLines.push(quote[1]);
        index += 1;
      }
      blocks.push({ type: 'blockquote', blocks: parseBlocks(innerLines) });
      continue;
    }

    if (LIST_ITEM_RE.test(line)) {
      const parsed = parseList(lines, index);
      if (parsed) {
        blocks.push(parsed.block);
        index = parsed.next;
        continue;
      }
    }

    // 普通段落：连续非空行合并，遇到下一个块级语法即停
    const paragraph: string[] = [];
    while (index < lines.length && lines[index].trim() && !isBlockStart(lines, index)) {
      paragraph.push(lines[index]);
      index += 1;
    }
    if (paragraph.length === 0) {
      // 兜底：保证循环一定前进，避免异常内容导致死循环
      paragraph.push(lines[index]);
      index += 1;
    }
    blocks.push({ type: 'paragraph', text: paragraph.join('\n') });
  }

  return blocks;
}

/** 把 Markdown 源码解析成块级 AST。 */
export function parseMarkdown(source: string): MarkdownBlock[] {
  return parseBlocks(source.replace(/\r\n?/g, '\n').split('\n'));
}
