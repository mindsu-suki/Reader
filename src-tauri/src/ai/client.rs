use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use reqwest::header::{HeaderValue, ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use reqwest::Client;
use serde_json::Value;
use url::Url;

use crate::crawler::http::{is_private_or_loopback_url, validate_global_http_url};
use crate::models::{AiChatTurn, AiModelInfo, AiUsageStats};
use crate::storage::Storage;

pub const AI_CONNECT_TIMEOUT_SECS: u64 = 10;
pub const AI_META_TIMEOUT_SECS: u64 = 15;
pub const AI_COMPLETION_TIMEOUT_SECS: u64 = 75;
pub const AI_STREAM_IDLE_TIMEOUT_SECS: u64 = 90;
pub const AI_STREAM_TOTAL_TIMEOUT_SECS: u64 = 300;
pub const AI_REASONING_EFFORT_DEFAULT: &str = "high";
pub const AI_REASONING_EFFORT_COMPLEX: &str = "xhigh";
pub const AI_STREAM_CANCELLED_ERR: &str = "已停止生成";
const MAX_AI_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
const MAX_CLIENT_CACHE_ENTRIES: usize = 12;

#[derive(Debug, Clone)]
pub struct StreamCancelHandle {
    tx: Arc<tokio::sync::watch::Sender<bool>>,
}

impl StreamCancelHandle {
    pub fn new() -> Self {
        let (tx, _rx) = tokio::sync::watch::channel(false);
        Self { tx: Arc::new(tx) }
    }

    pub fn cancel(&self) {
        self.tx.send_replace(true);
    }

    pub fn is_cancelled(&self) -> bool {
        *self.tx.borrow()
    }

    pub fn subscribe(&self) -> tokio::sync::watch::Receiver<bool> {
        self.tx.subscribe()
    }
}

impl Default for StreamCancelHandle {
    fn default() -> Self {
        Self::new()
    }
}

async fn wait_for_cancel(cancel_rx: &mut Option<tokio::sync::watch::Receiver<bool>>) {
    match cancel_rx {
        Some(rx) => {
            if *rx.borrow() {
                return;
            }
            while rx.changed().await.is_ok() {
                if *rx.borrow() {
                    return;
                }
            }
            std::future::pending::<()>().await;
        }
        None => std::future::pending::<()>().await,
    }
}

#[derive(Debug, Clone)]
pub struct ChatCompletionOutput {
    pub text: String,
    pub finish_reason: String,
    pub usage: AiUsageStats,
}

static AI_CLIENT_CACHE: Lazy<Mutex<HashMap<(bool, String, u64), Client>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

pub fn truncate_chars(s: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let mut chars = s.chars();
    let mut out = String::new();
    for _ in 0..max_chars {
        match chars.next() {
            Some(c) => out.push(c),
            None => return out,
        }
    }
    out
}

fn extract_bare_host(trimmed: &str) -> &str {
    let authority = trimmed.split(['/', '?', '#']).next().unwrap_or(trimmed);
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    if host_port.starts_with('[') {
        if let Some(end) = host_port.find(']') {
            return &host_port[1..end];
        }
    }
    host_port.split(':').next().unwrap_or(host_port)
}

fn is_local_or_private_host(host: &str) -> bool {
    let lower = host.trim().to_ascii_lowercase();
    if lower == "localhost" || lower.ends_with(".localhost") || lower.ends_with(".local") {
        return true;
    }
    let bare = lower.trim_matches(['[', ']']);
    if let Ok(ip) = bare.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => {
                v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_unspecified()
            }
            IpAddr::V6(v6) => {
                if let Some(mapped) = v6.to_ipv4_mapped() {
                    mapped.is_loopback()
                        || mapped.is_private()
                        || mapped.is_link_local()
                        || mapped.is_unspecified()
                } else {
                    v6.is_loopback()
                        || v6.is_unspecified()
                        || (v6.segments()[0] & 0xffc0) == 0xfe80
                        || (v6.segments()[0] & 0xfe00) == 0xfc00
                }
            }
        };
    }
    false
}

/// Normalize an OpenAI-compatible AI Base URL:
/// - Prepends `http://` for localhost / private IP / `*.local`, otherwise `https://` when scheme is omitted.
/// - Validates `http` or `https` scheme and non-empty host.
/// - Strips trailing slashes and accidental `/chat/completions` or `/models` suffixes.
pub fn normalize_ai_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("AI 接口地址（Base URL）不能为空".to_string());
    }

    let candidate = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        let host = extract_bare_host(trimmed);
        if is_local_or_private_host(host) {
            format!("http://{trimmed}")
        } else {
            format!("https://{trimmed}")
        }
    };

    let mut parsed = Url::parse(&candidate).map_err(|e| format!("AI 接口地址格式无效: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("AI 接口地址仅支持 http:// 或 https:// 协议".to_string());
    }
    if parsed.host_str().map(|h| h.trim().is_empty()).unwrap_or(true) {
        return Err("AI 接口地址缺少主机名".to_string());
    }
    parsed.set_query(None);
    parsed.set_fragment(None);

    let mut base = parsed.to_string();
    loop {
        while base.ends_with('/') {
            base.pop();
        }
        let lower = base.to_ascii_lowercase();
        if lower.ends_with("/chat/completions") {
            let new_len = base.len() - "/chat/completions".len();
            base.truncate(new_len);
        } else if lower.ends_with("/models") {
            let new_len = base.len() - "/models".len();
            base.truncate(new_len);
        } else {
            break;
        }
    }

    while base.ends_with('/') {
        base.pop();
    }
    if base.is_empty() {
        return Err("AI 接口地址无效".to_string());
    }
    Ok(base)
}

pub fn validate_api_key(normalized_base_url: &str, api_key: &str) -> Result<String, String> {
    let trimmed = api_key.trim();
    if trimmed.is_empty() && !is_private_or_loopback_url(normalized_base_url) {
        return Err("请先填写 API Key（本地 Ollama / LM Studio 地址可留空）".to_string());
    }
    Ok(trimmed.to_string())
}

