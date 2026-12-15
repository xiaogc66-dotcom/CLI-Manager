//! 轻量读取激活 CLI 会话转录尾部，供终端信息栏显示模型、上下文与推理强度。

use super::live_transcript::{checked_path, locate, resolve_live_config_dir, valid_wsl_distro};
use super::live_transcript_reader::split_parenthesized_effort;
use super::message_stream::extract_codex_context_info;
use super::scope::history_source_base;
use super::transcript_parsers::extract_antigravity_step_usage;
use super::usage::normalize_reasoning_effort_label;
use super::{
    antigravity, extract_context_window, extract_model, extract_reasoning_effort,
    extract_usage_tokens, history_roots, is_synthetic_model, now_millis, system_time_to_millis,
    HistoryRoots,
};
use crate::wsl::parse_wsl_unc_path;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

const STATUS_CACHE_MAX: usize = 16;
const LOCATE_RETRY_MS: i64 = 12_000;
const TAIL_CHUNK_BYTES: usize = 128 * 1024;
const TAIL_SCAN_BUDGET_BYTES: u64 = 2 * 1024 * 1024;
const TAIL_MAX_LINE_BYTES: usize = 8 * 1024 * 1024;
const LIVE_STATUS_SOURCES: [&str; 3] = ["claude", "codex", "antigravity"];

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveStatusRequest {
    pub source: String,
    pub cli_session_id: String,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub claude_config_dir: Option<String>,
    #[serde(default)]
    pub codex_config_dir: Option<String>,
    #[serde(default)]
    pub antigravity_config_dir: Option<String>,
    #[serde(default)]
    pub wsl_distro_name: Option<String>,
}

#[derive(Clone, Default, Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LiveSessionStatus {
    pub available: bool,
    pub model: Option<String>,
    pub context_tokens: Option<u64>,
    pub context_window: Option<u64>,
    pub reasoning_effort: Option<String>,
}

#[derive(Default)]
struct TailFields {
    model: Option<String>,
    effort: Option<String>,
    effort_known: bool,
    context_tokens: Option<u64>,
    context_window: Option<u64>,
}

#[derive(Clone, PartialEq, Eq)]
struct FileStamp {
    len: u64,
    modified_ms: i64,
    created_ms: i64,
}

impl FileStamp {
    // 记录文件大小与时间戳，用于跳过未变化文件的重复解析。
    fn from_metadata(metadata: &std::fs::Metadata) -> Self {
        let millis = |value: std::io::Result<SystemTime>| {
            value.ok().map(system_time_to_millis).unwrap_or_default()
        };
        Self {
            len: metadata.len(),
            modified_ms: millis(metadata.modified()),
            created_ms: millis(metadata.created()),
        }
    }
}

#[derive(Clone)]
struct FoundEntry {
    path: PathBuf,
    base: PathBuf,
    stamp: FileStamp,
    status: LiveSessionStatus,
}

enum CacheEntry {
    Found(FoundEntry),
    Missing { checked_at_ms: i64 },
}

struct CacheSlot {
    entry: CacheEntry,
    touched_ms: i64,
}

static STATUS_CACHE: OnceLock<Mutex<HashMap<String, CacheSlot>>> = OnceLock::new();

// 获取全局状态缓存锁，锁中毒时返回稳定错误码。
fn cache_lock() -> Result<std::sync::MutexGuard<'static, HashMap<String, CacheSlot>>, String> {
    STATUS_CACHE
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "live_status_cache_poisoned".to_string())
}

// 将来源统一为小写，校验阶段与定位阶段共享同一口径。
fn normalized_source(request: &LiveStatusRequest) -> String {
    request.source.trim().to_lowercase()
}

// 校验请求字段与来源白名单，防止越界或非法路径身份。
fn validate_request(request: &LiveStatusRequest) -> Result<(), String> {
    let source = normalized_source(request);
    if !LIVE_STATUS_SOURCES.contains(&source.as_str())
        || request.cli_session_id.len() > 128
        || uuid::Uuid::parse_str(&request.cli_session_id).is_err()
        || request.cwd.as_deref().is_some_and(|cwd| cwd.len() > 4096)
    {
        return Err("invalid_live_status_request".into());
    }
    let _ = valid_wsl_distro(request.wsl_distro_name.as_deref())?;
    Ok(())
}

