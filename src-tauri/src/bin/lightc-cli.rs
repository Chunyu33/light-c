// 独立入口避免启动 WebView、单实例插件和桌面程序的启动维护任务。
#[tokio::main]
async fn main() {
    if let Err(error) = cleanup_c_lib::automation::run().await {
        eprintln!("{}", serde_json::json!({"error": error}));
        std::process::exit(1);
    }
}