fn build_ai_client(normalized_base_url: &str, proxy_url: &str, timeout_secs: u64) -> Result<Client, String> {
    let is_local = is_private_or_loopback_url(normalized_base_url);
    let effective_proxy = if is_local { "" } else { proxy_url.trim() };
    let key = (is_local, effective_proxy.to_string(), timeout_secs);

    if let Some(existing) = AI_CLIENT_CACHE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .cloned()
    {
        return Ok(existing);
    }

    let redirect_policy = if is_local {
        reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 4 {
                return attempt.error("too many redirects");
            }
            let url = attempt.url();
            if !matches!(url.scheme(), "http" | "https") {
                return attempt.error("AI 重定向仅支持 http:// 或 https:// 协议");
            }
            if let Some(host) = url.host_str() {
                let bare = host.trim_matches(['[', ']']);
                if let Ok(ip) = bare.parse::<IpAddr>() {
                    let is_link_local = match ip {
                        IpAddr::V4(v4) => v4.is_link_local() || v4.is_unspecified(),
                        IpAddr::V6(v6) => {
                            if let Some(mapped) = v6.to_ipv4_mapped() {
                                mapped.is_link_local() || mapped.is_unspecified()
                            } else {
                                v6.is_unspecified() || (v6.segments()[0] & 0xffc0) == 0xfe80
                            }
                        }
                    };
                    if is_link_local {
                        return attempt.error("出于安全考虑，不允许重定向至链路本地或云元数据地址");
                    }
                }
            }
            attempt.follow()
        })
    } else {
        reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 4 {
                return attempt.error("too many redirects");
            }
            match validate_global_http_url(attempt.url().as_str()) {
                Ok(_) => attempt.follow(),
                Err(e) => attempt.error(e),
            }
        })
    };

    let mut builder = Client::builder()
        .redirect(redirect_policy)
        .connect_timeout(Duration::from_secs(AI_CONNECT_TIMEOUT_SECS.min(timeout_secs)))
        .timeout(Duration::from_secs(timeout_secs));

    if !effective_proxy.is_empty() {
        let proxy = reqwest::Proxy::all(effective_proxy)
            .map_err(|e| format!("代理配置无效: {e}"))?;
        builder = builder.proxy(proxy);
    }

    let client = builder
        .build()
        .map_err(|e| format!("创建 AI HTTP 客户端失败: {e}"))?;

    let mut cache = AI_CLIENT_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if cache.len() >= MAX_CLIENT_CACHE_ENTRIES {
        cache.clear();
    }
    cache.insert(key, client.clone());
    Ok(client)
}

fn attach_auth_header(
    req: reqwest::RequestBuilder,
    api_key: &str,
) -> Result<reqwest::RequestBuilder, String> {
    if api_key.is_empty() {
        return Ok(req);
    }
    let val = HeaderValue::from_str(&format!("Bearer {api_key}"))
        .map_err(|_| "API Key 包含非法字符（如换行符），请重新粘贴".to_string())?;
    Ok(req.header(AUTHORIZATION, val))
}

fn redact_text(raw: &str, api_key: &str, max_chars: usize) -> String {
    let collapsed: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let redacted = if api_key.len() >= 4 {
        collapsed.replace(api_key, "***")
    } else {
        collapsed
    };
    truncate_chars(&redacted, max_chars)
}

fn redact_error_snippet(body: &str, api_key: &str) -> String {
    let truncated = redact_text(body, api_key, 200);
    if truncated.is_empty() {
        String::new()
    } else {
        format!("详情: {truncated}")
    }
}

fn friendly_http_error(status: u16, body: &str, api_key: &str) -> String {
    let detail = redact_error_snippet(body, api_key);
    let suffix = if detail.is_empty() {
        String::new()
    } else {
        format!("（{detail}）")
    };
    match status {
        401 | 403 => format!("AI 鉴权失败（HTTP {status}），请检查 API Key 是否正确或已过期{suffix}"),
        404 => format!("AI 接口路径或模型不存在（HTTP 404），请检查 Base URL（通常需包含 /v1）与模型名{suffix}"),
        429 => format!("AI 请求频率或配额超限（HTTP 429），请稍后再试{suffix}"),
        _ => format!("AI 服务返回错误（HTTP {status}）{suffix}"),
    }
}

fn friendly_send_error(err: reqwest::Error, api_key: &str) -> String {
    if err.is_timeout() {
        "AI 请求超时，请检查网络、代理或稍后重试".to_string()
    } else if err.is_connect() {
        "无法连接到 AI 服务地址，请检查 Base URL 与网络/代理设置".to_string()
    } else {
        let msg = err.to_string();
        let redacted = if api_key.len() >= 4 {
            msg.replace(api_key, "***")
        } else {
            msg
        };
        format!("AI 网络请求失败: {}", truncate_chars(&redacted, 180))
    }
}