// 缓存键用解析前的原始请求身份，命中时无需再解析 WSL 配置根。
fn cache_key(request: &LiveStatusRequest) -> String {
    [
        normalized_source(request),
        request.cli_session_id.clone(),
        request.cwd.clone().unwrap_or_default(),
        request.claude_config_dir.clone().unwrap_or_default(),
        request.codex_config_dir.clone().unwrap_or_default(),
        request.antigravity_config_dir.clone().unwrap_or_default(),
        request.wsl_distro_name.clone().unwrap_or_default(),
    ]
    .join("\u{0}")
}

// 合并显式 WSL 发行版与 UNC 工作目录里的发行版信息。
fn effective_distro(request: &LiveStatusRequest) -> Result<Option<String>, String> {
    let explicit = valid_wsl_distro(request.wsl_distro_name.as_deref())?;
    let from_cwd = request
        .cwd
        .as_deref()
        .and_then(|cwd| parse_wsl_unc_path(cwd).map(|(distro, _)| distro));
    Ok(explicit.or(from_cwd.as_deref()).map(str::to_string))
}

// 按会话所在 WSL 环境解析三个 CLI 的历史根目录。
fn resolve_roots(request: &LiveStatusRequest, distro: Option<&str>) -> HistoryRoots {
    let claude = resolve_live_config_dir(request.claude_config_dir.clone(), distro, ".claude");
    let codex = resolve_live_config_dir(request.codex_config_dir.clone(), distro, ".codex");
    let agy = resolve_live_config_dir(
        request.antigravity_config_dir.clone(),
        distro,
        ".gemini/antigravity-cli",
    );
    history_roots(claude, codex, None).with_antigravity_config_dir(agy)
}

// 定位三个来源的转录文件；agy 只接受 CLI 根下的规范化 UUID 会话。
fn locate_transcript(
    roots: &HistoryRoots,
    source: &str,
    cli_session_id: &str,
) -> Result<(PathBuf, PathBuf), String> {
    if source == "antigravity" {
        let root = history_source_base(source, roots)?;
        let base = root
            .canonicalize()
            .map_err(|_| "history_source_not_found")?;
        let file = antigravity::live_transcript_path(&root, cli_session_id)
            .ok_or_else(|| "session_file_not_found".to_string())?;
        let path = checked_path(&file, &base)?;
        return Ok((path, base));
    }
    locate(roots, source, cli_session_id)
}

// 命中时更新 LRU 时间戳。
fn touch_slot(cache: &mut HashMap<String, CacheSlot>, key: &str, now_ms: i64) {
    if let Some(slot) = cache.get_mut(key) {
        slot.touched_ms = now_ms;
    }
}

// 写入缓存条目，超上限时淘汰最久未访问项。
fn insert_slot(
    cache: &mut HashMap<String, CacheSlot>,
    key: String,
    entry: CacheEntry,
    now_ms: i64,
) {
    if !cache.contains_key(&key) && cache.len() >= STATUS_CACHE_MAX {
        if let Some(oldest) = cache
            .iter()
            .min_by_key(|(_, slot)| slot.touched_ms)
            .map(|(oldest_key, _)| oldest_key.clone())
        {
            cache.remove(&oldest);
        }
    }
    cache.insert(
        key,
        CacheSlot {
            entry,
            touched_ms: now_ms,
        },
    );
}

// 从文件尾部按块反向扫描完整行；visit 返回 false 时提前结束。
fn scan_lines_reverse(
    path: &Path,
    chunk_bytes: usize,
    budget_bytes: u64,
    mut visit: impl FnMut(&[u8]) -> bool,
) -> Result<(), String> {
    let mut file = File::open(path).map_err(|err| err.to_string())?;
    let len = file.metadata().map_err(|err| err.to_string())?.len();
    let chunk = chunk_bytes.max(1) as u64;
    let mut end = len;
    let mut consumed = 0u64;
    let mut carried: Vec<u8> = Vec::new();
    while end > 0 && consumed < budget_bytes {
        let read_len = chunk.min(end).min(budget_bytes - consumed);
        let start = end - read_len;
        let mut buf = vec![0u8; read_len as usize];
        file.seek(SeekFrom::Start(start))
            .map_err(|err| err.to_string())?;
        file.read_exact(&mut buf).map_err(|err| err.to_string())?;
        consumed += read_len;
        let mut combined = buf;
        combined.extend_from_slice(&carried);
        let pieces: Vec<&[u8]> = combined.split(|byte| *byte == b'\n').collect();
        let last_index = pieces.len() - 1;
        // start > 0 时最左段是半行，留待下一轮与更早的字节拼接。
        let first_complete = usize::from(start > 0);
        for index in (first_complete..=last_index).rev() {
            let piece = strip_cr(pieces[index]);
            if piece.is_empty() {
                continue;
            }
            if !visit(piece) {
                return Ok(());
            }
        }
        if start == 0 {
            break;
        }
        carried = pieces[0].to_vec();
        if carried.len() > TAIL_MAX_LINE_BYTES {
            break;
        }
        end = start;
    }
    Ok(())
}

