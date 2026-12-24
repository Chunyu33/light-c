// ============================================================================
// Markdown 渲染单测：表格、行内、嵌套列表、流式边界与链接安全
// ============================================================================

import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { renderMarkdown } from './render';

const toHtml = (source: string) => renderToStaticMarkup(<>{renderMarkdown(source)}</>);

describe('renderMarkdown', () => {
  it('渲染 GFM 表格：表头、对齐、转义竖线与单元格内行内代码', () => {
    const html = toHtml([
      '| 名称 | 大小 |',
      '| :--- | ---: |',
      '| `a|b` | 10 MB |',
      '| x \\| y | 2 MB |',
    ].join('\n'));

    expect(html).toContain('<table');
    expect(html).toContain('<thead>');
    expect(html).toContain('<tbody>');
    expect(html).toContain('text-left');
    expect(html).toContain('text-right');
    expect(html).toContain('<code');
    expect(html).toContain('a|b');
    expect(html).toContain('x | y');
    expect(html).toContain('10 MB');
  });

  it('渲染嵌套列表与列表项续行', () => {
    const html = toHtml('- 第一项\n  延续内容\n  - 子项 A\n  - 子项 B\n- 第二项');
    expect(html).toContain('<ul');
    expect(html).toContain('第一项');
    expect(html).toContain('延续内容');
    expect(html).toContain('子项 A');
    expect(html).toContain('第二项');
    // 外层 2 项 + 内层 2 项
    expect(html.match(/<li/g)?.length).toBe(4);
  });

  it('渲染行内语法并拒绝危险链接协议', () => {
    const html = toHtml('**粗体** *斜体* ~~删除~~ `code` [链接](https://example.com/a) [坏](javascript:alert(1))');
    expect(html).toContain('<strong');
    expect(html).toContain('<em');
    expect(html).toContain('<del');
    expect(html).toContain('<code');
    expect(html).toContain('href="https://example.com/a"');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('坏');
  });

  it('段落内单换行转成 <br>，标题/引用/分割线正常分块', () => {
    const html = toHtml('第一行\n第二行\n\n## 标题\n> 引用内容\n\n---');
    expect(html).toContain('<br');
    expect(html).toContain('第一行');
    expect(html).toContain('第二行');
    expect(html).toContain('font-semibold');
    expect(html).toContain('<blockquote');
    expect(html).toContain('<hr');
  });

  it('未闭合代码围栏不吞内容也不崩溃', () => {
    const html = toHtml('说明\n```ts\nconst a = 1;\nconst b = 2;');
    expect(html).toContain('<pre');
    expect(html).toContain('const a = 1;');
    expect(html).toContain('const b = 2;');
    expect(html).toContain('ts');
  });

  it('普通文本里的下划线变量名不被当成斜体', () => {
    const html = toHtml('变量 some_var_name 保持不变');
    expect(html).not.toContain('<em');
    expect(html).toContain('some_var_name');
  });
});