async fn read_body_capped(
    mut resp: reqwest::Response,
    max_bytes: usize,
    api_key: &str,
) -> Result<Vec<u8>, String> {
    if let Some(len) = resp.content_length() {
        if len > max_bytes as u64 {
            return Err("AI 响应体过大，已终止读取".to_string());
        }
    }
    let mut buf = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("读取 AI 响应失败: {}", redact_text(&e.to_string(), api_key, 180)))?
    {
        if buf.len() + chunk.len() > max_bytes {
            return Err("AI 响应体超过上限，已终止读取".to_string());
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

/// Remove `<think>...</think>` reasoning blocks (ASCII case-insensitive, nested-safe) without regex backtracking.
pub fn strip_think_tags(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let open_tag = b"<think>";
    let close_tag = b"</think>";
    let mut out = String::with_capacity(raw.len());
    let mut i = 0usize;
    let mut depth = 0usize;
    let mut copy_start = 0usize;

    while i < bytes.len() {
        if i + open_tag.len() <= bytes.len()
            && bytes[i..i + open_tag.len()].eq_ignore_ascii_case(open_tag)
        {
            if depth == 0 {
                out.push_str(&raw[copy_start..i]);
            }
            depth += 1;
            i += open_tag.len();
            continue;
        }
        if depth > 0
            && i + close_tag.len() <= bytes.len()
            && bytes[i..i + close_tag.len()].eq_ignore_ascii_case(close_tag)
        {
            depth = depth.saturating_sub(1);
            i += close_tag.len();
            if depth == 0 {
                copy_start = i;
            }
            continue;
        }
        i += 1;
    }

    if depth == 0 {
        out.push_str(&raw[copy_start..]);
    }
    out.trim().to_string()
}

/// Locate the outermost balanced JSON object `{...}` or array `[...]` slice while respecting quoted strings.
pub fn extract_json_slice(s: &str) -> &str {
    let trimmed = s.trim();
    let bytes = trimmed.as_bytes();

    let Some(start) = bytes.iter().position(|&b| b == b'{' || b == b'[') else {
        return trimmed;
    };
    let open = bytes[start];
    let close = if open == b'{' { b'}' } else { b']' };

    let mut depth = 0usize;
    let mut in_string = false;
    let mut escape = false;

    for (idx, &b) in bytes.iter().enumerate().skip(start) {
        if in_string {
            if escape {
                escape = false;
            } else if b == b'\\' {
                escape = true;
            } else if b == b'"' {
                in_string = false;
            }
        } else if b == b'"' {
            in_string = true;
        } else if b == open {
            depth += 1;
        } else if b == close {
            depth = depth.saturating_sub(1);
            if depth == 0 {
                return &trimmed[start..=idx];
            }
        }
    }

    &trimmed[start..]
}

pub fn extract_json_block(raw: &str) -> String {
    let cleaned = strip_think_tags(raw);
    extract_json_slice(&cleaned).to_string()
}

fn extract_message_text(val: Option<&Value>) -> String {
    match val {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(items)) => {
            let mut out = String::new();
            for item in items {
                if let Some(txt) = item.get("text").and_then(|v| v.as_str()) {
                    if !out.is_empty() {
                        out.push('\n');
                    }
                    out.push_str(txt);
                }
            }
            out
        }
        _ => String::new(),
    }
}

pub async fn list_models(
    base_url: &str,
    api_key: &str,
    proxy_url: &str,
) -> Result<Vec<AiModelInfo>, String> {
    let normalized = normalize_ai_base_url(base_url)?;
    let key = validate_api_key(&normalized, api_key)?;
    let client = build_ai_client(&normalized, proxy_url, AI_META_TIMEOUT_SECS)?;

    let url = format!("{normalized}/models");
    let req = client
        .get(&url)
        .header(ACCEPT, "application/json");
    let req = attach_auth_header(req, &key)?;

    let resp = req
        .send()
        .await
        .map_err(|e| friendly_send_error(e, &key))?;
    let status = resp.status().as_u16();
    let bytes = read_body_capped(resp, MAX_AI_RESPONSE_BYTES, &key).await?;
    let body_text = String::from_utf8_lossy(&bytes);

    if !(200..300).contains(&status) {
        return Err(friendly_http_error(status, &body_text, &key));
    }

    let json: Value = serde_json::from_str(&body_text)
        .map_err(|e| format!("模型列表响应 JSON 解析失败: {e}"))?;

    let items = json
        .get("data")
        .and_then(|v| v.as_array())
        .or_else(|| json.as_array())
        .ok_or_else(|| "模型列表响应缺少 data 数组".to_string())?;

    let mut seen = HashSet::new();
    let mut models = Vec::new();
    for item in items {
        let Some(id_raw) = item.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        let id = id_raw.trim().to_string();
        if id.is_empty() || !seen.insert(id.clone()) {
            continue;
        }
        let display_name = item
            .get("display_name")
            .or_else(|| item.get("name"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or(&id)
            .to_string();
        let owned_by = item
            .get("owned_by")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();

        models.push(AiModelInfo {
            id,
            display_name,
            owned_by,
        });
    }

    models.sort_by(|a, b| a.id.to_ascii_lowercase().cmp(&b.id.to_ascii_lowercase()));
    Ok(models)
}

fn parse_non_stream_completion_json(
    body_text: &str,
    api_key: &str,
) -> Result<(String, String, String, u64, u64), String> {
    let data: Value =
        serde_json::from_str(body_text).map_err(|e| format!("AI 响应 JSON 解析失败: {e}"))?;

    if let Some(err_msg) = data
        .pointer("/error/message")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        return Err(format!(
            "AI 服务返回错误: {}",
            redact_text(err_msg, api_key, 200)
        ));
    }

    let finish_reason = data
        .pointer("/choices/0/finish_reason")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    let msg_obj = data.pointer("/choices/0/message");
    let raw_content = extract_message_text(msg_obj.and_then(|m| m.get("content")));
    let reasoning_content =
        extract_message_text(msg_obj.and_then(|m| m.get("reasoning_content")));

    let raw_prompt_tokens = data
        .pointer("/usage/prompt_tokens")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let raw_completion_tokens = data
        .pointer("/usage/completion_tokens")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);

    Ok((
        finish_reason,
        raw_content,
        reasoning_content,
        raw_prompt_tokens,
        raw_completion_tokens,
    ))
}

#[allow(clippy::too_many_arguments)]
fn finalize_completion_output(
    storage: &Storage,
    raw_content: &str,
    reasoning_content: &str,
    finish_reason: String,
    input_chars: u64,
    raw_prompt_tokens: u64,
    raw_completion_tokens: u64,
    count_against_limit: bool,
) -> Result<ChatCompletionOutput, String> {
    let cleaned_content = strip_think_tags(raw_content);
    let (reply, output_chars) = if !cleaned_content.is_empty() {
        let chars = raw_content
            .chars()
            .count()
            .max(reasoning_content.chars().count()) as u64;
        (cleaned_content, chars)
    } else if !reasoning_content.trim().is_empty() {
        let cleaned_reasoning = strip_think_tags(reasoning_content);
        let chars = reasoning_content.chars().count() as u64;
        if cleaned_reasoning.is_empty() {
            return Err("AI 未返回有效正文内容".to_string());
        }
        (cleaned_reasoning, chars)
    } else if !raw_content.trim().is_empty() {
        return Err("AI 仅返回了思考过程，未输出正文结果".to_string());
    } else {
        return Err("AI 响应中缺少 choices[0].message.content".to_string());
    };

    let prompt_tokens = if raw_prompt_tokens > 0 {
        raw_prompt_tokens
    } else {
        (input_chars + 1) / 2
    };
    let completion_tokens = if raw_completion_tokens > 0 {
        raw_completion_tokens
    } else {
        (output_chars + 1) / 2
    };

    let usage = storage.record_ai_usage(prompt_tokens, completion_tokens, count_against_limit)?;
    Ok(ChatCompletionOutput {
        text: reply,
        finish_reason,
        usage,
    })
}

/// Byte-buffered SSE accumulator so multi-byte UTF-8 characters split across TCP chunks stay intact.
struct SseStreamAccumulator {
    pending: Vec<u8>,
    raw_content: String,
    reasoning_content: String,
    finish_reason: String,
    prompt_tokens: u64,
    completion_tokens: u64,
    received_chars: usize,
    done: bool,
}

impl SseStreamAccumulator {
    fn new() -> Self {
        Self {
            pending: Vec::new(),
            raw_content: String::new(),
            reasoning_content: String::new(),
            finish_reason: String::new(),
            prompt_tokens: 0,
            completion_tokens: 0,
            received_chars: 0,
            done: false,
        }
    }

    fn process_line(&mut self, line_bytes: &[u8], api_key: &str) -> Result<usize, String> {
        if self.done {
            return Ok(0);
        }
        let stripped = line_bytes.strip_suffix(b"\r").unwrap_or(line_bytes);
        if stripped.is_empty() {
            return Ok(0);
        }
        let line = String::from_utf8_lossy(stripped);
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with(':') {
            return Ok(0);
        }
        let Some(data_raw) = trimmed.strip_prefix("data:") else {
            return Ok(0);
        };
        let payload = data_raw.trim();
        if payload.is_empty() {
            return Ok(0);
        }
        if payload == "[DONE]" {
            self.done = true;
            return Ok(0);
        }

        let data: Value = match serde_json::from_str(payload) {
            Ok(v) => v,
            Err(_) => return Ok(0),
        };

        if let Some(err_msg) = data
            .pointer("/error/message")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            return Err(format!(
                "AI 服务返回错误: {}",
                redact_text(err_msg, api_key, 200)
            ));
        }

        if let Some(reason) = data
            .pointer("/choices/0/finish_reason")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
        {
            self.finish_reason = reason.to_string();
        }

        if let Some(pt) = data
            .pointer("/usage/prompt_tokens")
            .and_then(|v| v.as_u64())
            .filter(|&n| n > 0)
        {
            self.prompt_tokens = pt;
        }
        if let Some(ct) = data
            .pointer("/usage/completion_tokens")
            .and_then(|v| v.as_u64())
            .filter(|&n| n > 0)
        {
            self.completion_tokens = ct;
        }

        let mut added = 0usize;

        let content_val = data
            .pointer("/choices/0/delta/content")
            .filter(|v| !v.is_null())
            .or_else(|| {
                data.pointer("/choices/0/message/content")
                    .filter(|v| !v.is_null())
            });
        let content_piece = extract_message_text(content_val);
        if !content_piece.is_empty() {
            added += content_piece.chars().count();
            self.raw_content.push_str(&content_piece);
        }

        let reasoning_val = data
            .pointer("/choices/0/delta/reasoning_content")
            .filter(|v| !v.is_null())
            .or_else(|| {
                data.pointer("/choices/0/delta/reasoning")
                    .filter(|v| !v.is_null())
            })
            .or_else(|| {
                data.pointer("/choices/0/message/reasoning_content")
                    .filter(|v| !v.is_null())
            });
        let reasoning_piece = extract_message_text(reasoning_val);
        if !reasoning_piece.is_empty() {
            added += reasoning_piece.chars().count();
            self.reasoning_content.push_str(&reasoning_piece);
        }

        self.received_chars += added;
        Ok(added)
    }

    fn push_bytes(&mut self, chunk: &[u8], api_key: &str) -> Result<usize, String> {
        if self.done || chunk.is_empty() {
            return Ok(0);
        }
        self.pending.extend_from_slice(chunk);

        let mut added = 0usize;
        let mut start = 0usize;
        while let Some(rel) = self.pending[start..].iter().position(|&b| b == b'\n') {
            let line_end = start + rel;
            let line = self.pending[start..line_end].to_vec();
            start = line_end + 1;
            added += self.process_line(&line, api_key)?;
            if self.done {
                break;
            }
        }
        if start > 0 {
            self.pending.drain(..start);
        }
        Ok(added)
    }

    fn finish(&mut self, api_key: &str) -> Result<usize, String> {
        if self.done || self.pending.is_empty() {
            self.pending.clear();
            return Ok(0);
        }
        let tail = std::mem::take(&mut self.pending);
        self.process_line(&tail, api_key)
    }
}