// 去掉行尾回车符，兼容 CRLF 日志。
fn strip_cr(line: &[u8]) -> &[u8] {
    if line.last() == Some(&b'\r') {
        &line[..line.len() - 1]
    } else {
        line
    }
}

// 拆出模型名中的已知思考强度后缀，无法识别时保留原始模型名。
fn normalize_model_and_effort(raw: &str) -> (String, Option<String>) {
    let (base, embedded) = split_parenthesized_effort(raw);
    match embedded
        .as_deref()
        .and_then(normalize_reasoning_effort_label)
    {
        Some(effort) if !base.is_empty() => (base.to_string(), Some(effort.to_string())),
        _ => (raw.trim().to_string(), None),
    }
}

// 合并本次尾部解析与上次结果：模型切换时丢弃旧上下文，无新值字段保留旧值。
fn merge_status(previous: Option<&LiveSessionStatus>, fields: TailFields) -> LiveSessionStatus {
    let model_changed = fields
        .model
        .as_deref()
        .is_some_and(|model| previous.and_then(|prev| prev.model.as_deref()) != Some(model));
    let base = if model_changed { None } else { previous };
    let model = fields
        .model
        .clone()
        .or_else(|| previous.and_then(|prev| prev.model.clone()));
    let context_tokens = fields
        .context_tokens
        .or_else(|| base.and_then(|prev| prev.context_tokens));
    let context_window = fields
        .context_window
        .or_else(|| base.and_then(|prev| prev.context_window));
    let reasoning_effort = if fields.effort_known {
        fields.effort.clone()
    } else {
        previous.and_then(|prev| prev.reasoning_effort.clone())
    };
    LiveSessionStatus {
        available: true,
        model,
        context_tokens,
        context_window,
        reasoning_effort,
    }
}

// 按来源选择尾部解析器，未知来源返回空字段。
fn parse_tail(source: &str, path: &Path) -> Result<TailFields, String> {
    match source {
        "claude" => parse_claude_tail(path),
        "codex" => parse_codex_tail(path),
        "antigravity" => parse_antigravity_tail(path),
        _ => Ok(TailFields::default()),
    }
}

// Claude 转录：最后一条带 usage 的行给出上下文占用，同时取最近的模型名。
fn parse_claude_tail(path: &Path) -> Result<TailFields, String> {
    let mut fields = TailFields::default();
    scan_lines_reverse(path, TAIL_CHUNK_BYTES, TAIL_SCAN_BUDGET_BYTES, |line| {
        let Ok(text) = std::str::from_utf8(line) else {
            return true;
        };
        if !text.contains("\"usage\"") && !text.contains("\"model\"") {
            return true;
        }
        let Ok(value) = serde_json::from_str::<Value>(text) else {
            return true;
        };
        if fields.model.is_none() {
            if let Some(raw) = extract_model(&value).filter(|model| !is_synthetic_model(model)) {
                let (model, effort) = normalize_model_and_effort(&raw);
                if !model.is_empty() {
                    fields.model = Some(model);
                    if let Some(effort) = effort {
                        fields.effort = Some(effort);
                        fields.effort_known = true;
                    }
                }
            }
        }
        if fields.context_tokens.is_none() {
            let usage = extract_usage_tokens(&value);
            let prompt = usage
                .input_tokens
                .saturating_add(usage.cache_read_tokens)
                .saturating_add(usage.cache_creation_tokens);
            if prompt > 0 {
                fields.context_tokens = Some(prompt);
            }
        }
        if fields.context_window.is_none() {
            fields.context_window = extract_context_window(&value);
        }
        !(fields.model.is_some() && fields.context_tokens.is_some())
    })?;
    Ok(fields)
}

