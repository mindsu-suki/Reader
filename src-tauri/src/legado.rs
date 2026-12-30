use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use url::Url;

use crate::cleaner::clean_novel_text_with_options;
use crate::crawler::http::build_client_for_legado;
use crate::models::{ChapterContent, ChapterMeta, CleanRule};

const MAX_LEGADO_BYTES: usize = 16 * 1024 * 1024;

async fn read_legado_json<T: DeserializeOwned>(
    mut resp: reqwest::Response,
    label: &str,
) -> Result<T, String> {
    if let Some(len) = resp.content_length() {
        if len as usize > MAX_LEGADO_BYTES {
            return Err(format!("{label}响应体过大 ({len} bytes)"));
        }
    }
    let mut buf = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("读取{label}响应失败: {e}"))?
    {
        if buf.len() + chunk.len() > MAX_LEGADO_BYTES {
            return Err(format!("{label}响应体超过上限 ({MAX_LEGADO_BYTES} bytes)"));
        }
        buf.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&buf).map_err(|e| format!("解析{label}失败: {e}"))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegadoShelfItem {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub book_url: String,
    #[serde(default)]
    pub origin: String,
    #[serde(default)]
    pub dur_chapter_title: String,
    #[serde(default)]
    pub latest_chapter_title: String,
    #[serde(default)]
    pub dur_chapter_index: usize,
    #[serde(default)]
    pub total_chapter_num: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegadoResp<T> {
    #[serde(default)]
    is_success: bool,
    #[serde(default)]
    error_msg: String,
    data: Option<T>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegadoChapter {
    #[serde(default)]
    index: usize,
    #[serde(default)]
    title: String,
    #[serde(default)]
    url: String,
}

pub fn normalize_server_url(server: &str) -> Result<String, String> {
    let trimmed = server.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("Legado 服务地址不能为空".to_string());
    }

    let candidate = if let Some((scheme, _)) = trimmed.split_once("://") {
        let lower_scheme = scheme.to_ascii_lowercase();
        if lower_scheme != "http" && lower_scheme != "https" {
            return Err(format!("不支持的协议: {scheme}://（仅支持 http:// 或 https://）"));
        }
        format!("{lower_scheme}://{}", &trimmed[scheme.len() + 3..])
    } else {
        format!("http://{trimmed}")
    };

    let parsed = Url::parse(&candidate).map_err(|e| format!("Legado 服务地址无效: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Legado 服务地址仅支持 http:// 或 https://".to_string());
    }
    if parsed.host_str().map(|h| h.is_empty()).unwrap_or(true) {
        return Err("Legado 服务地址缺少主机名".to_string());
    }

    Ok(parsed.as_str().trim_end_matches('/').to_string())
}

pub async fn fetch_legado_bookshelf(
    server_url: &str,
    proxy_url: &str,
) -> Result<Vec<LegadoShelfItem>, String> {
    let base = normalize_server_url(server_url)?;
    let client = build_client_for_legado(proxy_url, 10, &base)?;
    let url = format!("{base}/getBookshelf");
    let http_resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("连接 Legado 失败 ({url}): {e}"))?;
    if !http_resp.status().is_success() {
        return Err(format!("Legado 服务返回 HTTP {}", http_resp.status().as_u16()));
    }
    let resp: LegadoResp<Vec<LegadoShelfItem>> =
        read_legado_json(http_resp, "Legado 书架 JSON").await?;

    if !resp.is_success {
        return Err(if resp.error_msg.trim().is_empty() {
            "Legado 返回失败".into()
        } else {
            resp.error_msg
        });
    }
    Ok(resp.data.unwrap_or_default())
}

