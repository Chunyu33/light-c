//! CLI 和 MCP 共用会话。文件清单只保存在进程内，客户端不能传入待删路径。
mod analysis;
mod cleanup;
mod history;
mod mcp;
pub(crate) mod settings;

use cleanup::Candidate;
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};

#[derive(Default)]
struct Session {
    scan: Option<Scan>,
    plan: Option<String>,
}

struct Scan {
    id: String,
    started: Instant,
    root: PathBuf,
    files: Vec<Candidate>,
}

fn identifier(prefix: &str) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    format!(
        "{}-{}-{}-{}",
        prefix,
        std::process::id(),
        chrono::Utc::now().timestamp_micros(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    )
}

impl Scan {
    fn summary(&self) -> Value {
        json!({"scan_id":self.id,"profile":"safe","file_count":self.files.len(),
            "logical_bytes":self.files.iter().map(|file|file.size).sum::<u64>(),
            "scope":"LocalAppData/Temp/*.tmp (non-recursive, modified > 7 days ago)"})
    }
    fn page(&self, args: &Value) -> Value {
        let offset = args["offset"].as_u64().unwrap_or(0) as usize;
        let limit = args["limit"].as_u64().unwrap_or(50).min(100) as usize;
        let files = self
            .files
            .iter()
            .skip(offset)
            .take(limit)
            .map(|item| {
                json!({
                    "name":item.path.file_name().and_then(|name|name.to_str()), "size":item.size
                })
            })
            .collect::<Vec<_>>();
        json!({"scan_id":self.id,"total":self.files.len(),"offset":offset,"files":files})
    }
}

impl Session {
    fn current(&self) -> Result<&Scan, String> {
        self.scan
            .as_ref()
            .filter(|scan| scan.started.elapsed() < Duration::from_secs(600))
            .ok_or_else(|| "请先重新扫描，扫描结果仅在当前会话有效 10 分钟".into())
    }

    fn scan(&mut self, include_summary: bool) -> Result<Value, String> {
        *self = Self::default();
        let policy = settings::load()?;
        let root = cleanup::root()?;
        let (files, skipped) = cleanup::candidates(&root, &policy)?;
        let scan = Scan {
            id: identifier("scan"),
            started: Instant::now(),
            root,
            files,
        };
        let mut result = scan.summary();
        result["enabled"] = json!(policy.enabled && policy.allows(&scan.root));
        result["skipped"] = json!(skipped);
        // 桌面扫描器提供分类概览。可删除清单单独筛选，不把分类总量当成可自动释放的空间。
        if include_summary {
            let junk = crate::scanner::ScanEngine::new().scan();
            result["categories"]=json!(junk.categories.iter().map(|category|json!({
                "id":category.category,"name":category.display_name,"file_count":category.file_count,
                "total_size":category.total_size,"risk_level":category.risk_level
            })).collect::<Vec<_>>());
        }
        self.scan = Some(scan);
        Ok(result)
    }

    fn preview(&self) -> Result<Value, String> {
        let scan = self.current()?;
        let policy = settings::load()?;
        let mut summary = scan.summary();
        summary["plan_id"] = json!(self.plan.as_ref().ok_or("请先创建清理计划")?);
        summary["enabled"] = json!(policy.enabled && policy.allows(&scan.root));
        summary["permanent"] = json!(true);
        summary["first_page"] = scan.page(&json!({}));
        Ok(summary)
    }

    fn execute(&mut self) -> Result<Value, String> {
        let scan = self.current()?;
        let policy = settings::load()?;
        if !policy.enabled {
            return Err("自动清理尚未授权，请在 LightC 设置中开启".into());
        }
        if cleanup::root()? != scan.root || !policy.allows(&scan.root) {
            return Err("目录已变更或已被保护，请重新扫描".into());
        }
        let plan = self.plan.take().ok_or("清理计划不存在或已经执行")?;
        let scan = self.scan.take().ok_or("扫描已失效")?;
        history::execute(&plan, &scan)
    }

    async fn call(&mut self, tool: &str, args: &Value) -> Result<Value, String> {
        match tool {
            "scan_junk" => self.scan(true),
            "create_cleanup_plan" | "get_scan_result" => {
                let scan = self.current()?;
                if args["scan_id"] != scan.id {
                    return Err("扫描 ID 已失效".into());
                }
                if tool == "get_scan_result" {
                    return Ok(scan.page(args));
                }
                self.plan = Some(identifier("plan"));
                self.preview()
            }
            "preview_cleanup" | "execute_cleanup" => {
                if self.plan.is_none() || self.plan.as_deref() != args["plan_id"].as_str() {
                    return Err("清理计划 ID 无效".into());
                }
                if tool == "preview_cleanup" {
                    self.preview()
                } else {
                    self.execute()
                }
            }
            "get_cleanup_history" => history::read(false),
            "get_cleanup_report" => history::read(true),
            _ => analysis::analyze(tool, args).await,
        }
    }
}

const HELP:&str="lightc-cli mcp | disk | scan junk|social|ai | scan large --path DIR [--min-mb N] | analyze --drive C: | analyze --path DIR | clean --profile safe [--dry-run] | history | report (JSON output, --json optional)";

async fn cli(args: &[&str]) -> Result<Value, String> {
    let mut session = Session::default();
    match args{
        ["disk"]=>session.call("get_disk_info",&json!({})).await,
        ["scan","junk"]=>session.scan(true),
        ["scan","social"]=>session.call("scan_social_cache",&json!({})).await,
        ["scan","ai"]=>session.call("scan_ai_cache",&json!({})).await,
        ["scan","large","--path",path]=>session.call("scan_large_files",&json!({"path":path})).await,
        ["scan","large","--path",path,"--min-mb",minimum]=>session.call("scan_large_files",&json!({"path":path,"min_mb":minimum.parse::<u64>().map_err(|_|"min-mb 必须是正整数")?})).await,
        ["analyze","--path",path]=>session.call("analyze_directory",&json!({"path":path})).await,
        ["analyze","--drive",drive] if drive.len()==2 && drive.ends_with(':')=>session.call("analyze_directory",&json!({"path":format!("{drive}\\")})).await,
        ["clean","--profile","safe"]|["clean","--profile","safe","--dry-run"]=>{
            // CLI 每次生成新快照，预览命令绝不调用执行入口。
            let scan=session.scan(false)?;
            let preview=session.call("create_cleanup_plan",&scan).await?;
            if args.len()==4{Ok(preview)}else{session.call("execute_cleanup",&preview).await}
        },
        ["history"]=>history::read(false),
        ["report"]=>history::read(true),
        _=>Err(HELP.into())
    }
}

pub async fn run() -> Result<(), String> {
    let input = std::env::args().skip(1).collect::<Vec<_>>();
    let args = input.iter().map(String::as_str).collect::<Vec<_>>();
    match args.as_slice() {
        ["mcp"] => mcp::serve().await,
        [] | ["--help"] | ["-h"] => {
            println!("{HELP}");
            Ok(())
        }
        args => {
            let report = cli(args.strip_suffix(&["--json"]).unwrap_or(args)).await?;
            println!("{report}");
            if report["failed"].as_u64().unwrap_or(0) > 0 || report.get("history_error").is_some() {
                return Err("清理或记录保存出现错误，请查看输出的报告".into());
            }
            Ok(())
        }
    }
}
