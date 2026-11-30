#![cfg(target_os = "windows")]

use crate::ai_models::model_file_rules::mft_model_min_size;
use crate::ai_models::types::{AiModelPhaseDuration, AiModelScanProgress, AssetSource, ModelItem};
use crate::scanner::big_files_engine::mft_core;
use rayon::prelude::*;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Instant;

#[derive(Debug, Clone)]
pub struct CoveredRoot {
    pub source_name: String,
    pub path: PathBuf,
}

pub fn discover_models_via_mft<F>(
    covered_roots: &[CoveredRoot],
    scan_started_at: &Instant,
    progress: &F,
) -> (Vec<AssetSource>, Vec<String>, Vec<AiModelPhaseDuration>)
where
    F: Fn(AiModelScanProgress) + Sync,
{
    let drives: Vec<char> = local_drive_letters()
        .into_iter()
        .filter(|drive_letter| mft_core::is_ntfs(*drive_letter))
        .collect();

    // 各盘的 $MFT 互不依赖，串行时总时间等于三盘之和，并行后等于最慢那一盘。
    // 每个盘自己的阶段耗时放进各自的 Vec，最后按 spawn 顺序合并，保证界面顺序稳定。
    let per_drive: Vec<(char, Result<Vec<(String, ModelItem)>, String>, Vec<AiModelPhaseDuration>)> =
        std::thread::scope(|scope| {
            let handles: Vec<_> = drives
                .iter()
                .map(|&drive_letter| {
                    scope.spawn(move || {
                        let mut phases = Vec::new();
                        let outcome = scan_drive_for_model_candidates(
                            drive_letter,
                            covered_roots,
                            scan_started_at,
                            progress,
                            &mut phases,
                        );
                        (drive_letter, outcome, phases)
                    })
                })
                .collect();

            handles
                .into_iter()
                .filter_map(|handle| handle.join().ok())
                .collect()
        });

    let mut grouped_models: HashMap<String, Vec<ModelItem>> = HashMap::new();
    let mut warnings = Vec::new();
    let mut phase_durations = Vec::new();

    for (drive_letter, outcome, phases) in per_drive {
        phase_durations.extend(phases);
        match outcome {
            Ok(models) => {
                for (source_name, model) in models {
                    grouped_models.entry(source_name).or_default().push(model);
                }
            }
            Err(error) => warnings.push(format!("{}: {}", drive_letter, error)),
        }
    }

    let mut sources = grouped_models
        .into_iter()
        .filter_map(|(source_name, mut models)| {
            if models.is_empty() {
                return None;
            }

            models.sort_by(|left, right| right.size.cmp(&left.size));
            let total_size = models.iter().map(|model| model.size).sum();
            let source_path = common_parent_path(&models).unwrap_or_default();

            Some(AssetSource {
                name: source_name,
                path: source_path,
                total_size,
                model_count: models.len(),
                models,
            })
        })
        .collect::<Vec<_>>();

    sources.sort_by(|left, right| right.total_size.cmp(&left.total_size));
    (sources, warnings, phase_durations)
}

