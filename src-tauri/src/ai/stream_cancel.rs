// ============================================================================
// 流式请求的取消
//
// 前端点「停止生成」时，不能只让界面不再显示 —— 后端仍在读网络流，继续花 token。
// 这里提供两件事：
//   1. `CancelToken`：一次流式请求的取消信号（原子标记 + 可等待的通知）；
//   2. `StreamRegistry`：按 stream_id 登记正在进行的请求，供命令层查找并取消；
//      注册守卫 Drop 时自动注销，成功/失败/取消都不会在表里留下死条目。
//
// 独立成模块是为了好测：不碰网络，只验证"取消能唤醒等待者"和"守卫只删自己"。
// ============================================================================

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::Notify;

/// 用户主动停止时 `chat_stream` 返回的错误文案。
///
/// 前端已经在本地中止等待，不会把它显示成错误框；保留明确文案便于日志与排查。
pub const STREAM_CANCELLED_MESSAGE: &str = "生成已由用户停止。";

/// 一次流式请求的取消信号。可克隆（内部共享同一份状态），克隆体与原体等价。
#[derive(Clone, Default)]
pub struct CancelToken {
    cancelled: Arc<AtomicBool>,
    notify: Arc<Notify>,
}

impl CancelToken {
    /// 发出取消：置标记并唤醒正在等待的读取循环。重复调用是安全的。
    pub fn cancel(&self) {
        // 先置标记再通知：等待者被唤醒后检查标记一定为真。
        // 顺序反过来会出现「检查时没取消、通知已错过」的窗口。
        self.cancelled.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    /// 等待取消信号。已经取消过则立即返回。
    ///
    /// ⚠️ 必须先 `enable()` 登记等待者、再检查标记：
    /// `notify_waiters()` 不会为尚未登记的等待者留许可，若先检查后 await，
    /// 中间发生的取消会被永久错过（读取循环卡到空闲超时才退出）。
    pub async fn cancelled(&self) {
        let notified = self.notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if self.is_cancelled() {
            return;
        }
        notified.await;
    }
}

/// 正在进行的流式请求表：stream_id → 取消信号。
///
/// 用 `Clone` 共享内部 map，方便注册守卫在 Drop 时仍能访问同一张表。
#[derive(Clone, Default)]
pub struct StreamRegistry {
    active: Arc<Mutex<HashMap<String, CancelToken>>>,
}

impl StreamRegistry {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, CancelToken>> {
        // 锁只保护一次 HashMap 读写，不执行任何用户代码；即便持锁线程 panic，
        // 表结构也不会半写，继续用内部数据比把整个应用弄挂更合理。
        self.active.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 登记一次流式请求，返回的守卫在 Drop 时自动注销。
    ///
    /// 同 id 重复登记（理论上不会发生，前端每次生成的 id 唯一）会覆盖旧条目；
    /// 旧守卫 Drop 时会比对自己当初那份信号，不会误删新登记。
    pub fn register(&self, stream_id: impl Into<String>) -> StreamRegistration {
        let token = CancelToken::default();
        let stream_id = stream_id.into();
        self.lock().insert(stream_id.clone(), token.clone());
        StreamRegistration {
            registry: self.clone(),
            stream_id,
            token,
        }
    }

    /// 取消指定请求。返回是否找到了对应登记（流已结束则返回 false，幂等）。
    pub fn cancel(&self, stream_id: &str) -> bool {
        let token = self.lock().get(stream_id).cloned();
        match token {
            Some(token) => {
                token.cancel();
                true
            }
            None => false,
        }
    }

    fn remove(&self, stream_id: &str, token: &CancelToken) {
        let mut active = self.lock();
        // 只有表里仍是自己注册的那份信号才删：防止旧守卫把同 id 的新请求删掉
        if active
            .get(stream_id)
            .is_some_and(|current| current.same_signal(token))
        {
            active.remove(stream_id);
        }
    }
}

impl CancelToken {
    /// 两个句柄是否指向同一份取消信号（`Clone` 共享 Arc，按指针判断）。
    fn same_signal(&self, other: &CancelToken) -> bool {
        Arc::ptr_eq(&self.cancelled, &other.cancelled)
    }
}

/// 一次登记的守卫。持有它的异步任务结束后自动从表里注销。
pub struct StreamRegistration {
    registry: StreamRegistry,
    stream_id: String,
    token: CancelToken,
}

impl StreamRegistration {
    pub fn token(&self) -> CancelToken {
        self.token.clone()
    }
}

impl Drop for StreamRegistration {
    fn drop(&mut self) {
        self.registry.remove(&self.stream_id, &self.token);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[tokio::test]
    async fn cancel_before_waiting_returns_immediately() {
        let token = CancelToken::default();
        token.cancel();
        // 已经取消过，等待不该挂起；加超时是为了失败时能明确报错而不是卡死测试
        tokio::time::timeout(Duration::from_secs(1), token.cancelled())
            .await
            .expect("已取消的信号应立即返回");
    }

    #[tokio::test]
    async fn cancel_wakes_a_waiting_reader() {
        let token = CancelToken::default();
        let waiter = {
            let token = token.clone();
            tokio::spawn(async move {
                token.cancelled().await;
            })
        };
        // 让等待任务先跑到 notify 的挂起点，再发取消
        tokio::task::yield_now().await;
        token.cancel();
        tokio::time::timeout(Duration::from_secs(1), waiter)
            .await
            .expect("取消应唤醒正在等待的读取循环")
            .expect("等待任务不应 panic");
    }

    #[test]
    fn registration_is_removed_when_dropped() {
        let registry = StreamRegistry::default();
        let registration = registry.register("s-1");
        let token = registration.token();
        assert!(registry.cancel("s-1"), "登记期间应能取消");
        assert!(token.is_cancelled());
        drop(registration);
        assert!(!registry.cancel("s-1"), "守卫 Drop 后不应再找到该请求");
    }

    #[test]
    fn stale_guard_does_not_remove_a_new_registration() {
        let registry = StreamRegistry::default();
        let first = registry.register("s-same");
        let second = registry.register("s-same");
        drop(first);
        assert!(
            registry.cancel("s-same"),
            "旧守卫 Drop 不能把同 id 的新请求从表里删掉"
        );
        assert!(second.token().is_cancelled());
    }

    #[test]
    fn cancelling_an_unknown_stream_is_a_no_op() {
        let registry = StreamRegistry::default();
        assert!(!registry.cancel("missing"));
    }
}