fn build_chat_payload(
    model: &str,
    messages: &[AiChatTurn],
    max_tokens: u32,
    temperature: f32,
    stream: bool,
    reasoning_effort: Option<&str>,
) -> Value {
    let mut payload = serde_json::json!({
        "model": model,
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": temperature,
        "stream": stream,
    });
    if let Some(effort) = reasoning_effort.map(str::trim).filter(|s| !s.is_empty()) {
        payload["reasoning_effort"] = Value::String(effort.to_string());
    }
    payload
}

fn should_retry_without_reasoning_effort(status: u16, body: &str) -> bool {
    if !matches!(status, 400 | 422) {
        return false;
    }
    let lower = body.to_ascii_lowercase();
    lower.contains("reasoning") || lower.contains("effort") || lower.contains("xhigh")
}

#[allow(clippy::too_many_arguments)]
pub async fn chat_completion_with_meta(
    storage: &Storage,
    base_url: &str,
    api_key: &str,
    proxy_url: &str,
    model: &str,
    messages: Vec<AiChatTurn>,
    max_tokens: u32,
    temperature: f32,
    daily_call_limit: u32,
    count_against_limit: bool,
    timeout_secs: u64,
) -> Result<ChatCompletionOutput, String> {
    let normalized = normalize_ai_base_url(base_url)?;
    let key = validate_api_key(&normalized, api_key)?;
    let model_trimmed = model.trim();
    if model_trimmed.is_empty() {
        return Err("请先在「我的 → AI 助手设置」中选择或填写模型名称".to_string());
    }

    if count_against_limit && daily_call_limit > 0 {
        let usage = storage.load_ai_usage();
        if usage.today_calls >= daily_call_limit {
            return Err(format!(
                "已达到今日 AI 调用上限（{daily_call_limit} 次），可在「我的 → AI 助手设置」中调整"
            ));
        }
    }

    let input_chars: u64 = messages
        .iter()
        .map(|m| m.content.chars().count() as u64)
        .sum();

    let safe_temp = if temperature.is_finite() {
        temperature.clamp(0.0, 1.5)
    } else {
        0.5
    };

    let client = build_ai_client(&normalized, proxy_url, timeout_secs)?;
    let url = format!("{normalized}/chat/completions");

    let attempts: [Option<&str>; 2] = [Some(AI_REASONING_EFFORT_DEFAULT), None];
    let mut body_text = String::new();
    for (attempt_idx, effort) in attempts.iter().enumerate() {
        let payload = build_chat_payload(
            model_trimmed,
            &messages,
            max_tokens,
            safe_temp,
            false,
            *effort,
        );
        let req = client
            .post(&url)
            .header(ACCEPT, "application/json")
            .header(CONTENT_TYPE, "application/json")
            .json(&payload);
        let req = attach_auth_header(req, &key)?;

        let resp = req
            .send()
            .await
            .map_err(|e| friendly_send_error(e, &key))?;
        let status = resp.status().as_u16();
        let bytes = read_body_capped(resp, MAX_AI_RESPONSE_BYTES, &key).await?;
        let current_body = String::from_utf8_lossy(&bytes).into_owned();

        if !(200..300).contains(&status) {
            let has_next = attempt_idx + 1 < attempts.len();
            if has_next && should_retry_without_reasoning_effort(status, &current_body) {
                continue;
            }
            return Err(friendly_http_error(status, &current_body, &key));
        }
        body_text = current_body;
        break;
    }

    let (finish_reason, raw_content, reasoning_content, raw_prompt_tokens, raw_completion_tokens) =
        parse_non_stream_completion_json(&body_text, &key)?;
    finalize_completion_output(
        storage,
        &raw_content,
        &reasoning_content,
        finish_reason,
        input_chars,
        raw_prompt_tokens,
        raw_completion_tokens,
        count_against_limit,
    )
}