fn scan_drive_for_model_candidates<F>(
    drive_letter: char,
    covered_roots: &[CoveredRoot],
    scan_started_at: &Instant,
    progress: &F,
    phase_durations: &mut Vec<AiModelPhaseDuration>,
) -> Result<Vec<(String, ModelItem)>, String>
where
    F: Fn(AiModelScanProgress) + Sync,
{
    let mut phase_started_at = Instant::now();
    emit_mft_progress(
        progress,
        scan_started_at,
        &phase_started_at,
        drive_letter,
        "mftEnumerate",
        &format!("正在读取 {} 盘 NTFS 主文件表", drive_letter),
    );
    // 一遍顺序读：名字（用来筛扩展名）、父子关系、大小一起拿到。
    // 原来先走 USN 枚举拿名字、再按 id 回读 $MFT —— 同一份数据过两遍，而 USN 枚举是慢的那一遍。
    let metadata_reader = mft_core::NtfsFileMetadataReader::open(drive_letter)?;
    let (entries, mft_stats) = metadata_reader.read_all_records(&|_| true)?;
    log::info!(
        "[AiModels-MFT] {} 盘读取完成：{} 条记录，分段 {}，读盘 {}ms，解析 {}ms",
        drive_letter,
        entries.len(),
        mft_stats.fragments,
        mft_stats.io_ms,
        mft_stats.parse_ms
    );
    finish_mft_phase(
        phase_durations,
        "mftEnumerate",
        &format!(
            "{} 盘 MFT 读取（分段 {} · 读盘 {:.1}s、解析 {:.1}s）",
            drive_letter,
            mft_stats.fragments,
            mft_stats.io_ms as f64 / 1000.0,
            mft_stats.parse_ms as f64 / 1000.0
        ),
        phase_started_at,
    );

    phase_started_at = Instant::now();
    emit_mft_progress(
        progress,
        scan_started_at,
        &phase_started_at,
        drive_letter,
        "mftFilter",
        &format!("正在筛选 {} 盘大模型候选", drive_letter),
    );
    let candidate_min_sizes = entries
        .iter()
        .filter(|entry| !entry.is_dir)
        .filter_map(|entry| {
            // MFT 兜底只关注少量大模型扩展名，先在文件名层面过滤，避免对全盘文件都读一遍大小
            model_extension_threshold(&entry.name).map(|min_size| (entry.mft_id, min_size))
        })
        .collect::<HashMap<_, _>>();

    // 分片命名（base-NNNNN-of-TTTTT）是强证据：分片组里只要确认了一个成员，
    // 缺失的小体积分片要按目录补齐，不能因为尾片小于扩展名阈值而被漏算（issue #112）。
    // 这里不限体积先收一份 id，路径重建用并集。
    let shard_candidate_ids: HashSet<_> = entries
        .iter()
        .filter(|entry| !entry.is_dir)
        .filter(|entry| parse_model_shard(&entry.name).is_some())
        .map(|entry| entry.mft_id)
        .collect();

    let rebuild_ids: HashSet<_> = candidate_min_sizes
        .keys()
        .copied()
        .chain(shard_candidate_ids.iter().copied())
        .collect();
    finish_mft_phase(
        phase_durations,
        "mftFilter",
        &format!("{} 盘候选筛选", drive_letter),
        phase_started_at,
    );

    if rebuild_ids.is_empty() {
        return Ok(Vec::new());
    }

    phase_started_at = Instant::now();
    emit_mft_progress(
        progress,
        scan_started_at,
        &phase_started_at,
        drive_letter,
        "mftPaths",
        &format!("正在重建 {} 盘模型路径", drive_letter),
    );
    let candidate_ids = rebuild_ids;
    let paths = mft_core::rebuild_paths_for_records(&entries, drive_letter, &candidate_ids);
    finish_mft_phase(
        phase_durations,
        "mftPaths",
        &format!("{} 盘路径重建", drive_letter),
        phase_started_at,
    );

    if paths.is_empty() {
        return Ok(Vec::new());
    }

    phase_started_at = Instant::now();
    emit_mft_progress(
        progress,
        scan_started_at,
        &phase_started_at,
        drive_letter,
        "mftMetadata",
        &format!("正在校验 {} 盘候选文件大小", drive_letter),
    );
    // 路径拿到之后记录就没用了：一路全盘的记录带着名字，占上百 MB，
    // 多盘并行时会同时压着好几份，尽早释放
    drop(entries);

    // 先在内存里把候选缩到「路径 + 阈值」，再并行 stat：
    // 候选通常只有几十上百个，但分散在整个盘上，串行 stat 实测能占到一秒以上
    //
    // 覆盖路径的规范化只做一次：原先每个候选都要对每个覆盖根 canonicalize 一遍
    // （canonicalize 在 Windows 上要打开文件句柄），候选上千时是几十万次多余的文件系统调用。
    let covered_keys = covered_root_keys(covered_roots);

    // 分片候选路径：不限体积的分片命名文件，供确认分片组后补齐缺失分片。
    let shard_candidate_paths: Vec<(PathBuf, String)> = shard_candidate_ids
        .iter()
        .filter_map(|mft_id| paths.get(mft_id))
        .map(|raw| PathBuf::from(raw.as_str()))
        .filter(|path| !should_skip_path(path))
        .filter(|path| covered_source_for_key(&normalize_path_key(path), &covered_keys).is_none())
        .filter_map(|path| {
            let name = path.file_name()?.to_str()?.to_string();
            Some((path, name))
        })
        .collect();

    let resolved: Vec<(PathBuf, u64, String)> = candidate_min_sizes
        .into_iter()
        .filter_map(|(mft_id, min_size)| {
            let path = PathBuf::from(paths.get(&mft_id)?);
            if should_skip_path(&path) || !is_plausible_mft_model_candidate(&path) {
                return None;
            }

            let path_key = normalize_path_key(&path);
            if covered_source_for_key(&path_key, &covered_keys).is_some() {
                return None;
            }

            Some((path, min_size, path_key))
        })
        .collect();

    let models: Vec<(String, ModelItem)> = resolved
        .par_iter()
        .filter_map(|(path, min_size, path_key)| {
            // MFT 负责快速定位候选，大小读取回到标准 metadata，
            // 避免少量文件因 NTFS 记录解析差异在进入路径层前被误丢。
            let metadata = path.metadata().ok()?;
            if !metadata.is_file() || metadata.len() < *min_size {
                return None;
            }

            let source_name = infer_source_name(path, path_key, &covered_keys);
            let name = path
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or("未知模型")
                .to_string();

            Some((
                source_name,
                ModelItem {
                    name,
                    size: metadata.len(),
                    path: path.clone(),
                },
            ))
        })
        .collect();

    // 分片组补齐：确认了部分分片的组，把缺失的小分片按目录补进来，
    // 避免尾片因体积小于扩展名阈值被漏计（issue #112 的 8 MiB 尾片）。
    let mut models = models;
    models.extend(complete_shard_siblings(&models, &shard_candidate_paths));
    finish_mft_phase(
        phase_durations,
        "mftMetadata",
        &format!("{} 盘候选校验", drive_letter),
        phase_started_at,
    );

    Ok(models)
}

