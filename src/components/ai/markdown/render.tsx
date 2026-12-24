// ============================================================================
// Markdown → React 节点渲染
//
// 与解析分离：parse.ts 产出与 React 无关的 AST，这里只负责映射成节点。
// 所有内容走 React 元素，不使用 dangerouslySetInnerHTML —— 结构上不可能执行脚本。
// ============================================================================

import type { ReactNode } from 'react';
import { parseMarkdown } from './parse';
import { renderInline } from './inline';
import type { MarkdownBlock, TableAlign } from './types';

/** 段落/列表里的软换行按聊天习惯转成 <br>（模型常一行一句，不转会把多行粘成一段） */
function renderInlineWithBreaks(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  text.split('\n').forEach((line, index) => {
    if (index > 0) nodes.push(<br key={`${keyPrefix}-br-${index}`} />);
    nodes.push(...renderInline(line, `${keyPrefix}-l${index}`));
  });
  return nodes;
}

function headingClass(level: number): string {
  if (level <= 1) return 'text-[1.15em] font-semibold';
  if (level === 2) return 'text-[1.08em] font-semibold';
  if (level <= 4) return 'font-semibold';
  return 'font-medium';
}

function alignClass(align: TableAlign | undefined): string {
  if (align === 'center') return 'text-center';
  if (align === 'right') return 'text-right';
  return 'text-left';
}

function renderTable(block: Extract<MarkdownBlock, { type: 'table' }>, key: string): ReactNode {
  return (
    <div
      key={key}
      className="my-1 overflow-x-auto rounded-lg border border-[var(--border-color)]"
    >
      <table className="w-full border-collapse text-[0.92em]">
        <thead>
          <tr>
            {block.header.map((cell, column) => (
              <th
                key={column}
                className={`whitespace-nowrap border-b border-[var(--border-color)] bg-[var(--bg-hover)] px-2 py-1 font-medium text-[var(--text-primary)] ${alignClass(block.align[column])}`}
              >
                {renderInline(cell, `${key}-th-${column}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, column) => (
                <td
                  key={column}
                  className={`whitespace-normal break-words border-t border-[var(--border-color)] px-2 py-1 align-top text-[var(--text-primary)] ${alignClass(block.align[column])}`}
                >
                  {renderInline(cell.replace(/\n/g, ' '), `${key}-td-${rowIndex}-${column}`)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function renderList(block: Extract<MarkdownBlock, { type: 'list' }>, key: string): ReactNode {
  const listClass = block.ordered
    ? 'my-1 list-decimal space-y-0.5 pl-4 [&_ol]:list-[lower-alpha]'
    : 'my-1 list-disc space-y-0.5 pl-4 [&_ul]:list-[circle]';
  const items = block.items.map((itemBlocks, index) => (
    <li key={index}>{renderBlocks(itemBlocks, `${key}-li-${index}`)}</li>
  ));
  if (block.ordered) {
    return (
      <ol key={key} start={block.start !== 1 ? block.start : undefined} className={listClass}>
        {items}
      </ol>
    );
  }
  return (
    <ul key={key} className={listClass}>
      {items}
    </ul>
  );
}

function renderBlock(block: MarkdownBlock, key: string): ReactNode {
  switch (block.type) {
    case 'heading':
      return (
        <p key={key} className={`text-[var(--text-primary)] ${headingClass(block.level)}`}>
          {renderInline(block.text, `${key}-h`)}
        </p>
      );
    case 'paragraph':
      return (
        <p key={key} className="break-words">
          {renderInlineWithBreaks(block.text, `${key}-p`)}
        </p>
      );
    case 'code':
      return (
        <div
          key={key}
          className="my-1 overflow-hidden rounded-lg border border-[var(--border-color)] bg-[var(--bg-hover)]"
        >
          {block.lang ? (
            <div className="border-b border-[var(--border-color)] px-2 py-0.5 font-mono text-[0.72em] text-[var(--text-muted)]">
              {block.lang}
            </div>
          ) : null}
          <pre className="overflow-x-auto p-2 font-mono text-[0.9em] leading-relaxed">
            <code>{block.content}</code>
          </pre>
        </div>
      );
    case 'hr':
      return <hr key={key} className="my-2 border-[var(--border-color)]" />;
    case 'blockquote':
      return (
        <blockquote
          key={key}
          className="my-1 space-y-1 border-l-2 border-[var(--border-color)] pl-2 text-[var(--text-muted)]"
        >
          {renderBlocks(block.blocks, `${key}-q`)}
        </blockquote>
      );
    case 'list':
      return renderList(block, key);
    case 'table':
      return renderTable(block, key);
    default:
      return null;
  }
}

function renderBlocks(blocks: MarkdownBlock[], keyPrefix: string): ReactNode[] {
  return blocks.map((block, index) => renderBlock(block, `${keyPrefix}-${index}`));
}

/** 把模型返回的 Markdown 渲染成 React 节点。 */
export function renderMarkdown(source: string): ReactNode {
  if (!source) return null;
  return <>{renderBlocks(parseMarkdown(source), 'md')}</>;
}
