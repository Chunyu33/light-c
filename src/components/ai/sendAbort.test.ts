// ============================================================================
// 停止控制（SendAbort）的纯逻辑单测
//
// 停止要同时满足两件事：本地等待者立刻退出、后端收到对应 streamId 的取消。
// 这里用 mock 替换 Tauri invoke，只验证状态机与调用时机。
// ============================================================================

import { beforeEach, describe, expect, it, vi } from 'vitest';

const cancelAiStreamMock = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../api/ai', () => ({ cancelAiStream: cancelAiStreamMock }));

import { isStreamAbortedError, SendAbort, StreamAbortedError } from './sendAbort';

describe('SendAbort', () => {
  beforeEach(() => {
    cancelAiStreamMock.mockClear();
  });

  it('停止时立刻以 StreamAbortedError 结束了等待中的竞速 Promise', async () => {
    const abort = new SendAbort();
    const waiting = abort.abortPromise();
    abort.abort();
    const error = await waiting.catch((caught) => caught);
    expect(isStreamAbortedError(error)).toBe(true);
    expect(error).toBeInstanceOf(StreamAbortedError);
    expect(abort.aborted).toBe(true);
  });

  it('已经停止过再构造竞速 Promise 会立即 reject', async () => {
    const abort = new SendAbort();
    abort.abort();
    await expect(abort.abortPromise()).rejects.toBeInstanceOf(StreamAbortedError);
  });

  it('只向后端取消当前登记的那一个 streamId，重复点击不会重复发送', () => {
    const abort = new SendAbort();
    abort.setActiveStream('s-1');
    abort.abort();
    abort.abort();
    expect(cancelAiStreamMock).toHaveBeenCalledTimes(1);
    expect(cancelAiStreamMock).toHaveBeenCalledWith('s-1');
  });

  it('没有进行中的请求时停止不会发后端取消命令', () => {
    const abort = new SendAbort();
    abort.abort();
    expect(cancelAiStreamMock).not.toHaveBeenCalled();
  });
});