fn emit_mft_progress<F>(
    progress: &F,
    scan_started_at: &Instant,
    phase_started_at: &Instant,
    drive_letter: char,
    stage: &str,
    message: &str,
) where
    F: Fn(AiModelScanProgress) + Sync,
{
    progress(AiModelScanProgress {
        stage: stage.to_string(),
        message: message.to_string(),
        elapsed_ms: scan_started_at.elapsed().as_millis(),
        stage_elapsed_ms: phase_started_at.elapsed().as_millis(),
        // 阶段文案里的盘符由前端做插值，这里把盘符一并带出去
        drive_label: Some(drive_letter.to_string()),
    });
}

fn finish_mft_phase(
    phase_durations: &mut Vec<AiModelPhaseDuration>,
    stage: &str,
    label: &str,
    phase_started_at: Instant,
) {
    phase_durations.push(AiModelPhaseDuration {
        stage: stage.to_string(),
        label: label.to_string(),
        duration_ms: phase_started_at.elapsed().as_millis(),
    });
}

/// 一条覆盖路径的规范化键：来源名 + 小写路径。
///
/// 提前算好一次，供本盘所有候选复用；逐个候选重新 canonicalize 是纯浪费。
struct CoveredRootKey<'a> {
    source_name: &'a str,
    key: String,
}

fn covered_root_keys(covered_roots: &[CoveredRoot]) -> Vec<CoveredRootKey<'_>> {
    covered_roots
        .iter()
        .map(|root| CoveredRootKey {
            source_name: root.source_name.as_str(),
            key: normalize_path_key(&root.path),
        })
        .collect()
}

/// 候选落在哪个已覆盖的来源下；`None` 表示配置层没扫过这条路径，MFT 该补进来。
fn covered_source_for_key<'a>(
    path_key: &str,
    covered_keys: &'a [CoveredRootKey<'_>],
) -> Option<&'a str> {
    covered_keys
        .iter()
        .find(|root| path_key_starts_with(path_key, &root.key))
        .map(|root| root.source_name)
}

fn path_key_starts_with(path_key: &str, root_key: &str) -> bool {
    // 热路径：每个候选都会跟每条覆盖路径比一次，不要为此分配字符串
    let root_key = root_key.trim_end_matches('\\');
    if path_key == root_key {
        return true;
    }
    if !path_key.starts_with(root_key) {
        return false;
    }

    // 必须停在分隔符上，否则 `d:\models2` 会被当成 `d:\models` 的子孙
    path_key[root_key.len()..].starts_with('\\')
}

fn model_extension_threshold(file_name: &str) -> Option<u64> {
    // MFT 先按文件名过滤，统一规则里已经按扩展名误判风险设置不同大小阈值。
    mft_model_min_size(file_name)
}