// Codex 转录：token_count 提供上下文与窗口，turn_context 提供模型与推理强度。
fn parse_codex_tail(path: &Path) -> Result<TailFields, String> {
    let mut fields = TailFields::default();
    scan_lines_reverse(path, TAIL_CHUNK_BYTES, TAIL_SCAN_BUDGET_BYTES, |line| {
        let Ok(text) = std::str::from_utf8(line) else {
            return true;
        };
        if !text.contains("\"token_count\"")
            && !text.contains("\"turn_context\"")
            && !text.contains("\"model\"")
        {
            return true;
        }
        let Ok(value) = serde_json::from_str::<Value>(text) else {
            return true;
        };
        let line_type = value.get("type").and_then(Value::as_str);
        if line_type == Some("token_count") {
            let (window, last_context) = extract_codex_context_info(&value);
            if fields.context_tokens.is_none() {
                fields.context_tokens = last_context;
            }
            if fields.context_window.is_none() {
                fields.context_window = window;
            }
        } else {
            if fields.model.is_none() {
                if let Some(raw) =
                    extract_model(&value).filter(|model| !is_synthetic_model(model))
                {
                    let (model, embedded_effort) = normalize_model_and_effort(&raw);
                    if !model.is_empty() {
                        fields.model = Some(model);
                        if !fields.effort_known && embedded_effort.is_some() {
                            fields.effort = embedded_effort;
                            fields.effort_known = true;
                        }
                    }
                }
            }
            if line_type == Some("turn_context") && !fields.effort_known {
                // 最新 turn_context 未写 effort 也视为权威重置，避免沿用旧模式。
                fields.effort = extract_reasoning_effort(&value);
                fields.effort_known = true;
            }
        }
        !(fields.model.is_some() && fields.effort_known && fields.context_tokens.is_some())
    })?;
    Ok(fields)
}

// Antigravity 转录：只认已完成的 PLANNER_RESPONSE，取模型、用量与上下文窗口。
fn parse_antigravity_tail(path: &Path) -> Result<TailFields, String> {
    let mut fields = TailFields::default();
    scan_lines_reverse(path, TAIL_CHUNK_BYTES, TAIL_SCAN_BUDGET_BYTES, |line| {
        let Ok(text) = std::str::from_utf8(line) else {
            return true;
        };
        if !text.contains("PLANNER_RESPONSE") {
            return true;
        }
        let Ok(value) = serde_json::from_str::<Value>(text) else {
            return true;
        };
        if value.get("status").and_then(Value::as_str) != Some("DONE")
            || value.get("source").and_then(Value::as_str) != Some("MODEL")
            || value.get("type").and_then(Value::as_str) != Some("PLANNER_RESPONSE")
        {
            return true;
        }
        if fields.model.is_none() {
            if let Some(raw) = extract_model(&value).filter(|model| !is_synthetic_model(model)) {
                let (model, effort) = normalize_model_and_effort(&raw);
                if !model.is_empty() {
                    fields.model = Some(model);
                    if let Some(effort) = effort {
                        fields.effort = Some(effort);
                        fields.effort_known = true;
                    }
                }
            }
        }
        if fields.context_tokens.is_none() {
            let usage = extract_antigravity_step_usage(&value);
            let prompt = usage
                .input_tokens
                .saturating_add(usage.cache_read_tokens)
                .saturating_add(usage.cache_creation_tokens);
            if prompt > 0 {
                fields.context_tokens = Some(prompt);
            }
        }
        if fields.context_window.is_none() {
            fields.context_window = extract_context_window(&value);
        }
        !(fields.model.is_some() && fields.context_tokens.is_some())
    })?;
    Ok(fields)
}

