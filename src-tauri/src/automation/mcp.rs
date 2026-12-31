//! 单进程对应一个客户端，串行调用避免扫描与清理交错覆盖会话。
use super::Session;
use serde_json::{json, Value};
use std::io;
use std::sync::LazyLock;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

const MAX_LINE: usize = 64 * 1024;
const VERSION: &str = "2025-11-25";

// 工具发现与调用校验使用同一份参数描述，避免新增参数时两处不一致。
static TOOLS: LazyLock<Vec<Value>> = LazyLock::new(|| {
    let text = json!({"type":"string","minLength":1});
    let scan = json!({"scan_id":text});
    let plan = json!({"plan_id":text});
    let path = json!({"type":"string","minLength":1,"description":"本机固定磁盘上的绝对目录"});
    let mut tools = Vec::new();
    let mut add = |name: &str, description: &str, properties: Value, required: &[&str]| {
        let destructive = name == "execute_cleanup";
        tools.push(json!({
            "name":name, "description":description,
            "inputSchema":{"type":"object","properties":properties,
                "required":required,"additionalProperties":false},
            "annotations":{"readOnlyHint":!destructive,"destructiveHint":destructive,"openWorldHint":false}
        }));
    };
    add(
        "get_disk_info",
        "查看本地磁盘容量和剩余空间。",
        json!({}),
        &[],
    );
    add(
        "scan_junk",
        "扫描系统垃圾。新扫描会替换本会话上一次扫描和清理计划。",
        json!({}),
        &[],
    );
    add(
        "scan_ai_cache",
        "查看 AI 工具缓存分类统计。",
        json!({}),
        &[],
    );
    add(
        "scan_social_cache",
        "查看社交应用缓存分类统计。",
        json!({}),
        &[],
    );
    add("get_cleanup_history", "查看自动清理历史。", json!({}), &[]);
    add(
        "get_cleanup_report",
        "查看最近一次自动清理报告。",
        json!({}),
        &[],
    );
    add(
        "analyze_directory",
        "按占用空间列出目录下最大的子项。",
        json!({"path":path}),
        &["path"],
    );
    add(
        "scan_large_files",
        "查找目录中的大文件，默认至少 100 MiB。",
        json!({
            "path":path,"min_mb":{"type":"integer","minimum":1,"maximum":17592186044415_u64}
        }),
        &["path"],
    );
    add(
        "get_scan_result",
        "分页查看本会话最新垃圾扫描结果。",
        json!({
            "scan_id":text,"offset":{"type":"integer","minimum":0},
            "limit":{"type":"integer","minimum":1,"maximum":100}
        }),
        &["scan_id"],
    );
    add(
        "create_cleanup_plan",
        "根据最新扫描生成清理计划，替换旧计划，不删除文件。",
        scan,
        &["scan_id"],
    );
    add(
        "preview_cleanup",
        "预览本会话清理计划。",
        plan.clone(),
        &["plan_id"],
    );
    add("execute_cleanup", "永久删除计划内的文件。仅限已授权的当前用户 LocalAppData\\Temp 顶层超过 7 天未修改的 .tmp 普通文件。执行前请预览并确认用户意图。", plan, &["plan_id"]);
    tools
});

fn validate(schema: &Value, arguments: &Value) -> Result<(), String> {
    let fields = arguments.as_object().ok_or("arguments 必须是对象")?;
    for required in schema["required"].as_array().ok_or("工具参数定义异常")? {
        let key = required.as_str().ok_or("工具参数名异常")?;
        if !fields.contains_key(key) {
            return Err(format!("缺少参数 {key}"));
        }
    }
    for (key, argument) in fields {
        let rule = &schema["properties"][key];
        let valid = match rule["type"].as_str() {
            Some("string") => argument
                .as_str()
                .is_some_and(|s| !s.trim().is_empty() && !s.contains('\0')),
            Some("integer") => argument.as_u64().is_some_and(|n| {
                n >= rule["minimum"].as_u64().unwrap_or(0)
                    && n <= rule["maximum"].as_u64().unwrap_or(u64::MAX)
            }),
            _ => return Err("包含未声明的工具参数".into()),
        };
        if !valid {
            return Err(format!("参数 {key} 的类型或范围不正确"));
        }
    }
    Ok(())
}