fn infer_source_name(
    path: &Path,
    path_key: &str,
    covered_keys: &[CoveredRootKey<'_>],
) -> String {
    if let Some(source_name) = covered_source_for_key(path_key, covered_keys) {
        return source_name.to_string();
    }

    let lower_path = path.to_string_lossy().to_ascii_lowercase();
    if lower_path.contains("\\comfyui\\") {
        return "ComfyUI".to_string();
    }

    // diffusion 目录名（checkpoints/loras/vae 等）只是"模型语义"，不是归属证据：
    // 真正装了 ComfyUI 的用户，其模型根已被配置层覆盖，归属由 covered_source 决定，
    // 走不到这里；能走到这里说明本机没检测到 ComfyUI，按目录名硬归只会制造错误归属。
    if lower_path.contains("\\diffusion_models\\")
        || lower_path.contains("\\checkpoints\\")
        || lower_path.contains("\\loras\\")
        || lower_path.contains("\\text_encoders\\")
        || lower_path.contains("\\controlnet\\")
        || lower_path.contains("\\vae\\")
    {
        return "未归类".to_string();
    }

    if lower_path.contains("\\hub\\models--") || lower_path.contains("\\huggingface\\") {
        return "HuggingFace".to_string();
    }

    if lower_path.contains("\\.lmstudio\\") {
        return "LM Studio".to_string();
    }

    if lower_path.contains("\\.ollama\\models\\") {
        return "Ollama".to_string();
    }

    if lower_path.contains("\\llama.cpp\\") || lower_path.contains("\\llama\\models\\") {
        return "llama.cpp".to_string();
    }

    "未归类".to_string()
}

fn normalize_path_key(path: &Path) -> String {
    path.canonicalize()
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .replace('/', "\\")
        .to_ascii_lowercase()
}

fn should_skip_path(path: &Path) -> bool {
    let lower_path = path.to_string_lossy().to_ascii_lowercase();
    lower_path.contains("\\windows\\")
        || lower_path.contains("\\program files\\")
        || lower_path.contains("\\program files (x86)\\")
        || lower_path.contains("\\node_modules\\")
        || lower_path.contains("\\target\\")
        || lower_path.contains("\\.git\\")
        || lower_path.contains("\\$recycle.bin\\")
        || lower_path.contains("\\system volume information\\")
        || is_game_or_benchmark_path(&lower_path)
        // Chromium 系浏览器会把本地 AI/推理缓存放进用户数据目录，这些文件不是用户主动管理的模型资产，直接跳过更符合产品语义。
        || lower_path.contains("\\user data\\optguideondevicemodel\\")
        || lower_path.contains("\\user data\\provenancedata\\")
}

fn is_game_or_benchmark_path(lower_path: &str) -> bool {
    // 游戏资源常用超大 .bin/.dlc 分块，深度发现里直接排除这些目录，避免把 Steam 游戏和 3DMark DLC 误报为模型资产。
    lower_path.contains("\\steamapps\\")
        || lower_path.contains("\\steam library\\")
        || lower_path.contains("\\steamlibrary\\")
        || lower_path.contains("\\epic games\\")
        || lower_path.contains("\\ea games\\")
        || lower_path.contains("\\ubisoft\\")
        || lower_path.contains("\\gog galaxy\\")
        || lower_path.contains("\\xboxgames\\")
        || lower_path.contains("\\3dmark\\")
        || lower_path.contains("\\3dmark ")
}

fn is_plausible_mft_model_candidate(path: &Path) -> bool {
    // .bin/.dlc 在全盘 MFT 中误判率最高，必须再结合文件名或目录语义确认；平台配置层扫描不受这个兜底规则影响。
    if !requires_ai_context_for_mft(path) {
        return true;
    }

    has_ai_model_context(path)
}

fn requires_ai_context_for_mft(path: &Path) -> bool {
    let Some(extension) = path.extension().and_then(|value| value.to_str()) else {
        return false;
    };

    // .plan 是 TensorRT 引擎格式，但普通软件同样会用 .plan 命名文档（issue #112：
    // 105 MiB 的 release-notes.plan 被计入模型），必须结合目录/命名语义确认。
    matches!(
        extension.to_ascii_lowercase().as_str(),
        "bin" | "dlc" | "plan"
    )
}

fn has_ai_model_context(path: &Path) -> bool {
    let lower_path = path
        .to_string_lossy()
        .replace('/', "\\")
        .to_ascii_lowercase();
    let file_name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();

    // 目录语义比单个扩展名可靠：用户主动放在模型/推理框架目录下的 .bin/.dlc 才进入未归类结果。
    let path_hints = [
        "\\models\\",
        "\\model\\",
        "\\checkpoints\\",
        "\\diffusion_models\\",
        "\\loras\\",
        "\\text_encoders\\",
        "\\controlnet\\",
        "\\vae\\",
        "\\unet\\",
        "\\clip\\",
        "\\llm\\",
        "\\llama\\",
        "\\ollama\\",
        "\\huggingface\\",
        "\\transformers\\",
        "\\sentence-transformers\\",
        "\\comfyui\\",
        "\\stable-diffusion\\",
        "\\stable_diffusion\\",
        "\\sd-webui\\",
        "\\kohya\\",
        "\\ai\\",
        "\\ml\\",
    ];
    if path_hints.iter().any(|hint| lower_path.contains(hint)) {
        return true;
    }

    // 文件名只接受较强模型命名特征，避免 model.bin 这类普通资源名再次放大误判。
    [
        "pytorch_model",
        "tf_model",
        "adapter_model",
        "diffusion_pytorch_model",
        "consolidated.",
        "consolidated-",
        "model-",
        "model_",
        "weights",
        "qwen",
        "deepseek",
        "chatglm",
        "baichuan",
        "mistral",
        "mixtral",
        "gemma",
        "llama",
        "stable-diffusion",
        "stable_diffusion",
        "text_encoder",
        "image_encoder",
    ]
    .iter()
    .any(|hint| file_name.contains(hint))
}

/// 解析分片命名：`<base>-NNNNN-of-TTTTT.<ext>` → (base, 序号, 总数, 小写扩展名)。
///
/// 只认高置信权重格式的分片（gguf/ggml/safetensors）；总数 < 2、序号非法或超出
/// 总数都返回 None —— 单文件模型名字里恰好带 "-of-" 时不会被当成分片。
fn parse_model_shard(file_name: &str) -> Option<(String, u64, u64, String)> {
    let (stem, extension) = file_name.rsplit_once('.')?;
    if !matches!(
        extension.to_ascii_lowercase().as_str(),
        "gguf" | "ggml" | "safetensors"
    ) {
        return None;
    }

    // 取最后一次出现的 "-of-"：base 名里再带 "-of-"（如 wonder-of-foo-00001-of-00002）也能正确解析
    let separator = stem.rfind("-of-")?;
    let index_part = &stem[..separator];
    let total_part = &stem[separator + 4..];
    let dash = index_part.rfind('-')?;
    let index_digits = &index_part[dash + 1..];
    if index_digits.is_empty() || !index_digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    if total_part.is_empty() || !total_part.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }

    let index: u64 = index_digits.parse().ok()?;
    let total: u64 = total_part.parse().ok()?;
    if total < 2 || index == 0 || index > total {
        return None;
    }

    Some((
        index_part[..dash].to_ascii_lowercase(),
        index,
        total,
        extension.to_ascii_lowercase(),
    ))
}