#[allow(clippy::too_many_arguments)]
pub async fn chat_completion_stream_with_effort_and_cancel<F>(
    storage: &Storage,
    base_url: &str,
    api_key: &str,
    proxy_url: &str,
    model: &str,
    messages: Vec<AiChatTurn>,
    max_tokens: u32,
    temperature: f32,
    daily_call_limit: u32,
    count_against_limit: bool,
    reasoning_effort: Option<&str>,
    idle_timeout_secs: u64,
    total_timeout_secs: u64,
    cancel_handle: Option<StreamCancelHandle>,
    mut on_delta: F,
) -> Result<ChatCompletionOutput, String>
where
    F: FnMut(&str, usize),
{
    let mut cancel_rx = cancel_handle.as_ref().map(|h| h.subscribe());
    if cancel_handle.as_ref().is_some_and(|h| h.is_cancelled()) {
        return Err(AI_STREAM_CANCELLED_ERR.to_string());
    }

    let normalized = normalize_ai_base_url(base_url)?;
    let key = validate_api_key(&normalized, api_key)?;
    let model_trimmed = model.trim();
    if model_trimmed.is_empty() {
        return Err("请先在「我的 → AI 助手设置」中选择或填写模型名称".to_string());
    }

    if count_against_limit && daily_call_limit > 0 {
        let usage = storage.load_ai_usage();
        if usage.today_calls >= daily_call_limit {
            return Err(format!(
                "已达到今日 AI 调用上限（{daily_call_limit} 次），可在「我的 → AI 助手设置」中调整"
            ));
        }
    }

    let input_chars: u64 = messages
        .iter()
        .map(|m| m.content.chars().count() as u64)
        .sum();

    let safe_temp = if temperature.is_finite() {
        temperature.clamp(0.0, 1.5)
    } else {
        0.5
    };

    // Intentionally omit `stream_options` for maximum compatibility with older OpenAI-compatible gateways.
    let total_secs = total_timeout_secs.max(1);
    let idle_secs = idle_timeout_secs.max(1);
    let total_budget = Duration::from_secs(total_secs);
    let idle_budget = Duration::from_secs(idle_secs);
    let deadline = Instant::now() + total_budget;

    let client = build_ai_client(&normalized, proxy_url, total_secs)?;
    let url = format!("{normalized}/chat/completions");

    let effort_chain: Vec<Option<&str>> = match reasoning_effort
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(AI_REASONING_EFFORT_COMPLEX) => vec![
            Some(AI_REASONING_EFFORT_COMPLEX),
            Some(AI_REASONING_EFFORT_DEFAULT),
            None,
        ],
        Some(other) => vec![Some(other), None],
        None => vec![None],
    };

    let mut chosen_resp: Option<reqwest::Response> = None;
    for (attempt_idx, effort) in effort_chain.iter().enumerate() {
        if cancel_handle.as_ref().is_some_and(|h| h.is_cancelled()) {
            return Err(AI_STREAM_CANCELLED_ERR.to_string());
        }
        let payload = build_chat_payload(
            model_trimmed,
            &messages,
            max_tokens,
            safe_temp,
            true,
            *effort,
        );
        let req = client
            .post(&url)
            .header(ACCEPT, "text/event-stream, application/json")
            .header(CONTENT_TYPE, "application/json")
            .json(&payload);
        let req = attach_auth_header(req, &key)?;

        let remaining_total = deadline.saturating_duration_since(Instant::now());
        if remaining_total.is_zero() {
            return Err(format!(
                "AI 流式请求超过总时长限制（{total_secs} 秒），请缩小批次或稍后重试"
            ));
        }
        let send_wait = idle_budget.min(remaining_total);
        let resp = tokio::select! {
            biased;
            _ = wait_for_cancel(&mut cancel_rx) => {
                return Err(AI_STREAM_CANCELLED_ERR.to_string());
            }
            res = tokio::time::timeout(send_wait, req.send()) => {
                res.map_err(|_| {
                    format!("AI 流式请求首包响应超时（{idle_secs} 秒），请检查 AI 网关或网络后重试")
                })?
                .map_err(|e| friendly_send_error(e, &key))?
            }
        };

        let status = resp.status().as_u16();
        if !(200..300).contains(&status) {
            let bytes = read_body_capped(resp, MAX_AI_RESPONSE_BYTES, &key).await?;
            let body_text = String::from_utf8_lossy(&bytes);
            let has_next = attempt_idx + 1 < effort_chain.len();
            if has_next && should_retry_without_reasoning_effort(status, &body_text) {
                continue;
            }
            return Err(friendly_http_error(status, &body_text, &key));
        }
        chosen_resp = Some(resp);
        break;
    }

    let mut resp = chosen_resp
        .ok_or_else(|| "AI 流式请求未获得有效响应，请检查 AI 网关或网络后重试".to_string())?;

    let content_type = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if content_type.contains("application/json") && !content_type.contains("text/event-stream") {
        let bytes = read_body_capped(resp, MAX_AI_RESPONSE_BYTES, &key).await?;
        let body_text = String::from_utf8_lossy(&bytes);
        let (
            finish_reason,
            raw_content,
            reasoning_content,
            raw_prompt_tokens,
            raw_completion_tokens,
        ) = parse_non_stream_completion_json(&body_text, &key)?;
        let received = raw_content
            .chars()
            .count()
            .max(reasoning_content.chars().count());
        if received > 0 {
            let cleaned = strip_think_tags(&raw_content);
            on_delta(&cleaned, received);
        }
        return finalize_completion_output(
            storage,
            &raw_content,
            &reasoning_content,
            finish_reason,
            input_chars,
            raw_prompt_tokens,
            raw_completion_tokens,
            count_against_limit,
        );
    }

    let mut acc = SseStreamAccumulator::new();
    let mut total_bytes = 0usize;
    loop {
        if cancel_handle.as_ref().is_some_and(|h| h.is_cancelled()) {
            return Err(AI_STREAM_CANCELLED_ERR.to_string());
        }
        let remaining_total = deadline.saturating_duration_since(Instant::now());
        if remaining_total.is_zero() {
            return Err(format!(
                "AI 流式请求超过总时长限制（{total_secs} 秒），请缩小批次或稍后重试"
            ));
        }
        let wait = idle_budget.min(remaining_total);
        let next_chunk = tokio::select! {
            biased;
            _ = wait_for_cancel(&mut cancel_rx) => {
                return Err(AI_STREAM_CANCELLED_ERR.to_string());
            }
            res = tokio::time::timeout(wait, resp.chunk()) => {
                res.map_err(|_| {
                    if remaining_total <= idle_budget {
                        format!(
                            "AI 流式请求超过总时长限制（{total_secs} 秒），请缩小批次或稍后重试"
                        )
                    } else {
                        format!(
                            "AI 流式响应中断（连续 {idle_secs} 秒无新数据），请检查 AI 网关或网络后重试"
                        )
                    }
                })?
                .map_err(|e| {
                    format!(
                        "读取 AI 流式响应失败: {}",
                        redact_text(&e.to_string(), &key, 180)
                    )
                })?
            }
        };

        let Some(chunk) = next_chunk else {
            break;
        };
        total_bytes += chunk.len();
        if total_bytes > MAX_AI_RESPONSE_BYTES {
            return Err("AI 响应体超过上限，已终止读取".to_string());
        }
        let prev_content_len = acc.raw_content.len();
        let added = acc.push_bytes(&chunk, &key)?;
        if added > 0 {
            let delta = &acc.raw_content[prev_content_len..];
            on_delta(delta, acc.received_chars);
        }
        if acc.done {
            break;
        }
    }

    let prev_tail_len = acc.raw_content.len();
    let added_tail = acc.finish(&key)?;
    if added_tail > 0 {
        let delta = &acc.raw_content[prev_tail_len..];
        on_delta(delta, acc.received_chars);
    }

    finalize_completion_output(
        storage,
        &acc.raw_content,
        &acc.reasoning_content,
        acc.finish_reason,
        input_chars,
        acc.prompt_tokens,
        acc.completion_tokens,
        count_against_limit,
    )
}

