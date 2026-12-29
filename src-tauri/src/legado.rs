use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde::{Deserialize, Serialize};

use crate::cleaner::clean_novel_text;
use crate::crawler::http::build_client;
use crate::models::{ChapterContent, ChapterMeta, CleanRule};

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

fn normalize_server(server: &str) -> String {
    let trimmed = server.trim().trim_end_matches('/');
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    }
}

pub async fn fetch_legado_bookshelf(server_url: &str, proxy_url: &str) -> Result<Vec<LegadoShelfItem>, String> {
    let base = normalize_server(server_url);
    let client = build_client(proxy_url, 10)?;
    let url = format!("{base}/getBookshelf");
    let resp: LegadoResp<Vec<LegadoShelfItem>> = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("连接 Legado 失败 ({url}): {e}"))?
        .json()
        .await
        .map_err(|e| format!("解析 Legado 书架 JSON 失败: {e}"))?;

    if !resp.is_success {
        return Err(if resp.error_msg.is_empty() {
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
    let base = normalize_server(server_url);
    let client = build_client(proxy_url, 12)?;
    let enc = utf8_percent_encode(book_url, NON_ALPHANUMERIC);
    let url = format!("{base}/getChapterList?url={enc}");
    let resp: LegadoResp<Vec<LegadoChapter>> = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("获取 Legado 目录失败: {e}"))?
        .json()
        .await
        .map_err(|e| format!("解析 Legado 目录失败: {e}"))?;

    if !resp.is_success {
        return Err(resp.error_msg);
    }

    let list = resp
        .data
        .unwrap_or_default()
        .into_iter()
        .enumerate()
        .map(|(i, c)| ChapterMeta {
            index: if c.index == 0 && i > 0 { i } else { c.index },
            title: c.title,
            url: c.url,
            cached: false,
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
    let base = normalize_server(server_url);
    let client = build_client(proxy_url, 15)?;
    let enc = utf8_percent_encode(book_url, NON_ALPHANUMERIC);
    let url = format!("{base}/getBookContent?url={enc}&index={}", chapter.index);
    let resp: LegadoResp<String> = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("获取 Legado 正文失败: {e}"))?
        .json()
        .await
        .map_err(|e| format!("解析 Legado 正文失败: {e}"))?;

    if !resp.is_success {
        return Err(resp.error_msg);
    }

    let raw = resp.data.unwrap_or_default();
    let cleaned = clean_novel_text(&raw, enable_builtin_clean, custom_clean_rules, None);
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
    let base = normalize_server(server_url);
    let client = build_client(proxy_url, 6)?;
    let payload = serde_json::json!({
        "name": name,
        "author": author,
        "durChapterIndex": dur_chapter_index,
        "durChapterPos": 0,
        "durChapterTitle": dur_chapter_title,
        "durChapterTime": chrono::Utc::now().timestamp_millis(),
    });
    let _ = client
        .post(format!("{base}/saveBookProgress"))
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("同步进度到 Legado 失败: {e}"))?;
    Ok(())
}