/// 按分片组补齐缺失的分片。
///
/// 已确认的分片（体积过阈值的）按「父目录 + base + 扩展名 + 总数」分组；
/// 同组内缺失的序号到同目录的分片候选里找，stat 通过（存在且 size>0）才补入。
/// 返回值带上组内已确认成员的来源名 —— 同目录同一组分片归属必然一致。
fn complete_shard_siblings(
    confirmed: &[(String, ModelItem)],
    shard_candidates: &[(PathBuf, String)],
) -> Vec<(String, ModelItem)> {
    use std::collections::BTreeSet;

    let confirmed_paths: HashSet<&Path> = confirmed.iter().map(|(_, model)| model.path.as_path()).collect();

    let mut groups: HashMap<(PathBuf, String, String, u64), (BTreeSet<u64>, &str)> = HashMap::new();
    for (source_name, model) in confirmed {
        let Some((base, index, total, extension)) = parse_model_shard(&model.name) else {
            continue;
        };
        let Some(parent) = model.path.parent() else {
            continue;
        };
        let group = groups
            .entry((parent.to_path_buf(), base, extension, total))
            .or_default();
        group.0.insert(index);
        // 来源名随确认成员记录：同目录同组，归属一致
        group.1 = source_name.as_str();
    }
    if groups.is_empty() {
        return Vec::new();
    }

    let mut completed = Vec::new();
    for (path, file_name) in shard_candidates {
        if confirmed_paths.contains(path.as_path()) {
            continue;
        }
        let Some((base, index, total, extension)) = parse_model_shard(file_name) else {
            continue;
        };
        let Some(parent) = path.parent() else {
            continue;
        };
        let Some((indexes, source_name)) =
            groups.get(&(parent.to_path_buf(), base.clone(), extension.clone(), total))
        else {
            continue;
        };
        if indexes.contains(&index) {
            continue;
        }
        let Ok(metadata) = path.metadata() else {
            continue;
        };
        if !metadata.is_file() || metadata.len() == 0 {
            continue;
        }
        completed.push((
            (*source_name).to_string(),
            ModelItem {
                name: file_name.clone(),
                size: metadata.len(),
                path: path.clone(),
            },
        ));
    }
    completed
}

