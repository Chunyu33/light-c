//! 工具清单。
//!
//! **新增一个工具只需要在这里加一段**：扫描、界面、删除都不用改。
//! 每个工具给多个候选根目录，因为同一个工具在不同安装方式下位置不同
//! （如 dsh 桌面端在 AppData、CLI 缓存在用户目录点目录）。

use std::path::{Path, PathBuf};

/// 一个工具的数据根目录候选。
///
/// 用多个候选而不是单个，是因为同一个工具在不同安装方式下位置不同：
/// 比如 dsh 的桌面端缓存在 AppData 里，CLI 缓存却在用户目录的点目录下。
pub(super) struct ToolSpec {
    pub(super) id: &'static str,
    pub(super) name: &'static str,
    pub(super) roots: Vec<PathBuf>,
    /// 只对**这个工具**生效的额外可清理目录名。
    ///
    /// 全局白名单只收"名字本身就说明是缓存"的目录；`.tmp` 这类名字在别的工具里
    /// 可能是重要暂存区，所以按工具授权，而不是塞进全局名单。
    pub(super) extra_cleanable_names: &'static [&'static str],
    /// 只对**这个工具**生效的额外可清理目录名**前缀**。
    ///
    /// 有些目录名带随机后缀，精确名单写不下也不该写死，比如 Codex 升级后留下的
    /// `codex-primary-runtime.previous-<uuid>` 旧运行时。前缀只在授权它的工具下匹配，
    /// 避免误伤其它工具里恰好同名的目录；正在使用的前缀本体（不带 previous）不会命中。
    pub(super) extra_cleanable_prefixes: &'static [&'static str],
}

/// AutoClaw 的候选数据根目录。
///
/// 默认数据目录随渠道/版本叫 `Roaming\AutoClaw-official`、`Roaming\AutoClaw`、
/// `Local\Zwork` 等；用户改过数据位置时，AutoClaw 会把路径写进
/// `%APPDATA%\AutoClaw-official\data-location.json`（形如
/// `{"version":1,"path":"D:\\...\\autoclaw"}`），只扫默认目录会漏掉整块缓存。
///
/// 自定义路径来自本机配置文件，必须校验后才当作扫描根：
/// ① 绝对路径且不含 `.` / `..`；② 目录里有 Chromium 的 `Local State` 或
/// `Preferences` 标记，避免配置指向无关目录后把别人的 `logs` / `Cache` 当缓存删掉。
fn autoclaw_roots(appdata: &Path, local_appdata: &Path, user_profile: &Path) -> Vec<PathBuf> {
    let mut roots = vec![
        local_appdata.join("Zwork"),
        appdata.join("Zwork"),
        local_appdata.join("AutoClaw"),
        appdata.join("AutoClaw"),
        // 安装/更新器日志目录与官方渠道默认数据目录（本机实测两者都在 C 盘用户目录下）
        local_appdata.join("AutoClaw 2"),
        local_appdata.join("AutoClaw-official"),
        appdata.join("AutoClaw-official"),
        user_profile.join(".autoclaw"),
    ];

    for folder in ["AutoClaw-official", "AutoClaw"] {
        let config = appdata.join(folder).join("data-location.json");
        let Ok(content) = std::fs::read_to_string(&config) else {
            continue;
        };
        let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&content) else {
            continue;
        };
        let Some(raw_path) = parsed.get("path").and_then(|value| value.as_str()) else {
            continue;
        };
        let path = PathBuf::from(raw_path.trim());
        let has_relative_component = path.components().any(|component| {
            matches!(
                component,
                std::path::Component::CurDir | std::path::Component::ParentDir
            )
        });
        if !path.is_absolute() || has_relative_component || !path.is_dir() {
            continue;
        }
        if !path.join("Local State").is_file() && !path.join("Preferences").is_file() {
            continue;
        }
        if !roots
            .iter()
            .any(|root| root.to_string_lossy().eq_ignore_ascii_case(&path.to_string_lossy()))
        {
            roots.push(path);
        }
    }

    roots
}