fn error(id: &Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

#[derive(Default)]
enum Stage {
    #[default]
    New,
    Waiting,
    Ready,
}

#[derive(Default)]
struct Server {
    stage: Stage,
    session: Session,
}

impl Server {
    async fn dispatch(&mut self, request: Value) -> Option<Value> {
        let id = &request["id"];
        let method = request["method"].as_str().unwrap_or_default();
        if request["jsonrpc"] != "2.0"
            || method.is_empty()
            || request.get("result").is_some()
            || request.get("error").is_some()
        {
            return Some(error(&Value::Null, -32600, "无效的 JSON-RPC 请求"));
        }
        let empty = json!({});
        let params = request.get("params").unwrap_or(&empty);
        // 无 id 的调用只能是通知，不允许通过通知触发任何实际工具。
        if request.get("id").is_none() {
            if method == "notifications/initialized"
                && params.is_object()
                && matches!(self.stage, Stage::Waiting)
            {
                self.stage = Stage::Ready;
            }
            return None;
        }
        if !id.is_string() && !id.is_i64() && !id.is_u64() {
            return Some(error(&Value::Null, -32600, "请求 id 无效"));
        }
        if !params.is_object() {
            return Some(error(id, -32602, "params 必须是对象"));
        }
        let result = match method {
            "ping" => json!({}),
            "initialize" => return Some(self.initialize(id, params)),
            _ if !matches!(self.stage, Stage::Ready) => {
                return Some(error(id, -32002, "请先完成 MCP 初始化"))
            }
            "tools/list" => json!({"tools":&*TOOLS}),
            "tools/call" => match self.call(params).await {
                Ok(result) => result,
                Err(reason) => return Some(error(id, -32602, reason)),
            },
            _ => return Some(error(id, -32601, "未知方法")),
        };
        Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
    }

    fn initialize(&mut self, id: &Value, params: &Value) -> Value {
        if !matches!(self.stage, Stage::New) {
            return error(id, -32600, "会话已经初始化");
        }
        let Some(requested) = params["protocolVersion"].as_str() else {
            return error(id, -32602, "缺少 protocolVersion");
        };
        // 旧客户端仍可通过文本结果读取结构化数据；未知版本由客户端决定是否降级。
        let version = match requested {
            "2024-11-05" | "2025-03-26" | "2025-06-18" => requested,
            _ => VERSION,
        };
        self.stage = Stage::Waiting;
        json!({"jsonrpc":"2.0","id":id,"result":{
            "protocolVersion":version, "capabilities":{"tools":{"listChanged":false}},
            "serverInfo":{"name":"lightc","version":env!("CARGO_PKG_VERSION")}
        }})
    }

    async fn call(&mut self, params: &Value) -> Result<Value, &'static str> {
        let name = params["name"].as_str().ok_or("缺少工具名称")?;
        let tool = TOOLS
            .iter()
            .find(|tool| tool["name"] == name)
            .ok_or("未知工具")?;
        let empty = json!({});
        let args = params.get("arguments").unwrap_or(&empty);
        if !args.is_object() {
            return Err("arguments 必须是对象");
        }
        // 输入校验或业务失败以工具错误返回，客户端可以据此重新扫描或修改参数。
        let outcome = match validate(&tool["inputSchema"], args) {
            Ok(()) => self.session.call(name, args).await,
            Err(reason) => Err(reason),
        };
        Ok(match outcome {
            Ok(report) => {
                let mut result =
                    json!({"content":[{"type":"text","text":report.to_string()}],"isError":false});
                if report.is_object() {
                    result["structuredContent"] = report;
                }
                result
            }
            Err(reason) => json!({"content":[{"type":"text","text":reason}],"isError":true}),
        })
    }
}