fn common_parent_path(models: &[ModelItem]) -> Option<PathBuf> {
    models.first().and_then(|model| {
        if model.path.is_file() {
            model.path.parent().map(Path::to_path_buf)
        } else {
            Some(model.path.clone())
        }
    })
}

fn local_drive_letters() -> Vec<char> {
    ('A'..='Z')
        .filter(|drive_letter| PathBuf::from(format!("{}:\\", drive_letter)).is_dir())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn infers_llama_cpp_for_portable_gguf_models() {
        let path = Path::new(r"D:\ai\llama\models\Qwythos-9B-Claude-Mythos.gguf");
        let source_name = infer_source_name(path, &normalize_path_key(path), &[]);

        assert_eq!(source_name, "llama.cpp");
    }

    #[test]
    fn covered_root_match_requires_a_path_boundary() {
        // 只看前缀会把 `D:\models2` 误当成 `D:\models` 的子孙，从而整块跳过
        assert!(path_key_starts_with(r"d:\models\a.gguf", r"d:\models"));
        assert!(!path_key_starts_with(r"d:\models2\a.gguf", r"d:\models"));
        assert!(path_key_starts_with(r"d:\models", r"d:\models"));
    }

    #[test]
    fn covered_source_wins_over_path_hints() {
        let covered_keys = vec![CoveredRootKey {
            source_name: "ComfyUI",
            key: r"d:\comfyui\models".to_string(),
        }];

        // 路径里带 `\checkpoints\` 本会推到 ComfyUI，但归属要以覆盖记录为准
        assert_eq!(
            covered_source_for_key(r"d:\comfyui\models\checkpoints\a.safetensors", &covered_keys),
            Some("ComfyUI")
        );
        assert_eq!(
            covered_source_for_key(r"e:\other\checkpoints\a.safetensors", &covered_keys),
            None
        );
    }

    #[test]
    fn skips_browser_on_device_model_cache_paths() {
        assert!(should_skip_path(Path::new(
            r"C:\Users\chunyu\AppData\Local\Google\Chrome\User Data\OptGuideOnDeviceModel\2025.8.11.1\weights.bin"
        )));
        assert!(should_skip_path(Path::new(
            r"C:\Users\chunyu\AppData\Local\Microsoft\Edge\User Data\ProvenanceData\2025.10.7.5\vti-b-p32-visual.quant.ort"
        )));
    }

    #[test]
    fn skips_game_and_benchmark_deep_discovery_noise() {
        assert!(should_skip_path(Path::new(
            r"D:\likesteam\steamapps\common\Monster Hunter World\chunk\chunkG0.bin"
        )));
        assert!(should_skip_path(Path::new(
            r"E:\3dmark\3DMark v2.27\3DMark v2.27\3dmark-v2-27-0-time-spy-test-v1-2-5-3.dlc"
        )));
    }

    #[test]
    fn requires_ai_context_for_noisy_mft_extensions() {
        assert!(!is_plausible_mft_model_candidate(Path::new(
            r"D:\assets\chunks\chunkG0.bin"
        )));
        assert!(!is_plausible_mft_model_candidate(Path::new(
            r"E:\downloads\3dmark-v2-27-0-speed-way-test-v1-0-7-1.dlc"
        )));
        assert!(is_plausible_mft_model_candidate(Path::new(
            r"D:\ai\models\Qwen\pytorch_model-00001-of-00002.bin"
        )));
        assert!(is_plausible_mft_model_candidate(Path::new(
            r"D:\ml\models\vision\model_quantized.dlc"
        )));
    }

    /// issue #112：普通 .plan 文档（如 release-notes.plan）不能凭扩展名直接计入模型。
    #[test]
    fn plan_files_require_ai_context() {
        assert!(!is_plausible_mft_model_candidate(Path::new(
            r"C:\LightC-Pilot\Strata\Documents\release-notes.plan"
        )));
        assert!(is_plausible_mft_model_candidate(Path::new(
            r"D:\trt\models\encoder.plan"
        )));
    }

    /// issue #112：checkpoints 等目录名只是模型语义，不再硬归 ComfyUI；
    /// 只有路径本身含 \comfyui\ 才归 ComfyUI。
    #[test]
    fn diffusion_directory_names_no_longer_claim_comfyui() {
        let path = Path::new(r"C:\LightC-Pilot\Strata\checkpoints\strata-local.gguf");
        assert_eq!(
            infer_source_name(path, &normalize_path_key(path), &[]),
            "未归类"
        );

        let comfy_path = Path::new(r"D:\ai\ComfyUI\models\checkpoints\sd.gguf");
        assert_eq!(
            infer_source_name(comfy_path, &normalize_path_key(comfy_path), &[]),
            "ComfyUI"
        );
    }

    /// issue #112：分片命名解析的正反例。
    #[test]
    fn parses_model_shard_names() {
        assert_eq!(
            parse_model_shard("strata-00001-of-00003.gguf"),
            Some(("strata".to_string(), 1, 3, "gguf".to_string()))
        );
        assert_eq!(
            parse_model_shard("wonder-of-foo-00002-of-00002.safetensors"),
            Some(("wonder-of-foo".to_string(), 2, 2, "safetensors".to_string()))
        );
        assert!(parse_model_shard("qwen.gguf").is_none(), "非分片命名不算分片");
        assert!(parse_model_shard("x-00001-of-00001.gguf").is_none(), "单文件不算分片");
        assert!(parse_model_shard("x-00002-of-00003.txt").is_none(), "低置信扩展名不参与");
        assert!(parse_model_shard("x-00004-of-00003.gguf").is_none(), "序号越界不算分片");
    }

    /// issue #112：分片组里缺失的小体积分片要按目录补齐，来源名与组内成员一致。
    #[test]
    fn missing_shard_siblings_are_completed_from_same_directory() {
        let models_dir = PathBuf::from(r"C:\LightC-Pilot\Strata\Models");
        let confirmed = vec![
            (
                "未归类".to_string(),
                ModelItem {
                    name: "strata-00001-of-00003.gguf".to_string(),
                    size: 55 * 1024 * 1024,
                    path: models_dir.join("strata-00001-of-00003.gguf"),
                },
            ),
            (
                "未归类".to_string(),
                ModelItem {
                    name: "strata-00002-of-00003.gguf".to_string(),
                    size: 57 * 1024 * 1024,
                    path: models_dir.join("strata-00002-of-00003.gguf"),
                },
            ),
        ];
        // 候选里带上真实存在的 8 MiB 尾片与一个无关文件；尾片路径用临时目录真实落盘以便 stat。
        let temp = std::env::temp_dir().join("lightc-shard-test");
        let _ = std::fs::remove_dir_all(&temp);
        std::fs::create_dir_all(&models_dir).unwrap();
        let tail = models_dir.join("strata-00003-of-00003.gguf");
        std::fs::write(&tail, vec![0u8; 8 * 1024 * 1024]).unwrap();
        std::fs::write(models_dir.join("notes.txt"), b"x").unwrap();

        let candidates = vec![
            (tail.clone(), "strata-00003-of-00003.gguf".to_string()),
            (
                models_dir.join("notes.txt"),
                "notes.txt".to_string(),
            ),
        ];

        let completed = complete_shard_siblings(&confirmed, &candidates);

        assert_eq!(completed.len(), 1, "只应补上缺失的尾片");
        assert_eq!(completed[0].0, "未归类");
        assert_eq!(completed[0].1.name, "strata-00003-of-00003.gguf");
        assert_eq!(completed[0].1.size, 8 * 1024 * 1024);

        let _ = std::fs::remove_dir_all(&temp);
    }
}