/// 工具清单。
///
/// Trae 这类用户量小的先不做；Codex 和 dsh 按用户反馈优先排进来。
/// 新增一个工具只需要在这里加一段，扫描与界面都不用改。
pub(super) fn build_specs(
    appdata: &Path,
    local_appdata: &Path,
    user_profile: &Path,
) -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            id: "claude-code",
            name: "Claude Code",
            // `~/.claude` 是会话与配置的家；XDG 风格的缓存根另算一份，
            // 两处都可能只存在其一，不存在的会被自动跳过。
            roots: vec![
                user_profile.join(".claude"),
                user_profile.join(".cache").join("claude"),
            ],
            // CLI 自己的可清项按名字授权：shell-snapshots 是每次启动重新生成的
            // shell 快照，statsig 是遥测配置缓存，两者删掉都会自动重建；
            // projects / sessions / backups 是会话与文件备份（用户数据），绝不进名单。
            extra_cleanable_names: &["shell-snapshots", "statsig"],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            id: "codex",
            name: "Codex",
            // `~/.cache/codex-runtimes` 存放下载解包的运行时：正在使用的
            // `codex-primary-runtime` 不能碰（删了 CLI 直接起不来），升级后遗留的
            // `codex-primary-runtime.previous-<uuid>` 是死数据，用前缀规则识别。
            roots: vec![
                user_profile.join(".codex"),
                user_profile.join(".cache").join("codex-runtimes"),
            ],
            // `.tmp` 是 Codex 更新插件与市场时用的原子替换暂存区，实测 84MB；
            // `tmp` 是运行期临时目录。两者删掉都会按需重建，只对 Codex 生效。
            extra_cleanable_names: &[".tmp", "tmp"],
            extra_cleanable_prefixes: &["codex-primary-runtime.previous-"],
        },
        ToolSpec {
            id: "dsh",
            name: "DeepSeek（dsh）",
            roots: vec![
                user_profile.join(".dsh"),
                // 壁纸引擎的缓存单独放在同级目录，体积往往是最大的
                user_profile.join(".dsh-wallpaper-engine"),
                appdata.join("@deepseek-ai").join("dsh-desktop"),
            ],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        // VS Code 套壳家族共用同一套缓存目录名（见 core 里的白名单），
        // 所以一个白名单能吃下全部，加一个工具只是加几行路径。
        ToolSpec {
            id: "cursor",
            name: "Cursor",
            // 只扫 Roaming。用户目录下的 ~/.cursor 放的是 cli-config.json、插件和
            // worktrees（git 工作树里有用户的未提交代码），既没有缓存也不该由我们来删。
            roots: vec![appdata.join("Cursor")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            id: "trae",
            name: "Trae",
            // 官方文档里国际版、国内版、SOLO 模式是三个独立应用名，都试一遍，
            // 不存在的会被自动跳过。~/.trae-cn 存的是项目快照和扩展，不扫。
            roots: vec![
                appdata.join("Trae"),
                appdata.join("Trae CN"),
                appdata.join("TRAE SOLO CN"),
            ],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            id: "workbuddy",
            name: "WorkBuddy",
            roots: vec![
                local_appdata.join("WorkBuddy"),
                appdata.join("WorkBuddy"),
                // CLI 的缓存写在用户目录点目录下，和桌面端 AppData 是两套
                user_profile.join(".workbuddy"),
            ],
            // `traces` 是 CLI 记录的执行追踪（诊断日志性质，本机实测 390MB），
            // 删掉不影响功能；workspace / projects / binaries 是用户工作区与
            // 运行时本体，不在名单里，永远不要往上加。
            extra_cleanable_names: &["traces"],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            id: "devin",
            name: "Devin",
            // CLI 侧的数据在 ~/.devin（里面是 extensions 等非缓存内容，
            // 白名单命中不了，加进来也只是多一次空扫描，为的是以后它出现
            // log/cache 类目录时能自动接上）。
            roots: vec![appdata.join("devin"), user_profile.join(".devin")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            id: "windsurf",
            name: "Windsurf",
            // ~/.windsurf 只有 extensions 和 plans（草稿），缓存都在 Roaming 这份里
            roots: vec![appdata.join("Windsurf")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            id: "codeium",
            name: "Codeium / Windsurf",
            roots: vec![user_profile.join(".codeium")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            id: "continue",
            name: "Continue",
            roots: vec![user_profile.join(".continue")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            id: "codebuddy",
            name: "CodeBuddy",
            roots: vec![user_profile.join(".codebuddy")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            id: "gemini",
            name: "Gemini CLI",
            // ~/.gemini/tmp 存的是会话检查点（用户数据），只有白名单内的
            // 目录（如 crash-reports）会命中，tmp 不会进名单。
            roots: vec![user_profile.join(".gemini")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            id: "antigravity",
            name: "Antigravity",
            roots: vec![appdata.join("Antigravity")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            id: "kimi",
            name: "Kimi",
            roots: vec![appdata.join("kimi-desktop")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            id: "doubao",
            name: "豆包（Doubao）",
            // 桌面端是 Chromium 外壳，缓存全在 `User Data\Default` 下
            // （`Cache` 55MB / `Code Cache` / `GPUCache` / 顶层的 `GrShaderCache`），
            // 结构和 Cursor / Trae 同构，所以**不用扩白名单**，加个根目录就够。
            //
            // ⚠️ 这个目录下 1.37GB 里约 1.1GB 是 AI 沙箱的运行时，不是缓存：
            // - `sandbox_runtime\bases`（617MB）解压后的 node/python/pwsh 运行时
            // - `sandbox_runtime\downloads`（234MB）上面那些运行时的安装包
            // - `Default\sandbox_envs_dir`（274MB）每个会话的环境
            // 前两个可清（`downloads` 见下面的 extra_cleanable_names），
            // `bases` 是正在用的运行时，删了功能直接不可用，永远不要碰。
            //
            // 另外 `gecko_cache`（19MB）名字像缓存，里面却是 `gecko2.db` 数据库；
            // `DoubaoLinkRouter` 是独立的路由组件（只有 bin 和 telemetry），都没有可清项。
            //
            // 新版豆包把数据目录从 `Local\Doubao` 迁到了 `Local\DoubaoWork`（Issue #136）：
            // 旧目录只剩空的 `Application`，Chromium 的 `User Data\Default`、着色器缓存、
            // `sandbox_runtime\downloads` 和 `sdk_storage\log` 都在 `DoubaoWork` 下。
            // 两个根都保留，兼容未升级的旧版本；不存在的根会自动跳过。
            roots: vec![
                local_appdata.join("Doubao"),
                local_appdata.join("DoubaoWork"),
            ],
            // `downloads` 存的是 `sandbox_runtime\bases` 的安装包（本机 234MB），
            // 已经解压过的运行时不受影响，删掉只是下次初始化沙箱时重新下载。
            // 不进全局白名单：这个名字在别的工具里很可能是用户的下载目录。
            extra_cleanable_names: &["downloads"],
            extra_cleanable_prefixes: &[],
        },
        // 国内 CLI 类：目录名按公开约定，本机没装所以没实测，
        // 路径不对的唯一后果是这个工具不出现，不会误删。
        ToolSpec {
            id: "qwen",
            name: "Qwen Code",
            roots: vec![user_profile.join(".qwen")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            // xAI 的官方终端编码助手叫 Grok Build（不是社区那个 grok-cli），
            // 全家桶都在 ~/.grok：bin 是二进制、auth.json 是凭据、sessions 是会话，
            // 只有 cache 类目录会命中白名单
            id: "grok",
            name: "Grok Build",
            roots: vec![user_profile.join(".grok")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        // OpenCode / Kilo Code 这类 Node CLI 按 XDG 约定把日志放在 ~/.local/share/<名字>/log，
        // 缓存在 ~/.cache/<名字>；Kilo 还有独立的 Electron 桌面端（Roaming 下，
        // 缓存目录名与 VS Code 系同构）。配置与数据库（auth.json / *.db）不是缓存，
        // 不在白名单内，不会命中。
        ToolSpec {
            id: "opencode",
            name: "OpenCode",
            roots: vec![
                user_profile.join(".cache").join("opencode"),
                user_profile.join(".local").join("share").join("opencode"),
            ],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            id: "kilo",
            name: "Kilo Code",
            roots: vec![
                user_profile.join(".cache").join("kilo"),
                user_profile.join(".local").join("share").join("kilo"),
                appdata.join("Kilo Desktop"),
            ],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        // 下面这些按公开约定给候选路径：本机没装时目录不存在，自动不显示；
        // 路径猜错的唯一后果也是不显示，不会误删。真正删的仍然只有白名单目录。
        ToolSpec {
            // ZCode 的 CLI 日志在 ~/.zcode/cli/log（本机实测 jsonl 日志）
            id: "zcode",
            name: "ZCode",
            roots: vec![user_profile.join(".zcode")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            // AutoClaw（智谱）：数据目录名在不同渠道/版本里叫 Zwork、AutoClaw、AutoClaw-official，
            // 并且允许用户把数据目录改到别的盘（见 autoclaw_roots 的读取逻辑）。
            id: "autoclaw",
            name: "AutoClaw",
            roots: autoclaw_roots(appdata, local_appdata, user_profile),
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            // 阿里的 agentic IDE，VS Code 系结构，缓存目录名走全局白名单
            id: "qoder",
            name: "Qoder",
            roots: vec![
                appdata.join("Qoder"),
                local_appdata.join("Qoder"),
                user_profile.join(".qoder"),
            ],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            // Qoder 的国内版（原通义灵码全家桶，Issue #114）。目录是阿里云官方 FAQ 披露的：
            // `~/.qodercn` 是服务目录（bin/版本号），`AppData/Local/.qodercn` 放 config.json。
            // `.lingma` 是旧插件版的同构位置，两者可能同时残留，一并给候选。
            // bin 运行时与凭据不会命中白名单，能清的只有 cache/log 类子目录。
            id: "qoder-cn",
            name: "Qoder CN",
            roots: vec![
                user_profile.join(".qodercn"),
                local_appdata.join(".qodercn"),
                user_profile.join(".lingma"),
                local_appdata.join(".lingma"),
            ],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            // 讯飞的桌面 AI 助手（Issue #114 里写的 "Lommy" 是笔误，产品名 Loomy）。
            // Electron 系桌面应用：Roaming/Local 按惯例给候选，`.loomy` 覆盖
            // agent 数据放 home 点目录的可能。没装时目录不存在自动不显示；
            // 目录不对的后果同样只是不显示，不会误删。
            id: "loomy",
            name: "Loomy",
            roots: vec![
                appdata.join("Loomy"),
                local_appdata.join("Loomy"),
                user_profile.join(".loomy"),
            ],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            // GitHub Copilot CLI 的家目录；会话与凭据是文件或非白名单目录，不会命中
            id: "copilot",
            name: "Copilot CLI",
            roots: vec![user_profile.join(".copilot")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            id: "kiro",
            name: "Kiro",
            roots: vec![appdata.join("Kiro"), user_profile.join(".kiro")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            // Amazon Q CLI 的数据收在 ~/.aws/amazonq 子目录里，**只给这一个窄根**，
            // 绝不把 ~/.aws 本身当根 —— 里面是凭据，碰不得
            id: "amazon-q",
            name: "Amazon Q CLI",
            roots: vec![user_profile.join(".aws").join("amazonq")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            id: "iflow",
            name: "iFlow CLI",
            // Gemini CLI 系结构：tmp 存的是会话检查点（用户数据），
            // 只有用全局白名单命中的目录（如 crash-reports）才会出现
            roots: vec![user_profile.join(".iflow")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            id: "droid",
            name: "Droid（Factory）",
            roots: vec![user_profile.join(".factory")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            // Goose / Crush 用 home 下的 .config（Windows 上同样是字面路径）；
            // 配置与会话数据库是文件，不在白名单内
            id: "goose",
            name: "Goose",
            roots: vec![user_profile.join(".config").join("goose")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
        ToolSpec {
            id: "crush",
            name: "Crush",
            roots: vec![user_profile.join(".config").join("crush")],
            extra_cleanable_names: &[],
            extra_cleanable_prefixes: &[],
        },
    ]
}