#[allow(clippy::too_many_arguments)]
pub async fn chat_completion_stream_with_effort<F>(
    storage: &Storage,
    base_url: &str,
    api_key: &str,
    proxy_url: &str,
    model: &str,
    messages: Vec<AiChatTurn>,
    max_tokens: u32,
    temperature: f32,
    daily_call_limit: u32,
    count_against_limit: bool,
    reasoning_effort: Option<&str>,
    idle_timeout_secs: u64,
    total_timeout_secs: u64,
    on_delta: F,
) -> Result<ChatCompletionOutput, String>
where
    F: FnMut(&str, usize),
{
    chat_completion_stream_with_effort_and_cancel(
        storage,
        base_url,
        api_key,
        proxy_url,
        model,
        messages,
        max_tokens,
        temperature,
        daily_call_limit,
        count_against_limit,
        reasoning_effort,
        idle_timeout_secs,
        total_timeout_secs,
        None,
        on_delta,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn chat_completion_stream_with_deltas<F>(
    storage: &Storage,
    base_url: &str,
    api_key: &str,
    proxy_url: &str,
    model: &str,
    messages: Vec<AiChatTurn>,
    max_tokens: u32,
    temperature: f32,
    daily_call_limit: u32,
    count_against_limit: bool,
    idle_timeout_secs: u64,
    total_timeout_secs: u64,
    on_delta: F,
) -> Result<ChatCompletionOutput, String>
where
    F: FnMut(&str, usize),
{
    chat_completion_stream_with_effort(
        storage,
        base_url,
        api_key,
        proxy_url,
        model,
        messages,
        max_tokens,
        temperature,
        daily_call_limit,
        count_against_limit,
        Some(AI_REASONING_EFFORT_DEFAULT),
        idle_timeout_secs,
        total_timeout_secs,
        on_delta,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn chat_completion_stream_with_progress<F>(
    storage: &Storage,
    base_url: &str,
    api_key: &str,
    proxy_url: &str,
    model: &str,
    messages: Vec<AiChatTurn>,
    max_tokens: u32,
    temperature: f32,
    daily_call_limit: u32,
    count_against_limit: bool,
    idle_timeout_secs: u64,
    total_timeout_secs: u64,
    mut on_progress: F,
) -> Result<ChatCompletionOutput, String>
where
    F: FnMut(usize),
{
    chat_completion_stream_with_deltas(
        storage,
        base_url,
        api_key,
        proxy_url,
        model,
        messages,
        max_tokens,
        temperature,
        daily_call_limit,
        count_against_limit,
        idle_timeout_secs,
        total_timeout_secs,
        |_delta, chars| on_progress(chars),
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn chat_completion_with_timeout(
    storage: &Storage,
    base_url: &str,
    api_key: &str,
    proxy_url: &str,
    model: &str,
    messages: Vec<AiChatTurn>,
    max_tokens: u32,
    temperature: f32,
    daily_call_limit: u32,
    count_against_limit: bool,
    timeout_secs: u64,
) -> Result<(String, AiUsageStats), String> {
    let out = chat_completion_with_meta(
        storage,
        base_url,
        api_key,
        proxy_url,
        model,
        messages,
        max_tokens,
        temperature,
        daily_call_limit,
        count_against_limit,
        timeout_secs,
    )
    .await?;
    Ok((out.text, out.usage))
}

#[allow(clippy::too_many_arguments)]
pub async fn chat_completion(
    storage: &Storage,
    base_url: &str,
    api_key: &str,
    proxy_url: &str,
    model: &str,
    messages: Vec<AiChatTurn>,
    max_tokens: u32,
    temperature: f32,
    daily_call_limit: u32,
    count_against_limit: bool,
) -> Result<(String, AiUsageStats), String> {
    chat_completion_with_timeout(
        storage,
        base_url,
        api_key,
        proxy_url,
        model,
        messages,
        max_tokens,
        temperature,
        daily_call_limit,
        count_against_limit,
        AI_COMPLETION_TIMEOUT_SECS,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_ai_base_url_handles_schemes_suffixes_and_local_hosts() {
        assert_eq!(
            normalize_ai_base_url("https://api.openai.com/v1/").unwrap(),
            "https://api.openai.com/v1"
        );
        assert_eq!(
            normalize_ai_base_url("https://api.example.com/v1/chat/completions/").unwrap(),
            "https://api.example.com/v1"
        );
        assert_eq!(
            normalize_ai_base_url("api.example.com/v1/models").unwrap(),
            "https://api.example.com/v1"
        );
        assert_eq!(
            normalize_ai_base_url("localhost:11434/v1/").unwrap(),
            "http://localhost:11434/v1"
        );
        assert_eq!(
            normalize_ai_base_url("127.0.0.1:1234/v1/chat/completions").unwrap(),
            "http://127.0.0.1:1234/v1"
        );
        assert_eq!(
            normalize_ai_base_url("192.168.1.20:8000/v1").unwrap(),
            "http://192.168.1.20:8000/v1"
        );
        assert_eq!(
            normalize_ai_base_url("[::1]:11434/v1").unwrap(),
            "http://[::1]:11434/v1"
        );
        assert_eq!(
            normalize_ai_base_url("mybox.local:8080/v1").unwrap(),
            "http://mybox.local:8080/v1"
        );
        assert!(normalize_ai_base_url("").is_err());
        assert!(normalize_ai_base_url("   ").is_err());
        assert!(normalize_ai_base_url("ftp://example.com/v1").is_err());
    }

    #[test]
    fn strip_think_tags_removes_blocks_and_preserves_utf8() {
        assert_eq!(
            strip_think_tags("<think>正在思考中文🤔</think>\n你好世界"),
            "你好世界"
        );
        assert_eq!(
            strip_think_tags("前<THINK>skip</think>中<think>skip2</THINK>后"),
            "前中后"
        );
        assert_eq!(strip_think_tags("OK<think>未闭合思考"), "OK");
        assert_eq!(
            strip_think_tags("头<think>外层<think>内层</think>仍需隐藏</think>尾"),
            "头尾"
        );
        assert_eq!(
            strip_think_tags("头<think>外层<think>内层</think>未闭合尾巴"),
            "头"
        );
        assert_eq!(strip_think_tags("纯文本无标签"), "纯文本无标签");
    }

    #[test]
    fn redact_text_and_snippet_avoid_double_prefix() {
        assert_eq!(
            redact_text("bad key test-secret-key\nline", "test-secret-key", 200),
            "bad key *** line"
        );
        assert_eq!(
            redact_error_snippet("error test-secret-key", "test-secret-key"),
            "详情: error ***"
        );
    }

    #[test]
    fn extract_json_slice_handles_fences_prose_and_braces_in_strings() {
        let fenced = "说明文字：\n```json\n{\"a\": \"包含}和]字符\", \"b\": {\"c\": 1}}\n```\n结尾";
        assert_eq!(
            extract_json_slice(fenced),
            "{\"a\": \"包含}和]字符\", \"b\": {\"c\": 1}}"
        );

        let arr = "结果：[{\"title\": \"剑来\", \"tags\": [\"仙侠\"]}] 完成";
        assert_eq!(
            extract_json_slice(arr),
            "[{\"title\": \"剑来\", \"tags\": [\"仙侠\"]}]"
        );

        let escaped = r#"prefix {"msg":"quote \"} still inside"} suffix"#;
        assert_eq!(
            extract_json_slice(escaped),
            r#"{"msg":"quote \"} still inside"}"#
        );
    }

    #[test]
    fn sse_accumulator_handles_split_utf8_comments_reasoning_usage_and_done() {
        let mut acc = SseStreamAccumulator::new();
        let line_utf8 = "data: {\"choices\":[{\"delta\":{\"content\":\"你好世界\"}}]}\r\n";
        let bytes = line_utf8.as_bytes();
        // Split right inside the multi-byte UTF-8 sequence for '你'
        let split_at = bytes
            .windows("你".len())
            .position(|w| w == "你".as_bytes())
            .unwrap()
            + 1;

        let part1 = b": keep-alive\r\n\r\n";
        let part2 = &bytes[..split_at];
        let part3 = &bytes[split_at..];
        let part4 = concat!(
            "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"思考中\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":8}}\n",
            "data: [DONE]\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"忽略\"}}]}\n"
        )
        .as_bytes();

        assert_eq!(acc.push_bytes(part1, "").unwrap(), 0);
        assert_eq!(acc.push_bytes(part2, "").unwrap(), 0);
        assert_eq!(acc.push_bytes(part3, "").unwrap(), 4);
        assert_eq!(acc.push_bytes(part4, "").unwrap(), 3);
        assert_eq!(acc.finish("").unwrap(), 0);

        assert!(acc.done);
        assert_eq!(acc.raw_content, "你好世界");
        assert_eq!(acc.reasoning_content, "思考中");
        assert_eq!(acc.finish_reason, "stop");
        assert_eq!(acc.prompt_tokens, 12);
        assert_eq!(acc.completion_tokens, 8);
        assert_eq!(acc.received_chars, 7);
    }

    #[test]
    fn sse_accumulator_reports_mid_stream_error_and_flushes_trailing_line() {
        let mut acc = SseStreamAccumulator::new();
        let tail = b"data: {\"choices\":[{\"delta\":{\"content\":\"tail\"}}]}";
        assert_eq!(acc.push_bytes(tail, "").unwrap(), 0);
        assert_eq!(acc.finish("").unwrap(), 4);
        assert_eq!(acc.raw_content, "tail");

        let mut err_acc = SseStreamAccumulator::new();
        let err_chunk = b"data: {\"error\":{\"message\":\"bad secret-key-123\"}}\n";
        let err = err_acc.push_bytes(err_chunk, "secret-key-123").unwrap_err();
        assert!(err.contains("AI 服务返回错误"));
        assert!(err.contains("***"));
        assert!(!err.contains("secret-key-123"));
    }

    #[test]
    fn chat_payload_includes_reasoning_effort_and_detects_unsupported_errors() {
        let msgs = vec![AiChatTurn {
            role: "user".to_string(),
            content: "hi".to_string(),
        }];
        let p_high = build_chat_payload("m", &msgs, 1024, 0.2, true, Some("high"));
        assert_eq!(p_high["reasoning_effort"], "high");

        let p_xhigh = build_chat_payload("m", &msgs, 4096, 0.2, true, Some("xhigh"));
        assert_eq!(p_xhigh["reasoning_effort"], "xhigh");

        let p_none = build_chat_payload("m", &msgs, 1024, 0.2, false, None);
        assert!(p_none.get("reasoning_effort").is_none());

        assert!(should_retry_without_reasoning_effort(
            400,
            "Invalid value for reasoning_effort: xhigh"
        ));
        assert!(should_retry_without_reasoning_effort(
            422,
            "unknown field: reasoning"
        ));
        assert!(!should_retry_without_reasoning_effort(
            429,
            "reasoning rate limit"
        ));
        assert!(!should_retry_without_reasoning_effort(
            400,
            "context_length_exceeded"
        ));
    }

    #[tokio::test]
    async fn stream_cancel_handle_signals_before_and_during_wait() {
        let h1 = StreamCancelHandle::new();
        assert!(!h1.is_cancelled());
        h1.cancel();
        assert!(h1.is_cancelled());
        let mut rx1 = Some(h1.subscribe());
        wait_for_cancel(&mut rx1).await;

        let h2 = StreamCancelHandle::new();
        let mut rx2 = Some(h2.subscribe());
        let h2_clone = h2.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(10)).await;
            h2_clone.cancel();
        });
        tokio::time::timeout(Duration::from_secs(1), wait_for_cancel(&mut rx2))
            .await
            .expect("wait_for_cancel should resolve promptly");
    }
}
