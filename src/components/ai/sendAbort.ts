// ============================================================================
// 一次发送的停止控制
//
// 流式请求要能真正停下来：
//   1. 前端等待者立刻退出（不再等网络、不再把后续增量写进界面/历史）；
//   2. 后端收到取消，断开连接，不再继续消耗 token。
// 两件事分属"本地 Promise 竞速"和"后端命令调用"，收在同一个对象里，
// 调用方只需要在开始时创建、在停止按钮里调一下 `abort()`。
// ============================================================================

import { cancelAiStream } from '../../api/ai';

/** 用户主动停止时抛出：调用方据此静默收尾，不当成错误提示，也不写进历史。 */
export class StreamAbortedError extends Error {
  constructor() {
    super('stream aborted by user');
    this.name = 'StreamAbortedError';
  }
}

/** 错误是否来自用户主动停止。 */
export function isStreamAbortedError(error: unknown): boolean {
  return error instanceof StreamAbortedError;
}

/**
 * 一次发送（含多轮工具循环）的停止控制器。
 *
 * 每轮请求的 `streamId` 不同，由 `requestStreamReply` 在发出前登记、结束后解除；
 * `abort()` 会取消当时登记的那个请求，并让所有等待中的竞速 Promise 立刻 reject。
 */
export class SendAbort {
  private readonly controller = new AbortController();
  private activeStreamId: string | null = null;

  get aborted(): boolean {
    return this.controller.signal.aborted;
  }

  /** 登记当前这一轮流式请求的 streamId（`null` 表示当前没有进行中的请求）。 */
  setActiveStream(streamId: string | null): void {
    this.activeStreamId = streamId;
  }

  /**
   * 构造一个在用户停止时 reject 的 Promise，交给调用方与请求/看门狗赛跑。
   * 正常结束（没停止）时它保持 pending，随控制器一起被回收。
   */
  abortPromise(): Promise<never> {
    const signal = this.controller.signal;
    return new Promise<never>((_, reject) => {
      if (signal.aborted) {
        reject(new StreamAbortedError());
        return;
      }
      signal.addEventListener('abort', () => reject(new StreamAbortedError()), { once: true });
    });
  }

  /** 用户点了「停止生成」：先结束前端等待，再请后端中断当前流。 */
  abort(): void {
    if (this.aborted) return;
    const streamId = this.activeStreamId;
    this.activeStreamId = null;
    // 先 abort：同步 reject 等待者，界面立刻收尾；后端取消异步发出即可
    this.controller.abort();
    if (streamId) {
      // 取消失败只意味着后端可能多读一会儿流，不影响前端已经结束的停止流程
      void cancelAiStream(streamId).catch((error) => console.error('取消 AI 流式请求失败:', error));
    }
  }
}