pub async fn fetch_legado_chapters(
    server_url: &str,
    book_url: &str,
    proxy_url: &str,
) -> Result<Vec<ChapterMeta>, String> {
    let base = normalize_server_url(server_url)?;
    let client = build_client_for_legado(proxy_url, 12, &base)?;
    let enc = utf8_percent_encode(book_url, NON_ALPHANUMERIC);
    let url = format!("{base}/getChapterList?url={enc}");
    let http_resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("获取 Legado 目录失败: {e}"))?;
    if !http_resp.status().is_success() {
        return Err(format!(
            "获取 Legado 目录失败: HTTP {}",
            http_resp.status().as_u16()
        ));
    }
    let resp: LegadoResp<Vec<LegadoChapter>> =
        read_legado_json(http_resp, "Legado 目录").await?;

    if !resp.is_success {
        return Err(if resp.error_msg.trim().is_empty() {
            "Legado 返回目录失败".into()
        } else {
            resp.error_msg
        });
    }

    let list = resp
        .data
        .unwrap_or_default()
        .into_iter()
        .enumerate()
        .map(|(i, c)| {
            let remote_idx = if c.index == 0 && i > 0 { i } else { c.index };
            ChapterMeta {
                index: i,
                title: c.title,
                url: c.url,
                cached: false,
                remote_index: Some(remote_idx),
            }
        })
        .collect();
    Ok(list)
}

pub async fn fetch_legado_content(
    server_url: &str,
    book_id: &str,
    book_url: &str,
    chapter: &ChapterMeta,
    proxy_url: &str,
    enable_builtin_clean: bool,
    custom_clean_rules: &[CleanRule],
) -> Result<ChapterContent, String> {
    let base = normalize_server_url(server_url)?;
    let client = build_client_for_legado(proxy_url, 15, &base)?;
    let enc = utf8_percent_encode(book_url, NON_ALPHANUMERIC);
    let remote_idx = chapter.remote_index.unwrap_or(chapter.index);
    let url = format!("{base}/getBookContent?url={enc}&index={remote_idx}");
    let http_resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("获取 Legado 正文失败: {e}"))?;
    if !http_resp.status().is_success() {
        return Err(format!(
            "获取 Legado 正文失败: HTTP {}",
            http_resp.status().as_u16()
        ));
    }
    let resp: LegadoResp<String> = read_legado_json(http_resp, "Legado 正文").await?;

    if !resp.is_success {
        return Err(if resp.error_msg.trim().is_empty() {
            "Legado 返回正文失败".into()
        } else {
            resp.error_msg
        });
    }

    let raw = resp.data.unwrap_or_default();
    let cleaned = clean_novel_text_with_options(
        &raw,
        enable_builtin_clean,
        custom_clean_rules,
        None,
        true,
    );
    Ok(ChapterContent {
        book_id: book_id.to_string(),
        chapter_index: chapter.index,
        title: chapter.title.clone(),
        paragraphs: cleaned.paragraphs,
        raw_char_count: cleaned.raw_char_count,
        cleaned_ads_count: cleaned.cleaned_ads_count,
        from_cache: false,
    })
}

pub async fn sync_legado_progress(
    server_url: &str,
    name: &str,
    author: &str,
    dur_chapter_index: usize,
    dur_chapter_title: &str,
    proxy_url: &str,
) -> Result<(), String> {
    let base = normalize_server_url(server_url)?;
    let client = build_client_for_legado(proxy_url, 6, &base)?;
    let payload = serde_json::json!({
        "name": name,
        "author": author,
        "durChapterIndex": dur_chapter_index,
        "durChapterPos": 0,
        "durChapterTitle": dur_chapter_title,
        "durChapterTime": chrono::Utc::now().timestamp_millis(),
    });
    let http_resp = client
        .post(format!("{base}/saveBookProgress"))
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("同步进度到 Legado 失败: {e}"))?;
    if !http_resp.status().is_success() {
        return Err(format!(
            "同步进度到 Legado 失败: HTTP {}",
            http_resp.status().as_u16()
        ));
    }
    if let Ok(resp) =
        read_legado_json::<LegadoResp<serde_json::Value>>(http_resp, "Legado 同步响应").await
    {
        if !resp.is_success {
            return Err(if resp.error_msg.trim().is_empty() {
                "Legado 同步进度返回失败".into()
            } else {
                resp.error_msg
            });
        }
    }
    Ok(())
}
