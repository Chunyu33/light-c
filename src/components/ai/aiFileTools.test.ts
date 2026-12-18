// ============================================================================
// 本机文件工具格式化与错误映射单测
// ============================================================================

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import type { AiDirectoryListing, AiReadFileResult } from '../../types/ai';
import {
  formatDirectoryListing,
  formatFileToolError,
  formatReadFileResult,
  normalizeFileToolError,
  untrustedContentNotice,
} from './aiFileTools';

/** 假翻译：按 key 取模板并替换 {{占位符}}，只用于验证格式化结果 */
const templates: Record<string, string> = {
  'tool.fileUntrustedNotice': 'UNTRUSTED-NOTICE',
  'tool.dirHeader': 'DIR {{path}} {{count}}',
  'tool.dirEntryDir': '[dir] {{name}}',
  'tool.dirEntryFile': '[file] {{name}} {{size}}',
  'tool.dirEntrySymlink': '[link] {{name}}',
  'tool.dirEntryOther': '[other] {{name}}',
  'tool.dirEmpty': '[empty]',
  'tool.dirTruncated': '[truncated {{limit}}]',
  'tool.fileHeader': 'FILE {{path}} L{{start}}-{{end}}/{{total}}',
  'tool.fileNoMoreLines': 'NOMORE {{path}} {{start}}/{{total}}',
  'tool.fileMoreLines': '[more {{remaining}} next={{next}}]',
  'tool.fileAllLines': '[eof]',
  'tool.fileKindImage': 'IMAGE {{path}} {{size}}',
  'tool.fileKindDocument': 'DOC {{path}} {{size}}',
  'tool.fileKindBinary': 'BIN {{path}} {{size}}',
  'tool.fileError.disabled': 'ERR disabled',
  'tool.fileError.notAllowed': 'ERR notAllowed',
  'tool.fileError.notFound': 'ERR notFound',
  'tool.fileError.sensitive': 'ERR sensitive',
  'tool.fileError.ioError': 'ERR ioError',
};

const t = ((key: string, options?: Record<string, unknown>) => {
  let text = templates[key] ?? key;
  for (const [name, value] of Object.entries(options ?? {})) {
    text = text.split(`{{${name}}}`).join(String(value));
  }
  return text;
}) as unknown as TFunction<'ai'>;

const textResult = (overrides: Partial<AiReadFileResult> = {}): AiReadFileResult => ({
  path: 'D:\\logs\\app.log',
  kind: 'text',
  size: 2048,
  modified: 1_700_000_000_000,
  content: 'line one\nline two',
  lines: [
    { number: 1, text: 'line one', lineTruncated: false },
    { number: 2, text: 'line two', lineTruncated: false },
  ],
  startLine: 1,
  endLine: 2,
  totalLines: 5,
  truncated: true,
  ...overrides,
});

describe('formatDirectoryListing', () => {
  it('输出头部、不可信数据声明、目录项与截断提示', () => {
    const listing: AiDirectoryListing = {
      path: 'D:\\logs',
      entries: [
        { name: 'sub', kind: 'dir', size: null, modified: null },
        { name: 'app.log', kind: 'file', size: 1024, modified: null },
        { name: 'shortcut', kind: 'symlink', size: null, modified: null },
        { name: 'pipe', kind: 'other', size: null, modified: null },
      ],
      truncated: true,
      limit: 100,
    };
    const text = formatDirectoryListing(listing, t);
    expect(text).toContain('DIR D:\\logs 4');
    expect(text).toContain(untrustedContentNotice(t));
    expect(text).toContain('[dir] sub');
    expect(text).toContain('[file] app.log 1.00 KB');
    expect(text).toContain('[link] shortcut');
    expect(text).toContain('[other] pipe');
    expect(text).toContain('[truncated 100]');
  });

  it('空目录仍带声明与空提示', () => {
    const text = formatDirectoryListing(
      { path: 'D:\\empty', entries: [], truncated: false, limit: 100 },
      t,
    );
    expect(text).toContain('[empty]');
    expect(text).toContain('UNTRUSTED-NOTICE');
    expect(text).not.toContain('truncated');
  });
});

describe('formatReadFileResult', () => {
  it('文本结果带行号、截断标记与续读提示', () => {
    const text = formatReadFileResult(textResult(), t);
    expect(text).toContain('FILE D:\\logs\\app.log L1-2/5');
    expect(text).toContain('UNTRUSTED-NOTICE');
    expect(text).toContain('1| line one');
    expect(text).toContain('2| line two');
    expect(text).toContain('[more 3 next=3]');
    // 包含文件内容的输出必须带注入防护声明
    expect(text.indexOf('UNTRUSTED-NOTICE')).toBeLessThan(text.indexOf('1| line one'));
  });

  it('末页标 EOF；超过范围的请求提示已无内容而不是错误', () => {
    const end = formatReadFileResult(
      textResult({ truncated: false, endLine: 5, totalLines: 5, lines: [{ number: 5, text: 'x', lineTruncated: false }] }),
      t,
    );
    expect(end).toContain('[eof]');
    expect(end).not.toContain('[more');

    const past = formatReadFileResult(
      textResult({ lines: [], startLine: 99, endLine: 0, totalLines: 5, truncated: false }),
      t,
    );
    expect(past).toContain('NOMORE D:\\logs\\app.log 99/5');
  });

  it('图片/文档/二进制只给元信息与明确的能力边界', () => {
    for (const [kind, marker] of [
      ['image', 'IMAGE D:\\logs\\app.log 2.00 KB'],
      ['document', 'DOC D:\\logs\\app.log 2.00 KB'],
      ['binary', 'BIN D:\\logs\\app.log 2.00 KB'],
    ] as const) {
      const text = formatReadFileResult(textResult({ kind, content: null, lines: [] }), t);
      expect(text).toContain(marker);
    }
  });
});

describe('文件工具错误映射', () => {
  it('支持后端错误对象、JSON 字符串与普通字符串', () => {
    expect(normalizeFileToolError({ code: 'sensitive', detail: 'x' })).toEqual({
      code: 'sensitive',
      detail: 'x',
    });
    expect(normalizeFileToolError('{"code":"notFound","detail":"missing"}')).toEqual({
      code: 'notFound',
      detail: 'missing',
    });
    expect(normalizeFileToolError(new Error('boom'))).toEqual({ code: 'ioError', detail: 'boom' });
  });

  it('按 code 映射文案并附上 detail；未知 code 回退 ioError', () => {
    expect(formatFileToolError({ code: 'sensitive', detail: 'server.pem' }, t)).toBe(
      'ERR sensitive（server.pem）',
    );
    expect(formatFileToolError({ code: 'disabled', detail: 'ERR disabled' }, t)).toBe('ERR disabled');
    expect(formatFileToolError({ code: 'weird', detail: 'x' }, t)).toBe('ERR ioError（x）');
  });
});
