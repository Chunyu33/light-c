//! 历史只保存数量和字节数，不记录用户路径。保留最近 50 次，进程中断时保留未完成标记。
use super::{cleanup, settings, Scan};
use serde_json::{json, Value};
use std::{
    fs::{self, OpenOptions},
    io::ErrorKind,
    os::windows::fs::OpenOptionsExt,
    path::Path,
};

fn reports(path: &Path) -> Result<Vec<Value>, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("自动清理历史损坏: {e}")),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.to_string()),
    }
}

pub(super) fn read(latest: bool) -> Result<Value, String> {
    let entries = reports(&settings::config_dir()?.join("automation-history.json"))?;
    if latest {
        Ok(json!({"report":entries.first()}))
    } else {
        Ok(json!({"reports":entries}))
    }
}

fn save(path: &Path, entries: &[Value]) -> Result<(), String> {
    let pending = path.with_extension("json.new");
    let bytes = serde_json::to_vec(entries).map_err(|err| err.to_string())?;
    fs::write(&pending, bytes)
        .and_then(|_| fs::rename(pending, path))
        .map_err(|err| err.to_string())
}

pub(super) fn execute(plan: &str, scan: &Scan) -> Result<Value, String> {
    let dir = settings::config_dir()?;
    // 独占锁跨进程生效，避免定时任务与多个 MCP 客户端重复清理、覆盖报告。
    let _lock = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .share_mode(0)
        .open(dir.join("automation.lock"))
        .map_err(|err| format!("无法锁定自动清理任务: {err}"))?;
    let path = dir.join("automation-history.json");
    let mut entries = reports(&path)?;
    entries.truncate(49);
    entries.insert(
        0,
        json!({"plan_id":plan,"started_at":chrono::Utc::now().to_rfc3339(),"status":"incomplete"}),
    );
    save(&path, &entries)?;
    let (mut deleted, mut skipped, mut failed, mut bytes) = (0usize, 0usize, 0usize, 0u64);
    let mut first_error = None;
    for item in &scan.files {
        match cleanup::remove(&scan.root, item) {
            Ok(true) => {
                deleted += 1;
                bytes += item.size;
            }
            Ok(false) => skipped += 1,
            Err(err) if err.kind() == ErrorKind::NotFound => skipped += 1,
            Err(err) => {
                failed += 1;
                first_error.get_or_insert_with(|| err.to_string());
            }
        }
    }
    let report = &mut entries[0];
    report["status"] = json!(if failed + skipped == 0 {
        "completed"
    } else {
        "partial"
    });
    report["deleted"] = json!(deleted);
    report["logical_bytes_deleted"] = json!(bytes);
    report["skipped"] = json!(skipped);
    report["failed"] = json!(failed);
    report["first_error"] = json!(first_error);
    // 删除完成后写盘失败也必须返回真实的执行统计，不允许客户端将它当作未执行来重试。
    if let Err(err) = save(&path, &entries) {
        entries[0]["history_error"] = json!(err);
    }
    Ok(entries.remove(0))
}