async fn receive(
    input: &mut (impl AsyncBufRead + Unpin),
) -> io::Result<Option<Result<Value, Value>>> {
    // 先限制读取长度；不能先分配整行再判断。超长时丢弃整行，防止尾部成为新请求。
    let mut line = Vec::new();
    let count = (&mut *input)
        .take(MAX_LINE as u64 + 1)
        .read_until(b'\n', &mut line)
        .await?;
    if count == 0 {
        return Ok(None);
    }
    if count > MAX_LINE {
        while line.last() != Some(&b'\n') {
            line.clear();
            if (&mut *input)
                .take(MAX_LINE as u64)
                .read_until(b'\n', &mut line)
                .await?
                == 0
            {
                break;
            }
        }
        return Ok(Some(Err(error(
            &Value::Null,
            -32600,
            "MCP 请求超过 64 KiB",
        ))));
    }
    Ok(Some(
        serde_json::from_slice(&line).map_err(|_| error(&Value::Null, -32700, "JSON 解析失败")),
    ))
}

pub(super) async fn serve() -> Result<(), String> {
    let mut input = BufReader::new(tokio::io::stdin());
    let mut output = tokio::io::stdout();
    let mut server = Server::default();
    while let Some(frame) = receive(&mut input)
        .await
        .map_err(|err| format!("MCP 读取失败: {err}"))?
    {
        let reply = match frame {
            Ok(request) => server.dispatch(request).await,
            Err(failure) => Some(failure),
        };
        if let Some(response) = reply {
            // stdout 只传单行协议消息；客户端等待回复后才会继续发送下一条请求。
            let line = format!("{response}\n");
            output
                .write_all(line.as_bytes())
                .await
                .map_err(|err| format!("MCP 写入失败: {err}"))?;
            output
                .flush()
                .await
                .map_err(|err| format!("MCP 刷新失败: {err}"))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn oversized_line_discards_its_tail_and_recovers() {
        let stream = format!("{}{{}}\ninvalid\n{{\"id\":5}}\n", " ".repeat(MAX_LINE + 1));
        let mut input = stream.as_bytes();
        assert_eq!(
            receive(&mut input).await.unwrap().unwrap().unwrap_err()["error"]["code"],
            -32600
        );
        assert_eq!(
            receive(&mut input).await.unwrap().unwrap().unwrap_err()["error"]["code"],
            -32700
        );
        assert_eq!(
            receive(&mut input).await.unwrap().unwrap().unwrap()["id"],
            5
        );
        assert!(receive(&mut input).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn handshake_controls_discovery_and_rejects_unlisted_tools() {
        let mut server = Server::default();
        let list = json!({"jsonrpc":"2.0","id":"list","method":"tools/list"});
        assert_eq!(
            server.dispatch(list.clone()).await.unwrap()["error"]["code"],
            -32002
        );
        let hello = json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}});
        assert_eq!(
            server.dispatch(hello).await.unwrap()["result"]["protocolVersion"],
            "2025-06-18"
        );
        let ready = json!({"jsonrpc":"2.0","method":"notifications/initialized"});
        assert!(server.dispatch(ready).await.is_none());
        let reply = server.dispatch(list).await.unwrap();
        assert_eq!(reply["id"], "list");
        assert_eq!(reply["result"]["tools"].as_array().unwrap().len(), 12);
        assert!(server.call(&json!({"name":"delete_files"})).await.is_err());
    }

    #[tokio::test]
    async fn rejects_extra_paths_and_invalid_paging_before_execution() {
        let mut server = Server::default();
        for (name, args) in [
            ("execute_cleanup", json!({"plan_id":"test","paths":["x"]})),
            ("execute_cleanup", json!({})),
            ("get_disk_info", json!({"force":true})),
            ("get_scan_result", json!({"scan_id":"s","limit":101})),
            ("get_scan_result", json!({"scan_id":"s","offset":-1})),
            ("scan_large_files", json!({"path":"x","min_mb":"1"})),
        ] {
            let tool = TOOLS.iter().find(|tool| tool["name"] == name).unwrap();
            assert!(validate(&tool["inputSchema"], &args).is_err());
            assert_eq!(
                server
                    .call(&json!({"name":name,"arguments":args}))
                    .await
                    .unwrap()["isError"],
                true
            );
        }
    }
}
