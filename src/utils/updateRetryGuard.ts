// ============================================================================
// 自动更新是否真的装上了 —— 上一次尝试的记录
//
// 为什么需要：Windows 上的安装器可能被安全软件拦掉，或者在静默模式（/S）下自行中止，
// 而 downloadAndInstall 依然返回成功。用户看到的是「更新 → 重启 → 还是旧版本 → 又提示更新」
// 的死循环，界面上却从头到尾在说成功，只能靠人工问出来。
//
// 做法：点更新前先记下目标版本，下次启动用实际版本比对。
//   - 实际版本 >= 目标版本：装上了，清掉记录，安静通过
//   - 实际版本仍更低：返回目标版本，界面据此提示「上次没生效」并给出手动下载入口
//
// 记录不清掉的原因：自动更新对这台机器就是坏的，每次启动都该提醒，直到装上为止。
// ============================================================================

const PENDING_UPDATE_KEY = 'lightc_pending_update_target';

/**
 * 拆成数字段。只接受纯数字点分（2.19.3），其他形态一律返回 null ——
 * 版本号读不到时（启动早期、或取版本失败兜底成文案）不能拿来比较。
 */
function numericParts(version: string): number[] | null {
  const trimmed = version.trim();
  if (!/^\d+(\.\d+)*$/.test(trimmed)) return null;
  return trimmed.split('.').map((part) => Number.parseInt(part, 10));
}

/** 比较两个版本号：a > b 返回 1，相等 0，a < b 返回 -1。任一方不合法时按相等处理。 */
export function compareVersion(a: string, b: string): number {
  const left = numericParts(a);
  const right = numericParts(b);
  if (!left || !right) return 0;

  // 段数补齐到相同长度再逐位比：2.19 与 2.19.0 相等
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = left[index] ?? 0;
    const rightPart = right[index] ?? 0;
    if (leftPart !== rightPart) return leftPart > rightPart ? 1 : -1;
  }
  return 0;
}

/**
 * localStorage 在隐私模式或被组策略禁用时会直接抛异常。
 * 这里只是辅助提示，读写失败一律降级成「没有记录」，绝不能影响启动。
 */
function readPendingTarget(): string | null {
  try {
    return localStorage.getItem(PENDING_UPDATE_KEY);
  } catch {
    return null;
  }
}

/** 记下本次要装的版本。必须在 downloadAndInstall 之前调用：安装器会杀掉本进程。 */
export function recordPendingUpdate(targetVersion: string): void {
  try {
    localStorage.setItem(PENDING_UPDATE_KEY, targetVersion);
  } catch {
    // 记不下就算了，只是下次启动少一次提示
  }
}

/** 清掉记录（安装已经确认生效，或这次安装根本没开始）。 */
export function clearPendingUpdate(): void {
  try {
    localStorage.removeItem(PENDING_UPDATE_KEY);
  } catch {
    // 同上，清不掉也不影响功能
  }
}

/**
 * 拿「上次没装上的目标版本」。
 *
 * 返回 null 有两种情况：没有待验证的记录，或者记录的目标版本已经达到（这时候顺手清掉）。
 * 版本号还读不出来时保持原样不动，留给下次启动再判断，避免误判后把记录清空。
 */
export function takeFailedUpdateTarget(currentVersion: string): string | null {
  const target = readPendingTarget();
  if (!target) return null;

  if (!numericParts(currentVersion) || !numericParts(target)) return null;

  if (compareVersion(currentVersion, target) >= 0) {
    clearPendingUpdate();
    return null;
  }

  return target;
}