// 带缓存的读取入口：文件戳未变时不读转录，定位失败在冷却窗口内不重复扫描。
fn read_status_cached(
    cache: &mut HashMap<String, CacheSlot>,
    request: &LiveStatusRequest,
    now_ms: i64,
) -> Result<LiveSessionStatus, String> {
    validate_request(request)?;
    let source = normalized_source(request);
    let key = cache_key(request);
    let old_found = match cache.get(&key) {
        Some(CacheSlot {
            entry: CacheEntry::Found(found),
            ..
        }) => Some(found.clone()),
        Some(CacheSlot {
            entry: CacheEntry::Missing { checked_at_ms },
            ..
        }) => {
            if now_ms.saturating_sub(*checked_at_ms) < LOCATE_RETRY_MS {
                return Ok(LiveSessionStatus::default());
            }
            None
        }
        None => None,
    };
    if let Some(found) = &old_found {
        if let Ok(metadata) = std::fs::metadata(&found.path) {
            if FileStamp::from_metadata(&metadata) == found.stamp {
                touch_slot(cache, &key, now_ms);
                return Ok(found.status.clone());
            }
        }
    }
    let mut target: Option<(PathBuf, PathBuf, FileStamp)> = None;
    if let Some(found) = &old_found {
        if let Ok(metadata) = std::fs::metadata(&found.path) {
            // 文件仍在：沿用已定位路径，避免每轮改动都重新扫描目录。
            target = Some((
                found.path.clone(),
                found.base.clone(),
                FileStamp::from_metadata(&metadata),
            ));
        }
    }
    let (path, base, stamp) = match target {
        Some(target) => target,
        None => {
            let distro = effective_distro(request)?;
            let roots = resolve_roots(request, distro.as_deref());
            let located = locate_transcript(&roots, &source, &request.cli_session_id);
            let (path, base) = match located {
                Ok((path, base)) if path.is_file() => (path, base),
                _ => {
                    insert_slot(
                        cache,
                        key,
                        CacheEntry::Missing {
                            checked_at_ms: now_ms,
                        },
                        now_ms,
                    );
                    return Ok(LiveSessionStatus::default());
                }
            };
            let metadata = match std::fs::metadata(&path) {
                Ok(metadata) => metadata,
                Err(_) => {
                    insert_slot(
                        cache,
                        key,
                        CacheEntry::Missing {
                            checked_at_ms: now_ms,
                        },
                        now_ms,
                    );
                    return Ok(LiveSessionStatus::default());
                }
            };
            (path, base, FileStamp::from_metadata(&metadata))
        }
    };
    // 文件被轮转/清空导致变短时丢弃旧字段，避免保留过期模型与上下文。
    let previous = old_found.filter(|found| found.path == path && stamp.len >= found.stamp.len);
    let fields = parse_tail(&source, &path)?;
    let status = merge_status(previous.as_ref().map(|found| &found.status), fields);
    insert_slot(
        cache,
        key,
        CacheEntry::Found(FoundEntry {
            path,
            base,
            stamp,
            status: status.clone(),
        }),
        now_ms,
    );
    Ok(status)
}

// 供 Tauri 调用的实时状态查询：在阻塞线程池读取转录尾部。
pub(super) async fn history_live_session_status(
    request: LiveStatusRequest,
) -> Result<LiveSessionStatus, String> {
    tokio::task::spawn_blocking(move || {
        let mut cache = cache_lock()?;
        read_status_cached(&mut cache, &request, now_millis())
    })
    .await
    .map_err(|err| err.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn claude_request(temp: &tempfile::TempDir, id: &str) -> LiveStatusRequest {
        let home = temp.path().join("claude");
        std::fs::create_dir_all(home.join("projects/proj")).unwrap();
        LiveStatusRequest {
            source: "claude".into(),
            cli_session_id: id.into(),
            cwd: Some("C:/fixture".into()),
            claude_config_dir: Some(home.to_string_lossy().into()),
            codex_config_dir: None,
            antigravity_config_dir: None,
            wsl_distro_name: None,
        }
    }

    fn claude_file(temp: &tempfile::TempDir, id: &str) -> PathBuf {
        temp.path()
            .join("claude/projects/proj")
            .join(format!("{id}.jsonl"))
    }

    fn append_lines(path: &Path, rows: &[Value]) {
        use std::io::Write;
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .unwrap();
        for row in rows {
            writeln!(file, "{row}").unwrap();
        }
    }

    #[test]
    // 验证 Claude 尾部读取最新模型、上下文用量与可选窗口。
    fn claude_tail_reads_latest_model_and_usage() {
        let temp = tempfile::TempDir::new().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let request = claude_request(&temp, &id);
        let path = claude_file(&temp, &id);
        append_lines(
            &path,
            &[
                serde_json::json!({"type":"assistant","message":{
                    "model":"claude-opus-4-6",
                    "usage":{"input_tokens":10,"cache_read_input_tokens":40,"cache_creation_input_tokens":5,"output_tokens":7}
                }}),
                serde_json::json!({"type":"assistant","message":{
                    "model":"claude-sonnet-4-5-20250929",
                    "usage":{"input_tokens":100,"cache_read_input_tokens":200,"cache_creation_input_tokens":50,"output_tokens":20}
                }}),
                serde_json::json!({"type":"user","message":{"content":"next prompt"}}),
            ],
        );
        let mut cache = HashMap::new();
        let status = read_status_cached(&mut cache, &request, 1_000).unwrap();
        assert!(status.available);
        assert_eq!(status.model.as_deref(), Some("claude-sonnet-4-5-20250929"));
        assert_eq!(status.context_tokens, Some(350));
        assert_eq!(status.context_window, None);
        assert_eq!(status.reasoning_effort, None);
    }

    #[test]
    // 验证跨块扫描能越过巨型尾行，且不会解析半行 JSON。
    fn claude_tail_scans_past_giant_trailing_tool_result() {
        let temp = tempfile::TempDir::new().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let request = claude_request(&temp, &id);
        let path = claude_file(&temp, &id);
        append_lines(
            &path,
            &[serde_json::json!({"type":"assistant","message":{
                "model":"claude-opus-4-6",
                "usage":{"input_tokens":1000,"cache_read_input_tokens":500,"cache_creation_input_tokens":0,"output_tokens":9}
            }})],
        );
        let huge = "x".repeat(400 * 1024);
        append_lines(
            &path,
            &[serde_json::json!({"type":"user","message":{"content":huge}})],
        );
        let mut cache = HashMap::new();
        let status = read_status_cached(&mut cache, &request, 1_000).unwrap();
        assert_eq!(status.model.as_deref(), Some("claude-opus-4-6"));
        assert_eq!(status.context_tokens, Some(1500));
    }

    #[test]
    // 验证 synthetic 模型被忽略，已知后缀强度被拆出且无效括号保留原名。
    fn claude_tail_ignores_synthetic_model_and_splits_known_effort() {
        assert_eq!(
            normalize_model_and_effort("gpt-5.4 (high)"),
            ("gpt-5.4".to_string(), Some("high".to_string()))
        );
        assert_eq!(
            normalize_model_and_effort("deepseek-flash[1m]"),
            ("deepseek-flash[1m]".to_string(), None)
        );
        let temp = tempfile::TempDir::new().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let request = claude_request(&temp, &id);
        let path = claude_file(&temp, &id);
        append_lines(
            &path,
            &[
                serde_json::json!({"type":"assistant","message":{
                    "model":"gpt-5.4 (high)",
                    "usage":{"input_tokens":40,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"output_tokens":1}
                }}),
                serde_json::json!({"type":"assistant","message":{
                    "model":"<synthetic>",
                    "usage":{"input_tokens":0,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"output_tokens":0}
                }}),
            ],
        );
        let mut cache = HashMap::new();
        let status = read_status_cached(&mut cache, &request, 1_000).unwrap();
        assert_eq!(status.model.as_deref(), Some("gpt-5.4"));
        assert_eq!(status.reasoning_effort.as_deref(), Some("high"));
        assert_eq!(status.context_tokens, Some(40));
    }

    fn codex_request(temp: &tempfile::TempDir, id: &str) -> (LiveStatusRequest, PathBuf) {
        let home = temp.path().join("codex");
        let dir = home.join("sessions/2026/12/15");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("rollout-2026-12-15T00-00-00-{id}.jsonl"));
        let request = LiveStatusRequest {
            source: "codex".into(),
            cli_session_id: id.into(),
            cwd: Some("C:/fixture".into()),
            claude_config_dir: None,
            codex_config_dir: Some(home.to_string_lossy().into()),
            antigravity_config_dir: None,
            wsl_distro_name: None,
        };
        (request, path)
    }

    #[test]
    // 验证 Codex 尾部读取 turn_context 模型/强度与 token_count 上下文。
    fn codex_tail_reads_turn_context_and_token_count() {
        let temp = tempfile::TempDir::new().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let (request, path) = codex_request(&temp, &id);
        append_lines(
            &path,
            &[
                serde_json::json!({"type":"session_meta","payload":{"id":id}}),
                serde_json::json!({"type":"turn_context","payload":{
                    "model":"gpt-5.2-codex","effort":"high"
                }}),
                serde_json::json!({"type":"event_msg","payload":{
                    "type":"token_count",
                    "info":{
                        "model_context_window":258400,
                        "last_token_usage":{"total_tokens":12345}
                    }
                }}),
            ],
        );
        let mut cache = HashMap::new();
        let status = read_status_cached(&mut cache, &request, 1_000).unwrap();
        assert!(status.available);
        assert_eq!(status.model.as_deref(), Some("gpt-5.2-codex"));
        assert_eq!(status.reasoning_effort.as_deref(), Some("high"));
        assert_eq!(status.context_tokens, Some(12345));
        assert_eq!(status.context_window, Some(258400));
    }

    #[test]
    // 验证较新的无 effort turn_context 会重置旧强度，info 为空的 token_count 不覆盖旧值。
    fn codex_turn_context_without_effort_resets_effort() {
        let temp = tempfile::TempDir::new().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let (request, path) = codex_request(&temp, &id);
        append_lines(
            &path,
            &[
                serde_json::json!({"type":"turn_context","payload":{
                    "model":"gpt-5.2-codex","effort":"high"
                }}),
                serde_json::json!({"type":"event_msg","payload":{
                    "type":"token_count",
                    "info":{"last_token_usage":{"total_tokens":900}}
                }}),
                serde_json::json!({"type":"turn_context","payload":{"model":"gpt-5.2-codex"}}),
                serde_json::json!({"type":"event_msg","payload":{"type":"token_count","info":null}}),
            ],
        );
        let mut cache = HashMap::new();
        let status = read_status_cached(&mut cache, &request, 1_000).unwrap();
        assert_eq!(status.model.as_deref(), Some("gpt-5.2-codex"));
        assert_eq!(status.reasoning_effort, None);
        assert_eq!(status.context_tokens, Some(900));
    }

    fn agy_request(temp: &tempfile::TempDir, id: &str) -> (LiveStatusRequest, PathBuf) {
        let root = temp.path().join(".gemini/antigravity-cli");
        let logs = root
            .join("brain")
            .join(id)
            .join(".system_generated/logs");
        std::fs::create_dir_all(&logs).unwrap();
        let path = logs.join("transcript.jsonl");
        let request = LiveStatusRequest {
            source: "antigravity".into(),
            cli_session_id: id.into(),
            cwd: Some("/work/demo".into()),
            claude_config_dir: None,
            codex_config_dir: None,
            antigravity_config_dir: Some(root.to_string_lossy().into()),
            wsl_distro_name: None,
        };
        (request, path)
    }

    #[test]
    // 验证 Antigravity 只读已完成的 PLANNER_RESPONSE，忽略 RUNNING 行。
    fn antigravity_tail_reads_latest_done_planner_response() {
        let temp = tempfile::TempDir::new().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let (request, path) = agy_request(&temp, &id);
        append_lines(
            &path,
            &[
                serde_json::json!({"status":"DONE","source":"MODEL","type":"PLANNER_RESPONSE",
                    "model":"Gemini 3 Pro","input_tokens":100,"cache_read_tokens":10,
                    "cache_creation_tokens":0,"output_tokens":5,"context_window":100000}),
                serde_json::json!({"status":"RUNNING","source":"MODEL","type":"PLANNER_RESPONSE",
                    "model":"Gemini 3 Pro","inputTokens":999,"contextWindow":100000}),
                serde_json::json!({"status":"DONE","source":"MODEL","type":"PLANNER_RESPONSE",
                    "model":"Gemini 3 Pro","input_tokens":600,"cache_read_tokens":300,
                    "cache_creation_tokens":100,"output_tokens":50,"context_window":1000000}),
            ],
        );
        let mut cache = HashMap::new();
        let status = read_status_cached(&mut cache, &request, 1_000).unwrap();
        assert!(status.available);
        assert_eq!(status.model.as_deref(), Some("Gemini 3 Pro"));
        assert_eq!(status.context_tokens, Some(1000));
        assert_eq!(status.context_window, Some(1_000_000));
    }

    #[test]
    // 验证 Antigravity 拒绝旧版根目录与大写 UUID。
    fn antigravity_rejects_non_cli_root_and_uppercase_id() {
        let temp = tempfile::TempDir::new().unwrap();
        let legacy = temp.path().join(".gemini/antigravity");
        std::fs::create_dir_all(legacy.join("brain")).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        assert!(antigravity::live_transcript_path(&legacy, &id).is_none());
        let cli_root = temp.path().join(".gemini/antigravity-cli");
        std::fs::create_dir_all(cli_root.join("brain").join(&id)).unwrap();
        assert!(antigravity::live_transcript_path(&cli_root, &id.to_uppercase()).is_none());
    }

    #[test]
    // 验证缓存合并：未变不重读、追加更新、无关大行保留旧值、模型切换重置上下文。
    fn live_status_merges_across_polls_and_resets_on_model_switch() {
        let temp = tempfile::TempDir::new().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let request = claude_request(&temp, &id);
        let path = claude_file(&temp, &id);
        append_lines(
            &path,
            &[serde_json::json!({"type":"assistant","message":{
                "model":"claude-opus-4-6",
                "usage":{"input_tokens":100,"cache_read_input_tokens":10,"cache_creation_input_tokens":0,"output_tokens":1}
            }})],
        );
        let mut cache = HashMap::new();
        let first = read_status_cached(&mut cache, &request, 1_000).unwrap();
        assert_eq!(first.context_tokens, Some(110));
        let second = read_status_cached(&mut cache, &request, 2_000).unwrap();
        assert_eq!(second, first);
        append_lines(
            &path,
            &[serde_json::json!({"type":"assistant","message":{
                "model":"claude-opus-4-6",
                "usage":{"input_tokens":200,"cache_read_input_tokens":20,"cache_creation_input_tokens":0,"output_tokens":1}
            }})],
        );
        let third = read_status_cached(&mut cache, &request, 3_000).unwrap();
        assert_eq!(third.context_tokens, Some(220));
        append_lines(&path, &[serde_json::json!({"type":"user","message":{"content":"y".repeat(5000)}})]);
        let fourth = read_status_cached(&mut cache, &request, 4_000).unwrap();
        assert_eq!(fourth.context_tokens, Some(220));
        append_lines(
            &path,
            &[serde_json::json!({"type":"assistant","message":{
                "model":"claude-sonnet-4-5-20250929",
                "usage":{"input_tokens":50,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"output_tokens":1}
            }})],
        );
        let fifth = read_status_cached(&mut cache, &request, 5_000).unwrap();
        assert_eq!(fifth.model.as_deref(), Some("claude-sonnet-4-5-20250929"));
        assert_eq!(fifth.context_tokens, Some(50));
    }

    #[test]
    // 验证缺失转录在冷却窗口内不重复定位，冷却后可发现新文件。
    fn live_status_missing_transcript_retries_after_negative_ttl() {
        let temp = tempfile::TempDir::new().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let request = claude_request(&temp, &id);
        let path = claude_file(&temp, &id);
        let mut cache = HashMap::new();
        let missing = read_status_cached(&mut cache, &request, 1_000).unwrap();
        assert!(!missing.available);
        append_lines(
            &path,
            &[serde_json::json!({"type":"assistant","message":{
                "model":"claude-opus-4-6",
                "usage":{"input_tokens":12,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"output_tokens":1}
            }})],
        );
        let still_missing = read_status_cached(&mut cache, &request, 5_000).unwrap();
        assert!(!still_missing.available);
        let found = read_status_cached(&mut cache, &request, 1_000 + LOCATE_RETRY_MS + 1).unwrap();
        assert!(found.available);
        assert_eq!(found.context_tokens, Some(12));
    }

    #[test]
    // 验证非法来源、非法会话 ID 与非法 WSL 发行版被拒绝。
    fn live_status_rejects_invalid_requests() {
        let temp = tempfile::TempDir::new().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let mut cache = HashMap::new();
        let mut request = claude_request(&temp, &id);
        request.source = "opencode".into();
        assert_eq!(
            read_status_cached(&mut cache, &request, 1_000),
            Err("invalid_live_status_request".into())
        );
        let mut request = claude_request(&temp, "not-a-uuid");
        request.wsl_distro_name = Some("../bad".into());
        assert!(read_status_cached(&mut cache, &request, 1_000).is_err());
    }
}
